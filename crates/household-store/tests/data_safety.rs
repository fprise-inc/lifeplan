// 実在のお客さまのデータを入れる前の安全の確認（α。0265）: 保存の失敗・ディスクが一杯・復元キーの入れ間違い・
// 完全削除の後に同じ番号で作り直す、の境目と、データフォルダのどのファイルにも世帯の値が平文で残らないこと。
// 保管庫はメモリの実装を使う（OS の保管庫に触れない）。世帯の値はすべて架空
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::Arc;

use household_store::atomic::FailPoint;
use household_store::{
    crypto, recovery, Clock, CreateRequest, MemorySecretStore, SecretStore, StatusState, Store,
    StoreError,
};

#[derive(Clone)]
struct TestClock(Arc<AtomicI64>);

impl TestClock {
    fn new() -> TestClock {
        // 2026-12-01 09:00:00Z
        TestClock(Arc::new(AtomicI64::new(1_796_083_200 + 9 * 3600)))
    }
    fn advance_days(&self, d: i64) {
        self.0.fetch_add(d * 86_400, Ordering::SeqCst);
    }
}

impl Clock for TestClock {
    fn now_unix(&self) -> i64 {
        self.0.load(Ordering::SeqCst)
    }
}

struct Env {
    root: PathBuf,
    secrets: Arc<MemorySecretStore>,
    clock: TestClock,
}

impl Env {
    fn new() -> Env {
        Env {
            root: std::env::temp_dir().join(format!("hs-safety-{}", crypto::new_uuid())),
            secrets: Arc::new(MemorySecretStore::default()),
            clock: TestClock::new(),
        }
    }
    fn store(&self) -> Store {
        Store::new(
            self.root.clone(),
            self.secrets.clone(),
            self.clock.clone(),
            "0.1.0-test",
        )
    }
    fn office_id(&self) -> String {
        let v: serde_json::Value =
            serde_json::from_slice(&std::fs::read(self.root.join("office.json")).unwrap()).unwrap();
        v["officeId"].as_str().unwrap().to_owned()
    }
}

impl Drop for Env {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

/// 架空の世帯の目印（どのファイルにも平文で出てはいけない値）
const MEMO: &str = "架空花子さんの面談メモ";
const NICKNAME: &str = "架空タロウ";
const AMOUNT: i64 = 98_765_432;
const BIRTH: &str = "1979-03";

fn body(n: i64) -> String {
    serde_json::json!({
        "household": {
            "request": {"input": {"baseMonth": "2026-12", "household": {"members": [
                {"id": "m1", "kind": "self", "nickname": NICKNAME, "birthMonth": BIRTH},
            ]}, "income": {"salary": AMOUNT}}},
            "memo": [MEMO]
        },
        "proposals": [{"id": "p1", "title": "繰上げ返済案", "n": n}],
        "workspace": {"band": ["p1"], "base": "current", "selected": "p1"},
        "display": {"metrics": ["takeHome"], "atAge": 90},
        "extDefinitions": {},
        "ext": {}
    })
    .to_string()
}

fn n_of(body: &str) -> i64 {
    serde_json::from_str::<serde_json::Value>(body).unwrap()["proposals"][0]["n"]
        .as_i64()
        .unwrap()
}

fn create(store: &Store, n: i64) -> household_store::Opened {
    store
        .create(CreateRequest {
            body: body(n),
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

/// データフォルダのどのファイル（世帯ファイル・直前の世代・書きかけの一時ファイル・分岐の写し・毎日の写し・事務所データ・
/// 鍵置き場とその世代）にも、世帯の値が平文で無い
fn assert_no_plain_values(root: &Path, customer_nos: &[&str]) {
    let files = files_under(root);
    assert!(!files.is_empty());
    let mut banned: Vec<String> = vec![
        MEMO.into(),
        NICKNAME.into(),
        AMOUNT.to_string(),
        format!("\"{BIRTH}\""),
        "繰上げ返済案".into(),
        "customerNo".into(),
        "baseMonth".into(),
    ];
    // 顧客番号（例 0001）は数字だけのことがあり、平文の見出しの16進の並びにたまたま出るので、JSON の値の形で探す
    banned.extend(customer_nos.iter().map(|c| format!("\"{c}\"")));
    for f in &files {
        let text = String::from_utf8_lossy(&std::fs::read(f).unwrap()).into_owned();
        for b in &banned {
            assert!(
                !text.contains(b.as_str()),
                "{b} が {f:?} に平文で入っている"
            );
        }
    }
}

#[test]
fn no_file_in_the_data_folder_holds_plain_household_values() {
    let env = Env::new();
    let store = env.store();
    store.status().unwrap();
    let a = create(&store, 1);
    let b = create(&store, 2);
    // 何日かに分けて保存し、毎日の写し（世帯ファイル・事務所データ・鍵置き場）を作る
    for day in 0..3 {
        env.clock.advance_days(1);
        let s = env.store();
        s.status().unwrap();
        s.open(&a.id).unwrap();
        s.save(&a.id, &body(10 + day), "本人").unwrap();
    }
    // 保存の途中で強制終了した（書きかけの一時ファイルが残る）
    let s = env.store();
    s.status().unwrap();
    s.open(&b.id).unwrap();
    s.set_fail_point(FailPoint::DuringTempWrite);
    assert!(s.save(&b.id, &body(20), "本人").is_err());
    let tmp_left = files_under(&env.root.join("households"))
        .iter()
        .any(|p| p.to_string_lossy().contains(".tmp-"));
    assert!(tmp_left, "強制終了の残りの一時ファイルも調べる");
    assert_no_plain_values(&env.root, &[&a.customer_no, &b.customer_no]);
    // 別の画面が先に保存して、こちらの内容を分岐の写しとして残した
    let s = env.store();
    s.status().unwrap();
    s.open(&a.id).unwrap();
    let other = env.store();
    other.status().unwrap();
    other.open(&a.id).unwrap();
    other.save(&a.id, &body(30), "本人").unwrap();
    assert_eq!(
        s.save(&a.id, &body(31), "本人").unwrap_err(),
        StoreError::CONFLICT
    );
    assert!(!files_under(&env.root.join("conflicts")).is_empty());
    assert_no_plain_values(&env.root, &[&a.customer_no, &b.customer_no]);
    // 完全削除の後も同じ
    let s = env.store();
    s.status().unwrap();
    s.delete(&a.id, &a.customer_no).unwrap();
    assert_no_plain_values(&env.root, &[&a.customer_no, &b.customer_no]);
}

#[test]
fn a_full_disk_while_saving_keeps_the_last_save_and_leaves_no_partial_file() {
    let env = Env::new();
    let store = env.store();
    store.status().unwrap();
    let o = create(&store, 1);
    store.save(&o.id, &body(2), "本人").unwrap();
    let p = store.household_path_for_test(&o.id);
    let before = std::fs::read(&p).unwrap();
    store.set_fail_point(FailPoint::DiskFull);
    // 画面には「ディスクが一杯」と分かる符号で返る（ふつうの読み書きの失敗と分ける）
    assert_eq!(
        store.save(&o.id, &body(3), "本人").unwrap_err(),
        StoreError::DISK_FULL
    );
    // 今のファイルはそのまま・書きかけの一時ファイルは残らない（次の起動を待たない）
    assert_eq!(std::fs::read(&p).unwrap(), before);
    assert!(household_store::atomic::temp_files(&p).is_empty());
    // 空きができたら、同じ画面からそのまま保存し直せる（失敗した保存を「別の保存が先にあった」と取り違えない）
    store.set_fail_point(FailPoint::None);
    let saved = store.save(&o.id, &body(3), "本人").unwrap();
    assert_eq!(saved.generation, 3);
    let again = env.store();
    again.status().unwrap();
    assert_eq!(n_of(&again.open(&o.id).unwrap().body), 3);
    // 空きが無いまま閉じた（失敗のまま起動し直した）ときは、最後に保存できた内容で開ける
    again.set_fail_point(FailPoint::DiskFull);
    assert_eq!(
        again.save(&o.id, &body(4), "本人").unwrap_err(),
        StoreError::DISK_FULL
    );
    let after = env.store();
    after.status().unwrap();
    let r = after.open(&o.id).unwrap();
    assert_eq!(n_of(&r.body), 3);
    assert_eq!(r.generation, 3);
}

#[test]
fn wrong_recovery_keys_change_nothing_and_the_right_one_still_works() {
    let env = Env::new();
    let store = env.store();
    store.status().unwrap();
    let o = create(&store, 1);
    let key = store.recovery_key().unwrap().to_string();
    let office_id = env.office_id();
    // 別の PC（または OS の入れ直し）: 保管庫に事務所の鍵が無い
    env.secrets.delete(&office_id).unwrap();
    let pc = env.store();
    assert_eq!(pc.status().unwrap().state, StatusState::NeedsRecovery);
    let vault = std::fs::read(env.root.join("keys").join("vault.lpkv")).unwrap();
    // 入れ間違い: 1文字違い・別の事務所の復元キー・半分だけ・空・復元キーでない文字
    let mut typo: Vec<char> = key.chars().collect();
    let last = typo.len() - 1;
    typo[last] = if typo[last] == 'A' { 'B' } else { 'A' };
    let typo: String = typo.into_iter().collect();
    let other = recovery::encode(&crypto::random_key()).to_string();
    let half: String = key.chars().take(36).collect();
    for (input, code) in [
        (typo.as_str(), StoreError::RECOVERY_TYPO),
        (other.as_str(), StoreError::RECOVERY_MISMATCH),
        (half.as_str(), StoreError::RECOVERY_TYPO),
        ("", StoreError::RECOVERY_TYPO),
        ("https://example.com/", StoreError::RECOVERY_TYPO),
    ] {
        assert_eq!(
            pc.restore_with_recovery_key(input).unwrap_err(),
            code,
            "{input}"
        );
        // 保管庫に何も入れず、鍵置き場も書き換えず、世帯は開けないまま
        assert!(env.secrets.get(&office_id).unwrap().is_none(), "{input}");
        assert_eq!(
            std::fs::read(env.root.join("keys").join("vault.lpkv")).unwrap(),
            vault
        );
        assert_eq!(pc.open(&o.id).unwrap_err(), StoreError::NEEDS_RECOVERY);
    }
    // 何回間違えても締め出さない（復元キーは 256 ビットの鍵なので、当て推量では開かない）。正しいキーで戻る
    let st = pc.restore_with_recovery_key(&key).unwrap();
    assert_eq!(st.state, StatusState::Ready);
    assert_eq!(n_of(&pc.open(&o.id).unwrap().body), 1);
}

#[test]
fn deleting_and_making_again_with_the_same_number_does_not_bring_back_the_old_data() {
    let env = Env::new();
    let store = env.store();
    store.status().unwrap();
    let old = create(&store, 1);
    store.save(&old.id, &body(2), "本人").unwrap();
    let old_path = store.household_path_for_test(&old.id);
    let outside_copy = std::fs::read(&old_path).unwrap();
    store.delete(&old.id, &old.customer_no).unwrap();
    // 消した世帯は保存し直せない（開いていた画面の自動保存が、消したファイルを作り直さない）
    assert_eq!(
        store.save(&old.id, &body(3), "本人").unwrap_err(),
        StoreError::NOT_OPEN
    );
    assert!(!old_path.exists());
    // 同じお客さまを、同じ顧客番号で作り直す
    let new = create(&store, 5);
    assert_ne!(new.id, old.id, "新しい世帯は別の内部ID");
    let r = store.rename(&new.id, &old.customer_no).unwrap();
    assert_eq!(r.customer_no, old.customer_no);
    assert!(!r.duplicate, "消した世帯とは重ならない");
    assert_eq!(n_of(&store.open(&new.id).unwrap().body), 5);
    // 新しい世帯の鍵でも、古い世帯の写しは開けない（世帯ごとに別の鍵）
    assert!(!store.can_open_bytes_with_managed_keys(&new.id, &outside_copy));
    // 古い世帯ファイルの写しを（同期サービスの版の履歴などから）データフォルダに戻しても、一覧に戻らず開けない
    std::fs::write(&old_path, &outside_copy).unwrap();
    let s = env.store();
    s.status().unwrap();
    let list = s.list().unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].id, new.id);
    assert!(s.open(&old.id).is_err());
    assert_eq!(n_of(&s.open(&new.id).unwrap().body), 5);
    // 削除の記録は残る（30日後に「完全削除が終わった」と確認できる）
    assert_eq!(s.status().unwrap().deletions_pending, 1);
}

#[test]
fn deletion_also_removes_leftover_vault_temp_files() {
    let env = Env::new();
    let store = env.store();
    store.status().unwrap();
    let a = create(&store, 1);
    let b = create(&store, 2);
    // 前に鍵置き場を書く途中で止まった残り（中身はそのときの鍵置き場。a の鍵が入っている）
    let vault = env.root.join("keys").join("vault.lpkv");
    let leftover = env.root.join("keys").join("vault.lpkv.tmp-0123456789ab");
    std::fs::copy(&vault, &leftover).unwrap();
    store.delete(&a.id, &a.customer_no).unwrap();
    assert!(
        !leftover.exists(),
        "消した世帯の鍵が入った一時ファイルを残さない"
    );
    assert!(household_store::atomic::temp_files(&vault).is_empty());
    assert!(store.open(&b.id).is_ok(), "ほかの世帯は開ける");
}

// ---- 二重起動・一覧の欄の書き込みの失敗（0273） ----

#[test]
fn the_data_folder_is_used_by_one_app_at_a_time() {
    // 同じデータフォルダを開けるのは1つのアプリだけ（2つ目は印を取れない）。1つ目が閉じれば（印を放せば）また開ける
    let env = Env::new();
    let first = household_store::lock_data_folder(&env.root).unwrap();
    assert!(first.is_some());
    assert!(household_store::lock_data_folder(&env.root)
        .unwrap()
        .is_none());
    drop(first);
    assert!(household_store::lock_data_folder(&env.root)
        .unwrap()
        .is_some());
}

#[test]
fn two_apps_on_one_data_folder_keep_each_others_household_keys() {
    // 念のため（印を取れないファイルシステムなど）: ①で世帯 X を作る → X を知らない②で世帯を2つ作る → 起動し直しても X が開ける
    let env = Env::new();
    let one = env.store();
    one.status().unwrap();
    let two = env.store();
    two.status().unwrap();
    let x = create(&one, 1);
    let y = create(&two, 2);
    let z = create(&two, 3);
    // ①がもう1回書く（②の世帯を消さない）
    one.save(&x.id, &body(4), "本人").unwrap();
    drop(one);
    drop(two);
    let again = env.store();
    again.status().unwrap();
    for (h, n) in [(&x, 4), (&y, 2), (&z, 3)] {
        let o = again
            .open(&h.id)
            .expect("どの世帯も開ける（鍵が残っている）");
        assert_eq!(n_of(&o.body), n);
    }
    let mut listed: Vec<String> = again.list().unwrap().into_iter().map(|e| e.id).collect();
    listed.sort();
    let mut want = vec![x.id.clone(), y.id.clone(), z.id.clone()];
    want.sort();
    assert_eq!(listed, want);
}

#[test]
fn a_household_erased_in_the_other_app_does_not_come_back() {
    // 合わせるとき、ほかのアプリが完全削除した世帯の鍵は戻さない（削除の記録を見る）
    let env = Env::new();
    let one = env.store();
    one.status().unwrap();
    let x = create(&one, 1);
    let two = env.store();
    two.status().unwrap();
    two.delete(&x.id, &x.customer_no).unwrap();
    // ①は X を消したことを知らずに、別の世帯を作る
    let y = create(&one, 2);
    drop(one);
    drop(two);
    let again = env.store();
    again.status().unwrap();
    assert!(again.open(&y.id).is_ok());
    assert!(again.open(&x.id).is_err());
    assert!(
        !again.any_managed_vault_has_key(&x.id),
        "消した世帯の鍵は、どの鍵置き場にも戻らない"
    );
    assert!(!again.list().unwrap().iter().any(|e| e.id == x.id));
}

#[test]
fn a_failed_list_write_after_saving_does_not_turn_later_saves_into_conflicts() {
    // 世帯ファイルを差し替えた後で事務所データ（一覧の欄）を書けなくても、保存はできたことにし、次の保存で一覧も書き直す
    let env = Env::new();
    let s = env.store();
    s.status().unwrap();
    let h = create(&s, 1);
    s.set_list_fail_for_test(true);
    s.save(&h.id, &body(2), "本人・配偶者").unwrap();
    s.set_list_fail_for_test(false);
    s.save(&h.id, &body(3), "本人・配偶者・子1人")
        .expect("分岐にならない");
    let again = env.store();
    again.status().unwrap();
    assert_eq!(n_of(&again.open(&h.id).unwrap().body), 3);
    let e = again
        .list()
        .unwrap()
        .into_iter()
        .find(|e| e.id == h.id)
        .unwrap();
    assert_eq!(e.summary, "本人・配偶者・子1人");
}

#[test]
fn a_failed_list_write_while_creating_still_opens_the_new_household() {
    // 新しく作るときも同じ: 世帯ファイルを書いたら作れたことにし、開いた状態で保存できる。起動し直しても一覧にある
    let env = Env::new();
    let s = env.store();
    s.status().unwrap();
    s.set_list_fail_for_test(true);
    let h = create(&s, 1);
    s.set_list_fail_for_test(false);
    s.save(&h.id, &body(2), "本人").unwrap();
    assert!(s.list().unwrap().iter().any(|e| e.id == h.id));
    let again = env.store();
    again.status().unwrap();
    assert!(again.list().unwrap().iter().any(|e| e.id == h.id));
    assert_eq!(n_of(&again.open(&h.id).unwrap().body), 2);
}
