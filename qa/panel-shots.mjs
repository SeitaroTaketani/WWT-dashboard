// QA: screenshots of the views (Over time, Compare) and the profile, at 2x for detail.
// Usage: node qa/panel-shots.mjs [baseUrl] [only-name]   -> qa/shots/panel/*.png
import fs from 'node:fs';
import path from 'node:path';
import { BASE_URL, SHOTS_DIR, launch } from './_browser.mjs';

const BASE = process.argv[2] || BASE_URL;
const ONLY = process.argv[3];
const OUT = path.join(SHOTS_DIR, 'panel');
fs.mkdirSync(OUT, { recursive: true });

const states = [
    { name: 'p1-race', hash: '#y=2024&t=race', wait: 6000 },
    { name: 'p2-race-buyers', hash: '#y=2024&t=race&rw=buyers&ro=all', wait: 6000 },
    { name: 'p3-compare', hash: '#y=2024&t=compare' },
    { name: 'p4-compare-africa', hash: '#y=2024&r=Africa&t=compare&c=ETH' },
    { name: 'p7-profile-world', hash: '#y=2024', clip: '#insight-panel' },
    { name: 'p8-mobile-compare', hash: '#y=2024&t=compare', viewport: { width: 390, height: 844 } },
];

const browser = await launch();
for (const s of states) {
    if (ONLY && !s.name.includes(ONLY)) continue;
    const page = await browser.newPage({ viewport: s.viewport || { width: 1440, height: 900 }, deviceScaleFactor: 2 });
    await page.goto(BASE + s.hash);
    await page.waitForFunction(() => window.__wwtReady === true, null, { timeout: 60000 });
    await page.waitForTimeout(s.wait || 2000);
    const clip = s.clip ? await page.locator(s.clip).boundingBox() : undefined;
    await page.screenshot({ path: path.join(OUT, `${s.name}.png`), clip });
    console.log(s.name, 'ok');
    await page.close();
}
await browser.close();
