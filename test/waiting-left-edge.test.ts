// Issue #837: everything in Waiting for you starts at the same left edge (Martin, 2026-12-24: "please have all be left
// leaning"). This reads the rules in styles.css that could move a column sideways; test/loopback/waiting-left-edge.ts
// measures the pages themselves in a browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** The rules for `target`, whatever comes before it in the selector and at any width: selector and body. */
const rulesFor = (target: string) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap((m) => m[1]!.split(',')
  .map((s) => s.trim())
  .filter((s) => s.split(/[\s>+~]+/).pop()!.split(/[:[]/)[0] === target)
  .map((selector) => ({ selector, body: m[2]! })));
/** Those that centre it, or push it from the left: an auto margin at its left, or align-self or justify-self center. */
const moved = (target: string) => rulesFor(target).filter(({ body }) => {
  const last = (property: string) => [...body.matchAll(new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`, 'g'))].pop()?.[1]!.trim().split(/\s+/);
  const margin = last('margin');
  const left = last('margin-left')?.[0] ?? last('margin-inline')?.[0] ?? (margin && (margin[3] ?? margin[1] ?? margin[0]));
  return left === 'auto' || /(?:align|justify)-self:\s*center/.test(body);
}).map((r) => r.selector);

test('no column of Waiting for you is centred, with the sidebar shown or hidden', () => {
  assert.deepEqual(moved('.empty'), ['.empty'], 'the probe finds a centred block where there is one');
  for (const column of ['.desk', '.desk-body', '.req', '.req-blocks', '.empty-box', '.orders-fold']) {
    assert.deepEqual(moved(column), [], `${column} starts at the left edge`);
  }
  for (const column of ['.desk-body', '.req']) assert.ok(rulesFor(column).length > 0, `${column} is still the column's name`);
});

test('the answer bar is as wide as the blocks above it, and from edge to edge on a phone', () => {
  const margins = rulesFor('.req-bar').map((r) => r.body.match(/(?:^|;)\s*margin:\s*([^;]+)/)?.[1]).filter(Boolean);
  assert.deepEqual(margins, ['1.2rem 0 0', '1rem -0.6rem 0'], 'no side margin on a wide screen; the phone rule takes back the column\'s 0.6rem');
});
