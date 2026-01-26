/**
 * 参考音频上传组件
 * 显示分析结果和频段信息
 */

import { useCallback, useState } from 'react'
import { useDropzone } from 'react-dropzone'
import { Upload, Music, Loader2, RefreshCw } from 'lucide-react'
import { useI18nStore } from '../store/i18nStore'
import { ReferenceAnalysis } from '../types'

interface ReferenceUploaderProps {
  referenceBuffer: AudioBuffer | null
  referenceName: string | null
  analysisResult: ReferenceAnalysis | null
  isAnalyzing: boolean
  onFileSelect: (file: File) => void
  onClear: () => void
}

export function ReferenceUploader({
  referenceBuffer,
  referenceName,
  analysisResult,
  isAnalyzing,
  onFileSelect,
  onClear,
}: ReferenceUploaderProps) {
  const { t } = useI18nStore()
  const [error, setError] = useState<string | null>(null)

  const handleFileDrop = useCallback(async (acceptedFiles: File[]) => {
    const file = acceptedFiles[0]
    if (!file) return

    setError(null)
    onFileSelect(file)
  }, [onFileSelect])

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop: handleFileDrop,
    accept: {
      'audio/*': ['.mp3', '.wav', '.ogg', '.flac', '.m4a', '.aac'],
    },
    maxFiles: 1,
    disabled: isAnalyzing,
  })

  // 已上传且分析完成
  if (referenceBuffer && referenceName) {
    return (
      <div className="p-4 bg-zinc-900 rounded-lg border border-zinc-800">
        {/* 文件信息 */}
        <div className="flex items-center gap-3 mb-4">
          <div className="p-2 bg-zinc-800 rounded-lg">
            <Music className="w-5 h-5 text-blue-400" />
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium text-zinc-100 truncate">
              {referenceName}
            </p>
            <p className="text-xs text-zinc-500">
              {referenceBuffer.duration.toFixed(2)}s · {referenceBuffer.sampleRate}Hz
              {analysisResult && ` · ${analysisResult.frameCount} frames`}
            </p>
          </div>
          <button
            onClick={onClear}
            className="px-3 py-1 text-xs text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 rounded transition-colors flex items-center gap-1"
          >
            <RefreshCw className="w-3 h-3" />
            更换
          </button>
        </div>

        {/* 频段能量统计 */}
        {analysisResult && (
          <div className="grid grid-cols-3 gap-3">
            <BandStats 
              label="LOW" 
              color="text-red-400" 
              bgColor="bg-red-500/20"
              energy={analysisResult.lowEnergy}
            />
            <BandStats 
              label="MID" 
              color="text-green-400" 
              bgColor="bg-green-500/20"
              energy={analysisResult.midEnergy}
            />
            <BandStats 
              label="HIGH" 
              color="text-blue-400" 
              bgColor="bg-blue-500/20"
              energy={analysisResult.highEnergy}
            />
          </div>
        )}

        {/* 瞬态信息 */}
        {analysisResult && analysisResult.impactTimes && analysisResult.impactTimes.length > 0 && (
          <div className="mt-3 pt-3 border-t border-zinc-800">
            <p className="text-xs text-zinc-500">
              检测到 <span className="text-zinc-300">{analysisResult.impactTimes.length}</span> 个瞬态点
            </p>
          </div>
        )}
      </div>
    )
  }

  // 上传区域
  return (
    <div
      {...getRootProps()}
      className={`
        p-8 border-2 border-dashed rounded-lg cursor-pointer transition-colors
        ${isDragActive 
          ? 'border-blue-500 bg-blue-500/10' 
          : 'border-zinc-700 hover:border-zinc-600 bg-zinc-900'
        }
        ${isAnalyzing ? 'pointer-events-none opacity-50' : ''}
      `}
    >
      <input {...getInputProps()} />
      
      <div className="flex flex-col items-center gap-3 text-center">
        {isAnalyzing ? (
          <>
            <Loader2 className="w-10 h-10 text-blue-500 animate-spin" />
            <p className="text-sm text-zinc-400">{t('statusAnalyzing')}</p>
          </>
        ) : (
          <>
            <Upload className="w-10 h-10 text-zinc-500" />
            <div>
              <p className="text-sm text-zinc-300">
                {t('uploadReference')}
              </p>
              <p className="text-xs text-zinc-500 mt-1">
                {t('supportedFormats')}
              </p>
            </div>
          </>
        )}
        
        {error && (
          <p className="text-sm text-red-400 mt-2">{error}</p>
        )}
      </div>
    </div>
  )
}

// 频段统计小组件
function BandStats({ 
  label, 
  color, 
  bgColor, 
  energy 
}: { 
  label: string
  color: string
  bgColor: string
  energy: Float32Array 
}) {
  // 计算平均能量和峰值
  let sum = 0
  let max = 0
  for (let i = 0; i < energy.length; i++) {
    sum += energy[i]
    if (energy[i] > max) max = energy[i]
  }
  const avg = sum / energy.length

  return (
    <div className={`p-3 rounded-lg ${bgColor}`}>
      <p className={`text-xs font-medium ${color} mb-1`}>{label}</p>
      <div className="text-xs text-zinc-400 space-y-0.5">
        <p>Avg: <span className="text-zinc-300">{avg.toFixed(3)}</span></p>
        <p>Peak: <span className="text-zinc-300">{max.toFixed(3)}</span></p>
      </div>
    </div>
  )
}
