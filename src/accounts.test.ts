import { describe, expect, it } from 'vitest';
import { accountLabel, actingAccountFromHeaders, isAccountRefusal, isAccountsRouteMissing, looksLikeAccountId, pickAccount } from './accounts.js';

const globex = { id: '01ABCDEFGHJKMNPQRSTVWXYZ02', name: 'Globex' };
const globexLabs = { id: '01ABCDEFGHJKMNPQRSTVWXYZ03', name: 'Globex Labs' };
const zurb = { id: '01H0000000000000000000ZURB', name: 'ZURB' };

describe('looksLikeAccountId', () => {
  it('takes ULIDs and numeric ids as ids', () => {
    expect(looksLikeAccountId('01ABCDEFGHJKMNPQRSTVWXYZ02')).toBe(true);
    expect(looksLikeAccountId('01abcdefghjkmnpqrstvwxyz02')).toBe(true);
    expect(looksLikeAccountId('139')).toBe(true);
  });

  it('takes anything else as a name', () => {
    expect(looksLikeAccountId('Globex')).toBe(false);
    expect(looksLikeAccountId('Client Co 2')).toBe(false);
  });
});

describe('pickAccount', () => {
  it('prefers an exact, case-insensitive name over partial matches', () => {
    expect(pickAccount('globex', [globex, globexLabs])).toEqual(globex);
  });

  it('takes a single partial match', () => {
    expect(pickAccount('labs', [globex, globexLabs, zurb])).toEqual(globexLabs);
  });

  it('lists the matches when a partial name is ambiguous', () => {
    expect(() => pickAccount('glo', [globex, globexLabs])).toThrow(/matches more than one account[\s\S]*Globex \(01ABCDEFGHJKMNPQRSTVWXYZ02\)[\s\S]*Globex Labs/);
  });

  it('asks for the id when two accounts share a name', () => {
    expect(() => pickAccount('Globex', [globex, { ...globexLabs, name: 'globex' }])).toThrow(/More than one account is named "Globex"/);
  });

  it('points at accounts list when nothing matches', () => {
    expect(() => pickAccount('Acme', [globex])).toThrow(/No account you can use matches "Acme"[\s\S]*accounts list/);
  });
});

describe('actingAccountFromHeaders', () => {
  it('decodes the percent-encoded name and reads the access level', () => {
    const headers = new Headers({
      'X-Helio-Account-Id': globex.id,
      'X-Helio-Account-Name': encodeURIComponent('Glöbex & Co'),
      'X-Helio-Account-Access': 'account',
    });
    expect(actingAccountFromHeaders(headers)).toEqual({ id: globex.id, name: 'Glöbex & Co', access: 'account' });
  });

  it('marks all-accounts access', () => {
    const headers = new Headers({ 'X-Helio-Account-Id': zurb.id, 'X-Helio-Account-Name': 'ZURB', 'X-Helio-Account-Access': 'all' });
    const acting = actingAccountFromHeaders(headers)!;
    expect(acting.access).toBe('all');
    expect(accountLabel(acting)).toBe('ZURB (all accounts)');
  });

  it('is undefined when Helio sends no account headers', () => {
    expect(actingAccountFromHeaders(new Headers())).toBeUndefined();
  });
});

describe('isAccountRefusal', () => {
  it('spots a refused or unknown account', () => {
    expect(isAccountRefusal(403, { code: 403, message: "This sign-in can't work in account 1", type: 'Forbidden' })).toBe(true);
    expect(isAccountRefusal(404, { code: 404, message: 'No account found for 999', type: 'Not Found' })).toBe(true);
  });

  it('leaves other errors alone', () => {
    expect(isAccountRefusal(401, { message: 'x', type: 'Forbidden' })).toBe(false);
    expect(isAccountRefusal(403, 'Forbidden')).toBe(false);
    expect(isAccountRefusal(404, { error: 'Test not found' })).toBe(false);
  });
});

describe('isAccountsRouteMissing', () => {
  it('reads 406 and a plain 404 as a Helio without GET /accounts', () => {
    expect(isAccountsRouteMissing(406, { error: 'Not Acceptable' })).toBe(true);
    expect(isAccountsRouteMissing(404, 'Not Found')).toBe(true);
  });

  it('does not mistake an unknown account for a missing endpoint', () => {
    expect(isAccountsRouteMissing(404, { code: 404, message: 'No account found for 9', type: 'Not Found' })).toBe(false);
    expect(isAccountsRouteMissing(403, { message: 'x', type: 'Forbidden' })).toBe(false);
  });
});
