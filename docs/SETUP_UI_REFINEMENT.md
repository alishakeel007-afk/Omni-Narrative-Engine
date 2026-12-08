# Stage 1 Setup refinement

Branch: `feature/setup-ui`. Integrated base: `747051594824fd24f4c0c52cca2fe170ca1093de` (PR #1 merged). Scope: Setup presentation and affected verification only. No provider, schema, authentication, queue, prompt, model or later-stage behavior changes.

## Before-to-after functionality inventory (recorded before implementation)

Source: `setup-step.tsx`, its `FilmStudioScreen` callbacks, `FieldAssist`, `StorySettingChoice`, `TrainedCharacterLibrary`, `types/studio.ts`, `duration.ts`, and the workflow/action schemas in `app/api/studio/[id]/route.ts`. Defaults below are fallbacks only; hydrate saved values first.

| Existing control / behavior | Values, defaults and safeguards | Redesigned location |
|---|---|---|
| Starting point | Idea or script; saved mode, otherwise script when source exists, otherwise idea. Switching retains both drafts. | Story tabs |
| Story idea / story notes | Existing roughIdea then premise; max 5,000; nonblank idea required. Notes appear in script mode when populated. | Story input |
| Existing script | Max 24,000; trimmed length >40 before creation/detection. Source remains stored even when idea mode is saved. Script authoritative. | Script tab |
| Ask Omni: develop idea / notes | Existing explicit charge confirmation, contextual request, optional message (2,000), proposal/accept, more suggestions, close/cancel, errors/retry; no automatic acceptance. | Below active story input |
| Find characters in script | Script only, >40 characters; save first, revision-aware detectCast; confirmation, pending state. | Script tab |
| Inspiration | Four existing sci-fi/mystery/fantasy/drama prompts; append without duplication, set genre only if blank. | Collapsed Story inspiration |
| Visual style | Omni decides (empty), Cinematic realism, Animation, Documentary, Film noir, custom (4,000); legacy world fallback retained. Switching retains custom draft. AI suggestion can set custom. | Main visual cards + existing helper |
| Genre | Omni decides (empty), Science fiction, Drama, Mystery, Fantasy, Romance, Thriller, Comedy, custom (500). Preserve unknown historical values and custom draft. Existing AI helper. | Main genre group |
| Target film duration | Optional; no target by default. Existing 1–180-second planning range; finite values, no new restriction or duration algorithm. | Main genre/duration section |
| Character modes | Auto (initial unless setupDefined cast exists), custom, trained library. All use existing cast state and save mapping. Mode is UI state, not a new persistence field. | Three main selection cards |
| Custom character add/remove | Max 12 including non-Setup cast; UUIDs; name required, case-insensitive unique names; backend also checks collisions with other cast. | Selected cast mode |
| Character fields | Name 100; narrative role 1,000; personality/motivation/background/relationships 1,500 each; appearance 4,000; wardrobe 1,000. Only name mandatory. | Character accordion + More character details |
| Protected characters | Locked, referenced, active/archived scene-used characters cannot be edited/removed here; existing Stage 2 guidance retained. | Read-only cast card |
| Trained library | Fetch registered entries only; loading, empty, unavailable, selected, capacity, failure/reload; ready and unselected only can add; preserve artifact IDs/version and source. No fabricated registered cast. | Trained mode content |
| Cast size | Omni decides or integer 1–12, minimum current cast; existing remaining-AI count summary. | Advanced: Cast size |
| Tone | Omni decides, Emotional, Suspenseful, Dark, Inspiring, Lighthearted, custom (500); existing AI suggestion. | Advanced: Creative direction |
| Story size | Omni decides; Quick story=3, Short film=5, Extended story=9; custom integer 1–12. Saved nonpreset count retained. | Advanced: Story size |
| Story location preference | Open by default only when absent; specific country (100), place (300), surroundings (1,000), culture (500). Device region is explicitly accepted suggestion, never inferred location/nationality. Untouched absent historical setting must stay absent. | Advanced: Location accordion |
| Setting/time period | Separate existing brief.setting string (1,000), not visual style. | Advanced: Creative direction |
| Working title | Saved title, max 160; empty saves as Untitled story; existing AI helper. | Advanced: More Creative Options |
| Audience / purpose / ending | Existing optional text, limits 500/500/1,500; purpose also accepts extra creative guidance. Existing AI helper for each. | Advanced: More Creative Options |
| Assistance | Guided (Offer me options) default or custom (Follow my direction). | Advanced: More Creative Options |
| Legacy scene-video settings | Only when an existing scene has video takes; capability-provided available durations, existing 5-second fallback; only changed clipSeconds saved. Independent shot durations remain Stage 2. | Advanced: Legacy settings accordion |
| English production | Existing language or en fallback. Legacy Urdu blocked with explicit Switch production to English save; historical content retained. | Visible recovery notice |
| Creative brief | Live starting mode, genre, tone, style, scene count, cast; add duration for useful scan. | Compact brief / primary action rail |
| New-story creation | Explicit paid-AI confirmation; save then generate; double-submit guard; no request on cancellation/save failure; readiness, cast, language, busy and duration validation. | One primary Build My Story action |
| Existing save/continue | Save first, navigate to Script & Characters; no script rebuild/inference; preserve existing premise unless edited, media and approvals. | Same primary action, Save and continue |
| Explicit rebuild | Existing-workspace only; charge/archive/Undo-script warning; save then generate; no silent rebuild on open/save. | Separate existing-story action in story section |
| Dirty/recovery/navigation | Existing parent auth/error/session handling and revision checks; unsaved browser/stage guard; save failure retains draft; pending labels, disabled actions. Undo script change stays in the existing parent/later-stage flow. | Preserved callbacks and shell, local feedback where needed |
| Expand/collapse | Creative direction, more creative, location, legacy settings, cast size, character details. Values live in existing React state; hiding never clears them. | One outer Advanced Settings (closed initially); character details stay with cast; inspiration separate |

UI constraints intentionally remain the existing contract: no new model, quality, aspect ratio, LoRA, evaluation or generation controls. Existing schema is stricter than some UI checks (e.g. collisions with non-Setup cast); server errors must remain visible. No backend expansion belongs in this package.

## Current reference-led design (8 December 2026)

The attached professional design now governs the layout: a compact working account/navigation header, left stage sidebar, Step 1 of 4 caption, Create Your Film heading, central story form, four supported preset-style image cards, right guidance/live-brief panel, full-width collapsed Advanced Settings and one centered bottom primary action. Let Omni decide and Custom style remain accessible below the four preview cards. Genre and all three character modes remain in the main form even though the reference omits them. No reference-only model, quality, LoRA, aspect-ratio or consistency toggles were introduced.

The reusable StageNavigation component preserves the existing filmProgress calculation, reachability, current/completed indicators, accessible names and onSelect callback. Setup alone opts into its sidebar presentation. Its top presentation retains the original markup for Stages 2?4. Conditional body/header/sidebar CSS applies only while .setup-refined is mounted and returns to the original light shell on Stage 2 navigation. Auth and navbar logic are unchanged. The sidebar moves above the form below 850px.

Story input remains editable/resizable, with idea/script tabs, Ask Omni and collapsed inspiration. Secondary controls use the existing state and callbacks. Convenience duration suggestions (Open, 30s, 1 min, 90s, 2 min) set only the existing optional targetSeconds value; custom values and the 1?180 validation remain unchanged. All pre-existing Setup state/save logic and 41 event bindings are preserved from the initial refinement; the only added binding sets targetSeconds. Explicit confirmations and historical save/rebuild safeguards remain.

The right-hand photograph is an existing local asset labelled Visual inspiration / illustrative image. It is not presented as a generated story result. New stories see a concise workflow guide; existing stories see actual saved scene/character counts. The brief reflects current draft choices. The single primary action is below the full-width Advanced Settings panel, as requested, so it may require scrolling at smaller desktop heights. Nothing is compressed to tiny text to force all supported controls above the fold.

## Verification and visual evidence

Current evidence is under ignored `deliverables/setup-ui/`. The new `tests/setup-refinement-browser.cjs` renders the actual `Navbar`, `FilmStudioScreen` and their real children using compiled Tailwind, public/studio CSS, Manrope and existing assets. Only authentication/Next routing, persistence and providers are replaced. A local HTTP server and Playwright off-origin blocking prevent external calls. This is styled component/application-shell verification, not live account/provider verification. Initial baseline captures remain under before/; initial redesign captures under after/; the intermediate visual pass under polished/. The current reference-led captures are under reference/. The [current screenshot review](../deliverables/setup-ui/reference-review.html) includes viewport and full-page captures for all requested modes and sizes. Captures are at fresh Chromium 100% zoom, device scale factor 1, with visualViewport scale and CSS zoom assertions. The actual Navbar, account menu and stage sidebar are rendered; authentication, Next navigation and persistence are fixtures.

Initial before/after captures are retained for history; the reference-led screenshots linked above are the current design.

| State | Before | Initial redesign |
|---|---|---|
| Default Setup | [Before](../deliverables/setup-ui/before/default.png) | [After](../deliverables/setup-ui/after/default.png) |
| Advanced expanded | [Before](../deliverables/setup-ui/before/advanced.png) | [After](../deliverables/setup-ui/after/advanced.png) |
| Existing-script input mode | [Before](../deliverables/setup-ui/before/script.png) | [After](../deliverables/setup-ui/after/script.png) |
| Custom character mode | [Before](../deliverables/setup-ui/before/custom.png) | [After](../deliverables/setup-ui/after/custom.png) |
| Trained library mode | [Before](../deliverables/setup-ui/before/trained.png) | [After](../deliverables/setup-ui/after/trained.png) |
| Completed-project editing | [Before](../deliverables/setup-ui/before/existing.png) | [After](../deliverables/setup-ui/after/existing.png) |
| Narrow layout | [Before](../deliverables/setup-ui/before/narrow.png) | [After](../deliverables/setup-ui/after/narrow.png) |

The synthetic completed fixture contains ten approved storyboard records and ten independent video takes, protected Alex/reference metadata and historical custom style/genre/tone/count values. Hydration sends no save. Save/continue preserves scenes, boards and references, omits an absent untouched setting and makes no script-generation request. Rebuild cancellation sends no write. No real Final Deadline record or media is used. Library ready/unavailable entries are synthetic contract fixtures; the real empty registry is not populated or represented as ready.

Browser coverage: every preset style/genre/tone plus custom drafts; both story modes and >40-character script boundary; optional duration at blank/1/180 and invalid 0/181; creative preferences/location/assistance and collapse retention; every custom character field, blank/duplicate names, addition/removal, capacity 12 and protected cast; empty/ready/unavailable/duplicate library entries and reload after failure; Ask Omni confirmation/proposal/accept, inspiration and cast detection confirmation; creation confirmation/pending prevention; save failure/draft retention; explicit English recovery; keyboard focus and native accordion keys. New and completed workspaces fit 1280×720, 1366×768, 1920×1080 and 390×844 without horizontal overflow, including expanded preferences on narrow screens. The sidebar repositions above the form on narrow screens, account menus remain usable, and leaving Setup restores the original shell. Captured enabled text is checked against AA solid-background contrast thresholds; this is not a full WCAG or assistive-technology certification.

Passed: 100/100 combined offline suites; original Setup composer browser regression; the new nine-group styled Setup browser suite; auth, Stage 2 workspace, storyboard, shot-video and redesigned-editor browser regressions; TypeScript. The initial refinement build passed. Current reference-led build and final regression status are recorded in the closing verification entry below. Providers/storage are mocked throughout; no new inference-quality claims are made.

## Changed files

- `components/film/setup-step.tsx`: reference-led presentation, guidance, bottom action, duration suggestions and preserved controls.
- `app/public.css`: Stage 1 conditional shell/theme, sidebar and responsive rules; non-Setup selectors unchanged.
- `components/film/stage-navigation.tsx`: extracted existing stage navigation with an opt-in sidebar presentation.
- `screens/FilmStudioScreen.tsx`: use shared stage navigation; opt in only for Setup; existing handlers untouched.
- `tests/setup-composer-browser.cjs`: locate Advanced Settings under its new name; preserve assertions.
- `tests/setup-refinement-browser.cjs`: isolated styled interaction, compatibility, responsive and screenshot checks.
- `docs/SETUP_UI_REFINEMENT.md`: full inventory, evidence and limitations.
- `docs/PROJECT_HANDOVER.md`: current branch/package status and verification pointer.

No identified Setup feature from either partner was removed: the inventory, original handler/source comparison, workflow regressions and browser checks support this conclusion within the tested scope. Protected provider/backend/training paths remain unchanged.

## Limitations and manual review

The owner subsequently supplied the preferred design image, which supersedes the initial written-only visual direction. The implementation follows its hierarchy and layout while retaining the additional supported inputs; it does not copy unsupported controls. The production trained registry remains empty and reports that honestly. Live AI responses, production persistence/concurrency and screen-reader behavior require separate acceptance; they were not exercised. Main styles/genre are now always visible, so the narrow page can be longer than the old collapsed form; secondary settings remain collapsed, the four preset previews become two columns on narrow screens, and the brief remains available. No defaults were added to overwrite historical data. Existing cast-mode initialization still derives from saved Setup characters, with no new persisted mode field.

Run the isolated acceptance suite without credentials or production data:

```powershell
Set-Location 'D:\project\Omni-Narrative-Engine'
node tests/setup-refinement-browser.cjs
```

For owner inspection of the newly built application (web only; run manually when ready):

```powershell
Set-Location 'D:\project\Omni-Narrative-Engine'
$env:NEXT_DIST_DIR = '.scratch-local/setup-ui-reference-build'
node scripts/run-studio.cjs start --web-only --port 3000
```

Open `http://localhost:3000/auth`, then an existing story's Setup stage. Web-only avoids starting this launcher’s worker, but is not a provider firewall. Inspect without Save/Build/Rebuild/Ask Omni unless the corresponding database write or paid request is intended. Use the isolated suite for safe interactive mutations. No application restart, commit or push is performed by this package.

## Final reference-led verification (8 December 2026)

Passed on the current uncommitted feature/setup-ui tree: 100/100 combined offline suites; seven browser scripts (Setup refinement, original composer, auth, Stage 2 workspace, storyboard, shot-video, redesigned editor); TypeScript; isolated one-CPU production build; Git diff validation. Build output is .scratch-local/setup-ui-reference-build. The original tsconfig was restored byte-for-byte after Next added its generated include. No application restart occurred.

The source comparison confirms all 41 pre-existing event bindings remain unchanged; the 42nd binding is the duration convenience button. Setup state and save logic are unchanged. Private environment, independent bearer-token and partner rollback files match the prior hashes. No provider/backend/schema or model files changed.

47 inspected/captured screenshots are retained in deliverables/setup-ui/reference: each of the six requested states has viewport and full-page images at all three desktop sizes, plus standard captures and responsive checks. The visual review index is deliverables/setup-ui/reference-review.html. Comparison against the supplied reference confirms its sidebar/header, heading, main/right-panel hierarchy, full-width advanced panel, bottom action and dark-green/lime palette are implemented. Extra supported Setup inputs remain visible or expandable, so the page is intentionally taller than the reference mockup. Owner visual acceptance remains pending.

Machine-readable evidence: [reference-verification.json](../deliverables/setup-ui/reference-verification.json). Auth, persistence and providers are isolated fixtures; no live service quality or full WCAG certification is claimed. No paid inference, production mutation, model download, deployment, commit, push or branch change occurred.


## Responsive proportion correction (8 December 2026)

This package changes Stage 1 CSS and browser fixtures only. The Setup component is byte-for-byte equal to the pre-correction snapshot, preserving all 41 original event bindings plus the existing duration-preset binding. No state, validation, generation, contracts, styles/options or character modes changed.

The signed-in Chrome tab was observed at 33% zoom and reset to 100%. Live DOM inspector access was unavailable; computed dimensions below were measured in Chromium using the actual Navbar, FilmStudioScreen and components with the production stylesheets and compiled Tailwind. Authentication, persistence and providers are mocked there. This is not a live production-data acceptance test.

Root cause: the workspace explicitly removed its maximum width, using the full viewport minus a 196px rail. The main grid track grew without a bound while the guidance stayed fixed. Preview height followed card width through a 16:10 ratio without a height cap. Normal 30px heading and 14?16px text looked tiny beside those growing images, compounded by 33% browser zoom. The primary action was ordinary flow after the long form. No inherited transform or CSS zoom was found in the rendered measurements.

| CSS viewport | Main before ? after | Guidance after | Preview height before ? after |
|---|---|---|---|
| 1280?720 | 689 ? 676px | 300px | 101 ? 99px |
| 1366?768 | 770 ? 762px | 300px | 113 ? 112px |
| 1920?1080 | 1262 ? 916px | 300px | 190 ? 136px |
| 2560?1440 | 1902 ? 916px | 300px | 290 ? 136px |
| 3440?1440 | 2782 ? 916px | 300px | 428 ? 136px |

The shell is capped at 1520px, centered on wide screens, with a 232px navigation rail, 300px guidance and a bounded flexible main track. Preview images preserve their aspect ratio and cover presentation, with a 140px ceiling. Textareas have a 360px resizing ceiling. Existing readable typography remains: 30px heading, 19px section headings, 14?16px body/controls and 12?13px secondary labels. No global scaling or transforms.

Below 1200px the stage navigation moves above the form. Guidance stacks below the main controls below 901px, with a two-column guidance/brief arrangement on tablet. Mobile retains a single column. A single bottom action region reserves 144px (160px mobile); the form has its own scroll viewport ending exactly above it. This replaces the former flow-only footer and prevents form controls being covered. All form sections, including expanded Advanced Settings, remain scrollable and keyboard reachable. The existing header remains unchanged in behavior.

Actual viewport screenshots at DPR 1 and zoom 100% cover all five requested desktop sizes, 1024?768, 768?1024 and 390?844. Default and scrolled style-section views are retained for each, plus Advanced Settings, script, custom cast, trained-library and historical-project modes at three desktop sizes. Capture names ending in -full are legacy filenames; this package uses an internal scroll viewport, so they do not represent the entire form. Use the explicit layout/styles viewport images in [proportions-review.html](../deliverables/setup-ui/proportions-review.html). Screenshots were visually inspected against the supplied reference for balanced rails, bounded thumbnails, readable controls and the centered action. Extra preserved form controls require scrolling; the mockup is not treated as a requirement to squeeze every field onto one screen. Owner acceptance remains pending.

The original component-only composer fixture now includes the real workspace scroll container; otherwise its bare body incorrectly placed the fixed action over a non-scrolling form. No forced clicks or application workarounds were added.

Verification for this correction: 100/100 combined offline suites; Setup refinement browser (nine functional groups plus eight viewport dimension audits); Setup composer browser; authentication, production-layout and editor-redesign browser suites; TypeScript (noEmit, incremental false); one-CPU production build; git diff validation. All passed. Browser providers/auth/storage are fixtures. No paid inference or production data writes. Build warnings were limited to webpack cache serialization performance; Next's temporary generated-type include was restored to the original tsconfig after build.

Current build directory: .scratch-local/setup-ui-proportions-build. BUILD_ID: iO7NS79Rel5TBA8cBGhWd. The existing running server was not restarted and still serves the earlier build. In its terminal press Ctrl+C, then use:

```powershell
Set-Location 'D:\project\Omni-Narrative-Engine'
$env:NEXT_DIST_DIR = '.scratch-local/setup-ui-proportions-build'
Get-Content "$env:NEXT_DIST_DIR/BUILD_ID"
node scripts/run-studio.cjs start --web-only --port 3000
```

Use Ctrl+0 to keep website zoom at 100%, then Ctrl+Shift+R. The --web-only flag keeps the worker stopped. No environment files, provider configuration, stored projects/media, checkpoints, branches or commits were changed by this correction. Environment/rollback files match the prior private hashes. Source remains uncommitted on feature/setup-ui at base 747051594824fd24f4c0c52cca2fe170ca1093de. Live authenticated acceptance of the new build awaits the owner's manual restart; fixture screenshots do not prove live provider or production persistence behavior.
