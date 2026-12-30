//! The media of a project, for the preview: the manifest's folders, ZIPs and libraries, the first
//! one that has a path wins, as in a build.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs::File;
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use odix_core::resource::resource_path;
use odix_project::manifest::{Resource, ResourceKind};
use odix_project::media::{self, Part};
use odix_project::{Manifest, Uuid};
use serde::Serialize;
use ts_rs::TS;
use unicode_normalization::UnicodeNormalization;
use zip::ZipArchive;

use crate::{locked, Error, Result};

/// The most files one call lists.
const MAX_FILES: usize = 500;

/// A folder, ZIP or library the project's media are in.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct MediaSource {
    /// In the project's folder, with forward slashes; for a library, from there to its file.
    pub path: String,
    pub is_zip: bool,
    /// How many files the project takes from it.
    pub files: usize,
    /// Why it can't be used.
    pub problem: Option<String>,
    /// For a shared library.
    pub library: Option<LibraryUse>,
}

/// How a project uses a library.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct LibraryUse {
    #[ts(type = "string")]
    pub id: Uuid,
    /// Missing when it can't be read.
    pub name: Option<String>,
    /// How many files it has.
    pub files: usize,
    /// The files and folders (`fonts/`) the project takes; all when missing.
    pub only: Option<Vec<String>>,
    /// Those of them that aren't in the library.
    pub nothing: Vec<String>,
}

/// A file or folder of a library, for choosing.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct LibraryEntry {
    /// Its path in the library; a folder's ends in `/`.
    pub path: String,
    /// How many files are in the folder.
    pub files: usize,
}

/// What is directly in a folder of a library, folders first.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct LibraryFolder {
    pub entries: Vec<LibraryEntry>,
    /// How many more there are.
    pub more: usize,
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
    /// Reads what is in these sources of the project or library in `folder`.
    pub fn read(folder: &Path, resources: &[Resource]) -> Listing {
        let (mut out, mut seen) = (Listing::default(), HashSet::new());
        for (source, r) in resources.iter().enumerate() {
            // Files that two sources of a library have count once: the project sees one library.
            let (mut all, mut taken, mut problem) = (BTreeSet::new(), BTreeSet::new(), None);
            match media::parts(folder, r) {
                Err(Error::Library(_, why)) => problem = Some(format!("It can\u{2019}t be used: {why}.")),
                Err(e) => problem = Some(e.to_string()),
                Ok(parts) => {
                    for p in &parts {
                        match p.all_names() {
                            _ if p.is_missing() => problem = Some(if p.shared { format!("Its {} is missing.", p.name) } else { "It is missing.".into() }),
                            Err(e) => problem = Some(e.to_string()),
                            Ok(names) => {
                                taken.extend(names.iter().filter(|n| p.takes(n)).cloned());
                                all.extend(names);
                            }
                        }
                    }
                }
            }
            let library = r.id.map(|id| LibraryUse {
                id,
                name: media::library(folder, r).ok().map(|l| l.get().name.clone()),
                files: all.len(),
                nothing: r.only.iter().flatten().filter(|o| problem.is_none() && !taken.iter().any(|n| media::covers(&o.nfc().collect::<String>(), n))).cloned().collect(),
                only: r.only.clone(),
            });
            out.sources.push(MediaSource { path: r.path.clone(), is_zip: r.kind == ResourceKind::Zip, files: taken.len(), problem, library });
            out.files.extend(taken.into_iter().map(|path| MediaFile { hidden: !seen.insert(path.clone()), path, source }));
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

/// What is directly in `folder` (`fonts/`, or empty for the whole) of the library that `r` names.
pub(crate) fn library_folder(project: &Path, r: &Resource, folder: &str) -> Result<LibraryFolder> {
    let mut names = BTreeSet::new();
    for p in media::parts(project, r)? {
        names.extend(p.all_names()?);
    }
    let (mut folders, mut files) = (BTreeMap::<&str, usize>::new(), Vec::new());
    for n in names.iter().filter(|n| n.starts_with(folder)) {
        match n[folder.len()..].find('/') {
            Some(at) => *folders.entry(&n[..folder.len() + at + 1]).or_default() += 1,
            None => files.push(LibraryEntry { path: n.clone(), files: 1 }),
        }
    }
    let mut entries: Vec<LibraryEntry> = folders.into_iter().map(|(path, files)| LibraryEntry { path: path.into(), files }).collect();
    entries.extend(files);
    let more = entries.len().saturating_sub(MAX_FILES);
    entries.truncate(MAX_FILES);
    Ok(LibraryFolder { entries, more })
}

/// Copies files into a folder of a project or library. Gives the names of those that are there already and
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
        put_file(from, &to, &to.with_file_name(format!(".{}.new", Uuid::now_v7())))?;
    }
    Ok(Vec::new())
}

/// Copies a file, by way of `new`, so that `to` is never there in part.
pub(crate) fn put_file(from: &Path, to: &Path, new: &Path) -> Result<()> {
    // A file that is copied onto itself would end up empty.
    if to.canonicalize().is_ok_and(|t| from.canonicalize().is_ok_and(|f| f == t)) {
        return Ok(());
    }
    std::fs::copy(from, new).and_then(|_| std::fs::rename(new, to)).map_err(|e| {
        let _ = std::fs::remove_file(new);
        Error::Io(from.into(), e)
    })
}

enum Source {
    Folder(PathBuf),
    Zip { file: Mutex<ZipArchive<BufReader<File>>>, names: HashMap<String, usize> },
}

pub struct Media(Vec<(Part, Source)>);

impl Media {
    /// A source that is missing or can't be read is left out: the project can be edited without
    /// it, and its list of media says what is wrong.
    pub(crate) fn open(folder: &Path, m: &Manifest) -> Media {
        let mut out = Vec::new();
        for p in m.resources.iter().filter_map(|r| media::parts(folder, r).ok()).flatten() {
            let source = if p.is_zip {
                let Some(zip) = File::open(&p.path).ok().and_then(|f| ZipArchive::new(BufReader::new(f)).ok()) else { continue };
                let names = (0..zip.len()).filter_map(|i| Some((zip.name_for_index(i)?.replace('\\', "/").trim_start_matches('/').nfc().collect(), i))).collect();
                Source::Zip { file: Mutex::new(zip), names }
            } else {
                Source::Folder(p.path.clone())
            };
            out.push((p, source));
        }
        Media(out)
    }

    /// The file a link names, `res://…` or its path. `None` when there is none, also for a path
    /// that would lead out of the project's media, whatever way it is written, and for a file of a
    /// library that the project doesn't take.
    pub fn read(&self, link: &str) -> Option<(String, Vec<u8>)> {
        let path = resource_path(link)?;
        self.0.iter().filter(|(p, _)| p.takes(&path)).find_map(|(_, s)| s.read(&path)).map(|data| (path, data))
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
