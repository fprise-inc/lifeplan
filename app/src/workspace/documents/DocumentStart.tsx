// 「この書類を読む」の画面（0154 の3・0159）: 書類のお願いの1通（保険証券）・入力の欄の「書類待ち」・保険の入力項目の見出しから開き、その書類の読み方を選ぶ。
// - 読めるのは保険証券・ご契約内容のお知らせ・設計書だけ（0159）
// - AI で読み取る（取り込むの「AI で書類を読み取る」と同じ3つの手順 AiReadSteps。0151 の追記 2026-12-03）。AI から届いた候補は、書類の読み取りの確認画面に届く
// - 見本の世帯は AI と共有できないので、架空の見本で書類の読み取りの確認画面を試せる
// - AI の答えを貼り付ける道は、利用者の判断（2026-11-20）でなくした（0151 の追記）
// 世帯は変えない
import { useEffect, useRef } from "preact/hooks";
import { CloseX, useEscClose } from "../../presentation/CloseX.tsx";
import type { WorkingHousehold } from "../input/household.ts";
import type { DocStart } from "./start.ts";
import { AiReadSteps } from "./AiReadSteps.tsx";

export interface DocumentStartProps {
  wh: WorkingHousehold;
  start: DocStart;
  /** AI で読み取る（保存した世帯だけ。AI と接続していれば同意と共有の画面、していなければ AI との接続の設定を開く） */
  ai?: { connected: boolean; onOpen: () => void };
  /** 書類の読み取りの確認画面を開く（AI で読み取る手順の ③。読んだ書類が無いうちは押せない） */
  onReview?: () => void;
  /** 架空の見本で試す（見本の世帯だけ） */
  onSamples?: () => void;
  onClose: () => void;
}

export function DocumentStart(p: DocumentStartProps) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => panel.current?.focus({ preventScroll: true }), []);
  useEscClose(p.onClose);
  return (
    <>
      <div class="scrim" aria-hidden="true" onClick={p.onClose} />
      <div ref={panel} class="rk-panel dr-panel ds-panel" role="dialog" aria-modal="true" aria-labelledby="ds-title" tabIndex={-1} data-documents-start={p.start.docType}>
        <CloseX onClose={p.onClose} what="この書類を読む" />
        <h2 id="ds-title">この書類を読む: {p.start.title}</h2>
        <p class="in-note">保険証券・ご契約内容のお知らせ・設計書から読んだ値は候補として届き、書類の読み取りの確認画面で承認したものだけが現状に入ります。書類の名義の人も、その画面で選びます。</p>
        <ul class="ds-ways">
          <li data-documents-start-ai>
            <b>AI で読み取る</b>
            <AiReadSteps wh={p.wh} ai={p.ai} sample={p.onSamples !== undefined} onReview={p.onReview} tag="documents-start-ai" />
          </li>
          {p.onSamples !== undefined ? (
            <li data-documents-start-samples>
              <b>架空の見本で試す</b>
              <span>架空の保険証券の見本を読み、AI が読んだ書類と同じ書類の読み取りの確認画面を試せます（見本の世帯だけ）。</span>
              <button type="button" class="btn" onClick={p.onSamples} data-documents-start-samples-open>
                架空の保険証券の見本で試す
              </button>
            </li>
          ) : null}
          <li>
            <b>欄に打つ</b>
            <span>書類を見ながら入力の欄に打ってもかまいません（書類待ちの欄は、値を打つと消えます）。</span>
          </li>
        </ul>
        <div class="dr-foot">
          <button type="button" class="btn" onClick={p.onClose} data-documents-start-close>
            閉じる
          </button>
        </div>
      </div>
    </>
  );
}
