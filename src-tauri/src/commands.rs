//! The commands of the interface. Each is one call to `studio-core` and runs off the main thread,
//! which has to keep the window alive.

use std::collections::HashMap;
use std::net::IpAddr;
use std::path::PathBuf;
use std::sync::{Mutex, PoisonError};

use serde::Serialize;
use studio_core::{
    BuildStep, BulkDone, Cancel, Changed, CheckResult, Choice, Chosen, ComparedList, ComparedRow, ComparedTexts, ComparisonView, ContentsImported, ContentsLink, ContentsRow, ContentsText, ContentsView, Draft, EntryDetail, Error, FoundRow, FoundTexts, FoundView, Generation, Group, ImportChoices, ImportResult, Imported, JobProgress, LibraryFolder, LibraryView, LinksView, ListView, Match, MediaFiles, MediaSource, NewProject, NumberedStyle, PhoneAddress, PhoneTexts, PhoneView, Place, ProjectState, PublishCheck, PublishChoices, Recovered, RedirectRow, RedirectTarget, RedirectView, Replaced, Reporter,
    Row, Rows, Search, Settings, SharedLacking, SharedMoved, SharedView, Shift, SnapshotInfo, SolutionView, SourceLook, SourceRelation, Spot, Status, Studio, StyleUse, TemplateText, Unsaved, UserFiles, Uuid,
};
use tauri::ipc::{Channel, Invoke};
use tauri::{State, Wry};

/// An error as the interface gets it: a code that stays the same, and a text.
#[derive(Serialize)]
pub struct Failure {
    code: &'static str,
    message: String,
}

impl From<Error> for Failure {
    fn from(e: Error) -> Failure {
        Failure { code: e.code(), message: e.to_string() }
    }
}

type Answer<T> = Result<T, Failure>;

/// The running jobs under the numbers the interface gave them.
#[derive(Default)]
pub struct Jobs(Mutex<HashMap<u32, Cancel>>);

impl Jobs {
    fn run<T>(&self, id: u32, progress: Channel<JobProgress>, f: impl FnOnce(&Reporter<Box<dyn Fn(JobProgress) + Sync>>) -> Result<T, Error>) -> Answer<T> {
        let cancel = Cancel::default();
        self.0.lock().unwrap_or_else(PoisonError::into_inner).insert(id, cancel.clone());
        let r = f(&Reporter::new(cancel, Box::new(move |p| _ = progress.send(p))));
        self.0.lock().unwrap_or_else(PoisonError::into_inner).remove(&id);
        Ok(r?)
    }
}

#[tauri::command(async)]
fn cancel_job(jobs: State<Jobs>, job: u32) {
    if let Some(c) = jobs.0.lock().unwrap_or_else(PoisonError::into_inner).get(&job) {
        c.cancel();
    }
}

#[tauri::command(async)]
fn solution(studio: State<Studio>) -> Option<SolutionView> {
    studio.solution()
}

#[tauri::command(async)]
fn new_solution(studio: State<Studio>, path: PathBuf) -> Answer<SolutionView> {
    Ok(studio.new_solution(&path)?)
}

#[tauri::command(async)]
fn open_solution(studio: State<Studio>, path: PathBuf) -> Answer<SolutionView> {
    Ok(studio.open_solution(&path)?)
}

#[tauri::command(async)]
fn save_solution(studio: State<Studio>, path: PathBuf) -> Answer<SolutionView> {
    Ok(studio.save_solution(&path)?)
}

#[tauri::command(async)]
fn close_solution(studio: State<Studio>) {
    studio.close();
}

#[tauri::command(async)]
fn rename_solution(studio: State<Studio>, name: String) -> Answer<SolutionView> {
    Ok(studio.rename_solution(&name)?)
}

#[tauri::command(async)]
fn add_group(studio: State<Studio>, name: String, parent: Option<String>) -> Answer<SolutionView> {
    Ok(studio.add_group(&name, parent.as_deref())?)
}

#[tauri::command(async)]
fn rename_group(studio: State<Studio>, id: String, name: String) -> Answer<SolutionView> {
    Ok(studio.rename_group(&id, &name)?)
}

#[tauri::command(async)]
fn move_group(studio: State<Studio>, id: String, parent: Option<String>, before: Option<String>) -> Answer<SolutionView> {
    Ok(studio.move_group(&id, parent.as_deref(), before.as_deref())?)
}

#[tauri::command(async)]
fn remove_group(studio: State<Studio>, id: String) -> Answer<SolutionView> {
    Ok(studio.remove_group(&id)?)
}

#[tauri::command(async)]
fn add_project(studio: State<Studio>, path: PathBuf, group: Option<String>) -> Answer<SolutionView> {
    Ok(studio.add_project(&path, group.as_deref())?)
}

#[tauri::command(async)]
fn move_project(studio: State<Studio>, project: Uuid, group: Option<String>, before: Option<Uuid>) -> Answer<SolutionView> {
    Ok(studio.move_project(project, group.as_deref(), before)?)
}

#[tauri::command(async)]
fn locate_project(studio: State<Studio>, project: Uuid, path: PathBuf) -> Answer<SolutionView> {
    Ok(studio.locate_project(project, &path)?)
}

#[tauri::command(async)]
fn set_build_all(studio: State<Studio>, profile: String, stop_on_error: bool, marks: Vec<(Uuid, bool)>) -> Answer<SolutionView> {
    Ok(studio.set_build_all(&profile, stop_on_error, &marks)?)
}

#[tauri::command(async)]
fn build_all(studio: State<Studio>, jobs: State<Jobs>, job: u32, progress: Channel<JobProgress>, steps: Channel<BuildStep>) -> Answer<Vec<BuildStep>> {
    jobs.run(job, progress, |j| studio.build_all(j, &|s| _ = steps.send(s)))
}

#[tauri::command(async)]
fn remove_project(studio: State<Studio>, project: Uuid) -> Answer<SolutionView> {
    Ok(studio.remove_project(project)?)
}

#[tauri::command(async)]
fn close_project(studio: State<Studio>, project: Uuid) -> Answer<SolutionView> {
    Ok(studio.close_project(project)?)
}

/// Opens a project of the Solution.
#[tauri::command(async)]
fn open_member(studio: State<Studio>, jobs: State<Jobs>, project: Uuid, job: u32, progress: Channel<JobProgress>) -> Answer<SolutionView> {
    jobs.run(job, progress, |j| studio.open_member(project, j))
}

#[tauri::command(async)]
fn open_project(studio: State<Studio>, jobs: State<Jobs>, path: PathBuf, job: u32, progress: Channel<JobProgress>) -> Answer<SolutionView> {
    jobs.run(job, progress, |j| studio.open_project(&path, j))
}

#[tauri::command(async)]
fn create_project(studio: State<Studio>, folder: PathBuf, title: String, add: bool) -> Answer<NewProject> {
    Ok(studio.create_project(&folder, &title, add)?)
}

#[allow(clippy::too_many_arguments)] // They are what the interface sends.
#[tauri::command(async)]
fn import_project(studio: State<Studio>, jobs: State<Jobs>, sources: Vec<PathBuf>, folder: PathBuf, choices: ImportChoices, add: bool, job: u32, progress: Channel<JobProgress>) -> Answer<ImportResult> {
    jobs.run(job, progress, |j| studio.import(&sources, &folder, choices, add, j))
}

#[tauri::command(async)]
fn project_state(studio: State<Studio>, project: Uuid) -> Answer<ProjectState> {
    Ok(studio.project(project)?.state()?)
}

#[tauri::command(async)]
fn list(studio: State<Studio>, project: Uuid) -> Answer<ListView> {
    Ok(studio.project(project)?.list())
}

#[tauri::command(async)]
fn filter(studio: State<Studio>, project: Uuid, query: String, how: Match, status: Option<Status>) -> Answer<Option<ListView>> {
    Ok(studio.project(project)?.filter(&query, how, status)?)
}

#[tauri::command(async)]
fn rows(studio: State<Studio>, project: Uuid, gen: u64, start: usize, count: usize) -> Answer<Option<Vec<Row>>> {
    Ok(studio.project(project)?.rows(gen, start, count))
}

#[tauri::command(async)]
fn entry(studio: State<Studio>, project: Uuid, uid: Uuid) -> Answer<Option<EntryDetail>> {
    Ok(studio.project(project)?.entry(uid)?)
}

#[tauri::command(async)]
fn position(studio: State<Studio>, project: Uuid, uid: Uuid) -> Answer<Option<usize>> {
    Ok(studio.project(project)?.position(uid)?)
}

#[tauri::command(async)]
fn find_link(studio: State<Studio>, project: Uuid, link: String) -> Answer<Option<studio_core::LinkedTo>> {
    Ok(studio.project(project)?.find_link(&link)?)
}

#[tauri::command(async)]
fn save_entry(studio: State<Studio>, project: Uuid, draft: Draft) -> Answer<Changed> {
    Ok(studio.project(project)?.save(&draft)?)
}

/// The text laid out in lines, as an import does it.
#[tauri::command(async)]
fn format_html(text: String) -> String {
    studio_core::format_html(&text)
}

/// The same for JSON; what isn't JSON stays as it is.
#[tauri::command(async)]
fn format_json(text: String) -> String {
    studio_core::format_json(&text)
}

#[tauri::command(async)]
fn add_entry(studio: State<Studio>, project: Uuid, headword: String) -> Answer<Changed> {
    Ok(studio.project(project)?.add(&headword)?)
}

#[tauri::command(async)]
fn delete_entry(studio: State<Studio>, project: Uuid, uid: Uuid) -> Answer<Changed> {
    Ok(studio.project(project)?.delete(uid)?)
}

#[tauri::command(async)]
fn reorder(studio: State<Studio>, project: Uuid, headword: String, order: Vec<Uuid>, show: Uuid) -> Answer<Changed> {
    Ok(studio.project(project)?.reorder(&headword, &order, show)?)
}

#[tauri::command(async)]
fn undo(studio: State<Studio>, jobs: State<Jobs>, project: Uuid, overwrite: bool, job: u32, progress: Channel<JobProgress>) -> Answer<Changed> {
    let project = studio.project(project)?;
    jobs.run(job, progress, |j| project.undo(overwrite, j))
}

#[tauri::command(async)]
fn redo(studio: State<Studio>, jobs: State<Jobs>, project: Uuid, overwrite: bool, job: u32, progress: Channel<JobProgress>) -> Answer<Changed> {
    let project = studio.project(project)?;
    jobs.run(job, progress, |j| project.redo(overwrite, j))
}

/// Why a build would refuse an entry in JSON or the views, with what isn't saved yet.
#[tauri::command(async)]
fn text_problem(studio: State<Studio>, project: Uuid, draft: Draft, template: Option<TemplateText>) -> Answer<Option<studio_core::TextProblem>> {
    Ok(studio.project(project)?.text_problem(&draft, template.as_ref()))
}

/// The path of the page, to be shown in the preview's frame.
#[tauri::command(async)]
fn preview(studio: State<Studio>, project: Uuid, draft: Draft, template: Option<TemplateText>) -> Answer<String> {
    Ok(studio.preview(project, &draft, template.as_ref())?)
}

/// Where a phone in the same network might reach this computer, the likeliest first.
#[tauri::command(async)]
fn phone_addresses() -> Vec<PhoneAddress> {
    studio_core::phone_addresses()
}

/// The preview on a phone: at this address, or without one for a phone on a cable.
#[tauri::command(async)]
fn start_phone(studio: State<Studio>, ip: Option<IpAddr>, dark: bool, in_view: Option<Uuid>, texts: PhoneTexts) -> Answer<PhoneView> {
    Ok(studio.start_phone(ip, dark, in_view, &texts)?)
}

#[tauri::command(async)]
fn stop_phone(studio: State<Studio>) {
    studio.stop_phone();
}

#[tauri::command(async)]
fn phone(studio: State<Studio>) -> Option<PhoneView> {
    studio.phone()
}

#[tauri::command(async)]
fn follow_phone(studio: State<Studio>, in_view: Option<Uuid>) {
    studio.follow_phone(in_view);
}

#[tauri::command(async)]
fn set_phone_dark(studio: State<Studio>, dark: bool) {
    studio.set_phone_dark(dark);
}

#[tauri::command(async)]
fn build(studio: State<Studio>, jobs: State<Jobs>, project: Uuid, profile: Option<String>, job: u32, progress: Channel<JobProgress>) -> Answer<Generation> {
    let project = studio.project(project)?;
    jobs.run(job, progress, |j| project.build(profile, j))
}

/// Builds and checks what is to be published. Nothing outside the project's folder changes.
#[tauri::command(async)]
fn prepare_publish(studio: State<Studio>, jobs: State<Jobs>, project: Uuid, profile: Option<String>, choices: PublishChoices, job: u32, progress: Channel<JobProgress>) -> Answer<PublishCheck> {
    let project = studio.project(project)?;
    jobs.run(job, progress, |j| project.prepare_publish(profile, choices, j))
}

/// Puts what was prepared in a new folder in `to`.
#[tauri::command(async)]
fn publish(studio: State<Studio>, jobs: State<Jobs>, project: Uuid, to: PathBuf, day: String, job: u32, progress: Channel<JobProgress>) -> Answer<String> {
    let project = studio.project(project)?;
    jobs.run(job, progress, |j| project.publish(&to, &day, j))
}

/// Shows the folder that was published last in Explorer.
#[tauri::command(async)]
fn open_published(studio: State<Studio>, project: Uuid) -> Answer<()> {
    show_folder(studio.project(project)?.published_folder()?)
}

#[tauri::command(async)]
fn keep_draft(studio: State<Studio>, project: Uuid, item: Unsaved) -> Answer<()> {
    Ok(studio.project(project)?.keep_draft(&item)?)
}

#[tauri::command(async)]
fn forget_draft(studio: State<Studio>, project: Uuid, item: Unsaved) -> Answer<()> {
    Ok(studio.project(project)?.forget_draft(&item)?)
}

#[tauri::command(async)]
fn recovered(studio: State<Studio>, project: Uuid) -> Answer<Vec<Recovered>> {
    Ok(studio.project(project)?.recovered()?)
}

#[tauri::command(async)]
fn forget_recovered(studio: State<Studio>, project: Uuid, id: String) -> Answer<()> {
    Ok(studio.project(project)?.forget_recovered(&id)?)
}

#[tauri::command(async)]
fn snapshots(studio: State<Studio>, project: Uuid) -> Answer<Vec<SnapshotInfo>> {
    Ok(studio.project(project)?.snapshots()?)
}

#[tauri::command(async)]
fn take_snapshot(studio: State<Studio>, project: Uuid, keep: bool, after: Option<u32>) -> Answer<Option<SnapshotInfo>> {
    Ok(studio.project(project)?.take_snapshot(keep, after)?)
}

#[tauri::command(async)]
fn keep_snapshot(studio: State<Studio>, project: Uuid, name: String) -> Answer<()> {
    Ok(studio.project(project)?.keep_snapshot(&name)?)
}

#[tauri::command(async)]
fn remove_snapshot(studio: State<Studio>, project: Uuid, name: String) -> Answer<()> {
    Ok(studio.project(project)?.remove_snapshot(&name)?)
}

#[tauri::command(async)]
fn restore_snapshot(studio: State<Studio>, jobs: State<Jobs>, project: Uuid, name: String, job: u32, progress: Channel<JobProgress>) -> Answer<()> {
    let project = studio.project(project)?;
    jobs.run(job, progress, |j| project.restore_snapshot(&name, j))
}

/// For a project that can't be opened, so it is named by its file.
#[tauri::command(async)]
fn snapshots_at(studio: State<Studio>, path: PathBuf) -> Answer<Vec<SnapshotInfo>> {
    Ok(studio.snapshots_at(&path)?)
}

#[tauri::command(async)]
fn recover_project(studio: State<Studio>, path: PathBuf, name: String) -> Answer<String> {
    Ok(studio.recover(&path, &name)?)
}

#[tauri::command(async)]
fn redirects(studio: State<Studio>, project: Uuid, query: String, show: Option<Uuid>) -> Answer<RedirectView> {
    Ok(studio.project(project)?.redirects(&query, show)?)
}

#[tauri::command(async)]
fn redirect_rows(studio: State<Studio>, project: Uuid, gen: u64, start: usize, count: usize) -> Answer<Option<Vec<RedirectRow>>> {
    Ok(studio.project(project)?.redirect_rows(gen, start, count))
}

#[tauri::command(async)]
fn add_redirect(studio: State<Studio>, project: Uuid, key: String, target: RedirectTarget, anchor: String) -> Answer<(Uuid, Changed)> {
    Ok(studio.project(project)?.add_redirect(&key, target, &anchor)?)
}

#[tauri::command(async)]
fn set_redirect(studio: State<Studio>, project: Uuid, uid: Uuid, key: String, target: RedirectTarget, anchor: String) -> Answer<Changed> {
    Ok(studio.project(project)?.set_redirect(uid, &key, target, &anchor)?)
}

#[tauri::command(async)]
fn delete_redirect(studio: State<Studio>, project: Uuid, uid: Uuid) -> Answer<Changed> {
    Ok(studio.project(project)?.delete_redirect(uid)?)
}

#[tauri::command(async)]
fn templates(studio: State<Studio>, project: Uuid) -> Answer<Vec<TemplateText>> {
    Ok(studio.project(project)?.templates()?)
}

#[tauri::command(async)]
fn save_template(studio: State<Studio>, project: Uuid, template: TemplateText, old: String) -> Answer<String> {
    Ok(studio.project(project)?.save_template(&template, &old)?)
}

#[tauri::command(async)]
fn media(studio: State<Studio>, project: Uuid) -> Answer<Vec<MediaSource>> {
    Ok(studio.project(project)?.media())
}

#[tauri::command(async)]
fn media_files(studio: State<Studio>, project: Uuid, query: String) -> Answer<MediaFiles> {
    Ok(studio.project(project)?.media_files(&query))
}

#[tauri::command(async)]
fn contents(studio: State<Studio>, project: Uuid, query: String, show: Option<Uuid>) -> Answer<ContentsView> {
    Ok(studio.project(project)?.contents(&query, show)?)
}

#[tauri::command(async)]
fn contents_rows(studio: State<Studio>, project: Uuid, gen: u64, start: usize, count: usize) -> Answer<Option<Vec<ContentsRow>>> {
    Ok(studio.project(project)?.contents_rows(gen, start, count)?)
}

#[tauri::command(async)]
fn open_contents(studio: State<Studio>, project: Uuid, node: Option<Uuid>, open: bool, all: bool, show: Option<Uuid>) -> Answer<ContentsView> {
    Ok(studio.project(project)?.open_contents(node, open, all, show)?)
}

#[tauri::command(async)]
fn add_contents(studio: State<Studio>, project: Uuid, at: Option<(Uuid, Spot)>, text: ContentsText) -> Answer<Changed> {
    Ok(studio.project(project)?.add_contents(at, &text)?)
}

#[tauri::command(async)]
fn set_contents(studio: State<Studio>, project: Uuid, node: Uuid, text: ContentsText) -> Answer<Changed> {
    Ok(studio.project(project)?.set_contents(node, &text)?)
}

#[tauri::command(async)]
fn move_contents(studio: State<Studio>, project: Uuid, node: Uuid, at: Uuid, spot: Spot) -> Answer<Changed> {
    Ok(studio.project(project)?.move_contents(node, at, spot)?)
}

#[tauri::command(async)]
fn shift_contents(studio: State<Studio>, project: Uuid, node: Uuid, shift: Shift) -> Answer<Option<Changed>> {
    Ok(studio.project(project)?.shift_contents(node, shift)?)
}

#[tauri::command(async)]
fn delete_contents(studio: State<Studio>, project: Uuid, node: Uuid) -> Answer<Changed> {
    Ok(studio.project(project)?.delete_contents(node)?)
}

#[tauri::command(async)]
fn find_contents_link(studio: State<Studio>, project: Uuid, slug: String) -> Answer<Option<ContentsLink>> {
    Ok(studio.project(project)?.find_contents_link(&slug)?)
}

#[tauri::command(async)]
fn contents_of_line(studio: State<Studio>, project: Uuid, line: String, lost: bool) -> Answer<Option<Uuid>> {
    Ok(studio.project(project)?.contents_of_line(&line, lost)?)
}

#[tauri::command(async)]
fn import_contents(studio: State<Studio>, jobs: State<Jobs>, project: Uuid, file: PathBuf, job: u32, progress: Channel<JobProgress>) -> Answer<ContentsImported> {
    let project = studio.project(project)?;
    jobs.run(job, progress, |j| project.import_contents(&file, j))
}

#[tauri::command(async)]
fn export_contents(studio: State<Studio>, project: Uuid, file: PathBuf) -> Answer<Vec<String>> {
    Ok(studio.project(project)?.export_contents(&file)?)
}

#[tauri::command(async)]
fn remove_contents(studio: State<Studio>, jobs: State<Jobs>, project: Uuid, job: u32, progress: Channel<JobProgress>) -> Answer<Changed> {
    let project = studio.project(project)?;
    jobs.run(job, progress, |j| project.remove_contents(j))
}

#[tauri::command(async)]
fn set_media(studio: State<Studio>, project: Uuid, paths: Vec<String>) -> Answer<()> {
    Ok(studio.project(project)?.set_media(&paths)?)
}

#[tauri::command(async)]
fn add_media_source(studio: State<Studio>, jobs: State<Jobs>, project: Uuid, path: PathBuf, job: u32, progress: Channel<JobProgress>) -> Answer<()> {
    let project = studio.project(project)?;
    jobs.run(job, progress, |j| project.add_media_source(&path, j))
}

#[tauri::command(async)]
fn add_media_files(studio: State<Studio>, project: Uuid, source: String, files: Vec<PathBuf>, replace: bool) -> Answer<Vec<String>> {
    Ok(studio.project(project)?.add_media_files(&source, &files, replace)?)
}

/// Shows a media folder of the project, or the folder of a library it uses, in Explorer.
#[tauri::command(async)]
fn open_media_folder(studio: State<Studio>, project: Uuid, source: String) -> Answer<()> {
    show_folder(studio.project(project)?.media_folder(&source)?)
}

fn show_folder(folder: PathBuf) -> Answer<()> {
    // Explorer would open a program that is given to it; after this it is a folder for certain.
    std::fs::create_dir_all(&folder).map_err(|e| Error::Io(folder.clone(), e))?;
    // It wants backslashes, and quotes, because a comma ends a path without them.
    let shown = folder.components().collect::<PathBuf>();
    let mut explorer = std::process::Command::new("explorer.exe");
    #[cfg(windows)]
    std::os::windows::process::CommandExt::raw_arg(&mut explorer, format!("\"{}\"", shown.display()));
    #[cfg(not(windows))]
    explorer.arg(shown);
    explorer.spawn().map_err(|e| Error::Io(folder, e))?;
    Ok(())
}

/// Lets the project use a shared library.
#[tauri::command(async)]
fn add_library(studio: State<Studio>, project: Uuid, path: PathBuf) -> Answer<()> {
    Ok(studio.project(project)?.add_library(&path)?)
}

#[tauri::command(async)]
fn locate_library(studio: State<Studio>, project: Uuid, library: Uuid, path: PathBuf) -> Answer<()> {
    Ok(studio.project(project)?.locate_library(library, &path)?)
}

/// Sets which files the project takes from a library: all without `only`.
#[tauri::command(async)]
fn set_library_files(studio: State<Studio>, project: Uuid, library: Uuid, only: Option<Vec<String>>) -> Answer<()> {
    Ok(studio.project(project)?.set_library_files(library, only)?)
}

/// What is directly in a folder of a library, for choosing.
#[tauri::command(async)]
fn library_folder(studio: State<Studio>, project: Uuid, library: Uuid, folder: String) -> Answer<LibraryFolder> {
    Ok(studio.project(project)?.library_folder(library, &folder)?)
}

#[tauri::command(async)]
fn own_copy(studio: State<Studio>, jobs: State<Jobs>, project: Uuid, library: Uuid, job: u32, progress: Channel<JobProgress>) -> Answer<()> {
    let project = studio.project(project)?;
    jobs.run(job, progress, |j| project.own_copy(library, j))
}

// The page of a library in the Solution.

#[tauri::command(async)]
fn create_library(studio: State<Studio>, folder: PathBuf, name: String) -> Answer<NewProject> {
    Ok(studio.create_library(&folder, &name)?)
}

#[tauri::command(async)]
fn library(studio: State<Studio>, library: Uuid) -> Answer<LibraryView> {
    Ok(studio.library(library)?)
}

#[tauri::command(async)]
fn library_files(studio: State<Studio>, library: Uuid, query: String) -> MediaFiles {
    studio.library_files(library, &query)
}

#[tauri::command(async)]
fn add_library_files(studio: State<Studio>, library: Uuid, source: String, files: Vec<PathBuf>, replace: bool) -> Answer<Vec<String>> {
    Ok(studio.add_library_files(library, &source, &files, replace)?)
}

#[tauri::command(async)]
fn open_library_folder(studio: State<Studio>, library: Uuid, source: String) -> Answer<()> {
    show_folder(studio.library_source(library, &source)?)
}

#[tauri::command(async)]
fn settings(studio: State<Studio>, project: Uuid) -> Answer<Settings> {
    Ok(studio.project(project)?.settings())
}

#[tauri::command(async)]
fn save_settings(studio: State<Studio>, jobs: State<Jobs>, project: Uuid, settings: Settings, job: u32, progress: Channel<JobProgress>) -> Answer<()> {
    let project = studio.project(project)?;
    jobs.run(job, progress, |j| project.save_settings(&settings, j))
}

/// Which entries use MDict's numbered styles, and how many would look different with these.
#[tauri::command(async)]
fn style_use(studio: State<Studio>, jobs: State<Jobs>, project: Uuid, styles: Vec<NumberedStyle>, job: u32, progress: Channel<JobProgress>) -> Answer<StyleUse> {
    let project = studio.project(project)?;
    jobs.run(job, progress, |j| project.style_use(&styles, j))
}

/// The author's own files, which become the `USER` section.
#[tauri::command(async)]
fn user_files(studio: State<Studio>, project: Uuid) -> Answer<UserFiles> {
    Ok(studio.project(project)?.user_files()?)
}

#[tauri::command(async)]
fn add_user_files(studio: State<Studio>, project: Uuid, files: Vec<PathBuf>, replace: bool) -> Answer<Vec<String>> {
    Ok(studio.project(project)?.add_user_files(&files, replace)?)
}

#[tauri::command(async)]
fn replace_user_file(studio: State<Studio>, project: Uuid, name: String, from: PathBuf) -> Answer<()> {
    Ok(studio.project(project)?.replace_user_file(&name, &from)?)
}

#[tauri::command(async)]
fn rename_user_file(studio: State<Studio>, project: Uuid, name: String, to: String) -> Answer<()> {
    Ok(studio.project(project)?.rename_user_file(&name, &to)?)
}

#[tauri::command(async)]
fn remove_user_file(studio: State<Studio>, project: Uuid, name: String) -> Answer<()> {
    Ok(studio.project(project)?.remove_user_file(&name)?)
}

#[tauri::command(async)]
fn open_user_folder(studio: State<Studio>, project: Uuid) -> Answer<()> {
    show_folder(studio.project(project)?.user_folder())
}

#[tauri::command(async)]
fn reload_settings(studio: State<Studio>, jobs: State<Jobs>, project: Uuid, job: u32, progress: Channel<JobProgress>) -> Answer<()> {
    let project = studio.project(project)?;
    jobs.run(job, progress, |j| project.reload_settings(j))
}

#[tauri::command(async)]
fn check(studio: State<Studio>, jobs: State<Jobs>, project: Uuid, anchors: bool, job: u32, progress: Channel<JobProgress>) -> Answer<CheckResult> {
    let project = studio.project(project)?;
    jobs.run(job, progress, |j| project.check(anchors, j))
}

// Changing several entries at once. A result of nothing means that the rows are of an older list.

#[allow(clippy::too_many_arguments)]
#[tauri::command(async)]
fn set_status_of(studio: State<Studio>, jobs: State<Jobs>, project: Uuid, rows: Rows, status: Status, show: Option<Uuid>, job: u32, progress: Channel<JobProgress>) -> Answer<Option<Changed>> {
    let project = studio.project(project)?;
    jobs.run(job, progress, |j| project.set_status_of(&rows, status, show, j))
}

#[tauri::command(async)]
fn delete_of(studio: State<Studio>, jobs: State<Jobs>, project: Uuid, rows: Rows, show: Option<Uuid>, job: u32, progress: Channel<JobProgress>) -> Answer<Option<Changed>> {
    let project = studio.project(project)?;
    jobs.run(job, progress, |j| project.delete_of(&rows, show, j))
}

#[tauri::command(async)]
fn links_to(studio: State<Studio>, jobs: State<Jobs>, project: Uuid, headword: String, job: u32, progress: Channel<JobProgress>) -> Answer<LinksView> {
    let project = studio.project(project)?;
    jobs.run(job, progress, |j| project.links_to(&headword, j))
}

#[allow(clippy::too_many_arguments)]
#[tauri::command(async)]
fn rename(studio: State<Studio>, jobs: State<Jobs>, project: Uuid, uid: Uuid, headword: String, all: bool, follow: bool, job: u32, progress: Channel<JobProgress>) -> Answer<BulkDone> {
    let project = studio.project(project)?;
    jobs.run(job, progress, |j| project.rename(uid, &headword, all, follow, j))
}

#[allow(clippy::too_many_arguments)]
#[tauri::command(async)]
fn relink(studio: State<Studio>, jobs: State<Jobs>, project: Uuid, from: String, to: String, show: Option<Uuid>, job: u32, progress: Channel<JobProgress>) -> Answer<BulkDone> {
    let project = studio.project(project)?;
    jobs.run(job, progress, |j| project.relink(&from, &to, show, j))
}

#[tauri::command(async)]
fn search(studio: State<Studio>, jobs: State<Jobs>, project: Uuid, search: Search, job: u32, progress: Channel<JobProgress>) -> Answer<Option<FoundView>> {
    let project = studio.project(project)?;
    jobs.run(job, progress, |j| project.search(search, j))
}

#[tauri::command(async)]
fn found_rows(studio: State<Studio>, project: Uuid, gen: u64, start: usize, count: usize) -> Answer<Option<Vec<FoundRow>>> {
    Ok(studio.project(project)?.found_rows(gen, start, count))
}

#[tauri::command(async)]
fn choose_found(studio: State<Studio>, project: Uuid, gen: u64, ranges: Vec<(usize, usize)>, on: bool) -> Answer<Option<FoundView>> {
    Ok(studio.project(project)?.choose_found(gen, &ranges, on)?)
}

#[tauri::command(async)]
fn found_texts(studio: State<Studio>, project: Uuid, gen: u64, row: usize) -> Answer<Option<FoundTexts>> {
    Ok(studio.project(project)?.found_texts(gen, row)?)
}

#[tauri::command(async)]
fn replace_found(studio: State<Studio>, jobs: State<Jobs>, project: Uuid, follow: bool, show: Option<Uuid>, job: u32, progress: Channel<JobProgress>) -> Answer<Replaced> {
    let project = studio.project(project)?;
    jobs.run(job, progress, |j| project.replace_found(follow, show, j))
}

// Moving markup that entries share into the templates.

#[tauri::command(async)]
fn find_shared(studio: State<Studio>, jobs: State<Jobs>, project: Uuid, job: u32, progress: Channel<JobProgress>) -> Answer<SharedView> {
    let project = studio.project(project)?;
    jobs.run(job, progress, |j| project.find_shared(j))
}

#[tauri::command(async)]
fn choose_shared(studio: State<Studio>, project: Uuid, search: u64, part: usize, on: bool, place: Place, to_all: bool) -> Answer<Option<SharedView>> {
    Ok(studio.project(project)?.choose_shared(search, part, on, place, to_all)?)
}

#[tauri::command(async)]
fn shared_texts(studio: State<Studio>, project: Uuid, uid: Uuid) -> Answer<Option<FoundTexts>> {
    Ok(studio.project(project)?.shared_texts(uid)?)
}

#[tauri::command(async)]
fn shared_preview(studio: State<Studio>, project: Uuid, uid: Uuid) -> Answer<Option<String>> {
    Ok(studio.project(project)?.shared_preview(uid)?)
}

#[tauri::command(async)]
fn lacking_shared(studio: State<Studio>, jobs: State<Jobs>, project: Uuid, search: u64, part: usize, job: u32, progress: Channel<JobProgress>) -> Answer<Option<SharedLacking>> {
    let project = studio.project(project)?;
    jobs.run(job, progress, |j| project.lacking_shared(search, part, j))
}

#[tauri::command(async)]
fn move_shared(studio: State<Studio>, jobs: State<Jobs>, project: Uuid, show: Option<Uuid>, job: u32, progress: Channel<JobProgress>) -> Answer<SharedMoved> {
    let project = studio.project(project)?;
    jobs.run(job, progress, |j| project.move_shared(show, j))
}

#[tauri::command(async)]
fn end_shared(studio: State<Studio>, project: Uuid) -> Answer<()> {
    studio.project(project)?.end_shared();
    Ok(())
}

// Importing into a project: a source is looked at, compared, chosen from and imported.

#[tauri::command(async)]
fn look_at_source(studio: State<Studio>, project: Uuid, files: Vec<PathBuf>) -> Answer<SourceLook> {
    Ok(studio.project(project)?.look_at_source(&files)?)
}

#[tauri::command(async)]
fn compare(studio: State<Studio>, jobs: State<Jobs>, project: Uuid, files: Vec<PathBuf>, relation: SourceRelation, job: u32, progress: Channel<JobProgress>) -> Answer<ComparisonView> {
    let project = studio.project(project)?;
    jobs.run(job, progress, |j| project.compare(files, relation, j))
}

#[tauri::command(async)]
fn compare_again(studio: State<Studio>, jobs: State<Jobs>, project: Uuid, job: u32, progress: Channel<JobProgress>) -> Answer<ComparisonView> {
    let project = studio.project(project)?;
    jobs.run(job, progress, |j| project.compare_again(j))
}

#[tauri::command(async)]
fn compared(studio: State<Studio>, project: Uuid, redirects: bool, group: Group, query: String, how: Match) -> Answer<ComparedList> {
    Ok(studio.project(project)?.compared(redirects, group, &query, how)?)
}

#[tauri::command(async)]
fn compared_rows(studio: State<Studio>, project: Uuid, gen: u64, start: usize, count: usize) -> Answer<Option<Vec<ComparedRow>>> {
    Ok(studio.project(project)?.compared_rows(gen, start, count))
}

#[tauri::command(async)]
fn compared_texts(studio: State<Studio>, project: Uuid, gen: u64, row: usize) -> Answer<Option<ComparedTexts>> {
    Ok(studio.project(project)?.compared_texts(gen, row)?)
}

#[tauri::command(async)]
fn compared_preview(studio: State<Studio>, project: Uuid, gen: u64, row: usize) -> Answer<Option<String>> {
    Ok(studio.project(project)?.compared_preview(gen, row)?)
}

#[tauri::command(async)]
fn choose(studio: State<Studio>, project: Uuid, gen: u64, ranges: Vec<(usize, usize)>, choice: Choice) -> Answer<Option<Chosen>> {
    Ok(studio.project(project)?.choose(gen, &ranges, choice)?)
}

#[tauri::command(async)]
fn import_compared(studio: State<Studio>, jobs: State<Jobs>, project: Uuid, media: bool, review: bool, job: u32, progress: Channel<JobProgress>) -> Answer<Imported> {
    let project = studio.project(project)?;
    jobs.run(job, progress, |j| project.import_compared(media, review, j))
}

#[tauri::command(async)]
fn end_comparison(studio: State<Studio>, project: Uuid) -> Answer<()> {
    studio.project(project)?.end_comparison();
    Ok(())
}

pub fn handler() -> impl Fn(Invoke<Wry>) -> bool + Send + Sync + 'static {
    tauri::generate_handler![
        cancel_job,
        solution,
        new_solution,
        open_solution,
        save_solution,
        close_solution,
        rename_solution,
        add_group,
        rename_group,
        move_group,
        remove_group,
        add_project,
        move_project,
        locate_project,
        set_build_all,
        build_all,
        remove_project,
        close_project,
        open_member,
        open_project,
        create_project,
        import_project,
        project_state,
        list,
        filter,
        rows,
        entry,
        position,
        find_link,
        save_entry,
        format_html,
        format_json,
        text_problem,
        add_entry,
        delete_entry,
        reorder,
        undo,
        redo,
        preview,
        build,
        prepare_publish,
        publish,
        open_published,
        keep_draft,
        forget_draft,
        recovered,
        forget_recovered,
        snapshots,
        take_snapshot,
        keep_snapshot,
        remove_snapshot,
        restore_snapshot,
        snapshots_at,
        recover_project,
        redirects,
        redirect_rows,
        add_redirect,
        set_redirect,
        delete_redirect,
        contents,
        contents_rows,
        open_contents,
        add_contents,
        set_contents,
        move_contents,
        shift_contents,
        delete_contents,
        find_contents_link,
        contents_of_line,
        import_contents,
        export_contents,
        remove_contents,
        templates,
        save_template,
        media,
        media_files,
        set_media,
        add_media_source,
        add_media_files,
        open_media_folder,
        add_library,
        locate_library,
        set_library_files,
        library_folder,
        own_copy,
        create_library,
        library,
        library_files,
        add_library_files,
        open_library_folder,
        settings,
        save_settings,
        reload_settings,
        style_use,
        user_files,
        add_user_files,
        replace_user_file,
        rename_user_file,
        remove_user_file,
        open_user_folder,
        check,
        set_status_of,
        delete_of,
        links_to,
        rename,
        relink,
        search,
        found_rows,
        choose_found,
        found_texts,
        replace_found,
        find_shared,
        choose_shared,
        shared_texts,
        shared_preview,
        lacking_shared,
        move_shared,
        end_shared,
        look_at_source,
        compare,
        compare_again,
        compared,
        compared_rows,
        compared_texts,
        compared_preview,
        choose,
        import_compared,
        end_comparison,
        phone_addresses,
        start_phone,
        stop_phone,
        phone,
        follow_phone,
        set_phone_dark,
    ]
}

#[cfg(test)]
mod tests {
    /// A command missing from `commands.txt` could be called by every page in the app.
    #[test]
    fn every_command_needs_a_permission() {
        let code = include_str!("commands.rs").replace("\r\n", "\n");
        let attribute = concat!("#[tauri::", "command(async)]\nfn ");
        let mut made: Vec<&str> = code.split(attribute).skip(1).map(|s| s.split('(').next().unwrap()).collect();
        let mut listed: Vec<&str> = include_str!("../commands.txt").lines().collect();
        made.sort();
        listed.sort();
        assert_eq!(made, listed);
        assert_eq!(code.matches(concat!("#[tauri::", "command")).count(), made.len(), "a command isn't async");
        let given = include_str!("../capabilities/main.json");
        for c in made {
            assert!(given.contains(&format!("\"allow-{}\"", c.replace('_', "-"))), "{c} is not allowed");
        }
    }
}
