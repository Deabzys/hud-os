#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::{
    webview::{PageLoadEvent, WebviewBuilder},
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, State, WebviewUrl,
};

use adblock::{
    lists::{FilterSet, ParseOptions},
    request::Request,
    Engine,
};
use hud_os_lib::{
    AppShortcut, ChatCompletionMessage, DownloadManager, MediaFile, MediaLibraryFolder, SystemStats,
};
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        OnceLock,
    },
    time::Duration,
};

const PERCHANCE_URL: &str = "https://perchance.org/ai-text-to-image-generator";
const EMBEDDED_WEBVIEW_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const EASYLIST_URL: &str = "https://easylist.to/easylist/easylist.txt";
const EASYLIST_REFRESH_INTERVAL: Duration = Duration::from_secs(60 * 60 * 24 * 7);
const FALLBACK_ADBLOCK_RULES: &str = r#"
||doubleclick.net^
||googlesyndication.com^
||googleadservices.com^
||adservice.google.com^
||googletagservices.com^
||adnxs.com^
||taboola.com^
||outbrain.com^
||criteo.com^
||scorecardresearch.com^
||hotjar.com^
||google-analytics.com^
||facebook.net^
"#;
const ADBLOCK_STRUCTURAL_SELECTORS: &str = r#"ytd-ad-slot-renderer,ytd-banner-promo-renderer,#masthead-ad,ytd-display-ad-renderer,iframe[src*="doubleclick"],iframe[src*="googlesyndication"],ins.adsbygoogle,:where(div,section,aside)[class*="ad" i]:has(iframe[src*="doubleclick"],iframe[src*="googlesyndication"],ins.adsbygoogle),:where(div,section,aside)[id*="ad" i]:has(iframe[src*="doubleclick"],iframe[src*="googlesyndication"],ins.adsbygoogle),:where(div,section,aside):has(> iframe[src*="doubleclick"],> iframe[src*="googlesyndication"],> ins.adsbygoogle),.hud-os-collapsed-ad"#;

static ADBLOCK_ENGINE: OnceLock<Engine> = OnceLock::new();
static ADBLOCK_INIT_LOCK: OnceLock<tauri::async_runtime::Mutex<()>> = OnceLock::new();
static ADBLOCK_ENABLED: AtomicBool = AtomicBool::new(true);
static ADBLOCK_BLOCKED_COUNT: AtomicU64 = AtomicU64::new(0);

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct BrowserBounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

fn emit_webview_load_status(app: &AppHandle, label: &str, url: &tauri::Url, event: PageLoadEvent) {
    let status = match event {
        PageLoadEvent::Started => "Started",
        PageLoadEvent::Finished => "Finished",
    };
    if let Err(error) = app.emit(
        "webview-load-status",
        serde_json::json!({
            "label": label,
            "url": url.as_str(),
            "status": status,
        }),
    ) {
        eprintln!("Falha ao emitir o estado de carregamento do WebView: {error}");
    }
}

async fn load_easylist(app: &AppHandle) -> (Option<String>, Option<String>) {
    let cache_path = match app.path().app_local_data_dir() {
        Ok(directory) => {
            let directory = directory.join("adblock");
            if let Err(error) = std::fs::create_dir_all(&directory) {
                return (
                    None,
                    Some(format!(
                        "Não foi possível preparar o cache do EasyList: {error}"
                    )),
                );
            }
            directory.join("easylist.txt")
        }
        Err(error) => {
            return (
                None,
                Some(format!(
                    "Não foi possível localizar o cache do EasyList: {error}"
                )),
            );
        }
    };

    let cached = match std::fs::read_to_string(&cache_path) {
        Ok(rules) if !rules.trim().is_empty() => Some(rules),
        Ok(_) => None,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => {
            eprintln!("Falha ao ler o cache do EasyList: {error}");
            None
        }
    };

    let cache_is_fresh = cached.is_some()
        && std::fs::metadata(&cache_path)
            .and_then(|metadata| metadata.modified())
            .ok()
            .and_then(|modified| modified.elapsed().ok())
            .map(|age| age < EASYLIST_REFRESH_INTERVAL)
            .unwrap_or(false);
    if cache_is_fresh {
        return (cached, None);
    }

    let result = async {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(5))
            .user_agent("HUDOS/0.1 adblock filter updater")
            .build()
            .map_err(|error| error.to_string())?;
        let response = client
            .get(EASYLIST_URL)
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
            .map_err(|error| error.to_string())?;
        let bytes = response.bytes().await.map_err(|error| error.to_string())?;
        let rules = String::from_utf8_lossy(&bytes).into_owned();
        if rules.len() < 1024 || !rules.contains("||") {
            return Err("A resposta do EasyList não parece conter regras válidas.".to_string());
        }
        Ok::<String, String>(rules)
    }
    .await;

    match result {
        Ok(rules) => {
            let warning = std::fs::write(&cache_path, rules.as_bytes())
                .err()
                .map(|error| format!("Não foi possível atualizar o cache do EasyList: {error}"));
            (Some(rules), warning)
        }
        Err(error) => {
            if let Some(cached) = cached {
                (
                    Some(cached),
                    Some(format!(
                        "EasyList indisponível; usando a cópia em cache: {error}"
                    )),
                )
            } else {
                (
                    None,
                    Some(format!(
                        "EasyList indisponível; usando a lista local reduzida: {error}"
                    )),
                )
            }
        }
    }
}

async fn ensure_adblock_engine(app: &AppHandle) -> Result<(), String> {
    if ADBLOCK_ENGINE.get().is_some() {
        return Ok(());
    }

    let initialization_lock =
        ADBLOCK_INIT_LOCK.get_or_init(|| tauri::async_runtime::Mutex::new(()));
    let _guard = initialization_lock.lock().await;
    if ADBLOCK_ENGINE.get().is_some() {
        return Ok(());
    }

    let (easylist, warning) = load_easylist(app).await;
    let mut filter_set = FilterSet::new(false);
    if let Some(rules) = easylist {
        filter_set.add_filter_list(rules, ParseOptions::default());
    }
    filter_set.add_filter_list(FALLBACK_ADBLOCK_RULES.to_string(), ParseOptions::default());
    ADBLOCK_ENGINE
        .set(Engine::new_with_filter_set(filter_set))
        .map_err(|_| "A engine de bloqueio já foi inicializada.".to_string())?;

    if let Some(message) = warning {
        if let Err(error) = app.emit("adblock-warning", message) {
            eprintln!("Falha ao notificar sobre as regras do AdBlock: {error}");
        }
    }
    Ok(())
}

fn adblock_css_for_url(engine: &Engine, url: &tauri::Url) -> String {
    let resources = engine.url_cosmetic_resources(url.as_str());
    let mut selectors = resources.hide_selectors.into_iter().collect::<Vec<_>>();
    selectors.sort();
    selectors.dedup();
    selectors.push(ADBLOCK_STRUCTURAL_SELECTORS.to_string());
    format!(
        "{}{{display:none!important;height:0!important;min-height:0!important;}}",
        selectors.join(",")
    )
}

fn adblock_cosmetic_script(css: &str, enabled: bool) -> Result<String, String> {
    let css_json = serde_json::to_string(css)
        .map_err(|error| format!("Falha ao preparar o CSS cosmético do AdBlock: {error}"))?;
    Ok(format!(
        r#"(()=>{{const id="hud-os-adblock-cosmetic";const css={css_json};const enabled={enabled};const root=document.head||document.documentElement;if(!root)return;let style=document.getElementById(id);if(!style){{style=document.createElement("style");style.id=id;root.appendChild(style)}}style.textContent=css;style.disabled=!enabled;if(!enabled){{document.querySelectorAll(".hud-os-collapsed-ad").forEach(element=>element.classList.remove("hud-os-collapsed-ad"));return}}document.querySelectorAll("a,button,[role='button']").forEach(element=>{{const label=[element.textContent,element.getAttribute("aria-label"),element.getAttribute("title")].filter(Boolean).join(" ").toLowerCase();if(!/\bwhy\s+ads\b/.test(label))return;const container=element.closest('[data-ad],[id*="ad" i],[class*="ad" i],aside,section')||element.parentElement;if(container&&container!==document.body&&container!==document.documentElement)container.classList.add("hud-os-collapsed-ad")}})}})()"#,
        css_json = css_json,
        enabled = enabled,
    ))
}

fn adblock_initialization_script(enabled: bool) -> Result<String, String> {
    let css = format!(
        "{}{{display:none!important;height:0!important;min-height:0!important;}}",
        ADBLOCK_STRUCTURAL_SELECTORS
    );
    adblock_cosmetic_script(&css, enabled)
}

fn apply_adblock_cosmetic(
    webview: &tauri::webview::Webview,
    url: &tauri::Url,
    enabled: bool,
) -> Result<(), String> {
    let engine = ADBLOCK_ENGINE
        .get()
        .ok_or_else(|| "A engine do AdBlock ainda não foi inicializada.".to_string())?;
    let css = adblock_css_for_url(engine, url);
    let script = adblock_cosmetic_script(&css, enabled)?;
    webview
        .eval(&script)
        .map_err(|error| format!("Falha ao atualizar a ocultação cosmética do AdBlock: {error}"))
}

fn sync_adblock_cosmetic(webview: &tauri::webview::Webview, enabled: bool) -> Result<(), String> {
    let url = webview
        .url()
        .map_err(|error| format!("Falha ao consultar a URL para os filtros cosméticos: {error}"))?;
    apply_adblock_cosmetic(webview, &url, enabled)
}

#[tauri::command]
fn set_adblock_enabled(app: AppHandle, enabled: bool) -> Result<(), String> {
    ADBLOCK_ENABLED.store(enabled, Ordering::Relaxed);
    let mut failures = Vec::new();
    for label in ["hud-browser", "perchance-generator"] {
        if let Some(webview) = app.get_webview(label) {
            if let Err(error) = sync_adblock_cosmetic(&webview, enabled) {
                failures.push(error);
            }
        }
    }
    if failures.is_empty() {
        Ok(())
    } else {
        Err(failures.join(" "))
    }
}

#[tauri::command]
fn get_adblock_blocked_count() -> u64 {
    ADBLOCK_BLOCKED_COUNT.load(Ordering::Relaxed)
}

fn is_adblock_exempt(url: &str) -> bool {
    let Ok(url) = tauri::Url::parse(url) else {
        return false;
    };
    let Some(host) = url.host_str() else {
        return false;
    };
    ["perchance.org", "challenges.cloudflare.com"]
        .iter()
        .any(|domain| host == *domain || host.ends_with(&format!(".{domain}")))
}

fn adblock_should_block(
    engine: &Engine,
    url: &str,
    source_url: &str,
    request_type: &str,
    method: &str,
) -> bool {
    if is_adblock_exempt(url) {
        return false;
    }
    let parsed_url = match tauri::Url::parse(url) {
        Ok(url) => url,
        Err(error) => {
            eprintln!("AdBlock ignorou uma URL inválida ({url}): {error}");
            return false;
        }
    };
    if !matches!(parsed_url.scheme(), "http" | "https") {
        return false;
    }
    match Request::new(url, source_url, request_type, method) {
        Ok(request) => engine.check_network_request(&request).should_block(),
        Err(error) => {
            eprintln!("AdBlock não conseguiu analisar a requisição ({url}): {error}");
            false
        }
    }
}

#[cfg(windows)]
fn install_adblock_filter(
    app: &AppHandle,
    webview: &tauri::webview::Webview,
) -> Result<(), String> {
    use std::sync::mpsc;

    use webview2_com::{
        take_pwstr, Microsoft::Web::WebView2::Win32::*, WebResourceRequestedEventHandler,
    };
    use windows::{
        core::{w, HSTRING, PWSTR},
        Win32::System::Com::IStream,
    };

    let app = app.clone();
    let (sender, receiver) = mpsc::channel();
    webview
        .with_webview(move |platform| {
            let result = (|| -> Result<(), String> {
                unsafe {
                    let controller = platform
                        .controller()
                        .CoreWebView2()
                        .map_err(|error| error.to_string())?;
                    controller
                        .AddWebResourceRequestedFilter(
                            w!("*"),
                            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
                        )
                        .map_err(|error| error.to_string())?;

                    let environment = platform.environment().clone();
                    let callback_app = app.clone();
                    let handler =
                        WebResourceRequestedEventHandler::create(Box::new(move |_, args| {
                            let Some(args) = args else {
                                return Ok(());
                            };
                            if !ADBLOCK_ENABLED.load(Ordering::Relaxed) {
                                return Ok(());
                            }

                            let request = match args.Request() {
                                Ok(request) => request,
                                Err(error) => {
                                    eprintln!(
                                        "AdBlock não conseguiu ler o pedido WebView2: {error}"
                                    );
                                    return Ok(());
                                }
                            };
                            let mut raw_url = PWSTR::null();
                            if let Err(error) = request.Uri(&mut raw_url) {
                                eprintln!("AdBlock não conseguiu ler a URL WebView2: {error}");
                                return Ok(());
                            }
                            let url = take_pwstr(raw_url);
                            if is_adblock_exempt(&url) {
                                return Ok(());
                            }

                            let mut context = COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL;
                            if let Err(error) = args.ResourceContext(&mut context) {
                                eprintln!("AdBlock não conseguiu identificar o recurso: {error}");
                                return Ok(());
                            }
                            let request_type = match context {
                                COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT => "document",
                                COREWEBVIEW2_WEB_RESOURCE_CONTEXT_STYLESHEET => "stylesheet",
                                COREWEBVIEW2_WEB_RESOURCE_CONTEXT_IMAGE => "image",
                                COREWEBVIEW2_WEB_RESOURCE_CONTEXT_MEDIA => "media",
                                COREWEBVIEW2_WEB_RESOURCE_CONTEXT_FONT => "font",
                                COREWEBVIEW2_WEB_RESOURCE_CONTEXT_SCRIPT => "script",
                                COREWEBVIEW2_WEB_RESOURCE_CONTEXT_XML_HTTP_REQUEST => {
                                    "xmlhttprequest"
                                }
                                COREWEBVIEW2_WEB_RESOURCE_CONTEXT_FETCH => "fetch",
                                COREWEBVIEW2_WEB_RESOURCE_CONTEXT_WEBSOCKET => "websocket",
                                COREWEBVIEW2_WEB_RESOURCE_CONTEXT_PING
                                | COREWEBVIEW2_WEB_RESOURCE_CONTEXT_EVENT_SOURCE => "ping",
                                _ => "other",
                            };

                            let source_url = request
                                .Headers()
                                .ok()
                                .and_then(|headers| {
                                    let mut referer = PWSTR::null();
                                    headers
                                        .GetHeader(w!("Referer"), &mut referer)
                                        .ok()
                                        .map(|()| take_pwstr(referer))
                                })
                                .filter(|referer| !referer.is_empty())
                                .unwrap_or_else(|| url.clone());
                            let mut raw_method = PWSTR::null();
                            let method = match request.Method(&mut raw_method) {
                                Ok(()) => take_pwstr(raw_method),
                                Err(error) => {
                                    eprintln!("AdBlock não conseguiu ler o método HTTP: {error}");
                                    "GET".to_string()
                                }
                            };

                            let Some(engine) = ADBLOCK_ENGINE.get() else {
                                return Ok(());
                            };
                            let should_block = adblock_should_block(
                                engine,
                                &url,
                                &source_url,
                                request_type,
                                &method,
                            );
                            if !should_block {
                                return Ok(());
                            }

                            let reason = HSTRING::from("Forbidden");
                            let response_headers =
                                HSTRING::from("Content-Type: text/plain; charset=utf-8");
                            let response = match environment.CreateWebResourceResponse(
                                None::<&IStream>,
                                403,
                                &reason,
                                &response_headers,
                            ) {
                                Ok(response) => response,
                                Err(error) => {
                                    eprintln!("AdBlock não conseguiu criar resposta 403: {error}");
                                    return Ok(());
                                }
                            };
                            if let Err(error) = args.SetResponse(&response) {
                                eprintln!("AdBlock não conseguiu bloquear o recurso: {error}");
                                return Ok(());
                            }

                            let count = ADBLOCK_BLOCKED_COUNT.fetch_add(1, Ordering::Relaxed) + 1;
                            if let Err(error) = callback_app.emit("adblock-blocked", count) {
                                eprintln!("Falha ao atualizar o contador do AdBlock: {error}");
                            }
                            Ok(())
                        }));
                    let mut token = 0i64;
                    controller
                        .add_WebResourceRequested(&handler, &mut token)
                        .map_err(|error| error.to_string())
                }
            })();
            let _ = sender.send(result);
        })
        .map_err(|error| format!("Falha ao registrar o filtro AdBlock: {error}"))?;

    receiver
        .recv_timeout(Duration::from_secs(10))
        .map_err(|error| format!("Tempo esgotado ao registrar o filtro AdBlock: {error}"))?
}

#[cfg(not(windows))]
fn install_adblock_filter(
    _app: &AppHandle,
    _webview: &tauri::webview::Webview,
) -> Result<(), String> {
    Ok(())
}

#[tauri::command]
fn launch_app(app: AppHandle, app_name: String) -> Result<(), String> {
    hud_os_lib::launch_app_impl(&app, &app_name)
}

#[tauri::command]
async fn start_download(
    app: AppHandle,
    manager: State<'_, DownloadManager>,
    url: String,
    format: String,
    destination: Option<String>,
) -> Result<String, String> {
    let jobs = manager.shared_jobs();
    hud_os_lib::start_download_impl(app, jobs, url, format, destination).await
}

#[tauri::command]
fn cancel_download(manager: State<'_, DownloadManager>, id: String) -> Result<(), String> {
    hud_os_lib::cancel_download_impl(&manager.shared_jobs(), &id)
}

#[tauri::command]
fn get_system_stats() -> SystemStats {
    hud_os_lib::get_system_stats_impl()
}

#[tauri::command]
fn list_media_files(app: AppHandle) -> Result<Vec<MediaFile>, String> {
    hud_os_lib::list_media_files_impl(&app)
}

#[tauri::command]
fn list_library_folders(app: AppHandle) -> Result<Vec<MediaLibraryFolder>, String> {
    hud_os_lib::list_library_folders_impl(&app)
}

#[tauri::command]
fn set_library_folder(
    app: AppHandle,
    id: String,
    path: Option<String>,
) -> Result<Vec<MediaLibraryFolder>, String> {
    hud_os_lib::set_library_folder_impl(&app, &id, path.as_deref())
}

#[tauri::command]
fn install_media_tools() -> Result<(), String> {
    hud_os_lib::install_media_tools_impl()
}

#[tauri::command]
fn list_shortcuts(app: AppHandle) -> Result<Vec<AppShortcut>, String> {
    hud_os_lib::list_shortcuts_impl(&app)
}

#[tauri::command]
fn save_shortcut(app: AppHandle, shortcut: AppShortcut) -> Result<Vec<AppShortcut>, String> {
    hud_os_lib::save_shortcut_impl(&app, shortcut)
}

#[tauri::command]
fn delete_shortcut(app: AppHandle, id: String) -> Result<Vec<AppShortcut>, String> {
    hud_os_lib::delete_shortcut_impl(&app, &id)
}

#[tauri::command]
async fn chat_completion(
    base_url: String,
    api_key: String,
    model: String,
    messages: Vec<ChatCompletionMessage>,
) -> Result<String, String> {
    hud_os_lib::chat_completion_impl(&base_url, &api_key, &model, &messages).await
}

#[tauri::command]
fn open_provider_key_page(provider: String) -> Result<(), String> {
    hud_os_lib::open_provider_key_page_impl(&provider)
}

#[tauri::command]
fn open_creator_profile() -> Result<(), String> {
    hud_os_lib::open_creator_profile_impl()
}

#[tauri::command]
fn open_downloads_folder() -> Result<(), String> {
    hud_os_lib::open_downloads_folder_impl()
}

#[tauri::command]
fn list_processes(sort_by: String) -> Vec<hud_os_lib::ProcessInfo> {
    hud_os_lib::list_processes_impl(&sort_by)
}

#[tauri::command]
fn kill_process(pid: u32) -> Result<(), String> {
    hud_os_lib::kill_process_impl(pid)
}

#[tauri::command]
fn optimize_memory() -> Result<hud_os_lib::MemoryOptimizationResult, String> {
    hud_os_lib::optimize_memory_impl()
}

#[tauri::command]
async fn start_conversion(
    app: AppHandle,
    input_path: String,
    output_dir: Option<String>,
    format: String,
    quality: u8,
) -> Result<String, String> {
    hud_os_lib::start_conversion_impl(app, input_path, output_dir, format, quality).await
}

#[tauri::command]
fn open_conversion_output(path: Option<String>) -> Result<(), String> {
    hud_os_lib::open_conversion_output_impl(path)
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    hud_os_lib::open_external_url_impl(&url)
}

#[tauri::command]
fn run_shell_command(app: AppHandle, command: String) -> Result<String, String> {
    hud_os_lib::run_shell_command_impl(app, command)
}

#[tauri::command]
async fn vault_load(app: AppHandle, password: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || hud_os_lib::vault_load_impl(&app, password))
        .await
        .map_err(|error| format!("Falha no worker de descriptografia: {error}"))?
}

#[tauri::command]
async fn vault_save(app: AppHandle, password: String, plaintext: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        hud_os_lib::vault_save_impl(&app, password, plaintext)
    })
    .await
    .map_err(|error| format!("Falha no worker de criptografia: {error}"))?
}

#[tauri::command]
fn vault_exists(app: AppHandle) -> Result<bool, String> {
    hud_os_lib::vault_exists_impl(&app)
}

#[tauri::command]
fn set_clipboard_monitor(app: AppHandle, enabled: bool) -> Result<(), String> {
    hud_os_lib::set_clipboard_monitor_impl(app, enabled)
}

#[tauri::command]
fn write_clipboard_text(text: String) -> Result<(), String> {
    hud_os_lib::write_clipboard_text_impl(text)
}

#[tauri::command]
fn write_secret_clipboard_text(text: String) -> Result<(), String> {
    hud_os_lib::write_secret_clipboard_text_impl(text)
}

fn parse_web_url(value: &str) -> Result<tauri::Url, String> {
    let url = tauri::Url::parse(value.trim()).map_err(|error| format!("URL inválida: {error}"))?;
    if !matches!(url.scheme(), "https" | "http") {
        return Err("O navegador aceita somente endereços HTTP ou HTTPS.".to_string());
    }
    Ok(url)
}

fn set_browser_bounds(
    webview: &tauri::webview::Webview,
    bounds: &BrowserBounds,
) -> Result<(), String> {
    if !bounds.x.is_finite()
        || !bounds.y.is_finite()
        || !bounds.width.is_finite()
        || !bounds.height.is_finite()
        || bounds.width <= 0.0
        || bounds.height <= 0.0
    {
        return Err("As dimensões do container Perchance são inválidas.".to_string());
    }

    let position = LogicalPosition::new(bounds.x, bounds.y);
    let size = LogicalSize::new(bounds.width, bounds.height);
    webview
        .set_position(position)
        .map_err(|error| format!("Falha ao posicionar o navegador: {error}"))?;
    webview
        .set_size(size)
        .map_err(|error| format!("Falha ao redimensionar o navegador: {error}"))
}

fn shared_webview_data_directory(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = app.path().app_local_data_dir().map_err(|error| {
        format!("Falha ao localizar o cache compartilhado dos WebViews: {error}")
    })?;
    std::fs::create_dir_all(&directory)
        .map_err(|error| format!("Falha ao criar o cache compartilhado dos WebViews: {error}"))?;
    Ok(directory)
}

#[tauri::command]
async fn browser_navigate(
    app: AppHandle,
    url: String,
    bounds: BrowserBounds,
) -> Result<(), String> {
    let url = parse_web_url(&url)?;
    ensure_adblock_engine(&app).await?;
    if let Some(webview) = app.get_webview("hud-browser") {
        set_browser_bounds(&webview, &bounds)?;
        if webview
            .url()
            .map_err(|error| format!("Falha ao consultar a URL atual: {error}"))?
            != url
        {
            webview
                .navigate(url)
                .map_err(|error| format!("Falha ao navegar: {error}"))?;
        }
        webview
            .show()
            .map_err(|error| format!("Falha ao exibir o navegador: {error}"))?;
        sync_adblock_cosmetic(&webview, ADBLOCK_ENABLED.load(Ordering::Relaxed))?;
        return webview
            .set_focus()
            .map_err(|error| format!("Falha ao focar o navegador: {error}"));
    }

    let parent = app
        .get_window("main")
        .ok_or_else(|| "A janela principal não está disponível.".to_string())?;
    let data_directory = shared_webview_data_directory(&app)?;
    let initialization_script =
        adblock_initialization_script(ADBLOCK_ENABLED.load(Ordering::Relaxed))?;
    let event_app = app.clone();
    let load_app = app.clone();
    let cosmetic_app = app.clone();
    let webview = parent
        .add_child(
            WebviewBuilder::new("hud-browser", WebviewUrl::External(url))
                .user_agent(EMBEDDED_WEBVIEW_USER_AGENT)
                .data_directory(data_directory)
                .initialization_script(initialization_script)
                .on_navigation(move |url| {
                    let accepted = matches!(url.scheme(), "http" | "https");
                    if accepted {
                        let _ = event_app.emit("browser-navigated", url.as_str());
                    }
                    accepted
                })
                .on_page_load(move |webview, payload| {
                    emit_webview_load_status(
                        &load_app,
                        webview.label(),
                        payload.url(),
                        payload.event(),
                    );
                    if payload.event() == PageLoadEvent::Finished {
                        if let Err(error) =
                            sync_adblock_cosmetic(&webview, ADBLOCK_ENABLED.load(Ordering::Relaxed))
                        {
                            eprintln!("Falha ao sincronizar o estilo AdBlock: {error}");
                        }
                    }
                }),
            LogicalPosition::new(bounds.x.max(0.0), bounds.y.max(0.0)),
            LogicalSize::new(bounds.width.max(200.0), bounds.height.max(200.0)),
        )
        .map_err(|error| format!("Falha ao abrir o navegador embutido: {error}"))?;
    if let Err(error) = install_adblock_filter(&cosmetic_app, &webview) {
        let _ = webview.close();
        return Err(error);
    }
    set_browser_bounds(&webview, &bounds)?;
    sync_adblock_cosmetic(&webview, ADBLOCK_ENABLED.load(Ordering::Relaxed))?;
    webview
        .show()
        .map_err(|error| format!("Falha ao exibir o navegador embutido: {error}"))?;
    webview
        .set_focus()
        .map_err(|error| format!("Falha ao focar o navegador embutido: {error}"))
}

#[tauri::command]
async fn browser_set_bounds(app: AppHandle, bounds: BrowserBounds) -> Result<(), String> {
    if let Some(webview) = app.get_webview("hud-browser") {
        set_browser_bounds(&webview, &bounds)?;
    }
    Ok(())
}

#[tauri::command]
async fn browser_set_visible(app: AppHandle, visible: bool) -> Result<(), String> {
    if let Some(webview) = app.get_webview("hud-browser") {
        if visible {
            webview
                .show()
                .map_err(|error| format!("Falha ao exibir o navegador: {error}"))?;
            webview
                .set_focus()
                .map_err(|error| format!("Falha ao focar o navegador: {error}"))?;
        } else {
            webview
                .hide()
                .map_err(|error| format!("Falha ao ocultar o navegador: {error}"))?;
        }
    }
    Ok(())
}

#[tauri::command]
async fn close_browser_webview(app: AppHandle) -> Result<(), String> {
    if let Some(webview) = app.get_webview("hud-browser") {
        webview
            .close()
            .map_err(|error| format!("Falha ao encerrar o navegador: {error}"))?;
    }
    Ok(())
}

#[tauri::command]
fn browser_history(app: AppHandle, direction: String) -> Result<(), String> {
    let script = match direction.as_str() {
        "back" => "history.back()",
        "forward" => "history.forward()",
        "reload" => "location.reload()",
        _ => return Err("Ação de navegação inválida.".to_string()),
    };
    let webview = app
        .get_webview("hud-browser")
        .ok_or_else(|| "O navegador ainda não foi iniciado.".to_string())?;
    webview
        .eval(script)
        .map_err(|error| format!("Falha ao navegar no histórico: {error}"))
}

fn validate_perchance_bounds(bounds: &BrowserBounds) -> Result<(), String> {
    if !bounds.x.is_finite()
        || !bounds.y.is_finite()
        || !bounds.width.is_finite()
        || !bounds.height.is_finite()
        || bounds.width <= 0.0
        || bounds.height <= 0.0
    {
        return Err("As dimensões do container Perchance são inválidas.".to_string());
    }
    Ok(())
}

fn set_perchance_bounds(
    webview: &tauri::webview::Webview,
    bounds: &BrowserBounds,
) -> Result<(), String> {
    validate_perchance_bounds(bounds)?;
    let position = LogicalPosition::new(bounds.x, bounds.y);
    let size = LogicalSize::new(bounds.width, bounds.height);
    webview
        .set_position(position)
        .map_err(|error| format!("Falha ao posicionar o gerador Perchance: {error}"))?;
    webview
        .set_size(size)
        .map_err(|error| format!("Falha ao redimensionar o gerador Perchance: {error}"))
}

#[tauri::command]
async fn mount_perchance_webview(app: AppHandle, bounds: BrowserBounds) -> Result<(), String> {
    validate_perchance_bounds(&bounds)?;
    ensure_adblock_engine(&app).await?;
    if let Some(webview) = app.get_webview("perchance-generator") {
        set_perchance_bounds(&webview, &bounds)?;
        webview
            .show()
            .map_err(|error| format!("Falha ao exibir o gerador Perchance: {error}"))?;
        sync_adblock_cosmetic(&webview, ADBLOCK_ENABLED.load(Ordering::Relaxed))?;
        return webview
            .set_focus()
            .map_err(|error| format!("Falha ao focar o gerador Perchance: {error}"));
    }

    let url = tauri::Url::parse(PERCHANCE_URL)
        .map_err(|error| format!("URL do gerador Perchance inválida: {error}"))?;
    let parent = app
        .get_window("main")
        .ok_or_else(|| "A janela principal não está disponível.".to_string())?;
    let data_directory = shared_webview_data_directory(&app)?;
    let initialization_script =
        adblock_initialization_script(ADBLOCK_ENABLED.load(Ordering::Relaxed))?;
    let cosmetic_app = app.clone();
    let webview = parent
        .add_child(
            WebviewBuilder::new("perchance-generator", WebviewUrl::External(url))
                .user_agent(EMBEDDED_WEBVIEW_USER_AGENT)
                .data_directory(data_directory)
                .initialization_script(initialization_script)
                .on_page_load(move |webview, payload| {
                    if payload.event() == PageLoadEvent::Finished {
                        if let Err(error) =
                            sync_adblock_cosmetic(&webview, ADBLOCK_ENABLED.load(Ordering::Relaxed))
                        {
                            eprintln!("Falha ao sincronizar o estilo AdBlock: {error}");
                        }
                    }
                }),
            LogicalPosition::new(bounds.x, bounds.y),
            LogicalSize::new(bounds.width, bounds.height),
        )
        .map_err(|error| format!("Falha ao montar o gerador Perchance: {error}"))?;
    if let Err(error) = install_adblock_filter(&cosmetic_app, &webview) {
        let _ = webview.close();
        return Err(error);
    }
    set_perchance_bounds(&webview, &bounds)?;
    sync_adblock_cosmetic(&webview, ADBLOCK_ENABLED.load(Ordering::Relaxed))?;
    webview
        .show()
        .map_err(|error| format!("Falha ao exibir o gerador Perchance: {error}"))?;
    webview
        .set_focus()
        .map_err(|error| format!("Falha ao focar o gerador Perchance: {error}"))
}

#[tauri::command]
async fn resize_perchance_webview(app: AppHandle, bounds: BrowserBounds) -> Result<(), String> {
    let webview = app
        .get_webview("perchance-generator")
        .ok_or_else(|| "O gerador Perchance ainda não foi montado.".to_string())?;
    set_perchance_bounds(&webview, &bounds)
}

#[tauri::command]
async fn toggle_perchance_webview(app: AppHandle, visible: bool) -> Result<(), String> {
    if let Some(webview) = app.get_webview("perchance-generator") {
        if visible {
            webview
                .show()
                .map_err(|error| format!("Falha ao exibir o gerador Perchance: {error}"))?;
            webview
                .set_focus()
                .map_err(|error| format!("Falha ao focar o gerador Perchance: {error}"))?;
        } else {
            webview
                .hide()
                .map_err(|error| format!("Falha ao ocultar o gerador Perchance: {error}"))?;
        }
    }
    Ok(())
}

#[tauri::command]
fn reload_perchance(app: AppHandle) -> Result<(), String> {
    let webview = app
        .get_webview("perchance-generator")
        .ok_or_else(|| "O gerador Perchance ainda não foi montado.".to_string())?;
    let url = tauri::Url::parse(PERCHANCE_URL)
        .map_err(|error| format!("URL do gerador Perchance inválida: {error}"))?;
    webview
        .navigate(url)
        .map_err(|error| format!("Falha ao recarregar a página Perchance: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_fallback_ad_domains_and_exempts_required_webview_hosts() {
        let mut filter_set = FilterSet::new(false);
        filter_set.add_filter_list(FALLBACK_ADBLOCK_RULES.to_string(), ParseOptions::default());
        let engine = Engine::new_with_filter_set(filter_set);

        assert!(adblock_should_block(
            &engine,
            "https://ads.doubleclick.net/banner.js",
            "https://news.example/",
            "script",
            "GET",
        ));
        assert!(!adblock_should_block(
            &engine,
            "https://ads.perchance.org/banner.js",
            "https://perchance.org/",
            "script",
            "GET",
        ));
        assert!(is_adblock_exempt(
            "https://challenges.cloudflare.com/turnstile/v0/api.js"
        ));
    }

    #[test]
    fn combines_site_cosmetic_rules_with_structural_ad_selectors() {
        let mut filter_set = FilterSet::new(false);
        filter_set.add_filter_list(
            "example.com##.sponsored".to_string(),
            ParseOptions::default(),
        );
        let engine = Engine::new_with_filter_set(filter_set);
        let url = tauri::Url::parse("https://example.com/").expect("URL de teste válida");

        let css = adblock_css_for_url(&engine, &url);
        assert!(css.contains(".sponsored"));
        assert!(css.contains("ytd-ad-slot-renderer"));
        assert!(css.contains("min-height:0"));
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(DownloadManager::default())
        .invoke_handler(tauri::generate_handler![
            launch_app,
            start_download,
            get_system_stats,
            list_media_files,
            list_library_folders,
            set_library_folder,
            install_media_tools,
            cancel_download,
            list_shortcuts,
            save_shortcut,
            delete_shortcut,
            chat_completion,
            open_provider_key_page,
            open_creator_profile,
            open_downloads_folder,
            list_processes,
            kill_process,
            optimize_memory,
            start_conversion,
            open_conversion_output,
            open_external_url,
            run_shell_command,
            vault_exists,
            vault_load,
            vault_save,
            set_clipboard_monitor,
            write_clipboard_text,
            write_secret_clipboard_text,
            browser_navigate,
            browser_set_bounds,
            browser_set_visible,
            close_browser_webview,
            browser_history,
            set_adblock_enabled,
            get_adblock_blocked_count,
            mount_perchance_webview,
            resize_perchance_webview,
            toggle_perchance_webview,
            reload_perchance
        ])
        .run(tauri::generate_context!())
        .expect("erro ao executar HUD//OS");
}
