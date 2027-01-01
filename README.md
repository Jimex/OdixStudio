# ODIX Studio

English · [简体中文](README.zh-CN.md)

A desktop editor for dictionaries in the [ODIX format](https://github.com/Jimex/Odix). It works on dictionary projects (`.odixproj`), whose contract is `docs/project-format.md` in the ODIX repository. Windows only for now. The interface is in English, Simplified Chinese and Traditional Chinese, and can be changed at any time.

The [user manual](docs/manual.md) shows how to use it, with pictures. [`examples/weather`](examples/weather) is a small dictionary with entries in JSON to try it with, and [`examples/night-sky`](examples/night-sky) one with a contents tree.

What works so far:

- create, open and import projects. An import can move what entries share into the templates, and format their HTML
- Solutions (`.odixsln`): several projects open side by side, in groups and in an order of your own; a project can also be opened alone
- Build All: the projects of a Solution one after another, while you go on editing
- shared libraries (`.odixlib`): stylesheets, fonts and other media that several projects use, all of them or a part
- browse and filter the entries; edit headword, text, status and order with a live preview, which also plays Speex sounds
- import into a project: a newer version of its source, all or a part of another dictionary, or edits exported by DictTango. The differences are shown side by side, and you choose what is taken
- change many entries at once: find and replace in texts or headwords, set the status or delete; what would change is listed first
- find styles, scripts and tags that entries share at their start and end, and move them into the templates
- rename a headword together with the links and redirects that lead to it
- contents trees for browsing, by dragging and by keys, with links from the entries to their nodes
- redirects, the shared templates, media sources and the dictionary's settings
- entries in JSON, with fields of your own: checked while you type, also against a JSON Schema, and shown by views that you edit beside them
- MDict's numbered styles, with how many entries use each, and data of your own: a JSON object and whole files that a build puts into the dictionary
- undo and redo of entries, redirects, contents trees and moved markup, also after a restart
- snapshots to go back to, and unsaved texts brought back after a crash
- the project check, and builds with progress and cancelling
- the preview on a phone: in its browser, over Wi-Fi or a USB cable, while you edit
- publish: check and build in one go, then the finished files in a new dated folder in one you choose. The HTML can be minified, and media are packed only when they have changed, or left out

## The preview on a phone

**Phone…** at the top right shows a QR code. Scan it, and the phone's browser shows the entry you are editing, also while you type. A tap on a link opens that entry on the phone; the browser's back button or your next change brings the edited one back.

- **Over Wi-Fi** the phone has to be in the same network. Windows Firewall asks the first time. If nothing arrives, the reasons are usually the firewall, another network or a guest network.
- **Over a cable** it needs Android with USB debugging, and `adb` on the computer. Studio shows the command to run.
- **It isn't DictTango.** The page has DictTango's basic styles and its first dark mode, but not its scripts, fonts or your settings there. For the exact look, open the built files in DictTango.
- **Who can see it:** only who has the address, which is new each time you start the preview. Over Wi-Fi it isn't encrypted, so someone who can listen in on the network could read the entries you look at. Over the cable nobody else can reach it.
- **Until you stop it,** the preview stays on, also when the window with the code is closed.

It was tried with Chrome on Android 17. An iPhone and other browsers were not tried.

## Layout

```
crates/studio-core   what Studio does, without a window and without Tauri; its tests need neither
src-tauri            the window: commands, the preview's address, permissions
ui                   the interface: React, TypeScript, Monaco
tests/window         a test that drives the real window, with a hostile dictionary
examples/weather     a small dictionary to try entries in JSON with; a test follows its README
examples/night-sky   the same for contents trees
```

The ODIX repository must be checked out beside this one, in a folder named `odix`.

## Build and test

Needs stable Rust (MSVC), Node 22 and WebView2, which Windows 11 has.

The finished `odix-studio.exe` is one file that needs nothing beside it, only WebView2. The Visual C++ runtime is built in (`.cargo/config.toml`).

```sh
npm --prefix ui install
npm --prefix ui run tauri dev                   # run it, with the interface reloading as you edit
npm --prefix ui run tauri build -- --no-bundle  # target/release/odix-studio.exe
cargo test -p studio-core                       # also writes ui/src/types.ts
cargo test -p odix-studio
node tests/texts.mjs                            # are the translations complete?
node tests/window/run.mjs target/release/odix-studio.exe
```

`tests/window/run.mjs` opens fifteen windows, six at a time, and Edge in the background, for about a minute; `PART=words`, `recovery`, `tabs`, `large`, `solution`, `library`, `contents`, `compare`, `bulk`, `shared`, `styles`, `json`, `publish`, `phone` or `languages` runs one part. `PART=manual` takes the pictures of the manual; the top of the file says how. It uses temporary folders and browser profiles of its own.
