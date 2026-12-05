// 読み手が作る「欄の表」と、列の対応付け（0034 の3）。
// - CSV の読み手も PDF の読み手も、まず欄の表（番号らしき数字を消した後）を作り、同じ列の対応付けで明細の行にする。
//   写真の文字認識（段階3）も、欄の表を作る読み手として足す
// - 列の対応付け（日付・店の名前・金額・支払い回数…がどの列か）は、見出しの並びの指紋で覚える（初回に FP が選んだものを次から使う）
// - 見出しの言葉から対応付けを推し量る。カード会社ごとの決まった形（プリセット）は、公開された説明が見つかったものだけを足す
import { categoryInfo } from "./classify/categories.ts";
import { BUILTIN } from "./classify/builtin.ts";
import { lookupBuiltin, lookupSourceCategory } from "./classify/dictionary.ts";
import { issue, type Issue } from "./issues.ts";
import { merchantKey } from "./merchant.ts";
import { MASK, NUMBER_HEADER } from "./text/mask.ts";
import { looseKey, nfkc } from "./text/normalize.ts";
import { parseAmount, parseDate, parsePlan, parseUser, parseYearMonth, truthy, type PaymentPlan } from "./text/values.ts";

/** 明細の種類: カード・銀行・家計簿アプリ */
export type SourceKind = "card" | "bank" | "app";

/** 欄の表（すべての欄は番号らしき数字を消した後） */
export interface Table {
  readonly cells: readonly (readonly string[])[];
  /** 各行の元のファイルの行（1始まり） */
  readonly lines: readonly number[];
  /** 番号らしき数字を消した欄の数 */
  readonly masked: number;
}

export type ColumnRole =
  | "date"
  | "merchant"
  | "merchantDetail"
  | "amount"
  | "withdrawal"
  | "deposit"
  | "direction"
  | "payAmount"
  | "payMonth"
  | "plan"
  | "installmentCount"
  | "installmentIndex"
  | "user"
  | "category"
  | "subCategory"
  | "memo"
  | "transfer"
  | "counted";

export const COLUMN_ROLES: readonly ColumnRole[] = ["date", "merchant", "merchantDetail", "amount", "withdrawal", "deposit", "direction", "payAmount", "payMonth", "plan", "installmentCount", "installmentIndex", "user", "category", "subCategory", "memo", "transfer", "counted"];

export const ROLE_LABELS: Record<ColumnRole, string> = {
  date: "使った日",
  merchant: "店の名前（内容・摘要）",
  merchantDetail: "店の名前の続き（摘要内容・詳細2）",
  amount: "金額（使った額。入出金が1つの欄の明細も）",
  withdrawal: "出金",
  deposit: "入金",
  direction: "入金か支払いか（入払区分）",
  payAmount: "その月に払う額",
  payMonth: "払う月",
  plan: "支払い方法・回数",
  installmentCount: "分割の回数",
  installmentIndex: "何回目",
  user: "利用者（本人・家族）",
  category: "分類・大項目（家計簿アプリ）",
  subCategory: "中項目（家計簿アプリ）",
  memo: "メモ",
  transfer: "振替の印",
  counted: "計算対象の印（0 の行は数えない）",
};

/** 列の対応付け */
export interface ColumnMapping {
  /** 見出しの行（表の何行目か。0始まり）。見出しが無い表は null */
  readonly headerRow: number | null;
  readonly columns: Readonly<Partial<Record<ColumnRole, number>>>;
  /** 金額の符号: 支払いが正の数（カード）か負の数（家計簿アプリ・入出金が1つの欄の銀行に多い） */
  readonly sign: "expensePositive" | "expenseNegative";
}

/** 覚えた形（事務所データに暗号化して持つ。0034 の5） */
export interface LearnedFormat {
  /** 見出しの並びの指紋（sha256:…） */
  readonly fingerprint: string;
  readonly kind: SourceKind;
  readonly mapping: ColumnMapping;
  /** FP が付けた形の呼び名（例: Aカードの CSV）。カード番号などは書かない */
  readonly label?: string;
  readonly at: string;
}

/** 見出しの言葉（NFKC・記号を取った形で比べる）。先に書いたものほど強い */
const HEADER_WORDS: Record<ColumnRole, { readonly exact: readonly string[]; readonly contains: readonly string[] }> = {
  date: { exact: ["利用日", "ご利用日", "利用年月日", "ご利用年月日", "取引日", "お取引日", "日付", "年月日", "購入日", "売上日", "取扱日", "入出金日", "取引年月日", "計上日", "発生日", "操作日", "利用日キャンセル日", "DATE"], contains: ["利用日", "取引日", "年月日", "日付"] },
  merchant: {
    exact: ["利用店名", "ご利用店名", "利用先", "ご利用先", "ご利用先など", "店名", "加盟店名", "利用店舗", "利用店名商品名", "ご利用店名及び商品名", "内容", "摘要", "お取引内容", "取引内容", "ご利用内容", "利用内容", "お取り扱い内容", "お取扱内容", "入出金内容", "入出金先内容", "ご利用箇所", "支払先", "店舗名", "お店", "品名", "詳細1", "DESCRIPTION", "MERCHANT"],
    contains: ["店名", "利用先", "摘要", "内容", "加盟店"],
  },
  // 銀行の明細の、摘要（振込・口座振替・カードなどの取引の種類）の後ろの相手・店の名前の欄。店の名前の欄とつなげて読む
  merchantDetail: { exact: ["摘要内容", "詳細2", "参考情報"], contains: ["摘要内容"] },
  amount: { exact: ["利用金額", "ご利用金額", "金額", "利用額", "ご利用額", "購入金額", "金額円", "支出", "支出金額", "入出金", "入出金円", "入出金額", "AMOUNT"], contains: ["利用金額", "利用額", "金額"] },
  withdrawal: { exact: ["出金", "出金金額", "出金額", "お引出し", "お引出", "お引出金額", "引出額", "お引き出し額", "払出金額", "お支払金額", "支払金額", "支払い金額", "お支払い金額"], contains: ["出金", "引出", "引き出し", "払出"] },
  deposit: { exact: ["入金", "入金金額", "入金額", "お預入れ", "お預入", "お預入金額", "預入額", "預入金額", "預り金額", "お預り金額", "預かり金額", "お預かり金額", "お預け入れ額", "受入金額", "収入"], contains: ["入金", "預入", "預り", "預かり", "預け入れ", "受入"] },
  direction: { exact: ["入払区分", "入出金区分", "取引区分", "取引名"], contains: ["入払区分", "入出金区分"] },
  payAmount: { exact: ["支払金額", "今回支払金額", "お支払金額", "今回お支払金額", "当月支払金額", "支払額", "今回支払額", "当月お支払金額", "請求金額", "今回請求額"], contains: ["支払金額", "支払額", "請求金額", "請求額"] },
  payMonth: { exact: ["支払月", "お支払月", "支払予定月", "請求月", "引落月", "引落日", "支払日", "お支払日", "支払予定日"], contains: ["支払月", "請求月", "引落"] },
  plan: { exact: ["支払区分", "支払方法", "お支払方法", "支払回数", "支払い回数", "回数", "払い方", "支払種別", "お支払区分"], contains: ["支払区分", "支払方法", "支払回数"] },
  installmentCount: { exact: ["分割回数", "分割払回数"], contains: ["分割回数"] },
  installmentIndex: { exact: ["何回目", "支払回", "回目", "今回回数"], contains: ["回目"] },
  user: { exact: ["利用者", "ご利用者", "利用者区分", "本人家族", "カード利用者", "使用者", "ご利用者区分"], contains: ["利用者", "本人家族"] },
  category: { exact: ["大項目", "分類", "カテゴリ", "カテゴリー", "費目", "項目", "大分類"], contains: ["大項目", "カテゴリ", "大分類"] },
  // 家計簿アプリの書き出しの分類の内訳（大項目の下の中項目）。仕分けの手がかりに使う（前はメモとして読んでいた）
  subCategory: { exact: ["中項目", "中分類", "小項目", "小分類", "カテゴリの内訳", "カテゴリー内訳", "内訳", "サブカテゴリ", "サブカテゴリー"], contains: ["中項目", "中分類", "内訳"] },
  memo: { exact: ["メモ", "備考", "MEMO"], contains: ["メモ", "備考"] },
  transfer: { exact: ["振替", "振替フラグ"], contains: ["振替"] },
  counted: { exact: ["計算対象"], contains: ["計算対象"] },
};

/** 種類ごとに見る役割の順番（銀行は出金・入金、カードは使った額と払う額） */
const ROLE_ORDER: Record<SourceKind, readonly ColumnRole[]> = {
  card: ["date", "merchant", "payAmount", "amount", "payMonth", "plan", "installmentCount", "installmentIndex", "user", "memo"],
  bank: ["date", "merchantDetail", "merchant", "withdrawal", "deposit", "amount", "direction", "memo"],
  app: ["counted", "date", "merchant", "amount", "category", "subCategory", "memo", "transfer", "withdrawal", "deposit"],
};

/** 金額の役割（中身が金額の列だけに推し量る） */
const MONEY_ROLES: readonly ColumnRole[] = ["amount", "withdrawal", "deposit", "payAmount"];

function roleOf(cell: string, role: ColumnRole, contains: boolean): boolean {
  const k = looseKey(cell);
  if (k === "") return false;
  // 「入出金」（1つの欄に入金と出金を符号で書く明細）は、出金・入金の言葉を含んでも出金・入金の欄にしない（金額の欄）
  if ((role === "withdrawal" || role === "deposit") && k.includes(looseKey("入出金"))) return false;
  const w = HEADER_WORDS[role];
  return contains ? w.contains.some((x) => k.includes(looseKey(x))) : w.exact.some((x) => looseKey(x) === k);
}

/** 列の中身の形（見出しの言葉だけで決めない。中身がほとんど空の列を店の名前に、文字の列を金額に推し量らない） */
export interface ColumnShape {
  /** 中身のある欄の割合（0〜1） */
  readonly filled: number;
  /** 中身のある欄のうち、金額として読める欄の割合（0〜1） */
  readonly money: number;
}

/** 表の見出しより下の欄から、列ごとの中身の形を出す（最初の200行） */
export function columnShapes(table: Table, headerRow: number | null): ColumnShape[] {
  const rows = table.cells.slice((headerRow ?? -1) + 1, (headerRow ?? -1) + 201).filter((r) => r.some((c) => c.trim() !== ""));
  const width = Math.max(0, ...rows.map((r) => r.length), ...(headerRow !== null ? [(table.cells[headerRow] ?? []).length] : []));
  return Array.from({ length: width }, (_, j) => {
    const vals = rows.map((r) => nfkc(r[j] ?? "")).filter((c) => c !== "" && c !== "-");
    return { filled: rows.length === 0 ? 1 : vals.length / rows.length, money: vals.length === 0 ? 1 : vals.filter((c) => parseAmount(c) !== null).length / vals.length };
  });
}

/** 見出しの行の言葉から、対応付けを推し量る（shapes を渡すと、中身がほとんど空の列を店の名前に、文字だけの列を金額の役割にしない） */
export function guessFromHeader(header: readonly string[], kind: SourceKind, shapes?: readonly ColumnShape[]): Partial<Record<ColumnRole, number>> {
  const used = new Set<number>();
  const out: Partial<Record<ColumnRole, number>> = {};
  const fits = (role: ColumnRole, j: number) => {
    const sh = shapes?.[j];
    if (sh === undefined) return true;
    if (role === "merchant" && sh.filled < 0.1) return false;
    if (MONEY_ROLES.includes(role) && sh.money < 0.5) return false;
    return true;
  };
  for (const contains of [false, true]) {
    for (const role of ROLE_ORDER[kind]) {
      if (out[role] !== undefined) continue;
      const i = header.findIndex((c, j) => !used.has(j) && roleOf(c, role, contains) && fits(role, j));
      if (i >= 0) {
        out[role] = i;
        used.add(i);
      }
    }
  }
  return out;
}

/**
 * 前の版で覚えた形を今の列の役割に合わせる。家計簿アプリの書き出しの中項目の列は、前は見出し「中項目」をメモとして読んでいたので、
 * 覚えた形（推し量った形も覚える）のままだと中項目が読まれない。見出しから中項目の列が分かり、その列がメモか、どの役割にも使っていないときだけ
 * 中項目に付け替える（メモは、見出しから分かる別の列が空いていればその列）。中項目の役割がもう入っている形は変えない
 */
export function upgradeLearnedMapping(m: ColumnMapping, table: Table, kind: SourceKind): ColumnMapping {
  if (kind !== "app" || m.headerRow === null || m.columns.subCategory !== undefined) return m;
  const header = table.cells[m.headerRow];
  if (header === undefined) return m;
  const g = guessFromHeader(header, kind);
  const j = g.subCategory;
  if (j === undefined) return m;
  const owner = COLUMN_ROLES.find((r) => m.columns[r] === j);
  if (owner !== undefined && owner !== "memo") return m;
  const columns: Partial<Record<ColumnRole, number>> = { ...m.columns, subCategory: j };
  if (owner === "memo") {
    delete columns.memo;
    const mj = g.memo;
    if (mj !== undefined && !Object.values(columns).includes(mj)) columns.memo = mj;
  }
  return { ...m, columns };
}

/** 見出しの言葉（どの役割でも。looseKey の形） */
const ALL_HEADER_KEYS: ReadonlySet<string> = new Set(Object.values(HEADER_WORDS).flatMap((w) => w.exact.map(looseKey)));

/**
 * 見出しの言葉だけが続いた文字（「ご利用日ご利用店名」。文字認識が近い見出しを1つの塊で返したとき）を、見出しの言葉ごとに分ける。
 * 2つ以上に分けられなければ null。分けた所は元の文字のまま返す
 */
export function splitHeaderWords(text: string): string[] | null {
  const chars = [...text];
  const keys = chars.map((ch) => looseKey(ch));
  const whole = keys.join("");
  if (whole === "" || ALL_HEADER_KEYS.has(whole)) return null;
  // looseKey の形の何文字目まで → 元の文字の何文字目まで
  const at: number[] = [];
  let n = 0;
  keys.forEach((k, i) => {
    n += [...k].length;
    at[n] = i + 1;
  });
  const key = [...whole];
  // 少ない数の言葉に分ける
  const best: (number[] | null)[] = new Array<number[] | null>(key.length + 1).fill(null);
  best[0] = [];
  for (let i = 0; i < key.length; i++) {
    const cur = best[i];
    if (cur === null || cur === undefined) continue;
    for (let j = key.length; j > i; j--) {
      if (!ALL_HEADER_KEYS.has(key.slice(i, j).join(""))) continue;
      const old = best[j];
      if (old === null || old === undefined || cur.length + 1 < old.length) best[j] = [...cur, j];
    }
  }
  const cuts = best[key.length];
  if (cuts === null || cuts === undefined || cuts.length < 2) return null;
  const out: string[] = [];
  let from = 0;
  for (const c of cuts) {
    const to = at[c] ?? chars.length;
    out.push(chars.slice(from, to).join("").trim());
    from = to;
  }
  return out.every((p) => p !== "") ? out : null;
}

/**
 * 見出しの言葉と1字だけ違う言葉（文字認識の読み違い。「お預人れ」→「お預入れ」）を、その見出しの言葉にする（3字以上で、1つに決まるときだけ）。
 * 見出しの言葉そのもの・決まらないときは null
 */
export function nearHeaderWord(text: string): string | null {
  const k = [...looseKey(text)];
  if (k.length < 3 || ALL_HEADER_KEYS.has(k.join(""))) return null;
  const hits = new Set<string>();
  for (const w of Object.values(HEADER_WORDS).flatMap((x) => x.exact)) {
    const t = [...looseKey(w)];
    if (t.length !== k.length) continue;
    if (t.filter((ch, i) => ch !== k[i]).length === 1) hits.add(w);
  }
  return hits.size === 1 ? ([...hits][0] as string) : null;
}

function headerScore(row: readonly string[], kind: SourceKind): number {
  const g = guessFromHeader(row, kind);
  const has = (r: ColumnRole) => g[r] !== undefined;
  if (!has("date")) return 0;
  if (!(has("amount") || has("withdrawal") || has("deposit") || has("payAmount"))) return 0;
  return Object.keys(g).length;
}

/** 見出しの行を探す（最初の30行のうち、見出しの言葉が最も多く当たる行） */
export function findHeaderRow(table: Table, kind: SourceKind): number | null {
  let best: { row: number; score: number } | null = null;
  const n = Math.min(table.cells.length, 30);
  for (let i = 0; i < n; i++) {
    const s = headerScore(table.cells[i] as readonly string[], kind);
    if (s >= 2 && (best === null || s > best.score)) best = { row: i, score: s };
  }
  return best?.row ?? null;
}

const enc = new TextEncoder();

async function sha256(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", enc.encode(text));
  return `sha256:${[...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** 見出しの並びの指紋（種類＋見出しの言葉をそろえた形の並び）。見出しが無い表は列の数と欄の形から */
export async function headerFingerprint(table: Table, headerRow: number | null, kind: SourceKind): Promise<string> {
  if (headerRow !== null) return sha256(`${kind}\u001e${(table.cells[headerRow] ?? []).map(looseKey).join("\u001f")}`);
  const sample = table.cells.slice(0, 5).map((r) => r.map((c) => (parseDate(c) !== null ? "D" : parseAmount(c) !== null ? "N" : c === "" ? "_" : "T")).join(""));
  return sha256(`${kind}\u001e#nohead\u001e${sample.join("\u001f")}`);
}

/** 見出しの無い表の推し量り: 日付として読める列・金額として読める列・文字の列 */
function guessFromContent(table: Table, kind: SourceKind): Partial<Record<ColumnRole, number>> {
  const head = table.cells.slice(0, 50);
  const width = Math.max(0, ...head.map((r) => r.length));
  // 欄の少ない行（明細の前の名義・カードの名前の行など）は見ない（見出しの無い三井住友カードの書き出しの1行目は3つの欄、明細の行は7つ）
  const rows = head.filter((r) => r.length * 2 > width);
  const ratio = (j: number, f: (c: string) => boolean) => {
    const vals = rows.map((r) => r[j] ?? "").filter((c) => c.trim() !== "");
    return vals.length === 0 ? 0 : vals.filter(f).length / vals.length;
  };
  const out: Partial<Record<ColumnRole, number>> = {};
  for (let j = 0; j < width; j++) if (out.date === undefined && ratio(j, (c) => parseDate(c, 2000) !== null) > 0.8) out.date = j;
  const amounts: number[] = [];
  for (let j = 0; j < width; j++) if (j !== out.date && ratio(j, (c) => parseAmount(c) !== null) > 0.8) amounts.push(j);
  let bestText = -1;
  let bestLen = 0;
  for (let j = 0; j < width; j++) {
    if (j === out.date || amounts.includes(j)) continue;
    const len = rows.reduce((n, r) => n + nfkc(r[j] ?? "").length, 0);
    if (len > bestLen) {
      bestLen = len;
      bestText = j;
    }
  }
  if (bestText >= 0) out.merchant = bestText;
  if (kind === "bank" && amounts.length >= 2) {
    out.withdrawal = amounts[0] as number;
    out.deposit = amounts[1] as number;
  } else if (amounts.length >= 1) out.amount = amounts[0] as number;
  return out;
}

/** 対応付けを推し量る（見出しがあれば見出しの言葉、無ければ欄の形から） */
export function guessMapping(table: Table, kind: SourceKind): ColumnMapping {
  const headerRow = findHeaderRow(table, kind);
  const columns = headerRow !== null ? guessFromHeader(table.cells[headerRow] as readonly string[], kind, columnShapes(table, headerRow)) : guessFromContent(table, kind);
  // 銀行の明細で、出金の列と「金額」の列があり入金の列が無いときは、その「金額」の列を入金とみなす（出金の列がある明細の残りの金額の列は入金。
  // 「金額」を使った額として先に読むと、入金が支出になる）
  // 「摘要」が無く「摘要内容」だけの銀行の明細は、摘要内容を店の名前にする（2026-12-05 の再点検）
  if (columns.merchant === undefined && columns.merchantDetail !== undefined) {
    columns.merchant = columns.merchantDetail;
    delete columns.merchantDetail;
  }
  if (kind === "bank" && columns.withdrawal !== undefined && columns.amount !== undefined && columns.deposit === undefined) {
    columns.deposit = columns.amount;
    delete columns.amount;
  }
  return { headerRow, columns, sign: guessSign(table, headerRow, columns, kind) };
}

function guessSign(table: Table, headerRow: number | null, columns: Partial<Record<ColumnRole, number>>, kind: SourceKind): ColumnMapping["sign"] {
  const j = columns.amount;
  if (j === undefined || kind === "card") return "expensePositive";
  // 家計簿アプリの分類の欄があり、収入の分類の行とそれ以外の行の符号が逆のときは、収入の行の符号で決める（収入が正なら、支出は負の数）。
  // 行の少ない書き出しでも取り違えない。収入も支出も正の数の書き出しは、この決め方を使わない（2026-12-05 の再点検）
  const cj = columns.category;
  if (kind === "app" && cj !== undefined) {
    const body = table.cells.slice((headerRow ?? -1) + 1, (headerRow ?? -1) + 201);
    const signOf = (rows: readonly (readonly string[])[]) => {
      const v = rows.map((r) => parseAmount(r[j] ?? "")).filter((x): x is number => x !== null && x !== 0);
      if (v.length === 0) return 0;
      const pos = v.filter((x) => x > 0).length;
      return pos * 2 > v.length ? 1 : pos * 2 < v.length ? -1 : 0;
    };
    const isIncome = (r: readonly string[]) => lookupSourceCategory(r[cj] ?? "") === "income";
    const inc = signOf(body.filter(isIncome));
    const rest = signOf(body.filter((r) => !isIncome(r)));
    // 収入でない行の符号が同数（決まらない）ときも、収入の行の符号で決める（2回目の再点検）
    if (inc !== 0 && rest !== inc) return inc > 0 ? "expenseNegative" : "expensePositive";
  }
  // 銀行の「入出金」の1つの欄は、出金が負の数（楽天銀行の形など）。家計簿アプリの「金額」も支出が負の数のことが多いが、中身で決める
  if (kind === "bank" && headerRow !== null && looseKey(table.cells[headerRow]?.[j] ?? "").includes(looseKey("入出金"))) return "expenseNegative";
  const vals = table.cells.slice((headerRow ?? -1) + 1, (headerRow ?? -1) + 201).map((r) => parseAmount(r[j] ?? "")).filter((v): v is number => v !== null && v !== 0);
  if (vals.length === 0) return "expensePositive";
  return vals.filter((v) => v < 0).length / vals.length > 0.6 ? "expenseNegative" : "expensePositive";
}

/** 対応付けの検査（使った日・店の名前・金額のどれかの列が要る。列の番号が表の中にあり、同じ列を2つの役割に使わない） */
export function checkMapping(m: ColumnMapping, width: number): string[] {
  const out: string[] = [];
  const c = m.columns;
  if (c.date === undefined) out.push("使った日の列を選んでください");
  if (c.merchant === undefined) out.push("店の名前（内容・摘要）の列を選んでください");
  if (c.amount === undefined && c.withdrawal === undefined && c.deposit === undefined && c.payAmount === undefined) out.push("金額の列を選んでください");
  const seen = new Map<number, ColumnRole>();
  for (const role of COLUMN_ROLES) {
    const j = c[role];
    if (j === undefined) continue;
    if (!Number.isInteger(j) || j < 0 || j >= width) out.push(`${ROLE_LABELS[role]}の列が表の外です`);
    const prev = seen.get(j);
    if (prev !== undefined) out.push(`${ROLE_LABELS[prev]}と${ROLE_LABELS[role]}に同じ列を選んでいます`);
    seen.set(j, role);
  }
  return out;
}

/** 読み手が返す明細の1行（番号らしき数字は消した後。元の行の文字そのものは持たない） */
export interface ReadRow {
  /** 元のファイルの行（1始まり） */
  readonly line: number;
  /** 使った日（YYYY-MM-DD） */
  readonly date: string;
  /** 店の名前（表示用。番号を消し、振込の相手の名前を外した後） */
  readonly merchant: string;
  /** 金額（円）。支出が正、返品・取り消し・入金が負 */
  readonly amount: number;
  /** 金額が「その月に払う額」から来た（使った額の列が無い） */
  readonly fromPayment?: true;
  readonly payMonth?: string;
  readonly payAmount?: number;
  readonly plan?: PaymentPlan;
  readonly cardUser?: "self" | "family";
  /** 家計簿アプリの分類・大項目（番号を消した後） */
  readonly sourceCategory?: string;
  /** 家計簿アプリの中項目（番号を消した後）。大項目と組で仕分けの手がかりにする */
  readonly sourceSubCategory?: string;
  /** 振替の印（家計簿アプリ） */
  readonly transfer?: true;
  readonly memo?: string;
  /** 年の無い日付を補った */
  readonly yearGuessed?: true;
  /** 写真・スクショの文字の読み取りが不確か（読み違いを直した・2回の読みが食い違った・確からしさが低い。0034 の段階3）。FP が確かめれば外す */
  readonly readUncertain?: true;
}

/**
 * 合計・小計などの行（明細ではない）。欄の文字を looseKey でそろえ、文字と数字のほかを外した形で比べる
 * （「【合計】」「合 計」「＜小計＞」「合計（5件）」もそろう。ひらがなはカタカナになる）。
 * - 「合計」「小計」「総計」で終わる（「ご利用合計」「ショッピング合計」「ご本人様ご利用分合計」「ご利用金額合計」。後ろの件数は許す）
 * - 請求・支払の額だけの欄（「ご請求額」「今回ご請求金額」「当月お支払金額」）、残高・繰越の欄
 * 「合計屋 みなみ店」のように合計の言葉で始まる店の名前は、明細として読む
 */
const TOTAL_KEYS = [
  /^.{0,20}?(?:合計|小計|総計|TOTAL|SUBTOTAL)(?:額|金額)?(?:\d{1,5}件|\d{1,9}円)?$/u,
  /^(?:今回|当月|前回|次回)?[ゴオ]?(?:請求|支払イ?)(?:金)?額$/u,
  /^(?:前回|今回|前日|本日|前月|当月|次月|月末)?(?:繰越)?残高$/u,
  /^(?:前月|次月|前回)?繰越(?:金|額)?$/u,
];

export function isTotalRow(text: string): boolean {
  const k = looseKey(text).replace(/[^\p{L}\p{N}]/gu, "");
  return k !== "" && TOTAL_KEYS.some((re) => re.test(k));
}

/** 振込・送金の相手の名前は残さない（0012。前の言葉だけ残す） */
const TRANSFER_PREFIX = /^(振込|振替|送金|フリコミ|フリカエ|ソウキン|ﾌﾘｺﾐ|ﾌﾘｶｴ|仕送り|PAYPAY送金|ペイペイ送金)(?:[\s:：*＊/／]|$)/iu;

/** 振込・送金の言葉（行のどこにあっても、その後ろは相手の名前として残さない。振替は口座振替の会社の名前を残すので前の言葉のときだけ） */
const TRANSFER_WORD = /(振込|送金|フリコミ|ソウキン|仕送り)([A-Za-z0-9]*)/iu;
const FEE_WORD = /手数料|テスウリヨウ|テスウリョウ/u;

/**
 * 店の名前の欄の後始末（振込の相手の名前を外す）。銀行・家計簿アプリの行で、振込・送金の言葉があれば、その言葉（と続く英数字。「振込IB1」）までを
 * 残して後ろを外す（「ネット振込 ○○」「ことら送金 ○○」「振込1 ○○」も。2026-12-05 の再点検）。振込手数料の行はそのまま
 */
export function sanitizeMerchant(kind: SourceKind, text: string): string {
  const s = nfkc(text);
  if (kind === "card" || FEE_WORD.test(s)) return s;
  const w = TRANSFER_WORD.exec(s);
  if (w !== null) return `${s.slice(0, w.index + w[0].length)}（相手の名前は残しません）`;
  const m = TRANSFER_PREFIX.exec(s);
  if (m !== null) return `${m[1] as string}（相手の名前は残しません）`;
  return s;
}

/** 銀行・家計簿アプリの入金の行の店の名前（相手の名前を残さないときの言葉） */
export const DEPOSIT_MERCHANT = "入金（相手の名前は残しません）";

/**
 * 銀行・家計簿アプリの入金（負の行）の店の名前。給与・振込の入金の相手は会社名・人の名前なので残さない（0012）。
 * - そのまま残す: 同梱の辞書の支出の店（電気・ガスの返金など）、家計簿アプリの分類が支出の項目の行（返品・返金）、辞書の言葉だけの行（「ATM」「利息」）
 * - 前の言葉だけ残す: 「給与 ○○商事」のように、前の言葉が同梱の辞書の収入・振替・現金の言葉 →「給与（相手の名前は残しません）」
 * - ほかは「入金（相手の名前は残しません）」
 */
function depositName(merchant: string, kind: SourceKind, sourceCategory: string, sourceSub: string): string {
  const spend = (c: Parameters<typeof categoryInfo>[0] | null) => c !== null && categoryInfo(c).group !== "income" && categoryInfo(c).group !== "transfer";
  if (kind === "app" && spend(lookupSourceCategory(sourceCategory === "" ? undefined : sourceCategory, sourceSub === "" ? undefined : sourceSub))) return merchant;
  const words = merchant.split(/[\s*:：/／]+/u).filter((w) => w !== "");
  const head = words[0] ?? "";
  // 支出の店の返金（電気・ガスなど）: 1語ならそのまま、後ろに言葉が続く行（「イオン ハナコ」）は前の言葉だけ
  const hs = head === "" ? null : lookupBuiltin(merchantKey(head), false);
  if (hs !== null && spend(hs.category) && hs.category !== "cash") return words.length === 1 ? merchant : `${head}（相手の名前は残しません）`;
  // 収入・振替・現金の言葉: 辞書の言葉そのものの行（「ATM」「利息」）は残し、辞書の言葉で始まる行（「給与ヤマダショウジ」「給与 ○○」）は辞書の言葉だけ
  const hk = merchantKey(head);
  const word = DEPOSIT_WORDS().find((x) => hk.startsWith(x.key));
  if (word !== undefined) return words.length === 1 && hk === word.key ? merchant : `${word.text}（相手の名前は残しません）`;
  return DEPOSIT_MERCHANT;
}

/** 同梱の辞書の収入・振替・現金の言葉（店の鍵の形の長い順） */
let depositWords: { key: string; text: string }[] | null = null;
function DEPOSIT_WORDS(): { key: string; text: string }[] {
  depositWords ??= BUILTIN.filter(([, c]) => c === "income" || c === "transfer" || c === "cash")
    .map(([p]) => ({ key: merchantKey(p), text: p }))
    .filter((x) => x.key !== "")
    .sort((a, b) => b.key.length - a.key.length);
  return depositWords;
}

/** 入金か支払いかの欄（入払区分・取引名）の値: 入金なら "in"、支払いなら "out"、分からなければ null */
function directionOf(raw: string): "in" | "out" | null {
  const s = nfkc(raw);
  if (s === "") return null;
  // 「購入」の「入」を入金と読まない（1文字の「入」と、入金の言葉だけ）
  if (s === "入" || /入金|預入|預け入れ|受入/u.test(s)) return "in";
  if (s === "払" || s === "出" || /支払|出金|払出|引出|引き出し|購入/u.test(s)) return "out";
  return null;
}

/** 年の無い日付を補う年: 同じ表の年つきの日付のうち一番多い年（無ければ undefined。そのときは外の手がかりの年を使う） */
function inferYear(table: Table, col: number, start: number): number | undefined {
  const counts = new Map<number, number>();
  for (let i = start; i < table.cells.length; i++) {
    const d = parseDate(table.cells[i]?.[col] ?? "");
    if (d !== null) {
      const y = Number(d.date.slice(0, 4));
      counts.set(y, (counts.get(y) ?? 0) + 1);
    }
  }
  let best: number | undefined;
  let n = 0;
  for (const [y, c] of counts) if (c > n) [best, n] = [y, c];
  return best;
}

/** 年の書かれていない日付（月日だけ）の行の数と、いちばん新しい月日 */
export interface Yearless {
  readonly rows: number;
  /** いちばん新しい月日（MM-DD）。月日を1年の輪に並べ、いちばん長い間（使っていない期間）の前の月日（11/05〜02/10 の明細なら 02-10） */
  readonly end: string;
}

/** 年の書かれていない日付の行を数え、いちばん新しい月日を出す（無ければ null） */
export function yearlessDates(table: Table, col: number, start: number): Yearless | null {
  const days = new Set<number>();
  let rows = 0;
  for (let i = start; i < table.cells.length; i++) {
    const raw = table.cells[i]?.[col] ?? "";
    if (parseDate(raw) !== null) continue;
    // うるう年（2000年）で読み、1月1日からの日の番号にする
    const d = parseDate(raw, 2000);
    if (d === null || !d.yearGuessed) continue;
    rows++;
    days.add((Date.parse(`${d.date}T00:00:00Z`) - Date.UTC(2000, 0, 1)) / 86_400_000);
  }
  if (rows === 0) return null;
  const sorted = [...days].sort((a, b) => a - b);
  // いちばん長い間の前の日がいちばん新しい日（輪の切れ目。年をまたがなければ最後の日の後ろの間）
  let endAt = sorted.length - 1;
  let gap = (sorted[0] as number) + 366 - (sorted[endAt] as number);
  for (let k = 0; k < sorted.length - 1; k++) {
    const g = (sorted[k + 1] as number) - (sorted[k] as number);
    if (g > gap) [gap, endAt] = [g, k];
  }
  const end = new Date(Date.UTC(2000, 0, 1) + (sorted[endAt] as number) * 86_400_000).toISOString().slice(5, 10);
  return { rows, end };
}

export interface TableRowsResult {
  readonly rows: ReadRow[];
  readonly issues: Issue[];
  /** 明細として読まなかった行の数（合計の行・空の行など） */
  readonly skipped: number;
  /** 年の書かれていない日付があり、表の中の日付から年を決められなかった（年は外の手がかりの年。無ければ読めない） */
  readonly yearless?: Yearless;
}

/** 欄の表を、列の対応付けで明細の行にする */
export function tableToRows(table: Table, m: ColumnMapping, kind: SourceKind, hint: { readonly year?: number; readonly notAfter?: string } = {}): TableRowsResult {
  const c = m.columns;
  const rows: ReadRow[] = [];
  const issues: Issue[] = [];
  let skipped = 0;
  const start = m.headerRow === null ? 0 : m.headerRow + 1;
  const dateCol = c.date as number;
  const tableYear = inferYear(table, dateCol, start);
  const year = tableYear ?? hint.year;
  // 表の中に年が無い明細（月日だけ）: 外の手がかりの年を、いちばん新しい月日の年として読む。それより後の月日は前の年（11/05〜02/10 の明細の 11/05 は前の年）
  const yearless = tableYear === undefined ? yearlessDates(table, dateCol, start) : null;
  const notAfter = hint.notAfter ?? (yearless !== null && year !== undefined ? `${year}-${yearless.end}` : undefined);
  const cell = (r: readonly string[], role: ColumnRole): string => {
    const j = c[role];
    return j === undefined ? "" : nfkc(r[j] ?? "");
  };
  let missingYear = 0;
  let reiwa = 0;
  let notCounted = 0;
  let noMerchant = 0;
  for (let i = start; i < table.cells.length; i++) {
    const r = table.cells[i] as readonly string[];
    const line = table.lines[i] ?? i + 1;
    // 店の名前: 店の名前の欄と、その続きの欄（摘要内容など）をつなげる。どちらも空ならメモの欄
    const merchantRaw = [cell(r, "merchant"), cell(r, "merchantDetail")].filter((x) => x !== "" && x !== "-").join(" ") || cell(r, "memo");
    if (isTotalRow(merchantRaw) || isTotalRow(cell(r, "date"))) {
      skipped++;
      continue;
    }
    const dateRaw = cell(r, "date");
    let d = parseDate(dateRaw, year);
    // 年を補った日付が明細の日付より後になるとき（1月の明細の12月の利用など）は前の年
    if (d !== null && d.yearGuessed && notAfter !== undefined && d.date > notAfter && year !== undefined) d = parseDate(dateRaw, year - 1);
    let amount: number | null = null;
    let fromPayment = false;
    const sgn = m.sign === "expenseNegative" ? -1 : 1;
    if (c.amount !== undefined) {
      const a = parseAmount(cell(r, "amount"));
      if (a !== null) amount = a * sgn;
      // 入金か支払いかの欄があれば、金額（いつも正の数の明細）の向きをその欄で決める
      const dir = c.direction !== undefined ? directionOf(cell(r, "direction")) : null;
      if (amount !== null && dir !== null) amount = dir === "in" ? -Math.abs(amount) : Math.abs(amount);
    }
    // 金額の欄が空か 0 の行は、出金・入金の欄で読む（家計簿アプリの「支出」「収入」が別の欄の書き出しは、収入の行の支出が 0）
    if ((amount === null || amount === 0) && (c.withdrawal !== undefined || c.deposit !== undefined)) {
      const w = parseAmount(cell(r, "withdrawal"));
      const dep = parseAmount(cell(r, "deposit"));
      if (w !== null || dep !== null) amount = (w ?? 0) - (dep ?? 0);
    }
    const pay = c.payAmount !== undefined ? parseAmount(cell(r, "payAmount")) : null;
    if (amount === null && pay !== null) {
      amount = pay;
      fromPayment = true;
    }
    if (d === null && amount === null) {
      skipped++;
      continue;
    }
    // 家計簿アプリの「計算対象」が 0 の行（アプリの中で集計から外した行）は数えない
    if (c.counted !== undefined && d !== null && amount !== null && /^0$|^いいえ$|^FALSE$|^×$/iu.test(cell(r, "counted"))) {
      notCounted++;
      continue;
    }
    // 金額が 0 の行（振替だけの行・0円の調整）は明細として読まない
    if (amount === 0) {
      skipped++;
      continue;
    }
    if (d === null) {
      if (dateRaw !== "" && /^\d{1,2}[/.\-月]\d{1,2}日?$/u.test(dateRaw)) missingYear++;
      else issues.push(issue("warning", "S_ROW_DATE", `使った日が読めない行を飛ばしました（${line}行目）`, line));
      continue;
    }
    if (amount === null) {
      issues.push(issue("warning", "S_ROW_AMOUNT", `金額が読めない行を飛ばしました（${line}行目）`, line));
      continue;
    }
    let plan: PaymentPlan | null = c.plan !== undefined ? parsePlan(cell(r, "plan")) : null;
    if (c.installmentCount !== undefined) {
      const n = Number(cell(r, "installmentCount").replace(/回$/u, ""));
      if (Number.isInteger(n) && n > 1 && n <= 120) {
        const idx = Number(cell(r, "installmentIndex").replace(/回目?$/u, ""));
        plan = Number.isInteger(idx) && idx >= 1 && idx <= n ? { kind: "installment", count: n, index: idx } : { kind: "installment", count: n };
      }
    } else if (plan?.kind === "installment" && plan.index === undefined && c.installmentIndex !== undefined) {
      const idx = Number(cell(r, "installmentIndex").replace(/回目?$/u, ""));
      if (Number.isInteger(idx) && idx >= 1 && idx <= plan.count) plan = { ...plan, index: idx };
    }
    const payMonth = c.payMonth !== undefined ? parseYearMonth(cell(r, "payMonth"), year) : null;
    const user = c.user !== undefined ? parseUser(cell(r, "user")) : null;
    const category = cell(r, "category");
    const subCategory = cell(r, "subCategory");
    let memo = cell(r, "memo");
    let merchant = sanitizeMerchant(kind, merchantRaw);
    // 銀行・家計簿アプリの入金の行は、相手の名前（給与の会社・振込の人）を残さない（メモにも書かれることがあるので、メモも残さない）
    if (kind !== "card" && amount < 0 && !merchant.endsWith("（相手の名前は残しません）")) {
      const named = depositName(merchant, kind, category, subCategory);
      if (named !== merchant) {
        merchant = named;
        memo = "";
      }
    }
    if (merchant === "") noMerchant++;
    if (d.reiwa === true) reiwa++;
    rows.push({
      line,
      date: d.date,
      merchant,
      amount,
      ...(fromPayment ? { fromPayment: true as const } : {}),
      ...(payMonth !== null ? { payMonth } : {}),
      ...(pay !== null && !fromPayment ? { payAmount: pay } : {}),
      ...(plan !== null ? { plan } : {}),
      ...(user !== null ? { cardUser: user } : {}),
      ...(category !== "" ? { sourceCategory: category } : {}),
      ...(subCategory !== "" ? { sourceSubCategory: subCategory.slice(0, 60) } : {}),
      ...(c.transfer !== undefined && truthy(cell(r, "transfer")) ? { transfer: true as const } : {}),
      ...(memo !== "" ? { memo } : {}),
      ...(d.yearGuessed ? { yearGuessed: true as const } : {}),
    });
  }
  if (missingYear > 0) issues.push(issue("warning", "S_ROW_YEAR", `年の書かれていない日付が ${missingYear} 行あり、年を決められませんでした。明細の年を選んでから読み直してください`));
  if (reiwa > 0) issues.push(issue("warning", "S_ROW_REIWA", `2桁の年の日付（${reiwa}行）を令和の年として読みました（例: 08 → 令和8年＝2026年）。西暦の年なら、4桁の年で書き出し直してください`));
  if (notCounted > 0) issues.push(issue("info", "S_ROW_NOT_COUNTED", `「計算対象」が 0 の行を ${notCounted} 行、数えずに飛ばしました（家計簿アプリの中で集計から外した行）`));
  if (noMerchant > 0 && noMerchant * 2 >= rows.length) issues.push(issue("warning", "S_ROW_NO_MERCHANT", `店の名前が空の行が ${noMerchant} 行あります。店の名前（内容・摘要）の列を確認してください`));
  if (rows.length === 0) issues.push(issue("error", "S_NO_ROWS", "明細の行を1行も読めませんでした。列の対応付けを確認してください"));
  return { rows, issues, skipped, ...(yearless !== null ? { yearless } : {}) };
}

/**
 * 年・月・日が別の欄の日付（「操作日(年),操作日(月),操作日(日)」「取扱日付 年,取扱日付 月,取扱日付 日」（間は全角の空白））を、年の欄に「2026/10/03」の形で
 * つなげる（見出しは「操作日」のように年の言葉を外す）。月・日の欄はそのまま残す（使わない）。最初の30行の見出しらしい行だけを見る
 */
export function joinSplitDates(cells: string[][]): string[][] {
  const n = Math.min(cells.length, 30);
  for (let h = 0; h < n; h++) {
    const head = (cells[h] ?? []).map(looseKey);
    const triples: { j: number; prefix: string }[] = [];
    for (let j = 0; j + 2 < head.length; j++) {
      const [a, b, c] = [head[j] as string, head[j + 1] as string, head[j + 2] as string];
      if (!a.endsWith("年") || !b.endsWith("月") || !c.endsWith("日")) continue;
      const p = a.slice(0, -1);
      if (b.slice(0, -1) === p && c.slice(0, -1) === p) triples.push({ j, prefix: p });
    }
    if (triples.length === 0) continue;
    const out = cells.map((r) => [...r]);
    for (const { j, prefix } of triples) {
      (out[h] as string[])[j] = prefix;
      for (let i = h + 1; i < out.length; i++) {
        const r = out[i] as string[];
        const [y, m, d] = [nfkc(r[j] ?? ""), nfkc(r[j + 1] ?? ""), nfkc(r[j + 2] ?? "")];
        if (/^\d{4}$/u.test(y) && /^\d{1,2}$/u.test(m) && /^\d{1,2}$/u.test(d)) r[j] = `${y}/${m}/${d}`;
      }
    }
    return out;
  }
  return cells;
}

/** 列ごと消す列（見出しが口座番号・カード番号など、または全部の行が同じ7桁以上の数字）を消した表にする */
export function maskNumberColumns(cells: string[][], headerRow: number | null): { cells: string[][]; masked: number } {
  const width = Math.max(0, ...cells.map((r) => r.length));
  let masked = 0;
  const kill = new Set<number>();
  for (let j = 0; j < width; j++) {
    const head = headerRow !== null ? (cells[headerRow]?.[j] ?? "") : "";
    if (head !== "" && NUMBER_HEADER.test(nfkc(head)) && !/回数|回目/u.test(head)) kill.add(j);
    const vals = cells.slice(headerRow === null ? 0 : headerRow + 1).map((r) => nfkc(r[j] ?? "")).filter((v) => v !== "");
    if (vals.length >= 2 && vals.every((v) => v === vals[0]) && /^[\d\-\s*]{7,}$/u.test(vals[0] as string) && (vals[0] as string).replace(/\D/gu, "").length >= 7) kill.add(j);
  }
  if (kill.size === 0) return { cells, masked };
  const out = cells.map((r, i) =>
    r.map((v, j) => {
      if (!kill.has(j) || i === headerRow || v.trim() === "") return v;
      masked++;
      return MASK;
    }),
  );
  return { cells: out, masked };
}
