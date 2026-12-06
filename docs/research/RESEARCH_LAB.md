# Research Lab guide

The public, read-only Research Lab has routes `/research`, `/research/story-quality`, `/research/identity`, and `/research/results`. It does not access customer workspaces, execute experiments, call providers, or perform model health checks. The configured identity evaluator is reported only as configured and unverified; configuration is not evidence of a working checkpoint, calibration or research validation.

## Existing material

The story-quality dashboard reads the fixed synthetic fixture in `tests/fixtures/story-quality-deterministic-benchmark.json` and the case and aggregate reports in `docs/research/story-quality-pilot/results/`. It checks frozen labels, IDs, recorded classifications, counts, metrics and matrix orientation before presenting recomputed metrics. The two insufficient-evidence cases are excluded from binary metrics. The existing mock pilot is identified as a mock and its scores are not used as live findings. Human ratings and live comparisons remain pending until reviewed public artifacts are supplied.

## Adding reviewed public results

Only deliberately curated, non-sensitive artifacts should be published. Place a UTF-8 JSON document at one of these fixed paths:

- `docs/research/public-artifacts/identity-model.json` (`kind`: `identity-model`)
- `docs/research/public-artifacts/story-comparison.json` (`kind`: `story-comparison`)
- `docs/research/public-artifacts/human-review.json` (`kind`: `human-review`)

The versioned schema is defined in `lib/research/artifacts.ts`. Every document must set `schemaVersion` to `research-artifact-v1` and `approvedForPublic` to `true`, with `status` (`pending` or `complete`), `evidenceType` (`empirical` or `mock`), `experimentId`, `title`, `dataset`, `protocol`, `source`, and a nonempty `limitations` array. Completed documents require `evaluatedAt` (ISO date) and at least one measured group. Each group supplies `label`, `model`, `split` (`train`, `validation`, `test`, or `pilot`), positive `sampleCount`, and metrics with `id`, `label`, numeric `value`, `scale` (`fraction`, `score100`, or `correlation`), and `definition`. An optional matching `comparisonSet` identifies compatible groups; use it only when the same dataset, samples and protocol justify comparison. The interface does not infer significance or calculate improvement from unrelated experiments.

Optional `matrices` supply explicit positive and negative labels and TP, FN, FP, TN, and excluded counts that reconcile with a named group's sample count. Optional `charts` supply named series of numeric `[x,y]` points, axis labels and methodology; they can represent ROC curves, score distributions or training/validation curves when actual evidence exists. Optional identity `examples` contain `reference`, `candidate`, `expected`, `predicted`, `model`, `evidence`, and optionally both `score` and `scoreSemantics`. Paths must be local approved images of the form `/research/identity-examples/name.png` (also jpg, jpeg and webp); place the actual reviewed files under `public/research/identity-examples/`. Do not publish customer images without explicit authorization. These files are public and must not contain secrets, private paths, signed URLs, or sensitive dataset details. The loader validates structure and local file boundaries but cannot independently verify scientific claims or consent: a human must review provenance, privacy and scientific validity before publishing.

Example minimal mock artifact (not research evidence):

```json
{
  "schemaVersion": "research-artifact-v1", "approvedForPublic": true,
  "kind": "identity-model", "status": "complete", "evidenceType": "mock",
  "experimentId": "example-mock", "title": "Example pipeline check",
  "dataset": "Synthetic fixture", "protocol": "Demonstration only",
  "evaluatedAt": "2026-01-01", "source": "Developer fixture",
  "limitations": ["Mock only; not trained-model evidence."],
  "groups": [{"label":"Baseline", "model":"example", "split":"test", "sampleCount":10,
    "metrics":[{"id":"accuracy", "label":"Accuracy", "value":0.8, "scale":"fraction", "definition":"Correct classifications divided by test cases"}]}]
}
```

Missing artifacts are pending; explicitly pending artifacts are incomplete; malformed, incompatible or unsafe artifacts are invalid. These states expose no filesystem errors. Data is loaded server-side from a fixed allowlist, with size and path checks, without executing scripts or parsing user-selected paths. An artifact explicitly marked mock is visibly labelled mock and does not establish empirical results. The partner remains free to use their own training and experiment pipeline; the small presentation contract does not replace the versioned inference contract in `IDENTITY_MODEL_INTEGRATION.md`. Real partner metrics, subject-localization and preprocessing agreement, a trained checkpoint, held-out validation, calibration, live comparative experiments and independent human ratings remain external dependencies.
