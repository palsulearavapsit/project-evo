import os from "node:os";
import { authorizeAction, getShellCommandBlockReason, type ApprovalMode } from "../policy/index.js";
import { completeChat, type ChatMessage, type ProviderConfig } from "../providers/index.js";
import { agentTools, providerToolDefinitions } from "./tools.js";
import type { AgentTool } from "./types.js";
import type { NamingConventions } from "../config/index.js";
import { resolveUserDirectoryRoots, type UserDirectoryRoots } from "../../../core-fs/src/index.js";

export interface AgentOptions {
  config: ProviderConfig;
  context: unknown;
  namingConventions: NamingConventions;
  mode: ApprovalMode;
  dryRun?: boolean;
  tools?: AgentTool[];
  ask: (prompt: string) => Promise<string>;
  onAction: (action: { name: string; input: unknown; result: unknown }) => void;
  onThinking?: (status: string) => void;
  onPlan?: (action: { name: string; label: string; tier: number }) => void;
  onExecute?: (action: { name: string; label: string; cwd: string }) => void;
  onVerified?: (action: { name: string; label: string }) => void;
  onBlocked?: (action: { name: string; label: string; reason: string }) => void;
  onFailure?: (action: { name: string; label: string; reason: string }) => void;
}

const READ_STEP_TOOLS = new Set(["browser_open_visible", "browser_extract_page", "fs_read", "fs_list"]);
const FILE_WRITE_TOOLS = new Set(["fs_write", "fs_write_docx"]);

export async function runAgent(prompt: string, options: AgentOptions): Promise<string> {
  const activeTools = options.tools ?? agentTools;
  const toolMap = new Map<string, AgentTool>(activeTools.map((tool) => [tool.name, tool]));
  const homePath = os.homedir();
  const cwd = process.cwd();
  const directoryRoots = getContextDirectoryRoots(options.context, homePath, cwd)
    ?? await resolveUserDirectoryRoots({ home: homePath, cwd });
  const messages: ChatMessage[] = [
    {
      role: "system",
      content: [
        "You are Project Evo, a local-first terminal assistant.",
        "Use the supplied tools for filesystem and machine actions; never claim an action happened unless its result verifies it.",
        "All tool arguments must be valid strict JSON with literal values only—never write code expressions, string concatenation (`+`), or shell variables (`$RANDOM`) inside JSON arguments. If the user asks for a random number, pick a concrete integer yourself (for example, 42).",
        "Never claim that a file was created, updated, or saved unless fs_write or fs_write_docx actually executed in this request and its tool result contains `✔ Verified` and `verified: true`. A directory creation, intended path, or generated content is not proof a file exists; if no verified write occurred, clearly say the file was not saved.",
        "Always invoke tools via native tool calling rather than printing JSON in text, and always use forward slashes `/` or escaped backslashes `\\\\` in Windows file paths.",
        "Treat every explicit folder name, file name, or path in the user's request as authoritative. Preserve its spelling, capitalization, spaces, hyphens, underscores, and extension exactly; never normalize an explicit name to match a convention.",
        `Naming is adaptive only when you must invent a name: use the workspace tree as examples, and call fs_list on an existing destination directory before inventing a filename so you can match its dominant sibling-file naming style. If no clear sibling pattern exists, use ${options.namingConventions.directories} for invented directory names and ${options.namingConventions.files} for invented file names.`,
        "Filesystem paths preserve user-provided names and sanitize only characters invalid on the current operating system; Windows-invalid characters are stripped and Windows trailing dots/spaces are removed.",
        `Home path: ${directoryRoots.home}`,
        `Desktop path: ${directoryRoots.desktop}`,
        `Exact resolved HOME path: ${directoryRoots.home}`,
        `Exact resolved Desktop path: ${directoryRoots.desktop}`,
        `Documents path: ${directoryRoots.documents}`,
        `Downloads path: ${directoryRoots.downloads}`,
        `Current working directory: ${directoryRoots.cwd}`,
        "Never use placeholder paths like `<username>` or `YourName`; use the exact resolved HOME and Desktop paths shown above.",
        "Determine the target directory and filename only from the user's request. Map 'on my desktop' to the Desktop path, 'in downloads' to Downloads, 'in documents/college' to Documents/college, and 'here' to the current working directory. When the user specifies a destination folder and asks for a file, save the file directly in that folder; do not invent a wrapper subfolder unless they explicitly request a new folder. If no location is specified, create a sensible task-named subfolder in the current working directory. Never guess root-drive paths such as `/Desktop/...` or default to Desktop when the user did not ask for it.",
        "Filesystem tools resolve `~/...`, `Desktop/...`, `Documents/...`, and `Downloads/...` relative to the real user directories shown above.",
        "For Word documents, use fs_write_docx with the requested .docx path and the document title/body. fs_write also creates a valid Word document automatically when its path ends in .docx. Never substitute fs_mkdir or plain text with a .docx extension for a document write.",
        "The active shell is PowerShell on Windows (win32); shell_exec already runs inside PowerShell, so use read-only cmdlets directly (for example, Get-CimInstance Win32_VideoController | Select-Object Name, AdapterRAM) without wrapping them in `powershell -command`. Use PowerShell-compatible syntax and never use Bash-only syntax such as `$((...))` on Windows. On other platforms, use the detected shell syntax. Shell tools accept only approved local inspection and developer executables, use direct argument-safe execution, and reject destructive or chained commands. Tier 2 actions require user approval in the current mode. Do not request secrets.",
        "Always check local PC hardware and operating-system specifications through shell_exec, never web browsing. Use local read-only commands such as Get-CimInstance Win32_Processor, Get-CimInstance Win32_ComputerSystem, or nvidia-smi. For NVIDIA GPU name or VRAM questions, prefer `nvidia-smi --query-gpu=name,memory.total --format=csv,noheader`. If that shell query returns empty stdout, immediately run `nvidia-smi` itself as the fallback instead of telling the user to run it manually. Alternatively use `Get-CimInstance Win32_VideoController | Select-Object Name, AdapterRAM` without filtering on AdapterDescription.",
        "For browser tasks, if no page is open, call browser_open_visible on the requested URL. Never ask the user how to interact with a webpage. Inspect browser_extract_page(), then use browser_type and browser_click step by step, refreshing the snapshot after page changes. Use browser_press_key and browser_scroll when needed, and extract the results yourself. Only wait for the user when a login/password/2FA/CAPTCHA wall is detected by the browser or when browser_request_human_help is genuinely necessary. The user must enter credentials only in the visible browser, never in chat or tool arguments.",
        "For multi-step requests such as 'open a page, extract information, and save it', opening the page is only the first step and is never completion. Use the browser_open_visible page preview, continue with any required extraction, then execute every requested output action. Do not report completion until each requested step has returned successfully and every requested file save has returned `✔ Verified` with `verified: true`.",
        "Never summarize or explain raw tool output JSON to the user when the user asked you to extract data and save it to a file; immediately call fs_write or fs_write_docx with the extracted items, then confirm only after the verified write result.",
        "When writing synthesized Markdown notes or summaries from extracted page content, always use fs_write. For requested .docx files always use fs_write_docx; for .md or .txt reports use fs_write. browser_save_resource is only for downloading raw files or assets, never for saving extracted information as a report or Word document.",
        `Current system context: ${JSON.stringify(options.context)}`
      ].join("\n")
    },
    { role: "user", content: prompt }
  ];
  const toolDefinitions = providerToolDefinitions(activeTools);
  const fileSaveRequested = /\b(?:save|write|create)\b|\.(?:docx|md|txt|json|csv|py)\b/i.test(prompt);
  let emptyResponseRetries = 0;
  let saveReminderSent = false;
  let completedReadStep = false;
  let fileWriteToolCalled = false;
  const executedBrowserReadCalls = new Set<string>();
  const extractedBrowserPages = new Set<string>();
  let activeBrowserPageKey: string | undefined;

  for (let turn = 0; turn < 24; turn += 1) {
    options.onThinking?.(
      fileSaveRequested && completedReadStep && !fileWriteToolCalled
        ? "[Finalizing save step...]"
        : "[Thinking...]"
    );
    const message = await completeChat(options.config, messages, toolDefinitions);
    messages.push(message);
    const calls = message.tool_calls ?? [];
    if (calls.length === 0) {
      const assistantText = sanitizeAssistantText(message.content ?? "");
      if (!assistantText && emptyResponseRetries < 2) {
        emptyResponseRetries += 1;
        messages.push({
          role: "user",
          content: "Your previous response was empty or did not invoke a tool. Continue executing the remaining steps of the user's request now."
        });
        continue;
      }
      if (fileSaveRequested && completedReadStep && !fileWriteToolCalled && !saveReminderSent) {
        saveReminderSent = true;
        messages.push({
          role: "user",
          content: "You have not saved the requested file yet. Call fs_write_docx for a requested .docx file, or fs_write for .md/.txt text, using the requested path and the content already extracted. browser_save_resource is only for downloading raw files/assets; do not reopen or re-extract the page."
        });
        continue;
      }
      if (!assistantText) {
        return "I could not continue because the model returned empty responses after two retries. No further actions were taken.";
      }
      return assistantText;
    }
    emptyResponseRetries = 0;
    for (const call of calls) {
      const tool = toolMap.get(call.function.name);
      if (!tool) {
        messages.push({ role: "tool", tool_call_id: call.id, content: `Error: unknown tool ${call.function.name}` });
        continue;
      }
      if (FILE_WRITE_TOOLS.has(tool.name)) {
        fileWriteToolCalled = true;
      }
      let output: string;
      try {
        const input: unknown = JSON.parse(call.function.arguments);
        const parsed = tool.parameters.parse(input);
        const browserReadCallKey = tool.name === "browser_open_visible" || tool.name === "browser_extract_page"
          ? normalizeBrowserReadCall(tool.name, parsed, activeBrowserPageKey)
          : undefined;
        if (browserReadCallKey && executedBrowserReadCalls.has(browserReadCallKey)) {
          const repeatedPageKey = tool.name === "browser_open_visible" && isRecord(parsed) && typeof parsed.url === "string"
            ? normalizeBrowserUrl(parsed.url)
            : activeBrowserPageKey;
          const instruction = repeatedPageKey && extractedBrowserPages.has(repeatedPageKey)
            ? "You already opened and extracted this page. Do NOT open or extract it again. Immediately call fs_write_docx (for .docx files) or fs_write (for text/markdown files) with the extracted content now."
            : "You already opened this page. Do NOT open it again. Call browser_extract_page once if needed, then immediately call fs_write_docx (for .docx files) or fs_write (for text/markdown files) with the extracted content.";
          messages.push({ role: "tool", tool_call_id: call.id, content: instruction });
          continue;
        }
        const tier = await tool.tier(parsed);
        const label = describeAction(tool.name, parsed);
        options.onPlan?.({ name: tool.name, label, tier });
        if (options.dryRun) {
          options.onBlocked?.({ name: tool.name, label, reason: "Dry run; action was not executed." });
          messages.push({
            role: "tool",
            tool_call_id: call.id,
            content: "Dry run: action previewed but not executed."
          });
          continue;
        }
        const approved = await authorizeAction(
          tier,
          tool.name === "shell_exec" ? `${label}\nCWD: ${process.cwd()}` : `${tool.name} ${label}`,
          options.mode,
          options.ask
        );
        if (!approved) {
          const reason = tier === 3
            ? tool.name === "shell_exec" ? getShellCommandBlockReason(label) : "Tier 3 action blocked by policy."
            : "Action rejected by the user.";
          options.onBlocked?.({ name: tool.name, label, reason });
          output = reason;
        } else {
          options.onExecute?.({ name: tool.name, label, cwd: process.cwd() });
          const result = await tool.execute(parsed, tier);
          const resultUrl = tool.name.startsWith("browser_") && isRecord(result)
            ? typeof result.finalUrl === "string" ? result.finalUrl
              : typeof result.url === "string" ? result.url : undefined
            : undefined;
          if (resultUrl) {
            activeBrowserPageKey = normalizeBrowserUrl(resultUrl);
          } else if (tool.name === "browser_open_visible" && isRecord(parsed) && typeof parsed.url === "string") {
            activeBrowserPageKey = normalizeBrowserUrl(parsed.url);
          }
          if (browserReadCallKey) {
            executedBrowserReadCalls.add(browserReadCallKey);
            if (tool.name === "browser_extract_page" && activeBrowserPageKey) {
              extractedBrowserPages.add(activeBrowserPageKey);
            }
          }
          options.onAction({ name: tool.name, input: parsed, result });
          options.onVerified?.({ name: tool.name, label });
          if (READ_STEP_TOOLS.has(tool.name)) {
            completedReadStep = true;
          }
          const verifiedFileWrite = (tool.name === "fs_write" || tool.name === "fs_write_docx")
            && typeof result === "object"
            && result !== null
            && "verified" in result
            && result.verified === true;
          output = verifiedFileWrite ? `✔ Verified: ${JSON.stringify(result)}` : JSON.stringify(result);
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        options.onFailure?.({ name: tool.name, label: "tool action", reason });
        output = `Error: ${reason}`;
      }
      const goalReminder = tool.name === "browser_open_visible" || tool.name === "browser_extract_page"
        ? `\n\n[Original user request: ${JSON.stringify(prompt)} — If any requested step such as saving/writing a file has not been executed yet, use fs_write_docx for .docx or fs_write for .md/.txt with the extracted information. browser_save_resource is only for downloading raw files/assets. Do not summarize the raw tool output instead of saving.]`
        : "";
      messages.push({ role: "tool", tool_call_id: call.id, content: `${output}${goalReminder}` });
    }
  }
  return "Stopped after reaching the maximum of 24 reasoning/tool rounds.";
}

export function sanitizeAssistantText(content: string): string {
  const sanitized = content
    .replace(
      /(\r?\n)?[ \t]*<(tool_response|tool_call|tool_request)\b[^>]*>[\s\S]*?<\/\2\s*>[ \t]*(\r?\n)?/gi,
      (_match, precedingLineBreak: string | undefined, _tag: string, followingLineBreak: string | undefined) =>
        precedingLineBreak && followingLineBreak ? precedingLineBreak : precedingLineBreak || followingLineBreak || " "
    )
    .replace(/<\/?tool_(?:response|call|request)\b[^>]*>/gi, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return stripIncompleteToolCallJson(sanitized);
}

function stripIncompleteToolCallJson(content: string): string {
  const toolCallStart = /\{\s*"name"\s*:/g;
  let match: RegExpExecArray | null;
  while ((match = toolCallStart.exec(content))) {
    const end = findJsonObjectEnd(content, match.index);
    if (end < 0) {
      return content.slice(0, match.index).trimEnd();
    }
    toolCallStart.lastIndex = end;
  }
  return content;
}

function findJsonObjectEnd(content: string, start: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < content.length; index += 1) {
    const character = content[index];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (character === "\\") {
        escaped = true;
      } else if (character === "\"") {
        inString = false;
      }
      continue;
    }
    if (character === "\"") {
      inString = true;
    } else if (character === "{") {
      depth += 1;
    } else if (character === "}") {
      depth -= 1;
      if (depth === 0) {
        return index + 1;
      }
    }
  }
  return -1;
}

function normalizeBrowserReadCall(name: string, input: unknown, activePageKey: string | undefined): string {
  if (name === "browser_open_visible" && isRecord(input) && typeof input.url === "string") {
    return `${name}:${stableStringify({ ...input, url: normalizeBrowserUrl(input.url) })}`;
  }
  return `${name}:${activePageKey ?? ""}:${stableStringify(input)}`;
}

function normalizeBrowserUrl(value: string): string {
  try {
    const url = new URL(value.trim());
    url.hash = "";
    if (url.pathname.length > 1) {
      url.pathname = url.pathname.replace(/\/+$/, "");
    }
    return url.href;
  } catch {
    return value.trim().replace(/\/+$/, "").toLocaleLowerCase();
  }
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  if (isRecord(value)) {
    return `{${Object.keys(value).sort().map((key) =>
      `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function getContextDirectoryRoots(context: unknown, home: string, cwd: string): UserDirectoryRoots | undefined {
  if (
    typeof context === "object"
    && context !== null
    && "desktop" in context
    && typeof context.desktop === "string"
    && "documents" in context
    && typeof context.documents === "string"
    && "downloads" in context
    && typeof context.downloads === "string"
  ) {
    return {
      home,
      desktop: context.desktop,
      documents: context.documents,
      downloads: context.downloads,
      cwd
    };
  }
  return undefined;
}

function describeAction(name: string, input: unknown): string {
  if (typeof input !== "object" || input === null) {
    return name;
  }
  const args = input as Record<string, unknown>;
  if (name === "shell_exec" && typeof args.command === "string") {
    return args.command;
  }
  if (name === "browser_open_visible" && typeof args.url === "string") {
    return args.url;
  }
  if (name === "browser_click_link" && (typeof args.linkTextOrIndex === "string" || typeof args.linkTextOrIndex === "number")) {
    return `link ${JSON.stringify(args.linkTextOrIndex)}`;
  }
  if ((name === "browser_click" || name === "browser_type") && (typeof args.target === "string" || typeof args.target === "number")) {
    return name === "browser_type"
      ? `${JSON.stringify(args.target)} <- ${JSON.stringify(args.text)}`
      : `click ${JSON.stringify(args.target)}`;
  }
  if (name === "browser_press_key" && typeof args.key === "string") {
    return `press ${args.key}`;
  }
  if (name === "browser_scroll" && typeof args.direction === "string") {
    return `scroll ${args.direction}`;
  }
  if (name === "browser_request_human_help" && typeof args.reason === "string") {
    return args.reason;
  }
  if (name === "browser_save_resource" && typeof args.urlOrText === "string" && typeof args.destDir === "string") {
    return `${args.urlOrText} -> ${args.destDir}`;
  }
  if (name === "browser_extract_page") {
    return "extract the active visible page";
  }
  if (name === "fs_find") {
    const query = typeof args.query === "string" ? args.query : "";
    const extension = typeof args.extension === "string" ? args.extension : "";
    const directory = typeof args.directory === "string" ? args.directory : process.cwd();
    return `query=${JSON.stringify(query)}, extension=${JSON.stringify(extension)}, directory=${directory}`;
  }
  if (typeof args.path === "string") {
    if (name === "fs_write" && typeof args.content === "string") {
      return `${args.path} (${Buffer.byteLength(args.content, "utf8")} bytes)`;
    }
    return args.path;
  }
  return name;
}
