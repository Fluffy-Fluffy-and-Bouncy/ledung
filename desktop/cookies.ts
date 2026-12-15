// The app's cookie store reaches the disk when it matters (issue #663, fix C). Chromium writes cookie changes to disk in
// batches; an app killed in the seconds after a renewal (Force Quit, a crash, a shutdown that doesn't wait) came back
// with the cookie the renewal replaced, and Ledung then counts that old value as a copy and removes the device
// (src/server/devices.ts, byCookie). Spike on Electron 45.3.3, same profile: SIGKILL 2 s and 15 s after a renewal the
// frame had used brought the old cookie back; after 40 s, app.quit(), app.exit() and SIGTERM did not.
// No Electron in this file, so the root tests can check it (test/desktop.test.ts).

/**
 * The cookies Ledung renews daily: a computer tab's device cookie (src/server/devices.ts DEVICE_COOKIE) and the app's
 * own sign-in (src/server/security.ts, the browser cookie).
 */
export const RENEWED_COOKIES: readonly string[] = ['__Host-ledung_device', 'ledung_auth'];

/** Whether a cookie change is one to write to disk at once: one of those set (a renewal or a pairing), not removed. */
export function writeAtOnce(cookie: { name: string }, removed: boolean): boolean {
  return !removed && RENEWED_COOKIES.includes(cookie.name);
}
