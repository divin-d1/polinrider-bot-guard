import assert from 'node:assert/strict';
import test from 'node:test';
import { decide } from '../src/core/policy.js';
import { DEFAULTS, matches, sanitize } from '../src/core/settings.js';

const high = [{ path: 'init', rule: 'PR-FN-005', message: '', confidence: 'high' }];
const medium = [{ path: 'next.config.ts', rule: 'H-CONFIG-LONG-LINE', message: '', confidence: 'medium' }];
const base = { findings: [], branch: 'feature/x', pusher: 'alice', allVerified: null, byBot: false, settings: DEFAULTS };

test('malware is reset, or only reported in report mode', () => {
  assert.equal(decide({ ...base, findings: high }).action, 'reset');
  assert.equal(decide({ ...base, findings: high, settings: { ...DEFAULTS, mode: 'report' } }).action, 'report');
});

test('the guard never acts on its own pushes', () => {
  assert.equal(decide({ ...base, findings: high, byBot: true }).action, 'none');
});

test('suspicious code is reported by default, reset when configured', () => {
  assert.equal(decide({ ...base, findings: medium }).action, 'report');
  assert.equal(decide({ ...base, findings: medium, settings: { ...DEFAULTS, suspicious: 'reset' } }).action, 'reset');
});

test('unauthorised clean push to a protected branch is held', () => {
  const settings = { ...DEFAULTS, authorizedPushers: ['bob'] };
  assert.equal(decide({ ...base, branch: 'main', settings }).action, 'hold');
  assert.equal(decide({ ...base, branch: 'main', pusher: 'bob', settings }).action, 'none');
  assert.equal(decide({ ...base, branch: 'main', pusher: 'Bob', settings }).action, 'none', 'usernames are case-insensitive');
  assert.equal(decide({ ...base, branch: 'feature/x', settings }).action, 'none');
  assert.equal(decide({ ...base, branch: 'main', settings: { ...settings, unauthorizedPush: 'report' } }).action, 'report');
});

test('unsigned commits are held when signatures are required', () => {
  const settings = { ...DEFAULTS, requireVerifiedCommits: true };
  assert.equal(decide({ ...base, branch: 'main', allVerified: false, settings }).action, 'hold');
  assert.equal(decide({ ...base, branch: 'main', allVerified: true, settings }).action, 'none');
});

test('settings keep only valid values', () => {
  assert.deepEqual(sanitize({ mode: 'explode', reportRepo: 'a/b', authorizedPushers: ['x', 1], mentionPusher: false }), {
    reportRepo: 'a/b',
    mentionPusher: false,
  });
});

test('branch and path patterns', () => {
  assert.ok(matches('main', 'main'));
  assert.ok(matches('release/*', 'release/1.2'));
  assert.ok(!matches('release/*', 'release/1/2'));
  assert.ok(matches('docs/**', 'docs/a/b.md'));
  assert.ok(!matches('main', 'main2'));
});
