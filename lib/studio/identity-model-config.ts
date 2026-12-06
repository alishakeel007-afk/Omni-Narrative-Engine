export type IdentityModelConfig = { endpoint: URL; token: string; timeoutMs: number; modelVersion: string; preprocessingVersion: string; local: boolean };

/** Read server-only configuration without creating a database or model connection. */
export function identityModelConfiguration(env: NodeJS.ProcessEnv = process.env): { config?: IdentityModelConfig; reason: string } {
  if (env.STUDIO_IDENTITY_MODEL_ENABLED !== "true") return { reason: "The face identity model is not configured." };
  const modelVersion = env.STUDIO_IDENTITY_MODEL_VERSION?.trim();
  const preprocessingVersion = env.STUDIO_IDENTITY_PREPROCESSING_VERSION?.trim();
  const token = env.STUDIO_IDENTITY_MODEL_TOKEN?.trim();
  let endpoint: URL;
  try { endpoint = new URL(env.STUDIO_IDENTITY_MODEL_URL || ""); } catch { return { reason: "Face model configuration is incomplete or invalid." }; }
  const local = ["development", "test"].includes(env.NODE_ENV || "") && env.STUDIO_IDENTITY_ALLOW_LOCAL === "true" && ["localhost", "127.0.0.1"].includes(endpoint.hostname) && endpoint.protocol === "http:";
  const timeoutMs = Number(env.STUDIO_IDENTITY_TIMEOUT_MS || "15000");
  if ((!local && endpoint.protocol !== "https:") || endpoint.username || endpoint.password || endpoint.hash || endpoint.search || !token || /[\r\n]/.test(token) || !modelVersion || modelVersion.length > 120 || !preprocessingVersion || preprocessingVersion.length > 120 || env.STUDIO_IDENTITY_CONTRACT_VERSION !== "identity-inference-v1" || !Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 30000)
    return { reason: "Face model configuration is incomplete or invalid." };
  return { config: { endpoint, token, timeoutMs, modelVersion, preprocessingVersion, local }, reason: "" };
}
