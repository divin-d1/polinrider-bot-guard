import assert from 'node:assert/strict';
import test from 'node:test';
import { accessHints, parseTokens, sweep } from '../src/adapters/sweep.js';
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

test('already infected: main gets a cleaning pull request, side branches are listed, one summary issue', async () => {
  const gh = new FakeGitHub();
  const main = gh.commit(null, { 'a.js': 'export {};\n', init: samples.loaderGlobal() });
  gh.refs.set('main', main);
  const evil = gh.commit(null, { 'config.bat': '@echo off\n', 'b.js': 'export {};\n' });
  gh.refs.set('evil', evil);
  const run = await sweep({ gh, owners: ['acme'], stateRepo: 'acme/guard-state' });
  assert.deepEqual(run.errors, []);
  assert.equal(run.totals.repaired, 1);
  assert.equal(gh.refs.get('main'), main);
  assert.equal(gh.refs.get('evil'), evil, 'side branch not touched');
  assert.equal(gh.pulls.length, 1);
  assert.equal(gh.pulls[0].base, 'main');
  assert.equal(gh.issues.length, 1, 'one summary issue, not one per branch');
  assert.match(gh.issues[0].title, /2 branch\(es\) need attention/);
  assert.match(gh.issues[0].body, /Cleaning pull request: .*pull\/1/);
  assert.match(gh.issues[0].body, /evil.*Delete it/);

  const again = await sweep({ gh, owners: ['acme'], stateRepo: 'acme/guard-state' });
  assert.equal(again.totals.checked, 1, 'only the new guard/repair branch is checked');
  assert.equal(gh.issues.length, 1, 'no repeated reports');
});

test('the first sweep reads every file; a payload outside the targeted files is found', async () => {
  const gh = new FakeGitHub();
  const c1 = gh.commit(null, { 'src/routes/auth.js': 'export const r = 1;' + '\t'.repeat(200) + 'eval(x)\n', '.gitattributes': 'src/hidden.js export-ignore\n', 'src/hidden.js': 'var a=1;'.repeat(50) + samples.loaderGlobal() + '\n' });
  const c2 = gh.commit(c1, { 'README.md': 'docs\n' });
  gh.exportIgnore = new Set(['src/hidden.js']);
  gh.refs.set('main', c2);
  const run = await sweep({ gh, owners: ['acme'], stateRepo: 'acme/guard-state', dryRun: true });
  assert.equal(run.totals.infected, 1);
  assert.match(gh.dryRunReport, /src\/routes\/auth\.js.*H-WHITESPACE-HIDE/);
  assert.match(gh.dryRunReport, /src\/hidden\.js.*PR-RX-001/, 'files left out of the archive are still read');
});

test('a branch known to be infected is not marked clean by a push that does not touch the payload', async () => {
  const gh = new FakeGitHub();
  const c1 = gh.commit(null, { 'src/x.js': 'export {};' + ' '.repeat(200) + 'eval(x)\n', '.github/polinrider-guard.json': '{"repair":"off"}' });
  gh.refs.set('main', c1);
  const opts = { gh, owners: ['acme'], stateRepo: 'acme/guard-state' };
  await sweep(opts);
  const c2 = gh.commit(c1, { 'README.md': 'more\n' });
  gh.refs.set('main', c2);
  const run = await sweep(opts);
  assert.equal(run.totals.infected, 1, 'still infected');
  assert.equal(JSON.parse(gh.state).branches['acme/app:main'].clean, undefined);
});

test('with repair off, the sweep deletes an infected side branch with no clean history', async () => {
  const gh = new FakeGitHub();
  gh.refs.set('main', gh.commit(null, { 'a.js': 'export {};\n', '.github/polinrider-guard.json': '{"repair":"off"}' }));
  gh.refs.set('evil', gh.commit(null, { 'config.bat': '@echo off\n' }));
  const run = await sweep({ gh, owners: ['acme'], stateRepo: 'acme/guard-state' });
  assert.deepEqual(run.errors, []);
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

test('suspicious-only branches are reported once and never changed', async () => {
  const gh = new FakeGitHub();
  const c1 = gh.commit(null, { 'next.config.ts': 'export default { a: "' + 'x'.repeat(800) + '" };\n' });
  gh.refs.set('main', c1);
  const opts = { gh, owners: ['acme'], stateRepo: 'acme/guard-state' };
  const run = await sweep(opts);
  assert.equal(run.totals.infected, 0);
  assert.equal(gh.refs.get('main'), c1);
  assert.equal(gh.pulls.length, 0);
  assert.equal(gh.issues.length, 1);
  assert.match(gh.issues[0].body, /next\.config\.ts` H-CONFIG-LONG-LINE.*Suspicious only/);
  const c2 = gh.commit(c1, { 'README.md': 'x\n' });
  gh.refs.set('main', c2);
  await sweep(opts);
  assert.equal(gh.issues.length, 1, 'not repeated while nothing new');
});

test('access errors are explained in plain words, naming only the state repository', () => {
  const errors = [
    'dry-run report: PUT /repos/acme/guard-state/contents/dry-run-report.md -> 404',
    'acme/secret-repo: GET /repos/acme/secret-repo/branches -> 403',
  ];
  const hints = accessHints(errors, 'acme/guard-state').join(' ');
  assert.match(hints, /Cannot write to the state repository acme\/guard-state/);
  assert.match(hints, /approved the token/);
  assert.match(hints, /HTTP 404, 403/);
  assert.doesNotMatch(hints, /secret-repo/, 'private repository names never reach public logs');
  assert.deepEqual(accessHints([], 'acme/guard-state'), []);
});

test('the sweep restores a repair branch that was overwritten after it saw it clean', async () => {
  const gh = new FakeGitHub();
  gh.refs.set('main', gh.commit(null, { 'a.js': 'export {};\n' }));
  const clean = gh.commit(null, { 'a.js': 'export {};\n' }, { message: 'Remove PolinRider malware' });
  gh.refs.set('guard/repair/main-1234567', clean);
  const opts = { gh, owners: ['acme'], stateRepo: 'acme/guard-state' };
  await sweep(opts);
  const hijacked = gh.commit(null, { 'a.js': 'export {};\n', init: samples.loaderGlobal() }, { message: 'Remove PolinRider malware' });
  gh.refs.set('guard/repair/main-1234567', hijacked);
  const run = await sweep(opts);
  assert.deepEqual(run.errors, []);
  assert.equal(run.totals.reset, 1);
  assert.equal(gh.refs.get('guard/repair/main-1234567'), clean);
  assert.equal(gh.issues.length, 1, 'its own report, naming who pushed');
  assert.match(gh.issues[0].body, /restored to its clean commit/);
  assert.match(gh.issues[0].body, /@mallory/);
});

