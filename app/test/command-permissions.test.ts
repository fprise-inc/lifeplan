// 本体の命令の一覧が3か所でそろっていること（0016 の1）:
// - 本体が受け付ける命令（app/src-tauri/src/lib.rs の generate_handler!）
// - 権限を作る命令（app/src-tauri/build.rs の COMMANDS。ここに無い命令は allow-<命令> が作られない）
// - 画面に許す命令（app/src-tauri/capabilities/main.json）
// どれかに漏れがあると、開発中のビルドでも製品でも「Command not found」「not allowed」で呼べない。
// 画面の側（app/src/engine/host.ts の invoke）が呼ぶ命令も、本体が受け付けて許している命令だけにする
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { APP_DIR } from "../scripts/lib.ts";

const TAURI = join(APP_DIR, "src-tauri");

/** build.rs の COMMANDS の命令の名前（注釈の行は除く） */
function buildCommands(src: string): string[] {
  const start = src.indexOf("const COMMANDS");
  const body = src.slice(start, src.indexOf("];", start));
  return body
    .split("\n")
    .filter((l) => !l.trim().startsWith("//"))
    .flatMap((l) => [...l.matchAll(/"([a-z_0-9]+)"/g)].map((m) => m[1] as string));
}

/** lib.rs の generate_handler! に並べた命令の名前（モジュールの頭 `store::` などは外す） */
function handlerCommands(src: string): string[] {
  const start = src.indexOf("generate_handler![");
  expect(start, "lib.rs に generate_handler! がありません").toBeGreaterThan(0);
  const body = src.slice(start + "generate_handler![".length, src.indexOf("]", start + "generate_handler![".length));
  return body
    .split("\n")
    .filter((l) => !l.trim().startsWith("//"))
    .join("\n")
    .split(",")
    .map((x) => x.trim())
    .filter((x) => x !== "")
    .map((x) => x.split("::").at(-1) as string);
}

/** capabilities/main.json で許す命令の名前（allow-<命令> の - を _ に戻す） */
function capabilityCommands(json: string): string[] {
  const cap = JSON.parse(json) as { permissions: string[] };
  return cap.permissions.map((p) => (p.startsWith("allow-") ? p.slice("allow-".length).replace(/-/g, "_") : `(命令でない権限) ${p}`));
}

/** 画面の側が invoke で呼ぶ命令の名前 */
function invokedCommands(src: string): string[] {
  return [...src.matchAll(/\binvoke(?:<[^(]*>)?\(\s*"([a-z_0-9]+)"/g)].map((m) => m[1] as string);
}

const sorted = (xs: string[]) => [...new Set(xs)].sort();
const missing = (from: string[], to: string[]) => sorted(from.filter((x) => !to.includes(x)));

describe("本体の命令の一覧が、受け付ける・権限を作る・画面に許すの3か所でそろっている（0016 の1）", () => {
  const handler = handlerCommands(readFileSync(join(TAURI, "src", "lib.rs"), "utf8"));
  const build = buildCommands(readFileSync(join(TAURI, "build.rs"), "utf8"));
  const caps = capabilityCommands(readFileSync(join(TAURI, "capabilities", "main.json"), "utf8"));

  it("読み取れている（どの一覧も空でなく、重なりも無い）", () => {
    expect(handler.length).toBeGreaterThan(100);
    expect(handler).toContain("ai_share_bulk_check");
    for (const [name, list] of [["generate_handler!", handler], ["COMMANDS", build], ["capabilities", caps]] as const) {
      expect(list.length, name).toBeGreaterThan(100);
      expect(list.length, `${name} に同じ命令が2回`).toBe(new Set(list).size);
    }
  });

  it("generate_handler! の命令は、すべて build.rs の COMMANDS にある（無いと権限が作られず呼べない）", () => {
    expect(missing(handler, build)).toEqual([]);
  });

  it("build.rs の COMMANDS の命令は、すべて generate_handler! にある（受け付けない命令の権限を作らない）", () => {
    expect(missing(build, handler)).toEqual([]);
  });

  it("capabilities/main.json が許すのは generate_handler! の命令だけで、漏れも無い", () => {
    expect(missing(handler, caps)).toEqual([]);
    expect(missing(caps, handler)).toEqual([]);
  });

  it("画面が invoke で呼ぶ命令は、すべて本体が受け付けて画面に許している", () => {
    const invoked = invokedCommands(readFileSync(join(APP_DIR, "src", "engine", "host.ts"), "utf8"));
    expect(invoked.length).toBeGreaterThan(100);
    expect(missing(invoked, handler)).toEqual([]);
    expect(missing(invoked, caps)).toEqual([]);
  });
});

describe("一覧の読み取り方", () => {
  it("COMMANDS は注釈の行の \"…\" を拾わない", () => {
    const src = 'const COMMANDS: &[&str] = &[\n    "a_b",\n    // "not_this"\n    "c_1",\n];\nfn x() { let _ = ["z"]; }';
    expect(buildCommands(src)).toEqual(["a_b", "c_1"]);
  });

  it("generate_handler! はモジュールの頭を外し、最後の , の有無を問わない", () => {
    expect(handlerCommands("x.invoke_handler(tauri::generate_handler![\n  a,\n  store::b,\n  // c,\n  ai::d\n])")).toEqual(["a", "b", "d"]);
  });

  it("invoke は型の指定の有無を問わない", () => {
    expect(invokedCommands('invoke("a_b", {}); invoke<Foo<string>>("c_d"); rawInvoke(cmd)')).toEqual(["a_b", "c_d"]);
  });
});
