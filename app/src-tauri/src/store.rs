//! 世帯ファイルの保存と暗号化の命令（0011・0013）。中身は household-store。
//!
//! - データフォルダは Tauri のアプリのデータの場所の中に固定する（製品は `data/`、開発用のビルドは `data-dev/`）。
//!   画面からは選べず、パスを画面に渡さない・受け取らない（0016 の1。ファイル・ダイアログのプラグインは入れない）。
//!   世帯は本体が振る内部ID（UUID）だけで指す。
//! - 事務所の親鍵は OS の資格情報の保管庫（Mac はキーチェーン、Windows は資格情報マネージャー）。サービス名はアプリの識別子。
//! - 開発用のビルド（debug）は、既定では OS の保管庫を使わず、データフォルダ（`data-dev-filekeys/`）の中の `dev-keystore/` に
//!   平文で置く（dev_keystore.rs。作り直すたびに OS の確認の窓が出るのを避ける）。環境変数 `FINANCIA_DEV_KEYCHAIN_SERVICE`
//!   （`<識別子>.〜`）を明示したときだけ、そのサービス名で OS の保管庫を使う（データフォルダは `data-dev/`。0013 の2: 製品の鍵に触れない）。
//!   製品のビルドは必ず OS の保管庫を使う（ファイルの実装はコンパイルされない）。
//! - 本文のうち、同意とAIの記録の区画（`consents`・`consentExplanations`・`aiShares`・`candidates`）は本体だけが書く（ai.rs）。
//!   開くときは画面に返す本文から外し、保存のときは画面から届いた本文に本体の帳面の中身を入れて書く。
//! - 復号は本体だけが行い、画面には本文（JSON）だけを返す。鍵は返さない。例外は復元キーで、FP が書き写すために表示する
//!   ときだけ返す（画面はどこにも保存しない。0016 の1 の「画面に保存しない」で守る）。

use std::sync::Arc;

use household_store::{
    CategoryEdit, CategoryMove, CategorySettings, CreateOptions, CreateRequest, HearingPeek, HouseholdEntry,
    OfficeBackup, OfficeBackupPreview, Opened, OsSecretStore, PreviousGeneration, RenameOutcome,
    SampleRequest, SampleReset, Saved, SecretStore, SerialMode, Status, Store, StoreError,
    SystemClock,
};
use tauri::{AppHandle, Manager, Runtime};

use crate::ai::AiState;

/// 鍵の保管庫の選び方
#[derive(Debug, Clone, PartialEq, Eq)]
enum Keystore {
    /// OS の資格情報の保管庫（サービス名）
    Os { service: String },
    /// 開発用のビルドだけ: データフォルダの中のファイル（dev_keystore.rs）
    DevFile,
}

/// 保管庫を選ぶ（製品のビルドは必ず OS の保管庫）。開発用のビルドは、`FINANCIA_DEV_KEYCHAIN_SERVICE` に
/// `<識別子>.〜` を明示したときだけ OS の保管庫（そのサービス名）、それ以外はファイル
fn choose_keystore(identifier: &str, debug: bool, dev_service: Option<&str>) -> Keystore {
    if !debug {
        return Keystore::Os {
            service: identifier.to_owned(),
        };
    }
    match dev_service {
        Some(s) if s.starts_with(identifier) && s.len() > identifier.len() => Keystore::Os {
            service: s.to_owned(),
        },
        _ => Keystore::DevFile,
    }
}

/// データフォルダの名前（アプリのデータの場所の中）。開発用のビルドでファイルの保管庫を使うときは、
/// OS の保管庫と組にしていた前の開発用のデータ（`data-dev/`）とは別にする（前のデータは消さずに残す）
fn data_dir_name(keystore: &Keystore, debug: bool) -> &'static str {
    match (debug, keystore) {
        (false, _) => "data",
        (true, Keystore::Os { .. }) => "data-dev",
        (true, Keystore::DevFile) => "data-dev-filekeys",
    }
}

pub struct StoreState {
    pub store: Store,
    /// 開発用: 鍵をファイルに置いている（画面に小さな札を出す）
    pub dev_file_keys: bool,
    /// データフォルダの場所（カスタム層の承認の台帳を置く・カスタム層と重ならないかを確かめるため。画面には渡さない）
    pub root: std::path::PathBuf,
    /// データフォルダをこのアプリだけで使う印（0273。持っている間だけ有効。印を作れないファイルシステムでは無し）
    _lock: Option<std::fs::File>,
}

/// すでにほかのファイナンシアが同じデータフォルダを開いているときに出す文（0273）
const ALREADY_OPEN: &str = "ファイナンシアはすでに開いています。開いている画面をお使いください。";

/// 同じデータフォルダを2つのアプリで開かない（0273: 起動時に読んだ鍵置き場・事務所データを、それぞれが丸ごと書くため）。
/// ほかのアプリが開いていれば知らせて終わる。印を作れないとき（ロックの仕組みの無いファイルシステムなど）は止めない
fn lock_or_exit(root: &std::path::Path) -> Option<std::fs::File> {
    match household_store::lock_data_folder(root) {
        Ok(Some(f)) => Some(f),
        Ok(None) => {
            rfd::MessageDialog::new()
                .set_level(rfd::MessageLevel::Info)
                .set_title("ファイナンシア")
                .set_description(ALREADY_OPEN)
                .set_buttons(rfd::MessageButtons::Ok)
                .show();
            std::process::exit(0);
        }
        Err(_) => None,
    }
}

/// アプリの起動時に作る（まだファイルは読まない。最初の store_status で準備する）
pub fn init<R: Runtime>(app: &AppHandle<R>) -> Result<StoreState, Box<dyn std::error::Error>> {
    let identifier = &app.config().identifier;
    let debug = cfg!(debug_assertions);
    let dev_service = if debug {
        std::env::var("FINANCIA_DEV_KEYCHAIN_SERVICE").ok()
    } else {
        None
    };
    let keystore = choose_keystore(identifier, debug, dev_service.as_deref());
    let mut root = app
        .path()
        .app_data_dir()?
        .join(data_dir_name(&keystore, debug));
    // 開発のときだけ（debug のビルド）: 試験用のデータフォルダに替える（手元で試して、終わったら消すため）
    if debug {
        if let Some(d) = std::env::var_os("FINANCIA_DEV_STORE_DIR").filter(|v| !v.is_empty()) {
            root = std::path::PathBuf::from(d);
        }
    }
    let lock = lock_or_exit(&root);
    let secrets: Arc<dyn SecretStore> = match &keystore {
        Keystore::Os { service } => Arc::new(OsSecretStore::new(service)),
        #[cfg(debug_assertions)]
        Keystore::DevFile => Arc::new(crate::dev_keystore::DevFileSecretStore::new(&root)),
        #[cfg(not(debug_assertions))]
        Keystore::DevFile => {
            return Err("製品のビルドでは OS の資格情報の保管庫だけを使います".into())
        }
    };
    let version = app.package_info().version.to_string();
    Ok(StoreState {
        store: Store::new(root.clone(), secrets, SystemClock, &version)
            .exclude_keys_from_os_backup(),
        dev_file_keys: keystore == Keystore::DevFile,
        root,
        _lock: lock,
    })
}

/// 鍵の保管庫の種類（開発用のビルドでファイルに置いているときだけ true。画面の札のため。パスは返さない）
#[tauri::command]
pub fn store_keystore(state: tauri::State<'_, StoreState>) -> bool {
    state.dev_file_keys
}

fn code(e: StoreError) -> String {
    e.code().to_owned()
}

/// 保存の処理は画面の動きを止めないよう、別のスレッドで行う
pub(crate) async fn blocking<T: Send + 'static>(
    app: AppHandle,
    f: impl FnOnce(&Store) -> Result<T, StoreError> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<StoreState>();
        f(&state.store).map_err(code)
    })
    .await
    .map_err(|_| "E_HOST_THREAD".to_owned())?
}

#[tauri::command]
pub async fn store_status(app: AppHandle) -> Result<Status, String> {
    blocking(app, |s| s.status()).await
}

#[tauri::command]
pub async fn store_list(app: AppHandle) -> Result<Vec<HouseholdEntry>, String> {
    blocking(app, |s| s.list()).await
}

/// 同意とAIの記録の帳面（ai.rs）と一緒に、保存の処理を別のスレッドで行う
async fn with_ai<T: Send + 'static>(
    app: AppHandle,
    f: impl FnOnce(&Store, &AiState) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<StoreState>();
        let ai = app.state::<AiState>();
        // 世帯を開く前に、この PC の ID を共有の台帳に入れる（ほかの PC の共有の記録を閉じないため。0248 の追記）
        ai.registry().set_device(state.store.pc_id());
        f(&state.store, &ai)
    })
    .await
    .map_err(|_| "E_HOST_THREAD".to_owned())?
}

/// 顧客の世帯と見本の世帯の一覧から、その世帯の行
fn entry_of(s: &Store, id: &str) -> Option<HouseholdEntry> {
    let find = |l: Vec<HouseholdEntry>| l.into_iter().find(|e| e.id == id);
    s.list()
        .ok()
        .and_then(find)
        .or_else(|| s.list_samples().ok().and_then(find))
}

fn summary_of(s: &Store, id: &str) -> String {
    entry_of(s, id).map(|e| e.summary).unwrap_or_default()
}

/// 新しい世帯を作る（世帯の内部IDと世帯の鍵は本体が作る）。`category` は区分の記号（無ければ新規〔C〕）、
/// `sample` があれば見本として作る（顧客番号も番号も持たない。0033・0247）。`reserved_names` は見本の名前に使えない名前
/// （アプリに入っているすべてのセットの見本の名前。画面がセットの定義から渡す。0247 の1）
#[tauri::command]
pub async fn store_create(
    app: AppHandle,
    body: String,
    summary: String,
    category: Option<String>,
    sample: Option<SampleRequest>,
    reserved_names: Option<Vec<String>>,
) -> Result<Opened, String> {
    with_ai(app, move |s, ai| {
        create_household(
            s,
            ai,
            body,
            summary,
            CreateOptions {
                category,
                sample,
                reserved_names: reserved_names.unwrap_or_default(),
                fictional: false,
            },
        )
    })
    .await
}

/// 架空の世帯をお客さまの世帯にする（一方向。お客さまの世帯を架空にする命令は無い。0208）。共有中なら、同意が無ければその場で止める。
/// 印を外したら true（印の無い世帯では何もしない）
#[tauri::command]
pub async fn store_make_client(app: AppHandle, id: String) -> Result<bool, String> {
    with_ai(app, move |s, ai| {
        let changed = s.make_client(&id).map_err(code)?;
        if changed {
            ai.on_made_client(s, &id);
        }
        Ok(changed)
    })
    .await
}

/// 新しい世帯を作る。画面から届いた本文のうち、アプリ本体だけが書く区画（同意とAIの記録）は使わない
/// （保存の `replace_body` と同じ決まり。0014 の追記）
pub(crate) fn create_household(
    s: &Store,
    ai: &AiState,
    body: String,
    summary: String,
    opts: CreateOptions,
) -> Result<Opened, String> {
    // JSON の物でない本文は、そのまま保存の部品に渡して形の誤りとして断らせる
    let body = ai_share::book::without_owned_sections(&body).unwrap_or(body);
    let o = s
        .create_with(
            CreateRequest {
                body,
                summary: summary.clone(),
            },
            opts,
        )
        .map_err(code)?;
    ai.on_opened(o, summary)
}

/// 見本の棚（保存した見本の世帯。名前の順。0033・0247）
#[tauri::command]
pub async fn store_list_samples(app: AppHandle) -> Result<Vec<HouseholdEntry>, String> {
    blocking(app, |s| s.list_samples()).await
}

/// 世帯の区分を変える（体系の番号は記号だけが変わる。0033）
#[tauri::command]
pub async fn store_set_category(
    app: AppHandle,
    id: String,
    category: String,
) -> Result<RenameOutcome, String> {
    with_ai(app, move |s, ai| {
        let r = s.set_category(&id, &category).map_err(code)?;
        // 共有中なら、顧客のフォローの要約の区分を合わせる（0248）
        ai.refresh_categories(s);
        Ok(r)
    })
    .await
}

/// 自由な番号の世帯に、区分の記号＋新しい通し番号を付ける（一方向。0033）
#[tauri::command]
pub async fn store_assign_serial(app: AppHandle, id: String) -> Result<RenameOutcome, String> {
    blocking(app, move |s| s.assign_serial(&id)).await
}

/// 顧客の世帯を見本の棚へ移す（画面で「中身は架空です」を確かめた後。0033）。番号は付かない（0247）
#[tauri::command]
pub async fn store_make_sample(
    app: AppHandle,
    id: String,
    sample: SampleRequest,
    reserved_names: Option<Vec<String>>,
) -> Result<RenameOutcome, String> {
    let reserved = reserved_names.unwrap_or_default();
    with_ai(app, move |s, ai| {
        // 見本へ移す前に、AI への共有を取り消して記録を書く（見本は AI に渡さない。画面に出している世帯でも。0249 の追記）
        ai.on_making_sample(s, &id);
        s.make_sample(&id, &sample, &reserved).map_err(code)
    })
    .await
}

/// 見本の名前・絞り込みの項目・家族の形・本人の年代を直す（0033・0247）
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn store_update_sample(
    app: AppHandle,
    id: String,
    name: String,
    traits: Vec<String>,
    family: u8,
    age: u8,
    reserved_names: Option<Vec<String>>,
) -> Result<(), String> {
    let reserved = reserved_names.unwrap_or_default();
    blocking(app, move |s| {
        s.update_sample(&id, &name, &traits, family, age, &reserved)
    })
    .await
}

/// 見本を最初の状態に戻す（0247 の6）。セットの見本を直した版は、直した版を消す（完全削除と同じ消し方。削除の記録を残す）。
/// 消すのは出どころのある見本だけ（顧客の世帯は本体が断る）。見本は AI に渡さない決まりだが、念のため先に共有を取り消す。
/// 自分で作った見本は、本体が本文の区画を最初の状態で置き換えて保存する。戻した後の世帯で帳面を作り直し（帳面に残った戻す前の本文を
/// 裏の見回りが書き戻さないように）、画面に返す本文からアプリだけが書く区画を外す
#[tauri::command]
pub async fn store_sample_reset(app: AppHandle, id: String) -> Result<SampleReset, String> {
    with_ai(app, move |s, ai| {
        let is_edited_set_sample = s
            .list_samples()
            .ok()
            .and_then(|l| l.into_iter().find(|e| e.id == id))
            .is_some_and(|e| e.label.sample.is_some_and(|x| x.origin.is_some()));
        if is_edited_set_sample {
            ai.on_deleting(&id);
        }
        match s.sample_reset(&id).map_err(code)? {
            SampleReset::Restored { opened } => {
                let summary = summary_of(s, &id);
                let opened = ai.on_restored(*opened, summary)?;
                Ok(SampleReset::Restored {
                    opened: Box::new(opened),
                })
            }
            r => Ok(r),
        }
    })
    .await
}

/// 自分で作った見本の「今の状態を最初の状態にする」（0247 の6）。中身は変えない（本体が最初の状態だけを書き直す）。
/// セットの見本を直した版・顧客の世帯は本体が断る
#[tauri::command]
pub async fn store_sample_set_initial(app: AppHandle, id: String) -> Result<Saved, String> {
    blocking(app, move |s| s.sample_set_initial(&id)).await
}

/// 区分の設定（区分の一覧と、区分を使うかを決めたか。0033）
#[tauri::command]
pub async fn store_categories(app: AppHandle) -> Result<CategorySettings, String> {
    blocking(app, |s| s.categories()).await
}

/// 区分の設定を変える（0033）。空の変更は「区分を使わない」。`serial_mode` は通し番号の振り方（無ければ今のまま。0284）。
/// `moves` は世帯が使っている区分を消すときの移し先、`preview` が true なら何も変えず移し方の見込みだけを返す（0284 の追記 2026-12-05）
#[tauri::command]
pub async fn store_set_categories(
    app: AppHandle,
    edits: Vec<CategoryEdit>,
    serial_mode: Option<SerialMode>,
    moves: Option<Vec<CategoryMove>>,
    preview: Option<bool>,
) -> Result<CategorySettings, String> {
    with_ai(app, move |s, ai| {
        let moves = moves.unwrap_or_default();
        let preview = preview.unwrap_or(false);
        let r = s
            .set_categories_moving(&edits, serial_mode, &moves, preview)
            .map_err(code)?;
        if preview {
            return Ok(r);
        }
        // 区分の記号を付け替えたら、顧客のフォローの要約の区分を合わせる（0248）
        ai.refresh_categories(s);
        Ok(r)
    })
    .await
}

#[tauri::command]
pub async fn store_open(app: AppHandle, id: String) -> Result<Opened, String> {
    with_ai(app, move |s, ai| {
        let o = s.open(&id).map_err(code)?;
        let summary = summary_of(s, &id);
        ai.on_opened(o, summary)
    })
    .await
}

/// 開いていない世帯の、Web のヒアリングの依頼の確かめに要る欄だけを読む（開いた印を変えない。0192 の追記 2026-11-18）
#[tauri::command]
pub async fn store_peek_hearing(app: AppHandle, id: String) -> Result<Vec<HearingPeek>, String> {
    blocking(app, move |s| s.peek_hearing(&id)).await
}

/// 開けなかった世帯の、直前の世代（.prev）の時点（開き直せないときは null。0011 の7）
#[tauri::command]
pub async fn store_previous_generation(
    app: AppHandle,
    id: String,
) -> Result<Option<PreviousGeneration>, String> {
    blocking(app, move |s| s.previous_generation(&id)).await
}

/// 開けなかった世帯を、直前の世代で開き直す（壊れたファイルはこの PC の中に別名で残す。0011 の7）
#[tauri::command]
pub async fn store_open_previous(app: AppHandle, id: String) -> Result<Opened, String> {
    with_ai(app, move |s, ai| {
        let o = s.open_previous(&id).map_err(code)?;
        let summary = summary_of(s, &id);
        ai.on_opened(o, summary)
    })
    .await
}

#[tauri::command]
pub async fn store_save(
    app: AppHandle,
    id: String,
    body: String,
    summary: String,
) -> Result<Saved, String> {
    with_ai(app, move |s, ai| ai.save(s, &id, &body, &summary)).await
}

/// 表示用の顧客番号を変える
#[tauri::command]
pub async fn store_rename(
    app: AppHandle,
    id: String,
    customer_no: String,
) -> Result<RenameOutcome, String> {
    blocking(app, move |s| s.rename(&id, &customer_no)).await
}

/// 完全削除（confirm は押した行の顧客番号。見本は見本の名前。画面が行の値をそのまま渡す。0013 の追記・0247）
#[tauri::command]
pub async fn store_delete(app: AppHandle, id: String, confirm: String) -> Result<(), String> {
    with_ai(app, move |s, ai| delete_household(s, ai, &id, &confirm)).await
}

/// 完全削除。確かめが合うときだけ、先に AI への共有を取り消して帳面を捨てる（判定は本体の完全削除と同じ1か所。見本は名前・空は合わない）
pub(crate) fn delete_household(
    s: &Store,
    ai: &AiState,
    id: &str,
    confirm: &str,
) -> Result<(), String> {
    if s.delete_confirms(id, confirm) {
        ai.on_deleting(id);
    }
    s.delete(id, confirm).map_err(code)
}

/// 復元キー（72文字）を表示のために返す
#[tauri::command]
pub async fn recovery_key_show(app: AppHandle) -> Result<String, String> {
    blocking(app, |s| s.recovery_key().map(|k| k.to_string())).await
}

#[tauri::command]
pub async fn recovery_key_acknowledge(app: AppHandle) -> Result<Status, String> {
    blocking(app, |s| s.acknowledge_recovery()).await
}

/// 復元キーで開けるかを試す（世帯のデータは変えない。開けたら日時を記録する。共有の事務所では保管済みとみなす。0023 の5）
#[tauri::command]
pub async fn recovery_key_test(app: AppHandle, key: String) -> Result<Status, String> {
    blocking(app, move |s| s.test_recovery_key(&key)).await
}

/// 事務所データの毎日のバックアップの一覧（新しい順。事務所データが読めず起動できないときも使える。0279 の2）
#[tauri::command]
pub async fn store_office_backups(app: AppHandle) -> Result<Vec<OfficeBackup>, String> {
    blocking(app, |s| s.office_backups()).await
}

/// 毎日のバックアップから戻す前の確認画面の材料（何が戻り、何が失われるか。写しは日付などの名前で指す。0279 の2）
#[tauri::command]
pub async fn store_office_backup_preview(
    app: AppHandle,
    id: String,
) -> Result<OfficeBackupPreview, String> {
    blocking(app, move |s| s.office_backup_preview(&id)).await
}

/// 事務所データを毎日のバックアップから戻す（戻す前の状態も写しに残す。世帯ファイルは戻さない。0279 の2）
#[tauri::command]
pub async fn store_office_backup_restore(app: AppHandle, id: String) -> Result<Status, String> {
    blocking(app, move |s| s.restore_office_backup(&id)).await
}

/// 保管庫に親鍵が無いとき: 復元キーで入れ直す
#[tauri::command]
pub async fn recovery_key_restore(app: AppHandle, key: String) -> Result<Status, String> {
    blocking(app, move |s| s.restore_with_recovery_key(&key)).await
}

#[cfg(test)]
mod tests {
    /// 0016 の1: 画面から呼べる保存の命令は、パス・フォルダ・ファイル名を引数に取らない（世帯は内部IDだけで指す）
    #[test]
    fn commands_take_no_paths() {
        let needle = concat!("#[tauri::", "command]");
        let mut count = 0;
        for text in [
            include_str!("store.rs"),
            include_str!("lib.rs"),
            include_str!("ai.rs"),
            include_str!("office.rs"),
        ] {
            let mut rest = text;
            while let Some(i) = rest.find(needle) {
                count += 1;
                rest = &rest[i + needle.len()..];
                let sig_end = rest.find('{').unwrap();
                let sig = &rest[..sig_end];
                let lower = sig.to_lowercase();
                for bad in ["path", "dir:", "folder", "file_name", "filename", "pathbuf"] {
                    assert!(
                        !lower.contains(bad),
                        "命令の引数にパスらしいものがある: {sig}"
                    );
                }
            }
        }
        assert!(count >= 40, "命令を見つけられていない（{count}）");
    }

    use super::{choose_keystore, data_dir_name, Keystore};

    #[test]
    fn data_folder_is_fixed() {
        for k in [
            Keystore::DevFile,
            Keystore::Os {
                service: "x".into(),
            },
        ] {
            for debug in [false, true] {
                let n = data_dir_name(&k, debug);
                assert!(!n.contains('/') && !n.contains(".."));
            }
        }
        assert_eq!(data_dir_name(&Keystore::DevFile, false), "data");
    }

    /// 製品のビルドは、環境変数があっても必ず OS の保管庫（製品のサービス名）。開発用のビルドは明示したときだけ OS の保管庫
    #[test]
    fn release_always_uses_the_os_keystore() {
        let id = "com.example.app";
        for env in [None, Some(""), Some("com.example.app.dev"), Some("other")] {
            assert_eq!(
                choose_keystore(id, false, env),
                Keystore::Os { service: id.into() }
            );
        }
        assert_eq!(choose_keystore(id, true, None), Keystore::DevFile);
        assert_eq!(choose_keystore(id, true, Some(id)), Keystore::DevFile);
        assert_eq!(
            choose_keystore(id, true, Some("other.dev")),
            Keystore::DevFile
        );
        assert_eq!(
            choose_keystore(id, true, Some("com.example.app.dev")),
            Keystore::Os {
                service: "com.example.app.dev".into()
            }
        );
    }

    /// ファイルの保管庫の実装は、開発用のビルドのときだけコンパイルする
    #[test]
    fn dev_keystore_is_debug_only() {
        let lib = include_str!("lib.rs");
        let i = lib.find("mod dev_keystore;").unwrap();
        assert!(lib[..i].trim_end().ends_with("#[cfg(debug_assertions)]"));
    }
}
