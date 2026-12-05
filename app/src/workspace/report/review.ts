// 前回からの変化（0286。作業の層）: 提案書の章「前回からの変化」の材料の選び方と、FP が書いた文の残し方。
// - 比較する控えの既定: 今日より前に作った控えのうちいちばん新しいもの（「この時点を残す」で今日残した控えは、今と同じなので選ばない）。
//   今日の控えしか無ければ、いちばん新しい控え
// - 入力の変化: 面談の準備の「前回から変わったこと」と同じ読み方（inputChanges）。お客さまに見せるので、FP が付けた呼び名は使わず
//   （ご本人・配偶者・第1子 …）、行の名前は画面の欄の名前ではなくお客さま向けの言い方にする（customerLabel）。
//   足した物・外した物は「なし → あり」「あり → なし」と書く
// - FP が書いた文（章の見出し・章の頭の一言・行ごとのひとこと・載せない行・担当FPから）は世帯に残す（0286 の追記。reviewNotes.ts）
import type { WorkingHousehold } from "../input/household.ts";
import type { Snapshot } from "../snapshots/snapshots.ts";
import { inputChanges, type InputChange } from "../tools/fpTools.ts";

/** 載せる入力の変化の1行（お客さま向けの言い方。comment は FP のひとこと） */
export interface ReviewChangeRow {
  key: string;
  /** 入力項目の名前 */
  group: string;
  label: string;
  before: string;
  after: string;
}

export interface ReviewChoice {
  snapshot: Snapshot;
  /** 章の見出し（空なら「前回からの変化」） */
  title: string;
  /** 載せる入力の変化（FP が選んだもの。並びは入力項目の順）と、行ごとのひとこと */
  changes: (ReviewChangeRow & { comment: string })[];
  /** 章の頭の一言（空なら数字の変化から作る） */
  headline: string;
  /** 担当FPから（空なら載せない） */
  message: string;
}

/** 章の見出しの既定 */
export const DEFAULT_REVIEW_TITLE = "前回からの変化";

export { REVIEW_COMMENT_MAX, REVIEW_HEADLINE_MAX, REVIEW_MESSAGE_MAX, REVIEW_TITLE_MAX } from "./reviewNotes.ts";

/** 控えを新しい順に */
export const newestSnapshots = (list: readonly Snapshot[]): Snapshot[] => [...list].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));

/** 比較する控えの既定（today は YYYY-MM-DD）。控えが無ければ null */
export function defaultReviewSnapshot(list: readonly Snapshot[], today: string): Snapshot | null {
  const all = newestSnapshots(list);
  return all.find((s) => s.createdAt.slice(0, 10) < today) ?? all[0] ?? null;
}

// ---- お客さま向けの行の名前 ----

/** 欄の名前の言い換え（入力の欄の書き方 → お客さまに見せる書き方） */
function plainField(field: string): string {
  return field
    .replace(/（月額）/g, "（毎月）")
    .replace(/（年額）/g, "（毎年）")
    .replace(/今の残高（時価）/g, "今の残高")
    .replace(/金利（当初・年）/g, "金利（当初）")
    .replace(/金利（年・固定）/g, "金利（固定）")
    .replace(/金利（年）/g, "金利");
}

/** 物の呼び方の言い換え（並びの番号・「被保険者:」を外す） */
function plainWhere(where: string): string {
  return where
    .replace(/（被保険者:\s*/g, "（")
    .replace(/\s\d+(?=（|$)/g, "")
    .trim();
}

/**
 * 入力の違いの1行の、お客さま向けの名前。例: 「終身保険 1（被保険者: ご本人）: 保険料（月額）」→「終身保険（ご本人）の保険料（毎月）」、
 * 「金利の段階 2: 金利（年）」→「ローンの金利（2段目）」、「毎月の生活費: 基本生活費（月額）」→「毎月の生活費」
 */
export function customerLabel(c: Pick<InputChange, "label" | "where" | "field" | "item">): string {
  if (c.field === undefined) return plainWhere(c.label);
  const field = plainField(c.field);
  const where = c.where === undefined ? "" : plainWhere(c.where);
  if (c.item === "livingExpense.monthly") return "毎月の生活費";
  if (c.item === "debt.rateSchedule") {
    const stage = /金利の段階\s*(\d+)/.exec(c.where ?? "");
    if (stage !== null) return `ローンの金利（${stage[1]}段目）`;
    return field.startsWith("金利") ? `ローンの${field}` : field;
  }
  if (where === "" || field.startsWith(where)) return field;
  if (where.includes(field)) return where;
  return `${where}の${field}`;
}

/** 控えの現状の入力と今の入力の違い（お客さまに見せる書き方） */
export function reviewChangeRows(snap: Snapshot, wh: WorkingHousehold): ReviewChangeRow[] {
  const plain: WorkingHousehold = { ...wh, labelsByMember: {} };
  return inputChanges(snap.inputs.request, plain).map((c) => {
    const added = c.key.startsWith("add:");
    const removed = c.key.startsWith("remove:");
    return {
      key: c.key,
      group: c.cardLabel !== "" ? c.cardLabel : "その他",
      label: customerLabel(c),
      before: added ? "なし" : removed ? "あり" : c.before,
      after: added ? "あり" : removed ? "なし" : c.after,
    };
  });
}
