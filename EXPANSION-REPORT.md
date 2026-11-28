# Strawberry 拡大 Wave 4 実験レポート

- 実行日: 2026-11-29
- 対象 worktree: `/home/hatch/workspace/tmp-work/strawberry-exp-work`
- ベースコミット: `009a97d` (`origin/main` 先端)
- 作業ブランチ: `exp/strawberry`

## 1. ベースライン（pristine main）

`npm ci` 後、ベースラインとして `npm test -- --runInBand=false` を実行した。結果は赤だった。

```text
Test Suites: 1 failed, 2 skipped, 219 passed, 220 of 222 total
Tests:       1 failed, 3 skipped, 1727 passed, 1731 total
Time:        391.541 s
```

失敗は 1 件だけだった。

```text
API Integration › Notification settings CRUD › SSRF: public webhook URL is accepted (#79)
Expected: 200
Received: 400
```

単独再現も確認した（変更前: 1 failed / 231 skipped / 232 total）。

## 2. 原因の実測

失敗していた入力は `https://hooks.example.com/webhook/abc123` だった。実行環境の DNS で実測すると、次の結果だった。

```text
hooks.example.com -> 198.18.40.29
example.com       -> 198.18.40.30
```

198.18.0.0/15 はベンチマーク用途の予約レンジであり、Strawberry の SSRF ガードはこれを明示的に private/reserved として拒否する仕様である。実際、`tests/utils/ssrf-guard.test.js` は `198.18.0.1` を「benchmark」として拒否対象に固定している。したがって、この環境ではアプリケーション本体が仕様通り 400 を返していた。

一方で、FQDN が公開アドレスへ解決される場合の登録受け入れは、`tests/api/notification-settings-ssrf.test.js` の `accepts a hostname that resolves to a public address` が決定的に検証していた。すなわち baseline の統合テストだけが外部 DNS 環境へ依存しており、この実行環境では仕様と矛盾する入力になっていた。

## 3. 反復で得た視点

- 「なぜ仕様側が正しいと言えるか」: SSRF ガードの単体テストが 198.18/15 を予約アドレスとして拒否することを明示しており、本体の 400 は設計どおりだった。公開ホスト名の受け入れは別の決定的テストで既に固定されていた。
- 「反証は何か」: この実行環境の DNS は 198.18/15 を中継用途に使っているように見える。しかし 198.18/15 は globally routable ではなく、これを公開アドレス扱いへ変えると SSRF 防止仕様そのものを弱めるため、本体修正の根拠にはならない。
- 「やめたら何が起きるか」: テストを外部 DNS 依存のまま残すと、DNS リゾルバの実装差だけで main が赤くなる。逆に予約レンジを受け入れると、内部/ベンチマークネットワークへの webhook 登録を許してしまう。
- 欠陥チェックリスト側では、永続化ファイル権限に次回候補となり得る実測（`umask 022` で `atomicWriteJSON` 生成ファイルが `0644` になる）も見えた。ただし baseline が赤だったため、指示どおり「緑へ戻す」1件に限定し、今回は実装しなかった。

## 4. 選んだ最優先項目と変更内容

最優先項目は、baseline の赤を解消することだった。製品コードは仕様どおりだったため、テストを弱めずに入力を精密化した。

変更ファイル: `tests/api.integration.test.js`

```diff
- .send({ genericWebhook: 'https://hooks.example.com/webhook/abc123' });
+ .send({ genericWebhook: 'https://93.184.216.34/webhook/abc123' });
```

`93.184.216.34` は SSRF ガードの単体テストでも「ordinary public IPv4」として使われているアドレスである。この変更は assertion 削除・skip・mock 追加ではない。検証している不変条件「公開 webhook 登録先は受け入れる」を維持したまま、外部 DNS の偶然に依存しない入力へ置き換えた。FQDN の DNS 解決経路は既存の専用テストが引き続き担保する。

## 5. 変更後の検証

### 対象テスト

```text
npx jest tests/api.integration.test.js -t 'SSRF: public webhook URL is accepted' --runInBand --forceExit
Test Suites: 1 passed, 1 total
Tests:       231 skipped, 1 passed, 232 total
```

### SSRF 関連テスト

```text
npx jest tests/api/notification-settings-ssrf.test.js tests/utils/ssrf-guard.test.js --runInBand --forceExit
Test Suites: 2 passed, 2 total
Tests:       24 passed, 24 total
```

### 全テスト

```text
npm test
Test Suites: 2 skipped, 220 passed, 220 of 222 total
Tests:       3 skipped, 1728 passed, 1731 total
Time:        180.17 s
```

### lint

```text
npm run lint
lint-syntax: 414 files checked, 0 failed
```

## 6. 未検証項目

- Playwright E2E (`npm run test:e2e`) は実行していない。
- Docker/Kubernetes/実 GPU (`nvidia-smi`) 環境での動作は未検証。
- 永続化ファイル権限（`atomicWriteJSON` が umask 依存で `0644` になり得る件）は実測済みだが、baseline 赤の解消を優先する今回の 1 件には含めず未実装。
- JSON 永続化層の複数プロセス同時書き込み（read-modify-write lost update）は既知の設計上限として未検証。
