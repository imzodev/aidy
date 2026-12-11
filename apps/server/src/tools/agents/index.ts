import type { BuiltinTool } from '@aidyagent/runtime';
import type { AgentRegistry } from '../../agents/registry.js';
import type { SessionMessageService } from '../../sessions/service.js';
import { createAgentsListTool } from './list.js';
import { createAgentsCreateTool } from './create.js';
import { createAgentSetAppearanceTool } from './set-appearance.js';
import {
  createAgentsInvokeTool,
  createAgentsInvokeAndWaitTool,
} from './invoke.js';
import { createAgentsParallelTool } from './parallel.js';

export { createAgentsListTool } from './list.js';
export { createAgentsCreateTool } from './create.js';
export { createAgentSetAppearanceTool } from './set-appearance.js';
export {
  createAgentsInvokeTool,
  createAgentsInvokeAndWaitTool,
} from './invoke.js';
export { createAgentsParallelTool } from './parallel.js';

export type AgentToolsDeps = {
  registry: AgentRegistry;
  getSessionService?: () => SessionMessageService;
  /** How long to wait for a sub-agent; defaults to SUB_AGENT_TIMEOUT_MS. */
  subAgentTimeoutMs?: number;
};

export function createAgentTools(deps: AgentToolsDeps): BuiltinTool[] {
  return [
    createAgentsListTool(deps.registry),
    createAgentsCreateTool(deps.registry),
    createAgentSetAppearanceTool(deps.registry),
    createAgentsInvokeTool(deps),
    createAgentsInvokeAndWaitTool(deps),
    createAgentsParallelTool(deps),
  ];
}
