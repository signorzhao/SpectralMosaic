/**
 * 国际化翻译文件
 */

export type Language = 'zh' | 'en'

export const translations: Record<Language, Record<string, string>> = {
  zh: {
    // 标题
    appTitle: 'SPECTRAL MOSAIC',
    appSubtitle: '[RUST ENGINE]',
    
    // 区域标题
    visualizer: '频谱可视化',
    theEye: 'The Eye',
    sourcePalette: '素材调色板',
    thePalette: 'The Palette',
    macroControls: '宏控制',
    theHand: 'The Hand',
    
    // 频段
    highPool: 'HIGH 高频',
    midPool: 'MID 中频',
    lowPool: 'LOW 低频',
    noSlices: '空',
    slices: '切片',
    totalSlices: '总计',
    
    // Noise/Tonal
    noiseLayer: 'NOISE 物理层',
    tonalLayer: 'TONAL 调性层',
    highNoise: 'HIGH NOISE',
    midNoise: 'MID NOISE',
    lowNoise: 'LOW NOISE',
    highTonal: 'HIGH TONAL',
    midTonal: 'MID TONAL',
    lowTonal: 'LOW TONAL',
    hissClick: 'Hiss/Click',
    impactBody: 'Impact/Body',
    rumbleKick: 'Rumble/Kick',
    violinSynth: 'Violin/Synth',
    keysPad: 'Keys/Pad',
    bassSub: 'Bass/Sub',
    
    // 控制参数
    physics: 'PHYSICS 轻重',
    color: 'COLOR 音色',
    dynamics: 'DYNAMICS 质感',
    impactBoost: 'Impact 冲击力',
    tonalMix: '调性混合',
    snap: '瞬态锋利度',
    clean: '净化度',
    smooth: '平滑/重叠',
    density: '触发密度',
    impactSensitivity: 'Impact 灵敏度',
    slicingThreshold: '切片阈值',
    masterMix: '主混合',
    
    // 标签
    noise: 'Noise',
    tonal: 'Tonal',
    
    // 按钮
    play: '播放',
    pause: '暂停',
    stop: '停止',
    playReference: '播放参考音频',
    preview: '预览生成',
    stopPreview: '停止预览',
    export: '导出 WAV',
    exporting: '导出中...',
    replace: '更换',
    clear: '清空',
    clearCache: '清除缓存',
    confirmClearCache: '确定要清除所有缓存的音频数据吗？这将删除所有已保存的参考音频和素材文件。',
    
    // 状态
    loading: '加载中...',
    processing: '处理中...',
    slicing: '切片中...',
    analyzing: '分析中...',
    ready: '就绪',
    idle: '空闲',
    
    // 拖放区域
    dropReference: '拖拽参考音频到此处',
    dropSource: 'Drop Folder Here',
    autoSlicing: '自动切片',
    
    // 分析结果
    duration: '时长',
    sampleRate: '采样率',
    frames: '帧数',
    impacts: 'Impacts',
    avg: '平均',
    peak: '峰值',
    
    // 语言切换
    language: '语言',
    chinese: '中文',
    english: 'English',
  },
  
  en: {
    // Title
    appTitle: 'SPECTRAL MOSAIC',
    appSubtitle: '[RUST ENGINE]',
    
    // Section titles
    visualizer: 'Spectrum Visualizer',
    theEye: 'The Eye',
    sourcePalette: 'Source Palette',
    thePalette: 'The Palette',
    macroControls: 'Macro Controls',
    theHand: 'The Hand',
    
    // Bands
    highPool: 'HIGH',
    midPool: 'MID',
    lowPool: 'LOW',
    noSlices: 'Empty',
    slices: 'slices',
    totalSlices: 'Total',
    
    // Noise/Tonal
    noiseLayer: 'NOISE Layer',
    tonalLayer: 'TONAL Layer',
    highNoise: 'HIGH NOISE',
    midNoise: 'MID NOISE',
    lowNoise: 'LOW NOISE',
    highTonal: 'HIGH TONAL',
    midTonal: 'MID TONAL',
    lowTonal: 'LOW TONAL',
    hissClick: 'Hiss/Click',
    impactBody: 'Impact/Body',
    rumbleKick: 'Rumble/Kick',
    violinSynth: 'Violin/Synth',
    keysPad: 'Keys/Pad',
    bassSub: 'Bass/Sub',
    
    // Control params
    physics: 'PHYSICS',
    color: 'COLOR',
    dynamics: 'DYNAMICS',
    impactBoost: 'Impact $$',
    tonalMix: 'Tonal Mix',
    snap: 'Snap',
    clean: 'Clean',
    smooth: 'Smooth',
    density: 'Density',
    impactSensitivity: 'Impact Sensitivity',
    slicingThreshold: 'Slicing Threshold',
    masterMix: 'Master Mix',
    
    // Labels
    noise: 'Noise',
    tonal: 'Tonal',
    
    // Buttons
    play: 'Play',
    pause: 'Pause',
    stop: 'Stop',
    playReference: 'Play Reference',
    preview: 'Preview',
    stopPreview: 'Stop Preview',
    export: 'Export WAV',
    exporting: 'Exporting...',
    replace: 'Replace',
    clear: 'Clear',
    clearCache: 'Clear Cache',
    confirmClearCache: 'Are you sure you want to clear all cached audio data? This will delete all saved reference audio and source files.',
    
    // Status
    loading: 'Loading...',
    processing: 'Processing...',
    slicing: 'Slicing...',
    analyzing: 'Analyzing...',
    ready: 'Ready',
    idle: 'Idle',
    
    // Drop zones
    dropReference: 'Drop reference audio here',
    dropSource: 'Drop Folder Here',
    autoSlicing: 'Auto-Slicing',
    
    // Analysis
    duration: 'Duration',
    sampleRate: 'Sample Rate',
    frames: 'Frames',
    impacts: 'Impacts',
    avg: 'Avg',
    peak: 'Peak',
    
    // Language
    language: 'Language',
    chinese: '中文',
    english: 'English',
  },
}
