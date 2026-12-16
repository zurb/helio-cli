# Changelog

## 0.17.1

### Fixed
- **`helio-cli update` gets the newest version even minutes after a release**
  (ZURB-5013). npm reuses its saved list of versions for up to five minutes, so
  `update` could reinstall the version you had and then say it had updated. It
  now asks npm for a fresh list.
- `update` checks the installed version before it says "Updated". If it's still
  the old one, it says so, gives the command to run, and exits 1.

## 0.17.0

Ships against zurb/helio ZURB-4837 (CSV exports in the Public API). Publish
this after that Helio change deploys. Against an older Helio, `tests
export-csv` says Helio can't export CSVs through the API yet.

### Added
- **`helio-cli tests export-csv <id>` downloads a test's responses as a CSV**,
  the same file as the report's CSV export in the Helio web app (ZURB-4837).
  Helio builds it in the background; the command waits for it (up to
  `--timeout`, 600 seconds by default) and saves it to `./helio-<id>.csv`, or
  wherever `--out` says (`--out -` for stdout).
- `--expanded` gives multi-select questions one column per choice.
- `--no-wait` starts the export and prints its id; `--export-id <id>` downloads
  it later, or keeps waiting for one that timed out.
- With `--output json` it prints `{ export, file, bytes }`.
- When Helio leaves out the Full Name and Email columns (you're signed in as
  someone other than the account owner, the test or project owner, or an
  account admin), it says so on stderr. Viewers can export.

## 0.16.0

Ships against zurb/helio ZURB-4813 (choosing the account a browser sign-in
works in). Publish this after that Helio change deploys. Against an older
Helio, a chosen account is ignored and the CLI warns once; `accounts` commands
say Helio doesn't support choosing an account yet.

### Added
- **Choose the account a browser sign-in works in.** A browser sign-in used to
  follow whichever account was last picked in the Helio web app, so switching
  accounts in a browser tab moved your next command. Now the CLI remembers its
  own choice and sends it as `X-Helio-Account` on every request (ZURB-4813).
- `helio-cli accounts list [--search <text>]` lists the accounts you can work
  in and marks the current one. Helio admins can search every account.
- `helio-cli accounts use <name or id>` works there from now on. Helio checks
  the account before it is saved. Names match case-insensitively: an exact
  name wins, else a single partial match, else the error lists the matches.
- `helio-cli accounts current` says where the next command will work and why;
  `helio-cli accounts clear` goes back to following the web app.
- `--account <name or id>` on any command works somewhere else for that
  command, and `HELIO_ACCOUNT` does the same from the environment (including
  for a token in `HELIO_ACCESS_TOKEN`, which is what `zurb helio` passes).
  Precedence: `--account`, `HELIO_ACCOUNT`, the saved account, the web app's.
- `auth login` asks which account to work in when you can use more than one
  and you're at a terminal (Enter keeps the current one); otherwise it keeps
  the account chosen earlier if Helio still allows it, or the web app's.
- Writes print the account they landed in on stderr, once per command:
  `Account: Globex`, or `Account: ZURB (all accounts)` for a Helio admin
  working as ZURB. Text mode with a browser sign-in only.

### Changed
- `auth status` and `doctor` name the account commands work in and how it was
  chosen. A refused account is reported as an account problem, not as a
  rejected sign-in.
- `auth logout`, and saving API keys, forget the saved account with the
  browser sign-in.
- `--account-id` on `projects create` and `assets` now reaches any account your
  browser sign-in can use. Helio answers 403 for one you can't use and 404 for
  one that doesn't exist, instead of quietly using the web app's account.
- `--account` with API keys is an error: API keys always work in their own
  account.

## 0.15.0

Ships against zurb/helio ZURB-4800 (the Helio CLI OAuth app). Browser sign-in
needs it in production, so publish this after that Helio change deploys; API
keys work as before either way.

### Added
- **Sign in through the browser.** `helio-cli auth login` now opens Helio,
  you sign in as usual and click Authorize, and the CLI is signed in as you.
  No API keys to find and paste. The sign-in lasts 30 days (like
  `zurb login`'s) and acts as you, in the account you last had open in Helio.
  Under the hood: a one-time server on 127.0.0.1, PKCE (S256), and the Helio
  CLI OAuth app (client ID `helio-cli`); requests send
  `Authorization: Bearer` (ZURB-4800).
- `auth login --api-keys` pastes an account's API ID and token the old way.
  `--api-id` / `--api-token` still work and imply it.
- `HELIO_ACCESS_TOKEN` passes a browser sign-in token in, for tools that sign
  in on your behalf. It beats `HELIO_API_ID` / `HELIO_API_TOKEN`; the
  `--api-id` / `--api-token` flags beat both.
- `auth status` says how you're signed in (`method`: `browser` or
  `api_keys`), as whom, and until when, and now follows flags and environment
  variables, not only the saved config.
- `auth logout` revokes the browser sign-in at Helio before forgetting it.
- `doctor` checks the browser sign-in (warns three days before it runs out,
  fails once it has) and now follows `--base-url`.

### Changed
- `auth login` saves one kind of credentials: a browser sign-in replaces
  saved API keys, and saving API keys revokes a browser sign-in.
- A 401 on a browser sign-in says to run `helio-cli auth login` again,
  instead of "Invalid API Credentials". When the token came from
  `HELIO_ACCESS_TOKEN` (as `zurb helio` passes it), it says to run
  `zurb login` instead, since that variable beats anything `auth login`
  saves. `auth status` and `doctor` word it the same way.
- `doctor` spots rejected credentials by HTTP status, not by matching the
  error text.
- `config show` hides the access token.

### Fixed
- `auth login --api-id <id> --api-token <token>` ignored the flags and asked
  for them anyway: the top-level `--api-id` / `--api-token` options took them
  first. Both placements work now.

## 0.14.0

Ships against zurb/helio#5144 (edit-question keeps the section), #5145
(thank-you message), #5147 (selection limit) and #5148 (introduction card on
UX metric sections), all in production.

### Added
- **`--thanks-message <text>` on `tests create` and `tests update`**, and
  `--clear-thanks-message` on `update`: the message participants see when they
  finish (`thanks_message`, the editor's Thank You message). The API read it
  back but never wrote it, so a session that asked for one got a 200 and the
  default message. Needs zurb/helio#5145 (ZURB-4588).
- `--thanks-message ""` is sent too and resets to the default, the same as
  `--clear-thanks-message`.
- **Read-back.** `tests preview` prints `Thanks: <message>` under the intro and
  adds `thanks_message` to its JSON `test` block (`null` means Helio's
  default). `guide` documents both flags.
- **"Select up to N" on multiple choice.** `--selection-limit <n>` on
  `add-question` and `edit-question --type`, and `selection_limit` in
  questions JSON, set the editor's Selection Limit. It needs
  `allow_multiple: true` and runs from 2 to the number of choices.
  `choice_selection_limit`, `max_selections`, `max_choices` and
  `selection_max` are rejected with a pointer to `selection_limit`, since the
  API ignores them. `tests preview` shows the saved limit.
- The limit is checked against the number of choices as sent, the same
  count the API uses.
- **Skip the question introduction on a UX metric section.**
  `edit-question <test> <section> --skip-question-intro` (or
  `--no-skip-question-intro`) now works without `--type`, as a safe edit on a
  metric section, and `--ux-metrics-json` section overrides take
  `disable_instruction_card`. The CLI used to reject both, because the API
  ignored the setting on metric sections. An override value must be `true`
  or `false`; `null` is rejected before sending, as the API would 400 on it.

### Fixed
- **`edit-question --type` keeps the question's position, section id and the
  skip rules that point at it.** Helio used to destroy the section and insert
  a new one, which deleted every branching rule on another question that
  skipped to it, without an error. zurb/helio#5144 (ZURB-4587) rebuilds the
  question on the same section, so the id that comes back is the one you sent
  and those rules survive. Everything about the question itself still comes
  from the call (pass `--skip-question-intro`, `--display-seconds`,
  `--branching` and so on again to keep them). The help text, `guide` and
  README say so.
- Plain text read from Helio's HTML (question text, intro, the `Thanks:`
  line) keeps text that only looks like a tag, such as `<3`, and decodes
  `&amp;`, `&lt;`, `&gt;`, `&quot;` and numeric entities, once each. It drops
  control characters (other than tab and newline), so an entity like `&#27;`
  can't send an escape sequence to the terminal.
- **`tests preview` and `tests walkthrough` read multi-select back
  correctly.** GET returns `enable_selection_limit` and
  `choice_selection_limit`, not `allow_multiple`, so a multi-select question
  previewed and walked through as single-select. Preview now prints
  `☐ select up to N` or `☐ select any number` and emits `allow_multiple` and
  `selection_limit` as write keys. The walkthrough enforces the limit.

### Changed
- `edit-question` on a regular question without `--type` now explains that
  regular questions are rebuilt whole and points at
  `tests preview --output json` for the fields to pass again, instead of
  showing the API's "no question type found".

### Changed (JSON output shape, additive)
- `tests walkthrough --output json` screens gain `selection_limit` (a number,
  or `null` when there is no limit).

## 0.13.0

Ships against zurb/helio#5130 (report share link), ZURB-4548.

### Added
- **The report Share link after launch.** `tests get` and `tests list
  --output json` now include `report_uuid` and `report_share_url`, and
  `tests preview` prints `Report: <url>` under the project line (and adds
  both to its JSON `test` block). The link used to show up only once, in
  `tests send`'s output. Against an older API the fields are absent and
  `preview` reports them as `null`.

## 0.12.0

Ships against zurb/helio#5043 (project create + rename), ZURB-4294.

### Added
- **`projects create`.** `--name` (required, unique in the account),
  `--tags <tags...>`, and `--account-id` for tokens with access to more than
  one account. The returned `id` is the `--project-id` for `tests create`,
  so a script no longer has to leave the CLI to make a project first.
- **`projects update <id>`.** Rename with `--name`, replace tags with
  `--tags <tags...>`, or remove them with `--clear-tags`. Tags replace the
  whole list. They don't append, which is how the API's `PATCH` works.
- Tags longer than 33 characters (Helio's limit) are rejected before the
  request, rather than coming back as a 422.
- Both commands appear in `guide` and `guide --output json`. Deleting a
  project and moving a test between projects are still not in the API.

## 0.11.1

### Changed
- **Hotspot guidance now states the click-tracking model.** Helio scores a
  click only when its absolute coordinates fall inside a hotspot rectangle —
  nothing snaps to the nearest target — so a box drawn tight to the element
  drops clicks that were plainly aimed at it and under-scores a design that
  worked. Agents building click tests had no way to know this from the CLI, and
  the fix is wording rather than validation: the CLI never sees the image, so
  it cannot tell a padded box from a snug one, and box size is no signal either
  (a large component needs the same slack as a small one). The rule, with its
  reason, now appears in `tests question-types` (`click_test` notes), in
  `guide --output json` (the `hotspots` override key), in the human-readable
  `guide` click-metric section, and in the README.
- **`tests preview` flags it per click section.** Sections that have hotspots
  now print an informational line under the box list reminding a reviewer to
  check the padding against the image. It is grey `ⓘ`, not a yellow `⚠` — the
  warning channel is reserved for misconfiguration the CLI can prove (a
  hotspot-scored metric with no hotspots, a `brand_score` with no brand
  marked), and an unconditional warning on every click test would teach agents
  to skim past those.

## 0.11.0

Ships against the 2026-09-19 Public API release, zurb/helio#5048 (device
targeting + the image display timer). Both were editor settings the API never
exposed, so sessions kept reporting them as platform limits. An older API
drops both fields without an error: `tests preview` only prints a Devices line,
or a question's timer, when the API reads it back, so a missing line means the
setting didn't land. Nothing that worked in 0.10.0 stops working, except the
local rejections below. Each one was already a 400 or a silent drop.

### Breaking (JSON output shape)
- **`tests walkthrough --output json` gains `display_seconds`** on every
  question screen (`null` when the image always shows).
- **`tests preview --output json` gains `test.devices`** (`null` against an
  API older than 2026-09-19), and **`display_seconds`** on each question of a
  type that takes one. It's left out on preference, card sort and click test,
  where a write would reject a value. Both are write keys, so preview output
  still feeds straight back into `create` / `add-question`.

### Added
- **`--devices <names...>` on `tests create` and `tests update`**: any of
  `desktop`, `tablet`, `mobile`, space- or comma-separated. Leave it off and
  the test runs on all three, which is what every API-built test did until
  now. The panel recruits only on those devices, and the take page turns away
  anyone on another device (share links included). On `update` a list replaces
  the set and leaving the flag off leaves it alone. `--dry-run` shows the
  targeting.
- **`--display-seconds <seconds>` on `tests add-question` and
  `tests edit-question`**, and `display_seconds` in questions JSON: the
  editor's "Image Display Time". The participant sees the question's image for
  5, 10 or 15 seconds, then it is hidden and the question is revealed — a
  flash test, not a limit on answering. It applies to `free_response`,
  `multiple_choice`, `likert`, `nps`, `ranking`, `matrix`, `point_allocation`
  and `max_diff`. An `edit-question --type` replacement rebuilds the question,
  so the timer turns off unless passed again.
- **Read-back.** `tests preview` prints the device targeting under the header
  and each question's timer (in the Structure block too, for a test with report
  data). `tests walkthrough` renders the timer on its screen.
- `tests question-types` and `guide` list `display_seconds` per type, and
  `guide` documents both flags.

### Changed
Local validation, so `--dry-run` catches what would be a 400 or a silent drop:
- `display_seconds` on `preference`, `card_sort` or `click_test` is rejected,
  as is any duration other than 5, 10 or 15, and a timer on a question with no
  `asset_id`. `null` stays valid anywhere and means "always show". Whether the
  asset is an image (video and audio 400) is left to the server.
- `edit-question` without `--type` (a UX metric section edit) rejects
  `--display-seconds`, and so does `display_seconds` in a `--ux-metrics-json`
  section override: the API ignores the timer on metric sections, so it has to
  be set in the editor.
- An unknown `--devices` name is rejected with the valid list. `phone` gets a
  pointer to `mobile`, the name the API uses.

## 0.10.0

Ships against the 2026-09-15 Public API release, zurb/helio#5039 (question
stimulus assets + the question introduction card). Against an older API both
new fields are still dropped without an error — `tests preview` now reads them
back, so a drop is visible before launch. Nothing that worked in 0.9.0 stops
working, except the local rejections below, each of which was already a silent
drop or a 400.

### Breaking (JSON output shape)
- **`tests walkthrough --output json` gains `disable_instruction_card`** on
  every question screen (`false` unless the introduction card is skipped).
- **`tests preview --output json` gains `disable_instruction_card`** on every
  question, and **`asset_id`** on the types that have a stimulus slot (left
  out on preference and card sort, where a write would reject it). Both are
  write keys, so preview output still feeds straight back into `create` /
  `add-question`.

### Added
- **A stimulus on every single-variation question type.** `--asset-id` (and
  `asset_id` in questions JSON) now lands on `multiple_choice`, `likert`,
  `nps`, `ranking`, `matrix`, `point_allocation` and `max_diff`, not just
  `free_response` and `click_test`. The editor has always had the upload slot;
  the API took the field on these types with a 200 and dropped it, which read
  as a platform limit.
- **`--skip-question-intro`** on `tests add-question` and `tests edit-question`
  (plus `--no-skip-question-intro` on edit), and `disable_instruction_card` in
  questions JSON — the editor's "Skip question introduction": the participant
  opens straight on the stimulus and answers instead of seeing the question
  text on its own card first. An `edit-question --type` replacement recreates
  the section, so the setting resets unless passed again.
- **Read-back.** `tests preview` prints each question's stimulus asset, site
  link, and a skipped introduction card. `tests walkthrough` renders a skipped
  introduction card, and names a stimulus even when the payload carries only
  its `asset_id` (previously an asset with no URL and no pending status
  printed nothing).
- `tests question-types` and `guide` list `asset_id` and
  `disable_instruction_card` per type.

### Changed
Local validation, so `--dry-run` catches what was a silent drop or a 400:
- A question-level `asset_id` on `preference` or `card_sort` is rejected —
  preference is pointed at `asset_id` on each option in `variations`. This
  matches the API's new 400.
- A question-level `site_link` is rejected on every type but `free_response`
  and `click_test`, the only ones whose sections save it.
- A non-boolean `disable_instruction_card` is rejected.
- `edit-question` without `--type` (a UX metric section edit) rejects
  `--skip-question-intro` / `--no-skip-question-intro`: the API ignores the
  setting on metric sections, so it has to be set in the editor.

### Fixed
Both found by running 0.10.0 against production, not the test suite:
- **Sections named by their STI class are recognised.** `GET /tests/:id` calls a
  section `MultipleChoiceSection`, `RankSection`, `NpsSection`, `ClickSection`
  and so on, but the CLI only knew the `…DirectiveSection` spellings it had seen
  in other payloads. Anything keyed off the question type fell through on real
  tests: preference options read as empty, click/tree/prototype screens rendered
  as if a participant could answer them inline, multiple choice lost its option
  bullets, and the type printed as the raw class name.
- **`tests preview` keeps the new fields on a test that has report data** —
  which is every real test, a draft at 0 responses included. The report supplies
  the questions and carries neither field, so `--output json` merges them in
  from the sections (matched on position, and only when the two lists line up),
  and the text view reports them in its Structure block.

## 0.9.0

Ships against the 2026-08-23 Public API release (preference variation images +
writable audience exclusions). The new flags 400 against an older API; nothing
that worked in 0.8.1 stops working against the new one.

### Breaking (JSON output shape)
- **`tests preview --output json` emits `variations` instead of `choices` for a
  preference question.** A preference question's options are
  `PreferenceVariation` records — one full-size image each — not `Choice`
  records, so the old `choices` key was always an empty array on these
  questions. Each entry is now `{name, asset_id, has_asset, site_link}`, which
  is also the key a write takes, so preview output can be fed straight back
  into `create` / `add-question`. Every other question type keeps `choices`
  unchanged.
- **`tests walkthrough --output json` gains a `preference_options` key** on
  every question screen (`null` on all non-preference types).

### Added
- **Preference options are `variations`, and can carry an image.** New
  `--variations <json|@file>` on `tests add-question` and `tests edit-question`
  takes the options as plain strings, as objects
  `{name (or text), asset_id?, site_link?}`, or a mix of both — the form that
  fills each option's image slot. Previously the CLI could only send option
  names, so every variation came back `asset_id: null` and the test could never
  clear its "Add an image" launch blocker. `--choices` still works on a
  preference question as a legacy alias; passing both is rejected locally, and
  errors are named for whichever key you actually used
  (`variations[0]` / `choices[0]`).
  - `variations` on any other question type is rejected with a pointer to
    `choices`, rather than being silently dropped.
  - A parallel `asset_ids` array — which the API used to accept with a 200 and
    ignore — is now rejected by name, pointing at per-variation `asset_id`.
  - An option mirrored back out of a `GET` gets one error listing its read-only
    keys, rather than one error per key.
- **`--exclude-tests <ids...>` on `tests create` and `tests update`** keeps
  anyone who took the named tests out of this one, so a set of monadic cells
  never shares participants. `tests update --clear-exclude-tests` clears the
  list. Unlike `--audiences`, `--exclude-tests` does not need
  `--audience-type` on update: without one it applies to the audience the test
  already has. Previously `exclude_test_ids` was readable but not writable, so
  a run of mutually exclusive tests had to be wired up by hand in the editor.
  - The panel-audiences-only rule is checked locally (and by `--dry-run`)
    whenever the same command sets `--audience-type`, as are duplicate ids and
    a test excluding itself.
  - The two account-shaped gates — the `beta_group` flag and the cap of 5 (30
    on `internal_group` accounts) — come back as warnings, not errors: the CLI
    cannot see your account and must not block one that has the entitlement.
    This matches how the Enterprise branching gate is surfaced.
  - `--clear-exclude-tests` is exempt from every gate, so a test can always be
    undone.

### Changed
- **`tests preview` and `tests walkthrough` render preference options at all.**
  Both read options off `variations[0].choices`, which is empty on a preference
  question — so a preference question used to preview with no options
  whatsoever. Both now list the options and flag any that have no image, since
  an empty image slot is a launch blocker that the participant view gives no
  hint of.
- **`tests preview` lists the excluded test ids** under the audience block
  instead of only counting them — they are what `--exclude-tests` takes back,
  so the block is now a round-trip.
- **`tests question-types --type <type>` prints the type's `notes` in text
  mode.** JSON consumers always saw them; text mode dropped them, hiding rules
  that live nowhere else (preference's `variations`/`choices` aliasing,
  click_test's hotspot semantics).

## 0.8.1

### Added
- **`doctor` now checks CLI freshness.** A seventh check, `CLI version`,
  compares the running version against the npm registry: `pass (up to date)`,
  or a `warn` naming the newer version and pointing at `helio-cli update`. A
  stale CLI or an unreachable registry never fails doctor's exit code. When
  `HELIO_NO_UPDATE_CHECK` or `CI` is set, doctor skips the network hit and
  reports `(update check disabled)`. A successful fetch also refreshes the
  update-notice cache so the passive stderr notice agrees with doctor.
- **`guide --output json` lists `doctor` and `update`.** The JSON guide's
  `commands` object previously omitted both top-level commands, so agents
  reading it couldn't discover the updater. The `update` entry documents
  `--check` and the `HELIO_NO_UPDATE_CHECK=1` opt-out.

## 0.8.0

Ships against the 2026-08 Public API release (audience recruiting + UX metric
read-back). Deploy in lockstep with that API change: the API removed the nested
per-section `ux_metric` object this release replaces, so v0.7.0 binaries lose
metric awareness against the new API, and v0.8.0's new audience types 400
against the old one.

### Breaking (with the paired API deploy)
- **`tests preview --output json` questions and `tests get` sections change
  metric vocabulary.** Metric-owned sections now carry flat `metric_id` (uuid)
  + `metric_type` stamps instead of the nested `ux_metric` object (which leaked
  internal numeric ids and computed live scores on every read). The CLI still
  reads the nested object when talking to an older API, but scripts that read
  `.sections[].ux_metric` from raw `tests get` output should move to the
  stamps — or better, to the new top-level summary below.

### Added
- **Panel and customer-list audiences.** `--audience-type` on `tests create`
  now accepts `open | basic | targeted | advanced | customer_list` (the API
  accepted only `open` since launch — `--audiences` used to be silently
  ignored). `--audiences <ids...>` attaches enroll segments (`advanced`) or
  customer lists (`customer_list`); new `--demographics <json|@file>` filters
  the panel (`targeted`, optionally `advanced`) with keys `gender, age, income,
  education, continent, country`. All of it is validated locally — including
  by `--dry-run` — before any API call, and `--audiences` on an `open` test is
  now a loud error instead of the old silent no-op.
- **Audience retargeting on `tests update`** — `--audience-type` (plus
  `--audiences`/`--demographics`) replaces the draft's pending quota wholesale;
  size carries over unless `--target-audience-size` is passed too. This is the
  scripted clone-then-retarget flow: `tests clone` → `tests update
  --audience-type ...`. The response echoes the resulting audience block as
  confirmation.
- **`audiences list --source enroll`** browses Helio's active panel catalog
  (for `advanced`); the default `customer_list` source is unchanged. Every row
  now shows a `source` column, and enroll rows render `—` for
  `participants_count`/`tests_count`/`last_used_at` (no usage history in your
  account — never `0`). `--recent` stays customer-list-only and errors with
  `--source enroll`.
- **UX metrics are readable from a fresh session.** `tests preview` renders a
  **UX Metrics** block (metric type, question span, uuid) and tags metric-owned
  questions inline (`— sentiment metric`) in both human and report views;
  `--output json` gains a top-level `ux_metrics` block (same shape as the
  create/add-ux-metrics summaries; key presence doubles as server-version
  detection) and per-question `ux_metric: {id, type}`. Launched tests show the
  score in the tag once computed.
- **Repeated metric types are reorderable from a fresh session** — closes the
  documented v0.7.0 gap. `tests order` keys repeated instances on their metric
  uuid (`metric:<uuid>`, paste-ready) instead of flagging them ambiguous;
  `remove-ux-metrics` uuids can likewise now be read from `preview`/`order`
  instead of only from the mutation response that created the metric.
- **`tests send` explains panel rejections.** A 502 means the Enroll platform
  rejected the quota (commonly an audience too narrow to fill) — the CLI now
  says nothing was charged and the test is still a draft, so retrying after
  widening the audience is known-safe. Panel tests really launch recruiting;
  customer-list tests enqueue invites; `test_take_url` stays `null` for
  non-open tests by design.

## 0.7.0

### Breaking
- **`tests ux-metric-types --output json` changed shape.** It used to print the
  metric table at the top level (`{"sentiment": {...}, "loyalty": {...}}`); it
  now prints `{"metrics": {...}, "excluded": {...}}`. The nesting is what makes
  room for `excluded`, which carries the per-type reason a metric can't be
  created — the thing an agent needs in order to pick a different one rather
  than retry. Scripts reading the old shape need `.metrics` added to the path:
  `helio-cli tests ux-metric-types --output json | jq '.metrics'`.

  Every other JSON change in this release is additive: `tests order` gains
  `reorderable` (plus `ambiguous_metric_types` and `blocks[].ambiguous` when
  relevant), `tests preview` gains `audience` / `branching` / `hotspots`,
  `walkthrough` screens gain `branching` / `hotspots`, and `tests create` /
  `add-ux-metrics` gain `warnings` when a metric would score zero.

### Added
- **Five UX metric types are now creatable**, matching the 2026-07-30 Public API
  release ([helio#5006](https://github.com/zurb/helio/pull/5006)). `engagement`,
  `success`, `usability` and `satisfaction` build click sections and became
  creatable once `click_test` did; `brand_score` never needed click tests at
  all. Only `completion` and `effort` remain excluded, and the CLI now names the
  actual reason per type (a Figma prototype section the API can't create)
  instead of a blanket "requires click tests or prototypes".
- **Per-section overrides `hotspots`, `choices` and `brand_choice`** on the UX
  metric object form (`--ux-metrics-json` / `--metrics-json`), and
  `--hotspots` / `--brand-choice` on `edit-question` for metric sections.
  `hotspots` takes the same shape and validation as a `click_test` question;
  `brand_choice` is a 0-based index marking which choice is your brand.
- **`create` and `add-ux-metrics` warn when a metric will score zero** — a
  click-backed metric whose click sections have no hotspots, or a `brand_score`
  with no brand marked. Warnings rather than errors: the API accepts both, and
  you can fill the gap in with `edit-question` before sending. `tests validate`
  is the gate that refuses.
- **Read-back of audience, branching and hotspots.** `preview` shows the
  audience configuration, per-question branching in the vocabulary writes take,
  and click-test hotspots; `--output json` adds `audience`, `branching` and
  `hotspots` blocks, and `walkthrough` screens carry `branching` and `hotspots`.
  A click section with no hotspots is called out, since on a hotspot-scored
  metric that means it scores zero.
  - Two question-numbering systems meet here and are kept apart deliberately.
    Everything the CLI prints numbers sections in position order **including**
    UX metric sections; a branch's `question` counts researcher questions
    **only**. Rather than replicate that counting, branch targets are resolved
    through the branch's `section_id`, so `skip to Q3` always names the Q the
    CLI just printed. In JSON, `from_question_number` / `target_question_number`
    (and `target_q_number` on walkthrough screens) are CLI-listing numbers,
    while the API's own `question` is passed through untouched.
- Hotspot geometry now rejects a rectangle that hangs off the image
  (`x + width` or `y + height` above 1), matching the API. Applies to
  `click_test` questions and to metric section overrides, which share one
  validator.

### Changed
- **A UX metric type may now appear on a test more than once.** The duplicate
  check is gone: every instance owns its own sections and is scored
  independently, which is what a multi-screen flow measuring `expectations` on
  each screen needs. Consequences:
  - `tests order` emits one block per metric **instance** rather than
    collapsing a type into one block, so a repeated type no longer reports the
    wrong question count.
  - `reorder` identifies a repeated type by `metric:<uuid>`. `tests order`
    flags those blocks and withholds the paste-ready command, because
    `GET /tests/:id` does not expose metric uuids — see *Known gap* below.
  - `remove-ux-metrics --metrics` accepts a metric id as well as a type: a type
    removes every instance, an id removes the one it names.

### Known gap
- **`tests order` cannot produce a working `reorder` command for a repeated
  metric type.** `reorder` needs `metric:<uuid>` to tell instances apart, but
  `GET /tests/:id` returns only the metric's numeric `id` (via the section's
  `ux_metric` block) and no `ux_metrics` summary — the uuids appear solely in
  the response to the `create`/`add-ux-metrics` call that created them. A client
  that builds a test in one process and reorders it in another has no way to
  discover them. `order` says so rather than printing a command that 400s.
  Raised on [helio#5006](https://github.com/zurb/helio/pull/5006); the fix is
  API-side (expose the uuid on read, or accept `metric:<numeric id>`).

### Documentation
- `guide` and the README now teach metrics-first. Previously both opened with a
  hand-written `{"type": "NPS", "instructions": "How likely are you to recommend
  us?"}` — which *is* the `loyalty` metric, built by hand and therefore scoring
  nothing — and introduced `--ux-metrics` last, as an optional additive. A tagged
  metric auto-builds its sections with validated, non-leading wording and returns
  a 0–100 score with a threshold label that is comparable across waves and feeds
  the Overall Score; its hand-written lookalike returns only an answer
  distribution. The guide ships with the binary, so it was quietly teaching the
  anti-pattern to every agent that runs `guide --output json` as onboarding.
  ([#21](https://github.com/zurb/helio-cli/issues/21))
  - `recommended_workflow` gains `helio-cli tests ux-metric-types` as step 3,
    before `create`.
  - §3's first `create` example leads with `--ux-metrics sentiment loyalty
    --ux-metric-context "the signup flow"` and keeps only a genuinely custom
    free-response question. The hand-written NPS is gone.
  - The UX-metrics block moved above the `add-question` examples, which are now
    framed as "for what the metrics don't cover". The `likert` example no
    longer restates usefulness/satisfaction.
  - The bare list of metric names is now a list of what each metric already
    asks, at the point where you pick them — all sixteen, including the five
    that became creatable in this same release. A short "metric territory" list
    would have read as exhaustive and sent anyone whose question wasn't on it
    straight back to hand-writing. "Genuinely custom" is defined positively
    instead: your own domain, or a type no metric emits (`ranking`, `matrix`,
    `card_sort`, `point_allocation`, `max_diff`).
  - Added empirical starting stacks (first look → `comprehension desirability
    intent engagement`; findability → `success sentiment`; flow iteration →
    `expectations success sentiment`), marking which members need an image and
    hotspots and which are still web-app only.
  - Corrected why the excluded metrics are excluded: they are rejected by the
    Public API, not only client-side, and the reason is per type. With this
    release only `completion` and `effort` remain, both built from a Figma
    prototype section the API cannot create.
  - JSON guide gains `metrics_first`, `ux_metrics.why_metrics_first`,
    `ux_metrics.covers`, `ux_metrics.custom_question_territory`,
    `ux_metrics.repeated_types`, `ux_metrics.section_overrides`,
    `ux_metrics.scores_zero_without_overrides`, `ux_metrics.starting_stacks`,
    and `commands.tests.create.recommended_shape`.

## 0.6.0

### Fixed
- The "update available" notice is no longer suppressed by `--output json` or by
  a non-TTY stderr. Those two conditions describe every scripted and agent-driven
  session, so the callers least able to notice a stale binary were the only ones
  guaranteed never to be told — and they went on reporting their own version's
  capability ceiling as a permanent limit of the tool. The notice has always gone
  to stderr only, so `--output json` on stdout stays parseable either way. Only
  `HELIO_NO_UPDATE_CHECK` and `CI` suppress it now. ([#18](https://github.com/zurb/helio-cli/issues/18))

### Changed
- **Minor rather than patch.** stdout is untouched, so `--output json | jq .`
  is unaffected — but a pipeline that folds stderr into stdout first, such as
  `helio-cli tests list --output json 2>&1 | jq .`, can now receive the notice
  and fail to parse. Read stdout on its own, or set `HELIO_NO_UPDATE_CHECK=1`.
- The update notice omits ANSI color codes when stderr is not a TTY, and names
  `HELIO_NO_UPDATE_CHECK=1` as the way to silence it.
- `HELIO_NO_UPDATE_CHECK` accepts any truthy value rather than the literal `1`
  only (`0`, `false`, and empty still mean "keep checking"), matching how `CI` is
  already read. It is now the only way to opt out, so it should not be
  fussy about spelling.

## 0.5.0

### Fixed
- Sections whose `type` the API returns as `null` no longer render as
  `[undefined]` in `tests order`, `tests preview`, `tests walkthrough`, and
  participant journeys. They now read `[unknown type]`, so degraded upstream
  data is not mistaken for a CLI bug. Any test containing a `click_test`
  currently comes back this way from `GET /tests/:id`.

### Changed
- **Breaking (`--output json`):** `tests order` replaces the `blocks[].position`
  field with two fields, because one number could not honestly serve both
  purposes:
  - `block_index` — 1-based position in the `--order` list.
  - `question_number` — 1-based number of the first question the block covers,
    matching `--position` and branching `question` targets.
  - `question_count` — how many questions the block covers (>1 only for
    multi-question metric blocks).

  These diverge whenever a UX metric block spans more than one question. The
  previous `position` field was the block index but was documented as matching
  `--position`; that was wrong. Text output annotates only the blocks where the
  two numberings actually part ways — `(Q3–Q4)` for a spanning metric, `(Q5)`
  for a block whose question number has drifted from its index.
- `add-question` no longer prints the API's `position` field in text mode when
  appending. On the append path the API returns a screen-based number
  (question number + 1, counting the intro card) that does not round-trip into
  `--position`. `--output json` remains a faithful passthrough. Tracked
  upstream against the helio API.

### Known upstream issues
- A single `click_test` section blanks `type`, `variations`, and `ux_metric`
  for **every** section of a test in `GET /api/public/tests/:id`. `tests
  preview` is unaffected (it reads `/report`). This supersedes the earlier
  belief that UI-built or completed tests return degraded data — the predictor
  is the click test, not the authoring surface.
- `add_question` append returns a screen-based `position`, and
  `--position = count + 1` clamps instead of appending, so "insert at the end"
  is not expressible via an explicit position. Interior inserts are exact.

## 0.4.0

Requires the helio API changes merged in [helio #4995](https://github.com/zurb/helio/pull/4995)
for the audience, click-test, and branching features; older servers ignore the
new params and 404 the new routes.

### Added
- `helio` bin alias alongside `helio-cli`.
- `tests clone <id>` — new draft in the same project; copies questions, UX
  metrics, branching, and the last audience. The scripted route to branched
  tests beyond what `--branching` covers.
- `audiences list --name <partial> --recent` with richer columns
  (`participants_count`, `tests_count`, `last_used_at`); `audiences clone <id>`.
- `click_test` is creatable: requires an image `--asset-id`, optional
  `--hotspots <json|@file>` (`[{name?, x, y, width, height, priority?}]`,
  relative 0–1 coordinates). Omit hotspots for an engagement heatmap, include
  them for a success click test.
- Branching on single-select `multiple_choice` via `branching` in payloads or
  `--branching <json|@file>`: `skip_to_question` (forward-only, 1-based
  question numbers or `section_id`) and `end_test` (optional
  `message`/`redirect_url` for custom disqualification). Requires a Helio
  Enterprise account; mutually exclusive with follow-ups. Client-side
  validation mirrors the API.
- `assets list/get/upload --account-id <id>`, for tokens with access to more
  than one account, so the asset lands in the account whose test will use it
  (assets are account-scoped).

### Fixed
- Server error messages surface in text mode: `HelioApiError` now reads the
  `{error: ...}` body Helio actually returns (previously only `{message: ...}`,
  so failures printed a bare `HTTP 400`).
- Legacy followup attrs (`enable_followup`, `followup_question`,
  `followup_required`, `choice_required_followup`) copied from GET responses
  are rejected client-side with the correct `followup: {...}` shape instead of
  being silently dropped server-side.
- `tests preview` no longer labels the first question "Q0". The report
  serializer passes `section.position` through raw and platform storage is
  0-based, so questions are now numbered by sorted order.
- `tests order --output json` no longer leaks raw 0-based storage positions
  into scripted input.

### Changed
- Raw `tests get` section positions remain 0-based platform storage.
- `--dry-run` catches more branching errors before they reach the API:
  backward and self-targeting skips, skips past the last question, and
  `section_id` on create (the API takes question numbers only there, since
  sections do not exist yet). On `add-question`/`edit-question` the forward-only
  check applies only when `--position` makes the question's number knowable.
- `--dry-run` warns when a payload uses branching, since the Helio Enterprise
  requirement cannot be checked client-side and otherwise surfaces only as a
  400 on create.
- `remove-ux-metrics` warns when the test had branching: removing sections
  silently resets any branch targeting them.
