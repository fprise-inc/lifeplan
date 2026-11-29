// 子ども・教育の学校の行の欄の並び（0217 の追記 2026-11-29）: 学校名（と学部・学科）は幅いっぱいの1行で、学校の行のいちばん上
// （大学などの行は「大学・短大・専門学校」の次）。給食費（公立の小学校・中学校だけ）は欄の並びの最後。公立・私立・学校名の有無で、
// ほかの欄の並びが変わらない
import { h } from "preact";
import { renderToString } from "preact-render-to-string";
import { describe, expect, it } from "vitest";
import type { EducationStage, Goal } from "../src/engine/types.ts";
import { withRefreshedEstimates } from "../src/workspace/input/estimates.ts";
import type { GroupDef } from "../src/workspace/input/form.ts";
import { blankHousehold, mutate, type WorkingHousehold } from "../src/workspace/input/household.ts";
import { InputPanel } from "../src/workspace/input/InputPanel.tsx";
import { addChildWithEducation, addMember } from "../src/workspace/input/stages/family.ts";
import { buildStage } from "../src/workspace/input/stages/index.ts";

const seq = () => {
  let n = 0;
  return () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
};
const noop = () => undefined;
const goalOf = (wh: WorkingHousehold): Goal => (wh.request.input.household.goals ?? []).find((g) => g.kind === "education")!;
const stageIndex = (wh: WorkingHousehold, st: string) => goalOf(wh).education!.stages.findIndex((s) => s.stage === st);
const rowOf = (wh: WorkingHousehold, st: string): GroupDef => {
  const g = goalOf(wh);
  const row = buildStage("education", wh)
    .sections.flatMap((s) => s.groups)
    .find((x) => x.key === `edu/${g.id}/stage/${stageIndex(wh, st)}`);
  if (row === undefined) throw new Error(`no row ${st}`);
  return row;
};
/** 行の欄のキーの末尾（edu/<目標>/stage/<i>/ の後ろ。大学などの種類は higher） */
const keysOf = (wh: WorkingHousehold, st: string) => rowOf(wh, st).fields.map((f) => f.key.replace(/^edu\/[^/]+\/(stage\/\d+\/)?/, ""));
const setStage = (wh: WorkingHousehold, st: string, f: (s: EducationStage) => void) =>
  withRefreshedEstimates(mutate(wh, (hh) => f((hh.goals ?? []).find((g) => g.kind === "education")!.education!.stages.find((s) => s.stage === st)!)));
/** 行の「公立・私立」の欄で選ぶ（画面と同じ書き方。推定のままの進路は、選ぶと確定になる） */
const setSector = (wh: WorkingHousehold, st: string, v: string | null): WorkingHousehold => {
  const f = rowOf(wh, st).fields.find((x) => x.key.endsWith("/sectorAll")) ?? rowOf(wh, st).fields.find((x) => x.key.endsWith("/sector"))!;
  return withRefreshedEstimates(f.set(wh, v));
};
const panel = (wh: WorkingHousehold) => renderToString(h(InputPanel, { wh, itemId: "education", level: "detail", onLevel: noop, onSave: noop, onClose: noop }));

/** 本人40歳・配偶者・子1人（生年月 birth）。計算基準月 base */
function fresh(base: string, birth: string): WorkingHousehold {
  const id = seq();
  let wh = blankHousehold(base, id);
  wh = mutate(wh, (hh) => void (hh.members[0]!.birth.birthYearMonth = "1986-06"));
  wh = withRefreshedEstimates(addMember(wh, "spouse", id));
  wh = withRefreshedEstimates(addChildWithEducation(wh, id));
  return withRefreshedEstimates(mutate(wh, (hh) => void (hh.members.find((m) => m.kind === "child")!.birth.birthYearMonth = birth)));
}

// 境目: 計算基準月が年度の終わり（1〜3月）とふつうの月、子の誕生月が早生まれ（1〜3月）と4月
const CASES = [
  { base: "2026-10", birth: "2016-05", what: "基準月10月・5月生まれ" },
  { base: "2027-03", birth: "2016-04", what: "基準月3月（年度の終わり）・4月生まれ" },
  { base: "2027-01", birth: "2017-03", what: "基準月1月・早生まれ（3月）" },
];

describe("学校名は学校の行のいちばん上に幅いっぱいの1行", () => {
  for (const c of CASES) {
    it(`小学校・中学校・高校は学校名が先頭、大学は「大学・短大・専門学校」の次（${c.what}）`, () => {
      const wh = fresh(c.base, c.birth);
      for (const st of ["elementary", "juniorHigh", "highSchool"]) {
        if (stageIndex(wh, st) < 0) continue;
        const row = rowOf(wh, st);
        expect(row.fields[0]!.key.endsWith("/school"), st).toBe(true);
        expect(row.fields[0]!.wide, st).toBe(true);
        // 幅いっぱいの欄は学校名だけ（ほかの欄は格子の1マス）
        expect(row.fields.filter((f) => f.wide === true).map((f) => f.label), st).toEqual(["学校名"]);
      }
      const uni = rowOf(wh, "university");
      expect(uni.fields[0]!.key).toBe(`edu/${goalOf(wh).id}/higher`);
      expect(uni.fields[1]!.key.endsWith("/school")).toBe(true);
      expect(uni.fields[1]!.wide).toBe(true);
    });
  }

  it("詳細の画面で、学校名の欄に幅いっぱいの印（fld-wide）が付く", () => {
    const wh = fresh("2026-10", "2016-05");
    const html = panel(wh);
    const wide = [...html.matchAll(/<div class="fld[^"]*fld-wide[^"]*" data-field="([^"]+)"/g)].map((m) => m[1]!);
    expect(wide.length).toBeGreaterThan(0);
    expect(wide.every((k) => k.endsWith("/school"))).toBe(true);
  });
});

describe("公立・私立・学校名の有無で、ほかの欄の並びが変わらない（給食費は最後）", () => {
  for (const st of ["elementary", "juniorHigh"]) {
    for (const c of CASES) {
      it(`${st}: 公立（空欄・入れた値）は給食費が最後、私立・国立は給食費だけが無い（${c.what}）`, () => {
        const wh = fresh(c.base, c.birth);
        if (stageIndex(wh, st) < 0) return;
        // 空欄（省略）は公立
        const blank = setSector(wh, st, null);
        expect(goalOf(blank).education!.stages[stageIndex(blank, st)]!.sector).toBeUndefined();
        const pub = setSector(wh, st, "public");
        const priv = setSector(wh, st, "private");
        expect(goalOf(priv).education!.stages[stageIndex(priv, st)]!.sector).toBe("private");
        const nat = setSector(wh, st, "national");
        const kBlank = keysOf(blank, st);
        expect(kBlank.at(-1)).toBe("lunch");
        expect(keysOf(pub, st)).toEqual(kBlank);
        const withoutLunch = kBlank.filter((k) => k !== "lunch");
        expect(keysOf(priv, st)).toEqual(withoutLunch);
        expect(keysOf(nat, st)).toEqual(withoutLunch);
      });
    }
  }

  it("学校名を選んでも（学校未定→学校）、欄の並びは同じ", () => {
    const wh = fresh("2026-10", "2013-05");
    expect(stageIndex(wh, "juniorHigh")).toBeGreaterThanOrEqual(0);
    const before = keysOf(wh, "juniorHigh");
    const picked = setStage(wh, "juniorHigh", (s) => void (s.school = { school: "C000000000001" } as unknown as EducationStage["school"]));
    expect(keysOf(picked, "juniorHigh")).toEqual(before);
  });

  it("高校の公立・私立の切り替えで、欄の並びは同じ（給食費は出ない）", () => {
    const wh = fresh("2026-10", "2016-05");
    const pub = keysOf(setSector(wh, "highSchool", "public"), "highSchool");
    const priv = keysOf(setSector(wh, "highSchool", "private"), "highSchool");
    expect(pub).toEqual(priv);
    expect(pub).not.toContain("lunch");
  });
});
