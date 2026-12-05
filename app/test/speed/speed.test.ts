// 画面の速さの計測（遅い PC 相当。0290）: 見えないブラウザで開いた実際の画面で、CPU を何倍か遅くして、対策のスライダーの1刻みと
// 入力のパネルの保存の後の時間を測り、目標（0005 の追記 2026-10-09: 1刻み 0.1秒・指を離した後 1秒）と並べた表と JSON を出す。
// 流すのは FINANCIA_SPEED=1 のときだけ（手元の npm run check:speed・CI の毎晩と手で起動したとき）。時間では落とさない（数字を出すだけ。
// 落とすのは、画面を動かせなかった・1つも測れなかったとき）。数字の集め方と表の作り方の確認は test/speed-report.test.ts（ふだんの npm test）
// - SPEED_RATES: 倍率（既定 1,2,4,6）／SPEED_TICKS: スライダー1本の刻みの数（既定 12）／SPEED_SAVES: 倍率ごとの保存の回数（既定 4）
// - SPEED_OUT: 結果を書くフォルダ（既定 app/dist-speed。result.json と result.md）。GITHUB_STEP_SUMMARY があれば、表をそこにも足す
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { availableParallelism, cpus, loadavg } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { APP_DIR } from "../../scripts/lib.ts";
import { browserPath, start, type Session } from "../walkthrough/browser.ts";
import { measureAll, SPEED_SAMPLE } from "./measure.ts";
import { SPEED_PROBE_INIT } from "./probe.ts";
import { markdown, SPEED_TARGETS, summarize, type SpeedResult } from "./report.ts";

const SPEED = process.env.FINANCIA_SPEED === "1";
const RUN = SPEED && browserPath() !== null;
if (SPEED && !RUN) console.log("見えないブラウザが見つからないので、画面の速さの計測を飛ばします（HEADLESS_BROWSER で場所を渡せます）");

const numbers = (v: string | undefined, fallback: readonly number[]): number[] => {
  const xs = (v ?? "")
    .split(",")
    .map((x) => Number(x.trim()))
    .filter((x) => Number.isFinite(x) && x >= 1);
  return xs.length > 0 ? xs : [...fallback];
};
const count = (v: string | undefined, fallback: number): number => {
  const n = Number(v);
  return v !== undefined && v !== "" && Number.isInteger(n) && n >= 0 ? n : fallback;
};

describe.skipIf(!RUN)("画面の速さ（遅い PC 相当）", () => {
  let s: Session;
  beforeAll(async () => {
    s = await start({ initScripts: [SPEED_PROBE_INIT] });
  }, 600_000);
  afterAll(async () => {
    await s?.close();
  });

  it("対策のスライダーの1刻みと、入力のパネルの保存の後を、CPU を遅くして測る", async () => {
    const rates = numbers(process.env.SPEED_RATES, [1, 2, 4, 6]);
    const out = process.env.SPEED_OUT ?? join(APP_DIR, "dist-speed");
    const load = loadavg()[0] ?? 0;
    const runs = await measureAll(s.page, { rates, ticks: count(process.env.SPEED_TICKS, 12), saves: count(process.env.SPEED_SAVES, 4), log: (line) => process.stderr.write(`${line}\n`) });
    const result: SpeedResult = {
      measuredAt: new Date().toISOString(),
      sample: SPEED_SAMPLE,
      machine: { platform: process.platform, arch: process.arch, cpu: cpus()[0]?.model ?? "不明", cores: availableParallelism(), loadAverage: load, loadAverageEnd: loadavg()[0] ?? 0, browser: await s.page.browserVersion(), build: "開発用のサーバー（Vite）" },
      targets: SPEED_TARGETS,
      rates: runs,
      errors: [...s.page.errors],
    };
    const md = markdown(result);
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, "result.json"), `${JSON.stringify({ ...result, summary: summarize(result) }, null, 1)}\n`);
    writeFileSync(join(out, "result.md"), md);
    if (process.env.GITHUB_STEP_SUMMARY !== undefined && process.env.GITHUB_STEP_SUMMARY !== "") appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${md}\n`);
    process.stderr.write(`\n${md}\n結果: ${join(out, "result.json")}・${join(out, "result.md")}\n`);
    // 時間では落とさない。画面を動かせたこと（どの倍率でも、スライダーの刻みが測れ、画面が変わった）だけを確認する
    expect(runs.map((r) => r.rate)).toEqual(rates);
    for (const r of runs) {
      expect(r.sliders.length, `${String(r.rate)}倍のスライダー`).toBeGreaterThan(0);
      for (const x of r.sliders) {
        expect(x.ticks.length, `${String(r.rate)}倍 ${x.label} の刻み`).toBeGreaterThan(0);
        expect(
          x.ticks.some((t) => t.changed && t.calc !== null),
          `${String(r.rate)}倍 ${x.label} で画面が変わった刻み`,
        ).toBe(true);
      }
    }
  }, 3_600_000);
});
