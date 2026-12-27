import { spawnSync } from 'node:child_process';
import path from 'node:path';

describe('dispatch simulator', () => {
  it('validates and prints a non-destructive dry run', () => {
    const result = spawnSync(process.execPath, [
      '-r', 'tsx/cjs',
      path.join(process.cwd(), 'scripts', 'dispatch-simulator.ts'),
      '--riders=100', '--orders=300', '--duration-seconds=120', '--dry-run=true'
    ], { encoding: 'utf8', timeout: 15000 });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('"mode": "dry-run"');
    expect(result.stdout).toContain('"riders": 100');
    expect(result.stdout).toContain('"orders": 300');
    expect(result.stdout).toContain('"durationSeconds": 120');
  });

  it('refuses database writes unless explicitly enabled', () => {
    const result = spawnSync(process.execPath, [
      '-r', 'tsx/cjs',
      path.join(process.cwd(), 'scripts', 'dispatch-simulator.ts'),
      '--riders=2', '--orders=3'
    ], { encoding: 'utf8', timeout: 15000 });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('Database writes require explicit --write-to-db=true');
  });
});
