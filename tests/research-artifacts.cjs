const assert = require('node:assert/strict');
const fs = require('node:fs');
const { loadTs } = require('../scripts/test-studio.cjs');
const { parseBenchmark, publicResearchArtifactSchema, comparableGroups } = loadTs('lib/research/artifacts.ts');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const fixture = read('tests/fixtures/story-quality-deterministic-benchmark.json');
const cases = read('docs/research/story-quality-pilot/results/case-level-results.json');
const report = read('docs/research/story-quality-pilot/results/benchmark-metrics.json');
const benchmark = parseBenchmark(fixture, cases, report);
assert.ok(benchmark);
assert.deepEqual([benchmark.total, benchmark.evaluated, benchmark.excluded, benchmark.tp, benchmark.tn, benchmark.fp, benchmark.fn], [40, 38, 2, 23, 15, 0, 0]);
assert.deepEqual([benchmark.accuracy, benchmark.precision, benchmark.recall, benchmark.f1, benchmark.specificity], [1, 1, 1, 1, 1]);
const changed = structuredClone(report); changed.confusionMatrix.actualPositive.predictedNegative++;
assert.equal(parseBenchmark(fixture, cases, changed), null);
const duplicate = structuredClone(cases); duplicate[0].id = duplicate[1].id;
assert.equal(parseBenchmark(fixture, duplicate, report), null);
const badLabel = structuredClone(cases); badLabel[0].expectedPositive = !badLabel[0].expectedPositive;
assert.equal(parseBenchmark(fixture, badLabel, report), null);
assert.equal(parseBenchmark(null, cases, report), null);
const group = {label:'Baseline',model:'baseline-v1',split:'test',sampleCount:10,comparisonSet:'held-out-v1',metrics:[{id:'accuracy',label:'Accuracy',value:0.8,scale:'fraction',definition:'Correct predictions divided by cases'}]};
const artifact = {schemaVersion:'research-artifact-v1',approvedForPublic:true,kind:'identity-model',status:'complete',evidenceType:'mock',experimentId:'mock-v1',title:'Mock trial',dataset:'Synthetic',protocol:'Demonstration',evaluatedAt:'2026-01-01',source:'Developer fixture',limitations:['Not empirical'],groups:[group]};
assert.equal(publicResearchArtifactSchema.safeParse(artifact).success, true);
assert.equal(publicResearchArtifactSchema.safeParse({...artifact,approvedForPublic:false}).success, false);
assert.equal(publicResearchArtifactSchema.safeParse({...artifact,source:'https://private.example/token'}).success, false);
assert.equal(publicResearchArtifactSchema.safeParse({...artifact,examples:[{reference:'/api/private',candidate:'/research/identity-examples/a.png',expected:'same',predicted:'same',model:'m',evidence:'test'}]}).success, false);
assert.equal(publicResearchArtifactSchema.safeParse({...artifact,groups:[{...group,metrics:[{...group.metrics[0],value:1.1}]}]}).success, false);
assert.equal(publicResearchArtifactSchema.safeParse({...artifact,matrices:[{title:'Matrix',group:'Baseline',split:'test',expectedPositive:'same',expectedNegative:'different',detectedPositive:'same',detectedNegative:'different',tp:3,fn:0,fp:0,tn:3}]}).success, false);
assert.equal(comparableGroups(group,{...group,label:'Trained'}), true);
assert.equal(comparableGroups(group,{...group,split:'validation'}), false);
assert.equal(comparableGroups(group,{...group,comparisonSet:undefined}), false);
const { loadResearchData } = loadTs('lib/research/server.ts', {
  'server-only': {},
  '@/lib/studio/identity-model-config': { identityModelConfiguration: () => ({ config: { modelVersion:'unit-secret', preprocessingVersion:'prep-v1', token:'unit-secret', endpoint:new URL('https://private.invalid') } }) },
});
loadResearchData().then(data => {
  assert.equal(data.benchmarkStatus, 'available');
  assert.equal(data.model.status, 'configured but unverified');
  assert.equal(data.model.version, 'Configured (identifier not public)');
  assert.ok(!JSON.stringify(data).includes('unit-secret'));
  assert.ok(!JSON.stringify(data).includes('private.invalid'));
  assert.ok(['pending', 'incomplete', 'invalid', 'available'].includes(data.identity.status));
  console.log('Research artifact validation, privacy and metrics passed.');
}).catch(error => { console.error(error); process.exitCode = 1; });
