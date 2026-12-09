import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Point ~/.helio-cli at a throwaway folder before config.ts reads homedir().
const home = vi.hoisted(() => ({ dir: '' }));
vi.mock('node:os', async (importOriginal) => {
  const os = await importOriginal<typeof import('node:os')>();
  return { ...os, homedir: () => home.dir };
});
home.dir = mkdtempSync(join(tmpdir(), 'helio-cli-config-'));

const { findAccountChoice, findCredentials, isExpired, resolveCredentials, writeConfig, NOT_SIGNED_IN, ACCOUNT_NEEDS_SIGN_IN } =
  await import('./config.js');

const ENV = ['HELIO_ACCESS_TOKEN', 'HELIO_API_ID', 'HELIO_API_TOKEN', 'HELIO_BASE_URL'] as const;
const future = new Date(Date.now() + 86_400_000).toISOString();
const past = new Date(Date.now() - 86_400_000).toISOString();

beforeEach(() => {
  for (const k of ENV) delete process.env[k];
  writeConfig({});
});

afterAll(() => {
  rmSync(home.dir, { recursive: true, force: true });
});

describe('findCredentials / resolveCredentials', () => {
  it('uses the saved browser sign-in', () => {
    writeConfig({ 'access-token': 'tok', 'token-expires-at': future, 'signed-in-as': 'robin@example.com' });
    expect(findCredentials()).toMatchObject({ kind: 'token', from: 'config', email: 'robin@example.com' });
    expect(resolveCredentials({})).toEqual({ baseUrl: 'https://my.helio.app', accessToken: 'tok' });
  });

  it('uses saved API keys when there is no sign-in', () => {
    writeConfig({ 'api-id': 'id', 'api-token': 'key' });
    expect(resolveCredentials({})).toEqual({ baseUrl: 'https://my.helio.app', apiId: 'id', apiToken: 'key' });
  });

  it('refuses an expired sign-in and says how to fix it', () => {
    writeConfig({ 'access-token': 'tok', 'token-expires-at': past });
    expect(() => resolveCredentials({})).toThrow(/sign-in expired on .*helio-cli auth login/);
  });

  it('prefers --api-id / --api-token over a saved sign-in', () => {
    writeConfig({ 'access-token': 'tok', 'token-expires-at': future });
    expect(resolveCredentials({ apiId: 'flag-id', apiToken: 'flag-key' })).toMatchObject({ apiId: 'flag-id', apiToken: 'flag-key' });
  });

  it('prefers HELIO_ACCESS_TOKEN over env API keys and the config', () => {
    process.env.HELIO_ACCESS_TOKEN = 'env-tok';
    process.env.HELIO_API_ID = 'env-id';
    process.env.HELIO_API_TOKEN = 'env-key';
    writeConfig({ 'access-token': 'tok', 'token-expires-at': future });
    expect(findCredentials()).toMatchObject({ kind: 'token', from: 'env', accessToken: 'env-tok' });
    expect(resolveCredentials({})).toEqual({ baseUrl: 'https://my.helio.app', accessToken: 'env-tok', fromEnv: true });
  });

  it('prefers env API keys over a saved sign-in, as CI expects', () => {
    process.env.HELIO_API_ID = 'env-id';
    process.env.HELIO_API_TOKEN = 'env-key';
    writeConfig({ 'access-token': 'tok', 'token-expires-at': future });
    expect(findCredentials()).toMatchObject({ kind: 'keys', from: 'env', apiId: 'env-id' });
  });

  it('honours --base-url and HELIO_BASE_URL for either kind', () => {
    writeConfig({ 'access-token': 'tok', 'base-url': 'http://saved' });
    expect(resolveCredentials({}).baseUrl).toBe('http://saved');
    process.env.HELIO_BASE_URL = 'http://env';
    expect(resolveCredentials({}).baseUrl).toBe('http://env');
    expect(resolveCredentials({ baseUrl: 'http://flag' }).baseUrl).toBe('http://flag');
  });

  it('points at auth login when nothing is set', () => {
    expect(findCredentials()).toEqual({ kind: 'none' });
    expect(() => resolveCredentials({})).toThrow(NOT_SIGNED_IN);
  });
});

describe('isExpired', () => {
  it('treats a missing or unreadable time as not expired', () => {
    expect(isExpired(undefined)).toBe(false);
    expect(isExpired('soon')).toBe(false);
    expect(isExpired(past)).toBe(true);
    expect(isExpired(future)).toBe(false);
  });
});

describe('findAccountChoice / the account a browser sign-in works in (ZURB-4813)', () => {
  beforeEach(() => {
    delete process.env.HELIO_ACCOUNT;
  });

  it('follows the web app when nothing is chosen', () => {
    writeConfig({ 'access-token': 'tok' });
    expect(findAccountChoice({})).toBeUndefined();
    expect(resolveCredentials({})).toEqual({ baseUrl: 'https://my.helio.app', accessToken: 'tok' });
  });

  it('uses the saved account, with its name', () => {
    writeConfig({ 'access-token': 'tok', 'account-id': '01ZAZZLE', 'account-name': 'Zazzle' });
    expect(resolveCredentials({})).toEqual({
      baseUrl: 'https://my.helio.app',
      accessToken: 'tok',
      account: { ref: '01ZAZZLE', source: 'config', name: 'Zazzle' },
    });
  });

  it('lets HELIO_ACCOUNT beat the saved account, and --account beat both', () => {
    writeConfig({ 'access-token': 'tok', 'account-id': '01ZAZZLE', 'account-name': 'Zazzle' });
    process.env.HELIO_ACCOUNT = 'Informatica';
    expect(findAccountChoice({})).toEqual({ ref: 'Informatica', source: 'env' });
    expect(findAccountChoice({ account: ' ZURB ' })).toEqual({ ref: 'ZURB', source: 'flag' });
  });

  it('applies to a token in HELIO_ACCESS_TOKEN too, which is what `zurb helio` passes', () => {
    process.env.HELIO_ACCESS_TOKEN = 'env-tok';
    writeConfig({ 'account-id': '01ZAZZLE', 'account-name': 'Zazzle' });
    expect(resolveCredentials({})).toMatchObject({ accessToken: 'env-tok', fromEnv: true, account: { ref: '01ZAZZLE' } });
  });

  it('never attaches an account to API keys, and refuses an explicit --account with them', () => {
    writeConfig({ 'api-id': 'id', 'api-token': 'key' });
    process.env.HELIO_ACCOUNT = 'Zazzle';
    expect(resolveCredentials({})).toEqual({ baseUrl: 'https://my.helio.app', apiId: 'id', apiToken: 'key' });
    expect(() => resolveCredentials({ account: 'Zazzle' })).toThrow(ACCOUNT_NEEDS_SIGN_IN);
  });
});
