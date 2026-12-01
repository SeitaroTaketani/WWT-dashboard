// The strip under the map: every economy on one line by the share of its people served by a recorded treatment plant
// (economies with no plant on record apart, on the left), dots as large as the population, red where the MFN tariff on
// treatment equipment is above the median economy (the Monitor's red), grey where it is not, hollow without data (no
// blue or orange: those are the map's). Linked to the map: the economy in view is ringed and named, a region's economies
// stay in full colour, a click opens an economy. The ring glides from the last economy to the next.
import * as d3 from 'd3';
import { motionDuration } from '../motion.js';

const NONE_W = 96;          // the "no plant on record" block
const PAD = { l: 14, r: 22, t: 22, b: 18 };

export class Strip {
    constructor(svg, handlers = {}) {
        this.svg = d3.select(svg);
        this.handlers = handlers;
        this.items = [];
        this.marks = {};
        new ResizeObserver(() => this.draw()).observe(svg);
    }

    // items: [{ iso, name, share (null = no plant on record), pop, tone ('hi' | 'lo' | 'na'), region }]
    setData(items) { this.items = items; this.draw(); }

    // selected: iso or null; region: name or null; marks: { world: [share, label], region: [share, label] }
    update({ selected = null, region = null, marks = {} } = {}) {
        Object.assign(this, { selected, region, marks });
        this.draw();
    }

    draw() {
        const node = this.svg.node();
        const W = node.clientWidth, H = node.clientHeight;
        if (!W || !H || !this.items.length) return;
        this.svg.attr('viewBox', `0 0 ${W} ${H}`);
        const x0 = PAD.l + NONE_W, x = d3.scaleLinear().domain([0, 100]).range([x0 + 10, W - PAD.r]).clamp(true);
        const maxPop = d3.max(this.items, d => d.pop);
        const rad = (p) => 2.2 + 7 * Math.sqrt(p / maxPop);
        const yMid = PAD.t + (H - PAD.t - PAD.b) / 2, room = (H - PAD.t - PAD.b) / 2;

        // beeswarm: each dot as near the middle line as the dots already placed allow (largest first)
        const placed = [];
        const dots = this.items.filter(d => d.share != null).map(d => ({ ...d, x: x(d.share), r: rad(d.pop) }))
            .sort((a, b) => b.r - a.r);
        for (const d of dots) {
            let best = 0;
            for (let k = 0; k < 60; k++) {
                const y = (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 1.2;
                if (!placed.some(p => (p.x - d.x) ** 2 + (p.y - y) ** 2 < (p.r + d.r + 0.6) ** 2)) { best = y; break; }
                best = y;
            }
            d.y = Math.max(-room + d.r, Math.min(room - d.r, best));
            placed.push(d);
        }
        // no plant on record: packed in rows on the left
        const none = this.items.filter(d => d.share == null).sort((a, b) => b.pop - a.pop);
        const per = Math.max(1, Math.floor((NONE_W - 8) / 8));
        none.forEach((d, i) => {
            d.x = PAD.l + 4 + (i % per) * 8 + 3;
            d.y = -room + 6 + Math.floor(i / per) * 8;
            d.r = 2.6;
        });
        const all = [...dots, ...none];

        const g = this.svg.selectAll('g.st-root').data([0]).join('g').attr('class', 'st-root');
        // axis
        const ax = g.selectAll('g.st-axis').data([0]).join('g').attr('class', 'st-axis').attr('transform', `translate(0,${H - PAD.b + 4})`);
        ax.selectAll('line.base').data([0]).join('line').attr('class', 'base').attr('x1', x(0)).attr('x2', x(100));
        ax.selectAll('text.tick').data([0, 25, 50, 75, 100]).join('text').attr('class', 'tick')
            .attr('x', d => x(d)).attr('y', 11).attr('text-anchor', (d, i) => (i === 4 ? 'end' : i === 0 ? 'start' : 'middle')).text(d => `${d}%`);
        g.selectAll('text.st-none').data([0]).join('text').attr('class', 'st-none').attr('x', PAD.l + 2).attr('y', H - PAD.b + 15)
            .text('No plant on record');
        g.selectAll('line.st-sep').data([0]).join('line').attr('class', 'st-sep')
            .attr('x1', x0).attr('x2', x0).attr('y1', PAD.t - 4).attr('y2', H - PAD.b + 4);

        // reference lines: the world, the region in view
        const refs = [];
        if (this.marks.world) refs.push({ k: 'world', v: this.marks.world[0], label: this.marks.world[1] });
        if (this.marks.region) refs.push({ k: 'region', v: this.marks.region[0], label: this.marks.region[1] });
        const rg = g.selectAll('g.st-ref').data(refs, d => d.k).join('g').attr('class', d => `st-ref ${d.k}`)
            .attr('transform', d => `translate(${x(d.v)},0)`);
        rg.selectAll('line').data(d => [d]).join('line').attr('y1', PAD.t - 6).attr('y2', H - PAD.b + 2);
        rg.selectAll('text').data(d => [d]).join('text').attr('y', d => (d.k === 'region' ? H - PAD.b - 2 : PAD.t - 8))
            .attr('dx', d => (d.k === 'region' ? 4 : 0)).attr('text-anchor', d => (d.k === 'region' ? 'start' : 'middle')).text(d => d.label);

        const sel = this.selected, reg = this.region;
        const dim = (d) => reg && d.region !== reg;
        g.selectAll('circle.st-dot').data(all, d => d.iso).join('circle')
            .attr('class', d => `st-dot ${d.tone}${dim(d) ? ' dim' : ''}${d.iso === sel ? ' on' : ''}`)
            .attr('cx', d => d.x).attr('cy', d => yMid + d.y).attr('r', d => d.r)
            .on('pointerenter', (e, d) => this.handlers.onHover?.(d, e))
            .on('pointermove', (e, d) => this.handlers.onHover?.(d, e))
            .on('pointerleave', () => this.handlers.onHover?.(null))
            .on('click', (e, d) => this.handlers.onPick?.(d.iso));
        g.selectAll('circle.st-dot.on').raise();

        const s = all.find(d => d.iso === sel), at = s && `translate(${s.x},${yMid + s.y})`;
        const moved = s && this._ringIso !== s.iso;
        this._ringIso = s?.iso ?? null;
        const lab = g.selectAll('g.st-sel').data(s ? [s] : [])
            .join(enter => enter.append('g').attr('class', 'st-sel').attr('transform', at).style('opacity', 0));
        lab.selectAll('circle').data(d => [d]).join('circle').attr('r', d => d.r + 3.5);
        lab.selectAll('text').data(d => [d]).join('text')
            .attr('y', d => -d.r - 6).attr('text-anchor', d => (d.x > W - 120 ? 'end' : d.x < x0 + 60 ? 'start' : 'middle'))
            .text(d => `${d.name} ${d.share == null ? '' : d.share.toFixed(d.share < 10 ? 1 : 0) + '%'}`);
        // a new economy: the ring moves there (or fades in); a redraw of the same one (a resize) puts it there at once
        if (moved) lab.interrupt().transition().duration(motionDuration(450)).ease(d3.easeCubicInOut).attr('transform', at).style('opacity', 1);
        else if (s) lab.interrupt().attr('transform', at).style('opacity', 1);
    }
}
