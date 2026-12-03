// 名前を打たせる確認（同期フォルダの PC を外す・このPCの中へ戻す・事務所のメンバーを外す・共有をやめる）の言葉と、画面の文に「札」を出さない決まり。
// - 名前を打つ形は残す（削除ではなく鍵の入れ替えや保存先の移しなので。0013 の 2026-12-03 の追記）
// - 取り消しは、世帯の削除の確認と同じ「やめる」。共有をやめる確認だけは「やめない」（「やめる」だと進むほうと読み違える。0243）
// - 同期フォルダ・共有フォルダに置く世帯の鍵のファイルは「鍵のファイル」と書く
// - 画面に出る文（app/src の ts・tsx のコメントを外した所）に「札」を書かない。画面の印は「印」と書く
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { APP_DIR } from "../scripts/lib.ts";

const src = (...p: string[]) =>
  readFileSync(join(APP_DIR, "src", ...p), "utf8");
const STORAGE = src("workspace", "store", "StoragePanel.tsx");
const OFFICE = src("workspace", "store", "OfficePanel.tsx");

/** 確認の枠（data-…-confirm から、取り消しのボタンまで） */
function confirmBlock(file: string, attr: string): string {
  const i = file.indexOf(attr);
  expect(i, attr).toBeGreaterThan(0);
  const end = file.indexOf("</button>", file.indexOf('class="link-btn"', i));
  return file.slice(i, end + "</button>".length);
}

/** 取り消しのボタンの言葉（確認の枠のいちばん後ろの下線のボタン） */
function cancelText(block: string): string {
  return /\}>\s*([^<>{}]+?)\s*<\/button>$/.exec(block)?.[1] ?? "";
}

describe("名前を打たせる確認の言葉", () => {
  const cases = [
    {
      file: STORAGE,
      attr: "data-sync-remove-confirm",
      input: "data-sync-remove-input",
      cancel: "やめる",
    },
    {
      file: STORAGE,
      attr: "data-sync-end-confirm",
      input: "data-sync-end-input",
      cancel: "やめる",
    },
    {
      file: OFFICE,
      attr: "data-office-remove-confirm",
      input: "data-office-remove-input",
      cancel: "やめる",
    },
    {
      file: OFFICE,
      attr: "data-office-end-confirm",
      input: "data-office-end-input",
      cancel: "やめない",
    },
  ];

  for (const c of cases) {
    it(`${c.attr}: 名前を打つ欄は残し、取り消しは「${c.cancel}」`, () => {
      const block = confirmBlock(c.file, c.attr);
      expect(block).toContain(c.input);
      expect(block).toContain("確認のため");
      expect(cancelText(block)).toBe(c.cancel);
      expect(block).not.toContain("キャンセル");
    });
  }

  it("同期フォルダ・共有フォルダから消す物は「世帯ファイルと鍵のファイル」", () => {
    expect(confirmBlock(STORAGE, "data-sync-end-confirm")).toContain(
      "同期フォルダの世帯ファイルと鍵のファイルを消します。",
    );
    expect(confirmBlock(OFFICE, "data-office-end-confirm")).toContain(
      "共有フォルダの世帯ファイル・鍵のファイルを消します。",
    );
  });
});

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(n)) out.push(p);
  }
  return out;
}

/** コメントを外す（/* … *\/ と JSX の {/* … *\/}・行の頭の // と *・空白の後の // から行末）。行の番号は残す */
function withoutComments(text: string): string[] {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .split("\n")
    .map((l) =>
      /^\s*(\/\/|\*)/.test(l) ? "" : l.replace(/(^|\s)\/\/.*$/, "$1"),
    );
}

describe("画面に出る文に「札」を書かない", () => {
  it("app/src の ts・tsx（コメントの外）に「札」が無い", () => {
    const root = join(APP_DIR, "src");
    const found: string[] = [];
    for (const p of walk(root).filter(
      (f) => !f.includes(join("src", "generated")),
    )) {
      withoutComments(readFileSync(p, "utf8")).forEach((l, i) => {
        if (l.includes("札"))
          found.push(`${p.slice(root.length + 1)}:${i + 1}: ${l.trim()}`);
      });
    }
    expect(found, found.join("\n")).toEqual([]);
  });

  it("貸借対照表の年の説明は「図の左上の印」", () => {
    expect(src("presentation", "BalanceTab.tsx")).toContain(
      "つまみを先に動かした年（図の左上の印で分かります）",
    );
  });
});
