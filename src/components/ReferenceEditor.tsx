import React, { useEffect, useRef, useState, useCallback } from 'react'
import {
  ReferenceAnalysis,
  AppParams,
  ReferenceEvent,
  ReferenceEventKind,
  SegmentationThresholds,
  DEFAULT_SEGMENTATION,
} from '../types'
import { measureEventSpan } from '../audio/referenceAnalysis'
import { Pencil, RotateCcw, MousePointer, Scissors } from 'lucide-react'

const EVENT_COLOR: Record<ReferenceEventKind, string> = {
  impact: '#fb923c',
  tonalTexture: '#c4b5fd',
  noiseTexture: '#94a3b8',
}

const EVENT_LABEL: Record<ReferenceEventKind, string> = {
  impact: '冲击',
  tonalTexture: '调性纹理',
  noiseTexture: '噪声纹理',
}

const MIN_EVENT_SECS = 0.03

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
  segmentation: SegmentationThresholds
  onSegmentationChange: (next: SegmentationThresholds) => void
  onEventsChange: (events: ReferenceEvent[]) => void
}

type DrawMode = 'none' | 'low' | 'mid' | 'high'

export const ReferenceEditor: React.FC<ReferenceEditorProps> = ({
  analysis,
  params,
  onChangeParam,
  currentTime = 0,
  automation,
  onAutomationChange,
  segmentation,
  onSegmentationChange,
  onEventsChange,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const stnCanvasRef = useRef<HTMLCanvasElement>(null)
  const laneRef = useRef<HTMLDivElement>(null)
  const [hoverTime, setHoverTime] = useState<number | null>(null)
  const [hoverEnergy, setHoverEnergy] = useState<{ low: number; mid: number; high: number; flux: number } | null>(null)
  const [hoverMix, setHoverMix] = useState<{ transient: number; tonal: number; noise: number } | null>(null)
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null)
  const dragRef = useRef<{ id: string; edge: 'start' | 'end' } | null>(null)
  const suppressClickRef = useRef(false)
  const editSerial = useRef(1)
  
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

  const inspectAt = (clientX: number, element: HTMLElement) => {
    if (!analysis.frameCount || !analysis.duration) return
    const rect = element.getBoundingClientRect()
    const x = clientX - rect.left
    const time = (x / rect.width) * analysis.duration
    setHoverTime(time)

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
    const transient = analysis.transientEnergy?.[clampedIndex] || 0
    const tonal = analysis.tonalEnergy?.[clampedIndex] || 0
    const noise = analysis.noiseEnergy?.[clampedIndex] || 0
    const mix = transient + tonal + noise || 1
    setHoverMix({ transient: transient / mix, tonal: tonal / mix, noise: noise / mix })
  }

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!canvasRef.current || !analysis.frameCount) return
    inspectAt(e.clientX, canvasRef.current)
    if (isDrawing) drawToAutomation(e.clientX, e.clientY)
  }

  const handleStnMouseMove = (e: React.MouseEvent) => {
    if (!stnCanvasRef.current) return
    inspectAt(e.clientX, stnCanvasRef.current)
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
    setHoverMix(null)
    setIsDrawing(false)
  }

  const timeFromClientX = (clientX: number, element: HTMLElement) => {
    const rect = element.getBoundingClientRect()
    const ratio = rect.width > 0 ? (clientX - rect.left) / rect.width : 0
    return Math.max(0, Math.min(analysis.duration, ratio * analysis.duration))
  }

  const commitEvents = useCallback((events: ReferenceEvent[]) => {
    onEventsChange(events)
  }, [onEventsChange])

  const updateEventBounds = useCallback((id: string, edge: 'start' | 'end', time: number) => {
    const events = analysis.events.map(event => ({ ...event }))
    const index = events.findIndex(event => event.id === id)
    if (index < 0) return
    const event = events[index]
    const prev = index > 0 ? events[index - 1] : null
    const next = index < events.length - 1 ? events[index + 1] : null
    // 相邻事件共用边界，拖一端时另一段跟着动，避免中间空出一段没人管。
    if (edge === 'start') {
      const minStart = prev ? prev.start + MIN_EVENT_SECS : 0
      event.start = Math.max(minStart, Math.min(time, event.end - MIN_EVENT_SECS))
      if (prev) prev.end = event.start
    } else {
      const maxEnd = next ? next.end - MIN_EVENT_SECS : analysis.duration
      event.end = Math.min(maxEnd, Math.max(time, event.start + MIN_EVENT_SECS))
      if (next) next.start = event.end
    }
    const changedIds = new Set<string>([event.id])
    if (edge === 'start' && prev) changedIds.add(prev.id)
    if (edge === 'end' && next) changedIds.add(next.id)
    let moved = false
    for (let i = 0; i < events.length; i++) {
      const before = analysis.events[i]
      if (Math.abs(events[i].start - before.start) > 0.0005 || Math.abs(events[i].end - before.end) > 0.0005) {
        moved = true
        break
      }
    }
    if (!moved) return
    suppressClickRef.current = true
    commitEvents(events.map(item => (
      changedIds.has(item.id)
        ? measureEventSpan(analysis, item.start, item.end, item.kind, item.id)
        : item
    )))
  }, [analysis, commitEvents])

  const handleEdgePointerDown = (event: React.PointerEvent, id: string, edge: 'start' | 'end') => {
    event.stopPropagation()
    event.preventDefault()
    dragRef.current = { id, edge }
    setSelectedEventId(id)
    laneRef.current?.setPointerCapture(event.pointerId)
  }

  const handleLanePointerMove = (event: React.PointerEvent) => {
    if (!dragRef.current || !laneRef.current) return
    const time = timeFromClientX(event.clientX, laneRef.current)
    updateEventBounds(dragRef.current.id, dragRef.current.edge, time)
  }

  const handleLanePointerUp = () => {
    dragRef.current = null
  }

  const setEventKind = (id: string, kind: ReferenceEventKind) => {
    commitEvents(analysis.events.map(event => event.id === id ? { ...event, kind } : event))
  }

  const splitSelectedAtPlayhead = () => {
    if (!selectedEventId) return
    const event = analysis.events.find(item => item.id === selectedEventId)
    if (!event) return
    if (currentTime <= event.start + MIN_EVENT_SECS || currentTime >= event.end - MIN_EVENT_SECS) return
    const left = measureEventSpan(analysis, event.start, currentTime, event.kind, `${event.id}-a${editSerial.current}`)
    const right = measureEventSpan(analysis, currentTime, event.end, event.kind, `${event.id}-b${editSerial.current}`)
    editSerial.current += 1
    commitEvents(analysis.events.flatMap(item => item.id === event.id ? [left, right] : [item]))
    setSelectedEventId(left.id)
  }

  useEffect(() => {
    if (selectedEventId && !analysis.events.some(event => event.id === selectedEventId)) {
      setSelectedEventId(null)
    }
  }, [analysis.events, selectedEventId])

  // STN 轨迹：各条按自身峰值归一化，底下铺一层事件色块
  useEffect(() => {
    const canvas = stnCanvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const width = canvas.width
    const height = canvas.height
    ctx.fillStyle = '#18181b'
    ctx.fillRect(0, 0, width, height)
    if (!analysis.frameCount || !analysis.duration) return

    const samplesPerPixel = analysis.frameCount / width
    for (const event of analysis.events) {
      const x = (event.start / analysis.duration) * width
      const w = Math.max(1, ((event.end - event.start) / analysis.duration) * width)
      ctx.fillStyle = `${EVENT_COLOR[event.kind]}22`
      ctx.fillRect(x, 0, w, height)
    }

    const drawTrace = (data: Float32Array | undefined, color: string) => {
      if (!data || data.length === 0) return
      const maxVal = getMaxEnergy(data)
      ctx.beginPath()
      ctx.strokeStyle = color
      ctx.lineWidth = 1.5
      for (let x = 0; x < width; x++) {
        const index = Math.floor(x * samplesPerPixel)
        const y = height - ((data[index] || 0) / maxVal) * height * 0.85
        if (x === 0) ctx.moveTo(x, y)
        else ctx.lineTo(x, y)
      }
      ctx.stroke()
    }

    drawTrace(analysis.transientEnergy, EVENT_COLOR.impact)
    drawTrace(analysis.tonalEnergy, EVENT_COLOR.tonalTexture)
    drawTrace(analysis.noiseEnergy, EVENT_COLOR.noiseTexture)

    const marker = hoverTime ?? (currentTime > 0 ? currentTime : null)
    if (marker !== null && marker < analysis.duration) {
      const x = (marker / analysis.duration) * width
      ctx.strokeStyle = hoverTime !== null ? 'rgba(255,255,255,0.45)' : '#fff'
      ctx.lineWidth = hoverTime !== null ? 1 : 2
      ctx.beginPath()
      ctx.moveTo(x, 0)
      ctx.lineTo(x, height)
      ctx.stroke()
    }
  }, [analysis, hoverTime, currentTime, getMaxEnergy])

  // 检查是否有任何 Automation
  const hasAutomation = activeAutomation.low || activeAutomation.mid || activeAutomation.high
  const selectedEvent = analysis.events.find(event => event.id === selectedEventId) ?? null
  const canSplit = !!selectedEvent
    && currentTime > selectedEvent.start + MIN_EVENT_SECS
    && currentTime < selectedEvent.end - MIN_EVENT_SECS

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
              {hoverMix && (
                <>
                  <span className="text-orange-300"> 瞬:{(hoverMix.transient * 100).toFixed(0)}%</span>
                  <span className="text-violet-300"> 调:{(hoverMix.tonal * 100).toFixed(0)}%</span>
                  <span className="text-slate-300"> 噪:{(hoverMix.noise * 100).toFixed(0)}%</span>
                </>
              )}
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

      {/* STN 轨迹 + 可编辑事件草稿 */}
      <div className="mb-4">
        <div className="flex justify-between items-center mb-2">
          <h4 className="text-xs font-medium text-zinc-300">STN 轨迹 · 事件草稿</h4>
          <div className="flex gap-3 text-xs">
            <span className="text-orange-300">● 瞬态</span>
            <span className="text-violet-300">● 调性</span>
            <span className="text-slate-300">● 噪声</span>
            {hoverTime !== null && hoverMix && (
              <span className="font-mono text-zinc-400">
                {hoverTime.toFixed(2)}s
                <span className="text-orange-300"> 瞬{(hoverMix.transient * 100).toFixed(0)}</span>
                <span className="text-violet-300"> 调{(hoverMix.tonal * 100).toFixed(0)}</span>
                <span className="text-slate-300"> 噪{(hoverMix.noise * 100).toFixed(0)}</span>
              </span>
            )}
          </div>
        </div>
        <div className="relative h-24 bg-zinc-900 rounded overflow-hidden mb-2">
          <canvas
            ref={stnCanvasRef}
            width={800}
            height={96}
            className="w-full h-full"
            onMouseMove={handleStnMouseMove}
            onMouseLeave={handleMouseLeave}
          />
        </div>

        <div
          ref={laneRef}
          className="relative h-9 bg-zinc-900 rounded overflow-hidden select-none"
          style={{ touchAction: 'none' }}
          onPointerMove={handleLanePointerMove}
          onPointerUp={handleLanePointerUp}
          onPointerCancel={handleLanePointerUp}
        >
          {analysis.duration > 0 && analysis.events.map(event => {
            const left = (event.start / analysis.duration) * 100
            const width = Math.max(0.6, ((event.end - event.start) / analysis.duration) * 100)
            const selected = event.id === selectedEventId
            return (
              <div
                key={event.id}
                className={`absolute top-1 bottom-1 rounded text-[10px] text-zinc-950 flex items-center justify-center overflow-hidden ${
                  selected ? 'ring-2 ring-white' : ''
                }`}
                style={{
                  left: `${left}%`,
                  width: `${width}%`,
                  minWidth: '8px',
                  background: EVENT_COLOR[event.kind],
                }}
                title={`${EVENT_LABEL[event.kind]} ${event.start.toFixed(2)}–${event.end.toFixed(2)}s  flux ${(event.flux * 100).toFixed(0)}%`}
                onClick={() => {
                  if (suppressClickRef.current) {
                    suppressClickRef.current = false
                    return
                  }
                  setSelectedEventId(event.id)
                }}
              >
                <span
                  className="absolute left-0 top-0 bottom-0 w-1.5 cursor-ew-resize"
                  onPointerDown={pointer => handleEdgePointerDown(pointer, event.id, 'start')}
                />
                {width >= 8 && (
                  <span className="px-2 truncate pointer-events-none">{EVENT_LABEL[event.kind]}</span>
                )}
                <span
                  className="absolute right-0 top-0 bottom-0 w-1.5 cursor-ew-resize"
                  onPointerDown={pointer => handleEdgePointerDown(pointer, event.id, 'end')}
                />
              </div>
            )
          })}
          {currentTime > 0 && currentTime < analysis.duration && (
            <div
              className="absolute top-0 bottom-0 w-px bg-white pointer-events-none"
              style={{ left: `${(currentTime / analysis.duration) * 100}%` }}
            />
          )}
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-zinc-400">
          <label className="flex shrink-0 items-center gap-2 whitespace-nowrap">
            能量门限
            <input
              type="range"
              min="0.01"
              max="0.25"
              step="0.005"
              value={segmentation.energyGate}
              onChange={event => onSegmentationChange({
                ...segmentation,
                energyGate: parseFloat(event.target.value),
              })}
              className="w-24 h-1 bg-zinc-700 rounded-lg appearance-none cursor-pointer accent-zinc-200"
            />
            <span className="text-zinc-300 w-8">{Math.round(segmentation.energyGate * 100)}%</span>
          </label>
          <label className="flex shrink-0 items-center gap-2 whitespace-nowrap">
            冲击占比
            <input
              type="range"
              min="0.2"
              max="0.8"
              step="0.01"
              value={segmentation.impactShare}
              onChange={event => onSegmentationChange({
                ...segmentation,
                impactShare: parseFloat(event.target.value),
              })}
              className="w-24 h-1 bg-zinc-700 rounded-lg appearance-none cursor-pointer accent-orange-400"
            />
            <span className="text-zinc-300 w-8">{Math.round(segmentation.impactShare * 100)}%</span>
          </label>
          <button
            onClick={() => onSegmentationChange(DEFAULT_SEGMENTATION)}
            className="shrink-0 whitespace-nowrap px-2 py-1 rounded bg-zinc-700 text-zinc-300 hover:text-white flex items-center gap-1"
          >
            <RotateCcw className="w-3 h-3" />
            重置分段
          </button>
          {selectedEvent && (
              <div className="flex flex-wrap items-center gap-1">
              {(Object.keys(EVENT_LABEL) as ReferenceEventKind[]).map(kind => (
                <button
                  key={kind}
                  onClick={() => setEventKind(selectedEvent.id, kind)}
                  className={`shrink-0 whitespace-nowrap px-2 py-1 rounded ${
                    selectedEvent.kind === kind ? 'text-zinc-950' : 'bg-zinc-800 text-zinc-300'
                  }`}
                  style={selectedEvent.kind === kind ? { background: EVENT_COLOR[kind] } : undefined}
                >
                  {EVENT_LABEL[kind]}
                </button>
              ))}
              <button
                onClick={splitSelectedAtPlayhead}
                disabled={!canSplit}
                className="shrink-0 whitespace-nowrap px-2 py-1 rounded bg-zinc-800 text-zinc-300 disabled:opacity-40 flex items-center gap-1"
              >
                <Scissors className="w-3 h-3" />
                在播放头切开
              </button>
              <span className="shrink-0 whitespace-nowrap text-zinc-500">
                {selectedEvent.start.toFixed(2)}–{selectedEvent.end.toFixed(2)}s
                {' '}flux {(selectedEvent.flux * 100).toFixed(0)}%
                {selectedEvent.pitch ? ` · ${selectedEvent.pitch.toFixed(0)} Hz` : ''}
              </span>
            </div>
          )}
        </div>
        <p className="mt-2 text-xs text-zinc-500">
          点选事件改类型。拖两端会带动相邻事件，中间不留空档。改阈值会按轨迹重算草稿，手改会被覆盖。长于约 180ms 的连续瞬态记成噪声纹理，而不是一次击发。
        </p>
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
