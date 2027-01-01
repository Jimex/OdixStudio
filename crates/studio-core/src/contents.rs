//! The contents trees as a list of lines, as a tree shows them: read whole from the database when
//! they are looked at, and again after a change.

use std::collections::HashSet;

use odix_core::NormProfile;
use odix_project::{ContentsNode, ContentsRow as Row, Database, NodeTarget, Uuid};
use odix_tools::anchors;
use odix_tools::toc::TocReport;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::project::{Changed, LinkedTo};
use crate::Result;

/// Names shown of each kind of remark.
const NAMED: usize = 5;

/// What is behind a node.
#[derive(Serialize, TS, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Leads {
    /// A heading, or a tree: nothing should be.
    Heading,
    Entry,
    /// An entry that was deleted.
    Deleted,
    /// A word that nothing has.
    Nowhere,
}

#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct ContentsRow {
    #[ts(type = "string")]
    pub uid: Uuid,
    /// 0: a tree.
    pub depth: u16,
    /// Without one a node shows its word.
    pub title: Option<String>,
    /// The headword of its entry, or the word that nothing had when it was typed or imported.
    pub word: Option<String>,
    #[ts(type = "string | null")]
    pub entry: Option<Uuid>,
    /// Which entry of the word it wants, from 0, when not the first.
    pub index: Option<u32>,
    pub anchor: Option<String>,
    pub slug: Option<String>,
    /// Readers show it open at first.
    pub expanded: bool,
    pub leads: Leads,
    /// How many nodes are below it, at any depth.
    pub below: usize,
    /// Whether those are in the list now.
    pub open: bool,
    /// The names of what is above it, in a list that is filtered.
    pub path: Option<String>,
}

#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct ContentsView {
    #[ts(type = "number")]
    pub gen: u64,
    pub total: usize,
    pub first: Vec<ContentsRow>,
    /// The node that was asked for, and its place if it is in the list.
    pub node: Option<ContentsRow>,
    pub position: Option<usize>,
    /// Of all trees, whatever the list shows.
    pub trees: usize,
    pub nodes: usize,
}

/// What a node is to say, as it was typed. Empty texts are none.
#[derive(Deserialize, TS, Clone, Debug, Default, PartialEq, Eq)]
pub struct ContentsText {
    pub title: String,
    /// Finds an entry as a lookup does. A word that nothing has is kept as it is.
    pub word: String,
    /// This one entry, whatever `word` says.
    #[ts(type = "string | null")]
    pub entry: Option<Uuid>,
    pub anchor: String,
    pub slug: String,
    pub expanded: bool,
}

/// Where a node goes, seen from another one.
#[derive(Deserialize, TS, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Spot {
    Before,
    After,
    /// Below it, as the first or the last.
    First,
    Last,
}

/// One step of a node from where it is.
#[derive(Deserialize, TS, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Shift {
    Up,
    Down,
    /// Below the one before it.
    In,
    /// Behind the one above it.
    Out,
}

/// Where a link to a contents node leads.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct ContentsLink {
    #[ts(type = "string")]
    pub node: Uuid,
    /// Its entry; none for a heading.
    pub to: Option<LinkedTo>,
}

/// What was noticed in trees that were imported.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct ContentsReport {
    pub trees: usize,
    pub nodes: usize,
    pub remarks: Vec<ContentsRemark>,
}

#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct ContentsRemark {
    pub kind: RemarkKind,
    pub count: usize,
    /// The first of them, by their path.
    pub first: Vec<String>,
}

#[derive(Serialize, TS, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum RemarkKind {
    NotFound,
    WrongIndex,
    Incomplete,
    UnknownField,
}

impl From<&TocReport> for ContentsReport {
    fn from(r: &TocReport) -> ContentsReport {
        let all = [(RemarkKind::NotFound, &r.not_found), (RemarkKind::WrongIndex, &r.wrong_index), (RemarkKind::Incomplete, &r.incomplete), (RemarkKind::UnknownField, &r.unknown_fields)];
        let remarks = all.into_iter().filter(|x| !x.1.is_empty()).map(|(kind, v)| ContentsRemark { kind, count: v.len(), first: v.iter().take(NAMED).cloned().collect() }).collect();
        ContentsReport { trees: r.trees, nodes: r.nodes, remarks }
    }
}

/// Trees that were imported from a file.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct ContentsImported {
    pub changed: Changed,
    pub report: ContentsReport,
}

/// The name of a node in a path, as a build and the check give it.
fn named(s: &str) -> &str {
    if s.is_empty() { "(no title)" } else { s }
}

struct Item {
    row: Row,
    parent: Option<u32>,
    /// Where the nodes below it end.
    end: u32,
}

impl Item {
    fn word(&self) -> Option<&str> {
        match &self.row.node.target {
            Some(NodeTarget::Word(w, _)) => Some(w),
            Some(NodeTarget::Entry(_)) => self.row.headword.as_deref(),
            None => None,
        }
    }

    fn name(&self) -> &str {
        self.row.node.title.as_deref().or(self.word()).unwrap_or_default()
    }
}

/// What says whether anything has a word.
type Has<'a> = &'a dyn Fn(&str) -> bool;

#[derive(Default)]
pub(crate) struct Contents {
    /// The database's revision when they were read.
    revision: Option<u64>,
    /// Each after the one above it.
    items: Vec<Item>,
    /// Which nodes show what is below them.
    open: HashSet<Uuid>,
    gen: u64,
    view: Vec<u32>,
    filtered: bool,
}

impl Contents {
    fn load(&mut self, db: &Database) -> Result<()> {
        let revision = db.revision()?;
        if self.revision == Some(revision) {
            return Ok(());
        }
        let known: HashSet<Uuid> = self.items.iter().map(|i| i.row.uid).collect();
        let mut items: Vec<Item> = Vec::new();
        // The nodes above the next one.
        let mut above: Vec<u32> = Vec::new();
        for row in db.contents()? {
            let i = items.len() as u32;
            above.drain(row.depth as usize..).for_each(|a| items[a as usize].end = i);
            if !known.contains(&row.uid) && (row.depth == 0 || row.node.expanded) {
                self.open.insert(row.uid);
            }
            items.push(Item { row, parent: above.last().copied(), end: i + 1 });
            above.push(i);
        }
        let all = items.len() as u32;
        above.into_iter().for_each(|a| items[a as usize].end = all);
        let there: HashSet<Uuid> = items.iter().map(|i| i.row.uid).collect();
        self.open.retain(|u| there.contains(u));
        (self.items, self.revision) = (items, Some(revision));
        Ok(())
    }

    /// Forgets what was read, after the key rules or the whole database changed.
    pub fn reset(&mut self) {
        self.revision = None;
    }

    fn find(&self, uid: Uuid) -> Option<usize> {
        self.items.iter().position(|i| i.row.uid == uid)
    }

    /// Opens a node, or all of them, or closes it. `all`: also everything below it.
    pub fn set_open(&mut self, db: &Database, uid: Option<Uuid>, open: bool, all: bool) -> Result<()> {
        self.load(db)?;
        let of = match uid {
            None => 0..self.items.len(),
            Some(u) => match self.find(u) {
                Some(i) => i..if all { self.items[i].end as usize } else { i + 1 },
                None => 0..0,
            },
        };
        for i in &self.items[of] {
            if open {
                self.open.insert(i.row.uid);
            // Of all trees, what is directly in them stays in view.
            } else if uid.is_some() || i.row.depth > 0 {
                self.open.remove(&i.row.uid);
            }
        }
        Ok(())
    }

    /// Lists the trees as far as their nodes are open, or the nodes that have `query` in their title,
    /// word or slug. What is above the node `show` is opened.
    pub fn view(&mut self, db: &Database, rules: &NormProfile, has: Has, query: &str, show: Option<Uuid>, first: usize) -> Result<ContentsView> {
        self.load(db)?;
        let shown = show.and_then(|u| self.find(u));
        let q = rules.normalize(query);
        self.filtered = !q.is_empty();
        if self.filtered {
            let fits = |i: &Item| [i.row.node.title.as_deref(), i.word(), i.row.node.slug.as_deref()].into_iter().flatten().any(|s| rules.normalize(s).contains(&q));
            self.view = self.items.par_iter().enumerate().filter(|(_, i)| fits(i)).map(|x| x.0 as u32).collect();
        } else {
            let mut up = shown.and_then(|i| self.items[i].parent);
            while let Some(i) = up {
                self.open.insert(self.items[i as usize].row.uid);
                up = self.items[i as usize].parent;
            }
            self.view.clear();
            let mut i = 0;
            while let Some(x) = self.items.get(i) {
                self.view.push(i as u32);
                i = if self.open.contains(&x.row.uid) { i + 1 } else { x.end as usize };
            }
        }
        self.gen += 1;
        let trees = self.items.iter().filter(|i| i.row.depth == 0).count();
        Ok(ContentsView {
            gen: self.gen,
            total: self.view.len(),
            first: self.rows(has, self.gen, 0, first).unwrap_or_default(),
            node: shown.map(|i| self.row(i, has)),
            position: shown.and_then(|i| self.view.binary_search(&(i as u32)).ok()),
            trees,
            nodes: self.items.len() - trees,
        })
    }

    /// Lines of the view `gen`; `None` when it isn't the newest any more.
    pub fn rows(&self, has: Has, gen: u64, start: usize, count: usize) -> Option<Vec<ContentsRow>> {
        (gen == self.gen).then(|| self.view.iter().skip(start).take(count).map(|&i| self.row(i as usize, has)).collect())
    }

    fn row(&self, i: usize, has: Has) -> ContentsRow {
        let x = &self.items[i];
        let ContentsNode { title, target, anchor, slug, expanded } = x.row.node.clone();
        let (entry, index, leads) = match &target {
            None => (None, None, Leads::Heading),
            Some(NodeTarget::Entry(u)) => (Some(*u), None, if x.row.deleted { Leads::Deleted } else { Leads::Entry }),
            Some(NodeTarget::Word(w, n)) => (None, *n, if has(w) || (anchor.is_none() && anchors::ways(w).any(|(w, _)| has(w))) { Leads::Entry } else { Leads::Nowhere }),
        };
        let below = x.end as usize - i - 1;
        ContentsRow {
            uid: x.row.uid,
            depth: x.row.depth,
            word: x.word().map(str::to_owned),
            title,
            entry,
            index,
            anchor,
            slug,
            expanded,
            leads,
            below,
            open: below > 0 && !self.filtered && self.open.contains(&x.row.uid),
            path: self.filtered.then(|| self.path(x.parent)),
        }
    }

    /// The names from the tree down to a node, as a build writes them.
    fn path(&self, mut i: Option<u32>) -> String {
        let mut names = Vec::new();
        while let Some(x) = i.map(|i| &self.items[i as usize]) {
            // A tree without a title isn't in a path.
            if x.parent.is_some() || !x.name().is_empty() {
                names.push(named(x.name()));
            }
            i = x.parent;
        }
        names.reverse();
        names.join(" › ")
    }

    /// The name and the number of nodes below a node, for the label of a step.
    pub fn about(&mut self, db: &Database, uid: Uuid) -> Result<Option<(String, usize)>> {
        self.load(db)?;
        Ok(self.find(uid).map(|i| (named(self.items[i].name()).to_owned(), self.items[i].end as usize - i - 1)))
    }

    /// The node above a place, and the one it is in front of.
    pub fn spot(&mut self, db: &Database, at: Uuid, spot: Spot) -> Result<Option<(Option<Uuid>, Option<Uuid>)>> {
        self.load(db)?;
        let Some(i) = self.find(at) else { return Ok(None) };
        let (x, uid) = (&self.items[i], |i: usize| self.items[i].row.uid);
        let parent = x.parent.map(|p| uid(p as usize));
        let behind = x.end as usize;
        Ok(Some(match spot {
            Spot::Before => (parent, Some(at)),
            Spot::After => (parent, self.items.get(behind).filter(|n| n.parent == x.parent).map(|n| n.row.uid)),
            Spot::First => (Some(at), (behind > i + 1).then(|| uid(i + 1))),
            Spot::Last => (Some(at), None),
        }))
    }

    /// The same for one step; `None` when there is no way.
    pub fn shifted(&mut self, db: &Database, uid: Uuid, shift: Shift) -> Result<Option<(Option<Uuid>, Option<Uuid>)>> {
        self.load(db)?;
        let Some(i) = self.find(uid) else { return Ok(None) };
        let x = &self.items[i];
        let to = match shift {
            Shift::Up => self.sibling_before(i).map(|j| (j, Spot::Before)),
            Shift::Down => Some(x.end as usize).filter(|&j| self.items.get(j).is_some_and(|n| n.parent == x.parent)).map(|j| (j, Spot::After)),
            // A tree stays one, and a node stays in its tree.
            Shift::In => self.sibling_before(i).filter(|_| x.parent.is_some()).map(|j| (j, Spot::Last)),
            Shift::Out => x.parent.map(|p| p as usize).filter(|&p| self.items[p].parent.is_some()).map(|p| (p, Spot::After)),
        };
        match to {
            Some((j, spot)) => self.spot(db, self.items[j].row.uid, spot),
            None => Ok(None),
        }
    }

    /// The node that stands before this one, or else the one above it.
    pub fn before(&mut self, db: &Database, uid: Uuid) -> Result<Option<Uuid>> {
        self.load(db)?;
        let Some(i) = self.find(uid) else { return Ok(None) };
        Ok(self.sibling_before(i).or(self.items[i].parent.map(|p| p as usize)).map(|i| self.items[i].row.uid))
    }

    fn sibling_before(&self, i: usize) -> Option<usize> {
        let (mut j, mut last) = (self.items[i].parent.map_or(0, |p| p as usize + 1), None);
        while j < i {
            (last, j) = (Some(j), self.items[j].end as usize);
        }
        last
    }

    /// The node a line of the check is about: its path, perhaps with what it leads to. Of nodes with
    /// the same path, one that leads nowhere comes first if `lost`.
    pub fn of_line(&mut self, db: &Database, has: Has, line: &str, lost: bool) -> Result<Option<Uuid>> {
        self.load(db)?;
        let fits = |i: &usize| {
            let path = self.path(Some(*i as u32));
            line.strip_prefix(path.as_str()).is_some_and(|rest| rest.is_empty() || rest.starts_with(" → "))
        };
        // Most nodes have another name than the last one of the path, and needn't be put together.
        let all: Vec<usize> = (0..self.items.len()).filter(|&i| line.contains(self.items[i].name())).filter(fits).collect();
        let is_lost = |i: &&usize| matches!(self.row(**i, has).leads, Leads::Deleted | Leads::Nowhere);
        Ok(all.iter().find(|i| lost == is_lost(i)).or(all.first()).map(|&i| self.items[i].row.uid))
    }
}
