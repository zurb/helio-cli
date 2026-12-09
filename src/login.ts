import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';

// Browser sign-in (ZURB-4800). `helio-cli auth login` starts a one-time server on 127.0.0.1,
// opens Helio's authorize page for the Helio CLI app, and the person signs in to Helio as usual
// and clicks Authorize. Helio sends a one-time code back to that server, and the CLI trades it,
// with a PKCE verifier only it knows, for a token that acts as that person. Helio's tokens for
// this app last 30 days, like `zurb login`'s.

/** The Helio CLI app's client ID. Public: a command line can't keep a secret, so PKCE stands in. */
export const CLIENT_ID = 'helio-cli';
/** write lets the token create and edit tests, which most commands do. */
export const SCOPES = 'read write profile';
const TIMEOUT_MS = 5 * 60_000;

export interface BrowserLoginResult {
  accessToken: string;
  /** ISO time the token stops working, or undefined if Helio didn't say. */
  expiresAt?: string;
  scope?: string;
}

export interface SignedInUser {
  email?: string;
  name?: string;
}

const b64url = (b: Buffer) => b.toString('base64url');

/** The S256 challenge for a verifier (RFC 7636). */
export const challengeFor = (verifier: string) => b64url(createHash('sha256').update(verifier).digest());

export const redirectUriFor = (port: number) => `http://127.0.0.1:${port}/callback`;

export function authorizeUrl(baseUrl: string, opts: { port: number; state: string; challenge: string }): string {
  const url = new URL('/oauth/authorize', baseUrl);
  const params = {
    client_id: CLIENT_ID,
    redirect_uri: redirectUriFor(opts.port),
    response_type: 'code',
    scope: SCOPES,
    state: opts.state,
    code_challenge: opts.challenge,
    code_challenge_method: 'S256',
  };
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return url.toString();
}

export function openBrowser(url: string): void {
  const [cmd, args] =
    process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'win32'
        ? ['cmd', ['/c', 'start', '', url]]
        : ['xdg-open', [url]];
  try {
    spawn(cmd, args as string[], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
  } catch {
    // The URL is printed too.
  }
}

const page = (msg: string) =>
  `<!doctype html><meta charset="utf-8"><title>Helio CLI</title>` +
  `<body style="font:16px system-ui;display:grid;place-items:center;height:90vh;margin:0">` +
  `<p>${msg}</p>`;

/** Waits on 127.0.0.1 for Helio to send the code back, and answers it. */
function waitForCode(opts: {
  state: string;
  timeoutMs: number;
  onListening: (port: number) => void;
}): Promise<{ code: string; port: number }> {
  return new Promise((resolve, reject) => {
    let port = 0;
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname !== '/callback') return void res.writeHead(404).end();
      const html = { 'Content-Type': 'text/html; charset=utf-8' };
      if (url.searchParams.get('state') !== opts.state) {
        return void res.writeHead(400, html).end(page("This sign-in didn't come from this terminal."));
      }
      const error = url.searchParams.get('error');
      if (error) {
        res.writeHead(200, html).end(page('Sign-in cancelled. You can close this tab.'));
        const reason = error === 'access_denied' ? 'Sign-in was cancelled in the browser.' : `Helio refused the sign-in (${error}).`;
        return finish(new Error(reason));
      }
      const code = url.searchParams.get('code');
      if (!code) return void res.writeHead(400, html).end(page('Helio sent no code. Run helio-cli auth login again.'));
      res.writeHead(200, html).end(page('Signed in to Helio. You can close this tab and go back to your terminal.'));
      finish(null, code);
    });
    const timer = setTimeout(
      () => finish(new Error('Timed out waiting for the browser. Run helio-cli auth login again.')),
      opts.timeoutMs,
    );
    function finish(err: Error | null, code?: string) {
      clearTimeout(timer);
      server.close();
      if (err) reject(err);
      else resolve({ code: code!, port });
    }
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      port = typeof address === 'object' && address ? address.port : 0;
      opts.onListening(port);
    });
  });
}

/** Trades the code and verifier for a token at Helio's /oauth/token. */
async function exchangeCode(baseUrl: string, opts: { code: string; verifier: string; port: number }): Promise<BrowserLoginResult> {
  const res = await fetch(new URL('/oauth/token', baseUrl), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: opts.code,
      redirect_uri: redirectUriFor(opts.port),
      client_id: CLIENT_ID,
      code_verifier: opts.verifier,
    }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || typeof body.access_token !== 'string') {
    const why = typeof body.error_description === 'string' ? body.error_description : (body.error ?? `HTTP ${res.status}`);
    throw new Error(`Helio didn't accept the sign-in: ${why}`);
  }
  const expiresIn = typeof body.expires_in === 'number' ? body.expires_in : undefined;
  return {
    accessToken: body.access_token,
    expiresAt: expiresIn ? new Date(Date.now() + expiresIn * 1000).toISOString() : undefined,
    scope: typeof body.scope === 'string' ? body.scope : undefined,
  };
}

/**
 * Signs in through the browser and answers the token. `log` gets the "opening your browser" line
 * (with the URL, in case the browser doesn't open); `open` is there for tests.
 */
export async function browserLogin(
  baseUrl: string,
  opts: { log: (s: string) => void; open?: (url: string) => void; timeoutMs?: number },
): Promise<BrowserLoginResult> {
  const verifier = b64url(randomBytes(32));
  const state = b64url(randomBytes(16));
  const { code, port } = await waitForCode({
    state,
    timeoutMs: opts.timeoutMs ?? TIMEOUT_MS,
    onListening: (port) => {
      const url = authorizeUrl(baseUrl, { port, state, challenge: challengeFor(verifier) });
      opts.log(`Opening your browser to sign in to Helio. If it doesn't open, go to:\n  ${url}`);
      (opts.open ?? openBrowser)(url);
    },
  });
  return exchangeCode(baseUrl, { code, verifier, port });
}

/** Who a token belongs to, from Helio's userinfo endpoint. Best effort: {} if it can't say. */
export async function signedInUser(baseUrl: string, accessToken: string): Promise<SignedInUser> {
  try {
    const res = await fetch(new URL('/api/v1/sso/userinfo', baseUrl), {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return {};
    const body = (await res.json()) as Record<string, unknown>;
    return {
      email: typeof body.email === 'string' ? body.email : undefined,
      name: typeof body.name === 'string' ? body.name : undefined,
    };
  } catch {
    return {};
  }
}

/** Revokes a token at Helio (`auth logout`). Best effort: answers whether Helio confirmed it. */
export async function revokeToken(baseUrl: string, accessToken: string): Promise<boolean> {
  try {
    const res = await fetch(new URL('/oauth/revoke', baseUrl), {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({ token: accessToken, client_id: CLIENT_ID }),
      signal: AbortSignal.timeout(15_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}
