# REPORT-wave5-strawberry2

- branch: `lane/wave5-strawberry2`
- base: `main` `355e149e71fdbabf45fae05939db9523a67a8b50`
- push: `origin/lane/wave5-strawberry2` 済み（PR は作成していない）
- 補足: 作業中に `origin/main` は `071ef5f0912a185a42d1e21e597b16b7d0399451`（wave5-strawberry1 の sandbox APIキー修正のマージ）へ進んだ。ただし `src/utils/user-notify.js` と `tests/utils/user-notify.test.js` は `355e149` と `071ef5f` で同一であり、本レーンの probe・修正対象の前提は変わらない。ブランチは指示どおり `355e149` ベースのままにしている。

## 修正前の再現実測（main 355e149）

`STRAWBERRY_DATA_DIR` を一時ディレクトリへ向け、`notification-settings.json` に壊れた形を書いて `loadAllSettings` / `notifyUser` を呼んだ。外部通知を出さないため、probe プロセス内では `notifier.sendNotification` だけをメモリ上で stub した（本体ファイルは書き換えていない）。修正前の実測出力:

```text
null root: load=object:null; notifyUser=TypeError: Cannot read properties of null (reading 'u1')
array root: load=array; notifyUser=returned 0
string root: load=string:"abc"; notifyUser=returned 0
number root: load=number:42; notifyUser=returned 0
object root with one malformed user plus healthy user: load=object:{"broken":null,"good":{"lineToken":"probe-token"}}; notifyUser=returned 1
```

したがって、仮説のうち少なくとも次は現行 main に実在した。

- ルート JSON `null` 1値で `notifyUser` が TypeError を投げる（P-13(a)）。`notifyUser` は注文作成・状態遷移など複数経路から呼ばれており、例えば注文作成経路では局所 try/catch の外で呼ばれている。
- 配列・文字列・数値ルートはオブジェクト root として検証されず、生の型のままキャッシュされる。実害上は全ユーザー分の設定を持たない値として黙って no-op 化する（P-13(b)）。
- 「1ユーザーの壊れた設定が他ユーザーの通知を止める」方は、少なくとも `broken: null` と健全な `good` が同居する probe では再現しなかった。`good` の通知解決は `1` を返した。`notifyUser` は対象ユーザーキーだけを参照し、`resolveChannels` も非オブジェクト設定を `[]` へ落とすため、単独ユーザーの `null` 設定が他ユーザーを止める経路は見えなかった。

また、回帰テストを先に追加した状態の修正前実行では、追加した6件がすべて失敗した:

```text
Tests:       6 failed, 11 passed, 17 total
```

## 修正内容

- `src/utils/user-notify.js`
  - `loadAllSettings` で JSON parse 後にルート形を確認し、`null`・配列・プリミティブを空オブジェクトへ正規化するようにした。プレーンなユーザーIDマップだけをキャッシュする。
  - 失敗時の意味は既存の「構文的に壊れた JSON は `{}`」と同じで、通知送信側は落ちずに no-op になる。有効なオブジェクトルートの読み込み・stat キャッシュ・通知送信条件は変更していない。
- `tests/utils/user-notify.test.js`
  - ルート `null`・配列・文字列・数値・真偽値が `{}` に正規化されることを追加。
  - ルート `null` でも `notifyUser` が throw せず `0` を返すことを追加。
  - 既存テストの削除・skip・assertion 弱体化はしていない。

APIキー読み取り経路、通知の送信動作そのもの、金銭まわり、README の看板には触れていない。

## 修正後の実測

同じ probe の修正後出力:

```text
null root: load=object:{}; notifyUser=returned 0
array root: load=object:{}; notifyUser=returned 0
string root: load=object:{}; notifyUser=returned 0
number root: load=object:{}; notifyUser=returned 0
object root with one malformed user plus healthy user: load=object:{"broken":null,"good":{"lineToken":"probe-token"}}; notifyUser=returned 1
```

## テスト結果

対象テスト（最終コードで再実行）:

```sh
npx jest tests/utils/user-notify.test.js --runInBand --forceExit
```

```text
Test Suites: 1 passed, 1 total
Tests:       17 passed, 17 total
```

対象ファイルの実行時テスト件数は base の11件から17件へ増えた（+6）。テスト削除はない。

最初の全体実行で失敗した既存の時間依存テストは、単独では合格した:

```sh
npx jest tests/services/provider-agent-durable.test.js --runInBand --forceExit
```

```text
Test Suites: 1 passed, 1 total
Tests:       5 passed, 5 total
```

構文 lint（最終コードで再実行）:

```sh
npm run lint
```

```text
lint-syntax: 414 files checked, 0 failed
```

全体テスト（最終実行）:

```sh
npm test
```

```text
Test Suites: 2 skipped, 220 passed, 220 of 222 total
Tests:       3 skipped, 1751 passed, 1754 total
Snapshots:   0 total
Time:        246.229 s, estimated 337 s
Ran all test suites.
```

途中経過の記録: 最初の `npm test` は `tests/services/provider-agent-durable.test.js` の1件だけが失敗し、`Tests: 1 failed, 3 skipped, 1750 passed, 1754 total` だった。失敗内容は `JWT_EXPIRES_IN=1s` のアクセストークンで agent token を発行する既存テストが 401 を受け取るもので、今回変更した通知設定経路とは無関係。単独実行では5/5が合格し、2回目の全体実行では上記のとおり全件 PASS した。

`git diff --check` も合格。

## 残存する前提・観測

- 通知送信側の fallback は従来の破損 JSON と同じく「空設定として no-op」である。壊れたファイルを自動修復したり、API 経由で上書き修復したりする挙動は追加していない。管理 API 側の `loadSettings` は既に非オブジェクトルートを throw して fail-closed になり、壊れたファイルを全ユーザー消去で上書きしない構えなので、今回の送信側正規化とは役割が異なる。
- 配列・プリミティブルートを生の型のままキャッシュする状態は解消した。`null` ルートで `notifyUser` が呼び出し元へ TypeError を返す状態も解消した。
- `broken: null` の単独ユーザー設定が他ユーザーの通知を止める事象は probe では確認できなかった。今回は要素形ガードまでは追加していない。

## ループへの還元

### (1) 分類

**P-01 / P-04 / P-13(a)(b)**。

- P-01: 同じ `notification-settings.json` に管理 API の `loadSettings` と通知配送の `loadAllSettings` という2経路があり、管理 API 側にはルート形ガードがあったが、配送側にはなかった。
- P-04: 永続化 JSON のルート形を配送側読み込み入口で検証せず信用していた。
- P-13(a): `null` ルート1値で通知経路が TypeError になった。
- P-13(b): 配列・文字列・数値ルートが生の型のままキャッシュされ、全ユーザー通知の黙った no-op 化につながっていた。

### (2) 再発点検

過去の fixed は現行 main に残っている。確認時点の `origin/main` は `071ef5f` で、wave5-strawberry1 の修正もマージ済みに進んでいた。

- `de6b449`（sandbox APIキー配列ルート／要素ガード）、`e5fd75d`（sla load 正規化）、`6b51c31`（json repo 要素ガード）、`4201753`（sla API 応答正規化）、`c2d0574`（token denylist ルート形ガード）はいずれも `origin/main` の祖先にある。
- `origin/main:src/api/sandbox-apikey.js` には `sandbox-apikeys.json root must be a JSON array` のガードと、非オブジェクト要素を filter する処理が残っている。
- 作業ブランチ側でも `e5fd75d` / `6b51c31` / `4201753` / `c2d0574` が HEAD ancestry にあり、`src/utils/sla-tracker.js`、`src/db/json/createJsonRepository.js`、`src/api/sla.js`、`src/api/middleware/token-denylist.js` の各ガードを確認した。
- 最終 `npm test` はこれらを含む全件で PASS し、テスト件数は減っていない（対象ファイルは +6）。

### (3) 次の種

`next_focus` 候補: **`gpu-error-history loadHistory` のルート形ガード**。

`src/gpu/gpu-error-history.js` は `logs/gpu-error-history.json` を `JSON.parse` した値を形検証なしで使っている。ルートが `null` なら `recordGpuError` 内の `history[gpuId]` アクセスが TypeError になり、配列ルートなら GPU ID をプロパティとして代入できても `JSON.stringify` では非 index プロパティが落ちて履歴が黙って消える可能性がある。`gpu-health-monitor` / `gpu-liveness-monitor` は `recordGpuError` を `await` しているため、次レーンは null・array・string root の P-13 probe から始めるとよい。関連候補として、`src/utils/anomaly-detector.js` の `anomaly-history.json` も非配列ルートで `history.push` が止まる同型に見える。
