//! ヒアリング（URL・Excel）で外部AIへの提供に「同意しない」と答えた世帯は、事務所のプライバシーポリシーを確かめていても AI に渡さない（0274）。
//! 答えは世帯ファイルの本文の `hearing` 区画（画面が書く下書き。取り込んだ答えは `hearing.consents`、受け取っただけの答えは
//! `hearing.web[].received.answers`）にあり、正式の同意の記録（`consents`）には入っていない。本体の判定は、この下書きも見て止める向きにだけ重ねる。
//! モデル世帯（架空）で確かめる。

use ai_share::book::HouseholdBook;
use ai_share::clock::ManualClock;
use ai_share::{
    AiUse, ConsentDecision, ExternalAiConsentInput, GrantError, GrantOptions, ShareRegistry,
};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Arc;

const HOUSEHOLD_ID: &str = "3a7c9e1b-5d2f-4e8a-b6c4-0d9e8f7a6b5c";

fn repo() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn model_input() -> Value {
    let s = std::fs::read_to_string(repo().join("data/modelHouseholds/sampleCoupleNoKids.json"))
        .unwrap();
    serde_json::from_str::<Value>(&s).unwrap()["input"].clone()
}

/// 取り込んだ答え（hearing.consents の1行。画面の applyImport が書く形）
fn imported(decision: &str, at: &str) -> Value {
    json!({
        "kind": "externalAi",
        "decision": decision,
        "method": "hearingSheet",
        "hearingRef": { "requestId": "R-7K3P9Q", "sheetId": "basic", "sheetVersion": 2 },
        "at": at,
    })
}

/// 受け取っただけの答え（hearing.web の1件。画面の receiveWeb が書く形）
fn received(decision: &str, at: &str, state: &str) -> Value {
    json!({
        "record": { "kind": "web", "requestId": "R-4M8N2W" },
        "state": state,
        "received": {
            "at": at,
            "submittedAt": at,
            "answers": [
                { "key": "hs.consent.purpose", "status": "value", "raw": { "kind": "text", "text": "given" } },
                { "key": "hs.consent.externalAi", "status": "value", "raw": { "kind": "text", "text": decision } },
            ],
            "documents": [],
            "gates": {},
            "dropped": 0,
        },
    })
}

fn body(consents: Vec<Value>, web: Vec<Value>) -> Value {
    json!({
        "household": { "request": { "input": model_input() } },
        "hearing": { "requests": [], "imports": [], "consents": consents, "web": web },
    })
}

fn book_of(b: &Value) -> HouseholdBook {
    HouseholdBook::from_opened(HOUSEHOLD_ID, Some("C0042".into()), 1, &b.to_string())
        .unwrap()
        .0
}

fn record(b: &mut HouseholdBook, decision: ConsentDecision, method: &str, on: &str, now: &str) {
    b.record_consent(
        &ExternalAiConsentInput {
            decision,
            obtained_on: on.into(),
            method: method.into(),
            no_training_confirmed: true,
            fp_confirmed: true,
        },
        "2026-12-31",
        now,
        None,
    )
    .unwrap();
}

fn registry() -> ShareRegistry {
    let reg = ShareRegistry::with_clock(Arc::new(ManualClock::new(1_792_198_923_000)));
    reg.require_consent(true);
    reg.set_office_policy(true);
    reg
}

fn opts() -> GrantOptions {
    GrantOptions {
        destination_declared: "Claude Desktop".into(),
        ..GrantOptions::default()
    }
}

/// 取り込んだ答えが「同意しない」: 事務所のプライバシーポリシーを確かめていても渡せない（1件ずつ・まとめての両方が使う帳面の判定と共有の台帳）
#[test]
fn an_imported_refusal_blocks_sharing_even_with_the_office_policy() {
    let b = book_of(&body(
        vec![imported("refused", "2026-11-20T10:00:00+09:00")],
        vec![],
    ));
    let v = b.view(&[], None, true);
    assert_eq!(v.ai_use, AiUse::Refused);
    assert_eq!(v.ai_documents_use, AiUse::Refused);
    assert_eq!(v.consent_state, "refused");
    let h = v
        .hearing_refused
        .as_ref()
        .expect("ヒアリングで断ったことを画面に出す");
    assert_eq!(h.request_id.as_deref(), Some("R-7K3P9Q"));
    assert!(!h.pending);
    let json = serde_json::to_value(&v).unwrap();
    assert_eq!(json["hearingRefused"]["requestId"], "R-7K3P9Q");
    assert_eq!(json["hearingRefused"]["decision"], "refused");
    // 共有の台帳も渡さない（理由は「同意しない」）
    let src = b.source().unwrap();
    assert_eq!(
        src.external_ai_consent.as_ref().map(|c| c.decision),
        Some(ConsentDecision::Refused)
    );
    let reg = registry();
    assert_eq!(
        reg.grant(src, opts()).unwrap_err(),
        GrantError::ConsentMissing {
            state: "refused".into()
        }
    );
}

/// 受け取っただけで取り込んでいない答えも同じ（「受け取る」の後、取り込む前に渡さない）
#[test]
fn a_received_refusal_not_yet_imported_also_blocks_sharing() {
    let b = book_of(&body(
        vec![],
        vec![received("refused", "2026-11-20T01:00:00Z", "received")],
    ));
    let v = b.view(&[], None, true);
    assert_eq!(v.ai_use, AiUse::Refused);
    let h = v.hearing_refused.unwrap();
    assert!(h.pending);
    assert_eq!(h.request_id.as_deref(), Some("R-4M8N2W"));
    // 「同意する」と答えた依頼は止めない（事務所のプライバシーポリシーで渡せるまま）
    let b = book_of(&body(
        vec![],
        vec![received("given", "2026-11-20T01:00:00Z", "received")],
    ));
    assert_eq!(b.view(&[], None, true).ai_use, AiUse::OfficePolicy);
    assert!(b.view(&[], None, true).hearing_refused.is_none());
}

/// 断った後に正式の「同意あり」を記録したら、その記録で決まる。断る前の「同意あり」は、断ったことで上書きされる
#[test]
fn a_formal_consent_recorded_after_the_refusal_decides() {
    // 断る前に記録した同意: 断ったので渡せない
    let mut b = book_of(&body(vec![], vec![]));
    record(
        &mut b,
        ConsentDecision::Given,
        "paper",
        "2026-11-23",
        "2026-11-23T01:00:00Z",
    );
    assert_eq!(b.view(&[], None, true).ai_use, AiUse::Consent);
    let after = body(
        vec![imported("refused", "2026-11-25T10:00:00+09:00")],
        vec![],
    );
    b.replace_body(&after.to_string()).unwrap();
    let v = b.view(&[], None, true);
    assert_eq!(v.ai_use, AiUse::Refused);
    assert_eq!(v.consent_state, "refused");
    // 断った後に、改めて同意を記録できる（前の同意があっても「もう記録しています」にしない）。記録すると渡せる
    record(
        &mut b,
        ConsentDecision::Given,
        "paper",
        "2026-11-26",
        "2026-11-26T01:00:00Z",
    );
    let v = b.view(&[], None, true);
    assert_eq!(v.ai_use, AiUse::Consent);
    assert!(v.hearing_refused.is_none());
}

/// 正式の記録が「撤回」なら撤回のまま。ヒアリングの後の答えが「同意する」なら、断ったことでは止めない
#[test]
fn the_latest_hearing_answer_and_formal_withdrawals_are_respected() {
    let mut b = book_of(&body(vec![], vec![]));
    record(
        &mut b,
        ConsentDecision::Given,
        "paper",
        "2026-11-23",
        "2026-11-23T01:00:00Z",
    );
    record(
        &mut b,
        ConsentDecision::Withdrawn,
        "paper",
        "2026-11-24",
        "2026-11-24T01:00:00Z",
    );
    b.replace_body(
        &body(
            vec![imported("refused", "2026-11-25T10:00:00+09:00")],
            vec![],
        )
        .to_string(),
    )
    .unwrap();
    assert_eq!(b.view(&[], None, true).ai_use, AiUse::Withdrawn);
    // 断った後の依頼で「同意する」と答えた: 下書きの同意では渡せる理由にしないが、断ったことでも止めない
    let b = book_of(&body(
        vec![
            imported("refused", "2026-11-20T10:00:00+09:00"),
            imported("given", "2026-11-22T10:00:00+09:00"),
        ],
        vec![],
    ));
    assert_eq!(b.view(&[], None, true).ai_use, AiUse::OfficePolicy);
    assert_eq!(b.view(&[], None, false).ai_use, AiUse::None);
    // 日時の書き方が違っても比べられる（取り込んだ答えは時差つき、受け取った答えは UTC）
    let b = book_of(&body(
        vec![imported("given", "2026-11-20T10:00:00+09:00")],
        vec![received("refused", "2026-11-20T02:00:00Z", "imported")],
    ));
    assert_eq!(b.view(&[], None, true).ai_use, AiUse::Refused);
    // 日時の読めない答えも捨てない（いちばん古いとみる。後の答え・後の正式の同意があれば、そちらで決まる）
    let b = book_of(&body(vec![imported("refused", "きのう")], vec![]));
    assert_eq!(b.view(&[], None, true).ai_use, AiUse::Refused);
    let b = book_of(&body(
        vec![
            imported("refused", "きのう"),
            imported("given", "2026-11-22T10:00:00+09:00"),
        ],
        vec![],
    ));
    assert_eq!(b.view(&[], None, true).ai_use, AiUse::OfficePolicy);
}

/// 共有中に、受け取った答えが「同意しない」だった: 保存で渡す中身を置き換えるときに、その場で閉じる
#[test]
fn an_active_share_closes_when_a_refusal_arrives() {
    let mut b = book_of(&body(vec![], vec![]));
    let reg = registry();
    let g = reg.grant(b.source().unwrap(), opts()).unwrap();
    assert_eq!(g.basis, AiUse::OfficePolicy);
    b.replace_body(
        &body(
            vec![],
            vec![received("refused", "2026-11-20T01:00:00Z", "received")],
        )
        .to_string(),
    )
    .unwrap();
    assert!(!reg.update_source(&g.share_id, b.source().unwrap()));
    assert!(reg.active_share_ids(HOUSEHOLD_ID).is_empty());
}
