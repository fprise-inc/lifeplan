// 付加年金の欄（0283）: 自営業などの第1号の期間がある人に、これまでの付加保険料の納付月数と、これから納めるかを入れる。国民年金基金の掛金を
// 入れた人には「これから納める」を選ばせない。受給中の記録の人には出さない。入れると年金と社会保険料が変わる。
// あわせて、住まい・ローンの「子育て世帯・若者夫婦世帯の上乗せ（控除）」の欄の「?」の解説
import { describe, expect, it } from "vitest";
import type { EngineRequest, Household, Member } from "../src/engine/types.ts";
import { allFields, type FieldDef } from "../src/workspace/input/form.ts";
import { blankHousehold, fromRequest, mutate, type WorkingHousehold } from "../src/workspace/input/household.ts";
import { buildStage } from "../src/workspace/input/stages/index.ts";
import { ADDITIONAL_PAID_HELP, ADDITIONAL_PAYING_HELP } from "../src/workspace/input/stages/pension.ts";
import { CHILD_REARING_HELP } from "../src/workspace/input/stages/housingLoans.ts";
import { modelHousehold, preview } from "./helpers.ts";

const BASE = "2026-10";
let n = 0;
const ids = () => () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
const fields = (wh: WorkingHousehold) => allFields(buildStage("pension", wh));
const fieldOf = (wh: WorkingHousehold, suffix: string): FieldDef | undefined => fields(wh).find((x) => x.key.endsWith(suffix));
const selfOf = (wh: WorkingHousehold): Member => wh.request.input.household.members.find((m) => m.kind === "self")!;
const groupOf = (wh: WorkingHousehold, key: string) => buildStage("pension", wh).sections.flatMap((s) => s.groups).find((g) => g.key === key);

/** 40歳の本人（空の世帯）に働き方の期間を1つ入れる（type: 働き方、health: 健康保険の種類） */
function withPeriod(type: string, o: { health?: string; pensionCategory?: string } = {}): { wh: WorkingHousehold; self: string } {
  const wh0 = blankHousehold(BASE, ids());
  const self = selfOf(wh0).id;
  const wh = mutate(wh0, (h: Household) => {
    h.employmentPeriods = [
      {
        id: "00000000-0000-4000-8000-0000000000aa",
        member: self,
        from: { at: "2010-04" },
        to: null,
        type,
        ...(o.pensionCategory !== undefined ? { pensionCategory: o.pensionCategory } : {}),
        ...(o.health !== undefined ? { healthInsurance: { kind: o.health } } : {}),
        ...(type === "selfEmployed" ? { business: { income: { value: 5000000, state: "confirmed", origin: { kind: "manual" } } } } : { salary: { annual: { value: 3000000, state: "confirmed", origin: { kind: "manual" } } } }),
      } as never,
    ];
  });
  return { wh, self };
}
const apOf = (wh: WorkingHousehold, id: string) => wh.request.input.household.members.find((m) => m.id === id)?.additionalPension;
const pensionTotal = (req: EngineRequest) => preview(req).table.filter((c) => c.row === "cf.income.pension").reduce((s, c) => s + c.amount, 0);
const npTotal = (req: EngineRequest) => preview(req).table.filter((c) => c.row === "cf.taxSi.pension").reduce((s, c) => s + c.amount, 0);

describe("付加年金の欄を出す人", () => {
  it("自営業の期間がある人には、年金の入力項目に「付加年金」のまとまり（これまでの月数・これから納めるか）を出す", () => {
    const { wh, self } = withPeriod("selfEmployed");
    const g = groupOf(wh, `pension/${self}/additional`);
    expect(g?.title).toBe("付加年金");
    expect(g?.fields.map((f) => f.key)).toEqual([`pension/${self}/additional/paidMonths`, `pension/${self}/additional/paying`]);
    expect(g?.note).toContain("月400円");
    expect(g?.note).toContain("200円×納めた月数");
  });

  it("厚生年金に入らず国民健康保険のパートの期間がある人にも出す", () => {
    const { wh, self } = withPeriod("partTime", { pensionCategory: "none", health: "national" });
    expect(groupOf(wh, `pension/${self}/additional`)).toBeDefined();
  });

  it("会社員と、家族の扶養に入るパート（第3号）には出さない", () => {
    const a = withPeriod("regular", { pensionCategory: "employee1" });
    expect(groupOf(a.wh, `pension/${a.self}/additional`)).toBeUndefined();
    const b = withPeriod("partTime", { pensionCategory: "none", health: "dependent" });
    expect(groupOf(b.wh, `pension/${b.self}/additional`)).toBeUndefined();
  });

  it("受給中の記録（年金額改定通知書）の人には、入れた値が無ければ出さない", () => {
    const { wh: w0, self } = withPeriod("selfEmployed");
    const wh = mutate(w0, (h) => {
      h.pensionRecords = [{ id: "00000000-0000-4000-8000-0000000000bb", member: self, kind: "receiving", asOf: "2026-04", amounts: { basic: { value: 700000, state: "confirmed", origin: { kind: "manual" } } } } as never];
    });
    expect(groupOf(wh, `pension/${self}/additional`)).toBeUndefined();
  });
});

describe("付加年金の欄の値", () => {
  it("これまでの月数と「これから納める」は構成員の additionalPension に書き、空にすると欄ごと外す", () => {
    const { wh: w0, self } = withPeriod("selfEmployed");
    let wh = fieldOf(w0, "/additional/paidMonths")!.set(w0, 120);
    expect(apOf(wh, self)).toEqual({ paidMonths: 120 });
    wh = fieldOf(wh, "/additional/paying")!.set(wh, true);
    expect(apOf(wh, self)).toEqual({ paidMonths: 120, paying: true });
    wh = fieldOf(wh, "/additional/paying")!.set(wh, false);
    expect(apOf(wh, self)).toEqual({ paidMonths: 120 });
    wh = fieldOf(wh, "/additional/paidMonths")!.set(wh, null);
    expect(apOf(wh, self)).toBeUndefined();
  });

  it("入れると、年金（付加年金）と社会保険料（付加保険料）が増える", () => {
    const { wh: w0 } = withPeriod("selfEmployed");
    const w1 = fieldOf(w0, "/additional/paidMonths")!.set(w0, 120);
    const wh = fieldOf(w1, "/additional/paying")!.set(w1, true);
    expect(pensionTotal(wh.request)).toBeGreaterThan(pensionTotal(w0.request));
    expect(npTotal(wh.request)).toBeGreaterThan(npTotal(w0.request));
  });

  it("国民年金基金の掛金を入れた人には「これから納める」を選ばせない（読むだけの1行）", () => {
    const { wh: w0, self } = withPeriod("selfEmployed");
    const wh = mutate(w0, (h) => {
      h.retirementBenefits = [{ id: "00000000-0000-4000-8000-0000000000cc", member: self, kind: "nationalPensionFund", contributions: { monthly: 20000, from: { at: "2020-04" }, to: null }, receipt: { method: "annuity", start: { at: "2051-06" }, years: null, annualAmount: 240000 } } as never];
    });
    expect(fieldOf(wh, "/additional/paying")).toBeUndefined();
    const ro = fieldOf(wh, "/additional/payingFund");
    expect(ro?.readOnly).toContain("国民年金基金に入っている間は、付加保険料を納められません");
    // これまでの月数は入れられる（基金に入る前に納めた月）
    expect(fieldOf(wh, "/additional/paidMonths")).toBeDefined();
  });
});

describe("「?」の解説", () => {
  it("付加年金の2つの欄に、何を入れるか・どう計算されるかを書く", () => {
    const { wh } = withPeriod("selfEmployed");
    expect(fieldOf(wh, "/additional/paidMonths")?.help).toBe(ADDITIONAL_PAID_HELP);
    expect(ADDITIONAL_PAID_HELP).toContain("付加保険料納付済月数");
    expect(ADDITIONAL_PAID_HELP).toContain("200円×納めた月数");
    expect(fieldOf(wh, "/additional/paying")?.help).toBe(ADDITIONAL_PAYING_HELP);
    expect(ADDITIONAL_PAYING_HELP).toContain("400円");
    expect(ADDITIONAL_PAYING_HELP).toContain("国民年金基金");
  });

  it("住宅ローン控除の「子育て世帯・若者夫婦世帯の上乗せ（控除）」に、対象の決まりと選ぶと何が変わるかを書く", () => {
    const wh = fromRequest(modelHousehold("housingPurchase"));
    const f = allFields(buildStage("housing", wh)).find((x) => x.key.endsWith("/credit/child"));
    expect(f?.label).toBe("子育て世帯・若者夫婦世帯の上乗せ（控除）");
    expect(f?.help).toBe(CHILD_REARING_HELP);
    expect(CHILD_REARING_HELP).toContain("12月31日");
    expect(CHILD_REARING_HELP).toContain("40歳未満");
    expect(CHILD_REARING_HELP).toContain("19歳未満の扶養親族");
    expect(CHILD_REARING_HELP).toContain("借入限度額");
    for (const word of ["カード", "窓", "比べ", "札", "当て", "当た", "足元", "確かめ"]) {
      expect(CHILD_REARING_HELP).not.toContain(word);
      expect(ADDITIONAL_PAID_HELP).not.toContain(word);
      expect(ADDITIONAL_PAYING_HELP).not.toContain(word);
    }
  });
});
