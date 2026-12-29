| Package (0.21.0) | wasm raw KB | wasm gzip KB | JS raw KB | JS gzip KB |
|---|---|---|---|---|
| rapier3d | 3009.9 | 1148.1 | 719.3 | 99.5 |
| rapier3d-simd | 3215.1 | 1124.2 | 719.3 | 99.5 |
| rapier3d-deterministic | 3033.1 | 1151.9 | 719.3 | 99.5 |
| rapier3d-compat | inlined in JS | | 4238.6 | 1605.6 |
| rapier3d-simd-compat | inlined in JS | | 4512.2 | 1604.1 |
| rapier3d-deterministic-compat | inlined in JS | | 4269.5 | 1612.2 |
| game AS module today | 44.4 | 17.6 | | |

| Vite 5 production build, no plugins | Builds | JS raw KB | JS gzip KB |
|---|---|---|---|
| rapier3d | **no** | | |
| rapier3d-simd | **no** | | |
| rapier3d-deterministic | **no** | | |
| rapier3d-compat | yes | 4232.9 | 1604.7 |
| rapier3d-simd-compat | yes | 4506.5 | 1603.1 |
| rapier3d-deterministic-compat | yes | 4263.9 | 1611.2 |

| Init in Node (median of 7 processes) | ms |
|---|---|
| game AS module | 2.9 |
| rapier3d-compat | 71.6 |
| rapier3d-simd-compat | 71 |
| rapier3d-deterministic-compat | 68.6 |

| Rapier added to today's build | Budget bucket | Now KB | With Rapier KB | Budget KB | % |
|---|---|---|---|---|---|
| compat, left to the node_modules chunk rule | vendor | 1100.5 | 5333.4 | 1500.0 | 355.6 |
| compat, in its own lazy chunk | total | 14967.9 | 19200.8 | 20480.0 | 93.8 |
| compat in app | app | 838.7 | 5071.7 | 850.0 | 596.7 |
| plain package (.wasm file) | wasm | 44.4 | 3054.3 | 600.0 | 509.1 |
