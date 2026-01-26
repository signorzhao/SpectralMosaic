/**
 * AudioBuffer Pool - 管理所有素材的 AudioBuffer
 * 
 * Rust 只存储切片 ID，JS 维护 ID -> AudioBuffer 的映射
 */

export interface SourceMaterial {
  id: number
  name: string
  buffer: AudioBuffer
  sliceIds: number[]
}

export class AudioPool {
  private audioContext: AudioContext
  private sources: Map<number, SourceMaterial> = new Map()
  private sliceBuffers: Map<number, { sourceId: number; start: number; end: number }> = new Map()
  private nextSourceId = 0

  constructor(audioContext: AudioContext) {
    this.audioContext = audioContext
  }

  /**
   * 添加源素材
   */
  addSource(name: string, buffer: AudioBuffer, sliceIds: number[]): number {
    const id = this.nextSourceId++
    
    this.sources.set(id, {
      id,
      name,
      buffer,
      sliceIds,
    })

    // 注册切片映射（假设切片覆盖整个 buffer）
    // 实际使用时，需要从 Rust 获取切片的 start/end 信息
    for (const sliceId of sliceIds) {
      this.sliceBuffers.set(sliceId, {
        sourceId: id,
        start: 0,
        end: buffer.length,
      })
    }

    return id
  }

  /**
   * 根据切片 ID 获取 AudioBuffer
   */
  getSliceBuffer(sliceId: number): AudioBuffer | null {
    const sliceInfo = this.sliceBuffers.get(sliceId)
    if (!sliceInfo) return null

    const source = this.sources.get(sliceInfo.sourceId)
    if (!source) return null

    // 返回完整 buffer（实际应该切片）
    return source.buffer
  }

  /**
   * 获取源素材数量
   */
  get sourceCount(): number {
    return this.sources.size
  }

  /**
   * 获取切片数量
   */
  get sliceCount(): number {
    return this.sliceBuffers.size
  }

  /**
   * 清空池
   */
  clear(): void {
    this.sources.clear()
    this.sliceBuffers.clear()
    this.nextSourceId = 0
  }

  /**
   * 创建一个播放切片的 BufferSourceNode
   */
  createSourceNode(sliceId: number): AudioBufferSourceNode | null {
    const buffer = this.getSliceBuffer(sliceId)
    if (!buffer) return null

    const source = this.audioContext.createBufferSource()
    source.buffer = buffer
    
    return source
  }
}
