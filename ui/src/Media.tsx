// Where the project's pictures, sounds, styles and scripts come from.
import {ask, open} from '@tauri-apps/plugin-dialog';
import {useEffect, useRef, useState} from 'react';
import {api, failure} from './api';
import type {Run} from './jobs';
import {ChooseFiles} from './Library';
import type {LibraryUse, MediaFiles, MediaSource} from './types';

const nameOf = (s: MediaSource | undefined) => s?.library?.name ?? s?.path;

/** Asks for files and copies them into a folder. False when nothing was copied. */
export async function copyInto(folder: string, copy: (files: string[], replace: boolean) => Promise<string[]>): Promise<boolean> {
  const chosen = await open({title: `Copy files into ${folder}`, multiple: true});
  if (!chosen?.length) return false;
  const there = await copy(chosen, false);
  if (there.length === 0) return true;
  const names = there.slice(0, 5).join(', ') + (there.length > 5 ? '…' : '');
  if (!(await ask(`${there.length === 1 ? 'This file is' : `${there.length} files are`} in ${folder} already: ${names}\n\nReplace?`, {title: 'ODIX Studio', kind: 'warning', okLabel: 'Replace', cancelLabel: 'Cancel'}))) return false;
  await copy(chosen, true);
  return true;
}

export function FileList({files, sources, query, onQuery}: {files: MediaFiles; sources: MediaSource[]; query: string; onQuery: (q: string) => void}) {
  return (
    <>
      <div className="filter">
        <input type="search" value={query} placeholder="Filter files" aria-label="Filter media files" spellCheck={false} onChange={e => onQuery(e.target.value)} />
      </div>
      <div className="table files" aria-label="Media files">
        {files.files.map(f => (
          <div key={`${f.source} ${f.path}`} className="line">
            <span className="grow">{f.path}</span>
            {f.hidden && <span className="mark needs-review">not used</span>}
            <span className="quiet">{nameOf(sources[f.source])}</span>
          </div>
        ))}
      </div>
      {files.total > files.files.length && <p className="hint">The first {files.files.length.toLocaleString()} of {files.total.toLocaleString()} files. Filter to see others.</p>}
    </>
  );
}

export function Media({project, active, shared, writable, busy, run, onChange}: {
  project: string;
  active: boolean;
  /** Goes up when files of a library were changed. */
  shared: number;
  writable: boolean;
  busy: boolean;
  run: Run;
  onChange: () => void;
}) {
  const [sources, setSources] = useState<MediaSource[] | null>(null);
  const [query, setQuery] = useState('');
  const [files, setFiles] = useState<MediaFiles>({total: 0, files: []});
  const [problem, setProblem] = useState<string | null>(null);
  const [choosing, setChoosing] = useState<LibraryUse | null>(null);
  const calls = useRef(0);

  const find = async (q: string) => {
    const call = ++calls.current;
    const f = await api.mediaFiles(project, q);
    if (call === calls.current) setFiles(f);
  };
  /** Does something and shows what is there afterwards. */
  const act = async (f: () => Promise<unknown>) => {
    setProblem(null);
    try {
      await f();
    } catch (e) {
      const x = failure(e);
      if (x.code !== 'cancelled') setProblem(x.message);
    }
    setSources(await api.media(project));
    await find(query);
  };
  useEffect(() => {
    if (active) void act(async () => {});
  }, [active, project, shared]);

  const add = (path: string) =>
    act(async () => {
      await run('Adding media', progress => api.addMediaSource(project, path, progress));
      onChange();
    });
  const addFolder = async () => {
    const path = await open({title: 'Add a folder of media', directory: true});
    if (path) await add(path);
  };
  const addPackage = async () => {
    const path = await open({title: 'Add a package of media', filters: [{name: 'ZIP or MDD', extensions: ['zip', 'mdd']}]});
    if (path) await add(path);
  };
  const addFiles = (source: string) =>
    act(async () => {
      if (await copyInto(source, (chosen, replace) => api.addMediaFiles(project, source, chosen, replace))) onChange();
    });
  const change = (f: () => Promise<unknown>) =>
    act(async () => {
      await f();
      onChange();
    });
  const arrange = (paths: string[]) => change(() => api.setMedia(project, paths));
  const chooseLibrary = (title: string) => open({title, filters: [{name: 'ODIX library', extensions: ['odixlib']}]});
  const addLibrary = async () => {
    const path = await chooseLibrary('Use a shared library');
    if (path) await change(() => api.addLibrary(project, path));
  };
  const locate = async (l: LibraryUse) => {
    const path = await chooseLibrary('Where is the library now?');
    if (path) await change(() => api.locateLibrary(project, l.id, path));
  };
  const ownCopy = (l: LibraryUse) => change(() => run('Copying the library’s files', progress => api.ownCopy(project, l.id, progress)));
  const move = (i: number, by: -1 | 1) => {
    const paths = sources!.map(s => s.path);
    [paths[i], paths[i + by]] = [paths[i + by], paths[i]];
    void arrange(paths);
  };
  const off = !writable || busy;
  return (
    <div className="scroll">
      <div className="bar">
        <button onClick={() => void addFolder()} disabled={off}>Add folder…</button>
        <button onClick={() => void addPackage()} disabled={off}>Add ZIP or MDD…</button>
        <button onClick={() => void addLibrary()} disabled={off}>Add library…</button>
        <button onClick={() => void act(async () => onChange())}>Look again</button>
      </div>
      {problem && <div className="notice error" role="alert">{problem}</div>}
      <p className="hint">When several sources have a file of the same path, the first one is used. A folder outside the project, and any MDD file, is packed into a new ZIP in the project. A shared library stays where it is, and a build takes its files as they are then.</p>
      <div className="table" aria-label="Media sources">
        {sources?.map((s, i) => (
          <div key={s.path} className="line">
            <span className="grow" title={s.library ? s.path : undefined}>
              <b>{nameOf(s)}</b>{' '}
              <span className="quiet">{s.library ? 'shared' : s.is_zip ? 'ZIP' : 'folder'}, {s.library?.only && `${s.files.toLocaleString()} of `}{(s.library?.files ?? s.files).toLocaleString()} {(s.library?.files ?? s.files) === 1 ? 'file' : 'files'}</span>
              {s.problem && <span className="bad"> {s.problem}</span>}
              {!!s.library?.nothing.length && <span className="bad"> Not in the library: {s.library.nothing.join(', ')}</span>}
            </span>
            {s.library && (s.library.name === null ? (
              <button onClick={() => void locate(s.library!)} disabled={off}>Locate…</button>
            ) : (
              <>
                <button onClick={() => setChoosing(s.library)} disabled={off}>Choose files…</button>
                <button onClick={() => void ownCopy(s.library!)} disabled={off || !!s.problem || !s.files} title="Copies the files this project takes into a ZIP of its own. Later changes of the library no longer reach it.">Make own copy</button>
                <button onClick={() => void act(() => api.openMediaFolder(project, s.path))}>Open folder</button>
              </>
            ))}
            {!s.is_zip && !s.library && <button onClick={() => void addFiles(s.path)} disabled={off}>Add files…</button>}
            {!s.is_zip && !s.library && <button onClick={() => void act(() => api.openMediaFolder(project, s.path))}>Open folder</button>}
            <button onClick={() => move(i, -1)} disabled={off || i === 0} aria-label={`Move ${nameOf(s)} up`} title="Search this one earlier">↑</button>
            <button onClick={() => move(i, 1)} disabled={off || i === sources.length - 1} aria-label={`Move ${nameOf(s)} down`} title="Search this one later">↓</button>
            <button onClick={() => void arrange(sources.filter(x => x !== s).map(x => x.path))} disabled={off} title="Take it out of the project. The files stay on the disk.">Remove from project</button>
          </div>
        ))}
        {sources?.length === 0 && <p className="empty">This project has no media.</p>}
      </div>
      <FileList files={files} sources={sources ?? []} query={query} onQuery={q => {
        setQuery(q);
        void find(q);
      }} />
      {choosing && <ChooseFiles project={project} library={choosing} name={choosing.name ?? ''} onClose={() => setChoosing(null)} onChoose={only => {
        setChoosing(null);
        void change(() => api.setLibraryFiles(project, choosing.id, only));
      }} />}
    </div>
  );
}
