# OMP Session Widgets

Two optional terminal widgets for [Oh My Pi](https://github.com/can1357/oh-my-pi). Watch subagent usage in the main session, or keep the current keyboard bindings visible under the editor. Install either one or both.

**[Watch the short demo (MP4)](https://github.com/BlackWizlock/omp-session-widgets/releases/download/v0.1.0/omp-session-widgets-show-and-tell.mp4)** — stock pinned agents and the full widget, on the same synthetic example.

![Three illustrative states of the subagent usage widget: idle, running and settled](assets/demo.svg)

## Install

In OMP:

```text
/marketplace add BlackWizlock/omp-session-widgets
/marketplace install agent-usage@session-widgets
/marketplace install key-hints@session-widgets
/restart
```

Install either extension or both. To remove an extension, run `omp plugin uninstall agent-usage@session-widgets` or `omp plugin uninstall key-hints@session-widgets`, then restart OMP. Tested with OMP 19.4.4 on macOS; other versions and terminal hosts are not yet verified.

## Agent usage

Start a `task` subagent. Its row appears above the editor, updates on task progress, and disappears eight seconds after it finishes. Full mode groups dotted agent IDs into branches, with the parent shown before its children, and sums the estimated cost of visible rows. Model and effort appear when OMP supplies them. In full mode the panel shows unrounded input, output, cache read and cache write counts when OMP includes that breakdown in a task result. Otherwise it shows OMP's aggregate progress count. Dashes mean unavailable, not zero; displayed costs are OMP estimates, not billing receipts.

Use `/agent-usage full`, `/agent-usage compact`, or `/agent-usage off`. With no argument, the command cycles the three modes. A new session starts in full mode. The panel is temporary UI and does not add transcript messages.

## Key hints

The strip reads your effective OMP bindings and aligns them to the right below the editor. Unbound actions are omitted. Wide terminals use one row; narrow terminals wrap. Change your bindings through OMP's `keybindings.yml`; this extension does not register or overwrite any shortcuts. Use `/key-hints off` to hide it and `/key-hints on` to show it again.

## Data and development

The extensions render local OMP events and settings. They do not read session files, write telemetry or make network requests. The example uses synthetic usage and cost values.

Run `bun test` from the repository root. See the [OMP extension guide](https://omp.sh/docs/extension-authoring) for plugin packaging and loading.
