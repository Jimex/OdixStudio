//! What was typed but not saved yet, kept in a file so that a crash doesn't lose it.
//!
//! Each opening for writing has a folder of its own, `.work/session-<uuid>/`, which goes when the
//! project is closed. One that is still there when a project is opened is from a program that
//! ended without closing it, and what it holds is offered to the author.

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use odix_project::Uuid;
use odix_tools::views::is_view;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::preview::VIEWS;
use crate::project::Draft;
use crate::{Error, Result};

const FOLDER: &str = "session-";

/// Something the author is editing.
#[derive(Serialize, Deserialize, TS, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Unsaved {
    Entry { draft: Draft },
    /// One of the templates, or a view: `views/<name>`.
    Template { part: String, text: String },
}

impl Unsaved {
    fn file_name(&self) -> Result<String> {
        match self {
            Unsaved::Entry { draft } => Ok(format!("entry-{}.json", draft.uid)),
            // It becomes part of a path.
            Unsaved::Template { part, .. } if odix_tools::templates::PARTS.contains(&part.as_str()) => Ok(format!("template-{part}.json")),
            Unsaved::Template { part, .. } if part.strip_prefix(VIEWS).is_some_and(is_view) => Ok(format!("view-{}.json", &part[VIEWS.len()..])),
            Unsaved::Template { part, .. } => Err(Error::Invalid(format!("there is no template {part:?}"))),
        }
    }
}

#[derive(Serialize, Deserialize)]
struct Kept {
    /// Unix time, ms.
    at: i64,
    item: Unsaved,
}

/// Something that was being edited when the program ended.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct Recovered {
    pub id: String,
    /// Unix time, ms.
    #[ts(type = "number")]
    pub at: i64,
    pub item: Unsaved,
    /// False when the entry was deleted in the meantime.
    pub exists: bool,
}

/// The unsaved texts of this opening of a project.
pub(crate) struct Session {
    work: PathBuf,
    folder: PathBuf,
}

impl Session {
    pub fn start(project: &Path) -> Result<Session> {
        let work = project.join(".work");
        let folder = work.join(format!("{FOLDER}{}", Uuid::now_v7()));
        std::fs::create_dir_all(&folder).map_err(|e| Error::Io(folder.clone(), e))?;
        Ok(Session { work, folder })
    }

    /// Keeps a text, in place of the one kept of the same entry or template before.
    pub fn keep(&self, item: &Unsaved) -> Result<()> {
        let at = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64);
        let path = self.folder.join(item.file_name()?);
        let data = serde_json::to_vec(&Kept { at, item: item.clone() }).expect("a draft is always JSON");
        // A crash while writing leaves the version before.
        let new = path.with_extension("new");
        std::fs::write(&new, data).and_then(|_| std::fs::rename(&new, &path)).map_err(|e| Error::Io(path, e))
    }

    /// Forgets what was kept of this entry or template: it was saved, or isn't wanted.
    pub fn forget(&self, item: &Unsaved) -> Result<()> {
        remove(&self.folder.join(item.file_name()?))
    }

    /// The folders of earlier openings that weren't closed. Only the writer may ask: it holds the
    /// project's lock, so none of them is in use.
    fn earlier(&self) -> Vec<PathBuf> {
        let mut v: Vec<PathBuf> = std::fs::read_dir(&self.work).into_iter().flatten().flatten().map(|e| e.path()).collect();
        v.retain(|p| *p != self.folder && p.is_dir() && p.file_name().is_some_and(|n| n.to_string_lossy().starts_with(FOLDER)));
        v.sort();
        v
    }

    /// Whether the program ended without closing the project, last time or before.
    pub fn was_interrupted(&self) -> bool {
        !self.earlier().is_empty()
    }

    /// What earlier openings left, oldest first. `exists` and `is_saved` say how the project is now;
    /// a text that was saved after all is forgotten, and so is a folder without any.
    pub fn recovered(&self, exists: impl Fn(&Unsaved) -> Result<bool>, is_saved: impl Fn(&Unsaved) -> Result<bool>) -> Result<Vec<Recovered>> {
        let mut out = Vec::new();
        for dir in self.earlier() {
            let mut left = false;
            for f in std::fs::read_dir(&dir).into_iter().flatten().flatten().map(|e| e.path()) {
                if f.extension().is_none_or(|e| e != "json") {
                    continue;
                }
                let Some(k) = std::fs::read(&f).ok().and_then(|d| serde_json::from_slice::<Kept>(&d).ok()) else {
                    // Not readable, perhaps after a power cut. It stays for somebody who can.
                    left = true;
                    continue;
                };
                if is_saved(&k.item)? {
                    remove(&f)?;
                    continue;
                }
                left = true;
                let id = format!("{}/{}", name(&dir), name(&f));
                out.push(Recovered { id, at: k.at, exists: exists(&k.item)?, item: k.item });
            }
            if !left {
                let _ = std::fs::remove_dir_all(&dir);
            }
        }
        out.sort_by_key(|r| r.at);
        Ok(out)
    }

    /// Removes something [`Session::recovered`] gave, once it is kept in another way or not wanted.
    pub fn forget_recovered(&self, id: &str) -> Result<()> {
        // The id comes back from the interface: it has to be one of ours.
        for dir in self.earlier() {
            if let Some(file) = id.strip_prefix(&format!("{}/", name(&dir))).filter(|f| f.ends_with(".json") && !f.contains(['/', '\\', ':'])) {
                remove(&dir.join(file))?;
                // Only goes when it is empty.
                let _ = std::fs::remove_dir(&dir);
                return Ok(());
            }
        }
        Ok(())
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        // Texts that are still here were not saved: closing must not lose them either.
        let _ = std::fs::remove_dir(&self.folder);
    }
}

fn name(p: &Path) -> String {
    p.file_name().map_or(String::new(), |n| n.to_string_lossy().into_owned())
}

fn remove(p: &Path) -> Result<()> {
    match std::fs::remove_file(p) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(Error::Io(p.into(), e)),
        _ => Ok(()),
    }
}
