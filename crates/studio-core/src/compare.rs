//! Importing into an open project: what a source would change, what the author chooses for each
//! difference, and the list that shows them. The comparison itself is `odix-project`'s.

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use odix_core::{ContentType, NormProfile};
use odix_project::update::{compare, look, Choice, Comparison, Group, Relation, Updated};
use odix_project::{Error, Import, Project, Target, Uuid};
use odix_tools::job::Job;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::list::{threads, Match, Query};
use crate::Result;

/// The most names and notes sent of each kind.
const MAX_LINES: usize = 1000;

/// What a source is to the project.
#[derive(Serialize, Deserialize, TS, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum SourceRelation {
    /// A newer version of what an earlier import brought.
    Newer {
        #[ts(type = "number")]
        import: i64,
    },
    /// `cut_markup`: without the markup that all its entries share.
    Other { cut_markup: bool },
    /// The project's own dictionary with changes, such as DictTango's edits.
    Own,
}

impl From<SourceRelation> for Relation {
    fn from(r: SourceRelation) -> Relation {
        match r {
            SourceRelation::Newer { import } => Relation::Newer(Some(import)),
            SourceRelation::Other { cut_markup } => Relation::Other { cut_markup },
            SourceRelation::Own => Relation::Own,
        }
    }
}

#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct EarlierImport {
    #[ts(type = "number")]
    pub number: i64,
    pub files: Vec<String>,
    /// Unix time, ms.
    #[ts(type = "number")]
    pub at: i64,
}

impl From<Import> for EarlierImport {
    fn from(i: Import) -> EarlierImport {
        EarlierImport { number: i.number, files: i.files, at: i.at }
    }
}

/// What the author has to say about a source before it can be compared.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct SourceLook {
    /// Nothing: it holds changes to this very dictionary.
    pub own: bool,
    /// What it could be a newer version of.
    pub imports: Vec<EarlierImport>,
    /// The one of them its name or title suggests.
    #[ts(type = "number | null")]
    pub newer: Option<i64>,
}

/// What an import changes, in entries, redirects and media files.
#[derive(Serialize, TS, Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Outcome {
    pub added: usize,
    pub changed: usize,
    pub brought_back: usize,
    pub deleted: usize,
    pub redirects_added: usize,
    pub redirects_changed: usize,
    pub redirects_deleted: usize,
    pub media: usize,
}

impl From<Updated> for Outcome {
    fn from(u: Updated) -> Outcome {
        Outcome { added: u.added, changed: u.changed, brought_back: u.brought_back, deleted: u.deleted, redirects_added: u.redirects_added, redirects_changed: u.redirects_changed, redirects_deleted: u.redirects_deleted, media: u.media }
    }
}

/// How many entries or redirects are in a group.
#[derive(Serialize, TS, Clone, Copy, Debug, PartialEq, Eq)]
pub struct GroupCount {
    pub redirects: bool,
    #[ts(type = "Group")]
    pub group: Group,
    pub total: usize,
    /// Those the import changes something for.
    pub chosen: usize,
}

/// What the present choices come to.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct Choices {
    /// Only groups that have something in them, conflicts first, entries before redirects.
    pub groups: Vec<GroupCount>,
    pub outcome: Outcome,
    /// Whether there is anything to write about entries and redirects. What was left out is
    /// remembered too, so this can be true when nothing changes.
    pub writes: bool,
}

/// The first of some names, and how many there are.
#[derive(Serialize, TS, Clone, Debug, Default, PartialEq, Eq)]
pub struct Names {
    pub total: usize,
    pub first: Vec<String>,
}

impl From<&Vec<String>> for Names {
    fn from(v: &Vec<String>) -> Names {
        Names { total: v.len(), first: v.iter().take(MAX_LINES).cloned().collect() }
    }
}

/// The source's media files, by what an import does with them.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct ComparedMedia {
    pub added: Names,
    /// The project's have other content and give way.
    pub replaced: Names,
    /// The project's have other content and stay in use.
    pub kept: Names,
}

#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct ComparisonView {
    pub files: Vec<String>,
    pub relation: SourceRelation,
    /// The import it is compared with as a newer version.
    pub follows: Option<EarlierImport>,
    /// The number of an import of the very same files.
    #[ts(type = "number | null")]
    pub imported_before: Option<i64>,
    /// The project's revision that was compared.
    #[ts(type = "number")]
    pub revision: u64,
    pub choices: Choices,
    pub same_redirects: usize,
    /// Redirects of the project that the source has nothing against. They stay.
    pub other_redirects: usize,
    /// None when the source has none.
    pub media: Option<ComparedMedia>,
    /// Styles and scripts that the source's entries need and the project's page head doesn't load.
    pub unloaded: Vec<String>,
    /// Changes of a patch that nothing here fits to.
    pub not_found: Names,
    pub warnings: Vec<String>,
}

/// An entry or a redirect of the comparison.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct ComparedRow {
    /// Its number among the entries or the redirects.
    pub id: usize,
    /// The headword, or the redirect's key.
    pub word: String,
    /// Where the source's redirect leads; none for an entry.
    pub target: Option<String>,
    /// Where the project's redirect with this key leads instead.
    pub here: Option<String>,
    /// Why it is a conflict: `both-changed`, `base-unknown`, `no-base`, `unsure`, `markup` or `marker`.
    pub reason: Option<String>,
    #[ts(type = "Choice")]
    pub choice: Choice,
    /// What can be chosen.
    #[ts(type = "Choice[]")]
    pub allowed: Vec<Choice>,
}

/// Part of a comparison as it is filtered now. Its rows are asked for by this `gen`.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct ComparedList {
    #[ts(type = "number")]
    pub gen: u64,
    pub total: usize,
    pub first: Vec<ComparedRow>,
}

/// What a choice led to.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct Chosen {
    /// The same rows under a new number.
    pub list: ComparedList,
    pub choices: Choices,
}

/// Both texts of an entry.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct ComparedTexts {
    pub headword: String,
    /// The project's entry, unless it is a deleted one.
    #[ts(type = "string | null")]
    pub entry: Option<Uuid>,
    pub mine: Option<String>,
    pub theirs: Option<String>,
}

/// What became of an import.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct Imported {
    pub done: Option<Outcome>,
    /// The project was edited since the comparison, so nothing was imported. This is a new one,
    /// with the choices that still fit.
    pub again: Option<ComparisonView>,
}

/// A comparison an open project holds, and the part of it that is listed.
pub(crate) struct Comparing {
    pub c: Comparison,
    files: Vec<PathBuf>,
    relation: SourceRelation,
    follows: Option<EarlierImport>,
    revision: u64,
    /// How the project makes keys, which the filter follows.
    rules: NormProfile,
    gen: u64,
    redirects: bool,
    rows: Vec<u32>,
}

/// Lists are numbered across all comparisons, so that none is taken for one of another.
fn next() -> u64 {
    static N: AtomicU64 = AtomicU64::new(0);
    N.fetch_add(1, Ordering::Relaxed) + 1
}

pub(crate) fn look_at(p: &Project, files: &[PathBuf]) -> Result<SourceLook> {
    let l = look(p, files)?;
    Ok(SourceLook { own: l.own, imports: l.imports.into_iter().map(Into::into).collect(), newer: l.newer })
}

impl Comparing {
    /// Compares a source with the project as it is saved. `old`: a comparison with the same source,
    /// whose choices are taken over where they still fit.
    pub fn new(p: &Project, files: Vec<PathBuf>, relation: SourceRelation, old: Option<&Comparison>, job: &dyn Job) -> Result<Comparing> {
        let revision = p.db().revision()?;
        let mut c = compare(p, &files, relation.into(), job)?;
        match c.compare_media(p, job) {
            Err(e) if e.code() != "cancelled" => c.warnings.push(format!("the media of the source are left out: {e}")),
            r => r?,
        }
        if let Some(old) = old {
            c.choose_as(old);
        }
        let follows = c.follows.map(|f| Ok::<_, Error>(p.db().imports()?.into_iter().find(|i| i.number == f))).transpose()?.flatten().map(Into::into);
        Ok(Comparing { c, files, relation, follows, revision, rules: p.manifest().dictionary.key_rules(), gen: next(), redirects: false, rows: Vec::new() })
    }

    pub fn source(&self) -> (Vec<PathBuf>, SourceRelation) {
        (self.files.clone(), self.relation)
    }

    pub fn view(&self) -> ComparisonView {
        ComparisonView {
            files: self.files.iter().map(|f| f.file_name().unwrap_or_default().to_string_lossy().into_owned()).collect(),
            relation: self.relation,
            follows: self.follows.clone(),
            imported_before: self.c.imported_before,
            revision: self.revision,
            choices: self.choices(),
            same_redirects: self.c.same_redirects,
            other_redirects: self.c.other_redirects,
            media: self.c.media.as_ref().map(|m| ComparedMedia { added: (&m.added).into(), replaced: (&m.replaced).into(), kept: (&m.kept).into() }),
            unloaded: self.c.unloaded.clone(),
            not_found: (&self.c.not_found).into(),
            warnings: self.c.warnings.clone(),
        }
    }

    fn choices(&self) -> Choices {
        let mut groups: Vec<GroupCount> = [false, true].into_iter().flat_map(|redirects| Group::ALL.map(|group| GroupCount { redirects, group, total: 0, chosen: 0 })).collect();
        let all = self.c.items().iter().map(|i| (0, i.group, i.choice())).chain(self.c.redirects.iter().map(|r| (Group::ALL.len(), r.group, r.choice)));
        for (from, group, choice) in all {
            let g = &mut groups[from + Group::ALL.iter().position(|x| *x == group).expect("every group is in the list")];
            g.total += 1;
            g.chosen += usize::from(choice != Choice::Keep);
        }
        groups.retain(|g| g.total > 0);
        let (outcome, writes) = self.c.outcome();
        Choices { groups, outcome: outcome.into(), writes }
    }

    pub fn rules(&self) -> &NormProfile {
        &self.rules
    }

    /// Lists the entries or redirects of a group whose headword or key matches `query`.
    pub fn list(&mut self, redirects: bool, group: Group, query: &Query, count: usize) -> ComparedList {
        let fits = |n: &usize| {
            let (g, word) = if redirects { (self.c.redirects[*n].group, self.c.redirects[*n].key.as_str()) } else { (self.c.items()[*n].group, self.c.headword(&self.c.items()[*n])) };
            g == group && query.fits(word, &self.rules)
        };
        let n = if redirects { self.c.redirects.len() } else { self.c.items().len() };
        self.rows = threads().install(|| (0..n).into_par_iter().filter(fits).map(|n| n as u32).collect());
        self.redirects = redirects;
        self.listed(count)
    }

    fn listed(&mut self, count: usize) -> ComparedList {
        self.gen = next();
        ComparedList { gen: self.gen, total: self.rows.len(), first: self.row_at(0, count) }
    }

    fn row_at(&self, start: usize, count: usize) -> Vec<ComparedRow> {
        const ALL: [Choice; 4] = [Choice::Keep, Choice::Take, Choice::Beside, Choice::Delete];
        self.rows.iter().skip(start).take(count).map(|&id| {
            let id = id as usize;
            if self.redirects {
                let r = &self.c.redirects[id];
                let here = self.c.redirect(r).filter(|_| !r.deletes).map(|t| match t {
                    Target::Headword(h) => h.clone(),
                    Target::Entry(_) => "one entry".into(),
                });
                // Two places in the same entry would look the same without the anchor.
                let here = here.map(|h| self.c.redirect_anchor(r).map_or(h.clone(), |a| format!("{h}#{a}")));
                return ComparedRow { id, word: r.key.clone(), target: Some(r.leads_to()), here, reason: None, choice: r.choice, allowed: ALL.into_iter().filter(|c| r.allows(*c)).collect() };
            }
            let i = &self.c.items()[id];
            let reason = i.reason.and_then(|r| serde_json::to_value(r).ok()?.as_str().map(str::to_owned));
            ComparedRow { id, word: self.c.headword(i).to_owned(), target: None, here: None, reason, choice: i.choice(), allowed: ALL.into_iter().filter(|c| i.allows(*c)).collect() }
        }).collect()
    }

    /// Rows of the list `gen`; `None` when it isn't the newest any more.
    pub fn rows(&self, gen: u64, start: usize, count: usize) -> Option<Vec<ComparedRow>> {
        (self.gen == gen).then(|| self.row_at(start, count))
    }

    /// Chooses for the rows in these ranges, each from its first to its last. To take what the
    /// source has is to delete where it has nothing. Rows that don't allow the choice stay.
    pub fn choose(&mut self, gen: u64, ranges: &[(usize, usize)], choice: Choice, count: usize) -> Result<Option<Chosen>> {
        if self.gen != gen {
            return Ok(None);
        }
        for &(from, to) in ranges {
            for n in from..=to.min(self.rows.len().saturating_sub(1)) {
                let Some(&id) = self.rows.get(n) else { break };
                let id = id as usize;
                let allows = |c| if self.redirects { self.c.redirects[id].allows(c) } else { self.c.items()[id].allows(c) };
                let Some(c) = [choice, Choice::Delete].into_iter().take(if choice == Choice::Take { 2 } else { 1 }).find(|c| allows(*c)) else { continue };
                if self.redirects {
                    self.c.redirects[id].choice = c;
                } else {
                    self.c.choose(id, c)?;
                }
            }
        }
        Ok(Some(Chosen { list: self.listed(count), choices: self.choices() }))
    }

    /// The texts of the entry in a row, with the project's as it is now.
    pub fn texts(&self, p: &Project, gen: u64, row: usize) -> Result<Option<ComparedTexts>> {
        let Some(&id) = self.rows.get(row).filter(|_| self.gen == gen && !self.redirects) else { return Ok(None) };
        let i = &self.c.items()[id as usize];
        let live = match self.c.entry(i) {
            Some(uid) => p.db().entry(uid)?,
            None => None,
        };
        let mut mine = live.as_ref().map(|e| p.db().text(e.uid)).transpose()?.flatten();
        if p.manifest().dictionary.content == ContentType::Json {
            // As the source's is, so that only what really differs shows.
            mine = mine.map(|t| crate::format_json(&t));
        }
        Ok(Some(ComparedTexts { headword: self.c.headword(i).to_owned(), entry: live.map(|e| e.uid), mine, theirs: self.c.text(i)? }))
    }
}

impl Query {
    /// Whether a word matches, as the entry list's filter decides it.
    fn fits(&self, word: &str, rules: &NormProfile) -> bool {
        let (query, how) = match self {
            Query::Regex(r) => return r.is_match(word),
            Query::Key(q, _) if q.is_empty() => return true,
            Query::Key(q, how) => (q.as_str(), how),
        };
        let key = rules.normalize(word);
        match how {
            Match::Starts => key.starts_with(query),
            Match::Contains => key.contains(query),
            Match::Ends => key.ends_with(query),
            Match::Exact => key == query,
            Match::Regex => false,
        }
    }
}
