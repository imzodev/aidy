import { z } from 'zod';
import {
  AGENT_CHARACTER_ACCESSORIES,
  AGENT_CHARACTER_EYES,
  AGENT_CHARACTER_SHAPES,
  AGENT_IDENTITY_HEX_COLOR_PATTERN,
  MAX_FALLBACK_MODELS,
  AGENT_ATTENDED_APPROVAL_VALUES,
  AGENT_UNATTENDED_APPROVAL_VALUES,
  AGENT_ALLOW_RULES_MAX,
  ALLOW_RULE_MAX_LENGTH,
  REASONING_EFFORT_VALUES,
  CODE_CHECK_KINDS,
  type AgentCodeChecks,
  type AgentIdentity,
  type AgentToolApproval,
  type AgentRunBudget,
  type McpServerRef,
  type ReasoningEffort,
} from '@aidyagent/shared-types';

/**
 * Workspace permissions schema
 *
 * Defines what operations an agent can perform on a workspace.
 */
export const WorkspacePermissionsSchema = z.object({
  read: z.boolean().default(true),
  write: z.boolean().default(false),
  delete: z.boolean().default(false),
  list: z.boolean().default(true),
});

/**
 * TypeScript type for workspace permissions
 */
export type WorkspacePermissions = z.infer<typeof WorkspacePermissionsSchema>;

/**
 * Workspace schema
 *
 * Defines a single workspace with its path and permissions.
 */
export const WorkspaceSchema = z.object({
  path: z.string().min(1),
  permissions: WorkspacePermissionsSchema.optional(),
  // Optional glob patterns for file filtering
  include: z.array(z.string()).optional(),
  exclude: z.array(z.string()).optional(),
});

/**
 * TypeScript type for workspace
 */
export type Workspace = z.infer<typeof WorkspaceSchema>;

/**
 * Workspace configuration schema
 *
 * Top-level workspace configuration for an agent.
 */
export const WorkspaceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  defaultPermissions: WorkspacePermissionsSchema.optional(),
  workspaces: z.array(WorkspaceSchema).default([]),
});

/**
 * TypeScript type for workspace config
 */
export type WorkspaceConfig = z.infer<typeof WorkspaceConfigSchema>;

/**
 * MCP server reference schema
 *
 * References an MCP server from the app configuration.
 * Allows agents to use tools provided by MCP servers.
 */
export const McpServerRefSchema = z.object({
  /** MCP server ID from config */
  id: z.string().min(1),
  /** Specific tools to expose (empty = all tools from server) */
  tools: z.array(z.string()).optional(),
});

/**
 * TypeScript type for MCP server reference — re-exported from shared-types.
 * The Zod schema above is kept for runtime validation; the TS type comes from
 * the shared package so all consumers (server, CLI, web) use one definition.
 */
export type { McpServerRef };

/**
 * Hex color schema (6-digit, e.g. "#7C3AED")
 * Transformed to the `#${string}` brand so it lines up with AgentIdentity.
 */
const HexColorSchema = z
  .string()
  .regex(AGENT_IDENTITY_HEX_COLOR_PATTERN)
  .transform((v) => v as `#${string}`);

/** The path of an agent's uploaded .glb, with an optional cache-buster. */
export const AGENT_AVATAR_PATH_PATTERN =
  /^\/api\/agents\/[A-Za-z0-9_.-]+\/avatar(\?v=\d+)?$/;

/**
 * Identity avatar asset schema
 *
 * Discriminated union so consumers branch on `kind` instead of inspecting
 * URLs or content-type. See AgentIdentityAsset in @aidyagent/shared-types.
 */
export const IdentityAssetSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('image'),
    url: z.string().url(),
    alt: z.string().optional(),
  }),
  z.object({
    kind: z.literal('model3d'),
    // An absolute URL, or the server's own upload route (relative, so it
    // works behind any host name).
    url: z.union([
      z.string().url(),
      z.string().regex(AGENT_AVATAR_PATH_PATTERN),
    ]),
    format: z.enum(['gltf', 'glb']),
  }),
]);

/**
 * Built-in 3D character schema. See AgentCharacter in @aidyagent/shared-types.
 */
export const CharacterSchema = z.object({
  shape: z.enum(AGENT_CHARACTER_SHAPES),
  bodyColor: HexColorSchema,
  eyes: z.enum(AGENT_CHARACTER_EYES),
  accessory: z.enum(AGENT_CHARACTER_ACCESSORIES),
});

/**
 * Identity schema
 *
 * Structured visual identity for an agent: emoji + accent color, with an
 * optional avatar asset override. See AgentIdentity in @aidyagent/shared-types.
 */
export const IdentitySchema = z.object({
  emoji: z.string().min(1).max(8),
  accentColor: HexColorSchema,
  avatar: IdentityAssetSchema.optional(),
  character: CharacterSchema.optional(),
});

/**
 * Agent definition schema
 *
 * Defines an agent with its configuration and metadata.
 * Stored as JSON files in config/agents/*.json
 */
export const AgentSchema = z.object({
  // Required fields
  id: z.string().min(1),
  name: z.string().min(1),
  enabled: z.boolean(),
  systemPrompt: z.string().min(1),

  // Optional fields
  // Format: "providerId/modelId" e.g., "openai/gpt-4o-mini". Optional so a
  // fresh install can ship an agent with no model; it inherits the config
  // default at runtime (set once the first provider is connected).
  model: z.string().min(1).optional(),
  // Default thinking effort for this agent's runs; absent = model default.
  // A chat can override it per conversation.
  reasoningEffort: z.enum(REASONING_EFFORT_VALUES).optional(),
  // Backup models ("providerId/modelId"), tried in order when `model` keeps
  // failing (overload, outage, revoked key).
  fallbackModels: z
    .array(z.string().min(1))
    .max(MAX_FALLBACK_MODELS)
    .optional(),
  // How risky tools (shell, deletes, sends, browser actions) are handled.
  toolApproval: z
    .object({
      attended: z.enum(AGENT_ATTENDED_APPROVAL_VALUES).optional(),
      unattended: z.enum(AGENT_UNATTENDED_APPROVAL_VALUES).optional(),
      allow: z
        .array(z.string().min(1).max(ALLOW_RULE_MAX_LENGTH))
        .max(AGENT_ALLOW_RULES_MAX)
        .optional(),
      customerAllow: z
        .array(z.string().min(1).max(ALLOW_RULE_MAX_LENGTH))
        .max(AGENT_ALLOW_RULES_MAX)
        .optional(),
    })
    .optional(),
  // Graceful stop: past either limit the agent wraps up with a summary.
  runBudget: z
    .object({
      maxTokens: z.number().int().positive().optional(),
      maxSeconds: z.number().int().positive().optional(),
    })
    .optional(),
  // Typecheck/lint/test after editing code (code_check and the automatic
  // check before finishing). Commands, when set, replace detection.
  codeChecks: z
    .object({
      auto: z.boolean().optional(),
      tests: z.boolean().optional(),
      commands: z
        .array(
          z.object({
            kind: z.enum(CODE_CHECK_KINDS),
            command: z.string().min(1),
            cwd: z.string().optional(),
          }),
        )
        .max(10)
        .optional(),
    })
    .optional(),
  description: z.string().optional(),

  // MCP server references - tools from external MCP server processes
  mcpServers: z.array(McpServerRefSchema).optional(),

  // Builtin (native, in-process) tool names to enable for this agent.
  // These are separate from mcpServers — they run in-process, no external server needed.
  // Available names are defined in apps/server/src/tools/.
  // Example: ["workspace_read", "workspace_list", "workspace_write", "workspace_delete"]
  tools: z.array(z.string()).optional(),

  // Skill IDs assigned to this agent.
  // These are loaded from .aidy/skills/ and appended to the system prompt at dispatch time.
  skills: z.array(z.string()).optional(),

  tags: z.array(z.string()).optional(),
  metadata: z.record(z.unknown()).optional(),
  version: z.number().int().positive().default(1),
  defaults: z
    .object({
      temperature: z.number().min(0).max(2).optional(),
      maxTokens: z.number().int().positive().optional(),
    })
    .optional(),
  // Workspace configuration (optional)
  workspace: WorkspaceConfigSchema.optional(),

  // Structured visual identity (emoji + accent color + optional avatar).
  identity: IdentitySchema.optional(),
});

/**
 * TypeScript type inferred from Zod schema
 */
export type Agent = z.infer<typeof AgentSchema>;

/**
 * Agent summary for list endpoints
 */
export type AgentSummary = {
  id: string;
  name: string;
  description: string | undefined;
  enabled: boolean;
  tags: string[] | undefined;
  tools: string[] | undefined;
  skills: string[] | undefined;
  mcpServers: McpServerRef[] | undefined;
  model: string | undefined; // Format: "providerId/modelId"; undefined = inherit config default
  reasoningEffort?: ReasoningEffort | undefined;
  fallbackModels?: string[] | undefined;
  toolApproval?: AgentToolApproval | undefined;
  runBudget?: AgentRunBudget | undefined;
  codeChecks?: AgentCodeChecks | undefined;
  workspace?: WorkspaceConfig | undefined;
  identity?: AgentIdentity | undefined;
};

/**
 * Custom validation error structure
 */
export type AgentValidationIssue = {
  code: string;
  message: string;
  path: (string | number)[];
};

/**
 * Validation error with file path context
 */
export type AgentValidationError = {
  filePath: string;
  errors: AgentValidationIssue[];
};

/**
 * Parse and validate an agent JSON file
 */
export function parseAgent(
  json: unknown,
  filePath: string,
): Agent | AgentValidationError {
  const result = AgentSchema.safeParse(json);

  if (!result.success) {
    return {
      filePath,
      errors: result.error.errors.map((e) => ({
        code: e.code,
        message: e.message,
        path: e.path,
      })),
    };
  }

  return result.data;
}

/**
 * Check if id matches filename (without .json extension)
 */
export function validateAgentIdMatch(
  agentId: string,
  fileName: string,
): boolean {
  const expectedId = fileName.replace(/\.json$/, '');
  return agentId === expectedId;
}

/**
 * Convert agent to summary format
 */
export function toAgentSummary(agent: Agent): AgentSummary {
  return {
    id: agent.id,
    name: agent.name,
    description: agent.description,
    enabled: agent.enabled,
    tags: agent.tags,
    tools: agent.tools,
    skills: agent.skills,
    mcpServers: agent.mcpServers,
    model: agent.model,
    reasoningEffort: agent.reasoningEffort,
    fallbackModels: agent.fallbackModels,
    toolApproval: agent.toolApproval,
    runBudget: agent.runBudget,
    codeChecks: agent.codeChecks,
    workspace: agent.workspace,
    identity: agent.identity,
  };
}

/**
 * Parse model string into providerId and modelId
 * Model format: "providerId/modelId"
 */
export function parseModelString(
  model: string,
): { providerId: string; modelId: string } | null {
  const parts = model.split('/');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return null;
  }
  return { providerId: parts[0], modelId: parts[1] };
}

/**
 * Get workspace configuration from an agent
 * Returns undefined if workspace is not configured or disabled
 */
export function getAgentWorkspace(agent: Agent): WorkspaceConfig | undefined {
  if (!agent.workspace || !agent.workspace.enabled) {
    return undefined;
  }
  return agent.workspace;
}
