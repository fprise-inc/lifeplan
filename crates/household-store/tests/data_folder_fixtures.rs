// この PC のデータフォルダ（事務所データ・鍵置き場・世帯ファイル・office.json・device.json）を、版ごとに固定した見本（0266）。
// 版を入れ替える（新しい版を入れ直す）と、データフォルダと OS の資格情報の保管庫（キーチェーン・資格情報マネージャー）の事務所の親鍵は
// そのまま残り、新しい版のアプリが同じ場所を読む。前の版が書いたデータフォルダを、今の版がそのまま開けて、中身が1つも欠けず、
// 既定の値に戻らないことを確かめる。
//
// `tests/fixtures/data-folder/<事務所データの形式の版>/` に、その版のアプリが書いたデータフォルダ（`data/`）・保管庫に置いた項目
// （keychain.txt。事務所ID と親鍵の16進）・暗号を外した中身（expected.json）を置き、消さない。毎回すべての見本を今の版の読み方で開く。
// 親鍵は試験用で秘密ではない（中身は架空。gitleaks の除外は .gitleaks.toml）。
//
// 見本を作るのは、事務所データの形式の版（OFFICE_FORMAT_VERSION）を上げたときだけ（今の版の見本のフォルダがまだ無いときだけ作る。既にある見本は書き換えない）:
// 1. app/ で `WRITE_OFFICE_FIXTURE_SOURCE=<出力先> npx vitest run test/upgrade-compat.test.ts`（事務所の既定値・見た目・ヒアリングの依頼を今の画面で作る）
// 2. `FIXTURE_OFFICE_SOURCE=<1の出力先> cargo test -p household-store --test data_folder_fixtures -- --ignored regenerate_data_folder_fixture`
use std::path::{Path, PathBuf};
use std::sync::Arc;

use household_store::statement_dict::{DictionaryEntry, LearnedFormat};
use household_store::{
    crypto, migrate, recovery, Clock, CreateOptions, CreateRequest, MemorySecretStore,
    SampleRequest, SecretStore, StatusState, Store, OFFICE_FORMAT_VERSION, OFFICE_KNOWN,
};
use serde_json::{json, Value};

fn base() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join("data-folder")
}

/// 見本を作った日（2026-12-01T00:00:00Z）と、新しい版で開く日（2027-01-15。毎日の写し・鍵置き場の世代の片付けが走る日付）
const MADE_AT: i64 = 1_796_083_200;
const OPENED_AT: i64 = 1_799_971_200;

struct FixedClock(i64);

impl Clock for FixedClock {
    fn now_unix(&self) -> i64 {
        self.0
    }
}

struct Dir(PathBuf);

impl Drop for Dir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// 事務所データの形式の版の見本（版の名前のフォルダ。古い順）
fn fixture_versions() -> Vec<String> {
    let mut v: Vec<String> = std::fs::read_dir(base())
        .unwrap()
        .filter_map(|e| e.ok())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| migrate::parse(n).is_some())
        .collect();
    v.sort_by_key(|x| migrate::parse(x).unwrap());
    v
}

/// keychain.txt の `名前: 値` の行
fn keychain(dir: &Path) -> (String, String) {
    let text = std::fs::read_to_string(dir.join("keychain.txt")).unwrap();
    let get = |k: &str| {
        text.lines()
            .find_map(|l| l.strip_prefix(&format!("{k}: ")))
            .unwrap_or_else(|| panic!("keychain.txt に {k} が無い"))
            .trim()
            .to_owned()
    };
    (get("office"), get("master"))
}

fn copy_dir(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for e in std::fs::read_dir(from).unwrap() {
        let e = e.unwrap();
        let p = e.path();
        if p.is_dir() {
            copy_dir(&p, &to.join(e.file_name()));
        } else {
            std::fs::copy(&p, to.join(e.file_name())).unwrap();
        }
    }
}

/// 見本のデータフォルダを一時フォルダへ写す（開くと片付け・毎日の写しを書くので、見本そのものは開かない）
fn copied(v: &str) -> (Dir, PathBuf) {
    let dir = Dir(std::env::temp_dir().join(format!("hs-data-folder-{}", crypto::new_uuid())));
    let root = dir.0.join("data");
    copy_dir(&base().join(v).join("data"), &root);
    (dir, root)
}

fn expected(v: &str) -> Value {
    serde_json::from_slice(&std::fs::read(base().join(v).join("expected.json")).unwrap()).unwrap()
}

/// 本体が持つ区画（画面に渡さない・画面から受け取らない）。見本の世帯を作るときに外し、比べるときも外す
const HOST_SECTIONS: [&str; 5] = [
    "sampleInitial",
    "consents",
    "consentExplanations",
    "aiShares",
    "candidates",
];

/// 本文から、開くたび・保存するたびに本体が書き直す欄（meta）と本体が持つ区画を外す
fn without_meta(mut b: Value) -> Value {
    if let Some(o) = b.as_object_mut() {
        o.remove("meta");
        for k in HOST_SECTIONS {
            o.remove(k);
        }
    }
    b
}

/// 世帯ファイルの見本（household-format/<版>/body.json）の本文
fn household_fixture_body(version: &str) -> Value {
    let p = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/household-format")
        .join(version)
        .join("body.json");
    serde_json::from_slice(&std::fs::read(p).unwrap()).unwrap()
}

/// 見本の中身と、今の版で開いた中身を比べる（世帯の一覧・本文・事務所の設定のすべて）
fn assert_same_contents(v: &str, s: &Store, exp: &Value) {
    let st = s.status().unwrap();
    assert_eq!(st.state, StatusState::Ready, "{v}: 復元キーを求めずに開く");
    assert!(!st.first_run, "{v}: 新しい事務所を作り直さない");
    assert!(
        !st.office_too_new,
        "{v}: 新しい版の事務所データとして閲覧だけにしない"
    );
    assert!(
        st.recovery_acknowledged,
        "{v}: 復元キーを保管した印が残る（入れ直しのたびに復元キーの保管を求めない）"
    );
    // 世帯の一覧（顧客の世帯と見本の世帯。番号・区分・見本の中身・グループ）
    let list = |l: Vec<household_store::HouseholdEntry>| -> Vec<Value> {
        let mut out: Vec<Value> = l
            .into_iter()
            .map(|e| {
                json!({
                    "id": e.id, "customerNo": e.customer_no, "summary": e.summary,
                    "createdAt": e.created_at, "updatedAt": e.updated_at,
                    "label": serde_json::to_value(&e.label).unwrap(),
                })
            })
            .collect();
        out.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
        out
    };
    assert_eq!(
        list(s.list().unwrap()),
        exp["households"].as_array().unwrap().clone(),
        "{v}: 顧客の世帯の一覧"
    );
    assert_eq!(
        list(s.list_samples().unwrap()),
        exp["samples"].as_array().unwrap().clone(),
        "{v}: 見本の世帯の一覧"
    );
    // 世帯の本文: 作った本文（世帯ファイルの見本の本文。expected.json の bodies の source）を、今の版の変換の段で今の版にしたものと
    // 同じ（中身を1つも落とさない）。meta の顧客番号・見本の中身も同じ
    for (id, b) in exp["bodies"].as_object().unwrap() {
        let opened = s.open(id).unwrap();
        assert!(!opened.read_only, "{v}: {id} は読み書きできる");
        let now: Value = serde_json::from_str(&opened.body).unwrap();
        assert_eq!(
            now["meta"]["formatVersion"],
            migrate::CURRENT,
            "{v}: {id} は今の形式の版で開く"
        );
        let made_in = b["source"].as_str().unwrap();
        let want =
            migrate::upgrade(made_in, without_meta(household_fixture_body(made_in))).unwrap();
        assert_eq!(
            without_meta(now.clone()),
            without_meta(want),
            "{v}: {id} の本文"
        );
        for k in ["customerNo", "sample"] {
            assert_eq!(now["meta"][k], b["meta"][k], "{v}: {id} の meta.{k}");
        }
    }
    // 事務所の設定（この PC の設定。どれも既定の値に戻らない）
    assert_eq!(
        s.office_defaults().unwrap(),
        exp["officeDefaults"],
        "{v}: 事務所の既定値"
    );
    assert_eq!(
        s.office_hearing_requests().unwrap(),
        exp["officeHearing"],
        "{v}: 世帯ファイルにまだ入っていない Web のヒアリングの依頼"
    );
    assert_eq!(
        serde_json::to_value(s.office_branding().unwrap()).unwrap(),
        exp["branding"],
        "{v}: 事務所の見た目"
    );
    assert_eq!(
        json!(s.feature_codes().unwrap()),
        exp["featureCodes"],
        "{v}: 機能を有効にするコード"
    );
    assert_eq!(
        json!({
            "enabled": s.ai_connector_enabled().unwrap(),
            "privacyPolicyConfirmedAt": s.ai_privacy_policy_confirmed_at().unwrap(),
            "notesPolicyConfirmedAt": s.ai_notes_policy_confirmed_at().unwrap(),
            "notesByDefault": s.ai_notes_by_default().unwrap(),
        }),
        exp["aiConnector"],
        "{v}: AI接続口の設定"
    );
    assert_eq!(
        serde_json::to_value(s.categories().unwrap()).unwrap(),
        exp["categories"],
        "{v}: 顧客番号の区分"
    );
    assert_eq!(
        serde_json::to_value(s.statement_office().unwrap()).unwrap(),
        exp["statement"],
        "{v}: 明細の取り込みで覚えた辞書と形"
    );
}

#[test]
fn every_office_format_version_since_alpha_has_a_data_folder_fixture() {
    // 0.4 は α の配布を始めたときの版。それより前の版の形の読み替えは samples.rs・store.rs の試験が確かめる
    let since: Vec<String> = OFFICE_KNOWN
        .iter()
        .filter(|v| migrate::parse(v).unwrap() >= (0, 4))
        .map(|v| v.to_string())
        .collect();
    let found = fixture_versions();
    for v in &since {
        assert!(
            found.contains(v),
            "事務所データの形式の版 {v} のデータフォルダの見本が無い（tests/fixtures/data-folder/{v}/。作り方はこのファイルの先頭）"
        );
    }
    assert!(found.contains(&OFFICE_FORMAT_VERSION.to_owned()));
}

/// 入れ直し・版の更新: データフォルダと保管庫の親鍵が残っていれば、復元キーなしでそのまま開ける
#[test]
fn data_folder_of_every_version_opens_with_the_kept_keychain() {
    for v in fixture_versions() {
        let exp = expected(&v);
        let (_dir, root) = copied(&v);
        let (office, master) = keychain(&base().join(&v));
        let secrets = Arc::new(MemorySecretStore::default());
        secrets.set(&office, &master).unwrap();
        let s = Store::new(
            root.clone(),
            secrets.clone(),
            FixedClock(OPENED_AT),
            "9.9.9-test",
        );
        assert_same_contents(&v, &s, &exp);
        // 今の版で書き戻しても（世帯の保存・事務所データの保存）、中身は同じまま。事務所データは今の形式の版で書く
        for (id, _) in exp["bodies"].as_object().unwrap() {
            let opened = s.open(id).unwrap();
            let summary = s
                .list()
                .unwrap()
                .into_iter()
                .chain(s.list_samples().unwrap())
                .find(|e| e.id == *id)
                .unwrap()
                .summary;
            s.save(id, &opened.body, &summary).unwrap();
        }
        s.set_office_defaults(s.office_defaults().unwrap()).unwrap();
        assert_eq!(s.office_version_for_test().unwrap(), OFFICE_FORMAT_VERSION);
        drop(s);
        let again = Store::new(root, secrets, FixedClock(OPENED_AT + 60), "9.9.9-test");
        let mut exp_after = exp.clone();
        // 保存すると世帯の一覧の更新の日時だけが変わる
        for k in ["households", "samples"] {
            for e in exp_after[k].as_array_mut().unwrap() {
                e["updatedAt"] = json!("2027-01-15T00:00:00Z");
            }
        }
        assert_same_contents(&v, &again, &exp_after);
    }
}

/// 保管庫の親鍵が無くなった（別の PC・OS の入れ直し・資格情報を消した）ときは、復元キーで同じ中身に戻る
#[test]
fn data_folder_of_every_version_opens_with_the_recovery_key_when_the_keychain_is_gone() {
    for v in fixture_versions() {
        let exp = expected(&v);
        let (_dir, root) = copied(&v);
        let (office, master) = keychain(&base().join(&v));
        let secrets = Arc::new(MemorySecretStore::default());
        let s = Store::new(root, secrets.clone(), FixedClock(OPENED_AT), "9.9.9-test");
        assert_eq!(
            s.status().unwrap().state,
            StatusState::NeedsRecovery,
            "{v}: 親鍵が無ければ、新しい事務所を作らずに復元キーを求める"
        );
        let key = crypto::key_from_hex(&master).unwrap();
        let st = s
            .restore_with_recovery_key(&recovery::encode(&key))
            .unwrap();
        assert_eq!(st.state, StatusState::Ready);
        assert!(
            secrets.get(&office).unwrap().is_some(),
            "{v}: 親鍵を保管庫に戻す"
        );
        assert_same_contents(&v, &s, &exp);
    }
}

/// 今の版の見本を作る（手で流す。見本は消さない・作り直さない。事務所データの形式の版を上げたときだけ。作り方はこのファイルの先頭）
#[test]
#[ignore]
fn regenerate_data_folder_fixture() {
    let src: Value = serde_json::from_slice(
        &std::fs::read(std::env::var("FIXTURE_OFFICE_SOURCE").expect("FIXTURE_OFFICE_SOURCE"))
            .unwrap(),
    )
    .unwrap();
    let dir = base().join(OFFICE_FORMAT_VERSION);
    assert!(
        !dir.join("data").exists(),
        "見本は消さない・作り直さない（{}）",
        dir.display()
    );
    let root = dir.join("data");
    let secrets = Arc::new(KeptSecrets::default());
    let s = Store::new(root.clone(), secrets.clone(), FixedClock(MADE_AT), "0.1.0");
    s.status().unwrap();
    s.acknowledge_recovery().unwrap();
    // 世帯の本文は、世帯ファイルの今の版の見本（架空のモデル世帯。画面が作った本文）から。本体の持つ区画と meta は外して渡す
    let household_body =
        serde_json::to_string(&without_meta(household_fixture_body(migrate::CURRENT))).unwrap();
    let client = s
        .create_with(
            CreateRequest {
                body: household_body.clone(),
                summary: "本人・配偶者".into(),
            },
            CreateOptions::default(),
        )
        .unwrap();
    let sample = s
        .create_with(
            CreateRequest {
                body: household_body,
                summary: "本人・配偶者".into(),
            },
            CreateOptions {
                sample: Some(SampleRequest {
                    family: 3,
                    age: 6,
                    name: "退職前後の夫婦・60代（研修用）".into(),
                    traits: vec!["会社員".into(), "持ち家".into()],
                    origin: None,
                    group: Some("セミナー用".into()),
                }),
                ..CreateOptions::default()
            },
        )
        .unwrap();
    s.set_office_defaults(src["officeDefaults"].clone())
        .unwrap();
    s.set_office_hearing_requests(src["officeHearing"].clone())
        .unwrap();
    s.set_office_branding(serde_json::from_value(src["branding"].clone()).unwrap())
        .unwrap();
    // 機能を有効にするコード（試験用の鍵 fc-test で署名した、期限のあるコードと期限のないコード。crates/feature-code の試験の固定のコード）
    s.set_feature_codes(
        src["featureCodes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| c.as_str().unwrap().to_owned())
            .collect(),
    )
    .unwrap();
    s.set_ai_connector_enabled(true).unwrap();
    s.set_ai_privacy_policy_confirmed(true).unwrap();
    s.set_ai_notes_policy_confirmed(true).unwrap();
    s.set_ai_notes_by_default(true).unwrap();
    // 0.5 から辞書の行が覚えた世帯（from）を持つ。顧客の世帯で覚えた形にする（呼んだ側の from は使われない）
    s.statement_learn_for(
        &client.id,
        &[DictionaryEntry {
            key: "架空ノ店".into(),
            category: "food".into(),
            annual: false,
            at: "2026-12-01T00:00:00Z".into(),
            by: None,
            removed: false,
            from: vec![],
        }],
        &[LearnedFormat {
            fingerprint: format!("sha256:{}", "0".repeat(64)),
            kind: "card".into(),
            mapping: json!({"date": 0, "payee": 1, "amount": 2}),
            label: Some("架空のカード".into()),
            at: "2026-12-01T00:00:00Z".into(),
            by: None,
        }],
    )
    .unwrap();
    // 見本の中身（暗号を外した物）
    let list = |l: Vec<household_store::HouseholdEntry>| -> Vec<Value> {
        let mut out: Vec<Value> = l
            .into_iter()
            .map(|e| {
                json!({
                    "id": e.id, "customerNo": e.customer_no, "summary": e.summary,
                    "createdAt": e.created_at, "updatedAt": e.updated_at,
                    "label": serde_json::to_value(&e.label).unwrap(),
                })
            })
            .collect();
        out.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
        out
    };
    // 世帯の本文は世帯ファイルの見本と同じなので、見本の版（source）と、本体が書いた meta の顧客番号・見本の中身だけを持つ
    let mut bodies = serde_json::Map::new();
    for id in [&client.id, &sample.id] {
        let opened: Value = serde_json::from_str(&s.open(id).unwrap().body).unwrap();
        assert_eq!(
            without_meta(opened.clone()),
            without_meta(household_fixture_body(migrate::CURRENT))
        );
        bodies.insert(
            id.clone(),
            json!({
                "source": migrate::CURRENT,
                "meta": {"customerNo": opened["meta"]["customerNo"], "sample": opened["meta"]["sample"]},
            }),
        );
    }
    let exp = json!({
        "note": "暗号を外した中身（架空）。data/ を今の版で開いたときに同じであること（tests/data_folder_fixtures.rs）",
        "officeFormatVersion": OFFICE_FORMAT_VERSION,
        "householdFormatVersion": migrate::CURRENT,
        "households": list(s.list().unwrap()),
        "samples": list(s.list_samples().unwrap()),
        "bodies": bodies,
        "officeDefaults": s.office_defaults().unwrap(),
        "officeHearing": s.office_hearing_requests().unwrap(),
        "branding": serde_json::to_value(s.office_branding().unwrap()).unwrap(),
        "featureCodes": s.feature_codes().unwrap(),
        "aiConnector": {
            "enabled": s.ai_connector_enabled().unwrap(),
            "privacyPolicyConfirmedAt": s.ai_privacy_policy_confirmed_at().unwrap(),
            "notesPolicyConfirmedAt": s.ai_notes_policy_confirmed_at().unwrap(),
            "notesByDefault": s.ai_notes_by_default().unwrap(),
        },
        "categories": serde_json::to_value(s.categories().unwrap()).unwrap(),
        "statement": serde_json::to_value(s.statement_office().unwrap()).unwrap(),
    });
    drop(s);
    // 毎日の写し（backups/・keys/backups/）は見本に入れない（開くのに要らない。大きさを増やさない）
    for d in [root.join("backups"), root.join("keys").join("backups")] {
        let _ = std::fs::remove_dir_all(d);
    }
    std::fs::write(
        dir.join("expected.json"),
        serde_json::to_string_pretty(&exp).unwrap() + "\n",
    )
    .unwrap();
    let (office, master) = secrets.only();
    std::fs::write(
        dir.join("keychain.txt"),
        format!(
            "office: {office}\nmaster: {master}\n\nOS の資格情報の保管庫（サービス名はアプリの識別子・アカウント名は事務所ID）に置いた項目。試験用の親鍵で、秘密ではない（中身は架空）。\n"
        ),
    )
    .unwrap();
}

/// 保管庫に置いた値を見本に書き出せる、試験用の保管庫（見本を作るときだけ使う）
#[derive(Default)]
struct KeptSecrets(std::sync::Mutex<std::collections::BTreeMap<String, String>>);

impl KeptSecrets {
    fn only(&self) -> (String, String) {
        let m = self.0.lock().unwrap();
        assert_eq!(m.len(), 1, "保管庫の項目は事務所の親鍵の1つだけ");
        let (k, v) = m.iter().next().unwrap();
        (k.clone(), v.clone())
    }
}

impl SecretStore for KeptSecrets {
    fn get(
        &self,
        account: &str,
    ) -> Result<Option<zeroize::Zeroizing<String>>, household_store::StoreError> {
        Ok(self
            .0
            .lock()
            .unwrap()
            .get(account)
            .map(|s| zeroize::Zeroizing::new(s.clone())))
    }
    fn set(&self, account: &str, secret: &str) -> Result<(), household_store::StoreError> {
        self.0
            .lock()
            .unwrap()
            .insert(account.to_owned(), secret.to_owned());
        Ok(())
    }
    fn delete(&self, account: &str) -> Result<(), household_store::StoreError> {
        self.0.lock().unwrap().remove(account);
        Ok(())
    }
}
