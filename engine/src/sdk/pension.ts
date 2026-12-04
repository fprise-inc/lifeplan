// 公的年金の部品で共通に使う判定（老齢年金の受給の始まり・遺族年金の受給権・障害の想定の法定免除の期間）。
// 同じ決まりを複数の部品に書き写さないため（受給権の判定が部品ごとにずれると、片方だけ直したときに結果が食い違う）。
// ここで読む制度の値は、使う部品のマニフェストの params に書く（下の *_PARAMS）
import type { MemberInput, PensionRecordInput, RelationInput, RetirementBenefitInput } from "../engine/types.ts";
import { RATE_ZERO, type Rate } from "../money/rate.ts";
import type { Ctx, MonthCtx } from "../registry/ctx.ts";
import { addMonths, monthIndex, parseYm, type MonthIndex } from "../time/month.ts";
import type { CategoryOutput, ContingencyEvent, ContingencyEventOutput, EmployeeStatusMonth, RecordMonth, RecordOutput } from "./contracts.ts";
import { ageMonth, childrenOf, spousesAt } from "./helpers.ts";

/** 特別支給の老齢厚生年金の開始の判定で読む値 */
export const SPECIAL_OLD_AGE_PARAMS = {
  specialAge: "pension.specialOldAge.startAge",
  specialMonths: "pension.specialOldAge.requiredMonths",
} as const;

/**
 * 加入月数を入れていない記録（0276）: 見込額だけ・受給中の記録で、額はあるのに国民年金・厚生年金の月数が0（画面はこの2つの型に月数の欄を出さない）。
 * 月数で決まる要件と額は、この記録では月数から決められない
 */
export function recordMonthsMissing(rec: RecordOutput): boolean {
  return (rec.kind === "projection" || rec.kind === "receiving") && rec.basicMonths === 0 && rec.employeeMonths === 0 && ((rec.amounts.basic ?? 0) > 0 || (rec.amounts.employee ?? 0) > 0);
}

/** 加入月数を入れていない記録の知らせ（受給資格期間25年以上・厚生年金20年以上とみなした） */
export const MONTHS_ASSUMED_NOTICE = "pension.record.monthsMissing";

/**
 * 加入月数を入れていない記録で、長期の要件を満たすとみなすか（0276）。老齢年金の本体（受給資格期間を満たすとみなす）とそろえ、
 * - qualifying: 受給資格期間25年以上（遺族年金の長期要件。国民年金法37条4号・厚生年金保険法58条1項4号）
 * - employee: 厚生年金240月以上（加給年金・振替加算・中高齢寡婦加算の長期要件）。老齢厚生年金の額があるときだけ
 * みなしで結果が変わるときは、使う側が assumeLongTerm で知らせ（N_ASSUMED）を出す
 */
export function longTermAssumed(rec: RecordOutput, what: "qualifying" | "employee"): boolean {
  if (!recordMonthsMissing(rec)) return false;
  return what === "qualifying" || (rec.amounts.employee ?? 0) > 0;
}

/** longTermAssumed で要件を満たしたことにしたときの知らせ */
export function noticeLongTermAssumed(ctx: Ctx, member: string): void {
  ctx.notice("N_ASSUMED", [MONTHS_ASSUMED_NOTICE, member]);
}

/** 報酬比例の乗率（2003年3月以前・2003年4月以後）。使う部品のマニフェストの params に書く */
export const ACCRUAL_RATE_PARAMS = { pre: "pension.employee.accrualRate.pre2003", post: "pension.employee.accrualRate.post2003" } as const;
const SPLIT_2003 = monthIndex(2003, 4);
/** 報酬比例の積み上げの分母（10^12。記録の年度の水準の額×DEN の整数） */
export const ACCRUAL_DEN = 1000000000000n;

/**
 * 遺族厚生年金・障害厚生年金の報酬比例の基（記録の年度の水準の額×ACCRUAL_DEN の整数）: cut の月より前の厚生年金の加入から（0276）。
 * - 記録の額（定期便・加入歴・受給中）に、記録の後の月（accrues）を足す。deemed（300）があれば、月数がそれに満たないとき deemed 月とみなす
 * - 50歳以上の定期便の見込額は60歳まで今の条件で入り続けた額なので、見込額に入っている cut 以後の厚生年金の月の分（作成時点の報酬×乗率）を引く
 *   （pension.record は厚生年金に入らない月の分だけを引くので、亡くならない世界で「この月に亡くなったら」を見るときは残る）
 * - 見込額だけの記録の額は65歳までの加入を含むので使わず、働き方の期間から推計した月（記録の時点までの estimatedBefore と記録の後の月）の
 *   平均の報酬比例×月数にする。月数は記録の月数（入れていれば）＋記録の後の月、入れていなければ推計の月数。働き方の期間が無ければ見込額のまま
 *   （月数でみなさない）。知らせ N_ESTIMATED
 * - 加入月数を入れていない記録（受給中）は、月数が分からないので deemed 月のみなしをかけない
 * deflate はその月の報酬を記録の年度の水準に直す率（計算基準月より前は1）
 */
export function employeeAccrualBefore(ctx: Ctx, at: MonthCtx, rec: RecordOutput, member: string, cut: MonthIndex, deemed: number | null, deflate: (m: MonthIndex) => Rate): bigint {
  const DEN = ACCRUAL_DEN;
  // 乗率（同じ月の文脈の同じ値なので、2003年4月の前と後で1回ずつ引く）と、乗率×率の分数・報酬ごとの項は、同じ率・同じ報酬なら同じ値なので覚えておく
  let preRate: Rate | null = null;
  let postRate: Rate | null = null;
  const rateAt = (m: MonthIndex): Rate =>
    m < SPLIT_2003 ? (preRate ??= at.paramRate(ACCRUAL_RATE_PARAMS.pre) ?? RATE_ZERO) : (postRate ??= at.paramRate(ACCRUAL_RATE_PARAMS.post) ?? RATE_ZERO);
  const terms = new Map<Rate, Map<Rate, { f: { num: bigint; den: bigint }; byRem: Map<number, bigint> }>>();
  const term = (remuneration: number, m: MonthIndex): bigint => {
    const a = rateAt(m);
    const b = deflate(m);
    let byB = terms.get(a);
    if (byB === undefined) {
      byB = new Map();
      terms.set(a, byB);
    }
    let t = byB.get(b);
    if (t === undefined) {
      t = { f: ctx.rate.fraction(ctx.rate.mul(a, b)), byRem: new Map() };
      byB.set(b, t);
    }
    let v = t.byRem.get(remuneration);
    if (v === undefined) {
      v = (BigInt(remuneration) * t.f.num * DEN) / t.f.den;
      t.byRem.set(remuneration, v);
    }
    return v;
  };
  const before = rec.months.filter((x) => parseYm(x.month) < cut);
  const insuredBefore = before.filter((x) => x.employee).length;
  const missing = recordMonthsMissing(rec);
  if (rec.kind === "projection") {
    ctx.notice("N_ESTIMATED", ["pension.record.projectionAccrual", member]);
    const est = [...(rec.estimatedBefore ?? []), ...before].filter((x) => x.employee && x.remuneration > 0);
    if (est.length === 0) return BigInt(rec.amounts.employee ?? 0) * DEN;
    let num = 0n;
    for (const x of est) num += term(x.remuneration, parseYm(x.month));
    const actual = missing ? est.length : rec.employeeMonths + insuredBefore;
    const months = deemed !== null && actual < deemed ? deemed : actual;
    return (num * BigInt(months)) / BigInt(est.length);
  }
  let num = BigInt(rec.amounts.employee ?? 0) * DEN;
  for (const x of before) if (x.accrues && x.remuneration > 0) num += term(x.remuneration, parseYm(x.month));
  if (rec.kind === "statementOver50" && rec.projectedRemuneration !== undefined) {
    const atBase = ctx.at(ctx.time.base);
    let minus = 0n;
    for (const x of rec.months) {
      const m = parseYm(x.month);
      if (m < cut || !x.employee || x.accrues) continue;
      const f = ctx.rate.fraction(atBase.paramRate(m < SPLIT_2003 ? ACCRUAL_RATE_PARAMS.pre : ACCRUAL_RATE_PARAMS.post) ?? RATE_ZERO);
      minus += (BigInt(rec.projectedRemuneration) * f.num * DEN) / f.den;
    }
    num = num > minus ? num - minus : 0n;
  }
  const empMonths = rec.employeeMonths + insuredBefore;
  if (deemed !== null && !missing && empMonths > 0 && empMonths < deemed) num = (num * BigInt(deemed)) / BigInt(empMonths);
  return num;
}

/** 記録の厚生年金の月数（初めの値＋記録の後の月のうち before より前）。before が null なら全部 */
export function recordEmployeeMonths(rec: RecordOutput, before: MonthIndex | null): number {
  let n = rec.employeeMonths;
  for (const x of rec.months) if (x.employee && (before === null || parseYm(x.month) < before)) n++;
  return n;
}

/**
 * 特別支給の老齢厚生年金の受給権を得て支給が始まる月（生年月日・性別の開始年齢。厚生年金の1年以上。対象でなければ null）。
 * 受給中の記録は求めない（記録に特別支給の額があれば65歳の12か月前とみなす）。
 * 見込額だけの記録も、定期便と同じく生年月日から求める（0167。見込額は65歳からの額で、対象の生年月の人は50歳以上の定期便の世代）。
 * 見込額だけの記録で厚生年金の加入月数を入れていないときは、老齢厚生年金の見込額があれば1年以上とみなす（受給資格期間と同じ扱い）
 */
export function specialOldAgeStart(ctx: Ctx, at0: MonthCtx, rec: RecordOutput, member: string, N: MonthIndex): MonthIndex | null {
  const receiving = rec.kind === "receiving";
  let SA: MonthIndex | null = null;
  if (!receiving) {
    const years = at0.paramCount(SPECIAL_OLD_AGE_PARAMS.specialAge, { member });
    const assumed = rec.kind === "projection" && rec.employeeMonths === 0 && (rec.amounts.employee ?? 0) > 0;
    const qual = assumed || (at0.paramCount(SPECIAL_OLD_AGE_PARAMS.specialMonths) ?? 12) <= recordEmployeeMonths(rec, N);
    if (years !== null && qual) {
      const sel = at0.param(SPECIAL_OLD_AGE_PARAMS.specialAge, { member });
      SA = ctx.time.ageSwitch(member, { years }, (sel.def.ageSwitch ?? "monthAfterReach") as never);
    }
  }
  if (rec.amounts.special !== null && SA === null && !receiving) SA = addMonths(N, -12);
  return SA;
}

/**
 * 受給を始める月の入力（0078）: 年金の記録があれば記録の claim、記録が無い人（働き方の期間からの推計）は構成員の pensionClaim。
 * 記録があるときは構成員の pensionClaim を読まない
 */
export function claimInput(ctx: Ctx, member: string, input0: PensionRecordInput | undefined): { readonly claim?: PensionRecordInput["claim"] } | undefined {
  if (input0 !== undefined) return input0;
  const m = ctx.list<MemberInput>("member").find((x) => x.id === member);
  return m?.pensionClaim === undefined ? undefined : { claim: m.pensionClaim };
}

/**
 * 繰下げの申出ができるのは、65歳に達した日から1年を経過した日（66歳）より後（国民年金法28条1項・厚生年金保険法44条の3第1項）。
 * 受給を始める月が65歳に達した月の翌月 N から12か月未満なら繰下げではなく普通の請求で、増額は無く N の分からさかのぼって受ける（国民年金法18条1項）
 */
export const DEFERRAL_MIN_MONTHS = 12;

/** 繰下げの増額の上限の月数の値ID（上限の年齢に達した日の後の申出は、その日に申出があったとみなす。0281） */
export const DEFERRAL_MAX_MONTHS = "pension.deferral.maxMonths";

/**
 * 老齢基礎年金・老齢厚生年金の受給を始める月（入力の claim。省略は65歳に達した月の翌月 N）。
 * 繰上げは老齢基礎年金と老齢厚生年金を同時に請求する（国民年金法附則9条の2第2項・厚生年金保険法附則7条の3第2項）ので、
 * どちらかを N より前にしたときは、早い方の月に両方をそろえる（aligned）。特別支給の老齢厚生年金を受ける世代（SA がある）の一部繰上げは扱わず、そろえない。
 * 厚生年金の加入が無い人はそろえない。繰下げは別々にできる（そろえない）。受給中の記録（すでに受け始めている）は呼ぶ側で扱う。
 * N の後で66歳になる前（N から12か月未満）の月は繰下げにならないので N にする（beforeSixtySix。さかのぼって受ける分は N から毎月受けるとみなす。
 * 公的年金の収入の年は本来の支払期月なので、税の年もこれで合う。0167）
 * 繰下げの増額の上限の月数（pension.deferral.maxMonths。75歳・昭和27年4月1日以前生まれは70歳）より後の月は、上限の年齢に達した日に申出が
 * あったとみなし（国民年金法28条2項2号・厚生年金保険法44条の3第2項2号）、N＋上限の月数の月にする（afterMaxAge。さかのぼって受ける分は
 * その月から毎月受けるとみなす。0281）
 */
export function oldAgeClaimMonths(
  ctx: Ctx,
  rec: RecordOutput,
  input: { readonly claim?: PensionRecordInput["claim"] } | undefined,
  N: MonthIndex,
  SA: MonthIndex | null,
  member: string,
): { basic: MonthIndex; employee: MonthIndex; aligned: boolean; beforeSixtySix: boolean; afterMaxAge: boolean } {
  let basic = input?.claim?.basic !== undefined ? ctx.time.resolve(input.claim.basic) : N;
  let employee = input?.claim?.employee !== undefined ? ctx.time.resolve(input.claim.employee) : N;
  // 上限の年齢に達した日の後の申出は、その日に申出があったとみなす（0281）
  const maxMonths = ctx.at(ctx.time.base).paramCount(DEFERRAL_MAX_MONTHS, { member });
  let afterMaxAge = false;
  if (maxMonths !== null) {
    const latest = addMonths(N, maxMonths);
    if (basic > latest) {
      basic = latest;
      afterMaxAge = true;
    }
    if (employee > latest) {
      employee = latest;
      afterMaxAge = true;
    }
  }
  // 66歳になる前の受給の始まりは普通の請求（増額なし・N の分から）
  const sixtySix = addMonths(N, DEFERRAL_MIN_MONTHS);
  let beforeSixtySix = false;
  if (basic > N && basic < sixtySix) {
    basic = N;
    beforeSixtySix = true;
  }
  if (employee > N && employee < sixtySix) {
    employee = N;
    beforeSixtySix = true;
  }
  const early = basic < employee ? basic : employee;
  // 厚生年金の加入が無い人は老齢基礎年金だけなので、そろえない
  const hasEmployee = rec.amounts.employee !== null || recordEmployeeMonths(rec, null) > 0;
  if (hasEmployee && SA === null && early < N && basic !== employee) return { basic: early, employee: early, aligned: true, beforeSixtySix, afterMaxAge };
  return { basic, employee, aligned: false, beforeSixtySix, afterMaxAge };
}

/**
 * 障害の想定で、障害基礎年金（1・2級）を受ける月の法定免除の期間（障害認定日の翌月から、働けるようになる月の前まで。国民年金法89条1項1号）。
 * 第1号被保険者の保険料を納めない月で、老齢基礎年金の額では全額免除の月として数える（27条。2009年4月以後は2分の1）
 */
export function legalExemptionWindow(ev: ContingencyEvent | null): { from: MonthIndex; to: MonthIndex | null } | null {
  if (ev === null || ev.kind !== "disability" || ev.grade === undefined || ev.grade > 2 || ev.recognition === undefined) return null;
  return { from: addMonths(parseYm(ev.recognition), 1), to: ev.recovery === undefined ? null : parseYm(ev.recovery) };
}

/**
 * 付加年金（0283）を数える部品が読む入力項目（マニフェストの reads に足す）。付加保険料を納める月を決めるのに、構成員の付加年金の欄と、
 * 国民年金基金の掛金の期間を読む
 */
export const ADDITIONAL_PENSION_READS = [
  "member.additionalPension",
  "retirementBenefit.member",
  "retirementBenefit.kind",
  "retirementBenefit.contributions",
] as const;

/**
 * 付加保険料（国民年金法87条の2）を納める月（from から。昇順）と、計算基準月より前に納めた月数（入力の paidMonths）。
 * - 納めるのは、構成員の付加年金の欄で「これから納める」（paying）にした人の、第1号被保険者の月（pension.category）。産前産後の免除の月も
 *   納められる（87条の2第2項）。障害の想定の法定免除の月（89条）は納められない
 * - 国民年金基金の掛金（国民年金基金の退職給付の contributions）を出す月は納められない（87条の2第1項・4項。基金の加入員）。fundBlocked はその月があったか
 * - 計算基準月より前の月は、計算の前の年・前々年の社会保険料控除のためだけに from を前にして呼ぶ（年金の月数は paidMonths で数える）
 */
export function additionalPremiumMonths(ctx: Ctx, member: string, from: MonthIndex): { months: MonthIndex[]; paidMonths: number; fundBlocked: boolean } {
  const me = ctx.list<MemberInput>("member").find((m) => m.id === member);
  const ap = me?.additionalPension;
  const paidMonths = ap?.paidMonths ?? 0;
  if (ap?.paying !== true) return { months: [], paidMonths, fundBlocked: false };
  const funds: { from: MonthIndex; to: MonthIndex | null }[] = [];
  for (const b of ctx.list<RetirementBenefitInput>("retirementBenefit")) {
    if (b.member !== member || b.kind !== "nationalPensionFund" || b.contributions === undefined || b.contributions.monthly <= 0) continue;
    funds.push({ from: ctx.time.resolve(b.contributions.from), to: b.contributions.to === undefined || b.contributions.to === null ? null : ctx.time.resolve(b.contributions.to) });
  }
  const lw = legalExemptionWindow(ctx.call<ContingencyEventOutput>("contingency.event", { member }).event);
  const months: MonthIndex[] = [];
  let fundBlocked = false;
  for (const c of ctx.call<CategoryOutput>("pension.category", { member }).months) {
    if (c.category !== "1") continue;
    const m = parseYm(c.month);
    if (m < from) continue;
    if (lw !== null && m >= lw.from && (lw.to === null || m < lw.to)) continue;
    if (funds.some((f) => m >= f.from && (f.to === null || m <= f.to))) {
      fundBlocked = true;
      continue;
    }
    months.push(m);
  }
  return { months, paidMonths, fundBlocked };
}

/** 付加保険料を国民年金基金の掛金を出す月に納めないとみなした知らせ（N_ASSUMED） */
export const ADDITIONAL_FUND_NOTICE = "pension.additional.nationalPensionFund";

/** 遺族年金の受給権の判定で読む値 */
export const SURVIVOR_BASIS_PARAMS = {
  childAge: "pension.childSupplement.childUntilAge",
  start: "pension.normalStartAge",
  qual: "pension.survivor.longTermMonths",
  youngAge: "pension.survivor.youngWidowAge",
  youngMonths: "pension.survivor.youngWidowMonths",
  husbandAge: "pension.survivor.husbandMinAge",
  husbandFrom: "pension.survivor.husbandPayFromAge",
} as const;

/**
 * 遺族年金の基になる死亡: 亡くなった構成員（Y の配偶者か親）と死亡の月。万一の想定（contingency.event）か、入力の death（必要保障額の推移で
 * 「この月に亡くなったら」を試すとき）で決める。無ければ null
 */
export function survivorDeath(
  ctx: Ctx,
  Y: string,
  members: readonly MemberInput[],
  relations: readonly RelationInput[],
  death?: { readonly member: string; readonly month: string },
): { deceased: string; death: MonthIndex } | null {
  if (death !== undefined) return { deceased: death.member, death: parseYm(death.month) };
  const candidates = [
    ...relations.flatMap((r) => (r.type === "spouse" && (r.a === Y || r.b === Y) ? [(r.a === Y ? r.b : r.a) as string] : [])),
    ...relations.flatMap((r) => (r.type === "parentOf" && r.child === Y ? [r.parent as string] : [])),
  ];
  // 関係に親が無いときは、子（kind child）から見た本人・配偶者
  const me0 = members.find((m) => m.id === Y);
  if (me0?.kind === "child" && !relations.some((r) => r.type === "parentOf")) for (const m of members) if (m.kind === "self" || m.kind === "spouse") candidates.push(m.id);
  for (const c of [...new Set(candidates)]) {
    const ev = ctx.call<ContingencyEventOutput>("contingency.event", { member: c }).event;
    if (ev !== null && ev.kind === "death") return { deceased: c, death: parseYm(ev.month) };
  }
  return null;
}

/** 遺族年金を受ける人（Y）・亡くなった人の記録から決まる、受給権の要件と期間 */
export interface SurvivorBasis {
  readonly deceased: string;
  readonly death: MonthIndex;
  readonly me: MemberInput;
  readonly isSpouse: boolean;
  readonly isChild: boolean;
  /** 亡くなった人の子（死亡の当時の胎児を含む） */
  readonly kidsAll: readonly MemberInput[];
  /** 子ごとの、18歳に達した後の最初の3月31日の月 */
  readonly childUntil: ReadonlyMap<string, MonthIndex>;
  /** 年齢の判定の基準の月（死亡の月。計算基準月より前なら計算基準月） */
  readonly m0: MonthIndex;
  readonly rec: RecordOutput;
  /** 亡くなった人の記録の後の月のうち、死亡の月まで */
  readonly recMonths: readonly RecordMonth[];
  readonly empMonths: number;
  /** 短期要件（死亡の当時に厚生年金に入っていた。死亡の月は資格を失うので、前の月まで入り、死亡の月も同じ勤め先の期間にいる。0171） */
  readonly shortTerm: boolean;
  /** 受給資格期間25年以上 */
  readonly longOk: boolean;
  /** 遺族厚生年金の、亡くなった人の側の要件 */
  readonly employeeOk: boolean;
  /** 遺族基礎年金の、亡くなった人の側の要件 */
  readonly basicOk: boolean;
  /** 死亡の月の翌月に対象の子がいるか */
  readonly kidsAtDeath: boolean;
  /** 最後の子が対象でなくなる月（子が無ければ死亡の月） */
  readonly lastKid: MonthIndex;
  /** 配偶者に遺族厚生年金を払い始める月と、終わる月（30歳未満で子の無い妻の5年。無ければ null） */
  readonly empFrom: MonthIndex;
  readonly empUntil: MonthIndex | null;
  /** 配偶者が遺族厚生年金の受給権を得るか（夫は死亡の当時55歳以上） */
  readonly spouseEmployeeRight: boolean;
  /**
   * 子が受け取る遺族厚生年金のうち、遺族基礎年金は配偶者が受けるので子には出さない（配偶者が遺族厚生年金の受給権の無い夫のとき。
   * 国民年金法41条2項・厚生年金保険法66条1項。0170）
   */
  readonly basicSuspended?: boolean;
}

/**
 * 遺族年金の受給権の判定（pension.survivor と pension.survivorRight で共通）。Y が受け取る人でなければ null。
 * - 子だけが受け取るのは、死亡の当時に配偶者がいないとき。受け取る子は、受けられる子のうち最も年上の子
 * - 配偶者が死亡の当時55歳未満の夫（遺族厚生年金の遺族でない。厚生年金保険法59条1項1号）なら、遺族厚生年金は子が受け取る（配偶者に受給権が
 *   無いので子の分は止まらない。66条1項）。遺族基礎年金は配偶者が受け、子の分は止まる（国民年金法41条2項）。0170
 * - 遺族厚生年金: 短期要件（死亡の当時に厚生年金に入っていた。死亡の月は資格を失うので、前の月まで入り、死亡の月も同じ勤め先の期間にいる。0171）か長期要件（受給資格期間25年以上）。妻は年齢を問わない（死亡の当時30歳未満で子が無ければ5年）。
 *   夫は死亡の当時55歳以上で、60歳から
 * - 遺族基礎年金: 65歳になる前の死亡か、受給資格期間25年以上
 */
export function survivorBasis(
  ctx: Ctx,
  Y: string,
  d: { readonly deceased: string; readonly death: MonthIndex },
  members: readonly MemberInput[],
  relations: readonly RelationInput[],
): SurvivorBasis | null {
  const P = SURVIVOR_BASIS_PARAMS;
  const { base, end } = ctx.time;
  const { deceased, death } = d;
  const me = members.find((m) => m.id === Y);
  const dm = members.find((m) => m.id === deceased);
  if (me === undefined || dm === undefined) return null;
  const isSpouse = spousesAt(ctx, relations, deceased, death).includes(Y);
  const kidsAll = childrenOf(members, relations, deceased).filter((c) => parseYm(c.birth.birthYearMonth) <= addMonths(death, 10));
  const isChild = kidsAll.some((c) => c.id === Y);
  if (!isSpouse && !isChild) return null;
  const spouseNow = spousesAt(ctx, relations, deceased, death)[0];
  const m0 = death < base ? base : death;
  const at0 = ctx.at(m0);
  // 配偶者がいるとき、子が受け取るのは、配偶者が遺族厚生年金の受給権の無い夫（死亡の当時55歳未満）のときの遺族厚生年金だけ（0170）
  let basicSuspended = false;
  if (isChild && spouseNow !== undefined) {
    const sm = members.find((m) => m.id === spouseNow);
    if (sm === undefined || sm.sex === "female" || death >= ageMonth(ctx, m0, P.husbandAge, spouseNow)) return null;
    basicSuspended = true;
  }
  const childUntil = new Map(kidsAll.map((c) => [c.id, ageMonth(ctx, m0, P.childAge, c.id)]));
  if (isChild) {
    const eldest = [...kidsAll].filter((c) => (childUntil.get(c.id) as MonthIndex) > death).sort((a, b) => (a.birth.birthYearMonth < b.birth.birthYearMonth ? -1 : 1))[0];
    if (eldest === undefined || eldest.id !== Y) return null;
  }
  const rec = ctx.call<RecordOutput>("pension.record", { member: deceased });
  // 加入の月は死亡の月の前の月まで（死亡の翌日に資格を失い、被保険者期間は資格を失った月の前の月まで。0171。万一の重ねでは死亡の月は
  // もともと加入なし。亡くならない世界で「この月に亡くなったら」を見るときも同じに数える）
  const recMonths = rec.months.filter((x) => parseYm(x.month) < death);
  const futureCount = rec.months.filter((x) => x.basic || x.employee).length;
  const qualifying = rec.qualifyingMonths - futureCount + recMonths.filter((x) => x.basic || x.employee).length;
  const empMonths = rec.employeeMonths + recMonths.filter((x) => x.employee).length;
  // 短期要件（死亡の当時に厚生年金の被保険者）: 死亡の月の記録が厚生年金（亡くならない世界）か、前の月が厚生年金で、死亡の月も同じ勤め先の
  // 期間にいる（万一の重ねでは死亡の月は資格を失って記録に入らない。socialInsurance.employeeStatus。0171）
  const employeeAt = (m: MonthIndex) => rec.months.some((x) => parseYm(x.month) === m && x.employee);
  const status = (m: MonthIndex) => ctx.callMonths<EmployeeStatusMonth>("socialInsurance.employeeStatus", { member: deceased }, "months", m, m)[0];
  const shortTerm =
    employeeAt(death) || (employeeAt(addMonths(death, -1)) && (status(death)?.employer ?? null) !== null && status(death)?.employer === status(addMonths(death, -1))?.employer);
  // 加入月数を入れていない見込額だけ・受給中の記録は、受給資格期間25年以上とみなし、老齢厚生年金の額があれば厚生年金の加入があるとみなす（0276）
  const qualOk = qualifying >= (at0.paramCount(P.qual) ?? 300);
  const longOk = qualOk || longTermAssumed(rec, "qualifying");
  const empAssumed = empMonths === 0 && longTermAssumed(rec, "employee");
  const employeeOk = (empMonths > 0 || empAssumed) && (shortTerm || longOk);
  if ((!qualOk && longOk && !shortTerm) || (empAssumed && employeeOk)) noticeLongTermAssumed(ctx, deceased);
  const basicOk = longOk || death < ageMonth(ctx, m0, P.start, deceased);
  const kidsAt = (m: MonthIndex) => kidsAll.filter((c) => parseYm(c.birth.birthYearMonth) <= m && m <= (childUntil.get(c.id) as MonthIndex));
  const kidsAtDeath = kidsAt(addMonths(death, 1)).length > 0;
  const lastKid = kidsAll.length === 0 ? death : kidsAll.reduce((mx, c) => ((childUntil.get(c.id) as MonthIndex) > mx ? (childUntil.get(c.id) as MonthIndex) : mx), death);
  const ageAt = (id: string, years: string) => ageMonth(ctx, m0, years, id);
  const female = me.sex === "female";
  let empFrom: MonthIndex = addMonths(death, 1);
  let empUntil: MonthIndex | null = null;
  let spouseEmployeeRight = isSpouse && employeeOk;
  if (isSpouse && employeeOk) {
    if (female) {
      if (!kidsAtDeath && death < ageAt(Y, P.youngAge)) empUntil = addMonths(death, at0.paramCount(P.youngMonths) ?? 60);
    } else if (death < ageAt(Y, P.husbandAge)) {
      empFrom = addMonths(end, 1);
      spouseEmployeeRight = false;
    } else {
      const from60 = ageAt(Y, P.husbandFrom);
      if (from60 > empFrom) empFrom = from60;
    }
  }
  return {
    deceased,
    death,
    me,
    isSpouse,
    isChild,
    kidsAll,
    childUntil,
    m0,
    rec,
    recMonths,
    empMonths,
    shortTerm,
    longOk,
    employeeOk,
    basicOk,
    kidsAtDeath,
    lastKid,
    empFrom,
    empUntil,
    spouseEmployeeRight,
    ...(basicSuspended ? { basicSuspended } : {}),
  };
}
