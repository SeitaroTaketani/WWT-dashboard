"""
Official UN names of countries and areas (UNSD M49 standard, English) for the pipeline.

Input : the M49 overview page saved as HTML, https://unstats.un.org/unsd/methodology/m49/overview/
        (its English table, id "downloadTableEN", holds every country or area with its M49 and ISO-alpha3 codes)
Output: data/raw/un_m49_names.csv  ISO3, M49, Name

Usage : python scripts/extract_m49.py <m49 overview page.html>
"""
import csv
import html.parser
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(os.path.dirname(HERE), 'data', 'raw', 'un_m49_names.csv')


class Table(html.parser.HTMLParser):
    """Rows of the table with id downloadTableEN, as lists of cell texts."""

    def __init__(self):
        super().__init__()
        self.on, self.rows, self.row, self.cell = False, [], None, None

    def handle_starttag(self, tag, attrs):
        if tag == 'table' and dict(attrs).get('id') == 'downloadTableEN':
            self.on = True
        if not self.on:
            return
        if tag == 'tr':
            self.row = []
        if tag in ('td', 'th'):
            self.cell = ''

    def handle_endtag(self, tag):
        if not self.on:
            return
        if tag in ('td', 'th') and self.row is not None:
            self.row.append((self.cell or '').strip())
            self.cell = None
        if tag == 'tr' and self.row is not None:
            self.rows.append(self.row)
            self.row = None
        if tag == 'table':
            self.on = False

    def handle_data(self, data):
        if self.on and self.cell is not None:
            self.cell += data


def main(src):
    t = Table()
    with open(src, encoding='utf-8') as f:
        t.feed(f.read())
    head = t.rows[0]
    ix = {h: i for i, h in enumerate(head)}
    name, m49, iso = ix['Country or Area'], ix['M49 Code'], ix['ISO-alpha3 Code']
    rows = sorted((r[iso], r[m49], r[name]) for r in t.rows[1:] if len(r) == len(head) and r[iso])
    with open(OUT, 'w', encoding='utf-8', newline='') as f:
        w = csv.writer(f, lineterminator='\n')
        w.writerow(['ISO3', 'M49', 'Name'])
        w.writerows(rows)
    print(f'{OUT}: {len(rows)} countries or areas')


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
