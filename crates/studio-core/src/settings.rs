//! The settings an author changes in the app. The manifest holds more, which stays as it is.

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
    #[ts(type = "'html' | 'html-compact' | 'markdown' | 'text'")]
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
        let given = |s: &str| Some(s.trim().to_owned()).filter(|s| !s.is_empty());
        let d = &mut m.dictionary;
        d.title = self.title.trim().into();
        d.description = self.description.clone();
        d.languages = self.languages.iter().filter_map(|l| given(l)).collect();
        d.author = given(&self.author);
        d.licence = given(&self.licence);
        d.content = self.content;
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
