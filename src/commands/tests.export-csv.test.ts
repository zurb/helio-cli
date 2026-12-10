import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Command } from 'commander';

const writes: { path: string; data: Buffer }[] = [];
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    writeFile: vi.fn(async (path: string, data: Buffer) => {
      writes.push({ path, data });
    }),
  };
});

import { registerTestsCommand } from './tests.js';
import { EXPORTS_UNSUPPORTED, NO_PARTICIPANT_DETAILS, timing } from './tests-export.js';

// ─── Contract ────────────────────────────────────────────────────────────────
// `tests export-csv <id>` gets the same CSV as the report's CSV export in the Helio web app
// (Helio ZURB-4837). POST /tests/:id/csv_exports starts it; GET /tests/:id/csv_exports/:export_id
// is polled until status is ready, then the signed url is downloaded without Helio credentials.

const CSV = 'Response,Participant ID,Full Name,Email\n1,10,Ada,ada@example.com\n';
const CDN_URL = 'https://cdn.example.com/export/csv/abc/123.csv';

type Req = { method: string; url: string; body?: unknown; headers: Record<string, string> };

let requests: Req[];
let logged: string[];
let errors: string[];
let polls: Record<string, unknown>[];
let postReply: { status: number; body: unknown };
let testReply: { status: number; body: unknown };

function exportBody(overrides: Record<string, unknown> = {}) {
  return {
    export: {
      id: 'exp-1',
      test_id: 'test-uuid-1',
      status: 'pending',
      expanded: false,
      participant_details: true,
      url: null,
      expires_at: null,
      error: null,
      created_at: '2026-12-09T18:00:00Z',
      ...overrides,
    },
  };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

beforeEach(() => {
  requests = [];
  logged = [];
  errors = [];
  writes.length = 0;
  postReply = { status: 202, body: exportBody() };
  testReply = { status: 200, body: { test: { id: 'test-uuid-1' } } };
  polls = [exportBody(), exportBody({ status: 'ready', url: CDN_URL, expires_at: '2026-12-11T18:00:00Z' })];

  vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    requests.push({ method, url, body, headers: (init?.headers ?? {}) as Record<string, string> });

    if (url === CDN_URL) return new Response(CSV, { status: 200, headers: { 'content-type': 'text/csv' } });
    if (method === 'POST' && url.endsWith('/tests/test-uuid-1/csv_exports')) return json(postReply.status, postReply.body);
    if (url.includes('/csv_exports/')) return json(200, polls.length > 1 ? polls.shift() : polls[0]);
    if (url.endsWith('/tests/test-uuid-1')) return json(testReply.status, testReply.body);
    return json(404, { error: 'unexpected request' });
  }));
  vi.spyOn(timing, 'sleep').mockResolvedValue(undefined);
  vi.spyOn(console, 'log').mockImplementation((msg: unknown = '') => { logged.push(String(msg)); });
  vi.spyOn(console, 'error').mockImplementation((msg: unknown = '') => { errors.push(String(msg)); });
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`exit ${code}`);
  }) as never);
});

afterEach(() => {
  delete process.env.__HELIO_OUTPUT;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function run(...args: string[]): Promise<void> {
  const program = new Command().option('--api-id <id>').option('--api-token <token>').option('--base-url <url>');
  registerTestsCommand(program);
  await program.parseAsync(
    ['--api-id', 'id-1', '--api-token', 'tok-1', '--base-url', 'https://my.helio.app', ...args],
    { from: 'user' },
  );
}

const helio = () => requests.filter(r => r.url !== CDN_URL);

describe('tests export-csv', () => {
  it('starts the export, waits for it and saves the file', async () => {
    await run('tests', 'export-csv', 'test-uuid-1', '--out', 'results.csv');

    expect(helio().map(r => `${r.method} ${new URL(r.url).pathname}`)).toEqual([
      'POST /api/public/tests/test-uuid-1/csv_exports',
      'GET /api/public/tests/test-uuid-1/csv_exports/exp-1',
      'GET /api/public/tests/test-uuid-1/csv_exports/exp-1',
    ]);
    expect(requests[0].body).toEqual({ expanded: false });
    expect(writes).toHaveLength(1);
    expect(writes[0].path).toMatch(/\/results\.csv$/);
    expect(writes[0].data.toString()).toBe(CSV);
    expect(logged.join('\n')).toMatch(/^Saved .*results\.csv \(\d+ B\)$/);
  });

  it('downloads the signed link without Helio credentials', async () => {
    await run('tests', 'export-csv', 'test-uuid-1', '--out', 'results.csv');

    const cdn = requests.find(r => r.url === CDN_URL)!;
    expect(cdn.headers['X-API-ID']).toBeUndefined();
    expect(cdn.headers['X-API-TOKEN']).toBeUndefined();
  });

  it('saves to ./helio-<id>.csv by default', async () => {
    await run('tests', 'export-csv', 'test-uuid-1');
    expect(writes[0].path).toMatch(/\/helio-test-uuid-1\.csv$/);
  });

  it('asks for one column per choice with --expanded', async () => {
    await run('tests', 'export-csv', 'test-uuid-1', '--expanded');
    expect(requests[0].body).toEqual({ expanded: true });
  });

  it('writes the CSV to stdout with --out -', async () => {
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await run('tests', 'export-csv', 'test-uuid-1', '--out', '-');

    expect(stdout).toHaveBeenCalledWith(Buffer.from(CSV));
    expect(writes).toHaveLength(0);
    expect(logged).toEqual([]);
  });

  it('prints the export, file and size as JSON', async () => {
    process.env.__HELIO_OUTPUT = 'json';
    await run('tests', 'export-csv', 'test-uuid-1', '--out', 'results.csv');

    const out = JSON.parse(logged.join('\n'));
    expect(out.export).toMatchObject({ id: 'exp-1', status: 'ready', url: CDN_URL });
    expect(out.file).toMatch(/\/results\.csv$/);
    expect(out.bytes).toBe(Buffer.byteLength(CSV));
    expect(errors).toEqual([]);
  });

  it('says when names and emails were left out', async () => {
    polls = [exportBody({ status: 'ready', url: CDN_URL, participant_details: false })];
    await run('tests', 'export-csv', 'test-uuid-1');
    expect(errors).toContain(NO_PARTICIPANT_DETAILS);
  });

  it('reports a failed export', async () => {
    polls = [exportBody({ status: 'failed', error: "Helio couldn't build this CSV. Start a new export to try again." })];

    await expect(run('tests', 'export-csv', 'test-uuid-1')).rejects.toThrow('exit 1');
    expect(errors.join('\n')).toContain("Helio couldn't build this CSV");
    expect(writes).toHaveLength(0);
  });

  it('gives up after --timeout and says how to keep waiting', async () => {
    polls = [exportBody()];
    vi.spyOn(Date, 'now').mockReturnValueOnce(0).mockReturnValue(10_000);

    await expect(run('tests', 'export-csv', 'test-uuid-1', '--timeout', '5')).rejects.toThrow('exit 1');
    expect(errors.join('\n')).toContain('still building this CSV after 5s');
    expect(errors.join('\n')).toContain('helio-cli tests export-csv test-uuid-1 --export-id exp-1');
  });

  it('starts without waiting with --no-wait', async () => {
    await run('tests', 'export-csv', 'test-uuid-1', '--no-wait');

    expect(helio()).toHaveLength(1);
    expect(requests.some(r => r.url === CDN_URL)).toBe(false);
    expect(logged.join('\n')).toContain('--export-id exp-1');
  });

  it('picks up an earlier export with --export-id', async () => {
    polls = [exportBody({ id: 'exp-9', status: 'ready', url: CDN_URL })];
    await run('tests', 'export-csv', 'test-uuid-1', '--export-id', 'exp-9');

    expect(helio().map(r => r.method)).toEqual(['GET']);
    expect(helio()[0].url).toContain('/csv_exports/exp-9');
    expect(writes).toHaveLength(1);
  });

  it("says Helio can't export yet when the test exists but the export endpoint doesn't", async () => {
    postReply = { status: 404, body: '<html>Not Found</html>' };

    await expect(run('tests', 'export-csv', 'test-uuid-1')).rejects.toThrow('exit 1');
    expect(errors.join('\n')).toContain(EXPORTS_UNSUPPORTED);
  });

  it('reports an unknown test as not found', async () => {
    postReply = { status: 404, body: { message: 'Record not found' } };
    testReply = { status: 404, body: { message: 'Record not found' } };

    await expect(run('tests', 'export-csv', 'test-uuid-1')).rejects.toThrow('exit 1');
    expect(errors.join('\n')).toContain('Record not found');
    expect(errors.join('\n')).not.toContain(EXPORTS_UNSUPPORTED);
  });

  it('refuses --out - with --output json', async () => {
    process.env.__HELIO_OUTPUT = 'json';

    await expect(run('tests', 'export-csv', 'test-uuid-1', '--out', '-')).rejects.toThrow('exit 1');
    expect(requests).toHaveLength(0);
  });
});
