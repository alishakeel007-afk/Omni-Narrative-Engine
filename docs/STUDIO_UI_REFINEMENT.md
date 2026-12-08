# Professional studio refinement

Local uncommitted work on feature/setup-ui; existing Setup work preserved. The corrected Setup shell is the presentation foundation. No paid inference, production writes, downloads, deployments, provider/secret changes, restart, commit or push.

## Before/after capability inventory

The complete pre-edit AST inventory (every input opening, event binding and action/fetch call) and source snapshots are retained locally in deliverables/studio-refinement/functionality-before.json and before/. This table maps those controls to their presentation; existing schemas, limits, callbacks, dirty/revision guards and provider confirmations remain authoritative.

| Stage | Preserved functionality | Location after refinement |
|---|---|---|
| Story & Cast | Title/synopsis, original idea/script, workflow save, unsaved recovery, preparation repair suggestions | Overview and Edit Story panel; source-script disclosure |
| Story & Cast | Quick/deep optional reviews, findings, recommendations, apply/revision safeguards | Story Review tab/context |
| Story & Cast | Saved reference portraits/status, all identity/story/authored fields, wardrobe, temporary appearance, motivation/relationships, voice information | Cast cards opening existing character editor; Identity / Their story / References tabs |
| Story & Cast | Generate/upload/select/remove reference, provenance, locks, portrait acceptance/recovery, add with/without photo, batch preparation, capacity/deletion/stale guards | Existing character/reference controls and batch disclosure |
| Story & Cast | Ordered scenes, add/remove/move/undo, visual action, cast, offscreen speakers, dialogue add/edit/remove, legacy beats, duration | Scene outline and Scenes & Shots contextual workspace |
| Story & Cast | Plan missing shots/per scene, shot add/edit/move/remove, dialogue assignment, opening frame, cast, wardrobe, location/continuity, duration and cinematic direction | Expandable outline previews; existing PlannedShotsEditor for edits |
| Story & Cast | Assisted/manual direction, film visual bible, camera/framing/movement, environment/light/background/props/time, performance/wardrobe/expression, ambience/music/sound, Ask Omni | Optional Advanced Directing tab; preserved category panels |
| Story & Cast | State-dependent Review Characters / Plan Shots / Complete Missing Shot Plans / Open Production | One existing bottom action region, without bypassing guards |
| Produce | Live/last-known/unavailable status, readiness, counts, active/failed/attention jobs, polling/recovery and duplicate guards | Overview metrics and on-demand activity/details |
| Produce | Scene/shot narrative order, missing plans, individual/batch storyboards, approvals/revocation/version history, references/prompts, stale/failed/uncertain outputs | Existing storyboard gallery and contextual shot inspector |
| Produce | Approved-image-only videos, individual/batch, native audio, take history/selection/preview, duration, new-take confirmations, advisory evaluation and representative evidence | Videos / Review views and contextual inspector |
| Produce | Non-destructive assembly, append shot/scene, existing-timeline preservation, legacy scene workflow | Existing assembly action and historical controls |
| Edit & Export | Two-buffer playback, seeking, source ranges, direct fractional trim, split/remove/reorder, undo/redo, timeline zoom/playhead, Restore Story Order | Existing playback/timeline engine in shared shell |
| Edit & Export | Precise ranges, reset trim, source relink, native audio settings, captions and manual editing, missing/stale protection | Contextual clip controls; no original media replacement |
| Edit & Export | Whole-film subtitle preference using planned dialogue; trim/split/order/manual caption preservation | Film-level subtitle control; manual editor remains optional |
| Edit & Export | Durable FFmpeg MP4 export, actual blockers/status, idempotency, uncertain-job recovery, downloads/history | Simplified export dialog with contextual review |

## Verification

Stage-by-stage and final build evidence is recorded below. Fixture screenshots are actual styled components with isolated auth/storage/providers; they do not establish live generation quality.

## Implemented presentation

All four stages use the existing StageNavigation contract in its sidebar presentation, the 1520px centered shell and 232px desktop rail. Tablet navigation moves above the workspace; content scrolls within the bounded main surface. Setup retains its current form and handlers. Stages 2-4 share the same dark surfaces, lime actions, readable controls and focus treatment. Legacy top navigation remains supported by the reusable component.

Story & Cast now has an actual-state summary and preparation sidebar, saved-reference cast cards and expandable narrative-order shot outlines. Cards select the corresponding existing editor without remounting drafts. Selection is applied only after the unsaved-navigation guard succeeds, including repeated selection of the same card after another character was inspected. Optional review and directing remain contextual tabs; all existing detailed forms, references, locks, AI/manual controls and legacy scene cuts remain. The original state-dependent bottom action retains its prerequisites.

Produce retains its existing galleries, scene scope, multi-scene/batch controls, shot inspector, version/take selectors, approval/revocation, quality evidence, recovery, polling and assembly. It has compact real-state metrics, bounded preview cards with actual shot descriptions, a larger image inspection dialog and the shared palette. Duration labels say planned where the underlying value is the intended shot duration; provider-request and actual durations remain available in the existing controls. Attention counts are explicitly shot-job counts, not fabricated unique-shot progress. No job or generation behavior changed.

Edit & Export keeps TimelinePlayback source byte-for-byte unchanged: two persistent buffers, held transition frames, native audio ownership and bounded decoder count. Media library and precise clip controls are native expandable panels; direct trim handles, playback/seeking, timeline zoom, undo/redo, split/remove/reorder and Restore Story Order remain. Per-clip planned/manual caption tools moved into Clip controls. A scoped override reconciles the old editor's !important maximum width with the shared shell; it does not scale the UI.

## Targeted supporting editor logic

The optional saved JSON field filmSubtitles accepts with/without through a revision-checked clipEdit intent. Undefined retains historical saved captions and historical export signatures exactly. No migration or provider parameter was added. New films without captions show Without subtitles; historical manual captions remain in place until an explicit choice. Preference save failures remain visible within the dialog and retain the previous state.

With subtitles derives estimated planned-dialogue overlays across the final timeline using the existing plannedCaptionCues/plannedCaptionOverlays functions. Timing is relative to the source, intersects each fractional trim/split range, follows actual clip order and omits removed footage. Existing manual captions take priority for their entire clip. Without subtitles derives an empty overlay list for preview/export while keeping all saved caption text/timing intact. No transcription service, speech model or invented measured timestamp is used. More than eight planned lines, missing assigned lines or missing source information produce actionable issues. Legacy scene clips use their saved dialogue. Preview and FFmpeg payload use the same preparation function.

The preference and derived subtitle content participate in export freshness only when explicitly selected. Historical undefined-mode signatures are unchanged. The existing immutable export snapshot, authentication, concurrency checks, request IDs, asset verification, uncertain-submission guard and durable renderer are preserved. The render POST contract and provider payload schema are unchanged: subtitles use its existing texts field. Native audio and intentional saved levels remain. Ready to export is no longer shown for source/validation blockers or uncertain jobs.

A deliberate valid changed trim records its reviewed source range. No-op trims do not approve unresolved ranges; stale/missing sources remain blocked. Splits of a reviewed parent preserve review provenance for the two resulting subsets. Undo/redo retain the corresponding range history. Untouched longer sources requiring review remain blocked and are consolidated in one film-level review. Dialogue/native audio trimming is explicitly disclosed; users must listen to their chosen ranges. The film-level review does not bypass freshness or missing-media validation.

## Preservation evidence

The before/after AST binding counts are recorded in deliverables/studio-refinement/binding-audit.json. Screen callbacks: 37 -> 37; character editor: 39 -> 39; Generate: 25 -> 25; storyboard inspector: 29 -> 29 (source unchanged); batch gallery: 31 -> 31. Script adds three overview navigation bindings; editor adds film review/subtitle interactions. Original range-review capability is provided by the consolidated revision-safe film review; the old per-clip API remains supported for compatibility. Setup source and the playback engine are unchanged in this package. Every supported value and API action in the pre-edit inventory remains available, except presentation labels and the explicitly requested range-review simplification.

The existing environment/rollback configuration, separate Distilled and per-character Dev/LoRA routing, trained artifacts, queue/auth/evaluation logic, approvals, historical media and project data were not modified. The pre-existing uncommitted tsconfig changes are preserved byte-for-byte when Next temporarily adds generated-type paths during the build.

## Visual and manual acceptance

Open deliverables/studio-refinement/review.html for side-by-side before/after viewport images at 1280x720, 1366x768, 1920x1080, 2560x1440, 1024x768, 768x1024 and 390x844; contextual story/cast/shot/directing/production/clip/export panels; and actual synthetic MP4s. The Setup acceptance gallery is linked there. The snapshots use real styled application components and fixture services. They include completed and empty workspaces. No horizontal document overflow is allowed; timeline/library scrolling is internal. Images were inspected and refinements applied to selected-state contrast, inherited light surfaces, preview proportions and the editor width limit. This is not full WCAG certification.

Manual acceptance after starting the new build: review an existing project, visit all four stages, open optional/directing/character/shot controls, inspect approved media without regenerating, test editor changes on a disposable local fixture if desired, and inspect export preference/review states. Generating or exporting through a live provider requires separate owner approval. The app was not restarted by the agent. No live provider quality or live production persistence is certified by the fixture tests.

## Final verification (8 December 2026)

Passed: 103/103 combined offline suites (including subtitle preference/auth/revision, render snapshot/idempotency, FLUX reference/environment and historical freshness tests); 30/30 project/API cases; 27 CPU worker unit tests; Setup composer/refinement browser; character-details, reference, dialogue, shot editing and directing checks; production gallery, batch, storyboard, video, return and polling checks; editor, shot timeline, normal/delayed/unavailable-media continuous playback, auth recovery and styled four-stage browser checks; TypeScript; one-CPU production build; Git diff and new-file whitespace validation.

Styled viewport coverage: 1280x720, 1366x768, 1920x1080, 2560x1440, 1024x768, 768x1024 and 390x844 for Stages 2-4. Setup additionally retains its 3440x1440 audit. All use DPR 1 and zoom 100%, with no horizontal page overflow. Context captures include actual editing controls, large image inspection, source-range review and subtitle export. Images were inspected; remaining acceptance is the owner's judgement of the new build with their project.

Real local media: both eight-second whole-film subtitle exports passed 1024x576, 24 FPS, timed pixel comparisons and identical audible native PCM. The existing five-clip 34.5-second export also passed frame order, native tones, fractional ranges, captions and explicit invalid-range rejection. Files, payloads, ffprobe JSON and logs are under deliverables/studio-refinement; the mixed-film evidence is under deliverables/final-qa. These were local CPU synthetic exports with download stubs, not provider inference.

Current production artifact: .scratch-local/studio-ui-complete-build. BUILD_ID: gFFPNso4TPjX_RjzdFltf. Existing server was not stopped or restarted. In its terminal stop it manually with Ctrl+C, then run:

```powershell
Set-Location 'D:\project\Omni-Narrative-Engine'
$env:NEXT_DIST_DIR = '.scratch-local/studio-ui-complete-build'
Get-Content "$env:NEXT_DIST_DIR/BUILD_ID"
node scripts/run-studio.cjs start --web-only --port 3000
```

Use Ctrl+0 and Ctrl+Shift+R in the browser. The web-only flag keeps the worker stopped. No migration, deployment, new inference, model download, production data/media mutation, commit, push, merge or branch deletion occurred. Private environment/rollback hashes and the pre-build tsconfig bytes are unchanged. Source remains uncommitted on feature/setup-ui at base 747051594824fd24f4c0c52cca2fe170ca1093de.

Limitations: planned subtitles estimate timing from assigned dialogue, not actual speech. Existing manual captions take priority for their clip, so partly authored clips may still need manual completion. Silent/unassigned dialogue cannot be transcribed automatically. Native dialogue may be cut by an intentional trim; the film-level review explicitly asks the user to listen. No live provider quality, full WCAG certification or live production-data acceptance is claimed. Trained model availability remains governed by the existing deployment/registry checks.


## Modified-file inventory

Presentation: app/public.css; screens/FilmStudioScreen.tsx; components/film/stage-navigation.tsx, script-step.tsx, character-panel.tsx, generate-step.tsx, film-production-batch.tsx, edit-step.tsx and editor-export.tsx. The existing uncommitted setup-step.tsx is retained unchanged by this package.

Supporting editor contracts: types/studio.ts; lib/film/edit.ts, planned-captions.ts and export-state.ts; app/api/studio/[id]/route.ts (two validated edit intents only). The render route, playback engine, provider adapters, prompts, queue/training/evaluation code and schema are unchanged.

Verification: scripts/test-combined.cjs; tests/film-subtitles.cjs, film-subtitles-route.cjs, film-subtitle-render-route.cjs, film-subtitles-export.py and studio-refinement-browser.cjs; affected existing Setup/editor/export/polling/timeline fixtures and tests. Existing pre-refinement tsconfig.json edits are preserved, not a new configuration package. Full current file list: deliverables/studio-refinement/modified-files.json.

Documentation: this inventory/acceptance record and PROJECT_HANDOVER.md, alongside the retained Setup documentation. Screenshots, test logs, source inventories, export payloads, videos and build outputs are ignored local evidence.
