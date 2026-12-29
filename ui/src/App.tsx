import {getCurrentWindow} from '@tauri-apps/api/window';
import {ask, open} from '@tauri-apps/plugin-dialog';
import {useEffect, useRef, useState} from 'react';
import {api, failure} from './api';
import {ImportProject, NewProject} from './dialogs';
import {JobBar, useJob} from './jobs';
import {type ProjectHandle, ProjectPane} from './ProjectPane';
import {Recover} from './Snapshots';
import type {ListView, ProjectState, SnapshotInfo, SolutionView} from './types';

interface Opened {
  solution: SolutionView;
  state: ProjectState;
  list: ListView;
  /** Goes up with every opening, so that nothing of the project before is kept. */
  key: number;
}

interface Recent {
  title: string;
  path: string;
}

const RECENT = 'recent-projects';
const recentProjects = (): Recent[] => {
  try {
    return JSON.parse(localStorage.getItem(RECENT) ?? '[]') as Recent[];
  } catch {
    return [];
  }
};

/** What a damaged database or manifest gives. */
const DAMAGED = ['corrupt', 'database', 'not-a-project', 'io'];

let openings = 0;

export function App() {
  const [opened, setOpened] = useState<Opened | null>(null);
  const [recent, setRecent] = useState(recentProjects);
  const [problem, setProblem] = useState<string | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [dialog, setDialog] = useState<'new' | {sources: string[]} | null>(null);
  const [damaged, setDamaged] = useState<{path: string; problem: string; snapshots: SnapshotInfo[]} | null>(null);
  const {job, run} = useJob();
  const pane = useRef<ProjectHandle>(null);

  const show = async (solution: SolutionView) => {
    const {id, title, path} = solution.projects[0];
    const [state, list] = await Promise.all([api.state(id), api.list(id)]);
    setOpened({solution, state, list, key: ++openings});
    const all = [{title, path}, ...recentProjects().filter(r => r.path !== path)].slice(0, 10);
    localStorage.setItem(RECENT, JSON.stringify(all));
    setRecent(all);
    void getCurrentWindow().setTitle(`${title} – ODIX Studio`);
  };
  /** Opens another project after saving this one. */
  const replace = async (f: () => Promise<SolutionView>, path?: string, note?: string) => {
    setDialog(null);
    setDamaged(null);
    setProblem(null);
    setNotes(note ? [note] : []);
    if (pane.current && !(await pane.current.save())) return;
    try {
      await show(await f());
    } catch (e) {
      const x = failure(e);
      const snapshots = path && DAMAGED.includes(x.code) ? await api.snapshotsAt(path).catch(() => []) : [];
      if (path && snapshots.length > 0) setDamaged({path, problem: x.message, snapshots});
      else if (x.code !== 'cancelled') setProblem(x.message);
    }
  };
  const openProject = (path: string, note?: string) => replace(() => run('Opening', progress => api.openProject(path, progress)), path, note);
  const recover = async (path: string, name: string) => {
    setDamaged(null);
    try {
      const aside = await api.recoverProject(path, name);
      await openProject(path, `The project was put back from a snapshot. The damaged files are in ${aside}.`);
    } catch (e) {
      setProblem(failure(e).message);
    }
  };
  /** Shows a new title. */
  const renamed = async () => {
    const solution = await api.solution();
    if (!solution) return;
    setOpened(o => o && {...o, solution});
    const {title, path} = solution.projects[0];
    const all = recentProjects().map(r => (r.path === path ? {title, path} : r));
    localStorage.setItem(RECENT, JSON.stringify(all));
    setRecent(all);
    void getCurrentWindow().setTitle(`${title} – ODIX Studio`);
  };

  useEffect(() => {
    // After a reload the backend still has everything open.
    void api.solution().then(s => s && show(s));
    const closing = getCurrentWindow().onCloseRequested(async e => {
      if (pane.current && !(await pane.current.save())) {
        const close = await ask('What you are editing can’t be saved. Close anyway? Studio will offer you the texts of entries and templates the next time you open the project.', {title: 'ODIX Studio', kind: 'warning', okLabel: 'Close anyway', cancelLabel: 'Keep editing'});
        if (!close) e.preventDefault();
      }
    });
    return () => void closing.then(stop => stop());
  }, []);

  const chooseProject = async () => {
    const path = await open({title: 'Open a project', filters: [{name: 'ODIX project', extensions: ['odixproj']}]});
    if (path) await openProject(path);
  };
  const chooseSources = async () => {
    const sources = await open({title: 'Import a dictionary', multiple: true, filters: [{name: 'MDict dictionary or source text', extensions: ['mdx', 'txt']}]});
    if (sources?.length) setDialog({sources});
  };

  const explorer = opened && (
    <nav aria-label="Solution">
      <div className="solution" title={opened.solution.path ?? 'This Solution is not saved to a file.'}>{opened.solution.name}</div>
      {opened.solution.projects.map(p => (
        <div key={p.id} className={p.id === opened.state.id ? 'project current' : 'project'} title={p.problem ?? p.path}>{p.title}</div>
      ))}
    </nav>
  );
  return (
    <>
      <header className="toolbar">
        <button onClick={() => setDialog('new')} disabled={!!job}>New project…</button>
        <button onClick={() => void chooseProject()} disabled={!!job}>Open…</button>
        <button onClick={() => void chooseSources()} disabled={!!job}>Import…</button>
      </header>
      {problem && <div className="notice error" role="alert">{problem}<button onClick={() => setProblem(null)} aria-label="Close">✕</button></div>}
      {notes.length > 0 && <div className="notice" role="status"><span>{notes.map(n => <div key={n}>{n}</div>)}</span><button onClick={() => setNotes([])} aria-label="Close">✕</button></div>}
      {job && <JobBar job={job} />}
      {opened ? (
        <ProjectPane key={opened.key} ref={pane} project={opened.state.id} first={opened.state} list={opened.list} explorer={explorer} onRenamed={() => void renamed()} />
      ) : (
        <div className="welcome">
          <h1>ODIX Studio</h1>
          <p>Start a dictionary, open a project, or import an MDX file or its source text.</p>
          {recent.length > 0 && <h2>Recent projects</h2>}
          {recent.map(r => (
            <button key={r.path} className="recent" onClick={() => void openProject(r.path)} disabled={!!job}>
              <b>{r.title}</b>
              <span>{r.path}</span>
            </button>
          ))}
        </div>
      )}
      {dialog === 'new' && <NewProject onClose={() => setDialog(null)} onCreate={(folder, title) => void replace(() => api.createProject(folder, title))} />}
      {damaged && <Recover problem={damaged.problem} snapshots={damaged.snapshots} onRecover={name => void recover(damaged.path, name)} onClose={() => {
        setDamaged(null);
        setProblem(damaged.problem);
      }} />}
      {dialog && dialog !== 'new' && (
        <ImportProject sources={dialog.sources} onClose={() => setDialog(null)}
          onImport={(folder, expand) =>
            void replace(async () => {
              const r = await run('Importing', progress => api.importProject(dialog.sources, folder, expand, progress));
              setNotes([`Imported ${r.entries.toLocaleString()} entries and ${r.redirects.toLocaleString()} redirects.`, ...r.warnings]);
              return r.solution;
            })
          } />
      )}
    </>
  );
}
