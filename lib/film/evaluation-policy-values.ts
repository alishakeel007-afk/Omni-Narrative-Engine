/** Provisional policy values shared by server validation and client reports. */
export const EVALUATION_POLICY_VALUES = {
  version: "provisional-1", faceAcceptance: 0.7, wardrobeAcceptance: 0.65,
  correctionSuggestion: 0.6, maxAutomaticCreativeRegenerations: 0, maxSampledFrames: 3,
} as const;
