// Importing into the project: what a source would change, and what the author chooses for it.
import {open} from '@tauri-apps/plugin-dialog';
import {useCallback, useEffect, useRef, useState} from 'react';
import {api, failure} from './api';
import {Dialog} from './dialogs';
import {join, num, said, say, t, tx} from './i18n';
import {TextDiff} from './TextEditor';
import {type Link, Preview} from './Preview';
import {covers, marked, type Marks, size, useTurns} from './selection';
import {when} from './Snapshots';
import type {Choice, ComparedList, ComparedRow, ComparedTexts, ComparisonView, EarlierImport, Group, GroupCount, Match, Names, Outcome, SourceLook, SourceRelation} from './types';
import {type Keys, VirtualList} from './VirtualList';
import {redirects as countRedirects} from './words';

const GROUPS: Record<Group, [title: string, about: string]> = {
  conflict: [t('Conflicts'), t('The project and the source differ, and only you can say which is right. Yours stay unless you choose otherwise.')],
  'changed-in-source': [t('Changed in the source'), t('You didn’t change these, and the source has another text now.')],
  new: [t('New'), t('The project has nothing with this headword.')],
  'headword-exists': [t('New, headword exists'), t('The project has entries with this headword already. These would stand beside them.')],
  'changed-here': [t('Changed only here'), t('You changed these; the source is as it was.')],
  'deleted-here': [t('Deleted or left out here'), t('You deleted these, or left them out of an earlier import.')],
  gone: [t('Gone from the source'), t('The source doesn’t have these any more.')],
  same: [t('The same'), t('Nothing to do.')],
};
const REDIRECTS: Partial<Record<Group, string>> = {
  conflict: t('The project’s redirect with this key leads elsewhere.'),
  'changed-in-source': t('The source leads these to a place in the entry that the project doesn’t have.'),
  new: t('The project has no redirect with this key.'),
  gone: t('The source doesn’t have these any more.'),
};
const REASONS: Record<string, string> = {
  'both-changed': t('You changed this entry, and so did the source.'),
  'base-unknown': t('What was imported before can’t be compared with the texts of now, because the content type was changed.'),
  'no-base': t('The source doesn’t tell who changed this.'),
  unsure: t('This headword has another number of entries than before, so these two may not belong together.'),
  markup: t('The source’s text lacks the header or footer that this project puts around every entry.'),
  marker: t('The source’s text holds something that this project’s compact HTML would read as a style marker.'),
};
const CHOICES: Record<Choice, string> = {keep: t('Keep mine'), take: t('Take the source’s'), beside: t('Keep both'), delete: t('Delete')};
const SPECIAL: Partial<Record<Group, Partial<Record<Choice, string>>>> = {
  new: {keep: t('Leave out'), take: t('Add')},
  'headword-exists': {keep: t('Leave out'), take: t('Add'), beside: t('Add')},
  'deleted-here': {keep: t('Leave it out'), take: t('Bring it back')},
  gone: {keep: t('Keep')},
};
const nameOf = (g: Group, c: Choice) => SPECIAL[g]?.[c] ?? CHOICES[c];
const MARKS: Record<Choice, string> = {keep: '', take: t('Take'), beside: t('Both'), delete: t('Delete')};
const ADDS = (g: Group) => g === 'new' || g === 'headword-exists';

/** What an import changes, in words. */
export function inWords(o: Outcome): string {
  const parts = [t('{n} changed', {n: o.changed}), t('{n} new', {n: o.added}), t('{n} deleted', {n: o.deleted})];
  if (o.brought_back) parts.push(t('{n} brought back', {n: o.brought_back}));
  const redirects = o.redirects_added + o.redirects_changed + o.redirects_deleted;
  if (redirects) parts.push(countRedirects(redirects));
  if (o.media) parts.push(t('{n} media {n|file|files}', {n: o.media}));
  return join(parts);
}
const about = (i: EarlierImport) => t('{files} ({time})', {files: join(i.files), time: when(i.at)});

/** Asks for a file to import into a project. */
export const chooseSource = () =>
  open({title: t('Import into this project'), multiple: true, filters: [{name: t('Dictionary, source text or changes'), extensions: ['mdx', 'txt', 'odix', 'jsonl', 'json']}]});

/** Asks what a source is to the project. */
export function SourceDialog({files, look, onCompare, onClose}: {files: string[]; look: SourceLook; onCompare: (r: SourceRelation) => void; onClose: () => void}) {
  // Taking a new version for another dictionary, or the other way round, spoils the comparison:
  // without a hint there is no answer yet.
  const [kind, setKind] = useState<'newer' | 'other' | null>(look.newer !== null ? 'newer' : look.imports.length ? null : 'other');
  const [version, setVersion] = useState(look.newer ?? look.imports[0]?.number);
  const [cut, setCut] = useState(false);
  return (
    <Dialog title={t('Import into this project')} action={t('Compare')} ready={!!kind} onSubmit={() => onCompare(kind === 'newer' ? {kind, import: version} : {kind: 'other', cut_markup: cut})} onClose={onClose}>
      <p className="files">{files.map(f => <span key={f}>{f}</span>)}</p>
      {look.imports.length > 0 && (
        <label className="check">
          <input type="radio" name="kind" checked={kind === 'newer'} onChange={() => setKind('newer')} />
          {t('A newer version of what was imported before')}
        </label>
      )}
      {kind === 'newer' && (look.imports.length > 1 ? (
        <label>
          {t('Imported before')}
          <select value={version} onChange={e => setVersion(Number(e.target.value))}>
            {look.imports.map(i => <option key={i.number} value={i.number}>{about(i)}</option>)}
          </select>
        </label>
      ) : <p className="hint">{t('Imported before: {source}', {source: about(look.imports[0])})}</p>)}
      <label className="check">
        <input type="radio" name="kind" checked={kind === 'other'} onChange={() => setKind('other')} />
        {t('Another dictionary, to add all or a part of it')}
      </label>
      {kind === 'other' && (
        <label className="check">
          <input type="checkbox" checked={cut} onChange={e => setCut(e.target.checked)} />
          {t('Without the markup that all its entries share')}
        </label>
      )}
      <p className="hint">{t('Nothing changes yet: you see what is different, and choose.')}</p>
    </Dialog>
  );
}

function NameList({title, names}: {title: string; names: Names}) {
  if (!names.total) return null;
  return (
    <details>
      <summary>{t('{title}: {phase}', {title, phase: num(names.total)})}</summary>
      <div className="table files">
        {names.first.map(n => <div key={n} className="line"><span className="grow">{n}</span></div>)}
      </div>
      {names.total > names.first.length && <p className="hint">{t('The first {n} are listed.', {n: names.first.length})}</p>}
    </details>
  );
}

/** What is selected in the list, and the row that is shown. */
type Selection = Marks & {row: ComparedRow};

const rowId = (r: ComparedRow) => String(r.id);
const NOTHING: ComparedList = {gen: 0, total: 0, first: []};

export function Compare({project, content, view, hidden, revision, busy, matches, onChoices, onImport, onAgain, onEnd, onLink}: {
  project: string;
  content: string;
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
  onLink: (link: Link) => void;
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

  const inTurn = useTurns();
  const calls = useRef(0);
  // The calls that gave the list which is shown, and the one the backend has by now.
  const listed = useRef(0);
  const held = useRef(0);
  const load = async (g: typeof group, q: string, m: Match) => {
    const n = ++calls.current;
    if (!g) return;
    try {
      const l = await inTurn(async () => {
        if (n !== calls.current) return null;
        const l = await api.compared(project, g.redirects, g.group, q, m);
        held.current = n;
        return l;
      });
      if (!l || n !== calls.current) return;
      listed.current = n;
      gen.current = l.gen;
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
      const both = await api.comparedTexts(project, g, selection.at);
      if (!current) return;
      // Something was chosen meanwhile, which gave the list another number.
      if (!both && g !== gen.current) return get();
      setTexts(both);
    };
    get().catch(e => current && setProblem(failure(e).message));
    return () => {
      current = false;
    };
  }, [project, view.revision, group, shown, row?.id, revision]);

  const select = (r: ComparedRow, i: number, keys: Keys) => setSelection(s => ({...marked(s, i, keys), row: r}));
  const all = () => list.total > 0 && setSelection(s => ({ranges: [[0, list.total - 1]], from: 0, at: s?.at ?? 0, row: s?.row ?? list.first[0]}));
  const choose = async (c: Choice) => {
    if (!selection) return;
    const of = listed.current;
    try {
      const r = await inTurn(async () => {
        // The rows are the same after another choice, but not in another list.
        const r = of === held.current ? await api.choose(project, gen.current, selection.ranges, c) : null;
        if (!r) return null;
        gen.current = r.list.gen;
        setProblem(null);
        setList(r.list);
        onChoices(r.choices);
        return r;
      });
      if (!r) return;
      const at = selection.at;
      const now = r.list.first[at] ?? (await api.comparedRows(project, r.list.gen, at, 1))?.[0];
      if (now) setSelection(s => (s && s.at === at ? {...s, row: now} : s));
    } catch (e) {
      setProblem(failure(e).message);
    }
  };

  const draw = useCallback((r: ComparedRow) => {
    const adds = group && ADDS(group.group);
    const mark = adds ? (r.choice === 'keep' ? t('Left out') : t('Add')) : MARKS[r.choice];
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
        {g.chosen > 0 && g.chosen < g.total && <span className="quiet">{t('{n} of', {n: g.chosen})}</span>}
        <span className="quiet">{num(g.total)}</span>
      </button>
    );
  };
  const redirects = groups.filter(g => g.redirects);
  return (
    <>
      <aside hidden={hidden} className="compared" aria-label={t('Differences')}>
        <nav>
          <button aria-current={!group} onClick={() => showGroup(null)}><span className="grow">{t('Overview')}</span></button>
          {groups.some(g => !g.redirects) && <h3>{t('Entries')}</h3>}
          {groups.filter(g => !g.redirects).map(button)}
          {redirects.length > 0 && <h3>{t('Redirects')}</h3>}
          {redirects.map(button)}
        </nav>
        {group && (
          <>
            <div className="filter">
              <input type="search" value={query} onChange={e => filter(e.target.value, match)} placeholder={group.redirects ? t('Filter redirects') : t('Filter headwords')} aria-label={t('Filter differences')} aria-invalid={!!problem} spellCheck={false} />
              <select value={match} onChange={e => filter(query, e.target.value as Match)} aria-label={t('How differences match')}>
                {(Object.keys(matches) as Match[]).map(m => <option key={m} value={m}>{matches[m]}</option>)}
              </select>
              <button onClick={all} disabled={!list.total} title={t('All that the filter shows (Ctrl+A)')}>{t('Select all {n}', {n: list.total})}</button>
            </div>
            <VirtualList label={t('Differences')} view={list} fetch={fetch} id={rowId} draw={draw} filter={shown} selected={row ? rowId(row) : null} position={at ?? null} chosen={i => !!selection && covers(selection, i)} onSelect={select} onAll={all} />
          </>
        )}
      </aside>
      <section className="panel" hidden={hidden} role="tabpanel" aria-label={t('Comparison')}>
        <div className="bar top">
          <b className="grow">{join(view.files)}</b>
          <button onClick={onEnd} disabled={busy}>{t('Give up')}</button>
          <button className="primary" onClick={() => void inTurn(() => onImport(media, review))} disabled={busy || nothing}>{nothing ? t('Nothing to import') : t('Import: {what}', {what: inWords(total)})}</button>
        </div>
        {revision !== view.revision && (
          <p className="hint">{t('The project was edited since the comparison. When you import, entries are looked at again if that matters.')} <button onClick={onAgain} disabled={busy}>{t('Compare again')}</button></p>
        )}
        {problem && <p className="hint bad" role="alert">{problem}</p>}
        {!group && (
          <div className="scroll">
            <p className="hint">
              {say([
                view.follows && t('Compared as a newer version of {source}.', {source: about(view.follows)}),
                view.relation.kind === 'other' && t('Compared as another dictionary.'),
                view.relation.kind === 'own' && t('Changes to this dictionary itself.'),
                t('Choose for each group at the left what is taken; what is likely right is chosen already.'),
              ])}
            </p>
            {view.imported_before !== null && <p className="hint">{tx('{same} (import {n}).', {same: <b>{t('The same files were imported before')}</b>, n: view.imported_before})}</p>}
            <div className="table" aria-label={t('What is different')}>
              {groups.map(g => (
                <button key={`${g.redirects} ${g.group}`} className="line" onClick={() => showGroup(g)}>
                  <span className="grow">{g.redirects ? t('Redirects: {group}', {group: GROUPS[g.group][0]}) : GROUPS[g.group][0]}<br /><span className="quiet">{(g.redirects && REDIRECTS[g.group]) || GROUPS[g.group][1]}</span></span>
                  <span className="count">{g.chosen > 0 ? t('{n} of {all} chosen', {n: g.chosen, all: g.total}) : num(g.total)}</span>
                </button>
              ))}
              {groups.length === 0 && <div className="empty">{t('No differences in entries and redirects.')}</div>}
            </div>
            {(view.same_redirects > 0 || view.other_redirects > 0) && (
              <p className="hint">{t('Redirects that are the same: {same}. Only in this project, and staying: {other}.', {same: view.same_redirects, other: view.other_redirects})}</p>
            )}
            {view.media && (
              <>
                <h2>{t('Media')}</h2>
                <label className="hint check">
                  <input type="checkbox" checked={media} onChange={e => setMedia(e.target.checked)} />
                  {t('Import the source’s media, into a package of their own')}
                </label>
                <div className="hint">
                  <NameList title={t('New')} names={view.media.added} />
                  <NameList title={t('Take the place of the project’s')} names={view.media.replaced} />
                  <NameList title={t('Left out, because the project’s differ and stay in use')} names={view.media.kept} />
                  {!view.media.added.total && !view.media.replaced.total && !view.media.kept.total && t('The project has all of them.')}
                </div>
              </>
            )}
            {(view.unloaded.length > 0 || view.not_found.total > 0 || view.warnings.length > 0) && <h2>{t('To look at')}</h2>}
            {view.unloaded.length > 0 && <p className="hint">{tx('The source’s entries use styles or scripts that this project’s page head doesn’t load: {names}. Add them on the Templates tab if the entries need them.', {names: <code>{view.unloaded.join(', ')}</code>})}</p>}
            <div className="hint"><NameList title={t('Changes that fit nothing here')} names={view.not_found} /></div>
            {view.warnings.map((w, i) => <p key={i} className="hint">{said(w)}</p>)}
            <h2>{t('Afterwards')}</h2>
            <label className="hint check">
              <input type="checkbox" checked={review} onChange={e => setReview(e.target.checked)} />
              {t('Mark the entries that get a text from the source as “Review”')}
            </label>
          </div>
        )}
        {group && !row && <p className="empty">{query ? t('Nothing matches the filter.') : t('Nothing here.')}</p>}
        {group && row && (
          <>
            <div className="bar choose" role="group" aria-label={t('What to do')}>
              <b className="grow">{many > 1 ? t('{n} selected', {n: many}) : row.word}</b>
              {allowed.map(c => <button key={c} aria-pressed={many === 1 && row.choice === c} disabled={busy} onClick={() => void choose(c)}>{nameOf(group.group, c)}</button>)}
            </div>
            <p className="hint">{row.reason ? REASONS[row.reason] : (group.redirects && REDIRECTS[group.group]) || GROUPS[group.group][1]}</p>
            {group.redirects ? (
              <div className="table" aria-label={t('Redirect')}>
                <div className="line"><span className="setting-name">{t('This project')}</span><span className="grow">{row.here !== null ? `${row.word} → ${row.here}` : group.group === 'gone' ? `${row.word} → ${row.target}` : t('No redirect with this key')}</span></div>
                <div className="line"><span className="setting-name">{t('The source')}</span><span className="grow">{group.group === 'gone' ? t('No redirect with this key') : `${row.word} → ${row.target}`}</span></div>
              </div>
            ) : (
              <>
                <div className="sides">
                  <span>{texts && texts.mine === null ? t('This project: no entry') : t('This project')}</span>
                  <span>
                    {texts && texts.theirs === null ? t('The source: no entry') : t('The source')}
                    {texts?.theirs != null && <button aria-pressed={page} onClick={() => setPage(p => !p)}>{page ? t('Show the texts') : t('Preview the source’s')}</button>}
                  </span>
                </div>
                <div className="text">
                  <div className="monaco" hidden={page && texts?.theirs != null}>{texts && <TextDiff mine={texts.mine ?? ''} theirs={texts.theirs ?? ''} content={content} />}</div>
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
