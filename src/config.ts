import { readFileSync, writeFileSync, mkdirSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import type { Credentials, HelioConfig } from './types.js';

export const CONFIG_DIR = join(homedir(), '.helio-cli');
export const CONFIG_FILE = join(CONFIG_DIR, 'config.json');

export function readConfig(): HelioConfig {
  try {
    return JSON.parse(readFileSync(CONFIG_FILE, 'utf-8'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return {};
    }
    throw err;
  }
}

export function writeConfig(config: HelioConfig): void {
  mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  try { chmodSync(CONFIG_DIR, 0o700); } catch { /* may fail on some platforms */ }
  writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2) + '\n', {
    mode: 0o600,
  });
  chmodSync(CONFIG_FILE, 0o600);
}

export function getConfigValue(key: string): string | undefined {
  const config = readConfig();
  return config[key as keyof HelioConfig];
}

export function setConfigValue(key: string, value: string): void {
  const config = readConfig();
  config[key as keyof HelioConfig] = value;
  writeConfig(config);
}

const VALID_KEYS: (keyof HelioConfig)[] = ['api-id', 'api-token', 'base-url'];

export function isValidConfigKey(key: string): key is keyof HelioConfig {
  return VALID_KEYS.includes(key as keyof HelioConfig);
}

export function validConfigKeys(): string[] {
  return [...VALID_KEYS];
}

export const DEFAULT_BASE_URL = 'https://my.helio.app';

export const NOT_SIGNED_IN =
  'Not signed in to Helio. Run `helio-cli auth login` to sign in through your browser,\n' +
  'or use an account\'s API keys:\n' +
  '  helio-cli auth login --api-keys\n' +
  'Or use env vars HELIO_API_ID and HELIO_API_TOKEN.';

export function resolveBaseUrl(opts: { baseUrl?: string } = {}): string {
  return opts.baseUrl || process.env.HELIO_BASE_URL || getConfigValue('base-url') || DEFAULT_BASE_URL;
}

/** Whether an ISO expiry time has passed. A missing or unreadable one hasn't. */
export function isExpired(expiresAt: string | undefined, now = Date.now()): boolean {
  if (!expiresAt) return false;
  const t = Date.parse(expiresAt);
  return Number.isFinite(t) && t <= now;
}

/** Where the credentials a command will use come from, without checking them against Helio. */
export type CredentialSource =
  | { kind: 'token'; from: 'env' | 'config'; accessToken: string; expiresAt?: string; email?: string }
  | { kind: 'keys'; from: 'flags' | 'env' | 'config'; apiId: string; apiToken: string }
  | { kind: 'none' };

/**
 * Picks credentials in this order: --api-id / --api-token flags, then HELIO_ACCESS_TOKEN, then
 * HELIO_API_ID / HELIO_API_TOKEN, then what `helio-cli auth login` saved (a browser sign-in or
 * API keys; it saves one or the other).
 */
export function findCredentials(opts: { apiId?: string; apiToken?: string } = {}): CredentialSource {
  const flagKeys = Boolean(opts.apiId || opts.apiToken);
  const envKeys = Boolean(process.env.HELIO_API_ID || process.env.HELIO_API_TOKEN);
  const config = readConfig();

  if (!flagKeys && process.env.HELIO_ACCESS_TOKEN) {
    return { kind: 'token', from: 'env', accessToken: process.env.HELIO_ACCESS_TOKEN };
  }
  if (!flagKeys && !envKeys && config['access-token']) {
    return {
      kind: 'token',
      from: 'config',
      accessToken: config['access-token'],
      expiresAt: config['token-expires-at'],
      email: config['signed-in-as'],
    };
  }

  const apiId = opts.apiId || process.env.HELIO_API_ID || config['api-id'];
  const apiToken = opts.apiToken || process.env.HELIO_API_TOKEN || config['api-token'];
  if (!apiId || !apiToken) return { kind: 'none' };
  return { kind: 'keys', from: flagKeys ? 'flags' : envKeys ? 'env' : 'config', apiId, apiToken };
}

export function resolveCredentials(opts: {
  apiId?: string;
  apiToken?: string;
  baseUrl?: string;
}): Credentials {
  const baseUrl = resolveBaseUrl(opts);
  const found = findCredentials(opts);

  if (found.kind === 'token') {
    if (isExpired(found.expiresAt)) {
      throw new Error(
        `Your Helio sign-in expired on ${new Date(found.expiresAt!).toLocaleDateString()}. ` +
          'Run `helio-cli auth login` to sign in again.',
      );
    }
    return found.from === 'env'
      ? { baseUrl, accessToken: found.accessToken, fromEnv: true }
      : { baseUrl, accessToken: found.accessToken };
  }
  if (found.kind === 'keys') return { baseUrl, apiId: found.apiId, apiToken: found.apiToken };
  throw new Error(NOT_SIGNED_IN);
}
