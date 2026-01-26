import { create } from 'zustand'

interface AudioState {
  // AudioContext
  audioContext: AudioContext | null
  isAudioReady: boolean
  
  // 参考音频
  referenceBuffer: AudioBuffer | null
  referenceName: string | null
  
  // 素材库
  sourceBuffers: Map<number, AudioBuffer>
  
  // 播放状态
  isPlaying: boolean
  currentTime: number
  duration: number
  
  // Actions
  initAudio: () => Promise<void>
  loadReferenceAudio: (file: File) => Promise<void>
  addSourceBuffer: (id: number, buffer: AudioBuffer) => void
  setPlaying: (playing: boolean) => void
  setCurrentTime: (time: number) => void
}

export const useAudioStore = create<AudioState>((set, get) => ({
  audioContext: null,
  isAudioReady: false,
  referenceBuffer: null,
  referenceName: null,
  sourceBuffers: new Map(),
  isPlaying: false,
  currentTime: 0,
  duration: 0,

  initAudio: async () => {
    if (get().audioContext) return

    try {
      const ctx = new AudioContext()
      
      // 如果 AudioContext 被暂停（浏览器策略），等待用户交互
      if (ctx.state === 'suspended') {
        await ctx.resume()
      }
      
      set({ audioContext: ctx, isAudioReady: true })
      console.log('✅ AudioContext initialized, sample rate:', ctx.sampleRate)
    } catch (err) {
      console.error('❌ Failed to initialize AudioContext:', err)
    }
  },

  loadReferenceAudio: async (file: File) => {
    const { audioContext } = get()
    if (!audioContext) {
      console.error('AudioContext not initialized')
      return
    }

    try {
      const arrayBuffer = await file.arrayBuffer()
      const audioBuffer = await audioContext.decodeAudioData(arrayBuffer)
      
      set({ 
        referenceBuffer: audioBuffer, 
        referenceName: file.name,
        duration: audioBuffer.duration
      })
      
      console.log('✅ Reference audio loaded:', file.name, 
        'Duration:', audioBuffer.duration.toFixed(2), 's',
        'Sample Rate:', audioBuffer.sampleRate)
    } catch (err) {
      console.error('❌ Failed to decode audio:', err)
    }
  },

  addSourceBuffer: (id: number, buffer: AudioBuffer) => {
    const { sourceBuffers } = get()
    const newMap = new Map(sourceBuffers)
    newMap.set(id, buffer)
    set({ sourceBuffers: newMap })
  },

  setPlaying: (playing: boolean) => {
    set({ isPlaying: playing })
  },

  setCurrentTime: (time: number) => {
    set({ currentTime: time })
  }
}))
