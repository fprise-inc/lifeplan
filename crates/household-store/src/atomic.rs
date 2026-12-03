//! 一時ファイルに書いて差し替える保存（0011 の7・0013 の4）:
//!
//! 1. 同じフォルダに一時ファイル（`<ファイル名>.tmp-<乱数>`）を作り、全体を書く。
//! 2. 一時ファイルをディスクへ同期する（Rust 標準の `sync_all`。Mac では `F_FULLFSYNC` を使う）。
//! 3. 今のファイルを `<ファイル名>.prev` へ名前を変える（前の `.prev` は置き換わる）。
//! 4. 一時ファイルを今のファイルの名前へ変える（Windows は上書きありの移動）。
//! 5. フォルダをディスクへ同期する（できる OS のとき）。
//!
//! 起動時の片付け（[`recover`]）: 今のファイルが無く、完全な一時ファイルか `.prev` があれば、新しいほうを今のファイルに戻す。
//! 残った一時ファイルは、今のファイルが開けることを確かめてから片付ける。
//!
//! 書けなかったとき（ディスクが一杯など、強制終了でない失敗）は、その場で書きかけの一時ファイルを消し、今のファイルをそのまま残す
//! （書きかけの写しを次の起動まで残さない。暗号化したままでも、空きを食い、完全削除の後に古い鍵置き場の写しが残る元になるため）。
//!
//! Windows では、ウイルス対策・同期ソフト・検索の索引がファイルを一瞬つかんでいると名前の変更が断られる（共有違反・アクセス拒否）。
//! 3・4 の名前の変更は、その断りのときだけ短い間隔で数回やり直す（0273。ほかの OS・ほかの失敗はやり直さない）。

use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use crate::crypto;

/// 試験用: 保存の各段階で止める（強制終了の代わり）
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum FailPoint {
    #[default]
    None,
    /// 一時ファイルの途中まで書いたところ
    DuringTempWrite,
    /// 一時ファイルを書いて同期した直後（差し替えの前）
    AfterTempWritten,
    /// 今のファイルを .prev に移した直後（一時ファイルを今の名前にする前）
    AfterCurrentMoved,
    /// 一時ファイルを今の名前にした直後
    AfterReplaced,
    /// 一時ファイルの途中でディスクが一杯になった（強制終了ではなく、書けなかったことが返る）
    DiskFull,
}

fn interrupted() -> io::Error {
    io::Error::new(io::ErrorKind::Interrupted, "試験用の停止")
}

fn disk_full() -> io::Error {
    io::Error::new(io::ErrorKind::StorageFull, "試験用: ディスクが一杯")
}

/// 一時ファイルを作って全体を書き、ディスクへ同期する。強制終了の代わりの停止（[`FailPoint::DuringTempWrite`]）のほかで
/// 書けなかったときは、書きかけの一時ファイルを消してから失敗を返す
fn write_temp(tmp: &Path, bytes: &[u8], fail: FailPoint) -> io::Result<()> {
    let r = (|| {
        let mut f = File::create(tmp)?;
        match fail {
            FailPoint::DuringTempWrite => {
                f.write_all(&bytes[..bytes.len() / 2])?;
                return Err(interrupted());
            }
            FailPoint::DiskFull => {
                f.write_all(&bytes[..bytes.len() / 2])?;
                return Err(disk_full());
            }
            _ => {}
        }
        f.write_all(bytes)?;
        f.sync_all()
    })();
    if r.is_err() && fail != FailPoint::DuringTempWrite {
        let _ = fs::remove_file(tmp);
    }
    r
}

pub fn prev_path(path: &Path) -> PathBuf {
    with_suffix(path, ".prev")
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut s = path.as_os_str().to_owned();
    s.push(suffix);
    PathBuf::from(s)
}

/// 残った一時ファイル（`<ファイル名>.tmp-*`）
pub fn temp_files(path: &Path) -> Vec<PathBuf> {
    let (Some(dir), Some(name)) = (path.parent(), path.file_name()) else {
        return vec![];
    };
    let prefix = format!("{}.tmp-", name.to_string_lossy());
    let mut out: Vec<PathBuf> = fs::read_dir(dir)
        .map(|rd| {
            rd.filter_map(|e| e.ok())
                .filter(|e| e.file_name().to_string_lossy().starts_with(&prefix))
                .map(|e| e.path())
                .collect()
        })
        .unwrap_or_default();
    out.sort();
    out
}

/// 名前の変更をやり直す間隔（ミリ秒。合わせて約1.5秒まで待つ。0273）
const RENAME_RETRY_MS: [u64; 5] = [50, 100, 200, 400, 800];

/// ほかのプログラムが一瞬つかんでいるための断りか（Windows の共有違反・ロック違反・アクセス拒否）。ほかの OS では無い
fn held_by_another(e: &io::Error) -> bool {
    #[cfg(windows)]
    {
        // ERROR_ACCESS_DENIED (5)・ERROR_SHARING_VIOLATION (32)・ERROR_LOCK_VIOLATION (33)
        matches!(e.raw_os_error(), Some(5 | 32 | 33))
    }
    #[cfg(not(windows))]
    {
        let _ = e;
        false
    }
}

/// `op` を試し、`again` が真の失敗のときだけ `delays` の間隔でやり直す（最後の失敗を返す）
fn with_retry<T>(
    mut op: impl FnMut() -> io::Result<T>,
    again: impl Fn(&io::Error) -> bool,
    delays: &[u64],
) -> io::Result<T> {
    let mut waits = delays.iter();
    loop {
        match op() {
            Ok(v) => return Ok(v),
            Err(e) if again(&e) => match waits.next() {
                Some(ms) => std::thread::sleep(std::time::Duration::from_millis(*ms)),
                None => return Err(e),
            },
            Err(e) => return Err(e),
        }
    }
}

/// 名前を変える（Windows で、ほかのプログラムが一瞬つかんでいるときはやり直す）
fn rename(from: &Path, to: &Path) -> io::Result<()> {
    with_retry(|| fs::rename(from, to), held_by_another, &RENAME_RETRY_MS)
}

fn sync_dir(dir: &Path) {
    // Windows はフォルダの同期が無い（0013 の4）
    #[cfg(unix)]
    if let Ok(d) = File::open(dir) {
        let _ = d.sync_all();
    }
    #[cfg(not(unix))]
    let _ = dir;
}

/// 差し替えて保存する。直前の世代を `.prev` に1つ残す
pub fn replace(path: &Path, bytes: &[u8], fail: FailPoint) -> io::Result<()> {
    replace_as(path, bytes, fail, None)
}

/// 共有フォルダ（事務所の共有・1人で複数の PC の同期フォルダ）の一時ファイルに付ける、書いた PC の印（0279 の1）。
/// PC の ID（UUID）の先頭の12文字。一時ファイルの名前は `<ファイル名>.tmp-<印>-<乱数>` になる
pub fn temp_tag(device_id: &str) -> String {
    let hex: String = device_id
        .chars()
        .filter(char::is_ascii_hexdigit)
        .take(12)
        .collect();
    format!("d{}", hex.to_ascii_lowercase())
}

/// 差し替えて保存する（[`replace`] と同じ）。`tag` があれば、一時ファイルの名前に書いた PC の印を入れる（[`temp_tag`]。共有フォルダに書くとき）
pub fn replace_as(path: &Path, bytes: &[u8], fail: FailPoint, tag: Option<&str>) -> io::Result<()> {
    let dir = path
        .parent()
        .ok_or_else(|| io::Error::other("フォルダが無い"))?;
    fs::create_dir_all(dir)?;
    let mut r = [0u8; 6];
    crypto::fill_random(&mut r);
    let tmp = with_suffix(
        path,
        &match tag {
            Some(t) => format!(".tmp-{t}-{}", crypto::hex_encode(&r)),
            None => format!(".tmp-{}", crypto::hex_encode(&r)),
        },
    );
    write_temp(&tmp, bytes, fail)?;
    if fail == FailPoint::AfterTempWritten {
        return Err(interrupted());
    }
    if path.exists() {
        if let Err(e) = rename(path, &prev_path(path)) {
            // 今のファイルはそのまま。書いた一時ファイルは使わないので消す
            let _ = fs::remove_file(&tmp);
            return Err(e);
        }
    }
    if fail == FailPoint::AfterCurrentMoved {
        return Err(interrupted());
    }
    if let Err(e) = rename(&tmp, path) {
        // 今のファイルを .prev から戻せたら、一時ファイルを消す（戻せなければ、起動時の片付けが一時ファイルか .prev から戻す）
        if !path.exists() && rename(&prev_path(path), path).is_ok() {
            let _ = fs::remove_file(&tmp);
        }
        return Err(e);
    }
    sync_dir(dir);
    if fail == FailPoint::AfterReplaced {
        return Err(interrupted());
    }
    Ok(())
}

/// 差し替えて保存する（直前の世代を残さない）。共有フォルダの、すぐ書き直す小さなファイル（世帯の札・開いている印。0023）に使う
pub fn replace_no_prev(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let dir = path
        .parent()
        .ok_or_else(|| io::Error::other("フォルダが無い"))?;
    fs::create_dir_all(dir)?;
    let mut r = [0u8; 6];
    crypto::fill_random(&mut r);
    let tmp = with_suffix(path, &format!(".tmp-{}", crypto::hex_encode(&r)));
    write_temp(&tmp, bytes, FailPoint::None)?;
    if let Err(e) = rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }
    sync_dir(dir);
    Ok(())
}

/// 片付けの結果
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Recovered {
    /// 何もしなかった（今のファイルがある・どれも無い）
    Nothing,
    /// 今のファイルが無かったので、一時ファイルか .prev から戻した
    Restored,
}

/// 共有フォルダの起動時の片付けで、ほかの PC が今まさに書いているかもしれない一時ファイルとみなす新しさ（0279 の1）
pub const SHARED_TEMP_SETTLE: std::time::Duration = std::time::Duration::from_secs(10 * 60);

/// 共有フォルダ（事務所の共有・1人で複数の PC の同期フォルダ）の起動時の片付け（0279 の1）。[`recover`] と同じだが、
/// ほかの PC の一時ファイル（名前に `mine` の印が無い）で、最後に書いてから `settle` より新しいものがあるときは何もしない
/// （ほかの PC が今まさに差し替えている途中かもしれない。今のファイルが無いのも、その PC の差し替えの途中の一瞬かもしれない）。
/// この PC の一時ファイルは、起動した時点で書いている途中ではない（同じデータフォルダを開けるのは1つのアプリだけ。0273）
pub fn recover_shared(
    path: &Path,
    generation: impl Fn(&[u8]) -> Option<u64>,
    mine: &str,
    settle: std::time::Duration,
) -> io::Result<Recovered> {
    let own = format!(".tmp-{mine}-");
    let busy = temp_files(path).iter().any(|t| {
        let name = t.file_name().map(|n| n.to_string_lossy().into_owned());
        if name.is_some_and(|n| n.contains(&own)) {
            return false;
        }
        fs::metadata(t)
            .and_then(|m| m.modified())
            .ok()
            .and_then(|at| at.elapsed().ok())
            .is_none_or(|age| age < settle)
    });
    if busy {
        return Ok(Recovered::Nothing);
    }
    recover(path, generation)
}

/// 起動時の片付け。`generation` は、ファイルが完全な形で開ければ世代番号を返す（開けなければ None）
pub fn recover(path: &Path, generation: impl Fn(&[u8]) -> Option<u64>) -> io::Result<Recovered> {
    let temps = temp_files(path);
    let prev = prev_path(path);
    let mut result = Recovered::Nothing;
    if !path.exists() {
        let mut best: Option<(u64, PathBuf)> = None;
        for c in temps.iter().chain(std::iter::once(&prev)) {
            let Ok(bytes) = fs::read(c) else { continue };
            if let Some(g) = generation(&bytes) {
                if best.as_ref().is_none_or(|(bg, _)| g > *bg) {
                    best = Some((g, c.clone()));
                }
            }
        }
        if let Some((_, from)) = best {
            if from == prev {
                // .prev は残したまま、写しを今のファイルにする（直前の世代を失わない）
                let bytes = fs::read(&prev)?;
                replace(path, &bytes, FailPoint::None)?;
                // replace が今のファイルを .prev にしないよう、今のファイルが無い状態で呼んでいる
            } else {
                rename(&from, path)?;
                if let Some(dir) = path.parent() {
                    sync_dir(dir);
                }
            }
            result = Recovered::Restored;
        }
    }
    // 今のファイルが開けるときだけ、残った一時ファイルを片付ける
    if fs::read(path).ok().and_then(|b| generation(&b)).is_some() {
        for t in temp_files(path) {
            let _ = fs::remove_file(t);
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gen_of(b: &[u8]) -> Option<u64> {
        // 試験の形式: "G<世代>:<中身>;"（最後の ; が無ければ不完全）
        let s = std::str::from_utf8(b).ok()?;
        let s = s.strip_suffix(';')?;
        s.strip_prefix('G')?.split(':').next()?.parse().ok()
    }

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("hs-atomic-{name}-{}", crypto::new_uuid()));
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn replace_keeps_the_previous_generation() {
        let d = dir("prev");
        let p = d.join("a.lphf");
        replace(&p, b"G1:a;", FailPoint::None).unwrap();
        replace(&p, b"G2:b;", FailPoint::None).unwrap();
        assert_eq!(fs::read(&p).unwrap(), b"G2:b;");
        assert_eq!(fs::read(prev_path(&p)).unwrap(), b"G1:a;");
        assert!(temp_files(&p).is_empty());
        fs::remove_dir_all(&d).ok();
    }

    #[test]
    fn every_failure_point_leaves_a_complete_generation() {
        for fp in [
            FailPoint::DuringTempWrite,
            FailPoint::AfterTempWritten,
            FailPoint::AfterCurrentMoved,
            FailPoint::AfterReplaced,
        ] {
            let d = dir("fail");
            let p = d.join("a.lphf");
            replace(&p, b"G1:old;", FailPoint::None).unwrap();
            assert!(replace(&p, b"G2:new;", fp).is_err());
            recover(&p, gen_of).unwrap();
            let now = fs::read(&p).unwrap();
            let g = gen_of(&now).expect("完全な形で残る");
            match fp {
                FailPoint::DuringTempWrite | FailPoint::AfterTempWritten => {
                    assert_eq!(g, 1, "{fp:?}: 前の世代のまま")
                }
                // 今のファイルが無い状態では、完全な一時ファイル（新しい世代）を戻す
                FailPoint::AfterCurrentMoved => assert_eq!(g, 2, "{fp:?}"),
                FailPoint::AfterReplaced => assert_eq!(g, 2, "{fp:?}"),
                FailPoint::None | FailPoint::DiskFull => unreachable!(),
            }
            assert!(temp_files(&p).is_empty(), "{fp:?}: 一時ファイルは片付く");
            fs::remove_dir_all(&d).ok();
        }
    }

    #[test]
    fn a_full_disk_leaves_the_current_file_and_no_partial_copy() {
        let d = dir("full");
        let p = d.join("a.lphf");
        replace(&p, b"G1:old;", FailPoint::None).unwrap();
        replace(&p, b"G2:mid;", FailPoint::None).unwrap();
        let e = replace(&p, b"G3:new;", FailPoint::DiskFull).unwrap_err();
        assert_eq!(e.kind(), io::ErrorKind::StorageFull);
        // 今のファイルも直前の世代もそのまま。書きかけの一時ファイルは、起動し直す前から残らない
        assert_eq!(fs::read(&p).unwrap(), b"G2:mid;");
        assert_eq!(fs::read(prev_path(&p)).unwrap(), b"G1:old;");
        assert!(temp_files(&p).is_empty());
        // 空きができたら、ふつうに保存できる
        replace(&p, b"G3:new;", FailPoint::None).unwrap();
        assert_eq!(fs::read(&p).unwrap(), b"G3:new;");
        fs::remove_dir_all(&d).ok();
    }

    #[test]
    fn falls_back_to_prev_when_temp_is_broken() {
        let d = dir("broken");
        let p = d.join("a.lphf");
        replace(&p, b"G1:old;", FailPoint::None).unwrap();
        replace(&p, b"G2:new;", FailPoint::None).unwrap();
        // 今のファイルが消え、壊れた一時ファイルだけがある
        fs::remove_file(&p).unwrap();
        fs::write(with_suffix(&p, ".tmp-0000"), b"G3:half").unwrap();
        assert_eq!(recover(&p, gen_of).unwrap(), Recovered::Restored);
        assert_eq!(fs::read(&p).unwrap(), b"G1:old;");
        assert_eq!(
            fs::read(prev_path(&p)).unwrap(),
            b"G1:old;",
            "直前の世代は残る"
        );
        fs::remove_dir_all(&d).ok();
    }

    #[test]
    fn a_briefly_held_file_is_tried_again() {
        // Windows でウイルス対策・同期ソフトが一瞬つかんだ代わり: 2回断られ、3回目で通る
        let held = || io::Error::new(io::ErrorKind::PermissionDenied, "つかまれている");
        let mut n = 0;
        let r = with_retry(
            || {
                n += 1;
                if n < 3 {
                    Err(held())
                } else {
                    Ok(n)
                }
            },
            |e| e.kind() == io::ErrorKind::PermissionDenied,
            &[1, 1, 1],
        );
        assert_eq!(r.unwrap(), 3);
        // ずっとつかまれていれば、決めた回数だけやり直して失敗を返す
        let mut n = 0;
        let r: io::Result<()> = with_retry(
            || {
                n += 1;
                Err(held())
            },
            |e| e.kind() == io::ErrorKind::PermissionDenied,
            &[1, 1],
        );
        assert!(r.is_err());
        assert_eq!(n, 3);
        // ほかの失敗（ファイルが無いなど）はやり直さない
        let mut n = 0;
        let r: io::Result<()> = with_retry(
            || {
                n += 1;
                Err(io::Error::from(io::ErrorKind::NotFound))
            },
            |e| e.kind() == io::ErrorKind::PermissionDenied,
            &[1, 1],
        );
        assert!(r.is_err());
        assert_eq!(n, 1);
    }

    #[test]
    #[cfg(windows)]
    fn windows_sharing_violations_count_as_briefly_held() {
        assert!(held_by_another(&io::Error::from_raw_os_error(32)));
        assert!(held_by_another(&io::Error::from_raw_os_error(5)));
        assert!(!held_by_another(&io::Error::from_raw_os_error(2)));
    }

    #[test]
    fn nothing_to_do_when_current_is_fine() {
        let d = dir("fine");
        let p = d.join("a.lphf");
        replace(&p, b"G1:a;", FailPoint::None).unwrap();
        assert_eq!(recover(&p, gen_of).unwrap(), Recovered::Nothing);
        assert_eq!(
            recover(&d.join("none.lphf"), gen_of).unwrap(),
            Recovered::Nothing
        );
        fs::remove_dir_all(&d).ok();
    }
}
