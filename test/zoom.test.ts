// The zoom of a shot opened large (issue #552): fitting, zooming around a point, pinching, and when it draws crisp.
// The expected numbers are worked out by hand from the geometry, not taken from a run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crisp, fitView, pinch, zoomAt, zoomLabel, zoomLimits } from '../web/src/zoom.ts';

test('a small image fits by a whole number, so every pixel is as large as the next; a large one shrinks to fit', () => {
  // 8 × 8 in 400 × 300: 37.5× would fit, 37× is used, centred: (400 − 296) / 2 = 52, (300 − 296) / 2 = 2.
  assert.deepEqual(fitView(8, 8, 400, 300), { k: 37, x: 52, y: 2 });
  // 1280 × 800 in 640 × 600: half size, 640 × 400, centred vertically at 100.
  assert.deepEqual(fitView(1280, 800, 640, 600), { k: 0.5, x: 0, y: 100 });
  // Exactly the stage's size: 1×, no offset.
  assert.deepEqual(fitView(640, 480, 640, 480), { k: 1, x: 0, y: 0 });
  // Nothing loaded or no room yet: a harmless view.
  assert.deepEqual(fitView(0, 0, 640, 480), { k: 1, x: 0, y: 0 });
});

test('zooming keeps the point under the pointer still, within the limits', () => {
  const lim = { min: 0.25, max: 16 };
  const v = { k: 1, x: 0, y: 0 };
  // Image point (100, 50) is under the pointer at (100, 50); at 2× it must still be: x = 100 − 2·100 = −100.
  const z = zoomAt(v, 2, 100, 50, lim);
  assert.deepEqual(z, { k: 2, x: -100, y: -50 });
  assert.equal(z.x + z.k * 100, 100);
  assert.equal(z.y + z.k * 50, 50);
  // Past the most: held at 16, the point still under the pointer.
  const far = zoomAt(v, 100, 10, 10, lim);
  assert.equal(far.k, 16);
  assert.equal(far.x + far.k * 10, 10);
  // Past the least: held at 0.25.
  assert.equal(zoomAt(v, 0.01, 0, 0, lim).k, 0.25);
});

test('the limits: in to 16× (or twice the fit), out to half the fit or half of 1×', () => {
  assert.deepEqual(zoomLimits(0.5), { min: 0.25, max: 16 });
  assert.deepEqual(zoomLimits(37), { min: 0.5, max: 74 });
});

test('a pinch zooms by how far the fingers spread, around them, and follows their midpoint', () => {
  const lim = { min: 0.1, max: 100 };
  const v = { k: 1, x: 0, y: 0 };
  // Fingers at (90, 100) and (110, 100) spread to (80, 100) and (120, 100): twice as far apart, around (100, 100).
  assert.deepEqual(pinch(v, { x: 90, y: 100 }, { x: 110, y: 100 }, { x: 80, y: 100 }, { x: 120, y: 100 }, lim), { k: 2, x: -100, y: -100 });
  // The same distance, both moved 30 right: a plain move.
  assert.deepEqual(pinch(v, { x: 90, y: 100 }, { x: 110, y: 100 }, { x: 120, y: 100 }, { x: 140, y: 100 }, lim), { k: 1, x: 30, y: 0 });
  // Fingers on one spot (no distance): only the move.
  assert.deepEqual(pinch(v, { x: 5, y: 5 }, { x: 5, y: 5 }, { x: 6, y: 5 }, { x: 6, y: 5 }, lim), { k: 1, x: 1, y: 0 });
});

test('crisp (nearest-neighbour) from 100 % up, smooth below; the label in whole per cent', () => {
  assert.equal(crisp({ k: 1, x: 0, y: 0 }), true);
  assert.equal(crisp({ k: 37, x: 0, y: 0 }), true);
  assert.equal(crisp({ k: 0.5, x: 0, y: 0 }), false);
  assert.equal(zoomLabel({ k: 0.354, x: 0, y: 0 }), '35 %');
  assert.equal(zoomLabel({ k: 8, x: 0, y: 0 }), '800 %');
});
