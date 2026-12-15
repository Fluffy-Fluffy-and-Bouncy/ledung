// One Tab stop per part of a page (issue #542, Simon 2026-12-02 after trying the preview: "tab and shift + tab. I think
// it should switch between components, not each option within a component"). The standard roving tabindex: in a group
// (a decision's options, the sign-off, the evidence thumbnails) one item has tabindex 0 and the rest -1, and the arrow
// keys move the focus inside it. Moving never picks: Space or Enter does, as on any button, and 1–9 still pick.
import { useState, type FocusEvent, type KeyboardEvent } from 'react';

/** Where an arrow key (or Home / End) moves the focus among `count` items from `at`, wrapping; null for any other key. */
export function roveTo(key: string, at: number, count: number): number | null {
  if (count < 1) return null;
  if (key === 'ArrowDown' || key === 'ArrowRight') return (at + 1) % count;
  if (key === 'ArrowUp' || key === 'ArrowLeft') return (at - 1 + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}

/** The marker on a group's items; the group's container takes the handlers. */
export const ROVE = 'data-rove';

/**
 * A group's roving Tab stop. `preferred` is the item Tab lands on before any is focused (the picked one, else the first);
 * after that it is the one last focused. Spread `group` on the container and give each item `tabIndex={tabIndex(i)}` and
 * the `data-rove` attribute.
 */
export function useRoving(count: number, preferred: number) {
  const [at, setAt] = useState<number | null>(null);
  const stop = at !== null && at < count ? at : Math.min(Math.max(preferred, 0), Math.max(count - 1, 0));
  const items = (box: HTMLElement) => [...box.querySelectorAll<HTMLElement>(`[${ROVE}]`)];
  return {
    tabIndex: (i: number) => (i === stop ? 0 : -1),
    group: {
      onFocus: (e: FocusEvent<HTMLElement>) => {
        const i = items(e.currentTarget).indexOf(e.target as HTMLElement);
        if (i >= 0) setAt(i);
      },
      onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
        if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
        const list = items(e.currentTarget);
        const from = list.indexOf(e.target as HTMLElement);
        if (from < 0) return;
        const to = roveTo(e.key, from, list.length);
        if (to === null) return;
        // The arrows are the group's here: never the page's ← / → between requests, nor a scroll.
        e.preventDefault();
        e.stopPropagation();
        list[to]!.focus();
        setAt(to);
      },
    },
  };
}
