# Software Factory

A [Claude Code workflow](https://code.claude.com/docs/en/workflows) in which several models build software together, each doing the part it is best at.

- **Planning.** Claude Opus, Claude Fable and Gemini Neon each write a plan, review each other's plans, and sign off the merged plan.
- **Big files.** Claude Haiku reads them once and gives the planners the points that matter.
- **Building.** Claude Opus takes the complex tasks, Claude Sonnet the medium ones, and a local Qwen 3.8 the simple ones.
- **3D models.** Claude Fable and Gemini Neon each model the asset in Blender, review each other, and Fable finishes it.
- **Tests.** Qwen drafts the tests of every feature, Sonnet completes and runs them, and the whole suite must pass before the run ends.

```mermaid
flowchart TD
    R([Your request]) --> PF[Preflight<br/>which seats work here?]
    PF --> BR[Brief<br/>Haiku]
    BR --> DG[Digest big files<br/>Haiku, one per file]
    DG --> P1[Plan<br/>Opus]
    DG --> P2[Plan<br/>Fable]
    DG --> P3[Plan<br/>Gemini Neon]
    P1 & P2 & P3 --> CR[Cross-review<br/>each planner reviews the other two]
    CR --> SY[Final plan<br/>Fable merges]
    SY --> SO{Sign-off<br/>Opus and Gemini Neon}
    SO -- blocking objection --> SY
    SO -- approved --> W[Waves of tasks]
    W --> C1[complex<br/>Opus]
    W --> C2[medium<br/>Sonnet]
    W --> C3[simple<br/>Qwen 3.8, checked by Sonnet]
    W --> C4[3D<br/>Fable and Gemini Neon]
    C1 & C2 & C3 & C4 --> IG[Integration check<br/>Sonnet, after every wave]
    IG --> T1[Tests per feature<br/>Qwen drafts, Sonnet completes and runs]
    T1 --> RG[Regression<br/>whole suite until green]
    RG --> OUT([Report: who did what])
```

## Who does what

| Stage | Model | How it is reached |
|---|---|---|
| Brief, big-file digests, relays | Claude Haiku | Claude Code agent |
| Plan, cross-review | Claude Opus, Claude Fable | Claude Code agents |
| Plan, cross-review, sign-off | Gemini Neon | Antigravity CLI (`agy`) |
| Final plan | Claude Fable | Claude Code agent |
| Sign-off | Claude Opus | Claude Code agent |
| Complex tasks | Claude Opus | Claude Code agent |
| Medium tasks | Claude Sonnet | Claude Code agent |
| Simple tasks | Qwen 3.8 | opencode, with the model served by Ollama |
| Check of Qwen's work, integration checks | Claude Sonnet | Claude Code agent |
| 3D modelling | Claude Fable and Gemini Neon | Claude Code agent, and `agy` |
| Test drafts | Qwen 3.8 | opencode + Ollama |
| Test completion, regression | Claude Sonnet (Opus on the last round) | Claude Code agents |

The Claude models are named by alias (`opus`, `fable`, `sonnet`, `haiku`), so the factory always uses the latest of each.

## What you need

- **Claude Code** with workflows, and **Node.js 20** or later.
- **Antigravity CLI** for the Gemini Neon seat. It is a separate install from the Antigravity desktop app: `winget install Google.AntigravityCLI`. Sign in once with an interactive `agy` session.
- **opencode** and **Ollama** for the Qwen seat, with the model pulled: `ollama pull qwen3.8:27b`.
- **Blender 4** for 3D tasks. Without it the scripts are written but not run.

A seat that is not ready does not stop the factory. See [When a seat is missing](#when-a-seat-is-missing).

**[INSTALL.md](INSTALL.md) has the full steps:** the install command for each program, sign-in, the first check, and what to do when something goes wrong.

## Install

Clone this repository, then install it into a project or for your user account:

```
node install.mjs --project <path to your project>
node install.mjs --user
```

| Target | Goes into | Use it when |
|---|---|---|
| `--project` | `<project>/.claude` | One project uses the factory. The folder can be committed. |
| `--user` | `~/.claude` | Every project on this machine uses it. This is the usual choice. |

Add `--with-3d-skill` to also install the [`text-to-3d-asset`](https://github.com/LaurentiuGabriel/unreal-game-assets-creation-skill) skill, which the factory hands over to when a 3D asset does not satisfy you.

Then run `/reload-skills` in Claude Code.

## Use

Start Claude Code **inside the project** you want to work on. The factory treats the folder it runs in as the project: it scans it, plans for it and lets its models edit it. It refuses to run in a folder that only holds other repositories.

Give the workflow your request:

```
/software-factory Add CSV export to the reports page, with a column picker
```

The workflow has four modes. Ask for one in your own words ("run the software factory in plan mode on ...").

| Mode | What it does |
|---|---|
| `full` (default) | Plans, builds and tests. |
| `plan` | Stops after the signed-off plan, so that you can read it first. |
| `build` | Builds a plan from an earlier `plan` run. |
| `preflight` | Reports which seats work on this machine. Changes nothing. |

When the run ends, Claude gets a report: the plan, which model did each task, every hand-over between models, the tests of each feature, and whether the suite is green.

### Files of a run

Every run keeps its working files in `.factory/runs/<date-time>/` in your project. The factory writes a `.gitignore` there, so none of it is committed.

| File | Content |
|---|---|
| `brief.md` | Your request and the facts about the project |
| `digests/` | Haiku's digests of the big files |
| `plans/`, `reviews/`, `signoff/` | One file per planner |
| `PLAN.md`, `plan.json` | The final plan, for people and for the programs |
| `prompts/` | Every prompt sent to Gemini Neon and Qwen, and Qwen's transcripts |
| `receipts/` | One record per call to Gemini Neon or Qwen: model, duration, result |
| `assets/` | The 3D candidates of each modeller |

## 3D assets

For a task of kind `3d`, Fable and Gemini Neon each write a Blender Python script to the same [contract](bridges/prompts/blender-contract.md). Blender builds and renders both. Gemini Neon reviews Fable's script, and Fable writes the final version from the two candidates and that review. The asset, its preview and the script that builds it go into the folder the plan names.

At the end, Claude shows you the preview and asks whether you are satisfied. If you are not, the `software-factory-3d-feedback` skill takes over:

- For a specific defect, it corrects the Blender script.
- For the whole look, it frees the GPU and hands the asset to `text-to-3d-asset`, which generates it with local image and 3D models. Your first version is kept.

## When a seat is missing

Preflight checks each seat before any work depends on it. For Gemini Neon it makes a real round trip through `agy`. For Qwen it checks that opencode is installed, that Ollama answers and that the model is there. A seat that fails stays empty, and the report says so. No other model is put in its place under its name.

| Missing | What happens |
|---|---|
| Gemini Neon | Opus and Fable plan and review without it. 3D assets are made by Fable alone. |
| Qwen 3.8 | Simple tasks go to Sonnet, and Sonnet writes the tests from the start. Each task shows that it was meant for Qwen. |

The same applies during a run:

- Qwen's work is checked by Sonnet. If it fails, Qwen gets the findings and one more attempt. After that, Sonnet finishes the task.
- A seat that fails twice in a row is closed for the rest of the run.
- If the planners still object after the plan was revised, the build goes ahead and the objections are reported as dissent.
- If the suite is not green after three repair rounds, the run is reported as not ok.

## Configuration

Settings are in `factory.config.json`, next to the installed bridges (`.claude/software-factory/`).

| Setting | Default | Meaning |
|---|---|---|
| `gemini.command` | `agy` | The Antigravity CLI |
| `gemini.model` | `gemini-4-neon-high` | A slug from `agy models` |
| `gemini.timeoutMinutes` | `20` | Limit for one Gemini call |
| `qwen.command` | `opencode` | The harness that gives Qwen its file tools |
| `qwen.model` | `qwen3.8:27b` | The Ollama model |
| `qwen.ollamaUrl` | `http://127.0.0.1:11434` | Where Ollama listens |
| `qwen.contextLength` | `32768` | Context window for Qwen. See the note below. |
| `qwen.timeoutMinutes` | `45` | Limit for one Qwen task |
| `bigFiles.minLines`, `minBytes` | `800`, `60000` | A file over either limit counts as big |
| `bigFiles.maxDigests` | `12` | Most big files digested in one run |
| `threeD.blender` | `null` | Path to Blender. `null` finds it; `false` switches it off. |

**Context length.** opencode's own prompt does not fit Ollama's default context window. On first use the factory creates a variant of the model with the configured window, for example `qwen3.8-sf32k:27b`. The variant shares the weights of the original.

**Qwen on another machine.** Run Ollama there with `OLLAMA_HOST=0.0.0.0`, and set `qwen.ollamaUrl` to that machine, for example `http://192.168.1.20:11434`. opencode stays on the machine where Claude Code runs: only the model's computation moves.

**One GPU.** The factory sends Qwen one job at a time, however many tasks are waiting.

## Safety

- **Gemini Neon** is asked to work read-only. Its reply is the deliverable, and the bridge saves it. For the planning calls the bridge also checks: if a project file changed during the call, the call fails and names the file. Print mode cannot approve tools, so the model is told to stay away from the shell.
- **Qwen** may edit files inside the project. Shell commands, web access and paths outside the project are denied in the opencode configuration the bridge writes.
- **No task text on a command line.** Each bridge writes the prompt to a file and passes the CLI one fixed sentence that points at it.
- **Ids and paths from the plan are checked** before they are used. A model wrote the plan.
- **Nothing is committed.** The factory changes your working tree and leaves git to you.

## Cost

A run uses many agents: three planners, three reviewers, one agent per task, one or two per feature for tests, and small Haiku relays around every call to Gemini Neon or Qwen. Use `plan` mode first for large requests, and read the plan before you build it.

## Tests

```
npm test
```

The suite runs the real workflow script and the real bridges. Only the models are replaced: scripted Claude agents, stub `agy` and `opencode` programs, and a small fake Ollama server. It covers the routing by complexity, every hand-over described above, the one-at-a-time rule for Qwen, the wave scheduling, and the bridges' handling of hangs, empty replies and hostile input.

## Repository layout

| Path | Content |
|---|---|
| `workflows/software-factory.js` | The workflow script |
| `bridges/` | The programs that call Gemini Neon and Qwen, and their prompt templates |
| `skills/software-factory-3d-feedback/` | The skill for a 3D asset that does not satisfy |
| `factory.config.json` | Default settings |
| `install.mjs` | The installer |
| `INSTALL.md` | Step-by-step installation and first run |
| `tests/` | The test suite and its stubs |
