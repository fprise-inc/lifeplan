//! 同意の記録（世帯ファイルの区画 `consents`。0014 の2）。
//!
//! - 記録は追記だけ。撤回や訂正は新しい行として足す（既存の行は書き換えない・消さない）。
//!   アプリ本体が世帯ファイルに書き戻すときは `verify_consents_append_only` で前の記録と比べる。
//! - 種類ごとの「今の状態」は、その種類の最新の行で決まる（`given` の後に `withdrawn` があれば撤回済み）。
//! - 引き継ぎで受け取った行（`previousOffice`）は、この事務所の今の状態に数えない（0014 の5）。
//! - 説明に使った文面は指紋（`explanationRef`）で指し、文面そのものは世帯ファイルに1回だけ写す（0014 の4。区画 `consentExplanations`）。
//!
//! 外部AIへの提供（`externalAi`）の同意は、AIとの共有の前の確認に使う。アプリはこの同意が `given` の世帯だけを渡せる
//! （0014 の6 は「警告して FP の判断で続けられる」だが、この版では最も保守的に、同意の無い世帯は渡せないようにした）。
//!
//! 説明文は版2から、書類の読み取りで書類（お名前・番号を伏せたもの）を AI に渡すことを含む（0157）。版1の説明で同意した世帯は、
//! 計算に要る項目（縮約版）を渡すことにはそのまま使えるが、書類を AI に渡す操作（接続口の書類の候補）の前に、
//! 今の版の説明で同意を取り直す（`ConsentRecord::documents`）。
//!
//! 説明文は版3から、面談の記録やメモを AI に渡すことがあることを含む（0249）。版1・版2の説明で同意した世帯は、メモと面談の履歴を
//! AI に渡す共有（「メモと面談の履歴も渡す」の印）の前に、今の版の説明で同意を取り直す（`ConsentRecord::notes`）。
//!
//! 説明文の版4（2026-12-03）は、版3の言い回しだけを変えた版（AI に「渡す」→ AI と「共有する」）。範囲が同じなので、
//! 版3の説明で同意した世帯は取り直さない（書類もメモと面談の履歴も今までどおり。記録の画面には前の版の説明と出す）。
//!
//! 外部AIへの提供の同意は「外部の AI サービスに渡すことへの同意」1つとして扱い、どの AI の会社かは聞かない・記録しない
//! （利用者の判断 2026-11-08。会社ごとに扱うと管理が複雑になるため。0172）。前の版で記録した行の会社・所在国は、捨てずにそのまま読む。
//!
//! 取り方が「ヒアリングシートの同意欄」の同意は、シートの同意欄の文（`HEARING_SHEET_EXTERNAL_AI_TEXT`）の指紋で、
//! 書類を含まない同意として記録する（シートの文は書類に触れないため。0172）。書類を AI に渡す世帯は、今の説明を見せて取り直す。

use crate::source::{ConsentDecision, ConsentRef};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// 外部AIへの提供の同意を得るときに見せる説明文（版4。版3の文の、AI に「渡す」を AI と「共有する」に、「確かめて」を「確認して」にした
/// 言い回しだけの版で、範囲〔計算の項目・面談の記録やメモ・書類〕と目的・撤回・学習に使われない設定は版3と同じ。2026-12-03）。
/// 事務所の設定で書き換えられるようにするのは後の版（0014 の4・未確定）
pub const EXTERNAL_AI_EXPLANATION: &str = "ご相談の内容をもとにしたライフプランの計算や見直しの検討に、FPが契約している外部のAI（生成AIのサービス）を使うことがあります。\n計算や見直しの検討でAIと共有するのは、計算に必要な項目（生年月・収入・支出・資産・ローン・保険などの数字）だけです。お名前・ご住所・お電話番号などの、顧客を特定できる情報は共有しません。\n担当のFPが、ご相談の後のフォローやご連絡の内容を考えるときに、面談の記録やメモ（ご相談の中でお伺いした、ご家族やお体のことを含むことがあります）をAIと共有することがあります。\n担当のFPは、保険証券やねんきん定期便などの書類から数字を読み取るときに、AIを使うことがあります。AIと共有するのは読み取りに必要な部分だけで、お名前・ご住所・各種の番号は伏せてから共有します。AIが読み取った数字は、担当のFPが書類と見比べて確認してから使います。使うAIサービスの扱いは、そのサービスの利用規約とプライバシーポリシーに沿います。\nAIの会社は国外にあることがあります。FPは、共有した情報がAIの学習に使われない設定であることを確認して使います。\nAIと共有した日時と項目は、この世帯の記録に残ります。この同意はいつでも撤回でき、撤回した後はAIと共有しません（すでに共有した内容は、AIの会社の側に残ることがあります）。";

/// 説明文の版（画面に出す。版ごとの文面は指紋で区別する。0157・0249）
pub const EXTERNAL_AI_EXPLANATION_VERSION: u32 = 4;

/// 版3の説明文（版2の「FPのメモは渡しません」の1文を、面談の記録やメモを AI に渡すことがある2文に置き換えた。利用者が書き直した文。0249）。
/// 版4と範囲が同じなので、この文で同意した記録は、書類もメモと面談の記録も含む同意のまま使う（取り直さない。2026-12-03）
pub const EXTERNAL_AI_EXPLANATION_V3: &str = "ご相談の内容をもとにしたライフプランの計算や見直しの検討に、FPが契約している外部のAI（生成AIのサービス）を使うことがあります。\n計算や見直しの検討でAIに渡すのは、計算に必要な項目（生年月・収入・支出・資産・ローン・保険などの数字）だけです。お名前・ご住所・お電話番号などの、顧客を特定できる情報は渡しません。\n担当のFPが、ご相談の後のフォローやご連絡の内容を考えるときに、面談の記録やメモ（ご相談の中でお伺いした、ご家族やお体のことを含むことがあります）をAIに渡すことがあります。\n担当のFPは、保険証券やねんきん定期便などの書類から数字を読み取るときに、AIを使うことがあります。AIに渡すのは読み取りに必要な部分だけで、お名前・ご住所・各種の番号は伏せてから渡します。AIが読み取った数字は、担当のFPが書類と見比べて確かめてから使います。使うAIサービスの扱いは、そのサービスの利用規約とプライバシーポリシーに沿います。\nAIの会社は国外にあることがあります。FPは、渡した情報がAIの学習に使われない設定であることを確かめて使います。\nAIに渡した日時と項目は、この世帯の記録に残ります。この同意はいつでも撤回でき、撤回した後はAIに渡しません（すでに渡した内容は、AIの会社の側に残ることがあります）。";

/// 版2の説明文（書類の読み取りを含み、メモと面談の記録は含まない。0157）。この文で同意した記録は、メモと面談の履歴を AI に渡すことに使わない（0249）
pub const EXTERNAL_AI_EXPLANATION_V2: &str = "ご相談の内容をもとにしたライフプランの計算や見直しの検討に、FPが契約している外部のAI（生成AIのサービス）を使うことがあります。\n計算や見直しの検討でAIに渡すのは、計算に必要な項目（生年月・収入・支出・資産・ローン・保険などの数字）だけです。お名前・ご住所・お電話番号などの、あなたを特定できる情報や、FPのメモは渡しません。\n担当のFPは、保険証券やねんきん定期便などの書類から数字を読み取るときに、AIを使うことがあります。AIに渡すのは読み取りに必要な部分だけで、お名前・ご住所・各種の番号は伏せてから渡します。AIが読み取った数字は、担当のFPが書類と見比べて確かめてから使います。使うAIサービスの扱いは、そのサービスの利用規約とプライバシーポリシーに沿います。\nAIの会社は国外にあることがあります。FPは、渡した情報がAIの学習に使われない設定であることを確かめて使います。\nAIに渡した日時と項目は、この世帯の記録に残ります。この同意はいつでも撤回でき、撤回した後はAIに渡しません（すでに渡した内容は、AIの会社の側に残ることがあります）。";

/// 版1の説明文（書類の読み取りを含まない）。この文で同意した記録は、書類を AI に渡すことに使わない（0157）
pub const EXTERNAL_AI_EXPLANATION_V1: &str = "ご相談の内容をもとにしたライフプランの計算や見直しの検討に、FPが契約している外部のAI（生成AIのサービス）を使うことがあります。\nAIに渡すのは、計算に必要な項目（生年月・収入・支出・資産・ローン・保険などの数字）だけです。お名前・ご住所・お電話番号などの、あなたを特定できる情報や、FPのメモは渡しません。\nAIの会社は国外にあることがあります。FPは、渡した情報がAIの学習に使われない設定であることを確かめて使います。\nAIに渡した日時と項目は、この世帯の記録に残ります。この同意はいつでも撤回でき、撤回した後はAIに渡しません（すでに渡した内容は、AIの会社の側に残ることがあります）。";

/// ヒアリングシート（Excel）の外部AIへの提供の同意欄の文（今のシート: 基本の版3・くわしいの版5。0138）。
/// 取り方が `hearingSheet` の同意は、この文の指紋を持つ（書類の読み取りを含まない。0172）。
/// 文は `registry/hearing.yaml` の `hs.consent.externalAi` と同じ（テストで確認する）。
/// 2026-12-03 に「（お名前は渡しません）」を「（お名前は AI と共有しません）」にした（言い回しだけ。前の文は `HEARING_SHEET_EXTERNAL_AI_TEXT_PREVIOUS`）
pub const HEARING_SHEET_EXTERNAL_AI_TEXT: &str = "（任意）担当の FP が、AI を使ってお答えを整理することがあります（お名前は AI と共有しません）。このことに同意します";

/// 前のシートの同意欄の文（配った基本の版2・くわしいの版2〜4は、この文のまま。0138）。この文の指紋で記録した同意の行は、そのまま読む
pub const HEARING_SHEET_EXTERNAL_AI_TEXT_PREVIOUS: &str = "（任意）担当の FP が、AI を使ってお答えを整理することがあります（お名前は渡しません）。このことに同意します";

/// 同意を得るときに見せた文（取り方がヒアリングシートの同意欄ならシートの文、それ以外はアプリの今の説明文）
pub fn explanation_for(method: ConsentMethod) -> &'static str {
    match method {
        ConsentMethod::HearingSheet => HEARING_SHEET_EXTERNAL_AI_TEXT,
        _ => EXTERNAL_AI_EXPLANATION,
    }
}

/// 版3の説明文を出した日（`YYYY-MM-DD`。境目の日）。この日より前に得た同意は、版3の説明を見せていないので、メモと面談の記録を含まない同意
/// （版2の説明）として記録する（0249 の追記。古い同意をあとから記録したときに、メモを渡せる同意にしないため）。
/// 境目の日はこの1か所だけ（画面は本体から受け取り、テストはこの日から数える）。β公開の日に合わせる（日付が決まったら直す。
/// リポジトリの `README.md` の「β公開の前に」の項目）
pub const EXTERNAL_AI_EXPLANATION_V3_SINCE: &str = "2026-11-23";

/// 同意を得たときに見せた説明文（取り方と、同意を得た日で決める）
pub fn explanation_shown(method: ConsentMethod, obtained_on: &str) -> &'static str {
    match method {
        ConsentMethod::HearingSheet => HEARING_SHEET_EXTERNAL_AI_TEXT,
        _ if obtained_on < EXTERNAL_AI_EXPLANATION_V3_SINCE => EXTERNAL_AI_EXPLANATION_V2,
        _ => EXTERNAL_AI_EXPLANATION,
    }
}

/// 説明文の指紋（`sha256:` ＋16進）
pub fn explanation_ref(text: &str) -> String {
    format!("sha256:{:x}", Sha256::digest(text.as_bytes()))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ConsentKind {
    /// 利用目的の確認
    Purpose,
    /// 外部AIへの提供
    ExternalAi,
    /// 家族の情報の扱い
    FamilyInfo,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ConsentMethod {
    /// ヒアリングシートの同意欄
    HearingSheet,
    /// 紙の書面
    Paper,
    /// 面談で口頭
    InPerson,
    Email,
    Other,
}

impl ConsentMethod {
    pub fn parse(s: &str) -> Option<ConsentMethod> {
        Some(match s {
            "hearingSheet" => ConsentMethod::HearingSheet,
            "paper" => ConsentMethod::Paper,
            "inPerson" => ConsentMethod::InPerson,
            "email" => ConsentMethod::Email,
            "other" => ConsentMethod::Other,
            _ => return None,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum ConsentOrigin {
    /// この事務所で取った
    #[default]
    ThisOffice,
    /// 引き継ぎで受け取った（読み取り専用。この事務所の今の状態に数えない）
    PreviousOffice,
}

/// 外部AIへの提供の同意の、提供先について FP が確かめたこと（0014 の2 の `externalAi`）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalAiInfo {
    /// 提供先のAIの会社（FPの申告）。前の版で記録した行だけが持つ。今は聞かない・書かない（0172）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub company: Option<String>,
    /// 所在国（FPの申告）。前の版で記録した行だけが持つ。今は聞かない・書かない（0172）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub country: Option<String>,
    /// FPが「学習に使われない設定」を確かめたか
    pub no_training_confirmed: bool,
}

/// 訂正のとき: 訂正する記録の `id` と理由
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Supersedes {
    pub id: String,
    pub reason: String,
}

/// 同意の記録の1行（0014 の2）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConsentRecord {
    pub id: String,
    pub kind: ConsentKind,
    pub decision: ConsentDecision,
    /// 同意を得た（撤回を受けた）日付 `YYYY-MM-DD`
    pub obtained_on: String,
    pub method: ConsentMethod,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hearing_ref: Option<serde_json::Value>,
    /// 説明に使った文面の指紋
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub explanation_ref: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub external_ai: Option<ExternalAiInfo>,
    /// 渡してよい範囲（`reduced` ＝ 計算に要る項目だけの縮約版。この版では縮約版だけ。0014 に足した項目）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<String>,
    /// 書類の読み取りで、書類（お名前・番号を伏せたもの）を AI に渡すことを含む説明（版2〜）で同意した（0157）。
    /// 無い（版1の説明で同意した）記録は、書類を AI に渡す操作に使わない。`given` の行だけに付く
    #[serde(default, skip_serializing_if = "is_false")]
    pub documents: bool,
    /// 面談の記録やメモを AI に渡すことがあることを含む説明（版3〜）で同意した（0249）。無い（版1・版2の説明で同意した）記録は、
    /// メモと面談の履歴を AI に渡す共有に使わない。`given` の行だけに付く
    #[serde(default, skip_serializing_if = "is_false")]
    pub notes: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub members: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supersedes: Option<Supersedes>,
    /// FPが、説明文を見せて同意（撤回）を確かめたことを画面で確かめた（0014 に足した項目）
    #[serde(default)]
    pub fp_confirmed: bool,
    /// 記録した日時（UTC の ISO 8601）
    pub recorded_at: String,
    #[serde(default)]
    pub origin: ConsentOrigin,
    /// 記録を書いた人（事務所で共有しているときのメンバー。0023 の6。共有していなければ書かない）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recorded_by: Option<Author>,
}

/// 書いた人（事務所のメンバーの内部IDと表示名。表示名は FP 自身の名前で、顧客の識別子ではない。0023 の6）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Author {
    pub member_id: String,
    pub name: String,
}

/// 画面から届く、外部AIへの提供の同意（撤回）の入力
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalAiConsentInput {
    /// `given`／`refused`／`withdrawn`
    pub decision: ConsentDecision,
    pub obtained_on: String,
    /// `paper`／`inPerson`／`email`／`hearingSheet`／`other`
    pub method: String,
    #[serde(default)]
    pub no_training_confirmed: bool,
    #[serde(default)]
    pub fp_confirmed: bool,
}

/// 渡してよい範囲の名前（この版では縮約版だけ）
pub const SCOPE_REDUCED: &str = "reduced";

fn is_false(b: &bool) -> bool {
    !*b
}

/// 外部AIへの提供の同意の今の状態（この事務所の行のうち、最新の行）
pub fn current_external_ai(records: &[ConsentRecord]) -> Option<ConsentRef> {
    records
        .iter()
        .rev()
        .find(|r| r.kind == ConsentKind::ExternalAi && r.origin == ConsentOrigin::ThisOffice)
        .map(|r| ConsentRef {
            decision: r.decision,
            record_id: r.id.clone(),
            documents: r.decision == ConsentDecision::Given && r.documents,
            notes: r.decision == ConsentDecision::Given && r.notes,
        })
}

/// ヒアリング（URL・Excel）の外部AIへの提供の同意欄の答え（世帯ファイルの本文の `hearing` 区画。画面が書く下書き。0274）
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HearingAnswer {
    /// `given` か `refused`
    pub decision: ConsentDecision,
    /// 取り込みを承認した日時（取り込んだ答え）か、受け取った日時（受け取っただけの答え）。時差つきの ISO 8601
    pub at: String,
    /// 依頼番号（R-XXXXXX。分かれば）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
    /// 受け取っただけで、まだ取り込んでいない答えか
    pub pending: bool,
    #[serde(skip)]
    at_ms: i64,
}

/// ヒアリングの同意欄の、外部AIへの提供の問いの鍵（`hearing/src/web/packet.ts` の `AI_CONSENT_KEY`）
pub const HEARING_EXTERNAL_AI_KEY: &str = "hs.consent.externalAi";

/// 読む行の上限（世帯ファイルの本文は画面が書くので、大きすぎても読みすぎない）
const MAX_HEARING_ROWS: usize = 1000;

fn hearing_decision(s: Option<&str>) -> Option<ConsentDecision> {
    match s? {
        "given" => Some(ConsentDecision::Given),
        "refused" => Some(ConsentDecision::Refused),
        _ => None,
    }
}

/// ヒアリングの外部AIへの提供の答えのうち、いちばん新しいもの（0274）。読むのは次の2つ:
/// - 取り込んだ答え: `hearing.consents`（`kind: externalAi`。取り込みを承認した日時 `at`）
/// - 受け取っただけの答え: `hearing.web[].received.answers` の `hs.consent.externalAi`（受け取った日時 `received.at`）
///
/// 日時が読めない答えはいちばん古いとみる。同じ日時なら「同意しない」を新しいとみる（止める向き）
pub fn latest_hearing_external_ai(
    body: &serde_json::Map<String, serde_json::Value>,
) -> Option<HearingAnswer> {
    use serde_json::Value;
    let hearing = body.get("hearing")?;
    let str_of = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).map(str::to_owned);
    let mut out: Vec<HearingAnswer> = Vec::new();
    for c in hearing
        .get("consents")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .take(MAX_HEARING_ROWS)
    {
        if c.get("kind").and_then(Value::as_str) != Some("externalAi") {
            continue;
        }
        let (Some(decision), Some(at)) = (
            hearing_decision(c.get("decision").and_then(Value::as_str)),
            str_of(c, "at"),
        ) else {
            continue;
        };
        // 日時の読めない答えは、いちばん古いとみる（捨てない。断りを日時の形で落とさないため）
        let at_ms = crate::clock::parse_iso8601_ms(&at).unwrap_or(i64::MIN);
        out.push(HearingAnswer {
            decision,
            at,
            request_id: c.get("hearingRef").and_then(|r| str_of(r, "requestId")),
            pending: false,
            at_ms,
        });
    }
    for e in hearing
        .get("web")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .take(MAX_HEARING_ROWS)
    {
        let Some(received) = e.get("received") else {
            continue;
        };
        let answer = received
            .get("answers")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .take(MAX_HEARING_ROWS)
            .find(|a| {
                a.get("key").and_then(Value::as_str) == Some(HEARING_EXTERNAL_AI_KEY)
                    && a.get("index").is_none_or(Value::is_null)
            });
        let Some(a) = answer.filter(|a| a.get("status").and_then(Value::as_str) == Some("value"))
        else {
            continue;
        };
        let (Some(decision), Some(at)) = (
            hearing_decision(
                a.get("raw")
                    .and_then(|r| r.get("text"))
                    .and_then(Value::as_str),
            ),
            str_of(received, "at"),
        ) else {
            continue;
        };
        // 日時の読めない答えは、いちばん古いとみる（捨てない。断りを日時の形で落とさないため）
        let at_ms = crate::clock::parse_iso8601_ms(&at).unwrap_or(i64::MIN);
        out.push(HearingAnswer {
            decision,
            at,
            request_id: e.get("record").and_then(|r| str_of(r, "requestId")),
            pending: e.get("state").and_then(Value::as_str) != Some("imported"),
            at_ms,
        });
    }
    out.into_iter()
        .max_by_key(|h| (h.at_ms, h.decision == ConsentDecision::Refused))
}

/// ヒアリングで「同意しない」と答えたことが、今の状態を決めるか（0274）: ヒアリングのいちばん新しい外部AIへの提供の答えが「同意しない」で、
/// その後に、この事務所で正式の「同意あり」を記録していない。正式の記録の日時が読めないときは、後に記録したとみない（止める向き）
pub fn hearing_refusal(
    records: &[ConsentRecord],
    body: &serde_json::Map<String, serde_json::Value>,
) -> Option<HearingAnswer> {
    let h = latest_hearing_external_ai(body).filter(|h| h.decision == ConsentDecision::Refused)?;
    let given_after = records.iter().any(|r| {
        r.kind == ConsentKind::ExternalAi
            && r.origin == ConsentOrigin::ThisOffice
            && r.decision == ConsentDecision::Given
            && crate::clock::parse_iso8601_ms(&r.recorded_at).is_some_and(|t| t > h.at_ms)
    });
    (!given_after).then_some(h)
}

/// 外部AIへの提供の同意の今の状態に、ヒアリングで「同意しない」と答えたことを重ねたもの（0274）。
/// 正式の記録（`consents`）の今の状態を土台に、ヒアリングで断った後に正式の「同意あり」が無ければ「同意しない」とみる（止める向きだけ。
/// 正式の記録が「同意しない」「撤回」なら、そのまま）。画面の共有・まとめて渡す・接続口の判定は、すべてこの状態で決める
pub fn effective_external_ai(
    records: &[ConsentRecord],
    body: &serde_json::Map<String, serde_json::Value>,
) -> Option<ConsentRef> {
    let formal = current_external_ai(records);
    match hearing_refusal(records, body) {
        Some(h)
            if formal
                .as_ref()
                .is_none_or(|c| c.decision == ConsentDecision::Given) =>
        {
            Some(ConsentRef {
                decision: ConsentDecision::Refused,
                record_id: format!("hearing:{}", h.request_id.as_deref().unwrap_or("")),
                documents: false,
                notes: false,
            })
        }
        _ => formal,
    }
}

/// `YYYY-MM-DD` として正しいか（暦として成り立つか）
pub fn is_date(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return false;
    }
    let (Ok(y), Ok(m), Ok(d)) = (
        s[0..4].parse::<u32>(),
        s[5..7].parse::<u32>(),
        s[8..10].parse::<u32>(),
    ) else {
        return false;
    };
    if !(1900..=2999).contains(&y) || !(1..=12).contains(&m) || d == 0 {
        return false;
    }
    let leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
    let days = [
        31,
        if leap { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    d <= days[(m - 1) as usize]
}

/// 画面の入力から同意の記録の1行を作る。外れたら画面に出す符号（`E_AI_CONSENT_…`）。
/// `today` は今日の日付（`YYYY-MM-DD`。未来の日付を止める）、`now` は記録した日時
pub fn new_external_ai_record(
    existing: &[ConsentRecord],
    input: &ExternalAiConsentInput,
    today: &str,
    now: &str,
) -> Result<ConsentRecord, &'static str> {
    new_external_ai_record_from(current_external_ai(existing), input, today, now)
}

/// `new_external_ai_record` と同じ。`current` は今の状態（帳面は、ヒアリングで「同意しない」と答えたことを含めた状態を渡す。0274）
pub fn new_external_ai_record_from(
    current: Option<ConsentRef>,
    input: &ExternalAiConsentInput,
    today: &str,
    now: &str,
) -> Result<ConsentRecord, &'static str> {
    if !is_date(&input.obtained_on) {
        return Err("E_AI_CONSENT_DATE");
    }
    if input.obtained_on.as_str() > today {
        return Err("E_AI_CONSENT_DATE_FUTURE");
    }
    let method = ConsentMethod::parse(&input.method).ok_or("E_AI_CONSENT_METHOD")?;
    if !input.fp_confirmed {
        return Err("E_AI_CONSENT_FP_CONFIRM");
    }
    let current_decision = current.as_ref().map(|c| c.decision);
    let external_ai = match input.decision {
        ConsentDecision::Given => {
            // 同意がもうあっても、今の版の説明でない同意（版1・版2の説明・ヒアリングシートの同意欄）なら、今の版の説明で取り直せる
            // （0157・0172・0249）。シートの同意欄では取り直さない（今の説明を見せていないので、今の版の同意にならない）
            if current.as_ref().is_some_and(|c| {
                c.notes
                    || (c.decision == ConsentDecision::Given
                        && method == ConsentMethod::HearingSheet)
            }) {
                return Err("E_AI_CONSENT_ALREADY");
            }
            // どの AI の会社かは聞かない（0172）。FP が確かめた「学習に使われない設定」だけを持つ
            Some(ExternalAiInfo {
                company: None,
                country: None,
                no_training_confirmed: input.no_training_confirmed,
            })
        }
        ConsentDecision::Withdrawn => {
            if current_decision != Some(ConsentDecision::Given) {
                return Err("E_AI_CONSENT_NOT_GIVEN");
            }
            None
        }
        ConsentDecision::Refused => None,
    };
    Ok(ConsentRecord {
        id: crate::reduce::random_uuid_v4(),
        kind: ConsentKind::ExternalAi,
        decision: input.decision,
        obtained_on: input.obtained_on.clone(),
        method,
        hearing_ref: None,
        explanation_ref: Some(explanation_ref(explanation_shown(
            method,
            &input.obtained_on,
        ))),
        external_ai,
        scope: (input.decision == ConsentDecision::Given).then(|| SCOPE_REDUCED.to_owned()),
        // 書類を含むのは、今の説明（版2〜）を見せて取った `given` だけ（シートの同意欄の文は書類に触れない。0172）
        documents: input.decision == ConsentDecision::Given
            && method != ConsentMethod::HearingSheet,
        // メモと面談の記録を含むのも、今の説明（版3〜）を見せて取った `given` だけ（0249）
        // 版3の説明を出した日より前に得た同意は含まない（同意の日付で決める。0249 の追記）
        notes: input.decision == ConsentDecision::Given
            && method != ConsentMethod::HearingSheet
            && input.obtained_on.as_str() >= EXTERNAL_AI_EXPLANATION_V3_SINCE,
        members: None,
        supersedes: None,
        fp_confirmed: true,
        recorded_at: now.to_owned(),
        origin: ConsentOrigin::ThisOffice,
        recorded_by: None,
    })
}

/// 追記だけかどうかを確かめる（`after` が `before` の後ろに足しただけなら Ok）
pub fn verify_consents_append_only(
    before: &[ConsentRecord],
    after: &[ConsentRecord],
) -> Result<(), String> {
    if after.len() < before.len() {
        return Err("同意の記録の行が減っています".into());
    }
    for (i, (b, a)) in before.iter().zip(after.iter()).enumerate() {
        if b != a {
            return Err(format!("同意の記録の {i} 行目が書き換えられています"));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 版3の説明を出した日（境目の日）から数えた日。境目の日を公開の日に直しても、テストはそのまま通る
    fn day(offset: i64) -> String {
        crate::clock::add_days(EXTERNAL_AI_EXPLANATION_V3_SINCE, offset).unwrap()
    }

    fn input(decision: ConsentDecision) -> ExternalAiConsentInput {
        ExternalAiConsentInput {
            decision,
            obtained_on: EXTERNAL_AI_EXPLANATION_V3_SINCE.into(),
            method: "paper".into(),
            no_training_confirmed: true,
            fp_confirmed: true,
        }
    }

    #[test]
    fn dates_are_checked() {
        assert!(is_date("2026-10-19"));
        assert!(is_date("2028-02-29"));
        assert!(!is_date("2026-02-29"));
        assert!(!is_date("2026-13-01"));
        assert!(!is_date("2026/10/19"));
        assert!(!is_date("20261019"));
    }

    #[test]
    fn the_latest_row_decides_and_previous_office_rows_do_not_count() {
        let now = "2026-10-19T00:00:00Z";
        let mut v = vec![];
        assert_eq!(current_external_ai(&v), None);
        let given =
            new_external_ai_record(&v, &input(ConsentDecision::Given), &day(1), now).unwrap();
        v.push(given.clone());
        assert_eq!(
            current_external_ai(&v).unwrap().decision,
            ConsentDecision::Given
        );
        assert_eq!(given.scope.as_deref(), Some(SCOPE_REDUCED));
        assert_eq!(
            given.explanation_ref,
            Some(explanation_ref(EXTERNAL_AI_EXPLANATION))
        );
        // 同じ同意を2回は記録しない
        assert_eq!(
            new_external_ai_record(&v, &input(ConsentDecision::Given), &day(1), now),
            Err("E_AI_CONSENT_ALREADY")
        );
        let w =
            new_external_ai_record(&v, &input(ConsentDecision::Withdrawn), &day(1), now).unwrap();
        v.push(w);
        assert_eq!(
            current_external_ai(&v).unwrap().decision,
            ConsentDecision::Withdrawn
        );
        // 撤回は同意のある世帯だけ
        assert_eq!(
            new_external_ai_record(&v, &input(ConsentDecision::Withdrawn), &day(1), now),
            Err("E_AI_CONSENT_NOT_GIVEN")
        );
        // 引き継ぎで受け取った行は数えない
        let mut prev = given.clone();
        prev.origin = ConsentOrigin::PreviousOffice;
        assert_eq!(current_external_ai(&[prev]), None);
    }

    #[test]
    fn consents_on_the_first_explanation_do_not_cover_documents_and_can_be_renewed() {
        let now = "2026-11-07T00:00:00Z";
        // 版1の説明で同意した行（documents の欄が無い。前の版のアプリが書いた形）
        let old: ConsentRecord = serde_json::from_value(serde_json::json!({
            "id": "c-old", "kind": "externalAi", "decision": "given", "obtainedOn": "2026-10-19", "method": "paper",
            "explanationRef": explanation_ref(EXTERNAL_AI_EXPLANATION_V1),
            "externalAi": {"company": "架空AI株式会社", "country": "日本", "noTrainingConfirmed": true},
            "scope": "reduced", "fpConfirmed": true, "recordedAt": "2026-10-19T00:00:00Z", "origin": "thisOffice"
        }))
        .unwrap();
        assert!(!old.documents);
        // 読んで書き戻しても形は変わらない（documents の欄を足さない）
        assert!(serde_json::to_value(&old)
            .unwrap()
            .get("documents")
            .is_none());
        let mut v = vec![old];
        let c = current_external_ai(&v).unwrap();
        assert_eq!(c.decision, ConsentDecision::Given);
        assert!(!c.documents);
        // 今の版の説明で取り直せる（同意がもうあっても）
        let renewed =
            new_external_ai_record(&v, &input(ConsentDecision::Given), &day(1), now).unwrap();
        assert!(renewed.documents);
        assert_eq!(
            renewed.explanation_ref,
            Some(explanation_ref(EXTERNAL_AI_EXPLANATION))
        );
        assert_ne!(
            explanation_ref(EXTERNAL_AI_EXPLANATION),
            explanation_ref(EXTERNAL_AI_EXPLANATION_V1)
        );
        v.push(renewed);
        assert!(current_external_ai(&v).unwrap().documents);
        // 今の版で取った後は、2回は記録しない
        assert_eq!(
            new_external_ai_record(&v, &input(ConsentDecision::Given), &day(1), now),
            Err("E_AI_CONSENT_ALREADY")
        );
        // 撤回の行は書類を含まない
        let w =
            new_external_ai_record(&v, &input(ConsentDecision::Withdrawn), &day(1), now).unwrap();
        assert!(!w.documents);
        v.push(w);
        assert!(!current_external_ai(&v).unwrap().documents);
        // 説明文の版2は、書類の段落と、利用規約・プライバシーポリシーの言葉を持つ
        assert!(EXTERNAL_AI_EXPLANATION.contains("書類から数字を読み取るときに"));
        assert!(EXTERNAL_AI_EXPLANATION.contains("利用規約とプライバシーポリシー"));
        assert_eq!(
            EXTERNAL_AI_EXPLANATION.lines().next(),
            EXTERNAL_AI_EXPLANATION_V1.lines().next()
        );
    }

    #[test]
    fn inputs_are_checked() {
        let now = "2026-10-19T00:00:00Z";
        let mut i = input(ConsentDecision::Given);
        i.fp_confirmed = false;
        assert_eq!(
            new_external_ai_record(&[], &i, &day(1), now),
            Err("E_AI_CONSENT_FP_CONFIRM")
        );
        let mut i = input(ConsentDecision::Given);
        i.obtained_on = day(2);
        assert_eq!(
            new_external_ai_record(&[], &i, &day(1), now),
            Err("E_AI_CONSENT_DATE_FUTURE")
        );
        let mut i = input(ConsentDecision::Given);
        i.method = "telepathy".into();
        assert_eq!(
            new_external_ai_record(&[], &i, &day(1), now),
            Err("E_AI_CONSENT_METHOD")
        );
        // どの AI の会社かは聞かない（0172）。記録の行にも会社・所在国を書かない
        let r = new_external_ai_record(&[], &input(ConsentDecision::Given), &day(1), now).unwrap();
        let v = serde_json::to_value(&r).unwrap();
        assert_eq!(
            v["externalAi"],
            serde_json::json!({"noTrainingConfirmed": true})
        );
    }

    #[test]
    fn rewriting_consents_is_refused() {
        let now = "2026-10-19T00:00:00Z";
        let r = new_external_ai_record(&[], &input(ConsentDecision::Given), &day(1), now).unwrap();
        let before = vec![r.clone()];
        let mut after = before.clone();
        after.push(
            new_external_ai_record(&before, &input(ConsentDecision::Withdrawn), &day(1), now)
                .unwrap(),
        );
        assert!(verify_consents_append_only(&before, &after).is_ok());
        let mut changed = before.clone();
        changed[0].decision = ConsentDecision::Refused;
        assert!(verify_consents_append_only(&before, &changed).is_err());
        assert!(verify_consents_append_only(&before, &[]).is_err());
    }

    /// 版3の説明を出した日より前に得た同意は、あとから記録しても、メモと面談の記録を含まない同意（版2の説明）として記録する（0249 の追記）
    #[test]
    fn consents_obtained_before_the_third_explanation_do_not_cover_notes() {
        let now = "2026-11-24T00:00:00Z";
        let mut old = input(ConsentDecision::Given);
        old.obtained_on = day(-1);
        let r = new_external_ai_record(&[], &old, &day(1), now).unwrap();
        assert!(!r.notes && r.documents);
        assert_eq!(
            r.explanation_ref,
            Some(explanation_ref(EXTERNAL_AI_EXPLANATION_V2))
        );
        // 同じ日からは版3
        let r = new_external_ai_record(&[], &input(ConsentDecision::Given), &day(1), now).unwrap();
        assert!(r.notes);
        assert_eq!(
            r.explanation_ref,
            Some(explanation_ref(EXTERNAL_AI_EXPLANATION))
        );
        // 前の日付で記録した後も、今の日付で取り直せる
        let v = vec![new_external_ai_record(&[], &old, &day(1), now).unwrap()];
        assert!(
            new_external_ai_record(&v, &input(ConsentDecision::Given), &day(1), now)
                .unwrap()
                .notes
        );
    }

    /// 版4は版3の言い回しだけを変えた（AI に「渡す」→ AI と「共有する」、「確かめて」→「確認して」。2026-12-03）。
    /// 範囲は同じなので、版3の説明で得た同意は、書類もメモと面談の記録も含むまま有効で、取り直さない
    #[test]
    fn consents_on_the_third_explanation_stay_valid_after_the_share_wording() {
        let now = "2026-12-03T00:00:00Z";
        assert_eq!(EXTERNAL_AI_EXPLANATION_VERSION, 4);
        // 版4の文に「渡」は無い。版3の文の言い回しを置き換えると、そのまま版4の文になる（ほかは1文字も変えていない）
        assert!(
            !EXTERNAL_AI_EXPLANATION.contains('渡'),
            "{EXTERNAL_AI_EXPLANATION}"
        );
        let reworded = [
            ("AIに渡すのは", "AIと共有するのは"),
            ("情報は渡しません", "情報は共有しません"),
            ("をAIに渡すことがあります", "をAIと共有することがあります"),
            ("AIに渡すのは", "AIと共有するのは"),
            ("伏せてから渡します", "伏せてから共有します"),
            ("確かめてから使います", "確認してから使います"),
            ("渡した情報が", "共有した情報が"),
            ("確かめて使います", "確認して使います"),
            ("AIに渡した日時", "AIと共有した日時"),
            ("AIに渡しません", "AIと共有しません"),
            ("すでに渡した内容", "すでに共有した内容"),
        ]
        .iter()
        .fold(EXTERNAL_AI_EXPLANATION_V3.to_owned(), |s, (from, to)| {
            assert!(s.contains(from), "版3の文に「{from}」が無い");
            s.replacen(from, to, 1)
        });
        assert_eq!(reworded, EXTERNAL_AI_EXPLANATION);
        assert_eq!(
            EXTERNAL_AI_EXPLANATION.lines().count(),
            EXTERNAL_AI_EXPLANATION_V3.lines().count()
        );
        assert_ne!(
            explanation_ref(EXTERNAL_AI_EXPLANATION),
            explanation_ref(EXTERNAL_AI_EXPLANATION_V3)
        );
        // 版3の説明で記録した行（前の版のアプリが書いた形）
        let row = serde_json::json!({
            "id": "c-v3", "kind": "externalAi", "decision": "given", "obtainedOn": day(1), "method": "paper",
            "explanationRef": explanation_ref(EXTERNAL_AI_EXPLANATION_V3),
            "externalAi": {"noTrainingConfirmed": true},
            "scope": "reduced", "documents": true, "notes": true, "fpConfirmed": true,
            "recordedAt": "2026-11-30T00:00:00Z", "origin": "thisOffice"
        });
        let old: ConsentRecord = serde_json::from_value(row.clone()).unwrap();
        // 読んで書き戻しても1文字も変わらない（追記だけの確認が通る）
        assert_eq!(serde_json::to_value(&old).unwrap(), row);
        let v = vec![old];
        let c = current_external_ai(&v).unwrap();
        assert!(c.decision == ConsentDecision::Given && c.documents && c.notes);
        // 版3の同意は今の版の同意と同じ範囲なので、取り直しにしない（2回は記録しない）
        assert_eq!(
            new_external_ai_record(&v, &input(ConsentDecision::Given), &day(2), now),
            Err("E_AI_CONSENT_ALREADY")
        );
        // これから記録する同意は版4の文の指紋
        let r = new_external_ai_record(&[], &input(ConsentDecision::Given), &day(2), now).unwrap();
        assert!(r.documents && r.notes);
        assert_eq!(
            r.explanation_ref,
            Some(explanation_ref(EXTERNAL_AI_EXPLANATION))
        );
        // 書類の段落は4段落目（画面の「書類の読み取り」の印が「説明の4段落目」と指す）
        assert!(EXTERNAL_AI_EXPLANATION
            .lines()
            .nth(3)
            .is_some_and(|l| l.contains("書類から数字を読み取るときに")));
    }
}
