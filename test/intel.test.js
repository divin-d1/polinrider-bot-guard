import assert from 'node:assert/strict';
import test from 'node:test';
import { nextUrl, packageNames } from '../intel/update.js';

test('reads npm package names from advisories', () => {
  const names = packageNames([
    { vulnerabilities: [{ package: { ecosystem: 'npm', name: 'bad-pkg' } }] },
    { vulnerabilities: [{ package: { ecosystem: 'npm', name: '@scope/evil' } }] },
    { vulnerabilities: [{ package: { ecosystem: 'pip', name: 'other' } }] },
    { vulnerabilities: [{ package: { ecosystem: 'npm', name: 'not valid name!' } }] },
  ]);
  assert.deepEqual([...names].sort(), ['@scope/evil', 'bad-pkg']);
});

test('follows the next page link', () => {
  assert.equal(
    nextUrl('<https://api.github.com/advisories?after=abc>; rel="next", <https://x>; rel="prev"'),
    'https://api.github.com/advisories?after=abc',
  );
  assert.equal(nextUrl(null), null);
});
