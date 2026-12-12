# Strawberry 機能地図（FEATURE-MAP）

この文書は、Strawberry の全機能と「どこから辿れるか」の地図です。値は現行コード・
現行 UI・テストから実測したものだけを書き、裏が取れない数字は「未確認」と明記します。
製品の実態の一次情報は [`ARCHITECTURE.md`](./ARCHITECTURE.md)、自己ホスト手順は
[`docs/SELFHOST.md`](./docs/SELFHOST.md) です。

前提（2026-11-16 の所有者方針）: Strawberry は **GPU の貸し借り専用**です。
支払い・Lightning・エスクロー・精算などの金銭機能は存在しません。価格は GPU の
掲載情報（表示・見積もり）としてのみ残ります。P2P 実装は削除済みです。

## 1. 機能一覧

### 1.1 Web 画面（`public/`、ビルド不要の静的 SPA、ハッシュルーティング）

入口は `http://localhost:3000`（サーバ起動時）。ルート定義は `public/js/app.js`、
画面モジュールは `public/js/pages/`、API クライアントは `public/js/api.js` です。

| 機能 | 到達方法（画面） | 識別子 | 備考 |
|---|---|---|---|
| ログイン | `#/login` | `public/js/pages/login.js`、`api.login` | |
| アカウント登録 | `#/register` | `public/js/pages/register.js`、`api.register` | 登録時に役割（利用者／提供者）を選ぶ |
| GPU マーケット閲覧 | `#/market`（既定の着地先） | `public/js/pages/market.js`、`api.listGpus` | 未ログインでも閲覧可 |
| GPU 詳細・レビュー・相場 | `#/gpus/:id` | `public/js/pages/gpu-detail.js`、`api.getGpu` / `getGpuReviews` / `getGpuMarketRate` | |
| GPU の価格ウォッチ | GPU 詳細から設定 | `api.getGpuWatch` / `setGpuWatch` / `removeGpuWatch` | 目標価格の登録・解除 |
| GPU 登録（掲載） | `#/gpus/new` | `public/js/pages/gpu-new.js`、`api.createGpu` | provider／admin のみ |
| マイ GPU | `#/my-gpus` | `public/js/pages/my-gpus.js`、`api.myGpus` | provider／admin のみ |
| エージェント起動コマンド発行 | マイ GPU 画面のボタン | `api.issueAgentToken`（`POST /api/v1/users/me/agent-token`） | サーバ URL とエージェントトークンを埋めたコマンドを表示 |
| 注文一覧 | `#/orders` | `public/js/pages/orders.js`、`api.listOrders` | ログイン必須 |
| 注文詳細（承諾・開始・停止・接続情報） | `#/orders/:id` | `public/js/pages/order-detail.js`、`api.acceptOrder` / `startOrder` / `stopOrder` 等 | 割り当て後に endpoint とセッショントークンを表示。稼働中はハートビートを自動送信（60 秒間隔、`HEARTBEAT_MS`） |
| 借りる（注文作成モーダル） | マーケット／GPU 詳細から | `public/js/rent-modal.js`、`api.createOrder` | 成功すると注文詳細へ遷移 |
| レビュー投稿 | 注文詳細から | `api.reviewOrder` | 注文完了後の評価 |
| 係争の申請・裁定 | 注文詳細から申請、管理画面で裁定 | `api.raiseDispute` / `resolveDispute` | 裁定は admin |
| 管理画面 | `#/admin` | `public/js/pages/admin.js`、`api.adminStats` / `adminVerifications` / `adminExpireOrders` / `adminCachePurge` | admin のみ |
| API ドキュメント表示 | `/swagger.html` | `public/js/docs.js`（同一オリジンの自前ビューア） | 元データは `/openapi.json` |
| 為替レート表示 | 画面内の価格表示 | `api.exchangeRate`（`GET /api/exchange-rate`） | BTC/JPY 換算は表示専用 |

### 1.2 REST API（`src/api/server.js` が入口）

`/api/v1` 配下は原則 JWT 必須です。例外の公開パスは `src/api/routes/index.js` の
`isPublicPath` が正本で、登録・ログイン・トークン更新（`POST /users/register`、
`/users/login`、`/users/refresh`）、`/auth/*`、GET の GPU 閲覧
（`/gpus` と `/gpus/*`）、GET の評判・借り手プロフィール照会、
GET `/marketplace/stats` が認証なしで届きます。

| 機能 | 入口（メソッドとパス） | 実装モジュール | 備考 |
|---|---|---|---|
| GPU 一覧・詳細 | `GET /api/v1/gpus`、`GET /api/v1/gpus/:id` | `src/api/routes/gpu/index.js` | 一覧・詳細は未認証でも可 |
| 自分の GPU 一覧 | `GET /api/v1/gpus/my` | 同上 | 認証必須 |
| GPU 登録・一括登録・複製 | `POST /api/v1/gpus`、`POST /api/v1/gpus/bulk`、`POST /api/v1/gpus/:id/clone` | 同上 | clone は provider／admin |
| GPU 編集・削除 | `PUT /api/v1/gpus/:id`、`DELETE /api/v1/gpus/:id` | 同上 | |
| GPU レビュー一覧 | `GET /api/v1/gpus/:id/reviews` | 同上 | |
| 市場レート・履歴 | `GET /api/v1/gpus/:id/market-rate`、`GET /api/v1/gpus/:id/history` | 同上 | history は認証必須 |
| 価格見積もり | `GET /api/v1/gpus/:id/estimate` | 同上 | 表示・見積もり専用（課金なし） |
| 借り手適格性 | `GET /api/v1/gpus/:id/eligibility` | 同上、`src/services/renter-eligibility.js` | |
| スケジュール枠のブロック | `POST /api/v1/gpus/:id/block`、`DELETE /api/v1/gpus/:id/block/:blockId`、`GET /api/v1/gpus/:id/schedule` | 同上 | |
| 実機検出 | `GET /api/v1/gpus/system/detected`、`GET /api/v1/gpus/system/amd` | 同上、`src/core/gpu-detector-extended.js` | ロード可（実機情報は環境依存） |
| 使用量・ベンチマーク | `GET /api/v1/gpus/:id/usage`、`GET`/`POST /api/v1/gpus/:id/benchmark` | 同上 | 実 GPU 統計は nvidia-smi 前提、無い環境では null |
| 価格ウォッチ | `POST`/`DELETE`/`GET /api/v1/gpus/:id/watch`、一覧は `GET /api/v1/users/me/watches` | 同上、`src/db/json/WatchRepository.js` | |
| 注文一覧・統計・詳細 | `GET /api/v1/orders`、`GET /api/v1/orders/stats`、`GET /api/v1/orders/:id` | `src/api/routes/order/index.js` | |
| 注文作成 | `POST /api/v1/orders` | 同上 | 上限は §3 参照 |
| 注文の承諾・却下 | `POST /api/v1/orders/:id/accept`、`POST /api/v1/orders/:id/reject` | 同上 | accept はその GPU の提供者（または admin）のみ |
| マッチ・開始・停止 | `POST /api/v1/orders/:id/match`、`POST /api/v1/orders/:id/start`、`POST /api/v1/orders/:id/stop` | 同上 | start は借り手本人、状態が `matched` のときだけ。開始で割り当てと接続情報が発行される |
| ハートビート | `POST /api/v1/orders/:id/heartbeat` | 同上 | 画面は 60 秒間隔で自動送信 |
| 注文編集・取消 | `PUT /api/v1/orders/:id`、`DELETE /api/v1/orders/:id` | 同上 | 取消は `pending`／`matched` のみ |
| レビュー（双方向） | `POST /api/v1/orders/:id/review`、`POST /api/v1/orders/:id/renter-review` | 同上 | |
| 係争・裁定 | `POST /api/v1/orders/:id/dispute`、`POST /api/v1/orders/:id/dispute/resolve` | 同上 | 上限は §3 参照 |
| 登録・ログイン・更新・ログアウト | `POST /api/v1/users/register`、`POST /api/v1/users/login`、`POST /api/v1/users/refresh`、`POST /api/v1/users/logout` | `src/api/routes/user/index.js` | |
| 自分の情報・設定 | `GET`/`PUT`/`DELETE /api/v1/users/me`、`PUT /api/v1/users/me/password`、`PUT /api/v1/users/me/settings`、`GET /api/v1/users/me/activity` | 同上 | |
| エージェントトークン発行 | `POST /api/v1/users/me/agent-token` | 同上、`src/api/utils/tokens.js` | 既定 30 日（`AGENT_TOKEN_EXPIRES_IN`）。REST/GraphQL 認証には使えない |
| ユーザー参照・評判 | `GET /api/v1/users`、`GET /api/v1/users/:id`、`GET /api/v1/users/:id/reputation`、`GET /api/v1/users/:id/renter-profile` | 同上、`src/reputation/` | |
| ロール変更・ユーザー削除 | `PUT /api/v1/users/:id/role`、`DELETE /api/v1/users/:id` | 同上 | admin 系 |
| Google ログイン | `POST /api/v1/auth/google` | `src/api/routes/auth/google.js` | |
| マスター認証（OAuth／TOTP／メール） | `GET /master-auth/google`、`GET`/`POST /master-auth/totp`、`GET`/`POST /master-auth/mail` | `src/api/routes/master-auth.js` | Google OAuth は `.env` 設定時のみ有効 |
| 見積もり・ランキング・オークション | `POST /api/v1/marketplace/quote`、`POST /api/v1/marketplace/rank`、`POST /api/v1/marketplace/auction` | `src/api/routes/marketplace.js`、`src/marketplace/`（`marketplace-service.js`、`auction-engine.js`） | 価格は掲載情報の計算のみ |
| 本人確認ジョブ | `POST /api/v1/marketplace/verify`、`GET /api/v1/marketplace/stats`、管理側 `GET /api/v1/admin/verifications` | 同上、`src/verification/verification-service.js` | verify は admin のみ |
| 管理 | `POST /api/v1/admin/cache/purge`、`GET /api/v1/admin/stats`、`POST /api/v1/admin/expire-orders`、`GET /api/v1/system/info` | `src/api/routes/index.js` | いずれも admin 必須 |
| 通知設定 | `GET`/`POST /api/v1/notification-settings/:userId` | `src/api/notification-settings.js` | |
| SLA・異常 | `GET /api/sla`、`GET /api/anomalies` | `src/api/sla.js` | `/api/v1` ではなく `/api` 直下。anomalies は admin |
| 為替レート | `GET /api/exchange-rate`（`?fresh=true` で強制再取得） | `src/api/routes/exchange-rate.js`、`src/utils/exchange-rate.js` | 表示専用。キャッシュ 5 分 |
| 死活・メトリクス | `GET /health`、`GET /ready`、`GET /metrics`（Prometheus） | `src/api/server.js` | `/metrics` は認証必須（`METRICS_AUTH_TOKEN`。未設定の本番環境では 503） |
| GraphQL | `/graphql` | `src/api/graphql.js`（`setupGraphQL`） | 読込失敗時は無効化され REST は継続 |
| 未配線モジュール | （入口なし） | `src/api/webhook.js`、`src/api/sandbox-apikey.js` | どこからも require されておらず現行では無効 |

### 1.3 提供者エージェントと GPU への中継

| 機能 | 入口 | 識別子 | 備考 |
|---|---|---|---|
| エージェント接続（WebSocket） | `GET /api/v1/agent/connect` の Upgrade（サーバ起動時のみ attach） | `src/services/provider-agent-hub.js`、`src/services/ws-rfc6455.js` | 提供者から外向き接続。JWT（`type:'agent'`）で認証 |
| 提供者エージェント本体 | `node agent/provider-agent.js` | `agent/provider-agent.js` | 環境変数 `STRAWBERRY_SERVER_URL`／`STRAWBERRY_AGENT_TOKEN`／`STRAWBERRY_UPSTREAM_URL`。中継先は起動時に指定した origin のみ |
| セッションゲートウェイ（同一ホスト割り当て） | 割り当てごとに自動で立つ | `virtual-gpu-manager.js` の `setupNativeAccess`／`releaseNativeAccess` | endpoint とトークンを借り手へ渡す。`STRAWBERRY_NATIVE_UPSTREAM_URL` 設定時はそのローカル GPU サービスへ中継、未設定なら生存確認のみで計算パスは 502 |
| 経路の優先順位 | 自動 | ハブ＋ゲートウェイ | エージェント接続あり→エージェント経路、無し→ローカル中継、どちらも無し→理由つき 502 |
| スモーク確認 | `node scripts/smoke-provider-agent.js` | `scripts/smoke-provider-agent.js` | スタブ上流で一往復を確認 |

### 1.4 コアサービス（ガード付きシングルトン）

`src/core/services.js` が全て try/catch で読み込み、失敗時は `null`（無効化モード）に
フォールバックします。使うエンドポイントは未配線時に 503 を返します。

| サービス | モジュール | 実態 |
|---|---|---|
| 仮想 GPU 管理 | `virtual-gpu-manager.js`（リポジトリ直下） | ロード可。実機能は Docker／Kubernetes 実機が必要。native 経路（§1.3 のゲートウェイ）はこのモジュール内 |
| GPU 検出 | `src/core/gpu-detector-extended.js` | ロード可 |
| 死活監視 | `src/core/service-monitor.js` | |
| 価格エンジン | `src/core/market-pricing-engine.js`、`src/pricing/feature-pricer.js` | 掲載価格の計算（課金なし） |
| 評判 | `src/reputation/reputation-scorer.js`、`reputation-service.js`、`provider-uptime.js` | 貸し借りの品質担保として残置 |
| 本人確認（Proof-of-Compute 等） | `src/verification/verification-service.js`、`work-verifier.js`、`src/security/gpu-attestation-verifier.js` | |
| セキュリティ基盤 | `src/security/encryption.js`、`compliance.js`、`incident.js`、`merkle-anchor.js` | 監査証跡・改ざん検知 |
| SLA 稼働率トラッカー | サーバ起動時に自動開始 | `src/utils/sla-tracker.js` | 1 分間隔で `/health` を叩いて uptime を集計し、`GET /api/sla` へ供給 |
| 定期バックアップ | サーバ起動時に自動開始 | `src/core/backup-scheduler.js` | `BACKUP_INTERVAL_HOURS` 設定時のみ有効。対象は `data/*.json` |
| GPU 自動修復 | サーバ起動時に自動開始 | `src/gpu/gpu-auto-heal.js`（監視は `gpu-health-monitor.js`、`gpu-liveness-monitor.js`、`gpu-error-history.js`） | `GPU_AUTO_HEAL_INTERVAL_MS` 設定時かつ仮想 GPU マネージャがある場合のみ。連続プローブ失敗で再作成・再割当 |
| テレメトリ | サーバ起動時の先頭で読込 | `src/telemetry/instrumentation.js` | OpenTelemetry の自動計装 |
| データ層 | `src/db/json/*Repository.js`（`createJsonRepository.js`、`atomicWrite.js`） | 実際に稼働する永続化層は JSON ファイルのみ。Prisma は未配線 |
| デスクトップシェル | `npm run desktop`（`public/electron.js`、`public/preload.js`） | `ipcMain` は監査ログチャネルのみ。配布パッケージングは未配線 |

## 2. 核の流れ（最初の成功まで）

操作数は **コードと画面定義から数えた設計上の値** です。実機・実配備での
操作数の実測は未実施（未検証）で、実 GPU・実 Ollama での中継検証も未実施です
（スタブ上流での一往復はテストとスモークで固定済み）。

### 2.1 借り手: GPU を借りて接続先を受け取るまで

| # | 操作 | 識別子 |
|---|---|---|
| 1 | サーバの画面を開く（マーケットが表示される） | `#/market`、`pages/market.js` |
| 2 | 「登録」へ進み、名前・メール・パスワード・役割を入れて送信 | `#/register`、`api.register` |
| 3 | ログインする | `#/login`、`api.login` |
| 4 | マーケットで GPU を選び詳細を開く | `#/gpus/:id` |
| 5 | 「借りる」モーダルで時間を指定して注文を確定 | `rent-modal.js`、`api.createOrder`（`POST /api/v1/orders`） |
| 6 | （提供者側の操作）提供者が注文を承諾する | `api.acceptOrder`。状態が `pending` → `matched` |
| 7 | 注文詳細で「開始」を押す | `api.startOrder`。状態が `matched` → `active` になり割り当てが作られる |
| 8 | 注文詳細に表示された endpoint とセッショントークンを受け取る | `pages/order-detail.js` が `order.allocationDetails.accessInfo`（`endpoint` と `credentials.token`）を表示 |
| 9 | endpoint へトークン付きでリクエストし、提供者の GPU サービスの応答を得る（＝最初の成功） | ゲートウェイ→ハブ→エージェント→提供者のローカル GPU サービス |
| 10 | 終わったら「停止」を押す | `api.stopOrder`。ゲートウェイは閉じられる |

借り手の画面操作は 1〜5、7、8、10 の 8 操作（6 は提供者、9 は API 利用）。
稼働中は画面が 60 秒間隔でハートビートを送り続けます（自動処理、操作に数えません）。

### 2.2 提供者: GPU を掲載して貸せる状態にするまで

| # | 操作 | 識別子 |
|---|---|---|
| 1 | アカウントを登録し、役割を提供者にする | `#/register` |
| 2 | ログインする | `#/login` |
| 3 | 「GPU登録」で自分の GPU を掲載する | `#/gpus/new`、`api.createGpu` |
| 4 | マイ GPU で「エージェント起動コマンドを発行」を押す | `#/my-gpus`、`api.issueAgentToken` |
| 5 | 自分のマシンで GPU サービス（例: Ollama）を起動する | `STRAWBERRY_UPSTREAM_URL` の指す先 |
| 6 | 表示されたコマンドを Strawberry のフォルダで実行し、エージェントを起動する（＝貸せる状態） | `node agent/provider-agent.js` |

### 2.3 運営者: サーバを立てるまで

正規手順は [`docs/SELFHOST.md`](./docs/SELFHOST.md)（入口は `docker/docker-compose.yml`）。
`.env` で `JWT_SECRET`（32 文字以上）・`SESSION_SECRET`（16 文字以上）・
`ENCRYPTION_KEY`（16 文字以上）を推測不能な値に変えてから起動します。
Docker を使わない場合は Node.js 20 以上で `npm ci` → `NODE_ENV=production npm start`、
画面は `http://localhost:3000` です。

## 3. 上限と定数（実効値）

| 項目 | 値 | 根拠（識別子） | 備考 |
|---|---|---|---|
| 同時進行できる注文（同一 GPU・同一利用者） | 5 件 | `MAX_PENDING_ORDERS_PER_USER_GPU = 5`（`src/api/routes/order/index.js`） | 状態 `pending`／`matched`／`active` が対象（`BLOCKING_ORDER_STATUSES`） |
| 同時進行できる注文（全体・同一利用者） | 既定 50 件 | `MAX_PENDING_ORDERS_PER_USER`（環境変数、既定 50） | |
| 注文作成レート | 10 件／1 分／利用者 | `ORDER_CREATE_RATE_LIMIT`（環境変数、既定 10）、窓は 60 秒 | |
| 注文の予約可能期間 | 既定 90 日先まで | `MAX_ORDER_SCHEDULE_AHEAD_DAYS`（環境変数、既定 90） | |
| 未承諾注文の失効 | 既定 30 分 | `ORDER_PENDING_TIMEOUT_MINUTES`（既定 30、`src/utils/order-expiry.js`） | |
| マッチ後・未開始の失効 | 既定 60 分 | `DEFAULT_MATCHED_TIMEOUT_MINUTES = 60` | |
| 係争の申立期間 | 既定 7 日 | `DEFAULT_DISPUTE_TIMEOUT_DAYS = 7` | |
| 未解決の係争（同一利用者） | 既定 3 件まで | `MAX_OPEN_DISPUTES_PER_USER`（環境変数、既定 3） | |
| 係争の却下率による制限 | 解決済み係争で却下率が既定 0.67 以上だと新規申立を制限 | `MAX_DENIED_DISPUTE_RATE`（環境変数、既定 0.67） | 最小の解決済み件数の条件あり（コード参照） |
| ハートビート送信間隔（画面） | 60 秒 | `HEARTBEAT_MS`（`public/js/pages/order-detail.js`） | |
| SLA の提供者ハートビート監視 | 既定 5 分 | `SLA_PROVIDER_HEARTBEAT_TIMEOUT_MS`（既定 `5 * 60 * 1000`） | |
| 中継トンネルのサイズ上限 | 15 MB（要求・応答とも） | `MAX_BODY_BYTES`（`agent/provider-agent.js`、ゲートウェイ側の収集上限と一致） | バッファリング方式でストリーミングなし |
| WebSocket メッセージ上限 | 16 MB | `DEFAULT_MAX_MESSAGE_BYTES`（`src/services/ws-rfc6455.js`） | base64 化された HTTP ボディ用 |
| エージェント再接続バックオフ | 初期 1 秒、倍々、上限 30 秒 | `agent/provider-agent.js` | トークンが 401 で拒否された場合だけ終了コード 1 で停止 |
| アクセストークン（JWT） | 既定 1 時間 | `JWT_EXPIRES_IN`（既定 `1h`、`src/api/utils/tokens.js`） | |
| エージェントトークン | 既定 30 日 | `AGENT_TOKEN_EXPIRES_IN`（既定 `30d`） | 中継接続専用 |
| 為替レートキャッシュ | 5 分 | `CACHE_MS`（`src/utils/exchange-rate.js`） | |
| API ボディ上限 | 1 MB | `express.json({ limit: '1mb' })`（`src/api/server.js`） | |
| 注文一覧の失効スイープ | プロセス全体で 30 秒に 1 回まで | `SWEEP_THROTTLE_MS`（テスト時は 0） | |

## 4. 確かめ方

- **テスト全走**: `npm test`（Jest、`--forceExit`）。地図の追加前後で件数が
  減っていないことを確認する。個別の裏取りは該当テスト（例: 中継の一往復は
  `tests/api/provider-agent-flow.test.js`、native ゲートウェイは
  `tests/gpu/vgpu-native-session.test.js`、注文の全体上限は
  `tests/api/order-global-cap.test.js`）を当たる。
- **起動確認**: `npm start` → `http://localhost:3000` でマーケット画面、
  `GET /health`、`GET /metrics`、`/swagger.html` が応答すること。
- **中継のスモーク**: `node scripts/smoke-provider-agent.js`（スタブ上流で一往復）。
- **操作数の数え直し**: §2 の表は `public/js/app.js` のルート定義と
  `public/js/pages/` の各画面、`public/js/api.js` の関数対応で数え直す。
  実機での実測値が取れたら、設計上の値と書き分けて追記する。
- **上限値の数え直し**: §3 の各行は「根拠」列の識別子を grep して現行値を
  確認する。環境変数で変わる値は既定値を正とする。
