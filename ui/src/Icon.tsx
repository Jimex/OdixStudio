// The icons, drawn in the colour of the text around them.
const PATHS = {
  file: 'M4 2h5l3 3v9H4zM9 2v3h3',
  save: 'M3 3h8l2 2v8H3zM5 3v3h5V3M5 13V9h6v4',
  undo: 'M6 4L3 7l3 3M3 7h6a3.5 3.5 0 010 7H7',
  redo: 'M10 4l3 3-3 3M13 7H7a3.5 3.5 0 000 7h2',
  plus: 'M8 3v10M3 8h10',
  trash: 'M3 4.5h10M6 4.5V3h4v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5',
  build: 'M8 2l5 3v6l-5 3-5-3V5zM3 5l5 3 5-3M8 8v6',
  publish: 'M8 10V3M5 6l3-3 3 3M3 10v3h10v-3',
  clock: 'M8 2.5a5.5 5.5 0 100 11 5.5 5.5 0 000-11M8 5v3.2l2.2 1.3',
  into: 'M8 2v7M5 6l3 3 3-3M3 10v3h10v-3',
  phone: 'M5 2h6v12H5zM7.3 12h1.4',
  up: 'M5 9.5l3-3 3 3',
  down: 'M5 6.5l3 3 3-3',
  left: 'M9.5 5l-3 3 3 3',
  right: 'M6.5 5l3 3-3 3',
  search: 'M7 3a4 4 0 100 8 4 4 0 000-8M10 10l3.2 3.2',
  more: 'M4 8h.01M8 8h.01M12 8h.01',
  book: 'M3 3h4a1.5 1.5 0 011 .5A1.5 1.5 0 019 3h4v9.5H9a1.5 1.5 0 00-1 .5 1.5 1.5 0 00-1-.5H3zM8 3.5V13',
  folder: 'M2.5 4h4l1.2 1.5h5.8v7h-11z',
  library: 'M3 3h10v10H3zM3 10.5l3-3 2.5 2.5L10.5 8l2.5 2.5M10 5.8h.01',
  group: 'M2.5 4h4l1.2 1.5h5.8v7h-11zM10 7.5v3M8.5 9h3',
  close: 'M4.5 4.5l7 7M11.5 4.5l-7 7',
  check: 'M3.5 8.5l3 3 6-7',
  sliders: 'M3 5h6M12 5h1M3 11h1M7 11h6M10.5 3.5v3M5.5 9.5v3',
  solution: 'M2.5 3.5h5v4h-5zM8.5 8.5h5v4h-5zM5 7.5v3h3.5',
};
export type IconName = keyof typeof PATHS;

export const Icon = ({name, size = 16}: {name: IconName; size?: number}) => (
  <svg className="icon" aria-hidden width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={name === 'more' ? 2.2 : 1.3} strokeLinecap="round" strokeLinejoin="round">
    <path d={PATHS[name]} />
  </svg>
);
