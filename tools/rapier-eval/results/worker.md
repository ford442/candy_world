| Where | Simulation | In-thread median ms | Worker round trip median ms | p95 ms | State bytes per step |
|---|---|---|---|---|---|
| Node worker_threads | Rapier, 200 bodies + character | 0.077 | 0.212 | 0.489 | 5612 |
| Node worker_threads | AS, 64 bodies | 0.053 | 0.075 | 0.110 | 4096 |
| Chromium 159.0.8154.112 Web Worker | Rapier, 200 bodies + character | | 0.235 | 0.815 | 5612 |
| Chromium 159.0.8154.112 Web Worker | AS, 64 bodies | | 0.085 | 0.130 | 4096 |

crossOriginIsolated in the browser: true. Page errors: 0.
Worker state identical to in-thread after 720 steps: Rapier true, AS true.
