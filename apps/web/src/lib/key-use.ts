import type { AnalyticsSummary } from '@hypergate/shared';

/** Hypergate's own tool names, as a person would say them. Anything else keeps its name. */
const LABELS: Record<string, string> = {
  credential_value: 'Key shown to an agent',
  credential_env: 'Key asked for',
  credential_run: 'Key used by a command',
  credential_env_line: 'Told how to use a key',
};

export const toolLabel = (serverId: string, tool: string): string => (serverId === 'hypergate' && LABELS[tool]) || tool;

/** How often a key was handed over, by the two ways it can happen. Refusals are not counted. */
export function keyUse(stats: AnalyticsSummary | null): { shown: number; used: number } {
  const tools = stats?.servers.find((s) => s.serverId === 'hypergate')?.tools ?? [];
  const count = (name: string): number => {
    const t = tools.find((x) => x.tool === name);
    return t ? t.calls - t.errors : 0;
  };
  return { shown: count('credential_value'), used: count('credential_run') };
}
