// Written by `cargo test -p studio-core`. Don't edit.

export type Status = "none" | "draft" | "needs-review" | "done";

export type Match = "starts" | "contains" | "ends" | "exact" | "regex";

export type Row = [string, string, Status];

export type ListView = { gen: number, total: number, 
/**
 * The first rows, so that a new filter needs one call only.
 */
first: Array<Row>, };

export type EntryDetail = { uid: string, headword: string, status: Status, text: string, 
/**
 * Unix time, ms.
 */
updated_at: number, 
/**
 * All entries with this headword in the author's order, this one included.
 */
siblings: string[], };

export type Draft = { uid: string, headword: string, status: Status, text: string, };

export type Unsaved = { "kind": "entry", draft: Draft, } | { "kind": "template", part: string, text: string, };

export type Recovered = { id: string, 
/**
 * Unix time, ms.
 */
at: number, item: Unsaved, 
/**
 * False when the entry was deleted in the meantime.
 */
exists: boolean, };

export type SnapshotInfo = { name: string, 
/**
 * ISO 8601, UTC.
 */
at: string, 
/**
 * It stays until the author removes it.
 */
kept: boolean, bytes: number, };

export type Generation = { profile: string, number: number | null, odix: string, zip: string | null, entries: number, 
/**
 * Redirects that led to no entry or in a circle and were left out.
 */
left_out: Array<string>, };

export type ProjectState = { id: string, title: string, folder: string, 
/**
 * False when another window or program has the project open for writing.
 */
writable: boolean, 
/**
 * `html`, `html-compact`, `markdown` or `text`.
 */
content: string, entries: number, redirects: number, 
/**
 * Goes up with every change to entries and redirects.
 */
revision: number, 
/**
 * What undo and redo would undo or make again.
 */
undo: string | null, redo: string | null, profiles: Array<string>, default_profile: string, };

export type Changed = { state: ProjectState, list: ListView, 
/**
 * False when no entry was changed, only redirects.
 */
entries_changed: boolean, 
/**
 * The entry to show: the one that changed, or none when it is gone.
 */
entry: EntryDetail | null, 
/**
 * Its place in the list as it is filtered now.
 */
position: number | null, };

export type RedirectTarget = { "kind": "headword", "to": string } | { "kind": "entry", "to": string };

export type RedirectRow = { uid: string, key: string, 
/**
 * The target's headword; empty for an entry that was deleted.
 */
target: string, 
/**
 * The entry, when it leads to one entry only.
 */
entry: string | null, 
/**
 * Whether an entry or another redirect is there. A longer chain may still lead nowhere, which
 * the project check finds.
 */
leads: boolean, };

export type RedirectView = { gen: number, total: number, first: Array<RedirectRow>, 
/**
 * The place of the redirect that was asked for, if it is in the view.
 */
position: number | null, };

export type TemplateText = { part: string, text: string, };

export type LibraryUse = { id: string, 
/**
 * Missing when it can't be read.
 */
name: string | null, 
/**
 * How many files it has.
 */
files: number, 
/**
 * The files and folders (`fonts/`) the project takes; all when missing.
 */
only: Array<string> | null, 
/**
 * Those of them that aren't in the library.
 */
nothing: Array<string>, };

export type LibraryEntry = { 
/**
 * Its path in the library; a folder's ends in `/`.
 */
path: string, 
/**
 * How many files are in the folder.
 */
files: number, };

export type LibraryFolder = { entries: Array<LibraryEntry>, 
/**
 * How many more there are.
 */
more: number, };

export type MediaSource = { 
/**
 * In the project's folder, with forward slashes; for a library, from there to its file.
 */
path: string, is_zip: boolean, 
/**
 * How many files the project takes from it.
 */
files: number, 
/**
 * Why it can't be used.
 */
problem: string | null, 
/**
 * For a shared library.
 */
library: LibraryUse | null, };

export type MediaFile = { path: string, 
/**
 * The number of its source.
 */
source: number, 
/**
 * A source before this one has a file with the same path, which is used instead.
 */
hidden: boolean, };

export type MediaFiles = { total: number, 
/**
 * The first of them.
 */
files: Array<MediaFile>, };

export type BuildProfile = { name: string, 
/**
 * How hard to compress, 1 to 22.
 */
level: number, 
/**
 * Whether the file can be searched by the text of its entries.
 */
fts: boolean, 
/**
 * Whether the finished file is compared with the project.
 */
verify: boolean, };

export type Settings = { title: string, description: string, languages: Array<string>, 
/**
 * Empty: not given.
 */
author: string, licence: string, content: 'html' | 'html-compact' | 'markdown' | 'text', casefold: 'full' | 'turkic' | 'none', strip_marks: boolean, 
/**
 * The characters that are left out of keys, one after the other.
 */
strip_chars: string, 
/**
 * The name of the built files, without an extension.
 */
file_name: string, profiles: Array<BuildProfile>, default_profile: string, };

export type MissingFile = { path: string, links: number, 
/**
 * Where the first link is: a headword, or a template's name.
 */
first: string, };

export type CheckResult = { problems: number, entries: number, redirects: number, 
/**
 * Redirects that lead to no entry, as `key → target`.
 */
nowhere: Array<string>, nowhere_count: number, 
/**
 * Redirects that only lead to each other.
 */
circles: Array<string>, circles_count: number, 
/**
 * Entries and redirects no lookup can find, because nothing of their key is left.
 */
entries_without_key: number, redirects_without_key: number, 
/**
 * Headwords and keys with a line break or another control character.
 */
control_characters: Array<string>, control_characters_count: number, missing_media: Array<MissingFile>, missing_media_count: number, missing_sources: Array<string>, 
/**
 * What is wrong with the libraries the project uses.
 */
library_problems: Array<string>, };

export type ProjectItem = { id: string, 
/**
 * Whether it is a shared library and not a project. It can't be opened or built.
 */
library: boolean, 
/**
 * Its dictionary's title or the library's name, or its file's name when that can't be read.
 */
title: string, path: string, 
/**
 * The group it is in.
 */
group: string | null, 
/**
 * Why it can't be used, if so.
 */
problem: string | null, 
/**
 * Whether it isn't where the Solution says.
 */
missing: boolean, open: boolean, 
/**
 * Whether Build All builds it.
 */
build_all: boolean, 
/**
 * The names of its build profiles, as far as it can be read.
 */
profiles: Array<string>, };

export type GroupItem = { id: string, name: string, 
/**
 * The group this one is in.
 */
parent: string | null, };

export type BuildAllSettings = { profile: string, 
/**
 * Whether the rest is left alone after a project that can't be built.
 */
stop_on_error: boolean, };

export type SolutionView = { name: string, 
/**
 * Its file; missing for the one around a project that was opened alone.
 */
path: string | null, groups: Array<GroupItem>, projects: Array<ProjectItem>, build_all: BuildAllSettings, };

export type StepState = "building" | "built" | "failed" | "skipped";

export type BuildStep = { project: string, title: string, path: string, state: StepState, built: Generation | null, 
/**
 * Why it failed.
 */
problem: string | null, };

export type LibraryView = { name: string, path: string, 
/**
 * Its folders and ZIPs, in the order they are searched.
 */
sources: Array<MediaSource>, 
/**
 * The projects of the Solution that use it, as far as they can be read.
 */
used_by: string[], };

export type NewProject = { solution: SolutionView, project: string, };

export type ImportResult = { solution: SolutionView, project: string, entries: number, redirects: number, warnings: Array<string>, };

export type JobProgress = { 
/**
 * `read`, `keys`, `fullText`, `train`, `compress`, `write`, `resources` or `verify`.
 */
phase: string, done: number, 
/**
 * Missing when it isn't known.
 */
total: number | null, };

