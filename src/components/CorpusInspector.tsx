/**
 * CorpusInspector - 素材库显微镜测试面板
 * 
 * 功能：
 * 1. 6 列布局显示 2x3 矩阵 (Low/Mid/High x Noise/Tonal)
 * 2. 每个切片可点击播放原始音频
 * 3. 红色边框警示过短切片
 * 4. 显示 flatness/stability/duration 数值
 * 5. 标记错误分类的切片，使用 AI 模型自动训练
 * 6. 导出/导入训练好的模型
 * 7. 主动学习：显示模型最不确定的切片
 */

import { useState, useCallback, useRef, useEffect, useMemo } from 'react'
import type { SourceMatrix, Slice, SliceCategory } from '../types'
import { 
  SimpleTrainer, 
  TrainingSample, 
  ExportedModel,
} from '../audio/SimpleTrainer'

interface CorpusInspectorProps {
  matrix: SourceMatrix
  audioContext: AudioContext | null
  onClose: () => void
  onReclassifyWithModel: (trainer: SimpleTrainer) => void
}

// 4D 反馈记录
interface FeedbackRecord {
  sliceId: string
  originalCategory: 'tonal' | 'noise'
  correctCategory: 'tonal' | 'noise'
  flatness: number
  stability: number
  periodicity: number
  zcr: number
}

// 警告阈值
const TONAL_MIN_DURATION = 0.5
const NOISE_MIN_DURATION = 0.05
const FADE_TIME = 0.01

// localStorage key
const MODEL_STORAGE_KEY = 'spectral-mosaic-ai-model'

// 锚点数据配置
const MAX_ANCHORS = 10  // 锚点样本数量（减少，让用户反馈更有权重）
const TYPICAL_TONAL_FLATNESS = 0.08  // Flatness 极低才视为典型 Tonal
const TYPICAL_NOISE_FLATNESS = 0.50  // Flatness 极高才视为典型 Noise
const USER_SAMPLE_WEIGHT = 5  // 用户反馈的权重（复制次数）

// 4D 锚点选择阈值
const TYPICAL_TONAL_PERIODICITY = 0.7  // 周期性高视为典型 Tonal
const TYPICAL_NOISE_PERIODICITY = 0.3  // 周期性低视为典型 Noise

/**
 * 4D 特征归一化函数
 * 将所有特征压缩到 0-1 范围，防止梯度爆炸
 */
interface NormalizedFeatures {
  flatness: number
  stability: number
  periodicity: number
  zcr: number
}

function normalizeFeatures4D(
  flatness: number, 
  variance: number, 
  periodicity: number, 
  zcrVariance: number
): NormalizedFeatures {
  return {
    flatness: flatness,                                    // 已经是 0-1
    stability: Math.min(1, Math.log10(variance + 1) / 5.0), // 对数缩放
    periodicity: periodicity,                              // 已经是 0-1
    zcr: Math.min(1, Math.log10(zcrVariance * 1000 + 1) / 3.0), // 对数缩放（关键！）
  }
}

// 兼容旧代码的 2D 版本
function normalizeFeatures(flatness: number, variance: number): { x1: number; x2: number } {
  const x1 = flatness
  const x2 = Math.min(1, Math.log10(variance + 1) / 6.0)
  return { x1, x2 }
}

export function CorpusInspector({ 
  matrix, 
  audioContext, 
  onClose,
  onReclassifyWithModel,
}: CorpusInspectorProps) {
  const [playingId, setPlayingId] = useState<string | null>(null)
  const [sortBy, setSortBy] = useState<'duration' | 'flatness' | 'stability' | 'periodicity' | 'zcr' | 'disagreement' | 'pitch'>('duration')
  const [sortDesc, setSortDesc] = useState(true)
  const [feedbackRecords, setFeedbackRecords] = useState<FeedbackRecord[]>([])
  const [showFeedbackPanel, setShowFeedbackPanel] = useState(false)
  const [showUncertainOnly, setShowUncertainOnly] = useState(false)
  const [trainer] = useState(() => new SimpleTrainer())
  const [modelTrained, setModelTrained] = useState(false)
  const [trainingAccuracy, setTrainingAccuracy] = useState<number | null>(null)
  const [trainingVersion, setTrainingVersion] = useState(0)  // 用于触发不确定性重新计算
  const sourceRef = useRef<AudioBufferSourceNode | null>(null)
  const gainRef = useRef<GainNode | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  // 清理播放
  useEffect(() => {
    return () => {
      if (sourceRef.current) {
        try { sourceRef.current.stop() } catch { /* ignore */ }
      }
    }
  }, [])

  // 自动从 localStorage 加载模型
  useEffect(() => {
    try {
      const saved = localStorage.getItem(MODEL_STORAGE_KEY)
      if (saved) {
        const model: ExportedModel = JSON.parse(saved)
        SimpleTrainer.fromExportedModel(model, trainer)
        setModelTrained(true)
        setTrainingAccuracy(model.trainingStats.accuracy)
        setTrainingVersion(v => v + 1)
        console.log('[AI] Loaded saved model from localStorage')
      }
    } catch (e) {
      console.warn('[AI] Failed to load saved model:', e)
    }
  }, [trainer])

  // 所有切片（平铺）
  const allSlices = useMemo(() => [
    ...matrix.lowNoise, ...matrix.midNoise, ...matrix.highNoise,
    ...matrix.lowTonal, ...matrix.midTonal, ...matrix.highTonal,
  ], [matrix])

  // 获取当前模型权重
  const currentWeights = useMemo(() => trainer.getWeights(), [trainer, modelTrained])

  // 已标记切片的 ID 集合
  const markedSliceIds = useMemo(() => {
    return new Set(feedbackRecords.map(r => r.sliceId))
  }, [feedbackRecords])

  // 计算每个切片的"分歧度"（模型预测与当前分类的差距）
  // 分歧度高 = 模型认为当前分类可能是错的
  const sliceDisagreement = useMemo(() => {
    const map = new Map<string, number>()
    for (const slice of allSlices) {
      // 使用 4D 归一化特征
      const norm = normalizeFeatures4D(slice.spectralFlatness, slice.centroidVariance, slice.periodicity, slice.zcrVariance)
      const prediction = trainer.predict(norm.flatness, norm.stability, norm.periodicity, norm.zcr)
      // 当前分类：Tonal=0, Noise=1
      const expected = slice.isTonal ? 0 : 1
      // 分歧度 = 预测与当前分类的差距
      const disagreement = Math.abs(prediction - expected)
      map.set(slice.id, disagreement)
    }
    return map
  }, [allSlices, trainer, modelTrained, trainingVersion])

  // 分歧最大的切片（前10个，排除已标记的）
  // 这些是模型认为"可能分类错误"的切片
  const disagreedSlices = useMemo(() => {
    return [...allSlices]
      .filter(s => !markedSliceIds.has(s.id))  // 排除已标记的
      .map(s => ({ slice: s, disagreement: sliceDisagreement.get(s.id) || 0 }))
      .filter(x => x.disagreement > 0.3)  // 只显示分歧度 > 30% 的
      .sort((a, b) => b.disagreement - a.disagreement)
      .slice(0, 10)
      .map(x => x.slice.id)
  }, [allSlices, sliceDisagreement, markedSliceIds])

  // 高分歧切片数量（模型认为可能错误的）
  const highDisagreementCount = useMemo(() => {
    return [...allSlices]
      .filter(s => !markedSliceIds.has(s.id))
      .filter(s => (sliceDisagreement.get(s.id) || 0) > 0.5)  // 分歧度 > 50%
      .length
  }, [allSlices, sliceDisagreement, markedSliceIds])

  // 自动保存模型到 localStorage
  const saveModelToStorage = useCallback(() => {
    try {
      const model = trainer.exportModel()
      localStorage.setItem(MODEL_STORAGE_KEY, JSON.stringify(model))
      console.log('[AI] Model auto-saved to localStorage')
    } catch (e) {
      console.warn('[AI] Failed to save model:', e)
    }
  }, [trainer])

  // 构建 4D 训练样本（包含用户反馈 + 锚点数据）
  const buildTrainingSamples = useCallback((records: FeedbackRecord[]): TrainingSample[] => {
    // 1. 用户标记的数据（这是要纠正的）- 给予更高权重
    const userSamples: TrainingSample[] = []
    for (const r of records) {
      const norm = normalizeFeatures4D(r.flatness, r.stability, r.periodicity, r.zcr)
      const sample: TrainingSample = {
        flatness: norm.flatness,
        stability: norm.stability,
        periodicity: norm.periodicity,
        zcr: norm.zcr,
        label: (r.correctCategory === 'noise' ? 1 : 0) as 0 | 1,
      }
      // 复制多次以增加权重
      for (let i = 0; i < USER_SAMPLE_WEIGHT; i++) {
        userSamples.push(sample)
      }
    }

    // 2. 锚点数据（只选特征极端的样本，防止与用户反馈冲突）
    const markedIds = new Set(records.map(r => r.sliceId))
    const anchorSamples: TrainingSample[] = []

    // 从所有切片中选，不依赖当前分类
    const allSlicesForAnchors = [
      ...matrix.lowTonal, ...matrix.midTonal, ...matrix.highTonal,
      ...matrix.lowNoise, ...matrix.midNoise, ...matrix.highNoise,
    ]
    
    // 典型 Tonal：Flatness 极低 AND Periodicity 高
    const typicalTonal = allSlicesForAnchors
      .filter(s => 
        s.spectralFlatness < TYPICAL_TONAL_FLATNESS && 
        s.periodicity > TYPICAL_TONAL_PERIODICITY &&
        !markedIds.has(s.id)
      )
      .slice(0, MAX_ANCHORS / 2)

    // 典型 Noise：Flatness 极高 AND Periodicity 低
    const typicalNoise = allSlicesForAnchors
      .filter(s => 
        s.spectralFlatness > TYPICAL_NOISE_FLATNESS && 
        s.periodicity < TYPICAL_NOISE_PERIODICITY &&
        !markedIds.has(s.id)
      )
      .slice(0, MAX_ANCHORS / 2)

    for (const s of typicalTonal) {
      const norm = normalizeFeatures4D(s.spectralFlatness, s.centroidVariance, s.periodicity, s.zcrVariance)
      anchorSamples.push({ 
        flatness: norm.flatness, 
        stability: norm.stability, 
        periodicity: norm.periodicity,
        zcr: norm.zcr,
        label: 0  // Tonal = 0
      })
    }

    for (const s of typicalNoise) {
      const norm = normalizeFeatures4D(s.spectralFlatness, s.centroidVariance, s.periodicity, s.zcrVariance)
      anchorSamples.push({ 
        flatness: norm.flatness, 
        stability: norm.stability, 
        periodicity: norm.periodicity,
        zcr: norm.zcr,
        label: 1  // Noise = 1
      })
    }

    console.log(`[AI] 4D Training with ${userSamples.length} user samples (${records.length} × ${USER_SAMPLE_WEIGHT}) + ${anchorSamples.length} anchor samples`)
    return [...userSamples, ...anchorSamples]
  }, [matrix])

  // 训练并应用模型
  const applyAndReclassify = useCallback(() => {
    // 如果有反馈数据，先训练
    if (feedbackRecords.length >= 1) {
      const samples = buildTrainingSamples(feedbackRecords)
      
      if (samples.length >= 2) {
        // 训练更多轮次
        trainer.train(samples, 1000)
        const accuracy = trainer.getAccuracy(samples)
        setTrainingAccuracy(accuracy)
        setModelTrained(true)
        setTrainingVersion(v => v + 1)
        
        // 输出调试信息
        const weights = trainer.getWeights()
        console.log(`[AI] Trained model weights:`, weights)
        console.log(`[AI] Training accuracy: ${(accuracy * 100).toFixed(1)}%`)
        
        // 验证每个用户反馈是否会被正确分类
        for (const r of feedbackRecords) {
          const norm = normalizeFeatures4D(r.flatness, r.stability, r.periodicity, r.zcr)
          const pred = trainer.predict(norm.flatness, norm.stability, norm.periodicity, norm.zcr)
          const wouldBeNoise = pred >= 0.5
          const expected = r.correctCategory === 'noise'
          console.log(`[AI] Feedback "${r.sliceId}": pred=${pred.toFixed(3)}, wouldBeNoise=${wouldBeNoise}, expected=${expected ? 'Noise' : 'Tonal'}, ${wouldBeNoise === expected ? '✓' : '✗'}`)
        }
        
        // 自动保存到 localStorage
        saveModelToStorage()
      }
    }
    
    // 应用模型
    onReclassifyWithModel(trainer)
    
    // 清除已应用的反馈记录（模型已经学会了）
    setFeedbackRecords([])
    console.log('[AI] Feedback records cleared after apply')
  }, [feedbackRecords, trainer, onReclassifyWithModel, saveModelToStorage, buildTrainingSamples])

  // 导出模型
  const exportModel = useCallback(() => {
    const model = trainer.exportModel()
    const json = JSON.stringify(model, null, 2)
    const blob = new Blob([json], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    
    const a = document.createElement('a')
    a.href = url
    a.download = `spectral-mosaic-model-${Date.now()}.json`
    a.click()
    URL.revokeObjectURL(url)
  }, [trainer])

  // 导入模型
  const importModel = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return

    const reader = new FileReader()
    reader.onload = (e) => {
      try {
        const json = e.target?.result as string
        const model = JSON.parse(json) as ExportedModel
        
        if (!model.weights || !model.version) {
          throw new Error('Invalid model format')
        }

        trainer.setWeights(model.weights)
        setModelTrained(true)
        setTrainingAccuracy(model.trainingStats.accuracy)
        setTrainingVersion(v => v + 1)
        
        // 保存到 localStorage
        saveModelToStorage()
        
        alert(`模型导入成功！\n训练样本: ${model.trainingStats.sampleCount}\n准确率: ${(model.trainingStats.accuracy * 100).toFixed(1)}%\n\n点击 "Apply & Reclassify" 应用到当前素材`)
      } catch (error) {
        console.error('[CorpusInspector] Failed to import model:', error)
        alert('模型导入失败：文件格式无效')
      }
    }
    reader.readAsText(file)
    event.target.value = ''
  }, [trainer, saveModelToStorage])

  // 标记切片为错误分类（自动预训练）
  const markAsWrongClassification = useCallback((slice: Slice, currentIsTonal: boolean) => {
    const correctCategory = currentIsTonal ? 'noise' : 'tonal'
    const existingIndex = feedbackRecords.findIndex(r => r.sliceId === slice.id)
    
    let newRecords: FeedbackRecord[]
    
    if (existingIndex >= 0) {
      // 取消标记
      newRecords = feedbackRecords.filter(r => r.sliceId !== slice.id)
    } else {
      // 添加新标记（保存所有 4D 特征）
      newRecords = [...feedbackRecords, {
        sliceId: slice.id,
        originalCategory: currentIsTonal ? 'tonal' : 'noise',
        correctCategory,
        flatness: slice.spectralFlatness,
        stability: slice.centroidVariance,
        periodicity: slice.periodicity,
        zcr: slice.zcrVariance,
      }]
    }
    
    setFeedbackRecords(newRecords)
    
    // 自动预训练（至少1个反馈后开始）
    if (newRecords.length >= 1) {
      const samples = buildTrainingSamples(newRecords)
      
      if (samples.length >= 2) {
        // 快速训练（300轮，包含锚点数据需要多一些）
        trainer.train(samples, 300)
        const accuracy = trainer.getAccuracy(samples)
        setTrainingAccuracy(accuracy)
        setModelTrained(true)
        
        // 触发分歧度重新计算
        setTrainingVersion(v => v + 1)
        
        // 自动保存到 localStorage
        saveModelToStorage()
        
        console.log(`[Inspector] Auto-trained with ${samples.length} samples, accuracy: ${(accuracy * 100).toFixed(0)}%`)
      }
    }
  }, [feedbackRecords, trainer, saveModelToStorage, buildTrainingSamples])

  // 检查切片是否被标记
  const isMarkedAsWrong = useCallback((sliceId: string) => {
    return feedbackRecords.some(r => r.sliceId === sliceId)
  }, [feedbackRecords])

  // 清除所有反馈
  const clearFeedback = useCallback(() => {
    setFeedbackRecords([])
    setTrainingAccuracy(null)
  }, [])

  // 重置模型
  const resetModel = useCallback(() => {
    trainer.reset()
    setModelTrained(false)
    setTrainingAccuracy(null)
    setFeedbackRecords([])
  }, [trainer])

  // 播放切片
  const playSlice = useCallback((slice: Slice) => {
    if (!audioContext) return

    if (sourceRef.current) {
      try {
        if (gainRef.current) {
          const now = audioContext.currentTime
          gainRef.current.gain.setValueAtTime(gainRef.current.gain.value, now)
          gainRef.current.gain.exponentialRampToValueAtTime(0.001, now + FADE_TIME)
        }
        setTimeout(() => {
          try { sourceRef.current?.stop() } catch { /* ignore */ }
        }, FADE_TIME * 1000)
      } catch { /* ignore */ }
    }

    const source = audioContext.createBufferSource()
    source.buffer = slice.buffer

    const gain = audioContext.createGain()
    const now = audioContext.currentTime

    gain.gain.setValueAtTime(0.001, now)
    gain.gain.exponentialRampToValueAtTime(1, now + FADE_TIME)

    const duration = slice.buffer.duration
    if (duration > FADE_TIME * 2) {
      gain.gain.setValueAtTime(1, now + duration - FADE_TIME)
      gain.gain.exponentialRampToValueAtTime(0.001, now + duration)
    }

    source.connect(gain)
    gain.connect(audioContext.destination)
    source.start()
    sourceRef.current = source
    gainRef.current = gain
    setPlayingId(slice.id)

    source.onended = () => {
      setPlayingId(null)
      sourceRef.current = null
      gainRef.current = null
    }
  }, [audioContext])

  // 停止播放
  const stopPlayback = useCallback(() => {
    if (!audioContext || !sourceRef.current) return
    try {
      if (gainRef.current) {
        const now = audioContext.currentTime
        gainRef.current.gain.setValueAtTime(gainRef.current.gain.value, now)
        gainRef.current.gain.exponentialRampToValueAtTime(0.001, now + FADE_TIME)
      }
      setTimeout(() => {
        try { sourceRef.current?.stop() } catch { /* ignore */ }
        setPlayingId(null)
        sourceRef.current = null
        gainRef.current = null
      }, FADE_TIME * 1000)
    } catch {
      setPlayingId(null)
    }
  }, [audioContext])

  // 排序切片
  const sortSlices = useCallback((slices: Slice[]): Slice[] => {
    return [...slices].sort((a, b) => {
      let diff = 0
      switch (sortBy) {
        case 'duration':
          diff = a.duration - b.duration
          break
        case 'flatness':
          diff = a.spectralFlatness - b.spectralFlatness
          break
        case 'stability':
          diff = a.centroidVariance - b.centroidVariance
          break
        case 'periodicity':
          diff = a.periodicity - b.periodicity
          break
        case 'zcr':
          diff = a.zcrVariance - b.zcrVariance
          break
        case 'disagreement':
          diff = (sliceDisagreement.get(a.id) || 0) - (sliceDisagreement.get(b.id) || 0)
          break
        case 'pitch':
          diff = (a.pitch || 0) - (b.pitch || 0)
          break
      }
      return sortDesc ? -diff : diff
    })
  }, [sortBy, sortDesc, sliceDisagreement])

  // 过滤切片（主动学习模式）
  const filterSlices = useCallback((slices: Slice[]): Slice[] => {
    if (!showUncertainOnly) return slices
    return slices.filter(s => disagreedSlices.includes(s.id))
  }, [showUncertainOnly, disagreedSlices])

  // 获取 4D 模型预测（使用归一化特征）
  const getModelPrediction = useCallback((slice: Slice): number | null => {
    const norm = normalizeFeatures4D(slice.spectralFlatness, slice.centroidVariance, slice.periodicity, slice.zcrVariance)
    return trainer.predict(norm.flatness, norm.stability, norm.periodicity, norm.zcr)
  }, [trainer])

  // 渲染单个分类列
  const renderColumn = (category: SliceCategory, label: string, isTonal: boolean) => {
    const slices = matrix[category] || []
    const filtered = filterSlices(slices)
    const sorted = sortSlices(filtered)
    const warningThreshold = isTonal ? TONAL_MIN_DURATION : NOISE_MIN_DURATION

    return (
      <div className="flex-1 min-w-[200px] flex flex-col border-r border-zinc-700 last:border-r-0">
        <div className={`
          p-2 border-b border-zinc-700 text-xs font-bold uppercase tracking-wide
          ${isTonal ? 'bg-indigo-900/50 text-indigo-300' : 'bg-orange-900/50 text-orange-300'}
        `}>
          {label}
          <span className="ml-2 text-white font-mono">
            ({showUncertainOnly ? `${filtered.length}/${slices.length}` : slices.length})
          </span>
        </div>

        <div className="flex-1 overflow-y-auto p-1 space-y-1 bg-zinc-900/50">
          {sorted.length === 0 ? (
            <div className="text-zinc-600 text-xs p-2 text-center italic">
              {showUncertainOnly ? 'No uncertain slices' : 'No slices'}
            </div>
          ) : (
            sorted.map(slice => {
              const isTooShort = slice.duration < warningThreshold
              const isPlaying = playingId === slice.id
              const isMarked = isMarkedAsWrong(slice.id)
              const prediction = getModelPrediction(slice)
              const disagreement = sliceDisagreement.get(slice.id) || 0
              const isDisagreed = disagreedSlices.includes(slice.id)
              const wouldBeNoise = prediction !== null && prediction >= 0.5
              const wouldChange = wouldBeNoise !== !isTonal

              return (
                <div
                  key={slice.id}
                  className={`
                    p-2 rounded transition-all text-[10px] font-mono relative
                    ${isPlaying 
                      ? 'bg-green-600 text-white ring-2 ring-green-400' 
                      : isMarked
                        ? 'bg-yellow-900/50 text-yellow-200 ring-2 ring-yellow-500'
                        : isDisagreed && !showUncertainOnly
                          ? 'bg-cyan-900/30 text-cyan-200 ring-1 ring-cyan-500'
                          : wouldChange
                            ? 'bg-purple-900/30 text-purple-200 ring-1 ring-purple-500'
                            : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700'
                    }
                    ${isTooShort ? 'border-2 border-red-500' : 'border border-zinc-700'}
                  `}
                >
                  <div 
                    onClick={() => isPlaying ? stopPlayback() : playSlice(slice)}
                    className="cursor-pointer"
                  >
                    <div className="flex justify-between items-center mb-1">
                      <span className="truncate max-w-[90px]" title={slice.name}>
                        {slice.name}
                      </span>
                      <span className={`${isTooShort ? 'text-red-400 font-bold' : 'text-zinc-500'}`}>
                        {(slice.duration * 1000).toFixed(0)}ms
                      </span>
                    </div>

                    <div className="flex flex-wrap justify-between text-zinc-500 gap-1 text-[9px]">
                      <span title="Flatness (0=Tonal, 1=Noise)">F:{slice.spectralFlatness.toFixed(2)}</span>
                      <span title="Periodicity (0=Noise, 1=Tonal)">P:{slice.periodicity.toFixed(2)}</span>
                      <span title="Pitch (Hz)" className="text-cyan-400">{slice.pitch ? `${slice.pitch.toFixed(0)}Hz` : '?'}</span>
                    </div>
                    <div className="flex flex-wrap justify-between text-zinc-500 gap-1 text-[9px]">
                      <span title="Stability (variance)">S:{slice.centroidVariance.toFixed(2)}</span>
                      <span title="ZCR Variance (roughness)">Z:{slice.zcrVariance.toFixed(2)}</span>
                    </div>

                    {/* 模型预测和分歧度 */}
                    <div className="mt-1 flex justify-between text-[9px]">
                      <span className={wouldChange ? 'text-purple-300' : 'text-zinc-500'}>
                        {(prediction! * 100).toFixed(0)}%N {wouldChange && '⚡'}
                      </span>
                      {isDisagreed && (
                        <span className="text-cyan-400" title="Model disagrees with current classification">
                          ⚠{(disagreement * 100).toFixed(0)}%
                        </span>
                      )}
                    </div>

                    {isPlaying && (
                      <div className="mt-1 text-center text-[8px] text-green-200">▶ Playing...</div>
                    )}
                  </div>

                  <button
                    onClick={(e) => {
                      e.stopPropagation()
                      markAsWrongClassification(slice, isTonal)
                    }}
                    className={`
                      mt-1.5 w-full py-0.5 rounded text-[9px] transition-colors
                      ${isMarked 
                        ? 'bg-yellow-600 text-white hover:bg-yellow-500' 
                        : 'bg-zinc-700 text-zinc-400 hover:bg-zinc-600 hover:text-white'
                      }
                    `}
                  >
                    {isMarked ? '✓ Marked' : `→ ${isTonal ? 'Noise' : 'Tonal'}`}
                  </button>
                </div>
              )
            })
          )}
        </div>
      </div>
    )
  }

  // 统计信息
  const totalSlices = allSlices.length
  const warningCount = Object.entries(matrix).reduce((sum, [key, arr]) => {
    const isTonal = key.includes('Tonal')
    const threshold = isTonal ? TONAL_MIN_DURATION : NOISE_MIN_DURATION
    return sum + arr.filter(s => s.duration < threshold).length
  }, 0)

  // 反馈统计
  const feedbackStats = useMemo(() => {
    const shouldBeTonal = feedbackRecords.filter(r => r.correctCategory === 'tonal').length
    const shouldBeNoise = feedbackRecords.filter(r => r.correctCategory === 'noise').length
    return { shouldBeTonal, shouldBeNoise, total: feedbackRecords.length }
  }, [feedbackRecords])

  // 模型会改变多少切片
  const predictedChanges = useMemo(() => {
    let count = 0
    for (const slice of allSlices) {
      const norm = normalizeFeatures4D(slice.spectralFlatness, slice.centroidVariance, slice.periodicity, slice.zcrVariance)
      const prediction = trainer.predict(norm.flatness, norm.stability, norm.periodicity, norm.zcr)
      const wouldBeNoise = prediction >= 0.5
      if (wouldBeNoise !== !slice.isTonal) count++
    }
    return count
  }, [allSlices, trainer, modelTrained])

  // 是否可以应用
  const canApply = modelTrained || feedbackStats.total >= 2

  return (
    <div className="fixed inset-0 bg-black/90 z-50 flex flex-col font-mono">
      <input
        ref={fileInputRef}
        type="file"
        accept=".json"
        className="hidden"
        onChange={importModel}
      />

      {/* 顶部工具栏 */}
      <div className="h-12 bg-zinc-800 flex items-center justify-between px-4 border-b border-zinc-700">
        <div className="flex items-center gap-4">
          <h2 className="text-white font-bold text-lg">🔬 Corpus Inspector</h2>
          <span className="text-zinc-400 text-sm">
            {totalSlices} slices
            {warningCount > 0 && <span className="text-red-400 ml-2">⚠ {warningCount}</span>}
          </span>
          {feedbackStats.total > 0 && (
            <span className="text-yellow-400 text-sm">📝 {feedbackStats.total}</span>
          )}
          {modelTrained && (
            <span className="text-green-400 text-sm">
              🤖 {trainingAccuracy !== null ? `${(trainingAccuracy * 100).toFixed(0)}%` : 'Ready'}
            </span>
          )}
        </div>

        <div className="flex items-center gap-3">
          {/* 主动学习：只显示不确定的 */}
          <button
            onClick={() => setShowUncertainOnly(!showUncertainOnly)}
            className={`
              px-3 py-1 rounded text-xs transition-colors
              ${showUncertainOnly 
                ? 'bg-cyan-600 text-white' 
                : 'bg-zinc-700 text-zinc-300 hover:bg-zinc-600'
              }
            `}
            title={`Show slices the model disagrees with.\n${highDisagreementCount} slices may be misclassified.`}
          >
            🎯 {highDisagreementCount > 0 ? `${highDisagreementCount} to check` : '✓ All good'}
          </button>
          
          {/* 收敛状态提示 */}
          {modelTrained && highDisagreementCount === 0 && (
            <span className="text-green-400 text-xs">
              ✓ Model converged!
            </span>
          )}

          <button
            onClick={() => setShowFeedbackPanel(!showFeedbackPanel)}
            className={`
              px-3 py-1 rounded text-xs transition-colors
              ${showFeedbackPanel 
                ? 'bg-yellow-600 text-white' 
                : 'bg-zinc-700 text-zinc-300 hover:bg-zinc-600'
              }
            `}
          >
            ⚙️ AI Panel
          </button>

          <div className="flex items-center gap-2 text-sm">
            <select
              value={sortBy}
              onChange={e => setSortBy(e.target.value as typeof sortBy)}
              className="bg-zinc-700 text-white px-2 py-1 rounded text-xs"
            >
              <option value="duration">Duration</option>
              <option value="flatness">Flatness</option>
              <option value="periodicity">Periodicity</option>
              <option value="stability">Stability</option>
              <option value="zcr">ZCR</option>
              <option value="disagreement">Disagreement</option>
              <option value="pitch">Pitch (Hz)</option>
            </select>
            <button
              onClick={() => setSortDesc(!sortDesc)}
              className="text-zinc-400 hover:text-white"
            >
              {sortDesc ? '↓' : '↑'}
            </button>
          </div>

          <button onClick={onClose} className="text-zinc-400 hover:text-white text-xl px-2">✕</button>
        </div>
      </div>

      {/* AI 面板 */}
      {showFeedbackPanel && (
        <div className="bg-zinc-800/80 border-b border-zinc-700 p-4">
          <div className="max-w-5xl mx-auto grid grid-cols-4 gap-4">
            {/* 反馈统计 */}
            <div className="bg-zinc-900 rounded-lg p-3">
              <div className="text-xs text-zinc-500 mb-1">Feedback</div>
              <div className="flex gap-3 text-sm">
                <span><span className="text-indigo-400 font-bold">{feedbackStats.shouldBeTonal}</span> →T</span>
                <span><span className="text-orange-400 font-bold">{feedbackStats.shouldBeNoise}</span> →N</span>
              </div>
              {feedbackStats.total > 0 && (
                <button onClick={clearFeedback} className="mt-2 text-xs text-red-400 hover:text-red-300">
                  Clear
                </button>
              )}
            </div>

            {/* 模型权重 */}
            <div className="bg-zinc-900 rounded-lg p-3">
              <div className="text-xs text-zinc-500 mb-1">Model</div>
              <div className="text-[10px] grid grid-cols-3 gap-1">
                <span>F:{currentWeights.w_flatness.toFixed(1)}</span>
                <span>S:{currentWeights.w_stability.toFixed(1)}</span>
                <span>B:{currentWeights.bias.toFixed(1)}</span>
              </div>
              {modelTrained && (
                <button onClick={resetModel} className="mt-2 text-xs text-zinc-500 hover:text-zinc-300">
                  Reset
                </button>
              )}
            </div>

            {/* 训练进度和应用 */}
            <div className="bg-zinc-900 rounded-lg p-3">
              <div className="text-xs text-zinc-500 mb-1">Training Progress</div>
              
              {/* 进度条 */}
              <div className="mb-2">
                <div className="flex justify-between text-[9px] text-zinc-400 mb-1">
                  <span>{feedbackStats.total} samples</span>
                  <span>{highDisagreementCount > 0 ? `${highDisagreementCount} to check` : '✓ All good'}</span>
                </div>
                <div className="h-1.5 bg-zinc-700 rounded-full overflow-hidden">
                  <div 
                    className={`h-full transition-all ${highDisagreementCount === 0 ? 'bg-green-500' : 'bg-cyan-500'}`}
                    style={{ width: `${Math.min(100, feedbackStats.total * 10)}%` }}
                  />
                </div>
              </div>
              
              <button
                onClick={applyAndReclassify}
                disabled={!canApply}
                className="w-full px-3 py-2 bg-green-600 hover:bg-green-500 disabled:bg-zinc-700 disabled:text-zinc-500 text-white text-xs rounded transition-colors"
              >
                ✨ Apply & Reclassify
                {predictedChanges > 0 && <span className="ml-1">({predictedChanges})</span>}
              </button>
            </div>

            {/* 导入导出 */}
            <div className="bg-zinc-900 rounded-lg p-3">
              <div className="text-xs text-zinc-500 mb-2">Model I/O</div>
              <div className="flex gap-2">
                <button
                  onClick={exportModel}
                  disabled={!modelTrained}
                  className="flex-1 px-2 py-1.5 bg-zinc-700 hover:bg-zinc-600 disabled:opacity-50 text-white text-xs rounded"
                >
                  📤 Export
                </button>
                <button
                  onClick={() => fileInputRef.current?.click()}
                  className="flex-1 px-2 py-1.5 bg-zinc-700 hover:bg-zinc-600 text-white text-xs rounded"
                >
                  📥 Import
                </button>
              </div>
            </div>
          </div>

          <div className="mt-3 text-xs text-zinc-500 text-center">
            💡 每次标记后模型自动学习并保存。当待检查数量降为 0，表示模型已收敛，可以应用！
          </div>
        </div>
      )}

      {/* 图例 */}
      <div className="h-7 bg-zinc-800/50 flex items-center justify-center gap-5 text-[10px] text-zinc-400 border-b border-zinc-700">
        <span className="flex items-center gap-1"><span className="w-2 h-2 border-2 border-red-500 rounded"></span>Short</span>
        <span className="flex items-center gap-1"><span className="w-2 h-2 bg-yellow-600 rounded"></span>Marked</span>
        <span className="flex items-center gap-1"><span className="w-2 h-2 bg-cyan-600 rounded"></span>Suspect</span>
        <span className="flex items-center gap-1"><span className="w-2 h-2 bg-purple-600 rounded"></span>Would change</span>
        <span className="flex items-center gap-1"><span className="w-2 h-2 bg-green-600 rounded"></span>Playing</span>
      </div>

      {/* 6 列矩阵 */}
      <div className="flex-1 flex overflow-x-auto">
        {renderColumn('lowNoise', 'Low Noise', false)}
        {renderColumn('midNoise', 'Mid Noise', false)}
        {renderColumn('highNoise', 'High Noise', false)}
        {renderColumn('lowTonal', 'Low Tonal', true)}
        {renderColumn('midTonal', 'Mid Tonal', true)}
        {renderColumn('highTonal', 'High Tonal', true)}
      </div>

      {/* 底部 */}
      <div className="h-7 bg-zinc-800 flex items-center justify-center text-[10px] text-zinc-500 border-t border-zinc-700">
        Click to play • Mark wrong → Apply & Reclassify • Model auto-saves to browser
      </div>
    </div>
  )
}
