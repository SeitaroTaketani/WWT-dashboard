// Checks of "Where wastewater is treated" (treatment.html) against a running preview server, and its screenshots.
// Usage: node qa/treatment.mjs [baseUrl] [--shots]      (npm test runs it after qa/interact.mjs)
// Fails on any console error, or when the figures on the page differ from scripts/validation_treatment.json.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, BASE_URL, SHOTS_DIR } from './_browser.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const base = (args.find(a => !a.startsWith('--')) || BASE_URL).replace(/\/?$/, '/');
const shots = args.includes('--shots');
const V = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'validation_treatment.json'), 'utf8'));

let failed = 0;
// the page's format: one decimal below 10 %
const fmt = (v) => (v < 10 && v > 0 ? `${v.toFixed(1)}%` : `${Math.round(v)}%`);
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };

const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', e => errors.push(String(e)));
// after an address change within the page the camera flies and the panel's figures count (body.tp-moving meanwhile)
const ready = () => page.waitForSelector('#tp-loading.hidden', { state: 'attached', timeout: 60000 })
    .then(() => page.waitForTimeout(150))
    .then(() => page.waitForSelector('body:not(.tp-moving)', { state: 'attached', timeout: 20000 }))
    .then(() => page.waitForTimeout(400));
const big = () => page.$eval('.tp-big b', el => el.textContent.trim());
const reachVal = () => page.$eval('.tp-reach .tp-row-val', el => el.textContent.trim());
const colorBy = () => page.evaluate(() => window.__tpMap.colorBy);
const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(SHOTS_DIR, `treatment-${name}.png`) }); };
if (shots) fs.mkdirSync(SHOTS_DIR, { recursive: true });

// the world
await page.goto(`${base}treatment.html`);
await ready();
check(await big() === fmt(V.world.share), `world share ${await big()} = validation ${V.world.share}%`);
check(await reachVal() === fmt(V.far.world), `world: no plant within ${V.far.km} km ${await reachVal()} = validation ${V.far.world}%`);
check(await page.$$eval('#tp-strip-svg circle.st-dot', d => d.length) === V.economies_with_people, 'strip: one dot per economy with people');
check(await page.$$eval('.tp-city', d => d.length) > 10, 'world: city labels drawn');
check(await page.$$eval('a.logo-link', a => a.length === 1 && a[0].href === 'https://unctad.org/' && a[0].target === '_blank' && /noopener/.test(a[0].rel)), 'the UNCTAD logo links to unctad.org in a new tab');
await shot('world');

// pointing at a column of the world's map tints its economy; a click flies there and opens it
const col = await page.evaluate(() => {
    const m = window.__tpMap, r = m.el.getBoundingClientRect(), I = m.inset, V = m.camera.position.constructor;
    const order = Array.from(m.cellHeights.keys()).sort((a, b) => m.cellHeights[b] - m.cellHeights[a]);
    for (const j of order.slice(0, 80)) {
        const v = new V(m.cellDims[4 * j], 0.5 * m.cellHeights[j] * m.columns.scale.y, m.cellDims[4 * j + 1]).project(m.camera);
        const x = (v.x + 1) / 2 * r.width, y = (1 - v.y) / 2 * r.height;
        const free = x > I.left + 20 && x < r.width - I.right && y > 20 && y < r.height - I.bottom - 20
            && !(I.legend && x > r.width - I.legend.w && y > r.height - I.bottom - I.legend.h);
        const hit = free && m.pick({ clientX: r.left + x, clientY: r.top + y });
        if (hit?.type === 'cell' && hit.iso) return { x: r.left + x, y: r.top + y, iso: hit.iso };
    }
    return null;
});
if (col) {
    await page.mouse.move(col.x, col.y);
    await page.waitForTimeout(150);
    check(await page.evaluate(() => window.__tpMap.hoverIso) === col.iso, `world: pointing at a column tints its economy (${col.iso})`);
    await page.mouse.click(col.x, col.y);
    await ready();
    check(page.url().includes(`c=${col.iso}`) && await page.evaluate(() => window.__tpMap.view.kind) === 'economy', `world: a click on a column opens ${col.iso}`);
} else check(false, 'world: a column in the free part of the map to point at');
await page.goto(`${base}treatment.html`);
await ready();

// a region
await page.goto(`${base}treatment.html#r=Africa`);
await ready();
check(await big() === fmt(V.regions.Africa.share), `Africa share ${await big()} = validation ${V.regions.Africa.share}%`);
const outside = await page.evaluate(() => {
    const m = window.__tpMap, g = m.view.grid, isos = m.plantsData.isos;
    return m.cellIndex.filter(i => !m.view.regionIsos.has(isos[g._near[i]])).length;
});
check(outside === 0, `Africa: no column of another region (${outside}; areas of no economy go with the economies around them)`);
await shot('africa');

// an economy, then the same in the flat map
for (const iso of ['DZA', 'ETH', 'DEU']) {
    await page.goto(`${base}treatment.html#c=${iso}`);
    await ready();
    check(await big() === fmt(V.spot_share[iso]), `${iso} share ${await big()} = validation ${V.spot_share[iso]}%`);
    check(await page.$('#tp-strip-svg .st-sel') !== null, `${iso}: ringed in the strip`);
    const cols = await page.evaluate(() => window.__tpMap.columns?.count || 0);
    check(cols > 500, `${iso}: ${cols} population columns drawn`);
    await shot(iso.toLowerCase());
}
await page.click('[data-mode="flat"]');
await page.waitForTimeout(900);
check(page.url().includes('v=flat'), 'flat map written to the address');
await shot('deu-flat');

// pointing: a plant's tooltip, a click on the strip opens an economy
await page.click('[data-mode="3d"]');
await page.goto(`${base}treatment.html#c=ETH`);
await ready();
// a city row: its 1 km cells load (a fetch) and show once the camera is close; the fit button brings the economy back
const detailOn = (want) => page.waitForFunction((w) => window.__tpMap.detail?.on === w, want, { timeout: 8000 }).then(() => true, () => false);
await page.click('.tp-cityrow');
const shown = await detailOn(true);
const cellsN = await page.evaluate(() => window.__tpMap.detail?.heights.length || 0);
check(shown && cellsN > 300, `ETH: the largest city in 1 km cells (${cellsN} cells)`);
await page.waitForTimeout(900);
await shot('eth-city');
await page.click('[data-zoom="fit"]');
check(await detailOn(false), 'ETH: zoomed out, the economy\'s cells are back');
// the distance row colours the columns by the share with no plant within 10 km; the legend keeps its size; and back
const lgH = await page.$eval('#tp-legend', el => el.offsetHeight);
await page.click('.tp-reach');
await page.waitForTimeout(300);
check(await colorBy() === 'reach' && page.url().includes('m=reach'), 'ETH: the distance row colours the map by it (m=reach in the address)');
check(await reachVal() === fmt(V.far.spot.ETH), `ETH: no plant within ${V.far.km} km ${await reachVal()} = validation ${V.far.spot.ETH}%`);
check(await page.$eval('#tp-legend', el => el.offsetHeight) === lgH, 'legend: the same size in both colourings');
await page.click('.tp-cityrow');
check(await detailOn(true), 'ETH: the city\'s 1 km cells in the same colouring');
await page.waitForTimeout(900);
await shot('eth-city-reach');
await page.click('#tp-legend [data-colour="density"]');
await page.waitForTimeout(200);
check(await colorBy() === 'density' && !page.url().includes('m=reach'), 'legend: back to people per km²');
await page.click('[data-zoom="fit"]');
await detailOn(false);
await page.locator('#tp-strip-svg circle.st-dot').nth(5).click({ force: true });
await page.waitForTimeout(800);
check(/#c=[A-Z]{3}/.test(page.url()), `strip click opens an economy (${page.url().split('#')[1]})`);

// phone
const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
phone.on('pageerror', e => errors.push(String(e)));
await phone.goto(`${base}treatment.html#c=NGA`);
await phone.waitForSelector('#tp-loading.hidden', { state: 'attached', timeout: 60000 });
await phone.waitForTimeout(600);
if (shots) await phone.screenshot({ path: path.join(SHOTS_DIR, 'treatment-phone.png'), fullPage: true });

check(!errors.length, `no console errors${errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''}`);
await browser.close();
console.log(failed ? `${failed} check(s) failed` : 'all treatment checks passed');
process.exit(failed ? 1 : 0);
