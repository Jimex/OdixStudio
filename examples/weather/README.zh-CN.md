# Weather Words：JSON 词条示例

[English](README.md) · 简体中文

一部虚构的小词典，共五个词，用来试用 [JSON 词条](../../docs/manual.zh-CN.md#json-词条)。`source/` 中是它的源文本，Studio 会把它导入到您自己的项目中，这里的文件保持不变。

| 文件 | 内容 |
|---|---|
| `weather.txt` | 词条和重定向 |
| `weather.meta.json` | 设置：词条为 JSON，以及某些字段的含义 |
| `weather.views/` | 把词条转换为 HTML 的视图，以及规定词条结构的 `schema.json` |
| `weather.templates/` | 页面头部中指向样式表的链接 |
| `weather.css`、`lightning.svg` | 媒体文件 |

## 逐步试用

1. **导入。** 点击 **导入…**，选择 `source/weather.txt` 和一个空文件夹，然后点击 **导入**。其他文件会按名称自动找到。
2. **查看。** 点击列表中的 *rain*。编辑器显示它的字段，预览显示视图由此生成的页面。`0.50` 仍然是 `0.50`。点击预览中的 *storm* 可打开链接。
3. **改变所有词条的外观。** 在 **模板** 标签页中打开视图 `sense.html`，把 `{{ example.en }}` 改为 `<b>{{ example.en }}</b>`。预览会随着输入更新，显示的是列表中选中的词条。按 Ctrl+S 保存。词条本身没有任何改动。
4. **故意出错。** 回到 **词条** 标签页，删掉一个逗号。错误会显示在正文上方，点击 **转到该处** 可把光标移到出错的位置。按 Ctrl+Z 撤销。
5. **使用 Schema 的提示。** 在词条中输入 `"` 开始一个新字段，编辑器会列出 `schema.json` 中规定的字段。
6. **检查。** 在 **检查** 标签页中点击 **检查项目**。有一个词条故意不符合 Schema：*drizzle* 的词性写成了 `nuon`。点击它，改为 `noun`，然后再检查一次。
7. **重命名。** 打开 *thunder*，点击 **重命名…**，改为 *thunderbolt*。三个链接和一个重定向会随之修改，包括 `see` 字段中的词，因为设置中的 **词条的字段** 说明它们是词头。
8. **构建。** 点击 **构建**，或者点击 **发布…** 得到供 DictTango 使用的文件。较早版本的 DictTango 无法打开 JSON 词典。

如果想用命令完成同样的操作，请参阅 [`odix-cli` 的示例](https://github.com/Jimex/Odix/tree/main/examples/cli/JsonProjects)（英文）。其中还演示了如何把较新的源文本和读者的编辑内容导入项目。
