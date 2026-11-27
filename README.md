# Axion Studio 🎬

> A high-performance, lightweight, modern non-linear video editor built with **Rust**, **Tauri v2**, and **TypeScript**.

![Axion Studio](src-tauri/icons/128x128@2x.png)

Axion Studio combines the performance, safety, and low memory footprint of Rust with modern desktop UX, multi-theme design systems (Libadwaita, macOS Liquid Glass, WinUI 3 Fluent, and Studio Legacy), and an interactive multi-track timeline.

---

## ✨ Features

- **⚡ Zero-Copy Preview & Streaming**: Ultra-fast media import and playback leveraging Tauri asset protocols and HTML5 Media.
- **🎨 Multi-Design System Switcher**:
  - **Libadwaita / GNOME 45+**: Native charcoal split surfaces, unboxed symbolic controls, and GNOME circular window controls.
  - **macOS**: Apple SF typography, liquid glass blur, and traffic lights.
  - **WinUI 3**: Windows 11 Fluent 2 with Segoe UI and subtle elevation.
  - **Studio Legacy**: Classic high-density non-linear editor layout.
- **🌈 Custom & Preset Accent Colors**: Full support for WinUI Blue, Studio Emerald, Solar Gold, Cobalt Royal, Hyper Violet, Electric Cyan, Crimson Pulse, and Custom Hex codes.
- **🎞️ Multi-Track Timeline Engine**:
  - Video, audio, and subtitle lanes.
  - Precise time ruler with interactive zoom, scrubbing, and frame markers.
  - Magnetic snapping, ripple editing, and razor split (`Ctrl+K`).
- **📝 Subtitles & Captions Suite**: Interactive subtitle timeline track, transcription search, split, and jump-to-timestamp actions.
- **⚙️ Advanced Inspector & Keyframing**: Real-time position, scale, rotation, anchor point, and opacity transforms.
- **🚀 FFmpeg Export Pipeline**: Export with hardware acceleration, custom bitrates, aspect ratio presets, and sequence settings.

---

## 🛠️ Tech Stack

- **Backend**: Rust, [Tauri v2](https://v2.tauri.app/), `serde`, `rfd`
- **Frontend**: TypeScript, HTML5 Canvas, Vite, Bootstrap Icons
- **Media Engine**: FFmpeg

---

## 🚀 Getting Started

### Prerequisites

1. **Rust & Cargo**: [Install Rust](https://www.rust-lang.org/tools/install)
2. **Node.js**: v18+ and `npm`
3. **FFmpeg**: Place `ffmpeg.exe` inside `src-tauri/bin/` (or ensure `ffmpeg` is available on your system `PATH`).

### Installation

```bash
# Clone the repository
git clone https://github.com/andikasujanadi/axion-studio.git
cd axion-studio

# Install dependencies
npm install

# Run in development mode
npm run tauri dev
```

### Production Build

```bash
# Build the native desktop binary and installer
npm run tauri build
```

---

## 📄 License

MIT License. See [LICENSE](LICENSE) for details.
