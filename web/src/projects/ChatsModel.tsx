// "Model for chats" beside "Account for chats" (issue #868): the Claude model new chats start on. The three short names
// and Claude Code's own default are picked from the list and saved at once; a full model name is typed and saved.
import { useState } from 'react';
import { MODEL_CHOICES } from '../../../src/shared/protocol.ts';
import { api } from '../api.ts';
import { usePlainTyping } from '../usePlainTyping.ts';

/** The list's own value for typing a full name; no model name has a space. */
const OTHER = 'other name';

export function ChatsModel({ model, run }: { model: string | null; run: (action: () => Promise<unknown>) => Promise<void> }) {
  const typing = usePlainTyping();
  // The name being typed; null: none is.
  const [name, setName] = useState<string | null>(null);
  const full = model && !(MODEL_CHOICES as readonly string[]).includes(model) ? model : null;
  const save = (m: string | null) => run(async () => {
    await api.setChatsModel(m);
    setName(null);
  });
  return (
    <>
      <label>Model for chats <span className="muted">(New chat starts on it unless you choose another there; chats you already have keep theirs; Claude Code chats only)</span>
        <select value={name !== null ? OTHER : model ?? ''} onChange={(e) => (e.target.value === OTHER ? setName(full ?? '') : void save(e.target.value || null))}>
          <option value="">default: Claude Code's own</option>
          {MODEL_CHOICES.map((m) => <option key={m} value={m}>{m[0]!.toUpperCase() + m.slice(1)}</option>)}
          {full && <option value={full}>{full}</option>}
          <option value={OTHER}>a full model name…</option>
        </select>
      </label>
      {name !== null && (
        <label>Full model name for chats
          <input {...typing} className="mono" autoFocus value={name} placeholder="claude-opus-5-6" maxLength={200} onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && name.trim()) void save(name.trim()); }} />
          <span>
            <button className="small primary" disabled={!name.trim()} onClick={() => void save(name.trim())}>Save model</button>
            {' '}<button className="small" onClick={() => setName(null)}>Cancel</button>
          </span>
        </label>
      )}
    </>
  );
}
