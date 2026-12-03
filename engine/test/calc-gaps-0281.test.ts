// 計算のずれの直し（0281）: 退職済みの世帯の相場の下落・亡くなる人の車・個人年金の始まりの前の死亡給付・古い年度の定期便の額・
// 75歳を過ぎた受け取りの始まり・二次の相続の前の結婚の子
import { describe, expect, it } from "vitest";
import { runEngine } from "../src/engine/run.ts";
import type { EngineRequest } from "../src/engine/types.ts";
import type { PensionMonth } from "../src/sdk/contracts.ts";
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
const yearCell = (r: Any, row: string, year: number) => (r.annual as Any[]).filter((a) => a.row === row && a.year === year).reduce((s, a) => s + a.amount, 0);

const H = uid("h");
const W = uid("w");
const spouse = { type: "spouse", a: H, b: W, marriage: "legal", from: null, to: null };

describe("相場が下がった場合: 退職済みの世帯（0281）", () => {
  // 2020年3月に退職した本人（計算基準月 2026-04）。株100%の課税口座 1,000万円
  const mk = (stressTest?: Obj): Req => {
    const req = household({
      baseMonth: "2026-04",
      endYear: 2045,
      members: [member("h", "self", "1958-05", { sex: "male" })],
      periods: [period("p", { member: "h", from: "1980-04", to: "2020-03", annual: 5000000 })],
      accounts: [
        { id: uid("dep"), kind: "deposit", owner: H, marketValue: box(5e6), asOf: "2026-04", contributions: [] },
        { id: uid("tx"), kind: "taxable", owner: H, marketValue: box(10e6), costBasis: box(10e6), asOf: "2026-04", assetMix: [{ assetClass: "equity.global", share: "1" }], contributions: [] },
      ],
    });
    (inp(req).assumptions as Obj).assetReturns = { "equity.global": { default: "0" } };
    hh(req).livingExpenses = [{ id: uid("lv"), mode: "total", monthly: box(200000) }];
    if (stressTest !== undefined) inp(req).stressTest = stressTest;
    return req;
  };
  const taxable = (r: Any, y: number) => yearCell(r, "cf.balance.account.taxable", y);

  it("退職の年が計算基準年より前なら、計算基準年の年末に下げる（前は過ぎた年に下げて、何も変わらなかった）", () => {
    const base = run(mk());
    const drop = run(mk({ template: "marketDropAtRetirement", params: { drop: "0.3", assetClasses: ["equity.global"] } }));
    expect(drop.header.stressTest.params.year).toBe(2026);
    expect(drop.header.stressTest.params.requestedYear).toBe(2020);
    expect(taxable(drop, 2026)).toBe(Math.round(taxable(base, 2026) * 0.7));
    // 年を書いて渡しても（画面は退職の年を書く）、過ぎた年なら計算基準年に下げる
    const given = run(mk({ template: "marketDropAtRetirement", params: { year: 2015, drop: "0.3", assetClasses: ["equity.global"] } }));
    expect(given.header.stressTest.params.year).toBe(2026);
    expect(given.header.stressTest.params.requestedYear).toBe(2015);
    expect(taxable(given, 2026)).toBe(taxable(drop, 2026));
  });

  it("利回りが低いままの期間も、始まりが過ぎた年なら計算基準年から数える", () => {
    const low = run(mk({ template: "lowReturnPeriod", params: { year: 2015, years: 10, cap: "0" } }));
    expect(low.header.stressTest.params.year).toBe(2026);
    expect(low.header.stressTest.params.requestedYear).toBe(2015);
    expect(inp(mk()).stressTest).toBeUndefined();
  });

  it("これから退職する世帯は今までどおり退職の年（requestedYear は出さない）", () => {
    const req = mk({ template: "marketDropAtRetirement", params: { year: 2030, drop: "0.3" } });
    const r = run(req);
    expect(r.header.stressTest.params.year).toBe(2030);
    expect(r.header.stressTest.params.requestedYear).toBeUndefined();
  });
});

describe("相続税の目安: 計算基準年のうちに亡くなる人の車（0281）", () => {
  it("万一のときの扱いを入れていない亡くなる人の車も、亡くなった月の評価額で財産に入る（前は年末の行が無く抜けた）", () => {
    const base = modelHousehold("rentalSample");
    const self = (base.input.household.members as unknown as { id: string; kind: string }[]).find((m) => m.kind === "self")?.id as string;
    const car = (hh(base).cars as Any[]).find((c) => c.owner === self);
    expect(car.onContingency).toBeUndefined();
    const pointAt = (d: string) => {
      const q = clone(base);
      delete inp(q).protection;
      inp(q).inheritanceTax = {};
      inp(q).contingencies = [{ id: uid("cg"), kind: "death", member: self, occurs: at(d) }];
      return run(q).inheritanceTax.points[0];
    };
    const nov = pointAt("2026-11");
    const dec = pointAt("2026-12");
    // 12月に亡くなる想定は年末の行がある。11月は年末の行が無いので、亡くなった月の評価額（12月より1か月分高い）で入る
    const carOut = call(clone(base), "asset.car", {}).cars.find((c: Any) => c.object === car.id);
    const decValue = carOut.years.find((y: Any) => y.year === 2026).value;
    expect(decValue).toBeGreaterThan(0);
    expect(dec.assets.other).toBeGreaterThanOrEqual(decValue);
    expect(nov.assets.other - dec.assets.other).toBeGreaterThanOrEqual(0);
    expect(nov.assets.other - dec.assets.other).toBeLessThan(decValue / 12);
  });
});

describe("個人年金保険: 年金の始まりの前に亡くなったときの死亡給付（0281）", () => {
  const sample = () => {
    const q = modelHousehold("insuranceMaturityAnnuity");
    const c = (q.input.household.insuranceContracts as unknown as Any[]).find((x) => x.template === "insurance.privateAnnuity");
    return { q, c };
  };
  const withDeath = (q: Req, who: string, ym: string) => {
    const r = clone(q);
    delete inp(r).protection;
    inp(r).contingencies = [{ id: uid("cg"), kind: "death", member: who, occurs: at(ym) }];
    return r;
  };

  it("既定は払った保険料の合計を受取人が受け取る（前は何も受け取らなかった）", () => {
    const { q, c } = sample();
    expect(c.policyholder).toBe(c.insured);
    const req = withDeath(q, c.insured, "2035-06");
    const out = call(req, "insurance.policy", { object: c.id });
    const death = (out.receipts as Any[]).filter((x) => x.kind === "death");
    // 亡くならない表の2035年末の払込保険料の累計（12月まで）
    const paid = (call(clone(q), "insurance.policy", { object: c.id }).years as Any[]).find((y) => y.year === 2035).paid as number;
    expect(death.length).toBeGreaterThan(0);
    expect(death.reduce((s, x) => s + x.amount, 0)).toBeGreaterThan(0);
    // 亡くなった月（6月）までに払った保険料。年末の累計（12月まで）より6か月分少ない
    expect(death.reduce((s, x) => s + x.amount, 0)).toBe(paid - 15000 * 6);
    expect(death.every((x) => x.taxClass === "inheritance")).toBe(true);
    // 相続税の目安: 契約者が亡くなった人なので、死亡保険金（みなし相続財産）に入る
    const inh = clone(req);
    inp(inh).inheritanceTax = {};
    const p = run(inh).inheritanceTax.points[0];
    expect(p.assets.insurance).toBeGreaterThanOrEqual(paid - 15000 * 6);
  });

  it("入れた額があればその額。0円なら受け取らない。年金の始まりの後は受け取らない", () => {
    const { q, c } = sample();
    const set = (v: number) => {
      const r = clone(q);
      const x = (hh(r).insuranceContracts as Any[]).find((y) => y.id === c.id);
      x.coverages.find((y: Any) => y.benefit === "annuity").deathBeforeStart = v;
      return r;
    };
    const death = (req: Req, ym: string) =>
      (call(withDeath(req, c.insured, ym), "insurance.policy", { object: c.id }).receipts as Any[]).filter((x) => x.kind === "death").reduce((s, x) => s + x.amount, 0);
    expect(death(set(3_000_000), "2035-06")).toBe(3_000_000);
    expect(death(set(0), "2035-06")).toBe(0);
    expect(death(q, "2047-06")).toBe(0);
  });

  it("必要保障額の加入中の死亡保険金に入る（年金の始まりの前の年）", () => {
    const { q, c } = sample();
    const out = call(clone(q), "insurance.policy", { object: c.id });
    const y2035 = (out.years as Any[]).find((y) => y.year === 2035);
    expect(y2035.deathBenefit).toBe(y2035.paid);
    const y2047 = (out.years as Any[]).find((y) => y.year === 2047);
    expect(y2047.deathBenefit).toBe(0);
  });
});

describe("年金: 令和6年度以前の定期便の額（0281）", () => {
  // 1971年5月生まれ、1994年4月から厚生年金で勤め続ける。50歳以上の定期便（同じ額）を、作成の年度だけ変える
  const mk = (asOf: string) => {
    const req = household({
      baseMonth: "2026-06",
      endYear: 2045,
      members: [member("h", "self", "1971-05", { sex: "male" })],
      periods: [period("p", { member: "h", from: "1994-04", annual: 6000000, bonus: 0 })],
    });
    hh(req).pensionRecords = [{ id: uid("rec"), member: H, kind: "statementOver50", asOf, months: { basic: 373, employee: 339 }, amounts: { basic: box(780000), employee: box(1200000) } }];
    return req;
  };
  const at66 = (req: Req) => (call<{ months: PensionMonth[] }>(req, "pension.oldAgeBase", { member: H }).months.find((x) => x.month === "2037-06") as PensionMonth).basic;

  it("令和6年度（2024年度）の定期便の額は、令和7年度の額より改定の分だけ低い水準として読む（前は令和7年度の水準とみなした）", () => {
    const fy2025 = at66(mk("2025-06"));
    const fy2024 = at66(mk("2024-06"));
    const fy2022 = at66(mk("2022-06"));
    // 改定率 令和6年度 1.045・令和7年度 1.065・令和4年度 0.996（昭和31年4月2日以後生まれ）
    expect(fy2024 / fy2025).toBeCloseTo(1.065 / 1.045, 3);
    expect(fy2022 / fy2025).toBeCloseTo(1.065 / 0.996, 3);
  });
});

describe("年金: 75歳を過ぎた受け取りの始まり（国民年金法28条2項・厚生年金保険法44条の3第2項。0281）", () => {
  // 1961年6月生まれ（75歳に達する月は2036年6月）
  const mk = (claim: string) => {
    const req = household({ baseMonth: "2026-01", endYear: 2045, members: [member("h", "self", "1961-06", { sex: "male" })], periods: [period("p", { member: "h", from: "1984-04", to: "2026-05", annual: 6000000 })] });
    hh(req).pensionRecords = [{ id: uid("rec"), member: H, kind: "statementOver50", asOf: "2025-06", months: { basic: 480, employee: 494 }, amounts: { basic: box(831700), employee: box(1300000) }, claim: { basic: at(claim), employee: at(claim) } }];
    return req;
  };
  const months = (req: Req) => call<{ months: PensionMonth[] }>(req, "pension.oldAgeBase", { member: H }).months.filter((x) => x.basic > 0 || x.employee > 0);

  it("76歳から受け取ると入れても、75歳に達した日に申出をしたとみなし、その翌月から75歳の額で受け取る", () => {
    const at75 = months(mk("2036-07"));
    const at76 = months(mk("2037-07"));
    expect(at75[0]?.month).toBe("2036-07");
    expect(at76[0]?.month).toBe("2036-07");
    expect(at76[0]?.basic).toBe(at75[0]?.basic);
    expect(at76[0]?.employee).toBe(at75[0]?.employee);
    const r = runEngine(mk("2037-07"), realPacks(), { checkInternal: true, entry: { component: "pension.oldAgeBase", input: { member: H } } });
    expect((r.header as Any).notices.some((n: Any) => n.ids.includes("pension.deferral.maxAge"))).toBe(true);
  });
});

describe("相続税の目安: 二次の相続の相続人（民法887条・相続税法15条。0281）", () => {
  // 夫婦と、夫婦の子1人（世帯の中）と、本人の前の結婚の子（世帯の外。配偶者とは養子縁組をしていない）
  const mk = (): Req => {
    const req = household({
      baseMonth: "2026-01",
      endYear: 2040,
      members: [
        member("h", "self", "1960-04", { sex: "male" }),
        member("w", "spouse", "1966-04"),
        member("c1", "child", "1995-05"),
        { id: uid("prev"), kind: "child", birth: { birthYearMonth: "1988-05", bornOnFirst: false }, sex: "female", joins: null, leaves: null, expected: false, outside: { of: H, periods: [] } },
      ],
      relations: [spouse],
      accounts: [{ id: uid("dep"), kind: "deposit", owner: H, marketValue: box(100e6), asOf: "2026-01", contributions: [] }],
    });
    inp(req).inheritanceTax = { points: ["now", "bothAfter"], lastSurvivor: W };
    return req;
  };

  it("前の結婚の子は、先に亡くなる親の相続人で、後に亡くなる配偶者の相続人ではない（前は二次の相続人に数えた）", () => {
    const pts = run(mk()).inheritanceTax.points as Any[];
    const nowH = pts.find((p) => p.point === "now" && p.decedent === H);
    expect(nowH.heirs.map((x: Any) => x.member)).toContain(uid("prev"));
    const nowW = pts.find((p) => p.point === "now" && p.decedent === W);
    expect(nowW.heirs.map((x: Any) => x.member)).not.toContain(uid("prev"));
    const both = pts.find((p) => p.point === "bothAfter");
    expect(both.decedent).toBe(W);
    expect(both.heirs.map((x: Any) => x.member)).toEqual([uid("c1")]);
    expect(both.heirCount).toBe(1);
  });

  it("親子の関係（parentOf）で配偶者の子になっている子（養子縁組をした子）は、二次の相続人に数える", () => {
    const req = mk();
    (hh(req).relations as Any[]).push({ type: "parentOf", parent: H, child: uid("c1") }, { type: "parentOf", parent: W, child: uid("c1") }, { type: "parentOf", parent: H, child: uid("prev") }, { type: "parentOf", parent: W, child: uid("prev") });
    const both = (run(req).inheritanceTax.points as Any[]).find((p) => p.point === "bothAfter");
    expect(both.heirs.map((x: Any) => x.member).sort()).toEqual([uid("c1"), uid("prev")].sort());
  });
});
