// ==========================================
// 🚒 消防庁被害報の取り込み
// ==========================================
// 📌 消防庁「災害情報」の索引ページを巡回し、災害ごとの最新
// 報 PDF を解釈して下書きを作る
// 📌 作法は有効集合型 (停電・通信障害と同じ):
// - 災害 (同一視キー素材) をスコープとし、健全に取得・解釈
//   できた災害だけを fetchedScopes に入れる
// - 索引の取得や解釈に失敗した場合は例外として全体を見送る
//   (ハブ側が前回状態を保持する)
// - 災害単位の失敗 (PDF の取得失敗・標準様式でない文書) は
//   その災害だけを見送り、他の災害の更新は続ける
// 📌 巡回量: 索引1ページ + 災害ごとの PDF (通常30件前後、
// 各最大でも数百KB)。被害報の更新は数時間〜1日単位のため、
// ハブ側の巡回間隔は1時間程度を想定する (間隔の管理はハブ)
// 📌 PDF のバイト列取得は aegis-lib-core に無いため、本
// パッケージ内で最小実装を持つ (User-Agent と15秒タイム
// アウトは core の作法に合わせる。SPLIT-PLAN §7.5 の方針
// どおり、core は必要になるまで広げない)
import { createFetchText, logWarn, USER_AGENT } from "aegis-lib-core";
import { FDMA_INDEX_URL, parseFdmaIndex, parseFdmaReport } from "./convert.js";
import type { FdmaDraft } from "./types.js";

// 🌐 索引 HTML の取得は共有基盤 (aegis-lib-core) の
// createFetchText を使う (User-Agent + 15秒タイムアウト +
// curl フォールバック)
const fetchTextDefault = createFetchText({ label: "消防庁", logTag: "fdma" });

// 🌐 PDF バイト列の既定取得 (core にバイト列取得が無いため
// 本パッケージで持つ最小実装)
async function fetchBytesDefault(url: string): Promise<Uint8Array> {
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    throw new Error(`消防庁の取得に失敗しました (${url}): ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!res.ok) {
    throw new Error(`消防庁が ${res.status} を返しました (${url})`);
  }
  return new Uint8Array(await res.arrayBuffer());
}

export interface FdmaFetchOptions {
  fetchText?: (url: string) => Promise<string>;
  fetchBytes?: (url: string) => Promise<Uint8Array>;
}

// ⚠️ スコープ (災害) 単位の失敗 (ストアはこの災害の前回状態を保持する)
export interface FdmaFailure {
  scope: string;
  message: string;
}

export interface FdmaSnapshots {
  drafts: FdmaDraft[];
  fetchedScopes: string[];
  failures: FdmaFailure[];
}

export class FdmaSource {
  private readonly fetchText: (url: string) => Promise<string>;
  private readonly fetchBytes: (url: string) => Promise<Uint8Array>;

  constructor(options: FdmaFetchOptions = {}) {
    this.fetchText = options.fetchText ?? fetchTextDefault;
    this.fetchBytes = options.fetchBytes ?? fetchBytesDefault;
  }

  // 🔄 索引に載る全災害を巡回してスナップショットを作る
  async fetchSnapshots(): Promise<FdmaSnapshots> {
    // 索引は全体の前提のため、失敗したら全体を見送る
    // (例外として呼び出し側へ返す)
    const index = parseFdmaIndex(await this.fetchText(FDMA_INDEX_URL));
    if (!index.ok) throw new Error(`消防庁の索引を解釈できませんでした: ${index.reason}`);

    const drafts: FdmaDraft[] = [];
    const fetchedScopes: string[] = [];
    const failures: FdmaFailure[] = [];
    for (const entry of index.value) {
      const scope = entry.keyStem;
      try {
        const report = parseFdmaReport(await this.fetchBytes(entry.pdfUrl));
        if (!report.ok) {
          failures.push({ scope, message: report.reason });
          logWarn(
            `消防庁被害報: 災害 ${scope} (${entry.titleCore}) の被害報を解釈できませんでした (この災害は見送ります): ${report.reason}`,
            "fdma",
          );
          continue;
        }
        const r = report.value;
        drafts.push({
          kind: "fdma-report",
          key: `fdma-report:${scope}`,
          stem: scope,
          title: r.title,
          titleCore: r.titleCore,
          reportNo: r.reportNo,
          publishedAt: r.publishedAt,
          issuer: r.issuer,
          areas: r.areas,
          damage: r.damage,
          evacuation: r.evacuation,
          hq: r.hq,
          time: r.time,
          sourceUrl: entry.pdfUrl,
        });
        fetchedScopes.push(scope);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        failures.push({ scope, message });
        logWarn(
          `消防庁被害報: 災害 ${scope} (${entry.titleCore}) の取得に失敗しました (この災害は見送ります): ${message}`,
          "fdma",
        );
      }
    }
    return { drafts, fetchedScopes, failures };
  }
}

// 🚒 既定インスタンスでの取得 (ハブの既定取得関数)
let defaultSource: FdmaSource | null = null;
export function fetchFdmaSnapshots(): Promise<FdmaSnapshots> {
  defaultSource ??= new FdmaSource();
  return defaultSource.fetchSnapshots();
}
