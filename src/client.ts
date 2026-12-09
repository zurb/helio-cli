import { HelioApiError } from './types.js';
import type { Credentials } from './types.js';
import {
  actingAccountFromHeaders,
  echoAccountOnce,
  isAccountsRouteMissing,
  looksLikeAccountId,
  pickAccount,
  warnUnsupportedOnce,
  type AccountsResponse,
  type ActingAccount,
} from './accounts.js';
import { isJsonMode } from './output.js';

/** What a 401 means when the CLI signed in through the browser: the token ran out or was revoked. */
export const SIGN_IN_EXPIRED = 'Your Helio sign-in has expired or was revoked. Run `helio-cli auth login` to sign in again.';

/**
 * The same for a token passed in HELIO_ACCESS_TOKEN, which `zurb helio` sets from `zurb login`. That
 * variable beats anything `auth login` saves, so pointing at `auth login` would not fix it.
 */
export const ENV_TOKEN_REJECTED =
  'Helio turned away the sign-in token in HELIO_ACCESS_TOKEN: it expired or was revoked. ' +
  'If `zurb helio` passed it, run `zurb login`. Otherwise set a new token or unset HELIO_ACCESS_TOKEN.';

/** What to tell someone whose sign-in token Helio rejected. */
export function signInRejected(credentials: Credentials): string {
  return 'fromEnv' in credentials && credentials.fromEnv ? ENV_TOKEN_REJECTED : SIGN_IN_EXPIRED;
}

export const ACCOUNTS_UNSUPPORTED =
  "This Helio doesn't support choosing an account yet. Remove --account and HELIO_ACCOUNT, or run " +
  '`helio-cli accounts clear`, to work in the account picked in the Helio web app.';

export class HelioClient {
  private baseUrl: string;
  private credentials: Credentials;
  /** The chosen account's id once a name has been looked up (ZURB-4813). */
  private accountId?: string;
  /** The account Helio says the last response acted in, from its X-Helio-Account-* headers. */
  lastAccount?: ActingAccount;

  constructor(credentials: Credentials) {
    this.baseUrl = credentials.baseUrl.replace(/\/+$/, '');
    this.credentials = credentials;
  }

  /** Whether this client signs in with a browser token (and so may choose an account). */
  get usesToken(): boolean {
    return 'accessToken' in this.credentials;
  }

  /**
   * X-Helio-Account for a browser sign-in that chose an account. A name from --account or
   * HELIO_ACCOUNT is looked up once with GET /accounts?q=. API keys never send it.
   */
  private async accountHeaders(): Promise<Record<string, string>> {
    const c = this.credentials;
    if (!('accessToken' in c) || !c.account) return {};
    if (!this.accountId) {
      this.accountId = looksLikeAccountId(c.account.ref) ? c.account.ref : await this.lookUpAccount(c.account.ref);
    }
    return { 'X-Helio-Account': this.accountId };
  }

  private async lookUpAccount(name: string): Promise<string> {
    const res = await fetch(this.buildUrl('accounts', { q: name }), {
      method: 'GET',
      headers: { ...this.authHeaders(), Accept: 'application/json' },
      signal: AbortSignal.timeout(30_000),
    });
    try {
      const body = (await this.parseResponse(res, 'GET', false)) as AccountsResponse;
      return pickAccount(name, body.accounts ?? []).id;
    } catch (err) {
      if (err instanceof HelioApiError && isAccountsRouteMissing(err.status, err.body)) throw new Error(ACCOUNTS_UNSUPPORTED);
      throw err;
    }
  }

  /** Bearer for a browser sign-in (ZURB-4800), X-API-ID / X-API-TOKEN for an account's API keys. */
  private authHeaders(): Record<string, string> {
    const c = this.credentials;
    return 'accessToken' in c
      ? { Authorization: `Bearer ${c.accessToken}` }
      : { 'X-API-ID': c.apiId, 'X-API-TOKEN': c.apiToken };
  }

  private buildUrl(path: string, params?: Record<string, unknown>): string {
    const url = new URL(`/api/public/${path}`, this.baseUrl);
    if (params) {
      for (const [key, value] of Object.entries(params)) {
        if (value === undefined || value === null) continue;
        if (Array.isArray(value)) {
          for (const item of value) {
            url.searchParams.append(`${key}[]`, String(item));
          }
        } else {
          url.searchParams.set(key, String(value));
        }
      }
    }
    return url.toString();
  }

  private async request(
    method: string,
    path: string,
    opts?: { params?: Record<string, unknown>; body?: unknown },
  ): Promise<unknown> {
    const url = this.buildUrl(path, opts?.params);
    const account = await this.accountHeaders();
    const headers: Record<string, string> = {
      ...this.authHeaders(),
      ...account,
      Accept: 'application/json',
    };

    const init: RequestInit = { method, headers };

    if (opts?.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }

    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });

    return this.parseResponse(res, method, 'X-Helio-Account' in account);
  }

  /**
   * Notes the account Helio acted in. After a successful write with a browser sign-in, says
   * where it landed (once per command, text mode only); warns once if Helio ignored a chosen account.
   */
  private noteAccount(res: Response, method: string, sentAccount: boolean): void {
    if (!res.ok) return;
    const acting = actingAccountFromHeaders(res.headers);
    if (acting) this.lastAccount = acting;
    if (sentAccount && !acting) warnUnsupportedOnce();
    if (acting && method !== 'GET' && this.usesToken && !isJsonMode()) echoAccountOnce(acting);
  }

  private async parseResponse(res: Response, method = 'GET', sentAccount = false): Promise<unknown> {
    if (res.status === 401 && 'accessToken' in this.credentials) {
      throw new HelioApiError(401, { error: signInRejected(this.credentials) });
    }
    this.noteAccount(res, method, sentAccount);
    if (res.status === 204 || res.headers.get('content-length') === '0') {
      if (!res.ok) throw new HelioApiError(res.status, '');
      return {};
    }

    const contentType = res.headers.get('content-type') || '';
    const body = contentType.includes('application/json')
      ? await res.json()
      : await res.text();

    if (!res.ok) throw new HelioApiError(res.status, body);
    return body;
  }

  get(path: string, params?: Record<string, unknown>): Promise<unknown> {
    return this.request('GET', path, { params });
  }

  post(path: string, body?: unknown): Promise<unknown> {
    return this.request('POST', path, { body });
  }

  // Multipart upload — fetch sets the Content-Type boundary itself, so we
  // only send the auth headers. Longer timeout to accommodate large files.
  async postMultipart(path: string, form: FormData): Promise<unknown> {
    const account = await this.accountHeaders();
    const res = await fetch(this.buildUrl(path), {
      method: 'POST',
      headers: {
        ...this.authHeaders(),
        ...account,
        Accept: 'application/json',
      },
      body: form,
      signal: AbortSignal.timeout(120_000),
    });

    return this.parseResponse(res, 'POST', 'X-Helio-Account' in account);
  }

  put(path: string, body?: unknown): Promise<unknown> {
    return this.request('PUT', path, { body });
  }

  patch(path: string, body?: unknown): Promise<unknown> {
    return this.request('PATCH', path, { body });
  }

  delete(path: string): Promise<unknown> {
    return this.request('DELETE', path);
  }
}
