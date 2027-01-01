// The entries of a project.
import {type Ref, useCallback} from 'react';
import {api} from './api';
import {t} from './i18n';
import type {ListView, Row, Status} from './types';
import {type Keys, type ListHandle, VirtualList} from './VirtualList';

export const STATUS: Record<Status, string> = {none: '', draft: t('Draft'), 'needs-review': t('Review'), done: t('Done')};

const id = (r: Row) => r[0];
const draw = (r: Row) => (
  <>
    <span className="head">{r[1]}</span>
    {r[2] !== 'none' && <span className={`mark ${r[2]}`}>{STATUS[r[2]]}</span>}
  </>
);

export function EntryList({project, onSelect, ...rest}: {
  project: string;
  view: ListView;
  filter: string;
  selected: string | null;
  position: number | null;
  /** When several rows are selected: whether this one is. */
  chosen?: (position: number) => boolean;
  onSelect: (uid: string, position: number, keys: Keys) => void;
  onAll: () => void;
  ref?: Ref<ListHandle<Row>>;
}) {
  const fetch = useCallback((gen: number, start: number, count: number) => api.rows(project, gen, start, count), [project]);
  return <VirtualList label={t('Entries')} fetch={fetch} id={id} draw={draw} onSelect={(r, i, keys) => onSelect(r[0], i, keys)} {...rest} />;
}
