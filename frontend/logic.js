'use strict';

(function () {

/*
 * logic.js
 *
 * 用語ガイド:
 *   slug       : KickのチャンネルID文字列。URLの kick.com/<slug> の部分。
 *   エモート   : Kickのスタンプ画像。本文中では [emote:数字ID:名前] という
 *                トークン（目印の文字列）で届く。
 *   連投規制   : 同じ人の同じ文の繰り返しや、短時間の大量投稿を
 *                表示から外す仕組み。
 *   滑らかスクロール : 新着コメントへ一覧を一気に飛ばさず、
 *                少しずつ最下部へ寄せていく表示方法。
 *
 * このファイルは画面（renderer）とテストの両方から使えるよう、
 * DOMに触らない純粋な関数だけを置く。
 */

/**
 * 入力文字列からKickのチャンネルslugを取り出す。
 * URL（https://kick.com/oechan など）でも、slugそのものでも受け付ける。
 *
 * @param {string} inputValue ユーザーの入力
 * @returns {string|null} slug。取り出せなければnull
 */
function parseChannelSlug(inputValue) {
  if (typeof inputValue !== 'string') {
    return null;
  }
  const trimmedValue = inputValue.trim();
  if (trimmedValue === '') {
    return null;
  }

  // URL形式なら、ホスト名の次のパス部分をslugとして読む。
  const urlMatch = trimmedValue.match(
    /^(?:https?:\/\/)?(?:www\.)?kick\.com\/([^/?#\s]+)/i,
  );
  const slugCandidate = urlMatch ? urlMatch[1] : trimmedValue;

  // slugに使えるのは英数字・アンダースコア・ハイフンだけ。
  if (!/^[A-Za-z0-9_-]+$/.test(slugCandidate)) {
    return null;
  }
  // チャンネル名ではない予約パスは弾く。
  const reservedPaths = new Set([
    'categories',
    'category',
    'following',
    'search',
    'settings',
    'video',
    'videos',
  ]);
  if (reservedPaths.has(slugCandidate.toLowerCase())) {
    return null;
  }
  return slugCandidate;
}

/**
 * #rrggbb形式の色に不透明度を付けて、CSSのrgba()文字列にする。
 * ウィンドウ透過（exe版）で背景や文字だけを透かすために使う。
 *
 * @param {string} hexColor #rrggbb形式の色
 * @param {number} opacityPercent 不透明度（0〜100。100で不透明）
 * @returns {string} rgba()文字列。色の形式が違う場合は元の文字列
 */
function hexColorToRgba(hexColor, opacityPercent) {
  const colorMatch =
    typeof hexColor === 'string'
      ? hexColor.match(/^#([0-9a-fA-F]{6})$/)
      : null;
  if (!colorMatch) {
    return hexColor;
  }
  const red = parseInt(colorMatch[1].slice(0, 2), 16);
  const green = parseInt(colorMatch[1].slice(2, 4), 16);
  const blue = parseInt(colorMatch[1].slice(4, 6), 16);
  const clampedPercent = Math.min(
    100,
    Math.max(0, Number.isFinite(opacityPercent) ? opacityPercent : 100),
  );
  const alpha = Math.round(clampedPercent) / 100;
  return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
}

/**
 * コメント本文を、通常テキストとエモートの部品に分解する。
 *
 * @param {string} content コメント本文
 * @returns {Array<{kind: string, text?: string, emoteId?: string, emoteName?: string}>}
 *   kindが'text'ならtext、'emote'ならemoteIdとemoteNameを持つ部品の並び
 */
function splitEmoteTokens(content) {
  const parts = [];
  const emotePattern = /\[emote:(\d+):([^\]]+)\]/g;
  let lastIndex = 0;
  let match;
  while ((match = emotePattern.exec(content)) !== null) {
    if (match.index > lastIndex) {
      parts.push({ kind: 'text', text: content.slice(lastIndex, match.index) });
    }
    parts.push({ kind: 'emote', emoteId: match[1], emoteName: match[2] });
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < content.length) {
    parts.push({ kind: 'text', text: content.slice(lastIndex) });
  }
  return parts;
}

/**
 * テキストを、通常テキストとURLの部品に分解する。
 * URL末尾の句読点や閉じ括弧は、文の一部とみなしてURLから外す。
 *
 * @param {string} text 対象テキスト
 * @returns {Array<{kind: string, text: string}>}
 *   kindが'text'か'url'の部品の並び
 */
function splitTextWithUrls(text) {
  const parts = [];
  const urlPattern = /https?:\/\/[^\s<>"'。、）」』】)\]}]+/g;
  let lastIndex = 0;
  let match;
  while ((match = urlPattern.exec(text)) !== null) {
    let urlText = match[0];
    // 末尾の句読点・閉じ括弧はURLに含めない。
    const trailingPunctuation = urlText.match(/[.,;:!?。、）」』】]+$/);
    if (trailingPunctuation) {
      urlText = urlText.slice(0, -trailingPunctuation[0].length);
    }
    if (match.index > lastIndex) {
      parts.push({ kind: 'text', text: text.slice(lastIndex, match.index) });
    }
    parts.push({ kind: 'url', text: urlText });
    lastIndex = match.index + urlText.length;
    urlPattern.lastIndex = lastIndex;
  }
  if (lastIndex < text.length) {
    parts.push({ kind: 'text', text: text.slice(lastIndex) });
  }
  return parts;
}

/**
 * 読み上げ用の文字列を作る。エモートのトークンとURLは読み上げない。
 *
 * @param {string} content コメント本文
 * @param {{senderName: string, readSenderName: boolean, shortenLongText: boolean}} options
 * @returns {string} 読み上げる文字列。空なら読み上げ対象なし
 */
function buildSpeechText(content, options) {
  let speechText = content
    .replace(/\[emote:\d+:[^\]]+\]/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (options.shortenLongText && speechText.length > 50) {
    speechText = `${speechText.slice(0, 50)}、以下省略`;
  }
  if (speechText === '') {
    return '';
  }
  if (options.readSenderName && options.senderName) {
    return `${options.senderName}、${speechText}`;
  }
  return speechText;
}

/**
 * 連投荒らし規制の判定器を作る。
 *
 * 規制の内容:
 *   - 同じ投稿者が同じ本文を10秒以内に繰り返したら、2回目以降を外す。
 *   - 同じ投稿者が3秒の間に6件以上送ったら、6件目以降を外す。
 *
 * @returns {{shouldSuppress: function(string, string, number): boolean, reset: function(): void}}
 *   shouldSuppress(投稿者キー, 本文, 現在時刻ミリ秒) がtrueなら表示しない
 */
function createSpamFilter() {
  const recentMessagesBySender = new Map();

  function shouldSuppress(senderKey, content, nowMilliseconds) {
    const recentMessages = (recentMessagesBySender.get(senderKey) || []).filter(
      (entry) => nowMilliseconds - entry.timeMilliseconds < 10000,
    );

    const isSameContentRepeated = recentMessages.some(
      (entry) => entry.content === content,
    );
    const messagesWithinThreeSeconds = recentMessages.filter(
      (entry) => nowMilliseconds - entry.timeMilliseconds < 3000,
    ).length;

    recentMessages.push({ content, timeMilliseconds: nowMilliseconds });
    recentMessagesBySender.set(senderKey, recentMessages);

    return isSameContentRepeated || messagesWithinThreeSeconds >= 5;
  }

  function reset() {
    recentMessagesBySender.clear();
  }

  return { shouldSuppress, reset };
}

/**
 * 秒数を「時:分:秒」または「分:秒」の表示にする（配信経過時間用）。
 *
 * @param {number} totalSeconds 経過秒数
 * @returns {string} 表示文字列
 */
function formatElapsedTime(totalSeconds) {
  const safeSeconds = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safeSeconds / 3600);
  const minutes = Math.floor((safeSeconds % 3600) / 60);
  const seconds = safeSeconds % 60;
  const paddedMinutes = String(minutes).padStart(2, '0');
  const paddedSeconds = String(seconds).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${paddedMinutes}:${paddedSeconds}`;
  }
  return `${paddedMinutes}:${paddedSeconds}`;
}

/**
 * BAN・タイムアウト・解除イベントの表示文面を作る。
 *
 * Kickのイベント内容:
 *   UserBannedEvent   : user（対象）、banned_by（実行者）、
 *                       expires_at（期限。無ければ永久BAN、あればタイムアウト）
 *   UserUnbannedEvent : user（対象）、unbanned_by（実行者）
 *
 * @param {string} eventKind 'banned' か 'unbanned'
 * @param {object} eventData イベントの中身
 * @param {number} nowMilliseconds 現在時刻（ミリ秒。タイムアウト残り時間の計算用）
 * @returns {string|null} 表示文面。対象が分からなければnull
 */
function buildModerationMessage(eventKind, eventData, nowMilliseconds) {
  if (!eventData || !eventData.user) {
    return null;
  }
  const targetName =
    eventData.user.username || eventData.user.slug || '不明なユーザー';
  const actor = eventKind === 'banned' ? eventData.banned_by : eventData.unbanned_by;
  const actorSuffix =
    actor && (actor.username || actor.slug)
      ? `（${actor.username || actor.slug}）`
      : '';

  if (eventKind === 'unbanned') {
    return `${targetName} のBAN・タイムアウトが解除されました${actorSuffix}`;
  }
  if (eventData.expires_at) {
    const remainingMinutes = Math.round(
      (Date.parse(eventData.expires_at) - nowMilliseconds) / 60000,
    );
    const durationText =
      Number.isFinite(remainingMinutes) && remainingMinutes >= 1
        ? `（約${remainingMinutes}分間）`
        : '';
    return `${targetName} がタイムアウトされました${durationText}${actorSuffix}`;
  }
  return `${targetName} がBANされました${actorSuffix}`;
}

/**
 * MessageDeletedEventから、削除されたコメントのIDを取り出す。
 *
 * Kickのイベント内容は { id: イベント自体のID, message: { id: 削除された
 * コメントのID } } で、先頭のidはコメントのIDではない。ここを取り違えると
 * 削除されたコメントが画面に残り続ける（NGワード等でBotが消したコメント）。
 *
 * @param {object} eventData イベントの中身
 * @returns {string|null} 削除されたコメントのID。分からなければnull
 */
function extractDeletedMessageId(eventData) {
  if (!eventData || typeof eventData !== 'object') {
    return null;
  }
  if (eventData.message && typeof eventData.message.id === 'string') {
    return eventData.message.id;
  }
  if (typeof eventData.message_id === 'string') {
    return eventData.message_id;
  }
  return null;
}

/**
 * 投稿者がBotかどうかを判定する。
 *
 * 判定材料:
 *   - KickのBotバッジ（identity.badges の type が 'bot'）
 *   - よく知られたBotアカウント名（KickBot、BotRix）
 *
 * @param {{username: string, slug: string, badgeTypes: string[]}} sender 投稿者
 * @returns {boolean} Botならtrue
 */
function isBotSender(sender) {
  if (!sender) {
    return false;
  }
  const badgeTypes = Array.isArray(sender.badgeTypes) ? sender.badgeTypes : [];
  if (badgeTypes.includes('bot')) {
    return true;
  }
  const knownBotNames = new Set(['kickbot', 'botrix']);
  const senderNames = [sender.username, sender.slug]
    .filter((name) => typeof name === 'string')
    .map((name) => name.toLowerCase());
  return senderNames.some((name) => knownBotNames.has(name));
}

/**
 * 投稿者が「非表示にする名前」リストに入っているかを判定する。
 * Bot非表示設定とは独立に、常時適用されるNGリストとして使う。
 *
 * @param {{username: string, slug: string}} sender 投稿者
 * @param {string} hiddenNamesText 隠す名前の文字列（カンマ・空白・改行区切り）
 * @returns {boolean} リストに入っていればtrue
 */
function isHiddenNameSender(sender, hiddenNamesText) {
  if (!sender) {
    return false;
  }
  const hiddenNames = new Set(
    String(hiddenNamesText || '')
      .split(/[,、\s]+/)
      .map((name) => name.trim().toLowerCase())
      .filter((name) => name !== ''),
  );
  if (hiddenNames.size === 0) {
    return false;
  }
  const senderNames = [sender.username, sender.slug]
    .filter((name) => typeof name === 'string')
    .map((name) => name.toLowerCase());
  return senderNames.some((name) => hiddenNames.has(name));
}

/**
 * 滑らかスクロールの次の位置を計算する。
 *
 * 残りの距離に対して一定割合だけ進むため、最初は速く、
 * 最下部へ近づくほどゆっくりになる（行き過ぎることはない）。
 * 新着が途中で増えて目標位置が伸びても、そのまま追いかけ続けられる。
 *
 * @param {number} currentScrollTop 現在のスクロール位置（px）
 * @param {number} targetScrollTop 目標のスクロール位置（px）
 * @param {number} elapsedMilliseconds 前回の描画からの経過時間（ミリ秒）
 * @returns {number} 次のスクロール位置（px）
 */
function calculateSmoothScrollTop(
  currentScrollTop,
  targetScrollTop,
  elapsedMilliseconds,
) {
  const remainingDistance = targetScrollTop - currentScrollTop;
  if (Math.abs(remainingDistance) <= 0.5) {
    return targetScrollTop;
  }
  // 描画が長く止まっていた場合でも、一気に飛ばないよう経過時間を抑える。
  const cappedElapsedMilliseconds = Math.min(
    Math.max(elapsedMilliseconds, 0),
    50,
  );
  const progressRatio = 1 - Math.exp(-cappedElapsedMilliseconds / 90);
  const nextScrollTop = currentScrollTop + remainingDistance * progressRatio;
  if (Math.abs(targetScrollTop - nextScrollTop) <= 0.5) {
    return targetScrollTop;
  }
  return nextScrollTop;
}

/**
 * Kickの応答の値を数値として読む。文字列で返る項目にも対応する。
 *
 * @param {*} value Kickの応答の値
 * @returns {number} 数値。読めなければ0
 */
function readNumberValue(value) {
  const numberValue = Number(value);
  return Number.isFinite(numberValue) ? numberValue : 0;
}

/**
 * 配信開始時刻を、タイムゾーン付きのISO形式へそろえる。
 *
 * Kickは「2026-12-26 13:06:59」のようなUTC時刻を
 * タイムゾーン表記なしで返すため、そのまま解釈すると
 * 日本時間のPCでは9時間ずれてしまう。
 *
 * @param {*} startedAt Kickの応答の配信開始時刻
 * @returns {string|null} ISO形式の時刻。無ければnull
 */
function normalizeStartedAt(startedAt) {
  if (typeof startedAt !== 'string' || startedAt === '') {
    return null;
  }
  // 「YYYY-MM-DD HH:mm:ss」形式（19文字）だけを変換する。
  if (startedAt.length === 19 && startedAt[10] === ' ') {
    return `${startedAt.slice(0, 10)}T${startedAt.slice(11)}Z`;
  }
  return startedAt;
}

/**
 * Kickのチャンネル情報の応答を、画面側で使う形へそろえる。
 * exe版ではRust側が同じ変換をしているため、Web版の橋渡しで使う。
 *
 * @param {object} rawChannel Kickの応答（チャンネル情報）
 * @returns {object} 画面側で使うチャンネル情報
 */
function normalizeChannelInfo(rawChannel) {
  const channel = rawChannel && typeof rawChannel === 'object' ? rawChannel : {};
  const user = channel.user && typeof channel.user === 'object' ? channel.user : {};
  const chatroom =
    channel.chatroom && typeof channel.chatroom === 'object'
      ? channel.chatroom
      : {};
  const rawLivestream =
    channel.livestream && typeof channel.livestream === 'object'
      ? channel.livestream
      : null;
  return {
    channelId: channel.id ?? null,
    chatroomId: chatroom.id ?? null,
    slug: channel.slug ?? null,
    username: typeof user.username === 'string' ? user.username : channel.slug,
    profilePicUrl: user.profile_pic ?? null,
    followersCount: readNumberValue(channel.followers_count),
    livestream: rawLivestream
      ? {
          viewerCount: readNumberValue(rawLivestream.viewer_count),
          startedAt: normalizeStartedAt(
            rawLivestream.created_at ||
              rawLivestream.start_time ||
              rawLivestream.started_at,
          ),
        }
      : null,
  };
}

/**
 * Kickの過去コメントの応答を、画面側で使う形へそろえる。
 * exe版ではRust側が同じ変換をしているため、Web版の橋渡しで使う。
 *
 * @param {object} rawResult Kickの応答（過去コメント）
 * @returns {object[]} 画面側で使うコメントの並び（新しい順のまま）
 */
function normalizeRecentMessages(rawResult) {
  const rawMessages =
    rawResult &&
    rawResult.data &&
    Array.isArray(rawResult.data.messages)
      ? rawResult.data.messages
      : [];
  return rawMessages.map((rawMessage) => {
    const message =
      rawMessage && typeof rawMessage === 'object' ? rawMessage : {};
    const sender =
      message.sender && typeof message.sender === 'object'
        ? message.sender
        : {};
    const identity =
      sender.identity && typeof sender.identity === 'object'
        ? sender.identity
        : {};
    const badges = Array.isArray(identity.badges) ? identity.badges : [];
    return {
      id: message.id ?? null,
      content: typeof message.content === 'string' ? message.content : '',
      createdAt: message.created_at ?? null,
      sender: {
        username: typeof sender.username === 'string' ? sender.username : '',
        slug: typeof sender.slug === 'string' ? sender.slug : '',
        color: identity.color ?? null,
        badgeTypes: badges
          .map((badge) => (badge && typeof badge === 'object' ? badge.type : null))
          .filter((badgeType) => typeof badgeType === 'string'),
      },
    };
  });
}

// ブラウザ（renderer）ではwindowへ、Node（テスト）ではmoduleへ渡す。
const logicExports = {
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
  normalizeChannelInfo,
  normalizeRecentMessages,
};
if (typeof module !== 'undefined' && module.exports) {
  module.exports = logicExports;
} else {
  window.KickViewerLogic = logicExports;
}
})();
