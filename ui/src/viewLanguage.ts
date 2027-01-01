// The language of the views: HTML, with the template syntax of `odix-view-1` anywhere in it, also in the
// values of attributes, comments, scripts and styles. It only colours; what is right is said by `text_problem`.
import * as monaco from 'monaco-editor/editor/editor.api.js';
import {language as css} from 'monaco-editor/languages/definitions/css/css.js';
import {conf} from 'monaco-editor/languages/definitions/html/html.js';
import {language as js} from 'monaco-editor/languages/definitions/javascript/javascript.js';

export const VIEW = 'odix-view';

type Rules = monaco.languages.IMonarchLanguageRule[];
// What Monaco's rules are made of isn't in its types.
type Loose = any;

/** Where template syntax begins. */
const OPENS = '\\{[{%#]';
const TEMPLATE: Rules = [
  [/\{#/, 'template.comment', '@t_comment'],
  [/\{\{-?/, 'template.mark', '@t_output'],
  [/(\{%[-+]?)(\s*)([a-zA-Z_]\w*)/, ['template.mark', '', {cases: {'@t_tags': {token: 'template.keyword', next: '@t_tag'}, '@default': {token: 'template.name', next: '@t_tag'}}}]],
  [/\{%[-+]?/, 'template.mark', '@t_tag'],
];
const anyCase = (word: string) => [...word].map(c => `[${c}${c.toUpperCase()}]`).join('');

/** Monaco's rules for scripts or styles, so that the template syntax and the end of the element are seen in
 *  every state of them, and the state is the same after it. Its own way of putting a language into another
 *  one forgets the state, for example that a string is open. */
function inside(states: Record<string, Loose[]>, prefix: string, element: string) {
  const end = `<\\/${anyCase(element)}(?![\\w-])`;
  const before = `(?!${OPENS}|${end})`;
  // `[^…]` and the rest of a line must not run over what begins there.
  const regex = (r: string | RegExp) => {
    const s = (typeof r === 'string' ? r : r.source).replace(/\[\^(?:\\.|[^\]\\])*\]/g, c => `(?:${before}${c})`).replace(/(?<!\\)\.\*\$?$/, `(?:${before}.)*`);
    return typeof r === 'string' ? s : new RegExp(s, r.flags);
  };
  const state = (name: string) => (/^@(pop|popall|push)$/.test(name) ? name : `@${prefix}${name.replace(/^@/, '')}`);
  const action = (a: Loose): Loose => {
    if (Array.isArray(a)) return a.map(action);
    if (typeof a !== 'object') return a;
    const to = {...a};
    if (a.next) to.next = state(a.next);
    if (a.switchTo) to.switchTo = state(a.switchTo);
    if (a.cases) to.cases = Object.fromEntries(Object.entries(a.cases).map(([k, v]) => [k, action(v)]));
    return to;
  };
  const rule = (r: Loose) => (r.include ? {include: state(r.include)} : r.length > 2 ? [regex(r[0]), action(r[1]), state(r[2])] : [regex(r[0]), action(r[1])]);
  return Object.fromEntries(Object.entries(states).map(([name, rules]) => [prefix + name, [...TEMPLATE, [new RegExp(end), {token: '@rematch', next: '@popall'}], ...rules.map(rule)]]));
}

const ATTRIBUTES: Rules = [
  ...TEMPLATE,
  [/"/, 'attribute.value', '@double'],
  [/'/, 'attribute.value', '@single'],
  [/[\w\-:@.]+/, 'attribute.name'],
  [/=/, 'delimiter'],
  [/\s+/, ''],
];
const language: monaco.languages.IMonarchLanguage = {
  ...css,
  ...js,
  brackets: css.brackets,
  defaultToken: '',
  tokenPostfix: '.view',
  t_tags: ['if', 'elif', 'else', 'endif', 'for', 'endfor', 'set', 'with', 'endwith', 'include'],
  t_words: ['if', 'else', 'in', 'is', 'not', 'and', 'or', 'with'],
  t_values: ['true', 'false', 'none', 'True', 'False', 'None'],
  t_filters: ['markup', 'tojson', 'entry_link', 'res', 'items', 'join', 'length', 'first', 'last', 'default'],
  t_tests: ['defined', 'string', 'sequence', 'mapping'],
  tokenizer: {
    root: [
      ...TEMPLATE,
      [/<!--/, 'comment', '@comment'],
      [/<![^>]*>?/, 'metatag'],
      [new RegExp(`(<)(${anyCase('script')})(?![\\w-])`), ['delimiter', {token: 'tag', next: '@scriptTag'}]],
      [new RegExp(`(<)(${anyCase('style')})(?![\\w-])`), ['delimiter', {token: 'tag', next: '@styleTag'}]],
      [/(<\/?)([a-zA-Z][\w\-:]*)/, ['delimiter', {token: 'tag', next: '@tag'}]],
      [/</, 'delimiter'],
      [new RegExp(`(?:(?!${OPENS})[^<])+`), ''],
    ],
    comment: [...TEMPLATE, [/-->/, 'comment', '@pop'], [new RegExp(`(?:(?!${OPENS})[^-])+`), 'comment'], [/./, 'comment']],
    tag: [[/\/?>/, 'delimiter', '@pop'], ...ATTRIBUTES],
    scriptTag: [[/>/, {token: 'delimiter', switchTo: '@js_root'}], ...ATTRIBUTES],
    styleTag: [[/>/, {token: 'delimiter', switchTo: '@css_root'}], ...ATTRIBUTES],
    double: [...TEMPLATE, [/"/, 'attribute.value', '@pop'], [new RegExp(`(?:(?!${OPENS})[^"])+`), 'attribute.value']],
    single: [...TEMPLATE, [/'/, 'attribute.value', '@pop'], [new RegExp(`(?:(?!${OPENS})[^'])+`), 'attribute.value']],

    t_comment: [[/#\}/, 'template.comment', '@pop'], [/[^#]+/, 'template.comment'], [/#/, 'template.comment']],
    t_output: [[/-?\}\}/, 'template.mark', '@pop'], {include: '@t_expression'}],
    t_tag: [[/[-+]?%\}/, 'template.mark', '@pop'], {include: '@t_expression'}],
    t_expression: [
      [/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/, 'template.string'],
      [/\d+(?:\.\d+)?(?:[eE][-+]?\d+)?/, 'template.number'],
      // A name after a dot is a field, and one after `|` a filter, whatever it is called.
      [/(\.\s*)([a-zA-Z_]\w*)/, ['', 'template.name']],
      [/(\|\s*)([a-zA-Z_]\w*)/, ['', {cases: {'@t_filters': 'template.filter', '@default': 'template.name'}}]],
      [/(is\s+not\s+|is\s+)([a-zA-Z_]\w*)/, ['template.keyword', {cases: {'@t_tests': 'template.filter', '@default': 'template.name'}}]],
      [/[a-zA-Z_]\w*/, {cases: {'@t_words': 'template.keyword', '@t_values': 'template.number', '@default': 'template.name'}}],
      [/\s+/, ''],
      [/./, ''],
    ],
    ...inside(js.tokenizer, 'js_', 'script'),
    ...inside(css.tokenizer, 'css_', 'style'),
  },
};

monaco.languages.register({id: VIEW});
monaco.languages.setMonarchTokensProvider(VIEW, language);
monaco.languages.setLanguageConfiguration(VIEW, {
  ...conf,
  // A comment in HTML is put out, and its template syntax is carried out.
  comments: {blockComment: ['{#', '#}']},
  // The braces of the template syntax have a colour of their own.
  colorizedBracketPairs: [],
});
