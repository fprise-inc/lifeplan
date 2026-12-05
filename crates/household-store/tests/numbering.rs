// 顧客番号の区分と通し番号・見本の棚の試験（0033 の「テストで確かめること」）。
// 保管庫はメモリの実装を使う（OS の保管庫に触れない）。事務所での共有は、2つのデータフォルダと同じ共有フォルダで模す
use std::path::PathBuf;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::Arc;

use household_store::{
    crypto, CategoryEdit, CategoryMove, Clock, CreateOptions, CreateRequest, MemorySecretStore,
    SampleRequest, SerialMode, Store, StoreError,
};

#[derive(Clone)]
struct TestClock(Arc<AtomicI64>);

impl Clock for TestClock {
    fn now_unix(&self) -> i64 {
        self.0.fetch_add(1, Ordering::SeqCst)
    }
}

struct Base(PathBuf);

impl Base {
    fn new() -> Base {
        Base(std::env::temp_dir().join(format!("hs-numbering-{}", crypto::new_uuid())))
    }
    fn store(&self, name: &str) -> Store {
        Store::new(
            self.0.join(name),
            Arc::new(MemorySecretStore::default()),
            TestClock(Arc::new(AtomicI64::new(1_792_368_000))),
            "0.1.0-test",
        )
    }
}

impl Drop for Base {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn body() -> String {
    serde_json::json!({
        "household": {"request": {"input": {"baseMonth": "2026-10", "household": {"members": [{"id": "m1", "kind": "self"}]}}}},
        "proposals": [],
        "workspace": {"band": [], "base": "current", "selected": "current"},
        "extDefinitions": {},
        "ext": {}
    })
    .to_string()
}

fn req() -> CreateRequest {
    CreateRequest {
        body: body(),
        summary: "本人".into(),
    }
}

fn with(store: &Store, category: Option<&str>) -> household_store::Opened {
    store
        .create_with(
            req(),
            CreateOptions {
                category: category.map(str::to_owned),
                sample: None,
                ..Default::default()
            },
        )
        .unwrap()
}

fn sample(family: u8, age: u8, name: &str) -> SampleRequest {
    SampleRequest {
        family,
        age,
        name: name.into(),
        traits: vec!["共働き".into(), "会社員".into()],
        origin: None,
        group: None,
    }
}

fn sample_names(store: &Store) -> Vec<String> {
    store
        .list_samples()
        .unwrap()
        .into_iter()
        .map(|e| e.label.sample.unwrap().name)
        .collect()
}

fn edit(from: Option<&str>, code: &str, name: &str) -> CategoryEdit {
    CategoryEdit {
        from: from.map(str::to_owned),
        code: code.into(),
        name: name.into(),
    }
}

/// 「区分を使いますか？」に「使う」と答える（既定の A 顧問契約・B 単発相談・C 新規）
fn use_categories(store: &Store) {
    let r = store
        .set_categories(&[
            edit(None, "A", "顧問契約"),
            edit(None, "B", "単発相談"),
            edit(None, "C", "新規"),
        ])
        .unwrap();
    assert!(r.decided);
}

fn nos(store: &Store) -> Vec<String> {
    let mut v: Vec<String> = store
        .list()
        .unwrap()
        .into_iter()
        .map(|e| e.customer_no)
        .collect();
    v.sort();
    v
}

#[test]
fn first_choice_and_categories() {
    let base = Base::new();
    let s = base.store("pc");
    s.status().unwrap();
    // 区分は最初から入れない。まだ決めていない（画面が初めて世帯の一覧を使うときに1回だけ聞く）
    let st = s.categories().unwrap();
    assert!(st.categories.is_empty());
    assert!(!st.decided);
    // 「使う」: 既定の A・B・C。新しい世帯の既定は新規（C）
    use_categories(&s);
    let st = s.categories().unwrap();
    assert!(st.decided);
    assert_eq!(
        st.categories
            .iter()
            .map(|c| (c.code.as_str(), c.name.as_str()))
            .collect::<Vec<_>>(),
        [("A", "顧問契約"), ("B", "単発相談"), ("C", "新規")]
    );
    // 閉じて開き直しても聞き直さない
    s.forget_session();
    s.status().unwrap();
    assert!(s.categories().unwrap().decided);
}

#[test]
fn category_and_serial() {
    let base = Base::new();
    let s = base.store("pc");
    s.status().unwrap();
    use_categories(&s);
    let a = s.create(req()).unwrap();
    assert_eq!(a.customer_no, "C0001");
    assert_eq!(a.label.category.as_deref(), Some("C"));
    assert_eq!(a.label.serial, Some(1));
    let b = with(&s, Some("A"));
    assert_eq!(b.customer_no, "A0002", "通し番号は区分をまたいで1本");
    assert_eq!(
        s.create_with(
            req(),
            CreateOptions {
                category: Some("Z".into()),
                sample: None,
                ..Default::default()
            }
        )
        .err(),
        Some(StoreError::CATEGORY)
    );
    // 区分を変えると記号だけが変わる（C0001 → A0001）。通し番号はそのまま
    let r = s.set_category(&a.id, "A").unwrap();
    assert_eq!(r.customer_no, "A0001");
    assert_eq!(s.open(&a.id).unwrap().customer_no, "A0001");
    // 枝番（関係する世帯）と -C（法人と家計を並べる用途）
    let c = with(&s, None);
    assert_eq!(c.customer_no, "C0003");
    assert_eq!(s.rename(&c.id, "A1-1").unwrap().customer_no, "A0001-1");
    let r = s.set_category(&c.id, "B").unwrap();
    assert_eq!(r.customer_no, "B0001-1", "枝番も通し番号もそのまま");
    assert_eq!(s.rename(&c.id, "A0001-C").unwrap().customer_no, "A0001-C");
    // 同じ通し番号と枝番は重なりとして知らせる（止めない）
    let d = with(&s, None);
    let r = s.rename(&d.id, "B0001-C").unwrap();
    assert!(r.duplicate);
    // 一度振った通し番号は使い回さない（消しても次は先の番号）
    s.delete(&d.id, "B0001-C").unwrap();
    assert_eq!(with(&s, None).customer_no, "C0005");
    // FP が先の通し番号を入れたら、次はその先から
    let e = with(&s, None);
    assert_eq!(s.rename(&e.id, "C0042").unwrap().customer_no, "C0042");
    assert_eq!(with(&s, None).customer_no, "C0043");
    // 閉じて開き直しても残る
    s.forget_session();
    s.status().unwrap();
    let l = s.list().unwrap();
    let got = l.iter().find(|x| x.id == a.id).unwrap();
    assert_eq!(got.customer_no, "A0001");
    assert_eq!(got.label.serial, Some(1));
    assert_eq!(with(&s, Some("B")).customer_no, "B0044");
}

#[test]
fn without_categories() {
    let base = Base::new();
    let s = base.store("pc");
    s.status().unwrap();
    // 「使わない」: 区分なし。番号は通し番号だけ
    let r = s.set_categories(&[]).unwrap();
    assert!(r.decided);
    assert!(r.categories.is_empty());
    let a = s.create(req()).unwrap();
    assert_eq!(a.customer_no, "0001");
    assert_eq!(a.label.category, None);
    assert_eq!(a.label.serial, Some(1));
    let b = s.create(req()).unwrap();
    assert_eq!(b.customer_no, "0002");
    // 区分の指定はできない
    assert_eq!(with_err(&s, "C"), Some(StoreError::CATEGORY));
    // 数字だけの番号は区分なしの通し番号として読む（先の番号を入れたらその先から）。使い回さない
    assert_eq!(s.rename(&b.id, "42").unwrap().customer_no, "0042");
    s.delete(&b.id, "0042").unwrap();
    assert_eq!(s.create(req()).unwrap().customer_no, "0043");
    // 記号つき（今までの PC の接頭辞の番号）は自由な番号
    let c = s.create(req()).unwrap();
    assert_eq!(s.rename(&c.id, "A0001").unwrap().customer_no, "A0001");
    let e = s
        .list()
        .unwrap()
        .into_iter()
        .find(|x| x.id == c.id)
        .unwrap();
    assert_eq!(e.label.serial, None);
    // あとから「使う」にしても、それまでの番号は区分なしのまま（通し番号も変わらない）。1件ずつ区分を付けられる
    use_categories(&s);
    assert_eq!(s.open(&a.id).unwrap().customer_no, "0001");
    assert_eq!(s.set_category(&a.id, "A").unwrap().customer_no, "A0001");
    // 今までの番号の A0001（自由な番号）と区分 A の 1 番は、表示が同じでも別のもの（重なりとして知らせるだけ）
    let l = s.list().unwrap();
    assert_eq!(l.iter().find(|x| x.id == c.id).unwrap().label.serial, None);
    assert_eq!(with(&s, None).customer_no, "C0045");
    // 使っている区分があるうちは「使わない」に戻せない
    assert_eq!(
        s.set_categories(&[]).err(),
        Some(StoreError::CATEGORY_IN_USE)
    );
}

fn with_err(store: &Store, category: &str) -> Option<StoreError> {
    store
        .create_with(
            req(),
            CreateOptions {
                category: Some(category.into()),
                sample: None,
                ..Default::default()
            },
        )
        .err()
}

#[test]
fn free_numbers_are_kept() {
    let base = Base::new();
    let s = base.store("pc");
    s.status().unwrap();
    use_categories(&s);
    let a = with(&s, Some("A"));
    // 自分の番号体系の番号（区分の記号の形でない）は自由な番号として持つ。区分は残る
    let r = s.rename(&a.id, "K-2019-07").unwrap();
    assert_eq!(r.customer_no, "K-2019-07");
    let e = s
        .list()
        .unwrap()
        .into_iter()
        .find(|x| x.id == a.id)
        .unwrap();
    assert_eq!(e.label.category.as_deref(), Some("A"));
    assert_eq!(e.label.serial, None);
    // 自由な番号は区分を変えても付け替えない
    assert_eq!(s.set_category(&a.id, "B").unwrap().customer_no, "K-2019-07");
    // 今までの「PCの接頭辞＋連番」の番号（区分に無い記号）も自由な番号
    assert_eq!(s.rename(&a.id, "Z0001").unwrap().customer_no, "Z0001");
    // 一方向の移行: 区分の記号＋新しい通し番号を付ける
    let r = s.assign_serial(&a.id).unwrap();
    assert_eq!(r.customer_no, "B0002");
    // 既に体系の番号なら何もしない
    assert_eq!(s.assign_serial(&a.id).unwrap().customer_no, "B0002");
    // 書式の検査は今までどおり（お名前を入れない）
    assert_eq!(s.rename(&a.id, "山田").err(), Some(StoreError::CUSTOMER_NO));
}

#[test]
fn old_prefix_numbers_are_not_read_as_categories() {
    let base = Base::new();
    let s = base.store("pc");
    s.status().unwrap();
    // 今までの「PCの接頭辞＋連番」の番号 A0007 を持つ世帯を作る（区分に A が無いときに入れた番号＝自由な番号）
    s.set_categories(&[edit(None, "K", "顧問契約")]).unwrap();
    let old = with(&s, None);
    assert_eq!(s.rename(&old.id, "A0007").unwrap().customer_no, "A0007");
    // 区分に A が入っても、古い番号は区分 A の 7 番にはならない
    s.set_categories(&[
        edit(Some("K"), "K", "顧問契約"),
        edit(None, "A", "顧問契約2"),
        edit(None, "C", "新規"),
    ])
    .unwrap();
    let e = |s: &Store| {
        s.list()
            .unwrap()
            .into_iter()
            .find(|x| x.id == old.id)
            .unwrap()
    };
    assert_eq!(e(&s).customer_no, "A0007");
    assert_eq!(e(&s).label.serial, None);
    assert_eq!(e(&s).label.category.as_deref(), Some("K"));
    // 番号を変える欄で同じ番号をそのまま入れても、体系の番号に読み替えない
    let r = s.rename(&old.id, "A0007").unwrap();
    assert_eq!(r.customer_no, "A0007");
    assert_eq!(e(&s).label.serial, None);
    assert_eq!(e(&s).label.category.as_deref(), Some("K"));
    // 開き直しても自由な番号のまま
    s.forget_session();
    s.status().unwrap();
    assert_eq!(e(&s).label.serial, None);
    // 区分 A の新しい世帯は、古い番号と同じ表示の番号を飛ばす（通し番号は区分をまたいで1本）
    let n = with(&s, Some("A"));
    assert_eq!(n.customer_no, "A0002");
}

#[test]
fn category_settings() {
    let base = Base::new();
    let s = base.store("pc");
    s.status().unwrap();
    use_categories(&s);
    let a = with(&s, Some("C"));
    let b = with(&s, Some("A"));
    // 使っている区分は消せない
    assert_eq!(
        s.set_categories(&[edit(Some("A"), "A", "顧問契約")]).err(),
        Some(StoreError::CATEGORY_IN_USE)
    );
    // 記号を変える（C → MI）と、その区分の世帯の番号の記号も付け替える。使っていない B は消す。新しい区分を足す
    let cats = s
        .set_categories(&[
            edit(Some("A"), "A", "顧問契約"),
            edit(Some("C"), "MI", "新規"),
            edit(None, "S", "セミナー参加"),
        ])
        .unwrap();
    assert_eq!(cats.categories.len(), 3);
    assert_eq!(s.open(&a.id).unwrap().customer_no, "MI0001");
    assert_eq!(s.open(&b.id).unwrap().customer_no, "A0002");
    // 新規の区分（C）が無くなったら、新しい世帯の既定は最初の区分
    assert_eq!(s.create(req()).unwrap().customer_no, "A0003");
    assert_eq!(with(&s, Some("S")).customer_no, "S0004");
    s.forget_session();
    s.status().unwrap();
    assert_eq!(s.categories().unwrap(), cats);
}

#[test]
fn sample_shelf() {
    let base = Base::new();
    let s = base.store("pc");
    s.status().unwrap();
    use_categories(&s);
    let customer = s.create(req()).unwrap();
    // 見本は番号を持たない（表示の番号は空。0247 の1）。顧客の一覧には混ぜない
    let mk = |r: SampleRequest| {
        s.create_with(
            req(),
            CreateOptions {
                category: None,
                sample: Some(r),
                ..Default::default()
            },
        )
    };
    let x = mk(sample(3, 4, "夫婦と子・研修用")).unwrap();
    assert_eq!(x.customer_no, "");
    assert_eq!(x.label.serial, None);
    let info = x.label.sample.as_ref().unwrap();
    assert_eq!(
        (info.name.as_str(), info.family, info.age),
        ("夫婦と子・研修用", 3, 4)
    );
    assert!(info.origin.is_none() && !info.changed);
    mk(sample(3, 4, "二つ目")).unwrap();
    mk(sample(1, 2, "単身")).unwrap();
    assert_eq!(nos(&s), ["C0001"]);
    // 見本の棚は名前の順。表示の番号はどれも空
    assert_eq!(sample_names(&s), ["二つ目", "単身", "夫婦と子・研修用"]);
    assert!(s
        .list_samples()
        .unwrap()
        .iter()
        .all(|e| e.customer_no.is_empty()));
    // 同じ名前の見本は作れない（前後の空白・NFC の違いも同じとみなす）
    assert_eq!(
        mk(sample(2, 3, "単身")).err(),
        Some(StoreError::SAMPLE_NAME)
    );
    assert_eq!(mk(sample(2, 3, "か\u{3099}")).map(|_| ()), Ok(()));
    assert_eq!(mk(sample(2, 3, "が")).err(), Some(StoreError::SAMPLE_NAME));
    // アプリのセットの見本の名前（画面が渡す使えない名前）とも重ならない
    let reserved = vec!["会社員の夫婦と子2人・40代".to_owned()];
    assert_eq!(
        s.create_with(
            req(),
            CreateOptions {
                sample: Some(sample(3, 4, "会社員の夫婦と子2人・40代")),
                reserved_names: reserved.clone(),
                ..Default::default()
            },
        )
        .err(),
        Some(StoreError::SAMPLE_NAME)
    );
    // 見本の番号・区分は変えない
    assert_eq!(s.rename(&x.id, "A0001").err(), Some(StoreError::SAMPLE));
    assert_eq!(s.set_category(&x.id, "A").err(), Some(StoreError::SAMPLE));
    assert_eq!(s.assign_serial(&x.id).err(), Some(StoreError::SAMPLE));
    // 名前・項目・家族の形・年代を直せる（0247 の1）。自分の名前はそのまま使える。ほかの見本・使えない名前とは重ならない
    s.update_sample(
        &x.id,
        "夫婦と子・片働き",
        &["片働き".to_owned()],
        3,
        5,
        &reserved,
    )
    .unwrap();
    s.update_sample(
        &x.id,
        "夫婦と子・片働き",
        &["片働き".to_owned()],
        3,
        5,
        &reserved,
    )
    .unwrap();
    let e = s
        .list_samples()
        .unwrap()
        .into_iter()
        .find(|e| e.id == x.id)
        .unwrap();
    let info = e.label.sample.unwrap();
    assert_eq!(info.traits, ["片働き"]);
    assert_eq!((info.family, info.age), (3, 5));
    assert_eq!(
        s.update_sample(&x.id, "単身", &[], 3, 5, &[]).err(),
        Some(StoreError::SAMPLE_NAME)
    );
    assert_eq!(
        s.update_sample(&x.id, "会社員の夫婦と子2人・40代", &[], 3, 5, &reserved)
            .err(),
        Some(StoreError::SAMPLE_NAME)
    );
    assert_eq!(
        s.update_sample(&x.id, "x", &[], 6, 4, &[]).err(),
        Some(StoreError::SAMPLE)
    );
    assert_eq!(
        s.update_sample(&customer.id, "x", &[], 3, 4, &[]).err(),
        Some(StoreError::SAMPLE)
    );
    // 自分の世帯を見本に登録する: 顧客番号が外れ、番号は付かない。外れた通し番号は使い回さない
    let r = s
        .make_sample(&customer.id, &sample(3, 4, "研修の世帯"), &reserved)
        .unwrap();
    assert_eq!(r.customer_no, "");
    assert!(nos(&s).is_empty());
    assert_eq!(s.create(req()).unwrap().customer_no, "C0002");
    assert_eq!(
        s.make_sample(&customer.id, &sample(3, 4, "二度目"), &[])
            .err(),
        Some(StoreError::SAMPLE)
    );
    let c2 = s.create(req()).unwrap();
    assert_eq!(
        s.make_sample(&c2.id, &sample(3, 4, "研修の世帯"), &[])
            .err(),
        Some(StoreError::SAMPLE_NAME)
    );
    assert_eq!(nos(&s).len(), 2, "名前が重なったら顧客のまま");
    // 見本の指定の検査
    for bad in [sample(6, 4, "x"), sample(3, 1, "x"), sample(3, 4, "")] {
        assert_eq!(mk(bad).err(), Some(StoreError::SAMPLE));
    }
    // 消すときの確認は見本の名前（違う名前・前の見本番号・空では消えない）
    for wrong in ["単身", "3-4-10", "", "  "] {
        assert_eq!(
            s.delete(&x.id, wrong).err(),
            Some(StoreError::CONFIRM),
            "{wrong:?}"
        );
    }
    s.delete(&x.id, " 夫婦と子・片働き ").unwrap();
    assert!(!sample_names(&s).contains(&"夫婦と子・片働き".to_owned()));
    // 消した見本の名前は、また使える
    mk(sample(3, 4, "夫婦と子・片働き")).unwrap();
    // 顧客の世帯は今までどおり顧客番号で確かめる（空では消えない）
    assert_eq!(s.delete(&c2.id, "").err(), Some(StoreError::CONFIRM));
    assert_eq!(
        s.delete(&c2.id, "夫婦と子・片働き").err(),
        Some(StoreError::CONFIRM)
    );
    s.delete(&c2.id, &c2.customer_no).unwrap();
}

#[test]
fn office_wide_serials_categories_and_samples() {
    let base = Base::new();
    let folder = base.0.join("共有フォルダ");
    std::fs::create_dir_all(&folder).unwrap();
    let a = base.store("a");
    let b = base.store("b");
    a.status().unwrap();
    use_categories(&a);
    // 共有を始める前の世帯（番号の中身つき）は、共有フォルダへ移っても番号の中身を持ち越す
    let before = with(&a, Some("A"));
    assert_eq!(before.customer_no, "A0001");
    // 共有を始める前の見本も、見本の中身ごと共有フォルダへ移る
    let local = a
        .create_with(
            req(),
            CreateOptions {
                sample: Some(sample(5, 7, "前からの見本")),
                ..Default::default()
            },
        )
        .unwrap();
    a.office_start(&folder, "担当A", true, &[]).unwrap();
    a.acknowledge_recovery().unwrap();
    b.status().unwrap();
    let st = b.office_join(&folder, "担当B", true, &[]).unwrap();
    let fp = st.my_fingerprint.unwrap();
    let rq = a.office_status().unwrap().requests;
    a.office_approve(&rq[0].request_id, &fp).unwrap();
    assert_eq!(b.office_status().unwrap().state, "member");
    let moved = a.list().unwrap();
    assert_eq!(moved.len(), 1);
    assert_eq!(moved[0].label.category.as_deref(), Some("A"));
    let shelf = b.list_samples().unwrap();
    assert_eq!(shelf.len(), 1);
    assert_eq!(shelf[0].id, local.id);
    assert_eq!(shelf[0].customer_no, "");
    let info = shelf[0].label.sample.as_ref().unwrap();
    assert_eq!(
        (info.name.as_str(), info.family, info.age),
        ("前からの見本", 5, 7)
    );
    // 事務所の名簿に区分があるので、加わった PC には聞かない
    assert!(b.categories().unwrap().decided);
    // 通し番号は事務所全体で1本（B の PC の次の番号は 1 だが、共有フォルダの番号の先から振る）
    let x = b.create(req()).unwrap();
    assert_eq!(x.customer_no, "C0002");
    let y = a.create(req()).unwrap();
    assert_eq!(y.customer_no, "C0003");
    // 区分の設定は名簿に書き、事務所の全員が同じ区分を使う
    a.set_categories(&[
        edit(Some("A"), "K", "顧問契約"),
        edit(Some("B"), "B", "単発相談"),
        edit(Some("C"), "C", "新規"),
    ])
    .unwrap();
    assert_eq!(b.categories().unwrap().categories[0].code, "K");
    let l = b.list().unwrap();
    assert_eq!(
        l.iter().find(|e| e.id == before.id).unwrap().customer_no,
        "K0001"
    );
    assert_eq!(b.set_category(&x.id, "K").unwrap().customer_no, "K0002");
    // 見本の棚も事務所で1つ（名前の重なりも事務所全体で確かめる）
    let s1 = a
        .create_with(
            req(),
            CreateOptions {
                category: None,
                sample: Some(sample(2, 3, "夫婦のみ")),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(s1.customer_no, "");
    assert_eq!(
        b.create_with(
            req(),
            CreateOptions {
                sample: Some(sample(2, 3, "夫婦のみ")),
                ..Default::default()
            },
        )
        .err(),
        Some(StoreError::SAMPLE_NAME)
    );
    b.create_with(
        req(),
        CreateOptions {
            category: None,
            sample: Some(sample(2, 3, "夫婦のみ・二つ目")),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(a.list_samples().unwrap().len(), 3);
    assert!(b.list().unwrap().iter().all(|e| e.label.sample.is_none()));
    // 見本の名前を直すと、ほかの PC の棚にも出る。完全削除の確かめは名前
    b.update_sample(&s1.id, "夫婦のみ・直した", &[], 2, 4, &[])
        .unwrap();
    assert!(sample_names(&a).contains(&"夫婦のみ・直した".to_owned()));
    assert_eq!(a.delete(&s1.id, "").err(), Some(StoreError::CONFIRM));
    assert_eq!(
        a.delete(&s1.id, "夫婦のみ").err(),
        Some(StoreError::CONFIRM)
    );
    a.delete(&s1.id, "夫婦のみ・直した").unwrap();
    assert_eq!(b.list_samples().unwrap().len(), 2);
}

#[test]
fn office_decides_once() {
    let base = Base::new();
    let folder = base.0.join("共有フォルダ");
    std::fs::create_dir_all(&folder).unwrap();
    let a = base.store("a");
    let b = base.store("b");
    a.status().unwrap();
    // まだ決めていない PC が共有を始めると、名簿に区分を書かない（事務所で1回決める）
    a.office_start(&folder, "担当A", true, &[]).unwrap();
    a.acknowledge_recovery().unwrap();
    b.status().unwrap();
    let st = b.office_join(&folder, "担当B", true, &[]).unwrap();
    let fp = st.my_fingerprint.unwrap();
    let rq = a.office_status().unwrap().requests;
    a.office_approve(&rq[0].request_id, &fp).unwrap();
    assert_eq!(b.office_status().unwrap().state, "member");
    assert!(!a.categories().unwrap().decided);
    assert!(!b.categories().unwrap().decided);
    // B が「使わない」と答えると、事務所の全員が区分なし（A には聞かない）
    b.set_categories(&[]).unwrap();
    let st = a.categories().unwrap();
    assert!(st.decided);
    assert!(st.categories.is_empty());
    assert_eq!(a.create(req()).unwrap().customer_no, "0001");
    assert_eq!(b.create(req()).unwrap().customer_no, "0002");
}

/// 架空の世帯の印: アプリ本体が作るときだけ付き、一覧と開いた世帯に出る。番号を変えても残り、外すのは一方向（お客さまの世帯にする）だけ。
/// 見本に登録すると印は外れる（見本は今までどおり）。事務所で共有しているときも、世帯の札に載る
#[test]
fn fictional_mark_is_set_by_the_app_and_only_removed() {
    let base = Base::new();
    let s = base.store("pc");
    s.status().unwrap();
    use_categories(&s);
    let f = s
        .create_with(
            req(),
            CreateOptions {
                fictional: true,
                ..Default::default()
            },
        )
        .unwrap();
    assert!(f.label.fictional);
    assert_eq!(f.customer_no, "C0001", "番号の付け方はお客さまの世帯と同じ");
    let c = s.create(req()).unwrap();
    assert!(!c.label.fictional);
    let listed = |id: &str| s.list().unwrap().into_iter().find(|e| e.id == id).unwrap();
    assert!(listed(&f.id).label.fictional);
    assert!(!listed(&c.id).label.fictional);
    // 一覧の欄に出る（画面に返す形）。印の無い世帯には欄が無い
    let json = serde_json::to_value(listed(&f.id)).unwrap();
    assert_eq!(json["fictional"], true);
    assert!(serde_json::to_value(listed(&c.id))
        .unwrap()
        .get("fictional")
        .is_none());
    assert!(s.open(&f.id).unwrap().label.fictional, "開いた世帯にも出る");
    // 番号を変える・区分を変える・自由な番号に通し番号を付けても印は残る
    s.rename(&f.id, "A0042").unwrap();
    assert!(listed(&f.id).label.fictional);
    s.rename(&f.id, "seminar-1").unwrap();
    assert!(listed(&f.id).label.fictional);
    s.assign_serial(&f.id).unwrap();
    assert!(listed(&f.id).label.fictional);
    s.set_category(&f.id, "B").unwrap();
    assert!(listed(&f.id).label.fictional);
    // 閉じて開き直しても残る（事務所データに書いてある）
    s.forget_session();
    s.status().unwrap();
    assert!(listed(&f.id).label.fictional);
    // お客さまの世帯にする（一方向）。印の無い世帯では何もしない
    assert!(!s.make_client(&c.id).unwrap());
    assert!(s.make_client(&f.id).unwrap());
    assert!(!listed(&f.id).label.fictional);
    assert!(!s.make_client(&f.id).unwrap());
    // 見本に登録すると印は外れる
    let g = s
        .create_with(
            req(),
            CreateOptions {
                fictional: true,
                ..Default::default()
            },
        )
        .unwrap();
    s.make_sample(&g.id, &sample(1, 3, "単身"), &[]).unwrap();
    let shelf = s.list_samples().unwrap();
    assert!(shelf.iter().all(|e| !e.label.fictional));
    // 見本として作るときは付けない
    let h = s
        .create_with(
            req(),
            CreateOptions {
                sample: Some(sample(1, 3, "単身・二つ目")),
                fictional: true,
                ..Default::default()
            },
        )
        .unwrap();
    assert!(!h.label.fictional);
}

/// 事務所で共有しているとき、架空の印は世帯の札に載り、ほかの PC の一覧にも出る
#[test]
fn fictional_mark_travels_on_the_shared_card() {
    let base = Base::new();
    let folder = base.0.join("共有フォルダ");
    std::fs::create_dir_all(&folder).unwrap();
    let a = base.store("a");
    let b = base.store("b");
    a.status().unwrap();
    use_categories(&a);
    a.office_start(&folder, "担当A", true, &[]).unwrap();
    a.acknowledge_recovery().unwrap();
    b.status().unwrap();
    let st = b.office_join(&folder, "担当B", true, &[]).unwrap();
    let fp = st.my_fingerprint.unwrap();
    let rq = a.office_status().unwrap().requests;
    a.office_approve(&rq[0].request_id, &fp).unwrap();
    assert_eq!(b.office_status().unwrap().state, "member");
    let f = a
        .create_with(
            req(),
            CreateOptions {
                fictional: true,
                ..Default::default()
            },
        )
        .unwrap();
    let on_b = |id: &str| b.list().unwrap().into_iter().find(|e| e.id == id).unwrap();
    assert!(on_b(&f.id).label.fictional);
    assert!(b.make_client(&f.id).unwrap());
    assert!(!a.list().unwrap().iter().any(|e| e.label.fictional));
}

// ---- 区分ごとの通し番号（0284） ----

fn abc() -> Vec<CategoryEdit> {
    vec![
        edit(None, "A", "顧問契約"),
        edit(None, "B", "単発相談"),
        edit(None, "C", "新規"),
    ]
}

/// 今の区分のまま、振り方だけを変える
fn keep(store: &Store) -> Vec<CategoryEdit> {
    store
        .categories()
        .unwrap()
        .categories
        .into_iter()
        .map(|c| edit(Some(&c.code), &c.code, &c.name))
        .collect()
}

fn entry(store: &Store, id: &str) -> household_store::HouseholdEntry {
    store
        .list()
        .unwrap()
        .into_iter()
        .find(|e| e.id == id)
        .unwrap()
}

#[test]
fn per_category_serials() {
    let base = Base::new();
    let s = base.store("pc");
    s.status().unwrap();
    // 区分を使わない形には区分ごとは選べない
    assert_eq!(
        s.set_categories_with(&[], Some(SerialMode::PerCategory))
            .err(),
        Some(StoreError::CATEGORY)
    );
    assert!(!s.categories().unwrap().decided);
    // 初めの「区分を使いますか？」で、区分ごとに1から振る形を選ぶ
    let st = s
        .set_categories_with(&abc(), Some(SerialMode::PerCategory))
        .unwrap();
    assert_eq!(st.serial_mode, SerialMode::PerCategory);
    let a1 = with(&s, Some("A"));
    let a2 = with(&s, Some("A"));
    let c1 = with(&s, None);
    let b1 = with(&s, Some("B"));
    assert_eq!(
        [&a1, &a2, &c1, &b1].map(|o| o.customer_no.as_str()),
        ["A0001", "A0002", "C0001", "B0001"]
    );
    // 区分の設定は振り方と、各区分の次の番号（確定しない）を返す
    let st = s.categories().unwrap();
    assert_eq!(st.serial_mode, SerialMode::PerCategory);
    assert_eq!(st.next_numbers["A"], "A0003");
    assert_eq!(st.next_numbers["B"], "B0002");
    assert_eq!(st.next_numbers["C"], "C0002");
    // 消した番号は使い回さない（区分ごとに同じ）
    s.delete(&a2.id, "A0002").unwrap();
    assert_eq!(with(&s, Some("A")).customer_no, "A0003");
    // 手で先の番号を入れたら、その区分だけその先から
    assert_eq!(s.rename(&c1.id, "C42").unwrap().customer_no, "C0042");
    assert_eq!(with(&s, Some("C")).customer_no, "C0043");
    assert_eq!(with(&s, Some("B")).customer_no, "B0002");
    // A0001 と C0001 は別の番号（同じ番号の知らせを出さない）。同じ区分の同じ番号は知らせる
    let r = s.rename(&b1.id, "C1").unwrap();
    assert!(!r.duplicate);
    let r = s.rename(&b1.id, "A1").unwrap();
    assert!(r.duplicate);
}

#[test]
fn changing_category_renumbers_and_keeps_former_numbers() {
    let base = Base::new();
    let s = base.store("pc");
    s.status().unwrap();
    s.set_categories_with(&abc(), Some(SerialMode::PerCategory))
        .unwrap();
    for _ in 0..14 {
        with(&s, Some("A"));
    }
    let x = with(&s, Some("C"));
    s.rename(&x.id, "C0042").unwrap();
    // 確定前に新しい番号を見せる
    assert_eq!(s.categories().unwrap().next_numbers["A"], "A0015");
    // 区分を変えると、新しい区分の次の番号を振り直し、前の番号を残す
    let r = s.set_category(&x.id, "A").unwrap();
    assert_eq!(r.customer_no, "A0015");
    let e = entry(&s, &x.id);
    assert_eq!(e.label.category.as_deref(), Some("A"));
    assert_eq!(e.label.serial, Some(15));
    assert_eq!(e.label.former_nos, ["C0042"]);
    // 同じ区分を選んでも番号は変わらない
    assert_eq!(s.set_category(&x.id, "A").unwrap().customer_no, "A0015");
    assert_eq!(entry(&s, &x.id).label.former_nos, ["C0042"]);
    // 戻すときは元の番号ではなく新しい番号。前の番号の並びに両方残り、重ならない
    let r = s.set_category(&x.id, "C").unwrap();
    assert_eq!(r.customer_no, "C0043");
    assert_eq!(entry(&s, &x.id).label.former_nos, ["C0042", "A0015"]);
    // 前の番号は使い回さない（C0042 も A0015 も、ほかの世帯に振らない）
    assert_eq!(with(&s, Some("A")).customer_no, "A0016");
    assert_eq!(with(&s, Some("C")).customer_no, "C0044");
    // もう一度 A へ: A0017。A0015 は前の番号の並びの後ろへ（同じ番号は1つ）
    s.set_category(&x.id, "A").unwrap();
    s.set_category(&x.id, "C").unwrap();
    let e = entry(&s, &x.id);
    assert_eq!(e.customer_no, "C0045");
    assert_eq!(e.label.former_nos, ["C0042", "A0015", "C0043", "A0017"]);
    // 枝番の世帯は、新しい番号に枝番を付けない（前の番号には残る）
    let y = with(&s, Some("C"));
    s.rename(&y.id, "C0042-1").unwrap();
    let r = s.set_category(&y.id, "B").unwrap();
    assert_eq!(r.customer_no, "B0001");
    assert_eq!(entry(&s, &y.id).label.former_nos, ["C0042-1"]);
    // 自由な番号は番号を変えない（区分だけを持つ）
    let z = with(&s, Some("C"));
    s.rename(&z.id, "K-2019-42").unwrap();
    assert_eq!(s.set_category(&z.id, "A").unwrap().customer_no, "K-2019-42");
    assert!(entry(&s, &z.id).label.former_nos.is_empty());
    // 通し番号を付けると、その区分の次の番号
    assert_eq!(s.assign_serial(&z.id).unwrap().customer_no, "A0018");
    // 前の番号の並びは番号を変えても残る（顧客番号を変える・通し番号を付けるでは足さない）
    s.rename(&x.id, "C0099").unwrap();
    assert_eq!(entry(&s, &x.id).label.former_nos.len(), 4);
}

#[test]
fn shared_mode_still_changes_only_the_code() {
    let base = Base::new();
    let s = base.store("pc");
    s.status().unwrap();
    use_categories(&s);
    assert_eq!(s.categories().unwrap().serial_mode, SerialMode::Shared);
    assert!(s.categories().unwrap().next_numbers.is_empty());
    let x = with(&s, Some("C"));
    let r = s.set_category(&x.id, "A").unwrap();
    assert_eq!(r.customer_no, "A0001");
    assert!(entry(&s, &x.id).label.former_nos.is_empty());
}

#[test]
fn switching_serial_mode_keeps_numbers() {
    let base = Base::new();
    let s = base.store("pc");
    s.status().unwrap();
    use_categories(&s);
    // 区分をまたいで1本: C0001 A0002 C0003（C0003 は消す）
    let c1 = with(&s, Some("C"));
    let a2 = with(&s, Some("A"));
    let c3 = with(&s, Some("C"));
    s.delete(&c3.id, "C0003").unwrap();
    // 区分ごとに切り替えても、付いた番号は変えない。各区分の次の番号は、その区分で使った一番大きい番号の次（消した番号も数える。
    // 使っていなければ 1）
    let st = s
        .set_categories_with(&keep(&s), Some(SerialMode::PerCategory))
        .unwrap();
    assert_eq!(st.serial_mode, SerialMode::PerCategory);
    assert_eq!(nos(&s), ["A0002", "C0001"]);
    assert_eq!(st.next_numbers["A"], "A0003");
    assert_eq!(st.next_numbers["B"], "B0001");
    assert_eq!(st.next_numbers["C"], "C0004");
    assert_eq!(with(&s, Some("B")).customer_no, "B0001");
    assert_eq!(with(&s, Some("A")).customer_no, "A0003");
    // 区分を変えて前の番号を作る（C0001 → A0004）
    assert_eq!(s.set_category(&c1.id, "A").unwrap().customer_no, "A0004");
    // 区分をまたいで1本に戻しても付け替えない。次は全体で使った一番大きい番号の次
    s.set_categories_with(&keep(&s), Some(SerialMode::Shared))
        .unwrap();
    assert_eq!(nos(&s), ["A0002", "A0003", "A0004", "B0001"]);
    assert_eq!(with(&s, Some("C")).customer_no, "C0005");
    // 前の番号はそのまま探せる（一覧の欄に残る）
    assert_eq!(entry(&s, &c1.id).label.former_nos, ["C0001"]);
    // 振り方を書かない（None）と今のまま
    let st = s.set_categories(&keep(&s)).unwrap();
    assert_eq!(st.serial_mode, SerialMode::Shared);
    let _ = a2;
}

#[test]
fn renaming_a_code_carries_its_next_number() {
    let base = Base::new();
    let s = base.store("pc");
    s.status().unwrap();
    s.set_categories_with(&abc(), Some(SerialMode::PerCategory))
        .unwrap();
    with(&s, Some("A"));
    let a2 = with(&s, Some("A"));
    s.delete(&a2.id, "A0002").unwrap();
    // A を K に付け替えると、K は A の次の番号を引き継ぐ（消した A0002 も使い回さない）
    s.set_categories(&[
        edit(Some("A"), "K", "顧問契約"),
        edit(Some("B"), "B", "単発相談"),
        edit(Some("C"), "C", "新規"),
    ])
    .unwrap();
    assert_eq!(nos(&s), ["K0001"]);
    assert_eq!(with(&s, Some("K")).customer_no, "K0003");
    // 区分をすべて消す（使わない形）と、区分をまたいで1本に戻る
    let base2 = Base::new();
    let t = base2.store("pc");
    t.status().unwrap();
    t.set_categories_with(&abc(), Some(SerialMode::PerCategory))
        .unwrap();
    let st = t.set_categories(&[]).unwrap();
    assert_eq!(st.serial_mode, SerialMode::Shared);
    assert_eq!(t.create(req()).unwrap().customer_no, "0001");
}

#[test]
fn office_shares_serial_mode_and_former_numbers() {
    let base = Base::new();
    let folder = base.0.join("共有フォルダ");
    std::fs::create_dir_all(&folder).unwrap();
    let a = base.store("a");
    let b = base.store("b");
    a.status().unwrap();
    a.set_categories_with(&abc(), Some(SerialMode::PerCategory))
        .unwrap();
    let before = with(&a, Some("C"));
    assert_eq!(before.customer_no, "C0001");
    a.office_start(&folder, "担当A", true, &[]).unwrap();
    a.acknowledge_recovery().unwrap();
    b.status().unwrap();
    let st = b.office_join(&folder, "担当B", true, &[]).unwrap();
    let fp = st.my_fingerprint.unwrap();
    let rq = a.office_status().unwrap().requests;
    a.office_approve(&rq[0].request_id, &fp).unwrap();
    assert_eq!(b.office_status().unwrap().state, "member");
    // 振り方は名簿にあり、加わった PC も区分ごと（B の PC は区分をまたいで1本のまま決めていなかった）
    assert_eq!(b.categories().unwrap().serial_mode, SerialMode::PerCategory);
    // 区分ごとの次の番号は事務所全体で1つ
    assert_eq!(b.create(req()).unwrap().customer_no, "C0002");
    assert_eq!(with(&a, Some("A")).customer_no, "A0001");
    assert_eq!(with(&b, Some("A")).customer_no, "A0002");
    // 振った後すぐ消した番号も、名簿の次の番号でほかの PC が使い回さない
    let gone = with(&b, Some("B"));
    assert_eq!(gone.customer_no, "B0001");
    b.delete(&gone.id, "B0001").unwrap();
    assert_eq!(with(&a, Some("B")).customer_no, "B0002");
    // 区分を変えた前の番号は一覧の欄のファイルに載り、ほかの PC の一覧にも出る
    assert_eq!(
        b.set_category(&before.id, "A").unwrap().customer_no,
        "A0003"
    );
    assert_eq!(entry(&a, &before.id).label.former_nos, ["C0001"]);
    // 振り方を変えると名簿に書き、事務所の全員が同じ振り方になる（付いた番号は変えない）
    b.set_categories_with(&keep(&b), Some(SerialMode::Shared))
        .unwrap();
    assert_eq!(a.categories().unwrap().serial_mode, SerialMode::Shared);
    assert_eq!(with(&a, Some("C")).customer_no, "C0004");
}

// ---- 世帯が使っている区分を消す（移し先を選んで、まとめて移してから消す。0284 の追記 2026-12-05） ----

fn mv(from: &str, to: Option<&str>, count: u32) -> CategoryMove {
    CategoryMove {
        from: from.into(),
        to: to.map(str::to_owned),
        count,
    }
}

fn ab() -> Vec<CategoryEdit> {
    vec![
        edit(Some("A"), "A", "顧問契約"),
        edit(Some("B"), "B", "単発相談"),
    ]
}

fn cats(store: &Store) -> Vec<String> {
    store
        .categories()
        .unwrap()
        .categories
        .into_iter()
        .map(|c| c.code)
        .collect()
}

#[test]
fn removing_a_used_category_moves_its_households_per_category() {
    let base = Base::new();
    let s = base.store("pc");
    s.status().unwrap();
    s.set_categories_with(&abc(), Some(SerialMode::PerCategory))
        .unwrap();
    with(&s, Some("A"));
    with(&s, Some("A"));
    let c1 = with(&s, Some("C"));
    let c2 = with(&s, Some("C"));
    let free = with(&s, Some("C"));
    s.rename(&free.id, "K-2019-42").unwrap();
    let before = nos(&s);
    // 移し先を渡さなければ今まで通り消せない
    assert_eq!(
        s.set_categories(&ab()).err(),
        Some(StoreError::CATEGORY_IN_USE)
    );
    // 確認画面で見せた数が今の数と違えば（古い一覧・ほかの PC が足した）何も変えずに止める
    assert_eq!(
        s.set_categories_moving(&ab(), None, &[mv("C", Some("A"), 2)], false)
            .err(),
        Some(StoreError::CATEGORY_CHANGED)
    );
    // 移し先は残る区分だけ（消す区分そのもの・知らない区分・区分なしは選べない）。消さない区分は移せない
    for bad in [
        mv("C", Some("C"), 3),
        mv("C", Some("Z"), 3),
        mv("C", None, 3),
        mv("A", Some("B"), 2),
    ] {
        assert_eq!(
            s.set_categories_moving(&ab(), None, std::slice::from_ref(&bad), false)
                .err(),
            Some(StoreError::CATEGORY),
            "{bad:?}"
        );
    }
    assert_eq!(nos(&s), before);
    assert_eq!(cats(&s), ["A", "B", "C"]);
    // 見込み: 何も変えずに番号の変わり方を返す（区分ごとなので移し先の次の番号。自由な番号はそのまま）
    let p = s
        .set_categories_moving(&ab(), None, &[mv("C", Some("A"), 3)], true)
        .unwrap();
    let shown: Vec<(String, String)> = p
        .moved
        .iter()
        .map(|m| (m.from_no.clone(), m.to_no.clone()))
        .collect();
    assert_eq!(
        shown,
        [
            ("C0001".to_owned(), "A0003".to_owned()),
            ("C0002".to_owned(), "A0004".to_owned()),
            ("K-2019-42".to_owned(), "K-2019-42".to_owned()),
        ]
    );
    assert!(p.moved.iter().all(|m| m.category == "C"));
    assert_eq!(nos(&s), before);
    assert_eq!(cats(&s), ["A", "B", "C"]);
    // 保存すると、世帯を移してから区分を消す（見込みと同じ番号）
    let st = s
        .set_categories_moving(&ab(), None, &[mv("C", Some("A"), 3)], false)
        .unwrap();
    assert_eq!(st.moved, p.moved);
    assert_eq!(cats(&s), ["A", "B"]);
    assert_eq!(nos(&s), ["A0001", "A0002", "A0003", "A0004", "K-2019-42"]);
    // 前の番号が残り、前の番号でも探せる。自由な番号は区分だけが変わる
    assert_eq!(entry(&s, &c1.id).label.former_nos, ["C0001"]);
    assert_eq!(entry(&s, &c2.id).label.former_nos, ["C0002"]);
    let f = entry(&s, &free.id);
    assert_eq!(f.label.category.as_deref(), Some("A"));
    assert!(f.label.former_nos.is_empty());
    // 番号は使い回さない
    assert_eq!(with(&s, Some("A")).customer_no, "A0005");
}

#[test]
fn removing_a_used_category_changes_only_the_code_when_shared() {
    let base = Base::new();
    let s = base.store("pc");
    s.status().unwrap();
    use_categories(&s);
    let c1 = with(&s, Some("C"));
    with(&s, Some("A"));
    let c3 = with(&s, Some("C"));
    s.rename(&c3.id, "C0003-1").unwrap();
    let p = s
        .set_categories_moving(&ab(), None, &[mv("C", Some("A"), 2)], true)
        .unwrap();
    assert_eq!(p.moved[0].from_no, "C0001");
    assert_eq!(p.moved[0].to_no, "A0001");
    assert_eq!(p.moved[1].to_no, "A0003-1");
    s.set_categories_moving(&ab(), None, &[mv("C", Some("A"), 2)], false)
        .unwrap();
    assert_eq!(nos(&s), ["A0001", "A0002", "A0003-1"]);
    // 区分をまたいで通し番号では「区分を変える」と同じく記号だけが変わり、前の番号は足さない
    assert!(entry(&s, &c1.id).label.former_nos.is_empty());
    // 同じ保存で区分ごとに切り替えると、変えた後の振り方で移す
    let x = with(&s, Some("B"));
    let st = s
        .set_categories_moving(
            &[edit(Some("A"), "A", "顧問契約")],
            Some(SerialMode::PerCategory),
            &[mv("B", Some("A"), 1)],
            false,
        )
        .unwrap();
    assert_eq!(st.serial_mode, SerialMode::PerCategory);
    // 区分 A で使った一番大きい番号（3）の次
    assert_eq!(entry(&s, &x.id).customer_no, "A0004");
    assert_eq!(entry(&s, &x.id).label.former_nos, ["B0004"]);
}

#[test]
fn removing_every_category_returns_households_to_plain_numbers() {
    // 区分をまたいで通し番号: 数字はそのまま（C0042 → 0042）。同じ番号があれば区分なしの新しい通し番号。どちらも前の番号を残す
    let base = Base::new();
    let s = base.store("pc");
    s.status().unwrap();
    use_categories(&s);
    let a1 = with(&s, Some("A"));
    let c2 = with(&s, Some("C"));
    let dup = with(&s, Some("C"));
    s.rename(&dup.id, "C1").unwrap();
    // 区分なしの番号に戻すときは、移し先を選ばない（区分を残すときは区分なしは選べない）
    assert_eq!(
        s.set_categories_moving(&[], None, &[mv("A", Some("C"), 1)], false)
            .err(),
        Some(StoreError::CATEGORY)
    );
    s.set_categories_moving(&[], None, &[mv("A", None, 1), mv("C", None, 2)], false)
        .unwrap();
    assert!(cats(&s).is_empty());
    assert!(s.categories().unwrap().decided);
    let a = entry(&s, &a1.id);
    assert_eq!(a.customer_no, "0001");
    assert_eq!(a.label.category, None);
    assert_eq!(a.label.former_nos, ["A0001"]);
    assert_eq!(entry(&s, &c2.id).customer_no, "0002");
    // C0001 は 0001 とぶつかるので新しい番号（使った番号の先）
    let d = entry(&s, &dup.id);
    assert_eq!(d.customer_no, "0004");
    assert_eq!(d.label.former_nos, ["C0001"]);
    assert_eq!(s.create(req()).unwrap().customer_no, "0005");

    // 区分ごとに通し番号: 区分なしの新しい通し番号（A0001 と C0001 がぶつからないように）
    let base2 = Base::new();
    let t = base2.store("pc");
    t.status().unwrap();
    t.set_categories_with(&abc(), Some(SerialMode::PerCategory))
        .unwrap();
    let ta = with(&t, Some("A"));
    let tc = with(&t, Some("C"));
    let tb = with(&t, Some("C"));
    t.rename(&tb.id, "C0001-1").unwrap();
    let p = t
        .set_categories_moving(&[], None, &[mv("A", None, 1), mv("C", None, 2)], true)
        .unwrap();
    let shown: Vec<&str> = p.moved.iter().map(|m| m.to_no.as_str()).collect();
    // 区分なしの1本の次の番号から（区分ごとの間に振った C0002 は C0001-1 に変えたが使い回さない）
    assert_eq!(shown, ["0003", "0004", "0005"]);
    t.set_categories_moving(&[], None, &[mv("A", None, 1), mv("C", None, 2)], false)
        .unwrap();
    assert_eq!(nos(&t), ["0003", "0004", "0005"]);
    assert_eq!(entry(&t, &ta.id).label.former_nos, ["A0001"]);
    assert_eq!(entry(&t, &tc.id).label.former_nos, ["C0001"]);
    assert_eq!(entry(&t, &tb.id).label.former_nos, ["C0001-1"]);
    assert_eq!(t.categories().unwrap().serial_mode, SerialMode::Shared);
}

#[test]
fn a_failed_move_leaves_nothing_half_done() {
    // この PC の中だけ: 事務所データを書けなければ、移した世帯も区分も前の状態に戻る（番号も進めない）
    let base = Base::new();
    let s = base.store("pc");
    s.status().unwrap();
    s.set_categories_with(&abc(), Some(SerialMode::PerCategory))
        .unwrap();
    with(&s, Some("A"));
    let c1 = with(&s, Some("C"));
    let before = nos(&s);
    s.set_list_fail_for_test(true);
    assert_eq!(
        s.set_categories_moving(&ab(), None, &[mv("C", Some("A"), 1)], false)
            .err(),
        Some(StoreError::IO)
    );
    s.set_list_fail_for_test(false);
    assert_eq!(nos(&s), before);
    assert_eq!(cats(&s), ["A", "B", "C"]);
    assert!(entry(&s, &c1.id).label.former_nos.is_empty());
    // もう一度保存すれば同じ番号で移る
    s.set_categories_moving(&ab(), None, &[mv("C", Some("A"), 1)], false)
        .unwrap();
    assert_eq!(nos(&s), ["A0001", "A0002"]);
    assert_eq!(cats(&s), ["A", "B"]);
}

#[test]
fn office_removes_a_used_category_safely() {
    let base = Base::new();
    let folder = base.0.join("共有フォルダ");
    std::fs::create_dir_all(&folder).unwrap();
    let a = base.store("a");
    let b = base.store("b");
    a.status().unwrap();
    a.set_categories_with(&abc(), Some(SerialMode::PerCategory))
        .unwrap();
    a.office_start(&folder, "担当A", true, &[]).unwrap();
    a.acknowledge_recovery().unwrap();
    b.status().unwrap();
    let st = b.office_join(&folder, "担当B", true, &[]).unwrap();
    let fp = st.my_fingerprint.unwrap();
    let rq = a.office_status().unwrap().requests;
    a.office_approve(&rq[0].request_id, &fp).unwrap();
    assert_eq!(b.office_status().unwrap().state, "member");
    // 加わった PC は名簿の区分を読む
    assert_eq!(cats(&b), ["A", "B", "C"]);
    with(&a, Some("A"));
    let c1 = with(&a, Some("C"));
    // A の PC で確認画面を出した後に、B の PC が区分 C の世帯を足した（A の確認画面の数は古い）
    let p = a
        .set_categories_moving(&ab(), None, &[mv("C", Some("A"), 1)], true)
        .unwrap();
    assert_eq!(p.moved.len(), 1);
    let c2 = with(&b, Some("C"));
    assert_eq!(
        a.set_categories_moving(&ab(), None, &[mv("C", Some("A"), 1)], false)
            .err(),
        Some(StoreError::CATEGORY_CHANGED)
    );
    assert_eq!(cats(&a), ["A", "B", "C"]);
    assert_eq!(cats(&b), ["A", "B", "C"]);
    // 一覧の欄のファイルを書けないときは、どの世帯も移さず区分も消さない
    a.set_list_fail_for_test(true);
    assert!(a
        .set_categories_moving(&ab(), None, &[mv("C", Some("A"), 2)], false)
        .is_err());
    a.set_list_fail_for_test(false);
    assert_eq!(entry(&b, &c1.id).customer_no, "C0001");
    assert_eq!(cats(&b), ["A", "B", "C"]);
    // 今の数で保存すると、事務所の全員の一覧で移り、区分が消える。番号は事務所全体で続き
    a.set_categories_moving(&ab(), None, &[mv("C", Some("A"), 2)], false)
        .unwrap();
    assert_eq!(cats(&b), ["A", "B"]);
    assert_eq!(entry(&b, &c1.id).customer_no, "A0002");
    assert_eq!(entry(&b, &c2.id).customer_no, "A0003");
    assert_eq!(entry(&b, &c2.id).label.former_nos, ["C0002"]);
    assert_eq!(with(&b, Some("A")).customer_no, "A0004");
}
