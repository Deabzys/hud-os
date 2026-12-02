use serde::Serialize;
use std::{
    io::{BufRead, BufReader},
    process::{Child, Command, ExitStatus, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter};

const SHELL_TIMEOUT: Duration = Duration::from_secs(120);
const MAX_SHELL_OUTPUT_BYTES: usize = 1024 * 1024;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellOutput {
    pub id: String,
    pub stream: String,
    pub text: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellComplete {
    pub id: String,
    pub exit_code: Option<i32>,
    pub timed_out: bool,
}

fn forward_shell_output<R: std::io::Read + Send + 'static>(
    stream: R,
    stream_name: &'static str,
    sender: mpsc::Sender<(&'static str, String)>,
) -> thread::JoinHandle<()> {
    thread::spawn(move || {
        for line in BufReader::new(stream).lines() {
            match line {
                Ok(text) => {
                    if sender.send((stream_name, text)).is_err() {
                        break;
                    }
                }
                Err(error) => {
                    let _ = sender.send((stream_name, format!("Falha ao ler saída: {error}")));
                    break;
                }
            }
        }
    })
}

fn terminate_shell(child: &mut Child) {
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

pub fn run_shell_command_impl(app: AppHandle, command: String) -> Result<String, String> {
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, command);
        return Err(
            "O terminal PowerShell integrado está disponível somente no Windows.".to_string(),
        );
    }

    #[cfg(target_os = "windows")]
    {
        let command = command.trim().to_string();
        if command.is_empty() {
            return Err("Digite um comando PowerShell.".to_string());
        }
        if command.len() > 16_384 {
            return Err("O comando excede o limite de 16 KB.".to_string());
        }

        static NEXT_ID: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        let id = format!(
            "{}-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|error| error.to_string())?
                .as_millis(),
            NEXT_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        );
        let mut process = Command::new("powershell.exe")
            .args(["-NoLogo", "-NoProfile", "-NonInteractive", "-Command"])
            .arg(command)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| format!("Não foi possível iniciar PowerShell: {error}"))?;

        let (sender, receiver) = mpsc::channel();
        let mut readers = Vec::new();
        if let Some(stdout) = process.stdout.take() {
            readers.push(forward_shell_output(stdout, "stdout", sender.clone()));
        }
        if let Some(stderr) = process.stderr.take() {
            readers.push(forward_shell_output(stderr, "stderr", sender.clone()));
        }
        drop(sender);

        let worker_app = app.clone();
        let worker_id = id.clone();
        thread::spawn(move || {
            let started = std::time::Instant::now();
            let mut total_bytes = 0_usize;
            let mut overflow_reported = false;
            let exit_status: Result<ExitStatus, String>;
            let mut timed_out = false;

            loop {
                if started.elapsed() >= SHELL_TIMEOUT {
                    timed_out = true;
                    terminate_shell(&mut process);
                    exit_status = process.wait().map_err(|error| error.to_string());
                    break;
                }

                match process.try_wait() {
                    Ok(Some(status)) => {
                        exit_status = Ok(status);
                        break;
                    }
                    Ok(None) => match receiver.recv_timeout(Duration::from_millis(100)) {
                        Ok((stream, text)) => {
                            total_bytes = total_bytes.saturating_add(text.len());
                            if total_bytes <= MAX_SHELL_OUTPUT_BYTES {
                                if let Err(error) = worker_app.emit(
                                    "shell-output",
                                    ShellOutput {
                                        id: worker_id.clone(),
                                        stream: stream.to_string(),
                                        text,
                                    },
                                ) {
                                    eprintln!("Falha ao emitir saída do terminal: {error}");
                                }
                            } else if !overflow_reported {
                                overflow_reported = true;
                                let _ = worker_app.emit(
                                    "shell-output",
                                    ShellOutput {
                                        id: worker_id.clone(),
                                        stream: "stderr".to_string(),
                                        text: "Saída limitada a 1 MB; o processo continua até terminar ou atingir o timeout.".to_string(),
                                    },
                                );
                            }
                        }
                        Err(mpsc::RecvTimeoutError::Timeout) => {}
                        Err(mpsc::RecvTimeoutError::Disconnected) => {
                            thread::sleep(Duration::from_millis(100));
                        }
                    },
                    Err(error) => {
                        terminate_shell(&mut process);
                        let _ = process.wait();
                        exit_status = Err(format!("Falha ao monitorar PowerShell: {error}"));
                        break;
                    }
                }
            }

            for reader in readers {
                let _ = reader.join();
            }
            for (stream, text) in receiver.try_iter() {
                if total_bytes >= MAX_SHELL_OUTPUT_BYTES {
                    break;
                }
                total_bytes = total_bytes.saturating_add(text.len());
                let _ = worker_app.emit(
                    "shell-output",
                    ShellOutput {
                        id: worker_id.clone(),
                        stream: stream.to_string(),
                        text,
                    },
                );
            }

            let exit_code = match exit_status {
                Ok(status) => status.code(),
                Err(error) => {
                    let _ = worker_app.emit(
                        "shell-output",
                        ShellOutput {
                            id: worker_id.clone(),
                            stream: "stderr".to_string(),
                            text: error,
                        },
                    );
                    None
                }
            };
            if timed_out {
                let _ = worker_app.emit(
                    "shell-output",
                    ShellOutput {
                        id: worker_id.clone(),
                        stream: "stderr".to_string(),
                        text: "Comando encerrado após atingir o limite de 120 segundos."
                            .to_string(),
                    },
                );
            }
            if let Err(error) = worker_app.emit(
                "shell-complete",
                ShellComplete {
                    id: worker_id,
                    exit_code,
                    timed_out,
                },
            ) {
                eprintln!("Falha ao emitir a conclusão do terminal: {error}");
            }
        });

        Ok(id)
    }
}

#[cfg(test)]
mod tests {
    use super::{MAX_SHELL_OUTPUT_BYTES, SHELL_TIMEOUT};

    #[test]
    fn shell_limits_are_bounded() {
        assert_eq!(SHELL_TIMEOUT.as_secs(), 120);
        assert_eq!(MAX_SHELL_OUTPUT_BYTES, 1024 * 1024);
    }
}
