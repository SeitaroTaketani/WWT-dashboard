"""Cuts 1 km population cells (GHS-POP 2025, 30 arc-seconds) around the cities of the economies that the treatment page
draws in coarser cells, so the page can show a city's shape when it zooms in: data/raw/ghs_pop_2025_cities.npz.

Cities: urban centres of the GHS-UCDB 2025 (data/raw/ghs_ucdb_2025.csv) in an economy whose grid (ghs_pop_2025_grids.npz,
scripts/extract_ghspop.py) is coarser than 30": the LABELS largest of the economy, its
capital, and every centre of at least BIG people. A city's window is a square around its centre, WINDOW_R times the radius
of a circle as large as the urban centre plus WINDOW_PAD_KM from the centre to each side, within [MIN_KM, MAX_KM]. A cell
belongs to the economy its centre lies in (process_treatment.locate, the page's rule for plants and cities); only the city's
economy's cells are kept. A window of more than CITY_BUDGET populated cells is drawn in cells of 2x2. People are rounded
to whole people per cell (the page says "about N people"; the file packs much smaller). Each cell also counts its people
with no plant on record within 10 km ("far", extract_ghspop.far_from_plants: the same rule as the economies' grids).

Output arrays: per city id (UCDB), step (in 30" cells), r0/c0 (its first row/column, in cells of `step` from the grid's
origin lon0/lat0/res), off/len (its slice of r, c, pop, far); r and c are uint8 offsets from r0/c0; far is the share of
the cell's people with no plant on record within 10 km, in 255ths.

Usage:  python scripts/extract_citycells.py <GHS_POP_E2025_GLOBE_R2023A_4326_30ss_V1_0.tif>
Needs what extract_ghspop.py needs; run after it and `npm run data` (public/data/countries.json).
"""
import math
import os
import sys
import time
from collections import OrderedDict

import numpy as np
import pandas as pd
import tifffile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from process_treatment import PUBLIC, RAW, economy_index, load_json, locate  # noqa: E402
from extract_ghspop import REACH_KM, far_from_plants, far_share, plant_tree  # noqa: E402

OUT = os.path.join(RAW, 'ghs_pop_2025_cities.npz')
LABELS = 10               # the largest cities of an economy (the panel lists 8; the map names up to 14)
BIG = 1_000_000           # and every city of at least this many people
WINDOW_R = 2.0
WINDOW_PAD_KM = 10
MIN_KM, MAX_KM = 15, 50
CITY_BUDGET = 20000
MIN_CELL_POP = 1.0        # as process_treatment.py
TILE_CACHE = 300          # decoded source tiles kept in memory


class Tiles:
    """Windows of the tiled BigTIFF, decoding each 256x256 tile once (an LRU cache: nearby cities share tiles)."""

    def __init__(self, tf):
        self.page = tf.pages[0]
        self.fh = tf.filehandle
        self.H, self.W = self.page.shape
        self.tw, self.th = self.page.tilewidth, self.page.tilelength
        self.ntx = -(-self.W // self.tw)
        self.cache = OrderedDict()

    def tile(self, ty, tx):
        k = (ty, tx)
        if k in self.cache:
            self.cache.move_to_end(k)
            return self.cache[k]
        i = ty * self.ntx + tx
        seg = None
        if self.page.databytecounts[i]:
            self.fh.seek(self.page.dataoffsets[i])
            seg, _, _ = self.page.decode(self.fh.read(self.page.databytecounts[i]), i)
        a = np.zeros((self.th, self.tw), np.float32) if seg is None else seg.reshape(self.th, self.tw).astype(np.float32)
        a[~(a > 0)] = 0                   # no-data and negative values
        self.cache[k] = a
        if len(self.cache) > TILE_CACHE:
            self.cache.popitem(last=False)
        return a

    def window(self, r0, r1, c0, c1):
        out = np.zeros((r1 - r0, c1 - c0), np.float32)
        for ty in range(r0 // self.th, (r1 - 1) // self.th + 1):
            for tx in range(c0 // self.tw, (c1 - 1) // self.tw + 1):
                t = self.tile(ty, tx)
                ar0, ac0 = ty * self.th, tx * self.tw
                y0, y1 = max(r0, ar0), min(r1, ar0 + self.th)
                x0, x1 = max(c0, ac0), min(c1, ac0 + self.tw)
                out[y0 - r0:y1 - r0, x0 - c0:x1 - c0] = t[y0 - ar0:y1 - ar0, x0 - ac0:x1 - ac0]
        return out


def main(tif):
    t0 = time.time()
    countries = load_json(os.path.join(PUBLIC, 'data', 'countries.json'))
    tree, owner = economy_index(countries)
    plants, _ = plant_tree()
    z = np.load(os.path.join(RAW, 'ghs_pop_2025_grids.npz'))
    lon0, lat0, res = float(z['lon0']), float(z['lat0']), float(z['res'])
    coarse = {iso for iso, s in zip(z['isos'].tolist(), z['step'].tolist()) if s > 1}

    uc = pd.read_csv(os.path.join(RAW, 'ghs_ucdb_2025.csv'), keep_default_na=False)
    uc['iso'], _ = locate(tree, owner, uc.lon, uc.lat)
    uc = uc[uc.iso.isin(coarse)].sort_values('pop', ascending=False, kind='stable')
    uc['rank'] = uc.groupby('iso').cumcount()
    pick = uc[(uc['rank'] < LABELS) | (uc.capital == 1) | (uc['pop'] >= BIG)].copy()
    # nearby cities one after the other, so they reuse the decoded tiles
    pick = pick.sort_values(['lat', 'lon'], key=lambda s: s.round(0) if s.name == 'lat' else s, ascending=[False, True])
    print(f'{len(pick)} cities in {pick.iso.nunique()} economies drawn coarser than 30"')

    ids, ks, offs, lens, rs0, cs0 = [], [], [], [], [], []
    out_r, out_c, out_p, out_f = [], [], [], []
    n = 0
    with tifffile.TiffFile(tif) as tf:
        T = Tiles(tf)
        for j, c in enumerate(pick.itertuples()):
            half = min(MAX_KM, max(MIN_KM, WINDOW_R * math.sqrt(float(c.area_km2) / math.pi) + WINDOW_PAD_KM))
            rc = (lat0 - c.lat) / res
            cc = (c.lon - lon0) / res
            hr = half / (res * 110.57)
            hc = half / (res * 111.32 * max(math.cos(math.radians(c.lat)), 0.05))
            r0, r1 = max(0, int(rc - hr)), min(T.H, int(math.ceil(rc + hr)))
            c0, c1 = max(0, int(cc - hc)), min(T.W, int(math.ceil(cc + hc)))
            win = T.window(r0, r1, c0, c1)
            rr, ci = np.nonzero(win >= MIN_CELL_POP)
            if not len(rr):
                continue
            pop = win[rr, ci]
            rr, ci = rr + r0, ci + c0
            eco, _ = locate(tree, owner, lon0 + (ci + 0.5) * res, lat0 - (rr + 0.5) * res)
            mine = np.array([e == c.iso for e in eco])
            rr, ci, pop = rr[mine], ci[mine], pop[mine]
            far = pop * far_from_plants(plants, lon0 + (ci + 0.5) * res, lat0 - (rr + 0.5) * res)
            k = 1
            while len(np.unique((rr // k).astype(np.int64) * T.W + ci // k)) > CITY_BUDGET:
                k += 1
            key = (rr // k).astype(np.int64) * T.W + ci // k
            u, inv = np.unique(key, return_inverse=True)
            ids.append(int(c.id))
            ks.append(k)
            offs.append(n)
            lens.append(len(u))
            n += len(u)
            # rows and columns (in cells of k) from the window's first, which fit a byte (windows are < 256 cells wide)
            ur, uc_ = u // T.W, u % T.W
            rs0.append(int(ur.min()))
            cs0.append(int(uc_.min()))
            assert ur.max() - ur.min() < 256 and uc_.max() - uc_.min() < 256, c.name
            out_r.append((ur - ur.min()).astype(np.uint8))
            out_c.append((uc_ - uc_.min()).astype(np.uint8))
            # whole people (the page shows "about N people"; it also packs much smaller)
            cell = np.bincount(inv, weights=pop.astype(np.float64))
            out_p.append(np.round(cell).astype(np.float32))
            out_f.append(far_share(np.bincount(inv, weights=far.astype(np.float64)), cell))
            if j % 100 == 0:
                print(f'  {j:>5} {c.name[:24]:<24} {half:4.0f} km {len(u):>6} cells  {time.time() - t0:5.0f}s')

    np.savez_compressed(
        OUT, lon0=lon0, lat0=lat0, res=res, id=np.array(ids, np.int32), step=np.array(ks, np.int16),
        off=np.array(offs, np.int32), len=np.array(lens, np.int32), r0=np.array(rs0, np.int32), c0=np.array(cs0, np.int32),
        r=np.concatenate(out_r), c=np.concatenate(out_c), pop=np.concatenate(out_p), far=np.concatenate(out_f),
        reach_km=REACH_KM)
    print(f'{n:,} cells around {len(ids)} cities -> {OUT} ({os.path.getsize(OUT) / 1e6:.1f} MB, {time.time() - t0:.0f}s)')


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
