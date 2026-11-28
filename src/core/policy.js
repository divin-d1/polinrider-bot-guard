// Pure decision logic: what the bot does with one push. No I/O, fully tested.
import { isInfected } from './detect.js';
import { isProtected } from './settings.js';

/**
 * @typedef {'none'|'reset'|'hold'|'report'} Action
 * @param {object} input
 * @param {import('./detect.js').Finding[]} input.findings  findings on the new branch tip
 * @param {string} input.branch
 * @param {string|null} input.pusher        GitHub login that pushed (null when unknown, e.g. sweep)
 * @param {boolean|null} input.allVerified  every new commit has a verified signature (null = unknown)
 * @param {boolean} input.byBot             the push came from this bot (never act on our own pushes)
 * @param {import('./settings.js').Settings} input.settings
 * @returns {{ action: Action, reason: string }}
 */
export function decide({ findings, branch, pusher, allVerified, byBot, settings }) {
  if (byBot) return { action: 'none', reason: 'Push made by the guard itself.' };

  if (isInfected(findings))
    return settings.mode === 'reset'
      ? { action: 'reset', reason: 'Malware found.' }
      : { action: 'report', reason: 'Malware found (report-only mode).' };

  const medium = findings.some((f) => f.confidence === 'medium');
  if (medium && settings.suspicious === 'reset') return { action: 'reset', reason: 'Suspicious code found.' };

  if (isProtected(settings, branch)) {
    // GitHub usernames are case-insensitive.
    const allowed = settings.authorizedPushers.map((u) => u.toLowerCase());
    const listed = allowed.length === 0 || (pusher !== null && allowed.includes(pusher.toLowerCase()));
    const signed = !settings.requireVerifiedCommits || allVerified === true;
    if (!listed || !signed) {
      const why = !listed
        ? `${pusher ? `@${pusher}` : 'An unknown account'} is not allowed to push to ${branch}.`
        : `A new commit on ${branch} has no verified signature.`;
      return settings.unauthorizedPush === 'hold'
        ? { action: 'hold', reason: why }
        : { action: 'report', reason: why };
    }
  }

  if (medium) return { action: 'report', reason: 'Suspicious code found.' };
  return { action: 'none', reason: 'Clean.' };
}
