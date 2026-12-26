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
    openExternalUrl: (url) => invoke('open_external_url', { url }),
    resetWindowState: async () => {
      const currentWindow = window.__TAURI__.window.getCurrentWindow();
      await currentWindow.setSize(
        new window.__TAURI__.window.LogicalSize(480, 820),
      );
      await currentWindow.center();
    },
  };
})();
