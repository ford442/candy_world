| Run | median ms (range of 3) | p95 ms | JS bytes/step | GCs | Two runs identical | State hash |
|---|---|---|---|---|---|---|
| current-controller · 3000 | 0.015 (0.015–0.026) | 0.025 | 1042 | 0 | yes | `3eaf13d999a5ff9c` |
| current-full-step · 3000 | 0.017 (0.017–0.017) | 0.028 | 1824 | 0 | yes | `02a58a9f20360703` |
| rapier · compat · 3000 | 0.056 (0.056–0.070) | 0.147 | 1585 | 0 | yes | `a3acc6e30d432ce5` |
| rapier · simd · 3000 | 0.061 (0.061–0.061) | 0.157 | 1585 | 0 | yes | `a3acc6e30d432ce5` |
| rapier · deterministic · 3000 | 0.071 (0.070–0.072) | 0.181 | 1585 | 0 | yes | `a3acc6e30d432ce5` |
| rapier-step · 3000 | 0.062 (0.061–0.062) | 0.155 | 4465 | 0 | yes | `a3acc6e30d432ce5` |
