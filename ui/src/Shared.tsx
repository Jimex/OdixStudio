// Markup that entries share at their start and end: what was found, and where it moves to.
import {type ReactNode, useCallback, useEffect, useRef, useState} from 'react';
import {api, failure, type Job} from './api';
import {say, t, tx} from './i18n';
import {type Link, Preview} from './Preview';
import {useTurns} from './selection';
import {TextDiff} from './TextEditor';
import type {EntryDetail, FoundTexts, JobProgress, SharedKind, SharedLacking, SharedPart, SharedPlace, SharedView} from './types';
import {entries} from './words';

const KINDS: Record<SharedKind, string> = {css: t('Style'), script: t('Script'), 'inline-script': t('Script'), comment: t('Comment'), element: t('Element'), wrapper: t('Wrapper')};
type View = 'text' | 'templates' | 'page' | 'lacking';

/** The template a part goes to, by its name in the Templates tab. */
const placeName = (p: SharedPart, place: SharedPlace) =>
  place === 'page_head' ? t('Page head') : place === 'body_footer' ? t('After all entries of a page') : p.start && p.end ? t('Before and after each entry') : p.start ? t('Before each entry') : t('After each entry');

/** What the author has to know before a part is moved. */
function remarks(p: SharedPart): string[] {
  const out = [];
  const script = p.kind === 'script' || p.kind === 'inline-script';
  if (p.known) out.push(t('Every page has it already, so it is only taken out of the entries.'));
  else if (p.lacking > 0 && p.to_all) out.push(t(p.place === 'entry' ? '{entries} will get it, too.' : 'The pages of {entries} will have it, too.', {entries: entries(p.lacking)}));
  if (script && p.place !== 'entry') out.push(t('It runs once for a page then, not once for every entry on it.'));
  if (p.place === 'body_footer') out.push(t('DictTango doesn’t show this template yet: there, the script won’t run.'));
  return out;
}

export function Shared({project, view, entry, names, hidden, revision, busy, run, onView, onFind, onMove, onEnd, onEntry, onLink}: {
  project: string;
  /** Null before a search and after everything was moved. */
  view: SharedView | null;
  /** The entry it is shown with, which is the one chosen in the list. */
  entry: EntryDetail | null;
  /** The templates' names. */
  names: Record<string, string>;
  hidden: boolean;
  revision: number;
  busy: boolean;
  run: <T>(title: string, start: (progress: (p: JobProgress) => void) => Job<T>) => Promise<T>;
  onView: (v: SharedView) => void;
  onFind: () => void;
  onMove: () => void;
  onEnd: () => void;
  onEntry: (uid: string) => void;
  onLink: (link: Link) => void;
}) {
  const [show, setShow] = useState<View>('text');
  const [template, setTemplate] = useState('');
  const [texts, setTexts] = useState<FoundTexts | null>(null);
  const [lacking, setLacking] = useState<{part: number; list: SharedLacking} | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    setProblem(null);
    setLacking(null);
    setShow(s => (s === 'lacking' ? 'text' : s));
  }, [view?.search]);

  const gen = view?.gen;
  const uid = entry?.uid;
  useEffect(() => {
    if (hidden || !gen || !uid) return;
    let current = true;
    api.sharedTexts(project, uid).then(x => current && setTexts(x), e => current && setProblem(failure(e).message));
    return () => {
      current = false;
    };
  }, [project, hidden, gen, uid, revision]);
  const make = useCallback(async () => (await api.sharedPreview(project, uid!)) ?? '', [project, uid, gen, revision]);

  const newest = useRef(0);
  newest.current = gen ?? 0;
  const inTurn = useTurns();
  const choose = async (i: number, part: Partial<Pick<SharedPart, 'on' | 'place' | 'to_all'>>) => {
    const p = {...view!.parts[i], ...part};
    try {
      const v = await inTurn(() => api.chooseShared(project, view!.search, i, p.on, p.place, p.to_all));
      // An answer may come after that to a later choice.
      if (v && v.gen > newest.current) onView(v);
    } catch (e) {
      setProblem(failure(e).message);
    }
  };
  const showLacking = async (i: number) => {
    try {
      const list = await run(t('Looking for the entries'), progress => api.lackingShared(project, view!.search, i, progress));
      if (!list) return;
      setLacking({part: i, list});
      setShow('lacking');
    } catch (e) {
      const f = failure(e);
      if (f.code !== 'cancelled') setProblem(f.message);
    }
  };

  if (!view) {
    return (
      <div className="empty">
        <p>{t('Finds styles, scripts and tags that entries have in common at their start and end, to move them into the templates.')}</p>
        <button className="primary" disabled={busy} onClick={onFind}>{t('Find shared parts')}</button> <button onClick={onEnd}>{t('Close')}</button>
      </div>
    );
  }
  const chosen = view.parts.filter(p => p.on).length;
  const changed = view.templates.find(x => x.part === template) ?? view.templates[0];
  const toggle = (v: View, name: ReactNode) => <button aria-pressed={show === v} onClick={() => setShow(v)}>{name}</button>;
  return (
    <>
      <div className="bar choose">
        <span className="grow" role="status">
          {say([
            t(view.parts.length ? 'Looked at {entries}.' : 'Nothing to move: the {entries} have nothing in common at their start or end.', {entries: entries(view.total)}),
            view.more > 0 && t('{n} rarer {n|style or script isn’t|styles and scripts aren’t} listed.', {n: view.more}),
            view.revision !== revision && t('The project was edited since the search.'),
          ])}
        </span>
        {view.parts.length > 0 && <button className="primary" disabled={busy || !chosen} onClick={() => void inTurn(onMove)}>{t('Move {n} {n|part|parts} into the templates', {n: chosen})}</button>}
        <button disabled={busy} onClick={onFind}>{t('Search again')}</button>
        <button onClick={onEnd}>{t('Close')}</button>
      </div>
      {problem && <p className="hint bad" role="alert">{problem}</p>}
      {view.parts.length > 0 && (
        <div className="found shared">
          <ul className="side parts" aria-label={t('Shared parts')}>
            {view.parts.map((p, i) => {
              const missing = p.lacking > 0 && !p.known && !p.to_all;
              const why = p.free ? undefined : missing ? t('Some entries don’t have it') : t('What is around it can’t be moved, because some entries don’t have that');
              return (
                <li key={i} className={p.on ? 'on' : ''}>
                  <label className="check" title={why}>
                    <input type="checkbox" checked={p.on} disabled={busy || !p.free} onChange={e => void choose(i, {on: e.target.checked})} />
                    <code>{p.start.trim()}{p.start && p.end && <span className="quiet"> … </span>}{p.end.trim()}</code>
                  </label>
                  <div className="where">
                    <span className="grow quiet">{t(p.lacking ? '{kind} in {n} of {entries}' : view.total === 1 ? '{kind} in the only entry' : '{kind} in all {entries}', {kind: KINDS[p.kind], n: p.entries, entries: entries(view.total)})}</span>
                    {p.places.length > 1 ? (
                      <select value={p.place} disabled={busy} aria-label={t('Moves to')} onChange={e => void choose(i, {place: e.target.value as SharedPlace})}>
                        {p.places.map(x => <option key={x} value={x}>{placeName(p, x)}</option>)}
                      </select>
                    ) : <span>{placeName(p, p.place)}</span>}
                  </div>
                  {p.lacking > 0 && (
                    <div className="where">
                      {!p.known && <label className="check"><input type="checkbox" checked={p.to_all} disabled={busy} onChange={e => void choose(i, {to_all: e.target.checked})} />{t('Also for the {entries} without it', {entries: entries(p.lacking)})}</label>}
                      <span className="grow" />
                      <button aria-pressed={show === 'lacking' && lacking?.part === i} disabled={busy} onClick={() => void showLacking(i)}>{t('Show {n|it|them}', {n: p.lacking})}</button>
                    </div>
                  )}
                  {why && !missing && <small>{t('{text}.', {text: why})}</small>}
                  {remarks(p).map(r => <small key={r}>{r}</small>)}
                </li>
              );
            })}
          </ul>
          <div className="editor">
            <div className="bar choose" role="group" aria-label={t('What to show')}>
              <b className="grow">{show === 'lacking' ? t('Entries without it') : show === 'templates' ? t('What the templates get') : entry?.headword}</b>
              {toggle('text', t('Text'))}
              {toggle('page', t('Preview'))}
              {toggle('templates', t('New templates'))}
            </div>
            {show === 'text' && (entry ? (
              <>
                <div className="sides"><span>{t('Now')}</span><span>{t('Then')}</span></div>
                <div className="text">{texts && <TextDiff mine={texts.before} theirs={texts.after} />}</div>
              </>
            ) : <p className="empty">{t('Choose an entry from the list.')}</p>)}
            {show === 'page' && (entry ? (
              <>
                <p className="hint">{t('The page with the new templates.')}</p>
                <div className="text">{!hidden && <Preview id={entry.uid} make={make} onLink={onLink} />}</div>
              </>
            ) : <p className="empty">{t('Choose an entry from the list.')}</p>)}
            {show === 'templates' && (changed ? (
              <>
                <div className="sides">
                  <span>{t('Now')}</span>
                  <span>
                    {view.templates.length > 1 ? <>{t('Then')} <select value={changed.part} aria-label={t('Changed template')} onChange={e => setTemplate(e.target.value)}>
                        {view.templates.map(x => <option key={x.part} value={x.part}>{names[x.part]}</option>)}
                      </select></> : t('Then: {name}', {name: names[changed.part]})}
                  </span>
                </div>
                <div className="text"><TextDiff mine={changed.before} theirs={changed.after} /></div>
              </>
            ) : <p className="empty">{t('No template would change.')}</p>)}
            {show === 'lacking' && lacking && (
              <div className="scroll">
                <p className="hint">{tx(view.parts[lacking.part].start ? '{code} isn’t at the start of these, or stands there in another way. Correct them and search again, or let them get it, too.' : '{code} isn’t at the end of these, or stands there in another way. Correct them and search again, or let them get it, too.', {code: <code>{view.parts[lacking.part].start || view.parts[lacking.part].end}</code>})}</p>
                <div className="table files" aria-label={t('Entries without it')}>
                  {lacking.list.first.map(([uid, headword]) => <button key={uid} className="line" onClick={() => onEntry(uid)}>{headword}</button>)}
                  {lacking.list.total === 0 && <div className="empty">{t('All entries have it now.')}</div>}
                </div>
                {lacking.list.total > lacking.list.first.length && <p className="hint">{t('These are the first {n} of {all}.', {n: lacking.list.first.length, all: lacking.list.total})}</p>}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
