# Night Sky: an example with a contents tree

English · [简体中文](README.zh-CN.md)

A made-up dictionary of a few words to try [contents trees](../../docs/manual.md#contents-trees) with. `source/` holds it as source text, which Studio imports into a project of your own. The files here stay as they are. Two nodes and two links are wrong, on purpose.

| File | What it is |
|---|---|
| `sky.txt` | The entries and a redirect |
| `sky.toc.json` | The contents tree, found by its name ([the format](https://github.com/Jimex/Odix/blob/main/docs/toc-input.md)) |
| `sky.css` | The style sheet |

## A walk through it

1. **Import.** Choose **Import…**, pick `source/sky.txt` and an empty folder, and press **Import**. The message names the tree, and a node that leads to a word nothing has.
2. **Look.** Open the **Contents** tab and press **Open all**. Double-click *Its phases*: the entry *Moon* opens, and the preview scrolls to that part.
3. **Repair a node.** Back on the **Contents** tab, *Shooting stars* is marked **leads nowhere**. Click it, write `meteor` under **Leads to** and press **Save node**.
4. **Choose between two entries.** Click *star*. The dictionary has two entries with this headword, and the node opens the one about famous people. Choose **2 of 2** under **Which entry** and press **Save node**.
5. **Add an entry.** Click *telescope* in the list at the left. On the **Contents** tab, click *star* and press **Add “telescope”**. The new node stands below *star*.
6. **Move a node.** Drag *Moon* to the line between *Sun* and *Mercury*. *Its phases* goes with it. **Undo** takes it back.
7. **Check.** On the **Check** tab, press **Check the project**. Two links name contents nodes that don't exist: `toc://planets` and `toc://first-steps`.
8. **Correct a link.** Click `toc://planets` to open *Mars*. The node is called `solar-system`, so write `toc://solar-system` in the entry and save it. A click on the link in the preview now shows the node in its tree, because it is a heading.
9. **Make a second tree.** On the **Contents** tab, press **New tree**, call it *Tonight* and press **Add tree**. Then press **New node**, with the title *Without a telescope* and `first-steps` under **Name for links**, and press **Add node**. That was the other missing name. Check again: no problems.
10. **Rename.** Open *telescope*, choose **Rename…** and call it *spyglass*. Its node shows the new word.
11. **Build.** Press **Build**, or **Publish…** to get the files for DictTango, which shows the trees in Reading Mode.

**Export trees…** writes the trees to a file, and **Import trees…** puts those of a file in the place of all that are there.

To do the same with commands, see the [examples of `odix-cli`](https://github.com/Jimex/Odix/tree/main/examples/cli/ContentsTrees).
