import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

// `helio-cli accounts` (ZURB-4813), against a stand-in for GET /api/public/accounts.
const home = vi.hoisted(() => ({ dir: '' }));
vi.mock('node:os', async (importOriginal) => {
  const os = await importOriginal<typeof import('node:os')>();
  return { ...os, homedir: () => home.dir };
});
home.dir = mkdtempSync(join(tmpdir(), 'helio-cli-accounts-'));

const { registerAccountsCommand, NEEDS_BROWSER_SIGN_IN } = await import('./accounts.js');
const { registerProjectsCommand } = await import('./projects.js');
const { readConfig, writeConfig } = await import('../config.js');
const { ACCOUNTS_UNSUPPORTED } = await import('../client.js');
const { resetAccountNotices } = await import('../accounts.js');

const ZURB = { id: '01H00000000000000000000ZRB', name: 'ZURB', role: 'owner' };
const ZAZZLE = { id: '01JDQY5F7A9EKMQ821Q72DBD02', name: 'Zazzle', role: 'helio_admin' };
const LABS = { id: '01JDQY5F7A9EKMQ821Q72DBD03', name: 'Zazzle Labs', role: 'member' };
const known = [ZURB, ZAZZLE, LABS];

type Call = { url: URL; method: string; headers: Record<string, string>; body?: string };
let calls: Call[];
let logs: string[];
let errors: string[];
/** The account Helio's web app has picked, which answers when no X-Helio-Account is sent. */
let webAppAccount = ZAZZLE;
/** Set to make Helio ignore X-Helio-Account, like one deployed before ZURB-4813. */
let ignoresHeader = false;
let accountsRoute = true;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function helio(url: URL, headers: Record<string, string>): Response {
  const asked = ignoresHeader ? undefined : headers['X-Helio-Account'];
  const acting = asked ? known.find(a => a.id === asked) : webAppAccount;
  if (!acting) return json({ code: 404, message: `No account found for ${asked}`, type: 'Not Found' }, 404);
  if (url.pathname === '/api/public/accounts') {
    // Helio answers a Public API path it doesn't have with 406 JSON, as production did before ZURB-4813.
    if (!accountsRoute) return json({ error: 'Not Acceptable' }, 406);
    const q = url.searchParams.get('q')?.toLowerCase();
    const rows = known
      .filter(a => !q || a.name.toLowerCase().includes(q))
      .map(a => ({ ...a, current: a.id === acting.id }));
    return json({ current: { id: acting.id, name: acting.name, access: 'account' }, accounts: rows });
  }
  return json({ project: { id: 'p1', name: 'x', tests_count: 0, responses_count: 0, tags: [] } }, 201);
}

function program(): Command {
  const p = new Command()
    .exitOverride()
    .option('--output <format>', '', 'text')
    .option('--api-id <id>')
    .option('--api-token <token>')
    .option('--base-url <url>')
    .option('--account <name-or-id>')
    .hook('preAction', c => {
      if (c.opts().output === 'json') process.env.__HELIO_OUTPUT = 'json';
    });
  registerAccountsCommand(p);
  registerProjectsCommand(p);
  return p;
}

const run = (...args: string[]) => program().parseAsync(['node', 'helio-cli', ...args]);

beforeEach(() => {
  writeConfig({ 'access-token': 'tok' });
  for (const k of ['HELIO_ACCESS_TOKEN', 'HELIO_API_ID', 'HELIO_API_TOKEN', 'HELIO_BASE_URL', 'HELIO_ACCOUNT', '__HELIO_OUTPUT']) {
    delete process.env[k];
  }
  resetAccountNotices();
  webAppAccount = ZAZZLE;
  ignoresHeader = false;
  accountsRoute = true;
  calls = [];
  logs = [];
  errors = [];
  vi.restoreAllMocks();
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ url, method: init?.method ?? 'GET', headers, body: init?.body as string | undefined });
    return helio(url, headers);
  }));
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { logs.push(a.join(' ')); });
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { errors.push(a.join(' ')); });
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`exit ${code}`);
  }) as never);
});

afterAll(() => {
  vi.unstubAllGlobals();
  rmSync(home.dir, { recursive: true, force: true });
});

describe('accounts use', () => {
  it('looks a name up, checks Helio will work there, and saves it', async () => {
    webAppAccount = ZAZZLE;
    await run('accounts', 'use', 'zurb');

    expect(calls[0].url.searchParams.get('q')).toBe('zurb');
    expect(calls[1].headers['X-Helio-Account']).toBe(ZURB.id);
    expect(readConfig()).toMatchObject({ 'access-token': 'tok', 'account-id': ZURB.id, 'account-name': 'ZURB' });
    expect(logs).toContain('Working in ZURB.');
  });

  it('takes an id without looking it up', async () => {
    await run('accounts', 'use', LABS.id);
    expect(calls).toHaveLength(1);
    expect(calls[0].headers['X-Helio-Account']).toBe(LABS.id);
    expect(readConfig()['account-name']).toBe('Zazzle Labs');
  });

  it("refuses when Helio didn't switch, and saves nothing", async () => {
    ignoresHeader = true;
    await expect(run('accounts', 'use', ZURB.id)).rejects.toThrow('exit 1');
    expect(errors.join('\n')).toMatch(/Helio didn't switch to account/);
    expect(readConfig()['account-id']).toBeUndefined();
  });

  it('reports an unknown account and saves nothing', async () => {
    await expect(run('accounts', 'use', '01JZZZZZZZZZZZZZZZZZZZZZZZ')).rejects.toThrow('exit 1');
    expect(errors.join('\n')).toMatch(/No account found/);
    expect(readConfig()['account-id']).toBeUndefined();
  });

  it('explains when Helio predates choosing an account', async () => {
    accountsRoute = false;
    await expect(run('accounts', 'use', 'zurb')).rejects.toThrow('exit 1');
    expect(errors.join('\n')).toContain(ACCOUNTS_UNSUPPORTED);
  });

  it('needs a browser sign-in', async () => {
    writeConfig({ 'api-id': 'id', 'api-token': 'key' });
    await expect(run('accounts', 'use', 'zurb')).rejects.toThrow('exit 1');
    expect(errors.join('\n')).toContain(NEEDS_BROWSER_SIGN_IN);
    expect(calls).toHaveLength(0);
  });

  it('ignores a saved account while looking up the new one', async () => {
    writeConfig({ 'access-token': 'tok', 'account-id': '01JGONEGONEGONEGONEGONEGON', 'account-name': 'Gone' });
    await run('accounts', 'use', 'zurb');
    expect(calls[0].headers).not.toHaveProperty('X-Helio-Account');
    expect(readConfig()['account-id']).toBe(ZURB.id);
  });
});

describe('accounts current', () => {
  it('says when Helio predates choosing an account', async () => {
    accountsRoute = false;
    await run('accounts', 'current');
    expect(logs).toEqual([
      "Working in the account picked in the Helio web app (this Helio doesn't support choosing an account yet).",
    ]);
  });

  it('says the saved account and how it was chosen', async () => {
    writeConfig({ 'access-token': 'tok', 'account-id': ZURB.id, 'account-name': 'ZURB' });
    await run('accounts', 'current');
    expect(logs).toEqual(['Working in ZURB (chosen with `helio-cli accounts use`).']);
  });

  it('says when it follows the web app', async () => {
    await run('accounts', 'current');
    expect(logs).toEqual(['Working in Zazzle (following the account picked in the Helio web app).']);
  });

  it('lets --account win for one command', async () => {
    writeConfig({ 'access-token': 'tok', 'account-id': ZURB.id, 'account-name': 'ZURB' });
    await run('--account', 'labs', 'accounts', 'current');
    expect(logs).toEqual(['Working in Zazzle Labs (from --account).']);
  });

  it('gives JSON with the account and its source', async () => {
    process.env.HELIO_ACCOUNT = LABS.id;
    await run('--output', 'json', 'accounts', 'current');
    expect(JSON.parse(logs[0])).toEqual({
      account: { id: LABS.id, name: 'Zazzle Labs', access: 'account' },
      account_source: 'env',
    });
  });
});

describe('accounts list', () => {
  it('marks where commands work now', async () => {
    await run('accounts', 'list');
    const table = logs.join('\n');
    expect(table).toMatch(/\* Zazzle +01JDQY5F7A9EKMQ821Q72DBD02 +helio_admin/);
    expect(table).toMatch(/ {2}ZURB/);
    expect(table).toContain('Working in Zazzle (following the account picked in the Helio web app).');
  });

  it('passes --search as q', async () => {
    await run('accounts', 'list', '--search', 'labs');
    expect(calls[0].url.searchParams.get('q')).toBe('labs');
  });
});

describe('accounts clear', () => {
  it('forgets the saved account and keeps the sign-in', async () => {
    writeConfig({ 'access-token': 'tok', 'account-id': ZURB.id, 'account-name': 'ZURB' });
    await run('accounts', 'clear');
    expect(readConfig()).toEqual({ 'access-token': 'tok' });
    expect(logs[0]).toBe('Forgot ZURB. Commands now work in the account picked in the Helio web app.');
  });
});

describe('the account a command works in', () => {
  it('sends the saved account on every request', async () => {
    writeConfig({ 'access-token': 'tok', 'account-id': ZURB.id, 'account-name': 'ZURB' });
    await run('projects', 'create', '--name', 'New');
    expect(calls.at(-1)!.headers['X-Helio-Account']).toBe(ZURB.id);
  });

  it("leaves a subcommand's --account-id to the subcommand", async () => {
    await run('projects', 'create', '--name', 'New', '--account-id', LABS.id);
    const create = calls.at(-1)!;
    expect(JSON.parse(create.body!)).toMatchObject({ name: 'New', account_id: LABS.id });
    expect(create.headers).not.toHaveProperty('X-Helio-Account');
  });
});
