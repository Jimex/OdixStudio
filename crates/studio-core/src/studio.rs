//! The open Solution and its open projects.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use odix_project::import::{import, ImportOptions};
use odix_project::{snapshot, Error, Manifest, Project, Uuid};
use odix_tools::job::Job;
use odix_workspace::{State, Workspace};
use serde::Serialize;
use ts_rs::TS;

use crate::preview::Preview;
use crate::project::{OpenProject, SnapshotInfo};
use crate::{locked, Result};

#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct ProjectItem {
    #[ts(type = "string")]
    pub id: Uuid,
    /// Its dictionary's title, or its path when it can't be read.
    pub title: String,
    pub path: String,
    /// Why it can't be used, if so.
    pub problem: Option<String>,
}

/// The Solution as the explorer shows it.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct SolutionView {
    pub name: String,
    /// Its file; missing for one that was never saved, such as the one around a project that was
    /// opened alone.
    pub path: Option<String>,
    pub projects: Vec<ProjectItem>,
}

#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct ImportResult {
    pub solution: SolutionView,
    pub entries: usize,
    pub redirects: usize,
    pub warnings: Vec<String>,
}

#[derive(Default)]
struct Opened {
    workspace: Option<Workspace>,
    projects: HashMap<Uuid, Arc<OpenProject>>,
}

#[derive(Default)]
pub struct Studio(Mutex<Opened>);

impl Studio {
    /// The open Solution, if there is one.
    pub fn solution(&self) -> Option<SolutionView> {
        locked(&self.0).workspace.as_ref().map(view)
    }

    /// Opens a project alone, in an unsaved Solution of its own. What was open before is closed,
    /// but only once this has worked.
    pub fn open_project(&self, manifest: &Path, job: &dyn Job) -> Result<SolutionView> {
        let workspace = Workspace::around(manifest)?;
        let id = workspace.solution().projects[0].id;
        // Opening it a second time would find it locked by ourselves.
        if let Some(p) = self.opened(id) {
            if same_file(&p, manifest)? {
                return Ok(view(locked(&self.0).workspace.insert(workspace)));
            }
            return Err(Error::Invalid("a copy of this project, with the same project_id, is open already".into()));
        }
        let project = OpenProject::open(manifest, job)?;
        Ok(self.replace(workspace, project))
    }

    /// Makes an empty project in a new or empty folder and opens it.
    pub fn create_project(&self, folder: &Path, title: &str) -> Result<SolutionView> {
        let title = title.trim();
        if title.is_empty() {
            return Err(Error::Invalid("the title is empty".into()));
        }
        let name = folder.file_name().map_or_else(|| "dictionary".into(), |n| n.to_string_lossy());
        let project = Project::create(folder, Manifest::new(&name, title))?;
        self.show_new(project)
    }

    /// Imports an MDX file or source texts into a new or empty folder and opens the project.
    pub fn import(&self, sources: &[PathBuf], folder: &Path, expand_compact: bool, job: &dyn Job) -> Result<ImportResult> {
        let (project, r) = import(sources, folder, &ImportOptions { expand_compact }, job)?;
        Ok(ImportResult { solution: self.show_new(project)?, entries: r.entries, redirects: r.redirects, warnings: r.warnings })
    }

    fn show_new(&self, project: Project) -> Result<SolutionView> {
        let workspace = Workspace::around(project.manifest_path())?;
        Ok(self.replace(workspace, OpenProject::new(project)?))
    }

    fn replace(&self, workspace: Workspace, project: OpenProject) -> SolutionView {
        let v = view(&workspace);
        let old = std::mem::replace(&mut *locked(&self.0), Opened { workspace: Some(workspace), projects: [(project.id(), Arc::new(project))].into() });
        // Closing a database can take a moment; nobody has to wait for it.
        drop(old);
        v
    }

    /// The snapshots of a project that can't be opened, by its manifest's path.
    pub fn snapshots_at(&self, manifest: &Path) -> Result<Vec<SnapshotInfo>> {
        Ok(snapshot::list(manifest.parent().unwrap_or(manifest))?.into_iter().map(Into::into).collect())
    }

    /// Puts a snapshot in place of a damaged project's database. Returns the folder the damaged
    /// files were moved to.
    pub fn recover(&self, manifest: &Path, name: &str) -> Result<String> {
        Ok(snapshot::recover(manifest, name)?.display().to_string())
    }

    /// Closes everything, before the program ends.
    pub fn close(&self) {
        let old = std::mem::take(&mut *locked(&self.0));
        drop(old);
    }

    fn opened(&self, id: Uuid) -> Option<Arc<OpenProject>> {
        locked(&self.0).projects.get(&id).cloned()
    }

    /// An open project. The lock isn't held while it is used, so projects don't wait for each other.
    pub fn project(&self, id: Uuid) -> Result<Arc<OpenProject>> {
        self.opened(id).ok_or_else(|| Error::Invalid(format!("project {id} is not open")))
    }

    /// Answers a request from a preview: `/<project>/page/<n>` or `/<project>/res/<path>`.
    pub fn serve(&self, path: &str) -> Preview {
        let found = path.strip_prefix('/').and_then(|p| p.split_once('/')).and_then(|(id, rest)| Some((self.opened(id.parse().ok()?)?, rest)));
        found.map_or_else(Preview::missing, |(p, rest)| p.serve(rest))
    }
}

fn same_file(p: &OpenProject, manifest: &Path) -> Result<bool> {
    let open = p.state()?.folder;
    let folder = std::path::absolute(manifest).ok().and_then(|m| m.parent()?.canonicalize().ok());
    Ok(folder.is_some() && folder == Path::new(&open).canonicalize().ok())
}

fn view(w: &Workspace) -> SolutionView {
    let projects = w
        .solution()
        .projects
        .iter()
        .map(|p| {
            let path = w.manifest_path(p).display().to_string();
            let (title, problem) = match w.state(p) {
                State::Available(m) => (Some(m.dictionary.title), None),
                State::Missing => (None, Some("The project file is missing.".to_owned())),
                State::Other(_) => (None, Some("Another project is at this place.".into())),
                State::UnknownKind => (None, Some(format!("This version can't open a project of the kind \u{201c}{}\u{201d}.", p.kind))),
                State::Unusable(e) => (None, Some(e.to_string())),
            };
            ProjectItem { id: p.id, title: title.unwrap_or_else(|| path.clone()), path, problem }
        })
        .collect();
    SolutionView { name: w.solution().name.clone(), path: w.path().map(|p| p.display().to_string()), projects }
}
