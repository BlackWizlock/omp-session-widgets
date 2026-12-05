type Theme = { fg(color: string, text: string): string };
type Context = { agent?: { kind: string }; ui: { setWidget(key: string, factory?: (_ui: unknown, theme: Theme) => { render(width: number): string[] }, options?: { placement: 'aboveEditor' }): void } };
type Usage = { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; cost?: { total?: number } };
type Job = { id: string; agent?: string; requests?: number; tokens?: number; cost?: number; resolvedModel?: string; modelOverride?: string; resolvedThinkingLevel?: string };
type Row = Job & { usage?: Usage; status?: string; timer?: ReturnType<typeof setTimeout> };
type Mode = 'full' | 'compact' | 'off';
type Host = {
  events: { on(event: 'task:subagent:progress', handler: (data: { progress?: Job }) => void): void; on(event: 'task:subagent:lifecycle', handler: (data: { id: string; status: string }) => void): void };
  on(event: 'session_start' | 'session_shutdown', handler: (event: unknown, ctx: Context) => void): void;
  on(event: 'tool_result', handler: (event: { toolName: string; details?: { results?: Array<Job & { name?: string; exitCode?: number; usage?: Usage }> } }, ctx: Context) => void): void;
  registerCommand(name: string, options: { description: string; handler(args: string): void }): void;
};

const panel = 'session-widgets/usage';
const clean = (text: string) => text.replace(/[^\x20-\x7e]/g, '?');
const number = (value: number | undefined) => Number.isFinite(value) ? String(value) : '—';
const cost = (value: number | undefined) => value !== undefined && Number.isFinite(value) ? `$${value.toFixed(4)}` : '—';

export default function install(pi: Host) {
  let ctx: Context | undefined;
  let mode: Mode = 'full';
  const rows = new Map<string, Row>();
  const removed = new Set<string>();
  const clear = () => {
    for (const row of rows.values()) clearTimeout(row.timer);
    rows.clear();
    removed.clear();
  };
  const draw = () => {
    if (ctx?.agent?.kind !== 'main') return;
    if (!rows.size || mode === 'off') {
      ctx.ui.setWidget(panel, undefined);
      return;
    }
    ctx.ui.setWidget(panel, (_ui, theme) => ({ render(width) {
      if (width <= 0) return [];
      const limit = (s: string) => s.length <= width ? s : `${s.slice(0, width - 1)}…`;
      const running = [...rows.values()].filter(row => !row.status).length;
      const result = mode === 'full' ? [theme.fg('accent', limit(`Subagents · ${running} running`))] : [];
      for (const row of rows.values()) {
        const level = Math.min(row.id.split('.').length - 1, 8);
        const indent = level > 0 ? `${'  '.repeat(level - 1)}└─ ` : '';
        const model = row.resolvedModel ?? row.modelOverride;
        const label = model && `${clean(model.split('/').at(-1) ?? model)}${row.resolvedThinkingLevel ? `:${clean(row.resolvedThinkingLevel)}` : ''}`;
        const title = `${indent}${clean(row.id)}${row.agent ? ` [${clean(row.agent)}]` : ''}${label ? ` · ${label}` : ''} · ${row.status ?? 'running'}`;
        const u = row.usage;
        const counts = u ? `in ${number(u.input)} · out ${number(u.output)} · cache read ${number(u.cacheRead)} · cache write ${number(u.cacheWrite)}` : `tokens ${number(row.tokens)}`;
        const detail = `${number(row.requests)} req · ${counts} · ${cost(u?.cost?.total ?? row.cost)}`;
        const color = !row.status ? 'accent' : row.status === 'completed' ? 'success' : 'error';
        if (mode === 'compact') result.push(theme.fg(color, limit(`${title} · ${u ? `in ${number(u.input)} / out ${number(u.output)}` : counts} · ${cost(u?.cost?.total ?? row.cost)}`)));
        else result.push(theme.fg(color, limit(title)), theme.fg('muted', limit(`  ${detail}`)));
      }
      return result;
    } }), { placement: 'aboveEditor' });
  };
  const finish = (row: Row, status: string) => {
    if (row.status) return;
    row.status = status;
    row.timer = setTimeout(() => {
      rows.delete(row.id);
      removed.add(row.id);
      draw();
    }, 8000);
  };
  const merge = (row: Row, job: Job) => {
    row.agent = job.agent ?? row.agent;
    row.requests = job.requests ?? row.requests;
    row.tokens = job.tokens ?? row.tokens;
    row.cost = job.cost ?? row.cost;
    row.resolvedModel = job.resolvedModel ?? row.resolvedModel;
    row.modelOverride = job.modelOverride ?? row.modelOverride;
    row.resolvedThinkingLevel = job.resolvedThinkingLevel ?? row.resolvedThinkingLevel;
  };
  pi.on('session_start', (_event, current) => { ctx = current; clear(); draw(); });
  pi.on('session_shutdown', () => { ctx = undefined; clear(); });
  pi.events.on('task:subagent:progress', ({ progress }) => {
    if (ctx?.agent?.kind !== 'main' || !progress?.id || removed.has(progress.id)) return;
    const row = rows.get(progress.id) ?? { id: progress.id };
    if (row.status) return;
    merge(row, progress);
    rows.set(row.id, row);
    draw();
  });
  pi.events.on('task:subagent:lifecycle', ({ id, status }) => {
    if (!['completed', 'failed', 'aborted'].includes(status)) return;
    const row = rows.get(id);
    if (row) { finish(row, status); draw(); }
  });
  pi.on('tool_result', (event, current) => {
    if (current.agent?.kind !== 'main' || event.toolName !== 'task' || !Array.isArray(event.details?.results)) return;
    for (const result of event.details.results) {
      const id = result.id || result.name;
      if (!id || removed.has(id)) continue;
      const row = rows.get(id) ?? { id };
      merge(row, result);
      row.usage = result.usage ?? row.usage;
      rows.set(id, row);
      finish(row, result.exitCode ? 'failed' : 'completed');
    }
    draw();
  });
  pi.registerCommand('agent-usage', { description: 'Subagent usage widget: full | compact | off', handler(args) {
    const value = args.trim();
    if (!value) mode = mode === 'full' ? 'compact' : mode === 'compact' ? 'off' : 'full';
    else if (value === 'full' || value === 'compact' || value === 'off') mode = value;
    draw();
  } });
}
