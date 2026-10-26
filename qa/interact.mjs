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

await page.goto(BASE + '#y=2024&p=all&r=Global');     // a link with a view opens the explorer (no hash = the story)
await page.waitForFunction(() => window.__wwtReady === true, null, { timeout: 60000 });
const S = (fn) => page.evaluate(fn);
const validation = JSON.parse(fs.readFileSync(path.join(path.dirname(OUT), '..', 'scripts', 'validation.json'), 'utf8'));
const arcsIn = () => S(() => window.__STATE.filteredFlows.length);
const lens = async (l) => { await page.click(`#lens-group [data-lens="${l}"]`); await page.waitForTimeout(700); };
const tab = async (t) => { await page.click(`#tab-group [data-tab="${t}"]`); await page.waitForTimeout(700); };

// Default: the Tariffs lens on the flat map, the world profile on the right
ok(await S(() => window.__STATE.lens === 'tariffs' && window.__STATE.tab === 'map' && window.__STATE.view === '2d' && window.Map3D.groundMode === 'tariff'),
    'default: Tariffs lens, Map view, 2D, ground coloured by tariff');
ok(/median 3\.5%/.test(await page.textContent('#legend-content')), 'tariff colour scale is centred on the median economy (3.5%)');
ok(!page.url().includes('v=') && !page.url().includes('l=') && !(await page.isVisible('#wall-scale')), 'default link carries no lens, no view (no wall ruler)');
ok(await page.textContent('#panel-country-name') === 'World' && await page.locator('#panel-body .si-partner-row').count() >= 12, 'profile: the world, with its rankings');
ok(!(await page.$('#duty-group')) && !(await page.$('#display-btn')) && !(await page.$('#imp-btn')) && await S(() => window.__STATE.duty === 'MFN'),
    'gone: applied-tariff switch, Options popover, exporter / importer pickers (MFN only)');

const tot2024 = await S(async () => {
    const raw = await (await fetch('data/flows/2024.json')).json();
    return raw.reduce((a, [, , v]) => a + v.reduce((x, y) => x + y, 0), 0);
});
ok(Math.abs(tot2024 - validation.world_total_by_year['2024']) / validation.world_total_by_year['2024'] < 1e-6,
    `2024 flow total matches pipeline (${tot2024} vs ${validation.world_total_by_year['2024']})`);
const fmtB = (v) => '$' + (v / 1e9).toFixed(2) + 'B';
const fmtM = (v) => '$' + (v / 1e6).toFixed(2) + 'M';
ok(await page.textContent('#kpi-duty') === fmtB(validation.duty_2024_MFN.total), `JS duty total = pipeline (${await page.textContent('#kpi-duty')})`);
ok(await page.textContent('#kpi-duty-high') === fmtM(validation.duty_2024_MFN.high_need_importers), `JS high-need duty = pipeline (${await page.textContent('#kpi-duty-high')})`);
ok(await page.textContent('#kpi-need-high') === '6.4%' && await page.textContent('#kpi-need-low') === '1.2%', 'global MFN quartile medians 6.4 / 1.2');
ok(await arcsIn() === 0, `Tariffs lens draws no arcs (${await arcsIn()})`);

// Duties paid: circles sized by duties, plain ground; pointing at an economy previews its suppliers
await lens('duties');
ok(page.url().includes('l=duties') && await S(() => window.Map3D.groundMode === 'plain' && window.Map3D.nodeGroup.children.filter(m => m.userData.iso).length > 100),
    'Duties paid lens: plain ground, one circle per paying importer, l=duties in the link');
{
    const box0 = await page.locator('#map-container').boundingBox();
    const sp0 = await S(() => window.Map3D.screenOf('IND'));
    await page.mouse.move(box0.x + sp0.x, box0.y + sp0.y + 3);
    await page.waitForTimeout(700);
    ok(await S(() => window.Map3D.hoverArcObjects?.length || 0) > 0, 'Duties paid: pointing at India previews its supplier arcs');
    await page.mouse.move(5, 5);
}

// Trade flows: into the highest-need economies (15 corridors), all economies (40), by region
await lens('flows');
ok(await arcsIn() === 15 && await page.isVisible('#into-group'), `Trade flows: 15 largest corridors into the highest-need economies (${await arcsIn()})`);
await page.click('#into-group [data-into="all"]'); await page.waitForTimeout(500);
ok(await arcsIn() === 40 && page.url().includes('fi=all'), `Trade flows into all economies: 40 corridors (${await arcsIn()})`);
await page.click('#show-group [data-show="regions"]'); await page.waitForTimeout(500);
ok(await S(() => window.__STATE.filteredFlows.every(d => d.importerRegion)) && await arcsIn() <= 14 && page.url().includes('fs=regions'), `Trade flows by region: grouped arcs (${await arcsIn()})`);
await page.click('#show-group [data-show="corridors"]');
await page.click('#into-group [data-into="high"]'); await page.waitForTimeout(400);

// Safe water: the need map, no arcs, no wall labels
await lens('water');
ok(await S(() => window.Map3D.groundMode === 'need') && await arcsIn() === 0 && await page.locator('.lbl-wall').count() === 0, 'Safe water lens: need on the ground, nothing else');

// 3D walls belong to the Tariffs lens: the tool switches to it
await page.click('#view-3d'); await page.waitForTimeout(1200);
ok(await S(() => window.__STATE.lens === 'tariffs' && window.__STATE.view === '3d') && page.url().includes('v=3d') && await page.isVisible('#wall-scale'),
    '3D tool: Tariffs lens in 3D, v=3d in the link, wall ruler shown');

await page.selectOption('#product-select', 'filtration'); await page.waitForTimeout(500);
ok(page.url().includes('p=filtration'), 'deep link records product');
await page.selectOption('#region-select', 'Europe'); await page.waitForTimeout(1500);
ok(await page.textContent('#kpi-scope') === 'Europe' && await page.textContent('#panel-country-name') === 'Europe', 'region filter updates the KPI scope and the profile');
const wallLbls = await page.$$eval('.lbl-wall .lw-name', els => els.map(e => e.textContent));
ok(!wallLbls.some(n => /Algeria|Ethiopia|Brazil|Iran/.test(n)), `wall labels follow region (${wallLbls.join(', ')})`);
await page.selectOption('#year-select', '2012');
await page.waitForFunction(() => location.hash.includes('y=2012'), null, { timeout: 8000 }).catch(() => {});
ok(page.url().includes('y=2012'), 'year select: ' + page.url().split('#')[1]);
await page.selectOption('#region-select', 'Global');
await page.selectOption('#product-select', 'all');
await page.selectOption('#year-select', '2024'); await page.waitForTimeout(800);
await page.click('#view-3d'); await page.waitForTimeout(800);

// Find an economy → its profile; in Trade flows, its suppliers or its markets
await page.fill('#search-input', 'Ken');
await page.waitForTimeout(200);
ok(/Kenya/.test(await page.textContent('#search-list')), 'search lists Kenya for "Ken"');
await page.keyboard.press('Enter');
await page.waitForTimeout(1200);
ok(await page.textContent('#panel-country-name') === 'Kenya' && page.url().includes('c=KEN'), 'search opens Kenya\'s profile (c=KEN)');
await lens('flows');
ok(await page.isVisible('#dir-group') && await arcsIn() > 0 && await S(() => window.__STATE.filteredFlows.every(d => d.importer === 'KEN')), `Trade flows: Kenya's suppliers (${await arcsIn()} arcs)`);
await page.click('#dir-group [data-dir="exp"]'); await page.waitForTimeout(500);
ok(page.url().includes('fd=exp') && await S(() => window.__STATE.filteredFlows.every(d => d.exporter === 'KEN')), 'Its markets: Kenya\'s exports');
await page.click('#dir-group [data-dir="imp"]');
await page.click('#panel-close-btn'); await page.waitForTimeout(500);
ok(await page.textContent('#panel-country-name') === 'World', 'closing the economy gives the world profile back');
await lens('tariffs');

// Country profile
await S(() => window.App.focusCountry('ETH'));
await page.waitForTimeout(1500);
ok(await page.textContent('#panel-country-name') === 'Ethiopia', 'profile opens for Ethiopia');
ok(/11\.5%/.test(await page.textContent('#panel-body')), 'profile shows the tariff');
await page.screenshot({ path: path.join(OUT, 'i1-ethiopia.png') });
await page.waitForSelector('#panel-body svg[aria-label="Imports and exports trend"]', { timeout: 10000 });
ok(trendRequests === 1, `trend.json loaded once (${trendRequests} request)`);
ok(flowYears.size < 15, `the map views do not load every year (${flowYears.size} of 15 flows files so far)`);
const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#panel-export-btn')]);
const f = path.join(OUT, await dl.suggestedFilename());
await dl.saveAs(f);
const csv = fs.readFileSync(f, 'utf8');
ok(csv.split('\n').length > 50 && /^2010,/m.test(csv) && /^2024,/m.test(csv), `country CSV covers all years (${csv.split('\n').length} rows)`);

// The precomputed trend must equal the sums of the per-year flow files (all goods and a single HS code)
const trendDiffs = await S(async () => {
    const D = window.__Data, St = window.__STATE;
    await D.loadTrend();
    const all = D.productIndices('all'), one = D.productIndices('842121');
    const diffs = [];
    for (const [yi, y] of St.products.years.entries()) {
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
{
    const mix = await S(() => {
        const d = window.__STATE.allFlows.find(x => x.exporter === 'CAN' && x.importer === 'ETH');
        return d ? { top: window.__Data.corridorMix(d).top[0], rate: d.duty / d.value * 100 } : null;
    });
    ok(mix && mix.top.hs === '842121' && mix.top.rate === 30 && mix.top.share > 85 && Math.abs(mix.rate - 29.1) < 0.1,
        `CAN→ETH mix: ${mix?.top.hs} ${mix?.top.share.toFixed(0)}% at ${mix?.top.rate}%, effective ${mix?.rate.toFixed(1)}%`);
}
await page.click('#panel-close-btn');
await page.click('#export-btn');
const [dl2] = await Promise.all([page.waitForEvent('download'), page.click('#export-menu [data-export="countries"]')]);
await dl2.saveAs(path.join(OUT, await dl2.suggestedFilename()));
ok(true, 'countries CSV downloaded: ' + (await dl2.suggestedFilename()));
await page.click('#export-btn');
const [dl3] = await Promise.all([page.waitForEvent('download'), page.click('#export-menu [data-export="png"]')]);
const pngPath = path.join(OUT, 'export-' + await dl3.suggestedFilename());
await dl3.saveAs(pngPath);
ok(fs.statSync(pngPath).size > 100000, `PNG export written (${Math.round(fs.statSync(pngPath).size / 1024)} KB)`);

// Hover picking on the tariff map
await page.click('#view-reset'); await page.waitForTimeout(1500);
{
    const box = await page.locator('#map-container').boundingBox();
    const sp = await S(() => window.Map3D.screenOf('TCD'));
    await page.mouse.move(box.x + sp.x, box.y + sp.y + 4);
    await page.waitForTimeout(700);
    const tt = await page.textContent('#tooltip');
    ok(await S(() => getComputedStyle(document.getElementById('tooltip')).display !== 'none') && /Chad/.test(tt), 'tooltip picks the right country (Chad)');
    await page.screenshot({ path: path.join(OUT, 'i2-hover.png') });
    await page.mouse.move(5, 5);
}

// ── The other views ──
// Over time: the race of suppliers to the highest-need economies (every year's flows load on first use)
await tab('race');
await page.waitForSelector('#race-svg g.rb', { timeout: 30000 });
await page.waitForTimeout(800);
{
    const r = await S(() => ({ n: document.querySelectorAll('#race-svg g.rb').length, head: document.getElementById('race-head').textContent.replace(/\s+/g, ' '),
        first: document.querySelector('#race-svg g.rb .rb-n')?.textContent }));
    ok(r.n === 10 && /Who supplies the highest-need economies/.test(r.head) && /China since 2021/.test(r.head) && page.url().includes('t=race'),
        `Over time: 10 bars, "${r.head.match(/Largest supplier:[^.]*$/)?.[0] || ''}"`);
}
await page.click('#race-who [data-race="buyers"]'); await page.waitForTimeout(800);
ok(page.url().includes('rw=buyers') && /largest buyers/i.test(await page.textContent('#race-head')), 'Over time: buyers');
await page.click('#race-who [data-race="suppliers"]');
await page.selectOption('#year-select', '2012'); await page.waitForTimeout(1500);
ok(/2012/.test(await page.textContent('#race-svg .race-year')), 'Over time follows the year');
await page.selectOption('#year-select', '2024'); await page.waitForTimeout(800);

// Compare: one bubble per economy with both figures; the high need · high tariff corner
await tab('compare');
{
    const c = await S(() => ({ n: document.querySelectorAll('#cmp-svg circle.cmp-b').length, hh: document.querySelectorAll('#cmp-svg circle.cmp-b.hh').length }));
    ok(c.n === 135 && c.hh === 30, `Compare: ${c.n} bubbles, ${c.hh} in the corner`);
    const hit = await page.locator('#cmp-svg circle.cmp-b[data-iso="ETH"]').boundingBox();
    await page.mouse.move(hit.x + hit.width / 2, hit.y + hit.height / 2);
    await page.waitForTimeout(300);
    ok(await page.isVisible('#cmp-tip') && /Ethiopia/.test(await page.textContent('#cmp-tip')) && /11\.5%/.test(await page.textContent('#cmp-tip')), 'Compare: a bubble shows its numbers');
    await page.mouse.click(hit.x + hit.width / 2, hit.y + hit.height / 2);
    await page.waitForTimeout(800);
    ok(page.url().includes('c=ETH') && await page.textContent('#panel-country-name') === 'Ethiopia', 'Compare: a click opens the profile');
    await page.click('#bubble-group [data-bubble="imports"]'); await page.waitForTimeout(500);
    ok(page.url().includes('b=imports'), 'Compare: bubble size = imports');
    await page.click('#panel-close-btn'); await page.waitForTimeout(300);
}

// An old link (before the lenses) opens on the matching lens
await Promise.all([page.waitForEvent('load'), S(() => { location.hash = 'y=2024&p=all&d=MFN&r=Global&f=top'; })]);
await page.waitForFunction(() => window.__wwtReady === true, null, { timeout: 60000 });
await page.waitForTimeout(800);
ok(await S(() => window.__STATE.lens === 'flows') && await arcsIn() === 15, 'old link f=top opens Trade flows into the highest-need economies');
await lens('tariffs');

// Animation, time line, legend, methodology
await page.click('#anim-btn');
await page.waitForTimeout(4500);
const y = await page.inputValue('#year-select');
ok(+y >= 2010 && +y <= 2024, `animation advancing (year ${y})`);
await page.click('#anim-btn');
await page.waitForSelector('#tl .tl-area', { timeout: 15000 });
{
    const tl = await page.locator('#tl svg').boundingBox();
    const x2015 = await S(() => window.__Timeline.x(2015));
    await page.mouse.click(tl.x + x2015, tl.y + tl.height / 2);
    await page.waitForFunction(() => location.hash.includes('y=2015'), null, { timeout: 8000 }).catch(() => {});
    ok(page.url().includes('y=2015') && await page.inputValue('#year-select') === '2015', `clicking the time line chooses the year (${page.url().split('#')[1]})`);
}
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
// the claim's figures count up when it comes in (slow on software GL): wait for their final values
await page.waitForFunction(() => /5\.2×.*\$4\.82.*\$871 million/s.test(document.querySelector('.st-hero')?.textContent || ''), null, { timeout: 15000 }).catch(() => {});
{
    const st = await page.evaluate(() => ({
        open: document.body.classList.contains('story'), hash: location.hash,
        steps: document.querySelectorAll('.st-step').length,
        hero: document.querySelector('.st-hero').textContent.replace(/\s+/g, ' '),
        f: (({ stairs, impShare, dutyShare, dutyHi, nHigh, gap, per, noData, nWater }) => ({ stairs, impShare, dutyShare, dutyHi, nHigh, gap, per, nNoData: noData.length, nWater }))(window.__Story.f),
        parts: document.querySelector('.st-step[data-kind="parts"]')?.textContent.replace(/\s+/g, ' '),
        group: document.querySelector('.st-step[data-kind="group"]')?.textContent.replace(/\s+/g, ' '),
        hh: window.__Data.burden().pts.filter(p => p.need >= window.__Data.highNeedThreshold() && p.tariff > window.__Data.burden().tariffHigh).length,
        // every economy whose name (or short name) appears in the story's words: the story speaks of groups only
        // (a dot's tooltip and the search list name economies on demand, so they are left out)
        named: (() => {
            const text = [...document.querySelectorAll('.st-step')].map(el => {
                const c = el.cloneNode(true);
                c.querySelectorAll('title, .search-list').forEach(n => n.remove());
                return c.textContent;
            }).join(' ').replace(/\s+/g, ' ');
            const esc = (n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            return Object.values(window.__STATE.countries).flatMap(c => [c.name, c.short]).filter(Boolean)
                .filter((n, i, a) => a.indexOf(n) === i && new RegExp(`\\b${esc(n)}\\b`).test(text));
        })(),
        ldc: document.querySelector('.st-step[data-kind="ldc"]')?.textContent.replace(/\s+/g, ' '),
        pays: document.querySelector('.st-step[data-kind="pays"]')?.textContent.replace(/\s+/g, ' '),
    }));
    ok(st.open && st.hash === '' && st.steps === 9, `story opens first, the address stays bare (${st.steps} chapters)`);
    ok(st.named.length === 0, `the story names no economy${st.named.length ? `: ${st.named.join(', ')}` : ''}`);
    ok(st.hh === 30 && /high tariffs are the rule: 30 of 38/.test(st.group) && /only 3 tariffs are that high/.test(st.group),
        `story: ${st.hh} economies in the high need · high tariff corner, 30 of 38 vs 3 of 31 (the dashboard's scatter group)`);
    ok(/5\.2×/.test(st.hero) && /\$4\.82/.test(st.hero) && /\$1\.06/.test(st.hero) && /\$871 million/.test(st.hero), 'story claim: 5.2×, $4.82 vs $1.06 per $100 imported, $871 million');
    const vq = validation.need_quartile_median_tariff;
    ok(st.f.stairs.every((v, i) => Math.abs(v - vq[i]) < 0.06), `story staircase = pipeline need-quartile medians (${st.f.stairs.map(v => v.toFixed(2)).join(' / ')} vs ${vq.join(' / ')})`);
    ok(Math.abs(st.f.dutyHi - validation.duty_2024_MFN.high_need_importers) < 1 && st.f.nHigh === 40, `story: ${st.f.nHigh} highest-need economies paid $${(st.f.dutyHi / 1e6).toFixed(1)}M (pipeline)`);
    ok(Math.round(st.f.impShare) === 7 && Math.round(st.f.dutyShare) === 13, `story: they buy ${st.f.impShare.toFixed(1)}% of the equipment and pay ${st.f.dutyShare.toFixed(1)}% of the duties`);
    ok(Math.abs(st.f.per.high.duty - validation.duty_2024_MFN.high_need_importers) < 1 && Math.abs(st.f.per.world.duty - validation.duty_2024_MFN.total) < 1,
        `story: duties per $100 imported = pipeline duties ÷ imports (world $${st.f.per.world.per100.toFixed(2)}, highest-need $${st.f.per.high.per100.toFixed(2)})`);
    ok(/least developed countries pay \$6\.75 in duties on every \$100/.test(st.ldc) && /\$1 of every \$16/.test(st.ldc) && /6\.4 times the rate/.test(st.ldc),
        `story: the least developed countries pay $${st.f.per.ldc.per100.toFixed(2)} on every $100 (1 in 16 dollars, 6.4× the best-access rate)`);
    ok(/pay twice their share/.test(st.pays) && /\$680 million less a year/.test(st.pays) && /Two large importers account for 70%/.test(st.pays),
        'story: who pays: twice their share, $680 million at the best-access rate, the two largest payers disclosed as a share');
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
    await page.evaluate(() => { const sc = document.querySelector('.st-scroll'); sc.scrollTop = document.querySelector('.st-step[data-kind="ldc"]').offsetTop; });
    await page.waitForTimeout(2500);
    ok(await page.evaluate(() => window.__STATE.view === '2d' && window.__STATE.importerNeed === 'ldc' && window.Map3D.nodeGroup.visible
        && Object.keys(window.__STATE.importerStats).length > 30 && Object.keys(window.__STATE.importerStats).every(iso => window.__STATE.countries[iso].ldc)),
        'the LDC chapter: 2D, circles for the least developed countries only');
    // The last chapter: find an economy, land on its profile in the explorer
    await page.evaluate(() => { const sc = document.querySelector('.st-scroll'); sc.scrollTop = sc.scrollHeight; });
    await page.waitForTimeout(1500);
    await page.fill('#st-search-input', 'Keny');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(2000);
    ok(await page.evaluate(() => !document.body.classList.contains('story') && location.hash.includes('c=KEN')) && await page.textContent('#panel-country-name') === 'Kenya',
        'story, last chapter: "Find an economy" opens the explorer on its profile');
    await page.click('#story-btn');
    await page.waitForTimeout(1500);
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
