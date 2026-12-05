// 画面の入口
import "@fontsource/biz-udpgothic/400.css";
import "@fontsource/biz-udpgothic/700.css";
import "./styles/app.css";
import "./styles/header.css";
import "./styles/wire.css";
import "./styles/store.css";
import "./styles/ai.css";
import "./styles/invest.css";
import "./styles/balance.css";
import "./styles/rental.css";
import "./styles/statement.css";
import "./styles/hearingWeb.css";
import "./styles/review.css";
import "./styles/stageTable.css";
import "./takeaway/takeaway.css";
import { render } from "preact";
import { App } from "./workspace/App.tsx";
import { ScreenBoundary } from "./workspace/notices/ScreenBoundary.tsx";
import { isHarmlessRejection, isHarmlessWindowError, messageOf, recordError } from "./workspace/notices/errorLog.ts";

// エラーの記録（0234）: 画面の想定外のエラーを、この PC のエラーの記録に残す（文は本体が削ってから残す。どこにも送らない）。
// ブラウザが出す害のない決まった知らせ（ResizeObserver・出どころの分からない Script error.・拡張機能や WebView の内部・AbortError）は残さない
window.addEventListener("error", (e) => {
  if (!isHarmlessWindowError(e)) recordError({ kind: "screen", action: "画面の処理", message: messageOf(e.error ?? e.message) });
});
window.addEventListener("unhandledrejection", (e) => {
  if (!isHarmlessRejection(e.reason)) recordError({ kind: "screen", action: "画面の処理", message: messageOf(e.reason) });
});

const root = document.getElementById("app");
// 画面全体の最後の受け止め（0234 の追記 2026-12-04）: 描画の途中の例外で画面が消えたまま止まらないよう、文と「画面を読み込み直す」を出し、
// エラーの記録に「画面の表示」で残す。上のタブの中身は App の中でタブごとに受け止める（上の帯とタブは残る）
if (root !== null)
  render(
    <ScreenBoundary scope="app">
      <App />
    </ScreenBoundary>,
    root,
  );

// 開発用のサーバーのときだけ: 画面の中のエラーを開発用のサーバーに送る（WebView の中が見えないときの切り分け用）
if (import.meta.env.DEV) {
  const send = (what: string) => void fetch("/__dev/report", { method: "POST", body: JSON.stringify({ devError: what }) }).catch(() => undefined);
  window.addEventListener("error", (e) => send(String(e.message)));
  window.addEventListener("unhandledrejection", (e) => send(String(e.reason)));
}
