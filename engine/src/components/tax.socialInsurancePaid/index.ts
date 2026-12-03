// 社会保険料控除の基にする、その年に本人が払った社会保険料（給与から控除された被用者保険・国民年金・後期高齢者医療・介護保険（第1号）、
// 世帯主として払う国民健康保険・健康保険の任意継続）と国民年金基金の掛金（retirement.benefit）。所得控除（tax.deductions）が所得税・住民税の両方で使うので、構成員×年で1回だけ集める
// 改訂5（0278）: 家族の国民年金保険料は、合計所得金額が扶養親族の所得の上限以下の配偶者（法律婚）・子の分を、扶養控除と同じ決め方の人
// （夫婦のうち所得の多い方。配偶者の分はもう一人）が払うとみなし、その人の控除に足す（所得税法74条1項・地方税法314条の2第1項3号。
// 生計を一にする親族の負担すべき保険料を払えば、払った人が控除を受ける）。払ってもらう人の控除からは除く。前は家族の分が本人の控除にしか
// 入らず、所得の無い配偶者・学生の子の保険料がどの控除にも効かなかった
import {
  ageMonth,
  amountInYear,
  deathMonthIn,
  fiscalYearEnd,
  fiscalYearStart,
  defineComponent,
  isOutside,
  monthIndex,
  outsideChildSupported,
  OUTSIDE_CHILD_SUPPORT_READS,
  parseYm,
  yearOf,
  yen,
  type Ctx,
  type FlowsResult,
  type MemberInput,
  type MonthIndex,
  type PremiumOutput,
  type RelationInput,
  type TotalIncomeOutput,
  type Yen,
} from "../../sdk/index.ts";

const AGE = { late: "socialInsurance.health.lateElderlyAge", care: "socialInsurance.care.secondaryInsuredUntilAge" };
const SI_COMPONENTS = ["socialInsurance.health", "socialInsurance.pension", "socialInsurance.employment"] as const;
/** 扶養親族の所得の上限（所得税。扶養控除と同じ値） */
const INCOME_LIMIT = "incomeTax.dependentIncomeLimit";

export default defineComponent<{ member: string; year: number }, { amount: Yen }>({
  id: "tax.socialInsurancePaid",
  title: "その年に払った社会保険料",
  contract: "1.0",
  revision: 5,
  requires: {
    "retirement.benefit": ">=1 <2",
    "tax.totalIncome": ">=1 <2",
    "tax.incomeOrder": ">=1 <2",
    "contingency.event": ">=1 <2",
    "socialInsurance.health": ">=1 <2",
    "socialInsurance.pension": ">=1 <2",
    "socialInsurance.employment": ">=1 <2",
    "socialInsurance.nationalPension": ">=1 <2",
    "socialInsurance.nationalHealth": ">=1 <2",
    "socialInsurance.continuation": ">=1 <2",
    "socialInsurance.lateElderly": ">=1 <2",
    "socialInsurance.careFirst": ">=1 <2",
  },
  params: [...Object.values(AGE), INCOME_LIMIT],
  reads: ["member.outside", "member.kind", "member.birth", "member.joins", "member.leaves", "member.support", "relation.type", "relation.a", "relation.b", "relation.marriage", "relation.from", "relation.to", ...OUTSIDE_CHILD_SUPPORT_READS],
  input: "tax.memberYear.input",
  output: "tax.socialInsurancePaid.output",
  compute(input, ctx) {
    const { member, year } = input;
    const baseYear = yearOf(ctx.time.base);
    const fromYear = year < baseYear ? year : baseYear;
    let amount = yen(0);
    const yearPrefix = `${year}-`;
    const addPaid = (flows: readonly { ym: string; amount: number; member?: string }[]) => {
      for (const f of flows) if (f.ym.startsWith(yearPrefix) && (f.member === undefined || f.member === member)) amount = yen(amount + f.amount);
    };
    // 被用者保険・国民年金は、部品が添える暦年ごとの合計を引く（無い古い約束の版の差し替えなら flows から数える）
    const addPremium = (out: PremiumOutput) => {
      if (out.paidByYear === undefined) addPaid(out.flows);
      else amount = yen(amount + amountInYear(out.paidByYear, year));
    };
    for (const c of SI_COMPONENTS) addPremium(ctx.call<PremiumOutput>(c, { member, fromYear }));
    // 国民年金保険料: 本人の分（ほかの人が払うとみなす分を除く）と、本人が払うとみなす家族の分（改訂5）
    const payer = familyPensionPayer(ctx, member, year);
    if (payer.paidByOther === null) addPremium(ctx.call<PremiumOutput>("socialInsurance.nationalPension", { member, fromYear }));
    for (const d of payer.paysFor) addPremium(ctx.call<PremiumOutput>("socialInsurance.nationalPension", { member: d, fromYear }));
    const base = ctx.time.base;
    for (const fy of [year - 1, year]) {
      // 後期高齢者医療・介護保険の第1号は、その年齢を含む年度からだけ呼ぶ（その前は空。plan.memberFlows と同じ判定）
      const start = fiscalYearStart(fy);
      const last = fiscalYearEnd(fy);
      if (ageMonth(ctx, base, AGE.late, member) <= last) addPaid(ctx.call<FlowsResult>("socialInsurance.lateElderly", { member, fiscalYear: fy }).flows);
      if (ageMonth(ctx, start < base ? base : start, AGE.care, member) <= last) addPaid(ctx.call<FlowsResult>("socialInsurance.careFirst", { member, fiscalYear: fy }).flows);
      addPaid(ctx.call<FlowsResult>("socialInsurance.nationalHealth", { fiscalYear: fy }).flows);
      addPaid(ctx.call<FlowsResult>("socialInsurance.continuation", { fiscalYear: fy }).flows);
    }
    for (const p of ctx.callMonths<{ ym: string; amount: Yen }>("retirement.benefit", { member }, "fundPaid", monthIndex(year, 1), monthIndex(year, 12))) amount = yen(amount + p.amount);
    return { amount };
  },
});

/**
 * 家族の国民年金保険料を払うとみなす人（改訂5）。member の保険料をほかの人が払うとみなすなら paidByOther にその人、member が払うとみなす
 * 家族を paysFor に返す。払う人は扶養控除と同じ決め方（tax.dependentDeduction）: その年の12月31日（その年に亡くなった人は死亡の月）の現況で、
 * 夫婦のうち所得の多い方（同じなら本人、次に ID の小さい方）。払ってもらうのは、合計所得金額（所得税。退職所得・分離課税の譲渡所得を含む）が
 * 扶養親族の所得の上限以下の、払う人の配偶者（法律婚）と子（世帯の外の子は、扶養していると入れて養育費・仕送りの行がある間だけ）
 */
function familyPensionPayer(ctx: Ctx, member: string, year: number): { paidByOther: string | null; paysFor: string[] } {
  const none = { paidByOther: null, paysFor: [] as string[] };
  const members = ctx.list<MemberInput>("member");
  const me = members.find((m) => m.id === member);
  if (me === undefined) return none;
  const dec: MonthIndex = monthIndex(year, 12);
  const present = (m: MemberInput, j: MonthIndex) => parseYm(m.birth.birthYearMonth) <= j && (m.joins === null || ctx.time.resolve(m.joins) <= j) && (m.leaves === null || ctx.time.resolve(m.leaves) > j);
  const judgedAt = (id: string): MonthIndex => deathMonthIn(ctx, id, year) ?? dec;
  const earners = members.filter((m) => !isOutside(m) && (m.kind === "self" || m.kind === "spouse") && present(m, dec));
  let claimant: MemberInput | undefined;
  for (const m of earners) {
    if (claimant === undefined) {
      claimant = m;
      continue;
    }
    const order = ctx.call<{ order: -1 | 0 | 1 }>("tax.incomeOrder", { a: m.id, b: claimant.id, year }).order;
    const ak = m.kind === "self" ? 1 : 0;
    const bk = claimant.kind === "self" ? 1 : 0;
    if (order > 0 || (order === 0 && (ak > bk || (ak === bk && m.id < claimant.id)))) claimant = m;
  }
  if (claimant === undefined) return none;
  const payer = claimant;
  const limit = ctx.at(monthIndex(year, 1)).paramYen(INCOME_LIMIT);
  if (limit === null) return none;
  const lowIncome = (id: string): boolean => {
    const inc = ctx.call<TotalIncomeOutput>("tax.totalIncome", { member: id, year });
    return inc.total + (inc.retirement ?? 0) + (inc.separate ?? 0) <= limit;
  };
  const legalSpouse = (id: string): boolean => {
    const j = judgedAt(id);
    return ctx.list<RelationInput>("relation").some((r) => {
      if (r.type !== "spouse" || r.marriage !== "legal" || !((r.a === payer.id && r.b === id) || (r.b === payer.id && r.a === id))) return false;
      if (r.from !== null && ctx.time.resolve(r.from) > j) return false;
      return r.to === null || (j !== dec ? ctx.time.resolve(r.to) >= j : ctx.time.resolve(r.to) > dec);
    });
  };
  // 払ってもらう家族か（払う人の配偶者・子で、所得が上限以下）
  const covered = (d: MemberInput): boolean => {
    if (d.id === payer.id) return false;
    const j = judgedAt(d.id);
    if (!present(d, j)) return false;
    if (d.kind === "child") {
      if (isOutside(d) && (d.support?.dependent !== true || !outsideChildSupported(ctx, d, j))) return false;
    } else if (isOutside(d) || !legalSpouse(d.id)) return false;
    return lowIncome(d.id);
  };
  if (member === payer.id) return { paidByOther: null, paysFor: members.filter((d) => d.kind === "child" || d.kind === "self" || d.kind === "spouse").filter(covered).map((d) => d.id) };
  return covered(me) ? { paidByOther: payer.id, paysFor: [] } : none;
}
