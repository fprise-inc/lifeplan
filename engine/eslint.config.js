// lint の設定。計算エンジン（src/）には 0002・0005・0006 の禁止を掛ける
import { join } from "node:path";
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import financia, { componentRules, engineRules } from "./eslint-plugin/index.js";

const root = import.meta.dirname;

export default tseslint.config(
  { ignores: ["dist/**", "src/generated/**", "test/lint-fixtures/**", "node_modules/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["src/**/*.ts"],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: root } },
    plugins: { financia },
    rules: engineRules,
  },
  {
    files: ["src/components/**/*.ts"],
    rules: componentRules(join(root, "src", "components"), join(root, "src", "sdk")),
  },
  // 0113 の8: 部品が使う SDK も互換モードを読まない（互換モードは src/engine/compatibility.ts の1か所でだけ読む）
  {
    files: ["src/sdk/**/*.ts"],
    rules: { "financia/no-compatibility": "error" },
  },
  // 0287: 運用のばらつき（モンテカルロ）の乱数と対数正規の分布は、お金の計算ではない（年の利回りの率を作るだけ。お金は今までどおり規則IDつきの計算）。
  // 乱数・指数・対数に小数と Math の関数を使うので、この1つのファイルだけ 0002・0005 の数の禁止を外す
  {
    files: ["src/engine/montecarlo.ts"],
    rules: { "no-restricted-properties": "off", "no-restricted-syntax": "off" },
  },
  {
    files: ["scripts/**/*.ts", "scripts/**/*.js", "test/**/*.ts", "eslint-plugin/**/*.js", "*.js", "*.ts"],
    languageOptions: { globals: { process: "readonly", console: "readonly", URL: "readonly" } },
  },
);
