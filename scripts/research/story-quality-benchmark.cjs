const fs = require("node:fs");
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const { loadTs } = require("../test-studio.cjs");

const root = path.resolve(__dirname, "../..");
const datasetPath = path.join(root, "tests/fixtures/story-quality-deterministic-benchmark.json");
const outputDir = path.join(root, "docs/research/story-quality-pilot/results");
const dataset = JSON.parse(fs.readFileSync(datasetPath, "utf8"));
const quality = loadTs("lib/film/story-quality.ts");

function studioState(caseData) {
  return {
    version: 2,
    revision: 0,
    step: "script",
    language: "en",
    title: caseData.id,
    premise: caseData.narrative,
    roughIdea: caseData.narrative,
    world: "Synthetic benchmark world",
    sourceScript: caseData.narrative,
    characters: caseData.characters.map((character) => ({
      id: character.id,
      name: character.name,
      appearance: character.appearance,
      locked: true,
      motivation: character.motivation,
    })),
    scenes: caseData.scenes.map((scene) => ({
      id: scene.id,
      title: scene.title,
      description: scene.action,
      visualAction: scene.action,
      characterIds: scene.characterIds,
      dialogues: (scene.dialogues || []).map((line, index) => ({
        id: `${caseData.id}-line-${index + 1}`,
        character: line.character,
        text: line.text,
      })),
      takes: [],
      narrativeEvents: (scene.events || []).map((event) => ({ ...event })),
    })),
    storyPlan: caseData.storyPlan,
    clipSeconds: caseData.clipSeconds,
    messages: [],
    timeline: [],
    clips: [],
    edits: {},
  };
}

function metrics(rows) {
  let tp = 0;
  let tn = 0;
  let fp = 0;
  let fn = 0;
  for (const row of rows) {
    const status = row.labelStatus ?? row.label?.status;
    if (status === "insufficient") continue;
    if (row.expectedPositive && row.actualPositive) tp++;
    else if (!row.expectedPositive && !row.actualPositive) tn++;
    else if (!row.expectedPositive && row.actualPositive) fp++;
    else fn++;
  }
  const accuracy = (tp + tn) / (tp + tn + fp + fn || 1);
  const precision = tp / (tp + fp || 1);
  const recall = tp / (tp + fn || 1);
  const f1 = (2 * precision * recall) / (precision + recall || 1);
  const specificity = tn / (tn + fp || 1);
  return {
    tp, tn, fp, fn,
    accuracy,
    precision,
    recall,
    f1,
    specificity,
  };
}

function percentile(values, fraction) {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return 0;
  const index = Math.max(0, Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1));
  return sorted[index];
}

function run() {
  fs.mkdirSync(outputDir, { recursive: true });
  const rows = [];
  for (const caseData of dataset.cases) {
    const started = performance.now();
    const findings = quality.validateStoryDeterministically(studioState(caseData));
    const durationMs = performance.now() - started;
    const actionable = findings.filter((finding) => finding.severity !== "insufficient");
    const insufficient = findings.filter((finding) => finding.severity === "insufficient");
    const actualPositive = actionable.length > 0;
    rows.push({
      id: caseData.id,
      narrative: caseData.narrative,
      labelStatus: caseData.label.status,
      labelCategory: caseData.label.category,
      expectedIssueCode: caseData.label.issueCode || null,
      expectedPositive: caseData.label.positive,
      explanation: caseData.explanation,
      actualPositive,
      actualIssueCodes: [...new Set(findings.map((finding) => finding.code))],
      actionableIssueCodes: [...new Set(actionable.map((finding) => finding.code))],
      insufficientIssueCodes: [...new Set(insufficient.map((finding) => finding.code))],
      expectedLabelSeparation: "developer-authored-synthetic",
      latencyMs: Number(durationMs.toFixed(3)),
    });
  }

  const aggregate = metrics(rows);
  const ambiguous = rows.filter((row) => row.labelStatus === "insufficient");
  const byCategory = {};
  for (const row of rows) {
    const category = row.labelCategory;
    byCategory[category] ||= [];
    byCategory[category].push(row);
  }
  const categoryMetrics = Object.fromEntries(Object.entries(byCategory).map(([category, categoryRows]) => [
    category,
    {
      caseCount: categoryRows.length,
      insufficientCount: categoryRows.filter((row) => row.labelStatus === "insufficient").length,
      metrics: metrics(categoryRows),
      falsePositives: categoryRows.filter((row) => row.labelStatus !== "insufficient" && !row.expectedPositive && row.actualPositive).map((row) => row.id),
      falseNegatives: categoryRows.filter((row) => row.labelStatus !== "insufficient" && row.expectedPositive && !row.actualPositive).map((row) => row.id),
    },
  ]));

  const durations = rows.map((row) => row.latencyMs);
  const report = {
    benchmarkId: dataset.datasetId,
    evidenceScope: "Controlled synthetic benchmark using the actual exported deterministic validator.",
    notAClaim: "These metrics are not real-world story-quality accuracy.",
    positiveClass: dataset.positiveClass,
    metricDenominator: "Insufficient-evidence cases are excluded from binary TP/TN/FP/FN calculations and reported separately. They remain in the benchmark dataset and case-level results.",
    datasetSize: rows.length,
    binaryMetricCaseCount: rows.filter((row) => row.labelStatus !== "insufficient").length,
    insufficientCaseCount: ambiguous.length,
    metrics: aggregate,
    confusionMatrix: {
      actualPositive: { predictedPositive: aggregate.tp, predictedNegative: aggregate.fn },
      actualNegative: { predictedPositive: aggregate.fp, predictedNegative: aggregate.tn },
    },
    latency: {
      meanMs: durations.reduce((sum, value) => sum + value, 0) / durations.length,
      medianMs: percentile(durations, 0.5),
      p95Ms: percentile(durations, 0.95),
      maxMs: Math.max(...durations),
    },
    byCategory: categoryMetrics,
    falsePositiveExamples: rows.filter((row) => row.labelStatus !== "insufficient" && !row.expectedPositive && row.actualPositive).map((row) => ({
      id: row.id,
      narrative: row.narrative,
      expectedLabel: "negative",
      explanation: row.explanation,
      actualIssueCodes: row.actualIssueCodes,
    })),
    falseNegativeExamples: rows.filter((row) => row.labelStatus !== "insufficient" && row.expectedPositive && !row.actualPositive).map((row) => ({
      id: row.id,
      narrative: row.narrative,
      expectedIssueCode: row.expectedIssueCode,
      explanation: row.explanation,
      actualIssueCodes: row.actualIssueCodes,
    })),
    insufficientEvidenceExamples: ambiguous.map((row) => ({
      id: row.id,
      narrative: row.narrative,
      actualIssueCodes: row.actualIssueCodes,
      insufficientIssueCodes: row.insufficientIssueCodes,
      explanation: row.explanation,
    })),
  };

  fs.writeFileSync(path.join(outputDir, "case-level-results.json"), JSON.stringify(rows, null, 2));
  fs.writeFileSync(path.join(outputDir, "benchmark-metrics.json"), JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(outputDir, "benchmark-metrics.csv"), [
    "id,label_status,label_category,expected_issue_code,expected_positive,actual_positive,actual_issue_codes,actionable_issue_codes,insufficient_issue_codes,latency_ms",
    ...rows.map((row) => [
      row.id, row.labelStatus, row.labelCategory, row.expectedIssueCode || "",
      row.expectedPositive, row.actualPositive,
      row.actualIssueCodes.join("|"), row.actionableIssueCodes.join("|"), row.insufficientIssueCodes.join("|"),
      row.latencyMs,
    ].map((value) => `"${String(value).replaceAll('"', '""')}"`).join(",")),
  ].join("\n"));

  console.log(JSON.stringify(report, null, 2));
  return report;
}

if (require.main === module) {
  try {
    run();
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}

module.exports = { run, metrics, studioState };
