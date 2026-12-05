import type { OllamaModel } from "./hardware.js";

export const OLLAMA_API_URL = "http://localhost:11434/api";

export function findPreferredFineTunedOllamaModel(models: OllamaModel[]): OllamaModel | undefined {
  const preferredNames = new Set(["palsulearav934/evo-coder:7b", "evo-coder:7b"]);
  return models.find((model) => preferredNames.has(model.name.trim().toLowerCase()));
}

export class OllamaUnavailableError extends Error {
  constructor() {
    super("Ollama is not reachable at http://localhost:11434. Start Ollama and try again.");
    this.name = "OllamaUnavailableError";
  }
}

export async function getInstalledOllamaModels(fetcher: typeof fetch = fetch): Promise<OllamaModel[]> {
  let response: Response;
  try {
    response = await fetcher(`${OLLAMA_API_URL}/tags`, { signal: AbortSignal.timeout(2_000) });
  } catch {
    throw new OllamaUnavailableError();
  }
  if (!response.ok) {
    throw new Error(`Ollama model-list request failed with HTTP ${response.status}.`);
  }
  const payload: unknown = await response.json();
  if (typeof payload !== "object" || payload === null || !("models" in payload) || !Array.isArray(payload.models)) {
    throw new Error("Ollama returned an invalid model list.");
  }
  const models = payload.models.filter(isOllamaModel);
  return Promise.all(models.map((model) => inspectOllamaModel(model, fetcher)));
}

async function inspectOllamaModel(model: OllamaModel, fetcher: typeof fetch): Promise<OllamaModel> {
  let response: Response;
  try {
    response = await fetcher(`${OLLAMA_API_URL}/show`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: model.name }),
      signal: AbortSignal.timeout(2_000)
    });
  } catch (error) {
    throw new Error(`Could not inspect installed Ollama model ${model.name}.`, { cause: error });
  }
  if (!response.ok) {
    throw new Error(`Ollama model inspection failed for ${model.name} with HTTP ${response.status}.`);
  }
  const payload: unknown = await response.json();
  if (typeof payload !== "object" || payload === null) {
    throw new Error(`Ollama returned invalid inspection data for ${model.name}.`);
  }
  const details = "details" in payload && typeof payload.details === "object" && payload.details !== null
    ? payload.details
    : undefined;
  const parameterSize = details && "parameter_size" in details && typeof details.parameter_size === "string"
    ? details.parameter_size
    : model.details?.parameter_size;
  const capabilities = "capabilities" in payload && Array.isArray(payload.capabilities)
    ? payload.capabilities.filter((capability): capability is string => typeof capability === "string")
    : [];
  return {
    ...model,
    ...(parameterSize ? { details: { ...model.details, parameter_size: parameterSize } } : {}),
    capabilities
  };
}

export async function isOllamaReachable(fetcher: typeof fetch = fetch): Promise<boolean> {
  try {
    const response = await fetcher(`${OLLAMA_API_URL}/tags`, { signal: AbortSignal.timeout(1_500) });
    return response.ok;
  } catch {
    return false;
  }
}

export async function pullOllamaModel(
  model: string,
  onProgress: (message: string) => void = (message) => console.log(message),
  fetcher: typeof fetch = fetch
): Promise<void> {
  let response: Response;
  try {
    response = await fetcher(`${OLLAMA_API_URL}/pull`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: model, stream: true })
    });
  } catch (error) {
    throw new Error(`Could not connect to Ollama to pull ${model}. Start Ollama and retry.`, { cause: error });
  }
  if (!response.ok) {
    throw new Error(`Ollama model pull failed with HTTP ${response.status}.`);
  }
  if (!response.body) {
    throw new Error("Ollama returned no progress stream while pulling the model.");
  }

  onProgress(`Pulling ${model} from Ollama...`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  let lastProgress = "";
  let completed = false;
  while (true) {
    const { done, value } = await reader.read();
    pending += decoder.decode(value, { stream: !done });
    const lines = pending.split(/\r?\n/);
    pending = lines.pop() ?? "";
    for (const line of lines) {
      const progress = reportPullProgress(line, onProgress, lastProgress);
      lastProgress = progress.display;
      completed ||= progress.completed;
    }
    if (done) {
      if (pending.trim()) {
        const progress = reportPullProgress(pending, onProgress, lastProgress);
        completed ||= progress.completed;
      }
      break;
    }
  }
  if (!completed) {
    throw new Error(`Ollama ended the pull stream before confirming ${model} was installed.`);
  }
}

function reportPullProgress(
  line: string,
  onProgress: (message: string) => void,
  previousProgress: string
): { display: string; completed: boolean } {
  if (!line.trim()) {
    return { display: previousProgress, completed: false };
  }
  let event: unknown;
  try {
    event = JSON.parse(line);
  } catch (error) {
    throw new Error("Ollama returned invalid model-pull progress data.", { cause: error });
  }
  if (typeof event !== "object" || event === null) {
    throw new Error("Ollama returned invalid model-pull progress data.");
  }
  if ("error" in event && typeof event.error === "string") {
    throw new Error(`Ollama could not pull the model: ${event.error}`);
  }
  const status = "status" in event && typeof event.status === "string" ? event.status : "Downloading";
  const total = "total" in event && typeof event.total === "number" ? event.total : undefined;
  const completed = "completed" in event && typeof event.completed === "number" ? event.completed : undefined;
  const percent = total !== undefined && total > 0 && completed !== undefined
    ? Math.max(0, Math.min(100, Math.floor((completed / total) * 100)))
    : undefined;
  const bar = percent === undefined
    ? status
    : `${status} [${"#".repeat(Math.floor(percent / 5))}${"-".repeat(20 - Math.floor(percent / 5))}] ${percent}%`;
  const done = status.toLowerCase() === "success";
  if (bar !== previousProgress) {
    onProgress(bar);
  }
  return {
    display: bar,
    completed: done
  };
}

function isOllamaModel(value: unknown): value is OllamaModel {
  if (typeof value !== "object" || value === null || !("name" in value) || typeof value.name !== "string") {
    return false;
  }
  if ("size" in value && typeof value.size !== "number") {
    return false;
  }
  if (!("details" in value)) {
    return true;
  }
  if (typeof value.details !== "object" || value.details === null) {
    return false;
  }
  return !("parameter_size" in value.details) || typeof value.details.parameter_size === "string";
}
