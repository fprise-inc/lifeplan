// AI接続口の「事務所の前提条件の既定値と推定の値」（get_office_estimates。0289）: 一覧は画面の表（前提条件の欄・推定の値の一覧・推定で埋めない入力欄）と同じで、
// 今の値は画面と同じ読み方（前提条件は officePremises(readOfficeSettings)、推定の値は readOfficeEstimates・usable・officialUpdates）と同じ答え。
// アプリから読めないときは一覧と公式の値だけ。FP が書いた根拠の文・料金表・ほかの既定値は答えに出ない。値を変える道は無い
import { describe, expect, it } from "vitest";
import { FILL_TARGETS } from "../../hearing/src/estimates.ts";
import { officialMasterValue, type BracketStep } from "../../hearing/src/statistics.ts";
import { ESTIMATES_LIMIT_DEFAULT, OFFICE_ESTIMATES_SCHEMA, officeEstimates, officePremiseValues, type OfficeEstimatesArgs } from "../src/connector/officeEstimates.ts";
import { PREMISE_DEFS, PREMISE_SECTION_LABELS } from "../src/workspace/input/premiseDefaults.ts";
import { estimateEntries, summaryText } from "../src/workspace/office/estimateCatalog.ts";
import { EMPTY_ESTIMATES, withNoFill, withOfficeValue, type OfficeEstimates } from "../src/workspace/office/estimates.ts";
import { officePageName } from "../src/workspace/office/pageNames.ts";
import { officeLiveValue, officePremises, readOfficeSettings } from "../src/workspace/office/settings.ts";

const LIVING = "living.statistics.basicMonthly";
const CARE_MONTHS = "care.statistics.months";
const LAND_SHARE = "preset.realEstate.landShare";

interface Premise {
  id: string;
  label: string;
  section: string;
  type: string;
  range: { min: number; max: number; unit: string };
  standard: { value: string | null; text: string };
  estimateId?: string;
  current?: { value: string | null; text: string; decided: boolean };
}
interface Item {
  id: string;
  group: string;
  name: string;
  unit: string;
  axis?: string;
  steps?: string[];
  kind: string;
  use?: string;
  legacy?: boolean;
  official: { value: unknown; text: string; source: string; retrievedAt: string | null; reviewed: boolean; rev: number };
  office?: { value: unknown; text: string; changedOn: string; basis: string; basisText?: string; inUse: boolean; officialThen: { rev: number; value: unknown }; officialUpdated?: { kind: string; change: string | null } };
}
interface Answer {
  status: string;
  schema: string;
  listed: string;
  counts?: { premisesDecided: number; estimatesChanged: number; noFill: number; officialUpdated: number };
  premises: Premise[];
  estimateGroups: { group: string; count: number; changed?: number }[];
  estimates: { total: number; offset: number; count: number; items: Item[]; note?: string };
  noFill?: { id: string; label: string; note: string; on?: boolean }[];
  notIncluded: string[];
  howToChange: string;
  id?: string;
  near?: string[];
  group?: string;
}

const call = (office: unknown, args: OfficeEstimatesArgs = {}): Answer => JSON.parse(officeEstimates(JSON.stringify(office), JSON.stringify({ running: office !== null, ...args }))) as Answer;

/** アプリ本体の切り出し（crates/ai-share の office_read）と同じ形にする: 推定の値は値・変えた日・公式の版と値・根拠の文があるかの印だけ */
function cut(defaults: Record<string, unknown>, e: OfficeEstimates = EMPTY_ESTIMATES): Record<string, unknown> {
  const values = Object.fromEntries(Object.entries(e.values).map(([id, v]) => [id, { value: v.value, changedOn: v.changedOn, officialRev: v.officialRev, officialValue: v.officialValue, ...(v.text !== undefined ? { hasText: true } : {}) }]));
  return { ...defaults, estimates: { values, noFill: e.noFill } };
}

const livingTable = (): readonly BracketStep[] => officialMasterValue(LIVING)?.value as readonly BracketStep[];

describe("一覧（アプリから読めないとき）", () => {
  const a = call(null);

  it("前提条件は画面の欄の表と同じ（id・事務所の既定値の画面の名前・区画・提供元の既定の値）。今の値は無い", () => {
    expect(a.status).toBe("ok");
    expect(a.schema).toBe(OFFICE_ESTIMATES_SCHEMA);
    expect(a.listed).toBe("overview");
    expect(a.counts).toBeUndefined();
    expect(a.premises.map((p) => p.id)).toEqual(PREMISE_DEFS.map((d) => d.id));
    for (const d of PREMISE_DEFS) {
      const p = a.premises.find((x) => x.id === d.id);
      expect(p?.label, d.id).toBe(d.officeLabel ?? d.label);
      expect(p?.section, d.id).toBe(PREMISE_SECTION_LABELS[d.section]);
      expect(p?.standard.value, d.id).toBe(d.standard);
      expect(p?.current, d.id).toBeUndefined();
    }
    const inflation = a.premises.find((p) => p.id === "inflation");
    expect(inflation).toMatchObject({ label: "物価上昇率（年）", section: "経済の前提", type: "rate", range: { min: -10, max: 10, unit: "%" }, standard: { value: "0.01", text: "1%" } });
    // 値を持たずほかの値と同じになる物は、言葉で
    expect(a.premises.find((p) => p.id === "educationInflation")?.standard).toEqual({ value: null, text: "物価上昇率と同じ" });
    expect(a.premises.find((p) => p.id === "realEstateValuation.usefulLife.wood")).toMatchObject({ type: "years", range: { unit: "年" }, standard: { value: "22", text: "22年" } });
    // 置き場所が事務所の推定の値の物は、その値ID を添える
    expect(a.premises.find((p) => p.id === "realEstateValuation.landShare")).toMatchObject({ estimateId: LAND_SHARE, standard: { value: "0.3", text: "30%" } });
  });

  it("推定の値はまとまりごとの数だけ（事務所で変えた値は読めないので並べない）。推定で埋めない入力欄は画面の一覧と同じ", () => {
    const all = estimateEntries();
    expect(a.estimateGroups.reduce((s, g) => s + g.count, 0)).toBe(all.filter((e) => e.legacy !== true).length);
    expect(a.estimateGroups.every((g) => g.changed === undefined)).toBe(true);
    expect(a.estimates).toMatchObject({ total: 0, count: 0, items: [] });
    expect(a.estimates.note).toContain("group・query・ids");
    expect(a.noFill?.map((t) => t.id)).toEqual(FILL_TARGETS.map((t) => t.id));
    expect(a.noFill?.every((t) => t.on === undefined)).toBe(true);
    expect(a.howToChange).toContain(`「${officePageName("premises")}」`);
    expect(a.howToChange).toContain(`「${officePageName("estimates")}」`);
    expect(a.howToChange).toContain("読むだけ");
    expect(a.notIncluded.join(" ")).toContain("FP顧問料の料金表");
  });

  it("まとまり・語・id で選ぶと、公式の値・出典・段の名前を返す（アプリが起動していなくても）", () => {
    const care = call(null, { group: "介護" });
    expect(care.listed).toBe("filtered");
    expect(care.premises).toEqual([]);
    expect(care.noFill).toBeUndefined();
    expect(care.estimates.items.map((i) => i.id)).toEqual(estimateEntries().filter((e) => e.group === "介護").map((e) => e.id));
    const months = care.estimates.items.find((i) => i.id === CARE_MONTHS);
    const official = officialMasterValue(CARE_MONTHS);
    expect(months).toMatchObject({ name: "介護の期間", unit: "months", kind: "statistic", official: { value: official?.value, rev: official?.rev, reviewed: official?.reviewed, retrievedAt: official?.retrievedAt } });
    expect(months?.official.text).toBe(`${String(official?.value)}か月`);
    expect(months?.official.source).not.toBe("");
    expect(months?.office).toBeUndefined();

    const one = call(null, { ids: [LIVING, "inflation"] });
    expect(one.premises.map((p) => p.id)).toEqual(["inflation"]);
    expect(one.estimates.items.map((i) => i.id)).toEqual([LIVING]);
    const living = one.estimates.items[0];
    expect(living?.axis).toBe("世帯人員");
    expect(living?.steps?.length).toBe(livingTable().length);
    expect(living?.steps?.[1]).toBe("2人");
    expect(living?.official.value).toEqual(livingTable());
    // 出典の文から、データの読み方の注記は外す（画面と同じ）
    expect(living?.official.source).not.toContain("upTo");

    const found = call(null, { query: "土地 割合" });
    expect(found.premises.map((p) => p.id)).toEqual(["realEstateValuation.landShare"]);
    expect(found.estimates.items.some((i) => i.id === LAND_SHARE)).toBe(true);
    // コードの中の目安には効く所を添える
    expect(call(null, { ids: [LAND_SHARE] }).estimates.items[0]).toMatchObject({ kind: "preset", use: expect.any(String) as unknown });
  });

  it("数の多いまとまりは limit 件ずつ（既定 50）。前の分け方の値は、探したとき・id で選んだときだけ", () => {
    const edu = call(null, { group: "教育" });
    expect(edu.estimates.total).toBeGreaterThan(ESTIMATES_LIMIT_DEFAULT);
    expect(edu.estimates.count).toBe(ESTIMATES_LIMIT_DEFAULT);
    const next = call(null, { group: "教育", offset: ESTIMATES_LIMIT_DEFAULT, limit: 500 });
    expect(next.estimates.offset).toBe(ESTIMATES_LIMIT_DEFAULT);
    expect(edu.estimates.count + next.estimates.count).toBe(edu.estimates.total);
    expect(new Set([...edu.estimates.items, ...next.estimates.items].map((i) => i.id)).size).toBe(edu.estimates.total);
    const legacy = estimateEntries().find((e) => e.legacy === true);
    expect(legacy).toBeDefined();
    expect(call(null, { group: "生活費", limit: 200 }).estimates.items.some((i) => i.id === legacy?.id)).toBe(false);
    expect(call(null, { ids: [legacy?.id ?? ""] }).estimates.items[0]).toMatchObject({ id: legacy?.id, legacy: true });
  });

  it("知らない id・まとまりは、近い値ID・まとまりの一覧を返す", () => {
    const bad = call(null, { ids: ["care.statistics.month"] });
    expect(bad.status).toBe("unknownId");
    expect(bad.id).toBe("care.statistics.month");
    expect(bad.estimateGroups.length).toBeGreaterThan(5);
    const g = call(null, { group: "年金" });
    expect(g.status).toBe("unknownGroup");
    expect(g.estimateGroups.map((x) => x.group)).toContain("介護");
  });
});

describe("今の値（アプリから読めたとき）", () => {
  it("事務所で何も変えていなければ、前提条件は提供元の既定の値のまま・推定の値は0件", () => {
    const a = call({});
    expect(a.counts).toEqual({ premisesDecided: 0, estimatesChanged: 0, noFill: 0, officialUpdated: 0 });
    expect(a.premises.every((p) => p.current?.decided === false)).toBe(true);
    expect(a.premises.find((p) => p.id === "inflation")?.current).toEqual({ value: "0.01", text: "1%", decided: false });
    expect(a.premises.find((p) => p.id === "educationInflation")?.current).toEqual({ value: null, text: "物価上昇率と同じ", decided: false });
    expect(a.estimates.items).toEqual([]);
    expect(a.estimateGroups.every((g) => g.changed === 0)).toBe(true);
    expect(a.noFill?.every((t) => t.on === false)).toBe(true);
    // 事務所データを読めなかった（null が届いた）ときも、起動していれば既定として読む
    expect(JSON.parse(officeEstimates("null", JSON.stringify({ running: true })))).toEqual(JSON.parse(JSON.stringify(a)));
  });

  it("前提条件は、画面の読み方（officePremises(readOfficeSettings)）と同じ値になる（範囲の外・形の違う値・知らない欄は読まない）", () => {
    const cases: Record<string, unknown>[] = [
      { assumptions: { inflation: "0.02", wageGrowth: "0.015", investmentReturn: "0.03", depositReturn: "0.002", educationInflation: "0.025", pensionMacroSlide: "0.009", pensionMacroSlideEmployee: "0.005", heldEstateGrowth: "-0.01" } },
      { realEstateValuation: { landGrowth: "0.005", usefulLife: { wood: 30, rc: 60, nope: 40 } }, assetReturns: { "equity.global": "0.06", "cash.deposit": "0.003", realEstate: "0.09", unknown: "0.01" } },
      // 範囲の外・形の違う値
      { assumptions: { inflation: "0.5", wageGrowth: 0.01, investmentReturn: "3%", depositReturn: "0.16", pensionMacroSlide: "-0.001", heldEstateGrowth: "0.15" }, realEstateValuation: { landGrowth: "0.11", usefulLife: { wood: 0, rc: 22.5, steel: "34" } }, assetReturns: { "equity.domestic": "0.151", "bond.domestic": null } },
      { assumptions: "x", realEstateValuation: [], assetReturns: 3 },
      {},
    ];
    for (const c of cases) {
      const s = readOfficeSettings(c);
      expect(officePremiseValues(c), JSON.stringify(c)).toEqual(officePremises(s));
      const a = call(cut(c));
      for (const d of PREMISE_DEFS) {
        if (d.live !== undefined) continue;
        const p = a.premises.find((x) => x.id === d.id);
        const want = officePremises(s)[d.id];
        expect(p?.current?.decided, d.id).toBe(want !== undefined);
        expect(p?.current?.value, d.id).toBe(want ?? d.standard);
      }
    }
    const a = call(cut(cases[0] ?? {}));
    expect(a.premises.find((p) => p.id === "inflation")?.current).toEqual({ value: "0.02", text: "2%", decided: true });
    expect(a.premises.find((p) => p.id === "assetReturns.realEstate")?.current).toEqual({ value: "-0.01", text: "-1%", decided: true });
    expect(a.counts?.premisesDecided).toBe(8);
  });

  it("置き場所が事務所の推定の値の前提条件（土地の割合など）は、事務所の推定の値を読む（画面の officeLiveValue と同じ）", () => {
    const e = withOfficeValue(EMPTY_ESTIMATES, LAND_SHARE, "0.4", null, "2026-11-20");
    const a = call(cut({}, e));
    const s = readOfficeSettings({ estimates: e });
    for (const d of PREMISE_DEFS) {
      if (d.live === undefined) continue;
      expect(a.premises.find((p) => p.id === d.id)?.current?.value, d.id).toBe(officeLiveValue(s, d));
    }
    expect(a.premises.find((p) => p.id === "realEstateValuation.landShare")?.current).toEqual({ value: "0.4", text: "40%", decided: true });
    expect(a.premises.find((p) => p.id === "realEstateValuation.saleCostRate")?.current).toEqual({ value: "0.04", text: "4%", decided: false });
    expect(a.counts?.premisesDecided).toBe(1);
  });

  it("事務所で変えた推定の値は、あらましに並ぶ（事務所の値・変えた日・公式の値・根拠の文があるか）。FP が書いた文は出ない", () => {
    const table = livingTable().map((s) => (s.upTo === 2 ? { ...s, amount: 250000 } : s));
    let e = withOfficeValue(EMPTY_ESTIMATES, CARE_MONTHS, 60, "当事務所のお客さまの平均（2026年調べ）", "2026-11-02");
    e = withOfficeValue(e, LIVING, table, null, "2026-11-10");
    e = withNoFill(e, "retirementBenefit.amount", true);
    e = withNoFill(e, "engine.care", true);
    const a = call(cut({ fee: { oneTime: 123456 }, branding: { name: "見本の事務所" } }, e));
    expect(a.counts).toMatchObject({ estimatesChanged: 2, noFill: 2, officialUpdated: 0 });
    expect(a.estimates.items.map((i) => i.id).sort()).toEqual([CARE_MONTHS, LIVING].sort());
    const care = a.estimates.items.find((i) => i.id === CARE_MONTHS);
    const official = officialMasterValue(CARE_MONTHS);
    expect(care?.office).toEqual({ value: 60, text: "60か月", changedOn: "2026-11-02", basis: "written", inUse: true, officialThen: { rev: official?.rev, value: official?.value } });
    const living = a.estimates.items.find((i) => i.id === LIVING);
    expect(living?.office).toMatchObject({ value: table, basis: "auto", basisText: "事務所の目安（2026年11月）", inUse: true });
    const entry = estimateEntries().find((x) => x.id === LIVING);
    expect(living?.office?.text).toBe(entry === undefined ? "" : summaryText(entry, table));
    expect(a.estimateGroups.find((g) => g.group === "介護")?.changed).toBe(1);
    expect(a.estimateGroups.find((g) => g.group === "生活費")?.changed).toBe(1);
    expect(a.noFill?.filter((t) => t.on === true).map((t) => t.id)).toEqual(["retirementBenefit.amount", "engine.care"]);
    // 変えた値だけ・まとまりで絞る
    expect(call(cut({}, e), { changedOnly: true, group: "介護" }).estimates.items.map((i) => i.id)).toEqual([CARE_MONTHS]);
    // まとまりで選ぶと、変えていない値は公式の値だけ・変えた値には事務所の値も付く
    const g = call(cut({}, e), { group: "介護" }).estimates.items;
    expect(g.filter((i) => i.office !== undefined).map((i) => i.id)).toEqual([CARE_MONTHS]);
    // FP が書いた文・料金表・名前は、届いても答えに出ない
    const leaked = JSON.parse(JSON.stringify(cut({ fee: { oneTime: 123456 }, branding: { name: "見本の事務所" } }, e))) as { estimates: { values: Record<string, Record<string, unknown>> } };
    (leaked.estimates.values[CARE_MONTHS] as Record<string, unknown>).text = "当事務所のお客さまの平均（2026年調べ）";
    const text = officeEstimates(JSON.stringify(leaked), JSON.stringify({ running: true }));
    expect(text).not.toContain("当事務所のお客さま");
    expect(text).not.toContain("123456");
    expect(text).not.toContain("見本の事務所");
  });

  it("公式の値が新しくなった値・使えなくなった値は、そのことを添える（画面の知らせと同じ決まり）", () => {
    const base = withOfficeValue(EMPTY_ESTIMATES, CARE_MONTHS, 60, null, "2026-01-10");
    const v = base.values[CARE_MONTHS];
    if (v === undefined) throw new Error("値が無い");
    // 前の版の公式の値（50か月）のときに変えた
    const older: OfficeEstimates = { ...base, values: { [CARE_MONTHS]: { ...v, officialRev: v.officialRev - 1, officialValue: 50 } } };
    const a = call(cut({}, older));
    expect(a.counts?.officialUpdated).toBe(1);
    const care = a.estimates.items.find((i) => i.id === CARE_MONTHS);
    expect(care?.office).toMatchObject({ inUse: true, officialThen: { rev: v.officialRev - 1, value: 50 }, officialUpdated: { kind: "value", change: `50か月 → ${String(officialMasterValue(CARE_MONTHS)?.value)}か月` } });
    // 段の数が公式と違う表は使えない（計算にも推定にも使っていない）
    const short = livingTable().slice(1);
    const broken: OfficeEstimates = { values: { [LIVING]: { value: short, changedOn: "2026-01-10", officialRev: 1, officialValue: short } }, noFill: [] };
    const b = call(cut({}, broken)).estimates.items.find((i) => i.id === LIVING);
    expect(b?.office).toMatchObject({ inUse: false, officialUpdated: { kind: "broken" } });
  });

  it("読めない事務所の値（知らない値ID・法令の値・形の違う値）は並べない（画面の readOfficeEstimates と同じ）", () => {
    const raw = {
      estimates: {
        values: {
          "nope.value": { value: 1, changedOn: "2026-11-02", officialRev: 1, officialValue: 1 },
          "education.statistics.university.national.tuition": { value: 1, changedOn: "2026-11-02", officialRev: 1, officialValue: 1 },
          [CARE_MONTHS]: { value: "60", changedOn: "2026-11-02", officialRev: 1, officialValue: 55 },
        },
        noFill: ["nope", "goal.education"],
      },
    };
    const a = call(raw);
    expect(a.counts).toMatchObject({ estimatesChanged: 0, noFill: 1 });
    expect(a.estimates.items).toEqual([]);
    expect(a.noFill?.filter((t) => t.on === true).map((t) => t.id)).toEqual(["goal.education"]);
  });
});
