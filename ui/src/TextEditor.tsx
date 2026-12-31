// Monaco, with only the languages dictionaries use.
import {useEffect, useLayoutEffect, useRef} from 'react';
import * as monaco from 'monaco-editor/editor/editor.api.js';
import 'monaco-editor/features/register.all.js';
import 'monaco-editor/languages/definitions/css/register.js';
import 'monaco-editor/languages/definitions/html/register.js';
import 'monaco-editor/languages/definitions/javascript/register.js';
import 'monaco-editor/languages/definitions/markdown/register.js';
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker';
import {api} from './api';
import {t} from './i18n';

self.MonacoEnvironment = {getWorker: () => new EditorWorker()};

/** Longer texts are edited without colours, which would make typing slow. */
const PLAIN_ABOVE = 500_000;

const LANGUAGE: Record<string, string> = {html: 'html', 'html-compact': 'html', markdown: 'markdown', text: 'plaintext'};
const dark = matchMedia('(prefers-color-scheme: dark)');
/** The colours of `styles.css`; Monaco takes no variables. */
const theme = (name: string, base: 'vs' | 'vs-dark', c: Record<'back' | 'text' | 'quiet' | 'line' | 'at' | 'picked' | 'accent' | 'tag' | 'name' | 'value', string>) => {
  const both = (token: string, foreground: string) => ['', '.html'].map(l => ({token: token + l, foreground}));
  monaco.editor.defineTheme(name, {
    base,
    inherit: true,
    rules: [{token: '', foreground: c.text}, ...both('tag', c.tag), ...both('delimiter', c.tag), ...both('attribute.name', c.name), ...both('attribute.value', c.value), ...both('comment', c.quiet)],
    colors: {
      'editor.background': `#${c.back}`,
      'editor.foreground': `#${c.text}`,
      'editorGutter.background': `#${c.back}`,
      'editorLineNumber.foreground': `#${c.quiet}`,
      'editorLineNumber.activeForeground': `#${c.text}`,
      'editor.lineHighlightBackground': `#${c.at}`,
      'editor.lineHighlightBorder': '#00000000',
      'editor.selectionBackground': `#${c.accent}55`,
      'editor.inactiveSelectionBackground': `#${c.accent}33`,
      'editorWidget.background': `#${c.back}`,
      'editorWidget.border': `#${c.line}`,
      'focusBorder': `#${c.accent}`,
      'menu.background': `#${c.back}`,
      'menu.foreground': `#${c.text}`,
      'menu.border': `#${c.line}`,
      'menu.separatorBackground': `#${c.line}`,
      'menu.selectionBackground': `#${c.picked}`,
      'menu.selectionForeground': `#${c.text}`,
    },
  });
};
theme('light', 'vs', {back: 'fcfdfe', text: '1b232c', quiet: '53606d', line: 'd3dbe4', at: 'd9e7f499', picked: 'd9e7f4', accent: '1d5c94', tag: '8c2f55', name: '7a4b00', value: '1d6640'});
theme('dark', 'vs-dark', {back: '20272f', text: 'e3e8ed', quiet: 'a3aeb9', line: '333d48', at: '29425b99', picked: '29425b', accent: '7db6e8', tag: 'f0a3b5', name: 'e6c07b', value: '9bd0a5'});
const followTheme = () => monaco.editor.setTheme(dark.matches ? 'dark' : 'light');
followTheme();
dark.addEventListener('change', followTheme);

const LOOK = {guides: {indentation: false}, bracketPairColorization: {enabled: false}, fontFamily: "'Cascadia Code', Consolas, monospace", fontSize: 13, lineHeight: 22};

/** Monaco's menus are in a shadow tree beside the editor. They get its colours only from what is around
 *  both, so that has to have the class Monaco gives them to. */
const HOST = 'monaco monaco-component';

/** Lays the HTML out in lines, as an import does, in one step that can be undone. */
async function format(e: monaco.editor.ICodeEditor) {
  const model = e.getModel()!;
  const [text, version] = [model.getValue(monaco.editor.EndOfLinePreference.LF), model.getVersionId()];
  const laidOut = await api.formatHtml(text);
  // Something was typed or another entry opened meanwhile.
  if (laidOut === text || e.getModel() !== model || model.getVersionId() !== version) return;
  // Only white space changes, so the cursor stays behind the same character.
  const at = model.getValueInRange(monaco.Range.fromPositions({lineNumber: 1, column: 1}, e.getPosition()!));
  let left = at.replace(/[ \t\r\n\f]/g, '').length;
  let to = 0;
  for (; left > 0 && to < laidOut.length; to++) if (!/[ \t\r\n\f]/.test(laidOut[to])) left--;
  const before = laidOut.slice(0, to).split('\n');
  const cursor = {lineNumber: before.length, column: before[before.length - 1].length + 1};
  e.pushUndoStop();
  e.executeEdits('format', [{range: model.getFullModelRange(), text: laidOut}], [monaco.Selection.fromPositions(cursor)]);
  e.pushUndoStop();
  e.revealPositionInCenterIfOutsideViewport(cursor);
}

/** A text to edit. A new object replaces what is in the editor, together with its undo steps. */
export interface Doc {
  text: string;
}

/** Two texts side by side, to look at. */
export function TextDiff({mine, theirs}: {mine: string; theirs: string}) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneDiffEditor>(null);
  useLayoutEffect(() => {
    const e = monaco.editor.createDiffEditor(host.current!, {
      automaticLayout: true,
      readOnly: true,
      renderSideBySide: true,
      useInlineViewWhenSpaceIsLimited: false,
      ignoreTrimWhitespace: false,
      renderOverviewRuler: false,
      renderMarginRevertIcon: false,
      wordWrap: 'on',
      diffWordWrap: 'on',
      minimap: {enabled: false},
      ...LOOK,
      scrollBeyondLastLine: false,
      lineNumbersMinChars: 3,
      unicodeHighlight: {ambiguousCharacters: false, invisibleCharacters: true},
      fixedOverflowWidgets: true,
    });
    editor.current = e;
    return () => {
      const m = e.getModel();
      e.dispose();
      m?.original.dispose();
      m?.modified.dispose();
    };
  }, []);
  useLayoutEffect(() => {
    const e = editor.current!;
    const old = e.getModel();
    const model = (text: string) => monaco.editor.createModel(text, text.length > PLAIN_ABOVE ? 'plaintext' : 'html');
    e.setModel({original: model(mine), modified: model(theirs)});
    e.revealFirstDiff();
    old?.original.dispose();
    old?.modified.dispose();
  }, [mine, theirs]);
  return <div className={HOST} ref={host} />;
}

/** `onChange` says which text was changed: one that is about to be replaced still takes a key. */
export function TextEditor({doc, content, readOnly, onChange}: {doc: Doc; content: string; readOnly: boolean; onChange: (text: string, doc: Doc) => void}) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor>(null);
  const isHtml = useRef<monaco.editor.IContextKey<boolean>>(null);
  const change = useRef(onChange);
  change.current = onChange;

  useLayoutEffect(() => {
    const e = monaco.editor.create(host.current!, {
      model: null,
      padding: {top: 10},
      renderLineHighlight: 'all',
      overviewRulerBorder: false,
      hideCursorInOverviewRuler: true,
      automaticLayout: true,
      wordWrap: 'on',
      minimap: {enabled: false},
      ...LOOK,
      scrollBeyondLastLine: false,
      lineNumbersMinChars: 3,
      // Phonetic letters look like others by nature; invisible characters are worth a warning.
      unicodeHighlight: {ambiguousCharacters: false, invisibleCharacters: true},
      unusualLineTerminators: 'off',
      wordBasedSuggestions: 'off',
      fixedOverflowWidgets: true,
    });
    editor.current = e;
    isHtml.current = e.createContextKey('odixHtml', false);
    e.addAction({
      id: 'odix.format',
      label: t('Format HTML'),
      precondition: 'odixHtml && !editorReadonly',
      keybindings: [monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.KeyF],
      contextMenuGroupId: '1_modification',
      run: format,
    });
    return () => {
      e.getModel()?.dispose();
      e.dispose();
    };
  }, []);

  useLayoutEffect(() => {
    const e = editor.current!;
    const old = e.getModel();
    const model = monaco.editor.createModel(doc.text, doc.text.length > PLAIN_ABOVE ? 'plaintext' : LANGUAGE[content]);
    e.setModel(model);
    old?.dispose();
    // In compact HTML a marker may stand for a `<pre>`.
    isHtml.current!.set(content === 'html');
    // Monaco gives all lines the same ending and drops a byte-order mark. That alone is no edit:
    // an entry that was only looked at must stay as it is, byte for byte.
    const loaded = model.getValue();
    const listener = model.onDidChangeContent(() => {
      const text = model.getValue();
      change.current(text === loaded ? doc.text : text, doc);
    });
    return () => listener.dispose();
  }, [doc, content]);

  useEffect(() => editor.current!.updateOptions({readOnly}), [readOnly]);
  return <div className={HOST} ref={host} />;
}
