const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "../..");
const results = path.join(root, "docs/research/story-quality-pilot/results");

function escapeXml(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function confusionSvg(report) {
  const m = report.metrics;
  const width = 600;
  const height = 360;
  const cells = [
    { x: 150, y: 90, label: "TP", value: m.tp, fill: "#b7e4c7" },
    { x: 330, y: 90, label: "FN", value: m.fn, fill: "#ffd6a5" },
    { x: 150, y: 210, label: "FP", value: m.fp, fill: "#ffd6a5" },
    { x: 330, y: 210, label: "TN", value: m.tn, fill: "#b7e4c7" },
  ];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <rect width="100%" height="100%" fill="white"/>
    <text x="300" y="36" text-anchor="middle" font-family="Arial" font-size="20" font-weight="bold">Deterministic Validator Confusion Matrix</text>
    <text x="240" y="72" text-anchor="middle" font-family="Arial" font-size="14">Actual positive</text>
    <text x="420" y="72" text-anchor="middle" font-family="Arial" font-size="14">Actual negative</text>
    ${cells.map((cell) => `<rect x="${cell.x}" y="${cell.y}" width="150" height="100" rx="8" fill="${cell.fill}" stroke="#333"/>
      <text x="${cell.x + 75}" y="${cell.y + 42}" text-anchor="middle" font-family="Arial" font-size="18" font-weight="bold">${cell.label}</text>
      <text x="${cell.x + 75}" y="${cell.y + 72}" text-anchor="middle" font-family="Arial" font-size="28">${cell.value}</text>`).join("")}
    <text x="300" y="330" text-anchor="middle" font-family="Arial" font-size="13">Synthetic benchmark: n=${report.binaryMetricCaseCount}; insufficient evidence excluded=${report.insufficientCaseCount}</text>
  </svg>`;
}

function metricBarsSvg(report) {
  const entries = [
    ["Accuracy", report.metrics.accuracy],
    ["Precision", report.metrics.precision],
    ["Recall", report.metrics.recall],
    ["F1", report.metrics.f1],
    ["Specificity", report.metrics.specificity],
  ];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="700" height="420" viewBox="0 0 700 420">
    <rect width="100%" height="100%" fill="white"/>
    <text x="350" y="32" text-anchor="middle" font-family="Arial" font-size="20" font-weight="bold">Synthetic Benchmark Metrics</text>
    ${entries.map(([label, value], index) => {
      const y = 70 + index * 58;
      const width = Math.round(value * 480);
      return `<text x="30" y="${y + 19}" font-family="Arial" font-size="14">${escapeXml(label)}</text>
        <rect x="150" y="${y}" width="480" height="34" rx="5" fill="#eee"/>
        <rect x="150" y="${y}" width="${width}" height="34" rx="5" fill="#4c78a8"/>
        <text x="640" y="${y + 23}" font-family="Arial" font-size="14">${value.toFixed(3)}</text>`;
    }).join("")}
  </svg>`;
}

function categorySvg(report) {
  const entries = Object.entries(report.byCategory).sort((a, b) => b[1].caseCount - a[1].caseCount);
  const width = 760;
  const height = 70 + entries.length * 38;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <rect width="100%" height="100%" fill="white"/>
    <text x="${width / 2}" y="32" text-anchor="middle" font-family="Arial" font-size="20" font-weight="bold">Cases and F1 by Issue Category</text>
    ${entries.map(([category, value], index) => {
      const y = 68 + index * 38;
      return `<text x="30" y="${y + 18}" font-family="Arial" font-size="13">${escapeXml(category)}</text>
        <rect x="210" y="${y}" width="${Math.round(value.metrics.f1 * 240)}" height="24" fill="#59a14f"/>
        <text x="460" y="${y + 18}" font-family="Arial" font-size="13">n=${value.caseCount}, F1=${value.metrics.f1.toFixed(3)}</text>`;
    }).join("")}
  </svg>`;
}

function latencySvg(report) {
  const latencies = JSON.parse(fs.readFileSync(path.join(results, "case-level-results.json"), "utf8"));
  const width = 760;
  const height = 360;
  const max = Math.max(1, ...latencies.map((row) => row.latencyMs));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <rect width="100%" height="100%" fill="white"/>
    <text x="380" y="32" text-anchor="middle" font-family="Arial" font-size="20" font-weight="bold">Deterministic Validator Latency by Case</text>
    ${latencies.map((row, index) => {
      const barWidth = Math.round(row.latencyMs / max * 620);
      const y = 55 + index * 7;
      return index < 40 ? `<rect x="120" y="${y}" width="${barWidth}" height="4" fill="#e45756"/>
        <text x="112" y="${y + 4}" text-anchor="end" font-family="Arial" font-size="8">${escapeXml(row.id)}</text>` : "";
    }).join("")}
    <text x="380" y="345" text-anchor="middle" font-family="Arial" font-size="12">Mean=${report.latency.meanMs.toFixed(3)} ms; median=${report.latency.medianMs.toFixed(3)} ms; p95=${report.latency.p95Ms.toFixed(3)} ms</text>
  </svg>`;
}

function pendingSvg(title) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="760" height="220" viewBox="0 0 760 220">
    <rect width="100%" height="100%" fill="white"/>
    <text x="380" y="70" text-anchor="middle" font-family="Arial" font-size="20" font-weight="bold">${escapeXml(title)}</text>
    <text x="380" y="120" text-anchor="middle" font-family="Arial" font-size="16" fill="#666">Human-rated experiment data are pending. No improvement graph is fabricated.</text>
  </svg>`;
}

function run() {
  fs.mkdirSync(results, { recursive: true });
  const report = JSON.parse(fs.readFileSync(path.join(results, "benchmark-metrics.json"), "utf8"));
  fs.writeFileSync(path.join(results, "confusion-matrix.svg"), confusionSvg(report));
  fs.writeFileSync(path.join(results, "benchmark-metrics.svg"), metricBarsSvg(report));
  fs.writeFileSync(path.join(results, "category-f1.svg"), categorySvg(report));
  fs.writeFileSync(path.join(results, "latency.svg"), latencySvg(report));
  fs.writeFileSync(path.join(results, "human-baseline-proposed-pending.svg"), pendingSvg("Baseline versus Proposed Story Quality"));
  fs.writeFileSync(path.join(results, "human-criteria-pending.svg"), pendingSvg("Per-Criterion Improvement"));
  fs.writeFileSync(path.join(results, "human-agreement-pending.svg"), pendingSvg("Human Reviewer Agreement"));
  fs.writeFileSync(path.join(results, "automated-human-correlation-pending.svg"), pendingSvg("Automated versus Human Score Correlation"));
  fs.writeFileSync(path.join(results, "pilot-request-latency-pending.svg"), pendingSvg("Pilot Request Counts and Processing Latency"));
  console.log("PASS: generated actual benchmark charts and explicit pending human charts.");
}

if (require.main === module) run();
