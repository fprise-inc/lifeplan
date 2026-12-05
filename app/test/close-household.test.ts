// 世帯を閉じる・起動したときに最後に開いた世帯を開くか（0270）
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { h, options, type VNode } from "preact";
import { renderToString } from "preact-render-to-string";
import { describe, expect, it } from "vitest";
import { APP_DIR } from "../scripts/lib.ts";
import { HouseholdNow } from "../src/workspace/header/HouseholdNow.tsx";
import { LookPage } from "../src/workspace/office/LookPage.tsx";
import { NO_FEATURES } from "../src/workspace/office/featureCodes.ts";
import { defaultsChangedOf, draftOf, pageChanges, settingsToSave } from "../src/workspace/office/pages.ts";
import { DEFAULT_OFFICE_SETTINGS, isDefaultSettings, opensLast, readOfficeSettings, withOpenLast } from "../src/workspace/office/settings.ts";
import { ClosedHousehold } from "../src/workspace/store/ClosedHousehold.tsx";
import { CLOSED_TITLE, closedText, startPick } from "../src/workspace/store/closing.ts";
import { DEFAULT_CATEGORIES } from "../src/workspace/store/numbering.ts";

describe("起動したときに開くもの", () => {
  const base = { dev: false, firstRun: false };
  it("既定（開かない）: 最後に開いた世帯があっても開かず、世帯の一覧を出す", () => {
    expect(startPick({ ...base, lastOpened: "h1", openLast: false })).toEqual({ kind: "closed" });
    expect(startPick({ ...base, lastOpened: null, openLast: false })).toEqual({ kind: "closed" });
  });
  it("開く設定: 最後に開いた世帯があればそれ、無ければ最初の見本", () => {
    expect(startPick({ ...base, lastOpened: "h1", openLast: true })).toEqual({ kind: "stored", id: "h1" });
    // 閉じてから終えた・その世帯を消した
    expect(startPick({ ...base, lastOpened: null, openLast: true })).toEqual({ kind: "sample" });
  });
  it("初めて起動したときと、開発用の入口（画面の確かめ）は、設定によらず見本", () => {
    expect(startPick({ dev: false, firstRun: true, lastOpened: null, openLast: false })).toEqual({ kind: "sample" });
    expect(startPick({ dev: true, firstRun: false, lastOpened: "h1", openLast: false })).toEqual({ kind: "sample" });
    expect(startPick({ dev: true, firstRun: false, lastOpened: "h1", openLast: true })).toEqual({ kind: "sample" });
  });
});

describe("閉じた後の知らせ", () => {
  it("閉じた世帯の呼び方と、AI への共有を取り消したこと", () => {
    expect(closedText("世帯 C0042", false, true)).toBe("世帯 C0042を閉じました。");
    expect(closedText("世帯 C0042", true, true)).toBe("世帯 C0042を閉じました。AIへの共有も取り消しました。");
  });
  it("最後に開いた世帯を消せなかったときは、次に起動したときに開くことがあると伝える", () => {
    expect(closedText("見本「架空」", false, false)).toContain("次に起動したときに、この世帯が開くことがあります");
  });
});

describe("閉じる入口と、閉じた後の画面", () => {
  const now = (onClose?: () => void) =>
    renderToString(h(HouseholdNow, { title: "顧客番号 C0042", members: ["ご本人 45歳"], asOf: "2026年12月時点", save: { label: "保存済み", tone: "ok", text: "保存しました", state: "saved" }, ai: null, ...(onClose !== undefined ? { onClose } : {}) }));
  it("世帯の一覧の頭の、開いている世帯の横に「この世帯を閉じる」を出す", () => {
    const html = now(() => undefined);
    expect(html).toContain("data-close-household");
    expect(html).toContain("この世帯を閉じる");
    expect(now()).not.toContain("data-close-household");
  });
  /** 描いて、ボタンを data- の印で集める（押す処理を呼ぶため） */
  const closedView = (props: Parameters<typeof ClosedHousehold>[0]) => {
    const buttons = new Map<string, VNode<Record<string, unknown>>>();
    const prev = options.vnode;
    options.vnode = (v) => {
      if (v.type === "button") for (const k of Object.keys(v.props as object)) if (k.startsWith("data-")) buttons.set(k, v as VNode<Record<string, unknown>>);
      prev?.(v);
    };
    try {
      return { html: renderToString(h(ClosedHousehold, props)), buttons };
    } finally {
      options.vnode = prev;
    }
  };
  it("閉じた後は、世帯の中身を出さずに、世帯の一覧を開く入口と新しい世帯を作る入口だけ。説明の文は出さない", () => {
    const { html } = closedView({ onOpenList: () => undefined, onCreate: () => undefined, categories: [] });
    expect(html).toContain(CLOSED_TITLE);
    expect(html).toContain("data-open-household-list");
    expect(html).toContain("世帯の一覧を開く");
    expect(html).toContain("新しい世帯を作る");
    expect(html).not.toContain("世帯の一覧から、開く世帯を選ぶか、新しく作ります。");
    expect(html).not.toContain("<select");
    // 区分を使わない事務所は「区分」の見出しも出さない
    expect(html).not.toContain("closed-hh-cat");
    // 2つのボタンを横に並べる（作る入口があるときは2列）
    expect(html).toContain('class="closed-hh-actions two"');
  });
  it("「新しい世帯を作る」を押すと、世帯の一覧の「新規作成」と同じ処理で作る（区分を使わないときは区分なし）", () => {
    const made: (string | undefined)[] = [];
    const { buttons } = closedView({ onOpenList: () => undefined, onCreate: (c) => made.push(c), categories: [] });
    (buttons.get("data-closed-create")?.props.onClick as () => void)();
    expect(made).toEqual([undefined]);
  });
  it("区分を使う事務所: 「新しい世帯を作る」のすぐ下に「区分」の見出し付きで区分の選択を出し、既定は一覧の「新しく作る」と同じ（C があれば C）", () => {
    const made: (string | undefined)[] = [];
    const { html, buttons } = closedView({ onOpenList: () => undefined, onCreate: (c) => made.push(c), categories: DEFAULT_CATEGORIES });
    expect(html).toContain('aria-label="新しい世帯の区分"');
    // 並び: 一覧を開く → 作る → 区分（2つのボタンの間に区分の選択を挟まない）
    expect(html.indexOf("data-open-household-list")).toBeLessThan(html.indexOf("data-closed-create"));
    expect(html.indexOf("data-closed-create")).toBeLessThan(html.indexOf("<select"));
    // 作るボタンと区分は1つのまとまり（同じ列）に入り、区分には見出しがある
    const create = /<div class="closed-hh-create"[^>]*>([\s\S]*?)<\/div>/.exec(html)?.[1] ?? "";
    expect(create).toContain("data-closed-create");
    expect(create).toContain("<select");
    expect(create).toMatch(/<label class="closed-hh-cat"[^>]*><span[^>]*>区分<\/span>/);
    (buttons.get("data-closed-create")?.props.onClick as () => void)();
    expect(made).toEqual(["C"]);
    // C の無い区分なら最初の区分
    const other = closedView({ onOpenList: () => undefined, onCreate: (c) => made.push(c), categories: [{ code: "X", name: "その他" }, { code: "Y", name: "別" }] });
    (other.buttons.get("data-closed-create")?.props.onClick as () => void)();
    expect(made).toEqual(["C", "X"]);
  });
  it("作る入口が無いとき（保存先が無い・区分を使うかまだ決めていない）は、作るボタンも区分の選択も出さない", () => {
    const { html } = closedView({ onOpenList: () => undefined, onCreate: null, categories: DEFAULT_CATEGORIES });
    expect(html).toContain("data-open-household-list");
    expect(html).not.toContain("data-closed-create");
    expect(html).not.toContain("<select");
    expect(html).not.toContain("closed-hh-cat");
    // 一覧を開くボタンだけが真ん中に来る（1列）
    expect(html).toContain('class="closed-hh-actions"');
  });
  it("App は、世帯の一覧の「新規作成」と閉じた画面の「新しい世帯を作る」に同じ作る処理を渡す", () => {
    const app = readFileSync(join(APP_DIR, "src/workspace/App.tsx"), "utf8");
    expect(app).toContain("onCreate={(category) => createBlank(category)}");
    expect(app).toContain("onCreate={host !== null && categoriesDecided ? (category) => createBlank(category, true) : null}");
    expect(app).toMatch(/const createBlank = [\s\S]{0,200}open\(BLANK\)[\s\S]{0,80}persistCurrent\(category\)/);
  });
});

describe("事務所の既定値の「起動したときに、最後に開いた世帯を開く」", () => {
  it("既定は開かない（欄を持たない）。開くときだけ true を持ち、標準ではなくなる", () => {
    expect(opensLast(DEFAULT_OFFICE_SETTINGS)).toBe(false);
    const on = withOpenLast(DEFAULT_OFFICE_SETTINGS, true);
    expect(on.openLast).toBe(true);
    expect(isDefaultSettings(on)).toBe(false);
    const off = withOpenLast(on, false);
    expect("openLast" in off).toBe(false);
    expect(isDefaultSettings(off)).toBe(true);
  });
  it("読むとき: true だけを読み、欄の無い古い事務所データ（版 5 以前）・読めない値は開かない", () => {
    expect(readOfficeSettings({ openLast: true }).openLast).toBe(true);
    expect("openLast" in readOfficeSettings({ openLast: false })).toBe(false);
    expect("openLast" in readOfficeSettings({ openLast: "yes" })).toBe(false);
    expect(opensLast(readOfficeSettings({}))).toBe(false);
    expect(opensLast(readOfficeSettings({ version: 5, features: { combinedBs: true } }))).toBe(false);
    expect(readOfficeSettings({}).version).toBe(8);
    // 保存した値を読み直しても同じ
    const on = withOpenLast(DEFAULT_OFFICE_SETTINGS, true);
    expect(readOfficeSettings(JSON.parse(JSON.stringify(on)))).toEqual(on);
  });
  it("変えると「事務所の見た目と機能」の画面の保存していない変更に数える", () => {
    const base = draftOf(DEFAULT_OFFICE_SETTINGS, null);
    expect(pageChanges(base, base).look).toBe(0);
    expect(pageChanges(base, { ...base, s: withOpenLast(base.s, true) }).look).toBe(1);
  });
  it("「保存」で事務所の既定値に書く（印だけ変えても書き直し、保存する中身に入る）", () => {
    const base = draftOf(DEFAULT_OFFICE_SETTINGS, null);
    expect(defaultsChangedOf(base, base)).toBe(false);
    const d = { ...base, s: withOpenLast(base.s, true) };
    expect(defaultsChangedOf(base, d)).toBe(true);
    expect(settingsToSave(d, "2026-12-02").openLast).toBe(true);
    // 戻したときも書き直す（欄を外す）
    const back = draftOf(withOpenLast(DEFAULT_OFFICE_SETTINGS, true), null);
    expect(defaultsChangedOf(back, { ...back, s: withOpenLast(back.s, false) })).toBe(true);
  });
  it("「事務所の見た目と機能」の画面の「起動したとき」に印を出す（印の付き方は今の値）", () => {
    const page = (openLast: boolean) => renderToString(h(LookPage, { brand: null, shared: false, features: NO_FEATURES, combinedBs: false, savedCombinedBs: false, onCombinedBs: () => undefined, openLast, onOpenLast: () => undefined }));
    const checked = /<input[^>]*checked[^>]*data-office-open-last|data-office-open-last[^>]*checked/;
    const off = page(false);
    expect(off).toContain("data-office-start");
    expect(off).toContain("起動したときに、最後に開いた世帯を開く");
    expect(off).not.toMatch(checked);
    expect(page(true)).toMatch(checked);
  });
});

describe("世帯を開いていない画面の並び（store.css。0270 の追記）", () => {
  const css = readFileSync(join(APP_DIR, "src/styles/store.css"), "utf8");
  /** 先頭が sel の決まりの中身（@media の外の最初の1つ） */
  const body = (sel: string) => {
    const at = css.indexOf(`\n${sel} {`);
    return at < 0 ? "" : css.slice(css.indexOf("{", at) + 1, css.indexOf("}", at));
  };
  it("2つのボタンは同じ幅の2列に並び、作る入口が無いときは1列で真ん中。狭い幅では縦に積む", () => {
    expect(body(".closed-hh .closed-hh-actions")).toMatch(/display:\s*grid/);
    expect(body(".closed-hh .closed-hh-actions.two")).toMatch(/grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
    expect(body(".closed-hh .closed-hh-actions .btn")).toMatch(/width:\s*100%/);
    expect(css).toMatch(/@media \(max-width: 480px\)\s*\{[^@]*\.closed-hh \.closed-hh-actions\.two\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  });
});
