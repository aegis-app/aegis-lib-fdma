// ==========================================
// 🚒 消防庁被害報の変換 (索引 HTML と被害報 PDF の構造化解釈)
// ==========================================
// 📌 出典の形 (2026-12-03 実地調査):
// - 索引: https://www.fdma.go.jp/disaster/info の HTML 一覧。
//   災害ごとに最新報の PDF へのリンクが1件ずつ載る。RSS
//   (index.xml) もあるが掲載が HTML より遅れるため使わない
// - 被害報 PDF: 機械可読な版 (API・Excel・CSV・HTML 表) は
//   存在せず、PDF の定型表を座標ベースで解釈する。抽出は
//   pdf.ts (依存ゼロの最小解釈器) が担う
// 📌 解釈健全性 (parse-health): 標準様式の人的・住家被害表が
// 見つからない、合計が内訳と合わない等の場合は ok: false を
// 返し、呼び出し側はその災害の更新を見送る (誤った数値を
// 流さない)。特殊災害室の自由様式文書 (とりまとめ等) は
// 様式が異なるため意図的に解釈失敗となる
// 📌 例外: 被害表の代わりに「被害報告なし」と明示する標準
// 様式の報は、被害なしの報告として取り込む (都道府県行
// なし・合計行は全項目 null)。出典の明示を数値の推測なく
// 表すための扱いで、判定条件は parseReportOrThrow 内の
// noDamageReported を参照 (2026-12-09 追加)
// 📌 Python 版 (aegis-lib-fdma-py) は本ファイルの移植で、
// 同一フィクスチャに対する出力の一致を契約テストで固定する
import { createHash } from "node:crypto";
import { extractGlyphs, type PdfGlyph } from "./pdf.js";
import type {
  FdmaDamageFigures,
  FdmaDamageRow,
  FdmaEvacuationRow,
  FdmaHqEntry,
  FdmaHqMoment,
} from "./types.js";

// 🌐 被害報の索引ページ
export const FDMA_INDEX_URL = "https://www.fdma.go.jp/disaster/info";
// 🌐 索引ページの基底 (PDF リンクの解決用)
export const FDMA_BASE_URL = "https://www.fdma.go.jp";

// 🔁 パース結果 (成功は value、失敗は reason)
export type FdmaParse<T> = { ok: true; value: T } | { ok: false; reason: string };

function fail<T>(reason: string): FdmaParse<T> {
  return { ok: false, reason };
}

class ParseFail extends Error {}

// ---------- 索引 (HTML 一覧) ----------
// 🚒 索引の1エントリ (災害ごとの最新報)
export interface FdmaIndexEntry {
  // 📝 索引上の標題 (数字は半角化し空白は除去)
  title: string;
  // 📝 標題中核 (先頭の日付と末尾の「（第N報・…）」を除去)
  titleCore: string;
  // 🔢 報数。標題から読み取れない場合は null
  reportNo: number | null;
  // 🌐 被害報 PDF の絶対 URL
  pdfUrl: string;
  // 🆔 PDF ファイル名の stem (拡張子と末尾の報数を除去)
  fileStem: string;
  // 🆔 同一視キー素材。原則 fileStem。ファイル名がハッシュ
  // 形式の災害では標題中核から導く (fdmaKeyStem 参照)
  keyStem: string;
}

// 🆔 PDF ファイル名から stem を作る (末尾の報数数字を除去)
export function fdmaFileStem(fileName: string): string {
  const base = fileName.replace(/\.pdf$/i, "");
  return base.replace(/\d+$/, "");
}

// 🆔 ハッシュ形式のファイル名かどうか (16進32文字以上)
export function isHashFileStem(fileName: string): boolean {
  return /^[0-9a-f]{32,}$/i.test(fileName.replace(/\.pdf$/i, ""));
}

// 🆔 同一視キー素材を決める
// 📌 構造化ファイル名の stem は報をまたいで安定する (実測:
// 202606240624ooame7 → …ooame10 で stem 不変)。一方ハッシュ
// 形式のファイル名は内容ハッシュとみられ報ごとに変わる
// ため、災害の同一視には使えない。その場合は標題中核の
// sha256 先頭16桁をキーにする (標題中核は原則不変。稀な
// 標題変更時の付け替えは DESIGN.md に記録)
export function fdmaKeyStem(fileName: string, titleCore: string): string {
  if (isHashFileStem(fileName)) {
    const hex = createHash("sha256").update(titleCore, "utf-8").digest("hex");
    return `title-${hex.slice(0, 16)}`;
  }
  return fdmaFileStem(fileName);
}

// 📝 全角数字を半角へ
export function normalizeDigits(s: string): string {
  return s.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xff10 + 0x30));
}

function stripAllWhitespace(s: string): string {
  return s.replace(/[\s　]+/g, "");
}

// 📝 索引標題から中核を取り出す
// 📌 末尾の報数表記は「（第5報・R8.11.26更新）」「（第67報.
// R8.11.18更新）」「（第6報）（R8.5.7更新）」など表記ゆれが
// 大きいため、「第N報」の最初の出現位置で切り取る
export function fdmaIndexTitleCore(title: string): string {
  let t = stripAllWhitespace(normalizeDigits(title));
  t = t.replace(/^令和\d+年\d+月\d+日/, "");
  const cut = /[（(]第\d+報/.exec(t);
  if (cut) t = t.slice(0, cut.index);
  return t;
}

// 🔍 索引 HTML を解釈する。被害報 PDF へのリンクが1件も
// 見つからない場合は解釈失敗 (ページ様式の変更を疑う)
export function parseFdmaIndex(html: string): FdmaParse<FdmaIndexEntry[]> {
  const entries: FdmaIndexEntry[] = [];
  const seen = new Set<string>();
  const anchorRe = /<a\s[^>]*href="(\/disaster\/info\/items\/[^"]+\.pdf)"[^>]*>([\s\S]*?)<\/a>/g;
  let m: RegExpExecArray | null;
  while ((m = anchorRe.exec(html)) !== null) {
    const path = m[1];
    if (seen.has(path)) continue;
    seen.add(path);
    const rawTitle = m[2].replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
    const title = stripAllWhitespace(normalizeDigits(rawTitle));
    const titleCore = fdmaIndexTitleCore(rawTitle);
    const rm = /第(\d+)報/.exec(title);
    const fileName = path.slice(path.lastIndexOf("/") + 1);
    entries.push({
      title,
      titleCore,
      reportNo: rm ? parseInt(rm[1], 10) : null,
      pdfUrl: FDMA_BASE_URL + path,
      fileStem: fdmaFileStem(fileName),
      keyStem: fdmaKeyStem(fileName, titleCore),
    });
  }
  if (entries.length === 0) {
    return fail("索引ページに被害報 PDF へのリンクが見つかりません");
  }
  return { ok: true, value: entries };
}

// ---------- 被害報 PDF ----------
export const PREFECTURES = [
  "北海道", "青森県", "岩手県", "宮城県", "秋田県", "山形県", "福島県",
  "茨城県", "栃木県", "群馬県", "埼玉県", "千葉県", "東京都", "神奈川県",
  "新潟県", "富山県", "石川県", "福井県", "山梨県", "長野県", "岐阜県",
  "静岡県", "愛知県", "三重県", "滋賀県", "京都府", "大阪府", "兵庫県",
  "奈良県", "和歌山県", "鳥取県", "島根県", "岡山県", "広島県", "山口県",
  "徳島県", "香川県", "愛媛県", "高知県", "福岡県", "佐賀県", "長崎県",
  "熊本県", "大分県", "宮崎県", "鹿児島県", "沖縄県",
] as const;

const DAMAGE_KEYS: Array<keyof FdmaDamageFigures> = [
  "deaths", "deathsRelated", "missing", "injuredSerious", "injuredMinor",
  "injuredTotal", "humanTotal",
  "housesDestroyed", "housesHalfDestroyed", "housesFloodAbove",
  "housesFloodBelow", "housesPartial", "housesTotal",
];

const EVAC_KEYS: Array<keyof Omit<FdmaEvacuationRow, "name">> = [
  "emergencyMunicipalities", "emergencyHouseholds", "emergencyPersons",
  "instructionMunicipalities", "instructionHouseholds", "instructionPersons",
];

// 🔠 全角 (W/F) 文字かどうか (Python 版 unicodedata.
// east_asian_width の W/F 判定に相当する範囲近似)
function isWideChar(ch: string): boolean {
  const cp = ch.codePointAt(0) ?? 0;
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe4f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x20000 && cp <= 0x2fffd) ||
    (cp >= 0x30000 && cp <= 0x3fffd)
  );
}

// ↔️ グリフの実インク幅の推定
// 📌 描画上の前進量 (dx) は使わない。Word 由来 PDF ではセル
// 位置合わせに Tc (文字間隔) が使われ、前進量が実幅より
// 大きく膨らむことがあるため (被害表の数字で実測)
function charWidth(g: PdfGlyph): number {
  return isWideChar(g.ch) ? g.size : g.size * 0.55;
}

function glyphCenter(g: PdfGlyph): number {
  return g.x + charWidth(g) / 2;
}

// 🔢 数値文字列を解釈する (カンマ区切り・全角数字を許容)
export function parseFdmaNumber(tok: string): number | null {
  const t = normalizeDigits(tok).replace(/[,，]/g, "");
  return /^\d+$/.test(t) ? parseInt(t, 10) : null;
}

interface Line {
  page: number;
  y: number;
  glyphs: PdfGlyph[];
  compact: string;
}

function buildLines(glyphs: PdfGlyph[]): Line[] {
  const lines: Line[] = [];
  const byPage = new Map<number, PdfGlyph[]>();
  for (const g of glyphs) {
    const arr = byPage.get(g.page) ?? [];
    arr.push(g);
    byPage.set(g.page, arr);
  }
  for (const page of [...byPage.keys()].sort((a, b) => a - b)) {
    const gs = [...byPage.get(page)!].sort((a, b) => b.y - a.y || a.x - b.x);
    let cur: PdfGlyph[] = [];
    let cy: number | null = null;
    const flush = () => {
      if (cur.length > 0 && cy !== null) {
        const sorted = [...cur].sort((a, b) => a.x - b.x);
        lines.push({ page, y: cy, glyphs: sorted, compact: sorted.map((g) => g.ch).join("") });
      }
    };
    for (const g of gs) {
      if (cy === null || Math.abs(g.y - cy) > Math.max(1.2, g.size * 0.3)) {
        flush();
        cur = [g];
        cy = g.y;
      } else {
        cur.push(g);
      }
    }
    flush();
  }
  return lines;
}

// 🔢 数字グリフを最寄りの列へ割り当て、列ごとに連結して数値化する
// 📌 トークン単位ではなくグリフ単位で割り当てる。隣接セルの
// 数字が Tc で間隔を開けた1ランにまとめられる様式があり、
// 隙間によるトークン分割では桁が結合してしまうため
function collectNumbers<K extends string>(
  glyphs: PdfGlyph[],
  centers: number[],
  keys: readonly K[],
  where: string,
): Record<K, number | null> {
  if (centers.length !== keys.length) {
    throw new ParseFail(`${where}: 列数が想定と異なります (${centers.length})`);
  }
  const gaps: number[] = [];
  for (let i = 0; i + 1 < centers.length; i++) gaps.push(centers[i + 1] - centers[i]);
  const tol = gaps.length > 0 ? Math.min(...gaps) * 0.62 : 20.0;
  const perCol = new Map<number, PdfGlyph[]>();
  for (const g of glyphs) {
    const isNum =
      (g.ch >= "0" && g.ch <= "9") || g.ch === "," || g.ch === "，" || (g.ch >= "０" && g.ch <= "９");
    if (!isNum) continue;
    let best = -1;
    let bestDist = Infinity;
    centers.forEach((c, i) => {
      const d = Math.abs(glyphCenter(g) - c);
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    });
    if (bestDist > tol) {
      throw new ParseFail(`${where}: 数値グリフ ${g.ch} を列へ対応付けできません`);
    }
    const arr = perCol.get(best) ?? [];
    arr.push(g);
    perCol.set(best, arr);
  }
  const values = {} as Record<K, number | null>;
  for (const k of keys) values[k] = null;
  for (const [i, gs] of perCol) {
    const text = [...gs].sort((a, b) => a.x - b.x).map((g) => g.ch).join("");
    const num = parseFdmaNumber(text);
    if (num === null) {
      throw new ParseFail(`${where}: 数値を解釈できません (${text})`);
    }
    values[keys[i]] = num;
  }
  return values;
}

// ✅ 被害数値の整合検証 (出典自身の合計と内訳の一致)
function checkFigures(f: FdmaDamageFigures, where: string): void {
  const d = f.deaths;
  const mis = f.missing;
  const s = f.injuredSerious;
  const mi = f.injuredMinor;
  let it = f.injuredTotal;
  const ht = f.humanTotal;
  if (s !== null && mi !== null) {
    const subtotal = s + mi;
    if (it !== null && it !== subtotal) {
      throw new ParseFail(`${where}: 負傷者小計が合いません (${s}+${mi} != ${it})`);
    }
    if (it === null) it = subtotal;
  }
  if (d !== null && mis !== null && it !== null && ht !== null) {
    if (d + mis + it !== ht) {
      throw new ParseFail(`${where}: 人的合計が合いません (${d}+${mis}+${it} != ${ht})`);
    }
  }
  const parts = [
    f.housesDestroyed, f.housesHalfDestroyed, f.housesFloodAbove,
    f.housesFloodBelow, f.housesPartial,
  ];
  const ht2 = f.housesTotal;
  if (parts.every((p) => p !== null) && ht2 !== null) {
    const sum = parts.reduce((a, p) => a + (p ?? 0), 0);
    if (sum !== ht2) {
      throw new ParseFail(`${where}: 住家合計が合いません (${sum} != ${ht2})`);
    }
  }
}

// 🚒 被害報1件の解釈結果 (下書きのうち PDF 自身から決まる部分)
export interface FdmaReportData {
title: string;
titleCore: string;
reportNo: number;
publishedAt: string;
issuer: string | null;
areas: string[];
damage: {
prefectures: FdmaDamageRow[];
total: FdmaDamageRow;
};
evacuation: {
note: string | null;
prefectures: FdmaEvacuationRow[];
total: FdmaEvacuationRow | null;
};
hq: FdmaHqEntry[];
time: string;
}

function warekiToIso(m: RegExpExecArray): string {
const eraYear = parseInt(m[1], 10);
const month = parseInt(m[2], 10);
const day = parseInt(m[3], 10);
const hh = parseInt(m[4], 10);
const mm = parseInt(m[5], 10);
const pad = (v: number) => String(v).padStart(2, "0");
return `${2018 + eraYear}-${pad(month)}-${pad(day)}T${pad(hh)}:${pad(mm)}:00+09:00`;
}

// 🏢 本部の時点 (年は公表日時から推定する)
function hqMoment(
month: number,
day: number,
hour: number,
minute: number,
publishedAt: string,
): FdmaHqMoment {
const pm = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(publishedAt);
let year = pm? parseInt(pm[1], 10): 0;
if (pm) {
const pub = [parseInt(pm[2], 10), parseInt(pm[3], 10), parseInt(pm[4], 10), parseInt(pm[5], 10)];
const cand = [month, day, hour, minute];
const after = cand.some((v, i) => v > pub[i] && cand.slice(0, i).every((w, j) => w === pub[j]));
if (after) year -= 1;
}
const pad = (v: number) => String(v).padStart(2, "0");
return {
text: `${month}月${day}日${hour}時${minute}分`,
atIso: `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:00+09:00`,
};
}

const HQ_BODY_RE = /(災害対策本部|災害警戒本部|災害対策室|災害連絡本部|災害即応体制|連絡本部|警戒本部|対策本部|即応体制)/;

interface HqRawEvent {
month: number;
day: number;
hour: number;
minute: number;
body: string | null;
type: "設置" | "廃止";
}

// 🔍 被害報 PDF を解釈する。標準様式でない文書は ok: false
export function parseFdmaReport(data: Uint8Array): FdmaParse<FdmaReportData> {
try {
return { ok: true, value: parseReportOrThrow(data)};
} catch (err) {
if (err instanceof ParseFail) return fail(err.message);
return fail(`被害報 PDF の解釈中に想定外の失敗をしました: ${err instanceof Error? err.message: String(err)}`);
}
}

function parseReportOrThrow(data: Uint8Array): FdmaReportData {
const glyphs = extractGlyphs(data);
const lines = buildLines(glyphs);
if (lines.length === 0) throw new ParseFail("テキストを抽出できませんでした");
const p0 = lines.filter((ln) => ln.page === 0);

// --- 標題と報数 ---
const titleLines: string[] = [];
for (const ln of p0) {
const c = ln.compact;
if (c.startsWith("（これは速報") || c.startsWith("※")) break;
if (c.trim()) titleLines.push(c);
}
const title = stripAllWhitespace(normalizeDigits(titleLines.join("")));
const rm = /第(\d+)報/.exec(title);
if (!rm) throw new ParseFail("標題に報数が見つかりません");
const reportNo = parseInt(rm[1], 10);
const titleCore = title.replace(/（第\d+報）$/, "").replace(/\(第\d+報\)$/, "");

// --- 公表日時と発行主体 ---
let publishedAt: string | null = null;
let issuer: string | null = null;
const dateRe = /令和\s*(\d+)\s*年\s*(\d+)\s*月\s*(\d+)\s*日\s*[（(].[）)]\s*(\d+)\s*時\s*(\d+)\s*分/;
for (const ln of p0) {
const c = normalizeDigits(ln.compact);
const m = dateRe.exec(c);
if (m && publishedAt === null) publishedAt = warekiToIso(m);
const im = /消防庁(応急対策室|災害対策室|災害対策本部|特殊災害室)/.exec(c);
if (im && issuer === null) issuer = "消防庁" + im[1];
}
if (publishedAt === null) throw new ParseFail("公表日時が見つかりません");

// --- 被害表 (単位行 = 人×7 + 棟×6) と避難表 ---
const damageRows: FdmaDamageRow[] = [];
let damageTotal: FdmaDamageRow | null = null;
let centers: number[] | null = null;
let lastTable: "damage" | "evac" | null = null;
let evacCenters: number[] | null = null;
const evacRows: FdmaEvacuationRow[] = [];
let evacTotal: FdmaEvacuationRow | null = null;
let evacNote: string | null = null;

const findLabelCenters = (line: Line, labels: string[]): number[] | null => {
const out: number[] = [];
let pos = 0;
for (const lab of labels) {
const idx = line.compact.indexOf(lab, pos);
if (idx === -1) return null;
const gs = line.glyphs.slice(idx, idx + lab.length);
out.push((gs[0].x + gs[gs.length - 1].x + charWidth(gs[gs.length - 1])) / 2);
pos = idx + lab.length;
}
return out;
};

const sectionWords = ["状況", "概要", "対応", "活動", "問い合わせ", "被害", "気象", "情報"];
for (const ln of lines) {
const compact = ln.compact;
const stripped = compact.trim();
// 節見出し・小ブロック見出しでは表の帰属を解除する
// (他節の合計行などを被害表と誤認しないため)
if (
(/^[０-９0-9]+\s*\D/.test(compact) &&
sectionWords.some((w) => compact.includes(w)) &&
!compact.includes("設置状況")) ||
stripped.startsWith("≪")
) {
lastTable = null;
evacCenters = null;
}
// 単位行の検出
const unit = ln.glyphs.filter((g) => g.ch === "人" || g.ch === "棟");
if (unit.length === 13 && unit.map((g) => g.ch).join("") === "人".repeat(7) + "棟".repeat(6)) {
centers = unit.map(glyphCenter);
lastTable = "damage";
continue;
}
// 避難表のサブヘッダ行 (市区町村 / 市町村 の両表記がある)
if (
(compact.includes("市区町村") || compact.includes("市町村")) &&
compact.includes("世帯") &&
compact.includes("人数")
) {
const cs =
findLabelCenters(ln, ["市区町村", "世帯", "人数", "市区町村", "世帯", "人数"])??
findLabelCenters(ln, ["市町村", "世帯", "人数", "市町村", "世帯", "人数"]);
if (cs) {
evacCenters = cs;
lastTable = "evac";
continue;
}
}
// 避難の注記 (全て解除)
if (compact.includes("避難指示") && compact.includes("全て解除")) {
evacNote = stripped;
continue;
}
// データ行: 行頭グリフが都道府県名 or 合計で始まる行
let acc = "";
let name: string | null = null;
let used = 0;
for (let i = 0; i < ln.glyphs.length; i++) {
const g = ln.glyphs[i];
if (g.ch === " " || g.ch === "　") continue;
acc += g.ch;
used = i + 1;
if ((PREFECTURES as readonly string[]).includes(acc) || acc === "合計") {
name = acc;
break;
}
if (acc.length > 4) break;
}
if (name === null) continue;
const restGlyphs = ln.glyphs.slice(used);
const hasNum = restGlyphs.some(
(g) => (g.ch >= "0" && g.ch <= "9") || (g.ch >= "０" && g.ch <= "９"),
);
if (!hasNum) continue;
if (lastTable === "damage" && centers!== null) {
const vals = collectNumbers(restGlyphs, centers, DAMAGE_KEYS, name);
checkFigures(vals, name);
const row: FdmaDamageRow = { name,...vals};
if (name === "合計") damageTotal = row;
else damageRows.push(row);
} else if (lastTable === "evac" && evacCenters!== null) {
const vals = collectNumbers(restGlyphs, evacCenters, EVAC_KEYS, `避難表 ${name}`);
const row: FdmaEvacuationRow = { name,...vals};
if (name === "合計") evacTotal = row;
else evacRows.push(row);
}
}

// 「被害報告なし」の明示があるか (単位行が無い場合の判定用)。
// 📌 被害の状況の節があり、人的・住家被害の見出しがあって、
// 「被害報告なし」が独立行として明示されている場合に限る。
// 出典自身が「報告なし」と明示した文書を、数値を推測する
// ことなく未報告 (全項目 null) として取り込むための判定で、
// 林野火災様式 (人的被害「なし」) や自由様式 (とりまとめ等)
// は見出し構成と文面の両面で該当しない (2026-12-09 実測:
// 索引30件中7件がこの形、残る失敗4件は非標準様式)
const allCompact = lines.map((ln) => ln.compact);
const hasDamageSection =
allCompact.some((c) => c.includes("被害の状況")) ||
allCompact.some((c) => c.includes("人的・住家被害")) ||
(allCompact.some((c) => c.includes("人的被害")) && allCompact.some((c) => c.includes("住家被害")));
const noDamageReported =
hasDamageSection && lines.some((ln) => ln.compact.trim() === "被害報告なし");

if (centers === null) {
if (!noDamageReported) {
throw new ParseFail("標準様式の人的・住家被害表 (単位行) が見つかりません");
}
// 被害報告なし: 都道府県行は無く、合計行は全項目 null
// (未報告) とする。出典が明示した 0 ではないため 0 には
// しない (型の作法どおり null = 未報告)
const emptyFigures: FdmaDamageFigures = {
deaths: null, deathsRelated: null, missing: null,
injuredSerious: null, injuredMinor: null, injuredTotal: null, humanTotal: null,
housesDestroyed: null, housesHalfDestroyed: null, housesFloodAbove: null,
housesFloodBelow: null, housesPartial: null, housesTotal: null,
};
damageTotal = { name: "合計", ...emptyFigures };
}
if (damageTotal === null) {
throw new ParseFail("被害表の合計行が見つかりません");
}
checkFigures(damageTotal, "合計");

// --- 災害対策本部等の設置状況 ---
const hq: FdmaHqEntry[] = [];
let inHq = false;
let curPref: string | null = null;
let curText = "";
const flushHq = (): void => {
if (curPref === null) return;
const events: HqRawEvent[] = [];
const evRe = /(\d+)\s*月\s*(\d+)\s*日\s*(\d+)\s*時\s*(\d+)\s*分\s*([^→]*?)\s*(設置|廃止)/g;
const text = normalizeDigits(curText);
let m: RegExpExecArray | null;
while ((m = evRe.exec(text))!== null) {
const rawBody = (m[5]?? "").replace(/\s+/g, "");
const bm = HQ_BODY_RE.exec(rawBody);
events.push({
month: parseInt(m[1], 10),
day: parseInt(m[2], 10),
hour: parseInt(m[3], 10),
minute: parseInt(m[4], 10),
body: bm? bm[1]: null,
type: m[6] as "設置" | "廃止",
});
}
// 設置ごとに1エントリへ (設置→廃止を組にする)
let pending: FdmaHqEntry | null = null;
for (const ev of events) {
const moment = hqMoment(ev.month, ev.day, ev.hour, ev.minute, publishedAt!);
if (ev.type === "設置") {
if (pending) hq.push(pending);
pending = { prefecture: curPref, body: ev.body, established: moment, abolished: null};
} else if (pending) {
pending.abolished = moment;
hq.push(pending);
pending = null;
} else {
hq.push({ prefecture: curPref, body: ev.body, established: null, abolished: moment});
}
}
if (pending) hq.push(pending);
curPref = null;
curText = "";
};
const hqSectionRe = /^[０-９0-9]+\s/;
for (const ln of lines) {
const c = ln.compact;
if (c.includes("災害対策本部等の設置状況") || c.includes("災害対策本部の設置状況")) {
flushHq();
inHq = true;
continue;
}
if (inHq) {
if (hqSectionRe.test(c) &&!c.includes("設置状況")) {
flushHq();
inHq = false;
continue;
}
const m = /^\u3010(.+?)\u3011(.*)$/.exec(c);
if (m) {
flushHq();
curPref = m[1].replace(/[ 　]/g, "");
curText = m[2];
} else if (curPref!== null) {
curText += c;
}
}
}
flushHq();

const areas: string[] = [];
for (const row of damageRows) {
if (!areas.includes(row.name)) areas.push(row.name);
}
for (const h of hq) {
if (!areas.includes(h.prefecture)) areas.push(h.prefecture);
}

return {
title,
titleCore,
reportNo,
publishedAt,
issuer,
areas,
damage: { prefectures: damageRows, total: damageTotal},
evacuation: { note: evacNote, prefectures: evacRows, total: evacTotal},
hq,
time: publishedAt,
};
}
