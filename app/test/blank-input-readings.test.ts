// 欄を空のまま・既定のボタンで入れた世帯の読み方の直し（画面の側）:
// 1. 「＋ 離れて暮らす子」で足した子は、配偶者がいればお二人の子（親子の関係を夫婦の両方に書く）。「誰の家族か」で「お二人の」「ご本人の」「配偶者の」を選べる
// 2. 付加年金: 50歳以上の定期便・見込額だけの記録の人は、これまでの月数を年金に足さないことをまとまりに出す
// 3. iDeCo・企業型DC・小規模企業共済の加入の始まりを推定したときの知らせの文
import { describe, expect, it } from "vitest";
import type { Member, PreviewResult } from "../src/engine/types.ts";
import { forEngine } from "../src/engine/moneyRows.ts";
import { knownNotice, noticeTextTable } from "../src/workspace/engineNotices.ts";
import { allFields, type FieldDef } from "../src/workspace/input/form.ts";
import { blankHousehold, confirmedBox, mutate, newId, type WorkingHousehold } from "../src/workspace/input/household.ts";
import { CAUTION_TEXT, inheritanceRequest } from "../src/workspace/input/inheritanceLine.ts";
import { ENROLLED_ESTIMATE_BASIS, enrolledEstimate } from "../src/workspace/input/savings/model.ts";
import { fieldStatus } from "../src/workspace/input/valueState.ts";
import { addOutsideChild } from "../src/workspace/input/moneyRows.ts";
import { addOutside, OF_BOTH, outsideChildOf } from "../src/workspace/input/stages/care.ts";
import { addMember } from "../src/workspace/input/stages/family.ts";
import { buildStage } from "../src/workspace/input/stages/index.ts";
import { buildCatalog } from "../src/workspace/plans/items.ts";
import { planView, recordPlanEdit } from "../src/workspace/plans/planEdit.ts";
import { ADDITIONAL_IN_STATEMENT_NOTE } from "../src/workspace/input/stages/pension.ts";
import { preview } from "./helpers.ts";

const BASE = "2026-12";
const seq = () => {
  let n = 0;
  return () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
};
const hh = (wh: WorkingHousehold) => wh.request.input.household;
const selfOf = (wh: WorkingHousehold) => hh(wh).members.find((m) => m.kind === "self") as Member;
const spouseOf = (wh: WorkingHousehold) => hh(wh).members.find((m) => m.kind === "spouse") as Member;
const apart = (wh: WorkingHousehold) => hh(wh).members.filter((m) => m.kind === "child" && m.outside !== undefined);
const parentsOf = (wh: WorkingHousehold, child: string) => (hh(wh).relations ?? []).flatMap((r) => (r.type === "parentOf" && r.child === child ? [r.parent] : []));
const ofField = (wh: WorkingHousehold, child: string): FieldDef => {
  const f = allFields(buildStage("care", wh)).find((x) => x.key === `family/${child}/outside/of`);
  if (f === undefined) throw new Error("no field");
  return f;
};
/** 夫（1950年6月生まれ）・妻（1953年11月生まれ） */
const couple = (): WorkingHousehold =>
  mutate(addMember(blankHousehold(BASE, seq()), "spouse"), (h) => {
    const s = h.members.find((m) => m.kind === "self") as Member;
    const w = h.members.find((m) => m.kind === "spouse") as Member;
    s.birth.birthYearMonth = "1950-06";
    s.sex = "male";
    w.birth.birthYearMonth = "1953-11";
    w.sex = "female";
  });

describe("離れて暮らす子（世帯の外の子）は誰の子か", () => {
  it("配偶者のいる世帯で「＋ 離れて暮らす子」を押すと、お二人の子として入る（親子の関係を夫婦の両方に書く）", () => {
    const w0 = couple();
    // 家族の入力項目の「＋ 離れて暮らす子」と、介護・親の入力項目の「＋ 離れて暮らす子・前の結婚の子」のどちらでも同じ
    for (const [stage, key] of [
      ["family", "family/add/outsideChild"],
      ["care", "care/add/child"],
    ] as const) {
      const action = buildStage(stage, w0)
        .sections.flatMap((s) => [...s.actions, ...s.groups.flatMap((g) => g.actions)])
        .find((a) => a.key === key);
      const wh = action!.run(w0);
      const child = apart(wh)[0]!;
      expect(parentsOf(wh, child.id), key).toEqual([selfOf(wh).id, spouseOf(wh).id]);
      expect(child.outside?.of, key).toBe(selfOf(wh).id);
      const f = ofField(wh, child.id);
      expect(f.kind === "select" ? f.options.map((o) => o.label) : [], key).toEqual(["お二人の", "ご本人の", "配偶者の"]);
      expect(f.get(wh).value, key).toBe(OF_BOTH);
      expect(f.level, key).toBe("simple");
    }
  });

  it("「誰の家族か」を切り替えると、誰の家族かと親子の関係がそろって変わる（片方だけの子は、もう一人との親子の関係を外す）", () => {
    let wh = addOutside(couple(), "child");
    const child = apart(wh)[0]!.id;
    const self = selfOf(wh).id;
    const spouse = spouseOf(wh).id;
    wh = ofField(wh, child).set(wh, spouse);
    expect(apart(wh)[0]!.outside?.of).toBe(spouse);
    expect(parentsOf(wh, child)).toEqual([spouse]);
    expect(ofField(wh, child).get(wh).value).toBe(spouse);
    wh = ofField(wh, child).set(wh, self);
    expect(apart(wh)[0]!.outside?.of).toBe(self);
    expect(parentsOf(wh, child)).toEqual([self]);
    expect(ofField(wh, child).get(wh).value).toBe(self);
    wh = ofField(wh, child).set(wh, OF_BOTH);
    expect(apart(wh)[0]!.outside?.of).toBe(self);
    expect([...parentsOf(wh, child)].sort()).toEqual([self, spouse].sort());
    expect(ofField(wh, child).get(wh).value).toBe(OF_BOTH);
    // 同じ値を入れ直しても世帯は変わらない
    expect(ofField(wh, child).set(wh, OF_BOTH)).toBe(wh);
  });

  it("前の形の世帯（本人だけの子として入っている）は「ご本人の」と出る。計算が両方の子として読む形（誰の家族か＝配偶者・親子の関係＝本人）は「お二人の」と出る", () => {
    const base = addOutside(couple(), "child");
    const child = apart(base)[0]!.id;
    const self = selfOf(base);
    const spouse = spouseOf(base);
    const old = mutate(base, (h) => {
      h.relations = (h.relations ?? []).filter((r) => !(r.type === "parentOf" && r.child === child && r.parent === spouse.id));
    });
    expect(ofField(old, child).get(old).value).toBe(self.id);
    const mixed = mutate(old, (h) => {
      h.members.find((m) => m.id === child)!.outside!.of = spouse.id;
    });
    expect(outsideChildOf(hh(mixed), apart(mixed)[0]!, self, spouse)).toBe(OF_BOTH);
    expect(ofField(mixed, child).get(mixed).value).toBe(OF_BOTH);
  });

  it("配偶者のいない世帯の子は本人の子。養育費の相手に足す子（前の結婚の子）も本人だけの子のまま", () => {
    const single = addOutside(blankHousehold(BASE, seq()), "child");
    expect(parentsOf(single, apart(single)[0]!.id)).toEqual([selfOf(single).id]);
    expect(allFields(buildStage("care", single)).some((f) => f.key.endsWith("/outside/of"))).toBe(false);
    const paid = addOutsideChild(couple());
    const c = apart(paid)[0]!;
    expect(parentsOf(paid, c.id)).toEqual([selfOf(paid).id]);
    expect(ofField(paid, c.id).get(paid).value).toBe(selfOf(paid).id);
  });

  it("プランの中で足しても・直しても、親子の関係が差分になる（現状は変えない）", () => {
    const plan = { id: "B", name: "プランB", createdAt: "2026-12-06T00:00:00Z", updatedAt: "2026-12-06T00:00:00Z", base: null, tags: [], diffs: [] };
    // プランの中で離れて暮らす子を足す: 子と、夫婦の両方との親子の関係が差分になる
    const w0: WorkingHousehold = { ...couple(), proposals: [plan] };
    const cat0 = buildCatalog(w0, selfOf(w0).id, null);
    const view0 = planView(w0, cat0, "B");
    const added = recordPlanEdit(w0, cat0, "B", view0, addOutside(view0, "child"));
    expect(added.request).toEqual(w0.request);
    expect(added.proposals[0]!.diffs.map((d) => [d.op, (d.target as { collection?: string }).collection])).toEqual([
      ["add", "member"],
      ["add", "relation"],
      ["add", "relation"],
    ]);
    const inPlan = planView(added, cat0, "B");
    const kid = apart(inPlan)[0]!;
    expect(ofField(inPlan, kid.id).get(inPlan).value).toBe(OF_BOTH);
    // 現状にいる子を、プランの中で「配偶者の」に直す: 誰の家族かと、本人との親子の関係を外すことが差分になる
    const w1: WorkingHousehold = { ...addOutside(couple(), "child"), proposals: [plan] };
    const child = apart(w1)[0]!.id;
    const cat1 = buildCatalog(w1, selfOf(w1).id, null);
    const view1 = planView(w1, cat1, "B");
    const edited = recordPlanEdit(w1, cat1, "B", view1, ofField(view1, child).set(view1, spouseOf(w1).id));
    expect(edited.request).toEqual(w1.request);
    expect(edited.proposals[0]!.diffs.map((d) => d.op).sort()).toEqual(["remove", "set"]);
    const after = planView(edited, cat1, "B");
    expect(parentsOf(after, child)).toEqual([spouseOf(w1).id]);
    expect(ofField(after, child).get(after).value).toBe(spouseOf(w1).id);
  });

  it("誰の家族かを渡して足した子は、その人だけの子", () => {
    const w0 = couple();
    const wh = addOutside(w0, "child", { of: spouseOf(w0).id });
    const c = apart(wh)[0]!;
    expect(c.outside?.of).toBe(spouseOf(wh).id);
    expect(parentsOf(wh, c.id)).toEqual([spouseOf(wh).id]);
  });

  describe("相続税の目安（夫1億円・妻6,000万円・独立した子2人）", () => {
    type Point = { point: string; decedent: string; status: string; heirCount: number; basicDeduction: number; totalTax: number; cautions: string[] };
    const withMoney = (wh: WorkingHousehold) =>
      mutate(wh, (h) => {
        const dep = (owner: string, v: number) => ({ id: newId(), kind: "deposit", owner, marketValue: confirmedBox(v), asOf: BASE, contributions: [] });
        h.accounts = [dep(selfOf(wh).id, 100000000), dep(spouseOf(wh).id, 60000000)] as never;
      });
    const points = (wh: WorkingHousehold) => (preview(forEngine(inheritanceRequest(wh.request))) as PreviewResult & { inheritanceTax: { points: Point[] } }).inheritanceTax.points;

    it("「＋ 離れて暮らす子」で足した子2人は、妻の相続人にも入る（いま妻が亡くなったら相続人3人・基礎控除4,800万円。前は相続人1人・3,600万円）", () => {
      const wh = withMoney(addOutside(addOutside(couple(), "child"), "child"));
      const ps = points(wh);
      const wife = ps.find((p) => p.point === "now" && p.decedent === spouseOf(wh).id)!;
      expect(wife).toMatchObject({ heirCount: 3, basicDeduction: 48000000, totalTax: 1200000 });
      const husband = ps.find((p) => p.point === "now" && p.decedent === selfOf(wh).id)!;
      expect(husband).toMatchObject({ heirCount: 3, basicDeduction: 48000000 });
      // 二人とも亡くなった後も、子2人が相続人（前は「相続人がいないので出していません」）
      const both = ps.find((p) => p.point === "bothAfter")!;
      expect(both).toMatchObject({ status: "ok", heirCount: 2, basicDeduction: 42000000 });
      expect(ps.some((p) => p.cautions.includes("partnerOnlyChild"))).toBe(false);
    });

    it("「ご本人の」にした子（前の結婚の子・前の形の世帯）は妻の相続人に数えず、数えていないことを注意の文で出す", () => {
      let wh = withMoney(addOutside(addOutside(couple(), "child"), "child"));
      for (const c of apart(wh)) wh = ofField(wh, c.id).set(wh, selfOf(wh).id);
      const wife = points(wh).find((p) => p.point === "now" && p.decedent === spouseOf(wh).id)!;
      expect(wife).toMatchObject({ heirCount: 1, basicDeduction: 36000000, totalTax: 3100000 });
      expect(wife.cautions).toContain("partnerOnlyChild");
      expect(CAUTION_TEXT.partnerOnlyChild).toContain("「誰の家族か」を「お二人の」に");
    });
  });
});

describe("付加年金のまとまり: 50歳以上の定期便・見込額の記録の人", () => {
  /** 自営業の本人（1970年生まれ）に、付加年金の欄と年金の記録を入れる */
  const withRecord = (kind: string): WorkingHousehold =>
    mutate(blankHousehold(BASE, seq()), (h) => {
      const s = h.members[0]!;
      s.birth.birthYearMonth = "1970-05";
      (s as Member & { additionalPension?: unknown }).additionalPension = { paidMonths: 120 };
      const amounts = { basic: confirmedBox(780000), employee: confirmedBox(0) };
      h.pensionRecords = [
        (kind === "statementUnder50"
          ? { id: newId(), member: s.id, kind, asOf: BASE, months: { basic: 360, employee: 0 }, amounts: { employee: confirmedBox(0) } }
          : kind === "projection" || kind === "receiving"
            ? { id: newId(), member: s.id, kind, asOf: BASE, amounts }
            : { id: newId(), member: s.id, kind, asOf: BASE, months: { basic: 360, employee: 0 }, amounts }) as never,
      ];
    });
  const note = (wh: WorkingHousehold) =>
    buildStage("pension", wh)
      .sections.flatMap((s) => s.groups)
      .find((g) => g.key.endsWith("/additional"))?.note ?? "";

  it("50歳以上の定期便・見込額だけの記録の人には「これまでの月数は年金に足しません」と出す。50歳未満の定期便の人には出さない", () => {
    expect(note(withRecord("statementOver50"))).toContain(ADDITIONAL_IN_STATEMENT_NOTE);
    expect(note(withRecord("projection"))).toContain(ADDITIONAL_IN_STATEMENT_NOTE);
    expect(note(withRecord("statementUnder50"))).not.toContain(ADDITIONAL_IN_STATEMENT_NOTE);
    expect(note(withRecord("receiving"))).not.toContain(ADDITIONAL_IN_STATEMENT_NOTE);
    expect(ADDITIONAL_IN_STATEMENT_NOTE).toContain("これから納める月の分は足します");
  });
});

describe("加入した年月の欄: 空欄で残高がある器は、推定の年月と「推定」の印を出す", () => {
  type Opt = { kind?: string; birth?: string; workFrom?: string | null; balance?: number; enrolledSince?: string; contributionFrom?: string; payout?: unknown; first?: boolean };
  /** 本人（1968年6月生まれ・1991年4月から勤める）に、残高800万円・月2.3万円（積立は計算基準月から）の器を1つ */
  const withAccount = (o: Opt = {}): WorkingHousehold =>
    mutate(blankHousehold(BASE, seq()), (h) => {
      const s = h.members[0]!;
      s.birth = { birthYearMonth: o.birth ?? "1968-06", bornOnFirst: o.first === true };
      if (o.workFrom !== null) h.employmentPeriods = [{ id: newId(), member: s.id, from: { at: o.workFrom ?? "1991-04" }, to: null, type: "regular" } as never];
      h.accounts = [
        {
          id: "00000000-0000-4000-8000-0000000000aa",
          kind: o.kind ?? "ideco",
          owner: s.id,
          marketValue: confirmedBox(o.balance ?? 8000000),
          asOf: BASE,
          contributions: [{ from: { at: o.contributionFrom ?? BASE }, to: null, monthly: 23000 }],
          ...(o.enrolledSince !== undefined ? { enrolledSince: o.enrolledSince } : {}),
          ...(o.payout !== undefined ? { payout: o.payout } : {}),
        } as never,
      ];
    });
  const est = (o: Opt = {}) => {
    const wh = withAccount(o);
    return enrolledEstimate(hh(wh), BASE, hh(wh).accounts![0]!);
  };
  const enrolled = (wh: WorkingHousehold) => allFields(buildStage("savings", wh)).find((f) => f.key.endsWith("/enrolled"))!;

  it("推定の年月はエンジンと同じ決め方（20歳に達した月と働き始めの遅い方。確定拠出年金は制度の始まりより前にしない）", () => {
    // engine/test/blank-input-readings.test.ts と同じ世帯・同じ答え
    expect(est()).toBe("2002-01");
    expect(est({ kind: "corporateDc" })).toBe("2001-10");
    expect(est({ birth: "1990-06", workFrom: "2013-04" })).toBe("2013-04");
    expect(est({ birth: "1990-06", workFrom: "2008-04" })).toBe("2010-06");
    expect(est({ birth: "1990-06", workFrom: null })).toBe("2010-06");
    // 1日生まれは、20歳に達した月が前の月
    expect(est({ birth: "1990-06", workFrom: null, first: true })).toBe("2010-05");
    const lump = { method: "lumpSum", start: { at: "2030-06" } };
    expect(est({ kind: "smallBusinessMutualAid", birth: "1965-06", workFrom: "2000-04", payout: lump })).toBe("2000-04");
    expect(est({ kind: "smallBusinessMutualAid", birth: "1965-06", workFrom: null, payout: lump })).toBe("1985-06");
  });

  it("推定しない器: 加入した年月を入れた・計算基準月より前の積立がある・残高が0円・ほかの種類の口座。小規模企業共済は一括（併用）で受け取る器だけ", () => {
    expect(est({ enrolledSince: "2008-04" })).toBeNull();
    expect(est({ contributionFrom: "2015-04" })).toBeNull();
    expect(est({ balance: 0 })).toBeNull();
    expect(est({ kind: "nisa" })).toBeNull();
    expect(est({ kind: "smallBusinessMutualAid", payout: { method: "annuity", start: { at: "2030-06" }, annuityYears: 10 } })).toBeNull();
    expect(est({ kind: "smallBusinessMutualAid" })).toBeNull();
  });

  it("欄は空のまま、推定の年月と「推定」の印を出す（推定の値を確定で書く操作は出さない）。入れたら印は消える", () => {
    const wh = withAccount();
    const f = enrolled(wh);
    expect(f.get(wh)).toMatchObject({ value: null, estimated: ENROLLED_ESTIMATE_BASIS, hint: "2002年1月（推定）" });
    expect(fieldStatus(f, wh).status).toBe("estimated");
    expect(f.blankEstimate).toBeUndefined();
    const entered = f.set(wh, "2008-04");
    expect(enrolled(entered).get(entered)).toMatchObject({ value: "2008-04" });
    expect(enrolled(entered).get(entered).estimated ?? null).toBeNull();
    // 推定しない器（残高が0円）には印を出さない
    const fresh = withAccount({ balance: 0 });
    expect(enrolled(fresh).get(fresh).estimated ?? null).toBeNull();
  });
});

describe("知らせの文（加入の始まりの推定・定期便の見込額に入っている付加年金）", () => {
  it("エンジンの知らせに、画面の文がある", () => {
    for (const [code, id, word] of [
      ["N_ASSUMED", "ideco.enrolledSinceEstimated", "20歳と働き始めの遅い方"],
      ["N_ASSUMED", "mutualAid.enrolledSinceEstimated", "20歳と働き始めの遅い方"],
      ["N_ASSUMED", "pension.additional.inStatement", "これまでの付加年金が含まれる"],
    ] as const) {
      expect(knownNotice({ code, ids: ["x", id, "y"] }), id).toBe(true);
      expect(noticeTextTable().find((t) => t.key === `${code}|${id}`)?.text, id).toContain(word);
    }
  });
});
