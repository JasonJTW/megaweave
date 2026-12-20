#!/usr/bin/env node
// PostToolUse hook: runs Prettier on a file an agent just edited or wrote, so the
// working tree matches what the lefthook pre-commit format step would produce.
// Only packages with their own Prettier setup are formatted (client/, server/, mobile/).
// Never blocks the agent: a Prettier failure (e.g. a half-written file) is reported
// on stderr and the hook still exits 0.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const FORMATTED_PACKAGES = new Set(['client', 'server', 'mobile']);
const EXTENSIONS = /\.(js|mjs|cjs|ts|mts|cts|tsx|jsx|json|md|css|yml|yaml)$/;

const input = JSON.parse(readFileSync(0, 'utf8'));
const filePath = input.tool_input?.file_path;
const projectDir = process.env.CLAUDE_PROJECT_DIR ?? input.cwd;
if (!filePath || !projectDir || !EXTENSIONS.test(filePath)) process.exit(0);

const relative = path.relative(projectDir, filePath);
const [pkg] = relative.split(path.sep);
if (relative.startsWith('..') || !FORMATTED_PACKAGES.has(pkg)) process.exit(0);

const packageDir = path.join(projectDir, pkg);
const prettier = path.join(packageDir, 'node_modules', '.bin', 'prettier');
if (!existsSync(prettier)) process.exit(0);

try {
  execFileSync(prettier, ['--write', '--ignore-unknown', filePath], {
    cwd: packageDir,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
} catch (error) {
  process.stderr.write(`prettier skipped ${relative}: ${error.stderr ?? error.message}\n`);
}
