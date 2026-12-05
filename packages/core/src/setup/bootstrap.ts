import { access } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { chromium } from "playwright";
import { isOllamaReachable } from "./ollama.js";

export interface BootstrapOptions {
  output?: (message: string) => void;
  ollamaReachable?: () => Promise<boolean>;
  installChromium?: () => Promise<void>;
  skip?: boolean;
}

export async function runBootstrap(options: BootstrapOptions = {}): Promise<void> {
  if (options.skip || process.env.EVO_SKIP_BOOTSTRAP === "1") {
    return;
  }
  const output = options.output ?? ((message) => console.log(message));
  const ollamaReachable = await (options.ollamaReachable ?? isOllamaReachable)();
  if (!ollamaReachable) {
    output("Ollama is not running. Start it with `ollama serve` to use local models.");
  }

  try {
    await access(chromium.executablePath());
  } catch (error) {
    if (!isNotFound(error)) {
      throw error;
    }
    output("Installing Playwright Chromium for Evo's visible browser...");
    try {
      await (options.installChromium ?? installPlaywrightChromium)();
      output("Playwright Chromium is ready.");
    } catch (installError) {
      output(`Chromium installation failed: ${errorMessage(installError)}. Browser tools will be unavailable until setup succeeds.`);
    }
  }
}

async function installPlaywrightChromium(): Promise<void> {
  const require = createRequire(import.meta.url);
  const playwrightEntry = require.resolve("playwright");
  const cliPath = path.join(path.dirname(playwrightEntry), "cli.js");
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, [cliPath, "install", "chromium"], { stdio: "inherit" });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`Playwright installer exited with status ${code ?? "unknown"}.`));
      }
    });
  });
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
