## Voice scripts

A voice script is a JSON file that lists the lines to record. If one of your files is a voice script, give it this form:

```json
{
  "outputDir": "assets/audio/voice",
  "characters": {
    "Mara": { "description": "Woman in her forties. Low, dry voice. Tired. Northern English accent." }
  },
  "lines": [
    { "id": "mara_intro_01", "character": "Mara", "text": "You are late. The ferry left at six." }
  ]
}
```

- `outputDir` is the folder in the project where the audio files go.
- Every character who speaks has an entry in `characters`, with a description of the voice: age, sex, pitch, pace, accent, manner. The description is used to choose the voice.
- Every line has an `id` that is unique in the file, made of letters, digits, `-` and `_`. The audio file takes its name from the id.
- `text` is exactly what is said aloud. No stage directions, no speaker names, no brackets. One line is one breath: break a long speech into several lines.
- Recording costs money for each character of text. Include only lines the player will hear.
