import { describe, it, expect } from 'vitest';
import { spawnSync } from 'child_process';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

// docs/design/design-system.md is the shareable spec, generated from design-system.css. On 2026-12-04 it was
// found a whole palette behind (73 token rows, 7 component rows) because nothing checked it. The generator is
// Python, so this runs its own --check (everything but the "Uses" counts must match) and skips only on a
// machine with no python3. CI (ubuntu-latest) has one.
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const hasPython = spawnSync('python3', ['--version']).status === 0;

describe('generated design spec', () => {
  it.skipIf(!hasPython)('docs/design/design-system.md matches design-system.css', () => {
    // Stale? Run: python3 scripts/design-system/export_spec.py
    const r = spawnSync('python3', ['scripts/design-system/export_spec.py', '--check'], { cwd: root, encoding: 'utf8' });
    expect(r.status, r.stdout + r.stderr).toBe(0);
  });
});
