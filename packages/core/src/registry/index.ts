import { access, mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import type { AgentTool, PermissionTier } from "../agent/types.js";

export interface EvoPackageTool<TSchema extends z.ZodTypeAny = z.ZodTypeAny> {
  name: string;
  description: string;
  tier: PermissionTier;
  parameters: TSchema;
  execute(input: z.infer<TSchema>): unknown | Promise<unknown>;
}

export interface EvoPackageDefinition {
  name: string;
  version: string;
  description: string;
  tools: EvoPackageTool[];
}

const packageMetadataSchema = z.object({
  name: z.string().regex(/^(@[a-zA-Z0-9][a-zA-Z0-9._-]*\/)?[a-zA-Z0-9][a-zA-Z0-9._-]*$/),
  version: z.string().min(1),
  description: z.string().min(1),
  tools: z.array(z.object({
    name: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/),
    description: z.string().min(1),
    tier: z.number().int().min(0).max(3),
    parameters: z.custom<z.ZodTypeAny>((value) =>
      typeof value === "object" && value !== null
      && "parse" in value && typeof value.parse === "function"
      && "safeParse" in value && typeof value.safeParse === "function"),
    execute: z.custom<(input: unknown) => unknown>((value) => typeof value === "function")
  }).strict())
}).strict();

export function defineEvoPackage<T extends EvoPackageDefinition>(definition: T): T {
  const parsed = packageMetadataSchema.safeParse(definition);
  if (!parsed.success) {
    throw new Error(`Invalid Evo package definition: ${parsed.error.message}`);
  }
  const toolNames = definition.tools.map((tool) => tool.name);
  if (new Set(toolNames).size !== toolNames.length) {
    throw new Error(`Evo package ${definition.name} contains duplicate tool names.`);
  }
  return definition;
}

export interface RegistryOptions {
  registryDirectory?: string;
}

export function getRegistryDirectory(): string {
  return path.join(os.homedir(), ".evo");
}

export async function linkPackage(localPath: string, options: RegistryOptions = {}): Promise<string> {
  const packageDirectory = await realpath(path.resolve(localPath));
  const packageStat = await stat(packageDirectory);
  if (!packageStat.isDirectory()) {
    throw new Error(`Package path is not a directory: ${packageDirectory}`);
  }
  await resolvePackageEntry(packageDirectory);

  const registryDirectory = options.registryDirectory ?? getRegistryDirectory();
  await mkdir(registryDirectory, { recursive: true });
  const linkedPackagesFile = path.join(registryDirectory, "linked-packages.json");
  const linkedPackages = await readLinkedPackagePaths(linkedPackagesFile);
  if (!linkedPackages.includes(packageDirectory)) {
    linkedPackages.push(packageDirectory);
    await writeFile(linkedPackagesFile, `${JSON.stringify(linkedPackages, null, 2)}\n`, "utf8");
  }
  return packageDirectory;
}

export async function listLinkedPackages(options: RegistryOptions = {}): Promise<string[]> {
  const file = path.join(options.registryDirectory ?? getRegistryDirectory(), "linked-packages.json");
  return readLinkedPackagePaths(file);
}

export async function createPackage(name: string, cwd = process.cwd()): Promise<string> {
  if (!/^[a-z][a-z0-9-]{1,62}$/.test(name)) {
    throw new Error("Package name must be lowercase kebab-case and 2-63 characters.");
  }
  const packageDirectory = path.resolve(cwd, name);
  await mkdir(packageDirectory);
  await writeFile(
    path.join(packageDirectory, "package.json"),
    `${JSON.stringify({
      name,
      version: "0.1.0",
      private: true,
      type: "module",
      main: "index.js",
      evo: "index.js",
      peerDependencies: { "project-evo": "^0.4.0", zod: "^4.6.7" }
    }, null, 2)}\n`,
    "utf8"
  );
  await writeFile(
    path.join(packageDirectory, "index.js"),
    `export default {
  name: ${JSON.stringify(name)},
  version: "0.1.0",
  description: "An Evo extension package",
  tools: []
};
`,
    "utf8"
  );
  return packageDirectory;
}

export async function loadLinkedPackages(
  options: RegistryOptions & { reservedToolNames?: string[] } = {}
): Promise<{ packages: EvoPackageDefinition[]; tools: AgentTool[] }> {
  const directories = await listLinkedPackages(options);
  const packages: EvoPackageDefinition[] = [];
  const tools: AgentTool[] = [];
  const packageNames = new Set<string>();
  const toolNames = new Set(options.reservedToolNames ?? []);

  for (const directory of directories) {
    const entry = await resolvePackageEntry(directory);
    const url = pathToFileURL(entry);
    url.searchParams.set("evo-load", String(Date.now()));
    let imported: unknown;
    try {
      imported = await import(url.href);
    } catch (error) {
      throw new Error(`Could not load linked Evo package at ${directory}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
    const exported = getPackageExport(imported);
    const definition = defineEvoPackage(exported);
    if (packageNames.has(definition.name)) {
      throw new Error(`Duplicate linked Evo package name: ${definition.name}`);
    }
    packageNames.add(definition.name);
    for (const tool of definition.tools) {
      if (toolNames.has(tool.name)) {
        throw new Error(`Duplicate Evo tool name: ${tool.name}`);
      }
      toolNames.add(tool.name);
      tools.push({
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
        tier: async () => tool.tier,
        execute: async (input) => tool.execute(tool.parameters.parse(input))
      });
    }
    packages.push(definition);
  }
  return { packages, tools };
}

async function resolvePackageEntry(directory: string): Promise<string> {
  const packageJsonPath = path.join(directory, "package.json");
  let entryName = "index.js";
  try {
    const text = await readFile(packageJsonPath, "utf8");
    const metadata: unknown = JSON.parse(text);
    if (typeof metadata === "object" && metadata !== null) {
      const record = metadata as Record<string, unknown>;
      const declaredEntry = typeof record.evo === "string" ? record.evo : record.main;
      if (typeof declaredEntry === "string") {
        entryName = declaredEntry;
      }
    }
  } catch (error) {
    if (!isNotFound(error)) {
      throw new Error(`Could not read package manifest ${packageJsonPath}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
  }
  const entry = path.resolve(directory, entryName);
  const relative = path.relative(directory, entry);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`Evo package entry must be inside its package directory: ${entryName}`);
  }
  await access(entry);
  return entry;
}

function getPackageExport(moduleValue: unknown): EvoPackageDefinition {
  if (typeof moduleValue !== "object" || moduleValue === null) {
    throw new Error("Linked Evo package must export a package definition.");
  }
  const record = moduleValue as Record<string, unknown>;
  const definition = record.default ?? record.evoPackage;
  if (typeof definition !== "object" || definition === null) {
    throw new Error("Linked Evo package must default-export a definition or export `evoPackage`.");
  }
  return definition as EvoPackageDefinition;
}

async function readLinkedPackagePaths(file: string): Promise<string[]> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if (isNotFound(error)) {
      return [];
    }
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`Invalid linked package registry ${file}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  const result = z.array(z.string().min(1)).safeParse(parsed);
  if (!result.success) {
    throw new Error(`Invalid linked package registry ${file}: ${result.error.message}`);
  }
  return result.data;
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
