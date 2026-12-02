/**
 * GrainScheduler - 颗粒调度器
 * 
 * 基于参考音频能量驱动的颗粒合成引擎
 * 
 * 核心改进：
 * 1. 动态扩展 (Dynamic Expansion) - 指数级跟随，拉开动态范围
 * 2. 纹理匹配 (Texture Matching) - 根据 Spectral Flux 调整颗粒质感
 * 3. 复合打击 (Composite Impact) - 分离 Click 和 Sub
 * 4. 滤波器呼吸 (Filter Breathing) - 滤波器随能量动态变化
 */

import type { Slice, SourceMatrix, ReferenceAnalysis, AppParams } from '../types'
import type { AutomationData } from '../components/ReferenceEditor'
import { attackPoolForBand, grainStartOffset, pickImpactSlice } from './grainSelection'

// ============ 常量 ============

const SCHEDULE_AHEAD_TIME = 0.25   // 预调度时间 (秒)
const SCHEDULE_INTERVAL = 20       // 调度间隔 (毫秒)
// const GRAIN_FADE_TIME = 0.02    // 颗粒淡入淡出时间 (秒) - 目前未使用

// 动态扩展参数
const RELATIVE_TRIGGER_THRESHOLD = 0.03  // 触发阈值 (3%)
const DYNAMIC_EXPONENT = 2.0             // 动态扩展指数

// ============ 状态 ============

interface SchedulerState {
  isPlaying: boolean
  startTime: number
  scheduledUntil: number
  activeNodes: AudioBufferSourceNode[]
  gainNodes: GainNode[]
  intervalId: number | null
  audioContext: AudioContext | null
  compressor: DynamicsCompressorNode | null
  masterGain: GainNode | null
  onComplete: (() => void) | null
  maxLowEnergy: number
  maxMidEnergy: number
  maxHighEnergy: number
  lastCleanupTime: number
  automation: AutomationData | null  // 用户手绘的包络修正
  analysisFrameCount: number         // 分析帧数（用于 Automation 索引）
}

const state: SchedulerState = {
  isPlaying: false,
  startTime: 0,
  scheduledUntil: 0,
  activeNodes: [],
  gainNodes: [],
  intervalId: null,
  audioContext: null,
  compressor: null,
  masterGain: null,
  onComplete: null,
  maxLowEnergy: 1,
  maxMidEnergy: 1,
  maxHighEnergy: 1,
  lastCleanupTime: 0,
  automation: null,
  analysisFrameCount: 0,
}

// ============ 辅助函数 ============

function getMaxEnergy(arr: Float32Array): number {
  let max = 0.001
  for (let i = 0; i < arr.length; i++) {
    if (arr[i] > max) max = arr[i]
  }
  return max
}

/**
 * 获取指定时间点的归一化能量值 (0-1)
 * 支持用户调节的频段增益和手绘的 Automation 包络
 */
function getEnergyAtTime(
  analysis: ReferenceAnalysis,
  time: number,
  params?: { refLowGain?: number; refMidGain?: number; refHighGain?: number }
): { low: number; mid: number; high: number; total: number } {
  const frameIndex = Math.floor((time * analysis.sampleRate) / analysis.hopSize)
  const clampedIndex = Math.max(0, Math.min(frameIndex, analysis.frameCount - 1))
  
  // 获取原始归一化值
  const rawLow = (analysis.lowEnergy[clampedIndex] || 0) / state.maxLowEnergy
  const rawMid = (analysis.midEnergy[clampedIndex] || 0) / state.maxMidEnergy
  const rawHigh = (analysis.highEnergy[clampedIndex] || 0) / state.maxHighEnergy
  
  // 应用用户设定的 Gain（让用户可以调节引擎"听到"的频段强度）
  const lowGain = params?.refLowGain ?? 1.0
  const midGain = params?.refMidGain ?? 1.0
  const highGain = params?.refHighGain ?? 1.0
  
  // 应用用户手绘的 Automation 包络
  let lowAuto = 1.0
  let midAuto = 1.0
  let highAuto = 1.0
  
  if (state.automation && state.analysisFrameCount > 0) {
    // 将当前帧映射到 Automation 数组索引
    const autoIndex = Math.floor((clampedIndex / analysis.frameCount) * state.analysisFrameCount)
    const clampedAutoIndex = Math.max(0, Math.min(autoIndex, state.analysisFrameCount - 1))
    
    if (state.automation.low) {
      lowAuto = state.automation.low[clampedAutoIndex] ?? 1.0
    }
    if (state.automation.mid) {
      midAuto = state.automation.mid[clampedAutoIndex] ?? 1.0
    }
    if (state.automation.high) {
      highAuto = state.automation.high[clampedAutoIndex] ?? 1.0
    }
  }
  
  const low = rawLow * lowGain * lowAuto
  const mid = rawMid * midGain * midAuto
  const high = rawHigh * highGain * highAuto
  const total = (low + mid + high) / 3
  
  return { low, mid, high, total }
}

/**
 * 计算频谱通量 (Spectral Flux) - 判断是平滑还是颗粒感强
 * 增强版：考虑各频段的独立变化，而不仅仅是总能量
 */
function getSpectralFlux(
  analysis: ReferenceAnalysis, 
  time: number,
  params?: { refLowGain?: number; refMidGain?: number; refHighGain?: number }
): number {
  const step = 0.025  // 更短的时间步长，更敏感
  const current = getEnergyAtTime(analysis, time, params)
  const prev = getEnergyAtTime(analysis, Math.max(0, time - step), params)
  
  // 分别计算各频段的变化量
  const lowFlux = Math.abs(current.low - prev.low)
  const midFlux = Math.abs(current.mid - prev.mid)
  const highFlux = Math.abs(current.high - prev.high)
  
  // 加权组合：高频变化对"颗粒感"影响更大
  // 因为高频内容（如敲击、嘶嘶声）变化快时听感更明显
  const weightedFlux = (lowFlux * 0.3) + (midFlux * 0.4) + (highFlux * 0.6)
  
  // 还考虑向前看一帧，预测性更好
  const future = getEnergyAtTime(analysis, Math.min(time + step, analysis.duration), params)
  const futureFlux = Math.abs(future.total - current.total)
  
  return Math.max(weightedFlux, futureFlux * 0.8)  // 取当前和预测的较大值
}

/**
 * 检查是否在瞬态点附近
 * 支持用户设定的瞬态阈值（过滤弱瞬态）
 */
/** 当前时间落在哪一段参考事件上。没有事件时返回 null，调度退回能量曲线。 */
function findEventAt(analysis: ReferenceAnalysis, time: number) {
  const events = analysis.events
  if (!events || events.length === 0) return null
  for (let i = 0; i < events.length; i++) {
    const event = events[i]
    if (time >= event.start && time < event.end) return event
  }
  return null
}

function isNearImpact(
  analysis: ReferenceAnalysis, 
  time: number, 
  windowMs: number = 50,
  threshold: number = 0,
  params?: { refLowGain?: number; refMidGain?: number; refHighGain?: number }
): boolean {
  const windowSec = windowMs / 1000
  
  // 找到附近的瞬态点
  const nearbyImpact = analysis.impactTimes.find(
    impactTime => Math.abs(time - impactTime) < windowSec
  )
  
  if (!nearbyImpact) return false
  
  // 如果设置了阈值，检查该瞬态点的能量是否足够强
  if (threshold > 0) {
    const energy = getEnergyAtTime(analysis, nearbyImpact, params)
    // 只有能量超过阈值的瞬态才算数
    if (energy.total < threshold) return false
  }
  
  return true
}

/**
 * 从池中随机选择切片
 */
function pickRandomSlice(pool: Slice[]): Slice | null {
  if (pool.length === 0) return null
  return pool[Math.floor(Math.random() * pool.length)]
}

// ============ 音高序列功能 (Linear Pitch Sequencing) ============

/**
 * 获取参考音频在某时刻的音高 (Hz)
 * 返回 0 表示无法检测音高
 */
function getReferencePitch(analysis: ReferenceAnalysis, time: number): { pitch: number; confidence: number } {
  if (!analysis.pitchCurve || !analysis.pitchConfidence) {
    return { pitch: 0, confidence: 0 }
  }
  
  const frameIndex = Math.floor((time * analysis.sampleRate) / analysis.hopSize)
  const clampedIndex = Math.max(0, Math.min(frameIndex, analysis.frameCount - 1))
  
  return {
    pitch: analysis.pitchCurve[clampedIndex] || 0,
    confidence: analysis.pitchConfidence[clampedIndex] || 0
  }
}

/**
 * 获取参考音频的音高变化率（斜率）
 * 用于滑音补偿
 * 返回值：Hz/秒，正值=升调，负值=降调
 */
function getPitchSlope(analysis: ReferenceAnalysis, time: number, windowMs: number = 50): number {
  if (!analysis.pitchCurve) return 0
  
  const windowSec = windowMs / 1000
  const prev = getReferencePitch(analysis, time - windowSec)
  const next = getReferencePitch(analysis, time + windowSec)
  
  // 如果两端都没有有效音高，返回 0
  if (prev.pitch <= 0 || next.pitch <= 0) return 0
  if (prev.confidence < 0.3 || next.confidence < 0.3) return 0
  
  // 计算每秒的音高变化
  const slope = (next.pitch - prev.pitch) / (windowSec * 2)
  
  return slope
}

/**
 * 按音高查找最近的切片 (Nearest Neighbor Search)
 * 用于 Linear Pitch Sequencing 模式
 */
function findNearestSlice(pool: Slice[], targetPitch: number): { slice: Slice | null; rate: number } {
  if (pool.length === 0 || targetPitch <= 0) {
    return { slice: null, rate: 1.0 }
  }
  
  let bestSlice: Slice | null = null
  let bestDiff = Infinity
  
  for (const slice of pool) {
    if (!slice.pitch || slice.pitch <= 0) continue
    
    // 使用音高比例差异（对数空间），这样八度差异是对称的
    const ratio = targetPitch / slice.pitch
    const logDiff = Math.abs(Math.log2(ratio))
    
    if (logDiff < bestDiff) {
      bestDiff = logDiff
      bestSlice = slice
    }
  }
  
  if (!bestSlice || !bestSlice.pitch || bestSlice.pitch <= 0) {
    // 回退：随机选择
    return { slice: pickRandomSlice(pool), rate: 1.0 }
  }
  
  // 计算变调比例：目标音高 / 源音高
  let rate = targetPitch / bestSlice.pitch
  
  // 安全限制：防止极端变调导致失真 (0.5x ~ 2.0x)
  rate = Math.max(0.5, Math.min(2.0, rate))
  
  return { slice: bestSlice, rate }
}

/**
 * 根据参数选择素材池
 * tonalMix: 0.0 = 纯 Noise, 0.5 = 混合, 1.0 = 纯 Tonal
 */
function bandPool(matrix: SourceMatrix, band: 'low' | 'mid' | 'high', tonal: boolean): Slice[] {
  const key = `${band}${tonal ? 'Tonal' : 'Noise'}` as keyof SourceMatrix
  return matrix[key] as Slice[]
}

function selectPool(
  matrix: SourceMatrix,
  band: 'low' | 'mid' | 'high',
  tonalMix: number
): Slice[] {
  const noiseKey = `${band}Noise` as keyof SourceMatrix
  const tonalKey = `${band}Tonal` as keyof SourceMatrix
  
  const noisePool = matrix[noiseKey] as Slice[]
  const tonalPool = matrix[tonalKey] as Slice[]
  
  // tonalMix 范围是 0-1，不是 0-100！
  // 0.0-0.3 = 优先 Noise
  // 0.3-0.7 = 混合
  // 0.7-1.0 = 优先 Tonal
  if (tonalMix < 0.3) {
    return noisePool.length > 0 ? noisePool : tonalPool
  } else if (tonalMix > 0.7) {
    return tonalPool.length > 0 ? tonalPool : noisePool
  } else {
    // 混合模式：按概率随机选择
    const useNoise = Math.random() > tonalMix
    if (useNoise) {
      return noisePool.length > 0 ? noisePool : tonalPool
    } else {
      return tonalPool.length > 0 ? tonalPool : noisePool
    }
  }
}

/**
 * 获取任意可用切片
 */
function getAnySlice(matrix: SourceMatrix): Slice | null {
  const allPools = [
    matrix.lowNoise, matrix.midNoise, matrix.highNoise,
    matrix.lowTonal, matrix.midTonal, matrix.highTonal
  ]
  for (const pool of allPools) {
    if (pool.length > 0) return pickRandomSlice(pool)
  }
  return null
}

/**
 * 播放一个颗粒
 * 
 * sequenceRate: 音高序列模式下的变调比例 (1.0 = 原速)
 * pitchSlope: 音高变化斜率 (Hz/秒)，用于滑音补偿
 */
function playGrain(
  slice: Slice,
  startTime: number,
  gain: number,
  destination: AudioNode,
  ctx: AudioContext,
  params: AppParams,
  isImpact: boolean = false,
  flux: number = 0,
  sequenceRate: number = 1.0,  // 音高序列变调比例
  pitchSlope: number = 0       // 滑音斜率 (Hz/秒)
): { source: AudioBufferSourceNode; gainNode: GainNode } | null {
  try {
    if (!slice || !slice.buffer || slice.buffer.length === 0) return null
    if (!destination || !ctx) return null
  
  const isNoise = !slice.isTonal
  const bufferDuration = slice.buffer.duration
  
  // 根据 Flux 调整颗粒时长（纹理匹配）
  // Flux 高 = 参考音频变化快 → 颗粒短，更碎
  // Flux 低 = 参考音频平滑 → 颗粒长，更连贯
  let durationMultiplier = 1.0
  if (flux > 0.25) {
    durationMultiplier = 0.35  // 非常碎的颗粒
  } else if (flux > 0.12) {
    durationMultiplier = 0.55  // 中等颗粒感
  } else if (flux < 0.03) {
    durationMultiplier = 1.4   // 平滑：延长重叠
  }
  
  // 计算颗粒持续时间（范围扩大）
  const minDuration = isNoise ? 0.025 : 0.020  // 更短的最小值
  const maxDuration = isNoise ? 0.20 : 0.15    // 稍长的最大值
  let duration = Math.min(bufferDuration, maxDuration) * durationMultiplier
  duration = Math.max(duration, minDuration)
  
  if (bufferDuration < minDuration) return null
  
  const source = ctx.createBufferSource()
  source.buffer = slice.buffer
  
  // ===== 音高处理 =====
  // 检查是否启用音高序列模式
  const usePitchSequence = params.enablePitchSequence && sequenceRate !== 1.0
  
  if (usePitchSequence) {
    // ===== 音高序列模式 =====
    // 使用预计算的 sequenceRate 进行变调对齐
    let baseRate = sequenceRate
    
    // 滑音补偿：如果有显著的音高斜率，应用线性 playbackRate 包络
    if (Math.abs(pitchSlope) > 50 && slice.pitch && slice.pitch > 0) {
      // 计算颗粒播放期间的音高变化量
      const pitchDelta = pitchSlope * duration  // Hz
      const endRate = (slice.pitch + pitchDelta) / slice.pitch * sequenceRate
      
      // 限制变化幅度，防止失真
      const clampedEndRate = Math.max(0.5, Math.min(2.0, endRate))
      
      source.playbackRate.setValueAtTime(baseRate, startTime)
      source.playbackRate.linearRampToValueAtTime(clampedEndRate, startTime + duration)
    } else {
      source.playbackRate.value = baseRate
    }
  } else {
    // ===== 原有随机模式 =====
    // 音高处理 - 根据 Flux 动态调整抖动量
    // Flux 高 → 频率变化快 → 更大的音高抖动
    // 基础抖动 ±1.5%，高 Flux 时可达 ±8%
    const baseJitterAmount = 0.015
    const fluxJitterBoost = Math.min(flux * 0.4, 0.08)  // Flux 最多贡献 8%
    const totalJitter = baseJitterAmount + fluxJitterBoost
    const pitchJitter = (Math.random() - 0.5) * 2 * totalJitter
    let baseRate = 1 + pitchJitter
    
    // 复合打击处理
    if (isImpact && params.impactBoost > 0) {
      if (slice.band === 'low') {
        // Body: 音高下潜
        const punch = (params.impactBoost / 100) * 0.6
        source.playbackRate.setValueAtTime(baseRate + punch, startTime)
        source.playbackRate.exponentialRampToValueAtTime(
          Math.max(baseRate, 0.5), 
          startTime + 0.08
        )
      } else if (slice.band === 'high') {
        // Click: 提速增脆
        source.playbackRate.value = baseRate * 1.15
      } else {
        source.playbackRate.value = baseRate
      }
    } else {
      // 非 Impact：根据 Flux 添加微妙的音高漂移
      if (flux > 0.15) {
        // 高变化区域：添加快速音高包络
        source.playbackRate.setValueAtTime(baseRate * (1 + Math.random() * 0.05), startTime)
        source.playbackRate.linearRampToValueAtTime(
          baseRate * (1 - Math.random() * 0.03),
          startTime + duration * 0.5
        )
      } else {
        source.playbackRate.value = baseRate
      }
    }
  }
  
  const gainNode = ctx.createGain()
  const safeGain = Math.max(0.001, Math.min(gain, 1.0))
  
  // 攻击时间（Impact 更快）
  const attackTime = isImpact ? 0.003 : (isNoise ? 0.015 : 0.02)
  const releaseTime = isNoise ? 0.025 : 0.02
  
  // 使用 setTargetAtTime 实现平滑包络
  gainNode.gain.setValueAtTime(0.001, startTime)
  gainNode.gain.setTargetAtTime(safeGain, startTime, attackTime / 2)
  
  const releaseStart = startTime + duration - releaseTime
  if (releaseStart > startTime + attackTime) {
    gainNode.gain.setTargetAtTime(0.001, releaseStart, releaseTime / 2)
  }
  
  // 滤波器呼吸 (Filter Breathing) - 增强版
  // 根据 Flux 和 Gain 动态调整滤波器，模拟频率变化
  let filterNode: BiquadFilterNode | null = null
  if (params.clean > 10 || flux > 0.15) {  // 高 Flux 时也启用滤波器
    filterNode = ctx.createBiquadFilter()
    const intensity = Math.max(params.clean / 100, flux * 2)  // Flux 也影响滤波器强度
    const envelopeFollower = Math.min(gain * 1.5, 1.0)
    
    // Flux 高时添加频率随机抖动，模拟快速频率变化
    const freqJitter = flux > 0.1 ? (Math.random() - 0.5) * 400 * flux : 0
    
    if (slice.band === 'low') {
      filterNode.type = 'lowpass'
      const baseFreq = 180 + freqJitter
      const targetFreq = 250 + envelopeFollower * 800 * intensity + freqJitter
      filterNode.frequency.setValueAtTime(Math.max(baseFreq, 100), startTime)
      filterNode.frequency.linearRampToValueAtTime(targetFreq, startTime + 0.025)
      // 高 Flux 时添加第二次频率变化
      if (flux > 0.15) {
        filterNode.frequency.linearRampToValueAtTime(
          baseFreq + Math.random() * 300, 
          startTime + duration * 0.7
        )
      }
    } else if (slice.band === 'high') {
      filterNode.type = 'highpass'
      const baseFreq = 3500 + freqJitter
      const targetFreq = 3500 - envelopeFollower * 2500 * intensity + freqJitter
      filterNode.frequency.setValueAtTime(Math.max(baseFreq, 1000), startTime)
      filterNode.frequency.linearRampToValueAtTime(Math.max(targetFreq, 800), startTime + 0.025)
    } else {
      filterNode.type = 'bandpass'
      const centerFreq = 600 + envelopeFollower * 1000 + freqJitter
      filterNode.frequency.setValueAtTime(centerFreq, startTime)
      // 高 Flux 时添加"哇音"效果
      if (flux > 0.12) {
        filterNode.frequency.linearRampToValueAtTime(
          centerFreq * (0.8 + Math.random() * 0.4),
          startTime + duration * 0.5
        )
      }
      filterNode.Q.value = 0.8 + flux * 2  // Flux 高时 Q 值更高，更尖锐
    }
  }
  
  // 连接节点
  if (filterNode) {
    source.connect(filterNode)
    filterNode.connect(gainNode)
  } else {
    source.connect(gainNode)
  }
  gainNode.connect(destination)
  
  // 冲击从切片开头播，纹理仍随机偏移，避开梳状滤波。
  const randomOffset = grainStartOffset(isImpact, bufferDuration, duration, Math.random())
  
  source.start(startTime, randomOffset, duration + 0.05)
  
  return { source, gainNode }
  } catch (error) {
    console.warn('[playGrain] Error:', error)
    return null
  }
}

/**
 * 调度颗粒
 */
function scheduleGrains(
  analysis: ReferenceAnalysis,
  matrix: SourceMatrix,
  fromTime: number,
  toTime: number,
  params: AppParams,
  destination: AudioNode,
  ctx: AudioContext
) {
  // 安全检查
  if (!analysis || !matrix || !destination || !ctx) return
  if (fromTime >= toTime) return
  if (toTime - fromTime > 1) return // 防止调度窗口过大
  
  // 增量式清理：每次只清理少量节点，避免一次性 disconnect 造成卡顿
  // 策略：不主动 disconnect，只移除引用，让 Web Audio 自动回收
  const MAX_NODES = 300
  if (state.activeNodes.length > MAX_NODES) {
    // 只移除引用，不调用 disconnect（避免卡顿）
    // Web Audio 节点在播放结束后会自动回收
    const excess = state.activeNodes.length - MAX_NODES
    state.activeNodes = state.activeNodes.slice(excess)
    state.gainNodes = state.gainNodes.slice(excess)
  }
  
  // 计算当前时间段的 Flux（考虑多个时间点的平均）
  // 传入 params 以应用用户调节的频段增益
  const flux = getSpectralFlux(analysis, fromTime, params)
  const fluxAhead = getSpectralFlux(analysis, Math.min(fromTime + 0.05, analysis.duration), params)
  const avgFlux = (flux + fluxAhead) / 2
  
  // 根据 Flux 动态调整密度
  // Flux 高 → 参考音频变化剧烈 → 需要更多颗粒来匹配细节
  let adaptiveDensity = params.density
  if (avgFlux > 0.2) {
    adaptiveDensity *= 2.0  // 高变化区域：密度翻倍
  } else if (avgFlux > 0.1) {
    adaptiveDensity *= 1.5  // 中等变化
  } else if (avgFlux < 0.03) {
    adaptiveDensity *= 0.6  // 平滑区域：减少颗粒
  }
  
  // 计算调度间隔
  // smooth 越大 → 颗粒越密集（间隔越小）→ 声音越顺滑
  // Flux 高 → 间隔更小，颗粒更碎更密
  const maxInterval = 0.05  // 50ms
  const minInterval = 0.015 // 15ms（防止创建过多节点）
  const smoothNormalized = Math.min(params.smooth, 200) / 200  // 0-1
  const baseInterval = maxInterval - (maxInterval - minInterval) * smoothNormalized
  
  // Flux 修正系数（高 Flux 时缩短间隔，但不要太激进）
  let fluxModifier = 1.0
  if (avgFlux > 0.2) {
    fluxModifier = 0.7  // 间隔减少 30%
  } else if (avgFlux > 0.1) {
    fluxModifier = 0.85
  }
  const grainInterval = Math.max(minInterval, baseInterval * fluxModifier)
  
  // 限制每次调度的最大迭代次数
  let iterations = 0
  const maxIterations = 50
  
  for (let time = fromTime; time < toTime && iterations < maxIterations; time += grainInterval) {
    iterations++
    const playbackTime = state.startTime + time
    
    if (playbackTime < ctx.currentTime - 0.02) continue
    if (time > analysis.duration) continue
    
    const energy = getEnergyAtTime(analysis, time, params)
    // 冲击事件强制击发；纹理事件留给下面的密度修正，避免只按响度堆叠。
    const activeEvent = findEventAt(analysis, time)
    const nearImpact = activeEvent?.kind === 'impact'
      || isNearImpact(analysis, time, params.snap, params.transientThreshold, params)
    
    // 动态扩展：使用指数函数
    const expandedEnergy = Math.pow(energy.total, DYNAMIC_EXPONENT)
    
    // 触发判断（Impact 时强制触发）
    const shouldTrigger = expandedEnergy > RELATIVE_TRIGGER_THRESHOLD || nearImpact
    if (!shouldTrigger) continue
    
    // ========================================================
    // [改进] 频段互斥/掩蔽 (Spectral Masking) - 虚拟混音师
    // 当低频霸权时，压制中高频，制造"呼吸感"
    // ========================================================
    const MASKING_THRESHOLD = 0.5  // 低频超过此值时触发掩蔽
    let lowGainMod = 1.0
    let midGainMod = 1.0
    let highGainMod = 1.0
    
    if (energy.low > MASKING_THRESHOLD) {
      // Sidechain 效果：Kick 来了，压低 Pad 和 Hihat
      const maskingAmount = Math.min((energy.low - MASKING_THRESHOLD) * 2, 0.6)
      midGainMod = 1.0 - maskingAmount * 0.5   // 中频压低最多 30%
      highGainMod = 1.0 - maskingAmount * 0.4  // 高频压低最多 24%
    }
    
    // 如果高频非常突出（瞬态），让低频稍微让路
    if (energy.high > 0.6 && energy.low < 0.4) {
      lowGainMod = 0.85
    }
    
    // ========================================================
    // [改进] 基于 Flux 的智能密度控制
    // 平稳时强制单颗粒（清晰），剧烈时允许叠加（爆发）
    // ========================================================
    const localFlux = getSpectralFlux(analysis, time, params)
    let smartDensity = adaptiveDensity
    if (localFlux < 0.05) {
      // 非常平稳：强制单声部，避免堆叠造成的浑浊
      smartDensity = Math.min(smartDensity, 1.0)
    } else if (localFlux > 0.15) {
      // 剧烈变化：允许更高密度
      smartDensity *= 1.3
    }

    if (activeEvent?.kind === 'impact') {
      smartDensity *= 1.25
    } else if (activeEvent) {
      // 纹理段按段内起伏决定疏密：平稳就少铺，起伏大再加颗粒。
      const eventFlux = Math.min(1, Math.max(0, activeEvent.flux))
      if (eventFlux < 0.12) {
        const cap = activeEvent.kind === 'tonalTexture' ? 1.15 : 1.4
        smartDensity = Math.min(smartDensity, cap)
      } else {
        smartDensity *= 1 + eventFlux * 0.35
      }
    }
    
    // Impact Click 层。主颗粒负责起音，这一层只加很轻的高频。
    if (nearImpact && params.impactBoost > 0) {
      const clickAttack = attackPoolForBand(matrix.highNoise, matrix.highTonal)
      const clickPool = clickAttack.length > 0
        ? clickAttack
        : (matrix.highNoise.length > 0 ? matrix.highNoise : matrix.highTonal)
      const clickSlice = clickAttack.length > 0 ? pickImpactSlice(clickPool) : pickRandomSlice(clickPool)
      
      if (clickSlice) {
        const clickGain = 0.4 * (params.impactBoost / 100)
        const result = playGrain(
          clickSlice, playbackTime, clickGain,
          destination, ctx,
          { ...params, snap: 20 }, true, localFlux
        )
        if (result) {
          state.activeNodes.push(result.source)
          state.gainNodes.push(result.gainNode)
        }
      }
    }
    
    // ========================================================
    // 音高序列模式：获取参考音频的当前音高
    // ========================================================
    let refPitch = { pitch: 0, confidence: 0 }
    let pitchSlope = 0
    
    if (params.enablePitchSequence) {
      refPitch = getReferencePitch(analysis, time)
      pitchSlope = getPitchSlope(analysis, time, 30)  // 30ms 窗口
    }
    
    // 常规颗粒
    const bands: Array<'low' | 'mid' | 'high'> = ['low', 'mid', 'high']
    const gainMods = { low: lowGainMod, mid: midGainMod, high: highGainMod }
    
    for (const band of bands) {
      const bandEnergy = energy[band]
      const expandedBandEnergy = Math.pow(bandEnergy, DYNAMIC_EXPONENT)
      
      // 动态扩展后的增益计算（应用频段掩蔽）
      let gain = expandedBandEnergy * 1.8 * gainMods[band]
      
      // Impact 增强
      if (nearImpact && params.impactBoost > 0) {
        gain *= 1 + (params.impactBoost / 80)
        if (band === 'low') gain *= 1.2
      }
      
      gain = Math.min(gain, 0.95)
      
      // 留白：太弱的跳过
      if (gain < 0.03) continue
      
      const attackPool = nearImpact
        ? attackPoolForBand(bandPool(matrix, band, false), bandPool(matrix, band, true))
        : []
      const pool = attackPool.length > 0 ? attackPool : selectPool(matrix, band, params.tonalMix)
      
      // 使用智能密度
      const numGrains = Math.min(2, Math.max(1, Math.round(expandedBandEnergy * smartDensity)))
      
      for (let i = 0; i < numGrains; i++) {
        let slice: Slice | null = null
        let sequenceRate = 1.0
        
        // ========================================================
        // 分支逻辑：根据开关决定行为 (核心隔离)
        // 冲击窗口优先有起音的切片，不再均匀抽频段池。
        // ========================================================
        if (attackPool.length > 0) {
          slice = pickImpactSlice(attackPool)
          sequenceRate = 1.0
        } else if (params.enablePitchSequence && refPitch.pitch > 0 && refPitch.confidence > 0.3) {
          // ===== 模式 A: 音高序列模式 (Linear Mode) =====
          // 使用最近邻搜索找到音高最接近的切片
          const result = findNearestSlice(pool, refPitch.pitch)
          slice = result.slice
          sequenceRate = result.rate
          
          // 如果没找到，回退到随机
          if (!slice) {
            slice = getAnySlice(matrix)
            sequenceRate = 1.0
          }
        } else {
          // ===== 模式 B: 随机模式 (Cloud Mode - 原有逻辑) =====
          slice = pickRandomSlice(pool)
          if (!slice) slice = getAnySlice(matrix)
          sequenceRate = 1.0
        }
        
        if (!slice) continue
        
        const timeOffset = Math.random() * grainInterval * 0.4
        
        // 传递 sequenceRate 和 pitchSlope 给 playGrain
        const result = playGrain(
          slice, playbackTime + timeOffset, gain,
          destination, ctx, params, nearImpact, localFlux,
          sequenceRate, pitchSlope
        )
        
        if (result) {
          state.activeNodes.push(result.source)
          state.gainNodes.push(result.gainNode)
        }
      }
    }
  }
  
  // 移除定期清理：改为在每次调度开始时增量清理
  // 这样可以避免定时器造成的规律性卡顿
}

/**
 * 开始预览播放
 */
export function startGrainPreview(
  audioContext: AudioContext,
  analysis: ReferenceAnalysis,
  matrix: SourceMatrix,
  params: AppParams,
  onComplete?: () => void,
  automation?: AutomationData | null
): void {
  if (state.isPlaying) {
    stopGrainPreview()
  }
  
  console.log('[GrainScheduler] Starting preview...')
  console.log('[GrainScheduler] Analysis duration:', analysis.duration)
  console.log('[GrainScheduler] Impact count:', analysis.impactTimes.length)
  console.log('[GrainScheduler] Events:', analysis.events?.length ?? 0)
  console.log('[GrainScheduler] Automation:', automation ? 'enabled' : 'disabled')
  
  const ctx = audioContext
  state.audioContext = ctx
  state.onComplete = onComplete || null
  state.activeNodes = []
  state.gainNodes = []
  state.lastCleanupTime = 0
  
  // 保存 Automation 数据
  state.automation = automation || null
  state.analysisFrameCount = analysis.frameCount
  
  // 计算归一化因子
  state.maxLowEnergy = getMaxEnergy(analysis.lowEnergy)
  state.maxMidEnergy = getMaxEnergy(analysis.midEnergy)
  state.maxHighEnergy = getMaxEnergy(analysis.highEnergy)
  
  console.log('[GrainScheduler] Max energies:', {
    low: state.maxLowEnergy,
    mid: state.maxMidEnergy,
    high: state.maxHighEnergy,
  })
  
  // 计算素材总数
  const totalSlices = Object.values(matrix).reduce(
    (sum, pool) => sum + (pool as Slice[]).length, 0
  )
  console.log('[GrainScheduler] Total slices:', totalSlices)
  
  if (totalSlices === 0) {
    console.warn('[GrainScheduler] No slices available!')
    return
  }
  
  // 创建压缩器
  state.compressor = ctx.createDynamicsCompressor()
  state.compressor.threshold.value = -15
  state.compressor.knee.value = 15
  state.compressor.ratio.value = 6
  state.compressor.attack.value = 0.003
  state.compressor.release.value = 0.1
  
  state.masterGain = ctx.createGain()
  state.masterGain.gain.value = 0.85
  
  state.compressor.connect(state.masterGain)
  state.masterGain.connect(ctx.destination)
  
  state.isPlaying = true
  state.startTime = ctx.currentTime
  state.scheduledUntil = 0
  
  console.log('[GrainScheduler] Playback started at:', state.startTime)
  
  const scheduleLoop = () => {
    try {
      if (!state.isPlaying || !state.audioContext) return
      
      const ctx = state.audioContext
      
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {})
        return
      }
      
      if (!state.compressor || !state.masterGain) {
        stopGrainPreview()
        return
      }
      
      const currentTime = ctx.currentTime - state.startTime
      const scheduleEnd = currentTime + SCHEDULE_AHEAD_TIME
      const effectiveScheduleEnd = Math.min(scheduleEnd, analysis.duration)
      const fromTime = Math.max(currentTime - 0.005, state.scheduledUntil)
      
      if (effectiveScheduleEnd > fromTime && fromTime < analysis.duration) {
        scheduleGrains(
          analysis, matrix, fromTime, effectiveScheduleEnd,
          params, state.compressor!, ctx
        )
        state.scheduledUntil = effectiveScheduleEnd
      }
      
      // 检查是否播放完成
      if (currentTime >= analysis.duration + 0.5) {
        console.log('[GrainScheduler] Playback complete')
        if (state.onComplete) state.onComplete()
        stopGrainPreview()
      }
    } catch (error) {
      console.error('[GrainScheduler] Error in schedule loop:', error)
      stopGrainPreview()
    }
  }
  
  scheduleLoop()
  state.intervalId = window.setInterval(scheduleLoop, SCHEDULE_INTERVAL)
}

/**
 * 停止预览播放
 */
export function stopGrainPreview(): void {
  console.log('[GrainScheduler] Stopping preview...')
  
  state.isPlaying = false
  state.onComplete = null
  
  if (state.intervalId !== null) {
    clearInterval(state.intervalId)
    state.intervalId = null
  }
  
  // 快速淡出
  const now = state.audioContext?.currentTime || 0
  for (const gain of state.gainNodes) {
    try {
      gain.gain.cancelScheduledValues(now)
      gain.gain.setValueAtTime(Math.max(gain.gain.value, 0.001), now)
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.03)
    } catch {}
  }
  
  // 延迟清理
  setTimeout(() => {
    for (const node of state.activeNodes) {
      try { node.stop(); node.disconnect() } catch {}
    }
    for (const gain of state.gainNodes) {
      try { gain.disconnect() } catch {}
    }
    if (state.compressor) {
      try { state.compressor.disconnect() } catch {}
      state.compressor = null
    }
    if (state.masterGain) {
      try { state.masterGain.disconnect() } catch {}
      state.masterGain = null
    }
    state.activeNodes = []
    state.gainNodes = []
  }, 50)
  
  state.audioContext = null
  console.log('[GrainScheduler] Preview stopped')
}

/**
 * 检查是否正在播放
 */
export function isGrainPreviewPlaying(): boolean {
  return state.isPlaying
}

/**
 * 获取当前播放时间
 */
export function getGrainPreviewTime(): number {
  if (!state.isPlaying || !state.audioContext) return 0
  return state.audioContext.currentTime - state.startTime
}

/**
 * 开始预览播放（带录制功能）
 * 将音频同时输出到扬声器和 MediaStreamDestination（用于录制）
 */
export function startGrainPreviewWithRecording(
  audioContext: AudioContext,
  analysis: ReferenceAnalysis,
  matrix: SourceMatrix,
  params: AppParams,
  recordingDest: MediaStreamAudioDestinationNode,
  onComplete?: () => void,
  automation?: AutomationData | null
): void {
  if (state.isPlaying) {
    stopGrainPreview()
  }
  
  console.log('[GrainScheduler] Starting preview with recording...')
  console.log('[GrainScheduler] Analysis duration:', analysis.duration)
  
  const ctx = audioContext
  state.audioContext = ctx
  state.onComplete = onComplete || null
  state.activeNodes = []
  state.gainNodes = []
  state.lastCleanupTime = 0
  
  state.automation = automation || null
  state.analysisFrameCount = analysis.frameCount
  
  state.maxLowEnergy = getMaxEnergy(analysis.lowEnergy)
  state.maxMidEnergy = getMaxEnergy(analysis.midEnergy)
  state.maxHighEnergy = getMaxEnergy(analysis.highEnergy)
  
  const totalSlices = Object.values(matrix).reduce(
    (sum, pool) => sum + (pool as Slice[]).length, 0
  )
  
  if (totalSlices === 0) {
    console.warn('[GrainScheduler] No slices available!')
    onComplete?.()
    return
  }
  
  // 创建压缩器
  state.compressor = ctx.createDynamicsCompressor()
  state.compressor.threshold.value = -15
  state.compressor.knee.value = 15
  state.compressor.ratio.value = 6
  state.compressor.attack.value = 0.003
  state.compressor.release.value = 0.1
  
  state.masterGain = ctx.createGain()
  state.masterGain.gain.value = 0.85
  
  state.compressor.connect(state.masterGain)
  
  // 同时连接到扬声器和录制目标
  state.masterGain.connect(ctx.destination)     // 扬声器
  state.masterGain.connect(recordingDest)       // 录制
  
  state.isPlaying = true
  state.startTime = ctx.currentTime
  state.scheduledUntil = 0
  
  console.log('[GrainScheduler] Recording started at:', state.startTime)
  
  const scheduleLoop = () => {
    try {
      if (!state.isPlaying || !state.audioContext) return
      
      const ctx = state.audioContext
      const currentTime = ctx.currentTime - state.startTime
      const targetTime = currentTime + SCHEDULE_AHEAD_TIME
      
      // 检查是否播放完成
      if (currentTime >= analysis.duration) {
        console.log('[GrainScheduler] Recording complete')
        stopGrainPreview()
        state.onComplete?.()
        return
      }
      
      // 增量清理（更温和的方式）
      if (state.activeNodes.length > 150 && currentTime - state.lastCleanupTime > 0.5) {
        const numToClean = Math.min(100, state.activeNodes.length - 100)
        for (let i = 0; i < numToClean; i++) {
          const node = state.activeNodes.shift()
          const gain = state.gainNodes.shift()
          try { node?.disconnect() } catch {}
          try { gain?.disconnect() } catch {}
        }
        state.lastCleanupTime = currentTime
      }
      
      if (state.scheduledUntil < targetTime && state.compressor) {
        scheduleGrains(
          analysis, matrix,
          Math.max(state.scheduledUntil, currentTime),
          targetTime,
          params,
          state.compressor,
          ctx
        )
        state.scheduledUntil = targetTime
      }
    } catch (error) {
      console.warn('[GrainScheduler] Schedule error:', error)
    }
  }
  
  scheduleLoop()
  state.intervalId = window.setInterval(scheduleLoop, SCHEDULE_INTERVAL)
}

// ============ 离线渲染 ============

export interface RenderProgress {
  phase: 'scheduling' | 'rendering' | 'encoding' | 'complete'
  progress: number
  message: string
}

/**
 * 离线渲染到 AudioBuffer
 * 使用 OfflineAudioContext 进行快速渲染
 */
export async function renderOffline(
  analysis: ReferenceAnalysis,
  matrix: SourceMatrix,
  params: AppParams,
  onProgress?: (progress: RenderProgress) => void,
  _automation?: AutomationData | null  // TODO: 支持 Automation 离线渲染
): Promise<AudioBuffer> {
  const sampleRate = analysis.sampleRate
  const duration = analysis.duration
  const numSamples = Math.ceil(duration * sampleRate)
  
  // 创建离线上下文
  const offlineCtx = new OfflineAudioContext(2, numSamples, sampleRate)
  
  onProgress?.({
    phase: 'scheduling',
    progress: 0,
    message: '准备渲染...'
  })
  
  // 计算能量最大值
  const maxLowEnergy = getMaxEnergy(analysis.lowEnergy)
  const maxMidEnergy = getMaxEnergy(analysis.midEnergy)
  const maxHighEnergy = getMaxEnergy(analysis.highEnergy)
  
  // 创建主总线
  const masterGain = offlineCtx.createGain()
  masterGain.gain.value = 0.85
  masterGain.connect(offlineCtx.destination)
  
  // 创建压缩器
  const compressor = offlineCtx.createDynamicsCompressor()
  compressor.threshold.value = -12
  compressor.ratio.value = 4
  compressor.attack.value = 0.003
  compressor.release.value = 0.25
  compressor.connect(masterGain)
  
  // 混音总线
  const mixBus = offlineCtx.createGain()
  mixBus.gain.value = 1.0
  mixBus.connect(compressor)
  
  // 计算调度间隔
  const maxInterval = 0.05
  const minInterval = 0.015
  const smoothNormalized = Math.min(params.smooth, 200) / 200
  const baseInterval = maxInterval - (maxInterval - minInterval) * smoothNormalized
  
  // 批量调度所有颗粒
  let scheduledCount = 0
  
  for (let time = 0; time < duration; time += baseInterval) {
    // 更新进度
    if (scheduledCount % 100 === 0) {
      onProgress?.({
        phase: 'scheduling',
        progress: time / duration * 0.5,
        message: `调度颗粒: ${Math.round(time / duration * 100)}%`
      })
      // 让出控制权
      await new Promise(resolve => setTimeout(resolve, 0))
    }
    
    // 获取能量
    const frameIndex = Math.floor((time * sampleRate) / analysis.hopSize)
    const clampedIndex = Math.max(0, Math.min(frameIndex, analysis.frameCount - 1))
    
    const lowGain = params.refLowGain ?? 1.0
    const midGain = params.refMidGain ?? 1.0
    const highGain = params.refHighGain ?? 1.0
    
    const rawLow = (analysis.lowEnergy[clampedIndex] || 0) / maxLowEnergy
    const rawMid = (analysis.midEnergy[clampedIndex] || 0) / maxMidEnergy
    const rawHigh = (analysis.highEnergy[clampedIndex] || 0) / maxHighEnergy
    
    const low = Math.min(rawLow * lowGain, 1.0)
    const mid = Math.min(rawMid * midGain, 1.0)
    const high = Math.min(rawHigh * highGain, 1.0)
    const total = (low + mid + high) / 3
    
    // 动态扩展
    const expandedEnergy = Math.pow(total, DYNAMIC_EXPONENT)
    if (expandedEnergy < RELATIVE_TRIGGER_THRESHOLD) continue
    
    // 获取音高（如果启用音高序列）
    let refPitch = { pitch: 0, confidence: 0 }
    if (params.enablePitchSequence && analysis.pitchCurve) {
      refPitch = {
        pitch: analysis.pitchCurve[clampedIndex] || 0,
        confidence: analysis.pitchConfidence?.[clampedIndex] || 0
      }
    }
    
    // 为每个频段创建颗粒
    const bands: Array<{ band: 'low' | 'mid' | 'high', energy: number }> = [
      { band: 'low', energy: low },
      { band: 'mid', energy: mid },
      { band: 'high', energy: high }
    ]
    
    for (const { band, energy } of bands) {
      const expandedBandEnergy = Math.pow(energy, DYNAMIC_EXPONENT)
      let gain = expandedBandEnergy * 1.8
      gain = Math.min(gain, 0.95)
      if (gain < 0.03) continue
      
      // 选择切片池
      const pool = selectPool(matrix, band, params.tonalMix)
      if (pool.length === 0) continue
      
      // 选择切片
      let slice: Slice | null = null
      let sequenceRate = 1.0
      
      if (params.enablePitchSequence && refPitch.pitch > 0 && refPitch.confidence > 0.3) {
        const result = findNearestSlice(pool, refPitch.pitch)
        slice = result.slice
        sequenceRate = result.rate
      } else {
        slice = pickRandomSlice(pool)
      }
      
      if (!slice || !slice.buffer) continue
      
      // 创建离线节点
      createOfflineGrain(
        offlineCtx,
        mixBus,
        slice,
        time,
        gain,
        params,
        sequenceRate
      )
      
      scheduledCount++
    }
  }
  
  console.log(`[OfflineRender] Scheduled ${scheduledCount} grains`)
  
  onProgress?.({
    phase: 'rendering',
    progress: 0.5,
    message: '渲染音频...'
  })
  
  // 渲染
  const renderedBuffer = await offlineCtx.startRendering()
  
  onProgress?.({
    phase: 'complete',
    progress: 1,
    message: '渲染完成!'
  })
  
  return renderedBuffer
}

/**
 * 创建离线颗粒节点
 */
function createOfflineGrain(
  ctx: OfflineAudioContext,
  destination: AudioNode,
  slice: Slice,
  startTime: number,
  gain: number,
  params: AppParams,
  sequenceRate: number = 1.0
): void {
  try {
    const buffer = slice.buffer
    if (!buffer || buffer.length === 0) return
    
    const isNoise = !slice.isTonal
    const bufferDuration = buffer.duration
    
    // 计算颗粒时长
    const minDuration = isNoise ? 0.025 : 0.020
    const maxDuration = isNoise ? 0.20 : 0.15
    let duration = Math.min(bufferDuration, maxDuration)
    duration = Math.max(duration, minDuration)
    
    if (bufferDuration < minDuration) return
    
    // 创建源节点
    const source = ctx.createBufferSource()
    source.buffer = buffer
    
    // 音高处理
    if (params.enablePitchSequence && sequenceRate !== 1.0) {
      source.playbackRate.value = sequenceRate
    } else {
      const pitchJitter = (Math.random() - 0.5) * 0.03
      source.playbackRate.value = 1 + pitchJitter
    }
    
    // 增益包络
    const gainNode = ctx.createGain()
    const safeGain = Math.max(0.001, Math.min(gain, 1.0))
    const attackTime = isNoise ? 0.015 : 0.02
    const releaseTime = isNoise ? 0.025 : 0.02
    
    gainNode.gain.setValueAtTime(0.001, startTime)
    gainNode.gain.linearRampToValueAtTime(safeGain, startTime + attackTime)
    
    const releaseStart = startTime + duration - releaseTime
    if (releaseStart > startTime + attackTime) {
      gainNode.gain.setValueAtTime(safeGain, releaseStart)
    }
    gainNode.gain.linearRampToValueAtTime(0.001, startTime + duration)
    
    // 滤波器
    let filterNode: BiquadFilterNode | null = null
    if (params.clean > 10) {
      filterNode = ctx.createBiquadFilter()
      const intensity = params.clean / 100
      
      if (slice.band === 'low') {
        filterNode.type = 'lowpass'
        filterNode.frequency.value = 180 + 600 * intensity
      } else if (slice.band === 'high') {
        filterNode.type = 'highpass'
        filterNode.frequency.value = 3500 - 2000 * intensity
      } else {
        filterNode.type = 'bandpass'
        filterNode.frequency.value = 800
        filterNode.Q.value = 1.0
      }
    }
    
    // 立体声
    const panNode = ctx.createStereoPanner()
    panNode.pan.value = (Math.random() - 0.5) * 0.6
    
    // 连接节点
    if (filterNode) {
      source.connect(filterNode)
      filterNode.connect(gainNode)
    } else {
      source.connect(gainNode)
    }
    gainNode.connect(panNode)
    panNode.connect(destination)
    
    // 随机起始偏移
    const maxOffset = Math.max(0, bufferDuration - duration)
    const randomOffset = maxOffset > 0 ? Math.random() * maxOffset * 0.5 : 0
    
    source.start(startTime, randomOffset, duration + 0.05)
  } catch (error) {
    console.warn('[createOfflineGrain] Error:', error)
  }
}

/**
 * 将 AudioBuffer 编码为 WAV 格式
 */
export function encodeWav(buffer: AudioBuffer): ArrayBuffer {
  const numChannels = buffer.numberOfChannels
  const sampleRate = buffer.sampleRate
  const format = 1 // PCM
  const bitDepth = 16

  const bytesPerSample = bitDepth / 8
  const blockAlign = numChannels * bytesPerSample

  const length = buffer.length
  const interleaved = new Float32Array(length * numChannels)
  
  for (let i = 0; i < length; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      interleaved[i * numChannels + ch] = buffer.getChannelData(ch)[i]
    }
  }

  const dataLength = interleaved.length * bytesPerSample
  const headerLength = 44
  const totalLength = headerLength + dataLength

  const arrayBuffer = new ArrayBuffer(totalLength)
  const view = new DataView(arrayBuffer)

  // RIFF header
  writeString(view, 0, 'RIFF')
  view.setUint32(4, totalLength - 8, true)
  writeString(view, 8, 'WAVE')

  // fmt chunk
  writeString(view, 12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, format, true)
  view.setUint16(22, numChannels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * blockAlign, true)
  view.setUint16(32, blockAlign, true)
  view.setUint16(34, bitDepth, true)

  // data chunk
  writeString(view, 36, 'data')
  view.setUint32(40, dataLength, true)

  // PCM data
  let offset = 44
  for (let i = 0; i < interleaved.length; i++) {
    const sample = Math.max(-1, Math.min(1, interleaved[i]))
    const int16 = sample < 0 ? sample * 0x8000 : sample * 0x7fff
    view.setInt16(offset, int16, true)
    offset += 2
  }

  return arrayBuffer
}

function writeString(view: DataView, offset: number, string: string): void {
  for (let i = 0; i < string.length; i++) {
    view.setUint8(offset + i, string.charCodeAt(i))
  }
}

/**
 * 下载 WAV 文件
 */
export function downloadWav(buffer: AudioBuffer, filename: string): void {
  const wavData = encodeWav(buffer)
  const blob = new Blob([wavData], { type: 'audio/wav' })
  const url = URL.createObjectURL(blob)
  
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  
  URL.revokeObjectURL(url)
}
