

---


**项目核心：** 利用 Rust (WASM) 的高性能进行 FFT 分析、瞬态检测与调度决策，利用 Web Audio API (JS) 进行最终的声音渲染。

**开发周期预估：** 4-6 周 (MVP)

---

## 🛠️ Phase 0: 基建与环境 (Infrastructure)

**目标：** 打通 JS 与 Rust 的“任督二脉”，确保数据能互通。

1. **初始化 Monorepo:**
    
    - 创建前端: `npm create vite@latest spectral-mosaic -- --template react-ts`
        
    - 创建 Rust lib: `cargo new --lib core`
        
2. **配置构建链:**
    
    - Rust 端: 配置 `Cargo.toml` (添加 `wasm-bindgen`, `crate-type = ["cdylib"]`).
        
    - 前端: 安装 `vite-plugin-wasm` 和 `vite-plugin-top-level-await`.
        
    - **验证:** 写一个 Rust 函数 `pub fn add(a: i32, b: i32) -> i32`，在 React 组件里成功调用它。
        
3. **状态管理:**
    
    - 配置 Zustand Store，准备用于存储 `WasmInstance` 和 `AudioContext`。
        

---

## 📅 Phase 1: 鹰眼分析系统 (The Rust Analyzer)

**目标：** 让 Rust 接管所有的数学运算，不再让 JS 算 FFT。

1. **数据传输层:**
    
    - 实现 JS `Float32Array` 到 Rust `Vec<f32>` 的内存拷贝（或 SharedArrayBuffer）。
        
2. **Rust 算法实现 (`core/analyzer.rs`):**
    
    - **RMS 计算:** 实现滑动窗口 RMS。
        
    - **FFT 频谱:** 引入 `rustfft` crate。
        
    - **频段能量:** 实现三个简单的 IIR 滤波器或频域掩码，提取 Low/Mid/High 能量值。
        
    - **瞬态检测:** 实现简单的能量导数算法 (Energy Derivative)，标记 `is_impact`。
        
3. **可视化对接:**
    
    - Rust 返回结构化数据 `AnalysisResult` (包含热力图数据)。
        
    - React 使用 Canvas 绘制热力图。
        

---

## 📅 Phase 2: 智能切片与矩阵 (The Rust Corpus)

**目标：** 利用 Rust 的安全性管理复杂的切片索引。

1. **Gate Detection (Rust):**
    
    - 遍历长音频数组，根据阈值 (-40dB) 记录 `Start` 和 `End` 索引。
        
    - **关键:** 实现“零拷贝”，只存索引 `struct Slice { start: usize, len: usize, ... }`。
        
2. **特征提取:**
    
    - 对每个切片计算 **Spectral Centroid** (区分 Low/Mid/High).
        
    - 对每个切片计算 **Zero-Crossing Variance** (区分 Noise/Tonal).
        
3. **矩阵分箱:**
    
    - Rust 内部维护 `HashMap<Category, Vec<Slice>>`。
        
    - JS 端只获取切片的元数据用于 UI 显示（多少个点，什么颜色）。
        

---

## 📅 Phase 3: 调度大脑 (The Rust Scheduler)

**目标：** 核心逻辑迁移。JS 变为“傀儡”，Rust 变为“指挥官”。

1. **状态机 (`core/engine.rs`):**
    
    - 实现 `tick(playback_time: f64)` 函数。
        
2. **决策逻辑:**
    
    - **瞬态模式 (Impact Mode):** 检测到参考音频有 Impact -> 生成 "Impact Routine" 指令 (Kick+Bass逻辑)。
        
    - **纹理模式 (Texture Mode):** 检测 Low/High 能量 -> 生成 "Layering" 指令。
        
3. **指令系统 (Instruction Set):**
    
    - 定义 Rust 到 JS 的通信协议 (JSON):
        
        JSON
        
        ```
        { "action": "spawn_grain", "slice_id": 42, "gain": 0.8, "pitch": 1.05, "filter": "highpass" }
        ```
        

---

## 📅 Phase 4: 渲染执行手 (The JS Renderer)

**目标：** 听话地执行 Rust 的指令。

1. **Audio Pool:**
    
    - JS 端预加载所有 AudioBuffer。
        
2. **指令解析器:**
    
    - 在 `useFrame` 或 `requestAnimationFrame` 中调用 Rust `tick()`。
        
    - 解析返回的 JSON。
        
3. **节点图构建:**
    
    - 收到 `spawn_grain` -> `ctx.createBufferSource()` -> `ctx.createBiquadFilter()` -> `ctx.createGain()` -> `connect` -> `start()`.
        
    - 实现“源滤波”：根据指令自动串联 HPF/LPF。
        
    - 实现“瞬态重塑”：根据指令应用 Pitch Envelope。
        

---

### 💡 给你的开发小贴士 (Rust Tips)

1. **Cargo.toml 依赖:**
    
    Ini, TOML
    
    ```
    [dependencies]
    wasm-bindgen = "0.2"
    rustfft = "6.1"
    serde = { version = "1.0", features = ["derive"] }
    serde-wasm-bindgen = "0.4"
    rand = "0.8"
    getrandom = { version = "0.2", features = ["js"] } # 必做：开启 js 特性才能在 WASM 用随机数
    ```
    
2. **不要在 Rust 里存 AudioBuffer:**
    
    Rust 的 WASM 内存和 JS 的 AudioContext 内存是隔离的。
    
    - **正确做法:** Rust 只存 `slice_id` (整数)。
        
    - **JS 做法:** JS 维护一个 Map: `Map<id, AudioBuffer>`。Rust 告诉 JS "播放 ID 为 5 的切片"，JS 去 Map 里找 Buffer 播放。这能避免巨大的内存开销。
        
