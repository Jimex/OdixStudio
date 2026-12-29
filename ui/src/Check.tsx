// What the author has to repair.
import type {ReactNode} from 'react';
import {failure} from './api';
import type {CheckResult} from './types';

const n = (count: number, one: string, many: string) => `${count.toLocaleString()} ${count === 1 ? one : many}`;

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

export function Check({result, stale, busy, onCheck, onRedirect, onPlace}: {
  result: CheckResult | null;
  /** The project was changed after the check. */
  stale: boolean;
  busy: boolean;
  onCheck: () => void;
  onRedirect: (key: string) => void;
  /** A headword, or a template's file. */
  onPlace: (place: string) => void;
}) {
  const lines = (list: string[], total: number, go: (text: string) => void) => (
    <>
      {list.map((x, i) => <button key={i} className="line" onClick={() => go(x)}><span className="grow">{x}</span></button>)}
      {total > list.length && <p className="hint">and {(total - list.length).toLocaleString()} more</p>}
    </>
  );
  const redirect = (x: string) => onRedirect(x.split(' → ')[0]);
  return (
    <div className="scroll">
      <div className="bar">
        <button className="primary" onClick={onCheck} disabled={busy}>Check the project</button>
        {result && <b role="status">{result.problems ? n(result.problems, 'problem', 'problems') : 'No problems'} in {n(result.entries, 'entry', 'entries')} and {n(result.redirects, 'redirect', 'redirects')}</b>}
        {result && stale && <span className="quiet">The project has changed since this check.</span>}
      </div>
      {!result && <p className="hint">Looks for redirects that lead nowhere, linked media that are missing, and words nobody can look up. Choose a line of the result to go there.</p>}
      {result && (
        <>
          <Group title={n(result.nowhere_count, 'redirect leads nowhere', 'redirects lead nowhere')} count={result.nowhere_count} hint="No entry has this headword. A build leaves these redirects out.">{lines(result.nowhere, result.nowhere_count, redirect)}</Group>
          <Group title={n(result.circles_count, 'redirect leads in a circle', 'redirects lead in a circle')} count={result.circles_count} hint="They only lead to each other. A build leaves them out.">{lines(result.circles, result.circles_count, redirect)}</Group>
          <Group title={n(result.missing_media_count, 'media file is missing', 'media files are missing')} count={result.missing_media_count} hint="They are linked, but in none of the project’s media sources. Upper and lower case matter.">
            {result.missing_media.map(m => (
              <button key={m.path} className="line" onClick={() => onPlace(m.first)}><span className="grow">{m.path}</span><span className="quiet">{n(m.links, 'link', 'links')}, first in {m.first}</span></button>
            ))}
            {result.missing_media_count > result.missing_media.length && <p className="hint">and {(result.missing_media_count - result.missing_media.length).toLocaleString()} more</p>}
          </Group>
          <Group title={n(result.missing_sources.length, 'media source is missing', 'media sources are missing')} count={result.missing_sources.length} hint="The project names them, but they aren’t in its folder.">
            {result.missing_sources.map(s => <div key={s} className="line">{s}</div>)}
          </Group>
          <Group title={n(result.library_problems.length, 'problem with a shared library', 'problems with shared libraries')} count={result.library_problems.length} hint="A library that can’t be used stops a build. The Media tab can locate one that was moved.">
            {result.library_problems.map(s => <div key={s} className="line">{failure({code: '', message: s}).message}</div>)}
          </Group>
          <Group title={n(result.control_characters_count, 'word has a control character', 'words have control characters')} count={result.control_characters_count} hint="A line break or an invisible control character is in the headword or key.">{lines(result.control_characters, result.control_characters_count, onPlace)}</Group>
          <Group title="Words nobody can look up" count={result.entries_without_key + result.redirects_without_key} hint="Nothing is left of these words when the settings’ rules for looking up are applied.">
            <div className="line">{n(result.entries_without_key, 'entry', 'entries')}, {n(result.redirects_without_key, 'redirect', 'redirects')}</div>
          </Group>
        </>
      )}
    </div>
  );
}
