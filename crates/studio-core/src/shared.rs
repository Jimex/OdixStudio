//! Markup that entries share: what was found, and what the author chose to move into the templates.
//! Finding and moving are `odix-project`'s.

use std::sync::atomic::{AtomicU64, Ordering};

use odix_project::shared::{find, Choice, Kind, Place, Plan, Shared};
use odix_project::{Error, Project, Uuid};
use odix_tools::job::Job;
use odix_tools::templates::{part, PARTS};
use serde::Serialize;
use ts_rs::TS;

use crate::project::Changed;
use crate::Result;

/// Something entries share, and what is to become of it.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct SharedPart {
    #[ts(type = "SharedKind")]
    pub kind: Kind,
    /// What is at the start of entries and what at their end. One may be empty.
    pub start: String,
    pub end: String,
    /// How many entries have it, and how many don't.
    pub entries: usize,
    pub lacking: usize,
    #[ts(type = "SharedPlace[]")]
    pub places: Vec<Place>,
    /// A page part has it already, so it is only taken out of the entries.
    pub known: bool,
    #[ts(type = "SharedPlace")]
    pub place: Place,
    /// Entries that lack it get it too.
    pub to_all: bool,
    /// Whether it can be moved: every entry has it or gets it, and what is around it can be moved.
    pub free: bool,
    /// Whether it is to be moved.
    pub on: bool,
}

/// A template that moving would change.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct SharedTemplate {
    pub part: String,
    pub before: String,
    pub after: String,
}

/// What was found, in the order it stands in the entries, and what is chosen of it.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct SharedView {
    /// The parts keep their numbers as long as this is the same.
    #[ts(type = "number")]
    pub search: u64,
    /// Goes up with every choice too.
    #[ts(type = "number")]
    pub gen: u64,
    /// The project's revision that was searched.
    #[ts(type = "number")]
    pub revision: u64,
    /// How many entries there are.
    pub total: usize,
    /// How many more styles and scripts there are than are listed.
    pub more: usize,
    pub parts: Vec<SharedPart>,
    pub templates: Vec<SharedTemplate>,
}

/// The entries that lack a part, with their headwords. A long list is cut; the count is of all.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct SharedLacking {
    pub total: usize,
    #[ts(type = "[string, string][]")]
    pub first: Vec<(Uuid, String)>,
}

/// What was moved.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct SharedDone {
    pub changed: Changed,
    pub entries: usize,
    pub templates: Vec<String>,
}

/// What became of moving.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct SharedMoved {
    pub done: Option<SharedDone>,
    /// Entries or templates were changed since the search, so nothing was moved. This is what is
    /// found now; the choices are kept where they still fit.
    pub again: Option<SharedView>,
}

#[derive(Clone, Copy)]
struct Wish {
    on: bool,
    place: Place,
    to_all: bool,
}

/// What an open project holds of a search.
pub(crate) struct Sharing {
    pub found: Shared,
    pub search: u64,
    gen: u64,
    revision: u64,
    wishes: Vec<Wish>,
    /// The templates as they were when it was searched.
    before: odix_core::Templates,
}

fn next() -> u64 {
    static N: AtomicU64 = AtomicU64::new(0);
    N.fetch_add(1, Ordering::Relaxed) + 1
}

impl Sharing {
    /// What all entries have is chosen from the start.
    pub fn new(p: &Project, job: &dyn Job) -> Result<Sharing> {
        let (revision, before) = (p.db().revision()?, p.templates()?);
        let found = find(p, job)?;
        let wishes = found.parts.iter().map(|p| Wish { on: true, place: p.places[0], to_all: false }).collect();
        let search = next();
        let mut s = Sharing { found, search, gen: search, revision, wishes, before };
        s.settle();
        Ok(s)
    }

    /// The same search in the project as it is now. Choices are kept where they still fit. What
    /// couldn't be moved before wasn't left out by the author, so it is chosen as in a first search.
    pub fn again(&self, p: &Project, job: &dyn Job) -> Result<Sharing> {
        let mut new = Sharing::new(p, job)?;
        for (n, w) in new.found.parts.iter().zip(&mut new.wishes) {
            let same = self.found.parts.iter().position(|o| (o.kind, &o.start, &o.end) == (n.kind, &n.start, &n.end));
            if let Some(i) = same {
                let old = self.wishes[i];
                *w = Wish { on: old.on || !self.is_free(i), place: if n.places.contains(&old.place) { old.place } else { w.place }, to_all: old.to_all };
            }
        }
        new.settle();
        Ok(new)
    }

    /// Whether every entry has a part or gets it, and the same goes for the parts around it.
    fn is_free(&self, i: usize) -> bool {
        let p = &self.found.parts[i];
        (p.lacking == 0 || p.known || self.wishes[i].to_all) && p.needs.iter().all(|&n| self.is_free(n))
    }

    /// Leaves out what can't be moved, or not without something that isn't chosen.
    fn settle(&mut self) {
        loop {
            let out = (0..self.wishes.len()).find(|&i| self.wishes[i].on && (!self.is_free(i) || self.found.parts[i].needs.iter().any(|&n| !self.wishes[n].on)));
            let Some(i) = out else { return };
            self.wishes[i].on = false;
        }
    }

    /// Chooses for a part. What is around it is chosen with it, and what is inside is left out with
    /// it. False when the parts are of an older search.
    pub fn choose(&mut self, search: u64, i: usize, on: bool, place: Place, to_all: bool) -> Result<bool> {
        if self.search != search {
            return Ok(false);
        }
        if !self.found.parts.get(i).is_some_and(|p| p.places.contains(&place)) {
            return Err(Error::Invalid(format!("part {i} can't go there")));
        }
        self.wishes[i] = Wish { on, place, to_all };
        if on && self.is_free(i) {
            let mut around = self.found.parts[i].needs.clone();
            while let Some(n) = around.pop() {
                if !std::mem::replace(&mut self.wishes[n].on, true) {
                    around.extend(&self.found.parts[n].needs);
                }
            }
        }
        self.settle();
        self.gen = next();
        Ok(true)
    }

    pub fn choices(&self) -> Vec<Choice> {
        self.wishes.iter().enumerate().filter(|(_, w)| w.on).map(|(part, w)| Choice { part, place: w.place, to_all: w.to_all }).collect()
    }

    /// What moving would do; `None` when nothing is chosen.
    pub fn plan(&self) -> Result<Option<Plan>> {
        let c = self.choices();
        if c.is_empty() { Ok(None) } else { self.found.plan(&c).map(Some) }
    }

    pub fn view(&self) -> Result<SharedView> {
        let of = |(i, p): (usize, &odix_project::shared::Part)| {
            let Wish { on, place, to_all } = self.wishes[i];
            SharedPart { kind: p.kind, start: p.start.clone(), end: p.end.clone(), entries: p.entries, lacking: p.lacking, places: p.places.clone(), known: p.known, place, to_all, free: self.is_free(i), on }
        };
        let after = self.plan()?.map(|p| p.templates);
        let templates = after.iter().flat_map(|t| PARTS.iter().map(move |n| (n, part(&self.before, n), part(t, n)))).filter(|(_, b, a)| b != a);
        Ok(SharedView {
            search: self.search,
            gen: self.gen,
            revision: self.revision,
            total: self.found.total,
            more: self.found.more,
            parts: self.found.parts.iter().enumerate().map(of).collect(),
            templates: templates.map(|(n, before, after)| SharedTemplate { part: n.to_string(), before: before.clone(), after: after.clone() }).collect(),
        })
    }
}

pub(crate) fn no_sharing() -> Error {
    Error::Invalid("nothing was searched, or it was moved already".into())
}
