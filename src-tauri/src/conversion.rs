use crate::ensure_ffmpeg;
use image::{codecs::jpeg::JpegEncoder, DynamicImage, ImageFormat};
use serde::Serialize;
use std::{
    collections::VecDeque,
    fs::{self, File},
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    process::{Child, Command, ExitStatus, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversionProgress {
    pub id: String,
    pub input_path: String,
    pub output_path: String,
    pub percent: Option<f32>,
    pub status: String,
    pub message: String,
}

#[derive(Clone, Copy)]
enum Format {
    Mp4,
    Webm,
    Mkv,
    Gif,
    Mp3,
    Wav,
    Ogg,
    Flac,
    Png,
    Jpg,
    Webp,
    Discord(u32),
}

impl Format {
    fn parse(value: &str) -> Result<Self, String> {
        match value.to_ascii_lowercase().as_str() {
            "mp4" => Ok(Self::Mp4),
            "webm" => Ok(Self::Webm),
            "mkv" => Ok(Self::Mkv),
            "gif" => Ok(Self::Gif),
            "mp3" => Ok(Self::Mp3),
            "wav" => Ok(Self::Wav),
            "ogg" => Ok(Self::Ogg),
            "flac" => Ok(Self::Flac),
            "png" => Ok(Self::Png),
            "jpg" | "jpeg" => Ok(Self::Jpg),
            "webp" => Ok(Self::Webp),
            "discord10" => Ok(Self::Discord(10)),
            "discord25" => Ok(Self::Discord(25)),
            _ => Err("Formato não suportado pelo conversor.".to_string()),
        }
    }

    fn extension(self) -> &'static str {
        match self {
            Self::Mp4 | Self::Discord(_) => "mp4",
            Self::Webm => "webm",
            Self::Mkv => "mkv",
            Self::Gif => "gif",
            Self::Mp3 => "mp3",
            Self::Wav => "wav",
            Self::Ogg => "ogg",
            Self::Flac => "flac",
            Self::Png => "png",
            Self::Jpg => "jpg",
            Self::Webp => "webp",
        }
    }

    fn is_image(self) -> bool {
        matches!(self, Self::Png | Self::Jpg | Self::Webp)
    }
}

fn emit_progress(
    app: &AppHandle,
    id: &str,
    input: &Path,
    output: &Path,
    percent: Option<f32>,
    status: &str,
    message: impl Into<String>,
) {
    let _ = app.emit(
        "conversion-progress",
        ConversionProgress {
            id: id.to_string(),
            input_path: input.to_string_lossy().into_owned(),
            output_path: output.to_string_lossy().into_owned(),
            percent,
            status: status.to_string(),
            message: message.into(),
        },
    );
}

fn output_directory(requested: Option<String>) -> Result<PathBuf, String> {
    let directory = match requested.filter(|path| !path.trim().is_empty()) {
        Some(path) => {
            let path = PathBuf::from(path);
            if !path.is_dir() {
                return Err("A pasta de saída selecionada não existe.".to_string());
            }
            path
        }
        None => dirs::download_dir()
            .ok_or_else(|| "Não foi possível localizar a pasta Downloads.".to_string())?
            .join("HUD-OS-Converted"),
    };
    fs::create_dir_all(&directory)
        .map_err(|error| format!("Não foi possível preparar a pasta de saída: {error}"))?;
    Ok(directory)
}

fn unique_output_path(directory: &Path, input: &Path, format: Format) -> Result<PathBuf, String> {
    let stem = input
        .file_stem()
        .and_then(|value| value.to_str())
        .filter(|value| !value.is_empty())
        .ok_or_else(|| "O arquivo de entrada não tem um nome válido.".to_string())?;
    let first = directory.join(format!("{stem}.{}", format.extension()));
    if !first.exists() && first != input {
        return Ok(first);
    }
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| error.to_string())?
        .as_millis();
    Ok(directory.join(format!("{stem}-{timestamp}.{}", format.extension())))
}

fn ffprobe_duration(ffmpeg: &Path, input: &Path) -> Option<f64> {
    let ffprobe = ffmpeg
        .parent()
        .map(|parent| {
            #[cfg(target_os = "windows")]
            {
                parent.join("ffprobe.exe")
            }
            #[cfg(not(target_os = "windows"))]
            {
                parent.join("ffprobe")
            }
        })
        .unwrap_or_else(|| PathBuf::from("ffprobe"));
    let output = Command::new(ffprobe)
        .args([
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
        ])
        .arg(input)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    String::from_utf8_lossy(&output.stdout)
        .trim()
        .parse::<f64>()
        .ok()
        .filter(|duration| duration.is_finite() && *duration > 0.0)
}

fn bitrate_for_discord(max_size_mb: u32, duration_seconds: f64) -> u64 {
    let target_bits_per_second =
        (max_size_mb as f64 * 1024.0 * 1024.0 * 8.0 * 0.88 / duration_seconds) as u64;
    target_bits_per_second.saturating_sub(128_000).max(64_000)
}

fn forward_conversion_output<R: std::io::Read + Send + 'static>(
    stream: R,
    is_stderr: bool,
    sender: mpsc::Sender<(bool, String)>,
) -> thread::JoinHandle<()> {
    thread::spawn(move || {
        for line in BufReader::new(stream).lines() {
            match line {
                Ok(line) => {
                    if sender.send((is_stderr, line)).is_err() {
                        break;
                    }
                }
                Err(error) => {
                    let _ = sender.send((true, format!("Falha ao ler a saída do FFmpeg: {error}")));
                    break;
                }
            }
        }
    })
}

fn terminate_child(child: &mut Child) {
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

fn run_ffmpeg(
    app: &AppHandle,
    id: &str,
    input: &Path,
    output: &Path,
    ffmpeg: &Path,
    args: &[String],
    duration: Option<f64>,
    progress_offset: f32,
    progress_scale: f32,
) -> Result<ExitStatus, String> {
    let mut child = Command::new(ffmpeg)
        .args(args)
        .arg("-progress")
        .arg("pipe:1")
        .arg("-nostats")
        .arg(output)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("Não foi possível iniciar FFmpeg: {error}"))?;

    let (sender, receiver) = mpsc::channel();
    let mut readers = Vec::new();
    if let Some(stdout) = child.stdout.take() {
        readers.push(forward_conversion_output(stdout, false, sender.clone()));
    }
    if let Some(stderr) = child.stderr.take() {
        readers.push(forward_conversion_output(stderr, true, sender.clone()));
    }
    drop(sender);

    let mut errors = VecDeque::with_capacity(8);
    let exit_status: Result<ExitStatus, String>;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                exit_status = Ok(status);
                break;
            }
            Ok(None) => match receiver.recv_timeout(Duration::from_millis(100)) {
                Ok((is_stderr, line)) => {
                    if is_stderr && !line.trim().is_empty() {
                        if errors.len() == 8 {
                            errors.pop_front();
                        }
                        errors.push_back(line);
                    } else if let Some(value) = line.strip_prefix("out_time_ms=") {
                        if let (Ok(microseconds), Some(total)) = (value.parse::<u64>(), duration) {
                            let fraction =
                                (microseconds as f64 / 1_000_000.0 / total).clamp(0.0, 0.99) as f32;
                            let percent = ((progress_offset + fraction * progress_scale) * 100.0)
                                .clamp(0.0, 99.0);
                            emit_progress(
                                app,
                                id,
                                input,
                                output,
                                Some(percent),
                                "running",
                                "Convertendo...",
                            );
                        }
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    thread::sleep(Duration::from_millis(100))
                }
            },
            Err(error) => {
                terminate_child(&mut child);
                let _ = child.wait();
                exit_status = Err(format!("Falha ao monitorar FFmpeg: {error}"));
                break;
            }
        }
    }
    for reader in readers {
        let _ = reader.join();
    }

    match exit_status {
        Ok(status) if status.success() => Ok(status),
        Ok(status) => Err(errors
            .into_iter()
            .rev()
            .find(|line| !line.trim().is_empty())
            .unwrap_or_else(|| {
                format!(
                    "FFmpeg terminou com código {}.",
                    status.code().unwrap_or(-1)
                )
            })),
        Err(error) => Err(error),
    }
}

fn convert_image(input: &Path, output: &Path, format: Format, quality: u8) -> Result<(), String> {
    let image =
        image::open(input).map_err(|error| format!("Não foi possível abrir a imagem: {error}"))?;
    match format {
        Format::Jpg => {
            let mut file = File::create(output)
                .map_err(|error| format!("Não foi possível criar a imagem de saída: {error}"))?;
            JpegEncoder::new_with_quality(&mut file, quality)
                .encode_image(&image)
                .map_err(|error| format!("Falha ao codificar JPEG: {error}"))
        }
        Format::Png => save_image(&image, output, ImageFormat::Png),
        Format::Webp => save_image(&image, output, ImageFormat::WebP),
        _ => Err("Formato de imagem inválido.".to_string()),
    }
}

fn save_image(image: &DynamicImage, output: &Path, format: ImageFormat) -> Result<(), String> {
    image
        .save_with_format(output, format)
        .map_err(|error| format!("Falha ao gravar a imagem: {error}"))
}

fn ffmpeg_arguments(format: Format, input: &Path, bitrate: Option<u64>) -> Vec<String> {
    let mut args = vec![
        "-y".to_string(),
        "-hide_banner".to_string(),
        "-i".to_string(),
        input.to_string_lossy().into_owned(),
    ];
    match format {
        Format::Mp4 | Format::Discord(_) => {
            args.extend(
                [
                    "-c:v",
                    "libx264",
                    "-preset",
                    "medium",
                    "-pix_fmt",
                    "yuv420p",
                    "-c:a",
                    "aac",
                    "-b:a",
                    "128k",
                    "-movflags",
                    "+faststart",
                ]
                .into_iter()
                .map(str::to_string),
            );
            if let Some(bitrate) = bitrate {
                args.extend([
                    "-b:v".to_string(),
                    format!("{bitrate}"),
                    "-maxrate".to_string(),
                    format!("{bitrate}"),
                    "-bufsize".to_string(),
                    format!("{}", bitrate.saturating_mul(2)),
                ]);
            } else {
                args.extend(["-crf".to_string(), "23".to_string()]);
            }
        }
        Format::Webm => args.extend(
            [
                "-c:v",
                "libvpx-vp9",
                "-crf",
                "32",
                "-b:v",
                "0",
                "-c:a",
                "libopus",
                "-b:a",
                "128k",
            ]
            .into_iter()
            .map(str::to_string),
        ),
        Format::Mkv => args.extend(
            [
                "-c:v", "libx264", "-preset", "medium", "-crf", "23", "-c:a", "aac",
            ]
            .into_iter()
            .map(str::to_string),
        ),
        Format::Gif => args.extend(
            ["-vf", "fps=15,scale=960:-1:flags=lanczos", "-loop", "0"]
                .into_iter()
                .map(str::to_string),
        ),
        Format::Mp3 => args.extend(
            ["-vn", "-c:a", "libmp3lame", "-b:a", "320k"]
                .into_iter()
                .map(str::to_string),
        ),
        Format::Wav => args.extend(["-vn", "-c:a", "pcm_s16le"].into_iter().map(str::to_string)),
        Format::Ogg => args.extend(
            ["-vn", "-c:a", "libvorbis", "-q:a", "6"]
                .into_iter()
                .map(str::to_string),
        ),
        Format::Flac => args.extend(["-vn", "-c:a", "flac"].into_iter().map(str::to_string)),
        Format::Png | Format::Jpg | Format::Webp => {}
    }
    args
}

pub async fn start_conversion_impl(
    app: AppHandle,
    input_path: String,
    requested_output_dir: Option<String>,
    format_name: String,
    quality: u8,
) -> Result<String, String> {
    let input = fs::canonicalize(&input_path)
        .map_err(|error| format!("Arquivo de entrada indisponível: {error}"))?;
    if !input.is_file() {
        return Err("O caminho de entrada não é um arquivo.".to_string());
    }
    let format = Format::parse(&format_name)?;
    if !(10..=100).contains(&quality) {
        return Err("A qualidade deve ficar entre 10% e 100%.".to_string());
    }
    let directory = output_directory(requested_output_dir)?;
    let output = unique_output_path(&directory, &input, format)?;

    let ffmpeg = if format.is_image() {
        None
    } else {
        Some(ensure_ffmpeg(&app).await?)
    };

    static NEXT_ID: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let id = format!(
        "{}-{}",
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|error| error.to_string())?
            .as_millis(),
        NEXT_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    );

    emit_progress(
        &app,
        &id,
        &input,
        &output,
        Some(0.0),
        "running",
        "Conversão iniciada.",
    );
    let worker_app = app.clone();
    let worker_id = id.clone();
    thread::spawn(move || {
        let result = if format.is_image() {
            convert_image(&input, &output, format, quality)
        } else {
            let ffmpeg = ffmpeg.expect("FFmpeg was prepared before starting the worker");
            let duration = ffprobe_duration(&ffmpeg, &input);
            let args = ffmpeg_arguments(format, &input, None);
            if let Format::Discord(max_size_mb) = format {
                match duration {
                    Some(duration) => {
                        let bitrate = bitrate_for_discord(max_size_mb, duration);
                        let args = ffmpeg_arguments(format, &input, Some(bitrate));
                        let first_attempt = run_ffmpeg(
                            &worker_app,
                            &worker_id,
                            &input,
                            &output,
                            &ffmpeg,
                            &args,
                            Some(duration),
                            0.0,
                            0.7,
                        );
                        match first_attempt {
                            Ok(_)
                                if fs::metadata(&output).is_ok_and(|metadata| {
                                    metadata.len() <= max_size_mb as u64 * 1024 * 1024
                                }) =>
                            {
                                Ok(())
                            }
                            Ok(_) => {
                                let tighter_bitrate = (bitrate as f64 * 0.72) as u64;
                                let retry_args =
                                    ffmpeg_arguments(format, &input, Some(tighter_bitrate));
                                run_ffmpeg(
                                    &worker_app,
                                    &worker_id,
                                    &input,
                                    &output,
                                    &ffmpeg,
                                    &retry_args,
                                    Some(duration),
                                    0.7,
                                    0.3,
                                )
                                .and_then(|_| {
                                    let size = fs::metadata(&output)
                                        .map_err(|error| error.to_string())?
                                        .len();
                                    if size <= max_size_mb as u64 * 1024 * 1024 {
                                        Ok(())
                                    } else {
                                        Err(format!(
                                            "O vídeo ainda excede {max_size_mb} MB após a compressão."
                                        ))
                                    }
                                })
                            }
                            Err(error) => Err(error),
                        }
                    }
                    None => Err(
                        "Não foi possível detectar a duração para calcular o bitrate do Discord."
                            .to_string(),
                    ),
                }
            } else {
                run_ffmpeg(
                    &worker_app,
                    &worker_id,
                    &input,
                    &output,
                    &ffmpeg,
                    &args,
                    duration,
                    0.0,
                    1.0,
                )
                .map(|_| ())
            }
        };

        match result {
            Ok(()) => emit_progress(
                &worker_app,
                &worker_id,
                &input,
                &output,
                Some(100.0),
                "done",
                "Conversão concluída.",
            ),
            Err(error) => {
                if output.exists() {
                    let _ = fs::remove_file(&output);
                }
                emit_progress(
                    &worker_app,
                    &worker_id,
                    &input,
                    &output,
                    None,
                    "error",
                    error,
                );
            }
        }
    });

    Ok(id)
}

pub fn open_conversion_output_impl(path: Option<String>) -> Result<(), String> {
    let directory = output_directory(path)?;
    open::that(&directory)
        .map_err(|error| format!("Não foi possível abrir a pasta de saída: {error}"))
}

#[cfg(test)]
mod tests {
    use super::{bitrate_for_discord, Format};

    #[test]
    fn accepts_requested_formats_and_rejects_unknown_values() {
        assert!(Format::parse("discord10").is_ok());
        assert!(Format::parse("webp").is_ok());
        assert!(Format::parse("exe").is_err());
    }

    #[test]
    fn discord_bitrate_is_positive_for_long_media() {
        assert!(bitrate_for_discord(10, 600.0) > 0);
    }
}
