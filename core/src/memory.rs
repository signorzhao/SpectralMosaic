//! 内存管理模块
//!
//! 提供 JS 与 Rust 之间的内存分配和释放接口
//! 用于传输大块音频数据

use wasm_bindgen::prelude::*;
use std::alloc::{alloc, dealloc, Layout};

/// 分配指定大小的 f32 数组内存
/// 返回指向内存的指针，供 JS 端写入数据
#[wasm_bindgen]
pub fn alloc_f32(size: usize) -> *mut f32 {
    let layout = Layout::array::<f32>(size).expect("Failed to create layout");
    unsafe {
        let ptr = alloc(layout) as *mut f32;
        if ptr.is_null() {
            panic!("Failed to allocate memory for {} f32 elements", size);
        }
        ptr
    }
}

/// 释放之前分配的 f32 数组内存
/// 必须在 JS 端数据传输完成后调用，防止内存泄漏
#[wasm_bindgen]
pub fn free_f32(ptr: *mut f32, size: usize) {
    if ptr.is_null() {
        return;
    }
    let layout = Layout::array::<f32>(size).expect("Failed to create layout");
    unsafe {
        dealloc(ptr as *mut u8, layout);
    }
}

/// 从指针读取 f32 数组到 Vec
/// 这是一个内部函数，用于在 Rust 中处理 JS 传入的数据
pub fn read_f32_slice(ptr: *const f32, size: usize) -> Vec<f32> {
    if ptr.is_null() || size == 0 {
        return Vec::new();
    }
    unsafe {
        std::slice::from_raw_parts(ptr, size).to_vec()
    }
}

/// 获取 WASM 线性内存的 buffer
/// JS 可以通过这个获取内存视图
#[wasm_bindgen]
pub fn get_memory() -> JsValue {
    wasm_bindgen::memory()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_alloc_and_free() {
        let size = 1024;
        let ptr = alloc_f32(size);
        assert!(!ptr.is_null());
        
        // 写入数据
        unsafe {
            for i in 0..size {
                *ptr.add(i) = i as f32;
            }
        }
        
        // 读取并验证
        let data = read_f32_slice(ptr, size);
        assert_eq!(data.len(), size);
        assert_eq!(data[0], 0.0);
        assert_eq!(data[size - 1], (size - 1) as f32);
        
        // 释放内存
        free_f32(ptr, size);
    }
}
