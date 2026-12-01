// 持たない情報（0012 の2・テスト）: 世帯の入力・画面の区画・ヒアリングシート・提案書の入力・移行の形の JSON Schema に、
// 氏名・フリガナ・住所・電話・メール・個人番号・年金の番号・口座番号・生年月日（日付）の欄が無いことを確かめる（α の前に足した。0265）。
// 「name」の付く欄は、物の名前（不動産・夢の行・プラン・比較の列・事務所の言い方）だけを下の一覧で許す。人の名前の欄を足すと落ちる
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { REPO_DIR } from "../scripts/lib.ts";

const SCHEMA_DIRS = ["engine/schemas", "app/schemas", "hearing/schema", "report/schema", "migration/schema"];

/** 欄の名前に入っていてはいけない語（英字は大文字・小文字を問わない） */
const BANNED_KEY = /kana|furigana|address|phone|mail|mynumber|individualnumber|pensionnumber|accountnumber|bankaccount|birthdate|birthday|dateofbirth|postal|zipcode|^tel$|fullname|firstname|lastname|familyname|givenname|^name$|name$/i;
/** 欄の見出し（title）に入っていてはいけない語 */
const BANNED_TITLE = /氏名|フリガナ|ふりがな|住所|電話番号|口座番号|マイナンバー|個人番号|基礎年金番号|メールアドレス/;

/** 許す「name」の欄（どれも物の名前。人の名前ではない） */
const ALLOWED: Record<string, string> = {
  "engine/schemas/engine.input.json#/$defs/account/properties/property/properties/name": "不動産の物件の呼び名（表示用）",
  "app/schemas/settings.terms.json#/$defs/row/properties/name": "事務所の言い方（入力の欄・表の行の名前の差し替え）",
  "report/schema/proposal-input.schema.json#/properties/dreams/properties/rows/items/properties/name": "夢・目標の行の名前",
  "report/schema/proposal-input.schema.json#/properties/realEstate/properties/plans/items/properties/name": "不動産のプランの名前",
  "report/schema/proposal-input.schema.json#/properties/moneyThree/properties/boxes/items/properties/name": "お金の3つの分け方の箱の名前",
  "report/schema/proposal-input.schema.json#/properties/moneyThree/properties/place/properties/liquidName": "すぐ使えるお金の置き場所の呼び方",
  "report/schema/proposal-input.schema.json#/properties/comparison/properties/columns/items/properties/name": "比較の列（プラン）の名前",
  "report/schema/proposal-input.schema.json#/$defs/realEstateProperties/items/properties/name": "不動産の物件の呼び名（表示用）",
};

function schemaFiles(): string[] {
  const out: string[] = [];
  const walk = (rel: string) => {
    for (const f of readdirSync(join(REPO_DIR, rel))) {
      const r = `${rel}/${f}`;
      if (statSync(join(REPO_DIR, r)).isDirectory()) walk(r);
      else if (f.endsWith(".json")) out.push(r);
    }
  };
  for (const d of SCHEMA_DIRS) walk(d);
  return out.sort();
}

/** 欄の名前と見出しで当たった所（ファイル#JSON の場所） */
function hits(file: string): string[] {
  const out: string[] = [];
  const walk = (v: unknown, at: string) => {
    if (Array.isArray(v)) return v.forEach((x, i) => walk(x, `${at}/${i}`));
    if (v === null || typeof v !== "object") return;
    const o = v as Record<string, unknown>;
    const props = o.properties;
    if (props !== null && typeof props === "object" && !Array.isArray(props)) {
      for (const k of Object.keys(props)) if (BANNED_KEY.test(k)) out.push(`${file}#${at}/properties/${k}`);
    }
    if (typeof o.title === "string" && BANNED_TITLE.test(o.title)) out.push(`${file}#${at} title: ${o.title}`);
    for (const [k, x] of Object.entries(o)) walk(x, `${at}/${k}`);
  };
  walk(JSON.parse(readFileSync(join(REPO_DIR, file), "utf8")), "");
  return out;
}

describe("持たない情報の欄が無い（0012 の2）", () => {
  const files = schemaFiles();

  it("世帯の入力・画面の区画・ヒアリングシート・提案書の入力・移行の形のスキーマを調べている", () => {
    for (const f of ["engine/schemas/engine.input.json", "hearing/schema/filled-sheet.schema.json", "hearing/schema/sheet-definition.schema.json", "report/schema/proposal-input.schema.json"]) expect(files).toContain(f);
  });

  it("氏名・住所・電話・メール・番号類・生年月日の欄が無く、「name」の欄は物の名前だけ", () => {
    const found = files.flatMap(hits);
    const unexpected = found.filter((h) => ALLOWED[h] === undefined);
    expect(unexpected).toEqual([]);
  });

  it("許す一覧の欄は今もある（消えた欄を一覧に残さない）", () => {
    const found = new Set(files.flatMap(hits));
    for (const k of Object.keys(ALLOWED)) expect(found.has(k), k).toBe(true);
  });

  it("禁止の語の当たり方（人の名前・連絡先の欄は当たり、物の名前の欄の一覧に無いものも当たる）", () => {
    for (const k of ["name", "familyName", "nameKana", "homeAddress", "phone", "email", "myNumber", "pensionNumber", "accountNumber", "birthDate"]) expect(BANNED_KEY.test(k), k).toBe(true);
    for (const k of ["label", "title", "birthMonth", "kind", "customerNo", "nameless"]) expect(BANNED_KEY.test(k), k).toBe(false);
    expect(BANNED_TITLE.test("お客さまの氏名")).toBe(true);
    expect(BANNED_TITLE.test("名前（表示用。計算には使わない）")).toBe(false);
  });
});
