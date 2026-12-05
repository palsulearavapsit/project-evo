import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { sanitizePathComponent } from "../../../core-fs/src/index.js";
import {
  calculateSafeModelMemoryBudget,
  detectHardwareProfile,
  explainOllamaModelRecommendation,
  recommendOllamaModel,
  selectClosestInstalledModel,
  type HardwareProfile
} from "../setup/hardware.js";
import { getInstalledOllamaModels, OllamaUnavailableError, pullOllamaModel } from "../setup/ollama.js";

const namingSchema = z.object({
  directories: z.enum(["kebab-case", "snake_case"]).optional(),
  files: z.enum(["kebab-case", "snake_case"]).optional()
});

const configSchema = z.object({
  namingConventions: namingSchema.optional(),
  providerTimeoutMs: z.number().int().nonnegative().optional(),
  provider: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  baseUrl: z.string().url().optional(),
  approvalMode: z.enum(["default", "strict", "auto"]).optional()
}).passthrough();

export const DEFAULT_PROVIDER_TIMEOUT_MS = 0;

export interface NamingConventions {
  directories: "kebab-case" | "snake_case";
  files: "kebab-case" | "snake_case";
}

export interface EvoConfig {
  namingConventions: NamingConventions;
  providerTimeoutMs: number;
  provider?: string;
  model?: string;
  baseUrl?: string;
  approvalMode?: "default" | "strict" | "auto";
}

const defaultNamingConventions: NamingConventions = {
  directories: "kebab-case",
  files: "snake_case"
};

export async function loadEvoConfig(options: { home?: string; cwd?: string } = {}): Promise<EvoConfig> {
  const home = options.home ?? os.homedir();
  const cwd = options.cwd ?? process.cwd();
  const configFiles = [
    path.join(home, ".evo", "config.json"),
    path.join(cwd, ".evorc.json")
  ];
  const namingConventions = { ...defaultNamingConventions };
  let providerTimeoutMs = DEFAULT_PROVIDER_TIMEOUT_MS;
  let provider: string | undefined;
  let model: string | undefined;
  let baseUrl: string | undefined;
  let approvalMode: EvoConfig["approvalMode"];

  for (const configFile of configFiles) {
    let text: string;
    try {
      text = await readFile(configFile, "utf8");
    } catch (error) {
      if (isNotFound(error)) {
        continue;
      }
      throw error;
    }

    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (error) {
      throw new Error(`Invalid JSON in ${configFile}: ${error instanceof Error ? error.message : String(error)}`);
    }
    const parsed = configSchema.safeParse(raw);
    if (!parsed.success) {
      throw new Error(`Invalid Evo configuration in ${configFile}: ${parsed.error.message}`);
    }
    Object.assign(namingConventions, parsed.data.namingConventions);
    if (parsed.data.providerTimeoutMs !== undefined) {
      providerTimeoutMs = parsed.data.providerTimeoutMs;
    }
    provider = parsed.data.provider ?? provider;
    model = parsed.data.model ?? model;
    baseUrl = parsed.data.baseUrl ?? baseUrl;
    approvalMode = parsed.data.approvalMode ?? approvalMode;
  }

  return {
    namingConventions,
    providerTimeoutMs,
    ...(provider ? { provider } : {}),
    ...(model ? { model } : {}),
    ...(baseUrl ? { baseUrl } : {}),
    ...(approvalMode ? { approvalMode } : {})
  };
}

export async function hasGlobalEvoConfig(home = os.homedir()): Promise<boolean> {
  try {
    await access(path.join(home, ".evo", "config.json"));
    return true;
  } catch (error) {
    if (isNotFound(error)) {
      return false;
    }
    throw error;
  }
}

export async function saveEvoConfig(
  settings: Pick<EvoConfig, "provider" | "model" | "baseUrl" | "approvalMode">,
  home = os.homedir()
): Promise<string> {
  const directory = path.join(home, ".evo");
  const configPath = path.join(directory, "config.json");
  let existing: Record<string, unknown> = {};
  try {
    const raw: unknown = JSON.parse(await readFile(configPath, "utf8"));
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      throw new Error(`Invalid Evo configuration in ${configPath}: expected an object.`);
    }
    existing = raw as Record<string, unknown>;
  } catch (error) {
    if (!isNotFound(error)) {
      if (error instanceof SyntaxError) {
        throw new Error(`Invalid JSON in ${configPath}: ${error.message}`, { cause: error });
      }
      throw error;
    }
  }
  const parsed = configSchema.safeParse({ ...existing, ...settings });
  if (!parsed.success) {
    throw new Error(`Invalid Evo configuration: ${parsed.error.message}`);
  }
  await mkdir(directory, { recursive: true });
  await writeFile(configPath, `${JSON.stringify({ ...existing, ...settings }, null, 2)}\n`, "utf8");
  return configPath;
}

export async function runConfigWizard(
  ask: (prompt: string) => Promise<string>,
  options: { home?: string; auto?: boolean; hardwareProfile?: HardwareProfile } = {}
): Promise<string> {
  const home = options.home ?? os.homedir();
  const current = await loadEvoConfig({ home });
  const provider = process.env.EVO_PROVIDER ?? current.provider ?? "ollama";
  const approvalMode = current.approvalMode ?? "default";

  console.log("Configure Evo locally. API keys are not saved; keep using EVO_API_KEY/OPENAI_API_KEY.");
  if (options.auto) {
    const hardwareProfile = options.hardwareProfile ?? await detectHardwareProfile();
    const isOllama = provider.toLowerCase() === "ollama";
    const inventory = isOllama ? await loadOllamaInventory() : undefined;
    const recommendation = isOllama
      ? recommendOllamaModel(hardwareProfile, inventory?.models ?? [])
      : undefined;
    if (recommendation) {
      console.log(`Model selection: ${explainOllamaModelRecommendation(recommendation)}`);
    }
    const model = process.env.EVO_MODEL
      ?? recommendation?.model
      ?? current.model
      ?? "gpt-4o-mini";
    const baseUrl = process.env.EVO_BASE_URL
      ?? current.baseUrl
      ?? (isOllama ? "http://localhost:11434/v1" : "https://api.openai.com/v1");
    const selectedModel = isOllama
      ? await chooseAvailableOllamaModel(model, ask, inventory, hardwareProfile)
      : model;
    const configPath = await saveEvoConfig({
      provider,
      model: selectedModel,
      baseUrl,
      approvalMode
    }, home);
    console.log(`Saved Evo configuration to ${configPath}.`);
    return configPath;
  }

  const configuredProvider = (await ask(`Provider [${provider}]: `)).trim() || provider;
  const sameProvider = !current.provider || configuredProvider.toLowerCase() === current.provider.toLowerCase();
  const isOllama = configuredProvider.toLowerCase() === "ollama";
  const hardwareProfile = isOllama
    ? options.hardwareProfile ?? await detectHardwareProfile()
    : undefined;
  const inventory = isOllama ? await loadOllamaInventory() : undefined;
  const recommendation = isOllama && hardwareProfile
    ? recommendOllamaModel(hardwareProfile, inventory?.models ?? [])
    : undefined;
  if (recommendation) {
    console.log(`Model selection: ${explainOllamaModelRecommendation(recommendation)}`);
  }
  const suggestedModel = recommendation?.model ?? "gpt-4o-mini";
  const model = (sameProvider ? current.model : undefined)
    ?? process.env.EVO_MODEL
    ?? suggestedModel;
  const baseUrl = (sameProvider ? current.baseUrl : undefined)
    ?? process.env.EVO_BASE_URL
    ?? (isOllama ? "http://localhost:11434/v1" : "https://api.openai.com/v1");
  const configuredModel = (await ask(`Model [${model}]: `)).trim() || model;
  const configuredBaseUrl = (await ask(`Base URL [${baseUrl}]: `)).trim() || baseUrl;
  const configuredApprovalMode = (await ask(`Approval mode (default/strict/auto) [${approvalMode}]: `)).trim() || approvalMode;
  const parsedApprovalMode = z.enum(["default", "strict", "auto"]).safeParse(configuredApprovalMode);
  if (!parsedApprovalMode.success) {
    throw new Error(`Approval mode must be default, strict, or auto; received ${configuredApprovalMode}.`);
  }
  const selectedModel = isOllama && hardwareProfile
    ? await chooseAvailableOllamaModel(configuredModel, ask, inventory, hardwareProfile)
    : configuredModel;
  const configPath = await saveEvoConfig({
    provider: configuredProvider,
    model: selectedModel,
    baseUrl: configuredBaseUrl,
    approvalMode: parsedApprovalMode.data
  }, home);
  console.log(`Saved Evo configuration to ${configPath}.`);
  return configPath;
}

async function chooseAvailableOllamaModel(
  model: string,
  ask: (prompt: string) => Promise<string>,
  knownInventory?: OllamaInventory,
  hardwareProfile?: HardwareProfile
): Promise<string> {
  const inventory = knownInventory ?? await loadOllamaInventory();
  if (!inventory.reachable) {
    if (inventory.error) {
      console.log(inventory.error);
    }
    return model;
  }
  const installedModels = inventory.models;
  const installed = installedModels.find((candidate) => candidate.name.toLowerCase() === model.toLowerCase());
  if (installed) {
    return installed.name;
  }

  const answer = (await ask(`Model ${model} is not pulled in Ollama. Pull it now? [Y/n]: `)).trim().toLowerCase();
  if (!answer || answer === "y" || answer === "yes") {
    await pullOllamaModel(model);
    return model;
  }
  const memoryBudget = hardwareProfile ? calculateSafeModelMemoryBudget(hardwareProfile) : Number.POSITIVE_INFINITY;
  const fittingToolModels = installedModels.filter((candidate) =>
    candidate.capabilities?.includes("tools")
    && typeof candidate.size === "number"
    && candidate.size <= memoryBudget);
  const closest = selectClosestInstalledModel(model, fittingToolModels);
  if (!closest) {
    throw new Error(`No installed tool-capable Ollama model fits the detected memory budget. Run \`ollama pull ${model}\` or select another model.`);
  }
  console.log(`Using installed model ${closest.name} instead of ${model}.`);
  return closest.name;
}

interface OllamaInventory {
  models: Awaited<ReturnType<typeof getInstalledOllamaModels>>;
  reachable: boolean;
  error?: string;
}

async function loadOllamaInventory(): Promise<OllamaInventory> {
  try {
    return { models: await getInstalledOllamaModels(), reachable: true };
  } catch (error) {
    if (error instanceof OllamaUnavailableError) {
      return { models: [], reachable: false, error: error.message };
    }
    throw error;
  }
}

export function normalizeName(
  value: string,
  kind: "directories" | "files",
  _conventions: NamingConventions = defaultNamingConventions,
  platform: NodeJS.Platform = process.platform
): string {
  if (!value) {
    throw new Error(`A ${kind === "directories" ? "directory" : "file"} name cannot be empty.`);
  }
  return sanitizePathComponent(value, platform);
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
