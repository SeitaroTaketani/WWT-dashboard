"""
Reduce the UN World Population Prospects 2024 total-population file to the rows the pipeline reads.

Input : WPP2024_TotalPopulationBySex.csv.gz (UN DESA Population Division, ~17 MB), from
        https://population.un.org/wpp/downloads (CSV format > Population > Total population by sex)
Output: data/raw/wpp2024_population.csv  ISO3, Year, PopTotal (thousands), medium variant, 2010-2024,
        countries and areas only (no regions or income groups)

Usage : python scripts/extract_wpp.py <path to WPP2024_TotalPopulationBySex.csv.gz>
"""
import os
import sys

import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(os.path.dirname(HERE), 'data', 'raw', 'wpp2024_population.csv')


def main(src):
    df = pd.read_csv(src, usecols=['ISO3_code', 'LocTypeName', 'Variant', 'Time', 'PopTotal'], low_memory=False)
    df = df[(df.Variant == 'Medium') & df.ISO3_code.notna() & (df.LocTypeName == 'Country/Area')
            & df.Time.between(2010, 2024)]
    df = df.rename(columns={'ISO3_code': 'ISO3', 'Time': 'Year'})[['ISO3', 'Year', 'PopTotal']]
    df['PopTotal'] = df.PopTotal.round(3)
    df.sort_values(['ISO3', 'Year']).to_csv(OUT, index=False)
    print(f'{OUT}: {df.ISO3.nunique()} economies, {len(df)} rows')


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
