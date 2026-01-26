import React, { useEffect, useRef, useState, useCallback } from 'react'
import { ReferenceAnalysis, AppParams } from '../types'
import { Pencil, RotateCcw, MousePointer } from 'lucide-react'

// Automation 数据结构
export interface AutomationData {
  low: Float32Array | null   // 用户绘制的低频修正曲线 (0-2, 1=无修改)
  mid: Float32Array | null   // 用户绘制的中频修正曲线
  high: Float32Array | null  // 用户绘制的高频修正曲线
}

interface ReferenceEditorProps {
  analysis: ReferenceAnalysis
  params: AppParams
  onChangeParam: (key: keyof AppParams, value: number) => void
  currentTime?: number
  // 新增：Automation 支持
  automation?: AutomationData
  onAutomationChange?: (automation: AutomationData) => void
}

type DrawMode = 'none' | 'low' | 'mid' | 'high'

export const ReferenceEditor: React.FC<ReferenceEditorProps> = ({
  analysis,
  params,
  onChangeParam,
  currentTime = 0,
  automation,
  onAutomationChange
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [hoverTime, setHoverTime] = useState<number | null>(null)
  const [hoverEnergy, setHoverEnergy] = useState<{ low: number; mid: number; high: number; flux: number } | null>(null)
  
  // 绘制模式
  const [drawMode, setDrawMode] = useState<DrawMode>('none')
  const [isDrawing, setIsDrawing] = useState(false)
  
  // 本地 Automation 状态（如果父组件没有提供）
  const [localAutomation, setLocalAutomation] = useState<AutomationData>({
    low: null,
    mid: null,
    high: null
  })
  
  const activeAutomation = automation || localAutomation
  const setActiveAutomation = onAutomationChange || setLocalAutomation

  // 计算 Spectral Flux 数组
  const fluxData = useCallback(() => {
    if (!analysis.frameCount) return new Float32Array(0)
    
    const flux = new Float32Array(analysis.frameCount)
    for (let i = 1; i < analysis.frameCount; i++) {
      const lowDiff = Math.abs((analysis.lowEnergy[i] || 0) - (analysis.lowEnergy[i - 1] || 0))
      const midDiff = Math.abs((analysis.midEnergy[i] || 0) - (analysis.midEnergy[i - 1] || 0))
      const highDiff = Math.abs((analysis.highEnergy[i] || 0) - (analysis.highEnergy[i - 1] || 0))
      flux[i] = lowDiff * 0.3 + midDiff * 0.4 + highDiff * 0.6
    }
    return flux
  }, [analysis])

  // 获取最大能量值
  const getMaxEnergy = useCallback((data: Float32Array) => {
    let max = 0
    for (let i = 0; i < data.length; i++) {
      if (data[i] > max) max = data[i]
    }
    return max || 1
  }, [])

  // 初始化 Automation 数组
  const initAutomation = useCallback((band: 'low' | 'mid' | 'high') => {
    if (!analysis.frameCount) return
    
    const arr = new Float32Array(analysis.frameCount)
    arr.fill(1.0) // 默认值为 1.0（无修改）
    
    setActiveAutomation({
      ...activeAutomation,
      [band]: arr
    })
  }, [analysis.frameCount, activeAutomation, setActiveAutomation])

  // 绘制到 Automation
  const drawToAutomation = useCallback((x: number, y: number) => {
    if (drawMode === 'none' || !canvasRef.current || !analysis.frameCount) return
    
    const rect = canvasRef.current.getBoundingClientRect()
    const canvasWidth = canvasRef.current.width
    const canvasHeight = canvasRef.current.height
    
    // 计算帧索引
    const relativeX = (x - rect.left) / rect.width
    const frameIndex = Math.floor(relativeX * analysis.frameCount)
    
    // 计算增益值 (y=0 -> 2.0, y=height -> 0.0)
    const relativeY = (y - rect.top) / rect.height
    const gainValue = Math.max(0, Math.min(2.0, 2.0 * (1 - relativeY)))
    
    // 确保 Automation 数组已初始化
    let autoData = activeAutomation[drawMode]
    if (!autoData) {
      autoData = new Float32Array(analysis.frameCount)
      autoData.fill(1.0)
    }
    
    // 用笔刷效果绘制（影响周围几个点）
    const brushRadius = Math.max(1, Math.floor(analysis.frameCount / canvasWidth * 5))
    for (let i = frameIndex - brushRadius; i <= frameIndex + brushRadius; i++) {
      if (i >= 0 && i < analysis.frameCount) {
        const distance = Math.abs(i - frameIndex)
        const weight = 1 - (distance / (brushRadius + 1))
        autoData[i] = autoData[i] * (1 - weight) + gainValue * weight
      }
    }
    
    setActiveAutomation({
      ...activeAutomation,
      [drawMode]: autoData
    })
  }, [drawMode, analysis.frameCount, activeAutomation, setActiveAutomation])

  // 重置 Automation
  const resetAutomation = useCallback((band?: 'low' | 'mid' | 'high') => {
    if (band) {
      setActiveAutomation({
        ...activeAutomation,
        [band]: null
      })
    } else {
      setActiveAutomation({
        low: null,
        mid: null,
        high: null
      })
    }
  }, [activeAutomation, setActiveAutomation])

  // 绘制分析曲线
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    
    const width = canvas.width
    const height = canvas.height
    
    // 清空背景
    ctx.fillStyle = '#18181b'
    ctx.fillRect(0, 0, width, height)
    
    if (!analysis.frameCount) return

    const maxLow = getMaxEnergy(analysis.lowEnergy)
    const maxMid = getMaxEnergy(analysis.midEnergy)
    const maxHigh = getMaxEnergy(analysis.highEnergy)
    const flux = fluxData()
    const maxFlux = getMaxEnergy(flux)

    const samplesPerPixel = analysis.frameCount / width
    
    // 绘制单条曲线（支持 Automation）
    const drawCurve = (
      data: Float32Array, 
      color: string, 
      gain: number, 
      maxVal: number, 
      alpha: number = 0.8,
      autoData?: Float32Array | null,
      isGhost: boolean = false
    ) => {
      ctx.beginPath()
      ctx.strokeStyle = color
      ctx.lineWidth = isGhost ? 1 : 1.5
      ctx.globalAlpha = isGhost ? 0.3 : alpha
      if (isGhost) ctx.setLineDash([3, 3])
      
      for (let x = 0; x < width; x++) {
        const index = Math.floor(x * samplesPerPixel)
        const normalizedValue = (data[index] || 0) / maxVal
        // 应用 Automation 和 Gain
        const autoMultiplier = autoData ? (autoData[index] || 1.0) : 1.0
        const value = Math.min(normalizedValue * gain * autoMultiplier, 1.5)
        const y = height - (value * height * 0.85)
        
        if (x === 0) ctx.moveTo(x, y)
        else ctx.lineTo(x, y)
      }
      ctx.stroke()
      ctx.setLineDash([])
      ctx.globalAlpha = 1
    }

    // 绘制网格
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)'
    ctx.lineWidth = 1
    for (let i = 1; i < 4; i++) {
      const y = (height / 4) * i
      ctx.beginPath()
      ctx.moveTo(0, y)
      ctx.lineTo(width, y)
      ctx.stroke()
    }

    // 绘制模式高亮
    if (drawMode !== 'none') {
      ctx.fillStyle = drawMode === 'low' ? 'rgba(239, 68, 68, 0.1)' 
                    : drawMode === 'mid' ? 'rgba(34, 197, 94, 0.1)'
                    : 'rgba(59, 130, 246, 0.1)'
      ctx.fillRect(0, 0, width, height)
    }

    ctx.globalCompositeOperation = 'screen'
    
    // 如果有 Automation，先画 Ghost（原始曲线）
    if (activeAutomation.low) {
      drawCurve(analysis.lowEnergy, '#ef4444', params.refLowGain, maxLow, 0.8, null, true)
    }
    if (activeAutomation.mid) {
      drawCurve(analysis.midEnergy, '#22c55e', params.refMidGain, maxMid, 0.8, null, true)
    }
    if (activeAutomation.high) {
      drawCurve(analysis.highEnergy, '#3b82f6', params.refHighGain, maxHigh, 0.8, null, true)
    }
    
    // 绘制最终曲线（应用 Automation）
    drawCurve(analysis.lowEnergy, '#ef4444', params.refLowGain, maxLow, 0.8, activeAutomation.low)
    drawCurve(analysis.midEnergy, '#22c55e', params.refMidGain, maxMid, 0.8, activeAutomation.mid)
    drawCurve(analysis.highEnergy, '#3b82f6', params.refHighGain, maxHigh, 0.8, activeAutomation.high)
    
    ctx.globalCompositeOperation = 'source-over'
    
    // Flux 曲线
    drawCurve(flux, '#facc15', 1.0, maxFlux, 0.5)

    // 瞬态标记
    analysis.impactTimes.forEach(time => {
      const frameIndex = Math.floor((time / analysis.duration) * analysis.frameCount)
      const clampedIndex = Math.max(0, Math.min(frameIndex, analysis.frameCount - 1))
      
      const low = (analysis.lowEnergy[clampedIndex] || 0) / maxLow
      const mid = (analysis.midEnergy[clampedIndex] || 0) / maxMid
      const high = (analysis.highEnergy[clampedIndex] || 0) / maxHigh
      const totalEnergy = (low + mid + high) / 3

      const x = (time / analysis.duration) * width
      
      if (totalEnergy > params.transientThreshold) {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.6)'
        ctx.lineWidth = 1
        ctx.beginPath()
        ctx.moveTo(x, 0)
        ctx.lineTo(x, height)
        ctx.stroke()
        
        ctx.fillStyle = 'rgba(255, 255, 255, 0.8)'
        ctx.beginPath()
        ctx.moveTo(x - 4, 0)
        ctx.lineTo(x + 4, 0)
        ctx.lineTo(x, 8)
        ctx.fill()
      } else {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.15)'
        ctx.lineWidth = 1
        ctx.setLineDash([2, 4])
        ctx.beginPath()
        ctx.moveTo(x, 0)
        ctx.lineTo(x, height)
        ctx.stroke()
        ctx.setLineDash([])
      }
    })

    // 播放位置
    if (currentTime > 0 && currentTime < analysis.duration) {
      const x = (currentTime / analysis.duration) * width
      ctx.strokeStyle = '#fff'
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.moveTo(x, 0)
      ctx.lineTo(x, height)
      ctx.stroke()
    }

    // Hover 线
    if (hoverTime !== null) {
      const x = (hoverTime / analysis.duration) * width
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.5)'
      ctx.lineWidth = 1
      ctx.setLineDash([4, 4])
      ctx.beginPath()
      ctx.moveTo(x, 0)
      ctx.lineTo(x, height)
      ctx.stroke()
      ctx.setLineDash([])
    }

  }, [analysis, params, hoverTime, currentTime, fluxData, getMaxEnergy, drawMode, activeAutomation])

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!canvasRef.current || !analysis.frameCount) return
    
    const rect = canvasRef.current.getBoundingClientRect()
    const x = e.clientX - rect.left
    const time = (x / rect.width) * analysis.duration
    setHoverTime(time)
    
    // 如果正在绘制
    if (isDrawing) {
      drawToAutomation(e.clientX, e.clientY)
    }
    
    // 计算悬停位置的能量值
    const frameIndex = Math.floor((time / analysis.duration) * analysis.frameCount)
    const clampedIndex = Math.max(0, Math.min(frameIndex, analysis.frameCount - 1))
    
    const maxLow = getMaxEnergy(analysis.lowEnergy)
    const maxMid = getMaxEnergy(analysis.midEnergy)
    const maxHigh = getMaxEnergy(analysis.highEnergy)
    const flux = fluxData()
    const maxFlux = getMaxEnergy(flux)
    
    // 应用 Automation
    const lowAuto = activeAutomation.low ? (activeAutomation.low[clampedIndex] || 1) : 1
    const midAuto = activeAutomation.mid ? (activeAutomation.mid[clampedIndex] || 1) : 1
    const highAuto = activeAutomation.high ? (activeAutomation.high[clampedIndex] || 1) : 1
    
    setHoverEnergy({
      low: ((analysis.lowEnergy[clampedIndex] || 0) / maxLow) * params.refLowGain * lowAuto,
      mid: ((analysis.midEnergy[clampedIndex] || 0) / maxMid) * params.refMidGain * midAuto,
      high: ((analysis.highEnergy[clampedIndex] || 0) / maxHigh) * params.refHighGain * highAuto,
      flux: (flux[clampedIndex] || 0) / maxFlux
    })
  }

  const handleMouseDown = (e: React.MouseEvent) => {
    if (drawMode !== 'none') {
      setIsDrawing(true)
      drawToAutomation(e.clientX, e.clientY)
    }
  }

  const handleMouseUp = () => {
    setIsDrawing(false)
  }

  const handleMouseLeave = () => {
    setHoverTime(null)
    setHoverEnergy(null)
    setIsDrawing(false)
  }

  // 检查是否有任何 Automation
  const hasAutomation = activeAutomation.low || activeAutomation.mid || activeAutomation.high

  return (
    <div className="bg-zinc-800 p-4 rounded-lg border border-zinc-700">
      <div className="flex justify-between items-center mb-3">
        <h3 className="text-white font-bold text-sm flex items-center gap-2">
          <span>📊</span>
          Reference Analysis Inspector
        </h3>
        <div className="flex gap-3 text-xs items-center">
          <span className="text-red-400">● Low</span>
          <span className="text-green-400">● Mid</span>
          <span className="text-blue-400">● High</span>
          <span className="text-yellow-400">● Flux</span>
          <span className="text-white/30">|</span>
          <span className="text-white/50">▼ Transient</span>
        </div>
      </div>

      {/* 绘制模式工具栏 */}
      <div className="flex items-center gap-2 mb-2">
        <span className="text-xs text-zinc-400">绘制模式:</span>
        <button
          onClick={() => setDrawMode('none')}
          className={`px-2 py-1 text-xs rounded flex items-center gap-1 ${
            drawMode === 'none' ? 'bg-zinc-600 text-white' : 'bg-zinc-700 text-zinc-400 hover:text-white'
          }`}
        >
          <MousePointer className="w-3 h-3" />
          查看
        </button>
        <button
          onClick={() => { setDrawMode('low'); if (!activeAutomation.low) initAutomation('low') }}
          className={`px-2 py-1 text-xs rounded flex items-center gap-1 ${
            drawMode === 'low' ? 'bg-red-600 text-white' : 'bg-zinc-700 text-red-400 hover:bg-red-600/20'
          }`}
        >
          <Pencil className="w-3 h-3" />
          Low
        </button>
        <button
          onClick={() => { setDrawMode('mid'); if (!activeAutomation.mid) initAutomation('mid') }}
          className={`px-2 py-1 text-xs rounded flex items-center gap-1 ${
            drawMode === 'mid' ? 'bg-green-600 text-white' : 'bg-zinc-700 text-green-400 hover:bg-green-600/20'
          }`}
        >
          <Pencil className="w-3 h-3" />
          Mid
        </button>
        <button
          onClick={() => { setDrawMode('high'); if (!activeAutomation.high) initAutomation('high') }}
          className={`px-2 py-1 text-xs rounded flex items-center gap-1 ${
            drawMode === 'high' ? 'bg-blue-600 text-white' : 'bg-zinc-700 text-blue-400 hover:bg-blue-600/20'
          }`}
        >
          <Pencil className="w-3 h-3" />
          High
        </button>
        {hasAutomation && (
          <button
            onClick={() => resetAutomation()}
            className="px-2 py-1 text-xs rounded bg-zinc-700 text-zinc-400 hover:text-white flex items-center gap-1 ml-auto"
          >
            <RotateCcw className="w-3 h-3" />
            重置全部
          </button>
        )}
      </div>

      {/* Canvas 区域 */}
      <div 
        className={`relative h-40 bg-zinc-900 rounded overflow-hidden mb-4 ${
          drawMode !== 'none' ? 'cursor-crosshair' : 'cursor-default'
        }`}
      >
        <canvas
          ref={canvasRef}
          width={800}
          height={160}
          className="w-full h-full"
          onMouseMove={handleMouseMove}
          onMouseDown={handleMouseDown}
          onMouseUp={handleMouseUp}
          onMouseLeave={handleMouseLeave}
        />
        
        {/* Hover 信息 */}
        {hoverTime !== null && hoverEnergy && (
          <div className="absolute top-2 left-2 bg-black/70 text-xs text-white px-2 py-1 rounded pointer-events-none">
            <div className="font-mono">
              {hoverTime.toFixed(2)}s | 
              <span className="text-red-400"> L:{(hoverEnergy.low * 100).toFixed(0)}%</span>
              <span className="text-green-400"> M:{(hoverEnergy.mid * 100).toFixed(0)}%</span>
              <span className="text-blue-400"> H:{(hoverEnergy.high * 100).toFixed(0)}%</span>
              <span className="text-yellow-400"> Δ:{(hoverEnergy.flux * 100).toFixed(0)}%</span>
            </div>
          </div>
        )}
        
        {/* 绘制模式提示 */}
        {drawMode !== 'none' && (
          <div className="absolute bottom-2 right-2 bg-black/70 text-xs text-white px-2 py-1 rounded pointer-events-none">
            按住鼠标拖动绘制 {drawMode.toUpperCase()} 包络
          </div>
        )}
      </div>

      {/* 控制器 */}
      <div className="grid grid-cols-4 gap-4">
        <div className="space-y-1">
          <label className="text-xs text-red-400 flex justify-between">
            Low Gain 
            <span className="text-white/60">{params.refLowGain.toFixed(1)}x</span>
          </label>
          <input
            type="range"
            min="0" max="3" step="0.1"
            value={params.refLowGain}
            onChange={e => onChangeParam('refLowGain', parseFloat(e.target.value))}
            className="w-full h-1 bg-zinc-700 rounded-lg appearance-none cursor-pointer accent-red-500"
          />
        </div>

        <div className="space-y-1">
          <label className="text-xs text-green-400 flex justify-between">
            Mid Gain 
            <span className="text-white/60">{params.refMidGain.toFixed(1)}x</span>
          </label>
          <input
            type="range"
            min="0" max="3" step="0.1"
            value={params.refMidGain}
            onChange={e => onChangeParam('refMidGain', parseFloat(e.target.value))}
            className="w-full h-1 bg-zinc-700 rounded-lg appearance-none cursor-pointer accent-green-500"
          />
        </div>

        <div className="space-y-1">
          <label className="text-xs text-blue-400 flex justify-between">
            High Gain 
            <span className="text-white/60">{params.refHighGain.toFixed(1)}x</span>
          </label>
          <input
            type="range"
            min="0" max="3" step="0.1"
            value={params.refHighGain}
            onChange={e => onChangeParam('refHighGain', parseFloat(e.target.value))}
            className="w-full h-1 bg-zinc-700 rounded-lg appearance-none cursor-pointer accent-blue-500"
          />
        </div>

        <div className="space-y-1">
          <label className="text-xs text-yellow-400 flex justify-between">
            Transient Gate 
            <span className="text-white/60">{(params.transientThreshold * 100).toFixed(0)}%</span>
          </label>
          <input
            type="range"
            min="0" max="0.5" step="0.01"
            value={params.transientThreshold}
            onChange={e => onChangeParam('transientThreshold', parseFloat(e.target.value))}
            className="w-full h-1 bg-zinc-700 rounded-lg appearance-none cursor-pointer accent-yellow-500"
          />
        </div>
      </div>

      {/* 说明 */}
      <div className="mt-3 text-xs text-zinc-500">
        {drawMode === 'none' 
          ? '调节 Gain 控制频段强度，或选择绘制模式直接画包络曲线。虚线=原始，实线=修改后。'
          : `正在绘制 ${drawMode.toUpperCase()} 频段包络。向上画=增强，向下画=减弱。`
        }
      </div>
    </div>
  )
}
