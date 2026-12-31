// Building all projects of a Solution: what became of each, and the settings.
import {useState} from 'react';
import {failure} from './api';
import {Dialog} from './dialogs';
import {join, t, tx} from './i18n';
import {Icon} from './Icon';
import {JobBar, type Running} from './jobs';
import type {BuildStep, SolutionView} from './types';
import {entries} from './words';

/** One run of Build All, also after its end. */
export interface BuildRun {
  profile: string;
  /** Every project of the run, in its order; those that weren't reached yet are `waiting`. */
  steps: (Omit<BuildStep, 'state'> & {state: BuildStep['state'] | 'waiting'})[];
  running: boolean;
}

const STATES: Record<BuildRun['steps'][number]['state'], string> = {waiting: t('Waiting'), building: t('Building…'), built: t('Built'), failed: t('Failed'), skipped: t('Not built')};

export function BuildAllPanel({run, job, onOpen, onClose}: {run: BuildRun; job: Running | null; onOpen: (project: string) => void; onClose: () => void}) {
  const count = (state: string) => run.steps.filter(s => s.state === state).length;
  const at = run.steps.findIndex(s => s.state === 'building');
  const parts = [t('{n} built', {n: count('built')}), count('failed') && t('{n} failed', {n: count('failed')}), count('skipped') && t('{n} not built', {n: count('skipped')})].filter(p => typeof p === 'string');
  return (
    <section className="build-all" aria-label={t('Build All')}>
      {run.running && job ? (
        <JobBar job={at < 0 ? job : {...job, title: t('Building “{title}” ({n} of {all})', {title: run.steps[at].title, n: at + 1, all: run.steps.length})}} />
      ) : (
        <div className={`notice ${count('failed') || count('skipped') ? 'error' : 'good'}`} role="status">
          {t('Build All with the profile “{profile}”: {result}.', {profile: run.profile, result: join(parts)})}
          <button onClick={onClose} aria-label={t('Close')}><Icon name="close" /></button>
        </div>
      )}
      <div className="table">
        {run.steps.map(s => (
          <div className="line" key={s.project} data-state={s.state}>
            <span className={`state${s.state === 'failed' ? ' bad' : ''}`}>{STATES[s.state]}</span>
            <button onClick={() => onOpen(s.project)} title={s.path}>{s.title}</button>
            <span className="grow">
              {s.problem && <span className="bad">{failure({code: '', message: s.problem}).message}</span>}
              {s.built && tx('{entries}: {path}', {entries: entries(s.built.entries), path: <code>{s.built.odix}</code>})}
              {!!s.built?.left_out.length && ` ${t('{n} {n|redirect leads|redirects lead} to no entry and {n|was|were} left out.', {n: s.built.left_out.length})}`}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}

/** `marks` holds only the projects whose mark was changed. */
export function BuildAllSettings({solution, onSave, onClose}: {solution: SolutionView; onSave: (profile: string, stop: boolean, marks: [string, boolean][]) => void; onClose: () => void}) {
  const [profile, setProfile] = useState(solution.build_all.profile);
  const [stop, setStop] = useState(solution.build_all.stop_on_error);
  const [marks, setMarks] = useState<Record<string, boolean>>({});
  const projects = solution.projects.filter(p => !p.library);
  const marked = (p: SolutionView['projects'][number]) => marks[p.id] ?? p.build_all;
  const profiles = [...new Set([...projects.flatMap(p => p.profiles), solution.build_all.profile])].sort();
  const without = projects.filter(p => marked(p) && !p.problem && !p.profiles.includes(profile));
  return (
    <Dialog title={t('Settings of Build All')} action={t('Save')} ready onSubmit={() => onSave(profile, stop, projects.filter(p => marked(p) !== p.build_all).map(p => [p.id, marked(p)]))} onClose={onClose}>
      <label>
        {t('Build profile')}
        <select value={profile} onChange={e => setProfile(e.target.value)} aria-label={t('Profile of Build All')} autoFocus>
          {profiles.map(p => <option key={p}>{p}</option>)}
        </select>
      </label>
      {without.length > 0 && <p className="hint bad">{t('Without this profile, and therefore not built: {names}', {names: join(without.map(p => p.title))})}</p>}
      <label className="check">
        <input type="checkbox" checked={stop} onChange={e => setStop(e.target.checked)} />
        {t('Stop at the first project that can’t be built')}
      </label>
      <p>{t('Projects to build, in this order:')}</p>
      <div className="marks">
        {projects.map(p => (
          <label className="check" key={p.id}>
            <input type="checkbox" checked={marked(p)} onChange={e => setMarks({...marks, [p.id]: e.target.checked})} />
            {p.title}
          </label>
        ))}
      </div>
    </Dialog>
  );
}
