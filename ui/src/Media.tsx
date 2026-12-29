// Where the project's pictures, sounds, styles and scripts come from.
import {ask, open} from '@tauri-apps/plugin-dialog';
import {useEffect, useRef, useState} from 'react';
import {api, failure} from './api';
import type {Run} from './jobs';
import type {MediaFiles, MediaSource} from './types';

export function Media({project, active, writable, busy, run, onChange}: {
  project: string;
  active: boolean;
  writable: boolean;
  busy: boolean;
  run: Run;
  onChange: () => void;
}) {
  const [sources, setSources] = useState<MediaSource[] | null>(null);
  const [query, setQuery] = useState('');
  const [files, setFiles] = useState<MediaFiles>({total: 0, files: []});
  const [problem, setProblem] = useState<string | null>(null);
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
  }, [active, project]);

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
  const addFiles = async (source: string) => {
    const chosen = await open({title: `Copy files into ${source}`, multiple: true});
    if (!chosen?.length) return;
    await act(async () => {
      const there = await api.addMediaFiles(project, source, chosen, false);
      if (there.length > 0) {
        const names = there.slice(0, 5).join(', ') + (there.length > 5 ? '…' : '');
        if (!(await ask(`${there.length === 1 ? 'This file is' : `${there.length} files are`} in ${source} already: ${names}\n\nReplace?`, {title: 'ODIX Studio', kind: 'warning', okLabel: 'Replace', cancelLabel: 'Cancel'}))) return;
        await api.addMediaFiles(project, source, chosen, true);
      }
      onChange();
    });
  };
  const arrange = (paths: string[]) =>
    act(async () => {
      await api.setMedia(project, paths);
      onChange();
    });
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
        <button onClick={() => void act(async () => onChange())}>Look again</button>
      </div>
      {problem && <div className="notice error" role="alert">{problem}</div>}
      <p className="hint">When several sources have a file of the same path, the first one is used. A folder outside the project, and any MDD file, is packed into a new ZIP in the project.</p>
      <div className="table" aria-label="Media sources">
        {sources?.map((s, i) => (
          <div key={s.path} className="line">
            <span className="grow"><b>{s.path}</b> <span className="quiet">{s.is_zip ? 'ZIP' : 'folder'}, {s.files.toLocaleString()} {s.files === 1 ? 'file' : 'files'}</span>{s.problem && <span className="bad"> {s.problem}</span>}</span>
            {!s.is_zip && <button onClick={() => void addFiles(s.path)} disabled={off}>Add files…</button>}
            {!s.is_zip && <button onClick={() => void act(() => api.openMediaFolder(project, s.path))}>Open folder</button>}
            <button onClick={() => move(i, -1)} disabled={off || i === 0} aria-label={`Move ${s.path} up`} title="Search this one earlier">↑</button>
            <button onClick={() => move(i, 1)} disabled={off || i === sources.length - 1} aria-label={`Move ${s.path} down`} title="Search this one later">↓</button>
            <button onClick={() => void arrange(sources.filter(x => x !== s).map(x => x.path))} disabled={off} title="Take it out of the project. The files stay on the disk.">Remove from project</button>
          </div>
        ))}
        {sources?.length === 0 && <p className="empty">This project has no media.</p>}
      </div>
      <div className="filter">
        <input type="search" value={query} placeholder="Filter files" aria-label="Filter media files" spellCheck={false}
          onChange={e => {
            setQuery(e.target.value);
            void find(e.target.value);
          }} />
      </div>
      <div className="table files" aria-label="Media files">
        {files.files.map(f => (
          <div key={`${f.source} ${f.path}`} className="line">
            <span className="grow">{f.path}</span>
            {f.hidden && <span className="mark needs-review">not used</span>}
            <span className="quiet">{sources?.[f.source]?.path}</span>
          </div>
        ))}
      </div>
      {files.total > files.files.length && <p className="hint">The first {files.files.length.toLocaleString()} of {files.total.toLocaleString()} files. Filter to see others.</p>}
    </div>
  );
}
