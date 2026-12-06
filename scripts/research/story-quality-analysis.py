import csv
import json
import math
import random
import statistics
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
PILOT = ROOT / "docs" / "research" / "story-quality-pilot"
RESULTS = PILOT / "results"
CRITERIA = [
    "narrativeCoherence",
    "promptRelevance",
    "characterConsistency",
    "sceneProgression",
    "plotCompleteness",
    "dialogueRelevance",
    "cinematicFeasibility",
]


def mean(values):
    return sum(values) / len(values) if values else None


def bootstrap_mean_ci(values, seed=7101, iterations=2000, level=0.95):
    if not values:
        return None
    rng = random.Random(seed)
    estimates = []
    n = len(values)
    for _ in range(iterations):
        sample = [values[rng.randrange(n)] for _ in range(n)]
        estimates.append(mean(sample))
    estimates.sort()
    alpha = (1 - level) / 2
    return [estimates[max(0, math.floor(alpha * len(estimates)))],
            estimates[min(len(estimates) - 1, math.ceil((1 - alpha) * len(estimates)))]]


def rank(values):
    indexed = sorted(enumerate(values), key=lambda item: item[1])
    ranks = [0.0] * len(values)
    i = 0
    while i < len(indexed):
        j = i + 1
        while j < len(indexed) and indexed[j][1] == indexed[i][1]:
            j += 1
        average = ((i + 1) + j) / 2
        for index, _ in indexed[i:j]:
            ranks[index] = average
        i = j
    return ranks


def pearson(a, b):
    if len(a) != len(b) or len(a) < 2:
        return None
    ma, mb = mean(a), mean(b)
    sa = math.sqrt(sum((value - ma) ** 2 for value in a))
    sb = math.sqrt(sum((value - mb) ** 2 for value in b))
    if sa == 0 or sb == 0:
        return None
    return sum((x - ma) * (y - mb) for x, y in zip(a, b)) / (sa * sb)


def spearman(a, b):
    return pearson(rank(a), rank(b))


def cohens_dz(differences):
    if not differences:
        return None
    if len(differences) == 1:
        return 0.0
    return mean(differences) / (statistics.stdev(differences) or 1)


def wilcoxon_signed_rank(differences):
    signed = [(value, 1 if value > 0 else -1 if value < 0 else 0) for value in differences]
    nonzero = [(abs(value), sign) for value, sign in signed if value != 0]
    if not nonzero:
        return {"statistic": 0.0, "exact_n": 0, "interpretation": "No non-zero paired differences"}
    nonzero.sort()
    ranks = {}
    i = 0
    while i < len(nonzero):
        j = i + 1
        while j < len(nonzero) and nonzero[j][0] == nonzero[i][0]:
            j += 1
        average = (i + 1 + j) / 2
        for k in range(i, j):
            ranks[nonzero[k][0]] = average
        i = j
    positive = sum(ranks[abs(value)] for value, sign in signed if sign > 0)
    negative = sum(ranks[abs(value)] for value, sign in signed if sign < 0)
    return {
        "statistic": min(positive, negative),
        "positive_rank_sum": positive,
        "negative_rank_sum": negative,
        "exact_n": len(nonzero),
        "interpretation": "Exploratory rank test; no p-value is asserted with such a small or missing sample",
    }


def read_ratings(path):
    with path.open("r", encoding="utf-8", newline="") as handle:
        return list(csv.DictReader(handle))


def paired_human_analysis(rows):
    grouped = {}
    for row in rows:
        key = (row.get("study_pair_id"), row.get("blind_version_id"), row.get("criterion_id"))
        try:
            rating = float(row["rating_0_100"])
        except (TypeError, ValueError):
            continue
        grouped.setdefault(key, []).append(rating)
    by_pair = {}
    for (pair, version, criterion), values in grouped.items():
        if pair and version and criterion:
            by_pair.setdefault((pair, criterion), {})[version] = mean(values)

    criterion_baseline = {criterion: [] for criterion in CRITERIA}
    criterion_proposed = {criterion: [] for criterion in CRITERIA}
    differences = {criterion: [] for criterion in CRITERIA}
    for (pair, criterion), versions in by_pair.items():
        for version, rating in versions.items():
            if str(version).startswith("baseline-"):
                criterion_baseline[criterion].append(rating)
            elif str(version).startswith("proposed-"):
                criterion_proposed[criterion].append(rating)
        baseline_values = [v for k, v in versions.items() if str(k).startswith("baseline-")]
        proposed_values = [v for k, v in versions.items() if str(k).startswith("proposed-")]
        if baseline_values and proposed_values:
            differences[criterion].append(mean(proposed_values) - mean(baseline_values))

    per_criterion = {}
    for criterion in CRITERIA:
        baseline = criterion_baseline[criterion]
        proposed = criterion_proposed[criterion]
        paired = differences[criterion]
        per_criterion[criterion] = {
            "baseline_mean": mean(baseline),
            "baseline_ci95_bootstrap": bootstrap_mean_ci(baseline),
            "proposed_mean": mean(proposed),
            "proposed_ci95_bootstrap": bootstrap_mean_ci(proposed),
            "paired_difference_mean": mean(paired),
            "paired_difference_ci95_bootstrap": bootstrap_mean_ci(paired),
            "cohens_dz": cohens_dz(paired),
            "signed_rank": wilcoxon_signed_rank(paired),
            "baseline_n": len(baseline),
            "proposed_n": len(proposed),
            "paired_n": len(paired),
        }
    overall_baseline = [v for criterion in CRITERIA for v in criterion_baseline[criterion]]
    overall_proposed = [v for criterion in CRITERIA for v in criterion_proposed[criterion]]
    overall_paired = [v for criterion in CRITERIA for v in differences[criterion]]
    return {
        "perCriterion": per_criterion,
        "overall": {
            "baselineMean": mean(overall_baseline),
            "baselineCi95Bootstrap": bootstrap_mean_ci(overall_baseline),
            "proposedMean": mean(overall_proposed),
            "proposedCi95Bootstrap": bootstrap_mean_ci(overall_proposed),
            "pairedDifferenceMean": mean(overall_paired),
            "pairedDifferenceCi95Bootstrap": bootstrap_mean_ci(overall_paired),
            "cohensDz": cohens_dz(overall_paired),
            "signedRank": wilcoxon_signed_rank(overall_paired),
            "baselineN": len(overall_baseline),
            "proposedN": len(overall_proposed),
            "pairedN": len(overall_paired),
        },
    }


def human_agreement(rows):
    by_reviewer_version_criterion = {}
    for row in rows:
        try:
            rating = float(row["rating_0_100"])
        except (TypeError, ValueError):
            continue
        key = (row.get("reviewer_id"), row.get("blind_version_id"), row.get("criterion_id"))
        by_reviewer_version_criterion[key] = rating
    criterion_agreements = {}
    for criterion in CRITERIA:
        versions = sorted(set(row["blind_version_id"] for row in rows if row.get("criterion_id") == criterion and row.get("blind_version_id")))
        correlations = []
        for i, version in enumerate(versions):
            left = [key_value for (reviewer, key_version, key_criterion), key_value in by_reviewer_version_criterion.items()
                    if key_criterion == criterion and key_version == version]
            if left:
                correlations.append(left)
        if len(correlations) >= 2:
            n = min(map(len, correlations))
            score = pearson([values[index] for values in correlations for index in range(n)],
                            [correlations[(group + 1) % len(correlations)][index] for group in range(len(correlations)) for index in range(n)])
        else:
            score = None
        criterion_agreements[criterion] = {"pairwisePearson": score}
    return criterion_agreements


def pilot_analysis():
    ratings_path = PILOT / "ratings-template.csv"
    rows = read_ratings(ratings_path)
    genuine_rows = [row for row in rows if row.get("reviewer_id") and row.get("blind_version_id") and row.get("rating_0_100")]
    human = paired_human_analysis(genuine_rows)
    agreement = human_agreement(genuine_rows)

    pilot_path = RESULTS / "live-pilot-mock.json"
    pilot = json.loads(pilot_path.read_text(encoding="utf-8")) if pilot_path.exists() else None
    request_counts = []
    processing_ms = []
    unavailable = 0
    if pilot:
        for item in pilot["prompts"]:
            request_counts.append(sum(item["requestCounts"].values()))
            processing_ms.append(item["processingDurationMs"])
            unavailable += len(item["unavailableOrFailed"])

    report = {
        "status": "pending genuine human ratings" if not genuine_rows else "genuine human ratings supplied",
        "human": human,
        "humanAgreement": agreement,
        "pilotRequestCounts": {
            "countPerPrompt": request_counts,
            "mean": mean(request_counts),
            "median": statistics.median(request_counts) if request_counts else None,
        },
        "pilotProcessingLatencyMs": {
            "perPrompt": processing_ms,
            "mean": mean(processing_ms),
            "median": statistics.median(processing_ms) if processing_ms else None,
        },
        "unavailableAutomatedScores": unavailable,
        "automatedHumanSpearman": None,
        "disclaimer": "The five-prompt pilot is exploratory. No synthetic human ratings were generated.",
    }
    RESULTS.mkdir(parents=True, exist_ok=True)
    (RESULTS / "human-analysis.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    pilot_analysis()
