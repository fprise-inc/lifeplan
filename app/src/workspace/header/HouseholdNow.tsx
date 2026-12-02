// 世帯の選択のメニューの頭: 開いている世帯の状態（構成と年齢・計算の基準・保存の状態・AIとの共有）。
// 上の帯からは外した状態の表示を、ここでまとめて見る。開いている世帯を閉じる入口（「この世帯を閉じる」。0270）も、開いている世帯の名前の横に置く
export interface HouseholdNowProps {
  /** 顧客番号、または見本の名前 */
  title: string;
  /** 架空の世帯（「架空」の印を出す） */
  fictional?: boolean;
  /** 例: 「ご本人 45歳・配偶者 43歳」 */
  members: string | null;
  /** 例: 「2026年10月時点」 */
  asOf: string | null;
  save: { text: string; cls: string; state: string };
  /** AIとの共有（事務所でAIを使わない設定のときは null） */
  ai: { text: string; sharing: boolean; onOpen: (() => void) | null } | null;
  /** 開いている世帯を閉じる（0270。閉じると世帯の一覧の画面に戻る。無ければ出さない） */
  onClose?: (() => void) | null;
}

export function HouseholdNow(p: HouseholdNowProps) {
  return (
    <section class="card hh-now" aria-label="開いている世帯の状態" data-household-now>
      <dl>
        <div>
          <dt>開いている世帯</dt>
          <dd>
            <b>{p.title}</b>
            {p.fictional === true ? (
              <span class="pl-tag hh-fictional-tag" title="AIの候補から作った架空の世帯（お客さまの世帯ではありません）" data-household-now-fictional>
                架空
              </span>
            ) : null}
            {p.members !== null ? <span class="hh-now-members">{p.members}</span> : null}
            {p.asOf !== null ? <span class="tag">{p.asOf}の計算</span> : null}
            {p.onClose != null ? (
              <button type="button" class="link-btn hh-now-close" onClick={p.onClose} title="開いている世帯を閉じて、世帯を開いていない画面に戻ります（席を外すとき・お客さまが変わるとき）" data-close-household>
                この世帯を閉じる
              </button>
            ) : null}
          </dd>
        </div>
        <div>
          <dt>保存</dt>
          <dd class={`save-state ${p.save.cls}`} role="status" data-save-state={p.save.state}>
            {p.save.text}
          </dd>
        </div>
        {p.ai !== null ? (
          <div>
            <dt>AIとの共有</dt>
            <dd class={p.ai.sharing ? "hh-now-ai on" : "hh-now-ai"} data-ai-now={p.ai.sharing ? "sharing" : "idle"}>
              <span>{p.ai.text}</span>
              {p.ai.onOpen !== null ? (
                <button type="button" class="link-btn" onClick={p.ai.onOpen} data-open-ai-share>
                  この世帯の同意と共有
                </button>
              ) : null}
            </dd>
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
