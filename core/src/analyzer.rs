//! 音频分析模块
//!
//! 负责 FFT、RMS、频段能量提取和瞬态检测

use rustfft::{num_complex::Complex, FftPlanner};
use serde::{Deserialize, Serialize};
use std::f32::consts::PI;
use wasm_bindgen::prelude::*;

use crate::stn::{self, ReferenceEvent};

/// 分析结果结构体
#[derive(Serialize, Deserialize, Clone)]
pub struct AnalysisResult {
    /// 采样率
    pub sample_rate: f32,
    /// 时间分辨率（秒/帧）
    pub time_resolution: f32,
    /// 总帧数
    pub frame_count: usize,
    /// 低频能量 (0-250Hz)
    pub low_energy: Vec<f32>,
    /// 中频能量 (250-4000Hz)
    pub mid_energy: Vec<f32>,
    /// 高频能量 (4000Hz+)
    pub high_energy: Vec<f32>,
    /// 总体 RMS
    pub rms: Vec<f32>,
    /// 瞬态标记
    pub impacts: Vec<bool>,
    /// 瞬态帧索引
    pub impact_indices: Vec<usize>,
    /// 瞬态时间点（秒）
    pub impact_times: Vec<f32>,
    /// 调性分数 (0.0 = Noise, 1.0 = Tonal)
    pub tonality_score: f32,
    /// 逐帧瞬态能量（STN）
    #[serde(default)]
    pub transient_energy: Vec<f32>,
    /// 逐帧调性能量（STN）
    #[serde(default)]
    pub tonal_energy: Vec<f32>,
    /// 逐帧噪声能量（STN）
    #[serde(default)]
    pub noise_energy: Vec<f32>,
    /// 逐帧频谱通量，0–1
    #[serde(default)]
    pub frame_flux: Vec<f32>,
    /// 由 STN 轨迹分段得到的事件草稿
    #[serde(default)]
    pub events: Vec<ReferenceEvent>,
}

impl AnalysisResult {
    pub fn new(sample_rate: f32, frame_count: usize, time_resolution: f32) -> Self {
        Self {
            sample_rate,
            time_resolution,
            frame_count,
            low_energy: Vec::with_capacity(frame_count),
            mid_energy: Vec::with_capacity(frame_count),
            high_energy: Vec::with_capacity(frame_count),
            rms: Vec::with_capacity(frame_count),
            impacts: Vec::with_capacity(frame_count),
            impact_indices: Vec::new(),
            impact_times: Vec::new(),
            tonality_score: 0.5,
            transient_energy: Vec::with_capacity(frame_count),
            tonal_energy: Vec::with_capacity(frame_count),
            noise_energy: Vec::with_capacity(frame_count),
            frame_flux: Vec::with_capacity(frame_count),
            events: Vec::new(),
        }
    }
}

/// 音频分析器
#[wasm_bindgen]
pub struct Analyzer {
    sample_rate: f32,
    hop_size: usize,
    window_size: usize,
    // FFT 相关
    fft_planner: FftPlanner<f32>,
    window: Vec<f32>,
    // 瞬态检测参数
    smoothing_factor: f32,
    impact_threshold_multiplier: f32,
    // 频段边界 (Hz)
    low_cutoff: f32,
    mid_cutoff: f32,
    // 缓存的分析结果
    last_result: Option<AnalysisResult>,
}

#[wasm_bindgen]
impl Analyzer {
    /// 创建新的分析器实例
    #[wasm_bindgen(constructor)]
    pub fn new(sample_rate: f32) -> Self {
        let window_size = 2048;
        let window = Self::create_hann_window(window_size);

        Self {
            sample_rate,
            hop_size: 512, // 约 11.6ms @ 44100Hz
            window_size,   // 约 46.4ms @ 44100Hz
            fft_planner: FftPlanner::new(),
            window,
            smoothing_factor: 0.3,
            impact_threshold_multiplier: 2.0,
            low_cutoff: 250.0,
            mid_cutoff: 4000.0,
            last_result: None,
        }
    }

    /// 设置分析参数
    #[wasm_bindgen]
    pub fn set_params(&mut self, hop_size: usize, window_size: usize) {
        self.hop_size = hop_size;
        self.window_size = window_size;
        self.window = Self::create_hann_window(window_size);
    }

    /// 获取时间分辨率
    #[wasm_bindgen]
    pub fn get_time_resolution(&self) -> f32 {
        self.hop_size as f32 / self.sample_rate
    }

    /// 分析音频数据（从指针读取）
    #[wasm_bindgen]
    pub fn analyze_from_ptr(&mut self, ptr: *const f32, len: usize) -> JsValue {
        let samples = unsafe {
            if ptr.is_null() || len == 0 {
                return JsValue::NULL;
            }
            std::slice::from_raw_parts(ptr, len)
        };

        let result = self.analyze(samples);
        self.last_result = Some(result.clone());

        serde_wasm_bindgen::to_value(&result).unwrap_or(JsValue::NULL)
    }

    /// 获取低频能量数组指针（供 JS 直接读取）
    #[wasm_bindgen]
    pub fn get_low_energy_ptr(&self) -> *const f32 {
        match &self.last_result {
            Some(result) => result.low_energy.as_ptr(),
            None => std::ptr::null(),
        }
    }

    /// 获取中频能量数组指针
    #[wasm_bindgen]
    pub fn get_mid_energy_ptr(&self) -> *const f32 {
        match &self.last_result {
            Some(result) => result.mid_energy.as_ptr(),
            None => std::ptr::null(),
        }
    }

    /// 获取高频能量数组指针
    #[wasm_bindgen]
    pub fn get_high_energy_ptr(&self) -> *const f32 {
        match &self.last_result {
            Some(result) => result.high_energy.as_ptr(),
            None => std::ptr::null(),
        }
    }

    /// 获取帧数
    #[wasm_bindgen]
    pub fn get_frame_count(&self) -> usize {
        match &self.last_result {
            Some(result) => result.frame_count,
            None => 0,
        }
    }
}

impl Analyzer {
    /// 创建 Hann 窗函数
    fn create_hann_window(size: usize) -> Vec<f32> {
        (0..size)
            .map(|i| 0.5 * (1.0 - (2.0 * PI * i as f32 / (size - 1) as f32).cos()))
            .collect()
    }

    /// 完整分析流程
    pub fn analyze(&mut self, samples: &[f32]) -> AnalysisResult {
        let num_frames = (samples.len().saturating_sub(self.window_size)) / self.hop_size + 1;
        let time_resolution = self.get_time_resolution();

        let mut result = AnalysisResult::new(self.sample_rate, num_frames, time_resolution);

        // 计算每帧的特征
        for i in 0..num_frames {
            let start = i * self.hop_size;
            let end = (start + self.window_size).min(samples.len());
            let frame = &samples[start..end];

            // RMS
            let rms = self.compute_frame_rms(frame);
            result.rms.push(rms);

            // FFT 并提取频段能量
            let (low, mid, high) = self.compute_band_energies(frame);
            result.low_energy.push(low);
            result.mid_energy.push(mid);
            result.high_energy.push(high);
        }

        // 平滑 RMS
        result.rms = self.smooth_signal(&result.rms);

        // 瞬态检测
        result.impacts = self.detect_impacts(&result.rms);

        // 计算 impact_indices 和 impact_times
        for (i, &is_impact) in result.impacts.iter().enumerate() {
            if is_impact {
                result.impact_indices.push(i * self.hop_size);
                result.impact_times.push(i as f32 * time_resolution);
            }
        }

        // 计算调性分数（基于整体 ZCR 方差）
        result.tonality_score = 1.0 - self.compute_zero_crossing_variance(samples);

        // STN 轨迹与事件草稿。低/中/高频仍由上面的路径产出，避免改动原有频段刻度。
        let stn = stn::analyze_stn_with_frame_count(
            samples,
            self.sample_rate,
            self.hop_size,
            self.window_size,
            num_frames,
        );
        result.transient_energy = stn.transient_energy;
        result.tonal_energy = stn.tonal_energy;
        result.noise_energy = stn.noise_energy;
        result.frame_flux = stn.frame_flux;
        result.events = stn.events;

        result
    }

    /// 计算单帧 RMS
    fn compute_frame_rms(&self, frame: &[f32]) -> f32 {
        let sum_sq: f32 = frame.iter().map(|&x| x * x).sum();
        (sum_sq / frame.len() as f32).sqrt()
    }

    /// 计算滑动窗口 RMS（含平滑）
    pub fn compute_rms(&self, samples: &[f32]) -> Vec<f32> {
        let num_frames = (samples.len().saturating_sub(self.window_size)) / self.hop_size + 1;
        let mut rms_values = Vec::with_capacity(num_frames);

        for i in 0..num_frames {
            let start = i * self.hop_size;
            let end = (start + self.window_size).min(samples.len());
            let window = &samples[start..end];
            let rms = self.compute_frame_rms(window);
            rms_values.push(rms);
        }

        self.smooth_signal(&rms_values)
    }

    /// 信号平滑（指数移动平均）
    fn smooth_signal(&self, signal: &[f32]) -> Vec<f32> {
        if signal.is_empty() {
            return Vec::new();
        }

        let mut smoothed = Vec::with_capacity(signal.len());
        let mut prev = signal[0];

        for &x in signal {
            let smoothed_val = prev * (1.0 - self.smoothing_factor) + x * self.smoothing_factor;
            smoothed.push(smoothed_val);
            prev = smoothed_val;
        }

        smoothed
    }

    /// 使用 FFT 计算频段能量
    fn compute_band_energies(&mut self, frame: &[f32]) -> (f32, f32, f32) {
        let n = self.window_size;

        // 应用窗函数并转换为复数
        let mut buffer: Vec<Complex<f32>> = frame
            .iter()
            .zip(self.window.iter())
            .map(|(&s, &w)| Complex::new(s * w, 0.0))
            .collect();

        // 补零到窗口大小
        buffer.resize(n, Complex::new(0.0, 0.0));

        // 执行 FFT
        let fft = self.fft_planner.plan_fft_forward(n);
        fft.process(&mut buffer);

        // 计算幅度谱（只取前半部分，Nyquist 之前）
        let half_n = n / 2;
        let freq_resolution = self.sample_rate / n as f32;

        // 频段边界（bin 索引）
        let low_bin = (self.low_cutoff / freq_resolution) as usize;
        let mid_bin = (self.mid_cutoff / freq_resolution) as usize;

        let mut low_energy = 0.0f32;
        let mut mid_energy = 0.0f32;
        let mut high_energy = 0.0f32;

        for (i, c) in buffer.iter().take(half_n).enumerate() {
            let magnitude = c.norm();
            let power = magnitude * magnitude;

            if i < low_bin {
                low_energy += power;
            } else if i < mid_bin {
                mid_energy += power;
            } else {
                high_energy += power;
            }
        }

        // 归一化
        let normalize = |e: f32, bins: usize| {
            if bins > 0 {
                (e / bins as f32).sqrt()
            } else {
                0.0
            }
        };

        (
            normalize(low_energy, low_bin),
            normalize(mid_energy, mid_bin - low_bin),
            normalize(high_energy, half_n - mid_bin),
        )
    }

    /// 瞬态检测（动态阈值）
    pub fn detect_impacts(&self, rms: &[f32]) -> Vec<bool> {
        if rms.len() < 3 {
            return vec![false; rms.len()];
        }

        let mut impacts = vec![false; rms.len()];

        // 计算能量导数
        let mut derivatives: Vec<f32> = Vec::with_capacity(rms.len());
        derivatives.push(0.0);
        for i in 1..rms.len() {
            derivatives.push((rms[i] - rms[i - 1]).max(0.0)); // 只关注上升沿
        }

        // 动态阈值：基于局部均值和标准差
        let window_size = 20; // 局部窗口大小
        for i in 0..rms.len() {
            let start = i.saturating_sub(window_size);
            let end = (i + window_size).min(rms.len());
            let local_slice = &derivatives[start..end];

            let local_mean: f32 = local_slice.iter().sum::<f32>() / local_slice.len() as f32;
            let local_std: f32 = (local_slice
                .iter()
                .map(|&x| (x - local_mean).powi(2))
                .sum::<f32>()
                / local_slice.len() as f32)
                .sqrt();

            // 动态阈值 = 均值 + 倍数 * 标准差
            let threshold = local_mean + self.impact_threshold_multiplier * local_std;

            // 最小绝对阈值，防止低音量时误判
            let min_threshold = 0.02;

            if derivatives[i] > threshold.max(min_threshold) {
                impacts[i] = true;
            }
        }

        impacts
    }

    /// 计算频谱质心
    pub fn compute_spectral_centroid(&mut self, frame: &[f32]) -> f32 {
        let n = self.window_size;

        // 应用窗函数并转换为复数
        let mut buffer: Vec<Complex<f32>> = frame
            .iter()
            .zip(self.window.iter())
            .map(|(&s, &w)| Complex::new(s * w, 0.0))
            .collect();

        buffer.resize(n, Complex::new(0.0, 0.0));

        let fft = self.fft_planner.plan_fft_forward(n);
        fft.process(&mut buffer);

        let half_n = n / 2;
        let freq_resolution = self.sample_rate / n as f32;

        let mut weighted_sum = 0.0f32;
        let mut magnitude_sum = 0.0f32;

        for (i, c) in buffer.iter().take(half_n).enumerate() {
            let magnitude = c.norm();
            let freq = i as f32 * freq_resolution;

            weighted_sum += freq * magnitude;
            magnitude_sum += magnitude;
        }

        if magnitude_sum > 0.0 {
            weighted_sum / magnitude_sum
        } else {
            0.0
        }
    }

    /// 计算过零率方差（用于区分 Noise/Tonal）
    pub fn compute_zero_crossing_variance(&self, frame: &[f32]) -> f32 {
        if frame.len() < 2 {
            return 0.0;
        }

        let mut crossings = Vec::new();
        let mut last_crossing = 0usize;

        for i in 1..frame.len() {
            if (frame[i] >= 0.0) != (frame[i - 1] >= 0.0) {
                if last_crossing > 0 {
                    crossings.push((i - last_crossing) as f32);
                }
                last_crossing = i;
            }
        }

        if crossings.len() < 2 {
            return 1.0; // 高方差意味着 Noise
        }

        let mean: f32 = crossings.iter().sum::<f32>() / crossings.len() as f32;
        let variance: f32 =
            crossings.iter().map(|&x| (x - mean).powi(2)).sum::<f32>() / crossings.len() as f32;

        // 归一化：低方差 = Tonal (0.0), 高方差 = Noise (1.0)
        let normalized = (variance / (mean * mean + 0.001)).min(1.0);
        normalized
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_rms_computation() {
        let analyzer = Analyzer::new(44100.0);
        let samples: Vec<f32> = (0..4096).map(|i| (i as f32 * 0.01).sin()).collect();
        let rms = analyzer.compute_rms(&samples);
        assert!(!rms.is_empty());
        assert!(rms.iter().all(|&x| x >= 0.0 && x <= 1.0));
    }

    #[test]
    fn test_impact_detection() {
        let analyzer = Analyzer::new(44100.0);
        // 创建一个有明显瞬态的 RMS 序列
        let mut rms = vec![0.1; 50];
        rms[25] = 0.8; // 模拟瞬态
        rms[26] = 0.7;

        let impacts = analyzer.detect_impacts(&rms);
        assert_eq!(impacts.len(), rms.len());
    }

    #[test]
    fn test_analyze_includes_stn_traces() {
        let mut analyzer = Analyzer::new(44100.0);
        let samples: Vec<f32> = (0..44100)
            .map(|i| (2.0 * std::f32::consts::PI * 440.0 * i as f32 / 44100.0).sin() * 0.5)
            .collect();
        let result = analyzer.analyze(&samples);
        assert_eq!(result.transient_energy.len(), result.frame_count);
        assert_eq!(result.tonal_energy.len(), result.frame_count);
        assert_eq!(result.noise_energy.len(), result.frame_count);
        assert_eq!(result.frame_flux.len(), result.frame_count);
        let tonal: f32 = result.tonal_energy.iter().sum();
        let transient: f32 = result.transient_energy.iter().sum();
        assert!(tonal > transient, "tonal {tonal} transient {transient}");
    }

    #[test]
    fn test_hann_window() {
        let window = Analyzer::create_hann_window(1024);
        assert_eq!(window.len(), 1024);
        assert!((window[0] - 0.0).abs() < 0.01);
        assert!((window[512] - 1.0).abs() < 0.01);
    }
}
