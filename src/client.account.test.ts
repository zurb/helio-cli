import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNTS_UNSUPPORTED, HelioClient } from './client.js';
import { ACCOUNT_CHOICE_UNSUPPORTED, resetAccountNotices } from './accounts.js';
import type { AccountChoice } from './types.js';

// Choosing the account a browser sign-in works in (ZURB-4813): the X-Helio-Account header,
// name lookups, and the notices about where a write landed.

type Call = { url: string; init: RequestInit & { headers: Record<string, string> } };
let calls: Call[];
let respond: (call: Call) => Response;
let stderr: string[];

const ZAZZLE = '01JDQY5F7A9EKMQ821Q72DBD02';

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

const actingHeaders = (name = 'Zazzle', access = 'account', id = ZAZZLE) => ({
  'X-Helio-Account-Id': id,
  'X-Helio-Account-Name': encodeURIComponent(name),
  'X-Helio-Account-Access': access,
});

beforeEach(() => {
  calls = [];
  stderr = [];
  resetAccountNotices();
  delete process.env.__HELIO_OUTPUT;
  respond = () => json({ ok: true }, 200, actingHeaders());
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL, init?: RequestInit) => {
    const call = { url: String(url), init: (init ?? {}) as Call['init'] };
    calls.push(call);
    return respond(call);
  }));
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
    stderr.push(String(chunk));
    return true;
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env.__HELIO_OUTPUT;
});

const tokenClient = (account?: AccountChoice) =>
  new HelioClient({ baseUrl: 'https://my.helio.app', accessToken: 'tok', ...(account ? { account } : {}) });

describe('X-Helio-Account', () => {
  it('is sent with a browser sign-in that chose an account by id', async () => {
    await tokenClient({ ref: ZAZZLE, source: 'config' }).get('tests');
    expect(calls).toHaveLength(1);
    expect(calls[0].init.headers['X-Helio-Account']).toBe(ZAZZLE);
  });

  it('is not sent when no account is chosen', async () => {
    await tokenClient().get('tests');
    expect(calls[0].init.headers).not.toHaveProperty('X-Helio-Account');
  });

  it('is never sent with API keys', async () => {
    await new HelioClient({ baseUrl: 'https://my.helio.app', apiId: 'id', apiToken: 'key' }).post('projects', { name: 'x' });
    expect(calls[0].init.headers).not.toHaveProperty('X-Helio-Account');
  });

  it('looks a name up once with GET /accounts?q=, then sends the id', async () => {
    respond = call =>
      call.url.includes('/accounts?')
        ? json({ accounts: [{ id: ZAZZLE, name: 'Zazzle' }, { id: '01JDQY5F7A9EKMQ821Q72DBD03', name: 'Zazzle Labs' }] })
        : json({ ok: true }, 200, actingHeaders());
    const client = tokenClient({ ref: 'zazzle', source: 'flag' });
    await client.get('tests');
    await client.get('projects');

    expect(calls.map(c => new URL(c.url).pathname)).toEqual(['/api/public/accounts', '/api/public/tests', '/api/public/projects']);
    expect(new URL(calls[0].url).searchParams.get('q')).toBe('zazzle');
    expect(calls[0].init.headers).not.toHaveProperty('X-Helio-Account');
    expect(calls[1].init.headers['X-Helio-Account']).toBe(ZAZZLE);
    expect(calls[2].init.headers['X-Helio-Account']).toBe(ZAZZLE);
  });

  it('refuses a name it cannot pin down', async () => {
    respond = () => json({ accounts: [] });
    await expect(tokenClient({ ref: 'Acme', source: 'env' }).get('tests')).rejects.toThrow(/No account you can use matches "Acme"/);
  });

  it('explains when Helio predates choosing an account (406 for an unknown path, or a plain 404)', async () => {
    respond = () => json({ error: 'Not Acceptable' }, 406);
    await expect(tokenClient({ ref: 'Zazzle', source: 'flag' }).get('tests')).rejects.toThrow(ACCOUNTS_UNSUPPORTED);
    respond = () => new Response('Not Found', { status: 404, headers: { 'content-type': 'text/html' } });
    await expect(tokenClient({ ref: 'Zazzle', source: 'flag' }).get('tests')).rejects.toThrow(ACCOUNTS_UNSUPPORTED);
  });

  it('is sent on multipart uploads too', async () => {
    await tokenClient({ ref: ZAZZLE, source: 'config' }).postMultipart('assets', new FormData());
    expect(calls[0].init.headers['X-Helio-Account']).toBe(ZAZZLE);
  });

  it("surfaces Helio's message when it refuses the account", async () => {
    respond = () => json({ code: 403, message: "This sign-in can't work in account 01X", type: 'Forbidden' }, 403);
    await expect(tokenClient({ ref: ZAZZLE, source: 'config' }).get('tests')).rejects.toMatchObject({
      status: 403,
      message: "This sign-in can't work in account 01X",
    });
  });
});

describe('where a write landed', () => {
  it('says the account once per command after a write with a browser sign-in', async () => {
    const client = tokenClient();
    await client.post('tests', { name: 'a' });
    await client.post('tests', { name: 'b' });
    expect(stderr).toEqual(['Account: Zazzle\n']);
    expect(client.lastAccount).toEqual({ id: ZAZZLE, name: 'Zazzle', access: 'account' });
  });

  it('marks all-accounts access', async () => {
    respond = () => json({ ok: true }, 200, actingHeaders('ZURB', 'all', '01H0000000000000000000ZURB'));
    await tokenClient().delete('tests/x');
    expect(stderr).toEqual(['Account: ZURB (all accounts)\n']);
  });

  it('stays quiet for reads', async () => {
    await tokenClient().get('tests');
    expect(stderr).toEqual([]);
  });

  it('stays quiet in JSON mode', async () => {
    process.env.__HELIO_OUTPUT = 'json';
    await tokenClient().post('tests', {});
    expect(stderr).toEqual([]);
  });

  it('stays quiet for API keys', async () => {
    await new HelioClient({ baseUrl: 'https://my.helio.app', apiId: 'id', apiToken: 'key' }).post('tests', {});
    expect(stderr).toEqual([]);
  });

  it('stays quiet when the write fails', async () => {
    respond = () => json({ error: 'nope' }, 422, actingHeaders());
    await expect(tokenClient().post('tests', {})).rejects.toThrow('nope');
    expect(stderr).toEqual([]);
  });
});

describe('a Helio that predates choosing an account', () => {
  it('warns once that the chosen account was not applied', async () => {
    respond = () => json({ ok: true });
    const client = tokenClient({ ref: ZAZZLE, source: 'config' });
    await client.get('tests');
    await client.post('tests', {});
    expect(stderr).toEqual([`Warning: ${ACCOUNT_CHOICE_UNSUPPORTED}\n`]);
  });

  it('does not warn when no account was chosen', async () => {
    respond = () => json({ ok: true });
    await tokenClient().post('tests', {});
    expect(stderr).toEqual([]);
  });
});
