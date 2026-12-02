# Contributing to HUD//OS

Contributions are welcome. Please keep changes focused, follow the existing Rust and TypeScript conventions, and document user-visible behavior.

## Development Workflow

1. Fork the repository and clone your fork.
2. Create a focused branch from `main`, for example `feat/gallery-downloads` or `fix/player-fullscreen`.
3. Install dependencies with `npm install`.
4. Make the smallest change that fully addresses the issue.
5. Run the relevant validation commands:

   ```powershell
   npm run build
   cargo check --manifest-path src-tauri\Cargo.toml
   cargo test --manifest-path src-tauri\Cargo.toml
   ```

6. If the change affects the desktop application, also run `npm run tauri dev` and verify the affected flow on Windows.
7. Open a pull request with a concise summary, motivation, test results, and screenshots for visible UI changes.

## Guidelines

- Do not commit credentials, API keys, `.env` files, vault files, personal data, build output, or dependency directories.
- Keep secrets and user data local. Do not add telemetry or upload clipboard, vault, notes, or media-library contents.
- Do not add watermark removal, DRM circumvention, or access-control bypass behavior.
- Add focused tests for new Rust behavior where practical.
- Keep documentation in English and update it when behavior or setup instructions change.
- Use clear, conventional commit messages.
