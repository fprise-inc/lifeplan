// 画面の小さい不具合の直し（0282）:
// 1. 見本を開く途中で失敗しても、前に開いていた世帯をそのまま（保存の続く状態で）残す（読み込んでから離れる）
// 2. 対策「NISAの積立額（月）」の今の値は、今とこれからの期間の額（計算基準月より前に終わった期間の額を出さない・動かさない）
// 3. 保存していない世帯の保存の状態の文は、世帯の選択のメニューのボタンの文字（「この世帯を保存して使う」）で言う
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { EngineRequest } from "../src/engine/types.ts";
import { saveText } from "../src/workspace/header/status.ts";
import { applyLevers, readLevers } from "../src/workspace/levers.ts";
import { modelHousehold } from "./helpers.ts";

const APP = readFileSync(new URL("../src/workspace/App.tsx", import.meta.url), "utf8");
const PANEL = readFileSync(new URL("../src/workspace/store/HouseholdPanel.tsx", import.meta.url), "utf8");

/** App.tsx の中の1つの関数の本文（次の `const 名前 = useCallback(` まで） */
const fnBody = (start: string, next: string): string => {
  const a = APP.indexOf(start);
  const b = APP.indexOf(next, a + start.length);
  expect(a, start).toBeGreaterThan(-1);
  expect(b, next).toBeGreaterThan(a);
  return APP.slice(a, b);
};

describe("見本を開く途中で失敗したとき（0282 の1）", () => {
  const open = fnBody("const open = useCallback(", "const loadStored = useCallback(");
  const leave = open.indexOf('await leaveCurrent("switch")');
  const teardown = open.indexOf("storedRef.current = null");
  it("見本の中身を読み込み・プランを並べ終えてから、前の世帯を離れる（読み込みで失敗したら前の世帯は何も変わらない）", () => {
    expect(leave).toBeGreaterThan(-1);
    expect(teardown).toBeGreaterThan(leave);
    // 失敗しうる処理（本体から見本を読む・見本のプランと控えを並べる・見本が無い）は、どれも離れる前
    for (const s of ["host.openHousehold(id)", "await seedDemo(", "if (demo === undefined) return false", "if (self === undefined) return false", "if (o === null) return false"]) {
      const at = open.indexOf(s);
      expect(at, s).toBeGreaterThan(-1);
      expect(at, s).toBeLessThan(leave);
    }
    // 離れた後に、開けずに戻る道（return false）を置かない（前の世帯の保存を止めたまま残さない）
    expect(open.slice(teardown)).not.toContain("return false");
  });
  it("保存した世帯の本文が読めないときは、前に開いていた見本（まだ保存していない見本）の保存の状態を消さない", () => {
    const load = fnBody("const loadStored = useCallback(", "const openStored = useCallback(");
    const thrown = load.indexOf('throw new Error("E_BODY_SHAPE")');
    expect(thrown).toBeGreaterThan(-1);
    expect(load.indexOf("pendingSample.current = null")).toBeGreaterThan(thrown);
    expect(load.indexOf("setSamplePending(null)")).toBeGreaterThan(thrown);
  });
});

/** 給与の夫婦の見本（計算基準月 2026-10）のご本人の NISA の積立を、与えた期間に入れ替える */
const withNisa = (contributions: { from: string; to: string | null; monthly: number }[]): { req: EngineRequest; self: string } => {
  const req = modelHousehold("salariedCoupleTwoKids");
  const h = req.input.household;
  const self = h.members.find((m) => m.kind === "self")!.id;
  const a = (h.accounts ?? []).find((x) => x.kind === "nisa" && x.owner === self)!;
  a.contributions = contributions.map((c) => ({ from: { at: c.from }, to: c.to === null ? null : { at: c.to }, monthly: c.monthly }));
  return { req, self };
};
const nisaOf = (req: EngineRequest, self: string) => (req.input.household.accounts ?? []).find((x) => x.kind === "nisa" && x.owner === self)!.contributions ?? [];

describe("対策の NISA の積立額（0282 の2）", () => {
  it("計算基準月より前に終わった期間の額は出さず、今の期間の額を出す", () => {
    const { req, self } = withNisa([
      { from: "2024-01", to: "2026-03", monthly: 30_000 },
      { from: "2026-04", to: null, monthly: 10_000 },
    ]);
    expect(req.input.baseMonth).toBe("2026-10");
    expect(readLevers(req, self).nisaMonthly).toBe(10_000);
  });
  it("計算基準月の前月に終わった期間も過去。今の期間が無ければ、これから始まる最初の期間の額", () => {
    const { req, self } = withNisa([
      { from: "2024-01", to: "2026-09", monthly: 30_000 },
      { from: "2027-01", to: null, monthly: 50_000 },
    ]);
    expect(readLevers(req, self).nisaMonthly).toBe(50_000);
  });
  it("計算基準月の月に終わる期間は今の期間", () => {
    const { req, self } = withNisa([
      { from: "2024-01", to: "2026-10", monthly: 30_000 },
      { from: "2026-11", to: null, monthly: 50_000 },
    ]);
    expect(readLevers(req, self).nisaMonthly).toBe(30_000);
  });
  it("期間がどれも過去なら 0（今は積み立てていない）", () => {
    const { req, self } = withNisa([{ from: "2024-01", to: "2026-03", monthly: 30_000 }]);
    expect(readLevers(req, self).nisaMonthly).toBe(0);
  });
  it("額を動かすと、今とこれからの期間だけ同じだけ増減する（過去の期間の額はそのまま）", () => {
    const { req, self } = withNisa([
      { from: "2024-01", to: "2026-03", monthly: 30_000 },
      { from: "2026-04", to: "2030-12", monthly: 10_000 },
      { from: "2031-01", to: null, monthly: 20_000 },
    ]);
    const after = applyLevers(req, self, { nisaMonthly: 15_000 });
    expect(nisaOf(after, self).map((c) => c.monthly)).toEqual([30_000, 15_000, 25_000]);
    expect(readLevers(after, self).nisaMonthly).toBe(15_000);
  });
  it("期間がどれも過去のときに額を入れると、計算基準月からの積立を足す（過去の期間は変えない）", () => {
    const { req, self } = withNisa([{ from: "2024-01", to: "2026-03", monthly: 30_000 }]);
    const after = applyLevers(req, self, { nisaMonthly: 20_000 });
    expect(nisaOf(after, self)).toEqual([
      { from: { at: "2024-01" }, to: { at: "2026-03" }, monthly: 30_000 },
      { from: { at: "2026-10" }, to: null, monthly: 20_000 },
    ]);
    expect(readLevers(after, self).nisaMonthly).toBe(20_000);
    // 0 のままなら足さない
    expect(nisaOf(applyLevers(req, self, { nisaMonthly: 0 }), self)).toHaveLength(1);
  });
});

describe("保存していない世帯の保存の状態の文（0282 の3）", () => {
  it("ボタンの文字「この世帯を保存して使う」で言う（無いボタン「この世帯を保存」と言わない）", () => {
    const text = saveText(false, { kind: "idle" }, (c) => c).text;
    expect(text).toBe("見本・新しい世帯は、「この世帯を保存して使う」で保存できます");
    // 世帯の選択のメニューのボタンの文字と同じ
    expect(PANEL).toMatch(/data-save-current>\s*この世帯を保存して使う\s*</);
  });
});
