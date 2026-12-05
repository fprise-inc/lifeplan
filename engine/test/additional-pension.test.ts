// 付加年金（0283）: 第1号被保険者が国民年金の保険料に月400円（付加保険料）を上乗せして納めると、老齢基礎年金に 200円×付加保険料の納付月数 の
// 年額が上乗せされる（国民年金法43条・44条・87条の2）。繰上げ・繰下げの率は付加年金にもかかる（46条2項・附則9条の2第6項）。国民年金基金の
// 加入員は納められない（87条の2第1項）。死亡一時金には付加保険料の納付月数が36月以上なら8,500円を足す（52条の4第2項）
import { describe, expect, it } from "vitest";
import { runEngine } from "../src/engine/run.ts";
import type { EngineRequest } from "../src/engine/types.ts";
import type { PensionOutput, PremiumOutput, SurvivorPensionOutput } from "../src/sdk/contracts.ts";
import { box, household, member, realPacks, uid } from "./helpers.ts";

type Req = EngineRequest;
type Obj = Record<string, unknown>;
const A = uid("ap.a");
const B = uid("ap.b");
const at = (ym: string) => ({ at: ym });
const packs = realPacks();
const result = (req: Req, component: string, input: unknown) => runEngine(req, packs, { checkInternal: true, entry: { component, input } });
const call = <T>(req: Req, component: string, input: unknown): T => result(req, component, input).entryOutput as T;
const notices = (r: { header: unknown }) => (r.header as { notices: { code: string; ids: string[] }[] }).notices;
const basicAt = (req: Req, who: string, ym: string) => call<PensionOutput>(req, "pension.oldAgeBase", { member: who }).months.find((x) => x.month === ym)?.basic ?? 0;
const premiums = (req: Req, who: string, formula: string) => call<PremiumOutput>(req, "socialInsurance.nationalPension", { member: who, fromYear: 2026 }).flows.filter((f) => f.formula === formula);
const ADD = "socialInsurance.nationalPension.additional";

/**
 * 自営業の本人 A（1976年5月生まれ・2026年4月に49歳）。ap は付加年金の欄、claim は受け取りの始まり、o.fund は国民年金基金の掛金。
 * 記録は50歳未満の定期便（月数から老齢基礎年金を計算する。recordKind を渡せばその型で、老齢基礎年金の額 780,000円をそのまま使う）。
 * 額をそのまま使う記録（50歳以上の定期便・見込額だけ）のこれまでの月数は blank-input-readings.test.ts
 */
function selfEmployed(o: { ap?: Obj; claim?: string; fund?: { from: string; to: string | null }; recordKind?: string; birth?: string; end?: number } = {}): Req {
  const req = household({
    baseMonth: "2026-04",
    endYear: o.end ?? 2048,
    members: [member("ap.a", "self", o.birth ?? "1976-05", { sex: "male", ...(o.ap !== undefined ? { additionalPension: o.ap } : {}) })],
    periods: [{ id: uid("ap.biz"), member: A, from: at("2000-04"), to: null, type: "selfEmployed", business: { income: box(5000000) } }],
  });
  const h = req.input.household as unknown as Obj;
  h.pensionRecords = [
    {
      id: uid("ap.rec"),
      member: A,
      kind: o.recordKind ?? "statementUnder50",
      asOf: "2026-04",
      ...(o.recordKind === undefined ? { months: { basic: 312, employee: 0 }, amounts: { basic: box(507000), employee: box(0) } } : { amounts: { basic: box(780000), employee: box(0) } }),
      ...(o.claim !== undefined ? { claim: { basic: at(o.claim), employee: at(o.claim) } } : {}),
    },
  ];
  if (o.fund !== undefined)
    h.retirementBenefits = [{ id: uid("ap.npf"), member: A, kind: "nationalPensionFund", contributions: { monthly: 20000, from: at(o.fund.from), to: o.fund.to === null ? null : at(o.fund.to) }, receipt: { method: "annuity", start: at("2041-06"), years: null, annualAmount: 240000 } }];
  return req;
}

describe("付加保険料（月400円。国民年金法87条の2）", () => {
  it("「これから納める」にした第1号の人は、第1号の月に400円を翌月に払う（定額の保険料と同じ行・社会保険料控除）", () => {
    const req = selfEmployed({ ap: { paying: true } });
    const flows = premiums(req, A, ADD);
    expect(flows.length).toBeGreaterThan(0);
    expect(flows.every((f) => f.amount === 400 && f.row === "cf.taxSi.pension")).toBe(true);
    // 2026年4月分は5月に払う
    expect(flows.find((f) => f.ym === "2026-05")).toMatchObject({ amount: 400, accrualYear: 2026 });
    // 60歳になる前の月（2036年4月分）まで。60歳に達した月からは第1号でない
    expect(flows.at(-1)?.ym).toBe("2036-05");
    // 社会保険料控除に入る（2027年に払った社会保険料が、納めない人より 400円×12 多い）
    const paid = (r: Req) => call<PremiumOutput>(r, "socialInsurance.nationalPension", { member: A, fromYear: 2026 }).paidByYear?.find((x) => x.year === 2027)?.amount ?? 0;
    expect(paid(req) - paid(selfEmployed())).toBe(4800);
  });

  it("欄が無い・「これから納める」にしていない人は払わない", () => {
    expect(premiums(selfEmployed(), A, ADD)).toEqual([]);
    expect(premiums(selfEmployed({ ap: { paidMonths: 120 } }), A, ADD)).toEqual([]);
    expect(premiums(selfEmployed({ ap: { paidMonths: 120, paying: false } }), A, ADD)).toEqual([]);
  });

  it("国民年金基金の掛金を出す月は納めない（基金の加入員は付加保険料を納められない）と知らせる", () => {
    const req = selfEmployed({ ap: { paying: true }, fund: { from: "2028-01", to: "2030-12" } });
    const yms = premiums(req, A, ADD).map((f) => f.ym);
    // 2027年12月分（2028年1月払い）までと、2031年1月分（2月払い）から
    expect(yms).toContain("2028-01");
    expect(yms).not.toContain("2028-02");
    expect(yms).not.toContain("2031-01");
    expect(yms).toContain("2031-02");
    expect(notices(result(req, "socialInsurance.nationalPension", { member: A, fromYear: 2026 }))).toContainEqual({ code: "N_ASSUMED", ids: ["socialInsurance.nationalPension", "pension.additional.nationalPensionFund", A] });
  });
});

describe("付加年金（200円×付加保険料の納付月数。国民年金法44条）", () => {
  const N65 = "2041-06"; // 65歳に達した月（2041年5月）の翌月

  it("これまでの納付月数だけ: 65歳から老齢基礎年金に 200円×月数 を足す（改定率はかけない）", () => {
    const none = basicAt(selfEmployed(), A, N65);
    expect(none).toBeGreaterThan(0);
    expect(basicAt(selfEmployed({ ap: { paidMonths: 120 } }), A, N65) - none).toBe(24000);
    // 何年たっても同じ額（改定率をかけない）
    expect(basicAt(selfEmployed({ ap: { paidMonths: 120 } }), A, "2047-06") - basicAt(selfEmployed(), A, "2047-06")).toBe(24000);
  });

  it("これから納める月も数える（計算基準月から60歳になる前の月までの第1号の月）", () => {
    const paying = selfEmployed({ ap: { paidMonths: 24, paying: true } });
    const future = premiums(paying, A, ADD).filter((f) => f.ym > "2026-04").length;
    expect(future).toBe(121); // 2026年4月分〜2036年4月分
    expect(basicAt(paying, A, N65) - basicAt(selfEmployed(), A, N65)).toBe(200 * (24 + future));
  });

  it("繰下げは老齢基礎年金と同じ率で増え、繰上げは同じ率で減る", () => {
    // 70歳から（60か月の繰下げ。0.7%×60＝42%増）
    const late = "2046-06";
    expect(basicAt(selfEmployed({ ap: { paidMonths: 120 }, claim: late }), A, late) - basicAt(selfEmployed({ claim: late }), A, late)).toBe(34080);
    // 60歳から（60か月の繰上げ。0.4%×60＝24%減）。第1号の期間は60歳に達するまでなので、これから納める月も60歳の前まで
    const early = "2036-06";
    expect(basicAt(selfEmployed({ ap: { paidMonths: 120 }, claim: early }), A, early) - basicAt(selfEmployed({ claim: early }), A, early)).toBe(18240);
  });

  it("受給中の記録（年金額改定通知書）は、通知書の額に付加年金が含まれるとみなして足さず、知らせる", () => {
    const old = (ap?: Obj) => selfEmployed({ birth: "1958-05", recordKind: "receiving", ...(ap !== undefined ? { ap } : {}), end: 2030 });
    expect(basicAt(old({ paidMonths: 120 }), A, "2027-06")).toBe(basicAt(old(), A, "2027-06"));
    expect(notices(result(old({ paidMonths: 120 }), "pension.oldAgeBase", { member: A }))).toContainEqual({ code: "N_ASSUMED", ids: ["pension.oldAgeBase", "pension.additional.receiving", A] });
  });
});

describe("死亡一時金の付加保険料の加算（8,500円。国民年金法52条の4第2項）", () => {
  /** 自営業の夫 A（第1号の記録）が 2030年6月に亡くなり、子のいない妻 B が死亡一時金を受ける（遺族基礎年金は無く、婚姻が10年未満なので寡婦年金も無い） */
  function widow(ap?: Obj): Req {
    const req = household({
      baseMonth: "2026-04",
      endYear: 2032,
      members: [member("ap.a", "self", "1981-05", { sex: "male", ...(ap !== undefined ? { additionalPension: ap } : {}) }), member("ap.b", "spouse", "1982-08", { sex: "female" })],
      relations: [{ type: "spouse", a: A, b: B, marriage: "legal", from: at("2024-04"), to: null }],
      periods: [{ id: uid("ap.biz"), member: A, from: at("2003-04"), to: null, type: "selfEmployed", business: { income: box(5000000) } }],
    });
    const input = req.input as unknown as Obj;
    (input.household as Obj).pensionRecords = [
      { id: uid("ap.rec"), member: A, kind: "history", asOf: "2026-03", history: [{ from: "2003-04", to: "2026-03", category: "national1" }] },
    ];
    input.contingencies = [{ id: uid("ap.cg"), kind: "death", member: A, occurs: at("2030-06") }];
    return req;
  }
  const lump = (req: Req) => call<SurvivorPensionOutput>(req, "pension.survivor", { member: B }).lumpSum;

  it("付加保険料の納付月数（これまで＋死亡の月の前の月まで）が36月以上なら 8,500円を足す", () => {
    const base = lump(widow());
    expect(base).toBeGreaterThan(0);
    expect(lump(widow({ paidMonths: 36 })) - base).toBe(8500);
    // これまで 0か月でも、計算基準月から死亡の前の月まで（2026年4月〜2030年5月の50か月）納めれば足す
    expect(lump(widow({ paying: true })) - base).toBe(8500);
  });

  it("36月に満たなければ足さない", () => {
    expect(lump(widow({ paidMonths: 35 }))).toBe(lump(widow()));
  });
});
