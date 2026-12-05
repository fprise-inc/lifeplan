// 部品が共通に使う小さな関数（公式SDK）。年齢の値（unit: years）の切り替えの月・年度・働き方の種類
import { EngineError } from "../errors.ts";
import type { Ctx } from "../registry/ctx.ts";
import type { BuildingStructure, EmploymentPeriodInput, Flow, MemberInput, RealEstatePropertyInput, RealEstateValuationSetting, ReturnStageInput } from "../engine/types.ts";
import { numTable } from "../engine/numTable.ts";
import { RATE_ONE, RATE_ZERO, type Rate } from "../money/rate.ts";
import { addYen, yen, type Yen } from "../money/yen.ts";
import type { AgeSwitch } from "../time/ageSwitch.ts";
import { addMonths, formatYm, monthIndex, monthOf, parseYm, yearOf, type MonthIndex } from "../time/month.ts";
import { stageAt, stageSteps, type StageStep } from "./stages.ts";
import type { HealthStatusMonth } from "./contracts.ts";

/** 年齢の値（unit: years）と、その値の ageSwitch（0003 の4）で決まる月。値は at の月の値を使う */
export function ageMonth(ctx: Ctx, at: MonthIndex, id: string, member: string): MonthIndex {
  const m = ctx.at(at);
  const sel = m.param(id);
  const years = m.paramCount(id);
  if (years === null || sel.def.ageSwitch === null) throw new EngineError("E_PARAM_KIND", [id]);
  return ctx.time.ageSwitch(member, { years }, sel.def.ageSwitch as AgeSwitch);
}

/** その月の属する年度（4月始まり） */
export function fiscalYearOf(m: MonthIndex): number {
  return monthOf(m) >= 4 ? yearOf(m) : yearOf(m) - 1;
}

/**
 * その月に払っている住民税の年度（6月から翌年5月。前年の所得に対する年度分。0003 の2）。計算基準月のこの年度が、計算が住民税を求める
 * 最初の年度（plan.memberFlows）。それより前の年度の住民税で決まる判定（修学支援・保育料・年金生活者支援給付金）は、この年度の住民税で行う
 * （前の年度の所得の年の制度の値は制度データに無いことがある。0007 の追記: 最初の行より前の日は値が無い）
 */
export function residentTaxYearOf(m: MonthIndex): number {
  return monthOf(m) >= 6 ? yearOf(m) : yearOf(m) - 1;
}

/** 年度の最初の月（4月）と最後の月（翌年3月） */
export function fiscalYearStart(fy: number): MonthIndex {
  return monthIndex(fy, 4);
}

export function fiscalYearEnd(fy: number): MonthIndex {
  return monthIndex(fy + 1, 3);
}

/** 給与の出る働き方（会社員・契約・パート・公務員） */
export const EMPLOYEE_TYPES: ReadonlySet<string> = new Set(["regular", "contract", "partTime", "civilServant", "executive"]);

/** 勤め先の健康保険（被用者保険） */
export const EMPLOYER_HEALTH_KINDS: ReadonlySet<string> = new Set(["kyokaikenpo", "union", "mutualAid"]);

/** 厚生年金の種別 */
export const EMPLOYEE_PENSION_KINDS: ReadonlySet<string> = new Set(["employee1", "employee2", "employee3", "employee4"]);

/**
 * 市町村・広域連合が集める保険料（国民健康保険・後期高齢者医療・介護保険の第1号）の年度の納期（PR の提案の既定）。
 * 年金から差し引く（特別徴収）ときは 4・6・8・10・12・2月の6回、それ以外（普通徴収）は 6月〜翌年3月の10回。端数は最初の納期。
 * 年度の途中で資格を得た年度（joined: 資格を得た月。年度の4月より後。介護保険の第1号・後期高齢者医療は4月も含む）は、資格を得た月より後の
 * 普通徴収の納期だけに分ける（加入の届出の翌月ごろに通知書が届き、加入した月の翌月以後の納期で納める。年金からの差し引きは、その年度は
 * まだ始まらない）。後の納期が無い（3月に資格を得た）ときは、資格を得た月の翌月（翌年度の4月）にまとめる。納期は市町村ごとに違う（0003 の追記）
 */
export function installmentMonths(fy: number, special: boolean, joined?: MonthIndex): MonthIndex[] {
  const regular = [6, 7, 8, 9, 10, 11, 12, 13, 14, 15].map((k) => (k <= 12 ? monthIndex(fy, k) : monthIndex(fy + 1, k - 12)));
  if (joined !== undefined && joined >= fiscalYearStart(fy) && joined <= fiscalYearEnd(fy)) {
    const after = regular.filter((m) => m > joined);
    return after.length > 0 ? after : [addMonths(joined, 1)];
  }
  if (special) return [monthIndex(fy, 4), monthIndex(fy, 6), monthIndex(fy, 8), monthIndex(fy, 10), monthIndex(fy, 12), monthIndex(fy + 1, 2)];
  return regular;
}

/**
 * 国民健康保険・後期高齢者医療の均等割・平等割の軽減（7割・5割・2割）の割合。判定の所得（世帯主と被保険者の総所得金額等の合計）が
 * 基準額＋給与・年金の所得者の数に応じた額以下なら7割、＋被保険者1人あたりの額×人数以下なら5割・2割（値は prefix の制度データ）
 */
export function reductionRatio(ctx: Ctx, at: MonthIndex, prefix: string, judged: Yen, earners: number, insured: number, seventyId?: string): Rate {
  const m = ctx.at(at);
  const y = (id: string) => m.paramYen(`${prefix}.reduction.${id}`) ?? yen(0);
  const r = (id: string) => m.paramRate(`${prefix}.reduction.${id}`) ?? RATE_ZERO;
  const base = y("base");
  const full = base + m.money.mulRatio(y("perEarner"), Math.max(earners - 1, 0), 1, "conv.exact");
  if (judged <= full) return seventyId !== undefined && m.has(seventyId) ? (m.paramRate(seventyId) ?? RATE_ZERO) : r("ratioSeventy");
  if (judged <= base + m.money.mulRatio(y("halfPerInsured"), insured, 1, "conv.exact")) return r("ratioHalf");
  if (judged <= base + m.money.mulRatio(y("twentyPerInsured"), insured, 1, "conv.exact")) return r("ratioTwenty");
  return RATE_ZERO;
}

/** 年度の保険料の行ごとの年額を納期に分けたお金の動き（端数は最初の納期。joined は年度の途中で資格を得た月。installmentMonths） */
export function installmentFlows(
  ctx: Ctx,
  fy: number,
  special: boolean,
  member: string,
  parts: readonly { readonly row: string; readonly amount: Yen; readonly formula: string }[],
  joined?: MonthIndex,
): Flow[] {
  const months = installmentMonths(fy, special, joined);
  const out: Flow[] = [];
  for (const p of parts) {
    if (p.amount <= 0) continue;
    const shares = ctx.money.allocate(p.amount, months.map(() => 1), "conv.premium.installment", "first");
    months.forEach((m, i) => {
      const a = shares[i] as Yen;
      if (a > 0) out.push({ row: p.row, ym: formatYm(m), amount: a, accrualYear: fy, member, formula: p.formula });
    });
  }
  return out;
}

/** 世帯の入力の保険料の上書き（決定通知書の年額）。無ければ null */
export function assessedPremium(
  list: readonly { readonly member: string; readonly kind: string; readonly fiscalYear: number; readonly amount: { readonly state: string } }[],
  kind: string,
  member: string,
  fy: number,
): (typeof list)[number] | undefined {
  return list.find((a) => a.kind === kind && a.member === member && a.fiscalYear === fy);
}

/** 世帯の入力の料率の上書きのうち、その年度に効く最後のもの */
export function rateOverride<T extends { readonly kind: string; readonly fromFiscalYear?: number }>(list: readonly T[], kind: string, fy: number): T | undefined {
  let best: T | undefined;
  for (const r of list) {
    if (r.kind !== kind || (r.fromFiscalYear ?? 0) > fy) continue;
    if (best === undefined || (best.fromFiscalYear ?? 0) <= (r.fromFiscalYear ?? 0)) best = r;
  }
  return best;
}

/**
 * 収入の見込み（被扶養者・第3号の認定。その月からの1年）を数える12か月（"YYYY-MM"）。表の外の月（表の最後の月 end より後）は、
 * その1年前の月に置き換える（表の外の収入は計算しないので、0 にすると表の終わりに近い月だけ収入が少なく見え、表の長さで判定が変わる。
 * 0003 の追記）。事業所得の年額も、表の外の年は表の最後の年の額を使う（prospectiveYear）
 */
export function prospectiveMonths(m: MonthIndex, end: MonthIndex): string[] {
  return Array.from({ length: 12 }, (_, k) => {
    const x = (m + k) as MonthIndex;
    return formatYm(x > end ? ((x - 12) as MonthIndex) : x);
  });
}

/** 収入の見込みに使う年（表の外の年は表の最後の年。prospectiveMonths と同じ考え） */
export function prospectiveYear(y: number, end: MonthIndex): number {
  return y > yearOf(end) ? yearOf(end) : y;
}

/** 後期高齢者医療に入る年齢の値ID（socialInsurance.healthStatus と同じ）。healthStatusInFiscalYear を使う部品は params に書く */
export const LATE_ELDERLY_AGE = "socialInsurance.health.lateElderlyAge";

/**
 * その年度（4月〜翌年3月）の月ごとの健康保険の種類（socialInsurance.healthStatus）。年度の保険料（国民健康保険・後期高齢者医療）は
 * 年度の加入の月数で決まるので、表の最後の年の年度の、表の外の月（翌年1〜3月）も数える（0003 の追記: 表の長さで、ある年の額を変えない）。
 * 表の外の月は、表の最後の月の種類が続くとみなす。ただし世帯を離れる月からは none、75歳（後期高齢者医療に入る年齢）の月からは
 * lateElderly（どちらも入力と年齢だけで決まる）。使う部品は reads に member.leaves、params に LATE_ELDERLY_AGE を書く
 */
export function healthStatusInFiscalYear(ctx: Ctx, member: string, fy: number): readonly HealthStatusMonth[] {
  const last = fiscalYearEnd(fy);
  const got = ctx.callMonths<HealthStatusMonth>("socialInsurance.healthStatus", { member }, "months", fiscalYearStart(fy), last);
  const end = ctx.time.end;
  if (last <= end) return got;
  const tail = got.find((x) => parseYm(x.month) === end);
  if (tail === undefined) return got;
  const me = ctx.get<MemberInput>("member", member);
  const leaves = me.leaves === null ? null : ctx.time.resolve(me.leaves);
  const late = ageMonth(ctx, ctx.time.base, LATE_ELDERLY_AGE, member);
  const out = [...got];
  for (let m = (end + 1) as MonthIndex; m <= last; m = (m + 1) as MonthIndex) {
    const month = formatYm(m);
    if (leaves !== null && m >= leaves) out.push({ month, kind: "none" });
    else if (tail.kind !== "none" && m >= late) out.push({ month, kind: "lateElderly" });
    else out.push({ ...tail, month });
  }
  return out;
}

/** 年金から保険料・住民税を差し引く（特別徴収）年金の年額の下限の値ID。読む部品は params と requires（pension.oldAge）に書く */
export const PENSION_SPECIAL_MINIMUM = "socialInsurance.specialCollection.minimumPension";

/**
 * その年度（4月〜翌年3月）に払う年金が、特別徴収の下限（年18万円）以上か。下限は valuesFy の年度の値（計算基準月の年度より前の年度を、
 * 計算基準月の年度の制度の値で計算する保険料の部品のため。省略はその年度）
 */
export function pensionSpecial(ctx: Ctx, member: string, fy: number, valuesFy: number = fy): boolean {
  const min = ctx.at(fiscalYearStart(valuesFy)).paramYen(PENSION_SPECIAL_MINIMUM);
  if (min === null) return false;
  let s = 0;
  // その年度の支払いだけを読む（ほかの年度の年金が変わっても、呼んだ部品を計算し直さない）
  const payments = ctx.callMonths<{ ym: string; amount: Yen }>("pension.oldAge", { member }, "payments", fiscalYearStart(fy), fiscalYearEnd(fy));
  for (const p of payments) s += p.amount;
  // 表の最後の年の年度は、翌年2月の支払いが表の外にある。表の最後の月（12月）の支払いと同じ額とみなして足す（0003 の追記: 表の長さで、
  // ある年の判定を変えない）
  const end = ctx.time.end;
  if (fiscalYearEnd(fy) > end) {
    const lastYm = formatYm(end);
    for (const p of payments) if (p.ym === lastYm) s += p.amount;
  }
  return s >= min;
}

/**
 * 支払月（ym）の昇順に並んだ配列から、from〜to（"YYYY-MM"。両端を含む）の支払いだけを取り出す（二分探索）。
 * 全期間の配列を年ごと・年度ごとに何度も見る部品が、そのたびに全体をなめないようにする
 */
export function paymentsIn<T extends { readonly ym: string }>(xs: readonly T[], from: string, to: string): readonly T[] {
  const bound = (key: string, strict: boolean): number => {
    let lo = 0;
    let hi = xs.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const m = (xs[mid] as T).ym;
      if (strict ? m <= key : m < key) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  return xs.slice(bound(from, false), bound(to, true));
}

/** その年（1〜12月）の支払い（paymentsIn の暦年の形） */
export function paymentsInYear<T extends { readonly ym: string }>(xs: readonly T[], year: number): readonly T[] {
  return paymentsIn(xs, formatYm(monthIndex(year, 1)), formatYm(monthIndex(year, 12)));
}

/** お金の動きを、支払月の暦年ごとに足した額（年の昇順）。被用者保険・国民年金の保険料の部品が出力に添える（社会保険料控除のため） */
export function paidByYear(flows: readonly Flow[]): { year: number; amount: Yen }[] {
  // 数の鍵の表で足す（Map より速い。0005 の追記（2026-10-10））。最後に年の昇順に並べる
  const sums = numTable<number>();
  const years: number[] = [];
  for (const f of flows) {
    const y = yearOf(parseYm(f.ym));
    const cur = sums[y];
    if (cur === undefined) years.push(y);
    sums[y] = (cur ?? 0) + f.amount;
  }
  return years.sort((a, b) => a - b).map((year) => ({ year, amount: yen(sums[year] as number) }));
}

/** paidByYear の形の列から、その年の額（無ければ 0。年の昇順なので二分探索） */
export function amountInYear(rows: readonly { readonly year: number; readonly amount: Yen }[], year: number): Yen {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const r = rows[mid] as { year: number; amount: Yen };
    if (r.year === year) return r.amount;
    if (r.year < year) lo = mid + 1;
    else hi = mid;
  }
  return yen(0);
}

/** 月の昇順に並んだ配列から、from〜to（"YYYY-MM"。両端を含む）の月だけを取り出す（二分探索） */
export function monthsIn<T extends { readonly month: string }>(xs: readonly T[], from: string, to: string): readonly T[] {
  const bound = (key: string, strict: boolean): number => {
    let lo = 0;
    let hi = xs.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const m = (xs[mid] as T).month;
      if (strict ? m <= key : m < key) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  return xs.slice(bound(from, false), bound(to, true));
}

/**
 * 0003 の3・5: 器1つの1年の運用益。期首残高×年利＋その年の収支×年利×1/2（midYear）を、(期首残高×2＋収支)×年利×月数÷12÷2 の
 * 分数のまま1回で丸める（conv.investment.return）。beginning は収支を期首に、end は期末に動いたとみなす。months は初年度の残りの月数
 */
export function annualReturn(ctx: Ctx, opening: Yen, net: Yen, r: Rate, months: number): Yen {
  const f = ctx.rate.fraction(r);
  const timing = ctx.conventions.investmentTiming;
  const [amount, half] = timing === "midYear" ? [yen(opening + opening + net), 2n] : timing === "beginning" ? [yen(opening + net), 1n] : [opening, 1n];
  return ctx.money.mulRatio(amount, f.num * BigInt(months), f.den * 12n * half, "conv.investment.return");
}

/** 預金・外貨預金の既定の資産クラス（assetMix を省略したとき） */
const CASH_KINDS: Readonly<Record<string, string>> = { deposit: "cash.deposit", fxDeposit: "cash.foreign", realEstate: "realEstate" };
/** 預金の利回り（assumptions.depositReturn）を代わりに使う資産クラス（預金・外貨預金。資産配分の現金も同じ） */
const DEPOSIT_CLASSES: ReadonlySet<string> = new Set(["cash.deposit", "cash.foreign"]);
/** 器の利回りも資産の配分も無いときの利回りを0にする器（暗号資産。0122） */
const ZERO_DEFAULT_KINDS: ReadonlySet<string> = new Set(["cryptoAsset"]);
/** 運用する器（資産配分・利回りの書き換え（returnShifts）を当てる。まとめた金融資産の器を含む。0026） */
export const INVEST_KINDS: ReadonlySet<string> = new Set(["taxable", "nisa", "childNisa", "juniorNisa", "legacyNisa", "ideco", "corporateDc", "esop", "pooled"]);

/** 資産クラスの配分（fee は資産の種類ごとの信託報酬。資産配分の入れ方で写したときだけある。0252） */
type Mix = readonly { readonly assetClass: string; readonly share: string; readonly fee?: string }[];

/** 器の利回りの決め方（器の利回りか資産の配分。段階の1段もこの形） */
interface ReturnSpec {
  readonly assetMix?: Mix;
  readonly expectedReturn?: string;
}

interface ReturnAccount extends ReturnSpec {
  readonly kind: string;
  readonly fee?: string;
  /** 利回りの段階（0040） */
  readonly returnStages?: readonly ReturnStageInput[];
  /** 利回りの例外の年（0040） */
  readonly returnExceptions?: readonly { readonly year: number; readonly expectedReturn: string }[];
}

/** 利回りの段階を月に解いた並び（段の値は器の利回りか資産の配分のどちらか一方） */
function returnSteps(ctx: Ctx, account: ReturnAccount): StageStep<ReturnSpec>[] {
  return stageSteps(ctx, account.returnStages, (s): ReturnSpec => (s.assetMix !== undefined ? { assetMix: s.assetMix } : { expectedReturn: s.expectedReturn ?? "0" }));
}

/** 器の決め方 spec のその年の利回り（器の運用の費用・利回りの書き換えの前。配分の行の信託報酬〔0252〕は引いた後）。リバランスしない配分のずれは driftFrom の年から数える */
function specRate(ctx: Ctx, kind: string, spec: ReturnSpec, year: number, driftFrom: number): Rate {
  const classRate = (cls: string, y: number): Rate => {
    // 前提に無い資産クラスの代わり: 不動産は0、預金・外貨預金は預金の利回り（省略は運用利回り。前の版の要求は今までどおり）、ほかは運用利回り
    const fallback = cls === "realEstate" ? RATE_ZERO : DEPOSIT_CLASSES.has(cls) ? ctx.assumption("depositReturn", y, ctx.assumption("investmentReturn", y)) : ctx.assumption("investmentReturn", y);
    return ctx.assumptionIn("assetReturns", cls, y, fallback) ?? fallback;
  };
  const mix = spec.assetMix;
  if (spec.expectedReturn !== undefined) return ctx.rate.of(spec.expectedReturn);
  if (mix === undefined || mix.length === 0) {
    // 暗号資産は、器の利回りも資産の配分も無ければ0（根拠を示せる見込みの利回りが無い。0122）
    if (ZERO_DEFAULT_KINDS.has(kind)) return RATE_ZERO;
    const cls = CASH_KINDS[kind];
    return cls === undefined ? ctx.assumption("investmentReturn", year) : classRate(cls, year);
  }
  // 資産の種類ごとの信託報酬（0252）: 行ごとの利回りから引いてから、割合でならす（＝割合でならした信託報酬を引く）
  const netRate = (m: Mix[number], y: number): Rate => (m.fee === undefined ? classRate(m.assetClass, y) : ctx.rate.sub(classRate(m.assetClass, y), ctx.rate.of(m.fee)));
  if (mix.length === 1) return netRate(mix[0] as Mix[number], year);
  const setting = INVEST_KINDS.has(kind) ? ctx.setting<{ method?: string; allocation?: { rebalance?: boolean } }>("investment") : undefined;
  const drift = setting?.method === "allocation" && setting.allocation?.rebalance === false;
  // 重み＝割合（リバランスしないときは×driftFrom の年からの増え方 Π(1＋その年の利回り)）。割合の合計が100%でなくても、合計で割って
  // 按分する（1行だけなら割合にかかわらずその資産クラス。合計が0なら資産の配分が無いのと同じ。0177）
  const weights = mix.map((m) => {
    let w = ctx.rate.of(m.share);
    if (drift) for (let y = driftFrom; y < year; y++) w = ctx.rate.mul(w, ctx.rate.add(RATE_ONE, netRate(m, y)));
    return w;
  });
  let total = RATE_ZERO;
  for (const w of weights) total = ctx.rate.add(total, w);
  if (ctx.rate.compare(total, RATE_ZERO) <= 0) return specRate(ctx, kind, { ...spec, assetMix: [] }, year, driftFrom);
  let r = RATE_ZERO;
  mix.forEach((m, i) => {
    r = ctx.rate.add(r, ctx.rate.mul(netRate(m, year), ctx.rate.div(weights[i] as Rate, total)));
  });
  return r;
}

/**
 * 器のその年の利回り: 資産クラスの配分（assetMix）×前提の資産クラスごとの利回り（assumptions.assetReturns）。
 * 前提に無い資産クラスは運用利回り（assumptions.investmentReturn）、ただし不動産は0、預金・外貨預金（cash.deposit・cash.foreign）は預金の利回り
 * （assumptions.depositReturn。省略は運用利回り）。assetMix を省略した器は、預金・外貨預金・不動産はその資産クラス、暗号資産は0（0122）、
 * ほかは運用利回り。部品の reads に assumptions.investmentReturn・assumptions.depositReturn・assumptions.assetReturns が要る。
 * 0026: FP が入れた器の利回り（expectedReturn）があればそれを使う。運用の費用（fee）を引く。配分の行に資産の種類ごとの信託報酬（fee。0252）が
 * あれば、行の利回りから引いてから割合でならす（リバランスしないときのずれの重みも、行の信託報酬を引いた後の利回りで数える）。資産配分の入れ方でリバランスしないときは、
 * 資産クラスごとの増え方で割合がずれる（計算基準年からの資産クラスの増え方で重みを付け直す）。運用する器には利回りの書き換え（returnShifts）を当てる。
 * reads に assumptions.investment と assumptions.returnShifts も要る
 * 0040: 利回りの段階（returnStages）があれば、その年の12月の段（器の利回りか資産の配分。段より前の年は器の欄）を使い、リバランスしない
 * 配分のずれは段の始まりの年から数え直す。少しずつ移す途中の年は、前後の段のその年の利回りを進んだ年数で按分する（今＋(次−今)×j÷n）。
 * 利回りの例外の年（returnExceptions）は、その年だけ書いた利回りにする。どちらも運用の費用と利回りの書き換えはその後に当てる。
 * 段階・例外を読むには reads に account.returnStages・account.returnExceptions が要る
 */
export function accountReturnRate(ctx: Ctx, account: ReturnAccount, year: number): Rate {
  const baseYear = yearOf(ctx.time.base);
  let exception: string | undefined;
  for (const e of account.returnExceptions ?? []) if (e.year === year) exception = e.expectedReturn;
  let r: Rate;
  if (exception !== undefined) r = ctx.rate.of(exception);
  else if (account.returnStages === undefined || account.returnStages.length === 0) r = specRate(ctx, account.kind, account, year, baseYear);
  else {
    const steps = returnSteps(ctx, account);
    const hit = stageAt(steps, monthIndex(year, 12));
    if (hit.v === null) r = specRate(ctx, account.kind, account, year, baseYear);
    else {
      const from = Math.max(baseYear, yearOf((steps[hit.k] as StageStep<ReturnSpec>).m));
      r = specRate(ctx, account.kind, hit.v, year, from);
      if (hit.toward !== null) {
        const { v, j, n } = hit.toward;
        const next = specRate(ctx, account.kind, v, year, from);
        r = ctx.rate.add(r, ctx.rate.div(ctx.rate.mul(ctx.rate.sub(next, r), ctx.rate.of(String(j))), ctx.rate.of(String(n))));
      }
    }
  }
  if (account.fee !== undefined) r = ctx.rate.sub(r, ctx.rate.of(account.fee));
  if (INVEST_KINDS.has(account.kind)) {
    for (const s of ctx.setting<readonly { from: number; to?: number; add?: string; cap?: string }[]>("returnShifts") ?? []) {
      if (year < s.from || (s.to !== undefined && year > s.to)) continue;
      if (s.add !== undefined) r = ctx.rate.add(r, ctx.rate.of(s.add));
      if (s.cap !== undefined && ctx.rate.compare(r, ctx.rate.of(s.cap)) > 0) r = ctx.rate.of(s.cap);
    }
  }
  return r;
}

/** 器のその年の資産の配分（0040: 利回りの段階があれば、その年の12月の段の配分。器の利回りの段なら配分なし） */
export function accountMixAt(ctx: Ctx, account: ReturnAccount, year: number): Mix | undefined {
  if (account.returnStages === undefined || account.returnStages.length === 0) return account.assetMix;
  const hit = stageAt(returnSteps(ctx, account), monthIndex(year, 12));
  return hit.v === null ? account.assetMix : hit.v.assetMix;
}

/**
 * 時価の下落（前提 marketShocks の1件）で下げる割合（0026）。資産クラス（assetClasses）を書いた下落は、器の資産の配分のうち、その資産クラスの
 * 割合の合計だけ下げる（配分の無い運用の器は全体、運用でない器（預金など）は下げない＝null）。書いていない下落は全体（1）
 */
export function shockShare(ctx: Ctx, account: { readonly kind: string; readonly assetMix?: readonly { readonly assetClass: string; readonly share: string }[] }, classes: readonly string[] | undefined): Rate | null {
  if (classes === undefined) return RATE_ONE;
  const mix = account.assetMix;
  if (mix === undefined || mix.length === 0) return INVEST_KINDS.has(account.kind) ? RATE_ONE : null;
  // 割合は合計で割って按分する（利回りの資産の配分と同じ。0177）。合計が0なら資産の配分が無いのと同じ
  let s = RATE_ZERO;
  let total = RATE_ZERO;
  for (const m of mix) {
    total = ctx.rate.add(total, ctx.rate.of(m.share));
    if (classes.includes(m.assetClass)) s = ctx.rate.add(s, ctx.rate.of(m.share));
  }
  if (ctx.rate.compare(total, RATE_ZERO) <= 0) return INVEST_KINDS.has(account.kind) ? RATE_ONE : null;
  const share = ctx.rate.div(s, total);
  return ctx.rate.compare(share, RATE_ZERO) > 0 ? share : null;
}

/**
 * 計算基準年の価格で入れた額を、年ごとに伸ばした額（その年の額）。伸び方は物価上昇率（前提 inflation。教育費は educationInflation が
 * あればそれ）・固定の率・伸ばさないのどれか。fromYear の額が amount で、翌年からその年の率で伸ばす（1年ごとに円未満切り捨て。conv.expense.growth）。
 * 部品のマニフェストの reads に assumptions.inflation（教育費は assumptions.educationInflation も）が要る
 */
export function grownByYear(
  ctx: Ctx,
  amount: Yen,
  growth: { readonly kind: "inflation" | "rate" | "none"; readonly rate?: string } | undefined,
  fromYear: number,
  toYear: number,
  series: "inflation" | "educationInflation" = "inflation",
): Map<number, Yen> {
  const out = new Map<number, Yen>();
  const kind = growth?.kind ?? "inflation";
  const fixed = kind === "rate" ? ctx.rate.of(growth?.rate ?? "0") : RATE_ZERO;
  let v = amount;
  for (let y = fromYear; y <= toYear; y++) {
    if (y > fromYear && kind !== "none") {
      const r =
        kind === "rate"
          ? fixed
          : series === "educationInflation"
            ? ctx.assumption("educationInflation", y, ctx.assumption("inflation", y, RATE_ZERO))
            : ctx.assumption("inflation", y, RATE_ZERO);
      if (ctx.rate.compare(r, RATE_ZERO) !== 0) v = yen(v + ctx.money.mulRate(v, r, "conv.expense.growth"));
    }
    out.set(y, v);
  }
  return out;
}

/** 年額を12か月に分けた額（端数は最初の月。conv.expense.share）。月額 × 12 の年額なら各月は同じ */
export function monthlyParts(ctx: Ctx, annual: Yen): Yen[] {
  return ctx.money.allocate(annual, [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1], "conv.expense.share", "first");
}

/**
 * 年金の支払い（偶数月に前2か月分）。months は月ごとの年額（その月に支給される額の12倍）。各支払いは2か月分の年額の合計÷12 の1円未満を
 * roundingId で丸め、3月から翌年2月までの丸めの残りの合計（1円未満は丸める）を2月の支払い（無ければその期間の最後の支払い）に足す
 * （国民年金法18条の2。pension.oldAge と同じ決まり。遺族年金・障害年金の部品が使う）
 */
export function evenMonthPayments(ctx: Ctx, months: readonly { readonly month: string; readonly amount: Yen }[], roundingId: string): { ym: string; amount: Yen; accrualYear: number }[] {
  const pays = new Map<string, { sum: number; accrual: number }>();
  for (const x of months) {
    if (x.amount <= 0) continue;
    const m = parseYm(x.month);
    const paid = formatYm(addMonthsLocal(m, monthOf(m) % 2 === 1 ? 1 : 2));
    const cur = pays.get(paid) ?? { sum: 0, accrual: yearOf(m) };
    cur.sum += x.amount;
    pays.set(paid, cur);
  }
  const remainder = new Map<number, number>();
  const lastOf = new Map<number, string>();
  const list: { ym: string; amount: Yen; accrualYear: number }[] = [];
  for (const [ym, v] of [...pays.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const pm = parseYm(ym);
    const period = monthOf(pm) >= 3 ? yearOf(pm) : yearOf(pm) - 1;
    const amount = ctx.at(pm).money.divInt(yen(v.sum), 12, roundingId);
    remainder.set(period, (remainder.get(period) ?? 0) + (v.sum - ctx.money.mulRatio(amount, 12, 1, "conv.exact")));
    lastOf.set(period, ym);
    list.push({ ym, amount, accrualYear: v.accrual });
  }
  // 支払月 → 並びの位置（支払月は1つずつ。並びを毎回たどらない）
  const indexOf = new Map<string, number>();
  for (let i = 0; i < list.length; i++) indexOf.set((list[i] as { ym: string }).ym, i);
  for (const [period, rem] of remainder) {
    const add = ctx.at(monthIndex(period + 1, 2)).money.divInt(yen(rem), 12, roundingId);
    if (add <= 0) continue;
    const feb = formatYm(monthIndex(period + 1, 2));
    const last = lastOf.get(period);
    const k = indexOf.get(feb) ?? (last === undefined ? undefined : indexOf.get(last));
    if (k !== undefined) list[k] = { ...(list[k] as { ym: string; amount: Yen; accrualYear: number }), amount: yen((list[k] as { amount: Yen }).amount + add) };
  }
  return list.filter((p) => p.amount > 0);
}

const addMonthsLocal = (m: MonthIndex, k: number): MonthIndex => (m + k) as MonthIndex;

/**
 * その年の中途に万一の想定（死亡）で亡くなった構成員の死亡の月（その年に亡くならなければ null）。
 * 控除対象配偶者・扶養親族などに当たるかは12月31日の現況で判定するが、その時までに亡くなった人は死亡の時の現況で判定する
 * （所得税法85条3項ただし書・地方税法314条の2第8項）。呼ぶ部品は requires に contingency.event を書く
 */
export function deathMonthIn(ctx: Ctx, member: string, year: number): MonthIndex | null {
  const m = deathMonthOf(ctx, member);
  return m !== null && yearOf(m) === year ? m : null;
}

/** 万一の想定（死亡）で亡くなる構成員の死亡の月（亡くならなければ null）。呼ぶ部品は requires に contingency.event を書く */
export function deathMonthOf(ctx: Ctx, member: string): MonthIndex | null {
  const ev = ctx.call<{ event: { kind: string; month: string } | null }>("contingency.event", { member }).event;
  return ev === null || ev.kind !== "death" ? null : parseYm(ev.month);
}

/**
 * 社会保険（健康保険・国民健康保険・後期高齢者医療・介護保険・厚生年金・国民年金）の資格が無い最初の月（0171）。世帯から離れる月（leaves）と、
 * 万一の想定で亡くなる月の早い方。死亡の翌日に資格を失い、保険料は資格を失った日の属する月の前月までなので、亡くなった月の分はかからず、
 * その月から加入なしとみなす（国民健康保険法8条・高齢者医療確保法53条・介護保険法11条・健康保険法36条・国民年金法9条1号。月末の死亡も
 * 同じ扱いの近似）。どちらも無ければ null。呼ぶ部品は reads に member.leaves、requires に contingency.event を書く
 */
export function insuranceEndMonth(ctx: Ctx, member: { readonly id: string; readonly leaves: unknown }): MonthIndex | null {
  const leaves = member.leaves === null || member.leaves === undefined ? null : ctx.time.resolve(member.leaves as never);
  const death = deathMonthOf(ctx, member.id);
  if (death === null) return leaves;
  return leaves === null || death < leaves ? death : leaves;
}

/**
 * 国民健康保険・後期高齢者医療の軽減の判定の「給与所得者等」（国民健康保険法施行令29条の7第6項1号・附則5条、高齢者医療確保法施行令18条5項1号・
 * 附則3条。0171）: 前の年（year）の給与等の収入金額（賞与を含む）が基準を超える人、または公的年金等の収入金額が基準（その年の12月31日に
 * 65歳以上〔elderly〕は別の基準）を超える人。基準の値が無いときは、収入が少しでもあれば数える（前の近似）。
 * 使う部品は params に EARNER_LIMIT_KEYS の値ID、requires に income.salary・tax.publicPensionIncome を書く
 */
export function isEarner(ctx: Ctx, at: MonthIndex, prefix: string, member: string, year: number, elderly: boolean): boolean {
  const m = ctx.at(at);
  const limit = (key: string): Yen => {
    const id = `${prefix}.reduction.${key}`;
    return m.has(id) ? (m.paramYen(id) ?? yen(0)) : yen(0);
  };
  let salary = 0;
  for (const p of ctx.callMonths<{ readonly ym: string; readonly salary: Yen; readonly bonus: Yen }>("income.salary", { member }, "payments", monthIndex(year, 1), monthIndex(year, 12))) salary += p.salary + p.bonus;
  if (salary > limit("earnerSalaryRevenue")) return true;
  const pension = ctx.call<{ revenue: Yen }>("tax.publicPensionIncome", { member, year }).revenue;
  return pension > limit(elderly ? "earnerPensionRevenueElderly" : "earnerPensionRevenue");
}

/** 給与所得者等の基準の値の名前（`<prefix>.reduction.<名前>`。isEarner を使う部品は params に書く） */
export const EARNER_LIMIT_KEYS = ["earnerSalaryRevenue", "earnerPensionRevenue", "earnerPensionRevenueElderly"] as const;

/**
 * 介護保険の所得の指標（介護保険法施行令22条の2第1項・第4項、22条の2の2。令和6年1月の厚生労働省の事務連絡「介護保険制度における所得指標の
 * 取扱いについて」。0171）: 自己負担割合・高額介護サービス費・第1〜5段階の保険料では、給与所得と公的年金等に係る雑所得から10万円（deduction）を引く。
 * 給与所得は、所得金額調整控除（租税特別措置法41条の3の11。tax.totalIncome の adjustment。子ども等の分と給与・年金の両方がある分）の前の額（所得税法28条2項で計算した額）で数える。
 * - total: 合計所得金額のうち、給与所得と公的年金等の雑所得の合計を、そこから10万円を引いた額（0円が下限）に置き換えた額（自己負担割合の本人の判定）
 * - other: 合計所得金額から公的年金等の雑所得を除いた額（「その他の合計所得金額」）のうち、給与所得を、そこから10万円を引いた額（0円が下限）に
 *   置き換えた額
 * 給与所得も公的年金等の雑所得も無ければ、合計所得金額のまま
 */
export function careIncome(
  inc: { readonly total: Yen; readonly employment: Yen; readonly publicPension?: Yen; readonly adjustment?: Yen },
  deduction: Yen,
): { total: Yen; other: Yen } {
  const pension = inc.publicPension ?? 0;
  const salary = inc.employment + (inc.adjustment ?? 0);
  const rest = inc.total - inc.employment - pension;
  return {
    total: yen(rest + Math.max(0, salary + pension - deduction)),
    other: yen(rest + Math.max(0, salary - deduction)),
  };
}

/** 関係の辺から、月 m に member の配偶者である構成員（from・to は解決した月で比べる） */
export function spousesAt(
  ctx: Ctx,
  relations: readonly { readonly type: string; readonly a?: string; readonly b?: string; readonly from?: unknown; readonly to?: unknown }[],
  member: string,
  m: MonthIndex,
): string[] {
  const out: string[] = [];
  for (const r of relations) {
    if (r.type !== "spouse" || (r.a !== member && r.b !== member)) continue;
    const from = r.from === null || r.from === undefined ? null : ctx.time.resolve(r.from as never);
    const to = r.to === null || r.to === undefined ? null : ctx.time.resolve(r.to as never);
    if ((from !== null && from > m) || (to !== null && to < m)) continue;
    out.push((r.a === member ? r.b : r.a) as string);
  }
  return out;
}

/**
 * 月 m に member が婚姻しているか（配偶者のない者でないか。0156・0169）。tax.survivorStatus の婚姻の状態と同じ順で決める:
 * 1. 配偶者の関係（法律婚・事実婚）がその月にあれば婚姻している
 * 2. その月までに終わった法律婚の関係があれば、婚姻していない（離婚・死別。構成員の欄は使わない）
 * 3. 無ければ構成員の欄 maritalStatus が「婚姻している（別居など）」のときだけ婚姻している（省略は婚姻していない）
 * 呼ぶ部品は reads に member.maritalStatus・relation.type・relation.a・relation.b・relation.marriage・relation.from・relation.to を書く
 */
export function marriedAt(
  ctx: Ctx,
  relations: readonly { readonly type: string; readonly a?: string; readonly b?: string; readonly marriage?: string; readonly from?: unknown; readonly to?: unknown }[],
  member: { readonly id: string; readonly maritalStatus?: string },
  m: MonthIndex,
): boolean {
  if (spousesAt(ctx, relations, member.id, m).length > 0) return true;
  const ended = relations.some(
    (r) =>
      r.type === "spouse" &&
      r.marriage === "legal" &&
      (r.a === member.id || r.b === member.id) &&
      r.to !== null &&
      r.to !== undefined &&
      ctx.time.resolve(r.to as never) <= m &&
      (r.from === null || r.from === undefined || ctx.time.resolve(r.from as never) <= m),
  );
  if (ended) return false;
  return member.maritalStatus === "married";
}

/**
 * member の子（関係の parentOf があればそれで、無ければ member が本人・配偶者のとき家族の種類が child の構成員）。
 * 構成員と関係は部品が reads に書いて読んだもの（member.kind・relation.type・relation.parent・relation.child が要る）
 */
export function childrenOf<M extends { readonly id: string; readonly kind: string }>(
  members: readonly M[],
  relations: readonly { readonly type: string; readonly parent?: string; readonly child?: string }[],
  member: string,
): M[] {
  const me = members.find((x) => x.id === member);
  const parentsGiven = relations.some((r) => r.type === "parentOf");
  return members.filter((c) =>
    c.kind === "child" && (parentsGiven ? relations.some((r) => r.type === "parentOf" && r.parent === member && r.child === c.id) : me !== undefined && (me.kind === "self" || me.kind === "spouse")),
  );
}

/**
 * 万一のときの扱い（onContingency）の割合: 万一の種類が kinds（省略は死亡だけ）に入り、その月が万一の月より後なら、
 * continue は1、stop は0、ratio はその割合。当てないときは null（そのまま）
 */
export function contingencyRatio(
  ctx: Ctx,
  on: { readonly mode: "continue" | "stop" | "ratio"; readonly ratio?: string; readonly kinds?: readonly string[] } | undefined,
  event: { readonly kind: string; readonly month: string } | null,
  m: MonthIndex,
): Rate | null {
  if (on === undefined || event === null || on.mode === "continue") return null;
  if (!(on.kinds ?? ["death"]).includes(event.kind)) return null;
  if (m <= parseYm(event.month)) return null;
  return on.mode === "stop" ? RATE_ZERO : ctx.rate.of(on.ratio ?? "1");
}

/** 老齢基礎年金の月数に換算する免除の割合の値ID（分子。分母は EXEMPTION_WEIGHT_DENOMINATOR）。国民年金法27条ただし書・平成16年改正法附則10条 */
export const EXEMPTION_WEIGHT_IDS = {
  quarter: "pension.basic.exemptionWeight.quarter",
  half: "pension.basic.exemptionWeight.half",
  threeQuarters: "pension.basic.exemptionWeight.threeQuarters",
  full: "pension.basic.exemptionWeight.full",
} as const;
export const EXEMPTION_WEIGHT_DENOMINATOR = "pension.basic.exemptionWeight.denominator";

/** 第1号の期間の内訳（pension.record の出力 category1 と同じ形） */
export interface ExemptionCounts {
  readonly exemptQuarter: number;
  readonly exemptHalf: number;
  readonly exemptThreeQuarters: number;
  readonly exemptFull: number;
  readonly pre2009?: { readonly exemptQuarter: number; readonly exemptHalf: number; readonly exemptThreeQuarters: number; readonly exemptFull: number };
}

/**
 * 免除の月（4分の1・半額・4分の3・全額。学生納付特例・納付猶予は入れない）を、老齢基礎年金の額の月数に換算した月数（分数）。
 * 割合は免除の月で決まる（2009年3月以前は 5/6・2/3・1/2・1/3、2009年4月以後は 7/8・3/4・5/8・1/2）ので、制度データを2009年3月と2009年4月で引く。
 * 480月を超える分の割合（27条3・5・7号）は扱わない（呼ぶ側が480月で止める）。部品は値IDを params に書くこと
 */
export function exemptionMonths(ctx: Ctx, c: ExemptionCounts): { num: bigint; den: bigint } {
  const pre = c.pre2009 ?? { exemptQuarter: 0, exemptHalf: 0, exemptThreeQuarters: 0, exemptFull: 0 };
  let num = 0n;
  let den = 1n;
  const add = (month: MonthIndex, counts: readonly [string, number][]) => {
    if (counts.every(([, n]) => n <= 0)) return;
    const at = ctx.at(month);
    const d = BigInt(at.paramCount(EXEMPTION_WEIGHT_DENOMINATOR) ?? 1);
    let part = 0n;
    for (const [id, n] of counts) if (n > 0) part += BigInt(n) * BigInt(at.paramCount(id) ?? 0);
    num = num * d + part * den;
    den = den * d;
  };
  add(monthIndex(2009, 3), [
    [EXEMPTION_WEIGHT_IDS.quarter, pre.exemptQuarter],
    [EXEMPTION_WEIGHT_IDS.half, pre.exemptHalf],
    [EXEMPTION_WEIGHT_IDS.threeQuarters, pre.exemptThreeQuarters],
    [EXEMPTION_WEIGHT_IDS.full, pre.exemptFull],
  ]);
  add(monthIndex(2009, 4), [
    [EXEMPTION_WEIGHT_IDS.quarter, c.exemptQuarter - pre.exemptQuarter],
    [EXEMPTION_WEIGHT_IDS.half, c.exemptHalf - pre.exemptHalf],
    [EXEMPTION_WEIGHT_IDS.threeQuarters, c.exemptThreeQuarters - pre.exemptThreeQuarters],
    [EXEMPTION_WEIGHT_IDS.full, c.exemptFull - pre.exemptFull],
  ]);
  return { num, den };
}

// ---- 不動産の評価（土地と建物に分ける。0025 の2。持ち家 housing.valuation と住まい以外の不動産 asset.realEstate で共通）----

/** 構造ごとの耐用年数の目安（年。住宅用の建物の法定耐用年数） */
export const USEFUL_LIFE: Readonly<Record<BuildingStructure, number>> = { wood: 22, lightSteel: 19, steel: 34, rc: 47 };
/** 土地の割合・建物の残りの価値の下限・売却の費用の割合の目安の値ID（sdk/estimates.ts。ctx.estimate で引く。0111 の2回目） */
export const LAND_SHARE = "preset.realEstate.landShare";
export const RESIDUAL_FLOOR = "preset.realEstate.residualFloor";
export const SALE_COST_RATE = "preset.realEstate.saleCostRate";

const VALUATION_RULE = "conv.asset.valuation";

// ---- 建物の固定資産税評価額の動き（0181 の式。画面の app/src/workspace/input/propertyTax.ts の buildingValueRatio と同じ値。0232）----
// 法令の値（固定資産評価基準。令和6基準年度）: 木造は別表第9 1 の 95,820〜147,770点の区分（築25年で0.20）、非木造は別表第13 2（住宅・アパート用）で
// 鉄筋コンクリート造60年・鉄骨造（肉厚4mm超）40年・鉄骨造（3mm超4mm以下）30年で0.20（築3年まで 0.80・0.75・0.70、その後は0.20までまっすぐ。
// 小数4桁）。再建築費評点補正率は確かめた2024年度（木造1.11・非木造1.07）だけ。評価替えは2024年度から3年ごと

const WOOD_KEINEN = ["0.80", "0.75", "0.70", "0.68", "0.65", "0.63", "0.61", "0.59", "0.56", "0.54", "0.52", "0.50", "0.47", "0.45", "0.43", "0.40", "0.38", "0.36", "0.34", "0.31", "0.29", "0.27", "0.25", "0.22", "0.20"] as const;
const NONWOOD_KEINEN_YEARS: Readonly<Record<Exclude<BuildingStructure, "wood">, number>> = { rc: 60, steel: 40, lightSteel: 30 };
const ASSESSED_REBUILD: Readonly<Record<number, { readonly wood: string; readonly nonWood: string }>> = { 2024: { wood: "1.11", nonWood: "1.07" } };
const REASSESS_FROM = 2024;
const REASSESS_EVERY = 3;

/** その年に効いている評価替えの年（基準年度） */
const reassessYearOf = (y: number): number => REASSESS_FROM + Math.floor((y - REASSESS_FROM) / REASSESS_EVERY) * REASSESS_EVERY;

/** 経年減点補正率（経過年数。1年未満は1年の値。法令の値の10進の文字列） */
export function keinenRateText(structure: BuildingStructure, age: number): string {
  const a = Math.max(1, Math.floor(age));
  if (structure === "wood") return WOOD_KEINEN[Math.min(a, WOOD_KEINEN.length) - 1] as string;
  const n = NONWOOD_KEINEN_YEARS[structure];
  if (a <= 3) return (["0.80", "0.75", "0.70"] as const)[a - 1] as string;
  if (a >= n) return "0.20";
  // 0.7 − 0.5×(a−3)÷(n−3) を小数4桁に四捨五入（1万分の1を単位にした整数の割り算で）
  const num = 7000 * (n - 3) - 5000 * (a - 3);
  const den = n - 3;
  const k = Math.floor((2 * num + den) / (2 * den));
  return `0.${String(k).padStart(4, "0")}`;
}

/**
 * 建物の固定資産税評価額の、時点の年（refYear）に効いている額に対する、その年（year）に効いている額の比（0181 の式）。時点の年に効いている評価替えの
 * 年の経過年数の補正率を元に、その後の評価替えの年ごとに、経過年数の補正率×再建築費評点補正率（累積）に置き換え、前の額より上がる年は前の額のまま
 */
export function assessedBuildingRatio(ctx: Ctx, structure: BuildingStructure, built: number, refYear: number, year: number): Rate {
  const ageAt = (r: number): number => Math.max(1, r - built);
  const keinen = (r: number): Rate => ctx.rate.of(keinenRateText(structure, ageAt(r)));
  const rRef = reassessYearOf(refYear);
  const d0 = keinen(rRef);
  let v = d0;
  let cum = RATE_ONE;
  for (let r = rRef + REASSESS_EVERY; r <= reassessYearOf(year); r += REASSESS_EVERY) {
    if (r <= built) continue;
    const f = ASSESSED_REBUILD[r];
    if (f !== undefined) cum = ctx.rate.mul(cum, ctx.rate.of(structure === "wood" ? f.wood : f.nonWood));
    const c = ctx.rate.mul(keinen(r), cum);
    if (ctx.rate.compare(c, v) < 0) v = c;
  }
  return ctx.rate.div(v, d0);
}

/**
 * その年（year）に効いている評価替えの年の経過年数の補正率が、下限（20%）に届いているか（0181 の式。届いた後は評価替えでも下がらない）
 */
export function assessedAtFloor(structure: BuildingStructure, built: number, year: number): boolean {
  return keinenRateText(structure, Math.max(1, reassessYearOf(year) - built)) === "0.20";
}

/**
 * 住まい以外の不動産の中身の持ち始める月（0232）: 建てる・買う予定の「土地ごと買う」は買う月、ほかは持ち始める時点 holdFrom（0039）。
 * 省略は前から持っている（null）。「持っている土地に建てる」は土地を前から持っているので holdFrom のまま
 */
export function propertyHoldStart(ctx: Ctx, p: Pick<RealEstatePropertyInput, "holdFrom" | "planned">): MonthIndex | null {
  if (p.planned?.type === "buy") return ctx.time.resolve(p.planned.at);
  return p.holdFrom === undefined ? null : ctx.time.resolve(p.holdFrom);
}

/** 築年数 a の年末の建物の残りの割合（下限つき） */
function remainingShare(ctx: Ctx, age: number, life: number, floor: Rate): Rate {
  if (age <= 0) return RATE_ONE;
  const raw = ctx.rate.sub(RATE_ONE, ctx.rate.div(ctx.rate.of(String(age)), ctx.rate.of(String(life))));
  return ctx.rate.compare(raw, floor) < 0 ? floor : raw;
}

/**
 * 土地と建物に分けた年末の評価額（0025 の2）。基にする額 basis（y0 の年の値）を土地の割合で分け、土地は y0 の翌年から毎年の上昇率
 * （growthOf）を当て（1年ごとに円未満切り捨て）、建物は構造の耐用年数で定額で減らして下限より下げない（建物＝基にする建物の額×f(その年)÷f(y0)）。
 * 返す関数は年の昇順に呼ぶ（土地は前の年の額から伸ばす）
 */
export function landBuildingValuer(
  ctx: Ctx,
  o: {
    readonly basis: Yen;
    readonly y0: number;
    readonly share: string;
    readonly structure: BuildingStructure;
    readonly builtYear: number;
    readonly setting: RealEstateValuationSetting | undefined;
    readonly growthOf: (year: number) => Rate;
    /** 土地の額（入れたら割合で分けずにこの額。基にする額で止める。注文住宅の土地の代金。0115） */
    readonly landAmount?: Yen;
  },
): { readonly land0: Yen; readonly building0: Yen; readonly at: (year: number) => { readonly land: Yen; readonly building: Yen } } {
  const land0 = o.landAmount !== undefined ? (o.landAmount > o.basis ? o.basis : o.landAmount) : ctx.money.mulRate(o.basis, ctx.rate.of(o.share), VALUATION_RULE);
  const building0 = yen(o.basis - land0);
  const life = o.setting?.usefulLife?.[o.structure] ?? USEFUL_LIFE[o.structure];
  const floor = ctx.rate.of(o.setting?.residualFloor ?? String(ctx.estimate(RESIDUAL_FLOOR)));
  const f0 = remainingShare(ctx, o.y0 - o.builtYear, life, floor);
  let land = land0;
  let landYear = o.y0;
  const landAt = (y: number): Yen => {
    while (landYear < y) {
      landYear++;
      const g = o.growthOf(landYear);
      if (ctx.rate.compare(g, RATE_ZERO) !== 0) land = addYen(land, ctx.money.mulRate(land, g, VALUATION_RULE));
    }
    return y < o.y0 ? land0 : land;
  };
  const buildingAt = (y: number): Yen => {
    const f = remainingShare(ctx, y - o.builtYear, life, floor);
    // 下限が0で、基にする年にもう耐用年数を過ぎていたときは、入れた建物の額のまま
    if (ctx.rate.compare(f, f0) === 0 || ctx.rate.compare(f0, RATE_ZERO) === 0) return building0;
    return ctx.money.mulRate(building0, ctx.rate.div(f, f0), VALUATION_RULE);
  };
  return { land0, building0, at: (y) => ({ land: landAt(y), building: buildingAt(y) }) };
}

/** 失業の給付を受け取ると推定する、辞めてから次に働くまでの月数（推定の決まり。制度の値ではない。0037） */
export const UNEMPLOYMENT_ESTIMATE_MIN_IDLE_MONTHS = 3;

/**
 * 辞めた後に雇用保険の失業の給付（基本手当）を受け取るかの推定（0037）。画面が新しい世帯を作るときに働き方の期間の
 * `unemploymentClaim` に入れる値で、エンジン（benefit.unemployment）は欄が無ければ受け取らない（開いた世帯を黙って変えない）。
 * 65歳未満（elderlyAge は制度の値 employmentInsurance.basicAllowance.elderlyAge。省略は65）で辞め、次に働くまで3か月以上あり、
 * 辞め方が休業のまま辞める（sickLeave）でなければ受け取る。65歳以上の高年齢求職者給付金は推定では受け取らない
 */
export function estimateUnemploymentClaim(o: { readonly ageAtLeaving: number; readonly idleMonths: number; readonly endsWith?: string; readonly elderlyAge?: number }): boolean {
  return o.ageAtLeaving < (o.elderlyAge ?? 65) && o.idleMonths >= UNEMPLOYMENT_ESTIMATE_MIN_IDLE_MONTHS && o.endsWith !== "sickLeave";
}

// ---- 世帯の外の家族（0035 の4） ----

/** 世帯の外の家族（家計を世帯と別にする家族。構成員の印 outside）か */
export function isOutside(m: { readonly outside?: unknown }): boolean {
  return m.outside !== undefined && m.outside !== null;
}

/**
 * 世帯の外の家族の、月 month の家計を1つにする期間の印（期間に入っていなければ null）。living は生活費の人数に入れる（既定 true）、
 * income は年金・給与などの収入を世帯に入れる（既定 false）。期間の終わりの月を含む。
 * 世帯の外の家族の leaves は亡くなる見込みなので、その月からは期間に入れない（期間の終わりが無くても、亡くなる見込みの月で切る。0035 の4 の追記）
 */
export function outsidePeriodAt(ctx: Ctx, m: MemberInput, month: MonthIndex): { living: boolean; income: boolean } | null {
  if (m.leaves !== null && month >= ctx.time.resolve(m.leaves)) return null;
  for (const p of m.outside?.periods ?? []) {
    const from = p.from === null ? null : ctx.time.resolve(p.from);
    const to = p.to === null ? null : ctx.time.resolve(p.to);
    if ((from === null || from <= month) && (to === null || to >= month)) return { living: p.living ?? true, income: p.income ?? false };
  }
  return null;
}

/**
 * 世帯の外の家族のお金（member.wallet。0042）を計算するか: 世帯の外の家族で、預金（balance）を入れたときだけ（預金の欄が空なら、
 * その人のお金は見ず、介護の費用は今までどおり世帯が払う）
 */
export function hasWallet(m: MemberInput): boolean {
  return isOutside(m) && m.wallet?.balance !== undefined;
}

/** 世帯の外の家族が、どこかの期間で収入を世帯に入れるか */
export function outsideIncomeEver(m: MemberInput): boolean {
  return (m.outside?.periods ?? []).some((p) => p.income === true);
}

/** 月 at に世帯にいるか（生まれた後・加わった後・離れる前。万一の重ねで亡くなった人は、亡くなった月の翌月から離れる） */
export function presentAt(
  ctx: Ctx,
  m: { readonly birth?: { readonly birthYearMonth: string }; readonly joins: unknown; readonly leaves: unknown },
  at: MonthIndex,
): boolean {
  if (m.birth !== undefined && parseYm(m.birth.birthYearMonth) > at) return false;
  if (m.joins !== null && m.joins !== undefined && ctx.time.resolve(m.joins as never) > at) return false;
  return m.leaves === null || m.leaves === undefined || ctx.time.resolve(m.leaves as never) > at;
}

/**
 * 月 at の世帯主（0165。国民健康保険の納付義務者と、国民健康保険・後期高齢者医療の軽減の判定）: その月に世帯にいる人のうち、本人、
 * いなければ配偶者、いなければ年長の人（生年月の早い人。同じなら並びの順）。世帯にだれもいなければ undefined。
 * 本人が亡くなった後（離れた月から）は、残った配偶者などが世帯主になる
 */
export function householdHeadAt<M extends { readonly id: string; readonly kind: string; readonly birth?: { readonly birthYearMonth: string }; readonly joins: unknown; readonly leaves: unknown }>(
  ctx: Ctx,
  members: readonly M[],
  at: MonthIndex,
): M | undefined {
  const here = members.filter((m) => presentAt(ctx, m, at));
  const self = here.find((m) => m.kind === "self");
  if (self !== undefined) return self;
  const spouse = here.find((m) => m.kind === "spouse");
  if (spouse !== undefined) return spouse;
  let best: M | undefined;
  for (const m of here) {
    if (best === undefined || (m.birth !== undefined && (best.birth === undefined || parseYm(m.birth.birthYearMonth) < parseYm(best.birth.birthYearMonth)))) best = m;
  }
  return best;
}

/**
 * 候補（受け取る・払う親など。並びの順）のうち、月 at に世帯にいる最初の人（0165。亡くなった親の名で給付を受け取らない・援助を払わない）。
 * だれもいなければ最初の候補（候補が無ければ undefined）
 */
export function firstPresent<M extends { readonly id: string; readonly birth?: { readonly birthYearMonth: string }; readonly joins: unknown; readonly leaves: unknown }>(
  ctx: Ctx,
  members: readonly M[],
  ids: readonly string[],
  at: MonthIndex,
): string | undefined {
  for (const id of ids) {
    const m = members.find((x) => x.id === id);
    if (m !== undefined && presentAt(ctx, m, at)) return id;
  }
  return ids[0];
}

/**
 * 払う人が離れた（亡くなった）月より後に払うお金の動きを、払う月の世帯主の名にする（0165。亡くなった人は払えない。社会保険料控除は
 * 払った人に付く〔所得税法74条〕ので、遺族の控除になる）。その月の世帯主がいなければそのまま
 */
export function reassignAfterLeave<M extends { readonly id: string; readonly kind: string; readonly birth?: { readonly birthYearMonth: string }; readonly joins: unknown; readonly leaves: unknown }>(
  ctx: Ctx,
  members: readonly M[],
  flows: readonly Flow[],
): Flow[] {
  const byId = new Map(members.map((m) => [m.id, m]));
  return flows.map((f) => {
    const payer = f.member === undefined ? undefined : byId.get(f.member);
    if (payer === undefined) return f;
    const m = parseYm(f.ym);
    if (payer.leaves === null || payer.leaves === undefined || ctx.time.resolve(payer.leaves as never) > m) return f;
    const head = householdHeadAt(ctx, members, m);
    return head === undefined || head.id === payer.id ? f : { ...f, member: head.id };
  });
}

/**
 * 万一の想定（死亡）で亡くなる構成員の名義を受け継ぐ人と、受け継ぐ最初の月（0173）。死亡の当時の配偶者が、いなければ子（等分）が全部を
 * 相続したとみなし、亡くなった月の翌月から名義を移す（相続する人は contingency.event が決める）。亡くならない人・相続する人のいない人は null。
 * 呼ぶ部品は requires に contingency.event を書く
 */
export function inheritanceOf(ctx: Ctx, member: string): { readonly from: MonthIndex; readonly heirs: readonly string[] } | null {
  const ev = ctx.call<{ event: { kind: string; month: string; heirs?: readonly string[] } | null }>("contingency.event", { member }).event;
  if (ev === null || ev.kind !== "death" || ev.heirs === undefined || ev.heirs.length === 0) return null;
  return { from: (parseYm(ev.month) + 1) as MonthIndex, heirs: ev.heirs };
}

/** 月 m に名義 owner の物を持つ人（亡くなった月の翌月からは相続する人。等分。0173） */
export function holdersAt(ctx: Ctx, owner: string, m: MonthIndex): readonly string[] {
  const inh = inheritanceOf(ctx, owner);
  return inh === null || m < inh.from ? [owner] : inh.heirs;
}

/** 額を n 人で等分する（円未満は前の人から。負の額も同じ形で分ける） */
export function splitEqually(ctx: Ctx, amount: Yen, n: number): Yen[] {
  if (n <= 1) return [amount];
  const neg = amount < 0;
  const parts = ctx.money.allocate(yen(Math.abs(amount)), Array.from({ length: n }, () => 1), "conv.flow.allocate", "first");
  return neg ? parts.map((p) => yen(-p)) : parts;
}

/**
 * 名義の人が亡くなった月の翌月から後のお金の動きを、相続する人の名にする（0173。人が複数なら額を等分して分ける）。亡くならない人の動きは
 * そのまま。呼ぶ部品は requires に contingency.event を書く
 */
export function inheritFlows(ctx: Ctx, flows: readonly Flow[]): Flow[] {
  const memo = new Map<string, { readonly from: MonthIndex; readonly heirs: readonly string[] } | null>();
  const of = (id: string) => {
    if (!memo.has(id)) memo.set(id, inheritanceOf(ctx, id));
    return memo.get(id) ?? null;
  };
  const out: Flow[] = [];
  for (const f of flows) {
    const inh = f.member === undefined ? null : of(f.member);
    if (inh === null || parseYm(f.ym) < inh.from) {
      out.push(f);
      continue;
    }
    const parts = splitEqually(ctx, f.amount, inh.heirs.length);
    inh.heirs.forEach((h, i) => {
      const a = parts[i] as Yen;
      if (a !== 0) out.push({ ...f, member: h, amount: a });
    });
  }
  return out;
}

/**
 * 住まい以外の不動産（asset.realEstate の properties の1件）の、member の year の不動産所得と土地の分の利息（0173）。名義の人が亡くなった年からは
 * holders の分け方で、それより前の年は名義の人に全部。その年に持っていなければ undefined
 */
export function propertyIncomeOf(
  p: {
    readonly owner: string;
    readonly income: readonly { readonly year: number; readonly income: Yen; readonly landInterest: Yen }[];
    readonly holders?: readonly { readonly year: number; readonly member: string; readonly income: Yen; readonly landInterest: Yen }[];
  },
  member: string,
  year: number,
): { readonly income: Yen; readonly landInterest: Yen } | undefined {
  const hs = p.holders?.filter((h) => h.year === year) ?? [];
  if (hs.length > 0) return hs.find((h) => h.member === member);
  if (p.owner !== member) return undefined;
  return p.income.find((x) => x.year === year);
}

/** 世帯の中の構成員（世帯の外の家族を除く。世帯の税・社会保険・給付・遺族の判定の顔ぶれ） */
export function householdMembers<M extends { readonly outside?: unknown }>(members: readonly M[]): M[] {
  return members.filter((m) => !isOutside(m));
}

/**
 * member と同じ世帯（税・社会保険・給付の判定の世帯）の構成員（member を含む）。世帯の中の人なら世帯の中の人。世帯の外の家族なら、
 * その人と、配偶者の関係でつながる世帯の外の家族（両親など。月 at の配偶者だけ。at を省くといつでも）。亡くなる見込み（leaves）の後の
 * 判定は、呼ぶ部品がその月にいる人で絞る（片方が亡くなった後は残る人を単身として判定する）
 */
export function sameHousehold<M extends { readonly id: string; readonly outside?: unknown }>(
  ctx: Ctx,
  members: readonly M[],
  relations: readonly { readonly type: string; readonly a?: string; readonly b?: string; readonly from?: unknown; readonly to?: unknown }[],
  member: string,
  at?: MonthIndex,
): M[] {
  const me = members.find((x) => x.id === member);
  if (me === undefined || !isOutside(me)) return householdMembers(members);
  const spouses = new Set(
    at === undefined ? relations.flatMap((r) => (r.type === "spouse" && (r.a === member || r.b === member) ? [(r.a === member ? r.b : r.a) as string] : [])) : spousesAt(ctx, relations, member, at),
  );
  return members.filter((x) => x.id === member || (spouses.has(x.id) && isOutside(x)));
}

/** 加入の始まりの推定（estimatedEnrollmentStart）で読む入力項目（使う部品は reads に書き、memberScope に employment を書く） */
export const ENROLLMENT_ESTIMATE_READS = ["employment.from", "employment.type"] as const;
/** 確定拠出年金の制度の始まり（確定拠出年金法の施行: 企業型は2001年10月、個人型〔iDeCo〕は2002年1月）。加入の始まりの推定はこれより前にしない */
export const DC_SCHEME_START = { corporateDc: monthIndex(2001, 10), ideco: monthIndex(2002, 1) } as const;

/**
 * 加入の始まりが空で残高がある器（iDeCo・企業型DC・小規模企業共済）の、加入の始まりの推定: 20歳に達した月と、働き始め（その人の最初の働き方の
 * 期間の始まり。働いていない・休業中の期間は除く。無ければ20歳に達した月）の遅い方。制度の始まり（floor）より前にはしない。
 * before（計算基準月・残高の時点）より前にならなければ null（推定しない）。
 * 残高も掛金も読まない: プランで掛金・残高を動かしても過去の加入の始まりの推定が変わらないようにする（現状とプランの比較に、推定の違いを混ぜない）
 */
export function estimatedEnrollmentStart(ctx: Ctx, member: string, before: MonthIndex, floor: MonthIndex | null): MonthIndex | null {
  let since = ctx.time.ageSwitch(member, { years: 20 }, "reachMonth");
  let first: MonthIndex | null = null;
  for (const p of ctx.list<EmploymentPeriodInput>("employment")) {
    if (p.type === "unemployed" || p.type === "leave") continue;
    const f = ctx.time.resolve(p.from);
    if (first === null || f < first) first = f;
  }
  if (first !== null && first > since) since = first;
  if (floor !== null && floor > since) since = floor;
  return since < before ? since : null;
}
