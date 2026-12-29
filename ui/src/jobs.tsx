// Long jobs: progress, cancelling and what to say about them.
import {useCallback, useEffect, useState} from 'react';
import {api, type Job} from './api';
import type {JobProgress} from './types';

const PHASES: Record<string, string> = {
  read: 'Reading entries',
  keys: 'Indexing headwords',
  fullText: 'Indexing text',
  train: 'Preparing compression',
  compress: 'Compressing',
  write: 'Writing',
  resources: 'Packing media',
  verify: 'Checking the result',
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
      <span>{job.title}{p && `: ${PHASES[p.phase] ?? 'Working'}`}</span>
      <progress value={part} max={1} />
      <span className="count">{p && p.done > 0 && (p.total ? `${p.done.toLocaleString()} of ${p.total.toLocaleString()}` : p.done.toLocaleString())}</span>
      <button onClick={() => void api.cancel(job.id)}>Cancel</button>
    </div>
  );
}
