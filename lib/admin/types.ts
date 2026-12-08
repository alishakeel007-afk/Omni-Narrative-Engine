export type MetricDistribution = { total: number; counts: Record<string, number> };
export type LatencyMetric = { count: number; averageMs: number | null; p50Ms: number | null; p95Ms: number | null };
export type ScoreMetric = { count: number; average: number | null; minimum: number | null; maximum: number | null };

export type AdminRequestRow = {
  id: string;
  workspaceId: string;
  workspaceTitle: string;
  kind: string;
  target: "storyboard" | "shot-video" | "legacy" | "chat" | "shot-evaluation" | "story-review" | "export";
  provider: string | null;
  status: string;
  phase: string;
  createdAt: string;
  updatedAt: string;
  latencyMs: number | null;
  attempts: number;
  error: string | null;
  costUsd: number | null;
  costEstimate: import("./modal-cost").ModalCostEstimate | null;
  credits: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  executionSeconds: number | null;
};

export type AdminWorkspaceRow = {
  id: string;
  ownerId: string;
  title: string;
  revision: number;
  updatedAt: string;
  scenes: number;
  plannedShots: number;
  storyboards: number;
  videos: number;
  selectedVideos: number;
  evaluations: number;
  exports: number;
};

export type AdminOverview = {
  generatedAt: string;
  scope: { jobsLoaded: number; jobsTotal: number; jobsTruncated: boolean; workspacesLoaded: number };
  generation: {
    jobs: MetricDistribution;
    kinds: MetricDistribution;
    targets: MetricDistribution;
    phases: MetricDistribution;
    providers: MetricDistribution;
    active: number;
    terminal: number;
    successful: number;
    failed: number;
    successRate: number | null;
    latency: LatencyMetric;
    latencyByKind: Record<string, LatencyMetric>;
  };
  media: { workspaces: number; scenes: number; plannedShots: number; storyboards: number; videos: number; selectedVideos: number; exports: number };
  evaluation: {
    evaluations: MetricDistribution;
    face: MetricDistribution;
    wardrobe: MetricDistribution;
    faceSimilarity: ScoreMetric;
    wardrobeEvidenceScore: ScoreMetric;
    duration: LatencyMetric;
    evaluatedVideos: number;
    totalVideos: number;
    coverage: number | null;
    policyVersions: MetricDistribution;
    modelVersions: MetricDistribution;
  };
  usage: {
    recordedCostUsd: number;
    jobsWithCost: number;
    estimatedCostUsd: number;
    jobsWithEstimatedCost: number;
    jobsWithLifecycleCost: number;
    jobsWithOtherCost: number;
    costEstimateNote: string;
    timingLookups: { attempted: number; recovered: number; unavailable: number; remaining: number };
    jobsWithCredits: number;
    recordedCredits: number;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    jobsWithTokens: number;
    unreportedCostJobs: number;
    balance: null;
    balanceReason: string;
  };
  requests: AdminRequestRow[];
  workspaces: AdminWorkspaceRow[];
};

