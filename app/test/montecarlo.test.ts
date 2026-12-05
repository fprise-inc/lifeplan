// 運用のばらつき（モンテカルロ。0287）の画面の側のテスト:
// - 数え方（帯・選んだ年齢の割合と幅・振るわない1割の年齢）と、残したい額（0円・額を入れた・どの通りも届かない）。計算し直さず数え直すだけ
// - 文（割合の行・振るわない1割の行・つなぎの一文・注意書き）。割合に評価の言葉を付けない
// - エンジンへ渡す設定（GPIF 第5期の値動きの大きさと相関・世帯の値が先）と、Worker に分けて計算・覚えた結果は計算しない
// - 事務所の設定の「順番に説明」「モンテカルロ」のボタンを出す・出さない（既定は出す）
// - 呼び名は1か所（modeNames.ts）。画面と使い方ガイドに前の呼び名「説明モード」を残さない
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { h } from "preact";
import { renderToString } from "preact-render-to-string";
import { afterEach, describe, expect, it } from "vitest";
import { ageStats, bandOf, bridgeText, clipNoteText, indexOfAge, largeManText, lowTenth, lowTenthText, MC_NOTES, ratioTitle, type McPath } from "../src/presentation/mcStats.ts";
import { MODE_NAMES } from "../src/presentation/modeNames.ts";
import { MonteCarloView, type McViewModel } from "../src/presentation/MonteCarloView.tsx";
import { forgetMcResults, MC_PATHS, MC_SEED, mcOptions, runMonteCarlo, type McEnv, type McRawPath } from "../src/workspace/montecarlo/run.ts";
import { DEFAULT_OFFICE_SETTINGS, readOfficeSettings, showsMode, withModeShown } from "../src/workspace/office/settings.ts";
import { modelHousehold } from "./helpers.ts";

const REPO = join(import.meta.dirname, "..", "..");
const ages = [60, 61, 62, 63, 64];
/** 5年の通り（金融資産は万円で書く） */
const path = (man: number[], short: number[] = []): McPath => ({ fin: man.map((v) => v * 10000), short });

describe("数え方", () => {
  // 10通り: 1通りは62歳で尽きる、1通りは64歳で尽きる、ほかは尽きない
  const paths: McPath[] = [
    path([100, 50, -10, -50, -90]),
    path([100, 80, 60, 30, -5]),
    ...Array.from({ length: 8 }, (_, k) => path([100, 110 + k, 120 + k, 130 + k, 140 + k * 100])),
  ];

  it("帯は年ごとの 10・25・50・75・90% の所", () => {
    const b = bandOf(paths, 5);
    expect(b.p50[0]).toBe(1_000_000);
    expect(b.p10[4]).toBeLessThan(b.p50[4] as number);
    expect(b.p90[4]).toBeGreaterThan(b.p75[4] as number);
  });

  it("残したい額が0円: その年齢まで一度も尽きなかった通りの割合と、その年齢の幅", () => {
    const s = ageStats(paths, ages, 63, 0);
    expect(s.index).toBe(3);
    expect(s.kept).toBe(9);
    expect(s.total).toBe(10);
    const s64 = ageStats(paths, ages, 64, 0);
    expect(s64.kept).toBe(8);
    expect(s64.low).toBeLessThan(s64.mid);
    expect(s64.mid).toBeLessThan(s64.high);
    expect(ratioTitle(63, 0)).toBe("63歳まで金融資産が残った割合");
  });

  it("残したい額を入れた: その年齢の時点でその額以上の通りの割合（計算し直さず、同じ通りから数え直す）", () => {
    const s = ageStats(paths, ages, 63, 1_300_000);
    // 130万円以上は、尽きない8通りのうち k>=0 の 130＋k → 8通り
    expect(s.kept).toBe(8);
    expect(ageStats(paths, ages, 63, 1_350_000).kept).toBe(3);
    expect(ratioTitle(90, 10_000_000)).toBe("90歳時点で金融資産が 1,000万円以上残った割合");
    const l = lowTenth(paths, ages, 950_000);
    expect(lowTenthText(l, 950_000)).toBe("運用が振るわない1割の通りでも、60歳まで 95万円以上を保てます");
  });

  it("どの通りも届かない額: 割合は0%、振るわない1割の行は「保てません」", () => {
    const s = ageStats(paths, ages, 64, 100_000_000);
    expect(s.kept).toBe(0);
    const l = lowTenth(paths, ages, 100_000_000);
    expect(l.age).toBeNull();
    expect(lowTenthText(l, 100_000_000)).toBe("運用が振るわない1割の通りでは、10,000万円以上を保てません");
  });

  it("振るわない1割の通りの年齢（尽きる・尽きない）。年齢を選んでも行は残す", () => {
    const l = lowTenth(paths, ages, 0);
    // 残せる最後の年: 61歳（62歳で尽きる）・63歳・ほかは最後まで → 短い方から1割（10通りの1つ目の近く）
    expect(l.never).toBe(false);
    expect(l.age).toBe(63);
    expect(lowTenthText(l, 0)).toBe("運用が振るわない1割の通りでも、金融資産は63歳まで残ります");
    const ok = lowTenth(paths.slice(2), ages, 0);
    expect(ok).toEqual({ age: 64, never: true });
    expect(lowTenthText(ok, 0)).toBe("運用が振るわない1割の通りでも、64歳まで尽きません");
  });

  it("不足（cf.balance.shortfall）のある年は尽きたと数える", () => {
    expect(ageStats([path([10, 10, 10, 10, 10], [2])], ages, 64, 0).kept).toBe(0);
  });

  it("表に無い年齢は表の最初・最後の年に寄せる。本人のいない年は飛ばす", () => {
    expect(indexOfAge(ages, 50)).toBe(0);
    expect(indexOfAge(ages, 99)).toBe(4);
    expect(indexOfAge([null, 61, 62], 61)).toBe(1);
  });
});

describe("文", () => {
  it("つなぎの一文に、いつもの線の年齢を入れる", () => {
    expect(bridgeText(100)).toContain("100歳より前に尽きる通りもあります");
    expect(bridgeText(100)).toContain("いつもの線は");
  });

  it("注意書きに割合の扱いの一文。割合に良し悪しの言葉を付けない", () => {
    expect(MC_NOTES.join("")).toContain("割合は目安です。100%に近づけるほど、今の暮らしを切り詰めすぎることもあります");
    const all = [ratioTitle(95, 0), ratioTitle(95, 5_000_000), ...MC_NOTES, bridgeText(95)].join("");
    for (const w of ["成功率", "失敗", "確率", "安心", "危険", "良好"]) expect(all).not.toContain(w);
  });
});

describe("画面（終わった後）", () => {
  const model: McViewModel = {
    planName: "プランA",
    years: [2030, 2031, 2032, 2033, 2034],
    ages,
    det: [1_000_000, 1_100_000, 1_200_000, 1_300_000, 1_400_000],
    detLasts: 64,
    total: 3,
    paths: [path([100, 110, 120, 130, 140]), path([100, 90, 80, 70, 60]), path([100, 120, 140, 160, 180])],
    status: "done",
    replay: false,
    ms: 3200,
    workers: 4,
    error: null,
    directNote: true,
  };
  const noop = () => undefined;
  it("割合・幅・振るわない1割の順に並べ、残したい額の欄は年齢の隣に1つ", () => {
    const html = renderToString(h(MonteCarloView, { model, age: 63, threshold: 0, onAge: noop, onThreshold: noop, onClose: noop }));
    const at = (s: string) => html.indexOf(s);
    expect(at("data-mc-ratio")).toBeLessThan(at("data-mc-low"));
    expect(at("data-mc-low")).toBeLessThan(at("data-mc-low10"));
    expect(at("data-mc-age")).toBeLessThan(at("data-mc-threshold-input"));
    expect(html.match(/data-mc-threshold-input/g)).toHaveLength(1);
    expect(html).toContain("63歳まで金融資産が残った割合");
    expect(html).toContain("（3通りのうち3通り）");
    expect(html).toContain("GPIF の基本ポートフォリオ（4資産25%ずつ）");
    expect(html).toContain("終わる");
    expect(html).toContain(MODE_NAMES.monteCarlo);
  });
  it("上振れの帯が図の上で切れるときは、印と一文を出す（縦の目盛りは伸ばさない）", () => {
    expect(largeManText(580_250_000)).toBe("5億8,025万円");
    expect(largeManText(100_000_000)).toBe("1億円");
    expect(largeManText(12_340_000)).toBe("1,234万円");
    expect(clipNoteText(580_250_000)).toBe("上振れの通りは図の上に続きます（上振れの1割 5億8,025万円）");
    const tall = { ...model, paths: [...model.paths, ...Array.from({ length: 7 }, () => path([100, 300, 900, 2000, 5000]))] };
    const html = renderToString(h(MonteCarloView, { model: tall, age: 64, threshold: 0, onAge: noop, onThreshold: noop, onClose: noop }));
    expect(html).toContain("data-mc-clip");
    expect(html).toContain("上振れの通りは図の上に続きます（上振れの1割 5,000万円）");
    expect(renderToString(h(MonteCarloView, { model, age: 64, threshold: 0, onAge: noop, onThreshold: noop, onClose: noop }))).not.toContain("data-mc-clipnote");
  });
  it("額を入れると割合の行が変わる（同じ通りから数え直す）", () => {
    const html = renderToString(h(MonteCarloView, { model, age: 64, threshold: 1_000_000, onAge: noop, onThreshold: noop, onClose: noop }));
    expect(html).toContain("64歳時点で金融資産が 100万円以上残った割合");
    expect(html).toContain("（3通りのうち2通り）");
    expect(html).toContain("data-mc-threshold");
  });
});

describe("エンジンへ渡す設定と計算の段取り", () => {
  afterEach(() => forgetMcResults());

  it("値動きの大きさは GPIF 第5期（国内株式19.19%・先進国株式20.35%・国内債券2.60%・先進国債券9.72%）。世帯の値が先。預金は入れない", () => {
    const req = modelHousehold("lifetime100Plan");
    const o = mcOptions(req);
    expect(o.seed).toBe(MC_SEED);
    expect(o.volatility).toMatchObject({ "equity.domestic": "0.1919", "equity.global": "0.2035", "bond.domestic": "0.026", "bond.global": "0.0972" });
    expect(o.volatility["cash.deposit"]).toBeUndefined();
    expect(o.correlation["equity.domestic|equity.global"]).toBe(0.692);
    expect(o.correlation["equity.domestic|bond.domestic"]).toBe(-0.254);
    const own = structuredClone(req);
    (own.input.assumptions ??= { investmentReturn: { default: "0.01" } }).assetVolatility = { "equity.global": "0.25" };
    expect(mcOptions(own).volatility["equity.global"]).toBe("0.25");
  });

  /** 偽の Worker: 受け取った範囲の通りを、2通りずつ返す */
  const fakeEnv = (spawned: { n: number }): McEnv => ({
    spawn: () => {
      spawned.n++;
      const w = {
        onmessage: null as ((e: { data: unknown }) => void) | null,
        onerror: null,
        postMessage(m: unknown) {
          const o = JSON.parse((m as { options: string }).options) as { from: number; to: number };
          for (let i = o.from; i < o.to; i += 2) {
            const paths: McRawPath[] = [i, i + 1].filter((k) => k < o.to).map((k) => ({ i: k, fin: [k, k], short: [] }));
            w.onmessage?.({ data: { type: "paths", years: [2026, 2027], paths, done: i + 2 >= o.to } });
          }
        },
        terminate() {},
      };
      return w;
    },
    engine: null,
    workers: 4,
    now: () => 0,
  });

  it("範囲を Worker の数に分けて1,000通りを集める。同じ要求の2回目は計算せず覚えた結果を返す", () => {
    const spawned = { n: 0 };
    let got = 0;
    let done: number | null = null;
    const opts = { seed: 1, volatility: {}, correlation: {} };
    runMonteCarlo("{}", "[]", opts, { onPaths: (_y, p) => (got += p.length), onDone: (r) => (done = r.paths.length), onError: () => undefined }, fakeEnv(spawned));
    expect(spawned.n).toBe(4);
    expect(got).toBe(MC_PATHS);
    expect(done).toBe(MC_PATHS);
    let again: number | null = null;
    runMonteCarlo("{}", "[]", opts, { onPaths: () => undefined, onDone: (r) => (again = r.paths[999]?.i ?? null), onError: () => undefined }, fakeEnv(spawned));
    expect(spawned.n).toBe(4);
    expect(again).toBe(999);
  });
});

describe("事務所の設定: 結果の画面のボタン（0287）", () => {
  it("既定はどちらも出す。外すと hiddenModes に持ち、読み直しても同じ。どちらも出すなら欄を外す", () => {
    expect(showsMode(DEFAULT_OFFICE_SETTINGS, "explain")).toBe(true);
    expect(showsMode(DEFAULT_OFFICE_SETTINGS, "monteCarlo")).toBe(true);
    const off = withModeShown(DEFAULT_OFFICE_SETTINGS, "monteCarlo", false);
    expect(off.hiddenModes).toEqual(["monteCarlo"]);
    const back = readOfficeSettings(JSON.parse(JSON.stringify(off)));
    expect(showsMode(back, "monteCarlo")).toBe(false);
    expect(showsMode(back, "explain")).toBe(true);
    expect(back.version).toBe(8);
    expect(withModeShown(off, "monteCarlo", true).hiddenModes).toBeUndefined();
    expect(readOfficeSettings({ hiddenModes: ["x", "explain"] }).hiddenModes).toEqual(["explain"]);
  });
});

describe("呼び名（0287）", () => {
  it("呼び名は「順番に説明」「モンテカルロ」。画面のコードと使い方ガイドに前の呼び名を残さない", () => {
    expect(MODE_NAMES).toEqual({ explain: "順番に説明", monteCarlo: "モンテカルロ" });
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? (d.name === "generated" ? [] : files(join(dir, d.name))) : /\.(ts|tsx|css|md)$/.test(d.name) ? [join(dir, d.name)] : []));
    // 呼び名を決める modeNames.ts だけは、前の呼び名を注に書く
    for (const f of [...files(join(REPO, "app", "src")), ...files(join(REPO, "docs", "app-guide"))].filter((x) => !x.endsWith("modeNames.ts"))) expect(readFileSync(f, "utf8"), f).not.toContain("説明モード");
    const guide = readFileSync(join(REPO, "docs", "app-guide", "04-results.md"), "utf8");
    expect(guide).toContain(`「${MODE_NAMES.explain}」`);
    expect(guide).toContain(`「${MODE_NAMES.monteCarlo}」`);
  });
});
