# Landscapes

The engraved landscapes of the setup, the welcome and the quiet state with the look `deck` (`cardDeck`).
Each picture is an AVIF file, with a WebP file as the second choice. The ground is transparent.

| Files | Use |
|---|---|
| `night-<pose>`, `day-<pose>` | The picture of a setup card, 816 x 800 px, at most 130 KB (`SetupLandscape`). `empty` is the land with no badger. |
| `welcome`, `welcome-phone` | `/onboarding` in a wide window and on a phone (`WelcomeLandscape`), at most 450 KB |
| `welcome-empty`, `welcome-empty-phone` | The same land with no badger, behind a step that an edition puts before the welcome |
| `quiet-dark`, `quiet-light` | The deck with no card left, for each theme (`DeckQuiet`) |

`landscapeOf` (`web/src/lib/console/onboarding/landscape.ts`) gives the name of a card's picture.
