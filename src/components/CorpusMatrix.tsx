/**
 * 素材库矩阵组件
 * 显示三个频段池的切片数量和预览
 */

import { useI18nStore } from '../store/i18nStore'

interface SliceInfo {
  id: string
  name: string
}

interface CorpusMatrixProps {
  pools: {
    low: SliceInfo[]
    mid: SliceInfo[]
    high: SliceInfo[]
  }
}

const BAND_CONFIG = {
  low: {
    labelKey: 'lowPool' as const,
    color: 'text-red-400',
    bgColor: 'bg-red-500/20',
    borderColor: 'border-red-500/30',
  },
  mid: {
    labelKey: 'midPool' as const,
    color: 'text-green-400',
    bgColor: 'bg-green-500/20',
    borderColor: 'border-green-500/30',
  },
  high: {
    labelKey: 'highPool' as const,
    color: 'text-blue-400',
    bgColor: 'bg-blue-500/20',
    borderColor: 'border-blue-500/30',
  },
}

export function CorpusMatrix({ pools }: CorpusMatrixProps) {
  const { t } = useI18nStore()
  
  const bands: Array<'low' | 'mid' | 'high'> = ['low', 'mid', 'high']
  const total = pools.low.length + pools.mid.length + pools.high.length

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-4">
        {bands.map((band) => {
          const config = BAND_CONFIG[band]
          const slices = pools[band]
          const count = slices.length

          return (
            <div
              key={band}
              className={`
                p-4 rounded-lg border
                ${config.bgColor} ${config.borderColor}
              `}
            >
              <div className="text-center">
                <p className={`text-xs font-medium ${config.color} mb-2 uppercase tracking-wider`}>
                  {t(config.labelKey)}
                </p>
                <p className="text-3xl font-bold text-zinc-100">
                  {count}
                </p>
                <p className="text-xs text-zinc-500 mt-1">
                  {count === 0 ? t('noSlices') : `${count} ${t('slices')}`}
                </p>
              </div>

              {/* 切片预览点 */}
              {count > 0 && (
                <div className="flex flex-wrap gap-1 mt-3 justify-center">
                  {slices.slice(0, 12).map((slice) => (
                    <div
                      key={slice.id}
                      className={`w-2 h-2 rounded-full ${config.bgColor} border ${config.color}`}
                      title={slice.name}
                    />
                  ))}
                  {count > 12 && (
                    <span className="text-xs text-zinc-500">+{count - 12}</span>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>
      
      {/* 总计 */}
      <div className="text-center text-sm text-zinc-500">
        {t('totalSlices')}: <span className="text-zinc-300 font-medium">{total}</span> {t('slices')}
      </div>
    </div>
  )
}
