// The partition a project's browser keeps its sign-ins in (issue #749), apart from browser.ts so the tests can reach
// it without Electron.
import crypto from 'node:crypto';
import { partitionName } from '../src/shared/browser.ts';

/**
 * The same for a linked computer's tab (issue #937): its public name is in the hash, which the app takes from the link
 * and not from that computer's word, so claiming another Ledung's browser id gives it none of that one's sign-ins.
 */
export function linkedPartition(publicName: string, ledung: string, project: string): string {
  return partitionName(crypto.createHash('sha256').update(`linked\n${publicName}\n${ledung}\n${project}`).digest('hex').slice(0, 32));
}

/**
 * A hash of the Ledung's browser id and the project, so any name makes a valid folder, and a test Ledung's project
 * never shares sign-ins with the real Ledung's of the same name (#749, acceptance test F1).
 */
export function projectPartition(ledung: string, project: string): string {
  return partitionName(crypto.createHash('sha256').update(`${ledung}\n${project}`).digest('hex').slice(0, 32));
}
