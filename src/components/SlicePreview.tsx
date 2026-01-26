/**
 * 智能切片预览组件
 * 显示波形、切分位置、阈值调整
 */

import { useRef, useEffect, useState, useCallback } from 'react'
import { Check, X } from 'lucide-react'
import { useI18nStore } from '../store/i18nStore'

interface SlicePosition {
  start: number
  end: number
}

interface SlicePreviewProps {
  buffer: AudioBuffer
  fileName: string
  threshold: number
  onThresholdChange: (value: number) => void
  onConfirm: (slicePositions: SlicePosition[]) => void
  onCancel: () => void
}

export function SlicePreview({
  buffer,
  fileName,
  threshold,
  onThresholdChange,
  onConfirm,
  onCancel,
}: SlicePreviewProps) {
  const { t } = useI18nStore()
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [slicePositions, setSlicePositions] = useState<SlicePosition[]>([])
  
  // 检测切片
  const detectSlices = useCallback(() => {
    const data = buffer.getChannelData(0)
    const sampleRate = buffer.sampleRate
    const windowSize = 512
    const holdSamples = Math.floor(sampleRate * 0.2)
    
    const slices: SlicePosition[] = []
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
  }, [buffer, threshold])
  
  // 更新切片位置
  useEffect(() => {
    const positions = detectSlices()
    setSlicePositions(positions)
  }, [detectSlices])
  
  // 绘制波形和切分线
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    
    const width = canvas.width
    const height = canvas.height
    
    // 清空
    ctx.fillStyle = '#09090b'
    ctx.fillRect(0, 0, width, height)
    
    // 绘制波形
    const data = buffer.getChannelData(0)
    const step = Math.ceil(data.length / width)
    const centerY = height / 2
    
    ctx.strokeStyle = '#3b82f6'
    ctx.lineWidth = 1
    ctx.beginPath()
    
    for (let i = 0; i < width; i++) {
      const start = i * step
      let min = 1
      let max = -1
      
      for (let j = 0; j < step; j++) {
        const val = data[start + j] || 0
        if (val < min) min = val
        if (val > max) max = val
      }
      
      const y1 = centerY + min * centerY
      const y2 = centerY + max * centerY
      
      ctx.moveTo(i, y1)
      ctx.lineTo(i, y2)
    }
    
    ctx.stroke()
    
    // 绘制阈值线
    const thresholdY = centerY - threshold * centerY
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.5)'
    ctx.lineWidth = 1
    ctx.setLineDash([4, 4])
    ctx.beginPath()
    ctx.moveTo(0, thresholdY)
    ctx.lineTo(width, thresholdY)
    ctx.moveTo(0, height - thresholdY)
    ctx.lineTo(width, height - thresholdY)
    ctx.stroke()
    ctx.setLineDash([])
    
    // 绘制切分线
    ctx.strokeStyle = '#22c55e'
    ctx.lineWidth = 2
    
    for (const pos of slicePositions) {
      const x = (pos.start / buffer.duration) * width
      ctx.beginPath()
      ctx.moveTo(x, 0)
      ctx.lineTo(x, height)
      ctx.stroke()
    }
    
  }, [buffer, slicePositions, threshold])
  
  const handleConfirm = useCallback(() => {
    onConfirm(slicePositions)
  }, [onConfirm, slicePositions])
  
  return (
    <div className="fixed inset-0 bg-black/80 flex items-center justify-center z-50 p-8">
      <div className="bg-zinc-900 rounded-xl border border-zinc-700 p-6 max-w-4xl w-full">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-medium text-zinc-100">
            切片预览: {fileName}
          </h3>
          <button
            onClick={onCancel}
            className="p-1 text-zinc-500 hover:text-zinc-300"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
        
        {/* 波形显示 */}
        <div className="mb-4">
          <canvas
            ref={canvasRef}
            width={800}
            height={120}
            className="w-full rounded-lg border border-zinc-700"
          />
        </div>
        
        {/* 阈值滑块 */}
        <div className="flex items-center gap-4 mb-4">
          <label className="text-sm text-zinc-400 whitespace-nowrap">
            Gate Threshold
          </label>
          <input
            type="range"
            min={0.01}
            max={0.5}
            step={0.01}
            value={threshold}
            onChange={(e) => onThresholdChange(parseFloat(e.target.value))}
            className="flex-1 accent-green-500"
          />
          <span className="text-sm text-zinc-300 font-mono w-20">
            {(20 * Math.log10(threshold)).toFixed(1)} dB
          </span>
        </div>
        
        {/* 信息和按钮 */}
        <div className="flex items-center justify-between">
          <div className="text-sm text-zinc-400">
            检测到 <span className="text-green-400 font-bold">{slicePositions.length}</span> 个切片
            <span className="text-zinc-500 ml-2">
              (时长: {buffer.duration.toFixed(2)}s)
            </span>
          </div>
          
          <div className="flex gap-3">
            <button
              onClick={onCancel}
              className="px-4 py-2 text-sm text-zinc-400 hover:text-zinc-100 bg-zinc-800 rounded-lg transition-colors"
            >
              取消
            </button>
            <button
              onClick={handleConfirm}
              disabled={slicePositions.length === 0}
              className="px-4 py-2 text-sm bg-green-600 hover:bg-green-500 rounded-lg transition-colors flex items-center gap-2 disabled:opacity-50"
            >
              <Check className="w-4 h-4" />
              导入 {slicePositions.length} 个切片
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
