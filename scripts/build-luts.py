"""Packs the free LUTs that PhotoMini ships into src/luts.bin and src/luts.json.

Only needed when the choice of filters changes; the app uses the packed files. Run it with:
  uvx --with numpy --with pillow python -I scripts/build-luts.py <tj folder> <m-mode folder> <t3mujinpack haldcluts folder>
Sources, commits and licences are listed in THIRD_PARTY.md.
"""
import json
import pathlib
import sys

import numpy as np
from PIL import Image

N = 17  # colours per side: small, and within a shade or two of the originals
PICKS = {
    'Portrait': [('tj', 'portra-400-daylight', 'Daylight skin'), ('t3', 'Color Negative - Kodak Portra 160', 'Gentle skin'), ('t3', 'Color Negative - Kodak Portra 400', 'Warm studio'), ('t3', 'Color Negative - Fuji Pro 400H', 'Airy wedding'), ('t3', 'Color Negative - Fuji Pro 160C', 'Clean portrait'), ('t3', 'Color Slide - Fuji Astia 100F', 'Soft contrast'), ('mm', 'ROSE-P-SRGB', 'Rose glow'), ('mm', 'WARM-Y-SRGB', 'Honey')],
    'Landscape': [('tj', 'golden-hour-amber', 'Amber evening'), ('tj', 'provia-100f-vivid', 'Clear day'), ('tj', 'nordic-slate-minimal', 'Nordic slate'), ('t3', 'Color Slide - Fuji Velvia 50', 'Deep valley'), ('t3', 'Color Slide - Fuji Provia 100F', 'True slide'), ('t3', 'Color Negative - Kodak Ektar 100', 'Red rock'), ('t3', 'Color Slide - Kodak Ektachrome 100 VS', 'Blue lake'), ('mm', 'MOSS-G-SRGB', 'Moss'), ('mm', 'GOLD-H-SRGB', 'Late sun'), ('mm', 'BLUE-S-SRGB', 'High altitude')],
    'City and night': [('tj', 'teal-orange-urban-night', 'Neon street'), ('tj', 'cinestill-800t-tungsten', 'Tungsten'), ('tj', 'bleach-bypass-drama', 'Steel drama'), ('t3', 'Color Negative - Fuji Pro 800Z', 'Late train'), ('t3', 'Color Negative - Fuji Superia 1600', 'After dark'), ('mm', 'TEAL-O-SRGB', 'Teal signs'), ('mm', 'CINE-G-SRGB', 'Green cinema'), ('mm', 'BLEACH-B-SRGB', 'Concrete'), ('mm', 'NOIR-K-SRGB', 'Noir')],
    'Film': [('tj', 'kodak-gold-200-warm', 'Holiday roll'), ('tj', 'warm-kodak-2383-print', 'Cinema print'), ('tj', 'soft-fujifilm-eterna-cinema', 'Quiet cinema'), ('tj', 'matte-editorial-film', 'Matte magazine'), ('t3', 'Color Slide - Kodak Kodakchrome 64', 'Seventies slide'), ('t3', 'Color Slide - Kodak Kodakchrome 25', 'Fifties slide'), ('t3', 'Color Negative - Fuji Superia 400', 'Green shadows'), ('t3', 'Color Negative - Agfa Vista 200', 'Family album'), ('mm', 'CHROME-C-SRGB', 'Chrome'), ('mm', 'FADE-M-SRGB', 'Sun bleached')],
    'Black and white': [('tj', 'ilford-hp5-monochrome', 'Press photo'), ('t3', 'Black and White - Kodak Tri-X 400', 'Street mono'), ('t3', 'Black and White - Fuji Neopan Acros 100', 'Silky mono'), ('t3', 'Black and White - Ilford Delta 3200', 'Grey club'), ('t3', 'Black and White - AGFA APX 25', 'Fine silver'), ('mm', 'MONO-W-SRGB', 'Warm mono')],
}
tj, mm, t3 = map(pathlib.Path, sys.argv[1:4])


def cube(path):
    """Reads a .cube file into an array indexed blue, green, red."""
    rows, size = [], 0
    for line in path.read_text().splitlines():
        words = line.split()
        if words[:1] == ['LUT_3D_SIZE']:
            size = int(words[1])
        elif words[:1] in (['DOMAIN_MIN'], ['DOMAIN_MAX']):
            assert words[1:] in (['0.0'] * 3, ['1.0'] * 3, ['0'] * 3, ['1'] * 3), line
        elif words and (words[0][0].isdigit() or words[0][0] == '-'):
            rows.append([float(w) for w in words[:3]])
    return np.array(rows).reshape(size, size, size, 3).clip(0, 1)


def hald(path):
    """Reads a Hald picture: every colour in order, red changing fastest."""
    image = Image.open(path)
    pixels = np.asarray(image.convert('RGB')).reshape(-1, 3) / 255
    size = round(len(pixels) ** (1 / 3))
    assert size ** 3 == len(pixels), path
    return pixels.reshape(size, size, size, 3)


def look_up(table, points):
    n = len(table)
    f = points * (n - 1)
    low = np.minimum(f.astype(int), n - 2)
    t = f - low
    out = 0
    for i in range(8):
        step = np.array([i >> 2 & 1, i >> 1 & 1, i & 1])
        at = low + step
        out = out + np.prod(np.where(step, t, 1 - t), axis=-1)[..., None] * table[at[..., 0], at[..., 1], at[..., 2]]
    return out


axis = np.linspace(0, 1, N)
grid = np.stack(np.meshgrid(axis, axis, axis, indexing='ij'), -1)
check = np.random.default_rng(1).random((20000, 3))
index, blocks = [], []
for group, picks in PICKS.items():
    for source, file, name in picks:
        path = {'tj': tj / f'{file}.cube', 'mm': mm / f'{file}.cube', 't3': t3 / f't3mujinpack - {file}.png'}[source]
        full = hald(path) if source == 't3' else cube(path)
        small = np.round(look_up(full, grid) * 255).astype(np.uint8)
        error = np.abs(look_up(small / 255, check) - look_up(full, check))
        print(f'{name:16} {len(full):3} average error {error.mean() * 255:.2f}, worst 1% {np.quantile(error, 0.99) * 255:.1f} of 255')
        index.append({'name': name, 'group': group})
        blocks.append(small.tobytes())
src = pathlib.Path(__file__).parent.parent / 'src'
(src / 'luts.bin').write_bytes(b''.join(blocks))
(src / 'luts.json').write_text('{ "size": %d, "looks": [\n  %s\n] }\n' % (N, ',\n  '.join(json.dumps(i) for i in index)))
