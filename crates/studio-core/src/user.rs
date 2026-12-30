//! The author's own files (the `USER` section): what is in the project's `user/` folder. Each is an
//! item of the finished dictionary, named by its path in the folder.

use std::path::{Path, PathBuf};

use odix_core::user::name_problem;
use odix_project::{Error, Uuid};
use serde::Serialize;
use ts_rs::TS;
use unicode_normalization::UnicodeNormalization;

use crate::media::put_file;
use crate::Result;

/// The most files one call lists.
const MAX_FILES: usize = 500;

#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct UserFile {
    /// Its path in the folder, with forward slashes.
    pub name: String,
    #[ts(type = "number")]
    pub size: u64,
}

#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct UserFiles {
    pub total: usize,
    /// Of all of them.
    #[ts(type = "number")]
    pub size: u64,
    /// The first of them.
    pub files: Vec<UserFile>,
}

/// The `user/` folder of a project.
pub(crate) struct UserFolder {
    pub dir: PathBuf,
    /// Where files wait until they are whole: a build would take them from the folder itself.
    work: PathBuf,
}

impl UserFolder {
    pub fn of(project: &Path) -> UserFolder {
        UserFolder { dir: project.join("user"), work: project.join(".work") }
    }

    pub fn list(&self) -> Result<UserFiles> {
        let mut files = Vec::new();
        if self.dir.is_dir() {
            walk(&self.dir, "", &mut files)?;
        }
        files.sort_by(|a, b| a.name.cmp(&b.name));
        let (total, size) = (files.len(), files.iter().map(|f| f.size).sum());
        files.truncate(MAX_FILES);
        Ok(UserFiles { total, size, files })
    }

    /// Copies files into the folder. Gives the names that are there already; nothing is copied then,
    /// unless `replace`.
    pub fn add(&self, files: &[PathBuf], replace: bool) -> Result<Vec<String>> {
        let mut named = Vec::new();
        for f in files {
            let name: String = f.file_name().and_then(|n| n.to_str()).ok_or_else(|| Error::Invalid(format!("{} has a name that can't be used", f.display())))?.nfc().collect();
            named.push((f, self.path(&name)?, name));
        }
        if let Some((_, _, name)) = named.iter().find(|(_, to, _)| to.is_dir()) {
            return Err(Error::Invalid(format!("{name:?} is a folder here")));
        }
        let there: Vec<String> = named.iter().filter(|(_, to, _)| to.exists()).map(|(.., name)| name.clone()).collect();
        if !there.is_empty() && !replace {
            return Ok(there);
        }
        named.iter().try_for_each(|(from, to, _)| self.put(from, to))?;
        Ok(Vec::new())
    }

    /// Puts what is in another file in the place of `name`.
    pub fn replace(&self, name: &str, from: &Path) -> Result<()> {
        self.put(from, &self.file(name)?)
    }

    /// Gives a file another name or folder. Never writes over another file.
    pub fn rename(&self, name: &str, to: &str) -> Result<()> {
        let (from, to) = (self.file(name)?, to.trim().nfc().collect::<String>());
        let path = self.path(&to)?;
        // Windows finds the file itself under a name that differs only in upper and lower case.
        let same = path.canonicalize().is_ok_and(|p| from.canonicalize().is_ok_and(|f| f == p));
        if path.exists() && !same {
            return Err(Error::Invalid(format!("there is a file or folder {to:?} already")));
        }
        make_folder(path.parent().unwrap_or(&self.dir))?;
        std::fs::rename(&from, &path).map_err(|e| Error::Io(from.clone(), e))?;
        self.drop_empty(&from);
        Ok(())
    }

    pub fn remove(&self, name: &str) -> Result<()> {
        let file = self.file(name)?;
        std::fs::remove_file(&file).map_err(|e| Error::Io(file.clone(), e))?;
        self.drop_empty(&file);
        Ok(())
    }

    /// The path of an item. Such a name can't lead out of the folder.
    fn path(&self, name: &str) -> Result<PathBuf> {
        match name_problem(name) {
            Some(p) => Err(Error::Invalid(format!("the name {name:?} {p}"))),
            None => Ok(self.dir.join(name)),
        }
    }

    fn file(&self, name: &str) -> Result<PathBuf> {
        let file = self.path(name)?;
        if file.is_file() { Ok(file) } else { Err(Error::Invalid(format!("there is no file {name:?} any more"))) }
    }

    fn put(&self, from: &Path, to: &Path) -> Result<()> {
        make_folder(&self.work)?;
        make_folder(to.parent().unwrap_or(&self.dir))?;
        put_file(from, to, &self.work.join(format!("user-{}.new", Uuid::now_v7())))
    }

    /// Removes the folders a file was in, up to this one, as long as nothing is in them.
    fn drop_empty(&self, file: &Path) {
        for dir in file.ancestors().skip(1).take_while(|d| *d != self.dir) {
            if std::fs::remove_dir(dir).is_err() {
                break;
            }
        }
    }
}

fn make_folder(dir: &Path) -> Result<()> {
    std::fs::create_dir_all(dir).map_err(|e| Error::Io(dir.into(), e))
}

fn walk(dir: &Path, prefix: &str, out: &mut Vec<UserFile>) -> Result<()> {
    let io = |e| Error::Io(dir.into(), e);
    for e in std::fs::read_dir(dir).map_err(io)? {
        let e = e.map_err(io)?;
        let name = format!("{prefix}{}", e.file_name().to_string_lossy());
        if e.file_type().map_err(io)?.is_dir() {
            walk(&e.path(), &format!("{name}/"), out)?;
        } else {
            out.push(UserFile { name, size: std::fs::metadata(e.path()).map_or(0, |m| m.len()) });
        }
    }
    Ok(())
}
