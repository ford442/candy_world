| Run | median ms (range of 3) | p95 ms | JS bytes/step | GCs | Two runs identical | State hash |
|---|---|---|---|---|---|---|
| as-collide · map · 3000 | 0.0002 (0.0002–0.0002) | 0.0003 | 1 | 0 | yes | `b0e407fcab4077a5` |
| rapier-collide · map · 3000 | 0.0010 (0.0010–0.0010) | 0.0021 | 706 | 0 | yes | `b0e407fcab4077a5` |
| as-mix · map · 3000 | 0.015 (0.015–0.015) | 0.021 | 17 | 0 | yes | `5704a56feb73d9e9` |
| rapier-mix · map · 3000 | 0.015 (0.015–0.015) | 0.023 | 10492 | 0 | yes | `81801aa84ac3524f` |
| as-collide · cap · 3000 | 0.0014 (0.0014–0.0014) | 0.0018 | 1 | 0 | yes | `acfb1fd319823fb7` |
| rapier-collide · cap · 3000 | 0.0024 (0.0018–0.0024) | 0.0047 | 789 | 0 | yes | `802081bb042275fb` |
| as-mix · cap · 3000 | 0.016 (0.016–0.016) | 0.023 | 17 | 0 | yes | `3e4a4c19dc39e78b` |
| rapier-mix · cap · 3000 | 0.022 (0.022–0.022) | 0.037 | 10611 | 0 | yes | `97f5166fa766dc30` |
