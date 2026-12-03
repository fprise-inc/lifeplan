// 明細の取り込みで覚えた辞書と、世帯の完全削除（0268）: 振込の相手の名前が店の鍵として覚えられても、その世帯を完全削除したら、
// 事務所の辞書にも、データフォルダのどのファイル（事務所データ・直前の世代・書きかけの一時ファイル・毎日の写し）の中身にも残らない。
// ほかの世帯でも覚えた・承認した行は残る（同じ店の仕分けを別の世帯でも使えるように）。
// 保管庫はメモリの実装を使う（OS の保管庫に触れない）。名前・世帯の値はすべて架空
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::Arc;

use household_store::statement_dict::DictionaryEntry;
use household_store::{crypto, Clock, CreateRequest, MemorySecretStore, Opened, Store, StoreError};

#[derive(Clone)]
struct TestClock(Arc<AtomicI64>);

impl TestClock {
    fn advance_days(&self, d: i64) {
        self.0.fetch_add(d * 86_400, Ordering::SeqCst);
    }
}

impl Clock for TestClock {
    fn now_unix(&self) -> i64 {
        self.0.load(Ordering::SeqCst)
    }
}

struct Pc {
    root: PathBuf,
    secrets: Arc<MemorySecretStore>,
    clock: TestClock,
}

impl Pc {
    fn store(&self) -> Store {
        Store::new(
            self.root.clone(),
            self.secrets.clone(),
            self.clock.clone(),
            "0.1.0-test",
        )
    }
}

struct Base {
    dir: PathBuf,
    clock: TestClock,
}

impl Base {
    fn new() -> Base {
        Base {
            dir: std::env::temp_dir().join(format!("hs-dict-purge-{}", crypto::new_uuid())),
            // 2026-12-01 09:00:00Z
            clock: TestClock(Arc::new(AtomicI64::new(1_796_083_200 + 9 * 3600))),
        }
    }
    fn pc(&self, name: &str) -> Pc {
        Pc {
            root: self.dir.join(format!("pc-{name}")).join("data"),
            secrets: Arc::new(MemorySecretStore::default()),
            clock: self.clock.clone(),
        }
    }
    fn shared(&self) -> PathBuf {
        let p = self.dir.join("共有フォルダ");
        std::fs::create_dir_all(&p).unwrap();
        p
    }
}

impl Drop for Base {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// 振込の相手の名前（架空）。明細の振込の行の相手の名前が、店の鍵として覚えられた形（空白を除いたカタカナ）
const NAME: &str = "カクウノタロウ";
/// ふつうの店（架空）
const SHOP: &str = "架空ノ八百屋";

fn entry(key: &str, category: &str, at: &str) -> DictionaryEntry {
    DictionaryEntry {
        key: key.into(),
        category: category.into(),
        annual: false,
        at: at.into(),
        by: None,
        removed: false,
        // 呼んだ側の値は使わない（本体が明細を取り込んだ世帯を付ける）
        from: vec!["0f0f0f0f-0000-4000-8000-0000000000ff".into()],
    }
}

fn create(s: &Store, n: i64) -> Opened {
    let body = serde_json::json!({
        "household": {"request": {"input": {"baseMonth": "2026-12", "household": {"members": [
            {"id": "m1", "kind": "self", "nickname": "本人", "birthMonth": "1980-01"},
        ]}}}},
        "proposals": [{"id": "p1", "title": "案", "n": n}],
        "workspace": {"band": ["p1"], "base": "current", "selected": "p1"},
        "display": {"metrics": ["takeHome"], "atAge": 90},
        "extDefinitions": {},
        "ext": {}
    });
    s.create(CreateRequest {
        body: body.to_string(),
        summary: "本人".into(),
    })
    .unwrap()
}

fn files_under(dir: &Path) -> Vec<PathBuf> {
    let mut out = vec![];
    if let Ok(rd) = std::fs::read_dir(dir) {
        for e in rd.filter_map(|e| e.ok()) {
            let p = e.path();
            if p.is_dir() {
                out.extend(files_under(&p));
            } else {
                out.push(p);
            }
        }
    }
    out
}

/// データフォルダのファイルのうち、平文か、事務所データとして暗号を外した中身に `word` が入っているもの
fn files_holding(s: &Store, root: &Path, word: &str) -> Vec<PathBuf> {
    files_under(root)
        .into_iter()
        .filter(|f| {
            let bytes = std::fs::read(f).unwrap();
            let plain = String::from_utf8_lossy(&bytes).contains(word);
            let opened = s
                .open_office_bytes_for_test(&bytes)
                .is_some_and(|b| String::from_utf8_lossy(&b).contains(word));
            plain || opened
        })
        .collect()
}

fn keys(s: &Store) -> Vec<(String, Vec<String>)> {
    s.statement_office()
        .unwrap()
        .dictionary
        .into_iter()
        .map(|e| (e.key, e.from))
        .collect()
}

fn sorted(mut v: Vec<String>) -> Vec<String> {
    v.sort();
    v
}

#[test]
fn a_transfer_name_learned_in_a_household_leaves_no_file_after_full_deletion() {
    let base = Base::new();
    let pc = base.pc("a");
    let s = pc.store();
    s.status().unwrap();
    let a = create(&s, 1);
    let b = create(&s, 2);
    // 世帯 a の振込の行で相手の名前を「教育」と覚え、店はどちらの世帯でも覚える。前の版で覚えた行（世帯を持たない）もある
    s.statement_learn_for(
        &a.id,
        &[
            entry(NAME, "education", "2026-12-01T10:00:00Z"),
            entry(SHOP, "food", "2026-12-01T10:00:00Z"),
        ],
        &[],
    )
    .unwrap();
    s.statement_learn_for(&b.id, &[entry(SHOP, "food", "2026-12-01T10:05:00Z")], &[])
        .unwrap();
    s.statement_learn(&[entry("前ノ店", "food", "2026-12-01T10:06:00Z")], &[])
        .unwrap();
    assert_eq!(
        keys(&s),
        vec![
            ("カクウノタロウ".to_owned(), vec![a.id.clone()]),
            ("前ノ店".to_owned(), vec![]),
            (SHOP.to_owned(), sorted(vec![a.id.clone(), b.id.clone()])),
        ],
        "覚えた世帯は本体が付ける（呼んだ側の値は使わない）。世帯を指定しない覚え方は世帯を持たない"
    );
    // 世帯の無い・知らない世帯では覚えない
    assert_eq!(
        s.statement_learn_for(
            "not-a-household",
            &[entry("X", "food", "2026-12-01T10:07:00Z")],
            &[]
        )
        .unwrap_err(),
        StoreError::UNKNOWN_HOUSEHOLD
    );
    assert_eq!(
        s.statement_learn_for(
            &crypto::new_uuid(),
            &[entry("X", "food", "2026-12-01T10:07:00Z")],
            &[]
        )
        .unwrap_err(),
        StoreError::UNKNOWN_HOUSEHOLD
    );
    // 何日かに分けて保存し、事務所データの毎日の写しと直前の世代を作る
    for day in 0..2 {
        pc.clock.advance_days(1);
        let t = pc.store();
        t.status().unwrap();
        t.open(&b.id).unwrap();
        t.save(&b.id, &create_body(10 + day), "本人").unwrap();
    }
    let s = pc.store();
    s.status().unwrap();
    // 前に事務所データを書く途中で止まった残り（中身はそのときの事務所データ。起動の後にできたもの）
    let office = pc.root.join("office.lpod");
    std::fs::copy(&office, pc.root.join("office.lpod.tmp-0123456789ab")).unwrap();
    let before = files_holding(&s, &pc.root, NAME);
    let names: Vec<String> = before
        .iter()
        .map(|p| {
            p.strip_prefix(&pc.root)
                .unwrap()
                .to_string_lossy()
                .into_owned()
        })
        .collect();
    assert!(names.iter().any(|n| n == "office.lpod"), "{names:?}");
    assert!(
        names.iter().any(|n| n.starts_with("backups")),
        "毎日の写しにも入っている {names:?}"
    );
    assert!(names.iter().any(|n| n.contains(".tmp-")), "{names:?}");
    // 世帯 a を完全削除する
    s.delete(&a.id, &a.customer_no).unwrap();
    assert_eq!(
        files_holding(&s, &pc.root, NAME),
        Vec::<PathBuf>::new(),
        "消した世帯で覚えた名前が、データフォルダのどのファイルにも残らない"
    );
    // 辞書からも消え、ほかの世帯でも覚えた店と、世帯を持たない前の行は残る
    assert_eq!(
        keys(&s),
        vec![
            ("前ノ店".to_owned(), vec![]),
            (SHOP.to_owned(), vec![b.id.clone()]),
        ]
    );
    // 開き直しても同じ（事務所データに書いてある）
    let again = pc.store();
    again.status().unwrap();
    assert_eq!(keys(&again).len(), 2);
    assert!(files_holding(&again, &pc.root, NAME).is_empty());
    assert!(again.open(&b.id).is_ok(), "ほかの世帯は開ける");
}

fn create_body(n: i64) -> String {
    serde_json::json!({
        "household": {"request": {"input": {"baseMonth": "2026-12", "household": {"members": [
            {"id": "m1", "kind": "self", "nickname": "本人", "birthMonth": "1980-01"},
        ]}}}},
        "proposals": [{"id": "p1", "title": "案", "n": n}],
        "workspace": {"band": ["p1"], "base": "current", "selected": "p1"},
        "display": {"metrics": ["takeHome"], "atAge": 90},
        "extDefinitions": {},
        "ext": {}
    })
    .to_string()
}

#[test]
fn the_same_counterparty_in_two_households_stays_for_the_one_kept() {
    let base = Base::new();
    let pc = base.pc("a");
    let s = pc.store();
    s.status().unwrap();
    let a = create(&s, 1);
    let b = create(&s, 2);
    // 同じ相手が2つの世帯の明細に出る。a で「教育」と覚え、b では辞書で仕分けた行を承認した（同じ項目・同じ日時のまま、b でも覚えた）
    s.statement_learn_for(
        &a.id,
        &[entry(NAME, "education", "2026-12-01T10:00:00Z")],
        &[],
    )
    .unwrap();
    s.statement_learn_for(
        &b.id,
        &[entry(NAME, "education", "2026-12-01T10:00:00Z")],
        &[],
    )
    .unwrap();
    // a で後から項目を直しても、b で覚えたことは消えない（新しいほうの項目を使う）
    s.statement_learn_for(
        &a.id,
        &[entry(NAME, "recreation", "2026-12-02T10:00:00Z")],
        &[],
    )
    .unwrap();
    let got = s.statement_office().unwrap();
    assert_eq!(got.dictionary.len(), 1);
    assert_eq!(got.dictionary[0].category, "recreation");
    assert_eq!(
        got.dictionary[0].from,
        sorted(vec![a.id.clone(), b.id.clone()])
    );
    // a だけを完全削除: b の仕分けは残る（覚えた世帯は b だけ）
    s.delete(&a.id, &a.customer_no).unwrap();
    let got = s.statement_office().unwrap();
    assert_eq!(got.dictionary.len(), 1);
    assert_eq!(got.dictionary[0].key, NAME);
    assert_eq!(got.dictionary[0].category, "recreation");
    assert_eq!(got.dictionary[0].from, vec![b.id.clone()]);
    // b も完全削除すると、名前はどこにも残らない
    s.delete(&b.id, &b.customer_no).unwrap();
    assert!(s.statement_office().unwrap().dictionary.is_empty());
    assert!(files_holding(&s, &pc.root, NAME).is_empty());
}

#[test]
fn a_household_that_only_used_the_entry_without_approving_does_not_keep_it() {
    // b では覚えた辞書で仕分けただけで、承認も直しもしていない（b で覚えたことにならない）。a を消すと辞書から消える
    // （b の明細の行は迷う行に戻る。b の現状に入れた値はそのまま）
    let base = Base::new();
    let pc = base.pc("a");
    let s = pc.store();
    s.status().unwrap();
    let a = create(&s, 1);
    let b = create(&s, 2);
    s.statement_learn_for(
        &a.id,
        &[entry(NAME, "education", "2026-12-01T10:00:00Z")],
        &[],
    )
    .unwrap();
    s.delete(&a.id, &a.customer_no).unwrap();
    assert!(s.statement_office().unwrap().dictionary.is_empty());
    assert!(s.open(&b.id).is_ok());
}

#[test]
fn shared_office_forgets_the_name_in_every_members_file() {
    let base = Base::new();
    let shared = base.shared();
    let (pa, pb) = (base.pc("a"), base.pc("b"));
    let (a, b) = (pa.store(), pb.store());
    a.status().unwrap();
    a.office_start(&shared, "担当A", true, &[]).unwrap();
    a.acknowledge_recovery().unwrap();
    b.status().unwrap();
    let st = b.office_join(&shared, "担当B", true, &[]).unwrap();
    let fp = st.my_fingerprint.clone().unwrap();
    let req = a.office_status().unwrap().requests;
    a.office_approve(&req[0].request_id, &fp).unwrap();
    assert_eq!(b.office_status().unwrap().state, "member");
    let h1 = create(&a, 1);
    let h2 = create(&a, 2);
    // 2人とも世帯 h1 の明細で同じ相手を覚え、B は世帯 h2 で店を覚えた
    a.statement_learn_for(
        &h1.id,
        &[entry(NAME, "education", "2026-12-01T10:00:00Z")],
        &[],
    )
    .unwrap();
    b.statement_learn_for(
        &h1.id,
        &[
            entry(NAME, "education", "2026-12-01T10:00:00Z"),
            entry(SHOP, "food", "2026-12-01T10:00:00Z"),
        ],
        &[],
    )
    .unwrap();
    b.statement_learn_for(&h2.id, &[entry(SHOP, "food", "2026-12-01T10:00:00Z")], &[])
        .unwrap();
    assert!(a
        .shared_statement_dicts_for_test()
        .iter()
        .all(|d| d.dictionary.iter().any(|e| e.key == NAME)));
    // A の PC で h1 を完全削除: 共有フォルダの全員の辞書のファイルから消える（B のファイルも）
    a.delete(&h1.id, &h1.customer_no).unwrap();
    let files = a.shared_statement_dicts_for_test();
    assert_eq!(files.len(), 2);
    for d in &files {
        assert!(d.dictionary.iter().all(|e| e.key != NAME), "{d:?}");
    }
    assert!(files_holding(&a, &pa.root, NAME).is_empty());
    // B から見ても無い。h2 で覚えた店は残る
    assert_eq!(keys(&b), vec![(SHOP.to_owned(), vec![h2.id.clone()])]);
    // B の PC の中の写し（事務所データ）に残っていても使わず、B が次に覚えるときに写しからも外す
    b.statement_learn_for(
        &h2.id,
        &[entry("架空ノ本屋", "recreation", "2026-12-02T10:00:00Z")],
        &[],
    )
    .unwrap();
    let held = b.office_json_for_test().unwrap();
    assert!(!held["statement"].to_string().contains(NAME), "{held}");
}

#[test]
fn a_member_writing_an_old_copy_back_after_the_deletion_does_not_bring_the_name_back() {
    // 削除と同じころに、ほかのメンバーが削除の前に読んだ辞書を自分のファイルに書き戻しても、世帯がもう無いので使わない
    let base = Base::new();
    let shared = base.shared();
    let (pa, pb) = (base.pc("a"), base.pc("b"));
    let (a, b) = (pa.store(), pb.store());
    a.status().unwrap();
    a.office_start(&shared, "担当A", true, &[]).unwrap();
    a.acknowledge_recovery().unwrap();
    b.status().unwrap();
    let st = b.office_join(&shared, "担当B", true, &[]).unwrap();
    let fp = st.my_fingerprint.clone().unwrap();
    let req = a.office_status().unwrap().requests;
    a.office_approve(&req[0].request_id, &fp).unwrap();
    assert_eq!(b.office_status().unwrap().state, "member");
    let h1 = create(&a, 1);
    b.statement_learn_for(
        &h1.id,
        &[entry(NAME, "education", "2026-12-01T10:00:00Z")],
        &[],
    )
    .unwrap();
    let b_id = b.current_author().unwrap().member_id;
    let p = household_store::office::Paths::new(shared.join(household_store::office::OFFICE_DIR));
    let old = std::fs::read(p.statement_dict(&b_id)).unwrap();
    a.delete(&h1.id, &h1.customer_no).unwrap();
    std::fs::write(p.statement_dict(&b_id), &old).unwrap();
    assert!(keys(&a).is_empty());
    assert!(keys(&b).is_empty());
}

/// Web のヒアリングの依頼1件（事務所データの形。値はすべて架空）
fn web_request(rid: &str, household: Option<&str>, customer_no: Option<&str>) -> serde_json::Value {
    serde_json::json!({
        "entry": {
            "record": {
                "requestId": rid,
                "serverId": format!("srv-{rid}"),
                "url": format!("https://relay.test/h/#key-{rid}"),
                "secrets": {"pickupToken": format!("PICKUP-{rid}")},
                "expiresAt": "2026-12-31T00:00:00Z"
            },
            "state": "issued"
        },
        "householdId": household,
        "customerNo": customer_no
    })
}

#[test]
fn full_deletion_also_removes_the_households_web_hearing_requests() {
    // 0273: 完全削除した世帯に結び付いた Web のヒアリングの依頼（顧客番号・URL・鍵と合言葉）を、事務所データ・直前の世代・毎日の写しから外す。
    // その世帯の依頼と、世帯ファイルにあった依頼の記録の行も外す。ほかの世帯の依頼・世帯の決まっていない依頼は残す
    let base = Base::new();
    let pc = base.pc("a");
    let s = pc.store();
    s.status().unwrap();
    let a = create(&s, 1);
    let b = create(&s, 2);
    // 世帯 a のファイルにも、もう移した依頼がある
    let mut body: serde_json::Value = serde_json::from_str(&s.open(&a.id).unwrap().body).unwrap();
    body["hearing"] =
        serde_json::json!({"web": [web_request("R-FILE-A", None, None)["entry"].clone()]});
    s.save(&a.id, &body.to_string(), "本人").unwrap();
    s.set_office_hearing_requests(serde_json::json!({
        "v": 1,
        "requests": [
            web_request("R-OFFICE-A", Some(&a.id), Some(&a.customer_no)),
            web_request("R-OFFICE-B", Some(&b.id), Some(&b.customer_no)),
            web_request("R-NEW", None, None),
        ],
        "log": [
            {"requestId": "R-OFFICE-A", "at": "2026-12-01T10:00:00Z", "customerNo": a.customer_no, "household": "shared"},
            {"requestId": "R-FILE-A", "at": "2026-12-01T10:01:00Z", "customerNo": a.customer_no, "household": "shared"},
            {"requestId": "R-OFFICE-B", "at": "2026-12-01T10:02:00Z", "customerNo": b.customer_no, "household": "shared"},
            {"requestId": "R-NEW", "at": "2026-12-01T10:03:00Z", "customerNo": null, "household": "new"}
        ]
    }))
    .unwrap();
    // 何日かに分けて保存し、事務所データの毎日の写しと直前の世代を作る
    for day in 0..2 {
        pc.clock.advance_days(1);
        let t = pc.store();
        t.status().unwrap();
        t.open(&b.id).unwrap();
        t.save(&b.id, &create_body(10 + day), "本人").unwrap();
    }
    let s = pc.store();
    s.status().unwrap();
    for word in ["PICKUP-R-OFFICE-A", "R-FILE-A"] {
        let before = files_holding(&s, &pc.root, word);
        assert!(
            before
                .iter()
                .any(|p| p.starts_with(pc.root.join("backups"))),
            "{word} は毎日の写しにも入っている {before:?}"
        );
    }
    s.delete(&a.id, &a.customer_no).unwrap();
    for word in ["PICKUP-R-OFFICE-A", "key-R-OFFICE-A", "R-FILE-A"] {
        assert_eq!(
            files_holding(&s, &pc.root, word),
            Vec::<PathBuf>::new(),
            "{word} が、データフォルダのどのファイルにも残らない"
        );
    }
    let v = s.office_hearing_requests().unwrap();
    let rids: Vec<&str> = v["requests"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["entry"]["record"]["requestId"].as_str().unwrap())
        .collect();
    assert_eq!(rids, vec!["R-OFFICE-B", "R-NEW"]);
    let logs: Vec<&str> = v["log"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["requestId"].as_str().unwrap())
        .collect();
    assert_eq!(logs, vec!["R-OFFICE-B", "R-NEW"]);
    // 開き直しても同じ。ほかの世帯の依頼は毎日の写しにも残る
    let again = pc.store();
    again.status().unwrap();
    assert_eq!(
        again.office_hearing_requests().unwrap()["requests"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert!(files_holding(&again, &pc.root, "PICKUP-R-OFFICE-B")
        .iter()
        .any(|p| p.starts_with(pc.root.join("backups"))));
}
