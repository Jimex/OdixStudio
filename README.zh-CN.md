# ODIX Studio

[English](README.md) · 简体中文

> 本文是英文 [README.md](README.md) 的简体中文译本。两者如有出入，以英文版为准。

ODIX Studio 是 [ODIX 格式](https://github.com/Jimex/Odix)的桌面词典编辑器。它处理的是词典项目（`.odixproj`），项目格式的约定见 ODIX 仓库的 `docs/project-format.md`。目前只支持 Windows。

使用方法见[用户手册](docs/manual.zh-CN.md)，附有图片。[`examples/weather`](examples/weather/README.zh-CN.md) 是一部供试用的小型 JSON 词条词典，[`examples/night-sky`](examples/night-sky/README.zh-CN.md) 则带有目录树。程序界面有英文、简体中文和繁体中文，可以随时切换。

目前已有的功能：

- 新建、打开和导入项目。导入时可以把各词条共有的内容移入模板，也可以整理 HTML 的排版
- 解决方案（`.odixsln`）：同时打开多个项目，可以分组和自行排序；项目也可以单独打开
- 全部构建：依次构建解决方案中的各个项目，期间可以继续编辑
- 共享库（`.odixlib`）：供多个项目共用的样式表、字体等媒体文件，可以全部使用，也可以只用一部分
- 浏览和筛选词条；编辑词头、正文、状态和顺序，并有实时预览，预览中也能播放 Speex 音频
- 导入到已有项目：来源的新版本、另一部词典的全部或一部分，或 DictTango 导出的编辑内容。差异会并排显示，由您决定采用哪些
- 一次修改许多词条：在正文或词头中查找和替换、设置状态或删除；替换前会先列出将要改动的内容
- 找出各词条开头和结尾共有的样式、脚本和标签，并移入模板
- 重命名词头，同时修改指向它的链接和重定向
- 供浏览的目录树，可以用拖动或按键编排，词条中的链接可以指向其中的节点
- 重定向、共享模板、媒体来源和词典设置
- JSON 词条，字段由您自定：输入时即检查，也可按 JSON Schema 检查；显示方式由视图决定，视图可与词条一同编辑
- MDict 的编号样式，并显示每个样式有多少词条在使用；以及您自己的数据：一个 JSON 对象和若干完整的文件，构建时会放入词典
- 撤销和重做词条、重定向、目录树和移动过的标记，重启后仍然有效
- 可以随时恢复的快照；程序崩溃后可找回未保存的文本
- 项目检查，以及带进度显示、可以取消的构建
- 手机预览：通过 Wi-Fi 或 USB 数据线，在手机浏览器中边编辑边查看
- 发布：一次完成检查和构建，然后把成品文件放入您所选文件夹中一个带日期的新文件夹。可以压缩 HTML；媒体文件只在有变化时才重新打包，也可以不打包

## 手机预览

点击右上角的 **手机预览…** 会显示一个二维码。用手机扫描后，手机浏览器就会显示您正在编辑的词条，输入时也会随之更新。在手机上点击链接，会打开链接所指的词条；按浏览器的返回键，或者您再次修改内容，就会回到正在编辑的词条。

- **通过 Wi-Fi：** 手机必须与电脑在同一网络中。Windows 防火墙第一次会询问是否允许。如果手机上没有内容，原因通常是防火墙、不在同一网络，或者连接的是访客网络。
- **通过数据线：** 需要开启了 USB 调试的 Android 手机，并且电脑上有 `adb`。Studio 会显示需要运行的命令。
- **这不是 DictTango。** 页面带有 DictTango 的基本样式和它的第一种深色模式，但没有它的脚本、字体和您在其中的设置。要看准确的效果，请在 DictTango 中打开构建好的文件。
- **谁能看到：** 只有知道地址的人才能看到，而且每次启动预览时地址都会更换。通过 Wi-Fi 时连接没有加密，因此能够监听该网络的人可以读到您查看的词条。通过数据线时，其他人无法访问。
- **直到您停止为止，** 预览会一直开着，关闭显示二维码的窗口也不影响。

已在 Android 17 的 Chrome 上试用过。未在 iPhone 和其他浏览器上试用。

## 目录结构

```
crates/studio-core   Studio 的功能本身，不涉及窗口和 Tauri；其测试也不需要这两者
src-tauri            窗口：命令、预览的地址、权限
ui                   界面：React、TypeScript、Monaco
tests/window         操作真实窗口的测试，其中包含一部恶意词典
examples/weather     供试用 JSON 词条的小型词典；有一个测试按照其 README 的步骤进行
examples/night-sky   供试用目录树的小型词典，同样有测试
```

ODIX 仓库必须检出到本仓库旁边，文件夹名为 `odix`。

## 构建和测试

需要稳定版 Rust（MSVC）、Node 22 和 WebView2（Windows 11 自带）。

构建出的 `odix-studio.exe` 是单个文件，除 WebView2 外不需要其他文件。Visual C++ 运行库已包含在程序中（`.cargo/config.toml`）。

```sh
npm --prefix ui install
npm --prefix ui run tauri dev                   # 运行，修改界面代码后自动重新加载
npm --prefix ui run tauri build -- --no-bundle  # target/release/odix-studio.exe
cargo test -p studio-core                       # 同时生成 ui/src/types.ts
cargo test -p odix-studio
node tests/texts.mjs                            # 检查翻译是否完整
node tests/window/run.mjs target/release/odix-studio.exe
```

`tests/window/run.mjs` 会打开十五个窗口（每次六个），并在后台打开 Edge，约需一分钟；设置 `PART=words`、`recovery`、`tabs`、`large`、`solution`、`library`、`contents`、`compare`、`bulk`、`shared`、`styles`、`json`、`publish`、`phone` 或 `languages` 可以只运行其中一部分。`PART=manual` 用于截取手册中的图片，用法见该文件开头。测试使用自己的临时文件夹和浏览器配置。
