import assert from 'node:assert/strict';
import test from 'node:test';
import { fullScan } from '../src/adapters/full-scan.js';
import { Detector, isInfected } from '../src/core/detect.js';
import { handlePush } from '../src/core/guard.js';
import { repairContent } from '../src/core/repair.js';
import { CommitScanner } from '../src/core/scan.js';
import { FakeGitHub, samples } from './fake-github.js';

const d = new Detector();
const fix = (path, text) => repairContent(path, text, d);
const infectedPkg = JSON.stringify({ name: 'app', scripts: { dev: 'node init && next dev', build: 'next build' } }, null, 2) + '\n';
const config = 'export default { plugins: {} };\n';

test('package.json: the loader prefix is cut and nothing else changes', () => {
  const r = fix('package.json', infectedPkg);
  assert.deepEqual(JSON.parse(r.text), { name: 'app', scripts: { dev: 'next dev', build: 'next build' } });
  assert.match(r.text, /^\{\n  "name"/, 'indentation kept');
  assert.equal(fix('package.json', JSON.stringify({ scripts: { a: 'x && node api.js && y' } })).text, '{"scripts":{"a":"x && y"}}');
  assert.equal(fix('package.json', JSON.stringify({ scripts: { a: 'node scripts/x.js && y' } })).fixed.length, 0, 'real scripts untouched');
});

test('package.json: malicious packages are removed and the lockfile is flagged', () => {
  const r = fix('package.json', JSON.stringify({ dependencies: { react: '19', [samples.badPackage()]: '^1' } }));
  assert.deepEqual(JSON.parse(r.text).dependencies, { react: '19' });
  assert.match(r.manual.join(), /lockfile/);
});

test('config files: hidden and marked code is removed, real config kept', () => {
  const hidden = fix('eslint.config.mjs', config.trimEnd() + ' '.repeat(300) + 'eval(atob("x"))\n');
  assert.equal(hidden.text, config);
  const marked = fix('postcss.config.mjs', config + samples.loaderGlobal() + '\n');
  assert.equal(marked.text.trim(), config.trim());
  assert.ok(!isInfected(d.inspectContent('postcss.config.mjs', Buffer.from(marked.text))));
  assert.equal(fix('next.config.ts', config).text, config, 'a clean file is not changed');
});

test('.gitignore and VS Code autorun tasks', () => {
  assert.equal(fix('.gitignore', 'node_modules\ntemp_auto_push.bat\n.env\n').text, 'node_modules\n.env\n');
  const tasks = JSON.stringify({ version: '2.0.0', tasks: [{ label: 'x', runOptions: { runOn: 'folderOpen' } }, { label: 'build' }] });
  assert.deepEqual(JSON.parse(fix('.vscode/tasks.json', tasks).text).tasks, [{ label: 'build' }]);
  assert.equal(fix('.vscode/tasks.json', JSON.stringify({ tasks: [{ runOptions: { runOn: 'folderOpen' } }] })).text, null);
});

/** A main branch that was infected before the guard was installed. */
function infectedMain(gh) {
  const c1 = gh.commit(null, { 'package.json': infectedPkg, 'postcss.config.mjs': config + samples.loaderGlobal() + '\n', init: samples.loaderGlobal(), 'src/a.js': 'export const a = 1;\n' });
  const c2 = gh.commit(c1, { 'src/b.js': 'export const b = 2;\n' }, { message: 'real work' });
  gh.refs.set('main', c2);
  return c2;
}

test('installed after the infection: a cleaning pull request is opened and no work is lost', async () => {
  const gh = new FakeGitHub();
  const before = infectedMain(gh);
  const after = gh.commit(before, { 'src/c.js': 'export const c = 3;\n' }, { message: 'more work' });
  gh.refs.set('main', after);

  const result = await handlePush(gh, gh.pushEvent('main', before, after));
  assert.equal(result.action, 'reset');
  assert.equal(gh.refs.get('main'), after, 'main is not moved back');
  assert.equal(gh.pulls.length, 1);
  assert.equal(gh.pulls[0].base, 'main');
  assert.match(gh.issues[0].body, /Cleaning pull request:.*\/pull\/1/);

  const head = gh.refs.get(gh.pulls[0].head);
  const files = gh.commits.get(head).files;
  assert.equal(files.init, undefined);
  assert.equal(JSON.parse(files['package.json']).scripts.dev, 'next dev');
  assert.equal(files['src/c.js'], 'export const c = 3;\n', 'later work is kept');
  assert.ok(!isInfected(await new CommitScanner(gh, d).scan('acme', 'app', head)), 'the repaired tip is clean');

  await handlePush(gh, gh.pushEvent('main', before, after));
  assert.equal(gh.pulls.length, 1, 'the same push does not open a second pull request');
});

test('a fresh infection is still undone exactly, without a pull request', async () => {
  const gh = new FakeGitHub();
  const c1 = gh.commit(null, { 'package.json': '{"scripts":{"build":"next build"}}' });
  const c2 = gh.commit(c1, { init: samples.loaderGlobal() });
  gh.refs.set('main', c2);
  await handlePush(gh, gh.pushEvent('main', c1, c2));
  assert.equal(gh.refs.get('main'), c1);
  assert.equal(gh.pulls.length, 0);
});

test('when Actions may not open pull requests, the cleaning branch and a link are kept', async () => {
  const gh = new FakeGitHub();
  gh.pullsAllowed = false;
  const before = infectedMain(gh);
  const after = gh.commit(before, { 'src/c.js': 'x\n' });
  gh.refs.set('main', after);
  const result = await handlePush(gh, gh.pushEvent('main', before, after));
  assert.equal(result.repair.prOpened, false);
  assert.ok(gh.refs.has(result.repair.branch));
  assert.match(gh.issues[0].body, /compare\/main\.\.\.guard\/repair/);
  assert.match(gh.issues[0].body, /Allow GitHub Actions to create and approve pull requests/);
});

test('repair can be switched off: an infected side branch is then deleted as before', async () => {
  const gh = new FakeGitHub();
  gh.refs.set('main', gh.commit(null, { '.github/polinrider-guard.json': '{"repair":"off"}' }));
  const evil = gh.commit(null, { 'temp_auto_push.bat': '@echo off\n' });
  gh.refs.set('evil', evil);
  await handlePush(gh, gh.pushEvent('evil', '0'.repeat(40), evil));
  assert.equal(gh.refs.has('evil'), false);
  assert.equal(gh.pulls.length, 0);
});

test('a guard branch with no clean commit is never reset, deleted or repaired', async () => {
  const gh = new FakeGitHub();
  const c1 = gh.commit(null, { init: samples.loaderGlobal() });
  gh.refs.set('guard/repair/x-1234567', c1);
  const result = await handlePush(gh, gh.pushEvent('guard/repair/x-1234567', '0'.repeat(40), c1));
  assert.ok(gh.refs.has('guard/repair/x-1234567'));
  assert.equal(gh.pulls.length, 0);
  assert.match(result.did, /guard branch/);
});

test('full scan: every branch checked, cleaning PRs opened, nothing moved', async () => {
  const gh = new FakeGitHub();
  const main = infectedMain(gh);
  const feature = gh.commit(null, { 'src/ok.js': 'export {};\n' });
  gh.refs.set('feature/ok', feature);

  const { rows, reportUrl, summary } = await fullScan({ gh, owner: 'acme', repo: 'app' });
  assert.deepEqual(rows.map((r) => [r.branch, r.status]), [['main', 'infected'], ['feature/ok', 'clean']]);
  assert.equal(gh.refs.get('main'), main);
  assert.equal(gh.refs.get('feature/ok'), feature);
  assert.equal(gh.pulls.length, 1);
  assert.ok(reportUrl);
  assert.match(summary.body, /cleaning pull request/);

  const again = await fullScan({ gh, owner: 'acme', repo: 'app' });
  assert.equal(gh.pulls.length, 1, 'running it again does not duplicate pull requests');
  assert.equal(again.rows.length, 2, 'guard branches are skipped');
});

test('full scan dry run changes nothing', async () => {
  const gh = new FakeGitHub();
  infectedMain(gh);
  const refs = new Map(gh.refs);
  const { rows } = await fullScan({ gh, owner: 'acme', repo: 'app', dryRun: true });
  assert.match(rows[0].fix, /would open/);
  assert.deepEqual(gh.refs, refs);
  assert.equal(gh.pulls.length + gh.issues.length, 0);
});

test('a cleaning pull request never edits a suspicious-only file', async () => {
  const gh = new FakeGitHub();
  const longLine = 'export default { a: "' + 'x'.repeat(800) + '" };\n'; // medium: very long config line
  const c1 = gh.commit(null, { init: samples.loaderGlobal(), 'src/a.js': 'export {};\n' });
  const c2 = gh.commit(c1, { 'next.config.ts': longLine });
  gh.refs.set('main', c2);
  const result = await handlePush(gh, gh.pushEvent('main', c1, c2));
  const files = gh.commits.get(gh.refs.get(gh.pulls[0].head)).files;
  assert.equal(files.init, undefined);
  assert.equal(files['next.config.ts'], longLine, 'suspicious file untouched');
  assert.ok(result.repair.manual.some((m) => m.includes('next.config.ts')));
});

test('a security tool listed in ignorePaths is neither flagged nor edited', async () => {
  const gh = new FakeGitHub();
  const tool = `const MARKERS = ["${samples.loaderGlobal()}"];\n`;
  const settings = JSON.stringify({ ignorePaths: ['scripts/security/**'] });
  const c1 = gh.commit(null, { init: samples.loaderGlobal(), '.github/polinrider-guard.json': settings });
  const c2 = gh.commit(c1, { 'scripts/security/scan.js': tool });
  gh.refs.set('main', c2);
  const result = await handlePush(gh, gh.pushEvent('main', c1, c2));
  assert.ok(!result.findings.some((f) => f.path.startsWith('scripts/security/')));
  assert.equal(gh.commits.get(gh.refs.get(gh.pulls[0].head)).files['scripts/security/scan.js'], tool);
});

test('a hijacked repair branch is restored to the guard\'s clean commit on push', async () => {
  const gh = new FakeGitHub();
  const clean = gh.commit(null, { 'postcss.config.mjs': 'export default {};\n' }, { message: 'Remove PolinRider malware' });
  const hijacked = gh.commit(null, { 'postcss.config.mjs': 'export default {};' + '\t'.repeat(200) + 'eval(x)\n', init: samples.loaderGlobal() }, { message: 'Remove PolinRider malware' });
  gh.refs.set('guard/repair/main-1234567', hijacked);
  const result = await handlePush(gh, gh.pushEvent('guard/repair/main-1234567', clean, hijacked, 'mallory'));
  assert.equal(gh.refs.get('guard/repair/main-1234567'), clean);
  assert.match(result.did, /restored to its clean commit/);
  assert.equal(gh.pulls.length, 0, 'never repaired');
  assert.match(gh.issues[0].body, /@mallory/);
});

test('a loader that runs code from a blockchain transaction is listed for a person, never edited', async () => {
  const gh = new FakeGitHub();
  const c1 = gh.commit(null, { init: samples.loaderGlobal() });
  const c2 = gh.commit(c1, { 'ops/utils/clients.py': samples.pythonChainLoader() });
  gh.refs.set('main', c2);
  const result = await handlePush(gh, gh.pushEvent('main', c1, c2));
  const files = gh.commits.get(gh.refs.get(gh.pulls[0].head)).files;
  assert.equal(files.init, undefined, 'the rest is still cleaned');
  assert.equal(files['ops/utils/clients.py'], samples.pythonChainLoader(), 'the Python loader is not edited');
  assert.ok(result.repair.manual.some((m) => m.includes('clients.py') && m.includes('blockchain')));
});

