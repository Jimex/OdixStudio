# ODIX Studio

A desktop editor for dictionaries in the [ODIX format](../odix/README.md). It works on dictionary projects (`.odixproj`), whose contract is `docs/project-format.md` in the ODIX repository. Windows only for now.

What works so far:

- create, open and import projects
- Solutions (`.odixsln`): several projects open side by side, in groups and in an order of your own; a project can also be opened alone
- Build All: the projects of a Solution one after another, while you go on editing
- shared libraries (`.odixlib`): stylesheets, fonts and other media that several projects use, all of them or a part
- browse and filter the entries; edit headword, text, status and order with a live preview, which also plays Speex sounds
- import into a project: a newer version of its source, all or a part of another dictionary, or edits exported by DictTango. The differences are shown side by side, and you choose what is taken
- change many entries at once: find and replace in texts or headwords, set the status or delete; what would change is listed first
- rename a headword together with the links and redirects that lead to it
- redirects, the shared templates, media sources and the dictionary's settings
- undo and redo of entries and redirects, also after a restart
- snapshots to go back to, and unsaved texts brought back after a crash
- the project check, and builds with progress and cancelling
- publish: check and build in one go, then the finished files in a new dated folder in one you choose

Not yet: MDict's numbered styles and custom data in the settings, which stay as they were imported.

## Layout

```
crates/studio-core   what Studio does, without a window and without Tauri; its tests need neither
src-tauri            the window: commands, the preview's address, permissions
ui                   the interface: React, TypeScript, Monaco
tests/window         a test that drives the real window, with a hostile dictionary
```

The ODIX repository must be checked out beside this one, in a folder named `odix`.

## Build and test

Needs stable Rust (MSVC), Node 22 and WebView2, which Windows 11 has.

```sh
npm --prefix ui install
npm --prefix ui run tauri dev                   # run it, with the interface reloading as you edit
npm --prefix ui run tauri build -- --no-bundle  # target/release/odix-studio.exe
cargo test -p studio-core                       # also writes ui/src/types.ts
cargo test -p odix-studio
node tests/window/run.mjs target/release/odix-studio.exe
```

`tests/window/run.mjs` opens nine windows for about 30 seconds; `PART=words`, `recovery`, `tabs`, `large`, `solution`, `library`, `compare`, `bulk` or `publish` runs one part. It uses temporary folders and browser profiles of its own.
