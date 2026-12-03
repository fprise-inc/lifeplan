// 数の欄の2つの不具合（0275 の4・5）: 対策の数値の欄の Esc で打ちかけが入ってしまう、カンマを全部読み飛ばして「1,5」が 15 になる
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { REPO_DIR } from "../scripts/lib.ts";
import { draftKeys, parseManInput, parsePctInput } from "../src/workspace/plans/ItemControls.tsx";
import { normalizeNumberText, parseInteger, parseYen, rateFromPct, readYen } from "../src/workspace/input/units.ts";

describe("対策の数値の欄（万円・%）の Esc は、打ちかけを捨てる（0275 の4）", () => {
  /** 欄の DOM の代わり: blur を呼ぶと、欄に残っている文字（打ちかけ）で離れたときの処理が走る */
  const field = () => {
    const committed: string[] = [];
    const drafts: (string | null)[] = [];
    const keys = draftKeys({ cancelled: { current: false }, setDraft: (d) => drafts.push(d), commit: (t) => committed.push(t) });
    const blur = () => keys.onBlur("12");
    return { keys, blur, committed, drafts };
  };
  it("Esc: 欄を離れても、打った値を入れない（打ちかけを捨てる）", () => {
    const f = field();
    f.keys.onKeyDown("Escape", f.blur);
    expect(f.committed).toEqual([]);
    expect(f.drafts.at(-1)).toBeNull();
    // 次に入って打って離れたときは入れる（Esc の印は1回で消える）
    f.blur();
    expect(f.committed).toEqual(["12"]);
  });
  it("Enter・欄を離れる: 打った値を入れる", () => {
    const f = field();
    f.keys.onKeyDown("Enter", f.blur);
    expect(f.committed).toEqual(["12"]);
    f.blur();
    expect(f.committed).toEqual(["12", "12"]);
  });
  it("金額の欄と率の欄の両方がこの受け方を使う", () => {
    const src = readFileSync(join(REPO_DIR, "app", "src", "workspace", "plans", "ItemControls.tsx"), "utf8");
    expect(src.match(/const keys = draftKeys\(\{ cancelled, setDraft, commit \}\);/g)?.length).toBe(2);
    expect(src.match(/onBlur=\{\(e\) => keys\.onBlur\(\(e\.currentTarget as HTMLInputElement\)\.value\)\}/g)?.length).toBe(2);
  });
});

describe("数の欄のカンマは3桁区切りの位置のときだけ読み飛ばす（0275 の5）", () => {
  it("3桁区切りは読み飛ばす（全角の「，」・読点「、」も）", () => {
    expect(normalizeNumberText("1,200")).toBe("1200");
    expect(normalizeNumberText("1,234,567.5")).toBe("1234567.5");
    expect(normalizeNumberText("１，２００")).toBe("1200");
    expect(normalizeNumberText("1、200")).toBe("1200");
    expect(normalizeNumberText("¥4,500")).toBe("¥4500");
    expect(normalizeNumberText("1億2,000万")).toBe("1億2000万");
    expect(parseYen("1,200万", "yen")).toBe(12_000_000);
    expect(parseYen("1,234", "yen")).toBe(1234);
    expect(parseManInput("1,200")).toBe(12_000_000);
    expect(rateFromPct("1,000")).toBe("10");
    expect(parseInteger("1,000")).toBe(1000);
  });
  it("3桁区切りでないカンマは読めない値（「1,5」は 15% でなく、「12,5」は 125万円でない）", () => {
    expect(rateFromPct("1,5")).toBeNull();
    expect(rateFromPct("1，5")).toBeNull();
    expect(parsePctInput("1,5", undefined)).toEqual({ problem: "数字（%）で入れてください" });
    expect(parseManInput("12,5")).toBeNull();
    expect(parseManInput("12、5")).toBeNull();
    expect(parseYen("12,5", "man")).toBeNull();
    expect(readYen("12,5", "man").ok).toBe(false);
    expect(parseYen("1,2000", "yen")).toBeNull();
    expect(parseYen("1,200.5,0", "man")).toBeNull();
    expect(parseYen("1.234,5", "man")).toBeNull();
    expect(parseYen("12,", "man")).toBeNull();
    expect(parseYen(",5", "man")).toBeNull();
    expect(parseInteger("1,5")).toBeNull();
  });
});
