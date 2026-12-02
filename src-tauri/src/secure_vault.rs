use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use pbkdf2::pbkdf2_hmac;
use rand::{rngs::OsRng, RngCore};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex, OnceLock,
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager};

const PBKDF2_ROUNDS: u32 = 600_000;
const MAX_VAULT_BYTES: usize = 5 * 1024 * 1024;
static CLIPBOARD_MONITOR_ENABLED: AtomicBool = AtomicBool::new(false);
static SENSITIVE_CLIPBOARD: OnceLock<Mutex<Option<(String, Instant)>>> = OnceLock::new();

#[derive(Clone, Serialize, Deserialize)]
struct VaultEnvelope {
    version: u8,
    salt: String,
    nonce: String,
    ciphertext: String,
}

fn vault_file(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = app
        .path()
        .app_config_dir()
        .map_err(|error| format!("Não foi possível acessar a configuração do app: {error}"))?;
    fs::create_dir_all(&directory)
        .map_err(|error| format!("Não foi possível preparar o cofre local: {error}"))?;
    Ok(directory.join("vault.enc"))
}

fn sensitive_clipboard_text() -> Option<String> {
    let sensitive = SENSITIVE_CLIPBOARD.get_or_init(|| Mutex::new(None));
    let mut value = sensitive.lock().unwrap_or_else(|error| error.into_inner());
    if value
        .as_ref()
        .is_some_and(|(_, expires)| *expires <= Instant::now())
    {
        *value = None;
    }
    value.as_ref().map(|(text, _)| text.clone())
}

fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut encoded = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        encoded.push(HEX[(byte >> 4) as usize] as char);
        encoded.push(HEX[(byte & 0x0f) as usize] as char);
    }
    encoded
}

fn hex_decode(value: &str) -> Result<Vec<u8>, String> {
    if value.len() % 2 != 0 {
        return Err("O arquivo do cofre está corrompido.".to_string());
    }
    value
        .as_bytes()
        .chunks_exact(2)
        .map(|pair| {
            let high = (pair[0] as char)
                .to_digit(16)
                .ok_or_else(|| "O arquivo do cofre está corrompido.".to_string())?;
            let low = (pair[1] as char)
                .to_digit(16)
                .ok_or_else(|| "O arquivo do cofre está corrompido.".to_string())?;
            Ok(((high << 4) | low) as u8)
        })
        .collect()
}

fn derive_key(password: &str, salt: &[u8]) -> [u8; 32] {
    let mut key = [0_u8; 32];
    pbkdf2_hmac::<Sha256>(password.as_bytes(), salt, PBKDF2_ROUNDS, &mut key);
    key
}

fn decrypt_envelope(envelope: VaultEnvelope, password: &str) -> Result<String, String> {
    if envelope.version != 1 {
        return Err("A versão do cofre não é compatível com este HUD//OS.".to_string());
    }
    let salt = hex_decode(&envelope.salt)?;
    let nonce_bytes = hex_decode(&envelope.nonce)?;
    let ciphertext = hex_decode(&envelope.ciphertext)?;
    if salt.len() != 16 || nonce_bytes.len() != 12 {
        return Err("O arquivo do cofre está corrompido.".to_string());
    }
    let key = derive_key(password, &salt);
    let cipher = Aes256Gcm::new_from_slice(&key)
        .map_err(|_| "Não foi possível preparar a descriptografia.".to_string())?;
    let plaintext = cipher
        .decrypt(Nonce::from_slice(&nonce_bytes), ciphertext.as_ref())
        .map_err(|_| "Senha mestra incorreta ou arquivo do cofre corrompido.".to_string())?;
    String::from_utf8(plaintext)
        .map_err(|_| "O conteúdo descriptografado do cofre não é válido.".to_string())
}

fn encrypt_envelope(plaintext: &str, password: &str) -> Result<VaultEnvelope, String> {
    let mut salt = [0_u8; 16];
    let mut nonce = [0_u8; 12];
    OsRng
        .try_fill_bytes(&mut salt)
        .map_err(|error| format!("Não foi possível gerar o salt do cofre: {error}"))?;
    OsRng
        .try_fill_bytes(&mut nonce)
        .map_err(|error| format!("Não foi possível gerar o nonce do cofre: {error}"))?;

    let key = derive_key(password, &salt);
    let cipher = Aes256Gcm::new_from_slice(&key)
        .map_err(|_| "Não foi possível preparar a criptografia.".to_string())?;
    let ciphertext = cipher
        .encrypt(Nonce::from_slice(&nonce), plaintext.as_bytes())
        .map_err(|_| "Não foi possível criptografar o conteúdo do cofre.".to_string())?;
    Ok(VaultEnvelope {
        version: 1,
        salt: hex_encode(&salt),
        nonce: hex_encode(&nonce),
        ciphertext: hex_encode(&ciphertext),
    })
}

pub fn vault_exists_impl(app: &AppHandle) -> Result<bool, String> {
    Ok(vault_file(app)?.is_file())
}

pub fn vault_load_impl(app: &AppHandle, password: String) -> Result<Option<String>, String> {
    if password.is_empty() {
        return Err("Informe a senha mestra.".to_string());
    }
    let path = vault_file(app)?;
    if !path.is_file() {
        return Ok(None);
    }
    let contents =
        fs::read(&path).map_err(|error| format!("Não foi possível ler vault.enc: {error}"))?;
    let envelope: VaultEnvelope = serde_json::from_slice(&contents)
        .map_err(|error| format!("vault.enc está inválido: {error}"))?;
    decrypt_envelope(envelope, &password).map(Some)
}

fn replace_file(temp: &Path, destination: &Path) -> Result<(), String> {
    let backup = destination.with_extension("enc.backup");
    let had_previous = destination.exists();
    if had_previous {
        fs::rename(destination, &backup)
            .map_err(|error| format!("Não foi possível preservar o cofre atual: {error}"))?;
    }
    if let Err(error) = fs::rename(temp, destination) {
        if had_previous {
            let _ = fs::rename(&backup, destination);
        }
        let _ = fs::remove_file(temp);
        return Err(format!("Não foi possível salvar vault.enc: {error}"));
    }
    if had_previous {
        fs::remove_file(backup).map_err(|error| {
            format!("Cofre salvo, mas não foi possível limpar o backup: {error}")
        })?;
    }
    Ok(())
}

pub fn vault_save_impl(app: &AppHandle, password: String, plaintext: String) -> Result<(), String> {
    if password.chars().count() < 10 {
        return Err("A senha mestra precisa ter pelo menos 10 caracteres.".to_string());
    }
    if plaintext.len() > MAX_VAULT_BYTES {
        return Err("O conteúdo do cofre excede o limite de 5 MB.".to_string());
    }
    let path = vault_file(app)?;
    let envelope = encrypt_envelope(&plaintext, &password)?;
    let bytes = serde_json::to_vec(&envelope)
        .map_err(|error| format!("Não foi possível serializar o cofre: {error}"))?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| error.to_string())?
        .as_millis();
    let temp = path.with_file_name(format!("vault-{stamp}.tmp"));
    fs::write(&temp, bytes)
        .map_err(|error| format!("Falha ao escrever cofre temporário: {error}"))?;
    replace_file(&temp, &path)
}

pub fn set_clipboard_monitor_impl(app: AppHandle, enabled: bool) -> Result<(), String> {
    if !enabled {
        CLIPBOARD_MONITOR_ENABLED.store(false, Ordering::Release);
        return Ok(());
    }
    if CLIPBOARD_MONITOR_ENABLED.swap(true, Ordering::AcqRel) {
        return Ok(());
    }

    thread::spawn(move || {
        let mut clipboard = match arboard::Clipboard::new() {
            Ok(clipboard) => clipboard,
            Err(error) => {
                CLIPBOARD_MONITOR_ENABLED.store(false, Ordering::Release);
                let _ = app.emit(
                    "clipboard-monitor-error",
                    format!("Não foi possível iniciar o monitor de clipboard: {error}"),
                );
                return;
            }
        };
        let mut previous = clipboard.get_text().ok();
        while CLIPBOARD_MONITOR_ENABLED.load(Ordering::Acquire) {
            if let Ok(text) = clipboard.get_text() {
                let value = text.trim();
                if !value.is_empty()
                    && value.len() <= 20_000
                    && previous.as_deref() != Some(text.as_str())
                {
                    if sensitive_clipboard_text().as_deref() != Some(text.as_str()) {
                        if let Err(error) = app.emit("clipboard-history-item", text.clone()) {
                            eprintln!("Falha ao emitir atualização do clipboard: {error}");
                        }
                    }
                    previous = Some(text);
                }
            }
            thread::sleep(Duration::from_millis(650));
        }
    });
    Ok(())
}

pub fn write_clipboard_text_impl(text: String) -> Result<(), String> {
    if text.len() > 100_000 {
        return Err("O texto excede o limite de 100 KB do clipboard.".to_string());
    }
    let mut clipboard = arboard::Clipboard::new()
        .map_err(|error| format!("Não foi possível acessar o clipboard: {error}"))?;
    clipboard
        .set_text(text)
        .map_err(|error| format!("Não foi possível copiar para o clipboard: {error}"))
}

pub fn write_secret_clipboard_text_impl(text: String) -> Result<(), String> {
    if text.is_empty() || text.len() > 100_000 {
        return Err("O segredo está vazio ou excede o limite de 100 KB.".to_string());
    }
    let mut clipboard = arboard::Clipboard::new()
        .map_err(|error| format!("Não foi possível acessar o clipboard: {error}"))?;
    clipboard
        .set_text(text.clone())
        .map_err(|error| format!("Não foi possível copiar o segredo: {error}"))?;
    let sensitive = SENSITIVE_CLIPBOARD.get_or_init(|| Mutex::new(None));
    *sensitive.lock().unwrap_or_else(|error| error.into_inner()) =
        Some((text.clone(), Instant::now() + Duration::from_secs(20)));

    thread::spawn(move || {
        thread::sleep(Duration::from_secs(20));
        match clear_clipboard_impl(text) {
            Ok(_) => {}
            Err(error) => eprintln!("Falha ao limpar o clipboard após copiar um segredo: {error}"),
        }
        let sensitive = SENSITIVE_CLIPBOARD.get_or_init(|| Mutex::new(None));
        let mut current = sensitive.lock().unwrap_or_else(|error| error.into_inner());
        if current
            .as_ref()
            .is_some_and(|(_, expires)| *expires <= Instant::now())
        {
            *current = None;
        }
    });
    Ok(())
}

pub fn clear_clipboard_impl(expected_text: String) -> Result<bool, String> {
    let mut clipboard = arboard::Clipboard::new()
        .map_err(|error| format!("Não foi possível acessar o clipboard: {error}"))?;
    let current = clipboard
        .get_text()
        .map_err(|error| format!("Não foi possível ler o clipboard: {error}"))?;
    if current == expected_text {
        clipboard
            .set_text(String::new())
            .map_err(|error| format!("Não foi possível limpar o clipboard: {error}"))?;
        return Ok(true);
    }
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::{decrypt_envelope, encrypt_envelope, hex_decode, hex_encode};

    #[test]
    fn vault_envelope_round_trips_and_rejects_wrong_password() {
        let envelope = encrypt_envelope("secret payload", "correct horse battery staple")
            .expect("encryption should succeed");
        assert_eq!(
            decrypt_envelope(envelope.clone(), "correct horse battery staple")
                .expect("decryption should succeed"),
            "secret payload"
        );
        assert!(decrypt_envelope(envelope, "wrong password").is_err());
    }

    #[test]
    fn hex_encoding_round_trips() {
        let value = [0, 1, 15, 16, 255];
        assert_eq!(hex_decode(&hex_encode(&value)).unwrap(), value);
    }
}
