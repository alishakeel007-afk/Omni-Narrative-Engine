# FLUX storyboard adherence review — 7 December 2026

Integration addendum: [FED1418_INTEGRATION_REVIEW.md](FED1418_INTEGRATION_REVIEW.md)
documents the current adapter's explicit zero-based Cloudflare mapping and
partner composition/identity binding. The historical findings below remain
historical evidence. Current strict fresh A/B verification requires ten requests;
older A outputs are qualitative baselines after the binding prose change.

The confirmed application defect is lost physical-setting context. Final Deadline's saved visual bible called its environment “Cinematic realism,” and recipe 6 preferred that value over the actual university laboratory in `world`. This contributed to missing location instructions. It does not explain every failure: submitted prompts explicitly requested shoulder views, seated characters, keyboard details and flannel clothing that the images failed to depict. Reference-conditioned composition influence is plausible and supported by the earlier Alex diagnostic, but is not established as the sole cause.

This package changes local source and prepares offline verification. It does not generate images, modify saved projects or approved assets, change references, contact Modal, or establish improved visual quality. The existing poor images remain unchanged.

## Evidence and exact request path

Evidence is the previously collected read-only Final Deadline snapshot (revision 74), ten immutable image-job snapshots, ten published boards, approved Leo/Maya reference copies and original-resolution media under `deliverables/final-deadline-review`. The [contact sheet](../deliverables/final-deadline-review/storyboard-contact-sheet.jpg) and [earlier media report](../deliverables/final-deadline-review/REPORT.txt) remain available.

`prepareFluxShot` owner-loads the saved scene/shot, builds the prompt, selects only shot-visible locked character references, validates their availability and derives shot variation. `scene-jobs` validates the expected workspace revision and freezes the request, provenance and requirements. The worker rechecks requirements/fingerprint and submits the frozen request through `startCloudflareImage`. No second LLM rewrites it. Changed requirements prevent submission. Storage recovery verifies a matching spool/request and does not infer again. No accidental stale-prompt reuse was found in these ten jobs.

The adapter appends a zero-based image-to-name mapping. Thus the frontend/body prompt alone is not the final submitted text. The new shared read-only `prepareCloudflareImageRequest` produces the exact multipart body used by actual submission. Its extraction preserves existing suffix, preprocessing, seed and fields. Future submission logs add final prompt character count, SHA-256 and seed, without full prompt, images or credentials.

Running `node scripts/audit-flux-storyboards.cjs` uses cached files and mocked owner-scoped reference reads only. It performs no HTTP, database access or inference. It reproduced all ten saved body prompts from their frozen plans and matched all ten reconstructed final multipart prompts against their published board prompts. All ten historical approvals still validate. Historical final prompts are 807–1,402 characters. No truncation/overwriting was found; a mocked long-tail request also proves the adapter preserves its full input. The unrelated legacy `boundImagePrompt` helper is not called on this shot path.

Complete original and proposed prompts, seeds, reference hashes and dimensions are in [request-audit.json](../deliverables/flux-storyboard-adherence/request-audit.json). These are source-verified reconstructions, **not historical HTTP packet captures**. Historical raw multipart/image bytes were not retained. Cached approved reference copies reconstruct the expected bytes, but cannot prove the exact bytes present at the historical instant.

Reference details:

- Actual model: `@cf/black-forest-labs/flux-2-klein-4b`.
- Existing approved references: Leo and Maya, each 1024×576, frontal upper-body images on gray backgrounds. One reference each; originals are preserved.
- Adapter rotates for orientation, fits inside 511×511 without enlarging and encodes PNG. Both cached references become **511×287**. It does not crop, mask or remove backgrounds. Pose, clothing and background pixels therefore remain conditioning inputs.
- Multi-character shots 1.2 and 5.2 submit Maya/Leo or Leo/Maya according to their saved shot cast order; the suffix resolves each reference ID to its correct name even though the identity array follows global character order. No swap was found.
- Object shot 5.1 submits no reference image fields. Other shots submit one or two. The actual multipart boundary is left to `FormData`.
- Fields are `input_image_0` (and `_1` where applicable), `prompt`, `width=1024`, `height=576`, `seed`. No steps, negative prompt, reference strength or identity-only parameter is supplied.

Cloudflare documents up to four image inputs, each side below 512 pixels, seed, dimensions and optional global guidance; Klein uses four fixed inference steps. It documents no independent identity/composition weights or identity-only binding. Guidance is supported but currently unset and unchanged. Multi-reference inputs do not guarantee separate semantic roles. See [official model page](https://developers.cloudflare.com/workers-ai/models/flux-2-klein-4b/) and [official detailed input announcement](https://developers.cloudflare.com/changelog/post/2026-01-15-flux-2-klein-4b-workers-ai/). Prompt instructions asking for identity-only use are instructions to the model, not an API enforcement mechanism.

## Every Final Deadline storyboard

All observations below are qualitative human visual assessment, not calibrated face similarity or prompt scores. “Resembles” is not identity verification. A = confirmed application context defect; M = observed model nonadherence to an explicit submitted instruction; U = uncertain attribution/underspecified opening. A model nonadherence observation does not prove which conditioning component caused it. Lab omission (A) is shared by all ten historical requests, although some shot-local phrases still hint at desks/server stacks.

| Shot | Prompt adherence | Background accuracy | Character identity | Wardrobe | Visible count | Posture/action | Props | Camera | Environment continuity | LTX opening suitability / cause |
|---|---|---|---|---|---|---|---|---|---|---|
| 1.1 | Partial typing setup | Server aisle rather than cluttered computer lab | Leo resembles reference | Gray hoodie/black shirt plausible | One as requested | Hands above/on keyboard; hunch weak; seated not provable and not explicit in original start | Keyboard present; workstation layout weak | Frontal rather than tight face/hands emphasis | Server setting not carried across shots | Partial; inspect hand geometry. A + M framing; U seating |
| 1.2 | Fails interaction | Gray portrait background | Maya resembles reference; Leo missing | Leather jacket replaces requested flannel | One instead of two | Standing frontal rather than seated facing teammate | Desk/mouse absent | Missing over-Leo-shoulder view | No shared lab | Unsuitable for planned mouse slam/eyeline. A + M cast/wardrobe/pose/camera |
| 2.1 | Partial red-screen reaction | Generic dark set; red monitor present | Leo resembles reference | Hoodie plausible | One as requested | Standing waist-up; expression partial | Monitor present; desk weak | Waist-up instead of tight headshot | No established shared workstation | Poor framing for intended tight reaction. A + M camera |
| 2.2 | Partial gesture | Gray portrait background | Maya resembles reference | Flannel/white top plausible | One as requested | Hands clutching hair present; seated/lean-forward status uncertain | No workstation | Frontal waist-up emphasis | Lab absent | Gesture usable only conditionally; intended workspace missing. A + U pose/background cause |
| 3.1 | Fails hand-detail intent | Gray backdrop | Leo resembles reference; face unnecessary for this crop | Hoodie plausible | One face plus unexplained arm; not proof of a second full person | Keyboard contact partial; unexplained limb | Keyboard present | Upper-body portrait replaces tight hands detail | Lab absent | Unsuitable for planned insert. A + M framing/anatomy |
| 3.2 | Fails mouse interaction/profile | Character appears inside/in front of blue monitor frame | Maya resembles reference | Flannel plausible | One as requested | Frontal standing; no mouse manipulation | Mouse and desk absent; monitor framing misplaced | Profile/interaction view absent | Lab absent | Unsuitable for intended mouse work. A + M pose/props/camera |
| 4.1 | Partial green mood only | Giant garbled text and blurred seated background figures | Maya resembles reference | Flannel plausible | One foreground subject plus unrequested background figures | Frontal portrait rather than tight progress observation | No meaningful progress bar | Waist-up rather than tight face/monitor | New unrelated crowded environment | Unsuitable for progress beat. A + M camera/extras/UI |
| 4.2 | Fails workstation opening | Outdoor/narrow alley | Leo resembles reference | Hoodie plausible | One as requested | Standing without screen to watch | Monitor absent | Portrait instead of intended screen observation | Explicit break from laboratory | Unsuitable. A + M missing screen; reference leakage vs invented alley cause U |
| 5.1 | Partial object-only shot | Monitor housing/wall, lab not established | Not applicable | Not applicable | Zero, correct | Static monitor present | Monitor present, small V on black screen | Housing/wall visible; does not fill frame | Lab unestablished | Conditional object opening only. A + M loose crop + U screen content: saved opening never requests success message |
| 5.2 | Fails seated release beat | Gray studio background | Both resemble references | Hoodie and flannel plausible | Two, correct | Both standing; no leaning back at desks | Chairs/desks absent | Two frontal portraits rather than wide lab view | No shared lab | Unsuitable for planned seated relief. A + M pose/props/camera |

Do not score 5.1 as failure to render “Submission Complete” in the opening image: that text belongs to later action and is absent from the saved starting-frame instruction. Readable UI remains a separate generation limitation. Do not label 2.2 definitely standing from an ambiguous crop. Identity confidence here is visual only; no embedding evaluator, numerical identity score, automatic rejection or regeneration was used.

## Smallest source correction

New plans and the existing explicit recipe-upgrade action now use `film-bible-8`. Saved recipes 1–7 retain their prompt/fingerprint behavior; nothing auto-upgrades existing projects. This extends the existing versioned recipe infrastructure rather than replacing the planner.

`lib/film/storyboard-frame.ts` resolves physical setting from shot override, scene location, valid visual-bible environment, creative-brief setting, then world. A value equal to visual treatment is not a location. Missing setting remains explicitly unspecified; the helper does not invent a lab or infer location from reference pixels. It never falls back to the whole scene narrative. Physical setting, props, lighting, time, atmosphere, style and continuity are separate prompt fields. Existing mixed prose in `world` is retained rather than heuristically stripped of lighting words.

The image prompt orders location → exact shot cast → identity/shot-resolved wardrobe → opening pose/action → props → spatial relationships → camera → lighting/atmosphere → style → continuity. It includes only the opening instant, not subsequent action/dialogue. Explicit wardrobe continues through the existing shot/scene/prior/default resolution; identity prose does not direct pose or framing. Final Deadline identity descriptions contain physical traits, not a standing-pose instruction. Some plans remain ambiguous, notably 1.1's unstated seating, so a better hierarchy cannot guarantee an unexpressed detail.

Scene `background` is documented as extras/crowds/other people, not room layout. Recipe 8 does not import it wholesale into every shot. A nonblocking editor warning explains that intended background people must be explicit in the shot opening/composition; physical continuity belongs in location/bible/props. Shared relevant props, lighting and time persist at the same location. A changed shot-location override does not import old scene props/lighting/time. Explicit shot composition and continuity remain authoritative authored facts; contradictory user-authored text still needs review. No semantic parser or perfect spatial continuity is claimed.

The video prompt body for recipe 8 is unchanged from recipe 7 for the same inputs. No LTX endpoint, parameter, audio behavior or partner integration changed. Reference selection, approved original pixels, provider model, dimensions, seed derivation, approvals, take history, queue idempotency and recovery are preserved. Owner authorization is still required for creative regeneration.

## Controlled verification prepared, not executed

[controlled-comparisons.json](../deliverables/flux-storyboard-adherence/controlled-comparisons.json) and the adjacent `experiment-*.prompt.txt` files contain exact A/B prompts, shared seeds, selected reference filenames/hashes, dimensions and acceptance criteria. All are local unsaved fixtures. A uses recipe 6; B uses recipe 8. Both retain the original full references and all applicable request parameters. This tests the prompt package, not an isolated crop or guidance change.

| Case | Source | Shared fixture change | A baseline | Observable acceptance |
|---|---|---|---|---|
| Seated laboratory typing | 1.1 | Explicit seated opening applied to **both** arms | Fresh A needed; old image contextual only | Seated/hunched, hands poised over keyboard, correct Leo/hoodie, lab, medium close-up |
| Different action, same lab | 2.1 | None | Existing A available | Same lab, red monitor reaction, tight headshot, Leo/hoodie, no extras |
| Multiple characters interacting | 1.2 | None | Existing A available | Maya seated, over Leo shoulder, both identities, flannel, desk/eyeline |
| Same character, new location | 4.2 | University-office override applied to **both** arms | Fresh A needed | Office/workstation, watches screen, shoulder-level view, Leo/hoodie, no alley |
| Object only | 5.1 | None | Existing A available | Monitor fills frame, no people or image references, stable geometry, compatible lab |

Every future inference requires separate explicit owner authorization. The minimal plan requires **seven requests**: five B outputs plus fresh A for seated-lab and office fixtures. Three existing A images can be reused as qualitative baselines, with unretained historical image bytes/provider timing as limitations. Strict fresh A/B pairing requires **ten** requests. No requests are currently authorized or queued, and no execution script was added. Do not silently add crop/guidance arms, retry or publish comparison outputs.

Evaluate each output for facial identity, hairstyle, shot wardrobe, visible cast, posture, hand/prop contact, camera, actual room details/continuity and LTX opening usability. Record uncertain/occluded evidence as unavailable rather than failure; visual review must remain distinct from any later calibrated quantitative identity evaluation.

## Conditioning recommendation and limits

Retain approved full references while the owner reviews real comparison evidence. The earlier authorized Alex A/B/C comparison is already available in `deliverables/character-pose-investigation`: the head crop preserved plausible identity/clothing but did not solve keyboard contact or frontal composition; text-only improved seated interaction while losing identity consistency. It supports a conditioning contribution, not automatic adoption of crops or text-only production. No new inference occurred here.

After authorization, evaluate the corrected environment-first prompt before considering a separate crop/composition-reference experiment. Cloudflare supports multiple references, but offers no documented hard separation of identity and composition weights. Full pixel backgrounds may leak; a crop reduces those pixels but cannot guarantee pose independence. This package makes no model-wide visual-quality or spatial-consistency claim.

## Verification

Passed: offline audit of all ten frozen requests/published prompts/current historical approvals; new mocked FLUX hierarchy/multipart/long-prompt/cast-order tests; provider-boundary, setting, freshness compatibility, shot-timeline freshness, actual queue/worker integration and Final Deadline regression suites; all Node studio suites; shot-editor browser interactions; TypeScript compilation. Provider tests are mocked. No live image result validates recipe 8 yet. Build and final diff validation are recorded in the handover after completion.

No production database/Storage writes, image generation, remote deployment, Modal/model change, reference replacement, automatic regeneration, branch switch, restart, commit or push occurred.
