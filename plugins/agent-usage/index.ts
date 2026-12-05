type Theme = { fg(color: string, text: string): string };
type Context = { agent?: { kind: string }; ui: { setWidget(key: string, factory?: (_ui: unknown, theme: Theme) => { render(width: number): string[] }, options?: { placement: 'aboveEditor' }): void } };
type Usage = { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; cost?: { total?: number } };
type Job = { id: string; agent?: string; requests?: number; tokens?: number; cost?: number; resolvedModel?: string; modelOverride?: string; resolvedThinkingLevel?: string };
type RunOrigin = { parentToolCallId?: string; detached?: boolean };
type Row = Job & RunOrigin & { usage?: Usage; status?: string; timer?: ReturnType<typeof setTimeout>; resumed?: boolean };
type Mode = 'full' | 'compact' | 'off';
type Branch = { row?: Row; children: Map<string, Branch> };
type Host = {
  events: { on(event: 'task:subagent:progress', handler: (data: RunOrigin & { progress?: Job }) => void): void; on(event: 'task:subagent:lifecycle', handler: (data: RunOrigin & { id: string; agent?: string; status: string }) => void): void };
  on(event: 'session_start' | 'session_shutdown', handler: (event: unknown, ctx: Context) => void): void;
  on(event: 'tool_result', handler: (event: { toolName: string; toolCallId?: string; details?: { results?: Array<Job & { name?: string; exitCode?: number; usage?: Usage }> } }, ctx: Context) => void): void;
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
      const tree: Branch = { children: new Map() };
      let running = 0;
      let total: number | undefined;
      for (const row of rows.values()) {
        if (!row.status) running++;
        const price = row.usage?.cost?.total ?? row.cost;
        if (price !== undefined && Number.isFinite(price)) total = (total ?? 0) + price;
        let branch = tree;
        // More than eight levels are grouped at the deepest displayed level.
        const parts = row.id.split('.');
        const path = parts.length > 9 ? [...parts.slice(0, 8), parts.slice(8).join('.')] : parts;
        for (const part of path) {
          let child = branch.children.get(part);
          if (!child) { child = { children: new Map() }; branch.children.set(part, child); }
          branch = child;
        }
        branch.row = row;
      }
      const result = mode === 'full'
        ? [theme.fg('accent', limit(`Subagents · ${running} running · ${rows.size} shown · est. ${cost(total)}`))]
        : [];
      const renderRow = (row: Row, indent: string, detailIndent: string) => {
        const model = row.resolvedModel ?? row.modelOverride;
        const label = model && `${clean(model.split('/').at(-1) ?? model)}${row.resolvedThinkingLevel ? `:${clean(row.resolvedThinkingLevel)}` : ''}`;
        const title = `${indent}${clean(row.id)}${row.agent ? ` [${clean(row.agent)}]` : ''}${label ? ` · ${label}` : ''} · ${row.status ?? 'running'}`;
        const u = row.usage;
        const counts = u ? `in ${number(u.input)} · out ${number(u.output)} · cache read ${number(u.cacheRead)} · cache write ${number(u.cacheWrite)}` : `tokens ${number(row.tokens)}`;
        const detail = `${number(row.requests)} req · ${counts} · ${cost(u?.cost?.total ?? row.cost)}`;
        const color = !row.status ? 'accent' : row.status === 'completed' ? 'success' : 'error';
        if (mode === 'compact') result.push(theme.fg(color, limit(`${title} · ${u ? `in ${number(u.input)} / out ${number(u.output)}` : counts} · ${cost(u?.cost?.total ?? row.cost)}`)));
        else result.push(theme.fg(color, limit(title)), theme.fg('muted', limit(`${detailIndent}  ${detail}`)));
      }
      const visit = (branch: Branch, depth: number, prefix: string, last: boolean) => {
        const tail = depth === 0 ? prefix : `${prefix}${last ? '   ' : '│  '}`;
        if (branch.row) renderRow(branch.row, depth === 0 ? '' : `${prefix}${last ? '└─ ' : '├─ '}`, tail);
        const keys = [...branch.children.keys()].sort();
        for (let i = 0; i < keys.length; i++) {
          visit(branch.children.get(keys[i])!, depth + 1, tail, i === keys.length - 1);
        }
      };
      const roots = [...tree.children.keys()].sort();
      for (let i = 0; i < roots.length; i++) visit(tree.children.get(roots[i])!, 0, '', i === roots.length - 1);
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
  // IRC resumes can reuse the parent tool call, but their monitor is detached.
  // Native lifecycle events are synchronous; use them, not the original task result, to settle a detached resume.
  const fromOtherRun = (row: Row, origin: RunOrigin) => row.resumed &&
    ((origin.parentToolCallId !== undefined && origin.parentToolCallId !== row.parentToolCallId) ||
      Boolean(origin.detached) !== Boolean(row.detached));
  pi.events.on('task:subagent:progress', ({ progress, parentToolCallId, detached }) => {
    if (ctx?.agent?.kind !== 'main' || !progress?.id || removed.has(progress.id)) return;
    const row = rows.get(progress.id) ?? { id: progress.id, parentToolCallId, detached };
    if (row.status || fromOtherRun(row, { parentToolCallId, detached })) return;
    merge(row, progress);
    rows.set(row.id, row);
    draw();
  });
  pi.events.on('task:subagent:lifecycle', ({ id, agent, status, parentToolCallId, detached }) => {
    if (ctx?.agent?.kind !== 'main') return;
    const row = rows.get(id);
    if (status === 'started') {
      if (row && !row.status) return;
      const resumed = removed.delete(id) || row?.status !== undefined;
      clearTimeout(row?.timer);
      rows.set(id, { id, agent: agent ?? row?.agent, parentToolCallId, detached, resumed });
      draw();
      return;
    }
    if (!['completed', 'failed', 'aborted'].includes(status)) return;
    if (row && fromOtherRun(row, { parentToolCallId, detached })) return;
    if (row) { finish(row, status); draw(); }
  });
  pi.on('tool_result', (event, current) => {
    if (current.agent?.kind !== 'main' || event.toolName !== 'task' || !Array.isArray(event.details?.results)) return;
    for (const result of event.details.results) {
      const id = result.id || result.name;
      if (!id || removed.has(id)) continue;
      const row = rows.get(id) ?? { id };
      if (row.resumed && (row.detached || !row.parentToolCallId || event.toolCallId !== row.parentToolCallId)) continue;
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
