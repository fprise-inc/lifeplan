// 顧客番号の区分と通し番号・見本の棚（0033・0247）。番号を振る・変えるのは本体（household-store）で、画面は一覧の探し方・絞り込みを持つ。
// 見本は番号を持たない（名前・家族の形・本人の年代・項目で探す。0247 の1）
import type { Category, MovedNo, NumberLabel, SerialMode } from "../../engine/host.ts";
import type { EngineRequest } from "../../engine/types.ts";

export type { Category, CategoryEdit, CategoryMove, CategorySettings, MovedNo, NumberLabel, SampleInfo, SampleOrigin, SampleRequest, SerialMode } from "../../engine/host.ts";

export const CATEGORY_CODE = /^[A-Z]{1,2}$/;

/** 「区分を使う」と答えたときに入れる区分（A 顧問契約・B 単発相談・C 新規。FP がその場で直せる。C の名前は前は「見込み客」。面談でお客さまの前に映ることがあるので、売る側の言葉を避けた。0033 の追記 2026-12-04） */
export const DEFAULT_CATEGORIES: readonly Category[] = [
  { code: "A", name: "顧問契約" },
  { code: "B", name: "単発相談" },
  { code: "C", name: "新規" },
];

/** 家族の形（見本の family） */
export const FAMILY_SHAPES: readonly { n: number; name: string }[] = [
  { n: 1, name: "単身" },
  { n: 2, name: "夫婦のみ" },
  { n: 3, name: "夫婦と子" },
  { n: 4, name: "ひとり親" },
  { n: 5, name: "シニア" },
];

/** 本人の年代（見本の age） */
export const AGE_BANDS: readonly number[] = [2, 3, 4, 5, 6, 7];

export const ageBandName = (a: number) => `${a}0代`;
export const familyName = (n: number) => FAMILY_SHAPES.find((f) => f.n === n)?.name ?? "";

/** 見本の絞り込みの項目（働き方・稼ぎ方・住まいなど） */
export const SAMPLE_TRAITS: readonly string[] = ["会社員", "公務員", "自営業", "役員", "年金生活", "共働き", "片働き", "持ち家", "賃貸", "住宅ローン", "教育費", "資産運用", "収益不動産", "親の介護・相続"];

/** 家族の形と本人の年代の説明（例: 夫婦と子・40代） */
export function shapeText(family: number, age: number): string {
  const f = familyName(family);
  return f === "" || !AGE_BANDS.includes(age) ? "" : `${f}・${ageBandName(age)}`;
}

/** 体系の番号として読む（区分の記号＋通し番号[-枝番]。記号は大文字・小文字を問わない） */
function structured(q: string): { code: string; serial: number; branch: string | null } | null {
  const m = /^([A-Za-z]{1,2})(\d{1,6})(?:-(\d{1,2}|[Cc]))?$/.exec(q);
  if (m === null) return null;
  return { code: (m[1] as string).toUpperCase(), serial: Number(m[2]), branch: m[3] === undefined ? null : (m[3] as string).toUpperCase() };
}

/**
 * 一覧で番号を探す: 数字だけ（「0042」「42」）なら通し番号で（枝番の世帯も出す。区分を使わない番号 0042 も同じ。区分ごとの通し番号では、
 * どの区分の 42 も出す）、区分の記号つき（「A42」「a0042-1」）なら区分と通し番号で、それ以外は番号の一部で探す（自由な番号は数字だけでも一部で探す）。
 * 前の番号（区分ごとの通し番号で区分を変える前の番号。0284）でも同じ決まりで探す
 */
export function matchesNumber(h: { customerNo: string } & NumberLabel, query: string): boolean {
  const q = query.trim();
  if (q === "") return true;
  return matchesNow(h, q) || (h.formerNos ?? []).some((no) => matchesNow(formerLabel(no), q));
}

/** 前の番号を番号の中身に読み直す（区分の記号＋通し番号[-枝番]の形。区分を使わない番号 0042 も。ほかは番号の一部で探す） */
function formerLabel(no: string): { customerNo: string } & NumberLabel {
  const m = /^([A-Z]{0,2})(\d{1,6})(?:-(\d{1,2}|C))?$/.exec(no);
  if (m === null || Number(m[2]) === 0) return { customerNo: no };
  return { customerNo: no, ...(m[1] !== "" ? { category: m[1] as string } : {}), serial: Number(m[2]), ...(m[3] !== undefined ? { branch: m[3] as string } : {}) };
}

function matchesNow(h: { customerNo: string } & NumberLabel, q: string): boolean {
  if (/^\d+$/.test(q)) {
    if (h.serial !== undefined) return h.serial === Number(q);
    return h.customerNo.includes(q);
  }
  const s = structured(q);
  if (s !== null && h.serial !== undefined) return h.category === s.code && h.serial === s.serial && (s.branch === null || h.branch === s.branch);
  return h.customerNo.toUpperCase().includes(q.toUpperCase());
}

/**
 * 通し番号の振り方の選び方（区分の設定の画面と、初めの「区分を使いますか？」。0284）。選ぶ前に違いが分かるよう、どちらの選択肢の下にも
 * 説明（note。振り方と、区分を変えたときに数字がどうなるか）を常に出す。並びは既定（区分ごとに1から）を上にする
 */
export const SERIAL_MODES: readonly { mode: SerialMode; label: string; note: string }[] = [
  { mode: "perCategory", label: "区分ごとに1から通し番号を付ける", note: "区分ごとに1から振ります（例 A0001・B0001・C0001）。区分を変えると、その区分の次の番号に変わります（C0042 → A0015。前の番号でも探せます）。" },
  { mode: "shared", label: "区分をまたいで通し番号を付ける", note: "区分に関係なく順に振ります（例 A0001・C0002・B0003）。区分を変えても数字はそのままです（C0042 → A0042）。" },
];

/** 振り方の短い呼び名（区分の欄・新しく作るの説明に出す） */
export const serialModeName = (mode: SerialMode | undefined): string => (mode === "perCategory" ? "区分ごとに通し番号" : "区分をまたいで通し番号");

/**
 * 新しく区分を使い始めるときの振り方の既定（初めの「区分を使いますか？」の「使う」と、区分を使っていなかった事務所が区分を設定し始めるとき。0284 の追記）。
 * すでに区分を使っている事務所は今の振り方のまま（欄の無い古いデータ・名簿は区分をまたいで通し番号として読む）
 */
export const DEFAULT_SERIAL_MODE: SerialMode = "perCategory";

/** 区分の一覧の命令の答えの振り方: 欄が無ければ区分をまたいで通し番号（すでに番号を振っている事務所の古いデータ・名簿を、黙って区分ごとに変えない） */
export const serialModeOf = (c: { serialMode?: SerialMode }): SerialMode => c.serialMode ?? "shared";

/** 区分の設定の画面で最初に選んでおく振り方: 区分がまだ無ければ既定、あれば今の振り方（無ければ区分をまたいで通し番号） */
export const editorSerialMode = (categories: readonly unknown[], current: SerialMode | undefined): SerialMode => (categories.length === 0 ? DEFAULT_SERIAL_MODE : (current ?? "shared"));

/** 世帯が使っている区分を消すときの、画面の移し先（to は残す区分。区分をすべて消すときは null＝区分なしの番号に戻す。0284 の追記 2026-12-05） */
export interface CategoryRemoval {
  from: Category;
  to: Category | null;
  count: number;
}

/** 区分を消す前の確認画面の問い */
export const CATEGORY_MOVE_QUESTION = "世帯を移してから区分を消しますか？";

/** 区分を消す前の確認画面に出す例の数（残りは「ほか ○件」） */
const MOVE_EXAMPLES = 5;

/**
 * 区分を消す前の確認画面の文（0284 の追記 2026-12-05）: 何件をどこへ移すか（lines）、番号の変わり方の例（examples。本体の見込み moved から。
 * 変わる番号だけ）、番号の決まり・元に戻せるか（notes）。mode は移すときの振り方（残る区分へ移すときは保存した後の振り方、区分をすべて消すときは今の振り方）。
 * office は事務所で共有しているか
 */
export function categoryRemovalConfirm(removals: readonly CategoryRemoval[], moved: readonly MovedNo[], mode: SerialMode, office: boolean): { lines: string[]; examples: string[]; more: number; notes: string[] } {
  const name = (c: Category) => `${c.code} ${c.name}`;
  const lines = removals.map((r) => (r.to !== null ? `「${name(r.from)}」の世帯 ${r.count}件を「${name(r.to)}」へ移してから、区分 ${r.from.code} を消します。` : `「${name(r.from)}」の世帯 ${r.count}件を区分なしの番号に戻してから、区分を消します。`));
  const changed = moved.filter((m) => m.fromNo !== m.toNo).map((m) => `${m.fromNo} → ${m.toNo}`);
  const toCategory = removals.some((r) => r.to !== null);
  const per = mode === "perCategory";
  const notes: string[] = [];
  if (toCategory) notes.push(per ? "区分ごとに通し番号のため、移し先の区分の次の番号に変わります。前の番号でも探せます。" : "区分をまたいで通し番号のため、記号だけが変わり、数字はそのままです。");
  else notes.push(per ? "区分ごとに通し番号のため、区分なしの新しい通し番号に変わります。前の番号でも探せます。" : "区分の記号を外した番号に戻ります（同じ番号がほかにあるときは、区分なしの新しい通し番号）。前の番号でも探せます。");
  if (moved.some((m) => m.fromNo === m.toNo)) notes.push("自由な番号の世帯は、番号を変えません。");
  if (per && office) notes.push("番号は保存するときに決まります（ほかの PC が先に番号を振ったときは、その続きの番号になります）。");
  if (office) notes.push("共有しているほかの PC の一覧でも変わります。1件ずつ移すため、途中で止まったときは、移した世帯だけが移った状態になります（区分は消しません。もう一度保存すると残りを移します）。");
  notes.push(
    "元に戻す操作はありません。" +
      (!toCategory ? "区分を設定し直して1件ずつ「区分を変える」で区分を付けられますが、元の番号に戻るとは限りません。" : per ? "区分を作り直して1件ずつ「区分を変える」で戻しても、元の番号ではなく新しい番号になります。" : "区分を作り直して1件ずつ「区分を変える」で戻すと、記号が元に戻ります（数字はそのままです）。"),
  );
  return { lines, examples: changed.slice(0, MOVE_EXAMPLES), more: Math.max(0, changed.length - MOVE_EXAMPLES), notes };
}

/** 振り方を途中で変えるときの一文 */
export const SERIAL_MODE_LATER = "振り方を変えても、すでに付いた番号は変わりません。";

/**
 * 「区分を変える」の欄の一文（0033・0284）: 区分をまたいで通し番号なら記号だけが変わる。区分ごとなら新しい区分の次の番号に変わり、前の番号でも探せる
 * （次の番号 next は確定前の見込み。分からなければ「新しい番号になります」）。自由な番号は番号を変えない
 */
export function categoryChangeText(h: { customerNo: string } & NumberLabel, to: string, mode: SerialMode | undefined, next: Readonly<Record<string, string>> | undefined): string {
  if (h.serial === undefined) return "自由な番号は番号を変えず、区分だけを持ちます";
  if (to === h.category) return "今と同じ区分です（番号は変わりません）";
  if (mode !== "perCategory") return "記号だけが変わり、通し番号はそのままです";
  const no = next?.[to];
  return no !== undefined ? `番号が ${h.customerNo} から ${no} に変わります。前の番号でも探せます。` : "新しい番号になります。前の番号でも探せます。";
}

/** 区分の絞り込み: "" はすべて、"-" は区分なし */
export const NO_CATEGORY = "-";

export function filterCustomers<T extends { customerNo: string } & NumberLabel>(list: readonly T[], query: string, category: string): T[] {
  return list.filter((h) => matchesNumber(h, query) && (category === "" || (category === NO_CATEGORY ? h.category === undefined : h.category === category)));
}

/** 区分の表示（記号と名前。区分の一覧に無い記号は記号だけ） */
export function categoryText(cats: readonly Category[], code: string | undefined): string {
  if (code === undefined) return "区分なし";
  const c = cats.find((x) => x.code === code);
  return c === undefined ? code : `${c.code} ${c.name}`;
}

/** 見本の棚の自分で作った見本の種類（ShelfItem.group） */
export const OWN_GROUP = "own";

/** 見本の棚の1件（アプリに入っている見本と、FP が作った見本）。番号は持たない（0247 の1） */
export interface ShelfItem {
  kind: "app" | "own";
  /** 種類（見出しの分け方）: アプリに入っている見本はセットの ID（例 official.basic）、自分で作った見本は OWN_GROUP */
  group: string;
  /** アプリの見本は data/modelHouseholds の名前、FP の見本は世帯の内部ID */
  id: string;
  /** 家族の形（1〜5） */
  family: number;
  /** 本人の年代（2〜7） */
  age: number;
  /** 一覧に出す名前（同じ出どころの2つ目の版などは「（別の版）」を足した名前） */
  name: string;
  /** 本体が持つ見本の名前（削除の確かめ・複製の名前の元。name と同じなら無い） */
  baseName?: string;
  traits: readonly string[];
  /** FP の見本の最後の保存（アプリの見本は、直した版の最後の保存） */
  updatedAt?: string;
  /**
   * アプリの見本を直した版（0247 の5。棚に1つ。行を開くとこの版が開く）。stale はセットの定義の中身の版（rev）が直した版の出どころの版より新しい
   * （「元の見本が新しくなっています」）
   */
  edited?: { id: string; stale: boolean };
  /** 最初の状態から変わっている（「最初の状態に戻す」を出す。アプリの見本は直した版があるとき） */
  changed?: boolean;
  /**
   * 自分で作った見本の所に出す、セットの見本を直した版（表示だけの決まり。0247 の5）: other＝同じ出どころの2つ目の版（同期の遅れでできた）、
   * former＝セットの定義から無くなった見本の直した版。どちらも最初の状態に戻すは出さない
   */
  versionOf?: "other" | "former";
}

/** 見本の棚に並べるセット（samples/sets.ts の SampleSet のうち、棚に要る所。rev は見本の中身の版） */
export interface ShelfSet {
  id: string;
  name: string;
  samples: readonly { id: string; title: string; traits: readonly string[]; family: number; age: number; rev?: number }[];
}

type ShelfOwn = { id: string; customerNo: string; createdAt?: string; updatedAt: string } & NumberLabel;

/** 一覧に出す名前（別の版は「（別の版）」、セットの定義から無くなった見本の直した版は名前が重なるときだけ「（前の版）」） */
const OTHER_VERSION = "（別の版）";
const FORMER_VERSION = "（前の版）";

/**
 * 見本の棚の並び（0247 の2）: セット（定義の順。セットの中も定義の順）→ 自分で作った見本（名前の順。本体の一覧と同じ）。
 * 家族の形・年代は、アプリの見本はセットの定義の family・age、自分で作った見本は一覧の欄の sample から読む。
 * セットの見本を直した版（出どころ origin のある見本。0247 の5）は、アプリの見本の行に入れる（行を開くと直した版が開く）。同じ出どころの版が
 * 2つあるときは、作った日時の早い方（同じなら内部ID の小さい方）をその行に入れ、ほかは「自分で作った見本」の所に「（別の版）」として出す。
 * all はアプリに入っているすべてのセットの定義（出していないセットも）: 出していないセットの見本を直した版は出さない（消さない。0247 の7）。
 * どのセットの定義にも無い見本を直した版は「自分で作った見本」の所に出す（名前が重なるときは「（前の版）」）
 */
export function shelfItems(sets: readonly ShelfSet[], own: readonly ShelfOwn[], all: readonly ShelfSet[] = sets): ShelfItem[] {
  const edits = editedVersions(sets, own, all);
  const apps = sets.flatMap((set) =>
    set.samples.map((d): ShelfItem => {
      const e = edits.primary.get(`${set.id}\n${d.id}`);
      const base: ShelfItem = { kind: "app", group: set.id, id: d.id, family: d.family, age: d.age, name: d.title, traits: d.traits };
      return e === undefined ? base : { ...base, edited: { id: e.id, stale: (e.sample?.origin?.rev ?? 0) < (d.rev ?? 0) }, changed: true, updatedAt: e.updatedAt };
    }),
  );
  const taken = new Set([...apps.map((i) => sampleNameKey(i.name)), ...own.flatMap((h) => (h.sample !== undefined && h.sample.origin === undefined ? [sampleNameKey(h.sample.name)] : []))]);
  const owns = own
    .flatMap((h): ShelfItem[] => {
      const s = h.sample;
      if (s === undefined) return [];
      const item: ShelfItem = { kind: "own", group: OWN_GROUP, id: h.id, family: s.family, age: s.age, name: s.name, traits: s.traits, updatedAt: h.updatedAt };
      if (s.origin === undefined) return [s.changed === true ? { ...item, changed: true } : item];
      const how = edits.shelved.get(h.id);
      if (how === undefined) return [];
      const name = how === "other" ? `${s.name}${OTHER_VERSION}` : taken.has(sampleNameKey(s.name)) ? `${s.name}${FORMER_VERSION}` : s.name;
      return [{ ...item, name, ...(name !== s.name ? { baseName: s.name } : {}), versionOf: how }];
    })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return [...apps, ...owns];
}

/**
 * セットの見本を直した版の振り分け: primary は「セットの ID\n見本の ID」→ 行に入れる版、shelved は自分で作った見本の所に出す版。
 * どちらにも無い直した版は、出していないセットの物（出さない）
 */
function editedVersions(sets: readonly ShelfSet[], own: readonly ShelfOwn[], all: readonly ShelfSet[]): { primary: Map<string, ShelfOwn>; shelved: Map<string, "other" | "former"> } {
  const primary = new Map<string, ShelfOwn>();
  const shelved = new Map<string, "other" | "former">();
  const early = (a: ShelfOwn, b: ShelfOwn) => ((a.createdAt ?? "") !== (b.createdAt ?? "") ? ((a.createdAt ?? "") < (b.createdAt ?? "") ? -1 : 1) : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  for (const h of [...own].sort(early)) {
    const o = h.sample?.origin;
    if (o === undefined) continue;
    const defined = all.some((set) => set.id === o.set && set.samples.some((d) => d.id === o.id)) || sets.some((set) => set.id === o.set && set.samples.some((d) => d.id === o.id));
    if (!defined) {
      shelved.set(h.id, "former");
      continue;
    }
    if (!sets.some((set) => set.id === o.set && set.samples.some((d) => d.id === o.id))) continue;
    const key = `${o.set}\n${o.id}`;
    if (primary.has(key)) shelved.set(h.id, "other");
    else primary.set(key, h);
  }
  return { primary, shelved };
}

/** セットごとの、そのセットの見本を直した版の数（セットの名前ごと。0件のセットは入れない。事務所の既定値の知らせで消していないことを伝える。0247 の7） */
export function editedCountsOf(sets: readonly Pick<ShelfSet, "id" | "name">[], own: readonly ShelfOwn[]): { name: string; count: number }[] {
  return sets.flatMap((set) => {
    const count = own.filter((h) => h.sample?.origin?.set === set.id).length;
    return count > 0 ? [{ name: set.name, count }] : [];
  });
}

/** セットの見本を直した版（同じ出どころの版が2つあるときは、作った日時の早い方〔同じなら内部ID の小さい方〕。棚の行に入れる版と同じ。0247 の5） */
export function editedVersionOf<T extends ShelfOwn>(own: readonly T[], set: string, id: string): T | undefined {
  return own
    .filter((h) => h.sample?.origin?.set === set && h.sample.origin.id === id)
    .sort((a, b) => ((a.createdAt ?? "") !== (b.createdAt ?? "") ? ((a.createdAt ?? "") < (b.createdAt ?? "") ? -1 : 1) : a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[0];
}

/** いま開いている保存した見本の、見本の棚の行（アプリの見本を直した版なら、そのアプリの見本の行） */
export function shelfItemOf(shelf: readonly ShelfItem[], storedId: string): ShelfItem | null {
  return shelf.find((i) => i.edited?.id === storedId) ?? shelf.find((i) => i.kind === "own" && i.id === storedId) ?? null;
}

/** 自分で作った見本の見出し（事務所の共有では「事務所で作った見本」。PC の中だけと、1人で複数の PC の同期フォルダは「自分で作った見本」。0247 の2） */
export function ownSampleHeading(officeShared: boolean): string {
  return officeShared ? "事務所で作った見本" : "自分で作った見本";
}

/** 見本の棚を種類で分けた1つ（heading が null のときは見出しを出さない） */
export interface ShelfSection {
  group: string;
  heading: string | null;
  items: ShelfItem[];
}

/**
 * 見本の棚を種類ごとに分ける（0247 の2）。並びは items のまま（shelfItems の順）。行の無い種類は出さない（絞り込みで0件になった種類の見出しも出さない）。
 * 見出しは、出ている種類が2つ以上のときだけ出す（はじめて使う人〔ファイナンシアの見本だけ〕には見出しを出さない）。headings はセットの ID と OWN_GROUP → 見出し
 */
export function shelfSections(items: readonly ShelfItem[], headings: Readonly<Record<string, string>>): ShelfSection[] {
  const out: ShelfSection[] = [];
  for (const i of items) {
    const last = out[out.length - 1];
    if (last !== undefined && last.group === i.group) last.items.push(i);
    else out.push({ group: i.group, heading: null, items: [i] });
  }
  return out.length < 2 ? out : out.map((sec) => ({ ...sec, heading: headings[sec.group] ?? null }));
}

/** 見本の名前に使えない名前（アプリに入っているすべてのセットの見本の名前。本体に渡して、自分で作った見本の名前と重ならないようにする。0247 の1） */
export function reservedSampleNames(sets: readonly { samples: readonly { title: string }[] }[]): string[] {
  return sets.flatMap((set) => set.samples.map((d) => d.title));
}

/** 見本の名前を比べる形（本体と同じく前後の空白を除き NFC にそろえる） */
export const sampleNameKey = (name: string) => name.trim().normalize("NFC");

export interface ShelfFilter {
  /** 家族の形（0 はすべて） */
  family: number;
  /** 年代（0 はすべて） */
  age: number;
  /** すべてを持つ見本だけ */
  traits: readonly string[];
  /** 名前の一部（空はすべて） */
  name?: string;
}

/** 名前で探すときの比べる形（NFKC にそろえ、全角と半角・大文字と小文字を問わない） */
const searchKey = (s: string) => s.normalize("NFKC").toLowerCase();

/** 見本の名前で探す: 名前の一部が入っていれば（空白で区切った言葉は、どれも入っている物だけ） */
export function matchesSampleName(name: string, query: string): boolean {
  const n = searchKey(name);
  return searchKey(query)
    .split(/\s+/)
    .filter((w) => w !== "")
    .every((w) => n.includes(w));
}

export function filterShelf(items: readonly ShelfItem[], f: ShelfFilter): ShelfItem[] {
  return items.filter((i) => (f.family === 0 || i.family === f.family) && (f.age === 0 || i.age === f.age) && f.traits.every((t) => i.traits.includes(t)) && matchesSampleName(i.name, f.name ?? ""));
}

/** 世帯の入力から、見本の家族の形と本人の年代の初めの値を決める（FP が選び直せる） */
export function guessShape(req: EngineRequest): { family: number; age: number } {
  const ms = req.input.household.members;
  const self = ms.find((m) => m.kind === "self");
  const spouse = ms.some((m) => m.kind === "spouse");
  const child = ms.some((m) => m.kind === "child");
  const [by, bm] = (self?.birth.birthYearMonth ?? "1980-01").split("-").map(Number) as [number, number];
  const [y, m] = req.input.baseMonth.split("-").map(Number) as [number, number];
  const ageYears = y - by - (m < bm ? 1 : 0);
  const age = Math.min(7, Math.max(2, Math.floor(ageYears / 10)));
  const family = ageYears >= 65 && !child ? 5 : spouse ? (child ? 3 : 2) : child ? 4 : 1;
  return { family, age };
}
