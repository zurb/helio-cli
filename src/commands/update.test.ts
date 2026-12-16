import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerUpdateCommand } from './update.js';

// Never ask the real registry, and never write this machine's own ~/.helio-cli.
vi.mock('../update-check.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../update-check.js')>()),
  fetchLatestVersion: async () => '0.17.0',
  writeUpdateCache: () => {},
}));

// `npm install` takes @latest from a listing npm may have saved minutes ago, so it can reinstall
// the version you have (ZURB-5013). The npm here is a script on PATH that installs `saved` unless
// it's told to look online, when it installs `online`.
function fakeNpm({ saved, online }: { saved: string; online: string }) {
  const dir = mkdtempSync(join(tmpdir(), 'helio-npm-'));
  const args = join(dir, 'args');
  const installed = join(dir, 'version');
  writeFileSync(installed, '0.16.0');
  writeFileSync(
    join(dir, 'npm'),
    `#!/bin/sh\necho "$@" > "${args}"\ncase " $* " in\n` +
      `*" --prefer-online "*) printf ${online} > "${installed}" ;;\n*) printf ${saved} > "${installed}" ;;\nesac\n`,
  );
  chmodSync(join(dir, 'npm'), 0o755);
  vi.stubEnv('PATH', dir);
  return { args, version: () => readFileSync(installed, 'utf-8') };
}

let out: string[];
let err: string[];
let exits: (number | undefined)[];

beforeEach(() => {
  out = [];
  err = [];
  exits = [];
  vi.stubEnv('__HELIO_OUTPUT', '');
  vi.spyOn(console, 'log').mockImplementation((s: string) => void out.push(s));
  vi.spyOn(console, 'error').mockImplementation((s: string) => void err.push(s));
  vi.spyOn(process, 'exit').mockImplementation((code => void exits.push(code as number)) as typeof process.exit);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function update(npm: { version: () => string }, ...flags: string[]) {
  const program = new Command();
  registerUpdateCommand(program, '0.16.0', npm.version);
  await program.parseAsync(['update', ...flags], { from: 'user' });
}

describe('helio-cli update', () => {
  it("installs the newest version, not the one npm's saved listing has", async () => {
    const npm = fakeNpm({ saved: '0.16.0', online: '0.17.0' });
    await update(npm);
    expect(npm.version()).toBe('0.17.0');
    expect(readFileSync(npm.args, 'utf-8')).toContain('install -g @zurb/helio-cli@latest');
    expect(out.at(-1)).toBe('Updated helio-cli to 0.17.0.');
    expect(exits).toEqual([]);
  });

  it("doesn't say it updated when the old version is still installed", async () => {
    await update(fakeNpm({ saved: '0.16.0', online: '0.16.0' }));
    expect(out.join('\n')).not.toContain('Updated');
    expect(err).toEqual([
      'Error: npm finished, but this is still helio-cli 0.16.0 (latest 0.17.0). ' +
        'Run: npm install -g @zurb/helio-cli@0.17.0 --prefer-online',
    ]);
    expect(exits).toEqual([1]);
  });

  it('says so in JSON too', async () => {
    vi.stubEnv('__HELIO_OUTPUT', 'json');
    await update(fakeNpm({ saved: '0.16.0', online: '0.16.0' }));
    expect(out).toHaveLength(1);
    expect(JSON.parse(out[0]).error).toContain('still helio-cli 0.16.0');
    expect(exits).toEqual([1]);

    out = [];
    await update(fakeNpm({ saved: '0.16.0', online: '0.17.0' }));
    expect(JSON.parse(out[0])).toEqual({ current: '0.16.0', latest: '0.17.0', updateAvailable: true, updated: true });
  });

  it('installs nothing with --check', async () => {
    const npm = fakeNpm({ saved: '0.16.0', online: '0.17.0' });
    await update(npm, '--check');
    expect(existsSync(npm.args)).toBe(false);
    expect(out[0]).toBe('Update available: helio-cli 0.16.0 → 0.17.0');
  });
});
