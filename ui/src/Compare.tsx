// Importing into the project: what a source would change, and what the author chooses for it.
import {open} from '@tauri-apps/plugin-dialog';
import {useCallback, useEffect, useRef, useState} from 'react';
import {api, failure} from './api';
import {Dialog} from './dialogs';
import {TextDiff} from './TextEditor';
import {Preview} from './Preview';
import {when} from './Snapshots';
import type {Choice, ComparedList, ComparedRow, ComparedTexts, ComparisonView, EarlierImport, Group, GroupCount, Match, Names, Outcome, SourceLook, SourceRelation} from './types';
import {type Keys, VirtualList} from './VirtualList';

const GROUPS: Record<Group, [title: string, about: string]> = {
  conflict: ['Conflicts', 'The project and the source differ, and only you can say which is right. Yours stay unless you choose otherwise.'],
  'changed-in-source': ['Changed in the source', 'You didn’t change these, and the source has another text now.'],
  new: ['New', 'The project has nothing with this headword.'],
  'headword-exists': ['New, headword exists', 'The project has entries with this headword already. These would stand beside them.'],
  'changed-here': ['Changed only here', 'You changed these; the source is as it was.'],
  'deleted-here': ['Deleted or left out here', 'You deleted these, or left them out of an earlier import.'],
  gone: ['Gone from the source', 'The source doesn’t have these any more.'],
  same: ['The same', 'Nothing to do.'],
};
const REDIRECTS: Partial<Record<Group, string>> = {
  conflict: 'The project’s redirect with this key leads elsewhere.',
  new: 'The project has no redirect with this key.',
  gone: 'The source doesn’t have these any more.',
};
const REASONS: Record<string, string> = {
  'both-changed': 'You changed this entry, and so did the source.',
  'base-unknown': 'What was imported before can’t be compared with the texts of now, because the content type was changed.',
  'no-base': 'The source doesn’t tell who changed this.',
  unsure: 'This headword has another number of entries than before, so these two may not belong together.',
  markup: 'The source’s text lacks the header or footer that this project puts around every entry.',
  marker: 'The source’s text holds something that this project’s compact HTML would read as a style marker.',
};
const CHOICES: Record<Choice, string> = {keep: 'Keep mine', take: 'Take the source’s', beside: 'Keep both', delete: 'Delete'};
const SPECIAL: Partial<Record<Group, Partial<Record<Choice, string>>>> = {
  new: {keep: 'Leave out', take: 'Add'},
  'headword-exists': {keep: 'Leave out', take: 'Add', beside: 'Add'},
  'deleted-here': {keep: 'Leave it out', take: 'Bring it back'},
  gone: {keep: 'Keep'},
};
const nameOf = (g: Group, c: Choice) => SPECIAL[g]?.[c] ?? CHOICES[c];
const MARKS: Record<Choice, string> = {keep: '', take: 'Take', beside: 'Both', delete: 'Delete'};
const ADDS = (g: Group) => g === 'new' || g === 'headword-exists';

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
/** What an import changes, in words. */
export function inWords(o: Outcome): string {
  const parts = [`${o.changed.toLocaleString()} changed`, `${o.added.toLocaleString()} new`, `${o.deleted.toLocaleString()} deleted`];
  if (o.brought_back) parts.push(`${o.brought_back.toLocaleString()} brought back`);
  const redirects = o.redirects_added + o.redirects_changed + o.redirects_deleted;
  if (redirects) parts.push(count(redirects, 'redirect'));
  if (o.media) parts.push(count(o.media, 'media file'));
  return parts.join(', ');
}
const about = (i: EarlierImport) => `${i.files.join(', ')} (${when(i.at)})`;

/** Asks for a file to import into a project. */
export const chooseSource = () =>
  open({title: 'Import into this project', multiple: true, filters: [{name: 'Dictionary, source text or changes', extensions: ['mdx', 'txt', 'odix', 'jsonl', 'json']}]});

/** Asks what a source is to the project. */
export function SourceDialog({files, look, onCompare, onClose}: {files: string[]; look: SourceLook; onCompare: (r: SourceRelation) => void; onClose: () => void}) {
  // Taking a new version for another dictionary, or the other way round, spoils the comparison:
  // without a hint there is no answer yet.
  const [kind, setKind] = useState<'newer' | 'other' | null>(look.newer !== null ? 'newer' : look.imports.length ? null : 'other');
  const [version, setVersion] = useState(look.newer ?? look.imports[0]?.number);
  const [cut, setCut] = useState(false);
  return (
    <Dialog title="Import into this project" action="Compare" ready={!!kind} onSubmit={() => onCompare(kind === 'newer' ? {kind, import: version} : {kind: 'other', cut_markup: cut})} onClose={onClose}>
      <p className="files">{files.map(f => <span key={f}>{f}</span>)}</p>
      {look.imports.length > 0 && (
        <label className="check">
          <input type="radio" name="kind" checked={kind === 'newer'} onChange={() => setKind('newer')} />
          A newer version of what was imported before
        </label>
      )}
      {kind === 'newer' && (look.imports.length > 1 ? (
        <label>
          Imported before
          <select value={version} onChange={e => setVersion(Number(e.target.value))}>
            {look.imports.map(i => <option key={i.number} value={i.number}>{about(i)}</option>)}
          </select>
        </label>
      ) : <p className="hint">Imported before: {about(look.imports[0])}</p>)}
      <label className="check">
        <input type="radio" name="kind" checked={kind === 'other'} onChange={() => setKind('other')} />
        Another dictionary, to add all or a part of it
      </label>
      {kind === 'other' && (
        <label className="check">
          <input type="checkbox" checked={cut} onChange={e => setCut(e.target.checked)} />
          Without the markup that all its entries share
        </label>
      )}
      <p className="hint">Nothing changes yet: you see what is different, and choose.</p>
    </Dialog>
  );
}

function NameList({title, names}: {title: string; names: Names}) {
  if (!names.total) return null;
  return (
    <details>
      <summary>{title}: {names.total.toLocaleString()}</summary>
      <div className="table files">
        {names.first.map(n => <div key={n} className="line"><span className="grow">{n}</span></div>)}
      </div>
      {names.total > names.first.length && <p className="hint">The first {names.first.length.toLocaleString()} are listed.</p>}
    </details>
  );
}

/** What is selected in the list: ranges of rows, and the row that is shown. */
interface Selection {
  ranges: [number, number][];
  /** Where a range started that Shift extends. */
  from: number;
  at: number;
  row: ComparedRow;
}
const covers = (s: Selection, i: number) => s.ranges.some(([a, b]) => a <= i && i <= b);
const size = (s: Selection) => s.ranges.reduce((n, [a, b]) => n + b - a + 1, 0);
/** Takes a row out of the ranges, or adds it. */
function toggled(ranges: [number, number][], i: number): [number, number][] {
  if (!ranges.some(([a, b]) => a <= i && i <= b)) return [...ranges, [i, i]];
  return ranges.flatMap(([a, b]): [number, number][] => (i < a || i > b ? [[a, b]] : ([[a, i - 1], [i + 1, b]] as [number, number][]).filter(([x, y]) => x <= y)));
}

const rowId = (r: ComparedRow) => String(r.id);
const NOTHING: ComparedList = {gen: 0, total: 0, first: []};

export function Compare({project, view, hidden, revision, busy, matches, onChoices, onImport, onAgain, onEnd, onLink}: {
  project: string;
  view: ComparisonView;
  hidden: boolean;
  /** The project's present one. */
  revision: number;
  busy: boolean;
  matches: Record<Match, string>;
  onChoices: (c: ComparisonView['choices']) => void;
  onImport: (media: boolean, review: boolean) => void;
  onAgain: () => void;
  onEnd: () => void;
  onLink: (link: string) => void;
}) {
  const {groups, outcome, writes} = view.choices;
  // Null is the overview.
  const [group, setGroup] = useState<Pick<GroupCount, 'redirects' | 'group'> | null>(null);
  const [query, setQuery] = useState('');
  const [match, setMatch] = useState<Match>('starts');
  const [list, setList] = useState<ComparedList>(NOTHING);
  const [shown, setShown] = useState('');
  const [selection, setSelection] = useState<Selection | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [texts, setTexts] = useState<ComparedTexts | null>(null);
  const [page, setPage] = useState(false);
  const [media, setMedia] = useState(true);
  const [review, setReview] = useState(false);
  const gen = useRef(0);
  gen.current = list.gen;

  const calls = useRef(0);
  const load = async (g: typeof group, q: string, m: Match) => {
    const n = ++calls.current;
    if (!g) return;
    try {
      const l = await api.compared(project, g.redirects, g.group, q, m);
      if (n !== calls.current) return;
      setProblem(null);
      setList(l);
      setShown(`${g.redirects} ${g.group} ${q && m} ${q}`);
      setSelection(l.first.length ? {ranges: [[0, 0]], from: 0, at: 0, row: l.first[0]} : null);
    } catch (e) {
      if (n === calls.current) setProblem(failure(e).message);
    }
  };
  const showGroup = (g: typeof group) => {
    setGroup(g);
    setList(NOTHING);
    setSelection(null);
    void load(g, query, match);
  };
  const filter = (q: string, m: Match) => {
    setQuery(q);
    setMatch(m);
    void load(group, q, m);
  };
  // After another comparison the group may be gone.
  const compared = useRef(view.revision);
  useEffect(() => {
    if (compared.current === view.revision) return;
    compared.current = view.revision;
    showGroup(groups.find(g => g.redirects === group?.redirects && g.group === group.group) ?? null);
  }, [view.revision]);

  const row = selection?.row;
  useEffect(() => {
    if (!row || group?.redirects) return setTexts(null);
    let current = true;
    const get = async () => {
      const g = gen.current;
      const t = await api.comparedTexts(project, g, selection.at);
      if (!current) return;
      // Something was chosen meanwhile, which gave the list another number.
      if (!t && g !== gen.current) return get();
      setTexts(t);
    };
    get().catch(e => current && setProblem(failure(e).message));
    return () => {
      current = false;
    };
  }, [project, view.revision, group, shown, row?.id, revision]);

  const select = (r: ComparedRow, i: number, keys: Keys) =>
    setSelection(s => {
      if (s && keys.shift) return {ranges: [[Math.min(s.from, i), Math.max(s.from, i)]], from: s.from, at: i, row: r};
      const ranges: [number, number][] = s && keys.ctrl ? toggled(s.ranges, i) : [[i, i]];
      return {ranges: ranges.length ? ranges : [[i, i]], from: i, at: i, row: r};
    });
  const all = () => list.total > 0 && setSelection(s => ({ranges: [[0, list.total - 1]], from: 0, at: s?.at ?? 0, row: s?.row ?? list.first[0]}));
  const choose = async (c: Choice) => {
    if (!selection) return;
    try {
      const r = await api.choose(project, list.gen, selection.ranges, c);
      if (!r) return;
      setProblem(null);
      setList(r.list);
      onChoices(r.choices);
      const at = selection.at;
      const now = r.list.first[at] ?? (await api.comparedRows(project, r.list.gen, at, 1))?.[0];
      if (now) setSelection(s => (s && s.at === at ? {...s, row: now} : s));
    } catch (e) {
      setProblem(failure(e).message);
    }
  };

  const draw = useCallback((r: ComparedRow) => {
    const adds = group && ADDS(group.group);
    const mark = adds ? (r.choice === 'keep' ? 'Left out' : 'Add') : MARKS[r.choice];
    return (
      <>
        <span className="head">{r.word}{r.target !== null && <span className="to"> → {r.target}</span>}</span>
        {mark && <span className={`mark ${r.choice === 'keep' ? '' : r.choice === 'delete' ? 'bad' : 'done'}`}>{mark}</span>}
      </>
    );
  }, [group]);
  const fetch = useCallback((gen: number, start: number, count: number) => api.comparedRows(project, gen, start, count), [project]);
  const at = selection?.at;
  const make = useCallback(async () => (await api.comparedPreview(project, gen.current, at!)) ?? '', [project, view.revision, shown, row?.id]);

  const many = selection ? size(selection) : 0;
  const allowed = row ? (group?.group === 'headword-exists' && row.allowed.includes('take') ? row.allowed.filter(c => c !== 'beside') : row.allowed) : [];
  const total = media ? outcome : {...outcome, media: 0};
  const nothing = !writes && !total.media;
  const button = (g: GroupCount) => {
    const current = g.redirects === group?.redirects && g.group === group.group;
    return (
      <button key={`${g.redirects} ${g.group}`} aria-current={current} onClick={() => showGroup(g)}>
        <span className="grow">{GROUPS[g.group][0]}</span>
        {g.chosen > 0 && g.chosen < g.total && <span className="quiet">{g.chosen.toLocaleString()} of</span>}
        <span className="quiet">{g.total.toLocaleString()}</span>
      </button>
    );
  };
  const redirects = groups.filter(g => g.redirects);
  return (
    <>
      <aside hidden={hidden} className="compared" aria-label="Differences">
        <nav>
          <button aria-current={!group} onClick={() => showGroup(null)}><span className="grow">Overview</span></button>
          {groups.some(g => !g.redirects) && <h3>Entries</h3>}
          {groups.filter(g => !g.redirects).map(button)}
          {redirects.length > 0 && <h3>Redirects</h3>}
          {redirects.map(button)}
        </nav>
        {group && (
          <>
            <div className="filter">
              <input type="search" value={query} onChange={e => filter(e.target.value, match)} placeholder={group.redirects ? 'Filter redirects' : 'Filter headwords'} aria-label="Filter differences" aria-invalid={!!problem} spellCheck={false} />
              <select value={match} onChange={e => filter(query, e.target.value as Match)} aria-label="How differences match">
                {(Object.keys(matches) as Match[]).map(m => <option key={m} value={m}>{matches[m]}</option>)}
              </select>
              <button onClick={all} disabled={!list.total} title="All that the filter shows (Ctrl+A)">Select all {list.total.toLocaleString()}</button>
            </div>
            <VirtualList label="Differences" view={list} fetch={fetch} id={rowId} draw={draw} filter={shown} selected={row ? rowId(row) : null} position={at ?? null} chosen={i => !!selection && covers(selection, i)} onSelect={select} onAll={all} />
          </>
        )}
      </aside>
      <section className="panel" hidden={hidden} role="tabpanel" aria-label="Comparison">
        <div className="bar top">
          <b className="grow">{view.files.join(', ')}</b>
          <button onClick={onEnd} disabled={busy}>Give up</button>
          <button className="primary" onClick={() => onImport(media, review)} disabled={busy || nothing}>{nothing ? 'Nothing to import' : `Import: ${inWords(total)}`}</button>
        </div>
        {revision !== view.revision && (
          <p className="hint">The project was edited since the comparison. When you import, entries are looked at again if that matters. <button onClick={onAgain} disabled={busy}>Compare again</button></p>
        )}
        {problem && <p className="hint bad" role="alert">{problem}</p>}
        {!group && (
          <div className="scroll">
            <p className="hint">
              {view.follows && `Compared as a newer version of ${about(view.follows)}.`}
              {view.relation.kind === 'other' && 'Compared as another dictionary.'}
              {view.relation.kind === 'own' && 'Changes to this dictionary itself.'}
              {' '}Choose for each group at the left what is taken; what is likely right is chosen already.
            </p>
            {view.imported_before !== null && <p className="hint"><b>The same files were imported before</b> (import {view.imported_before}).</p>}
            <div className="table" aria-label="What is different">
              {groups.map(g => (
                <button key={`${g.redirects} ${g.group}`} className="line" onClick={() => showGroup(g)}>
                  <span className="grow">{g.redirects && 'Redirects: '}{GROUPS[g.group][0]}<br /><span className="quiet">{(g.redirects && REDIRECTS[g.group]) || GROUPS[g.group][1]}</span></span>
                  <span className="count">{g.chosen > 0 ? `${g.chosen.toLocaleString()} of ${g.total.toLocaleString()} chosen` : g.total.toLocaleString()}</span>
                </button>
              ))}
              {groups.length === 0 && <div className="empty">No differences in entries and redirects.</div>}
            </div>
            {(view.same_redirects > 0 || view.other_redirects > 0) && (
              <p className="hint">Redirects that are the same: {view.same_redirects.toLocaleString()}. Only in this project, and staying: {view.other_redirects.toLocaleString()}.</p>
            )}
            {view.media && (
              <>
                <h2>Media</h2>
                <label className="hint check">
                  <input type="checkbox" checked={media} onChange={e => setMedia(e.target.checked)} />
                  Import the source’s media, into a package of their own
                </label>
                <div className="hint">
                  <NameList title="New" names={view.media.added} />
                  <NameList title="Take the place of the project’s" names={view.media.replaced} />
                  <NameList title="Left out, because the project’s differ and stay in use" names={view.media.kept} />
                  {!view.media.added.total && !view.media.replaced.total && !view.media.kept.total && 'The project has all of them.'}
                </div>
              </>
            )}
            {(view.unloaded.length > 0 || view.not_found.total > 0 || view.warnings.length > 0) && <h2>To look at</h2>}
            {view.unloaded.length > 0 && <p className="hint">The source’s entries use styles or scripts that this project’s page head doesn’t load: <code>{view.unloaded.join(', ')}</code>. Add them on the Templates tab if the entries need them.</p>}
            <div className="hint"><NameList title="Changes that fit nothing here" names={view.not_found} /></div>
            {view.warnings.map((w, i) => <p key={i} className="hint">{w}</p>)}
            <h2>Afterwards</h2>
            <label className="hint check">
              <input type="checkbox" checked={review} onChange={e => setReview(e.target.checked)} />
              Mark the entries that get a text from the source as “Review”
            </label>
          </div>
        )}
        {group && !row && <p className="empty">{query ? 'Nothing matches the filter.' : 'Nothing here.'}</p>}
        {group && row && (
          <>
            <div className="bar choose" role="group" aria-label="What to do">
              <b className="grow">{many > 1 ? `${many.toLocaleString()} selected` : row.word}</b>
              {allowed.map(c => <button key={c} aria-pressed={many === 1 && row.choice === c} disabled={busy} onClick={() => void choose(c)}>{nameOf(group.group, c)}</button>)}
            </div>
            <p className="hint">{row.reason ? REASONS[row.reason] : (group.redirects && REDIRECTS[group.group]) || GROUPS[group.group][1]}</p>
            {group.redirects ? (
              <div className="table" aria-label="Redirect">
                <div className="line"><span className="setting-name">This project</span><span className="grow">{row.here !== null ? `${row.word} → ${row.here}` : group.group === 'gone' ? `${row.word} → ${row.target}` : 'No redirect with this key'}</span></div>
                <div className="line"><span className="setting-name">The source</span><span className="grow">{group.group === 'gone' ? 'No redirect with this key' : `${row.word} → ${row.target}`}</span></div>
              </div>
            ) : (
              <>
                <div className="sides">
                  <span>This project{texts && texts.mine === null && ': no entry'}</span>
                  <span>
                    The source{texts && texts.theirs === null && ': no entry'}
                    {texts?.theirs != null && <button aria-pressed={page} onClick={() => setPage(p => !p)}>{page ? 'Show the texts' : 'Preview the source’s'}</button>}
                  </span>
                </div>
                <div className="text">
                  <div className="monaco" hidden={page && texts?.theirs != null}>{texts && <TextDiff mine={texts.mine ?? ''} theirs={texts.theirs ?? ''} />}</div>
                  {page && !hidden && texts?.theirs != null && <Preview id={`${view.revision} ${row.id}`} make={make} onLink={onLink} />}
                </div>
              </>
            )}
          </>
        )}
      </section>
    </>
  );
}
