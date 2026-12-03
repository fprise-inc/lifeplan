//! 共有の記録に入らない隙間（0280）。モデル世帯（架空）で確認する。
//!
//! - AI接続口をオフにした直後: オフにする前に確認を済ませた「AI と共有する」が、取り消しの後に共有を作らない
//! - 時間切れの後の Web のヒアリングの発行: 画面が時間切れの後に発行し終えた URL も、その世帯の「AIと共有した記録」と1時間の数に入る

use ai_share::clock::ManualClock;
use ai_share::record::Caller;
use ai_share::registry::GrantError;
use ai_share::{
    ConsentDecision, ConsentRef, GrantOptions, JobHousehold, ShareRegistry, SharedHouseholdSource,
};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

const HID: &str = "0c6a1f0e-6a4b-4f0e-9d7e-2b4b6d3c9a11";
const T0: u64 = 1_792_198_923_000;

fn model_input(id: &str) -> Value {
    let p = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .join(format!("data/modelHouseholds/{id}.json"));
    let v: Value = serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap();
    v["input"].clone()
}

fn source() -> SharedHouseholdSource {
    SharedHouseholdSource {
        household_id: HID.into(),
        customer_number: Some("A0042".into()),
        revision: "generation-1".into(),
        input: model_input("salariedCoupleTwoKids"),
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
        combined_bs: None,
    }
}

fn opts() -> GrantOptions {
    GrantOptions {
        destination_declared: "Claude Desktop".into(),
        ..GrantOptions::default()
    }
}

fn issue() -> Value {
    json!({ "selection": { "base": "simple", "sections": [], "custom": [], "documents": [] } })
}

/// オフにする前に「AI と共有する」の確認（設定がオン）を済ませた呼び出しが、オフの取り消しの後に共有を作ると、
/// オフの間も共有中のまま残り、もう一度オンにした時に AI が読める。オフの後は作らない（オンに戻せば作れる）
#[test]
fn no_share_is_made_after_the_connector_is_turned_off() {
    let reg = ShareRegistry::with_clock(Arc::new(ManualClock::new(T0)));
    reg.require_consent(true);
    let before = reg.grant(source(), opts()).unwrap();
    assert_eq!(reg.close_connector(), 1, "オフにすると今の共有を取り消す");
    assert!(reg.active_share_ids(HID).is_empty());
    assert!(!reg
        .records(HID)
        .iter()
        .any(|r| r.share_id != before.share_id));
    // オフの後に届いた「AI と共有する」（確認はオフの前に済んでいた）
    assert!(matches!(
        reg.grant(source(), opts()),
        Err(GrantError::ConnectorOff)
    ));
    assert!(reg.active_share_ids(HID).is_empty(), "共有を作らない");
    assert_eq!(reg.records(HID).len(), 1, "記録の無い共有も作らない");
    // オンに戻せば渡せる
    reg.open_connector();
    reg.grant(source(), opts()).unwrap();
    assert_eq!(reg.active_share_ids(HID).len(), 1);
}

/// 画面の答えが時間切れになった後に、画面が発行し終えた URL（発行は止められない所まで進んでいた）も、
/// 渡された世帯の「AIと共有した記録」の proposals に `hearing:<依頼番号>` で残り、1時間の数にも入る
#[test]
fn an_issue_finished_after_the_timeout_is_recorded() {
    let reg = ShareRegistry::with_clock(Arc::new(ManualClock::new(T0)));
    reg.require_consent(true);
    let g = reg.grant(source(), opts()).unwrap();
    let answer_ok = Arc::new(AtomicBool::new(false));
    let ok = answer_ok.clone();
    reg.set_hearing_issuer(Some(Arc::new(move |_job| {
        if ok.load(Ordering::SeqCst) {
            Ok(json!({ "ok": true, "requestId": "R-TEST99", "message": "URL を発行しました" }))
        } else {
            Err("アプリの画面が時間内に答えませんでした。".to_owned())
        }
    })));
    let e = reg
        .handle_issue_hearing(Some(&g.share_id), &issue(), &Caller::default())
        .unwrap_err();
    assert!(e.1.contains("時間内に答えませんでした"), "{}", e.1);
    assert!(reg.records(HID)[0].proposals.is_empty());
    // 画面が時間切れの後に発行し終えた
    let h = JobHousehold {
        household_id: HID.into(),
        customer_number: Some("A0042".into()),
        share_id: g.share_id.clone(),
    };
    reg.note_late_hearing_issued(Some(&h), "R-LATE01");
    let rec = reg.records(HID);
    assert_eq!(rec[0].proposals.len(), 1);
    assert_eq!(rec[0].proposals[0].candidate_id, "hearing:R-LATE01");
    // 1時間の数にも入る（上限10件: 時間切れの後の1件＋世帯の決まっていない依頼9件で、次は断る）
    for i in 0..9 {
        reg.note_late_hearing_issued(None, &format!("R-LATE{:02}", i + 2));
    }
    answer_ok.store(true, Ordering::SeqCst);
    let e = reg
        .handle_issue_hearing(None, &issue(), &Caller::default())
        .unwrap_err();
    assert!(e.1.contains("1時間に10件"), "{}", e.1);
}
