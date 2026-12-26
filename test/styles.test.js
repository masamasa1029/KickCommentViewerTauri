'use strict';

/*
 * styles.css の回帰テスト。
 * 画面切り替えはhidden属性で行うため、CSSのdisplay指定が
 * hidden属性に勝ってしまうと、隠した画面が表示され続ける。
 * （v0.1.0で実際に起きた不具合）
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('styles.css: hidden属性がdisplay指定より優先される', () => {
  const stylesText = fs.readFileSync(
    path.join(__dirname, '..', 'frontend', 'styles.css'),
    'utf8',
  );
  assert.match(stylesText, /\[hidden\]\s*\{\s*display:\s*none\s*!important;/);
});
