// 見本の帯の作り直しと、アプリの見本の削除・戻し方（0247 の 2026-12-03 の追記）:
// - 帯: 右上の ×（「閉じる」）で消し、見本を開くたびにまた出す。1行目は見本の名前の文だけ、2行目から説明。「最初の状態に戻す」は文の中のリンクで、
//   戻せる見本のときだけ出す（どこにあるかを括弧で添える）。ボタンは「この見本をもとに世帯を作る」。帯の「複製する」は無くした（一覧の行には残す）
// - アプリの見本の削除: 確認は「本当に削除してよろしいですか？」と「削除する」「やめる」。削除した見本は事務所の既定値の removedSamples に入り、
//   棚・起動のときの最初の見本から外れる（直した版も出さない）。「削除したファイナンシアの見本を戻す」で最初の状態で戻る
import { readFileSync } from "node:fs";
import { h } from "preact";
import { renderToString } from "preact-render-to-string";
import { describe, expect, it } from "vitest";
import type { StoredHousehold } from "../src/engine/host.ts";
import { NO_FEATURES } from "../src/workspace/office/featureCodes.ts";
import { DEFAULT_FEATURES, DEFAULT_OFFICE_SETTINGS, isRemovedSample, readOfficeSettings, readRemovedSamples, REMOVED_SAMPLES_MAX, withRemovedSample, withRestoredSamples } from "../src/workspace/office/settings.ts";
import { firstSampleId, FIRST_SAMPLE_ID, SAMPLE_SETS, shownSampleSets } from "../src/workspace/samples/sets.ts";
import { HouseholdPanel, type HouseholdPanelProps } from "../src/workspace/store/HouseholdPanel.tsx";
import { shelfItems, type ShelfSet } from "../src/workspace/store/numbering.ts";
import { REMOVE_SAMPLE_QUESTION, RemoveSampleConfirm, removeSampleNote, RESTORE_REMOVED_LABEL, SAMPLE_BAND_SAVED, SAMPLE_RESET_ELSEWHERE, SampleBand } from "../src/workspace/store/SampleDialogs.tsx";

const APP = readFileSync(new URL("../src/workspace/App.tsx", import.meta.url), "utf8");
const PANEL = readFileSync(new URL("../src/workspace/store/HouseholdPanel.tsx", import.meta.url), "utf8");

const BASIC = SAMPLE_SETS.find((s) => s.id === "official.basic") as ShelfSet;
const first = BASIC.samples[0]!;
const second = BASIC.samples[1]!;
const LONG = "社員15人の会社を経営する夫婦と子1人・50代（複製）";

const band = (over: Partial<Parameters<typeof SampleBand>[0]> = {}) =>
  renderToString(h(SampleBand, { id: "x", name: LONG, shape: "夫婦と子・50代", edited: false, saves: true, onReset: () => undefined, onCreate: () => undefined, onSetInitial: null, onClose: () => undefined, ...over }));

/** 帯の行（span.sample-band-line）の中の文字（タグを外す） */
const lines = (html: string) => [...html.matchAll(/<span class="sample-band-line"[^>]*>([\s\S]*?)<\/span>(?=<span class="sample-band-line"|<\/p>)/g)].map((m) => m[1]!.replace(/<[^>]+>/g, ""));

describe("見本の帯（2026-12-03 の利用者の判断）", () => {
  it("1行目は見本の名前の文だけ（名前が長くても）。2行目に、変えた内容が保存されることと、最初の状態に戻すリンクと、どこにもあるか", () => {
    const html = band();
    const ls = lines(html);
    expect(ls).toHaveLength(2);
    expect(ls[0]).toBe(`見本「${LONG}」（夫婦と子・50代・架空）を開いています。`);
    expect(ls[1]).toBe(`${SAMPLE_BAND_SAVED}元に戻したいときは、最初の状態に戻すを押してください${SAMPLE_RESET_ELSEWHERE}。`);
    expect(SAMPLE_BAND_SAVED).toBe("変更した内容は、この見本に保存されます。");
    expect(SAMPLE_RESET_ELSEWHERE).toBe("（世帯の一覧の「見本」のタブの「ほかの操作」にもあります）");
    // 「最初の状態に戻す」は文の中のリンク（押すと確認画面）
    expect(html).toMatch(/<button type="button" class="link-btn sample-band-link" data-band-reset="true">最初の状態に戻す<\/button>/);
    // 前の文は使わない
    expect(html).not.toContain("数字を変えると、変えた内容はこの見本に残ります");
  });

  it("最初の状態に戻せない見本（変わっていない・最初の状態が無い・保存の部品を使えない）には、戻す文とリンクを出さない", () => {
    const html = band({ onReset: null });
    expect(lines(html)).toEqual([`見本「${LONG}」（夫婦と子・50代・架空）を開いています。`, SAMPLE_BAND_SAVED]);
    expect(html).not.toContain("data-band-reset");
    expect(html).not.toContain("元に戻したいときは");
    expect(html).not.toContain(SAMPLE_RESET_ELSEWHERE);
  });

  it("閲覧だけなどで保存しない見本には、保存の文を出さない", () => {
    const html = band({ saves: false, onReset: null });
    expect(lines(html)).toEqual([`見本「${LONG}」（夫婦と子・50代・架空）を開いています。`]);
    expect(html).not.toContain(SAMPLE_BAND_SAVED);
  });

  it("右上の ×（読み上げは「閉じる」）。ボタンは「この見本をもとに世帯を作る」で、「顧客を作る」「複製する」は出さない", () => {
    const html = band();
    expect(html).toMatch(/<button type="button" class="x-btn sample-band-x" aria-label="閉じる" title="閉じる" data-sample-band-close="true">×<\/button>/);
    expect(html).toContain("この見本をもとに世帯を作る");
    expect(html).not.toContain("顧客を作る");
    expect(html).not.toContain("複製する");
    expect(html).not.toContain("data-band-copy");
    // 保存の部品を使えないときは作るボタンも出さない
    expect(band({ onCreate: null })).not.toContain("data-band-customer");
    // 自分で作った見本で変わっているときは「今の状態を最初の状態にする」
    expect(band({ onSetInitial: () => undefined })).toContain("data-band-set-initial");
    expect(band()).not.toContain("data-band-set-initial");
  });

  it("画面: × で閉じた帯は、見本を開くたびに（開き直し・別の見本）また出す。帯の「複製する」は無い", () => {
    expect(APP).toContain("const [sampleBandClosed, setSampleBandClosed] = useState(false);");
    expect(APP).toContain("{sampleItem !== null && opened !== null && host !== null && !sampleBandClosed ? (");
    expect(APP).toContain("onClose={() => setSampleBandClosed(true)}");
    // 見本・保存した世帯を開くときに通る install で戻す
    const install = APP.slice(APP.indexOf("const install = useCallback("), APP.indexOf("const install = useCallback(") + 800);
    expect(install).toContain("setSampleBandClosed(false);");
    expect(APP).not.toContain("data-band-copy");
    expect(APP).not.toContain("この見本をもとに顧客を作る");
    // 最初の状態に戻すリンクは、直した版を開いているときと、自分で作った見本で変わっているときだけ（今までのボタンと同じ条件・同じ確認画面）
    expect(APP).toMatch(/: editedOpen\s*\? \(\) => setSampleReset\(/);
    expect(APP).toMatch(/: ownChangedOpen && storedInfo !== null\s*\? \(\) => setSampleReset\(\{ item: \{ \.\.\.sampleItem, kind: "own", id: storedInfo\.id, changed: true \}/);
  });
});

/** 世帯の一覧の見本の棚の見本 */
const stored = (id: string, name: string, origin?: { set: string; id: string }): StoredHousehold => ({
  id,
  customerNo: "",
  summary: "本人",
  createdAt: "2026-11-20T00:00:00Z",
  updatedAt: "2026-11-25T00:00:00Z",
  updatedBy: null,
  openBy: [],
  forks: 0,
  sample: { name, traits: ["会社員"], family: 3, age: 4, ...(origin !== undefined ? { origin: { ...origin, rev: 1 }, changed: true } : {}) },
});

const SHOWN = shownSampleSets(SAMPLE_SETS, NO_FEATURES, DEFAULT_FEATURES);

describe("世帯の一覧の見本の行: アプリの見本の削除と戻し方（2026-12-03 の利用者の判断）", () => {
  const base: HouseholdPanelProps = {
    status: { state: "ready", firstRun: false, recoveryAcknowledged: true, recoveryVerifiedAt: null, lastOpened: null, deletionsPending: 0, deletionsCompleted: 0 },
    unavailable: null,
    error: null,
    list: [],
    currentId: null,
    categories: [],
    shelf: shelfItems(SHOWN, [stored("own-1", "研修用の見本")], SAMPLE_SETS),
    currentSample: null,
    currentShape: null,
    unsavedTitle: null,
    initialTab: "samples",
    onOpen: () => undefined,
    onCreate: () => undefined,
    onSaveCurrent: () => undefined,
    onRename: async () => null,
    onSetCategory: async () => null,
    onAssignSerial: async () => null,
    onMakeSample: async () => null,
    onSaveCategories: async () => null,
    onDelete: async () => null,
    onOpenSample: () => undefined,
    onCustomerFromSample: () => undefined,
    onCopySample: () => undefined,
    onUpdateSample: async () => null,
    onRemoveSample: async () => null,
    onRecovery: () => undefined,
    onClose: () => undefined,
  };
  const rowOf = (html: string, id: string) => {
    const i = html.indexOf(`data-sample-row="${id}"`);
    expect(i, id).toBeGreaterThan(-1);
    return html.slice(i, html.indexOf("</tr>", i));
  };

  it("アプリの見本の行の「ほかの操作」に「削除」。自分で作った見本の行には出さない（自分で作った見本は今までの削除）", () => {
    const html = renderToString(h(HouseholdPanel, base));
    const app = rowOf(html, first.id);
    expect(app).toMatch(new RegExp(`data-remove-sample="${first.id}">削除</button>`));
    // 複製するは一覧の行に残す
    expect(app).toContain(`data-copy-sample="${first.id}"`);
    expect(rowOf(html, "own-1")).not.toContain("data-remove-sample");
    // 渡さなければ出さない
    expect(renderToString(h(HouseholdPanel, { ...base, onRemoveSample: undefined }))).not.toContain("data-remove-sample");
  });

  it("行の操作の言葉は「この見本をもとに世帯を作る」「世帯を作る」（「顧客を作る」は残さない）", () => {
    const html = renderToString(h(HouseholdPanel, base));
    expect(rowOf(html, first.id)).toContain("この見本をもとに世帯を作る");
    expect(html).not.toContain("顧客を作る");
    expect(PANEL).not.toContain("この見本をもとに顧客を作る");
    expect(PANEL).toMatch(/data-customer-from-sample-go>\s*世帯を作る\s*</);
  });

  it("削除の確認は「本当に削除してよろしいですか？」と「削除する」「やめる」（名前を打たない）。直した版があれば変えた内容が消えることを添える", () => {
    expect(REMOVE_SAMPLE_QUESTION).toBe("本当に削除してよろしいですか？");
    const html = renderToString(h(RemoveSampleConfirm, { id: first.id, edited: false, busy: false, error: null, onRemove: () => undefined, onCancel: () => undefined }));
    expect(html).toContain(REMOVE_SAMPLE_QUESTION);
    expect(html).toMatch(/data-remove-sample-go="true">削除する<\/button>/);
    expect(html).toMatch(/data-remove-sample-cancel="true">やめる<\/button>/);
    expect(html).not.toContain("<input");
    expect(html).toContain(`「${RESTORE_REMOVED_LABEL}」で、最初の状態で戻せます`);
    expect(removeSampleNote(false)).not.toContain("変えた内容は消えます");
    expect(removeSampleNote(true)).toContain("変えた内容は消えます");
    // 画面: 行の確認から呼ぶ
    expect(PANEL).toContain("<RemoveSampleConfirm");
  });

  it("「削除したファイナンシアの見本を戻す」は、削除した見本があるときだけ出す", () => {
    expect(RESTORE_REMOVED_LABEL).toBe("削除したファイナンシアの見本を戻す");
    expect(renderToString(h(HouseholdPanel, base))).not.toContain("data-restore-removed");
    expect(renderToString(h(HouseholdPanel, { ...base, removedCount: 0, onRestoreRemoved: async () => null }))).not.toContain("data-restore-removed");
    const html = renderToString(h(HouseholdPanel, { ...base, removedCount: 2, onRestoreRemoved: async () => null }));
    expect(html).toContain(RESTORE_REMOVED_LABEL);
    expect(html).toContain("削除した2件を、最初の状態で一覧に戻します");
  });
});

describe("削除したアプリの見本の持ち方（事務所の既定値の removedSamples。形の版 7）", () => {
  it("削除すると足し、戻すと外す（残りが無ければ欄ごと外す）。同じ物は重ねない", () => {
    const a = withRemovedSample(DEFAULT_OFFICE_SETTINGS, "official.basic", first.id);
    expect(a.removedSamples).toEqual([{ set: "official.basic", id: first.id }]);
    expect(withRemovedSample(a, "official.basic", first.id)).toBe(a);
    const b = withRemovedSample(a, "official.corporateOwner", "sampleOwnerCompany");
    expect(isRemovedSample(b, "official.basic", first.id)).toBe(true);
    expect(isRemovedSample(b, "official.basic", second.id)).toBe(false);
    const c = withRestoredSamples(b, (r) => r.set === "official.basic");
    expect(c.removedSamples).toEqual([{ set: "official.corporateOwner", id: "sampleOwnerCompany" }]);
    expect("removedSamples" in withRestoredSamples(c, () => true)).toBe(false);
  });

  it("読む: 欄の無い前の版（形の版 6）は何も削除していない。読めない行・重なる行は捨てる。上限まで。書き戻して読み直しても同じ", () => {
    const v6 = { ...DEFAULT_OFFICE_SETTINGS, version: 6 };
    const s6 = readOfficeSettings(JSON.parse(JSON.stringify(v6)));
    expect(s6.version).toBe(7);
    expect(s6.removedSamples).toBeUndefined();
    expect(
      readRemovedSamples([{ set: "official.basic", id: first.id }, { set: "official.basic", id: first.id }, { set: "Official", id: "x" }, { set: "official.basic", id: "" }, { set: "official.basic" }, "x", null, { set: "official.basic", id: "a/b" }]),
    ).toEqual([{ set: "official.basic", id: first.id }]);
    expect(readRemovedSamples(Array.from({ length: REMOVED_SAMPLES_MAX + 5 }, (_, i) => ({ set: "official.basic", id: `s${i}` })))).toHaveLength(REMOVED_SAMPLES_MAX);
    const s = withRemovedSample(DEFAULT_OFFICE_SETTINGS, "official.basic", first.id);
    expect(readOfficeSettings(JSON.parse(JSON.stringify(s)))).toEqual(s);
  });

  it("棚: 削除した見本は出さず、その見本を直した版も（自分で作った見本の所にも）出さない。ほかの見本は今までどおり", () => {
    const removed = withRemovedSample(DEFAULT_OFFICE_SETTINGS, "official.basic", first.id);
    const sets = SHOWN.map((set) => ({ ...set, samples: set.samples.filter((d) => !isRemovedSample(removed, set.id, d.id)) }));
    const shelf = shelfItems(sets, [stored("e1", first.title, { set: "official.basic", id: first.id }), stored("e2", second.title, { set: "official.basic", id: second.id })], SAMPLE_SETS);
    expect(shelf.some((i) => i.id === first.id)).toBe(false);
    expect(shelf.some((i) => i.id === "e1")).toBe(false);
    expect(shelf.find((i) => i.id === second.id)?.edited?.id).toBe("e2");
    // 起動のときに開く見本: 最初の見本を削除していれば並びの次
    expect(first.id).toBe(FIRST_SAMPLE_ID);
    expect(firstSampleId(sets.flatMap((s) => s.samples))).toBe(second.id);
    expect(firstSampleId([])).toBeUndefined();
  });

  it("画面: 棚・起動のときの見本は削除した見本を外したセットから作る。削除は直した版を最初の状態に戻すと同じ消し方で消してから事務所の既定値に書く。見本が無ければ世帯の一覧を出す", () => {
    expect(APP).toContain("households.includes(d) && !isRemovedSample(officeSettings, set.id, d.id)");
    const remove = APP.slice(APP.indexOf("const removeAppSample = async"), APP.indexOf("const restoreRemovedSamples = async"));
    expect(remove).toContain("await host.store.sampleReset(editedId);");
    expect(remove.indexOf("sampleReset(editedId)")).toBeLessThan(remove.indexOf("putDefaults(storedOfficeSettings(next"));
    expect(remove).toContain("withRemovedSample(officeSettingsRef.current, item.group, item.id)");
    expect(APP).toContain('if (pick.kind === "closed" || (pick.kind === "sample" && id === undefined)) {');
    // 事務所の既定値のパネルで保存しても、削除した見本は今の値を残す
    expect(APP).toContain("const removedNow = officeSettingsRef.current.removedSamples;");
  });
});
