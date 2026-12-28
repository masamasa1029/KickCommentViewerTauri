'use strict';

/*
 * bridge.js（画面側と外の世界の橋渡し）
 *
 * 画面側（renderer.js）はwindow.kickViewerの関数だけを使う。
 * exe版（Tauri）ではRust側コマンドへつなぎ、
 * Web版（GitHub Pages）ではブラウザからKickへ直接問い合わせる。
 * どちらでも同じ形の結果を返すため、画面側は実行環境を意識しない。
 *
 * 用語ガイド:
 *   CORS : ブラウザが、別のサイトの応答をJavaScriptから読めるか
 *          決める仕組み。Kickのチャンネル情報と過去コメントの窓口は
 *          許可ヘッダーを返すため、Web版から直接読める。
 */

(function () {
  const { normalizeChannelInfo, normalizeRecentMessages } =
    window.KickViewerLogic;
  const tauriInvoke =
    window.__TAURI__ && window.__TAURI__.core
      ? window.__TAURI__.core.invoke
      : null;

  if (tauriInvoke) {
    // exe版（Tauri）: Kickへの問い合わせはRust側で行う。
    window.kickViewer = {
      isWebVersion: false,
      resolveChannel: (slug) => tauriInvoke('resolve_channel', { slug }),
      fetchRecentMessages: (channelId) =>
        tauriInvoke('fetch_recent_messages', { channelId }),
      fetchRealtimeConnection: (channelId) =>
        tauriInvoke('fetch_realtime_connection', { channelId }),
      setAlwaysOnTop: (shouldStayOnTop) =>
        tauriInvoke('set_always_on_top', { shouldStayOnTop }),
      // 枠ありのウィンドウはWindowsで影を消せないため、影を消すには
      // 枠ごと消す（decorationsを切る）必要がある。
      setWindowFrame: async (shouldShowFrame) => {
        const currentWindow = window.__TAURI__.window.getCurrentWindow();
        await currentWindow.setDecorations(shouldShowFrame);
        await currentWindow.setShadow(shouldShowFrame);
      },
      startWindowDrag: () =>
        window.__TAURI__.window.getCurrentWindow().startDragging(),
      closeWindow: () =>
        window.__TAURI__.window.getCurrentWindow().close(),
      openKickChannel: (slug) => tauriInvoke('open_kick_channel', { slug }),
      openExternalUrl: (url) => tauriInvoke('open_external_url', { url }),
      resetWindowState: async () => {
        const currentWindow = window.__TAURI__.window.getCurrentWindow();
        await currentWindow.setSize(
          new window.__TAURI__.window.LogicalSize(480, 820),
        );
        await currentWindow.center();
      },
    };
    return;
  }

  // Web版（GitHub Pages）: ブラウザからKickへ直接問い合わせる。
  // Pusherの接続先を教えてくれる窓口はCORS許可が無く読めないため、
  // 予備の接続先をそのまま使う（Rust側の予備と同じ値に合わせること。
  // 2026-10にKickが切り替えたPusherアプリ、クラスタus2）。
  const fallbackRealtimeConnection = {
    appKey: '34bf7a0ff419a2a775b9',
    cluster: 'us2',
  };

  /**
   * KickのJSON窓口へGETで問い合わせる共通処理。
   *
   * @param {string} url 問い合わせ先
   * @returns {Promise<object>} Kickの応答
   */
  async function fetchKickJson(url) {
    let response;
    try {
      response = await fetch(url, {
        headers: { Accept: 'application/json' },
        credentials: 'omit',
      });
    } catch (error) {
      throw new Error(`Kickへの問い合わせが失敗した: ${error.message}`);
    }
    if (!response.ok) {
      throw new Error(
        `Kickへの問い合わせが失敗した（HTTP ${response.status}）`,
      );
    }
    return response.json();
  }

  window.kickViewer = {
    isWebVersion: true,
    resolveChannel: async (slug) =>
      normalizeChannelInfo(
        await fetchKickJson(
          `https://kick.com/api/v2/channels/${encodeURIComponent(slug)}`,
        ),
      ),
    fetchRecentMessages: async (channelId) =>
      normalizeRecentMessages(
        await fetchKickJson(
          `https://kick.com/api/v2/channels/${encodeURIComponent(channelId)}/messages`,
        ),
      ),
    fetchRealtimeConnection: async () => ({ ...fallbackRealtimeConnection }),
    // ブラウザではウィンドウを最前面に固定できない。
    setAlwaysOnTop: () => {},
    // ブラウザではウィンドウの枠も消せない。
    setWindowFrame: async () => {},
    startWindowDrag: () => {},
    closeWindow: () => {},
    openKickChannel: (slug) => {
      window.open(
        `https://kick.com/${encodeURIComponent(slug)}`,
        '_blank',
        'noopener,noreferrer',
      );
    },
    openExternalUrl: (url) => {
      if (url.startsWith('https://') || url.startsWith('http://')) {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
    },
    // ブラウザではウィンドウの大きさと位置を戻せない。
    resetWindowState: async () => {},
  };
})();
