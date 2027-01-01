// The backend's commands. Every one about a project names it: the backend has no current project.
import {Channel, invoke} from '@tauri-apps/api/core';
import {said} from './i18n';
import type {
  BuildStep, BulkDone, Changed, CheckResult, Choice, Chosen, ComparedList, ComparedRow, ComparedTexts, ComparisonView, ContentsImported, ContentsLink, ContentsRow, ContentsText, ContentsView, Draft, EntryDetail, FoundRow, FoundTexts, FoundView, Generation, Group, Imported, ImportChoices, ImportResult, JobProgress, LibraryFolder, LibraryView, LinkedTo, LinksView, ListView, Match, MediaFiles, MediaSource, NewProject, NumberedStyle, PhoneAddress, PhoneTexts, PhoneView, ProjectState, PublishCheck, PublishChoices, Recovered, RedirectRow, RedirectTarget, RedirectView, Replaced, Row, Rows, Search, Settings, SharedLacking, SharedMoved, SharedPlace, SharedView, Shift, SnapshotInfo,
  SolutionView, SourceLook, SourceRelation, Spot, Status, StyleUse, TemplateText, TextProblem, Unsaved, UserFiles,
} from './types';

/** An error of the backend: a code that stays the same, and a text, which `failure` puts in the interface's language. */
export interface Failure {
  code: string;
  message: string;
}

export function failure(e: unknown): Failure {
  const {code, message} = typeof e === 'object' && e !== null && 'code' in e && 'message' in e ? (e as Failure) : {code: 'unknown', message: String(e)};
  const text = said(message);
  return {code, message: text.charAt(0).toUpperCase() + text.slice(1)};
}

/** Where the backend serves previews. */
export const PREVIEW = 'http://odixpage.localhost';

let jobs = 0;
export interface Job<T> {
  id: number;
  result: Promise<T>;
}
/** Starts a long command. Its number cancels it. */
function start<T>(command: string, args: Record<string, unknown>, progress: (p: JobProgress) => void): Job<T> {
  const id = ++jobs;
  return {id, result: invoke<T>(command, {...args, job: id, progress: new Channel<JobProgress>(progress)})};
}

export const api = {
  solution: () => invoke<SolutionView | null>('solution'),
  newSolution: (path: string) => invoke<SolutionView>('new_solution', {path}),
  openSolution: (path: string) => invoke<SolutionView>('open_solution', {path}),
  /** Gives the Solution around a project that was opened alone a file. */
  saveSolution: (path: string) => invoke<SolutionView>('save_solution', {path}),
  closeSolution: () => invoke<void>('close_solution'),
  // Changes of the Solution are saved at once.
  renameSolution: (name: string) => invoke<SolutionView>('rename_solution', {name}),
  addGroup: (name: string, parent: string | null) => invoke<SolutionView>('add_group', {name, parent}),
  renameGroup: (id: string, name: string) => invoke<SolutionView>('rename_group', {id, name}),
  moveGroup: (id: string, parent: string | null, before: string | null) => invoke<SolutionView>('move_group', {id, parent, before}),
  removeGroup: (id: string) => invoke<SolutionView>('remove_group', {id}),
  addProject: (path: string, group: string | null) => invoke<SolutionView>('add_project', {path, group}),
  moveProject: (project: string, group: string | null, before: string | null) => invoke<SolutionView>('move_project', {project, group, before}),
  locateProject: (project: string, path: string) => invoke<SolutionView>('locate_project', {project, path}),
  /** `marks`: for some projects, whether Build All builds them. */
  setBuildAll: (profile: string, stopOnError: boolean, marks: [string, boolean][]) => invoke<SolutionView>('set_build_all', {profile, stopOnError, marks}),
  /** `step` hears when a project's turn comes and what became of it. The result has every project, also after cancelling. */
  buildAll: (step: (s: BuildStep) => void, progress: (p: JobProgress) => void) => start<BuildStep[]>('build_all', {steps: new Channel<BuildStep>(step)}, progress),
  /** Its files stay. This and the calls above take libraries of the Solution too. */
  removeProject: (project: string) => invoke<SolutionView>('remove_project', {project}),
  openMember: (project: string, progress: (p: JobProgress) => void) => start<SolutionView>('open_member', {project}, progress),
  closeProject: (project: string) => invoke<SolutionView>('close_project', {project}),

  /** `add` puts it into the open Solution; otherwise it is opened alone. */
  createProject: (folder: string, title: string, add: boolean) => invoke<NewProject>('create_project', {folder, title, add}),
  openProject: (path: string, progress: (p: JobProgress) => void) => start<SolutionView>('open_project', {path}, progress),
  importProject: (sources: string[], folder: string, choices: ImportChoices, add: boolean, progress: (p: JobProgress) => void) =>
    start<ImportResult>('import_project', {sources, folder, choices, add}, progress),
  build: (project: string, profile: string, progress: (p: JobProgress) => void) => start<Generation>('build', {project, profile}, progress),
  cancel: (job: number) => invoke<void>('cancel_job', {job}),

  state: (project: string) => invoke<ProjectState>('project_state', {project}),
  list: (project: string) => invoke<ListView>('list', {project}),
  filter: (project: string, query: string, how: Match, status: Status | null) => invoke<ListView | null>('filter', {project, query, how, status}),
  rows: (project: string, gen: number, start: number, count: number) => invoke<Row[] | null>('rows', {project, gen, start, count}),
  entry: (project: string, uid: string) => invoke<EntryDetail | null>('entry', {project, uid}),
  position: (project: string, uid: string) => invoke<number | null>('position', {project, uid}),
  findLink: (project: string, link: string) => invoke<LinkedTo | null>('find_link', {project, link}),

  save: (project: string, draft: Draft) => invoke<Changed>('save_entry', {project, draft}),
  /** Lays HTML out in lines, as an import does. */
  formatHtml: (text: string) => invoke<string>('format_html', {text}),
  formatJson: (text: string) => invoke<string>('format_json', {text}),
  /** Why a build would refuse an entry in JSON, or the views; null when it wouldn't. */
  textProblem: (project: string, draft: Draft, template: TemplateText | null) => invoke<TextProblem | null>('text_problem', {project, draft, template}),
  add: (project: string, headword: string) => invoke<Changed>('add_entry', {project, headword}),
  remove: (project: string, uid: string) => invoke<Changed>('delete_entry', {project, uid}),
  reorder: (project: string, headword: string, order: string[], show: string) => invoke<Changed>('reorder', {project, headword, order, show}),
  /** `overwrite`: also when that brings back a template which was changed since. Otherwise it is refused. */
  undo: (project: string, overwrite: boolean, progress: (p: JobProgress) => void) => start<Changed>('undo', {project, overwrite}, progress),
  redo: (project: string, overwrite: boolean, progress: (p: JobProgress) => void) => start<Changed>('redo', {project, overwrite}, progress),
  preview: (project: string, draft: Draft, template: TemplateText | null) => invoke<string>('preview', {project, draft, template}),

  redirects: (project: string, query: string, show: string | null) => invoke<RedirectView>('redirects', {project, query, show}),
  redirectRows: (project: string, gen: number, start: number, count: number) => invoke<RedirectRow[] | null>('redirect_rows', {project, gen, start, count}),
  addRedirect: (project: string, key: string, target: RedirectTarget, anchor: string) => invoke<[string, Changed]>('add_redirect', {project, key, target, anchor}),
  setRedirect: (project: string, uid: string, key: string, target: RedirectTarget, anchor: string) => invoke<Changed>('set_redirect', {project, uid, key, target, anchor}),
  deleteRedirect: (project: string, uid: string) => invoke<Changed>('delete_redirect', {project, uid}),

  /** The trees as far as they are open, or the nodes `query` is in. What is above `show` is opened. */
  contents: (project: string, query: string, show: string | null) => invoke<ContentsView>('contents', {project, query, show}),
  contentsRows: (project: string, gen: number, start: number, count: number) => invoke<ContentsRow[] | null>('contents_rows', {project, gen, start, count}),
  /** Shows or hides what is below a node, or below all. `all`: further down too. */
  openContents: (project: string, node: string | null, open: boolean, all: boolean, show: string | null) => invoke<ContentsView>('open_contents', {project, node, open, all, show}),
  /** `at`: a node and where the new one goes, seen from it; null for a new tree. */
  addContents: (project: string, at: [string, Spot] | null, text: ContentsText) => invoke<Changed>('add_contents', {project, at, text}),
  setContents: (project: string, node: string, text: ContentsText) => invoke<Changed>('set_contents', {project, node, text}),
  moveContents: (project: string, node: string, at: string, spot: Spot) => invoke<Changed>('move_contents', {project, node, at, spot}),
  /** Null when there is no way for it. */
  shiftContents: (project: string, node: string, shift: Shift) => invoke<Changed | null>('shift_contents', {project, node, shift}),
  deleteContents: (project: string, node: string) => invoke<Changed>('delete_contents', {project, node}),
  findContentsLink: (project: string, slug: string) => invoke<ContentsLink | null>('find_contents_link', {project, slug}),
  /** The node a line of the check is about. */
  contentsOfLine: (project: string, line: string, lost: boolean) => invoke<string | null>('contents_of_line', {project, line, lost}),
  importContents: (project: string, file: string, progress: (p: JobProgress) => void) => start<ContentsImported>('import_contents', {project, file}, progress),
  /** Gives the nodes that can't be written as they are. */
  exportContents: (project: string, file: string) => invoke<string[]>('export_contents', {project, file}),
  removeContents: (project: string, progress: (p: JobProgress) => void) => start<Changed>('remove_contents', {project}, progress),

  templates: (project: string) => invoke<TemplateText[]>('templates', {project}),
  /** Refused when the file no longer holds `old`. Gives the text as it was saved. An empty one removes the file. */
  saveTemplate: (project: string, template: TemplateText, old: string) => invoke<string>('save_template', {project, template, old}),

  media: (project: string) => invoke<MediaSource[]>('media', {project}),
  mediaFiles: (project: string, query: string) => invoke<MediaFiles>('media_files', {project, query}),
  setMedia: (project: string, paths: string[]) => invoke<void>('set_media', {project, paths}),
  addMediaSource: (project: string, path: string, progress: (p: JobProgress) => void) => start<void>('add_media_source', {project, path}, progress),
  /** Gives the names that are there already; nothing is copied then, unless `replace`. */
  addMediaFiles: (project: string, source: string, files: string[], replace: boolean) => invoke<string[]>('add_media_files', {project, source, files, replace}),
  openMediaFolder: (project: string, source: string) => invoke<void>('open_media_folder', {project, source}),

  // Shared libraries, as a project uses them.
  addLibrary: (project: string, path: string) => invoke<void>('add_library', {project, path}),
  locateLibrary: (project: string, library: string, path: string) => invoke<void>('locate_library', {project, library, path}),
  /** The files and folders (`fonts/`) the project takes; null for all. */
  setLibraryFiles: (project: string, library: string, only: string[] | null) => invoke<void>('set_library_files', {project, library, only}),
  libraryFolder: (project: string, library: string, folder: string) => invoke<LibraryFolder>('library_folder', {project, library, folder}),
  /** Puts what the project takes into a ZIP of its own, in the library's place. */
  ownCopy: (project: string, library: string, progress: (p: JobProgress) => void) => start<void>('own_copy', {project, library}, progress),
  // Shared libraries, in the Solution.
  createLibrary: (folder: string, name: string) => invoke<NewProject>('create_library', {folder, name}),
  library: (library: string) => invoke<LibraryView>('library', {library}),
  libraryFiles: (library: string, query: string) => invoke<MediaFiles>('library_files', {library, query}),
  addLibraryFiles: (library: string, source: string, files: string[], replace: boolean) => invoke<string[]>('add_library_files', {library, source, files, replace}),
  openLibraryFolder: (library: string, source: string) => invoke<void>('open_library_folder', {library, source}),

  settings: (project: string) => invoke<Settings>('settings', {project}),
  saveSettings: (project: string, settings: Settings, progress: (p: JobProgress) => void) => start<void>('save_settings', {project, settings}, progress),
  reloadSettings: (project: string, progress: (p: JobProgress) => void) => start<void>('reload_settings', {project}, progress),
  /** Which entries use MDict's numbered styles, and how many would look different with these. */
  styleUse: (project: string, styles: NumberedStyle[], progress: (p: JobProgress) => void) => start<StyleUse>('style_use', {project, styles}, progress),
  userFiles: (project: string) => invoke<UserFiles>('user_files', {project}),
  /** Gives the names that are there already; nothing is copied then, unless `replace`. */
  addUserFiles: (project: string, files: string[], replace: boolean) => invoke<string[]>('add_user_files', {project, files, replace}),
  replaceUserFile: (project: string, name: string, from: string) => invoke<void>('replace_user_file', {project, name, from}),
  renameUserFile: (project: string, name: string, to: string) => invoke<void>('rename_user_file', {project, name, to}),
  removeUserFile: (project: string, name: string) => invoke<void>('remove_user_file', {project, name}),
  openUserFolder: (project: string) => invoke<void>('open_user_folder', {project}),
  /** Builds and checks what `publish` then puts in a new folder in `to`. */
  preparePublish: (project: string, profile: string, choices: PublishChoices, progress: (p: JobProgress) => void) => start<PublishCheck>('prepare_publish', {project, profile, choices}, progress),
  /** Gives the new folder. */
  publish: (project: string, to: string, day: string, progress: (p: JobProgress) => void) => start<string>('publish', {project, to, day}, progress),
  openPublished: (project: string) => invoke<void>('open_published', {project}),
  check: (project: string, anchors: boolean, progress: (p: JobProgress) => void) => start<CheckResult>('check', {project, anchors}, progress),

  // Several entries at once. Null means that the rows are of an older list. `show` is the entry in the editor.
  setStatusOf: (project: string, rows: Rows, status: Status, show: string | null, progress: (p: JobProgress) => void) => start<Changed | null>('set_status_of', {project, rows, status, show}, progress),
  deleteOf: (project: string, rows: Rows, show: string | null, progress: (p: JobProgress) => void) => start<Changed | null>('delete_of', {project, rows, show}, progress),
  /** What leads to a headword in the project as it is saved. */
  linksTo: (project: string, headword: string, progress: (p: JobProgress) => void) => start<LinksView>('links_to', {project, headword}, progress),
  /** `all`: every entry of the headword; `follow`: links and redirects to it too. */
  rename: (project: string, uid: string, headword: string, all: boolean, follow: boolean, progress: (p: JobProgress) => void) => start<BulkDone>('rename', {project, uid, headword, all, follow}, progress),
  relink: (project: string, from: string, to: string, show: string | null, progress: (p: JobProgress) => void) => start<BulkDone>('relink', {project, from, to, show}, progress),
  // Finding and replacing. A project holds what one search found.
  search: (project: string, search: Search, progress: (p: JobProgress) => void) => start<FoundView | null>('search', {project, search}, progress),
  foundRows: (project: string, gen: number, start: number, count: number) => invoke<FoundRow[] | null>('found_rows', {project, gen, start, count}),
  chooseFound: (project: string, gen: number, ranges: [number, number][], on: boolean) => invoke<FoundView | null>('choose_found', {project, gen, ranges, on}),
  foundTexts: (project: string, gen: number, row: number) => invoke<FoundTexts | null>('found_texts', {project, gen, row}),
  replaceFound: (project: string, follow: boolean, show: string | null, progress: (p: JobProgress) => void) => start<Replaced>('replace_found', {project, follow, show}, progress),

  // Moving markup that entries share into the templates. A project holds what one search found, and the choices.
  findShared: (project: string, progress: (p: JobProgress) => void) => start<SharedView>('find_shared', {project}, progress),
  /** Null when the part is of an older search. This goes for `lackingShared` too. */
  chooseShared: (project: string, search: number, part: number, on: boolean, place: SharedPlace, toAll: boolean) => invoke<SharedView | null>('choose_shared', {project, search, part, on, place, toAll}),
  sharedTexts: (project: string, uid: string) => invoke<FoundTexts | null>('shared_texts', {project, uid}),
  sharedPreview: (project: string, uid: string) => invoke<string | null>('shared_preview', {project, uid}),
  lackingShared: (project: string, search: number, part: number, progress: (p: JobProgress) => void) => start<SharedLacking | null>('lacking_shared', {project, search, part}, progress),
  moveShared: (project: string, show: string | null, progress: (p: JobProgress) => void) => start<SharedMoved>('move_shared', {project, show}, progress),
  endShared: (project: string) => invoke<void>('end_shared', {project}),

  // Importing into a project. It holds one comparison at a time.
  lookAtSource: (project: string, files: string[]) => invoke<SourceLook>('look_at_source', {project, files}),
  compare: (project: string, files: string[], relation: SourceRelation, progress: (p: JobProgress) => void) => start<ComparisonView>('compare', {project, files, relation}, progress),
  compareAgain: (project: string, progress: (p: JobProgress) => void) => start<ComparisonView>('compare_again', {project}, progress),
  compared: (project: string, redirects: boolean, group: Group, query: string, how: Match) => invoke<ComparedList>('compared', {project, redirects, group, query, how}),
  comparedRows: (project: string, gen: number, start: number, count: number) => invoke<ComparedRow[] | null>('compared_rows', {project, gen, start, count}),
  comparedTexts: (project: string, gen: number, row: number) => invoke<ComparedTexts | null>('compared_texts', {project, gen, row}),
  // The preview on a phone.
  /** Where a phone in the same network might reach this computer, the likeliest first. */
  phoneAddresses: () => invoke<PhoneAddress[]>('phone_addresses'),
  /** `ip` is null for a phone on a cable. If the preview is on, it starts anew with other keys. */
  startPhone: (ip: string | null, dark: boolean, inView: string | null, texts: PhoneTexts) => invoke<PhoneView>('start_phone', {ip, dark, inView, texts}),
  stopPhone: () => invoke<void>('stop_phone'),
  phone: () => invoke<PhoneView | null>('phone'),
  followPhone: (inView: string | null) => invoke<void>('follow_phone', {inView}),
  setPhoneDark: (dark: boolean) => invoke<void>('set_phone_dark', {dark}),

  comparedPreview: (project: string, gen: number, row: number) => invoke<string | null>('compared_preview', {project, gen, row}),
  /** `ranges` are the first and last rows of what is chosen for. Null when the list is an older one. */
  choose: (project: string, gen: number, ranges: [number, number][], choice: Choice) => invoke<Chosen | null>('choose', {project, gen, ranges, choice}),
  importCompared: (project: string, media: boolean, review: boolean, progress: (p: JobProgress) => void) => start<Imported>('import_compared', {project, media, review}, progress),
  endComparison: (project: string) => invoke<void>('end_comparison', {project}),

  keepDraft: (project: string, item: Unsaved) => invoke<void>('keep_draft', {project, item}),
  forgetDraft: (project: string, item: Unsaved) => invoke<void>('forget_draft', {project, item}),
  recovered: (project: string) => invoke<Recovered[]>('recovered', {project}),
  forgetRecovered: (project: string, id: string) => invoke<void>('forget_recovered', {project, id}),
  snapshots: (project: string) => invoke<SnapshotInfo[]>('snapshots', {project}),
  /** Null when nothing changed since the newest one, or that is newer than `after` minutes. */
  takeSnapshot: (project: string, keep: boolean, after: number | null) => invoke<SnapshotInfo | null>('take_snapshot', {project, keep, after}),
  keepSnapshot: (project: string, name: string) => invoke<void>('keep_snapshot', {project, name}),
  removeSnapshot: (project: string, name: string) => invoke<void>('remove_snapshot', {project, name}),
  restoreSnapshot: (project: string, name: string, progress: (p: JobProgress) => void) => start<void>('restore_snapshot', {project, name}, progress),
  /** For a project that can't be opened. */
  snapshotsAt: (path: string) => invoke<SnapshotInfo[]>('snapshots_at', {path}),
  recoverProject: (path: string, name: string) => invoke<string>('recover_project', {path, name}),
};
