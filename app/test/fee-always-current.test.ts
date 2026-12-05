// FP顧問料の契約は入れたら現状に入る（0288）: 入力の欄「現状にも入れる」と、結果の画面の対策「FP顧問料」の「入れる・入れない」の切り替えを
// なくした。対策「FP顧問料」は、提案の側で単発の料金と継続の顧問料の額をそれぞれ減額・0にする項目（入力の欄から作る項目）にした。
// 以前のプランの値 lever:fee（入れる・入れない）は反映しない（保存した世帯の差分は本体の変換の段 0.97 が外す。crates/household-store の fee_always_current）
import { h } from "preact";
import { renderToString } from "preact-render-to-string";
import { describe, expect, it } from "vitest";
import { advisoryFeeSummary, type EngineRequest } from "../src/engine/types.ts";
import { demoHousehold } from "../src/workspace/catalog.ts";
import { fromRequest, type WorkingHousehold } from "../src/workspace/input/household.ts";
import { addAdvisoryFee } from "../src/workspace/input/stages/fees.ts";
import { LeverCard } from "../src/workspace/LeverPanel.tsx";
import { buildCatalog, isFeeAmountKey, type Catalog } from "../src/workspace/plans/items.ts";
import { leverKindOf, leverView, readLeverChoice, withStart } from "../src/workspace/plans/leverChoice.ts";
import { applyPlan, applyValues, changesOfValues, normalizeValues, savePlan } from "../src/workspace/plans/plans.ts";
import { roles } from "../src/workspace/roles.ts";
import { modelHousehold, preview } from "./helpers.ts";

const ID = "salariedCoupleTwoKids";
const NOW = "2026-12-05T00:00:00Z";
const noop = () => undefined;

/** 契約を入れた世帯（数を選べる） */
function setup(n = 1): { wh: WorkingHousehold; cat: Catalog } {
  const req = modelHousehold(ID);
  const self = roles(req).find((r) => r.key === "self")!.member;
  let k = 0;
  const ids = () => `00000000-0000-4000-8000-${String(++k).padStart(12, "0")}`;
  let wh = fromRequest(req, {});
  for (let i = 0; i < n; i++) wh = addAdvisoryFee(wh, ids);
  return { wh, cat: buildCatalog(wh, self.id, demoHousehold(ID) ?? null) };
}
const inCalc = (r: EngineRequest) => (r.input.household.advisoryFees ?? []).filter((c) => c.enabled !== false).length;
const feeTotal = (r: EngineRequest) => advisoryFeeSummary(preview(r))?.total ?? 0;

describe("契約を入れたら現状にもどのプランにも入る", () => {
  it("足した契約は enabled を持たず、現状の計算に入る", () => {
    const { wh } = setup(2);
    expect(wh.request.input.household.advisoryFees!.every((c) => !("enabled" in c))).toBe(true);
    expect(inCalc(wh.request)).toBe(2);
    expect(feeTotal(wh.request)).toBeGreaterThan(0);
  });

  it("入れる・入れないを動かす項目は無い。以前の値 lever:fee は差分にも計算にもならない", () => {
    const { wh, cat } = setup(2);
    expect(cat.byKey.has("lever:fee")).toBe(false);
    expect(cat.items.some((it) => it.item === "advisoryFee.enabled")).toBe(false);
    expect(normalizeValues({ "lever:fee": false }, {}, wh, cat)).toEqual({});
    expect(inCalc(applyValues(wh, { "lever:fee": false }, cat))).toBe(2);
  });

  it("対策の行に入れる・入れないの切り替えを出さない", () => {
    const html = renderToString(h(LeverCard, { selected: "プランB", baseLetter: "A", locked: false, modified: false, levers: [], onSlide: noop, onRelease: noop, onReset: noop, onOverwrite: noop, onSaveNew: noop, suggested: "", changes: [], onAck: null, onDrop: null, initialSave: true } as never));
    expect(html).not.toContain("data-fee-toggle");
  });
});

describe("対策「FP顧問料」: 提案の側で単発と継続をそれぞれ減額・0にする", () => {
  it("単発の料金と継続の顧問料の額の項目が、見出し「対策」・名前「FP顧問料: …」で出る（契約が2つなら番号つき）", () => {
    const one = setup(1);
    const fees = one.cat.items.filter((it) => isFeeAmountKey(it.key));
    expect(fees.map((it) => [it.label, it.short, it.group])).toEqual([
      ["FP顧問料: 単発の料金（税込）", "FP顧問料（単発）", "対策"],
      ["FP顧問料: 継続の顧問料（月額・税込）", "FP顧問料（継続）", "対策"],
    ]);
    expect(fees.every((it) => leverKindOf(it.key) === "lever:fee")).toBe(true);
    const two = setup(2);
    expect(two.cat.items.filter((it) => isFeeAmountKey(it.key)).map((it) => it.label)).toEqual([
      "FP顧問料 1: 単発の料金（税込）",
      "FP顧問料 1: 継続の顧問料（月額・税込）",
      "FP顧問料 2: 単発の料金（税込）",
      "FP顧問料 2: 継続の顧問料（月額・税込）",
    ]);
    // 値上げの率などほかの欄は対策「FP顧問料」に入れない
    expect(isFeeAmountKey("field:ev/fee/x/rec/rate")).toBe(false);
  });

  it("事務所の既定値で「FP顧問料（単発・継続の額）」を選ぶと、契約がある世帯の対策に最初から出る（既定では出さない）", () => {
    const { cat } = setup(1);
    const keys = cat.items.filter((it) => isFeeAmountKey(it.key)).map((it) => it.key);
    expect(leverView(cat, {}, [], {}).top.some((it) => isFeeAmountKey(it.key))).toBe(false);
    const c = withStart({}, "lever:fee", true);
    expect(c).toEqual({ shown: ["lever:fee"] });
    expect(readLeverChoice({ shown: ["lever:fee"] })).toEqual(c);
    const v = leverView(cat, c, [], {});
    expect(v.top.filter((it) => isFeeAmountKey(it.key)).map((it) => it.key)).toEqual(keys);
    for (const k of keys) expect(v.fixed.has(k)).toBe(true);
    // 契約の無い世帯には出ない
    const plain = buildCatalog(fromRequest(modelHousehold(ID), {}), roles(modelHousehold(ID)).find((r) => r.key === "self")!.member.id, null);
    expect(leverView(plain, c, [], {}).top.some((it) => isFeeAmountKey(it.key))).toBe(false);
  });

  it("プランで単発を0・継続を減額すると、提案の側だけ顧問料が減る（現状は入れた額のまま）。変更点の言い方", () => {
    const { wh, cat } = setup(1);
    const [one, rec] = cat.items.filter((it) => isFeeAmountKey(it.key));
    const values = { [one!.key]: 0, [rec!.key]: 5000 };
    const b = savePlan(wh, cat, { name: "B", base: null, values, now: NOW });
    const req = applyPlan(b.wh, b.id, cat).request;
    const c = req.input.household.advisoryFees![0]!;
    expect(c.terms!.oneTime![0]!.amount).toBe(0);
    expect(c.terms!.recurring!.monthly).toBe(5000);
    expect(wh.request.input.household.advisoryFees![0]!.terms!.oneTime![0]!.amount).toBe(300000);
    expect(feeTotal(req)).toBeLessThan(feeTotal(wh.request));
    expect(feeTotal(req)).toBeGreaterThan(0);
    // 継続も0にすると、提案の側の顧問料は無い
    expect(feeTotal(applyValues(wh, { [one!.key]: 0, [rec!.key]: 0 }, cat))).toBe(0);
    const ch = changesOfValues(values, wh, cat);
    expect(ch.map((x) => x.label)).toEqual(["FP顧問料: 単発の料金（税込）", "FP顧問料: 継続の顧問料（月額・税込）"]);
  });
});
