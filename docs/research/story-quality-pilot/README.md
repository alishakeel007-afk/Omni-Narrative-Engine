# Story-quality pilot preparation

## Status and scope

This folder prepares a small, synthetic pilot; it contains no participant data, human ratings, or claims about evaluator accuracy. The seed stories in `../../../tests/fixtures/story-quality-pilot.json` span eight genres and include explicit constraints. They are stimuli to adapt into workspace snapshots, not gold-standard answers. Review and revise them with human writers before drawing conclusions.

The pilot evaluates two separate questions:

1. How closely do independent human reviewers agree on the seven rubric criteria?
2. How well do the Groq semantic ratings and evidence-backed findings align with the human consensus?

Deterministic structural findings are analyzed separately from semantic ratings. The provisional 80-point threshold is not a validated acceptance boundary and must not be used to exclude stories or trigger regeneration.

## Preparation and collection

1. Select and freeze the story snapshots before model evaluation. Include varied genre, length, cast size, dialogue density, linear/nonlinear structure, and both strong and intentionally challenging examples. Record inclusion criteria and exclusions before looking at model scores.
2. Preserve each exact input and output snapshot, provider/model identifier, rubric/policy versions, timestamps, request counts, and errors. Populate `paired-records-template.csv` only for actual records. A before/after pair must share the same source story and requirements; identify the changed version and correction action in a private study key.
3. Use synthetic or consented, de-identified material only. Remove names and workspace identifiers from reviewer packets. Keep the mapping key and raw snapshots access-controlled and separate from annotation exports. Do not send private user stories to reviewers or external systems without authorization.
4. Have at least two reviewers independently rate every version. Reviewers see randomized labels and order, not provider, model, score, findings, or whether the version is original or revised. Give them the rubric and evidence policy; ask them to cite scene IDs or exact excerpts and mark insufficient evidence rather than guess.
5. Collect criterion-level ratings in `ratings-template.csv` and paired preferences in `pairwise-template.csv`. Preserve unadjudicated ratings. If disagreements are adjudicated, record both initial ratings and the separate adjudicated value with rationale.
6. Lock the dataset and analysis plan before inspecting aggregate results. Report missing, invalid, unavailable, and excluded records explicitly; never substitute a score for a missing rating.

## Rubric use

Rate each criterion from 0 to 100 using the anchors in the application's versioned rubric. Reviewers should use the full range, cite textual evidence, and separate personal taste from observable rubric support. A model weakness is supported only when its cited scene exists and its excerpt matches the frozen story text. An unsupported or unobservable claim is marked unsupported, not counted as a valid finding.

Report deterministic structural checks as counts by finding code and severity, with manual adjudication of false positives and missed contradictions. Do not combine these counts with the semantic rubric total.

## Randomization and blinding

Assign each story a random study ID and each version a separate random blind ID. Store the mapping to workspace/story/version IDs in a restricted key file, never in the reviewer packet. For each reviewer, randomize pair order and independently randomize A/B order using a recorded seed; do not use model identity or score to break ties. Ensure versions from the same pair are reviewed together, but vary whether original or revised appears first. Exclude timestamps, filenames, metadata, and UI labels that could reveal the condition.

After collection and quality checks are frozen, restore the mapping key and join annotations to the exact snapshot and evaluator metadata. Keep reviewer identity pseudonymous in analysis exports.

## Analysis plan

- Summarize criterion ratings by version with mean, standard deviation, median, interquartile range, number of raters, and missing count. Show per-story values and confidence intervals; avoid only reporting a pooled mean.
- Estimate inter-rater reliability per criterion before adjudication: use a two-way random-effects, absolute-agreement, single-measure ICC for continuous ratings when assumptions are reasonable, and a weighted Cohen's kappa for two raters or weighted Krippendorff's alpha when rater count/missingness requires it. State the exact variant, confidence interval method, and missing-data handling.
- Compare model and human aggregate criterion scores using Spearman rank correlation as the primary association measure; report Pearson correlation only as a secondary linear-association diagnostic, with bootstrap confidence intervals clustered by story. Correlation is not agreement or accuracy.
- For paired original/revision outcomes, calculate within-pair human rating differences and reviewer preference proportions with confidence intervals. Use a paired permutation or Wilcoxon signed-rank analysis when appropriate; report effect sizes and per-criterion differences. Do not infer causal improvement from an uncontrolled or selectively regenerated sample.
- Evaluate findings separately: precision among adjudicated model findings, issue coverage against human-identified issues, excerpt support, scene-ID validity, severity agreement, and false-positive examples. Report denominators and unavailable/error rates.
- Treat the pilot as exploratory. Freeze thresholds and exclusions before analysis, include all failed/unavailable attempts in flow counts, and do not claim broad generalization from this small convenience sample.

## Templates and reproducibility

`ratings-template.csv` is one row per reviewer, version, and criterion. `pairwise-template.csv` is one row per reviewer and pair. `paired-records-template.csv` records the frozen versions and evaluator provenance. Keep randomization seed, analysis code/version, rubric version, policy version, and any adjudication notes with the restricted study materials. The templates are intentionally empty; no findings or human results are fabricated here.
