// ==========================================
// 📄 PDF テキスト抽出 (座標付き、依存ゼロ)
// ==========================================
// 📌 消防庁の被害報 PDF から、文字・ページ・座標・実効サイズ
// を持つグリフ列を取り出すための最小 PDF 解釈器。外部依存を
// 持たず、Node 標準の zlib (FlateDecode 展開) だけを使う
// 📌 対応範囲は被害報の生成系2種に限る:
// - Word → Acrobat Distiller (オブジェクトストリーム + xref
//   ストリーム、Type0 + ToUnicode CMap、BT 単位の Tm 配置)
// - Word ネイティブのタグ付き PDF (フォント参照・/W・/Widths
//   が間接参照、表が Form XObject 内に描画される)
// 暗号化 PDF・画像化された PDF・Type3 フォント等は対象外で、
// その場合はグリフが得られず変換側が解釈失敗として扱う
// 📌 Python 版 (aegis-lib-fdma-py) の pdf.py と同じ実装で、
// 出力の一致は契約テストで固定している
import { inflateSync } from "node:zlib";

// 📄 抽出された1文字 (グリフ)
export interface PdfGlyph {
  page: number;
  x: number;
  y: number;
  // 🔠 実効フォントサイズ (ページ空間)
  size: number;
  ch: string;
  // ↔️ このグリフのページ空間での x 前進量 (Tc 等で膨らむ
  // ため、実インク幅の推定には使わない。convert 側の注意参照)
  dx: number;
}

// ---------- バイト列と latin1 文字列の相互変換 ----------
// 📌 PDF の構造解析はバイト位置 = 文字位置が一致する latin1
// 表現の上で行う (マルチバイト文字はストリーム内にしか現れ
// ず、構造側は ASCII のみのため)
function bytesToLatin1(b: Uint8Array): string {
  let out = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < b.length; i += CHUNK) {
    out += String.fromCharCode(...b.subarray(i, i + CHUNK));
  }
  return out;
}

function latin1ToBytes(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

// ---------- オブジェクト収集 ----------
function streamBytes(body: string): Uint8Array | null {
  const m = /stream\r?\n/.exec(body);
  if (!m) return null;
  const start = m.index + m[0].length;
  const dictPart = body.slice(0, m.index);
  const lm = /\/Length\s+(\d+)/.exec(dictPart);
  let raw: string;
  if (lm) {
    raw = body.slice(start, start + parseInt(lm[1], 10));
  } else {
    const end = body.indexOf("endstream", start);
    if (end === -1) return null;
    raw = body.slice(start, end).replace(/[\r\n]+$/, "");
  }
  const bytes = latin1ToBytes(raw);
  if (dictPart.includes("FlateDecode")) {
    return new Uint8Array(inflateSync(bytes));
  }
  return bytes;
}

export function collectObjects(data: Uint8Array): Map<number, string> {
  const text = bytesToLatin1(data);
  const objects = new Map<number, string>();
  const re = /(\d+)\s+(\d+)\s+obj\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const num = parseInt(m[1], 10);
    const end = text.indexOf("endobj", m.index + m[0].length);
    if (end === -1) continue;
    objects.set(num, text.slice(m.index + m[0].length, end));
  }
  // オブジェクトストリーム展開
  for (const [, body] of [...objects]) {
    if (!body.slice(0, 300).includes("/ObjStm")) continue;
    const raw = streamBytes(body);
    if (raw === null) continue;
    const fm = /\/First\s+(\d+)/.exec(body);
    if (!fm) continue;
    const first = parseInt(fm[1], 10);
    const rawText = bytesToLatin1(raw);
    const header = rawText.slice(0, first);
    const content = rawText.slice(first);
    const pairs: Array<[number, number]> = [];
    const pre = /(\d+)\s+(\d+)/g;
    let pm: RegExpExecArray | null;
    while ((pm = pre.exec(header)) !== null) {
      pairs.push([parseInt(pm[1], 10), parseInt(pm[2], 10)]);
    }
    pairs.forEach(([onum, off], i) => {
      const endOff = i + 1 < pairs.length ? pairs[i + 1][1] : content.length;
      if (!objects.has(onum)) objects.set(onum, content.slice(off, endOff));
    });
  }
  return objects;
}

function refOf(body: string, key: string): number | null {
  const m = new RegExp(key + "\\s+(\\d+)\\s+\\d+\\s+R").exec(body);
  return m ? parseInt(m[1], 10) : null;
}

// ---------- ToUnicode CMap ----------
function utf16beFromHex(hexs: string): string {
  const units: number[] = [];
  for (let i = 0; i + 3 < hexs.length; i += 4) {
    units.push(parseInt(hexs.slice(i, i + 4), 16));
  }
  // バイト数が奇数の場合は置換文字 (Python 版の errors='replace' 相当)
  if (hexs.length % 4 === 2) units.push(0xfffd);
  return String.fromCharCode(...units);
}

export function parseToUnicode(cmap: Uint8Array): Map<number, string> {
  const text = bytesToLatin1(cmap);
  const table = new Map<number, string>();
  const charRe = /beginbfchar(.*?)endbfchar/gs;
  let m: RegExpExecArray | null;
  while ((m = charRe.exec(text)) !== null) {
    const pairRe = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g;
    let pm: RegExpExecArray | null;
    while ((pm = pairRe.exec(m[1])) !== null) {
      table.set(parseInt(pm[1], 16), utf16beFromHex(pm[2]));
    }
  }
  const rangeRe = /beginbfrange(.*?)endbfrange/gs;
  while ((m = rangeRe.exec(text)) !== null) {
    const body = m[1];
    const entryRe = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(?:<([0-9a-fA-F]+)>|\[(.*?)\])/gs;
    let em: RegExpExecArray | null;
    while ((em = entryRe.exec(body)) !== null) {
      const lo = parseInt(em[1], 16);
      const hi = parseInt(em[2], 16);
      if (em[3] !== undefined) {
        const dst = em[3];
        const dstVal = parseInt(dst, 16);
        for (let code = lo; code <= hi; code++) {
          const v = dstVal + (code - lo);
          let hex = v.toString(16);
          if (v.toString(2).length <= dst.length * 4) hex = hex.padStart(dst.length, "0");
          table.set(code, utf16beFromHex(hex));
        }
      } else if (em[4] !== undefined) {
        const dsts = [...em[4].matchAll(/<([0-9a-fA-F]+)>/g)].map((x) => x[1]);
        dsts.forEach((dst, j) => {
          if (lo + j <= hi) table.set(lo + j, utf16beFromHex(dst));
        });
      }
    }
  }
  return table;
}

// ---------- フォント ----------
function balanced(text: string, start: number): string {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === "[") depth++;
    else if (text[i] === "]") {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return text.slice(start);
}

function arrayForKey(body: string, key: string, objects: Map<number, string>): string | null {
  const m = new RegExp(key + "\\s*(\\[|\\d+\\s+\\d+\\s+R)").exec(body);
  if (!m) return null;
  if (m[1] === "[") return balanced(body, m.index + m[0].length - 1);
  const ref = parseInt(/^(\d+)/.exec(m[1])![1], 10);
  const target = objects.get(ref);
  if (target === undefined) return null;
  const lb = target.indexOf("[");
  return lb === -1 ? null : balanced(target, lb);
}

export function parseWidths(
  fontBody: string,
  objects: Map<number, string>,
): { widths: Map<number, number>; defaultWidth: number } {
  const dwM = /\/DW\s+(\d+(?:\.\d+)?)/.exec(fontBody);
  const defaultWidth = dwM ? parseFloat(dwM[1]) : 1000.0;
  const widths = new Map<number, number>();
  const arr = arrayForKey(fontBody, "/W", objects);
  if (arr === null) return { widths, defaultWidth };
  type Tok = number | number[];
  const tokens: Tok[] = [];
  const tokRe = /\[(?:[^\[\]])*\]|\d+(?:\.\d+)?/g;
  let tm: RegExpExecArray | null;
  while ((tm = tokRe.exec(arr)) !== null) {
    const tok = tm[0];
    if (tok.startsWith("[")) {
      tokens.push([...tok.matchAll(/\d+(?:\.\d+)?/g)].map((x) => parseFloat(x[0])));
    } else {
      tokens.push(parseFloat(tok));
    }
  }
  let i = 0;
  while (i < tokens.length) {
    const t = tokens[i];
    if (Array.isArray(t)) {
      i += 1;
      continue;
    }
    const start = Math.trunc(t);
    const next = tokens[i + 1];
    if (next !== undefined && Array.isArray(next)) {
      next.forEach((w, j) => widths.set(start + j, w));
      i += 2;
    } else if (i + 2 < tokens.length) {
      const end = Math.trunc(tokens[i + 1] as number);
      const w = tokens[i + 2] as number;
      for (let code = start; code <= end; code++) widths.set(code, w);
      i += 3;
    } else {
      break;
    }
  }
  return { widths, defaultWidth };
}

function descendantNum(body: string, objects: Map<number, string>): number | null {
  const m = /\/DescendantFonts\s*(\[[^\]]*\]|\d+\s+\d+\s+R)/.exec(body);
  if (!m) return null;
  const refs = [...m[1].matchAll(/(\d+)\s+\d+\s+R/g)].map((x) => parseInt(x[1], 10));
  if (refs.length === 0) return null;
  const first = refs[0];
  const target = objects.get(first) ?? "";
  if (target.trimStart().startsWith("[")) {
    const inner = [...target.matchAll(/(\d+)\s+\d+\s+R/g)].map((x) => parseInt(x[1], 10));
    return inner.length > 0 ? inner[0] : null;
  }
  return first;
}

export interface FontInfo {
  kind: "type0" | "simple";
  tounicode: Map<number, string>;
  widths: Map<number, number>;
  defaultWidth: number;
}

export function loadFonts(objects: Map<number, string>): Map<number, FontInfo> {
  const fonts = new Map<number, FontInfo>();
  for (const [num, body] of objects) {
    if (!body.includes("/BaseFont")) continue;
    const flat = body.replaceAll(" ", "");
    if (flat.includes("/Subtype/CIDFontType2")) continue;
    const info: FontInfo = {
      kind: flat.includes("/Subtype/Type0") ? "type0" : "simple",
      tounicode: new Map(),
      widths: new Map(),
      defaultWidth: 1000.0,
    };
    const tu = refOf(body, "/ToUnicode");
    if (tu !== null && objects.has(tu)) {
      const raw = streamBytes(objects.get(tu)!);
      if (raw !== null) info.tounicode = parseToUnicode(raw);
    }
    if (info.kind === "type0") {
      const descNum = descendantNum(body, objects);
      if (descNum !== null && objects.has(descNum)) {
        const parsed = parseWidths(objects.get(descNum)!, objects);
        info.widths = parsed.widths;
        info.defaultWidth = parsed.defaultWidth;
      }
    } else {
      const warr = arrayForKey(body, "/Widths", objects);
      const fm = /\/FirstChar\s+(\d+)/.exec(body);
      if (warr !== null && fm) {
        const first = parseInt(fm[1], 10);
        [...warr.matchAll(/\d+(?:\.\d+)?/g)].forEach((x, j) => {
          info.widths.set(first + j, parseFloat(x[0]));
        });
      }
    }
    fonts.set(num, info);
  }
  return fonts;
}

// ---------- コンテンツストリーム解釈 ----------
export class Matrix {
  constructor(
    public a = 1,
    public b = 0,
    public c = 0,
    public d = 1,
    public e = 0,
    public f = 0,
  ) {}

  copy(): Matrix {
    return new Matrix(this.a, this.b, this.c, this.d, this.e, this.f);
  }

  // テキスト空間での平行移動を合成 (e/f のみ更新)
  translate(tx: number, ty: number): void {
    this.e += this.a * tx + this.c * ty;
    this.f += this.b * tx + this.d * ty;
  }
}

// m1 × m2 (点には m2 を先に適用する合成)
export function multiply(m1: Matrix, m2: Matrix): Matrix {
  return new Matrix(
    m1.a * m2.a + m1.b * m2.c,
    m1.a * m2.b + m1.b * m2.d,
    m1.c * m2.a + m1.d * m2.c,
    m1.c * m2.b + m1.d * m2.d,
    m1.e * m2.a + m1.f * m2.c + m2.e,
    m1.e * m2.b + m1.f * m2.d + m2.f,
  );
}

type Token =
  | { kind: "num"; value: number }
  | { kind: "name"; value: string }
  | { kind: "str"; value: Uint8Array }
  | { kind: "op"; value: string }
  | { kind: "arr_open" }
  | { kind: "arr_close" };

const WS = new Set([0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]);
const DELIM = new Set([0x28, 0x29, 0x3c, 0x3e, 0x5b, 0x5d, 0x7b, 0x7d, 0x2f, 0x25]);

// 📄 コンテンツストリームの簡易トークナイザ
export function tokenize(content: Uint8Array): Token[] {
  const tokens: Token[] = [];
  const n = content.length;
  let i = 0;
  const isDigit = (c: number) => c >= 0x30 && c <= 0x39;
  while (i < n) {
    const c = content[i];
    if (WS.has(c)) {
      i++;
      continue;
    }
    if (c === 0x25) {
      // % コメント
      const j = content.indexOf(0x0a, i);
      i = j === -1 ? n : j + 1;
      continue;
    }
    if (c === 0x28) {
      // ( リテラル文字列
      let depth = 1;
      let j = i + 1;
      const out: number[] = [];
      while (j < n && depth > 0) {
        const ch = content[j];
        if (ch === 0x5c && j + 1 < n) {
          const nxt = content[j + 1];
          const mp = new Map<number, number>([
            [0x6e, 0x0a],
            [0x72, 0x0d],
            [0x74, 0x09],
            [0x28, 0x28],
            [0x29, 0x29],
            [0x5c, 0x5c],
          ]);
          if (mp.has(nxt)) {
            out.push(mp.get(nxt)!);
            j += 2;
            continue;
          }
          if (isDigit(nxt)) {
            let k = j + 1;
            let oct = "";
            while (k < n && isDigit(content[k]) && oct.length < 3) {
              oct += String.fromCharCode(content[k]);
              k++;
            }
            out.push(parseInt(oct, 8));
            j = k;
            continue;
          }
          out.push(nxt);
          j += 2;
          continue;
        }
        if (ch === 0x28) depth++;
        else if (ch === 0x29) {
          depth--;
          if (depth === 0) {
            j++;
            break;
          }
        }
        out.push(ch);
        j++;
      }
      tokens.push({ kind: "str", value: new Uint8Array(out) });
      i = j;
      continue;
    }
    if (c === 0x3c) {
      if (content[i + 1] === 0x3c) {
        tokens.push({ kind: "op", value: "<<" });
        i += 2;
        continue;
      }
      const j = content.indexOf(0x3e, i);
      const hexs = bytesToLatin1(content.subarray(i + 1, j === -1 ? n : j)).replace(/\s+/g, "");
      const padded = hexs.length % 2 ? hexs + "0" : hexs;
      const bytes = new Uint8Array(padded.length / 2);
      for (let k = 0; k < bytes.length; k++) {
        bytes[k] = parseInt(padded.slice(k * 2, k * 2 + 2), 16);
      }
      tokens.push({ kind: "str", value: bytes });
      i = (j === -1 ? n : j) + 1;
      continue;
    }
    if (c === 0x3e) {
      if (content[i + 1] === 0x3e) {
        tokens.push({ kind: "op", value: ">>" });
        i += 2;
      } else {
        i += 1;
      }
      continue;
    }
    if (c === 0x5b) {
      tokens.push({ kind: "arr_open" });
      i++;
      continue;
    }
    if (c === 0x5d) {
      tokens.push({ kind: "arr_close" });
      i++;
      continue;
    }
    if (c === 0x2f) {
      let j = i + 1;
      while (j < n && !WS.has(content[j]) && !DELIM.has(content[j])) j++;
      tokens.push({ kind: "name", value: bytesToLatin1(content.subarray(i + 1, j)) });
      i = j;
      continue;
    }
    // 数値
    const rest = bytesToLatin1(content.subarray(i, Math.min(n, i + 32)));
    const numM = /^[+-]?(?:\d+\.?\d*|\.\d+)/.exec(rest);
    if (numM) {
      tokens.push({ kind: "num", value: parseFloat(numM[0]) });
      i += numM[0].length;
      continue;
    }
    let j = i;
    while (j < n && !WS.has(content[j]) && !DELIM.has(content[j])) j++;
    if (j > i) {
      tokens.push({ kind: "op", value: bytesToLatin1(content.subarray(i, j)) });
      i = j;
      continue;
    }
    i++;
  }
  return tokens;
}

function decodeCodes(font: FontInfo, raw: Uint8Array): number[] {
  if (font.kind === "type0") {
    const codes: number[] = [];
    for (let i = 0; i + 1 < raw.length; i += 2) codes.push((raw[i] << 8) | raw[i + 1]);
    return codes;
  }
  return [...raw];
}

function charOf(font: FontInfo, code: number): string {
  const mapped = font.tounicode.get(code);
  if (mapped !== undefined) return mapped;
  if (font.kind === "simple") return String.fromCharCode(code);
  return "";
}

export function pageOrder(objects: Map<number, string>): Array<[number, string]> {
  let catalog: string | null = null;
  for (const [, body] of objects) {
    if (/\/Type\s*\/Catalog/.test(body)) {
      catalog = body;
      break;
    }
  }
  const ordered: Array<[number, string]> = [];
  const walk = (num: number): void => {
    const body = objects.get(num);
    if (body === undefined) return;
    if (/\/Type\s*\/Page(?![s\w])/.test(body)) {
      ordered.push([num, body]);
      return;
    }
    const km = /\/Kids\s*\[([^\]]*)\]/.exec(body);
    if (km) {
      for (const rm of km[1].matchAll(/(\d+)\s+\d+\s+R/g)) walk(parseInt(rm[1], 10));
    }
  };
  if (catalog !== null) {
    const root = refOf(catalog, "/Pages");
    if (root !== null) walk(root);
  }
  if (ordered.length === 0) {
    for (const [num, body] of [...objects].sort((x, y) => x[0] - y[0])) {
      if (/\/Type\s*\/Page(?![s\w])/.test(body)) ordered.push([num, body]);
    }
  }
  return ordered;
}

function fontMap(resBody: string, fonts: Map<number, FontInfo>): Map<string, FontInfo> {
  const map = new Map<string, FontInfo>();
  const fm = /\/Font\s*<<(.*?)>>/s.exec(resBody);
  if (fm) {
    for (const m of fm[1].matchAll(/\/(\w+)\s+(\d+)\s+\d+\s+R/g)) {
      const fo = fonts.get(parseInt(m[2], 10));
      if (fo) map.set(m[1], fo);
    }
  }
  return map;
}

function xobjectMap(resBody: string): Map<string, number> {
  const map = new Map<string, number>();
  const xm = /\/XObject\s*<<(.*?)>>/s.exec(resBody);
  if (xm) {
    for (const m of xm[1].matchAll(/\/(\w+)\s+(\d+)\s+\d+\s+R/g)) {
      map.set(m[1], parseInt(m[2], 10));
    }
  }
  return map;
}

function resourcesBody(pbody: string, objects: Map<number, string>): string {
  const resNum = refOf(pbody, "/Resources");
  if (resNum !== null && objects.has(resNum)) return objects.get(resNum)!;
  return pbody;
}

interface Ctx {
  objects: Map<number, string>;
  fonts: Map<number, FontInfo>;
}

type StackItem = number | string | Uint8Array | StackItem[] | null;

// 📄 PDF 全体からグリフ列を抽出する
export function extractGlyphs(data: Uint8Array): PdfGlyph[] {
  const objects = collectObjects(data);
  const fonts = loadFonts(objects);
  const glyphs: PdfGlyph[] = [];
  const ctx: Ctx = { objects, fonts };
  pageOrder(objects).forEach(([, pbody], pageIndex) => {
    const resBody = resourcesBody(pbody, objects);
    const refs: number[] = [];
    const cm = /\/Contents\s*\[([^\]]*)\]/.exec(pbody);
    if (cm) {
      for (const m of cm[1].matchAll(/(\d+)\s+\d+\s+R/g)) refs.push(parseInt(m[1], 10));
    } else {
      const cref = refOf(pbody, "/Contents");
      if (cref !== null) refs.push(cref);
    }
    const parts: Uint8Array[] = [];
    for (const r of refs) {
      const body = objects.get(r);
      if (body === undefined) continue;
      const raw = streamBytes(body);
      if (raw !== null) {
        parts.push(raw);
        parts.push(new Uint8Array([0x0a]));
      }
    }
    const total = parts.reduce((a, p) => a + p.length, 0);
    const content = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
      content.set(p, off);
      off += p.length;
    }
    runContent(content, resBody, ctx, pageIndex, new Matrix(), glyphs, 0);
  });
  return glyphs;
}

function runContent(
  content: Uint8Array,
  resBody: string,
  ctx: Ctx,
  page: number,
  ctm0: Matrix,
  out: PdfGlyph[],
  depth: number,
): void {
  const fmap = fontMap(resBody, ctx.fonts);
  const xmap = xobjectMap(resBody);
  let stack: StackItem[] = [];
  let arr: StackItem[] | null = null;
  let tm = new Matrix();
  let tlm = new Matrix();
  let ctm = ctm0.copy();
  const gstack: Array<{ ctm: Matrix; tc: number; tw: number; tz: number; tl: number }> = [];
  let font: FontInfo | null = null;
  let fontSize = 1.0;
  let tc = 0.0;
  let tw = 0.0;
  let tz = 100.0;
  let tl = 0.0;

  const pagePoint = (mm: Matrix): [number, number] => [
    ctm.a * mm.e + ctm.c * mm.f + ctm.e,
    ctm.b * mm.e + ctm.d * mm.f + ctm.f,
  ];

  const show = (raw: Uint8Array): void => {
    if (font === null) return;
    for (const code of decodeCodes(font, raw)) {
      const ch = charOf(font, code);
      const [x, y] = pagePoint(tm);
      const totalM = multiply(tm, ctm);
      const size = fontSize * (totalM.d !== 0 ? Math.abs(totalM.d) : Math.abs(totalM.a));
      const w = (font.widths.get(code) ?? font.defaultWidth) / 1000.0;
      const tx = ((w * fontSize + tc + (code === 32 ? tw : 0.0)) * tz) / 100.0;
      tm.translate(tx, 0.0);
      const [x2] = pagePoint(tm);
      if (ch) out.push({ page, x, y, size, ch, dx: Math.max(0.0, x2 - x) });
    }
  };

  const numAt = (idx: number): number => {
    const v = stack[stack.length + idx];
    return typeof v === "number" ? v : 0;
  };

  for (const tok of tokenize(content)) {
    if (tok.kind === "arr_open") {
      arr = [];
      continue;
    }
    if (tok.kind === "arr_close") {
      stack.push(arr);
      arr = null;
      continue;
    }
    if (arr !== null) {
      arr.push(tok.kind === "op" ? tok.value : tok.value);
      continue;
    }
    if (tok.kind === "num" || tok.kind === "name" || tok.kind === "str") {
      stack.push(tok.value);
      continue;
    }
    const op = tok.value;
    try {
      switch (op) {
        case "q":
          gstack.push({ ctm: ctm.copy(), tc, tw, tz, tl });
          break;
        case "Q": {
          const s = gstack.pop();
          if (s) {
            ctm = s.ctm;
            tc = s.tc;
            tw = s.tw;
            tz = s.tz;
            tl = s.tl;
          }
          break;
        }
        case "cm": {
          const vals = [numAt(-6), numAt(-5), numAt(-4), numAt(-3), numAt(-2), numAt(-1)];
          ctm = multiply(new Matrix(...(vals as [number, number, number, number, number, number])), ctm);
          break;
        }
        case "BT":
          tm = new Matrix();
          tlm = new Matrix();
          break;
        case "Tf": {
          const name = stack[stack.length - 2];
          font = typeof name === "string" ? (fmap.get(name) ?? null) : null;
          fontSize = numAt(-1);
          break;
        }
        case "Tm": {
          const vals = [numAt(-6), numAt(-5), numAt(-4), numAt(-3), numAt(-2), numAt(-1)];
          tm = new Matrix(...(vals as [number, number, number, number, number, number]));
          tlm = tm.copy();
          break;
        }
        case "Td":
        case "TD": {
          const tx = numAt(-2);
          const ty = numAt(-1);
          if (op === "TD") tl = -ty;
          tlm.translate(tx, ty);
          tm = tlm.copy();
          break;
        }
        case "TL":
          tl = numAt(-1);
          break;
        case "T*":
          tlm.translate(0.0, -tl);
          tm = tlm.copy();
          break;
        case "Tc":
          tc = numAt(-1);
          break;
        case "Tw":
          tw = numAt(-1);
          break;
        case "Tz":
          tz = numAt(-1);
          break;
        case "Tj": {
          const v = stack[stack.length - 1];
          if (v instanceof Uint8Array) show(v);
          break;
        }
        case "TJ": {
          const items = stack[stack.length - 1];
          if (Array.isArray(items)) {
            for (const it of items) {
              if (it instanceof Uint8Array) show(it);
              else if (typeof it === "number") {
                tm.translate(((-it / 1000.0) * fontSize * tz) / 100.0, 0.0);
              }
            }
          }
          break;
        }
        case "'": {
          tlm.translate(0.0, -tl);
          tm = tlm.copy();
          const v = stack[stack.length - 1];
          if (v instanceof Uint8Array) show(v);
          break;
        }
        case '"': {
          tw = numAt(-3);
          tc = numAt(-2);
          tlm.translate(0.0, -tl);
          tm = tlm.copy();
          const v = stack[stack.length - 1];
          if (v instanceof Uint8Array) show(v);
          break;
        }
        case "Do": {
          if (depth < 4) {
            const name = stack[stack.length - 1];
            const ref = typeof name === "string" ? xmap.get(name) : undefined;
            if (ref !== undefined && ctx.objects.has(ref)) {
              const fbody = ctx.objects.get(ref)!;
              const flat = fbody.replaceAll(" ", "");
              if (flat.includes("/Subtype/Form") || fbody.includes("/Subtype /Form")) {
                const fcontent = streamBytes(fbody);
                if (fcontent !== null) {
                  let fmat = new Matrix();
                  const mm = /\/Matrix\s*\[([^\]]*)\]/.exec(fbody);
                  if (mm) {
                    const nums = [...mm[1].matchAll(/-?\d+(?:\.\d+)?/g)].map((x) => parseFloat(x[0]));
                    if (nums.length === 6) {
                      fmat = new Matrix(...(nums as [number, number, number, number, number, number]));
                    }
                  }
                  const fres = resourcesBody(fbody, ctx.objects);
                  runContent(fcontent, fres, ctx, page, multiply(fmat, ctm), out, depth + 1);
                }
              }
            }
          }
          break;
        }
        default:
          break;
      }
    } catch {
      // 解釈できない演算子は読み飛ばす (Python 版と同じ作法)
    }
    stack = [];
  }
}
