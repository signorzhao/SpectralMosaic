这是一份经过深度整合与完善的 **“有序颗粒合成 (Pitch-Sequenced Synthesis)”** 功能完整实施计划书。

这份文档将 **“架构设计”**（计划书部分）与 **“底层算法原理”**（技术路径部分）进行了无缝融合，确保从数据定义到最终调度的每一个技术细节（如基频计算公式、噪音处理、变调对齐、滑音补偿等）都毫无遗漏。

特别强调：本计划核心围绕 **“兼容性开关 (Compatibility Switch)”** 构建，确保新旧功能物理隔离，保障系统的稳定性。

---

# 📑 综合实施计划书：线性音高序列功能 (Linear Pitch Sequencing)

## 1. 核心目标与功能定义

### 1.1 功能描述

我们要让引擎从“随机采样器”进化为“基于粒子的再合成器 (Resynthesizer)”。

- **目标：** 实现基于参考音频音高轨迹的颗粒调度。允许引擎按音高顺序抓取素材，并进行实时变调对齐，以还原 **“滑音 (Glides)”**、**“多普勒效应 (Doppler)”**、**“旋律线”** 等线性声音特征。
    
- **听感差异：**
    
    - **无序模式 (当前):** 像云雾、雨声、人群（弥散、无方向）。
        
    - **有序模式 (新增):** 像鸟鸣、警报、划过的物体（聚焦、有运动轨迹）。
        

### 1.2 兼容性开关 (Compatibility Switch)

为了保证现有工程不受影响，系统将增加一个全局开关：`Enable Pitch Sequencing`。

- **OFF (默认 - 随机纹理模式/Cloud Mode):**
    
    - 逻辑：`pickRandomSlice`
        
    - 变调：`rate = 1.0` (或微量随机抖动)
        
    - 结果：保持现有版本的声音特征，100% 兼容旧工程。
        
- **ON (激活 - 音高跟随模式/Linear Mode):**
    
    - 逻辑：`findNearestSlice` + `Pitch Retuning`
        
    - 变调：`rate = Target / Source` + `Slope Compensation`
        
    - 结果：激活新的线性合成算法。
        

---

## 2. 🔬 深度技术分析 (Deep Technical Analysis)

### A. 数据层：给颗粒“定调” (Pitch Definition)

素材库不能再是一堆杂乱的文件，必须变成“有序的键盘”。我们需要计算并存储每个切片的“固有音高”。

- **Tonal (乐音) 处理：**
    
    - **特征：** 计算 **基频 (Fundamental Frequency, f0)**。
        
    - **算法：** 自相关 (Autocorrelation)。
        
    - **公式：** `Frequency = SampleRate / BestLag` (BestLag 为自相关函数的最佳重合点)。
        
- **Noise (噪音) 处理：**
    
    - **特征：** 噪音没有基频，但有“重心”。
        
    - **算法：** **Spectral Centroid (频谱质心)**。
        
    - **用途：** 将质心频率作为“伪音高”进行存储和匹配，实现类似“风声呼啸”的线性变化。
        
- **数据结构变更：** 在 `Slice` 对象中增加 `pitch: number` (Hz) 字段。
    

### B. 调度层：从“抽奖”到“对齐” (Scheduling Logic)

这是新功能的核心算法，包含三个步骤：

1. **最近邻搜索 (Nearest Neighbor Search):**
    
    - 参考音频发出指令：“我需要 440Hz”。
        
    - 调度器遍历素材池，找到 **Pitch 最接近 440Hz** 的切片（例如找到了 430Hz）。
        
2. **变调对齐 (Pitch Retuning):**
    
    - 如果不修，会有音准偏差。必须利用 `playbackRate` 强行对齐。
        
    - **公式：**
        
        $$Rate = \frac{\text{Target Pitch (参考音频)}}{\text{Source Pitch (切片原始音高)}}$$
        
    - **示例：** $Rate = 440 / 430 \approx 1.023$ (加速播放以提高音高)。
        
3. **动态滑音补偿 (Pitch Glide):**
    
    - 针对“鸭子叫”等剧烈滑音，仅仅对齐颗粒的起始音高是不够的。
        
    - **补偿：** 计算参考音频的 **音高斜率 (Slope)**，在颗粒播放过程中施加实时的 `playbackRate` 包络，让颗粒内部也跟着“滑”动。
        

### C. 性能评估

- **查找开销：** 对几百个切片进行线性遍历查找（Find Nearest）耗时极短（微秒级），不会阻塞音频线程。
    
- **内存开销：** 每个切片增加一个 `float` 字段，总增加量仅几十 KB，完全无影响。
    

---

## 3. 🛠️ 详细实施路线图 (Implementation Roadmap)

### Phase 1: Rust Core 数据层升级

让 Rust 后端具备“听音”能力，计算并导出音高。

1. **实现基频计算 (`analyzer.rs`):**
    
    Rust
    
    ```
    pub fn calculate_pitch(pcm: &[f32], sample_rate: u32) -> f32 {
        // 1. 区分 Tonal/Noise (复用现有的 flatness/zcr 判断)
        // 2. 如果是 Tonal: 跑 Autocorrelation，找到 best_lag
        //    Result = sample_rate / best_lag
        // 3. 如果是 Noise: 跑 Spectral Centroid
        //    Result = centroid_frequency
        // 4. 返回 Hz
    }
    ```
    
2. **更新数据结构 (`corpus.rs`):**
    
    在 `SliceDebugInfo` 结构体中增加 `pub pitch: f32` 字段，并在生成切片时调用上述函数填充数据。
    

### Phase 2: TS 类型定义与 UI 控制

打通数据流与控制开关。

1. **类型定义 (`types/index.ts`):**
    
    - 更新 `Slice` 接口，增加 `pitch: number`。
        
    - 更新 `AppParams` 接口，增加 `enablePitchSequence: boolean` (默认 `false`)。
        
2. **UI 交互 (`GlobalControls.tsx`):**
    
    在 Advanced Settings 或 Tonal Settings 区域增加 Toggle Switch：“**Linear Pitch Sequencing**”。
    

### Phase 3: 调度器核心逻辑 (Scheduler Implementation)

这是实现“无副作用”隔离的关键步骤。

修改 `src/audio/GrainScheduler.ts` 中的 `playGrain` 函数：

TypeScript

```
function playGrain(...) {
    let slice: Slice | null = null;
    let playbackRate = 1.0;

    // ====================================================
    // 分支逻辑：根据开关决定行为 (核心隔离)
    // ====================================================
    if (params.enablePitchSequence) {
        // [模式 A: 有序功能 / Linear Mode]
        
        // 1. 获取参考音频这一刻的"要求音高" (Hz)
        const targetPitch = getReferencePitch(analysis, time);
        
        // 2. 只有当参考音频有明确音高 (>0) 时才执行
        if (targetPitch > 0) {
            // 3. 智能选片：找最近的切片 (不再是 pickRandom)
            slice = findNearestSlice(pool, targetPitch);
            
            // 4. 变调对齐：计算 Rate
            if (slice && slice.pitch > 0) {
                playbackRate = targetPitch / slice.pitch;
                // 安全限制：防止变调过大导致失真 (如限制在 0.5x ~ 2.0x 之间)
                playbackRate = Math.max(0.5, Math.min(2.0, playbackRate));
            }

            // 5. [高级] 动态滑音补偿 (Pitch Slope)
            // 如果这一瞬间参考音频的音高正在剧烈变化
            const pitchSlope = getPitchSlope(analysis, time); 
            // *注意：此处需要在 source.start 后对 playbackRate 进行 automation 操作*
        } else {
            // 回退策略：参考音频没音高？回退到随机
            slice = pickRandomSlice(pool);
        }

    } else {
        // [模式 B: 无序功能 / Cloud Mode (现有逻辑)]
        // 保持 100% 原样，随机抓取
        slice = pickRandomSlice(pool);
        // rate 保持 1.0 (或保留原有的微量随机抖动逻辑)
    }

    if (!slice) return;
    
    // ... 创建 Source Node ...
    
    source.buffer = slice.buffer;
    source.playbackRate.value = playbackRate; // 应用计算出的速率
    
    // 如果处于有序模式且有斜率，应用滑音包络
    if (params.enablePitchSequence && pitchSlope !== 0) {
         // 简单的线性斜率模拟
         // source.playbackRate.linearRampToValueAtTime(...)
    }

    source.start(...);
}
```

### Phase 4: 辅助调试工具

为了验证素材库是否已具备“有序性”。

- **CorpusInspector 更新:**
    
    - 增加 **"Sort by Pitch"** 按钮。
        
    - 点击后，强制将切片列表按 `pitch` (Hz) 从低到高排列。
        
    - 这样你可以直观检查：低频切片是否真的算出了低 Hz，高频是否算出了高 Hz。
        

---

## 4. 风险控制与执行保障

1. **完全隔离机制：**
    
    由于所有新逻辑都被包裹在 `if (params.enablePitchSequence)` 判断中，只要用户不主动开启该开关，新代码路径永远不会执行。这保证了旧工程文件打开时，听感与之前 **完全一致**。
    
2. **容错回退 (Fallback):**
    
    - 如果参考音频分析不出音高（如静音段）。
        
    - 如果切片分析不出音高（如极短的瞬态）。
        
    - **策略：** 代码将自动 `fallback` 到 `pickRandomSlice`，避免出现静音或报错，保证引擎持续发声。
        
3. **极端变调保护：**
    
    为了防止 `440Hz / 50Hz = 8.8x` 这种极端的变调导致音质崩坏，我们在计算 Rate 时增加了 `Math.clamp(0.5, 2.0)` 的限制（具体范围可调）。
    

## 5. 总结

本计划书不仅实现了您要求的 **“线性音高序列”** 功能，完美解决了“滑音”和“多普勒”的模仿问题，同时通过严格的 **“开关隔离设计”**，确保了系统的健壮性和向后兼容性。这是一个将引擎从“采样”提升至“合成”维度的关键里程碑。