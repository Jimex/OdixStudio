// Publishing: where to, and what was found.
import {open} from '@tauri-apps/plugin-dialog';
import {useState} from 'react';
import {Dialog} from './dialogs';
import type {PublishCheck} from './types';
import {count, entries} from './words';

const FOLDERS = 'publish-folders';
const folders = (): Record<string, string> => {
  try {
    return JSON.parse(localStorage.getItem(FOLDERS) ?? '{}') as Record<string, string>;
  } catch {
    return {};
  }
};

/** Today where the author is, as 2026-12-29. */
export function today(): string {
  const d = new Date();
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

export function PublishDialog({project, profiles, chosen, onPublish, onClose}: {project: string; profiles: string[]; chosen: string; onPublish: (to: string, profile: string) => void; onClose: () => void}) {
  const [to, setTo] = useState(folders()[project] ?? '');
  const [profile, setProfile] = useState(profiles.includes('release') ? 'release' : chosen);
  const browse = async () => {
    const dir = await open({directory: true, title: 'Where should the finished files go?', defaultPath: to || undefined});
    if (dir) setTo(dir);
  };
  const publish = () => {
    // On this computer only: a path means nothing on another.
    localStorage.setItem(FOLDERS, JSON.stringify({...folders(), [project]: to.trim()}));
    onPublish(to.trim(), profile);
  };
  return (
    <Dialog title="Publish" action="Publish" ready={!!to.trim() && !!profile} onSubmit={publish} onClose={onClose}>
      <label>
        Folder
        <span className="field">
          <input value={to} onChange={e => setTo(e.target.value)} placeholder="A folder outside the project" spellCheck={false} />
          <button type="button" onClick={() => void browse()}>Browse…</button>
        </span>
      </label>
      <label>
        Build profile
        <select value={profile} onChange={e => setProfile(e.target.value)}>
          {profiles.map(p => <option key={p}>{p}</option>)}
        </select>
      </label>
      <p className="hint">Studio checks and builds the dictionary, then puts it in a new folder with today’s date in this one. What is there already stays. If there are problems, it asks first.</p>
    </Dialog>
  );
}

const UNSET: Record<string, string> = {author: 'author', licence: 'licence', languages: 'language'};

/** What an author may want to know, though it stops nothing. */
export function remarks(c: PublishCheck): string {
  const list = (l: string[]) => (l.length > 1 ? `${l.slice(0, -1).join(', ')} or ${l[l.length - 1]}` : l[0]);
  const parts = [];
  if (c.unset.length) parts.push(`The settings name no ${list(c.unset.map(u => UNSET[u] ?? u))}.`);
  if (c.draft) parts.push(`${entries(c.draft)} ${c.draft === 1 ? 'is a draft' : 'are drafts'}.`);
  if (c.needs_review) parts.push(`${entries(c.needs_review)} ${c.needs_review === 1 ? 'needs' : 'need'} review.`);
  if (c.check.dead_links_count) parts.push(`${count(c.check.dead_links_count, 'linked word has', 'linked words have')} no entry.`);
  if (c.no_full_text) parts.push(`The profile “${c.build.profile}” makes no full-text index.`);
  return parts.join(' ');
}

/** What was built waits for the author, because the check found problems. */
export function NotYet({check, busy, onShow, onPublish, onLeave}: {check: PublishCheck; busy: boolean; onShow: () => void; onPublish: () => void; onLeave: () => void}) {
  const c = check.check;
  const found = [
    c.nowhere_count && count(c.nowhere_count, 'redirect leads nowhere', 'redirects lead nowhere'),
    c.circles_count && count(c.circles_count, 'redirect leads in a circle', 'redirects lead in a circle'),
    c.missing_media_count && count(c.missing_media_count, 'media file is missing', 'media files are missing'),
    c.missing_sources.length && count(c.missing_sources.length, 'media source is missing', 'media sources are missing'),
    c.library_problems.length && count(c.library_problems.length, 'problem with shared libraries', 'problems with shared libraries'),
    c.control_characters_count && count(c.control_characters_count, 'word has a control character', 'words have control characters'),
    c.entries_without_key + c.redirects_without_key && count(c.entries_without_key + c.redirects_without_key, 'word can’t be looked up', 'words can’t be looked up'),
  ].filter(Boolean);
  return (
    <div className="notice recovered" role="alert">
      <span>
        <b>Not published yet.</b> The check found: {found.join(', ')}. {remarks(check)}
        <div>
          <button onClick={onShow}>Show the problems</button>
          <button onClick={onPublish} disabled={busy}>Publish anyway</button>
          <button onClick={onLeave} disabled={busy}>Don’t publish</button>
        </div>
      </span>
    </div>
  );
}
