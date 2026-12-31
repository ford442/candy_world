| Run | median ms (range of 3) | p95 ms | JS bytes/step | GCs | Two runs identical | State hash |
|---|---|---|---|---|---|---|
| as · hinge · 600 | 0.076 (0.075–0.076) | 0.104 | 22 | 0 | yes | `f585e6ba6ad98398` |
| rapier · compat · hinge · 600 | 0.085 (0.085–0.086) | 0.130 | 23864 | 0 | yes | `99ff0e2329781685` |
| rapier · simd · hinge · 600 | 0.086 (0.084–0.128) | 0.134 | 23732 | 0 | yes | `4c7811b4374ccfc6` |
| rapier · deterministic · hinge · 600 | 0.094 (0.091–0.141) | 0.150 | 23859 | 0 | yes | `99ff0e2329781685` |
| rapier-mb · hinge · 600 | 1.041 (1.041–1.087) | 1.807 | 23316 | 0 | yes | `92fc99829011517d` |
| as · spring · 600 | 0.014 (0.014–0.014) | 0.018 | 22 | 0 | yes | `f6c3612e5f999eb8` |
| rapier · compat · spring · 600 | 0.052 (0.051–0.080) | 0.082 | 24138 | 0 | yes | `7691ec8d225c4ae2` |
| rapier · simd · spring · 600 | 0.053 (0.052–0.057) | 0.081 | 24028 | 0 | yes | `7691ec8d225c4ae2` |
| rapier · deterministic · spring · 600 | 0.055 (0.055–0.087) | 0.083 | 23940 | 0 | yes | `7691ec8d225c4ae2` |
| as · fixed · 600 | 0.0077 (0.0077–0.012) | 0.011 | 22 | 0 | yes | `c85fd69e87bf6b46` |
| rapier · compat · fixed · 600 | 0.050 (0.049–0.050) | 0.074 | 14207 | 0 | yes | `46e1c3f509a31e88` |
| rapier · simd · fixed · 600 | 0.048 (0.047–0.069) | 0.082 | 14212 | 0 | yes | `c46b586895e318d0` |
| rapier · deterministic · fixed · 600 | 0.052 (0.052–0.052) | 0.077 | 14202 | 0 | yes | `46e1c3f509a31e88` |
| rapier-mb · fixed · 600 | 0.013 (0.011–0.014) | 0.038 | 14138 | 0 | yes | `f4dbe13a7f95672c` |
