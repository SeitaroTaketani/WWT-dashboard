// The side bar beside the 3D walls: the Compare bubbles (need against tariff), linked to the map both ways — pointing at a
// bubble lights its walls, pointing at an economy on the map rings its bubble, a click selects it. It folds to a narrow tab
// (remembered per viewer; folded to start with on a small window). Shown by App._syncSide (body.cmp-side).
import { Data } from '../data.js';
import { bubbleChart, colorKey } from './compare.js';

const $ = (id) => document.getElementById(id);
const KEY = 'wwt.cmpFolded';
const ROOM = { width: 1180, height: 700 };      // under either, the bar starts folded: the map needs the room

export const CmpSide = {
    init({ onSelect, onHover, onFold }) {
        const wrap = $('cmp-side-wrap');
        this.chart = bubbleChart({ wrap, svg: wrap.querySelector('svg'), tip: wrap.querySelector('.sc-tip') }, { compact: true, onSelect, onHover });
        let saved = null;
        try { saved = localStorage.getItem(KEY); } catch { /* storage unavailable */ }
        this.folded = saved == null ? window.innerWidth < ROOM.width || window.innerHeight < ROOM.height : saved === '1';
        const fold = (v) => {
            this.folded = v;
            try { localStorage.setItem(KEY, v ? '1' : '0'); } catch { /* storage unavailable */ }
            onFold();
            $(v ? 'cmp-open' : 'cmp-fold').focus({ preventScroll: true });
        };
        $('cmp-fold').addEventListener('click', () => fold(true));
        $('cmp-open').addEventListener('click', () => fold(false));
        new ResizeObserver(() => { if (this.isOpen()) this.render(false); }).observe(wrap);
    },

    // on screen with its chart: the 3D walls are up and the bar is not folded
    isOpen() { return document.body.classList.contains('cmp-side') && !this.folded; },

    render(animate = true) {
        if (!this.isOpen()) return;
        const b = Data.burden();
        $('cmp-side-key').innerHTML = colorKey(b.pts, true);
        const { nHH } = this.chart.render(animate);
        $('cmp-side-note').textContent = `Point at a bubble to light its walls; click to select. Top right: ${nHH} economies with at least ${b.needHigh.toFixed(0)}% without and a tariff above the median. `
            + `${b.missing.length} with a tariff but no water estimate are not shown.`;
    },

    highlight(iso) { if (this.isOpen()) this.chart.highlight(iso); },
};
