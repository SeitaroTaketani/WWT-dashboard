// QA: drive the main interactions and report console errors / failed assertions.
import fs from 'node:fs';
import path from 'node:path';
import { BASE_URL, SHOTS_DIR, launch } from './_browser.mjs';

const BASE = process.argv[2] || BASE_URL;
const OUT = SHOTS_DIR;
fs.mkdirSync(OUT, { recursive: true });
const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
const problems = [];
page.on('console', m => { if (m.type() === 'error') problems.push('console: ' + m.text()); });
page.on('pageerror', e => problems.push('pageerror: ' + e.message));
const flowYears = new Set();
let trendRequests = 0;
page.on('request', r => {
    const m = r.url().match(/data\/flows\/(\d{4})\.json/);
    if (m) flowYears.add(m[1]);
    if (/data\/trend\.json/.test(r.url())) trendRequests++;
});
const ok =(cond, msg) => { if (!cond) problems.push('FAIL: ' + msg); else console.log('ok  ', msg); };

await page.goto(BASE + '#y=2024&p=all&d=MFN&r=Global');     // a link with a view opens the explorer (no hash = the story)
await page.waitForFunction(() => window.__wwtReady === true, null, { timeout: 60000 });
// Colour scale centre = median economy for the default goods / measure (all 16 goods, MFN: 3.53% over 196 economies)
ok(/median 3\.5%/.test(await page.textContent('#legend-content')), 'tariff colour scale is centred on the median economy (3.5%)');
ok(!page.url().includes('v=') && !(await page.isVisible('#wall-scale')) && await page.isVisible('#view-group [data-view="2d"].active'), 'default view is 2D (no wall ruler, no v= in the link)');
// The checks below up to the 2D section run in the 3D view (walls, wall labels)
await page.click('#view-group [data-view="3d"]');
await page.waitForTimeout(1200);
const kpi = async () => page.evaluate(() => ({
    high: document.getElementById('kpi-need-high').textContent,
    low: document.getElementById('kpi-need-low').textContent,
    flows: window.__STATE.filteredFlows.length,
}));
const validation = JSON.parse(fs.readFileSync(path.join(path.dirname(OUT), '..', 'scripts', 'validation.json'), 'utf8'));
const tot2024 = await page.evaluate(async () => {
    const raw = await (await fetch('data/flows/2024.json')).json();
    return raw.reduce((a, [, , v]) => a + v.reduce((x, y) => x + y, 0), 0);
});
ok(Math.abs(tot2024 - validation.world_total_by_year['2024']) / validation.world_total_by_year['2024'] < 1e-6,
    `2024 flow total matches pipeline (${tot2024} vs ${validation.world_total_by_year['2024']})`);
const fmtB = (v) => '$' + (v / 1e9).toFixed(2) + 'B';
const fmtM = (v) => '$' + (v / 1e6).toFixed(2) + 'M';
const dutyTxt = await page.textContent('#kpi-duty');
const dutyHighTxt = await page.textContent('#kpi-duty-high');
ok(dutyTxt === fmtB(validation.duty_2024_MFN.total), `JS duty total = pipeline (${dutyTxt} vs ${fmtB(validation.duty_2024_MFN.total)})`);
ok(dutyHighTxt === fmtM(validation.duty_2024_MFN.high_need_importers), `JS high-need duty = pipeline (${dutyHighTxt} vs ${fmtM(validation.duty_2024_MFN.high_need_importers)})`);
let k = await kpi();
ok(k.high === '6.4%' && k.low === '1.2%', `global MFN quartile medians 6.4 / 1.2 (got ${k.high} / ${k.low})`);
ok(+k.flows === 0, `default 'Importers' view draws no arcs (got ${k.flows})`);
const arcsIn = () => page.evaluate(() => window.__STATE.filteredFlows.length);
await page.click('#flowview-group [data-flowview="top"]'); await page.waitForTimeout(500);
ok(await arcsIn() === 15 && page.url().includes('f=top'), `Top 15 view draws 15 arcs (${await arcsIn()})`);
await page.click('#flowview-group [data-flowview="region"]'); await page.waitForTimeout(500);
const reg = await page.evaluate(() => window.__STATE.filteredFlows.every(d => d.importerRegion));
ok(reg && await arcsIn() <= 14, `Regions view draws grouped arcs (${await arcsIn()})`);
await page.click('#flowview-group [data-flowview="all"]'); await page.waitForTimeout(500);
ok(await arcsIn() === 40, `All view: auto threshold draws 40 arcs (${await arcsIn()})`);
await page.click('#flowview-group [data-flowview="importers"]'); await page.waitForTimeout(500);
{
    const box0 = await page.locator('#map-container').boundingBox();
    const sp0 = await page.evaluate(() => window.Map3D.screenOf('IND'));
    await page.mouse.move(box0.x + sp0.x, box0.y + sp0.y + 3);
    await page.waitForTimeout(700);
    const n = await page.evaluate(() => window.Map3D.hoverArcObjects?.length || 0);
    ok(n > 0, `hovering India previews supplier arcs (${n})`);
    await page.mouse.move(5, 5);
}

// MFN only: no tariff-measure switch, and an old link with d=AHS still opens on MFN
ok(!(await page.$('#duty-group')) && await page.evaluate(() => window.__STATE.duty === 'MFN'), 'MFN only: no applied-tariff switch');

// Duties on every $100 imported (actual trade) and the product matrix in the dock
{
    const lad = await page.evaluate(() => ({
        refs: [...document.querySelectorAll('#hh-refs .ld-cost')].map(e => e.textContent),
        world: window.__Data.worldEffectiveRate(),
        rows: document.querySelectorAll('#ap-matrix .mx-r').length,
        parts: document.querySelectorAll('#ap-matrix .mx-r.part').length,
    }));
    ok(lad.refs.length === 2 && lad.refs[1] === `$${lad.world.toFixed(2)}`, `dock: duties per $100 imported, world = effective rate (${lad.refs.join(' / ')})`);
    ok(lad.rows === 16 && lad.parts === 4, `dock: product matrix has 16 products, 4 of them parts (${lad.rows}, ${lad.parts})`);
    await page.click('#ap-matrix .mx-r[data-product="842199"]');
    await page.waitForTimeout(600);
    ok(page.url().includes('p=842199') && await page.inputValue('#product-select') === '842199', 'clicking a product in the matrix shows it on the map');
    await page.click('#ap-matrix .mx-r[data-product="842199"]');      // again: back to all goods
    await page.waitForTimeout(600);
    ok(page.url().includes('p=all'), 'clicking it again goes back to all goods');
}

await page.selectOption('#product-select', 'filtration');
await page.waitForTimeout(500);
ok(page.url().includes('p=filtration'), 'deep link records product');

await page.selectOption('#region-select', 'Europe');
await page.waitForTimeout(1500);
ok(await page.textContent('#kpi-scope') === 'Europe', 'region filter updates scope KPI');
const wallLbls = await page.$$eval('.lbl-wall .lw-name', els => els.map(e => e.textContent));
ok(!wallLbls.some(n => /Algeria|Ethiopia|Brazil|Iran/.test(n)), `wall labels follow region (${wallLbls.join(', ')})`);

await page.selectOption('#year-select', '2012');
const t0y = Date.now();
await page.waitForFunction(() => location.hash.includes('y=2012'), null, { timeout: 8000 }).catch(() => {});
console.log('     year switch took', Date.now() - t0y, 'ms');
ok(page.url().includes('y=2012'), 'year select: ' + page.url().split('#')[1]);

await page.check('#need-high');
await page.waitForTimeout(600);
ok(page.url().includes('n=high') && /high-need/.test(await page.textContent('#kpi-scope')), 'high-need importer switch');
await page.uncheck('#need-high');

// Picker: choose Kenya as importer
await page.selectOption('#region-select', 'Global');
await page.click('#imp-btn');
await page.fill('#imp-search', 'Kenya');
await page.locator('#imp-list .country-option:visible').first().click();
await page.waitForTimeout(800);
const lbl = await page.textContent('#imp-label');
ok(/Kenya/.test(lbl), `importer picker selects Kenya (label: ${lbl})`);
const arcs = await page.evaluate(() => window.__STATE.filteredFlows.length);
ok(+arcs > 0, `arcs to Kenya drawn (${arcs})`);
await page.click('#imp-clear-all');
await page.waitForTimeout(500);
ok(/All Importers/.test(await page.textContent('#imp-label')), 'importer Clear resets selection');
await page.click('body', { position: { x: 5, y: 5 } });

// Country panel via deep link-free click path: use App.focusCountry
await page.evaluate(() => window.App.focusCountry('ETH'));
await page.waitForTimeout(1500);
ok(await page.textContent('#panel-country-name') === 'Ethiopia', 'panel opens for Ethiopia');
const panelTxt = await page.textContent('#panel-body');
ok(/11\.5%/.test(panelTxt) || /Filtration/.test(panelTxt), 'panel shows tariff content');
await page.screenshot({ path: path.join(OUT, 'i1-ethiopia.png') });
await page.waitForSelector('#panel-body svg[aria-label="Imports and exports trend"]', { timeout: 10000 });
ok(trendRequests === 1, `panel trend loads trend.json once (${trendRequests} request)`);
ok(flowYears.size < 15, `opening a country panel does not load every year (${flowYears.size} of 15 flows files so far)`);

// CSV downloads
const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#panel-export-btn')]);
const f = path.join(OUT, await dl.suggestedFilename());
await dl.saveAs(f);
const csv = fs.readFileSync(f, 'utf8');
ok(csv.split('\n').length > 50, `country CSV has rows (${csv.split('\n').length})`);
ok(/^2010,/m.test(csv) && /^2024,/m.test(csv), 'country CSV covers all years (years are fetched on demand for the export)');

// The precomputed trend must equal the sums of the per-year flow files (all goods and a single HS code)
const trendDiffs = await page.evaluate(async () => {
    const D = window.__Data, S = window.__STATE;
    await D.loadTrend();
    const all = D.productIndices('all'), one = D.productIndices('842121');
    const diffs = [];
    for (const [yi, y] of S.products.years.entries()) {
        const raw = await D.loadYear(y);
        for (const iso of ['ETH', 'CAN', 'USA', 'CHN', 'DEU']) {
            const sum = { all: { imp: 0, exp: 0 }, one: { imp: 0, exp: 0 } };
            for (const [e, i, vals] of raw) {
                const v = vals.reduce((a, b) => a + b, 0);
                if (i === iso) { sum.all.imp += v; sum.one.imp += vals[one[0]]; }
                if (e === iso) { sum.all.exp += v; sum.one.exp += vals[one[0]]; }
            }
            const a = D.trendOf(iso, all)[yi], b = D.trendOf(iso, one)[yi];
            if (a.imp !== sum.all.imp || a.exp !== sum.all.exp || b.imp !== sum.one.imp || b.exp !== sum.one.exp) diffs.push(`${iso} ${y}`);
        }
    }
    return diffs;
});
ok(trendDiffs.length === 0, `trend.json equals the flows sums for ETH CAN USA CHN DEU x 15 years${trendDiffs.length ? ': ' + trendDiffs.join(', ') : ''}`);
await page.click('#panel-close-btn');
await page.click('#export-btn');
const [dl2] = await Promise.all([page.waitForEvent('download'), page.click('#export-menu [data-export="countries"]')]);
await dl2.saveAs(path.join(OUT, await dl2.suggestedFilename()));
ok(true, 'countries CSV downloaded: ' + (await dl2.suggestedFilename()));

// 2D view toggle + arc metric toggle
await page.click('#view-group [data-view="2d"]');
await page.waitForTimeout(1200);
ok(!page.url().includes('v=') && !(await page.isVisible('#wall-scale')) && /colour = tariff/.test(await page.textContent('#legend-content')), '2D view: no wall ruler, circle colour = tariff in the legend');
const circleCols = await page.evaluate(() => new Set(window.Map3D.nodeGroup.children.filter(m => m.userData.iso).map(m => m.material.color.getHexString())).size);
ok(circleCols > 1, `2D circles are coloured by tariff (${circleCols} distinct colours)`);
await page.click('#display-btn');   // size / arc colour live in the Display popover
await page.click('#metric-group [data-metric="value"]');
await page.waitForTimeout(500);
ok(page.url().includes('m=value') && /size = trade/.test(await page.textContent('#legend-content')), 'size metric switches to trade value');
await page.click('#metric-group [data-metric="duty"]');
// The arc key is shown when arcs are drawn (the Importers view only previews them on hover, and says so)
ok(/Point at an economy/.test(await page.textContent('#legend-content')), 'Importers view: the legend says how to see the arcs');
await page.click('#flowview-group [data-flowview="top"]');
await page.click('#display-btn');
await page.click('#arccolor-group [data-arccolor="ns"]');
await page.waitForTimeout(400);
ok(page.url().includes('k=ns') && await page.isVisible('.legend-flows'), 'arc colour switches to N/S');
await page.click('#arccolor-group [data-arccolor="rate"]');
await page.waitForTimeout(400);
ok(await page.isVisible('.lg-arcrate'), 'arc colour = duty rate legend');
await page.click('#flowview-group [data-flowview="importers"]');
await page.click('#view-group [data-view="3d"]');
await page.waitForTimeout(1000);
ok(page.url().includes('v=3d') && await page.isVisible('#wall-scale'), '3D view: link records v=3d, wall ruler shown');
ok(!(await page.isVisible('#display-pop')), 'Display popover closes on an outside click');

// PNG map export
await page.click('#export-btn');
const [dl3] = await Promise.all([page.waitForEvent('download'), page.click('#export-menu [data-export="png"]')]);
const pngPath = path.join(OUT, 'export-' + await dl3.suggestedFilename());
await dl3.saveAs(pngPath);
ok(fs.statSync(pngPath).size > 100000, `PNG export written (${Math.round(fs.statSync(pngPath).size / 1024)} KB)`);

// Animation
await page.click('#anim-btn');
await page.waitForTimeout(4500);
const y = await page.inputValue('#year-select');
ok(+y >= 2010 && +y <= 2024, `animation advancing (year ${y})`);
await page.click('#anim-btn');

// Hover picking
await page.click('#view-reset');
await page.waitForTimeout(1500);
const box = await page.locator('#map-container').boundingBox();
const sp = await page.evaluate(() => window.Map3D.screenOf('TCD'));
await page.mouse.move(box.x + sp.x, box.y + sp.y + 4);
await page.waitForTimeout(700);
const tipVisible = await page.evaluate(() => getComputedStyle(document.getElementById('tooltip')).display !== 'none');
ok(tipVisible, 'tooltip on hover');
const tt = await page.textContent('#tooltip'); ok(/Chad/.test(tt), 'hover picks the right country (Chad): ' + tt.slice(0, 60)); await page.screenshot({ path: path.join(OUT, 'i2-hover.png') });

// Analysis panel: open by default at 1440px, list rows focus the map
ok(await page.isVisible('#analysis-panel'), 'analysis panel docked by default');
const firstRow = page.locator('#hh-list .hh-row').first();
const rowIso = await firstRow.getAttribute('data-iso');
await firstRow.click();
await page.waitForTimeout(1200);
ok(page.url().includes('c=' + rowIso), `high-need list row focuses ${rowIso}`);
await page.click('#panel-close-btn');

// Corridor product mix (Canada → Ethiopia 2024, all goods, MFN: HS 842121 at 30 % dominates)
// Pasting a link into the same tab changes only the hash; the app must reload and apply it
await Promise.all([page.waitForEvent('load'), page.evaluate(() => { location.hash = 'y=2024&p=all&d=MFN&r=Global'; })]);
await page.waitForFunction(() => window.__wwtReady === true, null, { timeout: 60000 });
await page.waitForTimeout(800);

// Analysis panel (global, all goods, MFN): headline, tooltip, threshold shared with the High need switch, missing-data explanation
const insight = await page.textContent('#ap-insight');
ok(/higher where safely managed water is scarcest/.test(insight) && /5\.2×/.test(insight), 'panel headline states the finding (5.2× higher)');
ok(/at least 52%/.test(await page.textContent('#analysis-note')), 'high need threshold = the High need switch cut-off (52%)');
const hit = await page.locator('.sc-hit[aria-label^="Ethiopia"]').first().boundingBox();
await page.mouse.move(hit.x + hit.width / 2, hit.y + hit.height / 2);
await page.waitForTimeout(300);
const tipTxt = await page.textContent('#sc-tip');
ok(await page.isVisible('#sc-tip') && /Ethiopia/.test(tipTxt) && /11\.5%/.test(tipTxt), 'scatter hover shows a tooltip with the numbers');
await page.mouse.move(700, 500);
await page.waitForTimeout(300);
const namesOff = await page.locator('#scatter-svg .sc-labels text').count();
await page.check('#sc-names');
await page.waitForTimeout(300);
const namesOn = await page.locator('#scatter-svg .sc-labels text').count();
ok(namesOff === 0 && namesOn >= 1 && namesOn <= 3, `chart names are off by default (${namesOff}) and "Show names" labels up to 3 (${namesOn})`);
await page.uncheck('#sc-names');
await page.evaluate(() => window.App.focusCountry('KEN'));
await page.waitForTimeout(800);
ok(/Kenya has no safely-managed-water estimate/.test(await page.textContent('#sc-missing')), 'economy without a water estimate: the chart says why it is not shown');
await page.click('#panel-close-btn');

// Resizable analysis panel: dragging the edge widens it (the map follows), double-click resets
const apW0 = (await page.locator('#analysis-panel').boundingBox()).width;
const rz = await page.locator('#ap-resizer').boundingBox();
await page.mouse.move(rz.x + rz.width / 2, rz.y + 200);
await page.mouse.down();
await page.mouse.move(rz.x + rz.width / 2 + 160, rz.y + 200, { steps: 6 });
await page.mouse.up();
const apW1 = (await page.locator('#analysis-panel').boundingBox()).width;
const mapX = (await page.locator('#map-container').boundingBox()).x;
ok(apW1 > apW0 + 100 && Math.abs(mapX - apW1) < 3, `dragging the panel edge widens it (${Math.round(apW0)} -> ${Math.round(apW1)} px) and the map follows`);
await page.dblclick('#ap-resizer');
ok(Math.abs((await page.locator('#analysis-panel').boundingBox()).width - apW0) < 2, 'double-click resets the panel width');
{
    const mix = await page.evaluate(() => {
        const d = window.__STATE.allFlows.find(f => f.exporter === 'CAN' && f.importer === 'ETH');
        return d ? { top: window.__Data.corridorMix(d).top[0], rate: d.duty / d.value * 100 } : null;
    });
    ok(mix && mix.top.hs === '842121' && mix.top.rate === 30 && mix.top.share > 85 && Math.abs(mix.rate - 29.1) < 0.1,
        `CAN→ETH mix: ${mix?.top.hs} ${mix?.top.share.toFixed(0)}% at ${mix?.top.rate}%, effective ${mix?.rate.toFixed(1)}%`);
}

// Time line: the area of the trade in scope; a click on it chooses the year
await page.waitForSelector('#tl .tl-area', { timeout: 15000 });
{
    const tl = await page.locator('#tl svg').boundingBox();
    const x2015 = await page.evaluate(() => window.__Timeline.x(2015));
    await page.mouse.click(tl.x + x2015, tl.y + tl.height / 2);
    await page.waitForFunction(() => location.hash.includes('y=2015'), null, { timeout: 8000 }).catch(() => {});
    ok(page.url().includes('y=2015') && await page.inputValue('#year-select') === '2015', `clicking the time line chooses the year (${page.url().split('#')[1]})`);
}
// Legend folds to its title and opens again
await page.click('#legend-toggle');
ok(!(await page.isVisible('#legend-content')) && await page.isVisible('#legend-panel .lg-t'), 'legend folds to its title');
await page.click('#legend-toggle');
ok(await page.isVisible('#legend-content'), 'legend opens again');

// Methodology modal
await page.click('#methodology-btn');
ok(await page.isVisible('#methodology-modal .method-section'), 'methodology modal opens');
await page.keyboard.press('Escape');

// The story: first screen without a hash; its figures are the dashboard's (and the pipeline's)
await Promise.all([page.waitForEvent('load'), page.evaluate(() => { location.href = location.pathname; })]);
await page.waitForFunction(() => window.__wwtReady === true, null, { timeout: 60000 });
await page.waitForTimeout(1500);
{
    const st = await page.evaluate(() => ({
        open: document.body.classList.contains('story'), hash: location.hash,
        steps: document.querySelectorAll('.st-step').length,
        hero: document.querySelector('.st-hero').textContent.replace(/\s+/g, ' '),
        f: (({ stairs, impShare, dutyShare, dutyHi, nHigh, gap, per, noData, nWater }) => ({ stairs, impShare, dutyShare, dutyHi, nHigh, gap, per, nNoData: noData.length, nWater }))(window.__Story.f),
        parts: document.querySelector('.st-step[data-kind="parts"]')?.textContent.replace(/\s+/g, ' '),
        group: document.querySelector('.st-step[data-kind="group"]')?.textContent.replace(/\s+/g, ' '),
        hh: window.__Data.burden().pts.filter(p => p.need >= window.__Data.highNeedThreshold() && p.tariff > window.__Data.burden().tariffHigh).length,
    }));
    ok(st.open && st.hash === '' && st.steps === 9, `story opens first, the address stays bare (${st.steps} chapters)`);
    ok(st.hh === 30 && /30 of the 38 highest-need economies apply above-median tariffs/.test(st.group) && /only 3 tariffs are that high/.test(st.group),
        `story: ${st.hh} economies in the high need · high tariff corner, 30 of 38 vs 3 of 31 (the dashboard's scatter group)`);
    ok(/5\.2×/.test(st.hero) && /\$4\.82/.test(st.hero) && /\$1\.06/.test(st.hero) && /\$871 million/.test(st.hero), 'story claim: 5.2×, $4.82 vs $1.06 per $100 imported, $871 million');
    const vq = validation.need_quartile_median_tariff;
    ok(st.f.stairs.every((v, i) => Math.abs(v - vq[i]) < 0.06), `story staircase = pipeline need-quartile medians (${st.f.stairs.map(v => v.toFixed(2)).join(' / ')} vs ${vq.join(' / ')})`);
    ok(Math.abs(st.f.dutyHi - validation.duty_2024_MFN.high_need_importers) < 1 && st.f.nHigh === 40, `story: ${st.f.nHigh} highest-need economies paid $${(st.f.dutyHi / 1e6).toFixed(1)}M (pipeline)`);
    ok(Math.round(st.f.impShare) === 7 && Math.round(st.f.dutyShare) === 13, `story: they buy ${st.f.impShare.toFixed(1)}% of the equipment and pay ${st.f.dutyShare.toFixed(1)}% of the duties`);
    ok(Math.abs(st.f.per.high.duty - validation.duty_2024_MFN.high_need_importers) < 1 && Math.abs(st.f.per.lead.per100 - 9.22) < 0.01,
        `story: duties per $100 imported = pipeline duties ÷ imports (highest-need $${st.f.per.high.per100.toFixed(2)}, Ethiopia $${st.f.per.lead.per100.toFixed(2)})`);
    ok(st.f.nWater === validation.water_countries && st.f.nNoData === 243 - validation.water_countries, `story: ${st.f.nNoData} economies on the map have no WHO/UNICEF estimate (hatched)`);
    ok(/Spare parts/.test(st.parts) && /compressor & fan parts/.test(st.parts), 'story: the spare-parts chapter names the parts and their tariffs');
    {
        // Map data: special areas take the colour of the economy named by their colour-code; Jammu and Kashmir is neutral
        const px = await page.evaluate(() => {
            const M = window.Map3D, ctx = M.groundCanvas.getContext('2d');
            const at = (lon, lat) => { const p = M.texProjReal([lon, lat]); return [...ctx.getImageData(Math.round(p[0]), Math.round(p[1]), 1, 1).data].slice(0, 3).join(','); };
            return { kashmir: at(76.5, 34.6), arunachal: at(94.0, 28.0), india: at(79, 22) };
        });
        ok(px.arunachal === px.india && px.kashmir !== px.india, `map data: Arunachal Pradesh in India's colour, Jammu and Kashmir neutral (${px.arunachal} / ${px.india} / ${px.kashmir})`);
    }
    await page.evaluate(() => { const sc = document.querySelector('.st-scroll'); sc.scrollTop = document.querySelectorAll('.st-step')[3].offsetTop; });
    await page.waitForTimeout(2500);
    ok(await page.evaluate(() => window.__STATE.view === '3d' && document.body.dataset.chapter === 'walls'), 'scrolling to chapter 3 raises the tariff walls (3D)');
    await page.evaluate(() => { const sc = document.querySelector('.st-scroll'); sc.scrollTop = document.querySelector('.st-step[data-kind="group"]').offsetTop; });
    await page.waitForTimeout(2500);
    ok(await page.evaluate(() => window.__STATE.view === '2d' && window.__STATE.importerNeed === 'high' && window.Map3D.nodeGroup.visible && document.querySelectorAll('.st-step.on .sc-d.hh').length === 30),
        'the 30-economies chapter: 2D, circles for the highest-need importers only, 30 dots in the corner');
    await page.click('.st-top [data-st-explore]');
    await page.waitForTimeout(1500);
    ok(await page.evaluate(() => !document.body.classList.contains('story') && window.__STATE.view === '2d' && location.hash.includes('y=2024')), 'Explore the data: the explorer in 2D, the view written to the link');
    await page.click('#story-btn');
    await page.waitForTimeout(800);
    ok(await page.evaluate(() => document.body.classList.contains('story') && location.hash === ''), 'Story button opens the story again');
}

await browser.close();
console.log(problems.length ? '\nPROBLEMS:\n' + problems.join('\n') : '\nAll interaction checks passed, no console errors.');
process.exitCode = problems.length ? 1 : 0;   // so `npm test` and CI fail on any problem
