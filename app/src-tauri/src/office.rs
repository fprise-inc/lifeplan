//! 事務所での共有の命令（0023）。中身は household-store（名簿・世帯の鍵の札・世帯の札・開いている印）。
//!
//! - 共有フォルダは、本体が OS のフォルダのダイアログを出して選ばせる（`rfd`。画面にはダイアログの権限を与えない）。
//!   画面からパスを受け取らず、画面にパスを返さない（0016 の1・0023 の8）。
//! - 選べない場所: データフォルダ（アプリのデータ・設定の場所）、カスタム層の既定の場所、AIの受け口の作業フォルダと、
//!   それらを含む場所・それらの中（household-store が確かめる）。
//! - 承認は、承認する人が新しいメンバーから別の経路で聞いた指紋の入力が必須（画面に申請の指紋は返さない。0023 の3）。
//! - 開いている印は、裏で定期的に新しくし、アプリを閉じるときに消す（lib.rs）。間隔は household-store の定数（office::PRESENCE_*）。
//! - 事務所の復元キーを保管するまで、承認・外すは本体が止める（household-store。0023 の5）。
//! - 全員の PC が使えなくなったとき: 共有フォルダを選び、事務所の復元キーで名簿に自分を足す（office_recover）。
//! - 共有をやめる（office_end）: 最後の1人だけ。世帯をこの PC の中へ移す（0023 の10）。
//! - 1人の FP が複数の PC で使う同期フォルダ（0024。storage_*）: 保存先を同期フォルダにする・2台目の PC で復元キーで開く・
//!   この PC の中へ戻す。中身は事務所での共有と同じ仕組み（メンバー＝PC）。同期フォルダも本体のダイアログで選ばせる。
//! - 保存先と同期の知らせ（storage_notices）: 世帯の一覧・保存先・事務所の設定のパネルに出す（画面の上の帯の「知らせ」にまとめられる形）。

use std::path::PathBuf;

use household_store::branding::{self, Branding, Logo, LogoInfo};
use household_store::{
    ForkChoice, ForkInfo, OfficeStatus, Opened, StorageNotice, Store, StoreError,
};
use tauri::{AppHandle, Manager, Runtime, WebviewWindow};

use crate::ai::AiState;
use crate::export;
use crate::store::StoreState;

fn code(e: StoreError) -> String {
    e.code().to_owned()
}

async fn blocking<T: Send + 'static>(
    app: AppHandle,
    f: impl FnOnce(&Store, &AiState) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let store = app.state::<StoreState>();
        let ai = app.state::<AiState>();
        f(&store.store, &ai)
    })
    .await
    .map_err(|_| "E_HOST_THREAD".to_owned())?
}

/// 共有フォルダに選ばせない場所（データフォルダ・カスタム層の既定の場所・AIの受け口の作業フォルダ）
fn forbidden<R: Runtime>(app: &AppHandle<R>) -> Vec<PathBuf> {
    let mut roots = export::forbidden_of(app).roots;
    if let Some(ai) = app.try_state::<AiState>() {
        roots.push(ai.runtime_dir());
    }
    roots
}

/// 開発のときだけ（debug のビルド）: ダイアログの代わりに使う共有フォルダ（画面の確かめを自動で流すため）
fn dev_office_dir() -> Option<PathBuf> {
    if !cfg!(debug_assertions) {
        return None;
    }
    std::env::var_os("FINANCIA_DEV_OFFICE_DIR")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
}

/// OS のフォルダのダイアログで共有フォルダを選ばせる。選ばなかったら None
async fn pick<R: Runtime>(window: &WebviewWindow<R>, title: &str) -> Option<PathBuf> {
    if let Some(d) = dev_office_dir() {
        return Some(d);
    }
    rfd::AsyncFileDialog::new()
        .set_title(title)
        .set_parent(window)
        .pick_folder()
        .await
        .map(|h| h.path().to_path_buf())
}

#[tauri::command]
pub async fn office_status(app: AppHandle) -> Result<OfficeStatus, String> {
    blocking(app, |s, _| s.office_status().map_err(code)).await
}

/// 事務所の共有を始める（最初の1人）。選ばなかったときは null
#[tauri::command]
pub async fn office_start(
    app: AppHandle,
    window: WebviewWindow,
    name: String,
) -> Result<Option<OfficeStatus>, String> {
    let Some(picked) = pick(&window, "事務所で共有するフォルダを選ぶ").await else {
        return Ok(None);
    };
    let roots = forbidden(&app);
    let sync = export::is_sync_folder(&picked);
    blocking(app, move |s, ai| {
        let st = s.office_start(&picked, &name, sync, &roots).map_err(code)?;
        // 世帯を共有フォルダへ移したので、開いていた世帯の帳面は作り直す
        for e in s.list().unwrap_or_default() {
            ai.forget(&e.id);
        }
        Ok(Some(st))
    })
    .await
}

/// 事務所の共有に参加する（参加の申請を置く）。選ばなかったときは null
#[tauri::command]
pub async fn office_join(
    app: AppHandle,
    window: WebviewWindow,
    name: String,
) -> Result<Option<OfficeStatus>, String> {
    let Some(picked) = pick(&window, "事務所の共有フォルダを選ぶ").await else {
        return Ok(None);
    };
    let roots = forbidden(&app);
    let sync = export::is_sync_folder(&picked);
    blocking(app, move |s, _| {
        s.office_join(&picked, &name, sync, &roots)
            .map(Some)
            .map_err(code)
    })
    .await
}

/// 全員の PC が使えなくなったとき: 共有フォルダを選び、事務所の復元キー（key）で名簿に自分を足す。選ばなかったときは null
#[tauri::command]
pub async fn office_recover(
    app: AppHandle,
    window: WebviewWindow,
    name: String,
    key: String,
) -> Result<Option<OfficeStatus>, String> {
    // ダイアログを出す前に、打ち間違い・表示名の形を確かめる（ダイアログを出してから断らない）
    household_store::recovery::decode(&key).map_err(code)?;
    if !household_store::office::valid_display_name(&name) {
        return Err(code(StoreError::OFFICE_NAME));
    }
    let Some(picked) = pick(&window, "事務所の共有フォルダを選ぶ").await else {
        return Ok(None);
    };
    let roots = forbidden(&app);
    let sync = export::is_sync_folder(&picked);
    blocking(app, move |s, _| {
        s.office_recover_join(&picked, &name, &key, sync, &roots)
            .map(Some)
            .map_err(code)
    })
    .await
}

/// 事務所の共有をやめる（最後の1人だけ。confirm は自分の表示名）。世帯をこの PC の中へ移す
#[tauri::command]
pub async fn office_end(app: AppHandle, confirm: String) -> Result<OfficeStatus, String> {
    blocking(app, move |s, ai| {
        let ids: Vec<String> = s
            .list()
            .unwrap_or_default()
            .into_iter()
            .map(|e| e.id)
            .collect();
        let st = s.office_end(&confirm).map_err(code)?;
        // 世帯を PC の中へ移したので、開いていた世帯の帳面は作り直す
        for id in ids {
            ai.forget(&id);
        }
        Ok(st)
    })
    .await
}

/// 保存先を同期フォルダにする（1人の FP が複数の PC で使う。0024）。name はこの PC の呼び名。選ばなかったときは null。
/// 今の事務所の鍵（復元キー）をそのまま使うので、復元キーを保管していなければダイアログを出さずに断る
#[tauri::command]
pub async fn storage_sync_start(
    app: AppHandle,
    window: WebviewWindow,
    name: String,
) -> Result<Option<OfficeStatus>, String> {
    if !household_store::office::valid_display_name(&name) {
        return Err(code(StoreError::OFFICE_NAME));
    }
    let ready = blocking(app.clone(), |s, _| {
        s.status()
            .map(|st| st.recovery_acknowledged || st.recovery_verified_at.is_some())
            .map_err(code)
    })
    .await?;
    if !ready {
        return Err(code(StoreError::SYNC_RECOVERY_REQUIRED));
    }
    let Some(picked) = pick(&window, "世帯を置く同期フォルダを選ぶ").await else {
        return Ok(None);
    };
    let roots = forbidden(&app);
    let sync = export::is_sync_folder(&picked);
    blocking(app, move |s, ai| {
        let ids: Vec<String> = s
            .list()
            .unwrap_or_default()
            .into_iter()
            .map(|e| e.id)
            .collect();
        let r = s.sync_start(&picked, &name, sync, &roots);
        // 世帯を同期フォルダへ移した（途中で止まった場合も一部は移っている）ので、開いていた世帯の帳面は作り直す
        for id in ids {
            ai.forget(&id);
        }
        r.map(Some).map_err(code)
    })
    .await
}

/// 2台目の PC: すでに使っている同期フォルダを選び、復元キー（key）で開く。name はこの PC の呼び名。選ばなかったときは null
#[tauri::command]
pub async fn storage_sync_open(
    app: AppHandle,
    window: WebviewWindow,
    name: String,
    key: String,
) -> Result<Option<OfficeStatus>, String> {
    // ダイアログを出す前に、打ち間違い・呼び名の形を確かめる（ダイアログを出してから断らない）
    household_store::recovery::decode(&key).map_err(code)?;
    if !household_store::office::valid_display_name(&name) {
        return Err(code(StoreError::OFFICE_NAME));
    }
    let Some(picked) = pick(&window, "すでに使っている同期フォルダを選ぶ").await
    else {
        return Ok(None);
    };
    let roots = forbidden(&app);
    let sync = export::is_sync_folder(&picked);
    blocking(app, move |s, _| {
        s.sync_open(&picked, &name, &key, sync, &roots)
            .map(Some)
            .map_err(code)
    })
    .await
}

/// 保存先をこの PC の中へ戻す（confirm はこの PC の呼び名）。世帯をこの PC の中へ移す
#[tauri::command]
pub async fn storage_sync_end(app: AppHandle, confirm: String) -> Result<OfficeStatus, String> {
    blocking(app, move |s, ai| {
        let ids: Vec<String> = s
            .list()
            .unwrap_or_default()
            .into_iter()
            .map(|e| e.id)
            .collect();
        let st = s.sync_end(&confirm).map_err(code)?;
        for id in ids {
            ai.forget(&id);
        }
        Ok(st)
    })
    .await
}

/// 保存先と同期の知らせ（パス・鍵は入れない）
#[tauri::command]
pub async fn storage_notices(app: AppHandle) -> Result<Vec<StorageNotice>, String> {
    blocking(app, |s, _| s.storage_notices().map_err(code)).await
}

/// 手元の鍵からたどれない名簿（30日より長く開かなかった間に、ほかのメンバーが外す操作をした）を、ほかのメンバーから
/// 聞いた事務所の確かめ用の番号（または事務所の復元キー）で受け入れる。合わなければ受け入れない（0023 の追記 2026-11-04）
#[tauri::command]
pub async fn office_accept_roster(app: AppHandle, key: String) -> Result<OfficeStatus, String> {
    blocking(app, move |s, _| s.office_accept_roster(&key).map_err(code)).await
}

/// 知らせ（復元キーで加わった人など）を見た
#[tauri::command]
pub async fn office_dismiss_notices(app: AppHandle) -> Result<OfficeStatus, String> {
    blocking(app, |s, _| s.office_dismiss_notices().map_err(code)).await
}

/// 事務所の既定値（0073。カードの並び・新しい世帯に写す値など）。まだ決めていなければ空のオブジェクト
#[tauri::command]
pub async fn office_defaults_get(app: AppHandle) -> Result<serde_json::Value, String> {
    blocking(app, |s, _| s.office_defaults().map_err(code)).await
}

/// 事務所の既定値を置き換える（JSON のオブジェクトだけ。形は画面の側が確かめる。0073）
#[tauri::command]
pub async fn office_defaults_put(app: AppHandle, value: serde_json::Value) -> Result<(), String> {
    blocking(app, move |s, _| s.set_office_defaults(value).map_err(code)).await
}

/// 世帯ファイルにまだ入っていない Web のヒアリングの依頼（0222。AI 接続口から発行した、世帯の決まっていない依頼と開いていない世帯の依頼。
/// 鍵の組・合言葉を含むので、事務所データに暗号化して持つ）。まだ無ければ空のオブジェクト
#[tauri::command]
pub async fn office_hearing_get(app: AppHandle) -> Result<serde_json::Value, String> {
    blocking(app, |s, _| s.office_hearing_requests().map_err(code)).await
}

/// 世帯ファイルにまだ入っていない Web のヒアリングの依頼を置き換える（JSON のオブジェクトだけ。形は画面の側が確かめる。0222）
#[tauri::command]
pub async fn office_hearing_put(app: AppHandle, value: serde_json::Value) -> Result<(), String> {
    blocking(app, move |s, _| {
        s.set_office_hearing_requests(value).map_err(code)
    })
    .await
}

/// 事務所の見た目（0121。事務所の名前・ロゴの画像・基調の色・この PC の画面の明るさ）。まだ決めていなければ空。
/// ロゴの画像のバイトは base64 の文字で返す（画面は URL にせず、キャンバスに描く。CSP の img-src は変えない）
#[tauri::command]
pub async fn office_branding_get(app: AppHandle) -> Result<Branding, String> {
    blocking(app, |s, _| s.office_branding().map_err(code)).await
}

/// 入力項目の挿絵の差し替え（0285。絵の鍵 → 画像〔base64 の文字〕・種類・縦横・差し替えた日時）。差し替えていなければ空。
/// 画面は URL にせずキャンバスに描く（CSP の img-src は変えない）。差し替えは AI接続口の案を FP が確認画面で反映したときだけ（ai_illustration_apply）
#[tauri::command]
pub async fn office_illustrations_get(
    app: AppHandle,
) -> Result<household_store::illustrations::Illustrations, String> {
    blocking(app, |s, _| s.office_illustrations().map_err(code)).await
}

/// 事務所の見た目を置き換える（確かめて整えた値を返す）。ロゴは PNG・JPEG の見出しと大きさのほか、帳票の部品で絵にできるかも確かめる
#[tauri::command]
pub async fn office_branding_put(app: AppHandle, value: Branding) -> Result<Branding, String> {
    blocking(app, move |s, _| {
        if let Some(l) = &value.logo {
            check_logo_bytes(&l.data)?;
        }
        s.set_office_branding(value).map_err(code)
    })
    .await
}

/// ロゴの画像を確かめる（見出し・大きさ・縦横の画素と、帳票の部品で絵にできるか）
fn check_logo_bytes(bytes: &[u8]) -> Result<LogoInfo, String> {
    let info = branding::check_logo(bytes).map_err(code)?;
    report_pdf::check_logo(bytes).map_err(|_| code(StoreError::LOGO))?;
    Ok(info)
}

/// ロゴの画像を選ぶ（本体のダイアログ。PNG・JPEG だけ）。確かめた画像を返す（保存はしない。画面が見た目の保存で渡す）。
/// 選ばなかったときは null。パス・ファイル名は返さない。開発用のビルドだけ、環境変数 `FINANCIA_DEV_OPEN_LOGO` のファイルを読む
#[tauri::command]
pub async fn office_logo_pick(window: WebviewWindow) -> Result<Option<Logo>, String> {
    let Some(bytes) = export::open_logo(&window, branding::LOGO_MAX_BYTES as u64)
        .await
        .map_err(|e| {
            if e == "E_IMPORT_TOO_LARGE" {
                code(StoreError::LOGO_TOO_LARGE)
            } else {
                e
            }
        })?
    else {
        return Ok(None);
    };
    tauri::async_runtime::spawn_blocking(move || {
        let info = check_logo_bytes(&bytes)?;
        Ok(Some(Logo {
            mime: info.mime.to_owned(),
            width: info.width,
            height: info.height,
            data: bytes,
        }))
    })
    .await
    .map_err(|_| "E_HOST_THREAD".to_owned())?
}

/// 提案書に当てる事務所の見た目（0121）: 事務所の名前とロゴは事務所データから、アクセントの色は画面が渡した色（白地で読める濃さのときだけ）。
/// 保存先が使えない・何も決めていないときは None
pub fn report_brand<R: Runtime>(
    app: &AppHandle<R>,
    accent: Option<&str>,
) -> Option<report_pdf::ReportBrand> {
    let b = app
        .try_state::<StoreState>()
        .and_then(|st| st.store.office_branding().ok())
        .unwrap_or_default();
    let brand = report_pdf::ReportBrand {
        accent: crate::report::report_accent(accent),
        office: b.name,
        logo: b.logo.map(|l| l.data),
    };
    (brand != report_pdf::ReportBrand::default()).then_some(brand)
}

/// 参加の申請を取り下げる・外された設定を片付ける
#[tauri::command]
pub async fn office_cancel(app: AppHandle) -> Result<OfficeStatus, String> {
    blocking(app, |s, _| s.office_leave_setting().map_err(code)).await
}

/// 参加の申請を承認する（fingerprint は、新しいメンバーから別の経路で聞いて入力した指紋）
#[tauri::command]
pub async fn office_approve(
    app: AppHandle,
    request: String,
    fingerprint: String,
) -> Result<OfficeStatus, String> {
    blocking(app, move |s, _| {
        s.office_approve(&request, &fingerprint).map_err(code)
    })
    .await
}

#[tauri::command]
pub async fn office_reject(app: AppHandle, request: String) -> Result<OfficeStatus, String> {
    blocking(app, move |s, _| s.office_reject(&request).map_err(code)).await
}

/// メンバーを外す（親鍵と世帯の鍵の入れ替え。confirm は外す人の表示名）
#[tauri::command]
pub async fn office_remove(
    app: AppHandle,
    member: String,
    confirm: String,
) -> Result<OfficeStatus, String> {
    blocking(app, move |s, _| {
        s.office_remove(&member, &confirm).map_err(code)
    })
    .await
}

/// このPCの中の世帯を共有フォルダへ移す（移した数）
#[tauri::command]
pub async fn office_move_local(app: AppHandle) -> Result<usize, String> {
    blocking(app, |s, ai| {
        let n = s.office_move_local().map_err(code)?;
        for e in s.list().unwrap_or_default() {
            ai.forget(&e.id);
        }
        Ok(n)
    })
    .await
}

/// 分岐を選ぶ画面の材料
#[tauri::command]
pub async fn store_fork_info(app: AppHandle, id: String) -> Result<ForkInfo, String> {
    blocking(app, move |s, _| s.fork_info(&id).map_err(code)).await
}

/// 分岐を選ぶ（keep_ours: こちらの内容で上書きする／false: 相手の内容を残す）。開き直した世帯を返す
#[tauri::command]
pub async fn store_fork_resolve(
    app: AppHandle,
    id: String,
    keep_ours: bool,
) -> Result<Opened, String> {
    blocking(app, move |s, ai| {
        let choice = if keep_ours {
            ForkChoice::Ours
        } else {
            ForkChoice::Theirs
        };
        let o = s.resolve_fork(&id, choice).map_err(code)?;
        // 同意とAIの記録の帳面は、世帯ファイルの中身で作り直す
        ai.forget(&id);
        let summary = s
            .list()
            .ok()
            .and_then(|l| l.into_iter().find(|e| e.id == id).map(|e| e.summary))
            .unwrap_or_default();
        ai.on_opened(o, summary)
    })
    .await
}

/// 同期サービスの衝突の写しを片付ける（adopt: 一番新しい写しを今の内容にする）
#[tauri::command]
pub async fn store_sync_copies_resolve(
    app: AppHandle,
    id: String,
    adopt: bool,
) -> Result<(), String> {
    blocking(app, move |s, ai| {
        s.resolve_sync_copies(&id, adopt).map_err(code)?;
        ai.forget(&id);
        Ok(())
    })
    .await
}

/// 保存した世帯から離れた（見本を開いた・削除した）: 自分の開いている印を消す
#[tauri::command]
pub async fn store_leave(app: AppHandle) -> Result<(), String> {
    blocking(app, |s, _| {
        s.leave_all();
        Ok(())
    })
    .await
}

/// 開いている世帯を閉じた（0270）: 自分の開いている印を消し、AI に渡している閉じた世帯の共有を取り消して（取り消しの記録とまだ書いていない
/// 読み取りは世帯ファイルに書いてから帳面を捨てる）、最後に開いた世帯を忘れる（次に起動したときに自動で開かない）。
/// id は閉じた保存した世帯の内部ID（保存していない世帯・アプリの中の見本は None）。共有を取り消したら true
#[tauri::command]
pub async fn store_close(app: AppHandle, id: Option<String>) -> Result<bool, String> {
    blocking(app, move |s, ai| {
        let stopped = ai.on_closed(s, id.as_deref());
        s.close_current().map_err(code)?;
        Ok(stopped)
    })
    .await
}

/// 開いている印を定期的に新しくする（アプリの起動時に1回）
pub fn start_heartbeat<R: Runtime>(app: &AppHandle<R>) {
    let handle = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(
            household_store::office::PRESENCE_POLL_SECS,
        ));
        if let Some(s) = handle.try_state::<StoreState>() {
            s.store.heartbeat();
        }
    });
}
