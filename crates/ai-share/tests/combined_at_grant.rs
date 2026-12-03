//! 合算BS の会社の数字は、FP が世帯を AI に渡した時に出す条件を満たしていた共有だけが読める（0274）。
//! 渡した後に会社の数字を入れた・事務所の印を付けた世帯は、FP が渡すときに「会社の数字も渡す」と知らされていないので、取り消して渡し直すまで読ませない。
//! 渡した時の可否は `Granted::combined_bs` で画面にも返す（まとめて渡す画面の「会社の数字も渡す世帯」）。モデル世帯（架空）で確かめる。

use ai_share::clock::ManualClock;
use ai_share::combined::CombinedState;
use ai_share::record::Caller;
use ai_share::{ConsentDecision, ConsentRef, GrantOptions, ShareRegistry, SharedHouseholdSource};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

const HOUSEHOLD_ID: &str = "6c1d2e3f-4a5b-4c6d-8e7f-90a1b2c3d4e5";

fn input(name: &str) -> Value {
    let p = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../data/modelHouseholds")
        .join(format!("{name}.json"));
    serde_json::from_str::<Value>(&std::fs::read_to_string(p).unwrap()).unwrap()["input"].clone()
}

fn source(company: Option<Value>) -> SharedHouseholdSource {
    SharedHouseholdSource {
        household_id: HOUSEHOLD_ID.into(),
        customer_number: Some("C0042".into()),
        revision: "generation-1".into(),
        input: input("sampleOwnerCompany"),
        texts: vec![],
        labels_by_member: None,
        post_retirement: None,
        display: None,
        external_ai_consent: Some(ConsentRef {
            decision: ConsentDecision::Given,
            record_id: "c-1".into(),
            documents: true,
            notes: false,
        }),
        fictional: false,
        entered: None,
        followup: None,
        combined_bs: company,
    }
}

fn company() -> Value {
    json!({ "asOf": "2026-09", "amounts": { "cash": 12_000_000 } })
}

fn registry(office: Value) -> (ShareRegistry, Arc<Mutex<Value>>) {
    let reg = ShareRegistry::with_clock(Arc::new(ManualClock::new(1_792_198_923_000)));
    reg.require_consent(true);
    let cell = Arc::new(Mutex::new(office));
    let c = cell.clone();
    reg.set_office_display(Some(Arc::new(move || Some(c.lock().unwrap().clone()))));
    (reg, cell)
}

fn on() -> Value {
    json!({ "features": { "combinedBs": true }, "featureCodes": ["combinedBs"] })
}

fn opts() -> GrantOptions {
    GrantOptions {
        destination_declared: "Claude Desktop".into(),
        ..GrantOptions::default()
    }
}

fn state(reg: &ShareRegistry, share_id: &str) -> String {
    let got: Value = serde_json::from_str(
        &reg.handle_get_combined_bs(share_id, "get_combined_bs", &Caller::default())
            .unwrap(),
    )
    .unwrap();
    got["combinedBs"]["state"].as_str().unwrap().to_owned()
}

/// 渡した時に会社の数字が入っていた: 渡した答えに印があり、読める
#[test]
fn a_share_made_with_company_numbers_can_read_them() {
    let (reg, _) = registry(on());
    let g = reg.grant(source(Some(company())), opts()).unwrap();
    assert!(g.combined_bs);
    assert_eq!(state(&reg, &g.share_id), "available");
}

/// 渡した後に会社の数字を入れた: 今は条件を満たすが、渡し直すまで読ませない（理由は changedAfterShare。記録にも残さない）
#[test]
fn company_numbers_entered_after_sharing_are_not_read() {
    let (reg, _) = registry(on());
    let g = reg.grant(source(None), opts()).unwrap();
    assert!(!g.combined_bs);
    assert_eq!(state(&reg, &g.share_id), "noCompany");
    assert!(reg.update_source(&g.share_id, source(Some(company()))));
    assert_eq!(state(&reg, &g.share_id), "changedAfterShare");
    assert!(reg.records(HOUSEHOLD_ID)[0].reads.is_empty());
    // 取り消して渡し直すと読める
    reg.revoke(&g.share_id);
    let g = reg.grant(source(Some(company())), opts()).unwrap();
    assert!(g.combined_bs);
    assert_eq!(state(&reg, &g.share_id), "available");
}

/// 渡した後に事務所の印を付けた: 同じく読ませない。アプリ本体が渡した時に読んだ事務所の条件（combined_gate）があれば、それで決める
#[test]
fn the_office_flag_turned_on_after_sharing_does_not_open_it() {
    let (reg, office) =
        registry(json!({ "features": { "combinedBs": false }, "featureCodes": ["combinedBs"] }));
    let g = reg.grant(source(Some(company())), opts()).unwrap();
    assert!(!g.combined_bs);
    assert_eq!(state(&reg, &g.share_id), "officeOff");
    *office.lock().unwrap() = on();
    assert_eq!(state(&reg, &g.share_id), "changedAfterShare");
    // 事務所の印を外したら、渡した時に読めた共有でも読めない（今の条件が先）
    let g2 = {
        let mut s = source(Some(company()));
        s.household_id = "7e2f3a4b-5c6d-4e7f-8a9b-0c1d2e3f4a5b".into();
        reg.grant(s, opts()).unwrap()
    };
    assert!(g2.combined_bs);
    *office.lock().unwrap() =
        json!({ "features": { "combinedBs": false }, "featureCodes": ["combinedBs"] });
    assert_eq!(state(&reg, &g2.share_id), "officeOff");
    // アプリ本体が渡した事務所の条件で決める（読む所を呼ばない）
    *office.lock().unwrap() = on();
    let g3 = {
        let mut s = source(Some(company()));
        s.household_id = "8f3a4b5c-6d7e-4f80-9a1b-2c3d4e5f6a7b".into();
        reg.grant(
            s,
            GrantOptions {
                combined_gate: Some(CombinedState::OfficeOff),
                ..opts()
            },
        )
        .unwrap()
    };
    assert!(!g3.combined_bs);
    assert_eq!(state(&reg, &g3.share_id), "changedAfterShare");
}
