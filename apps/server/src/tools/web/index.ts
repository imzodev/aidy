import type { BuiltinTool } from '@aidyagent/runtime';
import { createWebFetchTool } from './fetch';

export function createWebTools(): BuiltinTool[] {
  return [createWebFetchTool()];
}
