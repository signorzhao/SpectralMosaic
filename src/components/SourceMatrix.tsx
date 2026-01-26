/**
 * Source Matrix 组件 (The Palette)
 * 2x3 网格：Noise/Tonal × High/Mid/Low
 */

import { useCallback, useState, useEffect, useRef } from 'react'
import { useDropzone } from 'react-dropzone'
import { FolderUp, Loader2, Waves, Music, Trash2 } from 'lucide-react'
import { 
  SourceMatrix as SourceMatrixType, 
  MatrixStats, 
  SliceCategory,
  FREQUENCY_BANDS,
  ZCR_VARIANCE_THRESHOLD 
} from '../types'

interface SourceMatrixProps {
  matrix: SourceMatrixType
  stats: MatrixStats
  isProcessing: boolean
  processingMessage: string
  slicingThreshold: number
  cleanLevel: number  // 0-100, 用于辉光效果
  onFilesDropped: (files: File[]) => void
  onClearAll?: () => void  // 清空所有素材
}

// 矩阵格子配置
const MATRIX_CONFIG: Record<SliceCategory, {
  label: string
  description: string
  color: string
  bgColor: string
  glowColor: string
}> = {
  highNoise: {
    label: 'HIGH NOISE',
    description: 'Hiss/Click',
    color: 'text-blue-400',
    bgColor: 'bg-blue-500/10',
    glowColor: 'shadow-blue-500/30',
  },
  midNoise: {
    label: 'MID NOISE',
    description: 'Impact/Body',
    color: 'text-green-400',
    bgColor: 'bg-green-500/10',
    glowColor: 'shadow-green-500/30',
  },
  lowNoise: {
    label: 'LOW NOISE',
    description: 'Rumble/Kick',
    color: 'text-red-400',
    bgColor: 'bg-red-500/10',
    glowColor: 'shadow-red-500/30',
  },
  highTonal: {
    label: 'HIGH TONAL',
    description: 'Violin/Synth',
    color: 'text-blue-400',
    bgColor: 'bg-blue-500/10',
    glowColor: 'shadow-blue-500/30',
  },
  midTonal: {
    label: 'MID TONAL',
    description: 'Keys/Pad',
    color: 'text-green-400',
    bgColor: 'bg-green-500/10',
    glowColor: 'shadow-green-500/30',
  },
  lowTonal: {
    label: 'LOW TONAL',
    description: 'Bass/Sub',
    color: 'text-red-400',
    bgColor: 'bg-red-500/10',
    glowColor: 'shadow-red-500/30',
  },
}

// 动画数字组件
function AnimatedNumber({ value, className }: { value: number; className?: string }) {
  const [displayValue, setDisplayValue] = useState(value)
  const prevValueRef = useRef(value)

  useEffect(() => {
    if (value === prevValueRef.current) return
    
    const start = prevValueRef.current
    const end = value
    const duration = 300
    const startTime = performance.now()

    const animate = (currentTime: number) => {
      const elapsed = currentTime - startTime
      const progress = Math.min(elapsed / duration, 1)
      
      // Ease out
      const easeOut = 1 - Math.pow(1 - progress, 3)
      const current = Math.round(start + (end - start) * easeOut)
      
      setDisplayValue(current)
      
      if (progress < 1) {
        requestAnimationFrame(animate)
      }
    }

    requestAnimationFrame(animate)
    prevValueRef.current = value
  }, [value])

  return <span className={className}>{displayValue}</span>
}

// 单个格子组件
function MatrixCell({
  category,
  count,
  cleanLevel,
}: {
  category: SliceCategory
  count: number
  cleanLevel: number
}) {
  const config = MATRIX_CONFIG[category]
  const isLowOrHigh = category.startsWith('low') || category.startsWith('high')
  const glowIntensity = isLowOrHigh ? cleanLevel / 100 : 0

  return (
    <div
      className={`
        p-3 rounded-lg border border-zinc-700/50 transition-all duration-300
        ${config.bgColor}
        ${glowIntensity > 0 ? `shadow-lg ${config.glowColor}` : ''}
      `}
      style={{
        boxShadow: glowIntensity > 0 
          ? `0 0 ${20 * glowIntensity}px ${config.glowColor.replace('shadow-', '').replace('/30', '')}` 
          : undefined,
      }}
    >
      <div className="text-center">
        <p className={`text-[10px] font-medium ${config.color} uppercase tracking-wider`}>
          {config.label}
        </p>
        <p className="text-[9px] text-zinc-500 mb-1">
          {config.description}
        </p>
        <AnimatedNumber 
          value={count} 
          className="text-2xl font-bold text-zinc-100"
        />
        <p className="text-[10px] text-zinc-500">
          {count === 0 ? 'Empty' : `${count} slices`}
        </p>
      </div>
    </div>
  )
}

export function SourceMatrix({
  matrix,
  stats,
  isProcessing,
  processingMessage,
  slicingThreshold,
  cleanLevel,
  onFilesDropped,
  onClearAll,
}: SourceMatrixProps) {
  const handleDrop = useCallback((acceptedFiles: File[]) => {
    if (acceptedFiles.length > 0) {
      onFilesDropped(acceptedFiles)
    }
  }, [onFilesDropped])

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop: handleDrop,
    accept: {
      'audio/*': ['.mp3', '.wav', '.ogg', '.flac', '.m4a', '.aac'],
    },
    disabled: isProcessing,
  })

  return (
    <div className="space-y-4">
      {/* 2x3 矩阵 */}
      <div className="grid grid-cols-2 gap-3">
        {/* 列标题 */}
        <div className="text-center">
          <div className="flex items-center justify-center gap-1 text-xs text-zinc-400 mb-2">
            <Waves className="w-3 h-3" />
            <span>NOISE LAYER</span>
          </div>
        </div>
        <div className="text-center">
          <div className="flex items-center justify-center gap-1 text-xs text-zinc-400 mb-2">
            <Music className="w-3 h-3" />
            <span>TONAL LAYER</span>
          </div>
        </div>

        {/* HIGH 行 */}
        <MatrixCell category="highNoise" count={stats.highNoise} cleanLevel={cleanLevel} />
        <MatrixCell category="highTonal" count={stats.highTonal} cleanLevel={cleanLevel} />

        {/* MID 行 */}
        <MatrixCell category="midNoise" count={stats.midNoise} cleanLevel={cleanLevel} />
        <MatrixCell category="midTonal" count={stats.midTonal} cleanLevel={cleanLevel} />

        {/* LOW 行 */}
        <MatrixCell category="lowNoise" count={stats.lowNoise} cleanLevel={cleanLevel} />
        <MatrixCell category="lowTonal" count={stats.lowTonal} cleanLevel={cleanLevel} />
      </div>

      {/* 总计 + 清空按钮 */}
      <div className="flex items-center justify-center gap-3">
        <div className="text-sm">
          <span className="text-zinc-500">Total: </span>
          <AnimatedNumber value={stats.total} className="text-zinc-100 font-bold" />
          <span className="text-zinc-500"> slices</span>
        </div>
        
        {stats.total > 0 && onClearAll && (
          <button
            onClick={onClearAll}
            className="px-2 py-1 text-xs text-red-400 hover:text-red-300 hover:bg-red-500/10 rounded transition-colors flex items-center gap-1"
          >
            <Trash2 className="w-3 h-3" />
            清空
          </button>
        )}
      </div>

      {/* 拖放区域 */}
      <div
        {...getRootProps()}
        className={`
          p-4 border-2 border-dashed rounded-lg cursor-pointer transition-all
          ${isDragActive 
            ? 'border-green-500 bg-green-500/10' 
            : 'border-zinc-700 hover:border-zinc-600 bg-zinc-900/50'
          }
          ${isProcessing ? 'pointer-events-none opacity-50' : ''}
        `}
      >
        <input {...getInputProps()} />
        
        <div className="flex flex-col items-center gap-2 text-center">
          {isProcessing ? (
            <>
              <Loader2 className="w-6 h-6 text-green-500 animate-spin" />
              <p className="text-xs text-zinc-400">{processingMessage}</p>
            </>
          ) : (
            <>
              <FolderUp className="w-6 h-6 text-zinc-500" />
              <p className="text-xs text-zinc-300">
                Drop Folder Here
              </p>
              <p className="text-[10px] text-zinc-500">
                Auto-Slicing: {Math.round(-40 + slicingThreshold * 40)}dB
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
