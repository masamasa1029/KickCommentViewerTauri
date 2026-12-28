//! Kick Comment Viewer（Tauri版）のRust側。
//!
//! 用語ガイド:
//!   コマンド : 画面側（HTML/CSS/JavaScript）からinvokeで呼べるRustの関数。
//!   slug     : KickのチャンネルURL末尾の識別名（例: oechan）。
//!   chatroom : Kickのチャットルーム。コメントのWebSocket購読に使う番号を持つ。
//!
//! KickへのHTTP問い合わせは、ブラウザのCORS制限を受けない
//! Rust側で行い、結果だけを画面側へ渡す。
//! コメント本体のWebSocketは画面側がKick（Pusher）へ直接つなぐ。
//! 自前のサーバーは一切使わない。

use serde::Serialize;
use serde_json::{json, Value};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::WebviewWindow;
use tauri_plugin_opener::OpenerExt;

const APP_USER_AGENT: &str = "KickCommentViewerTauri/0.1.16";
/// Kickが接続先を教えてくれる窓口が使えないときの予備の接続先。
/// 2026-10にKickが切り替えたPusherアプリ（クラスタus2）。
const FALLBACK_PUSHER_APP_KEY: &str = "34bf7a0ff419a2a775b9";
const FALLBACK_PUSHER_CLUSTER: &str = "us2";

/// 画面側へ渡すチャンネル情報。配信再生用URLなどは含めない。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ChannelInfo {
    channel_id: Value,
    chatroom_id: Value,
    slug: Value,
    username: Value,
    profile_pic_url: Value,
    followers_count: i64,
    livestream: Option<LivestreamInfo>,
}

/// 配信中の情報。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LivestreamInfo {
    viewer_count: i64,
    started_at: Option<String>,
}

/// コメント1件分。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ChatMessage {
    id: Value,
    content: String,
    created_at: Value,
    sender: MessageSender,
}

/// コメントの投稿者。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct MessageSender {
    username: String,
    slug: String,
    color: Value,
    badge_types: Vec<Value>,
}

/// コメントのWebSocket接続先。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RealtimeConnection {
    app_key: String,
    cluster: String,
}

/// Kick問い合わせ用のHTTPクライアントを作る。
///
/// User-Agentはアプリ名を名乗ること。ブラウザ風のUser-Agentにすると
/// Kick側に403で弾かれる（実測済み）。
fn build_http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(APP_USER_AGENT)
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|error| format!("HTTPクライアントを作れなかった: {error}"))
}

/// KickのJSON窓口へGETで問い合わせる共通処理。
async fn fetch_kick_json(url: &str) -> Result<Value, String> {
    let response = build_http_client()?
        .get(url)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|error| format!("Kickへの問い合わせが失敗した: {error}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "Kickへの問い合わせが失敗した（HTTP {}）",
            response.status().as_u16()
        ));
    }
    response
        .json::<Value>()
        .await
        .map_err(|error| format!("Kickの応答を読めなかった: {error}"))
}

/// JSONの値を数値として読む。文字列で返る項目にも対応する。
fn value_as_i64(value: &Value) -> i64 {
    if let Some(number) = value.as_i64() {
        return number;
    }
    value
        .as_str()
        .and_then(|text| text.parse::<i64>().ok())
        .unwrap_or(0)
}

/// 配信開始時刻を、タイムゾーン付きのISO形式へそろえる。
///
/// Kickは「2026-12-26 13:06:59」のようなUTC時刻を
/// タイムゾーン表記なしで返すため、そのまま解釈すると
/// 日本時間のPCでは9時間ずれてしまう。
fn normalize_started_at(started_at: Option<&str>) -> Option<String> {
    let started_at = started_at?;
    let bytes = started_at.as_bytes();
    // 「YYYY-MM-DD HH:mm:ss」形式（19文字）だけを変換する。
    if bytes.len() == 19 && bytes[10] == b' ' {
        return Some(format!("{}T{}Z", &started_at[..10], &started_at[11..]));
    }
    Some(started_at.to_string())
}

/// slugからチャンネル情報を引く。
#[tauri::command]
async fn resolve_channel(slug: String) -> Result<ChannelInfo, String> {
    let channel = fetch_kick_json(&format!(
        "https://kick.com/api/v2/channels/{}",
        urlencoding(&slug)
    ))
    .await?;

    let livestream = if channel["livestream"].is_object() {
        let raw = &channel["livestream"];
        let started_at_raw = raw["created_at"]
            .as_str()
            .or_else(|| raw["start_time"].as_str())
            .or_else(|| raw["started_at"].as_str());
        Some(LivestreamInfo {
            viewer_count: value_as_i64(&raw["viewer_count"]),
            started_at: normalize_started_at(started_at_raw),
        })
    } else {
        None
    };

    let username = if channel["user"]["username"].is_string() {
        channel["user"]["username"].clone()
    } else {
        channel["slug"].clone()
    };

    Ok(ChannelInfo {
        channel_id: channel["id"].clone(),
        chatroom_id: channel["chatroom"]["id"].clone(),
        slug: channel["slug"].clone(),
        username,
        profile_pic_url: channel["user"]["profile_pic"].clone(),
        followers_count: value_as_i64(&channel["followers_count"]),
        livestream,
    })
}

/// URLのパスに入れる文字列を最低限エンコードする。
/// slugは英数字・ハイフン・アンダースコアが基本なので、
/// それ以外だけを%XX形式へ変換する。
fn urlencoding(text: &str) -> String {
    let mut encoded = String::new();
    for byte in text.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                encoded.push(byte as char);
            }
            _ => encoded.push_str(&format!("%{byte:02X}")),
        }
    }
    encoded
}

/// 直近のコメント（過去分）を取得する。新しい順で返るので、
/// 画面側で古い順に並べ替えて表示する。
#[tauri::command]
async fn fetch_recent_messages(channel_id: i64) -> Result<Vec<ChatMessage>, String> {
    let result = fetch_kick_json(&format!(
        "https://kick.com/api/v2/channels/{channel_id}/messages"
    ))
    .await?;
    let empty_messages: Vec<Value> = Vec::new();
    let messages = result["data"]["messages"]
        .as_array()
        .unwrap_or(&empty_messages);

    Ok(messages
        .iter()
        .map(|message| {
            let sender = &message["sender"];
            let badge_types = sender["identity"]["badges"]
                .as_array()
                .map(|badges| {
                    badges
                        .iter()
                        .map(|badge| badge["type"].clone())
                        .collect::<Vec<Value>>()
                })
                .unwrap_or_default();
            ChatMessage {
                id: message["id"].clone(),
                content: message["content"].as_str().unwrap_or("").to_string(),
                created_at: message["created_at"].clone(),
                sender: MessageSender {
                    username: sender["username"].as_str().unwrap_or("").to_string(),
                    slug: sender["slug"].as_str().unwrap_or("").to_string(),
                    color: sender["identity"]["color"].clone(),
                    badge_types,
                },
            }
        })
        .collect())
}

/// コメントのWebSocket接続先（Pusherのアプリキーとクラスタ）を
/// Kickに問い合わせる。Kick側で接続先が変わっても追随できる。
/// 問い合わせに失敗したら予備の接続先を返す。
#[tauri::command]
async fn fetch_realtime_connection(channel_id: i64) -> RealtimeConnection {
    let fallback = RealtimeConnection {
        app_key: FALLBACK_PUSHER_APP_KEY.to_string(),
        cluster: FALLBACK_PUSHER_CLUSTER.to_string(),
    };

    let client_id = format!(
        "kick-comment-viewer-{}",
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_millis())
            .unwrap_or(0)
    );
    let request_body = json!({
        "client": { "id": client_id, "type": "web" },
        "capabilities": {
            "accepted_providers": [{ "provider": "pusher" }]
        }
    });

    let Ok(client) = build_http_client() else {
        return fallback;
    };
    let response = client
        .post(format!(
            "https://web.kick.com/api/v1/realtime/channels/{channel_id}/chat/connection"
        ))
        .header("Accept", "application/json")
        .json(&request_body)
        .send()
        .await;
    let Ok(response) = response else {
        return fallback;
    };
    if !response.status().is_success() {
        return fallback;
    }
    let Ok(result) = response.json::<Value>().await else {
        return fallback;
    };

    if let Some(connections) = result["data"]["connections"].as_array() {
        for connection in connections {
            if connection["provider"].as_str() == Some("pusher") {
                if let Some(app_key) = connection["credentials"]["app_key"].as_str() {
                    return RealtimeConnection {
                        app_key: app_key.to_string(),
                        cluster: connection["credentials"]["cluster"]
                            .as_str()
                            .unwrap_or(FALLBACK_PUSHER_CLUSTER)
                            .to_string(),
                    };
                }
            }
        }
    }
    fallback
}

/// ウィンドウを最前面に固定するかどうかを切り替える。
#[tauri::command]
fn set_always_on_top(window: WebviewWindow, should_stay_on_top: bool) {
    let _ = window.set_always_on_top(should_stay_on_top);
}

/// ウィンドウの大きさと位置を初期状態（480x820、画面中央）へ戻す。
/// 閉じたときの大きさはwindow-stateプラグインが保存しているため、
/// ここで戻した状態が次回起動時にも使われる。
#[tauri::command]
fn reset_window_state(window: WebviewWindow) -> Result<(), String> {
    window
        .set_size(tauri::LogicalSize::new(480.0, 820.0))
        .map_err(|error| format!("ウィンドウの大きさを戻せなかった: {error}"))?;
    window
        .center()
        .map_err(|error| format!("ウィンドウを中央へ戻せなかった: {error}"))?;
    Ok(())
}

/// チャンネルページを既定ブラウザで開く。
#[tauri::command]
fn open_kick_channel(app: tauri::AppHandle, slug: String) {
    let is_valid_slug = !slug.is_empty()
        && slug
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || character == '_' || character == '-');
    if is_valid_slug {
        let _ = app
            .opener()
            .open_url(format!("https://kick.com/{slug}"), None::<&str>);
    }
}

/// コメント中のURLを既定のブラウザで開く。
/// http / https 以外のスキームは開かない。
#[tauri::command]
fn open_external_url(app: tauri::AppHandle, url: String) {
    let is_web_url = (url.starts_with("https://") || url.starts_with("http://"))
        && !url.chars().any(|character| character.is_control() || character == ' ');
    if is_web_url {
        let _ = app.opener().open_url(url, None::<&str>);
    }
}

/// アプリを起動する。
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .invoke_handler(tauri::generate_handler![
            resolve_channel,
            fetch_recent_messages,
            fetch_realtime_connection,
            set_always_on_top,
            reset_window_state,
            open_kick_channel,
            open_external_url
        ])
        .run(tauri::generate_context!())
        .expect("アプリの起動に失敗した");
}
