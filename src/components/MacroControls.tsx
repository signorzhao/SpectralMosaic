/**
 * Macro Controls 组件 (The Hand)
 * PHYSICS / COLOR / DYNAMICS 三组控制
 */

import { AppParams } from '../types'

interface MacroControlsProps {
  params: AppParams
  onParamChange: <K extends keyof AppParams>(key: K, value: AppParams[K]) => void
}

// ============ 旋钮组件 ============
interface KnobProps {
  label: string
  value: number
  min: number
  max: number
  unit?: string
  onChange: (value: number) => void
}

function Knob({ label, value, min, max, unit = '', onChange }: KnobProps) {
  const percentage = ((value - min) / (max - min)) * 100
  const rotation = -135 + (percentage / 100) * 270 // -135° to 135°

  return (
    <div className="flex flex-col items-center">
      <p className="text-[10px] text-zinc-400 mb-2 uppercase tracking-wider">{label}</p>
      
      {/* 旋钮视觉 + 交互 */}
      <div 
        className="relative w-14 h-14 rounded-full bg-zinc-800 border-2 border-zinc-700 cursor-pointer"
        style={{
          background: `conic-gradient(from -135deg, #3b82f6 0deg, #3b82f6 ${percentage * 2.7}deg, #27272a ${percentage * 2.7}deg, #27272a 270deg)`,
        }}
      >
        <div className="absolute inset-1 rounded-full bg-zinc-900 flex items-center justify-center pointer-events-none">
          <div 
            className="w-1 h-5 bg-zinc-400 rounded-full origin-bottom"
            style={{ transform: `rotate(${rotation}deg) translateY(-4px)` }}
          />
        </div>
        
        {/* 隐藏的滑块覆盖在旋钮上 */}
        <input
          type="range"
          min={min}
          max={max}
          step={(max - min) / 100}
          value={value}
          onChange={(e) => onChange(parseFloat(e.target.value))}
          className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
        />
      </div>

      <p className="text-xs text-zinc-300 font-mono mt-1">
        {value.toFixed(0)}{unit}
      </p>
    </div>
  )
}

// ============ 推子组件 ============
interface FaderProps {
  label: string
  value: number
  min: number
  max: number
  leftLabel?: string
  rightLabel?: string
  onChange: (value: number) => void
}

function Fader({ label, value, min, max, leftLabel, rightLabel, onChange }: FaderProps) {
  return (
    <div className="space-y-2">
      <p className="text-[10px] text-zinc-400 uppercase tracking-wider text-center">{label}</p>
      
      <div className="flex items-center gap-2">
        {leftLabel && (
          <span className="text-[9px] text-zinc-500 w-12 text-right">{leftLabel}</span>
        )}
        
        <div className="flex-1 relative">
          <input
            type="range"
            min={min}
            max={max}
            step={(max - min) / 100}
            value={value}
            onChange={(e) => onChange(parseFloat(e.target.value))}
            className="w-full accent-blue-500"
          />
        </div>
        
        {rightLabel && (
          <span className="text-[9px] text-zinc-500 w-12">{rightLabel}</span>
        )}
      </div>
    </div>
  )
}

// ============ 滑块组件 ============
interface SliderProps {
  label: string
  value: number
  min: number
  max: number
  unit?: string
  onChange: (value: number) => void
}

function Slider({ label, value, min, max, unit = '', onChange }: SliderProps) {
  return (
    <div className="space-y-1">
      <div className="flex justify-between items-center">
        <span className="text-[10px] text-zinc-400">{label}</span>
        <span className="text-[10px] text-zinc-300 font-mono">
          {value.toFixed(0)}{unit}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={(max - min) / 100}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="w-full accent-blue-500 h-1"
      />
    </div>
  )
}

// ============ 主组件 ============
export function MacroControls({ params, onParamChange }: MacroControlsProps) {
  return (
    <div className="space-y-6">
      {/* PHYSICS (轻重) */}
      <div className="p-4 bg-zinc-900/50 rounded-lg border border-zinc-800">
        <h3 className="text-xs text-zinc-400 uppercase tracking-wider mb-4 text-center">
          PHYSICS (轻重)
        </h3>
        <div className="flex justify-center">
          <Knob
            label="Impact $$"
            value={params.impactBoost}
            min={0}
            max={100}
            unit="%"
            onChange={(v) => onParamChange('impactBoost', v)}
          />
        </div>
      </div>

      {/* COLOR (音色) */}
      <div className="p-4 bg-zinc-900/50 rounded-lg border border-zinc-800">
        <h3 className="text-xs text-zinc-400 uppercase tracking-wider mb-4 text-center">
          COLOR (音色)
        </h3>
        <Fader
          label="Tonal Mix"
          value={params.tonalMix}
          min={0}
          max={1}
          leftLabel="Noise"
          rightLabel="Tonal"
          onChange={(v) => onParamChange('tonalMix', v)}
        />
      </div>

      {/* DYNAMICS (质感) */}
      <div className="p-4 bg-zinc-900/50 rounded-lg border border-zinc-800">
        <h3 className="text-xs text-zinc-400 uppercase tracking-wider mb-4 text-center">
          DYNAMICS (质感)
        </h3>
        <div className="space-y-3">
          <Slider
            label="Snap"
            value={params.snap}
            min={10}
            max={50}
            unit="ms"
            onChange={(v) => onParamChange('snap', v)}
          />
          <Slider
            label="Clean"
            value={params.clean}
            min={0}
            max={100}
            unit="%"
            onChange={(v) => onParamChange('clean', v)}
          />
          <Slider
            label="Smooth"
            value={params.smooth}
            min={0}
            max={200}
            unit="%"
            onChange={(v) => onParamChange('smooth', v)}
          />
          
          <div className="pt-3 border-t border-zinc-700">
            <div className="flex justify-center">
              <Knob
                label="Density"
                value={params.density}
                min={1}
                max={4}
                onChange={(v) => onParamChange('density', Math.round(v))}
              />
            </div>
          </div>
        </div>
      </div>

      {/* SLICING & MIX (切片与混合) */}
      <div className="p-4 bg-zinc-900/50 rounded-lg border border-zinc-800">
        <h3 className="text-xs text-zinc-400 uppercase tracking-wider mb-4 text-center">
          SLICING & MIX
        </h3>
        <div className="space-y-3">
          <div className="space-y-1">
            <div className="flex justify-between items-center">
              <span className="text-[10px] text-zinc-400">Slicing Threshold</span>
              <span className="text-[10px] text-zinc-300 font-mono">
                {Math.round(-40 + params.slicingThreshold * 40)}dB
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={params.slicingThreshold}
              onChange={(e) => onParamChange('slicingThreshold', parseFloat(e.target.value))}
              className="w-full accent-blue-500 h-1"
            />
          </div>
          
          <div className="space-y-1">
            <div className="flex justify-between items-center">
              <span className="text-[10px] text-zinc-400">Master Mix</span>
              <span className="text-[10px] text-zinc-300 font-mono">
                {Math.round(params.masterMix * 100)}%
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={params.masterMix}
              onChange={(e) => onParamChange('masterMix', parseFloat(e.target.value))}
              className="w-full accent-blue-500 h-1"
            />
            <div className="flex justify-between text-[9px] text-zinc-500">
              <span>Original</span>
              <span>Generated</span>
            </div>
          </div>
        </div>
      </div>

      {/* PITCH SEQUENCE (音高序列) */}
      <div className="p-4 bg-zinc-900/50 rounded-lg border border-zinc-800">
        <h3 className="text-xs text-zinc-400 uppercase tracking-wider mb-4 text-center">
          PITCH SEQUENCE (音高序列)
        </h3>
        <div className="space-y-3">
          {/* 开关 */}
          <div className="flex items-center justify-between">
            <div className="flex-1">
              <p className="text-[10px] text-zinc-400">Linear Mode</p>
              <p className="text-[9px] text-zinc-500">
                {params.enablePitchSequence 
                  ? '跟随参考音频音高' 
                  : '随机纹理模式'}
              </p>
            </div>
            <button
              onClick={() => onParamChange('enablePitchSequence', !params.enablePitchSequence)}
              className={`
                relative w-12 h-6 rounded-full transition-colors duration-200
                ${params.enablePitchSequence 
                  ? 'bg-emerald-500' 
                  : 'bg-zinc-700'}
              `}
            >
              <div
                className={`
                  absolute top-1 w-4 h-4 rounded-full bg-white transition-transform duration-200
                  ${params.enablePitchSequence 
                    ? 'translate-x-7' 
                    : 'translate-x-1'}
                `}
              />
            </button>
          </div>
          
          {/* 模式说明 */}
          <div className={`
            p-2 rounded text-[9px] transition-colors duration-200
            ${params.enablePitchSequence 
              ? 'bg-emerald-900/30 text-emerald-400 border border-emerald-800' 
              : 'bg-zinc-800/50 text-zinc-500'}
          `}>
            {params.enablePitchSequence ? (
              <div className="space-y-1">
                <p>✓ 音高跟随模式已启用</p>
                <p>• 自动匹配参考音频的音高变化</p>
                <p>• 适合 Whoosh / 多普勒 / 滑音</p>
              </div>
            ) : (
              <div className="space-y-1">
                <p>○ 随机纹理模式</p>
                <p>• 适合氛围 / 噪音 / 无调性</p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
