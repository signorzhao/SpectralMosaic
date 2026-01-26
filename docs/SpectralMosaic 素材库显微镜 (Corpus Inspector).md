这是一份完整的 **“素材显微镜 (Corpus Inspector)”** 测试实现计划书。

这份计划的目标非常单一：**不涉及任何合成算法，只验证 Rust 的“切片”和“分类”是否正确。**

---

# 🔬 计划书：SpectralMosaic 素材库显微镜 (Corpus Inspector)

## 🎯 目标

构建一个独立的可视化调试面板，用于：

1. **听湿看干：** 直接试听 Rust 切出来的每一个切片（Raw Audio）。
    
2. **验证分类：** 检查 Tonal（乐音）是否混入了噪音，Noise（噪音）是否切断了乐音。
    
3. **检查碎片：** 红灯警示所有小于 500ms 的 Tonal 切片和小于 50ms 的 Noise 切片。
    
4. **检查爆音：** 确认切片首尾是否有 Zero-crossing 问题。
    

---

## 📅 Phase A: Rust Core 改造 (数据暴露)

我们需要让 Rust 吐出它内部的决策数据，而不仅仅是切片 ID。

### A.1 定义调试数据结构 (`core/src/corpus.rs`)

在 `corpus.rs` 顶部添加序列化结构体。我们需要知道切片的**物理属性**和**声学特征**。

Rust

```
use serde::{Serialize};

#[derive(Serialize, Clone)]
pub struct SliceDebugInfo {
    pub id: u32,
    pub source_id: u32,       // 属于哪个原始文件
    pub start_time: f32,      // 秒
    pub duration: f32,        // 秒
    pub band: String,         // "low", "mid", "high"
    pub tonality: String,     // "tonal", "noise"
    pub centroid: f32,        // 频谱质心 (用于验证频段)
    pub flatness: f32,        // 频谱平坦度 (用于验证分类)
    pub rms: f32,             // 平均能量
}
```

### A.2 实现导出接口 (`core/src/lib.rs`)

暴露一个函数给 JS，一次性把所有切片信息倒出来。

Rust

```
#[wasm_bindgen]
impl Engine {
    // ... 原有代码 ...

    /// 🔍 [DEBUG] 获取所有切片的详细调试信息
    pub fn get_corpus_debug_info(&self) -> JsValue {
        let mut debug_list: Vec<SliceDebugInfo> = Vec::new();
        
        // 遍历 Corpus 里的所有分类池
        // 注意：你需要修改 corpus.rs 里的结构以支持遍历，或者手动把 6 个池子加进去
        // 这里假设 corpus 有一个方法 get_all_slices() 或者直接访问
        
        // 示例伪代码：
        // debug_list.extend(self.corpus.low_noise.iter().map(|s| s.to_debug("low", "noise")));
        // debug_list.extend(self.corpus.low_tonal.iter().map(|s| s.to_debug("low", "tonal")));
        // ... 重复 6 次 ...

        serde_wasm_bindgen::to_value(&debug_list).unwrap()
    }
}
```

---

## 📅 Phase B: 前端组件开发 (显微镜面板)

### B.1 创建组件 (`src/components/CorpusInspector.tsx`)

这个组件将替代原本的 `Controls` 或 `Visualizer`，作为我们目前的“主界面”。

TypeScript

```
import React, { useState, useEffect, useCallback } from 'react';
import { AudioPool } from '../audio/AudioPool';

// 对应 Rust 的结构体
interface SliceDebugInfo {
  id: number;
  source_id: number;
  start_time: number;
  duration: number;
  band: 'low' | 'mid' | 'high';
  tonality: 'tonal' | 'noise';
  centroid: number;
  flatness: number;
}

interface Props {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  engine: any;
  audioPool: AudioPool;
}

export const CorpusInspector: React.FC<Props> = ({ engine, audioPool }) => {
  const [slices, setSlices] = useState<SliceDebugInfo[]>([]);
  const [playingId, setPlayingId] = useState<number | null>(null);

  // 🔄 刷新数据 (当用户上传新文件后点击)
  const refreshData = useCallback(() => {
    if (!engine) return;
    try {
      const data = engine.get_corpus_debug_info();
      // 按时长降序排列，方便看短切片
      setSlices(data.sort((a: SliceDebugInfo, b: SliceDebugInfo) => b.duration - a.duration));
    } catch (e) {
      console.error("Failed to fetch debug info:", e);
    }
  }, [engine]);

  // ▶️ 核心：播放原始切片
  const playSlice = async (slice: SliceDebugInfo) => {
    if (!audioPool) return;
    
    // 1. 获取原始大文件的 buffer
    // 注意：这里我们需要 AudioPool 提供一个 getSourceBuffer(sourceId) 的方法
    // 假设 AudioPool 里有 this.sources.get(id).buffer
    const sourceBuffer = audioPool.getSourceBuffer(slice.source_id); 
    if (!sourceBuffer) {
      console.error("Source buffer not found for ID:", slice.source_id);
      return;
    }

    const ctx = audioPool.audioContext;
    
    // 2. 创建 SourceNode
    const source = ctx.createBufferSource();
    source.buffer = sourceBuffer;

    // 3. 直接连接到输出 (无任何处理！)
    source.connect(ctx.destination);

    // 4. 精确播放切片段落
    // source.start(when, offset, duration)
    source.start(0, slice.start_time, slice.duration);
    
    setPlayingId(slice.id);
    source.onended = () => setPlayingId(null);
  };

  // 🎨 渲染单个分类的列表
  const renderList = (band: string, tonality: string) => {
    const list = slices.filter(s => s.band === band && s.tonality === tonality);
    
    return (
      <div className="flex-1 min-w-[150px] bg-gray-900 border-r border-gray-700 flex flex-col">
        <div className="p-2 border-b border-gray-700 font-bold text-xs uppercase text-gray-400 bg-gray-800">
          {band} {tonality} <span className="text-white">({list.length})</span>
        </div>
        <div className="overflow-y-auto flex-1 p-1 space-y-1">
          {list.map(s => {
            // 🚨 警告逻辑：Tonal < 0.5s 或 Noise < 0.05s
            const isTooShort = tonality === 'tonal' ? s.duration < 0.5 : s.duration < 0.05;
            
            return (
              <div 
                key={s.id}
                onClick={() => playSlice(s)}
                className={`
                  text-[10px] p-2 rounded cursor-pointer transition-colors relative
                  ${playingId === s.id ? 'bg-green-600 text-white' : 'bg-gray-800 text-gray-300 hover:bg-gray-700'}
                  ${isTooShort ? 'border border-red-500' : ''}
                `}
              >
                <div className="flex justify-between">
                  <span>ID: {s.id}</span>
                  <span className={isTooShort ? 'text-red-400 font-bold' : 'text-gray-500'}>
                    {(s.duration * 1000).toFixed(0)}ms
                  </span>
                </div>
                <div className="flex justify-between mt-1 text-gray-500">
                  <span>Flat: {s.flatness.toFixed(2)}</span>
                  {/* 可视化长度条 */}
                  <div className="w-12 h-1 bg-gray-600 mt-1 rounded-full overflow-hidden">
                    <div 
                      className="h-full bg-blue-400" 
                      style={{ width: `${Math.min(s.duration * 50, 100)}%` }} 
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div className="fixed bottom-0 left-0 right-0 h-[400px] bg-black border-t border-gray-600 shadow-2xl z-50 flex flex-col font-mono">
      <div className="h-10 bg-gray-800 flex items-center px-4 justify-between">
        <h3 className="text-white font-bold">🔬 Corpus Inspector</h3>
        <button 
          onClick={refreshData}
          className="px-3 py-1 bg-blue-600 hover:bg-blue-500 text-white text-xs rounded"
        >
          REFRESH SLICES
        </button>
      </div>
      <div className="flex-1 flex overflow-x-auto">
        {renderList('low', 'noise')}
        {renderList('low', 'tonal')}
        {renderList('mid', 'noise')}
        {renderList('mid', 'tonal')}
        {renderList('high', 'noise')}
        {renderList('high', 'tonal')}
      </div>
    </div>
  );
};
```

### B.2 集成到 `App.tsx`

在你的主界面底部直接挂载这个组件：

TypeScript

```
// App.tsx
// ...
{engineReady && (
  <CorpusInspector engine={engineRef.current} audioPool={audioPoolRef.current} />
)}
```

---

## 📅 Phase C: 测试执行流程 (Standard Operating Procedure)

请严格按照以下步骤进行“听测”，并记录结果。

### 🧪 实验 1: 纯净 Tonal 测试

1. **输入素材:** 找一段干净的钢琴独奏 (Sustain Pedal 踩下的长音) 或合成器 Pad，时长约 5-10 秒。
    
2. **操作:** 拖入 App，点击 Inspector 的 `Refresh`。
    
3. **检查点:**
    
    - **分类:** 是否全部（或 90%）都在 `Tonal` 列？如果很多在 `Noise`，说明 Flatness 阈值太低。
        
    - **完整性:** 是否有很多红色边框的切片 (<500ms)？如果有，说明 Gate Release 太短，钢琴的长音尾巴被切断了。
        
    - **听感:** 点击最长的那个 Tonal 切片，听起来是否平稳？首尾有没有“咔哒”？
        

### 🧪 实验 2: 纯净 Noise 测试

1. **输入素材:** 录一段持续的“嘶嘶”声 (White Noise) 或风声。
    
2. **操作:** 拖入 App，刷新。
    
3. **检查点:**
    
    - **分类:** 必须 100% 在 `Noise` 列。如果在 Tonal 列，说明分类算法彻底失效。
        
    - **时长:** Noise 应该被识别为 1-2 个巨大的长切片，还是几十个碎切片？我们希望是长切片。
        

### 🧪 实验 3: 混合素材测试 (地狱难度)

1. **输入素材:** 一段带有混响的 Drum Loop，或者一段失真吉他 (Distortion Guitar)。
    
2. **操作:** 拖入 App，刷新。
    
3. **检查点:**
    
    - **失真吉他:** 这是最难的。它既平坦 (像 Noise) 又有音高 (像 Tonal)。
        
    - **决策:** 你需要决定这种素材归谁。如果归入 Tonal，听起来是否稳定？如果归入 Noise，听起来是否太碎？
        

---

## 📅 Phase D: 调试与参数修正指南

根据测试结果，你需要去 Rust 代码里调整这几个核心参数：

|**症状 (Symptom)**|**调整方向 (Rust Core)**|
|---|---|
|**钢琴被切成无数小段**|增加 Gate 的 `hold_time` (例如从 200ms -> 500ms)。|
|**钢琴长音被归类为 Noise**|调高 `flatness_threshold` (例如从 0.2 -> 0.3)。|
|**风声被归类为 Tonal**|调低 `flatness_threshold` (例如从 0.2 -> 0.15)。|
|**Tonal 切片首尾有爆音**|在 Rust `extract_slice` 时不做处理，但在 React 播放时，`source.start` 之后立即加 10ms Fade In/Out。|
|**Noise 切片太多太碎**|在 Gate 逻辑里，如果两个 Noise 切片间隔小于 100ms，强制合并它们。|

这个计划书是你现在的**最高优先级任务**。把它做出来，你就能亲耳听到问题的根源。