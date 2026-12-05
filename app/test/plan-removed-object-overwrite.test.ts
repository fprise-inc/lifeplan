// プランの上書き保存: 対策の向き先の物（住宅ローン）を現状から外している間でも、プランのその物の対策の差分を落とさない。
// 前は FP顧問料の契約と対策「FP顧問料」の入れる・入れないで確認していたが、その切り替えをなくした（0288）ので、物に付く合成の対策の繰上返済で確認する
import { describe, expect, it } from "vitest";
import { fromRequest, mutate, type WorkingHousehold } from "../src/workspace/input/household.ts";
import { buildCatalog } from "../src/workspace/plans/items.ts";
import { applyPlan, diffKey, effectiveValues, normalizeValues, overwritePlan, savePlan } from "../src/workspace/plans/plans.ts";
import { roles } from "../src/workspace/roles.ts";
import { modelHousehold } from "./helpers.ts";

const NOW = "2026-10-31T10:00:00.000Z";
const catOf = (wh: WorkingHousehold) => buildCatalog(wh, roles(wh.request).find((r) => r.key === "self")!.member.id, null);
const wh0 = fromRequest(modelHousehold("salariedCoupleTwoKids"));
const loan = (wh0.request.input.household.debts ?? [])[0]!;
const KEY = `loan:${loan.id}:prepay`;
const withoutLoan = (wh: WorkingHousehold) =>
  mutate(wh, (h) => {
    h.debts = (h.debts ?? []).filter((d) => d.id !== loan.id);
  });

describe("対策の向き先の物（住宅ローン）を外している間の上書き保存", () => {
  it("繰上返済の差分を残し、ローンを戻すとプランに繰上返済が入ったまま", () => {
    const cat0 = catOf(wh0);
    expect(cat0.byKey.has(KEY)).toBe(true);
    const saved = savePlan(wh0, cat0, { name: "B", base: null, values: { [KEY]: 1_000_000, "lever:retireAge": 66 }, now: NOW });
    const prepay = saved.wh.proposals[0]!.diffs.find((d) => diffKey(d, saved.wh) === KEY);
    expect(prepay).toBeDefined();
    // 現状からローンを外す
    const off = withoutLoan(saved.wh);
    const catOff = catOf(off);
    expect(catOff.byKey.has(KEY)).toBe(false);
    // 外している間に、退職の年齢を動かして上書き保存する
    const values = { ...effectiveValues(off, saved.id), "lever:retireAge": 67 };
    const over = overwritePlan(off, catOff, saved.id, values, NOW);
    const p = over.proposals.find((x) => x.id === saved.id)!;
    expect(p.diffs.some((d) => d.id === prepay!.id)).toBe(true);
    // ローンを戻す（同じローン）と、プランには繰上返済が入る
    const back = mutate(over, (h) => {
      h.debts = [...(h.debts ?? []), loan];
    });
    expect(effectiveValues(back, saved.id)).toMatchObject({ [KEY]: 1_000_000, "lever:retireAge": 67 });
    const req = applyPlan(back, saved.id, catOf(back)).request;
    expect(JSON.stringify(req.input.household.debts)).not.toBe(JSON.stringify(back.request.input.household.debts));
  });

  it("画面の保存していない変更（ローンを外したときに一覧に無い項目を落として整えた値）で上書きしても、繰上返済の差分を残す", () => {
    const saved = savePlan(wh0, catOf(wh0), { name: "B", base: null, values: { [KEY]: 1_000_000, "lever:retireAge": 66 }, now: NOW });
    const prepay = saved.wh.proposals[0]!.diffs.find((d) => diffKey(d, saved.wh) === KEY)!;
    const off = withoutLoan(saved.wh);
    const catOff = catOf(off);
    const draft = normalizeValues({ ...effectiveValues(off, saved.id), "lever:retireAge": 68 }, effectiveValues(off, saved.id), off, catOff);
    expect(Object.hasOwn(draft, KEY)).toBe(false);
    const p = overwritePlan(off, catOff, saved.id, draft, NOW).proposals.find((x) => x.id === saved.id)!;
    expect(p.diffs.find((d) => d.id === prepay.id)).toEqual(prepay);
    expect(p.diffs.filter((d) => diffKey(d, off) === "lever:retireAge")).toHaveLength(1);
  });

  it("ローンがある間は、繰上返済を現状と同じに戻して上書きすると差分を消す（今までどおり）", () => {
    const cat0 = catOf(wh0);
    const saved = savePlan(wh0, cat0, { name: "B", base: null, values: { [KEY]: 1_000_000 }, now: NOW });
    const p = overwritePlan(saved.wh, cat0, saved.id, { [KEY]: 0 }, NOW).proposals.find((x) => x.id === saved.id)!;
    expect(p.diffs).toEqual([]);
  });
});
