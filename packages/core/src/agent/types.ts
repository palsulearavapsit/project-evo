import type { ZodTypeAny } from "zod";

export type PermissionTier = 0 | 1 | 2 | 3;

export interface AgentTool {
  name: string;
  description: string;
  parameters: ZodTypeAny;
  tier(input: unknown): Promise<PermissionTier>;
  execute(input: unknown, approvedTier: PermissionTier): Promise<unknown>;
}
