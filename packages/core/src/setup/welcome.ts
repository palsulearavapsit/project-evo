import {
  calculateSafeModelMemoryBudget,
  explainOllamaModelRecommendation,
  recommendOllamaModel,
  type HardwareProfile,
  type OllamaModel
} from "./hardware.js";
import { getInstalledOllamaModels, OllamaUnavailableError } from "./ollama.js";

const GIB = 1024 ** 3;

export async function formatWelcomeGuide(
  hardwareProfile: HardwareProfile,
  options: { installedModels?: OllamaModel[]; ollamaAvailable?: boolean } = {}
): Promise<string> {
  let installedModels = options.installedModels;
  let ollamaAvailable = options.ollamaAvailable ?? true;
  if (installedModels === undefined) {
    try {
      installedModels = await getInstalledOllamaModels();
      ollamaAvailable = true;
    } catch (error) {
      if (!(error instanceof OllamaUnavailableError)) {
        throw error;
      }
      installedModels = [];
      ollamaAvailable = false;
    }
  }

  const recommendation = recommendOllamaModel(hardwareProfile, installedModels);
  const hardware = formatHardwareSummary(hardwareProfile);
  const lines = [
    "WHAT PROJECT EVO IS",
    "Project Evo is a local-first agentic AI that executes real filesystem, terminal, and browser tasks on your machine with human-in-the-loop safety.",
    "Prerequisite: Requires Ollama installed and running locally (https://ollama.com) to power the local LLM.",
    "",
    "EXECUTION MODES & KEY COMMANDS",
    "evo (Normal / Default Mode) — Auto-approves safe reads and new file creation; asks [y/N] before modifying files, running shell commands, or controlling the browser.",
    "evo --auto (Automatic Mode) — Runs multi-step browser, file, and command workflows autonomously; pauses for password/login walls while catastrophic commands remain hard-blocked.",
    "evo --strict (Strict Mode) — Requires explicit [y/N] confirmation for every write, shell, and browser action.",
    "evo init / evo init --auto — Configure your provider/model manually or auto-configure for your hardware.",
    "In-session slash commands: /help, /packages, /welcome, /undo (restore the last overwritten file), /model [name], /exit.",
    "",
    "RECOMMENDED OLLAMA MODEL FOR THIS MACHINE",
    `Detected capacity: ${hardware}`,
    `Safe model memory budget: ${formatGiB(calculateSafeModelMemoryBudget(hardwareProfile))} GB`,
    `${recommendation.source === "installed" ? "Selected installed tool-capable model" : "Suggested model for this memory budget"}: ${recommendation.model}`,
    `How Evo selected it: ${explainOllamaModelRecommendation(recommendation)}`
  ];

  if (!ollamaAvailable) {
    lines.push("Ollama is not reachable, so installed model capabilities could not be inspected. Start it with `ollama serve` and run `evo init --auto` to re-evaluate.");
  }
  if (recommendation.source === "suggested") {
    lines.push("Pull and configure:", `  ollama pull ${recommendation.model}`);
  } else {
    lines.push("This recommended model is already installed.");
  }
  lines.push(
    "Switch models anytime with `evo --model <any-ollama-model>`, `evo init`, or `/model <name>` inside the REPL.",
    "",
    "COMMAND TO START",
    "+--------------------------------------------------------------+",
    "| To start right now, run:  evo                               |",
    "| Or use evo --auto for autonomous mode.                       |",
    "+--------------------------------------------------------------+"
  );
  return lines.join("\n");
}

function formatHardwareSummary(profile: HardwareProfile): string {
  if (profile.unifiedMemoryBytes !== undefined) {
    return `${formatGiB(profile.unifiedMemoryBytes)} GB unified/system memory`;
  }
  if (profile.gpuVramBytes !== undefined && profile.gpuVramBytes > 0) {
    return `${formatGiB(profile.gpuVramBytes)} GB dedicated GPU memory, ${formatGiB(profile.totalMemoryBytes)} GB system RAM`;
  }
  return `${formatGiB(profile.totalMemoryBytes)} GB system RAM`;
}

function formatGiB(bytes: number): string {
  return (bytes / GIB).toFixed(1);
}
