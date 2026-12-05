// 主画面で動かせる項目（「動かす項目」）の一覧。
// - 対策の固定の項目（働く最後の年齢・年金の受け取り開始・NISA・生活費）と、配偶者の働き方と年収（0084）
// - よく使う項目（住宅ローンの借入額か繰上返済・金利・変動金利の上昇・資産運用の配分）
// - 入力の項目の定義（input/stages/ の欄）から作る、数の欄すべて（FP顧問料の単発・継続の額の欄は、見出し「対策」の対策「FP顧問料」。0288）
// 動かした値は案（plans.ts）の差分にだけ入り、入力（現状）は変えない（0008 の5）
import type { Debt, EngineRequest, ReturnShift } from "../../engine/types.ts";
import { group } from "../../presentation/format.ts";
import type { DemoHousehold } from "../catalog.ts";
import { allFields, resolveTimepoint, type FieldDef, type StageDef } from "../input/form.ts";
import { mutate, reemploymentOf, type WorkingHousehold } from "../input/household.ts";
import { ACCOUNT_KINDS, accountLabelOf, EMPLOYMENT_TYPES, memberLabel } from "../input/labels.ts";
import { businessEstimate, ensureResidentTax, salaryAge, salaryEstimate } from "../input/estimates.ts";
import { isAutoSmr } from "../input/smr.ts";
import { convertPeriod } from "../input/stages/work.ts";
import { ageReachedMonth } from "../levers.ts";
import type { Option } from "../input/form.ts";
import type { Box, EmploymentPeriod, Household, Member, Timepoint } from "../../engine/types.ts";
import { buildStages, STAGE_ORDER } from "../input/stages/index.ts";
import { amountText, pctFromRate, sameRate } from "../input/units.ts";
import { addMonths, categorySum, LEVER_KEYS, leverLivingOf, parseYm, pensionClaimMonth, pensionStarted, readLevers, retireOffAge, type LeverKey, type LeverValues } from "../levers.ts";
import { roles } from "../roles.ts";
import { keyOf, resolveKey, type Reading } from "../store/readings.ts";
import { bucketShares, expectedReturn, type MixPart } from "./allocation.ts";
import { addRate, cmpRate, nonNegative, pctText, subRate } from "./decimal.ts";
import { ageAt } from "../levers.ts";
import { setSurplusRatio, surplusRatioOf } from "../surplus.ts";
import { independenceOf } from "../input/livingStages.ts";
import { accountsOf, drawdownOf, drawdownStartDefault, INVEST_KINDS, methodOf, NOT_FINANCIAL, portfolioOf, rateOf, rateText, setDrawdown, setStopAge, stopAgeOf, stopAgeOrEstimate, stopEstimateOf, totalViewOf, valueOf } from "../input/savings/model.ts";
import { clampRate, GROWTH_RANGE, RETURN_RANGE, type PctRange } from "../input/rateRanges.ts";
import { rateText as loanRateText } from "../input/loanMath.ts";
import { isVariableNow, outlookBase, OUTLOOK_STEP_MONTHS, rateOutlookAdds, rateOutlooks, setRateOutlook } from "../input/stages/housingLoans.ts";
import { COURSE_PRESETS, courseField, educationFinished, presetOutsideStages } from "../input/stages/education.ts";
import { stageEnded } from "../input/fill.ts";
import { SCHOOL_STAGES, SECTORS } from "../input/labels.ts";

/** 変動金利の上乗せ（前提の assumptions.loanRateShifts の1件） */
export interface RateShift {
  /** 上乗せの幅（率） */
  add: string;
  /** 上乗せが始まる月 "YYYY-MM" */
  from: string;
}

/**
 * 変動金利の見込み（住宅ローン1本の金利の上がり方）: 今の金利（これから借りるなら借入の月の金利）からの上乗せを、今（借入の月）から
 * 5年ごとに並べた物（10進の文字列。adds[0] が5年後、adds[1] が10年後…）。空なら今の金利のまま。入力の「金利の見込み（変動金利）」の欄と
 * 同じ関数（input/stages/housingLoans.ts の setRateOutlook）で当てる
 */
export interface RateOutlook {
  adds: string[];
}

/** 変動金利の見込みの段の間隔（年。入力の欄と同じ） */
export const OUTLOOK_STEP_YEARS = 5;
/** 変動金利の見込みの段の数の上限（5年ごとに30年先まで） */
export const OUTLOOK_MAX_STEPS = 6;
/** 変動金利の見込みの上乗せの入れてよい範囲（今の金利からの差。下は今の金利まで〔0% を下回らない〕） */
export const OUTLOOK_ADD_RANGE = { min: "-0.03", max: "0.05" } as const;

/** 働き方と年収（配偶者の働き方と年収。0084）: 働き方の種類と、1年の収入（給与は賞与込みの年収、自営業は事業所得。働いていないは0） */
export interface WorkValue {
  type: string;
  annual: number;
}

export type ItemValue = number | string | boolean | MixPart[] | RateShift | RateOutlook | WorkValue | null;

/** 差分の向き先（0008 の5）: 物・構成員・プランの前提 */
export type DiffTarget = { object: string } | { member: string } | { plan: "assumptions" };

/**
 * 金額のスライダーの範囲の端をそろえる単位で、年額・一時の額のスライダーの刻み（1万円）。範囲の端は月額でも1万円の倍数にそろえる
 * （端の数字を「月20万」のように出すため）
 */
export const AMOUNT_STEP = 10_000;
/**
 * 月額のスライダーの細かい刻み（5,000円。0272）。毎月の生活費は1万円では粗すぎ（FP の声）、1,000円では目盛りが多すぎて動かしにくい。
 * 端は1万円の倍数なので、刻みの位置は5,000円の倍数になる。1,000円単位の額は横の数値の欄で入れる
 */
export const MONTHLY_AMOUNT_STEP = 5_000;
/** 月額のスライダーを5,000円の刻みにする幅の上限（20万円＝40目盛り。これより広い幅は1万円の刻みにして、目盛りを増やしすぎない。0272） */
export const MONTHLY_FINE_SPAN = 200_000;
/**
 * 金額のスライダーの刻み（0272）: 月額で幅が20万円までなら5,000円、それ以外（幅の広い月額・年額・一時の額）は1万円。
 * 1目盛りがその項目のふつうの値の5%ほどに収まり、端から端までの目盛りがおよそ40までになるように
 */
export const amountStepOf = (per: "月" | "年" | "" | undefined, span: number): number => (per === "月" && span <= MONTHLY_FINE_SPAN ? MONTHLY_AMOUNT_STEP : AMOUNT_STEP);
/** 住宅ローンの借入額・繰上返済のスライダーの刻み（10万円。0272。1万円では2,000〜3,000目盛りになり、狙った額に止められない。細かい額は数値の欄で） */
export const LOAN_AMOUNT_STEP = 100_000;
/**
 * 配偶者の年収のスライダーの刻み（5万円。0272。1万円では600〜1,600目盛りになる。5万円なら120〜320目盛りで、1目盛りはパートの年収100万円の5%。
 * 130万円・150万円・160万円の壁はスライダーで止まれ、106万円・123万円は数値の欄で入れる）
 */
export const WORK_ANNUAL_STEP = 50_000;
/** NISA の積立額のスライダーの上の端の下限（月10万円＝つみたて投資枠の上限。0272。見本の目盛りが5万円までの世帯でも、ここまで動かせる） */
export const NISA_MONTHLY_REACH = 100_000;

export type Control =
  /** 年齢のスライダー（対策の固定の項目のうち、働く最後の年齢・年金の受け取り開始）。1歳ずつ動き、目盛りの数字は ticks だけ出す */
  | { kind: "age"; min: number; max: number; ticks: number[]; tick: (v: number) => string }
  /** 円などの数のスライダー（刻みは amountStepOf〔月額で幅20万円まで5,000円、ほか1万円〕、借入額・繰上返済は10万円。per は月額・年額の別） */
  | { kind: "range"; min: number; max: number; step: number; ticks: number[]; tick: (v: number) => string; per?: "月" | "年" | "" }
  /** 率のスライダー（10進の文字列）。limit は入れてよい範囲（パーセント。AI の候補などスライダーの外から来た値を確かめる。0098） */
  | { kind: "rate"; min: string; max: string; step: string; limit?: PctRange }
  | { kind: "toggle" }
  /** 配分（株式・債券・預金） */
  | { kind: "mix"; accountKind: string }
  /** 変動金利の上昇（幅と始まりの年） */
  | { kind: "shift"; years: number[] }
  /**
   * 変動金利の見込み（住宅ローン1本。今の金利からの上乗せを5年ごとに）。presets は入力の欄と同じ型（今の金利のまま・10年で○%上がる）、
   * current は今（借入の月）の金利、from は見込みの起点の月（今か借入の月）
   */
  | { kind: "outlook"; presets: { value: string; label: string; adds: string[] }[]; current: string; from: string; maxSteps: number; range: { min: string; max: string } }
  /**
   * 決まった選択肢から1つ選ぶ（子の進路の型。入力の欄と同じ型）。options は選べる値と言葉。今の値が選択肢に当たらなければ null
   * （入力で段階ごとに選んだ物。そのまま）
   */
  | { kind: "choice"; options: { value: string; label: string }[] }
  /** 働き方の種類（選ぶ）と年収（step〔5万円〕の刻みのスライダーと、1,000円単位の数値の欄）。estimate は種類を選び直したときの年収の目安 */
  | { kind: "work"; options: Option[]; max: number; step: number; estimate: (type: string) => number }
  /** 入力の欄と同じ形の数値の欄（金額の欄は、月額5,000円・年額と一時の額1万円の刻みのスライダーも付ける） */
  | { kind: "field"; field: FieldDef; slider?: { min: number; max: number; step: number; per: "月" | "年" | "" } };

export interface MovableItem {
  /** 動かす項目のキー（差分の key。物の ID を含む） */
  key: string;
  /** 入力項目ID（0004・registry/items.yaml） */
  item: string;
  target: DiffTarget;
  label: string;
  /** 案の名前の例に使う短い名前（例: 借入） */
  short: string;
  /** 入力の欄から足した項目の物の名前（例: ご本人の働き方 1（今の働き方））。label は「物の名前: 欄の名前」。画面ではこれを上の段に小さく出し、欄の名前を下の段に出す */
  where?: string;
  /** 入力の欄から足した項目の、欄の区切りの見出し（例: 第1子・ご本人）。where と同じなら持たない。AI接続口の一覧で、場所だけ違う項目を人が見分ける区別に使う */
  section?: string;
  /** 追加のメニューの見出し */
  group: string;
  /** 対策の固定の項目（働く最後の年齢・年金の受け取り開始・NISA・生活費。対策の上に専用の形で出す）。
   * どの項目を対策に最初から出すかは、これではなく事務所の既定値で決める（plans/leverChoice.ts。0084） */
  builtin: boolean;
  /** 反映する順番: 欄 → 対策の固定の項目（対策「FP顧問料」の入れる・入れないは 0288 でなくした） */
  phase: "field" | "lever";
  control: Control;
  /** 現状の値 */
  read: (wh: WorkingHousehold) => ItemValue;
  /** 値を当てる（phase が field のときだけ使う。元の世帯は変えない） */
  apply: (wh: WorkingHousehold, v: ItemValue) => WorkingHousehold;
  text: (v: ItemValue) => string;
  same: (a: ItemValue, b: ItemValue) => boolean;
  /**
   * スライダーの下の補足。forCustomer は顧客に渡すファイル（持ち帰り用のレポート）に入れる文: FP が付けた呼び名を使わず続柄だけで書く
   * （0030 の2「入れないもの」）
   */
  /** 項目の下の文。view は選んだプランを反映した世帯（省略は現状。対策の生活費の文が使う。0262） */
  note?: (v: ItemValue, o?: { forCustomer?: boolean; view?: WorkingHousehold }) => string | null;
}

export interface Catalog {
  selfId: string;
  items: MovableItem[];
  byKey: Map<string, MovableItem>;
}

const jsonSame = (a: ItemValue, b: ItemValue) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
/** 金額の文（万円。1万円未満の端数は万円の小数1桁〔amountText〕。数値の欄で1,000円単位に入れた額を丸めて見せないように。0272） */
const manText = (n: number) => amountText(Math.round(n));
// 率の項目の値の文は % の小数3桁まで（数値の欄で 0.475% と入れた値を 0.48% と見せない。余分な0は付けない。0272）
const ymText = (ym: string) => `${Number(ym.slice(0, 4))}年${Number(ym.slice(5))}月`;
const MAN = 10000;

/** 金額のスライダーの範囲を1万円の倍数にそろえる（今の値と基準の値も必ず含む） */
export function amountRange(min: number, max: number, ...include: (number | null | undefined)[]): { min: number; max: number } {
  const xs = include.filter((x): x is number => typeof x === "number" && Number.isFinite(x));
  const lo = Math.min(min, ...xs);
  const hi = Math.max(max, ...xs);
  return { min: Math.max(0, Math.floor(lo / AMOUNT_STEP) * AMOUNT_STEP), max: Math.ceil(hi / AMOUNT_STEP) * AMOUNT_STEP };
}

/** 金額の欄のスライダーの範囲: 0 から、今の値の2倍（少なくとも月額10万円・年額と一時金100万円）まで */
export function fieldAmountRange(basis: "monthly" | "annual" | "once", now: number | null): { min: number; max: number } {
  const floor = basis === "monthly" ? 100_000 : 1_000_000;
  return amountRange(0, Math.max(floor, (now ?? 0) * 2));
}

/** 金額の欄のスライダー（範囲・刻み・月額か年額か）。刻みは amountStepOf（月額で幅が20万円までなら5,000円。0272） */
export function fieldSlider(basis: "monthly" | "annual" | "once", now: number | null): { min: number; max: number; step: number; per: "月" | "年" | "" } {
  const r = fieldAmountRange(basis, now);
  const per = basis === "monthly" ? "月" : basis === "annual" ? "年" : "";
  return { ...r, step: amountStepOf(per, r.max - r.min), per };
}

// ---- 対策の固定の項目（今までの主画面のスライダー）----

/** 打ち手の目盛り: 見本の世帯の目盛りに、今の値（現状）を足す。見本の無い世帯は標準の目盛り */
export function leverSteps(demo: DemoHousehold | null, base: Partial<LeverValues>): Record<LeverKey, number[]> {
  const living = base.livingMonthly ?? 250000;
  const around = [-40000, -20000, 0, 20000].map((d) => Math.max(50000, Math.round((living + d) / 10000) * 10000));
  const std: Record<LeverKey, number[]> = { retireAge: [60, 62, 65, 68, 70], pensionAge: [60, 65, 68, 70, 75], nisaMonthly: [0, 10000, 30000, 50000], livingMonthly: around };
  const out = {} as Record<LeverKey, number[]>;
  for (const k of LEVER_KEYS) {
    const steps = new Set(demo?.steps[k] ?? std[k]);
    const b = base[k];
    if (b !== undefined) steps.add(b);
    out[k] = [...steps].sort((a, z) => a - z);
  }
  return out;
}

/** 年金の受け取り開始の年齢の範囲（繰上げ60歳〜繰下げ75歳。制度は1か月単位だが、対策のスライダーは1歳ずつ） */
export const PENSION_AGE_RANGE = { min: 60, max: 75 } as const;

/** 働く最後の年齢のスライダーの広さ: 目盛りの外でも、50歳（まだ来ていなければ次の年齢）から75歳までは選べる */
export const RETIRE_AGE_REACH = { min: 50, max: 75 } as const;

/**
 * 働く最後の年齢のスライダー: 目盛り（見本の世帯の段）より広く、今の年齢の次から選べる（早期退職の55歳など）。
 * 下の端は今の年齢の次より前にしない（その年齢になる月の前月まで働くので、今の年齢以下はもう過ぎた月になる）。
 * 見本の段（60・62歳など）が今の年齢より前でも、下の端を広げない
 */
export function retireAgeControl(steps: readonly number[], tick: (v: number) => string, nowAge: number | null): Control & { kind: "age" } {
  const lo = Math.max(RETIRE_AGE_REACH.min, nowAge === null ? RETIRE_AGE_REACH.min : nowAge + 1);
  const ahead = steps.filter((v) => v >= lo);
  const min = Math.min(...ahead, lo);
  const max = Math.max(...ahead, RETIRE_AGE_REACH.max, lo);
  // 目盛りの数字は、見本の世帯の段（範囲の中のもの）に範囲の両端を足す（目盛りの外でも選べることが見えるように）
  return { kind: "age", min, max, ticks: [...new Set([min, ...ahead, max])].sort((a, b) => a - b), tick };
}

/**
 * 年齢のスライダーの画面での幅: 上の端は、今の値・基準の値（入力で直接入れた80歳など）が外にあれば広げる。
 * 下の端は広げない（働く最後の年齢の下の端は今の年齢の次。もう退職した人の過ぎた年齢を今の値に持っていても、その間の過ぎた年齢を選べるようにしない）
 */
export function ageSliderBounds(c: Control & { kind: "age" }, ...values: (number | null | undefined)[]): { min: number; max: number } {
  const xs = values.filter((x): x is number => typeof x === "number" && Number.isFinite(x));
  return { min: c.min, max: Math.max(c.max, ...xs) };
}

/**
 * 年金の受け取り開始のスライダー: 60〜75歳のうち、受け取りの開始の月（その年齢に達した月の翌月）が計算基準月より前にならない年齢から。
 * 目盛り（見本の世帯の段）のうち過ぎた年齢は出さず、下の端を目盛りに足す（働く最後の年齢と同じ考え）。
 * もう受け取り始めている人（started）は、受け取りの開始を後から変えられないので、今の値だけの動かせないスライダーにする
 * （受給中の記録は計算エンジンが受け取りの開始を読まないので、動かしても結果が変わらない）
 */
export function pensionAgeControl(steps: readonly number[], tick: (v: number) => string, member: Member | null, baseMonth: string, started: boolean, now: number): Control & { kind: "age" } {
  const fixed = { kind: "age" as const, min: now, max: now, ticks: [now], tick };
  if (started) return fixed;
  let lo: number = PENSION_AGE_RANGE.min;
  while (member !== null && lo <= PENSION_AGE_RANGE.max && pensionClaimMonth(member, lo) < baseMonth) lo++;
  if (lo > PENSION_AGE_RANGE.max) return fixed;
  // 幅は今までどおり目盛りの最小〜最大（60〜75歳の中）で、下の端だけ過ぎていない年齢まで上げる
  const min = Math.max(lo, Math.min(...steps));
  const max = Math.max(min, Math.min(PENSION_AGE_RANGE.max, Math.max(...steps)));
  const ahead = steps.filter((v) => v >= min && v <= max);
  return { kind: "age", min, max, ticks: [...new Set([min, ...ahead])].sort((a, b) => a - b), tick };
}

/** 年齢のスライダー: 目盛りの最小〜最大を1歳ずつ（limit があればその中に収める）。目盛りの数字は今の段を残す */
export function ageControl(steps: readonly number[], tick: (v: number) => string, limit: { min: number; max: number } | null): Control & { kind: "age" } {
  let min = Math.min(...steps);
  let max = Math.max(...steps);
  if (limit !== null) {
    min = Math.max(limit.min, min);
    max = Math.min(limit.max, max);
  }
  return { kind: "age", min, max, ticks: steps.filter((v) => v >= min && v <= max), tick };
}

const LEVER_LABEL: Record<LeverKey, (who: string) => string> = {
  retireAge: (who) => `${who}が働く最後の年齢`,
  pensionAge: (who) => `${who}の年金の受け取り開始`,
  nisaMonthly: () => "NISAの積立額（月）",
  livingMonthly: () => "毎月の生活費",
};
const LEVER_SHORT: Record<LeverKey, string> = { retireAge: "働く年齢", pensionAge: "年金の受け取り", nisaMonthly: "NISA", livingMonthly: "生活費" };
const LEVER_ITEM: Record<LeverKey, string> = { retireAge: "employment.to", pensionAge: "pensionRecord.claim", nisaMonthly: "account.contributions", livingMonthly: "livingExpense.monthly" };

/**
 * 対策の値の文。金額は万円の小数1桁まで（「月20.9万円」。基準の札とスライダーの値で円と万円を混ぜない。通しの確かめ。0150）
 */
export const leverValueText = (k: LeverKey, v: number): string =>
  k === "retireAge" ? `${v}歳まで` : k === "pensionAge" ? `${v}歳から` : k === "nisaMonthly" ? (v === 0 ? "なし" : `月${amountText(v)}`) : `月${amountText(v)}`;
const leverTick = (k: LeverKey, v: number): string => (k === "nisaMonthly" || k === "livingMonthly" ? (v === 0 ? "0" : `${v / 10000}万`) : String(v));
const pct = (r: string) => `${Math.round(Number(r) * 100)}%`;

/**
 * 対策の下の文。view は選んだプランを反映した世帯（省略は現状）。生活費の文は、その世帯の動かす行から作る（0262: どの行を動かすか〔生活費が2つ以上のとき〕・
 * 内訳の割合のまま合計をそろえること・段階〔割合・月額・節目が「その他」の段も〕）
 */
function leverNote(k: LeverKey, wh: WorkingHousehold, selfId: string, demo: DemoHousehold | null, v: number | undefined, forCustomer = false, view?: WorkingHousehold): string | null {
  const h = wh.request.input.household;
  if (k === "retireAge") {
    const p = wh.postRetirement[selfId];
    const self = h.members.find((m) => m.id === selfId);
    // もう定年の後の働き方の期間にいる人（63歳・今は再雇用など）には、過去の定年の文を出さず、今の働き方のまま働くと書く（通しの確かめ。0150）
    if (self !== undefined && p != null && ageAt(self, wh.request.input.baseMonth) >= p.fromAge) {
      const now = nowPeriodOf(h, selfId, wh.request.input.baseMonth);
      if (now === undefined || !(WORKING_TYPES.has(now.type) || now.type === "selfEmployed")) return null;
      const name = now.type === "selfEmployed" ? "自営業" : now.type === "partTime" ? "パート" : now.type === "contract" ? "再雇用" : (EMPLOYMENT_TYPES.find((o) => o.value === now.type)?.label ?? "");
      const income = periodIncome(now);
      return `今の働き方（${name}${income > 0 ? `・${now.type === "selfEmployed" ? "事業所得" : "年収"}${Math.round(income / 10000)}万円` : ""}）のまま`;
    }
    if (p?.type != null && p.annualSalary !== null) return `${p.fromAge}歳から${p.type === "selfEmployed" ? "自営業" : p.type === "partTime" ? "パート" : "再雇用"}（年収${Math.round(p.annualSalary / 10000)}万円）`;
    return null;
  }
  if (k === "pensionAge") {
    if (h.members.some((m) => m.id === selfId) && pensionStarted(wh.request, selfId)) return "もう受け取り始めています（受け取りの開始は後から変えられません）";
    return v === 65 ? "原則の65歳" : null;
  }
  if (k === "nisaMonthly") return demo?.notes?.nisaMonthly ?? "働いている間、毎月積み立てる";
  const vw = view ?? wh;
  const hv = vw.request.input.household;
  const l = leverLivingOf(hv, vw.request.input.baseMonth);
  if (l === undefined) return null;
  const st = l.stages ?? [];
  const names: Record<string, string> = { childIndependence: "子の独立後は", retirement: "退職後は", age70: "70歳から", age80: "80歳から" };
  const ymText = (ym: string) => `${Number(ym.slice(0, 4))}年${Number(ym.slice(5, 7))}月`;
  // 子の独立の段が2つ以上なら、どの子の独立かを書く（「第1子の独立後は94%、第2子の独立後は85%」）
  const several = st.filter((s) => s.label === "childIndependence").length >= 2;
  const nameOf = (s: (typeof st)[number]): string | null => {
    // 節目が「その他」の段（と名前の無い段）は、その段の年月で言う（「2030年4月から」。0262）
    if (names[s.label] === undefined) {
      const at = resolveTimepoint(hv, s.at);
      return at === null ? null : `${ymText(at)}から`;
    }
    if (s.label !== "childIndependence" || !several) return names[s.label] as string;
    const kids = independenceOf(hv, vw.request.input.baseMonth, vw.request.input.endYear, l, s);
    // 顧客に渡すファイルには呼び名を入れない（「第2子の独立後は」。0030 の2）
    return kids.length > 0 ? `${kids.map((id) => memberLabel(vw, id, { nicknames: !forCustomer })).join("・")}の独立後は` : (names[s.label] as string);
  };
  // 段階: 割合の段は割合、月額で入れた段は月額（つまみと同じ割合で動く。0262）
  const stages = st.flatMap((s) => {
    const name = nameOf(s);
    if (name === null) return [];
    if (s.ratio !== undefined) return [`${name}${pct(s.ratio)}`];
    const m = s.monthly?.value;
    return m != null ? [`${name}${amountText(m, "month")}`] : [];
  });
  const lines: string[] = [];
  // 毎月の生活費が2つ以上なら、どの行を動かすか（計算基準月に当てはまる行。0262）
  const list = hv.livingExpenses ?? [];
  if (list.length >= 2) {
    const i = list.indexOf(l);
    const from = l.from === undefined ? null : resolveTimepoint(hv, l.from);
    const to = l.to === undefined || l.to === null ? null : resolveTimepoint(hv, l.to);
    const span = from !== null || to !== null ? `（${from !== null ? `${ymText(from)}から` : ""}${to !== null ? `${ymText(to)}まで` : ""}）` : "";
    lines.push(`${i === 0 ? "毎月の生活費" : `毎月の生活費 ${i + 1}`}${span}だけを動かします`);
  }
  // 内訳の入れ方: 費目の値はそのままにして、割合のまま合計をそろえる（0262）
  if (l.mode === "byCategory") {
    const sum = categorySum(l);
    lines.push(sum !== null && v !== undefined && v !== sum ? `内訳（合計${amountText(sum, "month")}）を割合のまま${amountText(v, "month")}にそろえます` : "内訳の割合のまま合計を動かします");
  }
  if (stages.length > 0) lines.push(stages.join("、"));
  return lines.length > 0 ? lines.join("。") : null;
}

function leverItems(wh: WorkingHousehold, selfId: string, demo: DemoHousehold | null): MovableItem[] {
  const base = readLevers(wh.request, selfId);
  const offAge = retireOffAge(wh.request, selfId);
  const steps = leverSteps(demo, base);
  const who = roles(wh.request).find((r) => r.key === "self")?.label ?? "ご本人";
  const h = wh.request.input.household;
  const targetOf = (k: LeverKey): DiffTarget => {
    if (k === "nisaMonthly") {
      const a = (h.accounts ?? []).find((x) => x.kind === "nisa" && x.owner === selfId);
      if (a !== undefined) return { object: a.id };
    }
    if (k === "livingMonthly") {
      const l = leverLivingOf(h, wh.request.input.baseMonth);
      if (l !== undefined) return { object: l.id };
    }
    return { member: selfId };
  };
  // 年齢は1歳ずつ、金額（NISA・生活費。月額）は幅が20万円までなら5,000円の刻みのスライダー（0272）。範囲は目盛りの最小から最大まで（今の考え方のまま）
  const controlOf = (k: LeverKey): Control => {
    const tick = (v: number) => leverTick(k, v);
    if (k === "retireAge") {
      const self = h.members.find((m) => m.id === selfId);
      return retireAgeControl(steps[k], tick, self === undefined ? null : ageAt(self, wh.request.input.baseMonth));
    }
    if (k === "pensionAge") {
      const self = h.members.find((m) => m.id === selfId) ?? null;
      return pensionAgeControl(steps[k], tick, self, wh.request.input.baseMonth, self !== null && pensionStarted(wh.request, selfId), base.pensionAge ?? 65);
    }
    // NISA は見本の目盛りによらず、月10万円（つみたて投資枠の上限）まで動かせる（0272）
    const r = amountRange(Math.min(...steps[k]), Math.max(...steps[k], k === "nisaMonthly" ? NISA_MONTHLY_REACH : 0));
    return { kind: "range", min: r.min, max: r.max, step: amountStepOf("月", r.max - r.min), ticks: steps[k], tick, per: "月" };
  };
  return LEVER_KEYS.filter((k) => base[k] !== undefined).map((k) => ({
    key: `lever:${k}`,
    item: LEVER_ITEM[k],
    target: targetOf(k),
    label: LEVER_LABEL[k](who),
    short: LEVER_SHORT[k],
    group: "対策",
    builtin: true,
    phase: "lever" as const,
    control: controlOf(k),
    read: (w: WorkingHousehold) => readLevers(w.request, selfId)[k] ?? null,
    apply: (w: WorkingHousehold) => w,
    // 働く最後を年齢の境目でない月で入れた世帯（年度末の退職など）の今の値は、年齢に丸めずその年月で言う（0275 の2）
    text: (v: ItemValue) => (typeof v !== "number" ? "—" : k === "retireAge" && offAge !== null && v === base.retireAge ? `${ymText(offAge)}まで` : leverValueText(k, v)),
    same: jsonSame,
    note: (v: ItemValue, o?: { forCustomer?: boolean; view?: WorkingHousehold }) => leverNote(k, wh, selfId, demo, typeof v === "number" ? v : undefined, o?.forCustomer === true, o?.view),
  }));
}

// ---- 配偶者の働き方と年収（0084）: 配偶者の今の働き方の期間の種類と年収を、1つの項目で動かす ----

const WORKING_TYPES = new Set(["regular", "contract", "partTime", "civilServant", "executive"]);

/** 計算基準月にしている働き方の期間か、これから始まる最初の期間（終わった期間だけなら無し。終わった働き方は動かさない） */
export function nowPeriodOf(h: Household, memberId: string, baseMonth: string): EmploymentPeriod | undefined {
  const ps = (h.employmentPeriods ?? []).filter((e) => e.member === memberId).sort((a, b) => ((a.from.at ?? "") < (b.from.at ?? "") ? -1 : 1));
  return ps.find((p) => (p.from.at ?? "") <= baseMonth && (p.to === null || (p.to.at ?? "9999-12") >= baseMonth)) ?? ps.find((p) => (p.from.at ?? "") > baseMonth);
}

/** その期間の1年の収入（給与は年収＋賞与、自営業は事業所得、ほかは0） */
function periodIncome(p: EmploymentPeriod | undefined): number {
  if (p === undefined) return 0;
  if (WORKING_TYPES.has(p.type)) return (p.salary?.annual.value ?? 0) + (p.salary?.bonus?.value ?? 0);
  if (p.type === "selfEmployed") return p.business?.income.value ?? 0;
  return 0;
}

export function spouseWorkNow(wh: WorkingHousehold, spouseId: string): WorkValue {
  const p = nowPeriodOf(wh.request.input.household, spouseId, wh.request.input.baseMonth);
  return { type: p?.type ?? "unemployed", annual: periodIncome(p) };
}

const manual = (v: number) => ({ value: v, state: "confirmed", origin: { kind: "manual" } }) as Box<number>;

/** 年収を入れる: 給与は今の賞与の割合で年収と賞与に分ける（割合が無ければ賞与0）。自営業は事業所得。推定のままの標準報酬月額は外す（給与から計算する） */
function setIncome(p: EmploymentPeriod, total: number): void {
  if (WORKING_TYPES.has(p.type)) {
    const a = p.salary?.annual.value ?? 0;
    const b = p.salary?.bonus?.value ?? 0;
    const bonus = a + b > 0 ? Math.round((total * b) / (a + b) / 1000) * 1000 : 0;
    p.salary = { ...(p.salary ?? {}), annual: manual(total - bonus), bonus: manual(bonus) };
    // 推定のままの標準報酬月額は書かない（空欄なら給与から毎年決め直す。0047 の追記 2026-10-29 の2）。FP が入れた値は残す
    if (isAutoSmr(p.standardMonthlyRemuneration)) delete p.standardMonthlyRemuneration;
  } else if (p.type === "selfEmployed") p.business = { ...(p.business ?? {}), income: manual(total) };
}

/**
 * 配偶者の働き方と年収を当てる（元の世帯は変えない）: 今の働き方の期間（無ければ計算基準月から65歳になる前の月までの期間を足す）の種類を変え
 * （入力の「働き方」を選び直したのと同じ。要る欄を足し、要らない欄を外す）、年収を入れる。休業中は種類だけ変えられない形にしない（選んだ種類にする）
 */
function applySpouseWork(w: WorkingHousehold, m: Member, v: WorkValue): WorkingHousehold {
  const now = spouseWorkNow(w, m.id);
  if (now.type === v.type && now.annual === v.annual) return w;
  return mutate(w, (h, req) => {
    const base = req.input.baseMonth;
    const list = (h.employmentPeriods ??= []);
    let p = nowPeriodOf(h, m.id, base);
    if (p === undefined) {
      if (v.type === "unemployed") return;
      const to = addMonths(ageReachedMonth(m, 65), -1);
      if (to < base) return;
      p = { id: derivedPeriodId(m.id, base), member: m.id, from: { at: base }, to: { at: to }, type: "unemployed" };
      list.push(p);
    }
    const i = list.indexOf(p);
    if (p.type !== v.type) {
      p = convertPeriod(p, v.type, m, base);
      list[i] = p;
    }
    setIncome(p, Math.max(0, Math.round(v.annual)));
    if (v.type !== "unemployed") ensureResidentTax(h, m.id, base, () => derivedPeriodId(m.id, `${base}:tax`));
  });
}

/** 足す期間の ID（同じ値なら同じ要求にする。0004 の UUID 第4版の形） */
function derivedPeriodId(memberId: string, salt: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (const ch of `${memberId}|spouseWork|${salt}`) {
    h1 = Math.imul(h1 ^ ch.charCodeAt(0), 16777619) >>> 0;
    h2 = Math.imul(h2 ^ ch.charCodeAt(0), 2246822519) >>> 0;
  }
  const hex = (h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0") + ((h1 ^ h2) >>> 0).toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0")).slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

const typeLabel = (t: string) => EMPLOYMENT_TYPES.find((o) => o.value === t)?.label ?? t;
export const workText = (v: ItemValue): string => {
  if (v === null || typeof v !== "object" || Array.isArray(v) || !("type" in v)) return "—";
  const w = v as WorkValue;
  return w.type === "unemployed" || w.type === "leave" ? typeLabel(w.type) : `${typeLabel(w.type)}・${w.type === "selfEmployed" ? "所得" : "年収"}${manText(w.annual)}`;
};

function spouseWorkItem(wh: WorkingHousehold): MovableItem[] {
  const h = wh.request.input.household;
  const m = h.members.find((x) => x.kind === "spouse");
  if (m === undefined) return [];
  // 今もこれからも働き方の期間が無く、もう65歳を過ぎている配偶者は出さない（足す期間が作れない）
  if (nowPeriodOf(h, m.id, wh.request.input.baseMonth) === undefined && addMonths(ageReachedMonth(m, 65), -1) < wh.request.input.baseMonth) return [];
  const now = spouseWorkNow(wh, m.id);
  const who = memberLabel(wh, m.id);
  const base = wh.request.input.baseMonth;
  // 休業中は、今の値のときだけ選べる（対策からは休業にしない。休業の種類と終わりは入力で入れる）
  const options = EMPLOYMENT_TYPES.filter((o) => o.value !== "leave" || now.type === "leave");
  const estimate = (type: string): number => {
    if (type === "selfEmployed") return businessEstimate().value;
    if (!WORKING_TYPES.has(type)) return 0;
    const e = salaryEstimate(type, { age: salaryAge(m, { from: { at: base } }, base) });
    return e === null ? 0 : Math.round((e.annual.value + e.bonus.value) / AMOUNT_STEP) * AMOUNT_STEP;
  };
  return [
    {
      key: `spouse:${m.id}:work`,
      item: "employment.type",
      target: { member: m.id },
      label: `${who}の働き方と年収`,
      short: `${who}の働き方`,
      group: "対策",
      builtin: false,
      phase: "field",
      control: { kind: "work", options, max: Math.ceil(Math.max(6_000_000, now.annual * 2) / WORK_ANNUAL_STEP) * WORK_ANNUAL_STEP, step: WORK_ANNUAL_STEP, estimate },
      read: (w) => spouseWorkNow(w, m.id),
      apply: (w, v) => (v !== null && typeof v === "object" && !Array.isArray(v) && "annual" in v ? applySpouseWork(w, m, v as WorkValue) : w),
      text: workText,
      same: jsonSame,
      note: (v) => {
        const t = (v as WorkValue | null)?.type;
        return t === "selfEmployed" ? "事業所得（売上から経費を引いた額）" : t === "unemployed" ? "収入なし" : "税込みの年収（賞与込み）。働く期間は今の働き方のまま（働いていなければ、今から65歳になるまで）";
      },
    },
  ];
}

// ---- 対策「物価の上昇率」（0271）: 前提条件の物価の上昇率（assumptions.inflation の既定の値）を 0.1% 刻みのスライダーで ----

/** 対策「物価の上昇率」のキー（前提条件の物価の上昇率の欄と同じキー。前の版で「＋ 動かす項目を追加」から足した値・AI の候補もそのまま読める） */
export const INFLATION_KEY = "field:assume/inflation";
/** 対策「物価の上昇率」のスライダーの範囲（0%〜5%・0.1% 刻み）。今の値が外にあれば、その値まで広げる */
export const INFLATION_SLIDER = { min: "0", max: "0.05", step: "0.001" } as const;

/**
 * 対策「物価の上昇率」が効く所と効かない所の短い文（0271）: 今の値段で入れた額（「物価に合わせる」の行）と年金の改定に効く。
 * 給与の上昇率・この世帯で入れた教育費の上昇率・例外の年・家賃などの決まった率は変えない
 */
export function inflationNote(wh: WorkingHousehold): string {
  const a = wh.request.input.assumptions;
  const keep: string[] = [];
  const wage = a?.wageGrowth?.default;
  keep.push(wage !== undefined ? `給与の上昇率（年${pctText(wage, 1)}）` : "給与の上昇率");
  if (a?.educationInflation !== undefined) keep.push(`教育費の上昇率（年${pctText(a.educationInflation.default, 1)}）`);
  const ex = Object.keys(a?.inflation?.byYear ?? {}).length;
  if (ex > 0) keep.push(`例外の年（${ex}年）の率`);
  keep.push("家賃などの決まった率");
  return `今の値段で入れた生活費・教育費などの伸びと、年金の改定に効きます。${keep.join("・")}は変えません`;
}

function inflationItem(wh: WorkingHousehold, stages: StageDef[]): MovableItem[] {
  // 前提条件の入力項目の欄（入力の画面と同じ読み書き。事務所の既定値・この世帯だけの見分けも同じ）
  const f = stages.flatMap((s) => allFields(s)).find((x) => x.key === "assume/inflation");
  if (f === undefined) return [];
  // 空欄（前提に物価の上昇率が無い前の要求）は、計算と同じく 0%
  const read = (w: WorkingHousehold): string => {
    const v = f.get(w).value;
    return typeof v === "string" ? v : "0";
  };
  const now = read(wh);
  const lo = cmpRate(now, INFLATION_SLIDER.min) < 0 ? clampRate(now, GROWTH_RANGE) : INFLATION_SLIDER.min;
  const hi = cmpRate(now, INFLATION_SLIDER.max) > 0 ? clampRate(now, GROWTH_RANGE) : INFLATION_SLIDER.max;
  return [
    {
      key: INFLATION_KEY,
      item: "assumptions.inflation",
      target: { plan: "assumptions" },
      label: "物価の上昇率",
      short: "物価",
      group: "対策",
      builtin: false,
      phase: "field",
      // 入れてよい範囲は入力の欄と同じ（-10%〜+10%。AI の候補などスライダーの外から来た値を確認する）
      control: { kind: "rate", min: lo, max: hi, step: INFLATION_SLIDER.step, limit: GROWTH_RANGE },
      read,
      apply: (w, v) => (typeof v !== "string" || sameRate(v, read(w)) ? w : f.set(w, v)),
      text: (v) => (typeof v === "string" ? `年${pctText(v, 3)}` : "—"),
      same: (a, b) => (typeof a === "string" && typeof b === "string" ? sameRate(a, b) : a === b),
      note: (_v, o) => inflationNote(o?.view ?? wh),
    },
  ];
}

// ---- 資産運用（0026）: 毎月の積立額・運用の利回り・積立をやめる年齢・取り崩しを始める年齢・毎月の取り崩し額・毎年の取り崩し率 ----

/** 万円（1万円未満は小数1桁）: 57000 → 「5.7万円」 */
const manDecimal = (v: number) => `${v % MAN === 0 ? group(v / MAN) : (Math.round(v / 1000) / 10).toFixed(1)}万円`;

/** 今の毎月の積立額（本人の払う分。会社の掛金を除く。合計の入れ方はまとめた器の額） */
export function investMonthlyNow(req: EngineRequest): number {
  const v = totalViewOf(req);
  return v.steps[0]?.monthly ?? 0;
}

/**
 * 運用の利回り（運用する口座の残高で平均。資産配分の入れ方は割合から、合計の入れ方は平均の利回り）。10進の文字列。
 * 前提の利回りの書き換え（returnShifts の add）のうち、計算基準の年にかかっているものを足す（計算は運用する器の利回りに足す）。
 * 足さないと、この項目で書き換えたプランを現状に反映したあと、今の利回りが書き換える前の値に見え、次のプランの書き換えが重なる
 */
export function investRateNow(req: EngineRequest): string {
  const y = parseYm(req.input.baseMonth).y;
  return (req.input.assumptions?.returnShifts ?? []).reduce((r, s) => (s.add !== undefined && s.from <= y && (s.to === undefined || s.to >= y) ? addRate(r, s.add) : r), investRateBase(req));
}

/**
 * 運用の利回りの書き換えの並びに、計算基準の年からの幅（delta）を足す。現状に反映するたびに1件ずつ足すと、反映を重ねるほど並びが
 * 長くなり、入力の画面にも同じ書き換えが何件も並ぶ。そこで、計算基準の年までに始まり終わりの年の無い「幅を足すだけ」の書き換えを
 * 1件にまとめ（計算基準の年からにする）、そこに幅を足す。合計が 0 になれば外す。
 * 計算は変わらない: エンジンは書き換えを並びの順に当て、幅は足し算なので順を問わない。まとめる書き換えは計算基準の年より後の
 * どの年にもかかっていたので、始まりを計算基準の年にしても表の年の利回りは同じ（計算基準の年より前の年は計算しない）。
 * 上限（cap）のある書き換えがあるときは、幅と上限を当てる順で利回りが変わるので、まとめずに今までどおり後ろに足す
 */
function withReturnDelta(list: readonly ReturnShift[], year: number, delta: string): ReturnShift[] {
  const open = (s: ReturnShift) => s.add !== undefined && s.cap === undefined && s.to === undefined && s.from <= year;
  if (list.some((s) => s.cap !== undefined) || !list.some(open)) return [...list, { from: year, add: delta }];
  const total = list.filter(open).reduce((t, s) => addRate(t, s.add as string), delta);
  const first = list.findIndex(open);
  const out: ReturnShift[] = [];
  list.forEach((s, i) => {
    if (i === first) {
      if (cmpRate(total, "0") !== 0) out.push({ ...s, from: year, add: total });
    } else if (!open(s)) out.push(s);
  });
  return out;
}

/** 運用の利回りの、前提の書き換え（returnShifts）を当てる前の値 */
function investRateBase(req: EngineRequest): string {
  const m = methodOf(req);
  if (m === "total") return totalViewOf(req).rate;
  if (m === "allocation") return rateText(portfolioOf(req).net);
  const list = accountsOf(req.input.household).filter((a) => INVEST_KINDS.has(a.kind));
  const w = list.reduce((s, a) => s + valueOf(a), 0);
  if (list.length === 0) return totalViewOf(req).rate;
  const avg = w > 0 ? list.reduce((s, a) => s + valueOf(a) * Number(rateOf(req, a)), 0) / w : list.reduce((s, a) => s + Number(rateOf(req, a)), 0) / list.length;
  return rateText(avg);
}

/** 毎月の積立額を変える: 増やした分は本人の NISA のつみたて投資枠（無ければ合計の器・預金）のどの期間にも足し（今の月にかかる期間が無ければ今から次の期間の前までを足す）、減らした分はどの積立も同じ割合で減らす */
function applyMonthly(w: WorkingHousehold, v: number): WorkingHousehold {
  const now = investMonthlyNow(w.request);
  const delta = v - now;
  if (delta === 0) return w;
  return mutate(w, (h, req) => {
    const self = h.members.find((m) => m.kind === "self");
    const total = methodOf(req) === "total";
    const list = (h.accounts ?? []).filter((a) => (total ? a.kind === "pooled" : a.kind !== "pooled" && !NOT_FINANCIAL.has(a.kind) && a.kind !== "corporateDc"));
    if (delta > 0) {
      const target = list.find((a) => a.kind === "nisa" && a.owner === self?.id) ?? list.find((a) => a.kind === "pooled") ?? list.find((a) => a.kind === "deposit") ?? list[0];
      if (target === undefined) return;
      const own = (target.contributions ?? []).filter((c) => c.tranche !== "growth" && c.payer !== "employer");
      const base = req.input.baseMonth;
      if (own.length === 0) (target.contributions ??= []).push({ from: { at: base }, to: null, monthly: delta });
      else {
        for (const c of own) c.monthly += delta;
        // 今の月にかかる積立が無いとき（積立が来年から始まるなど）は、今の月から次の積立の前の月までの積立を足す（足さないと「今の額」を上げても今は積み立てない）
        const at = (t: Timepoint | null | undefined) => (t == null ? null : resolveTimepoint(h, t));
        const covers = own.some((c) => (at(c.from) ?? base) <= base && (c.to == null || (at(c.to) ?? base) >= base));
        if (!covers) {
          const next = own.map((c) => at(c.from)).filter((x): x is string => x !== null && x > base).sort()[0];
          const tranche = own.find((c) => c.tranche !== undefined)?.tranche;
          (target.contributions ??= []).push({ from: { at: base }, to: next !== undefined ? { at: addMonths(next, -1) } : null, monthly: delta, ...(tranche !== undefined ? { tranche } : {}) });
        }
      }
      return;
    }
    const k = now > 0 ? Math.max(0, v) / now : 0;
    for (const a of list) for (const c of a.contributions ?? []) if (c.payer !== "employer") c.monthly = Math.round((c.monthly * k) / 1000) * 1000;
  });
}

function investItems(wh: WorkingHousehold): MovableItem[] {
  const req = wh.request;
  const h = req.input.household;
  const self = h.members.find((m) => m.kind === "self");
  if (self === undefined || !(h.accounts ?? []).some((a) => !NOT_FINANCIAL.has(a.kind))) return [];
  const nowAge = ageAt(self, req.input.baseMonth);
  const monthly = investMonthlyNow(req);
  const rate = investRateNow(req);
  const dd = drawdownOf(req);
  const plan = { plan: "assumptions" } as const;
  const ageTicks = (lo: number, hi: number) => [lo, ...[55, 60, 65, 70, 75, 80].filter((x) => x > lo && x < hi), hi];
  const out: MovableItem[] = [
    {
      key: "inv:monthly",
      item: "account.contributions",
      target: plan,
      label: "毎月の積立額（今の額）",
      short: "積立",
      group: "資産運用",
      builtin: false,
      phase: "field",
      control: { kind: "range", ...amountRange(0, Math.max(300_000, monthly * 2), monthly), step: AMOUNT_STEP, ticks: [0, monthly], tick: (v) => `${v / MAN}万`, per: "月" },
      read: (w) => investMonthlyNow(w.request),
      apply: (w, v) => (typeof v === "number" ? applyMonthly(w, v) : w),
      text: (v) => (typeof v === "number" ? `月${manDecimal(v)}` : "—"),
      same: jsonSame,
      note: () => "期間を分けているときは、どの期間も同じだけ増減します（増やした分は NISA のつみたて投資枠へ）",
    },
    {
      key: "inv:rate",
      item: "assumptions.returnShifts",
      target: plan,
      label: "運用の利回り（預金を除く）",
      short: "利回り",
      group: "資産運用",
      builtin: false,
      phase: "field",
      // 右の端は今の利回り＋3ポイント（運用の利回りの範囲の上の端 15% まで。0098）。今の利回りがマイナスなら左の端もそこまで（-10% まで）
      control: { kind: "rate", min: cmpRate(rate, "0") < 0 ? clampRate(rate, RETURN_RANGE) : "0", max: clampRate(addRate(rate, "0.03"), RETURN_RANGE), step: "0.0005", limit: RETURN_RANGE },
      read: (w) => investRateNow(w.request),
      apply: (w, v) => {
        if (typeof v !== "string") return w;
        const delta = subRate(v, investRateNow(w.request));
        if (cmpRate(delta, "0") === 0) return w;
        const request = structuredClone(w.request);
        const a = (request.input.assumptions ??= { investmentReturn: { default: "0.01" } });
        const list = withReturnDelta(a.returnShifts ?? [], parseYm(request.input.baseMonth).y, delta);
        if (list.length > 0) a.returnShifts = list;
        else delete a.returnShifts;
        return { ...w, request };
      },
      text: (v) => (typeof v === "string" ? `年${pctText(v, 3)}` : "—"),
      same: (a, b) => (typeof a === "string" && typeof b === "string" ? sameRate(a, b) : a === b),
      note: () => "運用する口座の利回りを、どの口座も同じ幅だけ動かします",
    },
    {
      key: "inv:stop",
      item: "account.contributions",
      target: plan,
      label: "積立をやめる年齢",
      short: "積立をやめる年",
      group: "資産運用",
      builtin: false,
      phase: "field",
      control: ageControl(ageTicks(Math.max(nowAge + 1, 50), 75), (v) => String(v), { min: nowAge + 1, max: 80 }),
      read: (w) => stopAgeOrEstimate(w.request),
      apply: (w, v) => (typeof v === "number" && v !== stopAgeOrEstimate(w.request) ? mutate(w, (hh, r) => setStopAge(hh, r.input.baseMonth, v)) : w),
      text: (v) => (typeof v === "number" ? `${v}歳でやめる` : "—"),
      same: jsonSame,
      note: () => (stopAgeOf(h) === null ? `入力は空欄（${stopEstimateOf(req).until}まで・推定）` : null),
    },
  ];
  const wStart = (w: WorkingHousehold) => (drawdownOf(w.request).method === "none" ? null : drawdownOf(w.request).startAge);
  out.push(
    {
      key: "inv:wStart",
      item: "assumptions.investment",
      target: plan,
      label: "取り崩しを始める年齢",
      short: "取り崩しの始まり",
      group: "資産運用",
      builtin: false,
      phase: "field",
      control: ageControl(ageTicks(Math.max(nowAge + 1, 55), 85), (v) => String(v), { min: nowAge + 1, max: 90 }),
      read: (w) => wStart(w) ?? drawdownStartDefault(w.request),
      apply: (w, v) => {
        if (typeof v !== "number") return w;
        const d = drawdownOf(w.request);
        if (d.method !== "none" ? d.startAge === v : v === drawdownStartDefault(w.request)) return w;
        return mutate(w, (_h, r) => setDrawdown(r, { ...d, method: d.method === "none" ? "fixed" : d.method, startAge: v }));
      },
      text: (v) => (typeof v === "number" ? `${v}歳から` : "—"),
      same: jsonSame,
      note: () => (dd.method === "none" ? "取り崩しの予定が無いときは、毎月の取り崩し額（今の値）で始めます" : null),
    },
    {
      key: "inv:wAmt",
      item: "assumptions.investment",
      target: plan,
      label: "毎月の取り崩し額",
      short: "取り崩し",
      group: "資産運用",
      builtin: false,
      phase: "field",
      control: { kind: "range", ...amountRange(0, 500_000, dd.monthly), step: AMOUNT_STEP, ticks: [0, dd.method === "fixed" ? dd.monthly : 0], tick: (v) => `${v / MAN}万`, per: "月" },
      read: (w) => (drawdownOf(w.request).method === "fixed" ? drawdownOf(w.request).monthly : 0),
      apply: (w, v) => {
        if (typeof v !== "number") return w;
        const d = drawdownOf(w.request);
        if (d.method === "fixed" && d.monthly === v) return w;
        if (v <= 0) return d.method === "fixed" ? mutate(w, (_h, r) => setDrawdown(r, { ...d, method: "none" })) : w;
        return mutate(w, (_h, r) => setDrawdown(r, { ...d, method: "fixed", monthly: v, startAge: d.method === "none" ? drawdownStartDefault(w.request) : d.startAge }));
      },
      text: (v) => (typeof v === "number" ? (v === 0 ? "予定なし" : `月${manDecimal(v)}`) : "—"),
      same: jsonSame,
      note: () => "年金などで足りない分も含めて、金融資産から使う額です。足りない分のほうが大きい年は足りない分を取り崩すので、それより小さい額にしても結果は変わりません",
    },
    {
      key: "inv:wRate",
      item: "assumptions.investment",
      target: plan,
      label: "毎年の取り崩し率",
      short: "取り崩し率",
      group: "資産運用",
      builtin: false,
      phase: "field",
      control: { kind: "rate", min: "0", max: "0.1", step: "0.0005" },
      read: (w) => (drawdownOf(w.request).method === "rate" ? drawdownOf(w.request).rate : "0"),
      apply: (w, v) => {
        if (typeof v !== "string") return w;
        const d = drawdownOf(w.request);
        if (d.method === "rate" && sameRate(d.rate, v)) return w;
        if (cmpRate(v, "0") <= 0) return d.method === "rate" ? mutate(w, (_h, r) => setDrawdown(r, { ...d, method: "none" })) : w;
        return mutate(w, (_h, r) => setDrawdown(r, { ...d, method: "rate", rate: v, startAge: d.method === "none" ? drawdownStartDefault(w.request) : d.startAge }));
      },
      text: (v) => (typeof v === "string" ? (cmpRate(v, "0") <= 0 ? "予定なし" : `年${pctText(v, 3)}`) : "—"),
      same: (a, b) => (typeof a === "string" && typeof b === "string" ? sameRate(a, b) : a === b),
      note: () => "その年の初めの金融資産に対する率",
    },
  );
  return out;
}

// ---- 黒字の貯まり方（0031）: 黒字のうち貯まる割合 ----

function surplusItems(wh: WorkingHousehold): MovableItem[] {
  const h = wh.request.input.household;
  if (!h.members.some((m) => m.kind === "self")) return [];
  const plan = { plan: "assumptions" } as const;
  const ratioNow = (w: WorkingHousehold) => surplusRatioOf(w.request) ?? "1";
  return [
    {
      key: "surplus:ratio",
      item: "assumptions.surplusSaving",
      target: plan,
      label: "黒字のうち貯まる割合",
      short: "貯まる割合",
      group: "貯まり方",
      builtin: false,
      phase: "field",
      control: { kind: "rate", min: "0", max: "1", step: "0.05" },
      read: ratioNow,
      apply: (w, v) => {
        if (typeof v !== "string" || sameRate(v, ratioNow(w))) return w;
        return { ...w, request: setSurplusRatio(w.request, cmpRate(v, "1") >= 0 ? null : v) };
      },
      text: (v) => (typeof v !== "string" ? "—" : cmpRate(v, "1") >= 0 ? "100%（全部貯まる）" : pctText(v, 3)),
      same: (a, b) => (typeof a === "string" && typeof b === "string" ? sameRate(a, b) : a === b),
      note: () => "黒字の年だけ、貯まらない分を「ゆとりの支出」として支出に入れます（赤字の年・退職金などの一時金・取り崩しの計画がある年は対象外）",
    },
  ];
}

// ---- よく使う項目 ----

function loanLabel(wh: WorkingHousehold, d: Debt, mortgages: Debt[]): string {
  const n = mortgages.length > 1 ? ` ${mortgages.indexOf(d) + 1}（${memberLabel(wh, (d.debtors.find((x) => x.role === "primary") ?? d.debtors[0])?.member)}）` : "";
  return `住宅ローン${n}`;
}

/** 借入がもう始まっていて、残高を入れているローン（借入額を変えても計算は変わらないので、繰上返済で動かす） */
export function loanStarted(req: EngineRequest, d: Debt): boolean {
  const start = resolveTimepoint(req.input.household, d.start);
  return start !== null && start <= req.input.baseMonth && d.balance?.value != null;
}

function loanItems(wh: WorkingHousehold): MovableItem[] {
  const req = wh.request;
  const h = req.input.household;
  const mortgages = (h.debts ?? []).filter((d) => d.kind === "mortgage");
  const out: MovableItem[] = [];
  const find = (w: WorkingHousehold, id: string) => (w.request.input.household.debts ?? []).find((x) => x.id === id);
  for (const d of mortgages) {
    const name = loanLabel(wh, d, mortgages);
    if (!loanStarted(req, d)) {
      const p = d.principal;
      const min = Math.max(0, Math.floor((p - 20_000_000) / 1_000_000) * 1_000_000);
      const max = Math.ceil((p + 10_000_000) / 1_000_000) * 1_000_000;
      const start = resolveTimepoint(h, d.start);
      out.push({
        key: `loan:${d.id}:principal`,
        item: "debt.principal",
        target: { object: d.id },
        label: `${name}の借入額`,
        short: "借入",
        group: "よく使う",
        builtin: false,
        phase: "field",
        control: { kind: "range", min, max, step: LOAN_AMOUNT_STEP, ticks: [min, p, max], tick: (v) => `${group(v / MAN)}万`, per: "" },
        read: (w) => find(w, d.id)?.principal ?? null,
        apply: (w, v) =>
          typeof v !== "number"
            ? w
            : mutate(w, (hh) => {
                const x = (hh.debts ?? []).find((y) => y.id === d.id);
                if (x !== undefined) x.principal = v;
              }),
        text: (v) => (typeof v === "number" ? manText(v) : "—"),
        same: jsonSame,
        note: () => `借入${start !== null ? `は${ymText(start)}` : ""}。頭金・物件の価格は変えません`,
      });
    } else {
      const bal = d.balance?.value ?? 0;
      const max = Math.max(1_000_000, Math.floor(bal / 1_000_000) * 1_000_000);
      const at = addMonths(req.input.baseMonth, 1);
      out.push({
        key: `loan:${d.id}:prepay`,
        item: "debt.prepayments",
        target: { object: d.id },
        label: `${name}の繰上返済（借入を減らす）`,
        short: "借入",
        group: "よく使う",
        builtin: false,
        phase: "field",
        control: { kind: "range", min: 0, max, step: LOAN_AMOUNT_STEP, ticks: [0, max], tick: (v) => `${group(v / MAN)}万`, per: "" },
        read: () => 0,
        apply: (w, v) =>
          typeof v !== "number" || v <= 0
            ? w
            : mutate(w, (hh) => {
                const x = (hh.debts ?? []).find((y) => y.id === d.id);
                if (x !== undefined) x.prepayments = [...(x.prepayments ?? []), { at: { at }, amount: v, mode: "shortenTerm" }];
              }),
        text: (v) => (typeof v === "number" && v > 0 ? `${manText(v)}（${ymText(at)}）` : "なし"),
        same: jsonSame,
        note: () => `今の残高 ${manText(bal)}。預金から払い、返済の期間を短くします（借入はもう始まっているため、借入額の代わりに繰上返済で減らします）`,
      });
    }
    const outlook = outlookItem(wh, d, name);
    if (outlook !== null) out.push(outlook);
    const r0 = d.rateSchedule[0]?.rate;
    if (r0 !== undefined) {
      const later = d.rateSchedule.slice(1).map((s) => `${(resolveTimepoint(h, s.from) ?? "").slice(0, 4)}年から${pctText(s.rate, 3)}`);
      out.push({
        key: `loan:${d.id}:rate`,
        item: "debt.rateSchedule",
        target: { object: d.id },
        label: `${name}の金利`,
        short: "金利",
        group: "よく使う",
        builtin: false,
        phase: "field",
        control: { kind: "rate", min: nonNegative(subRate(r0, "0.01")), max: addRate(r0, "0.03"), step: "0.0005" },
        read: (w) => find(w, d.id)?.rateSchedule[0]?.rate ?? null,
        apply: (w, v) => {
          if (typeof v !== "string") return w;
          // 当初の金利を動かした幅だけ、金利の段階もすべて同じ幅で動かす（0 を下回らない）
          const delta = subRate(v, r0);
          if (delta === "0") return w;
          return mutate(w, (hh) => {
            const x = (hh.debts ?? []).find((y) => y.id === d.id);
            if (x !== undefined) for (const s of x.rateSchedule) s.rate = nonNegative(addRate(s.rate, delta));
          });
        },
        text: (v) => (typeof v === "string" ? `当初${pctText(v, 3)}` : "—"),
        same: (a, b) => typeof a === "string" && typeof b === "string" ? sameRate(a, b) : a === b,
        note: (v) => {
          if (later.length === 0) return d.rateSchedule[0]?.type === "variable" ? "変動金利" : null;
          if (typeof v !== "string" || sameRate(v, r0)) return `金利の段階: ${later.join("・")}`;
          const delta = subRate(v, r0);
          const moved = d.rateSchedule.slice(1).map((s) => `${(resolveTimepoint(h, s.from) ?? "").slice(0, 4)}年から${pctText(nonNegative(addRate(s.rate, delta)), 3)}`);
          return `金利の段階も同じ幅で動かします: ${moved.join("・")}`;
        },
      });
    }
  }
  if (mortgages.some((d) => d.rateSchedule.some((s) => s.type === "variable"))) {
    const by = parseYm(req.input.baseMonth).y;
    const years = Array.from({ length: 15 }, (_, i) => by + 1 + i);
    const read = (w: WorkingHousehold): RateShift => {
      const s = (w.request.input.assumptions?.loanRateShifts as RateShift[] | undefined)?.[0];
      return s !== undefined ? { add: s.add, from: s.from } : { add: "0", from: `${by + 3}-01` };
    };
    out.push({
      key: "rates:shift",
      item: "assumptions.loanRateShifts",
      target: { plan: "assumptions" },
      label: "変動金利の上昇",
      short: "金利の上昇",
      group: "よく使う",
      builtin: false,
      phase: "field",
      control: { kind: "shift", years },
      read,
      apply: (w, v) => {
        if (v === null || typeof v !== "object" || Array.isArray(v)) return w;
        const s = v as RateShift;
        const request = structuredClone(w.request);
        const a = (request.input.assumptions ??= { investmentReturn: { default: "0.01" } }) as Record<string, unknown>;
        if (cmpRate(s.add, "0") === 0) delete a.loanRateShifts;
        else a.loanRateShifts = [{ from: s.from, add: s.add }];
        return { ...w, request };
      },
      text: (v) => {
        const s = v as RateShift | null;
        return s === null || cmpRate(s.add, "0") === 0 ? "上がらない" : `${Number(s.from.slice(0, 4))}年から +${pctText(s.add)}`;
      },
      same: (a, b) => {
        const x = a as RateShift | null;
        const y = b as RateShift | null;
        const zero = (s: RateShift | null) => s === null || cmpRate(s.add, "0") === 0;
        if (zero(x) || zero(y)) return zero(x) && zero(y);
        return sameRate((x as RateShift).add, (y as RateShift).add) && (x as RateShift).from === (y as RateShift).from;
      },
      note: () => "変動金利の段階に、その年の1月から上乗せします（固定金利の段階は変わりません）",
    });
  }
  return out;
}

/** 上乗せの並びの文（例: 5年後に＋0.5%・10年後に＋1%）。空なら「今の金利のまま」 */
function addsText(adds: readonly string[]): string {
  if (adds.length === 0) return "今の金利のまま";
  return adds.map((a, j) => `${(j + 1) * 5}年後に${cmpRate(a, "0") < 0 ? "▲" : "＋"}${pctText(cmpRate(a, "0") < 0 ? subRate("0", a) : a)}`).join("・");
}

const sameAdds = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => sameRate(x, b[i] as string));

/**
 * 変動金利の見込み（住宅ローン1本。入力の「金利の見込み（変動金利）」の欄と同じ型・同じ関数）。欄が出るローン（今か借入の月の金利の段が変動金利の
 * 住宅ローン）にだけ出す。値は今（借入の月）からの上乗せの並び（RateOutlook）。今の段が型にも5年ごとの並びにも当たらなければ null
 * （金利の段階で入れた見込み。そのままにする）。当てると、今の段より後の段を置き換える（固定期間選択型の段・金利の段階は残らない）
 */
function outlookItem(wh: WorkingHousehold, d: Debt, name: string): MovableItem | null {
  const req = wh.request;
  const h = req.input.household;
  if (!isVariableNow(h, d, req.input.baseMonth)) return null;
  const { ref, index } = outlookBase(h, d, req.input.baseMonth);
  const current = d.rateSchedule[index]?.rate ?? "0";
  const presets = rateOutlooks().map((o) => ({ value: o.value, label: o.label, adds: o.adds.map((x) => rateTextOf(x)) }));
  const read = (w: WorkingHousehold): ItemValue => {
    const x = (w.request.input.household.debts ?? []).find((y) => y.id === d.id);
    const adds = x === undefined ? null : rateOutlookAdds(w.request.input.household, x, w.request.input.baseMonth);
    return adds === null ? null : { adds: adds.map((a) => rateTextOf(a)) };
  };
  const addsOf = (v: ItemValue): string[] | null => (v !== null && typeof v === "object" && !Array.isArray(v) && "adds" in v ? v.adds : null);
  const steps = (adds: readonly string[]) => adds.map((a, j) => `${ymText(addMonths(ref, OUTLOOK_STEP_MONTHS * (j + 1)))}から${pctText(nonNegative(addRate(current, a)))}`);
  const later = d.rateSchedule.slice(index + 1).map((s) => `${(resolveTimepoint(h, s.from) ?? "").slice(0, 4)}年から${pctText(s.rate)}`);
  return {
    key: `loan:${d.id}:outlook`,
    item: "debt.rateSchedule",
    target: { object: d.id },
    label: `${name}の金利の見込み（変動金利）`,
    short: "金利の見込み",
    group: "よく使う",
    builtin: false,
    phase: "field",
    control: { kind: "outlook", presets, current, from: ref, maxSteps: OUTLOOK_MAX_STEPS, range: { ...OUTLOOK_ADD_RANGE } },
    read,
    apply: (w, v) => {
      const adds = addsOf(v);
      return adds === null ? w : setRateOutlook(w, d.id, adds.map((a) => Number(a)));
    },
    text: (v) => {
      const adds = addsOf(v);
      if (adds === null) return "金利の段階で入れた見込み";
      const p = presets.find((x) => sameAdds(x.adds, adds));
      return p !== undefined ? p.label : addsText(adds);
    },
    same: (a, b) => {
      const x = addsOf(a);
      const y = addsOf(b);
      return x === null || y === null ? x === y : sameAdds(x, y);
    },
    note: (v) => {
      const adds = addsOf(v);
      if (adds === null) return later.length > 0 ? `金利の段階: ${later.join("・")}` : null;
      const base = `今${ref > req.input.baseMonth ? "（借入の月）" : ""}の金利 ${pctText(current)}`;
      return adds.length === 0 ? `${base}のまま` : `${base} → ${steps(adds).join("・")}（変動金利の段階を5年ごとに置きます）`;
    },
  };
}

/** 率の数を10進の文字に（入力の欄の金利と同じ丸め。input/loanMath.ts の rateText） */
const rateTextOf = (x: number): string => loanRateText(x);

/**
 * 子の進路の型（子ごと。0211）: 進路の型の欄の定義（courseField。入力の欄としては 2026-11-14 に外した）の読み・書きをそのまま使い、型が決める段（幼稚園〜大学）の
 * 公立・私立を一度に変える。欄が出る子（教育の目標があり、教育の段が全部は過ぎていない子）のうち、型が決める段でまだ終わって
 * いない段がある子にだけ出す。
 * 値は型の名前（COURSE_PRESETS の value）。今の段が型に当たらなければ null（段階ごとに選んだ進路。そのまま）。名前には呼び名を入れない
 * （グラフ・表の注に「第1子の進路の型 中学から私立」と出るため）
 */
function courseItems(wh: WorkingHousehold): MovableItem[] {
  const req = wh.request;
  const h = req.input.household;
  const base = req.input.baseMonth;
  const out: MovableItem[] = [];
  for (const child of h.members.filter((m) => m.kind === "child")) {
    const goal = (h.goals ?? []).find((g) => g.kind === "education" && g.owner === child.id);
    const edu = goal?.education;
    if (goal === undefined || edu === undefined || educationFinished(child, goal, base)) continue;
    const controlled = (s: { stage: string }) => COURSE_PRESETS.some((p) => p.sectors[s.stage] !== undefined);
    if (!edu.stages.some((s) => controlled(s) && !stageEnded(child, s, base))) continue;
    const who = memberLabel(wh, child.id, { nicknames: false });
    const f = courseField(goal.id);
    const options = COURSE_PRESETS.map((p) => ({ value: p.value, label: p.label }));
    const labelOf = (v: ItemValue) => options.find((o) => o.value === v)?.label ?? null;
    const outside = presetOutsideStages(edu.stages);
    out.push({
      key: `edu:${goal.id}:course`,
      item: "goal.education",
      target: { object: goal.id },
      label: `${who}の進路の型`,
      short: "進路の型",
      group: "よく使う",
      builtin: false,
      phase: "field",
      control: { kind: "choice", options },
      read: (w) => {
        const v = f.get(w).value;
        return typeof v === "string" && v !== "" ? v : null;
      },
      // 入力の欄と同じ書き方（今と同じ型なら何も変えない・値の状態の行の後始末も同じ）
      apply: (w, v) => (typeof v === "string" ? f.set(w, v) : w),
      text: (v) => labelOf(v) ?? "段階ごとに選んだ進路（型に当たらない）",
      same: (a, b) => (a ?? null) === (b ?? null),
      note: (v) => {
        const p = COURSE_PRESETS.find((x) => x.value === v);
        // これからの段の公立・私立（型を当てた後）。型に無い段（短大・専門学校・高専など）は型では変わらない
        const ahead = edu.stages.filter((s) => !stageEnded(child, s, base));
        const sector = (s: { stage: string; sector?: string }) => {
          const x = p?.sectors[s.stage] ?? s.sector ?? "public";
          return SECTORS.find((o) => o.value === x)?.label ?? x;
        };
        const list = ahead.map((s) => `${SCHOOL_STAGES.find((o) => o.value === s.stage)?.label ?? s.stage} ${sector(s)}`);
        const tail = outside.length > 0 ? `（${outside.join("・")}の公立・私立は型では変わりません）` : "";
        return list.length > 0 ? `これからの学校: ${list.join("・")}${tail}。学費は学校の種類ごとの統計の平均` : null;
      },
    });
  }
  return out;
}

const MIX_KINDS = new Set(["deposit", "taxable", "nisa", "childNisa", "juniorNisa", "legacyNisa", "ideco", "corporateDc", "zaikei", "esop", "fxDeposit"]);

/** 配分の見せ方: 「株式60%・債券20%・預金20%（年2.48%）」 */
export function mixText(req: EngineRequest, kind: string, mix: readonly MixPart[] | null): string {
  const year = parseYm(req.input.baseMonth).y + 1;
  const r = pctText(expectedReturn(req, { kind, ...(mix !== null ? { assetMix: [...mix] } : {}) }, year));
  if (mix === null || mix.length === 0) return kind === "deposit" ? `預金100%（年${r}）` : `配分なし・事務所の既定値（年${r}）`;
  const b = bucketShares(mix, kind);
  const parts = [b.equity > 0 ? `株式${b.equity}%` : "", b.bond > 0 ? `債券${b.bond}%` : "", b.cash > 0 ? `預金${b.cash}%` : "", b.other > 0 ? `その他${b.other}%` : ""].filter((x) => x !== "");
  return `${parts.join("・")}（年${r}）`;
}

function mixItems(wh: WorkingHousehold): MovableItem[] {
  const req = wh.request;
  return (req.input.household.accounts ?? [])
    .filter((a) => MIX_KINDS.has(a.kind))
    .map((a) => {
      const kindLabel = ACCOUNT_KINDS.find((o) => o.value === a.kind)?.label ?? "口座";
      const find = (w: WorkingHousehold) => (w.request.input.household.accounts ?? []).find((x) => x.id === a.id);
      return {
        key: `mix:${a.id}`,
        item: "account.assetMix",
        target: { object: a.id },
        // 名前のある口座は名前を添える（0223）
        label: `資産運用の配分（${accountLabelOf(a) !== null ? `${accountLabelOf(a)}・` : ""}${kindLabel}・${memberLabel(wh, a.owner)}）`,
        short: "配分",
        group: "よく使う",
        builtin: false,
        phase: "field" as const,
        control: { kind: "mix" as const, accountKind: a.kind },
        read: (w: WorkingHousehold) => {
          const m = find(w)?.assetMix;
          return m === undefined || m.length === 0 ? null : m.map((x) => ({ assetClass: x.assetClass, share: x.share }));
        },
        apply: (w: WorkingHousehold, v: ItemValue) =>
          mutate(w, (hh) => {
            const x = (hh.accounts ?? []).find((y) => y.id === a.id);
            if (x === undefined) return;
            if (v === null || !Array.isArray(v) || v.length === 0) delete x.assetMix;
            else {
              // 行の ID（0206）は、同じ資産の種類の今の行から引き継ぐ（無い種類の行は ID を持たず、開いたときに振る）
              const left = [...(x.assetMix ?? [])];
              x.assetMix = (v as MixPart[]).map((m) => {
                const i = left.findIndex((o) => o.assetClass === m.assetClass && o.id !== undefined);
                const id = i < 0 ? undefined : left.splice(i, 1)[0]?.id;
                return { assetClass: m.assetClass, share: m.share, ...(id !== undefined ? { id } : {}) };
              });
            }
          }),
        text: (v: ItemValue) => mixText(req, a.kind, Array.isArray(v) ? (v as MixPart[]) : null),
        same: (x: ItemValue, y: ItemValue) => jsonSame(Array.isArray(x) && x.length === 0 ? null : x, Array.isArray(y) && y.length === 0 ? null : y),
        note: () => `残高 ${manText(a.marketValue?.value ?? 0)}。利回りは「前提条件」の資産の種類ごとの利回り（無い種類は事務所の既定値）`,
      };
    });
}

// ---- 入力の項目の定義から作る項目 ----

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/;
const NUMERIC = new Set(["yen", "int", "pct", "decimal"]);

export function fieldText(f: FieldDef, v: ItemValue): string {
  if (v === null || v === undefined) return "なし";
  if (f.kind === "yen") {
    const n = Number(v);
    const per = f.basis === "monthly" ? "月" : f.basis === "annual" ? "年" : "";
    // 10万円以上の端数は、対策の値の文（leverValueText の amountText）と同じく万円の小数1桁（同じ値が「月20.9万円」と「月21万円」に分かれないように。0169）
    return `${per}${n % MAN === 0 ? manText(n) : Math.abs(n) >= MAN * 10 && Number.isInteger(n) ? amountText(n) : `${group(n)}円`}`;
  }
  if (f.kind === "pct") return `${pctFromRate(String(v))}%`;
  if ((f.kind === "int" || f.kind === "decimal") && f.suffix !== undefined) return `${String(v)}${f.suffix}`;
  return String(v);
}

const numberOr = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/**
 * 対策「FP顧問料」の項目（0288）: FP顧問料の契約の単発の料金の額と継続の顧問料の額（月額か年額）の欄から作る項目。契約は入れたら現状に入るので、
 * 提案の側で単発と継続をそれぞれ減額・0にする（入力の欄の項目のまま、見出しを「対策」に、名前を「FP顧問料: …」にする）
 */
const FEE_AMOUNT = /^field:ev\/fee\/([^/]+)\/(one\/\d+\/amount|rec\/(?:monthly|annual))$/;
export const isFeeAmountKey = (key: string): boolean => FEE_AMOUNT.test(key);

function fieldItems(wh: WorkingHousehold, stages: StageDef[], skip: Set<string>): MovableItem[] {
  const members = new Set(wh.request.input.household.members.map((m) => m.id));
  const input = wh.request.input as unknown as Record<string, unknown>;
  const out: MovableItem[] = [];
  const readings = new Map<string, Reading>();
  stages.forEach((stage, i) => {
    const stageLabel = STAGE_ORDER[i]?.label ?? stage.label;
    for (const section of stage.sections)
      for (const g of section.groups)
        for (const f of g.fields) {
          // どのプランにも共通の欄（表の最後の年）は、プランごとに動かす項目にしない（0043 の追記 2026-11-05）
          if (!NUMERIC.has(f.kind) || f.readOnly !== undefined || f.structural === true || f.planShared !== undefined || skip.has(f.key)) continue;
          // 画面の鍵を当て先・合成の対策に読み替えられない欄は出さない（出すと、プランに保存するとき差分にならずに落ちる。0036 の追記 2026-10-29）
          const reading = resolveKey(`field:${f.key}`, input);
          if (reading === null || reading.kind === "unresolved") continue;
          readings.set(`field:${f.key}`, reading);
          const id = UUID.exec(f.key)?.[0];
          const target: DiffTarget = id === undefined ? { plan: "assumptions" } : members.has(id) ? { member: id } : { object: id };
          const where = g.where ?? g.title ?? section.title;
          out.push({
            key: `field:${f.key}`,
            item: f.item ?? "screen",
            target,
            label: where !== undefined && where !== f.label ? `${where}: ${f.label}` : f.label,
            short: f.label,
            ...(where !== undefined && where !== f.label ? { where } : {}),
            ...(section.title !== undefined && section.title !== where ? { section: section.title } : {}),
            group: stageLabel,
            builtin: false,
            phase: "field",
            control: { kind: "field", field: f, ...(f.kind === "yen" ? { slider: fieldSlider(f.basis, numberOr(f.get(wh).value)) } : {}) },
            read: (w) => f.get(w).value as ItemValue,
            apply: (w, v) => f.set(w, v as number | string | null),
            text: (v) => fieldText(f, v),
            same: (a, b) => (f.kind === "pct" || f.kind === "decimal" ? sameRate(a as string | null, b as string | null) : a === b),
          });
        }
  });
  // 対策「FP顧問料」の項目: 見出しを「対策」に、名前を「FP顧問料: 単発の料金（税込）」の形に（契約が2つ以上なら「FP顧問料 2: …」）
  const fees = (wh.request.input.household.advisoryFees ?? []).map((c) => c.id);
  for (const it of out) {
    const m = FEE_AMOUNT.exec(it.key);
    if (m === null) continue;
    const n = fees.indexOf(m[1] as string);
    const head = `FP顧問料${fees.length > 1 && n >= 0 ? ` ${n + 1}` : ""}`;
    const one = (m[2] as string).startsWith("one/");
    it.label = `${head}: ${it.short}`;
    it.short = `${head}（${one ? "単発" : "継続"}）`;
    it.group = "対策";
    it.where = head;
    delete it.section;
  }
  return withoutSamePlace(out, readings, input);
}

/**
 * 同じ当て先の欄を動かす項目が2つ以上あれば（役員・自営業の「今の働き方」の年収の欄と、働き方の期間の年収の欄など）、差分を動かす項目の
 * キーに戻すときに選ぶ鍵（plans.ts の diffKey と同じ選び方）の1つだけを残す。両方を出すと、保存したプランの値は片方にしか出ず、
 * 両方の値が下書きに入ると、計算に入る値と見えている値が食い違う
 */
function withoutSamePlace(items: MovableItem[], readings: ReadonlyMap<string, Reading>, input: Record<string, unknown>): MovableItem[] {
  const groups = new Map<string, { reading: Reading; keys: Set<string> }>();
  for (const it of items) {
    const r = readings.get(it.key);
    if (r === undefined || r.kind !== "address") continue;
    const place = JSON.stringify([r.address.target, r.address.item, r.address.at]);
    const g = groups.get(place);
    if (g === undefined) groups.set(place, { reading: r, keys: new Set([it.key]) });
    else g.keys.add(it.key);
  }
  const drop = new Set<string>();
  for (const { reading, keys } of groups.values()) {
    if (keys.size < 2) continue;
    const keep = keyOf(reading, input, "item", undefined, (k) => keys.has(k));
    if (keep === null || !keys.has(keep)) continue;
    for (const k of keys) if (k !== keep) drop.add(k);
  }
  return drop.size === 0 ? items : items.filter((it) => !drop.has(it.key));
}

/** 現状の世帯の要求の入力 → 動かす項目のキー（差分を動かす項目のキーに戻すとき、一覧にある鍵を選ぶため。plans.ts の diffKey） */
const CATALOG_KEYS = new WeakMap<object, ReadonlySet<string>>();
export function catalogKeysOf(input: object): ReadonlySet<string> | undefined {
  return CATALOG_KEYS.get(input);
}

/**
 * プランの世帯（土台のプランとそのプランを当てた後）→ そこで作る動かす項目のキー。現状の一覧に無い鍵が、そのプランでは今の物の欄か
 * （土台のプランで種類を変えて置き換えた物の、今の種類の欄か）を確かめるため（plans.ts の changesOf。0036 の追記 2026-11-15）
 */
const PLAN_KEYS = new WeakMap<object, ReadonlySet<string>>();
export function catalogKeysIn(wh: WorkingHousehold, selfId: string): ReadonlySet<string> {
  const hit = PLAN_KEYS.get(wh.request.input);
  if (hit !== undefined) return hit;
  const keys: ReadonlySet<string> = new Set(buildCatalogOf(wh, selfId, null).items.map((i) => i.key));
  PLAN_KEYS.set(wh.request.input, keys);
  return keys;
}

/** 動かす項目の一覧を作る（現状の世帯から。現状が変わったら作り直す） */
export function buildCatalog(wh: WorkingHousehold, selfId: string, demo: DemoHousehold | null): Catalog {
  const cat = buildCatalogOf(wh, selfId, demo);
  CATALOG_KEYS.set(wh.request.input, new Set(cat.items.map((i) => i.key)));
  return cat;
}

function buildCatalogOf(wh: WorkingHousehold, selfId: string, demo: DemoHousehold | null): Catalog {
  const stages = buildStages(wh);
  const items = [...leverItems(wh, selfId, demo), ...spouseWorkItem(wh), ...inflationItem(wh, stages), ...investItems(wh), ...surplusItems(wh), ...loanItems(wh), ...courseItems(wh), ...mixItems(wh), ...fieldItems(wh, stages, fieldSkips(wh, selfId))];
  return { selfId, items, byKey: new Map(items.map((i) => [i.key, i])) };
}

/** 対策・よく使う項目と同じものを動かす入力の欄（一覧に重ねて出さない欄のキー） */
export function fieldSkips(wh: WorkingHousehold, selfId: string): Set<string> {
  const h = wh.request.input.household;
  const base = readLevers(wh.request, selfId);
  const skip = new Set<string>();
  const living = leverLivingOf(h, wh.request.input.baseMonth);
  if (living !== undefined && base.livingMonthly !== undefined) skip.add(`living/${living.id}/monthly`);
  const nisa = (h.accounts ?? []).find((a) => a.kind === "nisa" && a.owner === selfId);
  if (nisa !== undefined && base.nisaMonthly !== undefined) skip.add(`sav/${nisa.id}/monthly`);
  for (const d of h.debts ?? []) {
    if (d.kind !== "mortgage") continue;
    skip.add(`housing/debt/${d.id}/rate`);
    skip.add(`housing/debt/${d.id}/principal`);
  }
  // 資産運用の項目と同じものを動かす入力の欄（積立をやめる年齢・まとめた器の欄）は重ねて出さない
  skip.add("sav/stopAge");
  // 黒字の貯まり方の項目と同じ欄（0031。基本生活費のカードの欄）
  skip.add("living/surplus/ratio");
  // 前提条件の物価の上昇率の欄は、対策「物価の上昇率」（0.1% 刻みのスライダー。同じキー）で動かす（0271）
  skip.add("assume/inflation");
  // 本人の「働く最後の年齢（現状の予定）」の欄は、対策の「働く最後の年齢」と同じものを動かす。欄を足すと同じ値の部品が2つ並び、
  // 欄で入れた値は対策のつまみの値（欄の後に当てる）で上書きされて効かないため、一覧に出さない
  if (base.retireAge !== undefined) skip.add(`work/${selfId}/retireAge`);
  // 年収（賞与込み）の欄は2つの値（年収・賞与）の合計を見せる欄なので、動かす項目にはしない（差分は年収・賞与の当て先に付き、
  // 働き方の期間の年収・賞与の欄が動かす項目になる。0078）
  for (const m of h.members) skip.add(`work/${m.id}/now/total`);
  // 推計の区分の受け取り開始の欄（構成員の pensionClaim。0078）は、対策の「年金の受け取り開始」と同じものを動かすので重ねて出さない
  for (const m of h.members) for (const t of ["", "/basic", "/employee"]) skip.add(`pension/${m.id}/estimate/claim${t}`);
  return skip;
}

/** 定年後の予定の条件（働く最後の年齢を延ばすときの働き方） */
export function reemploymentFor(wh: WorkingHousehold, selfId: string) {
  return reemploymentOf(wh.postRetirement[selfId]);
}

/** 全部の欄（テスト用） */
export function numericFieldCount(stages: StageDef[]): number {
  return stages.flatMap((s) => allFields(s)).filter((f) => NUMERIC.has(f.kind) && f.readOnly === undefined).length;
}
