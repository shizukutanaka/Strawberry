# REPORT: typeof number だけで採用する JSON 読み込み経路の 1e999 probe

## ブランチと対象コミット

- ブランチ: `lane/strawberry-1e999-probe`
- 監査対象コードの先端（REPORT 作成前の worktree HEAD）: `deab583cd4359329dcfb91825be218f1e918561b`
- 製品コード・テストコードの変更: なし。本レーンの差分はこの REPORT と `LANE-CHECKPOINT.md` のみ。

REPORT 自身を含む記録コミットの hash は自己参照になるため、ここでは監査対象コード側の先端を記す。製品コード変更がないため、記録コミット後も監査対象コードはこの hash の内容と同一である。

`1e999` は JSON として合法だが、JS では `Infinity` になることを最初に実測した:

```text
parse { x: Infinity, y: -Infinity, xIsInfinity: true, yIsNegInfinity: true }
```

## 結論

grep で列挙した `typeof number` 採用箇所のうち、永続化 JSON から `1e999` が実際に届く未修正経路は存在したが、調べた範囲ではいずれも:

1. 数値計算・認可・割当・順位付けへ使われない表示/受け渡しだけ、または
2. 到達後の算術で fail-closed（検証失敗）になる、または
3. 既存の wave 335/347 の有限性ガードで既に無効化される、または
4. 判断保留 3 件の領域だった。

このため **有害な非保留経路への到達は見つからず、製品コードは修正しなかった**。既存の振る舞いを固定するだけのテスト追加も行わなかった（表示専用の Infinity 受け渡しを仕様化してしまうため）。判断保留領域 `/api/sla` については実測だけを下表へ記録し、修正していない。

## 検証の入口と基点

FEATURE-MAP.md の「確かめ方」に従い、基点で次を実行した。

```text
npx jest --runInBand --forceExit
exit: 0
Test Suites: 2 skipped, 228 passed, 228 of 230 total
Tests:       3 skipped, 2007 passed, 2010 total
Snapshots:   0 total
Time:        427.675 s
```

棚卸しの起点は次の grep（`src/`, `agent/`, `virtual-gpu-manager.js`）である。

```text
rg -n "typeof" src agent virtual-gpu-manager.js
```

このうち `typeof <value> === 'number'` で採用し、近傍に `Number.isFinite` / 範囲チェックがないものを候補化し、JSON の出所（永続化ファイル・外部 API・WS・メモリ・内部引数）ごとに分けた。

## 到達表

「到達」は `1e999` を含む JSON を `JSON.parse` した値が、その経路の数値採用箇所へ届くことを意味する。実測は pristine（製品コード未変更）で行った。

| # | 経路 / grep 位置 | JSON ソース | 1e999 の到達可否 | 到達先で起きること（実測/確認） | 判断 |
|---|---|---|---|---|---|
| 1 | `src/verification/work-verifier.js:59` `outputsMatch` → `verification-service.finalize` | `verifications.json` の `primaryOutput` / `replicaOutputs` | **到達する** | `primaryOutput=1e999, replicaOutputs=[1e999]` を直接 seed して finalize したところ `verdict:'failed', verified:false, suspectedZeroLoad:false`。`Infinity - Infinity = NaN` なので一致扱いにならない。`outputsMatch(Infinity,Infinity)=false`、`outputsMatch(-Infinity,-Infinity)=false`、3出力 `[Infinity,Infinity,1]` の ternary consensus も `agreed:false`。 | **修正しない**。Infinity は検証通過を助けず fail-closed。有限値への置換と同じ任意改ざんはあるが、1e999 固有の追加被害はない。 |
| 2 | `virtual-gpu-manager.js:682` lazy marketplace vGPU の `resources.vram` | `gpus.json` の `memoryGB`（`/start` 時に GPU レコードとして渡る） | **到達する** | `memoryGB=1e999` で `ensureVirtualGPU` すると `resources.vram=Infinity` になった。ただし `allocateGPU` の実測では `success:true` でも最終 `accessInfo` に `resources` は残らず（`setupNativeAccess` が上書き）、native gateway・割当・解放の判断では `vram` を読まない。owner/admin 向け `getGPUDetails` 内部値は Infinity だが、HTTP JSON では `{"vram":null,...}` に丸まる表示値。 | **修正しない**。現在の消費者は表示だけで、割当量・料金・認可・順位へ入らない。将来スケジューリング等で使うなら入口で有限化が必要（還元参照）。 |
| 3 | `virtual-gpu-manager.js:1327-1328` vGPU config restore | `/var/lib/strawberry/vgpu/configs/*.json` | コード上到達し得る（実機パスの probe は未実施） | restore はオブジェクトを丸ごと Map へ戻すが、`resources.vram` の消費は #2 と同じく表示範囲に限られる。allocate 済み状態や allocation はここで復元しない。 | **修正しない**。有害な下流が現状ない。実 `/var/lib` への書き込み probe は環境副作用があるため未実施（未検証参照）。 |
| 4 | `src/gpu/gpu-error-history.js` loader | `logs/gpu-error-history.json` の entry/context | **到達する** | `context.temperature=1e999` を seed すると loader は Infinity を返す。実測: `isInfinity:true`、JSON 応答相当では `{"temperature":null}`。loader と `getGpuErrorHistory` は配列長と `time` のみを見て、数値 context を計算しない。 | **修正しない**。通知/表示の証跡データで、数値判定へ入らない。 |
| 5 | `src/api/sla.js` `/api/anomalies` reader | `logs/anomaly-history.json` の `detail` | **到達する** | `detail.count=1e999` を seed すると Infinity のまま読めるが、route は `slice(-100).reverse()` して返すだけ。JSON 応答では `{"count":null}` になる。集計・閾値判定には使わない。 | **修正しない**。管理画面向け表示ペイロードで、数値判定へ入らない。 |
| 6 | `src/utils/sla-tracker.js` `normalizeCounter` → `/api/sla` | `sla.json` の `total/up/down` | Infinity 自体は採用されないが、**判断保留領域の表示問題へ到達する** | `{"total":1e999,"up":1e999,"down":0}` の実測: normalize 後は `{total:0,up:0,down:0}`、`uptimeRate:1`（100% 表示）。これは既に判断保留中の「/api/sla 破損時の 100% 表示」と同じ領域。 | **実測のみ記録。修正しない**（レーン指示の保留 3 件）。 |
| 7 | `src/utils/config.js` numeric leaves | `config.json` | 到達後は採用されない | `sanitizeConfig` は numeric leaf で `!Number.isFinite(val)` を既定値フォールバック条件に含む。`typeof` 行は型不一致検出・既定型判定で、有限性を無視して採用する経路ではない。 | 既に安全。修正不要。 |
| 8 | `src/reputation/provider-uptime.js` `_persistedCounter` | `uptime.json` counters | 採用されない | `beats/gapEvents/sessions/breaches` は `Number.isFinite` 条件つきで 0 へ落ちる。既存 regression: `tests/security/nonfinite-json-persistence.test.js` の uptime describe。 | 既に安全。修正不要。 |
| 9 | `src/reputation/reputation-service.js:100-101` `setSla` 引数 | 内部引数（`reputations.json` から直接は来ない） | **persisted JSON からは到達しない** | `setSla` は本番 caller が見つからない内部 API。mutation 自体は `normalizeStats`/`finiteNumber` を通るため、ここでの Infinity は永続化前に落ちる。ただし読み取り専用の `getScore` 経路には範囲外の fail-open fallback があり、後述の「範囲外の隣接観測」に分けた。 | **対象外**。修正しない。 |
| 10 | GPU list/filter/sort、market stats、market-rate、estimate、schedule、order pricing/occupancy、review aggregation、price-watch、renter eligibility、user dispute counters | `gpus.json` / `orders.json` / `watches.json` / `users.json` | wave 335 後は有害到達なし | 既存 `tests/security/nonfinite-json-persistence.test.js` が `pricePerHour`, `memoryGB`, `durationMinutes`, `rating`, `targetPrice`, `minRenterRating`, dispute counters 等を網羅している。 | 既に修正済み。本レーンでは触らない。 |
| 11 | `src/utils/user-notify.js` settings reader | `notification-settings.json` | 数値採用経路なし | channel 解決は token/webhook/chatId 等の文字列と enabled 真偽値だけ。数値を `typeof number` で採用しない。 | 対象外。修正不要。 |
| 12 | `src/db/json/createJsonRepository.js` central loader | `data/*.json` 全般 | 値は素通しする | 中央 loader は top-level array/object の形と prototype pollution だけを見て、各 numeric field の意味は consumer が判断する設計。wave 335 はこの方針で consumer 側を直した。 | 一律 finite filter は入れない（却下案参照）。 |
| 13 | `src/utils/backup.js` backup/restore shape | backup JSON | 数値固有の到達は未確認 | 未知型バックアップの形検証は判断保留領域。 | **触らない**。今回の 1e999 表では新規測定なし。 |
| 14 | `src/api/middleware/token-denylist.js` | `revoked-tokens.json` | 数値 expiry は既存 guard 済みだが、破損時 first-boot は保留領域 | 非有限 expiry の guard は既存コミット `9d24e54` 済み。破損ファイル扱いは本体判断待ち。 | **触らない**。今回の 1e999 表では新規測定なし。 |

## 範囲外の隣接観測（修正せずループへ返すもの）

棚卸し中に、厳密には「`typeof number` だけで採用する」経路ではないが、`reputations.json` 由来の非有限値が fail-open に見える挙動を1件観測した。これは本レーン対象外なので修正していない。

- `reputations.json` の `stats.slaUptimePct=1e999` を seed し、`createReputationService().getScore` を読むと、`reliability:1, score:0.4961904761904762, tier:'bronze'` になった。比較用の `slaUptimePct=50` では `reliability:0.5, score:0.4461904761904762`。
- 原因は `computeReputation` 側の `num(stats.slaUptimePct, 100)` が、key が存在しても非有限なら「未指定」と同じ既定 100 へ倒すこと。`interruptionRate` も非有限なら既定 0（中断なし）へ倒れる。
- これは finite チェック自体はあるため本レーンの grep 条件に該当しない。一方で「破損値を missing/default と同一視するか」を問う別系列（fail-open default の棚卸し）の種になり得る。仮に直すなら、未指定は従来既定を維持しつつ、key 存在かつ非有限は reliability 0 側へ fail-closed にする設計が候補だが、本レーンでは手を付けない。

## `typeof number` だったが永続化 JSON loader ではない候補

grep では以下も出たが、保存データの読み込み経路ではないため修正対象から外した。

| grep 位置 | 値の出所 | 到達/影響の確認 | 判断 |
|---|---|---|---|
| `src/marketplace/marketplace-service.js:63` `bid.reputationScore` | 内部/DI の bid。HTTP `/auction` は authoritative fields を除去する | `reputationScore: Infinity` を direct DI probe すると auction-engine の `num()` が 0 へ落とし、通常 bid (`normal`) が勝ち、Infinity bid は reputation component 0 だった。 | 有害到達なし。修正しない。 |
| `src/security/gpu-attestation-verifier.js:70-71,129,133,137` | GPU 登録 request の `attestationReport` | Joi の `Joi.number()` probe は `Infinity`/`-Infinity` を `"value" cannot be infinity`、NaN を `"value" must be a number` で reject する。GPU schema でも memory/measurements に範囲制約がある。永続化 JSON の loader ではない。 | 対象外。修正しない。 |
| `src/verification/verification-service.js:38` `auditRate` | open/finalize の内部引数、HTTP verify request | wave 347 の route guard あり。さらに `shouldAudit` が [0,1] 外を throw するため Infinity は fail-closed。 | 既に安全。 |
| `src/verification/verification-service.js:73` `tolerance` | finalize の内部 opts のみ | JSON に保存されず、route からも受けない。 | 到達不能。 |
| `src/utils/exchange-rate.js:67,73,79` | 外部 HTTPS API の JSON | 最初の `typeof number && >0` は Infinity を通すが、直後の共通範囲 `[100000,15000000]` で `Infinity` は reject される（probe: `exchange-range Infinity rejected`）。永続化 JSON ではない。 | 有害到達なし。 |
| `src/api/graphql.js:95` | `getBTCtoJPYRate` の返値 | 上流ですでに範囲検証済み。独立の JSON loader ではない。 | 対象外。 |
| `src/gpu/metrics.js:554,565,574,588,589`、`src/core/auto-performance-optimizer.js:43` | prom-client の in-memory metric entries | JSON ファイルから読まない。 | 対象外。 |
| `src/utils/error-handler.js:63` | runtime Error object | JSON ファイルから読まない。 | 対象外。 |
| `src/api/routes/marketplace.js:92,112,115,128` | request scanner / finite guards | 非有限検出そのもの、または `Number.isFinite` 併用済み。 | 既に安全。 |
| `src/utils/config.js` の `typeof def/value` 行 | 型比較 | 数値採用ではなく schema/type 判定。有限性は `sanitizeConfig` が別途見る。 | 対象外。 |

## 直した経路と直し方

なし。有害な非保留経路へ届く未修正箇所がなかったため、製品コードとテストコードは変更しなかった。

負の確認として実測した主要結果:

```text
verification-infinity-pair { verdict: 'failed', verified: false, suspectedZeroLoad: false }
outputsMatch { infInf: false, negInfNegInf: false, infOne: false }
ternary-two-infinities { agreed: false, value: null, majority: [ 0 ], dissenters: [] }

allocateGPU {
  success: true,
  accessInfoHasResources: false,
  detailsVram: Infinity,
  detailsVramJson: '{"vram":null,"compute":null,"bandwidth":null}'
}

auction-infinity-reputation {
  winner: 'normal',
  ranked: [ [ 'normal', 0.725, 0.5 ], [ 'inf-rep', 0.55, 0 ] ]
}

gpu-error-history-context {
  isInfinity: true,
  apiJsonWouldSerializeAs: '{"temperature":null}',
  numericDecisionUse: 'none in loader; passthrough/display only'
}

anomaly-history-detail {
  isInfinity: true,
  apiJsonWouldSerializeAs: '{"count":null}',
  numericDecisionUse: 'none; /api/anomalies returns slice/reverse display payload only'
}

deferred-sla-probe {
  parsedTotal: Infinity,
  normalized: { total: 0, up: 0, down: 0 },
  uptimeRate: 1
}
```

## 検証結果

| コマンド/ probe | 結果 |
|---|---|
| `npx jest --runInBand --forceExit`（基点） | exit 0。228/230 suites passed（2 skipped）、2007/2010 tests passed（3 skipped）。 |
| `node` inline probe: JSON parse / verifications / outputsMatch / ternary / lazy vGPU / auction | exit 0。上記の fail-closed・表示限定を実測。 |
| `node` inline probe: lazy vGPU allocate/release | exit 0。`accessInfoHasResources:false`、native gateway を release で close。 |
| `node` inline probe: gpu-error-history | exit 0。Infinity は読めるが numeric decision use なし。probe 後にファイルを復元。 |
| `node` inline probe: anomaly-history | exit 0。Infinity は読めるが display payload のみ。probe 後にファイルを削除/復元。 |
| `node` inline probe: `/api/sla` deferred normalization | exit 0。100% 表示になることを測定のみ。修正なし。 |
| `node` inline probe: Joi number | Infinity/-Infinity/NaN を reject、1 は accept。 |
| `node` inline probe: `reputations.json` の非有限 SLA fallback（範囲外観測） | `slaUptimePct=1e999` で `reliability:1, score:0.4961904761904762`。対象外として修正せず記録。 |
| focused regression `npx jest tests/security/nonfinite-json-persistence.test.js --runInBand --forceExit` | exit 0。1/1 suite passed、20/20 tests passed。 |

製品コード・テストコードを変更していないため、基点の全テスト結果は最終コードにもそのまま適用できる。REPORT/checkpoint は Jest の対象外ファイルである。

## 未検証

- `/var/lib/strawberry/vgpu/configs/*.json` を実際の absolute path に書いて `restoreVirtualGPUs()` する probe（ホスト環境へ副作用があるため実施せず、コード読解どまり）。
- 認証済み HTTP `/api/v1/orders/:id/start` を通した end-to-end の lazy vGPU probe。代わりに `VirtualGPUManager.allocateGPU` を直接呼んで測定した。
- 外部為替 API を実際に差し替えた network-level probe。範囲チェック式を直接 probe し、コード経路を読んで判断した。
- 実 GPU / Docker / Kubernetes / provider agent を使った検証。

## ループへの還元

- 次の到達表シリーズは、`typeof number` の有無より先に値の出所を分類するとよい: persisted JSON / external JSON / WS message / in-memory metric / internal option。今回の grep 候補の大半は persisted JSON loader ではなく、最初の分類でかなり絞れた。
- 「Infinity が届く」だけでは修正条件にしない方がよい。少なくとも、割当・課金相当の表示・認可・順位・集計・判定へ入るかを見る。表示専用 passthrough は修正すると仕様を不必要に変える。
- `virtual-gpu-manager` の `resources.vram` は現在ほぼ未使用に近い。将来これを scheduling/quota/billing-like estimate に使う変更をする場合は、同じ変更で finite validation を入れるべき暗黙の前提がある。
- `/api/sla` の判断保留は、1e999 でも既知の 100% 表示へ到達することを再確認した。本体判断の材料になる。
- `reputations.json` の非 finite SLA 値を missing/default と同一視する fail-open fallback は別系列の種になる（「key があるのに非有限」の扱いを決める棚卸し）。本レーンでは strict scope により未修正。
- verification の出力照合は現状算術上 fail-closed だが、意図が分かりにくい。もし将来このコードへ触れるなら、明示的な finite チェックとコメントで意図を readable にする価値はある。ただし今回は挙動差がないため変更しなかった。

## 選ばなかった案と理由

1. **中央 JSON repository で全 numeric leaf を有限化する**
   却下。全ファイルの意味論を一括変更し、表示専用データや将来の legitimate sentinel を壊す。破損を静かに別値へ変えるため、レーンの「経路ごとの実測が先」とも合わない。

2. **`ensureVirtualGPU` の `memoryGB` に有限性ガードだけを足す**
   却下。到達はするが現在の下流は表示だけで、割当/accessInfo/native gateway へ影響しない。挙動差がほぼ無い defensive no-op で、今回の「害のない経路は直さない」に反する。

3. **`outputsMatch` に明示的な finite チェックを入れる**
   却下。現在も Infinity 同士は一致せず fail-closed で、判定結果が変わらない。 readability は改善するが、レーンは有害経路だけを直す指示なので温存した。

4. **Infinity を返す表示専用経路をテストで固定する**
   却下。害がないから修正しないだけで、Infinity passthrough 自体を長期仕様として固定する意図はない。

5. **判断保留 3 件へ防御を足す**
   却下。レーンの禁止事項。`/api/sla` は実測だけを記録した。

## 自己レビュー

- 強み: 製品コードを触る前に pristine probe を行い、到達可否と下流影響を分けた。特に verification / vGPU / auction / history / SLA を実測した。
- 強み: 既存 wave 335/347 と重複する領域を再修正せず、判断保留領域にも手を出さなかった。
- 弱み: `/var/lib` restore はコード読解のみ。ただし下流 consumer が同じため、結論を左右する可能性は低い。
- 弱み: lazy vGPU は HTTP 経路ではなく manager direct probe。`allocateGPU` が routes の互換 API なので経路代表性はあるが、完全な HTTP end-to-end ではない。
- 再確認: 「無害」を「Infinity が美しい値として正しい」とは判定していない。あくまで現行の下流で計算・権限・順位・永続的誤判定へ入らないという限定である。

## 暗黙の不変条件

- `JSON.parse('1e999')` は `Infinity` で、`structuredClone` 後も数値型の Infinity として残る。
- `outputsMatch` は数値同士で `a-b` の相対誤差を見るため、同符号 Infinity 同士でも `NaN` 経由で false になる。
- ternary consensus は Infinity 同士を同一クラスタへ入れない。
- lazy marketplace vGPU では、最初に作られる `generateAccessInfo` の `resources` が `setupNativeAccess` の返値で上書きされる。
- native access の経路選択と認可は `providerId` / token / upstream / agent 接続状態で決まり、`resources.vram` を見ない。
- GPU error history / anomaly history の数値 detail/context は表示・通知用 payload であり、loader 側の eviction や API 応答制御は件数・時刻だけを見る。
- HTTP 境界で Joi `number` を通る値は、現行 Joi では Infinity/NaN を受理しない。
- `/api/sla` の normalized zero total は現行仕様上 uptimeRate 1 へ写る。これは変更せず本体判断待ちとする。
