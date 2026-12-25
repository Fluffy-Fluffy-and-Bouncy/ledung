// Issue #837: everything in Waiting for you starts at the same left edge (Martin, 2026-12-24: "please have all be left
// leaning"). This reads the rules in styles.css that could move a column sideways; test/loopback/waiting-left-edge.ts
// measures the pages themselves in a browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** The rules for `target`, alone or with other classes (.desk-body.review), whatever comes before it, at any width. */
const rulesFor = (target: string) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap((m) => m[1]!.split(',')
  .map((s) => s.trim())
  .filter((s) => [...s.split(/[\s>+~]+/).pop()!.split(/[:[]/)[0]!.matchAll(/\.[\w-]+/g)].some((c) => c[0] === target))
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

// "No opinions given." and an opinion with no pick take the page's .empty, which centres a box and its text.
test('an opinion box without a pick is not centred on a wide screen', () => {
  const box = css.match(/@media \(min-width: 761px\) \{\s*\.rec\.empty \{([^{}]*)\}/)?.[1] ?? '';
  assert.match(rulesFor('.empty').find((r) => r.selector === '.empty')?.body ?? '', /margin:\s*auto;\s*text-align:\s*center/, 'the rule it takes back');
  assert.match(box, /(?:^|;)\s*margin:\s*0\s*;/);
  assert.match(box, /(?:^|;)\s*text-align:\s*left\s*;/);
});

test('the answer bar is as wide as the blocks above it, and from edge to edge on a phone', () => {
  const sides = rulesFor('.req-bar').map(({ body }) => {
    const side = (property: string) => parseFloat(body.match(new RegExp(`(?:^|;)\\s*${property}:\\s*([^;]+)`))?.[1]!.trim().split(/\s+/)[1] ?? 'NaN');
    return { margin: side('margin'), padding: side('padding') };
  });
  assert.equal(sides.length, 2, 'the wide rule and the phone rule');
  assert.equal(sides[0]!.margin + sides[0]!.padding, 0, 'what the bar reaches past the blocks, its padding takes back');
  assert.ok(sides[0]!.margin < 0, 'it reaches past them, to cover a picked option\'s outline');
  // On a phone the padding is 0 all round, one value.
  assert.equal(sides[1]!.margin, -0.6, 'the phone rule takes back the column\'s 0.6rem');
});
