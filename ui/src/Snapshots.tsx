// Copies of a project to go back to.
import {ask} from '@tauri-apps/plugin-dialog';
import {useEffect, useState} from 'react';
import {api, failure} from './api';
import {Dialog} from './dialogs';
import type {SnapshotInfo} from './types';

const time = new Intl.DateTimeFormat(undefined, {dateStyle: 'medium', timeStyle: 'short'});
export const when = (at: string | number) => time.format(new Date(at));
export const size = (bytes: number) => (bytes < 1e6 ? `${Math.ceil(bytes / 1e3)} KB` : `${(bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0)} MB`);

export function Snapshots({project, writable, onRestore, onClose}: {project: string; writable: boolean; onRestore: (name: string) => void; onClose: () => void}) {
  const [all, setAll] = useState<SnapshotInfo[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const act = async (f: () => Promise<unknown>) => {
    setBusy(true);
    setNote(null);
    try {
      await f();
    } catch (e) {
      setNote(failure(e).message);
    }
    setAll(await api.snapshots(project).catch(() => []));
    setBusy(false);
  };
  useEffect(() => void act(async () => {}), []);
  const restore = async (s: SnapshotInfo) => {
    if (await ask(`Go back to the project as it was on ${when(s.at)}?\n\nEntries, redirects, templates and settings are put back. Media files stay as they are. A snapshot of the present state is made first.`, {title: 'ODIX Studio', kind: 'warning', okLabel: 'Go back', cancelLabel: 'Cancel'})) onRestore(s.name);
  };
  const remove = async (s: SnapshotInfo) => {
    if (await ask(`Delete the snapshot of ${when(s.at)}? This can’t be undone.`, {title: 'ODIX Studio', kind: 'warning', okLabel: 'Delete', cancelLabel: 'Cancel'})) await act(() => api.removeSnapshot(project, s.name));
  };
  return (
    <Dialog title="Snapshots" onClose={onClose}>
      <p className="hint">Studio makes a snapshot when a project is opened and every half hour while it is being changed. It keeps the newest three and the last one of each of five days. Those you make or keep yourself stay until you delete them. Media files are not in them.</p>
      {note && <div className="notice error" role="alert">{note}</div>}
      <div className="table snapshots">
        {all?.map(s => (
          <div key={s.name} className="line">
            <span className="grow">{when(s.at)}{s.kept && <b> · kept</b>}</span>
            <span className="count">{size(s.bytes)}</span>
            <button type="button" onClick={() => void restore(s)} disabled={!writable || busy}>Go back</button>
            <button type="button" onClick={() => void act(() => api.keepSnapshot(project, s.name))} disabled={!writable || busy || s.kept}>Keep</button>
            <button type="button" onClick={() => void remove(s)} disabled={!writable || busy}>Delete</button>
          </div>
        ))}
        {all?.length === 0 && <p className="empty">There are none yet.</p>}
      </div>
      <button type="button" disabled={!writable || busy} onClick={() => void act(async () => {
        await api.takeSnapshot(project, true, null);
      })}>Make a snapshot now</button>
    </Dialog>
  );
}

/** For a project whose files are damaged. */
export function Recover({problem, snapshots, onRecover, onClose}: {problem: string; snapshots: SnapshotInfo[]; onRecover: (name: string) => void; onClose: () => void}) {
  const [picked, setPicked] = useState(snapshots[0].name);
  return (
    <Dialog title="This project can’t be opened" action="Use this snapshot" ready onSubmit={() => onRecover(picked)} onClose={onClose}>
      <p>{problem}</p>
      <p>Studio can put a snapshot in its place. The damaged files are moved to the project’s <code>backups</code> folder, not deleted.</p>
      <div className="table snapshots">
        {snapshots.map(s => (
          <label key={s.name} className="line check">
            <input type="radio" name="snapshot" checked={picked === s.name} onChange={() => setPicked(s.name)} />
            <span className="grow">{when(s.at)}{s.kept && <b> · kept</b>}</span>
            <span className="count">{size(s.bytes)}</span>
          </label>
        ))}
      </div>
    </Dialog>
  );
}
