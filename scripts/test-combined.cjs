// Offline branch-integration checks. Providers and persistence are mocked by
// these explicit suites; live/browser/paid experiment runners are excluded.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { SUITES } = require('./test-studio.cjs');
const retired = new Set(['tests/studio-scripted-speech.cjs', 'tests/studio-narrated-intro.cjs']);
const added = `approved-storyboard-video batch-generation bounded-multipart cinematic-auto-planning continuous-video-request database-error dual-model-generation evaluation-frames-mocked evaluation-persistence final-download-route final-qa-regressions freshness-compatibility freshness-diagnostic groq-env-precedence identity-evaluation-integration identity-freshness-order identity-model-adapter image-bytes image-storage-diagnostics independent-dialogue-quality independent-modal-connection ltx-nine-second-request modal-command-routing package-a-context package-a-integration package1-foundations persistence-diagnostics planned-captions portrait-asset portrait-readiness portrait-recovery-selection portrait-spool-restart production-duration-configuration quality-report reference-retrieval research-artifacts setup-creative-brief setup-input-mode shot-evaluation shot-export-payload shot-prompt shot-provider-boundary shot-render-route shot-setting-context shot-timeline-freshness shot-timeline-route shot-timeline shot-video-asset shot-video-media shot-video-state stage2-planning storage-preflight story-quality-provider-errors story-shot-sync storyboard-approval storyboard-asset storyboard-queue-integration studio-env studio-request-origin trained-character-selection variable-duration-planning variable-duration-video video-archive-recovery video-storage worker-db-timeout worker-polling`.split(' ').map(name => `tests/${name}.cjs`);
const latest = ['flux-storyboard-adherence', 'deadline-review-regressions', 'flux-reference-mapping', 'film-subtitles', 'film-subtitles-route', 'film-subtitle-render-route', 'production-plan-review-browser'].map(name => `tests/${name}.cjs`);
const suites = [...new Set([...SUITES.filter(file => !retired.has(file)), 'tests/character-studio.cjs', 'tests/trained-character-readiness.cjs', 'tests/trained-character-planning.cjs', 'tests/film-duration-planning.cjs', 'tests/visual-context-v9.cjs', 'tests/visual-context-repair.cjs', ...added, ...latest])];
const root = path.resolve(__dirname, '..');
const output = path.join(root, '.run-screenshots', 'combined-tests');
fs.mkdirSync(output, {recursive: true});
const selected = process.argv.slice(2);
const results = [];
for (const file of selected.length ? selected : suites) {
  if (!suites.includes(file)) throw new Error(`Suite is not in the offline inventory: ${file}`);
  const started = Date.now();
  const result = spawnSync(process.execPath, [file], {cwd: root, encoding: 'utf8', windowsHide: true, timeout: 120000, maxBuffer: 8 * 1024 * 1024});
  const log = [result.stdout, result.stderr, result.error?.stack].filter(Boolean).join('\n');
  const status = result.status === 0 && !result.error ? 'passed' : 'failed';
  fs.writeFileSync(path.join(output, path.basename(file) + '.log'), log);
  results.push({file, status, durationMs: Date.now() - started, exitCode: result.status});
  console.log(`${status.toUpperCase()} ${file}`);
  if (status === 'failed') console.log(log.slice(-1300));
}
fs.writeFileSync(path.join(output, 'results.json'), JSON.stringify({scope:'Offline mocked application integration; no live database or paid inference', results}, null, 2));
const failed = results.filter(item => item.status === 'failed');
console.log(`${results.length - failed.length}/${results.length} suites passed. Logs: ${path.relative(root, output)}`);
if (failed.length) process.exitCode = 1;
