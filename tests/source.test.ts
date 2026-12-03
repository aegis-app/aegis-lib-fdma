// ==========================================
// 🧪 テスト: 消防庁被害報の取り込み (巡回と下書き化)
// ==========================================
// 📌 索引は実フィクスチャ、PDF は実フィクスチャのある6件だけ
// 返し、残りは取得失敗を模す。災害単位の失敗はその災害だけ
// を見送り、索引の失敗は全体を見送る (例外) ことを固定する
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { FDMA_INDEX_URL } from "../src/convert.js";
import { FdmaSource } from "../src/source.js";

function fixture(name: string): Buffer {
  return readFileSync(new URL(`../../tests/fixtures/fdma/${name}`, import.meta.url));
}

const KNOWN_PDFS = new Map<string, string>([
  ["20260119kumamotoamakusajisin5.pdf", "20260119kumamotoamakusajisin5.pdf"],
  ["20261108aichikentoubujishin4.pdf", "20261108aichikentoubujishin4.pdf"],
  ["20260827ooame36.pdf", "20260827ooame36.pdf"],
  ["202606240624ooame10.pdf", "202606240624ooame10.pdf"],
  ["5b59fd22bf143176cd7d412eb0349c79796eac56.pdf", "5b59fd22bf143176cd7d412eb0349c79796eac56.pdf"],
  ["torimatome.pdf", "torimatome.pdf"],
]);

function fakeFetchText(): (url: string) => Promise<string> {
  return async (url: string) => {
    assert.equal(url, FDMA_INDEX_URL);
    return fixture("info.html").toString("utf-8");
  };
}

function fakeFetchBytes(): (url: string) => Promise<Uint8Array> {
  return async (url: string) => {
    const name = url.slice(url.lastIndexOf("/") + 1);
    const found = KNOWN_PDFS.get(name);
    if (!found) throw new Error("404 を模した失敗");
    return new Uint8Array(fixture(found));
  };
}

test("実フィクスチャのある5災害の下書きが作られ、残りは失敗として見送られる", async () => {
  const source = new FdmaSource({ fetchText: fakeFetchText(), fetchBytes: fakeFetchBytes() });
  const snapshots = await source.fetchSnapshots();
  assert.equal(snapshots.drafts.length, 5);
  assert.equal(snapshots.fetchedScopes.length, 5);
  // 30災害中、成功5件を除く25件が失敗 (取得失敗24 + 様式外1)
  assert.equal(snapshots.failures.length, 25);
  const torimatome = snapshots.failures.find((f) => f.scope === "torimatome");
  assert.ok(torimatome);
  assert.match(torimatome.message, /単位行/);
});

test("下書きのキーと内容 (大雨 第36報)", async () => {
  const source = new FdmaSource({ fetchText: fakeFetchText(), fetchBytes: fakeFetchBytes() });
  const snapshots = await source.fetchSnapshots();
  const ooame = snapshots.drafts.find((d) => d.stem === "20260827ooame");
  assert.ok(ooame);
  assert.equal(ooame.kind, "fdma-report");
  assert.equal(ooame.key, "fdma-report:20260827ooame");
  assert.equal(ooame.reportNo, 36);
  assert.equal(
    ooame.sourceUrl,
    "https://www.fdma.go.jp/disaster/info/items/20260827ooame36.pdf",
  );
  assert.equal(ooame.time, ooame.publishedAt);
  assert.equal(ooame.damage.total.housesTotal, 4660);
});

test("ハッシュ形式ファイル名の災害は標題由来のキーになる", async () => {
  const source = new FdmaSource({ fetchText: fakeFetchText(), fetchBytes: fakeFetchBytes() });
  const snapshots = await source.fetchSnapshots();
  const kumamoto67 = snapshots.drafts.find((d) => d.reportNo === 67);
  assert.ok(kumamoto67);
  assert.match(kumamoto67.key, /^fdma-report:title-[0-9a-f]{16}$/);
  assert.ok(snapshots.fetchedScopes.includes(kumamoto67.stem));
});

test("索引の取得に失敗した場合は全体を見送る (例外)", async () => {
  const source = new FdmaSource({
    fetchText: async () => {
      throw new Error("接続失敗を模した例外");
    },
    fetchBytes: fakeFetchBytes(),
  });
  await assert.rejects(() => source.fetchSnapshots(), /接続失敗を模した例外/);
});

test("索引の解釈に失敗した場合は全体を見送る (例外)", async () => {
  const source = new FdmaSource({
    fetchText: async () => "<html><body>様式変更を模したページ</body></html>",
    fetchBytes: fakeFetchBytes(),
  });
  await assert.rejects(() => source.fetchSnapshots(), /索引を解釈できませんでした/);
});
