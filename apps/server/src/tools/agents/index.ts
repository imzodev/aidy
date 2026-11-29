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

export { createAgentsListTool } from './list.js';
export { createAgentsCreateTool } from './create.js';
export { createAgentSetAppearanceTool } from './set-appearance.js';
export {
  createAgentsInvokeTool,
  createAgentsInvokeAndWaitTool,
} from './invoke.js';

export type AgentToolsDeps = {
  registry: AgentRegistry;
  getSessionService?: () => SessionMessageService;
};

export function createAgentTools(deps: AgentToolsDeps): BuiltinTool[] {
  return [
    createAgentsListTool(deps.registry),
    createAgentsCreateTool(deps.registry),
    createAgentSetAppearanceTool(deps.registry),
    createAgentsInvokeTool(deps),
    createAgentsInvokeAndWaitTool(deps),
  ];
}
