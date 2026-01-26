/**
 * 文件上传组件
 */

import { useCallback } from 'react'
import { useDropzone } from 'react-dropzone'
import { Upload, Music } from 'lucide-react'

// ============ 单文件上传 ============

interface FileUploaderProps {
  onFile: (file: File) => void
  accept?: string
  label: string
  className?: string
}

export function FileUploader({
  onFile,
  accept = '.wav,.mp3,.ogg,.flac',
  label,
  className = '',
}: FileUploaderProps) {
  const onDrop = useCallback((acceptedFiles: File[]) => {
    if (acceptedFiles.length > 0) {
      onFile(acceptedFiles[0])
    }
  }, [onFile])

  // 转换 accept 字符串为 react-dropzone 格式
  const acceptConfig = {
    'audio/*': accept.split(',').map(ext => ext.trim())
  }

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    accept: acceptConfig,
    multiple: false,
  })

  return (
    <div
      {...getRootProps()}
      className={`
        flex flex-col items-center justify-center gap-3 p-8
        bg-zinc-900 border-2 border-dashed rounded-lg cursor-pointer
        transition-colors duration-200
        ${isDragActive 
          ? 'border-blue-500 bg-blue-500/10' 
          : 'border-zinc-700 hover:border-zinc-600'
        }
        ${className}
      `}
    >
      <input {...getInputProps()} />
      <Upload className={`w-10 h-10 ${isDragActive ? 'text-blue-400' : 'text-zinc-500'}`} />
      <div className="text-center">
        <p className={`font-medium ${isDragActive ? 'text-blue-400' : 'text-zinc-300'}`}>
          {isDragActive ? 'Drop file here' : label}
        </p>
        <p className="text-sm text-zinc-500 mt-1">
          WAV, MP3, OGG, FLAC
        </p>
      </div>
    </div>
  )
}

// ============ 多文件上传 ============

interface MultiFileUploaderProps {
  onFiles: (files: File[]) => void
  accept?: string
  label: string
  className?: string
}

export function MultiFileUploader({
  onFiles,
  accept = '.wav,.mp3,.ogg,.flac',
  label,
  className = '',
}: MultiFileUploaderProps) {
  const onDrop = useCallback((acceptedFiles: File[]) => {
    if (acceptedFiles.length > 0) {
      onFiles(acceptedFiles)
    }
  }, [onFiles])

  // 转换 accept 字符串为 react-dropzone 格式
  const acceptConfig = {
    'audio/*': accept.split(',').map(ext => ext.trim())
  }

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    accept: acceptConfig,
    multiple: true,
  })

  return (
    <div
      {...getRootProps()}
      className={`
        flex flex-col items-center justify-center gap-3 p-8
        bg-zinc-900 border-2 border-dashed rounded-lg cursor-pointer
        transition-colors duration-200
        ${isDragActive 
          ? 'border-green-500 bg-green-500/10' 
          : 'border-zinc-700 hover:border-zinc-600'
        }
        ${className}
      `}
    >
      <input {...getInputProps()} />
      <Music className={`w-10 h-10 ${isDragActive ? 'text-green-400' : 'text-zinc-500'}`} />
      <div className="text-center">
        <p className={`font-medium ${isDragActive ? 'text-green-400' : 'text-zinc-300'}`}>
          {isDragActive ? 'Drop files here' : label}
        </p>
        <p className="text-sm text-zinc-500 mt-1">
          Drag multiple audio files
        </p>
      </div>
    </div>
  )
}
