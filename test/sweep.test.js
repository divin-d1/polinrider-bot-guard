import assert from 'node:assert/strict';
import test from 'node:test';
import { sweep } from '../src/adapters/sweep.js';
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
