# aegis-lib-fdma

消防庁の被害報 (災害情報) の取り込みライブラリ。
消防庁「災害情報」ページに災害ごとに掲載される被害報 PDF を
解釈し、人的・住家被害、避難指示等の状況、災害対策本部等の
設置状況を構造化する。Aegis ハブの26番目の種別 `fdma-report`
の種別ライブラリ (ハブへ組み込み済み)。

- 変換 (`convert`): 索引 HTML の解釈と、被害報 PDF の座標
  ベース解釈。解釈健全性 (parse-health) を満たさない文書は
  `ok: false` で返す。PDF 抽出は依存ゼロの最小解釈器
  (`pdf`) が担う (Node 標準の zlib のみ)
- 巡回 (`source`): `FdmaSource#fetchSnapshots()` が災害ごと
  の下書き (FdmaDraft) と、健全に取得できた災害の集合
  (fetchedScopes) を返す。索引の失敗は全体を見送り (例外)、
  災害単位の失敗はその災害だけを見送る
- 型 (`types`): `FdmaEvent` / `FdmaDraft` ほか (封筒
  `A2sEventBase` は aegis-lib-core が正)

依存: `aegis-lib-core` (ログ・テキスト取得・封筒型)。
PDF のバイト列取得だけは core に無いため本パッケージ内に
最小実装を持つ。

Python 版: 兄弟リポジトリ `aegis-lib-fdma-py` (同じ
フィクスチャを契約として、出力の一致を契約テストで固定
している。二言語方針は `https://github.com/aegis-app/aegis-lib-core/blob/main/SPLIT-PLAN.md` 参照)

設計とイベントモデル: `DESIGN.md`

## 使い方

```ts
import { FdmaSource } from "aegis-lib-fdma";

const snapshots = await new FdmaSource().fetchSnapshots();
for (const draft of snapshots.drafts) {
  console.log(draft.titleCore, draft.reportNo, draft.damage.total.deaths);
}
```

```python
# Python 版 (aegis-lib-fdma-py)
from aegis_lib_fdma import FdmaSource

snapshots = FdmaSource().fetch_snapshots()
for draft in snapshots.drafts:
    print(draft.title_core, draft.report_no, draft.damage.total.deaths)
```

## テスト

```sh
npm test   # tsc ビルド + node --test (23件、実フィクスチャ使用)
```

フィクスチャは 2026-12-03 に実際に取得した索引 HTML と
被害報 PDF (出典は tests/fixtures/fdma/CAPTURE.md)。
