import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

console.log("Optional: install Evo's fine-tuned model with `ollama pull palsulearav934/evo-coder:7b`.");

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const setupDirectory = path.join(root, "dist", "packages", "core", "src", "setup");
const bootstrapPath = path.join(setupDirectory, "bootstrap.js");
const hardwarePath = path.join(setupDirectory, "hardware.js");
const welcomePath = path.join(setupDirectory, "welcome.js");
if (existsSync(bootstrapPath) && existsSync(hardwarePath) && existsSync(welcomePath)) {
  const { runBootstrap } = await import(pathToFileURL(bootstrapPath).href);
  await runBootstrap();
  const [{ detectHardwareProfile }, { formatWelcomeGuide }] = await Promise.all([
    import(pathToFileURL(hardwarePath).href),
    import(pathToFileURL(welcomePath).href)
  ]);
  console.log(await formatWelcomeGuide(await detectHardwareProfile()));
}
