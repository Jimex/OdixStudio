//! The open Solution and its open projects.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use odix_project::import::{import, ImportOptions};
use odix_project::library::{self, LibraryFile};
use odix_project::manifest::ResourceKind;
use odix_project::{snapshot, Error, Manifest, Project, Uuid};
use odix_tools::job::Job;
use odix_workspace::solution::{Item, OnError, EXTENSION, LIBRARY};
use odix_workspace::{Outcome, State, Workspace};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::contents::ContentsReport;
use crate::media::{copy_files, Listing, MediaFiles, MediaSource};
use crate::phone::Phone;
use crate::preview::Preview;
use crate::project::{Generation, OpenProject, SnapshotInfo};
use crate::{locked, Result};

#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct ProjectItem {
    #[ts(type = "string")]
    pub id: Uuid,
    /// Whether it is a shared library and not a project. It can't be opened or built.
    pub library: bool,
    /// Its dictionary's title or the library's name, or its file's name when that can't be read.
    pub title: String,
    pub path: String,
    /// The group it is in.
    pub group: Option<String>,
    /// Why it can't be used, if so.
    pub problem: Option<String>,
    /// Whether it isn't where the Solution says.
    pub missing: bool,
    pub open: bool,
    /// Whether Build All builds it.
    pub build_all: bool,
    /// The names of its build profiles, as far as it can be read.
    pub profiles: Vec<String>,
}

/// How Build All builds.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct BuildAllSettings {
    pub profile: String,
    /// Whether the rest is left alone after a project that can't be built.
    pub stop_on_error: bool,
}

#[derive(Serialize, TS, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum StepState {
    Building,
    Built,
    Failed,
    /// Not tried or not finished, because an earlier one failed or Build All was cancelled.
    Skipped,
}

/// How far Build All is with a project.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct BuildStep {
    #[ts(type = "string")]
    pub project: Uuid,
    pub title: String,
    pub path: String,
    pub state: StepState,
    pub built: Option<Generation>,
    /// Why it failed.
    pub problem: Option<String>,
}

#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct GroupItem {
    pub id: String,
    pub name: String,
    /// The group this one is in.
    pub parent: Option<String>,
}

/// The Solution as the explorer shows it.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct SolutionView {
    pub name: String,
    /// Its file; missing for the one around a project that was opened alone.
    pub path: Option<String>,
    pub groups: Vec<GroupItem>,
    pub projects: Vec<ProjectItem>,
    pub build_all: BuildAllSettings,
}

/// A library of the Solution, for its page.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct LibraryView {
    pub name: String,
    pub path: String,
    /// Its folders and ZIPs, in the order they are searched.
    pub sources: Vec<MediaSource>,
    /// The projects of the Solution that use it, as far as they can be read.
    #[ts(type = "string[]")]
    pub used_by: Vec<Uuid>,
}

/// A new project, which is open now, or a new library.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct NewProject {
    pub solution: SolutionView,
    #[ts(type = "string")]
    pub project: Uuid,
}

/// How a new project's entries are imported.
#[derive(Deserialize, TS, Clone, Copy, Debug, PartialEq, Eq)]
pub struct ImportChoices {
    /// Write out MDict's numbered styles in every entry.
    pub expand_compact: bool,
    /// Move what all entries share into the templates.
    pub find_shared: bool,
    /// Lay the entries' HTML out in lines.
    pub format: bool,
    /// Keep the places in entries that redirects like `@@@LINK=word#anchor` lead to.
    pub link_anchors: bool,
}

#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct ImportResult {
    pub solution: SolutionView,
    #[ts(type = "string")]
    pub project: Uuid,
    pub entries: usize,
    pub redirects: usize,
    /// The contents trees that came with the source, if it has any that can be read.
    pub contents: Option<ContentsReport>,
    pub warnings: Vec<String>,
}

#[derive(Default)]
struct Opened {
    workspace: Option<Workspace>,
    projects: HashMap<Uuid, Arc<OpenProject>>,
}

#[derive(Default)]
pub struct Studio {
    opened: Mutex<Opened>,
    /// Held while a project is being opened or closed: opened a second time meanwhile, it would be
    /// found locked by ourselves.
    opening: Mutex<()>,
    /// What was in the libraries when somebody last looked at their pages.
    libraries: Mutex<HashMap<Uuid, Listing>>,
    /// The preview on a phone, while it is on.
    pub(crate) phone: Mutex<Option<Phone>>,
}

impl Studio {
    /// The open Solution, if there is one. It is read again if another program changed it.
    pub fn solution(&self) -> Option<SolutionView> {
        let mut o = locked(&self.opened);
        let w = o.workspace.as_mut()?;
        // A file that can't be read now leaves what is known.
        if let (Ok(false), Some(path)) = (w.is_current(), w.path()) {
            if let Ok(new) = Workspace::open(path) {
                *w = new;
            }
        }
        drop(o);
        self.view().ok()
    }

    /// Makes an empty Solution in a new file and opens it. What was open before is closed.
    pub fn new_solution(&self, path: &Path) -> Result<SolutionView> {
        let path = with_extension(path);
        let mut w = Workspace::new(&stem(&path));
        w.save_as(&path)?;
        self.replace(w, None)
    }

    pub fn open_solution(&self, path: &Path) -> Result<SolutionView> {
        // Its projects are opened when they are needed.
        self.replace(Workspace::open(path)?, None)
    }

    /// Gives the Solution around a project that was opened alone a file. The project stays open.
    pub fn save_solution(&self, path: &Path) -> Result<SolutionView> {
        let path = with_extension(path);
        let mut o = locked(&self.opened);
        let mut w = o.workspace.clone().ok_or_else(none_open)?;
        w.edit(|s| s.name = stem(&path))?;
        w.save_as(&path)?;
        o.workspace = Some(w);
        drop(o);
        self.view()
    }

    /// Changes the Solution and saves it. Nothing is changed when that fails.
    fn change(&self, f: impl Fn(&mut Workspace) -> Result<()>) -> Result<SolutionView> {
        let mut o = locked(&self.opened);
        let old = saved(&o)?;
        let make = |mut w: Workspace| {
            f(&mut w)?;
            w.save()?;
            Ok(w)
        };
        let new = match make(old.clone()) {
            // Another program changed the file: this change goes on top of that one.
            Err(Error::ChangedOnDisk(path)) => make(Workspace::open(&path)?)?,
            r => r?,
        };
        o.workspace = Some(new);
        drop(o);
        self.view()
    }

    pub fn rename_solution(&self, name: &str) -> Result<SolutionView> {
        let name = named(name)?;
        self.change(|w| w.edit(|s| s.name = name.into()))
    }

    pub fn add_group(&self, name: &str, parent: Option<&str>) -> Result<SolutionView> {
        let name = named(name)?;
        self.change(|w| w.add_group(name, parent).map(drop))
    }

    pub fn rename_group(&self, id: &str, name: &str) -> Result<SolutionView> {
        let name = named(name)?;
        self.change(|w| w.edit(|s| s.groups.iter_mut().filter(|g| g.id == id).for_each(|g| g.name = name.into())))
    }

    /// Puts a group into another one (or none), before a group in it or after them all.
    pub fn move_group(&self, id: &str, parent: Option<&str>, before: Option<&str>) -> Result<SolutionView> {
        self.change(|w| w.move_group(id, parent, before))
    }

    /// Removes a group. What was in it moves to the group around it.
    pub fn remove_group(&self, id: &str) -> Result<SolutionView> {
        self.change(|w| w.remove_group(id))
    }

    /// Adds a project or a library that exists already. It isn't opened.
    pub fn add_project(&self, manifest: &Path, group: Option<&str>) -> Result<SolutionView> {
        self.change(|w| w.add(manifest, group).map(drop))
    }

    /// Puts a project into a group (or none), before another project in it or at its end.
    pub fn move_project(&self, id: Uuid, group: Option<&str>, before: Option<Uuid>) -> Result<SolutionView> {
        self.change(|w| w.move_project(id, group, before))
    }

    /// Says where a project is now, after its folder was moved.
    pub fn locate_project(&self, id: Uuid, manifest: &Path) -> Result<SolutionView> {
        self.change(|w| w.locate(id, manifest))
    }

    /// Sets how Build All builds, and for some projects whether it builds them.
    pub fn set_build_all(&self, profile: &str, stop_on_error: bool, marks: &[(Uuid, bool)]) -> Result<SolutionView> {
        let profile = named(profile)?;
        self.change(|w| {
            w.edit(|s| {
                s.build_all.profile = profile.into();
                s.build_all.on_error = if stop_on_error { OnError::Stop } else { OnError::Continue };
                for (id, build) in marks {
                    s.projects.iter_mut().filter(|p| p.id == *id).for_each(|p| p.build_all = *build);
                }
            })
        })
    }

    /// Builds the marked projects of the Solution as they are saved, open or not, one after another.
    /// `seen` hears when a project's turn comes and what became of it. The Solution and its projects
    /// can be changed meanwhile. Cancelling is no error: what was built before stays.
    pub fn build_all(&self, job: &dyn Job, seen: &dyn Fn(BuildStep)) -> Result<Vec<BuildStep>> {
        // Another program may have changed the list.
        self.solution();
        let w = saved(&locked(&self.opened))?.clone();
        if w.solution().to_build().next().is_none() {
            return Err(Error::Invalid("no project is marked for Build All".into()));
        }
        let mut steps = Vec::new();
        w.build_all(None, job, &mut |item, outcome| {
            let step = step(&w, item, outcome);
            if outcome.is_some() {
                steps.push(step.clone());
            }
            seen(step);
        });
        Ok(steps)
    }

    /// Takes a project off the list and closes it. Its files stay as they are.
    pub fn remove_project(&self, id: Uuid) -> Result<SolutionView> {
        self.change(|w| w.remove(id))?;
        self.close_project(id)
    }

    /// Opens a project alone, in an unsaved Solution of its own. What was open before is closed,
    /// but only once this has worked.
    pub fn open_project(&self, manifest: &Path, job: &dyn Job) -> Result<SolutionView> {
        let workspace = Workspace::around(manifest)?;
        let id = workspace.solution().projects[0].id;
        let opening = locked(&self.opening);
        let project = match self.opened(id) {
            Some(p) if same_file(&p, manifest) => None,
            Some(_) => return Err(Error::Invalid("a copy of this project, with the same project_id, is open already".into())),
            None => Some(OpenProject::open(manifest, job)?),
        };
        drop(opening);
        self.replace(workspace, project)
    }

    /// Opens a project of the Solution, unless it is open already.
    pub fn open_member(&self, id: Uuid, job: &dyn Job) -> Result<SolutionView> {
        let opening = locked(&self.opening);
        if self.opened(id).is_none() {
            let w = locked(&self.opened).workspace.clone().ok_or_else(none_open)?;
            let item = w.solution().project(id).ok_or_else(not_listed)?;
            if let s @ (State::Other(_) | State::Library(_) | State::UnknownKind) = w.state(item) {
                return Err(Error::Invalid(problem(&s, &item.kind).unwrap_or_else(|| "a library can't be opened as a project".into())));
            }
            let project = OpenProject::open(&w.manifest_path(item), job)?;
            let mut o = locked(&self.opened);
            // Opening takes a while, and another Solution may be open by now.
            if o.workspace.as_ref().is_none_or(|w| w.solution().project(id).is_none()) {
                return Err(not_listed());
            }
            o.projects.insert(id, Arc::new(project));
        }
        drop(opening);
        self.view()
    }

    /// Closes a project. It stays in the Solution.
    pub fn close_project(&self, id: Uuid) -> Result<SolutionView> {
        let opening = locked(&self.opening);
        let old = locked(&self.opened).projects.remove(&id);
        drop(old);
        drop(opening);
        self.view()
    }

    /// Makes an empty project in a new or empty folder and opens it: in the open Solution, or alone.
    pub fn create_project(&self, folder: &Path, title: &str, add: bool) -> Result<NewProject> {
        let title = title.trim();
        if title.is_empty() {
            return Err(Error::Invalid("the title is empty".into()));
        }
        if add {
            saved(&locked(&self.opened))?;
        }
        let name = folder.file_name().map_or_else(|| "dictionary".into(), |n| n.to_string_lossy());
        self.show_new(Project::create(folder, Manifest::new(&name, title))?, add)
    }

    /// Imports an MDX file or source texts into a new or empty folder and opens the project: in the
    /// open Solution, or alone.
    pub fn import(&self, sources: &[PathBuf], folder: &Path, choices: ImportChoices, add: bool, job: &dyn Job) -> Result<ImportResult> {
        if add {
            saved(&locked(&self.opened))?;
        }
        let ImportChoices { expand_compact, find_shared, format, link_anchors } = choices;
        let (project, r) = import(sources, folder, &ImportOptions { expand_compact, find_shared, format, link_anchors }, job)?;
        let new = self.show_new(project, add)?;
        Ok(ImportResult { solution: new.solution, project: new.project, entries: r.entries, redirects: r.redirects, contents: r.toc.as_ref().filter(|t| t.trees > 0).map(ContentsReport::from), warnings: r.warnings })
    }

    /// Makes an empty library in a new or empty folder and adds it to the open Solution.
    pub fn create_library(&self, folder: &Path, name: &str) -> Result<NewProject> {
        saved(&locked(&self.opened))?;
        let l = library::create(folder, named(name)?)?;
        let solution = self.add_project(&l.path, None).map_err(|e| Error::Invalid(format!("the new library is in {}, but it could not be added to the Solution: {e}", l.path.display())))?;
        Ok(NewProject { solution, project: l.get().library_id })
    }

    /// A library of the Solution, as it is on the disk now.
    fn library_file(&self, id: Uuid) -> Result<(Workspace, LibraryFile)> {
        let w = locked(&self.opened).workspace.clone().ok_or_else(none_open)?;
        let item = w.solution().project(id).ok_or_else(|| Error::Invalid("the library is not in the open Solution".into()))?;
        match w.state(item) {
            State::Library(_) => {
                let file = LibraryFile::open(&w.manifest_path(item))?;
                Ok((w, file))
            }
            s => Err(Error::Invalid(problem(&s, &item.kind).unwrap_or_else(|| "this is a project, not a library".into()))),
        }
    }

    /// What a library holds and who uses it.
    pub fn library(&self, id: Uuid) -> Result<LibraryView> {
        let (w, file) = self.library_file(id)?;
        let listing = Listing::read(file.path.parent().unwrap_or(&file.path), &file.get().resources);
        let sources = listing.sources.clone();
        locked(&self.libraries).insert(id, listing);
        let used_by = w.solution().projects.iter().filter(|p| matches!(w.state(p), State::Available(m) if m.library(id).is_some())).map(|p| p.id).collect();
        Ok(LibraryView { name: file.get().name.clone(), path: file.path.display().to_string(), sources, used_by })
    }

    /// The library's files whose path contains `query`, as they were when [`Studio::library`] was
    /// called.
    pub fn library_files(&self, id: Uuid, query: &str) -> MediaFiles {
        locked(&self.libraries).get(&id).map_or(MediaFiles { total: 0, files: Vec::new() }, |l| l.find(query))
    }

    /// The folder of a library's source that is one.
    pub fn library_source(&self, id: Uuid, source: &str) -> Result<PathBuf> {
        let (_, file) = self.library_file(id)?;
        let found = file.get().resources.iter().find(|r| r.path == source && r.kind == ResourceKind::Folder);
        found.map(|r| file.path.with_file_name("").join(&r.path)).ok_or_else(|| Error::Invalid(format!("{source:?} is not a folder of the library")))
    }

    /// Copies files into a folder of a library, for every project that uses it. Gives the names that
    /// are there already; nothing is copied then, unless `replace`.
    pub fn add_library_files(&self, id: Uuid, source: &str, files: &[PathBuf], replace: bool) -> Result<Vec<String>> {
        copy_files(&self.library_source(id, source)?, files, replace)
    }

    fn show_new(&self, project: Project, add: bool) -> Result<NewProject> {
        let manifest = project.manifest_path().to_owned();
        let project = OpenProject::new(project)?;
        let id = project.id();
        let solution = if add {
            // The project is there whatever happens now, so an error has to say where.
            self.add_project(&manifest, None).map_err(|e| Error::Invalid(format!("the new project is in {}, but it could not be added to the Solution: {e}", manifest.display())))?;
            locked(&self.opened).projects.insert(id, Arc::new(project));
            self.view()?
        } else {
            self.replace(Workspace::around(&manifest)?, Some(project))?
        };
        Ok(NewProject { solution, project: id })
    }

    /// Opens another Solution, with a project of it that is open already. Projects of the one before
    /// stay open if they are in this one too.
    fn replace(&self, workspace: Workspace, project: Option<OpenProject>) -> Result<SolutionView> {
        let opening = locked(&self.opening);
        let mut o = locked(&self.opened);
        let mut old = std::mem::take(&mut o.projects);
        for item in &workspace.solution().projects {
            if let Some(p) = old.remove(&item.id) {
                if same_file(&p, &workspace.manifest_path(item)) {
                    o.projects.insert(item.id, p);
                } else {
                    old.insert(item.id, p);
                }
            }
        }
        if let Some(p) = project {
            o.projects.insert(p.id(), Arc::new(p));
        }
        o.workspace = Some(workspace);
        drop(o);
        locked(&self.libraries).clear();
        // Closing a database can take a moment.
        drop(old);
        drop(opening);
        self.view()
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

    /// Closes everything: the Solution, or before the program ends.
    pub fn close(&self) {
        let _opening = locked(&self.opening);
        let old = std::mem::take(&mut *locked(&self.opened));
        drop(old);
    }

    pub(crate) fn opened(&self, id: Uuid) -> Option<Arc<OpenProject>> {
        locked(&self.opened).projects.get(&id).cloned()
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

    /// Reads every project's manifest, without holding up anyone who needs an open project.
    fn view(&self) -> Result<SolutionView> {
        let o = locked(&self.opened);
        let (w, open): (Workspace, HashSet<Uuid>) = (o.workspace.clone().ok_or_else(none_open)?, o.projects.keys().copied().collect());
        drop(o);
        let projects = w.solution().projects.iter().map(|p| {
            let (path, state) = (w.manifest_path(p), w.state(p));
            let profiles = if let State::Available(m) = &state { m.profiles.keys().cloned().collect() } else { Vec::new() };
            ProjectItem {
                id: p.id,
                library: p.kind == LIBRARY,
                title: title(&state, &path),
                path: path.display().to_string(),
                group: p.group.clone(),
                problem: problem(&state, &p.kind),
                missing: matches!(state, State::Missing | State::Other(_)),
                open: open.contains(&p.id),
                build_all: p.build_all && p.kind != LIBRARY,
                profiles,
            }
        });
        let groups = w.solution().groups.iter().map(|g| GroupItem { id: g.id.clone(), name: g.name.clone(), parent: g.parent.clone() });
        let b = &w.solution().build_all;
        Ok(SolutionView {
            name: w.solution().name.clone(),
            path: w.path().map(|p| p.display().to_string()),
            groups: groups.collect(),
            projects: projects.collect(),
            build_all: BuildAllSettings { profile: b.profile.clone(), stop_on_error: b.on_error == OnError::Stop },
        })
    }
}

/// The dictionary's title or the library's name, or the file's name when it can't be read.
fn title(state: &State, path: &Path) -> String {
    match state {
        State::Available(m) => m.dictionary.title.clone(),
        State::Library(l) => l.name.clone(),
        _ => stem(path),
    }
}

fn step(w: &Workspace, item: &Item, outcome: Option<&Outcome>) -> BuildStep {
    let (state, built, why) = match outcome {
        None => (StepState::Building, None, None),
        Some(Outcome::Built(b)) => (StepState::Built, Some(Generation::from(&**b)), None),
        Some(Outcome::Skipped | Outcome::Failed(Error::Cancelled(_))) => (StepState::Skipped, None, None),
        // For a project that can't be used, in the words the explorer has for it.
        Some(Outcome::Failed(e)) => (StepState::Failed, None, Some(problem(&w.state(item), &item.kind).unwrap_or_else(|| e.to_string()))),
    };
    let path = w.manifest_path(item);
    BuildStep { project: item.id, title: title(&w.state(item), &path), path: path.display().to_string(), state, built, problem: why }
}

fn none_open() -> Error {
    Error::Invalid("no Solution is open".into())
}

fn not_listed() -> Error {
    Error::Invalid("the project is not in the open Solution".into())
}

/// The open Solution if it has a file. Without one, what is put into it would be lost.
fn saved(o: &Opened) -> Result<&Workspace> {
    o.workspace.as_ref().filter(|w| w.path().is_some()).ok_or_else(|| Error::Invalid("save the Solution to a file first".into()))
}

fn named(name: &str) -> Result<&str> {
    Some(name.trim()).filter(|n| !n.is_empty()).ok_or_else(|| Error::Invalid("the name is empty".into()))
}

fn with_extension(path: &Path) -> PathBuf {
    if path.extension().is_some_and(|e| e.eq_ignore_ascii_case(EXTENSION)) {
        return path.into();
    }
    let mut p = path.as_os_str().to_owned();
    p.push(".");
    p.push(EXTENSION);
    p.into()
}

fn stem(path: &Path) -> String {
    path.file_stem().unwrap_or_default().to_string_lossy().into_owned()
}

fn same_file(p: &OpenProject, manifest: &Path) -> bool {
    let real = |p: &Path| p.canonicalize().ok();
    real(manifest).is_some_and(|m| Some(m) == real(p.manifest()))
}

fn problem(s: &State, kind: &str) -> Option<String> {
    Some(match s {
        State::Available(_) | State::Library(_) => return None,
        State::Missing if kind == LIBRARY => "The library\u{2019}s file is missing.".into(),
        State::Other(_) if kind == LIBRARY => "Another library is at this place.".into(),
        State::Missing => "The project file is missing.".into(),
        State::Other(_) => "Another project is at this place.".into(),
        State::UnknownKind => format!("This version can't open a project of the kind \u{201c}{kind}\u{201d}."),
        State::Unusable(e) => e.to_string(),
    })
}
