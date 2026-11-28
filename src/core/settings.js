// Settings: built-in defaults < organisation file < repository file.
// Org file: <owner>/.github repository, path polinrider-guard.json
// Repo file: .github/polinrider-guard.json, read at a trusted ref (the state
// before the push), never from the pushed commit, so an attacker cannot
// switch the bot off in the same push.

/**
 * @typedef {object} Settings
 * @property {'reset'|'report'} mode           what to do with malware
 * @property {'report'|'reset'} suspicious      what to do with medium findings
 * @property {string[]} protectedBranches       branch patterns (* matches one level, ** any)
 * @property {string[]} authorizedPushers       GitHub logins allowed to push to protected branches; empty = anyone
 * @property {boolean} requireVerifiedCommits   protected branches: every new commit must carry a verified signature
 * @property {'hold'|'report'} unauthorizedPush clean but unauthorised push to a protected branch
 * @property {string|null} reportRepo           "owner/name" for reports; null = the repository itself if private
 * @property {boolean} mentionPusher
 * @property {string[]} ignorePaths             path patterns never scanned
 * @property {'pr'|'off'} repair                when there is no clean commit to go back to: open a pull request that removes the malware
 * @property {'protected'|'all'} repairBranches which branches get cleaning pull requests: the default branch and protectedBranches, or every branch
 */

/** @type {Settings} */
export const DEFAULTS = Object.freeze({
  mode: 'reset',
  suspicious: 'report',
  protectedBranches: ['main', 'master'],
  authorizedPushers: [],
  requireVerifiedCommits: false,
  unauthorizedPush: 'hold',
  reportRepo: null,
  mentionPusher: true,
  ignorePaths: [],
  repair: 'pr',
  repairBranches: 'protected',
});

const ENUMS = {
  mode: ['reset', 'report'],
  suspicious: ['report', 'reset'],
  unauthorizedPush: ['hold', 'report'],
  repair: ['pr', 'off'],
  repairBranches: ['protected', 'all'],
};

/** Validates a parsed settings object and keeps only known, well-typed keys. */
export function sanitize(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, allowed] of Object.entries(ENUMS)) if (allowed.includes(raw[k])) out[k] = raw[k];
  for (const k of ['protectedBranches', 'authorizedPushers', 'ignorePaths'])
    if (Array.isArray(raw[k]) && raw[k].every((v) => typeof v === 'string')) out[k] = raw[k];
  for (const k of ['requireVerifiedCommits', 'mentionPusher']) if (typeof raw[k] === 'boolean') out[k] = raw[k];
  if (raw.reportRepo === null || (typeof raw.reportRepo === 'string' && /^[\w.-]+\/[\w.-]+$/.test(raw.reportRepo)))
    out.reportRepo = raw.reportRepo;
  return out;
}

const parse = (text) => {
  if (!text) return {};
  try {
    return sanitize(JSON.parse(text));
  } catch {
    return {};
  }
};

/** @param {import('./github.js').GitHub} gh @returns {Promise<Settings>} */
export async function loadSettings(gh, owner, repo, trustedRef) {
  const org = parse(await gh.file(owner, '.github', 'polinrider-guard.json').catch(() => null));
  const local = parse(await gh.file(owner, repo, '.github/polinrider-guard.json', trustedRef).catch(() => null));
  return { ...DEFAULTS, ...org, ...local };
}

/** Glob match for branch names and paths: * = one segment, ** = any depth. */
export function matches(pattern, value) {
  const re = pattern
    .split('**')
    .map((part) => part.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*'))
    .join('.*');
  return new RegExp(`^${re}$`).test(value);
}

export const isProtected = (settings, branch) => settings.protectedBranches.some((p) => matches(p, branch));
