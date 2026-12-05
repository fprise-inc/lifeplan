// 顧客番号の区分と通し番号・見本の棚（0033・0247）: 一覧の探し方・絞り込み、見本のセットと見出し・名前で探す、世帯の一覧の画面（初めの「区分を使いますか？」・区分を使わない形）
import { h } from "preact";
import { renderToString } from "preact-render-to-string";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { StoredHousehold } from "../src/engine/host.ts";
import { DEMO_HOUSEHOLDS } from "../src/workspace/catalog.ts";
import { CATEGORY_LATER, CATEGORY_NAME_NOTE, CategoryEditor, HouseholdPanel, NO_MOVE_DEST, STORE_MESSAGES, copyRequest, defaultCategory, FICTIONAL_CONFIRM, type HouseholdPanelProps } from "../src/workspace/store/HouseholdPanel.tsx";
import { FIRST_SAMPLE_ID, firstSampleId, SAMPLE_SETS, shownSampleSets } from "../src/workspace/samples/sets.ts";
import { NO_FEATURES } from "../src/workspace/office/featureCodes.ts";
import { DEFAULT_FEATURES } from "../src/workspace/office/settings.ts";
import { CATEGORY_MOVE_QUESTION, categoryChangeText, categoryRemovalConfirm, categoryText, DEFAULT_CATEGORIES, DEFAULT_SERIAL_MODE, editorSerialMode, filterCustomers, SERIAL_MODE_LATER, SERIAL_MODES, serialModeName, serialModeOf, filterShelf, guessShape, matchesNumber, matchesSampleName, NO_CATEGORY, OWN_GROUP, ownSampleHeading, reservedSampleNames, sampleNameKey, SAMPLE_TRAITS, shapeText, shelfItems, shelfSections, type ShelfSet } from "../src/workspace/store/numbering.ts";
import { modelHousehold } from "./helpers.ts";
import { CLOSED_TITLE } from "../src/workspace/store/closing.ts";

const row = (customerNo: string, label: Partial<StoredHousehold> = {}): StoredHousehold => ({ id: customerNo, customerNo, summary: "本人", createdAt: "2026-10-21T00:00:00Z", updatedAt: "2026-10-21T00:00:00Z", updatedBy: null, openBy: [], forks: 0, ...label });
const list = [
  row("A0042", { category: "A", serial: 42 }),
  row("A0042-1", { category: "A", serial: 42, branch: "1" }),
  row("C0042-C", { category: "C", serial: 42, branch: "C" }),
  row("B0420", { category: "B", serial: 420 }),
  // 今までの「PCの接頭辞＋連番」の番号（接頭辞 Z と A。番号の中身の欄が無いので区分なしの自由な番号）
  row("Z0042"),
  { ...row("A0043"), id: "old-a" },
  row("K-2019-42", { category: "A" }),
];
const nos = (q: string, cat = "") => filterCustomers(list, q, cat).map((h) => h.customerNo);
const CATS = [...DEFAULT_CATEGORIES];
/** コードの無いとき（はじめて使う人）に出すセット: ファイナンシアの見本だけ（法人経営者の見本はコードで出す。0247 の7） */
const SHOWN = shownSampleSets(SAMPLE_SETS, NO_FEATURES, DEFAULT_FEATURES);
const SHOWN_DEMOS = SHOWN.flatMap((set) => set.samples);

describe("一覧で番号を探す", () => {
  it("数字だけなら通し番号で（0042 でも 42 でも。枝番の世帯も出す）。自由な番号は番号の一部で", () => {
    expect(nos("42")).toEqual(["A0042", "A0042-1", "C0042-C", "Z0042", "K-2019-42"]);
    expect(nos("0042")).toEqual(["A0042", "A0042-1", "C0042-C", "Z0042"]);
    expect(nos("420")).toEqual(["B0420"]);
  });
  it("区分の記号つき（大文字・小文字を問わない）は区分と通し番号で。枝番まで入れればその世帯だけ", () => {
    expect(nos("A42")).toEqual(["A0042", "A0042-1"]);
    expect(nos("a0042-1")).toEqual(["A0042-1"]);
    expect(nos("c42-c")).toEqual(["C0042-C"]);
    expect(nos("k-2019")).toEqual(["K-2019-42"]);
    expect(nos("")).toHaveLength(list.length);
  });
  it("区分で絞り込む（区分なしも選べる）", () => {
    expect(nos("", "A")).toEqual(["A0042", "A0042-1", "K-2019-42"]);
    expect(nos("", NO_CATEGORY)).toEqual(["Z0042", "A0043"]);
    expect(nos("42", "C")).toEqual(["C0042-C"]);
    expect(matchesNumber(row("A0007", { category: "A", serial: 7 }), "7")).toBe(true);
  });
  it("今までの PC の接頭辞の番号（A0043 など）は、区分 A の体系の番号と取り違えない", () => {
    // 区分 A で絞り込んでも出ない（区分なし）。記号つきで探すと、区分 A の 43 番ではなく番号の一部で探す
    expect(nos("", "A")).not.toContain("A0043");
    expect(nos("A43")).toEqual([]);
    expect(nos("A0043")).toEqual(["A0043"]);
    // 数字だけで探すと、番号の一部で出る（通し番号は持たない）
    expect(nos("43")).toEqual(["A0043"]);
  });
  it("区分を使わない番号（0042）も数字だけで探せる", () => {
    const plain = [row("0042", { serial: 42 }), row("0042-1", { serial: 42, branch: "1" }), row("0420", { serial: 420 }), row("A0042")];
    const f = (q: string) => filterCustomers(plain, q, "").map((h) => h.customerNo);
    expect(f("42")).toEqual(["0042", "0042-1", "A0042"]);
    expect(f("0042")).toEqual(["0042", "0042-1", "A0042"]);
    expect(f("420")).toEqual(["0420"]);
  });
  it("区分の表示", () => {
    expect(categoryText(CATS, "A")).toBe("A 顧問契約");
    expect(categoryText(CATS, "Z")).toBe("Z");
    expect(categoryText(CATS, undefined)).toBe("区分なし");
    // 既定の区分は新規（C。前の名前は「見込み客」。面談でお客さまの前に映ることがあるので売る側の言葉を避けた。0033 の追記 2026-12-04）。無ければ最初の区分、区分を使わないときは無し
    expect(CATS.map((c) => `${c.code} ${c.name}`)).toEqual(["A 顧問契約", "B 単発相談", "C 新規"]);
    expect(defaultCategory(CATS)).toBe("C");
    expect(defaultCategory([{ code: "K", name: "顧問" }])).toBe("K");
    expect(defaultCategory([])).toBeUndefined();
    // 開発中に保存した M・T・P の区分もそのまま使える（C が無ければ最初の区分）
    expect(defaultCategory([{ code: "M", name: "顧問契約" }, { code: "T", name: "単発相談" }, { code: "P", name: "見込み客" }])).toBe("M");
  });
});

describe("区分ごとの通し番号と前の番号（0284）", () => {
  // 区分ごとに1から: A0001・C0001・B0001。C0042 を A へ移して A0015（前の番号 C0042）、さらに C へ戻して C0043（前の番号 C0042・A0015）
  const per = [
    row("A0001", { category: "A", serial: 1 }),
    row("C0001", { category: "C", serial: 1 }),
    row("B0001", { category: "B", serial: 1 }),
    { ...row("A0015", { category: "A", serial: 15, formerNos: ["C0042"] }), id: "moved" },
    { ...row("C0043", { category: "C", serial: 43, formerNos: ["C0042-1", "A0016"] }), id: "back" },
    row("K-2019-42", { category: "A", formerNos: ["0042"] }),
  ];
  const found = (q: string, cat = "") => filterCustomers(per, q, cat).map((h) => h.customerNo);
  it("数字だけは、どの区分の同じ通し番号も出す（前の番号を含む）", () => {
    // 自由な番号（K-2019-42）は番号の一部で探す（今まで通り）
    expect(found("1")).toEqual(["A0001", "C0001", "B0001", "K-2019-42"]);
    expect(found("0001")).toEqual(["A0001", "C0001", "B0001"]);
    expect(found("42")).toEqual(["A0015", "C0043", "K-2019-42"]);
    expect(found("16")).toEqual(["C0043"]);
  });
  it("記号つきはその区分の番号だけ（前の番号も同じ決まり）。番号の一部でも前の番号で探せる", () => {
    expect(found("A1")).toEqual(["A0001"]);
    expect(found("c42")).toEqual(["A0015", "C0043"]);
    expect(found("C0042-1")).toEqual(["C0043"]);
    expect(found("a16")).toEqual(["C0043"]);
    expect(found("A42")).toEqual([]);
    expect(found("2019")).toEqual(["K-2019-42"]);
    // 区分の絞り込みは今の区分で
    expect(found("42", "A")).toEqual(["A0015", "K-2019-42"]);
  });
  it("「区分を変える」の欄の一文: 区分ごとなら新しい番号と前の番号で探せること。見込みが無ければ「新しい番号になります」", () => {
    const h = row("C0042", { category: "C", serial: 42 });
    expect(categoryChangeText(h, "A", "perCategory", { A: "A0015", C: "C0043" })).toBe("番号が C0042 から A0015 に変わります。前の番号でも探せます。");
    expect(categoryChangeText(h, "A", "perCategory", {})).toBe("新しい番号になります。前の番号でも探せます。");
    expect(categoryChangeText(h, "C", "perCategory", { C: "C0043" })).toBe("今と同じ区分です（番号は変わりません）");
    expect(categoryChangeText(h, "A", "shared", undefined)).toBe("記号だけが変わり、通し番号はそのままです");
    expect(categoryChangeText(h, "A", undefined, undefined)).toBe("記号だけが変わり、通し番号はそのままです");
    expect(categoryChangeText(row("K-1", { category: "C" }), "A", "perCategory", { A: "A0015" })).toBe("自由な番号は番号を変えず、区分だけを持ちます");
  });
  it("初めの「区分を使いますか？」の「使う」: 同じ画面で振り方を選べる（既定は区分ごとに1から・上に並べる）。どちらの選択肢の下にも違いの説明を常に出す", () => {
    // 初めの「使う」は振り方を渡さない（区分がまだ無いので既定を選んでおく。0284 の追記）
    const html = renderToString(h(CategoryEditor, { categories: [], inUse: new Set<string>(), initial: CATS.map((c) => ({ code: c.code, name: c.name })), saveLabel: "この区分で始める", onSave: async () => null, onClose: () => undefined }));
    expect(html).toContain("data-serial-mode");
    expect(html).toContain("通し番号の振り方");
    for (const m of SERIAL_MODES) {
      expect(html).toContain(m.label);
      expect(html).toContain(`data-serial-mode-note="${m.mode}"`);
      expect(html).toContain(m.note);
    }
    // 並べて読みやすい呼び名。既定を上に
    expect(SERIAL_MODES.map((m) => m.label)).toEqual(["区分ごとに1から通し番号を付ける", "区分をまたいで通し番号を付ける"]);
    expect(SERIAL_MODES.map((m) => m.mode)).toEqual(["perCategory", "shared"]);
    expect(SERIAL_MODES[0]?.mode).toBe(DEFAULT_SERIAL_MODE);
    expect(SERIAL_MODES[0]?.note).toBe("区分ごとに1から振ります（例 A0001・B0001・C0001）。区分を変えると、その区分の次の番号に変わります（C0042 → A0015。前の番号でも探せます）。");
    expect(SERIAL_MODES[1]?.note).toBe("区分に関係なく順に振ります（例 A0001・C0002・B0003）。区分を変えても数字はそのままです（C0042 → A0042）。");
    // 既定でなくなったので「これまでの形」とは書かない。前の呼び名も使わない
    expect(html).not.toContain("これまでの形");
    expect(html).not.toContain("全体で通し番号");
    // 選んでいる方だけの1文は出さない（違いはどちらの説明にも常に出ている）
    expect(html).not.toContain("区分を変えた世帯は");
    expect(html).toMatch(/checked[^>]*data-serial-mode-option="perCategory"|data-serial-mode-option="perCategory"[^>]*checked/);
    expect(html).not.toMatch(/checked[^>]*data-serial-mode-option="shared"|data-serial-mode-option="shared"[^>]*checked/);
    expect(html.indexOf('data-serial-mode-option="perCategory"')).toBeLessThan(html.indexOf('data-serial-mode-option="shared"'));
    // 初めの選択では「振り方を変えても…」は出さない
    expect(html).not.toContain(SERIAL_MODE_LATER);
    expect(html).not.toContain("data-serial-mode-later");
    // 区分の名前が出る場面の注意は、初めの選択でも出す
    expect(html).toContain("data-category-name-note");
    expect(html).toContain(CATEGORY_NAME_NOTE);
  });
  it("区分の設定の画面: 今の振り方を選んだ状態で出し、途中で変えても付いた番号は変わらないと書く。区分が無ければ振り方を出さない", () => {
    const html = renderToString(h(CategoryEditor, { categories: CATS, inUse: new Set(["A"]), serialMode: "perCategory", onSave: async () => null, onClose: () => undefined }));
    expect(html).toMatch(/checked[^>]*data-serial-mode-option="perCategory"|data-serial-mode-option="perCategory"[^>]*checked/);
    expect(html).toContain(SERIAL_MODE_LATER);
    expect(html).toContain("data-serial-mode-later");
    expect(html).toContain(CATEGORY_NAME_NOTE);
    // 注意は、画面の題名ではなく、どんなときに出る画面かで言う（2026-12-04）
    expect(CATEGORY_NAME_NOTE).toContain("どの世帯も開いていないときの画面（世帯を閉じた後や、起動した直後）");
    expect(CATEGORY_NAME_NOTE).not.toContain(`「${CLOSED_TITLE}」`);
    expect(CATEGORY_NAME_NOTE).toContain("「世帯を選ぶ」の一覧");
    expect(CATEGORY_NAME_NOTE).toContain("見られても困らない名前");
    // 選んでいない方（区分をまたいで通し番号）の説明も出ている
    for (const m of SERIAL_MODES) expect(html).toContain(m.note);
    expect(renderToString(h(CategoryEditor, { categories: [], inUse: new Set<string>(), onSave: async () => null, onClose: () => undefined }))).not.toContain("data-serial-mode");
  });
  it("既定の区分ごとに1からは新しく区分を使い始めるときだけ。すでに番号を振っている事務所（振り方の欄の無い古いデータ・名簿）は区分をまたいで通し番号のまま（0284 の追記）", () => {
    expect(DEFAULT_SERIAL_MODE).toBe("perCategory");
    // 区分の一覧の命令の答えに振り方の欄が無い（古いデータ・区分をまたいで通し番号）ときは shared として読む
    expect(serialModeOf({})).toBe("shared");
    expect(serialModeOf({ serialMode: undefined })).toBe("shared");
    expect(serialModeOf({ serialMode: "perCategory" })).toBe("perCategory");
    // 区分がまだ無い（初めの「使う」・区分を使っていなかった事務所が区分を設定し始める）ときは既定。区分を使わない形の振り方（shared）が渡っても既定
    expect(editorSerialMode([], undefined)).toBe("perCategory");
    expect(editorSerialMode([], "shared")).toBe("perCategory");
    // 区分を使っている事務所は今の振り方のまま（欄が無ければ区分をまたいで通し番号）
    expect(editorSerialMode(CATS, undefined)).toBe("shared");
    expect(editorSerialMode(CATS, "shared")).toBe("shared");
    expect(editorSerialMode(CATS, "perCategory")).toBe("perCategory");
    // 区分の設定の画面: 古いデータの事務所（振り方の欄が無い）は区分をまたいで通し番号を選んだ状態で出す
    const old = renderToString(h(CategoryEditor, { categories: CATS, inUse: new Set(["A"]), onSave: async () => null, onClose: () => undefined }));
    expect(old).toMatch(/checked[^>]*data-serial-mode-option="shared"|data-serial-mode-option="shared"[^>]*checked/);
    expect(old).not.toMatch(/checked[^>]*data-serial-mode-option="perCategory"|data-serial-mode-option="perCategory"[^>]*checked/);
    // 区分を使っていなかった事務所が区分を設定し始める: 区分なしの番号に「区分を変える」で区分を付けると、既定の区分ごとでは番号が変わる
    const start = renderToString(h(CategoryEditor, { categories: [], inUse: new Set<string>(), serialMode: "shared", onSave: async () => null, onClose: () => undefined }));
    expect(start).toContain("区分を使わずに付けた番号（0042 など）は区分なしのまま残ります。");
    expect(start).toContain("（区分ごとに通し番号のときは、その区分の次の番号に変わります。前の番号でも探せます）");
    expect(start).not.toContain("通し番号は変わりません");
    // 短い呼び名
    expect(serialModeName("perCategory")).toBe("区分ごとに通し番号");
    expect(serialModeName("shared")).toBe("区分をまたいで通し番号");
    expect(serialModeName(undefined)).toBe("区分をまたいで通し番号");
  });
  it("世帯の一覧: 前の番号を番号の下に出す。区分ごとのときは新しく作るの説明と区分の欄に振り方を書く", () => {
    const base = { status: { state: "ready" as const, firstRun: false, recoveryAcknowledged: true, recoveryVerifiedAt: null, lastOpened: null, deletionsPending: 0, deletionsCompleted: 0 }, unavailable: null, error: null, currentId: null, categories: CATS, shelf: [], currentSample: null, currentShape: null, unsavedTitle: null, onOpen: () => undefined, onCreate: () => undefined, onSaveCurrent: () => undefined, onRename: async () => null, onSetCategory: async () => null, onAssignSerial: async () => null, onMakeSample: async () => null, onSaveCategories: async () => null, onDelete: async () => null, onOpenSample: () => undefined, onCustomerFromSample: () => undefined, onCopySample: () => undefined, onUpdateSample: async () => null, onRecovery: () => undefined, onClose: () => undefined };
    const html = renderToString(h(HouseholdPanel, { ...base, list: per, serialMode: "perCategory", nextNumbers: { A: "A0017" } }));
    expect(html).toContain('data-household-former="C0042-1 A0016"');
    expect(html).toContain("前の番号 C0042-1・A0016");
    expect(html).toContain("（例 C0042。区分ごとに通し番号）");
    expect(html).toContain("（区分ごとに通し番号）");
    const shared = renderToString(h(HouseholdPanel, { ...base, list: per.slice(0, 3) }));
    expect(shared).not.toContain("data-household-former");
    expect(shared).toContain("（区分をまたいで通し番号）");
    expect(shared).toContain("（例 C0042。区分をまたいで通し番号）。区分を変えても数字はそのままです。");
    // 振り方の呼び名は選択肢と同じ言葉（前の呼び名・「区分をまたいで1本」は使わない）
    expect(html + shared).not.toContain("全体で通し番号");
    expect(html + shared).not.toContain("区分をまたいで1本");
  });
});

describe("世帯が使っている区分を消す（移し先を選んで、まとめて移してから消す。0284 の追記 2026-12-05）", () => {
  const A = { code: "A", name: "顧問契約" };
  const C = { code: "C", name: "新規" };
  const editor = (over: Partial<Parameters<typeof CategoryEditor>[0]> = {}) =>
    renderToString(h(CategoryEditor, { categories: CATS, inUse: new Set(["A", "C"]), counts: { A: 2, C: 3 }, serialMode: "perCategory", onSave: async () => null, onClose: () => undefined, ...over }));
  it("使っている区分にも「消す」を出し、何件が使っているかを書く（前の「使っている世帯があります」で消せない形はやめた）", () => {
    const html = editor();
    expect(html).not.toContain("使っている世帯があります");
    expect(html).toContain('data-category-remove="0"');
    expect(html).toContain('data-category-remove="2"');
    expect(html).toContain("世帯 3件が使っています");
    expect(html).toContain("世帯が使っている区分も消せます（消すときに、その区分の世帯の移し先を選びます）");
    expect(html).not.toContain("data-category-moves");
  });
  it("「消す」を押した区分は、世帯の数と移し先（残る今の区分）を聞く。区分をすべて消すときは区分なしの番号に戻すと書く", () => {
    const html = editor({ initialRemoved: [{ from: "C", to: null }] });
    expect(html).toContain('data-category-move="C"');
    expect(html).toContain("「C 新規」の世帯 3件を、どの区分へ移しますか？");
    expect(html).toContain('data-category-move-to="C"');
    // 移し先は残る区分だけ（消す C は出さない）
    const select = html.slice(html.indexOf('data-category-move-to="C"'), html.indexOf("</select>"));
    expect(select).toContain(">A 顧問契約<");
    expect(select).toContain(">B 単発相談<");
    expect(select).not.toContain("新規");
    expect(html).toContain("消すのをやめる");
    // すべて消す: 移し先は聞かず、区分なしの番号に戻す
    const all = editor({ initialRemoved: [{ from: "A", to: null }, { from: "C", to: null }], categories: [A, C] });
    expect(all).toContain("「A 顧問契約」の世帯 2件は、区分なしの番号に戻します。");
    expect(all).toContain("「C 新規」の世帯 3件は、区分なしの番号に戻します。");
    expect(all).not.toContain("data-category-move-to");
    expect(all).toContain("区分を使わないで保存");
    expect(NO_MOVE_DEST).toContain("新しく足す区分へは移せません");
  });
  it("確認画面: 何件をどこへ移すか・番号の変わり方の例・元に戻せないことを書く（区分ごとに通し番号）", () => {
    const moved = [
      { category: "C", fromNo: "C0042", toNo: "A0015" },
      { category: "C", fromNo: "C0043", toNo: "A0016" },
      { category: "C", fromNo: "K-2019-42", toNo: "K-2019-42" },
    ];
    const t = categoryRemovalConfirm([{ from: C, to: A, count: 3 }], moved, "perCategory", false);
    expect(t.lines).toEqual(["「C 新規」の世帯 3件を「A 顧問契約」へ移してから、区分 C を消します。"]);
    expect(t.examples).toEqual(["C0042 → A0015", "C0043 → A0016"]);
    expect(t.more).toBe(0);
    expect(t.notes).toContain("区分ごとに通し番号のため、移し先の区分の次の番号に変わります。前の番号でも探せます。");
    expect(t.notes).toContain("自由な番号の世帯は、番号を変えません。");
    expect(t.notes.at(-1)).toBe("元に戻す操作はありません。区分を作り直して1件ずつ「区分を変える」で戻しても、元の番号ではなく新しい番号になります。");
    expect(t.notes.join("")).not.toContain("ほかの PC");
    const html = editor({ initialRemoved: [{ from: "C", to: "A" }], initialConfirm: { rs: [{ from: "A", code: "A", name: "顧問契約" }, { from: "B", code: "B", name: "単発相談" }], mode: "perCategory", moves: [{ from: "C", to: "A", count: 3 }], moved } });
    expect(html).toContain("data-category-move-confirm");
    expect(html).toContain(CATEGORY_MOVE_QUESTION);
    expect(html).toContain("番号の変わり方: C0042 → A0015、C0043 → A0016");
    expect(html).toContain("data-category-move-go");
    expect(html).toContain("移して区分を保存");
    expect(html).toContain("data-category-move-back");
  });
  it("確認画面: 区分をまたいで通し番号は記号だけ。例は5件まで。事務所で共有しているときは途中で止まった場合も書く", () => {
    const moved = Array.from({ length: 7 }, (_, i) => ({ category: "C", fromNo: `C00${10 + i}`, toNo: `A00${10 + i}` }));
    const t = categoryRemovalConfirm([{ from: C, to: A, count: 7 }], moved, "shared", true);
    expect(t.examples).toHaveLength(5);
    expect(t.more).toBe(2);
    expect(t.notes[0]).toBe("区分をまたいで通し番号のため、記号だけが変わり、数字はそのままです。");
    expect(t.notes.some((n) => n.includes("途中で止まったときは、移した世帯だけが移った状態になります（区分は消しません。もう一度保存すると残りを移します）"))).toBe(true);
    expect(t.notes.some((n) => n.startsWith("番号は保存するときに決まります"))).toBe(false);
    expect(t.notes.at(-1)).toBe("元に戻す操作はありません。区分を作り直して1件ずつ「区分を変える」で戻すと、記号が元に戻ります（数字はそのままです）。");
    expect(categoryRemovalConfirm([{ from: C, to: A, count: 1 }], [], "perCategory", true).notes).toContain("番号は保存するときに決まります（ほかの PC が先に番号を振ったときは、その続きの番号になります）。");
  });
  it("確認画面: 区分をすべて消すときは区分なしの番号に戻す（前の番号でも探せる）", () => {
    const t = categoryRemovalConfirm([{ from: C, to: null, count: 2 }], [{ category: "C", fromNo: "C0042", toNo: "0042" }, { category: "C", fromNo: "C0001", toNo: "0050" }], "shared", false);
    expect(t.lines).toEqual(["「C 新規」の世帯 2件を区分なしの番号に戻してから、区分を消します。"]);
    expect(t.examples).toEqual(["C0042 → 0042", "C0001 → 0050"]);
    expect(t.notes[0]).toBe("区分の記号を外した番号に戻ります（同じ番号がほかにあるときは、区分なしの新しい通し番号）。前の番号でも探せます。");
    expect(t.notes.at(-1)).toContain("元の番号に戻るとは限りません");
    expect(categoryRemovalConfirm([{ from: C, to: null, count: 1 }], [], "perCategory", false).notes[0]).toBe("区分ごとに通し番号のため、区分なしの新しい通し番号に変わります。前の番号でも探せます。");
  });
  it("前の番号で探せる（区分なしに戻した世帯を元の番号で探す）。数が変わったときの知らせ", () => {
    const back = row("0042", { serial: 42, formerNos: ["C0042"] });
    expect(matchesNumber(back, "C0042")).toBe(true);
    expect(matchesNumber(back, "C42")).toBe(true);
    expect(STORE_MESSAGES.E_STORE_CATEGORY_CHANGED).toContain("区分は消していません");
    expect(STORE_MESSAGES.E_STORE_CATEGORY_IN_USE).toBe("世帯が使っている区分を消すときは、その区分の世帯の移し先を選んでください");
  });
});

describe("見本の棚（見本は番号を持たない。セットと見出し。0247 の2・3）", () => {
  const ownRow = (id: string, name: string, family: number, age: number, traits: string[] = []) => ({ ...row("", { sample: { name, traits, family, age } }), id });
  const own = [ownRow("own-b", "研修用", 3, 4, ["共働き"]), ownRow("own-a", "あいう研修", 1, 2), row("C0001", { category: "C", serial: 1 })];
  /** 2つ目のセット（配られたセットの形の確かめ用。架空） */
  const extra: ShelfSet = { id: "official.extra", name: "配られた見本", samples: [{ id: "x1", title: "配られた見本の世帯", traits: ["役員"], family: 3, age: 5 }] };
  const headings = { "official.basic": "ファイナンシアの見本", "official.extra": "配られた見本", [OWN_GROUP]: ownSampleHeading(false) };

  it("家族の形・本人の年代の説明。見本の名前の比べ方。アプリのすべてのセットの見本の名前は使えない名前として本体へ渡す", () => {
    expect(shapeText(4, 3)).toBe("ひとり親・30代");
    expect(shapeText(9, 3)).toBe("");
    expect(shapeText(3, 8)).toBe("");
    expect(sampleNameKey(" か\u3099 ")).toBe("が");
    const reserved = reservedSampleNames(SAMPLE_SETS);
    expect(reserved).toEqual(DEMO_HOUSEHOLDS.map((d) => d.title));
    expect(new Set(reserved.map(sampleNameKey)).size, "アプリの見本の名前は重ならない").toBe(reserved.length);
    expect(reservedSampleNames([...SAMPLE_SETS, extra])).toContain("配られた見本の世帯");
  });

  it("セットの定義: ID は「作成者.名前」。ファイナンシアの見本と、コードで出す法人経営者の見本（0247 の7）。見本の ID はセットの中で重ならない", () => {
    expect(SAMPLE_SETS.map((set) => [set.id, set.name, set.feature])).toEqual([
      ["official.basic", "ファイナンシアの見本", undefined],
      ["official.corporateOwner", "法人経営者の見本", "combinedBs"],
    ]);
    expect(SHOWN.map((set) => set.id)).toEqual(["official.basic"]);
    for (const set of SAMPLE_SETS) {
      expect(set.id).toMatch(/^[a-z][a-z0-9]*\.[a-z][A-Za-z0-9]*$/);
      expect(new Set(set.samples.map((d) => d.id)).size, set.id).toBe(set.samples.length);
    }
    // ファイナンシアの見本13件（0247 の9 と 2026-11-29 の追記）と法人経営者の見本1件
    expect(SAMPLE_SETS.map((set) => set.samples.length)).toEqual([13, 1]);
    expect(DEMO_HOUSEHOLDS).toHaveLength(14);
    expect(DEMO_HOUSEHOLDS.map((d) => d.id)).toEqual(SAMPLE_SETS.flatMap((set) => set.samples.map((d) => d.id)));
  });

  it("アプリの見本は名前・家族の形・年代・中身の版・絞り込みの項目を持ち、家族の形・年代は世帯の中身と合う", () => {
    for (const d of DEMO_HOUSEHOLDS) {
      expect(d.title.length, d.id).toBeGreaterThan(0);
      expect(shapeText(d.family, d.age), d.id).not.toBe("");
      expect(Number.isInteger(d.rev) && d.rev >= 1, d.id).toBe(true);
      expect(d).not.toHaveProperty("sampleNo");
      expect(d.traits.length, d.id).toBeGreaterThan(0);
      for (const t of d.traits) expect(SAMPLE_TRAITS, `${d.id} ${t}`).toContain(t);
      expect(guessShape(modelHousehold(d.id)), d.id).toEqual({ family: d.family, age: d.age });
    }
  });

  it("家族の形・年代の初めの値（guessShape）は、計算基準の月の満年齢で決まる（基準月が1〜3月・誕生月の前後）", () => {
    const req = modelHousehold("sampleSingle40s");
    const at = (baseMonth: string, birth: string) => {
      const r = structuredClone(req);
      r.input.baseMonth = baseMonth;
      const self = r.input.household.members.find((m) => m.kind === "self")!;
      self.birth.birthYearMonth = birth;
      return guessShape(r).age;
    };
    // 1980年3月生まれ: 2020年2月は39歳（30代）、2020年3月（誕生月）から40歳（40代）
    expect(at("2020-02", "1980-03")).toBe(3);
    expect(at("2020-03", "1980-03")).toBe(4);
    // 基準月が1月: 1月生まれはその月から、12月生まれは前の年の数え方のまま
    expect(at("2020-01", "1980-01")).toBe(4);
    expect(at("2020-01", "1979-12")).toBe(4);
    expect(at("2020-01", "1980-12")).toBe(3);
    // 20代より下・70代より上は 2・7 にまとめる
    expect(at("2026-10", "2008-01")).toBe(2);
    expect(at("2026-10", "1940-01")).toBe(7);
  });

  it("並び: セット（定義の順）→ 自分で作った見本（名前の順）。家族の形・年代はセットの定義と一覧の欄から読む", () => {
    const items = shelfItems(SAMPLE_SETS, own);
    expect(items.filter((i) => i.kind === "app").map((i) => i.id)).toEqual(DEMO_HOUSEHOLDS.map((d) => d.id));
    expect(items.filter((i) => i.kind === "app").map((i) => [i.id, i.group])).toEqual(SAMPLE_SETS.flatMap((set) => set.samples.map((d) => [d.id, set.id])));
    expect(items.filter((i) => i.kind === "own").map((i) => i.id)).toEqual(["own-a", "own-b"]);
    expect(items.slice(-2).map((i) => i.group)).toEqual([OWN_GROUP, OWN_GROUP]);
    for (const d of DEMO_HOUSEHOLDS) expect(items.find((i) => i.id === d.id), d.id).toMatchObject({ family: d.family, age: d.age, name: d.title });
    // 2つ目のセットはセットの定義の順で、自分で作った見本の前
    const two = shelfItems([...SAMPLE_SETS, extra], own);
    expect(two.map((i) => i.group).filter((g, n, a) => a.indexOf(g) === n)).toEqual(["official.basic", "official.corporateOwner", "official.extra", OWN_GROUP]);
    // 複製するときは同じ家族の形・年代で、名前に「（複製）」を付ける（0244）。前に付けた「（写し）」の名前はそのまま
    const app = items.find((i) => i.kind === "app") as (typeof items)[number];
    expect(copyRequest(app)).toMatchObject({ family: app.family, age: app.age, name: `${app.name}（複製）` });
    expect(copyRequest({ ...app, name: "研修用（写し）" })?.name).toBe("研修用（写し）（複製）");
  });

  it("絞り込み: 家族の形・年代は欄から（番号から読まない。全部0件にならない）・項目・名前の一部", () => {
    const items = shelfItems(SAMPLE_SETS, own);
    expect(filterShelf(items, { family: 3, age: 4, traits: ["共働き"] }).map((i) => i.id)).toContain("own-b");
    expect(filterShelf(items, { family: 1, age: 0, traits: [] }).every((i) => i.family === 1)).toBe(true);
    expect(filterShelf(items, { family: 1, age: 0, traits: [] }).filter((i) => i.kind === "app").length).toBeGreaterThan(0);
    expect(filterShelf(items, { family: 1, age: 2, traits: [] }).map((i) => i.id)).toContain("own-a");
    for (const f of [1, 2, 3, 4, 5]) expect(filterShelf(items, { family: f, age: 0, traits: [] }).length, String(f)).toBeGreaterThan(0);
    // 名前で探す: 名前の一部。全角と半角・大文字と小文字・前後の空白は問わない。空白で区切るとどれも入っている物だけ
    expect(filterShelf(items, { family: 0, age: 0, traits: [], name: "研修" }).map((i) => i.id)).toEqual(["own-a", "own-b"]);
    expect(filterShelf(items, { family: 0, age: 0, traits: [], name: "  ひとり親 " }).map((i) => i.id)).toEqual(["sampleSingleParent"]);
    expect(filterShelf(items, { family: 0, age: 0, traits: [], name: "４０代　会社員" }).map((i) => i.id)).toEqual(["sampleCoupleTwoKidsPeak"]);
    expect(filterShelf(items, { family: 0, age: 0, traits: [], name: "" })).toHaveLength(items.length);
    expect(filterShelf(items, { family: 0, age: 0, traits: [], name: "宇宙飛行士" })).toEqual([]);
    expect(matchesSampleName("合算BS の見本", "bs")).toBe(true);
    expect(matchesSampleName("合算BS の見本", "ＢＳ")).toBe(true);
    // 名前と家族の形を一緒に
    expect(filterShelf(items, { family: 1, age: 0, traits: [], name: "研修" }).map((i) => i.id)).toEqual(["own-a"]);
  });

  it("見出し: 出ている種類が2つ以上のときだけ。行の無い種類は出さない。自分で作った見本の見出しは事務所の共有で「事務所で作った見本」", () => {
    // 自分で作った見本が無い（ファイナンシアの見本だけ）: 見出しなし
    const basic = shelfSections(shelfItems(SHOWN, []), headings);
    expect(basic.map((s) => [s.group, s.heading, s.items.length])).toEqual([["official.basic", null, SHOWN_DEMOS.length]]);
    // ある: 見出し2つ
    const items = shelfItems(SHOWN, own);
    expect(shelfSections(items, headings).map((s) => [s.heading, s.items.length])).toEqual([
      ["ファイナンシアの見本", SHOWN_DEMOS.length],
      ["自分で作った見本", 2],
    ]);
    expect(shelfSections(items, { ...headings, [OWN_GROUP]: ownSampleHeading(true) }).map((s) => s.heading)).toEqual(["ファイナンシアの見本", "事務所で作った見本"]);
    expect(ownSampleHeading(false)).toBe("自分で作った見本");
    // 絞り込みで片方が0件: その種類の見出しを出さず、残りが1つなら見出しなし
    expect(shelfSections(filterShelf(items, { family: 0, age: 0, traits: [], name: "研修" }), headings).map((s) => [s.group, s.heading])).toEqual([[OWN_GROUP, null]]);
    expect(shelfSections(filterShelf(items, { family: 4, age: 0, traits: [] }), headings).map((s) => [s.group, s.heading])).toEqual([["official.basic", null]]);
    expect(shelfSections([], headings)).toEqual([]);
    // 3つの種類（配られたセットがあるとき）: 定義の順
    expect(shelfSections(shelfItems([...SHOWN, extra], own), headings).map((s) => s.heading)).toEqual(["ファイナンシアの見本", "配られた見本", "自分で作った見本"]);
    expect(shelfSections(shelfItems([...SHOWN, extra], []), headings).map((s) => s.heading)).toEqual(["ファイナンシアの見本", "配られた見本"]);
  });

  it("起動のときに開く見本は ID で決める（並びの先頭ではない）。無ければ並びの先頭", () => {
    expect(FIRST_SAMPLE_ID).toBe("sampleDualAssetsInvest");
    expect(firstSampleId(DEMO_HOUSEHOLDS)).toBe("sampleDualAssetsInvest");
    expect(firstSampleId([{ id: "sampleCoupleNoKids" }, { id: "sampleDualAssetsInvest" }])).toBe("sampleDualAssetsInvest");
    expect(firstSampleId([{ id: "sampleCoupleNoKids" }])).toBe("sampleCoupleNoKids");
    expect(firstSampleId([])).toBeUndefined();
  });
});

describe("世帯の一覧の画面", () => {
  const base: HouseholdPanelProps = {
    status: { state: "ready", firstRun: false, recoveryAcknowledged: true, recoveryVerifiedAt: null, lastOpened: null, deletionsPending: 0, deletionsCompleted: 0 },
    unavailable: null,
    error: null,
    list,
    currentId: null,
    categories: CATS,
    shelf: shelfItems(SHOWN, [{ ...row("", { sample: { name: "夫婦のみ・研修用", traits: [], family: 2, age: 3 } }), id: "own-1" }]),
    currentSample: null,
    currentShape: null,
    unsavedTitle: null,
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
    onRecovery: () => undefined,
    onClose: () => undefined,
  };
  it("新しく作る: 空の世帯を作るボタンの文は「新規作成」（前の「空から作る」は使わない）。横の「見本から作る」はそのまま", () => {
    const html = renderToString(h(HouseholdPanel, base));
    expect(html).toMatch(/data-create-blank[^>]*>\s*新規作成\s*</);
    expect(html).not.toContain("空から作る");
    expect(html).toContain("見本から作る");
  });
  it("顧客の一覧: 区分の列・番号で探す・区分の絞り込み・自由な番号の印。見本は混ぜない", () => {
    const html = renderToString(h(HouseholdPanel, base));
    expect(html).toContain("data-household-search");
    expect(html).toContain("data-category-filter");
    expect(html).toContain("A 顧問契約");
    expect(html).toContain('data-household-row="A0042-1"');
    expect(html).toContain("自由な番号");
    expect(html).toContain('data-assign-serial="A0043"');
    expect(html).not.toContain('data-assign-serial="A0042"');
    expect(html).toContain('data-change-category="A0042"');
    expect(html).not.toContain("data-category-choice");
    expect(html).not.toContain("data-sample-row");
    // タブの数は出ている見本の数だけ（「うち自分で作った見本」は出さない。0247 の2）
    expect(html).toContain(`見本（${base.shelf.length}）`);
    expect(html).not.toContain("うち自分で作った見本");
  });
  it("見本の一覧: 見本番号の列は無く、名前・家族と年代・項目。消す・名前を直すは自分で作った見本だけ（はじめから入っている見本も中身は直せる。0247 の4）", () => {
    const html = renderToString(h(HouseholdPanel, { ...base, initialTab: "samples" }));
    expect(html).toContain('data-sample-row="sampleCoupleTwoKidsPeak"');
    expect(html).toContain('data-customer-from-sample="sampleCoupleTwoKidsPeak"');
    expect(html).toContain('data-copy-sample="sampleCoupleTwoKidsPeak"');
    expect(html).not.toContain('data-delete-sample="sampleCoupleTwoKidsPeak"');
    // 棚から外した見本は一覧に出ない
    expect(html).not.toContain('data-sample-row="salariedCoupleTwoKids"');
    expect(html).toContain('data-delete-sample="own-1"');
    expect(html).not.toContain("data-household-row");
    expect(html).not.toContain("見本番号");
    expect(html).not.toMatch(/\d-\d-\d{2}/);
    expect(html).toContain("<td class=\"hh-nowrap\">夫婦のみ・30代</td>");
    expect(html).not.toContain("はじめから入っている見本は直せません");
  });
  it("見本の一覧の見出し: 種類が2つ以上のときだけ（ファイナンシアの見本と自分で作った見本）。事務所の共有では「事務所で作った見本」。名前で探す欄", () => {
    const heads = (html: string) => [...html.matchAll(/data-shelf-heading[^>]*>([^<]*)</g)].map((m) => m[1]);
    const withOwn = renderToString(h(HouseholdPanel, { ...base, initialTab: "samples" }));
    expect(heads(withOwn)).toEqual(["ファイナンシアの見本", "自分で作った見本"]);
    expect(withOwn).toContain('data-shelf-group="official.basic"');
    expect(withOwn).toContain(`data-shelf-group="${OWN_GROUP}"`);
    expect(withOwn).toContain("data-shelf-name");
    expect(withOwn).toContain("名前で探す");
    // 自分で作った見本の行は、見出しの下（ファイナンシアの見本の後）
    expect(withOwn.indexOf('data-sample-row="own-1"')).toBeGreaterThan(withOwn.indexOf("自分で作った見本<"));
    expect(withOwn.indexOf('data-sample-row="sampleFamilyDreams"')).toBeLessThan(withOwn.indexOf("自分で作った見本<"));
    // 自分で作った見本が無い（はじめて使う人）: 見出しを出さない
    const basicOnly = renderToString(h(HouseholdPanel, { ...base, initialTab: "samples", shelf: shelfItems(SHOWN, []) }));
    expect(heads(basicOnly)).toEqual([]);
    expect(basicOnly).not.toContain("ファイナンシアの見本");
    expect(basicOnly).toContain(`見本（${SHOWN_DEMOS.length}）`);
    // 事務所の共有・1人で複数の PC の同期フォルダ
    expect(heads(renderToString(h(HouseholdPanel, { ...base, initialTab: "samples", officeState: "member", usage: "office" })))).toEqual(["ファイナンシアの見本", "事務所で作った見本"]);
    expect(heads(renderToString(h(HouseholdPanel, { ...base, initialTab: "samples", officeState: "member", usage: "personal" })))).toEqual(["ファイナンシアの見本", "自分で作った見本"]);
  });
  it("見本の削除は名前を打たせない（押した見本の名前を画面が渡す）。見本に登録の文に番号の話を書かない。名前と項目を直すで家族の形・年代も直せる", () => {
    const panel = readFileSync(new URL("../src/workspace/store/HouseholdPanel.tsx", import.meta.url), "utf8");
    expect(panel).not.toContain("確認のため");
    expect(panel).not.toContain('aria-label="確認の見本の名前"');
    expect(panel).toContain("p.onDelete(s.id, sampleDeleteName(s))");
    expect(panel).not.toContain("見本番号");
    expect(panel).not.toContain("shapeFixed />");
    expect(panel).toContain("p.onUpdateSample(s.id, name, sampleEdit.traits, sampleEdit.family, sampleEdit.age)");
  });
  it("区分を使うかまだ決めていないときは、1回だけ「区分を使いますか？」と聞く（あとから変えられる一文つき）。新しく作るは答えてから", () => {
    const html = renderToString(h(HouseholdPanel, { ...base, list: [], categories: [], categoriesDecided: false }));
    expect(html).toContain("data-category-choice");
    expect(html).toContain("区分を使いますか？");
    expect(html).toContain("data-category-choice-use");
    expect(html).toContain("data-category-choice-none");
    expect(html).toContain("使う（A 顧問契約・B 単発相談・C 新規）");
    expect(html).toContain("顧問契約・単発相談・新規の別");
    expect(html).not.toContain("見込み客");
    expect(html).toContain(CATEGORY_LATER);
    expect(CATEGORY_LATER).toContain("世帯の一覧の下の「区分を設定する」");
    // 区分ごとに通し番号のときは区分を変えると番号が変わるので、「通し番号は変わりません」とは書かない（0284）
    expect(CATEGORY_LATER).toBe("あとから世帯の一覧の下の「区分を設定する」でいつでも変えられます。");
    expect(html).not.toContain("data-create-blank");
    // 決めた後は聞かない
    expect(renderToString(h(HouseholdPanel, { ...base, categoriesDecided: true }))).not.toContain("data-category-choice");
  });
  it("区分を使わないとき: 区分の列・絞り込み・「区分を変える」・区分を選ぶ欄を出さない。番号は通し番号だけ", () => {
    const plain = [row("0001", { serial: 1 }), row("0002", { serial: 2 }), row("A0007")];
    const html = renderToString(h(HouseholdPanel, { ...base, list: plain, categories: [], categoriesDecided: true, unsavedTitle: "新しい世帯" }));
    expect(html).not.toContain("data-category-filter");
    expect(html).not.toContain("data-household-category");
    expect(html).not.toContain("data-change-category");
    expect(html).not.toContain("新しい世帯の区分");
    expect(html).not.toContain("保存するときの区分");
    expect(html).toContain("例: 42、0042");
    expect(html).toContain("顧客番号は通し番号で自動で付きます（例 0042）");
    expect(html).toContain("区分を使っていません");
    expect(html).toContain("data-edit-categories");
    expect(html).toContain('data-assign-serial="A0007"');
    expect(html).not.toContain('data-assign-serial="0001"');
  });
  it("見本に登録するときの確認の文", () => {
    expect(FICTIONAL_CONFIRM).toBe("中身は架空です（実在のお客さまの情報を入れていません）");
  });
});
