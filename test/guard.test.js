import assert from 'node:assert/strict';
import test from 'node:test';
import { handlePush } from '../src/core/guard.js';
import { FakeGitHub, samples } from './fake-github.js';

const cleanPkg = JSON.stringify({ scripts: { build: 'next build' } });
const infectedPkg = JSON.stringify({ scripts: { build: 'node init && next build' } });

function repoWithMain(gh, extra = {}) {
  const c1 = gh.commit(null, { 'package.json': cleanPkg, 'src/a.js': 'export const a = 1;\n', ...extra }, { message: 'first' });
  gh.refs.set('main', c1);
  return c1;
}

test('an amended, force-pushed infected commit is undone to the exact clean commit', async () => {
  const gh = new FakeGitHub();
  const clean = repoWithMain(gh);
  // PolinRider amends the last commit: same parent, payload added.
  const infected = gh.commit(null, { 'package.json': infectedPkg, 'src/a.js': 'export const a = 1;\n', init: samples.loaderGlobal() });
  gh.refs.set('main', infected);

  const result = await handlePush(gh, gh.pushEvent('main', clean, infected, 'mallory'));
  assert.equal(result.action, 'reset');
  assert.equal(gh.refs.get('main'), clean);
  assert.equal(gh.issues.length, 1);
  assert.match(gh.issues[0].body, /@mallory/);
  assert.match(gh.issues[0].body, /Pushed by/);
});

test('a clean push to a feature branch does nothing', async () => {
  const gh = new FakeGitHub();
  const c1 = repoWithMain(gh);
  const c2 = gh.commit(c1, { 'src/b.js': 'export const b = 2;\n' });
  gh.refs.set('feature/x', c2);
  const result = await handlePush(gh, gh.pushEvent('feature/x', c1, c2));
  assert.equal(result.action, 'none');
  assert.equal(gh.issues.length, 0);
});

test('a new infected side branch is reported, not cleaned: side branches are better deleted', async () => {
  const gh = new FakeGitHub();
  const c1 = gh.commit(null, { 'temp_auto_push.bat': '@echo off\n', 'src/a.js': 'export {};\n' });
  gh.refs.set('evil', c1);
  const result = await handlePush(gh, gh.pushEvent('evil', '0'.repeat(40), c1));
  assert.equal(result.action, 'reset');
  assert.equal(gh.refs.get('evil'), c1);
  assert.equal(gh.pulls.length, 0);
  assert.match(result.did, /side branch/);
});

test('a new branch is read in full, so a payload in any file is found', async () => {
  const gh = new FakeGitHub();
  const c1 = gh.commit(null, { 'src/routes/auth.js': 'export const r = 1;' + ' '.repeat(200) + 'eval(x)\n' });
  const c2 = gh.commit(c1, { 'README.md': 'hi\n' });
  gh.refs.set('feature/y', c2);
  const result = await handlePush(gh, gh.pushEvent('feature/y', '0'.repeat(40), c2));
  assert.ok(result.findings.some((f) => f.path === 'src/routes/auth.js' && f.rule === 'H-WHITESPACE-HIDE'));
  assert.ok(gh.calls.some((c) => c.includes('/tarball/')));
});

test('an unauthorised clean push to main is moved to a held branch', async () => {
  const gh = new FakeGitHub();
  const settings = JSON.stringify({ authorizedPushers: ['bob'] });
  const c1 = repoWithMain(gh, { '.github/polinrider-guard.json': settings });
  const c2 = gh.commit(c1, { 'src/b.js': 'export const b = 2;\n' });
  gh.refs.set('main', c2);
  const result = await handlePush(gh, gh.pushEvent('main', c1, c2, 'alice'));
  assert.equal(result.action, 'hold');
  assert.equal(gh.refs.get('main'), c1);
  assert.equal(gh.refs.get(`guard/held/main-${c2.slice(0, 7)}`), c2);
  assert.match(gh.issues[0].body, /guard\/held\/main-/);
});

test('settings are read from before the push, so a push cannot switch the guard off', async () => {
  const gh = new FakeGitHub();
  const c1 = repoWithMain(gh);
  const c2 = gh.commit(c1, {
    '.github/polinrider-guard.json': JSON.stringify({ mode: 'report' }),
    init: samples.loaderGlobal(),
  });
  gh.refs.set('main', c2);
  const result = await handlePush(gh, gh.pushEvent('main', c1, c2));
  assert.equal(result.action, 'reset');
  assert.equal(gh.refs.get('main'), c1);
});

test('dry run changes nothing', async () => {
  const gh = new FakeGitHub();
  const c1 = repoWithMain(gh);
  const c2 = gh.commit(c1, { init: samples.loaderGlobal() });
  gh.refs.set('main', c2);
  const result = await handlePush(gh, gh.pushEvent('main', c1, c2), { dryRun: true });
  assert.equal(result.action, 'reset');
  assert.equal(gh.refs.get('main'), c2);
  assert.equal(gh.issues.length, 0);
});

test('public repositories without a report repository get no public issue', async () => {
  const gh = new FakeGitHub({ isPrivate: false });
  const c1 = repoWithMain(gh);
  const c2 = gh.commit(c1, { init: samples.loaderGlobal() });
  gh.refs.set('main', c2);
  await handlePush(gh, gh.pushEvent('main', c1, c2));
  assert.equal(gh.refs.get('main'), c1);
  assert.equal(gh.issues.length, 0);
});

test('fonts are not re-read on every push, only when changed', async () => {
  const gh = new FakeGitHub();
  const font = 'wOF2' + 'x'.repeat(20);
  const c1 = repoWithMain(gh, { 'public/fonts/a.woff2': font });
  const c2 = gh.commit(c1, { 'src/b.js': 'export const b = 2;\n' });
  gh.refs.set('main', c2);
  await handlePush(gh, gh.pushEvent('main', c1, c2));
  const fontBlob = gh.blobSha(font);
  assert.ok(!gh.calls.some((c) => c.endsWith(`/git/blobs/${fontBlob}`)), 'unchanged font not fetched');

  const c3 = gh.commit(c2, { 'public/fonts/a.woff2': 'global.x=1' });
  gh.refs.set('main', c3);
  const result = await handlePush(gh, gh.pushEvent('main', c2, c3));
  assert.equal(result.action, 'reset', 'a changed fake font is still caught');
});
