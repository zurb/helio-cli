import { Command } from 'commander';
import { isJsonMode, printJson } from '../output.js';

const GUIDE = `
\x1b[1mHelio CLI — Quick Start Guide\x1b[0m

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

\x1b[1m1. AUTHENTICATION\x1b[0m

  Sign in through your browser (opens Helio; click Authorize):
    $ helio-cli auth login

  The sign-in acts as you and lasts 30 days. If you can use more than one Helio account,
  auth login asks which one to work in. Change it any time:
    $ helio-cli accounts list              # the accounts you can work in (* = current)
    $ helio-cli accounts use "Zazzle"      # work there from now on (name or id)
    $ helio-cli --account ZURB tests list  # one command somewhere else
    $ helio-cli accounts clear             # follow the account picked in the Helio web app
  Writes print the account they landed in (Account: Zazzle) on stderr.

  For scripts and CI, use an account's API keys instead. Get them from
  \x1b[4mhttps://my.helio.app/account/organization\x1b[0m (scroll to API section), then:
    $ helio-cli auth login --api-keys
  Or use environment variables:
    $ export HELIO_API_ID=your_id
    $ export HELIO_API_TOKEN=your_token

  Verify everything works:
    $ helio-cli doctor

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

\x1b[1m2. BROWSING YOUR ACCOUNT\x1b[0m

  List projects:
    $ helio-cli projects list
    $ helio-cli projects list --name "UX Research"
    $ helio-cli p list                     # shorthand alias

  Create or rename a project:
    $ helio-cli projects create --name "Checkout redesign" --tags ux q4
    $ helio-cli projects update <project-uuid> --name "Checkout v2"
    $ helio-cli projects update <project-uuid> --tags ux   # replaces all tags

  List tests (with filters):
    $ helio-cli tests list
    $ helio-cli tests list --status running
    $ helio-cli tests list --status running complete --tags ux
    $ helio-cli t list                     # shorthand alias

  Get test details:
    $ helio-cli tests get <test-uuid>

  List and upload assets (images for question stimuli):
    $ helio-cli assets list --type image
    $ helio-cli assets upload ./homepage-mock.png
    $ helio-cli assets get <asset-id>          # check processing status + URLs
    $ helio-cli tests add-question <test-uuid> \\
        --type free_response --instructions "What stands out?" \\
        --asset-id <asset-id>

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

\x1b[1m3. CREATING & LAUNCHING TESTS\x1b[0m

  \x1b[1mPick your UX metrics first.\x1b[0m A tagged metric auto-builds its sections with
  validated, non-leading wording and returns a \x1b[1m0-100 score with a threshold
  label\x1b[0m — comparable across waves and rolled into the test's Overall Score.
  A question you hand-write to resemble a metric returns only an answer
  distribution and scores nothing. Write custom questions for the rest.

  See what's available before you write anything:
    $ helio-cli tests ux-metric-types
    $ helio-cli tests ux-metric-types --type sentiment

  Starting stacks (from the Helio test corpus) — if you don't know which to pick:
    first look, one screen    → comprehension desirability intent engagement
    findability, any stage    → success sentiment                 (effort: web app)
    iteration on a flow       → expectations success sentiment

    Only completion and effort are still web-app only — both are built from a
    Figma prototype section the API can't create. Everything else below is
    CLI-creatable, including the click-backed metrics and brand_score.

  \x1b[1mThe same metric type may appear more than once.\x1b[0m Each instance owns its own
  sections and is scored separately, which is what a multi-screen flow measuring
  expectations on every screen needs:
    $ helio-cli tests create ... --ux-metrics expectations sentiment expectations

  Create a test (saved as draft) — metrics first, custom questions for the rest:
    $ helio-cli tests create \\
        --project-id <uuid> \\
        --name "My Study" \\
        --intro "Help us improve our product" \\
        --target-audience-size 50 \\
        --ux-metrics sentiment loyalty \\
        --ux-metric-context "the signup flow" \\
        --questions '[{"type":"free_response","instructions":"What would you improve?"}]'

    No hand-written NPS in there on purpose: --ux-metrics loyalty builds it,
    and unlike a typed-out NPS it scores.

  Customize metric instructions with --ux-metric-context (replaces generic nouns):
    $ helio-cli tests create \\
        --project-id <uuid> \\
        --name "Dashboard Pulse" \\
        --intro "Help us evaluate the dashboard" \\
        --target-audience-size 50 \\
        --ux-metrics sentiment loyalty \\
        --ux-metric-context "the Helio dashboard"

  Or create a metrics-only test (no custom questions):
    $ helio-cli tests create \\
        --project-id <uuid> \\
        --name "Quick Pulse" \\
        --intro "Quick feedback" \\
        --target-audience-size 50 \\
        --ux-metrics sentiment appeal usefulness

  Available UX metric types — what each one already asks, so you can tell
  what's left to hand-write. Read all sixteen before writing a question:
    sentiment      which words describe their impression
    feeling        which emotions it evokes
    appeal         overall impression (Likert)
    reaction       overall impression (Likert) — appeal's twin
    comprehension  how well they understood it
    frequency      how often they use it
    loyalty        would they recommend it (NPS)
    intent         what they'd most likely do next
    desirability   impression words + how likely to purchase
    usefulness     is it useful + does it make things easier to get done
    expectations   what they expected + how well it was met
    engagement     where they'd go first          \x1b[33m[click: image + hotspots]\x1b[0m
    success        can they find the one thing    \x1b[33m[click: image + hotspots]\x1b[0m
    usability      three find-it tasks in a row   \x1b[33m[click: image + hotspots]\x1b[0m
    satisfaction   a find-it task + how it felt   \x1b[33m[click: image + hotspots]\x1b[0m
    brand_score    do they know you + impressions + NPS  \x1b[33m[needs brand_choice]\x1b[0m

    $ helio-cli tests ux-metric-types --type <name>   # exact generated wording

  The five marked types need per-section overrides or they score zero — a
  click-backed metric scores clicks that land inside a hotspot, and brand_score
  reads its recognition score off the choice you flag as your brand:
    $ helio-cli tests create ... --ux-metrics-json '[
        {"type":"success","sections":[
          {"asset_id":"<image>","instructions":"Click where you would check out.",
           "hotspots":[{"name":"Checkout","x":0.4,"y":0.5,"width":0.2,"height":0.1}]}]},
        {"type":"brand_score","sections":[
          {"choices":["Helio","UserTesting","Maze","Other"],"brand_choice":0}]}
      ]'

    Hotspot coordinates are relative to the image (0-1); x/y are the top-left
    corner, and x + width / y + height must each stay within 1.

    Clicks are tracked by absolute coordinates: a click scores only if it falls
    inside a hotspot rectangle, and nothing snaps to the nearest target. Pad
    each box out past the visual edges of the element or clicks plainly aimed
    at it score as misses — and because the rule is about the gap between box
    and element, a large component needs that slack as much as a small one.

  Add or remove UX metrics on an existing draft:
    $ helio-cli tests add-ux-metrics <test-uuid> --metrics comprehension loyalty
    $ helio-cli tests add-ux-metrics <test-uuid> --position 2 \\
        --metrics-json '[{"type":"sentiment","context":"the checkout flow"}]'
    $ helio-cli tests remove-ux-metrics <test-uuid> --metrics comprehension
    $ helio-cli tests remove-ux-metrics <test-uuid> --metrics <metric-uuid>
        # a TYPE removes every instance of it; a metric id removes just that one
        # (metric ids come from the ux_metrics summary in a create/add response)

  Edit UX metric section safe fields (instructions, assets, choice text,
  hotspots, brand choice, randomize, follow-ups):
    $ helio-cli tests edit-question <test-uuid> <section-uuid> \\
        --instructions "What impressions does the new design give you?"
    $ helio-cli tests edit-question <test-uuid> <section-uuid> \\
        --site-link "https://helio.app/dashboard"
    $ helio-cli tests edit-question <test-uuid> <section-uuid> \\
        --choices "Sign up" "Browse pricing" "Leave site" "Contact sales"  # count must match (intent may resize to >= 3)
    $ helio-cli tests edit-question <test-uuid> <section-uuid> \\
        --followup "Why did you choose that?" --followup-required
    $ helio-cli tests edit-question <test-uuid> <section-uuid> \\
        --hotspots '[{"name":"Checkout","x":0.4,"y":0.5,"width":0.2,"height":0.1}]'
    $ helio-cli tests edit-question <test-uuid> <section-uuid> --brand-choice 0

  Or use --project-name instead of UUID:
    $ helio-cli tests create --project-name "UX Research" ...

  Validate before creating (no API call):
    $ helio-cli tests create --dry-run \\
        --project-id <uuid> --name "Test" --intro "Hi" \\
        --target-audience-size 50 --ux-metrics sentiment loyalty

  ──────────────────────────────

  \x1b[1mCustom questions — for what the metrics don't cover.\x1b[0m
  That gap is narrower than it looks, so read the eleven-line coverage list
  above before deciding a question is custom — the overlap is usually with a
  metric you skipped, not the one you checked — and the list grew to sixteen
  on 2026-07-30, so a question that was custom last month may not be now.
  completion and effort are the only web-app-only metrics left; don't
  approximate those with a hand-written question either.

  Genuinely custom means your own domain — pricing, features, workflow
  specifics, "how did you pay", "which plan fits you" — or a question type no
  metric emits: ranking, matrix, card_sort, point_allocation, max_diff.

  Add questions one at a time to a draft:
    $ helio-cli tests add-question <test-uuid> \\
        --type multiple_choice \\
        --instructions "How did you pay?" \\
        --choices "Credit card" "PayPal" "Apple Pay"
    $ helio-cli tests add-question <test-uuid> \\
        --type likert --instructions "How important is same-day delivery to you?" \\
        --scale-type importance
    $ helio-cli tests add-question <test-uuid> \\
        --type ranking --instructions "Rank by importance" \\
        --choices "Speed" "Design" "Price" "Support"
    $ helio-cli tests add-question <test-uuid> \\
        --type matrix --instructions "Rate each feature" \\
        --choices "Speed" "Design" --categories "Poor" "Fair" "Good" "Excellent"
    $ helio-cli tests add-question <test-uuid> \\
        --type card_sort --instructions "Sort these items" \\
        --choices "Item A" "Item B" "Item C" --categories "Cat 1" "Cat 2"
    $ helio-cli tests add-question <test-uuid> \\
        --type point_allocation --instructions "Distribute 100 points" \\
        --choices "Speed" "Design" "Price" --points 100

  A preference question is the exception: its options are \x1b[1mvariations\x1b[0m,
  one full-size image each, so they take --variations rather than --choices:
    $ helio-cli assets upload ./data-in.png      # note the returned asset id
    $ helio-cli tests add-question <test-uuid> \\
        --type preference --instructions "Which do you prefer?" \\
        --variations '[{"name":"Data In","asset_id":61016},
                       {"name":"The Vertical","asset_id":61017}]'

    Plain strings still work ('["A","B"]') and the two forms can be mixed, but
    an option with no asset_id has an empty image slot — the draft saves and
    \x1b[1mtests validate\x1b[0m reports it as a launch blocker. --choices is
    still accepted as a legacy alias; passing both is an error.

  A flash test — show the image briefly, then hide it and ask what stuck:
    $ helio-cli tests add-question <test-uuid> \\
        --type multiple_choice --instructions "What was the page selling?" \\
        --choices "Shoes" "Insurance" "Travel" \\
        --asset-id <image-asset-id> --display-seconds 5

    --display-seconds takes 5, 10 or 15 and needs an image --asset-id. It is
    how long the image stays up, not a limit on answering. Not on preference,
    card_sort or click_test.

  Edit or remove questions on a draft:
    $ helio-cli tests edit-question <test-uuid> <section-uuid> \\
        --type free_response --instructions "Updated question text"
    $ helio-cli tests remove-question <test-uuid> <section-uuid>

  Question types (snake_case or PascalCase):
    free_response (FreeResponse), multiple_choice (MultipleChoice),
    likert (Likert), nps (NPS), ranking (Ranking), preference (Preference),
    matrix (Matrix), card_sort (CardSort), point_allocation (PointAllocation),
    max_diff (MaxDiff)

  Likert scales: agreement, occurrence, importance, quality, comprehension,
                 impression, expectations, usefulness, difficulty, likelihood,
                 custom (provide --custom-choices)

  Attach a follow-up when adding a question:
    $ helio-cli tests add-question <test-uuid> --type multiple_choice \\
        --instructions "Pick one" --choices "A" "B" "C" \\
        --followup "Why?" --followup-for-choices 0 2

  View current question/metric order:
    $ helio-cli tests order <test-uuid>

  Reorder questions and metric groups:
    $ helio-cli tests reorder <test-uuid> \\
        --order "metric:sentiment" "section:<q1-uuid>" "section:<q2-uuid>" "metric:loyalty"

    A metric type that is on the test more than once must be given as
    "metric:<uuid>" — "metric:<type>" can't say which instance you mean and is
    rejected. \x1b[1mtests order\x1b[0m prints the uuid keys directly (GET
    /tests/:id returns metric uuids since the 2026-08 API release; only on
    older API deploys are repeated types flagged as unaddressable).

  Preview what you've built (flat structural summary, plus the audience,
  UX metrics, branching and click hotspots the API reads back):
    $ helio-cli tests preview <test-uuid>
    $ helio-cli tests preview <test-uuid> --output json   # ux_metrics/audience/branching/hotspots blocks
        # metric-owned questions are tagged with their metric — they are
        # auto-generated and structurally locked (edit via the metric, not
        # edit-question)

  Walk through the test the way a participant sees it (one screen per page):
    $ helio-cli tests walkthrough <test-uuid>
    $ helio-cli tests walkthrough <test-uuid> --interactive   # advance one at a time (TTY required)
    $ helio-cli tests walkthrough <test-uuid> --output json   # structured screen list

  ──────────────────────────────

  \x1b[1mAudiences — who takes the test.\x1b[0m Five types (default: open):
    open           share link; you distribute the URL yourself
    basic          Helio panel, no filters
    targeted       Helio panel filtered by demographics
    advanced       saved panel segments (ids from audiences list --source enroll)
    customer_list  your own lists (ids from audiences list)

  Find audience ids first — they are exactly what --audiences accepts:
    $ helio-cli audiences list --name "designers" --source enroll   # panel segments
    $ helio-cli audiences list --recent                             # your lists, most recently used first

  Recruit at create time:
    $ helio-cli tests create ... --audience-type targeted \\
        --demographics '{"age":["25-34","35-44"],"country":["United States"]}'
    $ helio-cli tests create ... --audience-type advanced --audiences <enroll-id>

    Demographics keys: gender, age, income, education, continent, country —
    values are string arrays. Required for targeted, optional for advanced.

  Keep two tests from sharing participants (a four-cell monadic study, an
  iteration against its own baseline):
    $ helio-cli tests create ... --audience-type basic \\
        --exclude-tests <cell-a-uuid> <cell-b-uuid>
    $ helio-cli tests update <test-uuid> --exclude-tests <other-uuid>
    $ helio-cli tests update <test-uuid> --clear-exclude-tests

    Exclusion is \x1b[1msymmetric\x1b[0m — a test also excludes anyone who took
    a test naming \x1b[1mit\x1b[0m — so a mutually exclusive set of N tests
    needs one entry per pair, not N-1 entries per test. Panel audiences only
    (basic, targeted, advanced), max 5 per test, and the account needs the
    exclusions beta flag; --clear-exclude-tests is exempt from all of it, so a
    test can always be undone. Unlike --audiences, --exclude-tests does not
    need --audience-type: without one it applies to the audience already there.

  Limit which devices can take the test (default: all three):
    $ helio-cli tests create ... --devices desktop
    $ helio-cli tests update <test-uuid> --devices desktop tablet

    Any of desktop, tablet, mobile. The panel recruits only on those, and the
    take page turns away anyone on another device — share links included.

  Or retarget an existing draft (the clone-then-retarget flow):
    $ helio-cli tests clone <test-uuid>
    $ helio-cli tests update <new-uuid> --audience-type customer_list --audiences <list-id>
        # --audience-type replaces the audience wholesale; size carries over
        # unless --target-audience-size is passed too

  ──────────────────────────────

  Check for launch blockers before sending:
    $ helio-cli tests validate <test-uuid>
        # catches a click/preference section with no image, a click-backed
        # metric with no hotspots, and a brand_score with no brand marked —
        # each of which would otherwise launch and score zero

  Launch the draft:
    $ helio-cli tests send <test-uuid>
        # panel tests start recruiting, customer-list tests enqueue invites;
        # a 502 means the panel rejected the quota (audience too narrow) —
        # nothing is charged, the test stays draft, safe to adjust and retry

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

\x1b[1m4. PULLING REPORT DATA\x1b[0m

  Summary results (default):
    $ helio-cli tests report <test-uuid>

  Full report with all data:
    $ helio-cli tests report <test-uuid> \\
        --include questions_summary,questions_responses,demographics,ux_metrics

  Filter by demographics:
    $ helio-cli tests report <test-uuid> \\
        --gender Female --age 25-34 35-44

  Paginate individual responses:
    $ helio-cli tests report <test-uuid> \\
        --include questions_responses --limit 50 --offset 100

  Raw response data:
    $ helio-cli tests responses <test-uuid>

  Every response as a CSV (same file as the web app's CSV export):
    $ helio-cli tests export-csv <test-uuid> --out results.csv
    $ helio-cli tests export-csv <test-uuid> --expanded   # one column per choice

  Read individual respondent journeys (answer + why + sentiment per section):
    $ helio-cli tests participants <test-uuid>
    $ helio-cli tests participants <test-uuid> --group-by cohort
    $ helio-cli tests participants <test-uuid> --sentiment negative --output json

  Available \x1b[4m--include\x1b[0m values:
    questions_summary      Aggregated results per question (default)
    questions_followups    Follow-up question summaries & sentiment
    questions_responses    Individual response data (paginated)
    audiences_summary      Audience segment breakdown
    demographics           Age, gender, income, education distributions
    ux_metrics             UX metric scores (ease of use, etc.)
    prototype_journeys     Screen-by-screen prototype navigation data
    participants           Per-respondent stitched journeys (answer + why + sentiment)
    filter_options         Available filter values for the test

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

\x1b[1m5. MANAGING PARTICIPANTS & LISTS\x1b[0m

  List custom lists:
    $ helio-cli custom-lists list
    $ helio-cli cl list                    # shorthand alias

  Add participants to a list:
    $ helio-cli participants create \\
        --email user@example.com \\
        --customer-list-id <list-uuid> \\
        --full-name "Jane Doe"

  Bulk-add participants:
    $ helio-cli custom-lists add-participants <list-uuid> \\
        --data '[{"email": "a@b.com", "full_name": "A B"},
                 {"email": "c@d.com", "full_name": "C D"}]'

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

\x1b[1m6. JSON OUTPUT FOR AI AGENTS\x1b[0m

  Add \x1b[4m--output json\x1b[0m to any command for machine-readable output:
    $ helio-cli tests list --output json
    $ helio-cli tests report <id> --output json --include questions_summary

  Errors also return structured JSON:
    { "error": "message", "code": 401 }

  Pipe to jq for filtering:
    $ helio-cli tests report <id> --output json | jq '.questions_summary'

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

\x1b[1m7. COMMAND ALIASES\x1b[0m

  Save keystrokes with built-in aliases:
    t   → tests          p    → projects
    cl  → custom-lists   pt   → participants
    a   → audiences      ic   → intercepts
    r   → responses

  Examples:
    $ helio-cli t list --status running
    $ helio-cli p tests <project-uuid>
    $ helio-cli cl participants <list-uuid>

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

\x1b[1m8. TROUBLESHOOTING\x1b[0m

  Run diagnostics:
    $ helio-cli doctor

  Update to the latest version:
    $ helio-cli update
    $ helio-cli update --check           # check only, don't install

  Check authentication, and which account commands work in:
    $ helio-cli auth status
    $ helio-cli accounts current

  Override the base URL (for staging or local dev):
    $ helio-cli --base-url http://localhost:3000 status
    $ HELIO_BASE_URL=https://staging.helio.app helio-cli status

  Credential precedence (first wins):
    1. CLI flags (--api-id, --api-token)
    2. HELIO_ACCESS_TOKEN (a browser sign-in token)
    3. Environment variables (HELIO_API_ID, HELIO_API_TOKEN)
    4. Config file (~/.helio-cli/config.json): the browser sign-in or API keys auth login saved

  Account precedence for a browser sign-in (first wins):
    1. --account <name or id>
    2. HELIO_ACCOUNT
    3. The account saved by accounts use (or chosen at auth login)
    4. The account picked in the Helio web app
  API keys always work in their own account.
`;

export const GUIDE_JSON = {
  overview: 'Helio CLI wraps the Helio Public API. All commands accept --output json for machine-readable output.',
  recommended_workflow: [
    '1. helio-cli auth login                              # authenticate (asks which account if you have several)',
    '   helio-cli accounts current                         # confirm the account commands will work in',
    '2. helio-cli projects list --output json              # find your project (or: projects create --name ...)',
    '3. helio-cli tests ux-metric-types --output json      # pick metrics FIRST — they build validated, scored sections',
    '4. helio-cli tests create --dry-run ...               # validate before creating',
    '5. helio-cli tests create ...                         # create draft (--ux-metrics first, --questions for the rest)',
    '6. helio-cli tests preview <id>                       # verify structure',
    '7. helio-cli tests walkthrough <id>                   # see what a participant experiences, step by step',
    '8. helio-cli tests send <id>                          # launch',
    '9. helio-cli tests report <id> --output json          # get results',
  ],
  metrics_first: 'Choose UX metrics before writing questions. A tagged metric auto-builds its sections with validated, non-leading wording and returns a 0-100 score with a threshold label, comparable across waves and rolled into the test Overall Score. A hand-written question that resembles a metric (an NPS you typed yourself, "How easy was signup?") returns only an answer distribution and scores nothing. Write custom questions for what the metrics do not cover.',
  commands: {
    auth: {
      login: {
        description: 'Sign in through the browser (opens Helio, the person clicks Authorize; lasts 30 days). --api-keys, or --api-id/--api-token, saves an account\'s API keys instead',
        args: '[--api-keys | --api-id <id> --api-token <token>]',
      },
      status: { description: 'Check who the CLI is signed in as (browser sign-in or API keys), that Helio accepts it, and which account commands work in' },
      logout: { description: 'Revoke the browser sign-in and remove stored credentials, including the saved account' },
    },
    accounts: {
      list: {
        description: 'List the accounts this sign-in can work in; current: true marks where commands work now',
        options: { '--search <text>': 'Name contains this text (Helio admins search every account)' },
        json: '{ current: { id, name, access: "account" | "all" }, accounts: [{ id, name, role, current }] }',
      },
      use: {
        description: 'Work in this account from now on, whatever the Helio web app has picked (browser sign-in only)',
        args: '<name or id>',
        notes: 'Names match case-insensitively: an exact name wins, else a single partial match, else an error lists the matches. Helio checks the account before it is saved.',
      },
      current: { description: 'Show the account the next command will work in and why: --account, HELIO_ACCOUNT, saved, or following the Helio web app' },
      clear: { description: 'Forget the saved account; commands go back to the account picked in the Helio web app' },
    },
    config: {
      set: { description: 'Set config value', args: '<key> <value>', keys: ['api-id', 'api-token', 'base-url'] },
      get: { description: 'Get config value', args: '<key>' },
      show: { description: 'Show all config' },
    },
    doctor: {
      description: 'Diagnose configuration and connectivity issues: config file, sign-in (a browser sign-in warns 3 days before it expires and fails once it has) or API keys, API reachability, the account commands work in (fails if Helio refuses a chosen account), Node version, and whether the CLI is up to date',
    },
    update: {
      description: 'Update helio-cli to the latest published version',
      options: {
        '--check': 'Only check whether a newer version exists; do not install',
      },
      note: 'A daily background check also prints an update notice on stderr when a newer version exists (stdout stays parseable in --output json). Silence it with HELIO_NO_UPDATE_CHECK=1.',
    },
    tests: {
      list: {
        description: 'List tests',
        options: {
          '--status': 'paused | running | complete | draft | stopped (multiple allowed)',
          '--tags': 'Filter by tags (multiple allowed)',
          '--min-responses': 'Minimum response count',
          '--max-responses': 'Maximum response count',
          '--created-after': 'YYYY-MM-DD',
          '--created-before': 'YYYY-MM-DD',
          '--limit': 'Results per page (max 100, default 25)',
          '--offset': 'Pagination offset',
        },
      },
      get: {
        description: 'Get test details',
        args: '<id>',
        note: 'Returns report_uuid and report_share_url (the Share link, which opens the report without signing in) since the 2026-11-10 API release; tests list --output json and tests preview carry them too. Before that release only tests send returned the link.',
      },
      preview: {
        description: 'Human-readable summary of a test with questions, choices, and results',
        preference_note:
          "A preference question's options come back under `variations` (each {name, asset_id, has_asset, site_link}), not `choices` — that is what they are and what a write takes, so preview output feeds straight back into create/add-question. Options with no image are flagged as launch blockers.",
        args: '<id>',
        note: 'Use this to verify a test looks correct before launching. Reads back device targeting (test.devices in JSON; null against an API older than 2026-09-19) and each question\'s image display timer (display_seconds, on the types that take one).',
      },
      walkthrough: {
        description: 'Step through a test screen-by-screen the way a participant sees it',
        args: '<id>',
        options: {
          '--interactive': 'Prompt one screen at a time, capture answers, print recap (TTY required). Type "back" / "quit" to navigate.',
        },
        note: 'Complements preview: preview is a flat structural summary, walkthrough renders each participant screen separately (intro + per-question UI). Stimulus assets are shared per screen: signed image URLs print inline (🖼) and each screen carries assets: [{variation_id, variation_name, asset_id, type, status, url, thumb_url}] plus site_link in JSON output (status "processing" means the upload is attached but not yet visible to participants). Asset-heavy types (prototype_task, click_test, tree_test) still render a placeholder pointing to the Helio browser preview, but include their asset URLs. With --output json, emits { test, screens: [...] }. Preference screens also carry preference_options: [{name, asset_id, has_asset, site_link}] (null on every other type) — has_asset false means an empty image slot, which is a launch blocker, and both the rendered screen and the JSON say so. display_seconds on each screen is the image display timer (null when the image always shows).',
      },
      participants: {
        description: "Per-respondent journeys — each person's answers stitched together in order, with the follow-up why and its sentiment attached to each rating",
        args: '<id>',
        options: {
          '--participant <rsp_id>': 'Show only one respondent (matches participant_id)',
          '--group-by <field>': 'Group respondents by cohort or audience_type',
          '--limit <n>': 'Show at most N respondents (applied client-side)',
          '--offset <n>': 'Skip the first N respondents (applied client-side)',
          'demographic/segment/sentiment filters': 'Same as `report` (--age, --gender, --country, --sentiment, --segment-id, --flagged, --hidden, …) — applied server-side',
        },
        note: 'Convenience wrapper over `report --include participants`. Where walkthrough shows the empty test structure and report shows aggregates, participants shows what real people actually answered. Text mode renders a readable transcript; --output json emits { study, participants: [...] }. Caveats: cohorts is 0..n (empty for non-enroll recruits); sentiment / prototype grade+duration are eventually consistent, so null means "not computed yet" (rendered "pending"), never neutral.',
      },
      create: {
        description: 'Create a new test (saved as draft)',
        required: ['--name <name>', '--intro <text>', '--target-audience-size <n>'],
        one_of_required: ['--ux-metrics <types...>', '--ux-metrics-json <json>', '--questions <json>'],
        recommended_shape: 'Lead with --ux-metrics (scored, validated sections) and use --questions only for what no metric covers. See ux_metrics.why_metrics_first and ux_metrics.starting_stacks.',
        project: 'Provide either --project-id <uuid> or --project-name <name> (resolved to UUID)',
        optional: ['--thanks-message <text>', '--audience-type <type> (default: open)', '--audiences <ids...>', '--demographics <json>', '--exclude-tests <ids...>', '--devices <names...>', '--ux-metrics <types...>', '--ux-metrics-json <json>', '--ux-metric-context <text>', '--dry-run'],
        audience_types: {
          open: 'Share-link recruiting; --audiences and --demographics are not accepted',
          basic: 'Helio panel, no filters',
          targeted: 'Helio panel filtered by --demographics (required; keys: gender, age, income, education, continent, country; values are string arrays)',
          advanced: 'Saved panel segments via --audiences (required; ids from `audiences list --source enroll`); --demographics optional',
          customer_list: 'Your customer lists via --audiences (required; ids from `audiences list`)',
        },
        exclude_tests_note: '--exclude-tests <ids...> keeps anyone who took those tests out of this one, so a set of cells never shares participants. Values are test uuids (a report_uuid also resolves) on your own account. Panel audiences only (basic, targeted, advanced), at most 5 per test (30 on internal_group accounts), and the account needs the exclusions beta flag — the CLI checks the panel rule locally and warns about the other two, which only the server can see. Exclusion is SYMMETRIC (a test also excludes anyone who took a test naming it), so a mutually exclusive set of N tests needs one entry per pair, not N-1 entries per test.',
        devices_note: '--devices <names...> limits the test to some of desktop, tablet, mobile (space- or comma-separated); omit it and the test runs on all three. The panel routes participants by it, and the take page turns away anyone on another device — share-link tests included. Since the 2026-09-19 API release; tests preview reads it back.',
        dry_run: 'Validates questions, ux-metrics and the audience config locally and shows estimated answer spend without creating the test.',
        questions_format: 'JSON array or @path/to/file.json',
        ux_metrics_note: 'Auto-generates standardized measurement questions that return a 0-100 score with a threshold label. Can be used with or without --questions; prefer a metric over hand-writing its lookalike.',
        ux_metrics_json_note: 'Object form of --ux-metrics (mutually exclusive with it): \'[{"type":"sentiment","context":"the checkout flow","sections":[{"instructions":"...","asset_id":"...","site_link":"...","followup":{"question":"Why?","required":true,"for_choices":[0,1]}}]}]\'. Per-metric context overrides --ux-metric-context; section overrides apply in template order.',
        ux_metric_context_note: 'Replaces generic nouns (e.g. "this page", "this product") in auto-generated instructions with your context string.',
        validation: 'Client-side validation runs automatically. Errors return {valid: false, errors: [...]} with exit code 0.',
      },
      'ux-metric-types': {
        description: 'Show all UX metric types that can be auto-generated via the API',
        options: { '--type <type>': 'Show detail for one type' },
      },
      'add-ux-metrics': {
        description: 'Add UX metrics to an existing draft test',
        args: '<test-id>',
        one_of_required: ['--metrics <types...>', '--metrics-json <json>'],
        options: {
          '--metrics-json <json>': 'Object form (JSON array or @path/to/file.json) with per-metric context and per-section instructions/asset_id/site_link/followup overrides',
          '--position <n>': 'Insert the metric block at this 1-based position (appends if omitted)',
        },
      },
      'remove-ux-metrics': {
        description: 'Remove UX metrics from an existing draft test',
        args: '<test-id>',
        required: ['--metrics <types...>'],
      },
      order: {
        description: 'Show current question/metric block order (use before reorder)',
        args: '<test-id>',
        note: 'Outputs block keys in the format reorder expects, with a copy-pasteable command.',
      },
      reorder: {
        description: 'Reorder questions and UX metric groups on a draft test',
        args: '<test-id>',
        required: ['--order <blocks...>'],
        block_format: 'Each block is "section:<uuid>" for a question or "metric:<type>" for a UX metric group. All blocks must be included.',
      },
      'add-question': {
        description: 'Add a question to an existing draft test (one at a time)',
        args: '<test-id>',
        required: ['--type <type>', '--instructions <text>'],
        options: {
          '--position <n>': 'Insert at this 1-based position (appends if omitted; later questions shift down)',
          '--variations <json>': 'Preference options as a JSON array or @file, the form that carries an image per option: [{"name":"Data In","asset_id":61016,"site_link":"..."}]. Preference only; mutually exclusive with --choices.',
          '--asset-id <id>': 'Stimulus shown with the question (image, video or audio asset) on free_response, multiple_choice, likert, nps, ranking, matrix, point_allocation and max_diff; an image is required for click_test. Rejected on preference (asset_id goes on each option in --variations) and card_sort (no stimulus slot).',
          '--site-link <url>': 'Saved on free_response and click_test only; rejected elsewhere, where the API drops it.',
          '--skip-question-intro': 'Skip the question introduction card (disable_instruction_card, "Skip question introduction" in the editor): participants open straight on the stimulus and answers. Any type.',
          '--display-seconds <seconds>': 'Image display timer (display_seconds): show the --asset-id image for 5, 10 or 15 seconds, then hide it and reveal the question — a flash test, not an answer time limit. Needs an image --asset-id; rejected on preference, card_sort and click_test.',
          '--followup <text>': 'Attach a follow-up question',
          '--followup-required': 'Mark the follow-up as required (needs --followup)',
          '--followup-for-choices <positions...>': '0-based choice positions that trigger the follow-up (multiple choice / likert only; needs --followup)',
        },
        type_specific: {
          multiple_choice: ['--choices <items...> (min 2)', '--allow-multiple', '--selection-limit <n> ("select up to N"; 2..choices, with --allow-multiple)', '--randomize-choices', '--asset-id <id>'],
          likert: ['--scale-type <scale>', '--custom-choices <items...> (when scale-type=custom)', '--asset-id <id>'],
          nps: ['--asset-id <id>'],
          free_response: ['--asset-id <id>', '--site-link <url>'],
          ranking: ['--choices <items...> (min 3)', '--asset-id <id>'],
          preference: ['--variations <json> (min 2; the image-carrying form)', '--choices <items...> (min 2, legacy alias; names only, no images)'],
          matrix: ['--choices <items...> (min 1, row labels)', '--categories <items...> (min 2, column labels)', '--asset-id <id>'],
          card_sort: ['--choices <items...> (min 2, cards)', '--categories <items...> (min 2)', '--random-category-order', '--can-skip-cards'],
          point_allocation: ['--choices <items...> (min 2)', '--points <n>', '--points-label <label>', '--asset-id <id>'],
          max_diff: ['--choices <items...> (min 4)', '--asset-id <id>'],
        },
        note: 'Validates the question before sending. Easier than building a full JSON array.',
      },
      'edit-question': {
        description: 'Replace a question on a draft test (keeps its position, section id and the skip rules that point at it), or edit safe fields on a UX metric section',
        args: '<test-id> <section-id>',
        modes: {
          regular_question: {
            description: 'Full question replacement (provide --type)',
            required: ['--type <type>', '--instructions <text>'],
            options: {
              '--asset-id <id>': 'Stimulus shown with the question — same types as add-question',
              '--skip-question-intro / --no-skip-question-intro': 'Skip or show the question introduction card (disable_instruction_card). The replacement rebuilds the question from the flags given, so an omitted flag resets it to shown.',
              '--display-seconds <seconds>': 'Image display timer (5, 10 or 15; needs an image --asset-id). The replacement rebuilds the question, so an omitted flag turns the timer off.',
            },
          },
          ux_metric_section: {
            description: 'Safe edit on a UX metric section (omit --type)',
            allowed: ['--instructions <text>', '--asset-id <id>', '--site-link <url>', '--choices <items...> (choice text on multiple choice / likert sections; count must match — intent may resize down to 3)', '--randomize-choices / --no-randomize-choices', '--followup <text> (+ --followup-required / --followup-for-choices)', '--remove-followup', '--skip-question-intro / --no-skip-question-intro'],
            note: 'Structural flags (--scale-type, --categories, --points, etc.) are rejected. NPS choices (the 0-10 scale) are locked. --display-seconds is rejected too: the API ignores the image display timer on a metric section, so set it in the Helio editor. On a regular question, omitting --type fails: those are rebuilt whole, so read the fields from `tests preview --output json` and pass them again with --type.',
          },
        },
        followup_options: {
          '--followup <text>': 'Set or replace the follow-up question',
          '--followup-required': 'Mark the follow-up as required (needs --followup)',
          '--followup-for-choices <positions...>': '0-based choice positions that trigger the follow-up (multiple choice / likert only; needs --followup)',
          '--remove-followup': 'Remove the existing follow-up (cannot combine with the other followup flags)',
        },
        type_specific: {
          multiple_choice: ['--choices <items...> (min 2)', '--allow-multiple', '--selection-limit <n> ("select up to N"; 2..choices, with --allow-multiple)', '--randomize-choices', '--asset-id <id>'],
          likert: ['--scale-type <scale>', '--custom-choices <items...> (when scale-type=custom)', '--asset-id <id>'],
          nps: ['--asset-id <id>'],
          free_response: ['--asset-id <id>', '--site-link <url>'],
          ranking: ['--choices <items...> (min 3)', '--asset-id <id>'],
          preference: ['--variations <json> (min 2; the image-carrying form)', '--choices <items...> (min 2, legacy alias; names only, no images)'],
          matrix: ['--choices <items...> (min 1, row labels)', '--categories <items...> (min 2, column labels)', '--asset-id <id>'],
          card_sort: ['--choices <items...> (min 2, cards)', '--categories <items...> (min 2)', '--random-category-order', '--can-skip-cards'],
          point_allocation: ['--choices <items...> (min 2)', '--points <n>', '--points-label <label>', '--asset-id <id>'],
          max_diff: ['--choices <items...> (min 4)', '--asset-id <id>'],
        },
        note: 'Rebuilds the question from the flags given, on the same section: its position and section id stay the same, and skip rules on other questions that point at it are kept. Everything about the question itself comes from this call, so pass --skip-question-intro / --display-seconds / --randomize-choices / --branching / --followup again to keep them.',
      },
      'remove-question': {
        description: 'Remove a question from a draft test',
        args: '<test-id> <section-id>',
        note: 'Subsequent questions shift down to fill the gap.',
      },
      send: {
        description: 'Launch a draft test (panel tests start recruiting, customer-list tests enqueue invites)',
        args: '<id>',
        note: 'A 502 means the Enroll platform rejected the quota (e.g. audience too narrow): nothing is charged, the test stays draft, and retrying after adjusting the audience is safe. test_take_url is null for non-open tests by design.',
      },
      update: {
        description: 'Update a draft test, or replace its audience (clone-then-retarget flow)',
        args: '<id>',
        optional: ['--name <name>', '--intro <text>', '--thanks-message <text>', '--clear-thanks-message', '--target-audience-size <n>', '--audience-type <type>', '--audiences <ids...>', '--demographics <json>', '--exclude-tests <ids...>', '--clear-exclude-tests', '--devices <names...>'],
        audience_note: '--audience-type replaces the pending quota wholesale (size carries over unless --target-audience-size is also passed); --audiences/--demographics require it. Same audience type vocabulary as create. Non-draft tests 422.',
        exclude_tests_note: '--exclude-tests replaces the exclusion list wholesale and, unlike --audiences, does NOT need --audience-type — without one it applies to the audience the test already has (so the panel-only rule is checked by the server, not the CLI). --clear-exclude-tests sends [], which is exempt from every gate, so a test can always be undone. Same cap and symmetry rules as create.',
        devices_note: '--devices replaces the device set (any of desktop, tablet, mobile); omit it to leave targeting alone, and pass all three to allow every device again. Draft only — set it before send, which is when the panel reads it.',
        thanks_message_note: '--thanks-message sets the message participants see when they finish (thanks_message; the editor\'s Thank You message), and --clear-thanks-message (or --thanks-message "") goes back to Helio\'s default. Also on create. tests preview prints it as Thanks: (null in JSON means the default).',
      },
      responses: { description: 'Get all responses', args: '<id>' },
      'export-csv': {
        description: "Download every response as a CSV, the same file as the web app's CSV export",
        args: '<id>',
        options: {
          '--out': 'File to save to, or - for stdout (default: ./helio-<id>.csv)',
          '--expanded': 'One column per choice on multi-select questions',
          '--no-wait': 'Start the export and print its id without waiting',
          '--export-id': 'Download an export started earlier',
          '--timeout': 'Seconds to wait for Helio to build it (default: 600)',
        },
      },
      report: {
        description: 'Get aggregated report data',
        args: '<id>',
        options: {
          '--include': 'Comma-separated list (default: questions_summary)',
          '--limit': 'Pagination for questions_responses',
          '--offset': 'Pagination offset',
          '--section-id': 'Filter to specific question',
          '--age': 'Filter by age brackets',
          '--gender': 'Filter by gender',
          '--country': 'Filter by country',
          '--income': 'Filter by income',
          '--education': 'Filter by education',
          '--company': 'Filter by company',
          '--segment-id': 'Filter by audience segment ID',
          '--response-time': 'Filter by response time',
        },
        include_values: {
          questions_summary: 'Aggregated results per question (default)',
          questions_followups: 'Follow-up question summaries and sentiment',
          questions_responses: 'Individual response data (paginated)',
          audiences_summary: 'Audience segment breakdown',
          demographics: 'Age, gender, income, education distributions',
          ux_metrics: 'UX metric scores',
          prototype_journeys: 'Screen-by-screen prototype navigation data',
          participants: 'Per-respondent stitched journeys (answer + why + sentiment per section)',
          filter_options: 'Available filter values for the test',
        },
      },
      'question-types': {
        description: 'Show all question types with schemas and examples',
        options: { '--type <type>': 'Show detail for one type', '--creatable': 'Only creatable types' },
      },
    },
    projects: {
      list: { description: 'List all projects', options: { '--name': 'Filter by name (case-insensitive partial match)' } },
      get: { description: 'Get project details', args: '<id>' },
      tests: { description: 'List tests in a project', args: '<project-id>' },
      create: {
        description: 'Create a project; the returned id is the --project-id for tests create',
        required: ['--name'],
        optional: ['--tags <tags...>', '--account-id'],
        notes: 'Name must be unique in the account (422 otherwise). Tags max 33 characters each. --account-id creates the project in another account: one your browser sign-in can use, or any account with the ZURB API key. Helio answers 403 for an account you cannot use and 404 for one that does not exist. Without it the project goes in the account the command works in.',
      },
      update: {
        description: 'Rename a project or replace its tags',
        args: '<project-id>',
        optional: ['--name', '--tags <tags...>', '--clear-tags'],
        notes: '--tags replaces the whole tag list; it does not append. Deleting projects and moving tests between projects are not available in the API.',
      },
    },
    participants: {
      list: { description: 'List participants', options: { '--page': 'Page', '--per': 'Per page', '--with-views': '', '--with-responses': '' } },
      get: { description: 'Get participant', args: '<id> (UUID, email, or c_id)' },
      create: { description: 'Create participant', required: ['--email', '--customer-list-id'], optional: ['--full-name', '--c-id'] },
      update: { description: 'Update participant', args: '<id>', optional: ['--email', '--full-name', '--c-id'] },
      delete: { description: 'Delete participant', args: '<id>' },
    },
    'custom-lists': {
      list: { description: 'List custom lists' },
      get: { description: 'Get custom list details', args: '<id>' },
      participants: { description: 'List participants in a list', args: '<id>' },
      'add-participants': { description: 'Bulk-add participants', args: '<id>', required: ['--data <json>'] },
    },
    audiences: {
      list: {
        description: 'List audiences — the ids feed --audiences on tests create/update',
        options: {
          '--name <partial>': 'Case-insensitive name filter (both sources)',
          '--source <source>': "customer_list (default; your lists) or enroll (Helio's panel catalog, for advanced audiences). No combined view — run once per source.",
          '--recent': 'Most recently used in a test first (customer lists only)',
          '--page <n>': 'Page number',
        },
        note: 'Enroll rows have no usage history in your account, so participants_count/tests_count/last_used_at render as "—".',
      },
      get: { description: 'Get audience details', args: '<id>' },
      clone: { description: 'Clone an audience within its customer list', args: '<id>' },
    },
    intercepts: {
      get: { description: 'Get intercept details (authenticated)', args: '<id>' },
      list: { description: 'List active intercepts (unauthenticated)', args: '<account-id>' },
      track: { description: 'Increment view count (unauthenticated)', args: '<id>' },
    },
    responses: {
      create: {
        description: 'Submit a response (Enterprise)',
        required: ['--test-id', '--c-id'],
        optional: ['--email', '--name', '--company', '--age', '--gender', '--education', '--income', '--country', '--state', '--city', '--zip', '--section-responses <json>'],
      },
    },
    assets: {
      list: {
        description: 'List account assets (images, video, audio)',
        options: {
          '--type': 'image | video | audio',
          '--name': 'Filter by filename (case-insensitive partial match)',
          '--limit': 'Results per page (max 100, default 25)',
          '--offset': 'Pagination offset',
        },
        note: 'Use an asset id as --asset-id on tests add-question / edit-question to attach an image stimulus.',
      },
      get: { description: 'Get asset details, including signed URLs', args: '<id>' },
      upload: {
        description: 'Upload an image asset (jpg, jpeg, png, gif; max 10MB)',
        args: '<file>',
        note: 'Returns the new asset with status "processing"; poll assets get <id> until status is "complete".',
      },
    },
  },
  question_types: {
    creatable: {
      free_response: { also_accepts: 'FreeResponse', required: ['type', 'instructions'], optional: ['asset_id', 'site_link', 'disable_instruction_card', 'display_seconds'] },
      multiple_choice: { also_accepts: 'MultipleChoice', required: ['type', 'instructions', 'choices (min 2)'], optional: ['allow_multiple', 'selection_limit (2..choices, needs allow_multiple)', 'randomize_choices', 'asset_id', 'disable_instruction_card', 'display_seconds'] },
      likert: {
        also_accepts: 'Likert',
        required: ['type', 'instructions', 'scale_type'],
        optional: ['custom_choices (required when scale_type=custom)', 'asset_id', 'disable_instruction_card', 'display_seconds'],
        scale_types: ['agreement', 'occurrence', 'importance', 'quality', 'comprehension', 'impression', 'expectations', 'usefulness', 'difficulty', 'likelihood', 'custom'],
      },
      nps: { also_accepts: 'NPS', required: ['type', 'instructions'], optional: ['asset_id', 'disable_instruction_card', 'display_seconds'] },
      ranking: { also_accepts: 'Ranking', required: ['type', 'instructions', 'choices (min 3)'], optional: ['asset_id', 'disable_instruction_card', 'display_seconds'] },
      preference: {
        also_accepts: 'Preference',
        required: ['type', 'instructions', 'variations (min 2)'],
        optional: ['disable_instruction_card'],
        variations_note:
          "A preference question's options are variations — one full-size image each — not choices. Each is a name string or {name (or text), asset_id?, site_link?}, and the forms can be mixed. asset_id must be an IMAGE asset on the test's own account. `choices` is a legacy alias; passing both is a 400. `variations` on any other type is a 400 pointing at choices.",
        image_note:
          'An option with no asset_id is a valid draft but leaves an empty image slot; `tests validate` reports it as a launch blocker. There is no parallel asset_ids array — a section-level asset_id sets a stimulus above the question, not the option slots.',
        example:
          '[{"type":"preference","instructions":"Which do you prefer?","variations":[{"name":"Data In","asset_id":61016},{"name":"The Vertical","asset_id":61017,"site_link":"https://example.com"}]}]',
      },
      matrix: { also_accepts: 'Matrix', required: ['type', 'instructions', 'choices (min 1)', 'categories (min 2)'], optional: ['asset_id', 'disable_instruction_card', 'display_seconds'] },
      card_sort: { also_accepts: 'CardSort', required: ['type', 'instructions', 'choices (min 2)', 'categories (min 2)'], optional: ['random_category_order', 'can_skip_cards', 'disable_instruction_card'] },
      point_allocation: { also_accepts: 'PointAllocation', required: ['type', 'instructions', 'choices (min 2)'], optional: ['points', 'points_label', 'asset_id', 'disable_instruction_card', 'display_seconds'] },
      max_diff: { also_accepts: 'MaxDiff', required: ['type', 'instructions', 'choices (min 4)'], optional: ['asset_id', 'disable_instruction_card', 'display_seconds'] },
    },
    read_only: ['click_test', 'tree_test', 'prototype_task'],
    asset_id_note:
      'A question-level asset_id is the stimulus shown with the question — the one upload slot (image, video or audio) on free_response, multiple_choice, likert, nps, ranking, matrix, point_allocation, max_diff and click_test (image only, required). It is rejected on preference (images go on each option in variations) and card_sort (no slot). Before the 2026-09-15 API release only free_response and click_test saved it; the other types took it and dropped it silently. site_link is saved on free_response and click_test only.',
    disable_instruction_card_note:
      'disable_instruction_card: true is "Skip question introduction" in the editor — the question opens straight on its stimulus and answers instead of showing the question text on a card of its own first. Any creatable type, on create, add-question and a --type edit-question replacement (which resets it unless passed again). On a UX metric section: edit-question without --type, or disable_instruction_card in a --ux-metrics-json section override. Must be a boolean.',
    display_seconds_note:
      'display_seconds is the editor\'s "Image Display Time": the participant sees the question\'s image for 5, 10 or 15 seconds, then it is hidden and the question is revealed — a flash test, NOT a limit on how long they may take to answer. null (or omitting it) always shows the image. Needs an IMAGE asset_id on the same question (video/audio 400). On free_response, multiple_choice, likert, nps, ranking, matrix, point_allocation and max_diff; preference, card_sort and click_test reject it, since their take screens never hide the image. Accepted on create, add-question and a --type edit-question replacement, which rebuilds the question — leave it out and the timer turns off. Not settable on a UX metric section. Since the 2026-09-19 API release; read back as display_seconds on the section (absent when untimed).',
  },
  ux_metrics: {
    description: 'UX metrics auto-generate standardized measurement questions when added to a test via --ux-metrics. Pick them before writing any question.',
    why_metrics_first: 'A tagged metric builds its sections with validated, non-leading wording and returns a 0-100 score with a threshold label — comparable across waves and rolled into the test Overall Score. A hand-written lookalike (your own NPS, "How easy was signup?") returns only an answer distribution, scores nothing, and is not comparable across waves. Reserve --questions for what no metric covers.',
    covers: {
      note: 'What each CLI-creatable metric already asks. Read all sixteen before deciding a question is custom — the overlap is usually with a metric you skipped, not the one you checked, and five types became creatable on 2026-07-30. Use `tests ux-metric-types --type <name>` for the exact generated wording.',
      sentiment: 'which words describe their impression',
      feeling: 'which emotions it evokes',
      appeal: 'overall impression (Likert)',
      reaction: "overall impression (Likert) — appeal's twin",
      comprehension: 'how well they understood it',
      frequency: 'how often they use it',
      loyalty: 'would they recommend it (NPS)',
      intent: "what they'd most likely do next",
      desirability: 'impression words + how likely to purchase',
      usefulness: 'is it useful + does it make things easier to get done',
      expectations: 'what they expected + how well it was met',
      engagement: 'where they would go first (click test — needs an image asset_id and hotspots)',
      success: 'can they find the one thing (click test — needs an image asset_id and hotspots)',
      usability: 'three find-it tasks in a row (3 click tests — each needs an image asset_id and hotspots)',
      satisfaction: 'a find-it task plus how completing it felt (click test + Likert — the click section needs an image asset_id and hotspots)',
      brand_score: 'do they know you, what impressions you give, and would they recommend you (needs choices + brand_choice on sections[0])',
    },
    custom_question_territory: 'Hand-write only for your own domain (pricing, features, workflow specifics, "how did you pay") or for a question type no metric emits: ranking, matrix, card_sort, point_allocation, max_diff. Do not approximate completion or effort with a hand-written question either — they belong in the web app.',
    repeated_types: 'The same metric type may appear on a test more than once. Each instance owns its own sections and is scored independently, which is what a multi-screen flow measuring `expectations` on every screen needs. Consequence for reorder: a repeated type must be addressed as metric:<uuid>, since metric:<type> cannot say which instance you mean.',
    section_overrides: {
      note: 'Per-section overrides on the object form (--ux-metrics-json / --metrics-json). Keys: instructions, asset_id, site_link, followup, hotspots, choices, brand_choice, randomize_choices, disable_instruction_card (true or false; skips that section\'s introduction card). Overrides apply in template order — sections[0] is the metric\'s first section.',
      hotspots: 'Click sections only: [{name?, x, y, width, height, priority?}] with coordinates relative to the image (0-1). x/y are the top-left corner, and x + width / y + height must each be at most 1. priority: Primary (default) | Secondary | Tertiary. Helio tracks clicks by absolute coordinates and scores a click only when it falls inside a hotspot rectangle, with no snapping to the nearest target — so pad each box out past the visual edges of the element, large components included, or clicks plainly aimed at it score as misses.',
      choices: 'Replaces a metric section\'s choice list at create time. Most metric choice lists are fixed length; brand_score sections[0] (market recognition) is resizable down to 2.',
      brand_choice: '0-based index of the choice that is your brand. brand_score sections[0] only — its recognition score is read off the flagged choice, so an unmarked list scores nothing.',
      click_backed_example: 'helio-cli tests create ... --ux-metrics-json \'[{"type":"success","sections":[{"asset_id":"<image asset>","instructions":"Click where you would check out.","hotspots":[{"name":"Checkout","x":0.4,"y":0.5,"width":0.2,"height":0.1}]}]}]\'',
      brand_score_example: 'helio-cli tests create ... --ux-metrics-json \'[{"type":"brand_score","sections":[{"choices":["Helio","UserTesting","Maze","Other"],"brand_choice":0}]}]\'',
    },
    scores_zero_without_overrides: {
      note: 'These launch but measure nothing unless you supply the override named. `tests validate` refuses to pass a test in either state.',
      'engagement, success, usability, satisfaction': 'Score clicks that land inside a hotspot. A click section with no hotspots scores zero — supply an image asset_id and hotspots per click section.',
      brand_score: 'Reads its market recognition score off the choice flagged as your brand. Supply brand_choice on sections[0].',
    },
    starting_stacks: {
      'first look, one screen': { metrics: ['comprehension', 'desirability', 'intent', 'engagement'], also: 'engagement needs an image + hotspots' },
      'findability, any stage': { metrics: ['success', 'sentiment'], also: 'success needs an image + hotspots; the corpus pairs this with effort, which is still web-app only' },
      'iteration on a flow': { metrics: ['expectations', 'success', 'sentiment'], also: 'success needs an image + hotspots' },
      note: 'Drawn from the Helio test corpus. Use as a default when you have no stronger reason to pick otherwise.',
    },
    valid_types: ['sentiment', 'feeling', 'appeal', 'reaction', 'comprehension', 'frequency', 'loyalty', 'intent', 'desirability', 'usefulness', 'expectations', 'engagement', 'success', 'usability', 'satisfaction', 'brand_score'],
    excluded_types: {
      types: ['completion', 'effort'],
      reason: 'Each is built from a Figma prototype section, which the API cannot create. Build them in the Helio web app. As of the 2026-07-30 API release these are the only two left out — engagement, success, usability, satisfaction and brand_score are now creatable.',
    },
    example: 'helio-cli tests create --project-id <uuid> --name "My Study" --intro "Help us improve our product" --target-audience-size 50 --ux-metrics sentiment loyalty --ux-metric-context "the signup flow" --questions \'[{"type":"free_response","instructions":"What would you improve?"}]\'',
    context_example: 'helio-cli tests create --project-id <uuid> --name "Dashboard Pulse" --intro "Evaluate" --target-audience-size 50 --ux-metrics sentiment loyalty --ux-metric-context "the Helio dashboard"',
    metrics_only_example: 'helio-cli tests create --project-id <uuid> --name "Quick Pulse" --intro "Feedback" --target-audience-size 50 --ux-metrics sentiment appeal usefulness',
    edit_metric_example: 'helio-cli tests edit-question <test-uuid> <section-uuid> --instructions "What impressions does the new design give you?"',
  },
  aliases: { t: 'tests', p: 'projects', cl: 'custom-lists', pt: 'participants', a: 'audiences', ic: 'intercepts', r: 'responses' },
  credential_precedence: ['1. CLI flags (--api-id, --api-token)', '2. HELIO_ACCESS_TOKEN (browser sign-in token)', '3. Environment variables (HELIO_API_ID, HELIO_API_TOKEN)', '4. Config file (~/.helio-cli/config.json): browser sign-in or API keys from auth login'],
  account_precedence: ['1. --account <name or id>', '2. HELIO_ACCOUNT', '3. The account saved by accounts use (or chosen at auth login)', '4. The account picked in the Helio web app'],
  sign_in_note: 'A browser sign-in acts as the person who signed in, in the account chosen with accounts use, --account or HELIO_ACCOUNT, or else the account picked in the Helio web app. Writes print "Account: <name>" on stderr. API keys act as the account they belong to.',
};

export function registerGuideCommand(program: Command): void {
  program
    .command('guide')
    .description('Show the getting-started guide')
    .action(() => {
      if (isJsonMode()) {
        printJson(GUIDE_JSON);
      } else {
        console.log(GUIDE);
      }
    });
}
