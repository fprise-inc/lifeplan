// 前回からの変化（0286 の追記）: FP が書いた文（章の見出し・章の頭の一言・行ごとのひとこと・載せない行・担当FPから）の残し方。
// 置き場所は世帯ファイルの拡張領域の公式の項目 ext.official.reviewNotes（0011 の4。形式の版は上げない。知らないアプリも拡張領域のまま書き戻す。
// livingParts と同じ）。章の見出しは世帯ごとに1つ、ほかは比較する控えごと（控えの ID → 文）。外した控えの文は保存するときに捨てる。
// 世帯ファイルの読み書き（store/body.ts）から使うので、計算や入力の部品を読まない
import type { WorkingHousehold } from "../input/household.ts";

/** 章の見出し・一言・ひとこと・担当FPからの長さの上限 */
export const REVIEW_TITLE_MAX = 30;
export const REVIEW_HEADLINE_MAX = 80;
export const REVIEW_COMMENT_MAX = 60;
export const REVIEW_MESSAGE_MAX = 300;


/** 比較する控えごとの文 */
export interface ReviewNote {
  headline?: string;
  message?: string;
  /** 入力の変化の行（行の印）→ ひとこと */
  comments?: Record<string, string>;
  /** 載せない入力の変化の行（行の印） */
  off?: string[];
}

export interface ReviewNotes {
  /** 章の見出し（世帯ごと。無ければ既定） */
  title?: string;
  /** 控えの ID → 文 */
  bySnapshot: Record<string, ReviewNote>;
}

/** 拡張領域のキー（0011 の4。作成者 official は公式が拡張の形で試す項目） */
export const REVIEW_NOTES_EXT = "ext.official.reviewNotes";

/** 拡張領域の項目の定義（世帯ファイルに値と一緒に写す） */
export const REVIEW_NOTES_DEFINITION = {
  type: "object",
  label: "前回からの変化の文",
  description: "提案書の章「前回からの変化」で FP が書いた文。title は章の見出し、bySnapshot は比較する控えの ID ごとの章の頭の一言（headline）・担当FPから（message）・入力の変化の行ごとのひとこと（comments）・載せない行（off）。計算には使わない",
  version: 1,
  attachTo: "household",
} as const;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown, max: number): string | undefined => (typeof v === "string" && v.trim() !== "" ? v.slice(0, max) : undefined);

/** 1つの控えの文（形の合わない所・空の所は捨てる。何も無ければ null） */
function readNote(v: unknown): ReviewNote | null {
  if (!isObj(v)) return null;
  const out: ReviewNote = {};
  const h = text(v.headline, REVIEW_HEADLINE_MAX);
  if (h !== undefined) out.headline = h;
  const m = text(v.message, REVIEW_MESSAGE_MAX);
  if (m !== undefined) out.message = m;
  if (isObj(v.comments)) {
    const c: Record<string, string> = {};
    for (const [k, x] of Object.entries(v.comments)) {
      const t = text(x, REVIEW_COMMENT_MAX);
      if (t !== undefined) c[k] = t;
    }
    if (Object.keys(c).length > 0) out.comments = c;
  }
  if (Array.isArray(v.off)) {
    const off = [...new Set(v.off.filter((x): x is string => typeof x === "string" && x !== ""))];
    if (off.length > 0) out.off = off;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** 読んだ値から文（形の合わない物は捨てる。何も無ければ null） */
export function readReviewNotes(v: unknown): ReviewNotes | null {
  if (!isObj(v)) return null;
  const by: Record<string, ReviewNote> = {};
  if (isObj(v.bySnapshot))
    for (const [id, n] of Object.entries(v.bySnapshot)) {
      const r = readNote(n);
      if (r !== null) by[id] = r;
    }
  const title = text(v.title, REVIEW_TITLE_MAX);
  if (title === undefined && Object.keys(by).length === 0) return null;
  return { ...(title !== undefined ? { title } : {}), bySnapshot: by };
}

/** 保存する文（今ある控えの文だけ。空なら null） */
export function reviewNotesToSave(wh: WorkingHousehold): ReviewNotes | null {
  const n = wh.reviewNotes;
  if (n === undefined) return null;
  const ids = new Set((wh.snapshots ?? []).map((s) => s.id));
  return readReviewNotes({ ...n, bySnapshot: Object.fromEntries(Object.entries(n.bySnapshot).filter(([id]) => ids.has(id))) });
}

/** 拡張領域に文を入れる（無ければ外す） */
export function extWithReviewNotes(carry: { extDefinitions: Record<string, unknown>; ext: Record<string, unknown> }, notes: ReviewNotes | null): { extDefinitions: Record<string, unknown>; ext: Record<string, unknown> } {
  const { [REVIEW_NOTES_EXT]: _v, ...ext } = carry.ext;
  const { [REVIEW_NOTES_EXT]: _d, ...defs } = carry.extDefinitions;
  void _v;
  void _d;
  if (notes === null) return { extDefinitions: defs, ext };
  return { extDefinitions: { ...defs, [REVIEW_NOTES_EXT]: REVIEW_NOTES_DEFINITION }, ext: { ...ext, [REVIEW_NOTES_EXT]: notes } };
}

/** 世帯の文を入れ替える（空なら欄を持たない） */
export function withReviewNotes(wh: WorkingHousehold, notes: ReviewNotes | null): WorkingHousehold {
  const { reviewNotes: _old, ...rest } = wh;
  void _old;
  const n = notes === null ? null : readReviewNotes(notes);
  return n === null ? rest : { ...rest, reviewNotes: n };
}

/** 世帯（現状）を置き換えるときに、今の文を持ち越す（元に戻す・やり直すの対象にしない。控えと同じ） */
export function keepReviewNotes(next: WorkingHousehold, cur: WorkingHousehold): WorkingHousehold {
  if (next.reviewNotes === cur.reviewNotes) return next;
  return withReviewNotes(next, cur.reviewNotes ?? null);
}
