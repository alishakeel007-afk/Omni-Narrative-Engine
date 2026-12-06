# Story-quality deterministic benchmark and live-pilot protocol

## Evidence boundary

Package 7B.1 separates four kinds of evidence:

1. **Software unit testing** verifies that the application code preserves interfaces and rejects malformed or unsafe behavior.
2. **Controlled synthetic benchmarking** measures the existing deterministic story validator against independently written expected labels in `../../../../tests/fixtures/story-quality-deterministic-benchmark.json`.
3. **Live semantic evaluation** can compare Gemini and Groq outputs for real or authorized synthetic prompts but has not been run in this package.
4. **Human-validated narrative quality** remains pending genuine ratings from three independent reviewers.

Synthetic benchmark performance must not be described as real-world story-quality accuracy.

## Deterministic benchmark structure

The benchmark fixture is a JSON array with stable case IDs, narrative text, structured characters, scenes, dialogue, narrative events, requirements, developer-authored expected labels, and explanations. The label status is `actionable`, `valid`, or `insufficient`.

The runner in `../../../../scripts/research/story-quality-benchmark.cjs` converts each fixture into `StudioState` and calls the existing exported `validateStoryDeterministically` function. It does not implement a second validator. Expected labels are loaded from JSON and never generated from validator output.

The current label source is explicitly developer-authored synthetic and has not been independently reviewed. A later independent-review pass should freeze reviewer adjudication separately from the original labels, preserve disagreement, and version both label sets.

## Positive class and missing evidence

The binary positive class means: “the developer-authored benchmark label requires at least one actionable structural issue.” The negative class means: “the case is explicitly valid and has no actionable issue.” Cases labelled insufficient evidence are excluded from TP/TN/FP/FN denominators. They remain in the complete 40-case dataset and are reported in a separate section. This prevents ambiguous evidence from being silently converted into true negatives.

Metrics are:

- TP: actionable expected issue and actionable validator finding.
- TN: valid expected label and no actionable validator finding.
- FP: valid expected label and an actionable validator finding.
- FN: actionable expected label and no actionable validator finding.
- Accuracy: `(TP+TN)/(TP+TN+FP+FN)`
- Precision: `TP/(TP+FP)`
- Recall: `TP/(TP+FN)`
- F1: `2PR/(P+R)`
- Specificity: `TN/(TN+FP)`

Case-level findings, aggregate JSON/CSV, latency, category results, false positives and false negatives are under `results/`.

## Deterministic benchmark execution

```powershell
npm run research:story-quality:benchmark
npm run research:story-quality:known-metrics
npm run research:story-quality:charts
```

The benchmark invokes no provider, database, image/video, or paid service.

## Hypotheses

The five-story live pilot is exploratory, not a powered inferential study.

- H1: within matched story pairs, the mean human overall quality may improve after user-authorized targeted refinement.
- H2: per-criterion human ratings may differ, especially where the selected refinement addresses a named prompt, progression or character issue.
- H3: automated rubric ratings may correlate only moderately with human ratings because prompt and judge uncertainty remain unresolved.

No hypothesis has a pre-registered significance threshold for this pilot. Do not claim significance or generalization from five pairs.

## Live-pilot design

`story-quality-live-prompts.json` contains five diverse prompts. The runner:

1. Loads each original prompt and requirement.
2. Generates a baseline using existing Gemini script generation in live mode.
3. Preserves the baseline snapshot.
4. Runs the existing deterministic validator.
5. Runs the existing Groq semantic evaluation module.
6. Uses existing correction planning.
7. Refines only if a supported correction is selected; no correction is inferred as mandatory.
8. Re-runs deterministic and semantic evaluation on the revised state.
9. Writes baseline/revised state, request counts, durations, model identifiers, rubric/policy versions and failures.

Live mode is disabled by default. Both `--live` and `LIVE_STORY_PILOT_AUTHORIZED=1` are required. The mock runner is the default and makes no provider call:

```powershell
npm run research:story-quality:mock-pilot
node scripts/research/story-quality-live-pilot.cjs --live
```

The second command must refuse because its authorization environment variable is absent. A future explicitly authorized run is:

```powershell
$env:LIVE_STORY_PILOT_AUTHORIZED="1"
node scripts/research/story-quality-live-pilot.cjs --live
Remove-Item Env:LIVE_STORY_PILOT_AUTHORIZED
```

This future run is not needed for Package 7B.1 and should only be executed after an approved provider-credit budget and a reviewed Gemini/Groq configuration. It does not generate images or videos.

## Blind human evaluation

Use `HUMAN_REVIEWER_INSTRUCTIONS.md`, `reviewer-packet-template.csv`, the three `ratings-reviewer-{1,2,3}.csv` files, and `confidential-baseline-proposed-mapping-template.csv`.

Randomize story identifiers and display order before distributing packets. Do not include model names, automated scores, findings or mapping labels in reviewer packets. The original prompt remains alongside the story. Three reviewers rate independently. A coordinator holds the baseline/proposed mapping separately.

No human review has been performed here. The CSV templates contain headers only. Do not manufacture human ratings or substitute mock scores.

## Statistical analysis

The existing-dependency Python script `story-quality-analysis.py` reads genuine `ratings-reviewer-*.csv` or the generic template when populated.

It calculates per-criterion baseline/proposed means, 95% bootstrap mean intervals, paired differences and bootstrap intervals, paired signed-rank summaries, approximate effect size `Cohen's d_z`, request counts and processing latency. Human-agreement and automated/human Spearman correlation fields remain pending until real ratings exist.

Run:

```powershell
npm run research:story-quality:analysis
```

Missing ratings stay missing. It never fills them with means, mock values or repeated reviewer scores. With fewer than ten to twenty genuine paired observations, treat bootstrap intervals, rank tests and correlations as descriptive exploration. The script also does not claim a p-value from such a small sample.

## Bias and validity threats

- Synthetic benchmark cases may mirror validator assumptions and therefore overstate agreement.
- Developer-authored labels can share blind spots with the implementation.
- The live prompt set is small and genre-convenient rather than a random population sample.
- Model outputs vary by provider version, prompt, temperature, availability and retries.
- Human ratings can be affected by style preference, pair order, prompt framing and reviewer expertise.
- Blindness may fail if revision text reveals the condition or if mapping data leaks.
- The LLM-as-a-Judge can hallucinate unsupported findings or repeat prompt framing. Evidence-ID/excerpt validation reduces but does not remove this risk.
- The five-pair study cannot establish generalization or statistical significance.
- Refinement selection is not randomized; selected corrections are a conditional treatment.
- Missing provider or human records must be reported as unavailable, not excluded silently.

## Expansion to 30–50 prompts

1. Freeze a sampling frame covering genre, linear/nonlinear structure, cast size, duration, premise complexity and correction type.
2. Randomly or stratified-sample prompts before running providers.
3. Pre-register hypotheses, exclusions, stopping rules and human procedures.
4. Generate all baseline stories under fixed model settings and preserve exact model/provider versions.
5. Randomize proposed-story readiness and reviewer order.
6. Assign at least three independent reviewers per pair and use an adjudication protocol for disagreement.
7. Expand the raw snapshot, structured findings, request and latency records alongside rating records.
8. Only then estimate confidence intervals and powered inferential outcomes.

## Scoring limits

The rubric remains versioned with weights `25/20/15/15/10/10/5` for narrative coherence, prompt relevance, character consistency, scene progression, plot completeness, dialogue relevance and cinematic feasibility. The provisional 80/100 threshold is not calibrated accuracy and does not trigger creative regeneration. Missing criteria produce no complete score. Structural critical findings remain visible independently.
