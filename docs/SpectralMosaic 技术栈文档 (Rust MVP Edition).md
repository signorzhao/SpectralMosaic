

## 1. 核心架构概述 (Architecture Overview)

本项目采用 **"Hybrid Compute / Thin Client"** 架构。

- **Rust (WASM):** 负责所有 CPU 密集型任务（DSP 分析、数学运算、调度决策、状态管理）。它是“大脑”。
    
- **React (TS):** 负责 UI 渲染、文件 I/O 和 Web Audio API 的节点连接。它是“手脚”和“皮肤”。
    
- **通信:** 通过 Shared Memory（大块音频数据）和 JSON 指令（控制信号）进行交互。
    

---

## 2. 前端宿主层 (The Host: Frontend)

这部分负责与用户交互，并将浏览器能力暴露给 Rust。

|**模块**|**技术选型**|**版本/备注**|**核心理由**|
|---|---|---|---|
|**构建工具**|**Vite**|5.x|极速热更新，社区插件 (`vite-plugin-wasm`) 对 WASM 支持最好，配置最简单。|
|**UI 框架**|**React**|18+|生态成熟。利用 `useEffect` 管理音频上下文生命周期，`useRef` 保持 WASM 实例引用。|
|**语言**|**TypeScript**|5.x|**必须项**。用于定义 JS 与 Rust 交互的接口（Interface），避免数据类型传错导致 WASM 崩溃。|
|**样式方案**|**Tailwind CSS**|3.4+|快速构建深色模式（Dark Mode）的专业音频软件界面，无需手写 CSS 文件。|
|**状态管理**|**Zustand**|4.5+|**关键选型**。比 Redux 轻量，且支持**在 React 组件之外**（如音频循环中）直接访问和修改状态。|
|**可视化**|**HTML5 Canvas**|原生|性能最高。用于绘制高帧率（60fps）的频谱热力图，React 的 DOM 操作无法满足此性能需求。|
|**音频渲染**|**Web Audio API**|原生|不使用 Tone.js 或 Howler。我们需要直接操作 `AudioBufferSourceNode` 和 `BiquadFilterNode` 以实现 Rust 下发的精细指令。|

---

## 3. 核心计算层 (The Core: Rust & WASM)

这部分负责所有逻辑判断和信号处理，编译为 `.wasm` 文件运行在浏览器主线程（或 Worker）。

|**模块**|**Crate (库)**|**用途与理由**|
|---|---|---|
|**互操作桥梁**|**wasm-bindgen**|**核心依赖**。它负责生成 JS <-> Rust 的胶水代码，让我们能在 JS 里调用 `rust_function()`。|
|**频谱分析**|**rustfft**|高性能 FFT 库。这是项目的核心引擎，比 JS 手写的 FFT 快得多，用于提取 Low/Mid/High 能量。|
|**序列化**|**serde**<br><br>  <br><br>**serde-wasm-bindgen**|用于将 Rust 的结构体（如调度指令、切片信息）直接转换为 JS 对象（JSON）。|
|**随机数**|**rand**<br><br>  <br><br>**getrandom** (js feature)|用于颗粒合成的“随机选材”和“音高抖动”。注意必须开启 `js` feature 才能在浏览器环境使用。|
|**调试**|**console_error_panic_hook**<br><br>  <br><br>**web-sys**|**必装**。它能将 Rust 的 panic 错误栈打印到 Chrome 控制台，否则报错只是 `unreachable`，无法调试。|
|**数学运算**|(Standard Library)|MVP 阶段主要用 `Vec<f32>` 和原生 `f32` 运算即可，暂时不需要重型的 `nalgebra`。|

---

## 4. 数据交互协议 (Data Protocol)

为了保证性能，我们对不同类型的数据采用不同的传输策略。

### A. 音频大文件 (JS -> Rust)

- **策略:** **内存拷贝 (Memory Copy)** 或 **指针传递**。
    
- **流程:**
    
    1. JS 解码得到 `Float32Array`。
        
    2. Rust 暴露一个 `alloc(size)` 函数申请内存。
        
    3. JS 将数据写入 Rust 的内存空间。
        
    4. Rust 进行分析（零拷贝切片），只存索引。
        

### B. 控制指令 (Rust -> JS)

- **策略:** **JSON 序列化**。
    
- **频率:** 每帧 (16ms) 一次。
    
- **内容:**
    
    Rust
    
    ```
    // Rust 结构体
    #[derive(Serialize)]
    pub struct Instruction {
        pub action: String, // "play", "stop"
        pub slice_id: u32,
        pub start_offset: f32,
        pub playback_rate: f32,
        pub gain: f32,
        pub filter_mode: Option<String> // "lowpass", "highpass"
    }
    ```
    

### C. 可视化数据 (Rust -> JS)

- **策略:** **直接视图 (Direct View)**。
    
- **流程:** Rust 暴露一个指向 `analysis_buffer` 的指针，JS 直接通过 `new Uint8Array(memory.buffer, ptr, len)` 读取并画在 Canvas 上。这是最快的做法。
    

---

## 5. 开发环境与工具链 (DevOps)

### IDE 设置

- **VS Code** (推荐)
    
- 插件:
    
    - **rust-analyzer**: Rust 开发必备，提供极强的代码补全和类型检查。
        
    - **ESLint / Prettier**: 前端代码规范。
        
    - **Tailwind CSS IntelliSense**: 样式提示。
        

### 构建命令

我们将通过 `package.json` 串联两个世界的构建：

JSON

```
"scripts": {
  "dev": "vite",                   // 启动前端开发服务器
  "build:wasm": "wasm-pack build --target web --out-dir ./src/wasm-lib core", // 编译 Rust
  "build": "npm run build:wasm && tsc && vite build" // 完整构建
}
```

---

## 6. 目录结构规划 (Monorepo)

Plaintext

```
spectral-mosaic/
├── core/                     # [RUST] 核心算法目录
│   ├── src/
│   │   ├── lib.rs            # WASM 入口，暴露接口
│   │   ├── analyzer.rs       # FFT, RMS, 瞬态检测逻辑
│   │   ├── corpus.rs         # 素材库管理, 切片逻辑
│   │   ├── engine.rs         # 调度器, 状态机 Tick
│   │   └── utils.rs          # Panic Hook 等工具
│   └── Cargo.toml            # Rust 依赖配置
│
├── src/                      # [REACT] 前端目录
│   ├── components/           # UI 组件 (Visualizer, Controls)
│   ├── store/                # Zustand Store (状态管理)
│   ├── audio/                # Web Audio API 封装 (Renderer)
│   ├── wasm-lib/             # wasm-pack 编译输出的产物 (自动生成)
│   ├── App.tsx
│   └── main.tsx
│
├── public/                   # 静态资源
├── package.json              # 项目配置
├── tsconfig.json             # TS 配置
├── vite.config.ts            # Vite 配置 (需加载 wasm 插件)
└── README.md
```

---

## 7. 潜在风险与对策

1. **WASM 内存泄漏:**
    
    - _风险:_ Rust 对象在 JS 端不释放。
        
    - _对策:_ 在 Rust struct 上实现 `Drop` trait，并在 JS 组件卸载 (`useEffect return`) 时显式调用 `.free()`。
        
2. **音频线程阻塞:**
    
    - _风险:_ FFT 计算如果太慢，会卡住主线程 UI。
        
    - _对策:_ MVP 阶段音频短，通常没事。如果卡顿，后期将 Rust 逻辑移入 **Web Worker**，通过 `postMessage` 通信（架构微调即可）。
        
3. **随机性同步:**
    
    - _风险:_ `rand` crate 在 WASM 下需要浏览器支持。
        
    - _对策:_ 确保 `Cargo.toml` 中 `getrandom` 开启了 `js` feature。
        

这份文档是你的行动指南。现在，你可以按照目录结构开始创建文件夹了！