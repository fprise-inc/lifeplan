// 挿絵の差し替えの確認画面（0285）: AI接続口から届いた、入力のホームの入力項目の挿絵の差し替え（FP が用意した画像）と最初の絵に戻す案を、
// 入力項目ごとに「今 → 案」で並べ、FP が「反映する」か「捨てる」を選ぶ。
// - AI の案は承認待ちで届くだけ（0008 の5・0015 の追記の3段・0215 と同じ）。絵が変わるのは「反映する」を押したときだけで、本体が画像を最後まで
//   読んで確認してから事務所データ（この PC の設定）に書く
// - 画像は URL にせず、キャンバスに描く（CSP の img-src 'self' のまま）。今の絵と案の絵は、入力のホームと同じ見せ方（入力項目の色の薄い地に重ねる）で出す
// - AI が書いた理由は信用しない文章として文字のまま出す。読めない画像は「この絵は読めません」と「捨てる」だけ
import { useEffect, useRef, useState } from "preact/hooks";
import type { AiIllustrationCandidate } from "../../engine/host.ts";
import { CloseX, useEscClose } from "../../presentation/CloseX.tsx";
import { isArt, readIllustration, useCustomIllustration, type CustomIllustration } from "../input/customIllustrations.ts";
import { ImageCanvas } from "../input/IllustrationArt.tsx";
import { ILLUSTRATIONS } from "../input/illustrations.ts";
import { artColor, type Art } from "../input/items.ts";
import { STAGE_ORDER } from "../input/stageOrder.ts";
import { dateTimeText } from "./model.ts";

/** 絵を使う入力項目の名前（標準の名前。AI接続口の一覧と同じ） */
export const ART_LABEL: Record<Art, string> = {
  ...(Object.fromEntries(STAGE_ORDER.map((s) => [s.id, s.label])) as Record<Exclude<Art, "fee" | "pet" | "abroad">, string>),
  fee: "FP顧問料",
  pet: "ペット（前に足した項目）",
  abroad: "海外（前に足した項目）",
};

/** 上の帯（届いている案の数と、確認画面を開くボタン。中身は出さない） */
export function AiIllustrationBand({ count, onOpen }: { count: number; onOpen: () => void }) {
  if (count <= 0) return null;
  return (
    <div class="ai-code-band" role="status" data-ai-illustration-band>
      <b>AIから、挿絵の差し替えが届いています（{count}件）</b>
      <span class="pl-sub">確認して「反映する」を押すまで、絵は変わりません</span>
      <button type="button" class="link-btn" onClick={onOpen} data-ai-illustration-band-open>
        挿絵の差し替えの確認画面を開く
      </button>
    </div>
  );
}

/** 確認画面の1件（届いた案の1つの入力項目） */
export interface IllustrationRow {
  candidateId: string;
  key: string;
  art: Art | null;
  /** 差し替える画像（戻す案と、読めない画像の案は null） */
  image: CustomIllustration | null;
  /** 最初の絵に戻す案 */
  reset: boolean;
  /** 画像の形が合わない（反映できない） */
  broken: boolean;
  note: string | null;
  connector: string | null;
  receivedAt: string;
}

/** 届いた案を1件ずつの行にする（形は信用しない: 知らない鍵・合わない画像は反映できない行にする） */
export function illustrationRows(list: readonly AiIllustrationCandidate[]): IllustrationRow[] {
  return list.flatMap((c) =>
    c.changes.map((ch) => {
      const art = isArt(ch.key) ? ch.key : null;
      const image = ch.image === undefined || ch.image === null ? null : readIllustration(ch.image);
      const broken = art === null || (ch.image !== undefined && ch.image !== null && image === null);
      return { candidateId: c.candidateId, key: ch.key, art, image, reset: ch.image === undefined || ch.image === null, broken, note: typeof ch.note === "string" && ch.note.trim() !== "" ? ch.note : null, connector: c.connector ?? null, receivedAt: c.receivedAt };
    }),
  );
}

/** 入力のホームと同じ見せ方の絵の枠（入力項目の色の薄い地に、絵を重ねる） */
function Frame({ art, image, label }: { art: Art; image: CustomIllustration | null; label: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <figure class="ilr-fig">
      <span class="ilr-frame" style={{ "--c": artColor(art) }}>
        {image !== null && !failed ? <ImageCanvas image={image} class="ill-custom" onError={() => setFailed(true)} /> : <img src={ILLUSTRATIONS[art]} alt="" />}
      </span>
      <figcaption>{failed ? `${label}（読めない絵です）` : label}</figcaption>
    </figure>
  );
}

function Row({ row, onApply, onDiscard }: { row: IllustrationRow; onApply: () => Promise<void>; onDiscard: () => Promise<void> }) {
  const current = useCustomIllustration(row.art ?? "family");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const run = async (f: () => Promise<void>, fail: string) => {
    setBusy(true);
    setProblem(null);
    try {
      await f();
    } catch {
      setProblem(fail);
      setBusy(false);
    }
  };
  const name = row.art !== null ? ART_LABEL[row.art] : row.key;
  const same = row.reset && current === undefined;
  const who = [row.connector ?? "", dateTimeText(row.receivedAt)].filter((x) => x !== "").join("・");
  return (
    <li class="ilr-item" data-ilr-item={row.key}>
      <h3 class="ilr-name">
        {name}
        <span class="pl-sub">{row.reset ? "最初の絵に戻す" : "差し替える"}</span>
      </h3>
      {row.art !== null && !row.broken ? (
        <div class="ilr-pair">
          <Frame art={row.art} image={current ?? null} label={current !== undefined ? "今（差し替えた絵）" : "今（最初の絵）"} />
          <span class="ilr-arrow" aria-hidden="true">
            →
          </span>
          <Frame art={row.art} image={row.image} label={row.image === null ? "案（最初の絵）" : `案（${row.image.width}×${row.image.height}）`} />
        </div>
      ) : null}
      {row.note !== null ? (
        <p class="ilr-note" data-ilr-note>
          <span class="rc-lbl">AIの理由</span> {row.note}
        </p>
      ) : null}
      {who !== "" ? <p class="pl-sub">{who}</p> : null}
      {row.broken ? (
        <p class="pl-sub" data-ilr-broken>
          この案は反映できません（知らない入力項目か、読めない画像です）
        </p>
      ) : same ? (
        <p class="pl-sub" data-ilr-same>
          今も最初の絵です（反映しても変わりません）
        </p>
      ) : null}
      <div class="fb-actions">
        {!row.broken && !same ? (
          <button type="button" class="btn primary" disabled={busy} onClick={() => void run(onApply, "反映できませんでした。画像を読めなかったか、保存できませんでした")} data-ilr-apply>
            反映する
          </button>
        ) : null}
        <button type="button" class="link-btn" disabled={busy} onClick={() => void run(onDiscard, "捨てられませんでした")} data-ilr-discard>
          捨てる
        </button>
        {problem !== null ? (
          <span class="pl-sub" role="alert">
            {problem}
          </span>
        ) : null}
      </div>
    </li>
  );
}

export interface AiIllustrationReviewProps {
  candidates: readonly AiIllustrationCandidate[];
  /** 反映する（本体が画像を確認して事務所データに書く。失敗は例外） */
  onApply: (candidate: string, key: string) => Promise<void>;
  /** 捨てる（反映しない） */
  onDiscard: (candidate: string, key: string) => Promise<void>;
  onClose: () => void;
}

export function AiIllustrationReview(p: AiIllustrationReviewProps) {
  const rows = illustrationRows(p.candidates);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    panel.current?.focus();
  }, []);
  useEscClose(p.onClose);
  return (
    <>
      <div class="scrim" aria-hidden="true" onClick={p.onClose} />
      <div ref={panel} class="rk-panel fb-panel ilr-panel" role="dialog" aria-modal="true" aria-labelledby="ilr-title" tabIndex={-1} data-ai-illustration-review>
        <CloseX onClose={p.onClose} what="挿絵の差し替えの確認画面" />
        <h2 id="ilr-title">挿絵の差し替えの確認</h2>
        <p class="pl-sub">AI から届いた、入力のホームの絵の案です。今の絵と並べて確認し、使う絵は「反映する」を押してください。反映するとこの PC の入力のホームの絵が変わります（事務所で共有していても、ほかの PC は変わりません）。</p>
        {rows.length === 0 ? (
          <p class="pl-sub" data-ilr-empty>
            確認する案はありません。
          </p>
        ) : (
          <ol class="ilr-items">
            {rows.map((r) => (
              <Row key={`${r.candidateId}:${r.key}`} row={r} onApply={() => p.onApply(r.candidateId, r.key)} onDiscard={() => p.onDiscard(r.candidateId, r.key)} />
            ))}
          </ol>
        )}
        <p class="fb-note">絵を最初の絵に戻すときも、AI に「最初の絵に戻して」と頼みます（アプリの画面には差し替えの操作はありません）。</p>
        <div class="fb-actions">
          <button type="button" class="link-btn" onClick={p.onClose} data-ilr-later>
            あとで
          </button>
        </div>
      </div>
    </>
  );
}
