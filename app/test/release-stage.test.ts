// 版の段階（α版・β版）の表示（0009 の5 の追記 2026-12-01）: FP だけが見る所（FP のメニューの「ファイナンシアへ」・要望・不具合を送る）にだけ出し、
// お客さまに見せる所（提案書などの PDF の見本の画面・URL で答えるヒアリングのお客さまのページ・持ち帰り用のレポート・提案書の帳票）には出さない
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { h } from "preact";
import { renderToString } from "preact-render-to-string";
import { parse } from "smol-toml";
import { RELEASE_STAGE } from "../src/generated/distribution.ts";
import { FpMenu, fpMenuGroups, fpMenuWithoutHousehold } from "../src/workspace/header/FpMenu.tsx";
import { editionText, stageName } from "../src/workspace/notices/edition.ts";
import { FeedbackPanel } from "../src/workspace/notices/FeedbackPanel.tsx";
import { APP_DIR, REPO_DIR } from "../scripts/lib.ts";

const noop = () => undefined;

describe("版の段階の決め方", () => {
  it("段階は config/distribution.toml の [release] の stage の1か所（画面は prepare-assets が写す）", () => {
    const dist = parse(readFileSync(join(REPO_DIR, "config", "distribution.toml"), "utf8")) as { release?: { stage?: string } };
    expect(["alpha", "beta", "release"]).toContain(dist.release?.stage);
    expect(RELEASE_STAGE).toBe(dist.release?.stage);
  });

  it("α版・β版は名前を付け、正式版は版の番号だけ", () => {
    expect(stageName("alpha")).toBe("α版");
    expect(stageName("beta")).toBe("β版");
    expect(stageName("release")).toBeNull();
    expect(editionText("0.1.0", "alpha")).toBe("α版 0.1.0");
    expect(editionText("0.2.0", "beta")).toBe("β版 0.2.0");
    expect(editionText("1.0.0", "release")).toBe("1.0.0");
  });
});

describe("FP だけが見る所に出す", () => {
  it("FP のメニューの「ファイナンシアへ」の下に、お使いの版を小さく添える（世帯を開いていないときも）", () => {
    const office = { storage: "このPCの中", share: "オフ（既定）" };
    for (const groups of [fpMenuGroups({ snapshots: 0, review: null, imports: null, office }), fpMenuWithoutHousehold(office), fpMenuWithoutHousehold(null)]) {
      const fb = groups.find((g) => g.id === "feedback");
      expect(fb?.foot).toBe(`お使いの版: ${editionText()}`);
      // ほかのまとまりには添えない
      expect(groups.filter((g) => g.id !== "feedback" && g.foot !== undefined)).toEqual([]);
    }
    const html = renderToString(h(FpMenu, { groups: fpMenuWithoutHousehold(office), onPick: noop, initialOpen: true }));
    expect(html).toContain("data-fp-menu-edition");
    expect(html).toContain(`お使いの版: ${editionText()}`);
    if (RELEASE_STAGE !== "release") expect(html).toContain(stageName(RELEASE_STAGE));
    // 閉じているとき（上の帯に出ているのはボタンだけ）は出さない
    expect(renderToString(h(FpMenu, { groups: fpMenuWithoutHousehold(office), onPick: noop }))).not.toContain("お使いの版");
  });

  it("要望・不具合を送るの見出しの下に、お使いの版を出す（フォームに入れる版の番号は変えない）", () => {
    const html = renderToString(h(FeedbackPanel, { receipts: [], template: "https://example.com/f?no={受付番号}&ver={版}", appVersion: "0.1.0", os: "macOS", onSend: async () => undefined, onAdd: noop, onClose: noop, initialCode: "R-7K2Q" }));
    expect(html).toContain("data-feedback-edition");
    expect(html).toContain(`お使いの版: ${editionText("0.1.0")}`);
    expect(html).toContain("アプリの版（0.1.0）");
  });
});

/** フォルダの中のソースの文（.ts・.tsx・.typ・.css・.html） */
function sources(dir: string): { file: string; text: string }[] {
  const out: { file: string; text: string }[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...sources(p));
    else if (/\.(ts|tsx|typ|css|html)$/.test(name)) out.push({ file: p, text: readFileSync(p, "utf8") });
  }
  return out;
}

describe("お客さまに見せる所には出さない", () => {
  // 提案書の画面（PDF の見本）・URL で答えるヒアリングのお客さまのページ・持ち帰り用のレポート・提案書の帳票（公式の部品と SDK の見本）
  const places = [
    join(APP_DIR, "src", "workspace", "report"),
    join(APP_DIR, "src", "hearingForm"),
    join(APP_DIR, "src", "takeaway"),
    join(REPO_DIR, "hearing", "src", "web"),
    join(REPO_DIR, "report", "typst"),
    join(REPO_DIR, "sdk", "examples", "reports"),
  ];
  it.each(places)("%s", (dir) => {
    for (const { file, text } of sources(dir)) {
      for (const bad of ["α版", "β版", "β版・試算", "RELEASE_STAGE", "notices/edition", "editionText", "watermark"]) {
        expect(text.includes(bad), `${file} に ${bad}`).toBe(false);
      }
    }
  });
});
