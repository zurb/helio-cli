// Choosing the account a browser sign-in works in (ZURB-4813). Helio puts a Bearer token in the
// account the person last picked in the web app unless the request names one with
// X-Helio-Account; these helpers pick that account and report where requests landed.

/** One row of GET /api/public/accounts. */
export interface AccountRow {
  id: string;
  name: string;
  role?: string;
  current?: boolean;
}

/** The account a request acted in, from GET /accounts `current` or the X-Helio-Account-* headers. */
export interface ActingAccount {
  id: string;
  name: string;
  /** `all` for a Helio admin working as ZURB, who can reach every account. */
  access: 'all' | 'account';
}

export interface AccountsResponse {
  current?: ActingAccount;
  accounts?: AccountRow[];
}

/** ULIDs (Helio account uuids) and numeric ids are used as they are; anything else is a name. */
export function looksLikeAccountId(ref: string): boolean {
  return /^[0-9A-HJKMNP-TV-Z]{26}$/i.test(ref) || /^\d+$/.test(ref);
}

const describeRow = (a: AccountRow) => `${a.name} (${a.id})`;

/**
 * Picks the account a name means from GET /accounts?q=<name>: an exact, case-insensitive name
 * wins, else a single partial match. Anything else is an error that lists what matched.
 */
export function pickAccount(ref: string, accounts: AccountRow[]): AccountRow {
  const want = ref.trim().toLowerCase();
  const exact = accounts.filter(a => a.name.trim().toLowerCase() === want);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) {
    throw new Error(
      `More than one account is named "${ref}". Use its id instead:\n` + exact.map(a => `  ${describeRow(a)}`).join('\n'),
    );
  }
  const partial = accounts.filter(a => a.name.toLowerCase().includes(want));
  if (partial.length === 1) return partial[0];
  if (partial.length === 0) {
    throw new Error(`No account you can use matches "${ref}". Run \`helio-cli accounts list\` to see them.`);
  }
  throw new Error(
    `"${ref}" matches more than one account. Use the full name or the id:\n` +
      partial.map(a => `  ${describeRow(a)}`).join('\n'),
  );
}

/**
 * Whether an API error is Helio refusing the chosen account (403 Forbidden) or not finding it
 * (404 "No account found"), as opposed to rejecting the sign-in itself.
 */
export function isAccountRefusal(status: number, body: unknown): boolean {
  if (status !== 403 && status !== 404) return false;
  if (typeof body !== 'object' || body === null) return false;
  const { type, message } = body as Record<string, unknown>;
  if (typeof message !== 'string') return false;
  return (status === 403 && type === 'Forbidden') || (status === 404 && message.startsWith('No account found'));
}

/**
 * Whether GET /accounts failed because Helio has no such endpoint (it predates ZURB-4813). Helio
 * answers an unknown Public API path with 406; a 404 that isn't "No account found" means the same.
 */
export function isAccountsRouteMissing(status: number, body: unknown): boolean {
  if (status === 406) return true;
  return status === 404 && !isAccountRefusal(status, body);
}

/** Reads the X-Helio-Account-* headers Helio sends on every authenticated response. */
export function actingAccountFromHeaders(headers: Headers): ActingAccount | undefined {
  const id = headers.get('x-helio-account-id');
  if (!id) return undefined;
  const rawName = headers.get('x-helio-account-name') ?? '';
  let name = rawName;
  try {
    name = decodeURIComponent(rawName);
  } catch {
    /* keep the raw value if it isn't valid percent-encoding */
  }
  return { id, name: name || id, access: headers.get('x-helio-account-access') === 'all' ? 'all' : 'account' };
}

/** "Zazzle", or "ZURB (all accounts)" for a Helio admin working as ZURB. */
export function accountLabel(account: ActingAccount): string {
  return account.access === 'all' ? `${account.name} (all accounts)` : account.name;
}

// Notices printed at most once per process, however many requests a command makes.
const notices = { echoed: false, warnedUnsupported: false };

/** Writes `Account: <name>` to stderr once, after the first write a command makes. */
export function echoAccountOnce(account: ActingAccount): void {
  if (notices.echoed) return;
  notices.echoed = true;
  process.stderr.write(`Account: ${accountLabel(account)}\n`);
}

export const ACCOUNT_CHOICE_UNSUPPORTED =
  "This Helio doesn't support choosing an account yet, so the command ran in the account picked in " +
  'the Helio web app.';

/** Warns once when the CLI asked for an account and Helio's response shows it can't honor that. */
export function warnUnsupportedOnce(): void {
  if (notices.warnedUnsupported) return;
  notices.warnedUnsupported = true;
  process.stderr.write(`Warning: ${ACCOUNT_CHOICE_UNSUPPORTED}\n`);
}

/** For tests: forget which notices were printed. */
export function resetAccountNotices(): void {
  notices.echoed = false;
  notices.warnedUnsupported = false;
}
