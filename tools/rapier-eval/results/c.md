| Run | median ms (range of 3) | p95 ms | JS bytes/step | GCs | Two runs identical | State hash |
|---|---|---|---|---|---|---|
| as · 64 bodies · 180 | 0.125 (0.124–0.130) | 0.202 | 60 | 0 | yes | `7773ccbb1d2dfead` |
| rapier · compat · 64 bodies · 180 | 0.281 (0.268–0.388) | 0.504 | 47849 | 0 | yes | `ac88ef90f66829f7` |
| rapier · simd · 64 bodies · 180 | 0.167 (0.167–0.174) | 0.251 | 46224 | 0 | yes | `deb0ad7426eda079` |
| rapier · deterministic · 64 bodies · 180 | 0.452 (0.281–0.495) | 0.584 | 47830 | 0 | yes | `ac88ef90f66829f7` |
| rapier-norot · 64 bodies · 180 | 0.038 (0.028–0.049) | 0.245 | 46551 | 0 | yes | `2e4ed6fd273f512c` |
| as200 · 200 bodies · 180 | 0.685 (0.683–0.687) | 0.822 | 60 | 0 | yes | `b1122dfa50c78337` |
| rapier · compat · 200 bodies · 180 | 0.750 (0.724–0.757) | 1.499 | 122532 | 0 | yes | `c690b048459aae0e` |
| rapier · simd · 200 bodies · 180 | 0.464 (0.453–0.779) | 0.697 | 122733 | 0 | yes | `c0b9535b93ad6ec0` |
| rapier · deterministic · 200 bodies · 180 | 0.771 (0.767–0.803) | 1.015 | 122969 | 0 | yes | `c690b048459aae0e` |
| rapier-norot · 200 bodies · 180 | 0.075 (0.071–0.082) | 0.435 | 128923 | 0 | yes | `e4c659aaaec55779` |
| rapier-bare · 200 bodies · 180 | 0.696 (0.668–0.697) | 1.285 | -1629 | 0 | yes | `c690b048459aae0e` |
| as · 64 bodies · 600 | 0.087 (0.087–0.088) | 0.183 | 22 | 0 | yes | `55a1b85d3e16ea41` |
| rapier · compat · 64 bodies · 600 | 0.216 (0.211–0.216) | 0.315 | 40042 | 0 | yes | `8b9779d733770833` |
| rapier · simd · 64 bodies · 600 | 0.185 (0.133–0.190) | 0.320 | 40042 | 0 | yes | `1878c1c72106896a` |
| rapier · deterministic · 64 bodies · 600 | 0.226 (0.223–0.229) | 0.334 | 40042 | 0 | yes | `8b9779d733770833` |
| rapier-norot · 64 bodies · 600 | 0.015 (0.015–0.015) | 0.132 | 47348 | 0 | yes | `90236959e5e691f3` |
| as200 · 200 bodies · 600 | 0.609 (0.597–0.815) | 0.869 | 22 | 0 | yes | `ee1d50fc42ec4556` |
| rapier · compat · 200 bodies · 600 | 0.610 (0.608–0.612) | 0.797 | 122160 | 0 | yes | `fa7bfb18dc4b2954` |
| rapier · simd · 200 bodies · 600 | 0.340 (0.337–0.340) | 0.554 | 122123 | 0 | yes | `27639c9aceefd896` |
| rapier · deterministic · 200 bodies · 600 | 0.651 (0.646–0.653) | 0.870 | 122262 | 0 | yes | `fa7bfb18dc4b2954` |
| rapier-norot · 200 bodies · 600 | 0.035 (0.034–0.037) | 0.359 | 121707 | 0 | yes | `d91e5b4686666cf5` |
| rapier-bare · 200 bodies · 600 | 0.557 (0.555–0.558) | 0.722 | 770 | 0 | yes | `fa7bfb18dc4b2954` |
