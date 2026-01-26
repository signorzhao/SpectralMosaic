/**
 * SpectralMosaic 主应用
 * 按 UI 布局草图 v2 设计
 */

import { useState, useCallback, useEffect, useRef } from 'react'
import { Languages, Play, Square, Download, Loader2, Microscope } from 'lucide-react'
import { useI18nStore } from './store/i18nStore'
import { Visualizer } from './components/Visualizer'
import { SourceMatrix } from './components/SourceMatrix'
import { MacroControls } from './components/MacroControls'
import { SlicePreview } from './components/SlicePreview'
import { CorpusInspector } from './components/CorpusInspector'
import { ReferenceEditor, AutomationData } from './components/ReferenceEditor'
import {
  ReferenceAnalysis,
  SourceMatrix as SourceMatrixType,
  createEmptyMatrix,
  getMatrixStats,
  AppParams,
  DEFAULT_PARAMS,
  Slice,
  FREQUENCY_BANDS,
  getCategoryKey,
} from './types'
import {
  startGrainPreview,
  startGrainPreviewWithRecording,
  stopGrainPreview,
  isGrainPreviewPlaying,
  getGrainPreviewTime,
} from './audio/GrainScheduler'
import {
  saveReferenceAudio,
  getReferenceAudio,
  saveSourceFile,
  getAllSourceFiles,
  clearAllSourceFiles,
  clearAllData,
} from './store/audioStorage'
import { SimpleTrainer } from './audio/SimpleTrainer'

// ============ 辅助函数：音频分析 ============

function calculateSpectralCentroid(buffer: AudioBuffer, sampleRate: number): number {
  const data = buffer.getChannelData(0)
  const fftSize = 2048
  
  // 简化的质心计算（基于过零率近似）
  let zcr = 0
  for (let i = 1; i < Math.min(data.length, fftSize); i++) {
    if ((data[i] >= 0 && data[i - 1] < 0) || (data[i] < 0 && data[i - 1] >= 0)) {
      zcr++
    }
  }
  
  // 近似频率 = ZCR * sampleRate / (2 * samples)
  const approxFreq = (zcr * sampleRate) / (2 * Math.min(data.length, fftSize))
  return approxFreq
}

/**
 * 计算周期性 (Periodicity / Autocorrelation)
 * 
 * 原理：
 * - 有音高的声音（乐器、人声）具有周期性，自相关系数高
 * - 噪音（风声、白噪音）没有周期性，自相关系数低
 * 
 * 优化：
 * - 只搜索人耳敏感的音高范围 (50Hz ~ 2000Hz)
 * - 减少 80% 的计算量
 * 
 * 返回值：
 * - 接近 0.0: 无周期性（噪音）
 * - 接近 1.0: 强周期性（乐音）
 */
function calculatePeriodicity(buffer: AudioBuffer): number {
  try {
    const data = buffer.getChannelData(0)
    const sampleRate = buffer.sampleRate
    const len = data.length
    
    // 太短无法分析
    if (len < 1024) return 0.5
    
    // 只搜索人耳敏感的音高范围 (50Hz ~ 2000Hz)
    const minLag = Math.floor(sampleRate / 2000)  // ~22 for 44100Hz (2000Hz pitch)
    const maxLag = Math.min(Math.floor(sampleRate / 50), Math.floor(len / 2))  // ~882 for 44100Hz (50Hz pitch)
    
    if (maxLag <= minLag) return 0.5
    
    // 只分析一段数据（取中间部分，避免静音）
    const analysisLen = Math.min(4096, len)
    const startOffset = Math.floor((len - analysisLen) / 2)
    
    let bestCorrelation = 0
    
    // 搜索最佳相关系数
    for (let lag = minLag; lag < maxLag; lag += 2) { // 步进2加速
      let sum = 0
      let sumSqA = 0
      let sumSqB = 0
      
      const checkLen = Math.min(analysisLen - lag, 2048)
      
      for (let i = 0; i < checkLen; i++) {
        const a = data[startOffset + i]
        const b = data[startOffset + i + lag]
        sum += a * b
        sumSqA += a * a
        sumSqB += b * b
      }
      
      if (sumSqA > 1e-6 && sumSqB > 1e-6) {
        const normCorr = sum / (Math.sqrt(sumSqA) * Math.sqrt(sumSqB))
        if (normCorr > bestCorrelation) {
          bestCorrelation = normCorr
        }
      }
    }
    
    // 限制在 0-1 范围
    return Math.max(0, Math.min(1, bestCorrelation))
  } catch (error) {
    console.warn('[calculatePeriodicity] Error:', error)
    return 0.5
  }
}

/**
 * 计算音高 (Pitch in Hz)
 * 
 * 原理：
 * - 对于 Tonal 素材：使用自相关检测基频 (Fundamental Frequency)
 * - 对于 Noise 素材：使用频谱质心 (Spectral Centroid) 作为伪音高
 * 
 * 返回值：
 * - Hz 值（例如 440.0 = A4）
 * - 如果无法检测到明确音高，返回 0
 * 
 * 用于 Linear Pitch Sequencing 功能
 */
function calculatePitch(buffer: AudioBuffer, isTonal: boolean, spectralCentroid: number): { pitch: number; confidence: number } {
  try {
    // 对于 Noise，直接使用频谱质心作为"伪音高"
    if (!isTonal) {
      return { pitch: spectralCentroid, confidence: 0.3 }
    }
    
    const data = buffer.getChannelData(0)
    const sampleRate = buffer.sampleRate
    const len = data.length
    
    // 太短无法分析
    if (len < 1024) {
      return { pitch: spectralCentroid, confidence: 0.1 }
    }
    
    // 只搜索人耳敏感的音高范围 (50Hz ~ 2000Hz)
    const minLag = Math.floor(sampleRate / 2000)  // ~22 for 44100Hz (2000Hz pitch)
    const maxLag = Math.min(Math.floor(sampleRate / 50), Math.floor(len / 2))  // ~882 for 44100Hz (50Hz pitch)
    
    if (maxLag <= minLag) {
      return { pitch: spectralCentroid, confidence: 0.1 }
    }
    
    // 只分析一段数据（取中间部分，避免静音）
    const analysisLen = Math.min(4096, len)
    const startOffset = Math.floor((len - analysisLen) / 2)
    
    let bestCorrelation = 0
    let bestLag = 0
    
    // 搜索最佳相关系数和对应的 lag
    for (let lag = minLag; lag < maxLag; lag += 1) { // 步进1提高精度
      let sum = 0
      let sumSqA = 0
      let sumSqB = 0
      
      const checkLen = Math.min(analysisLen - lag, 2048)
      
      for (let i = 0; i < checkLen; i++) {
        const a = data[startOffset + i]
        const b = data[startOffset + i + lag]
        sum += a * b
        sumSqA += a * a
        sumSqB += b * b
      }
      
      if (sumSqA > 1e-6 && sumSqB > 1e-6) {
        const normCorr = sum / (Math.sqrt(sumSqA) * Math.sqrt(sumSqB))
        if (normCorr > bestCorrelation) {
          bestCorrelation = normCorr
          bestLag = lag
        }
      }
    }
    
    // 如果自相关置信度太低，回退到质心
    if (bestCorrelation < 0.3 || bestLag === 0) {
      return { pitch: spectralCentroid, confidence: bestCorrelation }
    }
    
    // 计算音高：采样率 / 最佳延迟 = 频率 (Hz)
    const pitch = sampleRate / bestLag
    
    // 限制在合理范围 (20Hz ~ 8000Hz)
    if (pitch < 20 || pitch > 8000) {
      return { pitch: spectralCentroid, confidence: 0.1 }
    }
    
    return { pitch, confidence: bestCorrelation }
  } catch (error) {
    console.warn('[calculatePitch] Error:', error)
    return { pitch: spectralCentroid, confidence: 0 }
  }
}

/**
 * 计算过零率方差 (ZCR Variance)
 * 
 * 原理：
 * - 平滑声音（Pad、弦乐）ZCR 方差小
 * - 粗糙声音（碎片、颗粒）ZCR 方差大
 * 
 * 返回值（对数归一化后）：
 * - 接近 0.0: 平滑质感
 * - 接近 1.0: 粗糙/颗粒质感
 */
function calculateZcrVariance(buffer: AudioBuffer): number {
  try {
    const data = buffer.getChannelData(0)
    const chunkSize = 512
    const zcrHistory: number[] = []
    
    // 计算每个 chunk 的过零率
    for (let start = 0; start + chunkSize <= data.length; start += chunkSize) {
      let crossings = 0
      for (let i = start + 1; i < start + chunkSize; i++) {
        if (data[i] * data[i - 1] < 0) {
          crossings++
        }
      }
      zcrHistory.push(crossings / chunkSize)
      
      // 限制分析的 chunk 数量
      if (zcrHistory.length >= 30) break
    }
    
    if (zcrHistory.length < 2) return 0.5
    
    // 计算均值
    const mean = zcrHistory.reduce((a, b) => a + b, 0) / zcrHistory.length
    
    // 计算方差
    const variance = zcrHistory.reduce((acc, z) => acc + Math.pow(z - mean, 2), 0) / zcrHistory.length
    
    // 使用对数归一化（关键！避免数据挤在 0 附近）
    // variance 范围可能是 0.0001 到 0.1+
    // log10(0.0001 + 1) ≈ 0, log10(0.1 + 1) ≈ 0.04
    // 所以用更小的 scale
    const normalized = Math.log10(variance * 1000 + 1) / 3.0
    
    return Math.max(0, Math.min(1, normalized))
  } catch (error) {
    console.warn('[calculateZcrVariance] Error:', error)
    return 0.5
  }
}

/**
 * 计算频谱质心方差 (Centroid Variance / Stability)
 * 
 * 原理：
 * - Tonal (乐音): 质心稳定，方差小
 * - Noise (噪音): 质心波动大，方差大
 * 
 * 实现：在多个窗口上计算质心，然后计算方差
 * 
 * 返回值：
 * - 低值 (< 0.1): 非常稳定，偏 Tonal
 * - 高值 (> 0.3): 不稳定，偏 Noise
 */
function calculateCentroidVariance(buffer: AudioBuffer): number {
  try {
    const data = buffer.getChannelData(0)
    const sampleRate = buffer.sampleRate
    const windowSize = 512
    const hopSize = 256 // 50% 重叠
    
    // 至少需要 3 个窗口才能计算有意义的方差
    if (data.length < windowSize * 3) {
      return 0.2 // 返回中间值
    }
    
    const centroids: number[] = []
    
    // 在多个窗口上计算质心
    for (let start = 0; start + windowSize <= data.length; start += hopSize) {
      // 计算这个窗口的质心（基于过零率近似）
      let zcr = 0
      for (let i = start + 1; i < start + windowSize; i++) {
        if ((data[i] >= 0 && data[i - 1] < 0) || (data[i] < 0 && data[i - 1] >= 0)) {
          zcr++
        }
      }
      const centroid = (zcr * sampleRate) / (2 * windowSize)
      centroids.push(centroid)
      
      // 限制最多分析 20 个窗口以保持性能
      if (centroids.length >= 20) break
    }
    
    if (centroids.length < 2) {
      return 0.2
    }
    
    // 计算均值
    const mean = centroids.reduce((a, b) => a + b, 0) / centroids.length
    
    // 计算方差
    const variance = centroids.reduce((acc, c) => acc + Math.pow(c - mean, 2), 0) / centroids.length
    
    // 归一化方差：除以均值的平方，使其与频率无关
    // 这样低频和高频的稳定性可以比较
    const normalizedVariance = mean > 0 ? Math.sqrt(variance) / mean : 0
    
    // 限制在 0-1 范围内
    return Math.min(1.0, normalizedVariance)
  } catch (error) {
    console.warn('[calculateCentroidVariance] Error:', error)
    return 0.2
  }
}

/**
 * 计算频谱平坦度 (Spectral Flatness / Wiener Entropy)
 * 使用优化的方法：基于能量分布的近似计算
 * 
 * 原理：
 * - Tonal (乐音): 能量集中在某几个频率点上
 * - Noise (噪音): 能量均匀分布
 * 
 * 返回值范围：
 * - 接近 0.0: 纯正弦波（极度 Tonal）
 * - 接近 1.0: 白噪音（极度 Noisy）
 */
function calculateSpectralFlatness(buffer: AudioBuffer): number {
  try {
    const data = buffer.getChannelData(0)
    
    // 使用较小的窗口以提高性能
    const windowSize = 512
    
    // 对于太短的 buffer，返回中间值
    if (data.length < windowSize * 2) {
      return 0.5
    }
    
    // 只分析一个窗口（取中间部分，避免开头/结尾的静音）
    const startOffset = Math.floor(data.length / 4)
    
    // 安全检查：确保不会越界
    if (startOffset + windowSize > data.length) {
      return 0.5
    }
    
    const windowData = new Float32Array(windowSize)
    for (let i = 0; i < windowSize; i++) {
      // 应用简单的 Hanning 窗
      const hannWindow = 0.5 * (1 - Math.cos(2 * Math.PI * i / (windowSize - 1)))
      windowData[i] = data[startOffset + i] * hannWindow
    }
  
  // 优化的频谱计算：只计算少量频率 bin（每隔几个采样一次）
  const numBins = 64 // 只计算 64 个频率点
  const magnitudes = new Float32Array(numBins)
  const epsilon = 1e-10
  
  for (let k = 0; k < numBins; k++) {
    // 映射到实际频率索引
    const freqIndex = Math.floor(k * (windowSize / 2) / numBins)
    let re = 0, im = 0
    
    // 使用跳跃采样加速（每 4 个采样点取 1 个）
    const step = 4
    for (let n = 0; n < windowSize; n += step) {
      const angle = -2 * Math.PI * freqIndex * n / windowSize
      re += windowData[n] * Math.cos(angle)
      im += windowData[n] * Math.sin(angle)
    }
    magnitudes[k] = Math.sqrt(re * re + im * im) + epsilon
  }
  
  // 计算几何平均和算术平均
  let sumMag = 0
  let sumLogMag = 0
  
  for (let i = 0; i < numBins; i++) {
    sumMag += magnitudes[i]
    sumLogMag += Math.log(magnitudes[i])
  }
  
  const arithmeticMean = sumMag / numBins
  const geometricMean = Math.exp(sumLogMag / numBins)
  
  if (arithmeticMean <= epsilon) {
    return 0.5
  }
  
  const flatness = geometricMean / arithmeticMean
  return Math.min(1.0, Math.max(0.0, flatness))
  } catch (error) {
    console.warn('[calculateSpectralFlatness] Error:', error)
    return 0.5 // 出错时返回中间值
  }
}

// 默认阈值（可被覆盖）
const DEFAULT_FLATNESS_THRESHOLD = 0.2

/**
 * 使用频谱平坦度判断素材是否为 Tonal
 * 
 * 阈值：
 * - Flatness < 0.15: Strong Tonal (钢琴、合成器、长笛)
 * - Flatness > 0.35: Strong Noise (风声、镲片、嘶嘶声)
 * - 0.15 ~ 0.35: 混合型
 */
function classifyTonalNoise(
  buffer: AudioBuffer, 
  _centroid?: number,
  threshold: number = DEFAULT_FLATNESS_THRESHOLD
): { isTonal: boolean; spectralFlatness: number; zcrVariance: number; zcrMean: number } {
  try {
    const flatness = calculateSpectralFlatness(buffer)
  
  // 使用频谱平坦度作为主要判据
  const isTonal = flatness < threshold
  
  // 保留 ZCR 计算用于调试
  const data = buffer.getChannelData(0)
  const windowSize = Math.min(1024, Math.floor(data.length / 4))
  const zcrValues: number[] = []
  
  if (windowSize >= 256) {
    for (let start = 0; start < data.length - windowSize; start += windowSize) {
      let zcr = 0
      for (let i = start + 1; i < start + windowSize; i++) {
        if ((data[i] >= 0 && data[i - 1] < 0) || (data[i] < 0 && data[i - 1] >= 0)) {
          zcr++
        }
      }
      zcrValues.push(zcr / windowSize)
    }
  }
  
  const zcrMean = zcrValues.length > 0 
    ? zcrValues.reduce((a, b) => a + b, 0) / zcrValues.length 
    : 0
  const zcrVariance = zcrValues.length > 1
    ? zcrValues.reduce((a, b) => a + Math.pow(b - zcrMean, 2), 0) / zcrValues.length
    : 0
  
  return { isTonal, spectralFlatness: flatness, zcrVariance, zcrMean }
  } catch (error) {
    console.warn('[classifyTonalNoise] Error:', error)
    return { isTonal: false, spectralFlatness: 0.5, zcrVariance: 0, zcrMean: 0 }
  }
}

// 保留旧函数名以保持兼容性
function calculateZCRVariance(buffer: AudioBuffer): number {
  const { zcrVariance } = classifyTonalNoise(buffer)
  return zcrVariance
}

function calculateRMS(buffer: AudioBuffer): number {
  const data = buffer.getChannelData(0)
  let sum = 0
  for (let i = 0; i < data.length; i++) {
    sum += data[i] * data[i]
  }
  return Math.sqrt(sum / data.length)
}

function detectSlices(
  buffer: AudioBuffer,
  threshold: number
): Array<{ start: number; end: number }> {
  const data = buffer.getChannelData(0)
  const sampleRate = buffer.sampleRate
  const windowSize = 512
  const holdSamples = Math.floor(sampleRate * 0.2) // 200ms hold
  
  const slices: Array<{ start: number; end: number }> = []
  let isRecording = false
  let sliceStart = 0
  let silenceCount = 0
  
  for (let i = 0; i < data.length; i += windowSize) {
    let rms = 0
    const end = Math.min(i + windowSize, data.length)
    for (let j = i; j < end; j++) {
      rms += data[j] * data[j]
    }
    rms = Math.sqrt(rms / (end - i))
    
    if (rms > threshold) {
      if (!isRecording) {
        isRecording = true
        sliceStart = i / sampleRate
      }
      silenceCount = 0
    } else if (isRecording) {
      silenceCount += windowSize
      if (silenceCount >= holdSamples) {
        slices.push({
          start: sliceStart,
          end: (i - holdSamples + windowSize) / sampleRate,
        })
        isRecording = false
        silenceCount = 0
      }
    }
  }
  
  if (isRecording) {
    slices.push({
      start: sliceStart,
      end: buffer.duration,
    })
  }
  
  return slices
}

function extractSliceBuffer(
  buffer: AudioBuffer,
  startTime: number,
  endTime: number,
  audioContext: AudioContext
): AudioBuffer {
  const startSample = Math.floor(startTime * buffer.sampleRate)
  const endSample = Math.floor(endTime * buffer.sampleRate)
  const length = endSample - startSample
  
  const sliceBuffer = audioContext.createBuffer(
    buffer.numberOfChannels,
    length,
    buffer.sampleRate
  )
  
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const sourceData = buffer.getChannelData(channel)
    const targetData = sliceBuffer.getChannelData(channel)
    for (let i = 0; i < length; i++) {
      targetData[i] = sourceData[startSample + i] || 0
    }
  }
  
  return sliceBuffer
}

// ============ 分析参考音频 ============

/**
 * 简化 DFT - 只计算需要的频率 bin 的幅度
 * 使用 Goertzel 算法的变体，比完整 FFT 更适合选择性频率分析
 */
function computeBandEnergies(
  segment: Float32Array,
  sampleRate: number,
  fftSize: number
): { low: number; mid: number; high: number } {
  // 频率边界（硬切）
  const LOW_CUTOFF = 250    // 0 - 250Hz
  const MID_CUTOFF = 2500   // 250 - 2500Hz
  // HIGH: 2500Hz+
  
  // 计算频率 bin 边界
  const binWidth = sampleRate / fftSize
  const lowBinEnd = Math.floor(LOW_CUTOFF / binWidth)
  const midBinEnd = Math.floor(MID_CUTOFF / binWidth)
  const nyquist = fftSize / 2
  
  let lowSum = 0
  let midSum = 0
  let highSum = 0
  
  // 对每个频率 bin 计算能量（使用 DFT 公式）
  // 为了性能，我们跳过一些 bin（每 2 个取 1 个）
  const step = 2
  
  for (let k = 1; k < nyquist; k += step) {
    // 计算第 k 个 bin 的幅度 (Goertzel-like)
    let re = 0
    let im = 0
    const omega = (2 * Math.PI * k) / fftSize
    
    // 只采样部分点以提高性能
    const sampleStep = 4
    for (let n = 0; n < segment.length; n += sampleStep) {
      const angle = omega * n
      re += segment[n] * Math.cos(angle)
      im -= segment[n] * Math.sin(angle)
    }
    
    // 补偿采样步长
    re *= sampleStep
    im *= sampleStep
    
    const magnitude = Math.sqrt(re * re + im * im)
    
    // 分配到对应频段（绝对独立，硬切）
    if (k <= lowBinEnd) {
      lowSum += magnitude * magnitude
    } else if (k <= midBinEnd) {
      midSum += magnitude * magnitude
    } else {
      highSum += magnitude * magnitude
    }
  }
  
  // 补偿步长采样
  lowSum *= step
  midSum *= step
  highSum *= step
  
  return {
    low: Math.sqrt(lowSum) / fftSize,
    mid: Math.sqrt(midSum) / fftSize,
    high: Math.sqrt(highSum) / fftSize
  }
}

function analyzeReference(
  buffer: AudioBuffer,
  sensitivity: number
): ReferenceAnalysis {
  const data = buffer.getChannelData(0)
  const sampleRate = buffer.sampleRate
  const hopSize = 512
  const fftSize = 1024  // 减小 FFT 大小以提高性能
  const frameCount = Math.floor(data.length / hopSize)
  
  const lowEnergy = new Float32Array(frameCount)
  const midEnergy = new Float32Array(frameCount)
  const highEnergy = new Float32Array(frameCount)
  const globalEnvelope = new Float32Array(frameCount)
  
  // 汉宁窗
  const window = new Float32Array(fftSize)
  for (let i = 0; i < fftSize; i++) {
    window[i] = 0.5 * (1 - Math.cos(2 * Math.PI * i / fftSize))
  }
  
  // 临时缓冲区
  const segment = new Float32Array(fftSize)
  
  // 逐帧 FFT 分析 - 真正独立的频段能量
  for (let frame = 0; frame < frameCount; frame++) {
    const start = frame * hopSize
    
    // 提取并加窗
    let rms = 0
    for (let i = 0; i < fftSize; i++) {
      const idx = start + i
      const sample = idx < data.length ? data[idx] : 0
      segment[i] = sample * window[i]
      rms += sample * sample
    }
    
    rms = Math.sqrt(rms / fftSize)
    globalEnvelope[frame] = rms
    
    // 计算三频段能量（FFT 硬分频）
    const bands = computeBandEnergies(segment, sampleRate, fftSize)
    
    lowEnergy[frame] = bands.low
    midEnergy[frame] = bands.mid
    highEnergy[frame] = bands.high
  }
  
  // 归一化（让三个频段在显示时有可比性）
  let maxLow = 0, maxMid = 0, maxHigh = 0
  for (let i = 0; i < frameCount; i++) {
    if (lowEnergy[i] > maxLow) maxLow = lowEnergy[i]
    if (midEnergy[i] > maxMid) maxMid = midEnergy[i]
    if (highEnergy[i] > maxHigh) maxHigh = highEnergy[i]
  }
  
  // 平滑处理（极速响应：attack 快，release 稍慢）
  const attackCoef = 0.8   // 快速上升
  const releaseCoef = 0.3  // 较慢下降
  
  let smoothLow = 0, smoothMid = 0, smoothHigh = 0
  for (let i = 0; i < frameCount; i++) {
    // Attack/Release 非对称平滑
    const targetLow = lowEnergy[i]
    const targetMid = midEnergy[i]
    const targetHigh = highEnergy[i]
    
    smoothLow = targetLow > smoothLow 
      ? smoothLow + (targetLow - smoothLow) * attackCoef 
      : smoothLow + (targetLow - smoothLow) * releaseCoef
    smoothMid = targetMid > smoothMid 
      ? smoothMid + (targetMid - smoothMid) * attackCoef 
      : smoothMid + (targetMid - smoothMid) * releaseCoef
    smoothHigh = targetHigh > smoothHigh 
      ? smoothHigh + (targetHigh - smoothHigh) * attackCoef 
      : smoothHigh + (targetHigh - smoothHigh) * releaseCoef
    
    lowEnergy[i] = smoothLow
    midEnergy[i] = smoothMid
    highEnergy[i] = smoothHigh
  }
  
  // 瞬态检测（基于总能量变化）
  const impactIndices: number[] = []
  const impactTimes: number[] = []
  const threshold = 0.03 + (1 - sensitivity) * 0.12
  const debounceFrames = Math.floor(sampleRate * 0.08 / hopSize)
  
  let lastImpact = -debounceFrames
  
  for (let i = 1; i < frameCount; i++) {
    // 综合考虑三个频段的能量变化
    const prevTotal = lowEnergy[i-1] + midEnergy[i-1] + highEnergy[i-1]
    const currTotal = lowEnergy[i] + midEnergy[i] + highEnergy[i]
    const derivative = currTotal - prevTotal
    
    if (derivative > threshold && i - lastImpact >= debounceFrames) {
      impactIndices.push(i * hopSize)
      impactTimes.push((i * hopSize) / sampleRate)
      lastImpact = i
    }
  }
  
  // 调性分数
  const zcrVariance = calculateZCRVariance(buffer)
  const tonalityScore = 1 - Math.min(zcrVariance * 10, 1)
  
  // === 音高序列功能：逐帧音高检测 ===
  // 使用较大的步长 (每 4 帧检测一次) 优化性能
  const pitchCurve = new Float32Array(frameCount)
  const pitchConfidence = new Float32Array(frameCount)
  const pitchHopSize = 4  // 每 4 帧检测一次音高
  const pitchWindowSize = Math.min(4096, Math.floor(sampleRate / 50) * 2)  // 至少能检测 50Hz
  
  for (let frame = 0; frame < frameCount; frame += pitchHopSize) {
    const start = frame * hopSize
    const end = Math.min(start + pitchWindowSize, data.length)
    
    if (end - start < 1024) {
      // 窗口太短，使用频谱质心作为伪音高
      pitchCurve[frame] = 0
      pitchConfidence[frame] = 0
    } else {
      // 自相关检测音高
      const minLag = Math.floor(sampleRate / 2000)  // 2000Hz
      const maxLag = Math.min(Math.floor(sampleRate / 50), Math.floor((end - start) / 2))  // 50Hz
      
      let bestCorr = 0
      let bestLag = 0
      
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
        }
      }
      
      if (bestCorr > 0.3 && bestLag > 0) {
        const pitch = sampleRate / bestLag
        if (pitch >= 50 && pitch <= 4000) {
          pitchCurve[frame] = pitch
          pitchConfidence[frame] = bestCorr
        } else {
          pitchCurve[frame] = 0
          pitchConfidence[frame] = 0
        }
      } else {
        pitchCurve[frame] = 0
        pitchConfidence[frame] = 0
      }
    }
    
    // 填充跳过的帧（线性插值）
    if (frame > 0 && pitchHopSize > 1) {
      const prevFrame = Math.max(0, frame - pitchHopSize)
      const prevPitch = pitchCurve[prevFrame]
      const currPitch = pitchCurve[frame]
      const prevConf = pitchConfidence[prevFrame]
      const currConf = pitchConfidence[frame]
      
      for (let f = prevFrame + 1; f < frame; f++) {
        const t = (f - prevFrame) / pitchHopSize
        pitchCurve[f] = prevPitch + (currPitch - prevPitch) * t
        pitchConfidence[f] = prevConf + (currConf - prevConf) * t
      }
    }
  }
  
  // 填充最后几帧
  const lastDetectedFrame = Math.floor((frameCount - 1) / pitchHopSize) * pitchHopSize
  for (let f = lastDetectedFrame + 1; f < frameCount; f++) {
    pitchCurve[f] = pitchCurve[lastDetectedFrame]
    pitchConfidence[f] = pitchConfidence[lastDetectedFrame]
  }
  
  console.log('[Analysis] FFT Band Analysis Complete:', {
    frames: frameCount,
    maxLow: maxLow.toFixed(4),
    maxMid: maxMid.toFixed(4),
    maxHigh: maxHigh.toFixed(4),
    impacts: impactTimes.length,
    pitchFramesDetected: pitchCurve.filter(p => p > 0).length
  })
  
  return {
    duration: buffer.duration,
    sampleRate,
    frameCount,
    hopSize,
    lowEnergy,
    midEnergy,
    highEnergy,
    globalEnvelope,
    impactIndices,
    impactTimes,
    tonalityScore,
    pitchCurve,
    pitchConfidence,
  }
}

// ============ 主应用组件 ============

export default function App() {
  const { t, language, setLanguage } = useI18nStore()
  
  // 音频上下文
  const [audioContext, setAudioContext] = useState<AudioContext | null>(null)
  
  // 参考音频
  const [referenceBuffer, setReferenceBuffer] = useState<AudioBuffer | null>(null)
  const [referenceName, setReferenceName] = useState<string | null>(null)
  const [analysis, setAnalysis] = useState<ReferenceAnalysis | null>(null)
  const [impactSensitivity, setImpactSensitivity] = useState(0.5)
  
  // 素材矩阵
  const [matrix, setMatrix] = useState<SourceMatrixType>(createEmptyMatrix())
  
  // 处理状态
  const [isProcessing, setIsProcessing] = useState(false)
  const [processingMessage, setProcessingMessage] = useState('')
  const [isAnalyzing, setIsAnalyzing] = useState(false)
  const [isExporting, setIsExporting] = useState(false)
  
  // 播放状态
  const [isPreviewing, setIsPreviewing] = useState(false)
  const [isPlayingReference, setIsPlayingReference] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [refPlayTime, setRefPlayTime] = useState(0)
  const animationFrameRef = useRef<number>(0)
  const refSourceRef = useRef<AudioBufferSourceNode | null>(null)
  const refStartTimeRef = useRef<number>(0)
  
  // 切片预览状态
  const [previewFile, setPreviewFile] = useState<{ buffer: AudioBuffer; name: string } | null>(null)
  const [previewThreshold, setPreviewThreshold] = useState(0.1)
  
  // Inspector 模式
  const [showInspector, setShowInspector] = useState(false)
  
  // 参数
  const [params, setParams] = useState<AppParams>(DEFAULT_PARAMS)
  
  // Automation 数据（用户手绘的包络修正）
  const [automation, setAutomation] = useState<AutomationData>({
    low: null,
    mid: null,
    high: null
  })
  
  // 统计
  const stats = getMatrixStats(matrix)
  
  // ============ 初始化音频上下文 + 恢复上次的音频 ============
  
  const [isRestoring, setIsRestoring] = useState(false)
  
  useEffect(() => {
    const initAndRestore = async () => {
      const ctx = new AudioContext()
      setAudioContext(ctx)
      
      // 恢复上次的音频数据
      setIsRestoring(true)
      
      // 超时保护：最多等待 10 秒
      const timeout = setTimeout(() => {
        console.warn('[App] Restore timeout, forcing completion')
        setIsRestoring(false)
      }, 10000)
      
      try {
        // 禁用自动恢复（恢复大量切片时会导致崩溃）
        // 用户需要手动重新拖入音频文件
        console.log('[App] Auto-restore disabled for stability')
        // 如需恢复，可以在 URL 添加 ?restore 参数
        const forceRestore = new URLSearchParams(window.location.search).has('restore')
        if (!forceRestore) {
          return
        }
        console.log('[App] Force restore enabled')
        
        // 恢复参考音频
        try {
          const savedReference = await getReferenceAudio()
          if (savedReference) {
            console.log('[App] Restoring reference audio:', savedReference.name)
            const buffer = await ctx.decodeAudioData(savedReference.arrayBuffer.slice(0))
            setReferenceBuffer(buffer)
            setReferenceName(savedReference.name)
            const result = analyzeReference(buffer, impactSensitivity)
            setAnalysis(result)
          }
        } catch (refError) {
          console.error('[App] Failed to restore reference audio:', refError)
        }
        
        // 恢复素材文件（限制最多恢复 5 个文件，避免崩溃）
        // 注意：恢复过程会消耗大量计算资源，如需完整恢复请重新拖入文件
        const savedSources = await getAllSourceFiles()
        const MAX_RESTORE_FILES = 5
        const filesToRestore = savedSources.slice(0, MAX_RESTORE_FILES)
        
        if (filesToRestore.length > 0) {
          console.log('[App] Restoring', filesToRestore.length, 'of', savedSources.length, 'source files (limited)')
          
          const newMatrix = createEmptyMatrix()
          
          for (const saved of filesToRestore) {
            try {
              const buffer = await ctx.decodeAudioData(saved.arrayBuffer.slice(0))
              
              // 简化处理：不进行切片，直接将整个文件作为一个切片
              // 这样可以避免复杂的分析导致崩溃
              const centroid = calculateSpectralCentroid(buffer, buffer.sampleRate)
              
              // 简单分类：基于频率质心
              let band: 'low' | 'mid' | 'high'
              if (centroid < FREQUENCY_BANDS.LOW_CUTOFF) {
                band = 'low'
              } else if (centroid > FREQUENCY_BANDS.HIGH_CUTOFF) {
                band = 'high'
              } else {
                band = 'mid'
              }
              
              // 简单判断 Tonal：质心高于 1000Hz 视为可能是 Tonal
              const isTonal = centroid > 1000 && centroid < 3000
              const spectralFlatness = isTonal ? 0.1 : 0.5  // 简化恢复时的估算
              const centroidVariance = isTonal ? 0.1 : 0.4  // 简化恢复时的估算
              const periodicity = isTonal ? 0.7 : 0.3       // 简化恢复时的估算
              const zcrVariance = isTonal ? 0.2 : 0.5       // 简化恢复时的估算
              const pitch = centroid  // 恢复时直接使用质心作为音高估算
              
              const slice: Slice = {
                id: `${saved.name}-restored`,
                name: saved.name.split('.')[0],
                buffer: buffer,
                spectralCentroid: centroid,
                spectralFlatness,
                centroidVariance,
                periodicity,
                zcrVariance,
                pitch,  // 音高 (Hz)
                band,
                isTonal,
                category: getCategoryKey(band, isTonal),
                rmsEnergy: 0.5,
                duration: buffer.duration,
                startTime: 0,
                endTime: buffer.duration,
                sourceFileId: saved.name,
              }
              
              newMatrix[slice.category] = [...newMatrix[slice.category], slice]
            } catch (err) {
              console.error('Failed to restore source file:', saved.name, err)
            }
          }
          
          setMatrix(newMatrix)
        }
      } catch (error) {
        console.error('Failed to restore audio data:', error)
      } finally {
        clearTimeout(timeout)
        setIsRestoring(false)
      }
    }
    
    initAndRestore()
    
    return () => {
      if (animationFrameRef.current) {
        cancelAnimationFrame(animationFrameRef.current)
      }
    }
  }, [])
  
  // ============ 参数更新 ============
  
  const handleParamChange = useCallback(<K extends keyof AppParams>(
    key: K,
    value: AppParams[K]
  ) => {
    setParams(prev => ({ ...prev, [key]: value }))
  }, [])
  
  // ============ 参考音频处理 ============
  
  const handleReferenceFile = useCallback(async (file: File) => {
    if (!audioContext) return
    
    setIsAnalyzing(true)
    setReferenceName(file.name)
    
    try {
      const arrayBuffer = await file.arrayBuffer()
      
      // 保存到 IndexedDB
      await saveReferenceAudio(file.name, arrayBuffer.slice(0))
      console.log('[App] Saved reference audio to IndexedDB')
      
      const buffer = await audioContext.decodeAudioData(arrayBuffer)
      setReferenceBuffer(buffer)
      
      const result = analyzeReference(buffer, impactSensitivity)
      setAnalysis(result)
    } catch (error) {
      console.error('Failed to load reference:', error)
    } finally {
      setIsAnalyzing(false)
    }
  }, [audioContext, impactSensitivity])
  
  // 灵敏度变化时重新分析
  useEffect(() => {
    if (referenceBuffer && !isAnalyzing) {
      const result = analyzeReference(referenceBuffer, impactSensitivity)
      setAnalysis(result)
    }
  }, [impactSensitivity])
  
  const handleClearReference = useCallback(() => {
    // 停止播放
    if (refSourceRef.current) {
      try { refSourceRef.current.stop() } catch {}
      refSourceRef.current = null
    }
    setIsPlayingReference(false)
    setRefPlayTime(0)
    
    // 强制重置恢复状态（防止卡住）
    setIsRestoring(false)
    
    setReferenceBuffer(null)
    setReferenceName(null)
    setAnalysis(null)
  }, [])
  
  // ============ 参考音频播放 ============
  
  const handlePlayReference = useCallback(() => {
    if (!audioContext || !referenceBuffer) return
    
    if (isPlayingReference) {
      // 停止播放
      if (refSourceRef.current) {
        try { refSourceRef.current.stop() } catch {}
        refSourceRef.current = null
      }
      setIsPlayingReference(false)
      setRefPlayTime(0)
      return
    }
    
    // 开始播放
    const source = audioContext.createBufferSource()
    source.buffer = referenceBuffer
    source.connect(audioContext.destination)
    
    refSourceRef.current = source
    refStartTimeRef.current = audioContext.currentTime
    
    source.onended = () => {
      setIsPlayingReference(false)
      setRefPlayTime(0)
      refSourceRef.current = null
    }
    
    source.start()
    setIsPlayingReference(true)
    
    // 更新播放时间
    const updateRefTime = () => {
      if (refSourceRef.current && audioContext) {
        const elapsed = audioContext.currentTime - refStartTimeRef.current
        setRefPlayTime(elapsed)
        if (elapsed < referenceBuffer.duration) {
          requestAnimationFrame(updateRefTime)
        }
      }
    }
    requestAnimationFrame(updateRefTime)
  }, [audioContext, referenceBuffer, isPlayingReference])
  
  // ============ 素材文件处理 ============
  
  // 处理文件拖放 - 如果是单个长文件，显示预览
  const handleSourceFiles = useCallback(async (files: File[]) => {
    if (!audioContext) return
    
    // 单文件且时长 > 2s 时显示切片预览
    if (files.length === 1) {
      try {
        const arrayBuffer = await files[0].arrayBuffer()
        const buffer = await audioContext.decodeAudioData(arrayBuffer)
        
        if (buffer.duration > 2) {
          // 显示切片预览模态框
          setPreviewFile({ buffer, name: files[0].name })
          setPreviewThreshold(params.slicingThreshold)
          return
        }
      } catch (error) {
        console.error('Failed to decode file:', error)
      }
    }
    
    // 多文件或短文件直接处理
    processSourceFiles(files)
  }, [audioContext, params.slicingThreshold])
  
  // 实际处理素材文件
  const processSourceFiles = useCallback(async (files: File[], customThreshold?: number) => {
    if (!audioContext) return
    
    const threshold = customThreshold ?? params.slicingThreshold
    setIsProcessing(true)
    
    const newMatrix = { ...matrix }
    let processedCount = 0
    
    for (const file of files) {
      setProcessingMessage(`处理中: ${file.name} (${++processedCount}/${files.length})`)
      
      try {
        const arrayBuffer = await file.arrayBuffer()
        
        // 保存到 IndexedDB
        await saveSourceFile(file.name, arrayBuffer.slice(0))
        console.log('[App] Saved source file to IndexedDB:', file.name)
        
        const buffer = await audioContext.decodeAudioData(arrayBuffer)
        
        // 检测切片
        const slicePositions = detectSlices(buffer, threshold)
        
        // 最小切片时长 (100ms)
        const MIN_SLICE_DURATION = 0.1
        
        // 创建切片
        for (let i = 0; i < slicePositions.length; i++) {
          const pos = slicePositions[i]
          const sliceDuration = pos.end - pos.start
          
          // 跳过太短的切片
          if (sliceDuration < MIN_SLICE_DURATION) {
            console.log(`[Slice] Skipping short slice: ${sliceDuration.toFixed(3)}s`)
            continue
          }
          
          const sliceBuffer = extractSliceBuffer(buffer, pos.start, pos.end, audioContext)
          
          // 验证 buffer
          if (!sliceBuffer || sliceBuffer.length === 0) {
            console.warn(`[Slice] Invalid buffer for slice ${i}`)
            continue
          }
          
          // 分析切片
          const centroid = calculateSpectralCentroid(sliceBuffer, buffer.sampleRate)
          const { isTonal, spectralFlatness } = classifyTonalNoise(sliceBuffer, centroid)
          const rms = calculateRMS(sliceBuffer)
          
          // 跳过静音切片
          if (rms < 0.01) {
            console.log(`[Slice] Skipping silent slice: RMS=${rms.toFixed(4)}`)
            continue
          }
          
          // 确定频段
          let band: 'low' | 'mid' | 'high'
          if (centroid < FREQUENCY_BANDS.LOW_CUTOFF) {
            band = 'low'
          } else if (centroid > FREQUENCY_BANDS.HIGH_CUTOFF) {
            band = 'high'
          } else {
            band = 'mid'
          }
          
          // 计算 4D 特征
          const centroidVariance = calculateCentroidVariance(sliceBuffer)
          const periodicity = calculatePeriodicity(sliceBuffer)
          const zcrVariance = calculateZcrVariance(sliceBuffer)
          
          // 计算音高 (Hz) - 用于 Linear Pitch Sequencing
          const { pitch, confidence: pitchConfidence } = calculatePitch(sliceBuffer, isTonal, centroid)
          
          console.log(`[Slice] ${file.name}_${i}: band=${band}, tonal=${isTonal}, F=${spectralFlatness.toFixed(2)}, P=${periodicity.toFixed(2)}, S=${centroidVariance.toFixed(2)}, Z=${zcrVariance.toFixed(2)}, Pitch=${pitch.toFixed(1)}Hz (${(pitchConfidence*100).toFixed(0)}%)`)
          
          // 创建切片对象
          const slice: Slice = {
            id: `${file.name}-${i}-${Date.now()}`,
            name: `${file.name.split('.')[0]}_${i + 1}`,
            buffer: sliceBuffer,
            spectralCentroid: centroid,
            spectralFlatness,
            centroidVariance,
            periodicity,
            zcrVariance,
            pitch,  // 音高 (Hz)
            band,
            isTonal,
            category: getCategoryKey(band, isTonal),
            rmsEnergy: rms,
            duration: sliceBuffer.duration,
            startTime: pos.start,
            endTime: pos.end,
            sourceFileId: file.name,
          }
          
          // 添加到对应池
          const categoryKey = slice.category
          newMatrix[categoryKey] = [...newMatrix[categoryKey], slice]
        }
      } catch (error) {
        console.error(`Failed to process ${file.name}:`, error)
      }
    }
    
    setMatrix(newMatrix)
    setIsProcessing(false)
    setProcessingMessage('')
  }, [audioContext, matrix, params.slicingThreshold])
  
  // 从切片预览确认导入
  const handleSlicePreviewConfirm = useCallback(async (slicePositions: Array<{ start: number; end: number }>) => {
    if (!audioContext || !previewFile) return
    
    setIsProcessing(true)
    setProcessingMessage(`处理中: ${previewFile.name}`)
    
    const newMatrix = { ...matrix }
    const buffer = previewFile.buffer
    
    const MIN_SLICE_DURATION = 0.1
    
    for (let i = 0; i < slicePositions.length; i++) {
      const pos = slicePositions[i]
      const sliceDuration = pos.end - pos.start
      
      // 跳过太短的切片
      if (sliceDuration < MIN_SLICE_DURATION) continue
      
      const sliceBuffer = extractSliceBuffer(buffer, pos.start, pos.end, audioContext)
      
      // 验证 buffer
      if (!sliceBuffer || sliceBuffer.length === 0) continue
      
      const centroid = calculateSpectralCentroid(sliceBuffer, buffer.sampleRate)
      const { isTonal, spectralFlatness } = classifyTonalNoise(sliceBuffer, centroid)
      const rms = calculateRMS(sliceBuffer)
      
      // 跳过静音切片
      if (rms < 0.01) continue
      
      let band: 'low' | 'mid' | 'high'
      if (centroid < FREQUENCY_BANDS.LOW_CUTOFF) {
        band = 'low'
      } else if (centroid > FREQUENCY_BANDS.HIGH_CUTOFF) {
        band = 'high'
      } else {
        band = 'mid'
      }
      
      // 计算 4D 特征
      const centroidVariance = calculateCentroidVariance(sliceBuffer)
      const periodicity = calculatePeriodicity(sliceBuffer)
      const zcrVariance = calculateZcrVariance(sliceBuffer)
      
      // 计算音高 (Hz) - 用于 Linear Pitch Sequencing
      const { pitch, confidence: pitchConfidence } = calculatePitch(sliceBuffer, isTonal, centroid)
      
      console.log(`[Slice] ${previewFile.name}_${i}: band=${band}, tonal=${isTonal}, F=${spectralFlatness.toFixed(2)}, P=${periodicity.toFixed(2)}, S=${centroidVariance.toFixed(2)}, Z=${zcrVariance.toFixed(2)}, Pitch=${pitch.toFixed(1)}Hz (${(pitchConfidence*100).toFixed(0)}%)`)
      
      const slice: Slice = {
        id: `${previewFile.name}-${i}-${Date.now()}`,
        name: `${previewFile.name.split('.')[0]}_${i + 1}`,
        buffer: sliceBuffer,
        spectralCentroid: centroid,
        spectralFlatness,
        centroidVariance,
        periodicity,
        zcrVariance,
        pitch,  // 音高 (Hz)
        band,
        isTonal,
        category: getCategoryKey(band, isTonal),
        rmsEnergy: rms,
        duration: sliceBuffer.duration,
        startTime: pos.start,
        endTime: pos.end,
        sourceFileId: previewFile.name,
      }
      
      const categoryKey = slice.category
      newMatrix[categoryKey] = [...newMatrix[categoryKey], slice]
    }
    
    setMatrix(newMatrix)
    setPreviewFile(null)
    setIsProcessing(false)
    setProcessingMessage('')
  }, [audioContext, previewFile, matrix])
  
  // ============ 清空素材 ============
  
  const handleClearAllSources = useCallback(async () => {
    // 清空 IndexedDB
    await clearAllSourceFiles()
    console.log('[App] Cleared all source files from IndexedDB')
    
    // 清空状态
    setMatrix(createEmptyMatrix())
  }, [])
  
  // ============ 重新分类 (使用 AI 模型) ============
  
  const handleReclassifyWithModel = useCallback((trainer: SimpleTrainer) => {
    console.log('[App] Reclassifying all slices with AI model')
    
    // 收集所有切片
    const allSlices: Slice[] = [
      ...matrix.lowNoise,
      ...matrix.lowTonal,
      ...matrix.midNoise,
      ...matrix.midTonal,
      ...matrix.highNoise,
      ...matrix.highTonal,
    ]
    
    if (allSlices.length === 0) return
    
    // 4D 特征归一化函数（与 CorpusInspector 保持一致）
    const normalizeFeatures4D = (flatness: number, variance: number, periodicity: number, zcrVariance: number) => {
      return {
        flatness: flatness,                                     // 已经是 0-1
        stability: Math.min(1, Math.log10(variance + 1) / 5.0), // 对数缩放
        periodicity: periodicity,                               // 已经是 0-1
        zcr: Math.min(1, Math.log10(zcrVariance * 1000 + 1) / 3.0), // 对数缩放
      }
    }
    
    // 创建新矩阵
    const newMatrix = createEmptyMatrix()
    
    let changedCount = 0
    
    // 使用 4D 模型重新分类每个切片
    for (const slice of allSlices) {
      // 归一化特征后使用模型预测
      const norm = normalizeFeatures4D(slice.spectralFlatness, slice.centroidVariance, slice.periodicity, slice.zcrVariance)
      const newIsTonal = trainer.isTonal(norm.flatness, norm.stability, norm.periodicity, norm.zcr)
      const newCategory = getCategoryKey(slice.band, newIsTonal)
      
      if (newIsTonal !== slice.isTonal) {
        changedCount++
      }
      
      // 创建更新后的切片
      const updatedSlice: Slice = {
        ...slice,
        isTonal: newIsTonal,
        category: newCategory,
      }
      
      newMatrix[newCategory] = [...newMatrix[newCategory], updatedSlice]
    }
    
    setMatrix(newMatrix)
    console.log(`[App] Reclassification complete. ${changedCount} slices changed.`)
  }, [matrix])
  
  // ============ 预览播放 ============
  
  const handlePreview = useCallback(() => {
    if (!audioContext || !analysis) return
    
    if (isPreviewing) {
      // 停止预览
      stopGrainPreview()
      setIsPreviewing(false)
      setCurrentTime(0)
      
      if (animationFrameRef.current) {
        cancelAnimationFrame(animationFrameRef.current)
      }
      return
    }
    
    // 检查是否有素材
    if (stats.total === 0) {
      console.warn('No slices in matrix!')
      return
    }
    
    console.log('[App] Starting preview with', stats.total, 'slices')
    
    // 开始预览
    setIsPreviewing(true)
    
    startGrainPreview(
      audioContext,
      analysis,
      matrix,
      params,
      () => {
        // 播放完成回调
        setIsPreviewing(false)
        setCurrentTime(0)
      },
      automation  // 传递用户手绘的 Automation 数据
    )
    
    // 更新时间显示
    const updateTime = () => {
      if (isGrainPreviewPlaying()) {
        setCurrentTime(getGrainPreviewTime())
        animationFrameRef.current = requestAnimationFrame(updateTime)
      }
    }
    animationFrameRef.current = requestAnimationFrame(updateTime)
  }, [audioContext, analysis, matrix, params, isPreviewing, stats.total])
  
  // ============ 导出（录音方式）============
  
  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const recordedChunksRef = useRef<Blob[]>([])
  const recordingDestRef = useRef<MediaStreamAudioDestinationNode | null>(null)
  const [isRecording, setIsRecording] = useState(false)
  
  // 开始录音导出
  const handleExport = useCallback(async () => {
    if (!audioContext || !analysis || stats.total === 0) return
    if (isRecording) return
    
    setIsExporting(true)
    setIsRecording(true)
    setProcessingMessage('录制中... 请等待播放完成')
    
    try {
      // 创建 MediaStreamDestination 用于捕获音频
      const dest = audioContext.createMediaStreamDestination()
      recordingDestRef.current = dest
      
      // 创建 MediaRecorder
      const options = { mimeType: 'audio/webm;codecs=opus' }
      const recorder = new MediaRecorder(dest.stream, options)
      mediaRecorderRef.current = recorder
      recordedChunksRef.current = []
      
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) {
          recordedChunksRef.current.push(e.data)
        }
      }
      
      recorder.onstop = async () => {
        console.log('[Export] Recording stopped, chunks:', recordedChunksRef.current.length)
        
        // 合并录制的数据
        const blob = new Blob(recordedChunksRef.current, { type: 'audio/webm' })
        
        // 转换为 WAV（通过解码再编码）
        setProcessingMessage('转换为 WAV...')
        
        try {
          const arrayBuffer = await blob.arrayBuffer()
          const audioBuffer = await audioContext.decodeAudioData(arrayBuffer)
          
          // 编码为 WAV
          const { encodeWav } = await import('./audio/GrainScheduler')
          const wavData = encodeWav(audioBuffer)
          const wavBlob = new Blob([wavData], { type: 'audio/wav' })
          
          // 下载
          const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
          const filename = `spectral-mosaic-${timestamp}.wav`
          const url = URL.createObjectURL(wavBlob)
          const a = document.createElement('a')
          a.href = url
          a.download = filename
          a.click()
          URL.revokeObjectURL(url)
          
          console.log('[Export] Successfully exported:', filename)
        } catch (decodeError) {
          console.warn('[Export] WAV conversion failed, downloading WebM instead:', decodeError)
          // 如果 WAV 转换失败，直接下载 WebM
          const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
          const filename = `spectral-mosaic-${timestamp}.webm`
          const url = URL.createObjectURL(blob)
          const a = document.createElement('a')
          a.href = url
          a.download = filename
          a.click()
          URL.revokeObjectURL(url)
        }
        
        setProcessingMessage('')
        setIsExporting(false)
        setIsRecording(false)
        recordingDestRef.current = null
      }
      
      // 开始录制
      recorder.start(100) // 每 100ms 收集一次数据
      
      // 开始播放（会自动连接到录制目标）
      startGrainPreviewWithRecording(
        audioContext,
        analysis,
        matrix,
        params,
        dest,  // 传入录制目标
        () => {
          // 播放完成，停止录制
          setTimeout(() => {
            if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
              mediaRecorderRef.current.stop()
            }
          }, 500) // 等待 500ms 确保最后的声音被录制
        },
        automation
      )
      
      // 更新时间显示
      const updateTime = () => {
        if (isGrainPreviewPlaying()) {
          setCurrentTime(getGrainPreviewTime())
          requestAnimationFrame(updateTime)
        }
      }
      requestAnimationFrame(updateTime)
      
    } catch (error) {
      console.error('[Export] Recording failed:', error)
      setProcessingMessage('录制失败')
      setIsExporting(false)
      setIsRecording(false)
    }
  }, [audioContext, analysis, matrix, params, stats.total, automation, isRecording])
  
  // 停止录制（用于中途取消）
  const stopRecording = useCallback(() => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop()
    }
    stopGrainPreview()
    setIsRecording(false)
  }, [])
  
  // ============ 渲染 ============
  
  const canPreview = analysis !== null && stats.total > 0
  const canExport = canPreview
  
  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      {/* 头部 */}
      <header className="border-b border-zinc-800 px-6 py-4">
        <div className="flex items-center justify-between max-w-7xl mx-auto">
          <div>
            <h1 className="text-2xl font-bold tracking-tight">
              {t('appTitle')}
              <span className="text-zinc-500 ml-2 text-base font-normal">
                {t('appSubtitle')}
              </span>
            </h1>
          </div>
          
          <div className="flex items-center gap-2">
            {/* 清除缓存按钮 */}
            <button
              onClick={async () => {
                if (confirm(t('confirmClearCache') || '确定要清除所有缓存的音频数据吗？')) {
                  await clearAllData()
                  window.location.reload()
                }
              }}
              className="px-3 py-1.5 text-xs text-zinc-500 hover:text-red-400 bg-zinc-900 rounded-lg border border-zinc-800 transition-colors"
              title={t('clearCache') || '清除缓存'}
            >
              {t('clearCache') || '清除缓存'}
            </button>
            
            {/* 语言切换 */}
            <button
              onClick={() => setLanguage(language === 'zh' ? 'en' : 'zh')}
              className="flex items-center gap-2 px-3 py-1.5 text-sm text-zinc-400 hover:text-zinc-100 bg-zinc-900 rounded-lg border border-zinc-800 transition-colors"
            >
              <Languages className="w-4 h-4" />
              {language === 'zh' ? 'EN' : '中文'}
            </button>
          </div>
        </div>
      </header>
      
      {/* 主内容 */}
      <main className="max-w-7xl mx-auto px-6 py-6">
        <div className="grid grid-cols-12 gap-6">
          
          {/* 左侧：Visualizer + Export */}
          <div className="col-span-7 space-y-6">
            {/* VISUALIZER (The Eye) */}
            <section className="bg-zinc-900/50 rounded-xl p-5 border border-zinc-800">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-sm font-medium text-zinc-400 uppercase tracking-wider">
                  VISUALIZER <span className="text-zinc-600">({t('theEye')})</span>
                </h2>
                {analysis && (
                  <span className="text-xs text-zinc-500">
                    {analysis.duration.toFixed(2)}s · {analysis.sampleRate}Hz · {analysis.impactTimes.length} impacts
                  </span>
                )}
              </div>
              
              {/* 参考音频上传 / 热力图 */}
              {!referenceBuffer ? (
                <ReferenceDropzone onFile={handleReferenceFile} isAnalyzing={isAnalyzing} isRestoring={isRestoring} />
              ) : (
                <div className="space-y-4">
                  {/* 文件信息 + 播放按钮 */}
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <button
                        onClick={handlePlayReference}
                        className={`
                          w-8 h-8 rounded-full flex items-center justify-center transition-colors
                          ${isPlayingReference 
                            ? 'bg-red-500 hover:bg-red-400' 
                            : 'bg-green-600 hover:bg-green-500'
                          }
                        `}
                        title={isPlayingReference ? t('stop') : t('playReference')}
                      >
                        {isPlayingReference ? (
                          <Square className="w-3 h-3 text-white" />
                        ) : (
                          <Play className="w-4 h-4 text-white ml-0.5" />
                        )}
                      </button>
                      <span className="text-sm text-zinc-300 truncate max-w-[200px]" title={referenceName || ''}>
                        {referenceName}
                      </span>
                      {isPlayingReference && (
                        <span className="text-xs text-zinc-500 font-mono flex-shrink-0">
                          {formatTime(refPlayTime)}
                        </span>
                      )}
                    </div>
                    <button
                      onClick={handleClearReference}
                      className="text-xs text-zinc-500 hover:text-zinc-300 flex-shrink-0 ml-2"
                    >
                      {t('replace')}
                    </button>
                  </div>
                  
                  {/* 热力图 */}
                  <Visualizer
                    analysis={analysis}
                    impactSensitivity={impactSensitivity}
                    onSensitivityChange={setImpactSensitivity}
                    currentTime={isPlayingReference ? refPlayTime : currentTime}
                  />
                  
                  {/* 频段能量统计 */}
                  {analysis && (
                    <div className="grid grid-cols-3 gap-3 pt-2">
                      <BandStats 
                        label="LOW" 
                        color="text-red-400"
                        bgColor="bg-red-500/10"
                        energy={analysis.lowEnergy}
                      />
                      <BandStats 
                        label="MID" 
                        color="text-green-400"
                        bgColor="bg-green-500/10"
                        energy={analysis.midEnergy}
                      />
                      <BandStats 
                        label="HIGH" 
                        color="text-blue-400"
                        bgColor="bg-blue-500/10"
                        energy={analysis.highEnergy}
                      />
                    </div>
                  )}
                  
                  {/* Reference Editor - 参考音频分析调节 */}
                  {analysis && (
                    <div className="mt-4">
                      <ReferenceEditor
                        analysis={analysis}
                        params={params}
                        onChangeParam={(key, value) => setParams(prev => ({ ...prev, [key]: value }))}
                        currentTime={isPlayingReference ? refPlayTime : currentTime}
                        automation={automation}
                        onAutomationChange={setAutomation}
                      />
                    </div>
                  )}
                </div>
              )}
            </section>
            
            {/* EXPORT / PLAY 控制 */}
            <section className="bg-zinc-900/50 rounded-xl p-5 border border-zinc-800">
              <div className="flex items-center gap-4">
                <button
                  onClick={handlePreview}
                  disabled={!canPreview || isExporting}
                  className={`
                    flex-1 py-3 rounded-lg font-medium transition-colors flex items-center justify-center gap-2
                    ${isPreviewing
                      ? 'bg-red-600 hover:bg-red-500'
                      : 'bg-blue-600 hover:bg-blue-500'
                    }
                    disabled:opacity-50 disabled:cursor-not-allowed
                  `}
                >
                  {isPreviewing ? (
                    <>
                      <Square className="w-5 h-5" />
                      {t('stopPreview')}
                    </>
                  ) : (
                    <>
                      <Play className="w-5 h-5" />
                      {t('preview')}
                    </>
                  )}
                </button>
                
                <button
                  onClick={isRecording ? stopRecording : handleExport}
                  disabled={!canExport || isPreviewing}
                  className={`px-6 py-3 rounded-lg font-medium transition-colors flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed ${
                    isRecording 
                      ? 'bg-red-600 hover:bg-red-500' 
                      : 'bg-zinc-800 hover:bg-zinc-700'
                  }`}
                >
                  {isRecording ? (
                    <>
                      <Loader2 className="w-5 h-5 animate-spin" />
                      取消录制
                    </>
                  ) : isExporting ? (
                    <>
                      <Loader2 className="w-5 h-5 animate-spin" />
                      {t('exporting')}
                    </>
                  ) : (
                    <>
                      <Download className="w-5 h-5" />
                      {t('export')}
                    </>
                  )}
                </button>
              </div>
              
              {/* 时间显示 */}
              {analysis && (
                <div className="mt-3 text-center text-sm text-zinc-500">
                  <span className="font-mono">
                    {formatTime(currentTime)} / {formatTime(analysis.duration)}
                  </span>
                </div>
              )}
            </section>
          </div>
          
          {/* 右侧：Source Matrix + Macro Controls */}
          <div className="col-span-5 space-y-6">
            {/* SOURCE MATRIX (The Palette) */}
            <section className="bg-zinc-900/50 rounded-xl p-5 border border-zinc-800">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-sm font-medium text-zinc-400 uppercase tracking-wider">
                  SOURCE MATRIX <span className="text-zinc-600">({t('thePalette')})</span>
                </h2>
                {stats.total > 0 && (
                  <button
                    onClick={() => setShowInspector(true)}
                    className="flex items-center gap-1.5 px-2 py-1 text-xs text-zinc-400 hover:text-zinc-100 bg-zinc-800 hover:bg-zinc-700 rounded transition-colors"
                    title="Open Corpus Inspector"
                  >
                    <Microscope className="w-3.5 h-3.5" />
                    Inspect
                  </button>
                )}
              </div>
              
              <SourceMatrix
                matrix={matrix}
                stats={stats}
                isProcessing={isProcessing}
                processingMessage={processingMessage}
                slicingThreshold={params.slicingThreshold}
                cleanLevel={params.clean}
                onFilesDropped={handleSourceFiles}
                onClearAll={handleClearAllSources}
              />
            </section>
            
            {/* MACRO CONTROLS (The Hand) */}
            <section className="bg-zinc-900/50 rounded-xl p-5 border border-zinc-800">
              <h2 className="text-sm font-medium text-zinc-400 uppercase tracking-wider mb-4">
                MACRO CONTROLS <span className="text-zinc-600">({t('theHand')})</span>
              </h2>
              
              <MacroControls
                params={params}
                onParamChange={handleParamChange}
              />
            </section>
          </div>
          
        </div>
      </main>
      
      {/* 切片预览模态框 */}
      {previewFile && (
        <SlicePreview
          buffer={previewFile.buffer}
          fileName={previewFile.name}
          threshold={previewThreshold}
          onThresholdChange={setPreviewThreshold}
          onConfirm={handleSlicePreviewConfirm}
          onCancel={() => setPreviewFile(null)}
        />
      )}
      
      {/* Corpus Inspector 测试面板 */}
      {showInspector && (
        <CorpusInspector
          matrix={matrix}
          audioContext={audioContext}
          onClose={() => setShowInspector(false)}
          onReclassifyWithModel={handleReclassifyWithModel}
        />
      )}
    </div>
  )
}

// ============ 辅助组件 ============

interface ReferenceDropzoneProps {
  onFile: (file: File) => void
  isAnalyzing: boolean
}

function ReferenceDropzone({ onFile, isAnalyzing, isRestoring }: ReferenceDropzoneProps & { isRestoring?: boolean }) {
  const { t } = useI18nStore()
  const [isDragActive, setIsDragActive] = useState(false)
  
  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    setIsDragActive(false)
    
    const file = e.dataTransfer.files[0]
    if (file && file.type.startsWith('audio/')) {
      onFile(file)
    }
  }, [onFile])
  
  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    setIsDragActive(true)
  }, [])
  
  const handleDragLeave = useCallback(() => {
    setIsDragActive(false)
  }, [])
  
  const handleClick = useCallback(() => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = 'audio/*'
    input.onchange = (e) => {
      const file = (e.target as HTMLInputElement).files?.[0]
      if (file) onFile(file)
    }
    input.click()
  }, [onFile])
  
  return (
    <div
      onClick={handleClick}
      onDrop={handleDrop}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      className={`
        h-40 rounded-lg border-2 border-dashed cursor-pointer
        flex flex-col items-center justify-center gap-2 transition-colors
        ${isDragActive
          ? 'border-blue-500 bg-blue-500/10'
          : 'border-zinc-700 hover:border-zinc-600'
        }
        ${(isAnalyzing || isRestoring) ? 'pointer-events-none opacity-50' : ''}
      `}
    >
      {isRestoring ? (
        <>
          <Loader2 className="w-8 h-8 text-green-500 animate-spin" />
          <p className="text-sm text-zinc-400">恢复上次的音频...</p>
        </>
      ) : isAnalyzing ? (
        <>
          <Loader2 className="w-8 h-8 text-blue-500 animate-spin" />
          <p className="text-sm text-zinc-400">{t('analyzing')}</p>
        </>
      ) : (
        <>
          <div className="text-4xl">🎵</div>
          <p className="text-sm text-zinc-400">{t('dropReference')}</p>
        </>
      )}
    </div>
  )
}

// ============ 频段统计组件 ============

interface BandStatsProps {
  label: string
  color: string
  bgColor: string
  energy: Float32Array
}

function BandStats({ label, color, bgColor, energy }: BandStatsProps) {
  // 计算平均和峰值
  let sum = 0
  let peak = 0
  for (let i = 0; i < energy.length; i++) {
    sum += energy[i]
    if (energy[i] > peak) peak = energy[i]
  }
  const avg = energy.length > 0 ? sum / energy.length : 0
  
  return (
    <div className={`p-3 rounded-lg ${bgColor} border border-zinc-700/50`}>
      <p className={`text-[10px] font-medium ${color} uppercase tracking-wider mb-2`}>
        {label}
      </p>
      <div className="space-y-1">
        <div className="flex justify-between text-xs">
          <span className="text-zinc-500">Avg</span>
          <span className="text-zinc-300 font-mono">{(avg * 100).toFixed(1)}%</span>
        </div>
        <div className="flex justify-between text-xs">
          <span className="text-zinc-500">Peak</span>
          <span className="text-zinc-300 font-mono">{(peak * 100).toFixed(1)}%</span>
        </div>
      </div>
    </div>
  )
}

// ============ 工具函数 ============

function formatTime(seconds: number): string {
  const mins = Math.floor(seconds / 60)
  const secs = Math.floor(seconds % 60)
  const ms = Math.floor((seconds % 1) * 100)
  return `${mins}:${secs.toString().padStart(2, '0')}.${ms.toString().padStart(2, '0')}`
}
