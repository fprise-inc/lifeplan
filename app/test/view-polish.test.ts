// 見通しと万一のときの直し: 表のライフイベントの丸（グラフの丸と同じ部品）・年ごとの結果の帯（計算と表示・1年ずつ見せる）・
// グラフを小窓で表示（見出しのボタン・小窓の位置と大きさ・中のグラフ）・言葉の統一・タブを開き直したときに計算し直さないこと
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { h } from "preact";
import { renderToString } from "preact-render-to-string";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { DualEngine } from "../src/engine/dual.ts";
import type { ComputeResponse, HostApi, SlotRequest } from "../src/engine/host.ts";
import type { EngineRequest, PreviewResult } from "../src/engine/types.ts";
import { ChartPip, clampPipRect, closePip, defaultPipRect, keyPipRect, openPip, PIP_KEY_STEP, PIP_LABEL, PIP_MARGIN, PIP_MIN, PipButton, PipCloseButton, pipChartHeight, resizePipRect } from "../src/presentation/ChartPip.tsx";
import { arrowDelta, clampShift, GRIP_KEY_STEP, GripMark, gripLabel } from "../src/presentation/grip.tsx";
import { ContingencyChartCard, PipContingency, ScenarioBand, YearStrip } from "../src/presentation/ContingencyView.tsx";
import { EVENT_R, placeFixedAbove } from "../src/presentation/EventDot.tsx";
import { MainChart } from "../src/presentation/MainChart.tsx";
import { CashflowTable, PipResult, ResultCard } from "../src/presentation/MainView.tsx";
import type { ContingencyModel, YearStripModel } from "../src/presentation/model.ts";
import { TABS } from "../src/workspace/App.tsx";
import { demoHousehold } from "../src/workspace/catalog.ts";
import { DisplaySettingsPanel } from "../src/workspace/DisplaySettingsPanel.tsx";
import { ContingencyEngine, fingerprint, YearSweep } from "../src/workspace/contingency/engine.ts";
import { scenarioCards, scenarioModel, yearOptions, yearRanges, yearStripModel, type YearResult } from "../src/workspace/contingency/present.ts";
import { baseRequest, protectionRequest, scenarioRequest, scenarios } from "../src/workspace/contingency/requests.ts";
import { fromRequest } from "../src/workspace/input/household.ts";
import { buildCatalog } from "../src/workspace/plans/items.ts";
import { applyValues } from "../src/workspace/plans/plans.ts";
import { depletionYear, displayYears, toPresentation } from "../src/workspace/present.ts";
import { roles } from "../src/workspace/roles.ts";
import { DEFAULT_BALANCE_SETTINGS, DEFAULT_DISPLAY_SETTINGS } from "../src/workspace/settings.ts";
import { bodyOf, EMPTY_CARRY, fromBody } from "../src/workspace/store/body.ts";
import { modelHousehold, preview, realEngine } from "./helpers.ts";

const noop = () => undefined;

function openDemo() {
  const req = modelHousehold("salariedCoupleTwoKids");
  const self = roles(req).find((r) => r.key === "self")!.member;
  const demo = demoHousehold("salariedCoupleTwoKids")!;
  const re = demo.reemployment!;
  const wh = fromRequest(req, { postRetirement: { [self.id]: { ...re, type: re.type as "contract" } } });
  return { wh, cat: buildCatalog(wh, self.id, demo), self };
}
const demo = openDemo();
const reqB = applyValues(demo.wh, { "lever:retireAge": 65 }, demo.cat);
const rA = preview(demo.wh.request);
const rB = preview(reqB);
const pm = toPresentation({ base: demo.wh.request, proposal: reqB, current: rA, proposed: rB, targetAge: 95, selectedYear: null, provisional: false, names: { selected: "プランB", base: "プランA", same: false } });

/** 本物のエンジンで計算する本体の代わり（呼ばれた回数と枠の数を数える） */
function countingHost(): HostApi & { calls: number; slots: number } {
  const { engine, packs } = realEngine();
  const host = {
    kind: "browser-dev" as const,
    calls: 0,
    slots: 0,
    compute: async (slots: SlotRequest[]): Promise<ComputeResponse> => {
      host.calls++;
      host.slots += slots.length;
      const out: ComputeResponse["slots"] = {};
      for (const s of slots) {
        const r = JSON.parse(engine.runBatch(`[${s.request}]`, packs, '{"preview":true}')) as unknown[];
        out[s.id] = { rev: s.rev, ms: 0, result: r[0] as PreviewResult };
      }
      return { ms: 0, slots: out };
    },
  };
  return host as unknown as HostApi & { calls: number; slots: number };
}

describe("生涯キャッシュフロー表は縦に全部の行を出す（表の中は縦にスクロールしない）", () => {
  const css = readFileSync(join(import.meta.dirname, "../src/styles/app.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const rule = (sel: string) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => (m[1] as string).split(",").some((x) => x.trim() === sel)).map((m) => m[2] as string).join(";");

  it("表の箱は横だけスクロールする。高さの上限を付けず、ホイールの上下を表に閉じ込めない", () => {
    const wrap = rule(".cf-card .cf-wrap");
    expect(wrap).toContain("overflow-x: auto");
    expect(wrap).toContain("overflow-y: hidden");
    expect(wrap).not.toContain("max-height");
    expect(css).not.toMatch(/\.cf-wrap[^{]*\{[^}]*overscroll-behavior/);
    // 表の中の見出しの行は、もう箱の中で sticky にしない（箱の外の写しが画面の上に付いてくる）
    expect(rule(".cf-card .cf .r-year th")).toBe("");
    expect(rule(".cf-sticky")).toContain("position: sticky");
    expect(rule(".cf-sticky")).toMatch(/top: (-1px|0)/);
    // 項目名の列は左に固定のまま
    expect(rule(".cf .stub")).toContain("position: sticky");
  });

  it("描いた表は、見出しの写しと表の箱を1つの枠（.cf-body）に入れる。写しは描いたあとに測ってから出す（最初の描画には出さない）", () => {
    const html = renderToString(h(CashflowTable, { model: pm.table, selectedYear: null, onSelectYear: noop, onEvidence: noop }));
    expect(html).toMatch(/<div class="cf-body"><div class="cf-wrap">/);
    expect(html).not.toContain("data-cf-sticky");
  });
});

describe("生涯キャッシュフロー表のライフイベントの丸（グラフの下の丸と同じ部品）", () => {
  const html = renderToString(h(CashflowTable, { model: pm.table, selectedYear: null, onSelectYear: noop, onEvidence: noop }));
  const dots = html.match(/<span class="ev-dot( [^"]*)?"[^>]*>/g) ?? [];

  it("表の行はできごと（漢字と説明）を持ち、丸はキーボードで選べ、「2031年 住宅購入」の形で読み上げる", () => {
    const evRow = pm.table.rows.find((r) => r.kind === "events");
    expect(evRow?.kind).toBe("events");
    const chips = evRow?.kind === "events" ? evRow.events.flat() : [];
    expect(chips.length).toBeGreaterThan(0);
    expect(dots.length).toBe(chips.length);
    for (const d of dots) {
      expect(d).toMatch(/tabindex="0"/i);
      expect(d).toMatch(/role="img"/);
      expect(d).toMatch(/aria-label="\d{4}年 [^"]+"/);
    }
    // 説明の文はグラフの丸と同じ（年＋中身）
    const first = chips[0]!;
    expect(html).toContain(`aria-label="${first.year}年 ${first.text}"`);
    expect(html).not.toContain("<title>");
  });

  it("丸の大きさはグラフの丸と同じ（半径 12.5px × 文字の大きさ = 直径 1.5625rem）。漢字は丸の中央に置く", () => {
    const css = readFileSync(join(import.meta.dirname, "../src/styles/app.css"), "utf8");
    const rule = css.match(/\.cf \.ev-dot \{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toContain(`width: ${(2 * EVENT_R) / 16}rem`);
    expect(rule).toContain(`height: ${(2 * EVENT_R) / 16}rem`);
    expect(rule).toContain("align-items: center");
    expect(rule).toContain("justify-content: center");
    expect(rule).toContain("border-radius: 50%");
    // グラフの丸も同じ半径
    const svg = renderToString(h(MainChart, { model: pm, mode: "assets", explain: null, ageMark: null, pinnedYear: null, onSelectYear: noop }));
    expect(svg).toContain(`<circle r="${EVENT_R}"></circle>`);
    expect(svg).toMatch(/dominant-baseline="central"/);
  });

  it("表の丸の説明は、丸の真上の中央（上に入らなければ下）。画面の左右からはみ出さない", () => {
    const p = placeFixedAbove({ left: 500, top: 300, width: 25, height: 25 }, 200, 30, 1200);
    expect(p.left).toBeCloseTo(412.5);
    expect(p.top + 30).toBeLessThanOrEqual(300);
    expect(p.below).toBe(false);
    const top = placeFixedAbove({ left: 500, top: 10, width: 25, height: 25 }, 200, 30, 1200);
    expect(top.below).toBe(true);
    expect(top.top).toBeGreaterThanOrEqual(35);
    expect(placeFixedAbove({ left: 2, top: 300, width: 25, height: 25 }, 200, 30, 1200).left).toBe(4);
    expect(placeFixedAbove({ left: 1190, top: 300, width: 25, height: 25 }, 200, 30, 1200).left).toBe(1200 - 4 - 200);
  });
});

describe("年ごとの結果の帯（計算と表示）", () => {
  const opts = [2027, 2028, 2029, 2030, 2031, 2032].map((y, i) => ({ value: y, age: 40 + i }));
  const ok = (source: "preview" | "canonical" = "canonical"): YearResult => ({ state: "ready", depletion: null, source });
  const short = (y: number): YearResult => ({ state: "ready", depletion: y, source: "canonical" });

  it("全部の年で足りる: 「2027〜2032年のどの年に起きても、最後まで資産は足ります」", () => {
    const m = yearStripModel({ options: opts, results: opts.map(() => ok()), who: "ご本人", noneDepletion: null, stale: false });
    expect(m.summary).toBe("2027〜2032年のどの年に起きても、最後まで資産は足ります");
    expect(m.tone).toBe("ok");
    expect(m.cells.every((c) => c.state === "ok")).toBe(true);
    expect(m.cells[0]!.label).toBe("2027年（ご本人40歳）に起きた場合、最後まで資産は足ります");
  });

  it("一部の年で不足: 続いた年をまとめて「2028〜2029年・2032年に起きると、資産が途中で不足します」。万一なしでも不足するときは添える", () => {
    const rs = [ok(), short(2050), short(2049), ok(), ok(), short(2055)];
    const m = yearStripModel({ options: opts, results: rs, who: "ご本人", noneDepletion: null, stale: false });
    expect(m.summary).toBe("2028〜2029年・2032年に起きると、資産が途中で不足します");
    expect(m.tone).toBe("short");
    expect(m.cells[1]).toMatchObject({ state: "short", shortYear: 2050, label: "2028年（ご本人41歳）に起きた場合、2050年に資産が不足" });
    const all = yearStripModel({ options: opts, results: opts.map(() => short(2040)), who: "ご本人", noneDepletion: 2060, stale: false });
    expect(all.summary).toBe("2027〜2032年のどの年に起きても、資産が途中で不足します（万一なしでも2060年に不足します）");
    expect(yearRanges([2040, 2031, 2032, 2033])).toBe("2031〜2033年・2040年");
  });

  it("計算中の年が残っている間は、一言の代わりに何年分できたか。先出しの結果は確定前の印", () => {
    const m = yearStripModel({ options: opts, results: [ok("preview"), { state: "pending" }], who: "ご本人", noneDepletion: undefined, stale: false });
    expect(m.done).toBe(1);
    expect(m.total).toBe(6);
    expect(m.tone).toBe("wait");
    expect(m.summary).toBe("年ごとの結果を計算しています（1/6年）");
    expect(m.cells[0]!.provisional).toBe(true);
    expect(m.cells.slice(1).every((c) => c.state === "pending")).toBe(true);
  });

  it("帯の部品: マスは年・年齢・結果の印（足りる ✓／不足 ▲と不足の始まる年。色だけに頼らない）。選んだ年は aria-checked、← → で動かせる並び", () => {
    const m = yearStripModel({ options: opts, results: [ok(), short(2050), { state: "pending" }, ok(), ok(), ok()], who: "ご本人", noneDepletion: null, stale: false });
    const html = renderToString(h(YearStrip, { model: m, selected: 2028, onSelect: noop, play: null, onPlay: noop, onPause: noop, onStop: noop }));
    expect(html).toContain('role="radiogroup"');
    expect(html.match(/role="radio"/g)).toHaveLength(6);
    expect(html).toMatch(/aria-checked="true"[^>]*data-year-cell="2028"/);
    expect(html).toMatch(/data-year-cell="2027" data-state="ok"[^>]*>.*?✓/);
    expect(html).toMatch(/data-year-cell="2028" data-state="short"[^>]*>.*?▲2050/);
    expect(html).toMatch(/data-year-cell="2029" data-state="pending"/);
    expect(html).toContain("41歳");
    expect(html).toContain("▶ 1年ずつ見せる");
    expect(html).not.toContain("<select");
    // 見せている途中は一時停止と止める。一時停止中は続ける
    const playing = renderToString(h(YearStrip, { model: m, selected: 2028, onSelect: noop, play: "playing", onPlay: noop, onPause: noop, onStop: noop }));
    expect(playing).toContain("一時停止");
    expect(playing).toContain("止める");
    const paused = renderToString(h(YearStrip, { model: m, selected: 2028, onSelect: noop, play: "paused", onPlay: noop, onPause: noop, onStop: noop }));
    expect(paused).toContain("▶ 続ける");
  });

  it("本物のエンジン: 帯のマスの結果は、その年に起きた想定の計算で資産が尽きる年と一致する", async () => {
    const wh = fromRequest(modelHousehold("salariedCoupleTwoKids"));
    const sc = scenarios(wh).find((s) => s.key === "death:self")!;
    const options = yearOptions(wh.request, sc.member).slice(0, 4);
    const host = countingHost();
    const timers: (() => void)[] = [];
    const sweep = new YearSweep({ host, session: realEngine().engine.createSession(realEngine().packs), onChange: noop, setTimer: (fn) => void timers.push(fn) });
    const years = displayYears(wh.request);
    const list = YearSweep.prepare(options.map((o) => ({ year: o.value, request: scenarioRequest(wh, sc, o.value) })));
    sweep.want(list, (r) => depletionYear(r.table, years), options[0]!.value);
    // 先出し（画面の側のエンジン）: 選んだ年に近い年から1年ずつ（ここでは4年とも先出しの範囲）
    while (timers.length > 0) timers.shift()!();
    expect(list.every((p) => sweep.outcome(p.key).state === "ready")).toBe(true);
    // 正の計算（本体）で確かめて差し替える
    for (let i = 0; i < 200 && !sweep.settled(); i++) {
      while (timers.length > 0) timers.shift()!();
      await new Promise((r) => setTimeout(r, 0));
    }
    expect(sweep.settled()).toBe(true);
    for (const [i, p] of list.entries()) {
      const o = sweep.outcome(p.key);
      const direct = depletionYear(preview(scenarioRequest(wh, sc, options[i]!.value)).table, years);
      expect(o).toEqual({ state: "ready", depletion: direct, source: "canonical" });
    }
    expect(sweep.mismatches).toBe(0);
    // 同じ内容でもう一度（タブを開き直したとき）: 計算しない
    const calls = host.calls;
    sweep.want(YearSweep.prepare(options.map((o) => ({ year: o.value, request: scenarioRequest(wh, sc, o.value) }))), (r) => depletionYear(r.table, years));
    for (let i = 0; i < 5; i++) {
      while (timers.length > 0) timers.shift()!();
      await new Promise((r) => setTimeout(r, 0));
    }
    expect(host.calls).toBe(calls);
    expect(list.every((p) => sweep.outcome(p.key).state === "ready")).toBe(true);
  });

  it("画面の側の先出しは、選んだ年に近い数年だけ（1年ずつ間をあけて）。残りの年は本体の正の計算で出す", async () => {
    const wh = fromRequest(modelHousehold("salariedCoupleTwoKids"));
    const sc = scenarios(wh).find((s) => s.key === "disability:self")!;
    const options = yearOptions(wh.request, sc.member).slice(0, 8);
    const host = countingHost();
    const timers: (() => void)[] = [];
    const sweep = new YearSweep({ host, session: realEngine().engine.createSession(realEngine().packs), onChange: noop, setTimer: (fn) => void timers.push(fn), previewWindow: 3 });
    const years = displayYears(wh.request);
    const list = YearSweep.prepare(options.map((o) => ({ year: o.value, request: scenarioRequest(wh, sc, o.value) })));
    const focus = options[4]!.value;
    sweep.want(list, (r) => depletionYear(r.table, years), focus);
    while (timers.length > 0) timers.shift()!();
    const ready = list.filter((p) => sweep.outcome(p.key).state === "ready").map((p) => p.year);
    expect(ready.sort()).toEqual([focus - 1, focus, focus + 1]);
    expect(host.calls).toBe(0);
    for (let i = 0; i < 200 && !sweep.settled(); i++) {
      while (timers.length > 0) timers.shift()!();
      await new Promise((r) => setTimeout(r, 0));
    }
    expect(sweep.settled()).toBe(true);
    expect(host.slots).toBe(8);
  });

  it("要求の指紋: 同じ文字列は同じ、1文字違えば違う", () => {
    expect(fingerprint('{"a":1}')).toBe(fingerprint('{"a":1}'));
    expect(fingerprint('{"a":1}')).not.toBe(fingerprint('{"a":2}'));
  });
});

describe("万一のときのタブを開き直したとき（計算の結果をアプリの側で持ち続ける）", () => {
  it("同じ世帯の中身なら、2回目に開いたときは計算せず、結果がすぐある", async () => {
    const wh = fromRequest(modelHousehold("salariedCoupleTwoKids"));
    const sc = scenarios(wh)[0]!;
    const self = roles(wh.request).find((r) => r.key === "self")!.member;
    const requests = (): Record<string, EngineRequest> => ({ none: baseRequest(wh.request), "prot:0": protectionRequest(wh, self.id), sc: scenarioRequest(wh, sc, 2030) });
    const host = countingHost();
    const engine = new ContingencyEngine({ host, web: realEngine().engine, packs: realEngine().packs });
    // 1回目に開く: 画面の側で先に出し、本体で確かめる
    await engine.chart.set(requests());
    expect(engine.chart.settled()).toBe(true);
    const calls = host.calls;
    expect(calls).toBeGreaterThan(0);
    // タブを切り替えて戻る（画面は外れても、計算の入れ物は App が持ち続ける）: 同じ要求を置き直す
    const before = engine.chart.timings.length;
    const pending = engine.chart.set(requests());
    // 置いた直後に、もう結果がある（「計算しています」を出さない）
    for (const id of ["none", "prot:0", "sc"]) expect(engine.chart.view(id).result).not.toBeNull();
    await pending;
    expect(host.calls).toBe(calls);
    expect(engine.chart.timings.length).toBe(before);
  });

  it("グラフの枠は見通しと同じ二本立て（DualEngine）: 画面の側の先出しのあと、本体の正の計算で置き換える", async () => {
    const host = countingHost();
    const engine = new ContingencyEngine({ host, web: realEngine().engine, packs: realEngine().packs });
    expect(engine.chart).toBeInstanceOf(DualEngine);
    const wh = fromRequest(modelHousehold("salariedCoupleTwoKids"));
    const p = engine.chart.set({ none: baseRequest(wh.request) });
    expect(engine.chart.view("none").source).toBe("preview");
    await p;
    expect(engine.chart.view("none").source).toBe("canonical");
  });
});

describe("グラフを小窓で表示", () => {
  it("小窓: 初めは窓の右下（右と下の端から少し余白）。窓の中に収め、最小の大きさを守る。中のグラフは枠の高さに合わせる", () => {
    for (const [vw, vh] of [[1280, 800], [1920, 1080], [2560, 1440]] as const) {
      const r = defaultPipRect(vw, vh);
      expect(vw - (r.x + r.w)).toBe(PIP_MARGIN);
      expect(vh - (r.y + r.h)).toBe(PIP_MARGIN);
      expect(r.x + r.w).toBeLessThanOrEqual(vw);
      expect(r.y + r.h).toBeLessThanOrEqual(vh);
      expect(clampPipRect(r, vw, vh)).toEqual(r);
    }
    // 窓の外へ動かした・小さくしすぎた
    expect(clampPipRect({ x: 1500, y: -40, w: 100, h: 50 }, 1280, 800)).toEqual({ x: 1280 - PIP_MIN.w, y: 0, w: PIP_MIN.w, h: PIP_MIN.h });
    // 窓より大きくはしない
    expect(clampPipRect({ x: 0, y: 0, w: 3000, h: 3000 }, 1280, 800)).toEqual({ x: 0, y: 0, w: 1264, h: 784 });
    expect(pipChartHeight(500, 16, 92)).toBe(408);
    expect(pipChartHeight(150, 16, 92)).toBe(100);
  });

  it("小窓の伸縮: 左右の端で横・下の端で縦・下の角で両方。つかんだ端だけ動き、反対側は動かない", () => {
    const r = { x: 400, y: 100, w: 600, h: 400 };
    const vw = 1280;
    const vh = 800;
    // 右の端: 幅だけ変わる
    expect(resizePipRect(r, "e", 120, 50, vw, vh)).toEqual({ x: 400, y: 100, w: 720, h: 400 });
    // 左の端: 右の端（1000）を固定したまま左へ広げる
    expect(resizePipRect(r, "w", -150, 30, vw, vh)).toEqual({ x: 250, y: 100, w: 750, h: 400 });
    // 下の端: 高さだけ変わる
    expect(resizePipRect(r, "s", 80, 60, vw, vh)).toEqual({ x: 400, y: 100, w: 600, h: 460 });
    // 角: 両方
    expect(resizePipRect(r, "se", 40, 60, vw, vh)).toEqual({ x: 400, y: 100, w: 640, h: 460 });
    expect(resizePipRect(r, "sw", -40, 60, vw, vh)).toEqual({ x: 360, y: 100, w: 640, h: 460 });
  });

  it("小窓の伸縮: 最小の大きさを守り、窓の外にははみ出さない（文字が大きいと最小も大きい）", () => {
    const r = { x: 400, y: 100, w: 600, h: 400 };
    const vw = 1280;
    const vh = 800;
    // 縮めすぎ: 最小で止まる。左の端なら右の端は動かない
    expect(resizePipRect(r, "e", -500, 0, vw, vh)).toEqual({ x: 400, y: 100, w: PIP_MIN.w, h: 400 });
    expect(resizePipRect(r, "w", 500, 0, vw, vh)).toEqual({ x: 1000 - PIP_MIN.w, y: 100, w: PIP_MIN.w, h: 400 });
    expect(resizePipRect(r, "s", 0, -500, vw, vh)).toEqual({ x: 400, y: 100, w: 600, h: PIP_MIN.h });
    // 伸ばしすぎ: 窓の端で止まる
    expect(resizePipRect(r, "e", 2000, 0, vw, vh)).toEqual({ x: 400, y: 100, w: 880, h: 400 });
    expect(resizePipRect(r, "w", -2000, 0, vw, vh)).toEqual({ x: 0, y: 100, w: 1000, h: 400 });
    expect(resizePipRect(r, "s", 0, 2000, vw, vh)).toEqual({ x: 400, y: 100, w: 600, h: 700 });
    // 幅は窓 − 16px まで（左の端から広げても）
    expect(resizePipRect({ x: 200, y: 0, w: 1080, h: 400 }, "w", -1000, 0, vw, vh)).toEqual({ x: 16, y: 0, w: 1264, h: 400 });
    expect(resizePipRect({ x: 0, y: 0, w: 1200, h: 784 }, "se", 500, 500, vw, vh)).toEqual({ x: 0, y: 0, w: 1264, h: 784 });
    // 文字の大きさ 1.25 倍: 最小も 1.25 倍
    expect(resizePipRect(r, "se", -900, -900, vw, vh, 1.25)).toEqual({ x: 400, y: 100, w: PIP_MIN.w * 1.25, h: PIP_MIN.h * 1.25 });
    // どの端をどう動かしても、窓の内側・最小以上
    for (const edge of ["w", "e", "s", "sw", "se"] as const)
      for (const d of [-3000, -200, 0, 200, 3000]) {
        const o = resizePipRect(r, edge, d, d, vw, vh);
        expect(o.x).toBeGreaterThanOrEqual(0);
        expect(o.y).toBeGreaterThanOrEqual(0);
        expect(o.x + o.w).toBeLessThanOrEqual(vw);
        expect(o.y + o.h).toBeLessThanOrEqual(vh);
        expect(o.w).toBeGreaterThanOrEqual(PIP_MIN.w);
        expect(o.h).toBeGreaterThanOrEqual(PIP_MIN.h);
      }
  });

  it("小窓のキーボード操作: 矢印キーで移動、Shift＋矢印で大きさ。窓の内側に収める。ほかのキーは扱わない", () => {
    const r = { x: 400, y: 100, w: 600, h: 400 };
    const s = PIP_KEY_STEP;
    expect(keyPipRect(r, "ArrowLeft", false, 1280, 800)).toEqual({ ...r, x: 400 - s });
    expect(keyPipRect(r, "ArrowDown", false, 1280, 800)).toEqual({ ...r, y: 100 + s });
    expect(keyPipRect(r, "ArrowRight", true, 1280, 800)).toEqual({ ...r, w: 600 + s });
    expect(keyPipRect(r, "ArrowUp", true, 1280, 800)).toEqual({ ...r, h: 400 - s });
    expect(keyPipRect({ ...r, x: 0 }, "ArrowLeft", false, 1280, 800)).toEqual({ ...r, x: 0 });
    expect(keyPipRect(r, "ArrowRight", false, 1280, 800, 1.25)).toEqual({ ...r, x: 400 + s * 1.25 });
    expect(keyPipRect(r, "Enter", false, 1280, 800)).toBeNull();
  });

  it("グラフの右上のボタンはアイコンだけ（文字は出さない）。説明の札と読み上げは「グラフを浮かせて表示」。出している間は「浮かせたグラフを閉じる」", () => {
    closePip();
    const off = renderToString(h(PipButton, {}));
    expect(off).toContain(`aria-label="${PIP_LABEL.open}"`);
    expect(off).toContain(`data-tip="${PIP_LABEL.open}"`);
    // 開くときは小窓が開く共通の印（icons.tsx の PopIcon）。閉じるときの印とは別の形
    expect(off).toContain("data-pop-icon");
    expect(off).not.toContain("data-pip-icon");
    expect(off).toContain('aria-pressed="false"');
    // ボタンの中に文字を出さない（アイコンの SVG だけ）
    expect(off.replace(/<svg[\s\S]*<\/svg>/, "")).toMatch(/^<button[^>]*><\/button>$/);
    openPip();
    const on = renderToString(h(PipButton, {}));
    expect(on).toContain(`aria-label="${PIP_LABEL.close}"`);
    expect(on).toContain('data-pip-icon="back"');
    expect(on).not.toContain("data-pop-icon");
    expect(on).toContain('aria-pressed="true"');
    closePip();
  });

  it("小窓の帯の右端の閉じるボタンは、ほかの閉じると同じ「×」の字（元に戻す印は使わない）。読み上げと札は「小窓を閉じる」", () => {
    const x = renderToString(h(PipCloseButton, {}));
    expect(x).toMatch(/^<button[^>]*>×<\/button>$/);
    expect(x).toContain(`aria-label="${PIP_LABEL.close}"`);
    expect(x).toContain(`data-tip="${PIP_LABEL.close}"`);
    expect(x).toContain("data-pip-close");
    expect(x).not.toContain("data-pip-icon");
    expect(PIP_LABEL.close).toBe("浮かせたグラフを閉じる");
  });

  it("つかんで動かす帯（グラフの小窓と内訳の小窓で共通）: 矢印キーの向き・取っ手の印・読み上げの名前", () => {
    expect(arrowDelta("ArrowLeft")).toEqual([-1, 0]);
    expect(arrowDelta("ArrowDown")).toEqual([0, 1]);
    expect(arrowDelta("Enter")).toBeNull();
    expect(PIP_KEY_STEP).toBe(GRIP_KEY_STEP);
    // 取っ手の印は読み上げない（帯の名前で伝える）
    const mark = renderToString(h(GripMark, {}));
    expect(mark).toContain('aria-hidden="true"');
    expect(mark).toContain("⠿");
    expect(mark).toContain("移動");
    // 大きさを変えられる小窓（グラフ）は Shift＋矢印キーの説明つき。内訳の小窓は移動だけ
    expect(gripLabel(true)).toBe("浮かせた表示を動かす帯（ドラッグで移動。矢印キーで移動、Shift＋矢印キーで大きさを変える）");
    expect(gripLabel()).toBe("浮かせた表示を動かす帯（ドラッグで移動。矢印キーで移動）");
  });

  it("つかんで動かす帯: 窓の外に出ないよう端で止める（はみ出している向きへはそれ以上動かさない・戻す向きへは動かせる）", () => {
    const r = { left: 100, top: 50, width: 400, height: 300 };
    expect(clampShift(r, 30, 40, 1280, 800)).toEqual([30, 40]);
    // 左・上の端で止まる
    expect(clampShift(r, -500, -500, 1280, 800)).toEqual([-100, -50]);
    // 右・下の端で止まる
    expect(clampShift(r, 2000, 2000, 1280, 800)).toEqual([1280 - 500, 800 - 350]);
    // 窓より高い枠: 下へは動かさない・上へも（すでに上に出ていない分しか）動かさない
    expect(clampShift({ left: 0, top: 0, width: 300, height: 900 }, 0, 50, 1280, 800)).toEqual([0, 0]);
    // 左にはみ出している枠: さらに左へは動かさない、右へは動かせる
    expect(clampShift({ left: -20, top: 0, width: 300, height: 200 }, -10, 0, 1280, 800)).toEqual([0, 0]);
    expect(clampShift({ left: -20, top: 0, width: 300, height: 200 }, 15, 0, 1280, 800)).toEqual([15, 0]);
  });

  it("小窓のボタンはグラフの右上（凡例の行の右端）に1つだけ。見出しの段（切り替え・「順番に説明」・表示の設定）には置かない", () => {
    closePip();
    const card = renderToString(h(ResultCard, { model: pm, verdict: pm.result, provisional: false, mode: "assets", onMode: noop, explain: null, onExplain: noop, ageMark: null, pinnedYear: null, onSelectYear: noop, tools: h("button", { "data-settings-open": "" }, "表示の設定") }));
    const tools = card.slice(card.indexOf('class="cc-tools"'), card.indexOf("</div>", card.indexOf('class="cc-tools"')));
    expect(tools).toContain("data-settings-open");
    expect(tools).not.toContain("data-pip-toggle");
    expect(card.match(/data-pip-toggle=/g)?.length).toBe(1);
    // 凡例の行の中で、凡例の後ろ＝右端。グラフ（svg）より前
    const top = card.indexOf("data-chart-top");
    expect(top).toBeGreaterThan(card.indexOf('class="cc-tools"'));
    expect(card.indexOf("main-legend", top)).toBeGreaterThan(top);
    expect(card.indexOf('data-pip-toggle="open"')).toBeGreaterThan(card.indexOf("main-legend", top));
    expect(card.indexOf('data-pip-toggle="open"')).toBeLessThan(card.indexOf("<svg", card.indexOf("main-legend", top)));
    // 収支の推移でも同じ位置
    const flows = renderToString(h(ResultCard, { model: pm, verdict: pm.result, provisional: false, mode: "flows", onMode: noop, explain: null, onExplain: noop, ageMark: null, pinnedYear: null, onSelectYear: noop }));
    expect(flows.match(/data-pip-toggle=/g)?.length).toBe(1);
    expect(flows.indexOf('data-pip-toggle="open"')).toBeGreaterThan(flows.indexOf("data-chart-top"));
    // 万一のときの枠も、見出しの段には置かない（グラフが出たら凡例の行の右端。contingency.test.ts で確かめる）
    const wh = fromRequest(modelHousehold("salariedCoupleTwoKids"));
    const protection: ContingencyModel["protection"] = { status: "loading", charts: [], error: null, ms: 0 };
    const strip: YearStripModel = yearStripModel({ options: [{ value: 2030, age: 40 }], results: [{ state: "ready", depletion: null, source: "canonical" }], who: "ご本人", noneDepletion: null, stale: false });
    const sc = scenarios(wh).find((x) => x.key === "death:self")!;
    const model: ContingencyModel = { protection, scenarios: scenarioCards({ req: wh.request, scenarios: scenarios(wh), selected: sc.key, protection, grade: undefined }), selected: sc.key, year: 2030, strip, scenario: { status: "loading", model: null, error: null, stale: false } };
    const cg = renderToString(h(ContingencyChartCard, { model, mode: "assets", onMode: noop, pinnedYear: null, onPinYear: noop, onPick: noop }));
    expect(cg.slice(cg.indexOf('class="cc-tools"'), cg.indexOf("</div>", cg.indexOf('class="cc-tools"')))).not.toContain("data-pip-toggle");
  });

  it("小窓のボタンは凡例の最後の行と下の端をそろえる（全部のプランを重ねる表示では、見出しの下のプランのボタンの行に並ぶ。重ねる表示と同じ高さ）", () => {
    const css = readFileSync(join(import.meta.dirname, "../src/styles/app.css"), "utf8");
    const rule = /\.chart-top > \.pip-btn \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(rule).toContain("margin-left: auto");
    expect(rule).toContain("align-self: flex-end");
  });

  it("小窓の中のグラフには小窓のボタンを出さない（帯の「×」で閉じる）", () => {
    const html = renderToString(h(PipResult, { model: pm, provisional: false, mode: "assets", explain: null, ageMark: null, pinnedYear: null, onSelectYear: noop, height: 240 }));
    expect(html).not.toContain("data-pip-toggle");
    expect(html).not.toContain("data-chart-top");
  });

  it("小窓は出していないときは何も描かない（元のグラフの場所を覆わない）", () => {
    closePip();
    const draw = (height: number) => h(PipResult, { model: pm, provisional: false, mode: "assets", explain: null, ageMark: null, pinnedYear: null, onSelectYear: noop, height });
    expect(renderToString(h(ChartPip, { head: "見出し", extra: 92, children: draw }))).toBe("");
  });

  it("小窓の中のグラフは、元のグラフと同じ部品を決めた高さで描く", () => {
    const html = renderToString(h(PipResult, { model: pm, provisional: false, mode: "assets", explain: null, ageMark: null, pinnedYear: null, onSelectYear: noop, height: 240 }));
    expect(html).toContain('data-pip-chart="main"');
    expect(html).toContain('height="240"');
    expect(html).toContain("main-legend");
    expect(html).toContain("line-prop");
  });

  it("万一のときも同じ部品: 年ごとの帯（縮めた形）と、縮めたグラフ", () => {
    const wh = fromRequest(modelHousehold("salariedCoupleTwoKids"));
    const req = wh.request;
    const sc = scenarios(wh).find((s) => s.key === "death:self")!;
    const none = preview(baseRequest(req));
    const result = preview(scenarioRequest(wh, sc, 2030));
    const protection: ContingencyModel["protection"] = { status: "ready", charts: [], error: null, ms: 1 };
    const strip: YearStripModel = yearStripModel({ options: [{ value: 2030, age: 40 }], results: [{ state: "ready", depletion: null, source: "canonical" }], who: "ご本人", noneDepletion: null, stale: false });
    const model: ContingencyModel = {
      protection,
      scenarios: scenarioCards({ req, scenarios: scenarios(wh), selected: sc.key, protection, grade: undefined }),
      selected: sc.key,
      year: 2030,
      strip,
      scenario: { status: "ready", model: scenarioModel({ req, scenario: sc, year: 2030, result, none, targetAge: 95, choice: undefined }), error: null, stale: false },
    };
    const html = renderToString(
      h(PipContingency, { model, mode: "assets", pinnedYear: null, onPinYear: noop, onPick: noop, height: 200, strip: { selected: 2030, onSelect: noop, play: null, onPlay: noop, onPause: noop, onStop: noop } }),
    );
    expect(html).toContain('class="card ys compact"');
    expect(html).toContain('height="200"');
    expect(html).not.toContain('class="yc-a"');
  });

  it("表示の設定に「操作中はグラフを上に表示」は無い（付いてくるグラフはなくした）。保存した本文の dock は読み捨てる", () => {
    const html = renderToString(h(DisplaySettingsPanel, { value: DEFAULT_DISPLAY_SETTINGS, onChange: noop, onClose: noop, feeAvailable: true }));
    expect(html).not.toContain("操作中はグラフを上に表示");
    expect(html).not.toContain("data-dock-setting");
    expect(html).not.toContain("時点を並べる");
    expect(Object.keys(DEFAULT_DISPLAY_SETTINGS)).not.toContain("dock");
    const ws = { template: null, band: [], base: "current", selected: "current", shownItems: [] };
    const old = JSON.parse(bodyOf({ wh: demo.wh, workspace: ws, display: { result: DEFAULT_DISPLAY_SETTINGS, balance: DEFAULT_BALANCE_SETTINGS }, carry: EMPTY_CARRY })) as { display: { result: Record<string, unknown> } };
    old.display.result.dock = "small";
    expect(JSON.parse(bodyOf(fromBody(JSON.stringify(old)))).display.result.dock).toBeUndefined();
  });
});

describe("言葉の統一", () => {
  it("上のタブは「入力」「結果」「資産と負債」「収益不動産」「万一のとき」「提案書」（収益不動産は物件のある世帯だけ）", () => {
    expect(TABS.map((t) => t.label)).toEqual(["入力", "結果", "資産と負債", "収益不動産", "万一のとき", "提案書"]);
  });

  it("場面のカード: 不足がなければ「保障は足りています」。結果の行（最後まで足りる・○年に不足）は出さない。起きる年のプルダウンも無い", () => {
    const wh = fromRequest(modelHousehold("salariedCoupleTwoKids"));
    const scs = scenarios(wh);
    const chart = { key: "self", title: "", sub: "", years: [2030], ages: [40], axis: [{ label: "ご本人", ages: [40] }], need: [0], needWithAssets: [0], coverage: [0], maxShort: null, verdict: [{ text: "保障は足りています", strong: true }], reformFrom: null, insights: [] };
    const protection: ContingencyModel["protection"] = { status: "ready", charts: [chart], error: null, ms: 1 };
    const cards = scenarioCards({ req: wh.request, scenarios: scs, selected: scs[0]!.key, protection, grade: undefined });
    expect(cards.find((c) => c.key === "death:self")!.status).toBe("保障は足りています");
    expect(cards.every((c) => !("result" in c))).toBe(true);
    const strip = yearStripModel({ options: [], results: [], who: "", noneDepletion: null, stale: false });
    const html = renderToString(h(ScenarioBand, { model: { protection, scenarios: cards, selected: scs[0]!.key, year: 2030, strip, scenario: { status: "loading", model: null, error: null, stale: false } }, onSelect: noop }));
    expect(html).toContain("保障は足りています");
    expect(html).not.toContain("最後まで足りる");
    expect(html).not.toContain("p-amt");
    expect(html).not.toContain("<select");
  });

  /** 画面と帳票の元の文字列（文字列・テンプレート・JSX の文字。コメントは除く） */
  function visibleStrings(dir: string): { file: string; text: string }[] {
    const out: { file: string; text: string }[] = [];
    const walk = (d: string) => {
      for (const name of readdirSync(d)) {
        const p = join(d, name);
        if (statSync(p).isDirectory()) {
          if (name !== "node_modules" && name !== "generated") walk(p);
          continue;
        }
        if (!/\.(ts|tsx)$/.test(name)) continue;
        const src = ts.createSourceFile(p, readFileSync(p, "utf8"), ts.ScriptTarget.Latest, true, name.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
        const visit = (n: ts.Node) => {
          if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n) || ts.isJsxText(n)) out.push({ file: p, text: n.text });
          ts.forEachChild(n, visit);
        };
        visit(src);
      }
    };
    walk(dir);
    return out;
  }

  it("利用者に見える文字列に「万が一」「主画面」「万一の想定」「死亡保険金で足ります」が残っていない（画面・帳票）", () => {
    const strings = [...visibleStrings(join(import.meta.dirname, "../src")), ...visibleStrings(join(import.meta.dirname, "../../report/src"))];
    expect(strings.length).toBeGreaterThan(1000);
    const bad = strings.filter((s) => /万が一|主画面|万一の想定|死亡保険金で足ります|今の備えで足ります/.test(s.text));
    expect(bad.map((b) => `${b.file.replace(/^.*\/(app|report)\//, "$1/")}: ${b.text}`)).toEqual([]);
  });
});

void MainChart;
