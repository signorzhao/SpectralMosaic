
---

# 🦀 SpectralMosaic (Rust MVP) 深度执行手册

**项目代号:** SpectralMosaic

**核心架构:** Rust (WASM) + React (TypeScript) + Web Audio API

**目标:** 构建一个基于物理模型和声学特征的程序化音频构建引擎。

---

## 📅 Phase 0: 基础设施搭建 (Infrastructure)

**目标:** 建立双核通信环境，确保 Rust 和 JS 能互相传递复杂数据。

### 0.1 项目初始化

- **Monorepo 结构:**
    
    Plaintext
    
    ```
    spectral-mosaic/
    ├── core/                   # [RUST] 算法核心
    │   ├── src/lib.rs          # WASM 导出入口
    │   └── Cargo.toml          # 依赖配置
    ├── src/                    # [REACT] UI 与 渲染
    │   ├── audio/              # Web Audio 渲染器
    │   ├── components/         # React 组件
    │   └── store/              # Zustand 状态
    ├── package.json
    ├── vite.config.ts          # 需配置 WASM 插件
    └── tsconfig.json
    ```
    

### 0.2 Rust 依赖配置 (`core/Cargo.toml`)

Ini, TOML

```
[lib]
crate-type = ["cdylib"]

[dependencies]
wasm-bindgen = "0.2"
rustfft = "6.1"
serde = { version = "1.0", features = ["derive"] }
serde-wasm-bindgen = "0.4"
getrandom = { version = "0.2", features = ["js"] } # 必须开启 js 特性
console_error_panic_hook = "0.1"
```

### 0.3 状态管理设计 (`src/store/engineStore.ts`)

- 使用 Zustand 创建全局 Store，但 **不存储** 音频大文件（避免 React 渲染卡顿）。
    
- **State:**
    
    - `wasmReady: boolean`
        
    - `isPlaying: boolean`
        
    - `analyzerData: AnalysisResult | null` (Rust 返回的轻量级分析结果)
        
    - `matrixStats: { lowNoise: number, lowTonal: number, ... }` (用于 UI 显示数量)
        

---

## 📅 Phase 1: 鹰眼分析系统 (The Rust Analyzer)

**目标:** 将 JS 传来的原始 PCM 数据转换为 Rust 可理解的声学特征。

### 1.1 数据结构定义 (`core/src/analyzer.rs`)

Rust

```
#[derive(Serialize)]
pub struct AnalysisResult {
    pub low_energy: Vec<f32>,     // 降采样后的能量曲线 (用于绘图)
    pub mid_energy: Vec<f32>,
    pub high_energy: Vec<f32>,
    pub impact_indices: Vec<usize>, // 瞬态点的采样索引
    pub tonality_score: f32,      // 0.0 (Noise) -> 1.0 (Tonal)
}
```

### 1.2 核心算法实现

1. **分频 RMS (Spectral Banding):**
    
    - **输入:** `&[f32]` (原始 PCM)
        
    - **算法:** 使用 FFT (`rustfft`) 将时域信号转为频域。
        
    - **分桶:**
        
        - `Low`: Sum(0Hz - 250Hz bins)
            
        - `Mid`: Sum(250Hz - 4000Hz bins)
            
        - `High`: Sum(4000Hz+ bins)
            
    - **优化:** 为了 UI 绘图，不需要每帧都存，建议每 512 个采样点存一个平均值 (Downsampling)。
        
2. **瞬态检测 (Simple Impact Detector):**
    
    - **逻辑:** 计算全频段 RMS 的**一阶导数** (Derivative)。
        
    - **判定:** 当 `RMS[t] - RMS[t-1] > Threshold (e.g. 0.1)` 且 `RMS[t] > SilenceGate` 时，标记为 Impact。
        
    - **去抖动 (Debounce):** 两个 Impact 之间至少间隔 100ms，避免连续误判。
        
3. **调性分析 (Zero-Crossing Variance):**
    
    - **逻辑:** 遍历 PCM，计算每 1024 个采样点的过零率 (ZCR)。
        
    - **结果:** 计算所有 ZCR 的**方差 (Variance)**。
        
        - 方差低 -> 周期性强 -> Tonal
            
        - 方差高 -> 随机性强 -> Noise
            

---

## 📅 Phase 2: 智能切片与矩阵 (The Rust Corpus)

**目标:** 管理素材库，建立 2x3 的分类矩阵。

### 2.1 切片对象 (`core/src/corpus.rs`)

Rust

```
#[derive(Clone, Copy)] // 轻量级，只存索引
pub struct Slice {
    pub id: u32,
    pub start_idx: usize,
    pub len_idx: usize,
    pub centroid: f32,
    pub is_tonal: bool,
}

pub enum Category {
    LowNoise, LowTonal,
    MidNoise, MidTonal,
    HighNoise, HighTonal
}
```

### 2.2 自动切片算法 (Gate Detection)

1. **输入:** 长音频 PCM `&[f32]`。
    
2. **Gate 逻辑:**
    
    - 维护一个状态机：`State::Silence` -> `State::Recording`。
        
    - `Threshold`: -40dB (可配置)。
        
    - `HoldTime`: 200ms (低于阈值后，继续录制 200ms 以保留尾音)。
        
3. **分类逻辑 (Binning):**
    
    - 对切出来的片段再次运行 Phase 1 的 FFT 和 ZCR 算法。
        
    - 根据 `Centroid` 决定 Low/Mid/High。
        
    - 根据 `ZCR Variance` 决定 Noise/Tonal。
        
4. **存储:** 存入 `HashMap<Category, Vec<Slice>>`。
    

---

## 📅 Phase 3: 调度大脑 (The Scheduler Brain)

**目标:** Rust 的核心，每帧运行一次，决定发什么声音。

### 3.1 调度器状态机 (`core/src/scheduler.rs`)

Rust

```
pub struct Scheduler {
    last_impact_time: f64,
    lookahead_window: f64, // e.g. 0.1s
}

// 输出给 JS 的指令
#[derive(Serialize)]
pub struct Instruction {
    pub action: String, // "spawn", "filter_update"
    pub slice_id: u32,
    pub start_time: f64, // 绝对时间 (AudioContext.currentTime)
    pub duration: f64,
    pub pitch: f32,
    pub gain: f32,
    pub filters: FilterConfig // { hp_freq: 0, lp_freq: 20000 }
}
```

### 3.2 `tick` 函数逻辑 (每帧调用)

**输入:** `current_time` (JS 传来的 AudioContext 时间)

1. **查询参考音频:** 获取 `current_time` 到 `current_time + lookahead` 期间的 RMS 和 Impact 数据。
    
2. **分支 A: 瞬态重塑模式 (Impact Mode)**
    
    - _条件:_ 检测到 `Impact` 标记。
        
    - _动作 1 (Click):_ 从 `HighNoise` 池抓取素材。
        
        - `duration`: 强制 0.03s。
            
        - `gain`: Boost +3dB。
            
    - _动作 2 (Body):_ 从 `LowNoise` 或 `LowTonal` 池抓取素材。
        
        - `pitch`: 设置为从 2.0 滑落到 1.0 的包络参数。
            
3. **分支 B: 纹理铺底模式 (Texture Mode)**
    
    - _条件:_ `Low/Mid/High` 能量 > 0。
        
    - _动作:_ 根据能量值决定触发密度。
        
    - _源滤波:_
        
        - High 池出的指令，附带 `hp_freq: 4000`。
            
        - Low 池出的指令，附带 `lp_freq: 250`。
            
    - _调性混合:_
        
        - 读取 UI 参数 `TonalMix` (0.0 - 1.0)。
            
        - 生成随机数 `rng`。如果 `rng < TonalMix`，强制从 Tonal 池取材。
            

---

## 📅 Phase 4: 渲染执行手 (The JS Renderer)

**目标:** 忠实执行 Rust 的 JSON 指令。

### 4.1 音频池管理 (`src/audio/AudioPool.ts`)

- `Map<number, AudioBuffer>`: 键是 `slice_id`，值是解码后的音频数据。
    
- Rust 只传 ID，JS 负责查表播放。
    

### 4.2 调度循环 (`src/audio/SchedulerLoop.ts`)

- **不要只用 RAF!**
    
- 使用 `setInterval` (例如 25ms) + `requestAnimationFrame` 双重保障。
    
- **Lookahead 机制:**
    
    - 调用 Rust: `engine.tick(ctx.currentTime + 0.1)` (预读 100ms)。
        
    - JS 收到指令后，执行 `source.start(instruction.start_time)`。
        
    - _优势:_ 即使 JS 线程卡顿 50ms，音频队列里还有 50ms 缓冲，不会爆音。
        

### 4.3 节点图构建 (Node Graph)

对于每一个 `spawn` 指令：

JavaScript

```
Source(Buffer) 
  --> Gain(Envelope) 
  --> BiquadFilter(Source Filter) 
  --> StereoPanner(Random) 
  --> MixBus
```

- **Pitch Envelope:** 如果指令包含 pitch 变化，使用 `source.playbackRate.exponentialRampToValueAtTime(...)`。
    

---

## 📅 Phase 5: UI 与可视化 (The Interface)

### 5.1 热力图绘制 (`Visualizer.tsx`)

- 从 Rust 内存直接读取 `AnalysisResult` 的指针。
    
- 使用 `Uint8Array` 视图包装 Rust 内存。
    
- Canvas 操作:
    
    - `ctx.fillStyle = rgba(low, mid, high, 1.0)`
        
    - 在瞬态索引位置画垂直黄线。
        

### 5.2 矩阵控制面板 (`MatrixControls.tsx`)

- 显示 6 个 Pool 的状态 (Slice 数量)。
    
- 实现拖拽上传区域 (Dropzone)。
    
- 绑定 Zustand 中的 `impactBoost`, `tonalMix`, `density` 参数传给 Rust。
    

---

## 📊 系统蓝图 (Mermaid Update)

你可以直接复制以下代码生成架构图：

代码段

```
graph TD
    subgraph Rust_Core [Rust WASM Core]
        Analyzer[Analyzer<br/>FFT/RMS/ZCR]
        Corpus[Corpus<br/>HashMap Matrix]
        Scheduler[Scheduler<br/>Lookahead Logic]
        
        Analyzer -->|1. Slice Data| Corpus
        Analyzer -->|2. Analysis Result| Scheduler
        Corpus -->|3. Slice Info| Scheduler
    end

    subgraph React_UI [React Frontend]
        Canvas[Canvas Visualizer]
        Controls[Matrix Controls]
        AudioLoop[Audio Loop<br/>SetInterval + RAF]
    end

    subgraph Web_Audio [Web Audio API]
        Pool[AudioBuffer Map]
        Renderer[Node Graph Generator]
    end

    %% Data Flow
    Controls -->|Params| Scheduler
    AudioLoop -->|ctx.currentTime| Scheduler
    
    Scheduler -->|JSON Instructions| Renderer
    Renderer -->|Get Buffer| Pool
    Renderer -->|Connect Nodes| ctx[AudioContext]
    
    Analyzer -.->|Shared Memory| Canvas
```

---
