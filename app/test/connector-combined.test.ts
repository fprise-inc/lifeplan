// AI接続口の合算BS（get_combined_bs。0264）: 接続口に同梱する読み方（src/connector/combined.ts）が、画面の資産と負債のタブの見るもの
// 「合算BS（会社と合わせる）」（extensions/run.ts の extensionViews）と同じ数字を返すこと。家計の側は現状のプランの今の年だけ。
// 接続口のテスト（crates/lifeplan/tests/mcp_connector.rs の combined_bs_for_a_shared_household）は、ここで作る見本（会社の数字と答え）と、
// 本物の接続口が quickjs-ng で動かした答えを比較する。見本を作り直すときは LIFEPLAN_UPDATE_FIXTURES=1 で流す
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { combined, combinedAnswer, type CombinedAnswer, type CombinedSheet } from "../src/connector/combined.ts";
import { forEngine } from "../src/engine/moneyRows.ts";
import type { EngineRequest } from "../src/engine/types.ts";
import { bsPlan } from "../src/workspace/balanceTab.ts";
import { demoHousehold } from "../src/workspace/catalog.ts";
import { COMBINED_BS_EXTENSION, OFFICIAL_EXTENSIONS } from "../src/workspace/extensions/official.ts";
import { demoExtValues, extensionViews } from "../src/workspace/extensions/run.ts";
import { modelHousehold, preview } from "./helpers.ts";

const REPO = join(import.meta.dirname, "..", "..");
const FIXTURE = join(REPO, "crates", "lifeplan", "tests", "fixtures", "combined-bs", "expected.json");
const ID = "sampleOwnerCompany";
const M = 10000;
/** 見本の世帯の会社の数字（アプリの見本のセットの extValues。架空） */
const SAMPLE_COMPANY = demoHousehold(ID)!.extValues![COMBINED_BS_EXTENSION] as { amounts: Record<string, number>; [k: string]: unknown };

/** 接続口と同じ要求（見本の世帯の input。trace は none。計算の前の処理をする前） */
const requestOf = (id: string, baseMonth?: string): EngineRequest => {
  const r = structuredClone(modelHousehold(id));
  return { trace: "none", input: { ...r.input, ...(baseMonth !== undefined ? { baseMonth } : {}) } } as EngineRequest;
};

/** 接続口と同じ道: 計算の前の処理をしてから計算し、処理の前の要求と表で合算する */
const ask = (req: EngineRequest, company: unknown): ReturnType<typeof combinedAnswer> => JSON.parse(combined(JSON.stringify(preview(forEngine(req))), JSON.stringify(req), JSON.stringify(company))) as ReturnType<typeof combinedAnswer>;

/** 接続口のテストと同じ見本の問い（見本の世帯の会社の数字を変えた物） */
const withAmounts = (change: Record<string, number>, extra: Record<string, unknown> = {}) => ({ ...structuredClone(SAMPLE_COMPANY), ...extra, amounts: { ...SAMPLE_COMPANY.amounts, ...change } });
const CASES: { name: string; company: unknown }[] = [
  { name: "法人経営者の見本（貸付金の組が合わない・連帯保証・成熟期）", company: SAMPLE_COMPANY },
  { name: "直した額で並べる", company: { ...structuredClone(SAMPLE_COMPANY), useRestated: true } },
  { name: "組の額がすべて合う", company: withAmounts({ loanFromOwner: 5_000_000, otherLiabilities: 53_000_000 }) },
  { name: "剰余金がマイナス（純資産の内訳を箱に積まない）", company: withAmounts({ retained: -20_000_000, cash: 5_000_000, receivables: 0, investments: 0, otherCurrent: 0, land: 0 }) },
];

/** 画面の見るものの1枚（列）の合計 */
const totals = (s: CombinedSheet) => [s.totalAssets, s.totalLiabilities, s.netWorth];

describe("AI接続口の合算BS（0264）", () => {
  const req = requestOf(ID);
  const table = preview(forEngine(req)).table;
  const home = bsPlan({ key: "A", letter: "A", name: "", title: "現状", base: true, req, table }).years[0]!;
  const values = demoExtValues(OFFICIAL_EXTENSIONS, { [COMBINED_BS_EXTENSION]: SAMPLE_COMPANY });

  it("3つの段の合計・科目・お知らせは、画面の資産と負債のタブの見るもの（extensionViews）と同じ", () => {
    const got = ask(req, SAMPLE_COMPANY) as CombinedAnswer;
    expect(got.status).toBe("ok");
    const view = extensionViews(OFFICIAL_EXTENSIONS, values, home)[0]!;
    const steps = view.steps!;
    const cols = (k: string) => steps.find((s) => s.key === k)!.columns.map((c) => c.at);
    const [side, netted, comb] = [cols("side"), cols("netted"), cols("combined")];
    expect([totals(got.steps.side.owner), totals(got.steps.side.company)]).toEqual(side.map((a) => [a.totalAssets, a.totalLiabilities, a.netWorth]));
    expect([totals(got.steps.netted.owner), totals(got.steps.netted.company)]).toEqual(netted.map((a) => [a.totalAssets, a.totalLiabilities, a.netWorth]));
    const c = comb[2]!;
    expect(totals(got.steps.combined)).toEqual([c.totalAssets, c.totalLiabilities, c.netWorth]);
    // 科目ごとの額も同じ（資産と負債に分けて並べた物を合わせると、画面の1枚の科目の並び）
    expect([...got.steps.combined.assets, ...got.steps.combined.liabilities].map((l) => [l.key, l.label, l.amount])).toEqual(c.lines.map((l) => [l.key, l.label, l.amount]));
    expect(got.notices).toEqual(view.notices);
    // 家計の側は、資産と負債のタブの今の年（現状のプラン）
    expect(got.householdAt.year).toBe(home.year);
    expect(got.steps.side.owner.totalAssets).toBe(home.totalAssets);
    // 分け方の名前は見るものと同じ（会社の科目の箱）
    expect(got.groups.liquid).toBe(view.groups?.liquid?.name);
    expect(got.groups.debt).toBe("借入金など");
  });

  it("見本の数字: 組・純資産の内訳・何か月分・段階・直した額（使っていない）", () => {
    const got = ask(req, SAMPLE_COMPANY) as CombinedAnswer;
    expect(got.asOf).toBe("2026-09");
    expect(got.asOfLabel).toBe("2026年9月末");
    expect(got.pairs.map((p) => [p.key, p.owner.amount, p.company.amount, p.matched])).toEqual([
      ["shares", 1000 * M, 1000 * M, true],
      ["loanToCompany", 500 * M, 600 * M, false],
      ["loanFromCompany", 0, 0, true],
      ["unpaid", 0, 0, true],
    ]);
    expect(got.pairs[1]!.difference).toBe(-100 * M);
    expect(got.netWorth.company).toBe(9300 * M);
    expect(got.netWorth.others).toBe(0);
    expect(got.netWorth.company + got.netWorth.others + got.netWorth.owner).toBe(got.netWorth.total);
    expect(got.netWorth.total).toBe(got.steps.combined.netWorth);
    expect(got.netWorth.parts?.map((p) => p.key)).toEqual(["netCompany", "netOwner"]);
    const co = got.indicators.find((x) => x.key === "company")!;
    expect([co.cash, co.monthly, co.months]).toEqual([6700 * M, 655 * M, 10.2]);
    expect(got.stage?.label).toBe("成熟期");
    expect(got.restated.used).toBe(false);
    expect(got.restated.rows.map((r) => [r.key, r.book, r.adjusted])).toEqual([
      ["inventory", 1500 * M, 1100 * M],
      ["buildings", 4300 * M, 2900 * M],
      ["land", 4100 * M, 5700 * M],
    ]);
    // 数字は円の整数（何か月分だけ小数第1位）
    const notInt: string[] = [];
    JSON.stringify(got, (k, v: unknown) => {
      if (typeof v === "number" && k !== "months" && !Number.isInteger(v)) notInt.push(`${k}: ${v}`);
      return v;
    });
    expect(notInt).toEqual([]);
    // 世帯の物の ID は入らない（科目の鍵は決まった言葉）
    expect(JSON.stringify(got)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
  });

  it("直した額で並べる: 会社の列が直した額になり、used が true", () => {
    const got = ask(req, { ...SAMPLE_COMPANY, useRestated: true }) as CombinedAnswer;
    expect(got.restated.used).toBe(true);
    expect(got.steps.side.company.name).toBe("会社（直した額）");
    expect(got.steps.side.company.assets.find((l) => l.key === "co-land")?.amount).toBe(5700 * M);
  });

  it("剰余金がマイナス: 内訳は数で返し、箱に積む内訳（parts）は null", () => {
    const got = ask(req, CASES[3]!.company) as CombinedAnswer;
    expect(got.netWorth.company).toBeLessThan(0);
    expect(got.netWorth.parts).toBeNull();
    expect(got.notices.some((n) => n.includes("負債と純資産"))).toBe(true);
  });

  it("出さない世帯: 役員のいない世帯・会社の数字が空（0だけ・基準日だけ）・宣言に合わない値だけ", () => {
    expect(ask(requestOf("salariedCoupleTwoKids"), SAMPLE_COMPANY).status).toBe("noExecutive");
    for (const c of [{}, null, { amounts: { cash: 0 } }, { asOf: "2026-09" }, { amounts: { cash: "6700" } }, { amounts: { cash: -1 } }]) {
      expect(ask(req, c).status, JSON.stringify(c)).toBe("noCompany");
    }
  });

  it("計算基準月（1〜3月・誕生月の前後）で、会社の数字と会社の何か月分は変わらない。家計の側は画面と同じ", () => {
    const base = ask(req, SAMPLE_COMPANY) as CombinedAnswer;
    for (const baseMonth of ["2027-01", "2027-03", "2027-06", "2027-07"]) {
      const moved = requestOf(ID, baseMonth);
      const got = ask(moved, SAMPLE_COMPANY) as CombinedAnswer;
      expect(got.steps.side.company, baseMonth).toEqual(base.steps.side.company);
      expect(got.indicators.find((x) => x.key === "company"), baseMonth).toEqual(base.indicators.find((x) => x.key === "company"));
      const t = preview(forEngine(moved)).table;
      const now = bsPlan({ key: "A", letter: "A", name: "", title: "現状", base: true, req: moved, table: t }).years[0]!;
      const view = extensionViews(OFFICIAL_EXTENSIONS, values, now)[0]!;
      expect(got.householdAt.year, baseMonth).toBe(2027);
      expect(got.indicators.find((x) => x.key === "owner")?.months, baseMonth).toBe(Number.parseFloat(view.sections!.find((s) => s.key === "months")!.table!.rows.find((r) => r.cells[0] === "個人（家計）")!.cells[3]!));
    }
  });

  it("接続口のテストの見本（会社の数字と答え）", () => {
    const cases = CASES.map((c) => ({ name: c.name, sample: ID, company: c.company, expected: ask(req, c.company) }));
    const text = `${JSON.stringify(cases, null, 1)}\n`;
    if (process.env.LIFEPLAN_UPDATE_FIXTURES !== undefined) {
      mkdirSync(dirname(FIXTURE), { recursive: true });
      writeFileSync(FIXTURE, text);
    }
    expect(readFileSync(FIXTURE, "utf8"), "LIFEPLAN_UPDATE_FIXTURES=1 で見本を作り直してください").toBe(text);
  });
});
