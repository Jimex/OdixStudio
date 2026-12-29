// The dictionary's settings, from the project's manifest.
import {type ReactNode, type Ref, useEffect, useImperativeHandle, useState} from 'react';
import {api, failure} from './api';
import type {Run} from './jobs';
import type {Settings as Values} from './types';

export interface SettingsHandle {
  /** Saves what was changed. Fails with a text. */
  save: () => Promise<void>;
}

const Field = ({label, hint, children}: {label: string; hint?: string; children: ReactNode}) => (
  <label className="setting">
    <span>{label}</span>
    <span>{children}{hint && <small>{hint}</small>}</span>
  </label>
);

export function Settings({project, writable, version, run, onDirty, onSaved, ref}: {
  project: string;
  writable: boolean;
  /** Changes when they were changed elsewhere. */
  version: number;
  run: Run;
  onDirty: (dirty: boolean) => void;
  onSaved: () => Promise<void>;
  ref?: Ref<SettingsHandle>;
}) {
  const [saved, setSaved] = useState<Values | null>(null);
  const [s, setS] = useState<Values | null>(null);
  const [languages, setLanguages] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const show = (v: Values) => {
    setSaved(v);
    setS(v);
    setLanguages(v.languages.join(', '));
  };
  useEffect(() => void api.settings(project).then(show, e => setProblem(failure(e).message)), [project, version]);

  const now = s && {...s, languages: languages === saved?.languages.join(', ') ? s.languages : languages.split(',').map(l => l.trim()).filter(Boolean)};
  const dirty = JSON.stringify(now) !== JSON.stringify(saved);
  useEffect(() => onDirty(dirty), [dirty]);
  const save = async () => {
    if (!now || !dirty) return;
    setProblem(null);
    try {
      await run('Saving the settings', progress => api.saveSettings(project, now, progress));
      await onSaved();
    } catch (e) {
      const x = failure(e);
      setProblem(x.code === 'changed-on-disk' ? 'Another program changed the settings meanwhile. “Revert” reads them again; what you changed here is then lost.' : x.message);
      throw e;
    }
  };
  useImperativeHandle(ref, () => ({save}));
  const revert = async () => {
    setProblem(null);
    try {
      await run('Reading the settings', progress => api.reloadSettings(project, progress));
      show(await api.settings(project));
      await onSaved();
    } catch (e) {
      setProblem(failure(e).message);
    }
  };
  if (!s || !saved) return problem && <div className="notice error" role="alert">{problem}</div>;
  const set = (part: Partial<Values>) => setS({...s, ...part});
  const text = (name: 'title' | 'author' | 'licence' | 'strip_chars' | 'file_name') => <input value={s[name]} onChange={e => set({[name]: e.target.value})} spellCheck={false} />;
  const keys = s.casefold !== saved.casefold || s.strip_marks !== saved.strip_marks || s.strip_chars !== saved.strip_chars;
  return (
    <form className="scroll" onSubmit={e => {
      e.preventDefault();
      void save().catch(() => {});
    }}>
      <div className="bar top">
        <button className="primary" disabled={!writable || !dirty}>Save settings</button>
        <button type="button" onClick={() => void revert()} disabled={!writable || (!dirty && !problem)}>Revert</button>
      </div>
      {problem && <div className="notice error" role="alert">{problem}</div>}
      <fieldset disabled={!writable}>
        <h2>Dictionary</h2>
        <div className="card">
        <Field label="Title">{text('title')}</Field>
        <Field label="Description" hint="HTML"><textarea rows={5} value={s.description} onChange={e => set({description: e.target.value})} spellCheck={false} /></Field>
        <Field label="Languages" hint="Codes such as en, fr or zh-Hans, separated by commas"><input value={languages} onChange={e => setLanguages(e.target.value)} spellCheck={false} /></Field>
        <Field label="Author">{text('author')}</Field>
        <Field label="Licence">{text('licence')}</Field>
        <Field label="Entries are written in" hint={s.content !== saved.content ? 'The texts stay as they are. They will only be read in another way.' : undefined}>
          <select value={s.content} onChange={e => set({content: e.target.value as Values['content']})}>
            <option value="html">HTML</option>
            {saved.content === 'html-compact' && <option value="html-compact">HTML with MDict’s numbered styles</option>}
            <option value="markdown">Markdown</option>
            <option value="text">Plain text</option>
          </select>
        </Field>
        </div>
        <h2>Looking words up</h2>
        {keys && <div className="notice">The new rules are applied to every headword and redirect when you save.</div>}
        <div className="card">
        <Field label="Upper and lower case">
          <select value={s.casefold} onChange={e => set({casefold: e.target.value as Values['casefold']})}>
            <option value="full">No difference</option>
            <option value="turkic">No difference, with the Turkish and Azeri i</option>
            <option value="none">Different words</option>
          </select>
        </Field>
        <Field label="Accents"><span className="check"><input type="checkbox" checked={s.strip_marks} onChange={e => set({strip_marks: e.target.checked})} />Leave accents and other marks out, so that “cafe” finds “café”</span></Field>
        <Field label="Characters to leave out" hint="One after the other, such as -'">{text('strip_chars')}</Field>
        </div>
        <h2>Building</h2>
        <div className="card">
        <Field label="Name of the files">{text('file_name')}</Field>
        <Field label="Usual profile">
          <select value={s.default_profile} onChange={e => set({default_profile: e.target.value})}>{s.profiles.map(p => <option key={p.name}>{p.name}</option>)}</select>
        </Field>
        {s.profiles.map((p, i) => {
          const put = (part: Partial<typeof p>) => set({profiles: s.profiles.map((x, n) => (n === i ? {...x, ...part} : x))});
          return (
            <Field key={p.name} label={`Profile “${p.name}”`}>
              <span className="check">
                Compression <input type="number" min={1} max={22} value={p.level} onChange={e => put({level: e.target.valueAsNumber || 1})} aria-label={`Compression of ${p.name}`} />
                <label><input type="checkbox" checked={p.fts} onChange={e => put({fts: e.target.checked})} /> Full-text search</label>
                <label><input type="checkbox" checked={p.verify} onChange={e => put({verify: e.target.checked})} /> Check the finished file</label>
              </span>
            </Field>
          );
        })}
        </div>
      </fieldset>
    </form>
  );
}
