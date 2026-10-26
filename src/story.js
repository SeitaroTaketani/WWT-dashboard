// The story: the message in chapters told over the full-screen map, then the way into the explorer.
// It is the first screen (a link with a view in its hash opens the explorer directly). Scrolling moves from chapter to
// chapter; each chapter sets one map scene (layer, camera, walls). Every figure is computed here from the loaded data
// for the reference view (all 16 goods, MFN, latest year, world), so the words always match the dashboard.
// The story points at groups (need quarters, the least developed countries), never at a single economy.
import * as d3 from 'd3';
import { CONFIG, STATE, TARIFF_SCALE, HS_SHORT, tariffColor } from './config.js';
import { Data } from './data.js';
import { matrixHTML } from './matrix.js';
import { Map3D } from './map3d.js';
import { prefersReducedMotion } from './motion.js';
import { initSearch } from './search.js';

const $ = (id) => document.getElementById(id);
const money = (v) => (v >= 1e9 ? `$${(v / 1e9).toFixed(v >= 1e11 ? 0 : 1)} billion` : `$${(v / 1e6).toFixed(v >= 1e8 ? 0 : 1)} million`);
const pct = (v, d = 1) => `${v.toFixed(d)}%`;
const share = (v) => `${Math.round(v)}%`;
// Figures that count up when their chapter comes in: data-n = value, data-f = format
const num = (v, f, txt) => `<span class="st-n" data-n="${v}" data-f="${f}">${txt}</span>`;
const FMT = {
    x: (v) => `${v.toFixed(1)}×`,
    usd2: (v) => `$${v.toFixed(2)}`,
    mn: (v) => `$${Math.round(v / 1e6)} million`,
    bn0: (v) => `$${Math.round(v / 1e9)} billion`,
    pct0: (v) => `${Math.round(v)}%`,
    pct1: (v) => `${v.toFixed(1)}%`,
    int: (v) => `${Math.round(v)}`,
};

export const Story = {
    init({ onExplore, onSelect, onMethodology }) {
        this.onExplore = onExplore;
        this.onSelect = onSelect;
        this.onMethodology = onMethodology;
        this.el = $('story');
        this.scroller = this.el.querySelector('.st-scroll');
        this.el.querySelectorAll('.st-top [data-st-explore]').forEach(b => b.addEventListener('click', () => this.onExplore()));
        this.el.querySelectorAll('.st-top [data-st-method]').forEach(b => b.addEventListener('click', () => this.onMethodology()));
        this.scroller.addEventListener('scroll', () => {
            if (this._raf) return;
            this._raf = requestAnimationFrame(() => { this._raf = null; this._progress(); });
        }, { passive: true });
        window.addEventListener('resize', () => { if (this.isOpen()) this._scene(this.step, false); });
        document.addEventListener('keydown', (e) => {
            if (!this.isOpen() || e.target.closest('input, select, textarea')) return;
            const go = { ArrowDown: 1, PageDown: 1, ' ': 1, ArrowUp: -1, PageUp: -1 }[e.key];
            if (go) { e.preventDefault(); this.goTo(Math.max(0, Math.min(this.steps.length - 1, (this.step ?? 0) + go))); }
        });
    },

    isOpen() { return document.body.classList.contains('story'); },

    // Opens on the first chapter. `saved` is the explorer state to give back on the way out (null = the reference view).
    open() {
        this._saved = this.isOpen() ? this._saved : {
            year: STATE.year, product: STATE.product, region: STATE.region, lens: STATE.lens, tab: STATE.tab, want3d: STATE.want3d,
            focusedIso: STATE.focusedIso, exp: STATE.selectedExporters, imp: STATE.selectedImporters,
        };
        // the story draws the map itself (lens 'story': need on the ground, circles = duties coloured by tariff)
        Object.assign(STATE, {
            year: CONFIG.defaultYear, product: 'all', duty: 'MFN', region: 'Global', importerNeed: 'all', lens: 'story', tab: 'map',
            flowMetric: 'duty', arcColor: 'rate', focusedIso: null, selectedExporters: new Set(), selectedImporters: new Set(),
        });
        Map3D.setGroundMode('need');
        Map3D.setFocus(null);
        document.body.classList.add('story');
        Map3D.resize();            // the map is full width now: the camera framing below needs the new frustum
        history.replaceState(null, '', location.pathname + location.search);   // a reload comes back to the story
        this.step = null;
        this._build();
        this.scroller.scrollTop = 0;
        this._mark(0);
    },

    close() {
        const s = this._saved || {};
        document.body.classList.remove('story');
        delete document.body.dataset.chapter;
        Map3D.resize();
        Object.assign(STATE, {
            year: s.year ?? CONFIG.defaultYear, product: s.product ?? 'all', duty: 'MFN', region: s.region ?? 'Global',
            lens: s.lens && s.lens !== 'story' ? s.lens : 'tariffs', tab: s.tab ?? 'map', want3d: !!s.want3d,
            importerNeed: 'all', focusedIso: s.focusedIso ?? null,
            selectedExporters: s.exp ?? new Set(), selectedImporters: s.imp ?? new Set(),
        });
        Map3D.setEmphasis(null);
        Map3D.setNodesVisible(true);
        Map3D.setHoverArcs([]);
        Map3D.setFocus(STATE.focusedIso);
        this._saved = null;
    },

    goTo(i) {
        const el = this.steps[i];
        if (el) el.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
    },

    // ── The figures ────────────────────────────────────────────────────
    _facts() {
        const water = STATE.water;
        const q3 = Data.highNeedThreshold();
        const high = Object.keys(water).filter(iso => water[iso].without >= q3);
        const highSet = new Set(high);
        let imp = 0, impHi = 0, duty = 0, dutyHi = 0;
        for (const d of STATE.allFlows) {
            imp += d.value; duty += d.duty ?? 0;
            if (highSet.has(d.importer)) { impHi += d.value; dutyHi += d.duty ?? 0; }
        }

        // Median tariff by need quartile (equal-count quarters of the economies with both figures, as in the pipeline's check)
        const q = Data.needTariffQuartiles();
        const needs = q.pts.map(p => p.need).sort(d3.ascending);
        const e = [0.25, 0.5, 0.75].map(k => d3.quantileSorted(needs, k));
        const bin = (n) => (n <= e[0] ? 0 : n <= e[1] ? 1 : n <= e[2] ? 2 : 3);
        const stairs = [0, 1, 2, 3].map(k => d3.median(q.pts.filter(p => bin(p.need) === k), p => p.tariff));
        stairs[0] = q.lowMedian; stairs[3] = q.highMedian;      // the same two figures as the KPI strip

        // The story speaks of groups, never of one economy: an economy's own figures are in the explorer, where the reader picks it.
        // The "high need · high tariff" group (the dashboard's scatter): need at least the top-quarter cut-off, tariff above the
        // median economy. Compared with the best-access quarter (the same cut as the duties per $100 below).
        const b = Data.burden();
        const hh = b.pts.filter(p => p.need >= b.needHigh && p.tariff > b.tariffHigh);
        const highT = b.pts.filter(p => p.need >= b.needHigh);
        const lowT = b.pts.filter(p => p.need <= Data.lowNeedThreshold());
        const exceptions = highT.filter(p => p.tariff <= b.tariffHigh).sort((a, c) => a.tariff - c.tariff);
        const group = {
            pts: b.pts, hh, n: hh.length, of: highT.length, nLow: lowT.length, lowAbove: lowT.filter(p => p.tariff > b.tariffHigh).length,
            africa: hh.filter(p => STATE.countries[p.iso]?.region === 'Africa').length,
            ldc: hh.filter(p => STATE.countries[p.iso]?.ldc).length,
            exceptions, needHigh: b.needHigh, tariffHigh: b.tariffHigh,
        };

        // The least developed countries (the UN group, all of them): their tariffs and need
        const ldcIsos = Object.keys(STATE.countries).filter(iso => STATE.countries[iso].ldc);
        const ldcT = ldcIsos.filter(iso => STATE.tariffView[iso]), ldcW = ldcIsos.filter(iso => water[iso]);
        const ldc = {
            isos: ldcIsos, n: ldcIsos.length, nT: ldcT.length, above: ldcT.filter(iso => STATE.tariffView[iso].value > b.tariffHigh).length,
            nW: ldcW.length, majority: ldcW.filter(iso => water[iso].without >= 50).length,
        };

        // Duties actually paid on every $100 imported (estimated duties ÷ imports, all partners): the burden, by group
        const tot = Data.importerTotals();
        const lowSet = Object.keys(water).filter(iso => water[iso].without <= Data.lowNeedThreshold());
        const per = { world: Data.dutyPer100(Object.keys(tot)), high: Data.dutyPer100(high), low: Data.dutyPer100(lowSet), ldc: Data.dutyPer100(ldcIsos) };
        // How concentrated the highest-need duties are: the two largest payers' share, and what the others pay
        const payers = high.filter(iso => tot[iso]).sort((a, c) => tot[c].duty - tot[a].duty);
        const conc = { top2: d3.sum(payers.slice(0, 2), iso => tot[iso].duty) / per.high.duty * 100, rest: Data.dutyPer100(payers.slice(2)), nRest: payers.length - 2 };
        // What they would pay at the rate of the best-access economies
        const atLow = per.high.value * (per.high.per100 - per.low.per100) / 100;

        // Who has no estimate: drawn hatched
        const noData = Object.keys(STATE.walls).filter(iso => !water[iso]);

        // Products: the parts lines where access is least, against their machines; the parts line with the widest gap goes on the map
        const mx = Data.productMatrix();
        const rows = mx.flatMap(g => g.rows.map(r => ({ ...r, group: g.group })));
        const parts = rows.filter(r => r.part).map(r => {
            const machines = rows.filter(m => m.group === r.group && !m.part).map(m => m.cells[3]).filter(v => v != null);
            return { ...r, least: r.cells[3], best: r.cells[0], machines: d3.median(machines) };
        });
        const partWide = parts.slice().sort((a, c) => (c.least - c.best) - (a.least - a.best))[0];

        // Imports of every year: the world (v) and the highest-need economies (h)
        let years = null;
        if (STATE.trend) {
            const idx = Data.productIndices('all'), n = STATE.products.hs.length;
            const sum = (isos, yi) => {
                let v = 0;
                for (const iso of isos) { const rec = STATE.trend[iso]; if (rec) for (const k of idx) v += rec[0][yi * n + k]; }
                return v;
            };
            const all = Object.keys(STATE.trend);
            years = CONFIG.years.map((y, yi) => ({ y, v: sum(all, yi), h: sum(high, yi) }));
        }
        const growth = years && { world: years.at(-1).v / years[0].v, high: years.at(-1).h / years[0].h };
        return {
            year: STATE.year, q3, high, nHigh: high.length,
            majority: Object.values(water).filter(w => w.without >= 50).length,
            highAfrica: high.filter(iso => STATE.countries[iso]?.region === 'Africa').length,
            highLdc: high.filter(iso => STATE.countries[iso]?.ldc).length,
            imp, impHi, duty, dutyHi, impShare: impHi / imp * 100, dutyShare: dutyHi / duty * 100,
            stairs, gap: q.highMedian / q.lowMedian, median: TARIFF_SCALE.median, nPts: q.n,
            years, growth, per, conc, atLow, ldc,
            noData, nMap: Object.keys(STATE.walls).length, nWater: Object.keys(water).length,
            mx, parts, partWide, group,
        };
    },

    // ── Chapters ───────────────────────────────────────────────────────
    _build() {
        const f = this.f = this._facts();
        const y0 = f.years?.[0];
        const times = (v) => (v >= 1.9 && v < 2.1 ? 'twice' : `${v.toFixed(1)} times`);
        // Each chapter: the finding and what it means as the headline, then one line on why it matters (.st-why), then the evidence.
        // Groups only: the story names no economy.
        const ch = [
            {   // 0 · the claim
                kind: 'claim', cls: 'st-hero', html: `
                <p class="st-eyebrow">Trade in water and wastewater treatment equipment · ${f.year}</p>
                <h1>Where water is least safe, the tools to make it safe face the <span class="c-hi">highest tariffs</span></h1>
                <p class="st-lead">Pumps, filters, aerators and meters for treating water cross borders worth ${num(f.imp, 'bn0', money(f.imp))} a year.
                    The economies that need them most apply the highest tariffs on them: a cost on the way to safe drinking water for all by 2030 (SDG 6.1).</p>
                <div class="st-nums">
                    <div><b>${num(f.gap, 'x', FMT.x(f.gap))}</b><span>higher median tariff where the need for safe water is greatest</span></div>
                    <div><b class="c-duty">${num(f.per.high.per100, 'usd2', FMT.usd2(f.per.high.per100))}</b><span>in duties on every $100 of equipment the highest-need economies import, against ${FMT.usd2(f.per.low.per100)} where access is best</span></div>
                    <div><b class="c-duty">${num(f.dutyHi, 'mn', money(f.dutyHi))}</b><span>in duties paid in ${f.year} by the ${f.nHigh} highest-need economies</span></div>
                </div>
                <div class="st-cta">
                    <button class="st-down" type="button" data-st-next>Scroll to see the evidence <span aria-hidden="true">↓</span></button>
                    <button class="btn-line" type="button" data-st-explore>Skip to the data <span aria-hidden="true">→</span></button>
                </div>` },
            {   // 1 · need
                kind: 'need', title: 'Safe drinking water', html: `
                <h2>In ${num(f.majority, 'int', f.majority)} economies, most people still lack safely managed drinking water</h2>
                <p class="st-why">This is where water treatment equipment does the most good, and where its price matters most.</p>
                <p>Safely managed means water on the premises, available when needed and free from contamination.
                    Coloured on the map: the ${f.nHigh} economies where at least ${pct(f.q3, 0)} of the population go without it.
                    ${f.highAfrica} of them are in Africa; ${f.highLdc} are least developed countries.
                    WHO/UNICEF report an estimate for ${f.nWater} of the ${f.nMap} economies on the map; the other ${f.noData.length}, hatched, cannot be counted here.</p>
                <div class="st-key"><span class="st-ramp">${CONFIG.need.colors.slice(3).map(c => `<i style="background:${c}"></i>`).join('')}</span>
                    <span>${pct(f.q3, 0)} to 100% without safely managed drinking water</span>
                    <span class="st-hatch"></span><span>no estimate</span></div>` },
            {   // 2 · trade
                kind: 'trade', title: 'The trade', html: `
                <h2>${f.growth ? `The highest-need economies import ${times(f.growth.high)} as much of this equipment as in ${y0.y}` : 'The trade in water treatment equipment keeps growing'}</h2>
                ${f.growth ? `<p class="st-why">${f.growth.high > f.growth.world ? `Faster than the world (${f.growth.world.toFixed(1)} times): every` : 'Every'} point of tariff weighs on a growing bill.</p>` : ''}
                <p>World imports of the 16 goods tracked here reached ${num(f.imp, 'bn0', money(f.imp))} in ${f.year}${y0 ? `, against ${money(y0.v)} in ${y0.y}` : ''}.</p>
                <div class="st-chart" id="st-spark"></div>
                <div class="st-key"><svg width="38" height="10" aria-hidden="true"><path d="M1 5 H19" stroke="${CONFIG.arcRate.colors[0]}" stroke-width="2.5"/><path d="M19 5 H37" stroke="${CONFIG.arcRate.colors[3]}" stroke-width="5.5"/></svg>
                    <span>Arcs run from the supplier to the importing region, as wide as the trade; they turn orange where the tariff is added</span></div>` },
            {   // 3 · tariffs
                kind: 'walls', title: 'The tariff walls', html: `
                <h2>Where water is least safe, tariffs are ${num(f.gap, 'x', FMT.x(f.gap))} as high</h2>
                <p class="st-why">Unlike rainfall or geography, a tariff is a policy choice.</p>
                <p>Each economy is walled in by its tariff on this equipment: the higher the wall, the higher the tariff,
                    <span class="c-hi">red</span> above the ${pct(f.median)} median and <span class="c-lo">blue</span> below.
                    Sorted into four equal groups by access to safe water, the median tariff climbs at every step.</p>
                <div class="st-chart st-stairs">${this._stairs(f)}</div>
                <p class="st-foot">Where access is lowest, the median tariff is ${num(f.gap, 'x', FMT.x(f.gap))} that where it is highest (${f.nPts} economies with both figures).</p>` },
            f.group.n && {   // 4 · who they are: the high need · high tariff economies
                kind: 'group', title: `${f.group.n} economies`, html: `
                <h2>For the highest-need economies, high tariffs are the rule: ${num(f.group.n, 'int', f.group.n)} of ${f.group.of}</h2>
                <p class="st-why">Among the ${f.group.nLow} economies with the best access, only ${f.group.lowAbove} tariff${f.group.lowAbove === 1 ? ' is' : 's are'} that high.</p>
                <p>Each dot is an economy: across, the share of its population without safely managed drinking water; up, its MFN tariff on this equipment.
                    Top right: at least ${pct(f.group.needHigh, 0)} without, and a tariff above the ${pct(f.group.tariffHigh)} median.
                    ${f.group.africa} of these ${f.group.n} economies are in Africa and ${f.group.ldc} are least developed countries.</p>
                <div class="st-chart st-scatter">${this._scatter(f)}</div>
                <p class="st-foot">${f.group.exceptions.length ? `${f.group.exceptions.length} of the highest-need economies keep their tariff at or below the median: high need does not have to mean high tariffs. ` : ''}On the map: the highest-need economies, circles = duties paid, coloured by tariff.</p>` },
            f.partWide && {   // 5 · products: parts are taxed like the machines they keep running
                kind: 'parts', title: 'Spare parts', html: `
                <h2>${this._partsHead(f)}</h2>
                <p class="st-why">Spare parts keep water systems running: the tariff is paid again on every repair.</p>
                <p>${this._partsText(f)}</p>
                <div class="st-chart">${matrixHTML(f.mx)}</div>
                <p class="st-foot">Median MFN tariff on each product, by quarter of economies sorted by access to safe drinking water.
                    On the map: the tariff walls for ${(HS_SHORT[f.partWide.code] || '').toLowerCase()} (HS ${f.partWide.code}).</p>` },
            f.per.ldc && {   // 6 · the least developed countries, in money actually paid
                kind: 'ldc', title: 'Least developed countries', html: `
                <h2>The least developed countries pay ${num(f.per.ldc.per100, 'usd2', FMT.usd2(f.per.ldc.per100))} in duties on every $100 of this equipment</h2>
                <p class="st-why">That is $1 of every $${Math.round((100 + f.per.ldc.per100) / f.per.ldc.per100)} they spend on it:
                    ${times(f.per.ldc.per100 / f.per.low.per100)} the rate where access to safe water is best.</p>
                <p>In ${f.year}, the ${f.ldc.n} least developed countries paid an estimated <b class="c-duty">${money(f.per.ldc.duty)}</b> in duties on ${money(f.per.ldc.value)} of imports.
                    ${f.ldc.above} of the ${f.ldc.nT} with tariff data apply more than the ${pct(f.median)} median; in ${f.ldc.majority} of the ${f.ldc.nW} with an estimate, most people lack safely managed water.</p>
                <div class="st-chart st-ladder">${this._ladder(f)}</div>
                <p class="st-foot">Duties on every $100 = estimated duties ÷ the value of imports (actual trade, MFN tariffs).
                    On the map: the least developed countries, circles = duties paid, coloured by tariff.</p>` },
            {   // 7 · who pays
                kind: 'pays', title: 'Who pays', html: `
                <h2>The highest-need economies pay ${times(f.dutyShare / f.impShare)} their share of the duties</h2>
                <p class="st-why">At the best-access rate (${FMT.usd2(f.per.low.per100)} on every $100), they would pay ${money(f.atLow)} less a year.</p>
                <p>In ${f.year}, the ${f.nHigh} highest-need economies paid an estimated <b class="c-duty">${money(f.dutyHi)}</b> in duties on this equipment.</p>
                <div class="st-chart st-shares">${this._shares(f)}</div>
                <p class="st-foot">Two large importers account for ${share(f.conc.top2)} of these duties; the other ${f.conc.nRest} pay ${FMT.usd2(f.conc.rest.per100)} on every $100.</p>
                <div class="st-key"><span class="st-dot"></span><span>Circles: duties paid by each importer, coloured by its tariff. Arcs: the 15 largest duty-paying corridors into the highest-need economies.</span></div>` },
            {   // 8 · the way in: the reader's own economy
                kind: 'end', cls: 'st-end', html: `
                <h2>What does the tariff cost your economy?</h2>
                <p>Find an economy to see its need, its tariffs, the duties it pays and who supplies it, from ${CONFIG.years[0]} to ${f.year}.</p>
                <div class="search st-search">
                    <input id="st-search-input" type="search" placeholder="Find an economy…" autocomplete="off" aria-label="Find an economy" aria-controls="st-search-list" aria-expanded="false">
                    <ul id="st-search-list" class="search-list hidden" role="listbox"></ul>
                </div>
                <div class="st-cta">
                    <button class="st-btn" type="button" data-st-explore>Explore the data <span aria-hidden="true">→</span></button>
                    <button class="btn-line" type="button" data-st-method>Methodology</button>
                </div>
                <p class="st-src"><strong>Source:</strong> UNCTAD calculations based on UN Comtrade, WITS/TRAINS (MFN tariffs, latest year)
                    and WHO/UNICEF JMP 2024. Duties are estimated as trade value × the importer's MFN tariff on each product; intra-EU trade is duty-free.</p>` },
        ].filter(Boolean);
        this.chapters = ch;
        const n = ch.length - 2;      // numbered chapters (not the claim, not the way in)
        this.scroller.innerHTML = ch.map((c, i) => `<article class="st-step ${c.cls || ''}" data-step="${i}" data-kind="${c.kind}">
                <div class="st-text">${c.title ? `<p class="st-count"><b>${i}</b> / ${n} · ${c.title}</p>` : ''}${c.html}</div>
            </article>`).join('');
        this.steps = [...this.scroller.querySelectorAll('.st-step')];
        this.scroller.querySelectorAll('[data-st-explore]').forEach(b => b.addEventListener('click', () => this.onExplore()));
        this.scroller.querySelectorAll('[data-st-method]').forEach(b => b.addEventListener('click', () => this.onMethodology()));
        this.scroller.querySelector('[data-st-next]')?.addEventListener('click', () => this.goTo(1));
        initSearch('st-search-input', 'st-search-list', (iso) => this.onSelect(iso));
        this.el.querySelector('.st-bars').innerHTML = ch.map((c, i) => `<button type="button" data-go="${i}" aria-label="${i === 0 ? 'Start' : i === ch.length - 1 ? 'Explore the data' : `Chapter ${i}: ${c.title}`}"></button>`).join('');
        this.el.querySelectorAll('.st-bars [data-go]').forEach(b => b.addEventListener('click', () => this.goTo(+b.dataset.go)));
        this._spark();
        // The trade chapter needs every year: fill it in when the totals arrive (the reader stays where they are)
        if (!STATE.trend) Data.loadTrend().then(() => {
            if (!this.isOpen()) return;
            const s = this.step, top = this.scroller.scrollTop;
            this._build();
            this.scroller.scrollTop = top;
            this.step = null;
            this._mark(s ?? 0, false);
        });
    },

    // Median tariff by need quarter, as four steps
    _stairs(f) {
        const max = Math.max(...f.stairs) * 1.08;
        const labels = ['Best access', '', '', 'Least access'];
        return `<div class="sb-row">${f.stairs.map((v, i) => `<div class="sb">
                <span class="sb-v" style="color:${v > f.median ? '#ab1d37' : '#1f72ad'}">${pct(v)}</span>
                <span class="sb-bar"><i style="height:${(v / max * 100).toFixed(1)}%;background:${tariffColor(v)}"></i></span>
                <span class="sb-l">${labels[i] || `${['', '2nd', '3rd'][i]} quarter`}</span></div>`).join('')}</div>`;
    },

    // Duties paid on every $100 imported, by group: the best-access quarter, the world, the highest-need economies, the LDCs
    _ladder(f) {
        const rows = [
            ['Economies with the best access', f.per.low, ''],
            ['World', f.per.world, ''],
            [`The ${f.nHigh} highest-need economies`, f.per.high, ''],
            ['Least developed countries', f.per.ldc, 'on'],
        ].filter(r => r[1]);
        const max = Math.max(...rows.map(r => r[1].per100));
        return rows.map(([l, v, cls]) => `<div class="ld ${cls}" title="${money(v.duty)} in duties on ${money(v.value)} of imports, ${f.year}"><span class="ld-l">${l}</span>
            <span class="ld-b"><i style="width:${(v.per100 / max * 100).toFixed(1)}%;background:${CONFIG.arcRate.colors[cls ? 4 : 3]}"></i></span>
            <span class="ld-v">$${v.per100.toFixed(2)}</span></div>`).join('');
    },

    // Need (across) against tariff (up), one dot per economy. The group's corner is outlined; no economy is named
    // (each dot's name is in its tooltip).
    _scatter(f) {
        const g = f.group, W = 420, H = 250, m = { l: 34, r: 10, t: 22, b: 30 }, YMAX = 25;
        const x = d3.scaleLinear().domain([0, 100]).range([m.l, W - m.r]);
        const y = d3.scaleLinear().domain([-1, YMAX]).range([H - m.b, m.t]);
        const yOf = (p) => y(Math.min(p.tariff, YMAX));
        const hhSet = new Set(g.hh.map(p => p.iso));
        const dots = g.pts.slice().sort((a, c) => a.need - c.need).map((p, i) => `<circle class="sc-d${hhSet.has(p.iso) ? ' hh' : ''}"
            cx="${x(p.need).toFixed(1)}" cy="${yOf(p).toFixed(1)}" r="${hhSet.has(p.iso) ? 4 : 3.2}" fill="${tariffColor(p.tariff)}" style="--i:${i}"><title>${Data.name(p.iso)}: ${pct(p.need, 0)} without, tariff ${pct(p.tariff)}</title></circle>`).join('');
        const ticks = (vals, fn) => vals.map(fn).join('');
        return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Scatter of ${g.pts.length} economies: share without safely managed drinking water against MFN tariff. ${g.n} are in the high need and high tariff corner.">
            <g class="sc-ax">${ticks([0, 5, 10, 15, 20, 25], v => `<line x1="${m.l}" x2="${W - m.r}" y1="${y(v)}" y2="${y(v)}"/><text x="${m.l - 6}" y="${y(v) + 3.5}" text-anchor="end">${v}%</text>`)}
                ${ticks([0, 25, 50, 75, 100], v => `<text x="${x(v)}" y="${H - m.b + 15}" text-anchor="middle">${v}%</text>`)}
                <text x="${W - m.r}" y="${H - 2}" text-anchor="end">without safely managed drinking water →</text>
                <text x="${m.l - 30}" y="${m.t - 10}">↑ MFN tariff</text></g>
            <line class="sc-med" x1="${m.l}" x2="${W - m.r}" y1="${y(g.tariffHigh)}" y2="${y(g.tariffHigh)}"/>
            <text class="sc-med-l" x="${m.l + 4}" y="${y(g.tariffHigh) - 4}">median ${pct(g.tariffHigh)}</text>
            <rect class="sc-q" x="${x(g.needHigh)}" y="${y(YMAX)}" width="${x(100) - x(g.needHigh)}" height="${y(g.tariffHigh) - y(YMAX)}"/>
            <g>${dots}</g>
            <text class="sc-q-l" x="${W - m.r - 4}" y="${y(YMAX) + 13}" text-anchor="end">${g.n} economies</text>
        </svg>`;
    },

    // Spare parts against their machines, in words chosen by the figures
    _partsHead(f) {
        const same = f.parts.every(p => p.machines == null || Math.abs(p.least - p.machines) <= 0.5);
        const more = f.parts.some(p => p.machines != null && p.least > p.machines + 0.5);
        return same ? 'Keeping equipment running is taxed like buying it new'
            : more ? 'Some spare parts are taxed more than new machines' : 'Spare parts get little relief from tariffs';
    },

    _partsText(f) {
        const byRate = d3.groups(f.parts, p => p.least).sort((a, c) => a[0] - c[0]);
        const names = (ps) => ps.map(p => (HS_SHORT[p.code] || p.code).toLowerCase()).join(', ').replace(/, ([^,]*)$/, ' and $1');
        const least = byRate.map(([v, ps]) => `${pct(v, v % 1 ? 1 : 0)} on ${names(ps)}`).join(', ');
        const bests = f.parts.map(p => p.best).filter(v => v != null);
        const lo = Math.min(...bests), hi = Math.max(...bests);
        return `Where access to safe drinking water is least, the median tariff is ${least}: as much as on the machines.
            Where access is best, parts pay ${lo === hi ? pct(lo) : `${pct(lo, lo % 1 ? 1 : 0)} to ${pct(hi)}`}.`;
    },

    // Share of world imports vs share of duties, highest-need economies
    _shares(f) {
        const row = (label, v, cls) => `<div class="sh ${cls}"><span class="sh-l">${label}</span>
            <span class="sh-b"><i style="width:${v.toFixed(1)}%"></i></span><span class="sh-v">${pct(v)}</span></div>`;
        return row(`of world imports of the equipment`, f.impShare, 'imp') + row(`of the duties paid on it`, f.dutyShare, 'duty');
    },

    // Imports of every year as a multiple of the first: the highest-need economies against the world
    _spark() {
        const el = $('st-spark');
        if (!el) return;
        const ys = this.f.years;
        if (!ys) { el.innerHTML = '<p class="st-wait">Loading the trade of every year…</p>'; return; }
        const W = 400, H = 104, m = { l: 4, r: 132, t: 10, b: 16 };
        const a = ys[0], z = ys[ys.length - 1];
        const lines = [['h', 'highest-need', 'sp-hi'], ['v', 'world', 'sp-w']].map(([k, label, cls]) => ({ label, cls, pts: ys.map(d => ({ y: d.y, r: d[k] / a[k] })) }));
        const x = d3.scaleLinear().domain([a.y, z.y]).range([m.l, W - m.r]);
        const y = d3.scaleLinear().domain([1, d3.max(lines, l => d3.max(l.pts, p => p.r))]).range([H - m.b, m.t]);
        const path = d3.line().x(p => x(p.y)).y(p => y(p.r)).curve(d3.curveMonotoneX);
        el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Imports as a multiple of ${a.y}: ${lines.map(l => `${l.label} ×${l.pts.at(-1).r.toFixed(1)}`).join(', ')}">
            <line class="sp-base" x1="${m.l}" x2="${W - m.r}" y1="${y(1)}" y2="${y(1)}"/>
            ${lines.map(l => { const e = l.pts.at(-1); return `<path class="sp-line ${l.cls}" d="${path(l.pts)}"/>
                <circle class="${l.cls}" cx="${x(e.y)}" cy="${y(e.r)}" r="3.5"/>
                <text class="sp-v ${l.cls}" x="${x(e.y) + 8}" y="${y(e.r) + 4}">×${e.r.toFixed(1)} <tspan class="sp-n">${l.label}</tspan></text>`; }).join('')}
            <text x="${x(a.y)}" y="${H - 2}" class="sp-y">${a.y} = 1</text><text x="${x(z.y)}" y="${H - 2}" class="sp-y" text-anchor="end">${z.y}</text>
        </svg>`;
    },

    // ── Scroll → chapter → scene ───────────────────────────────────────
    // The chapter whose top has passed 55% of the screen is the one that is on
    _progress() {
        const sc = this.scroller;
        const k = sc.scrollTop / Math.max(1, sc.scrollHeight - sc.clientHeight);
        this.el.style.setProperty('--st-p', Math.min(1, Math.max(0, k)).toFixed(3));
        let i = 0;
        this.steps.forEach((st, j) => { if (st.offsetTop - sc.scrollTop <= sc.clientHeight * 0.55) i = j; });
        this._mark(i);
    },

    _mark(i, animate = true) {
        if (i == null || i === this.step) return;
        this.step = i;
        this.steps.forEach((st, j) => st.classList.toggle('on', j === i));
        this.el.querySelectorAll('.st-bars [data-go]').forEach((b, j) => b.classList.toggle('on', j === i));
        if (animate) this._countUp(this.steps[i]);
        this._scene(i, animate);
    },

    _countUp(root) {
        root.querySelectorAll('.st-n').forEach(el => {
            const v = +el.dataset.n, fmt = FMT[el.dataset.f];
            if (!fmt || prefersReducedMotion()) return;
            const t0 = performance.now();
            const tick = (now) => {
                const k = d3.easeCubicOut(Math.min(1, (now - t0) / 900));
                el.textContent = fmt(v * k);
                if (k < 1) requestAnimationFrame(tick);
            };
            requestAnimationFrame(tick);
        });
    },

    // Where the text sits: a column on the left (desktop) or a sheet at the bottom (phone); the camera frames the rest
    _pads() {
        const phone = window.matchMedia('(max-width: 767px)').matches;
        const col = this.el.querySelector('.st-step:not(.st-hero) .st-text');
        const r = col?.getBoundingClientRect();
        const tall = phone && ['claim', 'end'].includes(document.body.dataset.chapter);
        return phone ? { left: 0, bottom: Math.round(window.innerHeight * (tall ? 0.66 : 0.48)), phone }
            : { left: r ? Math.round(r.right + 32) : 0, bottom: 0, phone };
    },

    // One scene per chapter. Scenes only set state and the camera; App.update draws.
    async _scene(i, animate) {
        const token = this._token = (this._token || 0) + 1;
        const app = window.App, f = this.f, kind = this.chapters[i]?.kind || 'claim';
        document.body.dataset.chapter = kind;
        const view = ['walls', 'parts'].includes(kind) ? '3d' : '2d';
        const product = kind === 'parts' ? f.partWide.code : 'all';
        const reproduct = STATE.product !== product;
        if (reproduct) { STATE.product = product; Data.computeTariffView(); Map3D.setTariffScale(); }
        STATE.flowView = { trade: 'region', pays: 'top' }[kind] || 'importers';
        STATE.importerNeed = { group: 'high', ldc: 'ldc' }[kind] || 'all';     // only the group's importers get a circle
        STATE.flowMetric = kind === 'trade' ? 'value' : 'duty';
        Map3D.setEmphasis(kind === 'need' || kind === 'group' ? f.high : kind === 'ldc' ? f.ldc.isos : null);
        Map3D.setNodesVisible(['group', 'ldc', 'pays', 'end'].includes(kind));
        const rise = view === '3d' && STATE.view !== '3d';
        if (rise) Map3D.setWallValues({}, false);                 // the walls come up out of the ground
        STATE.view = view;
        document.body.classList.toggle('view-2d', view === '2d');
        if (Map3D.mode !== view) Map3D.setMode(view, animate);
        await app.update({ walls: false });
        if (token !== this._token) return;
        if (rise || reproduct) {
            const vals = {};
            for (const [iso, t] of Object.entries(STATE.tariffView)) vals[iso] = t.value;
            Map3D.setWallValues(vals, animate && view === '3d', rise ? 1800 : 1200);
        }

        const { left, bottom, phone } = this._pads();
        const elev = view === '3d' ? 52 : 89.9;
        const box = Map3D.container.getBoundingClientRect();
        // World chapters: the west of the Americas may run under the fading edge of the veil, so the map can be larger
        const under = phone ? 0 : 150;
        const fit = Map3D.fitZoom(box.width - left + under - 24, box.height - bottom - 70, elev);
        const world = [CONFIG.geoLonOffset + 4, 6, phone ? fit * 1.25 : fit, left - under];
        const heroLeft = phone ? 0 : Math.round(this.steps[0].querySelector('.st-text').getBoundingClientRect().right);
        const cam = {
            claim: phone ? [28, 4, fit * 2.4] : [42, 6, 1.35, heroLeft - 60],      // the opening: Africa to South Asia, where need is greatest
            need: world, trade: world, pays: world, group: world, ldc: world,
            end: phone ? world : [42, 6, 1.35, heroLeft - 60],
            walls: [20, 4, phone ? 2.6 : 1.9, left],
            parts: [34, 8, phone ? 2.2 : 1.45, left],
        }[kind] || world;
        Map3D.frameLonLat(cam[0], cam[1], cam[2], cam[3] ?? left, bottom, animate, kind === 'claim' ? 2200 : 1600, elev);
    },
};
