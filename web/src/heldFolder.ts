// The banner for a folder whose file access the system holds (issue #840): which folder, since when, what still works
// and what to do. The page may be on a phone, so it names the computer Ledung runs on, never "this one".
import type { HeldFolder } from '../../src/shared/protocol.ts';

const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export function heldFolderText(f: HeldFolder, time: (at: number) => string = clock): string {
  const mac = f.platform === 'darwin';
  const computer = mac ? 'the Mac Ledung runs on' : 'the computer Ledung runs on';
  return `${f.folder} has not answered since ${time(f.since)}: ${mac ? 'macOS' : 'the system'} is holding file access there. `
    + 'Sessions and files in that folder wait until it answers; everything else works. '
    + `What to do: ${mac ? `if ${computer} shows a question about access to files, answer it. Otherwise check` : 'check'} that the drive is connected`
    + `${mac ? ', and if it is, restart the Mac.' : `, and if it is, restart ${computer}.`}`;
}
