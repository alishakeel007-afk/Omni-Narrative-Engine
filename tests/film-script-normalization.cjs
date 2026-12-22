// Model-output tolerance in the film script contract: null optional fields and unambiguous
// whole-film line numbering. Ambiguous assignments must still be rejected. No provider calls.
const assert = require("node:assert/strict");
const { loadTs } = require("../scripts/test-studio.cjs");
class StudioError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }
const { filmScriptSchema, normalizeSceneLinePositions } = loadTs("lib/film/ai.ts", { "@/lib/studio/ai": { askModel: async () => ({}) }, "@/lib/studio/store": { StudioError } });

const line = (character, text) => ({ character, text });
const shot = (lines, extra = {}) => ({ visualAction: "Action", lines, durationSeconds: 5, startingFrame: "Seated at a desk", camera: "Close-up", visibleCharacters: ["Ali"], ...extra });
const script = scenes => ({ title: "Expo", premise: "", world: "", characters: [], scenes: scenes.map((scene, index) => ({ title: `Scene ${index + 1}`, visualAction: "Visual", characters: ["Ali"], ...scene })) });

// Null optional shot and visual-context fields mean "not provided".
{
  const parsed = filmScriptSchema.parse(script([{ dialogues: [line("Ali", "Hello.")], shots: [shot([1], { camera: null, purpose: null, visualContext: { location: "Lab", weather: null, transition: null, essentialText: null } })] }]));
  const result = parsed.scenes[0].shots[0];
  assert.equal(result.camera, undefined);
  assert.equal(result.purpose, undefined);
  assert.deepEqual(result.visualContext, { location: "Lab" });
}

// Whole-film numbering across scenes is converted to each scene's own 1-based positions.
{
  const input = script([
    { dialogues: [line("Ali", "One.")], shots: [shot([1])] },
    { dialogues: [line("Imran", "Two."), line("Imran", "Three.")], shots: [shot([2], { visibleCharacters: ["Imran"] }), shot([3], { visibleCharacters: ["Imran"] })] },
    { dialogues: [line("Ali", "Four.")], shots: [shot([4])] },
  ]);
  const before = JSON.stringify(input);
  const parsed = filmScriptSchema.parse(input);
  assert.deepEqual(parsed.scenes.map(scene => scene.shots.map(item => item.lines)), [[[1]], [[1], [2]], [[1]]]);
  assert.equal(JSON.stringify(input), before, "the model reply is not mutated");
}

// A missing line may mean a dropped shot, so a single incomplete shot is not guessed.
{
  assert.equal(filmScriptSchema.safeParse(script([{ dialogues: [line("Ali", "A."), line("Ali", "B.")], shots: [shot([1])] }])).success, false);
}

// Valid local numbering is left exactly as authored, including a non-sequential order.
{
  const input = script([{ dialogues: [line("Ali", "A."), line("Ali", "B.")], shots: [shot([2]), shot([1])] }]);
  assert.equal(normalizeSceneLinePositions(input).scenes[0], input.scenes[0]);
  assert.deepEqual(filmScriptSchema.parse(input).scenes[0].shots.map(item => item.lines), [[2], [1]]);
}

// Ambiguous assignments are still rejected for the model to correct.
{
  const duplicated = script([{ dialogues: [line("Ali", "A."), line("Ali", "B.")], shots: [shot([1]), shot([1])] }]);
  assert.equal(filmScriptSchema.safeParse(duplicated).success, false);
  const partial = script([
    { dialogues: [line("Ali", "One.")], shots: [shot([1])] },
    { dialogues: [line("Imran", "Two."), line("Imran", "Three.")], shots: [shot([2]), shot([])] },
  ]);
  const result = filmScriptSchema.safeParse(partial);
  assert.equal(result.success, false);
  assert.match(result.error.issues[0].message, /every dialogue line must be assigned/);
  assert.equal(normalizeSceneLinePositions(null), null);
  assert.equal(normalizeSceneLinePositions("text"), "text");
}

console.log("PASS: null optional shot/visual-context fields, whole-film line numbering repair, no guessing for an incomplete single shot, untouched valid numbering and continued rejection of ambiguous assignments. No provider calls were made.");
