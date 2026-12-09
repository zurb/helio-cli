export interface FollowupInput {
  question?: string;
  required?: boolean;
  remove?: boolean;
  for_choices?: number[];
  [key: string]: unknown;
}

export interface HelioConfig {
  'api-id'?: string;
  'api-token'?: string;
  'base-url'?: string;
  /** From browser sign-in (`helio-cli auth login`): acts as the person who signed in. */
  'access-token'?: string;
  /** ISO time the access token stops working. */
  'token-expires-at'?: string;
  /** Email of the person who signed in, for `auth status`. */
  'signed-in-as'?: string;
  /** Account a browser sign-in works in, chosen with `helio-cli accounts use` or at login (ZURB-4813). */
  'account-id'?: string;
  /** That account's name, for messages. */
  'account-name'?: string;
}

/** Which account a browser sign-in should work in, and where that choice came from. */
export interface AccountChoice {
  /** An account id (ULID or number) or, from --account / HELIO_ACCOUNT, a name to look up. */
  ref: string;
  source: 'flag' | 'env' | 'config';
  /** Known name, when the choice was saved with one. */
  name?: string;
}

/** How a command authenticates: a browser sign-in token, or an account's API ID and token. */
export type Credentials =
  | { baseUrl: string; accessToken: string; fromEnv?: boolean; account?: AccountChoice }
  | { baseUrl: string; apiId: string; apiToken: string };

export interface GlobalOptions {
  output?: 'json' | 'text';
  apiId?: string;
  apiToken?: string;
  baseUrl?: string;
  /** --account: work in this account (name or id) for one command. */
  account?: string;
}

export class HelioApiError extends Error {
  constructor(
    public status: number,
    public body: unknown,
  ) {
    // Helio endpoints return {error: "..."}; some return {message: "..."}.
    const fromBody =
      typeof body === 'object' && body !== null
        ? ((body as Record<string, unknown>).error ?? (body as Record<string, unknown>).message)
        : body;
    const msg =
      typeof fromBody === 'string' && fromBody.trim() ? fromBody : `HTTP ${status}`;
    super(msg);
    this.name = 'HelioApiError';
  }
}
