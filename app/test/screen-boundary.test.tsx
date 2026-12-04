// 画面の表示のエラーの受け止め（0234 の追記 2026-12-04）: 描画の途中の例外で画面が消えたまま止まらないよう、上のタブの中身と画面全体で
// 受け止めて、「この画面でエラーが起きました」の文・もう一度表示する・ほかの画面へ・報告する手段を出し、エラーの記録に1回だけ残す
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { options } from "preact";
import { renderToString } from "preact-render-to-string";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as log from "../src/workspace/notices/errorLog.ts";
import { SCREEN_ERROR_TEXT, ScreenBoundary } from "../src/workspace/notices/ScreenBoundary.tsx";

type Sent = Parameters<Parameters<typeof log.setErrorSink>[0] & object>[0];

/** 以前あった形の例外（見本の世帯を開いたら、計算の要求が無いまま描いた） */
function Broken(props: { req?: { input: string } }): preact.JSX.Element {
  return <p>{props.req!.input}</p>;
}

const SRC = join(import.meta.dirname, "..", "src");

describe("画面の表示のエラーの受け止め", () => {
  let sent: Sent[];
  const before = (options as { errorBoundaries?: boolean }).errorBoundaries;
  beforeEach(() => {
    log.resetErrorLogForTest();
    sent = [];
    log.setErrorSink(async (r) => void sent.push(r));
    log.setErrorPlace("結果");
    // 文字列に描く試験の部品で、受け止めを効かせる（画面の Preact は既定で効く）
    (options as { errorBoundaries?: boolean }).errorBoundaries = true;
  });
  afterEach(() => {
    log.resetErrorLogForTest();
    (options as { errorBoundaries?: boolean }).errorBoundaries = before;
  });

  it("タブの中身の例外: 画面を消さずに文と手段を出し、記録に1回だけ「画面の表示」で残す", () => {
    const html = renderToString(
      <ScreenBoundary scope="tab" onFeedback={() => undefined} other={{ label: "結果の画面へ", onClick: () => undefined }}>
        <Broken />
      </ScreenBoundary>,
    );
    expect(html).toContain(SCREEN_ERROR_TEXT.tabTitle);
    expect(html).toContain("AI に「何が起きたか調べて」と聞くか、「要望・不具合を送る」から報告できます");
    expect(html).toContain(SCREEN_ERROR_TEXT.tabMove);
    expect(html).toContain(">もう一度表示する<");
    expect(html).toContain(">要望・不具合を送る<");
    expect(html).toContain(">結果の画面へ<");
    expect(html).not.toContain(SCREEN_ERROR_TEXT.reload);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual({ kind: "screen", action: "画面の表示", place: "結果", message: expect.stringMatching(/^TypeError: /) });
    // 調べるのに要る所（何を読もうとしたか）が文に入る（本体が削っても残る形）
    expect(sent[0]!.message).toContain("input");
  });

  it("画面全体の例外: 読み込み直す手段を出す（要望・不具合を送るは読み込み直した後の FP のメニューから）", () => {
    const html = renderToString(
      <ScreenBoundary scope="app">
        <Broken />
      </ScreenBoundary>,
    );
    expect(html).toContain(SCREEN_ERROR_TEXT.appTitle);
    expect(html).toContain(SCREEN_ERROR_TEXT.appReload);
    expect(html).toContain(">画面を読み込み直す<");
    expect(html).not.toContain("data-screen-error-feedback");
    expect(sent).toHaveLength(1);
  });

  it("エラーが無ければ中身をそのまま出し、何も残さない", () => {
    const html = renderToString(
      <ScreenBoundary scope="tab">
        <Broken req={{ input: "ok" }} />
      </ScreenBoundary>,
    );
    expect(html).toBe("<p>ok</p>");
    expect(sent).toHaveLength(0);
  });

  it("タブ・世帯を変えたら（resetKey）、エラーの表示をやめて表示し直す。「もう一度表示する」も同じ", () => {
    const b = new ScreenBoundary({ scope: "tab", resetKey: "main:a" });
    const states: unknown[] = [];
    b.setState = (s) => {
      states.push(s);
      Object.assign(b.state, s);
    };
    b.state = { failed: true };
    b.props = { scope: "tab", resetKey: "main:a" };
    b.componentDidUpdate({ scope: "tab", resetKey: "main:a" });
    expect(b.state.failed).toBe(true);
    b.componentDidUpdate({ scope: "tab", resetKey: "input:a" });
    expect(b.state.failed).toBe(false);
    b.state = { failed: true };
    b.retry();
    expect(b.state.failed).toBe(false);
    expect(ScreenBoundary.getDerivedStateFromError()).toEqual({ failed: true });
  });

  it("画面のコードで、上のタブの中身と画面全体を受け止めている", () => {
    const app = readFileSync(join(SRC, "workspace", "App.tsx"), "utf8");
    expect(app).toMatch(/<ScreenBoundary\s+scope="tab"/);
    const main = readFileSync(join(SRC, "main.tsx"), "utf8");
    expect(main).toMatch(/<ScreenBoundary scope="app">\s*<App \/>\s*<\/ScreenBoundary>/);
  });
});
