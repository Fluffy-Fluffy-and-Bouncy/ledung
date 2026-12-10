// The Markdown every page draws with (Markdown.tsx), kept apart so a test can render it in Node (issue #576): GitHub's
// tables and lists, and the colour notation (issue #537). No raw-HTML plugin, so HTML in a text is never rendered.
import remarkGfm from 'remark-gfm';
import { remarkColours } from '../colours.ts';

export const MARKDOWN_PLUGINS = [remarkGfm, remarkColours];
