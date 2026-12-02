//! SpectralMosaic Core - Rust WASM 音频分析与调度引擎
//!
//! 这是 SpectralMosaic 的核心计算模块，编译为 WebAssembly 运行在浏览器中。
//! 负责 FFT 分析、瞬态检测、切片管理和调度决策。

use wasm_bindgen::prelude::*;

pub mod analyzer;
pub mod corpus;
pub mod engine;
pub mod memory;
pub mod stn;
pub mod utils;

// 当 panic 发生时，将错误信息打印到浏览器控制台
#[wasm_bindgen(start)]
pub fn init_panic_hook() {
    utils::set_panic_hook();
}

/// 测试函数：验证 WASM 与 JS 的通信是否正常
#[wasm_bindgen]
pub fn add(a: i32, b: i32) -> i32 {
    a + b
}

/// 获取版本信息
#[wasm_bindgen]
pub fn version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_add() {
        assert_eq!(add(2, 3), 5);
        assert_eq!(add(-1, 1), 0);
    }
}
