# Install and run the Software Factory

This page takes you from an empty machine to a first run. It is written for Windows; the notes at the end cover macOS and Linux.

If you have this folder as a backup copy (for example on a flash drive), you can install straight from it. You do not need to copy it to the computer first.

## 1. What you need

| Program | What the factory uses it for | Needed? |
|---|---|---|
| Node.js 20 or later | Runs the installer and the bridges | Yes |
| Claude Code | Runs the workflow and the Claude models (Opus, Fable, Sonnet, Haiku) | Yes |
| Antigravity CLI (`agy`) | The Gemini Neon seat: planning, review, 3D | For Gemini Neon |
| Codex CLI (`codex`) | The GPT Astra seat: planning, review, 3D | For GPT Astra |
| opencode | Gives Qwen its file tools | For Qwen |
| Ollama, with the model `qwen3.8:27b` | Serves Qwen | For Qwen |
| Blender 4 | Builds and renders 3D assets | For 3D tasks |
| Git | Fetches the optional `text-to-3d-asset` skill | For that skill only |
| An ElevenLabs API key | Records the voices and produces the music of a game | For games |
| Ableton Live with the Ableton MCP server | Lets you produce composed music yourself | Optional, for games |

Only the first two are required. Without a program marked "For ...", that seat stays empty and the factory says so in its report. See [README](README.md#when-a-seat-is-missing) for what happens then.

You also need accounts: one for Claude Code, a Google account that has Gemini Neon in Antigravity, and an OpenAI account that has GPT-6.3-Astra in Codex.

### Install the programs

Open PowerShell and run the lines you need:

```
winget install OpenJS.NodeJS.LTS
winget install Anthropic.ClaudeCode
winget install Google.AntigravityCLI
winget install Ollama.Ollama
winget install BlenderFoundation.Blender
winget install Git.Git
npm install -g opencode-ai
npm install -g @openai/codex
```

Close PowerShell and open it again, so that the new programs are found.

**Antigravity:** the Antigravity desktop app does not contain `agy`. The CLI is the separate package above.

### Check them

```
node --version
claude --version
agy --version
codex --version
opencode --version
ollama --version
```

Each line must print a version number. The factory was tested with Node.js 22, Claude Code 2.1.346, Antigravity CLI 1.5.29, opencode 1.19.4, Ollama 0.40.22 and Blender 4.4. The GPT Astra seat was tested with Codex CLI 0.179.0, on macOS only.

## 2. Sign in

1. Start `claude` once and sign in.
2. Start `agy` once, sign in, and close it. The factory uses this saved sign-in; it cannot sign in for you.
3. Check that Gemini Neon is on your account. This must list `gemini-4-neon-high`:

   ```
   agy models
   ```

4. Sign in to Codex, and check it. The second line must say that you are logged in:

   ```
   codex login
   codex login status
   ```

   The Codex CLI cannot list the models of your account. The check in step 5 asks GPT-6.3-Astra for one short reply, and that shows whether your account has it.

## 3. Get the Qwen model

```
ollama pull qwen3.8:27b
```

The download is about 18 GB. On a graphics card with less memory than that, the model runs slowly.

The first time the factory uses Qwen, it creates a second model name, `qwen3.8-sf32k:27b`. This is the same model with a larger context window. It needs no second download.

To use a different model, or an Ollama that runs on another machine, see [step 7](#7-settings).

## 4. Install the factory

In PowerShell, go to this folder (the one that holds `install.mjs`) and run:

```
node install.mjs --user --with-3d-skill
```

| Option | Effect |
|---|---|
| `--user` | Installs for your user account, into `~/.claude`. Every project can use the factory. |
| `--project <folder>` | Installs into one project instead, into `<folder>/.claude`. |
| `--with-3d-skill` | Also fetches the `text-to-3d-asset` skill from GitHub. Leave it out if you do not make 3D assets. |
| `--force` | Replaces your `factory.config.json` with the default. Without it, your settings are kept. |

The installer copies three things: the workflow, the bridges with their settings, and the two follow-up skills (3D feedback and Ableton). To update later, run the same command again.

## 5. Check the installation

1. Open PowerShell **in a project folder**, not in a folder that holds many projects.
2. Start `claude`.
3. Type `/reload-skills`.
4. Ask for the check:

   ```
   Run the software-factory workflow in preflight mode
   ```

The check uses one small agent and changes nothing. It answers with the state of each seat:

| Answer | Meaning |
|---|---|
| `gemini` ... `ok: true`, `live round trip succeeded` | Gemini Neon answered through `agy`. |
| `codex` ... `ok: true`, `live round trip succeeded` | GPT Astra answered through `codex exec`. |
| `qwen` ... `ok: true`, `model present` | opencode, Ollama and the model are there. |
| `ok: false` with a `detail` | That seat is not ready. The detail says what to do. |

## 6. Run it

Start `claude` inside the project you want to work on. Then give the workflow your request:

```
/software-factory Add CSV export to the reports page, with a column picker
```

For anything large, read the plan before it is built:

1. Ask for the plan only:

   ```
   Run the software-factory workflow in plan mode: add CSV export to the reports page
   ```

2. Read `.factory/runs/<date-time>/PLAN.md`.
3. If the plan is right, say this in the same session:

   ```
   Build that plan with the software-factory workflow
   ```

To watch a run, type `/workflows`. To stop it, press `x` there.

### What a run does

1. **Preflight** checks the seats.
2. **Brief and digests.** Haiku records your request and the project facts, and reads each big file.
3. **Plan.** Opus, Fable, Gemini Neon and GPT Astra each write a plan and review the other three. Fable merges the plans, and the others sign the result off.
4. **Build.** Opus does the complex tasks, Sonnet the medium ones, Qwen the simple ones. Fable, Gemini Neon and GPT Astra model 3D assets.
5. **Test.** Qwen drafts the tests of each feature. Sonnet completes and runs them. The whole suite is repaired until it passes.
6. **Report.** Claude tells you which model did each task, every hand-over between models, and whether the tests pass.

The factory does not commit. Look at the changes with `git diff` and commit them yourself.

A run with all seats takes from several minutes to more than an hour, and it uses many agents. The local Qwen model is the slowest part.

### 3D assets

After a run that made a 3D asset, Claude shows you the preview and asks whether you are satisfied. If you are not, say so. Claude then corrects the Blender script, or hands the asset to the `text-to-3d-asset` skill.

That skill needs its own local programs (Fooocus, Hunyuan3D-2) and holds paths from the machine it was written on. Read its `SKILL.md` and correct the paths before the first use.

### Games

When your request is a game, the factory opens its game studio: Fable and Gemini Neon write the story, the text is checked against the writing rules, ElevenLabs records the voices, and Fable composes the music. The [README](README.md#game-studio) describes each part.

For the voices and the music, give the factory an ElevenLabs API key. Do one of these:

- Set the environment variable `ELEVENLABS_API_KEY`.
- Put the line `ELEVENLABS_API_KEY=...` in a file named `.env` in the project. Do not commit that file.
- Put that line in any file, and name the file as `elevenlabs.keyFile` in the settings (step 7).

The key needs the text-to-speech permission. With the "Voices: read" permission as well, the factory can choose voices from your account. Without it, list the voices to use as `elevenlabs.voiceLibrary` in the settings. For music, the key needs the music permission.

Recording costs credits. The factory stops at 15,000 characters of text and 600 seconds of music for each run. Change these limits in the settings.

To produce the music yourself in Ableton Live, say so after the run. That needs Ableton Live and the Ableton MCP server connected to Claude Code.

## 7. Settings

The settings are in one file:

- user install: `~/.claude/software-factory/factory.config.json`
- project install: `<project>/.claude/software-factory/factory.config.json`

The [README](README.md#configuration) lists every setting. The two you are most likely to change:

**Another Qwen model.** Set `qwen.model` to a name from `ollama list`.

**Ollama on another machine.** This lets a strong machine serve Qwen while you work on a laptop.

1. On the strong machine, install Ollama and pull the model (step 3).
2. On that machine, set the environment variable `OLLAMA_HOST` to `0.0.0.0`, then start Ollama again. Allow port 11434 in its firewall.
3. On the machine where you run Claude Code, set `qwen.ollamaUrl` to that machine, for example `"http://192.168.1.20:11434"`.

opencode stays on the machine where you run Claude Code. This setup has not been tested yet.

## 8. If something goes wrong

| What you see | Cause | What to do |
|---|---|---|
| `/software-factory` is not offered | Claude Code has not loaded it | Type `/reload-skills`. Check that `~/.claude/workflows/software-factory.js` exists. |
| "Preflight did not run. The bridges were expected in ..." | The factory is not installed where the workflow looks | Run the installer again (step 4). |
| "This folder ... is not one project" | You started Claude Code in a folder that holds several repositories | Start it inside the project. |
| `agy` is not on PATH | The CLI is missing, or the terminal is older than the install | Install `Google.AntigravityCLI`. Open a new terminal. |
| "`agy models` failed" | Usually: you are not signed in | Start `agy` once and sign in. |
| "model ... is not in `agy models`" | Your account does not have that model | Set `gemini.model` to a name that `agy models` lists. |
| "`agy -p` produced nothing within 120s" | The CLI hangs without a terminal (known in old versions) | Run `agy update`. |
| `codex` is not on PATH | The Codex CLI is missing, or the terminal is older than the install | Run `npm install -g @openai/codex`. Open a new terminal. |
| "the Codex CLI is not signed in" | No saved sign-in | Run `codex login` once. |
| "The '...' model is not supported when using Codex ..." | Your Codex account does not have that model | Set `codex.model` to a model your account has. The model picker of an interactive `codex` session lists them. |
| "codex.effort ... must be one word" | The setting holds more than a word | Set `codex.effort` to a word such as `high`. |
| "Ollama has no model ..." | The model is not pulled | Run `ollama pull qwen3.8:27b`. If the pull is refused, update Ollama. |
| "Ollama is not reachable at ..." | Ollama is not running, or the address is wrong | Start Ollama. For another machine, check step 7. |
| "the model finished without changing any file" | The local model was too weak for the task | Nothing: Sonnet takes the task. Use a larger model if it happens often. |
| git says "dubious ownership" in a copy on a flash drive | The drive's file system does not record who owns files | Copy the folder to the computer and use git there. The installer itself does not need git. |
| "No voices were recorded: the ElevenLabs seat is not available" | No API key was found | Give the factory a key (see Games in step 6). |
| "This API key may not list voices" | The key is restricted | Add the "Voices: read" permission to the key, or fill `elevenlabs.voiceLibrary`. |
| "has not passed the game-text check in its present form" | A voice script has a fault, or changed after it was checked | Read the report in `.factory/runs/<date-time>/lint/`. Correct the text, or run the factory again. |
| "The game text does NOT pass the final check" | Three corrections were not enough | Read the report. Correct the lines, or allow a term in `software-factory.prose.json` if the rule is wrong for your game. |
| "Blender was not found" | Blender is not installed, or is in an unusual folder | Install it, or set `threeD.blender` to the full path of `blender.exe`. |

Every call to Gemini Neon, GPT Astra or Qwen leaves a record in `.factory/runs/<date-time>/receipts/`, and its prompt in `prompts/`. The reply of GPT Astra is next to its prompt, as `*.reply.md`. Qwen's full transcript is next to its prompt, as `*.log.jsonl`.

## 9. Test the factory itself

In this folder:

```
npm test
```

The suite needs only Node.js. It takes about three minutes and uses no model and no account.

## 10. Remove it

Delete these from `~/.claude` (or from `<project>/.claude`):

- `workflows/software-factory.js`
- `software-factory/`
- `skills/software-factory-3d-feedback/`
- `skills/software-factory-ableton/`
- `skills/text-to-3d-asset/`, if you installed it

To remove the extra Qwen model name: `ollama rm qwen3.8-sf32k:27b`.

## macOS and Linux

The factory is plain Node.js and was written to run on any system, but it has only been run on Windows. Install the same programs with your package manager or from their websites, then follow the steps from step 2.
