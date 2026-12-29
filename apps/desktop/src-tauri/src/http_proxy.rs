use crate::vault::VaultStore;
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use futures_util::StreamExt;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use reqwest::{Client, Method};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::str::FromStr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::ipc::Channel;
use tokio::sync::oneshot;
use url::Url;

const DEFAULT_TIMEOUT_MS: u64 = 30_000;
const DEFAULT_CONNECT_TIMEOUT_MS: u64 = 15_000;
const DEFAULT_STREAM_TIMEOUT_MS: u64 = 120_000;
const MAX_RESPONSE_BODY_BYTES: usize = 32 * 1024 * 1024;
const BLOCKED_METADATA_HOSTS: &[&str] = &[
    "169.254.169.254",
    "metadata.google.internal",
    "metadata.goog",
    "100.100.100.200",
];
const BLOCKED_METADATA_IPV4: &[std::net::Ipv4Addr] = &[
    std::net::Ipv4Addr::new(169, 254, 169, 254),
    std::net::Ipv4Addr::new(100, 100, 100, 200),
];
const BLOCKED_METADATA_IPV6: &[std::net::Ipv6Addr] =
    &[std::net::Ipv6Addr::new(0xfd00, 0x0ec2, 0, 0, 0, 0, 0, 0x0254)];

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultHeaderInjection {
    pub header_name: String,
    pub vault_key: String,
    #[serde(default)]
    pub prefix: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpProxyRequest {
    pub url: String,
    #[serde(default = "default_get_method")]
    pub method: String,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    pub body: Option<String>,
    pub body_base64: Option<String>,
    pub timeout_ms: Option<u64>,
    #[serde(default)]
    pub response_mode: Option<String>,
    #[serde(default)]
    pub vault_headers: Vec<VaultHeaderInjection>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpProxyResponse {
    pub status: u16,
    pub ok: bool,
    pub headers: HashMap<String, String>,
    pub body: String,
    pub body_base64: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpStreamRequest {
    pub stream_id: Option<String>,
    pub url: String,
    #[serde(default = "default_post_method")]
    pub method: String,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    pub body: Option<String>,
    pub timeout_ms: Option<u64>,
    #[serde(default)]
    pub vault_headers: Vec<VaultHeaderInjection>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamStartAck {
    pub stream_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum StreamChunk {
    Meta {
        #[serde(rename = "streamId")]
        stream_id: String,
        status: u16,
        ok: bool,
        headers: HashMap<String, String>,
    },
    Data {
        #[serde(rename = "streamId")]
        stream_id: String,
        chunk: String,
    },
    Done {
        #[serde(rename = "streamId")]
        stream_id: String,
    },
    Aborted {
        #[serde(rename = "streamId")]
        stream_id: String,
    },
    Error {
        #[serde(rename = "streamId")]
        stream_id: String,
        error: String,
    },
}

fn default_get_method() -> String {
    "GET".to_string()
}

fn default_post_method() -> String {
    "POST".to_string()
}

pub struct StreamRegistry {
    active: Mutex<HashMap<String, oneshot::Sender<()>>>,
    counter: AtomicU64,
}

impl StreamRegistry {
    pub fn new() -> Self {
        Self {
            active: Mutex::new(HashMap::new()),
            counter: AtomicU64::new(1),
        }
    }

    pub fn next_id(&self) -> String {
        let seq = self.counter.fetch_add(1, Ordering::Relaxed);
        format!("stream-{seq}")
    }

    pub fn register(&self, stream_id: &str) -> Result<oneshot::Receiver<()>, String> {
        let (tx, rx) = oneshot::channel();
        let mut guard = self
            .active
            .lock()
            .map_err(|_| "流式注册表互斥锁已损坏".to_string())?;
        if let Some(prev) = guard.insert(stream_id.to_string(), tx) {
            let _ = prev.send(());
        }
        Ok(rx)
    }

    pub fn abort(&self, stream_id: &str) -> bool {
        let sender = self
            .active
            .lock()
            .ok()
            .and_then(|mut guard| guard.remove(stream_id));
        if let Some(tx) = sender {
            let _ = tx.send(());
            true
        } else {
            false
        }
    }

    pub fn remove(&self, stream_id: &str) {
        if let Ok(mut guard) = self.active.lock() {
            guard.remove(stream_id);
        }
    }

    #[cfg(test)]
    pub fn active_count(&self) -> usize {
        self.active.lock().map(|g| g.len()).unwrap_or(0)
    }
}

pub struct HttpProxyState {
    client: Client,
    registry: Arc<StreamRegistry>,
}

impl HttpProxyState {
    pub fn new() -> Result<Self, String> {
        let client = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_millis(DEFAULT_CONNECT_TIMEOUT_MS))
            .pool_idle_timeout(Duration::from_secs(60))
            .build()
            .map_err(|e| format!("初始化 HTTP 代理客户端失败: {e}"))?;
        Ok(Self {
            client,
            registry: Arc::new(StreamRegistry::new()),
        })
    }
}

fn is_blocked_ip(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v4) => v4.is_link_local() || BLOCKED_METADATA_IPV4.contains(&v4),
        std::net::IpAddr::V6(v6) => {
            if v6.is_unicast_link_local() || BLOCKED_METADATA_IPV6.contains(&v6) {
                return true;
            }
            if let Some(mapped) = v6.to_ipv4() {
                return mapped.is_link_local() || BLOCKED_METADATA_IPV4.contains(&mapped);
            }
            false
        }
    }
}

fn is_blocked_metadata_host(raw_host: &str) -> bool {
    let normalized = raw_host
        .trim_matches(|c| c == '[' || c == ']')
        .trim_end_matches('.')
        .to_ascii_lowercase();
    if BLOCKED_METADATA_HOSTS.contains(&normalized.as_str()) {
        return true;
    }
    if let Ok(ip) = normalized.parse::<std::net::IpAddr>() {
        return is_blocked_ip(ip);
    }
    false
}

/// Validates outbound URL syntax, scheme, embedded credentials, literal metadata/link-local IPs,
/// and DNS-resolved addresses before issuing an HTTP request.
pub async fn validate_outbound_url_with_dns(raw: &str) -> Result<Url, String> {
    let parsed = validate_outbound_url(raw)?;
    let Some(host) = parsed.host_str() else {
        return Err("目标 URL 缺少主机名".to_string());
    };
    let clean_host = host.trim_matches(|c| c == '[' || c == ']');
    if clean_host.parse::<std::net::IpAddr>().is_ok() {
        return Ok(parsed);
    }
    let port = parsed.port_or_known_default().unwrap_or(80);
    if let Ok(addrs) = tokio::net::lookup_host((clean_host, port)).await {
        for addr in addrs {
            if is_blocked_ip(addr.ip()) {
                return Err("禁止访问云元数据或链路本地地址".to_string());
            }
        }
    }
    Ok(parsed)
}

async fn read_response_bytes_capped(
    response: reqwest::Response,
    max_bytes: usize,
) -> Result<Vec<u8>, String> {
    if let Some(len) = response.content_length() {
        if len > max_bytes as u64 {
            return Err(format!("响应体大小超过上限 ({max_bytes} 字节)"));
        }
    }
    let mut stream = response.bytes_stream();
    let mut out = Vec::new();
    while let Some(item) = stream.next().await {
        let chunk = item.map_err(|e| format_reqwest_error("读取响应体失败", e))?;
        if out.len().saturating_add(chunk.len()) > max_bytes {
            return Err(format!("响应体大小超过上限 ({max_bytes} 字节)"));
        }
        out.extend_from_slice(&chunk);
    }
    Ok(out)
}

pub fn validate_outbound_url(raw: &str) -> Result<Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("目标 URL 包含非法空白或控制字符".to_string());
    }
    let parsed = Url::parse(trimmed).map_err(|e| format!("目标 URL 格式无效: {e}"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(format!("不支持的协议: {}", parsed.scheme()));
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("目标 URL 不允许包含内嵌账号密码凭据".to_string());
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "目标 URL 缺少主机名".to_string())?;
    if is_blocked_metadata_host(host) {
        return Err("禁止访问云元数据保留地址".to_string());
    }
    Ok(parsed)
}

fn build_headers(
    raw_headers: &HashMap<String, String>,
    vault_headers: &[VaultHeaderInjection],
    vault: &VaultStore,
) -> Result<HeaderMap, String> {
    let mut map = HeaderMap::new();
    for (k, v) in raw_headers {
        let name = HeaderName::from_str(k.trim())
            .map_err(|e| format!("无效请求头名称 {k}: {e}"))?;
        let val = HeaderValue::from_str(v)
            .map_err(|e| format!("无效请求头值 {k}: {e}"))?;
        map.insert(name, val);
    }
    for injection in vault_headers {
        if let Some(secret) = vault.get(&injection.vault_key)? {
            let name = HeaderName::from_str(injection.header_name.trim())
                .map_err(|e| format!("无效密钥注入头名称 {}: {e}", injection.header_name))?;
            let combined = format!("{}{}", injection.prefix, secret);
            let val = HeaderValue::from_str(&combined)
                .map_err(|e| format!("密钥注入头值非法 {}: {e}", injection.header_name))?;
            map.insert(name, val);
        }
    }
    Ok(map)
}

fn response_headers_to_map(headers: &HeaderMap) -> HashMap<String, String> {
    let mut out = HashMap::new();
    for (k, v) in headers {
        if let Ok(val) = v.to_str() {
            out.insert(k.as_str().to_ascii_lowercase(), val.to_string());
        }
    }
    out
}

/// Format a reqwest error without echoing the request URL (query tokens like `?key=` must never leak).
fn format_reqwest_error(context: &str, err: reqwest::Error) -> String {
    format!("{context}: {}", err.without_url())
}

/// Incrementally decodes incoming SSE bytes into UTF-8 text, keeping any trailing incomplete
/// multi-byte sequence in `pending` and replacing invalid byte sequences with `U+FFFD`
/// without recursion or per-byte allocations.
pub fn decode_utf8_streaming(pending: &mut Vec<u8>, incoming: &[u8]) -> String {
    pending.extend_from_slice(incoming);
    let mut out = String::with_capacity(pending.len());
    let mut pos = 0;

    while pos < pending.len() {
        match std::str::from_utf8(&pending[pos..]) {
            Ok(valid) => {
                out.push_str(valid);
                pos = pending.len();
            }
            Err(err) => {
                let valid_up_to = err.valid_up_to();
                if valid_up_to > 0 {
                    let valid = std::str::from_utf8(&pending[pos..pos + valid_up_to])
                        .expect("valid UTF-8 prefix");
                    out.push_str(valid);
                    pos += valid_up_to;
                }
                if let Some(invalid_len) = err.error_len() {
                    out.push('\u{FFFD}');
                    pos += invalid_len;
                } else {
                    break;
                }
            }
        }
    }

    if pos > 0 {
        pending.drain(..pos);
    }
    out
}

#[tauri::command]
pub async fn http_request(
    proxy: tauri::State<'_, HttpProxyState>,
    vault: tauri::State<'_, VaultStore>,
    req: HttpProxyRequest,
) -> Result<HttpProxyResponse, String> {
    let parsed_url = validate_outbound_url_with_dns(&req.url).await?;
    let method = Method::from_bytes(req.method.trim().to_ascii_uppercase().as_bytes())
        .map_err(|e| format!("不支持的 HTTP 方法 {}: {e}", req.method))?;
    let headers = build_headers(&req.headers, &req.vault_headers, &vault)?;
    let timeout = Duration::from_millis(req.timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS).clamp(1_000, 300_000));

    let mut builder = proxy.client.request(method, parsed_url).headers(headers).timeout(timeout);
    if let Some(b64) = req.body_base64 {
        let bytes = BASE64
            .decode(b64.trim())
            .map_err(|e| format!("解码请求体 Base64 失败: {e}"))?;
        builder = builder.body(bytes);
    } else if let Some(text) = req.body {
        builder = builder.body(text);
    }

    let response = builder
        .send()
        .await
        .map_err(|e| format_reqwest_error("HTTP 代理请求失败", e))?;
    let status = response.status().as_u16();
    let ok = response.status().is_success();
    let res_headers = response_headers_to_map(response.headers());
    let bytes = read_response_bytes_capped(response, MAX_RESPONSE_BODY_BYTES).await?;
    let is_base64_mode = matches!(
        req.response_mode.as_deref().map(str::trim),
        Some("base64") | Some("binary")
    );

    Ok(HttpProxyResponse {
        status,
        ok,
        headers: res_headers,
        body: if is_base64_mode {
            String::new()
        } else {
            String::from_utf8_lossy(&bytes).into_owned()
        },
        body_base64: if is_base64_mode {
            BASE64.encode(&bytes)
        } else {
            String::new()
        },
    })
}

#[tauri::command]
pub async fn http_stream_start(
    proxy: tauri::State<'_, HttpProxyState>,
    vault: tauri::State<'_, VaultStore>,
    req: HttpStreamRequest,
    on_event: Channel<StreamChunk>,
) -> Result<StreamStartAck, String> {
    let parsed_url = validate_outbound_url_with_dns(&req.url).await?;
    let method = Method::from_bytes(req.method.trim().to_ascii_uppercase().as_bytes())
        .map_err(|e| format!("不支持的 HTTP 流式方法 {}: {e}", req.method))?;
    let headers = build_headers(&req.headers, &req.vault_headers, &vault)?;
    let idle_timeout = Duration::from_millis(
        req.timeout_ms
            .unwrap_or(DEFAULT_STREAM_TIMEOUT_MS)
            .clamp(1_000, 600_000),
    );
    let stream_id = req
        .stream_id
        .filter(|id| !id.trim().is_empty())
        .unwrap_or_else(|| proxy.registry.next_id());

    let mut abort_rx = proxy.registry.register(&stream_id)?;
    let client = proxy.client.clone();
    let registry = Arc::clone(&proxy.registry);
    let task_stream_id = stream_id.clone();
    let body = req.body;

    tauri::async_runtime::spawn(async move {
        let mut builder = client.request(method, parsed_url).headers(headers);
        if let Some(text) = body {
            builder = builder.body(text);
        }

        let response = tokio::select! {
            _ = &mut abort_rx => {
                let _ = on_event.send(StreamChunk::Aborted { stream_id: task_stream_id.clone() });
                registry.remove(&task_stream_id);
                return;
            }
            res = tokio::time::timeout(idle_timeout, builder.send()) => match res {
                Ok(Ok(resp)) => resp,
                Ok(Err(err)) => {
                    let _ = on_event.send(StreamChunk::Error {
                        stream_id: task_stream_id.clone(),
                        error: format_reqwest_error("流式连接失败", err),
                    });
                    registry.remove(&task_stream_id);
                    return;
                }
                Err(_) => {
                    let _ = on_event.send(StreamChunk::Error {
                        stream_id: task_stream_id.clone(),
                        error: "流式连接超时".to_string(),
                    });
                    registry.remove(&task_stream_id);
                    return;
                }
            }
        };

        let status = response.status().as_u16();
        let ok = response.status().is_success();
        let res_headers = response_headers_to_map(response.headers());
        let _ = on_event.send(StreamChunk::Meta {
            stream_id: task_stream_id.clone(),
            status,
            ok,
            headers: res_headers,
        });

        let mut byte_stream = response.bytes_stream();
        let mut utf8_pending = Vec::<u8>::new();

        loop {
            tokio::select! {
                _ = &mut abort_rx => {
                    let _ = on_event.send(StreamChunk::Aborted { stream_id: task_stream_id.clone() });
                    registry.remove(&task_stream_id);
                    return;
                }
                next_item = tokio::time::timeout(idle_timeout, byte_stream.next()) => match next_item {
                    Ok(Some(Ok(bytes))) => {
                        let chunk = decode_utf8_streaming(&mut utf8_pending, &bytes);
                        if !chunk.is_empty() {
                            let _ = on_event.send(StreamChunk::Data {
                                stream_id: task_stream_id.clone(),
                                chunk,
                            });
                        }
                    }
                    Ok(Some(Err(err))) => {
                        let _ = on_event.send(StreamChunk::Error {
                            stream_id: task_stream_id.clone(),
                            error: format_reqwest_error("读取流式分片失败", err),
                        });
                        registry.remove(&task_stream_id);
                        return;
                    }
                    Err(_) => {
                        let _ = on_event.send(StreamChunk::Error {
                            stream_id: task_stream_id.clone(),
                            error: "读取流式分片空闲超时".to_string(),
                        });
                        registry.remove(&task_stream_id);
                        return;
                    }
                    Ok(None) => {
                        if !utf8_pending.is_empty() {
                            let tail = String::from_utf8_lossy(&utf8_pending).into_owned();
                            let _ = on_event.send(StreamChunk::Data {
                                stream_id: task_stream_id.clone(),
                                chunk: tail,
                            });
                        }
                        let _ = on_event.send(StreamChunk::Done { stream_id: task_stream_id.clone() });
                        registry.remove(&task_stream_id);
                        return;
                    }
                }
            }
        }
    });

    Ok(StreamStartAck { stream_id })
}

#[tauri::command]
pub fn http_stream_abort(
    proxy: tauri::State<'_, HttpProxyState>,
    stream_id: String,
) -> Result<bool, String> {
    Ok(proxy.registry.abort(stream_id.trim()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn outbound_url_validation_blocks_ssrf_metadata_and_embedded_creds() {
        assert!(validate_outbound_url("https://api.deepseek.com/v1/chat/completions").is_ok());
        assert!(validate_outbound_url("http://127.0.0.1:11434/v1/chat/completions").is_ok());
        assert!(validate_outbound_url("http://user:pass@example.com/v1").is_err());
        assert!(validate_outbound_url("http://169.254.169.254/latest/meta-data/").is_err());
        assert!(validate_outbound_url("http://169.254.1.2/internal").is_err());
        assert!(validate_outbound_url("http://[fe80::1]/internal").is_err());
        assert!(validate_outbound_url("http://metadata.google.internal/computeMetadata/v1/").is_err());
        assert!(validate_outbound_url("http://metadata.google.internal./computeMetadata/v1/").is_err());
        assert!(validate_outbound_url("http://100.100.100.200/latest/meta-data/").is_err());
        assert!(validate_outbound_url("http://[::ffff:169.254.169.254]/latest/meta-data/").is_err());
        assert!(validate_outbound_url("http://[::ffff:169.254.0.1]/internal").is_err());
        assert!(validate_outbound_url("http://[fd00:ec2::254]/latest/meta-data/").is_err());
        assert!(validate_outbound_url("file:///etc/passwd").is_err());
        assert!(validate_outbound_url("https://api.example.com/v1\nX-Injected: 1").is_err());
    }

    #[tokio::test]
    async fn response_body_cap_rejects_oversized_payloads() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind");
        let addr = listener.local_addr().expect("addr");
        let server = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.expect("accept");
            let mut req_buf = [0u8; 1024];
            let _ = sock.read(&mut req_buf).await;
            let body = vec![b'x'; 2048];
            let header = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            sock.write_all(header.as_bytes()).await.expect("hdr");
            sock.write_all(&body).await.expect("body");
            let _ = sock.shutdown().await;
        });

        let client = Client::builder().no_proxy().build().expect("client");
        let resp = client
            .get(format!("http://{addr}/big"))
            .send()
            .await
            .expect("send");
        let err = read_response_bytes_capped(resp, 1024)
            .await
            .expect_err("must reject oversized response");
        assert!(err.contains("超过上限"), "unexpected error: {err}");
        server.await.expect("server join");
    }

    #[tokio::test]
    async fn stream_registry_register_abort_and_cleanup_lifecycle() {
        let reg = StreamRegistry::new();
        let id = reg.next_id();
        let rx = reg.register(&id).expect("register");
        assert_eq!(reg.active_count(), 1);

        // Aborting triggers oneshot receiver and clears entry.
        assert!(reg.abort(&id));
        assert_eq!(reg.active_count(), 0);
        assert!(rx.await.is_ok());

        // Second abort is an idempotent no-op returning false.
        assert!(!reg.abort(&id));

        // Normal completion removal clears entry cleanly.
        let id2 = reg.next_id();
        let _rx2 = reg.register(&id2).expect("register 2");
        assert_eq!(reg.active_count(), 1);
        reg.remove(&id2);
        assert_eq!(reg.active_count(), 0);
    }

    #[tokio::test]
    async fn reqwest_error_formatting_strips_url_query_secrets() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind loopback");
        let addr = listener.local_addr().expect("local addr");
        drop(listener);
        let client = Client::builder()
            .timeout(Duration::from_millis(500))
            .build()
            .expect("client");
        let secret = "AIzaSyRustProxySecretKey_123456";
        let url = format!("http://{addr}/v1beta/models:streamGenerateContent?alt=sse&key={secret}");
        let err = client.get(&url).send().await.expect_err("connection refused");
        let raw = err.to_string();
        assert!(raw.contains(secret), "reqwest raw error should include URL: {raw}");
        let safe = format_reqwest_error("流式连接失败", err);
        assert!(safe.starts_with("流式连接失败: "));
        assert!(!safe.contains(secret));
        assert!(!safe.contains("alt=sse"));
    }

    #[test]
    fn utf8_streaming_decoder_preserves_multibyte_cjk_boundaries() {
        let sample = "乾卦刚健中正，利见大人。";
        let raw = sample.as_bytes();
        let mut pending = Vec::new();
        let mut out = String::new();
        // Feed 2 bytes at a time, cutting right through 3-byte UTF-8 CJK characters.
        for slice in raw.chunks(2) {
            out.push_str(&decode_utf8_streaming(&mut pending, slice));
        }
        assert!(pending.is_empty());
        assert_eq!(out, sample);
    }

    #[test]
    fn utf8_streaming_decoder_handles_64k_invalid_bytes_without_stack_overflow() {
        let invalid = vec![0xFFu8; 65_536];
        let mut pending = Vec::new();
        let out = decode_utf8_streaming(&mut pending, &invalid);
        assert!(pending.is_empty());
        assert_eq!(out.chars().count(), 65_536);
        assert!(out.chars().all(|ch| ch == '\u{FFFD}'));
    }
}
