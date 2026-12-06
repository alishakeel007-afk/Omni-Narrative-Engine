import { readFileSync } from "node:fs";
import { join } from "path";

type EnvMap = Record<string, string>;

function loadLooseEnvFile(filename: string): EnvMap {
  try {
    const content = readFileSync(join(process.cwd(), filename), "utf8");
    return content.split(/\r?\n/).reduce<EnvMap>((accumulator, line) => {
      const trimmed = line.trim();

      if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) {
        return accumulator;
      }

      const [rawKey, ...valueParts] = trimmed.split("=");
      const value = valueParts.join("=").trim().replace(/^["']|["']$/g, "");
      accumulator[rawKey.trim().toLowerCase()] = value;
      return accumulator;
    }, {});
  } catch {
    return {};
  }
}

const localEnv = loadLooseEnvFile(".env.local");
const looseEnv = {
  ...loadLooseEnvFile(".env.example"),
  ...loadLooseEnvFile(".env"),
  ...localEnv
};

export function getEnvValue(names: string[]): string {
  for (const name of names) {
    // During local development an old shell credential must not silently mask
    // a newly edited .env.local key. Production retains deployment precedence.
    if (name === "GROQ_API_KEY" && process.env.NODE_ENV === "development" && localEnv.groq_api_key) {
      return localEnv.groq_api_key;
    }
    const runtimeValue = process.env[name];

    if (runtimeValue) {
      return runtimeValue;
    }

    const looseValue = looseEnv[name.toLowerCase()];

    if (looseValue) {
      return looseValue;
    }
  }

  return "";
}
