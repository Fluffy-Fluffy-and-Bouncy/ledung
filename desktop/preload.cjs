// The desktop app's preload: what Ledung's page may ask of the app. Showing its window (#360): a click on
// one of the page's notifications calls it, since `window.focus()` does nothing for a hidden window (Mac spike, "What a
// real shell needs next"). Opening another window (#414): the page's New window button. Plain CommonJS, not
// TypeScript: a sandboxed preload is run by the page's process, which strips no types and loads no modules. The page
// gets these functions and nothing else: no Node, no ipcRenderer. The main process checks that the call came from
// Ledung's own page before it does anything (main.ts).
const { contextBridge, ipcRenderer } = require('electron');

// A linked computer's page, in its tab's frame (#937, linked-browser.ts): that computer's browser and nothing else of the
// app's. The main process takes it only from a frame directly under Ledung's own page, at a linked computer's address.
if (process.isMainFrame === false) {
  if (location.protocol === 'https:') {
    const invoke = (what, ...args) => ipcRenderer.invoke('ledung-linked-browser', what, ...args);
    // A new page in the frame: what the one before it had placed goes.
    void invoke('fresh');
    const listen = (channel) => (callback) => {
      const listener = (_event, value) => callback(value);
      ipcRenderer.on(channel, listener);
      return () => ipcRenderer.removeListener(channel, listener);
    };
    contextBridge.exposeInMainWorld('ledungLinkedBrowser', {
      attach: (ticket) => invoke('attach', String(ticket)),
      place: (session, _project, rect) => void invoke('place', String(session), rect
        ? { x: Number(rect.x), y: Number(rect.y), width: Number(rect.width), height: Number(rect.height) } : null),
      go: (session, _project, action, url) => invoke('go', String(session), String(action), url === undefined ? undefined : String(url)),
      state: (session) => invoke('state', String(session)),
      still: (session) => invoke('still', String(session)),
      onState: listen('ledung-browser:state'),
      onLost: listen('ledung-linked-browser:lost'),
      onHidden: listen('ledung-linked-browser:hidden'),
    });
  }
} else contextBridge.exposeInMainWorld('ledungDesktop', {
  showWindow: () => ipcRenderer.send('ledung-desktop:show-window'),
  newWindow: () => ipcRenderer.send('ledung-desktop:new-window'),
  // The browser in the side panel (#749): the page says where its Browser tab's box is (null: not shown, or covered by
  // one of its menus), drives the address bar, and hears when a session's tab changes. Plain values only cross.
  browser: {
    place: (session, project, rect) => ipcRenderer.send('ledung-browser:place', String(session), String(project), rect
      ? { x: Number(rect.x), y: Number(rect.y), width: Number(rect.width), height: Number(rect.height) } : null),
    go: (session, project, action, url) => ipcRenderer.invoke('ledung-browser:go', String(session), String(project), String(action), url === undefined ? undefined : String(url)),
    state: (session) => ipcRenderer.invoke('ledung-browser:state', String(session)),
    still: (session) => ipcRenderer.invoke('ledung-browser:still', String(session)),
    // Where a linked computer's frame is in this page (#937; null: not shown, or covered): its view is cut to it.
    frame: (origin, rect) => ipcRenderer.send('ledung-browser:frame', String(origin), rect
      ? { x: Number(rect.x), y: Number(rect.y), width: Number(rect.width), height: Number(rect.height) } : null),
    onState: (callback) => {
      const listener = (_event, state) => callback(state);
      ipcRenderer.on('ledung-browser:state', listener);
      return () => ipcRenderer.removeListener('ledung-browser:state', listener);
    },
  },
  // Updating Ledung (#408): the window restarts into the new version, `now` from the page's Restart button, else once
  // no window is in sight. Only in the made app, which main.ts marks with an argument: a clone run can't restart into
  // an update.
  ...(process.argv.includes('--ledung-made-app') ? { restartForUpdate: (now) => ipcRenderer.send('ledung-desktop:restart-for-update', now === true) } : {}),
});
