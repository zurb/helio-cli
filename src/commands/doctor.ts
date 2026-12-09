import { existsSync } from 'node:fs';
import { Command } from 'commander';
import { CONFIG_FILE, findAccountChoice, findCredentials, isExpired, resolveBaseUrl } from '../config.js';
import { HelioApiError } from '../types.js';
import type { Credentials, GlobalOptions } from '../types.js';
import { ENV_TOKEN_REJECTED, HelioClient } from '../client.js';
import { isJsonMode, printJson, withErrorHandling } from '../output.js';
import { describeReport, reportAccount, type AccountReport } from './accounts.js';
import { isAccountRefusal } from '../accounts.js';
import {
  fetchLatestVersion,
  isNewerVersion,
  updateCheckDisabled,
  writeUpdateCache,
} from '../update-check.js';

export interface Check {
  name: string;
  status: 'pass' | 'fail' | 'warn';
  message: string;
}

export function buildVersionCheck(current: string, latest: string | null): Check {
  if (!latest) {
    return {
      name: 'CLI version',
      status: 'warn',
      message: `${current} (could not reach the npm registry to check for updates)`,
    };
  }
  if (isNewerVersion(latest, current)) {
    return {
      name: 'CLI version',
      status: 'warn',
      message: `${current} (${latest} available — run \`helio-cli update\`)`,
    };
  }
  return { name: 'CLI version', status: 'pass', message: `${current} (up to date)` };
}

/** The API connection check when `status` failed: rejected credentials (by HTTP status) or unreachable. */
export function buildConnectionFailure(err: unknown, tokenFromEnv: boolean): Check {
  // Helio refusing the chosen account (ZURB-4813) isn't a problem with the sign-in.
  if (err instanceof HelioApiError && isAccountRefusal(err.status, err.body)) {
    return { name: 'Account', status: 'fail', message: `can't be used: ${err.message}` };
  }
  if (err instanceof HelioApiError && (err.status === 401 || err.status === 403)) {
    return {
      name: 'API connection',
      status: 'fail',
      message: tokenFromEnv ? ENV_TOKEN_REJECTED : 'Credentials rejected by API',
    };
  }
  const msg = err instanceof Error ? err.message : String(err);
  return { name: 'API connection', status: 'fail', message: `Unreachable: ${msg}` };
}

/** The account check (ZURB-4813): where commands will work, and whether a chosen account is usable. */
export function buildAccountCheck(report: AccountReport): Check {
  if (report.state === 'error') return { name: 'Account', status: 'fail', message: describeReport(report) };
  if (report.state === 'unsupported' && report.source !== 'api_key' && report.source !== 'web_app') {
    return { name: 'Account', status: 'warn', message: describeReport(report) };
  }
  return { name: 'Account', status: 'pass', message: describeReport(report) };
}

export function registerDoctorCommand(program: Command, currentVersion: string): void {
  program
    .command('doctor')
    .description('Diagnose configuration and connectivity issues')
    .action(withErrorHandling(async () => {
      const checks: Check[] = [];

      // 1. Config file exists
      const configPath = CONFIG_FILE;
      if (existsSync(configPath)) {
        checks.push({ name: 'Config file', status: 'pass', message: configPath });
      } else {
        checks.push({
          name: 'Config file',
          status: 'warn',
          message: `Not found at ${configPath}. Run \`helio-cli auth login\` to create it.`,
        });
      }

      // 2. Credentials: a browser sign-in, or an account's API keys.
      const globalOpts = program.opts<GlobalOptions>();
      const found = findCredentials(globalOpts);
      const baseUrl = resolveBaseUrl(globalOpts);
      let creds: Credentials | null = null;
      if (found.kind === 'token') {
        const who = found.email ? ` as ${found.email}` : '';
        const until = found.expiresAt ? new Date(found.expiresAt).toLocaleDateString() : null;
        if (isExpired(found.expiresAt)) {
          checks.push({
            name: 'Sign-in',
            status: 'fail',
            message: `Browser sign-in${who} expired on ${until}. Run \`helio-cli auth login\`.`,
          });
        } else {
          const soon = found.expiresAt && Date.parse(found.expiresAt) - Date.now() < 3 * 86_400_000;
          checks.push({
            name: 'Sign-in',
            status: soon ? 'warn' : 'pass',
            message: `Browser sign-in${who}${found.from === 'env' ? ' (HELIO_ACCESS_TOKEN)' : ''}${until ? `, until ${until}` : ''}`,
          });
          const account = findAccountChoice(globalOpts);
          creds = { baseUrl, accessToken: found.accessToken, fromEnv: found.from === 'env', ...(account ? { account } : {}) };
        }
      } else if (found.kind === 'keys') {
        checks.push({ name: 'API ID', status: 'pass', message: found.apiId });
        checks.push({ name: 'API Token', status: 'pass', message: '********' });
        creds = { baseUrl, apiId: found.apiId, apiToken: found.apiToken };
      } else {
        checks.push({
          name: 'Sign-in',
          status: 'fail',
          message: 'Not signed in. Run `helio-cli auth login` (or set HELIO_API_ID and HELIO_API_TOKEN).',
        });
      }

      // 3. Base URL
      checks.push({ name: 'Base URL', status: 'pass', message: baseUrl });

      // 4. API reachable + credentials valid
      if (creds) {
        const client = new HelioClient(creds);
        try {
          await client.get('status');
          checks.push({ name: 'API connection', status: 'pass', message: 'Authenticated successfully' });
          checks.push(buildAccountCheck(await reportAccount(client, creds)));
        } catch (err) {
          checks.push(buildConnectionFailure(err, 'fromEnv' in creds && Boolean(creds.fromEnv)));
        }
      } else {
        checks.push({ name: 'API connection', status: 'fail', message: 'Skipped (missing credentials)' });
      }

      // 6. Node version
      const nodeVersion = process.version;
      const major = parseInt(nodeVersion.slice(1), 10);
      if (major >= 22) {
        checks.push({ name: 'Node.js', status: 'pass', message: nodeVersion });
      } else if (major >= 18) {
        checks.push({ name: 'Node.js', status: 'warn', message: `${nodeVersion} (22+ recommended)` });
      } else {
        checks.push({ name: 'Node.js', status: 'fail', message: `${nodeVersion} (22+ required)` });
      }

      // 7. CLI version freshness
      if (updateCheckDisabled()) {
        checks.push({
          name: 'CLI version',
          status: 'pass',
          message: `${currentVersion} (update check disabled)`,
        });
      } else {
        const latest = await fetchLatestVersion();
        // Refresh the cache so the passive stderr notice agrees with what doctor reported.
        if (latest) writeUpdateCache({ lastCheckedAt: Date.now(), latestVersion: latest });
        checks.push(buildVersionCheck(currentVersion, latest));
      }

      // Output
      const hasFail = checks.some(c => c.status === 'fail');

      if (isJsonMode()) {
        printJson({ checks, ok: !hasFail });
      } else {
        const icons = { pass: '\x1b[32m✓\x1b[0m', fail: '\x1b[31m✗\x1b[0m', warn: '\x1b[33m!\x1b[0m' };
        for (const check of checks) {
          console.log(`  ${icons[check.status]} ${check.name}: ${check.message}`);
        }
        console.log();
        if (hasFail) {
          console.log('Some checks failed. See above for details.');
        } else {
          console.log('All checks passed.');
        }
      }

      if (hasFail) process.exit(1);
    }));
}
