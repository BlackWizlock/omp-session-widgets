type Theme = { fg(color: string, text: string): string };
type Context = {
  agent?: { kind: string };
  keybindings?: { keysFor(id: string): readonly string[] };
  sessionModes?: { getState(): { plan?: string | { status?: string } } };
  ui: {
    getToolsExpanded?(): boolean;
    setWidget(key: string, factory?: (_ui: unknown, theme: Theme) => { render(width: number): string[] }, options?: { placement: 'belowEditor' }): void;
  };
};
type Host = {
  pi?: { getKeybindings?(): { keysFor(id: string): readonly string[] } };
  on(event: 'session_start' | 'mode_changed', handler: (event: unknown, ctx: Context) => void): void;
  registerCommand(name: string, options: { description: string; handler(args: string): void }): void;
  getThinkingLevel?(): string;
};

const widget = 'session-widgets/keys';
const actions = [
  ['app.model.cycleForward', 'cycle model'],
  ['app.model.selectTemporary', 'session model'],
  ['app.model.select', 'model picker'],
  ['app.plan.toggle', 'plan'],
  ['app.thinking.toggle', 'thinking'],
  ['app.thinking.cycle', 'effort'],
  ['app.tools.expand', 'expand tools'],
  ['app.tools.toggleVisibility', 'tool visibility'],
  ['app.agents.hub', 'agents'],
] as const;

export default function install(pi: Host) {
  let ctx: Context | undefined;
  let enabled = true;
  const draw = () => {
    if (ctx?.agent?.kind !== 'main') return;
    if (!enabled) { ctx.ui.setWidget(widget, undefined); return; }
    ctx.ui.setWidget(widget, (_ui, theme) => ({ render(width) {
      if (width <= 0) return [];
      const state = ctx?.sessionModes?.getState().plan;
      const plan = state === undefined ? undefined : (typeof state === 'string' ? state : state.status) === 'active';
      const effort = pi.getThinkingLevel?.();
      const rows: string[] = [];
      let row: string[] = [];
      let size = 0;
      const divider = ` ${theme.fg('statusLineSep', '│')} `;
      const flush = () => {
        if (row.length) rows.push(' '.repeat(width - size) + row.join(divider));
        row = [];
        size = 0;
      };
      const bindings = ctx?.keybindings ?? pi.pi?.getKeybindings?.();
      for (const [id, label] of actions) {
        const binding = bindings?.keysFor(id)[0];
        if (!binding) continue;
        const key = binding.replace(/[^\x20-\x7e]/g, '?');
        const value = id === 'app.plan.toggle' ? plan : id === 'app.tools.expand' ? ctx?.ui.getToolsExpanded?.() : undefined;
        const marker = value === undefined ? id === 'app.thinking.cycle' && effort ? ` [${effort[0]}]` : '' : value ? ' [✓]' : ' [-]';
        const text = `${key} ${label}${marker}`;
        const plain = text.length <= width ? text : `${text.slice(0, width - 1)}…`;
        if (row.length && size + 3 + plain.length > width) flush();
        if (row.length) size += 3;
        row.push(theme.fg('accent', plain.slice(0, key.length)) + theme.fg('muted', plain.slice(key.length)));
        size += plain.length;
      }
      flush();
      return rows;
    } }), { placement: 'belowEditor' });
  };
  pi.on('session_start', (_event, current) => { ctx = current; draw(); });
  pi.on('mode_changed', (_event, current) => { ctx = current; draw(); });
  pi.registerCommand('key-hints', { description: 'Keyboard hints: on | off', handler(args) {
    const arg = args.trim();
    if (!arg) enabled = !enabled;
    else if (arg === 'on' || arg === 'off') enabled = arg === 'on';
    draw();
  } });
}
