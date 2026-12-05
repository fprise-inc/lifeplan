// 版を下げたとき、新しい版で足した事務所の既定値の欄を黙って消さない（0279 の3）: この版が知らない欄は、読んでも保存のときにそのまま書き戻す
import { describe, expect, it } from "vitest";
import { DEFAULT_OFFICE_SETTINGS, OFFICE_SETTINGS_KEYS, readOfficeSettings, storedOfficeSettings, unknownOfficeFields, withOpenLast, type OfficeSettings } from "../src/workspace/office/settings.ts";

/** 新しい版（版 8）のアプリが書いた事務所の既定値（この版が知らない欄 futureField・futureList を持つ） */
const NEWER = { ...DEFAULT_OFFICE_SETTINGS, version: 8, inheritLikelihood: "uncertain", futureField: { a: 1 }, futureList: ["x"] };

describe("この版が知らない事務所の既定値の欄", () => {
  it("読んだ設定を直して保存しても、知らない欄は残る（版の番号はこの版の 7 で書く）", () => {
    const s = readOfficeSettings(NEWER);
    // 読んだ設定そのものには知らない欄は無い（これだけを保存すると消える）
    expect("futureField" in s).toBe(false);
    const extra = unknownOfficeFields(NEWER);
    expect(extra).toEqual({ futureField: { a: 1 }, futureList: ["x"] });
    const saved = storedOfficeSettings(withOpenLast(s, true), extra);
    expect(saved.futureField).toEqual({ a: 1 });
    expect(saved.futureList).toEqual(["x"]);
    expect(saved.openLast).toBe(true);
    expect(saved.inheritLikelihood).toBe("uncertain");
    // 古い版が書いたと分かるよう、版の番号はこの版の番号（新しい版は、読んだ欄の意味を版の番号で見分けられる）
    expect(saved.version).toBe(8);
    // もう一度読んで書いても同じ
    expect(storedOfficeSettings(readOfficeSettings(saved), unknownOfficeFields(saved))).toEqual(saved);
  });

  it("この版が知っている欄は、外したら外れたまま（知らない欄の扱いで戻らない）", () => {
    const withOpen = storedOfficeSettings(withOpenLast(readOfficeSettings(NEWER), true), unknownOfficeFields(NEWER));
    const off = storedOfficeSettings(withOpenLast(readOfficeSettings(withOpen), false), unknownOfficeFields(withOpen));
    expect("openLast" in off).toBe(false);
    expect(off.futureField).toEqual({ a: 1 });
  });

  it("標準に戻しても、知らない欄は残る（この版の画面には出ないので、この版では消せない）", () => {
    const saved = storedOfficeSettings(DEFAULT_OFFICE_SETTINGS, unknownOfficeFields(NEWER));
    expect(saved.futureField).toEqual({ a: 1 });
  });

  it("知っている欄の一覧は、設定の型の欄と同じ（欄を足したら一覧にも足す）", () => {
    const all: Required<OfficeSettings> = {
      ...DEFAULT_OFFICE_SETTINGS,
      realEstateValuation: {},
      assetReturns: {},
      assetMix: [],
      endAge: 90,
      living: undefined as unknown as Required<OfficeSettings>["living"],
      estimates: undefined as unknown as Required<OfficeSettings>["estimates"],
      hearingTemplates: [],
      hearingTopics: [],
      displayHistory: undefined as unknown as Required<OfficeSettings>["displayHistory"],
      display: undefined as unknown as Required<OfficeSettings>["display"],
      openLast: true,
      removedSamples: [],
      hiddenModes: [],
    };
    expect([...OFFICE_SETTINGS_KEYS].sort()).toEqual(Object.keys(all).sort());
    expect(unknownOfficeFields(all)).toEqual({});
    // 読めない値・オブジェクトでない値には、知らない欄は無い
    expect(unknownOfficeFields(null)).toEqual({});
    expect(unknownOfficeFields([1, 2])).toEqual({});
  });
});
