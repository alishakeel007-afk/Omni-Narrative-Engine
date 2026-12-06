# Character identity model integration

Status: application-side provisional HTTP adapter and test-only mock are implemented. No trained checkpoint, validated preprocessing, calibrated threshold, or live partner service has been verified. This document is an integration proposal for partner agreement, not evidence of model accuracy.

Final QA: the concise partner handoff is [MODEL_INTEGRATION_CONTRACT.md](../MODEL_INTEGRATION_CONTRACT.md). The optional server setting `STUDIO_FACE_ACCEPTANCE_THRESHOLD` accepts a validated 0.60–1.00 decimal (including experimental 0.60–0.65), default unchanged at 0.70. New evaluations snapshot their policy, include its version in cache identity and show the applied similarity threshold in technical details. This does not calibrate scores or change production configuration. The partner HTTP contract remains face-only; a trained wardrobe transport requires an agreed versioned contract. No trained service was invoked in this package.

## Architecture and ownership

An authenticated owner explicitly evaluates a current independent shot take. The existing evaluation service reserves a revision-protected record, checks its cache, extracts up to three representative JPEG frames with FFmpeg/ffprobe, and stores those frames under the evaluation's workspace and evaluation ID. `referenceData` resolves a reference only within the owning workspace. The adapter verifies the take's recorded identity revision and reference IDs, verifies the exact workspace/evaluation frame paths, and checks decoded image format, dimensions and sizes before transmission. The full video, workspace, story text and credentials are never transmitted to the inference service.

For each recorded character with a usable reference, the application makes at most one face-inference request per evaluation; it does not retry automatically. The partner service performs identity inference and subject association. Clothing is assessed separately by the existing optional wardrobe evaluator and is never inferred from the face score. Either evaluator can be unavailable without inventing a mismatch or blocking the other. Technical service errors are returned as safe unavailable results, not raw response bodies. Creative correction remains advisory and requires an explicit user action. Existing takes, storyboards and timeline edits remain untouched.

## Provisional transport and contract

The executable schemas are `lib/film/identity-inference-contract.ts`. Generated Draft 2020-12 JSON Schemas are [request](identity-inference-request-v1.schema.json) and [response](identity-inference-response-v1.schema.json); run `node scripts/export-identity-contract.cjs` after changing the production schemas. Runtime validation additionally enforces unique part names, score/range relationships, and response-to-request frame associations; these cross-field rules are not fully expressed by the generated JSON Schemas.

The application sends one HTTPS `POST` with `Authorization: Bearer <server-secret>`, `Accept: application/json`, and `multipart/form-data`. The `metadata` part is JSON; binary image parts are named `reference_0` and `frame_0` through `frame_2`, matching the metadata. There is currently one reference per character, although the contract permits up to four. No URL is included, and the service does not need database or storage access. Each decoded JPEG, PNG or WebP is at least 32×32 pixels, at most 40 million pixels and 8 MiB; the multipart body is limited to 24 MiB. The application validates actual decoded contents and sends the original image bytes. The response must be JSON, at most 64 KiB. Redirects are rejected. Service request timeout is configurable from 1,000 to 30,000 ms; there are no automatic inference retries.

Illustrative metadata only (the identifier and fingerprint below are synthetic, and binary parts are omitted):

```json
{
  "contractVersion": "identity-inference-v1",
  "requestId": "test-request-1",
  "characterId": "character-1",
  "shotId": "shot-1",
  "takeId": "take-1",
  "referenceFingerprint": "0000000000000000000000000000000000000000000000000000000000000000",
  "expectedModelVersion": "partner-model-v1",
  "preprocessingVersion": "partner-preprocessing-v1",
  "references": [{ "assetId": "ref-1", "part": "reference_0", "contentType": "image/png", "sizeBytes": 1000 }],
  "candidates": [{ "assetId": "frame-1", "part": "frame_0", "contentType": "image/jpeg", "sizeBytes": 2000, "frameTimeMs": 500 }]
}
```

Illustrative response shape only; the value is synthetic and is not a model result:

```json
{
  "contractVersion": "identity-inference-v1",
  "requestId": "test-request-1",
  "executionStatus": "completed",
  "modelVersion": "partner-model-v1",
  "preprocessingVersion": "partner-preprocessing-v1",
  "score": { "raw": 0.72, "semantics": "normalized_similarity_higher_is_better", "range": [0, 1], "direction": "higher_is_better", "calibrated": false },
  "frames": [{ "assetId": "frame-1", "usable": true, "subjectCount": 1, "targetAssociated": false }],
  "durationMs": 120
}
```

Execution statuses are `completed`, `uncertain`, `not_applicable` and `unavailable`. Execution status is not an identity verdict. `score` is nullable; `frames` list usable or rejected evidence and may include a finite per-frame `score` in the aggregate score's declared range. A usable frame with no detected subject, unknown subject count, or multiple subjects without explicit target association is treated as ambiguous. Missing usable frames produce uncertainty. Response IDs must refer to submitted candidates; model, preprocessing and contract versions must match exactly. Invalid JSON, content type, version, authentication, timeout, redirect, size or schema yields a safe unavailable assessment.

## Preprocessing boundary: partner confirmation required

The app obtains the original stored reference image bytes and representative FFmpeg-extracted JPEG frames. It validates decoding and image bounds; it does **not** make a face crop, choose the largest face, normalize pixels, resize to a presumed DINOv2 dimension, or create tensors. The partner service must define and version EXIF orientation handling, image decoding, RGB conversion, detector and face/subject localization, identity association, cropping, resize and aspect-ratio policy, pixel normalization, tensor layout, minimum image quality, occlusion handling, multi-face behavior and score aggregation. Do not duplicate these operations in both systems. The service must mark an image unusable or uncertain when it cannot confidently identify the target; one arbitrary or largest face is not sufficient evidence.

## Scores, policy and cache

The app retains the raw, validated inference score, declared range, direction, semantics and service calibration flag separately from its policy-derived status. Raw scores are available in the authorized evaluation's technical details and are never described as accuracy, probability, precision, recall or F1. Numerical thresholds are only applied when semantics are exactly `normalized_similarity_higher_is_better`, range `[0,1]` and direction `higher_is_better`; raw cosine similarities, distances, categorical outputs and logits are not interchangeable. A normalized value is not assumed to be a probability. The provisional `provisional-1` policy uses face acceptance 0.70 and correction suggestion below 0.60, with intermediate values for manual review. Those are application defaults, not validated research thresholds. Unsupported semantics, missing scores, conflicting or ambiguous evidence produce uncertainty, never automatic rejection or regeneration. The partner must supply validated score meanings, aggregation and threshold calibration.

The existing atomic reservation and revision checks prevent duplicate in-flight evaluations. The cache key includes the immutable video asset and take fingerprint, expected character identities and reference revisions, wardrobe, face and clothing model versions, extraction version, service preprocessing version and policy version. Evidence is tied to the reserved evaluation and exact take. Complete reusable results are returned without re-extracting frames; transient unavailable configured evaluators can be retried only by a new explicit user action. Historic evaluation records remain separate. The partner must change the model version whenever model weights or relevant inference behavior change, and change the preprocessing version when preprocessing changes.

If the application process crashes after sending an inference request, a processing reservation may have an unknown outcome. The current service returns that unresolved record rather than automatically expiring it and submitting another inference. Reconciliation is required before any further request; exactly-once service execution has not been established. The service may implement request-ID idempotency, but the application does not automatically retry an ambiguous submission. Shared frames and references are read once per evaluation when both face and clothing checks need them.

## Configuration and security

All settings are server-side and documented in `.env.example`: set `STUDIO_IDENTITY_MODEL_ENABLED=true`, `STUDIO_IDENTITY_MODEL_URL`, `STUDIO_IDENTITY_MODEL_TOKEN`, `STUDIO_IDENTITY_CONTRACT_VERSION=identity-inference-v1`, `STUDIO_IDENTITY_MODEL_VERSION`, and `STUDIO_IDENTITY_PREPROCESSING_VERSION`. `STUDIO_IDENTITY_TIMEOUT_MS` defaults to 15000. `STUDIO_IDENTITY_ALLOW_LOCAL=true` permits `http://127.0.0.1` or `http://localhost` only when `NODE_ENV` is explicitly `development` or `test`; it is ignored in production. No `NEXT_PUBLIC` inference credentials or endpoint are used. Missing or invalid configuration leaves face assessment unavailable while clothing and production remain usable.

Remote endpoints require HTTPS and a hostname resolving exclusively to public addresses. Literal IP endpoints, private/reserved addresses, internal hostnames and redirects are rejected. DNS is resolved and the connection is pinned to a validated address, with TLS hostname verification retained. Only the configured endpoint is contacted; callers cannot supply an endpoint or image URL. The service should authenticate the bearer credential, enforce its own rate and body limits, avoid logging credentials or images, and restrict access and retention. Deploy FFmpeg and ffprobe on the application server for frame extraction. No hosted provider is mandated.

For isolated development, `node tests/identity-model-adapter.cjs` starts a temporary test-only local HTTP service, and `node tests/identity-evaluation-integration.cjs` exercises the configured adapter and application evaluation path using in-memory fixtures. Neither mock is a production provider or a research result. Do not point a real workspace at a mock service.

## Partner delivery and final integration checklist

1. Supply the trained checkpoint, exact DINOv2 backbone identifier/version, projection-head architecture, loading and inference implementation, dependencies, and CPU/GPU and memory requirements.
2. Agree the input image format, dimensions, color conversion, normalization, EXIF handling, detector, target localization and crop association, aspect ratio, multiple-person and occlusion rules, image quality limits, preprocessing version and aggregation method.
3. Supply raw score definition, direction and range, evidence semantics, baseline-versus-trained research artifacts, validation metrics and calibrated threshold recommendations. Do not equate an individual similarity score with model accuracy.
4. Implement an inference service matching these schemas and multipart transport, or jointly revise the versioned contract and adapter. Confirm authentication and deployment/network requirements.
5. Deploy the service, configure its secret and exact model/preprocessing versions server-side, and install FFmpeg/ffprobe. Use isolated sample assets first; confirm no unauthorized network destinations are reachable.
6. Verify real checkpoint loading, subject association and preprocessing parity on approved labeled cases, validate score semantics and calibrated policy, run end-to-end contract/security and research evaluation, then document results and obtain a reviewed checkpoint before release.
