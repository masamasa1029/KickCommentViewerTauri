'use strict';

/*
 * bridge.js（画面側とRust側の橋渡し）
 *
 * Electron版のpreload.jsに相当する。
 * 画面側（renderer.js）はwindow.kickViewerの5つの関数だけを使うので、
 * ここでTauriのinvoke（Rust側コマンド呼び出し）へつなぐ。
 * 画面側のコードはElectron版から変更なしで流用できる。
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
  };
})();
