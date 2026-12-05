// 資産運用（入力の「貯蓄・運用」のパネル。0026）の作業の層の決まり: 入れ方（合計／口座／資産配分）の切り替え、期間を分けた積立、
// 積立をやめる年、まとめた金融資産の器（合計の入れ方・まだ口座に分けていない分）、資産配分、iDeCo・企業型DC の受け取り。
// どれも世帯の要求（0008 の形）を読み書きする。計算はエンジン（engine/investment.ts・plan.cashflow）が行い、ここは入力の形を整えるのと、
// 画面に添える見込み（NISA の枠を使い切る年・受け取りの概算）だけを出す
import type { Account, EngineRequest, Household, InvestmentSetting, Member, Timepoint } from "../../../engine/types.ts";
import { addMonths, ageAt, ageReachedMonth, parseYm, readLevers } from "../../levers.ts";
import { classRate, DEPOSIT_CLASSES, expectedReturn } from "../../plans/allocation.ts";
import { cmpRate, pctText } from "../../plans/decimal.ts";
import { resolveTimepoint } from "../form.ts";
import { amountText } from "../units.ts";
import { confirmedBox, mutate, newId, presetBasis, standardBox, type WorkingHousehold } from "../household.ts";
import { investCorrelation, isPresetId, presetNum, presetRate, presetText } from "../../../../../hearing/src/presets.ts";
import { ASSET_CLASSES, RISKY_ASSET_CLASSES, withAccountLabel } from "../labels.ts";
import { officeNow } from "../../office/current.ts";
import { premiseOfKey, premiseState } from "../premiseDefaults.ts";
import { regulationValue } from "../../../../../hearing/src/statistics.ts";

export type Method = "total" | "accounts" | "allocation";
export const METHODS: readonly { id: Method; label: string; lead: string }[] = [
  { id: "total", label: "合計", lead: "金融資産をまとめて1つで入れます（合計・毎月の積立・平均の利回り）。" },
  { id: "accounts", label: "口座", lead: "預金・NISA・iDeCo・企業型DC・課税口座ごとに入れます。" },
  { id: "allocation", label: "資産配分", lead: "口座ごとの値に、株・債券などの割合と期待リターンを入れます。" },
];

/** 金融資産に入れない器（不動産・その他の資産・保険） */
export const NOT_FINANCIAL: ReadonlySet<string> = new Set(["realEstate", "otherAsset", "insurance"]);
/** 積立の終わりを書き換えない器（加入の決まりで止まる） */
export const DC_KINDS: ReadonlySet<string> = new Set(["ideco", "corporateDc"]);
/** 運用する器（資産配分を当てる。エンジンの INVEST_KINDS のうち、まとめた金融資産の器を除く） */
export const INVEST_KINDS: ReadonlySet<string> = new Set(["taxable", "nisa", "childNisa", "juniorNisa", "legacyNisa", "ideco", "corporateDc", "esop"]);

/** 口座の表の並びと名前・説明 */
export const KIND_INFO: Record<string, { name: string; memo: string; color: string }> = {
  deposit: { name: "預金", memo: "普通・定期。いつでも引き出せる", color: "#cad2dd" },
  nisa: { name: "NISA", memo: "つみたて投資枠 年120万円・成長投資枠 年240万円。生涯の枠1,800万円（簿価）", color: "#8ea7d5" },
  ideco: { name: "iDeCo", memo: "受け取り方は下の欄で", color: "#a8c59e" },
  corporateDc: { name: "企業型DC（会社の掛金）", memo: "受け取り方は下の欄で", color: "#7aa56f" },
  taxable: { name: "課税口座（特定口座）", memo: "利益に約20%の税", color: "#e2cd9b" },
  zaikei: { name: "財形貯蓄", memo: "勤め先の給与天引き", color: "#c8cfa8" },
  esop: { name: "持株会", memo: "勤め先の株", color: "#d9b8a0" },
  fxDeposit: { name: "外貨預金", memo: "為替で増減", color: "#b8c6d6" },
  childNisa: { name: "こどもNISA", memo: "お子さまの名義", color: "#a9bce0" },
  legacyNisa: { name: "旧NISA", memo: "非課税期間が終わると課税口座へ", color: "#9fb0cf" },
  juniorNisa: { name: "ジュニアNISA", memo: "お子さまの名義", color: "#9fb0cf" },
  smallBusinessMutualAid: { name: "小規模企業共済", memo: "掛金は所得控除", color: "#c2b59b" },
  cryptoAsset: { name: "暗号資産", memo: "2028年から利益に約20%の税（申告分離課税）", color: "#a9c8c6" },
  pooled: { name: "まだ分けていない", memo: "合計の入れ方で入れた値のうち、まだ口座に分けていない分。口座に入れると減り、0になると消えます", color: "#ddd6e8" },
};
const KIND_ORDER = ["deposit", "nisa", "childNisa", "legacyNisa", "juniorNisa", "ideco", "corporateDc", "taxable", "zaikei", "esop", "fxDeposit", "cryptoAsset", "smallBusinessMutualAid"];

const MAN = 10000;

/** 足したばかりの口座の残高・入れていない金融資産の合計（0円で計算中の印。打つと確定になる。0041） */
export const UNENTERED_BALANCE = "未入力（残高を入れてください。0円で計算中）";

export const isFinancial = (a: Account) => !NOT_FINANCIAL.has(a.kind);
export const accountsOf = (h: Household) => (h.accounts ?? []).filter((a) => isFinancial(a) && a.kind !== "pooled").sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));
export const pooledOf = (h: Household): Account | undefined => (h.accounts ?? []).find((a) => a.kind === "pooled");
export const investmentOf = (req: EngineRequest): InvestmentSetting => (req.input.assumptions?.investment as InvestmentSetting | undefined) ?? {};
export const methodOf = (req: EngineRequest): Method => investmentOf(req).method ?? "accounts";
export const valueOf = (a: Account | undefined) => a?.marketValue?.value ?? 0;
export const selfOf = (h: Household): Member | undefined => h.members.find((m) => m.kind === "self");

/** 前提 investment を書き換える（空になった欄は消す） */
export function setInvestment(req: EngineRequest, patch: Partial<InvestmentSetting>): void {
  const a = (req.input.assumptions ??= { investmentReturn: { default: "0.01" } });
  const next: Record<string, unknown> = { ...(a.investment ?? {}), ...patch };
  for (const [k, v] of Object.entries(next)) if (v === undefined) delete next[k];
  if (Object.keys(next).length === 0) delete a.investment;
  else a.investment = next as InvestmentSetting;
}

// ---- 期間を分けた積立 ----

/** 積立の期間1つ（始まりの年齢と毎月の額）。終わりは次の期間の始まりの前の月か、積立をやめる年 */
export interface Step {
  fromAge: number;
  monthly: number;
}

/** NISA の枠（tranche）。NISA 以外は "all" */
export type Tranche = "tsumitate" | "growth" | "all";
const trancheOf = (c: { tranche?: string }): Tranche => (c.tranche === "growth" ? "growth" : "tsumitate");
/** その枠の積立か（企業型DC は会社の掛金も含めて1つの期間の並びで見る。ほかは本人が払う分だけ） */
const sameTranche = (a: Account, c: { tranche?: string; payer?: string }, t: Tranche) => (c.payer !== "employer" || a.kind === "corporateDc") && (t === "all" || a.kind !== "nisa" || trancheOf(c) === t);

/** 器の名義の人（無ければ本人） */
export function ownerOf(h: Household, a: Account): Member | undefined {
  return h.members.find((m) => m.id === a.owner) ?? selfOf(h);
}

/** 積立の期間（年齢の昇順）。最初の期間の始まりは今の年齢にそろえる */
export function stepsOf(h: Household, base: string, a: Account, t: Tranche = "all"): Step[] {
  const owner = ownerOf(h, a);
  if (owner === undefined) return [];
  const now = ageAt(owner, base);
  const list = (a.contributions ?? [])
    .filter((c) => sameTranche(a, c, t))
    .map((c) => ({ from: resolveTimepoint(h, c.from) ?? base, monthly: c.monthly }))
    .sort((x, y) => (x.from < y.from ? -1 : 1));
  const out: Step[] = [];
  for (const c of list) {
    const age = Math.max(now, ageAt(owner, c.from < base ? base : c.from));
    const last = out.at(-1);
    if (last !== undefined && last.fromAge === age) last.monthly = c.monthly;
    else out.push({ fromAge: age, monthly: c.monthly });
  }
  if (out.length > 0) (out[0] as Step).fromAge = now;
  return out;
}

/** 器のその年齢の毎月の積立（NISA はつみたて投資枠と成長投資枠を足す。会社の掛金は含めない） */
export function accountMonthlyAt(h: Household, base: string, a: Account, age: number): number {
  if (a.kind === "corporateDc") return 0;
  const tranches: Tranche[] = a.kind === "nisa" ? ["tsumitate", "growth"] : ["all"];
  return tranches.reduce((s, t) => s + monthlyAt(stepsOf(h, base, a, t), age), 0);
}

/** その年齢の毎月の積立（期間から） */
export function monthlyAt(steps: readonly Step[], age: number): number {
  let m = 0;
  for (const s of steps) if (age >= s.fromAge) m = s.monthly;
  return m;
}

/** 積立をやめる月（本人の年齢。null は空欄＝退職の月まで） */
export function stopMonth(h: Household, age: number | null): string | null {
  const self = selfOf(h);
  return age === null || self === undefined ? null : addMonths(ageReachedMonth(self, age), -1);
}

/** 前から積み立てている始まりを書く器（掛金が所得控除になる。計算基準月より前のその年の掛金も控除に数える。0277） */
const PAST_START_KINDS: ReadonlySet<string> = new Set(["ideco", "corporateDc", "smallBusinessMutualAid"]);

/** 確定拠出年金の制度の始まり（エンジンの DC_SCHEME_START と同じ: 企業型は2001年10月、個人型〔iDeCo〕は2002年1月） */
const DC_SCHEME_START: Readonly<Record<string, string>> = { corporateDc: "2001-10", ideco: "2002-01" };
/** 加入した年月の欄の、推定の根拠の文（「推定」の印の吹き出しに出す） */
export const ENROLLED_ESTIMATE_BASIS = "加入した年月が空欄なので、20歳と働き始めの遅い方（確定拠出年金は制度の始まりより前にしません）から加入していたものとして計算しています。実際の加入がこれより後なら、税が増えます";

/**
 * 加入の始まりの推定（空欄で残高がある iDeCo・企業型DC・小規模企業共済。エンジンの estimatedEnrollmentStart と、それを使う部品と同じ決め方）:
 * 20歳に達した月と、働き始め（その人の最初の働き方の期間の始まり。働いていない・休業中の期間は除く。無ければ20歳に達した月）の遅い方。
 * 確定拠出年金は制度の始まりより前にしない。推定しない器は null: 加入した年月を入れた・残高が無い・計算基準月（共済は残高の時点）より前の積立がある・
 * 推定がその月より前にならない。小規模企業共済は、一括（併用の一括）で受け取る器だけ（勤続期間は一括の退職所得にだけ使う）
 */
export function enrolledEstimate(h: Household, base: string, a: Account): string | null {
  const since = (a as { enrolledSince?: string }).enrolledSince;
  if (!PAST_START_KINDS.has(a.kind) || since !== undefined) return null;
  // 残高（値の箱。分からない〔unknown〕は代わりの値。エンジンの boxValue と同じ読み方）
  type Box = { value?: number | null; state?: string; substitute?: Box };
  const read = (b: Box | undefined): number => (b === undefined ? 0 : b.state === "confirmed" || b.state === "estimated" ? (b.value ?? 0) : b.state === "unknown" ? read(b.substitute) : 0);
  const balance = read(a.marketValue as Box | undefined);
  if (balance <= 0) return null;
  const mutual = a.kind === "smallBusinessMutualAid";
  if (mutual && (a.payout === undefined || a.payout.method === "annuity")) return null;
  const limit = mutual ? (a.asOf ?? base) : base;
  // 計算基準月（共済は残高の時点）より前の積立がある器は、その月から数える（推定しない）
  for (const c of a.contributions ?? []) {
    if (mutual && !(c.monthly > 0)) continue;
    const f = resolveTimepoint(h, c.from);
    if (f !== null && f < limit) return null;
  }
  const owner = h.members.find((m) => m.id === a.owner);
  if (owner === undefined) return null;
  let start = ageReachedMonth(owner, 20);
  let first: string | null = null;
  for (const p of h.employmentPeriods ?? []) {
    if (p.member !== owner.id || p.type === "unemployed" || p.type === "leave") continue;
    const f = resolveTimepoint(h, p.from);
    if (f !== null && (first === null || f < first)) first = f;
  }
  if (first !== null && first > start) start = first;
  const floor = DC_SCHEME_START[a.kind];
  if (floor !== undefined && floor > start) start = floor;
  return start < limit ? start : null;
}

/**
 * 最初の期間の始まりの月（0277）: 計算基準月。ただし、入れてある最初の積立の始まりが計算基準月より前なら、その月のまま（前から積み立てている。
 * 前は書き戻すたびに計算基準月に変わった）。iDeCo・企業型DC・小規模企業共済で、入れてある始まりが無いか計算基準月からのときは、
 * 加入の始まり（enrolledSince）が計算基準月より前ならその月（エンジンは計算基準年の2年前の1月からの掛金を所得控除に数え、
 * 計算基準月より前の掛金はお金の動きにしない）。読むとき（stepsOf）は計算基準月より前の始まりも今の年齢の期間として読むので、今の形と互換
 */
function firstFromOf(h: Household, base: string, a: Account, t: Tranche): string {
  let earliest: string | null = null;
  for (const c of a.contributions ?? []) {
    if (!sameTranche(a, c, t)) continue;
    const f = resolveTimepoint(h, c.from);
    if (f !== null && (earliest === null || f < earliest)) earliest = f;
  }
  if (earliest !== null && earliest < base) return earliest;
  const since = (a as { enrolledSince?: string }).enrolledSince;
  if (PAST_START_KINDS.has(a.kind) && since !== undefined && since < base) return since;
  return base;
}

/** 期間を積立の予定（contributions）に書き戻す。その枠のほかの予定は残す */
export function writeSteps(h: Household, base: string, a: Account, t: Tranche, steps: readonly Step[], stopAge: number | null): void {
  const owner = ownerOf(h, a);
  if (owner === undefined) return;
  const keep = (a.contributions ?? []).filter((c) => !sameTranche(a, c, t));
  // iDeCo・企業型DC は加入の決まりで止まるので、終わりは空のまま（積立をやめる年を当てない）
  const stop = DC_KINDS.has(a.kind) ? null : stopMonth(h, stopAge);
  const payer = a.kind === "corporateDc" ? ((a.contributions ?? []).find((c) => sameTranche(a, c, t))?.payer ?? "employer") : undefined;
  const sorted = [...steps].sort((x, y) => x.fromAge - y.fromAge);
  const first = firstFromOf(h, base, a, t);
  const made = sorted.map((s, i) => {
    const from = i === 0 ? first : ageReachedMonth(owner, s.fromAge);
    const next = sorted[i + 1];
    let to: string | null = next === undefined ? stop : addMonths(ageReachedMonth(owner, next.fromAge), -1);
    if (stop !== null && to !== null && to > stop) to = stop;
    return { from: { at: from } as Timepoint, to: to === null ? null : ({ at: to } as Timepoint), monthly: s.monthly, ...(a.kind === "nisa" && t === "growth" ? { tranche: "growth" } : {}), ...(payer !== undefined ? { payer } : {}) };
  });
  // 0円の期間は、0円でない期間が1つでもあれば残す（今から始まらない積立・途中で休む期間・ある年齢でやめる期間。捨てると読み直したときに、後の期間が
  // 今から始まる形や、やめたはずの期間が積立をやめる年齢まで続く形に変わる。0233）。全部が0円なら今までどおり1つだけ残すか空にする
  const anyPaid = made.some((c) => c.monthly > 0);
  a.contributions = [...keep, ...made.filter((c) => anyPaid || c.monthly > 0 || made.length === 1)];
  if (a.contributions.length === 1 && (a.contributions[0] as { monthly: number }).monthly === 0 && keep.length === 0) a.contributions = [];
}

/** 積立をやめる年（本人の年齢）。口座・枠ごとの最後の期間の終わりのうち、空のものが1つでもあれば null（退職の年まで・推定） */
export function stopAgeOf(h: Household): number | null {
  const self = selfOf(h);
  if (self === undefined) return null;
  let last: string | null = null;
  for (const a of h.accounts ?? []) {
    if (DC_KINDS.has(a.kind) || !isFinancial(a)) continue;
    const tranches: Tranche[] = a.kind === "nisa" ? ["tsumitate", "growth"] : ["all"];
    for (const t of tranches) {
      const list = (a.contributions ?? []).filter((c) => sameTranche(a, c, t) && c.monthly > 0);
      if (list.length === 0) continue;
      const tail = list.reduce((x, y) => ((resolveTimepoint(h, y.from) ?? "") > (resolveTimepoint(h, x.from) ?? "") ? y : x));
      const to = resolveTimepoint(h, tail.to);
      if (to === null) return null;
      if (last === null || to > last) last = to;
    }
  }
  return last === null ? null : ageAt(self, addMonths(last, 1));
}

/** 積立をやめる年を、すべての積立（iDeCo・企業型DC を除く）に当てる（空なら終わりを空にする＝退職の年まで） */
export function setStopAge(h: Household, base: string, age: number | null): void {
  for (const a of h.accounts ?? []) {
    if (DC_KINDS.has(a.kind) || !isFinancial(a) || (a.contributions ?? []).length === 0) continue;
    const tranches: Tranche[] = a.kind === "nisa" ? ["tsumitate", "growth"] : ["all"];
    for (const t of tranches) {
      const steps = stepsOf(h, base, a, t);
      if (steps.length > 0) writeSteps(h, base, a, t, steps, age);
    }
  }
}

/** 退職の年齢（本人） */
export function retireAgeOf(req: EngineRequest): number | null {
  const self = selfOf(req.input.household);
  return self === undefined ? null : (readLevers(req, self.id).retireAge ?? null);
}

const WORKING: ReadonlySet<string> = new Set(["regular", "contract", "partTime", "civilServant", "executive", "selfEmployed"]);

/** 本人の退職の月（エンジンと同じ読み方: 退職のイベントか、最後の働き方の期間の終わり。終わりの無い働き方なら null、分からなければ undefined） */
function retirementMonthOf(h: Household, member: string): string | null | undefined {
  const ev = (h.events ?? []).find((e) => e.kind === "retirement" && e.member === member);
  if (ev !== undefined) return resolveTimepoint(h, ev.at) ?? undefined;
  let last: string | undefined;
  for (const p of h.employmentPeriods ?? []) {
    if (p.member !== member || !WORKING.has(p.type)) continue;
    const t = resolveTimepoint(h, p.to);
    if (t === null) return null;
    if (last === undefined || t > last) last = t;
  }
  return last;
}

/** 積立をやめる年齢（本人）が空欄のときの推定と、その説明（0026。エンジンの読み方と同じ） */
export interface StopEstimate {
  age: number;
  /** もう退職している（退職の月が計算基準月より前） */
  retired: boolean;
  /** 「〜まで積み立てる」の「〜」 */
  until: string;
}

export function stopEstimateOf(req: EngineRequest): StopEstimate {
  const h = req.input.household;
  const self = selfOf(h);
  const r = retireAgeOf(req) ?? 65;
  const base = req.input.baseMonth;
  const ret = self === undefined ? undefined : retirementMonthOf(h, self.id);
  if (self === undefined || ret === undefined || ret === null || ret >= base) return { age: r, retired: false, until: `退職の年（${r}歳）` };
  // もう退職した人: 取り崩しを始める前まで。取り崩しの予定が無いか、始まりが今より前なら表の最後まで
  const dd = investmentOf(req).drawdown;
  const start = dd === undefined ? null : resolveTimepoint(h, dd.start);
  if (start !== null && start > base) {
    const age = ageAt(self, start);
    return { age, retired: true, until: `取り崩しを始める前（${age}歳）` };
  }
  return { age: ageAt(self, `${req.input.endYear}-12`) + 1, retired: true, until: "最後" };
}

/** 積立をやめる年齢（本人）。空欄なら推定 */
export function stopAgeOrEstimate(req: EngineRequest): number {
  return stopAgeOf(req.input.household) ?? stopEstimateOf(req).age;
}

// ---- 利回り ----

/**
 * 前提の運用の利回りの書き換え（returnShifts。結果のタブの「運用の利回り」で動かすと作る。0026）の知らせ。口座の利回りの欄は書き換えず、
 * 計算で運用する器の利回りに幅を足すので、このパネルの利回りだけを見ると書き換える前の値に見える。書き換えが無ければ null
 */
export function returnShiftNote(req: EngineRequest): string | null {
  const parts = (req.input.assumptions?.returnShifts ?? []).flatMap((s) => {
    const span = `${s.from}年${s.to !== undefined ? `〜${s.to}年` : "から"}`;
    const add = s.add !== undefined && cmpRate(s.add, "0") !== 0 ? `${cmpRate(s.add, "0") > 0 ? "+" : ""}${pctText(s.add, 1)}を足す` : null;
    const cap = s.cap !== undefined ? `上限を${pctText(s.cap, 1)}にする` : null;
    const what = [add, cap].filter((x) => x !== null).join("・");
    return what === "" ? [] : [`${span} ${what}`];
  });
  if (parts.length === 0) return null;
  return `運用の利回りの書き換え: 運用する口座（預金を除く）の利回りに ${parts.join("、")}計算にしています（結果のタブの「運用の利回り」で動かした前提。下の利回りの欄の値はそのまま）。動かすのは結果のタブで`;
}

/** 器の利回り（FP が入れた値か、資産の配分・前提から。10進の文字列） */
export function rateOf(req: EngineRequest, a: Account): string {
  if (a.expectedReturn !== undefined) return a.expectedReturn;
  return expectedReturn(req, a, parseYm(req.input.baseMonth).y + 1);
}

const ACCOUNT_CASH_CLASS: Readonly<Record<string, string>> = { deposit: "cash.deposit", fxDeposit: "cash.foreign" };
const classLabel = (assetClass: string): string => ASSET_CLASSES.find((o) => o.value === assetClass)?.label ?? assetClass;

/**
 * 運用の利回り（配分も利回りも入れていない運用の口座の率。0260）の出どころの短い言葉: 事務所の既定値どおりなら「事務所の既定値」、
 * 前の世帯の「この世帯だけ」の値なら「前提条件のこの世帯の値」、事務所の既定値が後で変わった値なら「前の事務所の既定値」
 */
export function investDefaultSource(wh: WorkingHousehold): string {
  const d = premiseOfKey("assume/investmentReturn");
  const st = d === undefined ? null : premiseState(d, wh);
  return st === null || st.state === "office" ? "事務所の既定値" : st.state === "officeChanged" ? "前の事務所の既定値" : "前提条件のこの世帯の値";
}

/**
 * 利回りを入れていない口座の、空欄の利回りの出どころの短い言葉（欄の下の「空欄: 年1.0%（事務所の既定値）」。0260）: 資産の配分があれば「資産の配分から」、
 * 預金・外貨預金は「預金の利回り」（資産の種類ごとの利回りにあれば「資産の種類ごとの利回りの外貨預金」）、暗号資産は「今の評価額のまま」、
 * ほかは運用の利回りの出どころ（investDefaultSource）。値は rateOf と同じ決まり
 */
export function rateSourceOf(wh: WorkingHousehold, a: Account): string {
  if ((a.assetMix ?? []).length > 0) return "資産の配分から";
  if (a.kind === "cryptoAsset") return "今の評価額のまま";
  const cls = ACCOUNT_CASH_CLASS[a.kind];
  if (cls !== undefined) return wh.request.input.assumptions?.assetReturns?.[cls] !== undefined ? `資産の種類ごとの利回りの${classLabel(cls)}` : "預金の利回り";
  return investDefaultSource(wh);
}

/**
 * 利回りを入れていない口座の利回りの根拠の文（推定の印の中身。どこから来た値か）: 資産の配分があれば配分、預金・外貨預金は前提条件の
 * 預金の利回り（資産の種類ごとの利回りにあればそちら）、暗号資産は0%、ほかは運用の利回り（配分も利回りも入れていない運用の口座の率。
 * 事務所の既定値の画面で決める。0260）。値は rateOf と同じ決まり
 */
export function rateBasisOf(req: EngineRequest, a: Account): string {
  const year = parseYm(req.input.baseMonth).y + 1;
  const rate = pctText(expectedReturn(req, a, year));
  const mix = a.assetMix ?? [];
  if (mix.length > 0) return presetBasis(`資産の配分 ${mix.map((m) => `${classLabel(m.assetClass)}${Math.round(Number(m.share) * 1000) / 10}%`).join("・")}の利回り ${rate}`);
  if (a.kind === "cryptoAsset") return presetBasis("0%。今の評価額のまま");
  const cls = ACCOUNT_CASH_CLASS[a.kind];
  if (cls !== undefined) {
    if (classRate(req, cls, year).fromAssumption) return presetBasis(`前提条件の資産の種類ごとの利回りの${classLabel(cls)} ${rate}`);
    if (req.input.assumptions?.depositReturn !== undefined) return presetBasis(`前提条件の預金の利回り ${rate}`);
  }
  return presetBasis(`配分も利回りも入れていない運用の口座の利回り ${rate}（事務所の既定値の画面で決める率）`);
}

// ---- 合計の入れ方とまだ分けていない分 ----

/** 今の月から表の最後の年までの、月ごとの本人の積立（器の一覧から） */
function monthlyByMonth(h: Household, base: string, end: string, list: readonly Account[], stop: string | null): Map<string, number> {
  const out = new Map<string, number>();
  for (const a of list) {
    for (const c of a.contributions ?? []) {
      if (c.payer === "employer" || c.monthly <= 0) continue;
      const from = resolveTimepoint(h, c.from) ?? base;
      const to = resolveTimepoint(h, c.to) ?? (DC_KINDS.has(a.kind) ? end : (stop ?? end));
      for (let m = from < base ? base : from; m <= to && m <= end; m = addMonths(m, 1)) out.set(m, (out.get(m) ?? 0) + c.monthly);
    }
  }
  return out;
}

/** 月ごとの額を、本人の年齢の期間にまとめる（今の年齢から） */
function stepsFromMonthly(h: Household, base: string, monthly: Map<string, number>, untilAge: number): Step[] {
  const self = selfOf(h);
  if (self === undefined) return [];
  const now = ageAt(self, base);
  const out: Step[] = [];
  for (let age = now; age < Math.max(untilAge, now + 1); age++) {
    const m = age === now ? base : ageReachedMonth(self, age);
    const v = Math.round(monthly.get(m) ?? 0);
    const last = out.at(-1);
    if (last === undefined || last.monthly !== v) out.push({ fromAge: age, monthly: v });
  }
  return out.length > 0 ? out : [{ fromAge: now, monthly: 0 }];
}

export interface Unallocated {
  value: number;
  steps: Step[];
  rate: string;
}

/** まだ口座に分けていない分（口座・資産配分の入れ方で、まとめた器がある世帯）。無ければ null */
export function unallocatedOf(req: EngineRequest): Unallocated | null {
  const h = req.input.household;
  const p = pooledOf(h);
  if (p === undefined) return null;
  const base = req.input.baseMonth;
  const end = `${req.input.endYear}-12`;
  const stopAge = stopAgeOrEstimate(req);
  const stop = stopMonth(h, stopAge);
  const others = accountsOf(h);
  const value = Math.max(0, valueOf(p) - others.reduce((s, a) => s + valueOf(a), 0));
  const mine = monthlyByMonth(h, base, end, [p], stop);
  const theirs = monthlyByMonth(h, base, end, others, stop);
  const rest = new Map<string, number>();
  for (const [m, v] of mine) rest.set(m, Math.max(0, v - (theirs.get(m) ?? 0)));
  const steps = stepsFromMonthly(h, base, rest, stopAge);
  return { value, steps, rate: rateOf(req, p) };
}

/** まだ分けていない分が残っているか */
export const hasUnallocated = (u: Unallocated | null): boolean => u !== null && (u.value > 0 || u.steps.some((s) => s.monthly > 0));

/** 合計の入れ方で見た値（合計・毎月の積立の期間・平均の利回り） */
export interface TotalView {
  value: number;
  steps: Step[];
  rate: string;
  /** 運用しない分（金額。合計の入れ方のときだけ。入れていなければ null。0031） */
  uninvested: number | null;
}

export function totalViewOf(req: EngineRequest): TotalView {
  const h = req.input.household;
  const p = pooledOf(h);
  // 平均の利回りが空欄なら、計算と同じ前提条件の運用利回り（0050 の 2026-10-31 の追記）
  if (methodOf(req) === "total" && p !== undefined) return { value: valueOf(p), steps: stepsOf(h, req.input.baseMonth, p), rate: rateOf(req, p), uninvested: p.uninvested ?? null };
  const base = req.input.baseMonth;
  const end = `${req.input.endYear}-12`;
  const stopAge = stopAgeOrEstimate(req);
  const list = accountsOf(h);
  const un = unallocatedOf(req);
  const unValue = un?.value ?? 0;
  const value = list.reduce((s, a) => s + valueOf(a), 0) + unValue;
  const monthly = monthlyByMonth(h, base, end, list, stopMonth(h, stopAge));
  if (un !== null) {
    const self = selfOf(h);
    for (let m = base; m <= end; m = addMonths(m, 1)) {
      const age = self === undefined ? 0 : ageAt(self, m);
      const v = monthlyAt(un.steps, age);
      if (v > 0 && (self === undefined || age < stopAge)) monthly.set(m, (monthly.get(m) ?? 0) + v);
    }
  }
  // 平均の利回り: 残高で重み（残高が無ければ単純な平均）
  const parts = list.map((a) => ({ v: valueOf(a), r: Number(rateOf(req, a)) }));
  if (un !== null) parts.push({ v: unValue, r: Number(un.rate) });
  const wsum = parts.reduce((s, x) => s + x.v, 0);
  const avg = parts.length === 0 ? 0.02 : wsum > 0 ? parts.reduce((s, x) => s + x.v * x.r, 0) / wsum : parts.reduce((s, x) => s + x.r, 0) / parts.length;
  return { value, steps: stepsFromMonthly(h, base, monthly, stopAge), rate: rateText(avg), uninvested: null };
}

/** 率の小数（0.0374…）を、0.1% の刻みの10進の文字列にする */
export function rateText(r: number): string {
  const per = Math.round(r * 1000);
  const sign = per < 0 ? "-" : "";
  const a = Math.abs(per);
  return `${sign}${Math.floor(a / 1000)}.${String(a % 1000).padStart(3, "0")}`.replace(/\.?0+$/, "") || "0";
}

/** 入れ方を切り替える（入力は消さない。合計にするときは、口座ごとの値を足して合計の器を作り直す） */
export function switchMethod(wh: WorkingHousehold, to: Method): WorkingHousehold {
  const from = methodOf(wh.request);
  if (from === to) return wh;
  const next = mutate(wh, (h, req) => {
    if (to === "total") {
      const view = totalViewOf({ ...req, input: { ...req.input, assumptions: { ...req.input.assumptions, investment: { ...investmentOf(req), method: from } } } } as EngineRequest);
      let p = pooledOf(h);
      const self = selfOf(h);
      if (p === undefined) {
        p = { id: newId(), kind: "pooled", owner: self?.id ?? h.members[0]?.id ?? "", marketValue: confirmedBox(0), asOf: req.input.baseMonth, contributions: [] };
        (h.accounts ??= []).push(p);
      }
      // 口座が無く合計が0円なら、未入力の印で始める（0円のまま黙って計算しない）
      const none = Math.round(view.value) === 0 && accountsOf(h).length === 0;
      p.marketValue = none ? standardBox(0, UNENTERED_BALANCE) : confirmedBox(Math.round(view.value));
      p.expectedReturn = view.rate;
      writeSteps(h, req.input.baseMonth, p, "all", view.steps, stopAgeOf(h));
    }
    setInvestment(req, { method: to === "accounts" ? undefined : to });
    if (to !== "total") dropDoneUnallocated(h, req);
  });
  // 資産配分にしたら、画面に出している配分・信託報酬・期待リターンを計算に渡す。資産配分から戻したら、推定のまま書いた期待リターンを外す
  // （口座の入れ方で資産の配分を持つ口座の利回りが、切り替える前と同じになるように。0137）
  if (to === "allocation") return fillAllocation(next);
  if (from === "allocation") return dropEstimatedClassReturns(next);
  return next;
}

/** まだ分けていない分が0になったら、まとめた器を外す（外したら true） */
export function dropDoneUnallocated(h: Household, req: EngineRequest): boolean {
  if (methodOf(req) === "total") return false;
  const p = pooledOf(h);
  if (p === undefined) return false;
  if (hasUnallocated(unallocatedOf(req))) return false;
  h.accounts = (h.accounts ?? []).filter((a) => a !== p);
  return true;
}

/** 合計の入れ方の値を書き換える（まとめた器が無ければ作る） */
export function editTotal(wh: WorkingHousehold, patch: { value?: number; rate?: string; steps?: Step[]; uninvested?: number | null }): WorkingHousehold {
  return mutate(wh, (h, req) => {
    let p = pooledOf(h);
    if (p === undefined) {
      const view = totalViewOf(req);
      const self = selfOf(h);
      const none = Math.round(view.value) === 0 && accountsOf(h).length === 0;
      p = { id: newId(), kind: "pooled", owner: self?.id ?? h.members[0]?.id ?? "", marketValue: none ? standardBox(0, UNENTERED_BALANCE) : confirmedBox(Math.round(view.value)), asOf: req.input.baseMonth, expectedReturn: view.rate, contributions: [] };
      writeSteps(h, req.input.baseMonth, p, "all", view.steps, stopAgeOf(h));
      (h.accounts ??= []).push(p);
    }
    if (patch.value !== undefined) p.marketValue = confirmedBox(Math.max(0, Math.round(patch.value)));
    if (patch.rate !== undefined) p.expectedReturn = patch.rate;
    if (patch.steps !== undefined) writeSteps(h, req.input.baseMonth, p, "all", patch.steps, stopAgeOf(h));
    // 運用しない分（0031。0 と空は外す）
    if (patch.uninvested !== undefined) {
      if (patch.uninvested === null || patch.uninvested <= 0) delete p.uninvested;
      else p.uninvested = Math.round(patch.uninvested);
    }
  });
}

// ---- 資産配分 ----

/** 資産配分の割合の表の資産の種類（0252） */
export interface ClassDef {
  key: string;
  /** 名前（前提条件の「資産の種類ごとの利回り」と同じ。labels.ts の ASSET_CLASSES） */
  name: string;
  /** 「＋ 資産の種類を足す」の見出し */
  group: "株式" | "債券" | "REIT" | "コモディティ・預金";
  color: string;
  /** 株などの割合に数える（株式・REIT） */
  risky: boolean;
  /** 期待リターンの目安（presets.ts の preset.invest.<種類>.return。無い種類〔外貨預金〕は預金の利回りで計算するので "0"） */
  readonly mu: string;
  /** 値動きの大きさの目安（preset.invest.<種類>.volatility） */
  readonly sd: string;
}

/** 期待リターン（mu）と値動きの大きさ（sd）は presets.ts の目安 preset.invest.<種類>.return・volatility（事務所の推定の値があればその値。読むたびに引く） */
const classPreset = (key: string) => ({
  get mu(): string {
    return isPresetId(`preset.invest.${key}.return`) ? presetRate(`preset.invest.${key}.return`) : "0";
  },
  get sd(): string {
    return isPresetId(`preset.invest.${key}.volatility`) ? presetRate(`preset.invest.${key}.volatility`) : "0";
  },
});
const def = (key: string, group: ClassDef["group"], color: string, risky: boolean): ClassDef => ({ key, name: ASSET_CLASSES.find((o) => o.value === key)?.label ?? key, group, color, risky, ...classPreset(key) });
/**
 * 資産配分の割合の表で選べる資産の種類（0252。並びは表の並び）。前の「外国株式」「外国債券」（equity.global・bond.global）は先進国と読み替え、
 * 新興国・国内債券・国内REIT・コモディティ・外貨預金を足した。バランス型・不動産・その他は出さない（前提条件の利回りには残す）
 */
export const CLASSES: readonly ClassDef[] = [
  def("equity.domestic", "株式", "#2b4c8c", true),
  def("equity.global", "株式", "#5a7fc0", true),
  def("equity.emerging", "株式", "#93b1e3", true),
  def("bond.domestic", "債券", "#2f7a68", false),
  def("bond.global", "債券", "#6fae9c", false),
  def("bond.emerging", "債券", "#a9d6c8", false),
  def("reit.domestic", "REIT", "#a8803a", true),
  def("reit.global", "REIT", "#d2ae66", true),
  def("commodity", "コモディティ・預金", "#b5869e", false),
  def("cash.deposit", "コモディティ・預金", "#cfd5dd", false),
  def("cash.foreign", "コモディティ・預金", "#97a3b3", false),
];
/** 表に無い種類（前の版の配分・段階の配分のバランス型など）の見せ方 */
export const classDefOf = (key: string): ClassDef => CLASSES.find((c) => c.key === key) ?? def(key, "コモディティ・預金", "#bcbcbc", false);
/** 相場が下がる場合に下げる資産クラス（株・REIT。labels.ts の1か所） */
export const RISKY_CLASSES: readonly string[] = RISKY_ASSET_CLASSES;

type MixPart = { assetClass: string; share: string };

/** 割合の標準（0252）: GPIF の基本ポートフォリオ（国内債券・先進国債券〔外国債券〕・国内株式・先進国株式〔外国株式〕を25%ずつ） */
export const GPIF_MIX: readonly MixPart[] = [
  { assetClass: "equity.domestic", share: "0.25" },
  { assetClass: "equity.global", share: "0.25" },
  { assetClass: "bond.domestic", share: "0.25" },
  { assetClass: "bond.global", share: "0.25" },
];
/** 割合の既定: 事務所の既定値の「資産の種類ごとの割合」（無ければ GPIF の基本ポートフォリオ）。新しく資産配分にする世帯がこの割合で始める */
export const defaultMix = (): MixPart[] => (officeNow().assetMix ?? GPIF_MIX).map((m) => ({ ...m }));

/** 資産の種類の信託報酬の目安（preset.invest.<種類>.fee。事務所の推定の値があればその値。目安の無い種類〔バランス型など〕は null） */
export const classFeePreset = (assetClass: string): string | null => (isPresetId(`preset.invest.${assetClass}.fee`) ? presetRate(`preset.invest.${assetClass}.fee`) : null);

/** 配分の種類ごとの信託報酬の目安（目安の無い種類は入れない） */
export function defaultFees(mix: readonly MixPart[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of mix) {
    const f = classFeePreset(m.assetClass);
    if (f !== null) out[m.assetClass] = f;
  }
  return out;
}

/** まだ配分の無い世帯に書く配分（割合の既定と、その種類の信託報酬の目安） */
const startAllocation = (): NonNullable<InvestmentSetting["allocation"]> => {
  const mix = defaultMix();
  return { mix, fees: defaultFees(mix) };
};

/**
 * 計算と同じ、資産の種類の信託報酬（エンジンの engine/investment.ts と同じ: 種類ごとの値 fees、無ければ前の版の配分全体の値 fee、どちらも無ければ0）。
 * まだ配分の無い世帯は目安
 */
export function classFeeOf(req: EngineRequest, assetClass: string): string {
  const alloc = investmentOf(req).allocation;
  if (alloc === undefined) return classFeePreset(assetClass) ?? "0";
  return alloc.fees?.[assetClass] ?? alloc.fee ?? "0";
}

// ---- 資産配分を計算に渡す（0137）----
// 画面に出している割合・信託報酬・期待リターンと、計算に渡す値を食い違わせない。期待リターンの無い資産の種類（預金の種類を除く）は、目安を
// 「推定」の印で前提条件の資産の種類ごとの利回り（assumptions.assetReturns）に書く（打つと確定。空にすると目安の推定に戻る）。預金の種類
// （現金・外貨預金）は前提条件の預金の利回りに任せる（書かない）

/** 資産の種類の期待リターンの欄のキー（前提条件の「資産の種類ごとの利回り」の欄と同じ。仮の印のキー） */
export const classReturnKey = (assetClass: string): string => `assume/assetReturns/${assetClass}/default`;

const classPresetId = (assetClass: string): string => `preset.invest.${assetClass}.return`;

/** 資産の種類の期待リターンの目安（無い資産の種類は null） */
export const classReturnPreset = (assetClass: string): string | null => (isPresetId(classPresetId(assetClass)) ? presetRate(classPresetId(assetClass)) : null);

/** 期待リターンの目安の根拠の文（事務所の推定の値があればその根拠の文） */
export const classReturnBasis = (assetClass: string): string => {
  const name = classDefOf(assetClass).name;
  return presetBasis(presetText(classPresetId(assetClass), (v) => `${name}の期待リターンの目安 ${pctText(String(v))}`));
};

/** 資産配分の割合（今と段階）に出てくる、割合のある資産の種類 */
function allocationClasses(req: EngineRequest): string[] {
  const alloc = investmentOf(req).allocation;
  const mixes = [alloc?.mix ?? defaultMix(), ...(alloc?.stages ?? []).map((st) => st.mix)];
  return [...new Set(mixes.flatMap((m) => m.filter((x) => Number(x.share) > 0).map((x) => x.assetClass)))];
}

/** 資産配分（今と段階）に出てくる種類のうち、信託報酬がまだ無い物（種類ごとの信託報酬で、目安のある種類だけ。前の版の配分全体の値があれば無いと数えない。0252） */
function missingFees(req: EngineRequest): string[] {
  const alloc = investmentOf(req).allocation;
  if (alloc === undefined || alloc.fee !== undefined) return [];
  const mixes = [alloc.mix, ...(alloc.stages ?? []).map((st) => st.mix)];
  const used = [...new Set(mixes.flatMap((m) => m.map((x) => x.assetClass)))];
  return used.filter((c) => alloc.fees?.[c] === undefined && classFeePreset(c) !== null);
}

/**
 * 資産配分の入れ方で、まだ計算に渡っていないもの（配分そのもの・期待リターンの無い資産の種類〔預金の種類と目安の無い種類は除く〕・信託報酬の無い資産の種類）。
 * 資産配分の入れ方でない・全部渡っていれば空
 */
export function allocationGaps(req: EngineRequest): string[] {
  const inv = investmentOf(req);
  if (inv.method !== "allocation") return [];
  const out: string[] = [];
  if (inv.allocation === undefined) out.push("割合と信託報酬");
  const own = req.input.assumptions?.assetReturns ?? {};
  for (const c of allocationClasses(req)) if (!DEPOSIT_CLASSES.has(c) && own[c] === undefined && classReturnPreset(c) !== null) out.push(`${classDefOf(c).name}の期待リターン`);
  for (const c of missingFees(req)) out.push(`${classDefOf(c).name}の信託報酬`);
  return out;
}

/** 資産配分を計算に渡す（allocationGaps の分を書く。割合は既定、信託報酬と期待リターンは目安〔期待リターンは推定の印で〕）。渡っていれば同じ世帯 */
export function fillAllocation(wh: WorkingHousehold): WorkingHousehold {
  if (allocationGaps(wh.request).length === 0) return wh;
  const assumed = { ...wh.assumed };
  const next = mutate(wh, (_h, req) => {
    if (investmentOf(req).allocation === undefined) setInvestment(req, { allocation: startAllocation() });
    const missing = missingFees(req);
    const alloc = investmentOf(req).allocation;
    if (missing.length > 0 && alloc !== undefined) setInvestment(req, { allocation: { ...alloc, fees: { ...(alloc.fees ?? {}), ...defaultFees(missing.map((c) => ({ assetClass: c, share: "0" }))) } } });
    const a = (req.input.assumptions ??= { investmentReturn: { default: "0.01" } });
    for (const c of allocationClasses(req)) {
      const mu = classReturnPreset(c);
      if (DEPOSIT_CLASSES.has(c) || a.assetReturns?.[c] !== undefined || mu === null) continue;
      (a.assetReturns ??= {})[c] = { default: mu };
      assumed[classReturnKey(c)] = classReturnBasis(c);
    }
  });
  return { ...next, assumed };
}

/**
 * 推定のまま（仮の印のまま）の資産の種類の期待リターンを外す（資産配分から別の入れ方に戻したとき）。外すのは資産配分で目安を書く種類
 * （fillAllocation と同じく、預金の種類でなく目安のある物）だけ。事務所の既定値で写した不動産（貸していない不動産の値動き。0073 の追記 2026-11-07）は残す
 */
export function dropEstimatedClassReturns(wh: WorkingHousehold): WorkingHousehold {
  const own = wh.request.input.assumptions?.assetReturns ?? {};
  const marked = Object.keys(own).filter((c) => !DEPOSIT_CLASSES.has(c) && classReturnPreset(c) !== null && wh.assumed[classReturnKey(c)] !== undefined);
  if (marked.length === 0) return wh;
  const next = mutate(wh, (_h, req) => {
    const a = req.input.assumptions;
    if (a?.assetReturns === undefined) return;
    for (const c of marked) delete a.assetReturns[c];
    if (Object.keys(a.assetReturns).length === 0) delete a.assetReturns;
  });
  return { ...next, assumed: Object.fromEntries(Object.entries(next.assumed).filter(([k]) => !marked.some((c) => classReturnKey(c) === k))) };
}

/**
 * 資産配分の表で期待リターンを直す: 値を書いたら確定（推定の印を外す）。空にしたら、目安のある種類は目安の推定に戻し（画面と計算を食い違わせない）、
 * 預金の種類と目安の無い種類は外す（預金の利回り・運用利回りで計算）
 */
export function setClassReturn(wh: WorkingHousehold, assetClass: string, v: string | null): WorkingHousehold {
  const mu = v === null && !DEPOSIT_CLASSES.has(assetClass) ? classReturnPreset(assetClass) : null;
  const next = mutate(wh, (_h, req) => {
    const a = (req.input.assumptions ??= { investmentReturn: { default: "0.01" } });
    const m = { ...(a.assetReturns ?? {}) };
    const value = v ?? mu;
    if (value === null) delete m[assetClass];
    else m[assetClass] = { ...(m[assetClass] ?? {}), default: value };
    if (Object.keys(m).length === 0) delete a.assetReturns;
    else a.assetReturns = m;
  });
  const { [classReturnKey(assetClass)]: _old, ...rest } = next.assumed;
  void _old;
  return { ...next, assumed: v === null && mu !== null ? { ...rest, [classReturnKey(assetClass)]: classReturnBasis(assetClass) } : rest };
}

export interface ClassRow {
  key: string;
  name: string;
  color: string;
  /** 割合（%。小数第1位まで） */
  weight: number;
  /** 割合（%。丸める前。合計の見せ方に使う） */
  weightRaw: number;
  /** 期待リターン（10進の文字列）と、FP が入れた値か */
  mu: string;
  muOwn: boolean;
  sd: string;
  sdOwn: boolean;
  /** 信託報酬（計算に使う値。10進の文字列）と、世帯に値があるか（無ければ目安か0。classFeeOf） */
  fee: string;
  feeOwn: boolean;
}

/** 表に出す配分（まだ配分の無い世帯は既定の割合） */
const shownMix = (req: EngineRequest): readonly MixPart[] => investmentOf(req).allocation?.mix ?? defaultMix();

/** 資産配分の割合の表の行（今の配分の種類だけ。表の種類の並び〔CLASSES〕で、表に無い種類は後ろ。同じ種類が2行あれば割合を足す） */
export function classRows(req: EngineRequest): ClassRow[] {
  const inv = investmentOf(req);
  const mix = shownMix(req);
  const a = req.input.assumptions;
  const year = parseYm(req.input.baseMonth).y + 1;
  const order = (k: string) => {
    const i = CLASSES.findIndex((c) => c.key === k);
    return i < 0 ? CLASSES.length : i;
  };
  const keys = [...new Set(mix.map((m) => m.assetClass))].sort((x, y) => order(x) - order(y));
  return keys.map((key) => {
    const c = classDefOf(key);
    const own = a?.assetReturns?.[key]?.default;
    const sd = a?.assetVolatility?.[key];
    // 期待リターンの無い種類は、計算と同じ値（預金の種類は預金の利回り、ほかは運用利回り。資産配分の入れ方でなければ目安を見せる。0137）
    const fallback = inv.method === "allocation" || DEPOSIT_CLASSES.has(key) || classReturnPreset(key) === null ? classRate(req, key, year).rate : c.mu;
    const share = mix.filter((m) => m.assetClass === key).reduce((s, m) => s + Number(m.share), 0);
    const fee = classFeeOf(req, key);
    return { key, name: c.name, color: c.color, weight: Math.round(share * 1000) / 10, weightRaw: share * 100, mu: own ?? fallback, muOwn: own !== undefined, sd: sd ?? c.sd, sdOwn: sd !== undefined, fee, feeOwn: inv.allocation?.fees?.[key] !== undefined };
  });
}

/** 「＋ 資産の種類を足す」で選べる種類（表の種類のうち、今の配分に無い物。見出しの順） */
export function addableClasses(req: EngineRequest): { group: ClassDef["group"]; list: ClassDef[] }[] {
  const have = new Set(shownMix(req).map((m) => m.assetClass));
  const groups: ClassDef["group"][] = ["株式", "債券", "REIT", "コモディティ・預金"];
  return groups.map((group) => ({ group, list: CLASSES.filter((c) => c.group === group && !have.has(c.key)) })).filter((g) => g.list.length > 0);
}

export interface Portfolio {
  /** 組み合わせた期待リターン（割合で平均） */
  expected: number;
  /** 信託報酬（種類ごとの信託報酬を割合でならした値。0252） */
  fee: number;
  /** 信託報酬を引いた利回り */
  net: number;
  /** 値動きの大きさ（相関の目安で組み合わせた標準偏差） */
  sd: number;
  /** 株などの割合 */
  risky: number;
}

export function portfolioOf(req: EngineRequest): Portfolio {
  const rows = classRows(req);
  const total = rows.reduce((s, r) => s + r.weight, 0) || 1;
  const w = rows.map((r) => r.weight / total);
  const expected = rows.reduce((s, r, i) => s + (w[i] ?? 0) * Number(r.mu), 0);
  let v = 0;
  for (let i = 0; i < rows.length; i++) for (let j = 0; j < rows.length; j++) v += (w[i] ?? 0) * (w[j] ?? 0) * Number(rows[i]?.sd) * Number(rows[j]?.sd) * investCorrelation(rows[i]?.key ?? "", rows[j]?.key ?? "");
  // 信託報酬: 種類ごとの値を割合でならす（計算と同じ。配分を書いた世帯は書いた値〔無い種類は前の版の配分全体の値、それも無ければ引かない〕、まだ配分の無い世帯は目安）
  const fee = rows.reduce((s, r, i) => s + (w[i] ?? 0) * Number(r.fee), 0);
  const risky = rows.reduce((s, r, i) => s + (classDefOf(r.key).risky ? (w[i] ?? 0) : 0), 0);
  return { expected, fee, net: expected - fee, sd: Math.sqrt(Math.max(0, v)), risky };
}

/**
 * 割合（%の数）を、合計で割った10進の文字列の配分にする（小数第4位まで。端数は最も大きい行で合わせ、合計をちょうど100%にする〔0177 の「合計を100%にする」と同じ〕。
 * 表の行は0%でも残す。全部0なら既定の割合）
 */
export function mixFromWeights(weights: readonly { key: string; weight: number }[]): MixPart[] {
  const total = weights.reduce((s, x) => s + Math.max(0, x.weight), 0);
  if (total <= 0) return defaultMix();
  const units = weights.map((x) => Math.round((Math.max(0, x.weight) / total) * 10000));
  const rest = 10000 - units.reduce((s, n) => s + n, 0);
  if (rest !== 0) {
    const big = units.indexOf(Math.max(...units));
    units[big] = (units[big] ?? 0) + rest;
  }
  return weights.map((x, i) => ({ assetClass: x.key, share: unitsText(units[i] ?? 0) }));
}

/** 1万分の1の数を、小数4桁までの10進の文字列にする */
function unitsText(n: number): string {
  return n >= 10000 ? "1" : `0.${String(n).padStart(4, "0")}`.replace(/0+$/, "").replace(/\.$/, "") || "0";
}

/** 資産配分を書き換える（まだ無ければ既定から始める） */
export function editAllocation(req: EngineRequest, patch: { mix?: MixPart[]; fees?: Record<string, string>; rebalance?: boolean }): void {
  const inv = investmentOf(req);
  const cur = inv.allocation ?? startAllocation();
  const next = { ...cur, ...patch };
  if (next.rebalance === true) delete next.rebalance;
  setInvestment(req, { allocation: next });
}

/** 割合の表の1行の割合を直す（ほかの行と合わせて合計で割る。今の決まりのまま） */
export function setClassWeight(req: EngineRequest, key: string, weight: number): void {
  editAllocation(req, { mix: mixFromWeights(classRows(req).map((x) => ({ key: x.key, weight: x.key === key ? weight : x.weight }))) });
}

/** 割合の表に資産の種類を足す（割合0%で足す。信託報酬は、世帯に値が無ければ目安） */
export function addClass(req: EngineRequest, key: string): void {
  const cur = investmentOf(req).allocation ?? startAllocation();
  if (cur.mix.some((m) => m.assetClass === key)) return;
  const fee = cur.fees?.[key] ?? classFeePreset(key);
  editAllocation(req, { mix: [...cur.mix, { assetClass: key, share: "0" }], ...(fee !== null && cur.fees?.[key] === undefined ? { fees: { ...(cur.fees ?? {}), [key]: fee } } : {}) });
}

/** 割合の表から資産の種類を外す（残りの割合を合計で割り直す。1行だけなら外さない。段階の配分に無い種類は、信託報酬も外す） */
export function removeClass(req: EngineRequest, key: string): void {
  const cur = investmentOf(req).allocation ?? startAllocation();
  const rows = classRows(req).filter((x) => x.key !== key);
  if (rows.length === 0) return;
  const inStages = (cur.stages ?? []).some((st) => st.mix.some((m) => m.assetClass === key));
  const { [key]: _gone, ...fees } = cur.fees ?? {};
  void _gone;
  editAllocation(req, { mix: mixFromWeights(rows.map((x) => ({ key: x.key, weight: x.weight }))), ...(cur.fees !== undefined && !inStages ? { fees } : {}) });
}

/** 割合の表の1行の信託報酬を直す（空にしたら目安。目安の無い種類は外す＝前の版の配分全体の値か0） */
export function setClassFee(req: EngineRequest, key: string, v: string | null): void {
  const cur = investmentOf(req).allocation ?? startAllocation();
  const value = v ?? classFeePreset(key);
  const { [key]: _old, ...rest } = cur.fees ?? {};
  void _old;
  editAllocation(req, { fees: value === null ? rest : { ...rest, [key]: value } });
}

// ---- お金の行き先（取り崩す順番・取り崩さない口座・決済口座・預金に残しておく額。0026 の追記）----

/** エンジンの標準の取り崩しの順番（器の種類） */
export const STANDARD_ORDER_KINDS: readonly string[] = ["deposit", "fxDeposit", "zaikei", "taxable", "cryptoAsset", "esop", "legacyNisa", "nisa"];
/** 取り崩す順番に並べない器（受け取りの決まりで預金に入る器・まとめた金融資産の器。エンジンも順番では取り崩さない） */
const NOT_ORDERED: ReadonlySet<string> = new Set(["ideco", "corporateDc", "smallBusinessMutualAid", "pooled"]);
/** 取り崩す順番に並べる器（売ったときの税の扱いが雑所得の暗号資産は、エンジンが取り崩さないので並べない。0124） */
const orderable = (a: Account): boolean => isFinancial(a) && !NOT_ORDERED.has(a.kind) && !(a.kind === "cryptoAsset" && a.cryptoTaxation === "miscellaneous");

/** 決済口座（収支が入る口座。印のある器、無ければ最初の預金。エンジンと同じ読み方） */
export function settlementOf(h: Household): Account | undefined {
  const list = (h.accounts ?? []).filter(isFinancial);
  return list.find((a) => a.settlement === true) ?? list.find((a) => a.kind === "deposit");
}

/** 決済口座を選ぶ（選んだ口座に印を付け、ほかの口座の印を外す。今の決済口座を選び直したときは何も変えない） */
export function setSettlement(h: Household, id: string): void {
  if (settlementOf(h)?.id === id) return;
  for (const a of h.accounts ?? []) {
    if (a.id === id) a.settlement = true;
    else delete a.settlement;
  }
}

export interface WithdrawView {
  /** 決済口座（順番には入れない。年の収支が入り、ここが足りなくなるとほかの口座から取り崩す） */
  settlement: Account | undefined;
  /** 取り崩す口座（取り崩す順） */
  included: Account[];
  /** 取り崩さない口座（順番に無い器） */
  excluded: Account[];
  /** 順番を入れていない（エンジンの標準の順番） */
  standard: boolean;
  /** 口座ごとの順番（物の ID で書いた順番）。false はまとまり（器の種類）の順番 */
  byAccount: boolean;
}

/** 取り崩す順番の見え方（エンジンの取り崩しと同じ決まりで、口座ごとに並べる。書かなかった器は取り崩さない） */
export function withdrawViewOf(req: EngineRequest): WithdrawView {
  const h = req.input.household;
  const settlement = settlementOf(h);
  const cands = (h.accounts ?? []).filter((a) => orderable(a) && a !== settlement);
  const order = req.input.assumptions?.withdrawal?.order;
  const included: Account[] = [];
  for (const o of order ?? STANDARD_ORDER_KINDS.map((kind) => ({ kind }))) {
    const hits = "object" in o ? cands.filter((a) => a.id === o.object) : cands.filter((a) => a.kind === o.kind);
    for (const a of hits) if (!included.includes(a)) included.push(a);
  }
  return { settlement, included, excluded: cands.filter((a) => !included.includes(a)), standard: order === undefined, byAccount: (order ?? []).some((o) => "object" in o) };
}

/**
 * 取り崩す順番を口座ごとに書く: 選んだ口座を物の ID の順に並べ、その後に、取り崩さない口座の無い器の種類を標準の順で足す
 * （後から足した口座と、エンジンが作る器〔NISA の枠を超えた分の課税口座など〕を最後に取り崩すため）。標準と同じになったら順番を消す
 */
export function setWithdrawOrder(req: EngineRequest, includedIds: readonly string[]): void {
  const a = (req.input.assumptions ??= { investmentReturn: { default: "0.01" } });
  const w = { ...(a.withdrawal ?? {}) };
  const h = req.input.household;
  const settlement = settlementOf(h);
  const cands = (h.accounts ?? []).filter((x) => orderable(x) && x !== settlement);
  const ids = includedIds.filter((id) => cands.some((x) => x.id === id));
  const off = new Set(cands.filter((x) => !ids.includes(x.id)).map((x) => x.kind));
  const order = [...ids.map((object) => ({ object })), ...STANDARD_ORDER_KINDS.filter((k) => !off.has(k)).map((kind) => ({ kind }))];
  // 標準の順番と同じ並び（取り崩さない口座が無く、口座の並びが標準どおり）なら順番を消す
  const std = withdrawViewOf({ ...req, input: { ...req.input, assumptions: { ...a, withdrawal: { ...w, order: undefined } } } } as EngineRequest);
  if (off.size === 0 && std.included.map((x) => x.id).join() === ids.join()) delete w.order;
  else w.order = order;
  if (w.order === undefined) delete w.order;
  if (Object.keys(w).length === 0) delete a.withdrawal;
  else a.withdrawal = w;
}

/** 取り崩す順番を標準に戻す */
export function resetWithdrawOrder(req: EngineRequest): void {
  const a = req.input.assumptions;
  if (a?.withdrawal === undefined) return;
  const w = { ...a.withdrawal };
  delete w.order;
  if (Object.keys(w).length === 0) delete a.withdrawal;
  else a.withdrawal = w;
}

/** 取り崩す順番に並ぶ口座の数（収支が入る口座を含む）。2つ以上のときだけ「お金の行き先」に意味がある */
export function withdrawableCount(req: EngineRequest): number {
  const v = withdrawViewOf(req);
  return (v.settlement !== undefined ? 1 : 0) + v.included.length + v.excluded.length;
}

/** 器の呼び名（種類と名義。例「NISA（夫）」。名前のある口座は「楽天証券（NISA・夫）」。0223） */
export const accountName = (a: Account, owner: string): string => withAccountLabel(a, kindShort(a.kind), owner);
/** 種類の短い名前（括弧の補足を除く。例「企業型DC」） */
export const kindShort = (kind: string): string => (KIND_INFO[kind]?.name ?? "口座").replace(/（[^）]*）$/, "");

/** 今の基本生活費の月額（最初の生活費の物。合計の入れ方は合計、費目の入れ方は費目の合計） */
export function livingMonthlyOf(h: Household): number | null {
  const l = (h.livingExpenses ?? [])[0];
  if (l === undefined) return null;
  // 内訳の合計をそろえているときは、そろえた額（0262）
  return l.mode === "total" ? (l.monthly?.value ?? null) : (l.categoryTotal?.value ?? (l.categories ?? []).reduce((s, c) => s + (c.monthly.value ?? 0), 0));
}

/** 預金に残しておく額の目安（押した時の基本生活費の月数分。生活費を追いかけない）。基本生活費が無ければ null */
export function reservePreset(h: Household, months: 6 | 12): { value: number; basis: string } | null {
  const m = livingMonthlyOf(h);
  if (m === null || m <= 0) return null;
  const value = Math.round((m * months) / MAN) * MAN;
  return { value, basis: `目安のボタンの値（基本生活費 月${(m / MAN).toFixed(1).replace(/\.0$/, "")}万円の${months === 6 ? "6か月分" : "1年分"}。押した時の額で、生活費を変えても追いかけません）` };
}

// ---- NISA の枠の見込み ----

/** NISA の枠（画面の知らせだけに使う目安。計算はエンジンの制度データ） */
const NISA = { tsumitate: 1_200_000, growth: 2_400_000, lifetime: 18_000_000, growthLifetime: 12_000_000 };

export interface NisaHit {
  year: number;
  age: number | null;
  kind: "lifetime" | "annual";
  /** その年に枠に入らない額 */
  over: number;
}

/**
 * NISA の枠を使い切る年の見込み（本人と配偶者の NISA。売った分の枠の復活は数えない）。つみたて投資枠の年120万円を超えた分は成長投資枠へ
 */
export function nisaHitOf(req: EngineRequest): NisaHit | null {
  const h = req.input.household;
  const base = req.input.baseMonth;
  const end = `${req.input.endYear}-12`;
  const stop = stopMonth(h, stopAgeOrEstimate(req));
  let best: NisaHit | null = null;
  for (const a of (h.accounts ?? []).filter((x) => x.kind === "nisa")) {
    const owner = ownerOf(h, a);
    let used = (a.frame as { lifetimeUsedCost?: number } | undefined)?.lifetimeUsedCost ?? a.costBasis?.value ?? valueOf(a);
    let usedG = (a.frame as { growthUsedCost?: number } | undefined)?.growthUsedCost ?? 0;
    const by = new Map<number, { t: number; g: number }>();
    for (const c of a.contributions ?? []) {
      const from = resolveTimepoint(h, c.from) ?? base;
      const to = resolveTimepoint(h, c.to) ?? stop ?? end;
      for (let m = from < base ? base : from; m <= to && m <= end; m = addMonths(m, 1)) {
        const y = parseYm(m).y;
        const e = by.get(y) ?? { t: 0, g: 0 };
        if (trancheOf(c) === "growth") e.g += c.monthly;
        else e.t += c.monthly;
        by.set(y, e);
      }
    }
    for (const y of [...by.keys()].sort((p, q) => p - q)) {
      const e = by.get(y) as { t: number; g: number };
      let t = Math.min(e.t, NISA.tsumitate);
      let g = e.g + (e.t - t);
      let over = 0;
      let kind: NisaHit["kind"] | null = null;
      if (g > NISA.growth) {
        over += g - NISA.growth;
        g = NISA.growth;
        kind = "annual";
      }
      const room = Math.max(0, NISA.lifetime - used);
      if (t > room) {
        over += t - room;
        t = room;
        kind = "lifetime";
      }
      const roomG = Math.min(room - t, Math.max(0, NISA.growthLifetime - usedG));
      if (g > roomG) {
        over += g - roomG;
        g = roomG;
        kind = "lifetime";
      }
      used += t + g;
      usedG += g;
      if (kind !== null && over > 0) {
        if (best === null || y < best.year) best = { year: y, age: owner === undefined ? null : y - parseYm(owner.birth.birthYearMonth).y, kind, over };
        break;
      }
    }
  }
  return best;
}

// ---- 預金から移す（0258） ----

/** 預金から移す行を入れられる口座（エンジンの FROM_DEPOSIT_KINDS と同じ。iDeCo・企業型DC・小規模企業共済は掛金の決まりがあるので出さない） */
export const FROM_DEPOSIT_KINDS: ReadonlySet<string> = new Set(["taxable", "nisa", "zaikei", "esop", "fxDeposit", "cryptoAsset"]);
/** 預金から移す行を入れられる口座か（収支が入る口座〔預金から出す元〕は除く） */
export const canMoveFromDeposit = (h: Household, a: Account): boolean => FROM_DEPOSIT_KINDS.has(a.kind) && a !== settlementOf(h);

/** 「？」の説明（利用者の判断の文） */
export const MOVE_HELP = "預金から、この口座へまとまった額を移します（時期ごとに1行）。何回かに分けて投資に移すときは、行を足します。NISA は年の枠を超えた分を預金に残すので、超えるときは年を分けて入れてください。";

/** 預金から移す行1つの見せ方 */
export interface MoveRow {
  id: string;
  /** 移す月（読めない時点は null） */
  ym: string | null;
  amount: number;
  /** 時期の右の説明（「今月」「2年後・ご本人47歳」） */
  when: string;
  /** 計算に入れない行の理由（計算基準月より前・表の最後の年より後） */
  skipped: string | null;
  /** NISA の枠を超えて預金に残す額と、どの枠か（目安。計算はエンジンの制度データ） */
  over: { kind: "annual" | "lifetime"; amount: number } | null;
}

/** 計算基準月からの隔たりの言い方（「今月」「5か月後」「2年後」「2年3か月後」「1年前」） */
function distanceText(base: string, ym: string): string {
  const b = parseYm(base);
  const t = parseYm(ym);
  const n = (t.y - b.y) * 12 + (t.m - b.m);
  if (n === 0) return "今月";
  const k = Math.abs(n);
  const y = Math.floor(k / 12);
  const m = k % 12;
  return `${y > 0 ? `${y}年` : ""}${m > 0 ? `${m}か月` : ""}${n > 0 ? "後" : "前"}`;
}

/** 預金から移す行（時期の順。同じ時期は入れた順） */
export function moveRowsOf(req: EngineRequest, a: Account, ownerName: string): MoveRow[] {
  const h = req.input.household;
  const base = req.input.baseMonth;
  const end = `${req.input.endYear}-12`;
  const owner = ownerOf(h, a);
  const overs = a.kind === "nisa" ? nisaMoveOvers(req, a) : new Map<string, MoveRow["over"]>();
  const rows = (a.fromDeposit ?? []).map((r, i) => {
    const ym = resolveTimepoint(h, r.at);
    const id = r.id ?? `#${i}`;
    let when = "";
    let skipped: string | null = null;
    if (ym !== null) {
      when = distanceText(base, ym) + (owner !== undefined && ym >= base ? `・${ownerName}${ageAt(owner, ym)}歳` : "");
      if (ym < base) skipped = "計算基準月より前なので、計算に入れていません（今の残高に入れてください）";
      else if (ym > end) skipped = `表の最後の年（${req.input.endYear}年）より後なので、計算に入れていません`;
    }
    return { id, ym, amount: r.amount, when, skipped, over: overs.get(id) ?? null, i };
  });
  rows.sort((x, y) => (x.ym ?? "9999-99").localeCompare(y.ym ?? "9999-99") || x.i - y.i);
  return rows.map(({ i: _i, ...r }) => r);
}

/** その年の積立・預金から移す行のうち、行の ID ごとに NISA の枠を超えて預金に残す額（目安。月の順に枠を使う。同じ月は積立が先。エンジンの plan.cashflow と同じ順） */
export function nisaMoveOvers(req: EngineRequest, a: Account): Map<string, { kind: "annual" | "lifetime"; amount: number }> {
  const h = req.input.household;
  const base = req.input.baseMonth;
  const end = `${req.input.endYear}-12`;
  const stop = stopMonth(h, stopAgeOrEstimate(req));
  const out = new Map<string, { kind: "annual" | "lifetime"; amount: number }>();
  const moves = (a.fromDeposit ?? []).map((r, i) => ({ id: r.id ?? `#${i}`, ym: resolveTimepoint(h, r.at), amount: r.amount })).filter((r) => r.ym !== null && r.ym >= base && r.ym <= end && r.amount > 0) as { id: string; ym: string; amount: number }[];
  if (moves.length === 0) return out;
  const last = moves.reduce((x, r) => (r.ym > x ? r.ym : x), base);
  // 同じ名義の NISA の枠を、この口座の積立と移す行で数える（名義の NISA はふつう1つ）
  let used = (a.frame as { lifetimeUsedCost?: number } | undefined)?.lifetimeUsedCost ?? a.costBasis?.value ?? valueOf(a);
  let usedG = (a.frame as { growthUsedCost?: number } | undefined)?.growthUsedCost ?? 0;
  let year = Number(base.slice(0, 4));
  let t = 0;
  let g = 0;
  const growthRoom = () => Math.max(0, Math.min(NISA.growth - g, NISA.lifetime - used, NISA.growthLifetime - usedG));
  const putGrowth = (amount: number): number => {
    const put = Math.min(amount, growthRoom());
    g += put;
    used += put;
    usedG += put;
    return put;
  };
  for (let m = base; m <= last; m = addMonths(m, 1)) {
    const y = Number(m.slice(0, 4));
    if (y !== year) {
      year = y;
      t = 0;
      g = 0;
    }
    for (const c of a.contributions ?? []) {
      if (c.payer === "employer" || c.monthly <= 0) continue;
      const from = resolveTimepoint(h, c.from) ?? base;
      const to = resolveTimepoint(h, c.to) ?? stop ?? end;
      if (m < from || m > to) continue;
      if (trancheOf(c) === "growth") putGrowth(c.monthly);
      else {
        const put = Math.max(0, Math.min(c.monthly, NISA.tsumitate - t, NISA.lifetime - used));
        t += put;
        used += put;
        putGrowth(c.monthly - put);
      }
    }
    for (const r of moves) {
      if (r.ym !== m) continue;
      const annualRoom = NISA.growth - g;
      const put = putGrowth(r.amount);
      if (put < r.amount) out.set(r.id, { kind: annualRoom <= put ? "annual" : "lifetime", amount: r.amount - put });
    }
  }
  return out;
}

/** NISA の枠を超えた行の知らせ（「この年の枠を超える 260万円は、預金に残しています（成長投資枠は年240万円）」） */
export function moveOverText(over: { kind: "annual" | "lifetime"; amount: number }): string {
  return over.kind === "annual"
    ? `この年の枠を超える ${amountText(over.amount)}は、預金に残しています（成長投資枠は年240万円）`
    : `生涯の枠を超える ${amountText(over.amount)}は、預金に残しています（生涯の枠は1,800万円、うち成長投資枠は1,200万円）`;
}

/** 預金から移す行を足す: 1行目は今月、2行目からは前の行（時期のいちばん後の行）の1年後に同じ額 */
export function addMove(h: Household, base: string, a: Account): string {
  const list = (a.fromDeposit ??= []);
  const last = list.map((r) => ({ ym: resolveTimepoint(h, r.at), amount: r.amount })).filter((r) => r.ym !== null).sort((x, y) => (x.ym as string).localeCompare(y.ym as string)).at(-1);
  const id = newId();
  list.push({ id, at: { at: last === undefined ? base : addMonths((last.ym as string) < base ? base : (last.ym as string), 12) }, amount: last?.amount ?? 0 });
  return id;
}

/** 預金から移す行を書き換える（時期は年月、額は円） */
export function editMove(a: Account, id: string, patch: { ym?: string; amount?: number }): void {
  const r = (a.fromDeposit ?? []).find((x, i) => (x.id ?? `#${i}`) === id);
  if (r === undefined) return;
  if (patch.ym !== undefined) r.at = { at: patch.ym } as Timepoint;
  if (patch.amount !== undefined) r.amount = patch.amount;
}

/** 預金から移す行を外す（全部外したら欄を消す） */
export function removeMove(a: Account, id: string): void {
  const next = (a.fromDeposit ?? []).filter((x, i) => (x.id ?? `#${i}`) !== id);
  if (next.length === 0) delete a.fromDeposit;
  else a.fromDeposit = next;
}

// ---- iDeCo・企業型DC の受け取り ----

export type PayoutMethod = "lumpSum" | "annuity" | "mixed";
export const PAYOUT_METHODS: readonly { id: PayoutMethod; label: string }[] = [
  { id: "lumpSum", label: "一時金" },
  { id: "annuity", label: "年金" },
  { id: "mixed", label: "併用" },
];

/** 受け取りを始める年齢の推定（退職の年。60〜65歳に収める） */
export function defaultPayoutAge(req: EngineRequest, a: Account): number {
  const h = req.input.household;
  const owner = ownerOf(h, a);
  const self = selfOf(h);
  const retire = owner !== undefined && owner.id !== self?.id ? (readLevers(req, owner.id).retireAge ?? retireAgeOf(req)) : retireAgeOf(req);
  return Math.min(65, Math.max(60, retire ?? 65));
}

/**
 * 受け取りを始める年齢の推定の根拠の文（「退職の年（63歳）」）。退職の年が65歳より後なら65歳で止めているので、そう書く（退職の年と言わない）。
 * 60歳より前なら、受け取りを始められる年齢の下限の60歳
 */
export function payoutAgeBasis(req: EngineRequest, a: Account): string {
  const h = req.input.household;
  const owner = ownerOf(h, a);
  const self = selfOf(h);
  const retire = owner !== undefined && owner.id !== self?.id ? (readLevers(req, owner.id).retireAge ?? retireAgeOf(req)) : retireAgeOf(req);
  const age = defaultPayoutAge(req, a);
  // iDeCo も同じ言い方（加入できる年齢の上限は2026年12月から70歳になる前の月まで〔制度データ ideco.enrollment.untilAge〕で、65歳は上限ではない。0150）
  if (retire !== null && retire > 65) return `${age}歳（推定は65歳までにしています）`;
  if (retire !== null && retire < 60) return `${age}歳（受け取りを始められる年齢の下限）`;
  return `退職の年（${age}歳）`;
}

/**
 * iDeCo の掛金を出す最後の年齢の表の言い方（通しの確かめ。0150）: 受け取りを始める年齢（入れた値か推定）と、加入できる年齢の上限
 * （制度データ ideco.enrollment.untilAge。2026年12月から70歳）の早いほう。受け取りを始めた月からは掛金を出さない（エンジンと同じ決まり）。
 * 表の最後の期間を「〜64歳（65歳で受け取りを始める前の月まで）」と書くのに使う。名義の人がいなければ null
 */
export function idecoStop(req: EngineRequest, a: Account): { stopAge: number; endNote: string } | null {
  const owner = ownerOf(req.input.household, a);
  if (owner === undefined) return null;
  const payout = payoutAgeOf(req.input.household, a) ?? defaultPayoutAge(req, a);
  const limit = regulationValue("ideco.enrollment.untilAge", `${ageReachedMonth(owner, payout)}-01`);
  const until = typeof limit === "number" ? limit : 65;
  return payout <= until ? { stopAge: payout, endNote: `${payout}歳で受け取りを始める前の月まで` } : { stopAge: until, endNote: `${until}歳になる前の月まで・加入できる年齢の上限` };
}

/** 受け取りを始める年齢（入れていれば。空欄は null） */
export function payoutAgeOf(h: Household, a: Account): number | null {
  const owner = ownerOf(h, a);
  const at = resolveTimepoint(h, a.payout?.start);
  return at === null || owner === undefined ? null : ageAt(owner, at);
}

/** 受け取りの欄を書き換える（受け取り方を空にすると、ほかの欄も外して推定に戻す） */
export function editPayout(h: Household, a: Account, patch: { method?: PayoutMethod | null; age?: number | null; destination?: "deposit" | "invest" }): void {
  const owner = ownerOf(h, a);
  if (patch.method === null) {
    delete a.payout;
    return;
  }
  if (a.payout === undefined && patch.method === undefined && (patch.age === null || patch.destination === "deposit")) return;
  const cur = a.payout ?? { method: "lumpSum" as PayoutMethod };
  const next: NonNullable<Account["payout"]> = { ...cur };
  if (patch.method !== undefined) {
    next.method = patch.method;
    if (patch.method === "mixed") next.lumpShare ??= "0.5";
    else delete next.lumpShare;
    if (patch.method !== "lumpSum") next.annuityYears ??= 10;
    else delete next.annuityYears;
  }
  if (patch.age !== undefined) {
    if (patch.age === null || owner === undefined) delete next.start;
    else {
      // 年齢で決めた時点（memberAge）は、同じ形のまま年齢だけ変える
      const ma = (cur.start as { memberAge?: { member: string; years: number } } | undefined)?.memberAge;
      next.start = ma !== undefined ? ({ memberAge: { ...ma, years: patch.age } } as Timepoint) : { at: ageReachedMonth(owner, patch.age) };
    }
  }
  if (patch.destination !== undefined) {
    if (patch.destination === "deposit") delete next.destination;
    else next.destination = patch.destination;
  }
  a.payout = next;
}

/** 受け取る額の概算（年1回の複利で、受け取りの年齢までの残高。税は一時金0・年金5%の目安） */
export function payoutEstimate(req: EngineRequest, a: Account): { age: number; balance: number; lump: number; annual: number; years: number } {
  const h = req.input.household;
  const owner = ownerOf(h, a);
  const base = req.input.baseMonth;
  const age = payoutAgeOf(h, a) ?? defaultPayoutAge(req, a);
  const now = owner === undefined ? age : ageAt(owner, base);
  const r = Number(rateOf(req, a));
  const steps = stepsOf(h, base, { ...a, contributions: (a.contributions ?? []).map((c) => ({ ...c, payer: "self" as const })) });
  let v = valueOf(a);
  for (let x = now; x < age; x++) v = v * (1 + r) + monthlyAt(steps, x) * 12 * (1 + r / 2);
  const method = a.payout?.method ?? "lumpSum";
  const years = a.payout?.annuityYears ?? 10;
  const lump = method === "lumpSum" ? v : method === "mixed" ? v * Number(a.payout?.lumpShare ?? "0.5") : 0;
  const annual = method === "lumpSum" ? 0 : ((v - lump) / years) * 0.95;
  return { age, balance: v, lump, annual, years };
}

// ---- 取り崩しの計画 ----

export interface DrawdownView {
  method: "none" | "fixed" | "rate";
  startAge: number;
  monthly: number;
  rate: string;
}

export function drawdownOf(req: EngineRequest): DrawdownView {
  const h = req.input.household;
  const self = selfOf(h);
  const dd = investmentOf(req).drawdown;
  if (dd === undefined || self === undefined) return { method: "none", startAge: presetNum("preset.withdrawal.startAge"), monthly: presetNum("preset.withdrawal.monthly"), rate: presetRate("preset.withdrawal.rate") };
  const at = resolveTimepoint(h, dd.start) ?? req.input.baseMonth;
  return { method: dd.method, startAge: ageAt(self, at), monthly: dd.monthly ?? presetNum("preset.withdrawal.monthly"), rate: dd.rate ?? presetRate("preset.withdrawal.rate") };
}

/** 本人が次に迎える年齢（その年齢に達する月が計算の基準の月より前なら、次の年齢）。取り崩しを始める年齢の下限 */
export function nextAgeOf(req: EngineRequest): number | null {
  const self = selfOf(req.input.household);
  if (self === undefined) return null;
  const now = ageAt(self, req.input.baseMonth);
  return ageReachedMonth(self, now) >= req.input.baseMonth ? now : now + 1;
}

/**
 * 取り崩しを始める年齢の初めの値: 予定があればその年齢、無ければ65歳か退職の年齢の遅い方（drawdownStartEstimate）。
 * どちらも過ぎた年齢（受給中の世帯など）なら、次に迎える年齢にする
 */
export function drawdownStartDefault(req: EngineRequest): number {
  const d = drawdownOf(req);
  return d.method === "none" ? drawdownStartEstimate(req) : atLeastNext(req, d.startAge);
}

/**
 * 取り崩しの予定が無いときに始める年齢: 65歳か退職の年齢（本人）の遅い方。過ぎた年齢なら次に迎える年齢。
 * プランで毎月の取り崩し額・率だけを入れたとき（始める年齢を入れていないとき）は、プランの最後の退職の年齢で決め直す（plans.ts の applyDiffs）
 */
export function drawdownStartEstimate(req: EngineRequest): number {
  return atLeastNext(req, Math.max(65, retireAgeOf(req) ?? 65));
}

const atLeastNext = (req: EngineRequest, age: number): number => {
  const next = nextAgeOf(req);
  return next !== null && age < next ? next : age;
};

export function setDrawdown(req: EngineRequest, v: DrawdownView): void {
  const self = selfOf(req.input.household);
  if (v.method === "none" || self === undefined) {
    setInvestment(req, { drawdown: undefined });
    return;
  }
  setInvestment(req, { drawdown: { start: { at: ageReachedMonth(self, v.startAge) }, method: v.method, ...(v.method === "fixed" ? { monthly: Math.max(0, Math.round(v.monthly)) } : { rate: v.rate }) } });
}

