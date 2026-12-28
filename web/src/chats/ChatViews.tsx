// Chats in the page (issue #211): New chat, which asks for a folder and optionally a model, profile, account (#119)
// and permission mode and nothing about a project; and the chats' tab in Settings (#366), with their name colour (#222) and
// own sensitive list.
import { Fragment, useEffect, useState } from 'react';
import { EFFORT_LEVELS, PERMISSION_MODES, type AccountInfoView, type ChatsInfo, type CodexStatus, type EffortLevel, type PermissionMode, type ProviderId } from '../../../src/shared/protocol.ts';
import { CODEX_EFFORT_LEVELS, EFFORT_LABEL } from '../sidebarMenu.ts';
import { api } from '../api.ts';
import { FolderBrowser, SensitiveList } from '../projects/ProjectViews.tsx';
import { ChatsColourPicker } from '../components/ProjectName.tsx';
import { usePlainTyping } from '../usePlainTyping.ts';
import { SaveBar, SettingsSplit, Where, useNarrow } from '../components/SettingsFrame.tsx';
import { NARROW_QUERY } from '../sidebarSize.ts';
import { CHATS_GROUPS, tabGroupOf, tabGroupView, tabView } from '../settingsGroups.ts';
import { useEdited } from '../useEdited.ts';

type Run = (action: () => Promise<unknown>) => Promise<void>;

const MODE_LABEL: Record<PermissionMode, string> = { default: 'Ask', acceptEdits: 'Accept edits', auto: 'Auto', plan: 'Plan' };

export function NewChatView({ chats, profiles, accounts, defaultAccount, codex = null, claudeMissing = false, run, onStarted }: {
  chats: ChatsInfo | null; profiles: string[]; accounts: AccountInfoView[]; defaultAccount: string | null; run: Run; onStarted: (id: string) => void;
  /** Codex on this computer (issue #612): while it is on, a chat may run on it. */
  codex?: CodexStatus | null;
  /** No Claude Code on this computer: a chat runs on Codex unless the person picks otherwise. */
  claudeMissing?: boolean;
}) {
  const typing = usePlainTyping();
  // Its agent (issue #612): Claude Code unless Codex is picked, offered while Codex sessions are on.
  const [picked, setAgent] = useState<ProviderId | null>(null);
  const agent: ProviderId = picked ?? (claudeMissing && codex?.enabled ? 'codex' : 'claude');
  const onCodex = agent === 'codex' && !!codex?.enabled;
  const [folder, setFolder] = useState<string | null>(null);
  const [browsing, setBrowsing] = useState(false);
  // null: Settings' "Model for chats", followed while untouched; "": Claude Code's own default (issue #868).
  const [model, setModel] = useState<string | null>(null);
  const [effort, setEffort] = useState<EffortLevel | ''>('');
  const [profile, setProfile] = useState('');
  const [mode, setMode] = useState<PermissionMode | ''>('');
  // null: Settings' "Account for chats", followed while untouched; "": the computer's own login (issue #119).
  const [account, setAccount] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const shownFolder = folder ?? chats?.folder ?? '';
  const shownMode = mode || chats?.permissionMode || 'auto';
  // A chosen account removed meanwhile goes back to Settings' choice rather than starting a refused chat.
  useEffect(() => {
    if (account && !accounts.some((a) => a.name === account)) setAccount(null);
  }, [account, accounts]);
  const shownAccount = account ?? defaultAccount ?? '';
  const shownModel = model ?? chats?.model ?? '';
  const start = () => run(async () => {
    setBusy(true);
    try {
      // A Codex chat takes only what Codex has: no profile, Claude account or permission mode (issue #612).
      const chat = await api.startChat(onCodex
        ? { ...(folder ? { folder } : {}), ...(model?.trim() ? { model: model.trim() } : {}), ...(effort ? { effort } : {}), provider: 'codex' }
        : {
          ...(folder ? { folder } : {}), ...(model !== null ? { model: model.trim() || 'default' } : {}), ...(effort ? { effort } : {}), ...(profile ? { profile } : {}), ...(mode ? { permissionMode: mode } : {}),
          ...(account !== null ? { account: account || 'default' } : {}),
        });
      onStarted(chat.id);
    } finally {
      setBusy(false);
    }
  });
  return (
    <div className="page-view">
      <header className="session-head"><div className="session-head-text"><h2>New chat</h2>
        <div className="muted">{onCodex ? 'A Codex session' : 'A Claude Code session'} of your own, with no project, workflow or manager. It asks you directly.</div></div></header>
      <div className="page-body">
        <div className="form">
          {codex?.enabled && (
            <label>
              Agent
              <select value={agent} onChange={(e) => { setAgent(e.target.value as ProviderId); setModel(null); setEffort(''); }}>
                <option value="claude">Claude Code (Anthropic)</option>
                <option value="codex">Codex (OpenAI)</option>
              </select>
            </label>
          )}
          {browsing
            ? <FolderBrowser load={api.browse} reloadKey="chat" start={shownFolder || undefined} onPick={(p) => { setFolder(p); setBrowsing(false); }} pickLabel="Chat in this folder" />
            : <p>Folder: <span className="mono">{shownFolder || '…'}</span> <button className="small" onClick={() => setBrowsing(true)}>Change</button></p>}
          {onCodex ? (
            <>
              <label>
                Model
                <select value={model ?? ''} onChange={(e) => setModel(e.target.value)}>
                  <option value="">Codex's own default</option>
                  {(codex?.models ?? []).map((m) => <option key={m.id} value={m.id}>{m.name || m.id}</option>)}
                </select>
              </label>
              <label>
                Effort <span className="muted">(how much reasoning it puts into its replies)</span>
                <select value={effort} onChange={(e) => setEffort(e.target.value as EffortLevel | '')}>
                  <option value="">Codex's own default</option>
                  {CODEX_EFFORT_LEVELS.map((l) => <option key={l} value={l}>{EFFORT_LABEL[l]}</option>)}
                </select>
              </label>
              <p className="muted">Every command and file change it makes is asked, as in any Codex session; it signs in with this computer's Codex account.</p>
            </>
          ) : (
            <>
              <label>
                Model <span className="muted">({model === null && chats?.model ? "from Settings' Model for chats; empty" : 'empty'}: Claude Code's own default)</span>
                <input {...typing} value={shownModel} onChange={(e) => setModel(e.target.value)} placeholder="opus, sonnet, haiku or a full model name" />
              </label>
              <label>
                Effort <span className="muted">(how much reasoning it puts into its replies)</span>
                <select value={effort} onChange={(e) => setEffort(e.target.value as EffortLevel | '')}>
                  <option value="">Claude Code's own default</option>
                  {EFFORT_LEVELS.map((l) => <option key={l} value={l}>{EFFORT_LABEL[l]}</option>)}
                </select>
              </label>
              {profiles.length > 1 && (
                <label>
                  Profile <span className="muted">(what it gets of your own plugins, MCP servers and tools)</span>
                  <select value={profile} onChange={(e) => setProfile(e.target.value)}>
                    <option value="">full: your whole setup</option>
                    {profiles.filter((n) => n !== 'full').map((n) => <option key={n} value={n}>{n}</option>)}
                  </select>
                </label>
              )}
              {accounts.length > 0 && (
                <label>
                  Account <span className="muted">(the Claude login it runs on; it keeps it when resumed)</span>
                  <select value={shownAccount} onChange={(e) => setAccount(e.target.value)}>
                    <option value="">this computer's own login</option>
                    {accounts.map((a) => <option key={a.name} value={a.name}>{a.name}</option>)}
                  </select>
                </label>
              )}
              <label>
                Permission mode <span className="muted">(changeable in the chat; what always goes to you is asked in every mode)</span>
                <select value={shownMode} onChange={(e) => setMode(e.target.value as PermissionMode)}>
                  {PERMISSION_MODES.map((m) => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}
                </select>
              </label>
            </>
          )}
        </div>
        <button className="primary" disabled={busy || browsing || !chats} onClick={() => void start()}>{busy ? 'Starting…' : 'Start chat'}</button>
      </div>
    </div>
  );
}

/**
 * The Chats tab in Settings (issue #366): General (where new chats start and in which mode, both from Ledung's config),
 * What always goes to you (the list is exactly what is enforced, with the config's own patterns shown on top), and
 * Look, the chats' name colour (saved at once). One Save bar for the list, as in a project's tab.
 */
export function ChatsSettingsView({ view, chats, run, onOpen }: { view: string; chats: ChatsInfo | null; run: Run; onOpen: (view: string) => void }) {
  const narrow = useNarrow(NARROW_QUERY);
  const group = tabGroupOf(tabView(view) ?? { project: null, group: null }, narrow);
  const server = { commandPatterns: chats?.sensitive.commandPatterns ?? [], pathPatterns: chats?.sensitive.pathPatterns ?? [] };
  const list = useEdited(server, (a, b) => JSON.stringify(a) !== JSON.stringify(b));
  const [busy, setBusy] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  useEffect(() => {
    if (!justSaved) return;
    const t = setTimeout(() => setJustSaved(false), 3000);
    return () => clearTimeout(t);
  }, [justSaved]);
  if (!chats) return <div className="page-body"><p className="muted">Loading…</p></div>;
  const count = (['commandPatterns', 'pathPatterns'] as const).filter((k) => JSON.stringify(list.saved[k]) !== JSON.stringify(list.value[k])).length;
  const fixed = [...chats.fromConfig.commandPatterns, ...chats.fromConfig.pathPatterns, ...chats.fromConfig.mcpTools];
  const save = () => run(async () => {
    setBusy(true);
    try {
      const saved = (await api.updateChats({ ...list.value, mcpTools: chats.sensitive.mcpTools })).sensitive;
      list.done({ commandPatterns: saved.commandPatterns, pathPatterns: saved.pathPatterns });
      setJustSaved(true);
    } finally {
      setBusy(false);
    }
  });
  return (
    <SettingsSplit groups={CHATS_GROUPS} current={group} words={{ safety: String(list.value.commandPatterns.length + list.value.pathPatterns.length) }}
      marked={count ? new Set(['safety']) : undefined} narrow={narrow} onOpen={(g) => onOpen(g === null ? 'chats' : tabGroupView(null, g))}
      foot={<SaveBar count={count} saved={justSaved} busy={busy} note="running chats keep theirs; new and resumed ones get these" onSave={() => void save()} onDiscard={list.discard} />}>
      {group === 'general' && (
        <section>
          <div className="settings-h"><h3>General</h3><Where kind="config" /></div>
          <p className="muted">Chats are sessions with no project. They ask you directly, and run on this computer. Both of these are set in Ledung's config ("chats"); each new chat can choose another.</p>
          <p><span className="field-name">Folder</span>: <span className="mono">{chats.folder}</span></p>
          <p><span className="field-name">Permission mode</span>: {MODE_LABEL[chats.permissionMode]}</p>
        </section>
      )}
      {group === 'safety' && (
        <section>
          <h3>What always goes to you</h3>
          <div className="safety">
            <SensitiveList value={list.value} onChange={(l) => { list.set(l); setJustSaved(false); }} heading={false} />
            {fixed.length > 0 && (
              <p className="muted">Also always asked, from Ledung's config: {fixed.map((p, i) => <Fragment key={p}>{i ? ', ' : ''}<code>{p}</code></Fragment>)}.</p>
            )}
          </div>
        </section>
      )}
      {group === 'look' && (
        <section>
          <h3>Look</h3>
          <p className="muted">The chats' names in the sidebar and their headers. Saved at once, for every browser.</p>
          <ChatsColourPicker colour={chats.colour} run={run} />
        </section>
      )}
    </SettingsSplit>
  );
}
