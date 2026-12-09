import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

// A throwaway ~/.helio-cli, and stand-ins for the browser flow so nothing opens a browser.
const home = vi.hoisted(() => ({ dir: '' }));
vi.mock('node:os', async (importOriginal) => {
  const os = await importOriginal<typeof import('node:os')>();
  return { ...os, homedir: () => home.dir };
});
home.dir = mkdtempSync(join(tmpdir(), 'helio-cli-auth-'));

const login = vi.hoisted(() => ({
  browserLogin: vi.fn(),
  signedInUser: vi.fn(),
  revokeToken: vi.fn(),
}));
vi.mock('../login.js', () => login);

const { registerAuthCommand } = await import('./auth.js');
const { readConfig, writeConfig } = await import('../config.js');

const future = new Date(Date.now() + 30 * 86_400_000).toISOString();
let statusCalls: Array<Record<string, string>>;

function program(): Command {
  // The same top-level options index.ts defines, which is what makes flag placement matter.
  const p = new Command()
    .exitOverride()
    .option('--output <format>', '', 'text')
    .option('--api-id <id>')
    .option('--api-token <token>')
    .option('--base-url <url>');
  registerAuthCommand(p);
  return p;
}

const run = (...args: string[]) => program().parseAsync(['node', 'helio-cli', ...args]);

beforeEach(() => {
  writeConfig({});
  for (const k of ['HELIO_ACCESS_TOKEN', 'HELIO_API_ID', 'HELIO_API_TOKEN', 'HELIO_BASE_URL']) delete process.env[k];
  login.browserLogin.mockReset().mockResolvedValue({ accessToken: 'tok-new', expiresAt: future });
  login.signedInUser.mockReset().mockResolvedValue({ email: 'robin@example.com' });
  login.revokeToken.mockReset().mockResolvedValue(true);
  statusCalls = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string | URL, init?: RequestInit) => {
    statusCalls.push((init?.headers ?? {}) as Record<string, string>);
    return new Response(JSON.stringify({ status: 'Okay!' }), { status: 200, headers: { 'content-type': 'application/json' } });
  }));
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
});

afterAll(() => {
  vi.unstubAllGlobals();
  rmSync(home.dir, { recursive: true, force: true });
});

describe('auth login', () => {
  it('signs in through the browser by default, saves the token and drops API keys', async () => {
    writeConfig({ 'api-id': 'old-id', 'api-token': 'old-key' });
    await run('auth', 'login');

    expect(login.browserLogin).toHaveBeenCalledWith('https://my.helio.app', expect.anything());
    expect(statusCalls[0].Authorization).toBe('Bearer tok-new');
    expect(readConfig()).toEqual({ 'access-token': 'tok-new', 'token-expires-at': future, 'signed-in-as': 'robin@example.com' });
  });

  it('revokes the token it replaces', async () => {
    writeConfig({ 'access-token': 'tok-old', 'token-expires-at': future });
    await run('auth', 'login');
    expect(login.revokeToken).toHaveBeenCalledWith('https://my.helio.app', 'tok-old');
  });

  it('takes --api-id / --api-token after `auth login` without opening the browser', async () => {
    await run('auth', 'login', '--api-id', 'id-1', '--api-token', 'key-1');

    expect(login.browserLogin).not.toHaveBeenCalled();
    expect(statusCalls[0]['X-API-ID']).toBe('id-1');
    expect(readConfig()).toEqual({ 'api-id': 'id-1', 'api-token': 'key-1' });
  });

  it('takes them before `auth login` too', async () => {
    await run('--api-id', 'id-2', '--api-token', 'key-2', 'auth', 'login');
    expect(login.browserLogin).not.toHaveBeenCalled();
    expect(readConfig()).toEqual({ 'api-id': 'id-2', 'api-token': 'key-2' });
  });

  it('retires a browser sign-in when API keys are saved', async () => {
    writeConfig({ 'access-token': 'tok-old', 'token-expires-at': future, 'signed-in-as': 'robin@example.com' });
    await run('auth', 'login', '--api-id', 'id-3', '--api-token', 'key-3');
    expect(login.revokeToken).toHaveBeenCalledWith('https://my.helio.app', 'tok-old');
    expect(readConfig()).toEqual({ 'api-id': 'id-3', 'api-token': 'key-3' });
  });

  it('signs in against --base-url', async () => {
    await run('auth', 'login', '--base-url', 'http://localhost:3000');
    expect(login.browserLogin).toHaveBeenCalledWith('http://localhost:3000', expect.anything());
  });
});

describe('auth status', () => {
  it('points a rejected HELIO_ACCESS_TOKEN at zurb login', async () => {
    process.env.HELIO_ACCESS_TOKEN = 'zurb-tok';
    vi.stubGlobal('fetch', vi.fn(async () => new Response('Invalid API Credentials', { status: 401 })));
    await run('auth', 'status');
    const printed = vi.mocked(console.log).mock.calls.flat().join('\n');
    expect(printed).toContain('zurb login');
    expect(printed).not.toContain('helio-cli auth login');
  });

  it('still points a rejected saved sign-in at auth login', async () => {
    writeConfig({ 'access-token': 'tok', 'token-expires-at': future });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('Invalid API Credentials', { status: 401 })));
    await run('auth', 'status');
    expect(vi.mocked(console.log).mock.calls.flat().join('\n')).toContain('helio-cli auth login');
  });
});

describe('auth logout', () => {
  it('revokes the browser sign-in and clears every credential', async () => {
    writeConfig({ 'access-token': 'tok', 'token-expires-at': future, 'signed-in-as': 'robin@example.com', 'base-url': 'http://keep' });
    await run('auth', 'logout');
    expect(login.revokeToken).toHaveBeenCalledWith('http://keep', 'tok');
    expect(readConfig()).toEqual({ 'base-url': 'http://keep' });
  });
});

// ─── The account a browser sign-in works in (ZURB-4813) ──────────────────────

const ZAZZLE = { id: '01JDQY5F7A9EKMQ821Q72DBD02', name: 'Zazzle' };
const ZURB = { id: '01H00000000000000000000ZRB', name: 'ZURB' };

/** A Helio that lists ZURB and Zazzle, with Zazzle picked in the web app. */
function stubAccountsHelio(opts: { refuse?: string } = {}) {
  const seen: Array<{ path: string; headers: Record<string, string> }> = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = (init?.headers ?? {}) as Record<string, string>;
    seen.push({ path: url.pathname, headers });
    const asked = headers['X-Helio-Account'];
    if (asked && asked === opts.refuse) {
      return new Response(JSON.stringify({ code: 403, message: `This sign-in can't work in account ${asked}`, type: 'Forbidden' }), {
        status: 403, headers: { 'content-type': 'application/json' },
      });
    }
    const acting = asked === ZURB.id ? ZURB : ZAZZLE;
    const body = url.pathname.endsWith('/accounts')
      ? { current: { ...acting, access: 'account' }, accounts: [ZURB, ZAZZLE].map(a => ({ ...a, current: a.id === acting.id })) }
      : { status: 'Okay!' };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json', 'X-Helio-Account-Id': acting.id, 'X-Helio-Account-Name': acting.name },
    });
  }));
  return seen;
}

const printed = () => vi.mocked(console.log).mock.calls.flat().join('\n');

// console.log is spied once and keeps earlier tests' calls; start each test clean.
beforeEach(() => vi.mocked(console.log).mockClear());

describe('auth login: choosing the account', () => {
  it("saves the web app's account when nobody is at a terminal, and says where you're working", async () => {
    stubAccountsHelio();
    await run('auth', 'login');
    expect(readConfig()).toMatchObject({ 'access-token': 'tok-new', 'account-id': ZAZZLE.id, 'account-name': 'Zazzle' });
    expect(printed()).toContain('Working in Zazzle. Change it with `helio-cli accounts use <name or id>`.');
  });

  it('keeps an account chosen earlier when Helio still allows it', async () => {
    writeConfig({ 'access-token': 'tok-old', 'account-id': ZURB.id, 'account-name': 'ZURB' });
    stubAccountsHelio();
    await run('auth', 'login');
    expect(readConfig()['account-id']).toBe(ZURB.id);
  });

  it("falls back to the web app's account when the earlier one is refused", async () => {
    writeConfig({ 'access-token': 'tok-old', 'account-id': ZURB.id, 'account-name': 'ZURB' });
    stubAccountsHelio({ refuse: ZURB.id });
    await run('auth', 'login');
    expect(readConfig()['account-id']).toBe(ZAZZLE.id);
  });

  it('signs in anyway when Helio cannot list accounts', async () => {
    // The default stub answers every path with {status: "Okay!"}: no `current`, like an older Helio.
    await run('auth', 'login');
    expect(readConfig()['access-token']).toBe('tok-new');
    expect(readConfig()['account-id']).toBeUndefined();
  });

  it('drops the saved account when API keys replace the browser sign-in', async () => {
    writeConfig({ 'access-token': 'tok', 'account-id': ZURB.id, 'account-name': 'ZURB' });
    await run('auth', 'login', '--api-id', 'id-1', '--api-token', 'key-1');
    expect(readConfig()).toEqual({ 'api-id': 'id-1', 'api-token': 'key-1' });
  });
});

describe('auth status: the account', () => {
  it('names a chosen account and how it was chosen', async () => {
    writeConfig({ 'access-token': 'tok', 'token-expires-at': future, 'account-id': ZURB.id, 'account-name': 'ZURB' });
    const seen = stubAccountsHelio();
    await run('auth', 'status');
    expect(printed()).toContain('Account: ZURB (chosen with `helio-cli accounts use`)');
    expect(seen.every(r => r.headers['X-Helio-Account'] === ZURB.id)).toBe(true);
  });

  it('says when it follows the web app', async () => {
    writeConfig({ 'access-token': 'tok', 'token-expires-at': future });
    stubAccountsHelio();
    await run('auth', 'status');
    expect(printed()).toContain('Account: Zazzle (following the account picked in the Helio web app)');
  });

  it('reports a refused account as an account problem, not a rejected sign-in', async () => {
    writeConfig({ 'access-token': 'tok', 'token-expires-at': future, 'account-id': ZURB.id, 'account-name': 'ZURB' });
    stubAccountsHelio({ refuse: ZURB.id });
    await run('auth', 'status');
    expect(printed()).toContain(`Account: can't be used: This sign-in can't work in account ${ZURB.id}`);
    expect(printed()).not.toContain('rejected');
  });
});

describe('auth logout: the account', () => {
  it('forgets the saved account with the sign-in', async () => {
    writeConfig({ 'access-token': 'tok', 'account-id': ZURB.id, 'account-name': 'ZURB' });
    await run('auth', 'logout');
    expect(readConfig()).toEqual({});
  });
});
