// ==========================================
// 🧪 テスト: 消防庁被害報の変換 (索引と PDF)
// ==========================================
// 📌 フィクスチャは 2026-12-03 に実際に取得した索引 HTML と
// 被害報 PDF (tests/fixtures/fdma/、出典は同 CAPTURE.md)。
// 期待値 JSON (tests/fixtures/expected/) は Node 版の出力
// そのもので、Python 版の契約テストも同じものを参照する
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  fdmaFileStem,
  fdmaKeyStem,
  isHashFileStem,
  parseFdmaIndex,
  parseFdmaNumber,
  parseFdmaReport,
} from "../src/convert.js";

function fixture(name: string): Buffer {
  return readFileSync(new URL(`../../tests/fixtures/fdma/${name}`, import.meta.url));
}

function expected(name: string): unknown {
  return JSON.parse(
    readFileSync(new URL(`../../tests/fixtures/expected/${name}`, import.meta.url), "utf-8"),
  );
}

test("索引: 実ページから30件のエントリが取れる", () => {
  const index = parseFdmaIndex(fixture("info.html").toString("utf-8"));
  assert.ok(index.ok);
  assert.equal(index.value.length, 30);
  assert.deepEqual(index.value, expected("index.json"));
});

test("索引: 構造化ファイル名の stem と報数", () => {
  const index = parseFdmaIndex(fixture("info.html").toString("utf-8"));
  assert.ok(index.ok);
  const ooame = index.value.find((e) => e.fileStem === "20260827ooame");
  assert.ok(ooame);
  assert.equal(ooame.reportNo, 36);
  assert.equal(ooame.keyStem, "20260827ooame");
  assert.equal(
    ooame.pdfUrl,
    "https://www.fdma.go.jp/disaster/info/items/20260827ooame36.pdf",
  );
});

test("索引: ハッシュ形式ファイル名は標題由来のキーになる", () => {
  const index = parseFdmaIndex(fixture("info.html").toString("utf-8"));
  assert.ok(index.ok);
  const kumamoto67 = index.value.find(
    (e) => e.fileStem === "5b59fd22bf143176cd7d412eb0349c79796eac",
  );
  assert.ok(kumamoto67);
  assert.equal(kumamoto67.reportNo, 67);
  assert.match(kumamoto67.keyStem, /^title-[0-9a-f]{16}$/);
  // 索引の標題中核と PDF 自身の標題中核が一致すること (キーの
  // 安定性の前提)
  const report = parseFdmaReport(fixture("5b59fd22bf143176cd7d412eb0349c79796eac56.pdf"));
  assert.ok(report.ok);
  assert.equal(kumamoto67.titleCore, report.value.titleCore);
});

test("索引: リンクが無い HTML は解釈失敗", () => {
  const index = parseFdmaIndex("<html><body>被害報はありません</body></html>");
  assert.equal(index.ok, false);
});

test("stem: 報数の除去とハッシュ判定", () => {
  assert.equal(fdmaFileStem("20260827ooame36.pdf"), "20260827ooame");
  assert.equal(fdmaFileStem("202606240624ooame10.pdf"), "202606240624ooame");
  assert.equal(fdmaFileStem("20260918taihuu25gou26.pdf"), "20260918taihuu25gou");
  assert.equal(fdmaFileStem("torimatome.pdf"), "torimatome");
  assert.equal(isHashFileStem("5b59fd22bf143176cd7d412eb0349c79796eac56.pdf"), true);
  assert.equal(isHashFileStem("20260827ooame36.pdf"), false);
  assert.equal(
    fdmaKeyStem("20260827ooame36.pdf", "令和8年8月27日からの大雨"),
    "20260827ooame",
  );
  assert.match(
    fdmaKeyStem("5b59fd22bf143176cd7d412eb0349c79796eac56.pdf", "令和8年熊本地震"),
    /^title-[0-9a-f]{16}$/,
  );
});

test("数値: カンマ区切りと全角数字", () => {
  assert.equal(parseFdmaNumber("89,705"), 89705);
  assert.equal(parseFdmaNumber("４３"), 43);
  assert.equal(parseFdmaNumber("0"), 0);
  assert.equal(parseFdmaNumber(""), null);
  assert.equal(parseFdmaNumber("―"), null);
});

const REPORT_CASES: Array<[string, string]> = [
  ["20260119kumamotoamakusajisin5.pdf", "report_20260119kumamotoamakusajisin.json"],
  ["20261108aichikentoubujishin4.pdf", "report_20261108aichikentoubujishin.json"],
  ["20260827ooame36.pdf", "report_20260827ooame.json"],
  ["202606240624ooame10.pdf", "report_202606240624ooame.json"],
  ["5b59fd22bf143176cd7d412eb0349c79796eac56.pdf", "report_kumamoto-jishin-67.json"],
];

for (const [pdf, json] of REPORT_CASES) {
  test(`被害報: ${pdf} の解釈が期待値と一致する`, () => {
    const report = parseFdmaReport(fixture(pdf));
    assert.ok(report.ok);
    assert.deepEqual(report.value, expected(json));
  });
}

test("被害報: 熊本県天草・芦北地震 (第5報) の要点", () => {
  const report = parseFdmaReport(fixture("20260119kumamotoamakusajisin5.pdf"));
  assert.ok(report.ok);
  assert.equal(report.value.reportNo, 5);
  assert.equal(report.value.publishedAt, "2026-11-26T17:00:00+09:00");
  assert.equal(report.value.damage.prefectures.length, 1);
  assert.equal(report.value.damage.prefectures[0].name, "熊本県");
  assert.equal(report.value.damage.prefectures[0].injuredMinor, 3);
  assert.equal(report.value.damage.prefectures[0].housesPartial, 27);
  // 空欄は未報告 (null) で、0 とは区別される
  assert.equal(report.value.damage.prefectures[0].deaths, null);
  assert.equal(report.value.evacuation.note, "発令されていた避難指示は全て解除");
  assert.equal(report.value.hq.length, 1);
  assert.equal(report.value.hq[0].body, "災害警戒本部");
  assert.equal(report.value.hq[0].abolished, null);
});

test("被害報: 愛知県東部地震 (第4報) は Form XObject 内の表も読める", () => {
  const report = parseFdmaReport(fixture("20261108aichikentoubujishin4.pdf"));
  assert.ok(report.ok);
  const aichi = report.value.damage.prefectures.find((r) => r.name === "愛知県");
  assert.ok(aichi);
  assert.equal(aichi.injuredSerious, 1);
  assert.equal(aichi.injuredMinor, 20);
  assert.equal(aichi.housesPartial, 3);
});

test("被害報: 大雨 (第36報) の避難表と合計", () => {
  const report = parseFdmaReport(fixture("20260827ooame36.pdf"));
  assert.ok(report.ok);
  assert.equal(report.value.damage.total.deaths, 2);
  assert.equal(report.value.damage.total.housesTotal, 4660);
  assert.equal(report.value.evacuation.prefectures.length, 2);
  assert.equal(report.value.evacuation.total?.instructionPersons, 18);
  // 避難表の行が被害表へ混入していないこと
  assert.equal(
    report.value.damage.prefectures.some((r) => r.name === "静岡県" && r.injuredTotal === 1),
    false,
  );
});

test("被害報: 大雨 (第10報) は明示的な 0 を 0 として保持する", () => {
  const report = parseFdmaReport(fixture("202606240624ooame10.pdf"));
  assert.ok(report.ok);
  const kagoshima = report.value.damage.prefectures.find((r) => r.name === "鹿児島県");
  assert.ok(kagoshima);
  assert.equal(kagoshima.injuredMinor, 0);
  assert.equal(kagoshima.humanTotal, 0);
});

test("被害報: 熊本地震 (第67報) のカンマ区切りと Tc 様式", () => {
  const report = parseFdmaReport(fixture("5b59fd22bf143176cd7d412eb0349c79796eac56.pdf"));
  assert.ok(report.ok);
  assert.equal(report.value.damage.total.deaths, 43);
  assert.equal(report.value.damage.total.housesTotal, 89725);
  const fukuoka = report.value.damage.prefectures.find((r) => r.name === "福岡県");
  assert.ok(fukuoka);
  // Tc で間隔を開けた単独数字が隣のセルと結合していないこと
  assert.equal(fukuoka.injuredSerious, 1);
  assert.equal(fukuoka.injuredMinor, 1);
  assert.equal(fukuoka.housesTotal, 8);
  assert.equal(report.value.hq.length, 2);
  assert.equal(report.value.hq[0].established?.atIso, "2026-07-28T16:27:00+09:00");
});

test("被害報: 「被害報告なし」の標準様式は未報告として取り込める", () => {
  // 2026-12-09 の監査で、索引掲載中の7件がこの形で恒常的に
  // 解釈失敗していたことへの回帰固定。出典が「被害報告なし」
  // と明示する報は、都道府県行なし・合計行は全項目 null
  // (未報告) として取り込む。0 にはしない
  const report = parseFdmaReport(fixture("20261029chibahokutoubujishin3.pdf"));
  assert.ok(report.ok);
  assert.deepEqual(report.value, expected("report_20261029chibahokutoubujishin.json"));
  assert.equal(report.value.damage.prefectures.length, 0);
  assert.equal(report.value.damage.total.deaths, null);
  assert.equal(report.value.damage.total.housesTotal, null);
});

test("被害報: 「被害報告なし」が複数節にあっても取り込める", () => {
  // 人的・住家被害と重要施設の被害の両節に「被害報告なし」が
  // ある形 (宮城県沖 第4報)。ファイル名はハッシュ形式
  const report = parseFdmaReport(fixture("717bb3f5aac7fe8ff14f7e57b90f106165208bbf.pdf"));
  assert.ok(report.ok);
  assert.deepEqual(report.value, expected("report_20260515miyagioki.json"));
});

test("被害報: 自由様式のとりまとめは解釈失敗になる", () => {
  const report = parseFdmaReport(fixture("torimatome.pdf"));
  assert.equal(report.ok, false);
  if (!report.ok) assert.match(report.reason, /単位行/);
});

test("被害報: PDF でないバイト列は解釈失敗になる", () => {
  const report = parseFdmaReport(new TextEncoder().encode("これは PDF ではありません"));
  assert.equal(report.ok, false);
});
