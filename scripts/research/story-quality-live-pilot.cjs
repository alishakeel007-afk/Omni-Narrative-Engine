const fs = require("node:fs");
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const { randomUUID } = require("node:crypto");
const { loadTs } = require("../test-studio.cjs");

const root = path.resolve(__dirname, "../..");
const promptsPath = path.join(root, "tests/fixtures/story-quality-live-prompts.json");
const outputDir = path.join(root, "docs/research/story-quality-pilot/results");
const prompts = JSON.parse(fs.readFileSync(promptsPath, "utf8"));

function baseState(prompt) {
  return {
    version: 2,
    revision: 0,
    step: "script",
    language: "en",
    title: "",
    premise: prompt.prompt,
    roughIdea: prompt.prompt,
    world: "English production setting",
    sourceScript: "",
    characters: [],
    scenes: [],
    storyPlan: prompt.requirements,
    messages: [],
    timeline: [],
    clips: [],
    edits: {},
  };
}

function mockScript(prompt) {
  if (prompt.id === "live-001") {
    return {
      title: "The Silent Clock",
      premise: prompt.prompt,
      world: "A moon colony station",
      characters: [
        { name: "Inez", appearance: "A focused radio operator with short dark hair." },
        { name: "Tomas", appearance: "A careful station mechanic in a gray suit." },
      ],
      scenes: [
        { title: "The Silent Channel", visualAction: "Inez hears a distress call after the station clock stops.", characters: ["Inez"], dialogues: [{ character: "Inez", text: "That timestamp is tomorrow." }] },
        { title: "The Broken Clock", visualAction: "Tomas finds the clock cable pulled loose.", characters: ["Tomas"], dialogues: [{ character: "Tomas", text: "The emergency backup is active." }] },
        { title: "A Narrow Window", visualAction: "Inez sends the rescue answer before the final window closes.", characters: ["Inez"], dialogues: [{ character: "Inez", text: "We have sent the route." }] },
      ],
    };
  }
  if (prompt.id === "live-002") {
    return {
      title: "The Moving Shadow", premise: prompt.prompt, world: "A quiet museum",
      characters: [{ name: "Nadiya", appearance: "A museum conservator in a green coat." }, { name: "Pavel", appearance: "A gallery photographer." }],
      scenes: [
        { title: "The Shifted Frame", visualAction: "Nadiya sees fresh dust beside the painting.", characters: ["Nadiya"], dialogues: [{ character: "Nadiya", text: "Someone moved it after closing." }] },
        { title: "The Afternoon Light", visualAction: "Pavel compares the shadow against light photographs.", characters: ["Pavel"], dialogues: [{ character: "Pavel", text: "The shadow changed at four." }] },
        { title: "The Key Ring", visualAction: "Nadiya finds matching pigment on a logged-out key ring.", characters: ["Nadiya"], dialogues: [{ character: "Nadiya", text: "We need to ask before accusing anyone." }] },
      ],
    };
  }
  if (prompt.id === "live-003") {
    return {
      title: "The Shared Ledger", premise: prompt.prompt, world: "A neighborhood repair shop",
      characters: [{ name: "Mara", appearance: "A practical repair worker in a navy apron." }, { name: "Eli", appearance: "A thoughtful mechanic with wire-rimmed glasses." }],
      scenes: [
        { title: "The Last Invoice", visualAction: "Mara totals the overdue bills while Eli repairs a kettle.", characters: ["Mara", "Eli"], dialogues: [{ character: "Mara", text: "We cannot pay rent with memories." }] },
        { title: "The Waiting Line", visualAction: "Neighbors offer to organize a community repair workshop.", characters: ["Mara", "Eli"], dialogues: [{ character: "Eli", text: "People still need this place." }] },
        { title: "A Shared Ledger", visualAction: "The siblings approve a six-week trial and review the accounts together.", characters: ["Mara", "Eli"], dialogues: [{ character: "Mara", text: "Six weeks, then the numbers decide." }] },
      ],
    };
  }
  if (prompt.id === "live-004") {
    return {
      title: "The Borrowed Shadows", premise: prompt.prompt, world: "A fog-bound village",
      characters: [{ name: "Sefa", appearance: "A careful mapmaker with a charcoal-stained coat." }, { name: "Anwen", appearance: "A village elder holding a lantern." }],
      scenes: [
        { title: "The Old Rule", visualAction: "Anwen explains that borrowed shadows point toward home.", characters: ["Anwen"], dialogues: [{ character: "Anwen", text: "Return every shadow before sunset." }] },
        { title: "The Fog Bank", visualAction: "Sefa follows the gathered shadows toward the river.", characters: ["Sefa"], dialogues: [{ character: "Sefa", text: "The path is moving." }] },
        { title: "The Map's Edge", visualAction: "Sefa marks the safe crossing and returns the shadows.", characters: ["Sefa", "Anwen"], dialogues: [{ character: "Sefa", text: "The map belongs to the village." }] },
      ],
    };
  }
  return {
    title: "The Dry Gauge", premise: prompt.prompt, world: "A midnight greenhouse",
    characters: [{ name: "Rafi", appearance: "A young greenhouse caretaker in rain boots." }, { name: "June", appearance: "A reserved night inspector." }],
    scenes: [
      { title: "The Dry Gauge", visualAction: "Rafi checks a sealed water meter while sprinklers tick behind glass.", characters: ["Rafi"], dialogues: [{ character: "Rafi", text: "This line has been dry since noon." }] },
      { title: "The Valve Room", visualAction: "June finds a locked valve and wet footprints.", characters: ["June"], dialogues: [{ character: "June", text: "Those prints came from inside." }] },
      { title: "The Warm Soil", visualAction: "Rafi follows the ticking to warm soil and an open sprinkler.", characters: ["Rafi", "June"], dialogues: [{ character: "Rafi", text: "June, the soil is warm." }] },
    ],
  };
}

function applyFixedScript(state, script) {
  const ai = loadTs("lib/film/ai.ts");
  ai.applyFilmScript(state, script);
  for (const scene of state.scenes) scene.narrativeEvents = [];
  state.sourceScript = script.premise;
  return state;
}

function mockSemanticResponse(state) {
  const policy = loadTs("lib/film/story-quality-policy.ts");
  return {
    criteria: policy.STORY_QUALITY_CRITERIA.map((criterion) => ({
      id: criterion.id,
      rating: 82,
      explanation: `${criterion.label} is supported by the baseline story snapshot.`,
      weaknesses: criterion.id === "promptRelevance"
        ? [{
            issue: "Make the original idea visible in the outcome.",
            sceneIds: [state.scenes.at(-1)?.id].filter(Boolean),
            excerpt: state.scenes.at(-1)?.visualAction ?? state.sourceScript,
            severity: "medium",
            improvement: "Connect the final action explicitly to the prompt.",
          }]
        : [],
    })),
  };
}

async function run({ mode = "mock", live = false }) {
  fs.mkdirSync(outputDir, { recursive: true });
  const liveGate = live && mode === "live";
  if (liveGate && process.env.LIVE_STORY_PILOT_AUTHORIZED !== "1") {
    throw new Error("Live execution refused: set LIVE_STORY_PILOT_AUTHORIZED=1 and pass --live explicitly.");
  }
  const filmAi = liveGate ? loadTs("lib/film/ai.ts") : null;
  const mockService = mode === "mock"
    ? loadTs("lib/film/story-quality-service.ts", {
        "@/lib/studio/ai": {
          askGroqStoryJudge: async (payload) => mockSemanticResponse({
            scenes: payload.story.scenes.map((scene) => ({ id: scene.id, visualAction: scene.visualAction })),
            sourceScript: payload.requirements.originalUserScript,
          }),
        },
      })
    : null;
  const liveService = liveGate ? loadTs("lib/film/story-quality-service.ts") : null;
  const service = liveGate ? liveService : mockService;
  const corrections = loadTs("lib/film/story-corrections.ts");
  const snapshot = loadTs("lib/film/story-snapshot.ts");
  const results = [];

  for (const prompt of prompts.prompts) {
    const promptStarted = performance.now();
    let state = baseState(prompt);
    const requestMetadata = { gemini: 0, groq: 0, geminiRefinement: 0 };
    if (liveGate) {
      state.clipSeconds = 20;
      state.storyPlan = { sceneCount: prompt.requirements.sceneCount, characterCount: prompt.requirements.characterCount };
      const script = await filmAi.generateFilmScript({ state, idea: prompt.prompt, sceneCount: prompt.requirements.sceneCount });
      requestMetadata.gemini = 1;
      filmAi.applyFilmScript(state, script);
      state.sourceScript = prompt.prompt;
    } else {
      state = applyFixedScript(state, mockScript(prompt));
      state.clipSeconds = 20;
    }
    const baseline = snapshot.storySnapshot(state);
    const baselineStructural = loadTs("lib/film/story-quality.ts").validateStoryDeterministically(state);
    const baselineFindings = baselineStructural;
    let baselineSemantic;
    if (liveGate) {
      const semStarted = performance.now();
      baselineSemantic = await service.evaluateStorySemantically(state, liveService.configuredStoryEvaluator().model);
      baselineSemantic.durationMs = performance.now() - semStarted;
      requestMetadata.groq = 1;
    } else {
      const semStarted = performance.now();
      baselineSemantic = await service.evaluateStorySemantically(state, "mock/groq-story-evaluator");
      baselineSemantic.durationMs = performance.now() - semStarted;
      requestMetadata.groq = 1;
    }
    const baselineFindingsFull = [...baselineFindings, ...baselineSemantic.findings];
    const baselineRecommendations = corrections.planStoryCorrections(baselineFindingsFull, state);

    let revised = structuredClone(state);
    let revision = null;
    let selectedCorrections = [];
    if (baselineRecommendations.length) {
      selectedCorrections = baselineRecommendations
        .filter((item) => !item.sourceCodes.some((code) => /^(scene|character|event)\.id\.|^scene\.character|^dialogue\.character|^event\.|^requirement\./.test(code)))
        .slice(0, 1);
      if (selectedCorrections.length && liveGate) {
        const record = service.createStoryQualityRecord(state, randomUUID(), liveService.configuredStoryEvaluator().model);
        record.status = "complete";
        record.semantic = { status: "complete", model: baselineSemantic.model, criteria: baselineSemantic.criteria, findings: baselineSemantic.findings, score: baselineSemantic.score };
        record.recommendations = baselineRecommendations;
        const ref = loadTs("lib/film/story-refinement.ts");
        const result = await ref.refineAuthorizedStory(state, record, selectedCorrections.map((item) => item.id));
        requestMetadata.geminiRefinement = 1;
        revised = result.state;
        revision = result.revision;
      } else if (selectedCorrections.length) {
        revised = structuredClone(state);
        const target = revised.scenes.find((scene) => selectedCorrections[0].sceneIds.includes(scene.id));
        if (target) {
          target.visualAction = `${target.visualAction} The outcome now explicitly resolves the prompt's central choice.`;
          target.description = target.visualAction;
          target.outdated = true;
        }
        revision = {
          id: randomUUID(),
          createdAt: new Date().toISOString(),
          findingIds: selectedCorrections.map((item) => item.id),
          sceneIds: target ? [target.id] : [],
          mockOnly: true,
        };
      }
    }

    const revisedStructural = loadTs("lib/film/story-quality.ts").validateStoryDeterministically(revised);
    let revisedSemantic;
    if (liveGate) {
      const semStarted = performance.now();
      revisedSemantic = await service.evaluateStorySemantically(revised, liveService.configuredStoryEvaluator().model);
      revisedSemantic.durationMs = performance.now() - semStarted;
      requestMetadata.groq += 1;
    } else {
      revisedSemantic = {
        status: "complete",
        model: "mock/groq-story-evaluator",
        criteria: mockSemanticResponse(revised).criteria.map((item) => ({
          id: item.id,
          rating: item.rating,
          explanation: item.explanation,
          weaknesses: item.weaknesses.map((weakness) => weakness.issue),
        })),
        findings: [],
        score: 82,
        durationMs: 0,
      };
      requestMetadata.groq += 1;
    }
    results.push({
      promptId: prompt.id,
      genre: prompt.genre,
      mode,
      originalPrompt: prompt.prompt,
      originalRequirements: prompt.requirements,
      baseline,
      revised: snapshot.storySnapshot(revised),
      revision,
      modelIdentifiers: {
        gemini: liveGate ? process.env.GEMINI_MODEL || "configured-default" : "mock/gemini",
        groq: baselineSemantic.model,
        rubricVersion: loadTs("lib/film/story-quality-policy.ts").STORY_QUALITY_RUBRIC_VERSION,
        policyVersion: loadTs("lib/film/story-quality-policy.ts").STORY_QUALITY_POLICY_VERSION,
      },
      baselineScore: baselineSemantic.score ?? null,
      revisedScore: revisedSemantic.score ?? null,
      baselineStructuralFindings: baselineStructural,
      revisedStructuralFindings: revisedStructural,
      baselineSemanticFindings: baselineSemantic.findings,
      revisedSemanticFindings: revisedSemantic.findings,
      selectedCorrections,
      requestCounts: requestMetadata,
      processingDurationMs: Number((performance.now() - promptStarted).toFixed(3)),
      semanticDurationMs: {
        baseline: baselineSemantic.durationMs,
        revised: revisedSemantic.durationMs,
      },
      unavailableOrFailed: [],
    });
  }
  const report = {
    experimentId: prompts.experimentId,
    mode,
    liveRequestsEnabled: liveGate,
    authorization: liveGate ? "LIVE_STORY_PILOT_AUTHORIZED=1" : "not authorized",
    createdAt: new Date().toISOString(),
    note: "No live provider request was made unless both --live and the explicit environment authorization were supplied.",
    prompts: results,
  };
  fs.writeFileSync(path.join(outputDir, `live-pilot-${mode}.json`), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  return report;
}

if (require.main === module) {
  const live = process.argv.includes("--live");
  const mode = live ? "live" : "mock";
  run({ mode, live }).catch((error) => {
    console.error(error.message || error);
    process.exitCode = 1;
  });
}

module.exports = { run, baseState, mockScript };
