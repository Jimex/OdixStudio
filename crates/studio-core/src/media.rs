//! The media of a project, for the preview: the manifest's folders and ZIPs, the first one that
//! has a path wins, as in a build.

use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use odix_core::resource::resource_path;
use odix_project::manifest::ResourceKind;
use odix_project::{Manifest, Uuid};
use odix_tools::resources;
use unicode_normalization::UnicodeNormalization;
use serde::Serialize;
use ts_rs::TS;
use zip::ZipArchive;

use crate::{locked, Error, Result};

/// The most files one call lists.
const MAX_FILES: usize = 500;

/// A folder or ZIP the project's media are in.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct MediaSource {
    /// In the project's folder, with forward slashes.
    pub path: String,
    pub is_zip: bool,
    pub files: usize,
    /// Why it can't be used.
    pub problem: Option<String>,
}

#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct MediaFile {
    pub path: String,
    /// The number of its source.
    pub source: usize,
    /// A source before this one has a file with the same path, which is used instead.
    pub hidden: bool,
}

#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct MediaFiles {
    pub total: usize,
    /// The first of them.
    pub files: Vec<MediaFile>,
}

/// What is in the sources, as it was when somebody last looked.
#[derive(Default)]
pub(crate) struct Listing {
    pub sources: Vec<MediaSource>,
    files: Vec<MediaFile>,
}

impl Listing {
    pub fn read(folder: &Path, m: &Manifest) -> Listing {
        let (mut out, mut seen) = (Listing::default(), HashSet::new());
        for (source, r) in m.resources.iter().enumerate() {
            let path = folder.join(&r.path);
            let is_zip = r.kind == ResourceKind::Zip;
            let (mut names, problem) = match path.exists() {
                // Git keeps no empty folders, so the usual one may be missing.
                false if !is_zip && r.path == "resources" => (Vec::new(), None),
                false => (Vec::new(), Some("It is missing.".to_owned())),
                true => resources::member_names(&path).map_or_else(|e| (Vec::new(), Some(format!("{e:#}"))), |n| (n, None)),
            };
            names.sort_unstable();
            out.sources.push(MediaSource { path: r.path.clone(), is_zip, files: names.len(), problem });
            out.files.extend(names.into_iter().map(|path| MediaFile { hidden: !seen.insert(path.clone()), path, source }));
        }
        out
    }

    pub fn find(&self, query: &str) -> MediaFiles {
        let q = query.trim().to_lowercase();
        let (mut total, mut files) = (0, Vec::new());
        for f in self.files.iter().filter(|f| q.is_empty() || f.path.to_lowercase().contains(&q)) {
            total += 1;
            if files.len() < MAX_FILES {
                files.push(f.clone());
            }
        }
        MediaFiles { total, files }
    }
}

/// Copies files into a folder of the project. Gives the names of those that are there already and
/// copies nothing then, unless `replace`.
pub(crate) fn copy_files(to: &Path, files: &[PathBuf], replace: bool) -> Result<Vec<String>> {
    let mut named = Vec::new();
    for f in files {
        let name = f.file_name().and_then(|n| n.to_str()).ok_or_else(|| Error::Invalid(format!("{} can't be used as a media file", f.display())))?;
        named.push((f, to.join(name.nfc().collect::<String>())));
    }
    let there: Vec<String> = named.iter().filter(|(_, t)| t.exists()).map(|(_, t)| t.file_name().unwrap_or_default().to_string_lossy().into_owned()).collect();
    if !there.is_empty() && !replace {
        return Ok(there);
    }
    std::fs::create_dir_all(to).map_err(|e| Error::Io(to.into(), e))?;
    for (from, to) in named {
        // A file that is copied onto itself would end up empty.
        if to.canonicalize().is_ok_and(|t| from.canonicalize().is_ok_and(|f| f == t)) {
            continue;
        }
        let new = to.with_file_name(format!(".{}.new", Uuid::now_v7()));
        let r = std::fs::copy(from, &new).and_then(|_| std::fs::rename(&new, &to));
        if let Err(e) = r {
            let _ = std::fs::remove_file(&new);
            return Err(Error::Io(from.clone(), e));
        }
    }
    Ok(Vec::new())
}

enum Source {
    Folder(PathBuf),
    Zip { file: Mutex<ZipArchive<BufReader<File>>>, names: HashMap<String, usize> },
}

pub struct Media(Vec<Source>);

impl Media {
    /// A source that is missing or can't be read is left out: the project can be edited without
    /// it, and its list of media says what is wrong.
    pub(crate) fn open(folder: &Path, m: &Manifest) -> Media {
        let mut out = Vec::new();
        for r in &m.resources {
            let path = folder.join(&r.path);
            match r.kind {
                ResourceKind::Folder => out.push(Source::Folder(path)),
                ResourceKind::Zip => {
                    let Some(zip) = File::open(&path).ok().and_then(|f| ZipArchive::new(BufReader::new(f)).ok()) else { continue };
                    let names = (0..zip.len()).filter_map(|i| Some((zip.name_for_index(i)?.replace('\\', "/").trim_start_matches('/').nfc().collect(), i))).collect();
                    out.push(Source::Zip { file: Mutex::new(zip), names });
                }
            }
        }
        Media(out)
    }

    /// The file a link names, `res://…` or its path. `None` when there is none, also for a path
    /// that would lead out of the project's media, whatever way it is written.
    pub fn read(&self, link: &str) -> Option<(String, Vec<u8>)> {
        let path = resource_path(link)?;
        self.0.iter().find_map(|s| s.read(&path)).map(|data| (path, data))
    }
}

impl Source {
    fn read(&self, path: &str) -> Option<Vec<u8>> {
        match self {
            Source::Folder(dir) => {
                // The real path shows where links lead and how the name is really spelled: Windows
                // would open `A.png` for `a.png`, and a reader of the built file would not.
                let (root, file) = (dir.canonicalize().ok()?, dir.join(path).canonicalize().ok()?);
                let real: String = file.strip_prefix(&root).ok()?.to_str()?.replace('\\', "/").nfc().collect();
                (real == path && file.is_file()).then(|| std::fs::read(file).ok()).flatten()
            }
            Source::Zip { file, names } => {
                let mut data = Vec::new();
                locked(file).by_index(*names.get(path)?).ok()?.read_to_end(&mut data).ok()?;
                Some(data)
            }
        }
    }
}

/// The `Content-Type` for a media file.
pub(crate) fn content_type(path: &str) -> &'static str {
    let ext = path.rsplit_once('.').map_or(String::new(), |x| x.1.to_ascii_lowercase());
    match ext.as_str() {
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "json" => "application/json",
        "htm" | "html" => "text/html; charset=utf-8",
        "txt" => "text/plain; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" | "oga" | "opus" => "audio/ogg",
        "m4a" | "aac" => "audio/mp4",
        "flac" => "audio/flac",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        _ => "application/octet-stream",
    }
}
