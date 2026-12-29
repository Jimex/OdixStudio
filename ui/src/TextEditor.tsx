// Monaco, with only the languages dictionaries use.
import {useEffect, useLayoutEffect, useRef} from 'react';
import * as monaco from 'monaco-editor/editor/editor.api.js';
import 'monaco-editor/features/register.all.js';
import 'monaco-editor/languages/definitions/css/register.js';
import 'monaco-editor/languages/definitions/html/register.js';
import 'monaco-editor/languages/definitions/javascript/register.js';
import 'monaco-editor/languages/definitions/markdown/register.js';
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker';

self.MonacoEnvironment = {getWorker: () => new EditorWorker()};

/** Longer texts are edited without colours, which would make typing slow. */
const PLAIN_ABOVE = 500_000;

const LANGUAGE: Record<string, string> = {html: 'html', 'html-compact': 'html', markdown: 'markdown', text: 'plaintext'};
const dark = matchMedia('(prefers-color-scheme: dark)');
const followTheme = () => monaco.editor.setTheme(dark.matches ? 'vs-dark' : 'vs');
followTheme();
dark.addEventListener('change', followTheme);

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
      fontSize: 13,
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
  return <div className="monaco" ref={host} />;
}

/** `onChange` says which text was changed: one that is about to be replaced still takes a key. */
export function TextEditor({doc, content, readOnly, onChange}: {doc: Doc; content: string; readOnly: boolean; onChange: (text: string, doc: Doc) => void}) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor>(null);
  const change = useRef(onChange);
  change.current = onChange;

  useLayoutEffect(() => {
    const e = monaco.editor.create(host.current!, {
      model: null,
      automaticLayout: true,
      wordWrap: 'on',
      minimap: {enabled: false},
      fontSize: 13,
      scrollBeyondLastLine: false,
      lineNumbersMinChars: 3,
      // Phonetic letters look like others by nature; invisible characters are worth a warning.
      unicodeHighlight: {ambiguousCharacters: false, invisibleCharacters: true},
      unusualLineTerminators: 'off',
      wordBasedSuggestions: 'off',
      fixedOverflowWidgets: true,
    });
    editor.current = e;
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
  return <div className="monaco" ref={host} />;
}
