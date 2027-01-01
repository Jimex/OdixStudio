//! Changes to many entries: finding and replacing, with a list of what was found to choose from,
//! and renaming. The changes themselves are `odix-project`'s.

use std::collections::HashSet;
use std::sync::atomic::{AtomicU64, Ordering};

use odix_project::bulk::{find_headwords, find_texts, Found, LinksTo, Renamed, Replacer};
use odix_project::{Error, Project, Uuid};
use odix_tools::job::Job;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::project::Changed;
use crate::Result;

/// Rows of the entry list as it was filtered under this `gen`, each range from its first to its last.
#[derive(Deserialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct Rows {
    #[ts(type = "number")]
    pub gen: u64,
    pub ranges: Vec<(usize, usize)>,
}

/// What to look for, where, and what to put in its place.
#[derive(Deserialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct Search {
    pub find: String,
    pub with: String,
    pub regex: bool,
    pub match_case: bool,
    /// In headwords instead of texts.
    pub headwords: bool,
    /// Only in these entries; `None` for all.
    pub only: Option<Rows>,
}

/// An entry that replacing would change.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct FoundRow {
    #[ts(type = "string")]
    pub entry: Uuid,
    pub headword: String,
    /// What the headword would become, when headwords are searched.
    pub new: Option<String>,
    pub times: usize,
    /// Whether it is to be changed.
    pub on: bool,
}

/// What was found. Its rows are asked for by this `gen`.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct FoundView {
    #[ts(type = "number")]
    pub gen: u64,
    /// The project's revision that was searched.
    #[ts(type = "number")]
    pub revision: u64,
    pub headwords: bool,
    pub total: usize,
    /// How many entries are to be changed, and how often something is replaced in them.
    pub chosen: usize,
    pub times: usize,
    /// Entries that are left out because their headword would be empty or have a control character, or
    /// because their text would no longer be JSON.
    pub unfit: usize,
    pub first: Vec<FoundRow>,
}

/// An entry's text as it is and as it would be.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct FoundTexts {
    pub before: String,
    pub after: String,
}

/// What a change to many entries did.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct BulkDone {
    pub changed: Changed,
    pub entries: usize,
    /// How often something was replaced in texts.
    pub times: usize,
    /// Links that lead to a new headword now, and the entries they are in.
    pub links: usize,
    pub linking: usize,
    pub redirects: usize,
    /// Redirects that were deleted, because their key is the new headword itself.
    pub redirects_dropped: usize,
    /// Old headwords whose links stayed, because something else has them too.
    pub shared: usize,
    /// Templates with links to an old headword. They weren't changed.
    pub templates: Vec<String>,
}

impl BulkDone {
    pub(crate) fn renamed(changed: Changed, r: Renamed) -> BulkDone {
        BulkDone { changed, entries: r.entries, times: 0, links: r.links, linking: r.linking, redirects: r.redirects, redirects_dropped: r.redirects_dropped, shared: r.shared, templates: r.templates }
    }
}

/// What became of replacing.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct Replaced {
    pub done: Option<BulkDone>,
    /// Entries were edited since they were searched, so nothing was changed. This is what is found
    /// now; what was left out still is.
    pub again: Option<FoundView>,
}

/// What leads to a headword.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct LinksView {
    pub links: usize,
    /// The entries these are in, and the headwords of the first of them.
    pub linking: usize,
    pub first: Vec<String>,
    pub redirects: usize,
    pub templates: Vec<String>,
    /// How many entries have it by the key rules, however they spell it.
    pub entries: usize,
    /// Whether it is the key of a redirect too.
    pub is_redirect: bool,
}

impl From<LinksTo> for LinksView {
    fn from(l: LinksTo) -> LinksView {
        LinksView { links: l.links, linking: l.linking, first: l.first, redirects: l.redirects, templates: l.templates, entries: l.entries, is_redirect: l.is_redirect }
    }
}

struct Item {
    found: Found,
    new: Option<String>,
    on: bool,
}

/// What an open project holds of a search.
pub(crate) struct Finding {
    pub search: Search,
    /// The entries that were searched. They stay the same when the list is filtered anew.
    only: Option<HashSet<Uuid>>,
    pub replacer: Replacer,
    pub revision: u64,
    unfit: usize,
    gen: u64,
    items: Vec<Item>,
}

/// Lists are numbered across all searches, so that none is taken for one of another.
fn next() -> u64 {
    static N: AtomicU64 = AtomicU64::new(0);
    N.fetch_add(1, Ordering::Relaxed) + 1
}

impl Finding {
    pub fn new(p: &Project, search: Search, only: Option<HashSet<Uuid>>, job: &dyn Job) -> Result<Finding> {
        let replacer = Replacer::new(&search.find, &search.with, search.regex, search.match_case)?;
        let revision = p.db().revision()?;
        let (items, unfit) = if search.headwords {
            let (found, unfit) = find_headwords(p, &replacer, only.as_ref())?;
            (found.into_iter().map(|f| Item { found: Found { uid: f.uid, headword: f.headword, times: 1, hash: [0; 8] }, new: Some(f.new), on: true }).collect(), unfit)
        } else {
            let (found, unfit) = find_texts(p, &replacer, only.as_ref(), job)?;
            (found.into_iter().map(|found| Item { found, new: None, on: true }).collect(), unfit)
        };
        Ok(Finding { search, only, replacer, revision, unfit, gen: next(), items })
    }

    /// The same search in the project as it is now. What was left out still is.
    pub fn again(&self, p: &Project, job: &dyn Job) -> Result<Finding> {
        let mut new = Finding::new(p, self.search.clone(), self.only.clone(), job)?;
        let off: HashSet<Uuid> = self.items.iter().filter(|i| !i.on).map(|i| i.found.uid).collect();
        new.items.iter_mut().for_each(|i| i.on = !off.contains(&i.found.uid));
        Ok(new)
    }

    pub fn view(&self, count: usize) -> FoundView {
        let on = || self.items.iter().filter(|i| i.on);
        FoundView {
            gen: self.gen,
            revision: self.revision,
            headwords: self.search.headwords,
            total: self.items.len(),
            chosen: on().count(),
            times: on().map(|i| i.found.times).sum(),
            unfit: self.unfit,
            first: self.row_at(0, count),
        }
    }

    fn row_at(&self, start: usize, count: usize) -> Vec<FoundRow> {
        self.items.iter().skip(start).take(count).map(|i| FoundRow { entry: i.found.uid, headword: i.found.headword.clone(), new: i.new.clone(), times: i.found.times, on: i.on }).collect()
    }

    /// Rows of what was found under `gen`; `None` when it isn't the newest any more.
    pub fn rows(&self, gen: u64, start: usize, count: usize) -> Option<Vec<FoundRow>> {
        (self.gen == gen).then(|| self.row_at(start, count))
    }

    /// Takes the rows in these ranges in or leaves them out. False when `gen` isn't the newest any more.
    pub fn choose(&mut self, gen: u64, ranges: &[(usize, usize)], on: bool) -> bool {
        if self.gen != gen {
            return false;
        }
        let n = self.items.len();
        for &(from, to) in ranges {
            for i in self.items.get_mut(from..(to.saturating_add(1)).min(n)).into_iter().flatten() {
                i.on = on;
            }
        }
        self.gen = next();
        true
    }

    /// The text of the entry in a row, as it is now, and what would become of it.
    pub fn texts(&self, p: &Project, gen: u64, row: usize) -> Result<Option<FoundTexts>> {
        let Some(i) = self.items.get(row).filter(|_| self.gen == gen) else { return Ok(None) };
        let Some(before) = p.db().text(i.found.uid)? else { return Ok(None) };
        let after = if self.search.headwords { None } else { self.replacer.apply(&before) };
        Ok(Some(FoundTexts { after: after.map_or_else(|| before.clone(), |a| a.0), before }))
    }

    /// The entries whose texts are to be changed.
    pub fn chosen(&self) -> Vec<Found> {
        self.items.iter().filter(|i| i.on).map(|i| i.found.clone()).collect()
    }

    /// The entries to rename: each with the headword it had and the one it gets.
    pub fn renames(&self) -> Vec<(Uuid, String, String)> {
        self.items.iter().filter(|i| i.on).filter_map(|i| Some((i.found.uid, i.found.headword.clone(), i.new.clone()?))).collect()
    }
}

pub(crate) fn no_finding() -> Error {
    Error::Invalid("nothing was searched, or it was done already".into())
}
