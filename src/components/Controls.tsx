/**
 * 控制组件
 */

import { Play, Pause, Square } from 'lucide-react'
import { useI18nStore } from '../store/i18nStore'

// ============ 参数滑块 ============

interface SliderProps {
  label: string
  description?: string
  value: number
  min: number
  max: number
  step?: number
  unit?: string
  onChange: (value: number) => void
}

function Slider({ label, description, value, min, max, step = 0.01, unit = '', onChange }: SliderProps) {
  return (
    <div className="space-y-2">
      <div className="flex justify-between text-sm">
        <span className="text-zinc-400">{label}</span>
        <span className="text-zinc-100 font-mono">
          {value.toFixed(2)}{unit}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="w-full accent-blue-500"
      />
      {description && (
        <p className="text-xs text-zinc-500">{description}</p>
      )}
    </div>
  )
}

// ============ 参数面板 ============

interface ParameterPanelProps {
  params: {
    threshold: number
    density: number
    blend: number
    strictness: number
    masterMix: number
  }
  onParamChange: (key: string, value: number) => void
}

export function ParameterPanel({ params, onParamChange }: ParameterPanelProps) {
  const { t } = useI18nStore()
  
  return (
    <div className="p-4 bg-zinc-900 rounded-lg border border-zinc-800 space-y-5">
      <Slider
        label={t('paramThreshold')}
        description={t('paramThresholdDesc')}
        value={params.threshold}
        min={0}
        max={1}
        onChange={(v) => onParamChange('threshold', v)}
      />

      <Slider
        label={t('paramDensity')}
        description={t('paramDensityDesc')}
        value={params.density}
        min={1}
        max={4}
        step={1}
        onChange={(v) => onParamChange('density', v)}
      />

      <Slider
        label={t('paramBlend')}
        description={t('paramBlendDesc')}
        value={params.blend}
        min={0}
        max={1}
        onChange={(v) => onParamChange('blend', v)}
      />

      <Slider
        label={t('paramStrictness')}
        description={t('paramStrictnessDesc')}
        value={params.strictness}
        min={0}
        max={1}
        onChange={(v) => onParamChange('strictness', v)}
      />

      <div className="pt-4 border-t border-zinc-800">
        <Slider
          label={t('paramMasterMix')}
          description={t('paramMasterMixDesc')}
          value={params.masterMix}
          min={0}
          max={1}
          onChange={(v) => onParamChange('masterMix', v)}
        />
      </div>
    </div>
  )
}

// ============ 播放控制 ============

interface TransportControlsProps {
  isPlaying: boolean
  onPlay: () => void
  onPause: () => void
  onStop: () => void
  disabled?: boolean
}

export function TransportControls({ isPlaying, onPlay, onPause, onStop, disabled }: TransportControlsProps) {
  const { t } = useI18nStore()
  
  return (
    <div className="flex items-center gap-2">
      {isPlaying ? (
        <button
          onClick={onPause}
          disabled={disabled}
          className="p-2 bg-zinc-800 hover:bg-zinc-700 rounded-lg transition-colors disabled:opacity-50"
          title={t('pause')}
        >
          <Pause className="w-5 h-5" />
        </button>
      ) : (
        <button
          onClick={onPlay}
          disabled={disabled}
          className="p-2 bg-zinc-800 hover:bg-zinc-700 rounded-lg transition-colors disabled:opacity-50"
          title={t('play')}
        >
          <Play className="w-5 h-5" />
        </button>
      )}
      <button
        onClick={onStop}
        disabled={disabled}
        className="p-2 bg-zinc-800 hover:bg-zinc-700 rounded-lg transition-colors disabled:opacity-50"
        title={t('stop')}
      >
        <Square className="w-5 h-5" />
      </button>
    </div>
  )
}

// ============ 时间显示 ============

interface TimeDisplayProps {
  currentTime: number
  duration: number
}

export function TimeDisplay({ currentTime, duration }: TimeDisplayProps) {
  const formatTime = (seconds: number) => {
    const mins = Math.floor(seconds / 60)
    const secs = Math.floor(seconds % 60)
    return `${mins}:${secs.toString().padStart(2, '0')}`
  }

  return (
    <div className="text-sm font-mono text-zinc-400">
      <span className="text-zinc-100">{formatTime(currentTime)}</span>
      <span className="mx-1">/</span>
      <span>{formatTime(duration)}</span>
    </div>
  )
}
