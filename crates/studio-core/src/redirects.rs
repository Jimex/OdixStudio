//! The list of redirects: read whole from the database when it is looked at, and again after a
//! change. Dictionaries have fewer of them than entries, and they are edited far less often.

use odix_core::NormProfile;
use odix_project::{Database, Target, Uuid};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::list::Index;
use crate::Result;

/// Where a redirect leads.
#[derive(Serialize, Deserialize, TS, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "kind", content = "to", rename_all = "lowercase")]
pub enum RedirectTarget {
    /// Every entry of this headword.
    Headword(String),
    /// One entry.
    Entry(#[ts(type = "string")] Uuid),
}

impl From<RedirectTarget> for Target {
    fn from(t: RedirectTarget) -> Target {
        match t {
            RedirectTarget::Headword(h) => Target::Headword(h),
            RedirectTarget::Entry(uid) => Target::Entry(uid),
        }
    }
}

#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct RedirectRow {
    #[ts(type = "string")]
    pub uid: Uuid,
    pub key: String,
    /// The target's headword; empty for an entry that was deleted.
    pub target: String,
    /// The entry, when it leads to one entry only.
    #[ts(type = "string | null")]
    pub entry: Option<Uuid>,
    /// The place in the entry it leads to: the `id` of an element there.
    pub anchor: Option<String>,
    /// Whether an entry or another redirect is there. A longer chain may still lead nowhere, which
    /// the project check finds.
    pub leads: bool,
}

#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct RedirectView {
    #[ts(type = "number")]
    pub gen: u64,
    pub total: usize,
    pub first: Vec<RedirectRow>,
    /// The place of the redirect that was asked for, if it is in the view.
    pub position: Option<usize>,
}

struct Item {
    uid: Uuid,
    key: String,
    norm_key: String,
    target: String,
    entry: Option<Uuid>,
    anchor: Option<String>,
}

#[derive(Default)]
pub(crate) struct Redirects {
    /// The database's revision when they were read.
    revision: Option<u64>,
    items: Vec<Item>,
    gen: u64,
    view: Vec<u32>,
}

impl Redirects {
    pub fn load(&mut self, db: &Database) -> Result<()> {
        let revision = db.revision()?;
        if self.revision == Some(revision) {
            return Ok(());
        }
        let mut items = Vec::new();
        db.for_each_redirect(&mut |r| {
            let (target, entry) = match r.target {
                Target::Headword(h) => (h, None),
                Target::Entry(uid) => (String::new(), Some(uid)),
            };
            items.push(Item { uid: r.uid, key: r.key, norm_key: r.norm_key, target, entry, anchor: r.anchor });
            Ok(())
        })?;
        for i in &mut items {
            if let Some(uid) = i.entry {
                i.target = db.entry(uid)?.map_or(String::new(), |e| e.headword);
            }
        }
        items.par_sort_by(|a, b| (&a.norm_key, &a.key, a.uid).cmp(&(&b.norm_key, &b.key, b.uid)));
        (self.items, self.revision) = (items, Some(revision));
        Ok(())
    }

    /// Forgets what was read, after the key rules or the whole database changed.
    pub fn reset(&mut self) {
        self.revision = None;
    }

    /// Whether one of them has this key, by the key rules.
    pub fn has(&self, key: &str) -> bool {
        !key.is_empty() && self.items.binary_search_by(|x| x.norm_key.as_str().cmp(key)).is_ok()
    }

    /// Shows the redirects whose key or target contains `query`.
    pub fn view(&mut self, db: &Database, index: &Index, rules: &NormProfile, query: &str, show: Option<Uuid>, first: usize) -> Result<RedirectView> {
        self.load(db)?;
        let q = rules.normalize(query);
        self.view = if q.is_empty() {
            (0..self.items.len() as u32).collect()
        } else {
            self.items.par_iter().enumerate().filter(|(_, r)| r.norm_key.contains(&q) || rules.normalize(&r.target).contains(&q)).map(|x| x.0 as u32).collect()
        };
        self.gen += 1;
        let position = show.and_then(|uid| self.view.iter().position(|&i| self.items[i as usize].uid == uid));
        Ok(RedirectView { gen: self.gen, total: self.view.len(), first: self.rows(index, rules, self.gen, 0, first).unwrap_or_default(), position })
    }

    /// Rows of the view `gen`; `None` when it isn't the newest any more.
    pub fn rows(&self, index: &Index, rules: &NormProfile, gen: u64, start: usize, count: usize) -> Option<Vec<RedirectRow>> {
        let row = |&i: &u32| {
            let r = &self.items[i as usize];
            let leads = match r.entry {
                Some(_) => !r.target.is_empty(),
                None => {
                    let key = rules.normalize(&r.target);
                    let at = self.items.partition_point(|x| x.norm_key < key);
                    index.find(&r.target).is_some() || (key != r.norm_key && !key.is_empty() && self.items.get(at).is_some_and(|x| x.norm_key == key))
                }
            };
            RedirectRow { uid: r.uid, key: r.key.clone(), target: r.target.clone(), entry: r.entry, anchor: r.anchor.clone(), leads }
        };
        (gen == self.gen).then(|| self.view.iter().skip(start).take(count).map(row).collect())
    }
}
