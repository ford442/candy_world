# Rainbow optics

The rainbow is placed by geometric optics, not drawn as an arc mesh. Each sky
pixel looks up how much sunlight a field of raindrops scatters toward the eye
at that pixel's angle from the antisolar point. The primary bow, the secondary
bow, Alexander's dark band and the colour order all come out of that one
lookup, and the bow follows the sun through the day without anything having to
move it.

| File                                                                                         | Role                                                                                                                                                                        |
| -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/foliage/rainbow-optics.ts`                                                              | The model. Pure TypeScript with no three.js, so it runs in Node tests: dispersion, ray geometry, Fresnel, colour, the angular lookup table, and the visibility conditions   |
| `src/foliage/rainbow-candy.ts`                                                               | The candy grade: the pastel palette, softening and colour gain of the table, and the per-frame mood (weather), low-sun tint and rain-curtain patchiness. Also renderer-free |
| `src/foliage/rainbow.ts`                                                                     | The sky dome: the TSL material, the half-float table texture, and `updateRainbowSky()` (the per-frame drive); the cloud helpers `rainbowCloudGlow()` and `candyIris()`      |
| `src/foliage/cloud-batcher.ts`                                                               | The cloud material: its Fresnel sheen and the bow's light on clouds at its angle                                                                                            |
| `src/core/game-loop-visuals.ts`                                                              | Calls `updateRainbowSky()` with the rendered sun vector, the weather and its cloud density                                                                                  |
| `src/systems/weather/weather-effects.ts`                                                     | Creates the dome and counts down the post-storm clearing window (`rainbowTimer`)                                                                                            |
| `tests/rainbow-optics.test.ts`, `tests/rainbow-candy.test.ts`, `tests/rainbow-wgsl.test.mjs` | `npm run test:rainbow` (part of `test:fast`)                                                                                                                                |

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

Building a table takes 20 to 50 ms. `ensureRainbowLut()` builds the candy
table (below) the first time a bow is needed, so sessions that never see one
never pay for it; the physical table is built only once `uRainbowCandy` drops
below 1.

## The sky material

The dome is a sphere of radius 900 at the origin, just inside the sky sphere
(radius 1000), so it is in front of the sky from anywhere in the world. It is
not a term in the sky's own `colorNode` because the sky sphere sits beyond the
fog's far distance and is fogged to the fog colour. Raindrops are in front of
that haze anyway. The fragment shader computes:

```
viewDir  = normalize(positionWorld − cameraPosition)
θ        = acos(dot(viewDir, −sunDir))                     // degrees
bow      = mix(physical(θ), candy(θ), candy) graded by vividness, × tint
strength = intensity · aboveHorizon · curtain
light    = bow · brightness · glow · music · strength · horizonHaze
blocked  = strength · extinction
color    = light + veilColor · blocked · veil
alpha    = min(1, blocked + luminance(light) · screen)
result   = color + background · (1 − alpha)                // CustomBlending One / OneMinusSrcAlpha
```

`blocked` is the drop field blocking some of the light from behind it.
Wherever the drops scatter light back (inside the primary, at both bows, and
outside the secondary) the added colour outweighs that loss. In the dark band
nothing is added, so the band ends up darker than the sky on either side of it;
the veil tints that darkening toward a dusky lavender, so it reads like the
fog rather than a grey void. The `screen` term lets a bright bow replace part
of the sky behind it rather than only add to it, so on a pale pastel sky its
colours survive instead of washing out to white.

`aboveHorizon` fades the bow out over the last few degrees below the horizon,
so it never draws into the void past the world's edge (terrain covers the rest).
`horizonHaze` dims the bow's feet to 55% over the lowest ~11°: they are seen
through the most air. `curtain` is slowly drifting, mostly vertical noise in
the view direction: light rain falls in shafts, so a thin drop field breaks the
arc into brighter and fainter stretches. It scales the blocking as well as the
light, since where there are no drops nothing is blocked either.

| Uniform              | Default        | Meaning                                                                              |
| -------------------- | -------------- | ------------------------------------------------------------------------------------ |
| `uRainbowSunDir`     | from the cycle | unit vector toward the sun, the same `_scratchSunVector` the sun glow and lights use |
| `uRainbowIntensity`  | 0              | `rainbowStrength()` for this frame                                                   |
| `uRainbowBrightness` | 0.9            | scene-linear radiance of the primary peak at full strength                           |
| `uRainbowExtinction` | 0.2            | share of background light the drops block at full strength                           |
| `uRainbowCandy`      | 1              | 0 = the physical table, 1 = the candy table (both place every band identically)      |
| `uRainbowVividness`  | 1              | saturation, from `rainbowMood()`                                                     |
| `uRainbowGlow`       | 1              | brightness multiplier, from `rainbowMood()`                                          |
| `uRainbowTint`       | (1, 1, 1)      | colour of the sunlight on the drops, from `lowSunTint()`                             |
| `uRainbowPatchiness` | 0              | how strongly the rain-shaft noise breaks the arc, from `curtainPatchiness()`         |
| `uRainbowScreen`     | 0.75           | share of the bow's own luminance that replaces the sky behind it                     |
| `uRainbowVeilColor`  | `#9a88c8`      | the dusky lavender the blocked light is tinted toward                                |
| `uRainbowVeil`       | 0.45           | strength of that tint                                                                |
| `uRainbowMusic`      | 1              | music breathing, 0 to turn it off                                                    |
| `uRainbowCloudGlow`  | 0.35           | how much the bow lights the clouds at its angle                                      |
| `uRainbowCloudSheen` | 0.4            | how much a visible bow adds to the clouds' Fresnel sheen                             |

The tables are a two-row half-float texture, candy in row 0 and physical in
row 1 (r32float cannot be filtered on WebGPU, and 1801 texels fits WebGL2's
2048 minimum), so the WebGL2 fallback draws the same bow. When the strength is effectively zero the dome is hidden (`visible =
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

The cover is then scaled by `WeatherSystem.cloudDensity`, the share of the
cloud deck still standing (1 unless the player has been shooting clouds; it
regrows over time). A storm under a deck shot down to 0.3 has cover 0.3, so the
sun reaches its rain and a bow can form. Shooting clouds also thins the rain
itself (`cloudDensity` scales the weather's target intensity), so the bow it
opens up is a dimmer one.

The clearing mist is a 45 s window that starts when a storm ends
(`CLEARING_MIST_SECONDS`), fading in over 5 s and out over the last 5 s
(`clearingMistEnvelope()`).

## The candy grade

The optics decide where every wavelength lands. `rainbow-candy.ts` decides what
colour each one is drawn in and how the bow's mood follows the weather. None of
it moves a band: the palette keeps each wavelength's angle and luminous weight,
the softening is a symmetric blur, and every per-frame value scales brightness
or saturation, never θ. `tests/rainbow-candy.test.ts` checks each candy peak
against the physical one.

### The table

`buildCandyRainbowLut()` traces the same rays as the physical table, with three
changes:

1. **Palette.** Each wavelength carries a colour from `CANDY_RAINBOW_STOPS`
   instead of its CIE colour: lavender (452 nm), periwinkle (488), mint (524),
   lemon gold (560), peach (588) and candy pink (615 and longer). Its CIE Y is
   kept as its weight, so the luminance profile stays within 1% of the physical
   one (`buildRainbowLut({ palette })` does this). The order stays physical:
   pink outside the primary, lavender inside, reversed in the secondary.
2. **Softening.** An extra Gaussian of `CANDY_SOFTEN_DEG` (0.25°) on the
   primary and `CANDY_SECONDARY_SOFTEN_DEG` (0.6°) on the secondary, added in
   quadrature to the drop-size blur, so the bands melt into each other like a
   glaze and the secondary reads as a hazier echo. The peaks stay within 0.5°
   of the physical ones.
3. **Colour gain.** Every primary ray lands inside its own caustic, so at any
   angle the bow is that angle's peak colour sitting on the white tails of the
   other wavelengths. Overlapping candy colours wash out even faster than
   spectral ones, so the table pushes each texel's colour away from its own
   grey (luminance unchanged): `CANDY_CHROMA` (7) across the primary,
   `CANDY_SECONDARY_CHROMA` (5) across the secondary, and no gain in the white
   sky well inside the primary or far outside the secondary, where it would
   only magnify the table's sampling noise (`candyChromaGain()`). The hue
   direction comes from the optics, so the order cannot change. Colours that
   leave the gamut are pulled back toward their grey.

### Per frame

`updateRainbowSky()` sets these only while a bow is visible:

- **Mood** (`rainbowMood()`). Drop size sets how vivid a bow is: drizzle has
  small drops, whose diffraction widens and pales the bow toward a white
  fogbow, while a shower or the big drops left by a storm give a saturated
  one. Vividness is 0.5 + 0.45 · intensity in rain and 0.8 in a storm, and
  rises to 1 with the clearing mist after a storm, which also adds up to 20%
  glow: the washed-clean sky behind a departing storm is where a bow looks
  brightest.
- **Low sun** (`lowSunTint()`). Sunlight near the horizon crosses more air,
  which scatters blue out of the beam (Rayleigh optical depths 0.048, 0.094 and
  0.209 for red, green and blue). The tint is that extra loss relative to a sun
  at the zenith, normalised to luminance 1 (the broadband loss is already in
  `rainbowStrength()`), with `CANDY_SUNSET_WARMTH` (0.6) of it kept so a sunset
  bow goes gold and peach rather than deep red.
- **Curtains** (`curtainPatchiness()`). 0.15 + 0.55 · (1 − drops): drizzle
  breaks the arc into shafts, a full curtain fills it.
- **Music.** The shader scales the bow's light by
  `1 + (0.1 · uAudioHigh + 0.04 · uAudioLow) · uRainbowMusic`, both clamped to
  [0, 1]. Brightness only: the bow breathes with the music but never leaves
  its angle or changes its colour order.

### Clouds

The clouds share the bow's colours and conditions, with no CPU coupling:

- **Sheen.** Their Fresnel iridescence (`candyIris()`) samples a small cyclic
  strip of the same palette, so it is drawn in the bow's pinks, mints and
  lavenders. The music drives it (`uCloudRainbowIntensity`), and a visible bow
  adds `uRainbowIntensity · uRainbowCloudSheen` to it.
- **The bow on clouds** (`rainbowCloudGlow()`). Each cloud fragment finds its
  own angle from the antisolar point and samples the same table, so a cloud
  bank the bow crosses is glazed with the bow's colour there. Cloud droplets
  are about a hundred times smaller than raindrops, so diffraction turns their
  bow into a broad, nearly white fogbow at much the same angle: the colour is
  taken at half the bow's vividness and is strongest at the clouds' thin,
  grazing edges (`0.4 + 0.6 · fresnel`). Both terms are dimmed with the clouds'
  storm darkness, like their other emissive light.

## Not modelled (yet)

- **Supernumerary bows.** These are the faint pastel fringes just inside the
  primary that small drops produce. They are wave interference (Airy theory)
  and outside geometric optics. They could be added as extra faint lobes inside
  each wavelength's caustic, with a spacing that depends on drop size.
- **Reddened low-sun bows, fully.** `lowSunTint()` warms the bow with the sun's
  air mass, but keeps only 60% of the reddening (an art choice), uses three
  representative wavelengths rather than the spectrum, and ignores aerosols.
- **Higher orders.** Tertiary and quaternary bows sit around the sun, at about
  40° and 45° from it, and are far too faint to see in practice.
- **Polarisation.** The bow is strongly tangentially polarised, which matters
  only for a polarising-filter photo mode.

## Tuning

The physics fixes where the bow sits and the order of its colours. Everything
else is an art call. How loud it is against the sky: `uRainbowBrightness`,
`uRainbowExtinction` and `uRainbowScreen`. Against a pale pastel sky a
physically sized bow reads as soft, which is also true in reality: real bows
stand out against dark rain clouds. Raise the extinction to darken the curtain
and make the bow pop. Which colours it shows and how soft they are:
`CANDY_RAINBOW_STOPS`, `CANDY_CHROMA`, `CANDY_SECONDARY_CHROMA` and the two
softening widths, all in `rainbow-candy.ts`; set `uRainbowCandy` to 0 to compare
with the physical bow. Changing the geometry (`DROP_SIZE_BLUR_DEG`,
`SUN_ANGULAR_RADIUS_DEG`) or the softening moves the numbers the tests pin, so
update the tests together with it.
