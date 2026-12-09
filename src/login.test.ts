import { createServer, type IncomingMessage, type Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { authorizeUrl, browserLogin, challengeFor, CLIENT_ID, revokeToken, SCOPES, signedInUser } from './login.js';

// A stand-in for Helio's /oauth/token, /oauth/revoke and userinfo, on a free local port.
type Seen = { path: string; form: URLSearchParams; headers: IncomingMessage['headers'] };
let helio: Server;
let baseUrl: string;
let seen: Seen[];
let tokenReply: { status: number; body: unknown };

beforeEach(async () => {
  seen = [];
  tokenReply = { status: 200, body: { access_token: 'tok-abc', token_type: 'Bearer', expires_in: 30 * 86_400, scope: SCOPES } };
  helio = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const path = new URL(req.url ?? '/', 'http://x').pathname;
      seen.push({ path, form: new URLSearchParams(raw), headers: req.headers });
      const json = (status: number, body: unknown) =>
        res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
      if (path === '/oauth/token') return json(tokenReply.status, tokenReply.body);
      if (path === '/oauth/revoke') return json(200, {});
      if (path === '/api/v1/sso/userinfo') {
        return req.headers.authorization === 'Bearer tok-abc'
          ? json(200, { email: 'robin@example.com', name: 'Robin' })
          : json(401, { error: 'token expired' });
      }
      json(404, {});
    });
  });
  await new Promise<void>((r) => helio.listen(0, '127.0.0.1', r));
  const addr = helio.address();
  baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});

afterEach(async () => {
  await new Promise((r) => helio.close(r));
});

/** Plays the browser: reads the authorize URL the CLI opened and sends Helio's redirect back. */
function browser(reply: (url: URL) => Record<string, string>) {
  return (opened: string) => {
    const url = new URL(opened);
    const callback = new URL(url.searchParams.get('redirect_uri')!);
    for (const [k, v] of Object.entries(reply(url))) callback.searchParams.set(k, v);
    void fetch(callback).catch(() => {});
  };
}

const quiet = () => {};

describe('challengeFor', () => {
  it('matches the RFC 7636 Appendix B example', () => {
    expect(challengeFor('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });
});

describe('authorizeUrl', () => {
  it("asks Helio's authorize page for the Helio CLI app with an S256 challenge and a loopback callback", () => {
    const url = new URL(authorizeUrl('https://my.helio.app', { port: 53682, state: 's1', challenge: 'c1' }));
    expect(url.origin + url.pathname).toBe('https://my.helio.app/oauth/authorize');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: CLIENT_ID,
      redirect_uri: 'http://127.0.0.1:53682/callback',
      response_type: 'code',
      scope: 'read write profile',
      state: 's1',
      code_challenge: 'c1',
      code_challenge_method: 'S256',
    });
  });
});

describe('browserLogin', () => {
  it('trades the code and the PKCE verifier for a token, on the same redirect URI', async () => {
    let opened = '';
    const logs: string[] = [];
    const result = await browserLogin(baseUrl, {
      log: (s) => logs.push(s),
      open: (u) => {
        opened = u;
        browser((url) => ({ code: 'code-1', state: url.searchParams.get('state')! }))(u);
      },
    });

    expect(result.accessToken).toBe('tok-abc');
    const days = (Date.parse(result.expiresAt!) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThan(30.1);
    expect(logs[0]).toContain(opened);

    const token = seen.find((s) => s.path === '/oauth/token')!;
    const authorize = new URL(opened);
    expect(token.form.get('grant_type')).toBe('authorization_code');
    expect(token.form.get('code')).toBe('code-1');
    expect(token.form.get('client_id')).toBe(CLIENT_ID);
    expect(token.form.get('redirect_uri')).toBe(authorize.searchParams.get('redirect_uri'));
    expect(challengeFor(token.form.get('code_verifier')!)).toBe(authorize.searchParams.get('code_challenge'));
  });

  it("ignores a callback whose state isn't this terminal's, and keeps waiting", async () => {
    const result = await browserLogin(baseUrl, {
      log: quiet,
      open: (u) => {
        browser(() => ({ code: 'forged', state: 'someone-elses' }))(u);
        setTimeout(() => browser((url) => ({ code: 'code-2', state: url.searchParams.get('state')! }))(u), 50);
      },
    });

    expect(result.accessToken).toBe('tok-abc');
    expect(seen.filter((s) => s.path === '/oauth/token').map((s) => s.form.get('code'))).toEqual(['code-2']);
  });

  it('stops when the person clicks Deny', async () => {
    await expect(
      browserLogin(baseUrl, {
        log: quiet,
        open: browser((url) => ({ error: 'access_denied', state: url.searchParams.get('state')! })),
      }),
    ).rejects.toThrow('Sign-in was cancelled in the browser.');
    expect(seen).toHaveLength(0);
  });

  it('gives up after the timeout', async () => {
    await expect(browserLogin(baseUrl, { log: quiet, open: quiet, timeoutMs: 50 })).rejects.toThrow('Timed out');
  });

  it("says why when Helio won't trade the code", async () => {
    tokenReply = { status: 400, body: { error: 'invalid_grant', error_description: 'The provided authorization grant is invalid.' } };
    await expect(
      browserLogin(baseUrl, {
        log: quiet,
        open: browser((url) => ({ code: 'code-3', state: url.searchParams.get('state')! })),
      }),
    ).rejects.toThrow("Helio didn't accept the sign-in: The provided authorization grant is invalid.");
  });
});

describe('signedInUser', () => {
  it("reads the person's email from Helio's userinfo", async () => {
    expect(await signedInUser(baseUrl, 'tok-abc')).toEqual({ email: 'robin@example.com', name: 'Robin' });
  });

  it('answers {} instead of failing when Helio says no', async () => {
    expect(await signedInUser(baseUrl, 'nope')).toEqual({});
  });
});

describe('revokeToken', () => {
  it('sends the token and the client ID, no secret', async () => {
    expect(await revokeToken(baseUrl, 'tok-abc')).toBe(true);
    const revoke = seen.find((s) => s.path === '/oauth/revoke')!;
    expect(Object.fromEntries(revoke.form)).toEqual({ token: 'tok-abc', client_id: CLIENT_ID });
  });

  it("answers false when Helio can't be reached", async () => {
    expect(await revokeToken('http://127.0.0.1:1', 'tok-abc')).toBe(false);
  });
});
