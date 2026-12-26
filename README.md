# KickCommentViewerTauri

Kickのコメント表示画面を、サーバー無しでWindowsのexeから実行できるアプリです。
Tauri（Rust + Windows標準のWebView2）で作られています。
OS標準のWebView2を使うため、実行ファイルは数MB程度と小さく収まります。
その代わり、WebView2ランタイムが入っていないPCでは動きません
（Windows 11には標準搭載、Windows 10でも大半のPCに入っています）。

## 使い方

1. チャンネルのURL（例: `https://kick.com/oechan`）かチャンネルIDを入力して「表示する」を押す
2. コメントがリアルタイムで表示されます

## 機能

- コメントのリアルタイム表示（過去コメントの取り込みつき）
- 読み上げ（新着優先／全て、名前読み上げ、長文省略、音量・音程）
- 名前非表示、エモート非表示、連投荒らし規制
- Botのコメントを非表示（Botバッジ、KickBot、BotRix）
- 非表示にする名前リスト（常時適用）
- BAN・タイムアウト・解除通知（設定でオン/オフ）
- 視聴者数・フォロワー数の表示切替
- 文字色・背景色・文字の太さ・文字サイズ・コメント間隔の設定
- 最前面固定、設定のリセット
- 最近開いたチャンネルの履歴、ウィンドウの大きさと位置の保存

初期設定は、名前非表示オン、BAN・タイムアウト通知オフ、
Botのコメント非表示オン、視聴者数・フォロワー数オフです。

## 仕組み

- 画面: `frontend/` のHTML/CSS/JavaScript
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

## ライセンス

MIT License（[LICENSE](LICENSE) を参照）
