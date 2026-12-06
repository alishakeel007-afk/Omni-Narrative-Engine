import { z } from "zod";
import { STORY_QUALITY_CRITERIA } from "./story-quality-policy";

const criterionIds = STORY_QUALITY_CRITERIA.map((criterion) => criterion.id) as [
  (typeof STORY_QUALITY_CRITERIA)[number]["id"],
  ...(typeof STORY_QUALITY_CRITERIA)[number]["id"][],
];

export const storySemanticResponseSchema = z.object({
  criteria: z.array(z.object({
    id: z.enum(criterionIds),
    rating: z.number().int().min(0).max(100),
    explanation: z.string().trim().min(1).max(1600),
    weaknesses: z.array(z.object({
      issue: z.string().trim().min(1).max(800),
      sceneIds: z.array(z.string().min(1).max(100)).max(12),
      excerpt: z.string().trim().min(1).max(400),
      severity: z.enum(["critical", "high", "medium", "low"]),
      improvement: z.string().trim().min(1).max(800),
    }).strict()).max(6),
  }).strict()).min(1).max(STORY_QUALITY_CRITERIA.length),
}).strict().superRefine((value, context) => {
  const ids = value.criteria.map((criterion) => criterion.id);
  if (new Set(ids).size !== ids.length) {
    context.addIssue({ code: "custom", path: ["criteria"], message: "Each criterion may appear only once." });
  }
});

export type StorySemanticResponse = z.infer<typeof storySemanticResponseSchema>;
