// Monaco, with only the languages dictionaries use.
import {useEffect, useLayoutEffect, useRef} from 'react';
import * as monaco from 'monaco-editor/editor/editor.api.js';
import 'monaco-editor/features/register.all.js';
import 'monaco-editor/languages/definitions/css/register.js';
import 'monaco-editor/languages/definitions/html/register.js';
import 'monaco-editor/languages/definitions/javascript/register.js';
import 'monaco-editor/languages/definitions/markdown/register.js';
import {jsonDefaults} from 'monaco-editor/languages/features/json/register.js';
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker';
import JsonWorker from 'monaco-editor/language/json/json.worker.js?worker';
import {api} from './api';
import {t} from './i18n';
import {VIEW} from './viewLanguage';

self.MonacoEnvironment = {getWorker: (_, label) => (label === 'json' ? new JsonWorker() : new EditorWorker())};

// Laying out is ours: Monaco's own would be a second command for it.
jsonDefaults.setModeConfiguration({...jsonDefaults.modeConfiguration, documentFormattingEdits: false, documentRangeFormattingEdits: false});
/** What the entries of a project have to look like, by its id. */
const schemas = new Map<string, unknown>();
/** Gives a project's `schema.json` to the editors of its entries; empty for none. They then propose fields and mark what doesn't fit. */
export function setSchema(project: string, text: string) {
  let schema: unknown;
  try {
    schema = text.trim() ? JSON.parse(text) : undefined;
  } catch {
    // Half typed: the last one that could be read stays.
    return;
  }
  if (JSON.stringify(schemas.get(project)) === JSON.stringify(schema)) return;
  if (schema === undefined) schemas.delete(project);
  else schemas.set(project, schema);
  jsonDefaults.setDiagnosticsOptions({
    validate: true,
    allowComments: false,
    schemaValidation: 'warning',
    // Nothing is fetched, whatever a schema refers to.
    enableSchemaRequest: false,
    schemas: [...schemas].map(([id, schema]) => ({uri: `inmemory://schema/${id}`, fileMatch: [`/${id}/*`], schema})),
  });
}
let models = 0;

/** Longer texts are edited without colours, which would make typing slow. */
const PLAIN_ABOVE = 500_000;

const LANGUAGE: Record<string, string> = {html: 'html', 'html-compact': 'html', markdown: 'markdown', json: 'json', text: 'plaintext', view: VIEW};
const dark = matchMedia('(prefers-color-scheme: dark)');
/** The colours of `styles.css`; Monaco takes no variables. */
const theme = (name: string, base: 'vs' | 'vs-dark', c: Record<'back' | 'text' | 'quiet' | 'line' | 'at' | 'picked' | 'accent' | 'tag' | 'name' | 'value' | 'filter', string>) => {
  const both = (token: string, foreground: string) => ['', '.html'].map(l => ({token: token + l, foreground}));
  monaco.editor.defineTheme(name, {
    base,
    inherit: true,
    rules: [{token: '', foreground: c.text}, ...both('tag', c.tag), ...both('delimiter', c.tag), ...both('attribute.name', c.name), ...both('attribute.value', c.value), ...both('comment', c.quiet),
      {token: 'string.key.json', foreground: c.name}, {token: 'string.value.json', foreground: c.value}, {token: 'number.json', foreground: c.tag}, {token: 'keyword.json', foreground: c.tag},
      // The template syntax of views, see `viewLanguage.ts`.
      {token: 'template', foreground: c.text}, {token: 'template.mark', foreground: c.accent}, {token: 'template.keyword', foreground: c.accent}, {token: 'template.name', foreground: c.name}, {token: 'template.filter', foreground: c.filter}, {token: 'template.string', foreground: c.value}, {token: 'template.number', foreground: c.tag}, {token: 'template.comment', foreground: c.quiet, fontStyle: 'italic'}],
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
theme('light', 'vs', {back: 'fcfdfe', text: '1b232c', quiet: '53606d', line: 'd3dbe4', at: 'd9e7f499', picked: 'd9e7f4', accent: '1d5c94', tag: '8c2f55', name: '7a4b00', value: '1d6640', filter: '6b3fa0'});
theme('dark', 'vs-dark', {back: '20272f', text: 'e3e8ed', quiet: 'a3aeb9', line: '333d48', at: '29425b99', picked: '29425b', accent: '7db6e8', tag: 'f0a3b5', name: 'e6c07b', value: '9bd0a5', filter: 'cbb0f2'});
const followTheme = () => monaco.editor.setTheme(dark.matches ? 'dark' : 'light');
followTheme();
dark.addEventListener('change', followTheme);

const LOOK = {guides: {indentation: false}, bracketPairColorization: {enabled: false}, fontFamily: "'Cascadia Code', Consolas, monospace", fontSize: 13, lineHeight: 22};

/** Monaco's menus are in a shadow tree beside the editor. They get its colours only from what is around
 *  both, so that has to have the class Monaco gives them to. */
const HOST = 'monaco monaco-component';

/** Lays the text out in lines, as an import does, in one step that can be undone. */
async function format(e: monaco.editor.ICodeEditor, layOut: (text: string) => Promise<string>) {
  const model = e.getModel()!;
  const [text, version] = [model.getValue(monaco.editor.EndOfLinePreference.LF), model.getVersionId()];
  const laidOut = await layOut(text);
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

/** A place in a text, from 1. Each object is shown once. */
export interface At {
  line: number;
  column: number;
}

/** Two texts side by side, to look at. */
export function TextDiff({mine, theirs, content = 'html'}: {mine: string; theirs: string; content?: string}) {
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
    const model = (text: string) => monaco.editor.createModel(text, text.length > PLAIN_ABOVE ? 'plaintext' : LANGUAGE[content]);
    e.setModel({original: model(mine), modified: model(theirs)});
    e.revealFirstDiff();
    old?.original.dispose();
    old?.modified.dispose();
  }, [mine, theirs, content]);
  return <div className={HOST} ref={host} />;
}

/** `onChange` says which text was changed: one that is about to be replaced still takes a key.
 *  `project`: whose entry it is, for the schema. `at`: where to put the cursor. */
export function TextEditor({doc, content, readOnly, project, at, onChange}: {doc: Doc; content: string; readOnly: boolean; project?: string; at?: At | null; onChange: (text: string, doc: Doc) => void}) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor>(null);
  const laidOutAs = useRef<monaco.editor.IContextKey<string>>(null);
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
    laidOutAs.current = e.createContextKey('odixFormat', '');
    for (const [as, label, layOut] of [['html', t('Format HTML'), api.formatHtml], ['json', t('Format JSON'), api.formatJson]] as const) {
      e.addAction({
        id: `odix.format.${as}`,
        label,
        precondition: `odixFormat == ${as} && !editorReadonly`,
        keybindings: [monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.KeyF],
        contextMenuGroupId: '1_modification',
        run: e => format(e, layOut),
      });
    }
    return () => {
      e.getModel()?.dispose();
      e.dispose();
    };
  }, []);

  useLayoutEffect(() => {
    const e = editor.current!;
    const old = e.getModel();
    const model = monaco.editor.createModel(doc.text, doc.text.length > PLAIN_ABOVE ? 'plaintext' : LANGUAGE[content], content === 'json' ? monaco.Uri.parse(`inmemory://entry/${project ?? 'none'}/${++models}.json`) : undefined);
    e.setModel(model);
    old?.dispose();
    // In compact HTML a marker may stand for a `<pre>`.
    laidOutAs.current!.set(content === 'html' || content === 'json' ? content : '');
    // Monaco gives all lines the same ending and drops a byte-order mark. That alone is no edit:
    // an entry that was only looked at must stay as it is, byte for byte.
    const loaded = model.getValue();
    const listener = model.onDidChangeContent(() => {
      const text = model.getValue();
      change.current(text === loaded ? doc.text : text, doc);
    });
    return () => listener.dispose();
  }, [doc, content, project]);

  useEffect(() => {
    if (!at) return;
    const [e, to] = [editor.current!, {lineNumber: at.line, column: at.column}];
    e.setPosition(to);
    e.revealPositionInCenterIfOutsideViewport(to);
    e.focus();
  }, [at]);
  useEffect(() => editor.current!.updateOptions({readOnly}), [readOnly]);
  return <div className={HOST} ref={host} />;
}
