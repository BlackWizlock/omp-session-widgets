type Theme = { fg(color: string, text: string): string };
type Context = { agent?: { kind: string }; ui: { setWidget(key: string, factory?: (_ui: unknown, theme: Theme) => { render(width: number): string[] }, options?: { placement: 'aboveEditor' }): void } };
type Usage = { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; cost?: { total?: number } };
type Job = { id: string; agent?: string; requests?: number; tokens?: number; cost?: number; resolvedModel?: string; modelOverride?: string; resolvedThinkingLevel?: string };
type RunOrigin = { parentToolCallId?: string; detached?: boolean };
type NativeResult = Job & { name?: string; exitCode?: number; aborted?: boolean; error?: string; usage?: Usage };
type Message = { role: string; usage?: Usage; stopReason?: string; toolName?: string; details?: { results?: NativeResult[] } };
type AgentRef = {
  id: string; parentId?: string; kind: string; status: string; displayName?: string;
  session?: { messages?: readonly Message[]; model?: { id: string }; thinkingLevel?: string };
};
type Registry = { list(): readonly AgentRef[]; onChange(callback: () => void): () => void };
type Row = Job & RunOrigin & {
  usage?: Usage; status?: string; timer?: ReturnType<typeof setTimeout>; resumed?: boolean;
  ancestry?: string[]; registryOwned?: boolean; parentMessageStart?: number; previousAssistant?: Message;
};
type Mode = 'full' | 'compact' | 'off';
type Branch = { row?: Row; children: Map<string, Branch> };
type Host = {
  pi?: { AgentRegistry?: { global(): Registry }; MAIN_AGENT_ID?: string };
  events: { on(event: 'task:subagent:progress', handler: (data: RunOrigin & { progress?: Job }) => void): void; on(event: 'task:subagent:lifecycle', handler: (data: RunOrigin & { id: string; agent?: string; status: string }) => void): void };
  on(event: 'session_start' | 'session_shutdown', handler: (event: unknown, ctx: Context) => void): void;
  on(event: 'tool_result', handler: (event: { toolName: string; toolCallId?: string; details?: { results?: NativeResult[] } }, ctx: Context) => void): void;
  registerCommand(name: string, options: { description: string; handler(args: string): void }): void;
};

const panel = 'session-widgets/usage';
const clean = (text: string) => text.replace(/[^\x20-\x7e]/g, '?');
const number = (value: number | undefined) => Number.isFinite(value) ? String(value) : '—';
const cost = (value: number | undefined) => value !== undefined && Number.isFinite(value) ? `$${value.toFixed(4)}` : '—';
function negativeOutcome(result: NativeResult | undefined) {
  if (result?.aborted) return 'aborted';
  if (result?.error || result?.exitCode) return 'failed';
}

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
        const parts = row.ancestry ?? row.id.split('.');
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
    if (row.status) {
      if (row.status === 'completed' && status !== 'completed') row.status = status;
      return;
    }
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
  const registry = pi.pi?.AgentRegistry?.global();
  const root = pi.pi?.MAIN_AGENT_ID;
  let unsubscribe: (() => void) | undefined;
  let refreshTimer: ReturnType<typeof setInterval> | undefined;
  const refreshRegistry = () => {
    if (!registry || !root || ctx?.agent?.kind !== 'main') return;
    const refs = new Map(registry.list().map(ref => [ref.id, ref]));
    const active = new Set<string>();
    let changed = false;
    for (const ref of refs.values()) {
      if (ref.kind !== 'sub') continue;
      const previous = rows.get(ref.id);
      const running = ref.status === 'running';
      if (!running && !previous?.registryOwned) continue;
      const path = [ref.id];
      let parent = ref.parentId;
      while (parent && parent !== root && !path.includes(parent)) {
        path.unshift(parent);
        parent = refs.get(parent)?.parentId;
      }
      if (parent !== root) continue;
      if (running) active.add(ref.id);
      const row = previous && !previous.status ? previous : running ? { id: ref.id } as Row : previous!;
      if (row !== previous) {
        clearTimeout(previous?.timer);
        const resumed = removed.delete(ref.id) || previous?.status !== undefined;
        row.resumed = resumed;
        row.parentMessageStart = refs.get(ref.parentId ?? '')?.session?.messages?.length ?? 0;
        row.previousAssistant = resumed ? ref.session?.messages?.findLast(message => message.role === 'assistant') : undefined;
        rows.set(ref.id, row);
        changed = true;
      }
      row.ancestry = path;
      row.registryOwned = true;
      row.agent ??= ref.displayName;
      const model = ref.session?.model?.id;
      const effort = ref.session?.thinkingLevel;
      if (model && model !== row.resolvedModel) { row.resolvedModel = model; changed = true; }
      if (effort && effort !== row.resolvedThinkingLevel) { row.resolvedThinkingLevel = effort; changed = true; }
      let input = 0, output = 0, cacheRead = 0, cacheWrite = 0, total = 0, requests = 0;
      for (const message of ref.session?.messages ?? []) {
        if (message.role !== 'assistant' || !message.usage) continue;
        const u = message.usage;
        requests++;
        input += u.input ?? 0; output += u.output ?? 0;
        cacheRead += u.cacheRead ?? 0; cacheWrite += u.cacheWrite ?? 0;
        total += u.cost?.total ?? 0;
      }
      const prev = row.usage;
      if (requests && (row.requests !== requests || prev?.input !== input || prev.output !== output ||
        prev.cacheRead !== cacheRead || prev.cacheWrite !== cacheWrite || prev.cost?.total !== total)) {
        row.usage = { input, output, cacheRead, cacheWrite, cost: { total } };
        row.requests = requests;
        changed = true;
      }
      if (!running) {
        const assistant = ref.session?.messages?.findLast(message => message.role === 'assistant');
        const parentMessages = refs.get(ref.parentId ?? '')?.session?.messages ?? [];
        let nativeResult: NativeResult | undefined;
        for (let i = parentMessages.length - 1; i >= (row.parentMessageStart ?? 0) && !nativeResult; i--) {
          const message = parentMessages[i];
          if (message.role === 'toolResult' && message.toolName === 'task') {
            nativeResult = message.details?.results?.find(result => (result.id || result.name) === ref.id);
          }
        }
        const reason = assistant !== row.previousAssistant ? assistant?.stopReason : undefined;
        const outcome = negativeOutcome(nativeResult) ?? (reason === 'error' ? 'failed' : reason === 'aborted' || ref.status === 'aborted' ? 'aborted' : 'completed');
        const oldStatus = row.status;
        finish(row, outcome);
        if (row.status !== oldStatus) changed = true;
      }
    }
    for (const row of rows.values()) {
      if (!row.registryOwned || row.status || active.has(row.id)) continue;
      finish(row, refs.get(row.id)?.status === 'aborted' ? 'aborted' : 'completed');
      changed = true;
    }
    if (changed) draw();
    if (!active.size && ![...rows.values()].some(row => row.registryOwned)) { clearInterval(refreshTimer); refreshTimer = undefined; }
    else if (!refreshTimer) refreshTimer = setInterval(refreshRegistry, 700);
  };
  const stopRegistry = () => { unsubscribe?.(); unsubscribe = undefined; clearInterval(refreshTimer); refreshTimer = undefined; };
  pi.on('session_start', (_event, current) => {
    stopRegistry();
    ctx = current;
    clear();
    if (registry && root && ctx.agent?.kind === 'main') {
      unsubscribe = registry.onChange(refreshRegistry);
      refreshRegistry();
    }
    draw();
  });
  pi.on('session_shutdown', () => { stopRegistry(); ctx = undefined; clear(); });
  // IRC resumes can reuse the parent tool call, but their monitor is detached.
  // Native lifecycle events are synchronous; use them, not the original task result, to settle a detached resume.
  const fromOtherRun = (row: Row, origin: RunOrigin) => row.resumed &&
    ((origin.parentToolCallId !== undefined && origin.parentToolCallId !== row.parentToolCallId) ||
      Boolean(origin.detached) !== Boolean(row.detached));
  pi.events.on('task:subagent:progress', ({ progress, parentToolCallId, detached }) => {
    if (ctx?.agent?.kind !== 'main' || !progress?.id || removed.has(progress.id)) return;
    const row = rows.get(progress.id) ?? { id: progress.id, parentToolCallId, detached };
    if (row.registryOwned || row.status || fromOtherRun(row, { parentToolCallId, detached })) return;
    merge(row, progress);
    rows.set(row.id, row);
    draw();
  });
  pi.events.on('task:subagent:lifecycle', ({ id, agent, status, parentToolCallId, detached }) => {
    if (ctx?.agent?.kind !== 'main') return;
    const row = rows.get(id);
    if (row?.registryOwned) return;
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
      const outcome = negativeOutcome(result);
      if (row.registryOwned) {
        if (!row.resumed && outcome && registry?.list().find(ref => ref.id === id)?.status !== 'running') finish(row, outcome);
        continue;
      }
      if (row.resumed && (row.detached || !row.parentToolCallId || event.toolCallId !== row.parentToolCallId)) continue;
      merge(row, result);
      row.usage = result.usage ?? row.usage;
      rows.set(id, row);
      finish(row, outcome ?? 'completed');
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
