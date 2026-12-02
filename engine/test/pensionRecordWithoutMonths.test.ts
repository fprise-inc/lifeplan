// 加入月数の無い年金の記録（見込額だけ・受給中）と、遺族厚生年金・障害厚生年金の報酬比例の基・繰上げの後の加入（0276）
// - 見込額（65歳までの加入を含む額）や今の年金額を「死亡・障害の月までの実績」として使わない。月数の無い記録に300月のみなしをかけない
// - 月数の無い見込額だけ・受給中の記録は、受給資格期間25年以上・厚生年金240月以上とみなす（遺族年金・加給年金・振替加算）。支援給付金の月数は額から逆算
// - 50歳以上の定期便の見込額（60歳まで入り続けた額）は、死亡の月から60歳までの分を引く
// - 繰上げの後の加入は、退職改定か65歳で足す。減額は請求の月の前の月までの加入の額に掛ける（厚生年金保険法施行令6条の3）
import { describe, expect, it } from "vitest";
import { runEngine } from "../src/engine/run.ts";
import type { EngineRequest } from "../src/engine/types.ts";
import type { DisabilityPensionOutput, PensionOutput, SurvivorPensionOutput } from "../src/sdk/contracts.ts";
import { box, household, member, period, realPacks, uid } from "./helpers.ts";

type Obj = Record<string, unknown>;
const A = uid("rwm.a");
const W = uid("rwm.w");
const C = uid("rwm.c");
const result = (req: EngineRequest, component: string, input: unknown) => runEngine(req, realPacks(), { checkInternal: true, entry: { component, input } });
const call = <T>(req: EngineRequest, component: string, input: unknown): T => result(req, component, input).entryOutput as T;
const noticeIds = (req: EngineRequest, component: string, input: unknown) =>
  (result(req, component, input).header as unknown as { notices: { code: string; ids: string[] }[] }).notices.map((n) => `${n.code}|${n.ids.join("|")}`);
const survivorEmployee = (req: EngineRequest, death?: { member: string; month: string }) =>
  call<SurvivorPensionOutput>(req, "pension.survivor", { member: W, ...(death !== undefined ? { death } : {}) }).months[0]?.employee ?? 0;
const oldAge = (req: EngineRequest, who: string, ym: string) => call<PensionOutput>(req, "pension.oldAgeBase", { member: who }).months.find((x) => x.month === ym);

/** 夫 A・妻 W（専業主婦）・子 C の世帯。record は夫の加入の記録、contingency は夫の万一の想定 */
function family(o: { aBirth: string; wBirth: string; child?: string; end: number; periods?: Obj[]; record?: Obj; contingency?: Obj }): EngineRequest {
  const req = household({
    baseMonth: "2026-12",
    endYear: o.end,
    members: [
      member("rwm.a", "self", o.aBirth, { sex: "male" }),
      member("rwm.w", "spouse", o.wBirth, { sex: "female" }),
      ...(o.child !== undefined ? [member("rwm.c", "child", o.child)] : []),
    ],
    relations: [{ type: "spouse", a: A, b: W, marriage: "legal", from: null, to: null }],
    ...(o.periods !== undefined ? { periods: o.periods } : {}),
  });
  const input = req.input as unknown as Obj;
  if (o.record !== undefined) (input.household as Obj).pensionRecords = [{ id: uid("rwm.rec"), member: A, ...o.record }];
  if (o.contingency !== undefined) input.contingencies = [{ id: uid("rwm.cont"), member: A, ...o.contingency }];
  return req;
}

describe("見込額だけの記録の遺族厚生年金・障害厚生年金は、65歳までの見込額でなく死亡・障害認定日の月までの加入から（0276）", () => {
  // 36歳・年収600万円の会社員（2013年4月から）。妻は専業主婦、子は2020年生まれ。2028年6月に亡くなる・障害2級
  const young = (record: Obj | undefined, contingency?: Obj) =>
    family({
      aBirth: "1990-06",
      wBirth: "1992-08",
      child: "2020-05",
      end: 2060,
      periods: [period("rwm.p", { member: "rwm.a", from: "2013-04", to: "2055-06", annual: 6000000, bonus: 0 })],
      record,
      contingency: contingency ?? { kind: "death", occurs: { at: "2028-06" } },
    });
  const projection = { kind: "projection", asOf: "2026-06", amounts: { basic: box(847300), employee: box(1450000) } };
  const projectionMonths = { ...projection, months: { basic: 193, employee: 159 } };

  it("遺族厚生年金は、記録の無い人（働き方の期間からの推計）と同じ額（前は見込額×300÷月数で 1,418万円/年）", () => {
    const estimated = survivorEmployee(young(undefined));
    expect(estimated).toBeGreaterThan(500000);
    expect(estimated).toBeLessThan(800000);
    expect(survivorEmployee(young(projection))).toBe(estimated);
    // 月数を入れた見込額だけの記録も、見込額は65歳までの加入を含むので使わない
    expect(survivorEmployee(young(projectionMonths))).toBe(estimated);
    expect(noticeIds(young(projection), "pension.survivor", { member: W })).toContain("N_ESTIMATED|pension.survivor|pension.record.projectionAccrual|" + A);
  });

  it("亡くならない世界で「この月に亡くなったら」を見るとき（必要保障額）も同じ", () => {
    const what = { member: A, month: "2028-06" };
    const noEvent = (record: Obj | undefined) => {
      const r = young(record);
      delete (r.input as unknown as Obj).contingencies;
      return r;
    };
    expect(survivorEmployee(noEvent(projection), what)).toBe(survivorEmployee(noEvent(undefined), what));
  });

  it("障害厚生年金（2級）も、記録の無い人と同じ額", () => {
    const disability = { kind: "disability", occurs: { at: "2028-06" }, grade: 2 };
    const emp = (record: Obj | undefined) => call<DisabilityPensionOutput>(young(record, disability), "pension.disability", { member: A }).months[0]?.employee ?? 0;
    const estimated = emp(undefined);
    expect(estimated).toBeGreaterThan(800000);
    expect(estimated).toBeLessThan(1300000);
    expect(emp(projection)).toBe(estimated);
  });
});

describe("受給中の記録で加入月数が無い人（0276）", () => {
  // 夫 1959年6月生まれ（67歳）・妻 1962年8月生まれ。今の年金額は老齢基礎 847,300円・老齢厚生 1,500,000円
  const receiving = { kind: "receiving", asOf: "2026-06", amounts: { basic: box(847300), employee: box(1500000) } };
  const withMonths = { ...receiving, months: { basic: 480, employee: 480 } };

  it("在職中に亡くなっても、今の年金額に300月のみなしをかけない（前は 1,540万円/年）", () => {
    const working = (record: Obj) =>
      family({
        aBirth: "1959-06",
        wBirth: "1962-08",
        end: 2040,
        periods: [period("rwm.p", { member: "rwm.a", from: "2000-04", to: "2030-03", annual: 7200000, type: "executive" })],
        record,
        contingency: { kind: "death", occurs: { at: "2028-06" } },
      });
    const v = survivorEmployee(working(receiving));
    expect(v).toBeLessThan(1500000);
    expect(v).toBe(survivorEmployee(working(withMonths)));
  });

  it("退職後に亡くなると、長期要件（25年以上）を満たすとみなして遺族厚生年金が出る（前は0円）", () => {
    const retired = (record: Obj) => family({ aBirth: "1959-06", wBirth: "1962-08", end: 2036, record, contingency: { kind: "death", occurs: { at: "2028-06" } } });
    const v = survivorEmployee(retired(receiving));
    expect(v).toBeGreaterThan(0);
    expect(v).toBe(survivorEmployee(retired(withMonths)));
    expect(noticeIds(retired(receiving), "pension.survivor", { member: W })).toContain("N_ASSUMED|pension.survivor|pension.record.monthsMissing|" + A);
  });

  it("配偶者の加給年金が付き、妻の振替加算も付く（厚生年金240月以上とみなす。前はどちらも出なかった）", () => {
    // 妻 1964年8月生まれ（62歳。65歳になるのは2029年8月）
    const couple = (record: Obj) => family({ aBirth: "1959-06", wBirth: "1964-08", end: 2036, record });
    const husband = oldAge(couple(receiving), A, "2026-12");
    expect(husband?.spouseSupplement).toBe(423700);
    const wifeWith = oldAge(couple(withMonths), W, "2029-09")?.basic ?? 0;
    expect(oldAge(couple(receiving), W, "2029-09")?.basic).toBe(wifeWith);
    expect(wifeWith).toBeGreaterThan(847300);
    expect(noticeIds(couple(receiving), "pension.oldAgeBase", { member: A })).toContain("N_ASSUMED|pension.oldAgeBase|pension.record.monthsMissing|" + A);
  });

  it("年金生活者支援給付金は、納付済の月数を老齢基礎年金の額から逆算して出す（前は月数0で出なかった）", () => {
    const single = (record: Obj) => {
      const req = household({ baseMonth: "2026-12", endYear: 2030, members: [member("rwm.a", "self", "1955-03", { sex: "female" })] });
      (req.input as unknown as { household: Obj }).household.pensionRecords = [{ id: uid("rwm.rec"), member: A, ...record }];
      return req;
    };
    const missing = call<{ flows: { ym: string; amount: number }[] }>(single({ kind: "receiving", asOf: "2026-06", amounts: { basic: box(700000), employee: box(0) } }), "pension.supplementaryBenefit", { member: A }).flows;
    const given = call<{ flows: { ym: string; amount: number }[] }>(
      single({ kind: "receiving", asOf: "2026-06", months: { basic: 396, employee: 0 }, amounts: { basic: box(700000), employee: box(0) } }),
      "pension.supplementaryBenefit",
      { member: A },
    ).flows;
    expect(missing.length).toBeGreaterThan(0);
    // 70万円÷満額×480 の端数を切り捨てた月数（396〜397月）なので、月数を入れたときとの差は1か月分まで
    expect(Math.abs((missing[0]?.amount ?? 0) - (given[0]?.amount ?? 0))).toBeLessThan(40);
  });
});

describe("50歳以上の定期便の遺族厚生年金は、死亡の月までの加入から（60歳まで入り続けた見込額のままにしない。0276）", () => {
  // 夫 1975年6月生まれ（51歳）・年収600万円の会社員。2028年6月に亡くなる
  const mid = (record: Obj | undefined, withEvent: boolean) =>
    family({
      aBirth: "1975-06",
      wBirth: "1978-08",
      child: "2015-05",
      end: 2060,
      periods: [period("rwm.p", { member: "rwm.a", from: "1998-04", to: "2040-06", annual: 6000000, bonus: 0 })],
      record,
      ...(withEvent ? { contingency: { kind: "death", occurs: { at: "2028-06" } } } : {}),
    });
  const over50 = { kind: "statementOver50", asOf: "2026-06", months: { basic: 373, employee: 339 }, amounts: { basic: box(847300), employee: box(1271583) } };

  it("必要保障額（「この月に亡くなったら」）でも、万一の想定で亡くなるときと同じ額（前は22%多かった）", () => {
    const what = { member: A, month: "2028-06" };
    const inEvent = survivorEmployee(mid(over50, true));
    expect(survivorEmployee(mid(over50, false), what)).toBe(inEvent);
    expect(inEvent).toBe(survivorEmployee(mid(undefined, true)));
  });
});

describe("繰上げで受け取りながら働くと、請求の後の加入は退職改定か65歳で足す（0276）", () => {
  // 1968年6月生まれ・1991年4月から年収600万円。60歳（2028年7月）から繰上げ
  const one = (to: string, claim: boolean) =>
    household({
      baseMonth: "2026-12",
      endYear: 2045,
      members: [member("rwm.a", "self", "1968-06", { sex: "male", ...(claim ? { pensionClaim: { basic: { at: "2028-07" }, employee: { at: "2028-07" } } } : {}) })],
      periods: [period("rwm.p", { member: "rwm.a", from: "1991-04", to, annual: 6000000, bonus: 0 })],
    });
  const emp = (req: EngineRequest, ym: string) => oldAge(req, A, ym)?.employee ?? 0;

  it("働いている間は請求の時点の額のまま（前は65歳までの加入を最初から入れていた）", () => {
    expect(emp(one("2033-06", true), "2028-07")).toBe(emp(one("2028-06", true), "2028-07"));
    expect(emp(one("2033-06", true), "2033-06")).toBe(emp(one("2028-06", true), "2033-06"));
  });

  it("63歳で辞めると翌月から、65歳まで働くと65歳から、請求の後の加入を足す", () => {
    const at60 = emp(one("2028-06", true), "2031-07");
    expect(emp(one("2031-06", true), "2031-06")).toBe(at60);
    expect(emp(one("2031-06", true), "2031-07")).toBeGreaterThan(at60);
    expect(emp(one("2033-06", true), "2033-07")).toBeGreaterThan(emp(one("2028-06", true), "2033-07"));
  });

  it("減額は請求の前の加入の額にだけ掛ける（後から足す分は減らさない。厚生年金保険法施行令6条の3）", () => {
    // 60〜65歳の加入で増える分は、繰上げでも繰上げなしでも同じ（端数処理の差の1円まで）
    const earlyGain = emp(one("2033-06", true), "2033-07") - emp(one("2028-06", true), "2033-07");
    const normalGain = emp(one("2033-06", false), "2033-07") - emp(one("2028-06", false), "2033-07");
    expect(Math.abs(earlyGain - normalGain)).toBeLessThanOrEqual(1);
  });
});
