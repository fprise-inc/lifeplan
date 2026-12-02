// 世帯を開いていないときの画面（0270）: 世帯を閉じた後・起動したときに世帯を開かない設定のとき。世帯の中身は何も出さず、世帯の一覧を開く入口だけを置く
import { CLOSED_TITLE } from "./closing.ts";

export function ClosedHousehold({ onOpenList }: { onOpenList: () => void }) {
  return (
    <section class="card closed-hh" aria-label={CLOSED_TITLE} data-household-closed>
      <h2>{CLOSED_TITLE}</h2>
      <p>世帯の一覧から、開く世帯を選ぶか、新しく作ります。</p>
      <p>
        <button type="button" class="btn primary" onClick={onOpenList} data-open-household-list>
          世帯の一覧を開く
        </button>
      </p>
    </section>
  );
}
