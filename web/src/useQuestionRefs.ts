// What question links (issue #782, questionRef.ts) read: the questions the page has, older ones read once
// when a link names them, and whether a link may show one at all.
import { useCallback, useMemo, useRef, useState } from 'react';
import type { ProjectInfo, QuestionInfo, SessionInfo } from '../../src/shared/protocol.ts';
import { api } from './api.ts';
import type { QuestionRefs } from './questionRef.ts';

/**
 * Whether a text written in `writer`'s session may show question `q` (Done looks like 4): a locked project's question
 * only in its own project's texts, like lockdown's "nothing reaches in". A text whose writer isn't known (a workflow's
 * file) shows no locked project's question; one whose project isn't known (a long-gone session) isn't held back.
 */
export function canShow(q: QuestionInfo, writer: string | undefined, projectOf: (sessionId: string) => string | undefined, lockedProject: (name: string) => boolean): boolean {
  const project = projectOf(q.sessionId);
  if (project === undefined || !lockedProject(project)) return true;
  return writer !== undefined && projectOf(writer) === project;
}

export function useQuestionRefs(questions: Record<number, QuestionInfo>, sessions: ReadonlyMap<string, SessionInfo>, projects: readonly ProjectInfo[], open: (id: number) => void): QuestionRefs {
  // Older questions read for a link, kept for the page's life; null: there is none (or it couldn't be read).
  const [read, setRead] = useState<Record<number, QuestionInfo | null>>({});
  const asked = useRef(new Set<number>());
  const load = useCallback((id: number) => {
    if (asked.current.has(id)) return;
    asked.current.add(id);
    api.question(id).then((q) => setRead((r) => ({ ...r, [id]: q })), () => setRead((r) => ({ ...r, [id]: null })));
  }, []);
  const openRef = useRef(open);
  openRef.current = open;
  return useMemo<QuestionRefs>(() => {
    const locked = new Set(projects.filter((p) => p.lockdown?.level && p.lockdown.level !== 'off').map((p) => p.name));
    const projectOf = (id: string) => sessions.get(id)?.project;
    return {
      // The live list first: a question it carries updates there as it is answered (Done looks like 2).
      get: (id) => questions[id] ?? read[id],
      load,
      open: (id) => openRef.current(id),
      visible: (q, writer) => canShow(q, writer, projectOf, (name) => locked.has(name)),
    };
  }, [questions, read, sessions, projects, load]);
}
