const icons = {
  play: 'M6 4l13 8-13 8Z',
  pause: 'M8 4v16m8-16v16',
  cite: 'M8 8H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2v-3M10 14 21 3m-8 0h8v8',
  image:
    'M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM3 17l5-5 4 4 3-3 6 6M17 9a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0Z',
  video: 'M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM10 8l6 4-6 4Z',
  audio: 'M3 11v2m4-6v10m5-14v18m5-15v12m4-8v4',
  camera: 'M5 7h2l2-3h6l2 3h2q3 0 3 3v7q0 3-3 3H5q-3 0-3-3v-7q0-3 3-3ZM16 13a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
  folder: 'M3 7V6q0-2 2-2h4l3 3h7q2 0 2 2v9q0 2-2 2H5q-2 0-2-2V7zm0 2h18',
  file: 'M5 5q0-2 2-2h7l5 5v11q0 2-2 2H7q-2 0-2-2ZM13 3v6h6m-10 4h6m-6 4h4',
  check: 'm5 12 5 5L20 7',
  close: 'm6 6 12 12M18 6 6 18',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6',
  up: 'M12 20V4m-7 7 7-7 7 7',
  chevron: 'm6 9 6 6 6-6',
  expand: 'M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6',
  shrink: 'M10 4v6H4m16 0h-6V4m0 16v-6h6M4 14h6v6',
};
export function MediaIcon({ kind }: { kind: keyof typeof icons }) {
  return (
    <svg
      className="media-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={icons[kind]} />
    </svg>
  );
}
