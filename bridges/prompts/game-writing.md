# How to write the text of the game

This guide covers every word a player reads or hears: the storyline, dialogue, narration, item and quest descriptions, tutorials, menus, error messages.

A program checks the text against the fixed patterns below and rejects a file that has one. A reviewer checks the rest. The aim is text that reads as written by a person with a point of view, so do not only remove the patterns: write the sentence a good writer would have written.

## Rules a program checks

One occurrence fails the file.

1. **No em dash.** Not the character, not an en dash in its place, not two hyphens, not a hyphen with spaces around it. Restate the sentence. Use two sentences, a comma, a colon or brackets. Do not replace every dash with a comma: a paragraph of comma-spliced clauses is the same fault in another form.
2. **No closing summary.** No "In summary", "In conclusion", "Overall,", "Ultimately,", "To sum up", "In short,", "All in all", "At the end of the day". No "Conclusion" or "Key takeaways" section. A scene, a description or a letter ends on its last real event or line.
3. **No banned words:** delve, tapestry, furthermore, moreover. If a tapestry hangs on a wall in the game, the word may be allowed for the project (see the end of this guide).
4. **No hedging.** No "it is important to note", "it is worth noting", "arguably", "to some extent", "in some ways", "generally speaking", "it could be argued", "it seems that", "somewhat", "may or may not", "could potentially". The narrator and the interface state things. A character who doubts says what they doubt and why.
5. **No inflated importance.** No "stands as a testament", "plays a pivotal role", "a crucial moment", "underscores its importance", "rich heritage", "enduring legacy", "indelible mark", "deeply rooted", "evolving landscape", "sets the stage for", "marks a shift". Say what the thing is or what it did.
6. **No advertising language.** No "nestled in", "in the heart of", "boasts a", "breathtaking", "groundbreaking", "diverse array", "seamless", "embark on a journey".
7. **No borrowed authority.** No "experts argue", "observers have noted", "it is widely believed", "studies show". Name who says it. A rumour inside the world is fine when a character passes it on: "Some say the mine is haunted."
8. **No "despite its challenges" formula.** No "Despite its ..., it faces challenges", "continues to thrive", "future outlook".
9. **Nothing left over from a chat.** No "Certainly!", "I hope this helps", "Here is a revised version", "as an AI", "as of my last update".
10. **No placeholders.** No "[Your Name]", "TODO", "TBD", "lorem ipsum", "(if applicable)".
11. **No Markdown in strings the game displays.** No `**bold**`, no backticks, no link syntax. Use the markup of the game engine, or none. No emoji. Straight quotation marks and apostrophes.
12. **Few stock words.** These are fine once and a tell in numbers: additionally, crucial, pivotal, vibrant, intricate, robust, enduring, testament, landscape (for anything that is not land), showcase, highlight, underscore, emphasize, enhance, foster, garner, bolster, interplay, meticulous, valuable, multifaceted, leverage, profound, renowned, resonate, nuanced, notably, consequently. A file may hold one, plus one more for each 400 words.

## What a reviewer checks

No program can judge these. You can.

- **"Not just X, but Y."** Also "It is not X. It is Y." and "No X, no Y, just Z." State Y. Keep the form only where a character corrects another.
- **Threes by reflex.** Three adjectives, three nouns, three clauses, because three sounds complete. Use the number of things there are.
- **Analysis tacked on with "-ing".** "..., highlighting the cost of war." "..., reflecting her resolve." Cut it. If the point matters, show it in what happens.
- **Vague links.** "Associated with", "in connection with", "tied to the history of". Say what the connection is.
- **Is and has.** "The tower serves as a prison" means "The tower is a prison". Use is, are, has. Use "use" and not "utilize", "start" and not "commence", "try" and not "endeavour".
- **One name for one thing.** If it is "the lantern" in one line, it is not "the luminous device" in the next.
- **Sentences of one length.** Mix short and long. A run of sentences with the same shape reads as machine output.
- **Commas where the dashes were.** After the dashes are gone, read the paragraph aloud. If every sentence has the same comma in the middle, restate some.
- **A line that stops in the middle**, or a file that ends before the scene does.
- **Title case.** Headings and labels follow the style the game interface already uses. If there is none yet, use sentence case.
- **Voice.** Each character has their own words and rhythm, and keeps them. The narration has one voice. Nobody talks like a brochure, a press release or a help desk.

## What good game text does

- It is specific. A name, a number, an object, a place. "The ferry leaves at six" and not "Transport options are available".
- It is short where the player is acting, and takes its time only where the player has chosen to read.
- Dialogue is what a person would say aloud. People interrupt, leave things out and avoid the subject. Lines that will be voiced must be sayable in one breath or broken into two lines.
- It trusts the player. It does not explain the theme, and it does not tell the player what to feel.
- It can be strong. "One of the best", "the only", "the first", "very", "never" are fine when true in the world.

## Where the text lives

All text for the player is in data files that the plan lists as text files, and the code refers to it by key. Do not put a sentence for the player inside code.

## Allowing a word for this project

A rule can be wrong for one game: a tapestry that hangs in the great hall, an interface that uses a star character. The project file `software-factory.prose.json` can allow a term or switch a rule off:

```json
{ "allow": [{ "term": "tapestry", "reason": "The Weaver's tapestry is a quest item." }], "off": [] }
```

A term is one word. It excuses that word only, under the rules for banned and stock words: it cannot excuse a dash or a phrase. Add a term only when it names a real thing in the game world, and give the reason.

Only the user switches a rule off. A writer or an editor never adds anything to `off`. The report of every run shows the allowed terms and the rules that are off.
