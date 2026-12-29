//! The entry list. SQLite keeps the entries, but the list is shown from memory: a page of rows or
//! a filter then takes no longer at the end of a million entries than at the start.

use std::collections::BTreeSet;
use std::sync::{Arc, OnceLock};

use memchr::memmem::Finder;
use odix_core::{CaseFold, NormProfile};
use odix_project::{Database, EntryStatus, Error, Uuid};
use rayon::prelude::*;
use rayon::{ThreadPool, ThreadPoolBuilder};
use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::project::Status;
use crate::Result;

/// Entries searched by one task.
const STEP: usize = 1 << 16;

/// The list's own threads: on the ones builds use, a filter would wait for a build's work.
pub(crate) fn threads() -> &'static ThreadPool {
    static POOL: OnceLock<ThreadPool> = OnceLock::new();
    POOL.get_or_init(|| {
        let n = std::thread::available_parallelism().map_or(1, |n| n.get().min(4));
        ThreadPoolBuilder::new().num_threads(n).build().expect("starting the list's threads")
    })
}

/// What the interface shows of an entry: its id, headword and status.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct Row(#[ts(type = "string")] pub Uuid, pub String, pub Status);

/// How a headword has to match what the list is filtered by.
#[derive(Serialize, Deserialize, TS, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Match {
    #[default]
    Starts,
    Contains,
    Ends,
    Exact,
    /// A regular expression that fits some part of the headword as it is written.
    Regex,
}

/// What the list can be filtered by, checked and ready to be used again after every change.
pub(crate) enum Query {
    Key(String, Match),
    Regex(Regex),
}

impl Query {
    pub fn all() -> Query {
        Query::Key(String::new(), Match::default())
    }

    /// Fails when `query` is not a regular expression but should be one.
    pub fn new(query: &str, how: Match, rules: &NormProfile) -> Result<Query> {
        if how != Match::Regex || query.is_empty() {
            return Ok(Query::Key(rules.normalize(query), how));
        }
        let r = RegexBuilder::new(query).case_insensitive(rules.casefold != CaseFold::None).build();
        // The error shows the pattern again over several lines; its last one says what is wrong.
        let r = r.map_err(|e| Error::Invalid(e.to_string().lines().last().unwrap_or_default().trim_start_matches("error: ").to_owned()))?;
        Ok(Query::Regex(r))
    }
}

/// The list as it is filtered now. Rows are asked for by this `gen`; a newer one makes it stale.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct ListView {
    #[ts(type = "number")]
    pub gen: u64,
    pub total: usize,
    /// The first rows, so that a new filter needs one call only.
    pub first: Vec<Row>,
}

/// Many short strings in one, each ended by a line break.
#[derive(Default)]
struct Texts {
    all: String,
    ends: Vec<usize>,
}

impl Texts {
    fn push(&mut self, s: &str) {
        self.all.push_str(s);
        self.all.push('\n');
        self.ends.push(self.all.len());
    }
    fn start(&self, i: usize) -> usize {
        i.checked_sub(1).map_or(0, |i| self.ends[i])
    }
    fn get(&self, i: u32) -> &str {
        &self.all[self.start(i as usize)..self.ends[i as usize] - 1]
    }
}

/// What the list needs to know of every entry. An entry is a slot; slots are only added, and
/// `order` says which are in the list and where.
pub(crate) struct Index {
    rules: NormProfile,
    uids: Vec<Uuid>,
    heads: Texts,
    keys: Texts,
    status: Vec<EntryStatus>,
    order: Arc<Vec<u32>>,
}

impl Index {
    pub fn load(db: &Database, rules: NormProfile) -> Result<Index> {
        let mut x = Index { rules, uids: Vec::new(), heads: Texts::default(), keys: Texts::default(), status: Vec::new(), order: Arc::default() };
        db.for_each_entry(&mut |e| {
            x.push(e.uid, &e.headword, &e.norm_key, e.status);
            Ok(())
        })?;
        x.order = Arc::new((0..x.uids.len() as u32).collect());
        Ok(x)
    }

    fn push(&mut self, uid: Uuid, headword: &str, key: &str, status: EntryStatus) -> u32 {
        self.uids.push(uid);
        self.heads.push(headword);
        self.keys.push(key);
        self.status.push(status);
        self.uids.len() as u32 - 1
    }

    pub fn len(&self) -> usize {
        self.order.len()
    }

    /// The place of a slot in the list, apart from the author's order of one headword's entries.
    fn place(&self, slot: u32) -> (&str, &str) {
        (self.keys.get(slot), self.heads.get(slot))
    }

    fn range(&self, view: &[u32], key: &str, headword: &str) -> std::ops::Range<usize> {
        view.partition_point(|&s| self.place(s) < (key, headword))..view.partition_point(|&s| self.place(s) <= (key, headword))
    }

    /// Reads all entries again.
    pub fn read_again(&mut self, db: &Database) -> Result<()> {
        *self = Index::load(db, self.rules.clone())?;
        Ok(())
    }

    /// Reads the entries of these headwords again, after a change to them.
    pub fn refresh(&mut self, db: &Database, headwords: &BTreeSet<String>) -> Result<()> {
        // Slots nobody uses any more add up; reading everything anew clears them.
        if headwords.len() > 1000 || self.uids.len() > self.order.len() * 2 + 100_000 {
            return self.read_again(db);
        }
        let mut order = std::mem::take(&mut self.order);
        let list = Arc::make_mut(&mut order);
        for h in headwords {
            let key = self.rules.normalize(h);
            let old = self.range(list, &key, h);
            let new: Vec<u32> = db.entries_of(h)?.iter().map(|e| self.push(e.uid, h, &key, e.status)).collect();
            list.splice(old, new);
        }
        self.order = order;
        Ok(())
    }

    /// What the keys of the list are made by.
    pub fn rules(&self) -> &NormProfile {
        &self.rules
    }

    /// The entries whose headword matches `query` and that have this status. `None` when `stop` asked to give up.
    pub fn filter(&self, query: &Query, status: Option<EntryStatus>, stop: &(dyn Fn() -> bool + Sync)) -> Option<Arc<Vec<u32>>> {
        let status_fits = |s: u32| status.is_none_or(|x| self.status[s as usize] == x);
        let (query, how) = match query {
            Query::Key(query, how) => (query, *how),
            Query::Regex(r) => {
                let search = |part: &[u32]| if stop() { Vec::new() } else { part.iter().copied().filter(|&s| status_fits(s) && r.is_match(self.heads.get(s))).collect() };
                let found: Vec<Vec<u32>> = threads().install(|| self.order.par_chunks(STEP / 16).map(search).collect());
                return if stop() { None } else { Some(Arc::new(found.concat())) };
            }
        };
        if query.is_empty() {
            return Some(if status.is_none() { self.order.clone() } else { Arc::new(self.order.iter().copied().filter(|&s| status_fits(s)).collect()) });
        }
        // The list is in the order of the keys, so these stand together.
        if matches!(how, Match::Starts | Match::Exact) {
            let from = self.order.partition_point(|&s| self.keys.get(s) < query.as_str());
            let fits = |s: u32| if how == Match::Exact { self.keys.get(s) == query } else { self.keys.get(s).starts_with(query) };
            let count = self.order[from..].partition_point(|&s| fits(s));
            return Some(Arc::new(self.order[from..from + count].iter().copied().filter(|&s| status_fits(s)).collect()));
        }
        let query = if how == Match::Ends { format!("{query}\n") } else { query.clone() };
        // Which slots contain it, a bit for each, found in the joined keys.
        let (find, n) = (Finder::new(&query), self.uids.len());
        let search = |c: usize| {
            let (first, end) = (c * STEP, ((c + 1) * STEP).min(n));
            let mut bits = vec![0u64; STEP / 64];
            if stop() {
                return bits;
            }
            let (text, mut at, text_end) = (self.keys.all.as_bytes(), self.keys.start(first), self.keys.ends[end - 1]);
            let mut slot = first;
            while let Some(hit) = find.find(&text[at..text_end]) {
                let hit = at + hit;
                slot += self.keys.ends[slot..end].partition_point(|&e| e <= hit);
                bits[(slot - first) / 64] |= 1 << (slot % 64);
                at = self.keys.ends[slot];
            }
            bits
        };
        let found: Vec<Vec<u64>> = threads().install(|| (0..n.div_ceil(STEP)).into_par_iter().map(search).collect());
        if stop() {
            return None;
        }
        let bits = found.concat();
        Some(Arc::new(self.order.iter().copied().filter(|&s| bits[s as usize / 64] >> (s % 64) & 1 == 1 && status_fits(s)).collect()))
    }

    pub fn rows(&self, view: &[u32], start: usize, count: usize) -> Vec<Row> {
        view.iter().skip(start).take(count).map(|&s| Row(self.uids[s as usize], self.heads.get(s).to_owned(), self.status[s as usize].into())).collect()
    }

    /// Where an entry is in `view`, which may leave it out.
    pub fn position(&self, view: &[u32], uid: Uuid, headword: &str) -> Option<usize> {
        let key = self.rules.normalize(headword);
        self.range(view, &key, headword).find(|&i| self.uids[view[i] as usize] == uid)
    }

    /// Where an entry is in the whole list, which is also its number in a built file.
    pub fn number(&self, uid: Uuid, headword: &str) -> Option<usize> {
        self.position(&self.order, uid, headword)
    }

    /// The first entry whose headword is `word` by the key rules, one spelled the same first.
    pub fn find(&self, word: &str) -> Option<Uuid> {
        let key = self.rules.normalize(word);
        if key.is_empty() {
            return None;
        }
        let exact = self.range(&self.order, &key, word).next();
        let at = exact.unwrap_or_else(|| self.order.partition_point(|&s| self.keys.get(s) < key.as_str()));
        self.order.get(at).filter(|&&s| self.keys.get(s) == key).map(|&s| self.uids[s as usize])
    }

    /// Every entry in the list, to compare with one read anew.
    #[cfg(test)]
    pub fn all(&self) -> Vec<(Uuid, String, String, EntryStatus)> {
        self.order.iter().map(|&s| (self.uids[s as usize], self.heads.get(s).to_owned(), self.keys.get(s).to_owned(), self.status[s as usize])).collect()
    }
}
