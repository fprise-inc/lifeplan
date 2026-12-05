//! データフォルダの世帯ファイル・鍵置き場・事務所データをまとめて扱う（0011・0013）。
//!
//! データフォルダの中（アプリが決めた場所に固定。画面からは選べず、パスも画面に渡さない。0016 の1）:
//!
//! ```text
//! office.json                 事務所ID（平文。保管庫の項目のアカウント名を知るため）
//! device.json                 PCのID（平文。インストールしたときの乱数。0012）
//! office.lpod                 事務所データ（親鍵から導いた鍵で暗号化）: 世帯の一覧・前回開いた世帯・復元キーの記録・削除の記録
//! households/<世帯ID>.lphf    世帯ファイル（＋ .prev が直前の世代）
//! conflicts/                  分岐を見つけたときに、こちらの保存を残す場所（0011 の7）
//! keys/vault.lpkv             鍵置き場（＋ .prev）。OS のバックアップから外す（0013 の4）
//! keys/backups/<日付>.lpkv    鍵置き場の日ごとの世代（最大30日。作った世代は書き換えない）
//! backups/<日付>/             世帯ファイルと事務所データの毎日の写し（暗号化のまま。30世代。前の日から変わっていない世帯ファイルは
//!                             前の日の写しと同じファイルを指す。0279 の4）
//! backups/before-restore/     事務所データを毎日の写しから戻す前に残した、その時の事務所データ（30日。0279 の2）
//! keys/backups/shared/<日付>/ 事務所で共有しているときの、世帯の鍵の札の日ごとの写し（最大30日）
//! ```
//!
//! 事務所で共有しているとき（0023。既定はオフ）は、世帯ファイル・世帯の鍵の札・世帯の札・開いている印を共有フォルダ（`lifeplan-office/`。
//! 形は [`crate::office`]）に置き、このデータフォルダには事務所データ（共有の設定）・分岐の写し・バックアップだけを置く。
//! 共有の設定があるのに共有フォルダが使えないときは、PCの中の世帯を黙って見せず、理由の符号で止める。

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use zeroize::Zeroizing;

use crate::atomic::{self, FailPoint};
use crate::container::{self, HouseholdHeader};
use crate::crypto::{self, purpose, Key, NONCE_LEN};
use crate::member::MemberKeys;
use crate::migrate::{self, Access};
use crate::numbering::{
    self, Category, CategoryEdit, CategoryMove, CategorySettings, Label, MovedNo, SampleInfo,
    SampleRequest, SerialMode,
};
use crate::office::{self, Author, Roster};
use crate::recovery;
use crate::secret::SecretStore;
use crate::vault::Vault;
use crate::{StoreError, HOUSEHOLD_EXT, HOUSEHOLD_FORMAT};

mod restore;
mod shared;
pub use restore::{OfficeBackup, OfficeBackupPreview};
pub use shared::{
    ForkChoice, ForkInfo, MemberView, NoticeView, OfficeStatus, PresenceView, RemovedView,
    RequestView, StorageNotice,
};

const OFFICE_FILE: &str = "office.json";
const DEVICE_FILE: &str = "device.json";
const OFFICE_DATA_FILE: &str = "office.lpod";
const HOUSEHOLDS_DIR: &str = "households";
const CONFLICTS_DIR: &str = "conflicts";
const KEYS_DIR: &str = "keys";
const VAULT_FILE: &str = "vault.lpkv";
const KEY_BACKUPS_DIR: &str = "backups";
/// 共有の事務所の世帯の鍵の札の日ごとの写し（`keys/backups/shared/<日付>/`。0023）
const SHARED_KEY_BACKUPS: &str = "shared";
const BACKUPS_DIR: &str = "backups";

const OFFICE_MAGIC: &[u8; 4] = b"LPOD";
const OFFICE_FORMAT: &str = "lifeplan.officeData";
/// この PC の事務所データ（officeData）の形式の版。読む側の決まり（0222 で決めた）: このアプリが知らない新しい版（MINOR を含む）の事務所データは、
/// 読んで使うが書かない（閲覧だけ。世帯ファイルの新しい版と同じ考え方）。前の版のアプリは知らない欄を読み落として書き戻し、新しい版が足した欄
/// （鍵を含む Web のヒアリングの依頼など）を消すため
pub const OFFICE_FORMAT_VERSION: &str = "0.5";

/// これまでの事務所データの形式の版（古い順）。消さない
/// - 0.1: 最初の版
/// - 0.2: 世帯ファイルにまだ入っていない Web のヒアリングの依頼 `hearingRequests`（0222）。この版から、新しい版の事務所データを閲覧だけで開く
/// - 0.3: 一覧の欄の見本 `sample` を、見本番号 `no` の代わりに家族の形 `family`・本人の年代 `age`（と任意の出どころ `origin`・
///   最初の状態から変わっているか `changed`）を持つ形にした。見本の表示の番号は空（0247 の1）。前の形の見本は開いたときに1回だけ直す
///   （番号を外し、家族の形・年代を番号から読み、名前の重なりに「（2）」を付ける。0247 の8）。0.2 までのアプリは `no` の無い見本を
///   読めないので、見本のある 0.3 の事務所データは開けない（更新の後に前の版へ戻すときは、更新の前の毎日の写しから戻す）
/// - 0.4: 一覧の欄の見本 `sample` に、任意の欄 `group`（FP が名前を付けた見本のグループの名前。前後の空白を除き、空なら持たない。セットの見本を
///   直した版は持たない。0247 の追記 2026-11-26）を足した（足すだけの MINOR。世帯ファイルの 0.93・共有フォルダの形式の 0.3 と同じ欄）。読む側の
///   変換は無い（0.3 までの見本は欄が無い＝グループに入っていない。次に事務所データを書くときに 0.4 で書く）。0.3 のアプリは新しい版の事務所データを
///   閲覧だけで開くので、欄を落として書き戻さない
/// - 0.5: 明細の取り込みで覚えた辞書 `statement.dictionary` の行に、任意の欄 `from`（その行を覚えた・承認した世帯の内部ID の並び。世帯を
///   完全削除したら、その世帯を外し、覚えた世帯が残らない行は消す。0268）を足した（足すだけの MINOR。共有フォルダの形式の 0.4 と同じ欄）。
///   読む側の変換は無い（前の版の行は欄が無い＝どの世帯で覚えたか分からないので消さない）。0.4 のアプリは新しい版の事務所データを閲覧だけで
///   開くので、欄を落として書き戻さない
pub const OFFICE_KNOWN: &[&str] = &["0.1", "0.2", "0.3", "0.4", "0.5"];

/// 事務所データの形式の版が、このアプリの知っている版より新しいか（形の読めない版も新しいとみなす: 書かない側に倒す）
pub fn office_version_too_new(v: &str) -> bool {
    match (
        crate::migrate::parse(v),
        crate::migrate::parse(OFFICE_FORMAT_VERSION),
    ) {
        (Some(x), Some(cur)) => x > cur,
        _ => true,
    }
}

/// 世帯ファイルと事務所データの毎日の写しの世代数（0011 の6・0013 の4）
pub const BACKUP_GENERATIONS: usize = 30;
/// 鍵置き場の日ごとの世代を持つ日数（0013 の4。31日目には消す）
pub const KEY_BACKUP_DAYS: i64 = 30;

/// 世帯の本文の Web のヒアリングの依頼の依頼番号（`hearing.web[].record.requestId`）
fn hearing_request_ids(body: &Value) -> std::collections::HashSet<String> {
    body.pointer("/hearing/web")
        .and_then(Value::as_array)
        .map(|l| {
            l.iter()
                .filter_map(|e| e.pointer("/record/requestId").and_then(Value::as_str))
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

/// 事務所データの、世帯ファイルにまだ入っていない Web のヒアリングの依頼（`hearingRequests`。形は画面の側が決める
/// `{ v, requests: [{ entry: { record: { requestId } }, householdId, customerNo }], log: [{ requestId, customerNo }] }`）から、
/// 消す世帯の依頼（顧客番号・URL・鍵と合言葉を含む）と、その依頼・`also`（世帯ファイルにあった依頼）の記録の行を外す（0273）。変えたら true
fn forget_household_hearing(
    v: &mut serde_json::Map<String, Value>,
    id: &str,
    also: &std::collections::HashSet<String>,
) -> bool {
    let mut ids = also.clone();
    let mut changed = false;
    if let Some(list) = v.get_mut("requests").and_then(Value::as_array_mut) {
        list.retain(|r| {
            if r.get("householdId").and_then(Value::as_str) != Some(id) {
                return true;
            }
            if let Some(rid) = r.pointer("/entry/record/requestId").and_then(Value::as_str) {
                ids.insert(rid.to_owned());
            }
            changed = true;
            false
        });
    }
    if let Some(log) = v.get_mut("log").and_then(Value::as_array_mut) {
        let n = log.len();
        log.retain(|l| {
            !l.get("requestId")
                .and_then(Value::as_str)
                .is_some_and(|r| ids.contains(r))
        });
        changed |= log.len() != n;
    }
    changed
}

/// 本文の大きさの上限
const MAX_BODY: usize = 64 * 1024 * 1024;
/// 一覧に出す世帯の構成の要約の長さの上限（例: 本人・配偶者・子2人）
const MAX_SUMMARY: usize = 60;

/// 時計（テストで日付を進められるように差し替える）
pub trait Clock: Send + Sync {
    /// 1970-01-01 からの秒（UTC）
    fn now_unix(&self) -> i64;
}

pub struct SystemClock;

impl Clock for SystemClock {
    fn now_unix(&self) -> i64 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0)
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OfficeFile {
    format: String,
    format_version: String,
    office_id: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeviceFile {
    device_id: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CatalogEntry {
    customer_no: String,
    summary: String,
    created_at: String,
    updated_at: String,
    /// 番号の中身（区分・通し番号・枝番・見本。0033）。欄の無い古い事務所データは区分なしの自由な番号
    #[serde(flatten)]
    label: Label,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecoveryRecord {
    acknowledged_at: Option<String>,
    verified_at: Option<String>,
}

/// 削除の記録（世帯の内部IDと日付だけ。0013 の5）
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Deletion {
    household_id: String,
    on: String,
}

/// 事務所データ（暗号化して保存）
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OfficeData {
    format_version: String,
    households: BTreeMap<String, CatalogEntry>,
    last_opened: Option<String>,
    recovery: RecoveryRecord,
    deletions: Vec<Deletion>,
    /// 前の採番（PCごとの接頭辞と次の連番。0012 の1）。0033 からは使わないが、古い版のアプリが同じデータフォルダを読めるよう残す
    customer_no_prefix: String,
    customer_no_next: u32,
    /// 顧客番号の区分と次の通し番号（0033。この欄の無い古い事務所データは既定の区分・1番から）
    #[serde(default)]
    numbering: Numbering,
    /// AI接続口を使うかどうか（事務所全体の設定。0015。既定はオフ。この欄の無い古い事務所データもオフとして読む）
    #[serde(default)]
    ai_connector: AiConnectorSetting,
    /// 事務所での共有（0023。既定はオフ＝無し。この欄の無い古い事務所データもオフとして読む）
    #[serde(default)]
    sharing: Option<SharingSetting>,
    /// 明細の取り込みで覚えた辞書と形（0034。この欄の無い古い事務所データは空として読む）。事務所で共有しているときも、
    /// 共有フォルダの全員のファイルと合わせた写しをここに持つ（共有フォルダが使えないときも手元で使える）
    #[serde(
        default,
        skip_serializing_if = "crate::statement_dict::StatementOffice::is_empty"
    )]
    statement: crate::statement_dict::StatementOffice,
    /// 事務所の既定値（0073。カードの並び・新しい世帯に写す前提条件の標準値など。形は画面の側が決めて確かめる JSON のオブジェクト）。
    /// この欄の無い古い事務所データは無しとして読む。事務所で共有しているときも、この PC の設定（共有フォルダには置かない）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    defaults: Option<serde_json::Map<String, serde_json::Value>>,
    /// 機能を有効にするコード（0110。提供元が署名したコードの文字列そのもの。確かめるのはアプリ本体）。
    /// この欄の無い古い事務所データは無しとして読む。この PC の設定（共有フォルダには置かない）
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    feature_codes: Vec<String>,
    /// 事務所の見た目（0121。事務所の名前・ロゴの画像・基調の色と、この PC の画面の明るさ）。
    /// この欄の無い古い事務所データは無しとして読む。この PC の設定（共有フォルダには置かない。0073 と同じ）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    branding: Option<crate::branding::Branding>,
    /// 世帯ファイルにまだ入っていない Web のヒアリングの依頼（0222。AI 接続口から発行した、世帯の決まっていない依頼と、開いていない世帯の依頼。
    /// 依頼の鍵の組・合言葉・問いの鍵の元を含むので、世帯ファイルと同じく暗号化した事務所データにだけ置く。形は画面の側が決めて確かめる
    /// JSON の物）。この欄の無い古い事務所データは無しとして読む。この PC の設定（共有フォルダには置かない。0073 と同じ）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    hearing_requests: Option<serde_json::Map<String, serde_json::Value>>,
    /// 入力のホームの入力項目の挿絵の差し替え（0285。絵の鍵 → 画像）。AI接続口から届いた案を FP が「挿絵の差し替えの確認画面」で
    /// 反映した物だけ。この欄の無い古い事務所データは無し（同梱の絵）として読む。この PC の設定（共有フォルダには置かない。0121 と同じ）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    illustrations: Option<crate::illustrations::Illustrations>,
}

/// 世帯ファイルにまだ入っていない Web のヒアリングの依頼の JSON の大きさの上限（バイト。0222。依頼の記録は1件数KB〜十数KBで、
/// 受け付け中の世帯の決まっていない依頼は20件まで・記録は直近の分だけ持つので 1MB で足りる）
pub const OFFICE_HEARING_MAX_BYTES: usize = 1024 * 1024;

/// 事務所の既定値の JSON の大きさの上限（バイト。0073。事務所の推定の値〔統計の表を含む。0111〕を入れるので 256KB）
pub const OFFICE_DEFAULTS_MAX_BYTES: usize = 256 * 1024;
/// 機能を有効にするコードの数と、1つの長さ（バイト）の上限（0110）
pub const FEATURE_CODES_MAX: usize = 16;
pub const FEATURE_CODE_MAX_BYTES: usize = 2048;

/// 事務所での共有の設定（このPCの事務所データに暗号化して持つ。共有フォルダの場所は画面に渡さない。0023 の8）
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SharingSetting {
    /// 事務所のフォルダ（`lifeplan-office`）の場所
    folder: String,
    office_id: String,
    member_id: String,
    display_name: String,
    /// `pending`（承認待ち）／`member`／`removed`（外された）
    state: String,
    requested_at: String,
    joined_at: Option<String>,
    /// 選んだフォルダが同期フォルダの中か（画面の案内のため）
    sync_folder: bool,
    /// 名簿の履歴の知らせ（復元キーで加わった、など）を、この PC でどこまで見たか（その行の日時）
    #[serde(default)]
    notices_seen_at: Option<String>,
    /// 使い方（`personal`＝1人で複数の PC・`office`＝事務所での共有。0024）。名簿を開けないとき（承認待ち・使えない）の画面の出し分けに使う。
    /// 名簿を開けたときは名簿の値に合わせる。この欄の無い古い事務所データは事務所での共有として読む
    #[serde(default)]
    usage: Option<String>,
}

/// 顧客番号の区分と次の通し番号（0033）。事務所で共有しているときは、区分は名簿の値を使い、
/// 通し番号は共有フォルダの世帯の札の番号も見て、事務所全体で重ならないようにする。
/// 区分を消すときに移す世帯1件（0284 の追記 2026-12-05）
struct PlannedMove {
    id: String,
    old_no: String,
    old: Label,
    new_no: String,
    new: Label,
}

/// 区分を消すときの移し方（移す世帯と、振った後の次の番号）
struct MovePlan {
    num: Numbering,
    changes: Vec<PlannedMove>,
}

/// 区分は最初から入れない: 初めて世帯の一覧を使うときに「区分を使いますか？」と聞き、決めたら `decided`（0033 の追記）
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Numbering {
    categories: Vec<Category>,
    next_serial: u32,
    /// 区分を使うかを決めた。この欄の無い事務所データ（区分を最初から入れていた開発中の版）は、決めたものとして読む（聞き直さない）
    #[serde(default = "decided_by_default")]
    decided: bool,
    /// 通し番号の振り方（0284。この欄の無い事務所データは区分をまたいで1本）。事務所で共有していて名簿に区分があるときは名簿の値を使う
    #[serde(default, skip_serializing_if = "SerialMode::is_shared")]
    serial_mode: SerialMode,
    /// 区分ごとの次の通し番号（0284。区分の記号 → 次の番号）。区分をまたいで1本の間も振った番号の先へ進めておく（区分ごとに切り替えたときに、
    /// 消した番号を使い回さないため）。欄の無い事務所データは空
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    next_by_category: BTreeMap<String, u32>,
}

fn decided_by_default() -> bool {
    true
}

/// 番号の欄が無い事務所データ（0033 の前）と、新しい事務所データは、区分なし・まだ決めていない・1番から
impl Default for Numbering {
    fn default() -> Numbering {
        Numbering {
            categories: vec![],
            next_serial: 1,
            decided: false,
            serial_mode: SerialMode::Shared,
            next_by_category: BTreeMap::new(),
        }
    }
}

/// AI接続口の事務所全体の設定（0015）。既定はオフ
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AiConnectorSetting {
    enabled: bool,
    changed_at: Option<String>,
    /// FP が「事務所のプライバシーポリシーに AI の利用を書いている」ことを確かめた日時（0226。無い＝確かめていない）。
    /// 確かめていると、外部AIへの提供の同意の答えが無い世帯も AI に渡せる（お客さまが「同意しない」と答えた世帯・撤回した世帯は渡せない）。
    /// この欄の無い古い事務所データは確かめていないとして読む。前の版のアプリが書き戻すと欄が落ちるが、落ちると確かめていない側（渡せない側）になる
    #[serde(default, skip_serializing_if = "Option::is_none")]
    privacy_policy_confirmed_at: Option<String>,
    /// FP が、事務所のプライバシーポリシーに「面談の記録やメモを AI で扱うこと」も書いていることを確かめた日時（0249。無い＝確かめていない）。
    /// プライバシーポリシーの確かめと両方あるときだけ、前の版の同意の世帯・同意の答えが無い世帯のメモと面談の履歴も渡せる
    #[serde(default, skip_serializing_if = "Option::is_none")]
    notes_policy_confirmed_at: Option<String>,
    /// 世帯を AI に渡すとき、「メモと面談の履歴も渡す」の印を最初から付けておく（0249。既定はオフ。世帯ごとに外せる）
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    notes_by_default: bool,
}

impl OfficeData {
    fn new(device_id: &str) -> OfficeData {
        // 前の採番の接頭辞（PCのID から決める。0012 の1）。0033 からは使わないが、古い版のアプリのために書く
        let b = crypto::hex_decode(&device_id.replace('-', "")[..2])
            .map(|v| v[0])
            .unwrap_or(0);
        OfficeData {
            format_version: OFFICE_FORMAT_VERSION.to_owned(),
            households: BTreeMap::new(),
            last_opened: None,
            recovery: RecoveryRecord::default(),
            deletions: vec![],
            customer_no_prefix: ((b'A' + b % 26) as char).to_string(),
            customer_no_next: 1,
            numbering: Numbering::default(),
            ai_connector: AiConnectorSetting::default(),
            sharing: None,
            statement: Default::default(),
            defaults: None,
            feature_codes: vec![],
            branding: None,
            hearing_requests: None,
            illustrations: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum StatusState {
    Ready,
    /// 保管庫に親鍵が無い（または鍵置き場と合わない）: 復元キーを入れる
    NeedsRecovery,
}

/// 画面に返す状態（パスは含めない）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub state: StatusState,
    /// この起動で事務所データを初めて作った（復元キーの案内を出す）
    pub first_run: bool,
    pub recovery_acknowledged: bool,
    pub recovery_verified_at: Option<String>,
    pub last_opened: Option<String>,
    /// 削除してから30日たっていない世帯の数（バックアップからも読めなくなるのを待っている）
    pub deletions_pending: usize,
    pub deletions_completed: usize,
    /// 事務所データがこのアプリより新しい版で書かれている（閲覧だけ。保存しない。アプリの更新を案内する。0222）
    pub office_too_new: bool,
    /// 見本番号を無くす移行・一覧の作り直しで、重なった名前を直した見本（0247 の8）。この起動の間だけ持つ（画面はお知らせの一覧の
    /// 「参考」に出す。保存先の知らせ `sampleRenames`）
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub sample_renames: Vec<SampleRename>,
}

/// 移行で直した見本の名前（前の名前 → 直した名前）
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SampleRename {
    pub from: String,
    pub to: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HouseholdEntry {
    pub id: String,
    pub customer_no: String,
    pub summary: String,
    pub created_at: String,
    pub updated_at: String,
    /// 最後に直した人の表示名（事務所で共有しているときだけ。0023 の7）
    pub updated_by: Option<String>,
    /// 今開いている他のメンバー（事務所で共有しているときだけ）
    pub open_by: Vec<PresenceView>,
    /// 同期サービスの衝突の写しの数（0023 の7）
    pub forks: usize,
    /// 番号の中身（区分・通し番号・枝番・見本。0033）
    #[serde(flatten)]
    pub label: Label,
}

/// 開いた世帯（本文は JSON の文字列）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Opened {
    pub id: String,
    pub customer_no: String,
    pub body: String,
    /// 閲覧だけ（MINOR だけが新しい形式か、名簿の自分の役割が閲覧だけ）
    pub read_only: bool,
    /// 閲覧だけの理由が、名簿の自分の役割（知らない役割は閲覧だけ。0023 の2）
    pub view_only: bool,
    pub generation: u64,
    /// この改訂を保存した人の表示名（事務所で共有しているとき）
    pub saved_by: Option<String>,
    /// 今この世帯を開いている他のメンバー（事務所で共有しているとき。0023 の7）
    pub others_open: Vec<PresenceView>,
    /// 番号の中身（区分・通し番号・枝番・見本。0033）
    #[serde(flatten)]
    pub label: Label,
}

/// 開いていない世帯の、Web のヒアリングの依頼の1件（届いたかを確かめるのに要る欄だけ。0192 の追記 2026-11-18）。
/// 答え・書類・選び方・お客さまの URL・問いの鍵は入れない
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HearingPeek {
    pub request_id: String,
    /// サーバーの上の名前
    pub server_id: String,
    /// 受け取りの合言葉（状況を聞くのに使う。世帯を開いたときに画面が受け取るのと同じ値）
    pub pickup_token: String,
    pub expires_at: String,
    /// 依頼の状況（issued・received・imported など）
    pub state: String,
    /// 答えをもう受け取ったか
    pub received: bool,
    /// 受け取った書類の送りの名前（新しく届いた送りを数えるため）
    pub batch_ids: Vec<String>,
}

/// 世帯の本文から、受け付け中かもしれない Web の依頼（取り消し・受け付けを終えたものを除く）の、確かめるのに要る欄だけを抜き出す
fn hearing_peeks(body: &Value) -> Vec<HearingPeek> {
    let Some(list) = body.pointer("/hearing/web").and_then(Value::as_array) else {
        return vec![];
    };
    let text = |v: &Value, p: &str| v.pointer(p).and_then(Value::as_str).map(str::to_owned);
    list.iter()
        .filter_map(|e| {
            let state = text(e, "/state")?;
            if state == "cancelled" || e.get("closedAt").is_some_and(|c| !c.is_null()) {
                return None;
            }
            let batch_ids = e
                .get("batches")
                .and_then(Value::as_array)
                .map(|b| {
                    b.iter()
                        .filter_map(|x| text(x, "/batchId"))
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            Some(HearingPeek {
                request_id: text(e, "/record/requestId")?,
                server_id: text(e, "/record/serverId")?,
                pickup_token: text(e, "/record/secrets/pickupToken")?,
                expires_at: text(e, "/record/expiresAt")?,
                received: e.get("received").is_some_and(|r| !r.is_null()),
                state,
                batch_ids,
            })
        })
        .collect()
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Saved {
    pub generation: u64,
    pub saved_at: String,
    /// 見本のときだけ: 保存した後、最初の状態から変わっているか（一覧の欄の `sample.changed` と同じ。画面が「最初の状態に戻す」を出す。0247 の6）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sample_changed: Option<bool>,
}

/// 今の世帯ファイルが開けないときに残っている、直前の世代（`.prev`。0011 の7）の時点。戻す前に FP に見せる
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviousGeneration {
    pub generation: u64,
    /// 直前の世代を保存した日時（本文の meta の記録。無ければ None）
    pub saved_at: Option<String>,
    /// 直前の世代を保存した人の表示名（事務所で共有しているとき）
    pub saved_by: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameOutcome {
    pub customer_no: String,
    /// 同じ番号の世帯がほかにある（禁止はしない。0012 の1）
    pub duplicate: bool,
}

/// 見本を最初の状態に戻した結果（0247 の6）。セットの見本を直した版は、直した版を消す（次に開くとアプリの中の見本が開く）。
/// 自分で作った見本は、本文の区画を最初の状態に置き換えて保存し、戻した後の世帯を返す
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SampleReset {
    /// 直した版を消した
    Removed,
    /// 自分で作った見本を最初の状態に戻した（戻した後の世帯。本体が持つ区画は入らない）
    Restored { opened: Box<Opened> },
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateRequest {
    pub body: String,
    pub summary: String,
}

/// 新しい世帯の番号の付け方（0033）。既定は新規（C）の区分の次の通し番号（区分を使わないときは通し番号だけ）
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateOptions {
    /// 区分の記号（無ければ既定の区分）
    #[serde(default)]
    pub category: Option<String>,
    /// 見本として作る（顧客番号も番号も持たない。0247）
    #[serde(default)]
    pub sample: Option<SampleRequest>,
    /// 見本の名前に使えない名前（アプリに入っているすべてのセットの見本の名前。本体はセットを知らないので、画面が渡す。0247 の1）
    #[serde(default)]
    pub reserved_names: Vec<String>,
    /// 架空の世帯として作る（AIの候補から「架空」で作るときだけ。アプリ本体が付け、画面の新しく作るからは付けない）。見本には付けない
    #[serde(default)]
    pub fictional: bool,
}

struct Session {
    office_id: String,
    device_id: String,
    master: Key,
    vault: Vault,
    data: OfficeData,
    /// 事務所で共有しているとき（承認済みのメンバー）
    shared: Option<shared::Shared>,
    /// 共有の設定はあるが使えない理由（共有フォルダが見つからない・秘密鍵が無いなど）
    share_problem: Option<StoreError>,
    /// 事務所データがこのアプリより新しい版で書かれている（読んで使うが書かない。閲覧だけ。0222）
    office_too_new: bool,
    /// 鍵置き場・事務所データを最後に読んだ・書いたときのディスクの中身（0273。書く前に比較し、ほかの書き手が書いていたら合わせてから書く）
    vault_seen: Option<Seen>,
    office_seen: Option<Seen>,
}

/// 最後に読んだ・書いたときのファイルの指紋と、そのときに入っていた世帯（0273）
#[derive(Clone)]
struct Seen {
    digest: String,
    ids: std::collections::BTreeSet<String>,
}

impl Seen {
    fn of<'a>(bytes: &[u8], ids: impl Iterator<Item = &'a String>) -> Seen {
        Seen {
            digest: crypto::digest(bytes),
            ids: ids.cloned().collect(),
        }
    }
}

/// 本体が保存のたびに書き直す meta の欄（[`Store::with_meta`]）。これ以外の欄は開いた本文から持ち越す
/// `sample` は一覧の欄の見本の中身（見本だけ。0247 の1）。見本では `customerNo` を書かない
const META_WRITTEN: [&str; 9] = [
    "format",
    "formatVersion",
    "savedAt",
    "appVersion",
    "customerNo",
    "sample",
    "savedBy",
    "revisions",
    "editors",
];

/// 本体が持つ本文の区画（画面に渡さない・画面から受け取らない。開いたファイルから持ち越して保存のたびに書き戻す）。
/// 自分で作った見本の最初の状態（0247 の6）
const SAMPLE_INITIAL: &str = "sampleInitial";

/// 本文の区画のうち、アプリ本体だけが書く同意と AI の記録（追記だけの決まり。0014・0016）。自分で作った見本の最初の状態に入れず、
/// 変わったかの比較にも使わず、最初の状態に戻すときは今の記録をそのまま残す（記録を戻して消さない）
const LEDGER_SECTIONS: [&str; 4] = ["consents", "consentExplanations", "aiShares", "candidates"];

/// 本文の区画のうち、自分で作った見本の最初の状態に入れる物（`meta`・`sampleInitial`・同意と AI の記録を除くすべて。0247 の6）
fn initial_sections(body: &serde_json::Map<String, Value>) -> serde_json::Map<String, Value> {
    body.iter()
        .filter(|(k, _)| {
            k.as_str() != "meta"
                && k.as_str() != SAMPLE_INITIAL
                && !LEDGER_SECTIONS.contains(&k.as_str())
        })
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect()
}

/// 最初の状態の区画を、今の形式の版の形で返す（0247 の6）。古い版の最初の状態は `{ meta: { formatVersion }, ...sections }` を本文として
/// 変換の段に通す（変換の段は `sampleInitial` の中を書き換えないので、使うときに変換する）。形が違う・このアプリより新しい版・
/// 変換できないときは None（戻さない）
fn initial_sections_now(initial: &Value) -> Option<serde_json::Map<String, Value>> {
    let version = initial.get("formatVersion")?.as_str()?;
    let sections = initial.get("sections")?.as_object()?;
    if version == migrate::CURRENT {
        return Some(initial_sections(sections));
    }
    if migrate::access(version).ok()? != Access::ReadWrite {
        return None;
    }
    let mut body = sections.clone();
    body.insert(
        "meta".into(),
        serde_json::json!({ "formatVersion": version }),
    );
    match migrate::upgrade(version, Value::Object(body)).ok()? {
        Value::Object(m) => Some(initial_sections(&m)),
        _ => None,
    }
}

/// 自分で作った見本が最初の状態から変わっているか（0247 の6）。本文の区画と最初の状態の区画を JSON の値として比較する（対の順は問わない。
/// 空の区画・null の欄の有無の違いも「変わっている」）。最初の状態が無ければ false、読めなければ「変わっている」に倒す（戻せないほうが困る）
fn sample_changed(body: &serde_json::Map<String, Value>, initial: Option<&Value>) -> bool {
    let Some(initial) = initial else {
        return false;
    };
    initial_sections_now(initial).is_none_or(|s| s != initial_sections(body))
}

/// 世帯ファイルの本文の、本体が持つ区画を外した文字列（画面に返す本文。0247 の6）
fn without_sample_initial(plain: &[u8]) -> String {
    match serde_json::from_slice::<Value>(plain) {
        Ok(Value::Object(mut m)) if m.contains_key(SAMPLE_INITIAL) => {
            m.remove(SAMPLE_INITIAL);
            serde_json::to_string(&Value::Object(m)).expect("本文の JSON")
        }
        _ => String::from_utf8_lossy(plain).into_owned(),
    }
}

/// 一覧の欄を書き直すときの最初の状態の扱い（[`Store::write_meta_of`]）
#[derive(Clone, Copy, PartialEq, Eq)]
enum InitialEdit {
    /// 開いたファイルの物をそのまま持ち越す
    Keep,
    /// 今のファイルの本文で最初の状態を書く（見本に登録したとき）
    FromBody,
    /// 最初の状態を外す（見本に登録できなかったので顧客の世帯に戻すとき）
    Clear,
}

/// 開いた世帯の本文から持ち越す meta: 「誰が直したか」の記録（0023 の6）と、変換の段が書いた記録
/// （合算BS の引き継ぎ `extTransfers`。0011 の4）・このアプリが知らない欄（捨てない決まり）。
/// 画面は meta を持たない本文で保存するので、本体が持ち越さないと最初の保存で消える
#[derive(Default, Clone)]
struct MetaCarry {
    revisions: Vec<Value>,
    editors: serde_json::Map<String, Value>,
    rest: serde_json::Map<String, Value>,
    /// 本文の区画 `sampleInitial`（本体が持つ区画。0247 の6）。開いたファイルにあれば、保存のたびにそのまま書き戻す
    sample_initial: Option<Value>,
}

impl MetaCarry {
    /// 開いた本文の meta と、本体が持つ区画を持ち越す
    fn from_body(body: &Value) -> MetaCarry {
        MetaCarry {
            sample_initial: body.get(SAMPLE_INITIAL).cloned(),
            ..MetaCarry::from_meta(body.get("meta"))
        }
    }

    fn from_meta(meta: Option<&Value>) -> MetaCarry {
        let m = meta.and_then(Value::as_object);
        MetaCarry {
            sample_initial: None,
            revisions: m
                .and_then(|m| m.get("revisions"))
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default(),
            editors: m
                .and_then(|m| m.get("editors"))
                .and_then(Value::as_object)
                .cloned()
                .unwrap_or_default(),
            rest: m.map(rest_of_meta).unwrap_or_default(),
        }
    }
}

/// 完全削除の確かめ（0013 の5）: 見本は見本の名前（前後の空白を除き NFC で比べる）、顧客の世帯は顧客番号。
/// 空の確かめはどちらでも断る（見本の表示の番号は空なので、空どうしの一致で確かめが抜けないように。0247 の1）
fn delete_confirmed(confirm: &str, customer_no: &str, label: &Label) -> bool {
    let typed = confirm.trim();
    if typed.is_empty() {
        return false;
    }
    match &label.sample {
        Some(info) => {
            let name = numbering::sample_name_key(&info.name);
            !name.is_empty() && numbering::sample_name_key(typed) == name
        }
        None => !customer_no.is_empty() && typed == customer_no,
    }
}

/// 世帯ファイルの `meta.sample`（一覧の欄の見本の中身から `changed` を除いた物。0247 の1）
fn sample_meta(info: &SampleInfo) -> Value {
    let mut v = serde_json::to_value(info).expect("見本の中身の JSON");
    if let Some(m) = v.as_object_mut() {
        m.remove("changed");
    }
    v
}

/// meta のうち、本体が書き直さない欄
fn rest_of_meta(m: &serde_json::Map<String, Value>) -> serde_json::Map<String, Value> {
    m.iter()
        .filter(|(k, _)| !META_WRITTEN.contains(&k.as_str()))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect()
}

/// 世帯ファイルの本文（変換する前のまま）から一覧の欄を作り直す。要約は空、作った日・直した日は保存した日時
fn catalog_from_body(v: &Value) -> CatalogEntry {
    let meta = v.get("meta");
    let saved = meta
        .and_then(|m| m.get("savedAt"))
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let (customer_no, mut label) = numbering::label_from_meta(meta);
    // 自分で作った見本は、本文と最初の状態を比較して「変わっている」を決め直す（変換の前の本文なので、今の版へ変換してから。0247 の6）
    if let Some(info) = label.sample.as_mut().filter(|i| i.origin.is_none()) {
        let version = meta
            .and_then(|m| m.get("formatVersion"))
            .and_then(Value::as_str)
            .unwrap_or("0.1");
        info.changed = match migrate::upgrade(version, v.clone()) {
            Ok(Value::Object(m)) => sample_changed(&m, m.get(SAMPLE_INITIAL)),
            _ => v.get(SAMPLE_INITIAL).is_some(),
        };
    }
    CatalogEntry {
        label,
        customer_no,
        summary: String::new(),
        created_at: saved.clone(),
        updated_at: saved,
    }
}

/// 見本の移行の結果
struct SampleMigration {
    /// 前の形から直した見本の内部ID
    migrated: Vec<String>,
    /// 名前を直した見本
    renamed: Vec<SampleRename>,
}

/// 一覧の欄の見本を新しい形にそろえる（0247 の8）。前の形（見本番号つき）の見本と、世帯ファイルから作り直した見本（`fresh`）は、
/// 表示の番号を空にし、名前がほかの見本と重なれば後ろに「（2）」「（3）」…を付ける（内部ID の順。新しい形の見本の名前はそのまま）。
/// セットの見本を直した版（出どころあり）は元の見本と同じ名前を持つので、重なりに数えない。何度流しても同じ結果
fn migrate_sample_entries(
    entries: &mut BTreeMap<String, CatalogEntry>,
    fresh: &[String],
) -> SampleMigration {
    let needs = |id: &String, e: &CatalogEntry| {
        e.label
            .sample
            .as_ref()
            .is_some_and(|x| x.is_legacy() || fresh.contains(id))
    };
    let mut taken: std::collections::HashSet<String> = entries
        .iter()
        .filter(|(id, e)| !needs(id, e))
        .filter_map(|(_, e)| e.label.sample.as_ref())
        .filter(|x| x.origin.is_none())
        .map(|x| numbering::sample_name_key(&x.name))
        .collect();
    let mut migrated = vec![];
    let mut renamed = vec![];
    for (id, e) in entries.iter_mut() {
        if !needs(id, e) {
            continue;
        }
        let Some(info) = e.label.sample.as_mut() else {
            continue;
        };
        if info.is_legacy() {
            migrated.push(id.clone());
        }
        info.legacy_no = None;
        e.customer_no = String::new();
        if info.origin.is_some() {
            continue;
        }
        let name = numbering::unique_sample_name(&info.name, &mut taken);
        if name != info.name {
            renamed.push(SampleRename {
                from: std::mem::replace(&mut info.name, name.clone()),
                to: name,
            });
        }
    }
    SampleMigration { migrated, renamed }
}

struct OpenState {
    parent_revision: String,
    generation: u64,
    read_only: bool,
    carry: MetaCarry,
    /// 分岐を見つけたときに残した、こちらの保存の写し（0011 の7・0023 の7）
    conflict: Option<PathBuf>,
    /// 事務所で共有しているとき、作った世帯の一覧の欄のファイルを書けなかったときの中身（次の保存で書く。0273）
    card_pending: Option<office::Card>,
}

/// 改訂の履歴で、同じメンバーの続けての保存を1行にまとめる時間（秒。0023 の6）
const REVISION_MERGE_SECS: i64 = 30 * 60;
/// 改訂の履歴の行の上限（古い行から消す）
const MAX_REVISIONS: usize = 500;

#[derive(Default)]
struct Inner {
    session: Option<Session>,
    needs_recovery: bool,
    first_run: bool,
    opened: HashMap<String, OpenState>,
    fail: FailPoint,
    /// 事務所データを開いたときの見本の移行・一覧の作り直しで直した名前（この起動の間だけ持つ。0247 の8）
    sample_renames: Vec<SampleRename>,
}

pub struct Store {
    root: PathBuf,
    secrets: Box<dyn SecretStore>,
    clock: Box<dyn Clock>,
    app_version: String,
    exclude_keys_from_os_backup: bool,
    inner: Mutex<Inner>,
    /// 試験用: この PC の中の事務所の鍵の入れ替えを、指定の段階の後で止める（途中で落ちた代わり。0 は止めない）
    rekey_stop: std::sync::atomic::AtomicU8,
    /// 試験用: 世帯の一覧の欄（事務所データ・共有の一覧の欄のファイル）の書き込みを失敗させる（0273）
    list_fail: std::sync::atomic::AtomicBool,
}

/// この PC の中の事務所の鍵を入れ替えている途中の、新しい鍵の保管庫の項目（アカウント名 `<事務所ID>.next`。0024）
fn next_account(office_id: &str) -> String {
    format!("{office_id}.next")
}

// ---- 日付（UTC） ----

fn civil(days: i64) -> (i64, u32, u32) {
    // 1970-01-01 からの日数 → 年月日（よく知られた暦の計算）
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let m = i64::from(m);
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + i64::from(d) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn date_of(unix: i64) -> String {
    let (y, m, d) = civil(unix.div_euclid(86_400));
    format!("{y:04}-{m:02}-{d:02}")
}

fn iso_of(unix: i64) -> String {
    let s = unix.rem_euclid(86_400);
    format!(
        "{}T{:02}:{:02}:{:02}Z",
        date_of(unix),
        s / 3600,
        s / 60 % 60,
        s % 60
    )
}

/// "YYYY-MM-DD" → 1970-01-01 からの日数
fn parse_date(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return None;
    }
    let y = s[0..4].parse().ok()?;
    let m = s[5..7].parse().ok()?;
    let d = s[8..10].parse().ok()?;
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    Some(days_from_civil(y, m, d))
}

/// 自分で書いた ISO 8601（`YYYY-MM-DDTHH:MM:SSZ`）→ 1970-01-01 からの秒
fn parse_iso(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() != 20 || b[10] != b'T' || b[13] != b':' || b[16] != b':' || b[19] != b'Z' {
        return None;
    }
    let d = parse_date(&s[..10])?;
    let h: i64 = s[11..13].parse().ok()?;
    let m: i64 = s[14..16].parse().ok()?;
    let sec: i64 = s[17..19].parse().ok()?;
    Some(d * 86_400 + h * 3600 + m * 60 + sec)
}

// ---- 検査 ----

/// 表示用の顧客番号の書式（英数字・ハイフン・下線、16字まで。氏名は入れない。0012）
pub fn valid_customer_no(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 16
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}

fn valid_summary(s: &str) -> bool {
    s.chars().count() <= MAX_SUMMARY && !s.chars().any(char::is_control)
}

fn parse_body(body: &str) -> Result<serde_json::Map<String, Value>, StoreError> {
    if body.len() > MAX_BODY {
        return Err(StoreError::BODY);
    }
    match serde_json::from_str::<Value>(body) {
        Ok(Value::Object(m)) => Ok(m),
        _ => Err(StoreError::BODY),
    }
}

fn read_json<T: for<'de> Deserialize<'de>>(p: &Path) -> Result<Option<T>, StoreError> {
    match fs::read(p) {
        Ok(b) => serde_json::from_slice(&b)
            .map(Some)
            .map_err(|_| StoreError::CORRUPT),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err(StoreError::IO),
    }
}

fn write_json<T: Serialize>(p: &Path, v: &T) -> Result<(), StoreError> {
    atomic::replace(
        p,
        &serde_json::to_vec_pretty(v).expect("JSON"),
        FailPoint::None,
    )?;
    Ok(())
}

fn encode_office(data: &OfficeData, office_id: &str, master: &[u8; 32]) -> Vec<u8> {
    let body = Zeroizing::new(serde_json::to_vec(data).expect("事務所データの JSON"));
    seal_office_raw(&body, OFFICE_FORMAT_VERSION, office_id, master)
}

/// 事務所データの本文のバイト列を、見出しの形式の版を指定して暗号化する
fn seal_office_raw(body: &[u8], version: &str, office_id: &str, master: &[u8; 32]) -> Vec<u8> {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct H<'a> {
        cipher: &'a str,
        format: &'a str,
        format_version: &'a str,
        nonce: String,
        office_id: &'a str,
    }
    let nonce = crypto::random_nonce();
    let h = H {
        cipher: crypto::CIPHER,
        format: OFFICE_FORMAT,
        format_version: version,
        nonce: crypto::hex_encode(&nonce),
        office_id,
    };
    let k = crypto::derive(master, purpose::OFFICE_DATA);
    container::seal(OFFICE_MAGIC, &container::header_json(&h), &k, &nonce, body)
}

/// 事務所データの暗号を外した本文のバイト列（読み直さない）と、見出しの形式の版（版の無い古いファイルは 0.1）
fn open_office_raw(
    bytes: &[u8],
    master: &[u8; 32],
) -> Result<(Zeroizing<Vec<u8>>, String), StoreError> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct H {
        cipher: String,
        format: String,
        #[serde(default)]
        format_version: Option<String>,
        nonce: String,
    }
    let p = container::split(OFFICE_MAGIC, bytes)?;
    let h: H = serde_json::from_slice(p.header).map_err(|_| StoreError::CORRUPT)?;
    if h.format != OFFICE_FORMAT || h.cipher != crypto::CIPHER {
        return Err(StoreError::CORRUPT);
    }
    let nonce: [u8; NONCE_LEN] = crypto::hex_array(&h.nonce).ok_or(StoreError::CORRUPT)?;
    let k = crypto::derive(master, purpose::OFFICE_DATA);
    let body = crypto::open(&k, &nonce, p.aad, p.ciphertext)?;
    Ok((body, h.format_version.unwrap_or_else(|| "0.1".into())))
}

/// 見本番号を無くす移行（0247 の8）の前の事務所データを残すファイル（暗号化のまま。1回だけ書き、後から書き換えない）。
/// 前の版のアプリに戻すときは、アプリを閉じてこのファイルを office.lpod に置き換える
pub const OFFICE_BEFORE_SAMPLE_MIGRATION: &str = "office.lpod.before-0.3";

fn decode_office(bytes: &[u8], master: &[u8; 32]) -> Result<OfficeData, StoreError> {
    decode_office_versioned(bytes, master).map(|(d, _)| d)
}

/// 事務所データと、その形式の版（見出しに版の無い古いファイルは 0.1）
fn decode_office_versioned(
    bytes: &[u8],
    master: &[u8; 32],
) -> Result<(OfficeData, String), StoreError> {
    let (body, version) = open_office_raw(bytes, master)?;
    let data = serde_json::from_slice(&body).map_err(|_| StoreError::CORRUPT)?;
    Ok((data, version))
}

/// 世帯ファイルの名前から世帯ID（`<ID>.lphf`・`.prev`・`.tmp-*`）
fn household_id_of(file_name: &str) -> Option<&str> {
    let id = file_name.get(..36)?;
    let rest = &file_name[36..];
    let ext = format!(".{HOUSEHOLD_EXT}");
    (crypto::is_uuid(id) && rest.starts_with(&ext)).then_some(id)
}

impl Store {
    /// データフォルダ `root` を使う。まだ何も読まない（最初の [`Store::status`] で準備する）
    pub fn new(
        root: PathBuf,
        secrets: impl SecretStore + 'static,
        clock: impl Clock + 'static,
        app_version: &str,
    ) -> Store {
        Store {
            root,
            secrets: Box::new(secrets),
            clock: Box::new(clock),
            app_version: app_version.to_owned(),
            exclude_keys_from_os_backup: false,
            inner: Mutex::new(Inner::default()),
            rekey_stop: std::sync::atomic::AtomicU8::new(0),
            list_fail: std::sync::atomic::AtomicBool::new(false),
        }
    }

    /// 試験用: 世帯の一覧の欄（事務所データ・共有の一覧の欄のファイル）の書き込みを失敗させる（書けない同期フォルダ・ディスクの代わり。0273）
    #[doc(hidden)]
    pub fn set_list_fail_for_test(&self, fail: bool) {
        self.list_fail
            .store(fail, std::sync::atomic::Ordering::SeqCst);
    }

    /// 試験用: この PC の中の事務所の鍵の入れ替えを、`step` 段目の後で止める（1: 新しい鍵を保管庫へ、2: 事務所データ、3: 鍵置き場、4: 保管庫の鍵）
    #[doc(hidden)]
    pub fn set_rekey_stop_for_test(&self, step: u8) {
        self.rekey_stop
            .store(step, std::sync::atomic::Ordering::SeqCst);
    }

    /// 鍵置き場のフォルダを OS のバックアップから外す（0013 の4。Mac は OS のバックアップの除外の印）。アプリ本体だけが使う
    pub fn exclude_keys_from_os_backup(mut self) -> Store {
        self.exclude_keys_from_os_backup = true;
        self
    }

    /// 試験用: 次からの保存を、指定の段階で止める
    #[doc(hidden)]
    pub fn set_fail_point(&self, fp: FailPoint) {
        self.lock().fail = fp;
    }

    /// 試験用: 今の事務所データを、見出しの形式の版だけを変えて書き直す（新しい版のアプリが書いた事務所データの代わり）
    #[doc(hidden)]
    pub fn write_office_version_for_test(&self, version: &str) -> Result<(), StoreError> {
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct H<'a> {
            cipher: &'a str,
            format: &'a str,
            format_version: &'a str,
            nonce: String,
            office_id: &'a str,
        }
        let mut g = self.lock();
        let s = Self::session(&mut g)?;
        let nonce = crypto::random_nonce();
        let h = H {
            cipher: crypto::CIPHER,
            format: OFFICE_FORMAT,
            format_version: version,
            nonce: crypto::hex_encode(&nonce),
            office_id: &s.office_id,
        };
        let body = serde_json::to_vec(&s.data).map_err(|_| StoreError::IO)?;
        let k = crypto::derive(&s.master, purpose::OFFICE_DATA);
        let bytes = container::seal(OFFICE_MAGIC, &container::header_json(&h), &k, &nonce, &body);
        atomic::replace(&self.office_data_path(), &bytes, FailPoint::None)?;
        Ok(())
    }

    /// 試験用: 今の事務所データの中身（JSON）。前の版の形の事務所データを作るのに使う
    #[doc(hidden)]
    pub fn office_json_for_test(&self) -> Result<Value, StoreError> {
        let mut g = self.lock();
        let s = Self::session(&mut g)?;
        serde_json::to_value(&s.data).map_err(|_| StoreError::IO)
    }

    /// 試験用: 事務所データの中身（JSON）を、見出しの形式の版を指定して書く（前の版のアプリが書いた事務所データの代わり）。
    /// 開いている状態は変えない（読み直すには開き直す）
    #[doc(hidden)]
    pub fn write_office_json_for_test(
        &self,
        data: &Value,
        version: &str,
    ) -> Result<(), StoreError> {
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct H<'a> {
            cipher: &'a str,
            format: &'a str,
            format_version: &'a str,
            nonce: String,
            office_id: &'a str,
        }
        let mut g = self.lock();
        let s = Self::session(&mut g)?;
        let nonce = crypto::random_nonce();
        let h = H {
            cipher: crypto::CIPHER,
            format: OFFICE_FORMAT,
            format_version: version,
            nonce: crypto::hex_encode(&nonce),
            office_id: &s.office_id,
        };
        let body = serde_json::to_vec(data).map_err(|_| StoreError::IO)?;
        let k = crypto::derive(&s.master, purpose::OFFICE_DATA);
        let bytes = container::seal(OFFICE_MAGIC, &container::header_json(&h), &k, &nonce, &body);
        atomic::replace(&self.office_data_path(), &bytes, FailPoint::None)?;
        Ok(())
    }

    /// 試験用: 事務所データの形のファイル（今・直前の世代・一時ファイル・毎日の写し）の暗号を、この PC の親鍵で外した本文。開けなければ None
    #[doc(hidden)]
    pub fn open_office_bytes_for_test(&self, bytes: &[u8]) -> Option<Vec<u8>> {
        let mut g = self.lock();
        let s = Self::session(&mut g).ok()?;
        open_office_raw(bytes, &s.master)
            .ok()
            .map(|(b, _)| b.to_vec())
    }

    /// 試験用: 共有フォルダの明細の辞書のファイル（メンバーごと。読むときに外す前の中身そのまま）
    #[doc(hidden)]
    pub fn shared_statement_dicts_for_test(&self) -> Vec<crate::statement_dict::StatementOffice> {
        let mut g = self.lock();
        let Ok(s) = Self::session(&mut g) else {
            return vec![];
        };
        s.shared
            .as_ref()
            .map(|sh| sh.read_statement_dicts())
            .unwrap_or_default()
    }

    /// 試験用: 今の事務所データのファイルの形式の版（見出しの版）
    #[doc(hidden)]
    pub fn office_version_for_test(&self) -> Result<String, StoreError> {
        let mut g = self.lock();
        let s = Self::session(&mut g)?;
        let b = fs::read(self.office_data_path()).map_err(|_| StoreError::IO)?;
        Ok(decode_office_versioned(&b, &s.master)?.1)
    }

    /// 試験用: 移行の前の事務所データの写しの中身（JSON）と形式の版（無ければ None）
    #[doc(hidden)]
    pub fn office_before_migration_for_test(&self) -> Result<Option<(Value, String)>, StoreError> {
        let mut g = self.lock();
        let s = Self::session(&mut g)?;
        let Ok(b) = fs::read(self.root.join(OFFICE_BEFORE_SAMPLE_MIGRATION)) else {
            return Ok(None);
        };
        let (body, version) = open_office_raw(&b, &s.master)?;
        Ok(Some((
            serde_json::from_slice(&body).map_err(|_| StoreError::CORRUPT)?,
            version,
        )))
    }

    /// 試験用: 開いている状態を忘れる（アプリを閉じて開き直した代わり）
    #[doc(hidden)]
    pub fn forget_session(&self) {
        let mut g = self.lock();
        *g = Inner::default();
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|p| p.into_inner())
    }

    fn now(&self) -> i64 {
        self.clock.now_unix()
    }

    fn households_dir(&self) -> PathBuf {
        self.root.join(HOUSEHOLDS_DIR)
    }

    fn household_path(&self, id: &str) -> PathBuf {
        debug_assert!(crypto::is_uuid(id));
        self.households_dir().join(format!("{id}.{HOUSEHOLD_EXT}"))
    }

    fn vault_path(&self) -> PathBuf {
        self.root.join(KEYS_DIR).join(VAULT_FILE)
    }

    fn office_data_path(&self) -> PathBuf {
        self.root.join(OFFICE_DATA_FILE)
    }

    // ---- 準備 ----

    /// 状態（初回は事務所データ・親鍵・鍵置き場を作る。起動時の片付けと毎日のバックアップもここで行う）
    pub fn status(&self) -> Result<Status, StoreError> {
        let mut g = self.lock();
        if g.session.is_none() {
            self.load(&mut g)?;
        }
        let mut st = self.status_of(&g);
        st.sample_renames = g.sample_renames.clone();
        Ok(st)
    }

    fn status_of(&self, g: &Inner) -> Status {
        let today = self.now().div_euclid(86_400);
        let (pending, done) = g.session.as_ref().map_or((0, 0), |s| {
            let p = s
                .data
                .deletions
                .iter()
                .filter(|d| parse_date(&d.on).is_none_or(|on| today - on < KEY_BACKUP_DAYS))
                .count();
            (p, s.data.deletions.len() - p)
        });
        Status {
            state: if g.session.is_some() {
                StatusState::Ready
            } else {
                StatusState::NeedsRecovery
            },
            first_run: g.first_run,
            office_too_new: g.session.as_ref().is_some_and(|s| s.office_too_new),
            recovery_acknowledged: g.session.as_ref().is_some_and(|s| match &s.shared {
                // 事務所で共有しているときは、事務所の復元キー（今の親鍵）を保管したか（0023 の5）
                Some(sh) => sh.recovery_acknowledged(),
                None => s.data.recovery.acknowledged_at.is_some(),
            }),
            recovery_verified_at: g.session.as_ref().and_then(|s| match &s.shared {
                Some(sh) => sh.recovery_verified_at(),
                None => s.data.recovery.verified_at.clone(),
            }),
            last_opened: g.session.as_ref().and_then(|s| s.data.last_opened.clone()),
            deletions_pending: pending,
            deletions_completed: done,
            sample_renames: vec![],
        }
    }

    fn device_id(&self) -> Result<String, StoreError> {
        let p = self.root.join(DEVICE_FILE);
        if let Some(d) = read_json::<DeviceFile>(&p)? {
            if crypto::is_uuid(&d.device_id) {
                return Ok(d.device_id);
            }
        }
        let d = DeviceFile {
            device_id: crypto::new_uuid(),
        };
        write_json(&p, &d)?;
        Ok(d.device_id)
    }

    fn master_of(&self, office_id: &str) -> Result<Option<Key>, StoreError> {
        Ok(match self.secrets.get(office_id)? {
            Some(s) => Some(crypto::key_from_hex(s.trim()).ok_or(StoreError::NEEDS_RECOVERY)?),
            None => None,
        })
    }

    fn ensure_keys_dir(&self) -> Result<(), StoreError> {
        let dir = self.root.join(KEYS_DIR);
        if !dir.exists() {
            fs::create_dir_all(dir.join(KEY_BACKUPS_DIR))?;
            if self.exclude_keys_from_os_backup {
                exclude_from_os_backup(&dir);
            }
        }
        Ok(())
    }

    fn load(&self, g: &mut Inner) -> Result<(), StoreError> {
        fs::create_dir_all(&self.root)?;
        let device_id = self.device_id()?;
        let office_path = self.root.join(OFFICE_FILE);
        let office_id = match read_json::<OfficeFile>(&office_path)? {
            Some(o) if crypto::is_uuid(&o.office_id) => o.office_id,
            Some(_) => return Err(StoreError::CORRUPT),
            None => {
                // office.json だけが消えた: 鍵置き場の見出しから事務所IDを戻す
                let from_vault = fs::read(self.vault_path())
                    .ok()
                    .and_then(|b| Vault::peek_office_id(&b).ok());
                match from_vault {
                    Some(id) if crypto::is_uuid(&id) => {
                        write_json(
                            &office_path,
                            &OfficeFile {
                                format: "lifeplan.office".into(),
                                format_version: "0.1".into(),
                                office_id: id.clone(),
                            },
                        )?;
                        id
                    }
                    _ => return self.create_office(g, &device_id),
                }
            }
        };
        // この PC の中の事務所の鍵の入れ替えが途中で止まっていたら、続きから終える（0024）
        if let Some(next) = self.secrets.get(&next_account(&office_id))? {
            self.finish_rekey(&office_id, &next)?;
        }
        let Some(master) = self.master_of(&office_id)? else {
            g.needs_recovery = true;
            return Ok(());
        };
        self.open_office(g, office_id, device_id, master)
    }

    /// この PC の中の事務所の鍵（親鍵）を入れ替える（1人の FP が複数の PC で使う同期フォルダの鍵にそろえる。0024）。
    /// 世帯の鍵はそのままで、鍵置き場の包みと事務所データを新しい鍵で書き直す。順番は「新しい鍵を保管庫の別の項目へ → 事務所データ →
    /// 鍵置き場 → 保管庫の鍵 → 別の項目を消す」。途中で止まっても、次の起動で [`Store::finish_rekey`] が続きから終える
    /// （どのファイルも古い鍵か新しい鍵のどちらかで開けるので、壊れない）
    fn adopt_local_master(&self, s: &mut Session, new: &Key) -> Result<(), StoreError> {
        if **new == *s.master {
            return Ok(());
        }
        let stop = self.rekey_stop.load(std::sync::atomic::Ordering::SeqCst);
        let halt = |step: u8| {
            if stop == step {
                Err(StoreError::IO)
            } else {
                Ok(())
            }
        };
        let hex = Zeroizing::new(crypto::hex_encode(new.as_ref()));
        let next = next_account(&s.office_id);
        self.secrets.set(&next, &hex)?;
        halt(1)?;
        let vault = s.vault.rekeyed(&s.master, new, &crypto::new_uuid())?;
        let office_bytes = encode_office(&s.data, &s.office_id, new);
        atomic::replace(&self.office_data_path(), &office_bytes, FailPoint::None)?;
        // 移行の前の事務所データの写しも新しい鍵で包み直す（中身と形式の版はそのまま。前の版に戻すときに開けるように）
        let before = self.root.join(OFFICE_BEFORE_SAMPLE_MIGRATION);
        if let Ok((body, version)) = fs::read(&before)
            .map_err(|_| StoreError::IO)
            .and_then(|b| open_office_raw(&b, &s.master))
        {
            let _ = atomic::replace_no_prev(
                &before,
                &seal_office_raw(&body, &version, &s.office_id, new),
            );
        }
        halt(2)?;
        let vault_bytes = vault.encode(new);
        atomic::replace(&self.vault_path(), &vault_bytes, FailPoint::None)?;
        halt(3)?;
        self.secrets.set(&s.office_id, &hex)?;
        halt(4)?;
        let _ = self.secrets.delete(&next);
        s.master = new.clone();
        s.office_seen = Some(Seen::of(&office_bytes, s.data.households.keys()));
        s.vault_seen = Some(Seen::of(&vault_bytes, vault.household_ids()));
        s.vault = vault;
        Ok(())
    }

    /// 鍵の入れ替えの続き: 事務所データと鍵置き場を、古い鍵か新しい鍵のどちらかで開き、新しい鍵で書き直して保管庫の鍵を入れ替える。
    /// どちらでも開けないときは何もしない（復元キーで戻す）
    fn finish_rekey(&self, office_id: &str, next_hex: &str) -> Result<(), StoreError> {
        let next = crypto::key_from_hex(next_hex.trim()).ok_or(StoreError::CORRUPT)?;
        let old = self.master_of(office_id).ok().flatten();
        let keys: Vec<Key> = std::iter::once(next.clone()).chain(old).collect();
        let vp = self.vault_path();
        let op = self.office_data_path();
        atomic::recover(&vp, |b| {
            keys.iter()
                .any(|k| Vault::decode(b, k).is_ok())
                .then_some(0)
        })?;
        atomic::recover(&op, |b| {
            keys.iter()
                .any(|k| decode_office(b, k).is_ok())
                .then_some(0)
        })?;
        let vault_bytes = fs::read(&vp).ok();
        let vault = vault_bytes.as_ref().and_then(|b| {
            keys.iter().find_map(|k| {
                Vault::decode(b, k).ok().map(|v| {
                    if **k == *next {
                        Ok(v)
                    } else {
                        v.rekeyed(k, &next, &crypto::new_uuid())
                    }
                })
            })
        });
        let data = fs::read(&op)
            .ok()
            .and_then(|b| keys.iter().find_map(|k| decode_office(&b, k).ok()));
        let (Some(vault), Some(data)) = (vault, data) else {
            return Ok(());
        };
        let vault = vault?;
        atomic::replace(
            &op,
            &encode_office(&data, office_id, &next),
            FailPoint::None,
        )?;
        atomic::replace(&vp, &vault.encode(&next), FailPoint::None)?;
        self.secrets.set(
            office_id,
            &Zeroizing::new(crypto::hex_encode(next.as_ref())),
        )?;
        let _ = self.secrets.delete(&next_account(office_id));
        Ok(())
    }

    /// 初回: 事務所ID・親鍵（保管庫へ）・空の鍵置き場・事務所データを作る
    fn create_office(&self, g: &mut Inner, device_id: &str) -> Result<(), StoreError> {
        let office_id = crypto::new_uuid();
        let master = crypto::random_key();
        self.secrets.set(
            &office_id,
            &Zeroizing::new(crypto::hex_encode(master.as_ref())),
        )?;
        self.ensure_keys_dir()?;
        let vault = Vault::new(&office_id, &crypto::new_uuid());
        let vault_bytes = vault.encode(&master);
        atomic::replace(&self.vault_path(), &vault_bytes, FailPoint::None)?;
        let data = OfficeData::new(device_id);
        let office_bytes = encode_office(&data, &office_id, &master);
        atomic::replace(&self.office_data_path(), &office_bytes, FailPoint::None)?;
        // 最後に事務所IDを書く（ここまでで止まったら、次の起動で作り直す）
        write_json(
            &self.root.join(OFFICE_FILE),
            &OfficeFile {
                format: "lifeplan.office".into(),
                format_version: "0.1".into(),
                office_id: office_id.clone(),
            },
        )?;
        g.first_run = true;
        g.needs_recovery = false;
        g.session = Some(Session {
            office_id,
            device_id: device_id.to_owned(),
            master,
            vault_seen: Some(Seen::of(&vault_bytes, vault.household_ids())),
            office_seen: Some(Seen::of(&office_bytes, data.households.keys())),
            vault,
            data,
            shared: None,
            share_problem: None,
            office_too_new: false,
        });
        self.daily_backup(g.session.as_ref().unwrap());
        Ok(())
    }

    fn open_office(
        &self,
        g: &mut Inner,
        office_id: String,
        device_id: String,
        master: Key,
    ) -> Result<(), StoreError> {
        self.ensure_keys_dir()?;
        // 起動時の片付け（鍵置き場・事務所データ）。開けることを確かめてから戻す
        let m = master.clone();
        atomic::recover(&self.vault_path(), |b| Vault::decode(b, &m).ok().map(|_| 0))?;
        let (vault, vault_seen) = match fs::read(self.vault_path()) {
            Ok(b) => match Vault::decode(&b, &master) {
                Ok(v) => {
                    let seen = Seen::of(&b, v.household_ids());
                    (v, seen)
                }
                Err(StoreError::WRONG_MASTER) => {
                    g.needs_recovery = true;
                    return Ok(());
                }
                Err(e) => return Err(e),
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                // 鍵置き場が無い: 世帯ファイルも無ければ作り直す。世帯ファイルがあるのに無いなら壊れ（勝手に作り直さない）
                if self.household_files().is_empty() {
                    let v = Vault::new(&office_id, &crypto::new_uuid());
                    let b = v.encode(&master);
                    atomic::replace(&self.vault_path(), &b, FailPoint::None)?;
                    let seen = Seen::of(&b, v.household_ids());
                    (v, seen)
                } else {
                    return Err(StoreError::CORRUPT);
                }
            }
            Err(_) => return Err(StoreError::IO),
        };
        atomic::recover(&self.office_data_path(), |b| {
            decode_office(b, &m).ok().map(|_| 0)
        })?;
        let (data, office_version, office_seen) = match fs::read(self.office_data_path()) {
            Ok(b) => {
                // 鍵置き場はこの親鍵で開けたので、開けない事務所データは壊れている（毎日のバックアップから戻せる。0279 の2）
                let (d, v) = decode_office_versioned(&b, &master)
                    .map_err(|_| StoreError::OFFICE_DATA_CORRUPT)?;
                let seen = Seen::of(&b, d.households.keys());
                (d, v, Some(seen))
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (
                OfficeData::new(&device_id),
                OFFICE_FORMAT_VERSION.to_owned(),
                None,
            ),
            Err(_) => return Err(StoreError::IO),
        };
        let mut s = Session {
            office_id,
            device_id,
            master,
            vault,
            data,
            shared: None,
            share_problem: None,
            office_too_new: office_version_too_new(&office_version),
            vault_seen: Some(vault_seen),
            office_seen,
        };
        // 世帯ファイルの片付け（今のファイルが無く、一時ファイルか .prev だけがある世帯も戻す）
        for id in self.household_files() {
            if let Ok((_, key)) = s.vault.unwrap_key(&s.master, &id) {
                let _ = atomic::recover(&self.household_path(&id), |b| {
                    container::open_household(b, &key)
                        .ok()
                        .map(|(h, _)| h.generation)
                });
            }
        }
        // 一覧に無い世帯ファイル（事務所データが古い世代に戻った場合など）を一覧に戻す（見本かどうかは世帯ファイルの meta.sample で
        // 見分ける。0247 の1）。前の形の見本（見本番号つき）は番号を外す（0247 の8）。どちらも、名前の重なりは「（2）」を付けて直す
        let missing: Vec<String> = self
            .household_files()
            .into_iter()
            .filter(|id| !s.data.households.contains_key(id) && s.vault.contains(id))
            .collect();
        let mut fresh: Vec<String> = vec![];
        let mut rebuilt = false;
        for id in missing {
            rebuilt = true;
            if let Some(entry) = self.catalog_from_file(&s, &id) {
                if entry.label.is_sample() {
                    fresh.push(id.clone());
                }
                s.data.households.insert(id, entry);
            }
        }
        let migration = migrate_sample_entries(&mut s.data.households, &fresh);
        // 新しい版の事務所データは書かない（一覧に戻すのも、移行も、この起動の間だけ）。移行だけのときは、書き込みに失敗しても
        // 起動を止めない（事務所データは前の形のまま残る。1回の差し替えで書くので、半分だけ直した形にはならない。次に書くときか
        // 次の起動で、同じ結果に直す）
        if !s.office_too_new {
            // 移行で書く前に、前の形の事務所データを1回だけ別名で残す（前の版のアプリに戻すため。直前の世代 .prev と毎日の写しは、
            // 次に事務所データを書いたとき・その日のうちに移行の後の形に入れ替わるので頼れない）。残せないときは移行を書かずに止める
            if !migration.migrated.is_empty() {
                self.keep_office_before_migration()?;
            }
            let written = if rebuilt {
                self.write_office(&mut s)?;
                true
            } else if !migration.migrated.is_empty() {
                self.write_office(&mut s).is_ok()
            } else {
                false
            };
            // この版で初めて開いた前の版（0.3 より前）の事務所データでは、一覧が正しいと分かっている今のうちに、一覧の作り直しで見本と顧客が
            // 入れ替わりうる世帯ファイルだけ meta を書き直す（0247 の8。世帯ファイルに触れない移行の例外。ふつうの保存と同じ差し替えで、
            // 直前の世代は残る）: meta.sample の無い見本（前の版で作った・登録した見本）と、前の見本番号の形の顧客番号を持つ顧客。
            // 書けなかった世帯は、次に保存したときに直る
            // 事務所データを先に 0.3 で書いてから（書けたときだけ）世帯ファイルを書く。次の起動で同じ世帯を書き直し続けないように
            let first_open = migrate::parse(&office_version).is_none_or(|v| v < (0, 3));
            let targets: Vec<(String, String, Label)> = if first_open {
                s.data
                    .households
                    .iter()
                    .filter(|(id, e)| {
                        migration.migrated.contains(id)
                            || (!e.label.is_sample()
                                && numbering::parse_sample_no(&e.customer_no).is_some())
                    })
                    .map(|(id, e)| (id.clone(), e.customer_no.clone(), e.label.clone()))
                    .collect()
            } else {
                vec![]
            };
            if !targets.is_empty()
                && (written
                    || (self.keep_office_before_migration().is_ok()
                        && self.write_office(&mut s).is_ok()))
            {
                let now = self.now();
                for (id, no, label) in targets {
                    // 0.87 からのファイルは、この版が一覧の欄から meta を書いているので触れない
                    let old_file = fs::read(self.household_path(&id))
                        .ok()
                        .and_then(|b| container::read_household_header(&b).ok())
                        .and_then(|h| migrate::parse(&h.format_version))
                        .is_some_and(|v| v < (0, 87));
                    if old_file {
                        let _ = self.write_meta_of(
                            &s,
                            &id,
                            &no,
                            &label,
                            FailPoint::None,
                            now,
                            InitialEdit::Keep,
                        );
                    }
                }
            }
        }
        g.sample_renames = migration.renamed;
        g.needs_recovery = false;
        // 事務所で共有しているときは、共有フォルダの名簿を開く（0023）
        self.activate_shared(&mut s);
        // 共有フォルダの世帯ファイル・世帯の鍵のファイルも、この PC の中と同じく起動時に片付ける（0279 の1）
        if let Some(sh) = &s.shared {
            sh.recover_files();
        }
        self.daily_backup(&s);
        g.session = Some(s);
        Ok(())
    }

    /// 移行の前の事務所データ（今の office.lpod のバイト列そのまま）を [`OFFICE_BEFORE_SAMPLE_MIGRATION`] に残す。もうあれば書かない
    fn keep_office_before_migration(&self) -> Result<(), StoreError> {
        let to = self.root.join(OFFICE_BEFORE_SAMPLE_MIGRATION);
        if to.exists() {
            return Ok(());
        }
        match fs::read(self.office_data_path()) {
            Ok(b) => {
                atomic::replace_no_prev(&to, &b)?;
                Ok(())
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err(StoreError::IO),
        }
    }

    /// 世帯ファイルの本文から一覧の欄を作り直す（見本かどうかは `meta.sample`。0247 の1）
    fn catalog_from_file(&self, s: &Session, id: &str) -> Option<CatalogEntry> {
        let bytes = fs::read(self.household_path(id)).ok()?;
        let (_, key) = s.vault.unwrap_key(&s.master, id).ok()?;
        let (_, body) = container::open_household(&bytes, &key).ok()?;
        let v: Value = serde_json::from_slice(&body).ok()?;
        Some(catalog_from_body(&v))
    }

    /// データフォルダの世帯ファイルの世帯ID（今のファイル・.prev・一時ファイルのどれかがあるもの）
    fn household_files(&self) -> Vec<String> {
        let mut ids: Vec<String> = fs::read_dir(self.households_dir())
            .map(|rd| {
                rd.filter_map(|e| e.ok())
                    .filter_map(|e| {
                        household_id_of(&e.file_name().to_string_lossy()).map(str::to_owned)
                    })
                    .collect()
            })
            .unwrap_or_default();
        ids.sort();
        ids.dedup();
        ids
    }

    /// 鍵置き場を書く。書く前にディスクの指紋を最後に読んだ・書いたときと比較し、ほかの書き手が書いていたら読み直して合わせる（0273）
    fn write_vault(&self, s: &mut Session) -> Result<(), StoreError> {
        let p = self.vault_path();
        if let Ok(disk) = fs::read(&p) {
            if s.vault_seen.as_ref().map(|x| x.digest.as_str()) != Some(&crypto::digest(&disk)) {
                self.merge_vault(s, &disk);
            }
        }
        let bytes = s.vault.encode(&s.master);
        atomic::replace(&p, &bytes, FailPoint::None)?;
        s.vault_seen = Some(Seen::of(&bytes, s.vault.household_ids()));
        Ok(())
    }

    /// 鍵置き場を、ほかの書き手が書いたディスクの中身と合わせる（0273）。
    /// - ディスクにだけある世帯の鍵: 最後に読んだときに無かった（ほかの書き手が足した）ものを入れる。あった物はこちらで外した物なので入れない
    /// - こちらにだけある世帯の鍵: 残す（ほかの書き手は知らなかっただけかもしれない）。ディスクの事務所データに削除の記録がある世帯だけ外す
    ///
    /// この PC の親鍵で開けないとき（壊れ・入れ替えの途中）は合わせない（今までどおり書く）
    fn merge_vault(&self, s: &mut Session, disk: &[u8]) {
        let Ok(theirs) = Vault::decode(disk, &s.master) else {
            return;
        };
        let seen = s
            .vault_seen
            .as_ref()
            .map(|x| x.ids.clone())
            .unwrap_or_default();
        let ours: Vec<String> = s.vault.household_ids().cloned().collect();
        s.vault.take_from(&theirs, |id| !seen.contains(id));
        if ours.iter().any(|id| !theirs.contains(id)) {
            let gone = self.deleted_on_disk(s);
            for id in ours
                .iter()
                .filter(|id| !theirs.contains(id) && gone.contains(*id))
            {
                s.vault.remove(id);
            }
        }
    }

    /// ディスクの事務所データにある削除の記録（世帯の内部ID）。開けなければ空
    fn deleted_on_disk(&self, s: &Session) -> std::collections::HashSet<String> {
        fs::read(self.office_data_path())
            .ok()
            .and_then(|b| decode_office(&b, &s.master).ok())
            .map(|d| d.deletions.into_iter().map(|x| x.household_id).collect())
            .unwrap_or_default()
    }

    /// 事務所データを書く。書く前にディスクの指紋を最後に読んだ・書いたときと比較し、ほかの書き手が書いていたら読み直して合わせる（0273）
    fn write_office(&self, s: &mut Session) -> Result<(), StoreError> {
        // このアプリより新しい版の事務所データは書かない（知らない欄を消さないように。0222）
        if s.office_too_new {
            return Err(StoreError::OFFICE_DATA_TOO_NEW);
        }
        if self.list_fail.load(std::sync::atomic::Ordering::SeqCst) {
            return Err(StoreError::IO);
        }
        let p = self.office_data_path();
        if let Ok(disk) = fs::read(&p) {
            if s.office_seen.as_ref().map(|x| x.digest.as_str()) != Some(&crypto::digest(&disk)) {
                self.merge_office(s, &disk);
            }
        }
        let bytes = encode_office(&s.data, &s.office_id, &s.master);
        atomic::replace(&p, &bytes, FailPoint::None)?;
        s.office_seen = Some(Seen::of(&bytes, s.data.households.keys()));
        Ok(())
    }

    /// 共有の一覧の欄のファイルを書く（試験用の失敗を挟む。0273）
    fn write_card(
        &self,
        sh: &shared::Shared,
        id: &str,
        card: &office::Card,
    ) -> Result<(), StoreError> {
        if self.list_fail.load(std::sync::atomic::Ordering::SeqCst) {
            return Err(StoreError::IO);
        }
        sh.write_card(id, card)
    }

    /// 事務所データの世帯の一覧・削除の記録・次の番号を、ほかの書き手が書いたディスクの中身と合わせる（0273。決まりは鍵置き場と同じ。
    /// 両方にある世帯は、新しく直した方の欄を残す）。ほかの設定はこちらの値のまま。開けない・新しい版のときは合わせない
    fn merge_office(&self, s: &mut Session, disk: &[u8]) {
        let Ok((theirs, version)) = decode_office_versioned(disk, &s.master) else {
            return;
        };
        if office_version_too_new(&version) {
            return;
        }
        let seen = s
            .office_seen
            .as_ref()
            .map(|x| x.ids.clone())
            .unwrap_or_default();
        let d = &mut s.data;
        for x in &theirs.deletions {
            if !d.deletions.iter().any(|y| y.household_id == x.household_id) {
                d.deletions.push(x.clone());
            }
        }
        let gone: std::collections::HashSet<&str> = theirs
            .deletions
            .iter()
            .map(|x| x.household_id.as_str())
            .collect();
        d.households
            .retain(|id, _| theirs.households.contains_key(id) || !gone.contains(id.as_str()));
        for (id, e) in theirs.households {
            match d.households.get_mut(&id) {
                Some(mine) => {
                    if e.updated_at > mine.updated_at {
                        *mine = e;
                    }
                }
                None if !seen.contains(&id) && !gone.contains(id.as_str()) => {
                    d.households.insert(id, e);
                }
                None => {}
            }
        }
        d.numbering.next_serial = d.numbering.next_serial.max(theirs.numbering.next_serial);
        for (code, n) in theirs.numbering.next_by_category {
            let mine = d.numbering.next_by_category.entry(code).or_insert(n);
            *mine = (*mine).max(n);
        }
        d.customer_no_next = d.customer_no_next.max(theirs.customer_no_next);
    }

    fn session(g: &mut Inner) -> Result<&mut Session, StoreError> {
        g.session.as_mut().ok_or(StoreError::NEEDS_RECOVERY)
    }

    // ---- 世帯 ----

    /// 世帯ファイルの場所（事務所で共有しているときは共有フォルダ）
    fn hh_path(&self, s: &Session, id: &str) -> PathBuf {
        match &s.shared {
            Some(sh) => sh.household_path(id),
            None => self.household_path(id),
        }
    }

    /// 世帯ファイルの一時ファイルに付ける、この PC の印（共有フォルダに書くときだけ。0279 の1）
    fn hh_tag(s: &Session) -> Option<String> {
        s.shared.as_ref().map(|_| atomic::temp_tag(&s.device_id))
    }

    fn hh_dir(&self, s: &Session) -> PathBuf {
        match &s.shared {
            Some(sh) => sh.paths.households_dir(),
            None => self.households_dir(),
        }
    }

    /// 世帯の鍵（読むため。今の鍵と前の鍵）
    fn keys_for_read(&self, s: &Session, id: &str) -> Result<office::HouseholdKeys, StoreError> {
        match &s.shared {
            Some(sh) => sh.keys_for_read(id),
            None => {
                let (key_id, key) = s.vault.unwrap_key(&s.master, id)?;
                Ok(office::HouseholdKeys {
                    current_id: key_id,
                    current: key,
                    previous: vec![],
                })
            }
        }
    }

    /// 共有の設定があるのに使えないときは、その理由で止める（PCの中の世帯を黙って見せない）
    fn usable(s: &mut Session) -> Result<(), StoreError> {
        match s.share_problem {
            Some(e) => Err(e),
            None => Ok(()),
        }
    }

    /// 書く操作の前置き: 事務所で共有していて、名簿の自分の役割が閲覧だけなら止める（0023 の2）
    fn writable(s: &Session) -> Result<(), StoreError> {
        if s.office_too_new {
            return Err(StoreError::OFFICE_DATA_TOO_NEW);
        }
        match &s.shared {
            Some(sh) if !sh.can_edit() => Err(StoreError::OFFICE_VIEW_ONLY),
            _ => Ok(()),
        }
    }

    /// 顧客の世帯の一覧（新しく保存した順。見本は入れない。0033）
    pub fn list(&self) -> Result<Vec<HouseholdEntry>, StoreError> {
        Ok(self
            .entries()?
            .into_iter()
            .filter(|e| !e.label.is_sample())
            .collect())
    }

    /// 見本の棚（保存した見本の世帯。名前の順。セットの並びは画面がセットの定義で決める。0033・0247 の11）
    pub fn list_samples(&self) -> Result<Vec<HouseholdEntry>, StoreError> {
        let mut v: Vec<HouseholdEntry> = self
            .entries()?
            .into_iter()
            .filter(|e| e.label.is_sample())
            .collect();
        let key = |e: &HouseholdEntry| {
            e.label
                .sample
                .as_ref()
                .map(|x| numbering::sample_name_key(&x.name))
                .unwrap_or_default()
        };
        v.sort_by(|a, b| key(a).cmp(&key(b)).then(a.id.cmp(&b.id)));
        Ok(v)
    }

    /// 世帯の一覧（顧客と見本の両方。新しく保存した順）
    fn entries(&self) -> Result<Vec<HouseholdEntry>, StoreError> {
        let mut g = self.lock();
        let now = self.now();
        let s = Self::session(&mut g)?;
        Self::usable(s)?;
        self.refresh_shared(s)?;
        let copies = sync_copy_names(&self.hh_dir(s));
        let mut v: Vec<HouseholdEntry> = match &s.shared {
            Some(sh) => {
                let presence = sh.presence_map(now);
                sh.list_cards()
                    .into_iter()
                    .map(|(id, c)| HouseholdEntry {
                        forks: copies.get(&id).map_or(0, Vec::len),
                        open_by: presence.get(&id).cloned().unwrap_or_default(),
                        id,
                        customer_no: c.customer_no,
                        summary: c.summary,
                        created_at: c.created_at,
                        updated_at: c.updated_at,
                        updated_by: c.updated_by.map(|a| a.name),
                        label: c.label,
                    })
                    .collect()
            }
            None => s
                .data
                .households
                .iter()
                .map(|(id, e)| HouseholdEntry {
                    id: id.clone(),
                    customer_no: e.customer_no.clone(),
                    summary: e.summary.clone(),
                    created_at: e.created_at.clone(),
                    updated_at: e.updated_at.clone(),
                    updated_by: None,
                    open_by: vec![],
                    forks: copies.get(id).map_or(0, Vec::len),
                    label: e.label.clone(),
                })
                .collect(),
        };
        // 共有の事務所でほかの PC が振った通し番号を見たら、この PC の次の番号をその先へ進める（使い回さない。0033）
        let seen = v.iter().filter_map(|e| e.label.serial).max().unwrap_or(0);
        if seen >= s.data.numbering.next_serial && seen < numbering::MAX_SERIAL {
            s.data.numbering.next_serial = seen + 1;
            self.write_office(s)?;
        }
        v.sort_by(|a, b| {
            b.updated_at
                .cmp(&a.updated_at)
                .then(a.customer_no.cmp(&b.customer_no))
        });
        Ok(v)
    }

    /// 区分の一覧（事務所で共有しているときは名簿の値。名簿に無ければこの PC の設定）
    fn categories_of(s: &Session) -> Vec<Category> {
        s.shared
            .as_ref()
            .and_then(|sh| sh.roster.categories.clone())
            .unwrap_or_else(|| s.data.numbering.categories.clone())
    }

    /// 区分を使うかを決めたか（事務所で共有しているときは、名簿に区分の欄があれば決めたもの。空の一覧は「使わない」）
    fn decided_of(s: &Session) -> bool {
        s.shared
            .as_ref()
            .is_some_and(|sh| sh.roster.categories.is_some())
            || s.data.numbering.decided
    }

    /// すべての世帯の (内部ID, 表示の番号, 番号の中身)（事務所で共有しているときは共有フォルダの世帯の一覧）
    fn all_labels(s: &Session) -> Vec<(String, String, Label)> {
        match &s.shared {
            Some(sh) => sh
                .list_cards()
                .into_iter()
                .map(|(id, c)| (id, c.customer_no, c.label))
                .collect(),
            None => s
                .data
                .households
                .iter()
                .map(|(id, e)| (id.clone(), e.customer_no.clone(), e.label.clone()))
                .collect(),
        }
    }

    /// 通し番号の振り方（0284）。区分を使わないときは区分をまたいで1本。事務所で共有していて名簿に区分があるときは名簿の値
    /// （名簿に振り方の欄が無ければ区分をまたいで1本）。名簿に区分が無い（古い版のアプリで始めた）ときは、この PC の設定
    fn serial_mode_of(s: &Session) -> SerialMode {
        if Self::categories_of(s).is_empty() {
            return SerialMode::Shared;
        }
        match s
            .shared
            .as_ref()
            .filter(|sh| sh.roster.categories.is_some())
        {
            Some(sh) => sh.roster.serial_mode.unwrap_or_default(),
            None => s.data.numbering.serial_mode,
        }
    }

    /// 使った通し番号の最大（`code` が Some ならその区分の番号だけ。前の番号も数える。0284）
    fn max_used(labels: &[(String, String, Label)], code: Option<&str>) -> u32 {
        labels
            .iter()
            .flat_map(|(_, _, l)| {
                let now = l
                    .serial
                    .filter(|_| code.is_none_or(|c| l.category.as_deref() == Some(c)));
                let former = l.former_nos.iter().filter_map(move |f| {
                    numbering::split_no(f)
                        .filter(|(fc, _)| code.is_none_or(|c| fc == c))
                        .map(|(_, n)| n)
                });
                now.into_iter().chain(former)
            })
            .max()
            .unwrap_or(0)
    }

    /// 次の通し番号（0033）。この PC の次の番号と、すべての世帯の通し番号（前の番号を含む。0284）の最大の次の大きい方。
    /// 同じ表示の番号（自由な番号を含む）がある番号は飛ばす。振った番号は使い回さない（`data` の次の番号を進める）
    fn next_serial(
        num: &mut Numbering,
        labels: &[(String, String, Label)],
        code: &str,
    ) -> Result<u32, StoreError> {
        let max_used = Self::max_used(labels, None);
        let start = num.next_serial.max(max_used + 1).max(1);
        let n = Self::first_free(labels, code, start)?;
        num.next_serial = n + 1;
        Self::advance_category(num, code, n);
        Ok(n)
    }

    /// `start` から、同じ表示の番号（自由な番号・前の番号を含む）が無い最初の番号
    fn first_free(
        labels: &[(String, String, Label)],
        code: &str,
        start: u32,
    ) -> Result<u32, StoreError> {
        let mut n = start;
        loop {
            if n > numbering::MAX_SERIAL {
                return Err(StoreError::CUSTOMER_NO);
            }
            let shown = numbering::format_no(code, n, None);
            if !labels
                .iter()
                .any(|(_, c, l)| *c == shown || l.former_nos.contains(&shown))
            {
                return Ok(n);
            }
            n += 1;
        }
    }

    /// 区分ごとの次の番号を、振った・入れた番号 `n` の先へ進める（区分が無ければ何もしない。0284）
    fn advance_category(num: &mut Numbering, code: &str, n: u32) {
        if code.is_empty() {
            return;
        }
        let next = num.next_by_category.entry(code.to_owned()).or_insert(1);
        *next = (*next).max(n.saturating_add(1));
    }

    /// 区分ごとの次の通し番号（0284）。この PC の次の番号・名簿の次の番号（事務所で共有しているとき）・その区分で使った番号
    /// （前の番号を含む）の最大の次の大きい方。同じ表示の番号は飛ばす。振った番号は使い回さない（`data` の次の番号を進める）。
    /// 区分をまたいだ1本の次の番号も、振った番号の先へ進める（区分をまたいで1本に戻したときに使い回さないため）
    fn next_in_category(
        num: &mut Numbering,
        roster_next: Option<u32>,
        labels: &[(String, String, Label)],
        code: &str,
    ) -> Result<u32, StoreError> {
        let mine = num.next_by_category.get(code).copied().unwrap_or(1);
        let start = mine
            .max(roster_next.unwrap_or(1))
            .max(Self::max_used(labels, Some(code)) + 1)
            .max(1);
        let n = Self::first_free(labels, code, start)?;
        Self::advance_category(num, code, n);
        if n >= num.next_serial {
            num.next_serial = n.saturating_add(1);
        }
        Ok(n)
    }

    /// 新しい通し番号を振る（振り方に合わせる。区分が無ければ区分をまたいで1本。0033・0284）
    fn allocate(
        s: &Session,
        num: &mut Numbering,
        labels: &[(String, String, Label)],
        code: Option<&str>,
    ) -> Result<u32, StoreError> {
        Self::allocate_as(s, Self::serial_mode_of(s), num, labels, code)
    }

    /// 振り方を指定して新しい通し番号を振る（区分を消すときに、同じ保存で振り方も変えるとき。0284 の追記 2026-12-05）
    fn allocate_as(
        s: &Session,
        mode: SerialMode,
        num: &mut Numbering,
        labels: &[(String, String, Label)],
        code: Option<&str>,
    ) -> Result<u32, StoreError> {
        match (mode, code) {
            (SerialMode::PerCategory, Some(c)) => {
                let roster_next = s
                    .shared
                    .as_ref()
                    .and_then(|sh| sh.roster.next_by_category.as_ref())
                    .and_then(|m| m.get(c).copied());
                Self::next_in_category(num, roster_next, labels, c)
            }
            _ => Self::next_serial(num, labels, code.unwrap_or("")),
        }
    }

    /// 区分ごとの通し番号のとき、事務所で共有していれば、区分ごとの次の番号を名簿に書く（事務所全体で1つ。0284）。
    /// 名簿をほかの PC が先に書き換えていたら書かない（一覧の欄の番号から次の番号を決めるので、番号はぶつからない。次に振るときにまた書く）
    fn sync_roster_next(&self, s: &mut Session) {
        if Self::serial_mode_of(s) != SerialMode::PerCategory {
            return;
        }
        let now = iso_of(self.now());
        let mine = s.data.numbering.next_by_category.clone();
        let Some(sh) = s.shared.as_mut() else {
            return;
        };
        let mut merged = sh.roster.next_by_category.clone().unwrap_or_default();
        let mut changed = false;
        for (code, n) in mine {
            let e = merged.entry(code).or_insert(0);
            if n > *e {
                *e = n;
                changed = true;
            }
        }
        if !changed {
            return;
        }
        let mut r = sh.roster.clone();
        r.next_by_category = Some(merged);
        r.updated_at = now;
        r.updated_by = Some(sh.me.member_id.clone());
        let m = sh.master.clone();
        let _ = sh.write_roster(r, &m);
    }

    /// 区分ごとの通し番号のとき、各区分で次に振る番号の表示（確定しない。「区分を変える」の確認に出す。0284）
    fn next_numbers_of(s: &Session) -> BTreeMap<String, String> {
        if Self::serial_mode_of(s) != SerialMode::PerCategory {
            return BTreeMap::new();
        }
        let labels = Self::all_labels(s);
        Self::categories_of(s)
            .into_iter()
            .filter_map(|c| {
                let mut num = s.data.numbering.clone();
                Self::allocate(s, &mut num, &labels, Some(&c.code))
                    .ok()
                    .map(|n| (c.code.clone(), numbering::format_no(&c.code, n, None)))
            })
            .collect()
    }

    /// 新しい世帯の区分（指定が無ければ新規〔C〕。C の区分を消していれば最初の区分。区分を使わないときは None）
    fn pick_category(cats: &[Category], want: Option<&str>) -> Result<Option<String>, StoreError> {
        match want {
            Some(c) if cats.iter().any(|x| x.code == c) => Ok(Some(c.to_owned())),
            Some(_) => Err(StoreError::CATEGORY),
            None => Ok(cats
                .iter()
                .find(|x| x.code == numbering::DEFAULT_CATEGORY)
                .or_else(|| cats.first())
                .map(|x| x.code.clone())),
        }
    }

    /// 見本の名前が使えるか（0247 の1）: 同じ棚のほかの見本（`except` の世帯を除く）の名前と、使えない名前（アプリのセットの見本の名前）に
    /// 重ならない。比べるのは前後の空白を除き NFC にそろえた形
    fn check_sample_name(
        labels: &[(String, String, Label)],
        name: &str,
        reserved: &[String],
        except: Option<&str>,
    ) -> Result<(), StoreError> {
        let key = numbering::sample_name_key(name);
        let clash = labels
            .iter()
            .filter(|(id, _, _)| Some(id.as_str()) != except)
            .filter_map(|(_, _, l)| l.sample.as_ref())
            .any(|x| numbering::sample_name_key(&x.name) == key)
            || reserved
                .iter()
                .any(|r| numbering::sample_name_key(r) == key);
        if clash {
            return Err(StoreError::SAMPLE_NAME);
        }
        Ok(())
    }

    /// 見本の番号の中身（番号は持たない。表示の番号は空。0247 の1）。セットの見本を直した版（出どころあり）は、元の見本と同じ名前を持つので
    /// 名前の重なりを確かめず、同じ出どころの見本が棚に無いことを確かめる
    fn new_sample(
        labels: &[(String, String, Label)],
        req: &SampleRequest,
        reserved: &[String],
    ) -> Result<(String, Label), StoreError> {
        numbering::check_sample_request(req)?;
        match &req.origin {
            Some(o) => {
                let exists = labels.iter().any(|(_, _, l)| {
                    l.sample
                        .as_ref()
                        .and_then(|x| x.origin.as_ref())
                        .is_some_and(|x| x.set == o.set && x.id == o.id)
                });
                if exists {
                    return Err(StoreError::SAMPLE_EXISTS);
                }
            }
            None => Self::check_sample_name(labels, &req.name, reserved, None)?,
        }
        Ok((
            String::new(),
            Label {
                sample: Some(SampleInfo {
                    name: numbering::sample_name_key(&req.name),
                    traits: req.traits.clone(),
                    family: req.family,
                    age: req.age,
                    group: numbering::normalize_group(req.group.as_deref(), req.origin.as_ref()),
                    origin: req.origin.clone(),
                    // 直した版は、ある間は最初の状態から変わっている（0247 の6）
                    changed: req.origin.is_some(),
                    legacy_no: None,
                }),
                ..Label::default()
            },
        ))
    }

    /// 自分で作った見本の最初の状態（本文の区画 `sampleInitial`。0247 の6）: 区画・書いた日時・書いたアプリの版・形式の版
    fn new_initial(&self, sections: serde_json::Map<String, Value>, at: &str) -> Value {
        serde_json::json!({
            "at": at,
            "appVersion": self.app_version,
            "formatVersion": migrate::CURRENT,
            "sections": sections,
        })
    }

    /// 本文の meta（形式名・形式の版・保存日時・保存したアプリの版・表示用の顧客番号。見本では顧客番号の代わりに見本の中身 `sample`）を
    /// 入れる（0011 の2・0247 の1）。誰が直したか（保存した人・改訂の履歴・出てくるメンバーの表示名。0023 の6）も入れる。
    /// 本体が持つ区画 `sampleInitial` は、画面から届いた物を捨て、開いたファイルの物（`carry`）を書き戻す（0247 の6）。
    /// `carry` は保存できたら OpenState に戻す
    #[allow(clippy::too_many_arguments)]
    fn with_meta(
        &self,
        mut body: serde_json::Map<String, Value>,
        customer_no: &str,
        label: &Label,
        saved_at: &str,
        now: i64,
        generation: u64,
        author: Option<&Author>,
        carry: &mut MetaCarry,
    ) -> Vec<u8> {
        let mut meta = match body.remove("meta") {
            Some(Value::Object(m)) => m,
            _ => serde_json::Map::new(),
        };
        // 開いた本文の meta の欄（変換の記録・知らない欄）を持ち越す。画面が meta を渡したときは、その値を使う
        for (k, v) in &carry.rest {
            meta.entry(k.clone()).or_insert_with(|| v.clone());
        }
        carry.rest = rest_of_meta(&meta);
        meta.insert("format".into(), HOUSEHOLD_FORMAT.into());
        meta.insert("formatVersion".into(), migrate::CURRENT.into());
        meta.insert("savedAt".into(), saved_at.into());
        meta.insert("appVersion".into(), self.app_version.clone().into());
        match &label.sample {
            Some(info) => {
                meta.remove("customerNo");
                meta.insert("sample".into(), sample_meta(info));
            }
            None => {
                meta.remove("sample");
                meta.insert("customerNo".into(), customer_no.into());
            }
        }
        body.remove(SAMPLE_INITIAL);
        if let Some(v) = &carry.sample_initial {
            body.insert(SAMPLE_INITIAL.into(), v.clone());
        }
        let member = author.map_or(Value::Null, |a| Value::from(a.member_id.clone()));
        let merge = carry
            .revisions
            .last()
            .and_then(Value::as_object)
            .is_some_and(|r| {
                r.get("memberId") == Some(&member)
                    && r.get("to")
                        .and_then(Value::as_str)
                        .and_then(parse_iso)
                        .is_some_and(|t| now >= t && now - t <= REVISION_MERGE_SECS)
            });
        if merge {
            if let Some(r) = carry.revisions.last_mut().and_then(Value::as_object_mut) {
                let count = r.get("count").and_then(Value::as_u64).unwrap_or(1) + 1;
                r.insert("toGeneration".into(), generation.into());
                r.insert("to".into(), saved_at.into());
                r.insert("count".into(), count.into());
            }
        } else {
            carry.revisions.push(serde_json::json!({
                "fromGeneration": generation,
                "toGeneration": generation,
                "memberId": member,
                "from": saved_at,
                "to": saved_at,
                "count": 1
            }));
        }
        if carry.revisions.len() > MAX_REVISIONS {
            let extra = carry.revisions.len() - MAX_REVISIONS;
            carry.revisions.drain(..extra);
        }
        match author {
            Some(a) => {
                carry
                    .editors
                    .insert(a.member_id.clone(), serde_json::json!({ "name": a.name }));
                meta.insert(
                    "savedBy".into(),
                    serde_json::json!({ "memberId": a.member_id, "name": a.name }),
                );
            }
            None => {
                meta.remove("savedBy");
            }
        }
        meta.insert("revisions".into(), Value::Array(carry.revisions.clone()));
        meta.insert("editors".into(), Value::Object(carry.editors.clone()));
        body.insert("meta".into(), Value::Object(meta));
        serde_json::to_vec(&Value::Object(body)).expect("本文の JSON")
    }

    /// 新しい世帯を作って保存し、開いた状態にする（世帯の内部IDと世帯の鍵はここで作る）。番号は新規（C）の区分の次の通し番号
    pub fn create(&self, req: CreateRequest) -> Result<Opened, StoreError> {
        self.create_with(req, CreateOptions::default())
    }

    /// 新しい世帯を、区分を選んで（または見本として）作る（0033）
    pub fn create_with(
        &self,
        req: CreateRequest,
        opts: CreateOptions,
    ) -> Result<Opened, StoreError> {
        let body = parse_body(&req.body)?;
        if !valid_summary(&req.summary) {
            return Err(StoreError::BODY);
        }
        let mut g = self.lock();
        let fail = g.fail;
        let now = self.now();
        let (id, customer_no, label, bytes, carry, plain, others, card_pending) = {
            let s = Self::session(&mut g)?;
            Self::usable(s)?;
            self.refresh_shared(s)?;
            Self::writable(s)?;
            let mut data = s.data.clone();
            let labels = Self::all_labels(s);
            let (customer_no, label) = match &opts.sample {
                Some(req) => Self::new_sample(&labels, req, &opts.reserved_names)?,
                None => {
                    let code =
                        Self::pick_category(&Self::categories_of(s), opts.category.as_deref())?;
                    let serial = Self::allocate(s, &mut data.numbering, &labels, code.as_deref())?;
                    let label = Label {
                        category: code,
                        serial: Some(serial),
                        fictional: opts.fictional,
                        ..Label::default()
                    };
                    (label.display().expect("体系の番号"), label)
                }
            };
            let id = crypto::new_uuid();
            let author = s.shared.as_ref().map(|sh| sh.me.clone());
            let (key_id, key) = match &s.shared {
                Some(sh) => {
                    let hk = sh.create_keys(&id)?;
                    (hk.current_id.clone(), hk.current.clone())
                }
                None => {
                    let (key_id, key) = s.vault.insert_new(&s.master, &id);
                    if let Err(e) = self.write_vault(s) {
                        s.vault.remove(&id);
                        return Err(e);
                    }
                    (key_id, key)
                }
            };
            let saved_at = iso_of(now);
            let mut carry = MetaCarry::default();
            // 自分で作った見本（複製・見本として新しく作る）は、作る本文をそのまま最初の状態にする（0247 の6。画面から届いた区画は使わない）
            if label.sample.as_ref().is_some_and(|x| x.origin.is_none()) {
                carry.sample_initial = Some(self.new_initial(initial_sections(&body), &saved_at));
            }
            let plain = Zeroizing::new(self.with_meta(
                body,
                &customer_no,
                &label,
                &saved_at,
                now,
                1,
                author.as_ref(),
                &mut carry,
            ));
            let header = HouseholdHeader {
                cipher: String::new(),
                compression: "none".into(),
                device_id: s.device_id.clone(),
                format: HOUSEHOLD_FORMAT.into(),
                format_version: migrate::CURRENT.into(),
                generation: 1,
                household_id: id.clone(),
                key_id,
                nonce: String::new(),
                parent_revision: None,
            };
            let bytes = container::seal_household(header, &key, &plain);
            atomic::replace_as(
                &self.hh_path(s, &id),
                &bytes,
                fail,
                Self::hh_tag(s).as_deref(),
            )?;
            // ここから先（一覧の欄）は、書けなくても作ったことにする（世帯ファイルはもうある。0273）。この PC の一覧は次に事務所データを
            // 書くときに、共有の一覧の欄のファイルは次の保存で書く
            let mut card_pending = None;
            match &s.shared {
                Some(sh) => {
                    let card = office::Card {
                        customer_no: customer_no.clone(),
                        summary: req.summary.clone(),
                        created_at: saved_at.clone(),
                        updated_at: saved_at.clone(),
                        updated_by: author.clone(),
                        generation: 1,
                        label: label.clone(),
                        extra: Default::default(),
                    };
                    if self.write_card(sh, &id, &card).is_err() {
                        card_pending = Some(card);
                    }
                }
                None => {
                    data.households.insert(
                        id.clone(),
                        CatalogEntry {
                            customer_no: customer_no.clone(),
                            summary: req.summary.clone(),
                            created_at: saved_at.clone(),
                            updated_at: saved_at,
                            label: label.clone(),
                        },
                    );
                }
            }
            data.last_opened = Some(id.clone());
            s.data = data;
            let _ = self.write_office(s);
            self.sync_roster_next(s);
            let others = match &mut s.shared {
                Some(sh) => sh.enter(&id, now),
                None => vec![],
            };
            (
                id,
                customer_no,
                label,
                bytes,
                carry,
                plain,
                others,
                card_pending,
            )
        };
        g.opened.insert(
            id.clone(),
            OpenState {
                parent_revision: crypto::digest(&bytes),
                generation: 1,
                read_only: false,
                carry,
                conflict: None,
                card_pending,
            },
        );
        let saved_by = Self::saved_by_of(&plain);
        Ok(Opened {
            id,
            customer_no,
            // 本体が持つ区画は画面に渡さない（0247 の6）
            body: without_sample_initial(&plain),
            read_only: false,
            view_only: false,
            generation: 1,
            saved_by,
            others_open: others,
            label,
        })
    }

    fn saved_by_of(plain: &[u8]) -> Option<String> {
        serde_json::from_slice::<Value>(plain)
            .ok()?
            .pointer("/meta/savedBy/name")
            .and_then(Value::as_str)
            .map(str::to_owned)
    }

    /// 世帯を開く（古い形式の版は今の版へ変換する）
    pub fn open(&self, id: &str) -> Result<Opened, StoreError> {
        self.open_marked(id, true, true)
    }

    /// 画面に出さずに世帯を開く（まとめて AI に渡すとき。0248）。保存のための状態（AIに渡した記録を世帯ファイルへ書き戻すのに要る）は
    /// [`Store::open`] と同じに持つが、世帯を開いた印（前回開いた世帯・事務所の共有の「開いている」）は変えない。
    /// 画面で開いている世帯の状態を作り直さないよう、もう開いている世帯には使わない（呼ぶ側が確かめる）
    pub fn open_unmarked(&self, id: &str) -> Result<Opened, StoreError> {
        self.open_marked(id, false, true)
    }

    /// 世帯ファイルの今の中身の指紋（読むだけで、復号しない。保存のたびに変わる）。ファイルが無ければ [`StoreError::UNKNOWN_HOUSEHOLD`]。
    /// AI に渡している世帯の世帯ファイルが変わったかを、見回りで見るために使う（0248 の追記）
    pub fn household_digest(&self, id: &str) -> Result<String, StoreError> {
        if !crypto::is_uuid(id) {
            return Err(StoreError::UNKNOWN_HOUSEHOLD);
        }
        let mut g = self.lock();
        let s = Self::session(&mut g)?;
        match fs::read(self.hh_path(s, id)) {
            Ok(b) => Ok(crypto::digest(&b)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                Err(StoreError::UNKNOWN_HOUSEHOLD)
            }
            Err(_) => Err(StoreError::IO),
        }
    }

    /// 開いた印も保存のための状態も作らずに、世帯を読む（まとめて AI に渡す前の確かめ。0248 の追記）。前からある保存の状態は変えない。
    /// この戻り値では保存できない
    pub fn read_unmarked(&self, id: &str) -> Result<Opened, StoreError> {
        self.open_marked(id, false, false)
    }

    fn open_marked(&self, id: &str, mark: bool, keep: bool) -> Result<Opened, StoreError> {
        if !crypto::is_uuid(id) {
            return Err(StoreError::UNKNOWN_HOUSEHOLD);
        }
        let mut g = self.lock();
        let now = self.now();
        let (opened, state) = {
            let s = Self::session(&mut g)?;
            Self::usable(s)?;
            self.refresh_shared(s)?;
            let (mut customer_no, mut label) = match &s.shared {
                Some(sh) => {
                    let c = sh.read_card(id)?;
                    (c.customer_no, c.label)
                }
                None => {
                    let e = s
                        .data
                        .households
                        .get(id)
                        .ok_or(StoreError::UNKNOWN_HOUSEHOLD)?;
                    (e.customer_no.clone(), e.label.clone())
                }
            };
            let bytes = match fs::read(self.hh_path(s, id)) {
                Ok(b) => b,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    return Err(StoreError::UNKNOWN_HOUSEHOLD)
                }
                Err(_) => return Err(StoreError::IO),
            };
            let (h, mut value, access) = self.decode_household(s, id, &bytes)?;
            // 一覧は顧客なのに世帯ファイルが見本の中身（meta.sample。0.87 から見本の保存でだけ書く）を持つとき（見本にした後に事務所データが
            // 前の世代に戻った・登録の途中で一覧を書けなかった）は、見本に倒す（見本を顧客に戻す操作は無いので、見本の印は落とさない。0247 の1）。
            // 書けるときは一覧も直す（次の保存で meta.sample が消えないように）
            if !label.is_sample() && value.pointer("/meta/sample").is_some_and(Value::is_object) {
                let (no, from_file) = numbering::label_from_meta(value.get("meta"));
                if from_file.is_sample() {
                    customer_no = no;
                    label = from_file;
                    if Self::writable(s).is_ok() {
                        self.put_label(s, id, &customer_no, label.clone())?;
                    }
                }
            }
            if let Some(meta) = value.get_mut("meta").and_then(Value::as_object_mut) {
                match &label.sample {
                    Some(info) => {
                        meta.remove("customerNo");
                        meta.insert("sample".into(), sample_meta(info));
                    }
                    None => {
                        meta.remove("sample");
                        meta.insert("customerNo".into(), customer_no.clone().into());
                    }
                }
            }
            let carry = MetaCarry::from_body(&value);
            // 自分で作った見本は、開いた本文と最初の状態を比較して「変わっている」を一覧の欄に合わせる（前の世代で開いた・分岐で相手を
            // 残した・同期の写しを使った後など、一覧の欄と中身がずれたとき。書けないときは答えだけ直す。0247 の6）
            if let (Some(info), Some(m)) = (
                label.sample.as_mut().filter(|i| i.origin.is_none()),
                value.as_object(),
            ) {
                let changed = sample_changed(m, carry.sample_initial.as_ref());
                if changed != info.changed {
                    info.changed = changed;
                    if Self::writable(s).is_ok() && access == Access::ReadWrite {
                        let _ = self.put_label(s, id, &customer_no, label.clone());
                    }
                }
            }
            // 本体が持つ区画は画面に渡さない（0247 の6）
            if let Some(o) = value.as_object_mut() {
                o.remove(SAMPLE_INITIAL);
            }
            let saved_by = value
                .pointer("/meta/savedBy/name")
                .and_then(Value::as_str)
                .map(str::to_owned);
            // 新しい版の事務所データでは、最後に開いた世帯も書かない（閲覧だけ）
            if mark && s.data.last_opened.as_deref() != Some(id) && !s.office_too_new {
                s.data.last_opened = Some(id.to_owned());
                self.write_office(s)?;
            }
            let view_only = Self::writable(s).is_err();
            let others = match &mut s.shared {
                Some(sh) if mark => sh.enter(id, now),
                _ => vec![],
            };
            (
                Opened {
                    id: id.to_owned(),
                    customer_no,
                    body: serde_json::to_string(&value).expect("本文の JSON"),
                    read_only: access == Access::ReadOnly || view_only,
                    view_only,
                    generation: h.generation,
                    saved_by,
                    others_open: others,
                    label,
                },
                OpenState {
                    parent_revision: crypto::digest(&bytes),
                    generation: h.generation,
                    read_only: access == Access::ReadOnly,
                    carry,
                    conflict: None,
                    card_pending: None,
                },
            )
        };
        if keep {
            g.opened.insert(id.to_owned(), state);
        }
        Ok(opened)
    }

    /// 開かずに、Web のヒアリングの依頼の、届いたかを確かめるのに要る欄だけを読む（0192 の追記 2026-11-18）。
    /// 世帯を開いた印（前回開いた世帯・事務所の共有の「開いている」）も、保存のための状態も変えない。世帯ファイルには書かない
    pub fn peek_hearing(&self, id: &str) -> Result<Vec<HearingPeek>, StoreError> {
        if !crypto::is_uuid(id) {
            return Err(StoreError::UNKNOWN_HOUSEHOLD);
        }
        let mut g = self.lock();
        let s = Self::session(&mut g)?;
        Self::usable(s)?;
        self.refresh_shared(s)?;
        Self::label_of(s, id)?;
        let bytes = match fs::read(self.hh_path(s, id)) {
            Ok(b) => b,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                return Err(StoreError::UNKNOWN_HOUSEHOLD)
            }
            Err(_) => return Err(StoreError::IO),
        };
        let (_, value, _) = self.decode_household(s, id, &bytes)?;
        Ok(hearing_peeks(&value))
    }

    /// 世帯ファイルのバイト列を、この世帯のファイルとして開き、今の形式の版へ変換した本文を返す
    fn decode_household(
        &self,
        s: &Session,
        id: &str,
        bytes: &[u8],
    ) -> Result<(HouseholdHeader, Value, Access), StoreError> {
        let header = container::read_household_header(bytes)?;
        if header.household_id != id {
            return Err(StoreError::CORRUPT);
        }
        let access = migrate::access(&header.format_version)?;
        let keys = self.keys_for_read(s, id)?;
        let key = keys.find(&header.key_id).ok_or(StoreError::CORRUPT)?;
        let (h, plain) = container::open_household(bytes, &key)?;
        let value: Value = serde_json::from_slice(&plain).map_err(|_| StoreError::CORRUPT)?;
        let value = migrate::upgrade(&h.format_version, value)?;
        Ok((h, value, access))
    }

    /// 今のファイルが開けず、直前の世代（`.prev`）が開けるときだけ、その時点とバイト列を返す（0011 の7）
    fn previous_of(&self, s: &Session, id: &str) -> Option<(PreviousGeneration, Vec<u8>)> {
        Self::label_of(s, id).ok()?;
        let path = self.hh_path(s, id);
        if let Ok(cur) = fs::read(&path) {
            if self.decode_household(s, id, &cur).is_ok() {
                return None;
            }
        }
        let prev = fs::read(atomic::prev_path(&path)).ok()?;
        let (h, value, _) = self.decode_household(s, id, &prev).ok()?;
        let text = |p: &str| value.pointer(p).and_then(Value::as_str).map(str::to_owned);
        Some((
            PreviousGeneration {
                generation: h.generation,
                saved_at: text("/meta/savedAt"),
                saved_by: text("/meta/savedBy/name"),
            },
            prev,
        ))
    }

    /// 世帯ファイルが開けない（壊れた・途中で切れた・空）ときに、直前の世代で開き直せるか。
    /// 開き直せるときは、その時点（世代・保存した日時・保存した人）を返す。今のファイルが開けるとき・直前の世代が無いか開けないときは None
    pub fn previous_generation(&self, id: &str) -> Result<Option<PreviousGeneration>, StoreError> {
        if !crypto::is_uuid(id) {
            return Err(StoreError::UNKNOWN_HOUSEHOLD);
        }
        let mut g = self.lock();
        let s = Self::session(&mut g)?;
        Self::usable(s)?;
        self.refresh_shared(s)?;
        Ok(self.previous_of(s, id).map(|(p, _)| p))
    }

    /// 開けない世帯ファイルを、直前の世代（`.prev`）で置き換えて開く（0011 の7）。
    /// 壊れたファイルは捨てずに、この PC の中の `conflicts/` に別名（`.broken-<日付>-<乱数>`）で暗号化のまま残す。
    /// 直前の世代のファイルはそのまま残る。今のファイルが開けるとき・直前の世代が開けないときは [`StoreError::NO_PREVIOUS`]
    pub fn open_previous(&self, id: &str) -> Result<Opened, StoreError> {
        if !crypto::is_uuid(id) {
            return Err(StoreError::UNKNOWN_HOUSEHOLD);
        }
        {
            let mut g = self.lock();
            let now = self.now();
            let s = self.ready_session(&mut g)?;
            let (_, prev) = self.previous_of(s, id).ok_or(StoreError::NO_PREVIOUS)?;
            let path = self.hh_path(s, id);
            if let Ok(cur) = fs::read(&path) {
                let mut r = [0u8; 4];
                crypto::fill_random(&mut r);
                let aside = self.root.join(CONFLICTS_DIR).join(format!(
                    "{id}.{HOUSEHOLD_EXT}.broken-{}-{}",
                    date_of(now),
                    crypto::hex_encode(&r)
                ));
                atomic::replace(&aside, &cur, FailPoint::None)?;
                remove_if_exists(&path)?;
            }
            // 今のファイルが無い状態で書くので、直前の世代（.prev）は置き換わらずに残る
            atomic::replace_as(&path, &prev, FailPoint::None, Self::hh_tag(s).as_deref())?;
            g.opened.remove(id);
        }
        self.open(id)
    }

    /// 開いている世帯を保存する（一時ファイルに書いて差し替え、直前の世代を残す）。
    /// 開いた後に別の保存が先にあった（今のファイルの指紋が開いたときと違う）ときは、上書きせず、こちらの内容を
    /// `conflicts/` に別のファイルとして残して [`StoreError::CONFLICT`] を返す（0011 の7）
    pub fn save(&self, id: &str, body: &str, summary: &str) -> Result<Saved, StoreError> {
        self.save_with(id, body, summary, false)
    }

    /// [`Store::save`] の中身。`set_initial` のときは、保存する本文で自分で作った見本の最初の状態を書き直す（「今の状態を最初の状態にする」。0247 の6）
    fn save_with(
        &self,
        id: &str,
        body: &str,
        summary: &str,
        set_initial: bool,
    ) -> Result<Saved, StoreError> {
        if !crypto::is_uuid(id) {
            return Err(StoreError::UNKNOWN_HOUSEHOLD);
        }
        let body = parse_body(body)?;
        if !valid_summary(summary) {
            return Err(StoreError::BODY);
        }
        let mut g = self.lock();
        let fail = g.fail;
        let (parent, generation, mut carry, earlier_aside, card_pending) = match g.opened.get(id) {
            None => return Err(StoreError::NOT_OPEN),
            Some(st) if st.read_only => return Err(StoreError::READ_ONLY),
            Some(st) => (
                st.parent_revision.clone(),
                st.generation,
                st.carry.clone(),
                st.conflict.clone(),
                st.card_pending.clone(),
            ),
        };
        let now = self.now();
        let outcome = {
            let s = Self::session(&mut g)?;
            Self::usable(s)?;
            self.refresh_shared(s)?;
            Self::writable(s)?;
            let author = s.shared.as_ref().map(|sh| sh.me.clone());
            let (customer_no, mut label, card) = match &s.shared {
                Some(sh) => {
                    // 作ったときに一覧の欄のファイルを書けなかった世帯は、覚えている中身を使う（0273）
                    let c = match (sh.read_card(id), &card_pending) {
                        (Err(StoreError::UNKNOWN_HOUSEHOLD), Some(c)) => c.clone(),
                        (r, _) => r?,
                    };
                    (c.customer_no.clone(), c.label.clone(), Some(c))
                }
                None => {
                    let e = s
                        .data
                        .households
                        .get(id)
                        .ok_or(StoreError::UNKNOWN_HOUSEHOLD)?;
                    (e.customer_no.clone(), e.label.clone(), None)
                }
            };
            let keys = match (&s.shared, &card) {
                (Some(sh), Some(c)) => sh.keys_for_write(id, &c.created_at)?,
                _ => self.keys_for_read(s, id)?,
            };
            let saved_at = iso_of(now);
            let path = self.hh_path(s, id);
            let current_bytes = fs::read(&path).ok();
            let current = current_bytes.as_deref().map(crypto::digest);
            // 開いた後にほかの保存が先にあったか（あれば上書きせず分岐として残す）
            let forked = current.as_deref() != Some(parent.as_str());
            // 見本: 最初の状態から変わっているかを決める（0247 の6）。セットの見本を直した版は、ある間は変わっている
            let sample_changed_now = match label.sample.as_mut() {
                Some(info) if info.origin.is_none() => {
                    if set_initial {
                        carry.sample_initial =
                            Some(self.new_initial(initial_sections(&body), &saved_at));
                    } else if carry.sample_initial.is_none() && !forked {
                        // 最初の状態をまだ持たない見本（最初の状態を書く版より前に作った見本）は、保存する前のファイルの本文を最初の状態にする
                        // （更新の後、はじめて直す直前の中身。利用者の判断）。分岐のときは相手の本文なので使わない
                        if let Some((_, Value::Object(m), _)) = current_bytes
                            .as_deref()
                            .and_then(|b| self.decode_household(s, id, b).ok())
                        {
                            carry.sample_initial =
                                Some(self.new_initial(initial_sections(&m), &saved_at));
                        }
                    }
                    let changed = sample_changed(&body, carry.sample_initial.as_ref());
                    info.changed = changed;
                    Some(changed)
                }
                Some(info) => {
                    info.changed = true;
                    Some(true)
                }
                None => None,
            };
            let plain = Zeroizing::new(self.with_meta(
                body,
                &customer_no,
                &label,
                &saved_at,
                now,
                generation + 1,
                author.as_ref(),
                &mut carry,
            ));
            let header = HouseholdHeader {
                cipher: String::new(),
                compression: "none".into(),
                device_id: s.device_id.clone(),
                format: HOUSEHOLD_FORMAT.into(),
                format_version: migrate::CURRENT.into(),
                generation: generation + 1,
                household_id: id.to_owned(),
                key_id: keys.current_id.clone(),
                nonce: String::new(),
                parent_revision: Some(parent.clone()),
            };
            let bytes = container::seal_household(header, &keys.current, &plain);
            if forked {
                // 同じ分岐でもう写しを残していれば、その写しを最後の中身で置き換える（試すたびに写しを増やさない）
                let aside =
                    earlier_aside.unwrap_or_else(|| self.aside_path(id, generation + 1, "ours"));
                atomic::replace_no_prev(&aside, &bytes)?;
                Err(aside)
            } else {
                atomic::replace_as(&path, &bytes, fail, Self::hh_tag(s).as_deref())?;
                // 世帯ファイルを差し替えたので、ここから先（一覧の欄）が書けなくても保存はできたことにする（開いた状態の指紋と世代を進める。
                // 進めないと、以後の保存が毎回分岐になる。0273）。この PC の一覧はメモリに直してあるので次に事務所データを書くときに、
                // 共有の一覧の欄のファイルは次の保存で書き直す
                let mut pending = None;
                match (&mut s.shared, card) {
                    (Some(sh), Some(mut c)) => {
                        c.updated_at = saved_at.clone();
                        c.updated_by = author;
                        c.summary = summary.to_owned();
                        c.generation = generation + 1;
                        c.label = label;
                        if self.write_card(sh, id, &c).is_err() && card_pending.is_some() {
                            pending = Some(c);
                        }
                        sh.touch(id, now);
                    }
                    _ => {
                        if let Some(e) = s.data.households.get_mut(id) {
                            e.updated_at = saved_at.clone();
                            e.summary = summary.to_owned();
                            e.label = label;
                        }
                        let _ = self.write_office(s);
                    }
                }
                self.daily_backup(s);
                Ok((
                    crypto::digest(&bytes),
                    saved_at,
                    sample_changed_now,
                    pending,
                ))
            }
        };
        match outcome {
            Err(aside) => {
                if let Some(st) = g.opened.get_mut(id) {
                    st.conflict = Some(aside);
                }
                Err(StoreError::CONFLICT)
            }
            Ok((digest, saved_at, sample_changed_now, card_pending)) => {
                g.opened.insert(
                    id.to_owned(),
                    OpenState {
                        parent_revision: digest,
                        generation: generation + 1,
                        read_only: false,
                        carry,
                        conflict: None,
                        card_pending,
                    },
                );
                Ok(Saved {
                    generation: generation + 1,
                    saved_at,
                    sample_changed: sample_changed_now,
                })
            }
        }
    }

    /// 分岐のときに残す写しの場所（PCの中の `conflicts/`。暗号化のまま）
    fn aside_path(&self, id: &str, generation: u64, side: &str) -> PathBuf {
        let mut r = [0u8; 4];
        crypto::fill_random(&mut r);
        self.root.join(CONFLICTS_DIR).join(format!(
            "{id}.{HOUSEHOLD_EXT}.conflict-{side}-{generation}-{}",
            crypto::hex_encode(&r)
        ))
    }

    /// 世帯の表示の番号と番号の中身
    fn label_of(s: &Session, id: &str) -> Result<(String, Label), StoreError> {
        match &s.shared {
            Some(sh) => {
                let c = sh.read_card(id)?;
                Ok((c.customer_no, c.label))
            }
            None => s
                .data
                .households
                .get(id)
                .map(|e| (e.customer_no.clone(), e.label.clone()))
                .ok_or(StoreError::UNKNOWN_HOUSEHOLD),
        }
    }

    /// 世帯の表示の番号と番号の中身を書く（事務所で共有しているときは世帯の札。この PC の事務所データも書く）
    fn put_label(
        &self,
        s: &mut Session,
        id: &str,
        customer_no: &str,
        label: Label,
    ) -> Result<(), StoreError> {
        match &s.shared {
            Some(sh) => {
                let mut card = sh.read_card(id)?;
                card.customer_no = customer_no.to_owned();
                card.label = label;
                sh.write_card(id, &card)?;
            }
            None => {
                let e = s
                    .data
                    .households
                    .get_mut(id)
                    .ok_or(StoreError::UNKNOWN_HOUSEHOLD)?;
                e.customer_no = customer_no.to_owned();
                e.label = label;
            }
        }
        self.write_office(s)
    }

    /// 開いて使える状態の世帯の操作の前置き
    fn ready_session<'a>(&self, g: &'a mut Inner) -> Result<&'a mut Session, StoreError> {
        let s = Self::session(g)?;
        Self::usable(s)?;
        self.refresh_shared(s)?;
        Self::writable(s)?;
        Ok(s)
    }

    /// ほかの顧客の世帯に同じ番号（または同じ通し番号と枝番）があるか。区分ごとの通し番号では、同じ区分の同じ通し番号と枝番だけ
    /// （A0001 と C0001 は別の番号。0284）
    fn duplicate_of(
        s: &Session,
        labels: &[(String, String, Label)],
        id: &str,
        no: &str,
        label: &Label,
    ) -> bool {
        let per_category = Self::serial_mode_of(s) == SerialMode::PerCategory;
        labels.iter().any(|(k, c, l)| {
            k != id
                && !l.is_sample()
                && (c == no
                    || (label.serial.is_some()
                        && l.serial == label.serial
                        && l.branch == label.branch
                        && (!per_category || l.category == label.category)))
        })
    }

    /// 表示用の顧客番号を変える（内部IDは変わらない。同じ番号があっても止めない。0012 の1）。
    /// 区分の記号＋通し番号（枝番つきを含む）の形なら体系の番号として持ち、そうでなければ自由な番号として持つ（区分はそのまま。0033）。
    /// 見本の番号は変えられない
    pub fn rename(&self, id: &str, customer_no: &str) -> Result<RenameOutcome, StoreError> {
        let c = customer_no.trim();
        if !valid_customer_no(c) {
            return Err(StoreError::CUSTOMER_NO);
        }
        if !crypto::is_uuid(id) {
            return Err(StoreError::UNKNOWN_HOUSEHOLD);
        }
        let mut g = self.lock();
        let s = self.ready_session(&mut g)?;
        let (old_no, old) = Self::label_of(s, id)?;
        if old.is_sample() {
            return Err(StoreError::SAMPLE);
        }
        // 同じ番号をそのまま入れたときは何も変えない（今までの「PCの接頭辞＋連番」の番号 `A0001` を、
        // 番号を変える欄を開いて閉じただけで区分 A の体系の番号と読み替えない）
        if c == old_no {
            let duplicate = Self::duplicate_of(s, &Self::all_labels(s), id, &old_no, &old);
            return Ok(RenameOutcome {
                customer_no: old_no,
                duplicate,
            });
        }
        let (no, label) = match numbering::parse_structured(c, &Self::categories_of(s)) {
            Some((code, serial, branch)) => {
                let l = Label {
                    category: code,
                    serial: Some(serial),
                    branch,
                    sample: None,
                    fictional: old.fictional,
                    former_nos: old.former_nos.clone(),
                };
                (l.display().expect("体系の番号"), l)
            }
            None => (
                c.to_owned(),
                Label {
                    category: old.category.clone(),
                    fictional: old.fictional,
                    former_nos: old.former_nos.clone(),
                    ..Label::default()
                },
            ),
        };
        let labels = Self::all_labels(s);
        let duplicate = Self::duplicate_of(s, &labels, id, &no, &label);
        // FP が先の通し番号を入れたら、次に振る番号をその先へ進める（使い回さない。区分ごとの次の番号も同じ。0284）
        if let Some(n) = label.serial {
            if n >= s.data.numbering.next_serial {
                s.data.numbering.next_serial = n.saturating_add(1);
            }
            Self::advance_category(
                &mut s.data.numbering,
                label.category.as_deref().unwrap_or(""),
                n,
            );
        }
        self.put_label(s, id, &no, label)?;
        self.sync_roster_next(s);
        Ok(RenameOutcome {
            customer_no: no,
            duplicate,
        })
    }

    /// 世帯の区分を変える（0033）。体系の番号は記号だけが変わり、通し番号と枝番はそのまま（C0042 → A0042。区分なしの 0042 → A0042）。
    /// 自由な番号は番号を変えない（区分だけを持つ）
    pub fn set_category(&self, id: &str, code: &str) -> Result<RenameOutcome, StoreError> {
        if !crypto::is_uuid(id) {
            return Err(StoreError::UNKNOWN_HOUSEHOLD);
        }
        let mut g = self.lock();
        let s = self.ready_session(&mut g)?;
        if !Self::categories_of(s).iter().any(|c| c.code == code) {
            return Err(StoreError::CATEGORY);
        }
        let (old_no, mut label) = Self::label_of(s, id)?;
        if label.is_sample() {
            return Err(StoreError::SAMPLE);
        }
        // 区分ごとの通し番号では、体系の番号の世帯は新しい区分の次の番号を振り直し、前の番号を残す（C0042 → A0015。0284）。
        // 枝番は外す（枝番は元の通し番号の世帯との関係なので、新しい番号には付けない）。同じ区分を選んだときは何も変えない
        let renumber = Self::serial_mode_of(s) == SerialMode::PerCategory
            && label.serial.is_some()
            && label.category.as_deref() != Some(code);
        if renumber {
            let labels = Self::all_labels(s);
            let mut num = s.data.numbering.clone();
            let n = Self::allocate(s, &mut num, &labels, Some(code))?;
            s.data.numbering = num;
            numbering::push_former(&mut label.former_nos, &old_no);
            label.serial = Some(n);
            label.branch = None;
        }
        label.category = Some(code.to_owned());
        let no = label.display().unwrap_or(old_no);
        let duplicate = Self::duplicate_of(s, &Self::all_labels(s), id, &no, &label);
        self.put_label(s, id, &no, label)?;
        if renumber {
            self.sync_roster_next(s);
        }
        Ok(RenameOutcome {
            customer_no: no,
            duplicate,
        })
    }

    /// 自由な番号（今までの「PCの接頭辞＋連番」の番号を含む）の世帯に、区分の記号＋新しい通し番号を付ける（一方向。0033）。
    /// 区分が無ければ新規〔C〕（区分を使わないときは通し番号だけ）。既に体系の番号なら何もしない
    pub fn assign_serial(&self, id: &str) -> Result<RenameOutcome, StoreError> {
        if !crypto::is_uuid(id) {
            return Err(StoreError::UNKNOWN_HOUSEHOLD);
        }
        let mut g = self.lock();
        let s = self.ready_session(&mut g)?;
        let (old_no, mut label) = Self::label_of(s, id)?;
        if label.is_sample() {
            return Err(StoreError::SAMPLE);
        }
        if label.serial.is_some() {
            return Ok(RenameOutcome {
                customer_no: old_no,
                duplicate: false,
            });
        }
        let cats = Self::categories_of(s);
        let code = match label
            .category
            .as_deref()
            .filter(|c| cats.iter().any(|x| x.code == *c))
        {
            Some(c) => Some(c.to_owned()),
            None => Self::pick_category(&cats, None)?,
        };
        let labels = Self::all_labels(s);
        let mut num = s.data.numbering.clone();
        let serial = Self::allocate(s, &mut num, &labels, code.as_deref())?;
        s.data.numbering = num;
        label = Label {
            category: code,
            serial: Some(serial),
            branch: None,
            sample: None,
            fictional: label.fictional,
            former_nos: label.former_nos,
        };
        let no = label.display().expect("体系の番号");
        self.put_label(s, id, &no, label)?;
        self.sync_roster_next(s);
        Ok(RenameOutcome {
            customer_no: no,
            duplicate: false,
        })
    }

    /// 顧客の世帯を見本の棚へ移す（中身は架空であることを FP が確かめた後に呼ぶ。0033）。顧客番号は外れ、番号は付かない（0247 の1）。
    /// 外れた通し番号は使い回さない。`reserved` は見本の名前に使えない名前（アプリのセットの見本の名前）。
    /// 世帯ファイルの meta も書き直す（一覧を世帯ファイルから作り直すときに、顧客の世帯として戻らないように。[`Store::rewrite_meta`]）
    pub fn make_sample(
        &self,
        id: &str,
        req: &SampleRequest,
        reserved: &[String],
    ) -> Result<RenameOutcome, StoreError> {
        if !crypto::is_uuid(id) {
            return Err(StoreError::UNKNOWN_HOUSEHOLD);
        }
        let mut g = self.lock();
        let s = self.ready_session(&mut g)?;
        let (_, label) = Self::label_of(s, id)?;
        // 登録した見本はセットの見本を直した版ではない
        if label.is_sample() || req.origin.is_some() {
            return Err(StoreError::SAMPLE);
        }
        let (old_no, old_label) = Self::label_of(s, id)?;
        let (no, label) = Self::new_sample(&Self::all_labels(s), req, reserved)?;
        // 先に世帯ファイルの meta を書き、後で一覧を書く（一覧を書けなければ meta を前に戻す。失敗＝何も変わらない）。
        // 世帯ファイルには、今の本文（画面がメモと面談の履歴・お客さまから受け取った物の記録を外して保存した後の本文）を最初の状態として書く（0247 の6）
        self.rewrite_meta(&mut g, id, &no, &label, InitialEdit::FromBody)?;
        let s = Self::session(&mut g)?;
        if let Err(e) = self.put_label(s, id, &no, label) {
            let _ = self.rewrite_meta(&mut g, id, &old_no, &old_label, InitialEdit::Clear);
            return Err(e);
        }
        Ok(RenameOutcome {
            customer_no: no,
            duplicate: false,
        })
    }

    /// 一覧の欄（番号の中身）を変えるときに、世帯ファイルの meta（`customerNo`・`sample`）を `customer_no`・`label` の形に書き直す
    /// （中身は変えない。0247 の1）。ふつうの保存と同じく一時ファイルからの差し替えで、世代を1つ進め、直前の世代を残す。
    /// 書かないとき（次に保存したときに直る）: 閲覧だけで開く形式の版（MINOR が新しい）のファイル・事務所の共有でほかのメンバーが
    /// 開いている世帯（書くと相手の次の保存が分岐になる。共有では一覧の欄のファイルが正）。開いている世帯は、開いたときのファイルのままなら、
    /// 次の保存が分岐にならないよう開いた状態の世代と指紋も進める（ほかの保存が先にあったときは、そのまま分岐として見つける）
    fn rewrite_meta(
        &self,
        g: &mut Inner,
        id: &str,
        customer_no: &str,
        label: &Label,
        initial: InitialEdit,
    ) -> Result<(), StoreError> {
        let fail = g.fail;
        let now = self.now();
        let Some((old_digest, new_digest, generation, carry)) = self.write_meta_of(
            Self::session(g)?,
            id,
            customer_no,
            label,
            fail,
            now,
            initial,
        )?
        else {
            return Ok(());
        };
        if let Some(st) = g.opened.get_mut(id) {
            if st.parent_revision == old_digest && !st.read_only {
                st.parent_revision = new_digest;
                st.generation = generation;
                st.carry = carry;
            }
        }
        Ok(())
    }

    /// [`Store::rewrite_meta`] の中身（書いたら (前の指紋, 新しい指紋, 新しい世代, 持ち越し)、書かなければ None）
    #[allow(clippy::type_complexity, clippy::too_many_arguments)]
    fn write_meta_of(
        &self,
        s: &Session,
        id: &str,
        customer_no: &str,
        label: &Label,
        fail: FailPoint,
        now: i64,
        initial: InitialEdit,
    ) -> Result<Option<(String, String, u64, MetaCarry)>, StoreError> {
        if let Some(sh) = &s.shared {
            if sh.presence_map(now).get(id).is_some_and(|v| !v.is_empty()) {
                return Ok(None);
            }
        }
        {
            let path = self.hh_path(s, id);
            let bytes = match fs::read(&path) {
                Ok(b) => b,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
                Err(_) => return Err(StoreError::IO),
            };
            let (h, value, access) = self.decode_household(s, id, &bytes)?;
            if access == Access::ReadOnly {
                return Ok(None);
            }
            let mut carry = MetaCarry::from_body(&value);
            let Value::Object(body) = value else {
                return Err(StoreError::CORRUPT);
            };
            match initial {
                InitialEdit::Keep => {}
                InitialEdit::FromBody => {
                    carry.sample_initial =
                        Some(self.new_initial(initial_sections(&body), &iso_of(now)));
                }
                InitialEdit::Clear => carry.sample_initial = None,
            }
            let author = s.shared.as_ref().map(|sh| sh.me.clone());
            let card = match &s.shared {
                Some(sh) => Some(sh.read_card(id)?),
                None => None,
            };
            let keys = match (&s.shared, &card) {
                (Some(sh), Some(c)) => sh.keys_for_write(id, &c.created_at)?,
                _ => self.keys_for_read(s, id)?,
            };
            let plain = Zeroizing::new(self.with_meta(
                body,
                customer_no,
                label,
                &iso_of(now),
                now,
                h.generation + 1,
                author.as_ref(),
                &mut carry,
            ));
            let parent = crypto::digest(&bytes);
            let header = HouseholdHeader {
                cipher: String::new(),
                compression: "none".into(),
                device_id: s.device_id.clone(),
                format: HOUSEHOLD_FORMAT.into(),
                format_version: migrate::CURRENT.into(),
                generation: h.generation + 1,
                household_id: id.to_owned(),
                key_id: keys.current_id.clone(),
                nonce: String::new(),
                parent_revision: Some(parent.clone()),
            };
            let out = container::seal_household(header, &keys.current, &plain);
            atomic::replace_as(&path, &out, fail, Self::hh_tag(s).as_deref())?;
            // 世帯ファイルを差し替えたので、一覧の欄の世代を書けなくても書いたことにする（開いた状態を進める。0273）
            if let (Some(sh), Some(mut c)) = (&s.shared, card) {
                c.generation = h.generation + 1;
                let _ = self.write_card(sh, id, &c);
            }
            Ok(Some((
                parent,
                crypto::digest(&out),
                h.generation + 1,
                carry,
            )))
        }
    }

    /// 架空の世帯をお客さまの世帯にする（印を外す。一方向: お客さまの世帯を架空にする操作は無い）。番号はそのまま。
    /// 印の無い世帯では何もしない（false を返す）
    pub fn make_client(&self, id: &str) -> Result<bool, StoreError> {
        if !crypto::is_uuid(id) {
            return Err(StoreError::UNKNOWN_HOUSEHOLD);
        }
        let mut g = self.lock();
        let s = self.ready_session(&mut g)?;
        let (no, mut label) = Self::label_of(s, id)?;
        if !label.fictional {
            return Ok(false);
        }
        label.fictional = false;
        self.put_label(s, id, &no, label)?;
        Ok(true)
    }

    /// 見本の名前・絞り込みの項目・家族の形・本人の年代を直す（0033・0247 の1）。セットの見本を直した版（出どころあり）は直せない
    /// （セットの定義が正）。名前はほかの見本と `reserved`（アプリのセットの見本の名前）に重ならない。世帯ファイルの meta も書き直す
    #[allow(clippy::too_many_arguments)]
    pub fn update_sample(
        &self,
        id: &str,
        name: &str,
        traits: &[String],
        family: u8,
        age: u8,
        reserved: &[String],
    ) -> Result<(), StoreError> {
        if !crypto::is_uuid(id) {
            return Err(StoreError::UNKNOWN_HOUSEHOLD);
        }
        let mut g = self.lock();
        let s = self.ready_session(&mut g)?;
        let (no, mut label) = Self::label_of(s, id)?;
        let Some(info) = label.sample.as_mut() else {
            return Err(StoreError::SAMPLE);
        };
        if info.origin.is_some() {
            return Err(StoreError::SAMPLE);
        }
        numbering::check_sample_request(&SampleRequest {
            family,
            age,
            name: name.to_owned(),
            traits: traits.to_vec(),
            origin: None,
            group: None,
        })?;
        Self::check_sample_name(&Self::all_labels(s), name, reserved, Some(id))?;
        let old_label = Self::label_of(s, id)?.1;
        info.name = numbering::sample_name_key(name);
        info.traits = traits.to_vec();
        info.family = family;
        info.age = age;
        // 先に世帯ファイルの meta を書き、後で一覧を書く（一覧を書けなければ meta を前に戻す）
        self.rewrite_meta(&mut g, id, &no, &label, InitialEdit::Keep)?;
        let s = Self::session(&mut g)?;
        if let Err(e) = self.put_label(s, id, &no, label) {
            let _ = self.rewrite_meta(&mut g, id, &no, &old_label, InitialEdit::Keep);
            return Err(e);
        }
        Ok(())
    }

    /// 区分の設定（区分の一覧と、区分を使うかを決めたか。0033）
    pub fn categories(&self) -> Result<CategorySettings, StoreError> {
        let mut g = self.lock();
        let s = Self::session(&mut g)?;
        // 事務所で共有しているときは、名簿がほかの PC で書き換えられていれば読み直す（読めなければ手元の値）
        let _ = self.refresh_shared(s);
        Ok(CategorySettings {
            categories: Self::categories_of(s),
            decided: Self::decided_of(s),
            serial_mode: Self::serial_mode_of(s),
            next_numbers: Self::next_numbers_of(s),
            moved: vec![],
        })
    }

    /// 区分の設定を変える（足す・名前を変える・記号を変える・使っていない区分を消す。0033）。
    /// 記号を変えた区分の世帯は、体系の番号の記号も付け替える（通し番号はそのまま）。事務所で共有しているときは名簿に書く。
    /// 空の変更は「区分を使わない」。どちらでも、区分を使うかを決めたことになる（初めの「区分を使いますか？」の答えもこれで書く）
    pub fn set_categories(&self, edits: &[CategoryEdit]) -> Result<CategorySettings, StoreError> {
        self.set_categories_with(edits, None)
    }

    /// 区分の設定と通し番号の振り方を変える（0033・0284）。`mode` が None なら振り方は今のまま（区分を使わなくなったら区分をまたいで1本）。
    /// 区分を使わないときに区分ごとは選べない。振り方を変えても、すでに付いた番号は変えない（付け替えない）:
    /// 区分ごとにしたときの各区分の次の番号は、その区分で使った一番大きい番号（前の番号・消した番号を含む）の次（使っていなければ 1）、
    /// 区分をまたいで1本に戻したときは、全体で使った一番大きい番号の次。記号を付け替えた区分は、その区分の次の番号を引き継ぐ
    pub fn set_categories_with(
        &self,
        edits: &[CategoryEdit],
        mode: Option<SerialMode>,
    ) -> Result<CategorySettings, StoreError> {
        self.set_categories_moving(edits, mode, &[], false)
    }

    /// 区分の設定を変えるときに、世帯が使っている区分も消す（0284 の追記 2026-12-05）。`moves` で、消す区分ごとに世帯の移し先と、
    /// 確認画面で見せた世帯の数を受け取る。移す世帯の番号は「区分を変える」と同じ決まり（区分ごとに通し番号なら移し先の次の番号に
    /// 振り直して前の番号を残す。区分をまたいで通し番号なら記号だけが変わる）。区分をすべて消すとき（`to` が無し）は区分なしの番号に戻す
    /// （区分をまたいで通し番号のときは数字をそのまま〔C0042 → 0042〕、同じ番号があれば新しい番号。区分ごとに通し番号のときは
    /// 区分なしの新しい通し番号。どちらも前の番号を残す）。振り方も同じ保存で変えるときは、変えた後の振り方で移す。
    /// - `preview` が true なら何も変えず、移す世帯の番号の変わり方の見込み（`moved`）だけを返す（確認画面に出す）
    /// - 世帯の数が確認画面と違う・移している世帯をほかの PC が先に変えた・移した後にその区分の世帯が増えたときは
    ///   `E_STORE_CATEGORY_CHANGED`（区分は消さない）
    /// - 先に世帯を移し、最後に区分を消す。この PC の中だけのときは事務所データを最後に1回書き、失敗したら全部を前の状態に戻す。
    ///   事務所で共有しているときは一覧の欄のファイルを1件ずつ書くので、途中で失敗すると移した世帯だけが移った状態になる
    ///   （どの世帯も、まだある区分の番号のままで、区分は消さない。もう一度保存すれば残りを移す）
    pub fn set_categories_moving(
        &self,
        edits: &[CategoryEdit],
        mode: Option<SerialMode>,
        moves: &[CategoryMove],
        preview: bool,
    ) -> Result<CategorySettings, StoreError> {
        let mut g = self.lock();
        let s = self.ready_session(&mut g)?;
        let plan = Self::plan_moves(s, edits, mode, moves)?;
        let moved: Vec<MovedNo> = plan
            .changes
            .iter()
            .map(|c| MovedNo {
                category: c.old.category.clone().unwrap_or_default(),
                from_no: c.old_no.clone(),
                to_no: c.new_no.clone(),
            })
            .collect();
        if preview {
            return Ok(CategorySettings {
                categories: Self::categories_of(s),
                decided: Self::decided_of(s),
                serial_mode: Self::serial_mode_of(s),
                next_numbers: Self::next_numbers_of(s),
                moved,
            });
        }
        let snapshot = s.shared.is_none().then(|| s.data.clone());
        let r = self
            .write_moves(s, &plan)
            .and_then(|()| self.apply_categories(s, edits, mode, !moves.is_empty()));
        match r {
            Ok(mut st) => {
                st.moved = moved;
                Ok(st)
            }
            Err(e) => {
                if let Some(d) = snapshot {
                    s.data = d;
                }
                Err(e)
            }
        }
    }

    /// 区分を消すときに移す世帯と、その番号を決める（何も書かない。0284 の追記 2026-12-05）。区分の設定の書式・使っている区分も
    /// ここで先に確認する（何かを書く前に止める）
    fn plan_moves(
        s: &Session,
        edits: &[CategoryEdit],
        mode: Option<SerialMode>,
        moves: &[CategoryMove],
    ) -> Result<MovePlan, StoreError> {
        let current = Self::categories_of(s);
        let labels = Self::all_labels(s);
        let kept: std::collections::HashSet<&str> =
            edits.iter().filter_map(|e| e.from.as_deref()).collect();
        let mut seen = std::collections::HashSet::new();
        for m in moves {
            let to_ok = match m.to.as_deref() {
                Some(t) => !edits.is_empty() && kept.contains(t),
                None => edits.is_empty(),
            };
            if !current.iter().any(|c| c.code == m.from)
                || kept.contains(m.from.as_str())
                || !seen.insert(m.from.as_str())
                || !to_ok
            {
                return Err(StoreError::CATEGORY);
            }
            let n = labels
                .iter()
                .filter(|(_, _, l)| !l.is_sample() && l.category.as_deref() == Some(&m.from))
                .count();
            if n != m.count as usize {
                return Err(StoreError::CATEGORY_CHANGED);
            }
        }
        let in_use: std::collections::HashSet<String> = labels
            .iter()
            .filter(|(_, _, l)| !l.is_sample())
            .filter_map(|(_, _, l)| l.category.clone())
            .filter(|c| !seen.contains(c.as_str()))
            .collect();
        let (cats, _) = numbering::apply_category_edits(&current, edits, &in_use)?;
        let before = Self::serial_mode_of(s);
        let after = match mode.unwrap_or(before) {
            SerialMode::PerCategory if cats.is_empty() => {
                if mode.is_some() {
                    return Err(StoreError::CATEGORY);
                }
                SerialMode::Shared
            }
            m => m,
        };
        // 区分をすべて消すときは、今の振り方で区分なしの番号を決める。残る区分へ移すときは、保存した後の振り方
        let move_mode = if edits.is_empty() { before } else { after };
        let mut num = s.data.numbering.clone();
        let mut work = labels.clone();
        let mut changes = vec![];
        for m in moves {
            // 通し番号の順（同じなら枝番・表示の番号・内部ID の順）に移す。どの PC でも同じ順
            let mut idx: Vec<usize> = (0..work.len())
                .filter(|&i| {
                    !work[i].2.is_sample() && work[i].2.category.as_deref() == Some(&m.from)
                })
                .collect();
            idx.sort_by(|&a, &b| {
                let (ka, na, la) = &work[a];
                let (kb, nb, lb) = &work[b];
                (la.serial.unwrap_or(u32::MAX), &la.branch, na, ka).cmp(&(
                    lb.serial.unwrap_or(u32::MAX),
                    &lb.branch,
                    nb,
                    kb,
                ))
            });
            for i in idx {
                let (id, old_no, old) = work[i].clone();
                let mut l = old.clone();
                match m.to.as_deref() {
                    Some(t) => {
                        if l.serial.is_some() && move_mode == SerialMode::PerCategory {
                            let n = Self::allocate_as(s, move_mode, &mut num, &work, Some(t))?;
                            numbering::push_former(&mut l.former_nos, &old_no);
                            l.serial = Some(n);
                            l.branch = None;
                        }
                        l.category = Some(t.to_owned());
                    }
                    None => {
                        l.category = None;
                        if let Some(n) = l.serial {
                            let keep = numbering::format_no("", n, l.branch.as_deref());
                            let taken = work.iter().any(|(k, c, x)| {
                                *k != id && (*c == keep || x.former_nos.contains(&keep))
                            });
                            if move_mode == SerialMode::PerCategory || taken {
                                l.serial = Some(Self::next_serial(&mut num, &work, "")?);
                                l.branch = None;
                            }
                            numbering::push_former(&mut l.former_nos, &old_no);
                        }
                    }
                }
                let new_no = l.display().unwrap_or_else(|| old_no.clone());
                work[i] = (id.clone(), new_no.clone(), l.clone());
                changes.push(PlannedMove {
                    id,
                    old_no,
                    old,
                    new_no,
                    new: l,
                });
            }
        }
        Ok(MovePlan { num, changes })
    }

    /// 決めた移し方で世帯を移す（区分はまだ消さない。0284 の追記 2026-12-05）。番号は使い回さないよう、次の番号を先に進める。
    /// この PC の中だけのときはメモリの中だけを変える（事務所データは区分の設定と一緒に1回書く）。事務所で共有しているときは、
    /// 名簿を読んだ後にほかの PC が書き換えていれば何も書かずに止め、一覧の欄のファイルを1件ずつ、読み直して決めた時と同じか確認してから書く
    fn write_moves(&self, s: &mut Session, plan: &MovePlan) -> Result<(), StoreError> {
        if plan.changes.is_empty() {
            return Ok(());
        }
        match &s.shared {
            None => {
                for c in &plan.changes {
                    let e = s
                        .data
                        .households
                        .get_mut(&c.id)
                        .ok_or(StoreError::UNKNOWN_HOUSEHOLD)?;
                    e.customer_no = c.new_no.clone();
                    e.label = c.new.clone();
                }
            }
            Some(sh) => {
                if sh.roster_changed() {
                    return Err(StoreError::OFFICE_BUSY);
                }
                for c in &plan.changes {
                    let mut card = sh.read_card(&c.id)?;
                    if card.customer_no != c.old_no || card.label != c.old {
                        return Err(StoreError::CATEGORY_CHANGED);
                    }
                    card.customer_no = c.new_no.clone();
                    card.label = c.new.clone();
                    self.write_card(sh, &c.id, &card)?;
                }
            }
        }
        s.data.numbering = plan.num.clone();
        Ok(())
    }

    /// 区分の設定と振り方を書く（[`Store::set_categories_with`] の中身。世帯を移した後に呼ぶ。`moving` のときに、移した後で
    /// まだ消す区分の世帯がある〔ほかの PC が足した〕なら `E_STORE_CATEGORY_CHANGED`）
    fn apply_categories(
        &self,
        s: &mut Session,
        edits: &[CategoryEdit],
        mode: Option<SerialMode>,
        moving: bool,
    ) -> Result<CategorySettings, StoreError> {
        let current = Self::categories_of(s);
        let labels = Self::all_labels(s);
        let in_use: std::collections::HashSet<String> = labels
            .iter()
            .filter(|(_, _, l)| !l.is_sample())
            .filter_map(|(_, _, l)| l.category.clone())
            .collect();
        let (cats, renames) =
            numbering::apply_category_edits(&current, edits, &in_use).map_err(|e| {
                if moving && e == StoreError::CATEGORY_IN_USE {
                    StoreError::CATEGORY_CHANGED
                } else {
                    e
                }
            })?;
        let before = Self::serial_mode_of(s);
        let mode = match mode.unwrap_or(before) {
            SerialMode::PerCategory if cats.is_empty() => {
                if mode.is_some() {
                    return Err(StoreError::CATEGORY);
                }
                SerialMode::Shared
            }
            m => m,
        };
        // 区分ごとの次の番号: 記号を付け替えた区分は引き継ぐ（入れ替えても取り違えないよう、前の値から作る）
        let mut num = s.data.numbering.clone();
        if let Some(rn) = s
            .shared
            .as_ref()
            .and_then(|sh| sh.roster.next_by_category.as_ref())
        {
            for (code, n) in rn {
                let e = num.next_by_category.entry(code.clone()).or_insert(*n);
                *e = (*e).max(*n);
            }
        }
        let old_next = num.next_by_category.clone();
        for (from, _) in &renames {
            num.next_by_category.remove(from);
        }
        for (from, to) in &renames {
            if let Some(n) = old_next.get(from) {
                let e = num.next_by_category.entry(to.clone()).or_insert(*n);
                *e = (*e).max(*n);
            }
        }
        // 番号の中身は記号を付け替えた後の形で数える
        let renamed: HashMap<&str, &str> = renames
            .iter()
            .map(|(a, b)| (a.as_str(), b.as_str()))
            .collect();
        let after: Vec<(String, String, Label)> = labels
            .iter()
            .map(|(id, no, l)| {
                let mut l = l.clone();
                if let Some(to) = l.category.as_deref().and_then(|c| renamed.get(c)) {
                    l.category = Some((*to).to_owned());
                }
                (id.clone(), no.clone(), l)
            })
            .collect();
        match (before, mode) {
            (SerialMode::Shared, SerialMode::PerCategory) => {
                for c in &cats {
                    let used = Self::max_used(&after, Some(&c.code));
                    let e = num.next_by_category.entry(c.code.clone()).or_insert(1);
                    *e = (*e).max(used + 1).max(1);
                }
            }
            (SerialMode::PerCategory, SerialMode::Shared) => {
                let used = Self::max_used(&after, None);
                num.next_serial = num.next_serial.max(used + 1).max(1);
            }
            _ => {}
        }
        if let Some(sh) = s.shared.as_mut() {
            let mut r = sh.roster.clone();
            r.categories = Some(cats.clone());
            r.serial_mode = Some(mode);
            r.next_by_category =
                (!num.next_by_category.is_empty()).then(|| num.next_by_category.clone());
            r.updated_at = iso_of(self.now());
            r.updated_by = Some(sh.me.member_id.clone());
            let m = sh.master.clone();
            sh.write_roster(r, &m)?;
        }
        num.categories = cats.clone();
        num.decided = true;
        num.serial_mode = mode;
        s.data.numbering = num;
        let renamed: HashMap<&str, &str> = renames
            .iter()
            .map(|(a, b)| (a.as_str(), b.as_str()))
            .collect();
        for (id, no, mut label) in labels {
            let Some(to) = label.category.as_deref().and_then(|c| renamed.get(c)) else {
                continue;
            };
            label.category = Some((*to).to_owned());
            let shown = label.display().unwrap_or(no);
            match &s.shared {
                Some(sh) => {
                    let mut card = sh.read_card(&id)?;
                    card.customer_no = shown;
                    card.label = label;
                    sh.write_card(&id, &card)?;
                }
                None => {
                    if let Some(e) = s.data.households.get_mut(&id) {
                        e.customer_no = shown;
                        e.label = label;
                    }
                }
            }
        }
        self.write_office(s)?;
        Ok(CategorySettings {
            categories: cats,
            decided: true,
            serial_mode: Self::serial_mode_of(s),
            next_numbers: Self::next_numbers_of(s),
            moved: vec![],
        })
    }

    /// 完全削除（0013 の5）: 世帯ファイル・直前の世代・アプリが管理するバックアップの写しを消し、鍵置き場からその世帯の鍵を消す。
    /// 削除の記録（世帯の内部IDと日付だけ）を残す。鍵置き場の古い世代（最大30日）が入れ替わると、どこにも読める鍵が無くなる。
    /// 事務所で共有しているときは、共有フォルダの世帯ファイル・世帯の札・開いている印・すべての時代の世帯の鍵の札も消す（0023 の9）。
    /// 完全削除の確かめ（`confirm`）が、その世帯に合うか（[`Store::delete`] と同じ判定。消す前に AI への共有を取り消すかを決めるため。0247 の1）
    pub fn delete_confirms(&self, id: &str, confirm: &str) -> bool {
        if !crypto::is_uuid(id) {
            return false;
        }
        let mut g = self.lock();
        let Ok(s) = Self::session(&mut g) else {
            return false;
        };
        Self::label_of(s, id).is_ok_and(|(no, label)| delete_confirmed(confirm, &no, &label))
    }

    /// `confirm` は FP が打った顧客番号（見本では見本の名前。0247 の1。取り違えて消さないため）。空の `confirm` は、どの世帯でも断る
    pub fn delete(&self, id: &str, confirm: &str) -> Result<(), StoreError> {
        if !crypto::is_uuid(id) {
            return Err(StoreError::UNKNOWN_HOUSEHOLD);
        }
        let mut g = self.lock();
        let now = self.now();
        {
            let s = Self::session(&mut g)?;
            Self::usable(s)?;
            self.refresh_shared(s)?;
            Self::writable(s)?;
            let (customer_no, label) = Self::label_of(s, id)?;
            if !delete_confirmed(confirm, &customer_no, &label) {
                return Err(StoreError::CONFIRM);
            }
            self.erase(s, id, now)?;
        }
        g.opened.remove(id);
        Ok(())
    }

    /// 見本を最初の状態に戻す（0247 の6）。
    /// - セットの見本を直した版（出どころあり）: 直した版を完全削除と同じ消し方で消す（答え `Removed`）
    /// - 自分で作った見本: 本文の区画を最初の状態（`sampleInitial`。古い形式の版なら変換の段に通してから）で置き換え、ふつうの保存と同じ道で書く
    ///   （直前の世代に戻す前の中身が残る。`meta` の「誰が直したか」の記録・同意と AI の記録・`sampleInitial` はそのまま）。答えは戻した後の世帯
    ///   （`Restored`。開いた印〔前回開いた世帯・事務所の共有の「開いている」〕は変えない）。最初の状態を持たない・変わっていなければ
    ///   [`StoreError::SAMPLE_NOT_CHANGED`]、最初の状態を今の版へ変換できなければ [`StoreError::SAMPLE_INITIAL`]（今の中身は変えない）
    /// - 顧客の世帯は [`StoreError::SAMPLE`]
    ///
    /// 画面は、保存していない変更を先に保存してから呼ぶ
    pub fn sample_reset(&self, id: &str) -> Result<SampleReset, StoreError> {
        if !crypto::is_uuid(id) {
            return Err(StoreError::UNKNOWN_HOUSEHOLD);
        }
        {
            let mut g = self.lock();
            let now = self.now();
            let s = Self::session(&mut g)?;
            Self::usable(s)?;
            // 共有では一覧の欄を読み直してから確かめる（ほかの PC が先に戻した・見本でなくなった）
            self.refresh_shared(s)?;
            Self::writable(s)?;
            let (_, label) = Self::label_of(s, id)?;
            let info = label.sample.as_ref().ok_or(StoreError::SAMPLE)?;
            if info.origin.is_some() {
                self.erase(s, id, now)?;
                g.opened.remove(id);
                return Ok(SampleReset::Removed);
            }
        }
        let opened = self.restore_initial(id)?;
        Ok(SampleReset::Restored {
            opened: Box::new(opened),
        })
    }

    /// 自分で作った見本の本文の区画を最初の状態で置き換えて保存し、戻した後の世帯を返す（[`Store::sample_reset`]）
    fn restore_initial(&self, id: &str) -> Result<Opened, StoreError> {
        // 今のファイルで開き直して、保存の起点（指紋・世代・持ち越し）をそろえる（開いた印は変えない）
        let o = self.open_marked(id, false, true)?;
        if o.read_only {
            return Err(StoreError::READ_ONLY);
        }
        let initial = self
            .lock()
            .opened
            .get(id)
            .and_then(|st| st.carry.sample_initial.clone())
            .ok_or(StoreError::SAMPLE_NOT_CHANGED)?;
        let sections = initial_sections_now(&initial).ok_or(StoreError::SAMPLE_INITIAL)?;
        let Ok(Value::Object(now)) = serde_json::from_str::<Value>(&o.body) else {
            return Err(StoreError::CORRUPT);
        };
        if initial_sections(&now) == sections {
            return Err(StoreError::SAMPLE_NOT_CHANGED);
        }
        // 戻した本文: 最初の状態の区画＋今の meta（誰が直したかの記録）＋今の同意と AI の記録（追記だけの決まり。戻して消さない）
        let mut body = sections;
        for k in std::iter::once("meta").chain(LEDGER_SECTIONS) {
            if let Some(v) = now.get(k) {
                body.insert(k.to_owned(), v.clone());
            }
        }
        let summary = {
            let mut g = self.lock();
            let s = Self::session(&mut g)?;
            match &s.shared {
                Some(sh) => sh.read_card(id)?.summary,
                None => s
                    .data
                    .households
                    .get(id)
                    .map(|e| e.summary.clone())
                    .unwrap_or_default(),
            }
        };
        self.save(
            id,
            &serde_json::to_string(&Value::Object(body)).expect("本文の JSON"),
            &summary,
        )?;
        self.open_marked(id, false, true)
    }

    /// 自分で作った見本の「今の状態を最初の状態にする」（0247 の6）: 今保存してある本文の区画で最初の状態（`sampleInitial`）を書き直す
    /// （ふつうの保存と同じ道で書く。中身は変えない）。答えの `sample_changed` は false。セットの見本を直した版・顧客の世帯は
    /// [`StoreError::SAMPLE`]。画面は、保存していない変更を先に保存してから呼ぶ
    pub fn sample_set_initial(&self, id: &str) -> Result<Saved, StoreError> {
        if !crypto::is_uuid(id) {
            return Err(StoreError::UNKNOWN_HOUSEHOLD);
        }
        let summary = {
            let mut g = self.lock();
            let s = self.ready_session(&mut g)?;
            let (_, label) = Self::label_of(s, id)?;
            if label.sample.as_ref().is_none_or(|x| x.origin.is_some()) {
                return Err(StoreError::SAMPLE);
            }
            match &s.shared {
                Some(sh) => sh.read_card(id)?.summary,
                None => s
                    .data
                    .households
                    .get(id)
                    .map(|e| e.summary.clone())
                    .unwrap_or_default(),
            }
        };
        let o = self.open_marked(id, false, true)?;
        if o.read_only {
            return Err(StoreError::READ_ONLY);
        }
        self.save_with(id, &o.body, &summary, true)
    }

    /// 世帯を消す（完全削除と、セットの見本を最初の状態に戻すときの共通の消し方。0013 の5）。確かめは呼ぶ側が済ませる
    fn erase(&self, s: &mut Session, id: &str, now: i64) -> Result<(), StoreError> {
        // Web のヒアリングの依頼（0273）: 世帯ファイルにある依頼の番号を、消す前に読んでおく（事務所データの依頼の記録の行も外すため）
        let file_requests = fs::read(self.hh_path(s, id))
            .ok()
            .and_then(|b| self.decode_household(s, id, &b).ok())
            .map(|(_, v, _)| hearing_request_ids(&v))
            .unwrap_or_default();
        // 0. 明細の取り込みで覚えた辞書から、この世帯だけで覚えた行を消す（振込の相手の名前が店の鍵として覚えられることがあるため。0268）。
        //    世帯を消す前に行う（途中で止まっても、世帯は残り、辞書の行が減るだけ）。共有フォルダの全員の辞書のファイルと、
        //    この PC の事務所データの毎日の写しも書き直す。事務所データ（と直前の世代）は最後に書く
        if let Some(sh) = &s.shared {
            sh.forget_household_in_dicts(id)?;
        }
        self.forget_in_office_backups(s, id, &file_requests)?;
        let dict_changed =
            crate::statement_dict::forget_households(&mut s.data.statement, |h| h == id);
        // 事務所データにある、この世帯の Web のヒアリングの依頼（顧客番号・URL・鍵と合言葉）と依頼の記録の行も外す（辞書の行と同じ扱い。0273）
        let hearing_changed = match s.data.hearing_requests.as_mut() {
            Some(m) => forget_household_hearing(m, id, &file_requests),
            None => false,
        };
        if let Some(sh) = &s.shared {
            sh.delete_household(id)?;
        } else {
            // 1. 世帯ファイル・直前の世代・一時ファイル
            let path = self.household_path(id);
            for p in [path.clone(), atomic::prev_path(&path)]
                .into_iter()
                .chain(atomic::temp_files(&path))
            {
                remove_if_exists(&p)?;
            }
            // 2. 今の鍵置き場から鍵を消す。直前の世代（.prev）にも鍵が残るので、新しい鍵置き場が開けることを確かめてから消す
            s.vault.remove(id);
            self.write_vault(s)?;
            let check = fs::read(self.vault_path()).map_err(|_| StoreError::IO)?;
            let v = Vault::decode(&check, &s.master)?;
            if v.contains(id) {
                return Err(StoreError::CORRUPT);
            }
            remove_if_exists(&atomic::prev_path(&self.vault_path()))?;
            // 前に書き終えられなかった鍵置き場の一時ファイル（強制終了の残り）にも、消した世帯の鍵が入っている。
            // 新しい鍵置き場が開けることを確かめたので消す
            for t in atomic::temp_files(&self.vault_path()) {
                remove_if_exists(&t)?;
            }
        }
        // 分岐の写し（PCの中）
        for p in files_starting_with(&self.root.join(CONFLICTS_DIR), id) {
            remove_if_exists(&p)?;
        }
        // 3. アプリが管理するバックアップの写し
        for dir in backup_dirs(&self.root.join(BACKUPS_DIR)) {
            remove_if_exists(
                &dir.join(HOUSEHOLDS_DIR)
                    .join(format!("{id}.{HOUSEHOLD_EXT}")),
            )?;
        }
        for dir in backup_dirs(
            &self
                .root
                .join(KEYS_DIR)
                .join(KEY_BACKUPS_DIR)
                .join(SHARED_KEY_BACKUPS),
        ) {
            remove_if_exists(&dir.join(format!("{id}.lphk")))?;
        }
        // 4. 削除の記録
        s.data.households.remove(id);
        s.data.deletions.push(Deletion {
            household_id: id.to_owned(),
            on: date_of(now),
        });
        if s.data.last_opened.as_deref() == Some(id) {
            s.data.last_opened = None;
        }
        self.write_office(s)?;
        if dict_changed || hearing_changed {
            // 書くと前の事務所データが直前の世代（.prev）に残るので、もう1回書いて直前の世代からも消す（0268・0273）
            self.write_office(s)?;
        }
        // 前に書き終えられなかった事務所データの一時ファイル（強制終了の残り）にも辞書が入っている。書き終えたので消す
        for t in atomic::temp_files(&self.office_data_path()) {
            remove_if_exists(&t)?;
        }
        Ok(())
    }

    /// 開いている世帯を閉じた（0270）: 自分の開いている印を消し、最後に開いた世帯を忘れる（次に起動したときに自動で開かない）。
    /// 新しい版の事務所データには書かない（開いたときも書かないため。閉じた印だけ消す）。書けなかったら覚えていた世帯は戻す
    pub fn close_current(&self) -> Result<(), StoreError> {
        self.leave_all();
        let mut g = self.lock();
        let s = Self::session(&mut g)?;
        if s.data.last_opened.is_none() || s.office_too_new {
            return Ok(());
        }
        let before = s.data.last_opened.take();
        if let Err(e) = self.write_office(s) {
            s.data.last_opened = before;
            return Err(e);
        }
        Ok(())
    }

    /// 事務所データの毎日の写し（`backups/<日付>/office.lpod`）の明細の辞書から、消す世帯で覚えた行を外す（0268）。Web のヒアリングの依頼も外す（0273）。
    /// 写しの形式の版はそのまま（中身の JSON の辞書の行だけを直して、同じ版で暗号化し直す）。今の親鍵で開けない写しは飛ばす（誰も開けない）
    fn forget_in_office_backups(
        &self,
        s: &Session,
        id: &str,
        file_requests: &std::collections::HashSet<String>,
    ) -> Result<(), StoreError> {
        // 毎日の写しと、写しから戻す前に残した写し（0279 の2）
        for p in self.office_copy_files() {
            let Ok(bytes) = fs::read(&p) else {
                continue;
            };
            let Ok((body, version)) = open_office_raw(&bytes, &s.master) else {
                continue;
            };
            let Ok(mut v) = serde_json::from_slice::<Value>(&body) else {
                continue;
            };
            let dict = crate::statement_dict::forget_households_json(&mut v, |h| h == id);
            // Web のヒアリングの依頼も同じく外す（0273）
            let hearing = v
                .get_mut("hearingRequests")
                .and_then(Value::as_object_mut)
                .is_some_and(|m| forget_household_hearing(m, id, file_requests));
            if !dict && !hearing {
                continue;
            }
            let body = Zeroizing::new(serde_json::to_vec(&v).map_err(|_| StoreError::IO)?);
            let sealed = seal_office_raw(&body, &version, &s.office_id, &s.master);
            atomic::replace_no_prev(&p, &sealed)?;
        }
        Ok(())
    }

    /// 今ある世帯の内部ID（顧客と見本。事務所で共有しているときは共有フォルダの世帯の一覧）
    fn alive_households(s: &Session) -> std::collections::HashSet<String> {
        match &s.shared {
            Some(sh) => sh.list_cards().into_iter().map(|(id, _)| id).collect(),
            None => s.data.households.keys().cloned().collect(),
        }
    }

    // ---- 復元キー（0013 の3） ----

    /// 復元キー（表示の形の72文字）。画面に出すためだけに使う（画面はどこにも保存しない）
    pub fn recovery_key(&self) -> Result<Zeroizing<String>, StoreError> {
        let mut g = self.lock();
        let s = Self::session(&mut g)?;
        // 事務所で共有しているときは、共有の事務所の親鍵（事務所の復元キー。0023 の5）
        Ok(match &s.shared {
            Some(sh) => recovery::encode(&sh.master),
            None => recovery::encode(&s.master),
        })
    }

    /// AI接続口を使うかどうか（事務所全体の設定。既定はオフ。0015）
    pub fn ai_connector_enabled(&self) -> Result<bool, StoreError> {
        let mut g = self.lock();
        let s = Self::session(&mut g)?;
        Ok(s.data.ai_connector.enabled)
    }

    /// 明細の取り込みで覚えた辞書と形（0034）。事務所で共有しているときは、共有フォルダの全員のファイルと手元の写しを合わせる
    pub fn statement_office(&self) -> Result<crate::statement_dict::StatementOffice, StoreError> {
        let mut g = self.lock();
        let s = Self::session(&mut g)?;
        let _ = self.refresh_shared(s);
        Ok(Self::statement_merged(s))
    }

    /// 合わせた辞書と形。覚えた世帯がもう無い行は出さない（ほかの PC で完全削除した世帯の行が、この PC の写しや、
    /// 削除と同じころに書かれた辞書のファイルに残っていても使わない。0268）
    fn statement_merged(s: &Session) -> crate::statement_dict::StatementOffice {
        let mut parts = vec![s.data.statement.clone()];
        if let Some(sh) = &s.shared {
            parts.extend(sh.read_statement_dicts());
        }
        let mut m = crate::statement_dict::merge(&parts.iter().collect::<Vec<_>>());
        let alive = Self::alive_households(s);
        crate::statement_dict::forget_households(&mut m, |h| !alive.contains(h));
        m
    }

    /// FP が直した結果を覚える（店の鍵 → 項目、見出しの並びの指紋 → 列の対応付け。0034）。1つでも形が合わなければ何も覚えない。
    /// 直した人（`by`）は呼んだ側の値を使わず、事務所で共有しているときは自分のメンバーID、1人のときは無しにする。
    /// 事務所で共有しているときは、共有フォルダの自分のファイルにも書く。
    /// 辞書の行は、どの世帯で覚えたかを持たない（完全削除で消えない）。画面からは [`Store::statement_learn_for`] を使う（0268）
    pub fn statement_learn(
        &self,
        entries: &[crate::statement_dict::DictionaryEntry],
        formats: &[crate::statement_dict::LearnedFormat],
    ) -> Result<crate::statement_dict::StatementOffice, StoreError> {
        self.learn_with(None, entries, formats)
    }

    /// [`Store::statement_learn`] と同じだが、辞書の行に「この世帯で覚えた」（`from`）を付ける。呼んだ側の `from` は使わない。
    /// 世帯を完全削除すると、その世帯だけで覚えた行は辞書から消える（0268）。世帯が無ければ [`StoreError::UNKNOWN_HOUSEHOLD`]
    pub fn statement_learn_for(
        &self,
        household: &str,
        entries: &[crate::statement_dict::DictionaryEntry],
        formats: &[crate::statement_dict::LearnedFormat],
    ) -> Result<crate::statement_dict::StatementOffice, StoreError> {
        if !crypto::is_uuid(household) {
            return Err(StoreError::UNKNOWN_HOUSEHOLD);
        }
        self.learn_with(Some(household), entries, formats)
    }

    fn learn_with(
        &self,
        household: Option<&str>,
        entries: &[crate::statement_dict::DictionaryEntry],
        formats: &[crate::statement_dict::LearnedFormat],
    ) -> Result<crate::statement_dict::StatementOffice, StoreError> {
        let mut g = self.lock();
        let s = self.ready_session(&mut g)?;
        if let Some(h) = household {
            Self::label_of(s, h)?;
        }
        let from: Vec<String> = household.map(|h| vec![h.to_owned()]).unwrap_or_default();
        let by = s.shared.as_ref().map(|sh| sh.me.member_id.clone());
        let add = crate::statement_dict::StatementOffice {
            dictionary: entries
                .iter()
                .map(|e| crate::statement_dict::DictionaryEntry {
                    by: by.clone(),
                    from: from.clone(),
                    ..e.clone()
                })
                .collect(),
            formats: formats
                .iter()
                .map(|f| crate::statement_dict::LearnedFormat {
                    by: by.clone(),
                    ..f.clone()
                })
                .collect(),
        };
        crate::statement_dict::check_learn(&add.dictionary, &add.formats)?;
        if let Some(sh) = &s.shared {
            sh.write_statement_dict(&add)?;
        }
        s.data.statement = crate::statement_dict::merge(&[&s.data.statement, &add]);
        // この PC の写しからも、もう無い世帯で覚えた行を外す（ほかの PC で完全削除した世帯の行。0268）
        let alive = Self::alive_households(s);
        crate::statement_dict::forget_households(&mut s.data.statement, |h| !alive.contains(h));
        self.write_office(s)?;
        Ok(Self::statement_merged(s))
    }

    /// 事務所の既定値（0073）。まだ決めていなければ空のオブジェクト
    pub fn office_defaults(&self) -> Result<serde_json::Value, StoreError> {
        let mut g = self.lock();
        let s = Self::session(&mut g)?;
        Ok(serde_json::Value::Object(
            s.data.defaults.clone().unwrap_or_default(),
        ))
    }

    /// 事務所の既定値を置き換える（0073）。JSON のオブジェクトで、上限の大きさまで。空のオブジェクトは「決めていない」（欄を外す）
    pub fn set_office_defaults(&self, v: serde_json::Value) -> Result<(), StoreError> {
        let serde_json::Value::Object(map) = v else {
            return Err(StoreError::OFFICE_DEFAULTS);
        };
        let len = serde_json::to_vec(&map)
            .map_err(|_| StoreError::OFFICE_DEFAULTS)?
            .len();
        if len > OFFICE_DEFAULTS_MAX_BYTES {
            return Err(StoreError::OFFICE_DEFAULTS);
        }
        let mut g = self.lock();
        let s = Self::session(&mut g)?;
        s.data.defaults = if map.is_empty() { None } else { Some(map) };
        self.write_office(s)
    }

    /// 世帯ファイルにまだ入っていない Web のヒアリングの依頼（0222）。まだ無ければ空のオブジェクト
    pub fn office_hearing_requests(&self) -> Result<serde_json::Value, StoreError> {
        let mut g = self.lock();
        let s = Self::session(&mut g)?;
        Ok(serde_json::Value::Object(
            s.data.hearing_requests.clone().unwrap_or_default(),
        ))
    }

    /// 世帯ファイルにまだ入っていない Web のヒアリングの依頼を置き換える（0222）。JSON のオブジェクトで、上限の大きさまで。空のオブジェクトは欄を外す
    pub fn set_office_hearing_requests(&self, v: serde_json::Value) -> Result<(), StoreError> {
        let serde_json::Value::Object(map) = v else {
            return Err(StoreError::OFFICE_HEARING);
        };
        let len = serde_json::to_vec(&map)
            .map_err(|_| StoreError::OFFICE_HEARING)?
            .len();
        if len > OFFICE_HEARING_MAX_BYTES {
            return Err(StoreError::OFFICE_HEARING);
        }
        let mut g = self.lock();
        let s = Self::session(&mut g)?;
        s.data.hearing_requests = if map.is_empty() { None } else { Some(map) };
        self.write_office(s)
    }

    /// カスタム層の承認の台帳（0016 の3・6）の改ざん検出に使う鍵（事務所の親鍵から用途ごとに導いた鍵。台帳はデータフォルダの中に
    /// 呼ぶ側が置く）。事務所の鍵を入れ替えると変わるので、台帳は確かめられなくなる（承認し直す）
    pub fn custom_ledger_key(&self) -> Result<Key, StoreError> {
        let mut g = self.lock();
        let s = Self::session(&mut g)?;
        Ok(crypto::derive(&s.master, purpose::CUSTOM_LEDGER))
    }

    /// 機能を有効にするコード（0110。入れた順の文字列。確かめるのは呼ぶ側）
    pub fn feature_codes(&self) -> Result<Vec<String>, StoreError> {
        let mut g = self.lock();
        let s = Self::session(&mut g)?;
        Ok(s.data.feature_codes.clone())
    }

    /// 機能を有効にするコードを置き換える（0110。呼ぶ側が確かめたものだけを渡す。数と長さの上限まで、空白・改行は入れない）
    pub fn set_feature_codes(&self, codes: Vec<String>) -> Result<(), StoreError> {
        if codes.len() > FEATURE_CODES_MAX
            || codes.iter().any(|c| {
                c.is_empty()
                    || c.len() > FEATURE_CODE_MAX_BYTES
                    || c.chars().any(|x| x.is_whitespace() || x.is_control())
            })
        {
            return Err(StoreError::FEATURE_CODES);
        }
        let mut g = self.lock();
        let s = Self::session(&mut g)?;
        if s.data.feature_codes == codes {
            return Ok(());
        }
        s.data.feature_codes = codes;
        self.write_office(s)
    }

    /// 事務所の見た目（0121）。まだ決めていなければ空
    pub fn office_branding(&self) -> Result<crate::branding::Branding, StoreError> {
        let mut g = self.lock();
        let s = Self::session(&mut g)?;
        Ok(s.data.branding.clone().unwrap_or_default())
    }

    /// 事務所の見た目を置き換える（0121。確かめて整えてから。全部空なら欄を外す）。整えた値を返す
    pub fn set_office_branding(
        &self,
        b: crate::branding::Branding,
    ) -> Result<crate::branding::Branding, StoreError> {
        let b = crate::branding::normalize(b)?;
        let mut g = self.lock();
        let s = Self::session(&mut g)?;
        let next = if b.is_empty() { None } else { Some(b.clone()) };
        if s.data.branding == next {
            return Ok(b);
        }
        s.data.branding = next;
        self.write_office(s)?;
        Ok(b)
    }

    /// 入力項目の挿絵の差し替え（0285）。差し替えていなければ空。読めない1枚は落とす
    pub fn office_illustrations(&self) -> Result<crate::illustrations::Illustrations, StoreError> {
        let mut g = self.lock();
        let s = Self::session(&mut g)?;
        Ok(crate::illustrations::sanitize(
            s.data.illustrations.clone().unwrap_or_default(),
        ))
    }

    /// 入力項目の挿絵を1つ差し替える（`data` が Some）か、同梱の絵に戻す（None）（0285。FP が挿絵の差し替えの確認画面で「反映する」を
    /// 押したときだけ呼ぶ）。画像は見出しを確認してから置く。全部戻したら欄を外す。置いた後の一覧を返す
    pub fn set_office_illustration(
        &self,
        key: &str,
        data: Option<Vec<u8>>,
    ) -> Result<crate::illustrations::Illustrations, StoreError> {
        use crate::illustrations as ill;
        if !ill::valid_key(key) {
            return Err(StoreError::ILLUSTRATION);
        }
        let mut g = self.lock();
        let now = self.now();
        let s = Self::session(&mut g)?;
        let mut list = ill::sanitize(s.data.illustrations.clone().unwrap_or_default());
        match data {
            Some(bytes) => {
                let item = ill::make(bytes, iso_of(now))?;
                if !list.contains_key(key) && list.len() >= ill::ILLUSTRATIONS_MAX {
                    return Err(StoreError::ILLUSTRATION);
                }
                list.insert(key.to_owned(), item);
            }
            None => {
                if list.remove(key).is_none() {
                    return Ok(list);
                }
            }
        }
        s.data.illustrations = if list.is_empty() {
            None
        } else {
            Some(list.clone())
        };
        self.write_office(s)?;
        Ok(list)
    }

    /// AI接続口を使うかどうかを変える（FPがアプリの設定の画面で操作したときだけ呼ぶ）
    pub fn set_ai_connector_enabled(&self, enabled: bool) -> Result<bool, StoreError> {
        let mut g = self.lock();
        let now = self.now();
        let s = Self::session(&mut g)?;
        if s.data.ai_connector.enabled != enabled {
            s.data.ai_connector.enabled = enabled;
            s.data.ai_connector.changed_at = Some(iso_of(now));
            self.write_office(s)?;
        }
        Ok(enabled)
    }

    /// 「事務所のプライバシーポリシーに AI の利用を書いている」を FP が確かめた日時（0226。確かめていなければ None）
    /// この PC の ID（0011。AIに渡した記録に、どの PC が作った共有かを残すためだけに使う。0248 の追記）。保存の部品を使えなければ None
    pub fn pc_id(&self) -> Option<String> {
        let mut g = self.lock();
        Self::session(&mut g).ok().map(|s| s.device_id.clone())
    }

    pub fn ai_privacy_policy_confirmed_at(&self) -> Result<Option<String>, StoreError> {
        let mut g = self.lock();
        let s = Self::session(&mut g)?;
        Ok(s.data.ai_connector.privacy_policy_confirmed_at.clone())
    }

    /// 「事務所のプライバシーポリシーに AI の利用を書いている」の確かめを記録する・外す（FP がアプリの設定の画面で操作したときだけ呼ぶ。0226）。
    /// 確かめたときは今の日時を書き、外したときは消す。もう同じ状態なら書き直さない（確かめた日時は最初のまま）
    pub fn set_ai_privacy_policy_confirmed(
        &self,
        confirmed: bool,
    ) -> Result<Option<String>, StoreError> {
        let mut g = self.lock();
        let now = self.now();
        let s = Self::session(&mut g)?;
        let at = &mut s.data.ai_connector.privacy_policy_confirmed_at;
        if at.is_some() != confirmed {
            *at = confirmed.then(|| iso_of(now));
            let out = at.clone();
            self.write_office(s)?;
            return Ok(out);
        }
        Ok(at.clone())
    }

    /// 「面談の記録やメモを AI で扱うことも書いている」を確かめた日時（0249。確かめていなければ None）
    pub fn ai_notes_policy_confirmed_at(&self) -> Result<Option<String>, StoreError> {
        let mut g = self.lock();
        let s = Self::session(&mut g)?;
        Ok(s.data.ai_connector.notes_policy_confirmed_at.clone())
    }

    /// 「面談の記録やメモを AI で扱うことも書いている」の確かめを記録する・外す（FP が設定の画面で操作したときだけ。0249）
    pub fn set_ai_notes_policy_confirmed(
        &self,
        confirmed: bool,
    ) -> Result<Option<String>, StoreError> {
        let mut g = self.lock();
        let now = self.now();
        let s = Self::session(&mut g)?;
        let at = &mut s.data.ai_connector.notes_policy_confirmed_at;
        if at.is_some() != confirmed {
            *at = confirmed.then(|| iso_of(now));
            let out = at.clone();
            self.write_office(s)?;
            return Ok(out);
        }
        Ok(at.clone())
    }

    /// 「メモと面談の履歴も渡す」の印を最初から付けておくか（0249。既定はオフ）
    pub fn ai_notes_by_default(&self) -> Result<bool, StoreError> {
        let mut g = self.lock();
        let s = Self::session(&mut g)?;
        Ok(s.data.ai_connector.notes_by_default)
    }

    /// 「メモと面談の履歴も渡す」の印を最初から付けておくかを変える（0249）
    pub fn set_ai_notes_by_default(&self, on: bool) -> Result<bool, StoreError> {
        let mut g = self.lock();
        let s = Self::session(&mut g)?;
        if s.data.ai_connector.notes_by_default != on {
            s.data.ai_connector.notes_by_default = on;
            self.write_office(s)?;
        }
        Ok(on)
    }

    /// 「保管した」を記録する
    pub fn acknowledge_recovery(&self) -> Result<Status, StoreError> {
        let mut g = self.lock();
        let now = self.now();
        let s = Self::session(&mut g)?;
        if s.shared.is_some() {
            self.refresh_shared(s)?;
            if let Some(sh) = &mut s.shared {
                sh.acknowledge_recovery(&iso_of(now))?;
            }
        } else {
            s.data.recovery.acknowledged_at = Some(iso_of(now));
            self.write_office(s)?;
        }
        Ok(self.status_of(&g))
    }

    /// 復元キーで実際に開けるかを試す（データを変えない。開けたら日時を記録する）
    pub fn test_recovery_key(&self, input: &str) -> Result<Status, StoreError> {
        let candidate = recovery::decode(input)?;
        let mut g = self.lock();
        let now = self.now();
        if g.session.as_ref().is_some_and(|s| s.shared.is_some()) {
            // 事務所の復元キー: 共有フォルダの今の名簿が開けるか。開けたら「試して確かめた」を名簿に記録し、保管済みとみなす（0023 の5）
            let s = Self::session(&mut g)?;
            self.refresh_shared(s)?;
            let sh = Self::shared_mut(s)?;
            let bytes = fs::read(sh.paths.members()).map_err(|_| StoreError::IO)?;
            match office::open_roster_with_master(&bytes, &candidate) {
                Ok(_) if *candidate == *sh.master => {}
                Ok(_) | Err(StoreError::WRONG_MASTER) => return Err(StoreError::RECOVERY_MISMATCH),
                Err(e) => return Err(e),
            }
            sh.verify_recovery(&iso_of(now))?;
            return Ok(self.status_of(&g));
        }
        let bytes = fs::read(self.vault_path()).map_err(|_| StoreError::IO)?;
        match Vault::decode(&bytes, &candidate) {
            Ok(_) => {}
            Err(StoreError::WRONG_MASTER) => return Err(StoreError::RECOVERY_MISMATCH),
            Err(e) => return Err(e),
        }
        let s = Self::session(&mut g)?;
        s.data.recovery.verified_at = Some(iso_of(now));
        self.write_office(s)?;
        Ok(self.status_of(&g))
    }

    /// 保管庫から親鍵が消えたとき: 復元キーで鍵置き場が開けることを確かめてから、保管庫に親鍵を入れ直す
    pub fn restore_with_recovery_key(&self, input: &str) -> Result<Status, StoreError> {
        let candidate = recovery::decode(input)?;
        let mut g = self.lock();
        let office: OfficeFile =
            read_json(&self.root.join(OFFICE_FILE))?.ok_or(StoreError::CORRUPT)?;
        let vp = self.vault_path();
        // 今の鍵置き場が無いときは、直前の世代・一時ファイルでも試す
        let candidates = [vp.clone(), atomic::prev_path(&vp)]
            .into_iter()
            .chain(atomic::temp_files(&vp));
        let mut opened = false;
        let mut mismatch = false;
        for p in candidates {
            let Ok(b) = fs::read(&p) else { continue };
            match Vault::decode(&b, &candidate) {
                Ok(_) => {
                    opened = true;
                    break;
                }
                Err(StoreError::WRONG_MASTER) => mismatch = true,
                Err(_) => {}
            }
        }
        if !opened {
            return Err(if mismatch {
                StoreError::RECOVERY_MISMATCH
            } else {
                StoreError::CORRUPT
            });
        }
        self.secrets.set(
            &office.office_id,
            &Zeroizing::new(crypto::hex_encode(candidate.as_ref())),
        )?;
        *g = Inner::default();
        self.load(&mut g)?;
        if g.session.is_none() {
            return Err(StoreError::NEEDS_RECOVERY);
        }
        Ok(self.status_of(&g))
    }

    // ---- 毎日の自動バックアップ（0011 の6・0013 の4） ----

    /// その日の写しがまだ無ければ作り、古い世代を消す。失敗しても保存は止めない
    fn daily_backup(&self, s: &Session) {
        let now = self.now();
        let today = date_of(now);
        let _ = self.backup_households(s, &today);
        let _ = self.backup_vault(&today, now.div_euclid(86_400));
        if let Some(sh) = &s.shared {
            let _ = self.backup_shared_keys(sh, &today, now.div_euclid(86_400));
        }
    }

    /// 共有の事務所の世帯の鍵の札（今の時代）の日ごとの写し（鍵置き場の世代と同じく 30日。作った世代は書き換えない）
    fn backup_shared_keys(
        &self,
        sh: &shared::Shared,
        today: &str,
        today_days: i64,
    ) -> Result<(), StoreError> {
        let base = self
            .root
            .join(KEYS_DIR)
            .join(KEY_BACKUPS_DIR)
            .join(SHARED_KEY_BACKUPS);
        let target = base.join(today);
        if !target.exists() {
            let mut r = [0u8; 4];
            crypto::fill_random(&mut r);
            let tmp = base.join(format!(".tmp-{today}-{}", crypto::hex_encode(&r)));
            fs::create_dir_all(&tmp)?;
            if let Ok(rd) = fs::read_dir(sh.paths.keys_dir(&sh.roster.master_key_id)) {
                for e in rd.filter_map(|e| e.ok()) {
                    let name = e.file_name().to_string_lossy().into_owned();
                    if name.ends_with(".lphk") {
                        fs::copy(e.path(), tmp.join(&name))?;
                    }
                }
            }
            fs::rename(&tmp, &target)?;
        }
        for e in fs::read_dir(&base)?.filter_map(|e| e.ok()) {
            let name = e.file_name().to_string_lossy().into_owned();
            if name.starts_with(".tmp-") {
                let _ = fs::remove_dir_all(e.path());
            } else if let Some(d) = parse_date(&name) {
                if today_days - d >= KEY_BACKUP_DAYS {
                    fs::remove_dir_all(e.path())?;
                }
            }
        }
        Ok(())
    }

    fn backup_households(&self, s: &Session, today: &str) -> Result<(), StoreError> {
        let base = self.root.join(BACKUPS_DIR);
        let target = base.join(today);
        if !target.exists() {
            let mut r = [0u8; 4];
            crypto::fill_random(&mut r);
            let tmp = base.join(format!(".tmp-{today}-{}", crypto::hex_encode(&r)));
            fs::create_dir_all(tmp.join(HOUSEHOLDS_DIR))?;
            let ids: Vec<String> = match &s.shared {
                Some(sh) => sh.list_cards().into_iter().map(|(id, _)| id).collect(),
                None => s.data.households.keys().cloned().collect(),
            };
            // 前の日の写し（いちばん新しい写し）。変わっていない世帯ファイルは、その写しを使い回す（0279 の4）
            let last = backup_dirs(&base).pop();
            for id in &ids {
                let src = self.hh_path(s, id);
                if src.exists() {
                    let name = format!("{id}.{HOUSEHOLD_EXT}");
                    let before = last.as_ref().map(|d| d.join(HOUSEHOLDS_DIR).join(&name));
                    keep_copy(
                        before.as_deref(),
                        &src,
                        &tmp.join(HOUSEHOLDS_DIR).join(&name),
                    )?;
                }
            }
            if self.office_data_path().exists() {
                fs::copy(self.office_data_path(), tmp.join(OFFICE_DATA_FILE))?;
            }
            fs::rename(&tmp, &target)?;
        }
        // 片付け: 途中で止まった一時のフォルダと、30世代より古い写し
        if let Ok(rd) = fs::read_dir(&base) {
            for e in rd.filter_map(|e| e.ok()) {
                if e.file_name().to_string_lossy().starts_with(".tmp-") {
                    let _ = fs::remove_dir_all(e.path());
                }
            }
        }
        let dirs = backup_dirs(&base);
        if dirs.len() > BACKUP_GENERATIONS {
            for d in &dirs[..dirs.len() - BACKUP_GENERATIONS] {
                fs::remove_dir_all(d)?;
            }
        }
        // 事務所データを写しから戻す前に残した写しは30日（0279 の2）
        if let Some(d) = parse_date(today) {
            self.prune_before_restore(d);
        }
        Ok(())
    }

    fn backup_vault(&self, today: &str, today_days: i64) -> Result<(), StoreError> {
        let dir = self.root.join(KEYS_DIR).join(KEY_BACKUPS_DIR);
        fs::create_dir_all(&dir)?;
        let target = dir.join(format!("{today}.lpkv"));
        // 作った世代は後から書き換えない
        if !target.exists() && self.vault_path().exists() {
            let bytes = fs::read(self.vault_path())?;
            atomic::replace(&target, &bytes, FailPoint::None)?;
        }
        for e in fs::read_dir(&dir)?.filter_map(|e| e.ok()) {
            let name = e.file_name().to_string_lossy().into_owned();
            if let Some(d) = name.strip_suffix(".lpkv").and_then(parse_date) {
                if today_days - d >= KEY_BACKUP_DAYS {
                    fs::remove_file(e.path())?;
                }
            } else if name.contains(".tmp-") || name.ends_with(".prev") {
                let _ = fs::remove_file(e.path());
            }
        }
        Ok(())
    }

    /// 試験用: アプリが管理する鍵置き場の世代（今・直前・日ごと）のどれかで、この世帯の鍵を開けるか
    #[doc(hidden)]
    pub fn any_managed_vault_has_key(&self, id: &str) -> bool {
        let mut g = self.lock();
        let Ok(s) = Self::session(&mut g) else {
            return false;
        };
        let vp = self.vault_path();
        let mut files = vec![vp.clone(), atomic::prev_path(&vp)];
        if let Ok(rd) = fs::read_dir(self.root.join(KEYS_DIR).join(KEY_BACKUPS_DIR)) {
            files.extend(rd.filter_map(|e| e.ok()).map(|e| e.path()));
        }
        files.iter().any(|p| {
            fs::read(p)
                .ok()
                .and_then(|b| Vault::decode(&b, &s.master).ok())
                .is_some_and(|v| v.unwrap_key(&s.master, id).is_ok())
        })
    }

    /// 試験用: アプリが管理する鍵置き場のどれかの鍵で、この世帯ファイルのバイト列を開けるか
    #[doc(hidden)]
    pub fn can_open_bytes_with_managed_keys(&self, id: &str, bytes: &[u8]) -> bool {
        let mut g = self.lock();
        let Ok(s) = Self::session(&mut g) else {
            return false;
        };
        let vp = self.vault_path();
        let mut files = vec![vp.clone(), atomic::prev_path(&vp)];
        if let Ok(rd) = fs::read_dir(self.root.join(KEYS_DIR).join(KEY_BACKUPS_DIR)) {
            files.extend(rd.filter_map(|e| e.ok()).map(|e| e.path()));
        }
        files.iter().any(|p| {
            fs::read(p)
                .ok()
                .and_then(|b| Vault::decode(&b, &s.master).ok())
                .and_then(|v| v.unwrap_key(&s.master, id).ok())
                .is_some_and(|(_, k)| container::open_household(bytes, &k).is_ok())
        })
    }

    /// 試験用: 世帯ファイルのパス（テストの中だけで使う。画面には渡さない）
    #[doc(hidden)]
    pub fn household_path_for_test(&self, id: &str) -> PathBuf {
        self.household_path(id)
    }

    /// 試験用: 世帯ファイルの暗号を外した本文（変換しない・本体が持つ区画も含む。テストの中だけで使う）
    #[doc(hidden)]
    pub fn raw_body_for_test(&self, id: &str) -> Result<Value, StoreError> {
        let mut g = self.lock();
        let s = Self::session(&mut g)?;
        let bytes = fs::read(self.hh_path(s, id)).map_err(|_| StoreError::IO)?;
        let h = container::read_household_header(&bytes)?;
        let keys = self.keys_for_read(s, id)?;
        let key = keys.find(&h.key_id).ok_or(StoreError::CORRUPT)?;
        let (_, plain) = container::open_household(&bytes, &key)?;
        serde_json::from_slice(&plain).map_err(|_| StoreError::CORRUPT)
    }

    /// 試験用: 世帯の鍵で、指定の形式の版の世帯ファイルを書く（新しい形式の版のファイルを作るため）
    #[doc(hidden)]
    pub fn write_raw_for_test(
        &self,
        id: &str,
        format_version: &str,
        body: &str,
        generation: u64,
    ) -> Result<(), StoreError> {
        let mut g = self.lock();
        let s = Self::session(&mut g)?;
        let (key_id, key) = s.vault.unwrap_key(&s.master, id)?;
        let header = HouseholdHeader {
            cipher: String::new(),
            compression: "none".into(),
            device_id: s.device_id.clone(),
            format: HOUSEHOLD_FORMAT.into(),
            format_version: format_version.into(),
            generation,
            household_id: id.into(),
            key_id,
            nonce: String::new(),
            parent_revision: None,
        };
        atomic::replace(
            &self.household_path(id),
            &container::seal_household(header, &key, body.as_bytes()),
            FailPoint::None,
        )?;
        Ok(())
    }
}

/// 同期サービスの衝突の写し（名前が世帯IDで始まり `.lphf` を含むが、今のファイル・直前の世代・一時ファイルではないもの）を、
/// 世帯IDごとに集める。見出しの世帯IDが名前の世帯IDと同じで、今のファイルと中身が違うものだけ（0011 の7・0023 の7）
fn sync_copy_names(dir: &Path) -> HashMap<String, Vec<PathBuf>> {
    let mut out: HashMap<String, Vec<PathBuf>> = HashMap::new();
    let Ok(rd) = fs::read_dir(dir) else {
        return out;
    };
    let ext = format!(".{HOUSEHOLD_EXT}");
    for e in rd.filter_map(|e| e.ok()) {
        let name = e.file_name().to_string_lossy().into_owned();
        let Some(id) = name.get(..36).filter(|id| crypto::is_uuid(id)) else {
            continue;
        };
        let rest = &name[36..];
        if !rest.contains(&ext)
            || rest == ext
            || rest == format!("{ext}.prev")
            || rest.starts_with(&format!("{ext}.tmp-"))
        {
            continue;
        }
        let Ok(bytes) = fs::read(e.path()) else {
            continue;
        };
        let same_household =
            container::read_household_header(&bytes).is_ok_and(|h| h.household_id == id);
        let current = fs::read(dir.join(format!("{id}{ext}")))
            .ok()
            .map(|b| crypto::digest(&b));
        if same_household && current.as_deref() != Some(crypto::digest(&bytes).as_str()) {
            out.entry(id.to_owned()).or_default().push(e.path());
        }
    }
    for v in out.values_mut() {
        v.sort();
    }
    out
}

fn remove_if_exists(p: &Path) -> Result<(), StoreError> {
    match fs::remove_file(p) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err(StoreError::IO),
    }
}

fn files_starting_with(dir: &Path, prefix: &str) -> Vec<PathBuf> {
    fs::read_dir(dir)
        .map(|rd| {
            rd.filter_map(|e| e.ok())
                .filter(|e| e.file_name().to_string_lossy().starts_with(prefix))
                .map(|e| e.path())
                .collect()
        })
        .unwrap_or_default()
}

/// 毎日の写しに世帯ファイルを置く（0279 の4）。前の日の写し `before` と中身が同じなら、写し直さずに同じファイルを指す名前
/// （ハードリンク）を足す。違う・前の日の写しが無い・同じファイルを指せない（リンクを作れないファイルシステム）ときは写す。
/// 写したかどうかではなく、置けたかを返す。写しのファイルは中身を書き換えない（完全削除は名前を消し、明細の辞書の書き直しは
/// 名前を差し替える）ので、同じファイルを指しても、ほかの日の写しは変わらない。
/// Mac の APFS では、もともと `fs::copy` が中身を共有する写し（クローン）を作るので場所を食わないが、Windows の NTFS では
/// 丸ごとの写しになる。どの OS でも同じ形にする
fn keep_copy(before: Option<&Path>, src: &Path, to: &Path) -> Result<bool, StoreError> {
    let same = before.is_some_and(|b| {
        let (Ok(mb), Ok(ms)) = (fs::metadata(b), fs::metadata(src)) else {
            return false;
        };
        mb.is_file() && mb.len() == ms.len() && fs::read(b).ok() == fs::read(src).ok()
    });
    if same {
        if let Some(b) = before {
            if fs::hard_link(b, to).is_ok() {
                return Ok(true);
            }
        }
    }
    fs::copy(src, to)?;
    Ok(false)
}

/// バックアップのフォルダ（名前が日付のもの。古い順）
fn backup_dirs(base: &Path) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = fs::read_dir(base)
        .map(|rd| {
            rd.filter_map(|e| e.ok())
                .filter(|e| {
                    parse_date(&e.file_name().to_string_lossy()).is_some() && e.path().is_dir()
                })
                .map(|e| e.path())
                .collect()
        })
        .unwrap_or_default();
    v.sort();
    v
}

/// OS のバックアップから外す。Mac は OS のバックアップの除外の印（管理者の権限は要らない）。ほかの OS は何もしない
/// （Windows は同期の対象になりやすい場所の外、ユーザーごとのアプリのデータの場所に置くことで守る。0013 の4）
fn exclude_from_os_backup(dir: &Path) {
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("/usr/bin/tmutil")
            .arg("addexclusion")
            .arg(dir)
            .output();
    }
    #[cfg(not(target_os = "macos"))]
    let _ = dir;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates() {
        assert_eq!(date_of(0), "1970-01-01");
        assert_eq!(iso_of(86_400 * 365 + 3661), "1971-01-01T01:01:01Z");
        for d in [-1000i64, 0, 10_000, 20_744, 30_000] {
            let s = date_of(d * 86_400);
            assert_eq!(parse_date(&s), Some(d), "{s}");
        }
        assert_eq!(date_of(1_792_281_600), "2026-10-18");
        assert!(parse_date("2026-13-01").is_none());
    }

    /// 毎日の写しの使い回し（0279 の4）: 同じ中身は同じファイルを指す名前を足す（Windows の NTFS でも同じ。CI の Windows で確認する）
    #[test]
    fn daily_copies_link_unchanged_files() {
        let dir = std::env::temp_dir().join(format!("hs-keep-{}", crypto::new_uuid()));
        fs::create_dir_all(dir.join("a")).unwrap();
        fs::create_dir_all(dir.join("b")).unwrap();
        fs::create_dir_all(dir.join("c")).unwrap();
        let src = dir.join("src.lphf");
        fs::write(&src, b"same").unwrap();
        let first = dir.join("a").join("x.lphf");
        assert!(
            !keep_copy(None, &src, &first).unwrap(),
            "前の日が無ければ写す"
        );
        let second = dir.join("b").join("x.lphf");
        assert!(
            keep_copy(Some(&first), &src, &second).unwrap(),
            "同じ中身は使い回す"
        );
        assert_eq!(fs::read(&second).unwrap(), b"same");
        // 片方の名前を消しても、もう片方は読める
        fs::remove_file(&first).unwrap();
        assert_eq!(fs::read(&second).unwrap(), b"same");
        fs::write(&src, b"diff").unwrap();
        let third = dir.join("c").join("x.lphf");
        assert!(
            !keep_copy(Some(&second), &src, &third).unwrap(),
            "違う中身は写す"
        );
        assert_eq!(fs::read(&third).unwrap(), b"diff");
        assert_eq!(fs::read(&second).unwrap(), b"same");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn household_file_names() {
        let id = crypto::new_uuid();
        assert_eq!(household_id_of(&format!("{id}.lphf")), Some(id.as_str()));
        assert_eq!(
            household_id_of(&format!("{id}.lphf.prev")),
            Some(id.as_str())
        );
        assert_eq!(
            household_id_of(&format!("{id}.lphf.tmp-abc")),
            Some(id.as_str())
        );
        assert_eq!(household_id_of(&format!("{id}.txt")), None);
        assert_eq!(household_id_of("x.lphf"), None);
    }

    #[test]
    fn customer_numbers() {
        assert!(valid_customer_no("A0042"));
        assert!(valid_customer_no("k-12_3"));
        assert!(!valid_customer_no(""));
        assert!(!valid_customer_no("山田"));
        assert!(!valid_customer_no("../x"));
        assert!(!valid_customer_no("A0000000000000000"));
        // 次の通し番号: この PC の次の番号と、使われている通し番号の最大の次の大きい方。同じ表示の番号（自由な番号）は飛ばす
        let mut d = OfficeData::new(&crypto::new_uuid());
        assert_eq!(Store::next_serial(&mut d.numbering, &[], "C").unwrap(), 1);
        assert_eq!(d.numbering.next_serial, 2);
        let used = |serial: Option<u32>, no: &str| {
            (
                crypto::new_uuid(),
                no.to_owned(),
                Label {
                    serial,
                    ..Label::default()
                },
            )
        };
        let labels = [used(Some(7), "A0007"), used(None, "C0008")];
        assert_eq!(
            Store::next_serial(&mut d.numbering, &labels, "C").unwrap(),
            9
        );
        assert_eq!(
            Store::next_serial(&mut d.numbering, &labels, "A").unwrap(),
            10
        );
        // 今までの「PCの接頭辞＋連番」の番号（自由な番号）と同じ表示になる番号は飛ばす（区分 A の 1 番が A0001 とぶつからない）
        let mut d = OfficeData::new(&crypto::new_uuid());
        let old_prefix = [used(None, "A0001")];
        assert_eq!(
            Store::next_serial(&mut d.numbering, &old_prefix, "A").unwrap(),
            2
        );
        // 区分を使わないときは通し番号だけ（0001 は今までの番号と形が違うので、そのまま 1 番から）
        let mut d = OfficeData::new(&crypto::new_uuid());
        assert_eq!(
            Store::next_serial(&mut d.numbering, &old_prefix, "").unwrap(),
            1
        );
        // 古い事務所データ（番号の欄が無い）は区分なし・まだ決めていない・1番から
        let mut v = serde_json::to_value(OfficeData::new(&crypto::new_uuid())).unwrap();
        v.as_object_mut().unwrap().remove("numbering");
        let old: OfficeData = serde_json::from_value(v).unwrap();
        assert_eq!(old.numbering.serial_mode, SerialMode::Shared);
        assert!(old.numbering.next_by_category.is_empty());
        assert_eq!(old.numbering.next_serial, 1);
        assert!(old.numbering.categories.is_empty());
        assert!(!old.numbering.decided);
        // 開発中の版の事務所データ（区分 M・T・P が入っていて、決めたかの欄が無い）は、聞かずにそのまま使う
        let mut v = serde_json::to_value(OfficeData::new(&crypto::new_uuid())).unwrap();
        v["numbering"] = serde_json::json!({"categories": [{"code": "M", "name": "顧問契約"}, {"code": "T", "name": "単発相談"}, {"code": "P", "name": "見込み客"}], "nextSerial": 5});
        let dev: OfficeData = serde_json::from_value(v).unwrap();
        assert!(dev.numbering.decided);
        assert_eq!(dev.numbering.categories.len(), 3);
        assert_eq!(dev.numbering.categories[2].code, "P");
        assert_eq!(dev.numbering.next_serial, 5);
        assert_eq!(dev.numbering.serial_mode, SerialMode::Shared);
    }

    #[test]
    fn per_category_serials_count_former_numbers() {
        // 区分ごとの次の番号（0284）: この PC の次の番号・名簿の次の番号・その区分で使った番号（前の番号を含む）の最大の次
        let lab = |category: Option<&str>, serial: Option<u32>, no: &str, former: &[&str]| {
            (
                crypto::new_uuid(),
                no.to_owned(),
                Label {
                    category: category.map(str::to_owned),
                    serial,
                    former_nos: former.iter().map(|x| (*x).to_owned()).collect(),
                    ..Label::default()
                },
            )
        };
        let labels = [
            lab(Some("A"), Some(15), "A0015", &["C0042"]),
            lab(Some("C"), Some(3), "C0003", &[]),
            lab(None, None, "B0001", &[]),
        ];
        let mut n = OfficeData::new(&crypto::new_uuid()).numbering;
        // C は前の番号 C0042 の次（使い回さない）。A は 16。B は自由な番号 B0001 と同じ表示を飛ばして 2
        assert_eq!(
            Store::next_in_category(&mut n, None, &labels, "C").unwrap(),
            43
        );
        assert_eq!(
            Store::next_in_category(&mut n, None, &labels, "A").unwrap(),
            16
        );
        assert_eq!(
            Store::next_in_category(&mut n, None, &labels, "B").unwrap(),
            2
        );
        assert_eq!(n.next_by_category["C"], 44);
        // 区分をまたいだ1本の次の番号も、振った番号の先へ進む（1本に戻したときに使い回さない）
        assert_eq!(n.next_serial, 44);
        // 名簿の次の番号（ほかの PC が振った）が大きければその先から
        assert_eq!(
            Store::next_in_category(&mut n, Some(90), &labels, "A").unwrap(),
            90
        );
        // 区分をまたいで1本: 前の番号も数える（C0042 があるので 43 から）
        let mut n = OfficeData::new(&crypto::new_uuid()).numbering;
        assert_eq!(Store::next_serial(&mut n, &labels, "B").unwrap(), 43);
        // 1本で振った番号も区分ごとの次の番号を進める
        assert_eq!(n.next_by_category["B"], 44);
        // 前の番号と同じ表示の番号は飛ばす（区分の記号を付け替えた後の区分など）
        let renamed = [lab(Some("K"), Some(1), "K0001", &["MI0002"])];
        let mut n = OfficeData::new(&crypto::new_uuid()).numbering;
        assert_eq!(Store::first_free(&renamed, "MI", 2).unwrap(), 3);
        assert_eq!(
            Store::next_in_category(&mut n, None, &renamed, "MI").unwrap(),
            3
        );
    }
}
