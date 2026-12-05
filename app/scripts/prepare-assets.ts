// 画面のビルドの前に流す（npm run prepare-assets。dev・build・typecheck・lint・test が先に呼ぶ）
// 1. 計算エンジンのまとめた JS（engine/dist/engine.js）を public/engine/ に写す。本体（Rust）が埋め込むものと同じファイル（0005 の5: 二本立て）。
//    運用のばらつき（モンテカルロ。0287）の計算の側（scripts/montecarlo-worker.js）も同じ所に写す（同じ所の engine.js を読み込む Web Worker）
// 2. 登録簿（registry/rows.yaml・params.yaml・items.yaml）から、表の行・制度の値・入力項目の名前の表（src/generated/labels.ts）を作る
//    入力項目の場所と読み替え表（registry/items.yaml・readings.yaml）から src/generated/readings.ts を作る（0035 の9）
// 3. 持ち帰り用のレポートの画面の部品を1つの JS・CSS にまとめる（scripts/build-takeaway.ts）
// 4. 配布元の設定（config/distribution.toml）から、画面が使う値（要望・不具合のフォームの URL のひな形。0087）を src/generated/distribution.ts に写す
// 5. 画面の定義から、説明の一覧（書き換えられる公式の文。0016 の 2026-11-01・2026-11-02 の追記）を src/generated/texts-catalog.json に作る（本体が埋め込む）
// 6. 受け取った書類の PDF を描く pdf.js の文字の形（CMap・標準のフォント）を public/pdfjs/ に写す（画面と同梱。外へ通信しない。0191）
// 7. AI接続口に同梱する「数字の根拠」の読み方（src/connector/explain.ts）を crates/lifeplan/dist/explain.js にまとめる（scripts/build-explain.ts。0183）
// 8. 学校の一覧（data/schools の schools.csv と aliases.yaml。0217）と、学部・学科の一覧・学校別の学費（data/schools/departments.yaml・data/tuition。0219）を、
//    子ども・教育の学校名の欄が遅れて読む src/generated/schools.data.js にする
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseToml } from "smol-toml";
import { parse } from "yaml";
import { APP_DIR, ENGINE_DIST, REPO_DIR } from "./lib.ts";

const engineJs = join(ENGINE_DIST, "engine.js");
if (!existsSync(engineJs)) {
  console.error("engine/dist/engine.js がありません。先に engine/ で `npm ci && npm run build` を流してください");
  process.exit(1);
}
mkdirSync(join(APP_DIR, "public", "engine"), { recursive: true });
copyFileSync(engineJs, join(APP_DIR, "public", "engine", "engine.js"));
copyFileSync(join(APP_DIR, "scripts", "montecarlo-worker.js"), join(APP_DIR, "public", "engine", "montecarlo-worker.js"));

// 6. pdf.js の文字の形（入っていなければ写す。版が変わったら写し直す）。CMap（Adobe の BSD-3-Clause）と標準のフォントのうち Foxit の物（BSD-3-Clause）だけ。
//    Liberation のフォント（GPL-2.0 と例外）は同梱しない（0021。無ければ pdf.js は OS のフォントで代わりに描く）
const pdfjsDir = join(APP_DIR, "node_modules", "pdfjs-dist");
const pdfjsVersion = (JSON.parse(readFileSync(join(pdfjsDir, "package.json"), "utf8")) as { version: string }).version;
const pdfjsOut = join(APP_DIR, "public", "pdfjs");
const pdfjsStamp = join(pdfjsOut, "VERSION");
const pdfjsMark = `${pdfjsVersion} cmaps+foxit`;
if (!existsSync(pdfjsStamp) || readFileSync(pdfjsStamp, "utf8") !== pdfjsMark) {
  cpSync(join(pdfjsDir, "cmaps"), join(pdfjsOut, "cmaps"), { recursive: true });
  cpSync(join(pdfjsDir, "standard_fonts"), join(pdfjsOut, "standard_fonts"), { recursive: true, filter: (src) => !/Liberation/i.test(src) });
  cpSync(join(pdfjsDir, "LICENSE"), join(pdfjsOut, "LICENSE"));
  writeFileSync(pdfjsStamp, pdfjsMark);
}

type Entry = { id: string; label?: string; status?: string };
const labels = (file: string): Record<string, string> => {
  const doc = parse(readFileSync(join(REPO_DIR, "registry", file), "utf8")) as { entries: Entry[] };
  const out: Record<string, string> = {};
  for (const e of doc.entries) if (typeof e.label === "string" && e.status !== "removed") out[e.id] = e.label;
  return out;
};
/** 入力項目の名前の短い形: 説明の括弧（「（」から後ろ）を外し、「案」を画面の呼び方の「プラン」にする */
const shortItemLabels = (all: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(all).map(([id, l]) => [id, (l.includes("（") ? l.slice(0, l.indexOf("（")) : l).replaceAll("案", "プラン")]));
mkdirSync(join(APP_DIR, "src", "generated"), { recursive: true });
const text = [
  "// 自動生成（scripts/prepare-assets.ts）。手で書き換えない。登録簿（registry/）の名前",
  `export const ROW_LABELS: Readonly<Record<string, string>> = ${JSON.stringify(labels("rows.yaml"), null, 1)};`,
  `export const PARAM_LABELS: Readonly<Record<string, string>> = ${JSON.stringify(labels("params.yaml"), null, 1)};`,
  "// 入力項目IDの短い名前（AIに渡す項目・AIからの候補の項目の表示に使う。説明の括弧を外し、画面の呼び方「プラン」にそろえる）",
  `export const ITEM_LABELS: Readonly<Record<string, string>> = ${JSON.stringify(shortItemLabels(labels("items.yaml")), null, 1)};`,
  "",
].join("\n");
const target = join(APP_DIR, "src", "generated", "labels.ts");
if (!existsSync(target) || readFileSync(target, "utf8") !== text) writeFileSync(target, text);

// 2b. 入力項目ID の場所（registry/items.yaml の collection・path）と読み替え表（registry/readings.yaml）→ src/generated/readings.ts（0035 の9）
type Place = { id: string; status: string; replacedBy?: string | null; collection?: string | null; path?: string[] };
const itemDoc = parse(readFileSync(join(REPO_DIR, "registry", "items.yaml"), "utf8")) as { entries: Place[] };
const places: Record<string, { collection: string | null; path: string[]; status: string; replacedBy: string | null }> = {};
for (const e of itemDoc.entries) if (e.path !== undefined) places[e.id] = { collection: e.collection ?? null, path: e.path, status: e.status, replacedBy: e.replacedBy ?? null };
const readingDoc = parse(readFileSync(join(REPO_DIR, "registry", "readings.yaml"), "utf8")) as { kind: string; entries: unknown[] };
if (readingDoc.kind !== "reading") throw new Error("registry/readings.yaml: kind は reading");
// 物の集まりの名前（エンジンの入力のスキーマの x-collection）→ 世帯の欄の名前と、構成員を指す欄（x-owner。プランの差分の足す先と相手の確かめ。0036 の2・7）
const engineInput = JSON.parse(readFileSync(join(REPO_DIR, "engine", "schemas", "engine.input.json"), "utf8")) as { $defs: { household: { properties: Record<string, { "x-collection"?: string; "x-owner"?: string[] }> } } };
const collections: Record<string, { field: string; owners: string[] }> = {};
for (const [field, def] of Object.entries(engineInput.$defs.household.properties)) if (def["x-collection"] !== undefined) collections[def["x-collection"]] = { field, owners: def["x-owner"] ?? [] };
// 入力項目の値の中で値の箱を持つ場所と、省けない場所（並びの要素は *。"" は入力項目の値そのもの）。差分を書くときに、値の無い欄を
// 箱で書くか・「該当なし」で欄を消してよいかを決める（0036 の4・0035 の3）。どちらか一方だけを持つ欄の組（oneOf の「a があれば b は無い」。
// 昇給カーブと増減率・段の額と割合など）は、書く欄 → 一緒に消す欄（差分で片方を書くと、もう片方を消す。0036 の追記 2026-12-04）
type SchemaNode = { $ref?: string; properties?: Record<string, SchemaNode>; required?: string[]; not?: SchemaNode; items?: SchemaNode; oneOf?: SchemaNode[]; anyOf?: SchemaNode[]; allOf?: SchemaNode[]; then?: SchemaNode; "x-item"?: string };
const schemaDefs = (engineInput as unknown as { $defs: Record<string, SchemaNode> }).$defs;
const boxed: Record<string, Set<string>> = {};
const required: Record<string, Set<string>> = {};
const exclusive: Record<string, Record<string, Set<string>>> = {};
function walkPlaces(node: SchemaNode | undefined, item: string, path: string[], depth: number): void {
  if (node === undefined || depth > 12) return;
  for (const b of node.oneOf ?? []) for (const k of b.required ?? []) for (const x of b.not?.required ?? []) ((exclusive[item] ??= {})[[...path, k].join("/")] ??= new Set()).add(x);
  if (node.$ref !== undefined) {
    if (/common#\/\$defs\/box[A-Z]/.test(node.$ref)) (boxed[item] ??= new Set()).add(path.join("/"));
    else if (node.$ref.startsWith("#/$defs/")) walkPlaces(schemaDefs[node.$ref.slice("#/$defs/".length)], item, path, depth + 1);
  }
  for (const [k, v] of Object.entries(node.properties ?? {})) {
    if ((node.required ?? []).includes(k)) (required[item] ??= new Set()).add([...path, k].join("/"));
    walkPlaces(v, item, [...path, k], depth + 1);
  }
  if (node.items !== undefined) walkPlaces(node.items, item, [...path, "*"], depth + 1);
  for (const v of [...(node.oneOf ?? []), ...(node.anyOf ?? []), ...(node.allOf ?? []), ...(node.then !== undefined ? [node.then] : [])]) walkPlaces(v, item, path, depth + 1);
}
function findItems(node: SchemaNode | undefined, depth: number, seen: Set<SchemaNode>): void {
  if (node === undefined || depth > 30 || seen.has(node)) return;
  seen.add(node);
  for (const [k, v] of Object.entries(node.properties ?? {})) {
    if (v["x-item"] !== undefined) {
      if ((node.required ?? []).includes(k)) (required[v["x-item"]] ??= new Set()).add("");
      walkPlaces(v, v["x-item"], [], 0);
    }
    findItems(v, depth + 1, seen);
  }
  if (node.items !== undefined) findItems(node.items, depth + 1, seen);
  for (const v of [...(node.oneOf ?? []), ...(node.anyOf ?? []), ...(node.allOf ?? []), ...(node.then !== undefined ? [node.then] : [])]) findItems(v, depth + 1, seen);
}
const seenNodes = new Set<SchemaNode>();
// 要求の入力のいちばん上の項目（前提条件・遺したい額・相続税の設定など）も歩く
findItems(engineInput as unknown as SchemaNode, 0, seenNodes);
for (const d of Object.values(schemaDefs)) findItems(d, 0, seenNodes);
const sortedPlaces = (m: Record<string, Set<string>>) => Object.fromEntries(Object.entries(m).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, [...v].sort()]));
const boxedOut = sortedPlaces(boxed);
const requiredOut = sortedPlaces(required);
const exclusiveOut = Object.fromEntries(Object.entries(exclusive).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, sortedPlaces(v)]));
const readingsText = [
  "// 自動生成（scripts/prepare-assets.ts）。手で書き換えない。登録簿（registry/items.yaml・readings.yaml。0035 の6・9）",
  'import type { ReadingEntry } from "../workspace/store/readings.ts";',
  `export const BOXED_PLACES: Readonly<Record<string, readonly string[]>> = ${JSON.stringify(boxedOut, null, 1)};`,
  `export const REQUIRED_PLACES: Readonly<Record<string, readonly string[]>> = ${JSON.stringify(requiredOut, null, 1)};`,
  `export const EXCLUSIVE_PLACES: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = ${JSON.stringify(exclusiveOut, null, 1)};`,
  `export const COLLECTIONS: Readonly<Record<string, { field: string; owners: readonly string[] }>> = ${JSON.stringify(collections, null, 1)};`,
  `export const ITEM_PLACES: Readonly<Record<string, { collection: string | null; path: readonly string[]; status: string; replacedBy: string | null }>> = ${JSON.stringify(places, null, 1)};`,
  `export const READING_ENTRIES: readonly ReadingEntry[] = ${JSON.stringify(readingDoc.entries, null, 1)} as unknown as readonly ReadingEntry[];`,
  "",
].join("\n");
const readingsTarget = join(APP_DIR, "src", "generated", "readings.ts");
if (!existsSync(readingsTarget) || readFileSync(readingsTarget, "utf8") !== readingsText) writeFileSync(readingsTarget, readingsText);

// 4. 配布元の設定から画面が使う値（0017 の2: フォームのひな形は config/distribution.toml の1か所だけに書き、ここで写す。本体は build.rs が写す）
const dist = parseToml(readFileSync(join(REPO_DIR, "config", "distribution.toml"), "utf8")) as { feedback?: { form?: unknown }; release?: { stage?: unknown } };
const feedbackForm = dist.feedback?.form;
if (typeof feedbackForm !== "string" || !feedbackForm.startsWith("https://")) throw new Error("config/distribution.toml: [feedback] の form は https:// で始まる URL のひな形にしてください");
const marks: string[] = feedbackForm.match(/\{[^}]*\}/g) ?? [];
if (marks.some((m) => !["{受付番号}", "{版}", "{OS}"].includes(m)) || !marks.includes("{受付番号}")) throw new Error("config/distribution.toml: [feedback] の form に差し込めるのは {受付番号}・{版}・{OS} だけです（{受付番号} は必ず入れる）");
// 版の段階（0009 の5 の追記 2026-12-01）: FP だけが見る所に出す。お客さまに見せる所（PDF・ヒアリングのお客さまのページ）には出さない
const releaseStage = dist.release?.stage;
if (releaseStage !== "alpha" && releaseStage !== "beta" && releaseStage !== "release") throw new Error('config/distribution.toml: [release] の stage は "alpha"・"beta"・"release" のどれかにしてください');
const distText = [
  "// 自動生成（scripts/prepare-assets.ts）。手で書き換えない。配布元の設定（config/distribution.toml。0017 の2・0087）",
  "/** 「要望・不具合を送る」のフォームの URL のひな形（差し込む印は {受付番号}・{版}・{OS} だけ） */",
  `export const FEEDBACK_FORM = ${JSON.stringify(feedbackForm)};`,
  "/** 版の段階（[release] の stage。FP だけが見る所に出す。0009 の5 の追記 2026-12-01） */",
  `export const RELEASE_STAGE: "alpha" | "beta" | "release" = ${JSON.stringify(releaseStage)};`,
  "",
].join("\n");
const distTarget = join(APP_DIR, "src", "generated", "distribution.ts");
if (!existsSync(distTarget) || readFileSync(distTarget, "utf8") !== distText) writeFileSync(distTarget, distText);

// 8. 学校の一覧（検査の誤りがあれば止める。中身が変わっていなければ書かない）
{
  const sl = await import("./schoolList.ts");
  const { rows, aliases, pack } = sl.readSchoolPack(join(REPO_DIR, "data", "schools"));
  const { errors } = sl.checkSchoolRows(rows, aliases);
  // 学部・学科の一覧と学校別の学費（0219）。省令の上限の外の額などは読み違いとして止める
  const td = await import("./tuitionData.ts");
  const tuition = td.readTuitionPack(join(REPO_DIR, "data", "tuition"));
  const departments = td.readDepartments(join(REPO_DIR, "data", "schools"));
  errors.push(...td.checkTuition(tuition.schools, departments, rows, tuition.pack).errors);
  if (errors.length > 0) {
    console.error(`data/schools・data/tuition の誤り:\n${errors.slice(0, 20).join("\n")}`);
    process.exit(1);
  }
  const mod = sl.schoolBundleModule(sl.buildSchoolBundle(rows, aliases, { version: pack.version, edition: pack.edition }, td.tuitionBundle(tuition.schools, departments, tuition.pack)));
  const schoolsTarget = join(APP_DIR, "src", "generated", "schools.data.js");
  if (!existsSync(schoolsTarget) || readFileSync(schoolsTarget, "utf8") !== mod) writeFileSync(schoolsTarget, mod);
  const dts = "// 自動生成（scripts/prepare-assets.ts）。学校の一覧の型（src/workspace/input/schools.ts の SchoolBundle）\nimport type { SchoolBundle } from \"../workspace/input/schools.ts\";\ndeclare const bundle: SchoolBundle;\nexport default bundle;\n";
  const dtsTarget = join(APP_DIR, "src", "generated", "schools.data.d.ts");
  if (!existsSync(dtsTarget) || readFileSync(dtsTarget, "utf8") !== dts) writeFileSync(dtsTarget, dts);
}

// 3. 持ち帰り用のレポート（0030）の画面の部品（public/takeaway/viewer.js・viewer.css）。中身が変わっていなければ作り直さない
await (await import("./build-takeaway.ts")).buildTakeaway();

// 7. AI接続口の「数字の根拠」の読み方（生成した名前の表を使うので、書いた後に作る）。中身が変わっていなければ作り直さない
await (await import("./build-explain.ts")).buildExplain();

// 5. 説明の一覧（画面の定義を読むので、生成した名前の表を書いた後に読み込む）
(await import("./textsCatalog.ts")).writeTextsCatalog();
