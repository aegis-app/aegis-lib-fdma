// ==========================================
// 🚒 消防庁被害報のイベント型
// ==========================================
// 📌 消防庁「災害情報」に掲載される被害報 (災害ごとの被害状況
// 報告 PDF) を1災害1イベントとして表す。封筒 (A2sEventBase)
// は aegis-lib-core が正で、本ファイルは被害報固有の形だけを
// 持つ
// ⚠️ kind "fdma-report" と経路 "fdma" は aegis-lib-core の
// EventKind / SourceId に未収録 (v0.1.1 時点)。ハブ組み込みの
// 段で core へ追加する前提で、本パッケージでは kind を絞った
// 独自の封筒型を定義する (DESIGN.md 参照)
import type { A2sEventBase } from "aegis-lib-core";

// 🚒 被害数値13項目 (人的・住家被害表の列)。空欄 = 未報告の
// ため null とし、出典が明示した 0 とは区別する
export interface FdmaDamageFigures {
  // 🔢 死者
  deaths: number | null;
  // 🔢 うち災害関連死者
  deathsRelated: number | null;
  // 🔢 行方不明者
  missing: number | null;
  // 🔢 重傷
  injuredSerious: number | null;
  // 🔢 軽傷 (出典の表記は「軽傷」または「軽傷等」)
  injuredMinor: number | null;
  // 🔢 負傷者小計
  injuredTotal: number | null;
  // 🔢 人的合計
  humanTotal: number | null;
  // 🔢 住家 全壊
  housesDestroyed: number | null;
  // 🔢 住家 半壊
  housesHalfDestroyed: number | null;
  // 🔢 住家 床上浸水
  housesFloodAbove: number | null;
  // 🔢 住家 床下浸水
  housesFloodBelow: number | null;
  // 🔢 住家 一部破損
  housesPartial: number | null;
  // 🔢 住家合計
  housesTotal: number | null;
}

// 🚒 被害表の1行 (都道府県ごと。合計行は name が "合計")
export interface FdmaDamageRow extends FdmaDamageFigures {
  name: string;
}

// 🚒 避難指示等の状況の1行 (都道府県ごと)。緊急安全確保と
// 避難指示の2群 × (市区町村数・世帯・人数)。発令の無い群は
// 全項目 null
export interface FdmaEvacuationRow {
  name: string;
  // 🔢 緊急安全確保: 市区町村数
  emergencyMunicipalities: number | null;
  // 🔢 緊急安全確保: 世帯
  emergencyHouseholds: number | null;
  // 🔢 緊急安全確保: 人数
  emergencyPersons: number | null;
  // 🔢 避難指示: 市区町村数
  instructionMunicipalities: number | null;
  // 🔢 避難指示: 世帯
  instructionHouseholds: number | null;
  // 🔢 避難指示: 人数
  instructionPersons: number | null;
}

// 🕐 本部の設置・廃止の時点。出典に年が無いため、text は出典
// 表記 (月日時分) のまま保持し、atIso は公表年からの推定年で
// 補った ISO 8601 (DESIGN.md 参照)
export interface FdmaHqMoment {
  text: string;
  atIso: string;
}

// 🏢 都道府県における災害対策本部等の設置状況の1件 (設置→
// 廃止の組)。前報以前に設置され本報で廃止だけが分かる場合は
// established が null、本報時点で存続中なら abolished が null
export interface FdmaHqEntry {
  // 🗾 都道府県名
  prefecture: string;
  // 🏢 本部の種別 (災害対策本部 / 災害警戒本部 など)。読み
  // 取れなかった場合は null
  body: string | null;
  established: FdmaHqMoment | null;
  abolished: FdmaHqMoment | null;
}

// 🚒 消防庁被害報 (1災害 = 1イベント。新しい報が出るたびに
// 同じキーの内容が最新報へ置き換わる)
export interface FdmaEvent extends Omit<A2sEventBase, "kind"> {
  kind: "fdma-report";
  // 🆔 災害の同一視キー素材。PDF ファイル名の stem (末尾の
  // 報数を取り除いたもの)。ファイル名がハッシュ形式の災害
  // では "title-<sha256(標題中核) 先頭16桁>" になる
  // (convert.ts の fdmaKeyStem 参照)。同一視キーは
  // "fdma-report:<stem>"
  stem: string;
  // 📝 標題 (PDF 標題そのもの。数字は半角化し空白は除去)
  title: string;
  // 📝 標題から「（第N報）」を取り除いた中核 (見出し用)
  titleCore: string;
  // 🔢 報数 (第N報の N)
  reportNo: number;
  // 🕐 公表日時 (PDF 記載の公表日時、ISO 8601 JST)
  publishedAt: string;
  // 🏢 発行主体 (消防庁応急対策室 など)。読み取れなかった
  // 場合は null
  issuer: string | null;
  // 🗾 対象地域 (被害表の都道府県を行順に、次に本部設置状況
  // だけに現れる都道府県)
  areas: string[];
  // 🚒 人的・住家被害 (都道府県行と合計行)
  damage: {
    prefectures: FdmaDamageRow[];
    total: FdmaDamageRow;
  };
  // 🏃 避難指示等の状況。表が無い報では prefectures は空で、
  // 全て解除の注記がある場合は note にその文面が入る
  evacuation: {
    note: string | null;
    prefectures: FdmaEvacuationRow[];
    total: FdmaEvacuationRow | null;
  };
  // 🏢 災害対策本部等の設置状況
  hq: FdmaHqEntry[];
  // 🕐 代表時刻 (= publishedAt)
  time: string;
  // 🌐 出典 (被害報 PDF) の URL
  sourceUrl: string;
}

export type FdmaDraft = Omit<FdmaEvent, "id" | "source" | "sources" | "receivedAt" | "updatedAt">;
