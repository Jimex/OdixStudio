import {getCurrentWindow} from '@tauri-apps/api/window';
import {ask, open, save as chooseFile} from '@tauri-apps/plugin-dialog';
import {memo, type RefObject, useEffect, useRef, useState} from 'react';
import {api, failure} from './api';
import {BuildAllPanel, BuildAllSettings, type BuildRun} from './BuildAll';
import {ChooseGroup, fileName, ImportProject, LanguageDialog, NameDialog, NewLibrary, NewProject, parent} from './dialogs';
import {Explorer, type ExplorerActions, type Status} from './Explorer';
import {chooseLanguage, join, type Language, language, LANGUAGES, said, say, t} from './i18n';
import {Icon, type IconName} from './Icon';
import {JobBar, useJob} from './jobs';
import {LibraryPage} from './Library';
import {Menu, type MenuAt} from './Menu';
import {useLive} from './live';
import {connected, PhoneDialog, usePhone} from './Phone';
import {type ProjectHandle, ProjectPane} from './ProjectPane';
import {Recover} from './Snapshots';
import type {ListView, ProjectState, SnapshotInfo, SolutionView} from './types';
import {entries, nodes, noticed, redirects, trees} from './words';

/** An open project that was looked at. It stays as it is while another one is in view. */
interface Pane {
  id: string;
  state: ProjectState;
  list: ListView;
  /** Goes up with every opening, so that nothing of the project before is kept. */
  key: number;
}

/** A Solution, or a project that was opened alone. */
interface Recent {
  title: string;
  path: string;
}

const RECENT = 'recent-projects';
const recentOnes = (): Recent[] => {
  try {
    return JSON.parse(localStorage.getItem(RECENT) ?? '[]') as Recent[];
  } catch {
    return [];
  }
};
const isSolution = (path: string) => /\.odixsln$/i.test(path);

/** What a damaged database or manifest gives. */
const DAMAGED = ['corrupt', 'database', 'not-a-project', 'io'];

type Asked =
  | {kind: 'new'}
  | {kind: 'new-library'}
  | {kind: 'import'; sources: string[]}
  | {kind: 'new-group'; parent: string | null}
  | {kind: 'rename-group'; id: string; name: string}
  | {kind: 'rename-solution'; name: string}
  | {kind: 'choose-group'; project: string}
  | {kind: 'build-all'}
  | {kind: 'language'};

interface Hooks {
  handles: Map<string, ProjectHandle>;
  renamed: () => void;
  status: (id: string, s: Status) => void;
}
/** Where the project in view puts what belongs to the whole window. */
export interface Places {
  /** Its commands, in the bar at the top. */
  commands: HTMLElement | null;
  /** What it does or did last, in the bar at the bottom. */
  status: HTMLElement | null;
}
/** Drawn again only when something in it changed, not with everything around it. */
const Held = memo(({pane, active, shared, commands, status, hooks}: {pane: Pane; active: boolean; shared: number; hooks: RefObject<Hooks>} & Places) => (
  <div className="pane" hidden={!active}>
    <ProjectPane project={pane.id} first={pane.state} list={pane.list} active={active} shared={shared} commands={commands} status={status} onRenamed={() => hooks.current.renamed()} onStatus={s => hooks.current.status(pane.id, s)}
      ref={h => {
        if (h) hooks.current.handles.set(pane.id, h);
        else hooks.current.handles.delete(pane.id);
      }} />
  </div>
));

let openings = 0;

export function App() {
  const [solution, solutionRef, setSolution] = useLive<SolutionView | null>(null);
  const [panes, panesRef, setPanes] = useLive<Pane[]>([]);
  const [current, currentRef, setCurrent] = useLive<string | null>(null);
  const [status, statusRef, setStatus] = useLive<Record<string, Status>>({});
  const [recent, setRecent] = useState(recentOnes);
  const [problem, setProblem] = useState<string | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [asked, setAsked] = useState<Asked | null>(null);
  const [damaged, setDamaged] = useState<{path: string; problem: string; snapshots: SnapshotInfo[]; retry: () => Promise<void>} | null>(null);
  // Goes up when files of a library were changed, for the projects that show them.
  const [shared, setShared] = useState(0);
  const [phone, setPhone] = usePhone(current);
  const [phoneAsked, setPhoneAsked] = useState(false);
  const [fileMenu, setFileMenu] = useState<MenuAt | null>(null);
  // The press that closed the File menu, and whether the same one is on its button.
  const closing = useRef(0);
  const again = useRef(false);
  const [commandPlace, setCommandPlace] = useState<HTMLElement | null>(null);
  const [statusPlace, setStatusPlace] = useState<HTMLElement | null>(null);
  const {job, run} = useJob();
  // Build All goes on beside everything else.
  const all = useJob();
  const building = useRef(false);
  const [built, setBuilt] = useState<BuildRun | null>(null);
  const hooks = useRef<Hooks>({handles: new Map(), renamed: () => {}, status: () => {}});
  hooks.current.renamed = () => void refresh();
  hooks.current.status = (id, s) => setStatus({...statusRef.current, [id]: s});

  const titleOf = (id: string) => solutionRef.current?.projects.find(p => p.id === id)?.title ?? t('A project');
  const fail = (e: unknown) => {
    const x = failure(e);
    if (x.code !== 'cancelled') setProblem(x.message);
  };
  /** Shows the error, or offers the snapshots of a project whose files are damaged. */
  const failOpening = async (e: unknown, path: string, retry: () => Promise<void>) => {
    const x = failure(e);
    const snapshots = DAMAGED.includes(x.code) ? await api.snapshotsAt(path).catch(() => []) : [];
    if (snapshots.length > 0) setDamaged({path, problem: x.message, snapshots, retry});
    else fail(e);
  };
  const clear = () => {
    setAsked(null);
    setDamaged(null);
    setProblem(null);
    setNotes([]);
  };

  /** Saves what these projects hold, before they are closed. False when one has to stay open. */
  const leave = async (ids: string[]): Promise<boolean> => {
    const busy = ids.find(id => statusRef.current[id]?.busy);
    if (busy) {
      setProblem(t('“{title}” is still working. Wait for it or cancel it first.', {title: titleOf(busy)}));
      return false;
    }
    for (const id of ids) {
      if ((await hooks.current.handles.get(id)?.save()) === false) {
        // The reason is shown there.
        setCurrent(id);
        return false;
      }
    }
    return true;
  };
  /** The same for everything that is open. */
  const leaveAll = async () => {
    if (building.current) {
      setProblem(t('Build All is still running. Wait for it or cancel it first.'));
      return false;
    }
    return leave(panesRef.current.map(p => p.id));
  };
  const drop = (id: string) => {
    const rest = panesRef.current.filter(p => p.id !== id);
    setPanes(rest);
    if (currentRef.current === id) setCurrent(rest.at(-1)?.id ?? null);
    const {[id]: _, ...others} = statusRef.current;
    setStatus(others);
  };

  // One change of the Solution after the other, each shown before the next.
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  /** Shows a project of the Solution, and opens it first if need be. */
  const show = async (id: string, retried = false): Promise<void> => {
    if (panesRef.current.some(p => p.id === id)) return setCurrent(id);
    // It may just be closing, and then has to be opened again.
    await queue.current;
    const item = solutionRef.current?.projects.find(p => p.id === id);
    if (!item) return;
    if (!retried) setProblem(null);
    if (item.missing) return setProblem(say([said(item.problem ?? ''), t('If its folder was moved, choose “Locate…” in its menu.')]));
    if (item.library) return setCurrent(id);
    try {
      if (!item.open) setSolution(await run(t('Opening “{title}”', {title: item.title}), progress => api.openMember(id, progress)));
      const [state, list] = await Promise.all([api.state(id), api.list(id)]);
      if (panesRef.current.every(p => p.id !== id)) setPanes([...panesRef.current, {id, state, list, key: ++openings}]);
      setCurrent(id);
    } catch (e) {
      await failOpening(e, item.path, () => show(id, true));
    }
  };

  /** Opens another Solution, or a project alone, after saving everything that is open. */
  const enter = async (f: () => Promise<{solution: SolutionView; project?: string}>, path?: string, retried = false) => {
    if (!retried) clear();
    if (!(await leaveAll())) return;
    try {
      const r = await f();
      setBuilt(null);
      setPanes([]);
      setStatus({});
      setCurrent(null);
      setSolution(r.solution);
      if (r.project) await show(r.project, true);
    } catch (e) {
      if (path && !isSolution(path)) await failOpening(e, path, () => enter(f, path, true));
      else fail(e);
    }
  };
  const openPath = (path: string) =>
    enter(async () => {
      if (isSolution(path)) return {solution: await api.openSolution(path)};
      const solution = await run(t('Opening'), progress => api.openProject(path, progress));
      return {solution, project: solution.projects[0].id};
    }, path);
  const recover = async (d: NonNullable<typeof damaged>, name: string) => {
    clear();
    try {
      const aside = await api.recoverProject(d.path, name);
      setNotes([t('The project was put back from a snapshot. The damaged files are in {folder}.', {folder: aside})]);
      // The manifest may be another one now.
      if (solutionRef.current) await refresh();
      await d.retry();
    } catch (e) {
      fail(e);
    }
  };

  const alter = (f: () => Promise<SolutionView>) => {
    const r = queue.current.then(async () => {
      try {
        setProblem(null);
        setSolution(await f());
        return true;
      } catch (e) {
        fail(e);
        await reread();
        return false;
      }
    });
    queue.current = r;
    return r;
  };
  const reread = async () => {
    const s = await api.solution().catch(() => null);
    if (s && solutionRef.current) setSolution(s);
  };
  /** Reads the Solution and the titles of its projects again. */
  const refresh = () => (queue.current = queue.current.then(reread)) as Promise<void>;

  const close = async (id: string, f: (id: string) => Promise<SolutionView>) => {
    if (!(await leave([id]))) return;
    drop(id);
    await alter(() => f(id));
  };
  // Another program may have taken a project off the list.
  useEffect(() => {
    if (!solution) return;
    for (const p of panesRef.current) if (!solution.projects.some(x => x.id === p.id)) void close(p.id, api.closeProject);
    const id = currentRef.current;
    if (id && !solution.projects.some(x => x.id === id) && panesRef.current.every(p => p.id !== id)) setCurrent(panesRef.current.at(-1)?.id ?? null);
  }, [solution]);

  useEffect(() => {
    if (!solution) {
      void getCurrentWindow().setTitle('ODIX Studio');
      return;
    }
    // Around a project that was opened alone, the Solution is not worth a word.
    const lone = solution.path ? undefined : solution.projects[0];
    const [title, path] = lone ? [lone.title, lone.path] : [solution.name, solution.path!];
    const all = [{title, path}, ...recentOnes().filter(r => r.path !== path)].slice(0, 10);
    localStorage.setItem(RECENT, JSON.stringify(all));
    setRecent(all);
    void getCurrentWindow().setTitle([!lone && current && titleOf(current), title, 'ODIX Studio'].filter(Boolean).join(' – '));
  }, [solution, current]);

  useEffect(() => {
    // After a reload the backend still has everything open.
    void api.solution().then(s => {
      if (!s) return;
      setSolution(s);
      const one = s.projects.find(p => p.open);
      if (one) void show(one.id);
    });
    // Another program may have changed the Solution or moved a project meanwhile.
    const back = () => {
      if (solutionRef.current?.path) void refresh();
    };
    addEventListener('focus', back);
    const closing = getCurrentWindow().onCloseRequested(async e => {
      const stuck: string[] = [];
      for (const [id, h] of [...hooks.current.handles]) if (!(await h.save())) stuck.push(id);
      if (!stuck.length) return;
      setCurrent(stuck[0]);
      const what = solutionRef.current?.path
        ? t('What you are editing in {projects} can’t be saved. Close anyway? Studio will offer you the texts of entries and templates the next time you open the project.', {projects: join(stuck.map(id => t('“{title}”', {title: titleOf(id)})))})
        : t('What you are editing can’t be saved. Close anyway? Studio will offer you the texts of entries and templates the next time you open the project.');
      const leave = await ask(what, {title: 'ODIX Studio', kind: 'warning', okLabel: t('Close anyway'), cancelLabel: t('Keep editing')});
      if (!leave) e.preventDefault();
    });
    return () => {
      removeEventListener('focus', back);
      void closing.then(stop => stop());
    };
  }, []);

  const choose = async () => {
    const path = await open({title: t('Open a Solution or a project'), filters: [{name: t('ODIX Solution or project'), extensions: ['odixsln', 'odixproj']}]});
    if (path) await openPath(path);
  };
  const chooseSources = async () => {
    const sources = await open({title: t('Import a dictionary'), multiple: true, filters: [{name: t('MDict dictionary or source text'), extensions: ['mdx', 'txt']}]});
    if (sources?.length) setAsked({kind: 'import', sources});
  };
  /** Makes a Solution, with the project that is open alone in it. */
  const newSolution = async () => {
    const s = solutionRef.current;
    const lone = s && !s.path ? s.projects[0] : undefined;
    const path = await chooseFile({title: t('Where should the Solution’s file go?'), defaultPath: lone ? `${parent(parent(lone.path))}\\${fileName(lone.title) || t('Solution')}.odixsln` : 'Solution.odixsln', filters: [{name: t('ODIX Solution'), extensions: ['odixsln']}]});
    if (!path) return;
    clear();
    if (lone) await alter(() => api.saveSolution(path));
    else await enter(async () => ({solution: await api.newSolution(path)}));
  };
  /** Puts a new project into the open Solution, or opens it alone. */
  const make = async (add: boolean, f: () => Promise<{solution: SolutionView; project: string}>) => {
    if (!add) return enter(f);
    clear();
    try {
      const r = await f();
      setSolution(r.solution);
      await show(r.project, true);
    } catch (e) {
      fail(e);
      await refresh();
    }
  };

  /** Builds the marked projects, with what was typed until now. */
  const buildAll = async () => {
    if (building.current) return;
    building.current = true;
    setProblem(null);
    try {
      if (!(await leave(panesRef.current.map(p => p.id)))) return;
      await refresh();
      const {projects, build_all: {profile}} = solutionRef.current!;
      const waiting = projects.filter(p => p.build_all).map(p => ({project: p.id, title: p.title, path: p.path, state: 'waiting' as const, built: null, problem: null}));
      setBuilt({profile, steps: waiting, running: true});
      const steps = await all.run(t('Build All'), progress => api.buildAll(s => setBuilt(b => b?.running ? {...b, steps: b.steps.map(x => (x.project === s.project ? s : x))} : b), progress));
      setBuilt({profile, steps, running: false});
    } catch (e) {
      setBuilt(null);
      fail(e);
    } finally {
      building.current = false;
    }
  };

  const does: ExplorerActions = {
    open: id => {
      if (!job || panesRef.current.some(p => p.id === id)) void show(id);
    },
    close: id => void close(id, api.closeProject),
    remove: id => void close(id, api.removeProject),
    locate: async id => {
      const library = solutionRef.current!.projects.find(p => p.id === id)?.library;
      const path = await open({title: t('Where is “{title}” now?', {title: titleOf(id)}), filters: [library ? {name: t('ODIX library'), extensions: ['odixlib']} : {name: t('ODIX project'), extensions: ['odixproj']}]});
      if (path) await alter(() => api.locateProject(id, path));
    },
    moveProject: (id, group, before) => void alter(() => api.moveProject(id, group, before)),
    moveGroup: (id, parent, before) => void alter(() => api.moveGroup(id, parent, before)),
    removeGroup: id => void alter(() => api.removeGroup(id)),
    addProjects: async group => {
      const paths = await open({title: t('Add projects or shared libraries to the Solution'), multiple: true, filters: [{name: t('ODIX project or library'), extensions: ['odixproj', 'odixlib']}]});
      for (const path of paths ?? []) if (!(await alter(() => api.addProject(path, group)))) break;
    },
    newLibrary: () => setAsked({kind: 'new-library'}),
    newGroup: parent => setAsked({kind: 'new-group', parent}),
    renameGroup: id => setAsked({kind: 'rename-group', id, name: solutionRef.current!.groups.find(g => g.id === id)!.name}),
    chooseGroup: project => setAsked({kind: 'choose-group', project}),
    buildAll: () => void buildAll(),
    buildAllSettings: () => setAsked({kind: 'build-all'}),
    renameSolution: () => setAsked({kind: 'rename-solution', name: solutionRef.current!.name}),
    closeSolution: async () => {
      clear();
      if (!(await leaveAll())) return;
      setBuilt(null);
      setPanes([]);
      setStatus({});
      setCurrent(null);
      setSolution(null);
      await api.closeSolution();
    },
  };
  /** Closes the dialog and does what was asked for. */
  const answer = (f: () => Promise<SolutionView>) => {
    setAsked(null);
    void alter(f);
  };
  const into = solution?.path ? {name: solution.name, folder: parent(solution.path)} : null;
  const dialog = () => {
    if (!asked) return null;
    const onClose = () => setAsked(null);
    switch (asked.kind) {
      case 'new':
        return <NewProject into={into} onClose={onClose} onCreate={(folder, title, add) => void make(add, () => api.createProject(folder, title, add))} />;
      case 'new-library':
        return <NewLibrary beside={parent(solution!.path!)} onClose={onClose} onCreate={(folder, name) => void make(true, () => api.createLibrary(folder, name))} />;
      case 'import':
        return (
          <ImportProject sources={asked.sources} into={into} onClose={onClose}
            onImport={(folder, choices, add) =>
              void make(add, async () => {
                const r = await run(t('Importing'), progress => api.importProject(asked.sources, folder, choices, add, progress));
                setNotes([t('Imported {entries} and {redirects}.', {entries: entries(r.entries), redirects: redirects(r.redirects)}), ...(r.contents ? [say([t('The dictionary has {trees} with {nodes}.', {trees: trees(r.contents.trees), nodes: nodes(r.contents.nodes)}), noticed(r.contents)])] : []), ...r.warnings.map(said)]);
                return r;
              })
            } />
        );
      case 'new-group':
        return <NameDialog title={t('New group')} action={t('Add')} name="" onClose={onClose} onName={name => answer(() => api.addGroup(name, asked.parent))} />;
      case 'rename-group':
        return <NameDialog title={t('Rename the group')} action={t('Rename')} name={asked.name} onClose={onClose} onName={name => answer(() => api.renameGroup(asked.id, name))} />;
      case 'rename-solution':
        return <NameDialog title={t('Rename the Solution')} hint={t('Its file keeps its name.')} action={t('Rename')} name={asked.name} onClose={onClose} onName={name => answer(() => api.renameSolution(name))} />;
      case 'build-all':
        return <BuildAllSettings solution={solution!} onClose={onClose} onSave={(profile, stop, marks) => answer(() => api.setBuildAll(profile, stop, marks))} />;
      case 'language':
        return <LanguageDialog onClose={onClose} onChoose={l => void changeLanguage(l)} />;
      case 'choose-group':
        return <ChooseGroup solution={solution!} project={asked.project} onClose={onClose} onChoose={group => answer(() => api.moveProject(asked.project, group, null))} />;
    }
  };
  /** Loads the page anew, which the backend outlives with everything that is open. */
  const changeLanguage = async (l: Language) => {
    clear();
    if (l === language || !(await leaveAll())) return;
    chooseLanguage(l);
    location.reload();
  };
  const begin: {icon: IconName; text: string; about: string; does: () => void}[] = [
    {icon: 'plus', text: t('New project…'), about: t('Start an empty dictionary'), does: () => setAsked({kind: 'new'})},
    {icon: 'folder', text: t('Open…'), about: t('A project or a Solution'), does: () => void choose()},
    {icon: 'into', text: t('Import…'), about: t('An MDX file or its source text'), does: () => void chooseSources()},
    {icon: 'solution', text: t('New Solution…'), about: t('Holds several projects'), does: () => void newSolution()},
  ];
  return (
    <>
      {solution && (
        <header className="toolbar">
          <button aria-haspopup="menu" onPointerDown={e => (again.current = e.timeStamp === closing.current)}
            onClick={e => {
              if (e.detail && again.current) return;
              const r = e.currentTarget.getBoundingClientRect();
              setFileMenu({x: r.left, y: r.bottom + 4, items: [...begin, {text: t('Language…'), does: () => setAsked({kind: 'language'})}].map(b => ({text: b.text, does: job ? undefined : b.does}))});
            }}><Icon name="file" />{t('File')}<Icon name="down" size={14} /></button>
          <div className="commands" ref={setCommandPlace} />
          <button className="phone" onClick={() => setPhoneAsked(true)} title={t('Shows the preview in a phone’s browser')}><Icon name="phone" />{t('Phone…')}</button>
        </header>
      )}
      {problem && <div className="notice error" role="alert">{problem}<button onClick={() => setProblem(null)} aria-label={t('Close')}><Icon name="close" /></button></div>}
      {notes.length > 0 && <div className="notice" role="status"><span>{notes.map(n => <div key={n}>{n}</div>)}</span><button onClick={() => setNotes([])} aria-label={t('Close')}><Icon name="close" /></button></div>}
      {solution ? (
        <div className="workspace">
          {solution.path && <Explorer key={solution.path} solution={solution} current={current} status={status} busy={!!job} building={!!all.job} does={does} />}
          {panes.map(p => <Held key={p.key} pane={p} active={p.id === current} shared={shared} commands={commandPlace} status={statusPlace} hooks={hooks} />)}
          {solution.projects.some(p => p.library && p.id === current) && <LibraryPage key={current} library={current!} titleOf={titleOf} onOpen={does.open} onChange={() => setShared(n => n + 1)} />}
          {!current && !job && <p className="empty">{solution.projects.length ? t('Choose a project from the Solution.') : t('This Solution has no projects yet.')}</p>}
        </div>
      ) : (
        <div className="welcome">
          <div>
            <select className="language" value={language} disabled={!!job} onChange={e => void changeLanguage(e.target.value as Language)} aria-label={t('Language')}>
              {(Object.keys(LANGUAGES) as Language[]).map(l => <option key={l} value={l} lang={l}>{LANGUAGES[l]}</option>)}
            </select>
            <h1>ODIX Studio</h1>
            <p>{t('Start a dictionary, open a project or a Solution, or import an MDX file or its source text.')}</p>
            <div className="ways">
              {recent.length > 0 && (
                <section>
                  <h2>{t('Recent')}</h2>
                  <div className="recents">
                    {recent.map(r => (
                      <button key={r.path} className="recent" onClick={() => void openPath(r.path)} disabled={!!job}>
                        <Icon name={isSolution(r.path) ? 'solution' : 'book'} size={20} />
                        <span className="grow"><b>{r.title}</b>{isSolution(r.path) && <span className="quiet"> · {t('Solution')}</span>}<small>{r.path}</small></span>
                      </button>
                    ))}
                  </div>
                </section>
              )}
              <section className="begin">
                <h2>{t('Begin')}</h2>
                {begin.map(b => (
                  <button key={b.text} onClick={b.does} disabled={!!job} aria-label={b.text}>
                    <span className="sign"><Icon name={b.icon} size={18} /></span>
                    <span><b>{b.text}</b><small>{b.about}</small></span>
                  </button>
                ))}
              </section>
            </div>
          </div>
        </div>
      )}
      {built && <BuildAllPanel run={built} job={all.job} onOpen={does.open} onClose={() => setBuilt(null)} />}
      {(solution || job || phone) && (
        <footer className="status">
          <div className="says" ref={setStatusPlace}>{job && <JobBar job={job} />}</div>
          {phone && <button className="phone-state" onClick={() => setPhoneAsked(true)}><Icon name="phone" size={14} />{t('Phone: {state}', {state: connected(phone.phones)})}</button>}
        </footer>
      )}
      {fileMenu && <Menu at={fileMenu} onClose={() => {
        closing.current = window.event?.timeStamp ?? 0;
        setFileMenu(null);
      }} />}
      {dialog()}
      {phoneAsked && <PhoneDialog phone={phone} current={current} onChange={setPhone} onClose={() => setPhoneAsked(false)} />}
      {damaged && <Recover problem={damaged.problem} snapshots={damaged.snapshots} onRecover={name => void recover(damaged, name)} onClose={() => {
        setDamaged(null);
        setProblem(damaged.problem);
      }} />}
    </>
  );
}
