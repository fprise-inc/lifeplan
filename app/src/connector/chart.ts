// AI接続口（crates/lifeplan）に同梱する、比較した答えのグラフ（0203）。比較の道具（compare）と同じ道で計算した通りごとの数字から、
// 画面のグラフと同じ見た目の SVG を作る:
// - 座標と目盛りは画面のグラフと同じ関数（presentation/chart.ts の FRAME・domainOf・scaleOf・linePath・spreadX）、線の色は画面の
//   全部のプランを重ねる表示と同じ色（presentation/planColors.ts。暗い画面の色も同じ）、文字・線の色と大きさは画面の色の決め事（app.css）と同じ
//   （app/test/chart-colors.test.ts で確かめる）。線は実線、線の端に丸と通りの文字（A・B…）を置く（色だけに頼らない。画面と同じ）
// - 必ず入れる物: 題・凡例（通りの文字と名前）・単位（万円）・前提の短い注（金利の見込み・物価・運用利回り・相場の想定）・試算の時点と
//   「将来の結果を約束するものではない」旨。「ファイナンシアで試算」の出典は credit を true にしたときだけ（既定は入れない。0207）
// - 比較の道具の系列（compare の series）は、どれも1つの折れ線のグラフ（series と field）にできる。支出の内訳は、表の期間の合計を棒で並べる
//   （expenseBreakdown。0207）
// - お客さまの名前・物の ID は入れない（受け取るのは通りの名前と数字と本人の年齢だけ。家族の呼び方も入れない）
// - 住宅ローンの利息の推移（interest）と金利の推移（rate）のグラフも作れる（0205）。金利は縦の目盛りを % にする（ほかは万円）
// - 外へは何も送らない。接続口が PNG にするときは、同梱の字体（BIZ UDゴシック）だけで描く
// - 画面の部品（preact）・本体の命令は読まない（lint とまとめる道具が止める）。結果が OS で変わる Math の関数は使わない
import { domainOf, FRAME, linePath, scaleOf, spreadX, type Frame, type Scale } from "../presentation/chart.ts";
import { group, man } from "../presentation/format.ts";
import { colorStyle, PLAN_COLOR_DARK } from "../presentation/planColors.ts";
import { mulRate, pctText } from "../workspace/plans/decimal.ts";
import { investmentReturnUsed, type ReturnUseInput } from "../../../engine/src/sdk/returnUse.ts";

/**
 * グラフの種類: 金融資産の推移（折れ線）・住宅ローンの返済額の推移（折れ線）・主な数字の比較（棒）・住宅ローンの利息の推移（折れ線。年額）・
 * 住宅ローンの金利の推移（折れ線。その年の最後の返済に当てた金利。0205）
 */
export type ChartKind = "assets" | "repayment" | "keyFigures" | "interest" | "rate" | "series" | "expenseBreakdown";
export const CHART_KINDS: readonly ChartKind[] = ["assets", "repayment", "keyFigures", "interest", "rate", "series", "expenseBreakdown"];

/**
 * 折れ線にできる年ごとの数字（compare の series・calculate の fields と同じ名前。0207）。title は題の言葉、flow は年額（false は年末の残高）、
 * unit は単位の注の括弧の中、trim は値の無くなった後の年を描かない、zone は 0 未満の範囲に添える言葉
 */
export const SERIES_KEYS = ["income", "takeHome", "taxSi", "expense", "net", "financialAssets", "debt", "shortfall", "loanRepayment", "loanBalance", "loanInterest", "loanRate", "pension", "incomeSalary", "incomeBusiness", "incomePension", "incomeCorporatePension", "incomeRetirement", "incomeBenefit", "incomeRealEstate", "incomeOther", "expenseLiving", "expenseSurplus", "expenseHousing", "expenseEducation", "expenseInsurance", "expenseLumpSum", "expenseCar", "expenseCare", "expenseRealEstate", "expenseOther", "nisaContribution", "nisaBalance"] as const;
export type SeriesKey = (typeof SERIES_KEYS)[number];
export interface SeriesMeta {
  title: string;
  flow: boolean;
  unit: string;
  trim?: boolean;
  zone?: string;
}
export const SERIES: Record<SeriesKey, SeriesMeta> = {
  income: { title: "収入", flow: true, unit: "年額。給与・年金・一時金などの合計" },
  takeHome: { title: "手取り", flow: true, unit: "年額。収入から税・社会保険料を引いた額" },
  taxSi: { title: "税・社会保険料", flow: true, unit: "年額" },
  expense: { title: "支出", flow: true, unit: "年額。税・社会保険料を除く" },
  net: { title: "年間収支", flow: true, unit: "年額。収入 − 税・社会保険料 − 支出", zone: "0未満は赤字" },
  financialAssets: { title: "金融資産", flow: false, unit: "年末の残高", zone: "0未満は不足" },
  debt: { title: "負債の残高", flow: false, unit: "年末の残高。住宅ローンほか世帯の負債の合計", trim: true },
  shortfall: { title: "資金不足", flow: false, unit: "年末。取り崩せる資産が無く足りない額", trim: true },
  loanRepayment: { title: "住宅ローンの返済額", flow: true, unit: "年額。繰上返済・手数料を含む", trim: true },
  loanBalance: { title: "住宅ローン残高", flow: false, unit: "年末の残高", trim: true },
  loanInterest: { title: "住宅ローンの利息", flow: true, unit: "年額。返済のうち利息に充てた額", trim: true },
  loanRate: { title: "住宅ローンの金利", flow: false, unit: "", trim: true },
  pension: { title: "公的年金", flow: true, unit: "年額。世帯の合計。企業年金・個人年金は含まない" },
  incomeSalary: { title: "給与", flow: true, unit: "年額。世帯の合計。賞与込み・税と社会保険料を引く前", trim: true },
  incomeBusiness: { title: "事業所得", flow: true, unit: "年額。世帯の合計", trim: true },
  incomePension: { title: "公的年金", flow: true, unit: "年額。世帯の合計。企業年金・個人年金は含まない" },
  incomeCorporatePension: { title: "企業年金・個人年金", flow: true, unit: "年額。年金で受け取る企業年金・iDeCo・個人年金保険など" },
  incomeRetirement: { title: "退職金", flow: true, unit: "年額" },
  incomeBenefit: { title: "給付・手当", flow: true, unit: "年額" },
  incomeRealEstate: { title: "家賃収入・不動産の売却", flow: true, unit: "年額。住まい以外の不動産" },
  incomeOther: { title: "その他の収入", flow: true, unit: "年額" },
  expenseLiving: { title: "生活費", flow: true, unit: "年額。車の費用・ゆとりの支出は除く" },
  expenseSurplus: { title: "ゆとりの支出", flow: true, unit: "年額。黒字のうち貯まらない分", trim: true },
  expenseHousing: { title: "住居費（ローン・税・修繕）", flow: true, unit: "年額" },
  expenseEducation: { title: "教育費", flow: true, unit: "年額", trim: true },
  expenseInsurance: { title: "保険料", flow: true, unit: "年額。車の保険は除く", trim: true },
  expenseLumpSum: { title: "一時的支出", flow: true, unit: "年額。旅行・家電・冠婚葬祭など" },
  expenseCar: { title: "車の費用", flow: true, unit: "年額。買い替え・維持費・ローンの返済", trim: true },
  expenseCare: { title: "医療・介護の費用", flow: true, unit: "年額", trim: true },
  expenseRealEstate: { title: "不動産の経費・ローン", flow: true, unit: "年額。住まい以外の不動産", trim: true },
  expenseOther: { title: "その他の支出", flow: true, unit: "年額" },
  nisaContribution: { title: "NISAへの積立", flow: true, unit: "年額。つみたて投資枠・成長投資枠・こどもNISA の合計", trim: true },
  nisaBalance: { title: "NISAの残高", flow: false, unit: "年末の残高。こどもNISA・ジュニアNISA・旧NISA を含む", trim: true },
};
/** 収入の内訳（全部足すと income。画面のキャッシュフロー表の収入の行と同じ当て方で、人ごとの行を世帯の合計にした物。0211） */
export const INCOME_KEYS: readonly SeriesKey[] = ["incomeSalary", "incomeBusiness", "incomePension", "incomeCorporatePension", "incomeRetirement", "incomeBenefit", "incomeRealEstate", "incomeOther"];
/** 支出の内訳（全部足すと expense。画面のキャッシュフロー表の支出の行と同じ当て方で、医療・介護だけを「その他の支出」から分けた物） */
export const EXPENSE_KEYS: readonly SeriesKey[] = ["expenseLiving", "expenseSurplus", "expenseHousing", "expenseEducation", "expenseInsurance", "expenseLumpSum", "expenseCar", "expenseCare", "expenseRealEstate", "expenseOther"];
/** グラフの種類ごとの折れ線の数字（series は field で選ぶ） */
const KIND_FIELD: Partial<Record<ChartKind, SeriesKey>> = { assets: "financialAssets", repayment: "loanRepayment", interest: "loanInterest", rate: "loanRate" };

/** 主な数字の比較で選べる数字（compare の keyFigures の項目） */
export type FigureKey = "assetsAtAge" | "minimum" | "loanRepayment" | "loanInterest" | "lifetimeTakeHome" | "lifetimeExpense";
export const FIGURE_KEYS: readonly FigureKey[] = ["assetsAtAge", "minimum", "loanRepayment", "loanInterest", "lifetimeTakeHome", "lifetimeExpense"];
/** 主な数字の比較の既定の数字 */
export const DEFAULT_FIGURES: readonly FigureKey[] = ["assetsAtAge", "minimum", "loanRepayment"];

/** 通り1つ（接続口が compare の答えから渡す。名前と数字だけ） */
export interface ChartVariant {
  label: string;
  /** 年ごとの数字（compare の series と同じ名前。金額は円、loanRate は10進の文字） */
  series: ({ year: number; loanRate?: string | null } & Partial<Record<Exclude<SeriesKey, "loanRate">, number>>)[];
  keyFigures: {
    assetsAtAge?: { age: number; amount: number }[];
    minimum?: { year: number; amount: number };
    loanRepayment?: number;
    loanInterest?: number;
    lifetimeTakeHome?: number;
    lifetimeExpense?: number;
  };
  /** 当てたプランの変更（compare の planChanges。項目の名前と後の値の文） */
  planChanges?: { label: string; to: string }[];
  /** 計算の前提（反映した後の要求の assumptions のうち、物価と運用利回り）。運用利回りは、その率を計算に使う物がある通りだけ（接続口が returnUsed で決める。0260 の追記） */
  assumptions?: { inflation?: { default: string; byYear?: Record<string, string> }; investmentReturn?: { default: string; byYear?: Record<string, string> } };
  /** 重ねた相場の想定・ストレステストの文 */
  stress?: string;
  /** 仮の制度の値で計算した通りの、置き換えた値の名前と効き始める時期の文（接続口が作る。0291） */
  hypothetical?: string;
}

export interface ChartArgs {
  kind: ChartKind;
  theme?: "light" | "dark";
  /** 題（省くと種類ごとの既定） */
  title?: string;
  /** 計算基準月（試算の時点の文） */
  baseMonth: string;
  variants: ChartVariant[];
  /** 年ごとの本人の年齢（基本の通り。年の目盛りの下に出す） */
  selfAges?: Record<string, number>;
  /** 主な数字の比較の数字（既定 DEFAULT_FIGURES） */
  figures?: FigureKey[];
  /** kind が series のときの折れ線の数字（SERIES の名前） */
  field?: SeriesKey;
  /** 「ファイナンシアで試算」の出典を注に入れる（既定 false。試算の時点と、将来の結果を約束するものではない旨はいつも入る。0207） */
  credit?: boolean;
}

export interface ChartOut {
  status: "ok" | "invalid";
  svg?: string;
  title?: string;
  /** 画像の説明（読み上げ・代わりの文） */
  alt?: string;
  width?: number;
  height?: number;
  reason?: string;
}

/** 文字と線の色（画面の色の決め事 app.css の --card・--ink・--ink-2・--line・--line-2・--short-bg・--short-ink。明るい画面と暗い画面） */
export const CHART_THEME = {
  light: { card: "#ffffff", ink: "#1a1d21", ink2: "#3c4450", line: "#cfd4db", line2: "#e3e6ea", shortBg: "#fdecea", shortInk: "#a61b1b" },
  dark: { card: "#1f2329", ink: "#e6e8eb", ink2: "#b9c0c9", line: "#4b535e", line2: "#363c45", shortBg: "#3d2423", shortInk: "#ff8f89" },
} as const;

/** 字体（画面の --font と同じ並び。接続口が PNG にするときは、同梱の BIZ UDゴシックで描く） */
export const CHART_FONT = `"BIZ UDPGothic", "BIZ UDGothic", "Hiragino Sans", "Yu Gothic UI", Meiryo, sans-serif`;

/** 画像の幅（画面のグラフの枠 FRAME と同じ） */
const W = FRAME.width;
const PAD = 16;
/** 線の端の文字を置く分だけ、右の余白を画面の枠より広げる */
const PLOT: Frame = { ...FRAME, right: 44, bottom: 56 };
/** 文字の大きさ（画面の .chart .axis-label 12px・.unit 12px・.ml-end 0.8rem） */
const FS = { title: 19, legend: 13, axis: 12, sub: 11, unit: 12, end: 12.8, note: 11, value: 11 };

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const fx = (n: number): string => n.toFixed(1);
/** 通りの文字（A・B…。画面のプランの文字と同じ書き方） */
export const letterOf = (i: number): string => String.fromCharCode(65 + i);

/** 文字の幅の目安（全角は1字、半角は約0.55字。字体の寸法を読めないので、折り返しと置き場所だけに使う） */
export function textWidth(s: string, size: number): number {
  let w = 0;
  for (const ch of s) w += (ch.codePointAt(0) ?? 0) < 0x2000 ? 0.56 : 1;
  return w * size;
}

/** 幅に収まるように折り返す（句読点「・」「／」「、」の後と空白で切る。切れなければ字で切る） */
export function wrap(s: string, size: number, width: number): string[] {
  const out: string[] = [];
  let line = "";
  const tokens = s.match(/[^・／、。 ]+[・／、。 ]?|[・／、。 ]/g) ?? [s];
  for (const t of tokens) {
    if (textWidth(line + t, size) <= width) {
      line += t;
      continue;
    }
    if (line !== "") out.push(line.trimEnd());
    let rest = t;
    while (textWidth(rest, size) > width) {
      let k = rest.length;
      while (k > 1 && textWidth(rest.slice(0, k), size) > width) k--;
      out.push(rest.slice(0, k));
      rest = rest.slice(k);
    }
    line = rest;
  }
  if (line.trim() !== "") out.push(line.trimEnd());
  return out;
}

/** 折れ線の数字の既定の題（例: 金融資産の推移の比較・年間収支の推移の比較（年額）） */
export const seriesTitle = (k: SeriesKey): string => `${SERIES[k].title}の推移の比較${SERIES[k].flow ? "（年額）" : ""}`;

function defaultTitle(a: ChartArgs): string {
  if (a.kind === "keyFigures") return "主な数字の比較";
  if (a.kind === "expenseBreakdown") return "支出の内訳の比較（表の期間の合計）";
  return seriesTitle(fieldOf(a) ?? "financialAssets");
}

/** 折れ線の数字（グラフの種類から。series は field） */
function fieldOf(a: ChartArgs): SeriesKey | null {
  if (a.kind === "series") return a.field !== undefined && SERIES_KEYS.includes(a.field) ? a.field : null;
  return KIND_FIELD[a.kind] ?? null;
}

function figureLabel(k: FigureKey, v: ChartVariant): string {
  if (k === "assetsAtAge") return `${v.keyFigures.assetsAtAge?.[0]?.age ?? 95}歳時点の金融資産`;
  if (k === "minimum") return "金融資産がいちばん少ない額";
  if (k === "loanRepayment") return "住宅ローンの返済の合計";
  if (k === "loanInterest") return "住宅ローンの利息の合計";
  if (k === "lifetimeTakeHome") return "生涯の手取りの合計";
  return "生涯の支出の合計";
}

function figureValue(k: FigureKey, v: ChartVariant): number | null {
  const f = v.keyFigures;
  if (k === "assetsAtAge") return f.assetsAtAge?.[0]?.amount ?? null;
  if (k === "minimum") return f.minimum?.amount ?? null;
  const x = f[k];
  return typeof x === "number" ? x : null;
}

/** 率の文（例: 年1%。年により変わるときは添える） */
function rateNote(s: { default: string; byYear?: Record<string, string> } | undefined): string | null {
  if (s === undefined) return null;
  return `年${pctText(s.default)}${s.byYear !== undefined && Object.keys(s.byYear).length > 0 ? "（年により変わる）" : ""}`;
}

/** 前提の短い注（金利の見込み・プランの変更・物価・運用利回り・相場の想定・単位・試算の旨と出典） */
export function chartNotes(a: ChartArgs): string[] {
  const notes: string[] = [];
  const changes = a.variants.map((v, i) => {
    // 基本に重ねた通りは、基本の変更の後に通りの変更が並ぶ。同じ項目は後の物（その通りの値）だけを書く
    const all = v.planChanges ?? [];
    const rows = all.filter((c, k) => !all.slice(k + 1).some((x) => x.label === c.label));
    const list = rows.map((c) => `${c.label.replace(/^住宅ローン(\s*\d+（[^）]*）)?の/, "")} ${c.to}`);
    return `${letterOf(i)}: ${list.length > 0 ? list.join("・") : "変更なし"}`;
  });
  if (a.variants.some((v) => (v.planChanges ?? []).length > 0)) notes.push(`通りの違い\u3000${changes.join("／")}`);
  // 物価上昇率は省くと 0（エンジンの入力の決まり）。運用利回りは入力に必ずあるが、その率を使う物（配分も利回りも入れていない運用の口座など）が
  // 無い通りは、接続口が渡さない（提案書の前提の一覧と同じ。0260 の追記）。渡さなければ注に書かない
  const pre = (v: ChartVariant) =>
    [`物価上昇率 ${rateNote(v.assumptions?.inflation ?? { default: "0" })}`, rateNote(v.assumptions?.investmentReturn) !== null ? `運用利回り ${rateNote(v.assumptions?.investmentReturn)}（資産ごとの指定が無いもの）` : null]
      .filter((x) => x !== null)
      .join("・");
  const pres = a.variants.map(pre);
  if (pres.every((p) => p === pres[0])) {
    if ((pres[0] ?? "") !== "") notes.push(`前提\u3000${pres[0]}`);
  } else notes.push(`前提\u3000${pres.map((p, i) => `${letterOf(i)}: ${p || "—"}`).join("／")}`);
  const stress = a.variants.map((v, i) => (v.stress !== undefined && v.stress !== "" ? `${letterOf(i)}: ${v.stress}` : null)).filter((x) => x !== null);
  // 相場の想定はいつも書く（重ねていなければ、その旨。0207）
  notes.push(stress.length > 0 ? `相場などの想定\u3000${stress.join("／")}` : "相場などの想定\u3000相場の下落などは重ねていない（運用利回りのとおりに計算）");
  // 仮の制度の値で計算した通りがあれば必ず書く（法令で決まった値ではない。0291）
  const hypothetical = a.variants.map((v, i) => (v.hypothetical !== undefined && v.hypothetical !== "" ? `${letterOf(i)}: ${v.hypothetical}` : null)).filter((x) => x !== null);
  if (hypothetical.length > 0) notes.push(`仮の制度の値\u3000${hypothetical.join("／")}（法令で決まった値ではない、仮の値による試算）`);
  const field = fieldOf(a);
  notes.push(
    a.kind === "keyFigures"
      ? "単位は万円（万円未満は四捨五入）。生涯の合計・利息の合計は表の期間の合計です。"
      : a.kind === "expenseBreakdown"
        ? "単位は万円（表の期間の合計。税・社会保険料を除く。万円未満は四捨五入）。内訳は画面のキャッシュフロー表の支出の行と同じ分け方です。"
        : field === "loanRate"
          ? "単位は%（年率。その年の最後の返済に当てた住宅ローンの金利）。"
          : `単位は万円（${field !== null && SERIES[field].unit !== "" ? `${SERIES[field].unit}。` : ""}万円未満は四捨五入）。`,
  );
  notes.push(creditNote(a.baseMonth, a.credit === true));
  return notes;
}

/** 試算の時点と、将来の結果を約束するものではない旨（いつも入れる）。credit なら「ファイナンシアで試算」の出典を前に付ける（0207） */
export function creditNote(baseMonth: string, credit: boolean): string {
  const [y, m] = baseMonth.split("-");
  const when = `${Number(y)}年${Number(m)}月時点の入力による試算で、将来の結果を約束するものではありません`;
  return credit ? `ファイナンシアで試算（${when}）` : `${when}。`;
}

interface Svg {
  parts: string[];
  y: number;
}

const text = (x: number, y: number, s: string, attrs: string): string => `<text x="${fx(x)}" y="${fx(y)}" ${attrs}>${esc(s)}</text>`;

/** 線と端の丸の色（暗い画面は画面と同じ明るい色） */
function lineColor(i: number, theme: "light" | "dark"): string {
  const c = colorStyle(i).color;
  return theme === "dark" ? (PLAN_COLOR_DARK[c] ?? c) : c;
}

/** 凡例（通りの文字・線の見本・名前。幅に収まらなければ次の行へ） */
function legend(svg: Svg, a: ChartArgs, theme: "light" | "dark", bars: boolean): void {
  const t = CHART_THEME[theme];
  let x = PAD;
  let y = svg.y + 16;
  for (const [i, v] of a.variants.entries()) {
    const label = `${letterOf(i)}\u3000${v.label}`;
    const w = 34 + 8 + textWidth(label, FS.legend) + 22;
    if (x + w > W - PAD && x > PAD) {
      x = PAD;
      y += 22;
    }
    const c = lineColor(i, theme);
    if (bars) svg.parts.push(`<rect x="${fx(x + 4)}" y="${fx(y - 10)}" width="26" height="14" rx="2" fill="${c}"/>`);
    else {
      svg.parts.push(`<line x1="${fx(x + 1)}" x2="${fx(x + 33)}" y1="${fx(y - 4)}" y2="${fx(y - 4)}" stroke="${c}" stroke-width="3"/>`);
      svg.parts.push(`<circle cx="${fx(x + 17)}" cy="${fx(y - 4)}" r="4.2" fill="${c}" stroke="${t.card}" stroke-width="1.2"/>`);
    }
    svg.parts.push(text(x + 42, y, label, `font-size="${FS.legend}" font-weight="700" fill="${t.ink}" data-legend="${letterOf(i)}"`));
    x += w;
  }
  svg.y = y + 12;
}

/**
 * 縦の目盛りの単位（万円。金利のグラフは %）。金利は1億分の1（0.000001%）を1円として目盛りの関数に渡すので、目盛り（万の単位）は 0.01% の数
 */
interface Unit {
  label: string;
  tick: (tk: number) => string;
}
const MAN: Unit = { label: "（万円）", tick: (tk) => `${tk < 0 ? "▲" : ""}${group(tk)}` };
const PCT: Unit = { label: "（%）", tick: (tk) => `${tk < 0 ? "▲" : ""}${String(Math.abs(tk) / 100)}` };

/** 金利（10進の文字）を、目盛りの関数に渡す数（1億分の1＝1。0.0065 → 650,000）にする（浮動小数点を使わない） */
const rateValue = (r: string | undefined): number | undefined => (r === undefined ? undefined : Number(mulRate(r, "100000000")));

/** 縦の目盛り・格子・単位（画面の MainChart.tsx と同じ形） */
function axes(svg: Svg, s: Scale, f: Frame, top: number, theme: "light" | "dark", unit: Unit = MAN): void {
  const t = CHART_THEME[theme];
  svg.parts.push(text(f.left - 8, top + f.top - 10, unit.label, `font-size="${FS.unit}" font-weight="700" fill="${t.ink2}" text-anchor="end" data-unit=""`));
  for (const tk of s.ticks) {
    const y = top + s.y(tk * 10000);
    svg.parts.push(`<line x1="${fx(f.left)}" x2="${fx(f.width - f.right)}" y1="${fx(y)}" y2="${fx(y)}" stroke="${tk === 0 ? t.ink : t.line2}" stroke-width="${tk === 0 ? 2 : 1}"/>`);
    svg.parts.push(text(f.left - 8, y + 4, unit.tick(tk), `font-size="${FS.axis}" fill="${t.ink2}" text-anchor="end"`));
  }
}

/** 年の目盛りと本人の年齢の段（画面の AgeAxis.tsx と同じ並び。5年ごと） */
function years(svg: Svg, s: Scale, f: Frame, top: number, ys: readonly number[], ages: Record<string, number> | undefined, theme: "light" | "dark"): void {
  const t = CHART_THEME[theme];
  const yearY = top + f.height - f.bottom + 18;
  const step = ys.length > 40 ? 10 : 5;
  for (const [i, y] of ys.entries()) {
    // 最初の年と、step の倍数の年（最初の年に近すぎる倍数の年は、文字が重なるので出さない）
    if (i !== 0 && (y % step !== 0 || (i < 3 && (ys[0] as number) % step !== 0))) continue;
    svg.parts.push(text(s.x(i), yearY, String(y), `font-size="${FS.axis}" fill="${t.ink2}" text-anchor="middle"`));
    const age = ages?.[String(y)];
    if (age !== undefined) svg.parts.push(text(s.x(i), yearY + 16, `${age}歳`, `font-size="${FS.sub}" fill="${t.ink2}" text-anchor="middle"`));
  }
  if (ages !== undefined && Object.keys(ages).length > 0) svg.parts.push(text(f.left - 14, yearY + 16, "ご本人", `font-size="10" fill="${t.ink2}" text-anchor="end"`));
}

/** 折れ線（金融資産・返済額）。値の無い年は 0 にしない（その通りの表の年だけ描く） */
function lines(svg: Svg, a: ChartArgs, pick: (p: ChartVariant["series"][number]) => number | undefined, theme: "light" | "dark", trimZeroTail: boolean, zone: string | null, unit: Unit = MAN): boolean {
  const t = CHART_THEME[theme];
  const all = [...new Set(a.variants.flatMap((v) => v.series.map((p) => p.year)))].sort((x, y) => x - y);
  let ys = all;
  if (trimZeroTail) {
    // 返済額: どの通りも返済の無くなった後の年は描かない（いちばん遅く返し終える年まで）
    const last = Math.max(...a.variants.flatMap((v) => v.series.filter((p) => (pick(p) ?? 0) > 0).map((p) => p.year)), -Infinity);
    if (!Number.isFinite(last)) return false;
    ys = all.filter((y) => y <= last);
  }
  if (ys.length < 2) return false;
  const vals = a.variants.map((v) => ys.map((y) => pick(v.series.find((p) => p.year === y) ?? { year: y })));
  const s = scaleOf(domainOf(vals.map((l) => l.filter((x): x is number => x !== undefined))), ys.length, PLOT);
  const top = svg.y;
  axes(svg, s, PLOT, top, theme, unit);
  years(svg, s, PLOT, top, ys, a.selfAges, theme);
  svg.parts.push(`<g transform="translate(0 ${fx(top)})">`);
  // 0未満の範囲: 線には塗りを付けず、薄い地と言葉で示す（画面の全部のプランを重ねる表示と同じ。範囲が狭ければ言葉は出さない）
  if (zone !== null && s.min < 0) {
    const y0 = s.y(0);
    const y1 = s.y(s.min * 10000);
    svg.parts.push(`<rect x="${fx(PLOT.left)}" y="${fx(y0)}" width="${fx(PLOT.width - PLOT.left - PLOT.right)}" height="${fx(Math.max(0, y1 - y0))}" fill="${t.shortBg}" opacity="0.55"/>`);
    if (y1 - y0 > 28) svg.parts.push(text(PLOT.left + 6, y1 - 7, `↓ ${zone}`, `font-size="${FS.unit}" font-weight="700" fill="${t.shortInk}" data-zone=""`));
  }
  const ends: { i: number; x: number; y: number }[] = [];
  // 重ね順: 基本（A）をいちばん下に
  for (const [i, l] of vals.entries()) {
    const idx = l.map((x, j) => (x !== undefined ? j : -1)).filter((j) => j >= 0);
    if (idx.length === 0) continue;
    const first = idx[0] as number;
    const last = idx[idx.length - 1] as number;
    const run = l.slice(first, last + 1).map((x) => x ?? 0);
    const shifted: Scale = { ...s, x: (j) => s.x(j + first) };
    const c = lineColor(i, theme);
    svg.parts.push(`<path d="${linePath(run, shifted)}" fill="none" stroke="${c}" stroke-width="3" stroke-linejoin="round" data-line="${letterOf(i)}"/>`);
    svg.parts.push(`<circle cx="${fx(s.x(last))}" cy="${fx(s.y(l[last] ?? 0))}" r="5.5" fill="${c}" stroke="${t.card}" stroke-width="1.5"/>`);
    ends.push({ i, x: s.x(last), y: s.y(l[last] ?? 0) });
  }
  // 線の右端の通りの文字（重なるときは縦にずらす。画面と同じ spreadX）
  const placed = spreadX(
    ends.map((e) => e.y),
    15,
    PLOT.top,
    PLOT.height - PLOT.bottom,
  );
  for (const [k, e] of ends.entries()) {
    svg.parts.push(text(e.x + 10, (placed[k] ?? e.y) + 4.5, letterOf(e.i), `font-size="${FS.end}" font-weight="700" fill="${lineColor(e.i, theme)}" stroke="${t.card}" stroke-width="3" paint-order="stroke" data-end="${letterOf(e.i)}"`));
  }
  svg.parts.push("</g>");
  svg.y = top + PLOT.height + 6;
  return true;
}

/** 棒のまとまり（数字ごと。通りごとの値と、まとまりの下の言葉） */
interface BarGroup {
  key: string;
  label: string;
  values: (number | null)[];
}

/** 主な数字の比較のまとまり（値の無い数字は出さない） */
function figureGroups(a: ChartArgs, figures: readonly FigureKey[]): BarGroup[] {
  return figures
    .filter((k) => a.variants.some((v) => figureValue(k, v) !== null))
    .map((k) => ({ key: k, label: figureLabel(k, a.variants[0] as ChartVariant), values: a.variants.map((v) => figureValue(k, v)) }));
}

/** 支出の内訳の表の期間の合計（どの通りでも 0 の内訳は出さない。0207） */
export function expenseGroups(a: ChartArgs): BarGroup[] {
  return EXPENSE_KEYS.map((k) => ({ key: k, label: SERIES[k].title, values: a.variants.map((v) => v.series.reduce((s, p) => s + (typeof p[k] === "number" ? (p[k] as number) : 0), 0)) })).filter((g) => g.values.some((x) => x !== 0));
}

/** 棒（まとまりごとに、通りごとの棒を並べ、棒の上に万円の数を書く。主な数字の比較・支出の内訳） */
function bars(svg: Svg, a: ChartArgs, groups: readonly BarGroup[], theme: "light" | "dark"): boolean {
  const t = CHART_THEME[theme];
  if (groups.length === 0) return false;
  const keys = groups.map((g) => g.key);
  const vals = groups.map((g) => g.values);
  const f: Frame = { ...PLOT, right: 16, bottom: 46 };
  const s = scaleOf(domainOf(vals.map((l) => l.filter((x): x is number => x !== null))), keys.length, f);
  const top = svg.y;
  axes(svg, s, f, top, theme);
  svg.parts.push(`<g transform="translate(0 ${fx(top)})">`);
  const n = a.variants.length;
  const gw = s.band * 0.78;
  const bw = gw / n;
  for (const [g, k] of keys.entries()) {
    const cx = s.x(g);
    for (const [i, v] of (vals[g] ?? []).entries()) {
      if (v === null) continue;
      const x = cx - gw / 2 + bw * i;
      const y0 = s.y(0);
      const y1 = s.y(v);
      const c = lineColor(i, theme);
      svg.parts.push(`<rect x="${fx(x + 1)}" y="${fx(Math.min(y0, y1))}" width="${fx(Math.max(1, bw - 2))}" height="${fx(Math.max(1, Math.abs(y1 - y0)))}" fill="${c}" data-bar="${k}:${letterOf(i)}"/>`);
      const label = man(v);
      const ty = v >= 0 ? y1 - 4 : y1 + FS.value + 2;
      svg.parts.push(text(x + bw / 2, ty, label, `font-size="${n > 4 ? 9.5 : FS.value}" font-weight="700" fill="${t.ink}" text-anchor="middle"`));
      svg.parts.push(text(x + bw / 2, f.height - f.bottom + 14, letterOf(i), `font-size="${FS.sub}" font-weight="700" fill="${c}" text-anchor="middle"`));
    }
    const label = (groups[g] as BarGroup).label;
    const ls = wrap(label, FS.axis, s.band - 8);
    ls.forEach((l, j) => svg.parts.push(text(cx, f.height - f.bottom + 30 + j * 14, l, `font-size="${FS.axis}" font-weight="700" fill="${t.ink2}" text-anchor="middle"`)));
  }
  svg.parts.push("</g>");
  svg.y = top + f.height + 6;
  return true;
}

/**
 * 横の棒（支出の内訳。0207）: 内訳ごとのまとまりに、通りごとの横の棒を並べ、棒の先に万円の数を書く（内訳が多くても名前と数が重ならない）。
 * 目盛りは画面のグラフと同じ関数（domainOf）、色は折れ線と同じ通りの色
 */
function hbars(svg: Svg, a: ChartArgs, groups: readonly BarGroup[], theme: "light" | "dark"): boolean {
  const t = CHART_THEME[theme];
  if (groups.length === 0) return false;
  const n = a.variants.length;
  const d = domainOf(groups.map((g) => g.values.filter((x): x is number => x !== null)));
  const labelW = 138;
  const x0 = PAD + labelW + 16;
  const x1 = W - PAD - 58;
  const X = (yen: number) => x0 + ((yen / 10000 - d.min) / (d.max - d.min)) * (x1 - x0);
  const barH = n > 4 ? 9 : 13;
  const gap = 14;
  const rowH = n * barH + gap;
  const top = svg.y + 30;
  const bottom = top + groups.length * rowH;
  // 目盛り（上に万円の数と単位、縦の格子）
  svg.parts.push(text(x0, top - 22, "（万円）", `font-size="${FS.unit}" font-weight="700" fill="${t.ink2}" text-anchor="end" data-unit=""`));
  for (let tk = Math.ceil(d.min / d.step - 1e-9) * d.step; tk <= d.max + d.step / 1e6; tk += d.step) {
    const v = Math.round(tk);
    const x = X(v * 10000);
    svg.parts.push(`<line x1="${fx(x)}" x2="${fx(x)}" y1="${fx(top - 4)}" y2="${fx(bottom - gap / 2)}" stroke="${v === 0 ? t.ink : t.line2}" stroke-width="${v === 0 ? 2 : 1}"/>`);
    svg.parts.push(text(x, top - 8, `${v < 0 ? "▲" : ""}${group(Math.abs(v))}`, `font-size="${FS.axis}" fill="${t.ink2}" text-anchor="middle"`));
  }
  for (const [g, grp] of groups.entries()) {
    const gy = top + g * rowH;
    const ls = wrap(grp.label, FS.axis, labelW);
    const mid = gy + (n * barH) / 2;
    ls.forEach((l, j) => svg.parts.push(text(PAD, mid + 4 + (j - (ls.length - 1) / 2) * 14, l, `font-size="${FS.axis}" font-weight="700" fill="${t.ink2}"`)));
    for (const [i, v] of grp.values.entries()) {
      if (v === null) continue;
      const y = gy + i * barH;
      const c = lineColor(i, theme);
      const xa = X(0);
      const xb = X(v);
      svg.parts.push(`<rect x="${fx(Math.min(xa, xb))}" y="${fx(y + 1)}" width="${fx(Math.max(1, Math.abs(xb - xa)))}" height="${fx(barH - 2)}" fill="${c}" data-bar="${grp.key}:${letterOf(i)}"/>`);
      svg.parts.push(text(x0 - 6, y + barH - 2.5, letterOf(i), `font-size="${n > 4 ? 9 : FS.sub}" font-weight="700" fill="${c}" text-anchor="end"`));
      svg.parts.push(text(Math.max(xa, xb) + 4, y + barH - 2.5, man(v), `font-size="${n > 4 ? 9 : FS.value}" font-weight="700" fill="${t.ink}"`));
    }
  }
  svg.y = bottom + 4;
  return true;
}

/** 画像の説明（読み上げ・代わりの文）: 題と、通りごとの主な数字 */
function altText(a: ChartArgs, title: string): string {
  const per = a.variants.map((v, i) => {
    const at = v.keyFigures.assetsAtAge?.[0];
    // 利息・金利のグラフは、利息の合計も書く（0205）
    const interest = (a.kind === "interest" || a.kind === "rate") && v.keyFigures.loanInterest !== undefined ? `住宅ローンの利息の合計${man(v.keyFigures.loanInterest)}万円` : null;
    // 支出の内訳のグラフは、内訳ごとの合計を書く（0207）
    const breakdown = a.kind === "expenseBreakdown" ? expenseGroups(a).map((g) => `${g.label}${man(g.values[i] ?? 0)}万円`).join("・") : null;
    const parts = [breakdown, at !== undefined ? `${at.age}歳時点の金融資産${man(at.amount)}万円` : null, v.keyFigures.loanRepayment !== undefined ? `住宅ローンの返済の合計${man(v.keyFigures.loanRepayment)}万円` : null, interest].filter((x) => x !== null && x !== "");
    return `${letterOf(i)}（${v.label}）${parts.length > 0 ? `: ${parts.join("・")}` : ""}`;
  });
  return `${title}。${per.join("。")}。`;
}

/** グラフの SVG（argsJson は ChartArgs。戻り値は JSON の文字 ChartOut） */
/**
 * 通りごとの要求（JSON の配列の文字。計算しなかった通りは null）で、運用利回り（配分も利回りも入れていない運用の口座の率）を計算に使う物があるか。
 * 接続口（crates/lifeplan の chart.rs）が、グラフの注に運用利回りを書く通りを決めるのに使う（提案書の前提の一覧と同じ関数。0260 の追記）。
 * 分からない通り（null・読めない形）は「使う」。戻り値は真偽の配列の JSON の文字
 */
export function returnUsed(reqsJson: string, _a: string, _b: string): string {
  void _a;
  void _b;
  const reqs = JSON.parse(reqsJson) as unknown;
  if (!Array.isArray(reqs)) return JSON.stringify([]);
  return JSON.stringify(
    reqs.map((r: unknown) => {
      const input = (r as { input?: unknown } | null)?.input;
      if (typeof input !== "object" || input === null || typeof (input as { household?: unknown }).household !== "object") return true;
      return investmentReturnUsed(input as ReturnUseInput);
    }),
  );
}

export function chart(argsJson: string, _a: string, _b: string): string {
  void _a;
  void _b;
  const a = JSON.parse(argsJson) as ChartArgs;
  const out = (o: ChartOut) => JSON.stringify(o);
  if (!CHART_KINDS.includes(a.kind)) return out({ status: "invalid", reason: `グラフの種類は ${CHART_KINDS.join("・")} のどれかです。` });
  if (a.variants.length === 0) return out({ status: "invalid", reason: "通りがありません。" });
  const theme = a.theme === "dark" ? "dark" : "light";
  const t = CHART_THEME[theme];
  if (a.kind === "series" && fieldOf(a) === null) return out({ status: "invalid", reason: `series のグラフの数字（field）は ${SERIES_KEYS.join("・")} のどれかです。` });
  const title = (a.title ?? "").trim() !== "" ? (a.title as string).trim() : defaultTitle(a);
  const svg: Svg = { parts: [], y: 0 };
  // 題（長ければ折り返す）
  const tl = wrap(title, FS.title, W - PAD * 2);
  tl.forEach((l, j) => svg.parts.push(text(PAD, 30 + j * 25, l, `font-size="${FS.title}" font-weight="700" fill="${t.ink}" data-title=""`)));
  svg.y = 30 + (tl.length - 1) * 25 + 8;
  legend(svg, a, theme, a.kind === "keyFigures" || a.kind === "expenseBreakdown");
  const field = fieldOf(a);
  const drawn =
    a.kind === "keyFigures"
      ? bars(svg, a, figureGroups(a, a.figures !== undefined && a.figures.length > 0 ? a.figures.filter((k) => FIGURE_KEYS.includes(k)) : DEFAULT_FIGURES), theme)
      : a.kind === "expenseBreakdown"
        ? hbars(svg, a, expenseGroups(a), theme)
        : field === "loanRate"
          ? lines(svg, a, (p) => rateValue(p.loanRate ?? undefined), theme, true, null, PCT)
          : field !== null
            ? lines(svg, a, (p) => p[field] as number | undefined, theme, SERIES[field].trim === true, SERIES[field].zone ?? null)
            : false;
  if (!drawn)
    return out({
      status: "invalid",
      reason:
        field === "loanRepayment" || field === "loanInterest" || field === "loanBalance"
          ? "どの通りにも住宅ローンの返済がありません。"
          : field === "loanRate"
            ? "どの通りにも、その年の金利が1つに決まる住宅ローンの返済がありません（金利の違う住宅ローンを2本以上返している年は描きません）。"
            : field !== null && SERIES[field].trim === true
              ? `どの通りにも${SERIES[field].title}がありません。`
              : "描ける数字がありません。",
    });
  // 注（前提・単位・試算の旨と出典）
  const noteLines = chartNotes(a).flatMap((n) => wrap(n, FS.note, W - PAD * 2));
  svg.y += 6;
  svg.parts.push(`<line x1="${PAD}" x2="${W - PAD}" y1="${fx(svg.y)}" y2="${fx(svg.y)}" stroke="${t.line}" stroke-width="1"/>`);
  svg.y += 4;
  for (const l of noteLines) {
    svg.y += 16;
    svg.parts.push(text(PAD, svg.y, l, `font-size="${FS.note}" fill="${t.ink2}" data-note=""`));
  }
  const height = Math.ceil(svg.y + 14);
  const alt = altText(a, title);
  const body = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${height}" width="${W}" height="${height}" role="img" aria-label="${esc(title)}" font-family="${esc(CHART_FONT)}" data-chart="${a.kind}"${field !== null && a.kind === "series" ? ` data-field="${field}"` : ""} data-theme="${theme}">`,
    `<title>${esc(title)}</title>`,
    `<desc>${esc(alt)}</desc>`,
    `<rect width="${W}" height="${height}" fill="${t.card}"/>`,
    ...svg.parts,
    "</svg>",
  ].join("\n");
  return out({ status: "ok", svg: body, title, alt, width: W, height });
}
