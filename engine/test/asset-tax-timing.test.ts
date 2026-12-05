// 資産の器と税の時期の不具合（0277）: 計算基準月より前に始まった受け取り・勤続期間の分からない一時金・計算基準月より前のその年の掛金と所得と利息・
// iDeCo の年金の課税の年・旧NISA の内訳・返済期間の過ぎたローン
import { describe, expect, it } from "vitest";
import { runEngine } from "../src/engine/run.ts";
import type { RetirementIncomeOutput } from "../src/sdk/index.ts";
import { box, household, member, modelHousehold, period, realPacks, uid } from "./helpers.ts";

type Req = ReturnType<typeof household>;
type Obj = Record<string, unknown>;
type Flow = { row: string; ym: string; amount: number; object?: string; formula?: string };
type Cell = { row: string; year: number; amount: number; object?: string };
const packs = realPacks();
const call = <T = Obj>(req: Req, component: string, input: unknown): T => runEngine(req, packs, { checkInternal: true, entry: { component, input } }).entryOutput as T;
const full = (req: Req) => runEngine(req, packs, { checkInternal: true });
const noticesOf = (r: ReturnType<typeof full>) => ((r.header as unknown as { notices?: { code: string; ids: string[] }[] }).notices ?? []).map((n) => `${n.code}|${n.ids.join(",")}`);
const flowsOf = (r: ReturnType<typeof full>) => r.flows as unknown as Flow[];
const cells = (r: ReturnType<typeof full>, row: string, year: number, object?: string) =>
  (r.table as unknown as Cell[]).filter((c) => (c.row === row || c.row.startsWith(`${row}.`)) && c.year === year && (object === undefined || c.object === object)).reduce((s, c) => s + c.amount, 0);
const at = (ym: string) => ({ at: ym });
const A = uid("a");
const withHousehold = (req: Req, f: (h: Obj) => void): Req => {
  f((req.input as unknown as Obj).household as Obj);
  return req;
};
const dep = (asOf: string, value = 5000000) => ({ id: uid("dep"), kind: "deposit", owner: A, marketValue: box(value), asOf, settlement: true, contributions: [] });

// ---- 1. 受け取りの始まりが計算基準月より前の iDeCo・小規模企業共済 ----
const IDECO = uid("ideco");
const ideco = (payout?: Obj, asOf = "2026-11") => ({ id: IDECO, kind: "ideco", owner: A, marketValue: box(8000000), asOf, enrolledSince: "2006-04", expectedReturn: "0", contributions: [], ...(payout !== undefined ? { payout } : {}) });
const MUTUAL = uid("mutual");
const mutual = (o: Obj) => ({ id: MUTUAL, kind: "smallBusinessMutualAid", owner: A, marketValue: box(15000000), asOf: "2026-11", enrolledSince: "2006-04", contributions: [], ...o });
const idecoHousehold = (baseMonth: string, birth: string, account: Obj, periods: Obj[] = []) =>
  household({ baseMonth, endYear: 2045, members: [member("a", "self", birth)], periods, accounts: [dep(baseMonth), account] });
const receivedFrom = (r: ReturnType<typeof full>, object: string) => flowsOf(r).filter((f) => f.object === object && f.row.startsWith("cf.income"));

describe("受け取りの始まりが計算基準月より前の iDeCo（0277 の1）", () => {
  it("60歳で退職した62歳で受け取りの入力が無い: 既定の始まり（退職の翌月）が過去なので、計算基準月に一時金で受け取る（前は受け取らずに残高が残った）", () => {
    const req = idecoHousehold("2026-12", "1964-06", ideco(), [period("p", { member: "a", from: "1987-04", to: "2024-06", annual: 6000000 })]);
    const r = full(req);
    expect(receivedFrom(r, IDECO).map((f) => [f.ym, f.row, f.amount])).toEqual([["2026-12", "cf.income.lumpSum.ideco", 8000000]]);
    expect(cells(r, "cf.balance.account.ideco", 2027)).toBe(0);
    expect(noticesOf(r)).toContain(`N_ASSUMED|account.idecoPayout,ideco.payoutStartBeforeBase,${IDECO}`);
    // 一時金の退職所得の税（勤続期間は加入の始まりから）
    const t = call<RetirementIncomeOutput>(req, "tax.retirementIncome", { member: A, year: 2026 });
    expect(t.revenue).toBe(8000000);
    expect(t.years).toBe(21);
  });

  it("一時金の始まり 2026-10・計算基準月 2026-12: 計算基準月に受け取る（始まりが計算基準月と同じときと同じ）", () => {
    const before = full(idecoHousehold("2026-12", "1964-06", ideco({ method: "lumpSum", start: at("2026-10") })));
    const same = full(idecoHousehold("2026-12", "1964-06", ideco({ method: "lumpSum", start: at("2026-12") })));
    expect(receivedFrom(before, IDECO).map((f) => [f.ym, f.amount])).toEqual([["2026-12", 8000000]]);
    expect(receivedFrom(same, IDECO).map((f) => [f.ym, f.amount])).toEqual([["2026-12", 8000000]]);
    expect(noticesOf(same).some((n) => n.includes("payoutStartBeforeBase"))).toBe(false);
  });

  it("年金で受け取り中（2024-04 から10年）: 残高を残りの8回で受け取る（前は計算基準年から10回）", () => {
    const req = idecoHousehold("2026-01", "1958-06", ideco({ method: "annuity", start: at("2024-04"), annuityYears: 10 }, "2025-12"));
    const plan = call<{ accounts: { start: string; method: string; annuityYears: number }[] }>(req, "account.idecoPayout", { member: A }).accounts[0];
    expect(plan).toMatchObject({ start: "2026-04", method: "annuity", annuityYears: 8 });
    const pays = receivedFrom(full(req), IDECO);
    expect(pays.map((f) => f.ym)).toEqual(["2026-04", "2027-04", "2028-04", "2029-04", "2030-04", "2031-04", "2032-04", "2033-04"]);
    expect(pays.every((f) => f.amount === 1000000)).toBe(true);
  });

  it("併用で始まりが過去: 一時金はもう受け取ったものとし、残高を年金の残りの回数で受け取る", () => {
    const req = idecoHousehold("2026-09", "1964-06", ideco({ method: "mixed", start: at("2026-04"), annuityYears: 5, lumpShare: "0.5" }, "2026-08"));
    const pays = receivedFrom(full(req), IDECO);
    expect(pays.map((f) => [f.ym, f.row, f.amount])).toEqual([
      ["2027-04", "cf.income.corporatePension.ideco", 2000000],
      ["2028-04", "cf.income.corporatePension.ideco", 2000000],
      ["2029-04", "cf.income.corporatePension.ideco", 2000000],
      ["2030-04", "cf.income.corporatePension.ideco", 2000000],
    ]);
  });
});

describe("受け取りの始まりが計算基準月より前の小規模企業共済（0277 の1）", () => {
  it("一括の始まり 2025-04（前の年）: 計算基準月に一括で受け取る（前は残高が消えて受け取りも無かった）", () => {
    const r = full(idecoHousehold("2026-12", "1964-06", mutual({ payout: { method: "lumpSum", start: at("2025-04") } })));
    expect(receivedFrom(r, MUTUAL).map((f) => [f.ym, f.row, f.amount])).toEqual([["2026-12", "cf.income.lumpSum.smallBusiness", 15000000]]);
    expect(noticesOf(r)).toContain(`N_ASSUMED|account.mutualAid,mutualAid.payoutStartBeforeBase,${MUTUAL}`);
  });

  it("一括の始まり 2026-10（計算基準月 2026-12 より前）: 計算基準月に受け取る", () => {
    const r = full(idecoHousehold("2026-12", "1964-06", mutual({ payout: { method: "lumpSum", start: at("2026-10") } })));
    expect(receivedFrom(r, MUTUAL).map((f) => [f.ym, f.amount])).toEqual([["2026-12", 15000000]]);
  });

  it("分割で受け取り中（2025-04 から10年・年6回）: 残高を残りの回数で受け取る", () => {
    const req = idecoHousehold("2026-12", "1964-06", mutual({ payout: { method: "annuity", start: at("2025-04"), annuityYears: 10 } }));
    const pays = receivedFrom(full(req), MUTUAL);
    // 2025-04〜2026-10 の10回は受け取り済み。2026-12 から残りの50回
    expect(pays.length).toBe(50);
    expect(pays[0]?.ym).toBe("2026-12");
    expect(pays.at(-1)?.ym).toBe("2035-02");
    expect(pays.reduce((s, f) => s + f.amount, 0)).toBe(15000000);
  });
});

// ---- 2. 勤続期間の分からない一時金 ----
describe("勤続期間の分からない一時金を短期退職手当等にしない（0277 の2）", () => {
  const mk = (benefit: Obj) =>
    withHousehold(
      household({ baseMonth: "2026-01", endYear: 2040, members: [member("a", "self", "1966-06")], periods: [period("p", { member: "a", from: "1989-04", to: "2031-06", annual: 6000000 })], accounts: [dep("2026-01")] }),
      (h) => (h.retirementBenefits = [benefit]),
    );
  const RB = uid("rb");

  it("勤め先も勤続期間も無く受け取る月だけの退職一時金2,000万円: 1/2 にして（短期の扱いにせず）、勤続期間を入れるよう知らせる", () => {
    const req = mk({ id: RB, member: A, kind: "lumpSum", paidAt: at("2031-07"), amount: box(20000000) });
    const t = call<RetirementIncomeOutput>(req, "tax.retirementIncome", { member: A, year: 2031 });
    expect(t.deduction).toBe(800000);
    // (2,000万−80万)×1/2。前は短期退職手当等で 150万＋(1,920万−300万)＝1,770万
    expect(t.income).toBe(9600000);
    expect(noticesOf(full(req))).toContain(`N_INPUT_REQUIRED|retirement.benefit,${RB},retirementBenefit.service`);
  });

  it("勤め先につないだ一時金は今までどおり（知らせなし）", () => {
    const req = mk({ id: RB, member: A, kind: "lumpSum", employment: uid("p"), amount: box(20000000) });
    expect(call<RetirementIncomeOutput>(req, "tax.retirementIncome", { member: A, year: 2031 }).years).toBe(43);
    expect(noticesOf(full(req)).some((n) => n.includes("retirementBenefit.service"))).toBe(false);
  });

  it("小規模企業共済の一括: 加入の始まりが無ければ積立の始まりから数える（前は勤続1年の短期）", () => {
    const acc = (o: Obj) => ({ id: MUTUAL, kind: "smallBusinessMutualAid", owner: A, marketValue: box(15000000), asOf: "2025-12", payout: { method: "lumpSum", start: at("2031-07") }, ...o });
    const base = (o: Obj) => household({ baseMonth: "2026-01", endYear: 2040, members: [member("a", "self", "1966-06")], accounts: [dep("2026-01"), acc(o)] });
    const withContrib = base({ contributions: [{ from: at("2006-04"), to: null, monthly: 70000 }] });
    const t = call<RetirementIncomeOutput>(withContrib, "tax.retirementIncome", { member: A, year: 2031 });
    // 2006-04〜2031-06 の303か月→26年
    expect(t.years).toBe(26);
    expect(noticesOf(full(withContrib))).toContain(`N_ASSUMED|account.mutualAid,mutualAid.lumpSumServiceEstimated,${MUTUAL}`);
    // 加入の始まりを入れたら知らせない
    const enrolled = base({ enrolledSince: "2006-04", contributions: [{ from: at("2006-04"), to: null, monthly: 70000 }] });
    expect(call<RetirementIncomeOutput>(enrolled, "tax.retirementIncome", { member: A, year: 2031 }).years).toBe(26);
    expect(noticesOf(full(enrolled)).some((n) => n.includes("lumpSumServiceEstimated"))).toBe(false);
    // 積立も無く残高がある器は、加入の始まりを推定する（働き方の期間が無いので20歳に達した月 1986-06 から。1986-06〜2031-06 の541か月→46年。
    // 前は残高の時点 2025-12 からの6年。blank-input-readings.test.ts）
    const none = base({ contributions: [] });
    expect(call<RetirementIncomeOutput>(none, "tax.retirementIncome", { member: A, year: 2031 }).years).toBe(46);
    expect(noticesOf(full(none))).toContain(`N_ASSUMED|account.mutualAid,mutualAid.enrolledSinceEstimated,${MUTUAL}`);
  });
});

// ---- 3. 計算基準月より前の、その年の掛金・所得・利息 ----
describe("計算基準月より前のその年の掛金・所得・利息も税に数える（0277 の3）", () => {
  const BIZ = uid("biz");
  const biz = { id: BIZ, member: A, from: at("2010-04"), to: null, type: "selfEmployed", business: { income: box(9000000) } };
  const mk = (baseMonth: string, f: (h: Obj) => void) =>
    withHousehold(household({ baseMonth, endYear: 2031, members: [member("a", "self", "1976-06")], periods: [biz], accounts: [dep("2026-01", 20000000)] }), f);
  const it2026 = (req: Req) => call<{ total: number }>(req, "incomeTax.annual", { member: A, year: 2026 }).total;
  const rt2027 = (req: Req) => call<{ total: number }>(req, "residentTax.annual", { member: A, fiscalYear: 2027 }).total;
  const variants: [string, (h: Obj) => void][] = [
    ["小規模企業共済の掛金（月7万円）", (h) => (h.accounts as Obj[]).push({ id: MUTUAL, kind: "smallBusinessMutualAid", owner: A, marketValue: box(10000000), asOf: "2025-12", enrolledSince: "2010-04", contributions: [{ from: at("2010-04"), to: null, monthly: 70000 }] })],
    ["国民年金基金の掛金（月3万円）", (h) => (h.retirementBenefits = [{ id: uid("npf"), member: A, kind: "nationalPensionFund", contributions: { monthly: 30000, from: at("2015-04"), to: at("2036-05") }, receipt: { method: "annuity", start: at("2041-06"), years: null, annualAmount: 300000 } }])],
    ["入るお金の行（副業・月5万円）", (h) => (h.incomeFlows = [{ id: uid("side"), kind: "sideJob", from: at("2022-01"), to: null, everyYears: 1, monthly: true, amount: box(50000) }])],
  ];
  for (const [label, f] of variants) {
    it(`${label}: 計算基準月を 2026-12 にしても 2027-01 にしても、2026年分の所得税と2027年度の住民税が同じ`, () => {
      const dec = mk("2026-12", f);
      const jan = mk("2027-01", f);
      const none = mk("2027-01", () => undefined);
      expect(it2026(dec)).toBe(it2026(jan));
      expect(rt2027(dec)).toBe(rt2027(jan));
      expect(it2026(jan)).not.toBe(it2026(none));
    });
  }

  it("共済の掛金・基金の掛金のお金の動きは計算基準月から（表に載るのは計算基準月からだけ）", () => {
    const req = mk("2026-12", (h) => {
      variants[0]?.[1](h);
      variants[1]?.[1](h);
    });
    const r = full(req);
    const rows = flowsOf(r).filter((x) => x.row === "cf.transfer.mutualAid" || x.row === "cf.taxSi.pension.fund");
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((x) => x.ym >= "2026-12")).toBe(true);
  });

  it("入るお金の行の所得（雑所得）は、計算基準年の2年前から数える（表は計算基準月から）", () => {
    const req = withHousehold(household({ baseMonth: "2026-09", endYear: 2030, members: [member("a", "self", "1980-06")], periods: [period("p", { member: "a", from: "2003-04", annual: 6000000 })], accounts: [dep("2026-01", 20000000)] }), (h) => {
      h.incomeFlows = [{ id: uid("m"), kind: "other", taxTreatment: "miscBusiness", from: at("2024-01"), to: null, everyYears: 1, monthly: true, amount: box(50000) }];
    });
    const byYear = call<{ byMember: { year: number; miscBusiness: number }[] }>(req, "income.flows", {}).byMember;
    expect(byYear.find((x) => x.year === 2026)?.miscBusiness).toBe(600000);
    expect(byYear.find((x) => x.year === 2025)?.miscBusiness).toBe(600000);
    expect(byYear.find((x) => x.year === 2024)?.miscBusiness).toBe(600000);
    expect(flowsOf(full(req)).filter((x) => x.object === uid("m")).every((x) => x.ym >= "2026-09")).toBe(true);
  });

  it("収益不動産の借入の利息: 計算基準月が12月でも、その年の1月からの利息を経費にする（前は計算基準月からの1か月分）", () => {
    const interest = (bm: string, keepBalance: boolean) => {
      const q = modelHousehold("rentalSample");
      Object.assign(q.input as unknown as Obj, { baseMonth: bm, endYear: 2030 });
      const debts = (q.input.household as unknown as { debts: Obj[] }).debts;
      if (!keepBalance) for (const d of debts) if (d.property !== undefined) {
        delete d.balance;
        delete d.balanceAsOf;
      }
      const out = runEngine(q, packs, { checkInternal: true, entry: { component: "asset.realEstate", input: {} } }).entryOutput as { properties: { income: { year: number; interest: number }[] }[] };
      return out.properties[0]?.income.find((i) => i.year === 2026)?.interest ?? 0;
    };
    expect(interest("2026-12", false)).toBe(interest("2026-01", false));
    // 今の残高（2026-10）から入れたローンも、残高の時点より前の利息を借入の条件からたどって数える（1年分の利息のおよそ）
    const dec = interest("2026-12", true);
    expect(dec).toBeGreaterThan(900000);
    expect(dec).toBeLessThan(1000000);
  });

  it("借入の利息（debt.schedule の interest）の年の額は、計算基準月からの分のまま（計算基準月より前の分は beforeBase に分ける）", () => {
    const q = modelHousehold("rentalSample");
    (q.input as unknown as Obj).baseMonth = "2026-12";
    const d = (q.input.household as unknown as { debts: Obj[] }).debts.find((x) => x.property !== undefined) as Obj;
    const out = runEngine(q, packs, { checkInternal: true, entry: { component: "debt.schedule", input: { object: d.id } } }).entryOutput as { interest: { year: number; amount: number; beforeBase?: number }[] };
    const y = out.interest.find((x) => x.year === 2026);
    // 12月の1か月分（残高およそ5,080万円×1.9%÷12）
    expect(y?.amount).toBeGreaterThan(75000);
    expect(y?.amount).toBeLessThan(85000);
    expect((y?.beforeBase ?? 0) + (y?.amount ?? 0)).toBeGreaterThan(900000);
  });
});

// ---- 4. iDeCo を年金で受け取るときの課税の年 ----
describe("iDeCo の年金の受け取りの年と、公的年金等の収入に入れる年をそろえる（0277 の4）", () => {
  const cases: [string, string, string, Obj][] = [
    ["受け取り中（2024-04 から10年）・計算基準月 2026-01", "2026-01", "1958-06", { method: "annuity", start: at("2024-04"), annuityYears: 10 }],
    ["計算基準月 2026-09・始まり 2026-04・5年", "2026-09", "1964-06", { method: "annuity", start: at("2026-04"), annuityYears: 5 }],
    ["ずれなし（計算基準月 2026-01・始まり 2026-04・5年）", "2026-01", "1964-06", { method: "annuity", start: at("2026-04"), annuityYears: 5 }],
  ];
  for (const [label, bm, birth, payout] of cases) {
    it(`${label}: どの回の受け取りも、その年の公的年金等の収入に入る（前は最後の回が非課税になった）`, () => {
      const req = household({ baseMonth: bm, endYear: 2040, members: [member("a", "self", birth)], accounts: [dep(bm), ideco(payout, "2025-12")] });
      const pays = call<{ payments: { ym: string; amount: number; kind: string }[] }>(req, "account.ideco", { member: A }).payments.filter((p) => p.kind === "annuity");
      expect(pays.length).toBeGreaterThan(0);
      for (const p of pays) {
        const y = Number(p.ym.slice(0, 4));
        const pp = call<{ revenue: number }>(req, "tax.publicPensionIncome", { member: A, year: y }).revenue;
        const old = call<{ payments: { ym: string; amount: number }[] }>(req, "pension.oldAge", { member: A }).payments.filter((x) => x.ym.startsWith(`${y}-`)).reduce((s, x) => s + x.amount, 0);
        expect([y, pp - old]).toEqual([y, p.amount]);
      }
    });
  }
});

// ---- 5. 旧NISA・ジュニアNISA の買付の年の内訳 ----
describe("旧NISA の買付の年の内訳が口座の時価・取得価額と合わないとき（0277 の5）", () => {
  const LN = uid("ln");
  const run = (legacy: Obj) =>
    full(
      withHousehold(household({ baseMonth: "2026-01", endYear: 2029, members: [member("a", "self", "1960-05")], accounts: [dep("2025-12", 1000000), { id: LN, kind: "legacyNisa", owner: A, asOf: "2025-12", expectedReturn: "0", contributions: [], ...legacy }] }), (h) => {
        h.livingExpenses = [{ id: uid("lv"), mode: "total", monthly: box(300000), growth: { kind: "none" } }];
      }),
    );
  const legacyRows = (r: ReturnType<typeof full>) => [2026, 2027, 2028, 2029].map((y) => cells(r, "cf.balance.account.legacyNisa", y, LN));

  it("内訳の取得価額が0（時価だけ入れた）で、非課税期間の前に全部取り崩す: 旧NISA の残高がマイナスにならない（前は −150万円が残った）", () => {
    const r = run({ marketValue: box(1500000), costBasis: box(1000000), lots: [{ vintageYear: 2023, regime: "general", costBasis: 0, marketValue: 1500000 }] });
    expect(legacyRows(r).every((v) => v >= 0)).toBe(true);
    expect(flowsOf(r).filter((f) => f.row === "cf.transfer.rollover").reduce((s, f) => s + f.amount, 0)).toBe(0);
  });

  it("内訳の行を足しただけ（取得価額0・時価0）: 口座の時価をその内訳の買付の年に買ったものとして、非課税期間の終わりに課税口座へ移す", () => {
    const r = run({ marketValue: box(20000000), withdrawalLockedUntil: at("2040-01"), lots: [{ vintageYear: 2019, regime: "general", costBasis: 0, marketValue: 0 }] });
    expect(cells(r, "cf.balance.account.legacyNisa", 2026, LN)).toBe(0);
    expect(flowsOf(r).filter((f) => f.row === "cf.transfer.rollover").reduce((s, f) => s + f.amount, 0)).toBe(20000000);
  });

  it("口座の時価が0で内訳に時価がある: 無いお金を課税口座へ移さない", () => {
    const r = run({ marketValue: box(0), lots: [{ vintageYear: 2022, regime: "general", costBasis: 1000000, marketValue: 3000000 }] });
    expect(legacyRows(r).every((v) => v >= 0)).toBe(true);
    expect(flowsOf(r).filter((f) => f.row === "cf.transfer.rollover").reduce((s, f) => s + f.amount, 0)).toBe(0);
  });

  it("内訳の時価の合計が口座の時価と同じなら、今までどおり", () => {
    const r = run({ marketValue: box(1500000), costBasis: box(1000000), lots: [{ vintageYear: 2022, regime: "general", costBasis: 1000000, marketValue: 1500000 }] });
    expect(flowsOf(r).filter((f) => f.row === "cf.transfer.withdrawal" && f.object === LN).reduce((s, f) => s + f.amount, 0)).toBe(1500000);
  });
});

// ---- 6. 返済期間が過ぎているのに残高のあるローン ----
describe("返済期間の過ぎたローン・最後の回のボーナス返済の分（0277 の6）", () => {
  const D = uid("d");
  const mk = (debt: Obj) =>
    withHousehold(household({ baseMonth: "2026-12", endYear: 2032, members: [member("a", "self", "1976-07")], periods: [period("p", { member: "a", from: "2000-04", annual: 6000000 })], accounts: [dep("2026-12")] }), (h) => {
      h.debts = [{ id: D, kind: "mortgage", debtors: [{ member: A, role: "primary" }], rateSchedule: [{ from: at("2000-01"), type: "fixed", rate: "0.01" }], ...debt }];
    });
  const paid = (r: ReturnType<typeof full>) => flowsOf(r).filter((f) => f.object === D && f.row.startsWith("cf.expense.housing.loan"));

  it("返済期間（2000-01 から300回）が過ぎて残高300万円（2026-11）: 計算基準月に残高と1か月の利息を一括で返し、知らせる（前は返済0円で消えた）", () => {
    const r = full(mk({ principal: 30000000, start: at("2000-01"), balance: box(3000000), balanceAsOf: "2026-11", repayment: { method: "equalPayment", termMonths: 300 } }));
    expect(paid(r).map((f) => [f.ym, f.amount])).toEqual([["2026-12", 3000000 + 2500]]);
    expect(cells(r, "cf.balance.debt", 2026)).toBe(0);
    expect(noticesOf(r)).toContain(`N_ASSUMED|debt.schedule,debt.termElapsed,${D}`);
  });

  it("残り3回でボーナス返済の割合0.3: 最後の回までにボーナス返済の分も返し終える（前は27万円が返されずに消えた）", () => {
    const r = full(mk({ principal: 30000000, start: at("2002-03"), balance: box(900000), balanceAsOf: "2026-12", repayment: { method: "equalPayment", termMonths: 300, bonusShare: "0.3" } }));
    const total = paid(r).reduce((s, f) => s + f.amount, 0);
    expect(total).toBeGreaterThanOrEqual(900000);
    expect(total).toBeLessThan(910000);
    expect(paid(r).at(-1)?.ym).toBe("2027-03");
    expect(cells(r, "cf.balance.debt", 2027)).toBe(0);
  });

  it("借りた月に債務者が亡くなる想定でも団信が効き、遺族は返さない（前は借りた月の事由を見ず、全額を返していた）", () => {
    const loan = { principal: 30000000, start: at("2030-04"), rateSchedule: [{ from: at("2030-04"), type: "fixed", rate: "0.01" }], repayment: { method: "equalPayment", termMonths: 420 }, creditLife: { covered: [A], events: ["death"] } };
    const dies = (ym: string) => {
      const req = mk(loan);
      (req.input as unknown as Obj).contingencies = [{ id: uid("death"), kind: "death", member: A, occurs: at(ym) }];
      return full(req);
    };
    const same = dies("2030-04");
    expect(paid(same).reduce((s, f) => s + f.amount, 0)).toBe(0);
    expect(cells(same, "cf.balance.debt", 2030)).toBe(0);
    // 対照: 借りた翌月に亡くなると、その月の返済の後に残高が消える（今までどおり）
    const next = dies("2030-05");
    expect(paid(next).map((f) => f.ym)).toEqual(["2030-05"]);
    expect(cells(next, "cf.balance.debt", 2030)).toBe(0);
  });
});
