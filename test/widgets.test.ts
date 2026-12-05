import { expect, test } from 'bun:test';
import { mock } from 'node:test';
import usage from '../plugins/agent-usage/index';
import hints from '../plugins/key-hints/index';

function host() {
  type Handler = (...args: unknown[]) => unknown;
  const events = new Map<string, Handler>();
  const hooks = new Map<string, Handler>();
  const commands = new Map<string, { handler: Handler }>();
  const widgets = new Map<string, (width: number) => string[]>();
  const api = {
    pi: { getKeybindings: () => ({ keysFor: (id: string) => id === 'app.model.cycleForward' ? ['F1'] : id === 'app.thinking.toggle' ? ['Ctrl+T'] : [] }) },
    events: { on: (name: string, handler: Handler) => events.set(name, handler), emit() {} },
    on: (name: string, handler: Handler) => hooks.set(name, handler),
    registerCommand: (name: string, options: { handler: Handler }) => commands.set(name, options),
  } as unknown as Parameters<typeof usage>[0] & Parameters<typeof hints>[0];
  const context = {
    agent: { kind: 'main' },
    ui: { setWidget(key: string, factory?: (ui: unknown, theme: { fg: (key: string, text: string) => string }) => { render: (width: number) => string[] }) {
      if (factory) widgets.set(key, factory(null, { fg: (_key, text) => text }).render);
      else widgets.delete(key);
    } },
  };
  return { api, context, events, hooks, commands, widgets };
}

test('agent panel hides when empty, shows nested progress and uses native result token breakdown', () => {
  const h = host();
  usage(h.api);
  h.hooks.get('session_start')?.({}, h.context);
  expect(h.widgets.size).toBe(0);
  h.events.get('task:subagent:progress')?.({ progress: { id: 'Build.Spec', agent: 'scout', status: 'running', requests: 1, tokens: 100 } });
  h.events.get('task:subagent:progress')?.({ progress: { id: 'Build.Spec', agent: 'scout', status: 'running', requests: 2, tokens: 3700, resolvedModel: 'test/demo', resolvedThinkingLevel: 'low' } });
  expect([...h.widgets.values()][0](100).join('\n')).toMatch(/└─ Build\.Spec.*demo:low/);
  expect([...h.widgets.values()][0](100).join('\n')).toContain('1 running');
  expect([...h.widgets.values()][0](100).join('\n')).toContain('tokens 3700');
  h.hooks.get('tool_result')?.({ toolName: 'task', details: { results: [{ id: 'Build.Spec', usage: { input: 3100, output: 600, cacheRead: 2000, cacheWrite: 10, cost: { total: 0.0123 } } }] } }, h.context);
  const render = [...h.widgets.values()][0];
  expect(render(110).join('\n')).toContain('in 3100 · out 600 · cache read 2000 · cache write 10');
  expect(render(25).every(row => Array.from(row).length <= 25)).toBe(true);
  h.commands.get('agent-usage')?.handler('off', h.context);
  expect(h.widgets.size).toBe(0);
  h.hooks.get('session_shutdown')?.();
});

test('a late native result enriches a completed row without restarting or restoring it', () => {
  const h = host();
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    usage(h.api);
    h.hooks.get('session_start')?.({}, h.context);
    h.events.get('task:subagent:progress')?.({ progress: { id: 'Summary', requests: 1 } });
    h.events.get('task:subagent:lifecycle')?.({ id: 'Summary', status: 'completed' });
    mock.timers.tick(7000);
    const result = { toolName: 'task', details: { results: [{ id: 'Summary', resolvedModel: 'test/demo', resolvedThinkingLevel: 'high' }] } };
    h.hooks.get('tool_result')?.(result, h.context);
    expect([...h.widgets.values()][0](100).join('\n')).toContain('demo:high');
    mock.timers.tick(1000);
    expect(h.widgets.size).toBe(0);
    h.hooks.get('tool_result')?.(result, h.context);
    expect(h.widgets.size).toBe(0);
  } finally {
    h.hooks.get('session_shutdown')?.();
    mock.timers.reset();
  }
});

test.each([undefined, 'original'])('a detached resume (%s) ignores late events from the original task', (resumeToolCallId) => {
  const h = host();
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    usage(h.api);
    h.hooks.get('session_start')?.({}, h.context);
    const life = h.events.get('task:subagent:lifecycle');
    const progress = h.events.get('task:subagent:progress');
    life?.({ id: 'Build', status: 'started', parentToolCallId: 'original' });
    life?.({ id: 'Build', status: 'completed', parentToolCallId: 'original' });
    mock.timers.tick(8000);
    life?.({ id: 'Build', status: 'started', detached: true, parentToolCallId: resumeToolCallId });
    progress?.({ detached: true, parentToolCallId: resumeToolCallId, progress: { id: 'Build', status: 'running', tokens: 47 } });
    progress?.({ parentToolCallId: 'original', progress: { id: 'Build', status: 'running', tokens: 23 } });
    life?.({ id: 'Build', status: 'completed', parentToolCallId: 'original' });
    h.hooks.get('tool_result')?.({ toolName: 'task', toolCallId: 'original', details: { results: [{ id: 'Build', tokens: 23 }] } }, h.context);
    expect([...h.widgets.values()][0](100).join('\n')).toMatch(/1 running[\s\S]*tokens 47/);
    life?.({ id: 'Build', status: 'completed', detached: true, parentToolCallId: resumeToolCallId });
    mock.timers.tick(8000);
    expect(h.widgets.size).toBe(0);
  } finally {
    h.hooks.get('session_shutdown')?.();
    mock.timers.reset();
  }
});

test('full view keeps out-of-order child updates under their parent and totals visible costs', () => {
  const h = host();
  usage(h.api);
  h.hooks.get('session_start')?.({}, h.context);
  const progress = h.events.get('task:subagent:progress');
  for (const [id, cost] of [['Build.Engineer.Tests', 0.003], ['Build.Review', 0.004], ['Build.Engineer', 0.002], ['Build', 0.001]] as const) {
    progress?.({ progress: { id, cost, status: 'running' } });
  }
  const lines = [...h.widgets.values()][0](100);
  expect(lines[0]).toContain('$0.0100');
  expect(lines.filter(line => line.includes('Build'))).toEqual([
    'Build · running',
    '├─ Build.Engineer · running',
    '│  └─ Build.Engineer.Tests · running',
    '└─ Build.Review · running',
  ]);
  h.hooks.get('session_shutdown')?.();
});

test('registry relations supply nested agents missing from the main bus, with direct usage only', () => {
  const h = host();
  mock.timers.enable({ apis: ['setInterval'] });
  try {
    const root = { id: 'Main', kind: 'main', status: 'running' };
    const own = (input: number, cost: number) => ({ role: 'assistant', usage: { input, cost: { total: cost } } });
    const messages = [own(30, 0.003)];
    const refs = [
      root,
      { id: 'Parent', parentId: 'Main', kind: 'sub', status: 'running', session: { messages: [own(1, 0.001), { role: 'toolResult', usage: { input: 5, cost: { total: 0.005 } } }] } },
      { id: 'Branch', parentId: 'Parent', kind: 'sub', status: 'running', session: { messages: [own(20, 0.002)] } },
      { id: 'Leaf', parentId: 'Branch', kind: 'sub', status: 'running', session: { messages } },
      { id: 'Peer', parentId: 'Parent', kind: 'sub', status: 'running' },
      { id: 'Unrelated', parentId: 'Elsewhere', kind: 'sub', status: 'running' },
    ];
    Object.assign(h.api.pi ?? {}, { MAIN_AGENT_ID: 'Main', AgentRegistry: { global: () => ({ list: () => refs, onChange: () => () => {} }) } });
    usage(h.api);
    h.hooks.get('session_start')?.({}, h.context);
    const view = () => [...h.widgets.values()][0]?.(120).join('\n') ?? '';
    expect(view()).toMatch(/4 running.*\$0\.0060/);
    expect(view()).toContain('│  └─ Leaf');
    expect(view()).not.toContain('Unrelated');
    messages.push(own(17, 0.004));
    mock.timers.tick(700);
    expect(view()).toMatch(/4 running.*\$0\.0100/);
    expect(view()).toContain('in 47');
  } finally {
    h.hooks.get('session_shutdown')?.();
    mock.timers.reset();
  }
});

test.each([['error', 'failed'], ['aborted', 'aborted']] as const)('idle registry uses latest assistant %s outcome', (stopReason, expected) => {
  const h = host();
  const messages = [{ role: 'assistant', stopReason: 'stop', usage: { input: 4 } }, { role: 'assistant', stopReason, usage: { input: 6 } }];
  const child = { id: 'Child', parentId: 'Main', kind: 'sub', status: 'running', session: { messages } };
  let change = () => {};
  Object.assign(h.api.pi ?? {}, { MAIN_AGENT_ID: 'Main', AgentRegistry: { global: () => ({ list: () => [{ id: 'Main', kind: 'main', status: 'running' }, child], onChange: (fn: () => void) => { change = fn; return () => {}; } }) } });
  usage(h.api);
  h.hooks.get('session_start')?.({}, h.context);
  child.status = 'idle';
  change();
  expect([...h.widgets.values()][0](100).join('\n')).toContain(`Child · ${expected}`);
  h.hooks.get('session_shutdown')?.();
});

test.each([
  [{ exitCode: 1 }, 'failed'],
  [{ exitCode: 0, error: 'failed at finalization' }, 'failed'],
  [{ exitCode: 0, aborted: true }, 'aborted'],
] as const)('late parent result %o updates status without extending expiry or counting usage', (nativeOutcome, expected) => {
  const h = host();
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const messages: Array<Record<string, unknown>> = [{ role: 'assistant', usage: { input: 5 } }];
    const parent = { id: 'Parent', parentId: 'Main', kind: 'sub', status: 'running', session: { messages } };
    const child = { id: 'Child', parentId: 'Parent', kind: 'sub', status: 'running', session: { messages: [{ role: 'assistant', usage: { input: 7 } }] } };
    let change = () => {};
    Object.assign(h.api.pi ?? {}, { MAIN_AGENT_ID: 'Main', AgentRegistry: { global: () => ({ list: () => [{ id: 'Main', kind: 'main', status: 'running' }, parent, child], onChange: (fn: () => void) => { change = fn; return () => {}; } }) } });
    usage(h.api);
    h.hooks.get('session_start')?.({}, h.context);
    child.status = 'idle';
    change();
    mock.timers.tick(7000);
    messages.push({ role: 'toolResult', toolName: 'task', details: { results: [{ id: 'Child', ...nativeOutcome, usage: { input: 999 } }] } });
    change();
    const view = [...h.widgets.values()][0](120).join('\n');
    expect(view).toContain(`Child · ${expected}`);
    expect(view).not.toContain('999');
    mock.timers.tick(1000);
    expect([...h.widgets.values()][0](120).join('\n')).not.toContain('Child');
  } finally {
    h.hooks.get('session_shutdown')?.();
    mock.timers.reset();
  }
});

test('an active registry resume ignores an old parent failure', () => {
  const h = host();
  const messages: Array<Record<string, unknown>> = [{ role: 'toolResult', toolName: 'task', details: { results: [{ id: 'Child', exitCode: 1 }] } }];
  const child = { id: 'Child', parentId: 'Parent', kind: 'sub', status: 'running', session: { messages: [{ role: 'assistant', stopReason: 'error' }] } };
  Object.assign(h.api.pi ?? {}, { MAIN_AGENT_ID: 'Main', AgentRegistry: { global: () => ({ list: () => [{ id: 'Main', kind: 'main', status: 'running' }, { id: 'Parent', parentId: 'Main', kind: 'sub', status: 'running', session: { messages } }, child], onChange: () => () => {} }) } });
  usage(h.api);
  h.hooks.get('session_start')?.({}, h.context);
  expect([...h.widgets.values()][0](100).join('\n')).toContain('Child · running');
  h.hooks.get('session_shutdown')?.();
});

test('late native failure corrects a completed event row without extending its expiry', () => {
  const h = host();
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    usage(h.api);
    h.hooks.get('session_start')?.({}, h.context);
    h.events.get('task:subagent:progress')?.({ progress: { id: 'Build' } });
    h.events.get('task:subagent:lifecycle')?.({ id: 'Build', status: 'completed' });
    mock.timers.tick(7000);
    h.hooks.get('tool_result')?.({ toolName: 'task', details: { results: [{ id: 'Build', exitCode: 1 }] } }, h.context);
    expect([...h.widgets.values()][0](100).join('\n')).toContain('Build · failed');
    mock.timers.tick(1000);
    expect(h.widgets.size).toBe(0);
  } finally {
    h.hooks.get('session_shutdown')?.();
    mock.timers.reset();
  }
});

test('resumed registry row ignores old assistant and parent failure after it becomes idle', () => {
  const h = host();
  const messages = [{ role: 'assistant', stopReason: 'error' }];
  const parentMessages = [{ role: 'toolResult', toolName: 'task', details: { results: [{ id: 'Child', exitCode: 1 }] } }];
  const child = { id: 'Child', parentId: 'Parent', kind: 'sub', status: 'running', session: { messages } };
  let change = () => {};
  Object.assign(h.api.pi ?? {}, { MAIN_AGENT_ID: 'Main', AgentRegistry: { global: () => ({ list: () => [{ id: 'Main', kind: 'main', status: 'running' }, { id: 'Parent', parentId: 'Main', kind: 'sub', status: 'running', session: { messages: parentMessages } }, child], onChange: (fn: () => void) => { change = fn; return () => {}; } }) } });
  usage(h.api);
  h.hooks.get('session_start')?.({}, h.context);
  child.status = 'idle';
  change();
  child.status = 'running';
  change();
  expect([...h.widgets.values()][0](100).join('\n')).toContain('Child · running');
  child.status = 'idle';
  change();
  expect([...h.widgets.values()][0](100).join('\n')).toContain('Child · completed');
  h.hooks.get('session_shutdown')?.();
});

test('key hints show effective bindings without the usage plugin and fit narrow terminals', () => {
  const h = host();
  hints(h.api);
  h.hooks.get('session_start')?.({}, h.context);
  const render = [...h.widgets.values()][0];
  expect(render(80).join('\n')).toContain('F1 cycle model');
  expect(render(80).join('\n')).toContain('Ctrl+T thinking');
  expect(render(80).join('\n')).not.toContain('F10');
  expect(render(17).every(row => Array.from(row).length <= 17)).toBe(true);
  h.commands.get('key-hints')?.handler('off', h.context);
  expect(h.widgets.size).toBe(0);
});
