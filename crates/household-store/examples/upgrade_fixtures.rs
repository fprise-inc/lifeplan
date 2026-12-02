//! 世帯ファイルの過去のすべての形式の版の見本（`tests/fixtures/household-format/<版>/`）を、試験用の鍵で開き、今の本体の変換の段で
//! 今の版へ変換した本文を `<出力先>/<版>.json` に書く（版の更新の互換の確かめ。docs/decisions/0266）。
//!
//! 書いた本文は、画面のテスト（app/test/upgrade-compat.test.ts）が今の画面と計算エンジンで開く:
//! `cargo run -p household-store --example upgrade_fixtures -- <出力先>` のあと
//! `UPGRADED_FIXTURES_DIR=<出力先> npx vitest run test/upgrade-compat.test.ts`（app/ で。CI の app のジョブが流す）。
//! 見本の世帯は架空（モデル世帯の写し）。鍵は秘密ではない（key.txt の1行目の SHA-256）。
use std::path::PathBuf;

use household_store::{container, crypto, migrate};

fn main() {
    let out = PathBuf::from(
        std::env::args()
            .nth(1)
            .expect("出力先のフォルダを1つ渡す（例: cargo run -p household-store --example upgrade_fixtures -- /tmp/upgraded）"),
    );
    std::fs::create_dir_all(&out).expect("出力先のフォルダを作れない");
    let base = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join("household-format");
    let mut n = 0;
    for v in migrate::KNOWN {
        let dir = base.join(v);
        let seed = std::fs::read_to_string(dir.join("key.txt")).expect("key.txt");
        let key = crypto::sha256(seed.lines().next().unwrap_or_default().trim().as_bytes());
        let bytes = std::fs::read(dir.join("household.lphf")).expect("household.lphf");
        let (h, plain) = container::open_household(&bytes, &key)
            .unwrap_or_else(|e| panic!("{v}: 開けない（{e}）"));
        assert_eq!(h.format_version, *v, "{v}: 見出しの形式の版");
        let body: serde_json::Value = serde_json::from_slice(&plain).expect("本文の JSON");
        let mut now =
            migrate::upgrade(v, body).unwrap_or_else(|e| panic!("{v}: 変換できない（{e}）"));
        // 本体だけが持つ区画は、開くときに画面へ渡さない（見本の最初の状態は Store、同意と AI の記録は app の ai.rs が外す）
        if let Some(o) = now.as_object_mut() {
            for k in [
                "sampleInitial",
                "consents",
                "consentExplanations",
                "aiShares",
                "candidates",
            ] {
                o.remove(k);
            }
        }
        std::fs::write(
            out.join(format!("{v}.json")),
            serde_json::to_vec(&now).expect("JSON"),
        )
        .expect("書けない");
        n += 1;
    }
    println!(
        "{n} 個の見本を今の版（{}）へ変換して {} に書いた",
        migrate::CURRENT,
        out.display()
    );
}
