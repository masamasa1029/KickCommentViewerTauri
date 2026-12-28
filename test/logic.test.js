'use strict';

/*
 * logic.js の単体テスト。実行は `npm test`。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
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
  normalizeChannelInfo,
  normalizeRecentMessages,
} = require('../frontend/logic.js');

test('parseChannelSlug: URLとslugの両方を受け付ける', () => {
  assert.equal(parseChannelSlug('oechan'), 'oechan');
  assert.equal(parseChannelSlug('https://kick.com/oechan'), 'oechan');
  assert.equal(parseChannelSlug('https://kick.com/korekore_ch?x=1'), 'korekore_ch');
  assert.equal(parseChannelSlug('  kick.com/oechan  '), 'oechan');
  assert.equal(parseChannelSlug(''), null);
  assert.equal(parseChannelSlug('https://kick.com/'), null);
  assert.equal(parseChannelSlug('日本語'), null);
  assert.equal(parseChannelSlug('https://example.com/oechan'), null);
});

test('hexColorToRgba: 不透明度付きの色にする', () => {
  assert.equal(hexColorToRgba('#000000', 100), 'rgba(0, 0, 0, 1)');
  assert.equal(hexColorToRgba('#ffffff', 50), 'rgba(255, 255, 255, 0.5)');
  assert.equal(hexColorToRgba('#53fc18', 0), 'rgba(83, 252, 24, 0)');
  assert.equal(hexColorToRgba('#53fc18', 150), 'rgba(83, 252, 24, 1)');
  assert.equal(hexColorToRgba('red', 50), 'red');
});

test('splitEmoteTokens: エモートとテキストに分解する', () => {
  assert.deepEqual(splitEmoteTokens('こんにちは'), [
    { kind: 'text', text: 'こんにちは' },
  ]);
  assert.deepEqual(splitEmoteTokens('草[emote:123:KEKW]草'), [
    { kind: 'text', text: '草' },
    { kind: 'emote', emoteId: '123', emoteName: 'KEKW' },
    { kind: 'text', text: '草' },
  ]);
  assert.deepEqual(splitEmoteTokens('[emote:1:a][emote:2:b]'), [
    { kind: 'emote', emoteId: '1', emoteName: 'a' },
    { kind: 'emote', emoteId: '2', emoteName: 'b' },
  ]);
});

test('buildSpeechText: エモートとURLは読み上げない', () => {
  const baseOptions = {
    senderName: 'たろう',
    readSenderName: false,
    shortenLongText: false,
  };
  assert.equal(
    buildSpeechText('こんにちは[emote:123:KEKW]', baseOptions),
    'こんにちは',
  );
  assert.equal(buildSpeechText('[emote:123:KEKW]', baseOptions), '');
  assert.equal(
    buildSpeechText('見て https://example.com/abc ね', baseOptions),
    '見て ね',
  );
  assert.equal(
    buildSpeechText('こんにちは', { ...baseOptions, readSenderName: true }),
    'たろう、こんにちは',
  );
  const longText = 'あ'.repeat(60);
  assert.equal(
    buildSpeechText(longText, { ...baseOptions, shortenLongText: true }),
    `${'あ'.repeat(50)}、以下省略`,
  );
});

test('createSpamFilter: 同じ文の繰り返しと大量連投を外す', () => {
  const spamFilter = createSpamFilter();
  assert.equal(spamFilter.shouldSuppress('user-a', '草', 0), false);
  assert.equal(spamFilter.shouldSuppress('user-a', '草', 1000), true);
  // 別の人は同じ文でも外さない。
  assert.equal(spamFilter.shouldSuppress('user-b', '草', 1000), false);
  // 10秒過ぎれば同じ文でも通す。
  assert.equal(spamFilter.shouldSuppress('user-a', '草', 20000), false);

  const rapidFilter = createSpamFilter();
  for (let count = 0; count < 5; count += 1) {
    assert.equal(
      rapidFilter.shouldSuppress('user-c', `文${count}`, count * 100),
      false,
    );
  }
  assert.equal(rapidFilter.shouldSuppress('user-c', '文5', 500), true);
});

test('formatElapsedTime: 経過時間の表示', () => {
  assert.equal(formatElapsedTime(0), '00:00');
  assert.equal(formatElapsedTime(147), '02:27');
  assert.equal(formatElapsedTime(3725), '1:02:05');
});

test('buildModerationMessage: BAN・タイムアウト・解除の文面', () => {
  const now = Date.parse('2026-12-27T01:00:00Z');
  assert.equal(
    buildModerationMessage('banned', {
      user: { username: 'warui_hito' },
      banned_by: { username: 'mod_san' },
      expires_at: null,
    }, now),
    'warui_hito がBANされました（mod_san）',
  );
  assert.equal(
    buildModerationMessage('banned', {
      user: { username: 'warui_hito' },
      banned_by: { username: 'mod_san' },
      expires_at: '2026-12-27T01:10:00Z',
    }, now),
    'warui_hito がタイムアウトされました（約10分間）（mod_san）',
  );
  assert.equal(
    buildModerationMessage('unbanned', {
      user: { username: 'warui_hito' },
      unbanned_by: { username: 'mod_san' },
    }, now),
    'warui_hito のBAN・タイムアウトが解除されました（mod_san）',
  );
  assert.equal(buildModerationMessage('banned', {}, now), null);
});

test('extractDeletedMessageId: イベントIDではなくコメントIDを取る', () => {
  // Kickの実形式: idはイベント自体、message.idが削除されたコメント。
  assert.equal(
    extractDeletedMessageId({
      id: 'event-uuid',
      message: { id: 'message-uuid' },
    }),
    'message-uuid',
  );
  assert.equal(
    extractDeletedMessageId({ message_id: 'message-uuid' }),
    'message-uuid',
  );
  assert.equal(extractDeletedMessageId({ id: 'event-uuid' }), null);
  assert.equal(extractDeletedMessageId(null), null);
});

test('isBotSender: バッジと既知Botで判定する', () => {
  assert.equal(
    isBotSender({ username: 'some_bot', slug: 'some_bot', badgeTypes: ['bot'] }),
    true,
  );
  assert.equal(
    isBotSender({ username: 'KickBot', slug: 'kickbot', badgeTypes: [] }),
    true,
  );
  assert.equal(
    isBotSender({ username: 'human', slug: 'human', badgeTypes: ['subscriber'] }),
    false,
  );
  assert.equal(isBotSender(null), false);
});

test('isHiddenNameSender: 追加で隠す名前リストで判定する', () => {
  assert.equal(
    isHiddenNameSender({ username: 'channel_bot', slug: 'channel_bot' }, 'channel_bot, other_bot'),
    true,
  );
  assert.equal(
    isHiddenNameSender({ username: 'human', slug: 'human' }, 'channel_bot'),
    false,
  );
  assert.equal(isHiddenNameSender({ username: 'human', slug: 'human' }, ''), false);
});


test('splitTextWithUrls: URLをリンク部品に分ける', () => {
  const parts = splitTextWithUrls(
    '見て https://example.com/path?a=1。あと http://example.jp/x)',
  );
  assert.deepEqual(parts, [
    { kind: 'text', text: '見て ' },
    { kind: 'url', text: 'https://example.com/path?a=1' },
    { kind: 'text', text: '。あと ' },
    { kind: 'url', text: 'http://example.jp/x' },
    { kind: 'text', text: ')' },
  ]);
  assert.deepEqual(splitTextWithUrls('URLなし'), [
    { kind: 'text', text: 'URLなし' },
  ]);
});

test('calculateSmoothScrollTop: 行き過ぎずに最下部へ寄る', () => {
  // 1コマでは目標まで届かず、途中まで進む。
  const firstStep = calculateSmoothScrollTop(0, 100, 16);
  assert.ok(firstStep > 0 && firstStep < 100);
  // 経過時間が長くても一気に飛ばない（上限で抑えられる）。
  assert.ok(calculateSmoothScrollTop(0, 100, 10000) < 100);
  // 目標に十分近ければぴったり合わせる。
  assert.equal(calculateSmoothScrollTop(99.8, 100, 16), 100);
  assert.equal(calculateSmoothScrollTop(100, 100, 16), 100);
  // 繰り返し進めると単調に近づいて到達する。
  let scrollTop = 0;
  for (let frame = 0; frame < 100 && scrollTop < 100; frame += 1) {
    const nextScrollTop = calculateSmoothScrollTop(scrollTop, 100, 16);
    assert.ok(nextScrollTop > scrollTop && nextScrollTop <= 100);
    scrollTop = nextScrollTop;
  }
  assert.equal(scrollTop, 100);
});

test('normalizeChannelInfo: Kickの応答を画面側の形へそろえる', () => {
  const channel = normalizeChannelInfo({
    id: 123,
    slug: 'oechan',
    followers_count: '4567',
    user: { username: 'oechan', profile_pic: 'https://files.kick.com/x.webp' },
    chatroom: { id: 789 },
    livestream: { viewer_count: '321', created_at: '2026-12-26 13:06:59' },
  });
  assert.deepEqual(channel, {
    channelId: 123,
    chatroomId: 789,
    slug: 'oechan',
    username: 'oechan',
    profilePicUrl: 'https://files.kick.com/x.webp',
    followersCount: 4567,
    livestream: { viewerCount: 321, startedAt: '2026-12-26T13:06:59Z' },
  });
  // 配信していない・欠けている項目があっても落ちない。
  const offlineChannel = normalizeChannelInfo({ slug: 'someone' });
  assert.equal(offlineChannel.livestream, null);
  assert.equal(offlineChannel.username, 'someone');
  assert.equal(offlineChannel.followersCount, 0);
  assert.equal(offlineChannel.chatroomId, null);
});

test('normalizeRecentMessages: Kickの応答を画面側の形へそろえる', () => {
  const messages = normalizeRecentMessages({
    data: {
      messages: [
        {
          id: 'message-1',
          content: '草[emote:123:KEKW]',
          created_at: '2026-12-27T00:00:00Z',
          sender: {
            username: 'taro',
            slug: 'taro',
            identity: {
              color: '#53fc18',
              badges: [{ type: 'subscriber' }, { type: 'bot' }, {}],
            },
          },
        },
        { id: 'message-2' },
      ],
    },
  });
  assert.deepEqual(messages[0], {
    id: 'message-1',
    content: '草[emote:123:KEKW]',
    createdAt: '2026-12-27T00:00:00Z',
    sender: {
      username: 'taro',
      slug: 'taro',
      color: '#53fc18',
      badgeTypes: ['subscriber', 'bot'],
    },
  });
  assert.equal(messages[1].content, '');
  assert.equal(messages[1].sender.username, '');
  assert.deepEqual(normalizeRecentMessages(null), []);
  assert.deepEqual(normalizeRecentMessages({}), []);
});
