// What the author has to repair.
import {type ReactNode, useState} from 'react';
import {failure} from './api';
import {Option} from './dialogs';
import {said, t} from './i18n';
import type {CheckResult, WrongEntry} from './types';
import {entries, links, redirects} from './words';

const more = (total: number, list: unknown[]) => total > list.length && <p className="hint">{t('and {n} more', {n: total - list.length})}</p>;

function Group({title, count, hint, children}: {title: string; count: number; hint: string; children?: ReactNode}) {
  if (!count) return null;
  return (
    <section className="group">
      <h2>{title}</h2>
      <p className="hint">{hint}</p>
      <div className="table files">{children}</div>
    </section>
  );
}

export function Check({result, stale, busy, onCheck, onRedirect, onNode, onPlace}: {
  result: CheckResult | null;
  /** The project was changed after the check. */
  stale: boolean;
  busy: boolean;
  onCheck: (anchors: boolean) => void;
  onRedirect: (key: string) => void;
  /** A line about a contents node, and whether that leads nowhere. */
  onNode: (line: string, lost: boolean) => void;
  /** A headword, or a template's file. */
  onPlace: (place: string) => void;
}) {
  const [anchors, setAnchors] = useState(false);
  const lines = (list: string[], total: number, go: (text: string) => void) => (
    <>
      {list.map((x, i) => <button key={i} className="line" onClick={() => go(x)}><span className="grow">{x}</span></button>)}
      {more(total, list)}
    </>
  );
  const wrong = (list: WrongEntry[], total: number) => (
    <>
      {list.map((w, i) => <button key={i} className="line" onClick={() => onPlace(w.headword)}><span className="grow">{w.headword}</span><span className="quiet">{said(w.problem)}</span></button>)}
      {more(total, list)}
    </>
  );
  const redirect = (x: string) => onRedirect(x.split(' → ')[0]);
  return (
    <div className="scroll">
      <div className="bar">
        <button className="primary" onClick={() => onCheck(anchors)} disabled={busy}>{t('Check the project')}</button>
        {result && <b role="status">{t(result.problems ? '{n} {n|problem|problems} in {entries} and {redirects}' : 'No problems in {entries} and {redirects}', {n: result.problems, entries: entries(result.entries), redirects: redirects(result.redirects)})}</b>}
        {result && stale && <span className="quiet">{t('The project has changed since this check.')}</span>}
        <Option checked={anchors} onChange={setAnchors} text={t('Look for missing anchors')} about={t('Redirects and contents nodes that lead to a part of an entry the entry doesn’t have. Takes longer when there are many of them.')} />
      </div>
      {!result && <p className="hint">{t('Looks for redirects and contents nodes that lead nowhere, linked media that are missing, words nobody can look up, and links to words without an entry. Choose a line of the result to go there.')}</p>}
      {result && (
        <>
          <Group title={t('{n} {n|problem|problems} with the views', {n: result.view_problems.length})} count={result.view_problems.length} hint={t('They make HTML of entries in JSON. Nothing can be built before they are right.')}>
            {result.view_problems.map(s => <div key={s} className="line">{said(s)}</div>)}
          </Group>
          <Group title={t('{n} {n|entry is|entries are} wrong', {n: result.wrong_entries_count})} count={result.wrong_entries_count} hint={t('Their JSON isn’t right, or the views can’t show them. A build stops at them.')}>{wrong(result.wrong_entries, result.wrong_entries_count)}</Group>
          <Group title={t('{n} {n|entry doesn’t|entries don’t} fit the schema', {n: result.against_schema_count})} count={result.against_schema_count} hint={t('The first thing that isn’t as schema.json wants it. They can still be built.')}>{wrong(result.against_schema, result.against_schema_count)}</Group>
          <Group title={t('{n} {n|redirect leads|redirects lead} nowhere', {n: result.nowhere_count})} count={result.nowhere_count} hint={t('No entry has this headword. A build leaves these redirects out.')}>{lines(result.nowhere, result.nowhere_count, redirect)}</Group>
          <Group title={t('{n} {n|redirect leads|redirects lead} in a circle', {n: result.circles_count})} count={result.circles_count} hint={t('They only lead to each other. A build leaves them out.')}>{lines(result.circles, result.circles_count, redirect)}</Group>
          <Group title={t('{n} contents {n|node leads|nodes lead} nowhere', {n: result.contents_nowhere_count})} count={result.contents_nowhere_count} hint={t('Nothing has the word, or the entry was deleted. A build makes headings of these nodes.')}>{lines(result.contents_nowhere, result.contents_nowhere_count, x => onNode(x, true))}</Group>
          <Group title={t('{n} {n|name|names} in links to contents nodes {n|is|are} missing', {n: result.contents_links_count})} count={result.contents_links_count} hint={t('No node has this name for links, so the links do nothing.')}>
            {result.contents_links.map(l => (
              <button key={l.word} className="line" onClick={() => onPlace(l.first)}><span className="grow">toc://{l.word}</span><span className="quiet">{t('{links}, first in {place}', {links: links(l.links), place: said(l.first)})}</span></button>
            ))}
            {more(result.contents_links_count, result.contents_links)}
          </Group>
          <Group title={t('{n} media {n|file is|files are} missing', {n: result.missing_media_count})} count={result.missing_media_count} hint={t('They are linked, but in none of the project’s media sources. Upper and lower case matter.')}>
            {result.missing_media.map(m => (
              <button key={m.path} className="line" onClick={() => onPlace(m.first)}><span className="grow">{m.path}</span><span className="quiet">{t('{links}, first in {place}', {links: links(m.links), place: said(m.first)})}</span></button>
            ))}
            {more(result.missing_media_count, result.missing_media)}
          </Group>
          <Group title={t('{n} media {n|source is|sources are} missing', {n: result.missing_sources.length})} count={result.missing_sources.length} hint={t('The project names them, but they aren’t in its folder.')}>
            {result.missing_sources.map(s => <div key={s} className="line">{s}</div>)}
          </Group>
          <Group title={t('{n} {n|problem with a shared library|problems with shared libraries}', {n: result.library_problems.length})} count={result.library_problems.length} hint={t('A library that can’t be used stops a build. The Media tab can locate one that was moved.')}>
            {result.library_problems.map(s => <div key={s} className="line">{failure({code: '', message: s}).message}</div>)}
          </Group>
          <Group title={t('{n} {n|word has a control character|words have control characters}', {n: result.control_characters_count})} count={result.control_characters_count} hint={t('A line break or an invisible control character is in the headword or key.')}>{lines(result.control_characters, result.control_characters_count, onPlace)}</Group>
          <Group title={t('{n} linked {n|word has|words have} no entry', {n: result.dead_links_count})} count={result.dead_links_count} hint={t('Not counted as a problem, since links to words outside the dictionary are common. A build keeps them.')}>
            {result.dead_links.map(l => (
              <button key={l.word} className="line" onClick={() => onPlace(l.first)}><span className="grow">{l.word}</span><span className="quiet">{t('{links}, first in {place}', {links: links(l.links), place: said(l.first)})}</span></button>
            ))}
            {more(result.dead_links_count, result.dead_links)}
          </Group>
          <Group title={t('{n} {n|redirect leads to a place that isn’t in its entry|redirects lead to places that aren’t in their entries}', {n: result.missing_anchors_count})} count={result.missing_anchors_count} hint={t('The entry has no element with this id, so it opens at its start. Redirects that go by way of such a redirect are listed too. Not counted as a problem, since a script may make the element.')}>{lines(result.missing_anchors, result.missing_anchors_count, redirect)}</Group>
          <Group title={t('{n} contents {n|node leads to a place that isn’t in its entry|nodes lead to places that aren’t in their entries}', {n: result.contents_anchors_count})} count={result.contents_anchors_count} hint={t('The entry has no element with this id, so it opens at its start. Not counted as a problem, since a script may make the element.')}>{lines(result.contents_anchors, result.contents_anchors_count, x => onNode(x, false))}</Group>
          <Group title={t('{n} {n|pointer|pointers} in the settings {n|fits|fit} nothing', {n: result.unused_fields.length})} count={result.unused_fields.length} hint={t('No entry has such a field. Not counted as a problem.')}>
            {result.unused_fields.map(f => <div key={f} className="line">{f}</div>)}
          </Group>
          <Group title={t('Words nobody can look up')} count={result.entries_without_key + result.redirects_without_key} hint={t('Nothing is left of these words when the settings’ rules for looking up are applied.')}>
            <div className="line">{t('{entries}, {redirects}', {entries: entries(result.entries_without_key), redirects: redirects(result.redirects_without_key)})}</div>
          </Group>
        </>
      )}
    </div>
  );
}
