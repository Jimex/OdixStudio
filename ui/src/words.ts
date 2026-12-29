// Numbers and results in words.
import type {BulkDone} from './types';

export const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
export const entries = (n: number) => count(n, 'entry', 'entries');

/** What leads to a headword: “3 links in 2 entries (ant, bee) and 1 redirect”. Empty when nothing does. */
export const leading = (l: {links: number; linking: number; redirects: number}, first: string[] = []) =>
  [l.links && `${count(l.links, 'link')} in ${entries(l.linking)}${first.length ? ` (${first.join(', ')}${l.linking > first.length ? '…' : ''})` : ''}`, l.redirects && count(l.redirects, 'redirect')].filter(Boolean).join(' and ');

/** What became of the links after renaming. */
export function followed(r: BulkDone): string {
  const parts = [];
  const lead = leading(r);
  if (lead) parts.push(`Changed to follow: ${lead}.`);
  if (r.redirects_dropped) parts.push(`Deleted, because the key is the new headword now: ${count(r.redirects_dropped, 'redirect')}.`);
  if (r.shared) parts.push(`Links to ${count(r.shared, 'old headword')} stayed, because other entries or redirects have ${r.shared === 1 ? 'it' : 'them'} too.`);
  if (r.templates.length) parts.push(`Templates still have links to an old headword: ${r.templates.join(', ')}. Change them on the Templates tab.`);
  return parts.join(' ');
}
