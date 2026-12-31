// Numbers and results in words.
import {join, say, t} from './i18n';
import type {BulkDone} from './types';

export const entries = (n: number) => t('{n} {n|entry|entries}', {n});
export const redirects = (n: number) => t('{n} {n|redirect|redirects}', {n});
export const files = (n: number) => t('{n} {n|file|files}', {n});
export const links = (n: number) => t('{n} {n|link|links}', {n});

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
