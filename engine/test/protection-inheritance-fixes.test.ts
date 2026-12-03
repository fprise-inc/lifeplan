// 必要保障額・相続税の目安・社会保険料控除・万一の重ね・個人年金の解約返戻金・高額療養費・贈与税・保険料の直し（0278）
import { describe, expect, it } from "vitest";
import { runEngine } from "../src/engine/run.ts";
import type { EngineRequest } from "../src/engine/types.ts";
import { box, clone, household, member, modelHousehold, period, realPacks, uid } from "./helpers.ts";

type Req = EngineRequest;
type Obj = Record<string, unknown>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const run = (req: Req): Any => runEngine(req, realPacks(), { checkInternal: true });
const call = <T = Any>(req: Req, component: string, input: unknown): T => runEngine(req, realPacks(), { checkInternal: true, entry: { component, input } }).entryOutput as T;
const at = (ym: string) => ({ at: ym });
const inp = (req: Req) => req.input as unknown as Obj;
const hh = (req: Req) => req.input.household as unknown as Obj;

const H = uid("h");
const W = uid("w");
const spouse = { type: "spouse", a: H, b: W, marriage: "legal", from: null, to: null };

describe("必要保障額: 計算基準月より後に借りる負債（0278）", () => {
  const DEBT = uid("debt");
  const mk = (start: string, debtors: Obj[], creditLife: Obj | null, death?: string): Req => {
    const req = household({
      baseMonth: "2026-04",
      endYear: 2065,
      members: [member("h", "self", "1986-05", { sex: "male" }), member("w", "spouse", "1988-05"), member("k", "child", "2020-06")],
      relations: [spouse],
      periods: [period("p", { member: "h", from: "2009-04", annual: 6000000 })],
      accounts: [{ id: uid("dep"), kind: "deposit", owner: H, marketValue: box(10e6), asOf: "2026-04", contributions: [] }],
    });
    hh(req).debts = [{ id: DEBT, kind: "mortgage", debtors, principal: 36000000, start: at(start), rateSchedule: [{ from: at(start), type: "fixed", rate: "0" }], repayment: { method: "equalPayment", termMonths: 360 }, ...(creditLife !== null ? { creditLife } : {}) }];
    hh(req).livingExpenses = [{ id: uid("lv"), mode: "total", monthly: box(300000) }];
    if (death !== undefined) inp(req).contingencies = [{ id: uid("cg"), kind: "death", member: H, occurs: at(death) }];
    else inp(req).protection = { members: [H], fromYear: 2026, toYear: 2031 };
    return req;
  };
  /** 2030-01 に亡くなる想定を直接計算した表の、亡くなった月の翌月からの返済の合計 */
  const direct = (start: string, debtors: Obj[], creditLife: Obj | null): number =>
    (run(mk(start, debtors, creditLife, "2030-01")).flows as Any[]).filter((f) => f.row.startsWith("cf.expense.housing") && f.object === DEBT && f.ym > "2030-01").reduce((t, f) => t + f.amount, 0);
  const housing = (start: string, debtors: Obj[], creditLife: Obj | null) => Object.fromEntries((run(mk(start, debtors, creditLife)).protection.members[0].years as Any[]).map((y) => [y.year, y.breakdown.expenses.housing]));

  it("単独で借りる・団信なし: 借りた後に亡くなる年は、遺族が残りを返す（前は計算基準年の表のまま、借りた年の後の返済が0）", () => {
    const solo = [{ member: H, role: "primary" }];
    const y = housing("2028-01", solo, null);
    expect(y[2027]).toBe(36_000_000);
    expect(y[2030]).toBe(direct("2028-01", solo, null));
    expect(y[2030]).toBe(33_600_000);
    expect(y[2029]).toBeGreaterThan(y[2030] as number);
  });
  it("夫婦の連帯債務・団信は本人: 借りた後に亡くなる年は団信で消えて0（前は借りる前の表のまま、遺族が全額を返した）", () => {
    const joint = [{ member: H, role: "primary" }, { member: W, role: "joint" }];
    const cl = { covered: [H], ratio: "1" };
    const y = housing("2028-01", joint, cl);
    expect(y[2027]).toBe(36_000_000);
    expect(direct("2028-01", joint, cl)).toBe(0);
    // 借りる月に亡くなる年も、借りた月の返済の後に団信で消える（debt.schedule。0277）
    expect(y[2028]).toBe(0);
    expect(y[2029]).toBe(0);
    expect(y[2030]).toBe(0);
  });
});

describe("必要保障額: その他の資産（0278）", () => {
  it("その他の資産（自社株・会社への貸付金）は計算基準年も金融資産に入れない（後の年と同じ）", () => {
    const mk = (accounts: Obj[]) => {
      const req = household({ baseMonth: "2026-04", endYear: 2060, members: [member("h", "self", "1986-05", { sex: "male" }), member("w", "spouse", "1988-05"), member("k", "child", "2020-06")], relations: [spouse], periods: [period("p", { member: "h", from: "2009-04", annual: 6000000 })], accounts });
      hh(req).livingExpenses = [{ id: uid("lv"), mode: "total", monthly: box(350000) }];
      inp(req).protection = { members: [H], fromYear: 2026, toYear: 2027 };
      return run(req).protection.members[0].years as Any[];
    };
    const dep = { id: uid("dep"), kind: "deposit", owner: H, marketValue: box(5e6), asOf: "2026-04", contributions: [] };
    const other = { id: uid("oa"), kind: "otherAsset", owner: H, marketValue: box(30e6), asOf: "2026-04", contributions: [] };
    const without = mk([dep]);
    const withOther = mk([dep, other]);
    expect(withOther[0].assets).toBe(5_000_000);
    expect(withOther[0].assets).toBe(without[0].assets);
    expect(withOther[1].assets).toBe(without[1].assets);
  });
});

describe("相続税の目安: 計算基準年のうちに亡くなる万一の想定（0278）", () => {
  it("12月より前に亡くなっても、亡くなる人の名義の物件が財産から抜けない（行の名義は入力から読む）", () => {
    const base = modelHousehold("rentalSample");
    const self = (base.input.household.members as unknown as { id: string; kind: string }[]).find((m) => m.kind === "self")?.id as string;
    expect(base.input.baseMonth).toBe("2026-11");
    const nowReq = clone(base);
    inp(nowReq).inheritanceTax = { points: ["now"], members: [self] };
    delete inp(nowReq).protection;
    const now = (run(nowReq).inheritanceTax.points as Any[]).find((p) => p.decedent === self);
    const pointAt = (d: string) => {
      const q = clone(base);
      delete inp(q).protection;
      inp(q).inheritanceTax = {};
      inp(q).contingencies = [{ id: uid("cg"), kind: "death", member: self, occurs: at(d) }];
      return run(q).inheritanceTax.points[0];
    };
    const nov = pointAt("2026-11");
    const dec = pointAt("2026-12");
    // 前は 2026-11 に亡くなる想定で物件（約7,100万円）が抜け、課税価格が0になった
    expect(nov.assets.realEstateMarket).toBe(now.assets.realEstateMarket);
    expect(nov.assets.realEstateMarket).toBe(dec.assets.realEstateMarket);
    expect(nov.assets.taxablePrice).toBeGreaterThan(40_000_000);
  });
});

describe("社会保険料控除: 家族の国民年金保険料（所得税法74条。0278）", () => {
  it("所得の無い配偶者・学生の子の国民年金保険料は、所得の多い方（本人）の控除に入り、本人たちの控除からは除く", () => {
    const C = uid("c");
    const biz = { id: uid("biz"), member: H, from: at("2010-04"), to: null, type: "selfEmployed", business: { income: box(8000000) } };
    const req = household({
      baseMonth: "2026-01",
      endYear: 2031,
      members: [member("h", "self", "1976-06", { sex: "male" }), member("w", "spouse", "1980-03"), member("c", "child", "2005-08")],
      relations: [spouse],
      periods: [biz],
      accounts: [{ id: uid("dep"), kind: "deposit", owner: H, marketValue: box(20e6), asOf: "2026-01", contributions: [] }],
    });
    const np = (id: string) => (call(req, "socialInsurance.nationalPension", { member: id, fromYear: 2026 }).paidByYear as Any[]).find((x) => x.year === 2027).amount as number;
    const si = (id: string) => call<{ amount: number }>(req, "tax.socialInsurancePaid", { member: id, year: 2027 }).amount;
    const npW = np(W);
    const npC = np(C);
    expect(npW).toBeGreaterThan(0);
    expect(npC).toBeGreaterThan(0);
    expect(si(W)).toBe(0);
    expect(si(C)).toBe(0);
    // 前は 1,299,534円（本人の分だけ）
    expect(si(H)).toBe(1_299_534 + npW + npC);
  });
  it("所得が上限を超える配偶者は自分の控除に入れる", () => {
    const req = household({
      baseMonth: "2026-01",
      endYear: 2030,
      members: [member("h", "self", "1976-06", { sex: "male" }), member("w", "spouse", "1980-03")],
      relations: [spouse],
      periods: [
        { id: uid("bh"), member: H, from: at("2010-04"), to: null, type: "selfEmployed", business: { income: box(8000000) } },
        { id: uid("bw"), member: W, from: at("2010-04"), to: null, type: "selfEmployed", business: { income: box(3000000) } },
      ],
    });
    const npW = (call(req, "socialInsurance.nationalPension", { member: W, fromYear: 2026 }).paidByYear as Any[]).find((x) => x.year === 2027).amount as number;
    const siW = call<{ amount: number }>(req, "tax.socialInsurancePaid", { member: W, year: 2027 }).amount;
    expect(siW).toBeGreaterThanOrEqual(npW);
  });
});

describe("就業不能の想定: 働けない間に始まる次の働き方（0278）", () => {
  it("働けない間に始まる予定の働き方は、働けるようになる月から給与を出す", () => {
    const A = uid("A");
    const mk = (periods: Obj[]) => {
      const req = household({ baseMonth: "2026-01", endYear: 2032, members: [member("A", "self", "1986-05", { sex: "male" })], periods, accounts: [{ id: uid("dep"), kind: "deposit", owner: A, marketValue: box(30e6), asOf: "2025-12", contributions: [] }] });
      inp(req).contingencies = [{ id: uid("cont"), kind: "incapacity", member: A, occurs: at("2027-06"), recovery: at("2030-01") }];
      const sal: Record<number, number> = {};
      for (const c of run(req).table as Any[]) if (c.row.startsWith("cf.income.salary")) sal[c.year] = (sal[c.year] ?? 0) + c.amount;
      return sal;
    };
    const two = mk([period("p1", { member: "A", from: "2010-04", to: "2028-03", annual: 6000000 }), period("p2", { member: "A", from: "2028-04", to: "2040-03", annual: 4800000 })]);
    // 前は 2028-04 から次の働き方の給与が出た（2028年 360万円・2029年 480万円）
    expect(two[2028] ?? 0).toBe(0);
    expect(two[2029] ?? 0).toBe(0);
    expect(two[2030]).toBe(4_800_000);
  });
});

describe("個人年金保険の解約返戻金（0278）", () => {
  it("年金を受け取るにつれて減り、受け取り終えたら0（前は払込の終わりの値のまま最後まで残った）", () => {
    const q = modelHousehold("insuranceMaturityAnnuity");
    const c = (q.input.household.insuranceContracts as unknown as Any[]).find((x) => x.template === "insurance.privateAnnuity");
    const r = run(q);
    const cv = (y: number) => (r.annual as Any[]).find((a) => a.row === "cf.balance.account.insurance" && a.object === c.id && a.year === y)?.amount ?? 0;
    const paidOut = (r.flows as Any[]).filter((f) => f.object === c.id && f.formula === "insurance.policy.annuity").reduce((s, f) => s + f.amount, 0);
    expect(paidOut).toBe(6_000_000);
    // 払込の終わり（2046-01）の解約返戻金 5,815,800円。2046-02 から年60万円を10回。2046年末は1回受け取った後
    expect(cv(2046)).toBe(Math.floor((5_815_800 * 9) / 10));
    expect(cv(2054)).toBe(Math.floor((5_815_800 * 1) / 10));
    expect(cv(2055)).toBe(0);
    expect(cv(2058)).toBe(0);
  });
});

describe("高額療養費: 被扶養者の所得の区分（0278）", () => {
  const A = uid("A");
  const mk = (who: string, annual: number) => {
    const req = household({ baseMonth: "2026-12", endYear: 2032, members: [member("A", "self", "1982-06", { sex: "male" }), member("W", "spouse", "1984-08")], relations: [{ type: "spouse", a: A, b: uid("W"), marriage: "legal", from: null, to: null }], periods: [period("p1", { member: "A", from: "2005-04", annual })] });
    inp(req).contingencies = [{ id: uid("cont"), kind: "disability", member: uid(who), occurs: at("2028-01"), grade: 2, medical: { monthly: 1000000, months: 6 } }];
    return (call(req, "medical.highCost", { member: uid(who) }).flows as Any[]).map((f) => f.amount);
  };
  it("被扶養者（所得なし）の区分は、扶養している被保険者の標準報酬月額で決める（前はいつも住民税非課税の区分）", () => {
    expect(mk("W", 6000000)).toEqual(mk("A", 6000000));
    expect(mk("W", 12000000)).toEqual(mk("A", 12000000));
    expect(mk("W", 12000000)[0]).toBeGreaterThan(200_000);
  });
});

describe("贈与税: 住宅取得等資金の非課税（租税特別措置法70条の2。0278）", () => {
  const RES = uid("res");
  const MV = uid("mv");
  const DP = uid("dp");
  const DS = uid("ds");
  const mk = (o: { annual?: number; gifts: Obj[]; retire?: boolean }) => {
    const req = household({
      baseMonth: "2026-01",
      endYear: 2032,
      members: [member("h", "self", o.retire === true ? "1966-05" : "1986-05", { sex: "male" }), member("w", "spouse", "1987-03")],
      relations: [spouse],
      periods: [period("p", { member: "h", from: "2009-04", to: o.retire === true ? "2026-03" : null, annual: o.annual ?? 7000000 })],
      events: [{ id: MV, kind: "moveIn", at: at("2026-06") }],
      accounts: [{ id: uid("dep"), kind: "deposit", owner: H, marketValue: box(30e6), asOf: "2026-01", contributions: [] }],
    });
    hh(req).donors = [{ id: DP, kind: "parent" }, { id: DS, kind: "parent", of: W }];
    if (o.retire === true) hh(req).retirementBenefits = [{ id: uid("rb"), member: H, kind: "lumpSum", employment: uid("p"), amount: box(80000000) }];
    hh(req).residences = [{ id: RES, kind: "own", from: { event: MV }, to: null, ownership: [{ member: H, share: "1" }], purchase: { price: 50000000, downPayment: 10000000, costs: 2000000, gifts: o.gifts } }];
    return call(req, "gift.tax", { member: H, year: 2026 });
  };
  it("配偶者の親（直系尊属でない）からの贈与には非課税をかけない", () => {
    expect(mk({ gifts: [{ recipient: H, donor: DP, amount: 10000000 }] }).exempt).toBe(5_000_000);
    const g = mk({ gifts: [{ recipient: H, donor: DS, amount: 10000000 }] });
    expect(g.exempt).toBe(0);
    expect(g.tax).toBe(2_310_000);
  });
  it("退職所得で合計所得金額が2,000万円を超える年は非課税をかけない", () => {
    expect(mk({ retire: true, annual: 6000000, gifts: [{ recipient: H, donor: DP, amount: 10000000 }] }).exempt).toBe(0);
  });
});

describe("住宅ローン控除: 合計所得金額に退職所得を含める（0278）", () => {
  it("退職金で合計所得金額が2,000万円を超える年は控除を受けない", () => {
    const RES = uid("res");
    const LOAN = uid("loan");
    const MV = uid("mv");
    const req = household({ baseMonth: "2026-01", endYear: 2034, members: [member("h", "self", "1970-05", { sex: "male" })], periods: [period("p", { member: "h", from: "2009-04", to: "2030-06", annual: 15000000 })], events: [{ id: MV, kind: "moveIn", at: at("2023-06") }] });
    hh(req).residences = [{ id: RES, kind: "own", from: { event: MV }, to: null, ownership: [{ member: H, share: "1" }] }];
    hh(req).debts = [{ id: LOAN, kind: "mortgage", debtors: [{ member: H, role: "primary" }], principal: 40000000, start: at("2023-06"), rateSchedule: [{ from: at("2023-06"), type: "fixed", rate: "0.01" }], repayment: { method: "equalPayment", termMonths: 420 }, housing: { residence: RES, moveIn: MV, propertyType: "certified", newBuild: true, acquisitionCost: 45000000, ownership: [{ member: H, share: "1" }] } }];
    hh(req).retirementBenefits = [{ id: uid("rb"), member: H, kind: "lumpSum", employment: uid("p"), amount: box(80000000) }];
    expect(call(req, "tax.housingLoanCredit", { member: H, year: 2029 }).credit).toBeGreaterThan(0);
    // 前は 2030年も控除を受けた（給与所得の分だけで判定）
    expect(call(req, "tax.housingLoanCredit", { member: H, year: 2030 }).credit).toBe(0);
  });
});

describe("保険料: 契約日より前に被保険者が亡くなる一時払（0278）", () => {
  it("契約の月より前に亡くなる想定では、一時払の保険料を払わない", () => {
    const mk = (death: string) => {
      const req = household({ baseMonth: "2026-04", endYear: 2040, members: [member("h", "self", "1986-05", { sex: "male" }), member("w", "spouse", "1988-05")], relations: [spouse], periods: [period("p", { member: "h", from: "2009-04", annual: 6000000 })], insuranceContracts: [{ id: uid("ins"), template: "insurance.wholeLife", policyholder: W, insured: H, contractDate: "2028-01", currency: "JPY", deductionCategory: { type: "general", regime: "new" }, simple: { returnRate: "1.0" }, premium: { amount: 3000000, frequency: "single", payUntil: null }, coverages: [{ id: uid("cv"), role: "main", benefit: "death", amount: 5000000 }] }] });
      inp(req).contingencies = [{ id: uid("cg"), kind: "death", member: H, occurs: at(death) }];
      return (run(req).flows as Any[]).filter((f) => f.row === "cf.expense.insurance" && f.object === uid("ins")).reduce((s, f) => s + f.amount, 0);
    };
    expect(mk("2027-06")).toBe(0);
    expect(mk("2028-01")).toBe(3_000_000);
  });
});
