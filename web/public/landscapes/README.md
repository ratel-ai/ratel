# Landscapes

The engraved landscapes of the setup and the quiet state with the look `deck` (`cardDeck`).
Each picture is an AVIF file, with a WebP file as the second choice. The ground is transparent.

| Files | Use |
|---|---|
| `night-<pose>`, `day-<pose>` | The picture of a setup card, 816 x 800 px, at most 130 KB (`SetupLandscape`). `empty` is the land with no badger. |
| `quiet-dark`, `quiet-light` | The deck with no card left, for each theme (`DeckQuiet`) |

`landscapeOf` (`web/src/lib/console/onboarding/landscape.ts`) gives the name of a card's picture.
