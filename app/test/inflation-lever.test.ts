// 対策「物価の上昇率」（0271）: 前提条件の物価の上昇率を 0.1% 刻みのスライダーで動かす。
// - 既定はその世帯の前提条件の値・範囲は 0%〜5%（今の値が外なら広げる）・刻みは 0.1%
// - 前提条件の欄と同じキー（field:assume/inflation）で、プランの差分は前提の物価の上昇率の既定の値。例外の年・給与の上昇率・教育費の上昇率は変えない
// - 入力の欄から足す項目には重ねて出さない・事務所の「対策に最初から出す項目」で選べる・AI接続口の既定の一覧に出る
import { h } from "preact";
import { renderToString } from "preact-render-to-string";
import { describe, expect, it } from "vitest";
import { listPlanItems } from "../src/connector/plan.ts";
import type { EngineRequest, PreviewResult } from "../src/engine/types.ts";
import { fromRequest, type WorkingHousehold } from "../src/workspace/input/household.ts";
import { ItemMenu, ItemRow } from "../src/workspace/plans/ItemControls.tsx";
import { buildCatalog, INFLATION_KEY, INFLATION_SLIDER, inflationNote, type Catalog, type MovableItem } from "../src/workspace/plans/items.ts";
import { DEFAULT_LEVER_KINDS, LEVER_KINDS, leverKindOf, leverView, visibleKeys } from "../src/workspace/plans/leverChoice.ts";
import { applyValues, changesOfValues, effectiveValues, savePlan } from "../src/workspace/plans/plans.ts";
import { roles } from "../src/workspace/roles.ts";
import { bodyOf, EMPTY_CARRY, fromBody } from "../src/workspace/store/body.ts";
import { modelHousehold, preview } from "./helpers.ts";

const noop = () => undefined;
const open = (id: string): WorkingHousehold => fromRequest(modelHousehold(id));
const selfOf = (wh: WorkingHousehold) => roles(wh.request).find((r) => r.key === "self")!.member.id;
const catOf = (wh: WorkingHousehold): Catalog => buildCatalog(wh, selfOf(wh), null);
const itemOf = (cat: Catalog): MovableItem => cat.byKey.get(INFLATION_KEY)!;
const withInflation = (wh: WorkingHousehold, s: { default: string; byYear?: Record<string, string> }): WorkingHousehold => {
  const request = structuredClone(wh.request);
  request.input.assumptions = { ...request.input.assumptions!, inflation: s };
  return { ...wh, request };
};
/** その年の行の合計（行の id が prefix で始まる物） */
const rowSum = (r: PreviewResult, prefix: string, year: number) => r.table.filter((c) => c.year === year && (c.row === prefix || c.row.startsWith(`${prefix}.`))).reduce((s, c) => s + c.amount, 0);
const MODELS = ["singleEarnerTwoKids", "salariedCoupleTwoKids", "investmentCouple", "single25", "lifetime100Plan"];

describe("動かす項目の一覧", () => {
  it("どの世帯にも1つ（対策のまとまり・率のスライダー 0%〜5%・0.1% 刻み）。今の値は前提条件の物価の上昇率", () => {
    for (const id of MODELS) {
      const wh = open(id);
      const cat = catOf(wh);
      const same = cat.items.filter((it) => it.key === INFLATION_KEY);
      expect(same, id).toHaveLength(1);
      const it = same[0]!;
      expect(it.group, id).toBe("対策");
      expect(it.item).toBe("assumptions.inflation");
      expect(it.target).toEqual({ plan: "assumptions" });
      expect(it.control).toMatchObject({ kind: "rate", min: "0", max: "0.05", step: "0.001" });
      // 前提に物価の上昇率が無い世帯は、計算と同じく 0%
      expect(it.read(wh), id).toBe(wh.request.input.assumptions?.inflation?.default ?? "0");
    }
  });

  it("今の値が 0%〜5% の外なら、スライダーをその値まで広げる（入れてよい範囲は入力の欄と同じ -10%〜+10%）", () => {
    const high = withInflation(open("salariedCoupleTwoKids"), { default: "0.06" });
    expect(itemOf(catOf(high)).control).toMatchObject({ min: "0", max: "0.06", limit: { min: -10, max: 10 } });
    const low = withInflation(open("salariedCoupleTwoKids"), { default: "-0.005" });
    expect(itemOf(catOf(low)).control).toMatchObject({ min: "-0.005", max: INFLATION_SLIDER.max });
  });

  it("値の文は年○.○%。0.1% 刻みの値をそのまま読み書きする", () => {
    const it = itemOf(catOf(open("salariedCoupleTwoKids")));
    expect(it.text("0.015")).toBe("年1.5%");
    expect(it.text("0.025")).toBe("年2.5%");
    expect(it.same("0.010", "0.01")).toBe(true);
  });

  it("「＋ 動かす項目を追加」の対策のまとまりに出て、入力の欄から足す「前提条件」の同じ欄は出さない", () => {
    const wh = open("salariedCoupleTwoKids");
    const cat = catOf(wh);
    const v = leverView(cat, {}, [], {});
    const menu = renderToString(h(ItemMenu, { catalog: cat, shown: visibleKeys(v), fixed: v.fixed, onPick: noop, onClose: noop }));
    expect(menu.match(new RegExp(`data-pick="${INFLATION_KEY}"`, "g"))).toHaveLength(1);
    const section = menu.split("<section").find((s) => s.includes(`data-pick="${INFLATION_KEY}"`))!;
    expect(section).toContain("<h4>対策</h4>");
  });
});

describe("反映のしかた（プランにだけ入る）", () => {
  it("前提条件の物価の上昇率の既定の値だけを変える。例外の年・給与の上昇率・教育費の上昇率は変えない。現状は変えない", () => {
    let wh = withInflation(open("salariedCoupleTwoKids"), { default: "0.01", byYear: { "2028": "0.03" } });
    const request = structuredClone(wh.request);
    request.input.assumptions = { ...request.input.assumptions!, educationInflation: { default: "0.02" } };
    wh = { ...wh, request };
    const before = structuredClone(wh.request);
    const cat = catOf(wh);
    const out = applyValues(wh, { [INFLATION_KEY]: "0.025" }, cat);
    expect(out.input.assumptions?.inflation).toEqual({ default: "0.025", byYear: { "2028": "0.03" } });
    expect(out.input.assumptions?.wageGrowth).toEqual(before.input.assumptions?.wageGrowth);
    expect(out.input.assumptions?.educationInflation).toEqual({ default: "0.02" });
    expect(wh.request).toEqual(before);
  });

  it("物価を上げると生活費（物価に合わせる行）が増え、給与は変わらない", () => {
    const wh = open("salariedCoupleTwoKids");
    const cat = catOf(wh);
    const y = Number(wh.request.input.baseMonth.slice(0, 4)) + 15;
    const lo = preview(applyValues(wh, { [INFLATION_KEY]: "0.005" }, cat));
    const hi = preview(applyValues(wh, { [INFLATION_KEY]: "0.025" }, cat));
    expect(rowSum(hi, "cf.expense.living", y)).toBeGreaterThan(rowSum(lo, "cf.expense.living", y));
    expect(rowSum(hi, "cf.income.salary", y)).toBe(rowSum(lo, "cf.income.salary", y));
  });

  it("変えたことの一覧は「物価の上昇率 年1% → 年2.5%」", () => {
    const wh = open("salariedCoupleTwoKids");
    const cat = catOf(wh);
    const rows = changesOfValues({ [INFLATION_KEY]: "0.025" }, wh, cat);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ label: "物価の上昇率", from: "年1%", to: "年2.5%" });
  });

  it("下の文: 効く所と、変えない物（給与の上昇率・この世帯で入れた教育費の上昇率・例外の年・家賃などの決まった率）", () => {
    const wh = open("salariedCoupleTwoKids");
    expect(inflationNote(wh)).toContain("生活費・教育費などの伸びと、年金の改定に効きます");
    expect(inflationNote(wh)).toContain(`給与の上昇率（年${(Number(wh.request.input.assumptions!.wageGrowth!.default) * 100).toString()}%）`);
    expect(inflationNote(wh)).not.toContain("例外の年");
    const ex = withInflation(wh, { default: "0.01", byYear: { "2028": "0.03", "2029": "0.02" } });
    expect(inflationNote(ex)).toContain("例外の年（2年）の率");
  });
});

describe("保存（プランの差分）", () => {
  it("プランに保存すると前提の物価の上昇率（既定の値）の差分になり、世帯ファイルに書いて読み戻しても同じ値", () => {
    const wh = open("salariedCoupleTwoKids");
    const cat = catOf(wh);
    const r = savePlan(wh, cat, { name: "B 物価2.5%", base: null, values: { [INFLATION_KEY]: "0.025" }, now: "2026-12-02T00:00:00+09:00" });
    const plan = r.wh.proposals.find((p) => p.id === r.id)!;
    expect(plan.diffs).toHaveLength(1);
    expect(plan.diffs[0]).toMatchObject({ target: { plan: "assumptions" }, item: "assumptions.inflation", at: ["default"] });
    expect(effectiveValues(r.wh, r.id)).toEqual({ [INFLATION_KEY]: "0.025" });
    const back = fromBody(bodyOf({ wh: r.wh, workspace: { template: null, band: [r.id], base: "current", selected: r.id, shownItems: [] }, display: { result: {}, balance: {} } as never, carry: EMPTY_CARRY }));
    expect(effectiveValues(back.wh, r.id)).toEqual({ [INFLATION_KEY]: "0.025" });
  });
});

describe("対策に最初から出す項目（事務所の既定値）", () => {
  it("種類「物価の上昇率」で選べる。既定の組み合わせには入れない", () => {
    expect(LEVER_KINDS.find((k) => k.kind === "premise:inflation")).toMatchObject({ group: "対策", label: "物価の上昇率" });
    expect(DEFAULT_LEVER_KINDS).not.toContain("premise:inflation");
    expect(leverKindOf(INFLATION_KEY)).toBe("premise:inflation");
    const cat = catOf(open("salariedCoupleTwoKids"));
    expect(leverView(cat, {}, [], {}).top.some((it) => it.key === INFLATION_KEY)).toBe(false);
    const v = leverView(cat, { shown: ["premise:inflation"] }, [], {});
    expect(v.fixed.has(INFLATION_KEY)).toBe(true);
    expect(v.top.map((it) => it.key)).toContain(INFLATION_KEY);
  });

  it("足していなくても、選んだプランで値が入っていれば出す（外せる）", () => {
    const cat = catOf(open("salariedCoupleTwoKids"));
    const v = leverView(cat, {}, [], { [INFLATION_KEY]: "0.02" });
    expect(v.added.map((it) => it.key)).toContain(INFLATION_KEY);
  });

  it("行は 0.1% ずつ動くスライダー（つまみの値の単位は率の 10万分の1）と、基準のプランの値", () => {
    const wh = open("salariedCoupleTwoKids");
    const it = itemOf(catOf(wh));
    const html = renderToString(h(ItemRow, { item: it, value: "0.02", base: "0.01", wh, onSlide: noop, onRelease: noop, onRemove: null, baseLabel: "基準（A）" }));
    expect(html).toContain('type="range"');
    expect(html).toContain('min="0"');
    expect(html).toContain('max="5000"');
    expect(html).toContain('step="100"');
    expect(html).toContain("年2%");
    expect(html).toContain("基準（A）: 年1%");
  });
});

describe("AI接続口（list_plan_items）", () => {
  it("既定の一覧（入力の欄の項目を除く）に、対策のまとまりの率の項目として出る", () => {
    const req: EngineRequest = modelHousehold("salariedCoupleTwoKids");
    const out = JSON.parse(listPlanItems(JSON.stringify(req), "{}", "null")) as { items: { target: string; item: string; label: string; group: string; kind: string; slider?: unknown; value: unknown }[] };
    const it = out.items.find((x) => x.item === "assumptions.inflation");
    expect(it).toMatchObject({ target: "assumptions", label: "物価の上昇率", group: "対策", kind: "rate", slider: { min: "0", max: "0.05", step: "0.001" }, value: req.input.assumptions?.inflation?.default ?? "0" });
  });
});
