'use strict';

/*
 * renderer.js（画面側の処理）
 *
 * 用語ガイド:
 *   Pusher     : Kickがコメント配信に使っているWebSocketの仕組み。
 *                購読（subscribe）したチャットルームの新着が届く。
 *   読み上げ   : ブラウザ標準の音声合成（speechSynthesis）で
 *                コメントを声に出す機能。
 *
 * 画面は「チャンネル入力画面」と「コメント表示画面」の2枚を切り替える。
 * 設定と最近見たチャンネルは localStorage に保存する。
 */

const {
  parseChannelSlug,
  hexColorToRgba,
  splitEmoteTokens,
  splitTextWithUrls,
  buildSpeechText,
  createSpamFilter,
  formatElapsedTime,
  buildModerationMessage,
  extractDeletedMessageId,
  isBotSender,
  isHiddenNameSender,
  calculateSmoothScrollTop,
} = window.KickViewerLogic;

const MAX_COMMENT_ROWS = 500;
const SETTINGS_STORAGE_KEY = 'kick-comment-viewer-settings';
const RECENT_CHANNELS_STORAGE_KEY = 'kick-comment-viewer-recent-channels';

const defaultSettings = {
  hideSenderName: true,
  hideEmote: false,
  spamFilterEnabled: false,
  alwaysOnTop: false,
  hideWindowFrame: false, // ウィンドウの枠と影を消す（exe版のみ）
  textColor: null, // nullなら初期色（白）
  backgroundColor: null, // nullなら初期色（黒）
  linkColor: null, // nullなら初期色（グレー）
  backgroundOpacity: 100, // 背景の不透明度（0〜100。exe版のウィンドウ透過用）
  textOpacity: 100, // 文字の不透明度（0〜100）
  fontWeight: 'normal',
  fontSize: 18,
  commentGap: 12, // コメント同士の間隔（px）
  showModerationMessages: false, // BAN・タイムアウト・解除の通知行
  hideBotComments: true, // Botのコメントを出さない
  extraBotNames: '', // 追加でBot扱いする名前（カンマ区切り）
  showViewerCount: false, // ヘッダーの視聴者数
  showFollowerCount: false, // ヘッダーのフォロワー数
  smoothScroll: false, // 新着への自動スクロールを滑らかにする
  deletedCommentMode: 'strikethrough', // 削除されたコメント: 'hide'/'show'/'strikethrough'
  speechEnabled: false,
  speechMode: 'latest', // 'latest'（新着優先）か 'all'（全て）
  speechReadName: false,
  speechShortenLongText: false,
  speechVolume: 100, // 0〜100
  speechPitch: 100, // 50〜200（100が標準）
};

let settings = loadSettings();
let currentChannel = null;
let chatSocket = null;
let reconnectTimerId = null;
let reconnectDelayMilliseconds = 1000;
let socketPingTimerId = null;
let elapsedTimerId = null;
let channelRefreshTimerId = null;
let shouldStickToBottom = true;
let smoothScrollAnimationFrameId = null;
let smoothScrollLastTimestamp = null;
const spamFilter = createSpamFilter();
const displayedMessageIds = new Set();
let speechQueueCount = 0;

const homeScreenElement = document.getElementById('home-screen');
// ホーム画面では透明度を反映しない（入力画面が見えなくなるため）。
let isHomeScreen = true;
const commentScreenElement = document.getElementById('comment-screen');
const channelFormElement = document.getElementById('channel-form');
const channelInputElement = document.getElementById('channel-input');
const connectButtonElement = document.getElementById('connect-button');
const homeErrorElement = document.getElementById('home-error');
const recentChannelsElement = document.getElementById('recent-channels');
const recentChannelListElement = document.getElementById('recent-channel-list');
const commentListElement = document.getElementById('comment-list');
const scrollToLatestButtonElement = document.getElementById(
  'scroll-to-latest-button',
);

/**
 * 保存済み設定を読み込む。無ければ既定値。
 *
 * @returns {object} 設定
 */
function loadSettings() {
  try {
    const savedSettings = JSON.parse(
      localStorage.getItem(SETTINGS_STORAGE_KEY),
    );
    if (savedSettings && typeof savedSettings === 'object') {
      return { ...defaultSettings, ...savedSettings };
    }
  } catch {
    // 読めなければ既定値でよい。
  }
  return { ...defaultSettings };
}

/**
 * 設定を保存する。
 */
function saveSettings() {
  localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
}

/**
 * 設定を画面へ反映する（CSS変数とbodyのクラス）。
 */
function applySettingsToScreen() {
  const rootStyle = document.documentElement.style;
  // ホーム画面では背景・文字とも不透明にする。
  const effectiveTextOpacity = isHomeScreen ? 100 : settings.textOpacity;
  const effectiveBackgroundOpacity = isHomeScreen
    ? 100
    : settings.backgroundOpacity;
  rootStyle.setProperty(
    '--comment-text-color',
    hexColorToRgba(settings.textColor || '#ffffff', effectiveTextOpacity),
  );
  rootStyle.setProperty(
    '--comment-background-color',
    hexColorToRgba(
      settings.backgroundColor || '#000000',
      effectiveBackgroundOpacity,
    ),
  );
  rootStyle.setProperty(
    '--comment-text-opacity',
    String(Math.min(100, Math.max(0, effectiveTextOpacity)) / 100),
  );
  rootStyle.setProperty(
    '--comment-link-color',
    settings.linkColor || '#aaaaaa',
  );
  rootStyle.setProperty('--comment-font-size', `${settings.fontSize}px`);
  rootStyle.setProperty('--comment-font-weight', settings.fontWeight);
  rootStyle.setProperty('--comment-gap', `${settings.commentGap}px`);
  document.getElementById('viewer-count').hidden = !settings.showViewerCount;
  document.getElementById('follower-count').hidden =
    !settings.showFollowerCount;
  document.body.classList.toggle('hide-sender-name', settings.hideSenderName);
  document.body.classList.toggle('hide-emote', settings.hideEmote);
  document.body.classList.toggle(
    'deleted-comment-strikethrough',
    settings.deletedCommentMode === 'strikethrough',
  );
  if (settings.deletedCommentMode === 'hide') {
    // 表示・取り消し線で残していた削除済みコメントも、非表示へ切り替えたら消す。
    for (const deletedElement of commentListElement.querySelectorAll(
      '.comment.is-deleted',
    )) {
      deletedElement.remove();
    }
  }

  const speechToggleButton = document.getElementById('speech-toggle-button');
  speechToggleButton.classList.toggle('is-active', settings.speechEnabled);
  speechToggleButton.setAttribute(
    'aria-pressed',
    String(settings.speechEnabled),
  );
  if (!settings.smoothScroll && smoothScrollAnimationFrameId !== null) {
    // 滑らかスクロールを切ったら、途中の動きを止めて最下部へ合わせる。
    cancelSmoothScroll();
    if (shouldStickToBottom) {
      commentListElement.scrollTop = commentListElement.scrollHeight;
    }
  }
  window.kickViewer.setAlwaysOnTop(settings.alwaysOnTop);
  document.body.classList.toggle('is-frameless', settings.hideWindowFrame);
  window.kickViewer.setWindowFrame(!settings.hideWindowFrame);
}

/**
 * 設定パネルの各部品へ、現在の設定値を入れる。
 */
function fillSettingsPanel() {
  document.getElementById('setting-hide-name').checked =
    settings.hideSenderName;
  document.getElementById('setting-hide-emote').checked = settings.hideEmote;
  document.getElementById('setting-spam-filter').checked =
    settings.spamFilterEnabled;
  document.getElementById('setting-always-on-top').checked =
    settings.alwaysOnTop;
  document.getElementById('setting-hide-window-frame').checked =
    settings.hideWindowFrame;
  document.getElementById('setting-show-moderation').checked =
    settings.showModerationMessages;
  document.getElementById('setting-hide-bot').checked =
    settings.hideBotComments;
  document.getElementById('setting-extra-bot-names').value =
    settings.extraBotNames;
  document.getElementById('setting-show-viewer-count').checked =
    settings.showViewerCount;
  document.getElementById('setting-show-follower-count').checked =
    settings.showFollowerCount;
  document.getElementById('setting-smooth-scroll').checked =
    settings.smoothScroll;
  document.getElementById('setting-deleted-comment-mode').value =
    settings.deletedCommentMode;
  document.getElementById('setting-text-color').value =
    settings.textColor || '#ffffff';
  document.getElementById('setting-background-color').value =
    settings.backgroundColor || '#000000';
  document.getElementById('setting-link-color').value =
    settings.linkColor || '#aaaaaa';
  document.getElementById('setting-font-weight').value = settings.fontWeight;
  document.getElementById('setting-font-size').value = settings.fontSize;
  document.getElementById('setting-font-size-value').textContent =
    `${settings.fontSize}px`;
  document.getElementById('setting-comment-gap').value = settings.commentGap;
  document.getElementById('setting-comment-gap-value').textContent =
    `${settings.commentGap}px`;
  document.getElementById('setting-background-opacity').value =
    settings.backgroundOpacity;
  document.getElementById('setting-background-opacity-value').textContent =
    `${settings.backgroundOpacity}%`;
  document.getElementById('setting-text-opacity').value =
    settings.textOpacity;
  document.getElementById('setting-text-opacity-value').textContent =
    `${settings.textOpacity}%`;
  document.getElementById('setting-speech-mode-latest').checked =
    settings.speechMode === 'latest';
  document.getElementById('setting-speech-mode-all').checked =
    settings.speechMode === 'all';
  document.getElementById('setting-speech-read-name').checked =
    settings.speechReadName;
  document.getElementById('setting-speech-shorten').checked =
    settings.speechShortenLongText;
  document.getElementById('setting-speech-volume').value =
    settings.speechVolume;
  document.getElementById('setting-speech-pitch').value = settings.speechPitch;
}

/**
 * 設定パネルの変更を受け付ける配線をする。
 * 変更は即時反映して保存する（保存ボタンは無い）。
 */
function wireSettingsPanel() {
  const bindCheckbox = (elementId, settingKey) => {
    document.getElementById(elementId).addEventListener('change', (event) => {
      settings[settingKey] = event.target.checked;
      saveSettings();
      applySettingsToScreen();
    });
  };
  bindCheckbox('setting-hide-name', 'hideSenderName');
  bindCheckbox('setting-hide-emote', 'hideEmote');
  bindCheckbox('setting-spam-filter', 'spamFilterEnabled');
  bindCheckbox('setting-always-on-top', 'alwaysOnTop');
  bindCheckbox('setting-hide-window-frame', 'hideWindowFrame');
  bindCheckbox('setting-show-moderation', 'showModerationMessages');
  bindCheckbox('setting-hide-bot', 'hideBotComments');
  bindCheckbox('setting-show-viewer-count', 'showViewerCount');
  bindCheckbox('setting-show-follower-count', 'showFollowerCount');
  bindCheckbox('setting-smooth-scroll', 'smoothScroll');
  document
    .getElementById('setting-deleted-comment-mode')
    .addEventListener('change', (event) => {
      settings.deletedCommentMode = event.target.value;
      saveSettings();
      applySettingsToScreen();
    });
  document
    .getElementById('setting-extra-bot-names')
    .addEventListener('input', (event) => {
      settings.extraBotNames = event.target.value;
      saveSettings();
    });
  bindCheckbox('setting-speech-read-name', 'speechReadName');
  bindCheckbox('setting-speech-shorten', 'speechShortenLongText');

  const bindColor = (elementId, resetButtonId, settingKey) => {
    document.getElementById(elementId).addEventListener('input', (event) => {
      settings[settingKey] = event.target.value;
      saveSettings();
      applySettingsToScreen();
    });
    document.getElementById(resetButtonId).addEventListener('click', () => {
      settings[settingKey] = null;
      saveSettings();
      fillSettingsPanel();
      applySettingsToScreen();
    });
  };
  bindColor('setting-text-color', 'setting-text-color-reset', 'textColor');
  bindColor(
    'setting-background-color',
    'setting-background-color-reset',
    'backgroundColor',
  );
  bindColor('setting-link-color', 'setting-link-color-reset', 'linkColor');

  document
    .getElementById('setting-font-weight')
    .addEventListener('change', (event) => {
      settings.fontWeight = event.target.value;
      saveSettings();
      applySettingsToScreen();
    });

  document
    .getElementById('setting-font-size')
    .addEventListener('input', (event) => {
      settings.fontSize = Number(event.target.value);
      document.getElementById('setting-font-size-value').textContent =
        `${settings.fontSize}px`;
      saveSettings();
      applySettingsToScreen();
    });

  document
    .getElementById('setting-comment-gap')
    .addEventListener('input', (event) => {
      settings.commentGap = Number(event.target.value);
      document.getElementById('setting-comment-gap-value').textContent =
        `${settings.commentGap}px`;
      saveSettings();
      applySettingsToScreen();
    });

  const bindOpacitySlider = (elementId, valueElementId, settingKey) => {
    document.getElementById(elementId).addEventListener('input', (event) => {
      settings[settingKey] = Number(event.target.value);
      document.getElementById(valueElementId).textContent =
        `${settings[settingKey]}%`;
      saveSettings();
      applySettingsToScreen();
    });
  };
  bindOpacitySlider(
    'setting-background-opacity',
    'setting-background-opacity-value',
    'backgroundOpacity',
  );
  bindOpacitySlider(
    'setting-text-opacity',
    'setting-text-opacity-value',
    'textOpacity',
  );

  for (const radioElement of document.querySelectorAll(
    'input[name="speech-mode"]',
  )) {
    radioElement.addEventListener('change', (event) => {
      settings.speechMode = event.target.value;
      saveSettings();
    });
  }

  document
    .getElementById('setting-reset')
    .addEventListener('click', () => {
      settings = { ...defaultSettings };
      saveSettings();
      fillSettingsPanel();
      applySettingsToScreen();
      // ウィンドウの大きさと位置も初期状態へ戻す。
      if (window.kickViewer.resetWindowState) {
        window.kickViewer.resetWindowState();
      }
    });

  document
    .getElementById('setting-speech-volume')
    .addEventListener('input', (event) => {
      settings.speechVolume = Number(event.target.value);
      saveSettings();
    });
  document
    .getElementById('setting-speech-pitch')
    .addEventListener('input', (event) => {
      settings.speechPitch = Number(event.target.value);
      saveSettings();
    });
}

/**
 * 最近見たチャンネルの一覧を読み込む。
 *
 * @returns {string[]} slugの並び（新しい順）
 */
function loadRecentChannels() {
  try {
    const recentChannels = JSON.parse(
      localStorage.getItem(RECENT_CHANNELS_STORAGE_KEY),
    );
    if (Array.isArray(recentChannels)) {
      return recentChannels.filter(
        (slug) => typeof slug === 'string' && slug !== '',
      );
    }
  } catch {
    // 読めなければ空でよい。
  }
  return [];
}

/**
 * 見たチャンネルを最近見た一覧の先頭へ入れる（最大8件）。
 *
 * @param {string} slug チャンネルslug
 */
function rememberRecentChannel(slug) {
  const recentChannels = loadRecentChannels().filter(
    (recentSlug) => recentSlug !== slug,
  );
  recentChannels.unshift(slug);
  localStorage.setItem(
    RECENT_CHANNELS_STORAGE_KEY,
    JSON.stringify(recentChannels.slice(0, 8)),
  );
}

/**
 * 入力画面の「最近見たチャンネル」ボタンを描く。
 */
function renderRecentChannels() {
  const recentChannels = loadRecentChannels();
  recentChannelListElement.textContent = '';
  recentChannelsElement.hidden = recentChannels.length === 0;
  for (const slug of recentChannels) {
    const channelButton = document.createElement('button');
    channelButton.type = 'button';
    channelButton.className = 'recent-channel-button';
    channelButton.textContent = slug;
    channelButton.addEventListener('click', () => {
      channelInputElement.value = slug;
      connectToChannel(slug);
    });
    recentChannelListElement.appendChild(channelButton);
  }
}

/**
 * 入力画面にエラーを出す。
 *
 * @param {string} message エラー文
 */
function showHomeError(message) {
  homeErrorElement.textContent = message;
  homeErrorElement.hidden = message === '';
}

/**
 * 接続状態の表示を更新する。
 *
 * @param {string} statusText 状態の文言（空なら消す）
 * @param {boolean} isError エラー表示にするか
 */
function setConnectionStatus(statusText, isError = false) {
  const statusElement = document.getElementById('connection-status');
  statusElement.textContent = statusText;
  statusElement.classList.toggle('is-error', isError);
}

/**
 * ヘッダー（チャンネル名・LIVE・視聴者数など）を描く。
 *
 * @param {object} channel チャンネル情報
 */
function renderChannelHeader(channel) {
  document.title = `${channel.slug}｜Kick Comment Viewer`;
  const channelIconElement = document.getElementById('channel-icon');
  if (channel.profilePicUrl) {
    channelIconElement.src = channel.profilePicUrl;
    channelIconElement.hidden = false;
  } else {
    channelIconElement.hidden = true;
  }
  document.getElementById('channel-name').textContent = channel.slug;
  document.getElementById('live-badge').hidden = !channel.livestream;
  document.getElementById('viewer-count').textContent = channel.livestream
    ? `👤 ${channel.livestream.viewerCount.toLocaleString('ja-JP')} 視聴者`
    : 'オフライン';
  document.getElementById('follower-count').textContent =
    `${channel.followersCount.toLocaleString('ja-JP')} フォロワー`;

  // 配信経過時間は1秒ごとに進める。
  if (elapsedTimerId !== null) {
    clearInterval(elapsedTimerId);
    elapsedTimerId = null;
  }
  const elapsedElement = document.getElementById('elapsed-time');
  const startedAtMilliseconds =
    channel.livestream && channel.livestream.startedAt
      ? Date.parse(channel.livestream.startedAt)
      : NaN;
  elapsedElement.hidden = !Number.isFinite(startedAtMilliseconds);
  if (Number.isFinite(startedAtMilliseconds)) {
    const updateElapsedTime = () => {
      elapsedElement.textContent = formatElapsedTime(
        (Date.now() - startedAtMilliseconds) / 1000,
      );
    };
    updateElapsedTime();
    elapsedTimerId = setInterval(updateElapsedTime, 1000);
  } else {
    elapsedElement.textContent = '';
  }
}

/**
 * コメント1件分の要素を作る。
 *
 * @param {{id: string, content: string, sender: {username: string, color: string|null}}} message
 * @returns {HTMLElement} コメント行の要素
 */
function createCommentElement(message) {
  const commentElement = document.createElement('div');
  commentElement.className = 'comment';
  if (message.id) {
    commentElement.dataset.messageId = message.id;
  }

  const senderElement = document.createElement('span');
  senderElement.className = 'comment-sender';
  senderElement.textContent = message.sender.username;
  if (message.sender.color) {
    senderElement.style.color = message.sender.color;
  }
  commentElement.appendChild(senderElement);

  const bodyElement = document.createElement('span');
  bodyElement.className = 'comment-body';
  for (const part of splitEmoteTokens(message.content)) {
    if (part.kind === 'text') {
      for (const textPart of splitTextWithUrls(part.text)) {
        if (textPart.kind === 'url') {
          const linkElement = document.createElement('a');
          linkElement.className = 'comment-link';
          linkElement.href = textPart.text;
          linkElement.textContent = textPart.text;
          linkElement.title = '既定のブラウザで開く';
          linkElement.addEventListener('click', (event) => {
            event.preventDefault();
            window.kickViewer.openExternalUrl(textPart.text);
          });
          bodyElement.appendChild(linkElement);
        } else {
          bodyElement.appendChild(document.createTextNode(textPart.text));
        }
      }
    } else {
      const emoteImageElement = document.createElement('img');
      emoteImageElement.className = 'emote';
      emoteImageElement.src =
        `https://files.kick.com/emotes/${part.emoteId}/fullsize`;
      emoteImageElement.alt = part.emoteName;
      emoteImageElement.title = part.emoteName;
      emoteImageElement.loading = 'lazy';
      bodyElement.appendChild(emoteImageElement);
    }
  }
  commentElement.appendChild(bodyElement);
  return commentElement;
}

/**
 * 進行中の滑らかスクロールを止める。
 */
function cancelSmoothScroll() {
  if (smoothScrollAnimationFrameId !== null) {
    cancelAnimationFrame(smoothScrollAnimationFrameId);
    smoothScrollAnimationFrameId = null;
  }
  smoothScrollLastTimestamp = null;
}

/**
 * 滑らかスクロールを1コマ進める。
 * 目標位置は毎コマ計算し直すため、途中で新着が増えても追いかけ続けられる。
 *
 * @param {number} timestamp requestAnimationFrameが渡す時刻（ミリ秒）
 */
function advanceSmoothScroll(timestamp) {
  const elapsedMilliseconds =
    smoothScrollLastTimestamp === null
      ? 16
      : timestamp - smoothScrollLastTimestamp;
  smoothScrollLastTimestamp = timestamp;

  const targetScrollTop =
    commentListElement.scrollHeight - commentListElement.clientHeight;
  const nextScrollTop = calculateSmoothScrollTop(
    commentListElement.scrollTop,
    targetScrollTop,
    elapsedMilliseconds,
  );
  commentListElement.scrollTop = nextScrollTop;

  if (Math.abs(targetScrollTop - nextScrollTop) <= 0.5) {
    cancelSmoothScroll();
    return;
  }
  smoothScrollAnimationFrameId = requestAnimationFrame(advanceSmoothScroll);
}

/**
 * コメント一覧を最下部へスクロールする。
 * 滑らかスクロールが有効なら少しずつ寄せ、無効なら一気に合わせる。
 *
 * @param {{instant: boolean}} options instantがtrueなら設定によらず一気に合わせる
 *   （接続直後の過去コメント表示など、途中経過を見せる必要がない場面用）
 */
function scrollCommentListToBottom(options = { instant: false }) {
  scrollToLatestButtonElement.hidden = true;
  if (!settings.smoothScroll || options.instant) {
    cancelSmoothScroll();
    commentListElement.scrollTop = commentListElement.scrollHeight;
    return;
  }

  const targetScrollTop =
    commentListElement.scrollHeight - commentListElement.clientHeight;
  const distanceFromBottom = targetScrollTop - commentListElement.scrollTop;
  if (distanceFromBottom <= 0.5) {
    cancelSmoothScroll();
    commentListElement.scrollTop = targetScrollTop;
    return;
  }
  if (distanceFromBottom > commentListElement.clientHeight) {
    // 1画面より遠いときは、途中を全部流さず1画面手前まで飛んでから寄せる。
    commentListElement.scrollTop =
      targetScrollTop - commentListElement.clientHeight;
  }
  if (smoothScrollAnimationFrameId === null) {
    smoothScrollLastTimestamp = null;
    smoothScrollAnimationFrameId = requestAnimationFrame(advanceSmoothScroll);
  }
}

/**
 * コメントを1件表示する。重複と連投規制に当たるものは出さない。
 *
 * @param {object} message コメント
 * @param {{isBackfill: boolean}} options 過去分の取り込みかどうか
 */
function appendComment(message, options = { isBackfill: false }) {
  if (message.id) {
    if (displayedMessageIds.has(message.id)) {
      return;
    }
    displayedMessageIds.add(message.id);
  }

  // 「非表示にする名前」はBot非表示設定とは独立に常時適用する。
  if (isHiddenNameSender(message.sender, settings.extraBotNames)) {
    return;
  }
  if (settings.hideBotComments && isBotSender(message.sender)) {
    return;
  }

  if (
    settings.spamFilterEnabled &&
    !options.isBackfill &&
    spamFilter.shouldSuppress(
      message.sender.slug || message.sender.username,
      message.content,
      Date.now(),
    )
  ) {
    return;
  }

  commentListElement.appendChild(createCommentElement(message));

  // 行数が増えすぎたら古い方から外す。
  while (commentListElement.childElementCount > MAX_COMMENT_ROWS) {
    commentListElement.firstElementChild.remove();
  }

  if (shouldStickToBottom) {
    // 過去コメントの取り込みでは、途中経過を見せず最下部へ合わせる。
    scrollCommentListToBottom({ instant: options.isBackfill });
  } else {
    scrollToLatestButtonElement.hidden = false;
  }

  if (!options.isBackfill) {
    speakComment(message);
  }
}

/**
 * システム行（接続状態のお知らせなど）を表示する。
 *
 * @param {string} text 文言
 */
function appendSystemRow(text) {
  const systemRowElement = document.createElement('div');
  systemRowElement.className = 'comment-system';
  systemRowElement.textContent = text;
  commentListElement.appendChild(systemRowElement);
  if (shouldStickToBottom) {
    scrollCommentListToBottom();
  }
}

/**
 * コメントを読み上げる。
 * 新着優先モードでは、読み上げ中でも新しいコメントへ乗り換える。
 * 全てモードでは順番に読み上げる（溜まりすぎたら古い待ちを捨てる）。
 *
 * @param {object} message コメント
 */
function speakComment(message) {
  if (!settings.speechEnabled) {
    return;
  }
  const speechText = buildSpeechText(message.content, {
    senderName: message.sender.username,
    readSenderName: settings.speechReadName,
    shortenLongText: settings.speechShortenLongText,
  });
  if (speechText === '') {
    return;
  }

  const utterance = new SpeechSynthesisUtterance(speechText);
  utterance.lang = 'ja-JP';
  utterance.volume = settings.speechVolume / 100;
  utterance.pitch = settings.speechPitch / 100;
  const japaneseVoice = speechSynthesis
    .getVoices()
    .find((voice) => voice.lang && voice.lang.startsWith('ja'));
  if (japaneseVoice) {
    utterance.voice = japaneseVoice;
  }

  if (settings.speechMode === 'latest') {
    speechSynthesis.cancel();
    speechQueueCount = 0;
  } else if (speechQueueCount >= 20) {
    // 全てモードでも、待ちが溜まりすぎたら新しい分は諦めて追いつく。
    return;
  }
  speechQueueCount += 1;
  const finishUtterance = () => {
    speechQueueCount = Math.max(0, speechQueueCount - 1);
  };
  utterance.onend = finishUtterance;
  utterance.onerror = finishUtterance;
  speechSynthesis.speak(utterance);
}

/**
 * Pusherから届いたイベントを処理する。
 *
 * @param {{event: string, data: string}} pusherMessage 受信したJSON
 */
function handlePusherMessage(pusherMessage) {
  const eventName = pusherMessage.event;
  let eventData = null;
  try {
    eventData =
      typeof pusherMessage.data === 'string'
        ? JSON.parse(pusherMessage.data)
        : pusherMessage.data;
  } catch {
    return;
  }

  if (eventName === 'pusher:ping') {
    if (chatSocket && chatSocket.readyState === WebSocket.OPEN) {
      chatSocket.send(JSON.stringify({ event: 'pusher:pong', data: {} }));
    }
    return;
  }

  if (eventName === 'App\\Events\\ChatMessageEvent' && eventData) {
    appendComment({
      id: eventData.id,
      content: eventData.content || '',
      sender: {
        username: eventData.sender ? eventData.sender.username : '',
        slug: eventData.sender ? eventData.sender.slug : '',
        color:
          eventData.sender && eventData.sender.identity
            ? eventData.sender.identity.color
            : null,
        badgeTypes:
          eventData.sender &&
          eventData.sender.identity &&
          Array.isArray(eventData.sender.identity.badges)
            ? eventData.sender.identity.badges.map((badge) => badge.type)
            : [],
      },
    });
    return;
  }

  if (eventName === 'App\\Events\\MessageDeletedEvent' && eventData) {
    const deletedMessageId = extractDeletedMessageId(eventData);
    if (deletedMessageId) {
      const deletedElement = commentListElement.querySelector(
        `[data-message-id="${CSS.escape(deletedMessageId)}"]`,
      );
      if (deletedElement) {
        if (settings.deletedCommentMode === 'hide') {
          deletedElement.remove();
        } else {
          // 表示・取り消し線のどちらでも印だけ付けておく。
          // 見た目はbodyのクラスで切り替わるため、設定変更にも追随できる。
          deletedElement.classList.add('is-deleted');
        }
      }
    }
    return;
  }

  if (
    (eventName === 'App\\Events\\UserBannedEvent' ||
      eventName === 'App\\Events\\UserUnbannedEvent') &&
    eventData
  ) {
    const moderationMessage = buildModerationMessage(
      eventName === 'App\\Events\\UserBannedEvent' ? 'banned' : 'unbanned',
      eventData,
      Date.now(),
    );
    if (moderationMessage && settings.showModerationMessages) {
      appendSystemRow(moderationMessage);
    }
    return;
  }

  if (eventName === 'App\\Events\\ChatroomClearEvent') {
    commentListElement.textContent = '';
    displayedMessageIds.clear();
    appendSystemRow('チャットがクリアされました');
  }
}

/**
 * コメントのWebSocketを閉じて、再接続の予約も止める。
 */
function disconnectChatSocket() {
  if (reconnectTimerId !== null) {
    clearTimeout(reconnectTimerId);
    reconnectTimerId = null;
  }
  if (socketPingTimerId !== null) {
    clearInterval(socketPingTimerId);
    socketPingTimerId = null;
  }
  if (chatSocket) {
    chatSocket.onclose = null;
    chatSocket.close();
    chatSocket = null;
  }
}

/**
 * コメントのWebSocketへつなぐ。切れたら間隔を空けて再接続する。
 *
 * @param {object} channel チャンネル情報
 */
async function connectChatSocket(channel) {
  disconnectChatSocket();
  setConnectionStatus('接続中…');

  const realtimeConnection = await window.kickViewer.fetchRealtimeConnection(
    channel.channelId,
  );
  // 待っている間に別のチャンネルへ移っていたら、古い接続は作らない。
  if (!currentChannel || currentChannel.channelId !== channel.channelId) {
    return;
  }

  const socketUrl =
    `wss://ws-${realtimeConnection.cluster}.pusher.com/app/` +
    `${realtimeConnection.appKey}?protocol=7&client=js&version=8.4.0&flash=false`;
  chatSocket = new WebSocket(socketUrl);

  chatSocket.onopen = () => {
    reconnectDelayMilliseconds = 1000;
    chatSocket.send(
      JSON.stringify({
        event: 'pusher:subscribe',
        data: { channel: `chatrooms.${channel.chatroomId}.v2`, auth: '' },
      }),
    );
    setConnectionStatus('');
    // Pusherの活動タイムアウト対策に、30秒ごとにpingを送る。
    socketPingTimerId = setInterval(() => {
      if (chatSocket && chatSocket.readyState === WebSocket.OPEN) {
        chatSocket.send(JSON.stringify({ event: 'pusher:ping', data: {} }));
      }
    }, 30000);
  };

  chatSocket.onmessage = (messageEvent) => {
    try {
      handlePusherMessage(JSON.parse(messageEvent.data));
    } catch {
      // 読めない受信は無視する。
    }
  };

  chatSocket.onclose = () => {
    if (socketPingTimerId !== null) {
      clearInterval(socketPingTimerId);
      socketPingTimerId = null;
    }
    if (!currentChannel || currentChannel.channelId !== channel.channelId) {
      return;
    }
    setConnectionStatus('再接続中…', true);
    reconnectTimerId = setTimeout(() => {
      connectChatSocket(channel);
    }, reconnectDelayMilliseconds);
    reconnectDelayMilliseconds = Math.min(
      reconnectDelayMilliseconds * 2,
      30000,
    );
  };

  chatSocket.onerror = () => {
    if (chatSocket) {
      chatSocket.close();
    }
  };
}

/**
 * チャンネル情報を1分ごとに取り直してヘッダーを更新する。
 * 配信が終わればLIVE表示と経過時間が消え、始まればまた出る。
 * 視聴者数・フォロワー数も合わせて最新になる。
 * Kickへのリクエストは1分に1回だけ。
 */
function startChannelRefresh() {
  stopChannelRefresh();
  channelRefreshTimerId = setInterval(async () => {
    if (!currentChannel) {
      return;
    }
    const slugAtStart = currentChannel.slug;
    try {
      const refreshedChannel =
        await window.kickViewer.resolveChannel(slugAtStart);
      // 取得中に別のチャンネルへ移っていたら捨てる。
      if (!currentChannel || currentChannel.slug !== slugAtStart) {
        return;
      }
      currentChannel = refreshedChannel;
      renderChannelHeader(refreshedChannel);
    } catch {
      // 取れなかった回はそのまま次回に任せる。
    }
  }, 60000);
}

/**
 * チャンネル情報の定期更新を止める。
 */
function stopChannelRefresh() {
  if (channelRefreshTimerId !== null) {
    clearInterval(channelRefreshTimerId);
    channelRefreshTimerId = null;
  }
}

/**
 * Web版で、アドレス欄のチャンネル指定（?channel=slug）を更新する。
 * ブックマークやリンク共有で、同じチャンネルをそのまま開けるようにする。
 *
 * @param {string|null} slug チャンネルslug。nullなら指定を消す
 */
function updateWebUrlChannel(slug) {
  if (!window.kickViewer.isWebVersion) {
    return;
  }
  const url = new URL(window.location.href);
  if (slug) {
    url.searchParams.set('channel', slug);
  } else {
    url.searchParams.delete('channel');
  }
  window.history.replaceState(null, '', url);
}

/**
 * チャンネルへ接続してコメント表示画面へ移る。
 *
 * @param {string} slug チャンネルslug
 */
async function connectToChannel(slug) {
  showHomeError('');
  connectButtonElement.disabled = true;
  connectButtonElement.textContent = '接続中…';
  try {
    const channel = await window.kickViewer.resolveChannel(slug);
    if (!channel.chatroomId) {
      throw new Error('このチャンネルのチャットルームが見つからなかった');
    }
    currentChannel = channel;
    rememberRecentChannel(channel.slug);
    updateWebUrlChannel(channel.slug);

    isHomeScreen = false;
    homeScreenElement.hidden = true;
    commentScreenElement.hidden = false;
    applySettingsToScreen();
    commentListElement.textContent = '';
    displayedMessageIds.clear();
    spamFilter.reset();
    shouldStickToBottom = true;
    renderChannelHeader(channel);
    startChannelRefresh();

    // 過去分を古い順に並べて先に表示し、その後で新着を受け始める。
    try {
      const recentMessages = await window.kickViewer.fetchRecentMessages(
        channel.channelId,
      );
      for (const message of [...recentMessages].reverse()) {
        appendComment(message, { isBackfill: true });
      }
      scrollCommentListToBottom({ instant: true });
    } catch {
      // 過去分が取れなくても新着表示は続ける。
    }

    await connectChatSocket(channel);
  } catch (error) {
    showHomeError(
      `接続できなかったよ。チャンネルIDを確認してね。（${error.message}）`,
    );
  } finally {
    connectButtonElement.disabled = false;
    connectButtonElement.textContent = '表示する';
  }
}

/**
 * 入力画面へ戻る。
 */
function goHome() {
  cancelSmoothScroll();
  disconnectChatSocket();
  stopChannelRefresh();
  speechSynthesis.cancel();
  currentChannel = null;
  updateWebUrlChannel(null);
  document.title = 'Kick Comment Viewer';
  isHomeScreen = true;
  commentScreenElement.hidden = true;
  homeScreenElement.hidden = false;
  applySettingsToScreen();
  renderRecentChannels();
  channelInputElement.focus();
  channelInputElement.select();
}

// ---------- 画面の配線 ----------

channelFormElement.addEventListener('submit', (event) => {
  event.preventDefault();
  const slug = parseChannelSlug(channelInputElement.value);
  if (!slug) {
    showHomeError('KickのURLかチャンネルIDを入力してね。');
    return;
  }
  connectToChannel(slug);
});

document.getElementById('home-button').addEventListener('click', goHome);

// 枠なしのときは、ヘッダーと入力画面の空き部分を掴んでウィンドウを動かす。
// ボタンや入力欄の上では動かさない。
for (const dragAreaElement of [
  document.getElementById('channel-header'),
  homeScreenElement,
]) {
  dragAreaElement.addEventListener('mousedown', (event) => {
    if (!settings.hideWindowFrame || event.button !== 0) {
      return;
    }
    if (event.target.closest('button, input, select, label, a')) {
      return;
    }
    window.kickViewer.startWindowDrag();
  });
}

for (const closeButtonElement of document.querySelectorAll(
  '.frameless-close-button',
)) {
  closeButtonElement.addEventListener('click', () => {
    window.kickViewer.closeWindow();
  });
}

document.getElementById('channel-name').addEventListener('click', () => {
  if (currentChannel) {
    window.kickViewer.openKickChannel(currentChannel.slug);
  }
});

document
  .getElementById('speech-toggle-button')
  .addEventListener('click', () => {
    settings.speechEnabled = !settings.speechEnabled;
    if (!settings.speechEnabled) {
      speechSynthesis.cancel();
    }
    saveSettings();
    applySettingsToScreen();
  });

document
  .getElementById('settings-toggle-button')
  .addEventListener('click', (event) => {
    const settingsPanelElement = document.getElementById('settings-panel');
    settingsPanelElement.hidden = !settingsPanelElement.hidden;
    event.currentTarget.classList.toggle(
      'is-active',
      !settingsPanelElement.hidden,
    );
    event.currentTarget.setAttribute(
      'aria-pressed',
      String(!settingsPanelElement.hidden),
    );
  });

// 上へスクロールしたら自動追随を止め、最下部へ戻ったら再開する。
// 滑らかスクロール中はまだ最下部に着いていないため、
// その途中の位置で自動追随を止めてしまわないよう判定しない。
commentListElement.addEventListener('scroll', () => {
  if (smoothScrollAnimationFrameId !== null) {
    return;
  }
  const distanceFromBottom =
    commentListElement.scrollHeight -
    commentListElement.scrollTop -
    commentListElement.clientHeight;
  shouldStickToBottom = distanceFromBottom < 60;
  if (shouldStickToBottom) {
    scrollToLatestButtonElement.hidden = true;
  }
});

// 本人がホイール・タッチ・スクロールバーで動かし始めたら、
// 滑らかスクロールは譲って止める（その後の位置で自動追随を判定する）。
function stopSmoothScrollForManualScroll() {
  if (smoothScrollAnimationFrameId === null) {
    return;
  }
  cancelSmoothScroll();
  const distanceFromBottom =
    commentListElement.scrollHeight -
    commentListElement.scrollTop -
    commentListElement.clientHeight;
  shouldStickToBottom = distanceFromBottom < 60;
  scrollToLatestButtonElement.hidden = shouldStickToBottom;
}
// スクロールバーは、本人がスクロールしたときと、右端にマウスを
// 寄せたときだけ少しの間表示する。新着コメントの自動追随でも
// scrollイベントは起きるため、表示のきっかけは本人の操作に限る。
let scrollbarHideTimerId = null;
function showScrollbarBriefly() {
  commentListElement.classList.add('is-scrolling');
  if (scrollbarHideTimerId !== null) {
    clearTimeout(scrollbarHideTimerId);
  }
  scrollbarHideTimerId = setTimeout(() => {
    commentListElement.classList.remove('is-scrolling');
    scrollbarHideTimerId = null;
  }, 900);
}

commentListElement.addEventListener(
  'wheel',
  () => {
    stopSmoothScrollForManualScroll();
    showScrollbarBriefly();
  },
  { passive: true },
);
commentListElement.addEventListener(
  'touchmove',
  () => {
    stopSmoothScrollForManualScroll();
    showScrollbarBriefly();
  },
  { passive: true },
);
// 右端にマウスを寄せたときも表示する（掴む場所が分かるように）。
commentListElement.addEventListener('mousemove', (event) => {
  const listRect = commentListElement.getBoundingClientRect();
  if (listRect.right - event.clientX <= 24) {
    showScrollbarBriefly();
  }
});
commentListElement.addEventListener('pointerdown', (event) => {
  // スクロールバーを掴んだときだけ止める。コメント中のリンクを
  // 押しただけで自動追随が止まらないようにするため。
  if (event.target === commentListElement) {
    stopSmoothScrollForManualScroll();
    showScrollbarBriefly();
  }
});

scrollToLatestButtonElement.addEventListener('click', () => {
  shouldStickToBottom = true;
  scrollCommentListToBottom();
});

// 起動時の初期化。
if (window.kickViewer.isWebVersion) {
  // 最前面固定とウィンドウ透過はブラウザではできないため、設定項目自体を隠す。
  document.getElementById('setting-always-on-top-label').hidden = true;
  document.getElementById('setting-hide-window-frame-label').hidden = true;
  document.getElementById('setting-background-opacity-label').hidden = true;
  document.getElementById('setting-text-opacity-label').hidden = true;
}
fillSettingsPanel();
wireSettingsPanel();
applySettingsToScreen();
renderRecentChannels();
const recentChannelsAtStartup = loadRecentChannels();
if (recentChannelsAtStartup.length > 0) {
  channelInputElement.value = recentChannelsAtStartup[0];
}
channelInputElement.focus();

// Web版でアドレスに ?channel=slug が付いていたら、そのまま接続する。
if (window.kickViewer.isWebVersion) {
  const channelSlugFromUrl = parseChannelSlug(
    new URLSearchParams(window.location.search).get('channel') || '',
  );
  if (channelSlugFromUrl) {
    channelInputElement.value = channelSlugFromUrl;
    connectToChannel(channelSlugFromUrl);
  }
}
