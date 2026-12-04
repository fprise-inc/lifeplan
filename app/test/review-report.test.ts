// 前回の面談からの変化（0286）: 提案書のタブで控えを選び、前回の控えの現状と今の現状を比較した章を作る。
// 控えの選び方・入力の変化の書き方（呼び名を使わない）・計算の要求・帯にプランが無いときの前回からの変化だけの資料・画面の区画と入口
import { describe, expect, it } from "vitest";
import { h } from "preact";
import { renderToString } from "preact-render-to-string";
import type { PreviewResult } from "../src/engine/types.ts";
import { demoHousehold } from "../src/workspace/catalog.ts";
import { fromRequest, type WorkingHousehold } from "../src/workspace/input/household.ts";
import { CURRENT } from "../src/workspace/plans/band.ts";
import { buildCatalog } from "../src/workspace/plans/items.ts";
import { applyValues, savePlan, effectiveValues } from "../src/workspace/plans/plans.ts";
import { planLetters } from "../src/workspace/plans/band.ts";
import { DEFAULT_CHAPTERS, isReviewOnly, planReport, REVIEW_TITLE, reportInput, reviewRequests, type ReportChoice } from "../src/workspace/report/assemble.ts";
import { defaultReviewSnapshot, reviewChangeRows, type ReviewChoice } from "../src/workspace/report/review.ts";
import { E_REPORT_REVIEW_COMPUTE, reportErrorText, ReviewSettings } from "../src/workspace/report/ReportTab.tsx";
import { makeSnapshot, type Snapshot } from "../src/workspace/snapshots/snapshots.ts";
import { Review } from "../src/workspace/tools/FpTools.tsx";
import { roles } from "../src/workspace/roles.ts";
import { modelHousehold, preview } from "./helpers.ts";

const NOW = "2026-10-18T10:00:00.000Z";

async function open() {
  const req = modelHousehold("salariedCoupleTwoKids");
  const self = roles(req).find((r) => r.key === "self")!.member;
  const demo = demoHousehold("salariedCoupleTwoKids") ?? null;
  let wh: WorkingHousehold = fromRequest(req, { memo: ["MEMO-MARK-review"] });
  const cat = buildCatalog(wh, self.id, demo);
  const living = cat.byKey.get("lever:livingMonthly")!.read(wh) as number;
  // 前回: 生活費が月2万円多かった。控えは1年前の面談の日に作った
  const prevWh: WorkingHousehold = { ...wh, request: applyValues(wh, { "lever:livingMonthly": living + 20000 }, cat) };
  const old = await makeSnapshot({ wh: prevWh, drafts: {}, draft: { trigger: "pdf", memo: "提案書（20ページ）", plan: null }, appVersion: "test", now: new Date("2025-10-12T15:00:00"), id: "snap-old" });
  // 今日の面談の前に残した控え（今と同じ）
  const todays = await makeSnapshot({ wh, drafts: {}, draft: { trigger: "manual", memo: "見直しの面談の前", plan: null }, appVersion: "test", now: new Date("2026-10-18T09:00:00"), id: "snap-today" });
  // 呼び名（FP だけが付ける）。お客さまに渡す資料には使わない
  wh = { ...wh, snapshots: [old, todays], labelsByMember: { [self.id]: "NICK-MARK" } };
  const b = savePlan(wh, cat, { name: "生活費の見直し", base: null, values: { "lever:livingMonthly": living - 20000 }, now: NOW });
  wh = b.wh;
  const letters = planLetters(wh.proposals);
  const ctx = { wh, catalog: cat, valuesOf: (pid: string) => (pid === CURRENT ? {} : effectiveValues(wh, pid)), letterOf: (pid: string) => letters.get(pid) ?? { letter: "?", name: "" } };
  return { wh, cat, ctx, b: b.id, old, todays, living };
}

const run = (plan: ReturnType<typeof planReport>): Record<string, PreviewResult> => Object.fromEntries(Object.entries(plan.requests).map(([k, r]) => [k, preview(r)]));

const reviewOf = (snap: Snapshot, wh: WorkingHousehold, over: Partial<ReviewChoice> = {}): ReviewChoice => ({
  snapshot: snap,
  changes: reviewChangeRows(snap, wh).map((r) => ({ ...r, comment: "" })),
  headline: "",
  message: "",
  ...over,
});

describe("比較する控えと入力の変化", async () => {
  const o = await open();

  it("既定は今日より前の控えのうちいちばん新しいもの。今日の控えしか無ければそれ。無ければ null", () => {
    expect(defaultReviewSnapshot(o.wh.snapshots ?? [], "2026-10-18")?.id).toBe("snap-old");
    expect(defaultReviewSnapshot([o.todays], "2026-10-18")?.id).toBe("snap-today");
    expect(defaultReviewSnapshot([], "2026-10-18")).toBeNull();
  });

  it("入力の変化は面談の準備と同じ読み方で、入力項目の名前を添える。呼び名は使わない", () => {
    const rows = reviewChangeRows(o.old, o.wh);
    const living = rows.find((r) => r.label.includes("生活費"));
    expect(living).toBeDefined();
    expect(living!.group).not.toBe("");
    expect(living!.before).not.toBe(living!.after);
    expect(JSON.stringify(rows)).not.toContain("NICK-MARK");
    expect(reviewChangeRows(o.todays, o.wh)).toEqual([]);
  });

  it("足した物・外した物は「なし → あり」「あり → なし」と書く", () => {
    const prev = { ...o.wh, request: structuredClone(o.wh.request) };
    const accounts = prev.request.input.household.accounts ?? [];
    const acc = accounts.find((a) => a.kind === "nisa")!;
    prev.request.input.household.accounts = accounts.filter((a) => a !== acc);
    const snap = { ...o.old, inputs: { ...o.old.inputs, request: prev.request } };
    const added = reviewChangeRows(snap, o.wh).find((r) => r.key === `add:${acc.id}`);
    expect(added).toMatchObject({ before: "なし", after: "あり" });
  });
});

describe("提案書の材料", async () => {
  const o = await open();
  const base = (over: Partial<ReportChoice> = {}): ReportChoice => ({ proposal: o.b, compare: [CURRENT, o.b], base: CURRENT, chapters: DEFAULT_CHAPTERS, targetAge: 90, issuedOn: "2026-10-18", preparedBy: "", ...over });

  it("章の一覧の既定に入り、控えを選ぶと前回の控えの計算と夫婦の必要保障額の計算を足す", () => {
    expect(DEFAULT_CHAPTERS).toContain("review");
    const plan = planReport(o.ctx, base({ review: reviewOf(o.old, o.wh) }));
    expect(Object.keys(plan.requests)).toEqual(expect.arrayContaining(["reviewPrevious", "reviewProtectionPrevious", "reviewProtectionNow"]));
    expect(plan.requests.reviewPrevious!.input.household.livingExpenses).toEqual(o.old.inputs.request.input.household.livingExpenses);
    expect(plan.requests.reviewProtectionNow?.input.protection?.members?.length).toBe(2);
    // 控えを選ばない・章を外すと計算しない
    expect(Object.keys(planReport(o.ctx, base()).requests).some((k) => k.startsWith("review"))).toBe(false);
    expect(Object.keys(planReport(o.ctx, base({ chapters: DEFAULT_CHAPTERS.filter((c) => c !== "review"), review: reviewOf(o.old, o.wh) })).requests).some((k) => k.startsWith("review"))).toBe(false);
  });

  it("帳票の入力: 前回の日・主な数字・FP のひとことと一言。FP だけの文（メモ・呼び名）は入らない", () => {
    const rows = reviewOf(o.old, o.wh).changes.map((c, i) => (i === 0 ? { ...c, comment: " 外食を減らしました " } : c));
    const plan = planReport(o.ctx, base({ review: reviewOf(o.old, o.wh, { changes: rows, message: "1年後にまた見直しましょう。" }) }));
    const input = reportInput(plan.bundle(run(plan)));
    const r = input.review!;
    expect(r.previousOn).toBe("2025-10-12");
    expect(r.metrics.map((m) => m.key)).toEqual(["target", "peak", "retiredMin", "depletion", "protection:self"]);
    const t = r.metrics.find((m) => m.key === "target")!;
    // 前回は生活費が多かったので、今回の方が多い
    expect(t.diff).toBeGreaterThan(0);
    expect(r.changes[0]!.comment).toBe("外食を減らしました");
    expect(r.message).toBe("1年後にまた見直しましょう。");
    expect(input.chapters?.[1]).toBe("review");
    expect(input.document.title).toBe("ライフプランのご提案");
    const text = JSON.stringify(input);
    expect(text).not.toContain("MEMO-MARK");
    expect(text).not.toContain("NICK-MARK");
  });

  it("前回の面談からの変化だけ（外せない章のほか）なら、帯にプランが無くても作れ、表紙の題が変わる", () => {
    const only = base({ proposal: CURRENT, compare: [CURRENT], chapters: ["cover", "review", "assumptions"], review: reviewOf(o.old, o.wh) });
    expect(isReviewOnly(only)).toBe(true);
    const plan = planReport(o.ctx, only);
    const input = reportInput(plan.bundle(run(plan)));
    expect(input.document.title).toBe(REVIEW_TITLE);
    expect(input.chapters).toEqual(["cover", "review", "assumptions"]);
    // 控えが無い・ほかの章もあるときは、これまでどおり提案のプランが要る
    expect(() => planReport(o.ctx, { ...only, review: null })).toThrow("E_REPORT_NO_PROPOSAL");
    expect(() => planReport(o.ctx, { ...only, chapters: ["cover", "review", "assumptions", "summary"] })).toThrow("E_REPORT_NO_PROPOSAL");
  });

  it("前回の控えが計算できないときの文", () => {
    expect(reportErrorText(E_REPORT_REVIEW_COMPUTE)).toContain("別の控えを選ぶか");
  });

  it("前回の控えの要求は、今の版で外した前提を外したもの（面談の準備と同じ）", () => {
    const r = reviewRequests(o.wh, o.old);
    expect(r.previous.input.baseMonth).toBe(o.old.inputs.request.input.baseMonth);
    expect(r.protection).not.toBeNull();
  });
});

describe("画面", async () => {
  const o = await open();
  const noop = () => undefined;
  const props = (over: Partial<Parameters<typeof ReviewSettings>[0]> = {}) => ({
    snaps: [o.todays, o.old],
    snap: o.old,
    onSnap: noop,
    rows: reviewChangeRows(o.old, o.wh),
    off: new Set<string>(),
    onOff: noop,
    comments: {},
    onComment: noop,
    headline: "",
    onHeadline: noop,
    autoHeadline: null,
    message: "",
    onMessage: noop,
    on: true,
    noPlan: false,
    only: false,
    onOnly: noop,
    onAll: noop,
    ...over,
  });

  it("提案書の設定の区画: 比較する控え・前回からの変化だけにするボタン・表紙の一言・載せる入力の変化とひとこと・担当FPから", () => {
    const html = renderToString(h(ReviewSettings, props()));
    for (const s of ["前回の面談からの変化", "比較する控え", "前回の面談からの変化だけの資料にする", "表紙の一言", "載せる入力の変化（", "ひとこと（任意）", "担当FPから", "保存しません"]) expect(html).toContain(s);
    expect(html).toContain('value="snap-old"');
  });

  it("控えが無いときは案内だけ。章の印を外しているときは載らないと出す", () => {
    expect(renderToString(h(ReviewSettings, props({ snaps: [], snap: null })))).toContain("控えがまだありません");
    expect(renderToString(h(ReviewSettings, props({ on: false })))).toContain("載りません");
    expect(renderToString(h(ReviewSettings, props({ noPlan: true })))).not.toContain("だけの資料にする");
  });

  it("面談の準備の「前回から変わったこと」から資料にできる", () => {
    const html = renderToString(h(Review, { wh: o.wh, result: null, onOpen: noop, atAge: 90, onReviewReport: noop, onClose: noop }));
    expect(html).toContain("お客さまに渡す資料にする");
    expect(renderToString(h(Review, { wh: o.wh, result: null, onOpen: noop, atAge: 90, onClose: noop }))).not.toContain("お客さまに渡す資料にする");
  });

  it("前回から変わったことの比較する控えも、既定は今日より前のいちばん新しい控え（面談の前に残した今日の控えは今と同じなので選ばない）", () => {
    const html = renderToString(h(Review, { wh: o.wh, result: null, onOpen: noop, atAge: 90, onReviewReport: noop, onClose: noop, today: "2026-10-18" }));
    expect(html).toMatch(/<select[^>]*data-fp-review-select[^>]*>/);
    expect(html).toContain('<option selected value="snap-old">');
    expect(html).not.toContain('<option selected value="snap-today">');
  });
});
