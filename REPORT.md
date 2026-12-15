# REPORT — strawberry-env-number-reach

状態: 完了

## 要約

生の `Number(process.env.X)` を全件列挙したところ、リポジトリ内の候補は 9 件だった。4 件はプロバイダ向け GPU 自動登録 CLI `gpu_lending_setup_auto_register.js`、5 件はレートリミット回帰テスト `tests/security/probe64-order-create-rate-limit.test.js` の oracle だった。

判定結果:

- GPU 自動登録 CLI の 4 件は到達可能だった。非数値・`NaN` は警告なく既定スペックへ落ち、利用者の typo が見えないまま誤った公開スペックで登録され得た。負値・過大値・`Infinity` も payload へ入った（`Infinity` は JSON 化で `null`）。API 側 Joi は負値・過大値・`null` を拒否するため永続化は防げるが、CLI 側ではネットワーク往復後の 400 になり、parse 系不正だけが静黙フォールバックする一貫性のない契約だった。既存の是正済み env 読み取りと同じく、未設定・空文字は既定値、不正値は警告して既定値へフォールバックする契約へ揃えた。範囲は受け入れ先 API の Joi スキーマと同じ下限・上限を使う。
- probe64 の 5 件はテスト実行環境から到達可能だった。製品側は既に `_resolvePositiveIntEnv` で不正値を既定 10 へ倒すが、テスト oracle だけが生の `Number(...) || 10` で再解釈していた。`ORDER_CREATE_RATE_LIMIT=-5` を実際に指定して実行すると、製品側は正しく既定 10 で動いているのに oracle が `-5` を使い、6 件中 4 件が false failure になった。実害（CI/テスト信号の破損）があるため oracle を同じ resolver へ揃えた。
- 修正後、JS ソース/テスト中の生の `Number(process.env.X)` 呼び出しは残っていない（残る 1 件は `tests/api/order-limits.test.js` の説明コメントのみ）。

## 列挙方法

- `rg 'Number\s*\(\s*process\.env\.[A-Za-z0-9_]+'` で全リポジトリを検索。
- あわせて `Number\s*\(\s*process\.env`、`parseInt\s*\(\s*process\.env`、`parseFloat\s*\(\s*process\.env`、`+process.env` の近傍パターンを確認し、本レーン対象の生 `Number(process.env.X)` は上記 9 件で閉じることを確認した。
- `process.env.X` を直接読むが既に finite/integer/range 検証済みの読み取りは候補に含めなかった。

## 候補一覧と到達可能性判定

| # | 修正前の箇所 | env | 到達可能性と実測挙動 | 判定・処置 |
|---|---|---|---|---|
| 1 | `gpu_lending_setup_auto_register.js:96` | `GPU_MEMORY_GB` | 到達可能。`node gpu_lending_setup_auto_register.js` は GPU 検出後に payload へ入る。検出と POST を preload harness でモックして実測: `abc` / 空文字 / `NaN` は警告なく `8`、`-8` は `-8`、`999999` は `999999` が payload へ入った。Joi 実測では `-8`・`999999`・`null` は reject。 | 実害あり。parse 系不正が警告なくダミー既定スペックで登録され得る。API スキーマ `[1, 8192]` で検証し、不正値は warn + 既定 `8` へ是正。 |
| 2 | `gpu_lending_setup_auto_register.js:97` | `GPU_CLOCK_MHZ` | 到達可能。同じ payload 経路。`GPU_CLOCK_MHZ=-1` は `-1` が送信された。Joi 実測では `99`・`-1`・`20001` は reject。parse 系不正は警告なく `1500` へ落ちる。 | 実害あり。API スキーマ `[100, 20000]` で検証し、warn + 既定 `1500` へ是正。 |
| 3 | `gpu_lending_setup_auto_register.js:98` | `GPU_POWER_WATT` | 到達可能。`GPU_POWER_WATT=Infinity` はオブジェクト上 `Infinity` になり、JSON 化では `null` になることを実測。Joi は `null`・負値・`20001` を reject。parse 系不正は警告なく `120` へ落ちる。 | 実害あり。API スキーマ `[1, 20000]` で検証し、warn + 既定 `120` へ是正。 |
| 4 | `gpu_lending_setup_auto_register.js:99` | `GPU_PRICE_PER_HOUR` | 到達可能。`GPU_PRICE_PER_HOUR=-0.5` は `-0.5` が送信された。Joi 実測では `-0.5`・`0.000001`・`1000001`・`null` は reject。`NaN` は警告なく `0.10` へ落ちる。 | 実害あり。API スキーマ `[0.00001, 1000000]` で検証し、warn + 既定 `0.10` へ是正。 |
| 5 | `tests/security/probe64-order-create-rate-limit.test.js:84` | `ORDER_CREATE_RATE_LIMIT` | 到達可能（テストプロセスの env）。`-5` で raw oracle は `-5`、製品側 resolver は `10` と実測。同じ env で suite を実行すると 6 件中 4 件が false failure。 | 実害あり。oracle を `_resolvePositiveIntEnv` へ是正。 |
| 6 | 同:104 | `ORDER_CREATE_RATE_LIMIT` | #5 と同じ oracle 不一致により、429 到達判定ループが `-5` で 0 回になり false failure。 | 実害あり。#5 と同じく是正。 |
| 7 | 同:122 | `ORDER_CREATE_RATE_LIMIT` | #5 と同じく、既定 10 へ倒れた製品側と oracle の回数がずれ false failure。 | 実害あり。#5 と同じく是正。 |
| 8 | 同:146 | `ORDER_CREATE_RATE_LIMIT` | #5 と同じ oracle 不一致。該当テストは偶発的に pass することがあっても oracle は不正。 | 実害あり。#5 と同じく是正。 |
| 9 | 同:171 | `ORDER_CREATE_RATE_LIMIT` | #5 と同じく、ユーザー A を cap へ到達させる回数が製品側とずれ false failure。 | 実害あり。#5 と同じく是正。 |

補足: `ORDER_CREATE_RATE_LIMIT` の過大な正整数（例 `1000000`）は、現行の製品契約でも「正の整数」として受理される。raw reader と corrected reader の差ではないため、本レーンでは意味論を変えず上限も追加しなかった。

## 実施した是正

### `gpu_lending_setup_auto_register.js`

- `GPU_NUMERIC_ENV` に 4 変数の既定値・下限・上限を定義。
- `_resolveGpuNumberEnv` を追加: 未設定・空文字は既定値、非有限数・下限未満・上限超過は `console.warn` して既定値、範囲内の有限数はそのまま受理。
- payload 組み立てを `_buildGpuInfo` へ分離し、4 フィールドが必ずこの resolver を通るようにした。
- 下限・上限は `src/utils/validator.js` の `schemas.gpu.register` と同じ範囲に合わせた。小数は Joi が拒否しないため整数化していない（意味論を変えない）。

修正後 harness 実測例:

- `GPU_MEMORY_GB=abc` → 警告 `Invalid GPU_MEMORY_GB="abc"...using default 8`、payload `memoryGB: 8`
- `GPU_MEMORY_GB=-8` → 警告、payload `memoryGB: 8`
- `GPU_MEMORY_GB=999999` → 警告、payload `memoryGB: 8`
- `GPU_POWER_WATT=Infinity` → 警告、payload `powerWatt: 120`
- `GPU_PRICE_PER_HOUR=-0.5` → 警告、payload `pricePerHour: 0.1`
- 正常値 `24/1700/350/0.5` → 警告なしでそのまま payload へ入る

### `tests/security/probe64-order-create-rate-limit.test.js`

- 5 件の `Number(process.env.ORDER_CREATE_RATE_LIMIT) || 10` を `orderRouter._resolvePositiveIntEnv('ORDER_CREATE_RATE_LIMIT', 10)` へ変更。
- これはテスト弱体化ではない。レートリミット本体の期待回数は変えず、製品側と同じ env 契約で oracle を計算するようにした。resolver 自体の負値・小数・非数値に対する既存テストは `tests/api/order-limits.test.js` に残っている。

### テスト追加

- `tests/scripts/gpu-lending-setup-auto-register.test.js` を追加。
- 未設定・空文字、範囲内正常値、非数値・`NaN`・`Infinity`・負値・過大値、変数ごとの下限・上限を検証する。

### 全走を阻害した既存フレークのテスト内修正（本レーン本体とは独立）

- 初回 `npm test` では `tests/security/probe61-price-watch.test.js` の 2 テストが 30 秒 timeout になった。原因はテスト setup が cap 用 200/199 件の watch を `WatchRepository.create` で 1 件ずつ永続化し、JSON 全体書き込みが O(n²) になることだった。単独実行でも 17.8 秒・15.9 秒かかり、並列全走では timeout した。
- 同テストの setup だけを、既存行へ必要件数を 1 回の atomic write で追加する形へ変更した。cap 本体の HTTP 操作と assertion は変更していない。単独実行で同じ 47 tests が pass し、対象 2 テストは 0.65 秒・0.98 秒になった。

## 検証結果

### 実測済み

- 構文 lint: `npm run lint` → **418 files checked, 0 failed**
- 対象テスト: `npx jest tests/scripts/gpu-lending-setup-auto-register.test.js tests/api/order-limits.test.js tests/security/probe64-order-create-rate-limit.test.js --runInBand --forceExit` → **3 suites / 24 tests 全件合格**
- 不正 env あり回帰: `ORDER_CREATE_RATE_LIMIT=-5 npx jest tests/security/probe64-order-create-rate-limit.test.js --runInBand --forceExit` → **1 suite / 6 tests 全件合格**
  - 修正前は同コマンドで **4 failed / 2 passed / 6 total** だった
- env drift: `node scripts/report-env-drift.js --strict` → exit 0（undocumented env なし。`MONITOR_LOG_PATH` は既存の info のみ）
- 全テスト（1回目）: **1 failed / 2 skipped / 223 passed suites、2 failed / 3 skipped / 1916 passed / 1921 total tests**。失敗は上記 probe61 の setup timeout 2 件で、今回の env 変更とは無関係。
- probe61 単独（setup 修正後）: **1 suite / 47 tests 全件合格**
- 全テスト（2回目・最終）: **224 passed / 2 skipped / 226 total suites、1918 passed / 3 skipped / 1921 total tests**（181.708 秒）。失敗 0。

### docs 同期

- 新規スイート追加に伴い、`ARCHITECTURE.md` の実行サマリと `docs/PRODUCT_ANALYSIS.md` / `docs/SPECIFICATION.md` のスイート数・近似テスト数を同期した。製品仕様・既定値・看板の記述は変更していない。
- テスト数 drift 検出: `node scripts/report-test-counts.js --strict` → drift 0（docs は 226 suites・約1759 tests へ同期。`ARCHITECTURE.md` は実実行サマリ 1918/1921 へ同期）

## 未検証事項

- 実 GPU 搭載マシンでの `lspci` / `wmic` 検出、および実サーバへの POST は行っていない。GPU 検出と axios POST は preload harness でモックし、payload 契約を実測した。サーバ側境界は Joi スキーマへ直接入力して実測した。
- Windows / macOS での GPU 検出は未検証。
- Playwright e2e (`npm run test:e2e`) は対象外として実行していない。
- probe61 の timeout が base main 単体でも再現するかは個別には検証していない。失敗箇所は cap 用 fixture の永続化方式で、env 変更と独立しているため本レーン差分起因ではないと判断した。

## ループへの還元

- 生の `Number(env) || default` は `NaN` 系だけを隠し、負値・`Infinity`・範囲外は素通りする。判定は「parse できるか」ではなく、消費側契約（整数か、正か、率か、タイマー上限か、API schema の min/max か）で行う必要がある。
- テスト oracle が env を独立に再解釈していると、製品側を硬化してもテスト側が旧契約のまま false failure を起こす。env 依存テストは製品側と同じ resolver（または公開された解決済み値）を使うべき。
- 到達可能性監査は `src/` と `scripts/` だけでは不十分で、ルート直下の運用 CLI と tests の oracle も対象に入れる必要がある。今回の 9 件はその両方にだけ残っていた。

## 選ばなかった案と理由

- **CLI を触らない案**: 負値・過大値は API の Joi が拒否するため一見安全だが、非数値・`NaN` は警告なく既定スペックへ落ち、typo を見えないまま誤スペック登録へ進める。不採用。
- **CLI で fail-fast する案**: 一発 CLI では魅力的だが、レーン指定の既存契約（未設定・空文字は既定値、不正値は警告して既定値）と異なる。既定値自体はこのツールの意図されたサンプル動作なので不採用。
- **`ORDER_CREATE_RATE_LIMIT` に上限を追加する案**: 過大な正整数を無効化するのは env の意味論変更であり、レーンの対象外。不採用。
- **probe64 の oracle を raw のまま残す案**: `ORDER_CREATE_RATE_LIMIT=-5` で false failure を実測済み。不採用。
