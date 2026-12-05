// 結果の画面のモードの呼び名（0287）。呼び名はここの1か所で決める（ボタン・ヒントの文・グラフの読み上げの名前・事務所の設定の文が読む）。
// 使い方ガイド（docs/app-guide）は文書なので同じ呼び名を書く（app/test/mode-names.test.ts が食い違いを止める）。
// - explain: グラフを1段ずつ積み上げて見せるモード（前の呼び名は「説明モード」。分かりにくいので 2026-12-05 に「順番に説明」にした）
// - monteCarlo: 運用のばらつき（1,000通り）を見せるモード
export const MODE_NAMES = {
  explain: "順番に説明",
  monteCarlo: "モンテカルロ",
} as const;

export type ModeKey = keyof typeof MODE_NAMES;
