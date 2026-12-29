// Finding and replacing in many entries: what would change is listed first, and can be left out.
import {useCallback, useEffect, useRef, useState} from 'react';
import {api, failure} from './api';
import {covers, marked, type Marks, size} from './selection';
import {TextDiff} from './TextEditor';
import type {FoundRow, FoundTexts, FoundView, Search} from './types';
import {type Keys, VirtualList} from './VirtualList';
import {count, entries} from './words';

export type Scope = 'all' | 'listed' | 'selected';
export type Asked = Omit<Search, 'only'>;

const id = (r: FoundRow) => r.entry;
const draw = (r: FoundRow) => (
  <>
    <span className={r.on ? 'head' : 'head to'}>{r.headword}{r.new !== null && <span className="to"> → {r.new}</span>}</span>
    {!r.on ? <span className="mark">Left out</span> : r.times > 1 && <span className="mark">{r.times.toLocaleString()}</span>}
  </>
);

export function Replace({project, found, searches, scope, listed, selected, revision, busy, onScope, onFind, onFound, onReplace, onEntry}: {
  project: string;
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
      const t = await api.foundTexts(project, g, marks.at);
      if (!current) return;
      // Something was left out meanwhile, which gave the list another number.
      if (!t && g !== gen.current) return get();
      setTexts(t);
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
      const f = await api.chooseFound(project, found.gen, marks.ranges, on);
      if (f) onFound(f);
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
      <form className="bar top" aria-label="Find and replace"
        onSubmit={e => {
          e.preventDefault();
          if (ready) find();
        }}>
        <label>Find<input value={asked.find} onChange={e => ask({find: e.target.value})} spellCheck={false} autoFocus /></label>
        <label>Replace with<input value={asked.with} onChange={e => ask({with: e.target.value})} spellCheck={false} /></label>
        <select value={asked.headwords ? 'headwords' : 'texts'} onChange={e => ask({headwords: e.target.value === 'headwords'})} aria-label="Search in">
          <option value="texts">In texts</option>
          <option value="headwords">In headwords</option>
        </select>
        <select value={scope} onChange={e => onScope(e.target.value as Scope)} aria-label="Entries to search">
          <option value="all">All entries</option>
          <option value="listed">Those the list shows ({listed.toLocaleString()})</option>
          <option value="selected" disabled={!selected}>Those selected in the list ({selected.toLocaleString()})</option>
        </select>
        <button className={found && !stale ? '' : 'primary'} disabled={!ready}>Find</button>
        <span className="options check">
          <label><input type="checkbox" checked={asked.match_case} onChange={e => ask({match_case: e.target.checked})} />Match case</label>
          <label><input type="checkbox" checked={asked.regex} onChange={e => ask({regex: e.target.checked})} />Regular expression</label>
          {asked.regex && <span className="quiet"><code>$1</code> or <code>{'${name}'}</code> is what a group found, <code>$$</code> a dollar sign, <code>\n</code> a line break</span>}
        </span>
      </form>
      {problem && <p className="hint bad" role="alert">{problem}</p>}
      {!found && <p className="empty">{asked.headwords ? 'Finds headwords that would change. Nothing is renamed yet.' : 'Finds entries whose text would change, in the text as you type it. Nothing is replaced yet.'}</p>}
      {found && (
        <>
          <div className="bar choose">
            <span className="grow" role="status">
              {found.total === 0 ? 'Nothing would change.' : found.headwords ? `Found in ${count(found.total, 'headword')}.` : `Found in ${entries(found.total)}.`}
              {found.unfit > 0 && ` Left out, because nothing or a line break would be left of the headword: ${entries(found.unfit)}.`}
              {found.revision !== revision && ' The project was edited since the search.'}
            </span>
            {found.headwords && found.total > 0 && (
              <span className="check"><label title="Unless another entry or a redirect has the old headword too"><input type="checkbox" checked={follow} onChange={e => setFollow(e.target.checked)} />Change the links and redirects that lead to them</label></span>
            )}
            {found.total > 0 && (
              <button className="primary" disabled={busy || stale || !found.chosen} title={stale ? 'You changed what to look for. Find it first.' : undefined} onClick={() => onReplace(follow)}>
                {found.headwords ? `Rename ${entries(found.chosen)}` : `Replace ${found.times.toLocaleString()} in ${entries(found.chosen)}`}
              </button>
            )}
          </div>
          {found.total > 0 && (
            <div className="found">
              <div className="side">
                <VirtualList label="Found" view={found} fetch={fetch} id={id} draw={draw} filter={String(searches)} selected={row?.entry ?? null} position={marks?.at ?? null} chosen={i => !!marks && covers(marks, i)} onSelect={select} onAll={all} onOpen={r => onEntry(r.entry)} />
                <footer>
                  {many > 1 && <span>{many.toLocaleString()} selected</span>}
                  <button onClick={() => void choose(false)} disabled={busy || !many}>Leave out</button>
                  <button onClick={() => void choose(true)} disabled={busy || !many}>Take in</button>
                </footer>
              </div>
              <div className="editor">
                {row && (
                  <div className="bar choose">
                    <b className="grow">{row.headword}</b>
                    <button onClick={() => onEntry(row.entry)}>Open the entry</button>
                  </div>
                )}
                {row && found.headwords && <p className="hint">Becomes “{row.new}”.</p>}
                {!found.headwords && <div className="sides"><span>Now</span><span>Then</span></div>}
                {!found.headwords && <div className="text">{texts && <TextDiff mine={texts.before} theirs={texts.after} />}</div>}
              </div>
            </div>
          )}
        </>
      )}
    </>
  );
}
