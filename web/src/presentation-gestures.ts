export type Point = { x: number; y: number };
export type View = Point & { zoom: number };
export const fitted: View = { x: 0, y: 0, zoom: 1 };

export function swipeStep(dx: number, dy: number, width: number) {
  if (Math.abs(dx) < Math.max(36, Math.min(width * .13, 72)) || Math.abs(dx) < Math.abs(dy) * 1.35) return 0;
  return dx < 0 ? 1 : -1;
}

// Coordinates are relative to the frame centre. Keep the same point under
// the fingers while scaling, without dragging a fitted edge into blank space.
export function slideView(view: View, start: Point, end: Point, ratio: number,
  paper: { width: number; height: number }, frame: { width: number; height: number }): View {
  const zoom = Math.max(1, Math.min(5, view.zoom * ratio));
  if (zoom === 1) return fitted;
  function offset(axis: 'x' | 'y', size: 'width' | 'height') {
    const limit = Math.max(0, (paper[size] * zoom - frame[size]) / 2);
    const target = end[axis] - (start[axis] - view[axis]) * zoom / view.zoom;
    return Math.max(-limit, Math.min(limit, target));
  }
  return { x: offset('x', 'width'), y: offset('y', 'height'), zoom };
}

// The rail reserves space for all pages, but only visible thumbnails mount.
export const tileWidth = 96;
export function visiblePages(left: number, width: number, count: number) {
  const first = Math.max(0, Math.floor(left / tileWidth));
  const stop = Math.min(count, Math.ceil((left + width) / tileWidth));
  return Array.from({ length: width > 0 ? Math.max(0, stop - first) : 0 }, (_, i) => first + i);
}
