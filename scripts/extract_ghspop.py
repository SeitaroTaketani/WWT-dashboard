"""Reduces the GHS-POP 2025 population grid (JRC, 30 arc-seconds, ~480 MB zip) to what the treatment page draws:
data/raw/ghs_pop_2025_grids.npz, one population grid per economy plus a world grid of 0.25°.

Each economy's cells are as small as possible while it keeps at most CELL_BUDGET populated cells (30" ≈ 1 km for small
economies, coarser for large ones), so every economy can be drawn in full detail without a heavy download.

Economies are the UN map's `economies-color` features (public/assets/worldmap-economies-4326.topo.json), rasterised on
the 30" grid in the order largest first, so enclaves (Lesotho, San Marino) are drawn over the economy around them.
Areas without an economy of countries.json (C-codes such as Jammu and Kashmir, and codes such as Kosovo or Svalbard)
stay neutral: their people are in the world grid but in no economy. Populated coastal cells that fall just outside the
generalised UN coastline go to the nearest economy within COAST_PX cells (never into a neutral area).

Each cell also counts its people with no wastewater treatment plant on record within REACH_KM ("far"): the people of a
30" cell are far when no plant that process_treatment.py counts (HydroWASTE, data/raw/hydrowaste_v10.csv.gz) lies within
REACH_KM of the cell's centre (great circle). Re-run this script (and extract_citycells.py) when the plants change.

Usage:  python scripts/extract_ghspop.py <GHS_POP_E2025_GLOBE_R2023A_4326_30ss_V1_0.tif>
Source: https://human-settlement.emergency.copernicus.eu/ghs_pop2023.php (CC BY 4.0)
Needs tifffile + imagecodecs (the file is a tiled LZW BigTIFF), Pillow and scipy; `npm run data` does not.
Run after `npm run data` (public/data/countries.json).
"""
import json
import math
import os
import sys
import time

import numpy as np
import pandas as pd
import tifffile
from PIL import Image, ImageDraw
from scipy import ndimage
from scipy.spatial import cKDTree

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import topojson_decode  # noqa: E402  local helper (scripts/topojson_decode.py)
from process_treatment import RAW, WORKING  # noqa: E402  the plants the page counts

OUT = os.path.join(REPO, 'data', 'raw', 'ghs_pop_2025_grids.npz')
GEO_LON_OFFSET = 11.31     # the UN TopoJSON stores longitudes relative to ~11.31°E (decoded = real - 11.31)
NEUTRAL = 65535            # raster value of areas that belong to no economy
COAST_PX = 10              # populated cells up to ~9 km off the generalised coastline join the nearest economy
CELL_BUDGET = 16000        # most populated cells per economy
STEPS = [1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 24, 30, 40, 60]   # cell sizes tried, in 30" cells
WORLD_STEP = 30            # world grid: 0.25°
REACH_KM = 10              # people with no plant on record within this distance are "far"
EARTH_KM = 6371.0088


def unit(lon, lat):
    """Points on the unit sphere (a k-d tree of them measures chords, which rank as great-circle distances)."""
    lo, la = np.radians(np.asarray(lon, np.float64)), np.radians(np.asarray(lat, np.float64))
    return np.column_stack([np.cos(la) * np.cos(lo), np.cos(la) * np.sin(lo), np.sin(la)])


def plant_tree():
    """k-d tree of the plants the page counts (HydroWASTE: working, or status not reported; process_treatment.WORKING)."""
    hw = pd.read_csv(os.path.join(RAW, 'hydrowaste_v10.csv.gz'), usecols=['STATUS', 'LON_WWTP', 'LAT_WWTP'])
    hw = hw[hw.STATUS.isin(WORKING)]
    return cKDTree(unit(hw.LON_WWTP, hw.LAT_WWTP)), len(hw)


def far_share(far, pop):
    """Of each cell's people, the share with no plant on record within REACH_KM, in 255ths (as the page's files)."""
    return np.clip(np.round(255 * np.asarray(far, np.float64) / np.maximum(np.asarray(pop, np.float64), 1e-9)), 0, 255).astype(np.uint8)


def far_from_plants(tree, lon, lat, km=REACH_KM):
    """True where no plant of the tree lies within km (great circle) of the point (real lon/lat)."""
    if not len(lon):
        return np.zeros(0, bool)
    chord = 2 * math.sin(km / EARTH_KM / 2)
    d, _ = tree.query(unit(lon, lat), k=1, distance_upper_bound=chord, workers=-1)
    return ~np.isfinite(d)


def economy_rings():
    """[(value, pixel rings)] for every polygon of the UN map, largest first; value = economy index + 1 or NEUTRAL."""
    topo = json.load(open(os.path.join(REPO, 'public', 'assets', 'worldmap-economies-4326.topo.json'), encoding='utf-8'))
    countries = json.load(open(os.path.join(REPO, 'public', 'data', 'countries.json'), encoding='utf-8'))
    m49_iso = {v['m49'].lstrip('0'): k for k, v in countries.items() if v['m49']}
    feats = topojson_decode.features(topo, 'economies-color')
    code = lambda f: str(f['properties'].get('code', '')).lstrip('0')  # noqa: E731
    isos = sorted({m49_iso[code(f)] for f in feats if code(f) in m49_iso})
    value = {iso: i + 1 for i, iso in enumerate(isos)}
    polys = []
    for f in feats:
        v = value.get(m49_iso.get(code(f)), NEUTRAL)
        for poly in f['polygons']:
            rings = [np.asarray(r, dtype=np.float64) for r in poly if len(r) >= 3]
            if not rings:
                continue
            x, y = rings[0][:, 0], rings[0][:, 1]
            area = abs(np.dot(x, np.roll(y, 1)) - np.dot(y, np.roll(x, 1))) / 2
            polys.append((area, v, rings))
    polys.sort(key=lambda t: -t[0])
    return isos, [(v, rings) for _, v, rings in polys]


def to_pixels(polys, lon0, lat0, res):
    """Rings in grid pixel coordinates (x, y), drawn a second time 360° to the west where they pass 180°E."""
    out = []
    for v, rings in polys:
        prs = []
        for k, r in enumerate(rings):
            lon = r[:, 0] + GEO_LON_OFFSET
            ys = (lat0 - r[:, 1]) / res
            for shift in ([0, -360] if lon.max() > 180 else [0]):
                xs = (lon + shift - lon0) / res
                prs.append((0 if k else v, xs, ys, ys.min(), ys.max()))
        out.append(prs)
    return out


def rasterize(pix, r0, r1, width):
    """Economy values for grid rows r0..r1 (exclusive)."""
    img = Image.new('I', (width, r1 - r0), 0)
    draw = ImageDraw.Draw(img)
    for prs in pix:
        for v, xs, ys, ymin, ymax in prs:
            if ymax < r0 - 1 or ymin > r1 + 1:
                continue
            draw.polygon(list(zip(xs.tolist(), (ys - r0).tolist())), fill=int(v))
    return np.asarray(img, dtype=np.int32)


def main(tif):
    t0 = time.time()
    isos, polys = economy_rings()
    tree, n_plants = plant_tree()
    with tifffile.TiffFile(tif) as tf:
        page = tf.pages[0]
        H, W = page.shape
        tw, th = page.tilewidth, page.tilelength
        ntx, nty = -(-W // tw), -(-H // th)
        geo = tf.geotiff_metadata
        res = float(geo['ModelPixelScale'][0])
        lon0, lat0 = float(geo['ModelTiepoint'][3]), float(geo['ModelTiepoint'][4])
        print(f'grid {W}x{H}, {res * 3600:.2f}", origin {lon0:.5f}, {lat0:.5f}; {len(isos)} economies; {n_plants:,} plants')
        pix = to_pixels(polys, lon0, lat0, res)
        fh = tf.filehandle

        rows, cols, vals, pops, fars = [], [], [], [], []
        wh, ww = -(-H // WORLD_STEP), -(-W // WORLD_STEP)
        world = np.zeros(wh * ww)
        world_far = np.zeros(wh * ww)
        neutral_pop = coast_pop = 0.0
        for ty in range(nty):
            r0, r1 = ty * th, min(H, (ty + 1) * th)
            band = np.zeros((th, ntx * tw), np.float64)
            for tx in range(ntx):
                i = ty * ntx + tx
                if not page.databytecounts[i]:
                    continue
                fh.seek(page.dataoffsets[i])
                seg, _, _ = page.decode(fh.read(page.databytecounts[i]), i)
                if seg is not None:
                    band[:, tx * tw:(tx + 1) * tw] = seg.reshape(th, tw)
            band = band[:r1 - r0, :W]
            band[~(band > 0)] = 0            # no-data and negative values
            rr, cc = np.nonzero(band)
            if not len(rr):
                continue
            pop = band[rr, cc]
            # the people with no plant on record within REACH_KM of their cell's centre
            far = pop * far_from_plants(tree, lon0 + (cc + 0.5) * res, lat0 - (rr + r0 + 0.5) * res)
            # economies of these rows, with a margin so the coastal fill sees the neighbouring bands
            p0, p1 = max(0, r0 - COAST_PX), min(H, r1 + COAST_PX)
            ids = rasterize(pix, p0, p1, W)
            v = ids[rr + r0 - p0, cc]
            off = v == 0
            if off.any():
                dist, (ir, ic) = ndimage.distance_transform_edt(ids == 0, return_indices=True)
                near = ids[ir[rr[off] + r0 - p0, cc[off]], ic[rr[off] + r0 - p0, cc[off]]]
                ok = (dist[rr[off] + r0 - p0, cc[off]] <= COAST_PX) & (near != NEUTRAL)
                fill = np.where(ok, near, 0)
                coast_pop += float(pop[off][ok].sum())
                v[off] = fill
            neutral_pop += float(pop[(v == NEUTRAL) | (v == 0)].sum())
            wkey = (rr + r0) // WORLD_STEP * ww + cc // WORLD_STEP
            world += np.bincount(wkey, weights=pop, minlength=wh * ww)
            world_far += np.bincount(wkey, weights=far, minlength=wh * ww)
            keep = (v > 0) & (v != NEUTRAL)
            rows.append((rr[keep] + r0).astype(np.int32))
            cols.append(cc[keep].astype(np.int32))
            vals.append(v[keep].astype(np.uint16))
            pops.append(pop[keep].astype(np.float32))
            fars.append(far[keep].astype(np.float32))
            if ty % 8 == 0:
                print(f'  rows {r0:>5}-{r1:<5} {time.time() - t0:6.0f}s')

    rows, cols, vals, pops, fars = (np.concatenate(a) for a in (rows, cols, vals, pops, fars))
    print(f'{len(rows):,} populated cells in economies; {neutral_pop / 1e6:.1f} M people in no economy; '
          f'{coast_pop / 1e6:.1f} M moved in from the coast; {fars.sum(dtype=np.float64) / pops.sum(dtype=np.float64):.1%} '
          f'of the people in economies with no plant on record within {REACH_KM} km')

    order = np.argsort(vals, kind='stable')
    rows, cols, vals, pops, fars = rows[order], cols[order], vals[order], pops[order], fars[order]
    bounds = np.searchsorted(vals, np.arange(1, len(isos) + 2))
    steps, offs, lens, totals, far_totals = [], [], [], [], []
    out_r, out_c, out_p, out_f = [], [], [], []
    n = 0
    for i, iso in enumerate(isos):
        a, b = bounds[i], bounds[i + 1]
        r, c, p, f = rows[a:b], cols[a:b], pops[a:b], fars[a:b]
        totals.append(float(p.sum(dtype=np.float64)))
        far_totals.append(float(f.sum(dtype=np.float64)))
        k = STEPS[-1]
        for s in STEPS:
            if len(np.unique((r // s).astype(np.int64) * W + c // s)) <= CELL_BUDGET:
                k = s
                break
        key = (r // k).astype(np.int64) * W + c // k
        u, inv = np.unique(key, return_inverse=True)
        cell = np.bincount(inv, weights=p.astype(np.float64))
        steps.append(k)
        offs.append(n)
        lens.append(len(u))
        n += len(u)
        out_r.append((u // W).astype(np.int32))
        out_c.append((u % W).astype(np.int32))
        out_p.append(cell.astype(np.float32))
        out_f.append(far_share(np.bincount(inv, weights=f.astype(np.float64)), cell))
    wk = np.nonzero(world > 0)[0]
    np.savez_compressed(
        OUT, isos=np.array(isos), lon0=lon0, lat0=lat0, res=res, width=W, height=H,
        step=np.array(steps, np.int16), off=np.array(offs, np.int32), len=np.array(lens, np.int32),
        total=np.array(totals), r=np.concatenate(out_r), c=np.concatenate(out_c), pop=np.concatenate(out_p),
        world_step=WORLD_STEP, world_r=(wk // ww).astype(np.int32), world_c=(wk % ww).astype(np.int32),
        world_pop=world[wk].astype(np.float32),
        # the people with no plant on record within REACH_KM: per economy (as total), and per cell their share (far_share)
        reach_km=REACH_KM, far_total=np.array(far_totals), far=np.concatenate(out_f), world_far=far_share(world_far[wk], world[wk]))
    print(f'{n:,} cells in {len(isos)} economies, {len(wk):,} world cells -> {OUT} '
          f'({os.path.getsize(OUT) / 1e6:.1f} MB, {time.time() - t0:.0f}s)')


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
