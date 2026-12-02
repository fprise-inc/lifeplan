# フォルダとライセンスの対応

0021 の決定に従い、フォルダごとのライセンスをここにまとめる。新しいデータのフォルダを作るときは、そのフォルダに `LICENSE` を置き、この表に足す。

| フォルダ | 中身 | ライセンス |
|---|---|---|
| （下に無いもの） | 提供元（FPRISE, INC.）が書いたコード | MIT（[LICENSE](LICENSE)） |
| `data/regulation/tax/`・`data/regulation/socialInsurance/` | 制度データ（提供元が整理した部分）。出典は値ごとの `sources`（国・地方公共団体・保険者の公表資料。各提供元の利用条件に従う） | CC0 1.0（[tax](data/regulation/tax/LICENSE)・[socialInsurance](data/regulation/socialInsurance/LICENSE)） |
| `data/schools/` | 学校の一覧（学校コード・学校名・市区町村・移行先。文部科学省「学校コード一覧」を加工して作成）と、別名・読みの辞書・学部・学科の一覧（提供元が整理した部分） | 学校の一覧は文部科学省ウェブサイト利用規約（CC BY 4.0 と互換）、辞書は CC0 1.0（[LICENSE](data/schools/LICENSE)） |
| `data/tuition/` | 学校別の学費（国立大学の入学料・授業料。各大学の公式の案内から取り出した数値。提供元が整理した部分）。出典は学校ごとの `sources` | CC0 1.0（[LICENSE](data/tuition/LICENSE)） |
| `data/modelHouseholds/` | 架空のモデル世帯 | CC0 1.0（[LICENSE](data/modelHouseholds/LICENSE)） |
| `engine/test/fixtures/regulation/` | 【架空の見本】テスト用の制度データ。実在の制度の値ではない | CC0 1.0（各フォルダの LICENSE） |
| `app/src-tauri/icons/` | アプリのアイコン（提供元が作ったもの） | MIT（[LICENSE](LICENSE)） |
| `app/src/assets/illustrations/` | 入力のホームのカードのイラスト（ファイナンシアのために作成したイラスト。画像生成AIで作り、提供元が仕上げたもの） | CC0 1.0（[LICENSE](app/src/assets/illustrations/LICENSE)） |
| `report/fonts/` | 提案書の PDF と、AI接続口のグラフの PNG（`crates/lifeplan`。0203）に同梱するフォント（BIZ UDゴシック。googlefonts/morisawa-biz-ud-gothic のコミット 18934af のもの） | SIL OFL 1.1（[OFL.txt](report/fonts/OFL.txt)。0021 の表の「同梱フォント」） |
| `crates/household-store/tests/fixtures/household-format/` | 【架空の見本】過去の全形式の世帯ファイルの見本（架空のモデル世帯の写しと、秘密ではない試験用の鍵の作り方。0011 の5） | CC0 1.0（[LICENSE](crates/household-store/tests/fixtures/household-format/LICENSE)） |
| `app/src-tauri/windows/` | Windows のインストーラー（NSIS）のひな形。Tauri（tauri-cli v2.12.1）の既定のひな形の写しから、削除の手順の「アプリのデータを削除する」の印と消す所を除いたもの（0267） | MIT（Tauri Apps Contributors。[LICENSE](app/src-tauri/windows/LICENSE)） |
| `registry/` | ID の登録簿（科目の木・入力項目・計算部品・制度の値） | CC0 1.0（[LICENSE](registry/LICENSE)） |

第三者の依存のライセンスは、CI で検査する（npm は `engine/scripts/check-licenses.ts`・`app/scripts/check-licenses.ts`、Rust は `deny.toml`・`app/src-tauri/deny.toml` と cargo-deny）。
アプリの画面に同梱するフォント（BIZ UDPGothic）は SIL OFL 1.1（npm の `@fontsource/biz-udpgothic` から。0021 の表の「同梱フォント」）。
受け取った書類の PDF を描く pdf.js（npm の `pdfjs-dist`）は Apache-2.0。画面に同梱する文字の形は CMap（Adobe の BSD-3-Clause）と標準のフォントのうち Foxit の物（BSD-3-Clause）だけで、Liberation のフォント（GPL-2.0 と例外）は同梱しない（0021 の追記・0191）。
