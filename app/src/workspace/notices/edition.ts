// お使いの版の表示（α版・β版。0009 の5 の追記 2026-12-01）。
// 版の段階は config/distribution.toml の [release] の stage の1か所に書き、prepare-assets が写す（本体は build.rs が写す）。
// 出すのは FP だけが見る所（FP のメニューの「ファイナンシアへ」と「要望・不具合を送る」）だけ。お客さまに見せる所
// （提案書などの PDF・URL で答えるヒアリングのお客さまのページ・画面の中の PDF の見本・お客さまと一緒に見る画面）には出さない
import { version as APP_VERSION } from "../../../package.json";
import { RELEASE_STAGE } from "../../generated/distribution.ts";

export type ReleaseStage = "alpha" | "beta" | "release";

/** 段階の名前（正式版は名前を出さない） */
export function stageName(stage: ReleaseStage): string | null {
  return stage === "alpha" ? "α版" : stage === "beta" ? "β版" : null;
}

/** お使いの版の文: 「α版 0.1.0」（正式版は「1.0.0」だけ） */
export function editionText(version: string = APP_VERSION, stage: ReleaseStage = RELEASE_STAGE): string {
  const name = stageName(stage);
  return name === null ? version : `${name} ${version}`;
}
