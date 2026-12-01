"""Builds the data of the treatment page (treatment.html): where wastewater treatment plants are on record, and where
people live. Writes public/data/treatment/ and scripts/validation_treatment.json.

Inputs (data/raw; see data/raw/README.md for sources and the extract scripts):
  hydrowaste_v10.csv.gz       HydroWASTE v1.0 wastewater treatment plants (scripts/extract_hydrowaste.py)
  ghs_ucdb_2025.csv           GHS Urban Centre Database 2025 (scripts/extract_ucdb.py)
  ghs_pop_2025_grids.npz      GHS-POP 2025, one grid per economy + a world grid (scripts/extract_ghspop.py)
  ghs_pop_2025_cities.npz     GHS-POP 2025 in 1 km cells around cities (scripts/extract_citycells.py; optional)
  public/data/countries.json  names, UN population 2024, regions (written by process_wwt.py: run `npm run data` first)
  public/assets/worldmap-economies-4326.topo.json  the UN map: plants and cities belong to the economy they lie in

Outputs (public/data/treatment/):
  summary.json      per economy, region and the world: people, plants by level of treatment, people they serve, and
                    the share of people with no plant on record within 10 km (`far`, from the GHS-POP cells)
  plants.json       every plant counted (columns: lon, lat, people served, level, quality of that figure, economy)
  cities.json       every urban centre (columns), with the plants on record within its reach
  grid/<ISO3>.bin   the economy's population grid; grid/world.bin the world's (format: write_grid)
  city/<id>.bin     1 km cells around a city (column `g` of cities.json names the file; format: write_grid, small)

Usage:  python scripts/process_treatment.py      (npm run data:treatment)
"""
import json
import math
import os
import struct
import sys

import numpy as np
import pandas as pd
from shapely import STRtree, make_valid, points
from shapely.geometry import Polygon

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import topojson_decode  # noqa: E402  local helper (scripts/topojson_decode.py)

RAW = os.path.join(REPO, 'data', 'raw')
PUBLIC = os.path.join(REPO, 'public')
OUT = os.path.join(PUBLIC, 'data', 'treatment')

GEO_LON_OFFSET = 11.31          # the UN TopoJSON stores longitudes relative to ~11.31°E (decoded = real - 11.31)
NEAREST_DEG = 0.2               # a point off the generalised coastline belongs to the nearest economy within ~20 km
LEVELS = ['Primary', 'Secondary', 'Advanced']
# HydroWASTE statuses counted as working plants ("Not Reported" is assumed operational by the source)
WORKING = {'Operational', 'Not Reported', 'Construction Completed'}
CITY_REACH_KM = 5               # a plant serves a city when it lies within the city's radius + this
MIN_CELL_POP = 1.0              # cells with fewer people are rounding noise of the source grid

# Continents (UNSD M49) for the economies that UNCTAD's classification leaves without a region (mostly territories)
M49_CONTINENT = {
    'Africa': 'CPV MYT REU SHN STP SYC IOT ATF',
    'Americas': 'ABW AIA ATG BES BLM BMU CUW CYM DMA FLK GLP GUF KNA LCA MSR MTQ SPM SXM TCA VCT VGB VIR BVT SGS',
    'Asia': 'MAC PSE',
    'Europe': 'AND FRO GIB IMN LIE MCO SMR VAT',
    'Oceania': 'ASM COK FSM GUM KIR MHL MNP NIU NRU PLW PYF TKL TON TUV WLF WSM CCK CXR HMD NFK PCN UMI',
}
FALLBACK_REGION = {iso: reg for reg, s in M49_CONTINENT.items() for iso in s.split()}


def load_json(p):
    with open(p, encoding='utf-8') as f:
        return json.load(f)


def dump(name, obj):
    path = os.path.join(OUT, name)
    with open(path, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(obj, f, ensure_ascii=False, separators=(',', ':'))
    return os.path.getsize(path)


def map_lon(lon):
    """Real longitude -> the UN map's frame."""
    return (np.asarray(lon, dtype=np.float64) - GEO_LON_OFFSET + 180) % 360 - 180


def economy_index(countries):
    """STRtree of the UN map's polygons (map frame) and the economy of each (None = an area of no economy)."""
    topo = load_json(os.path.join(PUBLIC, 'assets', 'worldmap-economies-4326.topo.json'))
    m49_iso = {v['m49'].lstrip('0'): k for k, v in countries.items() if v['m49']}
    geoms, owner = [], []
    for f in topojson_decode.features(topo, 'economies-color'):
        iso = m49_iso.get(str(f['properties'].get('code', '')).lstrip('0'))
        for rings in f['polygons']:
            if len(rings[0]) < 4:
                continue
            g = make_valid(Polygon(rings[0], [r for r in rings[1:] if len(r) >= 4]))
            if not g.is_empty:
                geoms.append(g)
                owner.append(iso)
    return STRtree(geoms), owner


def locate(tree, owner, lon, lat):
    """Economy of each point (real lon/lat): the polygon it lies in, else the nearest within NEAREST_DEG.
    Points in an area of no economy (e.g. Jammu and Kashmir) get None, as on the main map."""
    pts = points(map_lon(lon), np.asarray(lat, dtype=np.float64))
    res = np.full(len(pts), -1, dtype=np.int64)
    hit = tree.query(pts, predicate='intersects')
    res[hit[0]] = hit[1]
    miss = np.nonzero(res < 0)[0]
    if len(miss):
        near = tree.query_nearest(pts[miss], max_distance=NEAREST_DEG)
        res[miss[near[0]]] = near[1]
    return [owner[i] if i >= 0 else None for i in res], int((res < 0).sum())


def write_grid(path, lon0, lat0, step_deg, cols, rows, pops, eco=None, small=False, far=None):
    """Little-endian: float64 lon0 (west edge of column 0), float64 lat0 (north edge of row 0), float64 cell size (°),
    uint32 n, uint32 flags; then uint16 column[n], uint16 row[n], float32 people[n] and, with flag 1, uint16 economy[n]
    (index in plants.json `isos`, 65535 = none). Flag 2 (`small`: a city's window, under 256 cells a side) instead:
    float32 people[n], uint8 column[n], uint8 row[n] (people first, so they stay 4-byte aligned). Flag 4 (`far`) adds,
    last, uint8 far[n]: the share of the cell's people with no plant on record within 10 km, in 255ths."""
    c0, r0 = int(cols.min()), int(rows.min())
    flags = int(eco is not None) | (2 if small else 0) | (4 if far is not None else 0)
    with open(path, 'wb') as f:
        f.write(struct.pack('<dddII', lon0 + c0 * step_deg, lat0 - r0 * step_deg, step_deg, len(cols), flags))
        if small:
            f.write(pops.astype('<f4').tobytes())
            f.write((cols - c0).astype('u1').tobytes())
            f.write((rows - r0).astype('u1').tobytes())
        else:
            f.write((cols - c0).astype('<u2').tobytes())
            f.write((rows - r0).astype('<u2').tobytes())
            f.write(pops.astype('<f4').tobytes())
            if eco is not None:
                f.write(eco.astype('<u2').tobytes())
        if far is not None:
            f.write(np.asarray(far).astype('u1').tobytes())
    return os.path.getsize(path)


def main():
    countries = load_json(os.path.join(PUBLIC, 'data', 'countries.json'))
    region = {k: v['region'] or FALLBACK_REGION.get(k) for k, v in countries.items()}
    pop = {k: v['pop'] for k, v in countries.items() if v.get('pop')}
    os.makedirs(os.path.join(OUT, 'grid'), exist_ok=True)
    tree, owner = economy_index(countries)
    report = {}

    # ── Plants ───────────────────────────────────────────────────────────────
    hw = pd.read_csv(os.path.join(RAW, 'hydrowaste_v10.csv.gz'))
    report['plants_in_source'] = len(hw)
    report['plants_not_counted_by_status'] = hw[~hw.STATUS.isin(WORKING)].STATUS.value_counts().to_dict()
    hw = hw[hw.STATUS.isin(WORKING)].reset_index(drop=True)
    hw['iso'], unplaced = locate(tree, owner, hw.LON_WWTP, hw.LAT_WWTP)
    # far off any coastline (a location error in the source): fall back on the economy the source names
    far = hw.iso.isna() & hw.CNTRY_ISO.isin(pop.keys())
    report['plants_placed_by_source_country'] = int(far.sum())
    report['plants_in_no_economy'] = int((hw.iso.isna() & ~far).sum())
    hw.loc[far, 'iso'] = hw.loc[far, 'CNTRY_ISO']
    differ = hw.iso.notna() & (hw.iso != hw.CNTRY_ISO)
    report['plants_where_map_and_source_country_differ'] = int(differ.sum())
    hw['lvl'] = hw.LEVEL.map({k: i for i, k in enumerate(LEVELS)}).astype(int)
    hw['POP_SERVED'] = hw.POP_SERVED.fillna(0).round().astype('int64')

    isos = sorted(k for k in countries if k in pop or k in set(hw.iso.dropna()))
    ix = {k: i for i, k in enumerate(isos)}
    order = hw.sort_values('POP_SERVED', ascending=False, kind='stable')
    plants = {
        'isos': isos,
        'lon': order.LON_WWTP.round(3).tolist(), 'lat': order.LAT_WWTP.round(3).tolist(),
        'pop': order.POP_SERVED.tolist(), 'lvl': order.lvl.tolist(), 'q': order.QUAL_POP.astype(int).tolist(),
        'e': [ix.get(k, -1) if isinstance(k, str) else -1 for k in order.iso],
    }

    # ── Cities: urban centres and the plants within their reach ──────────────
    uc = pd.read_csv(os.path.join(RAW, 'ghs_ucdb_2025.csv'), keep_default_na=False)
    uc['iso'], _ = locate(tree, owner, uc.lon, uc.lat)
    uc['reach'] = np.sqrt(uc.area_km2.astype(float) / math.pi) + CITY_REACH_KM
    plon, plat, ppop = hw.LON_WWTP.to_numpy(), hw.LAT_WWTP.to_numpy(), hw.POP_SERVED.to_numpy()
    bucket = {}
    for i, key in enumerate(zip(np.floor(plat).astype(int), np.floor(plon).astype(int))):
        bucket.setdefault(key, []).append(i)
    near_n, near_pop = [], []
    for lon, lat, reach in zip(uc.lon, uc.lat, uc.reach):
        cand = [i for dy in (-1, 0, 1) for dx in (-1, 0, 1)
                for i in bucket.get((math.floor(lat) + dy, (math.floor(lon) + dx + 180) % 360 - 180), [])]
        if not cand:
            near_n.append(0)
            near_pop.append(0)
            continue
        cand = np.array(cand)
        dx = ((plon[cand] - lon + 180) % 360 - 180) * 111.32 * math.cos(math.radians(lat))
        dy = (plat[cand] - lat) * 110.57
        inside = cand[np.hypot(dx, dy) <= reach]
        near_n.append(len(inside))
        near_pop.append(int(ppop[inside].sum()))
    uc['n'], uc['s'] = near_n, near_pop
    uc = uc.sort_values('pop', ascending=False, kind='stable')
    cities = {
        'name': uc.name.tolist(), 'lon': uc.lon.round(3).tolist(), 'lat': uc.lat.round(3).tolist(),
        'pop': uc['pop'].tolist(), 'cap': uc.capital.astype(int).tolist(), 'reach': uc.reach.round(1).tolist(),
        'n': uc.n.tolist(), 's': uc.s.tolist(),
        'e': [ix.get(k, -1) if isinstance(k, str) else -1 for k in uc.iso],
    }

    # ── Population grids ─────────────────────────────────────────────────────
    z = np.load(os.path.join(RAW, 'ghs_pop_2025_grids.npz'))
    lon0, lat0, res = float(z['lon0']), float(z['lat0']), float(z['res'])
    reach_km = int(z['reach_km'])
    grid, grid_bytes, reach = {}, 0, {}
    for i, iso in enumerate(z['isos'].tolist()):
        # GHS-POP people and those with no plant on record within reach_km (all cells); per cell, their share in 255ths
        reach[iso] = (float(z['total'][i]), float(z['far_total'][i]))
        a, n = int(z['off'][i]), int(z['len'][i])
        r, c, p, fr = z['r'][a:a + n], z['c'][a:a + n], z['pop'][a:a + n], z['far'][a:a + n]
        keep = p >= MIN_CELL_POP
        if not keep.any():
            continue
        step = int(z['step'][i]) * res
        grid_bytes += write_grid(os.path.join(OUT, 'grid', f'{iso}.bin'), lon0, lat0, step, c[keep], r[keep], p[keep],
                                 far=fr[keep])
        grid[iso] = {'km': round(step * 111.32, 1), 'cells': int(keep.sum()), 'ghs': int(round(float(z['total'][i])))}
    # the world grid, each cell with the economy its centre lies in (so a region shows only its own people)
    wk = z['world_pop'] >= MIN_CELL_POP
    wstep = int(z['world_step']) * res
    wc, wr = z['world_c'][wk], z['world_r'][wk]
    weco, _ = locate(tree, owner, lon0 + (wc + 0.5) * wstep, lat0 - (wr + 0.5) * wstep)
    weco = np.array([ix.get(k, 65535) if isinstance(k, str) else 65535 for k in weco])
    grid_bytes += write_grid(os.path.join(OUT, 'grid', 'world.bin'), lon0, lat0, wstep, wc, wr, z['world_pop'][wk], weco,
                             far=z['world_far'][wk])

    # ── 1 km cells around cities (scripts/extract_citycells.py), loaded when the page zooms in on one ──
    city_dir = os.path.join(OUT, 'city')
    os.makedirs(city_dir, exist_ok=True)
    for name in os.listdir(city_dir):
        if name.endswith('.bin'):
            os.remove(os.path.join(city_dir, name))
    tiles, tile_bytes, tile_cells = set(), 0, 0
    cz_path = os.path.join(RAW, 'ghs_pop_2025_cities.npz')
    if os.path.exists(cz_path):
        cz = np.load(cz_path)
        for i, cid in enumerate(cz['id'].tolist()):
            a, n = int(cz['off'][i]), int(cz['len'][i])
            rows = cz['r'][a:a + n].astype(np.int64) + int(cz['r0'][i])
            cols = cz['c'][a:a + n].astype(np.int64) + int(cz['c0'][i])
            tile_bytes += write_grid(os.path.join(city_dir, f'{cid}.bin'), float(cz['lon0']), float(cz['lat0']),
                                     int(cz['step'][i]) * float(cz['res']), cols, rows, cz['pop'][a:a + n], small=True,
                                     far=cz['far'][a:a + n])
            tiles.add(cid)
            tile_cells += n
    cities['g'] = [int(i) if int(i) in tiles else 0 for i in uc.id]     # its file city/<g>.bin; 0 = none

    # ── Summaries ────────────────────────────────────────────────────────────
    by_iso = hw.dropna(subset=['iso']).groupby('iso')
    city_by_iso = uc[uc.iso.notna()].groupby('iso')

    def summarise(keys):
        """People, plants and people served for a set of economies; served is capped at the population of each
        economy (European records are population equivalents, which include industry). far: the share of people with
        no plant on record within reach_km, each economy's GHS-POP share applied to its UN population."""
        people = served = 0
        n, by, q = [0, 0, 0], [0.0, 0.0, 0.0], [0.0, 0.0, 0.0, 0.0]
        far_people = far_base = 0.0
        for k in keys:
            if k not in pop:
                continue
            people += pop[k]
            if reach.get(k, (0, 0))[0] > 0:
                far_people += pop[k] * reach[k][1] / reach[k][0]
                far_base += pop[k]
            if k not in by_iso.groups:
                continue
            g = by_iso.get_group(k)
            raw = float(g.POP_SERVED.sum())
            cap = min(1.0, pop[k] / raw) if raw else 0.0
            served += raw * cap
            for lv, gg in g.groupby('lvl'):
                n[lv] += len(gg)
                by[lv] += float(gg.POP_SERVED.sum()) * cap
            for qq, gg in g.groupby('QUAL_POP'):
                q[int(qq) - 1] += float(gg.POP_SERVED.sum()) * cap
        return {
            'pop': int(people), 'served': int(round(served)),
            'share': round(100 * served / people, 1) if people else None,
            'plants': n, 'by': [round(100 * b / people, 1) if people else 0 for b in by],
            # how the people-served figures were obtained: reported as people, as population equivalents, estimated
            'q': [round(100 * x / served) if served else 0 for x in (q[0], q[1], q[2] + q[3])],
            'far': round(100 * far_people / far_base, 1) if far_base else None, 'farPop': int(round(far_people)),
        }

    economies = {}
    for k in isos:
        if k not in pop:
            continue
        s = summarise([k])
        s['raw'] = int(by_iso.get_group(k).POP_SERVED.sum()) if k in by_iso.groups else 0
        s['region'] = region.get(k)
        if k in city_by_iso.groups:
            g = city_by_iso.get_group(k)
            s['cities'] = len(g)
            s['cityPop'] = int(g['pop'].sum())
            s['citiesNone'] = int((g.n == 0).sum())
        if k in grid:
            s['grid'] = grid[k]
        economies[k] = s
    regions = {r: summarise([k for k in pop if region.get(k) == r]) for r in M49_CONTINENT}
    world = summarise(list(pop))
    world['plantsNoEconomy'] = report['plants_in_no_economy']
    summary = {'levels': LEVELS, 'reachKm': reach_km, 'world': world, 'regions': regions, 'economies': economies}

    sizes = {'summary.json': dump('summary.json', summary), 'plants.json': dump('plants.json', plants),
             'cities.json': dump('cities.json', cities), 'grid/*.bin': grid_bytes, 'city/*.bin': tile_bytes}

    # ── Checks (scripts/validation_treatment.json, read by qa/treatment.mjs) ─
    ldc = [k for k, v in countries.items() if v.get('ldc') and k in pop]
    report.update({
        'plants_counted': len(hw), 'plants_by_level': world['plants'],
        'world': {k: world[k] for k in ('pop', 'served', 'share', 'by', 'q', 'far', 'farPop')},
        'regions': {r: {'share': v['share'], 'plants': sum(v['plants'])} for r, v in regions.items()},
        'ldc': summarise(ldc) | {'economies': len(ldc), 'with_a_plant': sum(1 for k in ldc if k in by_iso.groups)},
        'economies_with_people': len(pop), 'economies_with_a_plant': sum(1 for k in pop if k in by_iso.groups),
        'spot_share': {k: economies[k]['share'] for k in ('DZA', 'ETH', 'DEU', 'USA', 'IND', 'BRA', 'NGA', 'CHN')},
        # the share of people with no plant on record within reach_km (GHS-POP cells of 30")
        'far': {'km': reach_km, 'world': world['far'], 'regions': {r: v['far'] for r, v in regions.items()},
                'spot': {k: economies[k]['far'] for k in ('DZA', 'ETH', 'DEU', 'USA', 'IND', 'BRA', 'NGA', 'CHN')}},
        'cities': len(uc), 'cities_in_no_economy': int(uc.iso.isna().sum()),
        'cities_1m_without_a_plant_in_reach': int(((uc['pop'] >= 1e6) & (uc.n == 0)).sum()),
        'grid_cells': sum(v['cells'] for v in grid.values()),
        'city_windows': {'cities': len(tiles), 'cells': tile_cells}, 'bytes': sizes,
    })
    with open(os.path.join(HERE, 'validation_treatment.json'), 'w', encoding='utf-8', newline='\n') as f:
        json.dump(report, f, ensure_ascii=False, indent=1)
    print(json.dumps(report, ensure_ascii=False, indent=1))


if __name__ == '__main__':
    sys.exit(main())
