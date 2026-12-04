// 前回の面談からの変化（0286。作業の層）: 提案書の章「前回の面談からの変化」の材料の選び方。
// - 比較する控えの既定: 今日より前に作った控えのうちいちばん新しいもの（面談の前に「この時点を残す」を押した今日の控えは、今と同じなので選ばない）。
//   今日の控えしか無ければ、いちばん新しい控え
// - 入力の変化: 面談の準備の「前回から変わったこと」と同じ読み方（inputChanges）。お客さまに見せるので、FP が付けた呼び名は使わない
//   （ご本人・配偶者・第1子 …）。足した物・外した物は「なし → あり」「あり → なし」と書く
// - 表紙の一言・ひとこと・担当FPからは PDF に載せるだけで、世帯にも控えにも保存しない（宛名と同じ）
import type { WorkingHousehold } from "../input/household.ts";
import type { Snapshot } from "../snapshots/snapshots.ts";
import { inputChanges } from "../tools/fpTools.ts";

/** 載せる入力の変化の1行（画面の文。comment は FP のひとこと） */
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
  /** 載せる入力の変化（FP が選んだもの。並びは入力項目の順）と、行ごとのひとこと */
  changes: (ReviewChangeRow & { comment: string })[];
  /** 表紙の一言（空なら数字の変化から作る） */
  headline: string;
  /** 担当FPから（空なら載せない） */
  message: string;
}

/** 表紙の一言・ひとこと・担当FPからの長さの上限 */
export const REVIEW_HEADLINE_MAX = 80;
export const REVIEW_COMMENT_MAX = 60;
export const REVIEW_MESSAGE_MAX = 300;

/** 控えを新しい順に */
export const newestSnapshots = (list: readonly Snapshot[]): Snapshot[] => [...list].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));

/** 比較する控えの既定（today は YYYY-MM-DD）。控えが無ければ null */
export function defaultReviewSnapshot(list: readonly Snapshot[], today: string): Snapshot | null {
  const all = newestSnapshots(list);
  return all.find((s) => s.createdAt.slice(0, 10) < today) ?? all[0] ?? null;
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
      label: c.label,
      before: added ? "なし" : removed ? "あり" : c.before,
      after: added ? "あり" : removed ? "なし" : c.after,
    };
  });
}
