// 住まい・ローンのカードのローンの欄（0052）: 住宅ローン（入れ方の区分「借入額から・毎月の返済額から・今の残高から」と逆算、ローンの名義、
// 金利・返済・団信、住宅ローン控除の条件・全期間固定の当初の金利の引き下げ）と、ほかのローン（カードローン・リボ・奨学金・リフォームローンなど。簡易は今の残高と毎月の返済額）。
// - 入れ方の区分は画面の側（WorkingHousehold.loanEntry）。データは同じ物で、区分を変えても値は消えない
// - 逆算した値・目安のボタンの値は推定（値の状態の行。根拠の文に値を入れて、値を変えて書き直した行が古い行として外れないようにする）
// - 逆算は最初の金利の段だけで解く（loanMath.ts）。金利の段階・繰上返済・借り換えは計算エンジンが返済の計算で見る
import type { Debt, DebtHousing, EngineRequest, Household } from "../../../engine/types.ts";
import { addMonths } from "../../levers.ts";
import type { Address } from "../../store/readings.ts";
import { afterWrite, byId, field, getPath, plain, resolveTimepoint, timepointField, yenBox, type ActionDef, type FieldDef, type Finder, type GroupDef } from "../form.ts";
import { mutate, newId, presetBasis, PRESET_HEADS, standardBox, wrapBasis, type LoanEntry, type WorkingHousehold } from "../household.ts";
import { CREDIT_DATA_FROM_YEAR, creditKey, estimatedPrincipal, fromBalance, homeLoansOf, isHomeLoan, moveInFromResidence, newBuildFromPurchase, pairRateBasis, PRINCIPAL_ESTIMATE, principalKey, principalMismatch, purchaseMonth, purchaseOfLoan, SHARE_BY_LOANS, sharesByLoans, startsLater, startTentative, withoutCreditMark, withProvisionalHousing } from "../housingCredit.ts";
import { DEBT_KINDS, memberLabel, memberOptions, RATE_TYPES, REPAYMENT_METHODS } from "../labels.ts";
import { fittedRateText, monthlyPayment, monthsBetween, monthsFromPayment, principalFromPayment, rateText } from "../loanMath.ts";
import { putRow, rowAt, type StateRow } from "../rows.ts";
import { formatYearMonth, formatYen } from "../units.ts";
import { readPayoff, readYearMonth, spanFromNow } from "../when.ts";
import { CHECK_DOCUMENTS } from "../checkDocuments.ts";
import { currentMortgageRateEstimate, mortgageRateEstimate, pctText, RATE_ESTIMATE_HEADS, type MortgageRateType } from "../../../../../hearing/src/housingEstimates.ts";
import { standardTermMonths as termOfMember } from "../../../../../hearing/src/loan.ts";
import { presetNum, presetRate, presetText } from "../../../../../hearing/src/presets.ts";
import { repayingScholarshipRateEstimate } from "../../../../../hearing/src/loanRates.ts";
import { executiveMembers, hasExecutive } from "../officer.ts";
import { alignLoanToPurchase, loanPurchaseGap } from "../housingFollow.ts";
import { isOfficeBasisText } from "../../../../../hearing/src/statistics.ts";

type Obj = Record<string, unknown>;
const debts = (h: Household) => h.debts;

// ---- 当て先と値の状態の行 ----

export const at = (object: string, item: string, path: string[] = []): Address => ({ target: { object }, item, at: path });
export const estRow = (method: string, basis: string): StateRow => ({ state: "estimated", origin: { kind: "auto" }, estimate: { method, basis } });
const withAddress = (f: FieldDef, a: (wh: WorkingHousehold) => Address | null): FieldDef => ({ ...f, address: a });
const inputOf = (req: EngineRequest): Obj => req.input as unknown as Obj;
const pct = (rate: number | string): string => `${(Math.round(Number(rate) * 100000) / 1000).toLocaleString("ja-JP", { maximumFractionDigits: 3 })}%`;
const man = (v: number): string => `${formatYen(Math.round(v / 10000) * 10000, "man")}万円`;

/** 最初の金利の段の ID（無ければ振る。値の状態の行の鍵に使う） */
function rateId(d: Debt): string {
  const s = d.rateSchedule[0];
  if (s === undefined) return "0";
  s.id ??= newId();
  return s.id;
}
const addrPrincipal = (id: string) => at(id, "debt.principal");
const addrStart = (id: string) => at(id, "debt.start");
const addrTerm = (id: string) => at(id, "debt.repayment", ["termMonths"]);
const addrRate = (d: Debt): Address | null => (d.rateSchedule[0]?.id === undefined ? null : at(d.id, "debt.rateSchedule", [d.rateSchedule[0].id, "rate"]));

/** 当て先の行（読むだけ） */
const rowOf = (wh: WorkingHousehold, a: Address | null): StateRow | undefined => (a === null ? undefined : rowAt(wh.request.input as unknown as Obj, a));
/** 逆算・目安で置いた推定（出どころ auto の推定）の行か。basis の頭で見分ける */
const isEstimate = (r: StateRow | undefined, head?: string): boolean => r?.state === "estimated" && r.origin.kind === "auto" && (head === undefined || (r.estimate?.basis ?? "").startsWith(head));

export const SOLVED = "逆算";
/** ほかのローンの返済期間が、返済額の無い間の仮の5年か（今の版と前の版の行） */
const isTentativeTerm = (r: StateRow | undefined): boolean => isEstimate(r, "未入力") || isEstimate(r, TENTATIVE_TERM_HEAD);
/** 仮の5年の行に持っている、今の残高より先に入れた毎月の返済額（無ければ null） */
function pendingPayment(r: StateRow | undefined): number | null {
  if (!isTentativeTerm(r)) return null;
  const m = /毎月の返済額 ([0-9,]+)円/.exec(r?.estimate?.basis ?? "");
  return m === null ? null : Number((m[1] ?? "").replace(/,/g, ""));
}
/** 過去の年月を入れる欄（借入の年月・残高の時点）の入力例 */
const PAST_EXAMPLE = "例: 2018-04";
const UNENTERED_PAYMENT = "未入力（毎月の返済額を入れてください。今は5年で返すとみなしています）";
/**
 * ほかのローンで毎月の返済額がまだ無いときの返済期間（完済の年月）の推定の行（0052 の追記 2026-11-08）。完済の年月の欄は推定（「この値にする」で確定できる）、
 * 毎月の返済額の欄は未入力のまま。前の版の行「未入力（…5年で返すとみなしています）」も同じに読む（isTentativeTerm）
 */
const TENTATIVE_TERM_HEAD = "既定の値（返済期間が分からないので仮に";
const TENTATIVE_TERM = `${TENTATIVE_TERM_HEAD}5年で返すとみなしています。毎月の返済額を入れると、完済の年月を逆算します）`;
/** 今の残高より先に入れた毎月の返済額を持つ、仮の5年の行（残高を入れたときに、この返済額から完済の年月を逆算する） */
const pendingTermRow = (pay: number): StateRow => estRow("standard", `${TENTATIVE_TERM_HEAD}5年で返すとみなしています。入れた毎月の返済額 ${formatYen(pay, "yen")}円から、今の残高を入れると完済の年月を逆算します）`);
export const TENTATIVE = "仮（残高の時点から借りたとみなす。契約書の値があれば入れてください）";
/** 借入額の仮の行（値を根拠の文に入れる: 残高に合わせて直したときに、古い行として外れないように） */
const tentativePrincipal = (v: number): StateRow => estRow("standard", `仮（残高の時点から借りたとみなす。${formatYen(v, "yen")}円。契約書の値があれば入れてください）`);

// ---- 入れ方の区分 ----

// 毎月の返済額からは、通帳の引き落とし額しか分からない人と、返済額の予算から借りられる額を逆算する人のために残す（0052 の追記 2026-11-02）
export const ENTRY_OPTIONS = [
  { value: "principal", label: "借入額から（契約書・購入の予定）" },
  { value: "payment", label: "毎月の返済額から（借入額を逆算）" },
  { value: "balance", label: "今の残高から（返済中のローン）" },
] as const;

/**
 * 入れ方の区分（見せ方と逆算の決まり）。これから借りるローン（借入の年月が計算の基準の月より後）は今の残高が無いので、「今の残高から」の
 * ままでも「借入額から」として読む（入っている区分と値は消さない。借入の年月を今より前に直すと、また「今の残高から」になる。0052 の追記 2026-11-02）
 */
export const entryOf = (wh: WorkingHousehold, id: string): LoanEntry => {
  const e = wh.loanEntry?.[id] ?? "principal";
  return e === "balance" && startsLater(wh, id) ? "principal" : e;
};
/** 入っている入れ方の区分（これから借りるローンの読み替えの前） */
const storedEntryOf = (wh: WorkingHousehold, id: string): LoanEntry => wh.loanEntry?.[id] ?? "principal";
export const withEntry = (wh: WorkingHousehold, id: string, e: LoanEntry | undefined): WorkingHousehold => {
  const next = { ...(wh.loanEntry ?? {}) };
  if (e === undefined || e === "principal") delete next[id];
  else next[id] = e;
  const { loanEntry: _drop, ...rest } = wh;
  void _drop;
  return Object.keys(next).length === 0 ? rest : { ...rest, loanEntry: next };
};

// ---- 返済の今の形（画面の補助） ----

interface LoanNow {
  /** 返し始めの残高（残高を入れていれば残高、無ければ借入額） */
  balance: number;
  /** 残りの回数 */
  months: number;
  rate: number;
  /** 返し始めの月（残高の時点か借入の月） */
  from: string | null;
}

export function loanNow(h: Household, d: Debt): LoanNow {
  const start = resolveTimepoint(h, d.start);
  const given = d.balance?.value ?? (d.balance?.state === "unknown" ? ((d.balance as { substitute?: { value?: number } }).substitute?.value ?? null) : null);
  if (given != null && d.balanceAsOf !== undefined && start !== null) return { balance: given, months: d.repayment.termMonths - monthsBetween(start, d.balanceAsOf), rate: Number(nowRate(h, d, d.balanceAsOf)), from: d.balanceAsOf };
  return { balance: d.principal, months: d.repayment.termMonths, rate: Number(d.rateSchedule[0]?.rate ?? "0"), from: start };
}

/** 全期間固定の当初の引き下げの期間を、その月までに過ぎているか（過ぎていれば今の金利は元の金利の段） */
function cutEnded(h: Household, d: Debt, ym: string | null): boolean {
  const c = rateCutOf(h, d);
  const start = resolveTimepoint(h, d.start);
  return c != null && c.months > 0 && start !== null && ym !== null && ym >= addMonths(start, c.months);
}
/** その月の金利（最初の段。全期間固定の当初の引き下げの期間を過ぎていれば元の金利） */
const nowRate = (h: Household, d: Debt, ym: string | null): string => (cutEnded(h, d, ym) ? (d.rateSchedule[1]?.rate ?? "0") : (d.rateSchedule[0]?.rate ?? "0"));
/**
 * 逆算した今の金利を書く（最初の段。全期間固定の当初の引き下げの期間を過ぎていれば元の金利の段に書き、最初の段は引き下げ幅の分だけ下げてそろえる）。
 * 値の状態の行は今までどおり最初の段に置く
 */
function putNowRate(h: Household, d: Debt, ym: string | null, r: string): void {
  const [s0, s1] = d.rateSchedule;
  if (s0 === undefined) return;
  const c = rateCutOf(h, d);
  if (s1 !== undefined && c != null && cutEnded(h, d, ym)) {
    s1.rate = r;
    // 逆算した金利は小数7桁（loanMath.ts の fittedRateText と同じ桁）
    s0.rate = rateText(Math.max(0, Number(r) - Number(c.cut)), 7);
  } else s0.rate = r;
}

/**
 * その月の返済の後の残高の目安（返し始めの残高・今の金利・残りの回数の元利均等。金利の段階・繰上返済・ボーナス返済は見ない。画面の知らせの「約」の額）。
 * 返し始めより前の月は返し始めの残高、返し終えていれば0
 */
export function balanceAtMonth(h: Household, d: Debt, ym: string): number {
  const n = loanNow(h, d);
  if (n.from === null || ym <= n.from) return n.balance;
  const k = Math.min(n.months, monthsBetween(n.from, ym));
  if (k >= n.months) return 0;
  const i = n.rate / 12;
  if (i === 0) return Math.max(0, n.balance - (n.balance / n.months) * k);
  const pay = (n.balance * i * (1 + i) ** n.months) / ((1 + i) ** n.months - 1);
  return Math.max(0, n.balance * (1 + i) ** k - (pay * ((1 + i) ** k - 1)) / i);
}

const bonusOf = (d: Debt): number => Number(d.repayment.bonusShare ?? "0");
/** 毎月の返済額（返し始めの月の分の目安。ボーナス返済の分を除く） */
export const paymentOf = (h: Household, d: Debt): number => {
  const n = loanNow(h, d);
  return monthlyPayment(n.balance, n.rate, n.months, d.repayment.method, bonusOf(d));
};

/** 仮の印を外した世帯 */
const dropAssumed = (wh: WorkingHousehold, key: string): WorkingHousehold => {
  if (wh.assumed[key] === undefined) return wh;
  const assumed = { ...wh.assumed };
  delete assumed[key];
  return { ...wh, assumed };
};

/** ローン1本の値を直す（複製した要求の中で） */
function editDebt(wh: WorkingHousehold, id: string, fn: (d: Debt, req: EngineRequest) => void): WorkingHousehold {
  return mutate(wh, (h, req) => {
    const d = (h.debts ?? []).find((x) => x.id === id);
    if (d !== undefined) fn(d, req);
  });
}

/**
 * 欄を直した後に、入れ方の区分の決まりで逆算し直す（0052）。before は直す前、after は欄が書いた後の世帯。
 * - 毎月の返済額から: 借入額が逆算の推定なら、金利・期間を直したときに、前の返済額のまま借入額を解き直す
 * - 今の残高から（住宅ローン）: 金利が逆算の推定なら、残高・完済の年・借入の年月を直したときに、前の返済額のまま金利を解き直す
 * - 今の残高から（ほかのローン）: 期間が逆算の推定なら、残高・金利を直したときに、前の返済額のまま完済の年を解き直す
 * - 今の残高から: 借入の年月を直しても完済の年は変えない（期間を直す）。借入額が仮なら残高に合わせる
 */
export function followLoan(before: WorkingHousehold, after: WorkingHousehold, id: string, changed: "balance" | "rate" | "term" | "start" | "method"): WorkingHousehold {
  if (after === before) return after;
  const d0 = (before.request.input.household.debts ?? []).find((x) => x.id === id);
  const d1 = (after.request.input.household.debts ?? []).find((x) => x.id === id);
  if (d0 === undefined || d1 === undefined) return after;
  const mode = entryOf(after, id);
  const mortgage = d1.kind === "mortgage";
  // 前の返済額。逆算の金利が四捨五入でそろえていたころの物（計算エンジンの切り捨てで1円ずれる）なら、FP が入れた額で解き直す（0267）
  const computed = paymentOf(before.request.input.household, d0);
  const entered = mode === "balance" && mortgage ? solvedPayment(rowOf(before, addrRate(d0))) : null;
  const pay0 = entered !== null && Math.abs(entered - computed) <= 1 ? entered : computed;
  if (mode === "payment" && (changed === "rate" || changed === "term" || changed === "method") && isEstimate(rowOf(after, addrPrincipal(id)), SOLVED)) {
    return editDebt(after, id, (d, req) => {
      const p = principalFromPayment(pay0, Number(d.rateSchedule[0]?.rate ?? "0"), d.repayment.termMonths, d.repayment.method, bonusOf(d));
      if (p === null) return;
      d.principal = p;
      putRow(inputOf(req), addrPrincipal(id), estRow("derived", `${SOLVED}（毎月の返済額 ${formatYen(pay0, "yen")}円から。借入額 ${formatYen(p, "yen")}円）`));
    });
  }
  if (mode !== "balance") return after;
  let w = after;
  if (changed === "start") {
    // 完済の年はそのまま（期間を直す）
    const h0 = before.request.input.household;
    const s0 = resolveTimepoint(h0, d0.start);
    const s1 = resolveTimepoint(after.request.input.household, d1.start);
    if (s0 !== null && s1 !== null && s0 !== s1) {
      const payoff = addMonths(s0, d0.repayment.termMonths);
      w = editDebt(w, id, (d) => {
        const t = monthsBetween(s1, payoff);
        if (t >= 1 && t <= 600) d.repayment.termMonths = t;
      });
    }
    return w;
  }
  if (changed === "balance" && isEstimate(rowOf(w, addrPrincipal(id)), "仮")) {
    w = editDebt(w, id, (d, req) => {
      const b = d.balance?.value;
      if (b == null) return;
      d.principal = b;
      putRow(inputOf(req), addrPrincipal(id), tentativePrincipal(b));
    });
  }
  if (mortgage && (changed === "balance" || changed === "term") && isEstimate(rowOf(w, addrRate(d1)), SOLVED)) {
    return editDebt(w, id, (d, req) => {
      const n = loanNow(req.input.household, d);
      const r = fittedRateText(n.balance, pay0, n.months, d.repayment.method, bonusOf(d));
      if (r === null || d.rateSchedule[0] === undefined) return;
      putNowRate(req.input.household, d, n.from, r);
      putRow(inputOf(req), at(id, "debt.rateSchedule", [rateId(d), "rate"]), estRow("derived", `${SOLVED}（残高・毎月の返済額 ${formatYen(pay0, "yen")}円・完済の年から。年${pct(r)}）`));
    });
  }
  // 今の残高より先に入れた返済額があれば、残高・金利を直したときにその返済額から完済の年を解く（解けなければ仮の5年のまま。0052 の追記 2026-11-08）
  const pending = mortgage ? null : pendingPayment(rowOf(w, addrTerm(id)));
  if (pending !== null && (changed === "balance" || changed === "rate" || changed === "method")) return editDebt(w, id, (d, req) => solveMonths(d, req, pending));
  if (!mortgage && (changed === "balance" || changed === "rate" || changed === "method") && isEstimate(rowOf(w, addrTerm(id)), SOLVED)) {
    return editDebt(w, id, (d, req) => solveMonths(d, req, pay0));
  }
  if (!mortgage && changed === "term" && isEstimate(rowOf(before, addrTerm(id)), SOLVED)) {
    // 完済の年を入れた: 前の返済額のまま金利を解く
    return editDebt(w, id, (d, req) => {
      const n = loanNow(req.input.household, d);
      const r = fittedRateText(n.balance, pay0, n.months, d.repayment.method, bonusOf(d));
      const step = d.rateSchedule[0];
      if (r === null || step === undefined) return;
      step.rate = r;
      putRow(inputOf(req), at(id, "debt.rateSchedule", [rateId(d), "rate"]), estRow("derived", `${SOLVED}（残高・毎月の返済額 ${formatYen(pay0, "yen")}円・完済の年から。年${pct(step.rate)}）`));
    });
  }
  return w;
}

/** 逆算の金利の行の根拠の文に書いた、FP が入れた毎月の返済額（逆算の行でなければ null） */
function solvedPayment(r: StateRow | undefined): number | null {
  if (!isEstimate(r, SOLVED)) return null;
  const m = /毎月の返済額 ([0-9,]+)円/.exec(r?.estimate?.basis ?? "");
  return m === null ? null : Number((m[1] ?? "").replace(/,/g, ""));
}

/** 前の返済額のまま、返しきる月数を解いて期間に書く（ほかのローンの「今の残高から」） */
function solveMonths(d: Debt, req: EngineRequest, pay: number): void {
  const n = loanNow(req.input.household, d);
  const m = monthsFromPayment(n.balance, pay, n.rate, d.repayment.method, bonusOf(d));
  if (m === null || n.from === null) return;
  const start = resolveTimepoint(req.input.household, d.start);
  const elapsed = start === null ? 0 : monthsBetween(start, n.from);
  const t = Math.min(600, Math.max(1, m + elapsed));
  d.repayment.termMonths = t;
  putRow(inputOf(req), addrTerm(d.id), estRow("derived", `${SOLVED}（残高・毎月の返済額 ${formatYen(pay, "yen")}円・金利から。${t}か月）`));
}

/** 毎月の返済額の欄（区分「毎月の返済額から」「今の残高から」で入れる。「借入額から」では計算の値を見せるだけ） */
function paymentField(wh: WorkingHousehold, d: Debt, k: string, level: "simple" | "detail"): FieldDef {
  const mode = entryOf(wh, d.id);
  const mortgage = d.kind === "mortgage";
  const find = (w: WorkingHousehold) => (w.request.input.household.debts ?? []).find((x) => x.id === d.id);
  if (mode === "principal")
    return field({
      key: `${k}/payment`,
      item: "debt.repayment",
      label: "毎月の返済額（目安）",
      level,
      kind: "text",
      readOnly: "借入額・金利・返済期間からの目安です（ボーナス返済の分を除く。元金均等は最初の月）。返済額から入れるときは「入れ方」を変えます",
      get: (w) => {
        const x = find(w);
        return { value: x === undefined ? null : `月 約${formatYen(paymentOf(w.request.input.household, x), "yen")}円` };
      },
      set: (w) => w,
    });
  // 今の残高から入れたローンで、入れた返済額では返しきれないとき（住宅ローンは完済の年月までに返せない＝金利がマイナス、ほかのローンは利息にも足りない）の理由。0161
  const refuse = (w: WorkingHousehold, v: unknown): string | null => {
    if (mode !== "balance" || typeof v !== "number") return null;
    const x = find(w);
    if (x === undefined) return null;
    const h = w.request.input.household;
    const n = loanNow(h, x);
    if (mortgage) {
      if (fittedRateText(n.balance, v, n.months, x.repayment.method, bonusOf(x)) !== null || n.from === null) return null;
      return `この返済額（${formatYen(v, "yen")}円）では、今の残高（${formatYen(n.balance, "yen")}円）を完済の年月（${formatYearMonth(addMonths(resolveTimepoint(h, x.start) ?? n.from, x.repayment.termMonths))}）までに返せません（金利がマイナスになります）。返済額か完済の年月を直してください`;
    }
    // 今の残高がまだ0円なら断らずに持ち、残高を入れたときに逆算する（0052 の追記 2026-11-08）
    if (n.balance <= 0 || monthsFromPayment(n.balance, v, n.rate, x.repayment.method, bonusOf(x)) !== null) return null;
    return `この返済額（${formatYen(v, "yen")}円）では、今の残高（${formatYen(n.balance, "yen")}円）の利息にも足りず、返し終わりません。返済額か金利を直してください`;
  };
  return field({
    key: `${k}/payment`,
    item: "debt.repayment",
    label: "毎月の返済額",
    level,
    kind: "yen",
    refuse,
    basis: "monthly",
    // 返済予定表・通帳の円の額をそのまま写す（保険料と同じ円の欄。「9万」と打てば9万円として読む。0131）
    unit: "yen",
    example: "例: 72933",
    sideEffects: "入れた返済額から、借入額・金利・完済の年のどれかを逆算します",
    help:
      mode === "payment"
        ? "通帳の引き落としの額（ボーナス返済の分を除く）。金利・返済期間から借入額を逆算します"
        : mortgage
          ? "返済予定表の毎月の額（ボーナス返済の分を除く）。今の残高・完済の年から金利を逆算します"
          : "毎月の返済額。今の残高と金利から、完済の年を逆算します",
    get: (w) => {
      const x = find(w);
      if (x === undefined) return { value: null };
      const h = w.request.input.household;
      // 今の残高より先に入れた返済額（残高を入れても解けないときは理由を出す）
      const pending = mode === "balance" && !mortgage ? pendingPayment(rowOf(w, addrTerm(x.id))) : null;
      if (pending !== null) {
        const why = refuse(w, pending);
        return { value: pending, ...(why !== null ? { warn: why } : {}) };
      }
      if (mode === "balance" && x.balance?.value == null && x.balance?.state !== "unknown") return { value: null, estimated: null };
      const v = paymentOf(h, x);
      if (mode === "balance" && !mortgage && isTentativeTerm(rowOf(w, addrTerm(x.id)))) return { value: v, estimated: UNENTERED_PAYMENT };
      if (mode === "balance" && mortgage && isEstimate(rowOf(w, addrRate(x))) && !isEstimate(rowOf(w, addrRate(x)), SOLVED))
        return { value: v, estimated: "目安の金利・返済期間から計算した額（毎月の返済額を入れると、金利を逆算します）" };
      // 入れた返済額から金利を逆算した後に、完済の年月・残高を直して、その返済額では返せなくなった（金利を解けず、返済額を前の金利から計算し直している。0161）
      const entered = mode === "balance" && mortgage ? solvedPayment(rowOf(w, addrRate(x))) : null;
      if (entered !== null && entered !== v) {
        const why = refuse(w, entered);
        if (why !== null) return { value: v, warn: `入れた毎月の返済額（${formatYen(entered, "yen")}円）では、完済の年月までに返せません（金利がマイナスになります）。今は金利 年${pct(nowRate(h, x, w.request.input.baseMonth))} のまま、返済額を計算し直しています。返済額か完済の年月を直してください` };
      }
      return { value: v };
    },
    set: (w, v) => {
      if (v === null || refuse(w, v) !== null) return w;
      const pay = Number(v);
      const w0 = mode === "payment" ? dropAssumed(w, principalKey(d.id)) : w;
      return editDebt(w0, d.id, (x, req) => {
        const bonus = bonusOf(x);
        if (mode === "payment") {
          const p = principalFromPayment(pay, Number(x.rateSchedule[0]?.rate ?? "0"), x.repayment.termMonths, x.repayment.method, bonus);
          if (p === null) return;
          x.principal = p;
          putRow(inputOf(req), addrPrincipal(x.id), estRow("derived", `${SOLVED}（毎月の返済額 ${formatYen(pay, "yen")}円から。借入額 ${formatYen(p, "yen")}円）`));
          return;
        }
        if (mortgage) {
          const n = loanNow(req.input.household, x);
          const r = fittedRateText(n.balance, pay, n.months, x.repayment.method, bonus);
          if (r === null || x.rateSchedule[0] === undefined) return;
          putNowRate(req.input.household, x, n.from, r);
          putRow(inputOf(req), at(x.id, "debt.rateSchedule", [rateId(x), "rate"]), estRow("derived", `${SOLVED}（残高・毎月の返済額 ${formatYen(pay, "yen")}円・完済の年から。年${pct(r)}）`));
        } else if (loanNow(req.input.household, x).balance <= 0) putRow(inputOf(req), addrTerm(x.id), pendingTermRow(pay));
        else solveMonths(x, req, pay);
      });
    },
  });
}

/** 今の残高から入れた住宅ローンで、借りた年月がまだ仮のときの、借りた年月の欄の下の1行（控除を0円で計算している） */
export const START_UNENTERED_CREDIT = "未入力: 借りた年月を入れるまで、住宅ローン控除を0円で計算しています（控除が当てはまらなければ、「詳細」の入居の年月（控除）で「該当なし」）";

/** 今の残高から入れた住宅ローンで、完済の年月が推定のままのときの、完済の年月の欄の下の1行（逆算の金利の代わり） */
export const PAYOFF_FOR_RATE = "完済の年月を入れると、毎月の返済額から金利を逆算します";

/**
 * 完済の年月の欄の下の1行（0052 の追記 2026-11-08）。欄に「2031-10」と出ているので、同じ年月を言い直さず、どう決まった年月かを書く:
 * ほかのローンの仮の5年は「返済期間が分からないので仮に5年（…）」、返済額から逆算した年月は「毎月の返済額 1万円と金利から逆算（あと6年7か月で完済）」、
 * ほか（入れた年月・住宅ローンの既定の期間）は「あと5年で完済（令和13年）」
 */
function payoffReading(w: WorkingHousehold, x: Debt, ym: string): string {
  const base = w.request.input.baseMonth;
  const left = spanFromNow(ym, base);
  const row = rowOf(w, addrTerm(x.id));
  if (x.kind !== "mortgage" && isTentativeTerm(row) && left !== null)
    return `返済期間が分からないので仮に${left}（${pendingPayment(row) !== null ? "今の残高を入れると、毎月の返済額から逆算します" : "毎月の返済額を入れると逆算します"}）`;
  if (x.kind !== "mortgage" && isEstimate(row, SOLVED)) {
    const pay = solvedPayment(row);
    return `毎月の返済額${pay !== null ? ` ${formatYen(pay, "yen")}円` : ""}と金利から逆算${left !== null ? `（あと${left}で完済）` : ""}`;
  }
  return readPayoff(ym, base);
}

/** 完済の年月（区分「今の残高から」。借入の年月＋返済期間） */
function payoffField(wh: WorkingHousehold, d: Debt, k: string, level: "simple" | "detail"): FieldDef {
  const find = (w: WorkingHousehold) => (w.request.input.household.debts ?? []).find((x) => x.id === d.id);
  return withAddress(
    field({
      key: `${k}/payoff`,
      item: "debt.repayment",
      label: "完済の年月",
      level,
      kind: "ym",
      sideEffects: "返済期間を直し、返済額を入れていれば金利を逆算し直します",
      help:
        d.kind === "mortgage"
          ? "返済予定表の最後の返済の年月"
          : "わかれば入れてください。わからなければ、毎月の返済額と金利から逆算した年月のままにします（返済額も入れていなければ、仮に5年で返すとみなします）",
      get: (w) => {
        const x = find(w);
        const s = x === undefined ? null : resolveTimepoint(w.request.input.household, x.start);
        if (x === undefined || s === null) return { value: null };
        const ym = addMonths(s, x.repayment.termMonths);
        // 今の残高から入れた住宅ローンは、返済額と完済の年月から逆算した金利を欄の下に添える（金利の欄は詳細。0052 の追記 2026-11-07）
        // 完済の年月が推定（既定の返済期間）のままなら、推定の完済から逆算した金利は当てにならないので出さず、入れ方を書く（段4の確かめ）
        const solvedRate = x.kind === "mortgage" && entryOf(w, x.id) === "balance" && isEstimate(rowOf(w, addrRate(x)), SOLVED);
        const solved = !solvedRate ? null : isEstimate(rowOf(w, addrTerm(x.id))) ? PAYOFF_FOR_RATE : `＝金利 年${(Math.round(Number(nowRate(w.request.input.household, x, w.request.input.baseMonth)) * 10000) / 100).toLocaleString("ja-JP", { maximumFractionDigits: 2 })}%（逆算）`;
        return { value: ym, hint: [payoffReading(w, x, ym), solved].filter((t) => t !== null).join(" ") };
      },
      set: (w, v) => {
        if (typeof v !== "string") return w;
        const next = editDebt(w, d.id, (x, req) => {
          const s = resolveTimepoint(req.input.household, x.start);
          if (s === null) return;
          const t = monthsBetween(s, v);
          if (t >= 1 && t <= 600) x.repayment.termMonths = t;
        });
        return followLoan(w, next, d.id, "term");
      },
    }),
    () => addrTerm(d.id),
  );
}

// ---- ローンの名義（debt.debtors。住まいの「名義と持分」〔家の名義〕とは別） ----

type DebtorPick = "self" | "spouse" | "joint" | "guarantor";
const debtorPick = (wh: WorkingHousehold, d: Debt): string => {
  const h = wh.request.input.household;
  const kind = (id: string | undefined) => h.members.find((m) => m.id === id)?.kind;
  const primary = d.debtors.find((x) => x.role === "primary") ?? d.debtors[0];
  if (d.debtors.some((x) => x.role === "joint")) return "joint";
  if (d.debtors.some((x) => x.role === "guarantor")) return "guarantor";
  return kind(primary?.member) === "spouse" ? "spouse" : kind(primary?.member) === "self" ? "self" : (primary?.member ?? "");
};

function debtorFields(wh: WorkingHousehold, d: Debt, k: string): FieldDef[] {
  const h = wh.request.input.household;
  const self = h.members.find((m) => m.kind === "self");
  const spouse = h.members.find((m) => m.kind === "spouse" && m.outside === undefined);
  const options = [
    { value: "self", label: "ご本人" },
    ...(spouse !== undefined ? [{ value: "spouse", label: "配偶者" }] : []),
    ...(spouse !== undefined && d.pairWith === undefined && d.kind === "mortgage"
      ? [
          { value: "joint", label: "夫婦で連帯債務（1本を2人で）" },
          { value: "guarantor", label: "収入合算（配偶者が連帯保証人）" },
        ]
      : []),
  ];
  const cur = debtorPick(wh, d);
  if (!options.some((o) => o.value === cur) && cur !== "") options.push({ value: cur, label: memberLabel(wh, cur) });
  const fields: FieldDef[] = [
    withAddress(
      field({
        key: `${k}/debtors`,
        item: "debt.debtors",
        label: "ローンの名義",
        // 既定は本人。配偶者のいる世帯の住宅ローンは、標準でも「＋ ペアローン」の入口と並べて出す（誰が借りたか・連帯債務かで控除・団信が変わる）。
        // ほかは詳細（0078）
        level: d.kind === "mortgage" && d.property === undefined && spouse !== undefined ? "simple" : "detail",
        kind: "select",
        structural: true,
        options,
        help:
          d.kind === "mortgage"
            ? "ローンを契約している人です（家の名義〔名義と持分〕とは別です）。夫婦で連帯債務は1本のローンを2人で返し、収入合算は配偶者が連帯保証人になります。夫婦それぞれが1本ずつ借りるペアローンは「＋ ペアローン」で2本目を足します"
            : "ローンを契約している人です",
        get: (w) => ({ value: debtorPick(w, (w.request.input.household.debts ?? []).find((x) => x.id === d.id) ?? d) }),
        set: (w, v) =>
          editDebt(w, d.id, (x) => {
            if (self === undefined) return;
            const pick = v as DebtorPick;
            const before = (x.debtors.find((y) => y.role === "primary") ?? x.debtors[0])?.member;
            if (pick === "self") x.debtors = [{ member: self.id, role: "primary" }];
            else if (pick === "spouse" && spouse !== undefined) x.debtors = [{ member: spouse.id, role: "primary" }];
            else if (pick === "joint" && spouse !== undefined) x.debtors = [{ member: self.id, role: "primary", share: "0.5" }, { member: spouse.id, role: "joint", share: "0.5" }];
            else if (pick === "guarantor" && spouse !== undefined) x.debtors = [{ member: self.id, role: "primary" }, { member: spouse.id, role: "guarantor" }];
            else if (typeof v === "string" && v !== "") x.debtors = [{ member: v, role: "primary" }];
            // 団信の対象が前の主債務者だけなら、新しい主債務者にする
            const after = (x.debtors.find((y) => y.role === "primary") ?? x.debtors[0])?.member;
            if (x.creditLife !== undefined && after !== undefined && x.creditLife.covered.length === 1 && x.creditLife.covered[0] === before) x.creditLife.covered = [after];
          }),
      }),
      () => at(d.id, "debt.debtors"),
    ),
  ];
  if (cur === "joint") {
    fields.push(
      withAddress(
        field({
          key: `${k}/share`,
          item: "debt.debtors",
          label: "ご本人の負担割合（連帯債務）",
          level: "detail",
          kind: "pct",
          min: 0,
          max: 100,
          help: "残りが配偶者の負担。住宅ローン控除は負担割合で分けます",
          get: (w) => ({ value: (w.request.input.household.debts ?? []).find((x) => x.id === d.id)?.debtors.find((x) => x.role === "primary")?.share ?? "0.5" }),
          set: (w, v) =>
            editDebt(w, d.id, (x) => {
              const s = Math.min(1, Math.max(0, Number(v ?? "0.5")));
              for (const y of x.debtors) if (y.role === "primary") y.share = rateText(s);
              for (const y of x.debtors) if (y.role === "joint") y.share = rateText(1 - s);
            }),
        }),
        () => at(d.id, "debt.debtors"),
      ),
    );
  }
  return fields;
}

// ---- 団信 ----

/** 団信の事由（スキーマの並び） */
const CL_EVENTS = ["death", "highDisability", "cancer", "threeMajor", "eightMajor", "incapacity"] as const;
const DISEASE_RIDERS = [
  { value: "", label: "なし" },
  { value: "cancer", label: "がんの特約" },
  { value: "threeMajor", label: "3大疾病の特約" },
  { value: "eightMajor", label: "8大疾病の特約" },
];

/**
 * フラット35 の団信の既定（2026-11-06 の追記）: フラット35 は団信（新機構団信）の加入が任意だが、商品をフラット35にしても団信の対象は変えない。
 * 全期間固定の金利の目安（フラット35 の最も多い借入金利）は新機構団信付きの金利で、多くの人は加入するため。入らないなら手で「入っていない」にする
 */
export const FLAT35_CREDIT_LIFE = "金利の目安（フラット35 の最も多い借入金利）は新機構団信付きの金利なので、加入として計算します。入らないなら「入っていない・未確認」にし、金利を年0.2%下げてください（新機構団信に入らないと借入金利が年0.2%下がります）";

/**
 * 住宅ローンの団信の欄（対象・事由（特約）・保障割合・夫婦連生・就業不能の特約の月数）。住まい・ローンのカードと、万一の画面の「団信」で同じ欄を使う
 * （欄のキーが同じなので、どちらで直しても同じ世帯データが変わる）
 */
export function creditLifeFields(wh: WorkingHousehold, d: Debt, level: "simple" | "detail" = "simple", o: { coveredHelp?: string } = {}): FieldDef[] {
  const find = byId(debts, d.id);
  const k = `housing/debt/${d.id}`;
  const cl = (h: Household, w: WorkingHousehold) => (find(h, w) as Debt | undefined)?.creditLife;
  const events = (h: Household, w: WorkingHousehold): string[] => (cl(h, w)?.events as string[] | undefined) ?? ["death"];
  const setEvent = (w: WorkingHousehold, ev: string, on: boolean) =>
    mutate(w, (h) => {
      const c = cl(h, w);
      if (c === undefined) return;
      const cur = new Set((c.events as string[] | undefined) ?? ["death"]);
      if (on) cur.add(ev);
      else cur.delete(ev);
      c.events = CL_EVENTS.filter((e) => cur.has(e));
    });
  const fields: FieldDef[] = [
    field({
      key: `${k}/creditLife`,
      item: "debt.creditLife",
      label: "団体信用生命保険（団信）の対象",
      level,
      kind: "select",
      options: [{ value: "", label: "入っていない・未確認" }, ...memberOptions(wh, (m) => d.debtors.some((x) => x.member === m.id))],
      help:
        o.coveredHelp ??
        (d.product === "flat35"
          ? `亡くなったとき・高度障害のとき、この人の負担分の残高が消えます。フラット35 は加入が任意ですが、${FLAT35_CREDIT_LIFE}`
          : "亡くなったとき・高度障害のとき、この人の負担分の残高が消えます。民間の住宅ローンの多くは加入が条件です（フラット35 は加入が任意です）"),
      get: (w) => ({ value: (find(w.request.input.household, w) as Debt | undefined)?.creditLife?.covered[0] ?? "", ...(((find(w.request.input.household, w) as Debt | undefined)?.creditLife?.covered.length ?? 0) > 1 ? { derived: "夫婦連生（2人とも対象）" } : {}) }),
      set: (w, v) =>
        mutate(w, (h) => {
          const x = find(h, w) as Debt | undefined;
          if (x === undefined) return;
          if (v === "" || v === null) delete x.creditLife;
          else x.creditLife = { ...(x.creditLife ?? { events: ["death", "highDisability"] }), covered: [String(v)] };
        }),
    }),
  ];
  if (d.creditLife === undefined) return fields;
  const implicitEvents = (w: WorkingHousehold) => cl(w.request.input.household, w)?.events === undefined;
  fields.push(
    field({
      key: `${k}/clHigh`,
      item: "debt.creditLife",
      label: "高度障害も対象",
      level: "detail",
      kind: "bool",
      get: (w) => ({ value: events(w.request.input.household, w).includes("highDisability"), ...(implicitEvents(w) ? { implicit: true } : {}) }),
      set: (w, v) => setEvent(w, "highDisability", v === true),
    }),
    field({
      key: `${k}/clIncapacity`,
      item: "debt.creditLife",
      label: "就業不能の特約",
      level: "detail",
      kind: "bool",
      opens: [`${k}/clMonths`],
      help: "働けない状態が決まった月数続くと残高が消えます（障害・就業不能の想定で使います）",
      get: (w) => ({ value: events(w.request.input.household, w).includes("incapacity"), ...(implicitEvents(w) ? { implicit: true } : {}) }),
      set: (w, v) => setEvent(w, "incapacity", v === true),
    }),
  );
  // 就業不能の特約を入れると出てくる月数は、そのチェックのすぐ下に置く（opens。0236）
  if (events(wh.request.input.household, wh).includes("incapacity"))
    fields.push(plain({ key: `${k}/clMonths`, item: "debt.creditLife", label: "就業不能の特約: 残高が消えるまでの月数", level: "detail", kind: "int", suffix: "か月", min: 0, max: 120, find, path: ["creditLife", "incapacityMonths"], optional: true, fallback: 12 }));
  fields.push(
    field({
      key: `${k}/clDisease`,
      item: "debt.creditLife",
      label: "疾病の特約",
      level: "detail",
      kind: "select",
      options: DISEASE_RIDERS,
      help: "記録として残します（病気の特約は、計算には使いません）",
      get: (w) => ({ value: events(w.request.input.household, w).find((e) => e === "cancer" || e === "threeMajor" || e === "eightMajor") ?? "", ...(implicitEvents(w) ? { implicit: true } : {}) }),
      set: (w, v) =>
        mutate(w, (h) => {
          const c = cl(h, w);
          if (c === undefined) return;
          const cur = new Set(((c.events as string[] | undefined) ?? ["death"]).filter((e) => e !== "cancer" && e !== "threeMajor" && e !== "eightMajor"));
          if (v !== "" && v !== null) cur.add(String(v));
          c.events = CL_EVENTS.filter((e) => cur.has(e));
        }),
    }),
    plain({ key: `${k}/clRatio`, item: "debt.creditLife", label: "保障割合", level: "detail", kind: "pct", min: 0, max: 100, find, path: ["creditLife", "ratio"], optional: true, fallback: "1", help: "連帯債務などで、残高のうち保障される割合" }),
    plain({ key: `${k}/clJoint`, item: "debt.creditLife", label: "夫婦連生", help: "どちらかの万一で、残りの全額がなくなります", level: "detail", kind: "bool", find, path: ["creditLife", "spouseJoint"], optional: true, fallback: false }),
  );
  return fields;
}

/** 万一の画面に出す団信のまとまり（住宅ローンごと。欄は住まい・ローンのカードと同じ） */
export function creditLifeGroups(wh: WorkingHousehold): GroupDef[] {
  const list = (wh.request.input.household.debts ?? []).filter((d) => d.kind === "mortgage");
  return list.map((d, i) => {
    const debtor = d.debtors.find((x) => x.role === "primary") ?? d.debtors[0];
    return { key: `cg/creditLife/${d.id}`, title: `住宅ローン ${i + 1}（${memberLabel(wh, debtor?.member)}）の団信`, level: "simple", fields: creditLifeFields(wh, d), actions: [] };
  });
}

// ---- 借入額 ----

/**
 * 住宅ローンの借入額。購入の予定とつながるローン（借入の年月＝購入の月）は、空欄で「物件の価格−頭金」の推定に戻り、推定の間は価格・頭金に合わせて
 * 入れ直す（housingCredit.ts）。購入の予定と合わないときは知らせる
 */
function principalField(wh: WorkingHousehold, d: Debt, k: string, level: "simple" | "detail"): FieldDef {
  const key = `${k}/principal`;
  const linked = estimatedPrincipal(wh.request.input.household, d) !== null;
  const def = field({
    key,
    item: "debt.principal",
    label: "借入額",
    level,
    kind: "yen",
    basis: "once",
    ...(linked ? { optional: true, blankIsEstimate: true } : {}),
    get: (w) => {
      const h = w.request.input.household;
      const x = (h.debts ?? []).find((y) => y.id === d.id);
      // 購入の家のローンで、借入の年月が購入の時期とずれている（手で直したなど）: 知らせと「購入の時期に合わせる」（0052 の追記 2026-11-07）
      const gap = x === undefined ? null : loanPurchaseGap(h, x);
      const gapText = gap === null ? null : `購入の時期（${formatYearMonth(gap.purchase)}）と借入の年月（${formatYearMonth(gap.start)}）が違います。購入のローンなら借入の年月を合わせます`;
      const warn = [gapText, x === undefined ? null : principalMismatch(h, x)].filter((t) => t !== null).join("。");
      return {
        value: x?.principal ?? null,
        estimated: w.assumed[key] ?? null,
        warn: warn === "" ? null : warn,
        ...(gap !== null ? { warnFix: { label: "購入の時期に合わせる", run: (w2: WorkingHousehold) => withProvisionalHousing(mutate(w2, (hh) => alignLoanToPurchase(hh, d.id))) } } : {}),
      };
    },
    set: (w, v) => {
      let est = false;
      const next = editDebt(w, d.id, (x) => {
        if (v === null) {
          const e = estimatedPrincipal(w.request.input.household, x);
          if (e === null) return;
          x.principal = e;
          est = true;
        } else x.principal = Number(v);
      });
      if (v === null && !est) return w;
      const assumed = { ...next.assumed };
      if (est) assumed[key] = PRINCIPAL_ESTIMATE;
      else delete assumed[key];
      return { ...next, assumed };
    },
  });
  return def;
}

// ---- 住宅ローン控除の条件 ----

const PROPERTY_TYPES = [
  { value: "certified", label: "長期優良住宅・低炭素住宅（認定住宅）" },
  { value: "zeh", label: "ZEH水準省エネ住宅" },
  { value: "energySaving", label: "省エネ基準適合住宅" },
  { value: "other", label: "その他の住宅（一般の住宅）" },
];
const PROPERTY_SHORT: Record<string, string> = { certified: "認定住宅", zeh: "ZEH水準省エネ住宅", energySaving: "省エネ基準適合住宅", other: "一般の住宅" };

const memberLabelOf = (h: Household, id: string): string => {
  const m = h.members.find((x) => x.id === id);
  return m?.kind === "self" ? "ご本人" : m?.kind === "spouse" ? "配偶者" : "家族";
};

const moveInOf = (h: Household, hs: DebtHousing | undefined): string | null => resolveTimepoint(h, (h.events ?? []).find((e) => e.id === hs?.moveIn)?.at);

/** 2028年以後に入居する新築の、省エネ基準適合住宅・一般の住宅は控除の対象にならない（制度データの借入限度額が0） */
function creditWarn(h: Household, hs: DebtHousing | undefined): string | null {
  if (hs === undefined || hs.creditDisabled === true || !hs.newBuild) return null;
  const ym = moveInOf(h, hs);
  if (ym === null || Number(ym.slice(0, 4)) < 2028 || (hs.propertyType !== "energySaving" && hs.propertyType !== "other")) return null;
  return "2028年以後に入居する新築は、省エネ基準適合住宅・一般の住宅だと控除の対象になりません。ZEH水準・認定住宅なら住宅の種類を選んでください";
}

/** このローンを借りる（負担する）人に、控除の持分が無いときの知らせ（ペアローン・連帯債務。2026-11-05 の追記） */
function shareWarn(h: Household, d: Debt, hs: DebtHousing): string | null {
  if (hs.creditDisabled === true || hs.ownership === undefined || hs.ownership.length === 0) return null;
  const owners = new Set(hs.ownership.filter((o) => Number(o.share) > 0).map((o) => o.member));
  const miss = d.debtors.filter((x) => x.role !== "guarantor" && !owners.has(x.member) && (x.role === "primary" || Number(x.share ?? "0") > 0)).map((x) => memberLabelOf(h, x.member));
  return miss.length === 0 ? null : `このローンを借りる${miss.join("・")}に家の持分が無いので、${miss.join("・")}の住宅ローン控除は0円です。住まいの「名義と持分」を直すか、「借入の割合で持分を分ける」を押してください`;
}

/** 住宅ローン控除が効く期間の目安（入居から13年。新築の控除の期間の長い方） */
const CREDIT_YEARS = 13;

/** 入居から13年以内か、これから入居する（購入の予定）ローンか。住宅の種類を標準に出すかの決め（0078） */
export function creditActive(h: Household, hs: DebtHousing | undefined, baseMonth: string): boolean {
  if (hs === undefined || hs.creditDisabled === true) return false;
  const ym = moveInOf(h, hs);
  return ym !== null && monthsBetween(ym, baseMonth) < CREDIT_YEARS * 12;
}

/**
 * 控除の期間が終わったローンの要約（「控除の期間は終わっています（2012年4月入居・2021年まで）」。終わっていなければ null）。
 * 終わったかは住宅の種類の欄と同じ決まり（creditActive。入居から最も長い13年を過ぎた）で見る。文の「○年まで」は入居の年から、2019年9月までの
 * 入居は10年、それより後は13年で数える（10年の世帯は、終わってから3年は今までどおりの要約）。計算エンジンは制度データの期間で控除するので、これは見せ方だけ
 */
export function creditEndedText(h: Household, hs: DebtHousing | undefined, baseMonth: string): string | null {
  if (hs === undefined || hs.creditDisabled === true) return null;
  const ym = moveInOf(h, hs);
  if (ym === null || ym > baseMonth || creditActive(h, hs, baseMonth)) return null;
  const last = Number(ym.slice(0, 4)) + (ym < "2019-10" ? 10 : CREDIT_YEARS) - 1;
  return `控除の期間は終わっています（${formatYearMonth(ym)}入居・${String(last)}年まで）`;
}

/** 住宅ローン控除の条件（要約の1行は標準、住宅の種類は控除が効く間だけ標準、ほかは詳細。0052・0078） */
function creditFields(wh: WorkingHousehold, d: Debt, k: string): FieldDef[] {
  const key = creditKey(d.id);
  const balanceMode = fromBalance(wh, d.id);
  const hsOf = (w: WorkingHousehold) => (w.request.input.household.debts ?? []).find((y) => y.id === d.id)?.housing;
  const mark = (w: WorkingHousehold) => w.assumed[key] ?? null;
  const edit = (w: WorkingHousehold, fn: (hs: DebtHousing, x: Debt, h: Household) => void): WorkingHousehold =>
    withoutCreditMark(
      mutate(w, (h) => {
        const x = (h.debts ?? []).find((y) => y.id === d.id);
        if (x?.housing !== undefined) fn(x.housing, x, h);
      }),
      d.id,
    );
  const addr = (path: string[]) => () => at(d.id, "debt.housing", path);
  // 控除の期間が終わったローンは、要約を詳細へ（「控除の期間は終わっています」。今の結果に効かない）
  const ended = creditEndedText(wh.request.input.household, d.housing, wh.request.input.baseMonth);
  const fields: FieldDef[] = [
    field({
      key: `${k}/creditSummary`,
      item: "debt.housing",
      label: "住宅ローン控除",
      level: ended === null ? "simple" : "detail",
      kind: "text",
      readOnly: "控除の額・期間は入居の年と住宅の種類から、制度で決まります。条件は「詳細」で直せます",
      get: (w) => {
        const h = w.request.input.household;
        const x = (h.debts ?? []).find((y) => y.id === d.id);
        const hs = x?.housing;
        if (x === undefined || hs === undefined) {
          if (balanceMode) return { value: creditNotApplicable(w, d.id) ? "控除は該当なし" : x !== undefined && isHomeLoan(x) ? "借りた年月（入居の年月）を入れるまで控除を計算しません（今の残高から入れたローンは、借りた年が分からないため）" : "今の残高から入れたローンは借りた年が分からないので、入居の年月を入れるまで控除を計算しません" };
          const ym = x === undefined ? null : resolveTimepoint(h, x.start);
          return { value: ym !== null && Number(ym.slice(0, 4)) < CREDIT_DATA_FROM_YEAR ? `${CREDIT_DATA_FROM_YEAR - 1}年以前に借りたローンの控除は計算しません` : "控除は計算しません" };
        }
        if (hs.creditDisabled === true) return { value: "控除を受けない" };
        const over = creditEndedText(h, hs, w.request.input.baseMonth);
        if (over !== null) return { value: over };
        const moveIn = moveInOf(h, hs);
        // 持分は控除の条件の持分（家の名義と持分から写す。housingCredit.ts）。無ければ計算エンジンは主債務者を100%とみなす
        const own = hs.ownership === undefined || hs.ownership.length === 0 ? "持分は主債務者が100%" : `持分 ${hs.ownership.map((o) => `${memberLabelOf(h, o.member)} ${Math.round(Number(o.share) * 1000) / 10}%`).join("・")}`;
        const early = moveIn !== null && Number(moveIn.slice(0, 4)) < CREDIT_DATA_FROM_YEAR ? `（${CREDIT_DATA_FROM_YEAR - 1}年以前の入居の控除は計算しません）` : "";
        const value = ["受ける", moveIn === null ? null : `入居 ${formatYearMonth(moveIn)}`, hs.newBuild ? "新築" : "中古", PROPERTY_SHORT[hs.propertyType] ?? hs.propertyType, own].filter((s) => s !== null).join("・") + early;
        const warn = [creditWarn(h, hs), shareWarn(h, x, hs)].filter((s) => s !== null).join("。");
        return { value, assumed: mark(w), warn: warn === "" ? null : warn };
      },
      set: (w) => w,
    }),
  ];
  const hs = d.housing;
  // 入居の年月（無ければ「受ける」を始める入口）
  fields.push(
    withAddress(
      field({
        key: `${k}/credit/moveIn`,
        item: "debt.housing",
        ...(hs === undefined ? { sideEffects: "入れると住宅ローン控除の条件（控えめの既定）を置きます" } : {}),
        label: "入居の年月（控除）",
        // 控除の条件は詳細（入居から13年を過ぎたローンは効かない。今の残高から入れたローンの未入力の知らせは、要約の1行と確かめの一覧に出る。0078）。
        // 今の残高から入れた住まいの住宅ローンは、標準の「借りた年月（入居の年月）」で入れるので、未入力でも標準に上げない
        level: "detail",
        ...(balanceMode && isHomeLoan(d) ? { missingShownBy: `${k}/start` } : {}),
        kind: "ym",
        help: `住み始めた年月。控除の期間と借入限度額は入居の年で決まります（${CREDIT_DATA_FROM_YEAR}年より前の入居は計算しません）`,
        get: (w) => {
          const h = w.request.input.household;
          const v = moveInOf(h, hsOf(w));
          // 今の残高から入れた住まいの住宅ローンで控除の条件が無ければ、未入力の警告（黙って控除を0円にしない）。当てはまらないなら「該当なし」
          const unentered = v === null && hsOf(w) === undefined && fromBalance(w, d.id) && !creditNotApplicable(w, d.id);
          return { value: v, ...(v !== null ? { hint: readYearMonth(v, w.request.input.baseMonth) } : {}), ...(unentered ? { estimated: CREDIT_UNENTERED } : {}) };
        },
        set: (w, v) => {
          if (typeof v !== "string") return w;
          const cur = hsOf(w);
          if (cur === undefined) {
            // 控除の条件を新しく置く（FP が入れた入居の年月。住宅の種類は控えめの既定）。「該当なし」の印は外す
            const next = mutate(w, (h, req) => {
              const x = (h.debts ?? []).find((y) => y.id === d.id);
              if (x === undefined) return;
              const ev = { id: newId(), kind: "moveIn", at: { at: v } };
              (h.events ??= []).push(ev);
              x.housing = { moveIn: ev.id, propertyType: "other", newBuild: false };
              putRow(inputOf(req), addrCredit(d.id), undefined);
            });
            return next;
          }
          return withoutCreditMark(
            mutate(w, (h) => {
              const e = (h.events ?? []).find((x) => x.id === cur.moveIn);
              if (e !== undefined) e.at = { at: v };
              else (h.events ??= []).push({ id: cur.moveIn, kind: "moveIn", at: { at: v } });
            }),
            d.id,
          );
        },
      }),
      // 控除の条件が無い間は、条件の全体（debt.housing）を指す（「該当なし」の行の置き場所）
      hs === undefined ? addr([]) : addr(["moveIn"]),
    ),
  );
  // 購入の家のローンの入居は、その家の住み始め（購入の時期）から読む（欄は読むだけ。購入の時期を直すと動く。0052 の追記 2026-11-07）
  const home = hs === undefined ? undefined : moveInFromResidence(wh.request.input.household, d);
  if (home !== undefined) {
    const i = fields.findIndex((f) => f.key === `${k}/credit/moveIn`);
    fields[i] = field({
      key: `${k}/credit/moveIn`,
      item: "debt.housing",
      label: "入居の年月（控除）",
      level: "detail",
      kind: "text",
      readOnly: "購入した家の住み始め（購入の時期）を入居とみなします。直すときは住宅の購入の「購入の時期」を直します",
      get: (w) => {
        const h = w.request.input.household;
        const x = (h.debts ?? []).find((y) => y.id === d.id);
        const r = x === undefined ? undefined : moveInFromResidence(h, x);
        const ym = r === undefined ? null : resolveTimepoint(h, r.from);
        return { value: ym === null ? null : `入居 ${formatYearMonth(ym)}（住まいの住み始めから）` };
      },
      set: (w) => w,
    });
  }
  if (hs === undefined) return fields;
  fields.push(
    withAddress(
      field({
        key: `${k}/credit/on`,
        item: "debt.housing",
        label: "住宅ローン控除を受ける",
        level: "detail",
        kind: "bool",
        help: "床面積・所得などの要件を満たさないときは外します",
        get: (w) => ({ value: hsOf(w)?.creditDisabled !== true }),
        set: (w, v) =>
          edit(w, (x) => {
            if (v === true) delete x.creditDisabled;
            else x.creditDisabled = true;
          }),
      }),
      addr(["creditDisabled"]),
    ),
    withAddress(
      field({
        // 仮の条件の印（欄のキー＝印の置き場）はこの欄が持つ。「この値にする」で条件の全部を確定にする
        key,
        item: "debt.housing",
        label: "住宅の種類（控除）",
        // 入居から13年以内のローン・購入の予定のローンだけ標準（控除の額に効く間だけ。0078）
        level: creditActive(wh.request.input.household, hs, wh.request.input.baseMonth) ? "simple" : "detail",
        kind: "select",
        options: PROPERTY_TYPES,
        // 2027年・2028年の境目の話は、入居が2024年からのローンだけ（それより前の入居の世帯には当てはまらない）
        help: (() => {
          const ym = moveInOf(wh.request.input.household, hs);
          return ym === null || Number(ym.slice(0, 4)) >= 2024
            ? "分からなければ、そのままで構いません（控除のある種類のうち、控除が少なめに出る種類で計算します。新築は、入居が2027年までなら省エネ基準適合住宅、2028年からならZEH水準省エネ住宅〔省エネ基準適合住宅だと控除がありません〕。中古はその他の住宅）"
            : "分からなければ、そのままで構いません（控除のある種類のうち、控除が少なめに出る種類で計算します）";
        })(),
        get: (w) => ({ value: hsOf(w)?.propertyType ?? null, assumed: mark(w), warn: creditWarn(w.request.input.household, hsOf(w)) }),
        set: (w, v) => edit(w, (x) => void (x.propertyType = v as DebtHousing["propertyType"])),
      }),
      addr(["propertyType"]),
    ),
    // 購入の種類で新築か中古かを選んだ購入とつながるローンは、ここで聞き直さない（購入の種類から読む。0052 の追記 2026-11-03）
    ...(newBuildFromPurchase(wh.request.input.household, d) ? [] : [withAddress(
      field({
        key: `${k}/credit/newBuild`,
        item: "debt.housing",
        label: "新築か中古か（控除）",
        level: "detail",
        kind: "select",
        segmented: true,
        options: [
          { value: "new", label: "新築・買取再販" },
          { value: "used", label: "中古" },
        ],
        get: (w) => ({ value: hsOf(w)?.newBuild === false ? "used" : "new" }),
        set: (w, v) => edit(w, (x) => void (x.newBuild = v === "new")),
      }),
      addr(["newBuild"]),
    )]),
    withAddress(
      field({
        key: `${k}/credit/cost`,
        item: "debt.housing",
        label: "取得対価（控除）",
        level: "detail",
        kind: "yen",
        basis: "once",
        optional: true,
        help: "家を買った値段です。入れなければ借入額の上限を置きません。年末残高が取得対価より多いときは、取得対価までで控除します",
        get: (w) => ({ value: hsOf(w)?.acquisitionCost ?? null }),
        set: (w, v) =>
          edit(w, (x) => {
            if (v === null) delete x.acquisitionCost;
            else x.acquisitionCost = Number(v);
          }),
      }),
      addr(["acquisitionCost"]),
    ),
    withAddress(
      field({
        key: `${k}/credit/child`,
        item: "debt.housing",
        label: "子育て世帯・若者夫婦世帯の上乗せ（控除）",
        level: "detail",
        kind: "select",
        help: CHILD_REARING_HELP,
        options: [
          { value: "auto", label: "おまかせ（家族から判定）" },
          { value: "yes", label: "対象" },
          { value: "no", label: "対象外" },
        ],
        get: (w) => {
          const c = hsOf(w)?.childRearing;
          return { value: c === undefined ? "auto" : c ? "yes" : "no" };
        },
        set: (w, v) =>
          edit(w, (x) => {
            if (v === "auto") delete x.childRearing;
            else x.childRearing = v === "yes";
          }),
      }),
      addr(["childRearing"]),
    ),
  );
  return fields;
}

/**
 * 住宅ローン控除の子育て世帯・若者夫婦世帯の上乗せの欄の説明（0283）。要件は租税特別措置法41条9項・10項（入居の年の12月31日に、40歳未満で配偶者が
 * いる・40歳未満の配偶者がいる・19歳未満の扶養親族がいる）。上がる区分は制度データの借入限度額（incomeTax.housingLoanCredit.limit.*.childRearing）と同じ
 */
export const CHILD_REARING_HELP =
  "借入限度額が上がる「子育て世帯・若者夫婦世帯」の対象になるかです。入居した年の12月31日に、夫婦のどちらかが40歳未満か、19歳未満の扶養親族（子など）がいれば対象です。おまかせは家族の生年月と所得から判定します。対象だと、2024〜2030年入居の認定住宅・ZEH水準・省エネ基準の住宅（既存住宅は2026年入居から）の限度額が上がります（例: 新築の認定住宅 4,500万円→5,000万円）。ほかの入居の年・住宅では変わりません";

/** 今の残高から入れた住宅ローンで、入居の年月が空のときの未入力の警告の文（値の状態の読み方で「未入力」になる） */
export const CREDIT_UNENTERED = "未入力（入居の年月を入れると住宅ローン控除を計算します。当てはまらなければ「該当なし」）";
const addrCredit = (id: string) => at(id, "debt.housing");
/** 住宅ローン控除が当てはまらない（FP が「該当なし」にした。控除の条件の全体の行） */
export const creditNotApplicable = (wh: WorkingHousehold, id: string): boolean => rowOf(wh, addrCredit(id))?.state === "notApplicable";

/** 控除の条件の「該当なし」を置く・外す（今の残高から入れた住宅ローンで、控除の条件が無いとき） */
export function setCreditNotApplicable(wh: WorkingHousehold, id: string, on: boolean): WorkingHousehold {
  return mutate(wh, (_h, req) => void putRow(inputOf(req), addrCredit(id), on ? { state: "notApplicable", origin: { kind: "manual" } } : undefined));
}

// ---- ローンの欄 ----

/**
 * 金利の欄（最初の段）。全期間固定で当初の金利の引き下げがあるときは、引き下げ前の金利（2つ目の段）を見せて直し、最初の段は
 * 「金利−引き下げ幅」に合わせる（0052 の追記 2026-11-02）
 */
function rateField(wh: WorkingHousehold, d: Debt, k: string, level: "simple" | "detail"): FieldDef {
  const firstRate: Finder = (h, w) => (getPath(byId(debts, d.id)(h, w), ["rateSchedule", "0"]) as Record<string, unknown> | undefined) ?? undefined;
  const cut = rateCutOf(wh.request.input.household, d);
  const withCut = cut != null && cut.months > 0;
  const inner = plain({ key: `${k}/rate`, item: "debt.rateSchedule", label: withCut ? "金利（引き下げ前・年）" : "金利（当初・年）", level, kind: "pct", find: firstRate, path: ["rate"] });
  if (!withCut) return field({ ...inner, ...followNote(wh, d), set: (w, v) => followLoan(w, inner.write?.(w, v) ?? inner.set(w, v), d.id, "rate") });
  const cutOf = (w: WorkingHousehold) => {
    const x = (w.request.input.household.debts ?? []).find((y) => y.id === d.id);
    return x === undefined ? null : rateCutOf(w.request.input.household, x);
  };
  return field({
    ...inner,
    ...followNote(wh, d),
    help: "当初の金利の引き下げの前の金利です。引き下げの期間の間は、この金利から引き下げ幅を引いて計算します",
    get: (w) => {
      const st = inner.get(w);
      const c = cutOf(w);
      return c != null && c.months > 0 ? { ...st, value: c.base } : st;
    },
    set: (w, v) => {
      const c = cutOf(w);
      if (c == null || c.months === 0 || typeof v !== "string") return followLoan(w, inner.write?.(w, v) ?? inner.set(w, v), d.id, "rate");
      const next = editDebt(w, d.id, (x) => {
        const [s0, s1] = x.rateSchedule;
        if (s0 === undefined || s1 === undefined) return;
        s1.rate = v;
        s0.rate = rateText(Math.max(0, Number(v) - Number(c.cut)));
      });
      return followLoan(w, next, d.id, "rate");
    },
  });
}

// ---- 全期間固定の当初の金利の引き下げ（0052 の追記 2026-11-02） ----

/** 当初の金利の引き下げの期間（月。なし・5年・10年） */
const CUT_MONTHS = [0, 60, 120] as const;
const CUT_PERIODS = [
  { value: "0", label: "なし" },
  { value: "60", label: "5年" },
  { value: "120", label: "10年" },
];

/**
 * 全期間固定の住まいの住宅ローンの、当初の金利の引き下げ（金利の段から読む）。段は、借入の月から期間の間は「金利−引き下げ幅」、
 * その後は元の金利（base）の2つ。全期間固定でない・住まいの住宅ローンでないなら undefined、この形に読めない段があれば null
 * （段は消さずに残し、「金利の段階で入れている」として詳細の段で直す）
 */
export function rateCutOf(h: Household, d: Debt): { months: number; cut: string; base: string } | null | undefined {
  const [s0, s1, ...rest] = d.rateSchedule;
  if (!isHomeLoan(d) || s0 === undefined || s0.type !== "fixed") return undefined;
  if (s1 === undefined) return { months: 0, cut: "0", base: s0.rate };
  const start = resolveTimepoint(h, d.start);
  const from = resolveTimepoint(h, s1.from);
  if (rest.length > 0 || s1.type !== "fixed" || start === null || from === null) return null;
  const months = monthsBetween(start, from);
  const cut = Number(s1.rate) - Number(s0.rate);
  if (months === 0 || !(CUT_MONTHS as readonly number[]).includes(months) || cut < -1e-12) return null;
  return { months, cut: rateText(Math.max(0, cut)), base: s1.rate };
}

/**
 * 金利の段階の欄の出し方: hide は出さない（全期間固定で、当初の引き下げの形に読める）、simple は標準でも出す（変動金利で「金利の段階で入れる」）、
 * detail は詳細だけ（今まで）
 */
export function rateStepsView(wh: WorkingHousehold, d: Debt): "hide" | "simple" | "detail" {
  const h = wh.request.input.household;
  if (rateCutOf(h, d) != null) return "hide";
  if (isHomeLoan(d) && isVariableNow(h, d, wh.request.input.baseMonth) && rateOutlookOf(h, d, wh.request.input.baseMonth) === OUTLOOK_CUSTOM.value) return "simple";
  return "detail";
}

/** 当初の金利の引き下げを置き直す（期間か幅。省いた方は今のまま）。中では2つの段に直す */
function setRateCut(w: WorkingHousehold, id: string, months: number | undefined, cut: string | undefined): WorkingHousehold {
  const h0 = w.request.input.household;
  const x0 = (h0.debts ?? []).find((y) => y.id === id);
  const c0 = x0 === undefined ? null : rateCutOf(h0, x0);
  if (c0 == null) return w;
  const m = months ?? c0.months;
  const c = cut ?? c0.cut;
  if (!(CUT_MONTHS as readonly number[]).includes(m) || (m === c0.months && Math.abs(Number(c) - Number(c0.cut)) < 1e-12)) return w;
  return editDebt(w, id, (x, req) => {
    const s0 = x.rateSchedule[0];
    const start = resolveTimepoint(req.input.household, x.start);
    if (s0 === undefined || start === null) return;
    if (m === 0) {
      s0.rate = c0.base;
      x.rateSchedule = [s0];
      return;
    }
    s0.rate = rateText(Math.max(0, Number(c0.base) - Number(c)));
    x.rateSchedule = [s0, { id: x.rateSchedule[1]?.id ?? newId(), from: { at: addMonths(start, m) }, type: "fixed", rate: c0.base }];
  });
}

/**
 * 全期間固定の住宅ローンの、当初の金利の引き下げの欄（詳細。期間と幅）。段の形に読めないときは、「金利の段階で入れている」と見せるだけの1行
 * （段は詳細の「金利の段階」で直す）。値の状態の行を消さないように、欄は field() で包まない（引き下げで最初の段の金利が変わっても、
 * 金利の推定の行は残す。金利の欄には引き下げ前の金利を見せる）
 */
function rateCutFields(wh: WorkingHousehold, d: Debt, k: string): FieldDef[] {
  const c = rateCutOf(wh.request.input.household, d);
  if (c === undefined) return [];
  const addr = () => at(d.id, "debt.rateSchedule");
  if (c === null)
    return [
      // 標準では「詳細」で直すと書き、詳細を開いているときは下の金利の段階で直すと書く（同じ値を見せる2つの欄。標準だけの欄は詳細では出さない）
      withAddress(
        field({ key: `${k}/rateSteps`, item: "debt.rateSchedule", label: "金利の段階", level: "simple", simpleOnly: true, kind: "text", readOnly: "金利の段階で入れています。「詳細」の「金利の段階」で直せます", get: () => ({ value: "金利の段階で入れている（「詳細」で直す）" }), set: (w) => w }),
        addr,
      ),
      withAddress(
        field({ key: `${k}/rateStepsDetail`, item: "debt.rateSchedule", label: "金利の段階", level: "detail", kind: "text", readOnly: "金利の段階で入れています。下の「金利の段階」で直せます", get: () => ({ value: "金利の段階で入れている（下の金利の段階で直す）" }), set: (w) => w }),
        addr,
      ),
    ];
  const cutOf = (w: WorkingHousehold) => {
    const x = (w.request.input.household.debts ?? []).find((y) => y.id === d.id);
    return x === undefined ? null : rateCutOf(w.request.input.household, x);
  };
  const note = "金利の段階に直して計算します（借入の月から期間の間は「金利−引き下げ幅」、その後は入れた金利）";
  const fields: FieldDef[] = [
    {
      key: `${k}/rateCutPeriod`,
      item: "debt.rateSchedule",
      label: "当初の金利の引き下げ（期間）",
      level: "detail",
      kind: "select",
      options: CUT_PERIODS,
      segmented: true,
      structural: true,
      sideEffects: note,
      help: "フラット35S などで、借りてから決まった期間だけ金利が下がるときに選びます",
      address: addr,
      get: (w) => {
        const x = cutOf(w);
        return { value: x == null ? null : String(x.months) };
      },
      set: (w, v) => setRateCut(w, d.id, Number(v), undefined),
    },
  ];
  if (c.months > 0)
    fields.push({
      key: `${k}/rateCut`,
      item: "debt.rateSchedule",
      label: "当初の金利の引き下げ（幅）",
      level: "detail",
      kind: "pct",
      sideEffects: note,
      help: "例: 0.5%。引き下げの期間の間は、金利からこの幅を引いて計算します",
      address: addr,
      get: (w) => {
        const x = cutOf(w);
        return { value: x == null ? null : x.cut };
      },
      set: (w, v) => (typeof v === "string" ? setRateCut(w, d.id, undefined, v) : w),
    });
  return fields;
}

/**
 * 住宅ローンの当初の金利の目安（マスタデータ master.housing.statistics の写しから。hearing/src/housingEstimates.ts）。
 * これから借りるローンは金利の種類ごとの目安（新しく借りるときの金利）、今返しているローン（current）は、変動金利なら住宅ローン利用者の借入金利の中央値、
 * 全期間固定・固定期間選択型なら種類ごとの目安（借りた年ごとの金利の公表の数が無いので、新しく借りるときの目安で代える）
 */
export function rateEstimateOf(type: string | undefined, current = false): { rate: string; basis: string } {
  const t: MortgageRateType = type === "fixed" || type === "fixedPeriod" ? type : "variable";
  const e = current ? currentMortgageRateEstimate(t) : mortgageRateEstimate(t);
  return { rate: e.rate, basis: presetBasis(e.basis) };
}

/** 金利の値の状態の行が、種類ごとの目安の金利（推定）のままか（種類を変えたら目安を入れ直してよい値か） */
const isRateEstimate = (r: StateRow | undefined): boolean =>
  r?.state === "estimated" && r.origin.kind === "auto" && (RATE_ESTIMATE_HEADS.some((head) => (r.estimate?.basis ?? "").includes(`（${head}`)) || isOfficeBasisText(r.estimate?.basis));

/**
 * 変動金利の見込みの欄（rateOutlookField）で置いた段（5年後・10年後）を持つか。見込みの欄は、今の金利の段が最初の段で変動金利のときだけ出るので、
 * 最初の段の種類を変えると欄が隠れる。隠れた見込みの段が計算に残らないように、種類を変動金利から変えたときに外す
 */
function hasOutlookSteps(h: Household, d: Debt, baseMonth: string): boolean {
  if (outlookBase(h, d, baseMonth).index !== 0 || !isVariableNow(h, d, baseMonth)) return false;
  const o = rateOutlookOf(h, d, baseMonth);
  return rateOutlooks().some((x) => x.adds.length > 0 && x.value === o);
}

/**
 * 金利の種類の欄（最初の段）。住宅ローンは金利の欄の前に置き、種類を変えたときに金利が種類の目安（推定）のままなら、新しい種類の目安に入れ直す
 * （変動・固定期間選択型・全期間固定で当初の金利の水準が違うため）。変動金利から変えるときは、変動金利の見込みの段も外す
 */
function rateTypeField(wh: WorkingHousehold, d: Debt, k: string, level: "simple" | "detail"): FieldDef {
  const firstRate: Finder = (h, w) => (getPath(byId(debts, d.id)(h, w), ["rateSchedule", "0"]) as Record<string, unknown> | undefined) ?? undefined;
  const inner = plain({ key: `${k}/rateType`, item: "debt.rateSchedule", label: "金利の種類", level, kind: "select", options: RATE_TYPES, find: firstRate, path: ["type"] });
  if (d.kind !== "mortgage") return inner;
  const cut = rateCutOf(wh.request.input.household, d);
  const notes = [
    ...(isRateEstimate(rowOf(wh, addrRate(d))) ? [currentHomeLoan(wh, d) ? "金利が推定のままなら、今返している住宅ローンの推定の金利（選んだ種類の分）に入れ直します" : "金利が推定のままなら、選んだ種類の推定の金利に入れ直します"] : []),
    ...(hasOutlookSteps(wh.request.input.household, d, wh.request.input.baseMonth) ? ["変動金利以外にすると、変動金利の見込みの段階（5年後・10年後）を外します"] : []),
    ...(cut != null && cut.months > 0 ? ["全期間固定以外にすると、当初の金利の引き下げを外します（金利は引き下げ前の金利にします）"] : []),
  ];
  return field({
    ...inner,
    ...(notes.length > 0 ? { sideEffects: notes.join("。") } : {}),
    help: "変動・固定期間選択型・全期間固定で、金利の目安が変わります（金利を入れていれば変えません）",
    // 全期間固定なのに、後に変動金利・固定期間選択型の段が残っている（自動では外さない。押したときだけ外す）
    get: (w) => {
      const st = inner.get(w);
      const x = (w.request.input.household.debts ?? []).find((y) => y.id === d.id);
      const left = x === undefined ? null : laterFloatingSteps(w.request.input.household, x);
      return left === null ? st : { ...st, warn: `全期間固定なのに、後の金利の段階（${left}）が残っています。全期間固定なら外してください`, warnFix: { label: "後の金利の段階を外す", run: (w2) => followLoan(w2, dropFloatingSteps(w2, d.id), d.id, "rate") } };
    },
    set: (w, v) => {
      const h0 = w.request.input.household;
      const d0 = (h0.debts ?? []).find((x) => x.id === d.id);
      const dropOutlook = v !== "variable" && d0 !== undefined && hasOutlookSteps(h0, d0, w.request.input.baseMonth);
      // 全期間固定の当初の引き下げ（隠れる段）は、ほかの種類に残さない。金利は引き下げ前の金利にする
      const cut0 = d0 === undefined ? null : rateCutOf(h0, d0);
      const dropCut = v !== "fixed" && cut0 != null && cut0.months > 0;
      const typed = inner.write?.(w, v) ?? inner.set(w, v);
      if (typed === w) return typed;
      // 見込みの段（変動金利の5年後・10年後）は全期間固定・固定期間選択型に残さない（見込みの欄は隠れるのに、隠れた段で金利が変わってしまう）
      const next =
        dropOutlook || dropCut
          ? editDebt(typed, d.id, (x) => {
              x.rateSchedule = x.rateSchedule.slice(0, 1);
              const s0 = x.rateSchedule[0];
              if (dropCut && s0 !== undefined && cut0 != null) s0.rate = cut0.base;
            })
          : typed;
      if (!isRateEstimate(rowOf(w, addrRate(d)))) return next;
      const e = rateEstimateOf(typeof v === "string" ? v : undefined, d0 !== undefined && currentHomeLoan(w, d0));
      const w2 = editDebt(next, d.id, (x, req) => {
        const step = x.rateSchedule[0];
        if (step === undefined) return;
        step.rate = e.rate;
        putRow(inputOf(req), at(x.id, "debt.rateSchedule", [rateId(x), "rate"]), estRow("standard", e.basis));
      });
      return followLoan(next, w2, d.id, "rate");
    },
  });
}

/** 最初の段が全期間固定なのに後に残る、変動金利・固定期間選択型の段の文（「2031年 1%〔変動金利〕」。無ければ null） */
export function laterFloatingSteps(h: Household, d: Debt): string | null {
  if (d.rateSchedule[0]?.type !== "fixed") return null;
  const later = d.rateSchedule.slice(1).filter((x) => x.type !== "fixed");
  if (later.length === 0) return null;
  return later.map((x) => `${(resolveTimepoint(h, x.from) ?? "").slice(0, 4)}年 ${pct(x.rate)}〔${RATE_TYPES.find((o) => o.value === x.type)?.label ?? x.type}〕`).join("・");
}

/** 全期間固定の後に残る変動金利・固定期間選択型の段を外す（全期間固定の段〔当初の引き下げの後の段など〕は残す） */
function dropFloatingSteps(wh: WorkingHousehold, id: string): WorkingHousehold {
  return editDebt(wh, id, (x) => {
    if (x.rateSchedule[0]?.type !== "fixed") return;
    x.rateSchedule = x.rateSchedule.filter((s0, i) => i === 0 || s0.type === "fixed");
  });
}

/**
 * 商品の欄（住宅ローン）。フラット35（全期間固定）を選んだら、ほかの欄をそろえる（2026-11-05 の追記）: 金利の種類を全期間固定にし（金利が種類の
 * 目安のままなら全期間固定の目安に入れ直す。FP が入れた金利は変えない。金利の種類の欄と同じ決まり）、5年ルール・125%ルールを外す（変動金利だけの決まり）
 */
function productField(wh: WorkingHousehold, d: Debt, k: string): FieldDef {
  const inner = plain({ key: `${k}/product`, item: "debt.product", label: "商品", level: "detail", kind: "select", options: [{ value: "bank", label: "銀行などの住宅ローン" }, { value: "flat35", label: "フラット35（全期間固定）" }], find: byId(debts, d.id), path: ["product"], optional: true, fallback: "bank" });
  const typeField = rateTypeField(wh, d, k, "detail");
  return field({
    ...inner,
    sideEffects: "フラット35にすると、金利の種類を全期間固定にし（金利が推定のままなら全期間固定の推定の金利に入れ直します）、5年ルール・125%ルールを外します。団信はそのままです（金利の目安は新機構団信付きの金利）",
    set: (w, v) => {
      const next = inner.set(w, v);
      if (v !== "flat35" || next === w) return next;
      const cur = (next.request.input.household.debts ?? []).find((x) => x.id === d.id);
      const typed = cur?.rateSchedule[0]?.type === "fixed" ? next : typeField.set(next, "fixed");
      return editDebt(typed, d.id, (x) => {
        if (x.repayment.variableRules !== undefined) delete x.repayment.variableRules;
      });
    },
  });
}

/** 全期間固定か（金利の段がすべて全期間固定。5年ルール・125%ルールは変動金利の段だけに効くので、全期間固定では計算に使わない） */
export const isAllFixed = (d: Debt): boolean => d.rateSchedule.length > 0 && d.rateSchedule.every((s) => s.type === "fixed");

/**
 * 5年ルール・125%ルールの欄（詳細）。全期間固定（フラット35を含む）では出さない。全期間固定なのにどちらかが入っていれば、計算に使っていないことを
 * 知らせる1行を出し、外すボタンを添える（2026-11-06 の追記）
 */
function variableRuleFields(wh: WorkingHousehold, d: Debt, k: string, level: "simple" | "detail"): FieldDef[] {
  const find = byId(debts, d.id);
  if (!isAllFixed(d))
    return [
      plain({ key: `${k}/fiveYear`, item: "debt.repayment", label: "5年ルール", help: "返済額を5年ごとに見直します（その間に金利が変わっても返済額は同じ）", level, kind: "bool", find, path: ["repayment", "variableRules", "fiveYear"], optional: true, fallback: false }),
      plain({ key: `${k}/cap125`, item: "debt.repayment", label: "125%ルール", help: "5年ごとの見直しで、新しい返済額を前の1.25倍までにします", level, kind: "bool", find, path: ["repayment", "variableRules", "cap125"], optional: true, fallback: false }),
    ];
  const r = d.repayment.variableRules;
  if (r?.fiveYear !== true && r?.cap125 !== true) return [];
  // 入っている決まりだけを、何の決まりかの短い説明つきで書く（2026-11-06 の追記の4。利用者の了承した言葉）
  const on = [r.fiveYear === true ? "「5年ルール（返済額は5年ごとにだけ見直す）」" : null, r.cap125 === true ? "「125%ルール（見直しで返済額は前の1.25倍まで）」" : null]
    .filter((x): x is string => x !== null)
    .join("");
  return [
    withAddress(
      field({
        key: `${k}/variableRules`,
        item: "debt.repayment",
        label: "5年ルール・125%ルール",
        level,
        kind: "text",
        readOnly: "変動金利だけの決まりです。全期間固定では出しません",
        get: () => ({
          value: "変動金利のときの決まりが残っています（計算には使っていません）",
          warn: `変動金利で入れていたときの${on}が残っています。全期間固定は返済額が最後まで変わらないので、計算には使っていません。いらなければ「外す」を押してください（金利の種類を変動金利に戻すと、また使います）。`,
          warnFix: { label: "外す", run: (w: WorkingHousehold) => editDebt(w, d.id, (x) => void delete x.repayment.variableRules) },
        }),
        set: (w) => w,
      }),
      () => at(d.id, "debt.repayment"),
    ),
  ];
}

/** 逆算し直す欄の説明（逆算の推定があるローンだけ。往復の確かめで別に扱う） */
function followNote(wh: WorkingHousehold, d: Debt): { sideEffects?: string } {
  const solved = [rowOf(wh, addrPrincipal(d.id)), rowOf(wh, addrRate(d)), rowOf(wh, addrTerm(d.id))].some((r) => isEstimate(r, SOLVED) || isEstimate(r, "仮"));
  return solved || entryOf(wh, d.id) === "balance" ? { sideEffects: "入れ方の決まりで、逆算した値（借入額・金利・完済の年）を解き直します" } : {};
}

function termField(wh: WorkingHousehold, d: Debt, k: string, level: "simple" | "detail"): FieldDef {
  const find = byId(debts, d.id);
  return withAddress(
    field({
      key: `${k}/term`,
      item: "debt.repayment",
      ...followNote(wh, d),
      label: "返済期間",
      level,
      kind: "int",
      suffix: "年",
      min: 1,
      max: 50,
      get: (w) => {
        const t = (find(w.request.input.household, w) as Debt | undefined)?.repayment.termMonths;
        return t === undefined ? { value: null } : { value: Math.round(t / 12), derived: t % 12 !== 0 ? `${t}か月（年に直すとずれる）` : null };
      },
      set: (w, v) => {
        const next = mutate(w, (h) => {
          const x = find(h, w) as Debt | undefined;
          if (x !== undefined && v !== null) x.repayment.termMonths = Number(v) * 12;
        });
        return followLoan(w, next, d.id, "term");
      },
    }),
    () => addrTerm(d.id),
  );
}

function startField(wh: WorkingHousehold, d: Debt, k: string, level: "simple" | "detail"): FieldDef {
  const find = byId(debts, d.id);
  const self = wh.request.input.household.members.find((m) => m.kind === "self");
  const ageOf = self !== undefined ? { ageOf: (h: Household) => h.members.find((m) => m.id === self.id) } : {};
  // 今の残高から入れた住まいの住宅ローンは「借りた年月（入居の年月）」（控除の入居・持ち家の住み始めにも使う）。過去の年月を入れる欄は入力例も過去の年月
  const balanceHome = isHomeLoan(d) && fromBalance(wh, d.id);
  const past = !startsLater(wh, d.id);
  const inner = timepointField({ key: `${k}/start`, item: "debt.start", label: balanceHome ? "借りた年月（入居の年月）" : "借入の年月", level, find, path: ["start"], mode: "ym", ...ageOf, ...(past ? { example: PAST_EXAMPLE } : {}) });
  // 全期間固定の当初の引き下げは借入の月から数えるので、借入の年月を直したら、引き下げの終わり（2つ目の段）も同じだけ動かす
  const keepCut = (w0: WorkingHousehold, w1: WorkingHousehold): WorkingHousehold => {
    const x0 = (w0.request.input.household.debts ?? []).find((y) => y.id === d.id);
    const c0 = x0 === undefined ? null : rateCutOf(w0.request.input.household, x0);
    if (w1 === w0 || c0 == null || c0.months === 0) return w1;
    return editDebt(w1, d.id, (x, req) => {
      const s = resolveTimepoint(req.input.household, x.start);
      const s1 = x.rateSchedule[1];
      if (s !== null && s1 !== undefined) s1.from = { at: addMonths(s, c0.months) };
    });
  };
  // 今の残高から入れた住まいの住宅ローン: 借りた年月を入れたら、持ち家の住み始め（入れていなければ）も同じ年月にする。控除の入居も借りた年月で置く
  // （housingCredit.ts の withProvisionalHousing。0052 の追記 2026-11-07）
  const fillHome = (w0: WorkingHousehold, w1: WorkingHousehold): WorkingHousehold => {
    if (w1 === w0 || !balanceHome) return w1;
    const x0 = (w0.request.input.household.debts ?? []).find((y) => y.id === d.id);
    if (x0 === undefined || !startTentative(x0)) return w1;
    return mutate(w1, (h, req) => {
      const x = (h.debts ?? []).find((y) => y.id === d.id);
      const s = x === undefined ? null : resolveTimepoint(h, x.start);
      const base = req.input.baseMonth;
      const home = (h.residences ?? []).find((r) => r.kind === "own" && r.purchase === undefined && resolveTimepoint(h, r.from) === base && (r.to === null || (resolveTimepoint(h, r.to) ?? base) >= base));
      if (s !== null && s < base && home !== undefined) home.from = { at: s };
    });
  };
  const startOf = (w: WorkingHousehold): string | null => {
    const x = (w.request.input.household.debts ?? []).find((y) => y.id === d.id);
    return x === undefined ? null : resolveTimepoint(w.request.input.household, x.start);
  };
  // 画面の時点の欄は time.setWhen で書く（set を通らない）ので、afterWrite で両方を包む。通らないと、今の残高から入れたローンで借りた年月を入れたとき
  // 返済期間がそのままで完済の年月が前にずれ、入れた毎月の返済額も変わっていた（段4の確かめ）。完済の年月はそのまま（期間を直す。followLoan）
  return withAddress(
    afterWrite(
      field({
        ...inner,
        // 住まいの住宅ローンは、借入の年月を直すと控除の仮の条件（入居の年月）も置き直す（今の残高から入れたローンは持ち家の住み始めも。0136 の 10）
        ...(() => {
          const notes = [followNote(wh, d).sideEffects, isHomeLoan(d) ? (balanceHome ? "持ち家の住み始め（入れていなければ）と住宅ローン控除の入居も同じ年月にします" : "住宅ローン控除の仮の条件も、借入の年月に合わせて置き直します") : undefined].filter((t): t is string => t !== undefined);
          return notes.length > 0 ? { sideEffects: notes.join("。") } : {};
        })(),
        ...(balanceHome ? { help: "返済予定表・契約書の借りた年月。入れると、持ち家の住み始め（入れていなければ）と住宅ローン控除の入居も同じ年月にします。完済の年月と毎月の返済額は変えません" } : {}),
        // 借りた年月が仮の間は控除を0円で計算している（入力項目の札の「未入力（0円の所あり）」の元）。どの欄か分かるように、この欄の下に書く（段4の確かめ）
        ...(balanceHome
          ? {
              get: (w: WorkingHousehold) => {
                const st = inner.get(w);
                const x = (w.request.input.household.debts ?? []).find((y) => y.id === d.id);
                const open = x !== undefined && x.housing === undefined && startTentative(x) && !creditNotApplicable(w, d.id);
                return open ? { ...st, warn: START_UNENTERED_CREDIT } : st;
              },
            }
          : {}),
      }),
      // 同じ月のまま形だけ変えた（年月→年齢など）ときは何もついてこさせない
      (w, next) => (startOf(w) === startOf(next) ? next : withProvisionalHousing(fillHome(w, followLoan(w, keepCut(w, next), d.id, "start")))),
    ),
    () => addrStart(d.id),
  );
}

/** 今の残高を写す書類（ローンの種類で変える。カードローン・リボには年末残高証明書が無い） */
function balanceSource(d: Debt): string {
  if (d.subtype === "cardLoan") return "利用明細・カード会社のサイトの今の残高";
  if (d.kind === "scholarship") return "返還のお知らせ・返還の情報を見るサイトの返還残額";
  if (d.subtype === "policyLoan") return "保険会社の契約内容のお知らせの貸付の残高";
  if (d.subtype === "personal" || d.subtype === "companyLoan") return "借用書・返済の記録から数えた今の残高";
  return "返済予定表の、今に近い月の「返済後残高」（年末残高証明書なら「年末残高」の額。括弧の中は当初の借入額です）";
}

function balanceField(wh: WorkingHousehold, d: Debt, k: string, level: "simple" | "detail"): FieldDef {
  const find = byId(debts, d.id);
  const mode = entryOf(wh, d.id);
  const inner = yenBox({
    key: `${k}/balance`,
    item: "debt.balance",
    label: "今の残高",
    level,
    basis: "once",
    find,
    path: ["balance"],
    optional: mode !== "balance",
    help: mode === "balance" ? `${balanceSource(d)}。時点は「残高の時点」（入れなければ今月）` : "返済予定表の、今に近い月の「返済後残高」。入れなければ借入額と金利から計算します",
  });
  // 残高の時点が空なら計算の基準の月にする（計算は残高の時点があるときだけ残高を使う。入れ方が「今の残高から」でないローン〔収益不動産のローンなど〕も同じ）。
  // 残高を空にしたら、残高の時点も外す（残高の無い時点は計算に効かない。0161）
  const withAsOf = (w: WorkingHousehold, v: Parameters<FieldDef["set"]>[1]): WorkingHousehold => {
    const written = inner.write?.(w, v) ?? inner.set(w, v);
    if (written === w) return w;
    const x0 = (written.request.input.household.debts ?? []).find((y) => y.id === d.id);
    if (x0 === undefined || (v !== null ? x0.balanceAsOf !== undefined : x0.balanceAsOf === undefined || x0.balance !== undefined)) return written;
    return mutate(written, (h, req) => {
      const x = (h.debts ?? []).find((y) => y.id === d.id);
      if (x === undefined) return;
      if (v !== null) x.balanceAsOf = req.input.baseMonth;
      else delete x.balanceAsOf;
    });
  };
  if (mode !== "balance") return field({ ...inner, set: withAsOf });
  return field({
    ...inner,
    sideEffects: "残高の時点を入れなければ計算の基準の月にし、入れ方の決まりで金利・完済の年を逆算し直します",
    set: (w, v) => followLoan(w, withAsOf(w, v), d.id, "balance"),
  });
}

const methodField = (wh: WorkingHousehold, d: Debt, k: string): FieldDef => {
  const inner = plain({ key: `${k}/method`, item: "debt.repayment", label: "返済方法", level: "detail", kind: "select", options: REPAYMENT_METHODS, segmented: true, find: byId(debts, d.id), path: ["repayment", "method"] });
  return field({ ...inner, ...followNote(wh, d), set: (w, v) => followLoan(w, inner.write?.(w, v) ?? inner.set(w, v), d.id, "method") });
};

function entryField(wh: WorkingHousehold, d: Debt, k: string, level: "simple" | "detail"): FieldDef {
  // これから借りるローンには「今の残高から」を出さない（今の残高が無い。0052 の追記 2026-11-02）
  const later = startsLater(wh, d.id);
  return field({
    key: `${k}/entry`,
    item: null,
    label: "入れ方",
    level,
    kind: "select",
    options: ENTRY_OPTIONS.filter((o) => (d.kind === "mortgage" || o.value !== "payment") && !(later && o.value === "balance")),
    help: later ? "手元の書類に合わせて選びます。入れ方を変えても、入っている値は消えません。借入の年月が今より後のローンは、借入額か毎月の返済額から入れます" : "手元の書類に合わせて選びます。入れ方を変えても、入っている値は消えません",
    get: (w) => {
      const lw = laterLoanWarn(w, d.id);
      return { value: entryOf(w, d.id), warn: lw?.text ?? null, warnFix: lw?.fix ?? null };
    },
    set: (w, v) => switchEntry(w, d.id, v as LoanEntry),
  });
}

/**
 * これから借りるローンの知らせ（前に「今の残高から」で入れていた・今の残高が残っている世帯）。値は消さない。
 * 今の残高が入っていると、計算は残高の時点から返済を始めるので、外すボタンを添える（押したときだけ外す）
 */
function laterLoanWarn(wh: WorkingHousehold, id: string): { text: string; fix: { label: string; run: (w: WorkingHousehold) => WorkingHousehold } | null } | null {
  if (!startsLater(wh, id)) return null;
  const d = (wh.request.input.household.debts ?? []).find((x) => x.id === id);
  if (d === undefined) return null;
  const hasBalance = d.balance !== undefined;
  const wasBalance = storedEntryOf(wh, id) === "balance";
  if (!hasBalance && !wasBalance) return null;
  const parts = [
    ...(wasBalance ? ["借入の年月が今より後なので、「今の残高から」で入れていたローンを「借入額から」として読んでいます（借入の年月を今より前に直すと戻ります）"] : []),
    ...(hasBalance ? [`今の残高（${d.balance?.value == null ? "値なし" : `${formatYen(d.balance.value, "yen")}円`}${d.balanceAsOf !== undefined ? `・${formatYearMonth(d.balanceAsOf)}の時点` : ""}）が残っていて、計算は残高の時点から返済を始めます。これから借りるローンなら外してください`] : []),
  ];
  return {
    text: parts.join("。"),
    fix: hasBalance
      ? {
          label: "今の残高を外す",
          run: (w) =>
            editDebt(w, id, (x) => {
              delete x.balance;
              delete x.balanceAsOf;
            }),
        }
      : null,
  };
}

/**
 * 入れ方を変える（0052 の4）。データは同じ物: 「今の残高から」にしたら、残高が無ければ借入額と金利から計算した今の残高を推定で置く
 * （時点は計算の基準の月）。ほかの区分に戻しても値は消さない
 */
export function switchEntry(wh: WorkingHousehold, id: string, e: LoanEntry): WorkingHousehold {
  let w = withEntry(wh, id, e);
  // 「借入額から」「毎月の返済額から」にしたら、画面が置いた推定の今の残高（出どころ auto）と残高の時点を外す（残すと計算は残高の時点から
  // 返し始め、借りた年からの返済が無かったことになる。FP が入れた残高は消さない。0161）
  if (e !== "balance" && storedEntryOf(wh, id) === "balance") {
    const d0 = (wh.request.input.household.debts ?? []).find((x) => x.id === id);
    const b = d0?.balance as { state?: string; origin?: { kind?: string } } | undefined;
    if (b?.state === "estimated" && b.origin?.kind === "auto")
      w = editDebt(w, id, (d) => {
        delete d.balance;
        delete d.balanceAsOf;
      });
  }
  if (e === "balance") {
    w = mutate(w, (h, req) => {
      const d = (h.debts ?? []).find((x) => x.id === id);
      if (d === undefined || d.balance !== undefined) return;
      const base = req.input.baseMonth;
      const start = resolveTimepoint(h, d.start);
      if (start === null || start >= base) return;
      const k = monthsBetween(start, base);
      const r = Number(d.rateSchedule[0]?.rate ?? "0") / 12;
      const n = d.repayment.termMonths;
      if (k >= n) return;
      const p = d.principal;
      const b = d.repayment.method === "equalPrincipal" ? p * (1 - k / n) : r === 0 ? p * (1 - k / n) : (p * (Math.pow(1 + r, n) - Math.pow(1 + r, k))) / (Math.pow(1 + r, n) - 1);
      d.balance = { value: Math.max(0, Math.round(b)), state: "estimated", origin: { kind: "auto" }, estimate: { method: "derived", basis: "借入額・金利・返済期間から計算した今の残高（年末残高証明書・返済予定表の額に直してください）" } } as never;
      d.balanceAsOf = base;
    });
  }
  return w;
}

// ---- 変動金利の見込み（標準の1欄。0078） ----

/** 金利の見込みの型: 今の金利からの上乗せ（5年後・10年後。presets.ts の目安）。「今の金利のまま」は今より後の段を持たない。
 * 結果のタブの動かす項目「金利の見込み（変動金利）」（plans/items.ts）も同じ型を選べる */
export function rateOutlooks(): readonly { value: string; label: string; adds: readonly number[] }[] {
  const up = (key: "up1" | "up2") => {
    const a5 = presetRate(`preset.loan.outlook.${key}.after5`);
    const a10 = presetRate(`preset.loan.outlook.${key}.after10`);
    return { value: key, label: `10年で${pctText(a10)}上がる（5年後に＋${pctText(a5)}・10年後に＋${pctText(a10)}）`, adds: [Number(a5), Number(a10)] };
  };
  return [{ value: "flat", label: "今の金利のまま", adds: [] }, up("up1"), up("up2")];
}
/** 金利の段階で入れる（選ぶと、標準のままでも金利の段階の欄と「＋ 金利の段階」を出す。型どおりでない段がすでにあれば、この選択になる） */
const OUTLOOK_CUSTOM = { value: "custom", label: "金利の段階で入れる" };
/** 見込みの段の間隔（月） */
export const OUTLOOK_STEP_MONTHS = 60;

/** 見込みの起点（今か、これから借りるなら借入の月）と、その時点の金利の段の番号 */
export function outlookBase(h: Household, d: Debt, baseMonth: string): { ref: string; index: number } {
  const start = resolveTimepoint(h, d.start);
  const ref = start !== null && start > baseMonth ? start : baseMonth;
  let index = 0;
  d.rateSchedule.forEach((s, i) => {
    const ym = resolveTimepoint(h, s.from);
    if (ym !== null && ym <= ref) index = i;
  });
  return { ref, index };
}

/** 変動金利のローンか（今か借入の月の金利の段が変動金利） */
export function isVariableNow(h: Household, d: Debt, baseMonth: string): boolean {
  return d.rateSchedule[outlookBase(h, d, baseMonth).index]?.type === "variable";
}

/** 今の金利の段より後の段から、見込みの型を読む（間隔5年・上乗せが型どおりなら、その型。段が無ければ「今の金利のまま」） */
export function rateOutlookOf(h: Household, d: Debt, baseMonth: string): string {
  const { ref, index } = outlookBase(h, d, baseMonth);
  const cur = Number(d.rateSchedule[index]?.rate ?? "0");
  const later = d.rateSchedule.slice(index + 1).map((s) => ({ ym: resolveTimepoint(h, s.from), rate: Number(s.rate), type: s.type }));
  if (later.length === 0) return "flat";
  const hit = rateOutlooks().find(
    (o) =>
      o.adds.length === later.length &&
      later.every((x, j) => x.ym !== null && x.ym > ref && x.type === "variable" && Math.abs(x.rate - (cur + (o.adds[j] as number))) < 1e-9 && (j === 0 || monthsBetween(later[j - 1]?.ym as string, x.ym) === OUTLOOK_STEP_MONTHS)),
  );
  return hit?.value ?? OUTLOOK_CUSTOM.value;
}

/**
 * 変動金利の見込みを当てる（見込みの欄で型を選んだときと、結果のタブの動かす項目「金利の見込み（変動金利）」で同じ関数）: 今の金利の段
 * （これから借りるなら借入の月の段）より後の段を、今（借入の月）から5年ごとの変動金利の段（今の金利＋上乗せ。adds の順に5年後・10年後…）に
 * 置き換える。adds が空なら「今の金利のまま」（後の段を外す）。ローンが無ければ変えない
 */
export function setRateOutlook(w: WorkingHousehold, debtId: string, adds: readonly number[]): WorkingHousehold {
  return mutate(w, (h, req) => {
    const x = (h.debts ?? []).find((y) => y.id === debtId);
    if (x === undefined) return;
    const { ref, index } = outlookBase(h, x, req.input.baseMonth);
    const cur = Number(x.rateSchedule[index]?.rate ?? "0");
    x.rateSchedule = [
      ...x.rateSchedule.slice(0, index + 1),
      ...adds.map((add, j) => ({ id: newId(), from: { at: addMonths(ref, OUTLOOK_STEP_MONTHS * (j + 1)) }, type: "variable" as const, rate: rateText(cur + add) })),
    ];
  });
}

/**
 * 今の金利の段より後の段を、今（借入の月）からの上乗せの並びとして読む（5年後・10年後…の段が、今からちょうど5年ごとの変動金利の段のときだけ）。
 * 後の段が無ければ []（今の金利のまま）。見込みの欄の型（rateOutlookOf）に当たれば、その型の上乗せ。どちらでもなければ null（金利の段階で入れた見込み）
 */
export function rateOutlookAdds(h: Household, d: Debt, baseMonth: string): number[] | null {
  const o = rateOutlooks().find((x) => x.value === rateOutlookOf(h, d, baseMonth));
  if (o !== undefined) return [...o.adds];
  const { ref, index } = outlookBase(h, d, baseMonth);
  const cur = Number(d.rateSchedule[index]?.rate ?? "0");
  const later = d.rateSchedule.slice(index + 1);
  const out: number[] = [];
  for (const [j, s] of later.entries()) {
    if (s.type !== "variable" || resolveTimepoint(h, s.from) !== addMonths(ref, OUTLOOK_STEP_MONTHS * (j + 1))) return null;
    // 上乗せは 0.01% の単位に丸める（10進の文字の差。浮動小数の端を出さない）
    out.push(Math.round((Number(s.rate) - cur) * 10000) / 10000);
  }
  return out;
}

/**
 * 変動金利の見込みの欄: 今の金利の段より後の段を、選んだ型の段（今から5年ごと）に置き換える。「金利の段階で入れる」は、今の段を残したまま、
 * 最後の段の5年後に同じ金利の段を1つ足す（計算は変わらない。型どおりの段と見分けられ、その場で段の欄が開く）
 */
function rateOutlookField(d: Debt, k: string): FieldDef {
  return withAddress(
    field({
      key: `${k}/rateOutlook`,
      item: "debt.rateSchedule",
      label: "金利の見込み（変動金利）",
      level: "simple",
      kind: "select",
      structural: true,
      options: [...rateOutlooks().map((o) => ({ value: o.value, label: o.label })), OUTLOOK_CUSTOM],
      help: "変動金利は、今の金利のままだと楽観の見込みになります。上がる見込みを選ぶと、今（これから借りるなら借入の月）から5年ごとに金利の段階を置きます。「金利の段階で入れる」を選ぶと、金利が変わる年月と金利を段階ごとに入れられます",
      get: (w) => {
        const x = (w.request.input.household.debts ?? []).find((y) => y.id === d.id);
        return { value: x === undefined ? null : rateOutlookOf(w.request.input.household, x, w.request.input.baseMonth) };
      },
      set: (w, v) => {
        if (v === OUTLOOK_CUSTOM.value)
          return mutate(w, (h, req) => {
            const x = (h.debts ?? []).find((y) => y.id === d.id);
            if (x === undefined) return;
            const { ref, index } = outlookBase(h, x, req.input.baseMonth);
            const last = x.rateSchedule.at(-1);
            if (last === undefined) return;
            const lastAt = x.rateSchedule.length - 1 > index ? resolveTimepoint(h, last.from) : null;
            x.rateSchedule.push({ id: newId(), from: { at: addMonths(lastAt ?? ref, OUTLOOK_STEP_MONTHS) }, type: "variable", rate: last.rate });
          });
        const o = rateOutlooks().find((x) => x.value === v);
        if (o === undefined) return w;
        return setRateOutlook(w, d.id, o.adds);
      },
    }),
    () => at(d.id, "debt.rateSchedule"),
  );
}

/** ローン1本の欄（入れ方の区分ごとに簡易に出す欄を変える） */
/** 今借りている住宅ローン（収益不動産のローンでなく、借入の年月が計算の基準の月まで。これから家を買うときのローンは含めない） */
export function currentHomeLoan(wh: WorkingHousehold, d: Debt): boolean {
  if (!isHomeLoan(d)) return false;
  const start = resolveTimepoint(wh.request.input.household, d.start);
  return start === null || start <= wh.request.input.baseMonth;
}

/** 今返している自動車ローン（車のカードの「今返している自動車ローン」。借入の年月が計算の基準の月まで。これから買う車のローン〔車の買い方〕は含めない） */
export function currentCarLoan(wh: WorkingHousehold, d: Debt): boolean {
  if (d.kind !== "car" || d.property !== undefined || d.inheritedFrom !== undefined) return false;
  const start = resolveTimepoint(wh.request.input.household, d.start);
  return start === null || start <= wh.request.input.baseMonth;
}

export function loanFields(wh: WorkingHousehold, d: Debt, k: string): FieldDef[] {
  const mode = entryOf(wh, d.id);
  const mortgage = d.kind === "mortgage";
  const find = byId(debts, d.id);
  const S = "simple" as const;
  const D = "detail" as const;
  const fields: FieldDef[] = [];
  // 今借りている住宅ローンと今返している自動車ローンの借入額・金利・返済期間・残高は、返済予定表で確かめる値（「書類で確かめる」を出す。
  // これから借りるローンには出さない。0041 の追記 2026-10-31・2026-11-01）。金利の種類（選ぶ欄）には出さない
  const doc = currentHomeLoan(wh, d) || currentCarLoan(wh, d) ? { docCheck: CHECK_DOCUMENTS.loan } : {};
  const principal = (level: "simple" | "detail"): FieldDef => ({ ...principalField(wh, d, k, level), ...doc });
  // 金利の種類は金利の欄のすぐ前（住宅ローンは種類で金利の目安が変わるので、金利の欄が標準なら種類も標準）
  const rate = (level: "simple" | "detail"): FieldDef[] => [rateTypeField(wh, d, k, mortgage ? level : D), { ...rateField(wh, d, k, level), ...doc }];
  const term = (level: "simple" | "detail"): FieldDef => ({ ...termField(wh, d, k, level), ...doc });
  const balance = (level: "simple" | "detail"): FieldDef => ({ ...balanceField(wh, d, k, level), ...doc });
  // これから借りるローン（借入の年月が今より後）には、今の残高・残高の時点の欄を出さない（0052 の追記 2026-11-02）
  const later = startsLater(wh, d.id);
  const balanceD = later ? [] : [balance(D)];
  if (d.property === undefined) fields.push(entryField(wh, d, k, mortgage ? S : D));
  if (mode === "principal") fields.push(principal(S), startField(wh, d, k, S), ...rate(S), term(S), paymentField(wh, d, k, S), ...balanceD);
  else if (mode === "payment") fields.push(paymentField(wh, d, k, S), ...rate(S), startField(wh, d, k, S), term(S), principal(D), ...balanceD);
  // 今の残高から入れる住まいの住宅ローンは、借りた年月（入居の年月）を標準に1欄（入れないと住宅ローン控除を計算しない。標準の欄の見直しの決め 2026-11-06）
  else fields.push(balance(S), paymentField(wh, d, k, S), payoffField(wh, d, k, mortgage ? S : D), ...rate(D), startField(wh, d, k, mortgage && isHomeLoan(d) ? S : D), principal(D));
  // 変動金利の住宅ローンは、金利の見込みを標準に1欄（今の金利のままは楽観。0078）
  if (mortgage && isVariableNow(wh.request.input.household, d, wh.request.input.baseMonth)) fields.push(rateOutlookField(d, k));
  // 全期間固定の住宅ローンは、金利の段階の代わりに当初の金利の引き下げ（詳細。0052 の追記 2026-11-02）
  fields.push(...rateCutFields(wh, d, k));
  if (!later) fields.push(plain({ key: `${k}/balanceAsOf`, item: "debt.balanceAsOf", label: "残高の時点", level: D, kind: "ym", find, path: ["balanceAsOf"], optional: true, help: "返済予定表なら、写した行の返済日の年月。年末残高証明書なら前の年の12月", example: `例: ${String(Number(wh.request.input.baseMonth.slice(0, 4)) - 1)}-12` }));
  fields.push(
    methodField(wh, d, k),
    plain({ key: `${k}/bonus`, item: "debt.repayment", label: "ボーナス返済の割合", level: D, kind: "pct", min: 0, max: 100, find, path: ["repayment", "bonusShare"], optional: true, fallback: "0" }),
  );
  if (mortgage) {
    fields.push(
      withAddress(productField(wh, d, k), () => at(d.id, "debt.product")),
      ...variableRuleFields(wh, d, k, D),
      // 団信は住まい・ローンのカードでは詳細（既定の「あり」で多くは当たり、今の結果には効かない。万一の画面では標準のまま。0078）
      ...creditLifeFields(wh, d, D),
    );
    if (isHomeLoan(d)) fields.push(...creditFields(wh, d, k));
  }
  if (d.property === undefined) fields.push(...debtorFields(wh, d, k));
  if (d.pairWith !== undefined) fields.push(field({ key: `${k}/pair`, item: "debt.pairWith", label: "ペアローン", level: S, kind: "text", readOnly: "もう1本のローンは、そのローンの欄で入れます", get: () => ({ value: "もう1本のローンと組（ペアローン）" }), set: (w) => w }));
  return fields;
}

// ---- ほかのローンの種類 ----

/** ほかのローンの金利の目安（presets.ts。事務所の推定の値があればその値。読むたびに引く） */
const subtypeRate = (id: string, what: string) => ({
  get rate(): string {
    return presetRate(id);
  },
  get rateBasis(): string {
    return presetText(id, (v) => `${what}の金利の目安 年${pctText(v)}`);
  },
});

export const LOAN_SUBTYPES = [
  { value: "cardLoan", label: "カードローン・リボ", kind: "other", ...subtypeRate("preset.loan.rate.cardLoan", "カードローン・リボ") },
  // 奨学金は今返している分の目安（マスタデータ master.loanRates。過去に貸与を終えた人の利率。これから借りる子ども・教育の入力項目の貸与の奨学金とは別）
  // 第一種（無利子）は利率0%（0104）。第二種（有利子）は今返している分の目安（読むたびに引く。事務所の推定の値を当てるため）
  {
    value: "scholarship",
    label: "奨学金の返済（第二種・有利子）",
    kind: "scholarship",
    get rate(): string {
      return repayingScholarshipRateEstimate().rate;
    },
    get rateBasis(): string {
      return wrapBasis(repayingScholarshipRateEstimate().basis, (b) => `今返している奨学金の利率の目安 ${b}。無利子の第一種なら種類で選んでください`);
    },
  },
  { value: "scholarshipFree", label: "奨学金の返済（第一種・無利子）", kind: "scholarship", rate: "0", rateBasis: "第一種奨学金（無利子）は利率0%" },
  { value: "renovation", label: "リフォームローン", kind: "other", ...subtypeRate("preset.loan.rate.renovation", "リフォームローン") },
  { value: "policyLoan", label: "契約者貸付（保険）", kind: "other", ...subtypeRate("preset.loan.rate.policyLoan", "契約者貸付") },
  { value: "personal", label: "親・知人からの借入", kind: "other", rate: "0", rateBasis: "親・知人からの借入は利息なし" },
  { value: "other", label: "その他のローン", kind: "other", ...subtypeRate("preset.loan.rate.other", "その他のローン") },
  // 役員を務める会社からの借入金（0105。役員として働く人がいる世帯だけ選べる。返済はほかのローンと同じくキャッシュフローに入る）
  { value: "companyLoan", label: "会社からの借入金", kind: "other", rate: "0", rateBasis: "会社からの借入の利率は契約で決めた率を入れてください（入れなければ利息なしで計算します）" },
] as const;
type SubtypeDef = (typeof LOAN_SUBTYPES)[number];
const subtypeDef = (v: string | undefined): SubtypeDef | undefined => LOAN_SUBTYPES.find((s) => s.value === v);

/** 「＋ そのほかのローン」で選ぶ種類（並びはボタンの選択肢と種類の欄の順。会社からの借入金は役員のいる世帯だけ） */
export const MISC_SUBTYPES = ["policyLoan", "personal", "companyLoan", "other"] as const satisfies readonly SubtypeDef["value"][];
/**
 * 種類の組（ほかのローンの「＋」のボタンごと。0052 の追記 2026-11-08）。種類の欄は、ローンの今の種類の組の中だけを選択肢にする
 * （奨学金の返済は第二種・第一種、そのほかのローンは MISC_SUBTYPES）。カードローン・リボとリフォームローンは1つなので種類の欄を出さない
 */
const SUBTYPE_GROUPS: readonly (readonly SubtypeDef["value"][])[] = [["cardLoan"], ["scholarship", "scholarshipFree"], ["renovation"], MISC_SUBTYPES];
/** ローンの今の種類（種類の細目の無い前の世帯は、計算の種類から: 奨学金なら第二種、ほかはその他のローン） */
const subtypeOf = (d: Debt): string => d.subtype ?? (d.kind === "scholarship" ? "scholarship" : "other");
/** 種類の欄の選択肢（今の種類の組。組に無い種類でも、今の種類は必ず入れる） */
function subtypeOptions(h: Household, d: Debt): SubtypeDef[] {
  const cur = subtypeOf(d);
  const group = SUBTYPE_GROUPS.find((g) => g.includes(cur as SubtypeDef["value"])) ?? [cur];
  return group.flatMap((v) => {
    const s = subtypeDef(v);
    return s !== undefined && (v !== "companyLoan" || cur === "companyLoan" || hasExecutive(h)) ? [s] : [];
  });
}

/** ローンの名前（名前 → 種類の細目 → 計算の種類） */
export function loanTitle(d: Debt): string {
  if (typeof d.label === "string" && d.label !== "") return d.label;
  const sub = subtypeDef(d.subtype);
  if (sub !== undefined) return sub.label;
  return DEBT_KINDS.find((o) => o.value === d.kind)?.label ?? "ローン";
}

/** ほかのローンの種類・名前の欄（表示と推定の元だけ。0052） */
export function otherLoanHeadFields(wh: WorkingHousehold, d: Debt, k: string): FieldDef[] {
  if (d.kind === "car" || d.kind === "mortgage") return [];
  const find = byId(debts, d.id);
  const subtypes = subtypeOptions(wh.request.input.household, d);
  return [
    ...(subtypes.length <= 1 ? [] : [withAddress(
      field({
        key: `${k}/subtype`,
        item: "debt.subtype",
        label: "種類",
        level: "simple",
        kind: "select",
        structural: true,
        options: subtypes.map((s) => ({ value: s.value, label: s.label })),
        help: "種類で金利の目安が決まります（金利を入れていれば変えません）",
        get: (w) => {
          const x = find(w.request.input.household, w) as Debt | undefined;
          return { value: x === undefined ? null : subtypeOf(x) };
        },
        set: (w, v) =>
          editDebt(w, d.id, (x, req) => {
            const sub = subtypeDef(String(v));
            if (sub === undefined) return;
            x.subtype = sub.value;
            x.kind = sub.kind;
            // 金利が種類の目安のまま（推定）なら、新しい種類の目安に入れ直す
            const a = addrRate(x);
            const step = x.rateSchedule[0];
            // （根拠の頭は今の「既定の値」と、前の版の「目安のボタンの値」「標準の値」の両方を読む）
            if (a !== null && step !== undefined && [...PRESET_HEADS, "標準の値"].some((head) => isEstimate(rowAt(inputOf(req), a), head))) {
              step.rate = sub.rate;
              putRow(inputOf(req), a, estRow("standard", wrapBasis(sub.rateBasis, (b) => `既定の値（${b}。わかれば直してください）`)));
            }
          }),
      }),
      () => at(d.id, "debt.subtype"),
    )]),
    withAddress(plain({ key: `${k}/label`, item: "debt.label", label: "名前", level: "detail", kind: "text", find, path: ["label"], optional: true }), () => at(d.id, "debt.label")),
  ];
}

/** 新しいほかのローン（種類の細目）。簡易は「今の残高から」: 残高・毎月の返済額は未入力、金利は種類の目安（推定） */
export function newOtherLoan(wh: WorkingHousehold, subtype: SubtypeDef["value"]): WorkingHousehold {
  const sub = subtypeDef(subtype) as SubtypeDef;
  const id = newId();
  const rid = newId();
  const base = wh.request.input.baseMonth;
  const next = mutate(wh, (h, req) => {
    // 会社からの借入金は、役員として働く人が借りる（いなければ本人）
    const self = (sub.value === "companyLoan" ? executiveMembers(h)[0] : undefined) ?? h.members.find((m) => m.kind === "self");
    if (self === undefined) return;
    const d: Debt = {
      id,
      kind: sub.kind,
      subtype: sub.value,
      debtors: [{ member: self.id, role: "primary" }],
      principal: 0,
      start: { at: base },
      balance: { value: 0, state: "estimated", origin: { kind: "auto" }, estimate: { method: "standard", basis: "未入力（今の残高を入れてください）" } } as never,
      balanceAsOf: base,
      rateSchedule: [{ id: rid, from: { at: base }, type: "fixed", rate: sub.rate }],
      repayment: { method: "equalPayment", termMonths: 60 },
    };
    (h.debts ??= []).push(d);
    const input = inputOf(req);
    putRow(input, addrPrincipal(id), tentativePrincipal(0));
    putRow(input, addrStart(id), estRow("standard", TENTATIVE));
    putRow(input, at(id, "debt.rateSchedule", [rid, "rate"]), estRow("standard", wrapBasis(sub.rateBasis, (b) => `既定の値（${b}。わかれば直してください）`)));
    putRow(input, addrTerm(id), estRow("standard", TENTATIVE_TERM));
  });
  return withEntry(next, id, "balance");
}

/** 返済期間の標準の値: 35年。完済が80歳を超えるなら80歳まで（ローンの名義の人の生年月から。ヒアリングシートと同じ hearing/src/loan.ts。年数と年齢は presets.ts の目安） */
export function standardTermMonths(h: Household, memberId: string, start: string): number {
  const m = h.members.find((x) => x.id === memberId);
  if (m === undefined) return presetNum("preset.loan.mortgage.termYears") * 12;
  return termOfMember(m, start);
}

/**
 * 新しい住宅ローン（目安のボタンの値は推定。0041）: 購入の予定とつながるなら「借入額から」（借入額は物件の価格−頭金の推定）、
 * 今住んでいる家のローンは「今の残高から」（今の残高 3,000万円の目安。借りた年と借入額は仮）。金利は変動金利の目安（マスタデータ。借りるのが計算の基準の月までなら、
 * 今返している住宅ローンの目安）、期間は35年（80歳まで）の標準の値
 */
export function newMortgage(wh: WorkingHousehold, pairOf?: string, forResidence?: string): WorkingHousehold {
  const id = newId();
  const rid = newId();
  const base = wh.request.input.baseMonth;
  let estimated = false;
  let linked = false;
  const next = mutate(wh, (hh, req) => {
    const self = hh.members.find((m) => m.kind === "self");
    const spouse = hh.members.find((m) => m.kind === "spouse" && m.outside === undefined);
    if (self === undefined) return;
    const partner = pairOf === undefined ? undefined : (hh.debts ?? []).find((x) => x.id === pairOf);
    const debtor = partner !== undefined ? ((partner.debtors[0]?.member === self.id ? spouse?.id : self.id) ?? self.id) : self.id;
    const own = (hh.residences ?? []).find((r) => r.kind === "own");
    // 購入の予定とつなぐ（forResidence: その購入の予定。住宅の購入の「どう買うか」で住宅ローンを使うを選んだとき。0175。無ければ最後に足した購入の予定）
    const purchases = (hh.residences ?? []).filter((r) => r.kind === "own" && r.purchase !== undefined);
    const bought = forResidence !== undefined ? purchases.find((r) => r.id === forResidence) : purchases.at(-1);
    const partnerStart = partner === undefined ? null : resolveTimepoint(hh, partner.start);
    const start = partnerStart ?? (bought !== undefined ? purchaseMonth(hh, bought) : null) ?? (own?.purchase !== undefined ? resolveTimepoint(hh, own.purchase.at) : null) ?? base;
    linked = partner !== undefined ? entryOf(wh, partner.id) !== "balance" : bought !== undefined;
    const term = standardTermMonths(hh, debtor, start);
    // 借りたのが計算の基準の月まで（今返している住宅ローン）なら、新しく借りるときの金利でなく、利用者の借入金利の中央値（currentHomeLoan と同じ見分け方）
    const rateEstimate = rateEstimateOf("variable", start <= base);
    const d: Debt = {
      id,
      kind: "mortgage",
      debtors: [{ member: debtor, role: "primary" }],
      principal: presetNum("preset.loan.mortgage.balance"),
      start: { at: start },
      rateSchedule: [{ id: rid, from: { at: start }, type: partner?.rateSchedule[0]?.type ?? "variable", rate: partner?.rateSchedule[0]?.rate ?? rateEstimate.rate }],
      repayment: { method: "equalPayment", termMonths: partner?.repayment.termMonths ?? term, variableRules: { fiveYear: true, cap125: true } },
      creditLife: { covered: [debtor], events: ["death", "highDisability"] },
      ...(partner !== undefined ? { pairWith: partner.id } : {}),
    };
    (hh.debts ??= []).push(d);
    const input = inputOf(req);
    if (partner !== undefined) {
      partner.pairWith ??= id;
      // ペアローン: 借入額を2本に分ける（推定。半分ずつ）
      const half = Math.round(partner.principal / 2 / 10000) * 10000;
      d.principal = half;
      putRow(input, addrPrincipal(id), estRow("standard", `ペアローンの2本目（1本目の借入額の半分。${man(half)}。直してください）`));
      if (wh.assumed[principalKey(partner.id)] === undefined) {
        partner.principal -= half;
        putRow(input, addrPrincipal(partner.id), estRow("standard", `ペアローンで2本に分けた額（${man(partner.principal)}。直してください）`));
      }
      if (partner.balance !== undefined) {
        d.balance = structuredClone(partner.balance);
        d.balanceAsOf = partner.balanceAsOf ?? base;
      }
      if (!linked) {
        putRow(input, addrStart(id), estRow("standard", TENTATIVE));
      }
    } else if (!linked) {
      d.balance = standardBox(presetNum("preset.loan.mortgage.balance"), presetBasis(presetText("preset.loan.mortgage.balance", (v) => `今の残高 ${man(Number(v))}`))) as never;
      d.balanceAsOf = base;
      putRow(input, addrPrincipal(id), tentativePrincipal(d.principal));
      putRow(input, addrStart(id), estRow("standard", TENTATIVE));
    }
    if (partner === undefined) putRow(input, at(id, "debt.rateSchedule", [rid, "rate"]), estRow("standard", rateEstimate.basis));
    else {
      // ペアローンの2本目: 1本目の金利の段（見込みの段も）と値の状態を写す（1本目が推定なら2本目も推定。1本目を直すと入れ直す。0052 の追記 2026-11-07）
      d.rateSchedule = partner.rateSchedule.map((x, j) => ({ ...structuredClone(x), id: j === 0 ? rid : newId() }));
      const pr = partner.rateSchedule[0]?.id === undefined ? undefined : rowAt(input, at(partner.id, "debt.rateSchedule", [partner.rateSchedule[0].id, "rate"]));
      if (pr?.state === "estimated") putRow(input, at(id, "debt.rateSchedule", [rid, "rate"]), estRow("derived", pairRateBasis(partner.rateSchedule[0]?.rate ?? "0")));
      if (rowAt(input, at(partner.id, "debt.rateSchedule"))?.state === "estimated") putRow(input, at(id, "debt.rateSchedule"), structuredClone(rowAt(input, at(partner.id, "debt.rateSchedule")) as StateRow));
    }
    // これから変動金利で借りる住宅ローンは、金利の見込みを「10年で1%上がる」にする（推定の印。今返しているローンは今の金利のまま。利用者の判断 2026-11-06）
    if (partner === undefined && start > base && d.rateSchedule[0]?.type === "variable") {
      const cur = Number(d.rateSchedule[0].rate);
      const adds = [presetRate("preset.loan.outlook.up1.after5"), presetRate("preset.loan.outlook.up1.after10")];
      d.rateSchedule.push(...adds.map((add, j) => ({ id: newId(), from: { at: addMonths(start, OUTLOOK_STEP_MONTHS * (j + 1)) }, type: "variable" as const, rate: rateText(cur + Number(add)) })));
      putRow(input, at(id, "debt.rateSchedule"), estRow("standard", OUTLOOK_DEFAULT_BASIS()));
    }
    putRow(input, addrTerm(id), estRow("standard", `既定の値（返済期間${Math.round(d.repayment.termMonths / 12)}年。完済が${presetNum("preset.loan.mortgage.payoffAge")}歳を超えないように）`));
    // 購入の予定とつながるなら、借入額は物件の価格−頭金（推定）
    const e = linked && partner === undefined ? estimatedPrincipal(hh, d) : null;
    if (e !== null) {
      d.principal = e;
      estimated = true;
    }
  });
  let w = estimated ? { ...next, assumed: { ...next.assumed, [principalKey(id)]: PRINCIPAL_ESTIMATE } } : next;
  if (!linked) w = withEntry(w, id, "balance");
  if (pairOf !== undefined) w = splitOwnershipByPair(w, id);
  return w;
}


/** 金利の見込みの既定の根拠（これから変動金利で借りるローン） */
const OUTLOOK_DEFAULT_BASIS = () => `既定の値（これから変動金利で借りるので、10年で${pctText(presetRate("preset.loan.outlook.up1.after10"))}上がる見込み。今の金利のままは楽観の見込みです。直してください）`;


/**
 * ペアローンを足したとき、その家の名義と持分を FP がまだ選んでいなければ（ご本人100%のままで、値の状態の行が無い）、借入の割合で分けて推定の印を付ける。
 * FP が選んだ持分は変えない（知らせと「借入の割合で持分を分ける」のまま）
 */
function splitOwnershipByPair(wh: WorkingHousehold, debtId: string): WorkingHousehold {
  return mutate(wh, (h, req) => {
    const d = (h.debts ?? []).find((x) => x.id === debtId);
    const partner = d?.pairWith === undefined ? undefined : (h.debts ?? []).find((x) => x.id === d.pairWith);
    if (d === undefined || partner === undefined) return;
    const r = (h.residences ?? []).find((x) => x.kind === "own" && homeLoansOf(h, x).some((y) => y.id === partner.id)) ?? purchaseOfLoan(h, partner);
    const self = h.members.find((m) => m.kind === "self");
    if (r === undefined || self === undefined) return;
    const input = inputOf(req);
    const own = r.ownership ?? [];
    const untouched = own.length === 1 && own[0]?.member === self.id && Number(own[0].share) === 1 && rowAt(input, at(r.id, "residence.ownership")) === undefined;
    if (!untouched) return;
    const shares = sharesByLoans(h, r);
    if (shares === null || shares.length < 2) return;
    r.ownership = shares;
    putRow(input, at(r.id, "residence.ownership"), estRow("derived", SHARE_BY_LOANS));
  });
}

/**
 * 借り換えを1件足す（住まいの住宅ローン。収益不動産のローンと同じ欄 debt.refinance。0052 の追記 2026-11-07）: 5年後に、変動金利の新しく借りるときの目安の金利で、
 * 完済の年月を変えない期間（残りの回数）で借り換える。費用は入れない
 */
export function addHomeRefinance(wh: WorkingHousehold, debtId: string): WorkingHousehold {
  return mutate(wh, (h, req) => {
    const x = (h.debts ?? []).find((y) => y.id === debtId);
    if (x === undefined) return;
    const base = req.input.baseMonth;
    const start = resolveTimepoint(h, x.start) ?? base;
    const when = addMonths(start > base ? start : base, 60);
    const payoff = addMonths(start, x.repayment.termMonths);
    const term = Math.min(600, Math.max(12, monthsBetween(when, payoff)));
    const est = rateEstimateOf("variable");
    (x.refinance ??= []).push({ at: { at: when }, rateSchedule: [{ id: newId(), from: { at: when }, type: "variable", rate: est.rate }], termMonths: term });
  });
}

/** ローンのまとまりのボタン（金利の段階・繰上返済。住宅ローンはペアローン） */
export function loanMoreActions(wh: WorkingHousehold, d: Debt, k: string): ActionDef[] {
  const h = wh.request.input.household;
  const spouse = h.members.find((m) => m.kind === "spouse" && m.outside === undefined);
  // 全期間固定（当初の引き下げの形）には段を足すボタンを出さない。変動金利で「金利の段階で入れる」なら標準でも出す（0052 の追記 2026-11-02）
  const steps = rateStepsView(wh, d);
  const out: ActionDef[] = [
    ...(steps === "hide"
      ? []
      : [
          {
            key: `${k}/addRate`,
            label: "＋ 金利の段階",
            level: steps === "simple" ? ("simple" as const) : ("detail" as const),
            run: (w: WorkingHousehold) =>
              mutate(w, (hh) => {
                const x = (hh.debts ?? []).find((y) => y.id === d.id) as Debt;
                const last = x.rateSchedule.at(-1);
                // これから借りるローンは借入の月から、今返しているローンは今月から5年後（後ろの段があれば、その段の5年後）
                const ref = outlookBase(hh, x, w.request.input.baseMonth).ref;
                const lastAt = last === undefined ? null : resolveTimepoint(hh, last.from);
                const from = addMonths(lastAt !== null && lastAt > ref ? lastAt : ref, 60);
                x.rateSchedule.push({ id: newId(), from: { at: from }, type: last?.type ?? "variable", rate: last?.rate ?? presetRate("preset.loan.addRate.fallback") });
              }),
          },
        ]),
    {
      key: `${k}/addPrepay`,
      label: "＋ 繰上返済",
      level: "detail",
      run: (w) =>
        mutate(w, (hh) => void (((hh.debts ?? []).find((y) => y.id === d.id) as Debt).prepayments ??= []).push({ id: newId(), at: { at: addMonths(w.request.input.baseMonth, presetNum("preset.loan.prepay.afterMonths")) }, amount: presetNum("preset.loan.prepay.amount"), mode: "shortenTerm" } as never)),
    },
  ];
  if (d.kind === "mortgage" && d.property === undefined && d.pairWith === undefined && spouse !== undefined && d.debtors.length === 1)
    out.unshift({ key: `${k}/addPair`, label: "＋ ペアローン（配偶者の2本目）", level: "simple", run: (w) => newMortgage(w, d.id) });
  // 今の残高から入れた住宅ローンで控除の条件が無い: 当てはまらない（入居から13年を過ぎた・要件を満たさないなど）なら「該当なし」で警告を消す
  // 見た目は、控除の条件があるときのチェック「住宅ローン控除を受ける」と同じ形（ActionDef の check。押したときの処理と名前はそのまま）
  if (isHomeLoan(d) && d.housing === undefined && fromBalance(wh, d.id))
    out.unshift(
      creditNotApplicable(wh, d.id)
        ? { key: `${k}/creditNa`, label: "住宅ローン控除の「該当なし」を外す", level: "simple", check: { label: "住宅ローン控除を受ける", on: false }, title: "入居から13年を過ぎた・要件を満たさないなどで控除を受けないときは、外したままにする", run: (w) => setCreditNotApplicable(w, d.id, false) }
        : { key: `${k}/creditNa`, label: "住宅ローン控除は該当なし", level: "simple", check: { label: "住宅ローン控除を受ける", on: true }, title: "入居から13年を過ぎた・要件を満たさないなどで控除を受けないときは、外す", run: (w) => setCreditNotApplicable(w, d.id, true) },
    );
  return out;
}

/** 区分「今の残高から」のローンで、借入額の欄が逆算・仮の推定かを見る（テスト用） */
export const principalRow = (wh: WorkingHousehold, id: string): StateRow | undefined => rowOf(wh, addrPrincipal(id));
export const rateRow = (wh: WorkingHousehold, d: Debt): StateRow | undefined => rowOf(wh, addrRate(d));
export const termRow = (wh: WorkingHousehold, id: string): StateRow | undefined => rowOf(wh, addrTerm(id));
