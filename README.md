# Strawberry

Strawberry は、GPU を貸したい人と借りたい人をつなぐ、自己ホスト型のオープンソースソフトウェアです。現行の実装は、Node.js/Express の Web API、ビルド不要の静的 Web UI、JSON ファイルによるデータ永続化を中心に構成されています。

> [!IMPORTANT]
> Strawberry は **GPU の貸し借り専用**です。支払い、Lightning、エスクロー、精算など、お金を移動・保管する機能は実装されていません。注文の実行経路が入金・出金・収益計上へ接続される実装もありません。GPU の価格や BTC/JPY 換算は、掲載情報の表示と見積もりのためだけに存在します。

## 現在できること

- ユーザー登録、ログイン、JWT/リフレッシュトークンによる認証
- GPU の掲載・検索・編集、注文、提供者による承認/拒否、利用開始/停止、ハートビート
- 注文へのレビュー、係争の申請と管理者による裁定
- マーケットプレイスの見積もり、候補順位付け、オークション、管理者向けの計算結果検証、レピュテーション
- ブラウザの Web UI から、GPU 登録、注文、稼働中セッション、レビュー、係争までの操作
- 提供者マシンで動くエージェント経由での GPU サービス中継
- REST API（既定 `/api/v1`）、GraphQL の読み取り API（`/graphql`）
- OpenAPI 仕様（`/openapi.json`）と API ドキュメント画面（`/swagger.html`）
- 監査ログ、Prometheus メトリクス、死活監視（`/health`）、レディネス監視（`/ready`）

## 金銭機能と BTC/JPY 換算の位置づけ

現行コードには `/api/exchange-rate` と BTC/JPY 換算ユーティリティが存在します。これらは注文価格の日本円表示・見積もりを助けるためのもので、送金、請求、入金、出金、エスクロー、精算の処理ではありません。`fresh=true` による強制再取得は管理者だけに制限されています。

## P2P と仮想 GPU

- 現在、P2P ネットワーク実装はありません。複数サーバ間で自動的にピアネットワークを構成する機能もありません。
- 提供者との接続は P2P ではなく、提供者マシン上のエージェントがサーバへ外向きに張る WebSocket 経路です。
- `peerId` はユーザーアカウントに紐付けできる識別子として残っていますが、それだけで P2P 通信が行われるわけではありません。
- 仮想 GPU マネージャは任意構成です。Docker/Kubernetes/NVIDIA 実行環境がない環境では無効化され、関連機能は利用できませんが、Web API 本体は起動できます。

## 動かし方

通常の自己ホスト手順は [`docs/SELFHOST.md`](./docs/SELFHOST.md) にまとまっています。Docker Compose を使うサーバ起動、提供者エージェントの起動、借り手の利用手順はそちらを参照してください。

開発用途にリポジトリから直接起動する場合は、Node.js 20 以上を用意して次を実行します。

```sh
cp .env.example .env
# .env を開き、少なくとも JWT_SECRET / SESSION_SECRET / ENCRYPTION_KEY を設定
npm ci
mkdir -p data  # 初回起動時のレディネス判定用にデータ保存先を作成
npm start
```

起動後は `http://localhost:3000` で Web UI を開けます。`NODE_ENV=production` では必須シークレットが未設定だと起動に失敗します。開発モードで未設定の場合は一時的なシークレットが使われるため、再起動すると既存トークンは失効します。

## API と画面

- Web UI: `/`
- REST API: `/api/v1`（ユーザー、GPU、注文、マーケットプレイスなど）
- BTC/JPY 表示用レート: `/api/exchange-rate`
- GraphQL: `/graphql`（読み取りクエリ）
- OpenAPI: `/openapi.json`
- API ドキュメント: `/swagger.html`
- 死活監視: `/health`
- レディネス監視: `/ready`
- Prometheus メトリクス: `/metrics`（`METRICS_AUTH_TOKEN` による Bearer 認証）

詳細な起動構成や実装上の注意は [`ARCHITECTURE.md`](./ARCHITECTURE.md)、運用リファレンスは [`docs/operations.md`](./docs/operations.md) を参照してください。

## データ保存と運用上の注意

- 永続化は `data/` 配下の JSON ファイルです。`STRAWBERRY_DATA_DIR` で保存先を変更できます。
- バックアップ対象は `data/` 一式です。
- JSON データ層は単一プロセス運用を前提とした実装です。複数ワーカーで同じデータファイルへ書き込む構成では更新消失が起こり得るため、マルチプロセス化の前に [`ARCHITECTURE.md`](./ARCHITECTURE.md) の既知の制約を確認してください。
- 提供者エージェント経由の中継はバッファリング方式で、ストリーミング応答は逐次返却されません。リクエスト/レスポンスには 15MB の上限があります。
- 実 GPU の利用統計は `nvidia-smi` を前提とする部分があり、GPU やドライバが無い環境では値を返せません。

## テストと検証

```sh
npm run lint
npm test
```

E2E テストは Playwright を使います。実行方法と前提条件は [`docs/E2E_TESTING.md`](./docs/E2E_TESTING.md) を参照してください。

## セキュリティ

脆弱性の報告方針は [`SECURITY.md`](./SECURITY.md) を参照してください。公開の Issue や pull request には秘密情報、個人情報、検証用でない接続先情報を書かないでください。

## コントリビューション

貢献方法は [`CONTRIBUTING.md`](./CONTRIBUTING.md) を参照してください。Issue や pull request は日本語・英語のどちらでも構いません。

## English summary

Strawberry is a self-hosted open-source GPU lending platform. The current implementation consists of a Node.js/Express API, a static browser UI, and JSON-file persistence. It does not implement payments, Lightning, escrow, settlement, payout, or custody of money, and the order flow is not connected to deposit, withdrawal, or revenue-posting functionality. Prices and BTC/JPY conversion are display/estimate metadata only. There is no P2P network implementation; remote provider access uses an outbound WebSocket agent run by the GPU provider. See `docs/SELFHOST.md` for setup and `ARCHITECTURE.md` for implementation details and known limitations.

## ライセンス

MIT License です。詳細は [`LICENSE`](./LICENSE) を参照してください。
