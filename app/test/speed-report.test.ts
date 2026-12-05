// 画面の速さの計測（0290）の、数字の集め方と表の作り方（時間に依らない部分）。見えないブラウザは使わない
import { describe, expect, it } from "vitest";
import { SPEED_TARGETS, adjusted, effectiveRates, markdown, quantile, summarize, summarizeSaves, summarizeSlider, verdict, type RateRun, type SaveSample, type SpeedResult, type TickSample } from "./speed/report.ts";

const tick = (o: Partial<TickSample> = {}): TickSample => ({ value: 1, valueText: "1", inputDelay: 10, handler: 30, calc: 12, paint: 5, total: 45, hostDelay: 0, hostPaint: 0, changed: true, idle: false, ...o });
const save = (o: Partial<SaveSample> = {}): SaveSample => ({ inputDelay: 2, handler: 60, calc: 15, paint: 8, total: 70, hostDelay: 0, hostPaint: 0, releaseMs: 200, canonicalMs: 400, host: 380, hostRuns: 6, settle: 700, timedOut: false, ...o });

describe("数字の集め方", () => {
  it("分位の値は、小さい順に並べた何番目か（近いほうの順位）で取る。空なら null", () => {
    expect(quantile([], 0.5)).toBeNull();
    expect(quantile([5], 0.9)).toBe(5);
    expect(quantile([3, 1, 2], 0.5)).toBe(2);
    // 偶数個の中央値は、真ん中の2つの平均
    expect(quantile([4, 1, 3, 2], 0.5)).toBe(2.5);
    // 遅いほう（9割の刻みがこれ以下）: 10個なら小さい順の9番目
    expect(quantile([10, 20, 30, 40, 50, 60, 70, 80, 90, 100], 0.9)).toBe(90);
    expect(quantile([1, 2, 3], 1)).toBe(3);
  });

  it("本体の正の計算の代わり（開発用のサーバーだけ）が重なった分は、測った時間から引く", () => {
    // 待ちに 60ms・描画の待ちに 20ms 重なった刻み: 動かしてから描画までは 200 − 80
    const t = tick({ inputDelay: 90, handler: 40, paint: 70, total: 200, hostDelay: 60, hostPaint: 20 });
    expect(adjusted(t)).toEqual({ wait: 30, work: 40, paint: 50, total: 120 });
    // 重なりが無ければそのまま
    expect(adjusted(tick())).toEqual({ wait: 10, work: 30, paint: 5, total: 45 });
    // 引きすぎて負にしない
    expect(adjusted(tick({ inputDelay: 5, hostDelay: 9 })).wait).toBe(0);
  });

  it("スライダー1本のまとめ: 先出しの計算と、動かしてから描画までの中央値・遅いほう・最大", () => {
    const ticks = [10, 20, 30, 40, 200].map((calc, i) => tick({ calc, total: 50 + i * 10, handler: calc + 15 }));
    const s = summarizeSlider({ key: "retireAge", label: "ご本人が働く最後の年齢", min: 50, max: 75, step: 1, ticks, release: null, still: 1 });
    expect(s.n).toBe(5);
    expect(s.calc).toEqual({ median: 30, p90: 200, max: 200 });
    expect(s.total).toEqual({ median: 70, p90: 90, max: 90 });
    // 画面の作り直し = 処理 − 先出しの計算
    expect(s.render.median).toBe(15);
    expect(s.still).toBe(1);
    expect(s.unchanged).toBe(0);
    // 本体へ頼んだ計算の数を数えていない記録は null
    expect(s.hostCallsPerTick).toBeNull();
  });

  it("本体へ頼んだ計算の数は、刻みの数で割って小数1桁にする", () => {
    const s = summarizeSlider({ key: "k", label: "L", min: 0, max: 1, step: 1, ticks: [tick(), tick(), tick()], release: null, still: 0, hostCalls: 11 });
    expect(s.hostCallsPerTick).toBe(3.7);
  });

  it("先出しの計算の記録が無い刻み（計算が走らなかった）は、計算の中央値に入れず、数だけ残す", () => {
    const s = summarizeSlider({ key: "k", label: "L", min: 0, max: 1, step: 1, ticks: [tick({ calc: null }), tick({ calc: 8 })], release: null, still: 0 });
    expect(s.calc.median).toBe(8);
    expect(s.noCalc).toBe(1);
  });

  it("画面が変わらなかった刻み（値の文字が前のまま）を数える", () => {
    const s = summarizeSlider({ key: "k", label: "L", min: 0, max: 1, step: 1, ticks: [tick({ changed: false }), tick()], release: null, still: 0 });
    expect(s.unchanged).toBe(1);
  });

  it("入力を保存した後のまとめ: 押してから描画まで・ほかの枠の先出しの計算し直し・本体の正の計算の代わり", () => {
    const s = summarizeSaves([save({ total: 70, releaseMs: 200 }), save({ total: 90, releaseMs: 240 }), save({ total: 80, releaseMs: null })]);
    expect(s.n).toBe(3);
    expect(s.total.median).toBe(80);
    expect(s.release).toEqual({ median: 220, p90: 240, max: 240 });
    expect(s.noRelease).toBe(1);
    expect(s.hostRuns).toBe(6);
  });

  it("目標との比較: 中央値が目標以下なら「目標の内」、超えたら何倍か。測れていなければ「—」", () => {
    expect(verdict(57, 100)).toBe("目標の内");
    expect(verdict(100, 100)).toBe("目標の内");
    expect(verdict(250, 100)).toBe("超え（2.5倍）");
    expect(verdict(null, 100)).toBe("—");
    expect(SPEED_TARGETS).toEqual({ slideMs: 100, releaseMs: 1000 });
  });

  it("CPU を遅くした倍率が効いたか: 決まった計算の時間を、1倍のときとの比で見る", () => {
    const runs = [
      { rate: 1, spinMs: 12 },
      { rate: 4, spinMs: 47 },
      { rate: 6, spinMs: 73 },
    ] as RateRun[];
    expect(effectiveRates(runs)).toEqual([1, 3.9, 6.1]);
    // 1倍を測っていないときは、比を出せない
    expect(effectiveRates([{ rate: 4, spinMs: 47 }] as RateRun[])).toEqual([null]);
  });
});

describe("表", () => {
  const result: SpeedResult = {
    measuredAt: "2026-12-05T15:00:00.000Z",
    sample: "共働き・子2人・40代（資産運用）",
    machine: { platform: "darwin", arch: "arm64", cpu: "Apple M5", cores: 10, loadAverage: 1.2, browser: "Chrome/158.0", build: "開発用のサーバー" },
    targets: SPEED_TARGETS,
    rates: [
      {
        rate: 1,
        spinMs: 12,
        sliders: [{ key: "retireAge", label: "ご本人が働く最後の年齢", min: 50, max: 75, step: 1, ticks: [tick({ calc: 16, total: 40 }), tick({ calc: 18, total: 44 })], release: null, still: 0 }],
        saves: [save()],
      },
      {
        rate: 4,
        spinMs: 48,
        sliders: [{ key: "retireAge", label: "ご本人が働く最後の年齢", min: 50, max: 75, step: 1, ticks: [tick({ calc: 130, total: 260, inputDelay: 100, handler: 150, paint: 10 }), tick({ calc: 150, total: 300, inputDelay: 120, handler: 170, paint: 10 })], release: null, still: 0, hostCalls: 7 }],
        saves: [save({ total: 280, releaseMs: 1200 })],
      },
    ],
    errors: [],
  };

  it("まとめ: 倍率ごと・スライダーごとの行と、いちばん遅いスライダー", () => {
    const s = summarize(result);
    expect(s.rates.map((r) => r.rate)).toEqual([1, 4]);
    expect(s.rates[1]?.effectiveRate).toBe(4);
    expect(s.rates[1]?.worst).toEqual({ label: "ご本人が働く最後の年齢", calc: 140, total: 280 });
    expect(s.rates[0]?.sliders[0]?.calc.median).toBe(17);
  });

  it("表の文字: 目標・倍率・スライダーの名前・目標との比較が出る。ミリ秒は整数に丸める", () => {
    const md = markdown(result);
    expect(md).toContain("目標 100ms");
    expect(md).toContain("目標 1,000ms");
    expect(md).toContain("| 1倍 | ご本人が働く最後の年齢 | 17／18 | 目標の内 | 42／44／44 |");
    expect(md).toContain("| 4倍 | ご本人が働く最後の年齢 | 140／150 | 超え（1.4倍） | 280／300／300 | 110＋140＋20＋10 | 3.5回 | 2回 |");
    // 数えていない記録は「—」
    expect(md).toContain("| 10＋17＋13＋5 | — | 2回 |");
    // 入力を保存した後
    expect(md).toContain("| 4倍 | 280／280 | 1,200／1,200 | 超え（1.2倍） |");
    // 測った機械と、何を表して何を表さないか
    expect(md).toContain("Apple M5");
    expect(md).toContain("CPU の遅さだけ");
    // 小数を出さない
    expect(md).not.toMatch(/\d\.\d+ms/);
  });

  it("機械が混んでいるとき（コアの数より負荷が高い）は、表の頭に注意を出す", () => {
    expect(markdown(result)).not.toContain("混んで");
    expect(markdown({ ...result, machine: { ...result.machine, loadAverage: 25 } })).toContain("混んでいる機械で測った値");
  });

  it("測り終わりに混んでいたときも注意を出す。遅くした倍率と実際の倍率が3割より大きくずれたら、測り直しを促す", () => {
    expect(markdown({ ...result, machine: { ...result.machine, loadAverageEnd: 40 } })).toContain("混んでいる機械で測った値");
    expect(markdown(result)).not.toContain("ずれています");
    const drift = { ...result, rates: result.rates.map((r) => (r.rate === 4 ? { ...r, spinMs: 28 } : r)) };
    expect(markdown(drift)).toContain("遅くした倍率と、決まった計算で見た実際の倍率がずれています**（4倍 → 2.3倍）");
  });

  it("目標を少しだけ超えたときも、倍率は小数1桁で出す", () => {
    expect(verdict(102, 100)).toBe("超え（1.0倍）");
  });

  it("ページで例外が出ていれば、表の後ろに出す", () => {
    expect(markdown({ ...result, errors: ["TypeError: x is undefined"] })).toContain("TypeError: x is undefined");
  });
});
