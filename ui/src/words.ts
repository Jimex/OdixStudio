// Numbers and results in words.
import {join, say, t} from './i18n';
import type {BulkDone, ContentsReport} from './types';

export const entries = (n: number) => t('{n} {n|entry|entries}', {n});
export const redirects = (n: number) => t('{n} {n|redirect|redirects}', {n});
export const files = (n: number) => t('{n} {n|file|files}', {n});
export const links = (n: number) => t('{n} {n|link|links}', {n});

export const trees = (n: number) => t('{n} contents {n|tree|trees}', {n});
export const nodes = (n: number) => t('{n} {n|node|nodes}', {n});

/** What was noticed in contents trees that were imported. */
export const noticed = (r: ContentsReport): string => say(r.remarks.map(({kind, count, first}) => {
  const values = {n: count, names: join(first) + (count > first.length ? '…' : '')};
  return {
    'not-found': t('{n} {n|node leads|nodes lead} to a word that nothing has: {names}.', values),
    'wrong-index': t('{n} {n|node wants|nodes want} an entry its headword doesn’t have, and {n|opens|open} the first one: {names}.', values),
    incomplete: t('{n} {n|node or tree is|nodes or trees are} incomplete: {names}.', values),
    'unknown-field': t('{n} {n|field isn’t|fields aren’t} known and {n|was|were} left out: {names}.', values),
  }[kind];
}));

/** What leads to a headword: “3 links in 2 entries (ant, bee) and 1 redirect”. Empty when nothing does. */
export const leading = (l: {links: number; linking: number; redirects: number}, first: string[] = []): string => {
  const linked = l.links > 0 && t(first.length ? '{links} in {entries} ({names})' : '{links} in {entries}', {links: links(l.links), entries: entries(l.linking), names: join(first) + (l.linking > first.length ? '…' : '')});
  const led = l.redirects > 0 && redirects(l.redirects);
  return linked && led ? t('{a} and {b}', {a: linked, b: led}) : linked || led || '';
};

/** What became of the links after renaming. */
export function followed(r: BulkDone): string {
  const parts = [];
  const lead = leading(r);
  if (lead) parts.push(t('Changed to follow: {what}.', {what: lead}));
  if (r.redirects_dropped) parts.push(t('Deleted, because the key is the new headword now: {what}.', {what: redirects(r.redirects_dropped)}));
  if (r.shared) parts.push(t('Links to {n} old {n|headword|headwords} stayed, because other entries or redirects have {n|it|them} too.', {n: r.shared}));
  if (r.templates.length) parts.push(t('Templates still have links to an old headword: {names}. Change them on the Templates tab.', {names: join(r.templates)}));
  return say(parts);
}
