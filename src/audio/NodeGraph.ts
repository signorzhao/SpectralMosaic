/**
 * NodeGraph - Web Audio 节点图构建器
 * 
 * 根据 Rust 下发的指令构建音频节点链
 * 
 * 改进点：
 * 1. 支持 Pitch Envelope（音高包络）- Impact Engine 的音高下潜
 * 2. 支持 Start Offset（切片随机起始点）- 颗粒合成核心
 * 3. 使用 exponentialRamp 替代 linearRamp - 更自然的包络
 * 4. 移除 onended 闭包 - 减少 GC 压力
 */

import type { ScheduledInstruction } from './LookaheadScheduler'
import { AudioPool } from './AudioPool'

export interface MasterBusConfig {
  compressorThreshold: number
  compressorRatio: number
  compressorAttack: number
  compressorRelease: number
  masterGain: number
}

export class NodeGraph {
  private audioContext: AudioContext
  private audioPool: AudioPool
  
  // 总线节点
  private mixBus: GainNode
  private compressor: DynamicsCompressorNode
  private masterGain: GainNode
  
  // 频率常量
  private readonly LOWPASS_FREQ = 250
  private readonly HIGHPASS_FREQ = 4000
  
  // 配置
  private config: MasterBusConfig

  constructor(audioContext: AudioContext, audioPool: AudioPool) {
    this.audioContext = audioContext
    this.audioPool = audioPool

    this.config = {
      compressorThreshold: -12,
      compressorRatio: 4,
      compressorAttack: 0.003,
      compressorRelease: 0.25,
      masterGain: 0.8,
    }

    // 创建总线
    this.mixBus = audioContext.createGain()
    this.mixBus.gain.value = 1.0

    this.compressor = audioContext.createDynamicsCompressor()
    this.compressor.threshold.value = this.config.compressorThreshold
    this.compressor.ratio.value = this.config.compressorRatio
    this.compressor.attack.value = this.config.compressorAttack
    this.compressor.release.value = this.config.compressorRelease

    this.masterGain = audioContext.createGain()
    this.masterGain.gain.value = this.config.masterGain

    // 连接总线链
    this.mixBus.connect(this.compressor)
    this.compressor.connect(this.masterGain)
    this.masterGain.connect(audioContext.destination)
  }

  /**
   * 设置主增益
   */
  setMasterGain(gain: number): void {
    this.masterGain.gain.setValueAtTime(gain, this.audioContext.currentTime)
  }

  /**
   * 设置压缩器参数
   */
  setCompressorParams(threshold: number, ratio: number): void {
    this.compressor.threshold.value = threshold
    this.compressor.ratio.value = ratio
  }

  /**
   * 执行一条调度指令
   */
  executeInstruction(instruction: ScheduledInstruction): void {
    const source = this.audioPool.createSourceNode(instruction.slice_id)
    if (!source || !source.buffer) {
      // 生产环境可以注释掉以免刷屏
      // console.warn(`No buffer found for slice ${instruction.slice_id}`)
      return
    }

    const ctx = this.audioContext
    const startTime = instruction.absolute_time
    const bufferDuration = source.buffer.duration
    
    // 确定播放时长：指令指定时长 vs Buffer 剩余时长
    const startOffset = instruction.start_offset || 0
    const remainingDuration = bufferDuration - startOffset
    const playDuration = Math.min(instruction.duration || remainingDuration, remainingDuration)

    // ------------------------------------------------------------
    // 1. 音高处理 (支持 Impact Engine 的 Pitch Drop)
    // ------------------------------------------------------------
    if (instruction.pitch_envelope) {
      const { start_ratio, end_ratio, duration } = instruction.pitch_envelope
      // 瞬间设为高音高
      source.playbackRate.setValueAtTime(start_ratio, startTime)
      // 快速滑落 (Kick/Tom 效果核心)
      // exponentialRamp 不能目标为 0，使用 Math.max 保证最小值
      source.playbackRate.exponentialRampToValueAtTime(
        Math.max(end_ratio, 0.1), 
        startTime + duration
      )
    } else {
      source.playbackRate.setValueAtTime(instruction.playback_rate, startTime)
    }

    // ------------------------------------------------------------
    // 2. 滤波器处理 (支持动态频率)
    // ------------------------------------------------------------
    let filterNode: BiquadFilterNode | null = null
    if (instruction.filter) {
      filterNode = ctx.createBiquadFilter()
      const freq = instruction.filter_freq || 0
      
      switch (instruction.filter) {
        case 'Lowpass':
          filterNode.type = 'lowpass'
          filterNode.frequency.setValueAtTime(freq || this.LOWPASS_FREQ, startTime)
          filterNode.Q.value = 1
          break
        case 'Highpass':
          filterNode.type = 'highpass'
          filterNode.frequency.setValueAtTime(freq || this.HIGHPASS_FREQ, startTime)
          filterNode.Q.value = 1
          break
        case 'Bandpass':
          filterNode.type = 'bandpass'
          filterNode.frequency.setValueAtTime(freq || 1000, startTime)
          filterNode.Q.value = 2
          break
      }
    }

    // ------------------------------------------------------------
    // 3. 增益包络 (使用 exponentialRamp 消除 Click)
    // ------------------------------------------------------------
    const gainNode = ctx.createGain()
    const attackTime = instruction.attack || 0.005
    const releaseTime = instruction.release || 0.02
    const attackEnd = startTime + attackTime
    const releaseStart = startTime + playDuration - releaseTime

    // Attack: 从极小值渐变到目标增益
    gainNode.gain.setValueAtTime(0.001, startTime)
    gainNode.gain.exponentialRampToValueAtTime(
      Math.max(instruction.gain, 0.001), 
      attackEnd
    )
    
    // Sustain: 只有当颗粒够长时才保持
    if (releaseStart > attackEnd) {
      gainNode.gain.setValueAtTime(Math.max(instruction.gain, 0.001), releaseStart)
    }
    
    // Release: 指数衰减至极小值 (约 -60dB，听感上就是静音)
    gainNode.gain.exponentialRampToValueAtTime(0.001, startTime + playDuration)

    // ------------------------------------------------------------
    // 4. 立体声平移
    // ------------------------------------------------------------
    const panNode = ctx.createStereoPanner()
    panNode.pan.setValueAtTime(instruction.pan, startTime)

    // ------------------------------------------------------------
    // 5. 连接节点链: Source -> [Filter] -> Gain -> Pan -> MixBus
    // ------------------------------------------------------------
    let lastNode: AudioNode = source

    if (filterNode) {
      lastNode.connect(filterNode)
      lastNode = filterNode
    }

    lastNode.connect(gainNode)
    gainNode.connect(panNode)
    panNode.connect(this.mixBus)

    // ------------------------------------------------------------
    // 6. 启动播放 (支持 Offset - 颗粒合成核心)
    // ------------------------------------------------------------
    // source.start(when, offset, duration) - 从 buffer 中间开始播放
    source.start(startTime, startOffset, playDuration)
    
    // ------------------------------------------------------------
    // 7. 垃圾回收策略 (Fire and Forget)
    // ------------------------------------------------------------
    // Web Audio API 规范保证：当 source 停止播放且不再被引用时，
    // 整个节点链会被自动标记为垃圾回收。
    // 移除 onended 闭包以减少高频触发时的 GC 压力。
    // 只需在 React 组件卸载或 Engine Stop 时调用 this.disconnect() 即可。
  }

  /**
   * 获取总线输出节点（用于分析器连接）
   */
  getMixBusOutput(): GainNode {
    return this.mixBus
  }

  /**
   * 获取主输出节点
   */
  getMasterOutput(): GainNode {
    return this.masterGain
  }

  /**
   * 断开所有连接
   */
  disconnect(): void {
    this.mixBus.disconnect()
    this.compressor.disconnect()
    this.masterGain.disconnect()
  }
}
