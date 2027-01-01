//! What ODIX Studio does, without a window: open projects, their entry lists, edits, previews and
//! builds. Nothing here knows Tauri, so all of it can be tested headless and moved to another shell.
//!
//! Every call names the project it is about. There is no "current project" here.

mod compare;
mod contents;
mod drafts;
mod jobs;
mod list;
mod media;
mod phone;
mod preview;
mod project;
mod redirects;
mod replace;
mod settings;
mod shared;
mod speex;
mod studio;
mod user;
#[cfg(test)]
mod tests;

pub use compare::{Choices, Chosen, ComparedList, ComparedMedia, ComparedRow, ComparedTexts, ComparisonView, EarlierImport, GroupCount, Imported, Names, Outcome, SourceLook, SourceRelation};
pub use contents::{ContentsImported, ContentsLink, ContentsRemark, ContentsReport, ContentsRow, ContentsText, ContentsView, Leads, RemarkKind, Shift, Spot};
pub use drafts::{Recovered, Unsaved};
pub use odix_project::layout::format as format_html;
pub use jobs::{Cancel, JobProgress, Reporter};
pub use list::{ListView, Match, Row};
pub use media::{LibraryEntry, LibraryFolder, LibraryUse, Media, MediaFile, MediaFiles, MediaSource};
pub use phone::{phone_addresses, PhoneAddress, PhoneTexts, PhoneView, QrCode};
pub use preview::{Preview, TextProblem, CLICKS, PREVIEW_CSP};
pub use project::{Changed, CheckResult, DeadLink, Draft, EntryDetail, Generation, LinkedTo, OpenProject, MissingFile, ProjectState, PublishCheck, PublishChoices, SnapshotInfo, Status, TemplateText, WrongEntry};
pub use redirects::{RedirectRow, RedirectTarget, RedirectView};
pub use replace::{BulkDone, FoundRow, FoundTexts, FoundView, LinksView, Replaced, Rows, Search};
pub use settings::{BuildProfile, JsonFields, NumberedStyle, Settings, StyleUse};
pub use shared::{SharedDone, SharedLacking, SharedMoved, SharedPart, SharedTemplate, SharedView};
pub use studio::{BuildAllSettings, BuildStep, GroupItem, ImportChoices, ImportResult, LibraryView, NewProject, ProjectItem, SolutionView, StepState, Studio};
pub use user::{UserFile, UserFiles};

pub use odix_project::shared::Place;
pub use odix_project::update::{Choice, Group};
pub use odix_project::{EntryStatus, Error, Uuid};

pub type Result<T> = odix_project::Result<T>;

/// An entry in JSON laid out in lines, as an import does it. What isn't JSON stays as it is.
pub fn format_json(text: &str) -> String {
    odix_core::view::json::format(text, 2).unwrap_or_else(|_| text.into())
}

/// Takes a lock also after a panic elsewhere: what it guards is only ever replaced whole.
fn locked<T>(m: &std::sync::Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Every type the interface uses goes into one TypeScript file, written by `cargo test`.
#[cfg(test)]
mod bindings {
    use ts_rs::TS;

    #[test]
    fn write_typescript_types() {
        let mut out = String::from("// Written by `cargo test -p studio-core`. Don't edit.\n\n");
        let mut add = |decl: String| {
            out.push_str("export ");
            out.push_str(&decl);
            out.push_str("\n\n");
        };
        add(crate::Status::decl());
        add(crate::Match::decl());
        add(crate::Row::decl());
        add(crate::ListView::decl());
        add(crate::LinkedTo::decl());
        add(crate::EntryDetail::decl());
        add(crate::Draft::decl());
        add(crate::Unsaved::decl());
        add(crate::Recovered::decl());
        add(crate::SnapshotInfo::decl());
        add(crate::Generation::decl());
        add(crate::ProjectState::decl());
        add(crate::Changed::decl());
        add(crate::RedirectTarget::decl());
        add(crate::RedirectRow::decl());
        add(crate::RedirectView::decl());
        add(crate::Leads::decl());
        add(crate::ContentsRow::decl());
        add(crate::ContentsView::decl());
        add(crate::ContentsText::decl());
        add(crate::Spot::decl());
        add(crate::Shift::decl());
        add(crate::ContentsLink::decl());
        add(crate::RemarkKind::decl());
        add(crate::ContentsRemark::decl());
        add(crate::ContentsReport::decl());
        add(crate::ContentsImported::decl());
        add(crate::TemplateText::decl());
        add(crate::TextProblem::decl());
        add(crate::LibraryUse::decl());
        add(crate::LibraryEntry::decl());
        add(crate::LibraryFolder::decl());
        add(crate::MediaSource::decl());
        add(crate::MediaFile::decl());
        add(crate::MediaFiles::decl());
        add(crate::BuildProfile::decl());
        add(crate::NumberedStyle::decl());
        add(crate::JsonFields::decl());
        add(crate::Settings::decl());
        add(crate::StyleUse::decl());
        add(crate::UserFile::decl());
        add(crate::UserFiles::decl());
        add(crate::MissingFile::decl());
        add(crate::DeadLink::decl());
        add(crate::WrongEntry::decl());
        add(crate::CheckResult::decl());
        add(crate::PublishChoices::decl());
        add(crate::PublishCheck::decl());
        add(crate::PhoneAddress::decl());
        add(crate::PhoneTexts::decl());
        add(crate::QrCode::decl());
        add(crate::PhoneView::decl());
        add(crate::ProjectItem::decl());
        add(crate::GroupItem::decl());
        add(crate::BuildAllSettings::decl());
        add(crate::SolutionView::decl());
        add(crate::StepState::decl());
        add(crate::BuildStep::decl());
        add(crate::LibraryView::decl());
        add(crate::NewProject::decl());
        add(crate::ImportChoices::decl());
        add(crate::ImportResult::decl());
        add(crate::JobProgress::decl());
        // Types of `odix-project`, by the names it gives them.
        let names = |v: Vec<serde_json::Value>| v.iter().map(|x| x.to_string()).collect::<Vec<_>>().join(" | ");
        add(format!("type Group = {};", names(crate::Group::ALL.map(|g| serde_json::to_value(g).unwrap()).to_vec())));
        use crate::Choice::{Beside, Delete, Keep, Take};
        add(format!("type Choice = {};", names([Keep, Take, Beside, Delete].map(|c| serde_json::to_value(c).unwrap()).to_vec())));
        add(crate::SourceRelation::decl());
        add(crate::EarlierImport::decl());
        add(crate::SourceLook::decl());
        add(crate::Outcome::decl());
        add(crate::GroupCount::decl());
        add(crate::Choices::decl());
        add(crate::Names::decl());
        add(crate::ComparedMedia::decl());
        add(crate::ComparisonView::decl());
        add(crate::ComparedRow::decl());
        add(crate::ComparedList::decl());
        add(crate::Chosen::decl());
        add(crate::ComparedTexts::decl());
        add(crate::Imported::decl());
        add(crate::Rows::decl());
        add(crate::Search::decl());
        add(crate::FoundRow::decl());
        add(crate::FoundView::decl());
        add(crate::FoundTexts::decl());
        add(crate::BulkDone::decl());
        add(crate::Replaced::decl());
        add(crate::LinksView::decl());
        use odix_project::shared::Kind::{Comment, Css, Element, InlineScript, Script, Wrapper};
        add(format!("type SharedKind = {};", names([Css, Script, InlineScript, Comment, Element, Wrapper].map(|k| serde_json::to_value(k).unwrap()).to_vec())));
        use crate::Place::{BodyFooter, Entry, PageHead};
        add(format!("type SharedPlace = {};", names([PageHead, BodyFooter, Entry].map(|p| serde_json::to_value(p).unwrap()).to_vec())));
        add(crate::SharedPart::decl());
        add(crate::SharedTemplate::decl());
        add(crate::SharedView::decl());
        add(crate::SharedLacking::decl());
        add(crate::SharedDone::decl());
        add(crate::SharedMoved::decl());
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../ui/src/types.ts");
        if std::fs::read_to_string(path).ok().as_deref() != Some(&out) {
            std::fs::write(path, out).unwrap();
            assert!(std::env::var_os("CI").is_none(), "ui/src/types.ts was out of date");
        }
    }
}
