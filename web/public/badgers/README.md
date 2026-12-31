# Honey-badger cameo assets

🧑‍💻 🧡 🦡

Assets:

- `searching.png`
- `tangled.png`
- `sleeping.png`
- `construction.png`
- `celebration.png`
- `waving.png`

Each file must be a transparent PNG exactly 1024px tall, with proportional
pose-specific width. Use an engraved honey-badger illustration and a cream rim-light composed for dark backgrounds. 

Missing or failed assets automatically fall back to the Ratel badger silhouette; no code change is needed.

## Small versions

`<pose>-small.webp` is the same picture for a card (`components/console/badgers/BadgerStrip.tsx`):
trimmed to the badger, at most 400 px on its longest side and under 60 KB. When a pose changes,
make its small version again and set its size in `BadgerStrip.tsx`.
