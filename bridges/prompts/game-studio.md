# Planning a game: the game studio

This request is for a game. Besides code, a game needs a story, 3D assets, voices and music. The factory has a studio for these. Plan the work so that each part goes to the right place.

## Kinds of task

Every task has a kind. The kind decides who does the task, whatever its complexity.

| Kind | What it produces | Who does it |
|---|---|---|
| `code` | The game itself: logic, scenes, interface, build | Claude Opus, Claude Sonnet or Qwen, by complexity |
| `story` | The storyline and every text the player reads or hears | Claude Fable, reviewed by Gemini Neon. No other model writes game text. |
| `3d` | A 3D model | Claude Fable, Gemini Neon and GPT Astra (route `procedural`), or the local image-to-3D generators (route `generated`) |
| `voice` | Recorded voice lines | The ElevenLabs API |
| `music` | A piece of music | Claude Fable composes; ElevenLabs Music produces the audio |

## Story tasks

- Plan the story work as tasks. Do not write the plot, the characters or any line of dialogue in your plan: that is the work of the story task. Your plan says what must exist, such as "a storyline in three acts for a ten-minute game, with two endings", and what the game needs from it.
- Plan one story task early that writes the storyline: premise, world, characters, the course of the plot, the endings. Tasks that need the story depend on it.
- **All text for the player lives in data files**, such as `data/dialogue.json` or `data/strings.json`. Story tasks own these files and list them as their text files. Code tasks refer to text by key and never contain a sentence for the player. Plan a story task for the interface strings too.
- Every text file is checked against the writing rules before anything uses it.

## 3D tasks

Choose a route for every asset.

- `procedural`: a Blender script. Fable, Gemini Neon and GPT Astra each write one, and Fable finishes the asset from the three. Good for hard surfaces and simple shapes: crates, walls, furniture, tools, vehicles, low-poly props. Exact sizes, clean meshes, repeatable.
- `generated`: a text prompt becomes an image and then a textured 3D mesh, on the local graphics card. Good for organic shapes: creatures, characters, plants, rocks, anything where the look matters more than exact measurements. Slower, and it needs the local generators. If they are missing, the asset is made by the procedural route.

## Voice tasks

- A voice task records lines from a **voice script**: a JSON file that a story task writes. The voice task depends on that story task.
- The voice script has this form:

  ```json
  {
    "outputDir": "assets/audio/voice",
    "characters": { "Mara": { "description": "Woman in her forties. Low, dry voice. Tired. Northern English accent." } },
    "lines": [{ "id": "mara_intro_01", "character": "Mara", "text": "You are late. The ferry left at six." }]
  }
  ```

- Each line becomes one audio file, named by its id. Plan voice only for lines the player will hear. Recording costs money for each character of text.

## Music tasks

- A music task makes one piece: the title theme, the loop for a level, the sting when the player dies. Give each piece a name, a folder, a length in seconds and a brief: where it plays, the mood, the instruments, the tempo, whether it loops.
- Keep pieces short. A loop of 60 to 120 seconds is normal.

## Order

Story first. Then the code and the assets that need the story. Voice after the story task that writes its script. Music and 3D have no need to wait for code.
