//! A project open in Studio.

use std::collections::{BTreeSet, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, SystemTime};

use odix_core::view::engine::{ENTRY, SCHEMA};
use odix_core::{ContentType, HostPage, NormProfile};
use odix_project::build::{self, BuildOptions, Built};
use odix_project::bulk::{link_words, links_to, Links};
use odix_project::library::LibraryFile;
use odix_project::manifest::{Resource, ResourceKind};
use odix_project::snapshot::{self, Snapshot};
use odix_project::shared::Place;
use odix_project::update::{Choice, Group};
use odix_project::publish::publish;
use odix_project::{check, media, path, styles, ContentsNode, Database, Edit, EntryStatus, Error, Import, Manifest, Mode, NodeTarget, Project, Target, Uuid};
use odix_tools::anchors;
use odix_tools::job::{check as check_job, Job, NoJob};
use odix_tools::toc::Toc;
use odix_tools::{resources, templates};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::compare::{look_at, Chosen, ComparedList, ComparedRow, ComparedTexts, Comparing, ComparisonView, Imported, SourceLook, SourceRelation};
use crate::contents::{Contents, ContentsImported, ContentsLink, ContentsReport, ContentsRow, ContentsText, ContentsView, Shift, Spot};
use crate::drafts::{Recovered, Session, Unsaved};
use crate::list::{Index, ListView, Match, Query, Row};
use crate::media::{content_type, copy_files, library_folder, LibraryFolder, Listing, Media, MediaFiles, MediaSource};
use crate::preview::{base_path, host_page, Preview, Renderer, TextProblem, VIEWS};
use crate::redirects::{RedirectRow, RedirectTarget, RedirectView, Redirects};
use crate::replace::{no_finding, BulkDone, Finding, FoundRow, FoundTexts, FoundView, LinksView, Replaced, Rows, Search};
use crate::settings::{changed_styles, styles_of, NumberedStyle, Settings, StyleUse};
use crate::shared::{no_sharing, SharedDone, SharedLacking, SharedMoved, SharedView, Sharing};
use crate::speex::to_wav;
use crate::user::{UserFiles, UserFolder};
use crate::{locked, Result};

/// Rows sent along with a new view of the list.
const FIRST_ROWS: usize = 200;
/// The most rows one call gives.
const MAX_ROWS: usize = 1000;
/// Steps of undo with more entries than this read the whole list again.
const LARGE_STEP: usize = 1000;

/// An entry's status under the names the interface uses.
#[derive(Serialize, Deserialize, TS, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum Status {
    None,
    Draft,
    NeedsReview,
    Done,
}

impl From<EntryStatus> for Status {
    fn from(s: EntryStatus) -> Status {
        match s {
            EntryStatus::None => Status::None,
            EntryStatus::Draft => Status::Draft,
            EntryStatus::NeedsReview => Status::NeedsReview,
            EntryStatus::Done => Status::Done,
        }
    }
}

impl From<Status> for EntryStatus {
    fn from(s: Status) -> EntryStatus {
        match s {
            Status::None => EntryStatus::None,
            Status::Draft => EntryStatus::Draft,
            Status::NeedsReview => EntryStatus::NeedsReview,
            Status::Done => EntryStatus::Done,
        }
    }
}

/// An entry with its text.
/// Where a link leads.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct LinkedTo {
    #[ts(type = "string")]
    pub uid: Uuid,
    /// The place in the entry, as the link or a redirect on the way has it: the `id` of an element,
    /// which need not be there.
    pub anchor: Option<String>,
}

#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct EntryDetail {
    #[ts(type = "string")]
    pub uid: Uuid,
    pub headword: String,
    pub status: Status,
    pub text: String,
    /// Unix time, ms.
    #[ts(type = "number")]
    pub updated_at: i64,
    /// All entries with this headword in the author's order, this one included.
    #[ts(type = "string[]")]
    pub siblings: Vec<Uuid>,
}

/// An entry as it is in the editor.
#[derive(Serialize, Deserialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct Draft {
    #[ts(type = "string")]
    pub uid: Uuid,
    pub headword: String,
    pub status: Status,
    pub text: String,
}

/// A copy of the entries, templates and settings to go back to.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct SnapshotInfo {
    pub name: String,
    /// ISO 8601, UTC.
    pub at: String,
    /// It stays until the author removes it.
    pub kept: bool,
    #[ts(type = "number")]
    pub bytes: u64,
}

impl From<Snapshot> for SnapshotInfo {
    fn from(s: Snapshot) -> SnapshotInfo {
        SnapshotInfo { name: s.name, at: s.at, kept: s.kept, bytes: s.bytes }
    }
}

/// A build's files.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct Generation {
    pub profile: String,
    #[ts(type = "number | null")]
    pub number: Option<u64>,
    pub odix: String,
    pub zip: Option<String>,
    pub entries: usize,
    /// Redirects that led to no entry or in a circle and were left out.
    pub left_out: Vec<String>,
}

impl From<&Built> for Generation {
    fn from(b: &Built) -> Generation {
        let left_out = b.report.dangling_redirects.iter().chain(&b.report.redirect_loops).cloned().collect();
        let text = |p: &Path| p.display().to_string();
        Generation { profile: b.profile.clone(), number: b.generation.number, odix: text(&b.generation.odix), zip: b.generation.zip.as_deref().map(text), entries: b.report.entries, left_out }
    }
}

#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct ProjectState {
    #[ts(type = "string")]
    pub id: Uuid,
    pub title: String,
    pub folder: String,
    /// False when another window or program has the project open for writing.
    pub writable: bool,
    /// `html`, `html-compact`, `markdown`, `json` or `text`.
    pub content: String,
    #[ts(type = "number")]
    pub entries: u64,
    #[ts(type = "number")]
    pub redirects: u64,
    /// The contents trees, and the nodes in them.
    #[ts(type = "number")]
    pub trees: u64,
    #[ts(type = "number")]
    pub nodes: u64,
    /// Goes up with every change to entries, redirects and contents trees.
    #[ts(type = "number")]
    pub revision: u64,
    /// What undo and redo would undo or make again.
    pub undo: Option<String>,
    pub redo: Option<String>,
    pub profiles: Vec<String>,
    pub default_profile: String,
}

/// What a change to a project leads to.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct Changed {
    pub state: ProjectState,
    pub list: ListView,
    /// False when no entry was changed, only redirects or contents trees.
    pub entries_changed: bool,
    /// A contents tree was changed.
    pub contents_changed: bool,
    /// The contents node to show: one that changed, if any of them is there.
    #[ts(type = "string | null")]
    pub node: Option<Uuid>,
    /// The entry to show: the one that changed, or none when it is gone.
    pub entry: Option<EntryDetail>,
    /// Its place in the list as it is filtered now.
    pub position: Option<usize>,
    /// Templates were changed with the entries, by moving markup or undoing that.
    pub templates_changed: bool,
    /// An import was undone, but the package with its media stays in the project: its path.
    pub media_left: Option<String>,
}

/// A part that entries share and its text: one of the templates, or a view under `views/<name>`.
#[derive(Serialize, Deserialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct TemplateText {
    pub part: String,
    pub text: String,
}

/// A media file that is linked but isn't in the project.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct MissingFile {
    pub path: String,
    pub links: usize,
    /// Where the first link is: a headword, or a template's name.
    pub first: String,
}

/// A word that is linked, but that no entry and no redirect has.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct DeadLink {
    pub word: String,
    pub links: usize,
    /// Where the first link is, as for [`MissingFile`].
    pub first: String,
}

/// An anchor as an author types it, without spaces around it and the `#` before it.
fn typed_anchor(s: &str) -> Option<String> {
    let s = s.trim();
    Some(s.strip_prefix('#').unwrap_or(s).trim()).filter(|a| !a.is_empty()).map(str::to_owned)
}

/// What an author has to repair. Long lists are cut to [`MAX_ROWS`]; the counts are of all.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct CheckResult {
    pub problems: usize,
    pub entries: usize,
    pub redirects: usize,
    /// Redirects that lead to no entry, as `key → target`.
    pub nowhere: Vec<String>,
    pub nowhere_count: usize,
    /// Redirects that only lead to each other.
    pub circles: Vec<String>,
    pub circles_count: usize,
    /// Entries and redirects no lookup can find, because nothing of their key is left.
    pub entries_without_key: usize,
    pub redirects_without_key: usize,
    /// Headwords and keys with a line break or another control character.
    pub control_characters: Vec<String>,
    pub control_characters_count: usize,
    pub missing_media: Vec<MissingFile>,
    pub missing_media_count: usize,
    pub missing_sources: Vec<String>,
    /// What is wrong with the libraries the project uses.
    pub library_problems: Vec<String>,
    /// What is wrong with the views, which entries in JSON need.
    pub view_problems: Vec<String>,
    /// Entries in JSON that a build refuses.
    pub wrong_entries: Vec<WrongEntry>,
    pub wrong_entries_count: usize,
    /// Entries that don't fit `views/schema.json`.
    pub against_schema: Vec<WrongEntry>,
    pub against_schema_count: usize,
    /// Pointers in the settings that fit nothing in any entry, each after the name of its list.
    /// Not problems.
    pub unused_fields: Vec<String>,
    /// These aren't counted as problems.
    pub dead_links: Vec<DeadLink>,
    pub dead_links_count: usize,
    /// Redirects to a place that isn't in their entry, as `key → target#anchor`; one that gets there
    /// by way of another is there too. Not problems either: a script may make the element. Empty when
    /// they weren't looked for, as before publishing.
    pub missing_anchors: Vec<String>,
    pub missing_anchors_count: usize,
    /// Contents nodes that lead to no entry, by their path.
    pub contents_nowhere: Vec<String>,
    pub contents_nowhere_count: usize,
    /// Links to contents nodes, by the slug that no node has.
    pub contents_links: Vec<DeadLink>,
    pub contents_links_count: usize,
    /// As `missing_anchors`, for contents nodes: `path → headword#anchor`.
    pub contents_anchors: Vec<String>,
    pub contents_anchors_count: usize,
}

/// An entry with what is wrong with it.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct WrongEntry {
    pub headword: String,
    pub problem: String,
}

impl From<check::Check> for CheckResult {
    fn from(mut c: check::Check) -> CheckResult {
        let problems = c.problems();
        let wrong = |v: Vec<check::WrongEntry>| (v.len(), v.into_iter().take(MAX_ROWS).map(|w| WrongEntry { headword: w.headword, problem: w.problem }).collect());
        let (wrong_entries_count, wrong_entries) = wrong(std::mem::take(&mut c.wrong_entries));
        let (against_schema_count, against_schema) = wrong(std::mem::take(&mut c.against_schema));
        let counts = (c.nowhere.len(), c.circles.len(), c.control_characters.len(), c.missing_media.len(), c.dead_links.len(), c.missing_anchors.len());
        let of_contents = (c.contents_nowhere.len(), c.contents_links.len(), c.contents_anchors.len());
        for v in [&mut c.nowhere, &mut c.circles, &mut c.control_characters, &mut c.missing_anchors, &mut c.contents_nowhere, &mut c.contents_anchors] {
            v.truncate(MAX_ROWS);
        }
        let dead = |v: Vec<check::DeadLink>| v.into_iter().take(MAX_ROWS).map(|l| DeadLink { word: l.word, links: l.links, first: l.first }).collect();
        CheckResult {
            problems,
            entries: c.entries,
            redirects: c.redirects,
            nowhere: c.nowhere,
            nowhere_count: counts.0,
            circles: c.circles,
            circles_count: counts.1,
            entries_without_key: c.without_key.0,
            redirects_without_key: c.without_key.1,
            control_characters: c.control_characters,
            control_characters_count: counts.2,
            missing_media: c.missing_media.into_iter().take(MAX_ROWS).map(|m| MissingFile { path: m.path, links: m.links, first: m.first }).collect(),
            missing_media_count: counts.3,
            missing_sources: c.missing_sources,
            library_problems: c.library_problems,
            view_problems: c.view_problems,
            wrong_entries,
            wrong_entries_count,
            against_schema,
            against_schema_count,
            unused_fields: c.unused_fields,
            dead_links: dead(c.dead_links),
            dead_links_count: counts.4,
            missing_anchors: c.missing_anchors,
            missing_anchors_count: counts.5,
            contents_nowhere: c.contents_nowhere,
            contents_nowhere_count: of_contents.0,
            contents_links: dead(c.contents_links),
            contents_links_count: of_contents.1,
            contents_anchors: c.contents_anchors,
            contents_anchors_count: of_contents.2,
        }
    }
}

/// What is published, besides the build profile.
#[derive(Deserialize, TS, Clone, Copy, Debug, PartialEq, Eq)]
pub struct PublishChoices {
    /// Leave out white space and comments that don't show.
    pub minify: bool,
    /// Put the media in too. They are only packed when they have changed.
    pub media: bool,
}

/// A build that can be published, and what was found in it.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct PublishCheck {
    pub build: Generation,
    pub check: CheckResult,
    /// Those of `author`, `licence` and `languages` that the settings leave empty.
    pub unset: Vec<String>,
    /// How many entries have these statuses.
    pub draft: usize,
    pub needs_review: usize,
    /// The profile makes no full-text index.
    pub no_full_text: bool,
    /// The dictionary has media, but they were left out.
    pub no_media: bool,
    /// The media are those of an earlier build, which haven't changed.
    pub media_reused: bool,
    /// It should have been minified, but its entries aren't plain HTML.
    pub not_minified: bool,
    /// Stylesheets with which it may show that the entries were minified.
    pub keeps_space: Vec<String>,
}

struct View {
    gen: u64,
    query: Query,
    status: Option<EntryStatus>,
    rows: Arc<Vec<u32>>,
}

/// Entries of the list with their headwords, and the one that is shown when they are gone.
struct Picked {
    entries: Vec<(Uuid, String)>,
    next: Option<Uuid>,
}

pub struct OpenProject {
    id: Uuid,
    manifest: PathBuf,
    /// Where unsaved texts are kept; none for a project that is only read.
    session: Option<Session>,
    project: Mutex<Project>,
    index: RwLock<Index>,
    view: Mutex<View>,
    /// The number the newest view got or will get.
    views: AtomicU64,
    renderer: RwLock<Renderer>,
    media: RwLock<Arc<Media>>,
    listing: Mutex<Listing>,
    redirects: Mutex<Redirects>,
    contents: Mutex<Contents>,
    /// What importing a source would change. Lock it before `project`.
    comparison: Mutex<Option<Comparing>>,
    /// The build that is to be published.
    ready: Mutex<Option<build::Generation>>,
    /// The folder that was published last.
    published: Mutex<Option<PathBuf>>,
    /// What a search found. Lock it before `project`.
    finding: Mutex<Option<Finding>>,
    /// Markup that entries share. Lock it before `project`.
    sharing: Mutex<Option<Sharing>>,
    /// The newest pages with their numbers. The one before may still be loading.
    pages: Mutex<Vec<(u64, String)>>,
    page_count: AtomicU64,
    /// What the newest page of the entry in the editor was made from.
    shown: Mutex<Option<Arc<Shown>>>,
}

/// Entries as the preview shows them, with a template part that isn't saved yet.
struct Shown {
    uid: Uuid,
    entries: Vec<(u32, String, String)>,
    template: Option<TemplateText>,
}

impl OpenProject {
    /// Opens a project for writing, or for reading when another program has it open.
    pub(crate) fn open(manifest: &Path, job: &dyn Job) -> Result<OpenProject> {
        let project = match Project::open_with(manifest, Mode::Write, job) {
            Err(Error::Locked(_)) => Project::open_with(manifest, Mode::Read, job)?,
            r => r?,
        };
        let p = OpenProject::new(project)?;
        // SQLite keeps its file whole through a crash, but a disk may not have.
        if p.session.as_ref().is_some_and(Session::was_interrupted) {
            locked(&p.project).db().quick_check()?;
        }
        Ok(p)
    }

    pub(crate) fn new(project: Project) -> Result<OpenProject> {
        let m = project.manifest();
        let index = Index::load(project.db(), m.dictionary.key_rules())?;
        let rows = index.filter(&Query::all(), None, &|| false).unwrap_or_default();
        Ok(OpenProject {
            id: m.project_id,
            manifest: project.manifest_path().to_owned(),
            session: if project.is_writable() { Some(Session::start(project.folder())?) } else { None },
            renderer: RwLock::new(Renderer::new(m, &project.templates()?, project.views()?)),
            media: RwLock::new(Arc::new(Media::open(project.folder(), m))),
            listing: Mutex::default(),
            redirects: Mutex::default(),
            contents: Mutex::default(),
            comparison: Mutex::default(),
            finding: Mutex::default(),
            sharing: Mutex::default(),
            ready: Mutex::default(),
            published: Mutex::default(),
            index: RwLock::new(index),
            view: Mutex::new(View { gen: 1, query: Query::all(), status: None, rows }),
            views: AtomicU64::new(1),
            pages: Mutex::default(),
            shown: Mutex::default(),
            page_count: AtomicU64::new(0),
            project: Mutex::new(project),
        })
    }

    pub fn id(&self) -> Uuid {
        self.id
    }

    /// The project's file.
    pub(crate) fn manifest(&self) -> &Path {
        &self.manifest
    }

    pub fn state(&self) -> Result<ProjectState> {
        state(&locked(&self.project))
    }

    // The list

    /// The list as it is filtered now.
    pub fn list(&self) -> ListView {
        let index = self.index.read().unwrap_or_else(|e| e.into_inner());
        let v = locked(&self.view);
        ListView { gen: v.gen, total: v.rows.len(), first: index.rows(&v.rows, 0, FIRST_ROWS) }
    }

    /// Shows only entries whose headword matches `query` and that have this status. `None` when
    /// a newer call came in the meantime. A regular expression that can't be used fails and leaves
    /// the list as it is.
    pub fn filter(&self, query: &str, how: Match, status: Option<Status>) -> Result<Option<ListView>> {
        let index = self.index.read().unwrap_or_else(|e| e.into_inner());
        let query = Query::new(query, how, index.rules())?;
        let gen = self.views.fetch_add(1, Ordering::SeqCst) + 1;
        let status = status.map(EntryStatus::from);
        let Some(rows) = index.filter(&query, status, &|| self.views.load(Ordering::SeqCst) > gen) else { return Ok(None) };
        let mut v = locked(&self.view);
        if v.gen > gen {
            return Ok(None);
        }
        *v = View { gen, query, status, rows };
        Ok(Some(ListView { gen, total: v.rows.len(), first: index.rows(&v.rows, 0, FIRST_ROWS) }))
    }

    /// Rows of the view `gen`; `None` when it isn't the newest any more.
    pub fn rows(&self, gen: u64, start: usize, count: usize) -> Option<Vec<Row>> {
        let index = self.index.read().unwrap_or_else(|e| e.into_inner());
        let v = locked(&self.view);
        (v.gen == gen).then(|| index.rows(&v.rows, start, count.min(MAX_ROWS)))
    }

    // Entries

    pub fn entry(&self, uid: Uuid) -> Result<Option<EntryDetail>> {
        detail(locked(&self.project).db(), uid)
    }

    /// Where an entry is in the list as it is filtered now.
    pub fn position(&self, uid: Uuid) -> Result<Option<usize>> {
        let project = locked(&self.project);
        let Some(e) = project.db().entry(uid)? else { return Ok(None) };
        let index = self.index.read().unwrap_or_else(|e| e.into_inner());
        let v = locked(&self.view);
        Ok(index.position(&v.rows, uid, &e.headword))
    }

    /// The entry a link leads to, as the preview reports it: what follows `entry://`, perhaps
    /// percent-encoded and with a fragment. Redirects are followed, and the first anchor on the way
    /// counts, as in a build.
    pub fn find_link(&self, link: &str) -> Result<Option<LinkedTo>> {
        for (word, end) in link_words(link) {
            if let Some(mut to) = self.lead(&word)? {
                let rest = link[end..].trim_start_matches('/');
                let own = rest.strip_prefix('#').or_else(|| rest.strip_prefix("%23")).filter(|a| !a.is_empty());
                to.anchor = own.map(str::to_owned).or(to.anchor);
                return Ok(Some(to));
            }
        }
        Ok(None)
    }

    /// The first entry a reader would find under `word`.
    pub fn find(&self, word: &str) -> Result<Option<Uuid>> {
        Ok(self.lead(word)?.map(|to| to.uid))
    }

    /// The same with the anchor of the first redirect on the way that has one.
    fn lead(&self, word: &str) -> Result<Option<LinkedTo>> {
        self.lead_in(&locked(&self.project), word)
    }

    fn lead_in(&self, project: &Project, word: &str) -> Result<Option<LinkedTo>> {
        let index = self.index.read().unwrap_or_else(|e| e.into_inner());
        let rules = project.manifest().dictionary.key_rules();
        let (mut word, mut anchor) = (word.to_owned(), None);
        // As many steps as a chain of redirects may sensibly have; a circle ends here too.
        for _ in 0..16 {
            if let Some(uid) = index.find(&word) {
                return Ok(Some(LinkedTo { uid, anchor }));
            }
            let (key, mut target) = (rules.normalize(&word), None);
            project.db().for_each_redirect(&mut |r| {
                if target.is_none() && r.norm_key == key {
                    target = Some((r.target, r.anchor));
                }
                Ok(())
            })?;
            let Some((target, place)) = target else { return Ok(None) };
            anchor = anchor.or(place);
            match target {
                Target::Entry(uid) => return Ok(project.db().entry(uid)?.map(|e| LinkedTo { uid: e.uid, anchor })),
                Target::Headword(h) => word = h,
            }
        }
        Ok(None)
    }

    // Changes. Each is one step for undo.

    /// Saves what differs between the draft and the entry.
    pub fn save(&self, d: &Draft) -> Result<Changed> {
        let mut project = locked(&self.project);
        let old = detail(project.db(), d.uid)?.ok_or(Error::NotFound(d.uid))?;
        let mut edits = Vec::new();
        if d.headword != old.headword {
            edits.push(Edit::Rename { uid: d.uid, headword: d.headword.clone() });
        }
        if d.text != old.text {
            edits.push(Edit::SetText { uid: d.uid, text: d.text.clone() });
        }
        if d.status != old.status {
            edits.push(Edit::SetStatus { uid: d.uid, status: d.status.into() });
        }
        let label = match &edits[..] {
            [Edit::Rename { .. }] => format!("Rename \u{201c}{}\u{201d}", old.headword),
            [Edit::SetStatus { .. }] => format!("Status of \u{201c}{}\u{201d}", d.headword),
            _ => format!("Edit \u{201c}{}\u{201d}", d.headword),
        };
        self.apply(&mut project, &label, &edits, [old.headword, d.headword.clone()].into(), Some(d.uid))
    }

    /// Adds an empty entry, the last one of its headword.
    pub fn add(&self, headword: &str) -> Result<Changed> {
        let uid = Uuid::now_v7();
        let edit = Edit::AddEntry { uid, headword: headword.into(), text: String::new(), status: EntryStatus::Draft };
        self.apply(&mut locked(&self.project), &format!("Add \u{201c}{headword}\u{201d}"), &[edit], [headword.to_owned()].into(), Some(uid))
    }

    /// Deletes an entry; the one that takes its place in the list is shown next.
    pub fn delete(&self, uid: Uuid) -> Result<Changed> {
        let mut project = locked(&self.project);
        let old = project.db().entry(uid)?.ok_or(Error::NotFound(uid))?;
        let next = {
            let index = self.index.read().unwrap_or_else(|e| e.into_inner());
            let v = locked(&self.view);
            index.position(&v.rows, uid, &old.headword).and_then(|at| {
                let near = if at + 1 < v.rows.len() { at + 1 } else { at.checked_sub(1)? };
                index.rows(&v.rows, near, 1).pop().map(|r| r.0)
            })
        };
        self.apply(&mut project, &format!("Delete \u{201c}{}\u{201d}", old.headword), &[Edit::DeleteEntry { uid }], [old.headword].into(), next)
    }

    /// The entries in these rows; `None` when the list isn't the one they were picked from any more.
    fn picked(&self, rows: &Rows) -> Option<Picked> {
        let index = self.index.read().unwrap_or_else(|e| e.into_inner());
        let v = locked(&self.view);
        if v.gen != rows.gen {
            return None;
        }
        let at: BTreeSet<usize> = rows.ranges.iter().flat_map(|&(from, to)| from..to.saturating_add(1).min(v.rows.len())).collect();
        let of = |i: usize| index.rows(&v.rows, i, 1).pop().map(|r| (r.0, r.1));
        let (first, last) = (at.first().copied().unwrap_or(0), at.last().map_or(0, |l| l + 1));
        let next = if last < v.rows.len() { of(last) } else { first.checked_sub(1).and_then(of) };
        Some(Picked { entries: at.into_iter().filter_map(of).collect(), next: next.map(|n| n.0) })
    }

    /// Gives the entries in these rows a status and shows the entry `show`. `None` when the rows
    /// are of an older list.
    pub fn set_status_of(&self, rows: &Rows, status: Status, show: Option<Uuid>, job: &dyn Job) -> Result<Option<Changed>> {
        let mut project = locked(&self.project);
        let Some(Picked { entries: picked, .. }) = self.picked(rows) else { return Ok(None) };
        let edits: Vec<Edit> = picked.iter().map(|e| Edit::SetStatus { uid: e.0, status: status.into() }).collect();
        project.db_mut().apply_with(&format!("Status of {}", counted(edits.len())), &edits, job)?;
        self.changed(&mut project, picked.into_iter().map(|e| e.1).collect(), show).map(Some)
    }

    /// Deletes the entries in these rows. The entry `show` is shown next, or the one after them if
    /// it is deleted too.
    pub fn delete_of(&self, rows: &Rows, show: Option<Uuid>, job: &dyn Job) -> Result<Option<Changed>> {
        let mut project = locked(&self.project);
        let Some(Picked { entries: picked, next }) = self.picked(rows) else { return Ok(None) };
        let edits: Vec<Edit> = picked.iter().map(|e| Edit::DeleteEntry { uid: e.0 }).collect();
        project.db_mut().apply_with(&format!("Delete {}", counted(edits.len())), &edits, job)?;
        let show = show.filter(|s| picked.iter().all(|e| e.0 != *s)).or(next);
        self.changed(&mut project, picked.into_iter().map(|e| e.1).collect(), show).map(Some)
    }

    /// Gives the entries of one headword a new order.
    pub fn reorder(&self, headword: &str, order: &[Uuid], show: Uuid) -> Result<Changed> {
        let edit = Edit::Reorder { headword: headword.into(), order: order.to_vec() };
        self.apply(&mut locked(&self.project), &format!("Order of \u{201c}{headword}\u{201d}"), &[edit], [headword.to_owned()].into(), Some(show))
    }

    fn apply(&self, project: &mut Project, label: &str, edits: &[Edit], headwords: BTreeSet<String>, show: Option<Uuid>) -> Result<Changed> {
        if !edits.is_empty() {
            project.db_mut().apply(label, edits)?;
        }
        self.changed(project, headwords, show)
    }

    /// An import can be a large step, so this and [`OpenProject::redo`] can be cancelled. A step that
    /// moved markup into the templates brings these back too. If the author changed one of them
    /// since, this fails with [`Error::ChangedOnDisk`], unless `overwrite`.
    pub fn undo(&self, overwrite: bool, job: &dyn Job) -> Result<Changed> {
        self.step(false, overwrite, job)
    }

    pub fn redo(&self, overwrite: bool, job: &dyn Job) -> Result<Changed> {
        self.step(true, overwrite, job)
    }

    fn step(&self, redo: bool, overwrite: bool, job: &dyn Job) -> Result<Changed> {
        let mut project = locked(&self.project);
        let before = project.db().imports()?;
        let uids = project.db().step_entries(redo)?;
        let nodes = project.db().step_contents(redo)?;
        let templates = project.templates()?;
        let make = |p: &mut Project| {
            let r = if redo { p.redo(overwrite, job) } else { p.undo(overwrite, job) };
            // Also after an error: the entries may have been changed before a file couldn't be written.
            let changed = p.templates()? != templates;
            if changed {
                self.new_renderer(p)?;
            }
            r.map(|_| changed)
        };
        if uids.len() > LARGE_STEP {
            let templates_changed = make(&mut project)?;
            self.index.write().unwrap_or_else(|e| e.into_inner()).read_again(project.db())?;
            let mut show = None;
            for &uid in uids.iter().take(LARGE_STEP) {
                if project.db().entry(uid)?.is_some() {
                    show = Some(uid);
                    break;
                }
            }
            let c = self.changed(&mut project, BTreeSet::new(), show)?;
            let c = self.with_node(&project, &nodes, c)?;
            return Ok(Changed { entries_changed: true, templates_changed, media_left: media_left(&project, &before)?, ..c });
        }
        let mut headwords = BTreeSet::new();
        // Before and after: a rename takes an entry from one headword to another.
        let mut note = |p: &Project| -> Result<Option<Uuid>> {
            let mut first = None;
            for &uid in &uids {
                if let Some(e) = p.db().entry(uid)? {
                    headwords.insert(e.headword);
                    first = first.or(Some(uid));
                }
            }
            Ok(first)
        };
        note(&project)?;
        let templates_changed = make(&mut project)?;
        let show = note(&project)?;
        let c = self.changed(&mut project, headwords, show)?;
        let c = self.with_node(&project, &nodes, c)?;
        Ok(Changed { templates_changed, media_left: media_left(&project, &before)?, ..c })
    }

    /// Brings the list up to date after a change to the entries of these headwords.
    fn changed(&self, project: &mut Project, headwords: BTreeSet<String>, show: Option<Uuid>) -> Result<Changed> {
        let mut index = self.index.write().unwrap_or_else(|e| e.into_inner());
        index.refresh(project.db(), &headwords)?;
        let gen = self.views.fetch_add(1, Ordering::SeqCst) + 1;
        let mut v = locked(&self.view);
        let rows = index.filter(&v.query, v.status, &|| false).unwrap_or_default();
        (v.gen, v.rows) = (gen, rows);
        let entry = show.map(|uid| detail(project.db(), uid)).transpose()?.flatten();
        let entries_changed = !headwords.is_empty();
        let position = entry.as_ref().and_then(|e| index.position(&v.rows, e.uid, &e.headword));
        let list = ListView { gen, total: v.rows.len(), first: index.rows(&v.rows, 0, FIRST_ROWS) };
        Ok(Changed { state: state(project)?, list, entries_changed, contents_changed: false, node: None, entry, position, templates_changed: false, media_left: None })
    }

    // The preview

    /// Makes the page a reader would show for the draft's headword, with the draft in it, and
    /// returns the path it is served under.
    pub fn preview(&self, d: &Draft, template: Option<&TemplateText>) -> Result<String> {
        let mut entries = Vec::new();
        {
            let project = locked(&self.project);
            let index = self.index.read().unwrap_or_else(|e| e.into_inner());
            let db = project.db();
            let number = |uid, headword: &str| index.number(uid, headword).unwrap_or(index.len()) as u32;
            let mut found = false;
            for e in db.entries_of(&d.headword)? {
                let text = if e.uid == d.uid { d.text.clone() } else { db.text(e.uid)?.unwrap_or_default() };
                found |= e.uid == d.uid;
                entries.push((number(e.uid, &e.headword), e.headword, text));
            }
            // Renamed but not saved: it will be the last of its new headword.
            if !found {
                entries.push((number(d.uid, &d.headword), d.headword.clone(), d.text.clone()));
            }
        }
        let path = self.show_page(&entries, template);
        *locked(&self.shown) = Some(Arc::new(Shown { uid: d.uid, entries, template: template.cloned() }));
        Ok(path)
    }

    fn render(&self, entries: &[(u32, String, String)], template: Option<&TemplateText>, host: &HostPage) -> String {
        self.renderer.read().unwrap_or_else(|e| e.into_inner()).page(entries, template.map(|t| (t.part.as_str(), t.text.as_str())), host)
    }

    /// Why a build would refuse the draft or the views, which only happens to entries in JSON.
    pub fn text_problem(&self, d: &Draft, template: Option<&TemplateText>) -> Option<TextProblem> {
        self.renderer.read().unwrap_or_else(|e| e.into_inner()).problem(&d.headword, &d.text, template.map(|t| (t.part.as_str(), t.text.as_str())))
    }

    /// The entry the preview shows.
    pub(crate) fn shown(&self) -> Option<Uuid> {
        locked(&self.shown).as_ref().map(|s| s.uid)
    }

    /// The page the preview shows, as another place would show it.
    pub(crate) fn shown_page(&self, host: &HostPage) -> Option<String> {
        let shown = locked(&self.shown).clone()?;
        Some(self.render(&shown.entries, shown.template.as_ref(), host))
    }

    /// The entry a link leads to and its page, from what is saved.
    pub(crate) fn linked_page(&self, link: &str, of_contents: bool, host: &HostPage) -> Result<Option<(LinkedTo, String)>> {
        let to = if of_contents { self.find_contents_link(link)?.and_then(|l| l.to) } else { self.find_link(link)? };
        let Some(to) = to else { return Ok(None) };
        let entries = self.saved_entries(&locked(&self.project), to.uid)?;
        Ok(entries.map(|e| (to, self.render(&e, None, host))))
    }

    /// All entries of an entry's headword, as a page needs them.
    fn saved_entries(&self, project: &Project, uid: Uuid) -> Result<Option<Vec<(u32, String, String)>>> {
        let index = self.index.read().unwrap_or_else(|e| e.into_inner());
        let db = project.db();
        let Some(e) = db.entry(uid)? else { return Ok(None) };
        let mut all = Vec::new();
        for e in db.entries_of(&e.headword)? {
            all.push((index.number(e.uid, &e.headword).unwrap_or(index.len()) as u32, e.headword, db.text(e.uid)?.unwrap_or_default()));
        }
        Ok(Some(all))
    }

    /// Makes a page and returns the path it is served under.
    fn show_page(&self, entries: &[(u32, String, String)], template: Option<&TemplateText>) -> String {
        self.keep_page(self.render(entries, template, &host_page(&base_path(self.id))))
    }

    /// Keeps a page to be served, and returns the path for it.
    fn keep_page(&self, page: String) -> String {
        let n = self.page_count.fetch_add(1, Ordering::SeqCst) + 1;
        let mut pages = locked(&self.pages);
        pages.push((n, page));
        let extra = pages.len().saturating_sub(3);
        pages.drain(..extra);
        format!("{}page/{n}", base_path(self.id))
    }

    /// Answers a request from the preview. `path` is what follows the project's id.
    pub(crate) fn serve(&self, path: &str) -> Preview {
        if let Some(n) = path.strip_prefix("page/").and_then(|n| n.parse::<u64>().ok()) {
            let pages = locked(&self.pages);
            return match pages.iter().find(|p| p.0 == n) {
                Some((_, page)) => Preview { status: 200, content_type: "text/html; charset=utf-8", body: page.clone().into_bytes(), is_page: true },
                None => Preview::missing(),
            };
        }
        self.serve_media(path)
    }

    /// Answers a request for `res/<path>` or `sound/<path>`.
    pub(crate) fn serve_media(&self, path: &str) -> Preview {
        let media = self.media.read().unwrap_or_else(|e| e.into_inner()).clone();
        match path.strip_prefix("res/").or_else(|| path.strip_prefix("sound/")).and_then(|p| media.read(&format!("res://{p}"))) {
            Some((path, body)) => {
                if path.to_ascii_lowercase().ends_with(".spx") {
                    if let Some(body) = to_wav(&body) {
                        return Preview { status: 200, content_type: "audio/wav", body, is_page: false };
                    }
                }
                Preview { status: 200, content_type: content_type(&path), body, is_page: false }
            }
            None => Preview::missing(),
        }
    }

    // Importing into the project

    /// What the author has to say about these files before they can be compared.
    pub fn look_at_source(&self, files: &[PathBuf]) -> Result<SourceLook> {
        self.session()?;
        look_at(&locked(&self.project), files)
    }

    /// Compares a source with the project as it is saved. Nothing changes, and the editor can go on
    /// meanwhile. The comparison there was before is given up.
    pub fn compare(&self, files: Vec<PathBuf>, relation: SourceRelation, job: &dyn Job) -> Result<ComparisonView> {
        self.session()?;
        let new = Comparing::new(&Project::open_with(&self.manifest, Mode::Read, job)?, files, relation, None, job)?;
        let view = new.view();
        *locked(&self.comparison) = Some(new);
        Ok(view)
    }

    /// Compares the same source once more, after the project was edited. Choices are kept where they
    /// still fit.
    pub fn compare_again(&self, job: &dyn Job) -> Result<ComparisonView> {
        let mut held = locked(&self.comparison);
        let old = held.as_ref().ok_or_else(no_comparison)?;
        let new = self.again(old, job)?;
        let view = new.view();
        *held = Some(new);
        Ok(view)
    }

    fn again(&self, old: &Comparing, job: &dyn Job) -> Result<Comparing> {
        let (files, relation) = old.source();
        Comparing::new(&Project::open_with(&self.manifest, Mode::Read, job)?, files, relation, Some(&old.c), job)
    }

    /// Lists the entries or redirects of a group whose headword or key matches `query`.
    pub fn compared(&self, redirects: bool, group: Group, query: &str, how: Match) -> Result<ComparedList> {
        let mut held = locked(&self.comparison);
        let x = held.as_mut().ok_or_else(no_comparison)?;
        let query = Query::new(query, how, x.rules())?;
        Ok(x.list(redirects, group, &query, FIRST_ROWS))
    }

    /// Rows of that list; `None` when `gen` isn't the newest any more.
    pub fn compared_rows(&self, gen: u64, start: usize, count: usize) -> Option<Vec<ComparedRow>> {
        locked(&self.comparison).as_ref()?.rows(gen, start, count.min(MAX_ROWS))
    }

    /// Chooses for the rows in these ranges, each from its first to its last.
    pub fn choose(&self, gen: u64, ranges: &[(usize, usize)], choice: Choice) -> Result<Option<Chosen>> {
        locked(&self.comparison).as_mut().ok_or_else(no_comparison)?.choose(gen, ranges, choice, FIRST_ROWS)
    }

    /// Both texts of the entry in a row.
    pub fn compared_texts(&self, gen: u64, row: usize) -> Result<Option<ComparedTexts>> {
        let held = locked(&self.comparison);
        held.as_ref().ok_or_else(no_comparison)?.texts(&locked(&self.project), gen, row)
    }

    /// Makes the page the source's entry in a row would be in this project, and returns its path.
    pub fn compared_preview(&self, gen: u64, row: usize) -> Result<Option<String>> {
        let Some(t) = self.compared_texts(gen, row)? else { return Ok(None) };
        Ok(t.theirs.map(|text| self.show_page(&[(0, t.headword, text)], None)))
    }

    /// Imports what is chosen, as one step for undo. The interface has to start afresh with the
    /// project after this. `media`: also the source's; `review`: all entries that get a text from
    /// the source need review.
    pub fn import_compared(&self, media: bool, review: bool, job: &dyn Job) -> Result<Imported> {
        let mut held = locked(&self.comparison);
        let x = held.as_mut().ok_or_else(no_comparison)?;
        let left_out = if media { None } else { x.c.media.take() };
        let done = {
            let mut project = locked(&self.project);
            let revision = project.db().revision()?;
            let r = project.update(&x.c, review, job);
            // An error may also come after the entries were written.
            if project.db().revision()? != revision || r.as_ref().is_ok_and(|u| u.number.is_some()) {
                self.reload(&project)?;
            }
            r
        };
        x.c.media = x.c.media.take().or(left_out);
        match done {
            Ok(u) => {
                *held = None;
                Ok(Imported { done: Some(u.into()), again: None })
            }
            Err(Error::Outdated(_)) => {
                let new = self.again(x, job)?;
                let view = new.view();
                *held = Some(new);
                Ok(Imported { done: None, again: Some(view) })
            }
            Err(e) => Err(e),
        }
    }

    pub fn end_comparison(&self) {
        *locked(&self.comparison) = None;
    }

    // Renaming, with the links

    /// What leads to a headword in the project as it is saved. The editor can go on meanwhile.
    pub fn links_to(&self, headword: &str, job: &dyn Job) -> Result<LinksView> {
        Ok(links_to(&Project::open_with(&self.manifest, Mode::Read, job)?, headword, job)?.into())
    }

    /// Gives an entry, or with `all` every entry of its headword, another one. `follow`: the links
    /// and redirects that lead to the old one lead to the new one then.
    pub fn rename(&self, uid: Uuid, headword: &str, all: bool, follow: bool, job: &dyn Job) -> Result<BulkDone> {
        let mut project = locked(&self.project);
        let old = project.db().entry(uid)?.ok_or(Error::NotFound(uid))?.headword;
        let these = if all { project.db().entries_of(&old)?.into_iter().map(|e| e.uid).collect() } else { vec![uid] };
        let renames: Vec<_> = these.into_iter().map(|u| (u, headword.to_owned())).collect();
        let done = project.rename(&format!("Rename \u{201c}{old}\u{201d}"), &renames, if follow { Links::Follow } else { Links::Keep }, job)?;
        Ok(BulkDone::renamed(self.changed(&mut project, [old, headword.to_owned()].into(), Some(uid))?, done))
    }

    /// Leads the links and redirects to one headword to another. No entry is renamed.
    pub fn relink(&self, from: &str, to: &str, show: Option<Uuid>, job: &dyn Job) -> Result<BulkDone> {
        let mut project = locked(&self.project);
        let done = project.relink(&format!("Links to \u{201c}{to}\u{201d}"), from, to, job)?;
        Ok(BulkDone::renamed(self.changed(&mut project, BTreeSet::new(), show)?, done))
    }

    // Finding and replacing

    /// Looks for something in the project as it is saved. Nothing changes, and the editor can go on
    /// meanwhile. `None` when the rows to search are of an older list. What was found before is given up.
    pub fn search(&self, search: Search, job: &dyn Job) -> Result<Option<FoundView>> {
        self.session()?;
        let only = match &search.only {
            Some(rows) => {
                let Some(Picked { entries: picked, .. }) = self.picked(rows) else { return Ok(None) };
                Some(picked.into_iter().map(|e| e.0).collect::<HashSet<Uuid>>())
            }
            None => None,
        };
        let new = Finding::new(&Project::open_with(&self.manifest, Mode::Read, job)?, search, only, job)?;
        let view = new.view(FIRST_ROWS);
        *locked(&self.finding) = Some(new);
        Ok(Some(view))
    }

    /// Rows of what was found; `None` when `gen` isn't the newest any more.
    pub fn found_rows(&self, gen: u64, start: usize, count: usize) -> Option<Vec<FoundRow>> {
        locked(&self.finding).as_ref()?.rows(gen, start, count.min(MAX_ROWS))
    }

    /// Takes the rows in these ranges in or leaves them out. The rows get a new number.
    pub fn choose_found(&self, gen: u64, ranges: &[(usize, usize)], on: bool) -> Result<Option<FoundView>> {
        let mut held = locked(&self.finding);
        let f = held.as_mut().ok_or_else(no_finding)?;
        Ok(f.choose(gen, ranges, on).then(|| f.view(FIRST_ROWS)))
    }

    /// The text of the entry in a row, and what would become of it.
    pub fn found_texts(&self, gen: u64, row: usize) -> Result<Option<FoundTexts>> {
        let held = locked(&self.finding);
        held.as_ref().ok_or_else(no_finding)?.texts(&locked(&self.project), gen, row)
    }

    /// Replaces what was found and not left out, as one step for undo. `follow`, for headwords: the
    /// links and redirects to an old one follow, unless something else has it too.
    pub fn replace_found(&self, follow: bool, show: Option<Uuid>, job: &dyn Job) -> Result<Replaced> {
        let mut held = locked(&self.finding);
        let f = held.as_ref().ok_or_else(no_finding)?;
        let done = {
            let mut project = locked(&self.project);
            if f.search.headwords { self.replace_headwords(&mut project, f, follow, show, job) } else { self.replace_texts(&mut project, f, show, job) }
        };
        match done {
            Ok(done) => {
                *held = None;
                Ok(Replaced { done: Some(done), again: None })
            }
            Err(Error::Outdated(_)) => {
                let new = f.again(&Project::open_with(&self.manifest, Mode::Read, job)?, job)?;
                let view = new.view(FIRST_ROWS);
                *held = Some(new);
                Ok(Replaced { done: None, again: Some(view) })
            }
            Err(e) => Err(e),
        }
    }

    fn replace_texts(&self, project: &mut Project, f: &Finding, show: Option<Uuid>, job: &dyn Job) -> Result<BulkDone> {
        let found = f.chosen();
        let (entries, times) = project.replace(&format!("Replace in {}", counted(found.len())), &f.replacer, &found, job)?;
        // The list shows no texts.
        let changed = Changed { entries_changed: true, ..self.changed(project, BTreeSet::new(), show)? };
        Ok(BulkDone { times, ..BulkDone::renamed(changed, odix_project::bulk::Renamed { entries, ..Default::default() }) })
    }

    fn replace_headwords(&self, project: &mut Project, f: &Finding, follow: bool, show: Option<Uuid>, job: &dyn Job) -> Result<BulkDone> {
        let found = f.renames();
        if project.db().revision()? != f.revision {
            for (uid, old, _) in &found {
                check_job(job)?;
                if project.db().entry(*uid)?.is_none_or(|e| e.headword != *old) {
                    return Err(Error::Outdated("an entry was renamed or deleted since the search".into()));
                }
            }
        }
        let headwords = found.iter().flat_map(|(_, old, new)| [old.clone(), new.clone()]).collect();
        let renames: Vec<_> = found.into_iter().map(|(uid, _, new)| (uid, new)).collect();
        let done = project.rename(&format!("Rename {}", counted(renames.len())), &renames, if follow { Links::FollowIfFree } else { Links::Keep }, job)?;
        Ok(BulkDone::renamed(self.changed(project, headwords, show)?, done))
    }

    // Moving markup that entries share into the templates

    /// Looks for markup that entries have in common at their start and end, in the project as it is
    /// saved. Nothing changes, and the editor can go on meanwhile. What was chosen after an earlier
    /// search is kept where it still fits.
    pub fn find_shared(&self, job: &dyn Job) -> Result<SharedView> {
        self.session()?;
        let mut held = locked(&self.sharing);
        let p = Project::open_with(&self.manifest, Mode::Read, job)?;
        let new = held.as_ref().map_or_else(|| Sharing::new(&p, job), |old| old.again(&p, job))?;
        let view = new.view()?;
        *held = Some(new);
        Ok(view)
    }

    /// Chooses for a part; `None` when it is of an older search. See [`Sharing::choose`].
    pub fn choose_shared(&self, search: u64, part: usize, on: bool, place: Place, to_all: bool) -> Result<Option<SharedView>> {
        let mut held = locked(&self.sharing);
        let s = held.as_mut().ok_or_else(no_sharing)?;
        s.choose(search, part, on, place, to_all)?.then(|| s.view()).transpose()
    }

    /// The text of an entry as it is saved, and what would become of it.
    pub fn shared_texts(&self, uid: Uuid) -> Result<Option<FoundTexts>> {
        let held = locked(&self.sharing);
        let plan = held.as_ref().ok_or_else(no_sharing)?.plan()?;
        let Some(before) = locked(&self.project).db().text(uid)? else { return Ok(None) };
        Ok(Some(FoundTexts { after: plan.and_then(|p| p.text(&before)).unwrap_or_else(|| before.clone()), before }))
    }

    /// Makes the page of an entry as it would be, and returns its path.
    pub fn shared_preview(&self, uid: Uuid) -> Result<Option<String>> {
        let held = locked(&self.sharing);
        let plan = held.as_ref().ok_or_else(no_sharing)?.plan()?;
        let project = locked(&self.project);
        let Some(mut entries) = self.saved_entries(&project, uid)? else { return Ok(None) };
        let Some(plan) = plan else { return Ok(Some(self.show_page(&entries, None))) };
        for (_, _, text) in &mut entries {
            if let Some(new) = plan.text(text) {
                *text = new;
            }
        }
        let page = Renderer::new(project.manifest(), &plan.templates, project.views()?).page(&entries, None, &host_page(&base_path(self.id)));
        Ok(Some(self.keep_page(page)))
    }

    /// The entries that lack a part, in the project as it is saved now; `None` when the part is of an
    /// older search.
    pub fn lacking_shared(&self, search: u64, part: usize, job: &dyn Job) -> Result<Option<SharedLacking>> {
        let found = match &*locked(&self.sharing) {
            Some(s) if s.search == search => s.found.clone(),
            _ => return Ok(None),
        };
        // Not while holding anything: this reads all texts.
        let p = Project::open_with(&self.manifest, Mode::Read, job)?;
        let all = found.lacking(&p, part, job)?;
        let mut first = Vec::new();
        for &uid in all.iter().take(MAX_ROWS) {
            first.extend(p.db().entry(uid)?.map(|e| (uid, e.headword)));
        }
        Ok(Some(SharedLacking { total: all.len(), first }))
    }

    /// Moves what is chosen into the templates, as one step for undo, after a snapshot.
    pub fn move_shared(&self, show: Option<Uuid>, job: &dyn Job) -> Result<SharedMoved> {
        let mut held = locked(&self.sharing);
        let s = held.as_ref().ok_or_else(no_sharing)?;
        let done = {
            let mut project = locked(&self.project);
            let r = project.move_shared("Move shared parts into the templates", &s.found, &s.choices(), job);
            // Also after an error: the entries may have been changed before a file couldn't be written.
            self.new_renderer(&project)?;
            // The list shows no texts.
            r.and_then(|m| {
                let changed = Changed { entries_changed: true, templates_changed: true, ..self.changed(&mut project, BTreeSet::new(), show)? };
                Ok(SharedDone { changed, entries: m.entries, templates: m.templates.into_iter().map(str::to_owned).collect() })
            })
        };
        match done {
            Ok(done) => {
                *held = None;
                Ok(SharedMoved { done: Some(done), again: None })
            }
            Err(Error::Outdated(_)) => {
                let new = s.again(&Project::open_with(&self.manifest, Mode::Read, job)?, job)?;
                let view = new.view()?;
                *held = Some(new);
                Ok(SharedMoved { done: None, again: Some(view) })
            }
            Err(e) => Err(e),
        }
    }

    pub fn end_shared(&self) {
        *locked(&self.sharing) = None;
    }

    // Building

    /// Builds the project as it is saved. The editor can go on meanwhile.
    pub fn build(&self, profile: Option<String>, job: &dyn Job) -> Result<Generation> {
        // Not while holding the project: a build opens it itself.
        let b = build::build(&self.manifest, &BuildOptions { profile, ..Default::default() }, job)?;
        Ok(Generation::from(&b))
    }

    // Publishing

    /// Builds the project as it is saved and checks just that, to be published next.
    pub fn prepare_publish(&self, profile: Option<String>, choices: PublishChoices, job: &dyn Job) -> Result<PublishCheck> {
        *locked(&self.ready) = None;
        let mut b = build::build(&self.manifest, &BuildOptions { profile, out: None, check: true, no_media: !choices.media, minify: choices.minify }, job)?;
        let (found, r) = b.checked.take().ok_or_else(|| Error::Invalid("the build was not checked".into()))?;
        let out = PublishCheck {
            build: Generation::from(&b),
            check: found.into(),
            unset: r.unset.into_iter().map(str::to_owned).collect(),
            draft: r.draft,
            needs_review: r.needs_review,
            no_full_text: r.no_full_text,
            no_media: r.no_media,
            media_reused: b.media_reused,
            not_minified: choices.minify && !b.minified,
            keeps_space: r.keeps_space,
        };
        *locked(&self.ready) = Some(b.generation);
        Ok(out)
    }

    /// Puts the build that was prepared in a new folder in `to`, and returns that folder. `day` is
    /// today where the author is.
    pub fn publish(&self, to: &Path, day: &str, job: &dyn Job) -> Result<String> {
        let ready = locked(&self.ready).clone().ok_or_else(|| Error::Invalid("there is no build to publish".into()))?;
        let done = publish(&self.manifest, &ready, to, day, job)?;
        let folder = done.odix.parent().unwrap_or(to).to_owned();
        *locked(&self.ready) = None;
        let text = folder.display().to_string();
        *locked(&self.published) = Some(folder);
        Ok(text)
    }

    /// The folder that was published last, if it is still there.
    pub fn published_folder(&self) -> Result<PathBuf> {
        locked(&self.published).clone().filter(|f| f.is_dir()).ok_or_else(|| Error::Invalid("the published folder is not there any more".into()))
    }

    // Redirects

    /// The redirects whose key or target contains `query`, and where `show` is among them.
    pub fn redirects(&self, query: &str, show: Option<Uuid>) -> Result<RedirectView> {
        let project = locked(&self.project);
        let index = self.index.read().unwrap_or_else(|e| e.into_inner());
        locked(&self.redirects).view(project.db(), &index, &project.manifest().dictionary.key_rules(), query, show, FIRST_ROWS)
    }

    /// Rows of the redirects' view `gen`; `None` when it isn't the newest any more.
    pub fn redirect_rows(&self, gen: u64, start: usize, count: usize) -> Option<Vec<RedirectRow>> {
        let rules = locked(&self.project).manifest().dictionary.key_rules();
        let index = self.index.read().unwrap_or_else(|e| e.into_inner());
        locked(&self.redirects).rows(&index, &rules, gen, start, count.min(MAX_ROWS))
    }

    /// Adds a redirect and returns its id with the change. `anchor` is the place in the entry, as it
    /// was typed: with or without its `#`, or empty for the entry's start.
    pub fn add_redirect(&self, key: &str, target: RedirectTarget, anchor: &str) -> Result<(Uuid, Changed)> {
        let uid = Uuid::now_v7();
        let mut edits = vec![Edit::AddRedirect { uid, key: key.into(), target: target.into() }];
        edits.extend(typed_anchor(anchor).map(|a| Edit::SetAnchor { uid, anchor: Some(a) }));
        Ok((uid, self.apply(&mut locked(&self.project), &format!("Add redirect \u{201c}{key}\u{201d}"), &edits, BTreeSet::new(), None)?))
    }

    pub fn set_redirect(&self, uid: Uuid, key: &str, target: RedirectTarget, anchor: &str) -> Result<Changed> {
        let mut project = locked(&self.project);
        let (old, target) = (project.db().redirect(uid)?.ok_or(Error::NotFound(uid))?, Target::from(target));
        let anchor = typed_anchor(anchor);
        let mut edits = Vec::new();
        if old.key != key || old.target != target {
            edits.push(Edit::SetRedirect { uid, key: key.into(), target });
        }
        if old.anchor != anchor {
            edits.push(Edit::SetAnchor { uid, anchor });
        }
        self.apply(&mut project, &format!("Edit redirect \u{201c}{key}\u{201d}"), &edits, BTreeSet::new(), None)
    }

    pub fn delete_redirect(&self, uid: Uuid) -> Result<Changed> {
        let mut project = locked(&self.project);
        let old = project.db().redirect(uid)?.ok_or(Error::NotFound(uid))?;
        self.apply(&mut project, &format!("Delete redirect \u{201c}{}\u{201d}", old.key), &[Edit::DeleteRedirect { uid }], BTreeSet::new(), None)
    }

    // Contents trees

    /// Calls `f` with the contents trees and with what says whether anything has a word.
    fn with_contents<T>(&self, project: &Project, f: impl FnOnce(&mut Contents, &NormProfile, &dyn Fn(&str) -> bool) -> Result<T>) -> Result<T> {
        let rules = project.manifest().dictionary.key_rules();
        let index = self.index.read().unwrap_or_else(|e| e.into_inner());
        // Most trees have no word that isn't an entry, and then nobody needs the redirects.
        let has = |w: &str| {
            index.find(w).is_some() || {
                let mut redirects = locked(&self.redirects);
                redirects.load(project.db()).is_ok() && redirects.has(&rules.normalize(w))
            }
        };
        f(&mut locked(&self.contents), &rules, &has)
    }

    /// The contents trees as far as they are open, or the nodes that `query` is in. What is above the
    /// node `show` is opened.
    pub fn contents(&self, query: &str, show: Option<Uuid>) -> Result<ContentsView> {
        let project = locked(&self.project);
        self.with_contents(&project, |c, rules, has| c.view(project.db(), rules, has, query, show, FIRST_ROWS))
    }

    /// Lines of the contents trees' view `gen`; `None` when it isn't the newest any more.
    pub fn contents_rows(&self, gen: u64, start: usize, count: usize) -> Result<Option<Vec<ContentsRow>>> {
        self.with_contents(&locked(&self.project), |c, _, has| Ok(c.rows(has, gen, start, count.min(MAX_ROWS))))
    }

    /// Shows or hides what is below a node, or below all of them, and lists the trees anew. `all`:
    /// also what is further down. `show` as in [`OpenProject::contents`].
    pub fn open_contents(&self, node: Option<Uuid>, open: bool, all: bool, show: Option<Uuid>) -> Result<ContentsView> {
        let project = locked(&self.project);
        self.with_contents(&project, |c, rules, has| {
            c.set_open(project.db(), node, open, all)?;
            c.view(project.db(), rules, has, "", show, FIRST_ROWS)
        })
    }

    /// What was typed for a node, with its word looked up as an import does it.
    fn contents_node(&self, project: &Project, t: &ContentsText, was: Option<&ContentsNode>) -> Result<ContentsNode> {
        let some = |s: &str| Some(s.trim()).filter(|s| !s.is_empty()).map(str::to_owned);
        let mut anchor = typed_anchor(&t.anchor);
        let target = match (t.entry, some(&t.word)) {
            (Some(uid), _) => Some(NodeTarget::Entry(uid)),
            (None, None) => None,
            (None, Some(word)) => {
                let index = match was.and_then(|w| w.target.as_ref()) {
                    Some(NodeTarget::Word(w, index)) if *w == word => *index,
                    _ => None,
                };
                let mut to = self.lead_in(project, &word)?;
                if to.is_none() && anchor.is_none() {
                    for (w, a) in anchors::ways(&word) {
                        to = self.lead_in(project, w)?.map(|to| LinkedTo { anchor: Some(a.to_owned()), ..to });
                        if to.is_some() {
                            break;
                        }
                    }
                }
                Some(match to {
                    None => NodeTarget::Word(word, index),
                    Some(to) => {
                        anchor = anchor.or(to.anchor);
                        let wanted = match index {
                            Some(i) => detail(project.db(), to.uid)?.and_then(|e| e.siblings.get(i as usize).copied()),
                            None => None,
                        };
                        NodeTarget::Entry(wanted.unwrap_or(to.uid))
                    }
                })
            }
        };
        Ok(ContentsNode { title: some(&t.title), target, anchor, slug: some(&t.slug), expanded: t.expanded })
    }

    fn change_contents(&self, project: &mut Project, label: &str, edit: Edit, show: Option<Uuid>) -> Result<Changed> {
        let c = self.apply(project, label, &[edit], BTreeSet::new(), None)?;
        Ok(Changed { contents_changed: true, node: show, ..c })
    }

    /// A change after which one of these nodes is to be shown.
    fn with_node(&self, project: &Project, nodes: &[Uuid], c: Changed) -> Result<Changed> {
        if nodes.is_empty() {
            return Ok(c);
        }
        let node = {
            let mut contents = locked(&self.contents);
            let mut there = None;
            for &n in nodes.iter().take(LARGE_STEP) {
                if contents.about(project.db(), n)?.is_some() {
                    there = Some(n);
                    break;
                }
            }
            there
        };
        Ok(Changed { contents_changed: true, node, ..c })
    }

    fn about_node(&self, project: &Project, node: Uuid) -> Result<(String, usize)> {
        locked(&self.contents).about(project.db(), node)?.ok_or(Error::NotFound(node))
    }

    /// Adds a node at a place seen from another one, or a tree behind all others.
    pub fn add_contents(&self, at: Option<(Uuid, Spot)>, text: &ContentsText) -> Result<Changed> {
        let mut project = locked(&self.project);
        let (parent, before) = match at {
            None => (None, None),
            Some((at, spot)) => locked(&self.contents).spot(project.db(), at, spot)?.ok_or(Error::NotFound(at))?,
        };
        let (uid, node) = (Uuid::now_v7(), self.contents_node(&project, text, None)?);
        let name = if text.title.trim().is_empty() { text.word.trim() } else { text.title.trim() };
        self.change_contents(&mut project, &format!("Add \u{201c}{name}\u{201d} to the contents"), Edit::AddNode { uid, parent, before, node }, Some(uid))
    }

    pub fn set_contents(&self, node: Uuid, text: &ContentsText) -> Result<Changed> {
        let mut project = locked(&self.project);
        let old = project.db().contents_node(node)?.ok_or(Error::NotFound(node))?;
        let (name, _) = self.about_node(&project, node)?;
        let new = self.contents_node(&project, text, Some(&old))?;
        self.change_contents(&mut project, &format!("Edit \u{201c}{name}\u{201d} in the contents"), Edit::SetNode { uid: node, node: new }, Some(node))
    }

    /// Moves a node with everything below it to a place seen from another one.
    pub fn move_contents(&self, node: Uuid, at: Uuid, spot: Spot) -> Result<Changed> {
        let mut project = locked(&self.project);
        let to = locked(&self.contents).spot(project.db(), at, spot)?.ok_or(Error::NotFound(at))?;
        self.move_node(&mut project, node, to)
    }

    /// Moves a node one step. `None` when there is no way for it.
    pub fn shift_contents(&self, node: Uuid, shift: Shift) -> Result<Option<Changed>> {
        let mut project = locked(&self.project);
        let to = locked(&self.contents).shifted(project.db(), node, shift)?;
        to.map(|to| self.move_node(&mut project, node, to)).transpose()
    }

    fn move_node(&self, project: &mut Project, uid: Uuid, (parent, before): (Option<Uuid>, Option<Uuid>)) -> Result<Changed> {
        let (name, _) = self.about_node(project, uid)?;
        self.change_contents(project, &format!("Move \u{201c}{name}\u{201d} in the contents"), Edit::MoveNode { uid, parent, before }, Some(uid))
    }

    /// Deletes a node with everything below it. The one after it is shown next, or the one before it
    /// or above it.
    pub fn delete_contents(&self, node: Uuid) -> Result<Changed> {
        let mut project = locked(&self.project);
        let (name, below) = self.about_node(&project, node)?;
        let next = {
            let mut c = locked(&self.contents);
            let db = project.db();
            match c.spot(db, node, Spot::After)?.and_then(|s| s.1) {
                Some(n) => Some(n),
                None => c.before(db, node)?,
            }
        };
        let label = match below {
            0 => format!("Delete \u{201c}{name}\u{201d} from the contents"),
            n => format!("Delete \u{201c}{name}\u{201d} and {n} below it from the contents"),
        };
        self.change_contents(&mut project, &label, Edit::DeleteNode { uid: node }, next)
    }

    /// Where a link `toc://slug` leads. `None` when no node has the slug.
    pub fn find_contents_link(&self, slug: &str) -> Result<Option<ContentsLink>> {
        let project = locked(&self.project);
        let Some((node, n)) = project.db().node_of_slug(slug.trim_end_matches('/'))? else { return Ok(None) };
        let to = match &n.target {
            Some(NodeTarget::Entry(uid)) => project.db().entry(*uid)?.map(|e| LinkedTo { uid: e.uid, anchor: n.anchor.clone() }),
            Some(NodeTarget::Word(word, _)) => {
                let text = ContentsText { word: word.clone(), anchor: n.anchor.clone().unwrap_or_default(), ..Default::default() };
                match self.contents_node(&project, &text, Some(&n))? {
                    ContentsNode { target: Some(NodeTarget::Entry(uid)), anchor, .. } => Some(LinkedTo { uid, anchor }),
                    _ => None,
                }
            }
            None => None,
        };
        Ok(Some(ContentsLink { node, to }))
    }

    /// The node a line of the check is about. `lost`: it is one that leads nowhere.
    pub fn contents_of_line(&self, line: &str, lost: bool) -> Result<Option<Uuid>> {
        let project = locked(&self.project);
        self.with_contents(&project, |c, _, has| c.of_line(project.db(), has, line, lost))
    }

    /// Puts the trees of a file in the place of those there are.
    pub fn import_contents(&self, file: &Path, job: &dyn Job) -> Result<ContentsImported> {
        let toc = Toc::read(file)?;
        if toc.trees.is_empty() {
            return Err(Error::Invalid("there are no contents trees in the file".into()));
        }
        let mut project = locked(&self.project);
        let (report, _) = project.set_toc(&toc, job)?;
        let changed = self.changed(&mut project, BTreeSet::new(), None)?;
        Ok(ContentsImported { changed: Changed { contents_changed: true, ..changed }, report: ContentsReport::from(&report) })
    }

    /// Writes the trees into a file and returns what it can't have: nodes whose entry was deleted,
    /// which are headings there, and trees without nodes.
    pub fn export_contents(&self, file: &Path) -> Result<Vec<String>> {
        let toc = locked(&self.project).toc()?.ok_or_else(|| Error::Invalid("the project has no contents trees".into()))?;
        std::fs::write(file, toc.to_json()?).map_err(|e| Error::Io(file.into(), e))?;
        Ok(toc.incomplete)
    }

    pub fn remove_contents(&self, job: &dyn Job) -> Result<Changed> {
        let mut project = locked(&self.project);
        project.set_toc(&Toc::default(), job)?;
        Ok(Changed { contents_changed: true, ..self.changed(&mut project, BTreeSet::new(), None)? })
    }

    // Templates. They are files, so undo covers only what moving markup did to them.

    /// Makes the preview follow the templates and settings.
    fn new_renderer(&self, project: &Project) -> Result<()> {
        *self.renderer.write().unwrap_or_else(|e| e.into_inner()) = Renderer::new(project.manifest(), &project.templates()?, project.views()?);
        Ok(())
    }

    /// Every part, also those that are empty, as they are in the files now. For entries in JSON also
    /// the views; the one that every entry needs and the schema are always among them.
    pub fn templates(&self) -> Result<Vec<TemplateText>> {
        let project = locked(&self.project);
        // The preview follows a change made in another program too.
        self.new_renderer(&project)?;
        let t = project.templates()?;
        let mut all: Vec<_> = templates::PARTS.iter().map(|p| TemplateText { part: p.to_string(), text: templates::part(&t, p).clone() }).collect();
        if project.manifest().dictionary.content == ContentType::Json {
            let mut views = project.views()?.0;
            for name in [ENTRY, SCHEMA] {
                views.entry(name.into()).or_default();
            }
            all.extend(views.into_iter().map(|(name, text)| TemplateText { part: format!("{VIEWS}{name}"), text }));
        }
        Ok(all)
    }

    /// Saves a part or a view, unless its file isn't `old` any more. An empty text removes the file.
    /// Returns the text as it was saved.
    pub fn save_template(&self, new: &TemplateText, old: &str) -> Result<String> {
        let project = locked(&self.project);
        let text = match new.part.strip_prefix(VIEWS) {
            Some(name) => project.save_view(name, old, &new.text)?,
            None => project.save_template(&new.part, old, &new.text)?,
        };
        self.new_renderer(&project)?;
        Ok(text)
    }

    // Media

    /// The media sources, in the order they are searched. Reads what is in them.
    pub fn media(&self) -> Vec<MediaSource> {
        let (folder, m) = {
            let p = locked(&self.project);
            (p.folder().to_owned(), p.manifest().clone())
        };
        let new = Listing::read(&folder, &m.resources);
        *self.media.write().unwrap_or_else(|e| e.into_inner()) = Arc::new(Media::open(&folder, &m));
        let mut l = locked(&self.listing);
        *l = new;
        l.sources.clone()
    }

    /// The files whose path contains `query`, as they were when [`OpenProject::media`] was called.
    pub fn media_files(&self, query: &str) -> MediaFiles {
        locked(&self.listing).find(query)
    }

    /// Changes the manifest and makes the preview follow it.
    fn change_manifest(&self, project: &mut Project, m: Manifest, job: &dyn Job) -> Result<()> {
        let rules = |m: &Manifest| (m.dictionary.key_rules(), m.dictionary.content);
        let same = rules(&m) == rules(project.manifest());
        project.save_manifest(m, job)?;
        if !same {
            return self.reload(project);
        }
        self.new_renderer(project)?;
        *self.media.write().unwrap_or_else(|e| e.into_inner()) = Arc::new(Media::open(project.folder(), project.manifest()));
        Ok(())
    }

    /// Keeps only these sources, in this order. The files themselves are never touched.
    pub fn set_media(&self, paths: &[String]) -> Result<()> {
        let mut project = locked(&self.project);
        let mut m = project.manifest().clone();
        let mut old = std::mem::take(&mut m.resources);
        for p in paths {
            let at = old.iter().position(|r| r.path == *p).ok_or_else(|| Error::Invalid(format!("{p:?} is not one of the project's media sources")))?;
            m.resources.push(old.remove(at));
        }
        self.change_manifest(&mut project, m, &NoJob)
    }

    /// Adds a folder, ZIP or MDD file as the last source. What is outside the project's folder, and
    /// any MDD, is packed into a new ZIP in it.
    pub fn add_media_source(&self, from: &Path, job: &dyn Job) -> Result<()> {
        self.session()?;
        let io = |e| Error::Io(from.into(), e);
        let kind = resources::source_kind(from)?;
        let (real, root) = (from.canonicalize().map_err(io)?, self.folder().canonicalize().map_err(io)?);
        let inside = real.strip_prefix(&root).ok().and_then(|p| p.to_str()).map(|p| p.replace('\\', "/"));
        let (path, kind) = match (inside, kind) {
            (Some(p), _) if p.is_empty() || ["data", "build", "backups", ".work", "templates", "views", "user"].contains(&p.split('/').next().unwrap_or("")) => {
                return Err(Error::Invalid("this folder of the project has another purpose; choose one that holds only media".into()));
            }
            (Some(p), resources::SourceKind::Folder) => (p, ResourceKind::Folder),
            (Some(p), resources::SourceKind::Zip) => (p, ResourceKind::Zip),
            _ => {
                let stem = real.file_stem().map_or("media".into(), |s| s.to_string_lossy().into_owned());
                let free = |n: usize| if n == 1 { format!("{stem}.zip") } else { format!("{stem} {n}.zip") };
                let name = (1..).map(free).find(|n| !self.folder().join(n).exists()).expect("some name is free");
                let uuid = locked(&self.project).manifest().dictionary.uuid.to_string();
                // Not while holding the project: the editor goes on.
                resources::pack_with(&[real], &self.folder().join(&name), Some(&uuid), job, |_| {})?;
                (name, ResourceKind::Zip)
            }
        };
        let mut project = locked(&self.project);
        let mut m = project.manifest().clone();
        if m.resources.iter().any(|r| r.path == path) {
            return Err(Error::Invalid(format!("{path} is one of the media sources already")));
        }
        m.resources.push(Resource::new(kind, &path));
        self.change_manifest(&mut project, m, &NoJob)
    }

    /// The folder of a media source that is one, or that a library is in.
    pub fn media_folder(&self, source: &str) -> Result<PathBuf> {
        let link = locked(&self.project).manifest().resources.iter().find(|r| r.path == source && r.kind == ResourceKind::Library).cloned();
        match link {
            Some(r) => Ok(media::library(self.folder(), &r)?.path.parent().unwrap_or(self.folder()).to_owned()),
            None => self.own_folder(source),
        }
    }

    /// A media folder of the project itself.
    fn own_folder(&self, source: &str) -> Result<PathBuf> {
        let project = locked(&self.project);
        let found = project.manifest().resources.iter().find(|r| r.path == source && r.kind == ResourceKind::Folder);
        found.map(|r| project.folder().join(&r.path)).ok_or_else(|| Error::Invalid(format!("{source:?} is not a media folder of the project")))
    }

    // Libraries. The project only names them; nothing here changes one.

    /// Uses a library, as the last source.
    pub fn add_library(&self, file: &Path) -> Result<()> {
        let mut project = locked(&self.project);
        let mut m = project.manifest().clone();
        m.add_library(self.folder(), file)?;
        self.change_manifest(&mut project, m, &NoJob)
    }

    /// Changes how the project uses a library.
    fn change_library(&self, id: Uuid, f: impl FnOnce(&mut Resource) -> Result<()>) -> Result<()> {
        let mut project = locked(&self.project);
        let mut m = project.manifest().clone();
        f(m.resources.iter_mut().find(|r| r.id == Some(id)).ok_or_else(|| not_used(id))?)?;
        self.change_manifest(&mut project, m, &NoJob)
    }

    /// Says where a library is now, after its folder or the project's was moved.
    pub fn locate_library(&self, id: Uuid, file: &Path) -> Result<()> {
        let file = path::absolute(file)?;
        let found = LibraryFile::open(&file)?.get().library_id;
        if found != id {
            return Err(Error::Invalid(format!("{} is another library (its library_id is {found}, not {id})", file.display())));
        }
        let to = path::relative(&path::absolute(self.folder())?, &file)?;
        self.change_library(id, |r| {
            r.path = to;
            Ok(())
        })
    }

    /// Sets which files and folders of a library the project takes; `None` for all.
    pub fn set_library_files(&self, id: Uuid, only: Option<Vec<String>>) -> Result<()> {
        self.change_library(id, |r| {
            r.only = only;
            Ok(())
        })
    }

    /// What is directly in a folder of a library the project uses, also what it doesn't take.
    pub fn library_folder(&self, id: Uuid, folder: &str) -> Result<LibraryFolder> {
        let link = locked(&self.project).manifest().library(id).cloned().ok_or_else(|| not_used(id))?;
        library_folder(self.folder(), &link, folder)
    }

    /// Puts what the project takes from a library into a ZIP of its own, in the library's place.
    /// The built files stay the same.
    pub fn own_copy(&self, id: Uuid, job: &dyn Job) -> Result<()> {
        self.session()?;
        let link = locked(&self.project).manifest().library(id).cloned().ok_or_else(|| not_used(id))?;
        // Not while holding the project: the editor goes on.
        let own = media::own_copy(&self.manifest, id, job)?;
        let zip = self.folder().join(&own.path);
        self.change_library(id, |r| {
            if *r != link {
                return Err(Error::Invalid("how the project uses the library was changed meanwhile; try again".into()));
            }
            *r = own;
            Ok(())
        })
        .inspect_err(|_| _ = std::fs::remove_file(&zip))
    }

    /// Copies files into a media folder. Gives the names that are there already; nothing is copied
    /// then, unless `replace`.
    pub fn add_media_files(&self, source: &str, files: &[PathBuf], replace: bool) -> Result<Vec<String>> {
        self.session()?;
        copy_files(&self.own_folder(source)?, files, replace)
    }

    // Settings. Undo doesn't cover them either.

    pub fn settings(&self) -> Settings {
        Settings::of(locked(&self.project).manifest())
    }

    /// Other key rules or another content type make the keys and hashes of all entries anew.
    pub fn save_settings(&self, s: &Settings, job: &dyn Job) -> Result<()> {
        let old = self.settings();
        if s.content == ContentType::HtmlCompact && old.styles.iter().any(|x| s.styles.iter().all(|y| y.number != x.number)) {
            let used = self.style_use(&s.styles, job)?.used;
            if let Some((n, entries)) = used.iter().find(|(n, _)| old.styles.iter().any(|x| x.number == *n) && s.styles.iter().all(|y| y.number != *n)) {
                return Err(Error::Invalid(format!("style {n} can't be removed, because {} it", if *entries == 1 { "an entry uses".into() } else { format!("{entries} entries use") })));
            }
        }
        let mut project = locked(&self.project);
        let mut m = project.manifest().clone();
        s.put_into(&mut m)?;
        self.change_manifest(&mut project, m, job)
    }

    /// Which entries use the numbered styles, and how many would look different with these.
    pub fn style_use(&self, list: &[NumberedStyle], job: &dyn Job) -> Result<StyleUse> {
        let changed = {
            let project = locked(&self.project);
            let old = &project.manifest().dictionary.compact_styles;
            changed_styles(old, &styles_of(list, old)?)
        };
        // Not while holding the project: this takes a while.
        let found = styles::usage(&self.manifest, &changed, job)?;
        Ok(StyleUse { used: found.entries.into_iter().collect(), changed: found.any_of })
    }

    // The author's own files. Undo and snapshots don't cover them.

    pub fn user_files(&self) -> Result<UserFiles> {
        UserFolder::of(self.folder()).list()
    }

    /// The folder they are in.
    pub fn user_folder(&self) -> PathBuf {
        UserFolder::of(self.folder()).dir
    }

    /// Copies files into the folder. Gives the names that are there already; nothing is copied then,
    /// unless `replace`.
    pub fn add_user_files(&self, files: &[PathBuf], replace: bool) -> Result<Vec<String>> {
        self.session()?;
        UserFolder::of(self.folder()).add(files, replace)
    }

    /// Puts what is in another file in the place of one of them.
    pub fn replace_user_file(&self, name: &str, from: &Path) -> Result<()> {
        self.session()?;
        UserFolder::of(self.folder()).replace(name, from)
    }

    /// Gives one of them another name, which may have folders in it.
    pub fn rename_user_file(&self, name: &str, to: &str) -> Result<()> {
        self.session()?;
        UserFolder::of(self.folder()).rename(name, to)
    }

    pub fn remove_user_file(&self, name: &str) -> Result<()> {
        self.session()?;
        UserFolder::of(self.folder()).remove(name)
    }

    /// Reads the settings again after another program changed them.
    pub fn reload_settings(&self, job: &dyn Job) -> Result<()> {
        let mut project = locked(&self.project);
        project.reload_manifest(job)?;
        self.reload(&project)
    }

    /// Looks for what the author has to repair in the project as it is saved. `anchors`: also for
    /// redirects to places that aren't in their entry, which takes longer.
    pub fn check(&self, anchors: bool, job: &dyn Job) -> Result<CheckResult> {
        // Not while holding the project: this takes a while.
        Ok(check::check_with(&self.manifest, &check::CheckOptions { anchors }, job)?.into())
    }

    // Recovery

    fn session(&self) -> Result<&Session> {
        self.session.as_ref().ok_or(Error::ReadOnly)
    }

    /// Keeps an unsaved text, so that a crash doesn't lose it.
    pub fn keep_draft(&self, item: &Unsaved) -> Result<()> {
        self.session()?.keep(item)
    }

    /// The text was saved or isn't wanted any more.
    pub fn forget_draft(&self, item: &Unsaved) -> Result<()> {
        self.session()?.forget(item)
    }

    /// What was being edited when Studio ended without closing the project.
    pub fn recovered(&self) -> Result<Vec<Recovered>> {
        let Some(session) = &self.session else { return Ok(Vec::new()) };
        let project = locked(&self.project);
        let db = project.db();
        let (templates, views) = (project.templates()?, project.views()?);
        let exists = |item: &Unsaved| match item {
            Unsaved::Entry { draft } => Ok(db.entry(draft.uid)?.is_some()),
            Unsaved::Template { .. } => Ok(true),
        };
        let is_saved = |item: &Unsaved| match item {
            Unsaved::Entry { draft: d } => Ok(detail(db, d.uid)?.is_some_and(|e| (&e.headword, e.status, &e.text) == (&d.headword, d.status, &d.text))),
            Unsaved::Template { part, text } => {
                let saved = match part.strip_prefix(VIEWS) {
                    Some(name) => Some(views.0.get(name).map_or("", String::as_str)),
                    None => templates::PARTS.contains(&part.as_str()).then(|| templates::part(&templates, part).as_str()),
                };
                Ok(saved == Some(text.trim_end_matches(['\r', '\n'])))
            }
        };
        session.recovered(exists, is_saved)
    }

    pub fn forget_recovered(&self, id: &str) -> Result<()> {
        self.session()?.forget_recovered(id)
    }

    fn folder(&self) -> &Path {
        self.manifest.parent().unwrap_or(&self.manifest)
    }

    pub fn snapshots(&self) -> Result<Vec<SnapshotInfo>> {
        Ok(snapshot::list(self.folder())?.into_iter().map(Into::into).collect())
    }

    /// Makes a snapshot of what is saved, if anything changed since the newest one. The editor can
    /// go on meanwhile. `after` minutes: only when the newest one is at least that old.
    pub fn take_snapshot(&self, keep: bool, after: Option<u32>) -> Result<Option<SnapshotInfo>> {
        // A project that is only read isn't ours to keep copies of.
        self.session()?;
        if let Some(minutes) = after {
            let from = odix_tools::iso8601(SystemTime::now() - Duration::from_secs(minutes as u64 * 60));
            if snapshot::list(self.folder())?.first().is_some_and(|s| s.at > from) {
                return Ok(None);
            }
        }
        Ok(snapshot::take(&self.manifest, keep)?.map(Into::into))
    }

    pub fn keep_snapshot(&self, name: &str) -> Result<()> {
        self.session()?;
        snapshot::keep(self.folder(), name).map(|_| ())
    }

    pub fn remove_snapshot(&self, name: &str) -> Result<()> {
        self.session()?;
        snapshot::remove(self.folder(), name)
    }

    /// Goes back to a snapshot. What is saved now becomes one first. The interface has to start
    /// afresh with the project after this.
    pub fn restore_snapshot(&self, name: &str, job: &dyn Job) -> Result<()> {
        let mut project = locked(&self.project);
        let r = project.restore(name, job);
        // Also after an error: some of it may have been put back.
        self.reload(&project)?;
        r
    }

    /// Reads the project anew after more than single entries changed.
    fn reload(&self, project: &Project) -> Result<()> {
        let m = project.manifest();
        let new = Index::load(project.db(), m.dictionary.key_rules())?;
        let renderer = Renderer::new(m, &project.templates()?, project.views()?);
        let media = Arc::new(Media::open(project.folder(), m));
        locked(&self.redirects).reset();
        locked(&self.contents).reset();
        let mut index = self.index.write().unwrap_or_else(|e| e.into_inner());
        *index = new;
        *self.renderer.write().unwrap_or_else(|e| e.into_inner()) = renderer;
        *self.media.write().unwrap_or_else(|e| e.into_inner()) = media;
        let gen = self.views.fetch_add(1, Ordering::SeqCst) + 1;
        let rows = index.filter(&Query::all(), None, &|| false).unwrap_or_default();
        *locked(&self.view) = View { gen, query: Query::all(), status: None, rows };
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn index_is_right(&self) -> bool {
        let project = locked(&self.project);
        let index = self.index.read().unwrap();
        let anew = Index::load(project.db(), project.manifest().dictionary.key_rules()).unwrap();
        index.all() == anew.all()
    }
}

fn no_comparison() -> Error {
    Error::Invalid("nothing is being compared with the project".into())
}

/// The package of an import that was undone since `before`, if the project still has it.
fn media_left(p: &Project, before: &[Import]) -> Result<Option<String>> {
    let was_live = |n: i64| before.iter().any(|i| i.number == n && !i.undone);
    let undone = p.db().imports()?.into_iter().find(|i| i.undone && was_live(i.number));
    Ok(undone.and_then(|i| i.package).filter(|x| p.manifest().resources.iter().any(|r| r.path == *x)))
}

fn not_used(library: Uuid) -> Error {
    Error::Invalid(format!("the project doesn't use the library {library}"))
}

fn detail(db: &Database, uid: Uuid) -> Result<Option<EntryDetail>> {
    let Some(e) = db.entry(uid)? else { return Ok(None) };
    let text = db.text(uid)?.ok_or_else(|| Error::Corrupt(format!("entry {uid} has no text")))?;
    let siblings = db.entries_of(&e.headword)?.iter().map(|e| e.uid).collect();
    Ok(Some(EntryDetail { uid, headword: e.headword, status: e.status.into(), text, updated_at: e.updated_at, siblings }))
}

fn counted(n: usize) -> String {
    if n == 1 { "1 entry".into() } else { format!("{n} entries") }
}

fn state(p: &Project) -> Result<ProjectState> {
    let (m, db) = (p.manifest(), p.db());
    let (entries, redirects) = db.counts()?;
    let (trees, nodes) = db.toc_counts()?;
    let content = match m.dictionary.content {
        odix_core::ContentType::Html => "html",
        odix_core::ContentType::HtmlCompact => "html-compact",
        odix_core::ContentType::Markdown => "markdown",
        odix_core::ContentType::Json => "json",
        odix_core::ContentType::Text => "text",
    };
    Ok(ProjectState {
        id: m.project_id,
        title: m.dictionary.title.clone(),
        folder: p.folder().display().to_string(),
        writable: p.is_writable(),
        content: content.into(),
        entries,
        redirects,
        trees: trees as u64,
        nodes: nodes as u64,
        revision: db.revision()?,
        undo: db.undo_label()?,
        redo: db.redo_label()?,
        profiles: m.profiles.keys().cloned().collect(),
        default_profile: m.default_profile.clone(),
    })
}
