# Software Factory

A [Claude Code workflow](https://code.claude.com/docs/en/workflows) in which several models build software together, each doing the part it is best at.

- **Planning.** Claude Opus, Claude Fable, Gemini Neon and GPT Astra each write a plan and review each other's plans. Fable merges them, and the other three sign the merged plan off.
- **Big files.** Claude Haiku reads them once and gives the planners the points that matter.
- **Building.** Claude Opus takes the complex tasks, Claude Sonnet the medium ones, and a local Qwen 3.8 the simple ones.
- **3D models.** Claude Fable, Gemini Neon and GPT Astra each model the asset in Blender. Gemini Neon and GPT Astra review Fable's version, and Fable finishes the asset.
- **Tests.** Qwen drafts the tests of every feature, Sonnet completes and runs them, and the whole suite must pass before the run ends.
- **Games.** When the request is a game, a [game studio](#game-studio) opens: Fable and Gemini Neon write the story, ElevenLabs records the voices, Fable composes the music, and every word the player reads is checked against a set of writing rules.

```mermaid
flowchart TD
    R([Your request]) --> PF[Preflight<br/>which seats work here?]
    PF --> BR[Brief<br/>Haiku]
    BR --> DG[Digest big files<br/>Haiku, one per file]
    DG --> P1[Plan<br/>Opus]
    DG --> P2[Plan<br/>Fable]
    DG --> P3[Plan<br/>Gemini Neon]
    DG --> P4[Plan<br/>GPT Astra]
    P1 & P2 & P3 & P4 --> CR[Cross-review<br/>each planner reviews the other three]
    CR --> SY[Final plan<br/>Fable merges]
    SY --> SO{Sign-off<br/>Opus, Gemini Neon and GPT Astra}
    SO -- blocking objection --> SY
    SO -- approved --> W[Waves of tasks]
    W --> C1[complex<br/>Opus]
    W --> C2[medium<br/>Sonnet]
    W --> C3[simple<br/>Qwen 3.8, checked by Sonnet]
    W --> C4[3D<br/>Fable, Gemini Neon and GPT Astra]
    W --> C5[Game studio<br/>story, voices, music]
    C1 & C2 & C3 & C4 & C5 --> IG[Integration check<br/>Sonnet, after every wave]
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
| Plan, cross-review, sign-off | GPT Astra (GPT-6.3-Astra) | Codex CLI (`codex exec`) |
| Final plan | Claude Fable | Claude Code agent |
| Sign-off | Claude Opus | Claude Code agent |
| Complex tasks | Claude Opus | Claude Code agent |
| Medium tasks | Claude Sonnet | Claude Code agent |
| Simple tasks | Qwen 3.8 | opencode, with the model served by Ollama |
| Check of Qwen's work, integration checks | Claude Sonnet | Claude Code agent |
| 3D modelling | Claude Fable, Gemini Neon and GPT Astra | Claude Code agent, `agy` and `codex exec` |
| Story and all game text | Claude Fable, reviewed by Gemini Neon | Claude Code agent, and `agy` |
| Generated 3D assets | Local image and 3D generators, run by Claude Fable | The `text-to-3d-asset` skill |
| Voice casting | Claude Fable | Claude Code agent |
| Voice lines | ElevenLabs | ElevenLabs API |
| Music | Claude Fable composes; ElevenLabs Music produces | Claude Code agent, and the ElevenLabs API |
| Test drafts | Qwen 3.8 | opencode + Ollama |
| Test completion, regression | Claude Sonnet (Opus on the last round) | Claude Code agents |

The Claude models are named by alias (`opus`, `fable`, `sonnet`, `haiku`), so the factory always uses the latest of each.

## What you need

- **Claude Code** with workflows, and **Node.js 20** or later.
- **Antigravity CLI** for the Gemini Neon seat. It is a separate install from the Antigravity desktop app: `winget install Google.AntigravityCLI`. Sign in once with an interactive `agy` session.
- **Codex CLI** for the GPT Astra seat: `npm install -g @openai/codex`. Sign in once with `codex login`.
- **opencode** and **Ollama** for the Qwen seat, with the model pulled: `ollama pull qwen3.8:27b`.
- **Blender 4** for 3D tasks. Without it the scripts are written but not run.
- **An ElevenLabs API key** for the voices and the music of a game. Without it the story is still written and the music is still composed, but nothing is recorded.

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
| `prompts/` | Every prompt sent to Gemini Neon, GPT Astra and Qwen, with GPT Astra's replies and Qwen's transcripts |
| `receipts/` | One record per call to Gemini Neon, GPT Astra or Qwen: model, duration, result |
| `assets/` | The 3D candidates of each modeller |

## 3D assets

For a task of kind `3d`, Fable, Gemini Neon and GPT Astra each write a Blender Python script to the same [contract](bridges/prompts/blender-contract.md). Blender builds and renders all three. Gemini Neon and GPT Astra review Fable's script; GPT Astra is also shown its render. Fable writes the final version from the three candidates and the two reviews. The asset, its preview and the script that builds it go into the folder the plan names.

At the end, Claude shows you the preview and asks whether you are satisfied. If you are not, the `software-factory-3d-feedback` skill takes over:

- For a specific defect, it corrects the Blender script.
- For the whole look, it frees the GPU and hands the asset to `text-to-3d-asset`, which generates it with local image and 3D models. Your first version is kept.

## Game studio

The studio opens by itself when the brief says the request is a video game. A plan for a game has three more kinds of task besides code and 3D.

| Kind | What happens |
|---|---|
| `story` | Fable writes the storyline and every text the player reads or hears. Gemini Neon reviews it, and Fable revises. If Fable fails, Gemini Neon writes. No other model writes game text: if both fail, the task fails. |
| `3d` | Each asset has a route. `procedural`: Fable, Gemini Neon and GPT Astra write Blender scripts, as described above. `generated`: Fable runs the `text-to-3d-asset` skill, which turns a prompt into an image and the image into a textured mesh on the local graphics card. If the generators are missing, the asset is made by the procedural route. |
| `voice` | Fable gives each character a voice from your ElevenLabs account. The bridge records each line of a voice script as one audio file. |
| `music` | Fable writes a score and a description of the piece. The bridge writes the score as a MIDI file, and ElevenLabs Music produces the audio from the description. |

### The writing rules

All text for the player lives in data files that story tasks own. Code refers to it by key, and a plan in which a code task owns game text is rejected.

A program checks every text file after it is written and once more at the end of the run:

- no em dash, and nothing typed in its place (an en dash, two hyphens, a hyphen with spaces);
- no closing summary ("In summary", "Overall,", "Ultimately,", a "Conclusion" section);
- none of the words delve, tapestry, furthermore, moreover;
- no hedging phrase ("it is important to note", "arguably", "to some extent", "it seems that");
- no inflated importance, advertising language or borrowed authority ("stands as a testament", "nestled in", "experts argue");
- nothing left over from a chat, no placeholders, no Markdown or emoji in strings, straight quotation marks;
- only a few stock words for the length of the text (vibrant, pivotal, intricate, showcase and the like).

The rules come from your own list and from [Wikipedia: Signs of AI writing](https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing). Every section of that page is either a rule here, a point the reviewing model checks, or marked as not applicable to a game. The writers and reviewers work from [game-writing.md](bridges/prompts/game-writing.md), which also covers what no program can judge: threes by reflex, "not just X, but Y", analysis tacked on with "-ing", one name for one thing.

When a file fails, Fable corrects it and it is checked again, up to three times. If it still fails, the run is reported as not ok. Voice lines are recorded only from a file that passed and has not changed since.

Plain doubt in dialogue ("maybe", "perhaps", "it might not hold") is not a fault for the program: characters say such things. The reviewer decides.

A project can allow a term that is a real thing in its world, or switch a rule off, in `software-factory.prose.json`:

```json
{ "allow": [{ "term": "tapestry", "reason": "The Weaver's tapestry is a quest item." }], "off": ["curly-quotes"] }
```

A term is one word, and it excuses that word only: it cannot excuse a dash or a phrase. The report of a run lists every allowed term and every rule that is off. If a rule goes off during a run, the text counts as not checked, because only you switch a rule off.

Text for the player that ends up inside code anyway is looked for at the end of the run: string literals of three words or more are checked for dashes and the banned words. A finding makes the run not ok and names the file.

To check any file yourself:

```
node bridges/prose-lint.mjs --file data/dialogue.json
```

### Voices and what they cost

Recording costs ElevenLabs credits for each character of text. The bridge:

- records nothing above `elevenlabs.maxCharactersPerRun` (15,000 by default), and nothing the account cannot pay for;
- never records a line twice: a line whose voice and text are unchanged is taken from the earlier recording;
- creates a new voice in your account only if you set `elevenlabs.allowVoiceDesign` to `true`.

The key is read from `ELEVENLABS_API_KEY`, a `.env` file in the project, or the file named in `elevenlabs.keyFile`. It is never written to a file, a log or a prompt.

A restricted key needs the text-to-speech permission, and the music permission for music. If it may not list voices, put the voices to choose from in `elevenlabs.voiceLibrary`. Preflight says which of these applies to your key.

### Music and Ableton Live

Every piece gets a score (`<name>.score.json`) and a MIDI file (`<name>.mid`), with or without a key. The MIDI file opens in Ableton Live or any other music program.

To produce a piece in Ableton Live, say so after the run. The `software-factory-ableton` skill lays the score out in Live through the Ableton MCP server: tracks, clips, notes, tempo and instruments. You mix and export. The server cannot render audio, so Ableton is not part of the automatic run.

Check the licence terms of your ElevenLabs plan before you ship generated music in a game.

## When a seat is missing

Preflight checks each seat before any work depends on it. For Gemini Neon it makes a real round trip through `agy`, and for GPT Astra one through `codex exec`. For Qwen it checks that opencode is installed, that Ollama answers and that the model is there. A seat that fails stays empty, and the report says so. No other model is put in its place under its name.

| Missing | What happens |
|---|---|
| Gemini Neon | The other planners plan, review and sign off without it. 3D assets are modelled by Fable and GPT Astra. |
| GPT Astra | The other planners plan, review and sign off without it. 3D assets are modelled by Fable and Gemini Neon. |
| Both of them | Opus and Fable plan, and Opus signs off. 3D assets are made by Fable alone. |
| Qwen 3.8 | Simple tasks go to Sonnet, and Sonnet writes the tests from the start. Each task shows that it was meant for Qwen. |
| ElevenLabs | No voice is recorded and no audio is produced. The voice and music tasks are reported as not done. Story, casting sheet, score and MIDI file are still made. |
| The 3D generators | Assets on the `generated` route are made by the procedural route. |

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
| `codex.command` | `codex` | The Codex CLI |
| `codex.model` | `gpt-6.3-astra` | The model that takes the GPT Astra seat |
| `codex.effort` | `high` | Its reasoning effort: one word that the model accepts, such as `medium` or `xhigh` |
| `codex.timeoutMinutes` | `20` | Limit for one Codex call |
| `qwen.command` | `opencode` | The harness that gives Qwen its file tools |
| `qwen.model` | `qwen3.8:27b` | The Ollama model |
| `qwen.ollamaUrl` | `http://127.0.0.1:11434` | Where Ollama listens |
| `qwen.contextLength` | `32768` | Context window for Qwen. See the note below. |
| `qwen.timeoutMinutes` | `45` | Limit for one Qwen task |
| `bigFiles.minLines`, `minBytes` | `800`, `60000` | A file over either limit counts as big |
| `bigFiles.maxDigests` | `12` | Most big files digested in one run |
| `threeD.blender` | `null` | Path to Blender. `null` finds it; `false` switches it off. |
| `elevenlabs.keyFile` | `null` | A file with the line `ELEVENLABS_API_KEY=...` |
| `elevenlabs.ttsModel` | `eleven_multilingual_v2` | The model for voice lines |
| `elevenlabs.maxCharactersPerRun` | `15000` | Most characters of text recorded in one run |
| `elevenlabs.allowVoiceDesign` | `false` | Whether a new voice may be created in your account |
| `elevenlabs.voiceLibrary` | `[]` | Voices to cast from when the key may not list voices: `voice_id`, `name`, `description` |
| `elevenlabs.musicModel` | `music_v2_5` | The model for music |
| `elevenlabs.maxMusicSecondsPerRun` | `600` | Most seconds of music produced in one run |
| `gameText.rulesOff`, `gameText.allow` | `[]` | Writing rules switched off, and terms allowed, for every project |

**Context length.** opencode's own prompt does not fit Ollama's default context window. On first use the factory creates a variant of the model with the configured window, for example `qwen3.8-sf32k:27b`. The variant shares the weights of the original.

**Qwen on another machine.** Run Ollama there with `OLLAMA_HOST=0.0.0.0`, and set `qwen.ollamaUrl` to that machine, for example `http://192.168.1.20:11434`. opencode stays on the machine where Claude Code runs: only the model's computation moves.

**One GPU.** The factory sends Qwen one job at a time, however many tasks are waiting. The 3D generators wait in the same queue, and Qwen is unloaded before they start.

## Safety

- **Gemini Neon** is asked to work read-only. Its reply is the deliverable, and the bridge saves it. For the planning calls the bridge also checks: if a project file changed during the call, the call fails and names the file. Print mode cannot approve tools, so the model is told to stay away from the shell.
- **GPT Astra** runs in the read-only sandbox of the Codex CLI: it can read and search the project and cannot change it. Its reply is the deliverable. For a 3D model the bridge saves the script from the reply and runs Blender itself. The check for changed files applies to its planning calls as well. No session is kept in your Codex history.
- **Qwen** may edit files inside the project. Shell commands, web access and paths outside the project are denied in the opencode configuration the bridge writes.
- **No task text on a command line.** Each bridge writes the prompt to a file and passes the CLI one fixed sentence that points at it.
- **Ids and paths from the plan are checked** before they are used. A model wrote the plan.
- **ElevenLabs** is called only for a game, and only by the voice and music bridges. They hold the limits described under [Voices and what they cost](#voices-and-what-they-cost).
- **Nothing is committed.** The factory changes your working tree and leaves git to you.

## Cost

A run uses many agents: four planners, four reviewers, one agent per task, one or two per feature for tests, and small Haiku relays around every call to Gemini Neon, GPT Astra or Qwen. The calls to Gemini Neon and GPT Astra use the plans of your Antigravity and Codex accounts. Use `plan` mode first for large requests, and read the plan before you build it.

## Tests

```
npm test
```

The suite runs the real workflow script and the real bridges. Only the models are replaced: scripted Claude agents, stub `agy`, `codex` and `opencode` programs, and a small fake Ollama server. It covers the routing by complexity, every hand-over described above, the one-at-a-time rule for Qwen, the wave scheduling, and the bridges' handling of hangs, empty replies and hostile input.

## Repository layout

| Path | Content |
|---|---|
| `workflows/software-factory.js` | The workflow script |
| `bridges/` | The programs that call Gemini Neon, GPT Astra and Qwen, and their prompt templates |
| `skills/software-factory-3d-feedback/` | The skill for a 3D asset that does not satisfy |
| `skills/software-factory-ableton/` | The skill that lays a composed score out in Ableton Live |
| `factory.config.json` | Default settings |
| `install.mjs` | The installer |
| `INSTALL.md` | Step-by-step installation and first run |
| `tests/` | The test suite and its stubs |
