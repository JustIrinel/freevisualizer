# 3D model credits

Models shipped with FreeVisualizer in `public/models/`. They keep their own licences.

| File | Used for | Model | Author | Licence | Source |
|---|---|---|---|---|---|
| `panther-60.glb` | BeamZ Panther 60 (built-in model preset) | Moving Head Beam (high Poly) | [Lord Henry](https://sketchfab.com/lordhenry) | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | <https://sketchfab.com/3d-models/ce283a1277bb4e98bd29b157075e003f> |
| `guests.bin` | Animated wedding guests (Medie / Înaltă / Clip) | Universal Animation Library 1 + 2 (male mannequin, `Mannequin_F`, clips Dance / Idle / Talking / Fold arms / Phone / Sitting) | [Quaternius](https://quaternius.com) | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | <https://quaternius.com/packs/universalanimationlibrary.html>, <https://quaternius.com/packs/universalanimationlibrary2.html> |
| `people.bin`, `people.webp` | Realistic guests, the bride and groom, the DJ (Medie / Înaltă / Clip) | Microsoft Rocketbox avatars: Business_Male_01–06, Business_Female_01–04, Female_Party_01–02, Female_Adult_11 | Microsoft | [MIT](https://github.com/microsoft/Microsoft-Rocketbox/blob/master/LICENSE) — Copyright (c) 2020 Microsoft | <https://github.com/microsoft/Microsoft-Rocketbox> |

Changes: optimised with glTF-Transform (meshopt compression, quantization, WebP texture),
as published in the open-source *stage-console* project; FreeVisualizer scales it to the
real Panther 60 height (290 mm), darkens the housing to black and moves its Support / Head
parts with pan / tilt. It is not an official BeamZ model.

The other fixtures (Chauvet Intimidator Spot LED 250, UKing ZQ01104, the 7-head vintage
retro, ADJ Entour Faze and all generic fixtures) are drawn in code (`public/js/fixture-parts.js`).

`guests.bin` is baked by `tools/bake-guests.mjs` from `UAL1_Standard.glb`, `UAL2_Standard.glb`
and `Mannequin_F.glb` (taken unchanged from the CC0 mirror in `series-ai/jam-ready-assets`):
meshes merged and simplified, clothes painted from the bone weights (suits, shirts, ties,
dresses, hair) plus skirts and hair added, clips sampled into bone matrices; three of the
dances are the original *Dance_Loop* with new arm movements layered on top.

`people.bin` and `people.webp` are baked by `tools/bake-people.mjs` (with `tools/people-atlas.py`)
from the Rocketbox FBX avatars and their textures: rescaled and re-skinned onto the mannequin
skeleton of `guests.bin` (so they play the same clips), simplified, with a lighter twin per
avatar, long skirts and the bride's gown added, and the garments marked in the texture so the
app can recolour them per guest. The MIT licence text of the Rocketbox avatars:

> Copyright (c) 2020 Microsoft
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software
> and associated documentation files (the "Software"), to deal in the Software without
> restriction, including without limitation the rights to use, copy, modify, merge, publish,
> distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the
> Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or
> substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING
> BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
> NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
> DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

`tools/vendor/three/` holds the three.js r170 FBX loader and its helpers (MIT, used only by the
baker, not shipped in the app); `tools/vendor/meshoptimizer/` holds the meshoptimizer 0.22.0
simplifier (MIT, Copyright (c) 2016-2024 Arseny Kapoulkine), also used only by the baker.
