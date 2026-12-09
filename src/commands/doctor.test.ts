import { describe, it, expect } from 'vitest';
import { buildAccountCheck, buildConnectionFailure, buildVersionCheck } from './doctor.js';
import { ENV_TOKEN_REJECTED, SIGN_IN_EXPIRED } from '../client.js';
import { HelioApiError } from '../types.js';

describe('buildConnectionFailure', () => {
  it('reports rejected credentials by status, whatever the message says', () => {
    for (const err of [new HelioApiError(401, { error: SIGN_IN_EXPIRED }), new HelioApiError(403, 'Forbidden')]) {
      expect(buildConnectionFailure(err, false)).toEqual({ name: 'API connection', status: 'fail', message: 'Credentials rejected by API' });
    }
  });

  it('points a rejected HELIO_ACCESS_TOKEN at zurb login', () => {
    const check = buildConnectionFailure(new HelioApiError(401, { error: ENV_TOKEN_REJECTED }), true);
    expect(check.status).toBe('fail');
    expect(check.message).toContain('zurb login');
  });

  it('reports anything else as unreachable', () => {
    expect(buildConnectionFailure(new Error('fetch failed'), true)).toEqual({
      name: 'API connection', status: 'fail', message: 'Unreachable: fetch failed',
    });
  });
});

describe('buildVersionCheck', () => {
  it('passes when the CLI is up to date', () => {
    const check = buildVersionCheck('0.8.0', '0.8.0');
    expect(check.name).toBe('CLI version');
    expect(check.status).toBe('pass');
    expect(check.message).toContain('0.8.0');
    expect(check.message).toMatch(/up to date/i);
  });

  it('passes when the local version is ahead of the registry (pre-release dev builds)', () => {
    expect(buildVersionCheck('0.9.0', '0.8.0').status).toBe('pass');
  });

  it('warns with both versions and the update command when a newer version exists', () => {
    const check = buildVersionCheck('0.8.0', '0.9.0');
    expect(check.status).toBe('warn');
    expect(check.message).toContain('0.8.0');
    expect(check.message).toContain('0.9.0');
    expect(check.message).toContain('helio-cli update');
  });

  it('warns without failing doctor when the registry is unreachable', () => {
    const check = buildVersionCheck('0.8.0', null);
    expect(check.status).toBe('warn');
    expect(check.message).toContain('0.8.0');
    expect(check.message).toMatch(/could not/i);
  });
});

describe('the account check (ZURB-4813)', () => {
  const zazzle = { id: '01JDQY5F7A9EKMQ821Q72DBD02', name: 'Zazzle', access: 'account' as const };

  it('names the account and how it was chosen', () => {
    expect(buildAccountCheck({ state: 'ok', account: zazzle, source: 'config' })).toEqual({
      name: 'Account', status: 'pass', message: 'Zazzle (chosen with `helio-cli accounts use`)',
    });
    expect(buildAccountCheck({ state: 'ok', account: zazzle, source: 'web_app' }).message).toBe(
      'Zazzle (following the account picked in the Helio web app)',
    );
  });

  it('fails when Helio refuses the chosen account', () => {
    const check = buildAccountCheck({ state: 'error', source: 'flag', message: "This sign-in can't work in account 1" });
    expect(check).toEqual({ name: 'Account', status: 'fail', message: "can't be used: This sign-in can't work in account 1" });
  });

  it('warns when an account was chosen but Helio predates choosing one', () => {
    expect(buildAccountCheck({ state: 'unsupported', source: 'config' }).status).toBe('warn');
    expect(buildAccountCheck({ state: 'unsupported', source: 'web_app' }).status).toBe('pass');
  });

  it('reports a refused account from the connection check as an account problem', () => {
    const err = new HelioApiError(403, { code: 403, message: "This sign-in can't work in account 1", type: 'Forbidden' });
    expect(buildConnectionFailure(err, false)).toEqual({
      name: 'Account', status: 'fail', message: "can't be used: This sign-in can't work in account 1",
    });
  });
});
