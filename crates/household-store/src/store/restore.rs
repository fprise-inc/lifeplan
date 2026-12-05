//! 事務所データを毎日のバックアップ（毎日の写し）から戻す（0279 の2）。
//!
//! - 戻せる写し: 毎日の写し（`backups/<日付>/office.lpod`）・戻す前に残した写し（`backups/before-restore/<日時>.lpod`）・
//!   今の事務所データが読めないときだけ直前の保存（`office.lpod.prev`）。どれも、この PC の親鍵で開けて、このアプリより新しい版でないものだけ戻せる。
//! - 戻す前に、今の事務所データ（壊れていても）をそのまま `backups/before-restore/` に残す（30日。戻した後に「戻す前の状態」へ戻せる）。
//! - 世帯ファイルは戻さない（今のまま）。写しの後に作った世帯は、起動時の一覧の作り直しで世帯ファイルから一覧に戻る。
//!   写しの後に完全削除した世帯（鍵も世帯ファイルも無い）は、一覧に戻さない。
//! - 今の事務所データが読めるときは、設定でない記録（保存先〔共有の設定〕・復元キーの保管の記録・削除の記録・次の番号・最後に開いた世帯・
//!   まだ世帯に入っていない Web のヒアリングの依頼）は今の値を残し、設定（事務所の既定値・区分・AI 接続の設定・見た目・機能を有効にするコード・
//!   明細の取り込みで覚えた辞書）だけを写しの時点に戻す。読めないときは写しをそのまま使う。
//! - 画面にはパスを渡さない（写しは名前〔日付・`before-<日時>`・`previous`〕で指す）。

use super::*;

/// 戻す前に残した写しの置き場（`backups/` の中。名前が日付でないので、毎日の写しの世代には数えない）
const BEFORE_RESTORE_DIR: &str = "before-restore";
/// 直前の保存を指す名前
const PREVIOUS_ID: &str = "previous";

/// 事務所データの写しの1つ（画面に返す。パスは入れない）
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficeBackup {
    /// 写しを指す名前（毎日の写しは日付 `YYYY-MM-DD`、戻す前に残した写しは `before-<日時>`、直前の保存は `previous`）
    pub id: String,
    /// `daily`（毎日の写し）／`beforeRestore`（戻す前に残した写し）／`previous`（直前の保存。今が読めないときだけ）
    pub kind: String,
    /// 写しの日（`YYYY-MM-DD`）か日時（ISO 8601）
    pub at: String,
    /// 戻せるか（この PC の鍵で開けて、このアプリより新しい版でない）
    pub usable: bool,
    /// 写しの世帯の一覧の件数（見本を含む）。共有フォルダ・同期フォルダを使っていた写しは null（世帯の一覧は共有フォルダにある）
    pub households: Option<usize>,
}

/// 戻す前の確認画面の材料
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficeBackupPreview {
    pub backup: OfficeBackup,
    /// 今の事務所データを読めるか（読めなければ、何が変わるかの比較はできない）
    pub current_readable: bool,
    /// 写しの後に作った世帯の数（世帯ファイルから一覧に戻す）
    pub households_added: usize,
    /// 写しの一覧にあるが、その後に完全削除した世帯の数（一覧に戻さない）
    pub households_deleted: usize,
    /// 写しの時点に戻る設定（今と違うものだけ。今を読めないときは空）: `defaults`・`categories`・`aiConnector`・`branding`・`illustrations`・
    /// `featureCodes`・`statement`
    pub reverted: Vec<String>,
}

/// 写しの時点に戻す設定（事務所データの欄 → 画面の符号）
const SETTING_FIELDS: &[(&str, &str)] = &[
    ("defaults", "defaults"),
    ("aiConnector", "aiConnector"),
    ("branding", "branding"),
    ("illustrations", "illustrations"),
    ("featureCodes", "featureCodes"),
    ("statement", "statement"),
];

/// 今の事務所データが読めるときに今の値を残す欄（設定でない記録）
const KEPT_FIELDS: &[&str] = &["sharing", "recovery", "lastOpened", "hearingRequests"];

/// 写しの中身
struct Copy {
    backup: OfficeBackup,
    /// 暗号を外した本文と形式の版（開けたときだけ）
    body: Option<(Value, String)>,
}

/// `YYYY-MM-DDTHH:MM:SSZ` → ファイルの名前に使える `YYYY-MM-DDTHHMMSSZ`
fn stamp_of(iso: &str) -> String {
    iso.replace(':', "")
}

/// `YYYY-MM-DDTHHMMSSZ` → `YYYY-MM-DDTHH:MM:SSZ`（形が違えば None）
fn iso_of_stamp(stamp: &str) -> Option<String> {
    let b = stamp.as_bytes();
    if b.len() != 18
        || b[10] != b'T'
        || b[17] != b'Z'
        || !stamp[11..17].bytes().all(|c| c.is_ascii_digit())
    {
        return None;
    }
    let iso = format!("{}:{}:{}Z", &stamp[..13], &stamp[13..15], &stamp[15..17]);
    parse_iso(&iso).map(|_| iso)
}

fn is_local(body: &Value) -> bool {
    !body
        .get("sharing")
        .and_then(|x| x.get("state"))
        .and_then(Value::as_str)
        .is_some_and(|st| st == "member" || st == "pending")
}

fn household_ids_of(body: &Value) -> Vec<String> {
    body.get("households")
        .and_then(Value::as_object)
        .map(|m| m.keys().cloned().collect())
        .unwrap_or_default()
}

impl Store {
    /// 事務所の ID と、この PC の親鍵（事務所データが読めないときも使う。親鍵が無ければ復元キーが要る）
    fn office_key(&self) -> Result<(String, Key), StoreError> {
        let office_id = match read_json::<OfficeFile>(&self.root.join(OFFICE_FILE))? {
            Some(o) if crypto::is_uuid(&o.office_id) => o.office_id,
            _ => return Err(StoreError::NO_BACKUP),
        };
        let master = self
            .master_of(&office_id)?
            .ok_or(StoreError::NEEDS_RECOVERY)?;
        Ok((office_id, master))
    }

    fn before_restore_dir(&self) -> PathBuf {
        self.root.join(BACKUPS_DIR).join(BEFORE_RESTORE_DIR)
    }

    /// 事務所データの写しのファイル（毎日の写しと、戻す前に残した写し）。明細の辞書の書き直し（完全削除）もこれを見る
    pub(super) fn office_copy_files(&self) -> Vec<PathBuf> {
        let mut v: Vec<PathBuf> = backup_dirs(&self.root.join(BACKUPS_DIR))
            .into_iter()
            .map(|d| d.join(OFFICE_DATA_FILE))
            .filter(|p| p.is_file())
            .collect();
        v.extend(self.before_restore_files().into_iter().map(|(_, p)| p));
        v
    }

    /// 戻す前に残した写し（名前の日時と場所。古い順）
    fn before_restore_files(&self) -> Vec<(String, PathBuf)> {
        let mut v: Vec<(String, PathBuf)> = fs::read_dir(self.before_restore_dir())
            .map(|rd| {
                rd.filter_map(|e| e.ok())
                    .filter_map(|e| {
                        let name = e.file_name().to_string_lossy().into_owned();
                        let stamp = name.strip_suffix(".lpod")?;
                        iso_of_stamp(stamp).map(|_| (stamp.to_owned(), e.path()))
                    })
                    .collect()
            })
            .unwrap_or_default();
        v.sort();
        v
    }

    /// 戻す前に残した写しのうち、30日より前のものを消す（毎日のバックアップのときに呼ぶ）
    pub(super) fn prune_before_restore(&self, today_days: i64) {
        for (stamp, p) in self.before_restore_files() {
            if parse_date(&stamp[..10]).is_some_and(|d| today_days - d >= KEY_BACKUP_DAYS) {
                let _ = fs::remove_file(p);
            }
        }
    }

    /// 写しを読む（開けなくても中身のバイト列は返す）
    fn read_copy(
        &self,
        id: &str,
        kind: &str,
        at: String,
        path: &Path,
        master: &Key,
    ) -> Option<Copy> {
        let bytes = fs::read(path).ok()?;
        let body = open_office_raw(&bytes, master)
            .ok()
            .and_then(|(b, v)| serde_json::from_slice::<Value>(&b).ok().map(|x| (x, v)));
        let usable = body
            .as_ref()
            .is_some_and(|(_, v)| !office_version_too_new(v));
        let households = body
            .as_ref()
            .filter(|(b, _)| is_local(b))
            .map(|(b, _)| household_ids_of(b).len());
        Some(Copy {
            backup: OfficeBackup {
                id: id.to_owned(),
                kind: kind.to_owned(),
                at,
                usable,
                households,
            },
            body,
        })
    }

    /// 今の事務所データ（開ければ本文と版）
    fn current_office(&self, master: &Key) -> Option<(Value, String)> {
        let b = fs::read(self.office_data_path()).ok()?;
        let (body, v) = open_office_raw(&b, master).ok()?;
        serde_json::from_slice::<Value>(&body).ok().map(|x| (x, v))
    }

    /// 名前で写しを1つ読む
    fn copy_by_id(
        &self,
        id: &str,
        master: &Key,
        current_readable: bool,
    ) -> Result<Copy, StoreError> {
        let found = if id == PREVIOUS_ID {
            let p = atomic::prev_path(&self.office_data_path());
            let at = fs::metadata(&p)
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| iso_of(d.as_secs() as i64))
                .unwrap_or_default();
            (!current_readable)
                .then(|| self.read_copy(id, "previous", at, &p, master))
                .flatten()
        } else if let Some(stamp) = id.strip_prefix("before-") {
            iso_of_stamp(stamp).and_then(|iso| {
                let p = self.before_restore_dir().join(format!("{stamp}.lpod"));
                self.read_copy(id, "beforeRestore", iso, &p, master)
            })
        } else if parse_date(id).is_some() {
            let p = self.root.join(BACKUPS_DIR).join(id).join(OFFICE_DATA_FILE);
            self.read_copy(id, "daily", id.to_owned(), &p, master)
        } else {
            None
        };
        found.ok_or(StoreError::NO_BACKUP)
    }

    /// 事務所データの写しの一覧（新しい順。0279 の2）。事務所データが読めないとき（起動できないとき）も使える
    pub fn office_backups(&self) -> Result<Vec<OfficeBackup>, StoreError> {
        let _g = self.lock();
        let (_, master) = self.office_key()?;
        let current_readable = self.current_office(&master).is_some();
        let mut out: Vec<OfficeBackup> = vec![];
        if !current_readable {
            if let Ok(c) = self.copy_by_id(PREVIOUS_ID, &master, false) {
                out.push(c.backup);
            }
        }
        let mut rest: Vec<OfficeBackup> = vec![];
        for d in backup_dirs(&self.root.join(BACKUPS_DIR)) {
            let id = d
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            if let Some(c) =
                self.read_copy(&id, "daily", id.clone(), &d.join(OFFICE_DATA_FILE), &master)
            {
                rest.push(c.backup);
            }
        }
        for (stamp, p) in self.before_restore_files() {
            if let Some(iso) = iso_of_stamp(&stamp) {
                if let Some(c) = self.read_copy(
                    &format!("before-{stamp}"),
                    "beforeRestore",
                    iso,
                    &p,
                    &master,
                ) {
                    rest.push(c.backup);
                }
            }
        }
        rest.sort_by(|a, b| b.at.cmp(&a.at));
        out.extend(rest);
        Ok(out)
    }

    /// 写しの中の世帯のうち、今の鍵置き場に鍵があるか世帯ファイルがあるもの（鍵置き場が読めなければ None）と、
    /// 写しの後に作った世帯（鍵と世帯ファイルがあり、写しの一覧に無い）
    fn household_changes(&self, copy: &Value, master: &Key) -> Option<(Vec<String>, usize)> {
        let vault = fs::read(self.vault_path())
            .ok()
            .and_then(|b| Vault::decode(&b, master).ok())?;
        let files: std::collections::HashSet<String> = self.household_files().into_iter().collect();
        let listed = household_ids_of(copy);
        let gone: Vec<String> = listed
            .iter()
            .filter(|id| !vault.contains(id) && !files.contains(*id))
            .cloned()
            .collect();
        let added = files
            .iter()
            .filter(|id| vault.contains(id) && !listed.contains(id))
            .count();
        Some((gone, added))
    }

    /// 写しから戻す前の確認画面の材料（何が戻り、何が失われるか。0279 の2）
    pub fn office_backup_preview(&self, id: &str) -> Result<OfficeBackupPreview, StoreError> {
        let _g = self.lock();
        let (_, master) = self.office_key()?;
        let current = self.current_office(&master);
        let copy = self.copy_by_id(id, &master, current.is_some())?;
        let Some((body, _)) = copy.body.as_ref().filter(|_| copy.backup.usable) else {
            return Err(StoreError::NO_BACKUP);
        };
        let local = is_local(body) && current.as_ref().is_none_or(|(c, _)| is_local(c));
        let (deleted, added) = if local {
            self.household_changes(body, &master)
                .map(|(g, a)| (g.len(), a))
                .unwrap_or((0, 0))
        } else {
            (0, 0)
        };
        let mut reverted = vec![];
        if let Some((cur, _)) = &current {
            let cats = |v: &Value| {
                (
                    v.pointer("/numbering/categories").cloned(),
                    v.pointer("/numbering/decided").cloned(),
                    // 通し番号の振り方（0284。欄が無ければ区分をまたいで1本）
                    v.pointer("/numbering/serialMode")
                        .and_then(Value::as_str)
                        .unwrap_or("shared")
                        .to_owned(),
                )
            };
            if cats(cur) != cats(body) {
                reverted.push("categories".to_owned());
            }
            for (field, code) in SETTING_FIELDS {
                if cur.get(field) != body.get(field) {
                    reverted.push((*code).to_owned());
                }
            }
        }
        Ok(OfficeBackupPreview {
            backup: copy.backup,
            current_readable: current.is_some(),
            households_added: added,
            households_deleted: deleted,
            reverted,
        })
    }

    /// 事務所データを写しから戻す（0279 の2）。戻す前に今の事務所データを `backups/before-restore/` に残す。世帯ファイルは戻さない。
    /// 戻した後は事務所データを開き直す（写しの後に作った世帯は一覧に戻り、完全削除した世帯は一覧から外す）
    pub fn restore_office_backup(&self, id: &str) -> Result<Status, StoreError> {
        let mut g = self.lock();
        let (office_id, master) = self.office_key()?;
        let current = self.current_office(&master);
        if current
            .as_ref()
            .is_some_and(|(_, v)| office_version_too_new(v))
        {
            // このアプリより新しい版の事務所データは書かない（0222）
            return Err(StoreError::OFFICE_DATA_TOO_NEW);
        }
        let copy = self.copy_by_id(id, &master, current.is_some())?;
        if !copy.backup.usable {
            return Err(match &copy.body {
                Some(_) => StoreError::OFFICE_DATA_TOO_NEW,
                None => StoreError::NO_BACKUP,
            });
        }
        let Some((mut body, version)) = copy.body else {
            return Err(StoreError::NO_BACKUP);
        };
        // 1. 今の事務所データを、そのまま残す（壊れていても）
        if let Ok(now_bytes) = fs::read(self.office_data_path()) {
            // 同じ秒にもう残していれば、前の写しを置き換えずに次の秒の名前にする
            let mut at = self.now();
            let path = loop {
                let p = self
                    .before_restore_dir()
                    .join(format!("{}.lpod", stamp_of(&iso_of(at))));
                if !p.exists() {
                    break p;
                }
                at += 1;
            };
            atomic::replace_no_prev(&path, &now_bytes)?;
        }
        // 2. 今が読めるときは、設定でない記録を今の値のまま残す
        if let (Some((cur, _)), Some(m)) = (&current, body.as_object_mut()) {
            for f in KEPT_FIELDS {
                match cur.get(*f) {
                    Some(v) => {
                        m.insert((*f).to_owned(), v.clone());
                    }
                    None => {
                        m.remove(*f);
                    }
                }
            }
            // 削除の記録は合わせる（写しの後に消した世帯の記録を残す）
            let mut dels: Vec<Value> = m
                .get("deletions")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            for d in cur
                .get("deletions")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
            {
                if !dels
                    .iter()
                    .any(|x| x.get("householdId") == d.get("householdId"))
                {
                    dels.push(d.clone());
                }
            }
            m.insert("deletions".into(), Value::Array(dels));
            // 次の番号は大きい方（同じ番号を2回使わない）
            let mine = m
                .get("numbering")
                .and_then(|n| n.get("nextSerial"))
                .and_then(Value::as_u64);
            let next = mine.max(cur.pointer("/numbering/nextSerial").and_then(Value::as_u64));
            if let (Some(n), Some(next)) =
                (m.get_mut("numbering").and_then(Value::as_object_mut), next)
            {
                n.insert("nextSerial".into(), next.into());
            }
            // 区分ごとの次の番号も、区分ごとに大きい方（0284）
            if let Some(theirs) = cur
                .pointer("/numbering/nextByCategory")
                .and_then(Value::as_object)
            {
                if let Some(n) = m.get_mut("numbering").and_then(Value::as_object_mut) {
                    let mut merged = n
                        .get("nextByCategory")
                        .and_then(Value::as_object)
                        .cloned()
                        .unwrap_or_default();
                    for (code, v) in theirs {
                        let a = merged.get(code).and_then(Value::as_u64);
                        if let Some(x) = a.max(v.as_u64()) {
                            merged.insert(code.clone(), x.into());
                        }
                    }
                    n.insert("nextByCategory".into(), Value::Object(merged));
                }
            }
            let a = m.get("customerNoNext").and_then(Value::as_u64);
            let b = cur.get("customerNoNext").and_then(Value::as_u64);
            if let Some(next) = a.max(b) {
                m.insert("customerNoNext".into(), next.into());
            }
        }
        // 3. 写しの後に完全削除した世帯（鍵も世帯ファイルも無い）は、一覧に戻さない
        if is_local(&body) {
            if let Some((gone, _)) = self.household_changes(&body, &master) {
                if let Some(h) = body.get_mut("households").and_then(Value::as_object_mut) {
                    for id in gone {
                        h.remove(&id);
                    }
                }
            }
        }
        // 4. 写しの形式の版のまま書く（前の版の写しは、開き直すときにふだんどおり移す）
        let out = Zeroizing::new(serde_json::to_vec(&body).map_err(|_| StoreError::IO)?);
        let sealed = seal_office_raw(&out, &version, &office_id, &master);
        atomic::replace(&self.office_data_path(), &sealed, FailPoint::None)?;
        *g = Inner::default();
        self.load(&mut g)?;
        let mut st = self.status_of(&g);
        st.sample_renames = g.sample_renames.clone();
        Ok(st)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stamps() {
        assert_eq!(stamp_of("2026-12-03T10:15:00Z"), "2026-12-03T101500Z");
        assert_eq!(
            iso_of_stamp("2026-12-03T101500Z").as_deref(),
            Some("2026-12-03T10:15:00Z")
        );
        for bad in [
            "2026-12-03",
            "../x",
            "2026-12-03T10:15:00Z",
            "2026-12-03T1015a0Z",
            "2026-13-03T101500Z",
        ] {
            assert!(iso_of_stamp(bad).is_none(), "{bad}");
        }
    }
}
