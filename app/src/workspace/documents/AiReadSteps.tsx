// AI で書類を読み取るときの3つの手順（入力のホームの「取り込む」の入口と、「この書類を読む」の画面で同じ部品。0151 の追記 2026-12-03）。
// ① この世帯を AI と共有する（未接続なら AI と接続する。保存していない世帯・見本の世帯は共有できない）
// ② AI のアプリに書類を渡して、ファイナンシアに候補を出すよう頼む（頼み方の例を1行）
// ③ 届いた候補を書類の読み取りの確認画面で承認する（読んだ書類が無いうちは押せない）
// 長い説明は要点だけを手順の下に小さく残す（同意の条件・番号などは読まない・メモは渡さない）
import type { WorkingHousehold } from "../input/household.ts";
import { pendingTotal } from "./log.ts";

/** ② で AI のアプリに渡す書類（読める書類の種類の名前） */
export const AI_READ_DOCS = "保険証券・ご契約内容のお知らせ・設計書・課税明細書・路線価図";
/** ② の頼み方の例 */
export const AI_READ_ASK = "「この保険証券を読んで、ファイナンシアに候補を出して」";
/** ③ で、読んだ書類がまだ無いときの文 */
export const AI_READ_WAIT = "候補が届くと開けます";
/** 手順の下に小さく残す要点 */
export const AI_READ_NOTE =
  "承認したものだけが現状に入ります。書類を含む外部AIへの同意がある世帯と、架空の世帯だけで使えます。個人番号などの番号・土地の所在は読みません・残しません。面談の履歴とメモは、書類の読み取りでは渡しません。";

export interface AiReadStepsProps {
  wh: WorkingHousehold;
  /** 保存した世帯だけ（AI と接続していれば同意と共有の画面、していなければ AI との接続の設定を開く） */
  ai?: { connected: boolean; onOpen: () => void } | undefined;
  /** 見本の世帯か（① の文を見本の世帯の文にする） */
  sample: boolean;
  /** 書類の読み取りの確認画面を開く（無ければ ③ のボタンを出さず、文だけ） */
  onReview?: (() => void) | undefined;
  /** data- の名前の頭（入口は imports-ai、「この書類を読む」は documents-start-ai） */
  tag: "imports-ai" | "documents-start-ai";
}

export function AiReadSteps(p: AiReadStepsProps) {
  const readings = p.wh.documents?.readings ?? [];
  const pending = pendingTotal(p.wh);
  return (
    <div class="doc-ai" {...{ [`data-${p.tag}-steps`]: true }}>
      <ol class="doc-ai-steps">
        <li data-ai-step="1">
          <b>この世帯を AI と共有する</b>
          {p.ai !== undefined ? (
            <button type="button" class="btn small" onClick={p.ai.onOpen} {...{ [`data-${p.tag}-open`]: true }}>
              {p.ai.connected ? "この世帯を AI と共有する" : "AI と接続する"}
            </button>
          ) : (
            <span class="in-note" {...{ [`data-${p.tag}-unsaved`]: true }}>
              {p.sample ? "見本の世帯は AI と共有できません。" : "保存していない世帯は AI と共有できません。世帯を保存してから使ってください。"}
            </span>
          )}
        </li>
        <li data-ai-step="2">
          <b>AI のアプリ（Claude など）に書類を渡して、ファイナンシアに候補を出すよう頼む</b>
          <span class="in-note">
            書類: {AI_READ_DOCS}。頼み方の例: {AI_READ_ASK}
          </span>
        </li>
        <li data-ai-step="3">
          <b>届いた候補を、書類の読み取りの確認画面で承認する</b>
          {p.onReview !== undefined ? (
            <button type="button" class="btn small" onClick={p.onReview} disabled={readings.length === 0} data-documents-open>
              書類の読み取りの確認画面を開く{readings.length === 0 ? "" : pending > 0 ? `（未決 ${pending}件）` : `（${readings.length}通）`}
            </button>
          ) : null}
          {readings.length === 0 ? (
            <span class="in-note" data-documents-wait>
              {AI_READ_WAIT}
            </span>
          ) : null}
        </li>
      </ol>
      <p class="in-note doc-ai-note">{AI_READ_NOTE}</p>
    </div>
  );
}
