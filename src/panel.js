// Country detail panel (SHC "insight panel" styling).
import * as d3 from 'd3';
import { CONFIG, STATE, TARIFF_SCALE, fmtUSD, fmtPct } from './config.js';
import { Data } from './data.js';

const $ = (id) => document.getElementById(id);

export const Panel = {
    init({ onClose, onSelect }) {
        this.onSelect = onSelect;
        $('panel-close-btn').addEventListener('click', onClose);
        $('panel-body').addEventListener('click', (e) => {
            const el = e.target.closest('[data-iso]');
            if (el) onSelect(el.dataset.iso);
        });
        $('panel-body').addEventListener('keydown', (e) => {
            const el = e.target.closest('[data-iso]');
            if (el && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onSelect(el.dataset.iso); }
        });
    },

    open(iso) {
        $('insight-panel').classList.add('open');
        document.body.classList.add('panel-open');
        this.render(iso);
        // The trend chart needs every year's totals; fetch them once in the background and re-render.
        if (!STATE.trend && !this._trendLoading) {
            this._trendLoading = true;
            Data.loadTrend().then(() => { if (STATE.focusedIso) this.render(STATE.focusedIso); })
                .finally(() => { this._trendLoading = false; });
        }
    },

    close() {
        $('insight-panel').classList.remove('open');
        document.body.classList.remove('panel-open');
    },

    render(iso) {
        const c = STATE.countries[iso] || { name: iso };
        $('panel-country-name').textContent = c.name;
        // What the economy is, in words separated by dots; the groups UNCTAD follows (LDC, SIDS) are navy
        const tags = [
            [c.region, 'grey'],
            [c.dev === 'north' ? 'Developed' : 'Developing', 'grey'],
            c.ldc ? ['LDC', ''] : null,
            c.sids ? ['SIDS', ''] : null,
        ].filter(t => t && t[0]);
        $('panel-country-meta').innerHTML = `<div class="tags">${tags.map(([t, cls]) => `<span class="tag ${cls}">${t}</span>`).join('')}</div>`;

        const w = STATE.water[iso];
        const idx = Data.productIndices();
        const mfn = Data.tariffFor(iso, 'MFN', idx);
        const ahs = Data.tariffFor(iso, 'AHS', idx);
        const tot = Data.countryTotals(iso);
        const na = (txt) => `<span class="na">${txt}</span>`;
        const tcls = (t) => (t ? (t.value > TARIFF_SCALE.median ? 'hi' : 'lo') : '');

        let html = this._facts([
            { cls: 'need', value: w ? fmtPct(w.without) : na('no estimate'), label: 'without safely managed drinking water', sub: w ? `urban ${fmtPct(w.urban)} · rural ${fmtPct(w.rural)}` : 'WHO/UNICEF JMP has no estimate' },
            { cls: tcls(mfn), value: mfn ? fmtPct(mfn.value) : na('no data'), label: 'MFN tariff, simple average', sub: mfn ? `${mfn.year} · ${mfn.n} HS lines` : '' },
            { cls: tcls(ahs), value: ahs ? fmtPct(ahs.value) : na('no data'), label: 'applied tariff, incl. preferences', sub: ahs ? `${ahs.year}` : '' },
            { cls: 'duty', value: tot?.duty != null ? fmtUSD(tot.duty) : na('no tariff data'), label: `est. duties paid ${STATE.year} (${STATE.duty === 'MFN' ? 'MFN' : 'applied'})`, sub: tot?.duty != null && tot.imp ? `${fmtPct(tot.duty / tot.imp * 100, 2)} of imports` : '' },
        ]);

        html += this._rankNarrative(iso, w, STATE.duty === 'MFN' ? mfn : ahs);
        html += this._tradeBlock(iso, tot);
        html += this._trend(iso, idx);
        html += this._groupBars(iso);
        html += this._suppliers(iso, tot);
        html += this._hsTable(iso);
        html += `<div class="si-foot">Goods: ${Data.productLabel()}. Tariffs: WITS/TRAINS simple averages. Trade: UN Comtrade, importer-reported with exporter mirror fallback.</div>`;
        $('panel-body').innerHTML = html;
    },

    // Key figures: a ledger of two columns ruled by hairlines; the figure is the emphasis, its words under it
    _facts(items) {
        return `<div class="facts">${items.map(i => `<div class="fact ${i.cls || ''}">
            <div class="v">${i.value}</div><div class="l">${i.label}</div>${i.sub ? `<div class="s">${i.sub}</div>` : ''}</div>`).join('')}</div>`;
    },

    _rankNarrative(iso, w, t) {
        const vals = Object.entries(STATE.tariffView).map(([k, v]) => [k, v.value]).sort((a, b) => b[1] - a[1]);
        const rank = vals.findIndex(([k]) => k === iso);
        const needVals = Object.entries(STATE.water).map(([k, v]) => [k, v.without]).sort((a, b) => b[1] - a[1]);
        const nrank = needVals.findIndex(([k]) => k === iso);
        if (rank < 0 && nrank < 0) return '';
        const parts = [];
        if (rank >= 0) parts.push(`<b>${ordinal(rank + 1)}</b> highest ${STATE.duty === 'MFN' ? 'MFN' : 'applied'} tariff of ${vals.length} economies`);
        if (nrank >= 0) parts.push(`<b>${ordinal(nrank + 1)}</b> largest water-access gap of ${needVals.length}`);
        const q = Data.needTariffQuartiles();
        let tag = '';
        if (q && w && t) {
            if (w.without >= q.q3 && t.value >= q.highMedian) tag = '<span class="si-flag">High need · high tariff</span>';
            else if (w.without >= q.q3) tag = '<span class="si-flag si-flag-soft">High need</span>';
        }
        return `<div class="si-narrative-box">${tag ? `<div>${tag}</div>` : ''}${parts.join('<br>')}</div>`;
    },

    _groupBars(iso) {
        const groups = [{ id: 'all', label: 'All 16 goods', codes: STATE.products.hs }, ...STATE.products.groups];
        const rows = groups.map(g => {
            const idx = g.codes.map(c => STATE.products.hs.indexOf(c));
            const m = Data.tariffFor(iso, 'MFN', idx), a = Data.tariffFor(iso, 'AHS', idx);
            return { g, m: m?.value, a: a?.value };
        });
        const max = Math.max(CONFIG.tariff.guides[1], d3.max(rows, r => Math.max(r.m ?? 0, r.a ?? 0)) || 0);
        const bar = (v, cls) => v == null ? '<span class="gb-na">n/a</span>'
            : `<span class="gb-bar ${cls}" style="width:${(v / max * 100).toFixed(1)}%"></span><span class="gb-val">${fmtPct(v)}</span>`;
        const active = STATE.product;
        return `<div class="si-section">
            <div class="si-label">Tariffs by technology</div>
            <div class="gb-legend"><span class="gb-key mfn"></span>MFN <span class="gb-key ahs"></span>applied</div>
            ${rows.map(r => `<div class="gb-row${(active === r.g.id || (active === 'all' && r.g.id === 'all')) ? ' active' : ''}">
                <div class="gb-name">${r.g.label}</div>
                <div class="gb-bars"><div class="gb-line">${bar(r.m, 'mfn')}</div><div class="gb-line">${bar(r.a, 'ahs')}</div></div>
            </div>`).join('')}
        </div>`;
    },

    _tradeBlock(iso, tot) {
        if (!tot) return '';
        return `<div class="si-section">
            <div class="si-label">Trade in ${STATE.year}</div>
            ${this._facts([
                { value: fmtUSD(tot.imp), label: 'imports' },
                { value: fmtUSD(tot.exp), label: 'exports' },
            ])}
        </div>`;
    },

    _trend(iso, idx) {
        const years = CONFIG.years;
        const series = Data.trendOf(iso, idx);
        if (!series) {
            return `<div class="si-section"><div class="si-label">Imports &amp; exports ${years[0]}–${years[years.length - 1]}</div><div class="si-loading">Loading trend…</div></div>`;
        }
        const W = 320, H = 70;
        const max = d3.max(series, s => Math.max(s.imp, s.exp)) || 1;
        const x = d3.scalePoint().domain(years).range([14, W - 14]);
        const y = d3.scaleLinear().domain([0, max]).range([H, 4]);
        const line = (k) => d3.line().x(s => x(s.y)).y(s => y(s[k]))(series);
        const cur = series.find(s => s.y === STATE.year);
        return `<div class="si-section">
            <div class="si-label">Imports &amp; exports ${years[0]}–${years[years.length - 1]}</div>
            <div class="si-chart-legend">
                <div class="si-legend-item"><div class="si-legend-swatch" style="background:#d58d00;height:2px"></div><span>Imports</span></div>
                <div class="si-legend-item"><div class="si-legend-swatch" style="background:#8c8279;height:2px"></div><span>Exports</span></div>
                <span class="si-legend-max">max ${fmtUSD(max)}</span>
            </div>
            <svg viewBox="0 0 ${W} ${H + 14}" width="100%" role="img" aria-label="Imports and exports trend">
                <line x1="0" x2="${W}" y1="${H}" y2="${H}" stroke="#ded9d5"/>
                <path d="${line('imp')}" fill="none" stroke="#d58d00" stroke-width="1.8"/>
                <path d="${line('exp')}" fill="none" stroke="#8c8279" stroke-width="1.5"/>
                ${cur ? `<line x1="${x(cur.y)}" x2="${x(cur.y)}" y1="0" y2="${H}" stroke="#aea29a" stroke-dasharray="2,2"/>
                <circle cx="${x(cur.y)}" cy="${y(cur.imp)}" r="3" fill="#d58d00"/><circle cx="${x(cur.y)}" cy="${y(cur.exp)}" r="3" fill="#8c8279"/>` : ''}
                ${years.filter((_, i) => i % 2 === 0).map(yr => `<text x="${x(yr)}" y="${H + 12}" text-anchor="middle" font-size="10" fill="#6e6259">${yr}</text>`).join('')}
            </svg>
        </div>`;
    },

    // Largest suppliers: a list that reads as a bar chart, the share as a pale bar behind the name (tint = flow direction)
    _suppliers(iso, tot) {
        if (!tot || !tot.imp) return '';
        const list = Object.entries(tot.suppliers).sort((a, b) => b[1] - a[1]).slice(0, 6);
        const max = list.length ? list[0][1] / tot.imp * 100 : 100;
        const cats = [...new Set(list.map(([p]) => Data.category(p, iso)))];
        return `<div class="si-section">
            <div class="si-label">Largest suppliers ${STATE.year}</div>
            <div class="si-partners">
            ${list.map(([p, v], i) => {
                const cat = Data.category(p, iso);
                const share = v / tot.imp * 100;
                return `<div class="si-partner-row row rank" data-iso="${p}" role="button" tabindex="0" style="--c:${CONFIG.flowColors[cat]}" title="${CONFIG.flowLabels[cat]} · est. duty on imports from ${Data.name(p)}: ${fmtUSD(tot.supplierDuty[p] || 0)} · click to open">
                    <span class="bar"><i style="width:${(share / max * 100).toFixed(1)}%"></i></span>
                    <span class="rk">${i + 1}</span><span class="nm">${Data.name(p)}</span><span class="vl">${fmtUSD(v)} · ${share.toFixed(0)}%</span>
                </div>`;
            }).join('')}
            </div>
            <div class="mk-l">${cats.map(k => `<span style="--c:${CONFIG.flowColors[k]}">${CONFIG.flowLabels[k]}</span>`).join('')}</div>
        </div>`;
    },

    _hsTable(iso) {
        const { hs, desc } = STATE.products;
        const m = STATE.tariffs[iso]?.MFN?.r || [], a = STATE.tariffs[iso]?.AHS?.r || [];
        const raw = STATE.flowsByYear[STATE.year] || [];
        const imp = new Array(hs.length).fill(0), duty = new Array(hs.length).fill(0);
        const rates = Data.rateVector(iso);
        for (const [e, i, vals] of raw) {
            if (i !== iso) continue;
            const free = STATE.countries[e]?.eu && STATE.countries[i]?.eu;
            vals.forEach((v, k) => { imp[k] += v; if (rates && !free) duty[k] += v * rates[k] / 100; });
        }
        const rows = hs.map((code, k) => `<tr class="${Data.productIndices().includes(k) ? '' : 'muted-row'}">
            <td title="${desc[k]}"><b>${code}</b> <span class="hs-desc">${desc[k]}</span></td>
            <td class="ar">${m[k] != null ? fmtPct(m[k]) : '—'}</td>
            <td class="ar">${a[k] != null ? fmtPct(a[k]) : '—'}</td>
            <td class="ar">${imp[k] ? fmtUSD(imp[k]) : '—'}</td>
            <td class="ar">${rates && imp[k] ? fmtUSD(duty[k]) : '—'}</td></tr>`).join('');
        return `<details class="sec"><summary><span class="st">Detail by HS code</span><span class="sh">tariffs, imports and duties, 16 lines</span></summary>
            <div class="hs-table-wrap"><table class="hs-table">
                <thead><tr><th>HS 6</th><th class="ar">MFN</th><th class="ar">AHS</th><th class="ar" title="Imports ${STATE.year}">Imports</th><th class="ar" title="Estimated duty paid ${STATE.year}">Duty</th></tr></thead>
                <tbody>${rows}</tbody>
            </table></div>
        </details>`;
    },
};

function ordinal(n) {
    const s = ['th', 'st', 'nd', 'rd'], v = n % 100;
    return n + (s[(v - 20) % 10] || s[v] || s[0]);
}
