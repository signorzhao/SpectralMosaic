/**
 * 素材源文件上传组件
 * 支持批量上传，自动切片和分箱
 */

import { useCallback, useState } from 'react'
import { useDropzone } from 'react-dropzone'
import { FolderUp, Loader2, Trash2, RefreshCw } from 'lucide-react'
import { useI18nStore } from '../store/i18nStore'
import { SourceFile, Slice, FrequencyBand, FREQUENCY_BANDS } from '../types'

interface SourceUploaderProps {
  audioContext: AudioContext | null
  sourceFiles: SourceFile[]
  slicingThreshold: number
  onFilesProcessed: (files: SourceFile[]) => void
  onRemoveFile: (id: string) => void
  onClearAll: () => void
  onReslice: () => void
}

/**
 * 计算频谱质心 (简化版)
 */
function calculateSpectralCentroid(buffer: AudioBuffer): number {
  const data = buffer.getChannelData(0)
  
  let zeroCrossings = 0
  for (let i = 1; i < data.length; i++) {
    if ((data[i] >= 0 && data[i - 1] < 0) || (data[i] < 0 && data[i - 1] >= 0)) {
      zeroCrossings++
    }
  }
  
  const zeroCrossingRate = zeroCrossings / data.length * buffer.sampleRate / 2
  return Math.min(zeroCrossingRate, 10000)
}

/**
 * 根据质心确定频段
 */
function determineBand(centroid: number): FrequencyBand {
  if (centroid < FREQUENCY_BANDS.LOW_CUTOFF) return 'low'
  if (centroid < FREQUENCY_BANDS.HIGH_CUTOFF) return 'mid'
  return 'high'
}

/**
 * 计算 RMS 能量
 */
function calculateRMS(buffer: AudioBuffer): number {
  const data = buffer.getChannelData(0)
  let sum = 0
  for (let i = 0; i < data.length; i++) {
    sum += data[i] * data[i]
  }
  return Math.sqrt(sum / data.length)
}

/**
 * Gate Detection 切片算法
 */
function detectSlices(
  buffer: AudioBuffer,
  threshold: number,
  minDuration: number = 0.05,
  holdTime: number = 0.1
): Array<{ start: number; end: number }> {
  const data = buffer.getChannelData(0)
  const sampleRate = buffer.sampleRate
  const holdSamples = Math.floor(holdTime * sampleRate)
  const minSamples = Math.floor(minDuration * sampleRate)
  
  const slices: Array<{ start: number; end: number }> = []
  
  let isActive = false
  let sliceStart = 0
  let silenceCount = 0
  
  const frameSize = 512
  for (let i = 0; i < data.length; i += frameSize) {
    let frameSum = 0
    const end = Math.min(i + frameSize, data.length)
    for (let j = i; j < end; j++) {
      frameSum += data[j] * data[j]
    }
    const rms = Math.sqrt(frameSum / (end - i))
    
    if (rms > threshold) {
      if (!isActive) {
        isActive = true
        sliceStart = i
      }
      silenceCount = 0
    } else if (isActive) {
      silenceCount += frameSize
      if (silenceCount >= holdSamples) {
        const sliceEnd = i - silenceCount + frameSize
        if (sliceEnd - sliceStart >= minSamples) {
          slices.push({
            start: sliceStart / sampleRate,
            end: sliceEnd / sampleRate,
          })
        }
        isActive = false
        silenceCount = 0
      }
    }
  }
  
  // 处理最后一个切片
  if (isActive) {
    const sliceEnd = data.length
    if (sliceEnd - sliceStart >= minSamples) {
      slices.push({
        start: sliceStart / sampleRate,
        end: sliceEnd / sampleRate,
      })
    }
  }
  
  return slices
}

/**
 * 从 buffer 中提取切片
 */
function extractSliceBuffer(
  ctx: AudioContext,
  buffer: AudioBuffer,
  startTime: number,
  endTime: number
): AudioBuffer {
  const startSample = Math.floor(startTime * buffer.sampleRate)
  const endSample = Math.floor(endTime * buffer.sampleRate)
  const length = Math.max(1, endSample - startSample)
  
  const sliceBuffer = ctx.createBuffer(
    buffer.numberOfChannels,
    length,
    buffer.sampleRate
  )
  
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const sourceData = buffer.getChannelData(channel)
    const targetData = sliceBuffer.getChannelData(channel)
    for (let i = 0; i < length; i++) {
      targetData[i] = sourceData[startSample + i] ?? 0
    }
  }
  
  return sliceBuffer
}

// 生成唯一 ID
function generateId(): string {
  return `${Date.now()}_${Math.random().toString(36).substr(2, 9)}`
}

export function SourceUploader({
  audioContext,
  sourceFiles,
  slicingThreshold,
  onFilesProcessed,
  onRemoveFile,
  onClearAll,
  onReslice,
}: SourceUploaderProps) {
  const { t } = useI18nStore()
  const [isProcessing, setIsProcessing] = useState(false)
  const [progress, setProgress] = useState('')

  /**
   * 处理单个文件
   */
  const processFile = useCallback(async (file: File): Promise<SourceFile | null> => {
    if (!audioContext) return null
    
    try {
      setProgress(`解码 ${file.name}...`)
      
      const arrayBuffer = await file.arrayBuffer()
      const buffer = await audioContext.decodeAudioData(arrayBuffer)
      
      setProgress(`切片 ${file.name}...`)
      
      // 检测切片位置
      const slicePositions = detectSlices(buffer, slicingThreshold)
      
      const sourceFileId = generateId()
      const slices: Slice[] = []
      
      // 处理每个切片
      for (let i = 0; i < slicePositions.length; i++) {
        const pos = slicePositions[i]
        const sliceBuffer = extractSliceBuffer(audioContext, buffer, pos.start, pos.end)
        
        const centroid = calculateSpectralCentroid(sliceBuffer)
        const band = determineBand(centroid)
        const rmsEnergy = calculateRMS(sliceBuffer)
        // 简化分类: 基于频谱质心估算
        const isTonal = centroid > 1000 && centroid < 3000
        const spectralFlatness = isTonal ? 0.15 : 0.4
        const centroidVariance = isTonal ? 0.1 : 0.4
        const periodicity = isTonal ? 0.7 : 0.3
        const zcrVariance = isTonal ? 0.2 : 0.5
        const pitch = centroid  // 使用质心作为音高估算
        
        const slice: Slice = {
          id: generateId(),
          name: `${file.name.replace(/\.[^/.]+$/, '')}_${i + 1}`,
          buffer: sliceBuffer,
          spectralCentroid: centroid,
          spectralFlatness,
          centroidVariance,
          periodicity,
          zcrVariance,
          pitch,
          band,
          isTonal,
          category: `${band}${isTonal ? 'Tonal' : 'Noise'}` as Slice['category'],
          rmsEnergy,
          duration: sliceBuffer.duration,
          startTime: pos.start,
          endTime: pos.end,
          sourceFileId,
        }
        
        slices.push(slice)
      }
      
      return {
        id: sourceFileId,
        name: file.name,
        buffer,
        duration: buffer.duration,
        slices,
      }
    } catch (err) {
      console.error(`Error processing ${file.name}:`, err)
      return null
    }
  }, [audioContext, slicingThreshold])

  /**
   * 处理文件拖放
   */
  const handleFileDrop = useCallback(async (acceptedFiles: File[]) => {
    if (acceptedFiles.length === 0 || !audioContext) return
    
    setIsProcessing(true)
    setProgress('准备处理...')
    
    try {
      const processedFiles: SourceFile[] = []
      
      for (let i = 0; i < acceptedFiles.length; i++) {
        const file = acceptedFiles[i]
        setProgress(`处理 ${i + 1}/${acceptedFiles.length}: ${file.name}`)
        
        const sourceFile = await processFile(file)
        if (sourceFile) {
          processedFiles.push(sourceFile)
        }
      }
      
      if (processedFiles.length > 0) {
        onFilesProcessed(processedFiles)
        setProgress(`完成，共处理 ${processedFiles.length} 个文件`)
      } else {
        setProgress('没有文件被成功处理')
      }
    } catch (err) {
      console.error('[SourceUploader] Error:', err)
      setProgress('处理失败')
    } finally {
      setIsProcessing(false)
      setTimeout(() => setProgress(''), 3000)
    }
  }, [audioContext, processFile, onFilesProcessed])

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop: handleFileDrop,
    accept: {
      'audio/*': ['.mp3', '.wav', '.ogg', '.flac', '.m4a', '.aac'],
    },
    disabled: isProcessing || !audioContext,
  })

  const totalSlices = sourceFiles.reduce((acc, f) => acc + f.slices.length, 0)

  return (
    <div className="space-y-4">
      {/* 上传区域 */}
      <div
        {...getRootProps()}
        className={`
          p-6 border-2 border-dashed rounded-lg cursor-pointer transition-colors
          ${isDragActive 
            ? 'border-green-500 bg-green-500/10' 
            : 'border-zinc-700 hover:border-zinc-600 bg-zinc-900'
          }
          ${isProcessing ? 'pointer-events-none opacity-50' : ''}
          ${!audioContext ? 'opacity-50 cursor-not-allowed' : ''}
        `}
      >
        <input {...getInputProps()} />
        
        <div className="flex flex-col items-center gap-2 text-center">
          {isProcessing ? (
            <>
              <Loader2 className="w-8 h-8 text-green-500 animate-spin" />
              <p className="text-sm text-zinc-400">{progress}</p>
            </>
          ) : (
            <>
              <FolderUp className="w-8 h-8 text-zinc-500" />
              <p className="text-sm text-zinc-300">
                {t('uploadSources')}
              </p>
              <p className="text-xs text-zinc-500">
                支持批量上传，自动切片分箱
              </p>
            </>
          )}
        </div>
      </div>

      {/* 状态消息 */}
      {progress && !isProcessing && (
        <p className="text-xs text-zinc-500 text-center">{progress}</p>
      )}

      {/* 已上传文件列表 */}
      {sourceFiles.length > 0 && (
        <div className="space-y-2">
          <div className="flex justify-between items-center">
            <span className="text-sm text-zinc-400">
              {sourceFiles.length} 个文件 · {totalSlices} 个切片
            </span>
            <div className="flex gap-2">
              <button
                onClick={onReslice}
                disabled={isProcessing}
                className="text-xs text-blue-400 hover:text-blue-300 disabled:opacity-50 flex items-center gap-1"
              >
                <RefreshCw className="w-3 h-3" />
                重新切片
              </button>
              <button
                onClick={onClearAll}
                disabled={isProcessing}
                className="text-xs text-red-400 hover:text-red-300 disabled:opacity-50 flex items-center gap-1"
              >
                <Trash2 className="w-3 h-3" />
                清空全部
              </button>
            </div>
          </div>
          
          <div className="max-h-40 overflow-y-auto space-y-1 pr-1">
            {sourceFiles.map((file) => (
              <div
                key={file.id}
                className="flex items-center justify-between p-2 bg-zinc-800 rounded text-sm"
              >
                <span className="text-zinc-300 truncate flex-1">
                  {file.name}
                </span>
                <div className="flex items-center gap-2 flex-shrink-0">
                  <span className="text-zinc-500 text-xs">
                    {file.slices.length} 切片
                  </span>
                  {/* 频段分布点 */}
                  <div className="flex gap-0.5">
                    {file.slices.filter(s => s.band === 'low').length > 0 && (
                      <span className="w-2 h-2 bg-red-500 rounded-full" title="Low" />
                    )}
                    {file.slices.filter(s => s.band === 'mid').length > 0 && (
                      <span className="w-2 h-2 bg-green-500 rounded-full" title="Mid" />
                    )}
                    {file.slices.filter(s => s.band === 'high').length > 0 && (
                      <span className="w-2 h-2 bg-blue-500 rounded-full" title="High" />
                    )}
                  </div>
                  <button
                    onClick={() => onRemoveFile(file.id)}
                    className="p-1 text-zinc-500 hover:text-red-400"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
