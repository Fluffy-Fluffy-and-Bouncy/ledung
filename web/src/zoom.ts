// The zoom of a shot opened large (issue #552): where the image is and how large, as one view, so wheel, pinch, drag
// and the buttons all move the same numbers. A point of the image at (ix, iy) is on screen at (x + k·ix, y + k·iy),
// in the stage's own pixels; `k` is screen pixels per image pixel.

export interface ZoomView {
  k: number;
  x: number;
  y: number;
}

/**
 * The image whole and centred. A small one is scaled up by a whole number, so pixel art keeps every pixel the same
 * size (an 8 × 8 sprite in a 400 px stage is 50×, not 50.0×-ish with uneven pixels); a large one is scaled down to fit.
 */
export function fitView(w: number, h: number, stageW: number, stageH: number): ZoomView {
  if (w <= 0 || h <= 0 || stageW <= 0 || stageH <= 0) return { k: 1, x: 0, y: 0 };
  const fit = Math.min(stageW / w, stageH / h);
  const k = fit >= 1 ? Math.floor(fit) : fit;
  return { k, x: (stageW - w * k) / 2, y: (stageH - h * k) / 2 };
}

/** How far in and out: half the fit at the least, and at the most 16 screen pixels per image pixel or twice the fit. */
export function zoomLimits(fitK: number): { min: number; max: number } {
  return { min: Math.min(fitK, 1) / 2, max: Math.max(16, fitK * 2) };
}

/** Zoomed by `factor` around the stage point (px, py), which stays over the same image point; within the limits. */
export function zoomAt(v: ZoomView, factor: number, px: number, py: number, limits: { min: number; max: number }): ZoomView {
  const k = Math.min(limits.max, Math.max(limits.min, v.k * factor));
  const f = k / v.k;
  return { k, x: px - (px - v.x) * f, y: py - (py - v.y) * f };
}

/**
 * Two fingers moved from a0, b0 to a1, b1: zoomed by how much further apart they are, around where they were, then
 * moved with their midpoint, so the image follows the fingers.
 */
export function pinch(v: ZoomView, a0: Point, b0: Point, a1: Point, b1: Point, limits: { min: number; max: number }): ZoomView {
  const d0 = Math.hypot(b0.x - a0.x, b0.y - a0.y);
  const d1 = Math.hypot(b1.x - a1.x, b1.y - a1.y);
  const m0 = { x: (a0.x + b0.x) / 2, y: (a0.y + b0.y) / 2 };
  const m1 = { x: (a1.x + b1.x) / 2, y: (a1.y + b1.y) / 2 };
  const zoomed = d0 > 0 ? zoomAt(v, d1 / d0, m0.x, m0.y, limits) : v;
  return { k: zoomed.k, x: zoomed.x + m1.x - m0.x, y: zoomed.y + m1.y - m0.y };
}

export interface Point {
  x: number;
  y: number;
}

/**
 * Nearest-neighbour from one image pixel per screen pixel up, so pixel art stays crisp (issue #552). Below that the
 * browser's smoothing stays: a large screenshot shrunk pixel by pixel loses its text to jagged edges.
 */
export const crisp = (v: ZoomView): boolean => v.k >= 1;

/** The zoom as a person reads it: "100 %", "800 %", "35 %". */
export const zoomLabel = (v: ZoomView): string => `${Math.round(v.k * 100)} %`;
