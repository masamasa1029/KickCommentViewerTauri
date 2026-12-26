# KickCommentViewerTauri

Kickのコメント表示画面を、サーバー無しでWindowsのexeから実行できるアプリです。
[Electron版 KickCommentViewer](https://github.com/masamasa1029/KickCommentViewer) の
画面コード（HTML/CSS/JavaScript）を流用し、実行ファイルのサイズを小さくするために
Tauri（Rust + Windows標準のWebView2）で作り直した試作版です。

Electron版はChromiumを同梱するためexeが約110MBありますが、
Tauri版はOS標準のWebView2を使うため数MB程度になる想定です。
その代わり、WebView2ランタイムが入っていないPCでは動きません
（Windows 11には標準搭載、Windows 10でも大半のPCに入っています）。

## 使い方

1. チャンネルのURL（例: `https://kick.com/oechan`）かチャンネルIDを入力して「表示する」を押す
2. コメントがリアルタイムで表示されます

機能はElectron版と同じです（読み上げ、名前/エモート/Bot非表示、非表示にする名前リスト、
BAN・タイムアウト通知、視聴者数/フォロワー数表示切替、コメント間隔、最前面固定など）。
初期設定もElectron版と同じです。

## 仕組み

- 画面: `frontend/` のHTML/CSS/JavaScript（Electron版から流用）
- 橋渡し: `frontend/bridge.js` が `window.kickViewer` をTauriのinvokeへつなぐ
- Rust側: `src-tauri/src/lib.rs` がKickのJSON窓口への問い合わせとウィンドウ制御を行う
- コメント本体は画面側がKick（Pusher）のWebSocketへ直接接続する

自前のサーバーは使いません。Kickの非公式な窓口を使うため、
Kick側の仕様変更で動かなくなる可能性があります。コメント投稿はできません。

## 開発

```sh
npm ci
npm run check
npm test
npm run tauri dev    # 開発実行（Rustツールチェーンが必要）
npm run tauri build  # Windows用ビルド
```

Windows用ビルドはGitHub Actionsの「Build Windows」ワークフロー（手動実行）でも行えます。
