// A Ledung in a process of its own for send-busy.test.ts (issue #922): the real server, routes and store, with only the
// session's own end of a send replaced by storing the message. "hold" keeps the process from doing anything else for
// that long, as a long synchronous read does. Never touches a data folder: the store is in memory.
import { parseConfig } from '../src/config.ts';
import { LedungServer } from '../src/server/server.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { freePort } from './free-port.ts';
import { refuseRealSignInStores } from './signin-stores.ts';

const port = await freePort();
const store = new Store(openDatabase(':memory:'));
store.createSession({ id: 'm', project: 'p', runner: 'local', title: 'Manager', parentId: null, permissionMode: 'default', role: 'manager' });
const manager = refuseRealSignInStores(new SessionManager(parseConfig({ port }), store, () => {}));
manager.send = async (id, text) => { store.addMessage(id, 'user', { text }); };
const server = new LedungServer({ port, token: process.argv[2]!, store, manager });
await server.listen();

process.on('message', (m: { hold?: number; texts?: true }) => {
  if (m.hold) {
    process.send!({ holding: true });
    // After the word is out, so the test knows the server answers nothing from here on.
    setTimeout(() => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, m.hold), 50);
  }
  if (m.texts) process.send!({ texts: store.listMessages('m').map((x) => x.data.text) });
});
process.on('disconnect', () => process.exit(0));
process.send!({ port });
