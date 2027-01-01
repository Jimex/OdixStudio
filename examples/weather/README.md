# Weather Words: an example with entries in JSON

English · [简体中文](README.zh-CN.md)

A made-up dictionary of five words to try [entries in JSON](../../docs/manual.md#entries-in-json) with. `source/` holds it as source text, which Studio imports into a project of your own. The files here stay as they are.

| File | What it is |
|---|---|
| `weather.txt` | The entries and redirects |
| `weather.meta.json` | The settings: that entries are JSON, and what some fields mean |
| `weather.views/` | The views, which make HTML of an entry, and `schema.json`, which says what an entry has to look like |
| `weather.templates/` | The link to the style sheet, in the page's head |
| `weather.css`, `lightning.svg` | The media |

## A walk through it

1. **Import.** Choose **Import…**, pick `source/weather.txt` and an empty folder, and press **Import**. The other files are found by their names.
2. **Look.** Click *rain* in the list. The editor shows its fields, and the preview the page that the views make of them. `0.50` stays `0.50`. Click *storm* in the preview to follow the link.
3. **Change the look of all entries.** On the **Templates** tab, open the view `sense.html` and write `<b>{{ example.en }}</b>` instead of `{{ example.en }}`. The preview follows as you type, with the entry chosen in the list. Press Ctrl+S. No entry was changed.
4. **Make a mistake.** Go back to the **Entry** tab and take out a comma. What is wrong stands above the text, and **Go there** puts the cursor at it. Undo it with Ctrl+Z.
5. **Let the schema help.** In an entry, start a new field with `"`. The editor proposes those that `schema.json` knows.
6. **Check.** On the **Check** tab, press **Check the project**. One entry doesn't fit the schema, on purpose: *drizzle* has the part of speech `nuon`. Click it, write `noun` and check again.
7. **Rename.** Open *thunder*, choose **Rename…** and call it *thunderbolt*. Three links and a redirect follow, also the words in the fields `see`: **Fields of the entries** in the settings says that they are headwords.
8. **Build.** Press **Build**, or **Publish…** to get the files for DictTango. Older versions of DictTango can't open a dictionary in JSON.

To do the same with commands, see the [examples of `odix-cli`](https://github.com/Jimex/Odix/tree/main/examples/cli/JsonProjects), which also bring a newer source and a reader's edits into a project.
