# SpectralMosaic

<div align="center">

**AI-Powered Granular Sound Design Engine**

*Transform any sound into dynamic, evolving textures through intelligent spectral analysis*

[![TypeScript](https://img.shields.io/badge/TypeScript-5.6-blue.svg)](https://www.typescriptlang.org/)
[![React](https://img.shields.io/badge/React-18.3-61dafb.svg)](https://reactjs.org/)
[![Rust](https://img.shields.io/badge/Rust-WASM-orange.svg)](https://www.rust-lang.org/)
[![Vite](https://img.shields.io/badge/Vite-6.0-646cff.svg)](https://vitejs.dev/)

</div>

---

## Overview

SpectralMosaic is a browser-based granular synthesis engine that analyzes reference audio and uses your sound library to recreate its spectral characteristics. It's designed for sound designers, musicians, and audio artists who want to create unique textures from their sample collections.

### Key Features

- **Spectral Analysis**: Real-time FFT-based frequency band analysis (Low/Mid/High)
- **Intelligent Classification**: 4D AI-powered Tonal/Noise classification with active learning
- **Dynamic Granular Synthesis**: Energy-driven grain scheduling with spectral flux matching
- **Linear Pitch Sequencing**: Follow pitch contours for Doppler effects and glides
- **Reference Editor**: Visual envelope editing with automation curves
- **Corpus Inspector**: Analyze and train your sample library classification

---

## Quick Start

### Prerequisites

- Node.js 18+
- Rust toolchain (for WASM compilation)
- wasm-pack

### Installation

```bash
# Clone the repository
git clone https://github.com/yourusername/SpectralMosaic.git
cd SpectralMosaic

# Install dependencies
npm install

# Build WASM module (optional, pre-built included)
npm run build:wasm

# Start development server
npm run dev
```

### Usage

1. **Import Reference Audio**: Drag & drop or click to upload your target sound
2. **Import Source Library**: Add your sample collection (supports WAV, MP3, FLAC, etc.)
3. **Adjust Parameters**: Fine-tune the synthesis using macro controls
4. **Preview**: Click Play to hear the generated result
5. **Export**: Record and download as WAV

---

## Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                         SpectralMosaic                          │
├─────────────────────────────────────────────────────────────────┤
│                                                                 │
│  ┌──────────────┐    ┌──────────────┐    ┌──────────────────┐  │
│  │   Reference  │───▶│   Analyzer   │───▶│  Energy Curves   │  │
│  │    Audio     │    │   (FFT)      │    │  + Pitch Track   │  │
│  └──────────────┘    └──────────────┘    └──────────────────┘  │
│                                                   │             │
│  ┌──────────────┐    ┌──────────────┐            ▼             │
│  │   Source     │───▶│    Slicer    │    ┌──────────────────┐  │
│  │   Library    │    │   + 4D AI    │───▶│  Source Matrix   │  │
│  └──────────────┘    └──────────────┘    │  (6 Pools)       │  │
│                                          └──────────────────┘  │
│                                                   │             │
│                      ┌──────────────┐            ▼             │
│                      │    Grain     │    ┌──────────────────┐  │
│                      │  Scheduler   │◀───│   Parameters     │  │
│                      └──────────────┘    └──────────────────┘  │
│                             │                                   │
│                             ▼                                   │
│                      ┌──────────────┐                          │
│                      │  Web Audio   │───▶ 🔊 Output            │
│                      │    Graph     │                          │
│                      └──────────────┘                          │
│                                                                 │
└─────────────────────────────────────────────────────────────────┘
```

### Source Matrix (6-Pool System)

| Band | Noise | Tonal |
|------|-------|-------|
| **High** (>4kHz) | Hiss, Clicks | Violin, Synth Leads |
| **Mid** (250Hz-4kHz) | Impacts, Bodies | Keys, Pads |
| **Low** (<250Hz) | Rumble, Kicks | Bass, Sub |

---

## Parameters

### Physics (Weight)
- **Impact $$** (0-100%): Boost transient punch and low-end impact

### Color (Timbre)
- **Tonal Mix** (Noise ↔ Tonal): Blend between noise and tonal source pools

### Dynamics (Texture)
- **Snap** (10-50ms): Transient sharpness window
- **Clean** (0-100%): Filter focus/clarity
- **Smooth** (0-200%): Grain overlap and density
- **Density** (1-4): Number of simultaneous grains

### Pitch Sequence (Linear Mode)
- **Enable**: Toggle between random texture and pitch-following mode
- Best for: Whoosh effects, Doppler, melodic glides

---

## Technology Stack

### Frontend
- **React 18** + TypeScript
- **Vite 6** with WASM support
- **Tailwind CSS** for styling
- **Zustand** for state management
- **Web Audio API** for real-time synthesis

### Audio Processing
- **FFT Analysis**: Real-time spectral decomposition
- **Autocorrelation**: Pitch detection for tonal content
- **Spectral Flatness**: Tonal/Noise classification
- **Spectral Flux**: Texture matching and dynamic density

### AI/ML
- **4D Logistic Regression**: Custom classifier with active learning
- **Features**: Flatness, Centroid Variance, Periodicity, ZCR Variance
- **Training**: In-browser gradient descent with anchor data

### Backend (Rust/WASM)
- **rustfft**: High-performance FFT analysis
- **wasm-bindgen**: JavaScript interop
- **serde**: Serialization for data exchange

---

## Project Structure

```
SpectralMosaic/
├── src/
│   ├── App.tsx              # Main application
│   ├── audio/
│   │   ├── GrainScheduler.ts    # Core synthesis engine
│   │   ├── AudioPool.ts         # Buffer management
│   │   ├── NodeGraph.ts         # Web Audio graph
│   │   └── SimpleTrainer.ts     # 4D AI classifier
│   ├── components/
│   │   ├── ReferenceEditor.tsx  # Visual envelope editor
│   │   ├── CorpusInspector.tsx  # Sample analysis tool
│   │   ├── MacroControls.tsx    # Parameter controls
│   │   └── ...
│   ├── types/
│   │   └── index.ts         # TypeScript definitions
│   └── store/
│       └── audioStorage.ts  # IndexedDB persistence
├── core/                    # Rust WASM module
│   └── src/
│       ├── analyzer.rs      # FFT analysis
│       ├── corpus.rs        # Slice management
│       └── engine.rs        # Scheduling engine
└── docs/                    # Design documents
```

---

## Development

```bash
# Development server with hot reload
npm run dev

# Type checking
npx tsc --noEmit

# Build for production
npm run build

# Preview production build
npm run preview

# Clean build artifacts
npm run clean
```

---

## Roadmap

- [ ] MIDI input for real-time control
- [ ] Multi-track layering
- [ ] Preset system
- [ ] VST/AU plugin version
- [ ] Collaborative cloud library

---

## License

MIT License - See [LICENSE](LICENSE) for details.

---

## Acknowledgments

- Inspired by concatenative synthesis and granular techniques
- Built with modern web audio technologies
- Thanks to the Rust and WebAssembly communities

---

<div align="center">

**Made with ❤️ for sound designers**

</div>
