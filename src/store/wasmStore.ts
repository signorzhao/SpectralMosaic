import { create } from 'zustand'
import type { Analyzer, Corpus, Engine } from '../wasm-lib/spectral_mosaic_core'

// WASM 模块类型定义
interface WasmModule {
  add: (a: number, b: number) => number
  version: () => string
  log: (message: string) => void
  warn: (message: string) => void
  error: (message: string) => void
  alloc_f32: (size: number) => number
  free_f32: (ptr: number, size: number) => void
  get_memory: () => WebAssembly.Memory
  engine_tick: (engine: Engine, current_time: number, lookahead: number, corpus: Corpus) => unknown
  Analyzer: new (sample_rate: number) => Analyzer
  Corpus: new (sample_rate: number) => Corpus
  Engine: new (sample_rate: number) => Engine
}

interface WasmState {
  // 状态
  wasm: WasmModule | null
  isLoaded: boolean
  isLoading: boolean
  error: string | null
  version: string | null
  
  // WASM 实例
  analyzer: Analyzer | null
  corpus: Corpus | null
  engine: Engine | null
  
  // Actions
  initWasm: () => Promise<void>
  testAdd: (a: number, b: number) => number | null
  initEngine: (sampleRate: number) => void
  cleanup: () => void
}

export const useWasmStore = create<WasmState>((set, get) => ({
  wasm: null,
  isLoaded: false,
  isLoading: false,
  error: null,
  version: null,
  analyzer: null,
  corpus: null,
  engine: null,

  initWasm: async () => {
    if (get().isLoaded || get().isLoading) return

    set({ isLoading: true, error: null })

    try {
      // 动态导入 WASM 模块
      const wasmModule = await import('../wasm-lib/spectral_mosaic_core.js')
      
      // 初始化 WASM
      await wasmModule.default()
      
      const version = wasmModule.version()
      
      set({ 
        wasm: wasmModule as unknown as WasmModule, 
        isLoaded: true, 
        isLoading: false,
        version,
      })
      
      console.log(`✅ WASM module loaded successfully (v${version})`)
      
      // 测试通信
      const testResult = wasmModule.add(2, 3)
      console.log(`✅ WASM communication test: add(2, 3) = ${testResult}`)
      
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Failed to load WASM'
      set({ error: errorMessage, isLoading: false })
      console.error('❌ Failed to load WASM:', err)
    }
  },

  testAdd: (a: number, b: number) => {
    const { wasm } = get()
    if (!wasm) {
      console.error('WASM not loaded')
      return null
    }
    return wasm.add(a, b)
  },

  initEngine: (sampleRate: number) => {
    const { wasm } = get()
    if (!wasm) {
      console.error('WASM not loaded')
      return
    }

    const analyzer = new wasm.Analyzer(sampleRate)
    const corpus = new wasm.Corpus(sampleRate)
    const engine = new wasm.Engine(sampleRate)

    set({ analyzer, corpus, engine })
    console.log(`✅ Engine initialized with sample rate: ${sampleRate}`)
  },

  cleanup: () => {
    const { analyzer, corpus, engine } = get()
    
    // 释放 WASM 对象
    if (analyzer) analyzer.free()
    if (corpus) corpus.free()
    if (engine) engine.free()
    
    set({ analyzer: null, corpus: null, engine: null })
    console.log('✅ WASM resources cleaned up')
  }
}))
