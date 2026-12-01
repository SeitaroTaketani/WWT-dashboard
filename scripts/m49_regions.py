"""Continents (UNSD M49) for the economies that UNCTAD's classification (public/data/country_classification.json)
leaves without a region: small states and territories, plus Palestine and Macao. Used by process_wwt.py (countries.json,
so the Monitor's region views, colours and filters include them) and process_treatment.py (the treatment page's regions).
The names are UNCTAD's five regions, as in country_classification.json."""

M49_CONTINENT = {
    'Africa': 'CPV MYT REU SHN STP SYC IOT ATF',
    'Americas': 'ABW AIA ATG BES BLM BMU CUW CYM DMA FLK GLP GUF KNA LCA MSR MTQ SPM SXM TCA VCT VGB VIR BVT SGS',
    'Asia': 'MAC PSE',
    'Europe': 'AND FRO GIB IMN LIE MCO SMR VAT',
    'Oceania': 'ASM COK FSM GUM KIR MHL MNP NIU NRU PLW PYF TKL TON TUV WLF WSM CCK CXR HMD NFK PCN UMI',
}
FALLBACK_REGION = {iso: reg for reg, s in M49_CONTINENT.items() for iso in s.split()}
