'use strict';

/*
 * bridge.js（画面側とRust側の橋渡し）
 *
 * 画面側（renderer.js）はwindow.kickViewerの関数だけを使うので、
 * ここでTauriのinvoke（Rust側コマンド呼び出し）へつなぐ。
 */

(function () {
  const invoke = window.__TAURI__.core.invoke;

  window.kickViewer = {
    resolveChannel: (slug) => invoke('resolve_channel', { slug }),
    fetchRecentMessages: (channelId) =>
      invoke('fetch_recent_messages', { channelId }),
    fetchRealtimeConnection: (channelId) =>
      invoke('fetch_realtime_connection', { channelId }),
    setAlwaysOnTop: (shouldStayOnTop) =>
      invoke('set_always_on_top', { shouldStayOnTop }),
    openKickChannel: (slug) => invoke('open_kick_channel', { slug }),
    resetWindowState: () => invoke('reset_window_state'),
  };
})();
