// Long jobs: progress, cancelling and what to say about them.
import {useCallback, useEffect, useState} from 'react';
import {api, type Job} from './api';
import {num, t} from './i18n';
import type {JobProgress} from './types';

const PHASES: Record<string, string> = {
  read: t('Reading entries'),
  keys: t('Indexing headwords'),
  fullText: t('Indexing text'),
  train: t('Preparing compression'),
  compress: t('Compressing'),
  write: t('Writing'),
  resources: t('Packing media'),
  verify: t('Checking the result'),
};

export interface Running {
  id: number;
  title: string;
  progress: JobProgress | null;
}

export type Run = <T>(title: string, start: (progress: (p: JobProgress) => void) => Job<T>) => Promise<T>;

/** Runs one job at a time and shows it. */
export function useJob() {
  const [job, setJob] = useState<Running | null>(null);
  const run = useCallback(async <T,>(title: string, start: (progress: (p: JobProgress) => void) => Job<T>): Promise<T> => {
    const j = start(progress => setJob(r => r && {...r, progress}));
    setJob({id: j.id, title, progress: null});
    try {
      return await j.result;
    } finally {
      setJob(null);
    }
  }, []);
  return {job, run};
}

/** Shows a job, unless it is over at once. */
export function JobBar({job}: {job: Running}) {
  const [shown, setShown] = useState(0);
  useEffect(() => {
    const timer = setTimeout(() => setShown(job.id), 300);
    return () => clearTimeout(timer);
  }, [job.id]);
  if (shown !== job.id) return null;
  const p = job.progress;
  const part = p?.total ? p.done / p.total : undefined;
  return (
    <div className="job" role="status">
      <span>{p ? t('{title}: {phase}', {title: job.title, phase: PHASES[p.phase] ?? t('Working')}) : job.title}</span>
      <progress value={part} max={1} />
      <span className="count">{p && p.done > 0 && (p.total ? t('{n} of {all}', {n: p.done, all: p.total}) : num(p.done))}</span>
      <button onClick={() => void api.cancel(job.id)}>{t('Cancel')}</button>
    </div>
  );
}
