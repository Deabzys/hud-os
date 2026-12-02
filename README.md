# HUD//OS

[![Tauri 2](https://img.shields.io/badge/Tauri-2-24C8DB?logo=tauri&logoColor=white)](https://tauri.app/)
[![Rust](https://img.shields.io/badge/Rust-stable-000000?logo=rust&logoColor=white)](https://www.rust-lang.org/)
[![React 19](https://img.shields.io/badge/React-19-149ECA?logo=react&logoColor=white)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Windows x64](https://img.shields.io/badge/Windows-x64-0078D4?logo=windows&logoColor=white)](https://www.microsoft.com/windows)
[![MIT License](https://img.shields.io/badge/License-MIT-green.svg)](./LICENSE)

**HUD//OS** is a modular, local-first desktop environment for Windows 11. Built with Tauri 2, Rust, React 19, and TypeScript, it brings media tools, system utilities, an embedded browser, and configurable productivity modules into one cyberpunk-inspired application.

Maintainer: [Deabzys](https://github.com/Deabzys)

## Key Features

### Omni-Bar

Use the global command bar to navigate modules and run common actions:

| Command | Description |
| --- | --- |
| `help` or `?` | Opens clickable command examples. Selecting an example fills the bar without executing it. |
| `open [app]` | Launches a built-in application or saved shortcut. |
| `dl [url]` | Downloads a URL using the selected format. |
| `mp3 [url]` | Downloads and extracts audio as MP3. |
| `img` | Opens the official Perchance image generator. |
| `web [term or URL]` | Searches or navigates in the embedded browser. |
| `search [term]` | Opens a web search. |
| `play [file]` | Finds and plays a file in the media library. |
| `kill [process name]` | Finds a process, asks for confirmation, and attempts to stop it. |
| `note [text]` | Creates a local quick note. |
| `exec [command]` | Runs a PowerShell command as the current user, without elevation. |

Unprefixed text is sent to the configured AI chat when available; otherwise, it opens a web search.

### Universal Downloader

- **Video and audio:** yt-dlp provides support for sites handled by its current extractors, including YouTube, TikTok, and Medal.tv when the media is accessible.
- **Images and galleries:** gallery-dl supports compatible DeviantArt, Pixiv, ArtStation, Imgur, and direct image URLs through the **Images / Gallery (Original)** format.
- yt-dlp and FFmpeg are provisioned on demand. gallery-dl is fetched from its active official release and installed only after validating the published SHA-256 checksum.
- The download queue reports progress and status and supports cancellation.
- Extractor compatibility depends on third-party services and can change. Some sites may require authentication or cookies that HUD//OS does not provide.
- **Medal.tv uses the normal yt-dlp extractor. There is no native Medal fallback, watermark removal, or DRM/access-control bypass.**

### Native Browser and AdBlock

The Web Browser and Perchance run in native Tauri child WebViews backed by WebView2, not in iframes. The browser includes navigation, local bookmarks, a Shield toggle, and a session blocked-request counter. The Rust `adblock` crate loads EasyList with cached and fallback rules; Windows WebView2 request interception and lightweight cosmetic rules block supported advertising and tracking resources.

### AI Chat and Image Generation

AI Studio supports OpenRouter and custom OpenAI-compatible chat endpoints, Markdown responses, provider-specific local history, and a retry with `openrouter/free` after selected OpenRouter 429/503 responses. Image Gen opens the official Perchance generator directly in a native WebView; HUD//OS does not inject prompts into the site.

### Media Library and Persistent Player

Browse local media folders and categories, maintain a playback queue, and keep audio or video playing while switching modules. Video controls include theater mode, Fullscreen API support, and Picture-in-Picture when available. User-configurable folders and the mini-player are integrated into the main interface.

### Portable-Style System Utilities

- **Process Manager and RAM Optimizer:** process list with PID, RAM, and CPU; filtering and sorting; confirmed termination; and a Windows working-set trimming request for non-critical processes.
- **Universal File Converter:** drag-and-drop or file-picker queue for MP4, WEBM, MKV, GIF, MP3, WAV, OGG, FLAC, PNG, JPG, and WEBP, plus Discord 10 MB and 25 MB video presets. Uses FFmpeg and Rust's `image` crate.
- **PowerShell Terminal and Macros:** local command execution with streamed output, a 120-second timeout, an output cap, and locally saved workflows. Macros containing shell or process actions require confirmation.
- **Clipboard History:** optional, off by default, local text/link history with search, pinning, copying, and link handoff to Downloads.
- **Markdown Notes:** local notes with tags, search, and Markdown preview.
- **Encrypted Vault:** local `vault.enc` storage using AES-256-GCM and PBKDF2-SHA256. The master password is not stored and cannot be recovered.

### Customization and Audio

Change RGB theme colors, use built-in presets, choose a local or remote wallpaper, adjust its appearance, inject locally saved Quick CSS, and enable synthesized Web Audio API sound effects.

## Technology and Architecture

- **Frontend:** React 19, TypeScript 5.8, Vite 6, Tauri API 2.
- **Native backend:** Tauri 2 and Rust.
- **System and security components:** `sysinfo`, Windows APIs, `adblock`, `aes-gcm`, `pbkdf2`, `sha2`, `arboard`, and `image`.
- **External media tools:** yt-dlp and FFmpeg, provisioned on demand; gallery-dl is provisioned for gallery downloads.

The React frontend lives in `src/`. Tauri configuration and Rust commands live in `src-tauri/`. Local preferences, chat history, bookmarks, notes, macros, and clipboard history are stored on the user's machine. AI requests are sent to the provider configured by the user.

## Requirements

- Windows 11 x64.
- Node.js LTS and npm.
- Rust with the MSVC toolchain.
- WebView2 Runtime.
- The Windows build prerequisites listed in the [Tauri setup guide](https://v2.tauri.app/start/prerequisites/).

Internet access is needed for external AI and image-generation services, EasyList updates, downloads, and on-demand media-tool provisioning.

## Getting Started

Run these commands from the project root:

```powershell
npm install
npm run tauri dev
```

Build the frontend and run backend validation:

```powershell
npm run build
cargo check --manifest-path src-tauri\Cargo.toml
cargo test --manifest-path src-tauri\Cargo.toml
```

Create the Windows executable and NSIS installer:

```powershell
npm run tauri build
```

Tauri writes build outputs under `src-tauri\target\release`; the NSIS installer is under `src-tauri\target\release\bundle\nsis`.

## Safety and Limitations

- PowerShell commands run locally with the current user's permissions. They can modify files and Windows settings; do not run commands or macros you do not trust.
- Clipboard monitoring is opt-in. When enabled, text and links are retained locally.
- The vault uses authenticated encryption, but losing its master password makes the contents unrecoverable.
- Process termination and working-set trimming are best-effort Windows operations.
- HUD//OS does not remove watermarks or bypass DRM or access controls.

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md) for the contribution workflow and validation steps.

## Changelog

See [CHANGELOG.md](./CHANGELOG.md) for release notes.

## License

HUD//OS is distributed under the [MIT License](./LICENSE).
