import type { ClipSegmenter } from "../ports.ts";
import { HybridViralSegmenter } from "./hybrid-viral.ts";
import {
  LlmSegmentationError,
  LlmSemanticSegmenter,
  OpenAiCompatibleLlmClient,
  type OpenAiCompatibleConfig,
} from "./llm-semantic.ts";
import { PauseSemanticSegmenter } from "./pause-semantic.ts";
import { ViralHeuristicSegmenter } from "./viral-heuristic.ts";

export type SegmenterMode = "auto" | "hybrid" | "viral" | "llm" | "pause";

const GEMINI_OPENAI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai";
const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";

function readNonEmptyEnv(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const value = env[key]?.trim();
  return value && value.length > 0 ? value : undefined;
}

export function parseSegmenterMode(value: string | undefined): SegmenterMode {
  if (
    value === "auto" ||
    value === "hybrid" ||
    value === "viral" ||
    value === "llm" ||
    value === "pause"
  ) {
    return value;
  }
  throw new Error(`Invalid --segmenter: ${value ?? "<missing>"}`);
}

/**
 * Resolves OpenAI-compatible LLM credentials from environment variables.
 *
 * Priority order:
 * 1. Explicit `LLM_API_KEY` (with `LLM_BASE_URL`, `LLM_MODEL`)
 * 2. `GEMINI_API_KEY` (fast Gemini Flash Lite OpenAI-compatible endpoint)
 * 3. `OPENAI_API_KEY` (with `LLM_BASE_URL ?? OPENAI_BASE_URL`, `LLM_MODEL ?? OPENAI_MODEL`)
 */
export function resolveLlmConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): OpenAiCompatibleConfig | null {
  const llmApiKey = readNonEmptyEnv(env, "LLM_API_KEY");
  const llmBaseUrl = readNonEmptyEnv(env, "LLM_BASE_URL");
  const llmModel = readNonEmptyEnv(env, "LLM_MODEL");

  if (llmApiKey !== undefined) {
    return {
      apiKey: llmApiKey,
      ...(llmBaseUrl !== undefined ? { baseUrl: llmBaseUrl } : {}),
      ...(llmModel !== undefined ? { model: llmModel } : {}),
    };
  }

  const geminiApiKey = readNonEmptyEnv(env, "GEMINI_API_KEY");
  if (geminiApiKey !== undefined) {
    return {
      apiKey: geminiApiKey,
      baseUrl: GEMINI_OPENAI_BASE_URL,
      model: llmModel ?? DEFAULT_GEMINI_MODEL,
    };
  }

  const openAiApiKey = readNonEmptyEnv(env, "OPENAI_API_KEY");
  if (openAiApiKey !== undefined) {
    const baseUrl = llmBaseUrl ?? readNonEmptyEnv(env, "OPENAI_BASE_URL");
    const model = llmModel ?? readNonEmptyEnv(env, "OPENAI_MODEL");
    return {
      apiKey: openAiApiKey,
      ...(baseUrl !== undefined ? { baseUrl } : {}),
      ...(model !== undefined ? { model } : {}),
    };
  }

  return null;
}

export function createSegmenter(
  mode: SegmenterMode,
  env: NodeJS.ProcessEnv = process.env,
): ClipSegmenter {
  switch (mode) {
    case "pause":
      return new PauseSemanticSegmenter();
    case "viral":
      return new ViralHeuristicSegmenter();
    case "llm": {
      const config = resolveLlmConfigFromEnv(env);
      if (!config) {
        throw new LlmSegmentationError(
          "LLM segmenter requires LLM_API_KEY, GEMINI_API_KEY, or OPENAI_API_KEY",
        );
      }
      return new LlmSemanticSegmenter(new OpenAiCompatibleLlmClient(config));
    }
    case "hybrid": {
      const config = resolveLlmConfigFromEnv(env);
      if (!config) {
        throw new LlmSegmentationError(
          "Hybrid segmenter requires LLM_API_KEY, GEMINI_API_KEY, or OPENAI_API_KEY",
        );
      }
      return new HybridViralSegmenter(new OpenAiCompatibleLlmClient(config));
    }
    case "auto": {
      const heuristic = new ViralHeuristicSegmenter();
      const config = resolveLlmConfigFromEnv(env);
      if (!config) {
        return heuristic;
      }
      return new HybridViralSegmenter(new OpenAiCompatibleLlmClient(config), heuristic, heuristic);
    }
    default: {
      const _exhaustive: never = mode;
      throw new Error(`Unhandled segmenter mode: ${String(_exhaustive)}`);
    }
  }
}
