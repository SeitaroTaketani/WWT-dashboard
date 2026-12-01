"""Reduces the GHS Urban Centre Database 2025 (JRC GHS-UCDB R2024A V1.2, theme "general characteristics", ~7 MB zip)
to one row per urban centre: data/raw/ghs_ucdb_2025.csv (name, country as the database names it, centroid, area,
population 2025, capital).

Usage:  python scripts/extract_ucdb.py <GHS_UCDB_THEME_GENERAL_CHARACTERISTICS_GLOBE_R2024A.gpkg>
Source: https://human-settlement.emergency.copernicus.eu/ghs_ucdb_2024.php (CC BY 4.0),
        doi:10.2905/1a338be6-7eaf-480c-9664-3a8ade88cbcd
"""
import os
import sqlite3
import sys

import numpy as np
import pandas as pd

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(REPO, 'data', 'raw', 'ghs_ucdb_2025.csv')
LAYER = 'GHSL_UCDB_THEME_GENERAL_CHARACTERISTICS_GLOBE_R2024A'
R = 6378137.0   # World Mollweide (ESRI:54009): spherical formulas on the WGS 84 semi-major axis


def mollweide_to_lonlat(x, y):
    """The centroid columns are World Mollweide metres despite their names (Apia: -16907129, -1704474)."""
    t = np.arcsin(np.clip(y / (np.sqrt(2) * R), -1, 1))
    lat = np.degrees(np.arcsin((2 * t + np.sin(2 * t)) / np.pi))
    lon = np.degrees(np.pi * x / (2 * np.sqrt(2) * R * np.cos(t)))
    return lon, lat


def main(path):
    con = sqlite3.connect(f'file:{path}?mode=ro', uri=True)
    q = f"""SELECT a.ID_UC_G0 AS id, a.GC_UCN_MAI_2025 AS name, a.GC_CNT_UNN_2025 AS country,
                   b.GC_UCC_LON_2025 AS lon, b.GC_UCC_LAT_2025 AS lat,
                   a.GC_UCA_KM2_2025 AS area_km2, a.GC_POP_TOT_2025 AS pop, a.GC_UCM_CAP AS capital
            FROM "{LAYER}" a JOIN UC_centroids b ON a.ID_UC_G0 = b.ID_UC_G0 ORDER BY a.ID_UC_G0"""
    df = pd.read_sql_query(q, con)
    lon, lat = mollweide_to_lonlat(df.lon.to_numpy(), df.lat.to_numpy())
    df['lon'] = np.round(lon, 4)
    df['lat'] = np.round(lat, 4)
    df['pop'] = df['pop'].round().astype('int64')
    df.to_csv(OUT, index=False, encoding='utf-8', lineterminator='\n')
    print(f'{len(df):,} urban centres -> {OUT} ({os.path.getsize(OUT) / 1e6:.2f} MB)')


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
