// 読み手（0034 の3）。明細のファイルを「欄の表」にする部品を差し替えられる形にする。
// - 段階1: CSV（カード・銀行・家計簿アプリ）と、文字の入った PDF
// - 段階2（会計ソフトの試算表）は、同じ形の読み手を DEFAULT_READERS に足す。段階3（写真・スクショ・画像だけの PDF の文字認識）の読み手は
//   ocr.ts（文字を読む関数をアプリ本体から受け取るので、使う側が readers に足す）
// - 読み手は、表のすべての欄を maskCell に通してから返す。そのあと見出しを見て、番号の列を列ごと消す（maskNumberColumns）。
//   元のファイルのバイト列は readStatement の外へ出さず、指紋（SHA-256）と大きさだけを返す（元のファイルは保存しない）
import { balanceCheck } from "./balance.ts";
import { CsvError, parseCsv } from "./csv/parse.ts";
import { issue, type Issue } from "./issues.ts";
import { PdfError } from "./pdf/objects.ts";
import { assemblePages } from "./layout.ts";
import type { OcrInfo } from "./ocr.ts";
import { extractPdfItems } from "./pdf/text.ts";
import { checkMapping, findHeaderRow, guessMapping, headerFingerprint, isTotalRow, joinSplitDates, maskNumberColumns, tableToRows, upgradeLearnedMapping, type ColumnMapping, type LearnedFormat, type ReadRow, type SourceKind, type Table } from "./table.ts";
import { decodeText, type Encoding } from "./text/decode.ts";
import { nfkc } from "./text/normalize.ts";
import { maskCell, maskCellLoose } from "./text/mask.ts";
import { parseAmount, parseDate, parsePlan } from "./text/values.ts";

/** 1つのファイルの大きさの上限（10MB。ヒアリングシートと同じ） */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;

export interface ReaderTable {
  readonly table: Table;
  readonly encoding?: Encoding;
  readonly issues: readonly Issue[];
  /** 読み手が決めた対応付け（PDF の見出しの無い明細を、日付・店・金額の形で読んだとき） */
  readonly fixedMapping?: ColumnMapping;
  /** 明細に書かれた日付（お支払日・発行日など）。年の無い日付の年を補い、この日より後にならないようにする */
  readonly statementDate?: string;
  /** 明細に書かれた期間（「ご利用期間 2026年9月16日〜2026年10月15日」）。取り込みの期間の初期値にする */
  readonly statementPeriod?: { readonly from: string; readonly to: string };
  /** 文字認識の結果（英字の O・I・l も数字とみなして番号を消す。readStatement でもその形でもう一度通す） */
  readonly loose?: true;
  /** 読み取りが不確かな行（表の lines の番号）。読んだ行に readUncertain の印を付ける */
  readonly uncertain?: readonly number[];
  /** 文字認識の補い（読んだ形・合計・傾きなど） */
  readonly ocr?: OcrInfo;
  /** この読み手では読めない（文字の入っていない PDF など）。次に合う読み手があればそちらで読む */
  readonly next?: true;
}

/** 読み手（差し替えられる部品） */
export interface StatementReader {
  readonly id: string;
  /** 読み方を変えたら上げる（取り込みの記録に残す） */
  readonly version: number;
  readonly label: string;
  /** このファイルを読めるか（0〜1。一番大きい読み手を使う） */
  accepts(bytes: Uint8Array, fileName?: string): number;
  table(bytes: Uint8Array, kind: SourceKind): Promise<ReaderTable>;
}

function maskTable(cells: string[][], loose = false): { cells: string[][]; masked: number } {
  let masked = 0;
  const out = cells.map((r) =>
    r.map((c) => {
      const m = loose ? maskCellLoose(c) : maskCell(c);
      if (m.masked) masked++;
      return m.text;
    }),
  );
  return { cells: out, masked };
}

const startsWith = (b: Uint8Array, s: string) => s.split("").every((ch, i) => b[i] === ch.charCodeAt(0));

export const csvReader: StatementReader = {
  id: "csv",
  version: 1,
  label: "CSV（カード・銀行・家計簿アプリ）",
  accepts(bytes, fileName) {
    if (startsWith(bytes, "%PDF") || startsWith(bytes, "PK")) return 0;
    if (fileName !== undefined && /\.(csv|tsv|txt)$/iu.test(fileName)) return 0.9;
    // UTF-16（BOM つき）の CSV は 0 のバイトを含む
    if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) return 0.9;
    // 文字だけのファイル（制御文字が無い）なら読んでみる
    const head = bytes.subarray(0, 512);
    return head.some((c) => c < 0x09) ? 0 : 0.5;
  },
  async table(bytes) {
    const dec = decodeText(bytes);
    const issues: Issue[] = [];
    let parsed: ReturnType<typeof parseCsv>;
    try {
      parsed = parseCsv(dec.text);
    } catch (e) {
      if (e instanceof CsvError) return { table: { cells: [], lines: [], masked: 0 }, encoding: dec.encoding, issues: [issue("error", "S_TOO_MANY_ROWS", "行か列が多すぎるため読みませんでした（2万行・100列まで）")] };
      throw e;
    }
    if (dec.text.includes("�")) issues.push(issue("warning", "S_ENCODING", "読めない文字がありました。文字コードを確認してください"));
    if (parsed.unclosedQuote !== undefined) {
      const at = parsed.unclosedQuote;
      issues.push(issue("warning", "S_CSV_QUOTE", `${at}行目の二重引用符（"）が閉じていないため、その行から後ろの行を読めていません。元のファイルを確認してください`, at));
    }
    const m = maskTable(parsed.cells);
    return { table: { cells: m.cells, lines: parsed.lines, masked: m.masked }, encoding: dec.encoding, issues };
  },
};

/**
 * PDF の行のうち、明細の行らしいもの（最初の欄が日付・最後の欄が金額）を [日付, 店, 支払い方法, 金額] の表にする。
 * 銀行の明細（kind が bank）で、行の終わりに金額らしい欄が2つ以上あれば、最後を残高とみなし、その前を金額にする。
 * 入金か出金かは前の行の残高との差で決め（上から・下からの合う行の多い向き）、決められない行は uncertain に入れる
 */
export function fallbackRows(lines: string[][], kind?: SourceKind): { cells: string[][]; lines: number[]; uncertain?: number[] } {
  const cells: string[][] = [];
  const at: number[] = [];
  const bank: { line: number; amount: number; balance: number | null }[] = [];
  lines.forEach((ln, i) => {
    if (ln.length < 2) return;
    let first = ln[0] as string;
    let rest = ln.slice(1);
    // 「10/03 セブン-イレブン」のように日付と店が1つの欄にくっついたとき
    const glued = /^(\S+)\s+(.+)$/u.exec(first);
    if (parseDate(first, 2000) === null && glued !== null && parseDate(glued[1] as string, 2000) !== null) {
      first = glued[1] as string;
      rest = [glued[2] as string, ...rest];
    }
    let last = rest[rest.length - 1] as string;
    if (parseDate(first, 2000) === null || parseAmount(last) === null || rest.length < 2) return;
    let balance: number | null = null;
    if (kind === "bank" && rest.length >= 3 && parseAmount(rest[rest.length - 2] as string) !== null) {
      balance = parseAmount(last);
      rest = rest.slice(0, -1);
      last = rest[rest.length - 1] as string;
    } else if (kind === "bank" && rest.length === 2 && isTotalRow(rest[0] as string)) {
      // 「前月繰越 358,000」のような残高だけの行（明細としては読まない）: 次の行の前の残高に使う
      balance = parseAmount(last);
    }
    const middle = rest.slice(0, -1);
    const planAt = middle.findIndex((c, k) => k > 0 && c.length <= 8 && parsePlan(c) !== null);
    const plan = planAt >= 0 ? (middle[planAt] as string) : "";
    const merchant = middle.filter((_, k) => k !== planAt && !(k > 0 && parseAmount(middle[k] as string) !== null)).join(" ");
    cells.push([first, merchant, plan, last]);
    at.push(i + 1);
    if (kind === "bank") bank.push({ line: i + 1, amount: Math.abs(parseAmount(last) as number), balance });
  });
  if (kind !== "bank" || !bank.some((b) => b.balance !== null)) return { cells, lines: at };
  // 前の行の残高との差で、入金（負）か出金（正）かを決める。上から・下からの合う行の多い向きを使う
  const signs = (order: number[]) => {
    const out = new Map<number, 1 | -1>();
    let prev: number | null = null;
    for (const k of order) {
      const b = bank[k] as (typeof bank)[number];
      if (prev !== null && b.balance !== null) {
        if (prev - b.amount === b.balance) out.set(k, 1);
        else if (prev + b.amount === b.balance) out.set(k, -1);
      }
      prev = b.balance;
    }
    return out;
  };
  const idx = bank.map((_, k) => k);
  const asc = signs(idx);
  const desc = signs([...idx].reverse());
  const pick = asc.size >= desc.size ? asc : desc;
  const uncertain: number[] = [];
  bank.forEach((b, k) => {
    const sg = pick.get(k);
    if (sg === undefined) uncertain.push(b.line);
    else if (sg === -1) (cells[k] as string[])[3] = `-${b.amount}`;
  });
  return { cells, lines: at, uncertain };
}

/**
 * 文字の入った PDF の読み手。版 2（2026-11-17）から、行は文字の上下の中心でまとめ、見出しの行があれば見出しの位置で欄に入れる
 * （写真・スクショの文字認識の結果と同じ組み立て。layout.ts）。空の欄（銀行の明細の出金・入金のどちらか）で列が詰まらない
 */
export const pdfTextReader: StatementReader = {
  id: "pdfText",
  version: 2,
  label: "PDF（文字の入ったもの）",
  accepts(bytes) {
    return startsWith(bytes, "%PDF") ? 0.95 : 0;
  },
  async table(bytes, kind) {
    let ex: Awaited<ReturnType<typeof extractPdfItems>>;
    try {
      ex = await extractPdfItems(bytes);
    } catch (e) {
      if (e instanceof PdfError) {
        const msg =
          e.code === "encrypted"
            ? issue("error", "S_PDF_ENCRYPTED", "パスワードのかかった PDF は読めません。パスワードを外して保存し直してから取り込んでください")
            : e.code === "limit"
              ? issue("error", "S_PDF_LIMIT", "PDF が大きすぎるか、ページ・中身が多すぎるため読みませんでした")
              : e.code === "filter"
                ? issue("error", "S_PDF_FILTER", "この PDF の圧縮の形は読めません")
                : issue("error", "S_PDF_BROKEN", "PDF を読めませんでした（壊れているか、PDF ではありません）");
        return { table: { cells: [], lines: [], masked: 0 }, issues: [msg] };
      }
      throw e;
    }
    if (ex.chars === 0) return { table: { cells: [], lines: [], masked: 0 }, issues: [issue("error", "S_PDF_NO_TEXT", "この PDF には文字が入っていません（画像だけの PDF）。この PC では画像の文字を読めないため、CSV か、文字の入った PDF を選んでください")], next: true };
    return linesToTable(assemblePages(ex.pages, kind).lines, { kind });
  },
};

/**
 * 位置から行と欄にまとめた文字（`toLines()` の結果）を、読み手の表にする（番号を消し、見出しが無ければ「最初の欄が日付・最後の欄が金額」の行を読む）。
 * 文字の入った PDF の読み手が使う。写真・スクショの文字認識の結果も同じ形にすればここから先に乗る（0034 の段階3）
 */
export function linesToTable(lines: readonly (readonly string[])[], opts: { readonly loose?: boolean; readonly kind?: SourceKind } = {}): ReaderTable {
  const masked = maskTable(
    lines.map((r) => [...r]),
    opts.loose === true,
  );
  const table: Table = { cells: masked.cells, lines: lines.map((_, i) => i + 1), masked: masked.masked };
  const statementDate = findStatementDate(masked.cells);
  const statementPeriod = findStatementPeriod(masked.cells);
  const sd = { ...(statementDate !== undefined ? { statementDate } : {}), ...(statementPeriod !== undefined ? { statementPeriod } : {}) };
  if (findHeaderRow(table, "card") !== null || findHeaderRow(table, "bank") !== null) return { table, issues: [], ...sd };
  const fb = fallbackRows(masked.cells, opts.kind);
  return {
    table: { cells: fb.cells, lines: fb.lines, masked: masked.masked },
    issues: fb.uncertain !== undefined ? [issue("info", "S_BANK_BALANCE", "見出しの無い銀行の明細を、行の最後の金額を残高として読みました。入金か出金かは前の行の残高との差で決め、決められない行は「読み取りが不確か」にしています")] : [],
    fixedMapping: { headerRow: null, columns: { date: 0, merchant: 1, plan: 2, amount: 3 }, sign: "expensePositive" },
    ...(fb.uncertain !== undefined && fb.uncertain.length > 0 ? { uncertain: fb.uncertain } : {}),
    ...sd,
  };
}

/**
 * 明細の見出しの部分（表の行より前）に書かれた期間（「ご利用期間 2026年9月16日〜2026年10月15日」「対象期間,2026/09/01,2026/09/30」）。
 * 期間の言葉（期間・対象・照会）のある行で、年月日がちょうど2つ・前が後より前・400日以内のものだけ
 */
export function findStatementPeriod(lines: readonly (readonly string[])[]): { from: string; to: string } | undefined {
  for (const ln of lines.slice(0, 15)) {
    const c = ln.join(" ");
    if (!/期間|対象|照会/u.test(c)) continue;
    const found = [...nfkc(c).matchAll(/((?:19|20)\d{2})[年/.-](\d{1,2})[月/.-](\d{1,2})日?/gu)];
    if (found.length !== 2) continue;
    const [a, b] = found.map((m) => parseDate(`${m[1] as string}/${m[2] as string}/${m[3] as string}`)?.date ?? null);
    if (a == null || b == null || a > b || (Date.parse(b) - Date.parse(a)) / 86_400_000 > 400) continue;
    return { from: a, to: b };
  }
  return undefined;
}

/**
 * 明細の見出しの部分に書かれた日付（「2026年10月10日お支払い分」など。表の行より前の、1つの欄だけの行の年月日）。
 * 「お支払」「ご請求」「発行」の言葉のある行を先に使う。期間の行（「ご利用期間 2026年9月16日〜2026年10月15日」のように
 * 年月日が2つ以上ある行）は使わない（期間の始めの日を明細の日付にすると、その日より後の利用がすべて前の年になるため）
 */
export function findStatementDate(lines: readonly (readonly string[])[]): string | undefined {
  let first: string | undefined;
  for (const ln of lines.slice(0, 15)) {
    if (ln.length !== 1) continue;
    const c = ln[0] as string;
    const found = [...c.matchAll(/((?:19|20)\d{2})[年/.-](\d{1,2})[月/.-](\d{1,2})日?/gu)];
    if (found.length !== 1) continue;
    const m = found[0] as RegExpMatchArray;
    const d = parseDate(`${m[1] as string}/${m[2] as string}/${m[3] as string}`);
    if (d === null) continue;
    if (/支払|請求|発行/u.test(c)) return d.date;
    first ??= d.date;
  }
  return first;
}

/** 段階1の読み手（段階2・3の読み手はここに足す） */
export const DEFAULT_READERS: readonly StatementReader[] = [pdfTextReader, csvReader];

export interface ReadContext {
  readonly kind: SourceKind;
  /** 事務所で覚えた形（見出しの並びの指紋 → 対応付け） */
  readonly formats?: readonly LearnedFormat[];
  /** FP が選んだ対応付け（選び直したとき） */
  readonly mapping?: ColumnMapping;
  /** 年の書かれていない日付の年（表の中に年が無い明細では、いちばん新しい月日の年。それより後の月日は前の年として読む） */
  readonly yearHint?: number;
  /** 今日（YYYY-MM-DD）。年の書かれていない明細の推定の年に使う（無ければ PC の今日） */
  readonly today?: string;
  readonly fileName?: string;
  readonly readers?: readonly StatementReader[];
}

export type ReadOutcome =
  | {
      readonly ok: true;
      readonly reader: { readonly id: string; readonly version: number };
      readonly file: { readonly sha256: string; readonly bytes: number };
      readonly encoding?: Encoding;
      /** 番号を消した後の表（対応付けの画面の見本に使う） */
      readonly table: Table;
      readonly mapping: ColumnMapping;
      /** 対応付けの出どころ: FP が選んだ・覚えた形・推し量った・読み手が決めた */
      readonly mappingSource: "fp" | "learned" | "guessed" | "reader";
      readonly fingerprint: string;
      /** FP に対応付けを確かめてもらう（初めての形・推し量りが足りない） */
      readonly needsMapping: boolean;
      readonly rows: readonly ReadRow[];
      readonly skipped: number;
      readonly issues: readonly Issue[];
      /**
       * 年の書かれていない日付だけの明細（表の中にも、明細の見出しにも年が無い）。FP が年を選ぶ（yearHint）。
       * suggested は推定の年（いちばん新しい月日が今日より後にならない、いちばん近い年）。year は読むのに使った年（選んでいなければ無い）
       */
      readonly yearless?: { readonly rows: number; readonly end: string; readonly suggested: number; readonly year?: number };
      /** 明細に書かれた期間（「ご利用期間」など。PDF の見出しの部分・CSV の見出しの行より前の行から）。取り込みの期間の初期値に使う */
      readonly statementPeriod?: { readonly from: string; readonly to: string };
      /** 写真・スクショ・画像だけの PDF から読んだとき: 読んだ形・明細に書かれた合計・傾きなど */
      readonly ocr?: OcrInfo;
      /**
       * 読み取りが不確かな行の理由の短い文（銀行の明細の残高と合わない行など。行の番号ごと）。画面に出すだけで、世帯ファイルには残さない
       * （行の readUncertain の印だけが残る）
       */
      readonly uncertainReasons?: readonly { readonly line: number; readonly text: string }[];
    }
  | { readonly ok: false; readonly issues: readonly Issue[] };

/** 今日（PC の時計の、その地域の日付） */
function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** 年の書かれていない明細の推定の年: いちばん新しい月日（MM-DD）が今日より後にならない、いちばん近い年 */
export function suggestYear(end: string, today: string = localToday()): number {
  const y = Number(today.slice(0, 4));
  return end <= today.slice(5, 10) ? y : y - 1;
}

export async function fileDigest(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return `sha256:${[...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** 明細のファイルを読む（PC の中だけで動く。外に送らない） */
export async function readStatement(bytes: Uint8Array, ctx: ReadContext): Promise<ReadOutcome> {
  if (bytes.length === 0) return { ok: false, issues: [issue("error", "S_FILE_EMPTY", "空のファイルです")] };
  if (bytes.length > MAX_FILE_BYTES) return { ok: false, issues: [issue("error", "S_FILE_TOO_LARGE", "ファイルが大きすぎます（10MBまで）。期間を分けて書き出してください")] };
  const readers = ctx.readers ?? DEFAULT_READERS;
  // 一番大きい accepts の読み手から試す（同じなら並びの順）。読み手が「この形は読めない」（next）と返せば、次に合う読み手で読む
  const ranked = readers
    .map((r, i) => ({ r, i, s: r.accepts(bytes, ctx.fileName) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.r);
  if (ranked.length === 0) {
    // 表計算のファイル（.xlsx。ZIP の形）は、CSV で保存し直してもらう
    if (startsWith(bytes, "PK")) return { ok: false, issues: [issue("error", "S_FORMAT_UNKNOWN", "表計算のファイル（.xlsx）はそのままでは読めません。表計算ソフトで開き、「CSV」の形で保存し直してから選んでください")] };
    const images = readers.some((r) => r.id === "image");
    return { ok: false, issues: [issue("error", "S_FORMAT_UNKNOWN", images ? "読めないファイルの形です（CSV・PDF・明細の写真やスクショを選んでください）" : "読めないファイルの形です（CSV か PDF を選んでください）")] };
  }
  const sha256 = await fileDigest(bytes);
  let best = ranked[0] as StatementReader;
  let rt = await best.table(bytes, ctx.kind);
  for (const r of ranked.slice(1)) {
    if (rt.next !== true) break;
    best = r;
    rt = await r.table(bytes, ctx.kind);
  }
  if (rt.issues.some((i) => i.level === "error")) return { ok: false, issues: rt.issues };
  // 読み手が消していても、もう一度すべての欄を通す（差し替えた読み手が消し忘れても、ここより外へ番号を出さない）。
  // 文字認識の結果は、英字の O・I・l も数字とみなして消す
  const again = maskTable(
    joinSplitDates(rt.table.cells.map((r) => [...r])),
    rt.loose === true,
  );
  const headerGuess = rt.fixedMapping?.headerRow ?? findHeaderRow({ ...rt.table, cells: again.cells }, ctx.kind);
  const nc = maskNumberColumns(again.cells, headerGuess);
  const table: Table = { cells: nc.cells, lines: rt.table.lines, masked: rt.table.masked + again.masked + nc.masked };
  const issues: Issue[] = [...rt.issues];
  if (table.masked > 0) issues.push(issue("info", "S_MASKED", `カード番号・口座番号らしき数字を ${table.masked} か所で消しました（保存しません）`));
  let mapping: ColumnMapping;
  let source: "fp" | "learned" | "guessed" | "reader";
  let fingerprint = await headerFingerprint(table, headerGuess, ctx.kind);
  const learned = ctx.formats?.find((f) => f.fingerprint === fingerprint && f.kind === ctx.kind);
  if (ctx.mapping !== undefined) {
    mapping = ctx.mapping;
    source = "fp";
    fingerprint = await headerFingerprint(table, mapping.headerRow, ctx.kind);
  } else if (rt.fixedMapping !== undefined) {
    mapping = rt.fixedMapping;
    source = "reader";
  } else if (learned !== undefined) {
    mapping = upgradeLearnedMapping(learned.mapping, table, ctx.kind);
    source = "learned";
  } else {
    mapping = guessMapping(table, ctx.kind);
    source = "guessed";
  }
  const width = Math.max(0, ...table.cells.map((r) => r.length));
  const problems = checkMapping(mapping, width);
  if (problems.length > 0) {
    issues.push(issue(source === "fp" ? "error" : "warning", source === "fp" ? "S_MAPPING_INVALID" : "S_MAPPING_NEEDED", problems.join("。")));
    return { ok: true, reader: { id: best.id, version: best.version }, file: { sha256, bytes: bytes.length }, ...(rt.encoding !== undefined ? { encoding: rt.encoding } : {}), table, mapping, mappingSource: source, fingerprint, needsMapping: true, rows: [], skipped: 0, issues };
  }
  const tr = tableToRows(table, mapping, ctx.kind, { ...(ctx.yearHint !== undefined ? { year: ctx.yearHint } : rt.statementDate !== undefined ? { year: Number(rt.statementDate.slice(0, 4)) } : {}), ...(rt.statementDate !== undefined ? { notAfter: rt.statementDate } : {}) });
  issues.push(...tr.issues);
  // 読み取りが不確かな行（写真・スクショの文字認識）に印を付ける。銀行の明細は、残高の欄で行ごとに照らし合わせて合わない行にも（理由の短い文つき）
  const why = rt.ocr !== undefined && ctx.kind === "bank" ? balanceCheck(table, mapping, tr.rows) : new Map<number, string>();
  const unsure = new Set([...(rt.uncertain ?? []), ...why.keys()]);
  const rows = unsure.size === 0 ? tr.rows : tr.rows.map((r) => (unsure.has(r.line) ? { ...r, readUncertain: true as const } : r));
  const nUnsure = rows.filter((r) => r.readUncertain === true).length;
  if (nUnsure > 0) issues.push(issue("warning", "S_OCR_UNCERTAIN", `読み取りが不確かな行が ${nUnsure}行あります。画像と照らし合わせて確認してください（確認しないで取り込むと、ヒアリングの確認する行に残ります）`));
  const needsMapping = source === "guessed" || tr.rows.length === 0 || tr.issues.some((i) => i.code === "S_ROW_NO_MERCHANT");
  // 明細に書かれた期間: PDF は読み手が見出しの部分から、CSV は見出しの行より前の行から
  const statementPeriod = rt.statementPeriod ?? (mapping.headerRow !== null && mapping.headerRow > 0 ? findStatementPeriod(table.cells.slice(0, mapping.headerRow)) : undefined);
  // 書かれた期間よりずっと短い間しか使っていない明細（書かれた期間の半分に満たない）: 書かれた期間で割るので、月平均が少なく出ていないか確認してもらう
  if (statementPeriod !== undefined && rows.length > 0) {
    const ds = rows.map((r) => r.date).sort();
    const span = (Date.parse(ds[ds.length - 1] as string) - Date.parse(ds[0] as string)) / 86_400_000 + 1;
    const whole = (Date.parse(statementPeriod.to) - Date.parse(statementPeriod.from)) / 86_400_000 + 1;
    if (span * 2 < whole) issues.push(issue("warning", "S_PERIOD_LONGER", `明細に書かれた期間（${statementPeriod.from}〜${statementPeriod.to}）のうち、使った日は ${ds[0] as string}〜${ds[ds.length - 1] as string} だけです。書かれた期間の日数で割るので、ほかの期間の行が抜けていないか確認してください（抜けていれば月平均が少なく出ます）`));
  }
  const yearless =
    tr.yearless !== undefined && rt.statementDate === undefined
      ? { rows: tr.yearless.rows, end: tr.yearless.end, suggested: suggestYear(tr.yearless.end, ctx.today), ...(ctx.yearHint !== undefined ? { year: ctx.yearHint } : {}) }
      : undefined;
  return {
    ok: true,
    reader: { id: best.id, version: best.version },
    file: { sha256, bytes: bytes.length },
    ...(rt.encoding !== undefined ? { encoding: rt.encoding } : {}),
    table,
    mapping,
    mappingSource: source,
    fingerprint,
    needsMapping,
    rows,
    skipped: tr.skipped,
    issues,
    ...(yearless !== undefined ? { yearless } : {}),
    ...(statementPeriod !== undefined ? { statementPeriod } : {}),
    ...(rt.ocr !== undefined ? { ocr: rt.ocr } : {}),
    ...(why.size > 0 ? { uncertainReasons: rows.flatMap((r) => (why.has(r.line) ? [{ line: r.line, text: why.get(r.line) as string }] : [])) } : {}),
  };
}
