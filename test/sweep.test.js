import assert from 'node:assert/strict';
import test from 'node:test';
import { parseTokens, sweep } from '../src/adapters/sweep.js';
import { FakeGitHub, samples } from './fake-github.js';

test('the sweep resets an infected branch to the last clean tip it saw', async () => {
  const gh = new FakeGitHub();
  const c1 = gh.commit(null, { 'package.json': '{"scripts":{"build":"next build"}}' });
  gh.refs.set('main', c1);
  const opts = { gh, owners: ['acme'], stateRepo: 'acme/guard-state' };

  let run = await sweep(opts);
  assert.equal(run.totals.infected, 0);
  assert.deepEqual(run.errors, []);

  const c2 = gh.commit(c1, { init: samples.loaderGlobal() });
  gh.refs.set('main', c2);
  run = await sweep(opts);
  assert.equal(run.totals.infected, 1);
  assert.equal(run.totals.reset, 1);
  assert.equal(gh.refs.get('main'), c1);
  assert.equal(gh.issues.length, 1);
  assert.equal(gh.issues[0].repo, 'acme/guard-state');
  assert.match(gh.issues[0].body, /@mallory/);

  run = await sweep(opts);
  assert.equal(run.totals.checked, 0, 'unchanged branches are not checked again');
});

test('a branch infected before the first sweep gets a cleaning pull request, not a reset', async () => {
  const gh = new FakeGitHub();
  gh.refs.set('main', gh.commit(null, { 'a.js': 'export {};\n' }));
  const evil = gh.commit(null, { 'config.bat': '@echo off\n', 'b.js': 'export {};\n' });
  gh.refs.set('evil', evil);
  const run = await sweep({ gh, owners: ['acme'], stateRepo: 'acme/guard-state' });
  assert.deepEqual(run.errors, []);
  assert.equal(run.totals.repaired, 1);
  assert.equal(gh.refs.get('evil'), evil);
  assert.equal(gh.pulls[0].base, 'evil');
  assert.match(gh.issues[0].body, /Cleaning pull request/);
});

test('with repair off, the sweep deletes an infected side branch with no clean history', async () => {
  const gh = new FakeGitHub();
  gh.refs.set('main', gh.commit(null, { 'a.js': 'export {};\n', '.github/polinrider-guard.json': '{"repair":"off"}' }));
  gh.refs.set('evil', gh.commit(null, { 'config.bat': '@echo off\n' }));
  const run = await sweep({ gh, owners: ['acme'], stateRepo: 'acme/guard-state' });
  assert.equal(run.totals.deleted, 1);
  assert.equal(gh.refs.has('evil'), false);
});

test('a dry run changes nothing and writes its plan to the private state repository', async () => {
  const gh = new FakeGitHub();
  const c1 = gh.commit(null, { 'a.js': 'export {};\n', init: samples.loaderGlobal() });
  gh.refs.set('main', c1);
  const run = await sweep({ gh, owners: ['acme'], stateRepo: 'acme/guard-state', dryRun: true });
  assert.deepEqual(run.errors, []);
  assert.equal(gh.refs.get('main'), c1);
  assert.equal(gh.refs.size, 1, 'no repair branch created');
  assert.equal(gh.issues.length + gh.pulls.length, 0);
  assert.equal(gh.state, undefined, 'state is not saved');
  assert.match(gh.dryRunReport, /acme\/app.*main.*init.*PR-FN-005/);
});

test('each owner can use its own token; state and reports use the main token', async () => {
  const org = new FakeGitHub({ owner: 'acme' });
  const c1 = org.commit(null, { 'a.js': 'export {};\n' });
  org.refs.set('main', c1);
  const mine = new FakeGitHub({ owner: 'me', repo: 'guard-state' });
  const opts = { gh: mine, ghFor: (o) => (o === 'acme' ? org : mine), owners: ['acme'], stateRepo: 'me/guard-state' };
  assert.deepEqual((await sweep(opts)).errors, []);
  const c2 = org.commit(c1, { init: samples.loaderGlobal() });
  org.refs.set('main', c2);
  const run = await sweep(opts);
  assert.deepEqual(run.errors, []);
  assert.equal(org.refs.get('main'), c1, 'reset with the owner token');
  assert.equal(org.issues.length, 0);
  assert.equal(mine.issues.length, 1, 'report in the state repository with the main token');
  assert.ok(mine.state, 'state saved with the main token');
});

test('extra tokens are parsed per owner, case-insensitively', () => {
  const t = parseTokens('Hustlers-ERP=tok1\n other-org = tok2 ,bad-line,=x');
  assert.deepEqual([...t], [['hustlers-erp', 'tok1'], ['other-org', 'tok2']]);
});
