---
name: software-factory-ableton
description: >-
  Use after a Software Factory run has composed music for a game and the user
  wants to produce it in Ableton Live, or is not satisfied with the generated
  audio ("make the theme in Ableton", "the music sounds wrong", "I want to
  mix it myself", "load the score into Live"). Lays the composed score out in
  Ableton Live through the Ableton MCP server, so that the user can choose
  sounds, mix and export. Do not use it to generate audio without the user:
  Ableton cannot export from here.
---

# Software Factory: a piece of music in Ableton Live

The game studio of the Software Factory composes each piece of music as a score. The score is two files in the music folder of the project:

- `<name>.score.json`: the notes, by track, with tempo and time signature.
- `<name>.mid`: the same notes as a standard MIDI file.

With an ElevenLabs key, the studio also produces `<name>.mp3` from `<name>.prompt.txt`. That audio is generated from a description, so it does not follow the score note for note.

This skill puts the score into Ableton Live. The user then chooses the instruments, mixes and exports. The export is the user's step: the Ableton MCP server can build a set, but it has no command to render audio.

## 1. Find the piece

Take it from the result of the factory run: each entry of `music` has `name`, `score`, `midi` and `audio`. Without that result, read `.factory/runs/<newest folder>/plan.json`: the music tasks have `kind` = `"music"`, with `musicName`, `musicOutputDir`, `musicBrief` and `musicSeconds`.

Read the score and the brief before you touch Live.

## 2. Check that Live can be reached

You need the tools of the Ableton MCP server (`get_session_info`, `create_midi_track`, `create_clip`, `add_notes_to_clip`, `set_tempo`, `load_instrument_or_effect`).

- If you have these tools, call `get_session_info`. If it answers, go to step 3.
- If you do not have them, or Live does not answer, stop and tell the user what is missing. The server and its Remote Script are installed from the `ableton-mcp` project; its README has the steps. Live must be running with the `AbletonMCP` control surface selected. Do not install or configure any of this yourself unless the user asks.

Without the server there is still a way that needs no tools: the user drags `<name>.mid` into a Live set. Each track of the file becomes a MIDI track. Offer this.

## 3. Ask before you change the set

`get_session_info` shows what is in the open set. If it holds tracks, ask the user whether to add to this set or to wait for an empty one. Never delete or change a track that you did not create.

## 4. Lay out the score

1. Set the tempo of the score with `set_tempo`.
2. For each track of the score, in order:
   - `create_midi_track`, then `set_track_name` with the name from the score.
   - `create_clip` in the first free slot. The length is the end of the last note, rounded up to a whole bar.
   - `add_notes_to_clip` with the notes. In the score, `start` and `duration` are in beats, which is what the tool takes. A pitch written as a name becomes a number: C4 is 60, and each semitone is one step.
   - Load an instrument that fits the brief with `load_instrument_or_effect`. Use `get_browser_tree` and `get_browser_items_at_path` to see what this copy of Live has. A track with `"drums": true` takes a drum kit (`load_drum_kit`).
3. `fire_clip` on each track and `start_playback`, so that the user hears it. Tell them first: sound will play.

If a track fails, say which one and why, and go on with the others.

## 5. Hand over

Tell the user:

- which tracks you made and which instrument each has;
- that the set is theirs now: sounds, arrangement, mix;
- how to export: File, then Export Audio/Video, to `<musicOutputDir>/<name>.wav` or `.mp3`, with the length the game needs (`musicSeconds`), and with loop rendering on if the brief says the piece loops;
- that an exported file with the name the game already uses replaces the generated one. Keep the generated file first, as `<name>.generated.mp3`.

If the project has a test for the music file, run it after the export.
