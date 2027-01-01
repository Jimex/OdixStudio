// Written by `cargo test -p studio-core`. Don't edit.

export type Status = "none" | "draft" | "needs-review" | "done";

export type Match = "starts" | "contains" | "ends" | "exact" | "regex";

export type Row = [string, string, Status];

export type ListView = { gen: number, total: number, 
/**
 * The first rows, so that a new filter needs one call only.
 */
first: Array<Row>, };

export type LinkedTo = { uid: string, 
/**
 * The place in the entry, as the link or a redirect on the way has it: the `id` of an element,
 * which need not be there.
 */
anchor: string | null, };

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
 * `html`, `html-compact`, `markdown`, `json` or `text`.
 */
content: string, entries: number, redirects: number, 
/**
 * The contents trees, and the nodes in them.
 */
trees: number, nodes: number, 
/**
 * Goes up with every change to entries, redirects and contents trees.
 */
revision: number, 
/**
 * What undo and redo would undo or make again.
 */
undo: string | null, redo: string | null, profiles: Array<string>, default_profile: string, };

export type Changed = { state: ProjectState, list: ListView, 
/**
 * False when no entry was changed, only redirects or contents trees.
 */
entries_changed: boolean, 
/**
 * A contents tree was changed.
 */
contents_changed: boolean, 
/**
 * The contents node to show: one that changed, if any of them is there.
 */
node: string | null, 
/**
 * The entry to show: the one that changed, or none when it is gone.
 */
entry: EntryDetail | null, 
/**
 * Its place in the list as it is filtered now.
 */
position: number | null, 
/**
 * Templates were changed with the entries, by moving markup or undoing that.
 */
templates_changed: boolean, 
/**
 * An import was undone, but the package with its media stays in the project: its path.
 */
media_left: string | null, };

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
 * The place in the entry it leads to: the `id` of an element there.
 */
anchor: string | null, 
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

export type Leads = "heading" | "entry" | "deleted" | "nowhere";

export type ContentsRow = { uid: string, 
/**
 * 0: a tree.
 */
depth: number, 
/**
 * Without one a node shows its word.
 */
title: string | null, 
/**
 * The headword of its entry, or the word that nothing had when it was typed or imported.
 */
word: string | null, entry: string | null, 
/**
 * Which entry of the word it wants, from 0, when not the first.
 */
index: number | null, anchor: string | null, slug: string | null, 
/**
 * Readers show it open at first.
 */
expanded: boolean, leads: Leads, 
/**
 * How many nodes are below it, at any depth.
 */
below: number, 
/**
 * Whether those are in the list now.
 */
open: boolean, 
/**
 * The names of what is above it, in a list that is filtered.
 */
path: string | null, };

export type ContentsView = { gen: number, total: number, first: Array<ContentsRow>, 
/**
 * The node that was asked for, and its place if it is in the list.
 */
node: ContentsRow | null, position: number | null, 
/**
 * Of all trees, whatever the list shows.
 */
trees: number, nodes: number, };

export type ContentsText = { title: string, 
/**
 * Finds an entry as a lookup does. A word that nothing has is kept as it is.
 */
word: string, 
/**
 * This one entry, whatever `word` says.
 */
entry: string | null, anchor: string, slug: string, expanded: boolean, };

export type Spot = "before" | "after" | "first" | "last";

export type Shift = "up" | "down" | "in" | "out";

export type ContentsLink = { node: string, 
/**
 * Its entry; none for a heading.
 */
to: LinkedTo | null, };

export type RemarkKind = "not-found" | "wrong-index" | "incomplete" | "unknown-field";

export type ContentsRemark = { kind: RemarkKind, count: number, 
/**
 * The first of them, by their path.
 */
first: Array<string>, };

export type ContentsReport = { trees: number, nodes: number, remarks: Array<ContentsRemark>, };

export type ContentsImported = { changed: Changed, report: ContentsReport, };

export type TemplateText = { part: string, text: string, };

export type TextProblem = { 
/**
 * Of the views, and not of the entry.
 */
of_views: boolean, message: string, 
/**
 * Where in the entry, from 1, if it isn't JSON.
 */
at: [number, number] | null, };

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

export type NumberedStyle = { number: number, 
/**
 * The HTML before and after the text.
 */
open: string, close: string, };

export type JsonFields = { 
/**
 * Full-text search doesn't look here.
 */
no_search: Array<string>, 
/**
 * These strings are HTML.
 */
markup: Array<string>, 
/**
 * These strings are headwords of the dictionary.
 */
words: Array<string>, };

export type Settings = { title: string, description: string, languages: Array<string>, 
/**
 * Empty: not given.
 */
author: string, licence: string, content: 'html' | 'html-compact' | 'markdown' | 'json' | 'text', casefold: 'full' | 'turkic' | 'none', strip_marks: boolean, 
/**
 * The characters that are left out of keys, one after the other.
 */
strip_chars: string, 
/**
 * The name of the built files, without an extension.
 */
file_name: string, profiles: Array<BuildProfile>, default_profile: string, 
/**
 * MDict's numbered styles, by their numbers.
 */
styles: Array<NumberedStyle>, 
/**
 * What the fields of entries in JSON mean.
 */
json: JsonFields, 
/**
 * The author's own properties, as the text of a JSON object. Empty: none.
 */
custom: string, };

export type StyleUse = { 
/**
 * Numbers and how many entries use them, also numbers without a style.
 */
used: Array<[number, number]>, 
/**
 * How many entries use one that was changed, added or taken out.
 */
changed: number, };

export type UserFile = { 
/**
 * Its path in the folder, with forward slashes.
 */
name: string, size: number, };

export type UserFiles = { total: number, 
/**
 * Of all of them.
 */
size: number, 
/**
 * The first of them.
 */
files: Array<UserFile>, };

export type MissingFile = { path: string, links: number, 
/**
 * Where the first link is: a headword, or a template's name.
 */
first: string, };

export type DeadLink = { word: string, links: number, 
/**
 * Where the first link is, as for [`MissingFile`].
 */
first: string, };

export type WrongEntry = { headword: string, problem: string, };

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
library_problems: Array<string>, 
/**
 * What is wrong with the views, which entries in JSON need.
 */
view_problems: Array<string>, 
/**
 * Entries in JSON that a build refuses.
 */
wrong_entries: Array<WrongEntry>, wrong_entries_count: number, 
/**
 * Entries that don't fit `views/schema.json`.
 */
against_schema: Array<WrongEntry>, against_schema_count: number, 
/**
 * Pointers in the settings that fit nothing in any entry, each after the name of its list.
 * Not problems.
 */
unused_fields: Array<string>, 
/**
 * These aren't counted as problems.
 */
dead_links: Array<DeadLink>, dead_links_count: number, 
/**
 * Redirects to a place that isn't in their entry, as `key → target#anchor`; one that gets there
 * by way of another is there too. Not problems either: a script may make the element. Empty when
 * they weren't looked for, as before publishing.
 */
missing_anchors: Array<string>, missing_anchors_count: number, 
/**
 * Contents nodes that lead to no entry, by their path.
 */
contents_nowhere: Array<string>, contents_nowhere_count: number, 
/**
 * Links to contents nodes, by the slug that no node has.
 */
contents_links: Array<DeadLink>, contents_links_count: number, 
/**
 * As `missing_anchors`, for contents nodes: `path → headword#anchor`.
 */
contents_anchors: Array<string>, contents_anchors_count: number, };

export type PublishChoices = { 
/**
 * Leave out white space and comments that don't show.
 */
minify: boolean, 
/**
 * Put the media in too. They are only packed when they have changed.
 */
media: boolean, };

export type PublishCheck = { build: Generation, check: CheckResult, 
/**
 * Those of `author`, `licence` and `languages` that the settings leave empty.
 */
unset: Array<string>, 
/**
 * How many entries have these statuses.
 */
draft: number, needs_review: number, 
/**
 * The profile makes no full-text index.
 */
no_full_text: boolean, 
/**
 * The dictionary has media, but they were left out.
 */
no_media: boolean, 
/**
 * The media are those of an earlier build, which haven't changed.
 */
media_reused: boolean, 
/**
 * It should have been minified, but its entries aren't plain HTML.
 */
not_minified: boolean, 
/**
 * Stylesheets with which it may show that the entries were minified.
 */
keeps_space: Array<string>, };

export type PhoneAddress = { ip: string, name: string, };

export type PhoneTexts = { 
/**
 * Its tag, such as `zh-Hans`.
 */
language: string, waiting: string, no_entry: string, nothing_open: string, stopped: string, lost: string, };

export type QrCode = { 
/**
 * Its width in squares, without the margin.
 */
size: number, 
/**
 * The dark squares as the path of an SVG image.
 */
path: string, };

export type PhoneView = { 
/**
 * This computer's address, or `null` for a phone on a cable.
 */
ip: string | null, port: number, url: string, qr: QrCode, dark: boolean, 
/**
 * How many are connected.
 */
phones: number, };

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

export type ImportChoices = { 
/**
 * Write out MDict's numbered styles in every entry.
 */
expand_compact: boolean, 
/**
 * Move what all entries share into the templates.
 */
find_shared: boolean, 
/**
 * Lay the entries' HTML out in lines.
 */
format: boolean, 
/**
 * Keep the places in entries that redirects like `@@@LINK=word#anchor` lead to.
 */
link_anchors: boolean, };

export type ImportResult = { solution: SolutionView, project: string, entries: number, redirects: number, 
/**
 * The contents trees that came with the source, if it has any that can be read.
 */
contents: ContentsReport | null, warnings: Array<string>, };

export type JobProgress = { 
/**
 * `read`, `keys`, `fullText`, `train`, `compress`, `write`, `resources` or `verify`.
 */
phase: string, done: number, 
/**
 * Missing when it isn't known.
 */
total: number | null, };

export type Group = "conflict" | "changed-in-source" | "new" | "headword-exists" | "changed-here" | "deleted-here" | "gone" | "same";

export type Choice = "keep" | "take" | "beside" | "delete";

export type SourceRelation = { "kind": "newer", import: number, } | { "kind": "other", cut_markup: boolean, } | { "kind": "own" };

export type EarlierImport = { number: number, files: Array<string>, 
/**
 * Unix time, ms.
 */
at: number, };

export type SourceLook = { 
/**
 * Nothing: it holds changes to this very dictionary.
 */
own: boolean, 
/**
 * What it could be a newer version of.
 */
imports: Array<EarlierImport>, 
/**
 * The one of them its name or title suggests.
 */
newer: number | null, };

export type Outcome = { added: number, changed: number, brought_back: number, deleted: number, redirects_added: number, redirects_changed: number, redirects_deleted: number, media: number, };

export type GroupCount = { redirects: boolean, group: Group, total: number, 
/**
 * Those the import changes something for.
 */
chosen: number, };

export type Choices = { 
/**
 * Only groups that have something in them, conflicts first, entries before redirects.
 */
groups: Array<GroupCount>, outcome: Outcome, 
/**
 * Whether there is anything to write about entries and redirects. What was left out is
 * remembered too, so this can be true when nothing changes.
 */
writes: boolean, };

export type Names = { total: number, first: Array<string>, };

export type ComparedMedia = { added: Names, 
/**
 * The project's have other content and give way.
 */
replaced: Names, 
/**
 * The project's have other content and stay in use.
 */
kept: Names, };

export type ComparisonView = { files: Array<string>, relation: SourceRelation, 
/**
 * The import it is compared with as a newer version.
 */
follows: EarlierImport | null, 
/**
 * The number of an import of the very same files.
 */
imported_before: number | null, 
/**
 * The project's revision that was compared.
 */
revision: number, choices: Choices, same_redirects: number, 
/**
 * Redirects of the project that the source has nothing against. They stay.
 */
other_redirects: number, 
/**
 * None when the source has none.
 */
media: ComparedMedia | null, 
/**
 * Styles and scripts that the source's entries need and the project's page head doesn't load.
 */
unloaded: Array<string>, 
/**
 * Changes of a patch that nothing here fits to.
 */
not_found: Names, warnings: Array<string>, };

export type ComparedRow = { 
/**
 * Its number among the entries or the redirects.
 */
id: number, 
/**
 * The headword, or the redirect's key.
 */
word: string, 
/**
 * Where the source's redirect leads; none for an entry.
 */
target: string | null, 
/**
 * Where the project's redirect with this key leads instead.
 */
here: string | null, 
/**
 * Why it is a conflict: `both-changed`, `base-unknown`, `no-base`, `unsure`, `markup` or `marker`.
 */
reason: string | null, choice: Choice, 
/**
 * What can be chosen.
 */
allowed: Choice[], };

export type ComparedList = { gen: number, total: number, first: Array<ComparedRow>, };

export type Chosen = { 
/**
 * The same rows under a new number.
 */
list: ComparedList, choices: Choices, };

export type ComparedTexts = { headword: string, 
/**
 * The project's entry, unless it is a deleted one.
 */
entry: string | null, mine: string | null, theirs: string | null, };

export type Imported = { done: Outcome | null, 
/**
 * The project was edited since the comparison, so nothing was imported. This is a new one,
 * with the choices that still fit.
 */
again: ComparisonView | null, };

export type Rows = { gen: number, ranges: Array<[number, number]>, };

export type Search = { find: string, with: string, regex: boolean, match_case: boolean, 
/**
 * In headwords instead of texts.
 */
headwords: boolean, 
/**
 * Only in these entries; `None` for all.
 */
only: Rows | null, };

export type FoundRow = { entry: string, headword: string, 
/**
 * What the headword would become, when headwords are searched.
 */
new: string | null, times: number, 
/**
 * Whether it is to be changed.
 */
on: boolean, };

export type FoundView = { gen: number, 
/**
 * The project's revision that was searched.
 */
revision: number, headwords: boolean, total: number, 
/**
 * How many entries are to be changed, and how often something is replaced in them.
 */
chosen: number, times: number, 
/**
 * Entries that are left out because their headword would be empty or have a control character, or
 * because their text would no longer be JSON.
 */
unfit: number, first: Array<FoundRow>, };

export type FoundTexts = { before: string, after: string, };

export type BulkDone = { changed: Changed, entries: number, 
/**
 * How often something was replaced in texts.
 */
times: number, 
/**
 * Links that lead to a new headword now, and the entries they are in.
 */
links: number, linking: number, redirects: number, 
/**
 * Redirects that were deleted, because their key is the new headword itself.
 */
redirects_dropped: number, 
/**
 * Old headwords whose links stayed, because something else has them too.
 */
shared: number, 
/**
 * Templates with links to an old headword. They weren't changed.
 */
templates: Array<string>, };

export type Replaced = { done: BulkDone | null, 
/**
 * Entries were edited since they were searched, so nothing was changed. This is what is found
 * now; what was left out still is.
 */
again: FoundView | null, };

export type LinksView = { links: number, 
/**
 * The entries these are in, and the headwords of the first of them.
 */
linking: number, first: Array<string>, redirects: number, templates: Array<string>, 
/**
 * How many entries have it by the key rules, however they spell it.
 */
entries: number, 
/**
 * Whether it is the key of a redirect too.
 */
is_redirect: boolean, };

export type SharedKind = "css" | "script" | "inline-script" | "comment" | "element" | "wrapper";

export type SharedPlace = "page_head" | "body_footer" | "entry";

export type SharedPart = { kind: SharedKind, 
/**
 * What is at the start of entries and what at their end. One may be empty.
 */
start: string, end: string, 
/**
 * How many entries have it, and how many don't.
 */
entries: number, lacking: number, places: SharedPlace[], 
/**
 * A page part has it already, so it is only taken out of the entries.
 */
known: boolean, place: SharedPlace, 
/**
 * Entries that lack it get it too.
 */
to_all: boolean, 
/**
 * Whether it can be moved: every entry has it or gets it, and what is around it can be moved.
 */
free: boolean, 
/**
 * Whether it is to be moved.
 */
on: boolean, };

export type SharedTemplate = { part: string, before: string, after: string, };

export type SharedView = { 
/**
 * The parts keep their numbers as long as this is the same.
 */
search: number, 
/**
 * Goes up with every choice too.
 */
gen: number, 
/**
 * The project's revision that was searched.
 */
revision: number, 
/**
 * How many entries there are.
 */
total: number, 
/**
 * How many more styles and scripts there are than are listed.
 */
more: number, parts: Array<SharedPart>, templates: Array<SharedTemplate>, };

export type SharedLacking = { total: number, first: [string, string][], };

export type SharedDone = { changed: Changed, entries: number, templates: Array<string>, };

export type SharedMoved = { done: SharedDone | null, 
/**
 * Entries or templates were changed since the search, so nothing was moved. This is what is
 * found now; the choices are kept where they still fit.
 */
again: SharedView | null, };

