// 0269: Windows の削除の手順（アンインストーラー）が、どの道からもアプリのデータのフォルダを消さないこと。
// Tauri の既定の NSIS のひな形は、削除の手順の確認画面に「アプリのデータを削除する」の印を出し、付けると
// %APPDATA%\<識別子> と %LOCALAPPDATA%\<識別子> を丸ごと消す（世帯・鍵置き場・毎日のバックアップが入っている）。
// ファイナンシアは、その部分を消したひな形（app/src-tauri/windows/installer.nsi）を使う。ここでは、その中身を検査する。
// Windows の上で入れて消してもデータが残ることは、app-bundle のワークフローの Windows のジョブで試す。
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "smol-toml";
import { signingPlan, type Signing } from "../scripts/signing.ts";
import { APP_DIR, REPO_DIR } from "../scripts/lib.ts";

interface Conf {
  bundle: { windows?: { nsis?: Record<string, unknown>; wix?: Record<string, unknown> } };
}
const conf = JSON.parse(readFileSync(join(APP_DIR, "src-tauri", "tauri.conf.json"), "utf8")) as Conf;
const nsis = conf.bundle.windows?.nsis ?? {};
const wix = conf.bundle.windows?.wix ?? {};
const templatePath = typeof nsis.template === "string" ? join(APP_DIR, "src-tauri", nsis.template) : "";
const template = templatePath !== "" && existsSync(templatePath) ? readFileSync(templatePath, "utf8") : "";

/** NSIS のスクリプトから、アプリのデータを消しうる行を探す（注釈の行は見ない）。見つけた行を返す */
function dataDeletionProblems(script: string): string[] {
  const problems: string[] = [];
  script.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (line === "" || line.startsWith(";") || line.startsWith("#")) return;
    const at = `${i + 1} 行目: ${line}`;
    // 印そのもの・印の文言・コマンドラインの引数（tauri-cli 2.13 からは /DELETEAPPDATA で印を付けたことにできる）
    if (/deleteappdata/i.test(line)) problems.push(`「アプリのデータを削除する」の印か引数が残っている（${at}）`);
    // 中身ごと消す RMDir /r は、ひな形のどこにも要らない（インストール先は中のファイルを1つずつ消してから空のフォルダだけ消す）
    if (/\bRMDir\b[^\n]*\/r\b/i.test(line)) problems.push(`フォルダを中身ごと消す RMDir /r がある（${at}）`);
    // アプリのデータの場所（ローミングの APPDATA）は、ひな形のどこからも触らない
    if (/\$APPDATA\b/.test(line)) problems.push(`$APPDATA に触れている（${at}）`);
    // LOCALAPPDATA はユーザー単位のインストール先（$LOCALAPPDATA\${PRODUCTNAME}）を決める所だけ
    if (/\$LOCALAPPDATA\b/.test(line) && !/^StrCpy \$INSTDIR "\$LOCALAPPDATA\\\$\{PRODUCTNAME\}"$/.test(line)) {
      problems.push(`$LOCALAPPDATA をインストール先を決める所の外で使っている（${at}）`);
    }
    // 識別子のフォルダ（%APPDATA%\<識別子> など）を消す・移す
    if (/^(Delete|RMDir|Rename|CopyFiles)\b/i.test(line) && /\$\{BUNDLEID\}|\{\{bundle_id\}\}/.test(line)) {
      problems.push(`識別子のフォルダを消すか動かしている（${at}）`);
    }
  });
  return problems;
}

describe("Windows の削除の手順はアプリのデータを消さない（0269）", () => {
  it("NSIS は既定のひな形でなく、印を消したひな形を使う", () => {
    expect(nsis.template).toBe("windows/installer.nsi");
    expect(existsSync(templatePath)).toBe(true);
  });

  it("ひな形に、アプリのデータを消す行・印・引数が無い", () => {
    expect(template).not.toBe("");
    expect(dataDeletionProblems(template)).toEqual([]);
    // 削除の手順の確認画面そのものは残す（画面で「アンインストール」を押すまで何も消さない）
    expect(template).toMatch(/!insertmacro MUI_UNPAGE_CONFIRM/);
    expect(template).not.toMatch(/MUI_PAGE_CUSTOMFUNCTION_SHOW un\.Confirm/);
  });

  it("検査は、Tauri の既定のひな形の消す行を見つける（検査が空振りしていないこと）", () => {
    // tauri-cli v2.12.1 の既定のひな形の、印と消す所の抜き書き
    const upstream = [
      "Var DeleteAppDataCheckboxState",
      `  System::Call 'user32::CreateWindowEx(i r3, w "\${__NSD_CheckBox_CLASS}", w "$(deleteAppData)", i \${__NSD_CheckBox_STYLE}, i r4, i r5, i r6, i r7, p r1, i0, i0, i0) i .s'`,
      "  ${If} $DeleteAppDataCheckboxState = 1",
      "    SetShellVarContext current",
      '    RmDir /r "$APPDATA\\${BUNDLEID}"',
      '    RmDir /r "$LOCALAPPDATA\\${BUNDLEID}"',
      '  ${GetOptions} $CMDLINE "/DELETEAPPDATA" $DeleteAppDataCheckboxState',
      '  RMDir "$LOCALAPPDATA\\${BUNDLEID}"',
    ].join("\n");
    const found = dataDeletionProblems(upstream);
    for (const n of [1, 2, 3, 5, 6, 7, 8]) expect(found.join("\n")).toContain(`${n} 行目`);
    // 注釈の行・インストール先を決める行は問題にしない
    expect(dataDeletionProblems('; RmDir /r "$APPDATA\\${BUNDLEID}"\n      StrCpy $INSTDIR "$LOCALAPPDATA\\${PRODUCTNAME}"\n  RMDir "$INSTDIR"')).toEqual([]);
  });

  it("ひな形の元にした Tauri の版が、使っている @tauri-apps/cli の版と同じ（上げたら写し直す）", () => {
    const pinned = /^; \[financia\] tauri-cli-version: (\S+)$/m.exec(template)?.[1];
    const pkg = JSON.parse(readFileSync(join(APP_DIR, "package.json"), "utf8")) as { devDependencies: Record<string, string> };
    const lock = JSON.parse(readFileSync(join(APP_DIR, "package-lock.json"), "utf8")) as { packages: Record<string, { version?: string }> };
    expect(pinned).toBeDefined();
    expect(pkg.devDependencies["@tauri-apps/cli"]).toBe(pinned);
    expect(lock.packages["node_modules/@tauri-apps/cli"]?.version).toBe(pinned);
  });

  it("NSIS の差し込み（installerHooks）を足すなら、そこにも消す行が無い", () => {
    if (nsis.installerHooks === undefined) return;
    const hooks = readFileSync(join(APP_DIR, "src-tauri", String(nsis.installerHooks)), "utf8");
    expect(dataDeletionProblems(hooks)).toEqual([]);
  });

  it("MSI（WiX）は Tauri の既定のひな形のまま（インストール先とショートカットだけを消し、アプリのデータに触れない）", () => {
    // ひな形・断片を足すと、アプリのデータを消す手順を入れられる。足すときは、この試験と 0269 を直す
    expect(Object.keys(wix).sort()).toEqual(["language"]);
  });

  it("配布のビルドの上書き（bundle.ts の --config）は、NSIS と WiX の設定に触れない", () => {
    const dist = parse(readFileSync(join(REPO_DIR, "config", "distribution.toml"), "utf8")) as unknown as { signing: Signing };
    const env = { AZURE_CLIENT_ID: "x", AZURE_CLIENT_SECRET: "x", AZURE_TENANT_ID: "x" };
    for (const e of [env, {}]) {
      const windows = signingPlan("windows", dist.signing, e, "Financia").config.bundle.windows as Record<string, unknown> | undefined;
      expect(windows?.nsis).toBeUndefined();
      expect(windows?.wix).toBeUndefined();
    }
  });
});
