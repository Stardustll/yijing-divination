use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Key, Nonce};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use keyring::{Entry, Error as KeyringError};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

const VAULT_SERVICE_NAME: &str = "com.yijing.divination.desktop";
const MAX_VAULT_KEY_LEN: usize = 128;

#[derive(Debug, Serialize, Deserialize)]
struct EncryptedVaultFile {
    version: u8,
    nonce: String,
    ciphertext: String,
}

pub struct VaultStore {
    service_name: String,
    fallback_file: PathBuf,
    fallback_key_file: PathBuf,
    use_os_keyring: bool,
    fallback_lock: Mutex<()>,
}

impl VaultStore {
    pub fn new(data_dir: &Path) -> Self {
        Self {
            service_name: VAULT_SERVICE_NAME.to_string(),
            fallback_file: data_dir.join("vault.enc.json"),
            fallback_key_file: data_dir.join(".vault.key"),
            use_os_keyring: true,
            fallback_lock: Mutex::new(()),
        }
    }

    #[cfg(test)]
    pub fn new_fallback_only(data_dir: &Path) -> Self {
        Self {
            service_name: VAULT_SERVICE_NAME.to_string(),
            fallback_file: data_dir.join("vault.enc.json"),
            fallback_key_file: data_dir.join(".vault.key"),
            use_os_keyring: false,
            fallback_lock: Mutex::new(()),
        }
    }

    pub fn get(&self, key: &str) -> Result<Option<String>, String> {
        let clean = validate_vault_key(key)?;
        // Prefer encrypted fallback when present so a newer fallback write is never shadowed
        // by a stale OS keyring entry that could not be updated or deleted while locked.
        {
            let _guard = self
                .fallback_lock
                .lock()
                .map_err(|_| "密钥库互斥锁已损坏".to_string())?;
            let map = self.read_fallback_map()?;
            if let Some(secret) = map.get(clean) {
                return Ok(Some(secret.clone()));
            }
        }
        if self.use_os_keyring {
            if let Ok(entry) = Entry::new(&self.service_name, clean) {
                match entry.get_password() {
                    Ok(secret) => return Ok(Some(secret)),
                    Err(KeyringError::NoEntry) | Err(_) => {}
                }
            }
        }
        Ok(None)
    }

    pub fn set(&self, key: &str, value: &str) -> Result<(), String> {
        let clean = validate_vault_key(key)?;
        if self.use_os_keyring {
            if let Ok(entry) = Entry::new(&self.service_name, clean) {
                if entry.set_password(value).is_ok() {
                    let _guard = self
                        .fallback_lock
                        .lock()
                        .map_err(|_| "密钥库互斥锁已损坏".to_string())?;
                    let _ = self.remove_from_fallback_locked(clean);
                    return Ok(());
                }
                // Best-effort clear of any stale OS keyring value before persisting to fallback.
                let _ = entry.delete_credential();
            }
        }
        let _guard = self
            .fallback_lock
            .lock()
            .map_err(|_| "密钥库互斥锁已损坏".to_string())?;
        let mut map = self.read_fallback_map()?;
        map.insert(clean.to_string(), value.to_string());
        self.write_fallback_map(&map)
    }

    pub fn delete(&self, key: &str) -> Result<bool, String> {
        let clean = validate_vault_key(key)?;
        let mut deleted = false;
        if self.use_os_keyring {
            if let Ok(entry) = Entry::new(&self.service_name, clean) {
                if entry.delete_credential().is_ok() {
                    deleted = true;
                }
            }
        }
        let _guard = self
            .fallback_lock
            .lock()
            .map_err(|_| "密钥库互斥锁已损坏".to_string())?;
        if self.remove_from_fallback_locked(clean)? {
            deleted = true;
        }
        Ok(deleted)
    }

    fn remove_from_fallback_locked(&self, clean: &str) -> Result<bool, String> {
        if !self.fallback_file.exists() {
            return Ok(false);
        }
        let mut map = self.read_fallback_map()?;
        let removed = map.remove(clean).is_some();
        if removed {
            self.write_fallback_map(&map)?;
        }
        Ok(removed)
    }

    fn load_or_create_fallback_key(&self) -> Result<[u8; 32], String> {
        if let Some(parent) = self.fallback_key_file.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建密钥库目录失败: {e}"))?;
        }
        if self.fallback_key_file.exists() {
            let encoded = fs::read_to_string(&self.fallback_key_file)
                .map_err(|e| format!("读取加密回退密钥失败: {e}"))?;
            let bytes = BASE64
                .decode(encoded.trim())
                .map_err(|e| format!("解码加密回退密钥失败: {e}"))?;
            if bytes.len() != 32 {
                return Err("加密回退密钥文件长度非法，拒绝覆盖现有密钥".to_string());
            }
            let mut key = [0u8; 32];
            key.copy_from_slice(&bytes);
            return Ok(key);
        }

        let mut key = [0u8; 32];
        rand::thread_rng().fill_bytes(&mut key);
        write_private_file(
            &self.fallback_key_file,
            BASE64.encode(key).as_bytes(),
            "写入加密回退密钥失败",
        )?;
        Ok(key)
    }

    fn read_fallback_map(&self) -> Result<BTreeMap<String, String>, String> {
        if !self.fallback_file.exists() {
            return Ok(BTreeMap::new());
        }
        let raw = fs::read_to_string(&self.fallback_file)
            .map_err(|e| format!("读取本地加密密钥库失败: {e}"))?;
        let file: EncryptedVaultFile =
            serde_json::from_str(&raw).map_err(|e| format!("解析本地加密密钥库失败: {e}"))?;
        let key_bytes = self.load_or_create_fallback_key()?;
        let nonce_bytes = BASE64
            .decode(&file.nonce)
            .map_err(|e| format!("解码密钥库 nonce 失败: {e}"))?;
        let cipher_bytes = BASE64
            .decode(&file.ciphertext)
            .map_err(|e| format!("解码密钥库密文失败: {e}"))?;
        if nonce_bytes.len() != 12 {
            return Err("本地加密密钥库 nonce 长度非法".to_string());
        }
        let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&key_bytes));
        let plain = cipher
            .decrypt(Nonce::from_slice(&nonce_bytes), cipher_bytes.as_ref())
            .map_err(|_| "解密本地加密密钥库失败".to_string())?;
        serde_json::from_slice(&plain).map_err(|e| format!("反序列化本地密钥库内容失败: {e}"))
    }

    fn write_fallback_map(&self, map: &BTreeMap<String, String>) -> Result<(), String> {
        if let Some(parent) = self.fallback_file.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建密钥库目录失败: {e}"))?;
        }
        let key_bytes = self.load_or_create_fallback_key()?;
        let plain = serde_json::to_vec(map).map_err(|e| format!("序列化本地密钥库失败: {e}"))?;
        let mut nonce_bytes = [0u8; 12];
        rand::thread_rng().fill_bytes(&mut nonce_bytes);
        let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&key_bytes));
        let ciphertext = cipher
            .encrypt(Nonce::from_slice(&nonce_bytes), plain.as_ref())
            .map_err(|_| "加密本地密钥库失败".to_string())?;
        let payload = EncryptedVaultFile {
            version: 1,
            nonce: BASE64.encode(nonce_bytes),
            ciphertext: BASE64.encode(ciphertext),
        };
        let json = serde_json::to_string_pretty(&payload)
            .map_err(|e| format!("编码本地加密密钥库失败: {e}"))?;
        write_private_file(
            &self.fallback_file,
            json.as_bytes(),
            "写入本地加密密钥库失败",
        )
    }
}

fn write_private_file(path: &Path, content: &[u8], error_label: &str) -> Result<(), String> {
    use std::io::Write;
    use std::sync::atomic::{AtomicU64, Ordering};
    static TMP_SEQ: AtomicU64 = AtomicU64::new(1);

    let parent = path
        .parent()
        .ok_or_else(|| format!("{error_label}: 缺少父目录"))?;
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("vault");
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp_path = parent.join(format!(".{file_name}.{}.{seq}.tmp", std::process::id()));

    let write_res = (|| -> Result<(), String> {
        #[cfg(unix)]
        let mut file = {
            use std::os::unix::fs::OpenOptionsExt;
            fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .mode(0o600)
                .open(&tmp_path)
                .map_err(|e| format!("{error_label}: {e}"))?
        };
        #[cfg(not(unix))]
        let mut file = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&tmp_path)
            .map_err(|e| format!("{error_label}: {e}"))?;

        file.write_all(content)
            .map_err(|e| format!("{error_label}: {e}"))?;
        file.sync_all()
            .map_err(|e| format!("{error_label}: {e}"))?;
        drop(file);

        #[cfg(unix)]
        fs::set_permissions(&tmp_path, fs::Permissions::from_mode(0o600))
            .map_err(|e| format!("设置私钥文件权限失败: {e}"))?;

        fs::rename(&tmp_path, path).map_err(|e| format!("{error_label}: {e}"))
    })();

    if write_res.is_err() {
        let _ = fs::remove_file(&tmp_path);
    }
    write_res
}

fn validate_vault_key(raw: &str) -> Result<&str, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_VAULT_KEY_LEN {
        return Err("密钥库键名不能为空且长度不得超过 128 字符".to_string());
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | ':' | '/'))
    {
        return Err("密钥库键名仅允许 ASCII 字母、数字及 _ - . : /".to_string());
    }
    Ok(trimmed)
}

#[tauri::command]
pub fn vault_get(
    state: tauri::State<'_, VaultStore>,
    key: String,
) -> Result<Option<String>, String> {
    state.get(&key)
}

#[tauri::command]
pub fn vault_set(
    state: tauri::State<'_, VaultStore>,
    key: String,
    value: String,
) -> Result<(), String> {
    state.set(&key, &value)
}

#[tauri::command]
pub fn vault_delete(state: tauri::State<'_, VaultStore>, key: String) -> Result<bool, String> {
    state.delete(&key)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn encrypted_fallback_vault_roundtrip_and_no_plaintext_on_disk() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("yijing-vault-test-{nanos}"));
        let vault = VaultStore::new_fallback_only(&dir);

        let secret = "sk-yijing-super-secret-token-998877";
        vault.set("ai:key:deepseek", secret).expect("vault set");
        assert_eq!(
            vault.get("ai:key:deepseek").expect("vault get").as_deref(),
            Some(secret)
        );

        let raw_file = fs::read_to_string(dir.join("vault.enc.json")).expect("read vault file");
        assert!(!raw_file.contains(secret));

        assert!(vault.delete("ai:key:deepseek").expect("vault delete"));
        assert_eq!(vault.get("ai:key:deepseek").expect("vault get after del"), None);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn corrupt_fallback_key_is_rejected_without_overwrite() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("yijing-vault-badkey-{nanos}"));
        fs::create_dir_all(&dir).expect("create temp dir");
        let key_path = dir.join(".vault.key");
        let corrupt = BASE64.encode([7u8; 16]);
        fs::write(&key_path, &corrupt).expect("write corrupt key");

        let vault = VaultStore::new_fallback_only(&dir);
        let err = vault
            .set("ai:key:test", "secret-value")
            .expect_err("must reject corrupt fallback key");
        assert!(err.contains("长度非法"), "unexpected error: {err}");
        assert_eq!(
            fs::read_to_string(&key_path).expect("read key file"),
            corrupt
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_invalid_vault_keys() {
        assert!(validate_vault_key("").is_err());
        assert!(validate_vault_key("bad key with spaces").is_err());
        assert!(validate_vault_key("ai:key:deepseek-main").is_ok());
    }

    #[test]
    fn atomic_private_write_replaces_target_without_leaving_temp_files() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("yijing-vault-atomic-{nanos}"));
        fs::create_dir_all(&dir).expect("create temp dir");
        let target = dir.join("vault.enc.json");

        write_private_file(&target, b"first", "atomic test").expect("first write");
        write_private_file(&target, b"second-version", "atomic test").expect("second write");

        assert_eq!(fs::read_to_string(&target).expect("read"), "second-version");
        let entries: Vec<String> = fs::read_dir(&dir)
            .expect("read dir")
            .filter_map(|e| e.ok().and_then(|d| d.file_name().into_string().ok()))
            .collect();
        assert_eq!(entries, vec!["vault.enc.json"]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn fallback_entry_takes_precedence_over_stale_keyring_read_path() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("yijing-vault-precedence-{nanos}"));
        let fallback_writer = VaultStore::new_fallback_only(&dir);
        fallback_writer
            .set("ai:key:fallback-wins", "newer-fallback-secret")
            .expect("fallback set");

        // Even with OS keyring enabled, `get` checks fallback first and never shadows it.
        let combined = VaultStore::new(&dir);
        assert_eq!(
            combined
                .get("ai:key:fallback-wins")
                .expect("combined get")
                .as_deref(),
            Some("newer-fallback-secret")
        );
        let _ = fs::remove_dir_all(&dir);
    }
}
