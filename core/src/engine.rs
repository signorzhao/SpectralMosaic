//! 调度引擎模块
//!
//! 核心调度逻辑，实现 Lookahead 调度和指令生成

use wasm_bindgen::prelude::*;
use serde::Serialize;
use crate::analyzer::AnalysisResult;
use crate::corpus::{Corpus, SliceCategory};

/// 滤波器类型
#[derive(Debug, Clone, Copy, Serialize)]
pub enum FilterType {
    Lowpass,
    Highpass,
    Bandpass,
}

/// 调度指令
#[derive(Debug, Clone, Serialize)]
pub struct Instruction {
    /// 动作类型
    pub action: String,
    /// 切片 ID
    pub slice_id: u32,
    /// 绝对时间（基于 AudioContext.currentTime）
    pub absolute_time: f64,
    /// 播放速率
    pub playback_rate: f32,
    /// 增益
    pub gain: f32,
    /// 滤波器类型
    pub filter: Option<FilterType>,
    /// Attack 时间 (秒)
    pub attack: f32,
    /// Release 时间 (秒)
    pub release: f32,
    /// 立体声位置 (-1 到 1)
    pub pan: f32,
}

impl Instruction {
    pub fn new_spawn(slice_id: u32, time: f64) -> Self {
        Self {
            action: "spawn_grain".to_string(),
            slice_id,
            absolute_time: time,
            playback_rate: 1.0,
            gain: 0.8,
            filter: None,
            attack: 0.02,
            release: 0.02,
            pan: 0.0,
        }
    }
}

/// 调度引擎状态
#[wasm_bindgen]
pub struct Engine {
    /// 采样率
    sample_rate: f32,
    /// 时间分辨率
    time_resolution: f32,
    /// 调度间隔（秒）
    schedule_interval: f32,
    /// 是否已加载参考音频
    reference_loaded: bool,
    /// 参考音频分析结果
    analysis: Option<AnalysisResult>,
    /// 低频触发阈值
    low_threshold: f32,
    /// 高频触发阈值
    high_threshold: f32,
    /// 密度参数 (1.0 = 正常, 2.0 = 双倍)
    density: f32,
    /// 上次调度的时间
    last_scheduled_time: f64,
    /// 总时长
    total_duration: f64,
}

#[wasm_bindgen]
impl Engine {
    /// 创建新的调度引擎
    #[wasm_bindgen(constructor)]
    pub fn new(sample_rate: f32) -> Self {
        Self {
            sample_rate,
            time_resolution: 512.0 / sample_rate,
            schedule_interval: 0.05, // 50ms 调度间隔
            reference_loaded: false,
            analysis: None,
            low_threshold: 0.1,
            high_threshold: 0.1,
            density: 1.0,
            last_scheduled_time: 0.0,
            total_duration: 0.0,
        }
    }

    /// 设置参数
    #[wasm_bindgen]
    pub fn set_params(&mut self, low_threshold: f32, high_threshold: f32, density: f32) {
        self.low_threshold = low_threshold;
        self.high_threshold = high_threshold;
        self.density = density.max(0.1).min(5.0);
    }

    /// 检查是否已加载参考音频
    #[wasm_bindgen]
    pub fn is_ready(&self) -> bool {
        self.reference_loaded && self.analysis.is_some()
    }

    /// 获取总时长
    #[wasm_bindgen]
    pub fn get_duration(&self) -> f64 {
        self.total_duration
    }

    /// 重置引擎状态
    #[wasm_bindgen]
    pub fn reset(&mut self) {
        self.last_scheduled_time = 0.0;
    }

    /// 加载分析结果（从 JSON）
    #[wasm_bindgen]
    pub fn load_analysis_json(&mut self, json: JsValue) -> bool {
        match serde_wasm_bindgen::from_value::<AnalysisResult>(json) {
            Ok(analysis) => {
                self.time_resolution = analysis.time_resolution;
                self.total_duration = analysis.frame_count as f64 * analysis.time_resolution as f64;
                self.analysis = Some(analysis);
                self.reference_loaded = true;
                true
            }
            Err(e) => {
                crate::utils::error(&format!("Failed to load analysis: {:?}", e));
                false
            }
        }
    }
}

impl Engine {
    /// 加载分析结果
    pub fn load_analysis(&mut self, analysis: AnalysisResult) {
        self.time_resolution = analysis.time_resolution;
        self.total_duration = analysis.frame_count as f64 * analysis.time_resolution as f64;
        self.analysis = Some(analysis);
        self.reference_loaded = true;
    }

    /// 核心 tick 函数（Lookahead 版本）
    pub fn tick(
        &mut self,
        current_time: f64,
        lookahead: f64,
        corpus: &Corpus,
    ) -> Vec<Instruction> {
        let mut instructions = Vec::new();

        let analysis = match &self.analysis {
            Some(a) => a,
            None => return instructions,
        };

        // 计算时间范围
        let start_time = self.last_scheduled_time.max(current_time);
        let end_time = (current_time + lookahead).min(self.total_duration);

        if start_time >= end_time {
            return instructions;
        }

        // 根据密度计算调度间隔
        let interval = self.schedule_interval / self.density;

        // 遍历时间窗口内的每个调度点
        let mut t = start_time;
        while t < end_time {
            let frame_index = (t / self.time_resolution as f64) as usize;
            
            if frame_index >= analysis.frame_count {
                break;
            }

            // 获取当前帧的特征
            let is_impact = analysis.impacts.get(frame_index).copied().unwrap_or(false);
            let low_energy = analysis.low_energy.get(frame_index).copied().unwrap_or(0.0);
            let mid_energy = analysis.mid_energy.get(frame_index).copied().unwrap_or(0.0);
            let high_energy = analysis.high_energy.get(frame_index).copied().unwrap_or(0.0);

            // 根据特征生成指令
            if is_impact {
                instructions.extend(self.generate_impact_instructions(t, low_energy, high_energy, corpus));
            } else {
                instructions.extend(self.generate_texture_instructions(
                    t,
                    low_energy,
                    mid_energy,
                    high_energy,
                    corpus,
                ));
            }

            t += interval as f64;
        }

        self.last_scheduled_time = end_time;
        instructions
    }

    /// 生成瞬态指令（Impact Engine）
    fn generate_impact_instructions(
        &self,
        time: f64,
        low_energy: f32,
        high_energy: f32,
        corpus: &Corpus,
    ) -> Vec<Instruction> {
        let mut instructions = Vec::new();

        // Body: 从低频池选材，添加 Pitch Drop 效果
        if let Some(slice) = corpus.get_random(SliceCategory::LowTonal)
            .or_else(|| corpus.get_random(SliceCategory::LowNoise)) 
        {
            let mut inst = Instruction::new_spawn(slice.id, time);
            inst.playback_rate = 0.85 + rand::random::<f32>() * 0.1; // 0.85-0.95
            inst.gain = (low_energy * 1.2).min(1.0);
            inst.filter = Some(FilterType::Lowpass);
            inst.attack = 0.005;
            inst.release = 0.1;
            inst.pan = (rand::random::<f32>() - 0.5) * 0.3; // -0.15 to 0.15
            instructions.push(inst);
        }

        // Click: 从高频池选材，短包络
        if let Some(slice) = corpus.get_random(SliceCategory::HighNoise)
            .or_else(|| corpus.get_random(SliceCategory::HighTonal))
        {
            let mut inst = Instruction::new_spawn(slice.id, time);
            inst.playback_rate = 1.0 + (rand::random::<f32>() - 0.5) * 0.2; // 0.9-1.1
            inst.gain = (high_energy * 0.8).min(0.6);
            inst.filter = Some(FilterType::Highpass);
            inst.attack = 0.001;
            inst.release = 0.03;
            inst.pan = (rand::random::<f32>() - 0.5) * 0.6; // -0.3 to 0.3
            instructions.push(inst);
        }

        instructions
    }

    /// 生成纹理指令（Texture Engine）
    fn generate_texture_instructions(
        &self,
        time: f64,
        low_energy: f32,
        mid_energy: f32,
        high_energy: f32,
        corpus: &Corpus,
    ) -> Vec<Instruction> {
        let mut instructions = Vec::new();

        // 低频层
        if low_energy > self.low_threshold {
            let category = if rand::random::<f32>() > 0.5 {
                SliceCategory::LowTonal
            } else {
                SliceCategory::LowNoise
            };

            if let Some(slice) = corpus.get_random(category) {
                let mut inst = Instruction::new_spawn(slice.id, time);
                inst.playback_rate = 0.95 + rand::random::<f32>() * 0.1;
                inst.gain = low_energy * 0.7;
                inst.filter = Some(FilterType::Lowpass);
                inst.attack = 0.02;
                inst.release = 0.05;
                inst.pan = (rand::random::<f32>() - 0.5) * 0.4;
                instructions.push(inst);
            }
        }

        // 中频层
        if mid_energy > (self.low_threshold + self.high_threshold) / 2.0 {
            let category = if rand::random::<f32>() > 0.5 {
                SliceCategory::MidTonal
            } else {
                SliceCategory::MidNoise
            };

            if let Some(slice) = corpus.get_random(category) {
                let mut inst = Instruction::new_spawn(slice.id, time);
                inst.playback_rate = 0.98 + rand::random::<f32>() * 0.04;
                inst.gain = mid_energy * 0.5;
                inst.filter = Some(FilterType::Bandpass);
                inst.attack = 0.015;
                inst.release = 0.04;
                inst.pan = (rand::random::<f32>() - 0.5) * 0.6;
                instructions.push(inst);
            }
        }

        // 高频层
        if high_energy > self.high_threshold {
            let category = if rand::random::<f32>() > 0.6 {
                SliceCategory::HighTonal
            } else {
                SliceCategory::HighNoise
            };

            if let Some(slice) = corpus.get_random(category) {
                let mut inst = Instruction::new_spawn(slice.id, time);
                inst.playback_rate = 1.0 + (rand::random::<f32>() - 0.5) * 0.15;
                inst.gain = high_energy * 0.5;
                inst.filter = Some(FilterType::Highpass);
                inst.attack = 0.01;
                inst.release = 0.03;
                inst.pan = (rand::random::<f32>() - 0.5) * 0.8;
                instructions.push(inst);
            }
        }

        instructions
    }
}

/// WASM 绑定：tick 函数
#[wasm_bindgen]
pub fn engine_tick(
    engine: &mut Engine,
    current_time: f64,
    lookahead: f64,
    corpus: &Corpus,
) -> JsValue {
    let instructions = engine.tick(current_time, lookahead, corpus);
    serde_wasm_bindgen::to_value(&instructions).unwrap_or(JsValue::NULL)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_engine_creation() {
        let engine = Engine::new(44100.0);
        assert!(!engine.is_ready());
    }

    #[test]
    fn test_instruction_creation() {
        let inst = Instruction::new_spawn(42, 1.5);
        assert_eq!(inst.slice_id, 42);
        assert_eq!(inst.absolute_time, 1.5);
        assert_eq!(inst.action, "spawn_grain");
    }
}
