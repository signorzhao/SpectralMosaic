//! 工具函数模块
//!
//! 包含 panic hook、日志等通用工具

use wasm_bindgen::prelude::*;

/// 设置 panic hook，将 Rust panic 信息输出到浏览器控制台
/// 这对于调试 WASM 代码至关重要
pub fn set_panic_hook() {
    #[cfg(feature = "console_error_panic_hook")]
    console_error_panic_hook::set_once();
    
    // 始终设置 panic hook
    console_error_panic_hook::set_once();
}

/// 在浏览器控制台打印日志
#[wasm_bindgen]
pub fn log(message: &str) {
    web_sys::console::log_1(&message.into());
}

/// 在浏览器控制台打印警告
#[wasm_bindgen]
pub fn warn(message: &str) {
    web_sys::console::warn_1(&message.into());
}

/// 在浏览器控制台打印错误
#[wasm_bindgen]
pub fn error(message: &str) {
    web_sys::console::error_1(&message.into());
}
