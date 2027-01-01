//! The settings an author changes in the app. The manifest holds more, which stays as it is.

use std::collections::{BTreeMap, BTreeSet};

use odix_core::{CaseFold, ContentType};
use odix_project::{Error, Manifest};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::Result;

#[derive(Serialize, Deserialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct Settings {
    pub title: String,
    pub description: String,
    pub languages: Vec<String>,
    /// Empty: not given.
    pub author: String,
    pub licence: String,
    #[ts(type = "'html' | 'html-compact' | 'markdown' | 'json' | 'text'")]
    pub content: ContentType,
    #[ts(type = "'full' | 'turkic' | 'none'")]
    pub casefold: CaseFold,
    pub strip_marks: bool,
    /// The characters that are left out of keys, one after the other.
    pub strip_chars: String,
    /// The name of the built files, without an extension.
    pub file_name: String,
    pub profiles: Vec<BuildProfile>,
    pub default_profile: String,
    /// MDict's numbered styles, by their numbers.
    pub styles: Vec<NumberedStyle>,
    /// What the fields of entries in JSON mean.
    pub json: JsonFields,
    /// The author's own properties, as the text of a JSON object. Empty: none.
    pub custom: String,
}

/// Lists of JSON Pointers, in which `*` stands for every item or field.
#[derive(Serialize, Deserialize, TS, Clone, Debug, Default, PartialEq, Eq)]
pub struct JsonFields {
    /// Full-text search doesn't look here.
    pub no_search: Vec<String>,
    /// These strings are HTML.
    pub markup: Vec<String>,
    /// These strings are headwords of the dictionary.
    pub words: Vec<String>,
}

/// What a marker such as `` `3` `` in compact HTML stands for.
#[derive(Serialize, Deserialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct NumberedStyle {
    pub number: u32,
    /// The HTML before and after the text.
    pub open: String,
    pub close: String,
}

/// Which entries use the numbered styles.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct StyleUse {
    /// Numbers and how many entries use them, also numbers without a style.
    pub used: Vec<(u32, usize)>,
    /// How many entries use one that was changed, added or taken out.
    pub changed: usize,
}

type Styles = BTreeMap<String, [String; 2]>;

/// The highest number of a style in a dictionary.
const MAX_STYLE: u32 = 255;

/// The styles for the manifest that has `old` now.
pub(crate) fn styles_of(list: &[NumberedStyle], old: &Styles) -> Result<Styles> {
    let mut out = Styles::new();
    for s in list {
        let (n, name) = (s.number, s.number.to_string());
        if !(1..=MAX_STYLE).contains(&n) && !old.contains_key(&name) {
            return Err(Error::Invalid(format!("the number of a style must be between 1 and {MAX_STYLE}, not {n}")));
        }
        if [&s.open, &s.close].iter().any(|t| t.contains(['\r', '\n'])) {
            return Err(Error::Invalid(format!("the HTML of style {n} must be in one line")));
        }
        if out.insert(name, [s.open.clone(), s.close.clone()]).is_some() {
            return Err(Error::Invalid(format!("there are two styles with the number {n}")));
        }
    }
    Ok(out)
}

/// The numbers whose style isn't the same in both.
pub(crate) fn changed_styles(a: &Styles, b: &Styles) -> BTreeSet<u32> {
    a.keys().chain(b.keys()).filter(|n| a.get(*n) != b.get(*n)).filter_map(|n| n.parse().ok()).collect()
}

#[derive(Serialize, Deserialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct BuildProfile {
    pub name: String,
    /// How hard to compress, 1 to 22.
    pub level: i32,
    /// Whether the file can be searched by the text of its entries.
    pub fts: bool,
    /// Whether the finished file is compared with the project.
    pub verify: bool,
}

impl Settings {
    pub(crate) fn of(m: &Manifest) -> Settings {
        let d = &m.dictionary;
        Settings {
            title: d.title.clone(),
            description: d.description.clone(),
            languages: d.languages.clone(),
            author: d.author.clone().unwrap_or_default(),
            licence: d.licence.clone().unwrap_or_default(),
            content: d.content,
            casefold: d.casefold,
            strip_marks: d.strip_marks,
            strip_chars: d.strip_chars.clone(),
            file_name: m.file_name.clone(),
            profiles: m.profiles.iter().map(|(name, p)| BuildProfile { name: name.clone(), level: p.level, fts: p.fts, verify: p.verify }).collect(),
            default_profile: m.default_profile.clone(),
            styles: {
                let mut styles: Vec<_> = d.compact_styles.iter().filter_map(|(n, [open, close])| Some(NumberedStyle { number: n.parse().ok()?, open: open.clone(), close: close.clone() })).collect();
                styles.sort_by_key(|s| s.number);
                styles
            },
            json: d.json.as_ref().map_or_else(Default::default, |j| JsonFields { no_search: j.meta.no_search.clone(), markup: j.meta.markup.clone(), words: j.meta.words.clone() }),
            custom: if d.custom.is_empty() { String::new() } else { serde_json::to_string_pretty(&d.custom).expect("it was JSON") },
        }
    }

    /// The manifest with these settings.
    pub(crate) fn put_into(&self, m: &mut Manifest) -> Result<()> {
        let invalid = |why: &str| Err(Error::Invalid(why.into()));
        if self.title.trim().is_empty() {
            return invalid("the title is empty");
        }
        if self.profiles.iter().any(|p| !(1..=22).contains(&p.level)) {
            return invalid("the compression level must be between 1 and 22");
        }
        if !m.profiles.contains_key(&self.default_profile) {
            return invalid("the default build profile doesn't exist");
        }
        let custom = match self.custom.trim() {
            "" => Default::default(),
            text => serde_json::from_str(text).map_err(|e| Error::Invalid(format!("the author\u{2019}s own properties aren\u{2019}t a JSON object: {e}")))?,
        };
        let styles = styles_of(&self.styles, &m.dictionary.compact_styles)?;
        let given = |s: &str| Some(s.trim().to_owned()).filter(|s| !s.is_empty());
        let d = &mut m.dictionary;
        d.title = self.title.trim().into();
        d.description = self.description.clone();
        d.languages = self.languages.iter().filter_map(|l| given(l)).collect();
        d.author = given(&self.author);
        d.licence = given(&self.licence);
        d.content = self.content;
        d.compact_styles = styles;
        d.custom = custom;
        if d.content == ContentType::Json || d.json.is_some() {
            let list = |v: &[String]| v.iter().filter_map(|p| given(p)).collect();
            let j = &mut d.json.get_or_insert_default().meta;
            (j.no_search, j.markup, j.words) = (list(&self.json.no_search), list(&self.json.markup), list(&self.json.words));
        }
        d.casefold = self.casefold;
        d.strip_marks = self.strip_marks;
        let mut seen = std::collections::HashSet::new();
        d.strip_chars = self.strip_chars.chars().filter(|&c| seen.insert(c)).collect();
        m.file_name = self.file_name.clone();
        m.default_profile = self.default_profile.clone();
        for p in &self.profiles {
            let old = m.profiles.get_mut(&p.name).ok_or_else(|| Error::Invalid(format!("no build profile {:?}", p.name)))?;
            (old.level, old.fts, old.verify) = (p.level, p.fts, p.verify);
        }
        Ok(())
    }
}
