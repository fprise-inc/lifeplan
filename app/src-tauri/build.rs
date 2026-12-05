// ビルドの時に、計算エンジンのまとめた JS・制度データのパック・架空のモデル世帯を埋め込む一覧を作り、
// Tauri の命令の許可（capabilities で使う allow-<命令>）を作る。
use std::fmt::Write as _;
use std::path::{Path, PathBuf};

/// 画面から呼べる命令（0016 の1: アプリが自分で定義した命令だけ。capabilities/main.json に載せたものだけが呼べる）
const COMMANDS: &[&str] = &[
    "engine_packs",
    "list_households",
    "open_household",
    "compute",
    "evidence",
    "proposal_render",
    "proposal_page",
    "proposal_save",
    "proposal_discard",
    "hearing_save",
    "hearing_open",
    // 0030: 持ち帰り用のレポートの保存（画面が作った HTML を受け取る。パスは受け取らない・返さない）
    "takeaway_save",
    // 0011・0013: 世帯ファイルの保存と暗号化（パスは受け取らない。世帯は内部IDだけで指す）
    "store_status",
    "store_list",
    "store_create",
    "store_open",
    // 0192 の追記: 開いていない世帯の Web のヒアリングの依頼を、開かずに確かめる（届いたかの確かめに要る欄だけ）
    "store_peek_hearing",
    // 0011 の7: 開けない世帯ファイルを直前の世代で開き直す
    "store_previous_generation",
    "store_open_previous",
    // 0279 の2: 事務所データを毎日のバックアップから戻す（写しは日付などの名前だけで指す。パスは受け取らない・返さない）
    "store_office_backups",
    "store_office_backup_preview",
    "store_office_backup_restore",
    "store_save",
    "store_rename",
    "store_delete",
    "recovery_key_show",
    "recovery_key_acknowledge",
    "recovery_key_test",
    "recovery_key_restore",
    "store_keystore",
    // 0033: 顧客番号の区分と通し番号・見本の棚（世帯は内部IDだけで指す）
    "store_list_samples",
    "store_set_category",
    "store_assign_serial",
    "store_make_sample",
    "store_update_sample",
    // 0247 の6: セットの見本を直した版を最初の状態に戻す（直した版を消す。出どころのある見本だけ）
    "store_sample_reset",
    // 0247 の6: 自分で作った見本の「今の状態を最初の状態にする」（中身は変えない）
    "store_sample_set_initial",
    "store_categories",
    "store_set_categories",
    // 架空の世帯をお客さまの世帯にする（一方向。お客さまの世帯を架空にする命令は無い）
    "store_make_client",
    // 0034: 明細の取り込み（明細のファイルを開く・覚えた辞書と形・確認シートの保存と読み込み。パスもファイル名も受け取らない・返さない）
    "statement_office",
    "statement_learn",
    "statement_open",
    "statement_sheet_save",
    "statement_sheet_open",
    // 0034 の段階3（試し）: 明細の写真・スクショの文字を OS の文字認識で読む（画像のバイト列を受け、文字の塊だけを返す。ファイルを書かない・ネットにつながない）
    "statement_ocr",
    // 0014・0015: AI接続口（事務所の設定・世帯ごとの同意・共有・記録・候補の判断。パスも鍵も受け取らない・返さない）
    "ai_status",
    "ai_set_enabled",
    // 0226: 事務所のプライバシーポリシーに AI の利用を書いていることを確かめた・外した（事務所データに日時だけを持つ）
    "ai_set_privacy_policy",
    "ai_setup_copy",
    // 0228: AI のアプリへの登録（状態・登録する〔場所を直す〕・外す。FP が押したときだけ本体が書く。パスは受け取らない・返さない）
    "ai_apps_status",
    "ai_app_register",
    "ai_app_unregister",
    "ai_household",
    "ai_consent_record",
    "ai_share_start",
    "ai_share_stop",
    // 0248: 世帯の一覧で選んだ世帯をまとめて渡す前の確認・まとめて渡す・まとめて取り消す（世帯は内部IDだけで指す）
    "ai_share_bulk_check",
    "ai_share_bulk_start",
    "ai_share_bulk_stop",
    // 0249: AI に渡るメモと面談の履歴を名前を伏せた形で見る・事務所の設定の確認・最初から印を付けておくか
    "ai_notes_preview",
    "ai_set_notes_policy",
    "ai_set_notes_default",
    "ai_candidate_decide",
    // 0151: 画面が読み取りの記録にした書類の候補を、承認待ちから外す
    "ai_documents_taken",
    // AIが組み立てた新しい世帯の候補（承認待ち）を見る・捨てる・FPが確かめて世帯として作る
    "ai_household_candidates",
    "ai_household_candidate_discard",
    "ai_household_candidate_create",
    // 0215: AIからの表示の設定の案（承認待ち）を見る・設定ごとに外す（反映は画面が事務所の既定値に書く）
    "ai_display_candidates",
    "ai_display_change_take",
    // 0222: AI 接続口から頼まれた Web のヒアリングの発行（画面が発行して答える）と、事務所のひな形の案（承認待ち）
    "ai_hearing_jobs",
    "ai_hearing_job_claim",
    "ai_hearing_job_done",
    "ai_hearing_template_candidates",
    "ai_hearing_template_take",
    // 0259: AIがまとめた不具合の報告（承認待ち）を見る・外す（送るのは画面の送る報告の確認画面で FP が押したとき）
    "ai_issue_report_candidates",
    "ai_issue_report_take",
    // 0285: AIが出した入力項目の挿絵の差し替えの案（承認待ち）を見る・反映する・捨てる（反映は FP が挿絵の差し替えの確認画面で押したときだけ）
    "ai_illustration_candidates",
    "ai_illustration_apply",
    "ai_illustration_take",
    // 渡された世帯ごとの表示の設定の案（承認待ち）を設定ごとに外す（反映は画面がその世帯に書く。0213 の段B の後半）
    "ai_household_display_take",
    // 0023: 事務所での共有（共有フォルダは本体のダイアログで選ばせる。パスも鍵も受け取らない・返さない）
    "office_status",
    "office_start",
    "office_join",
    "office_cancel",
    "office_approve",
    "office_reject",
    "office_remove",
    "office_move_local",
    "office_recover",
    "office_end",
    "office_dismiss_notices",
    "office_accept_roster",
    // 0073: 事務所の既定値（事務所データに暗号化して持つ。JSON のオブジェクトだけ）
    "office_defaults_get",
    "office_defaults_put",
    // 0222: 世帯ファイルにまだ入っていない Web のヒアリングの依頼（鍵を含む。事務所データに暗号化して持つ）
    "office_hearing_get",
    "office_hearing_put",
    // 0121: 事務所の見た目（名前・ロゴの画像・基調の色・この PC の画面の明るさ）。ロゴは本体のダイアログで選ばせる（パスは受け取らない・返さない）
    "office_branding_get",
    "office_branding_put",
    "office_logo_pick",
    // 0285: 差し替えた入力項目の挿絵（読むだけ。画像は base64 の文字。パスは受け取らない・返さない）
    "office_illustrations_get",
    // 0110: 機能を有効にするコード（入れる・外す・今の状態。確かめるのは本体。コードの文字列は画面に返さない）
    "feature_codes_status",
    "feature_code_add",
    "feature_code_remove",
    // 0110 の追記: 止めた一覧を今すぐ確かめる・AIからのコードの候補を入れるか捨てる（0015 の追記の2段目）
    "feature_codes_check",
    "feature_code_candidate_decide",
    // 0110 の追記（2026-11-02）: 期限の切れた・止めたコードの知らせを閉じる（コードは外さない）
    "feature_code_notice_dismiss",
    // 0016 の追記（2026-11-02）: カスタム層の説明の文の差し替え（状態・当てる文・承認する・しない・公式の文に戻す・更新で変わった行の確かめ・
    // 台帳の作り直し）と、カスタム層の場所（本体のダイアログで選ぶ・既定に戻す・フォルダを作る）。パスは受け取らない
    "custom_texts_status",
    "custom_texts_approve",
    "custom_texts_decline",
    "custom_texts_revert",
    "custom_texts_rows",
    "custom_ledger_reset",
    "custom_dir_choose",
    "custom_dir_reset",
    "custom_dir_create",
    "store_fork_info",
    "store_fork_resolve",
    "store_sync_copies_resolve",
    "store_leave",
    // 0270: 開いている世帯を閉じる（開いている印・最後に開いた世帯・AI に渡している共有を残さない）
    "store_close",
    // 0024: 1人の FP が複数の PC で使う同期フォルダ（同期フォルダは本体のダイアログで選ばせる。パスも鍵も受け取らない・返さない）
    "storage_sync_start",
    "storage_sync_open",
    "storage_sync_end",
    "storage_notices",
    // 0087: お知らせの一覧（配信元のお知らせを読む口・手元の既読の印と受付番号）と、要望・不具合のフォームを開く（受付番号だけを受け取る）
    "notices_feed",
    "notice_local_get",
    "notice_local_put",
    "feedback_form_open",
    "feedback_copy",
    // 0259: 送る報告の確認画面で FP が「送る」を押したとき、報告の文をクリップボードに写す（文はフォームの URL に入れない）
    "feedback_report_copy",
    // 0234: エラーの記録（この PC の中だけ。画面からは種類・画面・操作・文だけを受け取り、本体が削ってから残す。写す文は本体が記録から作る）
    "error_log_add",
    "error_log_get",
    "error_log_clear",
    "error_log_copy",
    "app_close_ready",
    "app_close_cancel",
    // 0125: Web のヒアリング（受け付けのサーバーとのやりとり〔決まった道だけ・配布元の設定のホストだけ〕・お客さまのページの URL・
    // 受け取った書類の保存〔平文の書き出しの出口〕。パスは受け取らない・返さない）
    "hearing_web_config",
    "hearing_web_call",
    "hearing_document_save",
    // 0191: 受け取った書類をまとめて保存する（フォルダは本体の OS のダイアログで選ぶ。パスは受け取らない・返さない）
    "hearing_documents_folder",
    "hearing_document_save_into",
];

fn list_json(dir: &Path) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = std::fs::read_dir(dir)
        .unwrap_or_else(|e| panic!("{} を読めません: {e}", dir.display()))
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .collect();
    v.sort();
    v
}

/// 配布元の設定（config/distribution.toml）の `[feedback]` の `form`（要望・不具合のフォームの URL のひな形。0087）。
/// TOML の部品は入れず、この1行の形（`form = "…"`）だけを読む
fn feedback_form(toml: &str) -> String {
    let mut in_section = false;
    for line in toml.lines() {
        let t = line.trim();
        if t.starts_with('[') {
            in_section = t == "[feedback]";
            continue;
        }
        if !in_section {
            continue;
        }
        if let Some(rest) = t.strip_prefix("form") {
            let v = rest
                .trim_start()
                .strip_prefix('=')
                .map(str::trim)
                .unwrap_or("");
            let v = v
                .strip_prefix('"')
                .and_then(|x| x.strip_suffix('"'))
                .unwrap_or_else(|| {
                    panic!("config/distribution.toml: [feedback] の form は \"…\" で書く")
                });
            if !v.starts_with("https://") || !v.contains("{受付番号}") || v.contains('\\') {
                panic!("config/distribution.toml: [feedback] の form は https:// で始め、{{受付番号}} を入れる");
            }
            let mut rest = v;
            while let Some(i) = rest.find('{') {
                let end = rest[i..].find('}').map(|j| i + j + 1).unwrap_or(rest.len());
                if !["{受付番号}", "{版}", "{OS}"].contains(&&rest[i..end]) {
                    panic!("config/distribution.toml: [feedback] の form に差し込めるのは {{受付番号}}・{{版}}・{{OS}} だけ");
                }
                rest = &rest[end..];
            }
            return v.to_owned();
        }
    }
    panic!("config/distribution.toml に [feedback] の form がありません");
}

/// 配布元の設定（config/distribution.toml）の `[release]` の `stage`（版の段階。0009 の5 の追記 2026-12-01）。
/// TOML の部品は入れず、この1行の形（`stage = "alpha"`）だけを読む。`alpha`・`beta`・`release` のどれか
fn release_stage(toml: &str) -> String {
    let mut in_section = false;
    for line in toml.lines() {
        let t = line.trim();
        if t.starts_with('[') {
            in_section = t == "[release]";
            continue;
        }
        if !in_section {
            continue;
        }
        let Some(v) = t
            .strip_prefix("stage")
            .and_then(|r| r.trim_start().strip_prefix('='))
        else {
            continue;
        };
        let v = v.split('#').next().unwrap_or("").trim();
        let v = v
            .strip_prefix('"')
            .and_then(|x| x.strip_suffix('"'))
            .unwrap_or_else(|| {
                panic!("config/distribution.toml: [release] の stage は \"…\" で書く")
            });
        if !["alpha", "beta", "release"].contains(&v) {
            panic!("config/distribution.toml: [release] の stage は alpha・beta・release のどれか");
        }
        return v.to_owned();
    }
    panic!("config/distribution.toml に [release] の stage がありません");
}

/// 配布元の設定（config/distribution.toml）の `[hearing_web]` の1行の値（`name = "https://…"`。0125）。
/// TOML の部品は入れず、この形だけを読む。https で、クエリ・転送の印は付けない
fn hearing_web_value(toml: &str, name: &str) -> String {
    let mut in_section = false;
    for line in toml.lines() {
        let t = line.trim();
        if t.starts_with('[') {
            in_section = t == "[hearing_web]";
            continue;
        }
        if !in_section {
            continue;
        }
        let Some(rest) = t.strip_prefix(name) else {
            continue;
        };
        let Some(v) = rest.trim_start().strip_prefix('=') else {
            continue;
        };
        let v = v
            .trim()
            .strip_prefix('"')
            .and_then(|x| x.strip_suffix('"'))
            .unwrap_or_else(|| {
                panic!("config/distribution.toml: [hearing_web] の {name} は \"…\" で書く")
            });
        if !v.starts_with("https://") || v.contains(['?', '#', '@', '\\', ' ']) {
            panic!("config/distribution.toml: [hearing_web] の {name} は https:// で始め、クエリ・# を付けない");
        }
        return v.to_owned();
    }
    panic!("config/distribution.toml に [hearing_web] の {name} がありません");
}

/// 配布元の設定の `[section]` の公開鍵の並び（読み方は配布の部品の `distribution::config`。提供元の道具と同じ）。
/// 中身の形（鍵の名前・公開鍵・本番と開発用の名前の決まり・役割をまたいだ重なり）は、配布の部品の鍵の束（`distribution::keys`）で確かめる
fn key_list(toml: &str, section: &str, name: &str) -> Vec<String> {
    distribution::config::key_list(toml, section, name).unwrap_or_else(|e| panic!("{e}"))
}

/// 本体が自動で取りに行く一覧の URL（`[endpoints]` の `name`）と `host`。https で、host のものだけ。クエリ・転送の印は付けない
fn endpoint(toml: &str, name: &str) -> (String, String) {
    distribution::config::endpoint_url(toml, name).unwrap_or_else(|e| panic!("{e}"))
}

fn str_lists(v: &[Vec<String>]) -> Vec<Vec<&str>> {
    v.iter()
        .map(|l| l.iter().map(String::as_str).collect())
        .collect()
}

/// 役割の順（app_update・data・auto_delivery・revocation・feature_code・feature_code_revocation）に並べた鍵の並びを、配布の部品の書き方にする
fn key_config<'a>(v: &'a [Vec<&'a str>]) -> distribution::keys::KeyConfig<'a> {
    distribution::keys::KeyConfig {
        app_update: &v[0],
        data: &v[1],
        auto_delivery: &v[2],
        revocation: &v[3],
        feature_code: &v[4],
        feature_code_revocation: &v[5],
    }
}

fn main() {
    let manifest_dir = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
    let repo = manifest_dir.join("../..").canonicalize().unwrap();
    let engine_js = repo.join("engine/dist/engine.js");
    let regulation = repo.join("engine/dist/regulation");
    let households = repo.join("data/modelHouseholds");
    if !engine_js.exists() || !regulation.exists() {
        panic!(
            "計算エンジンのまとめた JS（engine/dist/engine.js）と制度データ（engine/dist/regulation/）がありません。先に engine/ で `npm ci && npm run build` を流してください"
        );
    }
    println!("cargo:rerun-if-changed={}", engine_js.display());
    println!("cargo:rerun-if-changed={}", regulation.display());
    println!("cargo:rerun-if-changed={}", households.display());

    let mut out = String::new();
    writeln!(
        out,
        "/// 計算エンジンのまとめた JS（engine/dist/engine.js）\npub const ENGINE_JS: &str = include_str!({:?});",
        engine_js.display().to_string()
    )
    .unwrap();
    out.push_str("/// 制度データ・マスタのパック（engine/dist/regulation/*.json。名前の順）\npub const PACKS: &[&str] = &[\n");
    for p in list_json(&regulation) {
        println!("cargo:rerun-if-changed={}", p.display());
        writeln!(out, "    include_str!({:?}),", p.display().to_string()).unwrap();
    }
    out.push_str("];\n");
    out.push_str("/// 架空のモデル世帯（data/modelHouseholds/*.json。CC0）: (ID, 要求の JSON)\npub const HOUSEHOLDS: &[(&str, &str)] = &[\n");
    for p in list_json(&households) {
        println!("cargo:rerun-if-changed={}", p.display());
        let id = p.file_stem().unwrap().to_string_lossy().to_string();
        writeln!(
            out,
            "    ({id:?}, include_str!({:?})),",
            p.display().to_string()
        )
        .unwrap();
    }
    out.push_str("];\n");
    let out_dir = PathBuf::from(std::env::var("OUT_DIR").unwrap());
    std::fs::write(out_dir.join("assets.rs"), out).unwrap();

    // 0087: 要望・不具合のフォームのひな形（config/distribution.toml の1か所から写す）
    let dist = repo.join("config/distribution.toml");
    println!("cargo:rerun-if-changed={}", dist.display());
    let form = feedback_form(&std::fs::read_to_string(&dist).unwrap());
    std::fs::write(
        out_dir.join("distribution.rs"),
        format!("/// 要望・不具合のフォームの URL のひな形（config/distribution.toml の [feedback] の form）\npub const FEEDBACK_FORM: &str = {form:?};\n"),
    )
    .unwrap();

    // 0009 の5 の追記（2026-12-01）: 版の段階（[release] の stage）。PDF の内部情報（XMP）にだけ入れる
    {
        let stage = release_stage(&std::fs::read_to_string(&dist).unwrap());
        std::fs::write(
            out_dir.join("release_stage.rs"),
            format!("/// 版の段階（config/distribution.toml の [release] の stage）\npub const RELEASE_STAGE: &str = {stage:?};\n"),
        )
        .unwrap();
    }

    // 0125: Web のヒアリングの受け付けの API の頭とお客さまのページ（[hearing_web]）
    {
        let toml = std::fs::read_to_string(&dist).unwrap();
        let relay = hearing_web_value(&toml, "relay");
        let page = hearing_web_value(&toml, "page");
        if !page.ends_with('/') {
            panic!("config/distribution.toml: [hearing_web] の page は / で終える");
        }
        std::fs::write(
            out_dir.join("hearing_web.rs"),
            format!("/// 受け付けの API の頭（config/distribution.toml の [hearing_web] の relay）\npub const HEARING_RELAY: &str = {relay:?};\n/// お客さまのページ（[hearing_web] の page。# の前まで）\npub const HEARING_PAGE: &str = {page:?};\n"),
        )
        .unwrap();
    }

    // 0117・0110 の追記（2026-11-04）: 鍵の束（[keys] の本番の鍵と、開発用のビルドだけ [dev_keys] の開発用の鍵）と、
    // 取り下げの一覧の場所（[endpoints] の revocations）・コードを止めるだけの一覧の場所（feature_code_revocations。0117 の追記の2）・
    // 自動通信の相手のホスト（host）。鍵の形は配布の部品の鍵の束で確かめる（本体の起動のときと同じ決まり）。
    // 製品のビルド（release）には開発用の鍵を入れない（試しの鍵で発行したコードを製品で受け付けない）
    let toml = std::fs::read_to_string(&dist).unwrap();
    let (host, url) = endpoint(&toml, "revocations");
    let (_, code_url) = endpoint(&toml, "feature_code_revocations");
    const ROLES: [&str; 6] = [
        "app_update",
        "data",
        "auto_delivery",
        "revocation",
        "feature_code",
        "feature_code_revocation",
    ];
    let release = std::env::var("PROFILE").is_ok_and(|p| p == "release");
    let prod: Vec<Vec<String>> = ROLES.iter().map(|r| key_list(&toml, "keys", r)).collect();
    let dev: Vec<Vec<String>> = ROLES
        .iter()
        .map(|r| {
            if release {
                vec![]
            } else {
                key_list(&toml, "dev_keys", r)
            }
        })
        .collect();
    let (p, d) = (str_lists(&prod), str_lists(&dev));
    let ring = distribution::keys::KeyRing::from_config(&key_config(&p))
        .unwrap_or_else(|e| panic!("config/distribution.toml: {e}"));
    ring.with_dev(&key_config(&d))
        .unwrap_or_else(|e| panic!("config/distribution.toml: {e}"));
    let mut keys_rs = String::new();
    for (i, r) in ROLES.iter().enumerate() {
        let up = r.to_uppercase();
        writeln!(
            keys_rs,
            "/// 本番の公開鍵（config/distribution.toml の [keys] の {r}）\npub const KEYS_{up}: &[&str] = &{:?};",
            prod[i]
        )
        .unwrap();
        // アプリ更新用は開発用の鍵を持たない（with_dev が断る）
        if *r != "app_update" {
            writeln!(
                keys_rs,
                "/// 開発用の公開鍵（[dev_keys] の {r}。製品のビルドでは空）\npub const DEV_KEYS_{up}: &[&str] = &{:?};",
                dev[i]
            )
            .unwrap();
        }
    }
    writeln!(
        keys_rs,
        "/// 取り下げの一覧の場所（config/distribution.toml の [endpoints] の revocations）\npub const REVOCATIONS_URL: &str = {url:?};\n\
         /// 機能を有効にするコードを止めるだけの一覧の場所（[endpoints] の feature_code_revocations）\npub const FEATURE_CODE_REVOCATIONS_URL: &str = {code_url:?};\n\
         /// 自動通信の相手のホスト（config/distribution.toml の [endpoints] の host。0017 の4）\npub const DISTRIBUTION_HOST: &str = {host:?};"
    )
    .unwrap();
    std::fs::write(out_dir.join("dist_keys.rs"), keys_rs).unwrap();

    // 0016 の追記（2026-11-02）: 説明の一覧・名前の一覧・欄の一覧（画面のビルドの段 npm run prepare-assets が画面の定義から作る）
    for name in [
        "texts-catalog.json",
        "terms-catalog.json",
        "fields-catalog.json",
    ] {
        let catalog = manifest_dir.join("../src/generated").join(name);
        if !catalog.exists() {
            panic!("一覧（app/src/generated/{name}）がありません。先に app/ で `npm run prepare-assets` を流してください");
        }
        println!("cargo:rerun-if-changed={}", catalog.display());
        std::fs::copy(&catalog, out_dir.join(name)).unwrap();
    }

    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("tauri-build");
}
