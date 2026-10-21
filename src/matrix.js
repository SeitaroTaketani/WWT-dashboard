// Product × need matrix: the median MFN tariff on each of the 16 products (rows, by technology group) in each quarter of
// economies sorted by access to safe drinking water (columns, best → least). Used by the story and the analysis dock.
import * as d3 from 'd3';
import { HS_SHORT, tariffColor } from './config.js';

const ink = (bg) => (d3.hsl(bg).l < 0.56 ? '#fff' : '#231f20');

// m = Data.productMatrix(); active = the selected product (HS code or group id); interactive = rows are buttons
export function matrixHTML(m, { active = null, interactive = false } = {}) {
    if (!m) return '';
    const tag = interactive ? 'button type="button"' : 'div';
    const end = interactive ? 'button' : 'div';
    const cell = (v) => {
        if (v == null) return '<span class="mx-c na" title="No data">–</span>';
        const bg = tariffColor(v);
        return `<span class="mx-c" style="background:${bg};color:${ink(bg)}">${v.toFixed(1)}</span>`;
    };
    const head = `<div class="mx-head" aria-hidden="true"><span class="mx-n">Median MFN tariff, %</span><span>Best access</span><span></span><span></span><span>Least access</span></div>`;
    const body = m.map(({ group, rows }) => `
        <${tag} class="mx-g${active === group.id ? ' on' : ''}" data-product="${group.id}"${interactive ? ` title="Show ${group.label} on the map"` : ''}>${group.label}</${end}>
        ${rows.map(r => `<${tag} class="mx-r${r.part ? ' part' : ''}${active === r.code ? ' on' : ''}" data-product="${r.code}"
            title="HS ${r.code} ${HS_SHORT[r.code] || ''}: median MFN tariff ${r.cells.map(v => (v == null ? 'n/a' : `${v.toFixed(1)}%`)).join(' · ')} (best → least access to safe water)${interactive ? ' · click to show it on the map' : ''}">
            <span class="mx-n">${HS_SHORT[r.code] || r.code}</span>${r.cells.map(cell).join('')}</${end}>`).join('')}`).join('');
    return `<div class="mx${interactive ? ' mx-live' : ''}">${head}${body}</div>`;
}
