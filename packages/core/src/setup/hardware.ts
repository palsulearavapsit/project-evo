import { execFile as execFileCallback } from "node:child_process";
import os from "node:os";
import { promisify } from "node:util";
import { findPreferredFineTunedOllamaModel } from "./ollama.js";

const execFile = promisify(execFileCallback);
const GIB = 1024 ** 3;

export interface HardwareProfile {
  totalMemoryBytes: number;
  gpuVramBytes?: number;
  unifiedMemoryBytes?: number;
}

export interface OllamaModel {
  name: string;
  size?: number;
  details?: {
    parameter_size?: string;
  };
  capabilities?: string[];
}

export type TargetParameterTier = 3 | 8 | 14 | 30;

export interface OllamaModelRecommendation {
  model: string;
  source: "installed" | "suggested";
  memoryBudgetBytes: number;
  targetParameterTier: TargetParameterTier;
  modelSizeBytes?: number;
  parameterSize?: string;
}

export async function detectHardwareProfile(): Promise<HardwareProfile> {
  const profile: HardwareProfile = { totalMemoryBytes: os.totalmem() };

  if (process.platform === "darwin") {
    const appleSilicon = process.arch === "arm64"
      || (await readMemoryBytes("sysctl", ["-n", "hw.optional.arm64"])) === 1;
    if (appleSilicon) {
      const unifiedMemory = await readMemoryBytes("sysctl", ["-n", "hw.memsize"]);
      if (unifiedMemory !== undefined) {
        profile.unifiedMemoryBytes = unifiedMemory;
      }
    }
    return profile;
  }

  if (process.platform === "win32" || process.platform === "linux") {
    const output = await readCommandOutput("nvidia-smi", [
      "--query-gpu=memory.total",
      "--format=csv,noheader,nounits"
    ]);
    const capacities = output
      ?.split(/\r?\n/)
      .map((value) => Number.parseFloat(value.trim()))
      .filter((value) => Number.isFinite(value) && value > 0);
    if (capacities?.length) {
      profile.gpuVramBytes = Math.max(...capacities) * 1024 ** 2;
    }
  }

  return profile;
}

export function calculateSafeModelMemoryBudget(profile: HardwareProfile): number {
  if (profile.gpuVramBytes !== undefined && profile.gpuVramBytes > 0) {
    return Math.floor(profile.gpuVramBytes * 0.8);
  }
  const availableMemory = profile.unifiedMemoryBytes ?? profile.totalMemoryBytes;
  return Math.floor(availableMemory * 0.5);
}

export function calculateTargetParameterTier(memoryBudgetBytes: number): TargetParameterTier {
  const budgetGiB = memoryBudgetBytes / GIB;
  if (budgetGiB < 5) return 3;
  if (budgetGiB < 9) return 8;
  if (budgetGiB < 18) return 14;
  return 30;
}

export function recommendOllamaModel(
  profile: HardwareProfile,
  installedModels: OllamaModel[] = []
): OllamaModelRecommendation {
  const memoryBudgetBytes = calculateSafeModelMemoryBudget(profile);
  const targetParameterTier = calculateTargetParameterTier(memoryBudgetBytes);
  const preferredFineTunedModel = findPreferredFineTunedOllamaModel(installedModels);
  if (preferredFineTunedModel) {
    return {
      model: preferredFineTunedModel.name,
      source: "installed",
      memoryBudgetBytes,
      targetParameterTier,
      modelSizeBytes: preferredFineTunedModel.size,
      ...(preferredFineTunedModel.details?.parameter_size
        ? { parameterSize: preferredFineTunedModel.details.parameter_size }
        : {})
    };
  }
  const fittingModels = installedModels.filter((model) =>
    model.capabilities?.includes("tools")
    && typeof model.size === "number"
    && Number.isFinite(model.size)
    && model.size > 0
    && model.size <= memoryBudgetBytes);
  fittingModels.sort((first, second) =>
    (parameterCount(second.details?.parameter_size ?? second.name) ?? 0)
      - (parameterCount(first.details?.parameter_size ?? first.name) ?? 0)
    || (second.size ?? 0) - (first.size ?? 0)
    || first.name.localeCompare(second.name));
  const selectedModel = fittingModels[0];
  if (selectedModel) {
    return {
      model: selectedModel.name,
      source: "installed",
      memoryBudgetBytes,
      targetParameterTier,
      modelSizeBytes: selectedModel.size,
      ...(selectedModel.details?.parameter_size
        ? { parameterSize: selectedModel.details.parameter_size }
        : {})
    };
  }

  const suggestedModels: Record<TargetParameterTier, string> = {
    3: "llama3.2:3b",
    8: "llama3.1:8b",
    14: "qwen3:14b",
    30: "qwen3-coder:30b"
  };
  return {
    model: suggestedModels[targetParameterTier],
    source: "suggested",
    memoryBudgetBytes,
    targetParameterTier
  };
}

export function explainOllamaModelRecommendation(recommendation: OllamaModelRecommendation): string {
  const budget = formatGiB(recommendation.memoryBudgetBytes);
  if (recommendation.source === "installed") {
    const modelSize = recommendation.modelSizeBytes === undefined
      ? "unknown-size"
      : `${formatGiB(recommendation.modelSizeBytes)} GB`;
    const parameterSize = recommendation.parameterSize ? ` (${recommendation.parameterSize})` : "";
    return `Ollama reports tool support; the installed model${parameterSize} is ${modelSize} and fits within the ${budget} GB safe memory budget. It is the largest fitting tool-capable option by parameter count.`;
  }
  const article = recommendation.targetParameterTier === 8 ? "an" : "a";
  return `No installed tool-capable model fits within the ${budget} GB safe memory budget. Evo therefore suggests ${article} ${recommendation.targetParameterTier}B target tier.`;
}

export function selectOllamaModel(profile: HardwareProfile, installedModels: OllamaModel[] = []): string {
  return recommendOllamaModel(profile, installedModels).model;
}

export function selectClosestInstalledModel(
  targetModel: string,
  installedModels: OllamaModel[]
): OllamaModel | undefined {
  if (!installedModels.length) {
    return undefined;
  }
  const targetName = targetModel.trim().toLowerCase();
  const exactMatch = installedModels.find((model) => model.name.toLowerCase() === targetName);
  if (exactMatch) {
    return exactMatch;
  }

  const targetSize = parameterCount(targetModel);
  return [...installedModels].sort((first, second) => {
    const firstSize = parameterCount(first.details?.parameter_size ?? first.name);
    const secondSize = parameterCount(second.details?.parameter_size ?? second.name);
    if (targetSize === undefined) {
      return first.name.localeCompare(second.name);
    }
    const firstDistance = firstSize === undefined ? Number.POSITIVE_INFINITY : Math.abs(firstSize - targetSize);
    const secondDistance = secondSize === undefined ? Number.POSITIVE_INFINITY : Math.abs(secondSize - targetSize);
    if (firstDistance !== secondDistance) {
      return firstDistance - secondDistance;
    }
    return first.name.localeCompare(second.name);
  })[0];
}

function parameterCount(value: string): number | undefined {
  const match = /(?:^|[:\s-])(\d+(?:\.\d+)?)\s*b(?:$|[^a-z])/i.exec(value);
  return match ? Number(match[1]) : undefined;
}

function formatGiB(bytes: number): string {
  return (bytes / GIB).toFixed(1);
}

async function readMemoryBytes(command: string, args: string[]): Promise<number | undefined> {
  const output = await readCommandOutput(command, args);
  const memoryBytes = Number.parseInt(output?.trim() ?? "", 10);
  return Number.isFinite(memoryBytes) && memoryBytes > 0 ? memoryBytes : undefined;
}

async function readCommandOutput(command: string, args: string[]): Promise<string | undefined> {
  try {
    const result = await execFile(command, args, { timeout: 3_000, windowsHide: true });
    return result.stdout;
  } catch {
    return undefined;
  }
}
