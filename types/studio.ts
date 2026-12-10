export type StudioTab = "plan" | "scenes" | "assemble";
export type StudioMode = "discover" | "develop";
export type CharacterDetails = Partial<Record<"gender" | "ageRange" | "nationality" | "ethnicity" | "religion" | "clothing", string>>;
/** Historical Urdu voice choices remain part of the saved workspace contract. */
export type FilmVoiceProfile = { archetype: string; gender: string; label: string };
export type StudioCharacter = {
  /** Missing on historical characters; a portrait never implies a trained model. */
  generation?: import("@/lib/film/character-generation").CharacterGeneration;
  id: string;
  name: string;
  appearance: string;
  /** Optional facts supplied by the writer, never inferred from a name or photo. */
  details?: CharacterDetails;
  referenceId?: string;
  references?: { id: string; label: string }[];
  locked: boolean;
  /**
   * "user" when the writer created or saved this character. A script rebuild
   * never drops it and never replaces an appearance it already has.
   */
  origin?: "user";
  motivation?: string;
  relationships?: string;
  narrativeRole?: string;
  personality?: string;
  background?: string;
  setupDefined?: boolean;
  /** Optional writer-authored defaults, distinct from the locked identity. */
  wardrobeDefault?: string;
  temporaryAppearance?: string;
  voice?: FilmVoiceProfile;
};
export type StudioDialogue = {
  /** Stable identity. Never infer a line from its array position. */
  id?: string;
  character: string;
  /** Stable speaker identities. More than one means this line is spoken together. */
  speakerIds?: string[];
  text: string;
  audioUrl?: string;
  /** Legacy synthesized audio retained for existing workspace compatibility. */
  audioStoragePath?: string;
  audioFingerprint?: string;
  /** Measured with ffprobe, never estimated. */
  audioDuration?: number;
  audioError?: string;
};
export type IngredientsGenerationProfile = "legacy-768x448" | "native-1280x704";
export type IngredientsGenerationStage = {
  index: number;
  resolutionDivisor: number;
  width: number;
  height: number;
  applyIngredients: boolean;
  steps: number;
  sigmas: number[];
  transformerTiling: boolean;
};
export type IngredientsGenerationConfiguration = {
  profile: IngredientsGenerationProfile;
  pipelineVersion: string;
  upstreamRevision: string;
  baseModel: string;
  baseRevision: string;
  transformer: "distilled";
  adapterModel: string;
  adapterRevision: string;
  adapterSha256: string;
  adapterStrength: number;
  conditioningAttentionStrength: number;
  outputWidth: number;
  outputHeight: number;
  referenceInputWidth: number;
  referenceInputHeight: number;
  referenceConditioningWidth: number;
  referenceConditioningHeight: number;
  referenceDownscaleFactor: number;
  referenceResizeMode: string;
  frames: number;
  fps: number;
  nativeAudio: boolean;
  vaeDecodeTiling: string;
  stages: IngredientsGenerationStage[];
};
export type StudioTake = {
  usage?: import("@/lib/studio/modal-usage").ModalExecutionUsage;
  speechCaptions?: StudioTextOverlay[];
  /** Speech is synthesized from the saved script, then baked into this video. */
  speechLanguage?: FilmLanguage;
  /** Spoken intro text recorded with this exact generated video. */
  narration?: string;
  captionNarration?: boolean;
  conditioningMode?: "text" | "scene-image";
  /** Full named cast, including characters with written profiles only. */
  sceneCast?: { characterId: string; name: string; appearance: string; wardrobe?: string }[];
  /** Explicit image approval; does not rewrite the automated review result. */
  reviewOverride?: { approvedAt: string; requirements: string; sourceUrl: string };
  /** Explicitly keep this finished video despite changed generation requirements. */
  revisionOverride?: { approvedAt: string; requirements: string; sourceUrl: string; sourceRequirements?: string };
  /** Explicitly kept after a mismatch; shown inside Saved takes. */
  savedForLater?: boolean;
  generationInstructions?: string;
  sourceImageRequirements?: string;
  generationRoute?: import("@/lib/film/character-generation").VideoGenerationRoute;
  id: string;
  providerId: string;
  kind: "image" | "video";
  status: string;
  url?: string;
  stored?: boolean;
  error?: string;
  prompt: string;
  continuityKey?: string;
  provider?: "magic-hour" | "qwen" | "modal-ltx" | "modal-ingredients" | "cloudflare";
  ingredientsGeneration?: {
    profile: IngredientsGenerationProfile;
    pipelineVersion?: string;
    requestedConfiguration?: IngredientsGenerationConfiguration;
    actualConfiguration?: IngredientsGenerationConfiguration;
  };
  nativeAudio?: boolean;
  /**
   * MEASURED output length in seconds, read back from the finished file. Never
   * assume it equals what was requested: the pipeline snaps to its frame grid
   * and a provider may return something shorter.
   */
  duration?: number;
  /** What this take was ASKED for, kept separate from `duration` above. */
  requestedSeconds?: number;
  durationSource?: "ffprobe" | "provider";
  requestedFrames?: number;
  identity?: StudioIdentity[];
  continuity?: StudioContinuity;
  createdAt: string;
  jobId?: string;
  threadId?: string;
  parentTakeId?: string;
  sourceRequirements?: string;
  stale?: boolean;
};
export type StudioTakeDeletion = {
  takeId: string;
  sceneId: string;
  kind: "image" | "video";
  deletedAt: string;
  /** Only retained until storage cleanup succeeds, so interruption is retryable. */
  pending?: StudioTake;
  error?: string;
};
export type StudioChoice = {
  label: string;
  description?: string;
  message: string;
};
export type StudioImageRequest = {
  prompt: string;
  referenceIds: string[];
  identity?: StudioIdentity[];
  variation?: number;
};
export type StudioIdentity = {
  generation?: import("@/lib/film/character-generation").CharacterGeneration;
  characterId: string;
  name: string;
  appearance: string;
  referenceIds: string[];
  key: string;
  /** Intentional scene clothing; excluded from the locked identity key. */
  sceneWardrobe?: string;
};
export type StudioContinuity = {
  sceneCheck?: { verdict: "match" | "mismatch" | "uncertain"; notes: string; visibleCastIds?: string[]; visibleCastCount?: number };
  status: "pending" | "passed" | "failed" | "review" | "error";
  checkedAt?: string;
  sampleFps?: number;
  method: "visual-review";
  checks?: {
    characterId: string;
    verdict: "match" | "mismatch" | "uncertain";
    notes: string;
    timestamps?: string[];
  }[];
  error?: string;
};
export type StudioScene = {
  /** Authored off-screen speech, separate from character dialogue. */
  narration?: string;
  /** Add the authored narration as editable text when assembling the film. */
  captionNarration?: boolean;
  id: string;
  title: string;
  /**
   * Visual action only. This guides the picture and is NEVER spoken. The field
   * is named `description` for v1 compatibility; `visualAction` is the name the
   * four-step workflow uses and is kept in sync by the normalizer.
   */
  description: string;
  visualAction?: string;
  /** Scene direction never changes the character's locked identity. */
  direction?: SceneDirection;
  /**
   * Shot identity. A clip carries one mixed soundtrack and one lip-synced
   * performance, so a scene with several speakers is split into shots, each
   * holding at most one speaking turn.
   */
  parentSceneId?: string;
  shotIndex?: number;
  /** Legacy speaker metadata retained when reading older workspace state. */
  speakerId?: string;
  dialogueIds?: string[];
  /** Requested clip length. Falls back to the project default when unset. */
  requestedSeconds?: number;
  /**
   * Optional internal cuts. A scene with beats is still generated as ONE source
   * video — the beats describe cuts inside it, and the editor can split that
   * video at them afterwards. Empty or absent means one continuous shot.
   */
  beats?: FilmBeat[];
  /** Editable plans only; scene takes remain scene-level media. */
  plannedShots?: PlannedShot[];
  /** Explicit continuity assertions; absent data is not evidence of contradiction. */
  narrativeEvents?: NarrativeEvent[];
  musicStatus?: "idle" | "generating" | "ready" | "unavailable";
  characterIds: string[];
  dialogues: StudioDialogue[];
  takes: StudioTake[];
  selectedImageId?: string;
  selectedVideoId?: string;
  musicUrl?: string;
  outdated?: boolean;
};
export type NarrativeEvent = {
  id: string;
  entityId: string;
  entityType: "character" | "object";
  attribute: string;
  before?: string;
  after: string;
  action?: "establish" | "change" | "use" | "destroy" | "restore" | "transform" | "reveal";
  dependsOn?: string[];
  timeContext?: "linear" | "flashback" | "nonlinear" | "dream";
  intentionalChange?: boolean;
};
export type StoryFinding = {
  id: string;
  source: "structural" | "semantic";
  code: string;
  criterionId?: string;
  severity: "critical" | "high" | "medium" | "low" | "insufficient";
  message: string;
  sceneIds: string[];
  evidence: string;
  suggestion: string;
};
export type StoryCriterionRating = {
  id: string;
  rating: number;
  explanation: string;
  weaknesses: string[];
};
export type StoryCorrection = {
  id: string;
  sourceFindingIds: string[];
  sourceCodes: string[];
  category: "object-continuity" | "character-continuity" | "motivation" | "transition" | "relevance" | "plot-requirement" | "dialogue-duration" | "other";
  issue: string;
  evidence: string;
  sceneIds: string[];
  dependentSceneIds: string[];
  proposedCorrection: string;
  constraints: string[];
};
export type StorySceneSnapshot = {
  id: string;
  title: string;
  visualAction: string;
  description: string;
  requestedSeconds?: number;
  direction?: SceneDirection;
  characterIds: string[];
  dialogues: { id: string; character: string; text: string }[];
  narrativeEvents: NarrativeEvent[];
  plannedShots?: { id: string; expectedSeconds: number; dialogueIds: string[] }[];
};
export type StorySnapshot = {
  title: string;
  premise: string;
  world: string;
  roughIdea: string;
  clipSeconds?: number;
  originalRequirements: {
    sourceScript: string;
    storyPlan: StoryPlan | Record<string, never>;
    creativeBrief: CreativeBrief | Record<string, never>;
  };
  derivedStoryContext: StudioState["derivedStoryContext"] | null;
  characters: { id: string; name: string; appearance: string; motivation: string; relationships: string }[];
  scenes: StorySceneSnapshot[];
};
export type StoryQualityRecord = {
  id: string;
  evaluationType: "validation" | "hybrid";
  fingerprint: string;
  requirementsFingerprint: string;
  createdAt: string;
  sourceRevision: number;
  status: "processing" | "running" | "requesting" | "complete" | "unavailable" | "failed";
  structural: StoryFinding[];
  semantic?: {
    status: "processing" | "running" | "requesting" | "complete" | "partial" | "not-requested" | "unavailable" | "rate-limited" | "failed";
    model?: string;
    criteria: StoryCriterionRating[];
    findings: StoryFinding[];
    score?: number;
    error?: string;
  };
  recommendations: StoryCorrection[];
  storySnapshot?: StorySnapshot;
  error?: string;
  durationMs?: number;
  requestCount: number;
  policyVersion: string;
  rubricVersion: string;
  reviewThreshold: number;
};
export type StoryShotChange = { sceneId: string; shotId: string; before: PlannedShot; after: PlannedShot };
export type StoryRevision = {
  kind?: "shot-sync";
  shotChanges?: StoryShotChange[];
  id: string;
  createdAt: string;
  evaluationId: string;
  findingIds: string[];
  sceneIds: string[];
  original: StorySnapshot;
  revised: StorySnapshot;
  before: StorySceneSnapshot[];
  after: StorySceneSnapshot[];
};
export type StudioPlan = {
  title: string;
  premise: string;
  world: string;
  characters: { name: string; appearance: string }[];
  scenes: {
    title: string;
    description: string;
    characters: string[];
    dialogues: { character: string; text: string }[];
  }[];
};
export type StudioMessage = {
  id: string;
  requestId?: string;
  role: "user" | "assistant";
  text: string;
  tab: StudioTab;
  plan?: StudioPlan;
  choices?: StudioChoice[];
  imageRequest?: StudioImageRequest;
  image?: StudioTake;
  imageError?: string;
  portraitCharacterId?: string;
  /** New portrait requests require a validated, permanently stored image before review. */
  portraitStorageRequired?: boolean;
  editProposal?: { sceneId: string; changes: Partial<StudioEdit> }[];
  approved?: boolean;
  createdAt: string;
};
export type StudioEdit = {
  start: number;
  end: number;
  voiceDelay: number;
  voiceVolume: number;
  musicVolume: number;
  videoVolume: number;
  fadeIn?: number;
  fadeOut?: number;
  texts?: StudioTextOverlay[];
};
export type StudioTextOverlay = {
  role?: "editorial";
  text: string;
  x: number;
  y: number;
  size: number;
  color: string;
  start: number;
  end: number;
};
export type StudioRenderJob = {
  id: string;
  requestId: string;
  providerId: string;
  status: string;
  createdAt: string;
  snapshotKey: string;
  sourceSignature?: string;
  error?: string;
  url?: string;
  snapshot?: { clips: StudioRenderClip[] };
};
export type StudioRenderClip = {
  url: string;
  start: number;
  end: number;
  volume: number;
  fade_in: number;
  fade_out: number;
  texts: StudioTextOverlay[];
  voices: string[];
  music: string | null;
  voice_delay: number;
  voice_volume: number;
  music_volume: number;
};
/** "ur" is read-only compatibility for existing workspaces; new writes use English. */
export type FilmLanguage = "en" | "ur";
export type FilmStep = "setup" | "script" | "generate" | "edit";
export type FilmAssist = "guided" | "custom";
export type CreativeBrief = {
  setting?: string;
  audience?: string;
  purpose?: string;
  tone?: string;
  genre?: string;
  ending?: string;
};
export const MAX_STORY_SCENES = 12;
export const MAX_STORY_CHARACTERS = 12;
export type StoryPlan = {
  sceneCount?: number;
  characterCount?: number;
  targetSeconds?: number;
};
export type SceneDirection = {
  location?: string;
  timeOfDay?: string;
  lighting?: string;
  props?: string;
  camera?: string;
  delivery?: string;
  music?: string;
  ambience?: string;
  soundEffects?: string;
  /** Who else is in frame: extras, a crowd, or an empty room. Never speaks. */
  background?: string;
  /** Keyed by stable character ID; applies to this scene only. */
  wardrobe?: Record<string, string>;
  /** Keyed by stable character ID: face and body language in this scene only. */
  expression?: Record<string, string>;
};
/** Only sizes the worker actually supports are offered. */
export type FilmFormat = "landscape";
export type FilmVisualBible = { version: 1; medium: string; artisticTreatment: string; colorPalette: string; lighting: string; environment: string; characterGuidance: string; wardrobeGuidance: string };

/**
 * One cut inside a single generated video.
 *
 * Beats are rendered as chronological prose with explicit cuts in the prompt,
 * never as pipe-separated fragments, because the pipeline reads a description
 * of a continuous piece of footage rather than a list of jobs.
 */
/** Explicit per-shot facts; omitted values remain unresolved or inherit the scene. */
export type ShotVisualContext = { locationId?: string; location?: string; timeOfDay?: string; lighting?: string; weather?: string; transition?: string; essentialText?: string };
export type FilmBeat = {
  id: string;
  visualAction: string;
  /** Lines spoken during this beat, by stable dialogue id. */
  dialogueIds?: string[];
  durationSeconds?: number;
  durationRationale?: string;
  startingFrame?: string;
  visualContext?: ShotVisualContext;
  camera?: string;
  framing?: string;
  movement?: string;
  composition?: string;
  continuity?: string;
  purpose?: string;
  visibleCharacterIds?: string[];
};

/** A generated storyboard version, separate from legacy scene takes. */
export type ShotStoryboard = {
  id: string; sceneId: string; shotId: string; status: "complete"; assetId: string; assetUrl?: string;
  fingerprint: string; prompt: string; referenceIds: string[]; identityRevisions: { characterId: string; key: string }[];
  recipeVersion: string; createdAt: string; approvedAt?: string; approvedFingerprint?: string;
  correction?: ShotCorrectionProvenance;
};

export type ShotCorrectionProvenance = { originalTakeId: string; evaluationId: string; characterId: string; identityInstruction?: string; wardrobeInstruction?: string; route: "storyboard" | "video"; requestId: string };

/** Independent shot media; never a legacy scene take or an implicit timeline edit. */
export type ShotVideoTake = {
  generationRoute?: import("@/lib/film/character-generation").VideoGenerationRoute;
  id: string; sceneId: string; shotId: string; storyboardId?: string; assetId: string; assetUrl: string;
  conditioningMode?: "direct" | "storyboard" | "ingredients";
  ingredients?: { characterId: string; referenceId: string; identityRevision: string; referenceSha256: string; sheetSha256: string; sheetFingerprint: string; adapterSha256: string; adapterRevision: string; width: number; height: number; version: string; baseModel?: string; baseRevision?: string; transformer?: string; requirementsVersion?: string; generationProfile?: IngredientsGenerationProfile; generationConfiguration?: IngredientsGenerationConfiguration; referenceDescriptionOverride?: string; seed?: number };
  ingredientsGeneration?: NonNullable<StudioTake["ingredientsGeneration"]>;
  status: "complete"; fingerprint: string; prompt: string; startingImageAssetId?: string;
  identityRevisions: { characterId: string; key: string }[]; wardrobe: Record<string, string>;
  recipeVersion: string; provider: "modal-ltx" | "modal-ingredients"; duration?: number; durationSource?: "ffprobe" | "provider"; intendedSeconds?: number; providerSeconds?: number; requestedFrames?: number; requestedFps?: number; requiresTrimReview?: boolean; createdAt: string; stale?: boolean;
  expectedIdentities?: StudioIdentity[];
  correction?: ShotCorrectionProvenance;
  /** Derived on workspace load; not a persisted source of truth. */
  requirementsCurrent?: boolean;
};

export type ShotEvaluation = {
  id: string; takeId: string; sceneId: string; shotId: string; cacheKey: string;
  status: "processing" | "complete" | "failed"; createdAt: string; completedAt?: string; durationMs?: number;
  videoAssetId: string; requirementsFingerprint: string; policyVersion: string; modelVersion: string; preprocessingVersion: string;
  /** Policy applied when this result was produced; older results keep their version. */
  policy?: { version: string; faceAcceptance: number; wardrobeAcceptance: number; correctionSuggestion: number; maxAutomaticCreativeRegenerations: number; maxSampledFrames: number };
  expectedIdentities: StudioIdentity[]; wardrobe: Record<string, string>;
  provenanceComplete: boolean;
  evidence: { id: string; url: string; timeMs: number }[];
  results: { characterId: string; face: { status: string; reason: string; score?: number; durationMs?: number; evidence?: { assetId: string; usable: boolean; reason?: string }[]; error?: { code: string; message: string; retryable: boolean } | null; rawInference?: { executionStatus: string; score: { raw: number; semantics: string; range: [number, number]; direction: string; calibrated: boolean } | null; frames: { assetId: string; usable: boolean; subjectCount: number | null; targetAssociated: boolean; score?: number }[]; modelVersion: string; preprocessingVersion: string; durationMs?: number } }; clothing: { status: string; reason: string; score?: number } }[];
  error?: { code: string; message: string };
};

/** A planned independent shot, not an independently generated take. */
export type PlannedShot = {
  /** Versioned requirements snapshot at the last explicit plan save. */
  requirementsRevision?: string;
  promptRecipe?: "film-bible-2" | "film-bible-3" | "film-bible-4" | "film-bible-5" | "film-bible-6" | "film-bible-7" | "film-bible-8" | "film-bible-9";
  startingFrame?: string;
  visualContext?: ShotVisualContext;
  locationOverride?: string;
  castReview?: boolean;
  durationReview?: boolean;
  narrativeReview?: boolean;
  id: string;
  sceneId: string;
  visualAction: string;
  dialogueIds: string[];
  characterIds: string[];
  expectedSeconds: number;
  recommendedSeconds?: number;
  durationRationale?: string;
  camera: string;
  wardrobe: Record<string, string>;
  /** Stop inheriting an earlier outfit for these characters. */
  wardrobeResetIds?: string[];
  referenceIds: string[];
  purpose?: string;
  shotType?: string;
  framing?: string;
  movement?: string;
  composition?: string;
  continuity?: string;
};

/**
 * One instance of a source take on the timeline.
 *
 * Splitting produces two instances sharing a scene and take with adjacent
 * source ranges, which is why the timeline is a list of instances rather than
 * a list of scene ids.
 */
export type TimelineClip = {
  /** Unique per instance, not per scene. */
  id: string;
  sceneId: string;
  /** Present only for an independently generated shot source. */
  shotId?: string;
  sourceTakeId: string;
  sourceIn: number;
  sourceOut: number;
  trimReview?: string;
  /** The clip's baked mixed soundtrack. Not a dialogue-only control. */
  clipVolume: number;
  /** Reserved for a later version's separate English voice track. */
  dialogueVolume?: number;
  /** Only meaningful when the scene has a stored music object. */
  musicVolume?: number;
  fadeIn?: number;
  fadeOut?: number;
  texts?: StudioTextOverlay[];
  /** Its source take was regenerated; the clip needs relinking before export. */
  stale?: boolean;
};

export type EditSnapshot = { clips: TimelineClip[]; timelineOrder?: "story" | "manual" };

export const MAX_EDIT_HISTORY = 30;
export const MIN_CLIP_SECONDS = 0.5;

/** Explicit story setting, independent of the writer's nationality or language. */
export type StorySetting = {
  mode: "open" | "specific";
  country?: string;
  place?: string;
  surroundings?: string;
  culture?: string;
};

export type StudioState = {
  /** Unknown on historical timelines: never infer that an existing order is automatic. */
  timelineOrder?: "story" | "manual";
  storyQuality?: StoryQualityRecord[];
  storyRevisions?: StoryRevision[];
  pendingStoryRevision?: { baseRevision: number; revision: StoryRevision; authorizedSceneIds: string[] };
  activeStoryRefinement?: {
    id: string;
    evaluationId: string;
    baseRevision: number;
    createdAt: string;
    correctionIds: string[];
    sceneIds: string[];
  };
  shotVideoTakes?: ShotVideoTake[];
  shotEvaluations?: ShotEvaluation[];
  selectedShotVideos?: Record<string, string>;
  storyboards?: ShotStoryboard[];
  selectedStoryboards?: Record<string, string>;
  /** AI-derived suggestions; authored sourceScript and scene fields remain authoritative. */
  derivedStoryContext?: { relationships: string[]; motivations: string[]; progression: string[]; locations: string[]; props: string[]; wardrobe: string[]; continuity: string[] };
  /** 1 is the conversational studio's shape; 2 adds the four-step workflow. */
  version: 1 | 2;
  revision: number;
  /** Four-step workflow state. */
  step?: FilmStep;
  /** Saved decisions completed or explicitly left open by the writer. */
  completedDecisions?: string[];
  language?: FilmLanguage;
  assist?: FilmAssist;
  format?: FilmFormat;
  visualStyle?: string;
  visualBible?: FilmVisualBible;
  visualBibleSource?: "setup" | "manual";
  sourceScript?: string;
  scriptPresentation?: "story" | "narrated-captions" | "cast-script";
  scriptDelivery?: "alternating" | "together";
  /** Retains a previously authored script when the writer switches to an idea. */
  storyInputMode?: "idea" | "script";
  /** Writer's rough starting idea, kept when a generated script refines the premise. */
  roughIdea?: string;
  creativeBrief?: CreativeBrief;
  setting?: StorySetting;
  /**
   * Story size chosen in Setup. Unset means Omni decides. Characters the user
   * names in Setup live in `characters`; this count includes them.
   */
  storyPlan?: StoryPlan;
  /**
   * Who fills scene details: Omni on the backend, or the writer page by page.
   * Unset until the writer chooses.
   */
  directionMode?: "omni" | "director";
  /** The last "Let Omni do it" run, so a retried request is not applied twice. */
  autoDirected?: { requestId: string; at: string; filled: number };
  /**
   * The one-time "Generate all N scenes now?" question after "Let Omni do it".
   * Request ids are fixed when it is offered, so answering Yes twice (a
   * refresh, a double click) can never queue a second paid render.
   */
  generateAllOffer?: { id: string; createdAt: string; requestIds: Record<string, string> };
  /** Replaced/deleted scenes retain their immutable media and IDs. */
  archivedScenes?: StudioScene[];
  /** Small deletion receipts prevent Undo or a late worker from restoring deleted media. */
  takeDeletions?: StudioTakeDeletion[];
  scriptUndo?: { kind?: "rebuild" | "sceneList" | "character"; scenes: StudioScene[]; characters: StudioCharacter[]; title: string; premise: string; world: string };
  /**
   * Default requested clip length in seconds. The effective value is resolved
   * through `lib/film/duration.ts`, which clamps it to what this deployment is
   * configured and validated for, so a project saved with a long clip does not
   * keep requesting one after the capability is switched back off.
   */
  clipSeconds?: number;
  /**
   * Timeline as edit instances. This is the field the four-step editor uses;
   * `timeline` and `edits` below are the v1 shape, kept only so the legacy
   * studio keeps compiling until it is removed.
   */
  clips?: TimelineClip[];
  /** Undefined preserves historical manual overlays; explicit choices affect presentation/export only. */
  filmSubtitles?: "with" | "without";
  history?: { past: EditSnapshot[]; future: EditSnapshot[] };
  /** Cached guided proposals, keyed by a context fingerprint. */
  suggestions?: Record<string, { choices: StudioChoice[]; createdAt: string }>;
  mode?: StudioMode;
  operation?: { id: string; startedAt: string };
  exports?: { id: string; url: string; name: string; createdAt: string; sourceSignature?: string }[];
  title: string;
  premise: string;
  world: string;
  characters: StudioCharacter[];
  scenes: StudioScene[];
  messages: StudioMessage[];
  /** @deprecated v1 shape. Superseded by `clips`; removed with the legacy UI. */
  timeline: string[];
  /** @deprecated v1 shape. Per-clip settings now live on each TimelineClip. */
  edits: Record<string, StudioEdit>;
  /** @deprecated v1 single-level undo. Superseded by `history`. */
  undoEdits?: Record<string, StudioEdit>;
  /** @deprecated v1 single-level undo. Superseded by `history`. */
  undoTimeline?: string[];
  renderJobs?: StudioRenderJob[];
};
export type StudioProject = { id: string; title: string; updatedAt: string };
export type SceneThread = {
  id: string;
  sceneId: string;
  title: string;
  parentTakeId?: string | null;
  parentJobId?: string | null;
};
export type SceneJob = {
  retryable?: boolean;
  id: string;
  sceneId: string;
  storyboardShotId?: string | null;
  shotVideoShotId?: string | null;
  correctionRequest?: boolean;
  hasProviderTake?: boolean;
  hasRetainedOutput?: boolean;
  hasInvalidProviderTake?: boolean;
  threadId: string;
  kind: "chat" | "image" | "video";
  status: string;
  phase: string;
  text: string;
  error?: string | null;
  cancelRequested: boolean;
  createdAt: string;
  dependsOnId?: string | null;
  result?: {
    reply?: string;
    choices?: StudioChoice[];
    take?: StudioTake;
    stale?: boolean;
    requirements?: string;
  } | null;
};
export const EMPTY_STUDIO: StudioState = {
  version: 1,
  revision: 0,
  language: "en",
  title: "Untitled story",
  premise: "",
  world: "",
  characters: [],
  scenes: [],
  messages: [],
  timeline: [],
  edits: {},
};
export const DEFAULT_STUDIO_EDIT: StudioEdit = {
  start: 0,
  end: 0,
  voiceDelay: 0,
  voiceVolume: 1,
  musicVolume: 0.2,
  videoVolume: 0,
};
export function sceneEdit(state: StudioState, sceneId: string): StudioEdit {
  const scene = state.scenes.find((item) => item.id === sceneId);
  const native = scene?.takes.find(
    (take) => take.id === scene.selectedVideoId,
  )?.nativeAudio;
  return {
    ...DEFAULT_STUDIO_EDIT,
    ...(native ? { videoVolume: 1, voiceVolume: 0, musicVolume: 0 } : {}),
    ...state.edits[sceneId],
  };
}

/** A legacy narrator marker: never spoken, never sent for generation. */
export function isNarratorDialogue(line: Pick<StudioDialogue, "id" | "character">) {
  return (
    /^(narrator|voiceover|voice over|narration)$/i.test((line.character || "").trim()) ||
    /-narration$/.test(line.id || "")
  );
}

/** Spoken lines only: narrator leftovers and blank lines never generate audio. */
export function spokenDialogue(scene: Pick<StudioScene, "dialogues">) {
  return scene.dialogues.filter((line) => line.text.trim() && !isNarratorDialogue(line));
}

export function dialogueSpeakerIds(line: Pick<StudioDialogue, "character" | "speakerIds">, characters: StudioCharacter[]) {
  if (line.speakerIds?.length) return [...new Set(line.speakerIds)];
  const matches = characters.filter(character => character.name === line.character);
  return matches.length === 1 ? [matches[0].id] : [];
}

export function dialogueSpeakerLabel(line: Pick<StudioDialogue, "character" | "speakerIds">, characters: StudioCharacter[]) {
  const ids = dialogueSpeakerIds(line, characters);
  return ids.length ? ids.map(id => characters.find(character => character.id === id)?.name ?? "Missing character").join(" & ") : line.character;
}

function clipFromLegacyScene(state: StudioState, sceneId: string): TimelineClip | null {
  const scene = state.scenes.find((item) => item.id === sceneId);
  const take = scene?.takes.find((item) => item.id === scene.selectedVideoId);
  if (!scene || !take) return null;
  const edit = state.edits?.[sceneId];
  const duration = take.duration || 0;
  const sourceOut = edit?.end || duration;
  return {
    id: `clip-${sceneId}`,
    sceneId,
    sourceTakeId: take.id,
    sourceIn: edit?.start || 0,
    // A v1 edit with no explicit end meant "to the end of the take".
    sourceOut: sourceOut > (edit?.start || 0) ? sourceOut : duration,
    // v1 stored the clip's own soundtrack level as videoVolume.
    clipVolume: edit ? edit.videoVolume : take.nativeAudio ? 1 : 0,
    ...(edit?.musicVolume !== undefined ? { musicVolume: edit.musicVolume } : {}),
    ...(edit?.fadeIn ? { fadeIn: edit.fadeIn } : {}),
    ...(edit?.fadeOut ? { fadeOut: edit.fadeOut } : {}),
    ...(edit?.texts?.length ? { texts: edit.texts } : {}),
  };
}

function derivedStep(state: StudioState): FilmStep {
  if (state.clips?.length) return "edit";
  const generated = state.scenes.some((scene) =>
    scene.takes.some((take) => take.kind === "video" && take.status === "complete"),
  );
  if (generated) return "generate";
  return state.scenes.length ? "script" : "setup";
}

/**
 * Brings any stored project up to the v2 shape without losing authored work.
 *
 * v1 projects keep their `timeline`/`edits` so the legacy studio still opens
 * them, and gain the `clips` the four-step editor reads. Legacy narrator lines
 * are left on the record but excluded from generation and playback elsewhere,
 * because a scene's description is often the only authored text it has.
 */
export function normalizeStudioState(raw: unknown): StudioState {
  const source = (raw && typeof raw === "object" ? raw : {}) as Partial<StudioState>;
  const state: StudioState = {
    ...structuredClone(EMPTY_STUDIO),
    ...source,
    scenes: (source.scenes || []).map((scene, sceneIndex) => ({
      ...scene,
      visualAction: scene.visualAction ?? scene.description ?? "",
      description: scene.description ?? scene.visualAction ?? "",
      takes: scene.takes || [],
      dialogues: (scene.dialogues || []).map((line, lineIndex) => ({
        ...line,
        id: line.id || `scene-${sceneIndex + 1}-line-${lineIndex + 1}`,
      })),
      // Beats are addressed by id for the same reason dialogue is: an edit
      // elsewhere in the scene must not change which beat a reference means.
      ...(scene.beats?.length
        ? {
            beats: scene.beats.map((beat, beatIndex) => ({
              ...beat,
              id: beat.id || `scene-${sceneIndex + 1}-beat-${beatIndex + 1}`,
            })),
          }
        : {}),
    })),
    characters: source.characters || [],
    messages: source.messages || [],
    timeline: source.timeline || [],
    edits: source.edits || {},
  };

  // Keep the retired value only so historical projects remain readable.
  state.language = state.language === "ur" ? "ur" : "en";
  state.assist = state.assist ?? "guided";
  state.format = state.format ?? "landscape";
  if (state.filmSubtitles !== "with" && state.filmSubtitles !== "without") delete state.filmSubtitles;

  if (!state.clips) {
    state.clips = state.timeline
      .map((sceneId) => clipFromLegacyScene(state, sceneId))
      .filter((clip): clip is TimelineClip => clip !== null);
  }
  state.history = state.history ?? { past: [], future: [] };
  state.step = state.step ?? derivedStep(state);
  state.version = 2;
  for (const deletion of state.takeDeletions ?? []) discardStudioTake(state, deletion.takeId);
  return state;
}

/** Remove a deliberately discarded source from saved and undoable views. */
export function discardStudioTake(state: StudioState, takeId: string) {
  for (const scene of [...state.scenes, ...(state.archivedScenes ?? []), ...(state.scriptUndo?.scenes ?? [])]) {
    scene.takes = (scene.takes ?? []).filter(take => take.id !== takeId);
    if (scene.selectedImageId === takeId) delete scene.selectedImageId;
    if (scene.selectedVideoId === takeId) delete scene.selectedVideoId;
  }
  state.clips = state.clips?.filter(clip => clip.sourceTakeId !== takeId);
  for (const snapshot of [...(state.history?.past ?? []), ...(state.history?.future ?? [])])
    snapshot.clips = snapshot.clips.filter(clip => clip.sourceTakeId !== takeId);
}
