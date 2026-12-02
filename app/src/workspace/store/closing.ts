// 世帯を閉じる・起動したときに開く世帯（0270）。画面の部品（App.tsx）から切り離して、テストで確かめられるようにする。
// - 閉じると、画面は世帯を開いていない状態（世帯の一覧）になる。本体には、開いている印・最後に開いた世帯・閉じた世帯の AI への共有を残させない
// - 起動したとき: 事務所の既定値の「起動したときに、最後に開いた世帯を開く」（既定は開かない）に従う。開かないときは世帯を開かずに世帯の一覧を出す
//   （初めて起動したときだけは、前からの動きのまま最初の見本を開く）。開くときに最後に開いた世帯が無い（閉じてから終えた・その世帯を消した）ときも最初の見本

/** 起動したときに開くもの: 最後に開いた保存した世帯・最初の見本（開発用の入口で指した世帯も）・何も開かない（世帯の一覧を出す） */
export type StartPick = { kind: "stored"; id: string } | { kind: "sample" } | { kind: "closed" };

export interface StartInput {
  /** 開発用の入口（URL の #household= など）で起動した（画面の確かめ用。いつも見本を開く） */
  dev: boolean;
  /** 本体が覚えている最後に開いた世帯（保存の準備ができていないときは null） */
  lastOpened: string | null;
  /** 事務所の既定値の「起動したときに、最後に開いた世帯を開く」 */
  openLast: boolean;
  /** この起動で保存の場所を初めて作った（初めて起動した。世帯はまだ無い） */
  firstRun: boolean;
}

export function startPick(p: StartInput): StartPick {
  if (p.dev || p.firstRun) return { kind: "sample" };
  if (!p.openLast) return { kind: "closed" };
  return p.lastOpened !== null ? { kind: "stored", id: p.lastOpened } : { kind: "sample" };
}

/** 閉じた後の知らせ（label は「世帯 C0042」「見本「名前」」「新しい世帯」など。stopped は AI への共有を取り消した。forgot は最後に開いた世帯を忘れられた） */
export function closedText(label: string, stopped: boolean, forgot: boolean): string {
  const ai = stopped ? "AIへの共有も取り消しました。" : "";
  const last = forgot ? "" : "次に起動したときに、この世帯が開くことがあります（最後に開いた世帯を消せませんでした）。";
  return `${label}を閉じました。${ai}${last}`;
}

/** 閉じた後の、上の帯の世帯の箱の文 */
export const CLOSED_TITLE = "世帯を開いていません";
