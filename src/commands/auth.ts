import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { Command } from 'commander';
import { ACCOUNT_KEYS, readConfig, writeConfig, findAccountChoice, findCredentials, isExpired, resolveBaseUrl as baseUrlFrom } from '../config.js';
import { HelioClient, signInRejected } from '../client.js';
import { browserLogin, revokeToken, signedInUser } from '../login.js';
import { HelioApiError } from '../types.js';
import { accountLabel, isAccountRefusal } from '../accounts.js';
import type { AccountRow, AccountsResponse } from '../accounts.js';
import { accountsUnsupported, describeReport, reportAccount, reportJson, saveAccount } from './accounts.js';
import { isJsonMode, printJson, withErrorHandling } from '../output.js';
import type { Credentials, GlobalOptions, HelioConfig } from '../types.js';

function resolveBaseUrl(program: Command): string {
  return baseUrlFrom(program.opts<GlobalOptions>());
}

/** Progress lines go to stderr in JSON mode, so stdout stays one JSON document. */
const say = (s: string) => (isJsonMode() ? process.stderr.write(s + '\n') : console.log(s));

const formatDate = (iso?: string) => (iso ? new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' }) : 'unknown');

// The saved account (ZURB-4813) belongs to the browser sign-in, so it goes when the sign-in does.
const SIGN_IN_KEYS: (keyof HelioConfig)[] = ['access-token', 'token-expires-at', 'signed-in-as', ...ACCOUNT_KEYS];
const API_KEY_KEYS: (keyof HelioConfig)[] = ['api-id', 'api-token'];

/** Saves one kind of credentials and drops the other, so the config never holds both. */
function saveCredentials(values: Partial<HelioConfig>, drop: (keyof HelioConfig)[]): void {
  const config = readConfig();
  for (const key of drop) delete config[key];
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete config[key as keyof HelioConfig];
    else config[key as keyof HelioConfig] = value;
  }
  writeConfig(config);
}

async function readSecret(prompt: string): Promise<string> {
  process.stdout.write(prompt);
  const { stdin } = process;

  // Non-TTY: read from piped stdin without raw mode
  if (!stdin.isTTY) {
    return new Promise(resolve => {
      let data = '';
      stdin.setEncoding('utf8');
      stdin.on('data', chunk => { data += chunk; });
      stdin.on('end', () => resolve(data.trim()));
      stdin.resume();
    });
  }

  // TTY: read character-by-character with echo suppressed
  return new Promise(resolve => {
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let input = '';
    const onData = (char: string) => {
      switch (char) {
        case '\n':
        case '\r':
        case '\u0004':
          stdin.setRawMode(wasRaw ?? false);
          stdin.pause();
          stdin.removeListener('data', onData);
          process.stdout.write('\n');
          resolve(input);
          break;
        case '\u0003':
          stdin.setRawMode(wasRaw ?? false);
          process.exit(130);
          break;
        case '\u007F':
        case '\b':
          input = input.slice(0, -1);
          break;
        default:
          input += char;
          break;
      }
    };
    stdin.on('data', onData);
  });
}

export function registerAuthCommand(program: Command): void {
  const cmd = program.command('auth').description('Sign in to Helio, check or remove the sign-in');

  cmd
    .command('login')
    .description('Sign in to Helio through your browser (or save API keys with --api-keys)')
    .option('--api-keys', "Paste an account's API ID and token instead of signing in through the browser")
    .option('--api-id <id>', 'API ID to save (implies --api-keys)')
    .option('--api-token <token>', 'API token to save (implies --api-keys)')
    .action(
      withErrorHandling(async (cmdOpts) => {
        const baseUrl = resolveBaseUrl(program);
        // helio-cli also takes --api-id / --api-token at the top level, and Commander hands them to the
        // top level wherever they appear, so `auth login --api-id X` arrives there. Read both.
        const globalOpts = program.opts<GlobalOptions>();
        const keys = { apiId: cmdOpts.apiId ?? globalOpts.apiId, apiToken: cmdOpts.apiToken ?? globalOpts.apiToken };
        if (cmdOpts.apiKeys || keys.apiId || keys.apiToken) {
          await loginWithApiKeys(baseUrl, keys);
        } else {
          await loginWithBrowser(baseUrl);
        }
      }),
    );

  cmd
    .command('status')
    .description('Check who the CLI is signed in as, and that Helio accepts it')
    .action(
      withErrorHandling(async () => {
        const opts = program.opts<GlobalOptions>();
        const baseUrl = resolveBaseUrl(program);
        const found = findCredentials(opts);

        if (found.kind === 'none') {
          if (isJsonMode()) {
            printJson({ authenticated: false, reason: 'no credentials configured' });
          } else {
            console.log('Not signed in. Run `helio-cli auth login` to sign in through your browser.');
          }
          return;
        }

        const method = found.kind === 'token' ? 'browser' : 'api_keys';
        const who =
          found.kind === 'token'
            ? { method, email: found.email ?? null, expires_at: found.expiresAt ?? null, source: found.from }
            : { method, api_id: found.apiId, source: found.from };
        const label =
          found.kind === 'token'
            ? `Signed in through the browser${found.email ? ` as ${found.email}` : ''}`
            : `Using API keys (${found.apiId})`;

        if (found.kind === 'token' && isExpired(found.expiresAt)) {
          const reason = 'sign-in expired';
          if (isJsonMode()) {
            printJson({ authenticated: false, ...who, reason });
          } else {
            console.log(`${label}, but it expired on ${formatDate(found.expiresAt)}.`);
            console.log('Run `helio-cli auth login` to sign in again.');
          }
          return;
        }

        const account = found.kind === 'token' ? findAccountChoice(opts) : undefined;
        const creds: Credentials =
          found.kind === 'token'
            ? { baseUrl, accessToken: found.accessToken, fromEnv: found.from === 'env', ...(account ? { account } : {}) }
            : { baseUrl, apiId: found.apiId, apiToken: found.apiToken };
        const client = new HelioClient(creds);
        try {
          await client.get('status');
          const report = await reportAccount(client, creds);
          if (isJsonMode()) {
            printJson({ authenticated: true, ...who, base_url: baseUrl, ...reportJson(report) });
          } else {
            console.log(label);
            if (found.kind === 'token' && found.expiresAt) {
              console.log(`Sign-in lasts until: ${formatDate(found.expiresAt)}`);
            }
            console.log(`Account: ${describeReport(report)}`);
            console.log(`API endpoint: ${baseUrl}`);
          }
        } catch (err) {
          if (err instanceof HelioApiError && isAccountRefusal(err.status, err.body)) {
            if (isJsonMode()) {
              printJson({ authenticated: true, ...who, base_url: baseUrl, account: null, account_error: err.message });
            } else {
              console.log(label);
              console.log(`Account: can't be used: ${err.message}`);
              console.log('Pick another with `helio-cli accounts use <name or id>`, or `helio-cli accounts clear`.');
            }
            return;
          }
          const isAuthError =
            err instanceof HelioApiError && (err.status === 401 || err.status === 403);
          const reason = isAuthError ? 'credentials rejected by API' : `API unreachable: ${(err as Error).message}`;
          if (isJsonMode()) {
            printJson({ authenticated: false, ...who, reason });
          } else if (isAuthError) {
            console.log(`${label}, but Helio rejected it.`);
            console.log(
              found.kind === 'token' ? signInRejected(creds) : 'Run `helio-cli auth login` to sign in again.',
            );
          } else {
            console.log(`${label}, but the API is unreachable.`);
            console.log(`Error: ${(err as Error).message}`);
          }
        }
      }),
    );

  cmd
    .command('logout')
    .description('Sign out: revoke the browser sign-in and remove saved credentials')
    .action(
      withErrorHandling(async () => {
        const config = readConfig();
        const token = config['access-token'];
        const revoked = token ? await revokeToken(resolveBaseUrl(program), token) : false;
        for (const key of [...SIGN_IN_KEYS, ...API_KEY_KEYS]) delete config[key];
        writeConfig(config);

        if (isJsonMode()) {
          printJson({ status: 'logged out', revoked });
        } else {
          console.log(token && !revoked ? "Signed out here, but Helio couldn't be reached to revoke the sign-in." : 'Signed out.');
        }
      }),
    );
}

async function loginWithBrowser(baseUrl: string): Promise<void> {
  const result = await browserLogin(baseUrl, { log: say });

  // Check the token works on the Public API before saving it, like the API-key path does.
  await new HelioClient({ baseUrl, accessToken: result.accessToken }).get('status');
  const user = await signedInUser(baseUrl, result.accessToken);

  const previous = readConfig()['access-token'];
  saveCredentials(
    { 'access-token': result.accessToken, 'token-expires-at': result.expiresAt, 'signed-in-as': user.email },
    API_KEY_KEYS,
  );
  // Signing in again replaces the old token; don't leave it working.
  if (previous && previous !== result.accessToken) await revokeToken(baseUrl, previous);

  if (!isJsonMode()) {
    console.log(`Signed in to Helio${user.email ? ` as ${user.email}` : ''}.`);
    if (result.expiresAt) console.log(`Your sign-in lasts until ${formatDate(result.expiresAt)}.`);
  }
  const account = await chooseAccountAfterLogin(baseUrl, result.accessToken);

  if (isJsonMode()) {
    printJson({
      status: 'authenticated',
      method: 'browser',
      email: user.email ?? null,
      expires_at: result.expiresAt ?? null,
      account,
    });
  } else if (account) {
    console.log(`Working in ${account.name}. Change it with \`helio-cli accounts use <name or id>\`.`);
  }
}

/** Accounts from GET /accounts, asking to work in the saved account first if there is one. */
async function accountsForLogin(baseUrl: string, accessToken: string): Promise<AccountsResponse | null> {
  const saved = readConfig()['account-id'];
  const attempt = (withSaved: boolean) =>
    new HelioClient({
      baseUrl,
      accessToken,
      ...(withSaved && saved ? { account: { ref: saved, source: 'config' as const } } : {}),
    }).get('accounts') as Promise<AccountsResponse>;
  try {
    return await attempt(true);
  } catch (err) {
    if (accountsUnsupported(err)) return null;
    // The saved account can't be used any more: start from the web app's account.
    if (saved && err instanceof HelioApiError && (err.status === 403 || err.status === 404)) {
      try {
        return await attempt(false);
      } catch {
        return null;
      }
    }
    return null;
  }
}

/**
 * After a browser sign-in, picks the account later commands work in (ZURB-4813): asks when there's
 * more than one and a person is at the terminal, otherwise keeps the saved account or the web
 * app's. Skips quietly when Helio can't list accounts, so signing in never fails over this.
 */
async function chooseAccountAfterLogin(baseUrl: string, accessToken: string): Promise<{ id: string; name: string } | null> {
  const body = await accountsForLogin(baseUrl, accessToken);
  const current = body?.current;
  if (!current) return null;
  const accounts: AccountRow[] = body.accounts ?? [];

  let chosen: { id: string; name: string } = current;
  if (accounts.length > 1 && stdin.isTTY && stdout.isTTY && !isJsonMode()) {
    console.log('\nYou can work in these accounts:');
    accounts.forEach((a, i) => console.log(`  ${String(i + 1).padStart(2)}. ${a.name}${a.id === current.id ? '  (current)' : ''}`));
    const rl = createInterface({ input: stdin, output: stdout });
    try {
      const answer = (await rl.question(`Work in which account? Enter keeps ${accountLabel(current)}: `)).trim();
      const n = Number.parseInt(answer, 10);
      if (answer && Number.isInteger(n) && n >= 1 && n <= accounts.length) chosen = accounts[n - 1];
    } finally {
      rl.close();
    }
  }
  saveAccount(chosen);
  return { id: chosen.id, name: chosen.name };
}

async function loginWithApiKeys(baseUrl: string, cmdOpts: { apiId?: string; apiToken?: string }): Promise<void> {
  let apiId: string = cmdOpts.apiId || '';
  let apiToken: string = cmdOpts.apiToken || '';

  if (!apiId || !apiToken) {
    const credentialUrl = `${baseUrl}/account/organization`;
    console.log('\nGet your API credentials from:');
    console.log(`  \x1b[4m${credentialUrl}\x1b[0m`);
    console.log('  (scroll down to the API section)\n');

    const rl = createInterface({ input: stdin, output: stdout });
    try {
      if (!apiId) {
        apiId = (await rl.question('API ID: ')).trim();
      }
    } finally {
      rl.close();
    }
    if (!apiToken) {
      apiToken = (await readSecret('API Token: ')).trim();
    }
  }

  if (!apiId || !apiToken) {
    throw new Error('Both API ID and API Token are required.');
  }

  // Validate credentials against the API
  const client = new HelioClient({ baseUrl, apiId, apiToken });

  if (!isJsonMode()) {
    process.stdout.write('Verifying credentials... ');
  }

  await client.get('status');

  // Credentials valid: save them, and retire a browser sign-in so it isn't left working.
  const previous = readConfig()['access-token'];
  saveCredentials({ 'api-id': apiId, 'api-token': apiToken }, SIGN_IN_KEYS);
  if (previous) await revokeToken(baseUrl, previous);

  if (isJsonMode()) {
    printJson({ status: 'authenticated', method: 'api_keys', api_id: apiId });
  } else {
    console.log('ok');
    console.log(`Credentials saved. You're authenticated as ${apiId}.`);
  }
}
