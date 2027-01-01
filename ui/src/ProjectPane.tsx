// An open project: its list, what is being edited and the preview.
import {ask} from '@tauri-apps/plugin-dialog';
import {type ReactNode, type Ref, useCallback, useEffect, useImperativeHandle, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {api, failure, type Job} from './api';
import type {Places} from './App';
import {Check} from './Check';
import {chooseSource, Compare, inWords, SourceDialog} from './Compare';
import {Contents} from './Contents';
import {NewEntry, NewView} from './dialogs';
import {EntryList, STATUS} from './EntryList';
import type {Status as PaneStatus} from './Explorer';
import {join, said, say, t, tx} from './i18n';
import {Icon} from './Icon';
import {JobBar, useJob} from './jobs';
import {useKeep} from './keep';
import {useLive} from './live';
import {Media} from './Media';
import {type Link, Preview} from './Preview';
import {NotYet, PublishDialog, remarks, today} from './Publish';
import {Redirects} from './Redirects';
import {RenameDialog} from './Rename';
import {type Asked, Replace, type Scope} from './Replace';
import {covers, marked, type Marks, size} from './selection';
import {Settings, type SettingsHandle} from './Settings';
import {Shared} from './Shared';
import {Snapshots, when} from './Snapshots';
import {type At, type Doc, setSchema, TextEditor} from './TextEditor';
import type {BulkDone, Changed, CheckResult, ComparisonView, Draft, EntryDetail, FoundView, Generation, JobProgress, LinkedTo, LinksView, ListView, Match, ProjectState, PublishCheck, PublishChoices, Recovered, Row, Rows, SharedView, SourceLook, SourceRelation, Status, TextProblem, Unsaved} from './types';
import type {Keys, ListHandle} from './VirtualList';
import {entries, followed, leading, nodes, noticed, redirects, trees} from './words';

export interface ProjectHandle {
  /** Saves everything that is being edited. False when that failed; the reason is then shown. */
  save: () => Promise<boolean>;
}

const TABS = {entry: t('Entry'), redirects: t('Redirects'), contents: t('Contents'), replace: t('Replace'), templates: t('Templates'), media: t('Media'), settings: t('Settings'), check: t('Check'), compare: t('Comparison'), shared: t('Shared parts')};
type Tab = keyof typeof TABS;
/** The shared parts of every page, and where they go. */
const PARTS: Record<string, string> = {
  page_head: t('In the page’s head: styles and scripts'),
  body_header: t('Before all entries of a page'),
  body_footer: t('After all entries of a page'),
  entry_header: t('Before each entry'),
  entry_footer: t('After each entry'),
};
/** The views, which make HTML of entries in JSON, are parts under this name and their own. */
const VIEWS = 'views/';
const [ENTRY_VIEW, SCHEMA] = [`${VIEWS}entry.html`, `${VIEWS}schema.json`];
const isView = (part: string) => part.startsWith(VIEWS);
const partName = (part: string) => PARTS[part] ?? (part === ENTRY_VIEW ? t('View of every entry: {name}', {name: 'entry.html'}) : part === SCHEMA ? t('What entries have to look like: {name}', {name: 'schema.json'}) : t('View {name}', {name: part.slice(VIEWS.length)}));
/** How a headword has to match the filter. */
const MATCHES: Record<Match, string> = {starts: t('Starts with'), contains: t('Contains'), ends: t('Ends with'), exact: t('Exact'), regex: t('Regex')};
/** Minutes between snapshots while the project is open. */
const SNAPSHOT_EVERY = 30;
const OLD_LIST = {code: 'old-list', message: t('The list has changed meanwhile. Nothing was done; select the entries again.')};

const shownOf = (shown: string, n: number) => (n > 0 ? t('{entries}, {redirects}', {entries: shown, redirects: redirects(n)}) : shown);
const draftOf = (e: EntryDetail): Draft => ({uid: e.uid, headword: e.headword, status: e.status, text: e.text});
const differs = (d: Draft, e: EntryDetail) => d.headword !== e.headword || d.status !== e.status || d.text !== e.text;
/** Line breaks at the end of a template don't count: they aren't saved. */
const bare = (text: string) => text.replace(/[\r\n]+$/, '');
type Texts = Record<string, string>;
const changedParts = (saved: Texts, texts: Texts) => Object.keys(texts).filter(p => bare(texts[p]) !== (saved[p] ?? ''));

export function ProjectPane({project, first, list, active, shared, commands, status: bottom, onRenamed, onStatus, ref}: Places & {
  project: string;
  first: ProjectState;
  list: ListView;
  /** Whether it is in view. */
  active: boolean;
  /** Goes up when files of a library were changed. */
  shared: number;
  /** The title may be another one now. */
  onRenamed: () => void;
  onStatus: (s: PaneStatus) => void;
  ref?: Ref<ProjectHandle>;
}) {
  const [state, setState] = useState(first);
  const [view, viewRef, setView] = useLive(list);
  const [query, setQuery] = useState('');
  const [match, setMatch] = useState<Match>('starts');
  // Why the filter can't be used, such as half a regular expression. The list stays as it was.
  const [filterProblem, setFilterProblem] = useState<string | null>(null);
  const filters = useRef(0);
  const [viewFilter, setViewFilter] = useState('');
  const [status, setStatus] = useState<Status | null>(null);
  // `entry` is what is saved, `draft` what is in the editor.
  const [entry, entryRef, setEntry] = useLive<EntryDetail | null>(null);
  const [draft, draftRef, setDraft] = useLive<Draft | null>(null);
  const [doc, docRef, setDoc] = useLive<Doc>({text: ''});
  // What the list marks: at once, while the entry itself may still be loading.
  const [picked, pickedRef, setPicked] = useLive<{uid: string; position: number | null} | null>(null);
  // Several selected rows, of the list with this number. The editor keeps its entry meanwhile.
  const [marks, marksRef, setMarks] = useLive<(Marks & {gen: number}) | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [built, setBuilt] = useState<Generation | null>(null);
  // Whether what the last build left out was read.
  const [leftSeen, setLeftSeen] = useState(false);
  const [profile, setProfile] = useState(first.default_profile);
  const [publishing, setPublishing] = useState(false);
  // What was built and has problems, until the author decides, and where the last one was put.
  const [ready, setReady] = useState<{check: PublishCheck; to: string} | null>(null);
  const [published, setPublished] = useState<{folder: string; remarks: string} | null>(null);
  const {job, run} = useJob();
  const listRef = useRef<ListHandle<Row>>(null);
  const filterRef = useRef<HTMLInputElement>(null);

  const [tab, setTab] = useState<Tab>('entry');
  const [visited, setVisited] = useState<Set<Tab>>(new Set(['entry']));
  // Like `entry` and `draft`: what the files hold, and what was typed.
  const [templates, templatesRef, setTemplates] = useLive<Texts>({});
  const [texts, textsRef, setTexts] = useLive<Texts>({});
  const [part, partRef, setPart] = useLive(first.content === 'json' ? ENTRY_VIEW : 'entry_header');
  const [addingView, setAddingView] = useState(false);
  const [partDoc, partDocRef, setPartDoc] = useLive<Doc>({text: ''});
  const settings = useRef<SettingsHandle>(null);
  const [settingsDirty, setSettingsDirty] = useState(false);
  const [settingsVersion, setSettingsVersion] = useState(0);
  const [redirectQuery, setRedirectQuery] = useState('');
  const [contentsQuery, setContentsQuery] = useState('');
  const [node, setNode] = useState<{uid: string | null} | null>(null);
  const [checked, setChecked] = useState<{result: CheckResult; revision: number} | null>(null);
  // Goes up when something other than the entry changes the page.
  const [page, setPage] = useState(0);
  const sharedShown = useRef(shared);
  useEffect(() => {
    if (sharedShown.current === shared) return;
    sharedShown.current = shared;
    setPage(n => n + 1);
  }, [shared]);
  const [recovered, setRecovered] = useState<Recovered[]>([]);
  const [snapshots, setSnapshots] = useState(false);
  // A source that is to be imported: what it may be, and then how it compares.
  const [source, setSource] = useState<{files: string[]; look: SourceLook} | null>(null);
  const [comparison, comparisonRef, setComparison] = useLive<ComparisonView | null>(null);
  const comparisons = useRef(0);
  const [note, setNote] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{entry: EntryDetail; typed: string} | null>(null);
  // Headwords that were renamed by typing, to which links still lead although nothing has them any more.
  const [left, setLeft] = useState<{from: string; to: string; links: LinksView}[]>([]);
  const [found, setFound] = useState<FoundView | null>(null);
  const [searches, setSearches] = useState(0);
  const [scope, setScope] = useState<Scope>('all');
  // Its tab is there from the first search until it is closed.
  const [sharing, setSharing] = useState<{view: SharedView | null} | null>(null);

  const entryDirty = !!entry && !!draft && differs(draft, entry);
  const partsDirty = changedParts(templates, texts);
  const dirty = entryDirty || partsDirty.length > 0 || settingsDirty;
  const writable = state.writable;
  const unsaved: Unsaved[] = partsDirty.map(p => ({kind: 'template', part: p, text: texts[p]}));
  if (draft && entryDirty) unsaved.push({kind: 'entry', draft});
  useEffect(() => onStatus({dirty, busy: !!job}), [dirty, !job]);
  const keep = useKeep(project, writable ? unsaved : [], setProblem);

  // One change after the other, so that each starts from what the one before it left.
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const act = useCallback((f: () => Promise<void>): Promise<boolean> => {
    const r = queue.current.then(async () => {
      try {
        setProblem(null);
        setNote(null);
        await f();
        return true;
      } catch (e) {
        const f = failure(e);
        if (f.code !== 'cancelled') setProblem(f.message);
        // Whatever was picked, this entry is still in the editor.
        const e2 = entryRef.current;
        const position = e2 && (await api.position(project, e2.uid).catch(() => null));
        setPicked(e2 && {uid: e2.uid, position});
        return false;
      }
    });
    queue.current = r;
    return r;
  }, []);

  const showEntry = (e: EntryDetail | null, position: number | null) => {
    setEntry(e);
    setDraft(e && draftOf(e));
    setDoc({text: e?.text ?? ''});
    setPicked(e && {uid: e.uid, position});
  };
  const newerView = (v: ListView) => {
    if (v.gen > viewRef.current.gen) setView(v);
  };
  const changed = (r: Changed) => {
    setState(r.state);
    newerView(r.list);
  };
  const saveEntry = async () => {
    const [d, e] = [draftRef.current, entryRef.current];
    if (!d || !e || !differs(d, e)) return;
    const [before, place, m] = [viewRef.current, pickedRef.current, marksRef.current];
    const r = await api.save(project, d);
    changed(r);
    // With the entry still in its place, all others are in theirs.
    if (m?.gen === before.gen && r.list.total === before.total && place?.uid === d.uid && place.position === r.position) setMarks({...m, gen: r.list.gen});
    if (d.headword !== e.headword) void lookForLinks(e.headword, d.headword);
    // The text stays in the editor as it is, with what was typed meanwhile and the undo steps.
    setEntry(r.entry);
    setPicked({uid: d.uid, position: r.position});
  };
  /** After a rename by typing: whether links still lead to the old headword, and to nothing. */
  const lookForLinks = async (from: string, to: string) => {
    setLeft(all => all.filter(l => l.from !== to).map(l => (l.to === from ? {...l, to} : l)));
    // It isn't what the author asked for, so nothing is said when it fails.
    const links = await api.linksTo(project, from, () => {}).result.catch(() => null);
    if (links && !links.entries && !links.is_redirect && links.links + links.redirects > 0) setLeft(all => [...all.filter(l => l.from !== from), {from, to, links}]);
  };
  const saveTemplates = async () => {
    for (const p of changedParts(templatesRef.current, textsRef.current)) {
      const text = await api.saveTemplate(project, {part: p, text: textsRef.current[p]}, templatesRef.current[p]);
      setTemplates({...templatesRef.current, [p]: text});
      setPage(n => n + 1);
    }
  };
  const saveNow = async () => {
    await saveEntry();
    await saveTemplates();
  };
  const save = async () => {
    const saved = await act(async () => {
      await saveNow();
      await settings.current?.save();
    });
    await keep();
    return saved;
  };
  useImperativeHandle(ref, () => ({save}));

  // Changes to many entries, and undoing them, leave these tabs in view.
  const stays = tab === 'replace' || tab === 'shared';
  // Here the entry chosen in the list is what templates are seen with.
  const seenWith = tab === 'templates' || (tab === 'shared' && !!sharing?.view);
  const show = (to: Tab) => {
    setTab(to);
    setVisited(v => (v.has(to) ? v : new Set(v).add(to)));
  };
  /** Saves, makes the change and shows what it leads to. Nothing happened when it gives null. */
  const change = (f: () => Promise<Changed | null>) =>
    act(async () => {
      await saveNow();
      const r = await f();
      if (!r) return;
      changed(r);
      if (r.templates_changed) await templatesMoved();
      if (r.media_left) setNote(t('The import is undone, but its media are still in {path}. If you don’t want them, remove that package on the Media tab.', {path: r.media_left}));
      if (r.entries_changed) {
        showEntry(r.entry, r.position);
        if (!stays) show('entry');
      } else if (!stays) show(r.contents_changed ? 'contents' : 'redirects');
      if (r.contents_changed) setNode({uid: r.node});
    });
  const showNode = (uid: string) => {
    setContentsQuery('');
    setNode({uid});
    show('contents');
  };
  const importContents = (file: string) => act(async () => {
    await saveNow();
    const r = await run(t('Importing contents trees'), progress => api.importContents(project, file, progress));
    changed(r.changed);
    setContentsQuery('');
    setNode({uid: null});
    setNote(say([t('Imported {trees} with {nodes}.', {trees: trees(r.report.trees), nodes: nodes(r.report.nodes)}), noticed(r.report)]));
  });
  const exportContents = (file: string) => act(async () => {
    const lost = await api.exportContents(project, file);
    setNote(say([t('The contents trees are in {path}.', {path: file}), lost.length > 0 && t('The file can’t have all of it as it is here: {list}.', {list: join(lost.slice(0, 5).map(said)) + (lost.length > 5 ? '…' : '')})]));
  });
  const removeContents = () => void change(() => run(t('Deleting'), progress => api.removeContents(project, progress)));

  /** Reads the files again. What was typed into other parts stays, unless `all`. */
  const loadTemplates = async (all: boolean) => {
    const files: Texts = Object.fromEntries((await api.templates(project)).map(x => [x.part, x.text]));
    const typed = all ? [] : changedParts(templatesRef.current, textsRef.current);
    const old = textsRef.current[partRef.current] ?? '';
    // What was typed keeps the text it was based on, so that saving it notices another change.
    const parts = [...Object.keys(files), ...typed.filter(p => !(p in files))];
    setTemplates(Object.fromEntries(parts.map(p => [p, typed.includes(p) ? templatesRef.current[p] : files[p]])));
    setTexts(Object.fromEntries(parts.map(p => [p, typed.includes(p) ? textsRef.current[p] : files[p]])));
    // The view may be gone, or all views, when the entries are no longer in JSON.
    if (!(partRef.current in textsRef.current)) setPart(ENTRY_VIEW in files ? ENTRY_VIEW : 'entry_header');
    if (textsRef.current[partRef.current] !== old) setPartDoc({text: textsRef.current[partRef.current]});
  };
  /** Follows templates that were changed together with entries. */
  const templatesMoved = async () => {
    await loadTemplates(false);
    setPage(n => n + 1);
  };
  const showPart = (p: string) => {
    setPart(p);
    setPartDoc({text: textsRef.current[p] ?? ''});
  };
  const addView = (name: string) => {
    setAddingView(false);
    const p = VIEWS + name;
    setTemplates({...templatesRef.current, [p]: ''});
    setTexts({...textsRef.current, [p]: ''});
    showPart(p);
  };
  const removeView = () => act(async () => {
    const [p, text] = [partRef.current, templatesRef.current[partRef.current]];
    // One that was never saved has no file.
    if (text) {
      if (!(await ask(t('Delete the view {name}? Undo doesn’t bring it back, but a snapshot does.', {name: p.slice(VIEWS.length)}), {title: 'ODIX Studio', kind: 'warning', okLabel: t('Delete'), cancelLabel: t('Cancel')}))) return;
      await api.takeSnapshot(project, false, null);
      await api.saveTemplate(project, {part: p, text: ''}, text);
    }
    const without = (x: Texts) => Object.fromEntries(Object.entries(x).filter(([k]) => k !== p));
    setTemplates(without(templatesRef.current));
    setTexts(without(textsRef.current));
    await loadTemplates(false);
    setPage(n => n + 1);
  });
  // The editors need the schema, and the views show what is wrong with them, from the start.
  const json = state.content === 'json';
  useEffect(() => {
    if (json) void act(() => loadTemplates(false));
  }, [json]);
  useEffect(() => setSchema(project, (json && texts[SCHEMA]) || ''), [json, texts[SCHEMA]]);
  useEffect(() => () => setSchema(project, ''), []);
  const openTab = (to: Tab) => {
    show(to);
    if (to !== 'templates') return;
    void act(async () => {
      await loadTemplates(false);
      await showSome();
    });
  };
  const revertPart = () => {
    const p = partRef.current;
    void act(async () => {
      setTexts({...textsRef.current, [p]: templatesRef.current[p]});
      await loadTemplates(false);
      setPartDoc({text: textsRef.current[p]});
      setPage(n => n + 1);
    });
  };

  /** Shows the project anew after more than single entries changed. */
  const refresh = async () => {
    const uid = entryRef.current?.uid;
    const [s, l, e] = await Promise.all([api.state(project), api.list(project), uid ? api.entry(project, uid) : null]);
    const position = e && (await api.position(project, e.uid));
    setState(s);
    setQuery('');
    filters.current++;
    setFilterProblem(null);
    setStatus(null);
    setViewFilter(`refreshed ${l.gen}`);
    setView(l);
    // What was typed since then stays.
    if (!draftRef.current || !entryRef.current || !e || !differs(draftRef.current, entryRef.current)) showEntry(e, position);
    setPage(n => n + 1);
    onRenamed();
  };
  /** Entries may have been changed although writing the templates failed. */
  const afterFailure = async () => {
    await loadTemplates(false);
    await refresh();
  };
  const restore = (name: string) => {
    setSnapshots(false);
    void act(async () => {
      await saveNow();
      try {
        await run(t('Going back to the snapshot'), progress => api.restoreSnapshot(project, name, progress));
      } finally {
        await loadTemplates(true);
        await refresh();
        setSettingsVersion(n => n + 1);
      }
    });
  };

  useEffect(() => {
    if (!first.writable) return;
    api.recovered(project).then(setRecovered, e => setProblem(failure(e).message));
    const snapshot = (after: number) => void api.takeSnapshot(project, false, after).catch(e => setProblem(t('No snapshot could be made: {problem}', {problem: failure(e).message})));
    snapshot(60);
    const timer = setInterval(() => snapshot(SNAPSHOT_EVERY - 1), SNAPSHOT_EVERY * 60_000);
    return () => clearInterval(timer);
  }, [project]);
  const forgetRecovered = async (r: Recovered) => {
    await api.forgetRecovered(project, r.id);
    setRecovered(all => all.filter(x => x.id !== r.id));
  };
  /** Puts a text from before the crash into the editor, where it can be saved or reverted. */
  const takeBack = (r: Recovered) =>
    act(async () => {
      await saveNow();
      const item = r.item;
      let back: Unsaved = item;
      if (item.kind === 'template') {
        await loadTemplates(false);
        setTexts({...textsRef.current, [item.part]: item.text});
        showPart(item.part);
        show('templates');
      } else {
        let uid = item.draft.uid;
        if (r.exists) {
          const [e, position] = await Promise.all([api.entry(project, uid), api.position(project, uid)]);
          showEntry(e, position);
        } else {
          const c = await api.add(project, item.draft.headword);
          changed(c);
          showEntry(c.entry, c.position);
          uid = c.entry!.uid;
        }
        wanted.current = uid;
        back = {kind: 'entry', draft: {...item.draft, uid}};
        setDraft(back.draft);
        setDoc({text: back.draft.text});
        show('entry');
      }
      // Kept anew before the old file goes.
      await api.keepDraft(project, back);
      await forgetRecovered(r);
    });

  /** Makes a change to the selected rows. */
  const changeMarked = (title: string, f: (rows: Rows, show: string | null, progress: (p: JobProgress) => void) => Job<Changed | null>) =>
    act(async () => {
      await saveNow();
      const [m, v] = [marksRef.current, viewRef.current];
      if (m?.gen !== v.gen) throw OLD_LIST;
      const r = await run(title, progress => f({gen: m.gen, ranges: m.ranges}, entryRef.current?.uid ?? null, progress));
      if (!r) throw OLD_LIST;
      changed(r);
      setMarks(r.list.total === v.total ? {...m, gen: r.list.gen} : null);
      showEntry(r.entry, r.position);
    });
  const startRename = () => act(async () => {
    const [d, e] = [draftRef.current, entryRef.current];
    if (!d || !e) return;
    // What was typed into the field is the new headword; saving it would rename without the links.
    if (d.headword !== e.headword) setDraft({...d, headword: e.headword});
    await saveNow();
    setRenaming({entry: entryRef.current!, typed: d.headword});
  });
  /** Shows what became of the entries and links after a change to many of them. */
  const doneMany = (r: BulkDone, what: string) => {
    changed(r.changed);
    showEntry(r.changed.entry, r.changed.position);
    setPage(n => n + 1);
    setNote(say([what, followed(r)]) || t('Nothing had to be changed.'));
  };
  const rename = (uid: string, headword: string, all: boolean, follow: boolean) => {
    setRenaming(null);
    void act(async () => {
      const r = await run(t('Renaming'), progress => api.rename(project, uid, headword, all, follow, progress));
      doneMany(r, r.entries ? t('Renamed {entries} to “{headword}”.', {entries: entries(r.entries), headword}) : '');
    });
  };
  const relink = (from: string, to: string) => act(async () => {
    await saveNow();
    doneMany(await run(t('Changing links'), progress => api.relink(project, from, to, entryRef.current?.uid ?? null, progress)), '');
    setLeft(all => all.filter(l => l.from !== from));
  });

  const find = (asked: Asked) => act(async () => {
    await saveNow();
    const [v, m] = [viewRef.current, marksRef.current];
    const ranges = scope === 'selected' ? (m?.gen === v.gen ? m.ranges : null) : v.total ? [[0, v.total - 1] as [number, number]] : [];
    if (!ranges) throw OLD_LIST;
    setFound(null);
    const f = await run(t('Searching'), progress => api.search(project, {...asked, only: scope === 'all' ? null : {gen: v.gen, ranges}}, progress));
    if (!f) throw OLD_LIST;
    setFound(f);
    setSearches(n => n + 1);
  });
  const replaceFound = (follow: boolean) => act(async () => {
    await saveNow();
    const r = await run(t('Replacing'), progress => api.replaceFound(project, follow, entryRef.current?.uid ?? null, progress));
    if (r.again) {
      setFound(r.again);
      setSearches(n => n + 1);
      setNote(t('Nothing was changed yet: entries were edited since the search, so it was made again. What you left out still is. Look at the list, then go on.'));
      return;
    }
    const renamed = found!.headwords;
    setFound(null);
    doneMany(r.done!, renamed ? t('Renamed {entries}.', {entries: entries(r.done!.entries)}) : t('Replaced {n} in {entries}.', {n: r.done!.times, entries: entries(r.done!.entries)}));
  });

  const findShared = () => act(async () => {
    await saveNow();
    const view = await run(t('Looking for shared parts'), progress => api.findShared(project, progress));
    setSharing({view});
    show('shared');
    await showSome();
  });
  const moveShared = () => act(async () => {
    await saveNow();
    try {
      const r = await run(t('Moving shared parts'), progress => api.moveShared(project, entryRef.current?.uid ?? null, progress));
      if (r.again) {
        setSharing({view: r.again});
        setNote(t('Nothing was moved yet: entries or templates were changed since the search, so it was made again. Your choices are kept where they still fit. Look at the list, then go on.'));
        return;
      }
      const {changed: c, entries: n, templates} = r.done!;
      setSharing({view: null});
      changed(c);
      showEntry(c.entry, c.position);
      await templatesMoved();
      setNote(t(templates.length ? 'Moved out of {entries} into: {templates}. Undo on this tab takes it back.' : 'Moved out of {entries}. Undo on this tab takes it back.', {entries: entries(n), templates: join(templates.map(p => PARTS[p]))}));
    } catch (e) {
      // Something may have been written all the same.
      if (failure(e).code !== 'cancelled') await afterFailure();
      throw e;
    }
  });
  const endShared = () => {
    setSharing(null);
    if (tab === 'shared') show('templates');
    void act(() => api.endShared(project));
  };

  const wanted = useRef('');
  /** The part of an entry that the last link or redirect led to. */
  const [aim, setAim] = useState<LinkedTo | null>(null);
  /** Shows another entry, once everything typed until that moment is saved. */
  const go = async (uid: string) => {
    let e: EntryDetail | null, at: number | null;
    do {
      await saveNow();
      [e, at] = await Promise.all([api.entry(project, uid), api.position(project, uid)]);
    } while (draftRef.current && entryRef.current && differs(draftRef.current, entryRef.current));
    if (e && wanted.current === uid) showEntry(e, at);
  };
  /** Templates are of little use without an entry to see them with. */
  const showSome = async () => {
    const some = viewRef.current.first[0];
    if (entryRef.current || !some) return;
    wanted.current = some[0];
    await go(some[0]);
  };
  /** Selects several rows with Shift or Ctrl, or picks the entry to edit. */
  const pickRow = (uid: string, position: number, keys: Keys) => {
    const at = pickedRef.current?.position ?? null;
    const old = marksRef.current?.gen === viewRef.current.gen ? marksRef.current : at === null ? null : {ranges: [[at, at]] as [number, number][], from: at, at};
    if (!old || (!keys.shift && !keys.ctrl)) return select(uid, position);
    const m = marked(old, position, keys);
    setMarks(size(m) === 1 && at !== null && covers(m, at) ? null : {...m, gen: viewRef.current.gen});
  };
  const markAll = () => {
    const v = viewRef.current;
    if (v.total > 0) setMarks({ranges: [[0, v.total - 1]], from: 0, at: pickedRef.current?.position ?? 0, gen: v.gen});
  };
  const select = (uid: string, position: number | null, anchor = '') => {
    setMarks(null);
    setPicked({uid, position});
    wanted.current = uid;
    if (!seenWith) show('entry');
    void act(async () => {
      // With an arrow key held down, only the last entry is worth loading.
      if (wanted.current !== uid) return;
      if (entryRef.current?.uid !== uid) await go(uid);
      if (anchor && wanted.current === uid) setAim({uid, anchor});
    });
  };

  const filter = (query: string, match: Match, status: Status | null) => {
    setQuery(query);
    setMatch(match);
    setStatus(status);
    const n = ++filters.current;
    void api.filter(project, query, match, status).then(async v => {
      if (n === filters.current) setFilterProblem(null);
      if (!v) return;
      const uid = entryRef.current?.uid;
      const position = uid ? await api.position(project, uid) : null;
      newerView(v);
      setViewFilter(`${query && match} ${status ?? ''} ${query}`);
      if (uid) setPicked({uid, position});
    }, e => n === filters.current && setFilterProblem(failure(e).message));
  };

  /** `anchor`: the place in the entry, when it isn't the one the link leads to. */
  const follow = (link: Link, anchor = '') => {
    if (typeof link !== 'string') return void followNode(link.contents);
    if (!seenWith) show('entry');
    void act(async () => {
      const to = await api.findLink(project, link);
      if (!to) {
        let word = link;
        try {
          word = decodeURIComponent(link);
        } catch {
          // Shown as it was written.
        }
        throw {code: 'no-entry', message: t('No entry for “{word}”.', {word})};
      }
      const {uid} = to;
      wanted.current = uid;
      await go(uid);
      if (wanted.current === uid) setAim({uid, anchor: anchor || to.anchor});
    });
  };
  /** A link to a contents node leads to its entry, or else to the node. */
  const followNode = (name: string) => act(async () => {
    const to = await api.findContentsLink(project, name);
    if (!to) throw {code: 'no-node', message: t('No contents node has the name “{name}”.', {name: name.replace(/\/+$/, '')})};
    if (!to.to) return showNode(to.node);
    if (!seenWith) show('entry');
    const {uid, anchor} = to.to;
    wanted.current = uid;
    await go(uid);
    if (wanted.current === uid) setAim({uid, anchor});
  });
  /** The node a line of the check is about. */
  const showLine = (line: string, lost: boolean) => void act(async () => {
    const uid = await api.contentsOfLine(project, line, lost);
    if (uid) showNode(uid);
    else show('contents');
  });
  const followRedirect = (word: string, uid: string | null, anchor: string) => {
    if (uid) select(uid, null, anchor);
    else follow(encodeURIComponent(word), anchor);
  };
  const showRedirect = (key: string) => {
    setRedirectQuery(key);
    show('redirects');
  };
  /** Goes where the check found something. */
  const showPlace = (place: string) => {
    const p = place.match(/^templates\/(\w+)\.html$/)?.[1];
    if (p && p in PARTS) {
      setPart(p);
      openTab('templates');
      void act(async () => showPart(p));
    } else if (!place.startsWith('compact style ')) follow(encodeURIComponent(place));
  };
  const check = async (anchors: boolean) => {
    if (!(await save())) return;
    try {
      const revision = (await api.state(project)).revision;
      setChecked({result: await run(t('Checking the project'), progress => api.check(project, anchors, progress)), revision});
    } catch (e) {
      const f = failure(e);
      if (f.code !== 'cancelled') setProblem(f.message);
    }
  };

  const importInto = async () => {
    const old = comparisonRef.current;
    if (old && !(await ask(t('The comparison with {files} is given up for another one.', {files: join(old.files)}), {title: 'ODIX Studio', kind: 'warning', okLabel: t('Go on'), cancelLabel: t('Cancel')}))) return;
    const files = await chooseSource();
    if (!files?.length) return;
    await act(async () => {
      const look = await api.lookAtSource(project, files);
      if (look.own) void compare(files, {kind: 'own'});
      else setSource({files, look});
    });
  };
  const compare = async (files: string[], relation: SourceRelation) => {
    setSource(null);
    if (!(await save())) return;
    await act(async () => {
      const view = await run(t('Comparing'), progress => api.compare(project, files, relation, progress));
      comparisons.current++;
      setComparison(view);
      show('compare');
    });
  };
  const compareAgain = () => act(async () => {
    await saveNow();
    setComparison(await run(t('Comparing again'), progress => api.compareAgain(project, progress)));
  });
  const endComparison = () => {
    setComparison(null);
    if (tab === 'compare') show('entry');
  };
  const importCompared = (media: boolean, review: boolean) => act(async () => {
    await saveNow();
    try {
      const r = await run(t('Importing'), progress => api.importCompared(project, media, review, progress));
      if (r.again) {
        setComparison(r.again);
        setNote(t('Nothing was imported yet: entries were edited since the comparison, so it was made again. Your choices are kept where they still fit. Look at the conflicts, then import.'));
        return;
      }
      endComparison();
      setNote(t('Imported: {result}.', {result: inWords(r.done!)}));
    } catch (e) {
      // Something may have been written all the same.
      if (failure(e).code !== 'cancelled') await refresh();
      throw e;
    }
    await refresh();
  });

  const build = async () => {
    setBuilt(null);
    setLeftSeen(false);
    if (!(await save())) return;
    try {
      setBuilt(await run(t('Building'), progress => api.build(project, profile, progress)));
    } catch (e) {
      const f = failure(e);
      if (f.code !== 'cancelled') setProblem(f.message);
    }
  };

  // Not in the queue of `act`, so that the editor can go on meanwhile.
  const publish = async (to: string, profile: string, choices: PublishChoices) => {
    setPublishing(false);
    setPublished(null);
    setReady(null);
    setBuilt(null);
    setLeftSeen(false);
    if (!(await save())) return;
    try {
      const {revision} = await api.state(project);
      const check = await run(t('Checking and building'), progress => api.preparePublish(project, profile, choices, progress));
      setChecked({result: check.check, revision});
      if (check.check.problems) setReady({check, to});
      else await put(check, to);
    } catch (e) {
      const f = failure(e);
      if (f.code !== 'cancelled') setProblem(f.message);
    }
  };
  const put = async (check: PublishCheck, to: string) => {
    setProblem(null);
    try {
      const folder = await run(t('Publishing'), progress => api.publish(project, to, today(), progress));
      setPublished({folder, remarks: remarks(check)});
      setReady(null);
    } catch (e) {
      const f = failure(e);
      if (f.code === 'build-gone') setReady(null);
      if (f.code !== 'cancelled') setProblem(f.code === 'build-gone' ? t('Nothing was published: the project was built again meanwhile, so what was checked is gone. Publish once more.') : f.message);
    }
  };

  const move = (by: -1 | 1) => {
    if (!entry) return;
    const order = [...entry.siblings];
    const i = order.indexOf(entry.uid);
    [order[i], order[i + by]] = [order[i + by], order[i]];
    void change(() => api.reorder(project, entry.headword, order, entry.uid));
  };
  /** A step can be a whole import, so it shows its progress, unless something else does. */
  const step = (title: string, f: typeof api.undo) => {
    setLeft([]);
    const make = (overwrite: boolean) => (job ? f(project, overwrite, () => {}).result : run(title, progress => f(project, overwrite, progress)));
    void change(async () => {
      try {
        try {
          return await make(false);
        } catch (e) {
          // It moved markup into the templates, and one of them isn't what it was then.
          const {code, message} = failure(e);
          if (code !== 'changed-on-disk') throw e;
          const go = await ask(`${message}\n\n${t('This step changed that template too, so going on takes back what was changed in it since. A snapshot of the present state is made first.')}`, {title: 'ODIX Studio', kind: 'warning', okLabel: t('Go on'), cancelLabel: t('Cancel')});
          return go ? await make(true) : null;
        }
      } catch (e) {
        if (failure(e).code !== 'cancelled') await afterFailure();
        throw e;
      }
    });
  };
  const undo = () => step(t('Undoing'), api.undo);
  const redo = () => step(t('Redoing'), api.redo);

  const keys = useRef<(e: KeyboardEvent) => void>(null!);
  keys.current = e => {
    if (!active || !e.ctrlKey || e.altKey || document.querySelector('dialog')) return;
    const does: Record<string, (() => void) | undefined> = {
      s: () => void save(),
      n: writable ? () => setAdding(true) : undefined,
      p: () => filterRef.current?.select(),
      B: job ? undefined : () => void build(),
      H: () => show('replace'),
    };
    const f = does[e.shiftKey ? e.key.toUpperCase() : e.key.toLowerCase()];
    if (!f) return;
    e.preventDefault();
    e.stopPropagation();
    f();
  };
  useEffect(() => {
    const listen = (e: KeyboardEvent) => keys.current(e);
    // Before Monaco sees them.
    addEventListener('keydown', listen, true);
    return () => removeEventListener('keydown', listen, true);
  }, []);

  const editing = tab === 'entry' || tab === 'templates';
  const covered = tab === 'entry' || tab === 'redirects' || tab === 'contents' || stays;
  const several = marks?.gen === view.gen ? marks : null;
  const many = several ? size(several) : 0;
  const removeMarked = () => void changeMarked(t('Deleting'), (rows, show, progress) => api.deleteOf(project, rows, show, progress));
  const panel = (of: Tab, content: ReactNode) => visited.has(of) && <section className="panel" hidden={tab !== of} role="tabpanel" aria-label={TABS[of]}>{content}</section>;
  const place = entry ? entry.siblings.indexOf(entry.uid) : 0;
  const template = tab === 'templates' && partsDirty.includes(part) ? {part, text: texts[part]} : null;
  const makePage = useCallback(() => api.preview(project, draft!, template), [project, draft?.uid, draft?.headword, draft?.text, template?.part, template?.text, entry?.siblings.join(), page]);
  // What a build would say to the entry or the views, a moment after typing. The page lists the fields then.
  const [wrong, setWrong] = useState<TextProblem | null>(null);
  const [wrongAt, setWrongAt] = useState<At | null>(null);
  useEffect(() => {
    if (!json || !draft || !editing) return setWrong(null);
    let wanted = true;
    const timer = setTimeout(() => api.textProblem(project, draft, template).then(p => wanted && setWrong(p), e => wanted && setProblem(failure(e).message)), 250);
    return () => {
      wanted = false;
      clearTimeout(timer);
    };
  }, [json, editing, draft?.uid, draft?.headword, draft?.text, template?.part, template?.text, page]);
  const wrongLine = wrong && (
    <div className="state wrong" role="status">
      <span className="bad">{wrong.of_views || tab === 'entry' ? '' : `${t('The entry')}: `}{wrong.at ? t('Line {line}: {problem}', {line: wrong.at[0], problem: said(wrong.message)}) : said(wrong.message)}</span>
      {wrong.at && tab === 'entry' && <button onClick={() => setWrongAt({line: wrong.at![0], column: wrong.at![1]})}>{t('Go there')}</button>}
    </div>
  );
  const edit = (part: Partial<Draft>) => draftRef.current && setDraft({...draftRef.current, ...part});
  return (
    <>
      {commands && createPortal(
        <div className="commands" hidden={!active}>
          <span className="gap" />
          <button onClick={() => void save()} disabled={!dirty} title={t('Save (Ctrl+S)')} aria-label={t('Save')}><Icon name="save" /></button>
          <button onClick={undo} disabled={!writable || !covered || (!state.undo && !entryDirty)} title={state.undo ? t('Undo: {step}', {step: said(state.undo)}) : t('Nothing to undo')} aria-label={t('Undo')}><Icon name="undo" /></button>
          <button onClick={redo} disabled={!writable || !covered || !state.redo || entryDirty} title={state.redo ? t('Redo: {step}', {step: said(state.redo)}) : t('Nothing to redo')} aria-label={t('Redo')}><Icon name="redo" /></button>
          <span className="gap" />
          <button onClick={() => setAdding(true)} disabled={!writable} title="Ctrl+N"><Icon name="plus" />{t('New entry')}</button>
          {several ? <button onClick={removeMarked} disabled={!writable || !!job} title={t('Delete {entries}', {entries: entries(many)})} aria-label={t('Delete {entries}', {entries: entries(many)})}><Icon name="trash" /><span>{t('Delete {entries}', {entries: entries(many)})}</span></button>
            : <button onClick={() => entry && void change(() => api.remove(project, entry.uid))} disabled={!writable || !entry} title={t('Delete entry')} aria-label={t('Delete entry')}><Icon name="trash" /><span>{t('Delete entry')}</span></button>}
          <span className="gap" />
          <select value={profile} onChange={e => setProfile(e.target.value)} aria-label={t('Build profile')}>
            {state.profiles.map(p => <option key={p}>{p}</option>)}
          </select>
          <button className="primary" onClick={() => void build()} disabled={!!job} title="Ctrl+Shift+B"><Icon name="build" />{t('Build')}</button>
          <button onClick={() => setPublishing(true)} disabled={!!job} title={t('Check, build, and put the finished files in a folder')}><Icon name="publish" />{t('Publish…')}</button>
          <span className="gap" />
          <button onClick={() => setSnapshots(true)} title={t('Snapshots: go back to the project as it was')} aria-label={t('Snapshots…')}><Icon name="clock" /><span>{t('Snapshots…')}</span></button>
          <button onClick={() => void importInto()} disabled={!writable || !!job} title={t('Import into project: a newer version of the dictionary, another one, or changes made elsewhere')} aria-label={t('Import into project…')}><Icon name="into" /><span>{t('Import into project…')}</span></button>
        </div>, commands)}
      {bottom && createPortal(
        <div className="says" hidden={!active}>
          {job ? <JobBar job={job} /> : built && <span className="built" title={built.odix}><Icon name="check" size={14} />{tx('Built {entries}: {path}', {entries: entries(built.entries), path: <code>{built.odix}</code>})}</span>}
        </div>, bottom)}
      {!writable && <div className="notice">{t('Another window or program has this project open. You can read it here, but not change it.')}</div>}
      {recovered.length > 0 && (
        <div className="notice recovered" role="status">
          <span>
            {t('Studio ended before these texts were saved:')}
            {recovered.map(r => (
              <div key={r.id}>
                <b>{r.item.kind === 'entry' ? r.item.draft.headword : t('Template {name}', {name: r.item.part})}</b> {when(r.at)}
                <button onClick={() => void takeBack(r)} title={r.exists ? undefined : t('The entry was deleted. A new one is made for the text.')}>{t('Bring back')}</button>
                <button onClick={() => void act(() => forgetRecovered(r))}>{t('Discard')}</button>
              </div>
            ))}
          </span>
        </div>
      )}
      {problem && <div className="notice error" role="alert">{problem}<button onClick={() => setProblem(null)} aria-label={t('Close')}><Icon name="close" /></button></div>}
      {note && <div className="notice" role="status">{note}<button onClick={() => setNote(null)} aria-label={t('Close')}><Icon name="close" /></button></div>}
      {left.map(l => (
        <div key={l.from} className="notice recovered" role="status">
          <span>
            {t('Nothing has the headword “{headword}” any more, but {what} still {n|leads|lead} to it.', {headword: l.from, what: leading(l.links), n: l.links.links + l.links.redirects})}
            <button onClick={() => void relink(l.from, l.to)} disabled={!!job}>{t('Change to “{headword}”', {headword: l.to})}</button>
            <button onClick={() => setLeft(all => all.filter(x => x.from !== l.from))}>{t('Leave as is')}</button>
          </span>
        </div>
      ))}
      {built && built.left_out.length > 0 && !leftSeen && (
        <div className="notice" role="status">
          <span>{tx('Built {entries}: {path}', {entries: entries(built.entries), path: <code>{built.odix}</code>})} {t('{n} {n|redirect leads|redirects lead} to no entry and {n|was|were} left out: {names}', {n: built.left_out.length, names: join(built.left_out.slice(0, 5)) + (built.left_out.length > 5 ? '…' : '')})}</span>
          <button onClick={() => setLeftSeen(true)} aria-label={t('Close')}><Icon name="close" /></button>
        </div>
      )}
      {ready && <NotYet check={ready.check} busy={!!job} onShow={() => show('check')} onPublish={() => void put(ready.check, ready.to)} onLeave={() => setReady(null)} />}
      {published && (
        <div className="notice good" role="status">
          <span>{tx('Published in {folder}.', {folder: <code>{published.folder}</code>})} {published.remarks}</span>
          <span className="does">
            <button className="plain" onClick={() => void act(() => api.openPublished(project))}>{t('Open the folder')}</button>
            <button onClick={() => setPublished(null)} aria-label={t('Close')}><Icon name="close" /></button>
          </span>
        </div>
      )}
      <main>
        <aside hidden={tab === 'compare'}>
          <div className="filter">
            <label className="search">
              <Icon name="search" />
              <input ref={filterRef} type="search" value={query} onChange={e => filter(e.target.value, match, status)} placeholder={t('Filter headwords')} aria-label={t('Filter headwords')} aria-invalid={!!filterProblem} title="Ctrl+P" spellCheck={false}
              onKeyDown={e => {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  listRef.current?.focus();
                }
              }} />
            </label>
            <select value={match} onChange={e => filter(query, e.target.value as Match, status)} aria-label={t('How headwords match')} title={match === 'regex' ? t('Fits any part of a headword as it is written; ^ and $ are its start and end') : t('Upper and lower case and the like count as in the dictionary’s settings')}>
              {(Object.keys(MATCHES) as Match[]).map(m => <option key={m} value={m}>{MATCHES[m]}</option>)}
            </select>
            <select value={status ?? ''} onChange={e => filter(query, match, (e.target.value || null) as Status | null)} aria-label={t('Filter by status')}>
              <option value="">{t('Any status')}</option>
              <option value="none">{t('No status')}</option>
              {(['draft', 'needs-review', 'done'] as const).map(s => <option key={s} value={s}>{STATUS[s]}</option>)}
            </select>
            {filterProblem && <span className="bad" role="alert">{filterProblem}</span>}
          </div>
          <EntryList ref={listRef} project={project} view={view} filter={viewFilter} selected={picked?.uid ?? null} position={several?.at ?? picked?.position ?? null} chosen={several ? i => covers(several, i) : undefined} onSelect={pickRow} onAll={markAll} />
          {several && (
            <footer className="marked" role="group" aria-label={t('Selected entries')}>
              <span>{t('{n} selected', {n: many})}</span>
              <select value="" disabled={!writable || !!job} aria-label={t('Status of the selected entries')}
                onChange={e => {
                  const s = e.target.value as Status;
                  void changeMarked(t('Setting the status'), (rows, show, progress) => api.setStatusOf(project, rows, s, show, progress));
                }}>
                <option value="" hidden>{t('Set status')}</option>
                <option value="none">{t('No status')}</option>
                {(['draft', 'needs-review', 'done'] as const).map(s => <option key={s} value={s}>{STATUS[s]}</option>)}
              </select>
              <button disabled={!writable}
                onClick={() => {
                  setScope('selected');
                  show('replace');
                }}>{t('Replace…')}</button>
            </footer>
          )}
          <footer>
            {shownOf(view.total === state.entries ? entries(state.entries) : t('{n} of {all} entries', {n: view.total, all: state.entries}), state.redirects)}
          </footer>
        </aside>
        <div className="tabs" role="tablist">
          {(Object.keys(TABS) as Tab[]).filter(x => (x !== 'compare' || comparison) && (x !== 'shared' || sharing)).map(x => (
            <button key={x} role="tab" aria-selected={tab === x} onClick={() => openTab(x)}>
              {TABS[x]}
              {(x === 'entry' ? entryDirty : x === 'templates' ? partsDirty.length > 0 : x === 'settings' && settingsDirty) && <span className="dot" role="img" aria-label={t('Not saved')} title={t('Not saved')} />}
            </button>
          ))}
        </div>
        <section className="editor" hidden={tab !== 'entry'}>
          {/* Monaco stays, also while no entry is open: starting it takes a moment. */}
          <div className="heading" hidden={!draft}>
            <input value={draft?.headword ?? ''} onChange={e => edit({headword: e.target.value})} readOnly={!writable} aria-label={t('Headword')} spellCheck={false} />
            <button onClick={() => void startRename()} disabled={!writable || !!job} title={t('Also changes the links and redirects that lead to it')}>{t('Rename…')}</button>
            <select value={draft?.status ?? 'none'} onChange={e => edit({status: e.target.value as Status})} disabled={!writable} aria-label={t('Status')}>
              <option value="none">{t('No status')}</option>
              {(['draft', 'needs-review', 'done'] as const).map(s => <option key={s} value={s}>{STATUS[s]}</option>)}
            </select>
          </div>
          <div className="state" hidden={!draft}>
            <span className={entryDirty ? 'unsaved' : undefined}>{!writable ? t('Only to read') : entryDirty ? t('Not saved') : t('Saved')}</span>
            {entry && entry.siblings.length > 1 && (
              <span className="order">
                {t('{n} of {all}', {n: place + 1, all: entry.siblings.length})}
                <button onClick={() => move(-1)} disabled={!writable || place === 0} title={t('Show earlier among the entries of this headword')} aria-label={t('Move up')}>↑</button>
                <button onClick={() => move(1)} disabled={!writable || place === entry.siblings.length - 1} title={t('Show later among the entries of this headword')} aria-label={t('Move down')}>↓</button>
              </span>
            )}
            <button className="revert" onClick={() => entry && showEntry(entry, picked?.position ?? null)} disabled={!entryDirty}><Icon name="undo" />{t('Revert')}</button>
          </div>
          {wrongLine}
          <div className="text" hidden={!draft}>
            <TextEditor doc={doc} content={state.content} project={project} at={wrongAt} readOnly={!writable} onChange={(text, of) => of === docRef.current && edit({text})} />
          </div>
          {!draft && <p className="empty">{state.entries ? t('Choose an entry from the list.') : t('This dictionary has no entries yet.')}</p>}
        </section>
        {visited.has('templates') && (
          <section className="editor" hidden={tab !== 'templates'}>
            <div className="heading">
              <select value={part} onChange={e => showPart(e.target.value)} aria-label={t('Template')}>
                {Object.keys(texts).filter(p => isView(p) && (json || partsDirty.includes(p))).concat(Object.keys(PARTS)).map(p => <option key={p} value={p}>{partName(p)}{partsDirty.includes(p) ? ' •' : ''}</option>)}
              </select>
              {partsDirty.includes(part) && <span className="unsaved">{t('Not saved')}</span>}
              <button onClick={revertPart} title={t('Reads the file again')}>{t('Revert')}</button>
              {json && <button onClick={() => setAddingView(true)} disabled={!writable}>{t('New view…')}</button>}
              {json && isView(part) && part !== ENTRY_VIEW && part !== SCHEMA && <button onClick={() => void removeView()} disabled={!writable}>{t('Delete view')}</button>}
              {!json && <button onClick={() => void findShared()} disabled={!writable || !!job || !state.content.startsWith('html')} title={state.content.startsWith('html') ? t('Styles, scripts and tags that entries have in common at their start and end, to move them here') : t('Only for dictionaries in HTML')}>{t('Find shared parts…')}</button>}
            </div>
            <p className="hint">{part === SCHEMA ? t('A JSON Schema. The editor proposes its fields and marks what doesn’t fit; the check lists those entries. Readers don’t use it.')
              : isView(part) ? tx('{a} is the entry and {b} its headword. {c} puts another view in, {d} makes HTML of a text that is HTML, and {e} and {f} make links.', {a: <code>entry</code>, b: <code>headword</code>, c: <code>{'{% include "sense.html" %}'}</code>, d: <code>|markup</code>, e: <code>|entry_link</code>, f: <code>|res</code>})
              : part.startsWith('entry_')
              ? tx('{a}, {b}, {c} and {d} are filled in. Ctrl+Z undoes typing here; the Undo button on other tabs is for entries, redirects and moved parts.', {a: <code>{'{{headword}}'}</code>, b: <code>{'{{entry_id}}'}</code>, c: <code>{'{{anchor}}'}</code>, d: <code>{'{{dict_title}}'}</code>})
              : tx('{a} is filled in. Ctrl+Z undoes typing here; the Undo button on other tabs is for entries, redirects and moved parts.', {a: <code>{'{{dict_title}}'}</code>})}</p>
            {wrongLine}
            <div className="text">{part in templates && <TextEditor doc={partDoc} content={part === SCHEMA ? 'json' : isView(part) ? 'view' : 'html'} readOnly={!writable} onChange={(text, of) => of === partDocRef.current && setTexts({...textsRef.current, [partRef.current]: text})} />}</div>
          </section>
        )}
        <section className="side" hidden={!editing}>
          {draft && <Preview id={draft.uid} make={makePage} place={aim} onLink={link => follow(link)} />}
          {!draft && tab === 'templates' && <p className="empty">{t('Add an entry to see the templates with it.')}</p>}
        </section>
        {panel('redirects', <Redirects project={project} active={tab === 'redirects'} writable={writable} revision={state.revision} query={redirectQuery} onQuery={setRedirectQuery} current={entry} change={change} onFollow={followRedirect} />)}
        {panel('contents', <Contents project={project} active={tab === 'contents'} writable={writable} busy={!!job} revision={state.revision} query={contentsQuery} onQuery={setContentsQuery} want={node} current={entry} title={state.title} change={change} onFollow={followRedirect} onImport={f => void importContents(f)} onExport={f => void exportContents(f)} onRemove={removeContents} />)}
        {panel('replace', (
          <Replace project={project} content={state.content} found={found} searches={searches} scope={scope} listed={view.total} selected={many} revision={state.revision} busy={!!job || !writable}
            onScope={setScope} onFind={a => void find(a)} onFound={setFound} onReplace={f => void replaceFound(f)}
            onEntry={uid => {
              show('entry');
              select(uid, null);
            }} />
        ))}
        {panel('media', <Media project={project} active={tab === 'media'} shared={shared} writable={writable} busy={!!job} run={run} onChange={() => setPage(n => n + 1)} />)}
        {panel('settings', (
          <Settings ref={settings} project={project} active={tab === 'settings'} revision={state.revision} writable={writable} version={settingsVersion} run={run} onDirty={setSettingsDirty}
            onSaved={async () => {
              await refresh();
              setSettingsVersion(n => n + 1);
            }} />
        ))}
        {panel('check', <Check result={checked?.result ?? null} stale={!!checked && checked.revision !== state.revision} busy={!!job} onCheck={anchors => void check(anchors)} onRedirect={showRedirect} onNode={showLine} onPlace={showPlace} />)}
        {sharing && (
          <section className="panel" hidden={tab !== 'shared'} role="tabpanel" aria-label={TABS.shared}>
            <Shared project={project} view={sharing.view} entry={entry} names={PARTS} hidden={tab !== 'shared'} revision={state.revision} busy={!!job || !writable} run={run}
              onView={view => setSharing({view})} onFind={() => void findShared()} onMove={() => void moveShared()} onEnd={endShared}
              onEntry={uid => {
                show('entry');
                setMarks(null);
                wanted.current = uid;
                void act(() => go(uid));
              }}
              onLink={follow} />
          </section>
        )}
        {comparison && (
          <Compare key={comparisons.current} project={project} content={state.content} view={comparison} hidden={tab !== 'compare'} revision={state.revision} busy={!!job || !writable} matches={MATCHES}
            onChoices={choices => comparisonRef.current && setComparison({...comparisonRef.current, choices})}
            onImport={(media, review) => void importCompared(media, review)} onAgain={() => void compareAgain()}
            onEnd={() => {
              endComparison();
              void act(() => api.endComparison(project));
            }}
            onLink={follow} />
        )}
      </main>
      {source && <SourceDialog files={source.files} look={source.look} onCompare={r => void compare(source.files, r)} onClose={() => setSource(null)} />}
      {renaming && <RenameDialog project={project} entry={renaming.entry} typed={renaming.typed} onRename={(h, all, follow) => rename(renaming.entry.uid, h, all, follow)} onClose={() => setRenaming(null)} />}
      {snapshots && <Snapshots project={project} writable={writable && !job} onRestore={restore} onClose={() => setSnapshots(false)} />}
      {publishing && <PublishDialog project={project} profiles={state.profiles} chosen={state.default_profile} onPublish={(to, p, choices) => void publish(to, p, choices)} onClose={() => setPublishing(false)} />}
      {addingView && <NewView names={Object.keys(texts).filter(isView).map(p => p.slice(VIEWS.length))} onAdd={addView} onClose={() => setAddingView(false)} />}
      {adding && (
        <NewEntry onClose={() => setAdding(false)}
          onAdd={headword => {
            setAdding(false);
            void change(() => api.add(project, headword));
          }} />
      )}
    </>
  );
}
