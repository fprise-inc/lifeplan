// 画面の表示のエラーの受け止め（0234 の追記 2026-12-04）。
// - Preact は、描画の途中の例外を受け止める部品が無いと、その部品から上の描画を止めたままにする（画面の一部か全体が消え、
//   状態を戻しても描き直さない）。例外は window の unhandledrejection に届くので記録には残るが、FP には何が起きたか分からない
// - ここで受け止めて、「この画面でエラーが起きました」の文と、もう一度表示する・ほかの画面へ移る・報告する手段を出す
// - 受け止めた例外は、ここで1回だけエラーの記録に残す（受け止めると window には届かないので、二重にはならない）。操作は「画面の表示」
//   （ボタンを押したときの処理のエラーは window の error に届き、今までどおり「画面の処理」で残る）
import { Component, type ComponentChildren } from "preact";
import { messageOf, recordError } from "./errorLog.ts";

/** 受け止める範囲: tab＝上のタブの中身（上の帯とタブは残る）・app＝画面全体（最後の受け止め） */
export type BoundaryScope = "tab" | "app";

export interface ScreenBoundaryProps {
  scope: BoundaryScope;
  /** これが変わったら（タブ・世帯を変えたら）、エラーの表示をやめて表示し直す */
  resetKey?: string;
  /** 「要望・不具合を送る」を開く（tab のときだけ） */
  onFeedback?: (() => void) | null;
  /** ほかの画面へ移るボタン（例: 結果の画面へ） */
  other?: { label: string; onClick: () => void } | null;
  children?: ComponentChildren;
}

interface State {
  failed: boolean;
}

/** 画面の文（試験と手引きで同じ文を見る） */
export const SCREEN_ERROR_TEXT = {
  tabTitle: "この画面でエラーが起きました。",
  appTitle: "画面でエラーが起きました。",
  report: "AI に「何が起きたか調べて」と聞くか、「要望・不具合を送る」から報告できます。エラーはこの PC の「エラーの記録」に残しました（お客さまの名前・金額は残しません）。",
  tabMove: "上のタブから、ほかの画面へ移れます。",
  appReload: "「画面を読み込み直す」を押すと、最初の画面から表示し直します（保存していない変更は残らないことがあります）。",
  retry: "もう一度表示する",
  feedback: "要望・不具合を送る",
  reload: "画面を読み込み直す",
} as const;

export class ScreenBoundary extends Component<ScreenBoundaryProps, State> {
  override state: State = { failed: false };

  static override getDerivedStateFromError(): State {
    return { failed: true };
  }

  override componentDidCatch(error: unknown): void {
    recordError({ kind: "screen", action: "画面の表示", message: messageOf(error) });
  }

  override componentDidUpdate(prev: ScreenBoundaryProps): void {
    if (this.state.failed && prev.resetKey !== this.props.resetKey) this.setState({ failed: false });
  }

  retry = (): void => this.setState({ failed: false });

  override render() {
    if (!this.state.failed) return this.props.children ?? null;
    const t = SCREEN_ERROR_TEXT;
    const { scope, onFeedback, other } = this.props;
    return (
      <div class="screen-error" role="alert" data-screen-error={scope}>
        <p class="screen-error-title">{scope === "tab" ? t.tabTitle : t.appTitle}</p>
        <p>{t.report}</p>
        <p class="pl-sub">{scope === "tab" ? t.tabMove : t.appReload}</p>
        <div class="screen-error-actions">
          <button type="button" class="btn" onClick={this.retry} data-screen-error-retry>
            {t.retry}
          </button>
          {scope === "tab" && onFeedback ? (
            <button type="button" class="btn" onClick={onFeedback} data-screen-error-feedback>
              {t.feedback}
            </button>
          ) : null}
          {scope === "tab" && other ? (
            <button type="button" class="btn" onClick={other.onClick} data-screen-error-other>
              {other.label}
            </button>
          ) : null}
          {scope === "app" ? (
            <button type="button" class="btn" onClick={() => location.reload()} data-screen-error-reload>
              {t.reload}
            </button>
          ) : null}
        </div>
      </div>
    );
  }
}
