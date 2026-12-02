/**
 * 参考音频分析：低/中/高频能量 + STN 轨迹 + 事件草稿
 *
 * 低/中/高频切点来自 FREQUENCY_BANDS（250 Hz / 4 kHz）。
 * STN 使用中值滤波的三路硬掩蔽，规则与 core/src/stn.rs 一致：
 * 沿时间的中值偏向调性，沿频率的中值偏向瞬态，其余记为噪声。
 * 这是参考轨上的可编辑草稿，不会把素材自动拆成层。
 *
 * 实时页面走这里，而不是 WASM。GrainScheduler 才是播放路径；
 * LookaheadScheduler 调用的 window.engine_tick 没有接到 wasm-bindgen 的导出。
 */

import {
  DEFAULT_SEGMENTATION,
  FREQUENCY_BANDS,
  ReferenceAnalysis,
  ReferenceEvent,
  ReferenceEventKind,
  SegmentationThresholds,
} from '../types'

export const ANALYSIS_HOP_SIZE = 512
export const ANALYSIS_FFT_SIZE = 1024

const TIME_MEDIAN_RADIUS = 4
const FREQ_MEDIAN_RADIUS = 8
const SEPARATION_BETA = 2
const ONSET_FLUX = 0.45
const ONSET_TRANSIENT_SHARE = 0.22
const IMPACT_MAX_SECS = 0.18
const BRIDGE_GAP_SECS = 0.06
const MIN_EVENT_SECS = 0.04
const PITCH_CONFIDENCE = 0.35
const PITCH_FRAME_RATIO = 0.3

const ATTACK_COEF = 0.8
const RELEASE_COEF = 0.3

export interface PcmFrameAnalysis {
  hopSize: number
  fftSize: number
  frameCount: number
  lowEnergy: Float32Array
  midEnergy: Float32Array
  highEnergy: Float32Array
  globalEnvelope: Float32Array
  transientEnergy: Float32Array
  tonalEnergy: Float32Array
  noiseEnergy: Float32Array
  frameFlux: Float32Array
}

export interface SegmentableTraces {
  transientEnergy: ArrayLike<number>
  tonalEnergy: ArrayLike<number>
  noiseEnergy: ArrayLike<number>
  frameFlux: ArrayLike<number>
  pitchCurve?: ArrayLike<number>
  pitchConfidence?: ArrayLike<number>
  sampleRate: number
  hopSize: number
  frameCount: number
}

type FrameClass = 'gap' | 'impact' | 'tonal' | 'noise'

interface Run {
  class: FrameClass
  start: number
  end: number
}

export function analyzeReference(
  buffer: AudioBuffer,
  thresholds: SegmentationThresholds = DEFAULT_SEGMENTATION,
): ReferenceAnalysis {
  const data = buffer.getChannelData(0)
  const sampleRate = buffer.sampleRate
  const pcm = analyzeReferencePcm(data, sampleRate)
  smoothBandEnergies(pcm.lowEnergy, pcm.midEnergy, pcm.highEnergy)
  // 三频段共用一个峰值，统计才是 0–100%，频段之间的相对强弱还在。
  // 调度器会再按各自峰值归一化，所以这个缩放不改变触发形状。
  normalizeBandsTogether(pcm.lowEnergy, pcm.midEnergy, pcm.highEnergy)

  const frameCount = pcm.frameCount
  const hopSize = pcm.hopSize
  const pitchCurve = new Float32Array(frameCount)
  const pitchConfidence = new Float32Array(frameCount)
  if (frameCount > 0) {
    detectPitchCurve(data, sampleRate, hopSize, frameCount, pitchCurve, pitchConfidence)
  }

  const draft: ReferenceAnalysis = {
    duration: buffer.duration,
    sampleRate,
    frameCount,
    hopSize,
    lowEnergy: pcm.lowEnergy,
    midEnergy: pcm.midEnergy,
    highEnergy: pcm.highEnergy,
    globalEnvelope: pcm.globalEnvelope,
    impactIndices: [],
    impactTimes: [],
    tonalityScore: 1 - Math.min(zcrVarianceOf(data) * 10, 1),
    pitchCurve,
    pitchConfidence,
    transientEnergy: pcm.transientEnergy,
    tonalEnergy: pcm.tonalEnergy,
    noiseEnergy: pcm.noiseEnergy,
    frameFlux: pcm.frameFlux,
    events: [],
  }

  const events = segmentReferenceEvents(draft, thresholds)
  const analysis = applyReferenceEvents(draft, events)

  console.log('[Analysis] STN reference draft:', {
    frames: frameCount,
    events: analysis.events.length,
    impacts: analysis.events.filter(event => event.kind === 'impact').length,
    tonalTextures: analysis.events.filter(event => event.kind === 'tonalTexture').length,
    noiseTextures: analysis.events.filter(event => event.kind === 'noiseTexture').length,
    pitchFrames: pitchCurve.reduce((count, hz) => count + (hz > 0 ? 1 : 0), 0),
  })

  return analysis
}

/**
 * 对单声道 PCM 做逐帧 FFT。帧数与调度器一致：floor(length / hop)。
 */
export function analyzeReferencePcm(samples: ArrayLike<number>, sampleRate: number): PcmFrameAnalysis {
  const hopSize = ANALYSIS_HOP_SIZE
  const fftSize = ANALYSIS_FFT_SIZE
  const frameCount = hopSize > 0 ? Math.floor(samples.length / hopSize) : 0
  const lowEnergy = new Float32Array(frameCount)
  const midEnergy = new Float32Array(frameCount)
  const highEnergy = new Float32Array(frameCount)
  const globalEnvelope = new Float32Array(frameCount)
  const transientEnergy = new Float32Array(frameCount)
  const tonalEnergy = new Float32Array(frameCount)
  const noiseEnergy = new Float32Array(frameCount)
  const frameFlux = new Float32Array(frameCount)

  if (frameCount === 0 || sampleRate <= 0) {
    return {
      hopSize, fftSize, frameCount,
      lowEnergy, midEnergy, highEnergy, globalEnvelope,
      transientEnergy, tonalEnergy, noiseEnergy, frameFlux,
    }
  }

  const half = fftSize >> 1
  const hann = hannWindow(fftSize)
  const re = new Float32Array(fftSize)
  const im = new Float32Array(fftSize)
  const spec = new Float32Array(frameCount * half)
  const prevMag = new Float32Array(half)
  const lowHz = FREQUENCY_BANDS.LOW_CUTOFF
  const highHz = FREQUENCY_BANDS.HIGH_CUTOFF

  for (let frame = 0; frame < frameCount; frame++) {
    const start = frame * hopSize
    re.fill(0)
    im.fill(0)
    let sumSq = 0
    for (let i = 0; i < fftSize; i++) {
      const sample = start + i < samples.length ? samples[start + i] : 0
      sumSq += sample * sample
      re[i] = sample * hann[i]
    }
    globalEnvelope[frame] = Math.sqrt(sumSq / fftSize)
    fftRadix2(re, im)

    let fluxNum = 0
    let fluxDen = 0
    let low = 0
    let mid = 0
    let high = 0
    let lowN = 0
    let midN = 0
    let highN = 0

    for (let k = 1; k < half; k++) {
      const mag = Math.hypot(re[k], im[k])
      spec[frame * half + k] = mag
      const freq = k * sampleRate / fftSize
      const power = mag * mag
      if (freq < lowHz) {
        low += power
        lowN++
      } else if (freq < highHz) {
        mid += power
        midN++
      } else {
        high += power
        highN++
      }
      if (frame > 0) {
        fluxNum += Math.max(0, mag - prevMag[k])
        fluxDen += mag
      }
      prevMag[k] = mag
    }

    lowEnergy[frame] = bandNorm(low, lowN)
    midEnergy[frame] = bandNorm(mid, midN)
    highEnergy[frame] = bandNorm(high, highN)
    if (frame > 0) {
      frameFlux[frame] = Math.min(1, fluxNum / (fluxDen + 1e-8))
    }
  }

  const timeBuf: number[] = []
  const freqBuf: number[] = []
  const lastFrame = frameCount - 1
  const lastBin = half - 1

  for (let frame = 0; frame < frameCount; frame++) {
    let transient = 0
    let tonal = 0
    let noise = 0
    for (let k = 1; k < half; k++) {
      timeBuf.length = 0
      for (let t = frame - TIME_MEDIAN_RADIUS; t <= frame + TIME_MEDIAN_RADIUS; t++) {
        const tc = clampIndex(t, 0, lastFrame)
        timeBuf.push(spec[tc * half + k])
      }
      const harmonic = median(timeBuf)

      freqBuf.length = 0
      for (let b = k - FREQ_MEDIAN_RADIUS; b <= k + FREQ_MEDIAN_RADIUS; b++) {
        const bc = clampIndex(b, 0, lastBin)
        freqBuf.push(spec[frame * half + bc])
      }
      const percussive = median(freqBuf)
      const mag = spec[frame * half + k]
      const power = mag * mag
      if (harmonic > SEPARATION_BETA * percussive) tonal += power
      else if (percussive > SEPARATION_BETA * harmonic) transient += power
      else noise += power
    }
    transientEnergy[frame] = transient
    tonalEnergy[frame] = tonal
    noiseEnergy[frame] = noise
  }

  return {
    hopSize, fftSize, frameCount,
    lowEnergy, midEnergy, highEnergy, globalEnvelope,
    transientEnergy, tonalEnergy, noiseEnergy, frameFlux,
  }
}

export function smoothBandEnergies(low: Float32Array, mid: Float32Array, high: Float32Array): void {
  let smoothLow = 0
  let smoothMid = 0
  let smoothHigh = 0
  for (let i = 0; i < low.length; i++) {
    smoothLow = approach(smoothLow, low[i])
    smoothMid = approach(smoothMid, mid[i])
    smoothHigh = approach(smoothHigh, high[i])
    low[i] = smoothLow
    mid[i] = smoothMid
    high[i] = smoothHigh
  }
}

function normalizeBandsTogether(low: Float32Array, mid: Float32Array, high: Float32Array): void {
  let peak = 0
  for (const band of [low, mid, high]) {
    for (let i = 0; i < band.length; i++) {
      if (band[i] > peak) peak = band[i]
    }
  }
  if (peak < 1e-8) return
  const scale = 1 / peak
  for (const band of [low, mid, high]) {
    for (let i = 0; i < band.length; i++) band[i] *= scale
  }
}

function approach(current: number, target: number): number {
  const coef = target > current ? ATTACK_COEF : RELEASE_COEF
  return current + (target - current) * coef
}

export function segmentReferenceEvents(
  traces: SegmentableTraces,
  thresholds: SegmentationThresholds = DEFAULT_SEGMENTATION,
): ReferenceEvent[] {
  const n = traces.frameCount
  if (n <= 0 || traces.hopSize <= 0 || traces.sampleRate <= 0) return []

  const frameSecs = traces.hopSize / traces.sampleRate
  const total = new Float32Array(n)
  let peak = 0
  for (let i = 0; i < n; i++) {
    total[i] = Math.max(0, traces.transientEnergy[i] || 0)
      + Math.max(0, traces.tonalEnergy[i] || 0)
      + Math.max(0, traces.noiseEnergy[i] || 0)
    if (total[i] > peak) peak = total[i]
  }
  if (peak < 1e-8) return []

  const gate = Math.max(0, thresholds.energyGate) * peak
  const classes: FrameClass[] = new Array(n).fill('gap')
  for (let i = 0; i < n; i++) {
    if (total[i] < gate) continue
    const tr = Math.max(0, traces.transientEnergy[i] || 0)
    const ton = Math.max(0, traces.tonalEnergy[i] || 0)
    const noi = Math.max(0, traces.noiseEnergy[i] || 0)
    const share = tr / (total[i] + 1e-12)
    const frameFlux = traces.frameFlux[i] || 0
    const percussive = share >= thresholds.impactShare && tr >= ton && tr >= noi
    const onset = frameFlux >= ONSET_FLUX && share >= ONSET_TRANSIENT_SHARE && tr >= noi
    if (percussive || onset) classes[i] = 'impact'
    else if (ton >= noi) classes[i] = 'tonal'
    else classes[i] = 'noise'
  }

  let runs = runLength(classes)
  runs = bridgeGaps(runs, frameSecs, BRIDGE_GAP_SECS)
  runs = mergeSame(runs)
  // 密连击先按峰值拆开，再让超长的单次连续瞬态改记成纹理。
  runs = splitLongImpacts(runs, traces.transientEnergy, frameSecs, IMPACT_MAX_SECS)
  runs = mergeSame(runs)
  reclassifyLongImpacts(runs, frameSecs, IMPACT_MAX_SECS)
  runs = mergeSame(runs)
  runs = absorbShort(runs, frameSecs, MIN_EVENT_SECS)
  runs = mergeSame(runs)
  reclassifyLongImpacts(runs, frameSecs, IMPACT_MAX_SECS)
  runs = mergeSame(runs)

  const events: ReferenceEvent[] = []
  let serial = 0
  for (const run of runs) {
    if (run.end <= run.start) continue
    const dur = (run.end - run.start) * frameSecs
    if (run.class !== 'impact' && dur < MIN_EVENT_SECS * 0.5) continue
    const kind = classToKind(run.class)
    if (!kind) continue
    events.push(eventFromRun(traces, kind, run.start, run.end, frameSecs, `ev-${run.start}-${serial++}`))
  }
  return events
}

/** 手改边界后按同一套特征重算 flux / 音高 / 能量，保留 id 和类型。 */
export function measureEventSpan(
  traces: SegmentableTraces,
  start: number,
  end: number,
  kind: ReferenceEventKind,
  id: string,
): ReferenceEvent {
  const frameSecs = traces.hopSize / traces.sampleRate
  const startFrame = clampIndex(Math.floor(start / frameSecs), 0, Math.max(0, traces.frameCount - 1))
  const endFrame = clampIndex(Math.ceil(end / frameSecs), startFrame + 1, traces.frameCount)
  const measured = eventFromRun(traces, kind, startFrame, endFrame, frameSecs, id)
  return { ...measured, start, end: Math.max(end, start) }
}

/** 用 impact 事件回写 impactTimes，让可视化和调度看到同一份草稿。 */
export function applyReferenceEvents(
  analysis: ReferenceAnalysis,
  events: ReferenceEvent[],
): ReferenceAnalysis {
  const impactTimes: number[] = []
  const impactIndices: number[] = []
  const frameSecs = analysis.hopSize > 0 ? analysis.hopSize / analysis.sampleRate : 0

  for (const event of events) {
    if (event.kind !== 'impact' || frameSecs <= 0) continue
    const startFrame = clampIndex(Math.floor(event.start / frameSecs), 0, Math.max(0, analysis.frameCount - 1))
    const endFrame = clampIndex(Math.ceil(event.end / frameSecs), startFrame + 1, analysis.frameCount)
    let peakFrame = startFrame
    let peak = -1
    for (let i = startFrame; i < endFrame; i++) {
      const value = analysis.transientEnergy[i] || 0
      if (value > peak) {
        peak = value
        peakFrame = i
      }
    }
    impactTimes.push(peakFrame * frameSecs)
    impactIndices.push(peakFrame * analysis.hopSize)
  }

  return { ...analysis, events, impactTimes, impactIndices }
}

function eventFromRun(
  traces: SegmentableTraces,
  kind: ReferenceEventKind,
  startFrame: number,
  endFrame: number,
  frameSecs: number,
  id: string,
): ReferenceEvent {
  const count = Math.max(1, endFrame - startFrame)
  let transient = 0
  let tonal = 0
  let noise = 0
  let flux = 0
  const pitches: number[] = []
  for (let i = startFrame; i < endFrame; i++) {
    transient += traces.transientEnergy[i] || 0
    tonal += traces.tonalEnergy[i] || 0
    noise += traces.noiseEnergy[i] || 0
    flux += Math.min(1, Math.max(0, traces.frameFlux[i] || 0))
    const hz = confidentPitch(traces, i)
    if (hz > 0) pitches.push(hz)
  }
  const pitch = pitches.length * 10 >= count * PITCH_FRAME_RATIO * 10
    ? median(pitches)
    : undefined
  return {
    id,
    kind,
    start: startFrame * frameSecs,
    end: endFrame * frameSecs,
    pitch,
    flux: Math.min(1, flux / count),
    transientEnergy: transient / count,
    tonalEnergy: tonal / count,
    noiseEnergy: noise / count,
  }
}

function confidentPitch(traces: SegmentableTraces, frame: number): number {
  const hz = traces.pitchCurve?.[frame] ?? 0
  if (!(hz > 0) || !Number.isFinite(hz)) return 0
  const confidence = traces.pitchConfidence?.[frame]
  if (confidence === undefined) return hz
  return confidence >= PITCH_CONFIDENCE ? hz : 0
}

function classToKind(frameClass: FrameClass): ReferenceEventKind | null {
  if (frameClass === 'impact') return 'impact'
  if (frameClass === 'tonal') return 'tonalTexture'
  if (frameClass === 'noise') return 'noiseTexture'
  return null
}

function runLength(classes: FrameClass[]): Run[] {
  const runs: Run[] = []
  let i = 0
  while (i < classes.length) {
    const frameClass = classes[i]
    let j = i + 1
    while (j < classes.length && classes[j] === frameClass) j++
    runs.push({ class: frameClass, start: i, end: j })
    i = j
  }
  return runs
}

function bridgeGaps(runs: Run[], frameSecs: number, bridgeGapSecs: number): Run[] {
  const out: Run[] = []
  for (const run of runs) {
    if (run.class === 'gap') {
      const dur = (run.end - run.start) * frameSecs
      if (dur <= bridgeGapSecs) {
        const prev = out[out.length - 1]
        if (prev && prev.class !== 'gap') prev.end = run.end
      }
      continue
    }
    out.push(run)
  }
  return out
}

function mergeSame(runs: Run[]): Run[] {
  const out: Run[] = []
  for (const run of runs) {
    const prev = out[out.length - 1]
    if (prev && prev.class === run.class && prev.end === run.start) {
      prev.end = run.end
      continue
    }
    out.push({ ...run })
  }
  return out
}

function reclassifyLongImpacts(runs: Run[], frameSecs: number, impactMaxSecs: number): void {
  for (const run of runs) {
    const dur = (run.end - run.start) * frameSecs
    if (run.class === 'impact' && dur > impactMaxSecs) run.class = 'noise'
  }
}

function absorbShort(runs: Run[], frameSecs: number, minEventSecs: number): Run[] {
  const out: Run[] = []
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i]
    const dur = (run.end - run.start) * frameSecs
    const short = run.class !== 'impact' && dur < minEventSecs
    const prev = out[out.length - 1]
    const next = runs[i + 1]
    if (prev && prev.end === run.start) {
      if (short) {
        // 两次冲击之间的短间隔要留下来，否则 merge 会把一轮连击粘成一段。
        const bridgesImpacts = prev.class === 'impact'
          && next?.class === 'impact'
          && next.start === run.end
        if (!bridgesImpacts) {
          prev.end = run.end
          continue
        }
      } else {
        const prevDur = (prev.end - prev.start) * frameSecs
        const prevShort = prev.class !== 'impact' && prevDur < minEventSecs
        if (prevShort) {
          const earlier = out[out.length - 2]
          const earlierIsImpact = earlier?.class === 'impact' && earlier.end === prev.start
          // 不要把下一次冲击往回吞掉峰值之间留下的间隔。
          const bridgesImpacts = earlierIsImpact && run.class === 'impact'
          if (!bridgesImpacts) {
            const start = prev.start
            out[out.length - 1] = { ...run, start }
            continue
          }
        }
      }
    }
    out.push({ ...run })
  }
  return out
}

const PEAK_FRACTION = 0.45
const VALLEY_RATIO = 0.72
const MIN_PEAK_SEPARATION = 3

function findRollPeaks(transient: ArrayLike<number>, start: number, end: number): number[] {
  if (end - start < 3) return []
  let max = 0
  for (let i = start; i < end; i++) max = Math.max(max, transient[i] || 0)
  if (max <= 1e-8) return []
  const floor = max * PEAK_FRACTION
  const raw: number[] = []
  for (let i = start; i < end; i++) {
    const value = transient[i] || 0
    if (value < floor) continue
    const prev = i > start ? (transient[i - 1] || 0) : -1
    const next = i + 1 < end ? (transient[i + 1] || 0) : -1
    const isPeak = i === start
      ? value > next
      : i + 1 === end
        ? value > prev
        : value > prev && value >= next
    if (isPeak) raw.push(i)
  }
  const accepted: number[] = []
  for (const peak of raw) {
    const last = accepted[accepted.length - 1]
    if (last === undefined) {
      accepted.push(peak)
      continue
    }
    if (peak - last < MIN_PEAK_SEPARATION) {
      if ((transient[peak] || 0) > (transient[last] || 0)) accepted[accepted.length - 1] = peak
      continue
    }
    let valley = Infinity
    for (let i = last + 1; i < peak; i++) valley = Math.min(valley, transient[i] || 0)
    const limit = VALLEY_RATIO * Math.min(transient[last] || 0, transient[peak] || 0)
    if (valley <= limit) accepted.push(peak)
    else if ((transient[peak] || 0) > (transient[last] || 0)) accepted[accepted.length - 1] = peak
  }
  return accepted
}

function valleyIndex(transient: ArrayLike<number>, leftPeak: number, rightPeak: number): number {
  let at = leftPeak + 1
  let best = transient[at] || 0
  for (let i = leftPeak + 1; i < rightPeak; i++) {
    const value = transient[i] || 0
    if (value < best) {
      best = value
      at = i
    }
  }
  return at
}

/** 一段超长 impact 里如果有多个明显峰值，按峰拆开；平坦的长瞬态不动。 */
function splitLongImpacts(
  runs: Run[],
  transient: ArrayLike<number>,
  frameSecs: number,
  impactMaxSecs: number,
): Run[] {
  const out: Run[] = []
  const maxFrames = Math.max(1, Math.floor(impactMaxSecs / frameSecs))
  const half = Math.max(1, Math.floor(maxFrames / 2))
  for (const run of runs) {
    const dur = (run.end - run.start) * frameSecs
    if (run.class !== 'impact' || dur <= impactMaxSecs) {
      out.push(run)
      continue
    }
    const peaks = findRollPeaks(transient, run.start, run.end)
    if (peaks.length < 2) {
      out.push(run)
      continue
    }
    const windows: Array<{ start: number; end: number }> = []
    for (let p = 0; p < peaks.length; p++) {
      const peak = peaks[p]
      const leftLimit = p === 0 ? run.start : valleyIndex(transient, peaks[p - 1], peak) + 1
      const rightLimit = p === peaks.length - 1 ? run.end : valleyIndex(transient, peak, peaks[p + 1])
      let left = Math.max(leftLimit, peak - half)
      let right = Math.min(rightLimit, left + maxFrames)
      if (peak >= right) {
        right = Math.min(rightLimit, peak + 1)
        left = Math.max(leftLimit, right - maxFrames)
      }
      if (right > left) windows.push({ start: left, end: right })
    }
    let cursor = run.start
    for (const window of windows) {
      let start = window.start
      let end = window.end
      if (start < cursor) start = cursor
      if (out.length > 0 && out[out.length - 1].class === 'impact' && start <= cursor && end > cursor + 1) {
        out.push({ class: 'gap', start: cursor, end: cursor + 1 })
        start = cursor + 1
      }
      if (start > cursor) {
        const holeSecs = (start - cursor) * frameSecs
        out.push({
          class: holeSecs < MIN_EVENT_SECS ? 'gap' : 'noise',
          start: cursor,
          end: start,
        })
      }
      if (end > start) {
        out.push({ class: 'impact', start, end })
        cursor = end
      }
    }
    if (cursor < run.end) {
      const holeSecs = (run.end - cursor) * frameSecs
      out.push({
        class: holeSecs < MIN_EVENT_SECS ? 'gap' : 'noise',
        start: cursor,
        end: run.end,
      })
    }
  }
  return out
}

export function detectPitchCurve(
  data: ArrayLike<number>,
  sampleRate: number,
  hopSize: number,
  frameCount: number,
  pitchCurve: Float32Array,
  pitchConfidence: Float32Array,
): void {
  const pitchHopSize = 4
  const pitchWindowSize = Math.min(4096, Math.floor(sampleRate / 50) * 2)

  for (let frame = 0; frame < frameCount; frame += pitchHopSize) {
    const start = frame * hopSize
    const end = Math.min(start + pitchWindowSize, data.length)

    if (end - start < 1024) {
      pitchCurve[frame] = 0
      pitchConfidence[frame] = 0
    } else {
      const minLag = Math.floor(sampleRate / 2000)
      const maxLag = Math.min(Math.floor(sampleRate / 50), Math.floor((end - start) / 2))
      let bestCorr = 0
      let bestLag = 0
      const peaks: Array<{ lag: number; corr: number }> = []

      for (let lag = minLag; lag < maxLag; lag += 2) {
        let sum = 0
        let sumSqA = 0
        let sumSqB = 0
        const checkLen = Math.min(end - start - lag, 2048)
        for (let i = 0; i < checkLen; i++) {
          const a = data[start + i]
          const b = data[start + i + lag]
          sum += a * b
          sumSqA += a * a
          sumSqB += b * b
        }
        if (sumSqA > 1e-6 && sumSqB > 1e-6) {
          const normCorr = sum / (Math.sqrt(sumSqA) * Math.sqrt(sumSqB))
          if (normCorr > bestCorr) {
            bestCorr = normCorr
            bestLag = lag
          }
          if (normCorr > 0.3) peaks.push({ lag, corr: normCorr })
        }
      }

      // 自相关在每个倍周期都很高，取最短的那个，避免把 440Hz 记成 55Hz。
      if (bestLag > 0 && peaks.length > 0) {
        const floor = bestCorr * 0.95
        for (const peak of peaks) {
          if (peak.corr >= floor && peak.lag < bestLag) bestLag = peak.lag
        }
      }

      if (bestCorr > 0.3 && bestLag > 0) {
        const pitch = sampleRate / bestLag
        if (pitch >= 50 && pitch <= 4000) {
          pitchCurve[frame] = pitch
          pitchConfidence[frame] = bestCorr
        }
      }
    }

    if (frame > 0 && pitchHopSize > 1) {
      const prevFrame = Math.max(0, frame - pitchHopSize)
      const prevPitch = pitchCurve[prevFrame]
      const currPitch = pitchCurve[frame]
      const prevConf = pitchConfidence[prevFrame]
      const currConf = pitchConfidence[frame]
      for (let f = prevFrame + 1; f < frame; f++) {
        if (prevPitch > 0 && currPitch > 0) {
          const t = (f - prevFrame) / pitchHopSize
          pitchCurve[f] = prevPitch + (currPitch - prevPitch) * t
          pitchConfidence[f] = prevConf + (currConf - prevConf) * t
        } else if (currPitch > 0) {
          pitchCurve[f] = currPitch
          pitchConfidence[f] = currConf
        } else if (prevPitch > 0) {
          pitchCurve[f] = prevPitch
          pitchConfidence[f] = prevConf
        }
      }
    }
  }

  const lastDetectedFrame = Math.floor((frameCount - 1) / pitchHopSize) * pitchHopSize
  for (let f = lastDetectedFrame + 1; f < frameCount; f++) {
    pitchCurve[f] = pitchCurve[lastDetectedFrame] || 0
    pitchConfidence[f] = pitchConfidence[lastDetectedFrame] || 0
  }
}

function zcrVarianceOf(data: ArrayLike<number>): number {
  const windowSize = Math.min(1024, Math.floor(data.length / 4))
  if (windowSize < 256) return 0
  const values: number[] = []
  for (let start = 0; start < data.length - windowSize; start += windowSize) {
    let crossings = 0
    for (let i = start + 1; i < start + windowSize; i++) {
      if ((data[i] >= 0 && data[i - 1] < 0) || (data[i] < 0 && data[i - 1] >= 0)) crossings++
    }
    values.push(crossings / windowSize)
  }
  if (values.length < 2) return 0
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length
  return values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length
}

function hannWindow(size: number): Float32Array {
  const window = new Float32Array(size)
  if (size <= 1) {
    window.fill(1)
    return window
  }
  for (let i = 0; i < size; i++) {
    window[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (size - 1)))
  }
  return window
}

function fftRadix2(re: Float32Array, im: Float32Array): void {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      const tr = re[i]
      re[i] = re[j]
      re[j] = tr
      const ti = im[i]
      im[i] = im[j]
      im[j] = ti
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len
    const wlenRe = Math.cos(ang)
    const wlenIm = Math.sin(ang)
    for (let i = 0; i < n; i += len) {
      let wRe = 1
      let wIm = 0
      const half = len >> 1
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j]
        const uIm = im[i + j]
        const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm
        const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe
        re[i + j] = uRe + vRe
        im[i + j] = uIm + vIm
        re[i + j + half] = uRe - vRe
        im[i + j + half] = uIm - vIm
        const nextRe = wRe * wlenRe - wIm * wlenIm
        wIm = wRe * wlenIm + wIm * wlenRe
        wRe = nextRe
      }
    }
  }
}

function bandNorm(power: number, bins: number): number {
  return bins > 0 ? Math.sqrt(power / bins) : 0
}

function median(values: number[]): number {
  if (values.length === 0) return 0
  const buf = values.slice().sort((a, b) => a - b)
  const mid = buf.length >> 1
  if ((buf.length & 1) === 0) return 0.5 * (buf[mid - 1] + buf[mid])
  return buf[mid]
}

function clampIndex(value: number, min: number, max: number): number {
  if (max < min) return min
  return Math.max(min, Math.min(max, value))
}
