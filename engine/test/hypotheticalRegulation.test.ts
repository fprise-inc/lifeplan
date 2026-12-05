// 0291: 仮の制度の値（計算の呼び出しの選択肢 hypotheticalRegulation）。「この制度の値がこうなったら」の試算のために、制度データの値を、
// 効き始める日から先だけ仮の値に置き換える。計算の要求（世帯の入力）の欄ではないので、世帯ファイル・画面のセッションには入らない
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { REPO_DIR } from "../scripts/lib.ts";
import { createSession, runBatchJson, runEngine, runJson, type EngineResult } from "../src/engine/run.ts";
import { HYPOTHETICAL_SOURCE, RegulationStore, type Json, type PackJson } from "../src/regulation/reader.ts";
import { parseDate } from "../src/time/civil.ts";
import { modelHousehold, realPacks } from "./helpers.ts";

const packs = () => realPacks() as unknown as PackJson[];
const d = (s: string) => parseDate(s);
const store = (hypothetical: Record<string, unknown>) => new RegulationStore(packs(), {}, {}, [], hypothetical);
const official = () => new RegulationStore(packs());
const noticesOf = (r: EngineResult) => (r.header as unknown as { notices: { code: string; ids: string[] }[] }).notices;
const rowTotal = (r: EngineResult, row: string, year: number) =>
  (r.table as unknown as { row: string; year: number; amount: number }[]).filter((c) => c.row === row && c.year === year).reduce((s, c) => s + c.amount, 0);
/** 理由つきの誤り（ids は欄の名前・値ID・理由） */
const refuses = (hypothetical: Record<string, unknown>, id: string, why: string) => {
  let ids: readonly string[] | null = null;
  try {
    store(hypothetical);
  } catch (e) {
    ids = (e as { ids?: readonly string[] }).ids ?? [];
    expect((e as Error).message).toContain("E_ARGUMENT");
  }
  expect(ids).toEqual(["hypotheticalRegulation", id, why]);
};

const PENSION_RATE = "socialInsurance.pension.rate";
const BASIC = "incomeTax.basicDeduction";

describe("仮の制度の値の読み取り（RegulationStore）", () => {
  it("定数: 効き始める日から先だけ仮の値（出どころは仮の制度の値）。前の日は公式の行のまま", () => {
    const s = store({ [PENSION_RATE]: { from: "2030-04-01", value: "0.2" } });
    const before = s.select(PENSION_RATE, d("2030-03-01"));
    expect(before.entry.value).toBe("0.183");
    expect(before).toEqual(official().select(PENSION_RATE, d("2030-03-01")));
    for (const day of ["2030-04-01", "2030-05-01", "2090-01-01"]) {
      const after = s.select(PENSION_RATE, d(day));
      expect(after.entry.value).toBe("0.2");
      expect(after.ref).toBe(`${PENSION_RATE}@0`);
      expect(after.entry.appliesFrom).toBe("2030-04-01");
      expect(after.entry.status).toBe("proposed");
      expect(after.entry.sources).toEqual([HYPOTHETICAL_SOURCE]);
      expect(after.extendedYear).toBeUndefined();
    }
    expect(s.hypotheticalNotices()).toEqual([{ code: "N_REGULATION_HYPOTHETICAL", ids: [PENSION_RATE, "2030-04-01"] }]);
    expect(official().hypotheticalNotices()).toEqual([]);
    // 行が変わりうる日に、効き始める日が入る（区間ごとの計算の切れ目）
    expect(s.boundaryHints(PENSION_RATE).keys).toContain(20300401);
    expect(official().boundaryHints(PENSION_RATE).keys).not.toContain(20300401);
  });

  it("段階表: 公式の行のどれかと同じ形（段の数・upTo・段ごとの欄）なら置き換えられる", () => {
    const rows = official().select(BASIC, d("2028-01-01")).entry.value as { upTo: number | null; amount: number }[];
    const mine = rows.map((x, i) => (i === 0 ? { ...x, amount: 1200000 } : x));
    const s = store({ [BASIC]: { from: "2029-01-01", value: mine } });
    expect(s.select(BASIC, d("2028-01-01")).entry.value).toEqual(rows);
    expect((s.select(BASIC, d("2029-01-01")).entry.value as { amount: number }[])[0]?.amount).toBe(1200000);
    // 前の時期の行の形（2026〜2027年分の特例の段）を、後の年に続ける仮の値も置ける
    const special = official().select(BASIC, d("2027-01-01")).entry.value as Json;
    expect(special).not.toEqual(rows);
    expect(store({ [BASIC]: { from: "2028-01-01", value: special } }).select(BASIC, d("2030-01-01")).entry.value).toEqual(special);
    // 渡した物は凍結しない（写して持つ）
    expect(Object.isFrozen(mine)).toBe(false);
  });

  it("置き換えられない値: マスタデータ・知らない値ID・エンジンが引く目安・条件ごとの行・全国以外の管轄・前提で延ばす値・定数と段階表でない値", () => {
    refuses({ "care.statistics.months": { from: "2030-01-01", value: 72 } }, "care.statistics.months", "notRegulation");
    refuses({ "incomeTax.noSuchValue": { from: "2030-01-01", value: 1 } }, "incomeTax.noSuchValue", "unknown");
    refuses({ "preset.realEstate.landShare": { from: "2030-01-01", value: "0.5" } }, "preset.realEstate.landShare", "unknown");
    refuses({ "pension.deferral.maxMonths": { from: "2030-01-01", value: 120 } }, "pension.deferral.maxMonths", "conditions");
    refuses({ "socialInsurance.health.kyokaikenpo.rate": { from: "2030-03-01", value: "0.11" } }, "socialInsurance.health.kyokaikenpo.rate", "jurisdiction");
    refuses({ "socialInsurance.nationalPension.premium": { from: "2030-04-01", value: 20000 } }, "socialInsurance.nationalPension.premium", "linkage");
    refuses({ "socialInsurance.pension.standardMonthlyRemuneration": { from: "2030-09-01", value: [] } }, "socialInsurance.pension.standardMonthlyRemuneration", "kind");
    refuses({ "incomeTax.taxAmount.rounding": { from: "2030-01-01", value: { mode: "DOWN", unit: 1 } } }, "incomeTax.taxAmount.rounding", "kind");
  });

  it("効き始める日は、値を引く日の決まりにそろえる（所得の年は1月1日・年度は始まりの月の1日・月は月の1日）", () => {
    const table = official().select(BASIC, d("2028-01-01")).entry.value;
    refuses({ [BASIC]: { from: "2029-04-01", value: table } }, BASIC, "from");
    refuses({ [BASIC]: { from: "2029-01-02", value: table } }, BASIC, "from");
    const resident = official().select("residentTax.basicDeduction", d("2028-06-01")).entry.value;
    refuses({ "residentTax.basicDeduction": { from: "2029-01-01", value: resident } }, "residentTax.basicDeduction", "from");
    expect(() => store({ "residentTax.basicDeduction": { from: "2029-06-01", value: resident } })).not.toThrow();
    refuses({ [PENSION_RATE]: { from: "2030-04-15", value: "0.2" } }, PENSION_RATE, "from");
    refuses({ [PENSION_RATE]: { from: "2030-13-01", value: "0.2" } }, PENSION_RATE, "from");
    refuses({ [PENSION_RATE]: { from: "2030-04", value: "0.2" } }, PENSION_RATE, "from");
    refuses({ [PENSION_RATE]: { from: "1800-04-01", value: "0.2" } }, PENSION_RATE, "from");
  });

  it("形の違う値・余分な欄は誤り", () => {
    refuses({ [PENSION_RATE]: { from: "2030-04-01", value: 0.2 } }, PENSION_RATE, "value");
    refuses({ [PENSION_RATE]: { from: "2030-04-01", value: "二割" } }, PENSION_RATE, "value");
    refuses({ [PENSION_RATE]: { from: "2030-04-01", value: "0.12345678901234567890123" } }, PENSION_RATE, "value");
    refuses({ "forestEnvironmentTax.amount": { from: "2030-06-01", value: -1 } }, "forestEnvironmentTax.amount", "value");
    refuses({ "forestEnvironmentTax.amount": { from: "2030-06-01", value: 1000.5 } }, "forestEnvironmentTax.amount", "value");
    refuses({ "forestEnvironmentTax.amount": { from: "2030-06-01", value: "1000" } }, "forestEnvironmentTax.amount", "value");
    expect(store({ "forestEnvironmentTax.amount": { from: "2030-06-01", value: 0 } }).select("forestEnvironmentTax.amount", d("2031-06-01")).entry.value).toBe(0);
    const rows = official().select(BASIC, d("2028-01-01")).entry.value as { upTo: number | null; amount: number }[];
    refuses({ [BASIC]: { from: "2029-01-01", value: rows.slice(1) } }, BASIC, "value");
    refuses({ [BASIC]: { from: "2029-01-01", value: rows.map((x, i) => (i === 0 ? { ...x, upTo: 2000000 } : x)) } }, BASIC, "value");
    refuses({ [BASIC]: { from: "2029-01-01", value: rows.map((x) => ({ ...x, rate: "0.1" })) } }, BASIC, "value");
    refuses({ [BASIC]: { from: "2029-01-01", value: rows.map((x) => ({ ...x, amount: -1 })) } }, BASIC, "value");
    refuses({ [PENSION_RATE]: { from: "2030-04-01" } }, PENSION_RATE, "shape");
    refuses({ [PENSION_RATE]: { from: "2030-04-01", value: "0.2", to: "2031-03-31" } }, PENSION_RATE, "shape");
    refuses({ [PENSION_RATE]: "0.2" }, PENSION_RATE, "shape");
  });

  it("1回の計算で置き換えられる値は50まで", () => {
    const many = Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`x.v${i}`, { from: "2030-01-01", value: 1 }]));
    refuses(many, "", "tooMany");
  });
});

describe("仮の制度の値で計算する", () => {
  // 単身・会社員（年収 420万円・標準報酬月額 30万円・賃金上昇率 1%）。計算基準月 2026-10、表は 2027 年まで
  const req = modelHousehold("single25");
  const run = (hypotheticalRegulation?: Record<string, unknown>) => runEngine(req, packs(), hypotheticalRegulation === undefined ? {} : { hypotheticalRegulation });
  const pensionFlows = (r: EngineResult) => (r.flows as unknown as { row: string; ym: string; amount: number; formula: string }[]).filter((f) => f.row === "cf.taxSi.pension");

  it("厚生年金の料率を 2027年6月から 20% にすると、6月分からの保険料が手計算と合い、5月分までは変わらない", () => {
    const base = run();
    const hyp = run({ [PENSION_RATE]: { from: "2027-06-01", value: "0.2" } });
    // 公式: 標準報酬月額 300,000 × 18.3% ÷ 2 ＝ 27,450円、賞与 303,000 × 18.3% ÷ 2 ＝ 27,724.5 → 27,724円
    expect(pensionFlows(base).filter((f) => f.formula.endsWith(".monthly")).every((f) => f.amount === 27450)).toBe(true);
    // 毎月の保険料は翌月の給与から引く（6月に引くのは5月分）。5月分まで（6月に引く分まで）と、5月までの賞与は変わらない
    const monthly = (r: EngineResult) => pensionFlows(r).filter((f) => f.formula.endsWith(".monthly"));
    const bonus = (r: EngineResult) => pensionFlows(r).filter((f) => f.formula.endsWith(".bonus"));
    expect(monthly(hyp).filter((f) => f.ym <= "2027-06")).toEqual(monthly(base).filter((f) => f.ym <= "2027-06"));
    expect(bonus(hyp).filter((f) => f.ym < "2027-06")).toEqual(bonus(base).filter((f) => f.ym < "2027-06"));
    // 仮: 6月分から 300,000 × 20% ÷ 2 ＝ 30,000円（7〜12月に引く6か月分）、賞与 303,000 × 20% ÷ 2 ＝ 30,300円（6月・12月）
    expect(monthly(hyp).filter((f) => f.ym > "2027-06").map((f) => f.amount)).toEqual([30000, 30000, 30000, 30000, 30000, 30000]);
    expect(bonus(hyp).filter((f) => f.ym >= "2027-06").map((f) => f.amount)).toEqual([30300, 30300]);
    // 2027年の合計: 27,450 × 6 ＋ 30,000 × 6 ＋ 30,300 × 2 ＝ 405,300円（公式は 384,848円）
    expect(rowTotal(base, "cf.taxSi.pension", 2027)).toBe(384848);
    expect(rowTotal(hyp, "cf.taxSi.pension", 2027)).toBe(405300);
    // 所得税にも効く: 社会保険料控除が 20,452円 増え、課税所得は 1,293,360 → 1,272,908（1,000円未満切り捨てで 1,272,000）。
    // 1,272,000 × 5% ＝ 63,600、× 1.021 ＝ 64,935.6 → 64,900円（公式は 66,000円）
    expect(rowTotal(base, "cf.taxSi.incomeTax", 2027)).toBe(66000);
    expect(rowTotal(hyp, "cf.taxSi.incomeTax", 2027)).toBe(64900);
    // 2026年はどの行も変わらない
    const y2026 = (r: EngineResult) => (r.table as unknown as { year: number }[]).filter((c) => c.year === 2026);
    expect(y2026(hyp)).toEqual(y2026(base));
    // 見出しに、仮の値で計算したことが残る
    expect(noticesOf(hyp)).toContainEqual({ code: "N_REGULATION_HYPOTHETICAL", ids: [PENSION_RATE, "2027-06-01"] });
    expect(noticesOf(base).some((n) => n.code === "N_REGULATION_HYPOTHETICAL")).toBe(false);
  });

  it("所得税の基礎控除（2027年分）を 50万円 増やすと、2027年の所得税が手計算と合い、ほかの行と 2026年は変わらない", () => {
    const base = run();
    const rows = official().select(BASIC, d("2027-01-01")).entry.value as { upTo: number | null; amount: number }[];
    expect(rows[0]).toEqual({ upTo: 4890000, amount: 1040000 });
    const hyp = run({ [BASIC]: { from: "2027-01-01", value: rows.map((x, i) => (i === 0 ? { ...x, amount: 1540000 } : x)) } });
    // 給与 4,242,000 → 給与所得 2,952,000。社会保険料控除 618,640、基礎控除 1,040,000 → 課税所得 1,293,000 → 66,000円。
    // 基礎控除 1,540,000 → 課税所得 793,360 → 793,000 × 5% ＝ 39,650、× 1.021 ＝ 40,482.65 → 40,400円
    expect(rowTotal(hyp, "cf.taxSi.incomeTax", 2027)).toBe(40400);
    const others = (r: EngineResult) => (r.table as unknown as { row: string; year: number }[]).filter((c) => c.year === 2026 || !/incomeTax|net|balance|cf\.total|asset|deposit/i.test(c.row));
    expect(rowTotal(hyp, "cf.taxSi.pension", 2027)).toBe(384848);
    expect(rowTotal(hyp, "cf.taxSi.residentTax", 2027)).toBe(rowTotal(base, "cf.taxSi.residentTax", 2027));
    expect(others(hyp).filter((c) => c.year === 2026)).toEqual(others(base).filter((c) => c.year === 2026));
  });

  it("根拠の記録の出典に「仮の制度の値」と出る", () => {
    const full = runEngine({ ...req, trace: "full" }, packs(), { hypotheticalRegulation: { [PENSION_RATE]: { from: "2027-06-01", value: "0.2" } } });
    const nodes = (full.trace as unknown as { nodes: { type: string; id?: string; ref?: string; value?: unknown; appliesFrom?: string; sources?: unknown[] }[] }).nodes.filter((n) => n.type === "param" && n.id === PENSION_RATE);
    expect(nodes.find((n) => n.ref === `${PENSION_RATE}@0`)).toMatchObject({ value: "0.2", appliesFrom: "2027-06-01", sources: [{ type: "hypothetical", locator: "仮の制度の値（法令で決まった値ではありません）" }] });
    // 前の月は公式の行と出典のまま
    expect(nodes.some((n) => n.ref !== `${PENSION_RATE}@0` && n.value === "0.183")).toBe(true);
  });

  it("区間ごとの計算の確認（checkInternal）を通り、確認なしの計算と同じ結果になる", () => {
    const rows = official().select(BASIC, d("2030-01-01")).entry.value as { upTo: number | null; amount: number }[];
    const hypotheticalRegulation = {
      [PENSION_RATE]: { from: "2031-09-01", value: "0.19" },
      [BASIC]: { from: "2030-01-01", value: rows.map((x, i) => (i === 0 ? { ...x, amount: 1100000 } : x)) },
      "socialInsurance.care.secondaryInsuredUntilAge": { from: "2032-04-01", value: 70 },
    };
    for (const name of ["salariedCoupleTwoKids", "pensionCouple", "selfEmployed"]) {
      const r = modelHousehold(name);
      const checked = runEngine(r, packs(), { checkInternal: true, hypotheticalRegulation });
      const plain = runEngine(r, packs(), { hypotheticalRegulation });
      expect(checked.table).toEqual(plain.table);
      // 会社員の世帯は、3つのどれかが効いて公式の値の計算と違う
      if (name === "salariedCoupleTwoKids") expect(plain.table).not.toEqual(runEngine(r, packs()).table);
    }
  });

  it("形の違う選択肢・置き換えられない値は計算しない", () => {
    expect(() => run({ "care.statistics.months": { from: "2030-01-01", value: 72 } })).toThrow("E_ARGUMENT");
    const out = JSON.parse(runJson(JSON.stringify(req), JSON.stringify(packs()), JSON.stringify({ hypotheticalRegulation: [1] }))) as { error?: { code: string; ids: string[] } };
    expect(out.error).toEqual({ code: "E_ARGUMENT", ids: ["hypotheticalRegulation", "", "shape"] });
    const bad = JSON.parse(runBatchJson(JSON.stringify([req]), JSON.stringify(packs()), JSON.stringify({ preview: true, hypotheticalRegulation: { [PENSION_RATE]: { from: "2027-06-15", value: "0.2" } } }))) as { error?: { code: string; ids: string[] } }[];
    expect(bad[0]?.error).toEqual({ code: "E_ARGUMENT", ids: ["hypotheticalRegulation", PENSION_RATE, "from"] });
  });

  it("文字の入口（run・runBatch）でも同じ結果で、仮の値の無い計算と取り違えない", () => {
    const options = { hypotheticalRegulation: { [PENSION_RATE]: { from: "2027-06-01", value: "0.2" } } };
    const one = JSON.parse(runJson(JSON.stringify(req), JSON.stringify(packs()), JSON.stringify(options))) as EngineResult;
    expect(one.table).toEqual(run(options.hypotheticalRegulation).table);
    const batch = JSON.parse(runBatchJson(JSON.stringify([req, req]), JSON.stringify(packs()), JSON.stringify({ preview: true, ...options }))) as EngineResult[];
    expect(batch[0]?.table).toEqual(one.table);
    expect(batch[1]?.table).toEqual(one.table);
    const plain = JSON.parse(runBatchJson(JSON.stringify([req]), JSON.stringify(packs()), '{"preview":true}')) as EngineResult[];
    expect(plain[0]?.table).toEqual(run().table);
    expect(plain[0]?.table).not.toEqual(one.table);
  });

  it("画面のセッションは仮の制度の値を受けない", () => {
    const options = JSON.stringify({ hypotheticalRegulation: { [PENSION_RATE]: { from: "2027-06-01", value: "0.2" } } });
    const refused = createSession(JSON.stringify(packs()), options);
    expect(JSON.parse(refused.runBatch(JSON.stringify([req]))) as unknown).toEqual({ error: { code: "E_ARGUMENT", ids: ["hypotheticalRegulation", "", "session"] } });
    // 計算ごとの選択肢に書いても読まない（公式の値のまま）
    const session = createSession(JSON.stringify(packs()));
    const out = JSON.parse(session.runBatch(JSON.stringify([req]), options)) as EngineResult[];
    expect(out[0]?.table).toEqual(JSON.parse(JSON.stringify(run().table)));
    expect(noticesOf(out[0] as EngineResult).some((n) => n.code === "N_REGULATION_HYPOTHETICAL")).toBe(false);
  });
});

describe("公式の値そのままを仮の値にしても、結果は1円も変わらない（モデル世帯の全部・全部の年）", () => {
  // どれも、2029年から先の公式の行が1つだけの値（公式の値をそのまま渡すと、選ぶ値は前と同じ）
  const SAME: readonly (readonly [string, string])[] = [
    [BASIC, "2029-01-01"],
    ["incomeTax.employmentIncomeDeduction", "2029-01-01"],
    ["residentTax.basicDeduction", "2029-06-01"],
    [PENSION_RATE, "2029-01-01"],
  ];
  const o = official();
  const same = Object.fromEntries(SAME.map(([id, from]) => [id, { from, value: o.select(id, d(from)).entry.value }]));
  const names = readdirSync(join(REPO_DIR, "data", "modelHouseholds"))
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.slice(0, -5));

  it("置き換えた値は、2029年から先の公式の行が1つだけ", () => {
    for (const [id, from] of SAME) {
      const keys = o.boundaryHints(id).keys;
      expect(keys.every((k) => k <= Number(from.replaceAll("-", "")))).toBe(true);
      expect(o.select(id, d("2150-01-01")).entry.value).toEqual(o.select(id, d(from)).entry.value);
    }
  });

  it.each(names)("%s", (name) => {
    const req = modelHousehold(name);
    const base = runEngine(req, packs());
    const hyp = runEngine(req, packs(), { hypotheticalRegulation: same });
    expect(hyp.table).toEqual(base.table);
    expect(hyp.flows).toEqual(base.flows);
    expect(hyp.annual).toEqual(base.annual);
    expect(hyp.summary).toEqual(base.summary);
    expect(hyp.protection).toEqual(base.protection);
    expect(hyp.inheritanceTax).toEqual(base.inheritanceTax);
    // 見出しは、仮の値で計算した知らせだけが増える
    const extra = noticesOf(hyp).filter((n) => n.code === "N_REGULATION_HYPOTHETICAL");
    expect(extra.map((n) => n.ids[0]).sort()).toEqual(SAME.map(([id]) => id).sort());
    expect(noticesOf(hyp).filter((n) => n.code !== "N_REGULATION_HYPOTHETICAL")).toEqual(noticesOf(base));
  });
});
