// 機能を有効にするコードを入れた後の保存（0261 の追記 2026-11-30・0110 の追記 2026-11-30）:
// コードはその場で保存するが、「合算BS を使う」の印は自動で保存しない。新しく使えるようになったときは下書きに印を付けるだけで、
// 下の「保存」で事務所の既定値に入る。知らせの文・保存していない変更の数え方・保存する中身・世帯に出すかは保存した値で決まること。
// 画面を操作して確かめる通しは test/walkthrough/office-feature-code.test.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { h } from "preact";
import { renderToString } from "preact-render-to-string";
import { describe, expect, it } from "vitest";
import { APP_DIR } from "../scripts/lib.ts";
import { COMBINED_BS_EXTENSION, OFFICIAL_EXTENSIONS } from "../src/workspace/extensions/official.ts";
import { activeExtensions } from "../src/workspace/extensions/run.ts";
import { codeAddedNotice, NO_FEATURES, type FeatureCodeView, type FeatureStatus } from "../src/workspace/office/featureCodes.ts";
import { LookPage } from "../src/workspace/office/LookPage.tsx";
import { OfficeSettingsPanel } from "../src/workspace/office/OfficeSettingsPanel.tsx";
import { draftOf, pageChanges, pagesText, settingsToSave } from "../src/workspace/office/pages.ts";
import { DEFAULT_OFFICE_SETTINGS } from "../src/workspace/office/settings.ts";
import { SAMPLE_SETS, shownSampleSets } from "../src/workspace/samples/sets.ts";
import { modelHousehold } from "./helpers.ts";

const code = (over: Partial<FeatureCodeView> = {}): FeatureCodeView => ({ ref: "r1", id: "0001", name: "見本 花子", features: ["combinedBs"], issued: "2026-11-01", expires: null, state: "active", daysLeft: null, notice: false, noticeSince: null, ...over });
const ON: FeatureStatus = { today: "2026-11-30", active: ["combinedBs"], codes: [code()], invalid: [] };
/** 前に入れたコードの期限が切れている（使えない）状態 */
const EXPIRED: FeatureStatus = { today: "2026-11-30", active: [], codes: [code({ ref: "r0", expires: "2026-10-31", state: "expired", daysLeft: -30, notice: true, noticeSince: "2026-11-01" })], invalid: [] };
const LABEL = "「合算BS（経営者個人と会社のバランスシート）を使う」";
const PRESS_SAVE = "下の「保存」を押すと使えるようになります。";

describe("コードを入れた後の知らせと、下書きに付ける印", () => {
  it("初めてコードを入れた: 印を下書きに付け、コードは保存したこと・次に「保存」を押すことを言い切る", () => {
    const n = codeAddedNotice({ from: "input", before: NO_FEATURES, after: ON, saved: false, draft: false });
    expect(n.mark).toBe(true);
    expect(n.text).toBe(`コードを入れました（コードは保存しました）。${LABEL}に印を付けました。${PRESS_SAVE}`);
    // 印まで保存したように読める前の言い方は使わない
    expect(n.text).not.toContain("保存は要りません");
  });

  it("AIからの候補のコードを入れたときも同じ（頭の言い方だけ違う）", () => {
    const n = codeAddedNotice({ from: "candidate", before: NO_FEATURES, after: ON, saved: false, draft: false });
    expect(n.mark).toBe(true);
    expect(n.text).toBe(`AIからの候補のコードを入れました（コードは保存しました）。${LABEL}に印を付けました。${PRESS_SAVE}`);
  });

  it("期限の切れたコードの後に入れ直した・印は前から保存してある: 印は変えず、もう使えると言う", () => {
    const n = codeAddedNotice({ from: "input", before: EXPIRED, after: ON, saved: true, draft: true });
    expect(n.mark).toBe(false);
    expect(n.text).toBe(`コードを入れました（コードは保存しました）。合算BS（経営者個人と会社のバランスシート）を使えます（${LABEL}の印は前から保存してあります）。`);
  });

  it("期限の切れたコードの後に入れ直した・印は保存していない: 新しく使えるようになったので、印を下書きに付ける", () => {
    const n = codeAddedNotice({ from: "input", before: EXPIRED, after: ON, saved: false, draft: false });
    expect(n.mark).toBe(true);
    expect(n.text).toContain(PRESS_SAVE);
  });

  it("使えている間に入れ直した（更新）: 外した印は勝手に付け直さず、使うときの手順を言う", () => {
    const n = codeAddedNotice({ from: "input", before: ON, after: ON, saved: false, draft: false });
    expect(n.mark).toBe(false);
    expect(n.text).toBe(`コードを入れました（コードは保存しました）。使うときは、上の区画の${LABEL}に印を付けて、下の「保存」を押してください。`);
  });

  it("印は下書きで付いていて、まだ保存していない: 付け直さず、「保存」を押すことを言う", () => {
    const n = codeAddedNotice({ from: "input", before: ON, after: ON, saved: false, draft: true });
    expect(n.mark).toBe(false);
    expect(n.text).toBe(`コードを入れました（コードは保存しました）。${LABEL}に印が付いています。${PRESS_SAVE}`);
  });

  it("入れても合算BS が使えない（ほかの機能だけのコードなど）: コードを保存したことだけ", () => {
    const n = codeAddedNotice({ from: "input", before: NO_FEATURES, after: NO_FEATURES, saved: false, draft: false });
    expect(n).toEqual({ mark: false, text: "コードを入れました（コードは保存しました）。" });
  });
});

describe("印は下書き: 保存していない変更として数え、「保存」で入る", () => {
  const base = draftOf(DEFAULT_OFFICE_SETTINGS, null);
  const marked = { ...base, s: { ...base.s, features: { ...base.s.features, combinedBs: true } } };

  it("印を下書きに付けると、事務所の見た目と機能の画面に保存していない変更が1か所（「保存」が押せる・閉じるときに確認が出る）", () => {
    const c = pageChanges(base, marked);
    expect(c.look).toBe(1);
    expect(pagesText(c)).toBe("事務所の見た目と機能（1か所）");
  });

  it("「保存」で書く中身に印が入る（下書きを捨てれば、保存してある値は印なしのまま）", () => {
    expect(settingsToSave(marked, "2026-11-30").features.combinedBs).toBe(true);
    expect(settingsToSave(base, "2026-11-30").features.combinedBs).toBe(false);
  });

  it("パネルは保存してある値から始まる: コードがあっても、保存していなければ印は外れていて、保存のボタンは押せない", () => {
    const html = renderToString(h(OfficeSettingsPanel, { value: DEFAULT_OFFICE_SETTINGS, onSave: async () => undefined, shared: false, onClose: () => undefined, features: ON, onAddCode: async () => ON }));
    const mark = /<input[^>]*data-office-feature="combinedBs"[^>]*>/.exec(html)?.[0] ?? "";
    expect(mark).not.toBe("");
    expect(mark).not.toContain("checked");
    expect(html).toMatch(/<button[^>]*disabled[^>]*data-office-settings-save/);
    expect(html).not.toContain("data-feature-mark-unsaved");
  });
});

describe("区画の中の「まだ保存していません」", () => {
  const look = (combinedBs: boolean, savedCombinedBs: boolean) => renderToString(h(LookPage, { brand: null, shared: false, features: ON, combinedBs, savedCombinedBs, onCombinedBs: () => undefined, openLast: true, onOpenLast: () => undefined, onAddCode: async () => ON }));

  it("下書きの印と保存した印が違うときだけ出す", () => {
    expect(look(true, false)).toContain("印はまだ保存していません。下の「保存」を押すと、役員として働く人のいる世帯に出ます。");
    expect(look(false, true)).toContain("印を外しましたが、まだ保存していません。下の「保存」を押すと、世帯に出なくなります。");
    expect(look(true, true)).not.toContain("data-feature-mark-unsaved");
    expect(look(false, false)).not.toContain("data-feature-mark-unsaved");
  });

  it("コードの区画の頭の文: コードはその場で保存、印は「保存」で保存（「保存は要りません」と書かない）", () => {
    const html = look(false, false);
    expect(html).toContain("コードは、入れる・外すとその場で保存します。機能の「使う」の印は、下の「保存」で保存します。");
    expect(html).not.toContain("保存は要りません");
    expect(html).not.toContain("保存のボタンは押さなくてかまいません");
  });
});

describe("合算BS・法人経営者の見本は、保存した印で出す", () => {
  const owner = modelHousehold("sampleOwnerCompany").input.household;
  const savedOff = DEFAULT_OFFICE_SETTINGS.features;
  const savedOn = { ...savedOff, combinedBs: true };
  const corp = (office: typeof savedOff) => shownSampleSets(SAMPLE_SETS, ON, office).some((set) => set.id === "official.corporateOwner");
  const combined = (office: typeof savedOff) => activeExtensions(OFFICIAL_EXTENSIONS, { features: ON, office, household: owner }).some((x) => x.manifest.id === COMBINED_BS_EXTENSION);

  it("コードを入れただけ（印を保存していない）では出ない。保存すると出る", () => {
    expect(corp(savedOff)).toBe(false);
    expect(combined(savedOff)).toBe(false);
    expect(corp(savedOn)).toBe(true);
    expect(combined(savedOn)).toBe(true);
  });

  it("アプリは、コードを入れたとき・AIからの候補を入れたときに事務所の既定値を書かない（印は下書きから「保存」で入る）", () => {
    const src = readFileSync(join(APP_DIR, "src", "workspace", "App.tsx"), "utf8");
    const block = (from: string, to: string) => src.slice(src.indexOf(from), src.indexOf(to, src.indexOf(from)));
    for (const b of [block("onAddCode={", "onRemoveCode={"), block("onDecideCandidate={", "/>")]) {
      expect(b.length).toBeGreaterThan(0);
      expect(b).not.toContain("putDefaults");
      expect(b).not.toContain("putOfficeSettings");
    }
  });
});
