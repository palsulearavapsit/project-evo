import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { collectSystemContext, resolveDesktop } from "../../dist/packages/core/src/context/index.js";
import { authorizeAction, classifyShellCommand } from "../../dist/packages/core/src/policy/index.js";
import {
  DEFAULT_PROVIDER_TIMEOUT_MS,
  hasGlobalEvoConfig,
  loadEvoConfig,
  normalizeName,
  runConfigWizard
} from "../../dist/packages/core/src/config/index.js";
import { createPackage, defineEvoPackage, linkPackage, loadLinkedPackages } from "../../dist/packages/core/src/registry/index.js";
import {
  findFiles,
  readDocument,
  readTextFile,
  resolveUserDirectoryRoots,
  resolveUserPath,
  sanitizePathComponent,
  undoLastWrite,
  writeDocxFile,
  writeTextFile
} from "../../dist/packages/core-fs/src/index.js";
import { z } from "zod";
import { executeShellCommand } from "../../dist/packages/core-shell/src/index.js";
import { completeChat, getProviderConfig } from "../../dist/packages/core/src/providers/index.js";
import { runAgent, sanitizeAssistantText } from "../../dist/packages/core/src/agent/index.js";
import { agentTools, providerToolDefinitions } from "../../dist/packages/core/src/agent/tools.js";
import {
  browserPackage,
  classifyLoginWall,
  closePersistentBrowserContext,
  formatBrowserTargetError,
  formatBrowserPageExtraction,
  formatInteractiveElements,
  getBrowserProfileDirectory,
  getOrCreateVisiblePage,
  createBrowserOpenResult,
  launchVisibleBrowserContext
} from "../../dist/packages/plugin-browser/src/index.js";
import {
  calculateSafeModelMemoryBudget,
  calculateTargetParameterTier,
  detectHardwareProfile,
  explainOllamaModelRecommendation,
  recommendOllamaModel,
  selectClosestInstalledModel,
  selectOllamaModel
} from "../../dist/packages/core/src/setup/hardware.js";
import { formatWelcomeGuide } from "../../dist/packages/core/src/setup/welcome.js";
import { getInstalledOllamaModels, pullOllamaModel } from "../../dist/packages/core/src/setup/ollama.js";

test("new writes are exclusive and overwrites are explicit", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "evo-test-"));
  const target = path.join(directory, "notes.txt");
  const journalDirectory = path.join(directory, "journal");
  try {
    const firstWrite = await writeTextFile(target, "first", false);
    assert.equal(firstWrite.verified, true);
    await assert.rejects(writeTextFile(target, "unexpected", false), { code: "EEXIST" });
    await writeTextFile(target, "updated", true, { journalDirectory });
    assert.equal((await readTextFile(target)).content, "updated");
    assert.equal(await readFile(target, "utf8"), "updated");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("Word document tools write valid DOCX archives, including fs_write fallback", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "evo-docx-test-"));
  const docxTool = agentTools.find((tool) => tool.name === "fs_write_docx");
  const textTool = agentTools.find((tool) => tool.name === "fs_write");
  try {
    assert.ok(docxTool);
    assert.ok(textTool);
    const docxPath = path.join(directory, "nested", "study-notes.docx");
    const docxInput = { path: docxPath, title: "Study Notes", content: "First paragraph.\nSecond paragraph." };
    assert.equal(await docxTool.tier(docxInput), 1);
    const result = await docxTool.execute(docxInput, 1);
    assert.equal(result.verified, true);
    assert.equal(await docxTool.tier(docxInput), 2);
    assert.equal((await readFile(docxPath)).subarray(0, 2).toString(), "PK");

    const fallbackPath = path.join(directory, "desktop-file.docx");
    const fallbackResult = await textTool.execute({
      path: fallbackPath,
      content: "This plain input must still become a Word document."
    }, 1);
    assert.equal(fallbackResult.verified, true);
    assert.equal((await readFile(fallbackPath)).subarray(0, 2).toString(), "PK");
    await assert.rejects(writeDocxFile(path.join(directory, "not-word.txt"), "body", false), /\.docx extension/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("overwrites are journaled and /undo restores the latest change in order", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "evo-undo-test-"));
  const journalDirectory = path.join(directory, "journal");
  const firstFile = path.join(directory, "first.txt");
  const secondFile = path.join(directory, "second.txt");
  try {
    await writeFile(firstFile, "original first");
    await writeTextFile(firstFile, "changed first", true, { journalDirectory });
    await writeFile(secondFile, "original second");
    await writeTextFile(secondFile, "changed second", true, { journalDirectory });

    assert.deepEqual(await undoLastWrite({ journalDirectory }), { path: secondFile, restored: true });
    assert.equal(await readFile(secondFile, "utf8"), "original second");
    assert.deepEqual(await undoLastWrite({ journalDirectory }), { path: firstFile, restored: true });
    assert.equal(await readFile(firstFile, "utf8"), "original first");
    assert.equal(await undoLastWrite({ journalDirectory }), undefined);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("filename search is bounded to allowed roots and document reader extracts supported text", async () => {
  const directory = await mkdtemp(path.join(process.cwd(), "tests", "unit", ".evo-find-"));
  try {
    const nested = path.join(directory, "week-one");
    await mkdir(nested);
    const notePath = path.join(nested, "assignment-notes.md");
    await writeFile(notePath, "# Assignment\nRead chapter four.");
    await writeFile(path.join(nested, "data.csv"), "name,value\nEvo,4");
    const pdfPath = path.join(nested, "study-notes.pdf");
    await writeFile(pdfPath, makeTextPdf("Study notes from PDF"));

    const results = await findFiles({
      query: "assignment",
      extension: ".md",
      directory
    });
    assert.equal(results.matches.length, 1);
    assert.equal(results.matches[0].path, notePath);
    const document = await readDocument(notePath);
    assert.equal(document.format, "md");
    assert.match(document.text, /chapter four/);
    const pdfDocument = await readDocument(pdfPath);
    assert.equal(pdfDocument.format, "pdf");
    assert.match(pdfDocument.text, /Study notes from PDF/);
    await assert.rejects(readDocument(path.join(directory, "unsupported.html")), /Only \.txt, \.md, \.csv, and \.pdf/);
    await assert.rejects(findFiles({ query: "assignment", directory: os.tmpdir() }), /limited to the current directory/i);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("filesystem path prefixes resolve to the user's real Desktop, Documents, Downloads, home, and cwd", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "evo-path-test-"));
  const home = path.join(directory, "home");
  const oneDrive = path.join(directory, "OneDrive");
  const cwd = path.join(directory, "project");
  const options = { home, cwd, oneDrive, userProfile: home, platform: "win32" };
  try {
    const oneDriveDesktop = path.join(oneDrive, "Desktop");
    const oneDriveDocuments = path.join(oneDrive, "Documents");
    const homeDesktop = path.join(home, "Desktop");
    const homeDownloads = path.join(home, "Downloads");
    await Promise.all([
      mkdir(oneDriveDesktop, { recursive: true }),
      mkdir(oneDriveDocuments, { recursive: true }),
      mkdir(homeDesktop, { recursive: true }),
      mkdir(homeDownloads, { recursive: true }),
      mkdir(cwd, { recursive: true })
    ]);

    const roots = await resolveUserDirectoryRoots(options);
    assert.equal(roots.desktop, oneDriveDesktop);
    assert.equal(roots.documents, oneDriveDocuments);
    assert.equal(roots.downloads, homeDownloads);
    assert.equal(await resolveUserPath("Desktop/notes.md", { ...options, roots }), path.join(oneDriveDesktop, "notes.md"));
    assert.equal(await resolveUserPath("Documents/college/notes.md", { ...options, roots }), path.join(oneDriveDocuments, "college", "notes.md"));
    assert.equal(await resolveUserPath("Downloads/report.pdf", { ...options, roots }), path.join(homeDownloads, "report.pdf"));
    assert.equal(await resolveUserPath("~/Documents/notes.md", { ...options, roots }), path.join(home, "Documents", "notes.md"));
    assert.equal(await resolveUserPath("here/notes.md", { ...options, roots }), path.join(cwd, "notes.md"));
    assert.equal(
      await resolveUserPath("Desktop/Linear Regression Training/Train Model.py", { ...options, roots }),
      path.join(oneDriveDesktop, "Linear Regression Training", "Train Model.py")
    );
    assert.equal(await resolveUserPath("README.md", { ...options, roots }), path.join(cwd, "README.md"));
    assert.equal(
      await resolveUserPath(path.join(cwd, "Invalid<Dir>", "My>Notes.md"), { platform: "win32" }),
      path.join(cwd, "InvalidDir", "MyNotes.md")
    );
    const explicitWrite = await writeTextFile(
      path.join(cwd, "Linear Regression Training", "Train Model.py"),
      "preserve this path",
      false
    );
    assert.equal(explicitWrite.path, path.join(cwd, "Linear Regression Training", "Train Model.py"));
    assert.equal(await readFile(explicitWrite.path, "utf8"), "preserve this path");
    assert.equal(sanitizePathComponent("My<Notes>.md", "win32"), "MyNotes.md");
    assert.equal(sanitizePathComponent("notes.  ", "win32"), "notes");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

function makeTextPdf(text) {
  const stream = `BT /F1 18 Tf 72 720 Td (${text}) Tj ET`;
  const objectBodies = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`
  ];
  let contents = "%PDF-1.4\n";
  const offsets = [0];
  for (const [index, body] of objectBodies.entries()) {
    offsets.push(Buffer.byteLength(contents));
    contents += `${index + 1} 0 obj\n${body}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(contents);
  contents += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  contents += offsets.slice(1).map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  contents += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return contents;
}

function mockOllamaApi(models) {
  return async (url, init = {}) => {
    if (String(url).endsWith("/tags")) {
      return new Response(JSON.stringify({ models }), { status: 200, headers: { "content-type": "application/json" } });
    }
    const requested = JSON.parse(init.body).model;
    const model = models.find((candidate) => candidate.name === requested);
    if (!model) {
      return new Response("Not found", { status: 404 });
    }
    return new Response(JSON.stringify({
      details: model.details,
      capabilities: model.capabilities ?? []
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
}

test("policy confirms Tier 2, honors auto mode, and blocks Tier 3", async () => {
  assert.equal(classifyShellCommand("git status --short"), 0);
  assert.equal(classifyShellCommand("git status --short && whoami"), 3);
  assert.equal(classifyShellCommand("mkdir new-folder"), 2);
  assert.equal(classifyShellCommand("python assignment.py"), 2);
  assert.equal(classifyShellCommand("pip install pandas"), 2);
  assert.equal(classifyShellCommand("git log -1"), 2);
  assert.equal(classifyShellCommand("dir"), 2);
  assert.equal(classifyShellCommand("findstr /s TODO *.ts"), 2);
  assert.equal(classifyShellCommand("Get-ChildItem -Path \"study notes\""), 2);
  assert.equal(classifyShellCommand("Get-WmiObject -Class Win32_VideoController | Where-Object {$_.AdapterRAM -gt 0} | Select-Object -Property Name, AdapterRAM, Caption | Format-List"), 2);
  assert.equal(classifyShellCommand("Get-CimInstance Win32_VideoController | Select-Object Name, AdapterRAM | Format-Table"), 2);
  assert.equal(classifyShellCommand("Get-CimInstance Win32_VideoController | Select-Object Name, AdapterRAM, @{Name='VRM (GB)'; Expression={$_.AdapterRAM / 1GB -as [int]}}"), 2);
  assert.equal(classifyShellCommand("Get-CimInstance Win32_VideoController | Format-Table Name, @{Name='VRM (GB)'; Expression={[math]::Round($_.AdapterRAM / 1GB, 2)}}"), 2);
  assert.equal(classifyShellCommand("Get-CimInstance Win32_VideoController | Select-Object Name, AdapterRAM; Get-CimInstance Win32_Processor | Select-Object Name; Get-CimInstance Win32_ComputerSystem | Select-Object TotalPhysicalMemory"), 2);
  assert.equal(classifyShellCommand("Get-CimInstance Win32_VideoController | Select-Object @{Name='x'; Expression={$(Remove-Item C:\\temp\\file.txt)}}"), 3);
  assert.equal(classifyShellCommand("powershell -Command \"Get-WmiObject -Class Win32_VideoController | Where-Object {$_.AdapterRAM -gt 0} | Select-Object -Property Name, AdapterRAM, Caption | Format-List\""), 2);
  assert.equal(classifyShellCommand("Get-CimInstance Win32_VideoController | Select-Object Name, AdapterRAM | ConvertTo-Json"), 2);
  assert.equal(classifyShellCommand("nvidia-smi --query-gpu=name,memory.total --format=csv,noheader"), 2);
  assert.equal(classifyShellCommand("rm -rf target"), 3);
  assert.equal(classifyShellCommand("del /s folder"), 3);
  assert.equal(classifyShellCommand("format E:"), 3);
  assert.equal(classifyShellCommand("sudo apt update"), 3);
  assert.equal(classifyShellCommand("Remove-Item C:\\temp\\file.txt"), 3);
  assert.equal(classifyShellCommand("Stop-Process -Name notepad"), 3);
  assert.equal(classifyShellCommand("Set-ExecutionPolicy Bypass"), 3);
  assert.equal(classifyShellCommand("Invoke-Expression 'Get-Process'"), 3);
  assert.equal(classifyShellCommand("Invoke-WebRequest https://example.test"), 3);
  assert.equal(classifyShellCommand("Set-ItemProperty HKCU:\\Software\\Example -Name Value -Value x"), 3);
  let prompt = "";
  assert.equal(await authorizeAction(2, "mkdir new-folder\nCWD: C:\\work", "default", async (value) => {
    prompt = value;
    return "y";
  }), true);
  assert.match(prompt, /mkdir new-folder/);
  assert.match(prompt, /CWD: C:\\work/);
  assert.match(prompt, /\[y\/N\]/);
  assert.equal(await authorizeAction(2, "mkdir new-folder", "default", async () => "n"), false);
  assert.equal(await authorizeAction(2, "mkdir new-folder", "auto", async () => "n"), true);
  assert.equal(await authorizeAction(1, "inspect page", "default", async () => {
    throw new Error("Tier 1 should not prompt outside strict mode.");
  }), true);
  assert.equal(await authorizeAction(1, "inspect page", "strict", async () => "y"), true);
  assert.equal(await authorizeAction(3, "rm -rf target", "auto", async () => "CONFIRM"), false);
});

test("shell tool executes approved commands without invoking a shell", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "evo-shell-test-"));
  try {
    const result = await executeShellCommand("touch created.txt", directory);
    assert.equal(result.exitCode, 0);
    assert.equal(result.cwd, directory);
    assert.equal(await readFile(path.join(directory, "created.txt"), "utf8"), "");
    const version = await executeShellCommand("git --no-pager --version", directory);
    assert.equal(version.exitCode, 0);
    const listing = await executeShellCommand("Get-ChildItem", directory);
    assert.match(listing.stdout, /created\.txt/);
    await assert.rejects(executeShellCommand("whoami", directory), /only approved inspection/i);
    await assert.rejects(executeShellCommand("python --version && whoami", directory), /blocked/i);
    await assert.rejects(executeShellCommand("rm -rf target", directory), /Tier 3 policy/i);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("filesystem tools reject placeholder usernames with a real Desktop path hint", async () => {
  const docxTool = agentTools.find((tool) => tool.name === "fs_write_docx");
  const browserSaveTool = agentTools.find((tool) => tool.name === "browser_save_resource");
  assert.ok(docxTool);
  assert.ok(browserSaveTool);
  await assert.rejects(docxTool.tier({
    path: "C:/Users/<username>/Desktop/HN Top Stories.docx",
    title: "HN Top Stories",
    content: "Story"
  }), /placeholder username.*real Desktop path/i);
  await assert.rejects(browserSaveTool.tier({
    urlOrText: "https://example.test/story",
    destDir: "C:/Users/<user>/Desktop"
  }), /placeholder username.*real Desktop path/i);
});

test("interactive setup saves provider settings without storing API keys", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "evo-wizard-test-"));
  const answers = ["openai", "gpt-4o-mini", "https://api.openai.com/v1", "strict"];
  const questions = [];
  try {
    assert.equal(await hasGlobalEvoConfig(directory), false);
    const savedPath = await runConfigWizard(async (question) => {
      questions.push(question);
      return answers.shift();
    }, { home: directory });
    assert.equal(await hasGlobalEvoConfig(directory), true);
    assert.equal(questions.length, 4);
    const config = await loadEvoConfig({ home: directory, cwd: path.join(directory, "project") });
    assert.equal(config.provider, "openai");
    assert.equal(config.model, "gpt-4o-mini");
    assert.equal(config.baseUrl, "https://api.openai.com/v1");
    assert.equal(config.approvalMode, "strict");
    assert.equal(await readFile(savedPath, "utf8").then((text) => text.includes("API_KEY")), false);
    const previousEnvironment = {
      provider: process.env.EVO_PROVIDER,
      model: process.env.EVO_MODEL,
      baseUrl: process.env.EVO_BASE_URL
    };
    try {
      delete process.env.EVO_PROVIDER;
      delete process.env.EVO_MODEL;
      delete process.env.EVO_BASE_URL;
      const savedProvider = getProviderConfig(config.providerTimeoutMs, config);
      assert.equal(savedProvider.provider, "openai");
      assert.equal(savedProvider.model, "gpt-4o-mini");
      assert.equal(savedProvider.baseUrl, "https://api.openai.com/v1");
      process.env.EVO_PROVIDER = "ollama";
      process.env.EVO_MODEL = "local-tool-model";
      const environmentProvider = getProviderConfig(config.providerTimeoutMs, config);
      assert.equal(environmentProvider.model, "local-tool-model");
      assert.equal(environmentProvider.baseUrl, "http://localhost:11434/v1");
      process.env.EVO_MODEL = "environment-model";
      assert.equal(getProviderConfig(config.providerTimeoutMs, config).model, "environment-model");
    } finally {
      if (previousEnvironment.provider === undefined) delete process.env.EVO_PROVIDER;
      else process.env.EVO_PROVIDER = previousEnvironment.provider;
      if (previousEnvironment.model === undefined) delete process.env.EVO_MODEL;
      else process.env.EVO_MODEL = previousEnvironment.model;
      if (previousEnvironment.baseUrl === undefined) delete process.env.EVO_BASE_URL;
      else process.env.EVO_BASE_URL = previousEnvironment.baseUrl;
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("CLI init, automatic first-run setup, and /undo are wired to the interactive session", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "evo-cli-test-"));
  const initHome = path.join(directory, "init-home");
  const firstRunHome = path.join(directory, "first-run-home");
  const undoHome = path.join(directory, "undo-home");
  const welcomeHome = path.join(directory, "welcome-home");
  const modelHome = path.join(directory, "model-home");
  const cliPath = path.join(process.cwd(), "bin", "evo.js");
  try {
    await mkdir(initHome);
    const setupPrompts = ["Provider [", "Model [", "Base URL [", "Approval mode ("];
    const init = await runCli(
      cliPath,
      ["init"],
      "openai\ngpt-4o-mini\nhttps://api.openai.com/v1\nstrict\n",
      initHome,
      setupPrompts
    );
    assert.equal(init.exitCode, 0, init.stderr);
    const initConfig = await readFile(path.join(initHome, ".evo", "config.json"), "utf8")
      .catch((error) => { throw new Error(`CLI init did not save its config: ${init.stdout}\n${init.stderr}\n${error}`); });
    assert.equal(JSON.parse(initConfig).approvalMode, "strict");

    await mkdir(firstRunHome);
    const firstRun = await runCli(
      cliPath,
      [],
      "ollama\n\n\ndefault\n/exit\n",
      firstRunHome,
      [...setupPrompts, "evo > "]
    );
    assert.equal(firstRun.exitCode, 0, firstRun.stderr);
    assert.match(firstRun.stdout, /WHAT PROJECT EVO IS/);
    assert.match(firstRun.stdout, /First launch: set up your local Evo configuration/);
    assert.ok(await readFile(path.join(firstRunHome, ".evo", "config.json"), "utf8"));

    await mkdir(path.join(welcomeHome, ".evo"), { recursive: true });
    await writeFile(path.join(welcomeHome, ".evo", "config.json"), JSON.stringify({
      provider: "ollama",
      model: "qwen2.5-coder:7b",
      baseUrl: "http://localhost:11434/v1",
      approvalMode: "default"
    }));
    const welcome = await runCli(cliPath, [], "/welcome\n/exit\n", welcomeHome, ["evo > ", "evo > "]);
    assert.equal(welcome.exitCode, 0, welcome.stderr);
    assert.match(welcome.stdout, /RECOMMENDED OLLAMA MODEL FOR THIS MACHINE/);
    assert.match(welcome.stdout, /To start right now, run:\s+evo/);

    const postinstall = await runCli(path.join(process.cwd(), "bin", "postinstall.js"), [], "", welcomeHome, []);
    assert.equal(postinstall.exitCode, 0, postinstall.stderr);
    assert.match(postinstall.stdout, /EXECUTION MODES & KEY COMMANDS/);

    await mkdir(path.join(modelHome, ".evo"), { recursive: true });
    await writeFile(path.join(modelHome, ".evo", "config.json"), JSON.stringify({
      provider: "openai",
      model: "gpt-4o-mini",
      baseUrl: "https://api.openai.com/v1",
      approvalMode: "default"
    }));
    const modelOverride = await runCli(
      cliPath,
      ["--model", "llama3.1:8b"],
      "/help\n/exit\n",
      modelHome,
      ["evo > ", "evo > "]
    );
    assert.equal(modelOverride.exitCode, 0, modelOverride.stderr);
    assert.match(modelOverride.stdout, /Provider: ollama \(llama3\.1:8b\)/);
    assert.match(modelOverride.stdout, /\/model \[ollama-model-name\]/);
    const modelCommand = await runCli(
      cliPath,
      [],
      "/model\n/model custom:1b\n/exit\n",
      modelHome,
      ["evo > ", "evo > ", "evo > "]
    );
    assert.equal(modelCommand.exitCode, 0, modelCommand.stderr);
    assert.match(modelCommand.stdout + modelCommand.stderr, /Installed Ollama models:|No Ollama models are installed|Ollama model command failed:/);
    assert.doesNotMatch(modelCommand.stdout, /Unknown command: \/model/);

    await mkdir(path.join(undoHome, ".evo"), { recursive: true });
    await writeFile(path.join(undoHome, ".evo", "config.json"), JSON.stringify({
      provider: "ollama",
      model: "qwen2.5-coder:7b",
      baseUrl: "http://localhost:11434/v1",
      approvalMode: "default"
    }));
    const target = path.join(undoHome, "notes.txt");
    const journalDirectory = path.join(undoHome, ".evo", "journal");
    await writeFile(target, "before");
    await writeTextFile(target, "after", true, { journalDirectory });
    const undo = await runCli(cliPath, [], "/undo\n/exit\n", undoHome, ["evo > ", "evo > "]);
    assert.equal(undo.exitCode, 0, undo.stderr);
    assert.match(undo.stdout, new RegExp(`Restored ${target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    assert.doesNotMatch(undo.stdout, /Naming: directories=/);
    assert.equal(await readFile(target, "utf8"), "before");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("built-in browser tools expose interactive actions at the intended tiers", () => {
  assert.equal(browserPackage.name, "@project-evo/browser");
  assert.deepEqual(browserPackage.tools.map((tool) => tool.name), [
    "browser_open_visible",
    "browser_extract_page",
    "browser_request_human_help",
    "browser_type",
    "browser_click",
    "browser_press_key",
    "browser_scroll",
    "browser_click_link",
    "browser_save_resource"
  ]);
  assert.deepEqual(browserPackage.tools.map((tool) => tool.tier), [2, 1, 1, 2, 2, 2, 2, 2, 2]);
  assert.deepEqual(
    agentTools.filter((tool) => tool.name.startsWith("browser_")).map((tool) => tool.name),
    browserPackage.tools.map((tool) => tool.name)
  );
  const providerTools = providerToolDefinitions(agentTools);
  assert.ok(providerTools.some((tool) => tool.function.name === "browser_save_resource"));
  assert.ok(providerTools.some((tool) => tool.function.name === "browser_type"));
  assert.equal(browserPackage.tools.find((tool) => tool.name === "browser_type").parameters.safeParse({
    target: 3,
    text: "flight to Paris",
    pressEnter: true
  }).success, true);
  assert.equal(browserPackage.tools.find((tool) => tool.name === "browser_type").parameters.safeParse({
    text: "flight to Paris"
  }).success, true);
});

test("visible browser profile defaults to Evo's persistent profile and supports an override", () => {
  assert.equal(
    getBrowserProfileDirectory({ home: "C:\\Users\\evo-user" }),
    path.resolve("C:\\Users\\evo-user\\.evo\\browser-profile")
  );
  assert.equal(
    getBrowserProfileDirectory({
      home: "C:\\Users\\evo-user",
      configuredDirectory: "D:\\Evo Profiles\\Study"
    }),
    path.resolve("D:\\Evo Profiles\\Study")
  );
});

test("visible browser prefers installed Chrome and Edge before bundled Chromium", async () => {
  const attempts = [];
  const expectedContext = { persistent: true };
  const context = await launchVisibleBrowserContext("C:\\evo-profile", async (directory, options) => {
    attempts.push({ directory, options });
    if (options.channel) {
      throw new Error(`Chromium distribution '${options.channel}' is not found`);
    }
    return expectedContext;
  });
  assert.equal(context, expectedContext);
  assert.deepEqual(attempts.map(({ options }) => options.channel ?? "bundled"), ["chrome", "msedge", "bundled"]);
  assert.ok(attempts.every(({ directory }) => directory === "C:\\evo-profile"));
  assert.ok(attempts.every(({ options }) => options.headless === false && options.acceptDownloads === true));
  assert.ok(attempts.every(({ options }) => options.ignoreDefaultArgs.includes("--no-sandbox")));
});

test("visible browser only passes --no-sandbox on Linux when running as root", async () => {
  async function getOptions(runtime) {
    const attempts = [];
    await launchVisibleBrowserContext("C:\\evo-profile", async (_directory, options) => {
      attempts.push(options);
      if (options.channel) {
        throw new Error(`Chromium distribution '${options.channel}' is not found`);
      }
      return { persistent: true };
    }, runtime);
    return attempts[0];
  }

  const windowsOptions = await getOptions({ platform: "win32", userId: 0 });
  const macOptions = await getOptions({ platform: "darwin", userId: 0 });
  const linuxUserOptions = await getOptions({ platform: "linux", userId: 1000 });
  const linuxRootOptions = await getOptions({ platform: "linux", userId: 0 });
  assert.equal(windowsOptions.args, undefined);
  assert.equal(macOptions.args, undefined);
  assert.equal(linuxUserOptions.args, undefined);
  assert.deepEqual(linuxRootOptions.args, ["--no-sandbox"]);
});

test("visible browser reuses the initial persistent-context page", async () => {
  const initialPage = { isInitialPage: true };
  const page = await getOrCreateVisiblePage({
    pages: () => [initialPage],
    newPage: async () => {
      throw new Error("Should reuse the existing about:blank page.");
    }
  });
  assert.equal(page, initialPage);
});

test("browser_open_visible result includes a concise page preview and next-step guidance", async () => {
  const result = await createBrowserOpenResult({
    url: () => "https://news.ycombinator.com/",
    title: async () => "Hacker News",
    evaluate: async () => ({
      headings: ["Hacker News"],
      text: "1. Example headline (120 points)",
      links: [{ index: 1, text: "Example headline", url: "https://example.com/story" }]
    })
  }, false);
  assert.equal(result.title, "Hacker News");
  assert.equal(result.url, "https://news.ycombinator.com/");
  assert.equal(result.finalUrl, result.url);
  assert.ok(result.pagePreview.text.length <= 500);
  assert.match(result.pagePreview.text, /120 points/);
  assert.equal(result.pagePreview.links[0].url, "https://example.com/story");
  assert.match(result.nextStepGuidance, /complete all requested actions.*file saves/);
});

test("browser_extract_page output is compact and prioritizes concise text and top links", () => {
  const output = formatBrowserPageExtraction("https://example.test", "Example", {
    headings: Array.from({ length: 12 }, (_value, index) => `Heading ${index + 1}`),
    text: `  Top story   (10 points)\r\n\r\n${"More page content. ".repeat(600)}`,
    interactiveElements: Array.from({ length: 60 }, (_value, index) => ({
      index: index + 1,
      tag: "a",
      role: "a",
      label: `Story link ${index + 1}`,
      placeholder: "",
      text: `Story link ${index + 1}`,
      type: "",
      href: `https://example.test/story/${index + 1}`
    })),
    links: Array.from({ length: 40 }, (_value, index) => ({
      index: index + 1,
      text: `Descriptive story title ${index + 1}`,
      url: `https://example.test/story/${index + 1}`
    }))
  });
  assert.equal(output.text.startsWith("Top story (10 points)\nMore page content."), true);
  assert.ok(JSON.stringify(output).length <= 2_500);
  assert.equal(output.truncated, true);
  assert.ok(output.headings.length <= 5);
  assert.ok(output.interactiveElements.length <= 12);
  assert.equal(output.interactiveElementsTruncated, true);
  assert.ok(output.links.length <= 10);
  assert.equal(output.linksTruncated, true);
  assert.equal(output.links[0].text, "Descriptive story title 1");
});

test("browser_extract_page removes duplicate and noisy navigation links", () => {
  const output = formatBrowserPageExtraction("https://example.test", "Example", {
    headings: [],
    text: "Article body",
    interactiveElements: [],
    links: [
      { index: 1, text: "A useful article headline", url: "https://example.test/story/one#top" },
      { index: 2, text: "A useful article headline", url: "https://example.test/story/one/" },
      { index: 3, text: "Privacy Policy", url: "https://example.test/privacy" },
      { index: 4, text: "Contact", url: "https://example.test/contact" }
    ]
  });
  assert.deepEqual(output.links.map((link) => link.text), ["A useful article headline"]);
});

test("persistent browser session shutdown closes its context", async () => {
  let closed = false;
  await closePersistentBrowserContext({
    close: async () => {
      closed = true;
    }
  });
  assert.equal(closed, true);
});

test("interactive browser summaries put numbered elements first and in target-ready format", () => {
  assert.equal(formatInteractiveElements([
    { index: 1, tag: "input", role: "input", label: "Where from?", placeholder: "", text: "", type: "text", href: "" },
    { index: 2, tag: "input", role: "input", label: "Where to?", placeholder: "", text: "", type: "text", href: "" },
    { index: 3, tag: "button", role: "button", label: "Search", placeholder: "", text: "Search", type: "", href: "" }
  ]), 'Interactive elements (use the number as target): [1] input "Where from?" | [2] input "Where to?" | [3] button "Search"');
});

test("browser_type target errors include numbered elements for immediate correction", () => {
  const error = formatBrowserTargetError("Paris", "Target must identify an element, not repeat the text to enter.", [
    { index: 1, tag: "input", role: "input", label: "Where to?", placeholder: "", text: "", type: "text", href: "" }
  ]);
  assert.match(error, /Could not match browser target "Paris"/);
  assert.match(error, /Interactive elements \(use the number as target\): \[1\] input "Where to\?"/);
});

test("browser login-wall classification distinguishes sign-in prompts from ordinary page text", () => {
  const noSignals = {
    passwordField: false,
    loginUrl: false,
    loginText: false,
    accountField: false,
    oauthPrompt: false,
    captchaChallenge: false
  };
  assert.equal(classifyLoginWall(noSignals), undefined);
  assert.equal(classifyLoginWall({ ...noSignals, passwordField: true }), "A password sign-in field is visible.");
  assert.equal(classifyLoginWall({ ...noSignals, oauthPrompt: true }), "A login, OAuth, or single-sign-on prompt is visible.");
  assert.equal(classifyLoginWall({ ...noSignals, loginText: true }), undefined);
  assert.equal(classifyLoginWall({ ...noSignals, captchaChallenge: true }), "A CAPTCHA or human-verification challenge is visible.");
});

test("hardware capacity determines safe budgets and parameter tiers", () => {
  const gib = 1024 ** 3;
  assert.equal(calculateSafeModelMemoryBudget({ totalMemoryBytes: 16 * gib }), 8 * gib);
  assert.equal(calculateSafeModelMemoryBudget({ totalMemoryBytes: 32 * gib, gpuVramBytes: 12 * gib }), Math.floor(9.6 * gib));
  assert.equal(calculateSafeModelMemoryBudget({ totalMemoryBytes: 32 * gib, unifiedMemoryBytes: 24 * gib }), 12 * gib);
  assert.equal(calculateTargetParameterTier(4.8 * gib), 3);
  assert.equal(calculateTargetParameterTier(8 * gib), 8);
  assert.equal(calculateTargetParameterTier(12 * gib), 14);
  assert.equal(calculateTargetParameterTier(24 * gib), 30);
  assert.equal(selectOllamaModel({ totalMemoryBytes: 8 * gib }), "llama3.2:3b");
  assert.equal(selectOllamaModel({ totalMemoryBytes: 16 * gib }), "llama3.1:8b");
  assert.equal(selectOllamaModel({ totalMemoryBytes: 32 * gib }), "qwen3:14b");
  assert.equal(selectOllamaModel({ totalMemoryBytes: 64 * gib }), "qwen3-coder:30b");
  assert.equal(selectClosestInstalledModel("qwen3-coder:30b", [
    { name: "llama3.2:3b", details: { parameter_size: "3.2B" } },
    { name: "qwen2.5-coder:7b", details: { parameter_size: "7.6B" } },
    { name: "qwen2.5-coder:14b", details: { parameter_size: "14.7B" } }
  ]).name, "qwen2.5-coder:14b");
  assert.equal(selectClosestInstalledModel("qwen2.5-coder:14b", [
    { name: "llama3.2:3b" },
    { name: "qwen2.5-coder:7b" }
  ]).name, "qwen2.5-coder:7b");
  assert.equal(selectClosestInstalledModel("qwen2.5-coder:7b", []), undefined);
});

test("installed arbitrary Ollama models are ranked by tool capability, memory fit, and parameter count", () => {
  const gib = 1024 ** 3;
  const profile = { totalMemoryBytes: 32 * gib, gpuVramBytes: 16 * gib };
  const models = [
    { name: "llama3.1:8b", size: 5 * gib, details: { parameter_size: "8B" }, capabilities: ["completion", "tools"] },
    { name: "gemma4:12b", size: 12 * gib, details: { parameter_size: "12B" }, capabilities: ["completion", "tools"] },
    { name: "qwen2.5-coder:14b", size: 13 * gib, details: { parameter_size: "14B" }, capabilities: ["completion", "tools"] },
    { name: "devstral:24b", size: 19 * gib, details: { parameter_size: "24B" }, capabilities: ["completion", "tools"] },
    { name: "gemma4:13b-no-tools", size: 8 * gib, details: { parameter_size: "13B" }, capabilities: ["completion"] }
  ];
  const recommendation = recommendOllamaModel(profile, models);
  assert.equal(recommendation.model, "gemma4:12b");
  assert.equal(recommendation.source, "installed");
  assert.equal(recommendation.modelSizeBytes, 12 * gib);
  assert.match(explainOllamaModelRecommendation(recommendation), /tool support.*fits within the 12\.8 GB safe memory budget/i);

  const fineTunedRecommendation = recommendOllamaModel(profile, [
    ...models,
    { name: "palsulearav934/evo-coder:7b", size: 4 * gib, details: { parameter_size: "7B" }, capabilities: ["completion", "tools"] }
  ]);
  assert.equal(fineTunedRecommendation.model, "palsulearav934/evo-coder:7b");

  const constrained = recommendOllamaModel(
    { totalMemoryBytes: 64 * gib, gpuVramBytes: 8 * gib },
    [
      { name: "too-large:16b", size: 6.5 * gib, details: { parameter_size: "16B" }, capabilities: ["tools"] },
      { name: "fits:8b", size: Math.floor(6.4 * gib), details: { parameter_size: "8B" }, capabilities: ["tools"] },
      { name: "not-tool-capable:12b", size: 6 * gib, details: { parameter_size: "12B" }, capabilities: ["completion"] }
    ]
  );
  assert.equal(constrained.model, "fits:8b");
  assert.equal(recommendOllamaModel({ totalMemoryBytes: 8 * gib }, []).source, "suggested");
});

test("Ollama inventory inspects each installed model for actual size, parameters, and tool capability", async () => {
  const requests = [];
  const tags = [
    { name: "llama3.1:8b", size: 5_000, details: { parameter_size: "8B" } },
    { name: "gemma4:12b", size: 7_000, details: { parameter_size: "12B" } }
  ];
  const models = await getInstalledOllamaModels(async (url, init = {}) => {
    requests.push({ url: String(url), init });
    if (String(url).endsWith("/tags")) {
      return new Response(JSON.stringify({ models: tags }), { status: 200 });
    }
    const name = JSON.parse(init.body).model;
    return new Response(JSON.stringify({
      details: { parameter_size: name.includes("gemma") ? "12B" : "8B" },
      capabilities: name.includes("gemma") ? ["completion", "tools"] : ["completion"]
    }), { status: 200 });
  });
  assert.equal(requests.length, 3);
  assert.equal(requests[0].url, "http://localhost:11434/api/tags");
  assert.ok(requests.slice(1).every((request) => request.url === "http://localhost:11434/api/show"));
  assert.ok(requests.slice(1).every((request) => request.init.method === "POST"));
  assert.equal(models[1].size, 7_000);
  assert.equal(models[1].details.parameter_size, "12B");
  assert.deepEqual(models[1].capabilities, ["completion", "tools"]);
});

test("welcome guide uses generic capacity, states the Ollama prerequisite, and explains dynamic selection", async () => {
  const gib = 1024 ** 3;
  const guide = await formatWelcomeGuide({
    totalMemoryBytes: 15.7 * gib,
    gpuVramBytes: 6 * gib
  }, {
    installedModels: [{
      name: "gemma4:12b",
      size: 4 * gib,
      details: { parameter_size: "12B" },
      capabilities: ["completion", "tools"]
    }],
    ollamaAvailable: true
  });
  const sections = [
    "WHAT PROJECT EVO IS",
    "EXECUTION MODES & KEY COMMANDS",
    "RECOMMENDED OLLAMA MODEL FOR THIS MACHINE",
    "COMMAND TO START"
  ];
  const positions = sections.map((section) => guide.indexOf(section));
  assert.ok(positions.every((position) => position >= 0));
  assert.deepEqual(positions, [...positions].sort((first, second) => first - second));
  assert.match(guide, /evo \(Normal \/ Default Mode\).*asks \[y\/N\]/);
  assert.match(guide, /evo --auto \(Automatic Mode\).*autonomously/);
  assert.match(guide, /evo --strict \(Strict Mode\).*explicit \[y\/N\]/);
  assert.match(guide, /Prerequisite: Requires Ollama installed and running locally \(https:\/\/ollama\.com\)/);
  assert.match(guide, /Detected capacity: 6\.0 GB dedicated GPU memory, 15\.7 GB system RAM/);
  assert.match(guide, /Safe model memory budget: 4\.8 GB/);
  assert.match(guide, /Selected installed tool-capable model: gemma4:12b/);
  assert.match(guide, /How Evo selected it: .*tool support.*4\.8 GB safe memory budget/);
  assert.doesNotMatch(guide, /NVIDIA|GeForce|RTX|Apple Silicon|MacBook|ThinkPad/);
  assert.match(guide, /\/model <name>/);
  assert.match(guide, /evo --model <any-ollama-model>/);
  assert.match(guide, /evo init --auto/);
  assert.match(guide, /To start right now, run:\s+evo/);
  assert.match(guide, /evo --auto for autonomous mode/);

  const fallbackGuide = await formatWelcomeGuide({ totalMemoryBytes: 16 * gib }, {
    installedModels: [],
    ollamaAvailable: true
  });
  assert.match(fallbackGuide, /Suggested model for this memory budget: llama3\.1:8b/);
  assert.match(fallbackGuide, /No installed tool-capable model fits within the 8\.0 GB safe memory budget/);
  assert.match(fallbackGuide, /ollama pull llama3\.1:8b/);
});

test("first-run setup dynamically selects Ollama models and auto init uses a nearby installed model", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "evo-auto-setup-test-"));
  const originalFetch = globalThis.fetch;
  const originalEnvironment = {
    provider: process.env.EVO_PROVIDER,
    model: process.env.EVO_MODEL,
    baseUrl: process.env.EVO_BASE_URL
  };
  const hardwareModel = selectOllamaModel(await detectHardwareProfile());
  const questions = [];
  const answers = ["ollama", "", "", "default"];
  try {
    process.env.EVO_PROVIDER = "ollama";
    delete process.env.EVO_MODEL;
    process.env.EVO_BASE_URL = "http://localhost:11434/v1";
    globalThis.fetch = mockOllamaApi([{
      name: hardwareModel,
      size: 1024 ** 3,
      details: { parameter_size: "4B" },
      capabilities: ["completion", "tools"]
    }]);
    const configPath = await runConfigWizard(async (question) => {
      questions.push(question);
      return answers.shift();
    }, { home: directory });
    assert.equal(JSON.parse(await readFile(configPath, "utf8")).model, hardwareModel);
    assert.equal(questions.length, 4);

    process.env.EVO_MODEL = "qwen3-coder:30b";
    globalThis.fetch = mockOllamaApi([
      {
        name: "qwen2.5-coder:7b",
        size: 1024 ** 3,
        details: { parameter_size: "7.6B" },
        capabilities: ["completion", "tools"]
      },
      {
        name: "qwen2.5-coder:14b",
        size: 1024 ** 3,
        details: { parameter_size: "14.7B" },
        capabilities: ["completion", "tools"]
      }
    ]);
    const autoQuestions = [];
    const autoPath = await runConfigWizard(async (question) => {
      autoQuestions.push(question);
      return "n";
    }, { home: directory, auto: true });
    assert.deepEqual(autoQuestions, ["Model qwen3-coder:30b is not pulled in Ollama. Pull it now? [Y/n]: "]);
    assert.equal(JSON.parse(await readFile(autoPath, "utf8")).model, "qwen2.5-coder:14b");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalEnvironment.provider === undefined) delete process.env.EVO_PROVIDER;
    else process.env.EVO_PROVIDER = originalEnvironment.provider;
    if (originalEnvironment.model === undefined) delete process.env.EVO_MODEL;
    else process.env.EVO_MODEL = originalEnvironment.model;
    if (originalEnvironment.baseUrl === undefined) delete process.env.EVO_BASE_URL;
    else process.env.EVO_BASE_URL = originalEnvironment.baseUrl;
    await rm(directory, { recursive: true, force: true });
  }
});

test("Ollama model pulls report live progress and require a successful completion event", async () => {
  const progress = [];
  let requestUrl = "";
  let requestBody = "";
  const responseBody = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"status":"pulling model","total":100,"completed":50}\n'));
      controller.enqueue(new TextEncoder().encode('{"status":"success"}\n'));
      controller.close();
    }
  });
  await pullOllamaModel("qwen2.5-coder:7b", (message) => progress.push(message), async (url, init) => {
    requestUrl = String(url);
    requestBody = init.body;
    return new Response(responseBody, { status: 200 });
  });
  assert.equal(requestUrl, "http://localhost:11434/api/pull");
  assert.deepEqual(JSON.parse(requestBody), { name: "qwen2.5-coder:7b", stream: true });
  assert.ok(progress.some((message) => message.includes("50%")));
  assert.ok(progress.includes("success"));

  await assert.rejects(pullOllamaModel("incomplete", () => undefined, async () =>
    new Response('{"status":"pulling model"}\n', { status: 200 })), /before confirming/);
});

test("root package is ready to publish with global and npx executable names", async () => {
  const manifest = JSON.parse(await readFile(path.join(process.cwd(), "package.json"), "utf8"));
  assert.equal(manifest.private, undefined);
  assert.equal(manifest.bin.evo, "bin/evo.js");
  assert.equal(manifest.bin["project-evo"], "bin/evo.js");
  assert.deepEqual(manifest.files, ["dist", "bin", "README.md"]);
  assert.equal(manifest.scripts.prepublishOnly, "npm run build");
  assert.equal(manifest.scripts.postinstall, "node ./bin/postinstall.js");
  assert.equal(manifest.dependencies.playwright, "^1.65.2");
  assert.equal(manifest.dependencies["pdf-parse"], "^2.4.5");
});

function runCli(cliPath, args, input, home, promptMarkers) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cliPath, ...args], {
      cwd: process.cwd(),
      env: { ...process.env, HOME: home, USERPROFILE: home, EVO_SKIP_BOOTSTRAP: "1" },
      stdio: ["pipe", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    const inputLines = (input.endsWith("\n") ? input.slice(0, -1) : input).split("\n");
    let inputIndex = 0;
    let promptIndex = 0;
    let searchOffset = 0;
    let inputEnded = false;
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      stdout += chunk;
      while (inputIndex < inputLines.length && promptIndex < promptMarkers.length) {
        const promptPosition = stdout.indexOf(promptMarkers[promptIndex], searchOffset);
        if (promptPosition < 0) {
          break;
        }
        searchOffset = promptPosition + promptMarkers[promptIndex].length;
        child.stdin.write(`${inputLines[inputIndex]}\n`);
        inputIndex += 1;
        promptIndex += 1;
      }
      if (inputIndex === inputLines.length && !inputEnded) {
        inputEnded = true;
        child.stdin.end();
      }
    });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", (exitCode) => resolve({ exitCode, stdout, stderr }));
  });
}

test("naming preferences are fallback-only and explicit names are preserved", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "evo-config-test-"));
  const home = path.join(directory, "home");
  const cwd = path.join(directory, "project");
  try {
    await mkdir(path.join(home, ".evo"), { recursive: true });
    await mkdir(cwd, { recursive: true });
    await writeFile(path.join(home, ".evo", "config.json"), JSON.stringify({
      namingConventions: { files: "kebab-case" },
      providerTimeoutMs: 90_000
    }));
    await writeFile(path.join(cwd, ".evorc.json"), JSON.stringify({
      namingConventions: { directories: "snake_case" }
    }));
    const defaults = await loadEvoConfig({ home: path.join(directory, "missing-home"), cwd });
    assert.equal(defaults.providerTimeoutMs, DEFAULT_PROVIDER_TIMEOUT_MS);
    const config = await loadEvoConfig({ home, cwd });
    assert.deepEqual(config.namingConventions, { directories: "snake_case", files: "kebab-case" });
    assert.equal(config.providerTimeoutMs, 90_000);
    assert.equal(normalizeName("NLP studies", "directories"), "NLP studies");
    assert.equal(normalizeName("My Notes.md", "files"), "My Notes.md");
    assert.equal(normalizeName("README.md", "files"), "README.md");
    assert.equal(normalizeName("UserProfile.tsx", "files"), "UserProfile.tsx");
    assert.equal(normalizeName("NLP studies", "directories", config.namingConventions), "NLP studies");
    assert.equal(normalizeName("My<Notes>.md", "files", config.namingConventions, "win32"), "MyNotes.md");
    assert.equal(normalizeName("report. ", "files", undefined, "win32"), "report");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("linked packages are validated and loaded as active tools", async () => {
  const directDefinition = defineEvoPackage({
    name: "typed-addon",
    version: "0.1.0",
    description: "Typed test package",
    tools: [{
      name: "typed_echo",
      description: "Echo a string",
      tier: 0,
      parameters: z.object({ value: z.string() }),
      execute: async ({ value }) => value
    }]
  });
  assert.equal(directDefinition.tools[0].tier, 0);

  const testDirectory = path.dirname(fileURLToPath(import.meta.url));
  const directory = await mkdtemp(path.join(testDirectory, ".evo-package-test-"));
  const packageDirectory = path.join(directory, "linked-addon");
  const registryDirectory = path.join(directory, "registry");
  try {
    const scaffold = await createPackage("scaffold-addon", directory);
    assert.match(await readFile(path.join(scaffold, "index.js"), "utf8"), /scaffold-addon/);

    await mkdir(packageDirectory);
    await writeFile(path.join(packageDirectory, "package.json"), JSON.stringify({
      name: "linked-addon",
      type: "module",
      main: "index.js"
    }));
    await writeFile(path.join(packageDirectory, "index.js"), `
      import { z } from "zod";
      export default {
        name: "linked-addon",
        version: "0.1.0",
        description: "Linked test package",
        tools: [{
          name: "linked_echo",
          description: "Echo the input",
          tier: 0,
          parameters: z.object({ value: z.string() }),
          execute: async ({ value }) => ({ echoed: value })
        }]
      };
    `);

    await linkPackage(packageDirectory, { registryDirectory });
    const loaded = await loadLinkedPackages({ registryDirectory });
    assert.deepEqual(loaded.packages.map((pkg) => pkg.name), ["linked-addon"]);
    assert.equal(loaded.tools[0].name, "linked_echo");
    assert.deepEqual(await loaded.tools[0].execute({ value: "evo" }, 0), { echoed: "evo" });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("context profiler reports platform, paths, runtimes, and a bounded tree", async () => {
  const context = await collectSystemContext();
  assert.ok(["win32", "darwin", "linux"].includes(context.platform));
  assert.equal(typeof context.home, "string");
  assert.equal(typeof context.desktop, "string");
  assert.deepEqual(Object.keys(context.runtimes).sort(), ["git", "node", "python"]);
  assert.ok(context.tree.length <= 101);
});

test("provider timeout defaults to disabled and environment overrides config", () => {
  const previous = {
    timeout: process.env.EVO_TIMEOUT_MS,
    provider: process.env.EVO_PROVIDER,
    model: process.env.EVO_MODEL
  };
  const cloudConfig = { provider: "openai" };
  try {
    process.env.EVO_PROVIDER = "openai";
    delete process.env.EVO_MODEL;
    delete process.env.EVO_TIMEOUT_MS;
    assert.equal(DEFAULT_PROVIDER_TIMEOUT_MS, 0);
    assert.equal(getProviderConfig(0, cloudConfig).timeoutMs, 0);
    assert.equal(getProviderConfig(90_000, cloudConfig).timeoutMs, 90_000);
    process.env.EVO_TIMEOUT_MS = "45000";
    assert.equal(getProviderConfig(90_000, cloudConfig).timeoutMs, 45_000);
    process.env.EVO_TIMEOUT_MS = "0";
    assert.equal(getProviderConfig(90_000, cloudConfig).timeoutMs, 0);
    process.env.EVO_TIMEOUT_MS = "invalid";
    assert.throws(() => getProviderConfig(0, cloudConfig), /EVO_TIMEOUT_MS must be a non-negative safe integer/);
  } finally {
    if (previous.timeout === undefined) delete process.env.EVO_TIMEOUT_MS;
    else process.env.EVO_TIMEOUT_MS = previous.timeout;
    if (previous.provider === undefined) delete process.env.EVO_PROVIDER;
    else process.env.EVO_PROVIDER = previous.provider;
    if (previous.model === undefined) delete process.env.EVO_MODEL;
    else process.env.EVO_MODEL = previous.model;
  }
});

test("Ollama provider requires a selected model instead of assuming one static default", () => {
  const previousProvider = process.env.EVO_PROVIDER;
  const previousModel = process.env.EVO_MODEL;
  try {
    process.env.EVO_PROVIDER = "ollama";
    delete process.env.EVO_MODEL;
    assert.throws(() => getProviderConfig(0, { provider: "ollama" }), /No Ollama model is configured/);
  } finally {
    if (previousProvider === undefined) delete process.env.EVO_PROVIDER;
    else process.env.EVO_PROVIDER = previousProvider;
    if (previousModel === undefined) delete process.env.EVO_MODEL;
    else process.env.EVO_MODEL = previousModel;
  }
});

test("Ollama connection failures include startup and BYOK guidance", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    const cause = Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" });
    throw new TypeError("fetch failed", { cause });
  };
  try {
    await assert.rejects(
      completeChat({
        provider: "ollama",
        model: "test",
        baseUrl: "http://localhost:11434/v1",
        timeoutMs: DEFAULT_PROVIDER_TIMEOUT_MS
      }, [], []),
      /ollama serve.*OpenAI-compatible cloud provider/i
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("chat request uses the configured timeout", async () => {
  const originalFetch = globalThis.fetch;
  const originalTimeout = AbortSignal.timeout;
  let appliedTimeout;
  let requestUrl;
  let requestBody;
  const baseUrl = "https://example.invalid/v1";
  globalThis.fetch = async (url, init) => {
    requestUrl = url;
    requestBody = JSON.parse(init.body);
    return new Response(JSON.stringify({
      choices: [{ message: { content: "ok" } }]
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  AbortSignal.timeout = (milliseconds) => {
    appliedTimeout = milliseconds;
    return new AbortController().signal;
  };
  try {
    await completeChat({
      provider: "openai",
      model: "test",
      baseUrl,
      timeoutMs: 123_456
    }, [], []);
    assert.equal(requestUrl, `${baseUrl}/chat/completions`);
    assert.equal(appliedTimeout, 123_456);
    assert.equal(requestBody.max_tokens, 2048);
  } finally {
    globalThis.fetch = originalFetch;
    AbortSignal.timeout = originalTimeout;
  }
});

test("chat request omits AbortSignal timeout when disabled", async () => {
  const originalFetch = globalThis.fetch;
  const originalTimeout = AbortSignal.timeout;
  let requestSignal = "not-called";
  globalThis.fetch = async (_url, init) => {
    requestSignal = init.signal;
    return new Response(JSON.stringify({
      choices: [{ message: { content: "ok" } }]
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  AbortSignal.timeout = () => {
    throw new Error("AbortSignal.timeout must not be used when timeout is disabled.");
  };
  try {
    await completeChat({
      provider: "openai",
      model: "test",
      baseUrl: "https://example.invalid/v1",
      timeoutMs: 0
    }, [], []);
    assert.equal(requestSignal, undefined);
  } finally {
    globalThis.fetch = originalFetch;
    AbortSignal.timeout = originalTimeout;
  }
});

test("Ollama chat uses the OpenAI-compatible chat-completions endpoint", async () => {
  const originalFetch = globalThis.fetch;
  let requestUrl;
  let request;
  globalThis.fetch = async (url, init) => {
    requestUrl = url;
    request = JSON.parse(init.body);
    return new Response(JSON.stringify({
      choices: [{
        message: {
          role: "assistant",
          content: null,
          tool_calls: [{
            id: "save",
            type: "function",
            function: {
              name: "fs_write_docx",
              arguments: JSON.stringify({ path: "Desktop/notes.docx", title: "Notes", content: "Body" })
            }
          }]
        }
      }]
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const message = await completeChat({
      provider: "ollama",
      model: "qwen2.5-coder:7b",
      baseUrl: "http://localhost:11434/v1",
      timeoutMs: 0
    }, [{ role: "user", content: "Save this as a document." }], []);
    assert.equal(requestUrl, "http://localhost:11434/v1/chat/completions");
    assert.equal(request.tool_choice, "auto");
    assert.equal("options" in request, false);
    assert.equal("keep_alive" in request, false);
    assert.deepEqual(message.tool_calls[0], {
      id: "save",
      type: "function",
      function: {
        name: "fs_write_docx",
        arguments: JSON.stringify({ path: "Desktop/notes.docx", title: "Notes", content: "Body" })
      }
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Ollama JSON text tool calls execute through the agent policy path", async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  const executed = [];
  const events = [];
  const registeredTool = {
    name: "fallback_echo",
    description: "Echo a supplied value",
    parameters: z.object({ value: z.string() }),
    tier: async () => 0,
    execute: async ({ value }) => {
      executed.push(value);
      return { verified: true, value };
    }
  };
  globalThis.fetch = async (_url, init) => {
    const request = JSON.parse(init.body);
    requests.push(request);
    const message = requests.length === 1
      ? {
          content: [
            "I will process both values.",
            "```json",
            '{"name":"fallback_echo","arguments":{"value":"fenced"}}',
            "```",
            '{"name":"fallback_echo","arguments":{"value":"standalone"}}',
            JSON.stringify({ name: "fallback_echo", arguments: JSON.stringify({ value: "encoded" }) })
          ].join("\n")
        }
      : { content: "Finished.\n<tool_response>leaked tool details</tool_response>" };
    return new Response(JSON.stringify({ choices: [{ message }] }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  };

  try {
    const response = await runAgent("Use the echo tool twice.", {
      config: {
        provider: "ollama",
        model: "test",
        baseUrl: "http://localhost:11434/v1",
        timeoutMs: 0
      },
      context: {},
      namingConventions: { directories: "kebab-case", files: "snake_case" },
      mode: "default",
      tools: [registeredTool],
      ask: async () => {
        throw new Error("Tier 0 tool should not prompt.");
      },
      onAction: () => events.push("action"),
      onPlan: () => events.push("plan"),
      onExecute: () => events.push("execute"),
      onVerified: () => events.push("verified")
    });

    assert.equal(response, "Finished.");
    assert.deepEqual(executed, ["fenced", "standalone", "encoded"]);
    assert.deepEqual(events, [
      "plan", "execute", "action", "verified",
      "plan", "execute", "action", "verified",
      "plan", "execute", "action", "verified"
    ]);
    const systemPrompt = requests[0].messages.find((message) => message.role === "system").content;
    assert.match(systemPrompt, /never ask the user how to interact with a webpage/i);
    assert.match(systemPrompt, /browser_extract_page\(\).*browser_type and browser_click/s);
    assert.match(systemPrompt, /credentials only in the visible browser/i);
    assert.ok(systemPrompt.includes(`Home path: ${os.homedir()}`));
    assert.ok(systemPrompt.includes(`Desktop path: ${await resolveDesktop(os.homedir())}`));
    assert.ok(systemPrompt.includes(`Exact resolved HOME path: ${os.homedir()}`));
    assert.ok(systemPrompt.includes(`Exact resolved Desktop path: ${await resolveDesktop(os.homedir())}`));
    assert.match(systemPrompt, /Never use placeholder paths like `<username>` or `YourName`/);
    assert.match(systemPrompt, /Documents path: /);
    assert.match(systemPrompt, /Downloads path: /);
    assert.match(systemPrompt, /Current working directory: /);
    assert.match(systemPrompt, /always use fs_write.*browser_save_resource is only for downloading raw files or assets/is);
    assert.match(systemPrompt, /Treat every explicit folder name, file name, or path.*authoritative/);
    assert.match(systemPrompt, /call fs_list on an existing destination directory.*dominant sibling-file naming style/);
    assert.match(systemPrompt, /Naming is adaptive only when you must invent a name/);
    assert.match(systemPrompt, /Never claim that a file was created, updated, or saved unless fs_write or fs_write_docx.*✔ Verified/is);
    assert.match(systemPrompt, /save the file directly in that folder; do not invent a wrapper subfolder/);
    assert.match(systemPrompt, /PowerShell on Windows.*never use Bash-only syntax such as `\$\(\(\.\.\.\)\)`/);
    assert.match(systemPrompt, /shell_exec already runs inside PowerShell.*Get-CimInstance Win32_VideoController.*without wrapping them in `powershell -command`/);
    assert.match(systemPrompt, /Always check local PC hardware.*through shell_exec, never web browsing.*Win32_Processor.*Win32_ComputerSystem.*nvidia-smi/);
    assert.match(systemPrompt, /nvidia-smi --query-gpu=name,memory\.total --format=csv,noheader/);
    assert.match(systemPrompt, /If that shell query returns empty stdout, immediately run `nvidia-smi` itself as the fallback instead of telling the user to run it manually/);
    assert.match(systemPrompt, /Get-CimInstance Win32_VideoController \| Select-Object Name, AdapterRAM.*without filtering on AdapterDescription/);
    assert.match(systemPrompt, /For Word documents, use fs_write_docx.*fs_write also creates a valid Word document/);
    assert.match(systemPrompt, /opening the page is only the first step and is never completion.*every requested file save has returned `✔ Verified`/);
    assert.doesNotMatch(systemPrompt, /Normalize names accordingly/);
    assert.doesNotMatch(response, /<tool_(?:response|call)\b/i);
    const assistantRequest = requests[1].messages.find((message) => message.role === "assistant");
    assert.equal(assistantRequest.content, "I will process both values.");
    assert.equal(assistantRequest.tool_calls.length, 3);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Ollama inline tool calls recover safe shell arithmetic and execute instead of leaking JSON", async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  const capturedValues = [];
  const tool = {
    name: "capture_random",
    description: "Capture a generated value",
    parameters: z.object({ value: z.string() }),
    tier: async () => 0,
    execute: async ({ value }) => {
      capturedValues.push(value);
      return { verified: true };
    }
  };
  globalThis.fetch = async (_url, init) => {
    requests.push(JSON.parse(init.body));
    const message = requests.length === 1
      ? {
          content: '<tool_call>{"name":"capture_random","arguments":{"value":"Your random number is: " + $(( ( RANDOM % 100 ) + 1 ))}}</tool_call>'
        }
      : { content: "Created." };
    return new Response(JSON.stringify({ choices: [{ message }] }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  };

  try {
    const response = await runAgent("Create a document with a random number from 1 to 100.", {
      config: {
        provider: "ollama",
        model: "test",
        baseUrl: "http://localhost:11434/v1",
        timeoutMs: 0
      },
      context: {},
      namingConventions: { directories: "kebab-case", files: "snake_case" },
      mode: "default",
      tools: [tool],
      ask: async () => {
        throw new Error("Tier 0 tool should not prompt.");
      },
      onAction: () => undefined
    });

    assert.equal(response, "Created.");
    assert.equal(capturedValues.length, 1);
    const generatedValue = Number(capturedValues[0].match(/(\d+)$/)?.[1]);
    assert.ok(generatedValue >= 1 && generatedValue <= 100);
    const assistantRequest = requests[1].messages.find((message) => message.role === "assistant");
    assert.equal(assistantRequest.content, "");
    assert.equal(assistantRequest.tool_calls.length, 1);
    assert.doesNotMatch(response, /\{"name"\s*:/);
    const systemPrompt = requests[0].messages.find((message) => message.role === "system").content;
    assert.match(systemPrompt, /All tool arguments must be valid strict JSON with literal values only.*pick a concrete integer/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Tier 3 shell blocks give the model actionable local-diagnostics guidance", async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (_url, init) => {
    requests.push(JSON.parse(init.body));
    const message = requests.length === 1
      ? {
          content: null,
          tool_calls: [{
            id: "blocked-shell",
            type: "function",
            function: {
              name: "shell_exec",
              arguments: JSON.stringify({ command: "Remove-Item C:\\temp\\file.txt" })
            }
          }]
        }
      : { content: "Use a read-only hardware command." };
    return new Response(JSON.stringify({ choices: [{ message }] }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  };
  try {
    await runAgent("Check my local hardware.", {
      config: { provider: "ollama", model: "test", baseUrl: "http://localhost:11434/v1", timeoutMs: 0 },
      context: {},
      namingConventions: { directories: "kebab-case", files: "snake_case" },
      mode: "default",
      ask: async () => { throw new Error("Tier 3 actions must not prompt."); },
      onAction: () => undefined
    });
    const blockedToolResult = requests[1].messages.find((message) =>
      message.role === "tool" && message.tool_call_id === "blocked-shell");
    assert.ok(blockedToolResult);
    assert.match(blockedToolResult.content, /Blocked by Tier 3 policy/);
    assert.match(blockedToolResult.content, /Get-CimInstance Win32_VideoController \| Select-Object Name, AdapterRAM or nvidia-smi/);
    assert.match(blockedToolResult.content, /do NOT use the browser for local hardware checks/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("agent keeps the browser-to-file goal anchored and writes the requested DOCX", async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  const writes = [];
  const userPrompt = "Open https://news.ycombinator.com, extract the top 5 headlines with points and links, and save HN Top Stories.docx on my Desktop.";
  const headlines = [
    "Story One — 101 points — https://example.test/one",
    "Story Two — 92 points — https://example.test/two",
    "Story Three — 83 points — https://example.test/three",
    "Story Four — 74 points — https://example.test/four",
    "Story Five — 65 points — https://example.test/five"
  ].join("\n");
  const tools = [
    {
      name: "browser_open_visible",
      description: "Open a page",
      parameters: z.object({ url: z.string() }),
      tier: async () => 0,
      execute: async () => ({ title: "Hacker News", finalUrl: "https://news.ycombinator.com/" })
    },
    {
      name: "browser_extract_page",
      description: "Extract page content",
      parameters: z.object({}),
      tier: async () => 0,
      execute: async () => ({ title: "Hacker News", text: headlines })
    },
    {
      name: "fs_write_docx",
      description: "Save a Word document",
      parameters: z.object({ path: z.string(), title: z.string(), content: z.string() }),
      tier: async () => 1,
      execute: async (input) => {
        writes.push(input);
        return { path: input.path, bytes: 2048, verified: true };
      }
    }
  ];
  const call = (id, name, argumentsValue) => ({
    id,
    type: "function",
    function: { name, arguments: JSON.stringify(argumentsValue) }
  });
  globalThis.fetch = async (_url, init) => {
    requests.push(JSON.parse(init.body));
    const response = requests.length === 1
      ? { content: null, tool_calls: [call("open", "browser_open_visible", { url: "https://news.ycombinator.com" })] }
      : requests.length === 2
        ? { content: null, tool_calls: [call("extract", "browser_extract_page", {})] }
        : requests.length === 3
          ? {
              content: null,
              tool_calls: [call("save", "fs_write_docx", {
                path: "Desktop/HN Top Stories.docx",
                title: "HN Top Stories",
                content: headlines
              })]
            }
          : { content: "Saved the requested document." };
    return new Response(JSON.stringify({ choices: [{ message: response }] }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  };

  try {
    const response = await runAgent(userPrompt, {
      config: {
        provider: "ollama",
        model: "test",
        baseUrl: "http://localhost:11434/v1",
        timeoutMs: 0
      },
      context: {},
      namingConventions: { directories: "kebab-case", files: "snake_case" },
      mode: "default",
      tools,
      ask: async () => {
        throw new Error("The test tools should not prompt.");
      },
      onAction: () => undefined
    });

    assert.equal(response, "Saved the requested document.");
    assert.equal(writes.length, 1);
    assert.equal(writes[0].path, "Desktop/HN Top Stories.docx");
    assert.equal(writes[0].title, "HN Top Stories");
    assert.match(writes[0].content, /Story Five — 65 points/);
    const extractionResult = requests[2].messages.find((message) =>
      message.role === "tool" && message.content.includes(userPrompt));
    assert.ok(extractionResult);
    assert.ok(extractionResult.content.includes(userPrompt));
    assert.match(extractionResult.content, /If any requested step such as saving\/writing a file has not been executed yet, use fs_write_docx for \.docx/);
    const verifiedWriteResult = requests[3].messages.find((message) =>
      message.role === "tool" && message.content.includes('"verified":true'));
    assert.match(verifiedWriteResult.content, /✔ Verified: .*"verified":true/);
    const systemPrompt = requests[0].messages.find((message) => message.role === "system").content;
    assert.match(systemPrompt, /Never summarize or explain raw tool output JSON.*immediately call fs_write or fs_write_docx/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("agent nudges repeated browser reads directly to the requested DOCX save", async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  const actions = { open: 0, extract: 0, writes: [] };
  const userPrompt = "Open https://news.ycombinator.com, extract the top stories, and save HN Top Stories.docx on my Desktop.";
  const call = (id, name, args) => ({
    id,
    type: "function",
    function: { name, arguments: JSON.stringify(args) }
  });
  const tools = [
    {
      name: "browser_open_visible",
      description: "Open a page",
      parameters: z.object({ url: z.string() }),
      tier: async () => 0,
      execute: async () => {
        actions.open += 1;
        return { url: "https://news.ycombinator.com/", finalUrl: "https://news.ycombinator.com/" };
      }
    },
    {
      name: "browser_extract_page",
      description: "Extract page content",
      parameters: z.object({}),
      tier: async () => 0,
      execute: async () => {
        actions.extract += 1;
        return { url: "https://news.ycombinator.com/", text: "Story One — 101 points\nStory Two — 92 points" };
      }
    },
    {
      name: "fs_write_docx",
      description: "Save a Word document",
      parameters: z.object({ path: z.string(), title: z.string(), content: z.string() }),
      tier: async () => 0,
      execute: async (input) => {
        actions.writes.push(input);
        return { path: input.path, verified: true };
      }
    }
  ];
  globalThis.fetch = async (_url, init) => {
    requests.push(JSON.parse(init.body));
    const message = requests.length === 1
      ? { content: null, tool_calls: [call("open-1", "browser_open_visible", { url: "https://news.ycombinator.com" })] }
      : requests.length === 2
        ? { content: null, tool_calls: [call("extract-1", "browser_extract_page", {})] }
        : requests.length === 3
          ? { content: null, tool_calls: [call("open-2", "browser_open_visible", { url: "https://news.ycombinator.com/#top" })] }
          : requests.length === 4
            ? { content: null, tool_calls: [call("extract-2", "browser_extract_page", {})] }
            : requests.length === 5
              ? {
                  content: null,
                  tool_calls: [call("save", "fs_write_docx", {
                    path: "Desktop/HN Top Stories.docx",
                    title: "HN Top Stories",
                    content: "Story One — 101 points\nStory Two — 92 points"
                  })]
                }
              : { content: "Saved HN Top Stories.docx." };
    return new Response(JSON.stringify({ choices: [{ message }] }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  };
  try {
    const response = await runAgent(userPrompt, {
      config: { provider: "ollama", model: "test", baseUrl: "http://localhost:11434/v1", timeoutMs: 0 },
      context: {},
      namingConventions: { directories: "kebab-case", files: "snake_case" },
      mode: "default",
      tools,
      ask: async () => { throw new Error("Tier 0 test tools should not prompt."); },
      onAction: () => undefined
    });
    assert.equal(response, "Saved HN Top Stories.docx.");
    assert.equal(actions.open, 1);
    assert.equal(actions.extract, 1);
    assert.equal(actions.writes.length, 1);
    assert.equal(actions.writes[0].path, "Desktop/HN Top Stories.docx");
    const repeatedOpenAdvice = requests[3].messages.find((message) =>
      message.role === "tool" && message.content.includes("You already opened and extracted this page"));
    const repeatedExtractAdvice = requests[4].messages.find((message) =>
      message.role === "tool" && message.content.includes("You already opened and extracted this page"));
    assert.ok(repeatedOpenAdvice);
    assert.ok(repeatedExtractAdvice);
    assert.match(repeatedOpenAdvice.content, /Immediately call fs_write_docx/);
    assert.match(repeatedExtractAdvice.content, /Immediately call fs_write_docx/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("agent retries empty replies and nudges a pending DOCX save after browser navigation", async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  const writes = [];
  const thinkingStatuses = [];
  const userPrompt = "Open https://news.ycombinator.com and save the top stories as HN Top Stories.docx on my Desktop.";
  const tools = [
    {
      name: "browser_open_visible",
      description: "Open a page",
      parameters: z.object({ url: z.string() }),
      tier: async () => 0,
      execute: async () => ({ title: "Hacker News", finalUrl: "https://news.ycombinator.com/" })
    },
    {
      name: "fs_write_docx",
      description: "Save a Word document",
      parameters: z.object({ path: z.string(), title: z.string(), content: z.string() }),
      tier: async () => 1,
      execute: async (input) => {
        writes.push(input);
        return { path: input.path, bytes: 1280, verified: true };
      }
    }
  ];
  const writeCall = {
    id: "save",
    type: "function",
    function: {
      name: "fs_write_docx",
      arguments: JSON.stringify({
        path: "Desktop/HN Top Stories.docx",
        title: "HN Top Stories",
        content: "Story headline — 100 points — https://example.test/"
      })
    }
  };
  globalThis.fetch = async (_url, init) => {
    requests.push(JSON.parse(init.body));
    const message = requests.length === 1
      ? {
          content: null,
          tool_calls: [{
            id: "open",
            type: "function",
            function: { name: "browser_open_visible", arguments: JSON.stringify({ url: "https://news.ycombinator.com" }) }
          }]
        }
      : requests.length === 2 ? { content: "" }
        : requests.length === 3 ? { content: "The page is open." }
          : requests.length === 4 ? { content: null, tool_calls: [writeCall] }
            : { content: "Saved the requested stories." };
    return new Response(JSON.stringify({ choices: [{ message }] }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  };

  try {
    const response = await runAgent(userPrompt, {
      config: {
        provider: "ollama",
        model: "test",
        baseUrl: "http://localhost:11434/v1",
        timeoutMs: 0
      },
      context: {},
      namingConventions: { directories: "kebab-case", files: "snake_case" },
      mode: "default",
      tools,
      ask: async () => {
        throw new Error("The test tools should not prompt.");
      },
      onAction: () => undefined,
      onThinking: (status) => thinkingStatuses.push(status)
    });

    assert.equal(response, "Saved the requested stories.");
    assert.equal(writes.length, 1);
    assert.equal(writes[0].path, "Desktop/HN Top Stories.docx");
    assert.deepEqual(thinkingStatuses, [
      "[Thinking...]",
      "[Finalizing save step...]",
      "[Finalizing save step...]",
      "[Finalizing save step...]",
      "[Thinking...]"
    ]);
    const retryRequest = requests[2].messages.find((message) =>
      message.role === "user" && message.content.includes("Your previous response was empty"));
    assert.ok(retryRequest);
    const saveNudge = requests[3].messages.find((message) =>
      message.role === "user" && message.content.includes("You have not saved the requested file yet"));
    assert.ok(saveNudge);
    const systemPrompt = requests[0].messages.find((message) => message.role === "system").content;
    assert.match(systemPrompt, /Never summarize or explain raw tool output JSON.*immediately call fs_write or fs_write_docx/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("assistant output sanitizer removes leaked tool XML blocks and tags", () => {
  assert.equal(
    sanitizeAssistantText('Saved successfully.\n<tool_response>{"path":"secret"}</tool_response>\n<tool_call name="fs_write">payload</tool_call>\n<tool_request></tool_request>'),
    "Saved successfully."
  );
  assert.equal(sanitizeAssistantText("Before <tool_response>details</tool_response> after"), "Before after");
  assert.equal(sanitizeAssistantText("<tool_request/>"), "");
  assert.equal(
    sanitizeAssistantText('Saved successfully.\n{"name": "fs_write_docx", "arguments": {"path": "Desktop/notes.docx"'),
    "Saved successfully."
  );
  assert.equal(sanitizeAssistantText('Tool details: {"name":"demo","arguments":{}}'), 'Tool details: {"name":"demo","arguments":{}}');
});
