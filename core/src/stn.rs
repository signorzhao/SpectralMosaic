//! 参考音频的 STN 能量与事件分段
//!
//! 中值滤波谐波 / 打击 / 残差分解（Driedger 等人 HPSS 的三路硬掩蔽）：
//! 沿时间的中值偏向稳定谐波（tonal），沿频率的中值偏向宽带打击（transient），
//! 两者都不占优的残差记为 noise。
//!
//! 这里只产出参考音频上的能量轨迹和可编辑事件草稿，不会把素材拆成频段或层。
//! 实时 UI 的 JS 实现（`src/audio/referenceAnalysis.ts`）与本文件的常数、分段规则保持一致。

use rustfft::num_complex::Complex;
use rustfft::FftPlanner;
use serde::{Deserialize, Serialize};

/// 与 `src/types/index.ts` 的 FREQUENCY_BANDS 一致
pub const LOW_CUTOFF_HZ: f32 = 250.0;
pub const HIGH_CUTOFF_HZ: f32 = 4000.0;

/// 时间中值半径（帧）。hop=512 @ 44.1kHz 时大约 ±46ms
const TIME_MEDIAN_RADIUS: isize = 4;
/// 频率中值半径（bin）
const FREQ_MEDIAN_RADIUS: isize = 8;
/// H > βP 记为 tonal，P > βH 记为 transient，否则是 noise
const SEPARATION_BETA: f32 = 2.0;

/// 频谱通量超过该值、且瞬态占比不算低时，视为一次起音
const ONSET_FLUX: f32 = 0.45;
const ONSET_TRANSIENT_SHARE: f32 = 0.22;

/// 事件类型。命名对齐现有 impact / tonal / noise 用语，并标明纹理不是一次击发。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ReferenceEventKind {
    Impact,
    TonalTexture,
    NoiseTexture,
}

/// 参考音频上的一段草稿事件
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReferenceEvent {
    pub kind: ReferenceEventKind,
    /// 起点（秒）
    pub start: f32,
    /// 终点（秒，不含）
    pub end: f32,
    /// 段内音高（Hz）。置信帧不够时省略。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pitch: Option<f32>,
    /// 段内能量起伏，0 = 平稳，1 = 剧烈
    pub flux: f32,
    pub transient_energy: f32,
    pub tonal_energy: f32,
    pub noise_energy: f32,
}

/// 用户可调的分段阈值。其余时间常数保持固定，避免草稿规则随 UI 漂移。
#[derive(Debug, Clone, Copy)]
pub struct SegmentationParams {
    /// 低于峰值能量这一比例的帧视为静音
    pub energy_gate: f32,
    /// 瞬态能量占比达到该值且为三者最大时，帧记为 impact
    pub impact_share: f32,
    /// 长于该时长的连续瞬态改记为噪声纹理（铺底，不是一次击发）
    pub impact_max_secs: f32,
    /// 短于该时长的静音缝合进相邻事件
    pub bridge_gap_secs: f32,
    /// 短于该时长的非 impact 事件并入邻居
    pub min_event_secs: f32,
}

impl Default for SegmentationParams {
    fn default() -> Self {
        Self {
            energy_gate: 0.045,
            impact_share: 0.42,
            impact_max_secs: 0.18,
            bridge_gap_secs: 0.06,
            min_event_secs: 0.04,
        }
    }
}

#[derive(Debug, Clone)]
pub struct StnAnalysis {
    pub frame_count: usize,
    pub hop_size: usize,
    pub low_energy: Vec<f32>,
    pub mid_energy: Vec<f32>,
    pub high_energy: Vec<f32>,
    pub global_envelope: Vec<f32>,
    pub transient_energy: Vec<f32>,
    pub tonal_energy: Vec<f32>,
    pub noise_energy: Vec<f32>,
    pub frame_flux: Vec<f32>,
    pub events: Vec<ReferenceEvent>,
}

/// 与实时 JS 调度相同的帧数：`floor(len / hop)`。
pub fn analyze_stn(
    samples: &[f32],
    sample_rate: f32,
    hop_size: usize,
    window_size: usize,
) -> StnAnalysis {
    let frame_count = if hop_size == 0 {
        0
    } else {
        samples.len() / hop_size
    };
    analyze_stn_with_frame_count(samples, sample_rate, hop_size, window_size, frame_count)
}

/// `frame_count` 由调用方指定，便于 Analyzer 沿用自己的帧网格。
pub fn analyze_stn_with_frame_count(
    samples: &[f32],
    sample_rate: f32,
    hop_size: usize,
    window_size: usize,
    frame_count: usize,
) -> StnAnalysis {
    let mut analysis = StnAnalysis {
        frame_count,
        hop_size,
        low_energy: vec![0.0; frame_count],
        mid_energy: vec![0.0; frame_count],
        high_energy: vec![0.0; frame_count],
        global_envelope: vec![0.0; frame_count],
        transient_energy: vec![0.0; frame_count],
        tonal_energy: vec![0.0; frame_count],
        noise_energy: vec![0.0; frame_count],
        frame_flux: vec![0.0; frame_count],
        events: Vec::new(),
    };

    if frame_count == 0 || hop_size == 0 || window_size < 4 || sample_rate <= 0.0 {
        return analysis;
    }

    let half = window_size / 2;
    let hann = hann_window(window_size);
    let mut planner = FftPlanner::<f32>::new();
    let fft = planner.plan_fft_forward(window_size);
    let mut buffer = vec![Complex::new(0.0, 0.0); window_size];
    let mut spec = vec![0.0f32; frame_count * half];
    let mut prev_mag = vec![0.0f32; half];

    for frame in 0..frame_count {
        let start = frame * hop_size;
        let mut sum_sq = 0.0f32;
        for i in 0..window_size {
            let sample = samples.get(start + i).copied().unwrap_or(0.0);
            sum_sq += sample * sample;
            let windowed = sample * hann[i];
            buffer[i] = Complex::new(windowed, 0.0);
        }
        analysis.global_envelope[frame] = (sum_sq / window_size as f32).sqrt();

        fft.process(&mut buffer);

        let mut flux_num = 0.0f32;
        let mut flux_den = 0.0f32;
        let mut low = 0.0f32;
        let mut mid = 0.0f32;
        let mut high = 0.0f32;
        let mut low_n = 0usize;
        let mut mid_n = 0usize;
        let mut high_n = 0usize;

        for k in 1..half {
            let mag = buffer[k].norm();
            spec[frame * half + k] = mag;
            let freq = k as f32 * sample_rate / window_size as f32;
            let power = mag * mag;
            if freq < LOW_CUTOFF_HZ {
                low += power;
                low_n += 1;
            } else if freq < HIGH_CUTOFF_HZ {
                mid += power;
                mid_n += 1;
            } else {
                high += power;
                high_n += 1;
            }
            if frame > 0 {
                flux_num += (mag - prev_mag[k]).max(0.0);
                flux_den += mag;
            }
            prev_mag[k] = mag;
        }

        analysis.low_energy[frame] = band_norm(low, low_n);
        analysis.mid_energy[frame] = band_norm(mid, mid_n);
        analysis.high_energy[frame] = band_norm(high, high_n);
        if frame > 0 {
            analysis.frame_flux[frame] = (flux_num / (flux_den + 1e-8)).min(1.0);
        }
    }

    let mut time_buf = Vec::with_capacity((TIME_MEDIAN_RADIUS as usize) * 2 + 1);
    let mut freq_buf = Vec::with_capacity((FREQ_MEDIAN_RADIUS as usize) * 2 + 1);
    let last_frame = frame_count as isize - 1;
    let last_bin = half as isize - 1;

    for frame in 0..frame_count {
        let mut transient = 0.0f32;
        let mut tonal = 0.0f32;
        let mut noise = 0.0f32;

        for k in 1..half {
            time_buf.clear();
            let center = frame as isize;
            for t in (center - TIME_MEDIAN_RADIUS)..=(center + TIME_MEDIAN_RADIUS) {
                let tc = t.clamp(0, last_frame) as usize;
                time_buf.push(spec[tc * half + k]);
            }
            let harmonic = median_mut(&mut time_buf);

            freq_buf.clear();
            let bin = k as isize;
            for b in (bin - FREQ_MEDIAN_RADIUS)..=(bin + FREQ_MEDIAN_RADIUS) {
                let bc = b.clamp(0, last_bin) as usize;
                freq_buf.push(spec[frame * half + bc]);
            }
            let percussive = median_mut(&mut freq_buf);

            let power = {
                let mag = spec[frame * half + k];
                mag * mag
            };
            if harmonic > SEPARATION_BETA * percussive {
                tonal += power;
            } else if percussive > SEPARATION_BETA * harmonic {
                transient += power;
            } else {
                noise += power;
            }
        }

        analysis.transient_energy[frame] = transient;
        analysis.tonal_energy[frame] = tonal;
        analysis.noise_energy[frame] = noise;
    }

    analysis.events = segment_events(
        &analysis.transient_energy,
        &analysis.tonal_energy,
        &analysis.noise_energy,
        &analysis.frame_flux,
        None,
        sample_rate,
        hop_size,
        &SegmentationParams::default(),
    );
    analysis
}

pub fn segment_events(
    transient: &[f32],
    tonal: &[f32],
    noise: &[f32],
    flux: &[f32],
    pitch_hz: Option<&[f32]>,
    sample_rate: f32,
    hop_size: usize,
    params: &SegmentationParams,
) -> Vec<ReferenceEvent> {
    let n = transient.len().min(tonal.len()).min(noise.len());
    if n == 0 || hop_size == 0 || sample_rate <= 0.0 {
        return Vec::new();
    }

    let frame_secs = hop_size as f32 / sample_rate;
    let mut total = vec![0.0f32; n];
    let mut peak = 0.0f32;
    for i in 0..n {
        total[i] = transient[i].max(0.0) + tonal[i].max(0.0) + noise[i].max(0.0);
        if total[i] > peak {
            peak = total[i];
        }
    }
    if peak < 1e-8 {
        return Vec::new();
    }

    let gate = params.energy_gate.max(0.0) * peak;
    let mut classes = vec![FrameClass::Gap; n];
    for i in 0..n {
        if total[i] < gate {
            continue;
        }
        let tr = transient[i].max(0.0);
        let ton = tonal[i].max(0.0);
        let noi = noise[i].max(0.0);
        let share = tr / (total[i] + 1e-12);
        let frame_flux = flux.get(i).copied().unwrap_or(0.0);
        let percussive = share >= params.impact_share && tr >= ton && tr >= noi;
        let onset = frame_flux >= ONSET_FLUX && share >= ONSET_TRANSIENT_SHARE && tr >= noi;
        if percussive || onset {
            classes[i] = FrameClass::Impact;
        } else if ton >= noi {
            classes[i] = FrameClass::Tonal;
        } else {
            classes[i] = FrameClass::Noise;
        }
    }

    let mut runs = run_length(&classes);
    runs = bridge_gaps(runs, frame_secs, params.bridge_gap_secs);
    runs = merge_same(runs);
    // 密连击先按峰值拆开，再让超长的单次连续瞬态改记成纹理。
    runs = split_long_impacts(
        runs,
        transient,
        frame_secs,
        params.impact_max_secs,
        params.min_event_secs,
    );
    runs = merge_same(runs);
    reclassify_long_impacts(&mut runs, frame_secs, params.impact_max_secs);
    runs = merge_same(runs);
    runs = absorb_short(runs, frame_secs, params.min_event_secs);
    runs = merge_same(runs);
    reclassify_long_impacts(&mut runs, frame_secs, params.impact_max_secs);
    runs = merge_same(runs);

    let mut events = Vec::new();
    for run in runs {
        if run.end <= run.start {
            continue;
        }
        let dur = (run.end - run.start) as f32 * frame_secs;
        if run.class != FrameClass::Impact && dur < params.min_event_secs * 0.5 {
            continue;
        }
        let kind = match run.class {
            FrameClass::Impact => ReferenceEventKind::Impact,
            FrameClass::Tonal => ReferenceEventKind::TonalTexture,
            FrameClass::Noise => ReferenceEventKind::NoiseTexture,
            FrameClass::Gap => continue,
        };
        events.push(event_from_run(
            kind, run.start, run.end, transient, tonal, noise, flux, pitch_hz, frame_secs,
        ));
    }
    events
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum FrameClass {
    Gap,
    Impact,
    Tonal,
    Noise,
}

#[derive(Clone, Copy)]
struct Run {
    class: FrameClass,
    start: usize,
    end: usize,
}

fn run_length(classes: &[FrameClass]) -> Vec<Run> {
    let mut runs = Vec::new();
    let mut i = 0;
    while i < classes.len() {
        let class = classes[i];
        let mut j = i + 1;
        while j < classes.len() && classes[j] == class {
            j += 1;
        }
        runs.push(Run {
            class,
            start: i,
            end: j,
        });
        i = j;
    }
    runs
}

fn bridge_gaps(runs: Vec<Run>, frame_secs: f32, bridge_gap_secs: f32) -> Vec<Run> {
    let mut out: Vec<Run> = Vec::new();
    for run in runs {
        if run.class == FrameClass::Gap {
            let dur = (run.end - run.start) as f32 * frame_secs;
            if dur <= bridge_gap_secs {
                if let Some(prev) = out.last_mut() {
                    if prev.class != FrameClass::Gap {
                        prev.end = run.end;
                    }
                }
            }
            continue;
        }
        out.push(run);
    }
    out
}

fn merge_same(runs: Vec<Run>) -> Vec<Run> {
    let mut out: Vec<Run> = Vec::new();
    for run in runs {
        if let Some(prev) = out.last_mut() {
            // 只合并时间上相接的同类段。静音被丢掉之后，前后两次冲击不能黏成一段。
            if prev.class == run.class && prev.end == run.start {
                prev.end = run.end;
                continue;
            }
        }
        out.push(run);
    }
    out
}

const PEAK_FRACTION: f32 = 0.45;
const VALLEY_RATIO: f32 = 0.72;
const MIN_PEAK_SEPARATION: usize = 3;

fn find_roll_peaks(transient: &[f32], start: usize, end: usize) -> Vec<usize> {
    if end.saturating_sub(start) < 3 {
        return Vec::new();
    }
    let mut max = 0.0f32;
    for value in transient.iter().take(end).skip(start) {
        max = max.max(*value);
    }
    if max <= 1e-8 {
        return Vec::new();
    }
    let floor = max * PEAK_FRACTION;
    let mut raw = Vec::new();
    for i in start..end {
        let value = transient[i];
        if value < floor {
            continue;
        }
        let prev = if i > start { transient[i - 1] } else { -1.0 };
        let next = if i + 1 < end { transient[i + 1] } else { -1.0 };
        let is_peak = if i == start {
            value > next
        } else if i + 1 == end {
            value > prev
        } else {
            value > prev && value >= next
        };
        if is_peak {
            raw.push(i);
        }
    }
    let mut accepted = Vec::new();
    for peak in raw {
        if let Some(&last) = accepted.last() {
            if peak - last < MIN_PEAK_SEPARATION {
                if transient[peak] > transient[last] {
                    *accepted.last_mut().unwrap() = peak;
                }
                continue;
            }
            let mut valley = f32::INFINITY;
            for value in transient.iter().take(peak).skip(last + 1) {
                valley = valley.min(*value);
            }
            let limit = VALLEY_RATIO * transient[last].min(transient[peak]);
            if valley <= limit {
                accepted.push(peak);
            } else if transient[peak] > transient[last] {
                *accepted.last_mut().unwrap() = peak;
            }
        } else {
            accepted.push(peak);
        }
    }
    accepted
}

fn valley_index(transient: &[f32], left_peak: usize, right_peak: usize) -> usize {
    let mut at = left_peak + 1;
    let mut best = transient[at];
    for i in (left_peak + 1)..right_peak {
        if transient[i] < best {
            best = transient[i];
            at = i;
        }
    }
    at
}

/// 一段超长 impact 里如果有多个明显峰值，按峰拆开；平坦的长瞬态不动。
fn split_long_impacts(
    runs: Vec<Run>,
    transient: &[f32],
    frame_secs: f32,
    impact_max_secs: f32,
    min_event_secs: f32,
) -> Vec<Run> {
    let mut out = Vec::new();
    let max_frames = ((impact_max_secs / frame_secs).floor() as usize).max(1);
    let half = (max_frames / 2).max(1);
    for run in runs {
        let dur = (run.end - run.start) as f32 * frame_secs;
        if run.class != FrameClass::Impact || dur <= impact_max_secs {
            out.push(run);
            continue;
        }
        let peaks = find_roll_peaks(transient, run.start, run.end);
        if peaks.len() < 2 {
            out.push(run);
            continue;
        }
        let mut windows = Vec::new();
        for (p, &peak) in peaks.iter().enumerate() {
            let left_limit = if p == 0 {
                run.start
            } else {
                valley_index(transient, peaks[p - 1], peak) + 1
            };
            let right_limit = if p + 1 == peaks.len() {
                run.end
            } else {
                valley_index(transient, peak, peaks[p + 1])
            };
            let mut left = left_limit.max(peak.saturating_sub(half));
            let mut right = right_limit.min(left + max_frames);
            if peak >= right {
                right = right_limit.min(peak + 1);
                left = left_limit.max(right.saturating_sub(max_frames));
            }
            if right > left {
                windows.push((left, right));
            }
        }
        let mut cursor = run.start;
        for (start, end) in windows {
            let mut start = start;
            let end = end;
            if start < cursor {
                start = cursor;
            }
            if out
                .last()
                .is_some_and(|prev: &Run| prev.class == FrameClass::Impact)
                && start <= cursor
                && end > cursor + 1
            {
                out.push(Run {
                    class: FrameClass::Gap,
                    start: cursor,
                    end: cursor + 1,
                });
                start = cursor + 1;
            }
            if start > cursor {
                let hole_secs = (start - cursor) as f32 * frame_secs;
                out.push(Run {
                    class: if hole_secs < min_event_secs {
                        FrameClass::Gap
                    } else {
                        FrameClass::Noise
                    },
                    start: cursor,
                    end: start,
                });
            }
            if end > start {
                out.push(Run {
                    class: FrameClass::Impact,
                    start,
                    end,
                });
                cursor = end;
            }
        }
        if cursor < run.end {
            let hole_secs = (run.end - cursor) as f32 * frame_secs;
            out.push(Run {
                class: if hole_secs < min_event_secs {
                    FrameClass::Gap
                } else {
                    FrameClass::Noise
                },
                start: cursor,
                end: run.end,
            });
        }
    }
    out
}

fn reclassify_long_impacts(runs: &mut [Run], frame_secs: f32, impact_max_secs: f32) {
    for run in runs {
        let dur = (run.end - run.start) as f32 * frame_secs;
        if run.class == FrameClass::Impact && dur > impact_max_secs {
            run.class = FrameClass::Noise;
        }
    }
}

fn absorb_short(runs: Vec<Run>, frame_secs: f32, min_event_secs: f32) -> Vec<Run> {
    let mut out: Vec<Run> = Vec::new();
    for (i, run) in runs.iter().enumerate() {
        let dur = (run.end - run.start) as f32 * frame_secs;
        let short = run.class != FrameClass::Impact && dur < min_event_secs;
        let next = runs.get(i + 1);
        let earlier_is_impact = out.len() >= 2
            && out[out.len() - 2].class == FrameClass::Impact
            && out[out.len() - 2].end == out[out.len() - 1].start;
        if let Some(prev) = out.last_mut() {
            if prev.end == run.start {
                if short {
                    // 两次冲击之间的短间隔要留下来，否则 merge 会把一轮连击粘成一段。
                    let bridges_impacts = prev.class == FrameClass::Impact
                        && next.is_some_and(|next| {
                            next.class == FrameClass::Impact && next.start == run.end
                        });
                    if !bridges_impacts {
                        prev.end = run.end;
                        continue;
                    }
                } else {
                    let prev_dur = (prev.end - prev.start) as f32 * frame_secs;
                    let prev_short = prev.class != FrameClass::Impact && prev_dur < min_event_secs;
                    if prev_short {
                        // 不要把下一次冲击往回吞掉峰值之间留下的间隔。
                        let bridges_impacts = earlier_is_impact && run.class == FrameClass::Impact;
                        if !bridges_impacts {
                            let start = prev.start;
                            *prev = *run;
                            prev.start = start;
                            continue;
                        }
                    }
                }
            }
        }
        out.push(*run);
    }
    out
}

fn event_from_run(
    kind: ReferenceEventKind,
    start_frame: usize,
    end_frame: usize,
    transient: &[f32],
    tonal: &[f32],
    noise: &[f32],
    flux: &[f32],
    pitch_hz: Option<&[f32]>,
    frame_secs: f32,
) -> ReferenceEvent {
    let slice = start_frame..end_frame;
    let count = (end_frame - start_frame).max(1) as f32;
    let mean = |data: &[f32]| {
        data.get(slice.clone())
            .map(|s| s.iter().sum::<f32>() / count)
            .unwrap_or(0.0)
    };
    let mut flux_sum = 0.0f32;
    for value in flux.get(slice.clone()).unwrap_or(&[]) {
        flux_sum += value.clamp(0.0, 1.0);
    }
    ReferenceEvent {
        kind,
        start: start_frame as f32 * frame_secs,
        end: end_frame as f32 * frame_secs,
        pitch: pitch_for_range(pitch_hz, start_frame, end_frame),
        flux: (flux_sum / count).clamp(0.0, 1.0),
        transient_energy: mean(transient),
        tonal_energy: mean(tonal),
        noise_energy: mean(noise),
    }
}

fn pitch_for_range(pitch_hz: Option<&[f32]>, start_frame: usize, end_frame: usize) -> Option<f32> {
    let pitches = pitch_hz?;
    let mut values = Vec::new();
    for frame in start_frame..end_frame {
        if let Some(&hz) = pitches.get(frame) {
            if hz > 0.0 && hz.is_finite() {
                values.push(hz);
            }
        }
    }
    let frames = end_frame.saturating_sub(start_frame);
    if frames == 0 || values.len() * 10 < frames * 3 {
        return None;
    }
    Some(median_mut(&mut values))
}

fn band_norm(power: f32, bins: usize) -> f32 {
    if bins == 0 {
        0.0
    } else {
        (power / bins as f32).sqrt()
    }
}

fn hann_window(size: usize) -> Vec<f32> {
    if size <= 1 {
        return vec![1.0; size];
    }
    (0..size)
        .map(|i| {
            let phase = std::f32::consts::TAU * i as f32 / (size - 1) as f32;
            0.5 * (1.0 - phase.cos())
        })
        .collect()
}

fn median_mut(buf: &mut [f32]) -> f32 {
    if buf.is_empty() {
        return 0.0;
    }
    buf.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let mid = buf.len() / 2;
    if buf.len() % 2 == 0 {
        0.5 * (buf[mid - 1] + buf[mid])
    } else {
        buf[mid]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sine(freq: f32, seconds: f32, sample_rate: f32, amp: f32) -> Vec<f32> {
        let n = (seconds * sample_rate) as usize;
        (0..n)
            .map(|i| (std::f32::consts::TAU * freq * i as f32 / sample_rate).sin() * amp)
            .collect()
    }

    fn noise(seconds: f32, sample_rate: f32, amp: f32) -> Vec<f32> {
        let n = (seconds * sample_rate) as usize;
        let mut state = 0x1234_5678u32;
        let mut out = Vec::with_capacity(n);
        for _ in 0..n {
            state = state.wrapping_mul(1664525).wrapping_add(1013904223);
            let unit = ((state >> 8) as f32) / (1u32 << 24) as f32;
            out.push((unit * 2.0 - 1.0) * amp);
        }
        out
    }

    fn impulses(seconds: f32, sample_rate: f32, period: f32) -> Vec<f32> {
        let n = (seconds * sample_rate) as usize;
        let mut out = vec![0.0f32; n];
        let step = (period * sample_rate) as usize;
        let mut at = window_center_offset(512, 1024);
        while at < n {
            for k in 0..4 {
                if at + k < n {
                    out[at + k] = 1.0;
                }
            }
            at += step.max(1);
        }
        out
    }

    fn window_center_offset(hop: usize, window: usize) -> usize {
        hop + window / 2
    }

    fn sum(values: &[f32]) -> f32 {
        values.iter().sum()
    }

    fn kind_duration(events: &[ReferenceEvent], kind: ReferenceEventKind) -> f32 {
        events
            .iter()
            .filter(|event| event.kind == kind)
            .map(|event| event.end - event.start)
            .sum()
    }

    #[test]
    fn sine_is_tonal_and_lands_in_its_band() {
        let sample_rate = 44100.0;
        let low = analyze_stn(&sine(100.0, 1.0, sample_rate, 0.6), sample_rate, 512, 1024);
        let mid = analyze_stn(&sine(1000.0, 1.0, sample_rate, 0.6), sample_rate, 512, 1024);
        let high = analyze_stn(&sine(6000.0, 1.0, sample_rate, 0.6), sample_rate, 512, 1024);

        assert!(
            sum(&low.low_energy) > sum(&low.mid_energy) * 2.0,
            "100Hz should be low"
        );
        assert!(
            sum(&mid.mid_energy) > sum(&mid.low_energy) * 2.0,
            "1kHz should be mid"
        );
        assert!(
            sum(&mid.mid_energy) > sum(&mid.high_energy) * 2.0,
            "1kHz should not be high"
        );
        assert!(
            sum(&high.high_energy) > sum(&high.mid_energy),
            "6kHz should be high"
        );

        let tonal = sum(&mid.tonal_energy);
        let transient = sum(&mid.transient_energy);
        let noise = sum(&mid.noise_energy);
        assert!(
            tonal > transient * 2.0 && tonal > noise * 2.0,
            "sine STN tonal={tonal} transient={transient} noise={noise}"
        );
        assert!(kind_duration(&mid.events, ReferenceEventKind::TonalTexture) > 0.6);
        assert!(mid
            .frame_flux
            .iter()
            .all(|value| *value >= 0.0 && *value <= 1.0));
    }

    #[test]
    fn impulses_become_impacts() {
        let sample_rate = 44100.0;
        let analysis = analyze_stn(&impulses(1.0, sample_rate, 0.25), sample_rate, 512, 1024);
        let transient = sum(&analysis.transient_energy);
        let tonal = sum(&analysis.tonal_energy);
        assert!(
            transient > tonal,
            "impulse transient={transient} tonal={tonal} noise={}",
            sum(&analysis.noise_energy)
        );
        let impacts = analysis
            .events
            .iter()
            .filter(|event| event.kind == ReferenceEventKind::Impact)
            .count();
        assert!(
            impacts >= 2,
            "expected multiple impacts, got {impacts} from {:?}",
            analysis
                .events
                .iter()
                .map(|e| (e.kind, e.start, e.end))
                .collect::<Vec<_>>()
        );
    }

    #[test]
    fn noise_becomes_noise_texture() {
        let sample_rate = 44100.0;
        let analysis = analyze_stn(&noise(1.0, sample_rate, 0.4), sample_rate, 512, 1024);
        let noise_e = sum(&analysis.noise_energy);
        let tonal = sum(&analysis.tonal_energy);
        let transient = sum(&analysis.transient_energy);
        assert!(
            noise_e > tonal && noise_e > transient,
            "noise STN noise={noise_e} tonal={tonal} transient={transient}"
        );
        assert!(kind_duration(&analysis.events, ReferenceEventKind::NoiseTexture) > 0.4);
    }

    #[test]
    fn silence_has_no_events() {
        let analysis = analyze_stn(&vec![0.0; 44100], 44100.0, 512, 1024);
        assert!(analysis.events.is_empty());
        assert!(sum(&analysis.transient_energy) < 1e-6);
        assert!(sum(&analysis.low_energy) < 1e-6);
    }

    #[test]
    fn crafted_traces_segment_into_three_kinds() {
        let n = 80;
        let mut transient = vec![0.0; n];
        let mut tonal = vec![0.0; n];
        let mut noise = vec![0.0; n];
        let flux = vec![0.05; n];
        for i in 0..6 {
            transient[i] = 1.0;
        }
        for i in 12..40 {
            tonal[i] = 1.0;
        }
        for i in 40..80 {
            noise[i] = 1.0;
        }
        let mut pitches = vec![0.0; n];
        for i in 12..40 {
            pitches[i] = 440.0;
        }

        let events = segment_events(
            &transient,
            &tonal,
            &noise,
            &flux,
            Some(&pitches),
            44100.0,
            512,
            &SegmentationParams::default(),
        );

        assert!(events
            .iter()
            .any(|event| event.kind == ReferenceEventKind::Impact));
        assert!(events
            .iter()
            .any(|event| event.kind == ReferenceEventKind::TonalTexture));
        assert!(events
            .iter()
            .any(|event| event.kind == ReferenceEventKind::NoiseTexture));

        let tonal_event = events
            .iter()
            .find(|event| event.kind == ReferenceEventKind::TonalTexture)
            .unwrap();
        assert_eq!(tonal_event.pitch, Some(440.0));
        assert!(tonal_event.flux < 0.2);

        for pair in events.windows(2) {
            assert!(pair[1].start >= pair[0].end - 1e-4);
            assert!(pair[0].end > pair[0].start);
        }
    }

    #[test]
    fn long_transient_run_is_texture_not_a_hit() {
        let n = 40;
        let transient = vec![1.0; n];
        let tonal = vec![0.0; n];
        let noise = vec![0.0; n];
        let flux = vec![0.1; n];
        let events = segment_events(
            &transient,
            &tonal,
            &noise,
            &flux,
            None,
            44100.0,
            512,
            &SegmentationParams::default(),
        );
        assert!(events
            .iter()
            .all(|event| event.kind != ReferenceEventKind::Impact));
        assert!(events
            .iter()
            .any(|event| event.kind == ReferenceEventKind::NoiseTexture));
    }

    #[test]
    fn dense_roll_stays_separate_impacts() {
        let n = 48;
        let mut transient = vec![0.55f32; n];
        for peak in [3usize, 16, 29, 42] {
            transient[peak] = 1.0;
            if peak > 0 {
                transient[peak - 1] = 0.8;
            }
            if peak + 1 < n {
                transient[peak + 1] = 0.8;
            }
        }
        for valley in [9usize, 22, 35] {
            transient[valley] = 0.4;
        }
        let events = segment_events(
            &transient,
            &vec![0.0; n],
            &vec![0.0; n],
            &vec![0.1; n],
            None,
            44100.0,
            512,
            &SegmentationParams::default(),
        );
        let impacts: Vec<_> = events
            .iter()
            .filter(|event| event.kind == ReferenceEventKind::Impact)
            .collect();
        assert!(
            impacts.len() >= 3,
            "roll collapsed to {} impacts / {:?}",
            impacts.len(),
            events
                .iter()
                .map(|event| (event.kind, event.start, event.end))
                .collect::<Vec<_>>()
        );
        for impact in &impacts {
            assert!(impact.end - impact.start <= 0.18 + 1e-3);
        }
    }

    #[test]
    fn shallow_ripple_on_a_long_transient_stays_texture() {
        let n = 40;
        let mut transient = vec![1.0f32; n];
        for i in (7..n).step_by(8) {
            transient[i] = 0.95;
        }
        let events = segment_events(
            &transient,
            &vec![0.0; n],
            &vec![0.0; n],
            &vec![0.1; n],
            None,
            44100.0,
            512,
            &SegmentationParams::default(),
        );
        assert!(events
            .iter()
            .all(|event| event.kind != ReferenceEventKind::Impact));
    }

    #[test]
    fn higher_energy_gate_drops_quiet_frames() {
        let n = 30;
        let mut tonal = vec![0.05; n];
        for i in 10..20 {
            tonal[i] = 1.0;
        }
        let zeros = vec![0.0; n];
        let flux = vec![0.0; n];
        let open = segment_events(
            &zeros,
            &tonal,
            &zeros,
            &flux,
            None,
            44100.0,
            512,
            &SegmentationParams {
                energy_gate: 0.02,
                ..SegmentationParams::default()
            },
        );
        let closed = segment_events(
            &zeros,
            &tonal,
            &zeros,
            &flux,
            None,
            44100.0,
            512,
            &SegmentationParams {
                energy_gate: 0.2,
                ..SegmentationParams::default()
            },
        );
        let open_dur: f32 = open.iter().map(|event| event.end - event.start).sum();
        let closed_dur: f32 = closed.iter().map(|event| event.end - event.start).sum();
        assert!(open_dur > closed_dur);
        assert!(closed
            .iter()
            .all(|event| event.kind == ReferenceEventKind::TonalTexture));
    }
}
