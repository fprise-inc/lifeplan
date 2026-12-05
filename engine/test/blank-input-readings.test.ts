// 欄を空のまま・既定のボタンで入れた世帯の読み方の直し:
// 1. 世帯の外の子（離れて暮らす子）が夫婦のもう一人だけの子として入っているときの相続人（注意 partnerOnlyChild）
// 2. 付加年金: 老齢基礎年金の額をそのまま使う記録（50歳以上の定期便・見込額だけ）では、これまでの納付月数の分を足さない（見込額にもう入っている）
// 3. iDeCo・企業型DC・小規模企業共済: 加入の始まりが空で残高がある器は、加入の始まりを推定する（20歳と働き始めの遅い方。制度の始まりより前にしない）
import { describe, expect, it } from "vitest";
import { runEngine } from "../src/engine/run.ts";
import type { EngineRequest } from "../src/engine/types.ts";
import type { IdecoPayoutPlanOutput, PensionOutput, RetirementIncomeOutput, RetirementReceipt } from "../src/sdk/index.ts";
import { box, household, member, period, realPacks, uid } from "./helpers.ts";

type Req = EngineRequest;
type Obj = Record<string, unknown>;
const packs = realPacks();
const at = (ym: string) => ({ at: ym });
const full = (req: Req) => runEngine(req, packs, { checkInternal: true });
const call = <T>(req: Req, component: string, input: unknown): T => runEngine(req, packs, { checkInternal: true, entry: { component, input } }).entryOutput as T;
const noticesOf = (r: { header: unknown }) => ((r.header as { notices?: { code: string; ids: string[] }[] }).notices ?? []).map((n) => `${n.code}|${n.ids.join(",")}`);

// ---- 1. 世帯の外の子と相続人 ----
describe("相続税の目安: 世帯の外の子（離れて暮らす子）が誰の子か", () => {
  const H = uid("bi.h");
  const W = uid("bi.w");
  type Point = { point: string; decedent: string; status: string; heirCount: number; basicDeduction: number; totalTax: number; cautions: string[] };
  /** 夫1億円・妻6,000万円・独立した子2人（世帯の外の子）。how: 親子の関係を本人だけに書く（前の「＋ 離れて暮らす子」の形）か、夫婦の両方に書くか */
  const mk = (how: "selfOnly" | "both", o: { heirCounts?: unknown } = {}): Req => {
    const kid = (n: string) => ({ id: uid(n), kind: "child", birth: { birthYearMonth: "1980-05", bornOnFirst: false }, sex: "male", joins: null, leaves: null, expected: false, outside: { of: H, periods: [] } });
    const relations: Obj[] = [{ type: "spouse", a: H, b: W, marriage: "legal", from: null, to: null }];
    for (const n of ["bi.k1", "bi.k2"]) for (const p of how === "both" ? [H, W] : [H]) relations.push({ type: "parentOf", parent: p, child: uid(n) });
    const req = household({
      baseMonth: "2026-12",
      endYear: 2050,
      members: [member("bi.h", "self", "1950-06", { sex: "male" }), member("bi.w", "spouse", "1953-11"), kid("bi.k1"), kid("bi.k2")] as never,
      relations: relations as never,
      accounts: [
        { id: uid("bi.dep"), kind: "deposit", owner: H, marketValue: box(100000000), asOf: "2026-12", contributions: [] },
        { id: uid("bi.depw"), kind: "deposit", owner: W, marketValue: box(60000000), asOf: "2026-12", contributions: [] },
      ],
    });
    (req.input as unknown as Obj).inheritanceTax = { points: ["now", "bothAfter"], ...(o.heirCounts !== undefined ? { heirCounts: o.heirCounts } : {}) };
    return req;
  };
  const points = (req: Req) => (full(req) as unknown as { inheritanceTax: { points: Point[] } }).inheritanceTax.points;
  const of = (ps: Point[], point: string, decedent: string) => ps.find((p) => p.point === point && p.decedent === decedent) as Point;

  it("夫婦の両方に親子の関係を書いた世帯の外の子は、配偶者の相続人にも入る（いま妻が亡くなったら相続人3人・基礎控除4,800万円・税の総額120万円）", () => {
    const ps = points(mk("both"));
    expect(of(ps, "now", W)).toMatchObject({ heirCount: 3, basicDeduction: 48000000, totalTax: 1200000 });
    expect(of(ps, "now", H)).toMatchObject({ heirCount: 3, basicDeduction: 48000000, totalTax: 6300000 });
    // 二人とも亡くなった後（妻が後）: 子2人で 4,200万円の基礎控除
    expect(of(ps, "bothAfter", W)).toMatchObject({ status: "ok", heirCount: 2, basicDeduction: 42000000, totalTax: 48997600 });
    expect(ps.some((p) => p.cautions.includes("partnerOnlyChild"))).toBe(false);
  });

  it("本人だけの子として入っている世帯の外の子は、配偶者の相続人に数えない（前の結婚の子の読み方）。数えていないことを注意で知らせる", () => {
    const ps = points(mk("selfOnly"));
    // 数え方は変えない（0281 の5）: 妻の相続人は夫だけ、二人とも亡くなった後は相続人なし
    expect(of(ps, "now", W)).toMatchObject({ heirCount: 1, basicDeduction: 36000000, totalTax: 3100000 });
    expect(of(ps, "now", W).cautions).toContain("partnerOnlyChild");
    expect(of(ps, "bothAfter", W)).toMatchObject({ status: "noHeirs", heirCount: 0 });
    expect(of(ps, "bothAfter", W).cautions).toContain("partnerOnlyChild");
    // 夫（子の親）の側には出さない
    expect(of(ps, "now", H).cautions).not.toContain("partnerOnlyChild");
  });

  it("相続人の数を直した世帯には注意を出さない", () => {
    const ps = points(mk("selfOnly", { heirCounts: [{ decedent: W, count: 3 }] }));
    expect(of(ps, "now", W)).toMatchObject({ heirCount: 3 });
    expect(of(ps, "now", W).cautions).not.toContain("partnerOnlyChild");
  });
});

// ---- 2. 付加年金と、老齢基礎年金の額をそのまま使う記録 ----
describe("付加年金: 50歳以上の定期便・見込額だけの記録は、見込額にこれまでの付加年金が入っている", () => {
  const A = uid("bi.ap");
  const N65 = "2041-06";
  const records: Record<string, Obj | null> = {
    projection: { id: uid("bi.rec"), member: A, kind: "projection", asOf: "2026-04", amounts: { basic: box(780000), employee: box(0) } },
    statementOver50: { id: uid("bi.rec"), member: A, kind: "statementOver50", asOf: "2026-04", months: { basic: 360, employee: 0 }, amounts: { basic: box(780000), employee: box(0) } },
    statementUnder50: { id: uid("bi.rec"), member: A, kind: "statementUnder50", asOf: "2026-04", months: { basic: 360, employee: 0 }, amounts: { basic: box(585000), employee: box(0) } },
    history: { id: uid("bi.rec"), member: A, kind: "history", asOf: "2026-03", history: [{ from: "2000-04", to: "2026-03", category: "national1" }] },
    none: null,
  };
  /** 自営業の本人（1976年5月生まれ）。計算基準月から60歳になる前の月までの第1号の月は121か月 */
  const mk = (kind: string, ap?: Obj): Req => {
    const req = household({
      baseMonth: "2026-04",
      endYear: 2048,
      members: [member("bi.ap", "self", "1976-05", { sex: "male", ...(ap !== undefined ? { additionalPension: ap } : {}) })],
      periods: [{ id: uid("bi.biz"), member: A, from: at("2000-04"), to: null, type: "selfEmployed", business: { income: box(5000000) } }],
    });
    const rec = records[kind];
    if (rec !== null && rec !== undefined) (req.input.household as unknown as Obj).pensionRecords = [rec];
    return req;
  };
  const basicAt = (req: Req, ym: string) => call<PensionOutput>(req, "pension.oldAgeBase", { member: A }).months.find((x) => x.month === ym)?.basic ?? 0;
  const notice = `N_ASSUMED|pension.oldAgeBase,pension.additional.inStatement,${A}`;

  for (const kind of ["statementOver50", "projection"]) {
    it(`${kind}: 見込額 780,000円・付加保険料納付済月数 120 でも、年金は 780,000円のまま（前は 804,000円）と知らせる`, () => {
      const none = basicAt(mk(kind), N65);
      expect(none).toBe(780000);
      const req = mk(kind, { paidMonths: 120 });
      expect(basicAt(req, N65)).toBe(780000);
      expect(noticesOf(runEngine(req, packs, { checkInternal: true, entry: { component: "pension.oldAgeBase", input: { member: A } } }))).toContain(notice);
    });

    it(`${kind}: これから納める月の分（200円×121か月）は足す`, () => {
      expect(basicAt(mk(kind, { paidMonths: 120, paying: true }), N65) - basicAt(mk(kind), N65)).toBe(200 * 121);
      // これまでの月数が無ければ知らせない
      const req = mk(kind, { paying: true });
      expect(noticesOf(runEngine(req, packs, { checkInternal: true, entry: { component: "pension.oldAgeBase", input: { member: A } } }))).not.toContain(notice);
    });
  }

  for (const kind of ["statementUnder50", "history", "none"]) {
    it(`${kind}: 月数から老齢基礎年金を計算する記録は、今までどおり 200円×月数 を足す`, () => {
      const req = mk(kind, { paidMonths: 120 });
      expect(basicAt(req, N65) - basicAt(mk(kind), N65)).toBe(24000);
      expect(basicAt(mk(kind, { paidMonths: 120, paying: true }), N65) - basicAt(mk(kind), N65)).toBe(24000 + 200 * 121);
      expect(noticesOf(runEngine(req, packs, { checkInternal: true, entry: { component: "pension.oldAgeBase", input: { member: A } } }))).not.toContain(notice);
    });
  }
});

// ---- 3. 加入の始まりが空の iDeCo・企業型DC・小規模企業共済 ----
describe("加入の始まりが空で残高がある器: 加入の始まりを推定する", () => {
  const A = uid("bi.a");
  const DC = uid("bi.dc");
  const MUTUAL = uid("bi.mutual");
  const dep = (asOf: string) => ({ id: uid("bi.cash"), kind: "deposit", owner: A, marketValue: box(5000000), asOf, settlement: true, contributions: [] });
  const plan = (req: Req) => call<IdecoPayoutPlanOutput>(req, "account.idecoPayout", { member: A }).accounts[0] as IdecoPayoutPlanOutput["accounts"][number];
  const receipt = (req: Req, source: string) => call<{ receipts: RetirementReceipt[] }>(req, "retirement.receipts", { member: A }).receipts.find((r) => r.source === source) as RetirementReceipt;
  const tax = (req: Req, year: number) => call<RetirementIncomeOutput>(req, "tax.retirementIncome", { member: A, year });

  interface DcOpt {
    readonly kind?: "ideco" | "corporateDc";
    readonly base?: string;
    readonly birth?: string;
    readonly workFrom?: string | null;
    readonly retire?: string;
    readonly balance?: number;
    readonly enrolledSince?: string;
    readonly contributionFrom?: string;
    readonly bornOnFirst?: boolean;
  }
  /** 残高800万円・月2.3万円（積立は計算基準月から＝画面が書く形）。1968年6月生まれ・1991年4月から勤め、2028年6月に退職 */
  const dc = (o: DcOpt = {}): Req => {
    const base = o.base ?? "2026-12";
    return household({
      baseMonth: base,
      endYear: 2045,
      members: [member("bi.a", "self", o.birth ?? "1968-06", o.bornOnFirst === true ? { birth: { birthYearMonth: o.birth ?? "1968-06", bornOnFirst: true } } : {})],
      periods: o.workFrom === null ? [] : [period("bi.p", { member: "bi.a", from: o.workFrom ?? "1991-04", to: o.retire ?? "2028-06", annual: 7000000 })],
      accounts: [
        dep(base),
        {
          id: DC,
          kind: o.kind ?? "ideco",
          owner: A,
          marketValue: box(o.balance ?? 8000000),
          asOf: base,
          expectedReturn: "0",
          contributions: [{ from: at(o.contributionFrom ?? base), to: null, monthly: 23000 }],
          ...(o.enrolledSince !== undefined ? { enrolledSince: o.enrolledSince } : {}),
        },
      ],
    });
  };
  const estimated = `N_ASSUMED|account.idecoPayout,ideco.enrolledSinceEstimated,${DC}`;

  it("iDeCo: 20歳・働き始めより制度の始まり（2002年1月）が後なら、2002年1月から加入とみなす（受け取りは60歳から・勤続27年・税0円。前は65歳・勤続2年・税 約143万円）", () => {
    const req = dc();
    const p = plan(req);
    // 60歳の時点の通算加入者等期間が10年以上なので、退職（60歳）の翌月から受け取れる
    expect(p.start).toBe("2028-07");
    expect(p.serviceBeforeBase).toEqual([{ from: "2002-01", to: "2026-11" }]);
    const r = receipt(req, "dc");
    expect([r.serviceFrom, r.serviceTo]).toEqual(["2002-01", "2028-06"]);
    const t = tax(req, 2028);
    expect(t.years).toBe(27);
    expect(t.total).toBe(0);
    const ns = noticesOf(full(req));
    expect(ns).toContain(estimated);
    // 推定したことの知らせは1つ（一時金の勤続年数の知らせを重ねない）
    expect(ns.some((n) => n.includes("ideco.lumpSumServiceEstimated"))).toBe(false);
  });

  it("計算基準月が1月でも同じ（2002年1月〜計算基準月の前の月）", () => {
    const p = plan(dc({ base: "2027-01" }));
    expect(p.start).toBe("2028-07");
    expect(p.serviceBeforeBase).toEqual([{ from: "2002-01", to: "2026-12" }]);
  });

  it("企業型DC は制度の始まりが2001年10月", () => {
    expect(plan(dc({ kind: "corporateDc" })).serviceBeforeBase).toEqual([{ from: "2001-10", to: "2026-11" }]);
  });

  it("若い人は、20歳に達した月と働き始めの遅い方（1990年6月生まれ・2013年4月から勤める → 2013年4月。働き方の期間が無ければ20歳に達した月）", () => {
    expect(plan(dc({ birth: "1990-06", workFrom: "2013-04", retire: "2050-06" })).serviceBeforeBase).toEqual([{ from: "2013-04", to: "2026-11" }]);
    expect(plan(dc({ birth: "1990-06", workFrom: "2008-04", retire: "2050-06" })).serviceBeforeBase).toEqual([{ from: "2010-06", to: "2026-11" }]);
    expect(plan(dc({ birth: "1990-06", workFrom: null })).serviceBeforeBase).toEqual([{ from: "2010-06", to: "2026-11" }]);
    // 1日生まれは、20歳に達した月が前の月（画面の推定の年月と同じ。app/test/blank-input-readings.test.ts）
    expect(plan(dc({ birth: "1990-06", workFrom: null, bornOnFirst: true })).serviceBeforeBase).toEqual([{ from: "2010-05", to: "2026-11" }]);
  });

  it("加入の始まりを入れた器・計算基準月より前の積立がある器・残高が0円の器は推定しない（今までどおり）", () => {
    const entered = dc({ enrolledSince: "2008-04" });
    expect(plan(entered).serviceBeforeBase).toEqual([{ from: "2008-04", to: "2026-11" }]);
    expect(tax(entered, 2028).years).toBe(21);
    expect(noticesOf(full(entered))).not.toContain(estimated);
    const past = dc({ contributionFrom: "2015-04" });
    expect(plan(past).serviceBeforeBase).toEqual([{ from: "2015-04", to: "2026-11" }]);
    expect(noticesOf(full(past))).not.toContain(estimated);
    // 残高が無い（これから始める）: 計算基準月から数える
    const fresh = dc({ balance: 0 });
    expect(plan(fresh).serviceBeforeBase).toEqual([]);
    expect(plan(fresh).serviceKnown).toBe(false);
    expect(noticesOf(full(fresh))).not.toContain(estimated);
  });

  /** 小規模企業共済: 残高1,500万円・月7万円（積立は計算基準月から）・一括 2030年6月。1965年6月生まれ・2000年4月から自営業 */
  const mutual = (o: { base?: string; enrolledSince?: string; balance?: number; contributionFrom?: string; noWork?: boolean } = {}): Req => {
    const base = o.base ?? "2026-12";
    return household({
      baseMonth: base,
      endYear: 2040,
      members: [member("bi.a", "self", "1965-06")],
      periods: o.noWork === true ? [] : [{ id: uid("bi.biz"), member: A, from: at("2000-04"), to: null, type: "selfEmployed", business: { income: box(6000000) } }],
      accounts: [
        dep(base),
        {
          id: MUTUAL,
          kind: "smallBusinessMutualAid",
          owner: A,
          marketValue: box(o.balance ?? 15000000),
          asOf: base,
          contributions: [{ from: at(o.contributionFrom ?? base), to: null, monthly: 70000 }],
          payout: { method: "lumpSum", start: at("2030-06") },
          ...(o.enrolledSince !== undefined ? { enrolledSince: o.enrolledSince } : {}),
        },
      ],
    });
  };
  const mutualEstimated = `N_ASSUMED|account.mutualAid,mutualAid.enrolledSinceEstimated,${MUTUAL}`;

  it("小規模企業共済の一括: 20歳に達した月と働き始めの遅い方から数える（2000年4月〜。勤続31年。前は勤続4年・税 約491万円）", () => {
    for (const base of ["2026-12", "2027-01"]) {
      const req = mutual({ base });
      expect([receipt(req, "mutualAid").serviceFrom, receipt(req, "mutualAid").serviceTo]).toEqual(["2000-04", "2030-05"]);
      const t = tax(req, 2030);
      expect(t.years).toBe(31);
      // 800万円＋70万円×11年
      expect(t.deduction).toBe(15700000);
      const ns = noticesOf(full(req));
      expect(ns).toContain(mutualEstimated);
      expect(ns.some((n) => n.includes("mutualAid.lumpSumServiceEstimated"))).toBe(false);
    }
    // 働き方の期間が無ければ20歳に達した月（1985年6月）から
    expect(receipt(mutual({ noWork: true }), "mutualAid").serviceFrom).toBe("1985-06");
  });

  it("小規模企業共済: 加入の始まり・計算基準月より前の積立があれば今までどおり。残高が0円なら残高の時点から", () => {
    const entered = mutual({ enrolledSince: "2006-04" });
    expect(tax(entered, 2030).years).toBe(25);
    expect(noticesOf(full(entered)).some((n) => n.includes("mutualAid."))).toBe(false);
    const past = mutual({ contributionFrom: "2010-04" });
    expect(receipt(past, "mutualAid").serviceFrom).toBe("2010-04");
    expect(noticesOf(full(past))).toContain(`N_ASSUMED|account.mutualAid,mutualAid.lumpSumServiceEstimated,${MUTUAL}`);
    expect(noticesOf(full(past))).not.toContain(mutualEstimated);
    const fresh = mutual({ balance: 0 });
    expect(receipt(fresh, "mutualAid").serviceFrom).toBe("2026-12");
    expect(noticesOf(full(fresh))).not.toContain(mutualEstimated);
  });
});
