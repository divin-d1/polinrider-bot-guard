import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { scanFolder } from '../src/adapters/gate.js';
import { isInfected } from '../src/core/detect.js';
import { samples } from './fake-github.js';

test('gate finds malware in a folder and skips node_modules', () => {
  const dir = mkdtempSync(join(tmpdir(), 'prg-'));
  writeFileSync(join(dir, 'package.json'), '{"scripts":{"build":"next build"}}');
  mkdirSync(join(dir, 'node_modules'));
  writeFileSync(join(dir, 'node_modules', 'x.js'), samples.loaderGlobal());
  assert.ok(!isInfected(scanFolder(dir)), 'node_modules is skipped');
  writeFileSync(join(dir, 'postcss.config.mjs'), 'export default {};\n' + samples.loaderGlobal());
  assert.ok(isInfected(scanFolder(dir)));
});

test('this repository passes its own gate', () => {
  assert.ok(!isInfected(scanFolder(process.cwd())));
});

test('the gate runs when started through a symlink, like npx does', async () => {
  const { execFileSync } = await import('node:child_process');
  const { symlinkSync } = await import('node:fs');
  const dir = mkdtempSync(join(tmpdir(), 'prg-bin-'));
  writeFileSync(join(dir, 'package.json'), '{"scripts":{"build":"node init && next build"}}');
  const link = join(dir, 'polinrider-gate');
  symlinkSync(join(process.cwd(), 'src', 'adapters', 'gate.js'), link);
  assert.throws(() => execFileSync(process.execPath, [link, dir], { stdio: 'pipe' }), 'infected folder must exit non-zero');
  writeFileSync(join(dir, 'package.json'), '{"scripts":{"build":"next build"}}');
  const out = execFileSync(process.execPath, [link, dir], { encoding: 'utf8' });
  assert.match(out, /clean/);
});
