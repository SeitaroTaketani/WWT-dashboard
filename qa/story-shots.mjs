// Screenshots of every story chapter (desktop 1440 × 900 and phone 390 × 844) to qa/shots/story-*.png, for visual review.
// Usage: node qa/story-shots.mjs [baseUrl]   (a preview server must be running, see README → QA)
import { BASE_URL, SHOTS_DIR, launch } from './_browser.mjs';

const BASE = process.argv[2] || BASE_URL;
const browser = await launch();
for (const [tag, viewport] of [['desktop', { width: 1440, height: 900 }], ['phone', { width: 390, height: 844 }]]) {
    const page = await browser.newPage({ viewport });
    await page.goto(BASE);
    await page.waitForFunction(() => window.__wwtReady === true, null, { timeout: 60000 });
    await page.waitForFunction(() => window.__Story.f?.pp, null, { timeout: 30000 }).catch(() => {});
    const n = await page.evaluate(() => document.querySelectorAll('.st-step').length);
    for (let i = 0; i < n; i++) {
        await page.evaluate((k) => { const sc = document.querySelector('.st-scroll'); sc.scrollTop = document.querySelectorAll('.st-step')[k].offsetTop; }, i);
        await page.waitForTimeout(3200);     // the camera, the walls and the count-up settle (software GL is slow)
        const kind = await page.evaluate(() => document.body.dataset.chapter);
        await page.screenshot({ path: `${SHOTS_DIR}/story-${tag}-${i}-${kind}.png` });
        console.log(`story-${tag}-${i}-${kind}.png`);
    }
    await page.close();
}
await browser.close();
