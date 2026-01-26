/**
 * OfflineRenderer - 离线渲染器
 * 
 * 使用 OfflineAudioContext 进行快速渲染
 * 支持虚拟时间快进
 */

import type { Engine, Corpus } from '../wasm-lib/spectral_mosaic_core'
import type { ScheduledInstruction } from './LookaheadScheduler'
import { AudioPool } from './AudioPool'

export interface RenderProgress {
  phase: 'scheduling' | 'rendering' | 'encoding' | 'complete'
  progress: number // 0-1
  message: string
}

export type ProgressCallback = (progress: RenderProgress) => void

export class OfflineRenderer {
  private sampleRate: number
  private engine: Engine
  private corpus: Corpus
  private audioPool: AudioPool
  private engineTick: (engine: Engine, time: number, lookahead: number, corpus: Corpus) => unknown

  constructor(
    sampleRate: number,
    engine: Engine,
    corpus: Corpus,
    audioPool: AudioPool,
    engineTick: (engine: Engine, time: number, lookahead: number, corpus: Corpus) => unknown
  ) {
    this.sampleRate = sampleRate
    this.engine = engine
    this.corpus = corpus
    this.audioPool = audioPool
    this.engineTick = engineTick
  }

  /**
   * 渲染到 AudioBuffer
   */
  async render(
    duration: number,
    onProgress?: ProgressCallback
  ): Promise<AudioBuffer> {
    const numSamples = Math.ceil(duration * this.sampleRate)
    
    // 创建离线上下文
    const offlineCtx = new OfflineAudioContext(2, numSamples, this.sampleRate)

    // Phase 1: 调度所有指令
    onProgress?.({
      phase: 'scheduling',
      progress: 0,
      message: 'Generating instructions...'
    })

    const instructions = await this.generateAllInstructions(duration, (p) => {
      onProgress?.({
        phase: 'scheduling',
        progress: p * 0.3,
        message: `Scheduling: ${Math.round(p * 100)}%`
      })
    })

    console.log(`Generated ${instructions.length} instructions`)

    // Phase 2: 构建节点图
    onProgress?.({
      phase: 'rendering',
      progress: 0.3,
      message: 'Building audio graph...'
    })

    await this.buildOfflineGraph(offlineCtx, instructions)

    // Phase 3: 渲染
    onProgress?.({
      phase: 'rendering',
      progress: 0.5,
      message: 'Rendering audio...'
    })

    const renderedBuffer = await offlineCtx.startRendering()

    onProgress?.({
      phase: 'complete',
      progress: 1,
      message: 'Render complete!'
    })

    return renderedBuffer
  }

  /**
   * 使用虚拟时间快进生成所有指令
   */
  private async generateAllInstructions(
    duration: number,
    onProgress?: (progress: number) => void
  ): Promise<ScheduledInstruction[]> {
    const allInstructions: ScheduledInstruction[] = []
    
    const step = 0.1 // 100ms 步进
    let virtualTime = 0
    
    // 重置引擎
    this.engine.reset()

    while (virtualTime < duration) {
      const instructionsRaw = this.engineTick(
        this.engine,
        virtualTime,
        step,
        this.corpus
      )

      if (instructionsRaw && Array.isArray(instructionsRaw)) {
        allInstructions.push(...(instructionsRaw as ScheduledInstruction[]))
      }

      virtualTime += step
      onProgress?.(virtualTime / duration)

      // 让出控制权，防止阻塞
      if (virtualTime % 1 < step) {
        await new Promise(resolve => setTimeout(resolve, 0))
      }
    }

    return allInstructions
  }

  /**
   * 在离线上下文中构建节点图
   */
  private async buildOfflineGraph(
    offlineCtx: OfflineAudioContext,
    instructions: ScheduledInstruction[]
  ): Promise<void> {
    // 创建主总线
    const masterGain = offlineCtx.createGain()
    masterGain.gain.value = 0.8
    masterGain.connect(offlineCtx.destination)

    // 创建压缩器
    const compressor = offlineCtx.createDynamicsCompressor()
    compressor.threshold.value = -12
    compressor.ratio.value = 4
    compressor.connect(masterGain)

    // 混音总线
    const mixBus = offlineCtx.createGain()
    mixBus.connect(compressor)

    // 执行所有指令
    for (const instruction of instructions) {
      this.createOfflineNode(offlineCtx, mixBus, instruction)
    }
  }

  /**
   * 创建单个离线节点
   */
  private createOfflineNode(
    offlineCtx: OfflineAudioContext,
    destination: AudioNode,
    instruction: ScheduledInstruction
  ): void {
    // 获取源 buffer
    const originalBuffer = this.audioPool.getSliceBuffer(instruction.slice_id)
    if (!originalBuffer) return

    // 复制 buffer 到离线上下文
    const buffer = offlineCtx.createBuffer(
      originalBuffer.numberOfChannels,
      originalBuffer.length,
      originalBuffer.sampleRate
    )
    for (let ch = 0; ch < originalBuffer.numberOfChannels; ch++) {
      buffer.copyToChannel(originalBuffer.getChannelData(ch), ch)
    }

    // 创建源节点
    const source = offlineCtx.createBufferSource()
    source.buffer = buffer
    source.playbackRate.value = instruction.playback_rate

    // 滤波器
    let lastNode: AudioNode = source
    if (instruction.filter) {
      const filter = offlineCtx.createBiquadFilter()
      switch (instruction.filter) {
        case 'Lowpass':
          filter.type = 'lowpass'
          filter.frequency.value = 250
          break
        case 'Highpass':
          filter.type = 'highpass'
          filter.frequency.value = 4000
          break
        case 'Bandpass':
          filter.type = 'bandpass'
          filter.frequency.value = 1000
          break
      }
      lastNode.connect(filter)
      lastNode = filter
    }

    // 增益包络
    const gainNode = offlineCtx.createGain()
    const startTime = instruction.absolute_time
    const duration = buffer.duration / instruction.playback_rate
    
    gainNode.gain.setValueAtTime(0, startTime)
    gainNode.gain.linearRampToValueAtTime(instruction.gain, startTime + instruction.attack)
    gainNode.gain.setValueAtTime(instruction.gain, startTime + duration - instruction.release)
    gainNode.gain.linearRampToValueAtTime(0, startTime + duration)

    lastNode.connect(gainNode)

    // 立体声
    const panner = offlineCtx.createStereoPanner()
    panner.pan.value = instruction.pan
    gainNode.connect(panner)
    panner.connect(destination)

    // 调度
    source.start(startTime)
    source.stop(startTime + duration)
  }
}

/**
 * 将 AudioBuffer 编码为 WAV 格式
 */
export function encodeWav(buffer: AudioBuffer): ArrayBuffer {
  const numChannels = buffer.numberOfChannels
  const sampleRate = buffer.sampleRate
  const format = 1 // PCM
  const bitDepth = 16

  const bytesPerSample = bitDepth / 8
  const blockAlign = numChannels * bytesPerSample

  // 交织通道数据
  const length = buffer.length
  const interleaved = new Float32Array(length * numChannels)
  
  for (let i = 0; i < length; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      interleaved[i * numChannels + ch] = buffer.getChannelData(ch)[i]
    }
  }

  // 转换为 16-bit PCM
  const dataLength = interleaved.length * bytesPerSample
  const headerLength = 44
  const totalLength = headerLength + dataLength

  const arrayBuffer = new ArrayBuffer(totalLength)
  const view = new DataView(arrayBuffer)

  // RIFF header
  writeString(view, 0, 'RIFF')
  view.setUint32(4, totalLength - 8, true)
  writeString(view, 8, 'WAVE')

  // fmt chunk
  writeString(view, 12, 'fmt ')
  view.setUint32(16, 16, true) // chunk size
  view.setUint16(20, format, true)
  view.setUint16(22, numChannels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * blockAlign, true) // byte rate
  view.setUint16(32, blockAlign, true)
  view.setUint16(34, bitDepth, true)

  // data chunk
  writeString(view, 36, 'data')
  view.setUint32(40, dataLength, true)

  // PCM data
  let offset = 44
  for (let i = 0; i < interleaved.length; i++) {
    const sample = Math.max(-1, Math.min(1, interleaved[i]))
    const int16 = sample < 0 ? sample * 0x8000 : sample * 0x7fff
    view.setInt16(offset, int16, true)
    offset += 2
  }

  return arrayBuffer
}

function writeString(view: DataView, offset: number, string: string): void {
  for (let i = 0; i < string.length; i++) {
    view.setUint8(offset + i, string.charCodeAt(i))
  }
}

/**
 * 下载 WAV 文件
 */
export function downloadWav(buffer: AudioBuffer, filename: string): void {
  const wavData = encodeWav(buffer)
  const blob = new Blob([wavData], { type: 'audio/wav' })
  const url = URL.createObjectURL(blob)
  
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  
  URL.revokeObjectURL(url)
}
