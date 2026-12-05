// 運用のばらつき（モンテカルロ。0287）のテスト: 乱数の決まり方（種と通りの番号）・値動きの大きさと相関・真ん中の補正・
// 1通りの計算がふつうの計算と同じ道を通ること（使い回しで結果が変わらない）・預金だけの世帯はばらつかないこと
import { describe, expect, it } from "vitest";
import { applyShocks, choleskyOf, createMonteCarloJson, createMonteCarloRunner, GPIF_PORTFOLIO, logSpread, normalStream, planOf, shocksOf, type MonteCarloOptions } from "../src/engine/montecarlo.ts";
import { runEngine } from "../src/engine/run.ts";
import { box, clone, household, member, modelHousehold, period, realPacks, uid } from "./helpers.ts";

/** GPIF 第5期の基本ポートフォリオの値動きの大きさ（標準偏差）と相関（過去30年。詳細 p.10） */
const GPIF_VOL = { "bond.domestic": "0.026", "bond.global": "0.0972", "equity.domestic": "0.1919", "equity.global": "0.2035" };
const GPIF_CORR = {
  "bond.domestic|bond.global": 0.073,
  "bond.domestic|equity.domestic": -0.254,
  "bond.domestic|equity.global": -0.125,
  "bond.global|equity.domestic": 0.271,
  "bond.global|equity.global": 0.56,
  "equity.domestic|equity.global": 0.692,
};
const opts = (o: Partial<MonteCarloOptions> = {}): MonteCarloOptions => ({ seed: 20261205, from: 0, to: 4, volatility: GPIF_VOL, correlation: GPIF_CORR, ...o });

describe("乱数と分布", () => {
  it("組み合わせの値動きの大きさは GPIF の基本ポートフォリオの 10.34%（詳細 p.12）", () => {
    const plan = planOf(opts(), [2026]);
    expect(plan.portfolioSigma).toBeCloseTo(0.1034, 4);
    expect(Object.keys(GPIF_PORTFOLIO).sort()).toEqual(plan.classes);
  });

  it("同じ種と通りの番号なら同じ値（計算する順・範囲の分け方によらない）。番号が違えば違う値", () => {
    const plan = planOf(opts(), [2026, 2027, 2028]);
    const a = shocksOf(plan, 7, 3);
    const b = shocksOf(plan, 7, 3);
    const c = shocksOf(plan, 7, 4);
    expect(a.z.get("equity.global")).toEqual(b.z.get("equity.global"));
    expect(a.z.get("equity.global")).not.toEqual(c.z.get("equity.global"));
  });

  it("（1＋利回り）の真ん中は 1＋期待リターン、標準偏差は値動きの大きさになる", () => {
    const mu = 0.05;
    const sigma = 0.2;
    const s = logSpread(mu, sigma);
    const next = normalStream(11);
    const xs = Array.from({ length: 40000 }, () => (1 + mu) * Math.exp(s * next()));
    const mean = xs.reduce((t, x) => t + x, 0) / xs.length;
    const sd = Math.sqrt(xs.reduce((t, x) => t + (x - mean) ** 2, 0) / xs.length);
    const med = [...xs].sort((p, q) => p - q)[xs.length >> 1] as number;
    expect(med).toBeCloseTo(1 + mu, 2);
    expect(sd).toBeCloseTo(sigma, 2);
  });

  it("資産の種類の間の相関は渡した相関になる", () => {
    const years = Array.from({ length: 20000 }, (_, i) => 2026 + i);
    const plan = planOf(opts(), years);
    const sh = shocksOf(plan, 3, 0);
    const corr = (a: string, b: string) => {
      const x = sh.z.get(a) as number[];
      const y = sh.z.get(b) as number[];
      const n = x.length;
      const mx = x.reduce((t, v) => t + v, 0) / n;
      const my = y.reduce((t, v) => t + v, 0) / n;
      let sxy = 0;
      let sxx = 0;
      let syy = 0;
      for (let i = 0; i < n; i++) {
        sxy += ((x[i] as number) - mx) * ((y[i] as number) - my);
        sxx += ((x[i] as number) - mx) ** 2;
        syy += ((y[i] as number) - my) ** 2;
      }
      return sxy / Math.sqrt(sxx * syy);
    };
    expect(corr("equity.domestic", "equity.global")).toBeCloseTo(0.692, 1);
    expect(corr("bond.domestic", "equity.domestic")).toBeCloseTo(-0.254, 1);
  });

  it("正定値でない相関の表は、単位行列へ寄せて分解する（止まらない）", () => {
    const l = choleskyOf([
      [1, 0.9, -0.9],
      [0.9, 1, 0.9],
      [-0.9, 0.9, 1],
    ]);
    expect(l.flat().every((v) => Number.isFinite(v))).toBe(true);
  });
});

describe("1通りの計算", () => {
  const req = modelHousehold("lifetime100Plan");
  const years = Array.from({ length: req.input.endYear - Number(req.input.baseMonth.slice(0, 4)) + 1 }, (_, i) => Number(req.input.baseMonth.slice(0, 4)) + i);
  const fin = (table: readonly unknown[]) => {
    const m = new Map<number, number>();
    for (const c of table as { row: string; year: number; amount: number }[]) if (c.row === "cf.balance.financial") m.set(c.year, (m.get(c.year) ?? 0) + c.amount);
    return years.map((y) => m.get(y) ?? 0);
  };

  it("使い回しながら計算した通りは、1通りずつ新しく計算した結果と同じ。範囲を分けても同じ", () => {
    const o = opts({ from: 0, to: 3, resetEvery: 2 });
    const all = createMonteCarloRunner(clone(req), realPacks(), o).next(3).paths;
    const tail = createMonteCarloRunner(clone(req), realPacks(), { ...o, from: 2, to: 3 }).next(5);
    expect(tail.done).toBe(true);
    expect(tail.paths[0]).toEqual(all[2]);
    const plan = planOf(o, years);
    const one = runEngine(clone(req), realPacks(), { preview: true, afterInvestment: (input) => applyShocks(input, plan, shocksOf(plan, o.seed, 1)) });
    expect(all[1]?.fin).toEqual(fin(one.table));
  });

  it("通りごとに金融資産がばらつき、真ん中はいつもの線に近い", () => {
    const n = 60;
    const paths = createMonteCarloRunner(clone(req), realPacks(), opts({ to: n })).next(n).paths;
    const det = fin(runEngine(clone(req), realPacks(), { preview: true }).table);
    const t = 25;
    const vals = paths.map((p) => p.fin[t] as number).sort((a, b) => a - b);
    expect(vals[0]).not.toBe(vals[n - 1]);
    const med = vals[n >> 1] as number;
    expect(Math.abs(med / (det[t] as number) - 1)).toBeLessThan(0.08);
  });

  it("運用する器の無い世帯（預金だけ）は、どの通りもいつもの線と同じ", () => {
    const A = uid("a");
    const r = household({
      members: [member("a", "self", "1980-06")],
      periods: [period("p", { member: "a", from: "2003-04", to: "2035-12", annual: 6000000, std: [500000, 500000] })],
      accounts: [{ id: uid("dep"), kind: "deposit", owner: A, marketValue: box(5000000), asOf: "2025-12", contributions: [] }],
      endYear: 2040,
    });
    const ys = Array.from({ length: r.input.endYear - Number(r.input.baseMonth.slice(0, 4)) + 1 }, (_, i) => Number(r.input.baseMonth.slice(0, 4)) + i);
    const det = runEngine(clone(r), realPacks(), { preview: true }).table as { row: string; year: number; amount: number }[];
    const want = ys.map((y) => det.filter((c) => c.row === "cf.balance.financial" && c.year === y).reduce((s, c) => s + c.amount, 0));
    for (const p of createMonteCarloRunner(clone(r), realPacks(), opts({ to: 3 })).next(3).paths) expect(p.fin).toEqual(want);
  });

  it("器の利回りを直接入れた器（配分なし）は、組み合わせの値動き（10.34%）でばらつく", () => {
    const plan = planOf(opts(), [2026, 2027]);
    const input = clone(req).input;
    const acc = input.household.accounts.find((a) => a.kind === "nisa" && a.assetMix === undefined);
    expect(acc).toBeDefined();
    const out = applyShocks({ ...input, household: { ...input.household, accounts: input.household.accounts.map((a) => (a === acc ? { ...a, expectedReturn: "0.04" } : a)) } }, plan, shocksOf(plan, 1, 0));
    const got = out.household.accounts.find((a) => a.id === acc?.id);
    expect(got?.returnExceptions?.map((x) => x.year)).toEqual([2026, 2027]);
    expect(got?.returnExceptions?.[0]?.expectedReturn).not.toBe("0.04");
  });

  it("JSON の入口: 読めない設定は誤り（E_ARGUMENT）を返す", () => {
    const bad = createMonteCarloJson(JSON.stringify(req), JSON.stringify(realPacks()), JSON.stringify({ seed: 1, from: 0, to: 2, volatility: { x: "abc" }, correlation: {} }));
    expect(JSON.parse(bad.next(1))).toEqual({ error: { code: "E_ARGUMENT", ids: ["montecarlo.volatility"] } });
    const ok = createMonteCarloJson(JSON.stringify(req), JSON.stringify(realPacks()), JSON.stringify(opts({ to: 1 })));
    const r = JSON.parse(ok.next(1)) as { years: number[]; paths: { i: number; fin: number[] }[]; done: boolean };
    expect(r.done).toBe(true);
    expect(r.paths[0]?.fin.length).toBe(r.years.length);
  });
});
