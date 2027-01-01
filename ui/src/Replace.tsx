// Finding and replacing in many entries: what would change is listed first, and can be left out.
import {useCallback, useEffect, useRef, useState} from 'react';
import {api, failure} from './api';
import {num, say, t, tx} from './i18n';
import {covers, marked, type Marks, size, useTurns} from './selection';
import {TextDiff} from './TextEditor';
import type {FoundRow, FoundTexts, FoundView, Search} from './types';
import {type Keys, VirtualList} from './VirtualList';
import {entries} from './words';

export type Scope = 'all' | 'listed' | 'selected';
export type Asked = Omit<Search, 'only'>;

const id = (r: FoundRow) => r.entry;
const draw = (r: FoundRow) => (
  <>
    <span className={r.on ? 'head' : 'head to'}>{r.headword}{r.new !== null && <span className="to"> → {r.new}</span>}</span>
    {!r.on ? <span className="mark">{t('Left out')}</span> : r.times > 1 && <span className="mark">{num(r.times)}</span>}
  </>
);

export function Replace({project, content, found, searches, scope, listed, selected, revision, busy, onScope, onFind, onFound, onReplace, onEntry}: {
  project: string;
  content: string;
  found: FoundView | null;
  /** Goes up with every search. */
  searches: number;
  scope: Scope;
  /** How many entries the list shows and how many are selected in it. */
  listed: number;
  selected: number;
  revision: number;
  busy: boolean;
  onScope: (s: Scope) => void;
  onFind: (s: Asked) => void;
  onFound: (f: FoundView) => void;
  onReplace: (follow: boolean) => void;
  onEntry: (uid: string) => void;
}) {
  const [asked, setAsked] = useState<Asked>({find: '', with: '', regex: false, match_case: true, headwords: false});
  // What the results are of. They can't be replaced once something else is asked.
  const [answered, setAnswered] = useState('');
  const question = JSON.stringify([asked, scope]);
  const [follow, setFollow] = useState(true);
  const [marks, setMarks] = useState<(Marks & {row: FoundRow}) | null>(null);
  const [texts, setTexts] = useState<FoundTexts | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const gen = useRef(0);
  gen.current = found?.gen ?? 0;
  const inTurn = useTurns();
  const search = useRef(searches);
  search.current = searches;
  useEffect(() => {
    setMarks(found?.total ? {ranges: [[0, 0]], from: 0, at: 0, row: found.first[0]} : null);
    setProblem(null);
  }, [searches]);

  const row = marks?.row;
  useEffect(() => {
    if (!row || !found || found.headwords) return setTexts(null);
    let current = true;
    const get = async () => {
      const g = gen.current;
      const both = await api.foundTexts(project, g, marks.at);
      if (!current) return;
      // Something was left out meanwhile, which gave the list another number.
      if (!both && g !== gen.current) return get();
      setTexts(both);
    };
    get().catch(e => current && setProblem(failure(e).message));
    return () => {
      current = false;
    };
  }, [project, searches, row?.entry, revision]);

  const select = (r: FoundRow, i: number, keys: Keys) => setMarks(m => ({...marked(m, i, keys), row: r}));
  const all = () => found && found.total > 0 && setMarks(m => ({ranges: [[0, found.total - 1]], from: 0, at: m?.at ?? 0, row: m?.row ?? found.first[0]}));
  const choose = async (on: boolean) => {
    if (!marks || !found) return;
    try {
      await inTurn(async () => {
        // The rows are the same after another choice, but not after another search.
        const f = searches === search.current ? await api.chooseFound(project, gen.current, marks.ranges, on) : null;
        if (!f) return;
        gen.current = f.gen;
        onFound(f);
      });
    } catch (e) {
      setProblem(failure(e).message);
    }
  };
  const fetch = useCallback((gen: number, start: number, count: number) => api.foundRows(project, gen, start, count), [project]);

  const ask = (part: Partial<Asked>) => setAsked(a => ({...a, ...part}));
  const find = () => {
    setAnswered(question);
    onFind(asked);
  };
  const ready = !!asked.find && !busy && (scope !== 'selected' || selected > 0);
  const many = marks ? size(marks) : 0;
  const stale = answered !== question;
  return (
    <>
      <form className="bar top" aria-label={t('Find and replace')}
        onSubmit={e => {
          e.preventDefault();
          if (ready) find();
        }}>
        <label>{t('Find')}<input value={asked.find} onChange={e => ask({find: e.target.value})} spellCheck={false} autoFocus /></label>
        <label>{t('Replace with')}<input value={asked.with} onChange={e => ask({with: e.target.value})} spellCheck={false} /></label>
        <select value={asked.headwords ? 'headwords' : 'texts'} onChange={e => ask({headwords: e.target.value === 'headwords'})} aria-label={t('Search in')}>
          <option value="texts">{t('In texts')}</option>
          <option value="headwords">{t('In headwords')}</option>
        </select>
        <select value={scope} onChange={e => onScope(e.target.value as Scope)} aria-label={t('Entries to search')}>
          <option value="all">{t('All entries')}</option>
          <option value="listed">{t('Those the list shows ({n})', {n: listed})}</option>
          <option value="selected" disabled={!selected}>{t('Those selected in the list ({n})', {n: selected})}</option>
        </select>
        <button className={found && !stale ? '' : 'primary'} disabled={!ready}>{t('Find')}</button>
        <span className="options check">
          <label><input type="checkbox" checked={asked.match_case} onChange={e => ask({match_case: e.target.checked})} />{t('Match case')}</label>
          <label><input type="checkbox" checked={asked.regex} onChange={e => ask({regex: e.target.checked})} />{t('Regular expression')}</label>
          {asked.regex && <span className="quiet">{tx('{a} or {b} is what a group found, {c} a dollar sign, {d} a line break', {a: <code>$1</code>, b: <code>{'${name}'}</code>, c: <code>$$</code>, d: <code>\n</code>})}</span>}
        </span>
      </form>
      {problem && <p className="hint bad" role="alert">{problem}</p>}
      {!found && <p className="empty">{asked.headwords ? t('Finds headwords that would change. Nothing is renamed yet.') : t('Finds entries whose text would change, in the text as you type it. Nothing is replaced yet.')}</p>}
      {found && (
        <>
          <div className="bar choose">
            <span className="grow" role="status">
              {say([
                found.total === 0 ? t('Nothing would change.') : t('Found in {what}.', {what: found.headwords ? t('{n} {n|headword|headwords}', {n: found.total}) : entries(found.total)}),
                found.unfit > 0 && !found.headwords && t('Left out, because the text would no longer be JSON: {entries}.', {entries: entries(found.unfit)}),
                found.unfit > 0 && found.headwords && t('Left out, because nothing or a line break would be left of the headword: {entries}.', {entries: entries(found.unfit)}),
                found.revision !== revision && t('The project was edited since the search.'),
              ])}
            </span>
            {found.headwords && found.total > 0 && (
              <span className="check"><label title={t('Unless another entry or a redirect has the old headword too')}><input type="checkbox" checked={follow} onChange={e => setFollow(e.target.checked)} />{t('Change the links and redirects that lead to them')}</label></span>
            )}
            {found.total > 0 && (
              <button className="primary" disabled={busy || stale || !found.chosen} title={stale ? t('You changed what to look for. Find it first.') : undefined} onClick={() => void inTurn(() => onReplace(follow))}>
                {found.headwords ? t('Rename {entries}', {entries: entries(found.chosen)}) : t('Replace {n} in {entries}', {n: found.times, entries: entries(found.chosen)})}
              </button>
            )}
          </div>
          {found.total > 0 && (
            <div className="found">
              <div className="side">
                <VirtualList label={t('Found')} view={found} fetch={fetch} id={id} draw={draw} filter={String(searches)} selected={row?.entry ?? null} position={marks?.at ?? null} chosen={i => !!marks && covers(marks, i)} onSelect={select} onAll={all} onOpen={r => onEntry(r.entry)} />
                <footer>
                  {many > 1 && <span>{t('{n} selected', {n: many})}</span>}
                  <button onClick={() => void choose(false)} disabled={busy || !many}>{t('Leave out')}</button>
                  <button onClick={() => void choose(true)} disabled={busy || !many}>{t('Take in')}</button>
                </footer>
              </div>
              <div className="editor">
                {row && (
                  <div className="bar choose">
                    <b className="grow">{row.headword}</b>
                    <button onClick={() => onEntry(row.entry)}>{t('Open the entry')}</button>
                  </div>
                )}
                {row && found.headwords && <p className="hint">{t('Becomes “{headword}”.', {headword: row.new ?? ''})}</p>}
                {!found.headwords && <div className="sides"><span>{t('Now')}</span><span>{t('Then')}</span></div>}
                {!found.headwords && <div className="text">{texts && <TextDiff mine={texts.before} theirs={texts.after} content={content} />}</div>}
              </div>
            </div>
          )}
        </>
      )}
    </>
  );
}
