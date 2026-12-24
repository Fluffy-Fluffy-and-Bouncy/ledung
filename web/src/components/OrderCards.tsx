// Orders on record (issue #105): each order with the person's own words, where they said them, the command it allows
// (or MCP call, issue #736) and its status, the process's GOAL.md statuses. The person cancels one here; it then allows nothing.
import { callText, CONFIRM, inForce, orderReach, sourceText, statusText, type OrderInfo } from '../../../src/shared/orders.ts';
import { projectLabel } from '../../../src/shared/protocol.ts';
import type { AskedOrders } from '../../../src/shared/questions.ts';
import { api } from '../api.ts';

/**
 * The exact commands a question asks to confirm as orders (issues #105, #815), each in full. Several get a tick each, so
 * the person can leave single ones out; one Confirm order puts the ticked ones in force.
 */
export function OrderCommands({ asked, open, on, onToggle }: {
  asked: AskedOrders;
  open: boolean;
  /** The places ticked (open) or confirmed (answered); null: closed without an answer. */
  on: readonly number[] | null;
  onToggle: (place: number) => void;
}) {
  const several = asked.list.length > 1;
  return (
    <section className="block order-commands">
      <h4>{several ? `The ${asked.list.length} orders you confirm` : 'The order you confirm'}</h4>
      <div className="muted">
        "{CONFIRM}" lets {several ? 'each command left ticked' : 'this'} run without a prompt. No other answer allows {several ? 'any of them' : 'it'}.
      </div>
      {asked.list.map((e, i) => {
        const picked = on?.includes(i) ?? false;
        return (
          <div key={i} className={`order-pick${on && !picked ? ' off' : ''}`}>
            {several && open ? (
              <label><input type="checkbox" checked={picked} onChange={() => onToggle(i)} /> <b>{i + 1}</b> {orderReach(e, true)}</label>
            ) : (
              <div>{several && <b>{i + 1} </b>}{orderReach(e, true)}{!open && on && <span className="muted"> · {picked ? 'confirmed' : 'not confirmed'}</span>}</div>
            )}
            <pre className="order-command">{callText(e)}</pre>
          </div>
        );
      })}
    </section>
  );
}

export function OrderCard({ order, userName, sessionTitle, onOpenSession, run }: {
  order: OrderInfo;
  userName: string;
  sessionTitle: (id: string) => string;
  onOpenSession: (id: string) => void;
  run: (action: () => Promise<unknown>) => Promise<void>;
}) {
  const o = order;
  const live = inForce(o) || o.status === 'waiting';
  return (
    <div className={`order-card status-${o.status}`}>
      <div className="order-head">
        <b>Order #{o.id}</b>
        <span className={`pill${live ? '' : ' grey'}`}>{statusText(o, userName)}</span>
        <span className="muted">
          {projectLabel(o.project)} · <button className="link" onClick={() => onOpenSession(o.sessionId)}>{sessionTitle(o.sessionId)}</button>
          {o.awaySince !== null && ' · given while you were away'}
        </span>
      </div>
      <blockquote className="order-words">{o.words}</blockquote>
      <div className="muted order-source">Your words: {sourceText(o)}. Allows {o.tool ? `${o.match === 'exact' ? 'exactly this call' : 'calls of this pattern'} of the tool ${o.tool}` : o.match === 'exact' ? 'exactly' : 'the pattern'}, {o.until === 'once' ? 'once' : 'until marked done'}{o.runs ? ` · ran ${o.runs}×` : ''}:</div>
      <pre className="order-command">{callText(o)}</pre>
      {o.note && o.status !== 'refused' && o.status !== 'dropped' && <div className="muted">Last problem: {o.note}</div>}
      {live && <button className="small" onClick={() => void run(() => api.cancelOrder(o.id))}>Cancel order</button>}
    </div>
  );
}
