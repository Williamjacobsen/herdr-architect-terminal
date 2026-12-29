<h1 align="center">Architect for Herdr Terminal</h1>

<p align="center">
  Review your coding agent’s architecture plan in a <strong>Plan</strong> tab, right beside its terminal.<br>
  Click a diagram, answer open questions, and send one review back to the agent.
</p>

<p align="center">
  <a href="#screenshots">Screenshots</a> · <a href="#install">Install</a> · <a href="#try-the-demo">Try the demo</a> · <a href="#review-a-real-plan">Review a real plan</a> · <a href="#terminal-controls">Controls</a>
</p>

![Herdr’s native Plan tab showing the CSV export diagram, a selected database option, and a comment on ExportController](Plan-VTE.png)

**“What if the worker crashes halfway? Show the retry path.”** Click `ExportController` to attach that question to the box itself. The agent gets the diagram context along with your decisions. When it revises the Markdown file, the open tab highlights what changed [since your review](#see-what-changed).

## Install

**Linux only.** Architect runs in your current Herdr window. Diagrams use terminal characters, so you don’t need Herdr Desktop, a browser, or a graphics-capable terminal.

Have these tools on your `PATH`: [Herdr](https://herdr.dev/) **0.9.5+**, [Node.js](https://nodejs.org/) **20.11+**, [D2](https://d2lang.com/tour/install) **0.11+**, Python **3.11+** with `curses`, and `flock` **2.29+** from `util-linux`.

With Git and the [GitHub CLI](https://cli.github.com/) signed in to an account that can read this private repository:

```sh
gh repo clone Williamjacobsen/herdr-architect-terminal "$HOME/.local/share/herdr-architect-terminal"
cd "$HOME/.local/share/herdr-architect-terminal"
./install
```

The [installer](install) checks dependencies, registers the plugin, links `~/.local/bin/architect`, and adds available shortcuts. It keeps existing commands and shortcuts. **Keep the clone in place** — Herdr runs the plugin from there.

> [!IMPORTANT]
> Already running Herdr? Press <kbd>Ctrl</kbd>+<kbd>B</kbd>, release, then press <kbd>Shift</kbd>+<kbd>R</kbd> to reload the client’s shortcuts. Reloading only the server won’t update an open client. If you changed your Herdr prefix, use it instead of Ctrl+B throughout.

## Try the demo

1. Start `herdr` and finish first-run setup if prompted. Press <kbd>Ctrl</kbd>+<kbd>B</kbd>, release, then <kbd>Shift</kbd>+<kbd>A</kbd>. Herdr switches to the demo’s **Plan** tab.
2. In the [CSV export example](vendor/architect/examples/async-export/plan.md), choose where jobs should wait for a worker. Click a box or arrow, type a comment, and press <kbd>Enter</kbd>.
3. Press <kbd>r</kbd> to preview the review. Press <kbd>y</kbd> to save it or <kbd>Esc</kbd> to go back. The demo saves locally and never contacts an agent.

## Review a real plan

Start your coding agent **inside a Herdr pane**, in the project you want to change. Give it a task and this instruction:

> Before coding, run `architect guide` and read the file it prints. Write your plan in `.architect/plan.md` with D2 diagrams and the decisions you need from me. Run `architect check`, fix any errors, then run `architect open` from your own pane and wait for my review.

Press <kbd>Ctrl</kbd>+<kbd>B</kbd>, release, then <kbd>a</kbd> from the project pane. The shortcut opens the last plan you selected or opened with `architect open` in this Git repository.

In the Plan tab, press **p** or click **Plans**. Choose a plan with **↑** or **↓** and **Enter**, or click its row. **Esc** cancels. The picker lists `.architect/plan.md` from each available Git worktree. No branch switch is needed. Each plan keeps its own tab, decisions and comments. Switching to another plan never transfers the current plan’s review recipient.

To keep short names in both the tab bar and the picker, create `names.json` in the directory printed by `herdr plugin config-dir local.architect`. Map each absolute plan path to its name, for example `{"/home/me/project/.architect/plan.md": "Plan 1 · Registry"}`. Reopen the tabs to load changes. The plan headings and review files stay unchanged.

If there is no selection or the selected plan is gone, Herdr uses the current folder's `.architect/plan.md`, then the worktree root's plan. Outside Git it uses the current folder. If the file doesn't exist yet, the tab waits for it.

Check the recipient before confirming. Opening from a detected agent’s pane links the review to that agent. **No agent linked** means the review stays in `.architect/review.md` and won’t be sent. To write a plan yourself, start with `architect init` and the [authoring guide](vendor/architect/AGENTS.md).

## See what changed

After you send a review, leave the Plan tab open. When the agent updates the same file, the tab marks changed views and diagram elements. Here, `ExportController` has become `Retry-aware ExportController`.

![Native Plan tab showing the revised CSV export diagram and the change to Retry-aware ExportController](Plan.png)

## Screenshots

These four views come from one CompanyDB plan: importing active Danish companies from the CVR registry into PostgreSQL. Each screenshot shows the native terminal diagram, cropped to the center panel.

| 1 · Where does the data go? | 2 · How do the fields map? |
| :---: | :---: |
| ![The importer reads CVR Elasticsearch and writes a run summary and a PostgreSQL snapshot](screenshots/import-flow.png) | ![CVR fields mapped to SQL columns, types, primary key and not-null constraints](screenshots/company-fields.png) |

### 3 · When can readers see the new data?

The importer loads pages into a temporary table. It checks the row count before publishing changes and removals together.

![Sequence diagram showing CVR pagination, staging, validation and the final commit to active_companies](screenshots/publish-sequence.png)

### 4 · What needs review before the full import?

The first pull request covers the selection query, schema and a 100-company sample. The second publishes the full snapshot.

<p align="center">
  <img src="screenshots/review-order.png" alt="Two pull requests with the sample review between schema design and full publication">
</p>

## Terminal controls

| Key | Action |
| --- | --- |
| `p` | Pick a plan from this repository |
| `Tab` | Switch between views, diagram, and review. On narrow screens, one panel appears at a time. |
| `↑` `↓` · `Enter` | Move and select |
| `[` `]` | Previous or next diagram |
| `+` `-` · `0` | Zoom in or out, or reset zoom |
| `c` | Comment on the current view |
| `x` | Show plan checks |
| `r` · `y` | Preview, then confirm the review or approval |
| `?` · `q` | Show help or close the Plan tab |

<details>
<summary><strong>Shortcut or CLI not working?</strong></summary>

Run `architect demo` or `architect open` inside a Herdr pane to bypass the keybindings. If the shell can’t find `architect`, add `~/.local/bin` to your `PATH`. If another program already owns that name, use `~/.local/share/herdr-architect-terminal/architect demo` instead.

Run `herdr plugin list` to check that `local.architect` is enabled. If a shortcut was already taken, check the installer output for the action to bind in your [Herdr configuration](https://herdr.dev/tui/docs/configuration/).

</details>

---

Based on [Architect](https://github.com/jordyvanvorselen/herdr-architect) by Jordy van Vorselen. The bundled Architect components are distributed under their [MIT license](vendor/architect/LICENSE).
