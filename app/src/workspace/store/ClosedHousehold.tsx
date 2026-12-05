// 世帯を開いていないときの画面（0270）: 世帯を閉じた後・起動したときに世帯を開かない設定のとき。世帯の中身は何も出さず、
// 世帯の一覧を開く入口と、新しい世帯を作る入口（世帯の一覧の「新規作成」と同じ処理。区分を使う事務所は、作るボタンのすぐ下で区分も選ぶ）だけを置く
import { useEffect, useState } from "preact/hooks";
import { CategorySelect, defaultCategory } from "./HouseholdPanel.tsx";
import type { Category } from "./numbering.ts";
import { CLOSED_TITLE } from "./closing.ts";

export interface ClosedHouseholdProps {
  onOpenList: () => void;
  /** 空の世帯を作って開く（区分を使わないときは undefined）。null のときは作る入口を出さない（保存先が無い・区分を使うかまだ決めていない） */
  onCreate: ((category: string | undefined) => void) | null;
  categories: readonly Category[];
}

export function ClosedHousehold(p: ClosedHouseholdProps) {
  const [cat, setCat] = useState(defaultCategory(p.categories));
  // 区分の一覧が変わったら、既定を合わせる（世帯の一覧の「新しく作る」と同じ決め方）
  useEffect(() => {
    if (cat === undefined || !p.categories.some((c) => c.code === cat)) setCat(defaultCategory(p.categories));
  }, [p.categories]);
  const onCreate = p.onCreate;
  return (
    <section class="card closed-hh" aria-label={CLOSED_TITLE} data-household-closed>
      <h2>{CLOSED_TITLE}</h2>
      {/* 2つのボタンを横に同じ幅で並べ、区分の選択は「新しい世帯を作る」のすぐ下に見出し付きで置く（作るボタンと1つのまとまり）。
          作る入口が無いときは「世帯の一覧を開く」だけが真ん中。狭い幅では縦に積む（store.css） */}
      <div class={onCreate !== null ? "closed-hh-actions two" : "closed-hh-actions"}>
        <div class="closed-hh-open">
          <button type="button" class="btn primary" onClick={p.onOpenList} data-open-household-list>
            世帯の一覧を開く
          </button>
        </div>
        {onCreate !== null ? (
          <div class="closed-hh-create">
            <button type="button" class="btn" onClick={() => onCreate(cat)} data-closed-create>
              新しい世帯を作る
            </button>
            {p.categories.length > 0 ? (
              <label class="closed-hh-cat">
                <span>区分</span>
                <CategorySelect categories={p.categories} value={cat} onChange={setCat} label="新しい世帯の区分" />
              </label>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
