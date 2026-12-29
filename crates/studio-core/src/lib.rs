//! What ODIX Studio does, without a window: open projects, their entry lists, edits, previews and
//! builds. Nothing here knows Tauri, so all of it can be tested headless and moved to another shell.
//!
//! Every call names the project it is about. There is no "current project" here.

mod drafts;
mod jobs;
mod list;
mod media;
mod preview;
mod project;
mod redirects;
mod settings;
mod speex;
mod studio;
#[cfg(test)]
mod tests;

pub use drafts::{Recovered, Unsaved};
pub use jobs::{Cancel, JobProgress, Reporter};
pub use list::{ListView, Match, Row};
pub use media::{LibraryEntry, LibraryFolder, LibraryUse, Media, MediaFile, MediaFiles, MediaSource};
pub use preview::{Preview, PREVIEW_CSP};
pub use project::{Changed, CheckResult, Draft, EntryDetail, Generation, OpenProject, MissingFile, ProjectState, SnapshotInfo, Status, TemplateText};
pub use redirects::{RedirectRow, RedirectTarget, RedirectView};
pub use settings::{BuildProfile, Settings};
pub use studio::{BuildAllSettings, BuildStep, GroupItem, ImportResult, LibraryView, NewProject, ProjectItem, SolutionView, StepState, Studio};

pub use odix_project::{EntryStatus, Error, Uuid};

pub type Result<T> = odix_project::Result<T>;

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
        add(crate::TemplateText::decl());
        add(crate::LibraryUse::decl());
        add(crate::LibraryEntry::decl());
        add(crate::LibraryFolder::decl());
        add(crate::MediaSource::decl());
        add(crate::MediaFile::decl());
        add(crate::MediaFiles::decl());
        add(crate::BuildProfile::decl());
        add(crate::Settings::decl());
        add(crate::MissingFile::decl());
        add(crate::CheckResult::decl());
        add(crate::ProjectItem::decl());
        add(crate::GroupItem::decl());
        add(crate::BuildAllSettings::decl());
        add(crate::SolutionView::decl());
        add(crate::StepState::decl());
        add(crate::BuildStep::decl());
        add(crate::LibraryView::decl());
        add(crate::NewProject::decl());
        add(crate::ImportResult::decl());
        add(crate::JobProgress::decl());
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../ui/src/types.ts");
        if std::fs::read_to_string(path).ok().as_deref() != Some(&out) {
            std::fs::write(path, out).unwrap();
            assert!(std::env::var_os("CI").is_none(), "ui/src/types.ts was out of date");
        }
    }
}
