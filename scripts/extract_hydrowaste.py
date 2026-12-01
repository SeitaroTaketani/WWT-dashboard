"""Reduces HydroWASTE v1.0 (58,502 wastewater treatment plants, ~9 MB CSV) to the columns the treatment page uses:
data/raw/hydrowaste_v10.csv.gz. Every plant is kept; scripts/process_treatment.py decides which ones count.

Usage:  python scripts/extract_hydrowaste.py <HydroWASTE_v10.csv>
Source: Ehalt Macedo et al. (2022), Earth Syst. Sci. Data 14, 559-577, doi:10.5194/essd-14-559-2022;
        data https://figshare.com/articles/dataset/HydroWASTE_version_1_0/14847786 (CC BY 4.0)
"""
import os
import sys

import pandas as pd

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(REPO, 'data', 'raw', 'hydrowaste_v10.csv.gz')
COLS = ['WASTE_ID', 'CNTRY_ISO', 'LAT_WWTP', 'LON_WWTP', 'QUAL_LOC', 'STATUS', 'POP_SERVED', 'QUAL_POP',
        'LEVEL', 'QUAL_LEVEL']


def main(path):
    df = pd.read_csv(path, encoding='latin-1', usecols=COLS, low_memory=False)[COLS]
    df.to_csv(OUT, index=False, compression={'method': 'gzip', 'mtime': 0})
    print(f'{len(df):,} plants -> {OUT} ({os.path.getsize(OUT) / 1e6:.1f} MB)')


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
