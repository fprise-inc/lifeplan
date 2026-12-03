// 世帯の選択のメニューの頭: 開いている世帯の状態（構成と年齢・計算の基準・保存の状態・AIとの共有）。
// 上の帯からは外した状態の表示を、ここでまとめて見る。開いている世帯を閉じる入口（「この世帯を閉じる」。0270）も、開いている世帯の名前の横に置く。
// 見た目（0270 の追記 2026-12-03）: 項目名（開いている世帯・保存・AIとの共有）は左の列に小さく淡く、値は読みやすく。
// 家族は1人ずつ枠で区切り、保存とAIとの共有は色つきの小さな印＋短い文（印にも文字を入れ、色だけに頼らない）。操作のリンクは右の列にそろえる
import type { ShareState } from "../ai/model.ts";
import { aiNowMark, type NowMark } from "./status.ts";

export interface HouseholdNowProps {
  /** 顧客番号、または見本の名前 */
  title: string;
  /** 架空の世帯（「架空」の印を出す） */
  fictional?: boolean;
  /** 家族の1人ずつ。例: [「ご本人 45歳」, 「配偶者 43歳」] */
  members: readonly string[] | null;
  /** 例: 「2026年10月時点」 */
  asOf: string | null;
  /** 保存の状態（印と文。status.ts の saveText・pendingSampleSaveText）。state は data-save-state に出す値 */
  save: NowMark & { state: string };
  /** AIとの共有（事務所でAIを使わない設定のときは null）。remaining は共有中の残りの時間（例「残り1時間30分」） */
  ai: { state: ShareState; remaining?: string | null; onOpen: (() => void) | null } | null;
  /** 開いている世帯を閉じる（0270。閉じると世帯の一覧の画面に戻る。無ければ出さない） */
  onClose?: (() => void) | null;
}

/** 色つきの小さな印（色だけに頼らず、印の中に文字を入れる） */
function Mark({ m }: { m: NowMark }) {
  return <span class={`hh-now-mark t-${m.tone}`}>{m.label}</span>;
}

export function HouseholdNow(p: HouseholdNowProps) {
  const ai = p.ai === null ? null : aiNowMark(p.ai.state, p.ai.remaining ?? null);
  return (
    <section class="card hh-now" aria-label="開いている世帯の状態" data-household-now>
      <dl>
        <div>
          <dt>開いている世帯</dt>
          <dd class="hh-now-val">
            <span class="hh-now-title">
              <b>{p.title}</b>
              {p.fictional === true ? (
                <span class="pl-tag hh-fictional-tag" title="AIの候補から作った架空の世帯（お客さまの世帯ではありません）" data-household-now-fictional>
                  架空
                </span>
              ) : null}
            </span>
            {p.members !== null && p.members.length > 0 ? (
              <ul class="hh-now-members" aria-label="家族と年齢">
                {p.members.map((m, k) => (
                  <li key={k}>{m}</li>
                ))}
              </ul>
            ) : null}
            {p.asOf !== null ? <span class="tag hh-now-asof">{p.asOf}の計算</span> : null}
          </dd>
          {p.onClose != null ? (
            <dd class="hh-now-act">
              <button type="button" class="link-btn" onClick={p.onClose} title="開いている世帯を閉じて、世帯を開いていない画面に戻ります（席を外すとき・お客さまが変わるとき）" data-close-household>
                この世帯を閉じる
              </button>
            </dd>
          ) : null}
        </div>
        <div>
          <dt>保存</dt>
          <dd class="hh-now-val hh-now-state" role="status" data-save-state={p.save.state}>
            <Mark m={p.save} />
            <span class="hh-now-note" title={p.save.title}>
              {p.save.text}
            </span>
          </dd>
        </div>
        {p.ai !== null && ai !== null ? (
          <div>
            <dt>AIとの共有</dt>
            <dd class="hh-now-val hh-now-state" data-ai-now={p.ai.state === "sharing" ? "sharing" : "idle"} data-ai-state={p.ai.state}>
              <Mark m={ai} />
              <span class="hh-now-note">{ai.text}</span>
            </dd>
            {p.ai.onOpen !== null ? (
              <dd class="hh-now-act">
                <button type="button" class="link-btn" onClick={p.ai.onOpen} data-open-ai-share>
                  この世帯の同意と共有
                </button>
              </dd>
            ) : null}
          </div>
        ) : null}
      </dl>
    </section>
  );
}

/** 結果・万一のときの画面の頭: 計算の前提の世帯の年齢と基準の月（顧客と一緒に見るときに、何時点のだれの計算かが分かるように小さく） */
export function BasisLine({ members, asOf }: { members: string; asOf: string }) {
  return (
    <p class="basis-line" data-basis>
      <span>{members}</span>
      <span class="tag">{asOf}</span>
    </p>
  );
}
