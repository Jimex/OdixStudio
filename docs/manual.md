# ODIX Studio user manual

English · [简体中文](manual.zh-CN.md)

ODIX Studio is a Windows program for making and editing dictionaries. You can start an empty dictionary, or import one from MDict (an MDX file or its source text), edit it with a live preview, and build an `.odix` file from it for DictTango and other readers of the [ODIX format](https://github.com/Jimex/Odix).

The dictionary in the pictures is made up.

- [Getting started](#getting-started)
- [A first dictionary in five steps](#a-first-dictionary-in-five-steps)
- [The window](#the-window)
- [Entries](#entries)
- [Redirects](#redirects)
- [Contents trees](#contents-trees)
- [Find and replace](#find-and-replace)
- [Templates](#templates)
- [Entries in JSON](#entries-in-json)
- [Media](#media)
- [Settings](#settings)
- [Check, build and publish](#check-build-and-publish)
- [Importing into a project](#importing-into-a-project)
- [Undo, snapshots and recovery](#undo-snapshots-and-recovery)
- [Solutions](#solutions)
- [Shared libraries](#shared-libraries)
- [The preview on a phone](#the-preview-on-a-phone)
- [Keys](#keys)
- [The project folder](#the-project-folder)
- [Questions and problems](#questions-and-problems)

## Getting started

ODIX Studio is one file, `odix-studio.exe`, and needs no installation. Get it from the [releases page](https://github.com/Jimex/OdixStudio/releases), put it where you like and start it.

- **Windows, 64-bit.** It uses Microsoft's WebView2, which Windows 11 has. On a computer without it, install the WebView2 Runtime from Microsoft first.
- **Windows may warn you** when you start it for the first time, because the program isn't signed. If you downloaded it from the page above, choose **More info**, then **Run anyway**.
- **The interface** is in English, Simplified Chinese (简体中文) or Traditional Chinese (繁體中文). At first it follows the language of Windows. You can change it at the top right of the first page, or with **Language…** in the **File** menu. Studio remembers your choice, and saves what you are editing before it changes. Your dictionaries stay as they are.
- **Light or dark** follows the setting of Windows.

![The first page](images/welcome.png)

The first page offers:

| Button | What it does |
|---|---|
| **New project…** | Starts an empty dictionary |
| **Open…** | Opens a project (`.odixproj`) or a Solution (`.odixsln`) |
| **Import…** | Makes a new project from an MDX file or its source text |
| **New Solution…** | Makes a Solution, which holds several projects |

Projects you had open before are listed there under **Recent**. Once something is open, the same commands are in the **File** menu.

## A first dictionary in five steps

1. **Import.** Choose **Import…** and pick an `.mdx` file, or one or more `.txt` files with MDict source text. Without a source, choose **New project…** and give the dictionary a title and an empty folder.
2. **Choose the options** (see below) and press **Import**. The message afterwards says how many entries and redirects there are.
3. **Edit.** Click an entry in the list and type. The preview beside the text follows.
4. **Check.** On the **Check** tab, press **Check the project**, and click a line to go to what is wrong.
5. **Publish.** Choose **Publish…** and a folder. You get a dated folder with the `.odix` file, and a `.res.zip` file if the dictionary has media. Copy both to the same folder on the phone, among DictTango's dictionaries.

![Importing a dictionary](images/import.png)

The options of an import:

- **Detect shared content** moves styles, scripts and HTML that all entries begin or end with into the [templates](#templates). Leave it on unless you want every entry exactly as it was.
- **Keep anchors in redirects** is for redirects such as `@@@LINK=word#part`, which lead to a part of the entry. Without it, they lead to the start of the entry. A `#` that belongs to a headword, as in *C#*, is never taken for an anchor. Newer versions of the same source are treated as you chose here.
- **Format the HTML** puts blocks on lines of their own, so that entries are easier to read. The pages look the same, unless a style sheet makes blocks flow like text.
- **Write out MDict's numbered styles in every entry** is only for dictionaries in MDict's compact HTML. Without it, you edit [the styles](#numbered-styles) in one place.

The original files are only read, never changed. Media are taken from `.mdd` files with the same name, and from style sheets, scripts, fonts and pictures in the same folder as the source.

MDict source text looks like this. `@@@LINK=` makes a redirect:

```
cat
<h2>cat</h2><p>A small animal with soft fur.</p>
</>
kitty
@@@LINK=cat
</>
```

## The window

![An entry in the editor](images/entry.png)

- **At the top** are the commands: save, undo and redo, **New entry**, **Delete entry**, the build profile, **Build**, **Publish…**, **Snapshots…**, **Import into project…** and **Phone…**.
- **At the left** is the list of entries with its filter. With a [Solution](#solutions) open, its projects are left of that.
- **The tabs** are **Entry**, **Redirects**, **Contents**, **Replace**, **Templates**, **Media**, **Settings** and **Check**. **Comparison** and **Shared parts** appear when they are used. A dot on a tab means that something on it isn't saved.
- **At the bottom** are the progress and the result of long jobs. You can go on editing while a build runs, or cancel it.

## Entries

### Finding an entry

Type into **Filter headwords** (Ctrl+P). The first list below it says how headwords must match:

| Choice | Shows headwords that |
|---|---|
| **Starts with** | begin with the text (the usual choice) |
| **Contains** | have it anywhere |
| **Ends with** | end with it |
| **Exact** | are just this word |
| **Regex** | fit a regular expression. `^` and `$` are the start and end of the headword. |

Upper and lower case and accents count as in the dictionary's [settings](#looking-words-up), except with **Regex**, which looks at headwords as they are written. The second list filters by status.

### Editing

Click an entry to open it. Edit its text in the middle; the preview at the right shows the page as you type, with templates and media. Click a link there to open the entry it leads to, and a sound to play it. If the link or redirect leads to a part of the entry, the preview scrolls there.

- **Saving:** an entry is saved when you open another one, before a build, when you close the window, or with Ctrl+S. **Revert** goes back to the saved text.
- **New entry** (Ctrl+N) asks for a headword. Several entries may have the same one. They are shown on one page, and the arrows beside “1 of 2” change their order.
- **Status:** **Draft**, **Review** and **Done** are for your own overview. They are never built into the dictionary.
- **Format HTML** (Shift+Alt+F, or the editor's context menu) lays the text out on lines.
- **Links to entries** are written `<a href="entry://cat">cat</a>`, and **media** `<img src="res://img/cat.png">`, with the path the file has in its media source.

### Several entries at once

![Several entries selected](images/selected.png)

Select entries with Shift+click, Ctrl+click or Ctrl+A. Below the list you can then use **Set status** and **Replace…**, and the button at the top becomes **Delete 4 entries**.

### Renaming

![Renaming a headword](images/rename.png)

**Rename…** changes a headword together with the links and redirects that lead to it. The window first says how many there are. If other entries or a redirect have the headword too, the links are left alone unless you tick the option.

You can also type into the headword field itself. That changes only this entry. Studio then offers to change the links as well, or to leave them.

## Redirects

![Redirects](images/redirects.png)

A redirect leads from one word to an entry: whoever looks up *kitty* gets *cat*. Enter the **Key** and what it **Leads to**, and press **Add redirect**. Click a redirect in the list to change or delete it.

- If several entries have the target headword, all of them are shown. To lead to one of them only, open it in the editor and tick **Only the entry “…” that is open in the editor**.
- **Anchor** leads to a part of the entry: enter the `id` of an element in the entry's HTML, such as `noun` for `<div id="noun">`. The list shows it as **#noun**. Leave it empty to lead to the start. If the entry has no such element, it opens at its start; the [check](#check) can list these redirects. **Show entry** opens the entry and scrolls the preview to that part.
- In the picture, *kitten* leads to the part of *cat* about young cats.
- **leads nowhere** marks a redirect whose target no entry has. A build leaves it out.

## Contents trees

![Contents trees](images/contents.png)

A contents tree lets readers browse a dictionary: chapters, topics or an appendix. DictTango shows it in Reading Mode. A dictionary can have several trees, each with its own title.

To make one, press **New tree** and give it a title. Then press **New node** for each line of the tree:

- **Leads to** is the word whose entry the node opens: a headword or the key of a redirect. Leave it empty for a heading, which only holds other nodes. If several entries have the headword, choose one under **Which entry** once the node is added.
- **Title** is what readers see. Leave it empty to show the headword.
- **Anchor** leads to a part of the entry, as for [redirects](#redirects).
- **Name for links** is for links in your entries: with the name `home`, `<a href="toc://home">` leads to this node.
- **Readers show it open at first** shows at once what is below the node.

The list beside **Add node** says where the new node goes. The form then stays ready for the next one. **Add “…”** adds the entry that is open in the editor with one click.

Click a node to change it. Double-click it, or press Enter, to open its entry. To move a node with everything below it, drag it: onto a node to put it below that one, or between two nodes, where a line shows the place. The arrow buttons do the same, and so do the keys:

| Key | |
|---|---|
| → and ← | Open or close a node, or go to the first node below it or the one above it |
| Alt+↑ and Alt+↓ | Move the node up or down |
| Alt+→ and Alt+← | Move the node in, below the one before it, or out again |
| Delete | Delete the node with everything below it |

- With the filter you see the nodes that match, and where they are. Nodes can't be moved while you filter.
- A node stays with its entry when the entry is renamed. **leads nowhere** marks a word that nothing has, and **a deleted entry** a node whose entry was deleted. A build makes headings of both.
- **Import trees…** takes the trees of a file in place of all that are here: a `.toc.json` file, [described here](https://github.com/Jimex/Odix/blob/main/docs/toc-input.md), or the `.ncx` file of an e-book. **Export trees…** writes a `.toc.json` file.
- When you import a dictionary, the trees that come with it are imported too, such as `animals.toc.json` beside `animals.txt`. Importing into a project that is already there leaves its trees as they are.

To try it, import the small [example dictionary](../examples/night-sky), whose page leads you through the steps.

## Find and replace

![Find and replace](images/replace.png)

The **Replace** tab (Ctrl+Shift+H) changes many entries in one step.

1. Enter what to find and what to replace it with. Choose **In texts** or **In headwords**, and which entries: all, those the list shows, or those selected.
2. Press **Find**. Nothing changes yet. Each entry shows its text as it is now and as it would be then.
3. Take entries out with **Leave out**, or back in with **Take in**.
4. Press the button at the right, such as **Replace 4 in 4 entries**. **Undo** takes the whole step back.

With **Regular expression**, `$1` in the replacement stands for the first group. In headwords, you can have the links and redirects follow, as with **Rename…**.

## Templates

![Templates](images/templates.png)

Templates hold the HTML that entries share, so it is stored and edited once. There are five, in the order they have on a page:

| Template | For |
|---|---|
| **In the page's head: styles and scripts** | style sheets and scripts, once per page |
| **Before all entries of a page** | once, above the first entry |
| **Before each entry** | above every entry |
| **After each entry** | below every entry |
| **After all entries of a page** | once, below the last entry. DictTango doesn't show it yet. |

The two for each entry can use `{{headword}}`, `{{entry_id}}`, `{{anchor}}` and `{{dict_title}}`, which a page fills in. The others can only use `{{dict_title}}`. Templates are saved with Ctrl+S.

### Finding shared parts

![Shared parts](images/shared.png)

**Find shared parts…** looks for styles, scripts and HTML that entries have in common at their start and end, and shows how many entries have each. Tick what you want to move, choose the template, and look at the result under **Text**, **Preview** and **New templates**. Then press **Move … into the templates**.

- A part that some entries lack would show in those too, because a template is around every entry. That is why it has to be allowed with **Also for the … entries without it**. **Show them** lists these entries.
- **Undo** puts everything back. A snapshot is made before the move as well.

This is for dictionaries written in HTML.

## Entries in JSON

An entry can be written as fields instead of HTML:

```json
{
  "senses": [
    {"text": "a small insect", "see": ["bee"]}
  ]
}
```

You choose the fields. **Views** make HTML of them, so the look of all entries is changed in one place, and the entries stay as they are. The built dictionary holds the JSON and the views; older versions of DictTango can't open it.

To try it, import the small [example dictionary](../examples/weather), whose page leads you through the steps.

To start your own, choose **JSON** under **Entries are written in** in the settings, or import source text with its `.meta.json` and `.views` beside it. Then write the view of every entry, `entry.html`, on the **Templates** tab. Without it nothing can be built, and the preview lists the fields.

```html
{% for sense in entry.senses %}
<p>{{ sense.text }}
  {% for word in sense.see|default([]) %}<a href="{{ word|entry_link }}">{{ word }}</a>{% endfor %}
</p>
{% endfor %}
```

- **Typing:** the preview shows the entry and the view as you type, and the template syntax in a view has colours of its own. What is wrong stands above the text, with its line; **Go there** puts the cursor at it. An entry that isn't right yet can be saved, but a build stops at it.
- **Format JSON** (Shift+Alt+F, or the editor's context menu) lays the text out on lines. Numbers, letters and the order of the fields stay as you wrote them.
- **New view…** makes another view, which the others put in with `{% include "sense.html" %}`. **Delete view** removes one and makes a snapshot first. Views are files, like the templates: Undo doesn't cover them, but snapshots do.
- **`schema.json`** can hold a [JSON Schema](https://json-schema.org), which says what entries have to look like. The editor then proposes the fields and underlines what doesn't fit, and the [check](#check) lists the entries. They can be built all the same.
- **Fields of the entries** in the settings says what some fields mean, each with a pointer such as `/senses/*/see/*`. **Headwords** are words of this dictionary: the check looks for their entries, and [renaming](#renaming) changes them. **HTML** is text with tags, which a view puts out with `{{ sense.text|markup }}`. **Not searched** is left out of full-text search.
- **Find and replace** works on the JSON as you see it. An entry that would no longer be JSON is left out.
- **Not for JSON:** finding shared parts, numbered styles and minifying.

All the rules of views are in the [format specification](https://github.com/Jimex/Odix/blob/main/docs/spec.md#json).

## Media

![Media](images/media.png)

Media are style sheets, pictures, sounds, fonts and scripts. They come from one or more sources:

- **Add files…** copies files into the project's own `resources` folder.
- **Add folder…** and **Add ZIP or MDD…** add whole collections. A folder outside the project and any MDD file are packed into a new ZIP in the project.
- **Add library…** uses a [shared library](#shared-libraries).

If two sources have a file with the same path, the first one counts, and the other is marked **not used**. The arrows change the order. **Remove from project** takes a source out but leaves its files on the disk. **Look again** reads the folders again after you changed files in another program.

## Settings

![Settings](images/settings.png)

Press **Save settings** (or Ctrl+S) after changing something. **Revert** goes back.

### Dictionary

Title, description (HTML), languages, author and licence are shown by readers. **Entries are written in** says how the texts are read: HTML, HTML with MDict's numbered styles, Markdown, [JSON](#entries-in-json), or plain text. Changing it doesn't convert the texts.

### Numbered styles

Only for dictionaries in MDict's compact HTML. An entry contains markers such as `` `1` `` there, and the text after a marker comes between the two pieces of HTML of that style. You can change, add and remove styles, and see how many entries use each. A style that is used can't be removed, and changing one asks first, because it changes how all those entries look.

### Looking words up

- **Upper and lower case:** **No difference** suits most dictionaries. There is a choice for Turkish and Azeri, and one that makes *May* and *may* different words.
- **Accents:** if they are left out, *cafe* finds *café*.
- **Characters to leave out:** with `-`, *e-mail* and *email* are the same word.

### Builds

**Name of the files** is the name of the `.odix` file. There are two build profiles:

| Profile | Compression | Full-text search | Check of the finished file | For |
|---|---|---|---|---|
| **draft** | 3 | no | no | quick tries |
| **release** | 19 | yes | yes | publishing |

You can change what each does. Compression goes from 1 (fast) to 22 (small).

### Your own data

![Your own data](images/own-data.png)

This is for people who write an app of their own for a dictionary. **Your own properties** is a small JSON object, and **Your own files** are whole files that a build puts into the dictionary. Other readers ignore both. Changes to the files are made at once, and undo and snapshots don't cover them.

## Check, build and publish

### Check

![The check](images/check.png)

**Check the project** looks for redirects that lead nowhere or in a circle, [contents nodes](#contents-trees) and links to them that lead nowhere, media that are missing, problems with libraries, control characters in texts, headwords nobody can look up, and mistakes in [entries in JSON](#entries-in-json) and their views. Links to words without an entry are only mentioned, because many dictionaries have them. Click a line to go to the place.

Tick **Look for missing anchors** to also find redirects and contents nodes whose anchor isn't in the entry. It is off at first, because it takes longer when there are many of them. They are only mentioned, because a script may add the element. Publishing doesn't look for them.

### Build

**Build** (Ctrl+Shift+B) makes the dictionary with the profile chosen beside it. The result is in `build\<profile>\<number>` in the project folder, and the bar at the bottom shows the path. Use it to try the dictionary out; to give it to others, publish it.

### Publish

![Publishing](images/publish.png)

**Publish…** checks and builds the dictionary, then copies the finished files into a new folder with today's date, in the folder you choose. Earlier publications stay. The folder must be outside the project.

- **Pack the media:** media that haven't changed aren't packed again. Without this, only the `.odix` file is published, and readers go on using the `.res.zip` they have.
- **Minify the HTML** leaves out white space and comments that don't show. Edits that readers made in DictTango are tied to the exact text, so choose this once and stay with it. Changing it later separates their edits from the entries.

![Problems before publishing](images/publish-problems.png)

If the check finds problems, nothing is published yet. Choose **Show the problems**, **Publish anyway** or **Don't publish**.

## Importing into a project

**Import into project…** brings something into the project that is open:

- **a newer version** of the MDX file or source text it was made from
- **another dictionary**, all or a part of it: `.mdx`, `.txt` or `.odix`
- **edits exported by DictTango** (`.jsonl`), or an `.odix` file built from this project and edited elsewhere

Studio asks what the file is, then compares. Nothing changes yet.

![What is being imported](images/source.png)

![Comparison: overview](images/compare.png)

The groups at the left:

| Group | Meaning | Chosen at first |
|---|---|---|
| **Conflicts** | You and the source both changed it, or it can't be told who did | yours stays |
| **Changed in the source** | You didn't change it | the source's text |
| **New** | The project has no such headword | added |
| **New, headword exists** | A further entry for a headword you have | added from another dictionary, otherwise left out |
| **Changed only here** | The source didn't change it | yours stays |
| **Deleted or left out here** | You deleted it, or left it out before | stays deleted |
| **Gone from the source** | The new version doesn't have it any more | yours stays |
| **The same** | Nothing to do | |

![Comparison: a conflict](images/conflict.png)

Click an entry to see both texts, and choose **Keep mine**, **Take the source's** or **Keep both**. You can also select many entries and choose for all of them at once. The button at the top right says what will happen, such as **Import: 1 changed, 1 new, 0 deleted**. Press it to import, or **Give up** to leave the project as it is. **Undo** takes an import back as one step.

Under **Afterwards** you can have the entries that get a text from the source marked as **Review**, to go through them later.

## Undo, snapshots and recovery

**Undo and Redo** at the top cover entries, redirects, contents trees, imports and parts moved into the templates, also after Studio was closed. While you type in the editor, Ctrl+Z and Ctrl+Y undo the typing. They don't cover what you change on the **Templates**, **Media** and **Settings** tabs. For templates and settings, a snapshot helps.

![Snapshots](images/snapshots.png)

**Snapshots…** holds earlier states of the project. Studio makes them by itself when a project is opened and every half hour while it is being changed. It keeps the newest three and the last one of each of five days. **Make a snapshot now** makes one that stays until you delete it, which is a good idea before large changes. **Keep** does the same for one that is there.

**Go back** restores entries, redirects, contents trees, templates, views and settings, and first makes a snapshot of the present state. Media files and your own files aren't in snapshots.

**After a crash** Studio offers the texts that weren't saved: **Bring back** or **Discard**. If a project is damaged, it offers to put a snapshot in its place.

Snapshots are in the project folder, so they don't help if the disk fails. Copy the folder somewhere else now and then.

## Solutions

![A Solution](images/solution.png)

A Solution (`.odixsln`) is a list of projects you work on together. It is optional, and a project can be in several Solutions. The project you have open goes into a new Solution by itself.

- **Add** projects and libraries that exist with **+** above the list. A project you make or import while the Solution is open goes into it when **Add it to the Solution “…”** is ticked.
- **Arrange** them by dragging, with Alt+Up and Alt+Down, or with **Move to group…** in the context menu. **New group…** is beside the **+**.
- **Remove from Solution** only takes a project off the list. Its files are never deleted.
- **Locate…** finds a project again after its folder was moved.

### Build All

![Build All](images/build-all.png)

**Build All** builds the projects one after another, while you go on editing. The button beside it opens the settings: the profile, whether to stop at the first project that can't be built, and which projects to build. In the picture one project failed because it has no entries yet.

## Shared libraries

![A shared library](images/library.png)

A shared library (`.odixlib`) holds media that several dictionaries use, such as a style sheet and fonts. Change a file there, and every dictionary gets it with its next build.

1. With a Solution open, choose **+**, then **New library…**, and give it a name and a folder.
2. Click the library and use **Add files…**.
3. In a project, choose **Add library…** on the **Media** tab. **Choose files…** takes only some of the files.

**Make own copy** copies the files into the project, so that later changes to the library no longer reach it. Before you give a project to somebody else, use this, or send the library along.

## The preview on a phone

![The preview on a phone](images/phone.png)

**Phone…** at the top right shows the entry you are editing in a phone's browser, also while you type. Choose how the phone is connected, press **Start**, and scan the code.

- **Over Wi-Fi** the phone must be in the same network. Windows may ask whether Studio may be reached from it; allow this. The connection isn't encrypted, so someone who can listen in on the network could read the entries you look at.
- **Over a USB cable** you need Android with USB debugging, and `adb` on the computer. Studio shows the command to run.
- **It isn't DictTango.** For the exact look, open the built files there.
- **It stays on** when you close the window with the code. End it with **Stop the preview on the phone**.

It was tried with Chrome on Android. An iPhone and other browsers were not tried.

## Keys

| Key | What it does |
|---|---|
| Ctrl+S | Save |
| Ctrl+N | New entry |
| Ctrl+P | Filter the entries |
| Ctrl+Shift+B | Build |
| Ctrl+Shift+H | Find and replace |
| Shift+Alt+F | Format the HTML or JSON of the entry |
| Ctrl+Z, Ctrl+Y | Undo and redo typing in the editor |
| ↓ in the filter | Go to the list |
| ↑ ↓, Page Up, Page Down, Home, End | Move in a list |
| Shift+click, Ctrl+click, Ctrl+A | Select several entries |
| Alt+↑, Alt+↓ | Move a project in the Solution |
| ← → | Fold and unfold a group in the Solution |

## The project folder

A project is an ordinary folder. To copy, move or back it up, close it and take the whole folder.

```
animals project\
  animals.odixproj     the project; open this one
  data\project.db      entries, redirects, contents trees and their history
  templates\           the five templates
  views\               the views, if the entries are in JSON
  resources\           media files
  packages\            imported media, packed
  user\                your own files
  backups\             snapshots
  build\               built dictionaries
```

`build` can always be deleted, and `backups` too if you don't need the snapshots.

## Questions and problems

**“Another window or program has this project open.”** You can read the project here, but not change it. Close it in the other window.

**A picture or style is missing in the preview.** Check that the file is on the **Media** tab, and that the path is right: `res://img/cat.png` for the file `cat.png` in the folder `img`.

**The build left out redirects.** Their target has no entry. The **Check** tab lists them.

**A build says “no entries”.** The project is still empty. A dictionary needs at least one entry.

**The phone doesn't connect.** Usually Windows Firewall keeps it out, or the phone is in another network or in a guest network. A cable avoids all of this.

**The `.res.zip` isn't found.** It has to be in the same folder as the `.odix` file and keep its name.

**Can I turn an `.odix` file into a project?** Not directly. Export it as source text with `odix-cli export` from the [ODIX repository](https://github.com/Jimex/Odix), and import that. Into a project that exists, an `.odix` file can be imported as it is.

**Something doesn't work.** Please report it on the [issues page](https://github.com/Jimex/OdixStudio/issues), with what you did and what Studio said.
