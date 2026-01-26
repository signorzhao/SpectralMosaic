/**
 * WASM Bridge - 音频数据传输桥接层
 * 
 * 负责在 JS 和 Rust WASM 之间高效传输音频数据
 */

import type { Analyzer } from '../wasm-lib/spectral_mosaic_core'

interface WasmModule {
  alloc_f32: (size: number) => number
  free_f32: (ptr: number, size: number) => void
  get_memory: () => WebAssembly.Memory
}

/**
 * 将 Float32Array 拷贝到 WASM 内存
 * @returns 指针和清理函数
 */
export function copyToWasm(
  wasm: WasmModule,
  data: Float32Array
): { ptr: number; size: number; free: () => void } {
  const size = data.length
  const ptr = wasm.alloc_f32(size)
  
  // 获取 WASM 内存视图
  const memory = wasm.get_memory()
  const wasmArray = new Float32Array(memory.buffer, ptr, size)
  
  // 拷贝数据
  wasmArray.set(data)
  
  return {
    ptr,
    size,
    free: () => wasm.free_f32(ptr, size)
  }
}

/**
 * 从 WASM 内存读取 Float32Array
 */
export function readFromWasm(
  wasm: WasmModule,
  ptr: number,
  size: number
): Float32Array {
  const memory = wasm.get_memory()
  const wasmArray = new Float32Array(memory.buffer, ptr, size)
  // 创建副本，因为 WASM 内存可能被释放
  return new Float32Array(wasmArray)
}

/**
 * 从 AudioBuffer 提取单声道 PCM 数据
 * 如果是多声道，取平均值
 */
export function extractPCM(audioBuffer: AudioBuffer): Float32Array {
  const numChannels = audioBuffer.numberOfChannels
  const length = audioBuffer.length
  
  if (numChannels === 1) {
    return audioBuffer.getChannelData(0)
  }
  
  // 多声道取平均
  const mono = new Float32Array(length)
  for (let ch = 0; ch < numChannels; ch++) {
    const channelData = audioBuffer.getChannelData(ch)
    for (let i = 0; i < length; i++) {
      mono[i] += channelData[i]
    }
  }
  
  // 归一化
  const scale = 1 / numChannels
  for (let i = 0; i < length; i++) {
    mono[i] *= scale
  }
  
  return mono
}

/**
 * 分析音频数据
 * 自动处理内存分配和释放
 */
export async function analyzeAudio(
  wasm: WasmModule,
  analyzer: Analyzer,
  audioBuffer: AudioBuffer
): Promise<{
  low: Float32Array
  mid: Float32Array
  high: Float32Array
  frameCount: number
  timeResolution: number
}> {
  // 提取 PCM 数据
  const pcm = extractPCM(audioBuffer)
  
  // 拷贝到 WASM
  const { ptr, size, free } = copyToWasm(wasm, pcm)
  
  try {
    // 调用 Rust 分析
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = (analyzer as any).analyze_from_ptr(ptr, size)
    
    if (!result) {
      throw new Error('Analysis failed')
    }
    
    // 获取结果
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const frameCount = (analyzer as any).get_frame_count()
    const timeResolution = analyzer.get_time_resolution()
    
    // 读取能量数组
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const lowPtr = (analyzer as any).get_low_energy_ptr()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const midPtr = (analyzer as any).get_mid_energy_ptr()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const highPtr = (analyzer as any).get_high_energy_ptr()
    
    return {
      low: readFromWasm(wasm, lowPtr, frameCount),
      mid: readFromWasm(wasm, midPtr, frameCount),
      high: readFromWasm(wasm, highPtr, frameCount),
      frameCount,
      timeResolution,
    }
  } finally {
    // 释放临时内存
    free()
  }
}

/**
 * 时间戳到帧索引的转换
 */
export function timeToFrame(time: number, timeResolution: number): number {
  return Math.floor(time / timeResolution)
}

/**
 * 帧索引到时间戳的转换
 */
export function frameToTime(frame: number, timeResolution: number): number {
  return frame * timeResolution
}
