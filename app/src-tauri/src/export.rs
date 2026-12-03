//! 平文の書き出しの出口（0020 の5・6）。提案書の PDF・ヒアリングシート（.xlsx）・明細の確認シート（.xlsx。0034）・
//! 持ち帰り用のレポート（.html。0030）は、
//! すべてここを通してファイルに書く。
//!
//! - 画面（WebView）はファイルを書けない（0016 の1。ファイル・ダイアログのプラグインの権限は画面に与えない）。画面は
//!   「この PDF を保存する」「このシートを保存する」の用途ごとの命令を呼び、保存先は本体が OS の保存のダイアログで FP に選ばせる。
//!   画面からパスは受け取らない。
//! - 既定の保存先は、書類のフォルダの中の「ファイナンシア書き出し」。データフォルダ・カスタム層（SDK フォルダを含む）の中には
//!   保存しない。同期フォルダ（OS のクラウドのストレージの場所）の中なら、保存はして画面に知らせる。
//! - 書き出しの記録（種類・日時・ファイルの指紋・同期フォルダかどうか）を残す。保存先のパスそのものは持たない。
//!   世帯ファイル（0011）ができるまでは、アプリを開いている間だけの記録。
//! - 開発のときだけ（debug のビルド）: 環境変数 FINANCIA_DEV_SAVE_DIR があれば、ダイアログを出さずにそのフォルダへ書く
//!   （画面の確かめを自動で流すため。本番のビルドには入らない）。

use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager, Runtime, WebviewWindow};

/// 平文の書き出しの既定のフォルダの名前（書類のフォルダの中。0020 の6）
pub const EXPORT_DIR_NAME: &str = "ファイナンシア書き出し";
/// カスタム層の既定の場所（書類のフォルダの中。0016 の3）
pub const CUSTOM_DIR_NAME: &str = "lifeplan-custom";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ExportKind {
    Proposal,
    HearingSheet,
    /// 前回の値を記入したヒアリングシート（0018 の9。画面で毎回警告してから）
    HearingSheetPrefilled,
    /// 持ち帰り用のレポート（0030。パスワードを付けたときは中身が暗号化されている。記録にはその有無だけ）
    Takeaway,
    /// 明細の確認シート（0034 の9。迷う行の店の名前・金額が載る。画面で毎回警告してから）
    StatementSheet,
    /// Web のヒアリングで受け取った書類（0125。写真・PDF。世帯ファイルの外に平文で書く）
    HearingDocument,
}

impl ExportKind {
    fn filter(self) -> (&'static str, &'static [&'static str]) {
        match self {
            ExportKind::Proposal => ("PDF", &["pdf"]),
            ExportKind::Takeaway => ("ブラウザで開くファイル（.html）", &["html"]),
            ExportKind::HearingDocument => ("書類（写真・PDF）", &["jpg", "png", "heic", "pdf"]),
            _ => ("表計算のブック（.xlsx）", &["xlsx"]),
        }
    }
}

/// 書き出しの記録（保存先のパスは持たない。0020 の5）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRecord {
    pub kind: ExportKind,
    /// 1970-01-01 からの秒（UTC）
    pub at: u64,
    pub digest: String,
    pub sync_folder: bool,
    /// 開くときのパスワードを付けたか（持ち帰り用のレポートだけ。パスワードそのものは持たない）
    pub password: bool,
}

#[derive(Default)]
pub struct ExportLog(pub Mutex<Vec<ExportRecord>>);

/// 画面に返す結果（保存しなかったときは saved: false）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveOutcome {
    pub saved: bool,
    /// 保存したファイルの名前（フォルダは返さない）
    pub file_name: Option<String>,
    pub sync_folder: bool,
    pub digest: Option<String>,
}

impl SaveOutcome {
    fn cancelled() -> SaveOutcome {
        SaveOutcome {
            saved: false,
            file_name: None,
            sync_folder: false,
            digest: None,
        }
    }
}

/// 保存してはいけない場所（データフォルダ・カスタム層）
#[derive(Debug, Clone, Default)]
pub struct Forbidden {
    pub roots: Vec<PathBuf>,
}

/// パスを比べられる形にする（. と .. を解き、あれば実在のパスにする）
fn normalized(p: &Path) -> PathBuf {
    if let Ok(c) = p.canonicalize() {
        return c;
    }
    // まだ無いファイル: 親のフォルダを実在のパスにして、名前を足す
    if let (Some(parent), Some(name)) = (p.parent(), p.file_name()) {
        if let Ok(c) = parent.canonicalize() {
            return c.join(name);
        }
    }
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            Component::ParentDir => {
                out.pop();
            }
            Component::CurDir => {}
            other => out.push(other),
        }
    }
    out
}

impl Forbidden {
    /// 保存してはいけない場所の中なら、その理由
    pub fn reason(&self, target: &Path) -> Option<&'static str> {
        let t = normalized(target);
        self.roots
            .iter()
            .any(|r| t.starts_with(normalized(r)))
            .then_some("E_EXPORT_FORBIDDEN_DIR")
    }
}

/// 同期フォルダの中か（0020 の6。止めずに知らせる）。次のどれかなら同期の対象とみる（0274）:
/// - Mac の OS が同期のサービスに用意する場所（~/Library/CloudStorage/ と ~/Library/Mobile Documents/）
/// - Windows の OneDrive のフォルダ（環境変数 OneDrive・OneDriveConsumer・OneDriveCommercial の場所）の下
/// - Dropbox のフォルダ（ホームの直下の Dropbox・Dropbox (名前)、info.json に書かれた場所）の下（`dropbox_roots`。0280）
/// - Mac の書類のフォルダが iCloud Drive の対象（「デスクトップと書類」の同期。~/Library/Mobile Documents/com~apple~CloudDocs/Documents が在るか、
///   書類のフォルダがそこへのリンク）のとき、書類のフォルダの下（既定の保存先「ファイナンシア書き出し」を含む）
pub fn is_sync_folder(p: &Path) -> bool {
    is_sync_folder_in(p, &SyncRoots::from_system())
}

/// 同期の対象の場所（OS の場所の決まりのほかに見るもの。テストで差し替える）
#[derive(Debug, Clone, Default)]
pub struct SyncRoots {
    pub roots: Vec<PathBuf>,
}

/// OneDrive の場所を入れる環境変数（Windows。個人用・職場用・どちらか）
pub const ONEDRIVE_VARS: [&str; 3] = ["OneDrive", "OneDriveConsumer", "OneDriveCommercial"];

impl SyncRoots {
    /// この PC の同期の対象の場所（OneDrive の環境変数・iCloud Drive の対象の書類のフォルダ・Dropbox のフォルダ）
    pub fn from_system() -> SyncRoots {
        let env = |k: &str| std::env::var_os(k).filter(|v| !v.is_empty());
        let mut roots: Vec<PathBuf> = ONEDRIVE_VARS
            .iter()
            .filter_map(|k| env(k))
            .map(PathBuf::from)
            .collect();
        if cfg!(target_os = "macos") {
            if let Some(home) = env("HOME").map(PathBuf::from) {
                roots.extend(icloud_documents(&home, &home.join("Documents")));
            }
        }
        // Dropbox（0280）: ホーム（Mac は HOME、Windows は USERPROFILE）と、Dropbox のアプリが場所を書く info.json
        let home = env(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from);
        if let Some(home) = home {
            let mut info = vec![home.join(".dropbox").join("info.json")];
            for k in ["APPDATA", "LOCALAPPDATA"] {
                info.extend(env(k).map(|d| PathBuf::from(d).join("Dropbox").join("info.json")));
            }
            roots.extend(dropbox_roots(&home, &info));
        }
        SyncRoots { roots }
    }
}

/// Dropbox の場所（0280）。~/Library/CloudStorage の外に置く Dropbox は、OS の場所の決まりでは分からないので、ここで足す:
/// - ホームの直下の `Dropbox`（Mac の古い置き方・Windows の既定の %USERPROFILE%\Dropbox）と、チームの `Dropbox (名前)`
/// - Dropbox のアプリが書く info.json（Mac は ~/.dropbox/info.json、Windows は %APPDATA%・%LOCALAPPDATA% の Dropbox\info.json）の
///   `personal`・`business` の `path`（場所を変えた人）。読めない・壊れた info.json は読み飛ばす
pub fn dropbox_roots(home: &Path, info_files: &[PathBuf]) -> Vec<PathBuf> {
    let mut roots = vec![home.join("Dropbox")];
    if let Ok(dir) = std::fs::read_dir(home) {
        roots.extend(
            dir.flatten()
                .filter(|e| e.file_name().to_string_lossy().starts_with("Dropbox ("))
                .map(|e| e.path()),
        );
    }
    for f in info_files {
        let Some(v) = std::fs::read_to_string(f)
            .ok()
            .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
        else {
            continue;
        };
        if let Some(m) = v.as_object() {
            roots.extend(
                m.values()
                    .filter_map(|a| a["path"].as_str())
                    .filter(|p| !p.trim().is_empty())
                    .map(PathBuf::from),
            );
        }
    }
    let mut seen = std::collections::HashSet::new();
    roots.retain(|r| seen.insert(comparable(r)));
    roots
}

/// Mac の書類のフォルダが iCloud Drive の対象なら、その書類のフォルダ（「デスクトップと書類」の同期。0274）
pub fn icloud_documents(home: &Path, documents: &Path) -> Option<PathBuf> {
    let cloud = home.join("Library/Mobile Documents/com~apple~CloudDocs/Documents");
    let linked = std::fs::canonicalize(documents)
        .ok()
        .zip(std::fs::canonicalize(&cloud).ok())
        .is_some_and(|(d, c)| d == c);
    (cloud.is_dir() || linked).then(|| documents.to_path_buf())
}

/// 比べる形（区切りを / に、大文字と小文字を区別しない。Windows と Mac の既定のファイルシステムは区別しない）
fn comparable(p: &Path) -> String {
    let s = p.to_string_lossy().replace('\\', "/").to_lowercase();
    s.trim_end_matches('/').to_owned()
}

/// p が root の下（root そのものを含む）か。名前が前に一致するだけのフォルダ（OneDriveX）は含めない
fn is_under(p: &Path, root: &Path) -> bool {
    let (p, r) = (comparable(p), comparable(root));
    !r.is_empty() && (p == r || p.strip_prefix(&r).is_some_and(|rest| rest.starts_with('/')))
}

/// `is_sync_folder` の本体（同期の対象の場所を渡す）
pub fn is_sync_folder_in(p: &Path, roots: &SyncRoots) -> bool {
    let s = p.to_string_lossy().replace('\\', "/");
    if s.contains("/Library/Mobile Documents/") || s.contains("/Library/CloudStorage/") {
        return true;
    }
    // リンクを辿った先も見る（書類のフォルダが iCloud Drive へのリンクのとき、辿った先が Mobile Documents になる）
    let real = normalized(p);
    let rs = real.to_string_lossy().replace('\\', "/");
    if rs.contains("/Library/Mobile Documents/") || rs.contains("/Library/CloudStorage/") {
        return true;
    }
    roots
        .roots
        .iter()
        .any(|r| is_under(p, r) || is_under(&real, r) || is_under(&real, &normalized(r)))
}

/// 既定の名前に使える文字だけか（画面から来る顧客番号・日付を、パスとして解釈させない）
pub fn safe_name_part(s: &str, max: usize) -> bool {
    !s.is_empty()
        && s.chars().count() <= max
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

pub fn is_date(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 10
        && b[4] == b'-'
        && b[7] == b'-'
        && b.iter()
            .enumerate()
            .all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit())
}

pub fn forbidden_of<R: Runtime>(app: &AppHandle<R>) -> Forbidden {
    let p = app.path();
    let mut roots: Vec<PathBuf> = [p.app_data_dir(), p.app_local_data_dir(), p.app_config_dir()]
        .into_iter()
        .flatten()
        .collect();
    if let Ok(docs) = p.document_dir() {
        roots.push(docs.join(CUSTOM_DIR_NAME));
    }
    // FP が選んだカスタム層の場所（0016 の追記 2026-11-02。既定の場所でなくても避ける）
    if let Some(c) = app.try_state::<crate::custom::CustomState>() {
        roots.push(c.current_dir());
    }
    Forbidden { roots }
}

fn default_dir<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    let dir = app.path().document_dir().ok()?.join(EXPORT_DIR_NAME);
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir)
}

/// 開発のときだけ: ダイアログの代わりに使う保存先のフォルダ
fn dev_save_dir() -> Option<PathBuf> {
    if !cfg!(debug_assertions) {
        return None;
    }
    std::env::var_os("FINANCIA_DEV_SAVE_DIR")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
}

/// 同じフォルダの一時ファイルに書いてから名前を変える（途中で止まっても、半端なファイルを残さない）。
/// 書く・名前を変えるのどちらかに失敗したら、一時ファイル（平文の書きかけ）を消す
fn write_atomically(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".part");
    let tmp = PathBuf::from(tmp);
    let r = std::fs::write(&tmp, bytes).and_then(|()| std::fs::rename(&tmp, path));
    if r.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    r
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// 保存先を決めて（OS の保存のダイアログ）、確かめて、書いて、記録する
pub async fn save<R: Runtime>(
    app: &AppHandle<R>,
    window: &WebviewWindow<R>,
    kind: ExportKind,
    default_name: &str,
    bytes: &[u8],
) -> Result<SaveOutcome, String> {
    save_with(app, window, kind, default_name, bytes, false).await
}

/// save と同じ。password は記録に残す「開くときのパスワードを付けたか」（持ち帰り用のレポート）
pub async fn save_with<R: Runtime>(
    app: &AppHandle<R>,
    window: &WebviewWindow<R>,
    kind: ExportKind,
    default_name: &str,
    bytes: &[u8],
    password: bool,
) -> Result<SaveOutcome, String> {
    let target = match dev_save_dir() {
        Some(dir) => dir.join(default_name),
        None => {
            let (label, ext) = kind.filter();
            let mut dialog = rfd::AsyncFileDialog::new()
                .set_title("保存する場所を選ぶ")
                .set_file_name(default_name)
                .add_filter(label, ext)
                .set_parent(window);
            if let Some(dir) = default_dir(app) {
                dialog = dialog.set_directory(dir);
            }
            match dialog.save_file().await {
                Some(h) => h.path().to_path_buf(),
                None => return Ok(SaveOutcome::cancelled()),
            }
        }
    };
    write_checked(app, kind, &target, bytes, password)
}

/// まとめて保存する先のフォルダ（FP が OS のダイアログで選んだもの。0191）。パスは画面に返さず、アプリを開いている間だけ覚える
#[derive(Default)]
pub struct ChosenFolder(pub Mutex<Option<PathBuf>>);

/// フォルダを選ぶ結果（パスは返さない）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderPick {
    pub picked: bool,
    pub sync_folder: bool,
}

/// まとめて保存するフォルダを、OS のフォルダのダイアログで FP に選ばせて覚える（保存してはいけない場所は断る）。
/// 開発のときだけ: 環境変数 FINANCIA_DEV_SAVE_DIR があれば、ダイアログを出さずにそのフォルダにする
pub async fn pick_folder<R: Runtime>(
    app: &AppHandle<R>,
    window: &WebviewWindow<R>,
    title: &str,
) -> Result<FolderPick, String> {
    let dir = match dev_save_dir() {
        Some(d) => d,
        None => {
            let mut dialog = rfd::AsyncFileDialog::new()
                .set_title(title)
                .set_parent(window);
            if let Some(d) = default_dir(app) {
                dialog = dialog.set_directory(d);
            }
            match dialog.pick_folder().await {
                Some(h) => h.path().to_path_buf(),
                None => {
                    return Ok(FolderPick {
                        picked: false,
                        sync_folder: false,
                    })
                }
            }
        }
    };
    if let Some(code) = forbidden_of(app).reason(&dir.join("x")) {
        return Err(code.to_owned());
    }
    let sync_folder = is_sync_folder(&dir);
    if let Some(c) = app.try_state::<ChosenFolder>() {
        if let Ok(mut g) = c.0.lock() {
            *g = Some(dir);
        }
    }
    Ok(FolderPick {
        picked: true,
        sync_folder,
    })
}

/// 選んだフォルダの中の、書いてよい名前（同じ名前で同じ中身のファイルがあれば Ok(None)〔書かない〕、中身が違えば番号を足す）
pub fn unique_target(dir: &Path, name: &str, bytes: &[u8]) -> Result<Option<PathBuf>, String> {
    let (stem, ext) = match name.rsplit_once('.') {
        Some((a, e)) if !a.is_empty() => (a.to_owned(), format!(".{e}")),
        _ => (name.to_owned(), String::new()),
    };
    for n in 1..100 {
        let candidate = if n == 1 {
            name.to_owned()
        } else {
            format!("{stem}_{n}{ext}")
        };
        let path = dir.join(&candidate);
        match std::fs::read(&path) {
            Ok(existing) if existing == bytes => return Ok(None),
            Ok(_) => continue,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Some(path)),
            Err(_) => continue,
        }
    }
    Err("E_EXPORT_NAME".to_owned())
}

/// 選んだフォルダに1つ書く（pick_folder の後。上書きしない。同じ中身ならそのまま）
pub fn save_into<R: Runtime>(
    app: &AppHandle<R>,
    kind: ExportKind,
    name: &str,
    bytes: &[u8],
) -> Result<SaveOutcome, String> {
    let dir = app
        .try_state::<ChosenFolder>()
        .and_then(|c| c.0.lock().ok().and_then(|g| g.clone()))
        .ok_or_else(|| "E_EXPORT_NO_FOLDER".to_owned())?;
    match unique_target(&dir, name, bytes)? {
        Some(target) => write_checked(app, kind, &target, bytes, false),
        None => Ok(SaveOutcome {
            saved: true,
            file_name: Some(name.to_owned()),
            sync_folder: is_sync_folder(&dir),
            digest: Some(format!("sha256:{:x}", Sha256::digest(bytes))),
        }),
    }
}

fn write_checked<R: Runtime>(
    app: &AppHandle<R>,
    kind: ExportKind,
    target: &Path,
    bytes: &[u8],
    password: bool,
) -> Result<SaveOutcome, String> {
    if let Some(code) = forbidden_of(app).reason(target) {
        return Err(code.to_owned());
    }
    write_atomically(target, bytes).map_err(|_| "E_EXPORT_WRITE".to_owned())?;
    let digest = format!("sha256:{:x}", Sha256::digest(bytes));
    let sync_folder = is_sync_folder(target);
    if let Some(log) = app.try_state::<ExportLog>() {
        if let Ok(mut l) = log.0.lock() {
            l.push(ExportRecord {
                kind,
                at: now_secs(),
                digest: digest.clone(),
                sync_folder,
                password,
            });
        }
    }
    Ok(SaveOutcome {
        saved: true,
        file_name: target.file_name().map(|n| n.to_string_lossy().into_owned()),
        sync_folder,
        digest: Some(digest),
    })
}

/// 開く（ヒアリングシートの取り込み）: OS の開くダイアログで FP にファイルを選ばせ、中身を返す。大きすぎるものは読まない。
/// 開発のときだけ: 環境変数 FINANCIA_DEV_OPEN_FILE があれば、ダイアログを出さずにそのファイルを読む
pub async fn open_sheet<R: Runtime>(
    window: &WebviewWindow<R>,
    max_bytes: u64,
) -> Result<Option<Vec<u8>>, String> {
    open_book(
        window,
        max_bytes,
        "記入済みのヒアリングシートを選ぶ",
        "FINANCIA_DEV_OPEN_FILE",
    )
    .await
}

/// 開く（明細の確認シートの取り込み。0034 の9）。開発のときだけ: 環境変数 FINANCIA_DEV_OPEN_STATEMENT_SHEET のファイルを読む
pub async fn open_statement_sheet<R: Runtime>(
    window: &WebviewWindow<R>,
    max_bytes: u64,
) -> Result<Option<Vec<u8>>, String> {
    open_book(
        window,
        max_bytes,
        "お客さまが印を付けた確認シートを選ぶ",
        "FINANCIA_DEV_OPEN_STATEMENT_SHEET",
    )
    .await
}

/// 表計算のブックを選んで中身を返す（パス・ファイル名は返さない）
async fn open_book<R: Runtime>(
    window: &WebviewWindow<R>,
    max_bytes: u64,
    title: &str,
    dev_env: &str,
) -> Result<Option<Vec<u8>>, String> {
    let dev = if cfg!(debug_assertions) {
        std::env::var_os(dev_env)
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
    } else {
        None
    };
    let path = match dev {
        Some(p) => p,
        None => {
            // .xls・.ods なども選べるようにして、読む側で「.xlsx で保存し直してください」と案内する（0018 の6）
            let picked = rfd::AsyncFileDialog::new()
                .set_title(title)
                .add_filter(
                    "表計算のブック（.xlsx）",
                    &["xlsx", "xlsm", "xls", "ods", "numbers"],
                )
                .set_parent(window)
                .pick_file()
                .await;
            match picked {
                Some(h) => h.path().to_path_buf(),
                None => return Ok(None),
            }
        }
    };
    read_limited(&path, max_bytes).map(Some)
}

/// 明細を選ぶダイアログで、何枚かまとめて選べる写真・スクショの上限と、合わせた大きさの上限
pub const STATEMENT_MAX_FILES: usize = 30;
pub const STATEMENT_MAX_TOTAL_BYTES: u64 = 100 * 1024 * 1024;

/// 明細のファイルの拡張子（CSV・TSV・PDF と、写真・スクショ。HEIC は Mac だけ〔画面で描けて OS の文字認識が読む〕。0034 の段階3）
fn statement_extensions() -> &'static [&'static str] {
    if cfg!(target_os = "macos") {
        &[
            "csv", "tsv", "txt", "pdf", "png", "jpg", "jpeg", "heic", "heif",
        ]
    } else {
        &["csv", "tsv", "txt", "pdf", "png", "jpg", "jpeg"]
    }
}

/// 明細のファイル（CSV・TSV・PDF、明細の写真・スクショ。0034）を選んで中身を返す（何枚か選べる。選んだ順）。選ばなかったときは空。
/// パス・ファイル名は返さない。1つ 10MB・合わせて 100MB・30 まで。開発用のビルドだけ、環境変数 `FINANCIA_DEV_OPEN_STATEMENT` の
/// ファイル（`+` でつなぐと何枚か選んだことにする）をダイアログの代わりに読む
pub async fn open_statement<R: Runtime>(
    window: &WebviewWindow<R>,
    max_bytes: u64,
) -> Result<Vec<Vec<u8>>, String> {
    let dev = if cfg!(debug_assertions) {
        std::env::var("FINANCIA_DEV_OPEN_STATEMENT")
            .ok()
            .filter(|v| !v.is_empty())
            .map(|v| v.split('+').map(PathBuf::from).collect::<Vec<_>>())
    } else {
        None
    };
    let paths = match dev {
        Some(p) => p,
        None => {
            let picked = rfd::AsyncFileDialog::new()
                .set_title("明細のファイルを選ぶ（CSV・PDF・写真・スクショ）")
                .add_filter(
                    "明細（CSV・TSV・PDF・写真・スクショ）",
                    statement_extensions(),
                )
                .set_parent(window)
                .pick_files()
                .await;
            match picked {
                Some(list) => list.iter().map(|h| h.path().to_path_buf()).collect(),
                None => return Ok(Vec::new()),
            }
        }
    };
    if paths.len() > STATEMENT_MAX_FILES {
        return Err("E_IMPORT_TOO_MANY".to_owned());
    }
    let mut total = 0u64;
    let mut out = Vec::with_capacity(paths.len());
    for p in &paths {
        let b = read_limited(p, max_bytes)?;
        total += b.len() as u64;
        if total > STATEMENT_MAX_TOTAL_BYTES {
            return Err("E_IMPORT_TOO_LARGE".to_owned());
        }
        out.push(b);
    }
    Ok(out)
}

/// 事務所のロゴの画像（PNG・JPEG。0121）を選んで中身を返す。選ばなかったときは None。パス・ファイル名は返さない。
/// 開発用のビルドだけ、環境変数 `FINANCIA_DEV_OPEN_LOGO` のファイルをダイアログの代わりに読む
pub async fn open_logo<R: Runtime>(
    window: &WebviewWindow<R>,
    max_bytes: u64,
) -> Result<Option<Vec<u8>>, String> {
    let dev = if cfg!(debug_assertions) {
        std::env::var_os("FINANCIA_DEV_OPEN_LOGO")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
    } else {
        None
    };
    let path = match dev {
        Some(p) => p,
        None => {
            let picked = rfd::AsyncFileDialog::new()
                .set_title("事務所のロゴの画像を選ぶ（PNG・JPEG）")
                .add_filter("画像（PNG・JPEG）", &["png", "jpg", "jpeg"])
                .set_parent(window)
                .pick_file()
                .await;
            match picked {
                Some(h) => h.path().to_path_buf(),
                None => return Ok(None),
            }
        }
    };
    read_limited(&path, max_bytes).map(Some)
}

fn read_limited(path: &Path, max_bytes: u64) -> Result<Vec<u8>, String> {
    let meta = std::fs::metadata(path).map_err(|_| "E_IMPORT_READ".to_owned())?;
    if !meta.is_file() {
        return Err("E_IMPORT_READ".to_owned());
    }
    if meta.len() > max_bytes {
        return Err("E_IMPORT_TOO_LARGE".to_owned());
    }
    std::fs::read(path).map_err(|_| "E_IMPORT_READ".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saving_into_a_folder_never_overwrites() {
        let dir = std::env::temp_dir().join(format!("financia-export-into-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let name = "A0042_源泉徴収票_ご本人_20261108.jpg";
        // まだ無い名前はそのまま
        assert_eq!(
            unique_target(&dir, name, b"one").unwrap(),
            Some(dir.join(name))
        );
        std::fs::write(dir.join(name), b"one").unwrap();
        // 同じ中身ならもう書かない
        assert_eq!(unique_target(&dir, name, b"one").unwrap(), None);
        // 中身が違えば番号を足す（上書きしない）
        assert_eq!(
            unique_target(&dir, name, b"two").unwrap(),
            Some(dir.join("A0042_源泉徴収票_ご本人_20261108_2.jpg"))
        );
        std::fs::write(dir.join("A0042_源泉徴収票_ご本人_20261108_2.jpg"), b"two").unwrap();
        assert_eq!(unique_target(&dir, name, b"two").unwrap(), None);
        assert_eq!(
            unique_target(&dir, name, b"three").unwrap(),
            Some(dir.join("A0042_源泉徴収票_ご本人_20261108_3.jpg"))
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn forbidden_dirs_stop_the_export() {
        let base =
            std::env::temp_dir().join(format!("financia-export-test-{}", std::process::id()));
        let data = base.join("data");
        let custom = base.join("Documents").join(CUSTOM_DIR_NAME);
        std::fs::create_dir_all(data.join("sub")).unwrap();
        std::fs::create_dir_all(custom.join("sdk")).unwrap();
        let f = Forbidden {
            roots: vec![data.clone(), custom.clone()],
        };
        assert!(f.reason(&data.join("a.pdf")).is_some());
        assert!(f.reason(&data.join("sub").join("a.pdf")).is_some());
        assert!(
            f.reason(&custom.join("sdk").join("a.xlsx")).is_some(),
            "SDK フォルダはカスタム層の中"
        );
        assert!(
            f.reason(&custom.join("..").join(CUSTOM_DIR_NAME).join("b.pdf"))
                .is_some(),
            "..で回り込んでも止まる"
        );
        assert!(f
            .reason(&base.join("Documents").join(EXPORT_DIR_NAME).join("a.pdf"))
            .is_none());
        assert!(
            f.reason(&base.join("datafile.pdf")).is_none(),
            "名前が前方一致するだけのファイルは止めない"
        );
        std::fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn sync_folders_are_noticed() {
        assert!(is_sync_folder(Path::new(
            "/Users/a/Library/CloudStorage/Service-個人用/a.pdf"
        )));
        assert!(is_sync_folder(Path::new(
            "/Users/a/Library/Mobile Documents/com~apple~CloudDocs/a.pdf"
        )));
        assert!(!is_sync_folder(Path::new(
            "/Users/a/Documents/ファイナンシア書き出し/a.pdf"
        )));
        assert!(!is_sync_folder(Path::new(
            "/Users/a/Library/CloudStorageX/a.pdf"
        )));
    }

    #[test]
    fn onedrive_folders_are_noticed() {
        // Windows の OneDrive（環境変数の場所の下。大文字と小文字・区切りの違いは同じとみる）
        let roots = SyncRoots {
            roots: vec![PathBuf::from("C:\\Users\\a\\OneDrive - 会社")],
        };
        assert!(is_sync_folder_in(
            Path::new("C:\\Users\\a\\OneDrive - 会社\\Documents\\ファイナンシア書き出し\\a.pdf"),
            &roots
        ));
        assert!(is_sync_folder_in(
            Path::new("c:/users/a/onedrive - 会社/a.pdf"),
            &roots
        ));
        assert!(!is_sync_folder_in(
            Path::new("C:\\Users\\a\\OneDrive - 会社X\\a.pdf"),
            &roots
        ));
        assert!(!is_sync_folder_in(
            Path::new("C:\\Users\\a\\Documents\\ファイナンシア書き出し\\a.pdf"),
            &roots
        ));
        // 環境変数が無ければ、今までどおり Mac の場所だけ
        assert!(!is_sync_folder_in(
            Path::new("C:\\Users\\a\\OneDrive - 会社\\a.pdf"),
            &SyncRoots::default()
        ));
    }

    /// Dropbox（0280）: Mac のホームの直下の ~/Dropbox（古い置き方。~/Library/CloudStorage の外）と、Windows の既定の
    /// %USERPROFILE%\Dropbox・チームの「Dropbox (名前)」、info.json の path に書かれた場所（場所を変えた人）の下は同期フォルダ
    #[test]
    fn dropbox_folders_are_noticed() {
        let base = std::env::temp_dir().join(format!("financia-dropbox-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let home = base.join("home");
        std::fs::create_dir_all(home.join("Dropbox").join("書き出し")).unwrap();
        std::fs::create_dir_all(home.join("Dropbox (会社)")).unwrap();
        std::fs::create_dir_all(home.join("DropboxX")).unwrap();
        // 場所を変えた人の info.json（personal と business）
        let info = base.join("info.json");
        std::fs::write(
            &info,
            r#"{"personal":{"path":"/Volumes/外付け/Dropbox","host":1,"is_team":false},"business":{"path":"D:\\Dropbox (会社)","host":2}}"#,
        )
        .unwrap();
        let roots = SyncRoots {
            roots: dropbox_roots(&home, &[info.clone(), base.join("無い.json")]),
        };
        assert!(is_sync_folder_in(
            &home.join("Dropbox").join("書き出し").join("a.pdf"),
            &roots
        ));
        assert!(is_sync_folder_in(
            &home.join("Dropbox (会社)").join("a.pdf"),
            &roots
        ));
        assert!(is_sync_folder_in(
            Path::new("/Volumes/外付け/Dropbox/ファイナンシア/a.pdf"),
            &roots
        ));
        assert!(is_sync_folder_in(
            Path::new("D:\\Dropbox (会社)\\データ"),
            &roots
        ));
        assert!(!is_sync_folder_in(
            &home.join("DropboxX").join("a.pdf"),
            &roots
        ));
        assert!(!is_sync_folder_in(
            &home.join("Documents").join("a.pdf"),
            &roots
        ));
        // Windows の既定（%USERPROFILE%\Dropbox。info.json が読めなくても）
        let win = SyncRoots {
            roots: dropbox_roots(Path::new("C:\\Users\\a"), &[]),
        };
        assert!(is_sync_folder_in(
            Path::new("C:\\Users\\a\\Dropbox\\ファイナンシア"),
            &win
        ));
        assert!(!is_sync_folder_in(
            Path::new("C:\\Users\\a\\Documents\\ファイナンシア書き出し"),
            &win
        ));
        // 壊れた info.json は読み飛ばす
        std::fs::write(&info, "{").unwrap();
        assert_eq!(
            dropbox_roots(&base.join("空"), &[info]),
            vec![base.join("空").join("Dropbox")]
        );
        std::fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn documents_synced_by_icloud_drive_are_noticed() {
        let base = std::env::temp_dir().join(format!("financia-icloud-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        // 書類のフォルダが iCloud Drive の対象でない: 既定の保存先は同期フォルダでない
        let plain = base.join("plain");
        std::fs::create_dir_all(plain.join("Documents").join(EXPORT_DIR_NAME)).unwrap();
        assert_eq!(icloud_documents(&plain, &plain.join("Documents")), None);
        // iCloud Drive の書類の場所が在る（「デスクトップと書類」の同期）: 書類のフォルダの下は同期フォルダ
        let synced = base.join("synced");
        std::fs::create_dir_all(synced.join("Documents").join(EXPORT_DIR_NAME)).unwrap();
        std::fs::create_dir_all(
            synced.join("Library/Mobile Documents/com~apple~CloudDocs/Documents"),
        )
        .unwrap();
        let roots = SyncRoots {
            roots: icloud_documents(&synced, &synced.join("Documents"))
                .into_iter()
                .collect(),
        };
        assert!(is_sync_folder_in(
            &synced.join("Documents").join(EXPORT_DIR_NAME).join("a.pdf"),
            &roots
        ));
        assert!(!is_sync_folder_in(
            &synced.join("Desktop").join("a.pdf"),
            &roots
        ));
        // 書類のフォルダが iCloud Drive へのリンク: 辿った先で分かる
        #[cfg(unix)]
        {
            let linked = base.join("linked");
            let cloud = linked.join("Library/Mobile Documents/com~apple~CloudDocs/Documents");
            std::fs::create_dir_all(cloud.join(EXPORT_DIR_NAME)).unwrap();
            std::os::unix::fs::symlink(&cloud, linked.join("Documents")).unwrap();
            assert_eq!(
                icloud_documents(&linked, &linked.join("Documents")),
                Some(linked.join("Documents"))
            );
            assert!(is_sync_folder_in(
                &linked.join("Documents").join(EXPORT_DIR_NAME).join("a.pdf"),
                &SyncRoots::default()
            ));
        }
        std::fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn name_parts_cannot_be_paths() {
        assert!(safe_name_part("A0042", 16));
        assert!(!safe_name_part("../x", 16));
        assert!(!safe_name_part("a/b", 16));
        assert!(!safe_name_part("", 16));
        assert!(
            !safe_name_part("山田", 16),
            "名前らしい文字は既定の名前に入れない"
        );
        assert!(is_date("2026-10-18"));
        assert!(!is_date("2026/10/18"));
        assert!(!is_date("2026-10-1x"));
    }

    #[test]
    fn writes_atomically_and_reads_with_a_limit() {
        let dir = std::env::temp_dir().join(format!("financia-write-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("a.xlsx");
        write_atomically(&p, b"PK\x03\x04abc").unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), b"PK\x03\x04abc");
        assert!(!dir.join("a.xlsx.part").exists());
        assert_eq!(read_limited(&p, 100).unwrap().len(), 7);
        assert_eq!(read_limited(&p, 3).unwrap_err(), "E_IMPORT_TOO_LARGE");
        assert_eq!(read_limited(&dir, 100).unwrap_err(), "E_IMPORT_READ");
        std::fs::remove_dir_all(&dir).ok();
    }

    /// 差し替えに失敗したら、平文の書きかけ（`.part`）を保存先に残さない（0020「平文の出口は1つ」）
    #[test]
    fn a_failed_write_leaves_no_plaintext_part_file() {
        let dir = std::env::temp_dir().join(format!("financia-export-part-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        // 同じ名前のフォルダがあると名前の変更が失敗する（Windows では、ほかのアプリが開いているファイルへの上書きも同じ）
        let target = dir.join("A0042_全データ.json");
        std::fs::create_dir_all(&target).unwrap();
        let r = write_atomically(&target, b"{\"household\":\"plain\"}");
        let part = dir.join("A0042_全データ.json.part");
        let left = part.exists();
        std::fs::remove_dir_all(&dir).ok();
        assert!(r.is_err());
        assert!(!left, "平文の .part が残る");
    }
}
