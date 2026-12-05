import { z } from "zod";
import {
  fsListSchema,
  fsMkdirSchema,
  fsFindSchema,
  fsReadDocSchema,
  fsReadSchema,
  fsWriteDocxSchema,
  fsWriteSchema,
  findFiles,
  listDirectory,
  makeDirectory,
  readDocument,
  readTextFile,
  resolveUserPath,
  writeDocxFile,
  writeTextFile
} from "../../../core-fs/src/index.js";
import {
  executeShellCommand,
  isAllowedInspectionCommand,
  isBlockedDestructiveCommand,
  isDeveloperCommand,
  isSafeReadOnlyDiagnosticCommand,
  isSafeMutationCommand,
  shellExecSchema
} from "../../../core-shell/src/index.js";
import { browserPackage } from "../../../plugin-browser/src/index.js";
import type { EvoPackageDefinition } from "../registry/index.js";
import type { AgentTool, PermissionTier } from "./types.js";
import { classifyShellCommand, isProtectedPath } from "../policy/index.js";

const builtInBrowserTools: EvoPackageDefinition["tools"] = browserPackage.tools;

async function fsPathTier(
  input: unknown,
  operation: "read" | "read_doc" | "write" | "write_docx" | "mkdir" | "list"
): Promise<PermissionTier> {
  const schema = operation === "read" ? fsReadSchema
    : operation === "read_doc" ? fsReadDocSchema
      : operation === "write" ? fsWriteSchema
        : operation === "write_docx" ? fsWriteDocxSchema
        : operation === "mkdir" ? fsMkdirSchema : fsListSchema;
  const { path: target } = schema.parse(input);
  rejectPlaceholderUserPath(target);
  const resolvedTarget = await resolveUserPath(target);
  if (isProtectedPath(resolvedTarget)) {
    return Promise.resolve(3);
  }
  if (operation === "read" || operation === "list") {
    return Promise.resolve(0);
  }
  if (operation === "write" || operation === "write_docx") {
    return import("node:fs/promises").then(({ access }) =>
      access(resolvedTarget).then(() => 2, () => 1));
  }
  return import("node:fs/promises").then(({ stat }) =>
    stat(resolvedTarget).then(() => 0, () => 1));
}

export const agentTools: AgentTool[] = [
  {
    name: "fs_mkdir",
    description: "Create a directory and verify it exists.",
    parameters: fsMkdirSchema,
    tier: (input) => fsPathTier(input, "mkdir"),
    execute: async (input) => makeDirectory(fsMkdirSchema.parse(input).path)
  },
  {
    name: "fs_write",
    description: "Write UTF-8 text to a file; .docx paths are converted to valid Word documents. Existing files require approval.",
    parameters: fsWriteSchema,
    tier: (input) => fsPathTier(input, "write"),
    execute: async (input, tier) => {
      const args = fsWriteSchema.parse(input);
      return writeTextFile(args.path, args.content, tier === 2 || tier === 3);
    }
  },
  {
    name: "fs_write_docx",
    description: "Create a properly formatted Word .docx document. New files are created automatically; overwrites require approval.",
    parameters: fsWriteDocxSchema,
    tier: (input) => fsPathTier(input, "write_docx"),
    execute: async (input, tier) => {
      const args = fsWriteDocxSchema.parse(input);
      return writeDocxFile(args.path, args.content, tier === 2 || tier === 3, { title: args.title });
    }
  },
  {
    name: "fs_read",
    description: "Read a UTF-8 text file up to 1 MB.",
    parameters: fsReadSchema,
    tier: (input) => fsPathTier(input, "read"),
    execute: async (input) => readTextFile(fsReadSchema.parse(input).path)
  },
  {
    name: "fs_find",
    description: "Search filenames by text or extension inside the current directory, Desktop, Documents, or Downloads.",
    parameters: fsFindSchema,
    tier: async (input) => {
      const { directory } = fsFindSchema.parse(input);
      if (directory !== undefined) {
        rejectPlaceholderUserPath(directory);
      }
      return isProtectedPath(await resolveUserPath(directory ?? process.cwd())) ? 3 : 0;
    },
    execute: async (input) => findFiles(fsFindSchema.parse(input))
  },
  {
    name: "fs_read_doc",
    description: "Extract plain text from a .txt, .md, .csv, or .pdf document.",
    parameters: fsReadDocSchema,
    tier: (input) => fsPathTier(input, "read_doc"),
    execute: async (input) => readDocument(fsReadDocSchema.parse(input).path)
  },
  {
    name: "fs_list",
    description: "List entries in a directory.",
    parameters: fsListSchema,
    tier: (input) => fsPathTier(input, "list"),
    execute: async (input) => listDirectory(fsListSchema.parse(input).path)
  },
  {
    name: "shell_exec",
    description: "Run approved inspection, read-only PowerShell diagnostics, or developer commands with the current working directory.",
    parameters: shellExecSchema,
    tier: async (input) => classifyShellCommand(shellExecSchema.parse(input).command),
    execute: async (input) => {
      const command = shellExecSchema.parse(input).command;
      if (isBlockedDestructiveCommand(command)
        || (!isAllowedInspectionCommand(command)
          && !isSafeReadOnlyDiagnosticCommand(command)
          && !isSafeMutationCommand(command)
          && !isDeveloperCommand(command))) {
        throw new Error("Command blocked by Tier 3 policy.");
      }
      return executeShellCommand(command);
    }
  },
  ...builtInBrowserTools.map((tool): AgentTool => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
    tier: async (input) => {
      if (tool.name === "browser_save_resource" && typeof input === "object" && input !== null
        && "destDir" in input && typeof input.destDir === "string") {
        rejectPlaceholderUserPath(input.destDir);
        if (isProtectedPath(input.destDir)) {
          return 3;
        }
      }
      return tool.tier;
    },
    execute: async (input) => tool.execute(tool.parameters.parse(input))
  }))
];

function rejectPlaceholderUserPath(target: string): void {
  if (/<(?:username|user)>/i.test(target)) {
    throw new Error("Path contains a placeholder username. Use the real Desktop path provided in the system context instead of <username> or <user>.");
  }
}

export function providerToolDefinitions(tools: AgentTool[] = agentTools): Array<{
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}> {
  return tools.map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: z.toJSONSchema(tool.parameters)
    }
  }));
}
