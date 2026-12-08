"""Texture atlas for the realistic guests (called by tools/bake-people.mjs).

Reads the job JSON (avatars, their Rocketbox textures, their triangles in texture space with
the body part of each), writes the atlas (WebP, RGBA) and prints the garment gains as JSON.

Alpha in the atlas:
  255  texel as it is (skin, face, shoes, accessories)
  224  the skirt fabric (recoloured, fixed gain in the shader)
  160  main garment (suit / dress): recoloured per guest
   96  second garment (a man's shirt): recoloured per guest
  hair strip (v < hairV): alpha is the hair coverage (alpha-tested)
"""
import json
import sys

import numpy as np
from PIL import Image, ImageDraw

TORSO, ARMS, HANDS, LEGS, FEET, HEAD, CALVES = range(7)
A_NONE, A_FABRIC, A_MAIN, A_SECOND = 255, 224, 160, 96


def srgb_to_linear(c):
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def lum(rgb):
    lin = srgb_to_linear(rgb)
    return lin[..., 0] * 0.2126 + lin[..., 1] * 0.7152 + lin[..., 2] * 0.0722


def raster(tris, size, with_cls=True):
    """Class map (0 = empty, cls + 1) of triangles given in uv (v up)."""
    w, h = size
    img = Image.new('L', size, 0)
    d = ImageDraw.Draw(img)
    for t in tris:
        pts = [(t[0] * w, (1 - t[1]) * h), (t[2] * w, (1 - t[3]) * h), (t[4] * w, (1 - t[5]) * h)]
        d.polygon(pts, fill=(int(t[6]) + 1) if with_cls else 1)
    # Grow by a pixel so seams are covered.
    return np.array(img)


def push_pull(rgb, mask):
    """Fill rgb where mask is 0 from the covered texels around (mip pyramid)."""
    levels = []
    c = rgb * mask[..., None]
    m = mask.astype(np.float64)
    while min(m.shape) > 1:
        levels.append((c, m))
        h, w = m.shape
        h2, w2 = h // 2, w // 2
        c = c[: h2 * 2, : w2 * 2].reshape(h2, 2, w2, 2, 3).sum(axis=(1, 3))
        m = m[: h2 * 2, : w2 * 2].reshape(h2, 2, w2, 2).sum(axis=(1, 3))
    filled = np.where(m[..., None] > 0, c / np.maximum(m[..., None], 1e-9), 0.5)
    for c, m in reversed(levels):
        up = np.repeat(np.repeat(filled, 2, axis=0), 2, axis=1)[: m.shape[0], : m.shape[1]]
        own = np.where(m[..., None] > 0, c / np.maximum(m[..., None], 1e-9), up)
        filled = np.where(m[..., None] >= 1, own, np.where(m[..., None] > 0, own * m[..., None] + up * (1 - m[..., None]), up))
    return filled


def load(path, size, mode='RGB'):
    im = Image.open(path).convert(mode)
    return np.asarray(im.resize(size, Image.LANCZOS), dtype=np.float64) / 255.0


def garment_masks(rgb, cls, sex, legs, face_ref):
    """Main / second garment masks (bool) of a body texture."""
    covered = cls > 0
    part = cls - 1
    L = lum(rgb)
    s = rgb.sum(axis=2) + 1e-6
    chroma = rgb[..., :2] / s[..., None]
    hands = covered & (part == HANDS)
    ref = np.median(rgb[hands], axis=0) if hands.sum() > 50 else np.array([0.8, 0.6, 0.5])
    skin = np.zeros(L.shape, dtype=bool)
    for r in (ref, face_ref):
        ref_c = r[:2] / r.sum()
        ref_l = lum(r[None, None, :])[0, 0]
        dist = np.hypot(chroma[..., 0] - ref_c[0], chroma[..., 1] - ref_c[1])
        skin |= (dist < 0.045) & (L > ref_l * 0.35) & (L < ref_l * 2.5)
    dyed = [TORSO, ARMS, LEGS] if legs == 'bare' else [TORSO, ARMS, LEGS, CALVES]
    clothes = covered & np.isin(part, dyed) & ~skin
    mx = rgb.max(axis=2)
    sat = (mx - rgb.min(axis=2)) / np.maximum(mx, 1e-6)
    main = np.zeros_like(clothes)
    second = np.zeros_like(clothes)
    if sex == 'female':
        main = clothes
    else:
        # Accents (a coloured tie, a pocket square) keep their colour.
        plain = clothes & ~((sat > 0.4) & (mx > 0.2))
        vals = L[plain]
        if vals.size:
            lo_c, hi_c = np.percentile(vals, 20), np.percentile(vals, 80)
            for _ in range(8):
                thr = (lo_c + hi_c) / 2
                lo_v, hi_v = vals[vals <= thr], vals[vals > thr]
                if lo_v.size == 0 or hi_v.size == 0:
                    break
                lo_c, hi_c = lo_v.mean(), hi_v.mean()
            thr = (lo_c + hi_c) / 2
            if hi_c > 0.35 and hi_c > lo_c * 4:
                main = plain & (L <= thr)
                second = plain & (L > thr)
            else:
                main = plain
    return main, second


def gain_of(L, mask):
    return float(1.0 / max(np.median(L[mask]), 0.004)) if mask.any() else 1.0


def main():
    job = json.load(open(sys.argv[1]))
    out = sys.argv[2]
    W, H = job['size']
    atlas = np.zeros((H, W, 4), dtype=np.uint8)
    atlas[..., 3] = 255
    gains = {}
    for av in job['avatars']:
        px = av['px']
        # Body
        x, y, w, h = px['body']
        rgb = load(av['tex']['body'], (w, h))
        cls = raster(av['tris']['body'], (w, h))
        head_rgb = load(av['tex']['head'], (256, 256))
        face_ref = np.median(head_rgb[96:150, 100:156].reshape(-1, 3), axis=0)  # cheeks and nose
        main_m, second_m = garment_masks(rgb, cls, av['sex'], av['legs'], face_ref)
        L = lum(rgb)
        gains[av['id']] = {'gain': [gain_of(L, main_m), gain_of(L, second_m)]}
        filled = push_pull(rgb, (cls > 0).astype(np.float64))
        a = np.full((h, w), A_NONE, dtype=np.uint8)
        a[main_m] = A_MAIN
        a[second_m] = A_SECOND
        atlas[y:y + h, x:x + w, :3] = np.clip(filled * 255 + 0.5, 0, 255).astype(np.uint8)
        atlas[y:y + h, x:x + w, 3] = a
        # Head (face, eyes, teeth): as it is.
        x, y, w, h = px['head']
        rgb = load(av['tex']['head'], (w, h))
        cov = raster(av['tris']['head'], (w, h), with_cls=False)
        filled = push_pull(rgb, (cov > 0).astype(np.float64))
        atlas[y:y + h, x:x + w, :3] = np.clip(filled * 255 + 0.5, 0, 255).astype(np.uint8)
        # Hair cards: premultiplied down-scaling, colours pushed into the transparent texels.
        if av['tex'].get('hair') and av['tris']['hair']:
            x, y, w, h = px['hair']
            rgba = Image.open(av['tex']['hair']).convert('RGBA')
            arr = np.asarray(rgba, dtype=np.float64) / 255.0
            pm = arr[..., :3] * arr[..., 3:4]
            pm_img = Image.fromarray(np.clip(pm * 255 + 0.5, 0, 255).astype(np.uint8)).resize((w, h), Image.LANCZOS)
            al = np.asarray(Image.fromarray(np.clip(arr[..., 3] * 255 + 0.5, 0, 255).astype(np.uint8)).resize((w, h), Image.LANCZOS), dtype=np.float64) / 255.0
            col = np.asarray(pm_img, dtype=np.float64) / 255.0 / np.maximum(al[..., None], 1e-3)
            col = np.clip(col, 0, 1)
            filled = push_pull(col, np.clip(al * 2, 0, 1))
            atlas[y:y + h, x:x + w, :3] = np.clip(filled * 255 + 0.5, 0, 255).astype(np.uint8)
            atlas[y:y + h, x:x + w, 3] = np.clip(al * 255 + 0.5, 0, 255).astype(np.uint8)
    # Skirt fabric: soft vertical folds and a fine weave, mid grey (recoloured in the shader).
    x, y, w, h = job['fabric']
    u = np.linspace(0, 1, w, endpoint=False)[None, :]
    v = np.linspace(0, 1, h)[:, None]
    rng = np.random.default_rng(7)
    folds = 0.5 + 0.5 * np.sin(u * np.pi * 2 * 12 + 0.6 * np.sin(u * np.pi * 2 * 3))
    shade = 0.62 + 0.16 * (folds - 0.5) * (0.4 + 0.6 * (1 - v)) + rng.normal(0, 0.012, (h, w))
    fab = np.clip(np.repeat(shade[..., None], 3, axis=2), 0, 1)
    atlas[y:y + h, x:x + w, :3] = np.clip(fab * 255 + 0.5, 0, 255).astype(np.uint8)
    atlas[y:y + h, x:x + w, 3] = A_FABRIC
    gains['fabric'] = float(1.0 / np.median(lum(fab)))
    Image.fromarray(atlas, 'RGBA').save(out, 'WEBP', quality=88, method=6, exact=True)
    print(json.dumps(gains))


main()
