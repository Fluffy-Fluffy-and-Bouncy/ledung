// browser_read's page reader (issue #749, docs/steps/browser-panel.md, "Driving"): run in an isolated world of the
// browser view, so the page's own scripts can't see or change it. It gives the text a person can see, with numbered
// references for links, buttons and fields, and keeps the elements behind the numbers in that world for step 2's
// actions. Hidden elements, aria-hidden ones, zero-size and off-page ones and tiny text are left out, so a page's hidden
// instructions are less likely to get through. Plain JavaScript in a function: it is sent as its source text.

/** The isolated world the reader runs in: its globals (the references) stay between calls, apart from the page's. */
export const READ_WORLD = 1749;

// The page's globals, declared here rather than through the DOM library, which would change the main process's types.
declare const document: any, window: any, globalThis: any, getComputedStyle: any, Node: any, HTMLInputElement: any, HTMLTextAreaElement: any, HTMLSelectElement: any;
type Element = any;

/* eslint-disable */
function readPage(): { text: string } {
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'META', 'LINK', 'IFRAME', 'FRAME', 'OBJECT', 'EMBED', 'CANVAS', 'svg', 'SVG', 'math']);
  const BLOCK = /^(ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|BR|DD|DIV|DL|DT|FIELDSET|FIGCAPTION|FIGURE|FOOTER|FORM|H[1-6]|HEADER|HR|LI|MAIN|NAV|OL|P|PRE|SECTION|TABLE|THEAD|TBODY|TR|UL|DETAILS|DIALOG|LEGEND|CAPTION)$/;
  const CELL = /^(TD|TH)$/;
  const ROLES: Record<string, string> = { button: 'button', link: 'link', checkbox: 'checkbox', radio: 'radio button', tab: 'tab', menuitem: 'menu item', switch: 'switch', combobox: 'list box', textbox: 'text field', option: 'option' };
  const LIMIT = 200_000;
  const refs: Element[] = [];
  const lines: string[] = [];
  let line = '';
  let size = 0;
  const flush = () => {
    const t = line.replace(/\s+/g, ' ').trim();
    if (t) {
      lines.push(t);
      size += t.length + 1;
    }
    line = '';
  };
  const add = (t: string) => {
    line += t;
  };
  const quote = (t: string) => `"${t.replace(/\s+/g, ' ').trim().slice(0, 150)}"`;

  /** Off the page: wholly left of or above the document, where a person can never scroll to it. */
  const offPage = (r: any) => r.right + window.scrollX <= 0 || r.bottom + window.scrollY <= 0;

  /** An element whose whole subtree no person sees. */
  function unseen(el: Element, st: any): boolean {
    if (el.getAttribute('aria-hidden') === 'true' || el.hidden || el.inert) return true;
    if (st.display === 'none' || Number(st.opacity) === 0 || st.contentVisibility === 'hidden') return true;
    const r = el.getBoundingClientRect();
    if (st.display !== 'contents' && r.width === 0 && r.height === 0 && st.overflow !== 'visible') return true;
    if (st.display !== 'contents' && (r.width > 0 || r.height > 0) && offPage(r)) return true;
    return false;
  }

  function nameOf(el: Element): string {
    const aria = el.getAttribute('aria-label');
    if (aria?.trim()) return aria;
    const by = el.getAttribute('aria-labelledby');
    if (by) {
      const t = by.split(/\s+/).map((id: string) => document.getElementById(id)?.textContent ?? '').join(' ').trim();
      if (t) return t;
    }
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
      const label = el.labels?.[0]?.textContent?.trim();
      if (label) return label;
      if ('placeholder' in el && el.placeholder) return el.placeholder;
      if (el instanceof HTMLInputElement && ['submit', 'button', 'reset'].includes(el.type) && el.value) return el.value;
      if (el.name) return el.name;
    }
    const inner = el.innerText?.trim();
    if (inner) return inner;
    const img = el.querySelector('img[alt]');
    if (img?.getAttribute('alt')?.trim()) return img.getAttribute('alt')!;
    return el.getAttribute('title') ?? '';
  }

  function kindOf(el: Element): string | null {
    const role = el.getAttribute('role');
    const tag = el.tagName;
    if (tag === 'A' && el.hasAttribute('href')) return 'link';
    if (tag === 'BUTTON' || tag === 'SUMMARY') return 'button';
    if (tag === 'SELECT') return 'list box';
    if (tag === 'TEXTAREA') return 'text area';
    if (tag === 'INPUT') {
      const type = el.type;
      if (type === 'hidden') return null;
      if (type === 'password') return 'password field';
      if (['submit', 'button', 'reset', 'image'].includes(type)) return 'button';
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio button';
      if (type === 'file') return 'file field';
      return `${type === 'text' ? 'text' : type} field`;
    }
    if (role && ROLES[role]) return ROLES[role]!;
    if (el.isContentEditable && !el.parentElement?.isContentEditable) return 'text field';
    return null;
  }

  function control(el: Element, kind: string): void {
    refs.push(el);
    let extra = '';
    if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) extra = el.checked ? ' (checked)' : ' (not checked)';
    else if (el instanceof HTMLSelectElement) extra = el.selectedOptions[0] ? ` (chosen: ${quote(el.selectedOptions[0].text)})` : '';
    // A password's value never: what is typed there stays the person's.
    else if ((el instanceof HTMLInputElement && el.type !== 'password' && !['submit', 'button', 'reset', 'image', 'file'].includes(el.type)) || el instanceof HTMLTextAreaElement) {
      extra = el.value ? ` (value: ${quote(el.value)})` : '';
    }
    if (el.disabled) extra += ' (disabled)';
    add(` [${refs.length}] ${kind} ${quote(nameOf(el))}${extra} `);
  }

  function walk(node: any): void {
    if (size > LIMIT) return;
    if (node.nodeType === Node.TEXT_NODE) {
      const parent = node.parentElement;
      const t = node.textContent ?? '';
      if (!parent || !t.trim()) {
        if (t) add(' ');
        return;
      }
      const st = getComputedStyle(parent);
      if (st.visibility !== 'visible' || parseFloat(st.fontSize) < 4) return;
      const range = document.createRange();
      range.selectNodeContents(node);
      const r = range.getBoundingClientRect();
      if ((r.width <= 1 && r.height <= 1) || offPage(r)) return;
      add(t);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    if (SKIP.has(el.tagName)) return;
    const st = getComputedStyle(el);
    if (unseen(el, st)) return;
    const kind = kindOf(el);
    if (kind) {
      if (st.visibility === 'visible') control(el, kind);
      return;
    }
    const block = BLOCK.test(el.tagName) || st.display === 'block' || st.display === 'flex' || st.display === 'grid' || st.display === 'list-item' || st.display === 'table-row';
    if (block) flush();
    const heading = /^H([1-6])$/.exec(el.tagName);
    if (heading) add(`${'#'.repeat(Number(heading[1]))} `);
    if (el.tagName === 'LI') add('- ');
    if (el.tagName === 'IMG') {
      const alt = el.getAttribute('alt')?.trim();
      if (alt && st.visibility === 'visible') add(` [image: ${alt.slice(0, 150)}] `);
      return;
    }
    const root = el.shadowRoot;
    for (const child of Array.from((root ?? el).childNodes)) walk(child);
    if (CELL.test(el.tagName)) add(' | ');
    if (block) flush();
  }

  if (document.body) walk(document.body);
  flush();
  globalThis.__ledungRefs = refs;
  return { text: lines.join('\n') };
}
/* eslint-enable */

/** The reader as the code the view runs: the function's source, called. */
export const READ_SCRIPT = `(${readPage.toString()})()`;
