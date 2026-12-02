# HUD//OS — Current Project State

This document describes the implemented desktop application, its architecture, local data, dependencies, and current operational constraints.

## Overview

HUD//OS is a modular, local-first Windows desktop application built with Tauri 2, Rust, React 19, TypeScript, and Vite. Its cyberpunk interface includes a top bar, global command bar, module sidebar, central workspace, system telemetry, and persistent mini-player.

## Modules

### Navigation and Command Bar

The sidebar provides AI Studio, Downloads, Applications, Media Library, Web Browser, Processes and System, File Converter, Terminal and Macros, Vault and Notes, and Settings. Browser and image-generation views automatically compact the side panels; the top bar also provides a manual layout toggle.

Supported commands:

| Command | Behavior |
| --- | --- |
| `help` or `?` | Opens clickable examples that fill the bar without executing. |
| `open [app]` | Launches a built-in app or saved shortcut. |
| `dl [url]` | Downloads with the currently selected format. |
| `mp3 [url]` | Downloads and extracts audio as MP3. |
| `img` | Opens the official Perchance image generator. |
| `web [term or URL]` | Searches or navigates in the embedded browser. |
| `search [term]` | Opens a web search. |
| `play [file]` | Finds and plays a media-library file. |
| `kill [process name]` | Finds a process, asks for confirmation, and attempts to stop it. |
| `note [text]` | Creates a local quick note. |
| `exec [command]` | Runs a local PowerShell command without elevation. |

Unprefixed text is sent to the configured AI provider or routed to web search if chat is not configured.

### AI Studio and Image Gen

- Chat uses OpenRouter by default or a custom endpoint compatible with the OpenAI chat-completions API.
- Suggested OpenRouter models include `openrouter/free`, `cognitivecomputations/dolphin-mistral-24b-venice-edition:free`, and `nvidia/nemotron-3-ultra:free`; a custom model slug can also be entered.
- HTTP 429 or 503 responses from a selected OpenRouter model trigger a retry with `openrouter/free`.
- Chat history is separated by provider and supports Markdown and GitHub-Flavored Markdown.
- The Rust backend validates the configured API endpoint and reports request errors.
- Image Gen opens `https://perchance.org/ai-text-to-image-generator` directly in a native child WebView. HUD//OS does not inject prompts into the site.

### Web Browser and AdBlock

- Browser and Perchance run in native Tauri/WebView2 child WebViews rather than iframes.
- The browser provides address navigation, back, forward, reload, local bookmarks, quick links, and loading status.
- The Shield toggle controls network filtering and cosmetic rules; a counter reports blocked requests for the session.
- The Rust `adblock` crate loads EasyList with a local cache and fallback rules.
- Windows WebView2 interception blocks matching ad and tracking requests while preserving required Perchance and Cloudflare hosts.
- Cosmetic selectors are derived from the current URL and combined with structural selectors for common advertising elements.
- Child WebView bounds follow their React containers; hidden WebViews can be shown again without being recreated on every module change.

### Downloads

- Formats: MP4, MP3, WEBM, Best, and Images / Gallery (Original).
- Users can select a destination with the native folder picker or use Downloads, Videos, and Music shortcuts.
- The queue reports status, progress, and output messages and supports cancellation.
- yt-dlp is checked on `PATH` and provisioned on demand in the application data directory.
- FFmpeg is checked on `PATH` and provisioned on demand for supported download and conversion operations.
- gallery-dl handles supported DeviantArt, Pixiv, ArtStation, Imgur, and direct image URLs. Active releases are published on Codeberg; the Windows executable is installed after SHA-256 verification.
- YouTube, TikTok, and Medal.tv downloads rely on current yt-dlp extractors and accessible media. HUD//OS has no native Medal fallback and does not remove watermarks or bypass DRM/access controls.
- Download support may change with third-party services and can require authentication or cookies that HUD//OS does not provide.

### Media Library and Player

- Lists audio and video from known folders and user-configured library directories.
- Default categories include SFX, Music, MP4, VFX Material, Movies, and NSFW.
- Provides a persistent playback queue and mini-player, with play/pause, previous/next, seek, volume, and eject controls.
- Eject pauses playback, clears the media source, and unloads the media element.
- Video supports theater mode, Fullscreen API with a Tauri fallback, `fullscreenchange` handling, and Picture-in-Picture when supported.
- Child WebViews are hidden when opening Media or entering theater/fullscreen to avoid covering the player.

### Application Launcher

- Built-in shortcuts include Steam, Discord, Spotify, VS Code, OBS Studio, VLC, and Windows Terminal.
- Users can add, edit, and remove shortcuts containing a display name, icon, and executable path or URI.
- Shortcuts are persisted in a local JSON file under the application's configuration directory.

### Processes and System

- Lists active processes with PID, name, RAM, and CPU; supports filtering and sorting.
- Refreshes every three seconds while the module is active.
- Process termination requires confirmation. The backend protects HUD//OS and known essential processes.
- The Windows memory action requests working-set trimming for non-critical processes and reports available memory before and after. It does not terminate processes and does not guarantee a specific amount of freed physical memory.

### File Converter

- Accepts files through drag-and-drop or the native picker and reports per-file status and progress.
- Video formats: MP4, WEBM, MKV, GIF, and Discord presets targeting 10 MB or 25 MB.
- Audio formats: MP3, WAV, OGG, and FLAC.
- Image formats: PNG, JPG, and WEBP.
- Default output directory: `Downloads\HUD-OS-Converted`. The directory is created when a conversion starts or the output-folder action is used.
- Uses FFmpeg for media conversion and Rust's `image` crate for image conversion. Quality adjustment applies to JPEG; the current PNG and lossless WebP encoders do not expose lossy visual quality controls.

### Terminal, Macros, Clipboard, Notes, and Vault

- The PowerShell terminal runs locally without elevation, streams output, enforces a 120-second timeout, and caps emitted output at 1 MB.
- Macros are stored locally and support launching apps, opening URLs, running PowerShell commands, and stopping processes. Shell and process actions require confirmation.
- Clipboard monitoring is disabled by default. When enabled, it records text and links locally, avoids consecutive duplicates, and supports searching, pinning, copying, and sending links to Downloads.
- Notes are stored locally and support Markdown preview, search, and tags.
- The local `vault.enc` file uses AES-256-GCM with a key derived by PBKDF2-SHA256 using 600,000 iterations. The master password is not stored and cannot be recovered.
- Vault secrets copied to the clipboard are excluded from HUD//OS clipboard history and are cleared after 20 seconds if the clipboard has not changed.

### Settings and Sound Effects

- General and AI settings include the provider, endpoint, API key, model, and Perchance information.
- Appearance settings include RGB color controls, HEX values, five presets, default restoration, local or remote wallpaper, opacity, blur, and darkening.
- Quick CSS is saved locally and injected in real time, with an enable/disable control.
- Sound effects are synthesized with the Web Audio API and include click, command, success, error, and toggle tones with enable, volume, and test controls.
- About includes application information and the maintainer profile link.
- Appearance, audio, AI settings, and other preferences are persisted locally.

## Backend and Tauri Commands

Rust modules provide:

- Application launching and local shortcut management.
- yt-dlp and gallery-dl downloads, tool provisioning, cancellation, and progress events.
- FFmpeg provisioning and media conversion.
- System telemetry and media-library discovery.
- Process listing, termination, and Windows working-set optimization.
- PowerShell command execution and streamed output events.
- Encrypted vault operations and optional clipboard monitoring.
- Native child WebView creation, bounds, visibility, navigation, and lifecycle management.
- AdBlock enable/disable and blocked-request count.
- External URL, provider key page, Downloads folder, and converter output folder launching.

`sysinfo` provides CPU, memory, process, and disk data. The telemetry UI polls every three seconds while the window is visible and focused.

## Local Persistence

- **`localStorage`:** AI settings and provider-specific chat history, theme and SFX settings, download destination and queue, playlist and current track, activity history, bookmarks, notes, clipboard history, macros, and AdBlock state.
- **Application config directory:** shortcuts and media-library folder overrides in JSON; encrypted vault data in `vault.enc`.
- **Application data directory:** provisioned media-tool executables, WebView2 profiles, and EasyList cache.
- Media files remain in the user's folders. HUD//OS indexes and plays them rather than copying them into its library.

## Source Layout

```text
src/
  App.tsx
  main.tsx
  style.css
  types.ts
  utils.ts
  components/
    layout/       # TopBar, CommandBar, Sidebar, and RightPanel
    modules/      # AI, browser, downloads, media, apps, processes,
                  # converter, terminal/macros, vault/notes, and settings
  services/       # AI and sound-effect services
  store/          # Local application state
src-tauri/
  src/main.rs     # Tauri startup, WebViews, AdBlock, and commands
  src/lib.rs      # Downloads, media, shortcuts, chat, and shared utilities
  src/process_tools.rs
  src/conversion.rs
  src/terminal_tools.rs
  src/secure_vault.rs
  capabilities/   # Tauri permissions
  icons/          # Desktop and installer icons
  Cargo.toml
  tauri.conf.json
```

`node_modules/`, `src-tauri/target/`, and `dist/` are generated dependencies or build outputs.

## Dependencies

### Frontend

- React 19 and React DOM
- TypeScript 5.8 and Vite 6
- Tauri API 2 and the Tauri dialog plugin
- `react-markdown` and `remark-gfm`
- Web Audio API for sound effects

### Rust

- Tauri 2, `adblock`, `sysinfo`, `reqwest` with Rustls
- `serde`, `serde_json`, `dirs`, `open`, and `zip`
- `aes-gcm`, `pbkdf2`, `sha2`, and `rand`
- `arboard` and `image`
- On Windows: `webview2-com` and the `windows` crate

## Build and Validation

Development requires Node.js and npm, Rust with the MSVC toolchain, the Windows prerequisites listed by Tauri, and WebView2 Runtime.

```powershell
npm install
npm run build
cargo check --manifest-path src-tauri\Cargo.toml
cargo test --manifest-path src-tauri\Cargo.toml
npm run tauri dev
npm run tauri build
```

The Tauri bundle is configured for NSIS. Build outputs are written under `src-tauri\target\release`; the installer is under `src-tauri\target\release\bundle\nsis`.

## Operational Notes

- AI chat requires an OpenRouter key or credentials for a compatible custom endpoint.
- Perchance, AI providers, EasyList updates, downloads, and on-demand tool provisioning require internet access.
- The first FFmpeg installation may download a large archive.
- Network interception for the built-in AdBlock is implemented for Windows WebView2.
