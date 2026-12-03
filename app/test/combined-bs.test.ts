// 会社と合わせたバランスシート（合算BS。同梱の公式の拡張 ext.official.combinedBs。0107・0114）: 事務所の設定で使うと決めたときだけ、
// 役員として働く人のいる世帯に出す。見せ方だけで計算の結果は変えない。時点を並べる・プランを比較でも、連帯保証の点線の箱は今の年の図の下にだけ出す。
// 見るものは差し込み口 view.balance の束の関数が作り、入力欄は宣言（fields/company.json）から画面が作る（前の combinedView.ts と同じ見え方）
import { describe, expect, it } from "vitest";
import { h } from "preact";
import { renderToString } from "preact-render-to-string";
import { BalanceTab } from "../src/presentation/BalanceTab.tsx";
import { balanceTabModel, bsPlan, defaultGuideBasis, DEFAULT_BS_GUIDE, DEFAULT_BS_POINTS } from "../src/workspace/balanceTab.ts";
import { manTextToYen, yenToManText } from "../src/workspace/extensions/fields.ts";
import { OFFICIAL_EXTENSIONS } from "../src/workspace/extensions/official.ts";
import { extensionFieldEdit, extensionViews } from "../src/workspace/extensions/run.ts";
import { monthsGuideShort, monthsGuideText, readCombinedInput, type CombinedBsInput } from "../../sdk/examples/extensions/combined-bs/parts/combinedBs.ts";
import type { BsYearModel } from "../src/presentation/model.ts";
import { DEFAULT_OFFICE_SETTINGS, isDefaultSettings, readOfficeSettings } from "../src/workspace/office/settings.ts";
import { executiveMembers } from "../src/workspace/input/officer.ts";
import type { EngineRequest } from "../src/engine/types.ts";
import { modelHousehold, preview } from "./helpers.ts";

const noop = () => undefined;
const KEY = "ext.official.combinedBs";
const asExt = (c: CombinedBsInput | null) => (c === null ? undefined : { [KEY]: c as unknown as Record<string, unknown> });
/** 合算BS の見るもの（束の関数と画面の入力欄。前の combinedBsView と同じ入出力で呼ぶ） */
const combinedBsView = (c: CombinedBsInput | null, home: BsYearModel) => extensionViews(OFFICIAL_EXTENSIONS, asExt(c), home)[0]!;
/** 欄を1つ変えた入力（前の withCombinedField と同じ入出力で呼ぶ） */
function withCombinedField(c: CombinedBsInput | null, id: string, text: string): CombinedBsInput | null | undefined {
  const r = extensionFieldEdit(OFFICIAL_EXTENSIONS, asExt(c), KEY, id, text);
  return r === undefined ? undefined : readCombinedInput(r.value);
}
const M = 10000;
const box = (v: number) => ({ value: v, state: "confirmed", origin: { kind: "manual" } }) as never;

/** 役員のモデル世帯に、自社株（出資額）1,000万・会社への貸付金800万・保証5,000万を足す */
function executiveReq(): EngineRequest {
  const req = modelHousehold("executiveOwner");
  const hh = req.input.household;
  const officer = executiveMembers(hh)[0]!;
  hh.accounts = [
    ...(hh.accounts ?? []),
    { id: "00000000-0000-4000-8000-000000010701", kind: "otherAsset", subtype: "ownCompanyShares", owner: officer.id, marketValue: box(1000 * M), asOf: req.input.baseMonth, contributions: [] },
    { id: "00000000-0000-4000-8000-000000010702", kind: "otherAsset", subtype: "loanToCompany", owner: officer.id, marketValue: box(800 * M), asOf: req.input.baseMonth, contributions: [] },
  ] as never;
  hh.members = hh.members.map((m) => (m.id === officer.id ? { ...m, companyGuarantee: box(5000 * M) } : m));
  return req;
}

const company: CombinedBsInput = {
  version: 1,
  asOf: "2026-09",
  amounts: { cash: 2000 * M, receivables: 1500 * M, inventory: 800 * M, otherCurrent: 200 * M, land: 1500 * M, buildings: 1200 * M, investments: 500 * M, otherFixed: 300 * M, shortDebt: 1000 * M, longDebt: 4000 * M, loanFromOwner: 800 * M, otherLiabilities: 700 * M, capital: 1000 * M, retained: 500 * M, monthlyFixed: 420 * M, monthlyLoanPay: 80 * M },
  stage: "stable",
  ownerMonthly: 60 * M,
  restated: {},
  useRestated: false,
};

describe("事務所の設定: 法人経営者向けの機能（0107）", () => {
  it("既定は使わない。欄の無い古い事務所データも使わない。使うと決めたら既定と違う設定として保存する", () => {
    expect(DEFAULT_OFFICE_SETTINGS.features.combinedBs).toBe(false);
    expect(readOfficeSettings({}).features.combinedBs).toBe(false);
    expect(readOfficeSettings({ features: { combinedBs: "yes" } }).features.combinedBs).toBe(false);
    const on = readOfficeSettings({ features: { combinedBs: true } });
    expect(on.features.combinedBs).toBe(true);
    expect(isDefaultSettings(on)).toBe(false);
    expect(isDefaultSettings(DEFAULT_OFFICE_SETTINGS)).toBe(true);
  });
});

describe("資産と負債のタブの見るもの（合算BS）", () => {
  const req = executiveReq();
  const r = preview(req);
  const plan = bsPlan({ key: "A", letter: "A", name: "現状", title: "", base: true, req, table: r.table });
  const home = plan.years[0]!;
  const model = (views: ReturnType<typeof combinedBsView>[]) => balanceTabModel({ plans: [plan], selected: "A", base: "A", guide: DEFAULT_BS_GUIDE, guideBasis: defaultGuideBasis(req), pointDefaults: DEFAULT_BS_POINTS, columns: null, prevChoices: [], prev: { status: "idle", model: null }, provisional: false, who: "ご本人", customViews: views });

  it("使わない（customViews が空）なら、見るものの切り替えも合算BS も出さない", () => {
    const html = renderToString(h(BalanceTab, { model: model([]), band: null, onPrev: noop, onGuide: noop, onColumns: noop, onPointDefaults: noop }));
    expect(html).not.toContain("見るもの");
    expect(html).not.toContain("合算BS");
  });

  it("会社の数字が無ければ、入力欄を開いて案内の文を出す", () => {
    const v = combinedBsView(null, home);
    expect(v.empty).toContain("試算表");
    expect(v.form?.open).toBe(true);
    expect(v.steps).toBeUndefined();
    const html = renderToString(h(BalanceTab, { model: model([v]), band: null, onPrev: noop, onGuide: noop, onColumns: noop, onPointDefaults: noop, initial: { open: "combined" } }));
    expect(html).toContain("会社の数字を入れる");
    expect(html).toContain('data-bs-custom-field="amount:cash"');
    expect(html).toContain("data-bs-custom-empty");
  });

  it("会社の数字を入れると、3つの段・相殺の組・純資産の内訳・何か月分・段階の1文。図は合算の1枚の純資産を2つに分ける", () => {
    const v = combinedBsView(company, home);
    expect(v.steps?.map((s) => s.label)).toEqual(["① 2枚を並べる", "② 貸し借りを相殺する", "③ 足して1枚にする"]);
    expect(v.sections?.map((s) => s.key)).toEqual(["pairs", "net", "months", "stage"]);
    const combined = v.steps?.[2]?.columns[2]?.at;
    expect(combined?.netParts?.map((p) => p.label)).toEqual(["会社の財産（剰余金）", "個人の財産"]);
    expect(combined!.netParts!.reduce((s, p) => s + p.amount, 0)).toBe(combined!.netWorth);
    expect(v.notices?.some((n) => n.includes("二重には数えません"))).toBe(true);
    const html = renderToString(h(BalanceTab, { model: model([v]), band: null, onPrev: noop, onGuide: noop, onColumns: noop, onPointDefaults: noop, initial: { open: "combined" } }));
    expect(html).toContain("家計のバランスシート");
    expect(html).toContain("合算（経営者個人＋会社）");
    expect(html).toContain("相殺した4つの組");
    expect(html).toContain("安定成長期");
    expect(html).toContain('data-bs-part="netCompany"');
    expect(html).toContain("お知らせ");
  });

  it("計算の結果は変わらない: 会社の入力は計算の要求に入らず、家計のバランスシートも同じ", () => {
    const before = plan.years.map((y) => [y.year, y.totalAssets, y.totalLiabilities, y.netWorth]);
    combinedBsView(company, home);
    expect(JSON.stringify(req)).not.toContain("companyBs");
    const again = bsPlan({ key: "A", letter: "A", name: "現状", title: "", base: true, req, table: preview(req).table });
    expect(again.years.map((y) => [y.year, y.totalAssets, y.totalLiabilities, y.netWorth])).toEqual(before);
  });

  it("連帯保証の点線の箱: 時点を並べる・プランを比較でも、今の年の図の下にだけ", () => {
    const three = renderToString(h(BalanceTab, { model: model([]), band: null, onPrev: noop, onGuide: noop, onColumns: noop, onPointDefaults: noop, initial: { view: "three" } }));
    expect(three.split("data-bs-guarantee").length - 1).toBe(1);
    const later = renderToString(h(BalanceTab, { model: model([]), band: null, onPrev: noop, onGuide: noop, onColumns: noop, onPointDefaults: noop, initial: { view: "one", year: home.year + 5 } }));
    expect(later).not.toContain("data-bs-guarantee");
  });

  it("時点を並べる: 図の下は「純資産 ○万円」の行（図の幅の中央）と、その下に連帯保証の点線の枠だけ。ひと言の文と「この年を1年ずつ見る →」は出さない", () => {
    const three = renderToString(h(BalanceTab, { model: model([]), band: null, onPrev: noop, onGuide: noop, onColumns: noop, onPointDefaults: noop, initial: { view: "three" } }));
    const first = three.slice(three.indexOf('class="bs-tcard"'), three.indexOf('class="bs-tcard"', three.indexOf('class="bs-tcard"') + 1));
    expect(first.indexOf('class="tn"')).toBeGreaterThan(first.indexOf("data-bs-figure"));
    expect(first.indexOf("data-bs-guarantee")).toBeGreaterThan(first.indexOf('class="tn"'));
    expect(three).not.toContain("1年ずつ見る →");
    expect(three).not.toContain("data-bs-go");
    expect(three).not.toContain('class="ts"');
    expect(three).not.toMatch(/純資産は今より|前の時点より金融資産|資産のうち換金しにくい資産は/);
    // プランを比較も同じ順（純資産の行の下に点線の枠）
    const two = balanceTabModel({ plans: [plan, { ...plan, key: "B", letter: "B", name: "プランB", base: false }], selected: "A", base: "A", guide: DEFAULT_BS_GUIDE, guideBasis: defaultGuideBasis(req), pointDefaults: DEFAULT_BS_POINTS, columns: null, prevChoices: [], prev: { status: "idle", model: null }, provisional: false, who: "ご本人", customViews: [] });
    const plans = renderToString(h(BalanceTab, { model: two, band: null, onPrev: noop, onGuide: noop, onColumns: noop, onPointDefaults: noop, initial: { view: "plans" } }));
    const pane = plans.slice(plans.indexOf("data-bs-pane="));
    expect(pane).toContain("data-bs-guarantee");
    expect(pane.indexOf("data-bs-guarantee")).toBeGreaterThan(pane.indexOf('class="pn"'));
  });

  it("合算BS の表: どの列にも見出しがある（相殺した4つの組の4列目は「照合の結果」）", () => {
    const v = combinedBsView(company, home);
    const heads = (v.sections ?? []).flatMap((x) => (x.table !== undefined ? [x.table.head] : []));
    expect(heads.length).toBeGreaterThanOrEqual(3);
    for (const hd of heads) for (const c of hd) expect(c.trim(), JSON.stringify(hd)).not.toBe("");
    expect(heads[0]).toEqual(["組", "経営者の側", "会社の側", "照合の結果"]);
    const html = renderToString(h(BalanceTab, { model: model([v]), band: null, onPrev: noop, onGuide: noop, onColumns: noop, onPointDefaults: noop, initial: { open: "combined" } }));
    expect(html).toContain("照合の結果");
    expect(html).toContain("目安との比較");
  });

  describe("合算BS の見せ方（2026-12-03。文と数字は変えず、並びと印だけ）", () => {
    it("目安との比較の短い評価は、長い文と同じ境目（12・6・3か月分）。6か月分に届けば落ち着いた印、届かなければ注意の印", () => {
      expect(monthsGuideShort(null)).toBeNull();
      expect(monthsGuideShort(12)).toEqual({ text: "12か月分以上", mark: "ok" });
      expect(monthsGuideShort(11.99)).toEqual({ text: "6か月分以上", mark: "ok" });
      expect(monthsGuideShort(6)).toEqual({ text: "6か月分以上", mark: "ok" });
      expect(monthsGuideShort(5.9)).toEqual({ text: "6か月分未満", mark: "warn" });
      expect(monthsGuideShort(3)).toEqual({ text: "6か月分未満", mark: "warn" });
      expect(monthsGuideShort(2.9)).toEqual({ text: "3か月分未満", mark: "warn" });
      for (const m of [0, 2.9, 3, 5.9, 6, 11.9, 12, 40]) expect(monthsGuideText(m).startsWith("目安の6か月分より少なめ")).toBe(monthsGuideShort(m)?.mark === "warn");
    });

    it("金額の列は右寄せ。科目の名前は金額の上に小さく、照合の結果は状態の印（文字も残す）", () => {
      const v = combinedBsView({ ...company, amounts: { ...company.amounts, loanFromOwner: 900 * M } }, home);
      const pairs = v.sections?.find((x) => x.key === "pairs")?.table;
      expect(pairs?.align).toEqual(["left", "right", "right", "left"]);
      const loan = pairs?.rows[1];
      expect(loan?.cells.slice(1)).toEqual(["800万円", "900万円", "差 100万円"]);
      expect(loan?.subs?.slice(1, 3)).toEqual(["会社への貸付金", "経営者からの借入金"]);
      expect(pairs?.rows.map((r) => r.marks?.[3])).toEqual(["ok", "warn", "none", "none"]);
      expect(v.sections?.find((x) => x.key === "net")?.table?.align).toEqual(["left", "right"]);
      const html = renderToString(h(BalanceTab, { model: model([v]), band: null, onPrev: noop, onGuide: noop, onColumns: noop, onPointDefaults: noop, initial: { open: "combined" } }));
      expect(html).toContain('<span class="p-st ok">合っています</span>');
      expect(html).toContain('<span class="p-st warn">差 100万円</span>');
      expect(html).toContain('<span class="p-st wait">なし</span>');
      expect(html).toContain('<small class="bs-csub">会社への貸付金</small>800万円');
      expect(html).toMatch(/<td class="r">[\d,]+万円<\/td>/);
    });

    it("目安との比較は表では短い評価にし、長い文は表の下に（同じ文の対象はまとめる）", () => {
      const v = combinedBsView(company, home);
      const months = v.sections?.find((x) => x.key === "months");
      const cells = months?.table?.rows.map((r) => r.cells[4]);
      for (const c of cells ?? []) expect(c === "—" || /^\d+か月分(以上|未満)$/.test(c ?? "")).toBe(true);
      expect(months?.table?.align?.slice(1, 4)).toEqual(["right", "right", "right"]);
      const lines = months?.lines ?? [];
      expect(lines.length).toBeGreaterThan(0);
      expect(lines.join("\n")).toContain("目安の6か月分");
      expect(lines.every((l) => /^(総合（合算）|個人（家計）|会社)(・(個人（家計）|会社))*: /.test(l))).toBe(true);
    });

    it("直した額の欄の左に帳簿の額（会社が保証している債務は帳簿の額が無いので出さず、欄の位置だけそろえる）", () => {
      const v = combinedBsView(company, home);
      const g = v.form?.groups.find((x) => x.title.startsWith("実力に直す"));
      const by = (id: string) => g?.fields.find((f) => f.id === id);
      expect(by("restated:inventory")?.beside).toBe("帳簿の額 800万円");
      expect(by("restated:land")?.beside).toBe("帳簿の額 1,500万円");
      expect(by("restated:guaranteed")?.beside).toBeUndefined();
      expect(v.form?.groups.find((x) => x.title === "会社の資産")?.fields.some((f) => f.beside !== undefined)).toBe(false);
      const html = renderToString(h(BalanceTab, { model: model([v]), band: null, onPrev: noop, onGuide: noop, onColumns: noop, onPointDefaults: noop, initial: { open: "combined" } }));
      expect(html).toContain('<span class="bs-cbeside">帳簿の額 800万円</span>');
      expect(html).toContain('<fieldset class="bs-cgroup beside">');
      expect(html).toContain('<span class="bs-cbeside" aria-hidden="true"></span>');
    });
  });
});

describe("入力欄（万円の文字）", () => {
  it("万円の文字を円に。マイナスは剰余金だけ。読めない値は変えない", () => {
    expect(manTextToYen("2,000")).toBe(20_000_000);
    expect(manTextToYen("１２．５万")).toBe(125_000);
    expect(manTextToYen("")).toBeNull();
    expect(manTextToYen("▲300")).toBeUndefined();
    expect(manTextToYen("▲300", true)).toBe(-3_000_000);
    expect(manTextToYen("abc")).toBeUndefined();
    expect(yenToManText(12_345_000)).toBe("1234.5");
  });
  it("欄を変えると入力が変わり、全部空になれば欄を持たない", () => {
    const a = withCombinedField(null, "amount:cash", "2000");
    expect(a?.amounts.cash).toBe(20_000_000);
    expect(withCombinedField(a ?? null, "amount:cash", "x")).toBeUndefined();
    expect(withCombinedField(a ?? null, "amount:retained", "-50")?.amounts.retained).toBe(-500_000);
    expect(withCombinedField(a ?? null, "asOf", "2026/9")?.asOf).toBe("2026-09");
    expect(withCombinedField(a ?? null, "stage", "crisis")?.stage).toBe("crisis");
    expect(withCombinedField(a ?? null, "restated:land", "900")?.restated.land).toBe(9_000_000);
    expect(withCombinedField(a ?? null, "useRestated", "1")?.useRestated).toBe(true);
    expect(withCombinedField(a ?? null, "amount:cash", "")).toBeNull();
    expect(withCombinedField(null, "nope", "1")).toBeUndefined();
  });
});
