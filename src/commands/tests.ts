import { Command } from 'commander';
import * as readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { resolveCredentials } from '../config.js';
import { HelioClient } from '../client.js';
import { isJsonMode, printJson, printTable, printKeyValue, withErrorHandling, parseJsonOrFile } from '../output.js';
import { HelioApiError } from '../types.js';
import type { GlobalOptions, FollowupInput } from '../types.js';
import { registerExportCsvCommand } from './tests-export.js';

function makeClient(program: Command): HelioClient {
  const opts = program.opts<GlobalOptions>();
  return new HelioClient(resolveCredentials(opts));
}

// A question-level asset_id is the stimulus shown with the question — the one
// upload slot (image, video or audio) on a single-variation section. Preference
// hangs an image off each option instead and card sort has no slot, so the API
// 400s a question-level asset_id on both (2026-09-15 API release, zurb/helio#5039). Before that
// release it saved one only on free_response and click_test and silently
// dropped it everywhere else.
const STIMULUS_ASSET_TYPES = new Set([
  'free_response', 'multiple_choice', 'likert', 'nps', 'ranking',
  'matrix', 'point_allocation', 'max_diff', 'click_test',
]);

// The only types whose section builders save a question-level site_link; every
// other type takes it with a 200 and drops it.
const SITE_LINK_TYPES = new Set(['free_response', 'click_test']);

// "Image Display Time" in the editor: show the stimulus image for N seconds,
// then hide it and reveal the question. Only these types' take screens read the
// timer — preference, card sort and click test 400 it rather than store a
// setting that does nothing (2026-09-19 API release, zurb/helio#5048).
const TIMED_QUESTION_TYPES = new Set([
  'free_response', 'multiple_choice', 'likert', 'nps', 'ranking',
  'matrix', 'point_allocation', 'max_diff',
]);

/** The only durations the editor's dropdown can render back. */
export const DISPLAY_SECONDS_OPTIONS = [5, 10, 15] as const;

/** Public device names, in the editor's order. Omitting `devices` targets all three. */
export const DEVICES = ['desktop', 'tablet', 'mobile'] as const;

const isPresent = (value: unknown) => value !== undefined && value !== null && value !== '';

// Keys match the `type` field returned in report JSON — 1:1 with the API.
// The create endpoint accepts both snake_case and PascalCase (e.g. "free_response" or "FreeResponse").
export const QUESTION_TYPES = {
  // ── Creatable via POST /tests ──────────────────────────────────
  free_response: {
    description: 'Open-ended text response',
    creatable: true,
    also_accepts: 'FreeResponse',
    required: ['type', 'instructions'],
    optional: ['asset_id', 'site_link', 'disable_instruction_card', 'display_seconds'],
    example: {
      type: 'free_response',
      instructions: 'What would you improve about our product?',
    },
    summary_fields: 'sentiment_breakdown (positive/neutral/negative %), top_phrases',
    response_fields: 'text, sentiment',
  },
  multiple_choice: {
    description: 'Select one or more options from a list',
    creatable: true,
    also_accepts: 'MultipleChoice',
    required: ['type', 'instructions', 'choices'],
    optional: ['allow_multiple', 'selection_limit', 'randomize_choices', 'branching', 'asset_id', 'disable_instruction_card', 'display_seconds'],
    example: {
      type: 'multiple_choice',
      instructions: 'How did you hear about us?',
      choices: ['Search engine', 'Social media', 'Friend', 'Other'],
      allow_multiple: false,
      randomize_choices: false,
    },
    notes:
      'selection_limit: N makes a multi-select question "select up to N" (the editor\'s Selection Limit). It needs allow_multiple: true and runs from 2 to the number of choices; leave it out and participants can pick any number. branching (single-select only, mutually exclusive with followup, requires a Helio Enterprise plan): [{choice: 0, action: "skip_to_question", question: 3}, {choice: 1, action: "end_test", message: "...", redirect_url: "..."}]. choice is a 0-based index; question is a 1-based question number and must be a LATER question (forward-only skips, matching the editor); on add/edit-question, section_id is also accepted (uuid or numeric id). end_test with message/redirect disqualifies with a custom end screen.',
    summary_fields: 'results: [{id, text, percent, count}]',
    response_fields: 'selected: [{id, text}], text (if follow-up)',
  },
  likert: {
    description: 'Agreement/satisfaction scale',
    creatable: true,
    also_accepts: 'Likert',
    required: ['type', 'instructions', 'scale_type'],
    optional: ['custom_choices', 'asset_id', 'disable_instruction_card', 'display_seconds'],
    scale_types: [
      'agreement',
      'occurrence',
      'importance',
      'quality',
      'comprehension',
      'impression',
      'expectations',
      'usefulness',
      'difficulty',
      'likelihood',
      'custom',
    ],
    example: {
      type: 'likert',
      instructions: 'The checkout process was easy to complete.',
      scale_type: 'agreement',
    },
    custom_example: {
      type: 'likert',
      instructions: 'Rate the visual design.',
      scale_type: 'custom',
      custom_choices: ['Love it', 'Like it', 'Neutral', 'Dislike it'],
    },
    summary_fields: 'scale (e.g. "5-point"), average_score, results: [{id, text, value, percent, count}]',
    response_fields: 'selected: [{id, text, value}], text (if follow-up)',
  },
  nps: {
    description: 'Net Promoter Score (0-10 scale)',
    creatable: true,
    also_accepts: 'NPS',
    required: ['type', 'instructions'],
    optional: ['asset_id', 'disable_instruction_card', 'display_seconds'],
    example: {
      type: 'nps',
      instructions: 'How likely are you to recommend us to a friend?',
    },
    summary_fields:
      'nps_score (-100 to 100), breakdown: {promoters, passives, detractors} (each has percent, count), distribution: [{rating, percent, count}]',
    response_fields: 'rating (0-10), selected: [{id, text, value}], text (if follow-up)',
  },

  ranking: {
    description: 'Rank items in order of preference',
    creatable: true,
    also_accepts: 'Ranking',
    required: ['type', 'instructions', 'choices'],
    optional: ['asset_id', 'disable_instruction_card', 'display_seconds'],
    example: {
      type: 'ranking',
      instructions: 'Rank these features by importance',
      choices: ['Speed', 'Design', 'Price', 'Support'],
    },
    summary_fields: 'results: [{id, text, average_rank}] sorted by rank',
    response_fields: 'rankings: [{choice: {id, text}, rank}] sorted by rank',
  },
  preference: {
    description: 'Choose a preferred option, each option an image (side-by-side comparison)',
    creatable: true,
    also_accepts: 'Preference',
    required: ['type', 'instructions', 'variations'],
    optional: ['disable_instruction_card'],
    example: {
      type: 'preference',
      instructions: 'Which do you prefer?',
      variations: [
        { name: 'Data In', asset_id: 61016 },
        { name: 'The Vertical', asset_id: 61017, site_link: 'https://example.com' },
      ],
    },
    notes:
      'The options are variations, not choices — one full-size image each, which is what GET /tests/:id reads them back as. Each option is either a plain string or an object {name (or text), asset_id?, site_link?}, and the two forms can be mixed. asset_id must be an IMAGE asset on the test\'s own account (upload via `assets upload`). `choices` is still accepted as a legacy alias, but passing both is a 400. An option with no asset_id is a valid draft; `tests validate` reports the missing image as a launch blocker. A question-level asset_id or site_link is rejected — the images are the options.',
    summary_fields: 'results: [{id, text, percent, count, image_url?}]',
    response_fields: 'selected_variation: {id, name}',
  },
  matrix: {
    description: 'Rate multiple items on the same scale (grid)',
    creatable: true,
    also_accepts: 'Matrix',
    required: ['type', 'instructions', 'choices', 'categories'],
    optional: ['asset_id', 'disable_instruction_card', 'display_seconds'],
    example: {
      type: 'matrix',
      instructions: 'Rate each feature',
      choices: ['Speed', 'Design', 'Price'],
      categories: ['Poor', 'Fair', 'Good', 'Excellent'],
    },
    summary_fields: 'scale: [column labels], rows: [{id, text, distribution: [{text, percent}]}]',
    response_fields: 'selected: [{id, text}], text',
  },
  click_test: {
    description: 'Click on an image to identify areas of interest',
    creatable: true,
    also_accepts: 'ClickTest',
    required: ['type', 'instructions', 'asset_id'],
    optional: ['hotspots', 'site_link', 'disable_instruction_card'],
    example: {
      type: 'click_test',
      instructions: 'Where would you click to start a return?',
      asset_id: 123,
      hotspots: [{ name: 'Returns link', x: 0.1, y: 0.2, width: 0.3, height: 0.05, priority: 'Primary' }],
    },
    notes:
      'asset_id is required (upload via `assets upload`). Omit hotspots for an engagement click test (heatmap only); include them for a success click test. Coordinates are relative (0-1). priority: Primary | Secondary | Tertiary (default Primary). Helio tracks clicks by absolute coordinates and scores a click only when it falls inside a hotspot rectangle — nothing snaps to the nearest target — so pad each box out past the visual edges of the element, large components included, or clicks plainly aimed at it score as misses.',
    summary_fields: 'results: [{id, text, percent, count}]',
    response_fields: 'clicks: [{x, y}] (relative coordinates)',
  },
  card_sort: {
    description: 'Sort cards into categories',
    creatable: true,
    also_accepts: 'CardSort',
    required: ['type', 'instructions', 'choices', 'categories'],
    optional: ['random_category_order', 'can_skip_cards', 'disable_instruction_card'],
    notes: 'Card sort has no stimulus slot — a question-level asset_id is rejected.',
    example: {
      type: 'card_sort',
      instructions: 'Sort these items into categories',
      choices: ['Item A', 'Item B', 'Item C', 'Item D'],
      categories: ['Category 1', 'Category 2', 'Category 3'],
    },
    summary_fields: 'results: [{id, text, percent, count}]',
    response_fields: 'sorted: [{choice: {id, text}, category: {id, text}}]',
  },
  tree_test: {
    description: 'Navigate a tree hierarchy to find items',
    creatable: false,
    summary_fields: 'results: [{id, text, percent, count}]',
    response_fields: 'selected: [{id, text, path?}]',
  },
  max_diff: {
    description: 'Choose most and least preferred from a set',
    creatable: true,
    also_accepts: 'MaxDiff',
    required: ['type', 'instructions', 'choices'],
    optional: ['asset_id', 'disable_instruction_card', 'display_seconds'],
    example: {
      type: 'max_diff',
      instructions: 'Choose the most and least important',
      choices: ['Feature A', 'Feature B', 'Feature C', 'Feature D'],
    },
    summary_fields: 'results: [{id, text, percent, count}]',
    response_fields: 'most: [{id, text}], least: [{id, text}]',
  },
  point_allocation: {
    description: 'Distribute points across options',
    creatable: true,
    also_accepts: 'PointAllocation',
    required: ['type', 'instructions', 'choices'],
    optional: ['points', 'points_label', 'asset_id', 'disable_instruction_card', 'display_seconds'],
    example: {
      type: 'point_allocation',
      instructions: 'Distribute 100 points across these features',
      choices: ['Speed', 'Design', 'Price'],
      points: 100,
      points_label: 'points',
    },
    summary_fields: 'results: [{id, text, percent, count}]',
    response_fields: 'allocations: [{choice: {id, text}, points}]',
  },
  prototype_task: {
    description: 'Navigate a Figma prototype to complete a task',
    creatable: false,
    summary_fields:
      'results: {direct_success, indirect_success, failed} (each has count, percent), expected_path_length, flows?: [{variation_id, name, expected_path_length, results}]',
    response_fields:
      'grade ("Direct Success" | "Indirect Success" | "Fail"), duration_seconds, journey?: {screens: [{node_id, timestamp_ms, duration_ms}], clicks: [{node_id, position, timestamp_ms}]} (requires include=prototype_journeys), flow_grades?: [{variation_id, name, grade}]',
  },
};

// ── Types for preview ────────────────────────────────────────────────

export interface TestShowResponse {
  // Header fields are optional: API versions before helio#4990 omit them
  // and return the internal numeric project_id (see resolveTestMeta).
  id?: string;
  name?: string;
  status?: string;
  responses_count?: number;
  project_id?: string | number;
  project_name?: string;
  account_id?: string;
  account_name?: string;
  introduction: string;
  /** The editor's Thank You toggle. When false participants see Helio's default message. */
  has_thanks_message?: boolean | null;
  /** The custom end-of-test message (URLs come back auto-linked as HTML). */
  thanks_message?: string | null;
  sections: SectionData[];
  /** Present since the 2026-07-30 API release; null when the test has no quota. */
  audience?: AudienceData | null;
  /**
   * Present since the 2026-08 API release, and OMITTED (not empty) when the
   * test has no metrics — key presence doubles as server-version detection,
   * so gate rendering on `'ux_metrics' in test`, not truthiness.
   */
  ux_metrics?: UxMetricSummaryEntry[];
  /** Devices the test recruits on. Present since the 2026-09-19 API release. */
  devices?: string[];
  /**
   * Shareable report link (opens the report without signing in). Present
   * since the 2026-11-10 API release; before that only `send` returned it.
   */
  report_uuid?: string | null;
  report_share_url?: string | null;
  [key: string]: unknown;
}

export interface TestMeta {
  id: string;
  name: string | null;
  status: string | null;
  responses_count: number | null;
  project_id: string | number | null;
  project_name: string | null;
  account_id: string | number | null;
  account_name: string | null;
}

// Since helio#4990 the tests/:id show response carries the full header
// (name/status/counts plus project/account ULIDs). Older API versions omit
// most of those fields and return the internal numeric project_id, so the
// report endpoint's study object backfills whatever the show response
// lacks. Falls back to the id the user asked for.
export function resolveTestMeta(
  requestedId: string,
  test: TestShowResponse,
  study?: Record<string, unknown> | null,
  account?: { id?: unknown; name?: unknown } | null,
): TestMeta {
  const s = study ?? {};
  const projectId =
    typeof test.project_id === 'string'
      ? test.project_id
      : ((s.project_id as string | undefined) ?? test.project_id ?? null);
  return {
    id: test.id ?? (s.id as string | undefined) ?? requestedId,
    name: test.name ?? (s.name as string | undefined) ?? null,
    status: test.status ?? (s.status as string | undefined) ?? null,
    responses_count: test.responses_count ?? (s.total_responses as number | undefined) ?? null,
    project_id: projectId,
    project_name: test.project_name ?? (s.project_name as string | undefined) ?? null,
    account_id:
      test.account_id ??
      (s.account_id as string | undefined) ??
      (account?.id as string | number | undefined) ??
      null,
    account_name:
      test.account_name ??
      (s.account_name as string | undefined) ??
      (account?.name as string | undefined) ??
      null,
  };
}

export interface SectionData {
  id: string;
  type: string;
  position: number;
  instructions: string;
  stripped_instructions: string;
  likert_type: string;
  variations: VariationData[];
  /** "Skip question introduction" in the editor: no instruction card before the question. */
  disable_instruction_card?: boolean;
  /** "Image Display Time": seconds the image shows before the question. Omitted when untimed. */
  display_seconds?: number;
  /** Read-back of what `branching` writes. Omitted when the section has none. */
  branching?: BranchingData[];
  /** Click sections only. Empty array = engagement heatmap, no hotspot scoring. */
  hotspots?: HotspotData[];
  [key: string]: unknown;
}

/**
 * Branch definitions in the vocabulary writes take, not the model's
 * (`action: "target"`, `target_id`). Present since the 2026-07-30 API release.
 */
export interface BranchingData {
  /** What the branch hangs off. The editor branches off all three. */
  source: 'choice' | 'variation' | 'hotspot';
  /** 0-based within its own list; for source "choice" this is the index writes take. */
  index: number;
  label: string | null;
  action: string;
  /** 1-based question number, counting researcher questions only. */
  question: number | null;
  section_id: number | null;
  message: string | null;
  redirect_url: string | null;
  [key: string]: unknown;
}

export interface HotspotData {
  id: number;
  variation_id: number;
  name: string | null;
  number: number;
  priority: string | null;
  /** All four are relative to the image (0-1); x/y are the top-left corner. */
  x: number;
  y: number;
  width: number;
  height: number;
  [key: string]: unknown;
}

/**
 * Metric membership for a section, in whichever vocabulary the server speaks.
 * The 2026-08 API stamps metric-owned sections with `metric_id` (uuid) +
 * `metric_type` and dropped the nested `ux_metric` object; older deploys still
 * nest it (with the internal numeric id). Stamps win when both are present.
 * null = hand-written question.
 */
export function sectionMetric(s: SectionData): { id: string | number | null; type: string } | null {
  const raw = s as Record<string, unknown>;
  if (typeof raw.metric_type === 'string' && raw.metric_type) {
    const stampId = raw.metric_id;
    return {
      id: typeof stampId === 'string' || typeof stampId === 'number' ? stampId : null,
      type: raw.metric_type,
    };
  }
  const nested = raw.ux_metric as { metric_type?: string; id?: string | number } | null | undefined;
  if (nested?.metric_type) {
    return { id: nested.id ?? null, type: nested.metric_type };
  }
  return null;
}

/**
 * One entry of the top-level `ux_metrics` summary GET /tests/:id returns since
 * the 2026-08 API release — same shape the create/add-ux-metrics responses
 * always had. `position` is the 1-based question number in the same numbering
 * the `--position` / `add_ux_metrics_position` params accept (spec-pinned,
 * including interleaved layouts), so it is safe to feed straight back.
 */
export interface UxMetricSummaryEntry {
  id: string;
  metric_type: string;
  section_count: number;
  sections: { section_id: string; type: string; position: number; instructions: string }[];
  [key: string]: unknown;
}

/** Human question-span label for a summary entry: "2 questions: Q3–Q4". */
export function uxMetricQuestionLabel(entry: UxMetricSummaryEntry): string {
  const positions = entry.sections.map(s => s.position).sort((a, b) => a - b);
  const noun = `${positions.length} question${positions.length === 1 ? '' : 's'}`;
  if (positions.length === 0) return noun;
  if (positions.length === 1) return `${noun}: Q${positions[0]}`;
  const contiguous = positions.every((p, i) => i === 0 || p === positions[i - 1] + 1);
  return contiguous
    ? `${noun}: Q${positions[0]}–Q${positions[positions.length - 1]}`
    : `${noun}: ${positions.map(p => `Q${p}`).join(', ')}`;
}

function printUxMetricsSummary(metrics: UxMetricSummaryEntry[] | undefined): void {
  if (!metrics?.length) return;
  console.log(`\x1b[1mUX Metrics\x1b[0m`);
  const width = Math.max(...metrics.map(m => m.metric_type.length));
  for (const m of metrics) {
    console.log(`  ${m.metric_type.padEnd(width)}  (${uxMetricQuestionLabel(m)})  \x1b[90mid ${m.id}\x1b[0m`);
  }
  console.log();
}

/** Audience config of the test's current (most recent) quota. */
export interface AudienceData {
  type: string;
  target_size: number | null;
  status: string | null;
  segments: { id: string; name: string; source: string }[];
  customer_lists: { id: string; name: string }[];
  demographics: Record<string, unknown>;
  screener: { id: string; name: string } | null;
  allow_retake: boolean;
  exclude_test_ids: string[];
  [key: string]: unknown;
}

interface VariationData {
  id: string;
  name: string;
  type: string;
  choices: ChoiceData[];
  asset_id?: number | string | null;
  has_asset?: boolean;
  asset_type?: string | null;
  asset_status?: string | null;
  screenshot_url?: string | null;
  thumb_url?: string | null;
  site_link?: string | null;
  [key: string]: unknown;
}

interface ChoiceData {
  id: string;
  text: string;
  position: number;
  [key: string]: unknown;
}

interface ReportQuestion {
  id: string;
  position: number;
  type: string;
  question: string;
  response_count: number;
  has_followup: boolean;
  /** Present on metric-owned questions since the 2026-08 API release. */
  ux_metric?: { type: string; score?: number | null; label?: string | null };
  results: unknown;
  nps_score?: number;
  breakdown?: { promoters: CountPercent; passives: CountPercent; detractors: CountPercent };
  average_score?: number;
  scale?: string;
  [key: string]: unknown;
}

interface CountPercent {
  count: number;
  percent: number;
}

interface ReportResponse {
  study: Record<string, unknown>;
  questions_summary: ReportQuestion[];
  [key: string]: unknown;
}

// ── Types for the `participants` report include ──────────────────────

interface JourneyStep {
  section_id: string;
  question_type: string;
  metric?: string | null;
  why?: string | null;
  sentiment?: string | null;
  selected?: { text?: string | null; value?: number | string | null }[];
  grade?: string | null;
  duration_seconds?: number | null;
  [key: string]: unknown;
}

interface ReportParticipant {
  participant_id: string;
  response_index?: number;
  response_time_ms?: number | null;
  flagged?: boolean;
  hidden?: boolean;
  demographics?: Record<string, unknown>;
  audience_type?: string;
  cohorts?: { id: string; name: string }[];
  journey?: JourneyStep[];
  [key: string]: unknown;
}

interface ParticipantsReportResponse {
  study?: Record<string, unknown>;
  participants?: ReportParticipant[];
  [key: string]: unknown;
}

// ── Preview helpers ──────────────────────────────────────────────────

const TYPE_LABELS: Record<string, string> = {
  FreeResponseDirectiveSection: 'Free Response',
  MultipleChoiceDirectiveSection: 'Multiple Choice',
  LikertDirectiveSection: 'Likert',
  NpsDirectiveSection: 'NPS',
  PreferenceDirectiveSection: 'Preference',
  RankingDirectiveSection: 'Ranking',
  MatrixDirectiveSection: 'Matrix',
  ClickTestDirectiveSection: 'Click Test',
  CardSortDirectiveSection: 'Card Sort',
  TreeTestDirectiveSection: 'Tree Test',
  MaxDiffDirectiveSection: 'Max Diff',
  PointAllocationDirectiveSection: 'Point Allocation',
  PrototypeDirectiveSection: 'Prototype Task',
  // Report types (snake_case)
  free_response: 'Free Response',
  multiple_choice: 'Multiple Choice',
  likert: 'Likert',
  nps: 'NPS',
  preference: 'Preference',
  ranking: 'Ranking',
  matrix: 'Matrix',
  click_test: 'Click Test',
  card_sort: 'Card Sort',
  tree_test: 'Tree Test',
  max_diff: 'Max Diff',
  point_allocation: 'Point Allocation',
  prototype_task: 'Prototype Task',
};

// The API can return a null/absent section `type` — notably for every section
// of a test that contains a click_test (zurb/helio). Echoing that straight into
// a label renders "[undefined]"/"[null]", which reads like a CLI bug rather
// than missing upstream data, so name the condition instead.
function typeLabel(type: string | null | undefined, fallback?: string | null): string {
  if (type) return TYPE_LABELS[type] ?? TYPE_LABELS[RAW_TYPE_TO_CANONICAL[type] ?? ''] ?? type;
  if (fallback) return TYPE_LABELS[fallback] ?? fallback;
  return 'unknown type';
}

export interface OrderBlock {
  key: string;
  label: string;
  /** 1-based question number of the FIRST question this block covers. */
  question_number: number;
  /** How many questions this block covers (>1 only for multi-question metrics). */
  question_count: number;
  /** Present on metric blocks only. */
  metric_type?: string;
  /**
   * This metric type is on the test more than once, so `key` cannot identify
   * the block — reorder needs `metric:<uuid>`, which GET /tests/:id does not
   * expose. Set only on metric blocks.
   */
  ambiguous?: true;
}

/**
 * Group a test's sections into reorderable blocks. One block per UX metric
 * INSTANCE, not per type — a type may legitimately appear on a test more than
 * once (a multi-screen flow measuring `expectations` on every screen), and each
 * instance owns its own sections and score.
 *
 * Blocks and questions are DIFFERENT numbering systems: a metric block is one
 * block but may span several questions, so a block's index is NOT the question
 * number that `--position` and branching `question` take. Callers must keep
 * them distinct — block index drives `--order`, `question_number` is what a
 * human acts on.
 *
 * `ambiguous` marks a repeated-type instance the caller can't address: reorder
 * needs `metric:<uuid>` to tell instances apart, and pre-2026-08 API versions
 * only expose the metric's internal numeric id — so the `metric:<type>` key
 * shown is for reading, not for pasting. With uuid stamps this never triggers.
 */
export function buildOrderBlocks(rawSections: SectionData[]): OrderBlock[] {
  const sections = [...rawSections].sort((a, b) => a.position - b.position);
  const blocks: OrderBlock[] = [];
  const seenMetrics = new Set<string | number>();

  // Instances are told apart by the metric's own id; fall back to the type when
  // a payload omits it, which collapses instances but never invents blocks.
  const instanceKey = (m: { type: string; id: string | number | null }) => m.id ?? m.type;

  const typeCounts = new Map<string, Set<string | number>>();
  for (const sec of sections) {
    const m = sectionMetric(sec);
    if (!m) continue;
    const set = typeCounts.get(m.type) ?? new Set();
    set.add(instanceKey(m));
    typeCounts.set(m.type, set);
  }

  for (let qi = 0; qi < sections.length; qi++) {
    const s = sections[qi];
    const uxMetric = sectionMetric(s);
    if (uxMetric) {
      const metricType = uxMetric.type;
      const key = instanceKey(uxMetric);
      if (seenMetrics.has(key)) continue;
      seenMetrics.add(key);
      const count = sections.filter(sec => {
        const m = sectionMetric(sec);
        return m !== null && instanceKey(m) === key;
      }).length;
      const repeated = (typeCounts.get(metricType)?.size ?? 1) > 1;
      const instanceNumber = repeated
        ? [...(typeCounts.get(metricType) ?? [])].indexOf(key) + 1
        : undefined;
      // A string id is a metric uuid stamp — the exact token reorder accepts,
      // so repeated instances stop being ambiguous. Numeric ids come from the
      // pre-2026-08 nested object and are not accepted as input.
      const uuid = typeof uxMetric.id === 'string' ? uxMetric.id : null;
      blocks.push({
        key: repeated && uuid ? `metric:${uuid}` : `metric:${metricType}`,
        label:
          `${metricType} metric` +
          (instanceNumber ? ` #${instanceNumber}` : '') +
          ` (${count} question${count === 1 ? '' : 's'})`,
        question_number: qi + 1,
        question_count: count,
        metric_type: metricType,
        ambiguous: (repeated && !uuid) || undefined,
      });
    } else {
      blocks.push({
        key: `section:${s.id}`,
        label: `[${typeLabel(s.type)}] ${s.stripped_instructions || s.instructions || ''}`.trim(),
        question_number: qi + 1,
        question_count: 1,
      });
    }
  }

  return blocks;
}

function formatStatus(status: string): string {
  const colors: Record<string, string> = {
    draft: '\x1b[33m',     // yellow
    running: '\x1b[32m',   // green
    complete: '\x1b[36m',  // cyan
    paused: '\x1b[33m',    // yellow
    stopped: '\x1b[31m',   // red
  };
  const color = colors[status] ?? '\x1b[90m';
  return `${color}(${status})\x1b[0m`;
}

const HTML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

// C0 controls other than tab and newline, DEL, and C1 (0x7f-0x9f). Printed to
// a terminal they would act as escape sequences, so `&#27;[31m` in a question
// could recolour or rewrite the screen.
const CONTROL_CHARS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;

/**
 * Plain text from the editor's HTML. Only real tags (`<p>`, `</p>`, `<br/>`)
 * are removed, so text like "<3 ... >" survives, and the common entities are
 * decoded so `&amp;` prints as `&`. Entities are decoded in one pass, so
 * `&amp;#65;` prints as `&#65;`. A numeric entity outside Unicode (or a lone
 * surrogate) becomes U+FFFD, and control characters are dropped, whether they
 * came from an entity or arrived raw.
 */
export function stripHtml(html: string): string {
  return html
    .replace(/<\/?[a-zA-Z][^>]*>/g, '')
    .replace(/&(?:(amp|lt|gt|quot|apos|nbsp)|#(\d+));/g, (_, name: string | undefined, code: string | undefined) => {
      if (name) return HTML_ENTITIES[name];
      const point = Number(code);
      if (point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) return '\uFFFD';
      return String.fromCodePoint(point);
    })
    .replace(CONTROL_CHARS, '')
    .trim();
}

function printReportQuestions(questions: ReportQuestion[]): void {
  const sorted = [...questions].sort((a, b) => a.position - b.position);
  // The report serializer passes section.position through raw, and platform
  // storage is 0-based — printing it directly labels the first question "Q0".
  // Number by sorted order instead, matching printSectionQuestions.
  for (let i = 0; i < sorted.length; i++) {
    const q = sorted[i];
    const label = typeLabel(q.type);
    const countStr = q.response_count != null ? ` (${q.response_count} responses)` : '';
    // Report questions carry ux_metric: {type, score, label} once launched.
    const metric = q.ux_metric;
    const metricTag = metric?.type
      ? `  \x1b[36m— ${metric.type} metric${metric.score != null ? ` (score ${metric.score}${metric.label ? ` — ${metric.label}` : ''})` : ''}\x1b[0m`
      : '';
    console.log(`  \x1b[1mQ${i + 1}.\x1b[0m [${label}] ${q.question}${countStr}${metricTag}`);

    const results = q.results as Record<string, unknown>[] | undefined;

    if (q.type === 'nps' && q.nps_score != null) {
      console.log(`      NPS Score: \x1b[1m${q.nps_score}\x1b[0m`);
      if (q.breakdown) {
        const b = q.breakdown;
        console.log(`      Promoters: ${b.promoters.percent}%  Passives: ${b.passives.percent}%  Detractors: ${b.detractors.percent}%`);
      }
    } else if (q.type === 'likert' && q.average_score != null) {
      console.log(`      Scale: ${q.scale ?? '5-point'}  Average: \x1b[1m${q.average_score}\x1b[0m`);
      if (Array.isArray(results)) {
        for (const r of results as { text: string; percent: number; count: number }[]) {
          const bar = progressBar(r.percent);
          console.log(`      ${bar} ${String(r.percent).padStart(5)}%  ${r.text}`);
        }
      }
    } else if (Array.isArray(results) && results.length > 0) {
      for (const r of results as { text: string; percent: number; count: number }[]) {
        if (r.text == null || r.percent == null) continue;
        const bar = progressBar(r.percent);
        console.log(`      ${bar} ${String(r.percent).padStart(5)}%  ${r.text}`);
      }
    }

    console.log();
  }
}

/** One preference option, read back from the variation that carries it. */
export interface PreferenceOption {
  name: string;
  asset_id: number | string | null;
  has_asset: boolean;
  site_link: string | null;
}

/**
 * A preference section's options are its VARIATIONS — one full-size image each
 * — not the Choice records every other type hangs off `variations[0]`. Reading
 * them as choices is why a preference question used to render with no options
 * at all, and why a payload mirrored out of a preview was unusable as a write.
 *
 * Returns null for every other section type, so callers can keep their
 * existing choice path.
 */
export function preferenceOptions(s: SectionData): PreferenceOption[] | null {
  const canonical = RAW_TYPE_TO_CANONICAL[s.type] ?? s.type;
  if (canonical !== 'preference') return null;
  return (s.variations ?? []).map(v => ({
    name: v.name,
    asset_id: v.asset_id ?? null,
    // An option with no image is a valid draft but a launch blocker, so this
    // leans on every signal the payload offers rather than asset_id alone.
    has_asset: Boolean(v.has_asset || v.asset_id != null || v.screenshot_url || v.thumb_url),
    site_link: v.site_link ?? null,
  }));
}

function printSectionQuestions(sections: SectionData[]): void {
  const sorted = [...sections].sort((a, b) => a.position - b.position);
  const qIndex = buildQuestionNumberIndex(sections);
  for (let i = 0; i < sorted.length; i++) {
    const s = sorted[i];
    const label = typeLabel(s.type);
    const question = s.stripped_instructions || stripHtml(s.instructions || '');
    // Metric-owned questions are auto-generated and structurally locked; the
    // tag is what stops a reader treating them as editable questions.
    const metric = sectionMetric(s);
    const metricTag = metric ? `  \x1b[36m— ${metric.type} metric\x1b[0m` : '';
    console.log(`  \x1b[1mQ${i + 1}.\x1b[0m [${label}] ${question}${metricTag}`);

    if (s.likert_type) {
      console.log(`      Scale: ${s.likert_type}`);
    }

    // Preference options live on the variations; every other type hangs its
    // choices off the first one.
    const options = preferenceOptions(s);
    if (options) {
      printPreferenceOptions(options);
    } else {
      const variation = s.variations?.[0];
      if (variation?.choices?.length) {
        const choices = [...variation.choices].sort((a, b) => a.position - b.position);
        const letters = 'abcdefghijklmnopqrstuvwxyz';
        for (let c = 0; c < choices.length; c++) {
          console.log(`      ${letters[c] ?? c + 1}) ${choices[c].text}`);
        }
      }
    }

    for (const line of sectionStimulusLines(s)) console.log(line);
    printHotspots(s);
    printBranching(s, qIndex);

    console.log();
  }
}

/**
 * How many answers a multiple choice question takes, read from the columns
 * GET /tests/:id returns. The editor saves "no limit" as
 * enable_selection_limit false, and a limit of N as enable_selection_limit
 * true with choice_selection_limit N, where 1 is a single-select question.
 * A payload that already says allow_multiple (other endpoints, fixtures)
 * wins. Null for every other type.
 */
export function sectionSelection(s: SectionData): { allow_multiple: boolean; selection_limit: number | null } | null {
  const canonical = RAW_TYPE_TO_CANONICAL[s.type] ?? s.type;
  if (canonical !== 'multiple_choice') return null;
  const raw = s as { allow_multiple?: unknown; enable_selection_limit?: unknown; choice_selection_limit?: unknown };
  const limit = typeof raw.choice_selection_limit === 'number' ? raw.choice_selection_limit : null;
  if (typeof raw.allow_multiple === 'boolean') {
    return { allow_multiple: raw.allow_multiple, selection_limit: raw.allow_multiple && raw.enable_selection_limit === true && limit != null && limit > 1 ? limit : null };
  }
  if (raw.enable_selection_limit === false) return { allow_multiple: true, selection_limit: null };
  if (raw.enable_selection_limit === true && limit != null && limit > 1) return { allow_multiple: true, selection_limit: limit };
  return { allow_multiple: false, selection_limit: null };
}

/**
 * What a question shows alongside its text: the stimulus on its one variation,
 * and whether the introduction card that normally comes first is skipped. Both
 * are write fields, and a stimulus the API dropped is indistinguishable from
 * one never sent unless the preview says what actually saved.
 */
export function sectionStimulusLines(s: SectionData): string[] {
  const lines: string[] = [];
  // Preference images are the options, which print their own slots.
  if (!preferenceOptions(s)) {
    const variation = s.variations?.[0];
    if (variation && (variation.asset_id != null || variation.has_asset)) {
      const kind = variation.asset_type ? `${variation.asset_type} ` : '';
      lines.push(`      \x1b[90m🖼 stimulus: ${kind}asset ${variation.asset_id ?? '(attached)'}\x1b[0m`);
    }
    if (variation?.site_link) {
      lines.push(`      \x1b[90m→ ${variation.site_link}\x1b[0m`);
    }
  }
  const seconds = sectionDisplaySeconds(s);
  if (seconds != null) {
    lines.push(`      \x1b[90m⏱ image shown for ${seconds}s, then hidden and the question revealed\x1b[0m`);
  }
  if (s.disable_instruction_card) {
    lines.push('      \x1b[90mⓘ skips the question introduction — opens straight on the stimulus and answers\x1b[0m');
  }
  const selection = sectionSelection(s);
  if (selection?.allow_multiple) {
    lines.push(
      selection.selection_limit
        ? `      \x1b[90m☐ select up to ${selection.selection_limit}\x1b[0m`
        : '      \x1b[90m☐ select any number\x1b[0m',
    );
  }
  return lines;
}

/**
 * The image display timer, or null when the image always shows. Only read on
 * the types whose take screens honour it: a timer left on a preference section
 * by the editor's old control is inert, and reporting it would mislead.
 */
function sectionDisplaySeconds(s: SectionData): number | null {
  const canonical = RAW_TYPE_TO_CANONICAL[s.type] ?? s.type;
  if (!TIMED_QUESTION_TYPES.has(canonical)) return null;
  return typeof s.display_seconds === 'number' ? s.display_seconds : null;
}

/**
 * A preference option with no image is what `tests validate` calls a launch
 * blocker, and nothing else in the payload hints at it — so the missing image
 * is the thing worth saying out loud, exactly as a hotspot-less click section
 * is.
 */
function printPreferenceOptions(options: PreferenceOption[]): void {
  const letters = 'abcdefghijklmnopqrstuvwxyz';
  options.forEach((o, i) => {
    const image = o.has_asset
      ? `\x1b[90m🖼 asset ${o.asset_id ?? '(attached)'}\x1b[0m`
      : `\x1b[33m⚠ no image — launch blocker\x1b[0m`;
    const link = o.site_link ? `  \x1b[90m→ ${o.site_link}\x1b[0m` : '';
    console.log(`      ${letters[i] ?? i + 1}) ${o.name}  ${image}${link}`);
  });
}

/**
 * Hotspots are what a click-backed metric scores against, so "none" is the
 * finding worth surfacing: on a metric-owned click section it means the metric
 * scores zero, while on a standalone click test it just means engagement.
 *
 * Where boxes exist, the review question shifts to whether they are padded.
 * Helio scores clicks by absolute coordinates with no snapping, so a box drawn
 * tight to the element drops near misses and under-scores a design that worked.
 */
function printHotspots(s: SectionData): void {
  if (!Array.isArray(s.hotspots)) return;

  const metricType = sectionMetric(s)?.type;
  if (s.hotspots.length === 0) {
    const scored = metricType && UX_METRIC_TYPES[metricType]?.hotspot_scored;
    console.log(
      scored
        ? `      \x1b[33m⚠ No hotspots\x1b[0m — ${metricType} scores clicks inside hotspots, so this section scores zero`
        : `      \x1b[90mNo hotspots (engagement heatmap)\x1b[0m`,
    );
    return;
  }

  console.log(`      Hotspots (${s.hotspots.length}):`);
  for (const h of [...s.hotspots].sort((a, b) => a.number - b.number)) {
    const name = h.name || `hotspot ${h.number}`;
    const priority = h.priority ? ` [${h.priority}]` : '';
    console.log(
      `        ${h.number}. ${name}${priority}  \x1b[90m${fmtBox(h)}\x1b[0m`,
    );
  }
  // The CLI never sees the image, so it cannot tell a padded box from one drawn
  // tight to the element. Size is no signal either — absolute tracking means a
  // large component wants the same slack as a small one — so this is a reminder
  // to check against the image, not a warning about these numbers.
  console.log(`      \x1b[90mⓘ clicks are scored by absolute coordinates — check each box is padded out past the element, or near misses score as misses\x1b[0m`);
}

function fmtBox(h: HotspotData): string {
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  return `x ${pct(h.x)}, y ${pct(h.y)}, ${pct(h.width)}×${pct(h.height)}`;
}

/**
 * Section id → the Q number the CLI prints for it.
 *
 * TWO numbering systems are in play and they are not the same. Everything the
 * CLI prints (`printSectionQuestions`, `printReportQuestions`, `OrderBlock`)
 * numbers sections in position order including UX metric sections. A branch's
 * `question` counts researcher questions ONLY — `decorate_sections!` builds it
 * from `ordered.reject { |s| s.ux_metric_id.present? }` — so on any test with a
 * metric the two drift apart by the number of metric sections before the
 * target. Resolving the branch's `section_id` against this index sidesteps the
 * counting entirely and is exact.
 */
export function buildQuestionNumberIndex(sections: SectionData[] | undefined): Map<number, number> {
  const ordered = [...(sections ?? [])].sort((a, b) => a.position - b.position);
  const index = new Map<number, number>();
  ordered.forEach((s, i) => {
    // Section ids are numeric on the wire even though the type says string.
    const numericId = Number(s.id);
    if (Number.isFinite(numericId)) index.set(numericId, i + 1);
  });
  return index;
}

/** The CLI-listing Q number a branch points at, or null if it can't be resolved. */
function branchTargetQNumber(b: BranchingData, qIndex: Map<number, number>): number | null {
  if (b.section_id == null) return null;
  return qIndex.get(Number(b.section_id)) ?? null;
}

function printBranching(s: SectionData, qIndex: Map<number, number>): void {
  if (!Array.isArray(s.branching) || s.branching.length === 0) return;

  console.log(`      Branching:`);
  for (const b of s.branching) {
    const from = b.label ? `"${b.label}"` : `${b.source} ${b.index}`;
    const target = branchTargetQNumber(b, qIndex);
    const to =
      b.action === 'end_test'
        ? b.message
          ? `end test — "${b.message}"`
          : b.redirect_url
            ? `end test → ${b.redirect_url}`
            : 'end test'
        : target != null
          ? `skip to Q${target}`
          : `skip to section ${b.section_id ?? '?'}`;
    console.log(`        ${from} → ${to}`);
  }
}

/**
 * Branching, hotspots, the stimulus and the introduction card for a test whose
 * questions came from report data, which carries none of them. Only sections
 * that have something to say.
 */
function printStructureNotes(sections: SectionData[] | undefined): void {
  const withNotes = [...(sections ?? [])]
    .sort((a, b) => a.position - b.position)
    .filter(s => Array.isArray(s.branching) || Array.isArray(s.hotspots) || sectionStimulusLines(s).length > 0);
  if (!withNotes.length) return;

  const ordered = [...(sections ?? [])].sort((a, b) => a.position - b.position);
  const qIndex = buildQuestionNumberIndex(sections);
  console.log(`\x1b[1mStructure\x1b[0m`);
  for (const s of withNotes) {
    const q = ordered.indexOf(s) + 1;
    console.log(`  \x1b[1mQ${q}.\x1b[0m ${s.stripped_instructions || stripHtml(s.instructions || '')}`);
    for (const line of sectionStimulusLines(s)) console.log(line);
    printHotspots(s);
    printBranching(s, qIndex);
  }
  console.log();
}

/**
 * Flat branching for JSON consumers. Both numbering systems are present and
 * each is named for the space it lives in: `from_question_number` and
 * `target_question_number` are CLI-listing numbers (metric sections counted),
 * while the spread-in `question` is the API's own field and counts researcher
 * questions only. `target_question_number` is null for end_test branches and
 * whenever the target section isn't in this payload.
 */
export function buildBranchingSummary(sections: SectionData[] | undefined): unknown[] {
  const ordered = [...(sections ?? [])].sort((a, b) => a.position - b.position);
  const qIndex = buildQuestionNumberIndex(sections);
  // `section_id` on a branch is its TARGET, not the section it hangs off, so
  // the source section is named separately rather than shadowing it.
  return ordered.flatMap((s, i) =>
    (s.branching ?? []).map(b => ({
      from_question_number: i + 1,
      from_section_id: s.id,
      target_question_number: branchTargetQNumber(b, qIndex),
      ...b,
    })),
  );
}

export function buildHotspotSummary(sections: SectionData[] | undefined): unknown[] {
  const ordered = [...(sections ?? [])].sort((a, b) => a.position - b.position);
  return ordered
    .filter(s => Array.isArray(s.hotspots))
    .map((s, _i) => {
      const metricType = sectionMetric(s)?.type ?? null;
      return {
        question_number: ordered.indexOf(s) + 1,
        section_id: s.id,
        ux_metric: metricType,
        // A hotspot-scored metric with no hotspots scores zero — the one thing
        // a pre-launch reviewer needs to catch here.
        scores_zero: Boolean(metricType && UX_METRIC_TYPES[metricType]?.hotspot_scored && s.hotspots?.length === 0),
        hotspots: s.hotspots ?? [],
      };
    });
}

/** Audience config of the current quota, in the vocabulary POST /tests takes. */
function printAudience(audience: AudienceData | null | undefined): void {
  if (!audience) return;

  console.log(`\x1b[1mAudience\x1b[0m`);
  const size = audience.target_size != null ? `, ${audience.target_size} participants` : '';
  const status = audience.status ? ` (${audience.status})` : '';
  console.log(`  ${audience.type}${size}${status}`);

  for (const segment of audience.segments ?? []) {
    console.log(`  segment: ${segment.name} \x1b[90m[${segment.source}]\x1b[0m`);
  }
  for (const list of audience.customer_lists ?? []) {
    console.log(`  customer list: ${list.name}`);
  }

  const demographics = Object.entries(audience.demographics ?? {}).filter(
    ([, v]) => v != null && (!Array.isArray(v) || v.length > 0),
  );
  for (const [key, value] of demographics) {
    console.log(`  ${key}: ${Array.isArray(value) ? value.join(', ') : String(value)}`);
  }

  if (audience.screener) console.log(`  screener: ${audience.screener.name}`);
  if (audience.allow_retake) console.log(`  retakes allowed`);
  if (audience.exclude_test_ids?.length) {
    // The ids are what --exclude-tests takes back, so print them rather than
    // only their count — this block is the round-trip.
    console.log(`  excludes participants from ${audience.exclude_test_ids.length} test(s):`);
    for (const excluded of audience.exclude_test_ids) {
      console.log(`    ${excluded}`);
    }
  }
  console.log();
}

export function buildQuestionsFromSections(sections: SectionData[] | undefined): unknown[] {
  if (!sections?.length) return [];
  return [...sections]
    .sort((a, b) => a.position - b.position)
    .map((s, i) => {
      const metric = sectionMetric(s);
      // A preference question's options are variations, and that is also the
      // key a write takes — so emit them under the name they can be sent back
      // under, rather than the empty `choices` list this used to produce.
      const options = preferenceOptions(s);
      const canonical = RAW_TYPE_TO_CANONICAL[s.type] ?? s.type;
      return {
        position: i + 1,
        type: s.type,
        display_type: TYPE_LABELS[s.type] ?? s.type,
        question: s.stripped_instructions || stripHtml(s.instructions || ''),
        ...(options
          ? { variations: options }
          : {
              choices:
                s.variations?.[0]?.choices
                  ?.sort((a, b) => a.position - b.position)
                  .map(c => c.text) ?? [],
            }),
        // Also write keys. A question-level asset_id only exists where the
        // section has a stimulus slot — on preference or card sort a write
        // would reject it, so it is left out rather than emitted as null.
        ...(STIMULUS_ASSET_TYPES.has(canonical) ? { asset_id: s.variations?.[0]?.asset_id ?? null } : {}),
        disable_instruction_card: s.disable_instruction_card === true,
        // Same rule for the timer: only where a write would accept it.
        ...(TIMED_QUESTION_TYPES.has(canonical) ? { display_seconds: sectionDisplaySeconds(s) } : {}),
        ...selectionWriteFields(s),
        // Metric-owned questions are auto-generated and structurally locked —
        // agents must not treat them as editable hand-written questions.
        ...(metric ? { ux_metric: { id: metric.id, type: metric.type } } : {}),
      };
    });
}

/**
 * Report questions carry results but neither the stimulus nor the introduction
 * card, and every real test has report data — even a draft at 0 responses — so
 * without this the preview's JSON would lose both fields exactly where it has
 * the most to say. The two lists share no id (a report question's is a ULID, a
 * section's is numeric, and temporary_uuid comes back null), so the join is
 * position order, and only when the lists line up.
 */
export function mergeSectionFieldsIntoReportQuestions(
  questions: ReportQuestion[],
  sections: SectionData[] | undefined,
): Record<string, unknown>[] {
  const byPosition = [...questions].sort((a, b) => a.position - b.position);
  const ordered = [...(sections ?? [])].sort((a, b) => a.position - b.position);
  if (!ordered.length || ordered.length !== byPosition.length) return byPosition as Record<string, unknown>[];

  return byPosition.map((q, i) => {
    const s = ordered[i];
    const canonical = RAW_TYPE_TO_CANONICAL[s.type] ?? s.type;
    return {
      ...q,
      ...(STIMULUS_ASSET_TYPES.has(canonical) ? { asset_id: s.variations?.[0]?.asset_id ?? null } : {}),
      disable_instruction_card: s.disable_instruction_card === true,
      ...(TIMED_QUESTION_TYPES.has(canonical) ? { display_seconds: sectionDisplaySeconds(s) } : {}),
      ...selectionWriteFields(s),
    };
  });
}

/** allow_multiple / selection_limit as a write takes them, on multiple choice only. */
function selectionWriteFields(s: SectionData): Record<string, unknown> {
  const selection = sectionSelection(s);
  if (!selection) return {};
  return selection.selection_limit
    ? { allow_multiple: true, selection_limit: selection.selection_limit }
    : { allow_multiple: selection.allow_multiple };
}

// Parses a JSON array from an inline string or @path/to/file.json, prefixing
// parseJsonOrFile's specific error (invalid JSON, file not found, etc.) with the
// flag name so the original message reaches the user instead of being swallowed.
export function parseJsonArrayFlag(value: string, flagName: string): unknown[] {
  let parsed: unknown;
  try {
    parsed = parseJsonOrFile(value);
  } catch (err) {
    throw new Error(`${flagName}: ${(err as Error).message}`);
  }
  if (!Array.isArray(parsed)) {
    throw new Error(`${flagName} must be a JSON array.`);
  }
  return parsed;
}

export function parsePositiveInt(value: string | undefined, flagName: string): number {
  if (value === undefined || value === '') {
    throw new Error(`${flagName} is required`);
  }
  const n = Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1) {
    throw new Error(`${flagName} must be a positive integer, got "${value}"`);
  }
  return n;
}

/**
 * --display-seconds sends a number, as questions JSON would. Anything that
 * isn't an integer passes through as typed, so validateQuestions reports it in
 * the same shape as a bad value in JSON.
 */
function parseDisplaySecondsFlag(value: string): number | string {
  return /^\s*\d+\s*$/.test(value) ? Number(value) : value;
}

/** Same idea for --selection-limit: validateQuestions reports a bad value. */
function parseSelectionLimitFlag(value: string): number | string {
  return /^\s*\d+\s*$/.test(value) ? Number(value) : value;
}

function progressBar(percent: number, width = 15): string {
  const filled = Math.round((percent / 100) * width);
  const empty = width - filled;
  return `\x1b[36m${'█'.repeat(filled)}${'░'.repeat(empty)}\x1b[0m`;
}

// ── Project name resolver ────────────────────────────────────────────

async function resolveProjectByName(client: HelioClient, name: string): Promise<string> {
  const data = (await client.get('projects', { name })) as {
    projects: { id: string; name: string }[];
  };
  const lower = name.toLowerCase();
  const exact = data.projects.find(p => p.name.toLowerCase() === lower);
  if (exact) return exact.id;

  const partial = data.projects.filter(p => p.name.toLowerCase().includes(lower));
  if (partial.length === 1) return partial[0].id;
  if (partial.length > 1) {
    const names = partial.map(p => `  - ${p.name} (${p.id})`).join('\n');
    throw new Error(`Multiple projects match "${name}":\n${names}\nUse --project-id to specify exactly.`);
  }
  throw new Error(`No project found matching "${name}". Run \`helio-cli projects list\` to see available projects.`);
}

// ── Client-side question validation ──────────────────────────────────

interface QuestionInput {
  type?: string;
  instructions?: string;
  choices?: unknown[];
  /** Preference options (strings or {name, asset_id?, site_link?}). */
  variations?: unknown[];
  /** Never a real field — carried only so validation can reject it by name. */
  asset_ids?: unknown;
  scale_type?: string;
  custom_choices?: unknown[];
  allow_multiple?: boolean;
  /** "Select up to N" on a multi-select multiple_choice question. */
  selection_limit?: unknown;
  randomize_choices?: boolean;
  asset_id?: string;
  site_link?: string;
  categories?: unknown[];
  points?: number;
  points_label?: string;
  random_category_order?: boolean;
  can_skip_cards?: boolean;
  disable_instruction_card?: boolean | null;
  display_seconds?: unknown;
  position?: number;
  followup?: FollowupInput;
  hotspots?: unknown[];
  branching?: unknown[];
  [key: string]: unknown;
}

// UX metric object form: {type, context, sections: [{instructions, asset_id, site_link, followup}]}
interface UxMetricSectionOverride {
  instructions?: string;
  asset_id?: string;
  site_link?: string;
  followup?: FollowupInput;
  [key: string]: unknown;
}

export interface UxMetricObjectInput {
  type: string;
  context?: string;
  sections?: UxMetricSectionOverride[];
  [key: string]: unknown;
}

export type UxMetricEntry = string | UxMetricObjectInput;

export interface ValidationError {
  question: number;
  field: string;
  message: string;
}

// Map PascalCase aliases to canonical snake_case
const TYPE_ALIASES: Record<string, string> = {
  FreeResponse: 'free_response',
  MultipleChoice: 'multiple_choice',
  Likert: 'likert',
  NPS: 'nps',
  Ranking: 'ranking',
  Preference: 'preference',
  Matrix: 'matrix',
  CardSort: 'card_sort',
  PointAllocation: 'point_allocation',
  MaxDiff: 'max_diff',
  ClickTest: 'click_test',
};

const HOTSPOT_PRIORITIES = ['Primary', 'Secondary', 'Tertiary'];

const BRANCH_ACTIONS = ['skip_to_question', 'end_test'];

// Read-only model attrs leaked by GET responses; the API rejects them on
// write, so fail fast client-side with the correct shape.
const LEGACY_FOLLOWUP_KEYS = ['enable_followup', 'followup_question', 'followup_required', 'choice_required_followup'];

const VALID_SCALE_TYPES = [
  'agreement', 'occurrence', 'importance', 'quality', 'comprehension',
  'impression', 'expectations', 'usefulness', 'difficulty', 'likelihood', 'custom',
];

// UX metric types that can be auto-generated via the API.
//
// `click_sections` lists the 0-based indexes of sections the template builds as
// click tests — those are the ones that take an `asset_id` and `hotspots`
// override. `hotspot_scored` marks metrics whose score comes from clicks landing
// inside a hotspot, so a click section with none scores zero however
// participants behave; the API refuses to launch those.
const UX_METRIC_TYPES: Record<string, {
  description: string;
  section_count: number;
  section_types: string;
  default_instructions: string;
  click_sections?: number[];
  hotspot_scored?: boolean;
  /** 0-based section index carrying the "this choice is my brand" flag. */
  brand_choice_section?: number;
  /** Section index -> minimum length, for sections whose choice list you may resize. */
  resizable_choice_sections?: Record<number, number>;
}> = {
  sentiment: {
    description: 'Measures users\' emotional reactions and satisfaction',
    section_count: 1,
    section_types: 'MultipleChoice (8 words, randomized)',
    default_instructions: 'Which of these words best describe your impression of the [product]?',
  },
  feeling: {
    description: 'Measures emotions that a design or product evokes',
    section_count: 1,
    section_types: 'MultipleChoice (8 emotions, max 3 selections, randomized)',
    default_instructions: 'Which of these feelings best describe how you feel about this [product]?',
  },
  appeal: {
    description: 'Captures users\' immediate emotional response to a design',
    section_count: 1,
    section_types: 'Likert (impression)',
    default_instructions: 'What is your overall impression of this [product]?',
  },
  reaction: {
    description: 'Captures users\' immediate emotional response to a design',
    section_count: 1,
    section_types: 'Likert (impression)',
    default_instructions: 'What is your overall impression of this [product]?',
  },
  comprehension: {
    description: 'Measures users\' understanding of product features',
    section_count: 1,
    section_types: 'Likert (comprehension, 4 choices)',
    default_instructions: 'How well did you understand the [product]?',
  },
  frequency: {
    description: 'Measures how often users engage with a product',
    section_count: 1,
    section_types: 'Likert (occurrence)',
    default_instructions: 'How often do you use [product]?',
  },
  loyalty: {
    description: 'Measures likelihood of continued use and recommendations (NPS)',
    section_count: 1,
    section_types: 'NPS (0-10)',
    default_instructions: 'How likely are you to recommend this [product] to a friend or colleague?',
  },
  intent: {
    description: 'Measures likelihood of users taking desired actions',
    section_count: 1,
    section_types: 'MultipleChoice (4 action choices, randomized)',
    default_instructions: 'Imagine you need to do [some action]. What would you most likely do next?',
  },
  desirability: {
    description: 'Measures users\' level of interest in a product or feature',
    section_count: 2,
    section_types: 'MultipleChoice (8 words, randomized) + Likert (likelihood)',
    default_instructions: 'What impressions does this product give you? + How likely would you be to purchase this [product]?',
  },
  usefulness: {
    description: 'Evaluates how well a product serves its purpose',
    section_count: 2,
    section_types: 'Likert (agreement) + Likert (agreement)',
    default_instructions: 'This [product] is useful. + This [product] makes the things I want to accomplish easier to get done.',
  },
  expectations: {
    description: 'Measures alignment between experience and user expectations',
    section_count: 2,
    section_types: 'FreeResponse + Likert (expectations)',
    default_instructions: 'What did you expect [product] to do before using it? + How well did [product] meet your expectations?',
  },
  engagement: {
    description: 'Measures active and meaningful product interactions',
    section_count: 1,
    section_types: 'ClickTest',
    default_instructions: 'Click where you would go first on this page.',
    click_sections: [0],
    hotspot_scored: true,
  },
  success: {
    description: 'Measures achievement of intended user goals',
    section_count: 1,
    section_types: 'ClickTest',
    default_instructions: 'Click where you would go to [take action] on this page.',
    click_sections: [0],
    hotspot_scored: true,
  },
  usability: {
    description: 'Measures ease of learning and effective product usage',
    section_count: 3,
    section_types: 'ClickTest x3 (one task per section)',
    default_instructions: 'Click where you would go to [take action] on this page. (x3)',
    click_sections: [0, 1, 2],
    hotspot_scored: true,
  },
  satisfaction: {
    description: 'Measures satisfaction after completing specific tasks',
    section_count: 2,
    section_types: 'ClickTest + Likert (impression)',
    default_instructions: 'Click where you would go to find the contact information for this company. + How did you feel about completing this task?',
    click_sections: [0],
    hotspot_scored: true,
  },
  brand_score: {
    description: 'Measures brand recognition and customer advocacy',
    section_count: 3,
    section_types: 'MultipleChoice (market recognition, resizable) + MultipleChoice (8 impressions, fixed) + NPS',
    default_instructions: 'Which of these apps do you currently have downloaded on your device? + What impressions does this page give you? + How likely is it that you would recommend our product to a friend or colleague?',
    brand_choice_section: 0,
    resizable_choice_sections: { 0: 2 },
  },
};

const VALID_UX_METRIC_TYPE_NAMES = Object.keys(UX_METRIC_TYPES);

// Types the API still can't build, with the reason each one is out. Mirrors
// EXCLUDED_UX_METRIC_TYPES in Api::Public::V1::GenericTestsController.
const EXCLUDED_UX_METRIC_TYPES: Record<string, string> = {
  completion: 'is built from a Figma prototype section, which cannot be created via the API',
  effort: 'is built from a Figma prototype section, which cannot be created via the API',
};

export function validateUxMetrics(metrics: unknown): ValidationError[] {
  const errors: ValidationError[] = [];

  if (!Array.isArray(metrics)) {
    errors.push({ question: 0, field: 'ux_metrics', message: 'Must be an array of metric type strings' });
    return errors;
  }

  for (let i = 0; i < metrics.length; i++) {
    const entry = metrics[i];
    const m: unknown = typeof entry === 'string' ? entry : (entry as { type?: unknown } | null)?.type;

    if (typeof m !== 'string' || !m) {
      errors.push({
        question: 0,
        field: `ux_metrics[${i}]`,
        message: 'Each entry must be a string or an object with a "type"',
      });
      continue;
    }

    // Own-property checks: a bare `OBJ[m]` lookup treats inherited keys
    // ("constructor", "toString", "__proto__") as present and garbles the error.
    const excludedReason = Object.hasOwn(EXCLUDED_UX_METRIC_TYPES, m) ? EXCLUDED_UX_METRIC_TYPES[m] : undefined;
    if (excludedReason) {
      errors.push({
        question: 0,
        field: `ux_metrics[${i}]`,
        message: `"${m}" ${excludedReason}. Valid types: ${VALID_UX_METRIC_TYPE_NAMES.join(', ')}`,
      });
      continue;
    }

    const spec = Object.hasOwn(UX_METRIC_TYPES, m) ? UX_METRIC_TYPES[m] : undefined;
    if (!spec) {
      errors.push({
        question: 0,
        field: `ux_metrics[${i}]`,
        message: `Unknown metric type "${m}". Valid types: ${VALID_UX_METRIC_TYPE_NAMES.join(', ')}`,
      });
      continue;
    }

    if (typeof entry === 'object' && entry !== null) {
      validateUxMetricSectionOverrides(
        (entry as UxMetricObjectInput).sections,
        m,
        spec,
        `ux_metrics[${i}]`,
        errors,
      );
    }
  }

  // Repeated metric types are deliberately allowed: every instance owns its own
  // sections and is scored independently, which is what a multi-screen flow
  // measuring `expectations` on each screen needs. The web editor has always
  // permitted this; the API used to reject it and no longer does.

  return errors;
}

/**
 * Metrics that will launch but measure nothing as configured. Not errors: the
 * API accepts them at create, and you can still fill in the missing piece with
 * `edit-question` before sending. `tests validate` is what finally refuses.
 *
 * The bare string form (`--ux-metrics success`) is the easy way to hit this —
 * it looks complete and scores zero.
 */
export function uxMetricWarnings(metrics: unknown): string[] {
  if (!Array.isArray(metrics)) return [];

  const warnings: string[] = [];
  for (const entry of metrics) {
    const type = typeof entry === 'string' ? entry : (entry as { type?: unknown } | null)?.type;
    if (typeof type !== 'string') continue;
    if (!Object.hasOwn(UX_METRIC_TYPES, type)) continue;
    const spec = UX_METRIC_TYPES[type];

    const sections = (typeof entry === 'object' && entry !== null
      ? (entry as UxMetricObjectInput).sections
      : undefined) ?? [];

    if (spec.hotspot_scored) {
      const missing = (spec.click_sections ?? []).filter(idx => {
        const o = sections[idx] as Record<string, unknown> | undefined;
        return !Array.isArray(o?.hotspots) || (o.hotspots as unknown[]).length === 0;
      });
      if (missing.length) {
        warnings.push(
          `${type} scores clicks that land inside a hotspot — sections[${missing.join('], sections[')}] have none and will score zero. Add hotspots (and an image asset_id) via --ux-metrics-json, or with edit-question --hotspots before sending.`,
        );
      }
    }

    if (spec.brand_choice_section !== undefined) {
      const o = sections[spec.brand_choice_section] as Record<string, unknown> | undefined;
      if (o?.brand_choice === undefined) {
        warnings.push(
          `${type} reads its recognition score off the choice flagged as your brand — none is marked, so it will score zero. Set brand_choice on sections[${spec.brand_choice_section}], or use edit-question --brand-choice before sending.`,
        );
      }
    }
  }
  return warnings;
}

/**
 * Without --type, edit-question is a UX metric section edit. Aimed at a
 * regular question, the API answers "no question type found", which doesn't
 * say what to do next. Returns a clearer error, or null to keep the original.
 */
export function regularQuestionNeedsTypeHint(err: unknown, question: QuestionInput): Error | null {
  if (question.type) return null;
  if (!(err instanceof HelioApiError) || !/no question type found/i.test(err.message)) return null;
  return new Error(
    'This is a regular question, so edit-question needs --type and the rest of its fields: it rebuilds the question from the flags given. ' +
      'Read them from `tests preview <id> --output json` (questions[] uses the same keys) and pass them again with your change. ' +
      'Without --type, edit-question only edits UX metric sections.',
  );
}

/**
 * Per-section overrides on the UX metric object form. Beyond shape, these catch
 * the two ways an override silently produces a metric that scores zero: a
 * hotspot-scored click section with no hotspots, and a brand_score whose brand
 * choice is never marked.
 */
function validateUxMetricSectionOverrides(
  sections: unknown,
  metricType: string,
  spec: (typeof UX_METRIC_TYPES)[string],
  field: string,
  errors: ValidationError[],
): void {
  if (sections === undefined) return;

  if (!Array.isArray(sections)) {
    errors.push({ question: 0, field: `${field}.sections`, message: 'Must be an array of section override objects' });
    return;
  }

  if (sections.length > spec.section_count) {
    errors.push({
      question: 0,
      field: `${field}.sections`,
      message: `${sections.length} section overrides supplied but ${metricType} has ${spec.section_count} section${spec.section_count === 1 ? '' : 's'}`,
    });
    return;
  }

  const clickSections = spec.click_sections ?? [];

  for (let s = 0; s < sections.length; s++) {
    const overrides = sections[s] as Record<string, unknown> | null;
    const sectionField = `${field}.sections[${s}]`;

    if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) {
      errors.push({ question: 0, field: sectionField, message: 'Must be an object' });
      continue;
    }

    // null too: the override path 400s on anything but true or false.
    if ('disable_instruction_card' in overrides && typeof overrides.disable_instruction_card !== 'boolean') {
      errors.push({ question: 0, field: `${sectionField}.disable_instruction_card`, message: 'Must be true or false' });
    }

    // The metric template builder never reads it, so the API would drop it.
    if (overrides.display_seconds != null) {
      errors.push({
        question: 0,
        field: `${sectionField}.display_seconds`,
        message: 'The image display timer is not applied to UX metric sections through the API — set it in the Helio editor',
      });
    }

    if (overrides.hotspots !== undefined) {
      if (!clickSections.includes(s)) {
        errors.push({
          question: 0,
          field: `${sectionField}.hotspots`,
          message: clickSections.length
            ? `hotspots only apply to click test sections — on ${metricType} those are sections[${clickSections.join('], sections[')}]`
            : `hotspots only apply to click test sections, and ${metricType} has none`,
        });
      } else if (!Array.isArray(overrides.hotspots)) {
        errors.push({ question: 0, field: `${sectionField}.hotspots`, message: 'Must be an array of hotspot objects' });
      } else {
        validateHotspots(overrides.hotspots, 0, `${sectionField}.hotspots`, errors);
      }
    }

    if (overrides.choices !== undefined) {
      if (!Array.isArray(overrides.choices)) {
        errors.push({ question: 0, field: `${sectionField}.choices`, message: 'Must be an array of strings' });
      } else {
        validateStringItems(overrides.choices, `${sectionField}.choices`, 0, errors);
        const min = spec.resizable_choice_sections?.[s];
        if (min !== undefined && overrides.choices.length < min) {
          errors.push({
            question: 0,
            field: `${sectionField}.choices`,
            message: `Needs at least ${min} choices`,
          });
        }
      }
    }

    if (overrides.brand_choice !== undefined) {
      if (spec.brand_choice_section !== s) {
        errors.push({
          question: 0,
          field: `${sectionField}.brand_choice`,
          message: spec.brand_choice_section === undefined
            ? `brand_choice only applies to brand_score, not ${metricType}`
            : `brand_choice only applies to the ${metricType} market recognition section (sections[${spec.brand_choice_section}])`,
        });
      } else if (!Number.isInteger(overrides.brand_choice)) {
        errors.push({ question: 0, field: `${sectionField}.brand_choice`, message: 'Must be a 0-based choice index' });
      } else {
        const idx = overrides.brand_choice as number;
        const choiceCount = Array.isArray(overrides.choices) ? overrides.choices.length : undefined;
        if (idx < 0 || (choiceCount !== undefined && idx >= choiceCount)) {
          errors.push({
            question: 0,
            field: `${sectionField}.brand_choice`,
            message: choiceCount === undefined
              ? 'Must be a 0-based index into the section\'s choices'
              : `Must be a 0-based index into this section's ${choiceCount} choices`,
          });
        }
      }
    }
  }

  // Missing hotspots / brand_choice are NOT errors here — the API accepts a
  // metric without them and you can fill them in with edit-question before
  // sending. uxMetricWarnings() surfaces them; `tests validate` is the gate.
}

/** Keys the API reads off one preference option. Everything else is dropped. */
const PREFERENCE_OPTION_KEYS = new Set(['name', 'text', 'asset_id', 'site_link']);

/** Loose on purpose: the API owns "does this asset exist and is it an image". */
function looksLikeAssetId(value: unknown): boolean {
  if (typeof value === 'number') return Number.isInteger(value) && value > 0;
  return typeof value === 'string' && value.trim() !== '';
}

/**
 * A preference question's options are PreferenceVariation records — one
 * full-size image each — not the Choice records every other type uses. That is
 * why GET /tests/:id has always read them back under `variations`, and why
 * mirroring a GET into a write payload used to fail with `choices missing for
 * preference`. Since the 2026-08-23 API release `variations` is the canonical
 * write key and carries an image per option; `choices` survives as a legacy
 * alias, and passing both is a 400.
 *
 * Errors are named for whichever key the caller actually used, so the field
 * path points into the payload in front of them rather than at the key we
 * would have preferred.
 */
function validatePreferenceVariations(q: QuestionInput, num: number, errors: ValidationError[]): void {
  const hasVariations = q.variations !== undefined;
  const hasChoices = q.choices !== undefined;

  if (hasVariations && hasChoices) {
    errors.push({
      question: num,
      field: 'variations',
      message:
        'Pass variations or choices for preference, not both. variations is canonical; choices is a legacy alias.',
    });
    return;
  }

  // Pre-2026-08-23 scripts paired option strings with a parallel asset_ids
  // array. The API took it with a 200 and ignored it, so every variation came
  // back imageless — exactly the silent failure worth naming.
  if (q.asset_ids !== undefined) {
    errors.push({
      question: num,
      field: 'asset_ids',
      message: 'Not a preference field (it was silently ignored) — put asset_id on each variation instead',
    });
  }

  const field = hasChoices ? 'choices' : 'variations';
  const items = hasChoices ? q.choices : q.variations;

  if (!Array.isArray(items) || items.length < 2) {
    errors.push({
      question: num,
      // Names the key in front of the caller, defaulting to the canonical one
      // when they supplied neither.
      field,
      message: 'Required: array of at least 2 options, each a name string or {name, asset_id?, site_link?}',
    });
    return;
  }

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const itemField = `${field}[${i}]`;

    if (typeof item === 'string') {
      if (!item.trim()) {
        errors.push({ question: num, field: itemField, message: 'Needs a name (non-empty string)' });
      }
      continue;
    }

    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      errors.push({
        question: num,
        field: itemField,
        message: 'Each option must be a name string or an object {name, asset_id?, site_link?}',
      });
      continue;
    }

    const option = item as Record<string, unknown>;
    const name = option.name ?? option.text;
    if (typeof name !== 'string' || !name.trim()) {
      errors.push({ question: num, field: itemField, message: 'Needs a name (or text) — a non-empty string' });
    }
    if (option.asset_id !== undefined && !looksLikeAssetId(option.asset_id)) {
      errors.push({
        question: num,
        field: `${itemField}.asset_id`,
        message: 'Must be an image asset id (from `assets upload`, or `assets list --type image`)',
      });
    }
    if (option.site_link !== undefined && (typeof option.site_link !== 'string' || !option.site_link.trim())) {
      errors.push({ question: num, field: `${itemField}.site_link`, message: 'Must be a non-empty URL string' });
    }

    // One error per option, not per key: a payload mirrored back from a GET
    // carries a dozen read-only fields, and listing them once says "this came
    // from a read" far more clearly than a dozen identical lines.
    const extras = Object.keys(option).filter(k => !PREFERENCE_OPTION_KEYS.has(k));
    if (extras.length > 0) {
      errors.push({
        question: num,
        field: itemField,
        message: `Not accepted on an option and silently dropped: ${extras.join(', ')}. Keys are name (or text), asset_id, site_link.`,
      });
    }
  }
}

function validateStringItems(items: unknown[], field: string, questionNum: number, errors: ValidationError[]): void {
  for (let i = 0; i < items.length; i++) {
    if (typeof items[i] !== 'string' || !(items[i] as string).trim()) {
      errors.push({
        question: questionNum,
        field: `${field}[${i}]`,
        message: 'Each item must be a non-empty string',
      });
    }
  }
}

// `standalone` marks a single question being added or edited on an existing
// test, where the array index says nothing about the question's real number.
// Forward-only branching can only be checked when that number is known — from
// the array position on create, or an explicit --position on add-question.
export function validateQuestions(
  questions: unknown,
  opts: { standalone?: boolean } = {},
): ValidationError[] {
  const errors: ValidationError[] = [];

  if (!Array.isArray(questions)) {
    errors.push({ question: 0, field: 'questions', message: 'Must be a JSON array' });
    return errors;
  }

  if (questions.length === 0) {
    errors.push({ question: 0, field: 'questions', message: 'At least one question is required' });
    return errors;
  }

  for (let i = 0; i < questions.length; i++) {
    const q = questions[i] as QuestionInput;
    const num = i + 1;

    if (!q || typeof q !== 'object') {
      errors.push({ question: num, field: 'question', message: 'Must be an object' });
      continue;
    }

    // Type validation
    if (!q.type) {
      errors.push({ question: num, field: 'type', message: 'Required' });
      continue;
    }

    const canonical = TYPE_ALIASES[q.type] ?? q.type;
    const schema = QUESTION_TYPES[canonical as keyof typeof QUESTION_TYPES];

    if (!schema) {
      const creatableTypes = Object.entries(QUESTION_TYPES)
        .filter(([, s]) => s.creatable)
        .map(([k]) => k)
        .join(', ');
      errors.push({
        question: num,
        field: 'type',
        message: `Unknown type "${q.type}". Creatable types: ${creatableTypes}`,
      });
      continue;
    }

    if (!schema.creatable) {
      errors.push({
        question: num,
        field: 'type',
        message: `"${q.type}" can only be created via the UI, not the API`,
      });
      continue;
    }

    // Instructions validation
    if (!q.instructions || typeof q.instructions !== 'string' || !q.instructions.trim()) {
      errors.push({ question: num, field: 'instructions', message: 'Required (non-empty string)' });
    }

    // Legacy followup attrs copied from GET responses don't work on write
    for (const key of LEGACY_FOLLOWUP_KEYS) {
      if (key in q) {
        errors.push({
          question: num,
          field: key,
          message: 'Read-only report field. Use followup: {"question": "...", "required": true, "for_choices": [0]} instead',
        });
      }
    }

    // A stimulus rides on the question's one variation. The API 400s it where
    // there is no such slot rather than dropping it, so say the same thing
    // here — and point preference at the key that does carry its images.
    if (isPresent(q.asset_id) && !STIMULUS_ASSET_TYPES.has(canonical)) {
      errors.push({
        question: num,
        field: 'asset_id',
        message:
          canonical === 'preference'
            ? 'Not a preference field — the images are the options: set asset_id on each option in variations instead'
            : `${canonical} has no stimulus slot, so it cannot carry an asset_id`,
      });
    }

    // Unlike asset_id, a misplaced site_link is still a silent drop upstream.
    if (isPresent(q.site_link) && !SITE_LINK_TYPES.has(canonical)) {
      errors.push({
        question: num,
        field: 'site_link',
        message:
          canonical === 'preference'
            ? 'Not a preference field — set site_link on each option in variations instead'
            : `Only free_response and click_test questions save a site_link — on ${canonical} the API drops it`,
      });
    }

    if (q.disable_instruction_card != null && typeof q.disable_instruction_card !== 'boolean') {
      errors.push({ question: num, field: 'disable_instruction_card', message: 'Must be true or false' });
    }

    validateSelectionLimit(q, canonical, num, errors);

    validateDisplaySeconds(q, canonical, num, errors);

    // Type-specific validation
    if (canonical === 'multiple_choice') {
      if (!Array.isArray(q.choices) || q.choices.length < 2) {
        errors.push({
          question: num,
          field: 'choices',
          message: 'Required: array of at least 2 choice strings',
        });
      } else {
        for (let c = 0; c < q.choices.length; c++) {
          if (typeof q.choices[c] !== 'string' || !(q.choices[c] as string).trim()) {
            errors.push({
              question: num,
              field: `choices[${c}]`,
              message: 'Each choice must be a non-empty string',
            });
          }
        }
      }
    }

    if (canonical === 'likert') {
      if (!q.scale_type) {
        errors.push({ question: num, field: 'scale_type', message: `Required. Valid values: ${VALID_SCALE_TYPES.join(', ')}` });
      } else if (!VALID_SCALE_TYPES.includes(q.scale_type)) {
        errors.push({
          question: num,
          field: 'scale_type',
          message: `Invalid "${q.scale_type}". Valid values: ${VALID_SCALE_TYPES.join(', ')}`,
        });
      } else if (q.scale_type === 'custom') {
        if (!Array.isArray(q.custom_choices) || ![4, 5].includes(q.custom_choices.length)) {
          errors.push({
            question: num,
            field: 'custom_choices',
            message: 'Required when scale_type is "custom": array of exactly 4 or 5 labels',
          });
        } else if (!q.custom_choices.every(c => typeof c === 'string' && (c as string).trim())) {
          errors.push({
            question: num,
            field: 'custom_choices',
            message: 'Each custom choice must be a non-empty string',
          });
        }
      }
    }

    if (canonical === 'ranking') {
      if (!Array.isArray(q.choices) || q.choices.length < 3) {
        errors.push({
          question: num,
          field: 'choices',
          message: 'Required: array of at least 3 choice strings',
        });
      } else {
        validateStringItems(q.choices, 'choices', num, errors);
      }
    }

    if (canonical === 'preference') {
      validatePreferenceVariations(q, num, errors);
    } else if (q.variations !== undefined) {
      // `variations` on any other type is a 400 upstream rather than a silent
      // drop, so say the same thing here and name the key that type does take.
      errors.push({
        question: num,
        field: 'variations',
        message: `variations is preference-only — ${canonical} takes its options as choices`,
      });
    }

    if (canonical === 'matrix') {
      if (!Array.isArray(q.choices) || q.choices.length < 1) {
        errors.push({
          question: num,
          field: 'choices',
          message: 'Required: array of at least 1 choice string (row labels)',
        });
      } else {
        validateStringItems(q.choices, 'choices', num, errors);
      }
      if (!Array.isArray(q.categories) || q.categories.length < 2) {
        errors.push({
          question: num,
          field: 'categories',
          message: 'Required: array of at least 2 category strings (column labels)',
        });
      } else {
        validateStringItems(q.categories, 'categories', num, errors);
      }
    }

    if (canonical === 'card_sort') {
      if (!Array.isArray(q.choices) || q.choices.length < 2) {
        errors.push({
          question: num,
          field: 'choices',
          message: 'Required: array of at least 2 choice strings (cards)',
        });
      } else {
        validateStringItems(q.choices, 'choices', num, errors);
      }
      if (!Array.isArray(q.categories) || q.categories.length < 2) {
        errors.push({
          question: num,
          field: 'categories',
          message: 'Required: array of at least 2 category strings',
        });
      } else {
        validateStringItems(q.categories, 'categories', num, errors);
      }
    }

    if (canonical === 'point_allocation') {
      if (!Array.isArray(q.choices) || q.choices.length < 2) {
        errors.push({
          question: num,
          field: 'choices',
          message: 'Required: array of at least 2 choice strings',
        });
      } else {
        validateStringItems(q.choices, 'choices', num, errors);
      }
    }

    if (canonical === 'max_diff') {
      if (!Array.isArray(q.choices) || q.choices.length < 4) {
        errors.push({
          question: num,
          field: 'choices',
          message: 'Required: array of at least 4 choice strings',
        });
      } else {
        validateStringItems(q.choices, 'choices', num, errors);
      }
    }

    if (q.branching !== undefined) {
      const ownNumber = opts.standalone
        ? typeof q.position === 'number'
          ? q.position
          : undefined
        : num;
      validateBranching(q, num, errors, {
        ownNumber,
        // On create, questions are identified by number only and the whole set
        // is known, so both ends of the valid target range are checkable.
        totalQuestions: opts.standalone ? undefined : questions.length,
        allowSectionId: opts.standalone === true,
      });
    }

    if (canonical === 'click_test') {
      if (q.asset_id === undefined || q.asset_id === null || q.asset_id === '') {
        errors.push({
          question: num,
          field: 'asset_id',
          message: 'Required: image asset id (upload via `assets upload`)',
        });
      }
      if (q.hotspots !== undefined) {
        if (!Array.isArray(q.hotspots)) {
          errors.push({ question: num, field: 'hotspots', message: 'Must be an array of hotspot objects' });
        } else {
          validateHotspots(q.hotspots, num, 'hotspots', errors);
        }
      }
    }
  }

  return errors;
}

// Names an agent reaches for when it wants "select up to N". GET /tests/:id
// returns choice_selection_limit, which makes it look writable; none of these
// is, and the API drops them without an error.
const SELECTION_LIMIT_ALIASES = ['choice_selection_limit', 'max_selections', 'max_choices', 'selection_max'];

/**
 * "Select up to N" on a multiple choice question, checked the way the API
 * does (ZURB-4589): multiple_choice only, multi-select only, and 2 to the
 * number of choices. One answer is what a single-select question already is.
 */
function validateSelectionLimit(q: QuestionInput, canonical: string, num: number, errors: ValidationError[]): void {
  for (const alias of SELECTION_LIMIT_ALIASES) {
    if (alias in q) {
      errors.push({
        question: num,
        field: alias,
        message: 'Not a write field, so the API would drop it. For "select up to N" send selection_limit: N with allow_multiple: true',
      });
    }
  }

  const limit = q.selection_limit;
  if (limit == null) return;
  if (canonical !== 'multiple_choice') {
    errors.push({ question: num, field: 'selection_limit', message: 'Only multiple_choice questions take a selection limit' });
    return;
  }
  if (typeof limit !== 'number' || !Number.isInteger(limit)) {
    errors.push({ question: num, field: 'selection_limit', message: 'Must be a whole number' });
    return;
  }
  if (q.allow_multiple !== true) {
    errors.push({
      question: num,
      field: 'selection_limit',
      message: 'Needs allow_multiple: true. A single-select question already allows one answer',
    });
    return;
  }
  // The API counts the choices as sent (choices.length), so this does too:
  // ["a", "A", "b"] takes a limit of 3.
  const count = Array.isArray(q.choices) ? q.choices.length : null;
  if (limit < 2 || (count != null && limit > count)) {
    errors.push({
      question: num,
      field: 'selection_limit',
      message: `Must be between 2 and the number of choices${count != null ? ` (${count})` : ''}`,
    });
  }
}

/**
 * The image display timer, in the order the API checks it: the type, then the
 * duration, then an asset to hide. null means "always show the image" and is
 * fine anywhere. Whether the asset is an image (video and audio 400) is left to
 * the server, which can see it.
 */
function validateDisplaySeconds(q: QuestionInput, canonical: string, num: number, errors: ValidationError[]): void {
  const raw = q.display_seconds;
  if (raw == null) return;

  if (!TIMED_QUESTION_TYPES.has(canonical)) {
    errors.push({
      question: num,
      field: 'display_seconds',
      message: `The image display timer is not supported on ${canonical} — its take screen never hides the image. It applies to ${[...TIMED_QUESTION_TYPES].join(', ')}`,
    });
    return;
  }

  // The API parses the raw value as an integer, so "10" counts and 10.0 doesn't.
  const seconds =
    typeof raw === 'number' ? raw : typeof raw === 'string' && /^\s*\d+\s*$/.test(raw) ? Number(raw) : NaN;
  if (!(DISPLAY_SECONDS_OPTIONS as readonly number[]).includes(seconds)) {
    errors.push({
      question: num,
      field: 'display_seconds',
      message: 'Must be 5, 10 or 15 (seconds) — the only durations the editor can show — or null to always show the image',
    });
  }

  if (!isPresent(q.asset_id)) {
    errors.push({
      question: num,
      field: 'display_seconds',
      message: 'Needs an image asset_id on the same question — the timer hides the image, so there has to be one',
    });
  }
}

/**
 * Hotspot geometry, shared by click_test questions and by the click sections a
 * UX metric template generates, so both reject the same malformed rectangles.
 * Coordinates are relative to the image (0-1) and x/y are the top-left corner.
 */
function validateHotspots(
  hotspots: unknown[],
  questionNum: number,
  field: string,
  errors: ValidationError[],
): void {
  for (let h = 0; h < hotspots.length; h++) {
    const hotspot = hotspots[h] as Record<string, unknown>;
    if (!hotspot || typeof hotspot !== 'object' || Array.isArray(hotspot)) {
      errors.push({ question: questionNum, field: `${field}[${h}]`, message: 'Must be an object' });
      continue;
    }

    for (const key of ['x', 'y', 'width', 'height']) {
      const value = hotspot[key];
      if (typeof value !== 'number') {
        errors.push({
          question: questionNum,
          field: `${field}[${h}].${key}`,
          message: 'Required: number relative to the image (0-1)',
        });
      } else if (key === 'x' || key === 'y' ? value < 0 || value > 1 : value <= 0 || value > 1) {
        errors.push({
          question: questionNum,
          field: `${field}[${h}].${key}`,
          message: key === 'x' || key === 'y' ? 'Must be between 0 and 1' : 'Must be greater than 0 and at most 1',
        });
      }
    }

    // The editor confines dragging and resizing to the image, so a rectangle
    // hanging off the edge is a caller error rather than something to clamp.
    const { x, y, width, height } = hotspot as Record<string, number>;
    if ([x, y, width, height].every(v => typeof v === 'number')) {
      if (x + width > 1 || y + height > 1) {
        errors.push({
          question: questionNum,
          field: `${field}[${h}]`,
          message: 'Extends past the image — x + width and y + height must each be at most 1',
        });
      }
    }

    if (hotspot.priority !== undefined && !HOTSPOT_PRIORITIES.includes(hotspot.priority as string)) {
      errors.push({
        question: questionNum,
        field: `${field}[${h}].priority`,
        message: `Must be one of: ${HOTSPOT_PRIORITIES.join(', ')}`,
      });
    }
  }
}

interface BranchingContext {
  ownNumber?: number;
  totalQuestions?: number;
  allowSectionId: boolean;
}

function validateBranching(
  q: QuestionInput,
  num: number,
  errors: ValidationError[],
  ctx: BranchingContext,
): void {
  const { ownNumber, totalQuestions, allowSectionId } = ctx;
  const canonical = TYPE_ALIASES[q.type ?? ''] ?? q.type;
  if (canonical !== 'multiple_choice') {
    errors.push({ question: num, field: 'branching', message: 'Only supported on multiple_choice questions' });
    return;
  }
  if (q.allow_multiple === true) {
    errors.push({ question: num, field: 'branching', message: 'Requires single-select (remove allow_multiple)' });
    return;
  }
  if (q.followup !== undefined) {
    errors.push({ question: num, field: 'branching', message: 'Branching and followup are mutually exclusive' });
    return;
  }
  if (!Array.isArray(q.branching)) {
    errors.push({ question: num, field: 'branching', message: 'Must be an array of branch objects' });
    return;
  }

  const choicesCount = Array.isArray(q.choices) ? q.choices.length : 0;
  const seen = new Set<number>();
  for (let b = 0; b < q.branching.length; b++) {
    const entry = q.branching[b] as Record<string, unknown>;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      errors.push({ question: num, field: `branching[${b}]`, message: 'Must be an object' });
      continue;
    }
    const choice = entry.choice;
    if (typeof choice !== 'number' || choice < 0 || choice >= choicesCount) {
      errors.push({
        question: num,
        field: `branching[${b}].choice`,
        message: `Must be a 0-based choice index (0-${choicesCount - 1})`,
      });
    } else if (seen.has(choice)) {
      errors.push({ question: num, field: `branching[${b}].choice`, message: `Duplicate branch for choice ${choice}` });
    } else {
      seen.add(choice);
    }

    if (!BRANCH_ACTIONS.includes(entry.action as string)) {
      errors.push({
        question: num,
        field: `branching[${b}].action`,
        message: `Must be one of: ${BRANCH_ACTIONS.join(', ')}`,
      });
      continue;
    }
    if (entry.action === 'skip_to_question') {
      const hasQuestion = entry.question !== undefined;
      const hasSectionId = entry.section_id !== undefined;
      if (hasSectionId && !allowSectionId) {
        // Sections don't exist yet at create time, so the API takes question
        // numbers only there.
        errors.push({
          question: num,
          field: `branching[${b}].section_id`,
          message: 'Use question numbers (not section_id) when creating a test',
        });
      } else if (hasQuestion === hasSectionId) {
        errors.push({
          question: num,
          field: `branching[${b}]`,
          message: allowSectionId
            ? 'skip_to_question needs exactly one of question (1-based number) or section_id'
            : 'skip_to_question needs a question (1-based number)',
        });
      } else if (hasQuestion && (typeof entry.question !== 'number' || entry.question < 1)) {
        errors.push({
          question: num,
          field: `branching[${b}].question`,
          message: 'Must be a positive 1-based question number',
        });
      } else if (hasQuestion && ownNumber !== undefined && (entry.question as number) <= ownNumber) {
        const upper = totalQuestions !== undefined ? `${ownNumber + 1}-${totalQuestions}` : `after ${ownNumber}`;
        errors.push({
          question: num,
          field: `branching[${b}].question`,
          message: `Skips are forward-only: must target a later question (${upper}), got ${entry.question}`,
        });
      } else if (
        hasQuestion &&
        totalQuestions !== undefined &&
        (entry.question as number) > totalQuestions
      ) {
        errors.push({
          question: num,
          field: `branching[${b}].question`,
          message: `No question ${entry.question} — this test has ${totalQuestions}`,
        });
      }
      if (entry.message !== undefined || entry.redirect_url !== undefined) {
        errors.push({
          question: num,
          field: `branching[${b}]`,
          message: 'message/redirect_url only apply to end_test',
        });
      }
    }
    if (entry.action === 'end_test' && (entry.question !== undefined || entry.section_id !== undefined)) {
      errors.push({
        question: num,
        field: `branching[${b}]`,
        message: 'question/section_id only apply to skip_to_question',
      });
    }
  }
}

function parseFollowupForChoices(items: string[] | undefined): number[] | undefined {
  if (!items) return undefined;
  return items.map(p => {
    const n = Number(p);
    if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) {
      throw new Error(`--followup-for-choices must be non-negative integers, got "${p}"`);
    }
    return n;
  });
}

interface FollowupFlagOpts {
  followup?: string;
  followupRequired?: boolean;
  followupForChoices?: string[];
}

export function buildFollowupFromFlags(cmdOpts: FollowupFlagOpts): FollowupInput | undefined {
  if (!cmdOpts.followup) {
    if (cmdOpts.followupRequired || cmdOpts.followupForChoices) {
      throw new Error('The --followup-required and --followup-for-choices flags require --followup.');
    }
    return undefined;
  }
  const followup: FollowupInput = { question: cmdOpts.followup };
  if (cmdOpts.followupRequired) followup.required = true;
  const forChoices = parseFollowupForChoices(cmdOpts.followupForChoices);
  if (forChoices) followup.for_choices = forChoices;
  return followup;
}

// Bounds-check --followup-for-choices against the question's own choices when
// they're known client-side (Likert scales resolve server-side, so skip those).
export function assertFollowupChoicesInRange(followup: FollowupInput | undefined, choices: unknown): void {
  if (!followup?.for_choices || !Array.isArray(choices)) return;
  // parseFollowupForChoices already guarantees non-negative integers on the
  // flag path; re-check here so the helper stays safe for any future caller.
  const outOfRange = followup.for_choices.filter(p => !Number.isInteger(p) || p < 0 || p >= choices.length);
  if (outOfRange.length > 0) {
    throw new Error(
      `--followup-for-choices positions out of range for ${choices.length} choices: ${outOfRange.join(', ')}`,
    );
  }
}

// ── Audience config validation ───────────────────────────────────────
// Mirrors the 2026-08 POST/PATCH /tests contract so --dry-run catches what
// used to be a launch-time 400: audiences is required for advanced and
// customer_list, ignored server-side for open (the old silent-failure trap —
// the CLI errors instead), rejected for basic/targeted; demographics is
// required for targeted, optional for advanced, rejected elsewhere.

export const AUDIENCE_TYPES = ['open', 'basic', 'targeted', 'advanced', 'customer_list'] as const;
export const DEMOGRAPHIC_KEYS = ['gender', 'age', 'income', 'education', 'continent', 'country'] as const;

/** The only audience types the editor offers "+ Exclude Participants" on. */
export const PANEL_AUDIENCE_TYPES = ['basic', 'targeted', 'advanced'] as const;

/** The editor's own cap (`canAddExclusion`). internal_group accounts get 30. */
export const MAX_EXCLUDE_TEST_IDS = 5;

/**
 * What the CLI can judge about `exclude_test_ids` without knowing the account.
 *
 * The API applies three gates: the account's `beta_group` flag, panel
 * audiences only, and a per-test cap of 5 (30 for `internal_group`). Only the
 * middle one is visible from here, and only when the audience type is part of
 * the same request — on `tests update --exclude-tests` alone the quota keeps
 * whatever type it already has, so that check is left to the server.
 *
 * Clearing the list is exempt from every gate upstream so a test can always be
 * undone; `--clear-exclude-tests` therefore never reaches this function.
 */
export function validateExcludeTestIds(config: {
  excludeTestIds?: string[];
  /** Only when the same request sets it — otherwise the panel gate is skipped. */
  audienceType?: string;
  /** The test being updated, so it can be caught excluding itself. */
  testId?: string;
}): string[] {
  const { excludeTestIds, audienceType, testId } = config;
  if (!excludeTestIds || excludeTestIds.length === 0) return [];

  const errors: string[] = [];

  if (audienceType && !(PANEL_AUDIENCE_TYPES as readonly string[]).includes(audienceType)) {
    errors.push(
      `--exclude-tests applies to panel audiences only (${PANEL_AUDIENCE_TYPES.join(', ')}); --audience-type ${audienceType} recruits from ${
        audienceType === 'open' ? 'a share link' : 'your own customer lists'
      }, where the editor offers no exclusions either`,
    );
  }

  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (let i = 0; i < excludeTestIds.length; i++) {
    const id = excludeTestIds[i];
    if (typeof id !== 'string' || !id.trim()) {
      errors.push(`--exclude-tests[${i}] must be a non-empty test id (a test uuid, or its report_uuid)`);
      continue;
    }
    if (seen.has(id)) duplicates.add(id);
    seen.add(id);
  }

  if (duplicates.size > 0) {
    errors.push(`--exclude-tests names the same test more than once: ${[...duplicates].join(', ')}`);
  }

  if (testId && seen.has(testId)) {
    errors.push(
      `--exclude-tests cannot exclude the test itself (${testId}) — exclusion is about who took a DIFFERENT test`,
    );
  }

  return errors;
}

/**
 * Account-gated exclusion rules, which the CLI cannot check and the server
 * enforces. Surfaced the same way the Enterprise branching gate is: as a
 * warning at the point of use, not a local error that would falsely block an
 * account that does have the entitlement.
 */
export function excludeTestWarnings(excludeTestIds?: string[]): string[] {
  if (!excludeTestIds?.length) return [];

  const warnings = [
    'Audience exclusions need the beta_group flag on your account. Validation cannot see it, so this may still fail with a 400.',
  ];
  if (excludeTestIds.length > MAX_EXCLUDE_TEST_IDS) {
    warnings.push(
      `${excludeTestIds.length} exclusions given; the cap is ${MAX_EXCLUDE_TEST_IDS} per test unless the account is internal_group (30). Over the cap the API 400s and writes nothing.`,
    );
  }
  return warnings;
}

export function validateAudienceConfig(config: {
  audienceType: string;
  audiences?: string[];
  demographics?: unknown;
  excludeTestIds?: string[];
  /** The test being updated, so it can be caught excluding itself. */
  testId?: string;
}): string[] {
  const { audienceType, audiences, demographics, excludeTestIds, testId } = config;

  if (!(AUDIENCE_TYPES as readonly string[]).includes(audienceType)) {
    // Everything below keys off the type, so nothing else is checkable.
    return [`Invalid --audience-type "${audienceType}". Valid types: ${AUDIENCE_TYPES.join(', ')}`];
  }

  const errors: string[] = [];

  const hasAudiences = Array.isArray(audiences) && audiences.length > 0;
  const takesAudiences = audienceType === 'advanced' || audienceType === 'customer_list';
  if (takesAudiences && !hasAudiences) {
    const listHint = audienceType === 'advanced' ? '"audiences list --source enroll"' : '"audiences list"';
    errors.push(`--audiences is required for --audience-type ${audienceType} (pass ids from ${listHint})`);
  }
  if (!takesAudiences && hasAudiences) {
    errors.push(
      audienceType === 'open'
        ? '--audiences is ignored on open tests (participants come from the share link) — use --audience-type advanced or customer_list to recruit these audiences'
        : `--audiences is not accepted for --audience-type ${audienceType}; advanced and customer_list are the types that take audience ids`,
    );
  }

  const takesDemographics = audienceType === 'targeted' || audienceType === 'advanced';
  const demographicsPresent = demographics !== undefined && demographics !== null;
  if (demographicsPresent && !takesDemographics) {
    errors.push('--demographics is only accepted for --audience-type targeted or advanced');
  }
  let demographicKeyCount = 0;
  if (demographicsPresent && takesDemographics) {
    if (typeof demographics !== 'object' || Array.isArray(demographics)) {
      errors.push(
        '--demographics must be a JSON object of string arrays, e.g. {"age": ["25-34"], "country": ["United States"]}',
      );
    } else {
      const entries = Object.entries(demographics as Record<string, unknown>);
      demographicKeyCount = entries.length;
      for (const [key, value] of entries) {
        if (!(DEMOGRAPHIC_KEYS as readonly string[]).includes(key)) {
          errors.push(`--demographics: unknown key "${key}". Valid keys: ${DEMOGRAPHIC_KEYS.join(', ')}`);
        } else if (!Array.isArray(value) || value.length === 0 || value.some(v => typeof v !== 'string')) {
          errors.push(`--demographics: "${key}" must be an array of strings, e.g. {"${key}": ["..."]}`);
        }
      }
    }
  }
  if (audienceType === 'targeted' && demographicKeyCount === 0) {
    errors.push('--demographics is required for --audience-type targeted');
  }

  errors.push(...validateExcludeTestIds({ excludeTestIds, audienceType, testId }));

  return errors;
}

/** `--devices desktop mobile` and `--devices desktop,mobile` read the same. */
export function parseDevices(values: string[]): string[] {
  return values.flatMap(v => v.split(',')).map(v => v.trim()).filter(v => v !== '');
}

/**
 * Device targeting applies to every audience type: the panel routes on it, and
 * the take page turns away a participant on any other device, share link
 * included. So the only checks are the vocabulary and that something is left —
 * a test with no device is one nobody can take, and the API refuses it.
 */
export function validateDevices(devices: string[]): string[] {
  if (devices.length === 0) {
    return [`--devices needs at least one of ${DEVICES.join(', ')}`];
  }
  return devices
    .filter(d => !(DEVICES as readonly string[]).includes(d))
    .map(d => {
      // The docs once listed an is_phone field; the public name is "mobile".
      const hint = d === 'phone' ? ' (the API calls phones "mobile")' : '';
      return `--devices: unknown device "${d}"${hint} — choose from ${DEVICES.join(', ')}`;
    });
}

export function formatDevices(devices: string[]): string {
  if (devices.length === 0) return 'none selected';
  if (DEVICES.every(d => devices.includes(d))) return `all (${DEVICES.join(', ')})`;
  const ordered = DEVICES.filter(d => devices.includes(d));
  return ordered.length === 1 ? `${ordered[0]} only` : ordered.join(', ');
}

/**
 * A 502 from send means the Enroll platform rejected the quota (commonly an
 * audience too narrow to fill). The test stays draft and nothing is spent —
 * say so, or the caller can't know a retry is safe.
 */
export function enrichSendError(err: unknown): unknown {
  if (err instanceof HelioApiError && err.status === 502) {
    return new HelioApiError(502, {
      error:
        `${err.message} — the panel rejected this quota (often an audience too narrow to fill). ` +
        'Nothing was charged and the test is still a draft; adjust the audience and retry.',
      upstream: err.body,
    });
  }
  return err;
}

export function formatValidationErrors(errors: ValidationError[]): string {
  const lines = errors.map(e => {
    const prefix = e.question > 0 ? `  Question ${e.question}` : '  Questions';
    return `${prefix} → ${e.field}: ${e.message}`;
  });
  return `Validation failed:\n${lines.join('\n')}`;
}

// ── Command registration ─────────────────────────────────────────────

// ── Walkthrough (participant-eye view) ───────────────────────────────

export interface WalkthroughAsset {
  variation_id: string;
  variation_name: string;
  asset_id: number | string | null;
  type: string | null;
  // Upload pipeline state ("processing" | "complete" | …): a processing
  // asset is attached but not yet visible to participants.
  status: string | null;
  url: string | null;
  thumb_url: string | null;
}

export type WalkthroughScreen =
  | { kind: 'intro'; position: number; text: string }
  | {
      kind: 'question';
      position: number;
      q_number: number;
      type: string;            // canonical snake_case (multiple_choice, free_response, …)
      type_label: string;
      raw_type: string;        // original API type (e.g. MultipleChoiceDirectiveSection)
      question: string;
      choices: string[];
      /**
       * Preference screens only. `choices` carries the same names for the
       * renderer, but only this says which options actually have an image —
       * and an imageless option is a launch blocker.
       */
      preference_options?: PreferenceOption[];
      randomize_choices: boolean;
      allow_multiple: boolean;
      /** "Select up to N" on a multi-select question; omitted when there is no limit. */
      selection_limit?: number;
      scale_type?: string;
      ux_metric?: string;
      site_link?: string;
      /** The question opens straight on its stimulus and answers, with no introduction card first. */
      disable_instruction_card: boolean;
      /** Seconds the image shows before it is hidden and the question revealed; omitted when untimed. */
      display_seconds?: number;
      assets: WalkthroughAsset[];
      /**
       * Read-back of what `branching` writes; omitted when the section has none.
       * `target_q_number` is added by the CLI: the Q number in THIS screen list
       * that the branch points at. The API's own `question` counts researcher
       * questions only, so it does not match these screen numbers on a test
       * that has UX metric sections.
       */
      branching?: (BranchingData & { target_q_number?: number | null })[];
      /** Click sections only. Empty = engagement heatmap, nothing hotspot-scored. */
      hotspots?: HotspotData[];
      renderable: 'full' | 'placeholder';
    };

const ASSET_HEAVY_TYPES = new Set(['click_test', 'tree_test', 'prototype_task']);

// Maps API section type → canonical snake_case
const RAW_TYPE_TO_CANONICAL: Record<string, string> = {
  FreeResponseDirectiveSection: 'free_response',
  MultipleChoiceDirectiveSection: 'multiple_choice',
  LikertDirectiveSection: 'likert',
  NpsDirectiveSection: 'nps',
  PreferenceDirectiveSection: 'preference',
  RankingDirectiveSection: 'ranking',
  MatrixDirectiveSection: 'matrix',
  ClickTestDirectiveSection: 'click_test',
  CardSortDirectiveSection: 'card_sort',
  TreeTestDirectiveSection: 'tree_test',
  MaxDiffDirectiveSection: 'max_diff',
  PointAllocationDirectiveSection: 'point_allocation',
  PrototypeDirectiveSection: 'prototype_task',
  // GET /tests/:id names a section by the model's own STI class; the
  // "…DirectiveSection" spellings above reach the CLI from other payloads.
  FreeResponseSection: 'free_response',
  MultipleChoiceSection: 'multiple_choice',
  LikertSection: 'likert',
  NpsSection: 'nps',
  PreferenceSection: 'preference',
  RankSection: 'ranking',
  MatrixSection: 'matrix',
  ClickSection: 'click_test',
  CardSortSection: 'card_sort',
  TreeTestSection: 'tree_test',
  MaxDiffSection: 'max_diff',
  PointAllocationSection: 'point_allocation',
};

// Endpoints for likert scale visualisations
const LIKERT_LABEL_SETS: Record<string, [string, string]> = {
  agreement: ['Strongly disagree', 'Strongly agree'],
  occurrence: ['Never', 'Always'],
  importance: ['Not important', 'Very important'],
  quality: ['Very poor', 'Very good'],
  comprehension: ['Not at all', 'Completely'],
  impression: ['Very negative', 'Very positive'],
  expectations: ['Far below', 'Far above'],
  usefulness: ['Not useful', 'Very useful'],
  difficulty: ['Very difficult', 'Very easy'],
  likelihood: ['Very unlikely', 'Very likely'],
};

export function buildWalkthroughScreens(test: TestShowResponse): WalkthroughScreen[] {
  const screens: WalkthroughScreen[] = [];
  const intro = stripHtml(test.introduction || '');
  if (intro) {
    screens.push({ kind: 'intro', position: 1, text: intro });
  }

  const sections = [...(test.sections ?? [])].sort((a, b) => a.position - b.position);
  const qIndex = buildQuestionNumberIndex(test.sections);
  let qNumber = 0;
  for (const s of sections) {
    qNumber += 1;
    const canonical = RAW_TYPE_TO_CANONICAL[s.type] ?? s.type;
    const variation = s.variations?.[0];
    // Preference options are the variations themselves — without this a
    // preference screen rendered with no options at all.
    const options = preferenceOptions(s);
    const choices = options
      ? options.map(o => o.name)
      : variation?.choices
        ? [...variation.choices].sort((a, b) => a.position - b.position).map(c => c.text)
        : [];

    const uxMetric = sectionMetric(s)?.type;
    const randomize = Boolean((s as { randomize_choices?: unknown }).randomize_choices);
    const selection = sectionSelection(s);
    const allowMultiple = selection?.allow_multiple ?? Boolean((s as { allow_multiple?: unknown }).allow_multiple);

    const assets: WalkthroughAsset[] = (s.variations ?? [])
      .filter(v => v.has_asset || v.asset_id != null || v.screenshot_url || v.thumb_url)
      .map(v => ({
        variation_id: v.id,
        variation_name: v.name,
        asset_id: v.asset_id ?? null,
        type: v.asset_type ?? null,
        status: v.asset_status ?? null,
        url: v.screenshot_url ?? null,
        thumb_url: v.thumb_url ?? null,
      }));

    screens.push({
      kind: 'question',
      position: screens.length + 1,
      q_number: qNumber,
      type: canonical,
      type_label: typeLabel(s.type, canonical),
      raw_type: s.type,
      question: s.stripped_instructions || stripHtml(s.instructions || ''),
      choices,
      ...(options ? { preference_options: options } : {}),
      randomize_choices: randomize,
      allow_multiple: allowMultiple,
      selection_limit: selection?.selection_limit ?? undefined,
      scale_type: s.likert_type || undefined,
      ux_metric: uxMetric,
      site_link: variation?.site_link || undefined,
      disable_instruction_card: s.disable_instruction_card === true,
      display_seconds: sectionDisplaySeconds(s) ?? undefined,
      assets,
      branching: Array.isArray(s.branching) && s.branching.length
        ? s.branching.map(b => ({ ...b, target_q_number: branchTargetQNumber(b, qIndex) }))
        : undefined,
      hotspots: Array.isArray(s.hotspots) ? s.hotspots : undefined,
      renderable: ASSET_HEAVY_TYPES.has(canonical) ? 'placeholder' : 'full',
    });
  }

  return screens;
}

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';

/**
 * Participants never see hotspot boxes, but a reviewer walking the test needs
 * to know whether the click targets exist — a hotspot-scored metric with none
 * scores zero, and the participant view gives no hint of that.
 */
function hotspotLines(screen: WalkthroughScreen): string[] {
  if (screen.kind !== 'question' || !Array.isArray(screen.hotspots)) return [];

  if (screen.hotspots.length === 0) {
    const scored = screen.ux_metric && UX_METRIC_TYPES[screen.ux_metric]?.hotspot_scored;
    return [
      scored
        ? `  \x1b[33m⚠ no hotspots — ${screen.ux_metric} scores clicks inside hotspots, so this scores zero\x1b[0m`
        : `  \x1b[90mⓘ no hotspots (engagement heatmap)\x1b[0m`,
    ];
  }

  return [
    `  \x1b[90mⓘ ${screen.hotspots.length} hotspot${screen.hotspots.length === 1 ? '' : 's'}: ${screen.hotspots
      .map(h => h.name || `#${h.number}`)
      .join(', ')}\x1b[0m`,
  ];
}

function branchingLines(screen: WalkthroughScreen): string[] {
  if (screen.kind !== 'question' || !screen.branching?.length) return [];

  return [
    '  \x1b[90mⓘ branching:\x1b[0m',
    ...screen.branching.map(b => {
      const from = b.label ? `"${b.label}"` : `${b.source} ${b.index}`;
      const to =
        b.action === 'end_test'
          ? 'end test'
          : b.target_q_number != null
            ? `Q${b.target_q_number}`
            : `section ${b.section_id ?? '?'}`;
      return `  \x1b[90m    ${from} → ${to}\x1b[0m`;
    }),
  ];
}

function stimulusLines(screen: WalkthroughScreen): string[] {
  if (screen.kind !== 'question') return [];
  const lines: string[] = [];
  for (const asset of screen.assets) {
    const url = asset.url ?? asset.thumb_url;
    const label = screen.assets.length > 1 ? `${asset.variation_name}: ` : '';
    const pending = asset.status && asset.status !== 'complete' ? ` (${asset.status})` : '';
    if (url) {
      lines.push(`  \x1b[90m🖼  ${label}${url}${pending}\x1b[0m`);
    } else if (pending) {
      lines.push(`  \x1b[90m🖼  ${label}${asset.type ?? 'asset'} attached${pending} — no URL yet\x1b[0m`);
    } else {
      const kind = asset.type ? `${asset.type} ` : '';
      lines.push(`  \x1b[90m🖼  ${label}${kind}asset ${asset.asset_id ?? '(attached)'} — no URL in this payload\x1b[0m`);
    }
  }
  if (screen.site_link) {
    lines.push(`  \x1b[90m🔗 ${screen.site_link}\x1b[0m`);
  }
  if (screen.display_seconds != null) {
    // A flash test: the participant answers from memory, not a time limit.
    lines.push(`  \x1b[90m⏱ image shown for ${screen.display_seconds}s, then hidden — the question appears after\x1b[0m`);
  }
  return lines;
}

export function renderWalkthroughScreen(screen: WalkthroughScreen): string[] {
  const lines: string[] = [];
  if (screen.kind === 'intro') {
    lines.push(`  ${screen.text}`);
    lines.push('');
    lines.push('  [ Start ]');
    return lines;
  }

  lines.push(`  ${screen.question}`);
  if (screen.ux_metric) {
    lines.push(`  \x1b[90m⚲ UX metric: ${screen.ux_metric}\x1b[0m`);
  }
  const stimuli = stimulusLines(screen);
  if (stimuli.length) lines.push(...stimuli);
  if (screen.disable_instruction_card) {
    // Normally the question text gets a card of its own before the stimulus.
    lines.push('  \x1b[90mⓘ no question introduction card — opens straight on the stimulus and answers\x1b[0m');
  }
  lines.push('');

  if (screen.renderable === 'placeholder') {
    const hint =
      screen.type === 'prototype_task'
        ? 'prototype task'
        : screen.type === 'click_test'
          ? 'click test'
          : 'tree test';
    lines.push(`  \x1b[90m🖼  [${hint}] — open in the Helio browser preview to interact\x1b[0m`);
    if (screen.choices.length) {
      for (const c of screen.choices) lines.push(`    · ${c}`);
    }
    lines.push(...hotspotLines(screen));
    lines.push(...branchingLines(screen));
    lines.push('');
    lines.push('  [ Next ]');
    return lines;
  }

  switch (screen.type) {
    case 'multiple_choice': {
      const bullet = screen.allow_multiple ? '☐' : '○';
      for (let i = 0; i < screen.choices.length; i++) {
        lines.push(`    ${LETTERS[i] ?? i + 1}) ${bullet} ${screen.choices[i]}`);
      }
      if (screen.randomize_choices) {
        lines.push('');
        lines.push('  \x1b[90mⓘ choices randomized per participant\x1b[0m');
      }
      if (screen.allow_multiple) {
        lines.push(
          screen.selection_limit
            ? `  \x1b[90mⓘ select up to ${screen.selection_limit}\x1b[0m`
            : '  \x1b[90mⓘ multiple selections allowed\x1b[0m',
        );
      }
      break;
    }
    case 'free_response': {
      lines.push('  ┌──────────────────────────────────────┐');
      lines.push('  │                                      │');
      lines.push('  │                                      │');
      lines.push('  │                                      │');
      lines.push('  └──────────────────────────────────────┘');
      break;
    }
    case 'likert': {
      const labels = LIKERT_LABEL_SETS[screen.scale_type ?? ''];
      const custom = screen.choices.length ? screen.choices : null;
      if (custom) {
        for (let i = 0; i < custom.length; i++) {
          lines.push(`    ${i + 1}) ○ ${custom[i]}`);
        }
      } else {
        lines.push('    1   2   3   4   5');
        if (labels) {
          lines.push(`    \x1b[90m${labels[0]} → ${labels[1]}\x1b[0m`);
        }
      }
      if (screen.scale_type) {
        lines.push('');
        lines.push(`  \x1b[90mScale: ${screen.scale_type}\x1b[0m`);
      }
      break;
    }
    case 'nps': {
      lines.push('    0   1   2   3   4   5   6   7   8   9   10');
      lines.push('    └─── detractors ────┘ └ passives ┘ └ promoters ─┘');
      break;
    }
    case 'ranking': {
      for (let i = 0; i < screen.choices.length; i++) {
        lines.push(`    ${i + 1}. ⇅ ${screen.choices[i]}`);
      }
      lines.push('');
      lines.push('  \x1b[90m⚏ drag to reorder — open in browser for full view\x1b[0m');
      break;
    }
    case 'preference': {
      const options = screen.preference_options;
      for (let i = 0; i < screen.choices.length; i++) {
        // Each option is an image slot. An empty one blocks launch and looks
        // identical to a filled one from the participant view, so name it.
        const missing = options && !options[i]?.has_asset;
        const flag = missing ? '  \x1b[33m⚠ no image\x1b[0m' : '';
        lines.push(`    ${LETTERS[i] ?? i + 1}) ⬚ ${screen.choices[i]}${flag}`);
      }
      lines.push('');
      const blockers = options?.filter(o => !o.has_asset).length ?? 0;
      lines.push(
        blockers > 0
          ? `  \x1b[33m⚠ ${blockers} of ${screen.choices.length} options have no image — this test cannot launch\x1b[0m`
          : '  \x1b[90m⚏ side-by-side images — open in browser for full view\x1b[0m',
      );
      break;
    }
    case 'matrix':
    case 'card_sort':
    case 'max_diff':
    case 'point_allocation': {
      for (const c of screen.choices) lines.push(`    · ${c}`);
      lines.push('');
      lines.push(`  \x1b[90m⚏ ${screen.type_label.toLowerCase()} layout — open in browser for full view\x1b[0m`);
      break;
    }
    default: {
      for (const c of screen.choices) lines.push(`    · ${c}`);
    }
  }

  // Both render paths get these. The placeholder path returns early, so a
  // screen is never annotated twice — but a click section does NOT reliably
  // take that path (its raw type is "ClickSection", which is not one of the
  // ASSET_HEAVY_RAW_TYPES strings), and a click section with no hotspots is
  // exactly the case worth surfacing.
  lines.push(...hotspotLines(screen));
  lines.push(...branchingLines(screen));
  lines.push('');
  lines.push('  [ Next ]');
  return lines;
}

function walkthroughHeader(screen: WalkthroughScreen, total: number, totalQuestions: number): string {
  const left = `Screen ${screen.position} of ${total}`;
  if (screen.kind === 'intro') return `${left} · Introduction`;
  return `${left} · Q${screen.q_number} of ${totalQuestions} · ${screen.type_label}`;
}

function printWalkthroughHeader(meta: TestMeta, totalQuestions: number): void {
  const title = meta.name ?? meta.id;
  const status = meta.status ? `  ${formatStatus(String(meta.status))}` : '';
  const responses = meta.responses_count ?? 0;
  console.log(`\n\x1b[1m${title}\x1b[0m${status} — ${totalQuestions} question${totalQuestions === 1 ? '' : 's'}, ${responses} response${responses === 1 ? '' : 's'}`);
  if (meta.project_name) {
    const account = meta.account_name ? ` · ${meta.account_name}` : '';
    console.log(`Project: ${meta.project_name}${account}`);
  }
  console.log();
}

function printSeparator(): void {
  console.log('──────────────────────────────────────────');
}

// ── `tests participants` rendering ───────────────────────────────────

// Short, scannable id for headers (full id is always in --output json).
function shortId(id: string): string {
  return id.length > 16 ? `${id.slice(0, 14)}…` : id;
}

function participantDemoSummary(demo: Record<string, unknown> | undefined): string {
  if (!demo) return '';
  return ['age', 'gender', 'country']
    .map(k => demo[k])
    .filter(v => v != null && v !== '')
    .map(String)
    .join(' · ');
}

// sentiment & prototype grade/duration are eventually consistent (async
// workers): null means "not computed yet", NOT neutral. Render it distinctly.
function formatSentiment(sentiment: string | null | undefined): string {
  if (sentiment == null) return '\x1b[90m(sentiment pending)\x1b[0m';
  const colors: Record<string, string> = {
    positive: '\x1b[32m', // green
    negative: '\x1b[31m', // red
    neutral: '\x1b[90m', // gray
  };
  const color = colors[sentiment] ?? '\x1b[90m';
  return `${color}(${sentiment})\x1b[0m`;
}

function formatSelected(selected: JourneyStep['selected']): string {
  if (!selected || selected.length === 0) return '';
  return selected
    .map(s => {
      const text = s.text != null && s.text !== '' ? `"${s.text}"` : '';
      const value = s.value != null && s.value !== '' ? String(s.value) : '';
      if (text && value) return `${text} (${value})`;
      return text || value;
    })
    .filter(Boolean)
    .join(', ');
}

function renderParticipant(p: ReportParticipant, ordinal: number): string[] {
  const lines: string[] = [];
  const idx = p.response_index != null ? `#${p.response_index}` : `#${ordinal}`;
  const badges: string[] = [];
  if (p.flagged) badges.push('\x1b[31m⚑ flagged\x1b[0m');
  if (p.hidden) badges.push('\x1b[90m⦸ hidden\x1b[0m');

  lines.push(`\x1b[1mParticipant ${idx}\x1b[0m  \x1b[90m${shortId(p.participant_id)}\x1b[0m${badges.length ? `  ${badges.join('  ')}` : ''}`);

  const meta: string[] = [];
  if (p.audience_type) meta.push(p.audience_type);
  const demo = participantDemoSummary(p.demographics);
  if (demo) meta.push(demo);
  if (p.response_time_ms != null) meta.push(`${(p.response_time_ms / 1000).toFixed(1)}s`);
  if (meta.length) lines.push(`\x1b[90m${meta.join(' · ')}\x1b[0m`);

  if (p.cohorts && p.cohorts.length) {
    lines.push(`\x1b[90mcohorts: ${p.cohorts.map(c => c.name).join(', ')}\x1b[0m`);
  }

  lines.push('');

  const journey = p.journey ?? [];
  if (journey.length === 0) {
    lines.push('  \x1b[90m(no journey steps)\x1b[0m');
  }
  journey.forEach((step, i) => {
    const label = typeLabel(step.question_type);
    const metric = step.metric ? `  \x1b[90m⚲ ${step.metric}\x1b[0m` : '';
    lines.push(`  \x1b[1mQ${i + 1}.\x1b[0m [${label}]${metric}`);

    if (step.grade != null || step.duration_seconds != null) {
      const parts: string[] = [];
      if (step.grade != null) parts.push(String(step.grade));
      if (step.duration_seconds != null) parts.push(`${step.duration_seconds}s`);
      lines.push(`      ${parts.join(' · ')}`);
    }

    const selected = formatSelected(step.selected);
    if (selected) lines.push(`      answer: ${selected}`);

    if (step.why) {
      lines.push(`      why: "${step.why}"  ${formatSentiment(step.sentiment)}`);
    } else if (step.sentiment !== undefined) {
      // a step that explains a rating but whose why is still empty
      lines.push(`      ${formatSentiment(step.sentiment)}`);
    }
  });

  return lines;
}

type GroupBy = 'cohort' | 'audience_type';

function groupParticipants(
  participants: ReportParticipant[],
  groupBy: GroupBy,
): { label: string; items: ReportParticipant[] }[] {
  const groups = new Map<string, ReportParticipant[]>();
  for (const p of participants) {
    let key: string;
    if (groupBy === 'cohort') {
      // cohorts is 0..n; non-enroll participants get []. Fall back to
      // audience_type + demographics so they still cluster sensibly.
      key = p.cohorts && p.cohorts.length
        ? p.cohorts.map(c => c.name).join(', ')
        : `(no cohort) ${p.audience_type ?? ''} ${participantDemoSummary(p.demographics)}`.trim();
    } else {
      key = p.audience_type ?? '(unknown audience)';
    }
    const bucket = groups.get(key);
    if (bucket) bucket.push(p);
    else groups.set(key, [p]);
  }
  return [...groups.entries()].map(([label, items]) => ({ label, items }));
}

function runStaticWalkthrough(meta: TestMeta, screens: WalkthroughScreen[]): void {
  const totalQuestions = screens.filter(s => s.kind === 'question').length;
  printWalkthroughHeader(meta, totalQuestions);

  if (screens.length === 0) {
    console.log('  (no screens — test has no introduction and no questions)');
    console.log();
    return;
  }

  for (const screen of screens) {
    printSeparator();
    console.log(` \x1b[1m${walkthroughHeader(screen, screens.length, totalQuestions)}\x1b[0m`);
    printSeparator();
    console.log();
    for (const line of renderWalkthroughScreen(screen)) console.log(line);
    console.log();
  }
}

function inputHint(screen: WalkthroughScreen): string {
  if (screen.kind === 'intro') return '↵ to start';
  if (screen.renderable === 'placeholder') return '↵ to advance (cannot answer in terminal)';
  switch (screen.type) {
    case 'multiple_choice': {
      const max = Math.min(screen.choices.length, LETTERS.length);
      const range = max ? `${LETTERS[0]}–${LETTERS[max - 1]}` : '';
      if (!screen.allow_multiple) return `pick ${range}, or ↵ to skip`;
      return screen.selection_limit
        ? `pick up to ${screen.selection_limit} (${range}, comma-separated), or ↵ to skip`
        : `pick one or more (${range}, comma-separated), or ↵ to skip`;
    }
    case 'free_response':
      return 'type a response, or ↵ to skip';
    case 'likert':
      return screen.choices.length
        ? `pick 1–${screen.choices.length}, or ↵ to skip`
        : 'pick 1–5, or ↵ to skip';
    case 'nps':
      return 'pick 0–10, or ↵ to skip';
    case 'ranking':
    case 'preference':
    case 'matrix':
    case 'card_sort':
    case 'max_diff':
    case 'point_allocation':
      return 'type a note about your answer, or ↵ to skip';
    default:
      return '↵ to advance';
  }
}

function interpretAnswer(screen: WalkthroughScreen, raw: string): { ok: true; display: string } | { ok: false; message: string } {
  const trimmed = raw.trim();
  if (screen.kind === 'intro' || screen.renderable === 'placeholder') {
    return { ok: true, display: '' };
  }
  switch (screen.type) {
    case 'multiple_choice': {
      const picks = trimmed.split(',').map(p => p.trim().toLowerCase()).filter(Boolean);
      if (picks.length === 0) return { ok: true, display: '' };
      if (!screen.allow_multiple && picks.length > 1) {
        return { ok: false, message: 'This question only accepts one selection.' };
      }
      if (screen.selection_limit && picks.length > screen.selection_limit) {
        return { ok: false, message: `This question accepts at most ${screen.selection_limit} selections.` };
      }
      const labels: string[] = [];
      for (const p of picks) {
        const idx = LETTERS.indexOf(p);
        if (idx < 0 || idx >= screen.choices.length) {
          return { ok: false, message: `"${p}" is not one of the available choices.` };
        }
        labels.push(screen.choices[idx]);
      }
      return { ok: true, display: labels.join(', ') };
    }
    case 'likert': {
      if (!trimmed) return { ok: true, display: '' };
      const n = Number(trimmed);
      const max = screen.choices.length || 5;
      if (!Number.isInteger(n) || n < 1 || n > max) {
        return { ok: false, message: `Pick an integer between 1 and ${max}.` };
      }
      const label = screen.choices[n - 1];
      return { ok: true, display: label ? `${n} (${label})` : String(n) };
    }
    case 'nps': {
      if (!trimmed) return { ok: true, display: '' };
      const n = Number(trimmed);
      if (!Number.isInteger(n) || n < 0 || n > 10) {
        return { ok: false, message: 'Pick an integer between 0 and 10.' };
      }
      return { ok: true, display: String(n) };
    }
    case 'free_response':
    default:
      return { ok: true, display: trimmed };
  }
}

export async function runInteractiveWalkthrough(meta: TestMeta, screens: WalkthroughScreen[]): Promise<void> {
  const totalQuestions = screens.filter(s => s.kind === 'question').length;
  const answers = new Map<number, string>();

  if (screens.length === 0) {
    printWalkthroughHeader(meta, totalQuestions);
    console.log('  (no screens — test has no introduction and no questions)');
    console.log();
    return;
  }

  const rl = readline.createInterface({ input, output });
  try {
    let i = 0;
    while (i < screens.length) {
      const screen = screens[i];
      output.write('\x1b[2J\x1b[H');
      printWalkthroughHeader(meta, totalQuestions);
      printSeparator();
      console.log(` \x1b[1m${walkthroughHeader(screen, screens.length, totalQuestions)}\x1b[0m`);
      printSeparator();
      console.log();
      for (const line of renderWalkthroughScreen(screen)) console.log(line);
      console.log();
      const existing = answers.get(screen.position);
      if (existing) {
        console.log(`  \x1b[90mprevious answer: ${existing}\x1b[0m`);
      }
      const backHint = i === 0 ? '' : ' · type "back" to go back';
      console.log(`  \x1b[90m${inputHint(screen)}${backHint} · type "quit" to exit\x1b[0m`);

      const raw = await rl.question('  ▸ ');
      const navKey = raw.trim().toLowerCase();

      if (navKey === 'quit') break;
      if (navKey === 'back') {
        if (i > 0) i -= 1;
        continue;
      }

      const result = interpretAnswer(screen, raw);
      if (!result.ok) {
        console.log(`  \x1b[31m${result.message}\x1b[0m`);
        await rl.question('  ↵ to retry ');
        continue;
      }
      if (result.display) {
        answers.set(screen.position, result.display);
      } else {
        answers.delete(screen.position);
      }
      i += 1;
    }
  } finally {
    rl.close();
  }

  output.write('\x1b[2J\x1b[H');
  printWalkthroughHeader(meta, totalQuestions);
  printSeparator();
  console.log(' \x1b[1mWalkthrough complete (simulated — nothing was sent to Helio)\x1b[0m');
  printSeparator();
  console.log();
  for (const screen of screens) {
    if (screen.kind !== 'question') continue;
    const answer = answers.get(screen.position);
    const label = `Q${screen.q_number}`.padEnd(4);
    console.log(`  ${label} ${answer && answer !== '' ? answer : '\x1b[90m(skipped)\x1b[0m'}`);
  }
  console.log();
}

export function walkthroughScreenJson(screen: WalkthroughScreen): Record<string, unknown> {
  if (screen.kind === 'intro') {
    return { position: screen.position, kind: 'intro', text: screen.text };
  }
  return {
    position: screen.position,
    kind: 'question',
    q_number: screen.q_number,
    type: screen.type,
    type_label: screen.type_label,
    raw_type: screen.raw_type,
    question: screen.question,
    choices: screen.choices,
    // Preference only — null everywhere else, so key presence says "these
    // options are image slots" without the consumer decoding raw_type.
    preference_options: screen.preference_options ?? null,
    randomize_choices: screen.randomize_choices,
    allow_multiple: screen.allow_multiple,
    selection_limit: screen.selection_limit ?? null,
    scale_type: screen.scale_type ?? null,
    ux_metric: screen.ux_metric ?? null,
    site_link: screen.site_link ?? null,
    disable_instruction_card: screen.disable_instruction_card,
    display_seconds: screen.display_seconds ?? null,
    assets: screen.assets,
    branching: screen.branching ?? null,
    hotspots: screen.hotspots ?? null,
    renderable: screen.renderable,
  };
}

/**
 * The custom message participants see when they finish, or null when the test
 * shows Helio's default. GET returns the text even with the toggle off, so the
 * toggle decides.
 */
export function customThanksMessage(test: TestShowResponse): string | null {
  if (!test.has_thanks_message) return null;
  const text = typeof test.thanks_message === 'string' ? stripHtml(test.thanks_message) : '';
  return text || null;
}

export function registerTestsCommand(program: Command): void {
  const cmd = program.command('tests').alias('t').description('Manage tests');

  cmd
    .command('list')
    .description('List tests')
    .option('--status <status...>', 'Filter by status (paused, running, complete, draft, stopped)')
    .option('--min-responses <n>', 'Minimum response count')
    .option('--max-responses <n>', 'Maximum response count')
    .option('--tags <tags...>', 'Filter by tags')
    .option('--created-after <date>', 'Created on or after (YYYY-MM-DD)')
    .option('--created-before <date>', 'Created on or before (YYYY-MM-DD)')
    .option('--limit <n>', 'Results per page (max 100)', '25')
    .option('--offset <n>', 'Offset for pagination', '0')
    .action(
      withErrorHandling(async (cmdOpts) => {
        const client = makeClient(program);
        const params: Record<string, unknown> = {
          limit: cmdOpts.limit,
          offset: cmdOpts.offset,
        };
        if (cmdOpts.status) params.status = cmdOpts.status;
        if (cmdOpts.minResponses) params.min_responses = cmdOpts.minResponses;
        if (cmdOpts.maxResponses) params.max_responses = cmdOpts.maxResponses;
        if (cmdOpts.tags) params.tags = cmdOpts.tags;
        if (cmdOpts.createdAfter) params.created_after = cmdOpts.createdAfter;
        if (cmdOpts.createdBefore) params.created_before = cmdOpts.createdBefore;

        const data = (await client.get('tests', params)) as {
          tests: Record<string, unknown>[];
          pagination: Record<string, unknown>;
        };
        if (isJsonMode()) {
          printJson(data);
        } else {
          printTable(data.tests, ['id', 'name', 'status', 'responses_count']);
        }
      }),
    );

  cmd
    .command('question-types')
    .description('Show all question types (creatable and read-only)')
    .option('--type <type>', 'Show schema for a specific type')
    .option('--creatable', 'Only show types that can be created via API')
    .action(
      withErrorHandling(async (cmdOpts) => {
        const entries = Object.entries(QUESTION_TYPES).filter(
          ([, schema]) => !cmdOpts.creatable || schema.creatable,
        );

        if (cmdOpts.type) {
          const schema = QUESTION_TYPES[cmdOpts.type as keyof typeof QUESTION_TYPES];
          if (!schema) {
            throw new Error(
              `Unknown type "${cmdOpts.type}". Valid types: ${Object.keys(QUESTION_TYPES).join(', ')}`,
            );
          }
          if (isJsonMode()) {
            printJson({ [cmdOpts.type]: schema });
          } else {
            const tag = schema.creatable ? '\x1b[32mCREATABLE\x1b[0m' : '\x1b[90mREAD-ONLY\x1b[0m';
            console.log(`\x1b[1m${cmdOpts.type}\x1b[0m — ${schema.description}  [${tag}]`);
            if ('also_accepts' in schema) {
              console.log(`Also accepts: "${(schema as { also_accepts: string }).also_accepts}"\n`);
            } else {
              console.log();
            }

            if (schema.creatable && 'required' in schema) {
              console.log(`Required fields: ${schema.required.join(', ')}`);
              if ('optional' in schema && (schema.optional as string[]).length) {
                console.log(`Optional fields: ${(schema.optional as string[]).join(', ')}`);
              }
              if ('scale_types' in schema) {
                console.log(`Scale types: ${(schema as { scale_types: string[] }).scale_types.join(', ')}`);
              }
              console.log(`\nExample:`);
              console.log(JSON.stringify((schema as { example: unknown }).example, null, 2));
              if ('custom_example' in schema) {
                console.log(`\nCustom scale example:`);
                console.log(JSON.stringify((schema as { custom_example: unknown }).custom_example, null, 2));
              }
              // JSON consumers have always seen these; text mode used to drop
              // them, which hid the rules that only live here (preference's
              // variations/choices aliasing, click_test's hotspot semantics).
              if ('notes' in schema) {
                console.log(`\nNotes: ${(schema as { notes: string }).notes}`);
              }
              console.log();
            }

            console.log(`Summary fields: ${schema.summary_fields}`);
            console.log(`Response fields: ${schema.response_fields}`);
          }
          return;
        }

        if (isJsonMode()) {
          printJson(Object.fromEntries(entries));
        } else {
          const creatableEntries = entries.filter(([, s]) => s.creatable);
          const readOnlyEntries = entries.filter(([, s]) => !s.creatable);

          if (creatableEntries.length) {
            console.log('\x1b[1m── Creatable via API (POST /tests) ──\x1b[0m\n');
            for (const [name, schema] of creatableEntries) {
              const createType = 'also_accepts' in schema ? (schema as { also_accepts: string }).also_accepts : '';
              console.log(`  \x1b[1m${name}\x1b[0m — ${schema.description}`);
              if (createType) console.log(`    Also accepts: "${createType}"`);
              if ('required' in schema) {
                console.log(`    Required: ${schema.required.join(', ')}`);
              }
              if ('optional' in schema && (schema.optional as string[]).length) {
                console.log(`    Optional: ${(schema.optional as string[]).join(', ')}`);
              }
              if ('example' in schema) {
                console.log(`    Example:  ${JSON.stringify((schema as { example: unknown }).example)}`);
              }
              console.log();
            }
          }

          if (readOnlyEntries.length && !cmdOpts.creatable) {
            console.log('\x1b[1m── Read-only (appear in report data, created via UI) ──\x1b[0m\n');
            for (const [name, schema] of readOnlyEntries) {
              console.log(`  \x1b[1m${name}\x1b[0m — ${schema.description}`);
              console.log(`    Summary: ${schema.summary_fields}`);
              console.log(`    Response: ${schema.response_fields}`);
              console.log();
            }
          }
        }
      }),
    );

  cmd
    .command('ux-metric-types')
    .description('Show all UX metric types that can be auto-generated via the API')
    .option('--type <type>', 'Show detail for a specific metric type')
    .action(
      withErrorHandling(async (cmdOpts) => {
        if (cmdOpts.type) {
          const info = UX_METRIC_TYPES[cmdOpts.type];
          if (!info) {
            throw new Error(
              `Unknown metric type "${cmdOpts.type}". Valid types: ${VALID_UX_METRIC_TYPE_NAMES.join(', ')}`,
            );
          }
          if (isJsonMode()) {
            printJson({ [cmdOpts.type]: info });
          } else {
            console.log(`\x1b[1m${cmdOpts.type}\x1b[0m — ${info.description}\n`);
            console.log(`  Sections:     ${info.section_count}`);
            console.log(`  Types:        ${info.section_types}`);
            console.log(`  Instructions: ${info.default_instructions}`);
            if (info.click_sections?.length) {
              console.log(`  Click sections: sections[${info.click_sections.join('], sections[')}] — each needs an image asset_id`);
            }
            if (info.hotspot_scored) {
              console.log('  \x1b[33mScores clicks inside hotspots\x1b[0m — supply hotspots per click section or it scores zero.');
            }
            if (info.brand_choice_section !== undefined) {
              console.log(`  \x1b[33mNeeds brand_choice\x1b[0m — mark which choice is your brand on sections[${info.brand_choice_section}], or it scores zero.`);
            }
            console.log(`\n  Usage:`);
            console.log(`    helio-cli tests create --ux-metrics ${cmdOpts.type} ...`);
            console.log(`    (or --ux-metrics-json for per-metric context and per-section overrides)`);
          }
          return;
        }

        if (isJsonMode()) {
          printJson({ metrics: UX_METRIC_TYPES, excluded: EXCLUDED_UX_METRIC_TYPES });
        } else {
          console.log('\x1b[1m── UX Metrics (auto-generated via --ux-metrics) ──\x1b[0m\n');
          for (const [name, info] of Object.entries(UX_METRIC_TYPES)) {
            const needs: string[] = [];
            if (info.click_sections?.length) needs.push('image + hotspots');
            if (info.brand_choice_section !== undefined) needs.push('brand_choice');
            console.log(`  \x1b[1m${name}\x1b[0m — ${info.description}`);
            console.log(
              `    ${info.section_count} section(s): ${info.section_types}` +
              (needs.length ? `  \x1b[33m[needs ${needs.join(' + ')}]\x1b[0m` : ''),
            );
            console.log();
          }
          console.log('Usage: helio-cli tests create --ux-metrics sentiment loyalty ...');
          console.log('(or --ux-metrics-json \'[{"type":"sentiment","context":"...","sections":[...]}]\' for object form)');
          console.log('\nMetrics marked [needs …] score zero without those overrides — pass them via --ux-metrics-json.');
          console.log('The same type may appear more than once; each instance is scored separately.');
          console.log('\nStill not creatable via the API:');
          for (const [name, reason] of Object.entries(EXCLUDED_UX_METRIC_TYPES)) {
            console.log(`  ${name} — ${reason}`);
          }
        }
      }),
    );

  cmd
    .command('get <id>')
    .description('Get test details (accepts UUID or report UUID)')
    .action(
      withErrorHandling(async (id: string) => {
        const client = makeClient(program);
        const data = (await client.get(`tests/${id}`)) as {
          test: Record<string, unknown>;
          account?: { id?: unknown; name?: unknown };
        };
        if (isJsonMode()) {
          printJson(data);
        } else {
          const merged = data.account
            ? { account_id: data.account.id, account_name: data.account.name, ...data.test }
            : data.test;
          printKeyValue(merged);
        }
      }),
    );

  cmd
    .command('order <id>')
    .description('Show current question/metric block order (use with reorder)')
    .action(
      withErrorHandling(async (id: string) => {
        const client = makeClient(program);
        const data = (await client.get(`tests/${id}`)) as { test: TestShowResponse };
        const blocks = buildOrderBlocks(data.test.sections ?? []);

        const ambiguous = blocks.filter(b => b.ambiguous);
        const ambiguousTypes = [...new Set(ambiguous.map(b => b.metric_type))];

        if (isJsonMode()) {
          printJson({
            test_id: data.test.id,
            order: blocks.map(b => b.key),
            reorderable: ambiguous.length === 0,
            ...(ambiguous.length
              ? {
                  ambiguous_metric_types: ambiguousTypes,
                  ambiguous_note:
                    'These metric types appear more than once. reorder needs metric:<uuid> to tell the instances apart, and GET /tests/:id does not return metric uuids — take them from the ux_metrics summary in the response to the create/update that added them.',
                }
              : {}),
            blocks: blocks.map((b, i) => ({
              key: b.key,
              label: b.label,
              block_index: i + 1,
              question_number: b.question_number,
              question_count: b.question_count,
              ...(b.ambiguous ? { ambiguous: true } : {}),
            })),
          });
        } else {
          console.log(`\x1b[1m${data.test.name ?? id}\x1b[0m — current order:\n`);
          for (let i = 0; i < blocks.length; i++) {
            const b = blocks[i];
            // Only annotate where block numbering and question numbering
            // actually part ways — otherwise the note is noise on every line.
            const last = b.question_number + b.question_count - 1;
            const qNote =
              b.question_count > 1
                ? `  \x1b[90m(Q${b.question_number}–Q${last})\x1b[0m`
                : i + 1 !== b.question_number
                  ? `  \x1b[90m(Q${b.question_number})\x1b[0m`
                  : '';
            const flag = b.ambiguous ? `  \x1b[33m⚠ needs metric:<uuid>\x1b[0m` : '';
            console.log(`  ${i + 1}. ${b.key}${qNote}${flag}`);
            console.log(`     ${b.label}`);
          }

          if (ambiguous.length) {
            console.log(
              `\n  \x1b[33m⚠\x1b[0m ${ambiguousTypes.join(', ')} appear${ambiguousTypes.length === 1 ? 's' : ''} more than once on this test.`,
            );
            console.log(`    Reorder identifies repeated types by "metric:<uuid>", and \x1b[1mtests get\x1b[0m does not`);
            console.log(`    return metric uuids — take them from the \x1b[1mux_metrics\x1b[0m summary in the response to`);
            console.log(`    the create/add-ux-metrics call that added them. The keys above are shown for reading,`);
            console.log(`    not for pasting.`);
          } else {
            console.log(`\nTo reorder, pass --order with the block keys in your desired order:`);
            console.log(`  helio-cli tests reorder ${id} --order ${blocks.map(b => `"${b.key}"`).join(' ')}`);
          }
        }
      }),
    );

  cmd
    .command('preview <id>')
    .description('Human-readable summary of a test (structure + results if available)')
    .action(
      withErrorHandling(async (id: string) => {
        const client = makeClient(program);

        // Fetch test structure and report data in parallel
        const [testData, reportData] = await Promise.all([
          client.get(`tests/${id}`) as Promise<{ test: TestShowResponse; account?: { id?: number; name?: string } }>,
          client.get(`tests/${id}/report`, { include: 'questions_summary' }).catch(err => {
            if (err instanceof HelioApiError && err.status === 404) return null;
            throw err;
          }) as Promise<ReportResponse | null>,
        ]);

        const test = testData.test;
        const meta = resolveTestMeta(id, test, reportData?.study, testData.account);

        if (isJsonMode()) {
          printJson({
            test: {
              ...meta,
              introduction: test.introduction ?? null,
              // null = Helio's default thank-you message.
              thanks_message: customThanksMessage(test),
              // null = an API older than 2026-09-19, which doesn't say.
              devices: Array.isArray(test.devices) ? test.devices : null,
              // null = an API older than 2026-11-10, which doesn't send it.
              report_uuid: test.report_uuid ?? null,
              report_share_url: test.report_share_url ?? null,
            },
            questions: reportData?.questions_summary?.length
              ? mergeSectionFieldsIntoReportQuestions(reportData.questions_summary, test.sections)
              : buildQuestionsFromSections(test.sections),
            // Key presence is server-version detection: the 2026-08 API omits
            // ux_metrics (rather than sending []) when a test has none.
            ...('ux_metrics' in test ? { ux_metrics: test.ux_metrics } : {}),
            audience: test.audience ?? null,
            branching: buildBranchingSummary(test.sections),
            hotspots: buildHotspotSummary(test.sections),
          });
          return;
        }

        // Header
        const title = meta.name ?? meta.id;
        const status = meta.status ? `  ${formatStatus(String(meta.status))}` : '';
        console.log(`\n\x1b[1m${title}\x1b[0m${status}`);
        if (meta.project_name) {
          const account = meta.account_name ? ` · ${meta.account_name}` : '';
          console.log(`Project: ${meta.project_name}${account}`);
        }
        if (test.report_share_url) {
          console.log(`Report: ${test.report_share_url}`);
        }
        const responseCount = meta.responses_count ?? 0;
        console.log(`Responses: ${responseCount}`);
        if (Array.isArray(test.devices)) {
          console.log(`Devices: ${formatDevices(test.devices)}`);
        }
        if (test.introduction) {
          console.log(`Intro: ${test.introduction}`);
        }
        const thanks = customThanksMessage(test);
        if (thanks) {
          console.log(`Thanks: ${thanks}`);
        }
        console.log();

        printAudience(test.audience);
        printUxMetricsSummary(test.ux_metrics);

        // Questions — prefer report data (has results), fall back to raw sections.
        // Report data carries results but not branching/hotspots, so a launched
        // test still gets those from the sections below.
        if (reportData?.questions_summary?.length) {
          printReportQuestions(reportData.questions_summary);
          printStructureNotes(test.sections);
        } else if (test.sections?.length) {
          printSectionQuestions(test.sections);
        } else {
          console.log('  (no questions)');
        }

        console.log();
      }),
    );

  cmd
    .command('walkthrough <id>')
    .description('Step through a test the way a participant sees it (screen-by-screen)')
    .option('--interactive', 'Prompt one screen at a time instead of dumping all screens')
    .action(
      withErrorHandling(async (id: string, cmdOpts: { interactive?: boolean }) => {
        const client = makeClient(program);
        // The show response lacks name/status/etc — fetch the report in
        // parallel to backfill the header (see resolveTestMeta).
        const [showData, reportData] = await Promise.all([
          client.get(`tests/${id}`) as Promise<{ test: TestShowResponse; account?: { id?: number; name?: string } }>,
          client.get(`tests/${id}/report`).catch(err => {
            if (err instanceof HelioApiError && err.status === 404) return null;
            throw err;
          }) as Promise<{ study?: Record<string, unknown> } | null>,
        ]);
        const test = showData.test;
        const meta = resolveTestMeta(id, test, reportData?.study, showData.account);
        const screens = buildWalkthroughScreens(test);

        if (isJsonMode()) {
          printJson({
            test: meta,
            screens: screens.map(walkthroughScreenJson),
          });
          return;
        }

        if (cmdOpts.interactive) {
          await runInteractiveWalkthrough(meta, screens);
        } else {
          runStaticWalkthrough(meta, screens);
        }
      }),
    );

  cmd
    .command('create')
    .description('Create a new test (draft)')
    .option('--project-id <id>', 'Project UUID')
    .option('--project-name <name>', 'Project name (resolved to UUID)')
    .requiredOption('--name <name>', 'Test name')
    .requiredOption('--intro <text>', 'Introduction text')
    .option('--thanks-message <text>', 'Message participants see when they finish (the editor\'s Thank You message). Omit it for Helio\'s default.')
    .option(
      '--audience-type <type>',
      'Audience type: open (share link), basic (panel, no filters), targeted (panel + --demographics), advanced (panel + --audiences), customer_list (your lists + --audiences)',
      'open',
    )
    .option('--audiences <ids...>', 'Audience ids (required for advanced/customer_list; find them with "audiences list [--source enroll]")')
    .option(
      '--demographics <json>',
      'Demographic filters as JSON object or @file (required for targeted, optional for advanced). Keys: gender, age, income, education, continent, country; values are string arrays.',
    )
    .option(
      '--exclude-tests <ids...>',
      'Test ids whose participants must not take this one (panel audiences only; max 5, or 30 on internal_group accounts). Exclusion is symmetric, so a mutually exclusive set needs one entry per pair, not per test.',
    )
    .option(
      '--devices <names...>',
      'Devices participants may take the test on: any of desktop, tablet, mobile (space- or comma-separated). Omit to allow all three.',
    )
    .requiredOption('--target-audience-size <n>', 'Target number of responses')
    .option('--questions <json>', 'Questions as JSON array or @path/to/file.json')
    .option('--ux-metrics <types...>', 'UX metrics to add (auto-generates measurement questions; a type may be repeated, and each instance is scored separately). Click-backed and brand_score metrics need per-section overrides — see --ux-metrics-json.')
    .option(
      '--ux-metrics-json <json>',
      'UX metrics as a JSON array or @path/to/file.json (object form: per-metric context, per-section instructions/assets/followups/hotspots/choices/brand_choice/randomize_choices/disable_instruction_card)',
    )
    .option('--ux-metric-context <text>', 'Replace generic nouns in UX metric instructions (e.g. "the Helio dashboard")')
    .option('--dry-run', 'Validate locally without creating the test')
    .action(
      withErrorHandling(async (cmdOpts) => {
        const questions = cmdOpts.questions ? parseJsonOrFile(cmdOpts.questions) : undefined;

        if (cmdOpts.uxMetrics && cmdOpts.uxMetricsJson) {
          throw new Error('Use either --ux-metrics or --ux-metrics-json, not both.');
        }

        let uxMetrics: UxMetricEntry[] | undefined = cmdOpts.uxMetrics;
        if (cmdOpts.uxMetricsJson) {
          uxMetrics = parseJsonArrayFlag(cmdOpts.uxMetricsJson, '--ux-metrics-json') as UxMetricEntry[];
        }

        if (!questions && (!uxMetrics || uxMetrics.length === 0)) {
          throw new Error('Either --questions or --ux-metrics (or both) is required.');
        }

        const audienceType: string = cmdOpts.audienceType ?? 'open';
        const demographics = cmdOpts.demographics ? parseJsonOrFile(cmdOpts.demographics) : undefined;
        const devices = cmdOpts.devices ? parseDevices(cmdOpts.devices) : undefined;
        const audienceErrors = [
          ...validateAudienceConfig({
            audienceType,
            audiences: cmdOpts.audiences,
            demographics,
            excludeTestIds: cmdOpts.excludeTests,
          }),
          ...(devices ? validateDevices(devices) : []),
        ];
        if (audienceErrors.length > 0) {
          throw new Error(audienceErrors.join('\n'));
        }

        // Client-side validation
        const errors: ValidationError[] = [];
        if (questions) {
          errors.push(...validateQuestions(questions));
        }
        if (uxMetrics && uxMetrics.length > 0) {
          errors.push(...validateUxMetrics(uxMetrics));
        }
        if (errors.length > 0) {
          if (isJsonMode()) {
            printJson({ valid: false, errors });
          } else {
            console.log(formatValidationErrors(errors));
          }
          return;
        }

        // Only computed once validation has passed — entries are known-good here.
        const uxMetricTypeNames: string[] = (uxMetrics ?? []).map(e =>
          typeof e === 'string' ? e : (e as UxMetricObjectInput).type,
        );

        // Resolve project ID from name if needed
        let projectId: string | undefined = cmdOpts.projectId;
        if (!projectId && cmdOpts.projectName) {
          const client = makeClient(program);
          projectId = await resolveProjectByName(client, cmdOpts.projectName);
        }
        if (!projectId) {
          throw new Error('Either --project-id or --project-name is required.');
        }

        if (cmdOpts.dryRun) {
          const questionCount = questions ? (questions as unknown[]).length : 0;
          const metricSectionCount = uxMetricTypeNames.reduce(
            (sum, m) => sum + (UX_METRIC_TYPES[m]?.section_count ?? 0),
            0,
          );
          const totalSections = questionCount + metricSectionCount;
          const audienceSize = parsePositiveInt(cmdOpts.targetAudienceSize, '--target-audience-size');
          const spend = audienceSize * totalSections;
          const summary: Record<string, unknown> = {
            valid: true,
            name: cmdOpts.name,
            project_id: projectId,
            audience_type: audienceType,
            target_audience_size: audienceSize,
            question_count: questionCount,
            total_sections: totalSections,
            estimated_answer_spend: spend,
          };
          if (cmdOpts.thanksMessage !== undefined) summary.thanks_message = cmdOpts.thanksMessage;
          if (cmdOpts.audiences) summary.audiences = cmdOpts.audiences;
          if (demographics !== undefined) summary.demographics = demographics;
          if (cmdOpts.excludeTests) summary.exclude_test_ids = cmdOpts.excludeTests;
          if (devices) summary.devices = devices;
          if (questions) {
            summary.questions = (questions as QuestionInput[]).map((q, i) => ({
              position: i + 1,
              type: TYPE_ALIASES[q.type!] ?? q.type,
              instructions: q.instructions,
            }));
          }
          if (uxMetricTypeNames.length > 0) {
            summary.ux_metrics = (uxMetrics ?? []).map(e => {
              const m = typeof e === 'string' ? e : (e as UxMetricObjectInput).type;
              const entrySummary: Record<string, unknown> = {
                metric_type: m,
                section_count: UX_METRIC_TYPES[m]?.section_count ?? 0,
                section_types: UX_METRIC_TYPES[m]?.section_types ?? 'unknown',
              };
              if (typeof e !== 'string') {
                const obj = e as UxMetricObjectInput;
                if (obj.context) entrySummary.context = obj.context;
                if (obj.sections?.length) entrySummary.section_overrides = obj.sections;
              }
              return entrySummary;
            });
            if (cmdOpts.uxMetricContext) {
              summary.ux_metric_context = cmdOpts.uxMetricContext;
            }
          }
          // Gates the CLI can't check locally, so a clean dry-run can still
          // 400 on create. Called out here rather than discovered at send.
          const warnings: string[] = [];
          if (questions && (questions as QuestionInput[]).some(q => q.branching !== undefined)) {
            warnings.push(
              'Branching requires a Helio Enterprise account. Validation cannot see your plan, so this may still fail with a 400 on create.',
            );
          }
          warnings.push(...excludeTestWarnings(cmdOpts.excludeTests));
          // Metrics that create fine and measure nothing. `tests validate`
          // refuses to pass these, so surfacing them here saves a round trip.
          warnings.push(...uxMetricWarnings(uxMetrics ?? []));
          if (warnings.length > 0) {
            summary.warnings = warnings;
          }

          if (isJsonMode()) {
            printJson(summary);
          } else {
            console.log(`\x1b[32m✓ Validation passed\x1b[0m\n`);
            console.log(`  Name:          ${summary.name}`);
            console.log(`  Project:       ${projectId}`);
            console.log(`  Audience:      ${audienceSize} (${summary.audience_type})`);
            if (cmdOpts.audiences) {
              console.log(`  Audience ids:  ${(cmdOpts.audiences as string[]).join(', ')}`);
            }
            if (demographics !== undefined) {
              console.log(`  Demographics:  ${Object.keys(demographics as Record<string, unknown>).join(', ')}`);
            }
            if (cmdOpts.excludeTests) {
              console.log(`  Excludes:      ${(cmdOpts.excludeTests as string[]).join(', ')}`);
            }
            console.log(`  Devices:       ${formatDevices(devices ?? [...DEVICES])}`);
            if (cmdOpts.thanksMessage !== undefined) {
              console.log(`  Thanks:        ${cmdOpts.thanksMessage.trim() || '(Helio default)'}`);
            }
            console.log(`  Questions:     ${questionCount}`);
            if (uxMetricTypeNames.length > 0) {
              console.log(`  UX metrics:    ${uxMetricTypeNames.join(', ')} (${metricSectionCount} auto-generated sections)`);
              if (cmdOpts.uxMetricContext) {
                console.log(`  Metric context: "${cmdOpts.uxMetricContext}" (replaces generic nouns in instructions)`);
              }
            }
            console.log(`  Total sections: ${totalSections}`);
            console.log(`  Est. spend:    ${spend} answers\n`);
            if (questions) {
              for (const q of summary.questions as { position: number; type: string; instructions: string }[]) {
                console.log(`  Q${q.position}. [${q.type}] ${q.instructions}`);
              }
            }
            if (uxMetricTypeNames.length > 0) {
              console.log();
              console.log('  \x1b[1mUX Metrics (auto-generated):\x1b[0m');
              for (const e of uxMetrics ?? []) {
                const m = typeof e === 'string' ? e : (e as UxMetricObjectInput).type;
                const info = UX_METRIC_TYPES[m];
                if (info) {
                  console.log(`    ${m} — ${info.section_count} section(s): ${info.section_types}`);
                }
                if (typeof e !== 'string') {
                  const obj = e as UxMetricObjectInput;
                  if (obj.context) {
                    console.log(`      context: "${obj.context}"`);
                  }
                  obj.sections?.forEach((override, i) => {
                    const keys = Object.keys(override).join(', ');
                    console.log(`      section ${i + 1} overrides: ${keys}`);
                  });
                }
              }
            }
            for (const w of warnings) {
              console.log(`\n  \x1b[33m⚠\x1b[0m ${w}`);
            }
            console.log(`\nRun without --dry-run to create the test.`);
          }
          return;
        }

        const client = makeClient(program);
        const body: Record<string, unknown> = {
          project_id: projectId,
          name: cmdOpts.name,
          intro: cmdOpts.intro,
          audience_type: audienceType,
          target_audience_size: parsePositiveInt(cmdOpts.targetAudienceSize, '--target-audience-size'),
        };
        if (questions) body.questions = questions;
        if (uxMetrics && uxMetrics.length > 0) body.ux_metrics = uxMetrics;
        if (cmdOpts.uxMetricContext) body.ux_metric_context = cmdOpts.uxMetricContext;
        if (cmdOpts.audiences) body.audiences = cmdOpts.audiences;
        if (demographics !== undefined) body.demographics = demographics;
        if (cmdOpts.excludeTests) body.exclude_test_ids = cmdOpts.excludeTests;
        if (devices) body.devices = devices;
        // "" is sent too: it asks for the default screen, which the API reads the same as null.
        if (cmdOpts.thanksMessage !== undefined) body.thanks_message = cmdOpts.thanksMessage;

        const data = await client.post('tests', body);
        const createWarnings = [
          ...excludeTestWarnings(cmdOpts.excludeTests),
          ...uxMetricWarnings(uxMetrics ?? []),
        ];
        if (isJsonMode()) {
          printJson(createWarnings.length ? { ...(data as object), warnings: createWarnings } : data);
        } else {
          printKeyValue(data as Record<string, unknown>);
          for (const w of createWarnings) {
            console.log(`\n  \x1b[33m⚠\x1b[0m ${w}`);
          }
        }
      }),
    );

  cmd
    .command('add-question <id>')
    .description('Add a question to an existing draft test')
    .requiredOption('--type <type>', 'Question type: free_response, multiple_choice, likert, nps, ranking, preference, matrix, card_sort, point_allocation, max_diff, click_test')
    .requiredOption('--instructions <text>', 'Question text')
    .option('--choices <items...>', 'Choices (for multiple_choice, ranking, preference, matrix, card_sort, point_allocation, max_diff)')
    .option(
      '--variations <json>',
      'Preference options as a JSON array or @path/to/file.json — the form that carries an image per option: [{"name": "Data In", "asset_id": 61016, "site_link": "https://example.com"}]. Plain strings work too, and the forms can be mixed. Preference only; mutually exclusive with --choices.',
    )
    .option('--scale-type <scale>', 'Scale type (for likert)')
    .option('--custom-choices <items...>', 'Custom scale labels (for likert with scale_type=custom)')
    .option('--allow-multiple', 'Allow multiple selections (for multiple_choice)')
    .option('--selection-limit <n>', '"Select up to N" on a multiple_choice question (the editor\'s Selection Limit): 2 to the number of choices, with --allow-multiple')
    .option('--randomize-choices', 'Randomize choice order (for multiple_choice)')
    .option('--categories <items...>', 'Categories (for matrix, card_sort)')
    .option('--points <n>', 'Total points to allocate (for point_allocation)')
    .option('--points-label <label>', 'Label for points (for point_allocation)')
    .option('--random-category-order', 'Randomize category order (for card_sort)')
    .option('--can-skip-cards', 'Allow skipping cards (for card_sort)')
    .option('--asset-id <id>', 'Stimulus asset ID, shown with the question (free_response, multiple_choice, likert, nps, ranking, matrix, point_allocation, max_diff; an image is required for click_test). Not preference (asset_id goes on each option in --variations) or card_sort (no stimulus slot).')
    .option('--site-link <url>', 'Site link URL (free_response and click_test only)')
    .option('--hotspots <json>', 'Hotspots as JSON array or @path/to/file.json (for click_test): [{name?, x, y, width, height, priority?}]')
    .option('--skip-question-intro', 'Skip the question introduction card, so participants open straight on the stimulus and answers (disable_instruction_card; "Skip question introduction" in the editor)')
    .option('--display-seconds <seconds>', 'Image display timer: show the --asset-id image for 5, 10 or 15 seconds, then hide it and reveal the question (a flash test — not a limit on answering). Needs an image --asset-id; not on preference, card_sort or click_test.')
    .option('--branching <json>', 'Branching as JSON array or @file (single-select multiple_choice; requires a Helio Enterprise account): [{choice, action: skip_to_question|end_test, question?|section_id?, message?, redirect_url?}]. Skips are forward-only.')
    .option('--position <n>', 'Insert at this 1-based position (appends if omitted)')
    .option('--followup <text>', 'Follow-up question text')
    .option('--followup-required', 'Mark the follow-up as required')
    .option('--followup-for-choices <positions...>', '0-based choice positions that trigger the follow-up')
    .action(
      withErrorHandling(async (id: string, cmdOpts) => {
        // Build question object from flags
        const question: QuestionInput = {
          type: cmdOpts.type,
          instructions: cmdOpts.instructions,
        };
        if (cmdOpts.choices) question.choices = cmdOpts.choices;
        if (cmdOpts.variations) question.variations = parseJsonArrayFlag(cmdOpts.variations, '--variations');
        if (cmdOpts.scaleType) question.scale_type = cmdOpts.scaleType;
        if (cmdOpts.customChoices) question.custom_choices = cmdOpts.customChoices;
        if (cmdOpts.allowMultiple) question.allow_multiple = true;
        if (cmdOpts.selectionLimit !== undefined) question.selection_limit = parseSelectionLimitFlag(cmdOpts.selectionLimit);
        if (cmdOpts.randomizeChoices) question.randomize_choices = true;
        if (cmdOpts.categories) question.categories = cmdOpts.categories;
        if (cmdOpts.points) question.points = parsePositiveInt(cmdOpts.points, '--points');
        if (cmdOpts.pointsLabel) question.points_label = cmdOpts.pointsLabel;
        if (cmdOpts.randomCategoryOrder) question.random_category_order = true;
        if (cmdOpts.canSkipCards) question.can_skip_cards = true;
        if (cmdOpts.assetId) question.asset_id = cmdOpts.assetId;
        if (cmdOpts.siteLink) question.site_link = cmdOpts.siteLink;
        if (cmdOpts.hotspots) question.hotspots = parseJsonOrFile(cmdOpts.hotspots) as unknown[];
        if (cmdOpts.skipQuestionIntro) question.disable_instruction_card = true;
        if (cmdOpts.displaySeconds !== undefined) question.display_seconds = parseDisplaySecondsFlag(cmdOpts.displaySeconds);
        if (cmdOpts.branching) question.branching = parseJsonOrFile(cmdOpts.branching) as unknown[];
        if (cmdOpts.position) question.position = parsePositiveInt(cmdOpts.position, '--position');
        const followup = buildFollowupFromFlags(cmdOpts);
        assertFollowupChoicesInRange(followup, question.choices);
        if (followup) question.followup = followup;

        // Validate the single question
        const errors = validateQuestions([question], { standalone: true });
        if (errors.length > 0) {
          if (isJsonMode()) {
            printJson({ valid: false, errors });
          } else {
            console.log(formatValidationErrors(errors));
          }
          return;
        }

        const client = makeClient(program);
        const data = await client.post(`tests/${id}/questions/add_question`, question);
        if (isJsonMode()) {
          // Faithful passthrough. Note that on the append path the API's
          // `position` is screen-based (question number + 1, counting the
          // intro card) and does NOT round-trip into --position. Tracked
          // upstream in zurb/helio.
          printJson(data);
        } else {
          console.log(`\x1b[32m✓\x1b[0m Added ${cmdOpts.type} question to test ${id}`);
          const shown = { ...(data as Record<string, unknown>) };
          if (question.position == null && 'position' in shown) {
            // Appending: suppress rather than print a number that looks like a
            // --position value but isn't one.
            delete shown.position;
          }
          printKeyValue(shown);
          if (question.position == null) {
            console.log(
              `  \x1b[90mappended to the end — re-run \x1b[0mtests order\x1b[90m for question numbers\x1b[0m`,
            );
          }
        }
      }),
    );

  cmd
    .command('edit-question <test-id> <section-id>')
    .description('Replace a question on a draft test, keeping its position, section id and the skip rules that point at it (or edit instructions/assets/choices/hotspots/brand-choice/randomize/follow-ups on a UX metric section)')
    .option('--type <type>', 'Question type (required for regular questions, omit for UX metric sections)')
    .option('--instructions <text>', 'Question text')
    .option('--choices <items...>', 'Choices')
    .option(
      '--variations <json>',
      'Preference options as a JSON array or @path/to/file.json — the form that carries an image per option: [{"name": "Data In", "asset_id": 61016, "site_link": "https://example.com"}]. Plain strings work too, and the forms can be mixed. Preference only; mutually exclusive with --choices.',
    )
    .option('--scale-type <scale>', 'Scale type (for likert)')
    .option('--custom-choices <items...>', 'Custom scale labels')
    .option('--allow-multiple', 'Allow multiple selections')
    .option('--selection-limit <n>', '"Select up to N" (multiple_choice with --allow-multiple; 2 to the number of choices). --type replacement only, and a replacement rebuilds the question, so pass it again to keep it.')
    .option('--randomize-choices', 'Randomize choice order')
    .option('--no-randomize-choices', 'Disable randomized choice order')
    .option('--categories <items...>', 'Categories')
    .option('--points <n>', 'Total points')
    .option('--points-label <label>', 'Label for points')
    .option('--random-category-order', 'Randomize category order')
    .option('--can-skip-cards', 'Allow skipping cards')
    .option('--asset-id <id>', 'Stimulus asset ID (see add-question for the types that take one; also a safe edit on a UX metric section)')
    .option('--site-link <url>', 'Site link URL (free_response and click_test on a --type replacement; also a safe edit on a UX metric section)')
    .option('--skip-question-intro', 'Skip the question introduction card (disable_instruction_card). On a regular question it goes with --type, and the replacement rebuilds the question from the flags given, so pass it again to keep it. On a UX metric section (no --type) it is a safe edit on its own.')
    .option('--no-skip-question-intro', 'Show the question introduction card (the default)')
    .option('--display-seconds <seconds>', 'Image display timer (5, 10 or 15; needs an image --asset-id). --type replacement only, and a replacement rebuilds the question from the flags given, so pass it again to keep the timer.')
    .option('--hotspots <json>', 'Hotspots as JSON array or @path/to/file.json, for a click_test question or a click section of a UX metric: [{name?, x, y, width, height, priority?}]. Replaces the existing set.')
    .option('--brand-choice <index>', '0-based index of the choice that is your brand (brand_score market recognition section only)')
    .option('--branching <json>', 'Branching as JSON array or @file (single-select multiple_choice; requires a Helio Enterprise account): [{choice, action: skip_to_question|end_test, question?|section_id?, message?, redirect_url?}]. Skips are forward-only.')
    .option('--followup <text>', 'Follow-up question text')
    .option('--followup-required', 'Mark the follow-up as required')
    .option('--followup-for-choices <positions...>', '0-based choice positions that trigger the follow-up')
    .option('--remove-followup', 'Remove the existing follow-up from this question')
    .action(
      withErrorHandling(async (testId: string, sectionId: string, cmdOpts) => {
        if (cmdOpts.removeFollowup && cmdOpts.followup) {
          throw new Error('Use either --followup or --remove-followup, not both.');
        }
        if (cmdOpts.removeFollowup && (cmdOpts.followupRequired || cmdOpts.followupForChoices)) {
          throw new Error('--remove-followup cannot be combined with --followup-required or --followup-for-choices.');
        }

        const question: QuestionInput = {};
        if (cmdOpts.type) question.type = cmdOpts.type;
        if (cmdOpts.instructions) question.instructions = cmdOpts.instructions;
        if (cmdOpts.choices) question.choices = cmdOpts.choices;
        if (cmdOpts.variations) question.variations = parseJsonArrayFlag(cmdOpts.variations, '--variations');
        if (cmdOpts.scaleType) question.scale_type = cmdOpts.scaleType;
        if (cmdOpts.customChoices) question.custom_choices = cmdOpts.customChoices;
        if (cmdOpts.allowMultiple) question.allow_multiple = true;
        if (cmdOpts.selectionLimit !== undefined) question.selection_limit = parseSelectionLimitFlag(cmdOpts.selectionLimit);
        if (cmdOpts.randomizeChoices !== undefined) question.randomize_choices = cmdOpts.randomizeChoices;
        if (cmdOpts.categories) question.categories = cmdOpts.categories;
        if (cmdOpts.points) question.points = parsePositiveInt(cmdOpts.points, '--points');
        if (cmdOpts.pointsLabel) question.points_label = cmdOpts.pointsLabel;
        if (cmdOpts.randomCategoryOrder) question.random_category_order = true;
        if (cmdOpts.canSkipCards) question.can_skip_cards = true;
        if (cmdOpts.assetId) question.asset_id = cmdOpts.assetId;
        if (cmdOpts.siteLink) question.site_link = cmdOpts.siteLink;
        if (cmdOpts.hotspots) question.hotspots = parseJsonOrFile(cmdOpts.hotspots) as unknown[];
        if (cmdOpts.skipQuestionIntro !== undefined) question.disable_instruction_card = cmdOpts.skipQuestionIntro;
        if (cmdOpts.displaySeconds !== undefined) question.display_seconds = parseDisplaySecondsFlag(cmdOpts.displaySeconds);
        if (cmdOpts.brandChoice !== undefined) {
          const parsed = Number(cmdOpts.brandChoice);
          if (!Number.isInteger(parsed) || parsed < 0) {
            throw new Error('--brand-choice must be a 0-based choice index (a non-negative integer).');
          }
          question.brand_choice = parsed;
        }
        if (cmdOpts.branching) question.branching = parseJsonOrFile(cmdOpts.branching) as unknown[];
        if (cmdOpts.removeFollowup) {
          question.followup = { remove: true };
        } else {
          const followup = buildFollowupFromFlags(cmdOpts);
          assertFollowupChoicesInRange(followup, question.choices);
          if (followup) question.followup = followup;
        }

        // If type is provided, this is a full question replacement — validate normally
        if (question.type) {
          if (!question.instructions) {
            throw new Error('--instructions is required when --type is provided.');
          }
          // Only a UX metric section carries a brand choice, and --type means a
          // regular question. The API would drop this silently, leaving the
          // caller believing they marked a brand.
          if (question.brand_choice !== undefined) {
            throw new Error(
              '--brand-choice applies only to a UX metric section, which is the mode entered by omitting --type. Drop --type, or drop --brand-choice.',
            );
          }
          const errors = validateQuestions([question], { standalone: true });
          if (errors.length > 0) {
            if (isJsonMode()) {
              printJson({ valid: false, errors });
            } else {
              console.log(formatValidationErrors(errors));
            }
            return;
          }
        } else {
          if (question.display_seconds !== undefined) {
            throw new Error(
              '--display-seconds needs --type: the API ignores the image display timer on a UX metric section, so set that one in the Helio editor.',
            );
          }
          // UX metric section edit — reject structural flags
          const structuralFlags: [string, string][] = [
            // No UX metric emits a preference section, so --variations here is
            // always aimed at the wrong kind of section.
            ['variations', '--variations'],
            ['scale_type', '--scale-type'],
            ['custom_choices', '--custom-choices'],
            ['allow_multiple', '--allow-multiple'],
            ['selection_limit', '--selection-limit'],
            ['categories', '--categories'],
            ['points', '--points'],
            ['points_label', '--points-label'],
            ['random_category_order', '--random-category-order'],
            ['can_skip_cards', '--can-skip-cards'],
            ['branching', '--branching'],
          ];
          const present = structuralFlags
            .filter(([key]) => (question as Record<string, unknown>)[key] !== undefined)
            .map(([, flag]) => flag);
          if (present.length > 0) {
            throw new Error(`Structural flags not allowed without --type (UX metric sections only support safe edits): ${present.join(', ')}`);
          }
          // hotspots and brand_choice are safe on a metric section: both target
          // what the metric scores against, not the section's structure. The
          // API rejects hotspots on a non-click section and brand_choice
          // anywhere but brand_score's market recognition section.
          if (question.hotspots !== undefined) {
            const hotspotErrors: ValidationError[] = [];
            if (!Array.isArray(question.hotspots)) {
              // validateHotspots reads .length, so a non-array would loop zero
              // times and report nothing — guard before, as the --type path does.
              hotspotErrors.push({ question: 0, field: 'hotspots', message: 'Must be an array of hotspot objects' });
            } else {
              validateHotspots(question.hotspots, 0, 'hotspots', hotspotErrors);
            }
            if (hotspotErrors.length > 0) {
              if (isJsonMode()) {
                printJson({ valid: false, errors: hotspotErrors });
              } else {
                console.log(formatValidationErrors(hotspotErrors));
              }
              return;
            }
          }
          // At least one safe field must be provided
          if (
            !question.instructions &&
            !question.asset_id &&
            !question.site_link &&
            !question.choices &&
            question.hotspots === undefined &&
            question.brand_choice === undefined &&
            question.randomize_choices === undefined &&
            question.disable_instruction_card === undefined &&
            !question.followup
          ) {
            throw new Error(
              'Provide at least one of --instructions, --asset-id, --site-link, --choices, --hotspots, --brand-choice, --randomize-choices, --skip-question-intro / --no-skip-question-intro, --followup, or --remove-followup.',
            );
          }
        }

        const client = makeClient(program);
        let data: unknown;
        try {
          data = await client.patch(`tests/${testId}/questions/${sectionId}/update_question`, question);
        } catch (err) {
          throw regularQuestionNeedsTypeHint(err, question) ?? err;
        }
        if (isJsonMode()) {
          printJson(data);
        } else {
          const verb = question.type ? 'Replaced' : 'Updated';
          console.log(`\x1b[32m✓\x1b[0m ${verb} question ${sectionId} on test ${testId}`);
          printKeyValue(data as Record<string, unknown>);
        }
      }),
    );

  cmd
    .command('remove-question <test-id> <section-id>')
    .description('Remove a question from a draft test')
    .action(
      withErrorHandling(async (testId: string, sectionId: string) => {
        const client = makeClient(program);
        const data = await client.delete(`tests/${testId}/questions/${sectionId}/remove_question`);
        if (isJsonMode()) {
          printJson(data);
        } else {
          console.log(`\x1b[32m✓\x1b[0m Removed question ${sectionId} from test ${testId}`);
          printKeyValue(data as Record<string, unknown>);
        }
      }),
    );

  cmd
    .command('add-ux-metrics <id>')
    .description('Add UX metrics to an existing draft test')
    .option('--metrics <types...>', 'UX metric types to add')
    .option(
      '--metrics-json <json>',
      'UX metrics as a JSON array or @path/to/file.json (object form: per-metric context, per-section instructions/assets/followups/hotspots/choices/brand_choice/randomize_choices/disable_instruction_card)',
    )
    .option('--ux-metrics <types...>', 'Alias for --metrics (matches tests create)')
    .option('--ux-metrics-json <json>', 'Alias for --metrics-json (matches tests create)')
    .option('--position <n>', 'Insert the metric block at this 1-based position (appends if omitted)')
    .action(
      withErrorHandling(async (id: string, cmdOpts) => {
        const metricsFlag = cmdOpts.metrics ?? cmdOpts.uxMetrics;
        const metricsJsonFlag = cmdOpts.metricsJson ?? cmdOpts.uxMetricsJson;
        if (metricsFlag && metricsJsonFlag) {
          throw new Error('Use either --metrics or --metrics-json, not both.');
        }
        if (!metricsFlag && !metricsJsonFlag) {
          throw new Error('Provide --metrics or --metrics-json.');
        }

        let metrics: UxMetricEntry[];
        if (metricsJsonFlag) {
          metrics = parseJsonArrayFlag(metricsJsonFlag, '--metrics-json') as UxMetricEntry[];
        } else {
          metrics = metricsFlag;
        }

        const errors = validateUxMetrics(metrics);
        if (errors.length > 0) {
          if (isJsonMode()) {
            printJson({ valid: false, errors });
          } else {
            console.log(formatValidationErrors(errors));
          }
          return;
        }

        const body: Record<string, unknown> = { add_ux_metrics: metrics };
        if (cmdOpts.position) {
          body.add_ux_metrics_position = parsePositiveInt(cmdOpts.position, '--position');
        }

        const metricLabel = metrics
          .map(m => (typeof m === 'string' ? m : (m as UxMetricObjectInput).type))
          .join(', ');

        const client = makeClient(program);
        const data = await client.patch(`tests/${id}`, body);
        const metricWarnings = uxMetricWarnings(metrics);
        if (isJsonMode()) {
          printJson(metricWarnings.length ? { ...(data as object), warnings: metricWarnings } : data);
        } else {
          console.log(`\x1b[32m✓\x1b[0m Added UX metrics to test ${id}: ${metricLabel}`);
          for (const w of metricWarnings) {
            console.log(`  \x1b[33m⚠\x1b[0m ${w}`);
          }
          printKeyValue(data as Record<string, unknown>);
        }
      }),
    );

  cmd
    .command('remove-ux-metrics <id>')
    .description('Remove UX metrics from an existing draft test (by type, or by metric id to target one instance)')
    .option('--metrics <ids...>', 'UX metric types or metric ids to remove. A type removes every instance of it; a metric id (from the ux_metrics summary) removes just that one.')
    .option('--ux-metrics <ids...>', 'Alias for --metrics (matches tests create)')
    .action(
      withErrorHandling(async (id: string, cmdOpts) => {
        const metrics: string[] | undefined = cmdOpts.metrics ?? cmdOpts.uxMetrics;
        if (!metrics) {
          throw new Error('Provide --metrics (or --ux-metrics).');
        }

        // Basic validation — just check entries are strings
        const errors: ValidationError[] = [];
        for (let i = 0; i < metrics.length; i++) {
          if (typeof metrics[i] !== 'string' || !metrics[i].trim()) {
            errors.push({ question: 0, field: `metrics[${i}]`, message: 'Each metric type must be a non-empty string' });
          }
        }
        if (errors.length > 0) {
          if (isJsonMode()) {
            printJson({ valid: false, errors });
          } else {
            console.log(formatValidationErrors(errors));
          }
          return;
        }

        const client = makeClient(program);

        // Removing sections resets any branch pointing into them, server-side
        // and silently. Warn first so the loss is visible to the caller.
        let branchingReset = false;
        try {
          const show = (await client.get(`tests/${id}`)) as { test: Record<string, unknown> };
          branchingReset = show.test?.has_branching === true;
        } catch {
          // Non-fatal: the removal itself is the operation that matters.
        }

        const data = await client.patch(`tests/${id}`, { remove_ux_metrics: metrics });
        if (isJsonMode()) {
          printJson(branchingReset ? { ...(data as object), branching_reset: true } : data);
        } else {
          console.log(`\x1b[32m✓\x1b[0m Removed UX metrics from test ${id}: ${metrics.join(', ')}`);
          if (branchingReset) {
            console.log(
              `  \x1b[33m⚠\x1b[0m This test had branching. Branches targeting removed sections were reset — re-check with \x1b[1mtests get ${id}\x1b[0m.`,
            );
          }
          printKeyValue(data as Record<string, unknown>);
        }
      }),
    );

  cmd
    .command('reorder <id>')
    .description('Reorder questions and UX metric groups on a draft test')
    .requiredOption('--order <blocks...>', 'Ordered block references: "section:<uuid-or-id>", or "metric:<type>" / "metric:<uuid>". A type that is on the test more than once must be given as metric:<uuid> (from the ux_metrics summary) — metric:<type> is ambiguous and rejected.')
    .action(
      withErrorHandling(async (id: string, cmdOpts) => {
        const order: string[] = cmdOpts.order;

        // Client-side validation
        const errors: ValidationError[] = [];
        for (let i = 0; i < order.length; i++) {
          const entry = order[i];
          if (!entry.match(/^section:.+$/) && !entry.match(/^metric:.+$/)) {
            errors.push({
              question: 0,
              field: `order[${i}]`,
              message: `Invalid block "${entry}". Must be "section:<uuid-or-id>" or "metric:<type>"`,
            });
          }
        }
        const seen = new Set<string>();
        for (let i = 0; i < order.length; i++) {
          if (seen.has(order[i])) {
            errors.push({ question: 0, field: `order[${i}]`, message: `Duplicate block "${order[i]}"` });
          }
          seen.add(order[i]);
        }
        if (errors.length > 0) {
          if (isJsonMode()) {
            printJson({ valid: false, errors });
          } else {
            console.log(formatValidationErrors(errors));
          }
          return;
        }

        const client = makeClient(program);
        const data = await client.patch(`tests/${id}`, { reorder: order });
        if (isJsonMode()) {
          printJson(data);
        } else {
          console.log(`\x1b[32m✓\x1b[0m Reordered test ${id}`);
          const result = data as Record<string, unknown>;
          if (Array.isArray(result.order)) {
            console.log('\nNew order:');
            for (let i = 0; i < result.order.length; i++) {
              console.log(`  ${i + 1}. ${result.order[i]}`);
            }
          }
        }
      }),
    );

  cmd
    .command('send <id>')
    .description('Launch a draft test (panel tests start recruiting; customer-list tests enqueue invites)')
    .action(
      withErrorHandling(async (id: string) => {
        const client = makeClient(program);
        let data: unknown;
        try {
          data = await client.post(`tests/${id}/send_test`);
        } catch (err) {
          throw enrichSendError(err);
        }
        if (isJsonMode()) {
          printJson(data);
        } else {
          printKeyValue(data as Record<string, unknown>);
          // test_take_url is null for non-open tests by design — participants
          // come from the panel or list, so there is no link to hand out.
        }
      }),
    );

  cmd
    .command('validate <id>')
    .description('Check if a test is ready to launch')
    .action(
      withErrorHandling(async (id: string) => {
        const client = makeClient(program);
        const data = (await client.get(`tests/${id}/validate`)) as {
          valid: boolean;
          launch_blockers: { type: string; field?: string; message: string }[];
          estimated_spend: number;
          answers_remaining: number;
          status: string;
          question_count: number;
        };
        if (isJsonMode()) {
          printJson(data);
        } else {
          if (data.valid) {
            console.log(`\x1b[32m✓ Ready to launch\x1b[0m`);
            console.log(`  Status:     ${data.status}`);
            console.log(`  Questions:  ${data.question_count}`);
            console.log(`  Est. spend: ${data.estimated_spend} answers`);
            console.log(`  Available:  ${data.answers_remaining} answers`);
          } else {
            console.log(`\x1b[33m✗ Not ready to launch\x1b[0m\n`);
            for (const b of data.launch_blockers) {
              console.log(`  - ${b.message}`);
            }
            console.log();
            console.log(`  Questions:  ${data.question_count}`);
            console.log(`  Est. spend: ${data.estimated_spend} answers`);
            console.log(`  Available:  ${data.answers_remaining} answers`);
          }
        }
      }),
    );

  cmd
    .command('update <id>')
    .description('Update a draft test (fields, or replace the audience for the clone-then-retarget flow)')
    .option('--name <name>', 'New test name')
    .option('--intro <text>', 'New introduction text')
    .option('--thanks-message <text>', 'Message participants see when they finish (the editor\'s Thank You message)')
    .option('--clear-thanks-message', 'Go back to Helio\'s default thank-you message')
    .option('--target-audience-size <n>', 'New target audience size')
    .option(
      '--audience-type <type>',
      'Replace the audience wholesale: open, basic, targeted, advanced, customer_list (draft tests only; size carries over unless --target-audience-size is also passed)',
    )
    .option('--audiences <ids...>', 'Audience ids (required for advanced/customer_list; needs --audience-type)')
    .option(
      '--demographics <json>',
      'Demographic filters as JSON object or @file (required for targeted, optional for advanced; needs --audience-type). Keys: gender, age, income, education, continent, country.',
    )
    .option(
      '--exclude-tests <ids...>',
      'Replace the exclusion list wholesale with these test ids (panel audiences only; max 5, or 30 on internal_group accounts). Unlike --audiences this does not need --audience-type — without one it applies to the audience the test already has.',
    )
    .option('--clear-exclude-tests', 'Clear the exclusion list. Always allowed, whatever the audience type or account.')
    .option(
      '--devices <names...>',
      'Replace the device targeting: any of desktop, tablet, mobile (space- or comma-separated). Pass all three to allow every device again. Set it before `tests send` — the panel reads it at send time.',
    )
    .action(
      withErrorHandling(async (id: string, cmdOpts) => {
        const client = makeClient(program);
        const body: Record<string, unknown> = {};
        if (cmdOpts.name) body.name = cmdOpts.name;
        if (cmdOpts.intro) body.intro = cmdOpts.intro;
        if (cmdOpts.thanksMessage !== undefined && cmdOpts.clearThanksMessage) {
          throw new Error('Use either --thanks-message or --clear-thanks-message, not both.');
        }
        // !== undefined, not truthiness: --thanks-message "" is a request to reset to the default.
        if (cmdOpts.thanksMessage !== undefined) body.thanks_message = cmdOpts.thanksMessage;
        // null, not "": the API reads both as "back to the default".
        if (cmdOpts.clearThanksMessage) body.thanks_message = null;
        if (cmdOpts.targetAudienceSize) body.target_audience_size = parsePositiveInt(cmdOpts.targetAudienceSize, '--target-audience-size');

        if (cmdOpts.excludeTests && cmdOpts.clearExcludeTests) {
          throw new Error('Use either --exclude-tests or --clear-exclude-tests, not both.');
        }

        // The audience is replaced wholesale, so the type anchors the change —
        // the API 400s on audiences/demographics without it, and so do we.
        // Exclusions are the exception: PATCH applies them to whatever quota
        // the test has, so they stand alone.
        const demographics = cmdOpts.demographics ? parseJsonOrFile(cmdOpts.demographics) : undefined;
        if (cmdOpts.audienceType) {
          const audienceErrors = validateAudienceConfig({
            audienceType: cmdOpts.audienceType,
            audiences: cmdOpts.audiences,
            demographics,
            excludeTestIds: cmdOpts.excludeTests,
            testId: id,
          });
          if (audienceErrors.length > 0) {
            throw new Error(audienceErrors.join('\n'));
          }
          body.audience_type = cmdOpts.audienceType;
          if (cmdOpts.audiences) body.audiences = cmdOpts.audiences;
          if (demographics !== undefined) body.demographics = demographics;
        } else if (cmdOpts.audiences || demographics !== undefined) {
          throw new Error(
            '--audiences and --demographics replace the audience and require --audience-type to say what kind it becomes.',
          );
        } else if (cmdOpts.excludeTests) {
          // No type in this request, so the panel-only gate isn't checkable
          // here — the server applies it against the existing quota.
          const excludeErrors = validateExcludeTestIds({ excludeTestIds: cmdOpts.excludeTests, testId: id });
          if (excludeErrors.length > 0) {
            throw new Error(excludeErrors.join('\n'));
          }
        }

        // Clearing is exempt from every gate upstream, so [] is always safe.
        if (cmdOpts.clearExcludeTests) body.exclude_test_ids = [];
        else if (cmdOpts.excludeTests) body.exclude_test_ids = cmdOpts.excludeTests;

        // A list replaces the set; leaving the flag off leaves targeting alone.
        const devices = cmdOpts.devices ? parseDevices(cmdOpts.devices) : undefined;
        if (devices) {
          const deviceErrors = validateDevices(devices);
          if (deviceErrors.length > 0) {
            throw new Error(deviceErrors.join('\n'));
          }
          body.devices = devices;
        }

        if (Object.keys(body).length === 0) {
          throw new Error(
            'At least one field is required: --name, --intro, --thanks-message, --clear-thanks-message, --target-audience-size, --audience-type, --exclude-tests, --clear-exclude-tests, or --devices',
          );
        }

        const data = await client.patch(`tests/${id}`, body);
        const warnings = excludeTestWarnings(cmdOpts.excludeTests);
        if (isJsonMode()) {
          printJson(warnings.length ? { ...(data as object), warnings } : data);
        } else {
          // The response echoes the audience summary — print it as
          // confirmation of what the quota actually became.
          const { audience, ...rest } = data as Record<string, unknown> & {
            audience?: AudienceData | null;
          };
          console.log(`\x1b[32m✓\x1b[0m Test updated`);
          printKeyValue(rest);
          // The response doesn't echo devices; a 200 means the set was taken.
          if (devices) console.log(`  Devices: ${formatDevices(devices)}`);
          if (audience) {
            console.log();
            printAudience(audience);
          }
          for (const w of warnings) {
            console.log(`  \x1b[33m⚠\x1b[0m ${w}`);
          }
        }
      }),
    );

  cmd
    .command('clone <id>')
    .description('Clone a test into a new draft (copies questions, UX metrics, branching, and audience)')
    .action(
      withErrorHandling(async (id: string) => {
        const client = makeClient(program);
        const data = (await client.post(`tests/${id}/clone`)) as {
          test_id: string;
          source_test_id: string;
          name: string;
          status: string;
          project_id: string | null;
          question_count: number;
          preview_test_url: string;
        };
        if (isJsonMode()) {
          printJson(data);
        } else {
          console.log(`\x1b[32m✓\x1b[0m Cloned test ${data.source_test_id}`);
          printKeyValue(data as unknown as Record<string, unknown>);
        }
      }),
    );

  cmd
    .command('delete <id>')
    .description('Delete a draft test')
    .action(
      withErrorHandling(async (id: string) => {
        const client = makeClient(program);
        const data = await client.delete(`tests/${id}`);
        if (isJsonMode()) {
          printJson(data);
        } else {
          console.log(`\x1b[32m✓\x1b[0m Test deleted`);
        }
      }),
    );

  cmd
    .command('responses <id>')
    .description('Get all responses for a test')
    .action(
      withErrorHandling(async (id: string) => {
        const client = makeClient(program);
        const data = (await client.get(`tests/${id}/responses`)) as {
          responses: Record<string, unknown>[];
        };
        if (isJsonMode()) {
          printJson(data);
        } else {
          printTable(data.responses, ['id', 'name', 'email', 'created_at']);
        }
      }),
    );

  registerExportCsvCommand(cmd, program);

  cmd
    .command('report <id>')
    .description('Get aggregated report data')
    .option(
      '--include <values>',
      'Comma-separated: questions_summary,questions_followups,questions_responses,audiences_summary,demographics,ux_metrics,prototype_journeys,participants,filter_options',
      'questions_summary',
    )
    .option('--limit <n>', 'Limit for questions_responses')
    .option('--offset <n>', 'Offset for questions_responses')
    .option('--section-id <id>', 'Filter to a specific section')
    .option('--age <values...>', 'Filter by age brackets')
    .option('--gender <values...>', 'Filter by gender')
    .option('--country <values...>', 'Filter by country')
    .option('--state <values...>', 'Filter by state')
    .option('--city <values...>', 'Filter by city')
    .option('--income <values...>', 'Filter by income')
    .option('--education <values...>', 'Filter by education')
    .option('--company <values...>', 'Filter by company')
    .option('--sentiment <values...>', 'Filter by sentiment')
    .option('--segment-id <values...>', 'Filter by audience segment ID')
    .option('--response-time <values...>', 'Filter by response time')
    .option('--hidden <bool>', 'Filter by hidden status')
    .option('--flagged <bool>', 'Filter by flagged status')
    .action(
      withErrorHandling(async (id: string, cmdOpts) => {
        const client = makeClient(program);
        const params: Record<string, unknown> = {
          include: cmdOpts.include,
        };
        if (cmdOpts.limit) params.limit = cmdOpts.limit;
        if (cmdOpts.offset) params.offset = cmdOpts.offset;
        if (cmdOpts.sectionId) params.section_id = cmdOpts.sectionId;
        if (cmdOpts.age) params.age = cmdOpts.age;
        if (cmdOpts.gender) params.gender = cmdOpts.gender;
        if (cmdOpts.country) params.country = cmdOpts.country;
        if (cmdOpts.state) params.state = cmdOpts.state;
        if (cmdOpts.city) params.city = cmdOpts.city;
        if (cmdOpts.income) params.income = cmdOpts.income;
        if (cmdOpts.education) params.education = cmdOpts.education;
        if (cmdOpts.company) params.company = cmdOpts.company;
        if (cmdOpts.sentiment) params.sentiment = cmdOpts.sentiment;
        if (cmdOpts.segmentId) params.segment_id = cmdOpts.segmentId;
        if (cmdOpts.responseTime) params.response_time = cmdOpts.responseTime;
        if (cmdOpts.hidden) params.hidden = cmdOpts.hidden;
        if (cmdOpts.flagged) params.flagged = cmdOpts.flagged;

        const data = await client.get(`tests/${id}/report`, params);
        // Report data is complex nested JSON — always output as JSON
        printJson(data);
      }),
    );

  cmd
    .command('participants <id>')
    .description("Per-respondent journeys: each person's answers stitched together in order")
    .option('--participant <rsp_id>', 'Show only one respondent (matches participant_id)')
    .option('--group-by <field>', 'Group respondents by: cohort or audience_type')
    .option('--limit <n>', 'Show at most N respondents (applied client-side)')
    .option('--offset <n>', 'Skip the first N respondents (applied client-side)')
    .option('--age <values...>', 'Filter by age brackets')
    .option('--gender <values...>', 'Filter by gender')
    .option('--country <values...>', 'Filter by country')
    .option('--state <values...>', 'Filter by state')
    .option('--city <values...>', 'Filter by city')
    .option('--income <values...>', 'Filter by income')
    .option('--education <values...>', 'Filter by education')
    .option('--company <values...>', 'Filter by company')
    .option('--sentiment <values...>', 'Filter by sentiment')
    .option('--segment-id <values...>', 'Filter by audience segment ID')
    .option('--response-time <values...>', 'Filter by response time')
    .option('--hidden <bool>', 'Filter by hidden status')
    .option('--flagged <bool>', 'Filter by flagged status')
    .action(
      withErrorHandling(async (id: string, cmdOpts) => {
        const client = makeClient(program);
        const params: Record<string, unknown> = { include: 'participants' };
        if (cmdOpts.age) params.age = cmdOpts.age;
        if (cmdOpts.gender) params.gender = cmdOpts.gender;
        if (cmdOpts.country) params.country = cmdOpts.country;
        if (cmdOpts.state) params.state = cmdOpts.state;
        if (cmdOpts.city) params.city = cmdOpts.city;
        if (cmdOpts.income) params.income = cmdOpts.income;
        if (cmdOpts.education) params.education = cmdOpts.education;
        if (cmdOpts.company) params.company = cmdOpts.company;
        if (cmdOpts.sentiment) params.sentiment = cmdOpts.sentiment;
        if (cmdOpts.segmentId) params.segment_id = cmdOpts.segmentId;
        if (cmdOpts.responseTime) params.response_time = cmdOpts.responseTime;
        if (cmdOpts.hidden) params.hidden = cmdOpts.hidden;
        if (cmdOpts.flagged) params.flagged = cmdOpts.flagged;

        const data = (await client.get(`tests/${id}/report`, params)) as ParticipantsReportResponse;
        let participants = data.participants ?? [];

        if (cmdOpts.participant) {
          participants = participants.filter(p => p.participant_id === cmdOpts.participant);
        }
        // Pagination is applied client-side over the returned array so the
        // result is predictable regardless of server-side scoping.
        const offset = cmdOpts.offset ? Number(cmdOpts.offset) : 0;
        if (offset) participants = participants.slice(offset);
        if (cmdOpts.limit) participants = participants.slice(0, Number(cmdOpts.limit));

        if (isJsonMode()) {
          printJson({ study: data.study, participants });
          return;
        }

        if (participants.length === 0) {
          console.log('No participants. (Report may still be processing, or filters matched nobody.)');
          return;
        }

        const groupBy: GroupBy | undefined =
          cmdOpts.groupBy === 'cohort' || cmdOpts.groupBy === 'audience_type'
            ? cmdOpts.groupBy
            : undefined;

        console.log(`\n\x1b[1m${participants.length} participant${participants.length === 1 ? '' : 's'}\x1b[0m`);

        if (groupBy) {
          for (const group of groupParticipants(participants, groupBy)) {
            console.log(`\n\x1b[36m■ ${group.label}\x1b[0m  \x1b[90m(${group.items.length})\x1b[0m`);
            group.items.forEach((p, i) => {
              console.log();
              for (const line of renderParticipant(p, i + 1)) console.log(line);
            });
          }
        } else {
          participants.forEach((p, i) => {
            console.log();
            printSeparator();
            for (const line of renderParticipant(p, i + 1)) console.log(line);
          });
        }
      }),
    );
}
