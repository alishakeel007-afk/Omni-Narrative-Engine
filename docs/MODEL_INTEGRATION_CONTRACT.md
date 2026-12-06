# Partner model integration contract

Application boundary: `identity-inference-v1`. Status: application adapter and contract tests exist; **no trained partner checkpoint or live evaluation accuracy is verified**. Please return the items below before integration acceptance. Do not send credentials in chat.

## Required delivery

Provide an authenticated HTTPS inference endpoint implementing this contract, or a checkpoint **with** inference/loading code, exact backbone/head architecture, dependency versions, hardware requirements and a proposed service deployment. The app does not load arbitrary checkpoints. Include immutable model version/checksum, preprocessing version, score definition, validation/calibration evidence, recommended thresholds and several approved labelled test cases, including occlusion and multiple people. Partner owns training, detector/crop association and inference; application owner owns reference retrieval, sampled frames, persistence, reports and explicit correction authorization.

## Request

One server-to-server `POST`, `Authorization: Bearer <server secret>`, `Accept: application/json`, `multipart/form-data`. JSON part `metadata` follows [the executable request schema](research/identity-inference-request-v1.schema.json). Binary parts are named by its `part` values, normally `reference_0`, `frame_0` … `frame_2`. There are **no image URLs, database credentials, full video or story prompts**.

Metadata fields: `contractVersion`, unique `requestId`, opaque `characterId`, `shotId`, `takeId`, SHA-256 `referenceFingerprint`, `expectedModelVersion`, `preprocessingVersion`, `references[]`, `candidates[]`. Each image entry contains `assetId`, `part`, `contentType`, `sizeBytes`; candidate frames additionally contain `frameTimeMs`. One reference is currently selected per character; schema permits four. There are at most three candidate frames, sampled near 15%, 50%, 85% of **measured** video length on its frame grid.

Inputs are validated original approved reference bytes and FFmpeg-extracted JPEG frames. Supported decoded JPEG/PNG/WebP: at least 32×32, at most 40 million pixels, 8 MiB each, multipart at most 24 MiB. The app does not assume a 224×224 tensor, crop the largest face or perform model normalization. Agree and version decoding/EXIF/RGB handling, detection, target association, face crop, aspect ratio/resize, tensor normalization/layout, minimum quality, occlusion and aggregation in the service. Do not preprocess twice.

The app sends one request per expected character and shares its sampled frames. Multiple visible people require explicit target association; the service must not arbitrarily score the largest or first detected face. If association cannot be established, return uncertain/unusable evidence.

## Response

Use [the executable response schema](research/identity-inference-response-v1.schema.json), JSON ≤64 KiB. Required fields:

- `contractVersion: "identity-inference-v1"`, matching `requestId`, exact `modelVersion` and `preprocessingVersion`.
- `executionStatus`: `completed`, `uncertain`, `not_applicable` or `unavailable`.
- `score`: null, or `{raw, semantics, range:[min,max], direction, calibrated}`. Only completed inference may contain a score. Values must be finite and inside the declared range; `calibrated` is boolean, not a probability.
- `frames[]`: submitted `assetId`, `usable`, `subjectCount` (integer or null), `targetAssociated`, optional per-frame score/reason. Scores require the aggregate semantics and range. No invented or duplicate frame IDs.
- Optional safe `reason` and integer `durationMs`.

The app applies numerical policy only to **`normalized_similarity_higher_is_better`, range `[0,1]`, direction `higher_is_better`**. Cosine, distance, logit and percentage values are not silently converted. A similarity of 0.65 does **not** mean 65% accuracy. Validate score meaning and calibration with labelled data. Unknown/missing/ambiguous evidence produces uncertainty; authentication, timeout, malformed/version-incompatible responses produce unavailable, never an invented mismatch.

## Policy and configuration

Server configuration: `STUDIO_IDENTITY_MODEL_ENABLED=true`, `STUDIO_IDENTITY_MODEL_URL`, `STUDIO_IDENTITY_MODEL_TOKEN`, `STUDIO_IDENTITY_CONTRACT_VERSION=identity-inference-v1`, `STUDIO_IDENTITY_MODEL_VERSION`, `STUDIO_IDENTITY_PREPROCESSING_VERSION`; optional `STUDIO_IDENTITY_TIMEOUT_MS` (1,000–30,000; default 15,000).

Default face acceptance remains **0.70**, provisional. `STUDIO_FACE_ACCEPTANCE_THRESHOLD=0.60` through `0.65` can be deliberately configured after score review; full allowed range is 0.60–1.00 because the correction suggestion boundary remains 0.60. Invalid settings refuse evaluation before any inference. The policy snapshot/version is stored with new results and participates in caching; old reports are not reinterpreted. No setting was changed in the production environment by this QA package.

HTTPS, public DNS addresses, pinned resolution and TLS hostname verification are enforced. Redirects and private/internal destinations are refused. Loopback HTTP is test/development-only behind explicit configuration. No public client token. There are **no automatic inference retries**. Service request-ID idempotency is recommended; a timeout is not proof inference did not execute. Model/preprocessing changes require new versions.

## Clothing is independent

Do not derive clothing consistency from face similarity. The existing app has a separate optional categorical vision evaluator (`STUDIO_WARDROBE_EVALUATOR=vision`): one `match`, `mismatch` or `uncertain` per recorded character against **shot-specific wardrobe**, with unavailable handled independently. That evaluator can incur provider usage and is not the partner's trained clothing model. It was only mocked in this package.

The current partner HTTP contract is face-only. If your trained delivery includes clothing, provide its input/preprocessing, target-person/garment association, score semantics, response and calibration requirements so a **versioned wardrobe adapter/contract** can be agreed and tested. A trained clothing endpoint has not been integrated; do not claim it is complete. The internal `Evaluator` contract already separates identity and wardrobe requests. No background, prop, camera, action or environmental score should gate generation.

## Acceptance and ownership

Partner: supply real service/checkpoint, preprocessing/association implementation, versions, labelled evidence and calibration. Application owner: configure secrets privately, run contract/security tests, then explicitly authorize an isolated real-model evaluation. Verify single/multiple people, wrong identity, similar clothing, wardrobe transitions, blur, missing faces and unavailable service. Review raw inference separately from policy outcomes. Persist results without changing takes or edits. Creative regeneration always needs explicit user authorization; automatic creative regeneration remains zero.

Existing tests: `identity-model-adapter`, `identity-evaluation-integration`, `evaluation-frames-real`, `evaluation-persistence`, `shot-evaluation`, `quality-report`. Their synthetic/mock scores are test fixtures, not trained-model performance. See [integration details](research/IDENTITY_MODEL_INTEGRATION.md) and [final acceptance](FINAL_ACCEPTANCE_REPORT.md).
