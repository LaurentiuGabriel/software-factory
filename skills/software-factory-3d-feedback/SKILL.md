---
name: software-factory-3d-feedback
description: >-
  Use after a Software Factory run has produced a 3D asset and the user says
  they are not satisfied with it (wrong shape, low quality, "it looks bad",
  "try again", "make it more realistic"). Hands the asset over to the
  text-to-3d-asset skill, which generates it with local AI models, and puts
  the result back where the factory left the first version. Do not use it for
  small corrections that a change to the Blender script can make.
---

# Software Factory: a 3D asset that does not satisfy

The Software Factory models 3D assets in code: Claude Fable, Gemini Neon and GPT Astra each write a Blender script, Fable's script is reviewed by the other two, and Fable finishes the asset. That is fast and repeatable, but it suits hard-surface and simple shapes. When the user is not satisfied with the result, this skill replaces it with a generated one: text to image to 3D mesh, through the `text-to-3d-asset` skill.

## 1. Find the asset

Take the asset from the result of the factory run. Each entry of `assets` holds `name`, `brief`, `outputDir`, `preview` and `taskId`.

If you do not have that result, read the plan of the latest run: `.factory/runs/<newest folder>/plan.json`. The 3D tasks have `kind` = `"3d"`, with `assetName`, `assetOutputDir` and `assetBrief`.

## 2. Decide which way to go

Ask the user what is wrong, if they have not said. One question is enough.

- **A specific defect** ("the handle is too short", "make it red", "too many triangles"): do not use the generated route. Edit `<outputDir>/<name>.build.py`, run it again with the command in `bridges/prompts/blender-contract.md`, and show the new preview. Stop here.
- **The whole look** ("it looks fake", "not realistic", "wrong shape altogether", or a second complaint after a correction): continue with step 3.

## 3. Free the GPU

The generators need the graphics card to themselves. Unload the local Qwen model first:

```
node "<factory home>/bridges/qwen.mjs" unload
```

`<factory home>` is `.claude/software-factory` in the project, or `~/.claude/software-factory` for a user-wide install. The command prints one JSON line; `ok: true` is enough, also when Ollama was not running.

## 4. Hand over to `text-to-3d-asset`

Check that the skill is installed (`.claude/skills/text-to-3d-asset/SKILL.md` in the project or in the user folder). If it is not, tell the user to run this from the software-factory repository, and stop:

```
node install.mjs --project <this project> --with-3d-skill
```

Then invoke the `text-to-3d-asset` skill and follow it. Give it:

- **The prompt.** Build it from the asset brief and from what the user said was wrong. Describe one object. Add: `single centered object, plain white background, studio lighting, full view`.
- **The asset name.** Use the `name` of the asset.
- **A photo, if the user has one.** Then the skill skips its text-to-image stage.

That skill runs local services (Fooocus, Hunyuan3D-2, Blender). Its `SKILL.md` holds paths from the machine it was written on. If a path does not exist here, tell the user which one and stop. Do not guess another path. Obey its rule that only one generator is loaded at a time.

Import into Unreal only if the project is an Unreal project and the user wants it.

## 5. Put the result in place

1. Keep the first version: rename `<outputDir>/<name>.glb` to `<outputDir>/<name>.procedural.glb`.
2. Copy the generated textured `.glb` to `<outputDir>/<name>.glb`. If the plan asked for `.fbx` too, convert it with the Blender step of the `text-to-3d-asset` skill.
3. Make a preview image of the new asset in `<outputDir>/preview.png`.
4. If the project has a test for this asset, run it.

## 6. Show it and ask again

Show the user the new preview next to the old one and ask whether it satisfies. If it does not, change the prompt according to their answer and repeat from step 4. After two generated versions that do not satisfy, say so plainly and ask the user for a reference photo: the photo route gives much better results than a text prompt.

Report what you did: which route, which files changed, and where the first version was kept.
