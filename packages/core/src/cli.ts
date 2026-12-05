import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { collectSystemContext } from "./context/index.js";
import { runAgent, sanitizeAssistantText } from "./agent/index.js";
import type { ApprovalMode } from "./policy/index.js";
import { getProviderConfig } from "./providers/index.js";
import { hasGlobalEvoConfig, loadEvoConfig, runConfigWizard } from "./config/index.js";
import { createPackage, linkPackage, listLinkedPackages, loadLinkedPackages } from "./registry/index.js";
import { agentTools } from "./agent/tools.js";
import { closeBrowserSession, setBrowserLoginPrompt } from "../../plugin-browser/src/index.js";
import { undoLastWrite } from "../../core-fs/src/index.js";
import { runBootstrap } from "./setup/bootstrap.js";
import { detectHardwareProfile, type HardwareProfile } from "./setup/hardware.js";
import { formatWelcomeGuide } from "./setup/welcome.js";
import { getInstalledOllamaModels } from "./setup/ollama.js";

const help = `Project Evo 0.4.0
Usage: evo [--strict|--auto] [--dry-run] [--welcome] [--model <ollama-model>] [prompt]
       evo init [--auto]
       evo pkg list
       evo pkg link <local-path>
       evo pkg create <name>

Environment:
  EVO_PROVIDER  Overrides the provider saved by 'project-evo init'
  EVO_MODEL     Overrides the saved model
  EVO_BASE_URL  Overrides the saved API base URL
  EVO_API_KEY   Optional API key for the selected provider
  EVO_TIMEOUT_MS Request timeout in milliseconds (default: 0, disabled)`;

async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2);
  if (rawArgs.includes("--help") || rawArgs.includes("-h")) {
    console.log(help);
    return;
  }
  if (rawArgs[0] === "pkg") {
    await runPackageCommand(rawArgs.slice(1));
    return;
  }
  const parsedModelArgument = rawArgs[0] === "init"
    ? { model: undefined, args: rawArgs }
    : extractModelArgument(rawArgs);
  await runBootstrap();
  const hasConfiguration = await hasGlobalEvoConfig();
  const shouldShowWelcome = rawArgs.includes("--welcome") || !hasConfiguration;
  const welcomeProfile = shouldShowWelcome ? await showWelcomeGuide() : undefined;
  if (rawArgs[0] === "init") {
    const readline = createInterface({ input: stdin, output: stdout });
    try {
      await runConfigWizard((question) => readline.question(question), {
        auto: rawArgs.includes("--auto"),
        hardwareProfile: welcomeProfile
      });
    } finally {
      readline.close();
    }
    return;
  }
  const requestedMode: ApprovalMode | undefined = rawArgs.includes("--strict")
    ? "strict"
    : rawArgs.includes("--auto") ? "auto" : undefined;
  let dryRun = rawArgs.includes("--dry-run");
  const args = parsedModelArgument.args.filter((argument) =>
    argument !== "--strict" && argument !== "--auto" && argument !== "--dry-run" && argument !== "--welcome");
  const prompt = args.join(" ").trim();
  const readline = createInterface({ input: stdin, output: stdout });
  const history: Array<{ name: string; input: unknown; result: unknown }> = [];
  const ask = async (question: string): Promise<string> => readline.question(question);
  let replInterrupted = false;
  const printGoodbye = (): void => {
    if (replInterrupted) {
      return;
    }
    replInterrupted = true;
    console.log("Goodbye.");
    process.exitCode = 0;
  };
  const handleSigint = (): void => {
    printGoodbye();
    readline.close();
  };

  try {
    if (!hasConfiguration) {
      console.log("First launch: set up your local Evo configuration.");
      await runConfigWizard(ask, { hardwareProfile: welcomeProfile });
    }
    const context = await collectSystemContext();
    const config = await loadEvoConfig();
    let provider = parsedModelArgument.model
      ? getProviderConfig(config.providerTimeoutMs, {
          ...config,
          provider: "ollama",
          model: parsedModelArgument.model,
          baseUrl: process.env.EVO_BASE_URL ?? "http://localhost:11434/v1"
        })
      : getProviderConfig(config.providerTimeoutMs, config);
    if (parsedModelArgument.model) {
      provider = {
        ...provider,
        provider: "ollama",
        model: parsedModelArgument.model,
        baseUrl: process.env.EVO_BASE_URL ?? "http://localhost:11434/v1"
      };
    }
    let approvalMode: ApprovalMode = requestedMode ?? config.approvalMode ?? "default";
    setBrowserLoginPrompt(ask);
    const linked = await loadLinkedPackages({
      reservedToolNames: agentTools.map((tool) => tool.name)
    });
    const activeTools = [...agentTools, ...linked.tools];
    console.log(`Project Evo | ${context.platform} ${context.architecture} | ${context.shell}`);
    console.log(`Provider: ${provider.provider} (${provider.model})`);
    if (prompt) {
      console.log(sanitizeAssistantText(await runAgent(prompt, {
        config: provider,
        context,
        namingConventions: config.namingConventions,
        mode: approvalMode,
        dryRun,
        tools: activeTools,
        ask,
        onAction: (action) => history.push(action),
        onThinking: (status) => console.log(status),
        onPlan: ({ name, label, tier }) => console.log(`[Plan] Tier ${tier}: ${name} ${label}`),
        onExecute: ({ name, label, cwd }) => {
          const workingDirectory = name === "shell_exec" ? ` (CWD: ${cwd})` : "";
          console.log(`[Action] ${name}: ${label}${workingDirectory}`);
        },
        onVerified: ({ name, label }) => console.log(`✔ Verified: ${name} completed (${label})`),
        onBlocked: ({ name, label, reason }) => console.log(`[Action] ${reason} ${name}: ${label}`),
        onFailure: ({ name, label, reason }) => console.error(`[Action] Failed ${name} (${label}): ${reason}`)
      })));
      return;
    }

    console.log("Type /help for commands. Use /exit to quit.");
    process.once("SIGINT", handleSigint);
    while (true) {
      if (replInterrupted) {
        break;
      }
      let input: string;
      try {
        input = (await ask("evo > ")).trim();
      } catch (error) {
        if (replInterrupted || isAbortError(error)) {
          printGoodbye();
          break;
        }
        throw error;
      }
      if (replInterrupted) {
        break;
      }
      if (!input) {
        continue;
      }
      if (input === "/exit") {
        printGoodbye();
        break;
      }
      if (input === "/help") {
        console.log("/context  show system context\n/packages  show active tools\n/welcome  show the onboarding guide\n/model [ollama-model-name]  list or switch Ollama models\n/mode [default|strict|auto|dry-run]  change approval mode\n/history  show actions\n/undo  restore the last overwritten file\n/exit  quit");
        continue;
      }
      if (input === "/welcome") {
        await showWelcomeGuide();
        continue;
      }
      if (input === "/model" || input.startsWith("/model ")) {
        const requestedModel = input.slice("/model".length).trim();
        try {
          const installedModels = await getInstalledOllamaModels();
          if (!requestedModel) {
            if (installedModels.length === 0) {
              console.log("No Ollama models are installed. Run `ollama pull <model>` to add one.");
            } else {
              console.log([
                "Installed Ollama models:",
                ...installedModels.map((model) => {
                  const selected = provider.provider.toLowerCase() === "ollama"
                    && model.name.toLowerCase() === provider.model.toLowerCase();
                  const parameters = model.details?.parameter_size ?? "parameter size unknown";
                  const size = model.size ? `${formatBytesAsGiB(model.size)} GB` : "size unknown";
                  const capabilities = model.capabilities?.includes("tools") ? "tool-capable" : "tools not reported";
                  return `  ${selected ? "*" : " "} ${model.name} (${parameters}, ${size}, ${capabilities})`;
                }),
                "Use /model <name> to switch."
              ].join("\n"));
            }
          } else if (/\s/.test(requestedModel)) {
            console.log("Usage: /model [ollama-model-name]");
          } else {
            const selectedModel = installedModels.find((model) =>
              model.name.toLowerCase() === requestedModel.toLowerCase());
            if (!selectedModel) {
              console.log(`Ollama model "${requestedModel}" is not installed. Run \`ollama pull ${requestedModel}\` first.`);
            } else {
              const wasUsingOllama = provider.provider.toLowerCase() === "ollama";
              provider = {
                ...provider,
                provider: "ollama",
                model: selectedModel.name,
                baseUrl: wasUsingOllama ? provider.baseUrl : "http://localhost:11434/v1"
              };
              console.log(`Switched to Ollama model ${selectedModel.name}.`);
            }
          }
        } catch (error) {
          console.error(`Ollama model command failed: ${error instanceof Error ? error.message : String(error)}`);
        }
        continue;
      }
      if (input === "/context") {
        console.log(JSON.stringify(context, null, 2));
        continue;
      }
      if (input === "/packages") {
        console.log([
          "Built-in packages: @project-evo/core-fs, @project-evo/core-shell, @project-evo/browser",
          ...linked.packages.map((pkg) => `${pkg.name}: ${pkg.tools.map((tool) => tool.name).join(", ") || "no tools"}`)
        ].join("\n"));
        continue;
      }
      if (input === "/history") {
        console.log(history.length ? JSON.stringify(history, null, 2) : "No actions in this session.");
        continue;
      }
      if (input === "/undo") {
        const undone = await undoLastWrite();
        console.log(undone ? `Restored ${undone.path}.` : "There are no file overwrites to undo.");
        continue;
      }
      if (input.startsWith("/mode")) {
        const requestedMode = input.split(/\s+/)[1];
        if (requestedMode === "dry-run") {
          dryRun = true;
          console.log("Mode: dry-run (no tools will execute)");
        } else if (requestedMode && ["default", "strict", "auto"].includes(requestedMode)) {
          approvalMode = requestedMode as ApprovalMode;
          dryRun = false;
          console.log(`Approval mode: ${approvalMode}`);
        } else {
          console.log(`Current mode: ${dryRun ? "dry-run" : approvalMode}. Choose default, strict, auto, or dry-run.`);
        }
        continue;
      }
      if (input.startsWith("/")) {
        console.log(`Unknown command: ${input}. Use /help.`);
        continue;
      }
      try {
        console.log(sanitizeAssistantText(await runAgent(input, {
          config: provider,
          context,
          namingConventions: config.namingConventions,
          mode: approvalMode,
          dryRun,
          tools: activeTools,
          ask,
          onAction: (action) => history.push(action),
          onThinking: (status) => console.log(status),
          onPlan: ({ name, label, tier }) => console.log(`[Plan] Tier ${tier}: ${name} ${label}`),
          onExecute: ({ name, label, cwd }) => {
            const workingDirectory = name === "shell_exec" ? ` (CWD: ${cwd})` : "";
            console.log(`[Action] ${name}: ${label}${workingDirectory}`);
          },
          onVerified: ({ name, label }) => console.log(`✔ Verified: ${name} completed (${label})`),
          onBlocked: ({ name, label, reason }) => console.log(`[Action] ${reason} ${name}: ${label}`),
          onFailure: ({ name, label, reason }) => console.error(`[Action] Failed ${name} (${label}): ${reason}`)
        })));
      } catch (error) {
        if (isAbortError(error)) {
          printGoodbye();
          break;
        }
        console.error(`Request failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  } finally {
    process.removeListener("SIGINT", handleSigint);
    readline.close();
    await closeBrowserSession();
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error
    && (error.name === "AbortError" || /aborted(?: with ctrl\+c)?|ctrl\+c/i.test(error.message));
}

async function showWelcomeGuide(): Promise<HardwareProfile> {
  const hardwareProfile = await detectHardwareProfile();
  console.log(await formatWelcomeGuide(hardwareProfile));
  return hardwareProfile;
}

function extractModelArgument(args: string[]): { model?: string; args: string[] } {
  const positions = args
    .map((argument, index) => ({ argument, index }))
    .filter(({ argument }) => argument === "--model" || argument.startsWith("--model="));
  if (positions.length === 0) {
    return { args };
  }
  if (positions.length > 1) {
    throw new Error("Specify --model only once.");
  }
  const { argument, index } = positions[0];
  const inlineModel = argument.startsWith("--model=") ? argument.slice("--model=".length) : undefined;
  const model = inlineModel ?? args[index + 1];
  if (!model || model.startsWith("--")) {
    throw new Error("--model requires an Ollama model name.");
  }
  const removeCount = inlineModel === undefined ? 2 : 1;
  return {
    model,
    args: args.filter((_value, argumentIndex) =>
      argumentIndex < index || argumentIndex >= index + removeCount)
  };
}

function formatBytesAsGiB(bytes: number): string {
  return (bytes / 1024 ** 3).toFixed(1);
}

async function runPackageCommand(args: string[]): Promise<void> {
  const [command, value] = args;
  if (command === "list") {
    const linked = await listLinkedPackages();
    console.log("Built-in packages: @project-evo/core-fs, @project-evo/core-shell, @project-evo/browser");
    console.log(linked.length ? `Linked packages:\n${linked.map((item) => `  ${item}`).join("\n")}` : "No linked packages.");
    return;
  }
  if (command === "link" && value) {
    const linkedPath = await linkPackage(value);
    console.log(`Linked ${linkedPath}. It will load into the agent on the next session.`);
    return;
  }
  if (command === "create" && value) {
    const packagePath = await createPackage(value);
    console.log(`Created Evo package at ${packagePath}. Review its code before linking it.`);
    return;
  }
  console.log("Usage: project-evo pkg list | pkg link <local-path> | pkg create <name>");
  process.exitCode = 2;
}

main().catch((error: unknown) => {
  if (isAbortError(error)) {
    console.log("Goodbye.");
    process.exitCode = 0;
    return;
  }
  console.error(`Project Evo failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
