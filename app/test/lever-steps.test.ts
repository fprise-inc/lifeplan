// 対策のつまみの刻み（0272）: 月額のスライダーは5,000円の刻み、数値の欄は0.1万円＝1,000円単位。刻みを細かくした値（1,000円単位）が、
// 計算・プランの保存（世帯ファイルの本文）・変えたことと提案書の文・AI接続（候補と plan_changes）で丸められたり断られたりしないこと。
// スライダーの刻みの数が、どの見本・モデル世帯でも動かしやすい数に収まること
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { REPO_DIR } from "../scripts/lib.ts";
import { applyPlan } from "../src/connector/plan.ts";
import type { AiCandidate } from "../src/engine/host.ts";
import type { EngineRequest } from "../src/engine/types.ts";
import { h } from "preact";
import { renderToString } from "preact-render-to-string";
import { candidateRows } from "../src/workspace/ai/model.ts";
import { KNOWN_DEMOS } from "../src/workspace/catalog.ts";
import { fromRequest, type WorkingHousehold } from "../src/workspace/input/household.ts";
import { readLevers } from "../src/workspace/levers.ts";
import { committedYen, ItemRow, manInputText, parseManInput, parsePctInput } from "../src/workspace/plans/ItemControls.tsx";
import { amountRange, amountStepOf, buildCatalog, INFLATION_KEY, LOAN_AMOUNT_STEP, MONTHLY_AMOUNT_STEP, NISA_MONTHLY_REACH, WORK_ANNUAL_STEP, type Catalog, type ItemValue, type MovableItem } from "../src/workspace/plans/items.ts";
import { applyValues, changesOfValues, effectiveValues, savePlan, type Values } from "../src/workspace/plans/plans.ts";
import { roles } from "../src/workspace/roles.ts";
import { DEFAULT_BALANCE_SETTINGS, DEFAULT_DISPLAY_SETTINGS } from "../src/workspace/settings.ts";
import { bodyOf, EMPTY_CARRY, fromBody } from "../src/workspace/store/body.ts";
import { modelHousehold, preview, screenYears } from "./helpers.ts";

const NOW = "2026-12-02T00:00:00Z";
const ids = readdirSync(join(REPO_DIR, "data", "modelHouseholds"))
  .filter((f) => f.endsWith(".json"))
  .map((f) => f.replace(/\.json$/, ""));

function open(id: string): { wh: WorkingHousehold; cat: Catalog; self: string; req: EngineRequest } {
  const req = structuredClone(modelHousehold(id));
  const self = roles(req).find((r) => r.key === "self")!.member.id;
  const wh = fromRequest(req);
  return { wh, cat: buildCatalog(wh, self, KNOWN_DEMOS.find((d) => d.id === id) ?? null), self, req };
}
const assets = (wh: WorkingHousehold, cat: Catalog, values: Values) => {
  const r = applyValues(wh, values, cat);
  return screenYears(preview(r), r).map((y) => y.financialAssets);
};

describe("スライダーの刻みの数（動かしやすさ）", () => {
  it.each(ids)("%s: 毎月の生活費・NISA は5,000円の刻みで、端から端まで6〜40目盛り（1目盛りは今の値の5%以下）", (id) => {
    const { wh, cat } = open(id);
    for (const key of ["lever:livingMonthly", "lever:nisaMonthly"]) {
      const it = cat.byKey.get(key);
      if (it === undefined) continue;
      const c = it.control;
      expect(c.kind, key).toBe("range");
      if (c.kind !== "range") continue;
      expect(c.step, key).toBe(MONTHLY_AMOUNT_STEP);
      // 画面と同じく、今の値が範囲の外なら広げる（App.tsx の対策の行）
      const now = it.read(wh);
      const r = amountRange(c.min, c.max, typeof now === "number" ? now : null);
      const n = (r.max - r.min) / c.step;
      expect(Number.isInteger(n), key).toBe(true);
      if (key === "lever:livingMonthly") {
        expect(n, `${id} ${key} ${r.min}〜${r.max}`).toBeGreaterThanOrEqual(6);
        expect(n, `${id} ${key} ${r.min}〜${r.max}`).toBeLessThanOrEqual(40);
        // 1目盛りは今の値の5%を超えない（生活費は月10万円以上の世帯）
        if (typeof now === "number" && now >= 100_000) expect(c.step / now, id).toBeLessThanOrEqual(0.05);
      } else expect(n, `${id} ${key}`).toBeLessThanOrEqual(40);
    }
  });

  it("幅の広い月額（資産運用の毎月の積立額 0〜30万円・毎月の取り崩し額 0〜50万円）は1万円の刻みのまま（5,000円では60〜100目盛りになる）", () => {
    const { cat } = open("salariedCoupleTwoKids");
    for (const key of ["inv:monthly", "inv:wAmt"]) {
      const c = cat.byKey.get(key)!.control;
      expect(c.kind, key).toBe("range");
      if (c.kind === "range") expect(c.step, key).toBe(10_000);
    }
    expect(amountStepOf("月", 200_000)).toBe(5_000);
    expect(amountStepOf("月", 210_000)).toBe(10_000);
    expect(amountStepOf("年", 100_000)).toBe(10_000);
    expect(amountStepOf("", 100_000)).toBe(10_000);
  });

  it.each(ids)("%s: NISA は見本の目盛りによらず月10万円（つみたて投資枠の上限）まで。借入額・繰上返済は10万円、配偶者の年収は5万円の刻み（端も刻みの倍数）", (id) => {
    const { cat } = open(id);
    const nisa = cat.byKey.get("lever:nisaMonthly")?.control;
    if (nisa?.kind === "range") expect(nisa.max, id).toBeGreaterThanOrEqual(NISA_MONTHLY_REACH);
    for (const it of cat.items) {
      const c = it.control;
      if (/^loan:.+:(principal|prepay)$/.test(it.key) && c.kind === "range") {
        expect(c.step, it.key).toBe(LOAN_AMOUNT_STEP);
        expect(c.min % LOAN_AMOUNT_STEP, it.key).toBe(0);
        expect(c.max % LOAN_AMOUNT_STEP, it.key).toBe(0);
      }
      if (c.kind === "work") {
        expect(c.step, it.key).toBe(WORK_ANNUAL_STEP);
        expect(c.max % WORK_ANNUAL_STEP, it.key).toBe(0);
        expect(c.max / c.step, it.key).toBeLessThanOrEqual(400);
      }
    }
  });
});

const row = (wh: WorkingHousehold, it: MovableItem, value: ItemValue) => renderToString(h(ItemRow, { item: it, value, base: it.read(wh), wh, onSlide: () => undefined, onRelease: () => undefined, onRemove: null }));

describe("画面に刻みの文を出さない・配分は5%ずつ（0272）", () => {
  it("足した金額・年収・率の項目の下に「〇〇円ずつ」を出さない。配分のスライダーは step=5", () => {
    const { wh, cat } = open("dualAssetsTwoKids");
    const pick = (re: RegExp) => cat.items.find((x) => re.test(x.key))!;
    for (const it of [pick(/^inv:monthly$/), pick(/^loan:.+:prepay$/), pick(/^spouse:.+:work$/), pick(/^loan:.+:rate$/)]) expect(row(wh, it, it.read(wh)), it.key).not.toContain("ずつ");
    const mix = pick(/^mix:/);
    const html = row(wh, mix, mix.read(wh));
    expect(html).toContain('step="5"');
    expect(html).not.toContain('step="10"');
  });
});

describe("率の数値の欄（%。0272）", () => {
  it("% で入れ、スライダーの刻みに丸めない（0.475% は 0.00475）。全角・%付きも可。小数4桁以上・範囲の外・空は理由", () => {
    expect(parsePctInput("0.475", undefined)).toEqual({ rate: "0.00475" });
    expect(parsePctInput("０．４７５％", undefined)).toEqual({ rate: "0.00475" });
    expect(parsePctInput("1.25", { min: 0, max: 10 })).toEqual({ rate: "0.0125" });
    expect(parsePctInput("-2", { min: -10, max: 15 })).toEqual({ rate: "-0.02" });
    expect(parsePctInput("0.4751", undefined)).toEqual({ problem: "小数3桁（0.001%）までで入れてください" });
    expect(parsePctInput("16", { min: -10, max: 15 })).toEqual({ problem: "-10%〜15%で入れてください" });
    expect(parsePctInput("-1", undefined)).toEqual({ problem: "0%〜100%で入れてください" });
    expect(parsePctInput("", undefined)).toEqual({ problem: "空にはできません。値を入れてください" });
    expect(parsePctInput("abc", undefined)).toEqual({ problem: "数字（%）で入れてください" });
  });

  it("率の項目（ローンの金利・利回り・取り崩し率・物価の上昇率など）には % の欄が出て、今の値を % で見せる", () => {
    const { wh, cat } = open("dualAssetsTwoKids");
    const rates = cat.items.filter((x) => x.control.kind === "rate");
    expect(rates.length).toBeGreaterThan(3);
    for (const it of rates) {
      const html = row(wh, it, it.read(wh));
      expect(html, it.key).toContain("data-rate-input");
      expect(html, it.key).toContain("（% で入れる）");
    }
    expect(rates.some((x) => x.key === INFLATION_KEY)).toBe(true);
  });

  it("入れた 0.475% のローンの金利・1.75% の物価の上昇率が、そのまま計算に入る", () => {
    const { wh, cat } = open("dualAssetsTwoKids");
    const loan = cat.items.find((x) => /^loan:.+:rate$/.test(x.key))!;
    const id = (loan.target as { object: string }).object;
    const r = applyValues(wh, { [loan.key]: "0.00475" }, cat);
    expect(r.input.household.debts!.find((d) => d.id === id)!.rateSchedule[0]!.rate).toBe("0.00475");
    const inf = cat.byKey.get(INFLATION_KEY)!;
    const r2 = applyValues(wh, { [INFLATION_KEY]: "0.0175" }, cat);
    expect(inf.read({ ...wh, request: r2 })).toBe("0.0175");
    // スライダーの外の値でも、スライダーの範囲を広げて見せる（端は刻みの倍数）
    const html = row(wh, loan, "0.00475");
    expect(html).toContain('value="475"');
  });
});

describe("数値の欄（0.1万円＝1,000円単位）", () => {
  it("欄に入って出ただけなら、1,000円未満の端数のある額（内訳の合計など）を丸めない", () => {
    const shown = manInputText(253_456);
    expect(shown).toBe("25.3");
    expect(committedYen(shown, shown)).toBeNull();
    // 打ち直せば、その額（1,000円単位）
    expect(committedYen("25.4", shown)).toBe(254_000);
    expect(committedYen("25.35", shown)).toBe(254_000);
    expect(committedYen("abc", shown)).toBeUndefined();
    expect(parseManInput("25.3")).toBe(253_000);
  });
});

describe("1,000円単位の値が、計算・保存・文・AI接続で丸められない", () => {
  const S = "salariedCoupleTwoKids";

  it("総額の生活費: 25.3万円がそのまま生活費の行に入り、計算の結果も25万円・25.5万円の間で変わる", () => {
    const { wh, cat, self } = open(S);
    const now = readLevers(wh.request, self).livingMonthly!;
    expect(now % 10_000).toBe(0);
    const v = now + 3_000;
    const r = applyValues(wh, { "lever:livingMonthly": v }, cat);
    expect(readLevers(r, self).livingMonthly).toBe(v);
    const a = assets(wh, cat, {});
    const b = assets(wh, cat, { "lever:livingMonthly": v });
    const c = assets(wh, cat, { "lever:livingMonthly": now + 5_000 });
    expect(b).not.toEqual(a);
    expect(b).not.toEqual(c);
    expect(b.every((x, i) => x <= (a[i] as number) && x >= (c[i] as number))).toBe(true);
  });

  it("内訳の生活費（0262）: 内訳の合計をそろえる月額に1,000円単位の額をそのまま書き、費目の値は変えない", () => {
    const { wh, cat, self } = open("unexplainedSpending");
    const l = wh.request.input.household.livingExpenses![0]!;
    expect(l.mode).toBe("byCategory");
    const sum = readLevers(wh.request, self).livingMonthly!;
    const v = sum - 7_000;
    const r = applyValues(wh, { "lever:livingMonthly": v }, cat);
    const m = r.input.household.livingExpenses![0]!;
    expect(m.categoryTotal?.value).toBe(v);
    expect(m.categories).toEqual(l.categories);
    expect(readLevers(r, self).livingMonthly).toBe(v);
    expect(assets(wh, cat, { "lever:livingMonthly": v })).not.toEqual(assets(wh, cat, { "lever:livingMonthly": sum - 5_000 }));
  });

  it("プランに保存して世帯ファイルの本文を書き・読み直しても、1,000円単位の値が残る（形式は変えない）", () => {
    const { wh, cat, self } = open(S);
    const now = readLevers(wh.request, self).livingMonthly!;
    const values: Values = { "lever:livingMonthly": now - 12_000, "lever:nisaMonthly": 33_000, "inv:monthly": 47_000 };
    const s = savePlan(wh, cat, { name: "プランB", base: null, values, now: NOW });
    const body = bodyOf({ wh: s.wh, workspace: { template: null, band: [s.id], base: "current", selected: s.id, shownItems: [] }, display: { result: DEFAULT_DISPLAY_SETTINGS, balance: DEFAULT_BALANCE_SETTINGS }, carry: EMPTY_CARRY });
    const back = fromBody(body).wh;
    const cat2 = buildCatalog(back, self, KNOWN_DEMOS.find((d) => d.id === S) ?? null);
    const got = effectiveValues(back, s.id);
    for (const [k, v] of Object.entries(values)) expect(got[k], k).toBe(v);
    expect(applyValues(back, got, cat2).input).toEqual(applyValues(wh, values, cat).input);
  });

  it("変えたことと提案書の文は、万円の小数1桁で出す（「月25.3万円」。四捨五入して「月25万円」にしない）", () => {
    const { wh, cat, self } = open(S);
    const now = readLevers(wh.request, self).livingMonthly!;
    const rows = changesOfValues({ "lever:livingMonthly": 253_000, "lever:nisaMonthly": 35_000 }, wh, cat);
    expect(rows.find((r) => r.key === "lever:livingMonthly")?.to).toBe("月25.3万円");
    expect(rows.find((r) => r.key === "lever:nisaMonthly")?.to).toBe("月3.5万円");
    expect(now).not.toBe(253_000);
  });

  it("AI接続: plan_changes と AIからの候補の1,000円単位の生活費を、そのまま反映する（丸めない・断らない）", () => {
    const { wh, cat, self } = open(S);
    const it = cat.byKey.get("lever:livingMonthly")!;
    const target = (it.target as { object: string }).object;
    const v = readLevers(wh.request, self).livingMonthly! - 8_000;
    const got = JSON.parse(applyPlan(JSON.stringify(wh.request), JSON.stringify([{ target, item: it.item, value: v }]), JSON.stringify({ args: { sampleId: S }, office: null }))) as { status: string; request?: EngineRequest; changes: { status: string }[] };
    expect(got.status).toBe("ok");
    expect(got.changes.map((c) => c.status)).toEqual(["applied"]);
    expect(readLevers(got.request!, self).livingMonthly).toBe(v);
    const cand: AiCandidate = { id: "c-1", source: "ai", shareId: "s-1", receivedAt: NOW, title: "生活費を下げるプラン", summary: "比較するため", diffs: [{ id: "d1", target: { object: target }, item: it.item, op: "set", value: v, note: null }], origin: { kind: "ai", connector: "client 1.0" }, status: "pending", decidedAt: null, decidedBy: null, planId: null };
    const rows = candidateRows(cand, wh, cat);
    expect(rows[0]!.reason).toBeNull();
    expect(rows[0]!.value).toBe(v);
  });
});
