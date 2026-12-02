# Living Score

Living Score is the system that triggers world events precisely in sync with the musical tracker row data from libopenmpt. Unlike continuous audio reactivity (which drives shaders directly via \`music-reactivity.ts\`), Living Score fires one-shot deterministic events on specific pattern rows.

## Architecture

The system avoids the overhead of traversing or querying the full visual matrix. Instead, edge-detection is performed in the `AudioWorklet` communication loop (\`src/audio/audio-system-playback.ts\`).

When the Audio System processes a visual update, it checks if \`(patternIndex, row)\` has advanced. If it has, it invokes \`onRowEdge\`, passing the \`order\`, \`row\`, and the current sticky \`channelData\`.

\`updateLivingScore\` (in \`src/systems/living-score.ts\`) processes this edge once per frame.

## Cues

Cues are defined in \`assets/score-cues.json\`. At runtime, they are loaded into pre-allocated struct arrays (SoA layout) to avoid object allocation during the hot \`update\` loop.

| id                      | biome              | channel | match (instrument / note / rowMod) | event                                       |
| ----------------------- | ------------------ | ------- | ---------------------------------- | ------------------------------------------- |
| \`market.lantern_fill\` | \`night_market\`   | 3       | instrument 12, rowMod 16           | \`lanternPhrase\`                           |
| \`grove.geyser\`        | \`arpeggio_grove\` | 1       | note \`C-5\`                       | \`geyserBurst\`                             |
| \`cave.shimmer\`        | \`sugar_caves\`    | 2       | rowMod 8                           | \`cavePulse\`                               |
| \`island.glow\`         | \`lake_island\`    | 0       | rowMod 8                           | \`islandGlow\` (needs \`island_scholar\`)   |
| \`island.geyser\`       | \`lake_island\`    | 1       | rowMod 16                          | \`geyserBurst\` (needs \`island_scholar\`)  |
| \`island.fauna\`        | \`lake_island\`    | 2       | rowMod 32                          | \`faunaImpulse\` (needs \`island_scholar\`) |

A cue may set \`"unlock": "<id>"\`; it only fires once that unlock is earned (see \`docs/PROGRESSION.md\`).

### Garden cues (`gardenStep`)

A cue with `"gardenStep": N` is addressed to the Music Garden (`docs/MUSIC_GARDEN.md`) instead of a tracker row. It
fires when a **planted note is heard** on the N-th sixteenth of the garden's bar (0..15) while the player stands in
the cue's `biome`, so the world answers what you planted, and only on steps that actually have a note.

```json
{
    "id": "garden.market_lanterns",
    "biome": "night_market",
    "gardenStep": 4,
    "event": "lanternPhrase"
}
```

- The fields are the tracker cue's: `id`, `biome`, `event`, `unlock`. `gardenStep` replaces `channel` / `instrument` /
  `note` / `rowMod`, which a garden cue does not carry. A tracker row never fires a garden cue, and a garden step
  never fires a tracker cue.
- `biome` is a real gate here (a tracker cue's is documentation: the module decides). It is what
  `getBiomeAtPosition` reports at the player: `global` (the meadow between regions), `sky_islands`,
  `sugar_caves` or `night_market`. `arpeggio_grove` and `lake_island` are never reported, so a garden cue there
  would never fire.
- It fires through the same `fireScoreEvent` as a tracker cue: the same events, the same day/night gates (the lanterns
  need the market's hours, the glow needs night) and the same `unlock` rule. `fireScoreCue(id)` works on it too, so a
  music stone row can be bound to one.
- To fire on several steps, list several cues. A bad `gardenStep` (not an integer 0..15) is skipped with a warning.
- The step is the one the garden heard: in `generative` mode the soundtrack's grid, otherwise the garden's own clock
  (`docs/MUSIC_GARDEN.md`, Timing). The cue lands with the sound, not when the note was queued.
- Wiring: `GardenConductor` (`onStepHeard`) -> `audio/garden/index.ts` (`heardStep`) -> `fireGardenStepCues(step, biome)`
  in `systems/living-score.ts`.

| id                       | biome          | gardenStep | event                                    |
| ------------------------ | -------------- | ---------- | ---------------------------------------- |
| `garden.meadow_glow`     | `global`       | 0          | `islandGlow`                             |
| `garden.market_lanterns` | `night_market` | 4          | `lanternPhrase`                          |
| `garden.cave_shimmer`    | `sugar_caves`  | 8          | `cavePulse`                              |
| `garden.sky_geyser`      | `sky_islands`  | 0          | `geyserBurst`                            |
| `garden.meadow_fauna`    | `global`       | 12         | `faunaImpulse` (needs `resonance_tuner`) |

Tests: `npm run test:garden-cues` (in `test:fast`).

## Target Systems

- **Night Market Lanterns**: \`lanternPhrase\` bumps the \`night_market\` shimmer uniform if it's night time (\`nightGate\`).
- **Arpeggio Grove Geysers**: \`geyserBurst\` triggers \`.triggerErupt()\` on the \`kickDrumGeyserBatcher\`.
- **Sugar Caves Shimmer**: \`cavePulse\` sets an envelope that decays locally in \`updateLivingScore\` to prevent conflicts with other bindings.
- **Fauna Impulse**: \`faunaImpulse\` calls \`.applyScoreImpulse()\` on the \`FaunaSystem\` to shove nearby dynamic bodies vertically.
- **Weather Bump**: \`weatherBump\` slightly increments the current weather intensity via \`getWeatherSystem()\`.

## Debugging

Enable the Living Score debug overlay by appending \`?debugScore=1\` to the URL. It displays:

- Current Order
- Current Row
- The last 8 fired cues.
