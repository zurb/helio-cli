import { Command } from 'commander';
import { ACCOUNT_KEYS, readConfig, resolveCredentials, writeConfig } from '../config.js';
import { ACCOUNTS_UNSUPPORTED, HelioClient } from '../client.js';
import { accountLabel, isAccountsRouteMissing, looksLikeAccountId, pickAccount } from '../accounts.js';
import type { AccountsResponse, ActingAccount } from '../accounts.js';
import { HelioApiError } from '../types.js';
import { isJsonMode, printJson, printTable, withErrorHandling } from '../output.js';
import type { Credentials, GlobalOptions } from '../types.js';

/** Where the account a command works in comes from (ZURB-4813). */
export type AccountSource = 'flag' | 'env' | 'config' | 'web_app' | 'api_key';

export const SOURCE_TEXT: Record<AccountSource, string> = {
  flag: 'from --account',
  env: 'from HELIO_ACCOUNT',
  config: 'chosen with `helio-cli accounts use`',
  web_app: 'following the account picked in the Helio web app',
  api_key: "the API key's own account",
};

export const NEEDS_BROWSER_SIGN_IN =
  'Choosing an account needs a browser sign-in. Run `helio-cli auth login`. API keys always work in their own account.';

export function accountSource(creds: Credentials): AccountSource {
  if (!('accessToken' in creds)) return 'api_key';
  return creds.account?.source ?? 'web_app';
}

/** GET /accounts isn't there (406, or a 404 that isn't "no such account"): Helio predates ZURB-4813. */
export function accountsUnsupported(err: unknown): boolean {
  return err instanceof HelioApiError && isAccountsRouteMissing(err.status, err.body);
}

export type AccountReport =
  | { state: 'ok'; account: ActingAccount; source: AccountSource }
  | { state: 'unsupported'; source: AccountSource }
  | { state: 'error'; source: AccountSource; message: string };

/** Asks Helio which account the next command will work in, without throwing. */
export async function reportAccount(client: HelioClient, creds: Credentials): Promise<AccountReport> {
  const source = accountSource(creds);
  try {
    const body = (await client.get('accounts')) as AccountsResponse;
    const account = body.current ?? client.lastAccount;
    return account ? { state: 'ok', account, source } : { state: 'unsupported', source };
  } catch (err) {
    if (accountsUnsupported(err)) return { state: 'unsupported', source };
    return { state: 'error', source, message: (err as Error).message };
  }
}

/** "Zazzle (chosen with `helio-cli accounts use`)", for status lines. */
export function describeReport(report: AccountReport): string {
  if (report.state === 'ok') return `${accountLabel(report.account)} (${SOURCE_TEXT[report.source]})`;
  if (report.state === 'unsupported') {
    return report.source === 'api_key'
      ? SOURCE_TEXT.api_key
      : "the account picked in the Helio web app (this Helio doesn't support choosing an account yet)";
  }
  return `can't be used: ${report.message}`;
}

/** JSON form of a report for `auth status`, `accounts current` and `doctor --output json`. */
export function reportJson(report: AccountReport): Record<string, unknown> {
  return {
    account: report.state === 'ok' ? report.account : null,
    account_source: report.source,
    ...(report.state === 'unsupported' ? { account_choice_supported: false } : {}),
    ...(report.state === 'error' ? { account_error: report.message } : {}),
  };
}

/** The signed-in token's credentials with no account chosen, for looking accounts up. */
function tokenCredentials(program: Command): Credentials & { accessToken: string } {
  const creds = resolveCredentials(program.opts<GlobalOptions>());
  if (!('accessToken' in creds)) throw new Error(NEEDS_BROWSER_SIGN_IN);
  const bare = { ...creds };
  delete bare.account;
  return bare;
}

/** Saves the account later commands work in. */
export function saveAccount(account: { id: string; name: string }): void {
  const config = readConfig();
  config['account-id'] = account.id;
  config['account-name'] = account.name;
  writeConfig(config);
}

function overrideNote(): string | null {
  return process.env.HELIO_ACCOUNT?.trim()
    ? 'Note: HELIO_ACCOUNT is set, and it wins over the saved account until you unset it.'
    : null;
}

export function registerAccountsCommand(program: Command): void {
  const cmd = program
    .command('accounts')
    .description('List the accounts you can work in, and choose the one commands use');

  cmd
    .command('list')
    .description('List the accounts this sign-in can work in (* marks the one commands use now)')
    .option('--search <text>', 'Only accounts whose name contains this (Helio admins search every account)')
    .action(
      withErrorHandling(async (cmdOpts: { search?: string }) => {
        const creds = resolveCredentials(program.opts<GlobalOptions>());
        const client = new HelioClient(creds);
        let body: AccountsResponse;
        try {
          body = (await client.get('accounts', { q: cmdOpts.search })) as AccountsResponse;
        } catch (err) {
          if (accountsUnsupported(err)) throw new Error(ACCOUNTS_UNSUPPORTED);
          throw err;
        }
        if (isJsonMode()) {
          printJson(body);
          return;
        }
        const rows = (body.accounts ?? []).map(a => ({
          name: `${a.current ? '*' : ' '} ${a.name}`,
          id: a.id,
          role: a.role ?? '',
        }));
        printTable(rows, ['name', 'id', 'role']);
        if (body.current) {
          console.log();
          console.log(`Working in ${accountLabel(body.current)} (${SOURCE_TEXT[accountSource(creds)]}).`);
          if ('accessToken' in creds) console.log('Change it with `helio-cli accounts use <name or id>`.');
        }
      }),
    );

  cmd
    .command('use <account>')
    .description('Work in this account (name or id) from now on, whatever the Helio web app has picked')
    .action(
      withErrorHandling(async (ref: string) => {
        const bare = tokenCredentials(program);
        const client = new HelioClient(bare);
        let id = ref.trim();
        try {
          if (!looksLikeAccountId(id)) {
            const found = (await client.get('accounts', { q: id })) as AccountsResponse;
            id = pickAccount(ref, found.accounts ?? []).id;
          }
          // Ask Helio to work in it, so a refused or unknown account fails here, not on the next command.
          const check = new HelioClient({ ...bare, account: { ref: id, source: 'config' } });
          const body = (await check.get('accounts')) as AccountsResponse;
          const current = body.current;
          if (!current) throw new Error(ACCOUNTS_UNSUPPORTED);
          if (!/^\d+$/.test(id) && current.id.toLowerCase() !== id.toLowerCase()) {
            throw new Error(`Helio didn't switch to account ${id}; it answered for ${current.name} (${current.id}).`);
          }
          saveAccount(current);
          if (isJsonMode()) {
            printJson({ account: current, saved: true });
          } else {
            console.log(`Working in ${accountLabel(current)}.`);
            const note = overrideNote();
            if (note) console.log(note);
          }
        } catch (err) {
          if (accountsUnsupported(err)) throw new Error(ACCOUNTS_UNSUPPORTED);
          throw err;
        }
      }),
    );

  cmd
    .command('current')
    .description('Show the account the next command will work in, and why')
    .action(
      withErrorHandling(async () => {
        const creds = resolveCredentials(program.opts<GlobalOptions>());
        const report = await reportAccount(new HelioClient(creds), creds);
        if (isJsonMode()) {
          printJson(reportJson(report));
          return;
        }
        if (report.state === 'error') throw new Error(report.message);
        console.log(`Working in ${describeReport(report)}.`);
      }),
    );

  cmd
    .command('clear')
    .description('Forget the saved account and go back to the one picked in the Helio web app')
    .action(
      withErrorHandling(async () => {
        const config = readConfig();
        const had = config['account-id'] ? { id: config['account-id'], name: config['account-name'] ?? null } : null;
        for (const key of ACCOUNT_KEYS) delete config[key];
        writeConfig(config);
        if (isJsonMode()) {
          printJson({ cleared: Boolean(had), previous: had });
          return;
        }
        console.log(
          had
            ? `Forgot ${had.name ?? had.id}. Commands now work in the account picked in the Helio web app.`
            : 'No account was saved. Commands work in the account picked in the Helio web app.',
        );
        const note = overrideNote();
        if (note) console.log(note);
      }),
    );
}
