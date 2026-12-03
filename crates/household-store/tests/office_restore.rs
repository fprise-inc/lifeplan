// 事務所データを毎日のバックアップ（毎日の写し）から戻す試験（0279 の2）。保管庫はメモリの実装を使う（OS の保管庫に触れない）
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::Arc;

use household_store::{
    crypto, Clock, CreateRequest, MemorySecretStore, StatusState, Store, StoreError,
};

#[derive(Clone)]
struct TestClock(Arc<AtomicI64>);

impl TestClock {
    fn new() -> TestClock {
        // 2026-10-18 09:00:00Z
        TestClock(Arc::new(AtomicI64::new(1_792_281_600 + 9 * 3600)))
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
            root: std::env::temp_dir().join(format!("hs-restore-{}", crypto::new_uuid())),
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
    fn office(&self) -> PathBuf {
        self.root.join("office.lpod")
    }
    fn before_restore(&self) -> Vec<PathBuf> {
        let mut v: Vec<PathBuf> =
            std::fs::read_dir(self.root.join("backups").join("before-restore"))
                .map(|rd| rd.filter_map(|e| e.ok()).map(|e| e.path()).collect())
                .unwrap_or_default();
        v.sort();
        v
    }
}

impl Drop for Env {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn body(n: i64) -> String {
    serde_json::json!({
        "household": {"request": {"input": {"baseMonth": "2026-10", "household": {"members": [{"id": "m1", "kind": "self"}]}}}},
        "proposals": [{"id": "p1", "title": "B案", "n": n}],
        "workspace": {"band": ["p1"], "base": "current", "selected": "p1"},
        "display": {"metrics": ["takeHome"], "atAge": 90},
        "extDefinitions": {},
        "ext": {}
    })
    .to_string()
}

fn create(store: &Store, n: i64) -> household_store::Opened {
    store
        .create(CreateRequest {
            body: body(n),
            summary: "本人".into(),
        })
        .unwrap()
}

fn corrupt(p: &Path) {
    let mut b = std::fs::read(p).unwrap();
    let n = b.len();
    b[n - 5] ^= 0xff;
    std::fs::write(p, b).unwrap();
}

/// 事務所データが壊れたら起動のときに「事務所データが壊れている」と分かり、毎日の写しから戻せる。
/// 写しの後に作った世帯は一覧に戻り、写しの後に完全削除した世帯は戻らない。戻す前の（壊れた）事務所データは写しに残る
#[test]
fn broken_office_data_is_restored_from_a_daily_copy() {
    let env = Env::new();
    let store = env.store();
    store.status().unwrap();
    let a = create(&store, 1);
    let b = create(&store, 2);
    store
        .set_office_defaults(serde_json::json!({ "version": 7, "x": 1 }))
        .unwrap();
    // 次の日の写し（a・b・既定値 x=1）
    env.clock.advance_days(1);
    let store = env.store();
    store.status().unwrap();
    // 写しの後: 既定値を変え、c を作り、b を完全削除
    store
        .set_office_defaults(serde_json::json!({ "version": 7, "x": 2 }))
        .unwrap();
    let c = create(&store, 3);
    let b_no = store
        .list()
        .unwrap()
        .into_iter()
        .find(|e| e.id == b.id)
        .unwrap()
        .customer_no;
    store.delete(&b.id, &b_no).unwrap();
    drop(store);
    corrupt(&env.office());
    let broken = std::fs::read(env.office()).unwrap();

    // 起動すると「事務所データが壊れている」
    let store = env.store();
    assert_eq!(store.status().unwrap_err(), StoreError::OFFICE_DATA_CORRUPT);
    // 写しの一覧（新しい順）: 直前の保存・次の日の写し・最初の日の写し
    let list = store.office_backups().unwrap();
    let ids: Vec<&str> = list.iter().map(|x| x.id.as_str()).collect();
    assert_eq!(ids, ["previous", "2026-10-19", "2026-10-18"], "{list:?}");
    assert!(list.iter().all(|x| x.usable));
    assert_eq!(list[1].households, Some(2));
    // 確認画面の材料: 今は読めない（比較できない）・写しの後に作った世帯が1つ・完全削除した世帯が1つ
    let p = store.office_backup_preview("2026-10-19").unwrap();
    assert!(!p.current_readable);
    assert_eq!(p.households_added, 1);
    assert_eq!(p.households_deleted, 1);
    assert!(p.reverted.is_empty());
    // 戻す
    let st = store.restore_office_backup("2026-10-19").unwrap();
    assert_eq!(st.state, StatusState::Ready);
    let mut ids: Vec<String> = store.list().unwrap().into_iter().map(|e| e.id).collect();
    ids.sort();
    let mut want = vec![a.id.clone(), c.id.clone()];
    want.sort();
    assert_eq!(ids, want, "a と後から作った c。完全削除した b は戻らない");
    assert_eq!(
        store.office_defaults().unwrap(),
        serde_json::json!({ "version": 7, "x": 1 })
    );
    assert!(store.open(&c.id).is_ok());
    // 戻す前の（壊れた）事務所データは写しに残る
    let kept = env.before_restore();
    assert_eq!(kept.len(), 1);
    assert_eq!(std::fs::read(&kept[0]).unwrap(), broken);
    // 次に起動してもそのまま開ける
    let store = env.store();
    assert_eq!(store.status().unwrap().state, StatusState::Ready);
    assert_eq!(store.list().unwrap().len(), 2);
    // 一覧に「戻す前の状態」が出る（壊れていたので戻せない）。今は読めるので「直前の保存」は出さない
    let list = store.office_backups().unwrap();
    assert!(list.iter().all(|x| x.kind != "previous"));
    let before = list.iter().find(|x| x.kind == "beforeRestore").unwrap();
    assert!(!before.usable);
    assert_eq!(
        store.restore_office_backup(&before.id).unwrap_err(),
        StoreError::NO_BACKUP
    );
}

/// 今の事務所データが読めるときは、設定だけを写しの時点に戻し、設定でない記録（復元キーの保管・まだ世帯に入っていない
/// Web のヒアリングの依頼・次の番号）は今のまま残す。戻す前の状態の写しから、もう一度戻せる
#[test]
fn restoring_while_readable_reverts_settings_and_keeps_records() {
    let env = Env::new();
    let store = env.store();
    store.status().unwrap();
    create(&store, 1);
    store
        .set_office_defaults(serde_json::json!({ "version": 7, "x": 1 }))
        .unwrap();
    env.clock.advance_days(1);
    let store = env.store();
    store.status().unwrap();
    // 写しの後
    store
        .set_office_defaults(serde_json::json!({ "version": 7, "x": 2 }))
        .unwrap();
    store.set_ai_connector_enabled(true).unwrap();
    store.acknowledge_recovery().unwrap();
    store
        .set_office_hearing_requests(serde_json::json!({ "v": 1, "requests": [{ "entry": { "record": { "requestId": "R-7K3P9Q" } } }] }))
        .unwrap();
    let later = create(&store, 2);
    let p = store.office_backup_preview("2026-10-19").unwrap();
    assert!(p.current_readable);
    assert_eq!(p.households_added, 1);
    assert_eq!(p.households_deleted, 0);
    assert_eq!(p.reverted, ["defaults", "aiConnector"]);
    store.restore_office_backup("2026-10-19").unwrap();
    assert_eq!(
        store.office_defaults().unwrap(),
        serde_json::json!({ "version": 7, "x": 1 })
    );
    assert!(!store.ai_connector_enabled().unwrap(), "設定は写しの時点");
    assert!(
        store.status().unwrap().recovery_acknowledged,
        "記録は今のまま"
    );
    assert_eq!(
        store.office_hearing_requests().unwrap()["requests"][0]["entry"]["record"]["requestId"],
        "R-7K3P9Q"
    );
    assert!(store.list().unwrap().iter().any(|e| e.id == later.id));
    // 次の世帯は、写しの後に使った番号と重ならない
    let next = create(&store, 3);
    let nos: Vec<String> = store
        .list()
        .unwrap()
        .into_iter()
        .map(|e| e.customer_no)
        .collect();
    let mut uniq = nos.clone();
    uniq.sort();
    uniq.dedup();
    assert_eq!(uniq.len(), nos.len(), "{nos:?}");
    assert!(nos.contains(&next.customer_no));
    // 戻す前の状態に戻せる
    let before = store
        .office_backups()
        .unwrap()
        .into_iter()
        .find(|x| x.kind == "beforeRestore")
        .unwrap();
    assert!(before.usable);
    assert_eq!(
        store.office_backup_preview(&before.id).unwrap().reverted,
        ["defaults", "aiConnector"]
    );
    store.restore_office_backup(&before.id).unwrap();
    assert_eq!(
        store.office_defaults().unwrap(),
        serde_json::json!({ "version": 7, "x": 2 })
    );
    // 同じ秒に2回戻しても、戻す前の状態の写しはどちらも残る
    assert_eq!(env.before_restore().len(), 2);
}

/// 写しの名前はアプリが返した形だけを受け付ける（パスを指せない）。無い写し・新しい版のアプリが書いた写しは戻さない
#[test]
fn only_known_copies_can_be_restored() {
    let env = Env::new();
    let store = env.store();
    store.status().unwrap();
    for bad in [
        "../office.lpod",
        "2026-10-17",
        "before-../../x",
        "previous",
        "",
        "2026-10-18/../x",
    ] {
        assert_eq!(
            store.office_backup_preview(bad).unwrap_err(),
            StoreError::NO_BACKUP,
            "{bad}"
        );
        assert_eq!(
            store.restore_office_backup(bad).unwrap_err(),
            StoreError::NO_BACKUP,
            "{bad}"
        );
    }
    // 新しい版のアプリが書いた事務所データの写し
    store.write_office_version_for_test("0.99").unwrap();
    let copy = env
        .root
        .join("backups")
        .join("2026-10-18")
        .join("office.lpod");
    std::fs::copy(env.office(), &copy).unwrap();
    store
        .write_office_version_for_test(household_store::OFFICE_FORMAT_VERSION)
        .unwrap();
    let store = env.store();
    store.status().unwrap();
    let list = store.office_backups().unwrap();
    assert!(!list[0].usable);
    assert_eq!(
        store.restore_office_backup("2026-10-18").unwrap_err(),
        StoreError::OFFICE_DATA_TOO_NEW
    );
}

/// 戻す前に残した写しは30日で消える（毎日の写しと同じく、いつまでも残さない）
#[test]
fn copies_kept_before_restoring_expire_after_thirty_days() {
    let env = Env::new();
    let store = env.store();
    store.status().unwrap();
    store.restore_office_backup("2026-10-18").unwrap();
    assert_eq!(env.before_restore().len(), 1);
    env.clock.advance_days(29);
    env.store().status().unwrap();
    assert_eq!(env.before_restore().len(), 1, "29日後はまだ残る");
    env.clock.advance_days(1);
    env.store().status().unwrap();
    assert!(env.before_restore().is_empty(), "30日後には消える");
}
