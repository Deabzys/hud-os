# Changelog

All notable changes to HUD//OS are documented here.

## [1.0.0] - 2026-12-01

Initial open-source release:

- Added the React 19 and TypeScript desktop interface powered by Tauri 2 and Rust.
- Added the global command bar and command help for `help`, `open`, `dl`, `mp3`, `img`, `web`, `search`, `play`, `kill`, `note`, and `exec`.
- Added OpenRouter and custom OpenAI-compatible chat, with local provider-specific history and retry behavior for selected OpenRouter errors.
- Added the official Perchance image-generation site in a native child WebView.
- Added the WebView2 browser with bookmarks, EasyList-based network blocking, cosmetic filters, and a session Shield control.
- Added yt-dlp video/audio downloads, on-demand FFmpeg provisioning, queue progress, destination selection, and cancellation.
- Added gallery downloads through gallery-dl for supported DeviantArt, Pixiv, ArtStation, Imgur, and direct image URLs, with SHA-256 validation of the provisioned Windows executable.
- Added local media-library categories, a persistent playback queue and mini-player, theater mode, fullscreen, and Picture-in-Picture support.
- Added built-in and custom application shortcuts.
- Added process listing, filtering, confirmed termination, and Windows working-set trimming.
- Added queued video, audio, and image conversion, including Discord size presets.
- Added a local PowerShell terminal, output events, and saved macros with confirmation for shell and process actions.
- Added optional local clipboard history, Markdown notes, and an AES-256-GCM encrypted local vault.
- Added theme presets, color controls, wallpaper customization, Quick CSS, and Web Audio API sound effects.

### Known limitations

- Download support depends on third-party extractors and the current availability of each service. Medal.tv uses standard yt-dlp extraction; HUD//OS does not provide a native Medal fallback or remove watermarks.
- AI chat and Perchance require network access. AI chat also requires a user-provided provider key.
- Network interception for the built-in AdBlock is implemented for Windows WebView2.
