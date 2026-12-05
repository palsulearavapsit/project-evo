# ⚡ Project Evo

> **A local-first, autonomous terminal operator that understands your operating system, executes real shell workflows from plain English, and scales through modular packages.**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20.16-brightgreen.svg)](https://nodejs.org/)
[![Run with npx](https://img.shields.io/badge/npx-project--evo-black.svg)](#quick-start)
[![Local First](https://img.shields.io/badge/Privacy-100%25%20Local--First-orange.svg)](#security--privacy-model)

**Project Evo** bridges natural language intent and operating system execution. Instead of memorizing arcane CLI flags, chaining fragile bash one-liners, or manually scaffolding folders and files, you tell Evo what you want in plain English. Evo inspects your OS context, plans a deterministic sequence of shell and filesystem actions, previews risky operations for your approval, and verifies execution until the job is done.

```text
$ npx project-evo

evo > Create a folder on my desktop called Linear Regression Training and create a Python file called Train Model.py

[Context] OS: macOS (arm64) | Shell: /bin/zsh | Desktop: /Users/alex/Desktop
[Plan]
  1. Create directory: /Users/alex/Desktop/Linear Regression Training
  2. Create file:      /Users/alex/Desktop/Linear Regression Training/Train Model.py

[Plan] Tier 1: fs_mkdir /Users/alex/Desktop/Linear Regression Training
[Action] fs_mkdir: /Users/alex/Desktop/Linear Regression Training
✔ Verified: fs_mkdir completed (/Users/alex/Desktop/Linear Regression Training)
[Plan] Tier 1: fs_write /Users/alex/Desktop/Linear Regression Training/Train Model.py (0 bytes)
[Action] fs_write: /Users/alex/Desktop/Linear Regression Training/Train Model.py (0 bytes)
✔ Verified: fs_write completed (/Users/alex/Desktop/Linear Regression Training/Train Model.py)
```

---

## Table of Contents

1. [Why Project Evo?](#why-project-evo)
2. [Core Philosophy](#core-philosophy)
3. [Key Features](#key-features)
4. [Quick Start](#quick-start)
5. [How It Works (System Architecture)](#how-it-works-system-architecture)
6. [The Autonomy Loop (ReAct Execution Engine)](#the-autonomy-loop-react-execution-engine)
7. [OS Context & Environment Awareness](#os-context--environment-awareness)
8. [Permission Tiers & Safety Guardrails](#permission-tiers--safety-guardrails)
9. [LLM Providers (Local Ollama & BYOK Cloud)](#llm-providers-local-ollama--byok-cloud)
10. [Modular Package & Plugin Architecture](#modular-package--plugin-architecture)
11. [CLI Commands, Flags & Interactive Controls](#cli-commands-flags--interactive-controls)
12. [Configuration (`evo.config.json`)](#configuration-evoconfigjson)
13. [Repository Structure](#repository-structure)
14. [Building Your Own Evo Package](#building-your-own-evo-package)
15. [Security & Privacy Model](#security--privacy-model)
16. [Roadmap](#roadmap)
17. [Contributing](#contributing)
18. [License](#license)

---

## Why Project Evo?

Modern terminals are powerful, but they remain unforgiving:
* **Context Blindness:** Standard shells do not know your project layout, active Python virtual environment, Git branch, or OS path conventions unless you explicitly supply them.
* **Translation Friction:** Turning a natural goal (*"find all `.log` files larger than 50MB modified this week and archive them"*) requires translating human intent into exact `find`, `xargs`, and `tar` syntax—with zero room for typos.
* **Cloud Lock-In & Bloat:** Many AI coding tools require heavy IDE extensions, proprietary cloud accounts, or telemetry pipelines that upload your local directory structure to third-party servers.

**Project Evo** solves this by living natively in your terminal as a zero-install `npx` binary. You own the runtime, you choose the model (100% offline via Ollama or Bring-Your-Own-Key via OpenAI, Anthropic, or Gemini), and you approve every state-changing action before it touches your disk.

---

## Core Philosophy

1. **Zero-Install Friction:** Run anywhere Node.js is installed using `npx project-evo`. No mandatory Docker containers, no global daemon lock-in, and no manual environment setup required to get started.
2. **True OS Literacy:** Evo does not blindly guess commands. Before planning, it resolves your exact OS (`darwin`, `linux`, `win32`), active shell (`zsh`, `bash`, `pwsh`), home/desktop paths, installed runtimes (`python3`, `node`, `git`, `docker`), and working directory tree.
3. **Human-in-the-Loop by Default:** Autonomy without guardrails is dangerous. Evo classifies every tool call into safety tiers—auto-running read-only inspection commands while requiring explicit confirmation before deleting, overwriting, or executing privileged actions.
4. **Extensible via Packages:** The core runtime stays fast and minimal. Specialized workflows (Git automation, Python/Data Science scaffolding, Docker orchestration, system diagnostics, human-supervised browser study) live in modular `@project-evo/*` or community packages.
5. **100% Local-First & BYOK:** No middleman servers, no subscriptions, and no telemetry. Configuration, audit logs, and custom packages live strictly on your machine.

---

## Key Features

* **Natural Language to Shell Execution:** Preserves explicit names exactly (*"Linear Regression Training"* stays `Linear Regression Training`, and `"README.md"` stays `README.md`). When a name is not specified, Evo can match existing sibling naming styles or use clean defaults.
* **Cross-Platform Command Synthesis:** Automatically adapts syntax between POSIX (`bash`/`zsh` on Linux and macOS) and Windows (`PowerShell`/`cmd.exe`).
* **Self-Healing Execution Loop:** Captures `stdout`, `stderr`, and exit codes. If a command fails (e.g., missing parent directory, permission error, or missing CLI dependency), Evo diagnoses the error and proposes a corrected recovery step.
* **Interactive Diff & Command Preview:** Displays exact shell commands and file diffs before mutating your filesystem.
* **Offline & Cloud Model Support:** Seamless switching between local models via **Ollama** (`qwen2.5-coder`, `llama3.3`, `deepseek-r1`) and frontier cloud APIs via **BYOK**.
* **Custom Package System:** Install, create, and publish reusable toolkits that expose new tools, slash commands, and domain prompts to Evo's reasoning engine.
* **Session Audit Trail:** Logs every prompt, planned step, approved command, and exit status locally in `~/.evo/logs/` for full transparency and reproducibility.

---

## Quick Start

### Prerequisites
* **Node.js** `>= 20.16.0` or `>= 22.3.0` (includes `npx`)
* **One LLM Backend:**
  * **Option A (100% Offline):** [Ollama](https://ollama.com/) installed and running locally; Evo inspects installed models and can pull a memory-budgeted suggestion during setup.
  * **Option B (Cloud BYOK):** An API key from OpenAI, Anthropic, or Google Gemini

### 1. What Project Evo Is

Project Evo is a local-first agentic AI that executes real filesystem, terminal, and browser tasks on your machine with human-in-the-loop safety.
**Prerequisite:** Ollama must be installed and running locally ([ollama.com](https://ollama.com)) to power the local LLM.

### 2. Execution Modes & Key Commands

* `evo` (**Normal / Default Mode**) — Auto-approves safe reads and new file creation; asks `[y/N]` before modifying files, running shell commands, or controlling the browser.
* `evo --auto` (**Automatic Mode**) — Runs multi-step browser, file, and command workflows autonomously; pauses for password/login walls while catastrophic commands remain hard-blocked.
* `evo --strict` (**Strict Mode**) — Requires explicit `[y/N]` confirmation for every write, shell, and browser action.
* `evo init` / `evo init --auto` — Configure your provider/model manually or auto-configure for your hardware.
* `evo --model <ollama-model>` — Run with a selected local Ollama model.
* In-session slash commands: `/help`, `/packages`, `/welcome`, `/model [name]`, `/undo` (restore the last overwritten file), `/exit`.

### 3. Dynamic Ollama Model Selection

Onboarding reports generic compute capacity, then checks Ollama's installed models using `/api/tags` and `/api/show` (file size, parameter count, and tool capability). Evo computes a safe model budget from 80% of dedicated GPU memory, or 50% of system RAM on CPU and unified-memory machines. It selects the largest tool-capable installed model by parameter count that fits that budget; the guide explains the choice.

If none of the installed tool-capable models fits, Evo computes a 3B, 8B, 14B, or 30B target tier from the same memory budget and suggests a model to pull. There is no single fixed best model. Use `evo --model <ollama-model>`, `evo init`, or `/model <name>` in the REPL to change models; `/model` without a name lists installed models.

### 4. Command to Start

Install globally once, then start from any directory:

```bash
npm install -g project-evo
evo
```

Or run immediately without a global install:

```bash
npx project-evo
```

```text
+--------------------------------------------------------------+
| To start right now, run:  evo                               |
| Or use evo --auto for autonomous mode.                       |
+--------------------------------------------------------------+
```

### Configure Your Model Backend

On first launch, Evo displays the onboarding guide, then saves your provider, selected model, base URL, and approval mode to `~/.evo/config.json`. Re-run the interactive wizard at any time:

```bash
evo init
evo init --auto
# Or, when running from this repository:
npx . init
```

API keys are never saved in this file. Continue to provide them through the environment:

```bash
# For 100% Local Execution (Ollama)
export EVO_PROVIDER=ollama
export EVO_MODEL="your-installed-ollama-model"

# Or for Cloud BYOK (Example: OpenAI / Gemini / Anthropic)
export EVO_PROVIDER=openai
export EVO_MODEL=gpt-4o
export OPENAI_API_KEY="sk-..."
```

### Run a Single One-Shot Command

Execute a task directly from your existing shell prompt and exit:

```bash
npx project-evo "Create a folder on my desktop called Linear Regression Training and create a Python file called Train Model.py"
```

### Run from this workspace

```bash
npm install
npm run build
npx .
# Or: node ./bin/evo.js
```

The installer checks Ollama and prints a one-line start instruction if it is unavailable. It also checks Playwright Chromium and installs it automatically when missing. Evo preserves names explicitly requested by the user; for names it must invent, it follows existing workspace or sibling-file conventions when possible, then falls back to `kebab-case` directories and `snake_case` files. Existing files are journaled before overwrite and can be restored with `/undo`. `shell_exec` keeps a small Tier 0 inspection allowlist, prompts before running supported developer commands, and hard-blocks destructive commands.

---

## How It Works (System Architecture)

Project Evo decouples **natural language reasoning** from **deterministic OS execution** through four clean architectural layers:

```text
┌──────────────────────────────────────────────────────────────────────┐
│                        1. Terminal UI Layer                          │
│   Interactive REPL • Streaming Output • Diff Preview • Approval UI   │
└──────────────────────────────────┬───────────────────────────────────┘
                                   │
┌──────────────────────────────────▼───────────────────────────────────┐
│                    2. System Context Profiler                        │
│  OS/Arch • Active Shell • CWD Tree • Desktop/Home Paths • Toolchains │
└──────────────────────────────────┬───────────────────────────────────┘
                                   │
┌──────────────────────────────────▼───────────────────────────────────┐
│                  3. Cognitive Planner & LLM Router                   │
│     System Prompt + Tool Schemas + Conversation Memory + ReAct Loop  │
│         ├── Local Adapter  (Ollama REST API - localhost:11434)       │
│         └── Cloud Adapter  (OpenAI / Anthropic / Gemini SDKs)        │
└──────────────────────────────────┬───────────────────────────────────┘
                                   │
┌──────────────────────────────────▼───────────────────────────────────┐
│                4. Policy Guardrail & Execution Engine                │
│   Tier Classifier (Read / Write / Destructive) -> HITL Prompt        │
│   ├── Core Shell Executor (node:child_process spawn / pty)           │
│   ├── Core Filesystem Tools (atomic read/write/patch/mkdir)          │
│   └── Loaded Evo Packages (@project-evo/* & local plugins)           │
└──────────────────────────────────────────────────────────────────────┘
```

### Why We Don't Build a Custom OS Kernel
Operating systems already expose complete, battle-tested interfaces via **POSIX shells (`zsh`/`bash`)**, **Windows PowerShell**, and **native Node.js system APIs (`node:fs`, `node:os`, `node:child_process`)**. Project Evo acts as an intelligent control plane on top of your existing kernel—translating high-level human goals into native system calls while enforcing strict user-space permission boundaries.

---

## The Autonomy Loop (ReAct Execution Engine)

When you give Project Evo a task, it does not just fire off a single blind shell command. It runs a bounded **Reason -> Act -> Observe -> Verify** loop:

1. **Context Hydration:** Evo gathers lightweight metadata about your machine (OS platform, current directory, target folders like `~/Desktop`, and available binaries).
2. **Intent Normalization:** Explicit folder and file names are preserved exactly, including case and spaces. For names the user leaves unspecified, Evo checks workspace examples and existing sibling files before selecting a matching style or a clean default.
3. **Structured Tool Selection:** Instead of scraping raw markdown text for shell commands, Evo uses strict **JSON Schema Tool Calling** (`fs_mkdir`, `fs_write`, `shell_exec`, `fs_search`, etc.).
4. **Safety Classification:** The Policy Engine inspects the exact command and target paths before execution.
5. **Execution & Observation:** Commands run in a controlled child process with real-time `stdout`/`stderr` streaming and timeout protection.
6. **Post-Action Verification:** Evo checks exit codes and filesystem state (e.g., confirming `game.py` was actually created at the expected path) before reporting completion.

---

## OS Context & Environment Awareness

To understand your laptop accurately without leaking sensitive data or overflowing the LLM's context window, Evo builds a structured **Environment Snapshot** at session startup:

| Context Signal | How Evo Collects It | Why It Matters |
| :--- | :--- | :--- |
| **OS & Architecture** | `os.platform()`, `os.arch()`, `os.release()` | Chooses `mkdir -p` vs `New-Item -ItemType Directory` |
| **Active Shell** | `process.env.SHELL` / `COMSPEC` | Ensures quoting, escaping, and env variable syntax match |
| **Resolved User Paths** | `os.homedir()`, XDG user dirs, Desktop/Documents resolution | Accurately locates `Desktop` even on localized or OneDrive-redirected systems |
| **Directory Snapshot** | Bounded depth-2 tree of `process.cwd()` (respecting `.gitignore`) | Understands existing project files without scanning your entire hard drive |
| **Installed Runtimes** | Fast `which` / `where` probe (`python3`, `node`, `git`, `pip`, `docker`) | Knows whether to invoke `python` or `python3`, `npm` or `pnpm` |
| **Git State** | `git rev-parse --abbrev-ref HEAD` & `git status --short` | Prevents accidental overwrites on dirty working trees |

---

## Permission Tiers & Safety Guardrails

Giving an autonomous agent shell access requires defense-in-depth. Every tool invocation passes through Evo's **Four-Tier Policy Engine**:

### Tier 0: Read-Only & Inspection (`AUTO-APPROVE`)
Non-mutating commands that gather context without altering system state.
* *Examples:* `pwd`, `ls`, `git status --short`, `git diff --stat`, runtime version checks, `fs_find`, and `fs_read_doc`
* *Behavior:* Runs automatically with subtle status output.

### Tier 1: Additive & Non-Destructive Writes (`AUTO-APPROVE` or `NOTIFY`)
Non-mutating inspection, including reading a visible browser page, plus creating new directories or files through built-in filesystem tools without overwriting existing data.
* *Examples:* `browser_extract_page`, `fs_mkdir` for a new directory, `fs_write` or `fs_write_docx` for a new file
* *Behavior:* Runs automatically outside strict mode. Set `approvalMode: "strict"` to require confirmation.

### Tier 2: State Mutation & Overwrites (`CONFIRM REQUIRED`)
Modifying existing files, running supported development commands, browser operations, and other state changes.
* *Examples:* Overwriting an existing file; `python`, `pip`, `git`, `dir`, `findstr`, and `Get-ChildItem`; and visible browser navigation, typing, clicking, key presses, scrolling, or resource saves.
* *Behavior:* In default mode, pauses execution and prompts `[y/N]` before the action. `--auto` can approve Tier 2 actions.

### Tier 3: Destructive & Privileged Operations (`HARD GUARDRAIL`)
Recursive deletions, disk formatting, permission escalations, or commands targeting system roots (`/`, `C:\Windows`, `~/.ssh`).
* *Examples:* `rm -rf`, `sudo`, `chmod 777`, `dd`, `mkfs`, piping `curl | bash`
* *Behavior:* Blocked outright, including in `--auto` mode. Unsupported shell commands are also blocked rather than passed to a shell.

---

## LLM Providers (Local Ollama & BYOK Cloud)

Project Evo uses a unified provider interface so you can switch brains with a single flag without changing how tools or packages work.

| Provider | Execution Mode | Recommended Models | Setup Requirement |
| :--- | :--- | :--- | :--- |
| **Ollama** | 100% Offline / Local | Any installed tool-capable model; selection checks actual size, parameter count, and capabilities | Local Ollama daemon (`http://localhost:11434`) |
| **OpenAI-Compatible** | Cloud, Local, or Custom | OpenAI-compatible APIs and local servers | `EVO_PROVIDER`, `EVO_MODEL`, optional `EVO_BASE_URL` and `EVO_API_KEY` |

---

## Modular Package & Plugin Architecture

Project Evo is designed as a lightweight core orchestrator powered by composable packages. The MVP supports built-in packages and linking local custom packages.

### Built-In Core Packages
* `@project-evo/core-fs`: Directory creation, UTF-8 reads/writes, valid `.docx` generation, bounded filename search, plain-text/PDF reading, and an overwrite undo journal.
* `@project-evo/core-shell`: Tier 0 inspection commands, confirmed development commands, and constrained new-item creation.
* `@project-evo/browser`: Visible Playwright Chromium tools for user-supervised, multi-step study and page/resource extraction.

The installer sets up Playwright Chromium automatically when it is missing. Visible browser sessions use a persistent profile at `~/.evo/browser-profile` (override with `EVO_BROWSER_PROFILE_DIR`) so cookies and sign-in state can persist across runs. Evo tries installed Chrome, then Edge, then Playwright's bundled Chromium. `browser_extract_page` is Tier 1 and returns clean page text plus numbered visible interactive elements. Browser actions are Tier 2 by default; `--auto` approves those actions automatically. Evo can inspect pages, type into non-password fields, click controls, use keyboard navigation, scroll for dynamic results, and extract results across multiple steps without asking how to operate the page. It pauses only when a login, OAuth/SSO, password, or CAPTCHA wall is detected, or when the agent explicitly requests human help. Complete sign-in and 2FA only in the visible browser window; never provide credentials in chat or tool arguments. Browser providers may apply their own security checks; Evo does not bypass them.

### Linked Local Packages
Link a package you have reviewed into the local Evo registry:

```bash
npx project-evo pkg link ./my-custom-evo-package
npx project-evo pkg list
```

---

## CLI Commands, Flags & Interactive Controls

### Command-Line Usage

```bash
# Start interactive terminal session
npm install -g project-evo
evo
npx project-evo
npx project-evo init
npx project-evo init --auto
evo --model "your-installed-ollama-model"

# Execute a single prompt and exit
npx project-evo "Organize all PDFs in ~/Downloads into folders by year"

# Configure a local Ollama model
EVO_PROVIDER=ollama EVO_MODEL="your-installed-ollama-model" npx project-evo

# Strict mode: prompt for every tool action
npx project-evo --strict

# Trusted mode: auto-approve Tier 0, 1, and 2 actions (Tier 3 remains protected)
npx project-evo --auto

# Dry-run mode: preview tool actions without executing anything
npx project-evo --dry-run "Clean up node_modules older than 30 days"

# Local package management
npx project-evo pkg list
npx project-evo pkg link ./my-evo-package
npx project-evo pkg create evo-pkg-example
```

### Interactive REPL Slash Commands
Inside an active `evo >` session, use built-in slash commands to control state:

* `/context` — Inspect the exact OS, shell, and directory metadata currently visible to Evo.
* `/packages` — List all active packages and registered tools.
* `/model` — List installed Ollama models and mark the active one.
* `/model <name>` — Switch to an installed Ollama model without restarting.
* `/welcome` — Show the onboarding guide and current model selection reasoning.
* `/mode [default|strict|auto|dry-run]` — Switch safety approval levels on the fly.
* `/history` — View actions executed during the current session.
* `/undo` — Restore the previous contents of the most recently overwritten file.
* `/exit` — Terminate the session cleanly.

---

## Configuration (`evo.config.json`)

The first-run wizard (`evo init` or `npx project-evo init`) saves the provider, dynamically selected Ollama model (or chosen cloud model), base URL, and approval mode in `~/.evo/config.json`. Use `evo init --auto` to inspect installed Ollama models and select a fitting tool-capable model without the provider wizard. Environment variables override the saved provider/model/base URL; API keys remain environment-only. Evo also reads `namingConventions` as fallback preferences for names it must invent, plus `providerTimeoutMs`, then applies any project-level overrides from `./.evorc.json`. Explicit user-provided names always take precedence. `EVO_TIMEOUT_MS` overrides the configured provider timeout. The default is `0` (no request timeout).

```json
{
  "provider": "ollama",
  "model": "your-installed-ollama-model",
  "baseUrl": "http://localhost:11434/v1",
  "approvalMode": "default",
  "namingConventions": {
    "directories": "kebab-case",
    "files": "snake_case"
  },
  "providerTimeoutMs": 0
}
```

---

## Repository Structure

```text
project-evo/
├── bin/
│   └── evo.js                     # Executable CLI entrypoint exposed via package.json "bin"
├── packages/
│   ├── core/                      # Main orchestrator, ReAct loop, context profiler, policy, and registry
│   │   ├── src/
│   │   │   ├── agent/             # Planner, ReAct execution loop, self-healing error recovery
│   │   │   ├── context/           # OS, shell, runtime, and directory tree collectors
│   │   │   ├── policy/            # Tier 0-3 classifier, path sandboxing, blocklists
│   │   │   ├── providers/         # Unified adapters for Ollama, OpenAI, Anthropic, Gemini
│   │   │   ├── registry/          # Linked package loader and Zod tool validator
│   │   │   └── ui/                # Terminal renderer, diff viewer, interactive prompts
│   │   └── package.json
│   ├── core-fs/                   # Built-in atomic filesystem tools
│   ├── core-shell/                # Built-in cross-platform shell execution tools
│   ├── plugin-browser/             # Visible, human-supervised Playwright study tools
│   ├── plugin-git/                # Official Git workflow package
│   └── plugin-python/             # Official Python environment & scaffolding package
├── docs/
│   ├── ARCHITECTURE.md            # Deep dive into the ReAct loop and tool calling protocol
│   ├── SECURITY.md                # Threat model, sandboxing rules, and disclosure policy
│   └── CREATING_PACKAGES.md       # Guide for authoring and publishing custom Evo packages
├── tests/
│   ├── unit/                      # Policy classifier, path normalization, prompt builder tests
│   └── integration/               # Sandboxed filesystem and mock-LLM end-to-end tests
├── package.json                   # Workspace root & npm publish configuration
├── tsconfig.json                  # Strict TypeScript configuration
└── LICENSE                        # MIT License
```

---

## Building Your Own Evo Package

Anyone can extend Project Evo by exporting a standard `EvoPackage` definition. Scaffold a new package with `npx project-evo pkg create evo-pkg-docker` or create one manually:

```typescript
// my-evo-package/index.ts
import { defineEvoPackage, z } from "project-evo/sdk";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export default defineEvoPackage({
  name: "evo-pkg-docker",
  version: "0.1.0",
  description: "Inspect and manage local Docker containers from natural language",

  tools: [
    {
      name: "docker_list_containers",
      description: "List running or stopped Docker containers on the host machine",
      tier: 0, // Read-only -> auto-approved
      parameters: z.object({
        all: z.boolean().default(false).describe("Include stopped containers"),
      }),
      execute: async ({ all }) => {
        const args = all ? ["ps", "-a", "--format", "json"] : ["ps", "--format", "json"];
        const { stdout } = await execFileAsync("docker", args);
        return { containers: stdout.trim() };
      },
    },
    {
      name: "docker_restart_container",
      description: "Restart a specific Docker container by name or ID",
      tier: 2, // State mutation -> requires user confirmation
      parameters: z.object({
        containerId: z.string().min(1).describe("Container name or ID"),
      }),
      execute: async ({ containerId }) => {
        const { stdout } = await execFileAsync("docker", ["restart", containerId]);
        return { restarted: stdout.trim() };
      },
    },
  ],
});
```

Link and test your package locally in seconds:

```bash
npx project-evo pkg link ./my-evo-package
npx project-evo "List the local containers"
```

Linked packages are trusted local JavaScript modules and run in the Evo process. Review package code before linking it. Each tool's declared tier is enforced by Evo's policy engine; Tier 3 tools are blocked.

---

## Security & Privacy Model

* **Zero Telemetry:** Project Evo collects zero analytics, crash reports, or usage metrics.
* **Minimal Context Exposure:** Evo never uploads file contents unless a task explicitly requires reading a specific file, and sensitive directories (`~/.ssh`, `~/.aws`, `.env` files) are masked and excluded from automatic context scans.
* **Argument-Safe Execution:** Built-in tools prefer parameterized execution (`execFile` / `spawn` with argument arrays) over raw string interpolation wherever possible to eliminate shell injection vectors.
* **Restricted Shell Execution:** `shell_exec` uses an explicit executable allowlist and `execFile` rather than a shell; supported developer commands require confirmation, and destructive patterns are hard-blocked.
* **Undo Journal:** Before an approved overwrite, Evo stores a local backup under `~/.evo/journal/`; `/undo` restores the latest backup.
* **Human-Supervised Browser:** Chromium is visible, authentication/2FA is manual, and interactive browser tools follow the Tier 2 approval mode. Read-only page snapshots are Tier 1. Only study material the user is authorized to access and save should be collected.
* **Session History:** Actions are listed in `/history` for the current interactive session.

---

## Roadmap

- [x] **v0.1 — Core CLI & ReAct Engine:** Natural language intent parsing, OS/shell detection, `fs` + `shell` tools, and Tier 0–3 approval prompts.
- [x] **v0.2 — Multi-Provider Router:** Native support for local Ollama models and cloud BYOK providers.
- [x] **v0.3 — Modular Package SDK (`project-evo/sdk`):** Linked package loader, `pkg list/link/create` CLI commands, and Zod schema validation.
- [x] **v0.4 — Interactive Setup & Study Tools:** Persistent provider setup, filesystem undo journal, confirmed developer commands, local document search, and human-supervised browser tools.
- [ ] **v0.5 — Sandboxed Execution Mode:** Optional macOS `sandbox-exec` / Linux `bubblewrap` isolation for untrusted multi-step workflows.
- [ ] **v0.6 — Interactive TUI Dashboard:** Split-pane terminal interface showing live plan progress, command output, and file diffs side by side.

---

## Contributing

Contributions are welcome! Whether you want to improve cross-platform Windows/Linux shell compatibility, tighten safety rules, or publish a new `@project-evo/*` package:

1. Fork the repository and create a feature branch (`git checkout -b feat/your-feature`).
2. Install dependencies (`npm install`) and run the test suite (`npm test`).
3. Ensure your changes pass type-checking and linting (`npm run check`).
4. Open a Pull Request with a clear description of the problem solved and any new safety considerations.

---

## License

Distributed under the **MIT License**. See [`LICENSE`](LICENSE) for full details.