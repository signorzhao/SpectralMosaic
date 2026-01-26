//! 素材库管理模块
//!
//! 负责切片管理、特征提取和分类

use wasm_bindgen::prelude::*;
use serde::{Serialize, Deserialize};
use std::collections::HashMap;
use crate::analyzer::Analyzer;

/// 切片分类
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum SliceCategory {
    /// 低频 + 噪音质感
    LowNoise,
    /// 低频 + 调性质感
    LowTonal,
    /// 中频 + 噪音质感
    MidNoise,
    /// 中频 + 调性质感
    MidTonal,
    /// 高频 + 噪音质感
    HighNoise,
    /// 高频 + 调性质感
    HighTonal,
}

impl SliceCategory {
    pub fn to_string(&self) -> &'static str {
        match self {
            SliceCategory::LowNoise => "low_noise",
            SliceCategory::LowTonal => "low_tonal",
            SliceCategory::MidNoise => "mid_noise",
            SliceCategory::MidTonal => "mid_tonal",
            SliceCategory::HighNoise => "high_noise",
            SliceCategory::HighTonal => "high_tonal",
        }
    }
}

/// 音频切片（零拷贝，只存索引）
#[derive(Debug, Clone, Serialize)]
pub struct Slice {
    /// 切片 ID
    pub id: u32,
    /// 源文件 ID
    pub source_id: u32,
    /// 起始采样点索引
    pub start_index: usize,
    /// 结束采样点索引
    pub end_index: usize,
    /// 持续时间（秒）
    pub duration: f32,
    /// 频谱质心（Hz）
    pub centroid: f32,
    /// 调性分数 (0.0 = 纯噪音, 1.0 = 纯调性)
    pub tonality_score: f32,
    /// RMS 能量
    pub rms: f32,
    /// 分类
    pub category: SliceCategory,
}

impl Slice {
    /// 获取切片长度（采样点数）
    pub fn len(&self) -> usize {
        self.end_index.saturating_sub(self.start_index)
    }

    /// 切片是否为空
    pub fn is_empty(&self) -> bool {
        self.start_index >= self.end_index
    }
}

/// Gate Detection 结果
#[derive(Debug, Clone, Serialize)]
pub struct GateRegion {
    pub start: usize,
    pub end: usize,
}

/// 素材库
#[wasm_bindgen]
pub struct Corpus {
    /// 下一个切片 ID
    next_slice_id: u32,
    /// 下一个源文件 ID
    next_source_id: u32,
    /// 分类矩阵
    matrix: HashMap<SliceCategory, Vec<Slice>>,
    /// 所有切片（按 ID 索引）
    slices: HashMap<u32, Slice>,
    /// 采样率
    sample_rate: f32,
    /// Gate 检测阈值 (dB)
    gate_threshold_db: f32,
    /// 最小静音时长（秒）
    min_silence_duration: f32,
    /// 最小切片时长（秒）
    min_slice_duration: f32,
}

#[wasm_bindgen]
impl Corpus {
    /// 创建新的素材库
    #[wasm_bindgen(constructor)]
    pub fn new(sample_rate: f32) -> Self {
        let mut matrix = HashMap::new();
        matrix.insert(SliceCategory::LowNoise, Vec::new());
        matrix.insert(SliceCategory::LowTonal, Vec::new());
        matrix.insert(SliceCategory::MidNoise, Vec::new());
        matrix.insert(SliceCategory::MidTonal, Vec::new());
        matrix.insert(SliceCategory::HighNoise, Vec::new());
        matrix.insert(SliceCategory::HighTonal, Vec::new());

        Self {
            next_slice_id: 0,
            next_source_id: 0,
            matrix,
            slices: HashMap::new(),
            sample_rate,
            gate_threshold_db: -40.0,
            min_silence_duration: 0.05,  // 50ms
            min_slice_duration: 0.02,    // 20ms
        }
    }

    /// 设置 Gate 检测参数
    #[wasm_bindgen]
    pub fn set_gate_params(&mut self, threshold_db: f32, min_silence_sec: f32, min_slice_sec: f32) {
        self.gate_threshold_db = threshold_db;
        self.min_silence_duration = min_silence_sec;
        self.min_slice_duration = min_slice_sec;
    }

    /// 获取切片总数
    #[wasm_bindgen]
    pub fn slice_count(&self) -> usize {
        self.slices.len()
    }

    /// 获取指定分类的切片数量
    #[wasm_bindgen]
    pub fn category_count(&self, category: &str) -> usize {
        let cat = match category {
            "low_noise" => SliceCategory::LowNoise,
            "low_tonal" => SliceCategory::LowTonal,
            "mid_noise" => SliceCategory::MidNoise,
            "mid_tonal" => SliceCategory::MidTonal,
            "high_noise" => SliceCategory::HighNoise,
            "high_tonal" => SliceCategory::HighTonal,
            _ => return 0,
        };
        self.matrix.get(&cat).map_or(0, |v| v.len())
    }

    /// 获取所有分类的统计信息
    #[wasm_bindgen]
    pub fn get_stats(&self) -> JsValue {
        let stats: HashMap<&str, usize> = self.matrix
            .iter()
            .map(|(cat, slices)| (cat.to_string(), slices.len()))
            .collect();
        
        serde_wasm_bindgen::to_value(&stats).unwrap_or(JsValue::NULL)
    }

    /// 清空素材库
    #[wasm_bindgen]
    pub fn clear(&mut self) {
        self.next_slice_id = 0;
        self.next_source_id = 0;
        for vec in self.matrix.values_mut() {
            vec.clear();
        }
        self.slices.clear();
    }

    /// 从指针加载源音频并自动切片
    #[wasm_bindgen]
    pub fn add_source_from_ptr(&mut self, ptr: *const f32, len: usize) -> JsValue {
        let samples = unsafe {
            if ptr.is_null() || len == 0 {
                return JsValue::NULL;
            }
            std::slice::from_raw_parts(ptr, len)
        };
        
        let source_id = self.next_source_id;
        self.next_source_id += 1;
        
        // Gate 检测
        let regions = self.gate_detect(samples);
        
        // 为每个区域创建切片
        let mut analyzer = Analyzer::new(self.sample_rate);
        let mut created_slices = Vec::new();
        
        for region in regions {
            let slice_samples = &samples[region.start..region.end];
            
            // 计算特征
            let rms = self.compute_rms(slice_samples);
            let centroid = analyzer.compute_spectral_centroid(slice_samples);
            let tonality = 1.0 - analyzer.compute_zero_crossing_variance(slice_samples);
            
            // 创建切片
            let slice = self.create_slice_internal(
                source_id,
                region.start,
                region.end,
                centroid,
                tonality,
                rms,
            );
            
            created_slices.push(slice.id);
        }
        
        serde_wasm_bindgen::to_value(&created_slices).unwrap_or(JsValue::NULL)
    }
}

impl Corpus {
    /// Gate Detection 算法
    pub fn gate_detect(&self, samples: &[f32]) -> Vec<GateRegion> {
        let threshold_linear = 10.0_f32.powf(self.gate_threshold_db / 20.0);
        let min_silence_samples = (self.min_silence_duration * self.sample_rate) as usize;
        let min_slice_samples = (self.min_slice_duration * self.sample_rate) as usize;
        
        let mut regions = Vec::new();
        let mut in_region = false;
        let mut region_start = 0;
        let mut silence_count = 0;
        
        // 使用短窗口 RMS 进行检测
        let window_size = 256;
        let hop_size = 64;
        
        let mut i = 0;
        while i + window_size <= samples.len() {
            // 计算窗口 RMS
            let window = &samples[i..i + window_size];
            let rms = (window.iter().map(|&x| x * x).sum::<f32>() / window_size as f32).sqrt();
            
            if rms > threshold_linear {
                if !in_region {
                    // 开始新区域
                    region_start = i;
                    in_region = true;
                }
                silence_count = 0;
            } else if in_region {
                silence_count += hop_size;
                
                if silence_count >= min_silence_samples {
                    // 结束当前区域
                    let region_end = i - silence_count + window_size;
                    
                    if region_end > region_start && region_end - region_start >= min_slice_samples {
                        regions.push(GateRegion {
                            start: region_start,
                            end: region_end,
                        });
                    }
                    
                    in_region = false;
                    silence_count = 0;
                }
            }
            
            i += hop_size;
        }
        
        // 处理最后一个区域
        if in_region {
            let region_end = samples.len();
            if region_end > region_start && region_end - region_start >= min_slice_samples {
                regions.push(GateRegion {
                    start: region_start,
                    end: region_end,
                });
            }
        }
        
        regions
    }

    /// 计算 RMS
    fn compute_rms(&self, samples: &[f32]) -> f32 {
        let sum_sq: f32 = samples.iter().map(|&x| x * x).sum();
        (sum_sq / samples.len() as f32).sqrt()
    }

    /// 添加切片
    pub fn add_slice(&mut self, slice: Slice) -> u32 {
        let id = slice.id;
        let category = slice.category;
        
        self.slices.insert(id, slice.clone());
        
        if let Some(vec) = self.matrix.get_mut(&category) {
            vec.push(slice);
        }
        
        id
    }

    /// 内部创建切片
    fn create_slice_internal(
        &mut self,
        source_id: u32,
        start_index: usize,
        end_index: usize,
        centroid: f32,
        tonality_score: f32,
        rms: f32,
    ) -> Slice {
        let id = self.next_slice_id;
        self.next_slice_id += 1;

        let duration = (end_index - start_index) as f32 / self.sample_rate;
        let category = Self::classify(centroid, tonality_score);

        let slice = Slice {
            id,
            source_id,
            start_index,
            end_index,
            duration,
            centroid,
            tonality_score,
            rms,
            category,
        };

        self.add_slice(slice.clone());
        slice
    }

    /// 创建新切片并添加
    pub fn create_slice(
        &mut self,
        source_id: u32,
        start_index: usize,
        end_index: usize,
        centroid: f32,
        tonality_score: f32,
    ) -> u32 {
        let slice = self.create_slice_internal(
            source_id,
            start_index,
            end_index,
            centroid,
            tonality_score,
            0.0,
        );
        slice.id
    }

    /// 根据频谱质心和调性分数进行分类
    fn classify(centroid: f32, tonality_score: f32) -> SliceCategory {
        let is_tonal = tonality_score > 0.5;
        
        if centroid < 250.0 {
            if is_tonal { SliceCategory::LowTonal } else { SliceCategory::LowNoise }
        } else if centroid < 4000.0 {
            if is_tonal { SliceCategory::MidTonal } else { SliceCategory::MidNoise }
        } else {
            if is_tonal { SliceCategory::HighTonal } else { SliceCategory::HighNoise }
        }
    }

    /// 从指定分类中随机获取一个切片
    pub fn get_random(&self, category: SliceCategory) -> Option<&Slice> {
        use rand::seq::SliceRandom;
        let mut rng = rand::thread_rng();
        
        self.matrix
            .get(&category)
            .and_then(|slices| slices.choose(&mut rng))
    }

    /// 根据 ID 获取切片
    pub fn get_by_id(&self, id: u32) -> Option<&Slice> {
        self.slices.get(&id)
    }

    /// 获取所有切片
    pub fn get_all_slices(&self) -> Vec<&Slice> {
        self.slices.values().collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_corpus_creation() {
        let corpus = Corpus::new(44100.0);
        assert_eq!(corpus.slice_count(), 0);
    }

    #[test]
    fn test_slice_classification() {
        let mut corpus = Corpus::new(44100.0);
        
        // 低频调性
        let id1 = corpus.create_slice(0, 0, 1000, 150.0, 0.8);
        assert_eq!(corpus.get_by_id(id1).unwrap().category, SliceCategory::LowTonal);
        
        // 高频噪音
        let id2 = corpus.create_slice(0, 1000, 2000, 8000.0, 0.2);
        assert_eq!(corpus.get_by_id(id2).unwrap().category, SliceCategory::HighNoise);
        
        assert_eq!(corpus.slice_count(), 2);
    }

    #[test]
    fn test_gate_detection() {
        let corpus = Corpus::new(44100.0);
        
        // 创建测试信号：静音 + 脉冲 + 静音 + 脉冲 + 静音
        let mut samples = vec![0.0f32; 44100];
        for i in 10000..15000 {
            samples[i] = 0.5; // 第一个脉冲
        }
        for i in 25000..30000 {
            samples[i] = 0.3; // 第二个脉冲
        }
        
        let regions = corpus.gate_detect(&samples);
        assert_eq!(regions.len(), 2);
    }
}
