mod conversion;
mod process_tools;
mod secure_vault;
mod terminal_tools;

pub use conversion::{open_conversion_output_impl, start_conversion_impl, ConversionProgress};
pub use process_tools::{
    kill_process_impl, list_processes_impl, optimize_memory_impl, MemoryOptimizationResult,
    ProcessInfo,
};
pub use secure_vault::{
    clear_clipboard_impl, set_clipboard_monitor_impl, vault_exists_impl, vault_load_impl,
    vault_save_impl, write_clipboard_text_impl, write_secret_clipboard_text_impl,
};
pub use terminal_tools::{run_shell_command_impl, ShellComplete, ShellOutput};

use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{BufRead, BufReader, Cursor, Read},
    path::{Path, PathBuf},
    process::{Child, Command, ExitStatus, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex, OnceLock,
    },
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use sha2::Digest;
use sysinfo::{Disks, System};
use tauri::{AppHandle, Emitter, Manager};

static SHORTCUT_LOCK: Mutex<()> = Mutex::new(());
static LIBRARY_LOCK: Mutex<()> = Mutex::new(());
static FFMPEG_INSTALL_LOCK: Mutex<()> = Mutex::new(());

const LIBRARY_FOLDER_DEFINITIONS: [(&str, &str, &str); 6] = [
    ("sfx", "SFX", "sfx"),
    ("musica", "MÚSICA", "musica"),
    ("mp4", "MP4", "mp4"),
    ("vfx-material", "VFX MATERIAL", "vfx material"),
    ("filmes", "FILMES", "filmes"),
    ("nsfw", "NSFW", "nsfw"),
];

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgress {
    pub id: String,
    pub percent: Option<f32>,
    pub status: String,
    pub message: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemStats {
    pub cpu_percent: f32,
    pub memory_used: u64,
    pub memory_total: u64,
    pub disk_used: u64,
    pub disk_total: u64,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaFile {
    pub name: String,
    pub path: String,
    pub kind: String,
    pub size: u64,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatCompletionMessage {
    pub role: String,
    pub content: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaLibraryFolder {
    pub id: String,
    pub name: String,
    pub path: String,
    pub custom: bool,
    pub available: bool,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppShortcut {
    pub id: String,
    pub name: String,
    pub icon: String,
    pub target: String,
}

#[derive(Default)]
pub struct DownloadManager {
    jobs: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
}

impl DownloadManager {
    pub fn shared_jobs(&self) -> Arc<Mutex<HashMap<String, Arc<AtomicBool>>>> {
        Arc::clone(&self.jobs)
    }
}

fn lock_error<T>(error: std::sync::PoisonError<T>) -> T {
    error.into_inner()
}

fn downloads_directory() -> Result<PathBuf, String> {
    dirs::download_dir().ok_or_else(|| "Não foi possível localizar a pasta Downloads.".to_string())
}

pub fn open_downloads_folder_impl() -> Result<(), String> {
    let directory = downloads_directory()?;
    open::that(&directory)
        .map_err(|error| format!("Não foi possível abrir a pasta Downloads: {error}"))
}

pub fn open_external_url_impl(url: &str) -> Result<(), String> {
    let parsed =
        reqwest::Url::parse(url.trim()).map_err(|error| format!("URL inválida: {error}"))?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err("Só é possível abrir endereços HTTP ou HTTPS.".to_string());
    }
    open::that(parsed.as_str()).map_err(|error| format!("Não foi possível abrir a URL: {error}"))
}

fn shortcut_file(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = app
        .path()
        .app_config_dir()
        .map_err(|error| format!("Não foi possível acessar a configuração local: {error}"))?;
    fs::create_dir_all(&directory)
        .map_err(|error| format!("Não foi possível criar a pasta de configuração: {error}"))?;
    Ok(directory.join("shortcuts.json"))
}

fn read_shortcuts(path: &Path) -> Result<Vec<AppShortcut>, String> {
    if !path.exists() {
        return Ok(Vec::new());
    }
    let contents = fs::read(path).map_err(|error| format!("Falha ao ler atalhos: {error}"))?;
    serde_json::from_slice(&contents)
        .map_err(|error| format!("Arquivo de atalhos inválido: {error}"))
}

fn write_shortcuts(path: &Path, shortcuts: &[AppShortcut]) -> Result<(), String> {
    let data = serde_json::to_vec_pretty(shortcuts)
        .map_err(|error| format!("Falha ao serializar atalhos: {error}"))?;
    fs::write(path, data).map_err(|error| format!("Falha ao salvar atalhos: {error}"))
}

fn validate_shortcut(shortcut: &AppShortcut) -> Result<(), String> {
    if shortcut.name.trim().is_empty() {
        return Err("Informe um nome para o atalho.".to_string());
    }
    if shortcut.name.chars().count() > 48 || shortcut.icon.chars().count() > 12 {
        return Err("O nome ou ícone do atalho excede o limite permitido.".to_string());
    }

    let target = shortcut.target.trim();
    if target.is_empty() || target.chars().any(char::is_control) {
        return Err("Informe um caminho .exe ou uma URI válida.".to_string());
    }

    if Path::new(target)
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| extension.eq_ignore_ascii_case("exe"))
    {
        if !Path::new(target).is_file() {
            return Err("O executável selecionado não existe mais.".to_string());
        }
        return Ok(());
    }

    let Some((scheme, remainder)) = target.split_once(':') else {
        return Err("O destino deve ser um arquivo .exe ou uma URI com protocolo.".to_string());
    };
    if scheme.is_empty()
        || !scheme.chars().enumerate().all(|(index, character)| {
            character.is_ascii_alphanumeric() || (index > 0 && matches!(character, '+' | '.' | '-'))
        })
        || remainder.trim().is_empty()
        || target.chars().any(char::is_whitespace)
    {
        return Err("A URI do atalho não é válida.".to_string());
    }
    Ok(())
}

pub fn list_shortcuts_impl(app: &AppHandle) -> Result<Vec<AppShortcut>, String> {
    let _guard = SHORTCUT_LOCK.lock().unwrap_or_else(lock_error);
    read_shortcuts(&shortcut_file(app)?)
}

pub fn save_shortcut_impl(
    app: &AppHandle,
    mut shortcut: AppShortcut,
) -> Result<Vec<AppShortcut>, String> {
    validate_shortcut(&shortcut)?;
    static NEXT_ID: AtomicU64 = AtomicU64::new(1);
    let _guard = SHORTCUT_LOCK.lock().unwrap_or_else(lock_error);
    let path = shortcut_file(app)?;
    let mut shortcuts = read_shortcuts(&path)?;

    if shortcut.id.trim().is_empty() {
        let timestamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|error| error.to_string())?
            .as_millis();
        shortcut.id = format!(
            "shortcut-{timestamp}-{}",
            NEXT_ID.fetch_add(1, Ordering::Relaxed)
        );
    }
    if let Some(existing) = shortcuts.iter_mut().find(|item| item.id == shortcut.id) {
        *existing = shortcut;
    } else {
        shortcuts.push(shortcut);
    }
    write_shortcuts(&path, &shortcuts)?;
    Ok(shortcuts)
}

pub fn delete_shortcut_impl(app: &AppHandle, id: &str) -> Result<Vec<AppShortcut>, String> {
    let _guard = SHORTCUT_LOCK.lock().unwrap_or_else(lock_error);
    let path = shortcut_file(app)?;
    let mut shortcuts = read_shortcuts(&path)?;
    let old_len = shortcuts.len();
    shortcuts.retain(|shortcut| shortcut.id != id);
    if shortcuts.len() == old_len {
        return Err("O atalho solicitado não foi encontrado.".to_string());
    }
    write_shortcuts(&path, &shortcuts)?;
    Ok(shortcuts)
}

fn launch_target(target: &str) -> Result<(), String> {
    if target.contains(':') && !Path::new(target).exists() {
        return open::that(target).map_err(|error| format!("Falha ao abrir {target}: {error}"));
    }
    Command::new(target)
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("Falha ao iniciar {target}: {error}"))
}

pub fn launch_app_impl(app: &AppHandle, app_name: &str) -> Result<(), String> {
    let name = app_name.trim();
    let target = match name.to_lowercase().as_str() {
        "steam" => Some("steam://open/main".to_string()),
        "discord" => Some("discord://".to_string()),
        "spotify" => Some("spotify:".to_string()),
        "vscode" | "code" => Some("code".to_string()),
        "obs" => Some("obs64".to_string()),
        "vlc" => Some("vlc".to_string()),
        "terminal" | "windows terminal" => Some("wt".to_string()),
        _ => None,
    };

    if let Some(target) = target {
        return launch_target(&target);
    }

    let shortcuts = list_shortcuts_impl(app)?;
    let shortcut = shortcuts
        .iter()
        .find(|shortcut| shortcut.id == name || shortcut.name.eq_ignore_ascii_case(name))
        .ok_or_else(|| format!("Atalho não reconhecido: {name}"))?;
    launch_target(&shortcut.target)
}

fn ytdlp_is_runnable(path: &Path) -> bool {
    let mut signature = [0_u8; 2];
    let has_windows_signature = fs::File::open(path)
        .and_then(|mut file| file.read_exact(&mut signature))
        .is_ok()
        && &signature == b"MZ";
    has_windows_signature
        && Command::new(path)
            .arg("--version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|status| status.success())
}

fn ffmpeg_is_runnable(path: &Path) -> bool {
    Command::new(path)
        .arg("-version")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

pub async fn ensure_ytdlp(app: &AppHandle) -> Result<PathBuf, String> {
    if Command::new("yt-dlp")
        .arg("--version")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
    {
        return Ok(PathBuf::from("yt-dlp"));
    }

    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("Não foi possível acessar os dados do aplicativo: {error}"))?;
    let bin_dir = data_dir.join("bin");
    fs::create_dir_all(&bin_dir)
        .map_err(|error| format!("Não foi possível criar {}: {error}", bin_dir.display()))?;
    let executable = bin_dir.join("yt-dlp.exe");
    if ytdlp_is_runnable(&executable) {
        return Ok(executable);
    }
    if executable.exists() {
        fs::remove_file(&executable).map_err(|error| {
            format!("O yt-dlp local está inválido e não pôde ser substituído: {error}")
        })?;
    }

    app.emit(
        "downloader-status",
        "Instalando motor yt-dlp pela primeira vez...",
    )
    .map_err(|error| format!("Não foi possível informar o status do downloader: {error}"))?;

    let response = reqwest::Client::builder()
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|error| format!("Falha ao preparar o download do yt-dlp: {error}"))?
        .get("https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe")
        .header(reqwest::header::USER_AGENT, "HUD-OS")
        .send()
        .await
        .map_err(|error| format!("Falha ao baixar yt-dlp do GitHub: {error}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "O GitHub respondeu HTTP {} ao baixar yt-dlp.",
            response.status()
        ));
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|error| format!("Falha ao ler o binário do yt-dlp: {error}"))?;
    if bytes.len() < 64 || !bytes.starts_with(b"MZ") {
        return Err("O arquivo baixado não parece ser um executável yt-dlp válido.".to_string());
    }

    static NEXT_TEMP_ID: AtomicU64 = AtomicU64::new(1);
    let temporary = bin_dir.join(format!(
        "yt-dlp-{}-{}.download",
        std::process::id(),
        NEXT_TEMP_ID.fetch_add(1, Ordering::Relaxed)
    ));
    if let Err(error) = fs::write(&temporary, &bytes) {
        let _ = fs::remove_file(&temporary);
        return Err(format!("Falha ao gravar o binário do yt-dlp: {error}"));
    }
    if let Err(error) = fs::rename(&temporary, &executable) {
        let _ = fs::remove_file(&temporary);
        if ytdlp_is_runnable(&executable) {
            return Ok(executable);
        }
        return Err(format!("Falha ao instalar o binário do yt-dlp: {error}"));
    }
    if !ytdlp_is_runnable(&executable) {
        let _ = fs::remove_file(&executable);
        return Err("O yt-dlp foi baixado, mas não conseguiu iniciar.".to_string());
    }
    Ok(executable)
}

pub async fn ensure_ffmpeg(app: &AppHandle) -> Result<PathBuf, String> {
    let path_binary = PathBuf::from("ffmpeg");
    if ffmpeg_is_runnable(&path_binary) {
        return Ok(path_binary);
    }

    #[cfg(target_os = "windows")]
    {
        const MAX_ARCHIVE_BYTES: u64 = 250 * 1024 * 1024;
        const MAX_EXTRACTED_BYTES: u64 = 1024 * 1024 * 1024;

        let data_dir = app
            .path()
            .app_data_dir()
            .map_err(|error| format!("Não foi possível acessar os dados do aplicativo: {error}"))?;
        let bin_dir = data_dir.join("bin");
        fs::create_dir_all(&bin_dir)
            .map_err(|error| format!("Não foi possível criar {}: {error}", bin_dir.display()))?;
        let install_dir = bin_dir.join("ffmpeg");
        let executable = install_dir.join("bin").join("ffmpeg.exe");
        if ffmpeg_is_runnable(&executable) {
            return Ok(executable);
        }

        let url = match std::env::consts::ARCH {
            "x86_64" => "https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/latest/ffmpeg-n9.1-latest-win64-gpl-shared-9.1.zip",
            "aarch64" => "https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/latest/ffmpeg-n9.1-latest-winarm64-gpl-shared-9.1.zip",
            architecture => {
                return Err(format!(
                    "Não há um pacote FFmpeg automático para a arquitetura {architecture}."
                ))
            }
        };

        app.emit(
            "downloader-status",
            "Preparando FFmpeg pela primeira vez (download de aproximadamente 90 MB)...",
        )
        .map_err(|error| format!("Não foi possível informar o status do downloader: {error}"))?;

        let response = reqwest::Client::builder()
            .timeout(Duration::from_secs(600))
            .build()
            .map_err(|error| format!("Falha ao preparar o download do FFmpeg: {error}"))?
            .get(url)
            .header(reqwest::header::USER_AGENT, "HUD-OS")
            .send()
            .await
            .map_err(|error| format!("Falha ao baixar FFmpeg do GitHub: {error}"))?;
        if !response.status().is_success() {
            return Err(format!(
                "O GitHub respondeu HTTP {} ao baixar FFmpeg.",
                response.status()
            ));
        }
        if response
            .content_length()
            .is_some_and(|length| length > MAX_ARCHIVE_BYTES)
        {
            return Err("O pacote FFmpeg excede o limite de tamanho permitido.".to_string());
        }
        let archive_bytes = response
            .bytes()
            .await
            .map_err(|error| format!("Falha ao ler o pacote FFmpeg: {error}"))?;
        if archive_bytes.len() as u64 > MAX_ARCHIVE_BYTES {
            return Err("O pacote FFmpeg excede o limite de tamanho permitido.".to_string());
        }

        static NEXT_TEMP_ID: AtomicU64 = AtomicU64::new(1);
        let install_id = format!(
            "{}-{}",
            std::process::id(),
            NEXT_TEMP_ID.fetch_add(1, Ordering::Relaxed)
        );
        let staging_dir = bin_dir.join(format!("ffmpeg-install-{install_id}"));
        let staging_bin_dir = staging_dir.join("bin");
        fs::create_dir_all(&staging_bin_dir).map_err(|error| {
            format!("Não foi possível preparar a instalação do FFmpeg: {error}")
        })?;

        let extraction_result = (|| {
            let mut archive = zip::ZipArchive::new(Cursor::new(archive_bytes))
                .map_err(|error| format!("O pacote FFmpeg está inválido: {error}"))?;
            let mut extracted_bytes = 0_u64;
            let mut copied_files = 0_u64;

            for index in 0..archive.len() {
                let mut entry = archive
                    .by_index(index)
                    .map_err(|error| format!("Não foi possível ler o pacote FFmpeg: {error}"))?;
                if entry.is_dir() {
                    continue;
                }

                let components: Vec<_> = entry.name().split('/').collect();
                let (target_dir, filename) = match components.as_slice() {
                    [_, "bin", filename] if !filename.is_empty() => (&staging_bin_dir, *filename),
                    [_, filename] if !filename.is_empty() => (&staging_dir, *filename),
                    _ => continue,
                };
                if filename == "." || filename == ".." {
                    continue;
                }
                extracted_bytes = extracted_bytes.saturating_add(entry.size());
                if extracted_bytes > MAX_EXTRACTED_BYTES {
                    return Err(
                        "O conteúdo descompactado do FFmpeg excede o limite permitido.".to_string(),
                    );
                }

                let target = target_dir.join(filename);
                let mut output = fs::File::create(&target).map_err(|error| {
                    format!("Não foi possível gravar {}: {error}", target.display())
                })?;
                std::io::copy(&mut entry, &mut output)
                    .map_err(|error| format!("Falha ao extrair {}: {error}", target.display()))?;
                copied_files += 1;
            }
            if copied_files == 0 || !ffmpeg_is_runnable(&staging_bin_dir.join("ffmpeg.exe")) {
                return Err("O pacote baixado não contém um FFmpeg executável.".to_string());
            }
            Ok(())
        })();

        if let Err(error) = extraction_result {
            let _ = fs::remove_dir_all(&staging_dir);
            return Err(error);
        }

        let _install_guard = FFMPEG_INSTALL_LOCK.lock().unwrap_or_else(lock_error);
        if ffmpeg_is_runnable(&executable) {
            let _ = fs::remove_dir_all(&staging_dir);
            return Ok(executable);
        }
        if install_dir.exists() {
            fs::remove_dir_all(&install_dir).map_err(|error| {
                let _ = fs::remove_dir_all(&staging_dir);
                format!("Não foi possível substituir a instalação inválida do FFmpeg: {error}")
            })?;
        }
        if let Err(error) = fs::rename(&staging_dir, &install_dir) {
            let _ = fs::remove_dir_all(&staging_dir);
            if ffmpeg_is_runnable(&executable) {
                return Ok(executable);
            }
            return Err(format!("Falha ao instalar o FFmpeg: {error}"));
        }
        if !ffmpeg_is_runnable(&executable) {
            let _ = fs::remove_dir_all(&install_dir);
            return Err("O FFmpeg foi instalado, mas não conseguiu iniciar.".to_string());
        }
        return Ok(executable);
    }

    #[cfg(not(target_os = "windows"))]
    {
        Err("FFmpeg não foi encontrado no PATH.".to_string())
    }
}

#[derive(Deserialize)]
struct GalleryDlRelease {
    tag_name: String,
    assets: Vec<GalleryDlAsset>,
}

#[derive(Deserialize)]
struct GalleryDlAsset {
    name: String,
    browser_download_url: String,
}

fn gallery_dl_is_runnable(path: &Path) -> bool {
    let mut signature = [0_u8; 2];
    fs::File::open(path)
        .and_then(|mut file| file.read_exact(&mut signature))
        .is_ok()
        && &signature == b"MZ"
        && Command::new(path)
            .arg("--version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|status| status.success())
}

pub async fn ensure_gallery_dl(app: &AppHandle) -> Result<PathBuf, String> {
    for candidate in ["gallery-dl", "gallery-dl.exe"] {
        if Command::new(candidate)
            .arg("--version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|status| status.success())
        {
            return Ok(PathBuf::from(candidate));
        }
    }

    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("Não foi possível acessar os dados do aplicativo: {error}"))?;
    let bin_dir = data_dir.join("bin");
    fs::create_dir_all(&bin_dir)
        .map_err(|error| format!("Não foi possível criar {}: {error}", bin_dir.display()))?;
    let executable = bin_dir.join("gallery-dl.exe");
    if gallery_dl_is_runnable(&executable) {
        return Ok(executable);
    }
    if executable.exists() {
        fs::remove_file(&executable).map_err(|error| {
            format!("O gallery-dl local está inválido e não pôde ser substituído: {error}")
        })?;
    }

    app.emit(
        "downloader-status",
        "Preparando gallery-dl pela primeira vez (aproximadamente 23 MB)...",
    )
    .map_err(|error| format!("Não foi possível informar o status do Downloader: {error}"))?;

    // gallery-dl moved active releases to Codeberg; GitHub's latest release has no assets.
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(120))
        .user_agent("HUD-OS gallery-dl installer")
        .build()
        .map_err(|error| format!("Falha ao preparar o download do gallery-dl: {error}"))?;
    let release: GalleryDlRelease = client
        .get("https://codeberg.org/api/v1/repos/mikf/gallery-dl/releases/latest")
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|error| format!("Falha ao consultar a release oficial do gallery-dl: {error}"))?
        .json()
        .await
        .map_err(|error| format!("Resposta inválida da release gallery-dl: {error}"))?;
    if !release
        .tag_name
        .chars()
        .all(|character| character.is_ascii_alphanumeric() || matches!(character, '.' | '-' | '_'))
    {
        return Err("A release do gallery-dl contém um identificador inválido.".to_string());
    }
    let asset_url = release
        .assets
        .iter()
        .find(|asset| asset.name == "gallery-dl.exe")
        .map(|asset| asset.browser_download_url.as_str())
        .ok_or_else(|| "A release oficial não contém o executável gallery-dl.exe.".to_string())?;
    let parsed_asset_url = reqwest::Url::parse(asset_url)
        .map_err(|error| format!("URL inválida do executável gallery-dl: {error}"))?;
    if parsed_asset_url.scheme() != "https" || parsed_asset_url.host_str() != Some("codeberg.org") {
        return Err("A release informou um host não confiável para gallery-dl.".to_string());
    }

    let checksum_url = format!(
        "https://codeberg.org/mikf/gallery-dl/releases/download/{}/SHA256SUMS",
        release.tag_name
    );
    let checksums = client
        .get(checksum_url)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|error| {
            format!("Não foi possível obter o checksum oficial do gallery-dl: {error}")
        })?
        .text()
        .await
        .map_err(|error| format!("Falha ao ler o checksum do gallery-dl: {error}"))?;
    let expected_hash = checksums
        .lines()
        .filter_map(|line| {
            let mut fields = line.split_whitespace();
            let hash = fields.next()?;
            let name = fields.last()?;
            (name == "gallery-dl.exe").then_some(hash.to_ascii_lowercase())
        })
        .next()
        .ok_or_else(|| "O checksum oficial não lista gallery-dl.exe.".to_string())?;
    if expected_hash.len() != 64 || !expected_hash.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err("O checksum oficial do gallery-dl tem formato inválido.".to_string());
    }

    const MAX_GALLERY_DL_BYTES: u64 = 100 * 1024 * 1024;
    let response = client
        .get(parsed_asset_url)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|error| format!("Falha ao baixar gallery-dl: {error}"))?;
    if response
        .content_length()
        .is_some_and(|length| length > MAX_GALLERY_DL_BYTES)
    {
        return Err("O executável gallery-dl excede o limite de tamanho permitido.".to_string());
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|error| format!("Falha ao ler gallery-dl: {error}"))?;
    if bytes.len() as u64 > MAX_GALLERY_DL_BYTES || !bytes.starts_with(b"MZ") {
        return Err("O download não parece ser um executável gallery-dl válido.".to_string());
    }
    let actual_hash = format!("{:x}", sha2::Sha256::digest(&bytes));
    if actual_hash != expected_hash {
        return Err(
            "O checksum do executável gallery-dl não corresponde à release oficial.".to_string(),
        );
    }

    static NEXT_TEMP_ID: AtomicU64 = AtomicU64::new(1);
    let temporary = bin_dir.join(format!(
        "gallery-dl-{}-{}.download",
        std::process::id(),
        NEXT_TEMP_ID.fetch_add(1, Ordering::Relaxed)
    ));
    fs::write(&temporary, &bytes)
        .map_err(|error| format!("Falha ao gravar gallery-dl temporário: {error}"))?;
    if let Err(error) = fs::rename(&temporary, &executable) {
        let _ = fs::remove_file(&temporary);
        if gallery_dl_is_runnable(&executable) {
            return Ok(executable);
        }
        return Err(format!("Falha ao instalar gallery-dl: {error}"));
    }
    if !gallery_dl_is_runnable(&executable) {
        let _ = fs::remove_file(&executable);
        return Err("gallery-dl foi baixado, mas não conseguiu iniciar.".to_string());
    }
    Ok(executable)
}

pub fn install_media_tools_impl() -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;

        match Command::new("winget")
            .arg("--version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
        {
            Ok(status) if status.success() => {}
            Ok(_) => return Err("O WinGet não conseguiu iniciar.".to_string()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Err(
                    "O WinGet não foi encontrado. Instale o App Installer da Microsoft."
                        .to_string(),
                )
            }
            Err(error) => return Err(format!("Falha ao verificar o WinGet: {error}")),
        }

        let script = concat!(
            "$ErrorActionPreference = 'Stop'; ",
            "winget install --id yt-dlp.yt-dlp --exact --accept-source-agreements --accept-package-agreements; ",
            "if ($LASTEXITCODE -eq 0) { ",
            "winget install --id yt-dlp.FFmpeg --exact --accept-source-agreements --accept-package-agreements ",
            "}; ",
            "Read-Host 'Pressione Enter para fechar esta janela'"
        );
        Command::new("powershell.exe")
            .args(["-NoProfile", "-Command", script])
            .creation_flags(0x00000010)
            .spawn()
            .map(|_| ())
            .map_err(|error| format!("Não foi possível abrir o instalador: {error}"))
    }

    #[cfg(not(target_os = "windows"))]
    {
        Err("O instalador conjunto está disponível somente no Windows.".to_string())
    }
}

fn parse_progress(line: &str) -> Option<f32> {
    line.split_whitespace()
        .find_map(|token| token.strip_suffix('%')?.parse::<f32>().ok())
        .filter(|value| (0.0..=100.0).contains(value))
}

fn emit_download(
    app: &AppHandle,
    id: &str,
    status: &str,
    percent: Option<f32>,
    message: impl Into<String>,
) {
    let _ = app.emit(
        "download-progress",
        DownloadProgress {
            id: id.to_string(),
            percent,
            status: status.to_string(),
            message: message.into(),
        },
    );
}

fn forward_output<R: std::io::Read + Send + 'static>(
    stream: R,
    sender: std::sync::mpsc::Sender<String>,
) -> thread::JoinHandle<()> {
    thread::spawn(move || {
        for line in BufReader::new(stream).lines() {
            match line {
                Ok(line) => {
                    if sender.send(line).is_err() {
                        break;
                    }
                }
                Err(error) => {
                    let _ = sender.send(format!("Falha ao ler saída do yt-dlp: {error}"));
                    break;
                }
            }
        }
    })
}

fn terminate_child_tree(child: &mut Child) {
    #[cfg(target_os = "windows")]
    {
        let process_id = child.id().to_string();
        let terminated = Command::new("taskkill")
            .args(["/PID", process_id.as_str(), "/T", "/F"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|status| status.success());
        if !terminated {
            let _ = child.kill();
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = child.kill();
    }
}

fn run_download(
    app: AppHandle,
    jobs: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
    id: String,
    cancelled: Arc<AtomicBool>,
    mut child: Child,
) {
    let (sender, receiver) = std::sync::mpsc::channel();
    let mut readers = Vec::new();
    if let Some(stdout) = child.stdout.take() {
        readers.push(forward_output(stdout, sender.clone()));
    }
    if let Some(stderr) = child.stderr.take() {
        readers.push(forward_output(stderr, sender.clone()));
    }
    drop(sender);

    let mut output_tail = std::collections::VecDeque::with_capacity(8);
    let exit_status: Result<ExitStatus, String> = loop {
        if cancelled.load(Ordering::Relaxed) {
            terminate_child_tree(&mut child);
            break child.wait().map_err(|error| error.to_string());
        }

        match child.try_wait() {
            Ok(Some(status)) => break Ok(status),
            Ok(None) => match receiver.recv_timeout(Duration::from_millis(100)) {
                Ok(line) => {
                    if !line.trim().is_empty() {
                        if output_tail.len() == 8 {
                            output_tail.pop_front();
                        }
                        output_tail.push_back(line.clone());
                    }
                    emit_download(&app, &id, "running", parse_progress(&line), line);
                }
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                    thread::sleep(Duration::from_millis(100));
                }
            },
            Err(error) => {
                terminate_child_tree(&mut child);
                let _ = child.wait();
                break Err(format!("Falha ao monitorar o download: {error}"));
            }
        }
    };

    for reader in readers {
        if reader.join().is_err() {
            emit_download(
                &app,
                &id,
                "error",
                None,
                "Falha ao ler a saída do downloader.",
            );
        }
    }
    for line in receiver.try_iter() {
        if !line.trim().is_empty() {
            if output_tail.len() == 8 {
                output_tail.pop_front();
            }
            output_tail.push_back(line.clone());
        }
        emit_download(&app, &id, "running", parse_progress(&line), line);
    }

    if cancelled.load(Ordering::Relaxed) {
        emit_download(&app, &id, "cancelled", None, "Download cancelado.");
    } else {
        match exit_status {
            Ok(status) if status.success() => {
                emit_download(&app, &id, "done", Some(100.0), "Download concluído.")
            }
            Ok(status) => emit_download(
                &app,
                &id,
                "error",
                None,
                output_tail
                    .iter()
                    .rev()
                    .find(|line| {
                        let lowered = line.to_lowercase();
                        lowered.contains("error") || lowered.contains("failed")
                    })
                    .cloned()
                    .unwrap_or_else(|| {
                        format!(
                            "yt-dlp terminou com código {}.",
                            status.code().unwrap_or(-1)
                        )
                    }),
            ),
            Err(error) => emit_download(&app, &id, "error", None, error),
        }
    }

    jobs.lock().unwrap_or_else(lock_error).remove(&id);
}

fn run_gallery_download(
    app: AppHandle,
    jobs: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
    id: String,
    cancelled: Arc<AtomicBool>,
    mut child: Child,
) {
    let (sender, receiver) = std::sync::mpsc::channel();
    let mut readers = Vec::new();
    if let Some(stdout) = child.stdout.take() {
        readers.push(forward_output(stdout, sender.clone()));
    }
    if let Some(stderr) = child.stderr.take() {
        readers.push(forward_output(stderr, sender.clone()));
    }
    drop(sender);

    let mut output_tail = std::collections::VecDeque::with_capacity(8);
    let exit_status: Result<ExitStatus, String> = loop {
        if cancelled.load(Ordering::Relaxed) {
            terminate_child_tree(&mut child);
            break child.wait().map_err(|error| error.to_string());
        }
        match child.try_wait() {
            Ok(Some(status)) => break Ok(status),
            Ok(None) => match receiver.recv_timeout(Duration::from_millis(100)) {
                Ok(line) => {
                    if !line.trim().is_empty() {
                        if output_tail.len() == 8 {
                            output_tail.pop_front();
                        }
                        output_tail.push_back(line.clone());
                        emit_download(&app, &id, "running", parse_progress(&line), line);
                    }
                }
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                    thread::sleep(Duration::from_millis(100));
                }
            },
            Err(error) => {
                terminate_child_tree(&mut child);
                let _ = child.wait();
                break Err(format!("Falha ao monitorar gallery-dl: {error}"));
            }
        }
    };

    for reader in readers {
        if reader.join().is_err() {
            emit_download(
                &app,
                &id,
                "error",
                None,
                "Falha ao acompanhar a saída do gallery-dl.",
            );
        }
    }
    for line in receiver.try_iter() {
        if !line.trim().is_empty() {
            if output_tail.len() == 8 {
                output_tail.pop_front();
            }
            output_tail.push_back(line.clone());
            emit_download(&app, &id, "running", parse_progress(&line), line);
        }
    }

    if cancelled.load(Ordering::Relaxed) {
        emit_download(
            &app,
            &id,
            "cancelled",
            None,
            "Download de galeria cancelado.",
        );
    } else {
        match exit_status {
            Ok(status) if status.success() => emit_download(
                &app,
                &id,
                "done",
                Some(100.0),
                "Galeria baixada com sucesso.",
            ),
            Ok(status) => emit_download(
                &app,
                &id,
                "error",
                None,
                output_tail
                    .iter()
                    .rev()
                    .find(|line| {
                        let lowered = line.to_lowercase();
                        lowered.contains("error") || lowered.contains("failed")
                    })
                    .cloned()
                    .unwrap_or_else(|| {
                        format!(
                            "gallery-dl terminou com código {}.",
                            status.code().unwrap_or(-1)
                        )
                    }),
            ),
            Err(error) => emit_download(&app, &id, "error", None, error),
        }
    }
    jobs.lock().unwrap_or_else(lock_error).remove(&id);
}

fn is_supported_gallery_url(url: &reqwest::Url) -> bool {
    let host = url.host_str().unwrap_or_default().to_ascii_lowercase();
    let known_sites = ["deviantart.com", "pixiv.net", "artstation.com", "imgur.com"];
    if known_sites
        .iter()
        .any(|domain| host == *domain || host.ends_with(&format!(".{domain}")))
    {
        return true;
    }
    matches!(
        Path::new(url.path())
            .extension()
            .and_then(|extension| extension.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase()
            .as_str(),
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" | "tif" | "tiff"
    )
}

pub async fn start_download_impl(
    app: AppHandle,
    jobs: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
    url: String,
    format: String,
    destination: Option<String>,
) -> Result<String, String> {
    let url = url.trim().to_string();
    let parsed_url =
        tauri::Url::parse(&url).map_err(|_| "Informe uma URL HTTP ou HTTPS válida.".to_string())?;
    if !matches!(parsed_url.scheme(), "http" | "https") {
        return Err("Informe uma URL HTTP ou HTTPS válida.".to_string());
    }

    let format = format.to_lowercase();
    if !["mp4", "mp3", "webm", "best", "gallery"].contains(&format.as_str()) {
        return Err("Formato inválido. Use mp4, mp3, webm, best ou gallery.".to_string());
    }

    if format == "gallery" {
        if !is_supported_gallery_url(&parsed_url) {
            return Err(
                "O modo Galeria aceita links de DeviantArt, Pixiv, ArtStation, Imgur ou arquivos de imagem diretos."
                    .to_string(),
            );
        }
        let gallery_dl = ensure_gallery_dl(&app).await?;
        let output_dir = match destination.filter(|path| !path.trim().is_empty()) {
            Some(path) => {
                let path = PathBuf::from(path);
                if !path.is_dir() {
                    return Err("A pasta de destino selecionada não existe.".to_string());
                }
                path
            }
            None => downloads_directory()?,
        };
        static NEXT_GALLERY_ID: AtomicU64 = AtomicU64::new(1);
        let id = format!(
            "{}-gallery-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|error| error.to_string())?
                .as_millis(),
            NEXT_GALLERY_ID.fetch_add(1, Ordering::Relaxed)
        );
        let cancelled = Arc::new(AtomicBool::new(false));
        let child = Command::new(gallery_dl)
            .args([
                "--destination",
                output_dir.to_string_lossy().as_ref(),
                "--windows-filenames",
                "--no-input",
                "--no-colors",
            ])
            .arg(url)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| format!("Não foi possível iniciar gallery-dl: {error}"))?;

        jobs.lock()
            .unwrap_or_else(lock_error)
            .insert(id.clone(), Arc::clone(&cancelled));
        let worker_jobs = Arc::clone(&jobs);
        let worker_id = id.clone();
        thread::spawn(move || run_gallery_download(app, worker_jobs, worker_id, cancelled, child));
        return Ok(id);
    }

    let ytdlp = ensure_ytdlp(&app).await?;
    let ffmpeg = ensure_ffmpeg(&app).await?;

    let output_dir = match destination.filter(|path| !path.trim().is_empty()) {
        Some(path) => {
            let path = PathBuf::from(path);
            if !path.is_dir() {
                return Err("A pasta de destino selecionada não existe.".to_string());
            }
            path
        }
        None => downloads_directory()?,
    };

    static NEXT_ID: AtomicU64 = AtomicU64::new(1);
    let id = format!(
        "{}-{}",
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|error| error.to_string())?
            .as_millis(),
        NEXT_ID.fetch_add(1, Ordering::Relaxed)
    );
    let cancelled = Arc::new(AtomicBool::new(false));
    let mut command = Command::new(ytdlp);
    command
        .arg("--ffmpeg-location")
        .arg(ffmpeg)
        .arg("--newline")
        .arg("--progress")
        .arg("--no-colors")
        .arg("--paths")
        .arg(&output_dir)
        .arg("-o")
        .arg("%(title)s.%(ext)s");

    match format.as_str() {
        "mp3" => {
            command.args(["-x", "--audio-format", "mp3"]);
        }
        "mp4" => {
            command
                .args(["-f", "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/best"])
                .args(["--merge-output-format", "mp4"]);
        }
        "webm" => {
            command
                .args(["-f", "bv*[ext=webm]+ba[ext=webm]/b[ext=webm]/best"])
                .args(["--merge-output-format", "webm"]);
        }
        _ => {
            command
                .args(["-f", "bestvideo+bestaudio/best"])
                .args(["--merge-output-format", "mp4"]);
        }
    }
    if matches!(
        parsed_url.host_str(),
        Some("tiktok.com" | "www.tiktok.com" | "vm.tiktok.com" | "vt.tiktok.com")
    ) && matches!(format.as_str(), "mp4" | "best")
    {
        command.args(["-S", "ext:mp4:m4a,res"]);
    }

    let child = command
        .arg(&url)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("Não foi possível iniciar yt-dlp: {error}"))?;

    jobs.lock()
        .unwrap_or_else(lock_error)
        .insert(id.clone(), Arc::clone(&cancelled));
    let worker_jobs = Arc::clone(&jobs);
    let worker_id = id.clone();
    thread::spawn(move || run_download(app, worker_jobs, worker_id, cancelled, child));

    Ok(id)
}

pub fn cancel_download_impl(
    jobs: &Mutex<HashMap<String, Arc<AtomicBool>>>,
    id: &str,
) -> Result<(), String> {
    let jobs = jobs.lock().unwrap_or_else(lock_error);
    let cancelled = jobs
        .get(id)
        .ok_or_else(|| "Download não encontrado ou já finalizado.".to_string())?;
    cancelled.store(true, Ordering::Relaxed);
    Ok(())
}

pub fn get_system_stats_impl() -> SystemStats {
    static SYSTEM: OnceLock<Mutex<System>> = OnceLock::new();
    let system = SYSTEM.get_or_init(|| Mutex::new(System::new()));
    let mut system = system.lock().unwrap_or_else(lock_error);
    system.refresh_cpu_all();
    system.refresh_memory();

    let disks = Disks::new_with_refreshed_list();
    let disk_total = disks.iter().map(|disk| disk.total_space()).sum::<u64>();
    let disk_available = disks.iter().map(|disk| disk.available_space()).sum::<u64>();

    SystemStats {
        cpu_percent: system.global_cpu_usage(),
        memory_used: system.used_memory(),
        memory_total: system.total_memory(),
        disk_used: disk_total.saturating_sub(disk_available),
        disk_total,
    }
}

fn library_config_file(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = app.path().app_config_dir().map_err(|error| {
        format!("Não foi possível acessar a configuração da biblioteca: {error}")
    })?;
    fs::create_dir_all(&directory)
        .map_err(|error| format!("Não foi possível criar a configuração da biblioteca: {error}"))?;
    Ok(directory.join("library-folders.json"))
}

fn default_library_root() -> Result<PathBuf, String> {
    dirs::video_dir()
        .or_else(|| dirs::home_dir().map(|directory| directory.join("Videos")))
        .map(|directory| directory.join("HUD-OS"))
        .ok_or_else(|| "Não foi possível localizar a pasta Vídeos.".to_string())
}

fn read_library_overrides(path: &Path) -> Result<HashMap<String, String>, String> {
    if !path.exists() {
        return Ok(HashMap::new());
    }
    let contents =
        fs::read(path).map_err(|error| format!("Falha ao ler pastas da biblioteca: {error}"))?;
    serde_json::from_slice(&contents)
        .map_err(|error| format!("Arquivo de pastas da biblioteca inválido: {error}"))
}

fn write_library_overrides(path: &Path, overrides: &HashMap<String, String>) -> Result<(), String> {
    let data = serde_json::to_vec_pretty(overrides)
        .map_err(|error| format!("Falha ao serializar pastas da biblioteca: {error}"))?;
    fs::write(path, data).map_err(|error| format!("Falha ao salvar pastas da biblioteca: {error}"))
}

pub fn list_library_folders_impl(app: &AppHandle) -> Result<Vec<MediaLibraryFolder>, String> {
    let _guard = LIBRARY_LOCK.lock().unwrap_or_else(lock_error);
    let overrides = read_library_overrides(&library_config_file(app)?)?;
    let root = default_library_root()?;
    let mut folders = Vec::with_capacity(LIBRARY_FOLDER_DEFINITIONS.len());

    for (id, name, directory_name) in LIBRARY_FOLDER_DEFINITIONS {
        let custom_path = overrides.get(id);
        let path = custom_path
            .map(PathBuf::from)
            .unwrap_or_else(|| root.join(directory_name));
        if custom_path.is_none() {
            fs::create_dir_all(&path)
                .map_err(|error| format!("Não foi possível criar {}: {error}", path.display()))?;
        }
        let available = path.is_dir();
        if available {
            app.asset_protocol_scope()
                .allow_directory(&path, true)
                .map_err(|error| {
                    format!(
                        "Não foi possível liberar a pasta {} para reprodução: {error}",
                        path.display()
                    )
                })?;
        }
        folders.push(MediaLibraryFolder {
            id: id.to_string(),
            name: name.to_string(),
            path: path.to_string_lossy().into_owned(),
            custom: custom_path.is_some(),
            available,
        });
    }

    Ok(folders)
}

pub fn set_library_folder_impl(
    app: &AppHandle,
    id: &str,
    selected_path: Option<&str>,
) -> Result<Vec<MediaLibraryFolder>, String> {
    let (_, _, directory_name) = LIBRARY_FOLDER_DEFINITIONS
        .iter()
        .find(|(folder_id, _, _)| *folder_id == id)
        .ok_or_else(|| "Pasta da biblioteca desconhecida.".to_string())?;
    let config_file = library_config_file(app)?;
    let root = default_library_root()?;
    let default_path = root.join(directory_name);
    let _guard = LIBRARY_LOCK.lock().unwrap_or_else(lock_error);
    let mut overrides = read_library_overrides(&config_file)?;

    if let Some(selected_path) = selected_path {
        let selected_path = PathBuf::from(selected_path);
        if !selected_path.is_dir() {
            return Err("A pasta selecionada não existe ou não está disponível.".to_string());
        }
        let selected_path = fs::canonicalize(&selected_path)
            .map_err(|error| format!("Não foi possível acessar a pasta selecionada: {error}"))?;
        let canonical_default = if default_path.is_dir() {
            fs::canonicalize(&default_path).map_err(|error| error.to_string())?
        } else {
            default_path.clone()
        };
        if selected_path == canonical_default {
            overrides.remove(id);
        } else {
            app.asset_protocol_scope()
                .allow_directory(&selected_path, true)
                .map_err(|error| {
                    format!("Não foi possível liberar a pasta selecionada: {error}")
                })?;
            overrides.insert(id.to_string(), selected_path.to_string_lossy().into_owned());
        }
    } else {
        overrides.remove(id);
    }

    write_library_overrides(&config_file, &overrides)?;
    drop(_guard);
    list_library_folders_impl(app)
}

fn collect_media_from(
    directory: &Path,
    files: &mut Vec<MediaFile>,
    seen_paths: &mut HashSet<PathBuf>,
) -> Result<(), String> {
    let entries = match fs::read_dir(directory) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(format!("Falha ao ler {}: {error}", directory.display())),
    };

    for entry in entries {
        let entry = entry.map_err(|error| error.to_string())?;
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let unique_path = fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
        if !seen_paths.insert(unique_path) {
            continue;
        }
        let extension = path
            .extension()
            .and_then(|value| value.to_str())
            .unwrap_or_default()
            .to_lowercase();
        let kind = match extension.as_str() {
            "mp3" | "wav" | "flac" | "m4a" | "aac" | "ogg" => "audio",
            "mp4" | "mkv" | "webm" | "mov" | "avi" | "m4v" => "video",
            _ => continue,
        };
        let metadata = entry.metadata().map_err(|error| error.to_string())?;
        files.push(MediaFile {
            name: entry.file_name().to_string_lossy().into_owned(),
            path: path.to_string_lossy().into_owned(),
            kind: kind.to_string(),
            size: metadata.len(),
        });
    }
    Ok(())
}

pub fn list_media_files_impl(app: &AppHandle) -> Result<Vec<MediaFile>, String> {
    let mut files = Vec::new();
    let mut seen_paths = HashSet::new();
    for directory in [dirs::download_dir(), dirs::audio_dir(), dirs::video_dir()]
        .into_iter()
        .flatten()
    {
        collect_media_from(&directory, &mut files, &mut seen_paths)?;
    }
    for folder in list_library_folders_impl(app)? {
        if folder.available {
            collect_media_from(Path::new(&folder.path), &mut files, &mut seen_paths)?;
        }
    }
    files.sort_by(|left, right| left.name.to_lowercase().cmp(&right.name.to_lowercase()));
    Ok(files)
}

fn response_error_message(body: &str) -> String {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(body) else {
        return body.to_string();
    };
    value
        .pointer("/error/message")
        .and_then(serde_json::Value::as_str)
        .or_else(|| value.pointer("/error").and_then(serde_json::Value::as_str))
        .filter(|message| !message.is_empty())
        .unwrap_or(body)
        .to_string()
}

fn chat_completion_endpoint(base_url: &str) -> Result<String, String> {
    let parsed = reqwest::Url::parse(base_url.trim())
        .map_err(|error| format!("Base URL inválida: {error}"))?;
    let host = parsed.host_str().unwrap_or_default();
    let is_loopback = matches!(host, "localhost" | "127.0.0.1" | "::1" | "[::1]");
    if parsed.scheme() != "https" && !(parsed.scheme() == "http" && is_loopback) {
        return Err("Use HTTPS para APIs remotas; HTTP só é permitido em localhost.".to_string());
    }
    if !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        return Err("A Base URL não pode conter credenciais, query ou fragmento.".to_string());
    }

    let base = base_url.trim().trim_end_matches('/');
    let endpoint = if base.ends_with("/chat/completions") {
        base.to_string()
    } else if base.ends_with("/v1") {
        format!("{base}/chat/completions")
    } else {
        format!("{base}/v1/chat/completions")
    };
    Ok(endpoint)
}

pub async fn chat_completion_impl(
    base_url: &str,
    api_key: &str,
    model: &str,
    messages: &[ChatCompletionMessage],
) -> Result<String, String> {
    if api_key.trim().is_empty() {
        return Err("Informe uma chave de API para o provedor selecionado.".to_string());
    }
    if model.trim().is_empty() {
        return Err("Informe o nome do modelo.".to_string());
    }
    if messages.is_empty()
        || messages
            .iter()
            .any(|message| !matches!(message.role.as_str(), "user" | "assistant"))
    {
        return Err("A conversa contém mensagens inválidas.".to_string());
    }
    let endpoint = chat_completion_endpoint(base_url)?;
    let request_messages: Vec<_> = messages
        .iter()
        .map(|message| {
            serde_json::json!({
                "role": message.role,
                "content": message.content
            })
        })
        .collect();
    let response = reqwest::Client::builder()
        .timeout(Duration::from_secs(90))
        .build()
        .map_err(|error| format!("Falha ao preparar a chamada da API: {error}"))?
        .post(endpoint)
        .bearer_auth(api_key.trim())
        .json(&serde_json::json!({
            "model": model.trim(),
            "messages": request_messages,
            "stream": false
        }))
        .send()
        .await
        .map_err(|error| format!("Falha de rede ao chamar o provedor: {error}"))?;
    let status = response.status();
    let body = response
        .text()
        .await
        .map_err(|error| format!("Falha ao ler a resposta do provedor: {error}"))?;
    if !status.is_success() {
        return Err(format!(
            "HTTP {}: {}",
            status.as_u16(),
            response_error_message(&body)
        ));
    }
    let result: serde_json::Value = serde_json::from_str(&body)
        .map_err(|error| format!("Resposta OpenAI-compatible inválida: {error}; corpo: {body}"))?;
    let content = result
        .pointer("/choices/0/message/content")
        .ok_or_else(|| format!("A resposta não contém choices[0].message.content: {body}"))?;
    if let Some(text) = content.as_str() {
        if !text.is_empty() {
            return Ok(text.to_string());
        }
    }
    if let Some(parts) = content.as_array() {
        let text = parts
            .iter()
            .filter_map(|part| part.get("text").and_then(serde_json::Value::as_str))
            .collect::<Vec<_>>()
            .join("\n");
        if !text.is_empty() {
            return Ok(text);
        }
    }
    Err(format!("A resposta do modelo não contém texto: {body}"))
}

pub fn open_provider_key_page_impl(provider: &str) -> Result<(), String> {
    let url = match provider {
        "openrouter" => "https://openrouter.ai/settings/keys",
        _ => return Err("Provedor sem página de chaves compatível.".to_string()),
    };
    open::that(url).map_err(|error| format!("Não foi possível abrir o navegador padrão: {error}"))
}

pub fn open_creator_profile_impl() -> Result<(), String> {
    open::that("https://github.com/Deabzys")
        .map_err(|error| format!("Não foi possível abrir o navegador padrão: {error}"))
}

#[cfg(test)]
mod tests {
    use super::{
        chat_completion_endpoint, is_supported_gallery_url, parse_progress, response_error_message,
    };

    #[test]
    fn normalizes_openai_compatible_chat_urls() {
        assert_eq!(
            chat_completion_endpoint("https://openrouter.ai/api/v1").unwrap(),
            "https://openrouter.ai/api/v1/chat/completions"
        );
        assert_eq!(
            chat_completion_endpoint("https://example.com/v1/chat/completions").unwrap(),
            "https://example.com/v1/chat/completions"
        );
    }

    #[test]
    fn only_allows_plain_http_for_loopback_chat_urls() {
        assert!(chat_completion_endpoint("http://127.0.0.1:1234/v1").is_ok());
        assert!(chat_completion_endpoint("http://example.com/v1").is_err());
    }

    #[test]
    fn extracts_provider_error_message() {
        assert_eq!(
            response_error_message(r#"{"error":{"message":"invalid key"}}"#),
            "invalid key"
        );
    }

    #[test]
    fn gallery_mode_accepts_supported_hosts_and_direct_image_files() {
        for value in [
            "https://www.deviantart.com/example/art/123",
            "https://www.pixiv.net/en/artworks/123",
            "https://www.artstation.com/artwork/example",
            "https://imgur.com/a/example",
            "https://cdn.example.org/image.webp?size=large",
        ] {
            let url = reqwest::Url::parse(value).unwrap();
            assert!(is_supported_gallery_url(&url), "{value} should be accepted");
        }
    }

    #[test]
    fn gallery_mode_rejects_lookalike_hosts_and_non_image_urls() {
        for value in [
            "https://deviantart.com.example.org/user/123",
            "https://pixiv.net.attacker.invalid/users/123",
            "https://example.org/video.mp4",
        ] {
            let url = reqwest::Url::parse(value).unwrap();
            assert!(
                !is_supported_gallery_url(&url),
                "{value} should be rejected"
            );
        }
    }

    #[test]
    fn parses_gallery_download_progress_lines() {
        assert_eq!(parse_progress("Downloading image 42.5%"), Some(42.5));
        assert_eq!(parse_progress("Saved image successfully"), None);
    }
}
