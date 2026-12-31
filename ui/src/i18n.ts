// The languages of the interface. An English text is its own key; `messages.ts` has the others.
import {createElement, Fragment, type ReactNode} from 'react';
import {BACKEND} from './backend';
import {type Text, TEXTS} from './messages';

export type Language = 'en' | 'zh-Hans' | 'zh-Hant';
/** Each in itself, so that everyone finds their own. */
export const LANGUAGES: Record<Language, string> = {en: 'English', 'zh-Hans': '简体中文', 'zh-Hant': '繁體中文'};

const CHOSEN = 'language';
/** The one of the interface's languages that comes closest, or none. */
function closest(tag: string): Language | undefined {
  const {language, script} = new Intl.Locale(tag).maximize();
  return language === 'en' ? 'en' : language === 'zh' ? (script === 'Hant' ? 'zh-Hant' : 'zh-Hans') : undefined;
}
const chosen = localStorage.getItem(CHOSEN);
/** What the author chose, or else the system's. It stays the same until the page is loaded anew. */
export const language: Language = chosen && chosen in LANGUAGES ? (chosen as Language) : (navigator.languages.map(closest).find(l => l) ?? 'en');
/** Counts from the next time the page is loaded. */
export const chooseLanguage = (l: Language) => localStorage.setItem(CHOSEN, l);

/** For numbers and dates: the system's own ways, if they are of the same language. */
export const locale = closest(navigator.language) === language ? navigator.language : language;
export const num = (n: number) => n.toLocaleString(locale);

/** `{name}`, or `{name|one|many}`, which is a word that depends on a number. */
const PLACE = /\{(\w+)(?:\|([^|}]*)\|([^}]*))?\}/g;
const written = (text: Text) => (language === 'en' ? text : TEXTS[text][language === 'zh-Hans' ? 0 : 1]);

/** A text in the interface's language, with its places filled. */
export const t = (text: Text, values: Record<string, string | number> = {}): string =>
  written(text).replace(PLACE, (all, name: string, one?: string, many?: string) => {
    const v = values[name];
    if (one !== undefined) return v === 1 ? one : many!;
    return v === undefined ? all : typeof v === 'number' ? num(v) : v;
  });

/** The same with parts of a page in the places. */
export function tx(text: Text, values: Record<string, ReactNode>): ReactNode {
  const all = written(text);
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of all.matchAll(PLACE)) {
    const v = values[m[1]];
    out.push(all.slice(at, m.index), typeof v === 'number' ? num(v) : v);
    at = m.index + m[0].length;
  }
  return createElement(Fragment, null, ...out, all.slice(at));
}

/** Sentences one after the other. */
export const say = (parts: (string | false | null | undefined | 0)[]) => parts.filter(Boolean).join(language === 'en' ? ' ' : '');
/** Names in a row. */
export const join = (names: string[]) => names.join(language === 'en' ? ', ' : '、');

// The backend speaks English. What it says is found by its pattern; what isn't known stays as it is.
const PART = /\{(\d)\}/;
const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const patterns = language === 'en' ? [] : BACKEND.map(([text, hans, hant]) => ({
  // Every second piece is the number of a part.
  find: new RegExp(`^${text.split(PART).map((p, i) => (i % 2 ? `(?<p${p}>[^]*?)` : escaped(p))).join('')}$`, 'i'),
  to: language === 'zh-Hans' ? hans : hant,
}));
/** A text of the backend in the interface's language. */
export function said(text: string): string {
  for (const {find, to} of patterns) {
    const m = find.exec(text);
    // A part may be a text of the backend itself.
    if (m) return to.split(PART).map((p, i) => (i % 2 ? said(m.groups![`p${p}`]) : p)).join('');
  }
  return text;
}
