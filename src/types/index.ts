/**
 * SpectralMosaic 类型定义
 * 基于 UI 布局草图 v2
 */

// ============ 频段和分类 ============

export type FrequencyBand = 'low' | 'mid' | 'high'

// 6 分类 (2x3 矩阵)
export type SliceCategory = 
  | 'lowNoise' | 'lowTonal'
  | 'midNoise' | 'midTonal'
  | 'highNoise' | 'highTonal'

// 频率带常量
export const FREQUENCY_BANDS = {
  LOW_CUTOFF: 250,   // Low < 250Hz
  HIGH_CUTOFF: 4000, // High > 4000Hz
} as const

// ZCR 方差阈值 (用于 Noise/Tonal 分类)
export const ZCR_VARIANCE_THRESHOLD = 0.05

// ============ 切片 ============

export interface Slice {
  id: string
  name: string
  buffer: AudioBuffer
  spectralCentroid: number
  // === 4D 分类特征 ===
  spectralFlatness: number  // 特征1: 0.0 (Tonal) -> 1.0 (Noise) - 能量分布均匀度
  centroidVariance: number  // 特征2: 低=稳定(Tonal), 高=波动(Noise) - 音高稳定性
  periodicity: number       // 特征3: 0.0 (无周期) -> 1.0 (强周期) - 自相关/音高感
  zcrVariance: number       // 特征4: 0.0 (平滑) -> 1.0 (粗糙) - 过零率方差/活跃度
  // === 音高序列功能 ===
  pitch: number             // 音高 (Hz): Tonal=基频, Noise=频谱质心作为伪音高
  // === 分类结果 ===
  band: FrequencyBand
  isTonal: boolean  // true=Tonal, false=Noise
  category: SliceCategory
  rmsEnergy: number
  duration: number
  startTime: number
  endTime: number
  sourceFileId: string
}

// ============ 素材文件 ============

export interface SourceFile {
  id: string
  name: string
  buffer: AudioBuffer
  duration: number
  slices: Slice[]
}

// ============ 2x3 素材矩阵 ============

export interface SourceMatrix {
  // Noise 层
  highNoise: Slice[]  // Hiss/Click
  midNoise: Slice[]   // Impact/Body
  lowNoise: Slice[]   // Rumble/Kick
  // Tonal 层
  highTonal: Slice[]  // Violin/Synth
  midTonal: Slice[]   // Keys/Pad
  lowTonal: Slice[]   // Bass/Sub
}

// 创建空矩阵
export function createEmptyMatrix(): SourceMatrix {
  return {
    highNoise: [],
    midNoise: [],
    lowNoise: [],
    highTonal: [],
    midTonal: [],
    lowTonal: [],
  }
}

// 获取分类键
export function getCategoryKey(band: FrequencyBand, isTonal: boolean): SliceCategory {
  const prefix = band
  const suffix = isTonal ? 'Tonal' : 'Noise'
  return `${prefix}${suffix.charAt(0).toUpperCase()}${suffix.slice(1)}` as SliceCategory
}

// ============ 参考音频分析结果 ============

export interface ReferenceAnalysis {
  duration: number
  sampleRate: number
  frameCount: number
  hopSize: number
  // 频段能量曲线 (用于热力图)
  lowEnergy: Float32Array
  midEnergy: Float32Array
  highEnergy: Float32Array
  // 全局包络
  globalEnvelope: Float32Array
  // 瞬态检测结果
  impactIndices: number[]  // 采样索引
  impactTimes: number[]    // 时间点 (秒)
  // 调性分数
  tonalityScore: number    // 0.0 (Noise) -> 1.0 (Tonal)
  // === 音高序列功能 (Linear Pitch Sequencing) ===
  pitchCurve: Float32Array      // 逐帧音高 (Hz)，0 表示无法检测
  pitchConfidence: Float32Array // 逐帧音高置信度 (0-1)
}

// ============ 应用参数 ============

export interface AppParams {
  // === PHYSICS (轻重) ===
  impactBoost: number      // 0-100, 冲击力 (Impact $$)
  
  // === COLOR (音色) ===
  tonalMix: number         // 0-1, 调性混合 (0=Noise, 0.5=Auto, 1=Tonal)
  
  // === DYNAMICS (质感) ===
  snap: number             // 10-50ms, 瞬态锋利度
  clean: number            // 0-100, 聚焦度/净化 (源滤波)
  smooth: number           // 0-200, 平滑/重叠度
  density: number          // 1-4, 触发密度
  
  // === 切片参数 ===
  slicingThreshold: number // 0-1, Gate 检测阈值 (-40dB 等)
  
  // === 混合 ===
  masterMix: number        // 0-1, 原始/生成混合
  
  // === 参考音频分析调节 ===
  refLowGain: number       // 0-3, 引擎"听"低频的增益
  refMidGain: number       // 0-3, 引擎"听"中频的增益
  refHighGain: number      // 0-3, 引擎"听"高频的增益
  transientThreshold: number  // 0-0.5, 瞬态门限（过滤弱瞬态）
  
  // === 音高序列功能 (Linear Pitch Sequencing) ===
  enablePitchSequence: boolean  // 开关：false=随机模式, true=音高跟随模式
}

// 默认参数
export const DEFAULT_PARAMS: AppParams = {
  impactBoost: 50,
  tonalMix: 0.5,
  snap: 30,
  clean: 50,
  smooth: 100,
  density: 2,
  slicingThreshold: 0.1,
  masterMix: 1.0,
  // 参考音频分析调节
  refLowGain: 1.0,
  refMidGain: 1.0,
  refHighGain: 1.0,
  transientThreshold: 0.05,
  // 音高序列功能
  enablePitchSequence: false,  // 默认关闭，保持原有随机模式
}

// ============ 状态类型 ============

export type PlaybackState = 'idle' | 'playing' | 'paused' | 'stopped'
export type ProcessingState = 'idle' | 'uploading' | 'decoding' | 'analyzing' | 'slicing' | 'ready'

// ============ 矩阵统计 ============

export interface MatrixStats {
  highNoise: number
  midNoise: number
  lowNoise: number
  highTonal: number
  midTonal: number
  lowTonal: number
  total: number
}

export function getMatrixStats(matrix: SourceMatrix): MatrixStats {
  return {
    highNoise: matrix.highNoise.length,
    midNoise: matrix.midNoise.length,
    lowNoise: matrix.lowNoise.length,
    highTonal: matrix.highTonal.length,
    midTonal: matrix.midTonal.length,
    lowTonal: matrix.lowTonal.length,
    total: 
      matrix.highNoise.length + matrix.midNoise.length + matrix.lowNoise.length +
      matrix.highTonal.length + matrix.midTonal.length + matrix.lowTonal.length,
  }
}
