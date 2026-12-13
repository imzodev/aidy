import type { BuiltinTool } from '@aidyagent/runtime';
import { codeCheckMeta } from '../catalog.js';
import {
  parseCodeCheckArgs,
  type CodeCheckService,
} from '../../code-checks/service.js';
import { formatCodeCheckReport } from '../../code-checks/run.js';

/**
 * code_check: runs the project's typecheck and lint (and tests on request)
 * in the agent's sandbox and returns the errors in a compact form.
 */
export function createCodeCheckTool(checks: CodeCheckService): BuiltinTool {
  return {
    name: codeCheckMeta.name,
    description: codeCheckMeta.description,
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description:
            'Optional file or folder in the workspace whose project to check. Default: the projects of the files you changed.',
        },
        include: {
          type: 'array',
          items: { type: 'string', enum: ['typecheck', 'lint', 'test'] },
          description: 'Which checks to run. Default: typecheck and lint.',
        },
      },
    },
    async execute(args, ctx) {
      const parsed = parseCodeCheckArgs(args);
      const commands = checks.resolve(ctx.agentId, ctx.sessionId, parsed);
      const results = await checks.run(
        ctx.agentId,
        ctx.sessionId,
        commands,
        ctx.signal,
      );
      if (ctx.signal?.aborted) return { ok: false, error: 'cancelled by user' };
      return { ok: true, content: formatCodeCheckReport(results) };
    },
  };
}
