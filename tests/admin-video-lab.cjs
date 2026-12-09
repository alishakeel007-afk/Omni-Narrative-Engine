const assert = require('node:assert/strict');
const { loadTs } = require('../scripts/test-studio.cjs');
const { buildVideoLab, rollUpVerdict } = loadTs('lib/admin/video-lab.ts');

assert.equal(rollUpVerdict(['match', 'match']), 'match');
assert.equal(rollUpVerdict(['match', 'mismatch']), 'mismatch', 'an explicit mismatch always wins');
assert.equal(rollUpVerdict(['match', 'uncertain']), 'uncertain');
assert.equal(rollUpVerdict(['not_applicable']), 'unavailable');
assert.equal(rollUpVerdict([]), 'unavailable');

const date = (offset) => new Date(Date.UTC(2026, 11, 1, 0, 0, offset));
const workspace = {
  id: 'w1', title: 'Story one',
  scenes: [{ id: 's1', shots: [{ id: 'a', characterIds: ['t'], expectedSeconds: 5 }, { id: 'b', characterIds: ['t', 'g'], expectedSeconds: 5 }, { id: 'c', characterIds: ['g'], expectedSeconds: 6 }] }],
  characters: [{ id: 't', trained: true }, { id: 'g', trained: false }],
  takes: [
    { id: 'v1', sceneId: 's1', shotId: 'a', createdAt: '2026-12-01T00:00:00Z', duration: 5.1, intendedSeconds: 5, providerSeconds: 5 },
    { id: 'v2', sceneId: 's1', shotId: 'b', createdAt: '2026-12-01T01:00:00Z', duration: 3.9, intendedSeconds: 5, requiresTrimReview: true, edited: true },
    { id: 'v3', sceneId: 's1', shotId: 'c', createdAt: '2026-12-01T02:00:00Z', duration: 6, intendedSeconds: 6, corrected: true, stale: true },
    { id: 'v4', sceneId: 'gone', shotId: 'x', duration: null },
  ],
  evaluations: [
    { takeId: 'v1', status: 'complete', completedAt: '2026-12-01T00:10:00Z', modelVersion: 'm1', evidenceFrames: 3, results: [{ face: { status: 'match', score: 0.8 }, clothing: { status: 'match' } }] },
    { takeId: 'v1', status: 'failed', createdAt: '2026-12-01T00:20:00Z', results: [] },
    { takeId: 'v2', status: 'complete', completedAt: '2026-12-01T01:10:00Z', modelVersion: 'm1', evidenceFrames: 2, results: [{ face: { status: 'mismatch', score: 0.2 }, clothing: { status: 'uncertain' } }, { face: { status: 'match', score: 0.9 }, clothing: { status: 'match' } }] },
  ],
  selected: { [JSON.stringify(['s1', 'a'])]: 'v1' },
};
const jobs = [
  { requestId: 'v1', workspaceId: 'w1', status: 'complete', attempts: 1, createdAt: date(0), updatedAt: date(120), costUsd: 0.5 },
  { requestId: 'v2', workspaceId: 'w1', status: 'complete', attempts: 2, createdAt: date(0), updatedAt: date(60), costUsd: null, estimatedCostUsd: 0.25 },
  { requestId: 'v3', workspaceId: 'other', status: 'complete', attempts: 9, createdAt: date(0), updatedAt: date(1) },
];
const report = buildVideoLab([workspace], jobs, date(0));
const row = id => report.rows.find(item => item.id === id);

assert.equal(report.totals.videos, 4);
assert.equal(report.rows[0].id, 'v3', 'newest first');
assert.equal(row('v1').evaluation.status, 'complete', 'a later failed record never hides the completed evaluation');
assert.equal(row('v1').state, 'clear'); assert.equal(row('v1').selected, true);
assert.equal(row('v1').generation.latencyMs, 120000);
assert.equal(row('v2').evaluation.face, 'mismatch'); assert.equal(row('v2').evaluation.wardrobe, 'uncertain');
assert.deepEqual(row('v2').flags.sort(), ['Face mismatch', 'Shorter than planned', 'Trim review needed'].sort());
assert.equal(row('v2').state, 'attention'); assert.equal(row('v2').origin, 'edit'); assert.equal(row('v2').cast.kind, 'mixed');
assert.equal(row('v2').generation.estimatedCostUsd, 0.25); assert.equal(row('v2').generation.costUsd, null);
assert.equal(row('v3').origin, 'correction'); assert.equal(row('v3').current, false); assert.equal(row('v3').state, 'unreviewed');
assert.equal(row('v3').generation.status, null, 'a job from another workspace must not be matched by request id alone');
assert.equal(row('v4').scene, 'Unknown scene'); assert.equal(row('v4').duration.delta, null);
assert.equal(report.totals.evaluated, 2); assert.equal(report.totals.needsAttention, 1); assert.equal(report.totals.outdated, 1);
assert.equal(report.rates.faceMatch, 0.5, 'uncertain and unevaluated videos are excluded from the match rate');
assert.equal(report.rates.wardrobeMatch, 1, 'one decided clothing verdict (match); uncertain excluded');
assert.equal(report.duration.compared, 3);
assert.ok(Math.abs(report.duration.meanAbsoluteErrorSeconds - (0.1 + 1.1 + 0) / 3) < 1e-9);
assert.equal(report.rates.shorterThanPlanned, 1 / 3);
assert.equal(report.generation.recordedCostUsd, 0.5); assert.equal(report.generation.estimatedCostUsd, 0.25);
assert.equal(report.verdicts.face.counts.not_evaluated, 2);
assert.ok(report.groups.some(group => group.label === 'Trained and generated together' && group.videos === 1));

const empty = buildVideoLab([], [], date(0));
assert.equal(empty.rates.coverage, null); assert.equal(empty.rates.faceMatch, null); assert.equal(empty.duration.meanAbsoluteErrorSeconds, null);
console.log('PASS: admin video lab rollups, evaluation selection, duration adherence, grouping and unavailable-not-zero handling.');
