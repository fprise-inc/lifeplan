// AI接続口（crates/lifeplan）に同梱する、合算BS（経営者個人と会社のバランスシート）の読み方（get_combined_bs。0264）。
// - 家計の側は、画面の資産と負債のタブと同じ関数（workspace/balanceTab.ts の bsPlan）で作った現状のプランの今の年の年末のバランスシートを、
//   画面と同じ関数（extensions/run.ts の householdNow）で束に渡す形にする。将来の時点・プラン別の合算は作らない（会社の見通しは作らない。0107）
// - 会社の数字は、世帯ファイルの拡張領域の値を、画面が世帯を開くときと同じく束の宣言で確認して読み（extensions/fields.ts の readExtValue）、
//   束の計算の部品（sdk/examples/extensions/combined-bs/parts/combinedBs.ts の combinedBs）にそのまま渡す。画面の見るもの・提案書の章と同じ部品
// - 出す条件のうち、世帯の側（役員として働く人がいる・会社の数字を入れた）は、ここでも画面と同じ関数で確認する（機能を有効にするコードと
//   事務所の設定の印は、アプリ本体が確認してから会社の数字を渡す）
// - 返すのは円の整数（何か月分だけは小数第1位）。科目の鍵と名前は決まった言葉だけで、世帯の物の ID・FP の書いた文は入らない
// - 画面の部品（preact）・本体の命令・保存の部品は読まない（lint とまとめる道具が止める）
import type { EngineRequest, PreviewResult } from "../engine/types.ts";
import { BS_DEBT_GROUPS, BS_GROUP_LABEL, type BsGroup, type ExtFieldsDecl } from "../../../report/src/index.ts";
import companyFields from "../../../sdk/examples/extensions/combined-bs/fields/company.json";
import { COMBINED_KEY, combinedBs, hasCompanyAmounts, readCombinedInput, type CombinedBs, type CombinedColumn } from "../../../sdk/examples/extensions/combined-bs/parts/combinedBs.ts";
import { balanceView } from "../../../sdk/examples/extensions/combined-bs/parts/view.ts";
import { bsPlan } from "../workspace/balanceTab.ts";
import { readExtValue } from "../workspace/extensions/fields.ts";
import { householdNow } from "../workspace/extensions/run.ts";
import { hasExecutive } from "../workspace/input/officer.ts";

/** 答えの形の版（試験版。0001 の試験版の規則） */
export const COMBINED_SCHEMA = "combined-bs@1.0";

/** 科目の1行（円の整数） */
export interface CombinedLine {
  key: string;
  label: string;
  /** 分け方（groups の鍵） */
  group: BsGroup;
  amount: number;
}

/** 1枚のバランスシート */
export interface CombinedSheet {
  name: string;
  assets: CombinedLine[];
  liabilities: CombinedLine[];
  totalAssets: number;
  totalLiabilities: number;
  netWorth: number;
}

export interface CombinedAnswer {
  schema: string;
  status: "ok";
  /** 会社の数字の基準日（試算表の月末。YYYY-MM。入れていなければ null）と、その文 */
  asOf: string | null;
  asOfLabel: string | null;
  /** 家計の側の時点（現状のプランの今の年の年末） */
  householdAt: { year: number; label: string };
  /** 分け方の名前（合算BS の見るものと同じ。会社の科目は「現預金・すぐ使えるお金」「そのほかの資産（換金しにくいもの）」「借入金など」に入る） */
  groups: Partial<Record<BsGroup, string>>;
  /** 3つの段: ①並べる2枚・②相殺後の2枚・③合算1枚 */
  steps: {
    side: { owner: CombinedSheet; company: CombinedSheet };
    netted: { owner: CombinedSheet; company: CombinedSheet };
    combined: CombinedSheet;
  };
  /** 相殺した4つの組（両側の額。合っているかは万円の単位で見る。画面の表と同じ） */
  pairs: { key: string; label: string; owner: { label: string; amount: number }; company: { label: string; amount: number }; matched: boolean; difference: number }[];
  /** 合算の純資産の内訳（会社の財産＝剰余金・ほかの株主の出資・個人の財産。合計は合算の純資産）。parts は図の箱の中の積み方（どれも0以上のときだけ） */
  netWorth: { company: number; others: number; owner: number; total: number; parts: { key: string; label: string; amount: number }[] | null };
  /** 何か月分（現預金 ÷ 毎月の固定の支出。総合・個人・会社） */
  indicators: { key: string; label: string; cash: number; monthly: number | null; months: number | null; text: string }[];
  /** 会社の段階の1文（選んでいなければ null） */
  stage: { label: string; text: string } | null;
  /** 実力に直した額（入れた項目だけ）と、直した額で並べたか */
  restated: { used: boolean; rows: { key: string; label: string; book: number | null; adjusted: number }[] };
  /** お知らせ（組の額が合わない・会社の資産と負債＋純資産が合わない・連帯保証の扱い） */
  notices: string[];
}

/** 合算BS を出さない理由（世帯の側）。noExecutive: 役員として働く人がいない・noCompany: 会社の数字が入っていない・noHousehold: 家計のバランスシートを作れない */
export type CombinedMissing = { schema: string; status: "noExecutive" | "noCompany" | "noHousehold" };

const isDebt = (g: BsGroup) => BS_DEBT_GROUPS.includes(g);

function sheet(c: CombinedColumn): CombinedSheet {
  const line = (l: CombinedColumn["lines"][number]): CombinedLine => ({ key: l.key, label: l.label, group: l.group, amount: l.amount });
  return {
    name: c.name,
    assets: c.lines.filter((l) => !isDebt(l.group)).map(line),
    liabilities: c.lines.filter((l) => isDebt(l.group)).map(line),
    totalAssets: c.totalAssets,
    totalLiabilities: c.totalLiabilities,
    netWorth: c.netWorth,
  };
}

/** 組の両側が合っているか（画面の相殺の表と同じく、万円の単位で見る） */
const matched = (owner: number, company: number) => Math.round(owner / 10000) === Math.round(company / 10000);

/**
 * 合算BS の答え。req は計算の前の処理をする前の要求（画面の資産と負債のタブと同じ）、table はその計算の表、raw は世帯ファイルの拡張領域の
 * 会社の数字（ext["ext.official.combinedBs"] の値。アプリ本体が出す条件を確認してから渡す）
 */
export function combinedAnswer(req: EngineRequest, table: PreviewResult["table"], raw: unknown): CombinedAnswer | CombinedMissing {
  const missing = (status: CombinedMissing["status"]): CombinedMissing => ({ schema: COMBINED_SCHEMA, status });
  if (!hasExecutive(req.input.household)) return missing("noExecutive");
  // 束の宣言（画面が同梱の公式の拡張として読むのと同じファイル。同梱の束の一覧〔official.ts〕は、まとめた JS に外の部品が入るので読まない）
  const value = readExtValue(companyFields as ExtFieldsDecl, raw);
  const input = readCombinedInput(value);
  if (input === null || !hasCompanyAmounts(input)) return missing("noCompany");
  // 家計の側: 資産と負債のタブの現状のプランの今の年（画面の extViews と同じ）
  const now = bsPlan({ key: "A", letter: "A", name: "", title: "現状", base: true, req, table }).years[0];
  if (now === undefined) return missing("noHousehold");
  const home = householdNow(now);
  const r: CombinedBs = combinedBs(input, home);
  // 分け方の名前は、見るもの（view.balance）と同じ
  const view = balanceView({ values: { [COMBINED_KEY]: value }, balance: { now: home } });
  const groups: Partial<Record<BsGroup, string>> = {};
  for (const g of Object.keys(BS_GROUP_LABEL) as BsGroup[]) groups[g] = view.groups?.[g]?.name ?? BS_GROUP_LABEL[g];
  return {
    schema: COMBINED_SCHEMA,
    status: "ok",
    asOf: input.asOf,
    asOfLabel: r.asOfLabel,
    householdAt: { year: home.at.year, label: `${home.at.year}年の年末（現状のプラン。入力した値から）` },
    groups,
    steps: {
      side: { owner: sheet(r.side[0]), company: sheet(r.side[1]) },
      netted: { owner: sheet(r.netted[0]), company: sheet(r.netted[1]) },
      combined: sheet(r.combined),
    },
    pairs: r.pairs.map((p) => ({ key: p.key, label: p.label, owner: { label: p.ownerLabel, amount: p.owner }, company: { label: p.companyLabel, amount: p.company }, matched: matched(p.owner, p.company), difference: p.owner - p.company })),
    netWorth: { ...r.netWorth, parts: r.combined.netParts === undefined ? null : r.combined.netParts.map((x) => ({ key: x.key, label: x.label, amount: x.amount })) },
    indicators: r.indicators.map((x) => ({ key: x.key, label: x.label, cash: x.cash, monthly: x.monthly, months: x.months, text: x.text })),
    stage: r.stage,
    restated: { used: r.restated.used, rows: r.restated.rows.map((x) => ({ key: x.key, label: x.label, book: x.book, adjusted: x.adjusted })) },
    notices: [...r.notices],
  };
}

/** 接続口から呼ぶ入口（previewJson は表示の形の計算の出力、reqJson は計算の前の処理をする前の要求、companyJson は会社の数字）。戻り値は JSON の文字 */
export function combined(previewJson: string, reqJson: string, companyJson: string): string {
  const preview = JSON.parse(previewJson) as PreviewResult;
  const req = JSON.parse(reqJson) as EngineRequest;
  return JSON.stringify(combinedAnswer(req, preview.table, JSON.parse(companyJson) as unknown));
}
