import { Command } from 'commander';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { resolveCredentials } from '../config.js';
import { HelioClient } from '../client.js';
import { isJsonMode, printJson, withErrorHandling } from '../output.js';
import { HelioApiError } from '../types.js';
import type { GlobalOptions } from '../types.js';

// `tests export-csv`: the same CSV as the report's CSV export in the Helio web app (ZURB-4837).
// Helio builds it in the background: POST /tests/:id/csv_exports starts it, GET
// /tests/:id/csv_exports/:export_id says when it's ready and gives a signed download link.

export interface CsvExport {
  id: string;
  test_id: string;
  status: 'pending' | 'ready' | 'failed';
  expanded: boolean;
  participant_details: boolean;
  url: string | null;
  expires_at: string | null;
  error: string | null;
  created_at: string;
}

export const EXPORTS_UNSUPPORTED =
  "This Helio can't export CSVs through the API yet. Update Helio, or export from the test's report in the web app.";

export const NO_PARTICIPANT_DETAILS =
  'Participant names and emails are left out: only the account owner, the test or project owner, ' +
  'and account admins get them.';

/** Waiting between checks. Kept on an object so tests can skip the waits. */
export const timing = {
  sleep: (ms: number): Promise<void> => new Promise(res => setTimeout(res, ms)),
  /** 1s, 2s, 3s… then every 5s: small tests are ready within a few seconds, big ones take minutes. */
  delayMs: (attempt: number): number => Math.min(1000 * (attempt + 1), 5000),
};

interface ExportOptions {
  out?: string;
  expanded?: boolean;
  wait: boolean;
  exportId?: string;
  timeout: string;
}

function makeClient(program: Command): HelioClient {
  return new HelioClient(resolveCredentials(program.opts<GlobalOptions>()));
}

function exportPath(testId: string, exportId?: string): string {
  const base = `tests/${encodeURIComponent(testId)}/csv_exports`;
  return exportId ? `${base}/${encodeURIComponent(exportId)}` : base;
}

/** Status lines go to stderr, so stdout stays clean for the CSV (`--out -`) or JSON. */
function note(message: string): void {
  if (!isJsonMode()) console.error(message);
}

async function startExport(client: HelioClient, testId: string, expanded: boolean): Promise<CsvExport> {
  try {
    const data = (await client.post(exportPath(testId), { expanded })) as { export: CsvExport };
    return data.export;
  } catch (err) {
    // A 404 is either an unknown test or a Helio without the export endpoints. Ask for the test to tell.
    if (err instanceof HelioApiError && err.status === 404) {
      await client.get(`tests/${encodeURIComponent(testId)}`);
      throw new Error(EXPORTS_UNSUPPORTED);
    }
    throw err;
  }
}

async function waitForExport(
  client: HelioClient,
  testId: string,
  started: CsvExport,
  timeoutSeconds: number,
): Promise<CsvExport> {
  const deadline = Date.now() + timeoutSeconds * 1000;
  let current = started;
  for (let attempt = 0; current.status === 'pending'; attempt++) {
    if (Date.now() >= deadline) {
      throw new Error(
        `Helio is still building this CSV after ${timeoutSeconds}s. To keep waiting, run: ` +
          `helio-cli tests export-csv ${testId} --export-id ${current.id}`,
      );
    }
    await timing.sleep(timing.delayMs(attempt));
    const data = (await client.get(exportPath(testId, current.id))) as { export: CsvExport };
    current = data.export;
  }
  if (current.status === 'failed') throw new Error(current.error || "Helio couldn't build this CSV.");
  return current;
}

/** The download link is signed by Helio's CDN, so it takes no Helio credentials. */
async function download(url: string): Promise<Buffer> {
  const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok) {
    throw new Error(`Downloading the CSV failed (HTTP ${res.status}). Start a new export and try again.`);
  }
  return Buffer.from(await res.arrayBuffer());
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function runExport(program: Command, testId: string, opts: ExportOptions): Promise<void> {
  const toStdout = opts.out === '-';
  if (toStdout && isJsonMode()) {
    throw new Error('--out - writes the CSV to stdout, which --output json needs for its JSON. Pick one.');
  }
  const timeoutSeconds = Number(opts.timeout);
  if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) {
    throw new Error('--timeout must be a number of seconds greater than 0.');
  }

  const client = makeClient(program);
  let exp: CsvExport;
  if (opts.exportId) {
    exp = ((await client.get(exportPath(testId, opts.exportId))) as { export: CsvExport }).export;
  } else {
    exp = await startExport(client, testId, Boolean(opts.expanded));
  }

  if (!opts.wait) {
    if (isJsonMode()) return printJson({ export: exp });
    console.log(`Export ${exp.id} started (${exp.status}).`);
    console.log(`Download it when it's ready: helio-cli tests export-csv ${testId} --export-id ${exp.id}`);
    return;
  }

  if (exp.status === 'pending') note('Helio is building the CSV…');
  exp = await waitForExport(client, testId, exp, timeoutSeconds);
  const csv = await download(exp.url as string);
  if (!exp.participant_details) note(NO_PARTICIPANT_DETAILS);

  if (toStdout) {
    process.stdout.write(csv);
    return;
  }
  const file = resolve(opts.out || `helio-${testId}.csv`);
  await writeFile(file, csv);
  if (isJsonMode()) return printJson({ export: exp, file, bytes: csv.length });
  console.log(`Saved ${file} (${formatBytes(csv.length)})`);
}

export function registerExportCsvCommand(cmd: Command, program: Command): void {
  cmd
    .command('export-csv <id>')
    .description("Download a test's responses as a CSV, the same file as the report's CSV export in Helio")
    .option('-o, --out <file>', 'Where to save it ("-" for stdout). Defaults to ./helio-<id>.csv')
    .option('--expanded', 'One column per choice on multi-select questions')
    .option('--no-wait', 'Start the export and print its id without waiting for it')
    .option('--export-id <exportId>', 'Download an export started earlier (with --no-wait, or one that timed out)')
    .option('--timeout <seconds>', 'How long to wait for Helio to build it', '600')
    .action(withErrorHandling((id: string, opts: ExportOptions) => runExport(program, id, opts)));
}
