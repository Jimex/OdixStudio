// Unsaved texts are written to a file of their own about once a second, so that a crash costs
// next to nothing.
import {useCallback, useEffect, useReducer, useRef} from 'react';
import {api, failure} from './api';
import {t} from './i18n';
import type {Unsaved} from './types';

const DELAY = 1000;

const key = (u: Unsaved) => (u.kind === 'entry' ? u.draft.uid : u.part);
const same = (a: Unsaved | undefined, b: Unsaved) => (b.kind === 'entry' ? a?.kind === 'entry' && a.draft === b.draft : a?.kind === 'template' && a.text === b.text);

/** Keeps `unsaved`, everything that is not saved now. */
export function useKeep(project: string, unsaved: Unsaved[], onProblem: (text: string) => void) {
  const latest = useRef({unsaved, onProblem});
  latest.current = {unsaved, onProblem};
  const kept = useRef(new Map<string, Unsaved>()).current;
  const [, again] = useReducer((x: number) => x + 1, 0);
  const timer = useRef(0);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const failed = useRef(false);

  /** Brings the files in line with what is unsaved now. */
  const flush = useCallback(() => {
    const run = async () => {
      try {
        const now = new Map(latest.current.unsaved.map(u => [key(u), u]));
        for (const [k, u] of [...kept]) {
          if (now.has(k)) continue;
          await api.forgetDraft(project, u);
          kept.delete(k);
        }
        for (const [k, u] of now) {
          if (same(kept.get(k), u)) continue;
          await api.keepDraft(project, u);
          kept.set(k, u);
        }
        failed.current = false;
      } catch (e) {
        // Said once: it would come back every second.
        if (!failed.current) latest.current.onProblem(t('Unsaved text can’t be kept for the case of a crash: {problem}', {problem: failure(e).message}));
        failed.current = true;
      }
    };
    return (queue.current = queue.current.then(run));
  }, [project]);

  const behind = unsaved.length !== kept.size || unsaved.some(u => !same(kept.get(key(u)), u));
  useEffect(() => {
    // Typing doesn't put it off.
    if (!behind || timer.current) return;
    timer.current = setTimeout(
      () =>
        void flush().then(() => {
          timer.current = 0;
          again();
        }),
      DELAY,
    );
  });
  useEffect(() => () => clearTimeout(timer.current), []);
  return flush;
}
