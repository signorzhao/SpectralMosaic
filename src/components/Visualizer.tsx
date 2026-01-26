/**
 * Visualizer 组件 (The Eye)
 * RGB 热力图 + Impact 黄线 + Sensitivity 滑块
 */

import { useRef, useEffect, useCallback } from 'react'
import { ReferenceAnalysis } from '../types'

interface VisualizerProps {
  analysis: ReferenceAnalysis | null
  impactSensitivity: number  // 0-1
  onSensitivityChange: (value: number) => void
  currentTime?: number
  width?: number
  height?: number
}

export function Visualizer({
  analysis,
  impactSensitivity,
  onSensitivityChange,
  currentTime = 0,
  width = 800,
  height = 150,
}: VisualizerProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  // 根据灵敏度计算显示的 Impact 位置
  const getVisibleImpacts = useCallback(() => {
    if (!analysis) return []
    
    // 灵敏度越高，显示越多的 impact
    // 这里简化处理：根据灵敏度过滤 impact
    const threshold = 1 - impactSensitivity
    return analysis.impactTimes.filter((_, idx) => {
      // 假设 impactIndices 按强度排序，取前 N%
      return idx / analysis.impactTimes.length <= impactSensitivity
    })
  }, [analysis, impactSensitivity])

  // 绘制热力图
  const drawHeatmap = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas) return

    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const bandHeight = height / 3

    // 清空画布
    ctx.fillStyle = '#09090b'
    ctx.fillRect(0, 0, width, height)

    if (!analysis) {
      // 占位符
      ctx.fillStyle = '#27272a'
      ctx.font = '14px system-ui'
      ctx.textAlign = 'center'
      ctx.fillText('上传参考音频后显示频谱', width / 2, height / 2)
      return
    }

    const frameCount = analysis.frameCount
    if (frameCount === 0) return

    const barWidth = width / frameCount

    // 归一化能量值
    const normalize = (arr: Float32Array) => {
      let max = 0.001
      for (let i = 0; i < arr.length; i++) {
        if (arr[i] > max) max = arr[i]
      }
      return { data: arr, max }
    }

    const lowData = normalize(analysis.lowEnergy)
    const midData = normalize(analysis.midEnergy)
    const highData = normalize(analysis.highEnergy)

    // 绘制每一帧 - 按 RGB 顺序 (R=Low底部, G=Mid中间, B=High顶部)
    for (let i = 0; i < frameCount; i++) {
      const x = i * barWidth

      // High (顶部，蓝色 B)
      const highAlpha = Math.min(highData.data[i] / highData.max, 1) * 0.9 + 0.1
      ctx.fillStyle = `rgba(59, 130, 246, ${highAlpha})`
      ctx.fillRect(x, 0, barWidth + 1, bandHeight)

      // Mid (中间，绿色 G)
      const midAlpha = Math.min(midData.data[i] / midData.max, 1) * 0.9 + 0.1
      ctx.fillStyle = `rgba(34, 197, 94, ${midAlpha})`
      ctx.fillRect(x, bandHeight, barWidth + 1, bandHeight)

      // Low (底部，红色 R)
      const lowAlpha = Math.min(lowData.data[i] / lowData.max, 1) * 0.9 + 0.1
      ctx.fillStyle = `rgba(239, 68, 68, ${lowAlpha})`
      ctx.fillRect(x, bandHeight * 2, barWidth + 1, bandHeight)
    }

    // 绘制 Impact 黄线
    const visibleImpacts = getVisibleImpacts()
    ctx.strokeStyle = '#facc15'  // 黄色
    ctx.lineWidth = 2
    ctx.setLineDash([4, 4])  // 虚线

    for (const impactTime of visibleImpacts) {
      const x = (impactTime / analysis.duration) * width
      ctx.beginPath()
      ctx.moveTo(x, 0)
      ctx.lineTo(x, height)
      ctx.stroke()
    }

    ctx.setLineDash([])  // 重置虚线

    // 绘制播放位置
    if (currentTime > 0 && analysis.duration > 0) {
      const playheadX = (currentTime / analysis.duration) * width
      ctx.strokeStyle = '#ffffff'
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.moveTo(playheadX, 0)
      ctx.lineTo(playheadX, height)
      ctx.stroke()
    }

    // 绘制频段标签
    ctx.fillStyle = 'rgba(255, 255, 255, 0.7)'
    ctx.font = 'bold 10px system-ui'
    ctx.textAlign = 'left'
    ctx.fillText('B (HIGH)', 4, 14)
    ctx.fillText('G (MID)', 4, bandHeight + 14)
    ctx.fillText('R (LOW)', 4, bandHeight * 2 + 14)

    // 绘制全局包络曲线 (白色半透明线)
    if (analysis.globalEnvelope && analysis.globalEnvelope.length > 0) {
      // 归一化包络
      let maxEnv = 0.001
      for (let i = 0; i < analysis.globalEnvelope.length; i++) {
        if (analysis.globalEnvelope[i] > maxEnv) maxEnv = analysis.globalEnvelope[i]
      }

      ctx.strokeStyle = 'rgba(255, 255, 255, 0.6)'
      ctx.lineWidth = 1.5
      ctx.beginPath()

      for (let i = 0; i < frameCount; i++) {
        const x = i * barWidth
        const envValue = analysis.globalEnvelope[i] / maxEnv
        const y = height - envValue * height * 0.9 - 5

        if (i === 0) {
          ctx.moveTo(x, y)
        } else {
          ctx.lineTo(x, y)
        }
      }

      ctx.stroke()
    }

  }, [analysis, getVisibleImpacts, currentTime, width, height])

  // 数据变化时重绘
  useEffect(() => {
    drawHeatmap()
  }, [drawHeatmap])

  const impactCount = getVisibleImpacts().length

  return (
    <div className="space-y-3">
      {/* 热力图 */}
      <div className="relative">
        <canvas
          ref={canvasRef}
          width={width}
          height={height}
          className="rounded-lg border border-zinc-800 w-full"
          style={{ height: 'auto' }}
        />
        
        {/* Impact 计数标签 */}
        {analysis && impactCount > 0 && (
          <div className="absolute top-2 right-2 px-2 py-1 bg-yellow-500/20 border border-yellow-500/50 rounded text-xs text-yellow-400">
            {impactCount} Impacts
          </div>
        )}
      </div>

      {/* Impact Sensitivity 滑块 */}
      <div className="flex items-center gap-4">
        <label className="text-xs text-zinc-400 whitespace-nowrap">
          Impact Sensitivity
        </label>
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={impactSensitivity}
          onChange={(e) => onSensitivityChange(parseFloat(e.target.value))}
          className="flex-1 accent-yellow-500"
        />
        <span className="text-xs text-zinc-300 font-mono w-10 text-right">
          {Math.round(impactSensitivity * 100)}%
        </span>
      </div>
    </div>
  )
}

/**
 * 波形组件
 */
interface WaveformProps {
  buffer: AudioBuffer | null
  currentTime?: number
  slicePositions?: Array<{ start: number; end: number }>  // 切片位置预览
  width?: number
  height?: number
}

export function Waveform({
  buffer,
  currentTime = 0,
  slicePositions,
  width = 800,
  height = 80,
}: WaveformProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return

    const ctx = canvas.getContext('2d')
    if (!ctx) return

    // 清空画布
    ctx.fillStyle = '#09090b'
    ctx.fillRect(0, 0, width, height)

    if (!buffer) {
      ctx.fillStyle = '#27272a'
      ctx.font = '12px system-ui'
      ctx.textAlign = 'center'
      ctx.fillText('拖拽音频文件到此处', width / 2, height / 2)
      return
    }

    // 获取声道数据
    const data = buffer.getChannelData(0)
    const step = Math.ceil(data.length / width)
    const centerY = height / 2

    // 绘制波形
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

    // 绘制切片位置 (绿色竖线)
    if (slicePositions && slicePositions.length > 0) {
      ctx.strokeStyle = '#22c55e'
      ctx.lineWidth = 1
      ctx.setLineDash([2, 2])

      for (const pos of slicePositions) {
        const x = (pos.start / buffer.duration) * width
        ctx.beginPath()
        ctx.moveTo(x, 0)
        ctx.lineTo(x, height)
        ctx.stroke()
      }

      ctx.setLineDash([])
    }

    // 绘制播放位置
    const duration = buffer.duration
    if (duration > 0 && currentTime > 0) {
      const playheadX = (currentTime / duration) * width
      ctx.strokeStyle = '#ef4444'
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.moveTo(playheadX, 0)
      ctx.lineTo(playheadX, height)
      ctx.stroke()
    }

  }, [buffer, currentTime, slicePositions, width, height])

  return (
    <canvas
      ref={canvasRef}
      width={width}
      height={height}
      className="rounded-lg border border-zinc-800 w-full"
      style={{ height: 'auto' }}
    />
  )
}
