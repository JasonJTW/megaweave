// node --test .claude/hooks/*.test.mjs
// Runs the hook as Claude Code does (JSON on stdin) against a throwaway project whose
// packages carry a fake node_modules/.bin/prettier that records its arguments.
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const HOOK = path.join(import.meta.dirname, 'format-edited-file.mjs');
// macOS tmpdir is a symlink (/var -> /private/var); the fake prettier logs the real cwd
const TMP = realpathSync(tmpdir());

function makeProject({ failing = false } = {}) {
  const dir = mkdtempSync(path.join(TMP, 'format-hook-'));
  for (const pkg of ['client', 'server', 'mobile', 'services']) {
    const bin = path.join(dir, pkg, 'node_modules', '.bin');
    mkdirSync(bin, { recursive: true });
    const prettier = path.join(bin, 'prettier');
    writeFileSync(
      prettier,
      failing
        ? '#!/bin/sh\necho "SyntaxError: unexpected token" >&2\nexit 2\n'
        : `#!/bin/sh\necho "$PWD $*" >> "${path.join(dir, 'calls.log')}"\n`,
    );
    chmodSync(prettier, 0o755);
  }
  return dir;
}

function runHook(projectDir, filePath) {
  return spawnSync('node', [HOOK], {
    input: JSON.stringify({ tool_input: { file_path: filePath }, cwd: projectDir }),
    env: { ...process.env, CLAUDE_PROJECT_DIR: projectDir },
    encoding: 'utf8',
  });
}

const calls = (dir) => {
  const log = path.join(dir, 'calls.log');
  return existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
};

for (const pkg of ['client', 'server', 'mobile']) {
  test(`formats an edited ${pkg}/ file with that package's prettier, from the package dir`, () => {
    const dir = makeProject();
    const file = path.join(dir, pkg, 'src', 'a.ts');

    const result = runHook(dir, file);

    assert.equal(result.status, 0);
    assert.deepEqual(calls(dir), [`${path.join(dir, pkg)} --write --ignore-unknown ${file}`]);
  });
}

test('formats YAML (server/openapi.yaml)', () => {
  const dir = makeProject();

  runHook(dir, path.join(dir, 'server', 'openapi.yaml'));

  assert.equal(calls(dir).length, 1);
});

for (const [name, relative] of [
  ['a package without its own Prettier setup', 'services/x/index.ts'],
  ['a repo-root file', 'lefthook.yml'],
  ['a file type Prettier does not own', 'client/public/logo.png'],
]) {
  test(`leaves ${name} alone`, () => {
    const dir = makeProject();

    const result = runHook(dir, path.join(dir, relative));

    assert.equal(result.status, 0);
    assert.deepEqual(calls(dir), []);
  });
}

test('leaves files outside the project alone', () => {
  const dir = makeProject();

  const result = runHook(dir, path.join(TMP, 'elsewhere', 'client', 'a.ts'));

  assert.equal(result.status, 0);
  assert.deepEqual(calls(dir), []);
});

test('does nothing when the package has no installed prettier', () => {
  const dir = mkdtempSync(path.join(TMP, 'format-hook-'));

  const result = runHook(dir, path.join(dir, 'client', 'a.ts'));

  assert.equal(result.status, 0);
});

test('a formatter failure is reported on stderr but never blocks the agent', () => {
  const dir = makeProject({ failing: true });

  const result = runHook(dir, path.join(dir, 'client', 'half-written.ts'));

  assert.equal(result.status, 0);
  assert.match(result.stderr, /prettier skipped client\/half-written\.ts: SyntaxError/);
});
