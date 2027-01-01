# CLAUDE.md

ODIX Studio is the desktop editor for dictionary projects. [README.md](README.md) has the layout and the commands. The projects themselves, their database, import and build are in the ODIX repository beside this one (`../odix`, crates `odix-project` and `odix-workspace`); its `docs/project-format.md` is the contract.

## Rules

- **Every command, event and cache is about a named project.** The backend has no current project, because a Solution has several open.
- **Logic goes into `studio-core`**, which must not depend on Tauri. A command in `src-tauri` is one call to it.
- **Commands are `#[tauri::command(async)]`**: the others run on the thread that keeps the window alive. A new one also goes into `src-tauri/commands.txt` and `src-tauri/capabilities/main.json`; a test compares them. Without that list every page in the app could call every command.
- **Types come from Rust.** `cargo test -p studio-core` writes `ui/src/types.ts`.
- **Errors reach the interface as a code and a text.** Compare codes, never texts.
- **An entry that was only looked at stays as it is, byte for byte.** Monaco changes line endings by itself; see `TextEditor.tsx`.

## Solutions

- **Opening a Solution reads only the manifests.** A project is opened when it is first chosen. Then its pane (`ProjectPane.tsx`) stays mounted while others are in view, with its unsaved texts; anything in a pane that listens to the window must look at `active`.
- **Every change of a Solution is saved at once** (`change` in `studio.rs`). If another program changed the file, the change is made again on top of that one. So a change has to be one call to `odix-workspace` that can be repeated, never a whole list from the interface.
- **A Solution without a file holds one project**, the one that was opened alone. What would need a list asks for a file first; there is never an unsaved Solution to lose.
- **Removing a project closes it and leaves its files.**
- **Build All works on a copy of the list and on saved projects**, so everything but leaving the Solution can go on meanwhile (`build_all` in `studio.rs`, `BuildAll.tsx`). What is typed is saved first; a text that can't be saved stops it. A failed or cancelled project is a step's state, never an error of the command.
- **A library in the list is not a project** (`ProjectItem.library`): it has a page (`Library.tsx`), but no pane, no lock and no build. Whatever goes through `solution.projects` has to ask.
- **A library's files are changed only on its own page,** which says which projects use it. A project's Media tab only names it, chooses from it or copies it, because other dictionaries would change unnoticed. After such a change `shared` in `App.tsx` goes up, and the open projects look again.
- **Dragging in the explorer uses pointer events.** The system's drag and drop would let the preview and other programs take part.

## Importing into a project

What differs, what is preselected and what is written is `odix-project`'s (`update.rs` there). `compare.rs` holds the comparison and lists it, and `Compare.tsx` is its tab.

- **A project holds one comparison,** with the choices in it. The interface has only the rows in view and the counts. Closing the project, giving up and importing end it, which deletes its temporary file.
- **The project can be edited meanwhile.** An import that finds an entry changed writes nothing and compares again with the same choices; the author then looks once more.
- **A choice is for rows of the list as it is filtered,** given as ranges, so that a hundred thousand entries are one call. Every choice gives the list a new `gen`, but the rows stay where they are.
- **Lock `comparison` before `project`.** The comparison itself reads the project on its own connection and holds neither.
- **After an import everything is read again,** like after a snapshot. Undoing one can be as large, so undo and redo are jobs. They don't bring back or remove media; the message after undoing says which package stays (`media_left`).

## Changing many entries

Publishing is `odix-project`'s too (`publish.rs`): `prepare_publish` builds and checks, `publish` copies that very build. Like Build, both run outside `act`'s queue in `ProjectPane.tsx`, so that editing goes on.

Replacing and renaming with links are `odix-project`'s (`bulk.rs` there). `replace.rs` holds what a search found, and `Replace.tsx` is its tab; `Rename.tsx` asks before a rename.

- **Selected rows belong to one `gen` of the list** (`marks` in `ProjectPane.tsx`), and commands get them as ranges with it; for an older list they do nothing. Saving the open entry gives the list a new number too, so `saveEntry` takes the selection along when no row can have moved.
- **Selecting several rows doesn't open them.** The editor keeps its entry.
- **Everything is saved before a change to many entries,** and the change is one step for undo, so nothing asks "are you sure".
- **A search's result is held in the backend,** like a comparison: lock `finding` before `project`. If entries were edited since, replacing writes nothing and searches again, with what was left out still left out.
- **Renaming by typing changes no links.** Afterwards Studio looks for links that lead to nothing now, and offers to change them. Failing to look isn't shown, as nobody asked for it.

## Moving shared markup into the templates

What counts as shared, what may go where and the moving are `odix-project`'s (`shared.rs` there). `shared.rs` here holds what a search found with the choices, and `Shared.tsx` is its tab, which is there from the first search until it is closed.

- **It is like a search's result:** lock `sharing` before `project`; if entries or templates were changed since, moving writes nothing and searches again. Choices are kept where they still fit. What couldn't be chosen before is chosen as in a first search, because the author never left it out.
- **What a choice drags along is decided in the backend** (`choose`): a part takes those around it with it, and leaves with them.
- **It is shown with the entry chosen in the list,** like the templates.
- **A project's templates are read with `Project::templates`,** never from the folder: between the two halves of a move the database holds the new ones.
- **Undoing a move brings the templates back** (`templates_changed`, after which the interface reads them again). If one of them was changed since, the crate refuses and the interface asks whether to go on. This is the only question before undoing.
- **After an error, all is read again** (`afterFailure`): the entries may have been written although a template's file couldn't be.

## Recovery

- **Unsaved texts** go to `.work/session-<uuid>/` about a second after they change (`keep.ts`, `drafts.rs`) and are removed when they are saved. A folder of an earlier session that still exists means a crash. Anything new that can be typed and lost for longer than a moment needs a kind of `Unsaved`.
- **Snapshots** are made and restored by `odix-project` (`snapshot.rs` there); Studio decides when. After a restore everything read from the project is read again (`reload` in `project.rs`, `refresh` in `ProjectPane.tsx`).
- **Undo covers entries, redirects, contents trees and what moving shared markup did to the templates.** Other changes to templates, and media, settings and the author's own files (`user/`, `user.rs`), are files. Snapshots don't hold media or `user/` either, so replacing or deleting one of those files asks first.
- **A numbered style that entries use can't be removed,** which `save_settings` checks, and changing one asks first with the number of entries: DictTango ties its users' edits to the finished HTML, which the styles are a part of.

## Entries in JSON

What is right, the HTML and the layout come from `odix-view` in the ODIX repository, never from Monaco or `JSON.parse`, which know other rules. Monaco adds colours, and proposes and marks what the project's schema says.

- **Views are more parts of the Templates tab,** named `views/<file>` everywhere, also among the unsaved texts. `entry.html` and `schema.json` are always there for a dictionary in JSON; an empty text means no file.
- **Wrong JSON can be saved and wrong views too.** `text_problem` says what a build would, with the line, and the preview then lists the entry's fields.
- **`viewLanguage.ts` colours views:** HTML, and Monaco's own rules for scripts and styles rewritten so that the template syntax is seen in every state of them. Its lists of tags, filters and tests are those of `odix-view-1`. It marks nothing as wrong. Look at a view with scripts and styles after updating Monaco.
- **The schema reaches an editor by the address of its text** (`inmemory://entry/<project>/…`), because several projects are open at once. Nothing it names is ever fetched.

## The preview

A dictionary's HTML and scripts are other people's code. The preview is a sandboxed frame in the editor's webview, held in by: `sandbox="allow-scripts"`, `PREVIEW_CSP` on every response, `frame-src` in the editor's own policy, no WebRTC in any frame (a policy can't stop it), and commands granted to the webview `main`. Tauri's object is visible in the frame, but its calls are refused. Messages from the frame are untrusted input, so a link is followed only when `CLICKS` reports it: Studio's own script, which runs in the frame before the page's and has a private channel for real clicks.

Run `node tests/window/run.mjs` after touching any of this, or after updating Tauri. What holds on Windows was not tested on macOS and Linux, where Tauri identifies the sender of a call differently.

Speex sounds are decoded to WAV on the way (`speex.rs`), because no browser plays them. The decoder was compared with the original library on 168 files of every rate, quality and channel count; compare again before updating it, as it is a young crate.

## The preview on a phone

`phone.rs` is a small web server that runs only while the author wants it; `Phone.tsx` is its dialog. Two parties are kept out: others in the network, who don't know the keys in the addresses, and the dictionary's page itself.

- **Two pages, two keys.** The outer page (`SHELL`) is Studio's: it hears of new pages and asks for the entries behind links. The dictionary's page is in a sandboxed frame in it and knows only the key of its own files. It must never learn the outer key or get a way to ask for another entry, because in a browser nothing keeps it from sending out what it knows (WebRTC).
- **A link is followed only after a real tap,** and at most three times before that tap has worn off.
- **Every refusal is the same 404.** The server answers only `GET`, and only when it was addressed by number or as `localhost`.
- **It follows the project in view,** which the interface names (`follow_phone`). This is the one exception to "no current project". It holds no project open.
- **The page is made when a phone asks,** from what the preview showed last (`shown` in `project.rs`). `BASIC_STYLE` and `DARK_STYLE` are copies from the DictTango app and have to follow it.
- **Tests use the address for a cable.** Listening on another one makes Windows Firewall ask, which nobody answers in a test.

## The languages of the interface

English, Simplified and Traditional Chinese. An English text is its own key: `t('Save')`, or `tx` where parts of the page stand in it (`i18n.ts`). `messages.ts` has the translations, and TypeScript refuses a text that isn't there.

- **A sentence is one text with places,** never put together from pieces, because the order of words differs. `{n|entry|entries}` is for English only. `say` joins whole sentences and `join` joins names.
- **One English word with two meanings needs two texts** (`Building` while it runs, `Builds` as a heading).
- **The backend speaks English.** Undo labels, errors and warnings are translated by `said`, by their patterns in `backend.ts`. After changing such a text here or in the ODIX repository, change the pattern too; one that isn't known is shown in English. Names in the author's files (`draft`, `resources`) are never translated.
- **The language is fixed while the page is loaded.** Changing it saves what was typed and loads the page again.
- `node tests/texts.mjs` finds texts nobody uses, places that differ and backend texts that are gone. The part `languages` of the window test looks for English left over in the interface.
- **`docs/manual.zh-CN.md` uses the Chinese labels** and has its own pictures in `docs/images/zh-CN`. `PART=manual` of the window test takes both sets.

## The list

The list lives in memory (`list.rs`), not in SQL queries, and is drawn by a virtualizer of our own (`VirtualList.tsx`, which the redirects, the contents trees, the comparison and the search results use too; several rows can be selected by `selection.ts`): browsers cap the height of an element, lower on scaled screens, so with an ordinary one the last rows of a long list can't be reached.

## Contents trees

`contents.rs` keeps the trees in memory, read again for each revision, with what is open in them; `Contents.tsx` shows them as one list of rows, so a tree of any size costs what is in view. The rules for nodes are in `odix-project` (`db.rs`), and which entry a word means in `odix-tools` (`anchors::ways`): nothing here decides either.

- **The form above the tree always has two lines,** also with nothing chosen. When its height depended on the node, a press moved the rows under the pointer, and dragging and double-clicks hit another one.
- **`toc://` links** come from a page like links to entries, through `CLICKS`, as `{contents: name}`. `find_contents_link` says where one leads; a heading is shown in its tree, and on the phone it says that there is no entry.
- **A line of the check** names a node by its path, which isn't unique. `contents_of_line` finds the node again.

## The look

- **The colours are variables at the top of `styles.css`,** each for light and dark. Two places can't use them and have to follow by hand: Monaco's themes in `TextEditor.tsx` and the title bar in `src-tauri/src/main.rs` (`colour_title_bar`), which stays the system's own. Monaco's menus are in a shadow tree beside the editor and get its colours only through the class `monaco-component` around it (`HOST`); without it they are transparent.
- **The project in view puts its commands and what it does last into the window's two bars** through portals (`Places` in `App.tsx`), because every open project keeps its pane. Whatever a pane puts there must be hidden unless it is `active`.
- **Progress and finished builds are in the bar at the bottom,** where they move nothing. A `notice` above the panels is for errors, questions and what the author has to read.
- **A button that shows only a sign has an `aria-label`;** the window test finds it by that. Signs are in `Icon.tsx`.
- **Drop-down lists are the page's own** (`appearance: base-select`), so `main.tsx` closes them when the window loses the focus to the preview.

## Style

Follow the ODIX repository: hand-formatted Rust with long lines, no `cargo fmt`, no new clippy warnings. No names or content of real dictionaries anywhere, and no local paths or personal details.
