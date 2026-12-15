# Rainbow optics

The rainbow is placed by geometric optics, not drawn as an arc mesh. Each sky
pixel looks up how much sunlight a field of raindrops scatters toward the eye
at that pixel's angle from the antisolar point. The primary bow, the secondary
bow, Alexander's dark band and the colour order all come out of that one
lookup, and the bow follows the sun through the day without anything having to
move it.

| File                                                          | Role                                                                                                                                                                      |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/foliage/rainbow-optics.ts`                               | The model. Pure TypeScript with no three.js, so it runs in Node tests: dispersion, ray geometry, Fresnel, colour, the angular lookup table, and the visibility conditions |
| `src/foliage/rainbow.ts`                                      | The sky dome: the TSL material, the half-float table texture, and `updateRainbowSky()` (the per-frame drive)                                                              |
| `src/core/game-loop-visuals.ts`                               | Calls `updateRainbowSky()` with the rendered sun vector and the weather                                                                                                   |
| `src/systems/weather/weather-effects.ts`                      | Creates the dome and counts down the post-storm clearing window (`rainbowTimer`)                                                                                          |
| `tests/rainbow-optics.test.ts`, `tests/rainbow-wgsl.test.mjs` | `npm run test:rainbow` (part of `test:fast`)                                                                                                                              |

## Angles

A ray that strikes a spherical drop with impact parameter `b = sin i` refracts
to angle `r` (`sin i = n sin r`), reflects `k` times inside the drop, and
leaves turned through

```
D(b) = 2(i − r) + k(π − 2r)
```

The observer looks back along the exit ray, so that ray appears `θ = |π − D|`
from the **antisolar point** (the direction straight away from the sun). `D` is
stationary where `cos² i = (n² − 1) / (k² + 2k)`. Rays bunch up there (a
caustic), and that bunching is the bright bow:

|           | k   | θ for red (700 nm) | θ for violet (400 nm) | Colour order               |
| --------- | --- | ------------------ | --------------------- | -------------------------- |
| Primary   | 1   | 42.5°              | 40.7°                 | red outside, violet inside |
| Secondary | 2   | 50.1°              | 53.4°                 | violet outside, red inside |

All primary rays land inside the primary's angle, and all secondary rays land
outside the secondary's. Between the two bows (about 42.5° to 50°) no
once- or twice-reflected light arrives at all. That gap is **Alexander's dark
band**. Inside the primary the sky is lit by the primary's non-stationary rays,
so it looks brighter than outside.

## Dispersion

Water's refractive index uses a two-term Cauchy fit:

```
n(λ) = 1.324 + 3000 nm² / λ²
```

That gives n = 1.3423 at 404.7 nm, 1.3326 at 589 nm and 1.3310 at 656.3 nm.
The measured values are 1.3428, 1.3330 and 1.3311, so the fit is within 0.0006
across the visible range. That is what spreads the primary over about 1.8° and
the secondary over about 3.3°.

## The scattering table

`buildRainbowLut()` computes the light scattered as a function of θ, in linear
sRGB, from 0° to 90° at 0.05° steps (1801 texels):

1. **Rays.** For each of 36 wavelengths (380 to 730 nm) and each order k = 1, 2,
   it traces 3000 impact parameters across the drop. Each ray carries its share
   of the incoming beam (`b db`) times its Fresnel throughput (unpolarised:
   entry, k internal reflections, exit). The ray is binned at its θ, and each
   bin is then divided by `sin θ` to turn flux into radiance. `sin θ` is
   floored at 2° so the geometric spike at the antisolar point stays finite.
   The Fresnel factors are what make the secondary dimmer: its peak comes out
   at about 0.14 of the primary's.
2. **Spectrum.** Each wavelength is weighted by a 5778 K black body and the
   CIE 1931 2° matching functions (the Wyman, Sloan and Shirley 2013 analytic
   fit), then summed into XYZ.
3. **Softening.** The XYZ profile is convolved with the sun's disc (angular
   radius 0.2665°, projected as a semicircle) and a 0.25° Gaussian for the
   spread of drop sizes. This is the only blur, and it is why the bow's edges
   are soft rather than knife-sharp.
4. **Colour.** XYZ is converted to linear sRGB (D65) and white balanced so the
   full spectrum maps to neutral. That keeps the inner sky white, where every
   wavelength overlaps. Spectral colours that fall outside sRGB are
   desaturated toward their own luminance rather than clipped.
5. **Normalise.** The table is scaled so the primary peaks at luminance 1.

Building the table takes about 20 ms. `ensureRainbowLut()` does it the first
time a bow is needed, so sessions that never see one never pay for it.

## The sky material

The dome is a sphere of radius 900 at the origin, just inside the sky sphere
(radius 1000), so it is in front of the sky from anywhere in the world. It is
not a term in the sky's own `colorNode` because the sky sphere sits beyond the
fog's far distance and is fogged to the fog colour. Raindrops are in front of
that haze anyway. The fragment shader computes:

```
viewDir  = normalize(positionWorld − cameraPosition)
θ        = acos(dot(viewDir, −sunDir))          // degrees
color    = table(θ) · brightness · strength · aboveHorizon
alpha    = strength · extinction · aboveHorizon
result   = color + background · (1 − alpha)     // CustomBlending One / OneMinusSrcAlpha
```

The `alpha` term is the drop field blocking some of the light from behind it.
Wherever the drops scatter light back (inside the primary, at both bows, and
outside the secondary) the added colour outweighs that loss. In the dark band
nothing is added, so the band ends up darker than the sky on either side of it.
`aboveHorizon` fades the bow out over the last few degrees below the horizon,
so it never draws into the void past the world's edge (terrain covers the rest).

| Uniform              | Default        | Meaning                                                                              |
| -------------------- | -------------- | ------------------------------------------------------------------------------------ |
| `uRainbowSunDir`     | from the cycle | unit vector toward the sun, the same `_scratchSunVector` the sun glow and lights use |
| `uRainbowIntensity`  | 0              | `rainbowStrength()` for this frame                                                   |
| `uRainbowBrightness` | 0.9            | scene-linear radiance of the primary peak at full strength                           |
| `uRainbowExtinction` | 0.2            | share of background light the drops block at full strength                           |

The table is a half-float texture (r32float cannot be filtered on WebGPU, and
1801 texels fits WebGL2's 2048 minimum), so the WebGL2 fallback draws the same
bow. When the strength is effectively zero the dome is hidden (`visible =
false`) and costs nothing.

### Placement through the day

The geometry handles placement by itself. The antisolar point sits as far below
the horizon as the sun is above it, so the top of the primary stands
`42° − sun elevation` above the horizon. A low sun gives a tall, near-half-circle
bow. Above about 42° of sun elevation the primary is entirely below the horizon,
and only the secondary and the sky inside the primary can still show.
`tests/rainbow-optics.test.ts` walks the day cycle and checks the brightest
point overhead the antisolar point against that formula.

## When a bow forms

`rainbowStrength()` multiplies four factors:

- **Sun's disc above the horizon.** A smoothstep across the disc's angular
  diameter, so the bow is 0 once the sun has fully set and stays 0 all night.
  Moonbows are not modelled.
- **Air mass.** Direct sunlight crosses `airMass(e)` atmospheres (Kasten and
  Young 1989) with a broadband optical depth of 0.1, so the bow fades as the
  sun nears the horizon: 0.02 at 0°, 0.36 at 5°, 0.57 at 10°.
- **Cloud cover.** Direct sunlight survives broken cloud but not an overcast
  deck: `1 − smoothstep(0.4, 0.95, cover)`.
- **Drops.** `1 − exp(−3 · density)`. The drop field's optical depth
  saturates, so heavier rain stops making the bow any brighter.

`rainbowConditionsFromWeather()` maps the game's weather onto those inputs:

| Weather               | Cloud cover             | Drops         | Result                                                |
| --------------------- | ----------------------- | ------------- | ----------------------------------------------------- |
| `rain`                | 0.3 + 0.45 · intensity  | intensity     | a sunny shower: visible, dimmer in heavy rain         |
| `storm`               | 0.85 + 0.15 · intensity | intensity     | overcast: strongly attenuated, gone at full intensity |
| `clear` after a storm | 0.15                    | clearing mist | the classic clearing-storm rainbow                    |
| `clear`               | 0.15                    | 0             | no drops, no bow                                      |

The clearing mist is a 45 s window that starts when a storm ends
(`CLEARING_MIST_SECONDS`), fading in over 5 s and out over the last 5 s
(`clearingMistEnvelope()`).

## Not modelled (yet)

- **Supernumerary bows.** These are the faint pastel fringes just inside the
  primary that small drops produce. They are wave interference (Airy theory)
  and outside geometric optics. They could be added as extra faint lobes inside
  each wavelength's caustic, with a spacing that depends on drop size.
- **Reddened low-sun bows.** Near the horizon the sun's light is red, and real
  bows go red with it. Air mass here only dims the bow; it does not shift its
  colour.
- **Higher orders.** Tertiary and quaternary bows sit around the sun, at about
  40° and 45° from it, and are far too faint to see in practice.
- **Polarisation.** The bow is strongly tangentially polarised, which matters
  only for a polarising-filter photo mode.

## Tuning

The physics fixes where the bow sits and its colours. How loud it is against
the candy palette is an art call, set by `uRainbowBrightness` and
`uRainbowExtinction`. Against a pale pastel sky a physically sized bow reads as
soft, which is also true in reality: real bows stand out against dark rain
clouds. Raise the extinction to darken the curtain and make the bow pop.
Changing the geometry (`DROP_SIZE_BLUR_DEG`, `SUN_ANGULAR_RADIUS_DEG`) moves the
numbers the tests pin, so update the tests together with it.
