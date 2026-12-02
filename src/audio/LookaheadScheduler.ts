/**
 * Lookahead Scheduler - 预调度音频播放
 *
 * 实时播放不走这里。App 使用 GrainScheduler。
 * wasm-bindgen（--target web）把 engine_tick 导出成 ES 模块函数，
 * 不会挂到 window.engine_tick，所以下面的可选调用目前不会执行。
 *
 * 使用 requestAnimationFrame + 100ms lookahead 缓冲
 * 确保即使主线程卡顿，音频播放也不会中断
 */

import type { Engine, Corpus } from '../wasm-lib/spectral_mosaic_core'

export interface ScheduledInstruction {
  action: string
  slice_id: number
  absolute_time: number
  
  // 颗粒参数
  duration: number          // 颗粒持续时间（秒）
  start_offset: number      // Buffer 内的起始偏移（秒）- 颗粒合成核心
  
  // 增益与包络
  gain: number
  attack: number
  release: number
  pan: number
  
  // 音高
  playback_rate: number
  
  // 音高包络（用于 Impact Engine 的音高下潜）
  pitch_envelope?: {
    start_ratio: number   // 起始音高比例（如 2.0 = +1 八度）
    end_ratio: number     // 结束音高比例（如 1.0 = 原速）
    duration: number      // 滑落时间（如 0.05s）
  }
  
  // 滤波器
  filter: 'Lowpass' | 'Highpass' | 'Bandpass' | null
  filter_freq?: number      // 动态滤波器频率
}

export interface SchedulerConfig {
  lookahead: number      // 预调度窗口（秒），默认 0.1
  scheduleAhead: number  // 提前调度时间（秒），默认 0.05
}

export type InstructionHandler = (instruction: ScheduledInstruction, audioContext: AudioContext) => void

export class LookaheadScheduler {
  private audioContext: AudioContext
  private engine: Engine
  private corpus: Corpus
  private config: SchedulerConfig
  
  private isRunning = false
  private animationFrameId: number | null = null
  private lastScheduledTime = 0
  private startTime = 0
  
  private onInstruction: InstructionHandler | null = null
  private onTimeUpdate: ((time: number) => void) | null = null
  private onComplete: (() => void) | null = null

  constructor(
    audioContext: AudioContext,
    engine: Engine,
    corpus: Corpus,
    config: Partial<SchedulerConfig> = {}
  ) {
    this.audioContext = audioContext
    this.engine = engine
    this.corpus = corpus
    this.config = {
      lookahead: config.lookahead ?? 0.1,
      scheduleAhead: config.scheduleAhead ?? 0.05,
    }
  }

  /**
   * 设置指令处理器
   */
  setInstructionHandler(handler: InstructionHandler): void {
    this.onInstruction = handler
  }

  /**
   * 设置时间更新回调
   */
  setTimeUpdateHandler(handler: (time: number) => void): void {
    this.onTimeUpdate = handler
  }

  /**
   * 设置完成回调
   */
  setCompleteHandler(handler: () => void): void {
    this.onComplete = handler
  }

  /**
   * 开始播放
   */
  start(): void {
    if (this.isRunning) return

    // 确保 AudioContext 在运行
    if (this.audioContext.state === 'suspended') {
      this.audioContext.resume()
    }

    this.isRunning = true
    this.startTime = this.audioContext.currentTime
    this.lastScheduledTime = 0
    
    // 重置引擎
    this.engine.reset()
    
    this.scheduleLoop()
  }

  /**
   * 暂停播放
   */
  pause(): void {
    this.isRunning = false
    if (this.animationFrameId !== null) {
      cancelAnimationFrame(this.animationFrameId)
      this.animationFrameId = null
    }
  }

  /**
   * 停止并重置
   */
  stop(): void {
    this.pause()
    this.lastScheduledTime = 0
    this.engine.reset()
  }

  /**
   * 跳转到指定时间
   */
  seek(time: number): void {
    this.lastScheduledTime = time
    this.startTime = this.audioContext.currentTime - time
    // TODO: 清除已调度但未播放的指令
  }

  /**
   * 获取当前播放时间
   */
  get currentTime(): number {
    if (!this.isRunning) return this.lastScheduledTime
    return this.audioContext.currentTime - this.startTime
  }

  /**
   * 是否正在播放
   */
  get playing(): boolean {
    return this.isRunning
  }

  /**
   * 主调度循环
   */
  private scheduleLoop = (): void => {
    if (!this.isRunning) return

    const currentTime = this.currentTime
    const duration = this.engine.get_duration()

    // 检查是否播放完成
    if (currentTime >= duration) {
      this.isRunning = false
      this.onComplete?.()
      return
    }

    // 调用 Rust tick 获取指令
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const instructionsRaw = (window as any).engine_tick?.(
      this.engine,
      currentTime,
      this.config.lookahead,
      this.corpus
    )

    if (instructionsRaw && Array.isArray(instructionsRaw)) {
      const instructions = instructionsRaw as ScheduledInstruction[]
      
      for (const instruction of instructions) {
        // 计算实际的 AudioContext 时间
        const scheduleTime = this.startTime + instruction.absolute_time
        
        // 只处理未来的指令
        if (scheduleTime > this.audioContext.currentTime) {
          this.onInstruction?.(
            { ...instruction, absolute_time: scheduleTime },
            this.audioContext
          )
        }
      }
    }

    // 更新时间
    this.onTimeUpdate?.(currentTime)

    // 继续循环
    this.animationFrameId = requestAnimationFrame(this.scheduleLoop)
  }

  /**
   * 离线渲染模式 - 虚拟时间快进
   */
  async renderOffline(
    duration: number,
    _sampleRate: number,
    _handler: InstructionHandler
  ): Promise<ScheduledInstruction[]> {
    const allInstructions: ScheduledInstruction[] = []
    
    let virtualTime = 0
    const step = this.config.lookahead
    
    // 重置引擎
    this.engine.reset()

    while (virtualTime < duration) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const instructionsRaw = (window as any).engine_tick?.(
        this.engine,
        virtualTime,
        step,
        this.corpus
      )

      if (instructionsRaw && Array.isArray(instructionsRaw)) {
        allInstructions.push(...(instructionsRaw as ScheduledInstruction[]))
      }

      virtualTime += step
    }

    return allInstructions
  }
}
