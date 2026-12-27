import type { FastifyPluginAsync } from 'fastify';
import type { AgentRegistry } from '../agents/registry';
import type { AuthMiddleware } from '../websocket/middleware/auth';
import type { CreateAgentInput } from '../types';
import {
  AGENT_ATTENDED_APPROVAL_VALUES,
  AGENT_UNATTENDED_APPROVAL_VALUES,
  AGENT_ALLOW_RULES_MAX,
  ALLOW_RULE_MAX_LENGTH,
  type AgentRunBudget,
  type AgentCodeChecks,
  type AgentToolApproval,
  type AllowRuleList,
} from '@aidyagent/shared-types';
import type {
  AgentIdentity,
  McpServerRef,
  PersonalityFileId,
  ReasoningEffort,
} from '@aidyagent/shared-types';
import type { AgentPersonalityService } from '../agents/personality-service';
import type { BrowserService } from '../browser/service';
import { PERSONALITY_FILES } from '../agents/personality-service';

const isAllowRules = (value: unknown): value is string[] =>
  Array.isArray(value) &&
  value.length <= AGENT_ALLOW_RULES_MAX &&
  value.every(
    (rule: unknown) =>
      typeof rule === 'string' &&
      rule.length > 0 &&
      rule.length <= ALLOW_RULE_MAX_LENGTH,
  );
import {
  AGENT_PERSONALITY_PRESETS,
  MAX_FALLBACK_MODELS,
  parseFallbackModel,
  REASONING_EFFORT_VALUES,
  resolveAgentCharacter,
} from '@aidyagent/shared-types';
import { IdentitySchema, parseModelString } from '../agents/schema';
import type { AppProviderConfig } from '@aidyagent/config';
import { requireAuth } from '../middleware/require-auth';
import {
  AGENT_AVATAR_MAX_BYTES,
  agentAvatarUrl,
  validateGlb,
  type AgentAvatarStore,
} from '../agents/avatar-store';

/**
 * Agent routes options
 */
export type AgentRoutesOptions = {
  agentRegistry: AgentRegistry;
  personalityService: AgentPersonalityService;
  authMiddleware: AuthMiddleware;
  /**
   * The configured providers, to check a new model against. Without it only
   * the "providerId/modelId" shape is checked.
   */
  getProviders?: () => AppProviderConfig[];
  /** Custom .glb avatars; the upload routes are off without it. */
  avatarStore?: AgentAvatarStore;
  /** The agents' browsers, whose sign-ins are deleted with the agent. */
  browsers?: Pick<BrowserService, 'forget'>;
};

export const agentRoutes: FastifyPluginAsync<AgentRoutesOptions> = async (
  app,
  options,
) => {
  const {
    agentRegistry,
    personalityService,
    authMiddleware,
    avatarStore,
    browsers,
  } = options;

  app.addHook(
    'preHandler',
    requireAuth({ authMiddleware, requiredScope: 'agents.list' }),
  );

  /**
   * Apply a prebuilt personality preset to a freshly-created agent: scaffold
   * the default personality files, then overwrite the ones the preset defines.
   * Since scaffold is create-if-missing and writeFile overwrites, the preset
   * bodies always win. Returns false when the preset id is unknown.
   */
  const applyPersonalityPreset = async (
    agentId: string,
    presetId: string,
  ): Promise<boolean> => {
    const preset = AGENT_PERSONALITY_PRESETS.find((p) => p.id === presetId);
    if (!preset) return false;
    await personalityService.scaffold(agentId);
    for (const [fileId, content] of Object.entries(preset.files ?? {})) {
      await personalityService.writeFile(
        agentId,
        fileId as PersonalityFileId,
        content,
      );
    }
    return true;
  };

  /**
   * GET /agents
   * List all enabled agents (summaries)
   */
  app.get('/agents', async () => {
    const agents = agentRegistry.listAgents();
    return { items: agents };
  });

  /**
   * GET /agents/:agentId
   * Get a specific agent by ID
   */
  app.get('/agents/:agentId', async (request, reply) => {
    const { agentId } = request.params as { agentId: string };
    const agent = agentRegistry.getAgent(agentId);

    if (!agent) {
      reply.code(404);
      return { error: 'Agent not found', agentId };
    }

    return agent;
  });

  /**
   * POST /agents
   * Create a new agent.
   * Body: Agent object (id, name, enabled, systemPrompt, model required)
   */
  app.post('/agents', async (request, reply) => {
    const body = request.body as Record<string, unknown>;
    const presetId =
      typeof body.personalityPresetId === 'string'
        ? body.personalityPresetId
        : undefined;

    try {
      const agent = agentRegistry.createAgent(body as CreateAgentInput);

      if (presetId) {
        // Apply the chosen personality preset (scaffold + overwrite files).
        // Awaited so the files are in place before we respond. Falls back to a
        // plain scaffold if the preset is unknown or writing fails — a bad
        // preset must never block agent creation.
        const applied = await applyPersonalityPreset(agent.id, presetId).catch(
          (err) => {
            request.log.error(
              { err, agentId: agent.id, presetId },
              'failed to apply personality preset',
            );
            return false;
          },
        );
        if (!applied) {
          request.log.warn(
            { agentId: agent.id, presetId },
            'unknown personality preset; using default personality files',
          );
          await personalityService.scaffold(agent.id).catch(() => {});
        }
      } else {
        // Scaffold personality files for the new agent (fire and forget — non-fatal)
        personalityService.scaffold(agent.id).catch(() => {});
      }

      reply.code(201);
      return agent;
    } catch (err) {
      reply.code(400);
      return {
        error: err instanceof Error ? err.message : 'Failed to create agent',
      };
    }
  });

  /**
   * DELETE /agents/:agentId
   * Delete an agent by ID. Also removes the agent's workspace directory.
   */
  app.delete('/agents/:agentId', async (request, reply) => {
    const { agentId } = request.params as { agentId: string };
    const deleted = agentRegistry.deleteAgent(agentId);
    if (!deleted) {
      reply.code(404);
      return { error: 'Agent not found', agentId };
    }
    await personalityService?.deleteWorkspace(agentId).catch(() => {});
    await avatarStore?.remove(agentId).catch(() => {});
    await browsers?.forget(agentId).catch((err: unknown) => {
      request.log.warn(
        { err, agentId },
        "Could not delete the agent's browser",
      );
    });
    return { deleted };
  });

  /**
   * GET /agents/:agentId/personality
   * List all personality file metadata for an agent.
   */
  app.get('/agents/:agentId/personality', async (request, reply) => {
    const { agentId } = request.params as { agentId: string };
    if (!agentRegistry.hasAgent(agentId)) {
      reply.code(404);
      return { error: 'Agent not found', agentId };
    }
    return { files: PERSONALITY_FILES };
  });

  /**
   * GET /agents/:agentId/personality/:fileId
   * Read a specific personality file (AGENT, USER, MISSION, RULES).
   */
  app.get('/agents/:agentId/personality/:fileId', async (request, reply) => {
    const { agentId, fileId } = request.params as {
      agentId: string;
      fileId: string;
    };
    if (!agentRegistry.hasAgent(agentId)) {
      reply.code(404);
      return { error: 'Agent not found', agentId };
    }
    const valid = PERSONALITY_FILES.find((f) => f.id === fileId);
    if (!valid) {
      reply.code(400);
      return { error: `Unknown personality file: ${fileId}` };
    }
    const file = await personalityService.readFile(
      agentId,
      fileId as PersonalityFileId,
    );
    return file;
  });

  /**
   * PUT /agents/:agentId/personality/:fileId
   * Write (create or overwrite) a personality file.
   * Body: { content: string }
   */
  app.put('/agents/:agentId/personality/:fileId', async (request, reply) => {
    const { agentId, fileId } = request.params as {
      agentId: string;
      fileId: string;
    };
    if (!agentRegistry.hasAgent(agentId)) {
      reply.code(404);
      return { error: 'Agent not found', agentId };
    }
    const valid = PERSONALITY_FILES.find((f) => f.id === fileId);
    if (!valid) {
      reply.code(400);
      return { error: `Unknown personality file: ${fileId}` };
    }
    const body = request.body as { content?: unknown };
    if (typeof body?.content !== 'string') {
      reply.code(400);
      return { error: 'Invalid request: content must be a string' };
    }
    await personalityService.writeFile(
      agentId,
      fileId as PersonalityFileId,
      body.content,
    );
    return { ok: true };
  });

  /**
   * PATCH /agents/:agentId/tools
   * Update the builtin tools list for an agent.
   * Body: { tools: string[] }
   */
  app.patch('/agents/:agentId/tools', async (request, reply) => {
    const { agentId } = request.params as { agentId: string };
    const body = request.body as { tools?: unknown };

    if (
      !Array.isArray(body?.tools) ||
      body.tools.some((t) => typeof t !== 'string')
    ) {
      reply.code(400);
      return { error: 'Invalid request: tools must be an array of strings' };
    }

    const result = agentRegistry.updateAgentTools(
      agentId,
      body.tools as string[],
    );
    if (!result) {
      reply.code(404);
      return { error: 'Agent not found', agentId };
    }

    return result;
  });

  /**
   * PATCH /agents/:agentId/model
   * Point the agent at another model. Body: { model: "providerId/modelId" }.
   * The model must be an enabled model of an enabled, configured provider.
   */
  app.patch('/agents/:agentId/model', async (request, reply) => {
    const { agentId } = request.params as { agentId: string };
    const model = (request.body as { model?: unknown } | undefined)?.model;
    const parsed = typeof model === 'string' ? parseModelString(model) : null;
    if (typeof model !== 'string' || !parsed) {
      reply.code(400);
      return {
        error: 'Invalid request: model must be "providerId/modelId"',
      };
    }
    if (!agentRegistry.hasAgent(agentId)) {
      reply.code(404);
      return { error: 'Agent not found', agentId };
    }
    if (options.getProviders) {
      const provider = options
        .getProviders()
        .find((p) => p.id === parsed.providerId);
      const available =
        provider?.enabled !== false &&
        provider?.models.some(
          (m) => m.id === parsed.modelId && m.enabled !== false,
        );
      if (!available) {
        reply.code(400);
        return {
          error: `Model "${model}" is not an enabled model of a configured provider`,
        };
      }
    }
    return agentRegistry.updateAgentModel(agentId, model);
  });

  /**
   * PATCH /agents/:agentId/reasoning-effort
   * Set the agent's default thinking effort, or clear it with null.
   * Body: { reasoningEffort: 'off' | 'low' | 'medium' | 'high' | 'max' | null }
   */
  app.patch('/agents/:agentId/reasoning-effort', async (request, reply) => {
    const { agentId } = request.params as { agentId: string };
    const body = request.body as { reasoningEffort?: unknown } | undefined;
    const value = body?.reasoningEffort;

    if (
      value !== null &&
      !REASONING_EFFORT_VALUES.includes(value as ReasoningEffort)
    ) {
      reply.code(400);
      return {
        error: `Invalid request: reasoningEffort must be one of ${REASONING_EFFORT_VALUES.join(', ')} or null`,
      };
    }

    const result = agentRegistry.updateAgentReasoningEffort(
      agentId,
      value === null ? undefined : (value as ReasoningEffort),
    );
    if (!result) {
      reply.code(404);
      return { error: 'Agent not found', agentId };
    }
    return result;
  });

  /**
   * PATCH /agents/:agentId/fallback-models
   * Set the agent's backup models (empty array clears them).
   * Body: { fallbackModels: string[] }, each "providerId/modelId".
   */
  app.patch('/agents/:agentId/fallback-models', async (request, reply) => {
    const { agentId } = request.params as { agentId: string };
    const body = request.body as { fallbackModels?: unknown } | undefined;
    const value = body?.fallbackModels;
    if (
      !Array.isArray(value) ||
      value.length > MAX_FALLBACK_MODELS ||
      !value.every(
        (m) => typeof m === 'string' && parseFallbackModel(m) !== undefined,
      )
    ) {
      reply.code(400);
      return {
        error: `Invalid request: fallbackModels must be up to ${MAX_FALLBACK_MODELS} "providerId/modelId" strings`,
      };
    }
    const models = [...new Set(value as string[])];
    const result = agentRegistry.updateAgentFallbackModels(agentId, models);
    if (!result) {
      reply.code(404);
      return { error: 'Agent not found', agentId };
    }
    return result;
  });

  /**
   * PATCH /agents/:agentId/tool-approval
   * How the agent's risky tools (shell, deletes, sends, browser actions) are
   * approved. Body: { attended?: 'ask' | 'allow', unattended?: 'allow' | 'ask' |
   * 'deny', allow?: string[], customerAllow?: string[] } (attended/unattended
   * omitted = default; a rule list omitted = keep the current "always allow"
   * rules), or { toolApproval: null } to reset.
   */
  app.patch('/agents/:agentId/tool-approval', async (request, reply) => {
    const { agentId } = request.params as { agentId: string };
    const body = (request.body ?? {}) as {
      attended?: unknown;
      unattended?: unknown;
      allow?: unknown;
      customerAllow?: unknown;
      toolApproval?: unknown;
    };

    let setting: AgentToolApproval | undefined;
    if (body.toolApproval === null) {
      setting = undefined;
    } else {
      const { attended, unattended } = body;
      if (
        attended !== undefined &&
        !(AGENT_ATTENDED_APPROVAL_VALUES as readonly unknown[]).includes(
          attended,
        )
      ) {
        reply.code(400);
        return {
          error: `Invalid request: attended must be one of ${AGENT_ATTENDED_APPROVAL_VALUES.join(', ')}`,
        };
      }
      if (
        unattended !== undefined &&
        !(AGENT_UNATTENDED_APPROVAL_VALUES as readonly unknown[]).includes(
          unattended,
        )
      ) {
        reply.code(400);
        return {
          error: `Invalid request: unattended must be one of ${AGENT_UNATTENDED_APPROVAL_VALUES.join(', ')}`,
        };
      }
      const current = agentRegistry.getAgent(agentId)?.toolApproval;
      const rules: Pick<AgentToolApproval, AllowRuleList> = {};
      for (const list of ['allow', 'customerAllow'] as const) {
        const sent = body[list];
        if (sent !== undefined && !isAllowRules(sent)) {
          reply.code(400);
          return {
            error: `Invalid request: ${list} must be at most ${AGENT_ALLOW_RULES_MAX} rules of 1-${ALLOW_RULE_MAX_LENGTH} characters`,
          };
        }
        // Rules are added when approving; leaving a list out must not drop them.
        const kept = sent ? [...new Set(sent)] : current?.[list];
        if (kept && kept.length > 0) rules[list] = kept;
      }
      setting = {
        ...rules,
        ...(attended !== undefined && {
          attended: attended as AgentToolApproval['attended'],
        }),
        ...(unattended !== undefined && {
          unattended: unattended as AgentToolApproval['unattended'],
        }),
      };
    }

    const result = agentRegistry.updateAgentToolApproval(
      agentId,
      setting && Object.keys(setting).length > 0 ? setting : undefined,
    );
    if (!result) {
      reply.code(404);
      return { error: 'Agent not found', agentId };
    }
    return result;
  });

  /**
   * PATCH /agents/:agentId/code-checks
   * Whether the agent's changes are checked automatically before it
   * finishes, and whether that includes tests. Body: { auto?: boolean | null,
   * tests?: boolean | null } (null = default). Commands set in the agent's
   * config file are kept.
   */
  app.patch('/agents/:agentId/code-checks', async (request, reply) => {
    const { agentId } = request.params as { agentId: string };
    const body = (request.body ?? {}) as Record<string, unknown>;
    const current = agentRegistry.getAgent(agentId);
    if (!current) {
      reply.code(404);
      return { error: 'Agent not found', agentId };
    }
    const next: AgentCodeChecks = { ...current.codeChecks };
    for (const key of ['auto', 'tests'] as const) {
      const value = body[key];
      if (value === undefined) continue;
      if (value === null) {
        delete next[key];
      } else if (typeof value === 'boolean') {
        next[key] = value;
      } else {
        reply.code(400);
        return { error: `Invalid request: ${key} must be a boolean or null` };
      }
    }
    const result = agentRegistry.updateAgentCodeChecks(
      agentId,
      Object.keys(next).length > 0 ? next : undefined,
    );
    if (!result) {
      reply.code(404);
      return { error: 'Agent not found', agentId };
    }
    return result;
  });

  /**
   * PATCH /agents/:agentId/run-budget
   * Limits after which the agent stops calling tools and wraps up with a
   * summary. Body: { maxTokens?: number | null, maxSeconds?: number | null }
   * (positive integers; null or omitted = no limit). Both empty clears it.
   */
  app.patch('/agents/:agentId/run-budget', async (request, reply) => {
    const { agentId } = request.params as { agentId: string };
    const body = (request.body ?? {}) as Record<string, unknown>;
    const budget: AgentRunBudget = {};
    for (const key of ['maxTokens', 'maxSeconds'] as const) {
      const value = body[key];
      if (value === undefined || value === null) continue;
      if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
        reply.code(400);
        return {
          error: `Invalid request: ${key} must be a positive integer or null`,
        };
      }
      budget[key] = value;
    }
    const result = agentRegistry.updateAgentRunBudget(
      agentId,
      Object.keys(budget).length > 0 ? budget : undefined,
    );
    if (!result) {
      reply.code(404);
      return { error: 'Agent not found', agentId };
    }
    return result;
  });

  /**
   * PATCH /agents/:agentId/mcp-servers
   * Update the MCP server references for an agent.
   * Body: { mcpServers: Array<{ id: string; tools?: string[] }> }
   */
  app.patch('/agents/:agentId/mcp-servers', async (request, reply) => {
    const { agentId } = request.params as { agentId: string };
    const body = request.body as { mcpServers?: unknown };

    if (!Array.isArray(body?.mcpServers)) {
      reply.code(400);
      return {
        error: 'Invalid request: mcpServers must be an array',
      };
    }

    const isValidRef = (ref: unknown): ref is McpServerRef => {
      if (!ref || typeof ref !== 'object') return false;
      const r = ref as Record<string, unknown>;
      if (typeof r['id'] !== 'string' || r['id'].length === 0) return false;
      if (r['tools'] !== undefined) {
        if (
          !Array.isArray(r['tools']) ||
          r['tools'].some((t) => typeof t !== 'string')
        )
          return false;
      }
      return true;
    };

    if (!body.mcpServers.every(isValidRef)) {
      reply.code(400);
      return {
        error:
          'Invalid request: each mcpServer must have a string id and an optional tools string array',
      };
    }

    const result = agentRegistry.updateAgentMcpServers(
      agentId,
      body.mcpServers as McpServerRef[],
    );
    if (!result) {
      reply.code(404);
      return { error: 'Agent not found', agentId };
    }

    return result;
  });

  /**
   * PATCH /agents/:agentId/identity
   * Update or clear the structured visual identity for an agent.
   * Body: { identity: AgentIdentity | null }
   */
  app.patch('/agents/:agentId/identity', async (request, reply) => {
    const { agentId } = request.params as { agentId: string };
    const body = request.body as { identity?: unknown };

    if (!agentRegistry.hasAgent(agentId)) {
      reply.code(404);
      return { error: 'Agent not found', agentId };
    }

    if (body?.identity === null) {
      const result = agentRegistry.updateAgentIdentity(agentId, null);
      return result;
    }

    const parsed = IdentitySchema.safeParse(body?.identity);
    if (!parsed.success) {
      reply.code(400);
      return {
        error:
          'Invalid request: identity must be a valid identity object or null',
      };
    }

    const result = agentRegistry.updateAgentIdentity(
      agentId,
      parsed.data as AgentIdentity,
    );

    return result;
  });
  if (avatarStore) {
    /**
     * PUT /agents/:agentId/avatar
     * Upload a custom 3D avatar (.glb). Body: { data: base64 }.
     * Points identity.avatar at the stored file.
     */
    app.put(
      '/agents/:agentId/avatar',
      { bodyLimit: Math.ceil(AGENT_AVATAR_MAX_BYTES * 1.4) + 1024 },
      async (request, reply) => {
        const { agentId } = request.params as { agentId: string };
        const agent = agentRegistry.getAgent(agentId);
        if (!agent) {
          reply.code(404);
          return { error: 'Agent not found', agentId };
        }
        const data = (request.body as { data?: unknown })?.data;
        if (typeof data !== 'string' || !data) {
          reply.code(400);
          return { error: 'Invalid request: data must be a base64 string' };
        }
        const bytes = Buffer.from(data, 'base64');
        const problem = validateGlb(bytes);
        if (problem) {
          reply.code(problem.startsWith('File is too large') ? 413 : 415);
          return { error: problem };
        }
        await avatarStore.save(agentId, bytes);
        const current = agent.identity;
        const identity: AgentIdentity = {
          ...current,
          emoji: current?.emoji ?? '🤖',
          accentColor:
            current?.accentColor ?? resolveAgentCharacter(agent).bodyColor,
          avatar: {
            kind: 'model3d',
            url: agentAvatarUrl(agentId, Date.now()),
            format: 'glb',
          },
        };
        return agentRegistry.updateAgentIdentity(agentId, identity);
      },
    );

    /**
     * GET /agents/:agentId/avatar
     * The agent's uploaded .glb.
     */
    app.get('/agents/:agentId/avatar', async (request, reply) => {
      const { agentId } = request.params as { agentId: string };
      if (!agentRegistry.hasAgent(agentId)) {
        reply.code(404);
        return { error: 'Agent not found', agentId };
      }
      const bytes = await avatarStore.read(agentId);
      if (!bytes) {
        reply.code(404);
        return { error: 'No custom avatar', agentId };
      }
      reply.header('Cache-Control', 'private, max-age=31536000, immutable');
      reply.type('model/gltf-binary');
      return bytes;
    });

    /**
     * DELETE /agents/:agentId/avatar
     * Remove the uploaded .glb and go back to the built-in character.
     */
    app.delete('/agents/:agentId/avatar', async (request, reply) => {
      const { agentId } = request.params as { agentId: string };
      const agent = agentRegistry.getAgent(agentId);
      if (!agent) {
        reply.code(404);
        return { error: 'Agent not found', agentId };
      }
      await avatarStore.remove(agentId);
      if (!agent.identity?.avatar) return agentRegistry.getAgent(agentId);
      const { avatar: _avatar, ...rest } = agent.identity;
      return agentRegistry.updateAgentIdentity(agentId, rest);
    });
  }
};
