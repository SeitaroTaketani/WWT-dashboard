// The treatment page's 2.5D map: where people live (the population grid as columns), the wastewater treatment plants on
// record (dots) and the largest cities (labels).
//
// Everything is drawn in the UN map's frame (real longitude − CONFIG.geoLonOffset) so the plants, cells and cities line
// up with the UN TopoJSON. The world and its regions use Equal Earth (as the Trade & Tariff Monitor); an economy uses a
// Lambert azimuthal equal-area projection centred on its people, so cells keep their true size. Scene: X east, Z south,
// Y up; the camera is orthographic and renders on demand (invalidate()).
import * as THREE from 'three';
import * as d3 from 'd3';
import * as topojson from 'topojson-client';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { CONFIG } from '../config.js';
import { prefersReducedMotion } from '../motion.js';

const OFF = CONFIG.geoLonOffset;
const toMap = (lon) => ((lon - OFF + 540) % 360) - 180;
const SIZE = 1000;                  // an economy's people fit a square of this many scene units
const WORLD_W = 2000;               // the world's width in scene units
const TEX_MAX = 4096;
const deg = Math.PI / 180;

// People per km²: one blue, darker where more people live (absolute bins, the same in every view)
export const DENSITY = {
    domain: [10, 50, 250, 1000, 5000],
    colors: ['#d6e7f4', '#a8cdea', '#6eaedd', '#2f8acb', '#0d5ea3', '#003a75'],
};
const densityColor = d3.scaleThreshold().domain(DENSITY.domain).range(DENSITY.colors);
// The other colouring of the columns: the share of a cell's people with no plant on record within 10 km (grey where a plant
// is near everyone, then the Monitor's purple of need; one hue, checked light to dark). Height stays the density.
export const REACH = {
    domain: [0.05, 0.35, 0.65, 0.95],
    colors: ['#b2abb4', '#a78eaf', '#9a72a6', '#8a579a', '#783f89'],
};
const reachColor = d3.scaleThreshold().domain(REACH.domain).range(REACH.colors);
// Level of treatment: primary · secondary · advanced (yellow to red-orange, light to dark: never the blue of the people;
// adjacent steps checked for colour-blind separation). Each dot has a thin white rim, so it reads on light and dark columns.
export const LEVEL_COLORS = ['#f9d65c', '#f39200', '#d9480f'];
// Dot diameter (CSS px) by people served, per kind of view: [smallest, added at the cap], cap. `f` shrinks the dots of an
// economy with many plants (plantScale), so its people stay visible between them.
export const PLANT_SIZE = { world: [1.4, 4.6], region: [2.2, 9], economy: [4.5, 17], cap: 2e6 };
// Dots drawn many at once (the world, a region) are a little transparent, so the columns show through where plants are dense
const PLANT_ALPHA = { world: 0.7, region: 0.85, economy: 1 };
// The white rim (CSS px): none on the smallest dots (it would turn them white), up to 1 px
const plantRim = (d) => Math.min(1, Math.max(0, (d - 2.5) * 0.4));
export const plantOuter = (pop, kind, f = 1) => { const d = plantDiameter(pop, kind, f); return d + 2 * plantRim(d); };
// Tallest column, as a share of the view's span (sqrt of the density, capped): low enough that columns do not hide one another
const H_MAX = { world: 0.055, region: 0.06, economy: 0.09 };
const GAP = { '3d': 0.84, flat: 0.96 };       // column width as a share of its cell
export const plantDiameter = (pop, kind, f = 1) => {
    const [a, b] = PLANT_SIZE[kind];
    return f * (a + b * Math.sqrt(Math.min(pop, PLANT_SIZE.cap) / PLANT_SIZE.cap));
};
export const plantScale = (n) => Math.max(0.42, Math.min(1, Math.sqrt(150 / Math.max(n, 1))));
const COLUMN_FADE_TO = new THREE.Color('#f3f1ee');     // the ground the economy's columns fade to under a city's cells
const TILT = 42;          // the camera's angle from straight down (degrees) on a whole place
// The economy under the pointer (or the strip's), so it is clear what a click opens: its columns tinted navy, its land
// tinted where no column stands, its outline drawn over everything but the plants
const HOVER_NAVY = new THREE.Color('#004990');
const HOVER_FILL = new THREE.MeshBasicMaterial({ color: HOVER_NAVY, transparent: true, opacity: 0.13, depthWrite: false, side: THREE.DoubleSide });
const HOVER_LINE = new THREE.LineBasicMaterial({ color: HOVER_NAVY, transparent: true, opacity: 0.9, depthWrite: false, depthTest: false });

// The TopoJSON was built for planar rendering; d3-geo is spherical (see map3d.js rewind)
function rewind(f) {
    const fix = (poly) => d3.geoArea({ type: 'Polygon', coordinates: poly }) > 2 * Math.PI ? poly.map(r => r.slice().reverse()) : poly;
    const g = f.geometry;
    if (g?.type === 'Polygon') g.coordinates = fix(g.coordinates);
    else if (g?.type === 'MultiPolygon') g.coordinates = g.coordinates.map(fix);
    return f;
}

// Population grid file (scripts/process_treatment.py write_grid). far: per cell, the share of its people with no plant on
// record within 10 km (0–255), or null
export function decodeGrid(buf) {
    const dv = new DataView(buf);
    const n = dv.getUint32(24, true), flags = dv.getUint32(28, true);
    const head = { lon0: dv.getFloat64(0, true), lat0: dv.getFloat64(8, true), step: dv.getFloat64(16, true), n };
    if (flags & 2) {          // a city's window (data/treatment/city/): people first, then byte-sized columns and rows
        return {
            ...head, pop: new Float32Array(buf, 32, n), col: new Uint8Array(buf, 32 + 4 * n, n), row: new Uint8Array(buf, 32 + 5 * n, n), eco: null,
            far: flags & 4 ? new Uint8Array(buf, 32 + 6 * n, n) : null,
        };
    }
    const end = 32 + (flags & 1 ? 10 : 8) * n;
    return {
        ...head,
        col: new Uint16Array(buf, 32, n), row: new Uint16Array(buf, 32 + 2 * n, n), pop: new Float32Array(buf, 32 + 4 * n, n),
        eco: flags & 1 ? new Uint16Array(buf, 32 + 8 * n, n) : null,      // economy index (plants.json isos), 65535 = none
        far: flags & 4 ? new Uint8Array(buf, end, n) : null,
    };
}

// Areas of no economy (Jammu and Kashmir, Kosovo, …) belong to none. A region's view shows them with the region of the
// economies around them, so its map has no hole and shows nothing of another region: per cell, the economy with most
// cells in the first ring of cells around it that has any (65535: none within 5°). Once per grid; g._at: (row, col) → cell.
function nearestEco(g) {
    if (g._near) return g._near;
    const key = (r, c) => r * 65536 + c, at = new Map(), ncol = Math.round(360 / g.step), R = Math.round(5 / g.step);
    for (let i = 0; i < g.n; i++) at.set(key(g.row[i], g.col[i]), i);
    const near = new Uint16Array(g.n), count = new Map();
    for (let i = 0; i < g.n; i++) {
        near[i] = g.eco[i];
        for (let k = 1; k <= R && near[i] === 65535; k++) {
            count.clear();
            for (let dr = -k; dr <= k; dr++) {
                const step = Math.abs(dr) === k ? 1 : 2 * k;      // the ring only: whole top and bottom rows, the sides' ends
                for (let dc = -k; dc <= k; dc += step) {
                    const j = at.get(key(g.row[i] + dr, (g.col[i] + dc + ncol) % ncol));
                    if (j != null && g.eco[j] !== 65535) count.set(g.eco[j], (count.get(g.eco[j]) || 0) + 1);
                }
            }
            let bn = 0;
            for (const [e, c] of count) if (c > bn) { near[i] = e; bn = c; }
        }
    }
    g._at = at;
    g._near = near;
    return near;
}

// Merge 2×2 cells (the world at 0.5° instead of 0.25°); a merged cell keeps the economy of its most populous part
export function coarsen(g) {
    const m = new Map();
    for (let i = 0; i < g.n; i++) {
        const k = (g.row[i] >> 1) * 65536 + (g.col[i] >> 1);
        const c = m.get(k), f = g.far ? g.pop[i] * g.far[i] : 0;
        if (!c) m.set(k, { p: g.pop[i], f, top: g.pop[i], e: g.eco ? g.eco[i] : 65535 });
        else { c.p += g.pop[i]; c.f += f; if (g.pop[i] > c.top) { c.top = g.pop[i]; c.e = g.eco ? g.eco[i] : 65535; } }
    }
    const n = m.size, col = new Uint16Array(n), row = new Uint16Array(n), pop = new Float32Array(n), eco = new Uint16Array(n);
    const far = g.far ? new Uint8Array(n) : null;
    let i = 0;
    for (const [k, c] of m) {
        row[i] = Math.floor(k / 65536); col[i] = k % 65536; pop[i] = c.p; eco[i] = c.e;
        if (far) far[i] = Math.round(c.f / c.p);
        i++;
    }
    return { lon0: g.lon0, lat0: g.lat0, step: g.step * 2, n, col, row, pop, eco, far };
}

// Cell centres in the map frame, their area (km²) and density
function cellsOf(g) {
    const n = g.n, lon = new Float64Array(n), lat = new Float64Array(n), dens = new Float32Array(n);
    const side = g.step * 111.32;
    for (let i = 0; i < n; i++) {
        lat[i] = g.lat0 - (g.row[i] + 0.5) * g.step;
        lon[i] = toMap(g.lon0 + (g.col[i] + 0.5) * g.step);
        dens[i] = g.pop[i] / Math.max(side * side * Math.cos(lat[i] * deg), 1e-3);
    }
    return { lon, lat, dens };
}

// Columns: the top in the legend's colour, the sides shaded as if lit from the north-west and darker near the ground, so
// heights read without lights (colours are linear here; the last line converts them for the screen). Each column carries
// both colourings (instanceColor: people per km², aAlt: REACH) and uMix blends them, so a switch is a short fade. uFade
// pales them towards the ground (the economy's cells around a city drawn in 1 km cells; the rest of the world while the
// camera flies into an economy). aEco: the column's economy (plants.json isos; -1 none); uHover: the economy under the
// pointer, tinted navy and never paled.
function columnMaterial(mix = 0) {
    return new THREE.ShaderMaterial({
        uniforms: { uFade: { value: 0 }, uBg: { value: COLUMN_FADE_TO }, uMix: { value: mix }, uHover: { value: -1 }, uNavy: { value: HOVER_NAVY } },
        vertexShader: `
            attribute vec3 aAlt;
            attribute float aEco;
            uniform float uMix;
            uniform float uHover;
            uniform vec3 uNavy;
            varying vec3 vColor;
            varying float vShade;
            varying float vHover;
            void main() {
                vHover = uHover >= 0.0 && abs(aEco - uHover) < 0.5 ? 1.0 : 0.0;
                vColor = mix(mix(instanceColor, aAlt, uMix), uNavy, 0.5 * vHover);
                float side = normal.x < -0.5 ? 0.8 : normal.x > 0.5 ? 0.56 : normal.z > 0.5 ? 0.5 : 0.72;
                vShade = normal.y > 0.5 ? 1.0 : side * mix(0.7, 1.0, position.y);
                gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
            }`,
        fragmentShader: `
            uniform float uFade;
            uniform vec3 uBg;
            varying vec3 vColor;
            varying float vShade;
            varying float vHover;
            void main() {
                gl_FragColor = vec4(mix(vColor * vShade, uBg, uFade * (1.0 - vHover)), 1.0);
                #include <colorspace_fragment>
            }`,
    });
}

// Both colourings of a set of columns and their economy (idx: the grid's cell of each column; null = the same order)
function paintColumns(mesh, g, c, idx = null) {
    const n = mesh.count, alt = new Float32Array(n * 3), eco = new Float32Array(n), col = new THREE.Color();
    for (let j = 0; j < n; j++) {
        const i = idx ? idx[j] : j, dens = densityColor(c.dens[i]);
        mesh.setColorAt(j, col.set(dens));
        col.set(g.far ? reachColor(g.far[i] / 255) : dens).toArray(alt, j * 3);
        eco[j] = g.eco && g.eco[i] !== 65535 ? g.eco[i] : -1;
    }
    mesh.geometry.setAttribute('aAlt', new THREE.InstancedBufferAttribute(alt, 3));
    mesh.geometry.setAttribute('aEco', new THREE.InstancedBufferAttribute(eco, 1));
    mesh.instanceColor.needsUpdate = true;
}

const wquantile = (vals, w, q) => {
    const idx = d3.range(vals.length).sort((a, b) => vals[a] - vals[b]);
    const tot = d3.sum(w);
    let acc = 0;
    for (const i of idx) { acc += w[i]; if (acc >= q * tot) return vals[i]; }
    return vals[idx[idx.length - 1]];
};

export class TreatmentMap {
    constructor(el, handlers = {}) {
        this.el = el;
        this.handlers = handlers;
        this.levels = [true, true, true];
        this.mode = '3d';
        this.colorBy = 'density';     // the columns' colour: 'density' (people per km²) or 'reach' (REACH)
        // screen area covered by the panel (left), the tools (right) and the strip (bottom); `legend` {w, h}: the legend's
        // corner (bottom right), which the place in view goes above or to the left of
        this.inset = { left: 0, bottom: 0, right: 0, top: 0, legend: null };
        this.grow = 1;            // the columns' height while they rise (0 → 1)
        this.mix = 0;             // the columns' colouring shown: 0 = density, 1 = REACH (in between while it changes)
        this._tw = {};            // running animations, by key (_tween)
        this.moving = Promise.resolve();      // the camera's last move (_moveTo)
        this._hoverCache = new Map();
        const { width, height } = el.getBoundingClientRect();

        this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
        this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
        this.renderer.setSize(width, height);
        this.renderer.setClearColor(0x000000, 0);
        el.appendChild(this.renderer.domElement);
        this.labels = new CSS2DRenderer();
        this.labels.setSize(width, height);
        this.labels.domElement.className = 'tp-labels';
        el.appendChild(this.labels.domElement);

        this.scene = new THREE.Scene();
        this.camera = new THREE.OrthographicCamera(-width / 2, width / 2, height / 2, -height / 2, -20000, 20000);
        this.camera.up.set(0, 1, 0);
        this.controls = new OrbitControls(this.camera, this.renderer.domElement);
        Object.assign(this.controls, { enableDamping: false, screenSpacePanning: false, zoomToCursor: true, rotateSpeed: 0.5 });
        this.controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE };
        this.controls.touches = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_ROTATE };
        this.controls.addEventListener('change', () => { this.invalidate(); this._nearSoon(); });

        this.groundMat = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false });
        this.ground = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), this.groundMat);
        this.ground.renderOrder = -1;
        this.scene.add(this.ground);
        this.cityGroup = new THREE.Group();
        this.scene.add(this.cityGroup);
        this.raycaster = new THREE.Raycaster();
        this.plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

        this._bindPointer();
        new ResizeObserver(() => this.resize()).observe(el);
        this.dirty = true;
        const loop = () => { if (this.dirty) { this.dirty = false; this._render(); } requestAnimationFrame(loop); };
        requestAnimationFrame(loop);
    }

    invalidate() { this.dirty = true; }

    // One animation per key: a new one takes over (finishing the old one's `done` first). fn gets t from 0 to 1.
    // Instant with reduced motion.
    _tween(key, ms, fn, done) {
        const prev = this._tw[key];
        if (prev) { cancelAnimationFrame(prev.raf); this._tw[key] = null; prev.done?.(); }
        if (!ms || prefersReducedMotion()) { fn(1); this.invalidate(); done?.(); return; }
        const t0 = performance.now(), tw = { raf: 0, done };
        this._tw[key] = tw;
        const step = () => {
            const t = Math.min(1, (performance.now() - t0) / ms);
            fn(t);
            this.invalidate();
            if (t < 1) tw.raf = requestAnimationFrame(step);
            else { this._tw[key] = null; done?.(); }
        };
        step();
    }

    setStatic({ topo, plants, cities, isoOfFeature }) {
        this.features = topojson.feature(topo, topo.objects['economies-color']).features.map(rewind);
        this.borders = ['plain-borders', 'dashed-borders', 'dotted-borders', 'dash-dotted-borders']
            .map(k => topojson.feature(topo, topo.objects[k]));
        this.isoOfFeature = isoOfFeature;
        this.plantsData = plants;
        this.citiesData = cities;
    }

    // view: { kind: 'world' | 'region' | 'economy', iso, region, grid, regionIsos: Set, coords: [lon, lat] (real) }
    // animate: the camera moves within the world's map; between two maps (an economy has its own) the old one fades out
    // over the new. from: the economy left for the world or a region: the camera starts on it and pulls back.
    show(view, { animate = false, from = null } = {}) {
        const sameProj = this.view && view.kind !== 'economy' && this.view.kind !== 'economy';
        if (animate && this.view && !sameProj) this._crossfade();
        this.view = view;
        this.clearDetail();
        this.setHover(null);
        for (const o of this._hoverCache.values()) o?.children.forEach(c => c.geometry.dispose());
        this._hoverCache.clear();
        this._tween('colour', 0, () => { this.mix = this.colorBy === 'reach' ? 1 : 0; });
        this._project(view);
        this._drawGround();
        this._buildColumns();
        this._buildPlants();
        this._buildCities();
        const r = animate && from && view.kind !== 'economy' ? (this.fit(false), this.placeRect(from)) : null;
        if (r) {
            // out of an economy: it stays marked while the rest of the world comes back around it
            this.frameRect(r, { polar: TILT });
            this.fit(true);
            this.setHover(from);
            this._paleOthers(0.65, 0, 900);
            this.moving.then(() => { if (this.hoverIso === from) this.setHover(null); });
        } else this.fit(animate && sameProj);
        this._growIn();
    }

    // the columns rise from the ground when a place opens (not with reduced motion, nor on the flat map)
    _growIn() {
        if (this.mode === 'flat') { this._tween('grow', 0, () => { this.grow = 1; }); return; }
        this._tween('grow', 650, (t) => { this.grow = d3.easeCubicOut(t); });
    }

    // The last frame laid over the map and faded out, so a switch between two maps (the world and an economy's own)
    // reads as one move. The WebGL canvas keeps its last frame (preserveDrawingBuffer).
    _crossfade() {
        if (prefersReducedMotion()) return;
        const src = this.renderer.domElement, cv = document.createElement('canvas');
        cv.width = src.width; cv.height = src.height;
        cv.className = 'tp-fade';
        cv.getContext('2d').drawImage(src, 0, 0);
        this.labels.domElement.before(cv);
        requestAnimationFrame(() => requestAnimationFrame(() => { cv.style.opacity = '0'; }));
        setTimeout(() => cv.remove(), 800);
    }

    // ── Projection and focus ─────────────────────────────────────────────────
    _project(v) {
        if (v.kind === 'economy') {
            const c = v.grid ? cellsOf(v.grid) : null;
            let cLon, cLat;
            if (c && c.lon.length) {
                // the people's centre (unit vectors, so economies across the 180° line work)
                let x = 0, y = 0, z = 0;
                for (let i = 0; i < c.lon.length; i++) {
                    const w = v.grid.pop[i], la = c.lat[i] * deg, lo = c.lon[i] * deg;
                    x += w * Math.cos(la) * Math.cos(lo); y += w * Math.cos(la) * Math.sin(lo); z += w * Math.sin(la);
                }
                cLon = Math.atan2(y, x) / deg; cLat = Math.atan2(z, Math.hypot(x, y)) / deg;
            } else {
                [cLon, cLat] = [toMap(v.coords[0]), v.coords[1]];
            }
            const p0 = d3.geoAzimuthalEqualArea().rotate([-cLon, -cLat]).scale(1).translate([0, 0]).precision(0.2);
            let x0 = -0.004, x1 = 0.004, y0 = -0.004, y1 = 0.004;
            if (c && c.lon.length > 2) {
                const xs = [], ys = [];
                for (let i = 0; i < c.lon.length; i++) { const p = p0([c.lon[i], c.lat[i]]); xs.push(p[0]); ys.push(p[1]); }
                const w = Array.from(v.grid.pop);
                // most of the people (so remote islands do not shrink the economy to a dot)
                [x0, x1, y0, y1] = [wquantile(xs, w, 0.004), wquantile(xs, w, 0.996), wquantile(ys, w, 0.004), wquantile(ys, w, 0.996)];
            }
            const big = this._largestPart(v.iso);
            if (big) {
                const b = d3.geoPath(p0).bounds(big);
                if (b.flat().every(isFinite)) [x0, x1, y0, y1] = [Math.min(x0, b[0][0]), Math.max(x1, b[1][0]), Math.min(y0, b[0][1]), Math.max(y1, b[1][1])];
            }
            const pad = 0.012 * Math.max(x1 - x0, y1 - y0) + 0.002;
            x0 -= pad; x1 += pad; y0 -= pad; y1 += pad;
            const k = SIZE / Math.max(x1 - x0, y1 - y0);
            const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
            this.proj = p0.scale(k).translate([-cx * k, -cy * k]);
            this.focus = [(x0 - cx) * k, (y0 - cy) * k, (x1 - cx) * k, (y1 - cy) * k];
            this.span = SIZE;
            const m = SIZE * 0.75;
            this.texRect = [this.focus[0] - m, this.focus[1] - m, this.focus[2] + m, this.focus[3] + m];
        } else {
            const s = WORLD_W / (2 * 2.7064);
            this.proj = d3.geoEqualEarth().scale(s).translate([0, 0]).precision(0.2);
            this.texRect = [-WORLD_W / 2 - 10, -1.3174 * s - 10, WORLD_W / 2 + 10, 1.3174 * s + 10];
            if (v.kind === 'region') {
                const xs = [], ys = [], w = [];
                for (const [iso, c] of v.regionCoords) {
                    const p = this.proj([toMap(c[0]), c[1]]);
                    xs.push(p[0]); ys.push(p[1]); w.push(Math.sqrt(v.pops[iso] || 1));
                }
                let [x0, x1, y0, y1] = [wquantile(xs, w, 0.01), wquantile(xs, w, 0.99), wquantile(ys, w, 0.01), wquantile(ys, w, 0.99)];
                const pad = 0.12 * Math.max(x1 - x0, y1 - y0);
                this.focus = [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
            } else {
                this.focus = [-WORLD_W / 2, -1.25 * s, WORLD_W / 2, 1.05 * s];
            }
            this.span = Math.max(this.focus[2] - this.focus[0], this.focus[3] - this.focus[1]);
        }
        // cells drawn: around the focus (a region shows only its part of the world grid)
        const [a, b, c, d] = this.focus, m = 0.35 * this.span;
        this.cellRect = v.kind === 'region' ? [a - m, b - m, c + m, d + m] : this.texRect;
    }

    _largestPart(iso) {
        let best = null, area = 0;
        for (const f of this.features) {
            if (this.isoOfFeature(f) !== iso || !f.geometry) continue;
            const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
            for (const p of polys) {
                const g = { type: 'Polygon', coordinates: p }, a = d3.geoArea(g);
                if (a > area) { area = a; best = g; }
            }
        }
        return best;
    }

    // ── Ground: the UN map, the place in focus emphasised ────────────────────
    _drawGround() {
        const [x0, y0, x1, y1] = this.texRect;
        const W = TEX_MAX, H = Math.max(256, Math.min(TEX_MAX, Math.round(W * (y1 - y0) / (x1 - x0))));
        const sx = W / (x1 - x0), sy = H / (y1 - y0);
        if (!this.canvas) this.canvas = document.createElement('canvas');
        const cv = this.canvas;
        cv.width = W; cv.height = H;
        const ctx = cv.getContext('2d');
        ctx.clearRect(0, 0, W, H);
        // the scene projection, scaled into the texture's pixels
        const s = this.proj.scale(), t = this.proj.translate();
        this.proj.scale(s * sx).translate([(t[0] - x0) * sx, (t[1] - y0) * sy]);
        const path = d3.geoPath(this.proj, ctx);
        const v = this.view;
        const inFocus = (iso) => v.kind === 'world' || (v.kind === 'region' ? v.regionIsos.has(iso) : iso === v.iso);
        if (this.view.kind === 'world' || this.view.kind === 'region') {
            ctx.beginPath(); path({ type: 'Sphere' }); ctx.fillStyle = 'rgba(255,255,255,0.35)'; ctx.fill();
        }
        for (const f of this.features) {
            const iso = this.isoOfFeature(f);
            ctx.beginPath(); path(f);
            ctx.fillStyle = !iso ? '#dcd6d0' : inFocus(iso) ? (v.kind === 'economy' ? '#f6f4f1' : '#e8e3de') : '#eeebe8';
            ctx.fill();
        }
        const dashes = [[], [9, 6], [2, 5], [9, 5, 2, 5]];
        this.borders.forEach((fc, i) => {
            ctx.beginPath(); path(fc);
            ctx.setLineDash(dashes[i]); ctx.strokeStyle = '#ffffff'; ctx.lineWidth = v.kind === 'economy' ? 3 : 2; ctx.stroke();
        });
        ctx.setLineDash([]);
        if (v.kind === 'economy') {
            const f = this.features.filter(ft => this.isoOfFeature(ft) === v.iso);
            ctx.beginPath(); f.forEach(ft => path(ft));
            ctx.strokeStyle = '#8c8279'; ctx.lineWidth = 2.5; ctx.stroke();
        } else {
            ctx.beginPath(); path({ type: 'Sphere' }); ctx.strokeStyle = 'rgba(0,73,144,0.18)'; ctx.lineWidth = 2.5; ctx.stroke();
        }
        this.proj.scale(s).translate(t);

        if (this.groundMat.map) this.groundMat.map.dispose();
        const tex = new THREE.CanvasTexture(cv);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
        this.groundMat.map = tex;
        this.groundMat.needsUpdate = true;
        this.ground.scale.set(x1 - x0, 1, y1 - y0);
        this.ground.position.set((x0 + x1) / 2, 0, (y0 + y1) / 2);
    }

    // ── People: one column per cell, as high as the density (square root), coloured by it (or by REACH) ──
    _buildColumns() {
        if (this.columns) { this.scene.remove(this.columns); this.columns.geometry.dispose(); this.columns.material.dispose(); }
        this.columns = null;
        const v = this.view, g = v.grid;
        if (!g || !g.n) return;
        const c = cellsOf(g);
        const keep = [];
        const [fx0, fy0, fx1, fy1] = this.cellRect;
        const pts = new Float32Array(g.n * 2);
        const isos = this.plantsData.isos, near = v.kind === 'region' && g.eco ? nearestEco(g) : null;
        const own = near ? (i) => near[i] !== 65535 && v.regionIsos.has(isos[near[i]]) : () => true;
        for (let i = 0; i < g.n; i++) {
            if (!own(i)) continue;
            const p = this.proj([c.lon[i], c.lat[i]]);
            if (!p || p[0] < fx0 || p[0] > fx1 || p[1] < fy0 || p[1] > fy1) continue;
            pts[2 * i] = p[0]; pts[2 * i + 1] = p[1];
            keep.push(i);
        }
        const dens = keep.map(i => c.dens[i]).sort((a, b) => a - b);
        const cap = Math.max(50, dens[Math.floor(dens.length * 0.995)] || 50);
        const hMax = this.span * H_MAX[v.kind];
        const half = g.step / 2;
        const box = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
        const mesh = new THREE.InstancedMesh(box, columnMaterial(this.mix), keep.length);
        this.cellIndex = keep;
        this.cellHeights = new Float32Array(keep.length);
        this.cellDims = new Float32Array(keep.length * 4);
        keep.forEach((i, j) => {
            const a = this.proj([c.lon[i] - half, c.lat[i]]), b = this.proj([c.lon[i] + half, c.lat[i]]);
            const n = this.proj([c.lon[i], c.lat[i] + half]), s = this.proj([c.lon[i], c.lat[i] - half]);
            const o = [pts[2 * i], pts[2 * i + 1]];
            const half2 = (p, q) => 2 * Math.min(p ? Math.hypot(p[0] - o[0], p[1] - o[1]) : Infinity, q ? Math.hypot(q[0] - o[0], q[1] - o[1]) : Infinity);
            const w = Math.min(half2(a, b), this.span) || 1;        // the cell's full size; _applyMode leaves the gap
            const d = Math.min(half2(n, s), this.span) || 1;
            const h = Math.max(this.span * 0.0006, hMax * Math.sqrt(Math.min(c.dens[i], cap) / cap));
            this.cellHeights[j] = h;
            this.cellDims.set([pts[2 * i], pts[2 * i + 1], w, d], j * 4);
        });
        paintColumns(mesh, g, c, keep);
        mesh.instanceMatrix.needsUpdate = true;
        mesh.computeBoundingSphere();
        this.columns = mesh;
        this.cells = c;
        this.densCap = cap;
        this.scene.add(mesh);
        this._applyMode(false);
    }

    // The columns' colouring: people per km² ('density') or the share with no plant on record within 10 km ('reach'),
    // blended over half a second so the eye can follow which places change
    setColorBy(k) {
        if (k === this.colorBy) return;
        this.colorBy = k;
        const from = this.mix, to = k === 'reach' ? 1 : 0;
        this._tween('colour', 500, (t) => {
            this.mix = from + (to - from) * d3.easeCubicInOut(t);
            for (const m of [this.columns?.material, this.detail?.mesh.material]) if (m) m.uniforms.uMix.value = this.mix;
        });
    }

    // Instance matrices of a set of columns: [x, z, w, d] per cell, its height; `hide` (a mask) puts a column away
    _place(mesh, dims, heights, flatH, hide = null) {
        const m = new THREE.Matrix4(), flat = this.mode === 'flat', gap = GAP[this.mode];
        for (let j = 0; j < heights.length; j++) {
            const [x, z, w, d] = dims.subarray(j * 4, j * 4 + 4);
            if (hide?.[j]) m.makeScale(0, 0, 0).setPosition(x, 0, z);
            else m.makeScale(w * gap, flat ? flatH : heights[j], d * gap).setPosition(x, 0, z);
            mesh.setMatrixAt(j, m);
        }
        mesh.instanceMatrix.needsUpdate = true;
        mesh.computeBoundingSphere();
    }

    _placeColumns() {
        if (this.columns) this._place(this.columns, this.cellDims, this.cellHeights, this.span * 0.0004, this.detail?.on ? this.detail.under : null);
        const D = this.detail;
        if (D) this._place(D.mesh, D.dims, D.heights, D.span * 0.0004);
    }

    _applyMode(fit = true) {
        this._placeColumns();
        this._applyTilt();
        if (fit) this.fit(true);
        this.invalidate();
    }

    _applyTilt() {
        this.controls.minPolarAngle = 0;
        this.controls.maxPolarAngle = this.mode === 'flat' ? 0.0001 : 62 * deg;
    }

    // To the flat map: the columns sink while the camera turns to look straight down, then lie flat. Back to 3D: they rise.
    setMode(mode) {
        if (mode === this.mode) return;
        this.mode = mode;
        if (mode === 'flat' && this.columns && !prefersReducedMotion()) {
            const from = this.grow;
            this._tween('grow', 380, (t) => { this.grow = from * (1 - d3.easeCubicIn(t)); }, () => { this.grow = 1; this._placeColumns(); });
            this.fit(true);
            this.moving.then(() => this._applyTilt());     // the tilt is limited once the camera has turned
            return;
        }
        this._applyMode(true);
        if (mode === '3d') this._growIn();
    }

    // ── Plants: screen-space dots over everything, the largest first ─────────
    _buildPlants() {
        if (this.plantPts) { this.scene.remove(this.plantPts); this.plantPts.geometry.dispose(); }
        const P = this.plantsData, v = this.view, kind = v.kind;
        const idx = [];
        const eco = v.kind === 'economy' ? P.isos.indexOf(v.iso) : -2;
        for (let i = 0; i < P.lon.length; i++) {
            if (kind === 'economy' && P.e[i] !== eco) continue;
            if (kind === 'region' && !this._inRegion(P.e[i], P.lon[i], P.lat[i])) continue;
            idx.push(i);
        }
        const n = idx.length, pos = new Float32Array(n * 3), size = new Float32Array(n), color = new Float32Array(n * 3);
        const cl = LEVEL_COLORS.map(h => new THREE.Color(h));
        this.plantF = kind === 'economy' ? plantScale(n) : 1;
        idx.forEach((i, j) => {
            const p = this.proj([toMap(P.lon[i]), P.lat[i]]) || [1e6, 1e6];
            pos.set([p[0], 0, p[1]], j * 3);
            size[j] = plantDiameter(P.pop[i], kind, this.plantF);
            const c = cl[P.lvl[i]];
            color.set([c.r, c.g, c.b], j * 3);
        });
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
        geo.setAttribute('aColor', new THREE.BufferAttribute(color, 3));
        geo.setAttribute('aLvl', new THREE.BufferAttribute(Float32Array.from(idx, i => P.lvl[i]), 1));
        if (!this.plantMat) {
            this.plantMat = new THREE.ShaderMaterial({
                // the dot plus a white rim (plantRim: none on the smallest dots, which it would turn white, up to 1 px)
                // uOn: each level shown (1) or not (0); in between while a level is ticked on or off, its dots shrink and fade
                uniforms: { uScale: { value: 1 }, uAlpha: { value: 1 }, uOn: { value: new THREE.Vector3(...this.levels.map(Number)) } },
                vertexShader: `
                    attribute float aSize; attribute vec3 aColor; attribute float aLvl;
                    uniform float uScale; uniform vec3 uOn;
                    varying vec3 vColor; varying float vSize; varying float vRim; varying float vOn;
                    void main() {
                        vColor = aColor;
                        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
                        float rim = clamp((aSize - 2.5) * 0.4, 0.0, 1.0);
                        vOn = aLvl < 0.5 ? uOn.x : aLvl < 1.5 ? uOn.y : uOn.z;
                        vRim = rim * uScale;
                        vSize = (aSize + 2.0 * rim) * uScale * vOn;
                        gl_PointSize = vSize;
                    }`,
                fragmentShader: `
                    uniform float uAlpha; varying vec3 vColor; varying float vSize; varying float vRim; varying float vOn;
                    void main() {
                        float R = vSize * 0.5, d = length(gl_PointCoord - 0.5) * vSize, aa = 0.8;
                        float alpha = 1.0 - smoothstep(R - aa, R, d);
                        if (alpha <= 0.0) discard;
                        float rim = vRim > 0.0 ? smoothstep(R - vRim - aa, R - vRim, d) : 0.0;
                        gl_FragColor = vec4(mix(vColor, vec3(1.0), rim), alpha * uAlpha * vOn);
                        #include <colorspace_fragment>
                    }`,
                transparent: true, depthTest: false, depthWrite: false,
            });
        }
        this.plantMat.uniforms.uScale.value = this.renderer.getPixelRatio();
        this.plantMat.uniforms.uAlpha.value = PLANT_ALPHA[kind];
        this.plantPts = new THREE.Points(geo, this.plantMat);
        this.plantPts.renderOrder = 10;
        this.plantPts.frustumCulled = false;
        this.plantIdx = idx;
        this.scene.add(this.plantPts);
    }

    setLevels(on) {
        this.levels = on.slice();
        if (!this.plantMat) return;
        const u = this.plantMat.uniforms.uOn.value, from = u.clone(), to = new THREE.Vector3(...on.map(Number));
        this._tween('levels', 320, (t) => u.lerpVectors(from, to, d3.easeCubicOut(t)));
    }

    // A plant or a city (its economy's index, real lon/lat) in the region in view; one of no economy goes with the region
    // of the economies around its cell (nearestEco)
    _inRegion(e, lon, lat) {
        const isos = this.plantsData.isos, v = this.view;
        if (isos[e]) return v.regionIsos.has(isos[e]);
        const g = v.grid, near = g?.eco ? nearestEco(g) : null;
        if (!near) return false;
        const r0 = Math.floor((g.lat0 - lat) / g.step), c0 = Math.floor((lon - g.lon0) / g.step);
        for (let dr = -1; dr <= 1; dr++) {
            for (let dc = -1; dc <= 1; dc++) {
                const j = g._at.get((r0 + dr) * 65536 + c0 + dc);
                if (j != null && near[j] !== 65535) return v.regionIsos.has(isos[near[j]]);
            }
        }
        return false;
    }

    // ── Cities: the largest urban centres in view, labelled ─────────────────
    _buildCities() {
        for (const o of [...this.cityGroup.children]) { o.element.remove(); this.cityGroup.remove(o); }
        const C = this.citiesData, v = this.view, isos = this.plantsData.isos;
        const want = v.kind === 'economy' ? 14 : v.kind === 'region' ? 16 : 26;
        const eco = v.kind === 'economy' ? isos.indexOf(v.iso) : -2;
        const pick = [];
        for (let i = 0; i < C.name.length && pick.length < want; i++) {     // sorted by people
            if (v.kind === 'economy' && C.e[i] !== eco) continue;
            if (v.kind === 'region' && !this._inRegion(C.e[i], C.lon[i], C.lat[i])) continue;
            pick.push(i);
        }
        if (v.kind === 'economy') {        // the capital, even when it is not among the largest
            const cap = C.cap.findIndex((x, i) => x && C.e[i] === eco);
            if (cap >= 0 && !pick.includes(cap)) pick.push(cap);
        }
        this.cityLabels = pick.map((i, rank) => {
            const el = document.createElement('div');
            el.className = 'tp-city' + (C.n[i] ? '' : ' none') + (C.cap[i] ? ' cap' : '') + (rank < 3 ? ' big' : '');
            el.innerHTML = `<i></i><span>${C.name[i]}</span>`;
            el.dataset.city = i;
            el.addEventListener('pointerenter', (e) => this.handlers.onCity?.(i, e));
            el.addEventListener('pointerleave', () => this.handlers.onCity?.(null));
            el.addEventListener('click', () => this.handlers.onCityClick?.(i));
            const o = new CSS2DObject(el);
            const p = this.proj([toMap(C.lon[i]), C.lat[i]]) || [1e6, 1e6];
            o.position.set(p[0], 0, p[1]);
            o.center.set(0, 0.5);
            this.cityGroup.add(o);
            return { o, el, rank, w: 14 + C.name[i].length * (rank < 3 ? 7.4 : 6.6) };
        });
    }

    // the labels that fit, the largest cities first
    _declutter() {
        const placed = [], v = new THREE.Vector3(), W = this.el.clientWidth, H = this.el.clientHeight;
        const I = this.inset, lg = I.legend;
        for (const L of this.cityLabels || []) {
            v.copy(L.o.position).project(this.camera);
            const x = (v.x + 1) / 2 * W, y = (1 - v.y) / 2 * H;
            const box = [x - 5, y - 9, x + L.w, y + 9];
            const out = x < I.left || y > H - I.bottom || x > W || y < 0 || (lg && box[2] > W - lg.w && box[3] > H - I.bottom - lg.h);
            const hit = out || placed.some(b => !(box[2] < b[0] || box[0] > b[2] || box[3] < b[1] || box[1] > b[3]));
            L.el.style.visibility = hit ? 'hidden' : 'visible';
            if (!hit) placed.push(box);
        }
    }

    // ── Camera ───────────────────────────────────────────────────────────────
    resize() {
        const { width, height } = this.el.getBoundingClientRect();
        if (!width || !height) return;
        this.renderer.setSize(width, height);
        this.labels.setSize(width, height);
        Object.assign(this.camera, { left: -width / 2, right: width / 2, top: height / 2, bottom: -height / 2 });
        this.camera.updateProjectionMatrix();
        if (this.plantMat) this.plantMat.uniforms.uScale.value = this.renderer.getPixelRatio();
        this.invalidate();
    }

    // tilt: a fixed angle from straight down (degrees), or null for the rule below
    _pose(target, zoom, tilt = null) {
        // closer in, the camera looks more from above (tilted columns of coarse cells hide one another); a city in 1 km
        // cells is seen at the same tilt as the whole place
        const D = this.detail, ref = D && zoom >= D.minZoom ? D.zoom : this.fitZoom;
        const closer = ref ? THREE.MathUtils.clamp(Math.log2(zoom / ref) / 2, 0, 1) : 0;
        const polar = this.mode === 'flat' ? 0.0001 : (tilt ?? TILT - 24 * closer) * deg;
        const dist = 4000;
        return {
            target: target.clone(),
            position: new THREE.Vector3(target.x, target.y + dist * Math.cos(polar), target.z + dist * Math.sin(polar)),
            zoom,
        };
    }

    // Frame a rectangle of the ground (scene x0, z0, x1, z1) in the part of the map the panel and the strip leave free.
    // whole: the place in full (sets the zoom the columns and limits refer to); move: false only measures; polar: a fixed
    // tilt (_pose). Returns the zoom; this.moving resolves when the camera is there.
    frameRect(rect, { animate = false, whole = false, move = true, polar = null } = {}) {
        const W = this.el.clientWidth, H = this.el.clientHeight;
        if (!W || !H) return null;
        const [x0, z0, x1, z1] = rect;
        const ctr = new THREE.Vector3((x0 + x1) / 2, 0, (z0 + z1) / 2);
        const cam = this.camera.clone();
        const pose = this._pose(ctr, 1, polar);
        cam.position.copy(pose.position); cam.zoom = 1; cam.lookAt(ctr); cam.updateProjectionMatrix(); cam.updateMatrixWorld();
        // room for the columns on the whole place; closer in they shrink with the zoom (_render), so the ground decides
        const hTop = this.mode === 'flat' || !whole ? 0 : this.span * H_MAX[this.view?.kind || 'world'] * 0.9;
        const corners = [];
        for (const x of [x0, x1]) for (const z of [z0, z1]) for (const y of [0, hTop]) corners.push(new THREE.Vector3(x, y, z).project(cam));
        const bx = d3.extent(corners, p => p.x), by = d3.extent(corners, p => p.y);
        // the free area: above the legend, or to its left, whichever shows the place larger
        const I = this.inset, lg = I.legend;
        const areas = lg ? [[I.left, I.right, I.bottom + lg.h, I.top], [I.left, Math.max(I.right, lg.w), I.bottom, I.top]]
            : [[I.left, I.right, I.bottom, I.top]];
        let best = null;
        for (const [l, r, b, t] of areas) {
            const a = { L: l / W * 2 - 1, R: 1 - r / W * 2, B: b / H * 2 - 1, T: 1 - t / H * 2 };
            a.zoom = 0.95 * Math.min((a.R - a.L) / (bx[1] - bx[0]), (a.T - a.B) / (by[1] - by[0]));
            if (!best || a.zoom > best.zoom) best = a;
        }
        const { L, R, B, T, zoom } = best;
        cam.zoom = zoom; cam.updateProjectionMatrix(); cam.updateMatrixWorld();
        // the ground point now at the free area's centre should be the rectangle's centre
        const ndc = new THREE.Vector2((L + R) / 2, (B + T) / 2);
        this.raycaster.setFromCamera(ndc, cam);
        const q = new THREE.Vector3();
        this.raycaster.ray.intersectPlane(this.plane, q);
        // at zoom z the box's centre sits at z × its centre at zoom 1: move the camera by the ground vector between the two
        const boxC = new THREE.Vector2((bx[0] + bx[1]) / 2 * zoom, (by[0] + by[1]) / 2 * zoom);
        this.raycaster.setFromCamera(boxC, cam);
        const qb = new THREE.Vector3();
        this.raycaster.ray.intersectPlane(this.plane, qb);
        const target = ctr.clone().add(qb.sub(q));
        const end = this._pose(target, zoom, polar);
        if (!move) return zoom;
        if (whole) {          // the whole place: the zoom the columns' height and the zoom limits refer to
            this.fitZoom = zoom;
            this.controls.minZoom = zoom * 0.45;
            this.controls.maxZoom = zoom * (this.view?.kind === 'economy' ? 80 : 40);
        }
        this.moving = this._moveTo(end, animate);
        return zoom;
    }

    fit(animate = false) {
        const [x0, y0, x1, y1] = this.focus;
        this.frameRect([x0, y0, x1, y1], { animate, whole: true });
    }

    // The ground rectangle of an economy in the map in view: its largest land and most of its people, as its own map frames
    // it (_project); null when it has neither
    placeRect(iso) {
        let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
        const big = this._largestPart(iso);
        if (big) {
            const b = d3.geoPath(this.proj).bounds(big);
            if (b.flat().every(isFinite)) [x0, z0, x1, z1] = [b[0][0], b[0][1], b[1][0], b[1][1]];
        }
        const g = this.view?.grid, e = this.plantsData.isos.indexOf(iso);
        if (g?.eco && this.cellIndex && e >= 0) {
            const xs = [], zs = [], w = [];
            this.cellIndex.forEach((i, j) => { if (g.eco[i] === e) { xs.push(this.cellDims[4 * j]); zs.push(this.cellDims[4 * j + 1]); w.push(g.pop[i]); } });
            if (xs.length > 2) {
                x0 = Math.min(x0, wquantile(xs, w, 0.004)); x1 = Math.max(x1, wquantile(xs, w, 0.996));
                z0 = Math.min(z0, wquantile(zs, w, 0.004)); z1 = Math.max(z1, wquantile(zs, w, 0.996));
            }
        }
        if (!isFinite(x0)) return null;
        const pad = 0.06 * Math.max(x1 - x0, z1 - z0) + this.span * 0.004;
        return [x0 - pad, z0 - pad, x1 + pad, z1 + pad];
    }

    // On the world's map: fly to an economy (before its own map replaces this one), marked, the rest paling. Resolves
    // when there.
    flyToPlace(iso) {
        const r = this.view && this.view.kind !== 'economy' ? this.placeRect(iso) : null;
        if (!r) return Promise.resolve();
        this.setHover(iso);
        this._paleOthers(0, 0.65, 700);
        this.frameRect(r, { animate: true, polar: TILT });
        return this.moving;
    }

    // the columns of every economy but the marked one (setHover) pale towards the ground, or come back
    _paleOthers(from, to, ms) {
        const u = this.columns?.material.uniforms.uFade;
        if (u) this._tween('fade', ms, (t) => { u.value = from + (to - from) * d3.easeCubicOut(t); });
    }

    // Fly to real lon/lat at `k` times the fitted zoom
    flyTo(lon, lat, k = 6) {
        const p = this.proj([toMap(lon), lat]);
        if (!p) return;
        const r = this.span / (2 * k);
        this.frameRect([p[0] - r, p[1] - r, p[0] + r, p[1] + r], { animate: true });
    }

    // ── A city in 1 km cells (data/treatment/city/), over the economy's coarser cells ─────────────────────────
    // Shown while the camera is close (the economy's cells under it put away); zoomed out, the coarse cells come back.
    // frame: fly to the city's window (a click on the city); otherwise the camera stays (zoomed in by hand). key: the city.
    setDetail(grid, { frame = true, key = null } = {}) {
        if (this.view?.kind !== 'economy' || !grid?.n) return;
        if (this.detail && key != null && this.detail.key === key) {
            if (frame) this.frameRect(this.detail.rect, { animate: true });
            return;
        }
        this.clearDetail();
        const c = cellsOf(grid), n = grid.n, half = grid.step / 2;
        const dims = new Float32Array(n * 4), heights = new Float32Array(n);
        let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
        for (let i = 0; i < n; i++) {
            const o = this.proj([c.lon[i], c.lat[i]]);
            const a = this.proj([c.lon[i] - half, c.lat[i]]), b = this.proj([c.lon[i] + half, c.lat[i]]);
            const s = this.proj([c.lon[i], c.lat[i] - half]), t = this.proj([c.lon[i], c.lat[i] + half]);
            if (!o || !a || !b || !s || !t) continue;
            const w = Math.hypot(b[0] - a[0], b[1] - a[1]), d = Math.hypot(t[0] - s[0], t[1] - s[1]);
            dims.set([o[0], o[1], w, d], i * 4);
            x0 = Math.min(x0, o[0] - w / 2); x1 = Math.max(x1, o[0] + w / 2);
            z0 = Math.min(z0, o[1] - d / 2); z1 = Math.max(z1, o[1] + d / 2);
        }
        if (!isFinite(x0)) return;
        const span = Math.max(x1 - x0, z1 - z0);
        const sorted = Array.from(c.dens).sort((p, q) => p - q);
        const cap = Math.max(1000, sorted[Math.floor(n * 0.995)] || 1000);
        for (let i = 0; i < n; i++) heights[i] = Math.max(span * 0.0006, span * 0.14 * Math.sqrt(Math.min(c.dens[i], cap) / cap));
        const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), columnMaterial(this.mix), n);
        paintColumns(mesh, grid, c);
        mesh.visible = false;
        // the economy's cells whose centre lies in the window
        const under = new Uint8Array(this.cellIndex?.length || 0);
        for (let j = 0; j < under.length; j++) {
            const x = this.cellDims[j * 4], z = this.cellDims[j * 4 + 1];
            under[j] = x >= x0 && x <= x1 && z >= z0 && z <= z1 ? 1 : 0;
        }
        const pad = span * 0.12;
        const framed = [x0 - pad, z0 - pad, x1 + pad, z1 + pad];
        const zoom = this.frameRect(framed, { move: false }) || this.camera.zoom;
        this.detail = {
            key, grid, cells: c, dims, heights, mesh, rect: framed, span, under, zoom, on: false, t0: 0,
            minZoom: Math.max((this.fitZoom || 0) * 2, zoom * 0.35),
        };
        this._place(mesh, dims, heights, span * 0.0004);
        this.scene.add(mesh);
        if (frame) this.frameRect(framed, { animate: true });
        this.invalidate();
    }

    clearDetail() {
        const D = this.detail;
        if (!D) return;
        this.scene.remove(D.mesh);
        D.mesh.geometry.dispose();
        D.mesh.material.dispose();
        this.detail = null;
        this._tween('fade', 0, () => { if (this.columns) this.columns.material.uniforms.uFade.value = 0; });
        if (D.on) this._placeColumns();
        this.invalidate();
    }

    // zoomed in by hand on an economy: ask for the 1 km cells of the city nearest the centre (main.js decides)
    _nearSoon() {
        clearTimeout(this._nearT);
        this._nearT = setTimeout(() => {
            if (this.view?.kind !== 'economy' || !this.fitZoom || this.camera.zoom < 2.5 * this.fitZoom) return;
            const t = this.controls.target, r = this.detail?.rect;
            if (r && t.x >= r[0] && t.x <= r[2] && t.z >= r[1] && t.z <= r[3]) return;
            const ll = this.proj.invert([t.x, t.z]);
            if (ll && isFinite(ll[0])) this.handlers.onNear?.(((ll[0] + OFF + 540) % 360) - 180, ll[1]);
        }, 250);
    }

    zoomBy(f) {
        const z = THREE.MathUtils.clamp(this.camera.zoom * f, this.controls.minZoom, this.controls.maxZoom);
        this.moving = this._moveTo({ target: this.controls.target.clone(), position: this.camera.position.clone(), zoom: z }, true);
    }

    // Move the camera to a pose: pan and zoom together on a smooth path that keeps the way in sight (d3.interpolateZoom:
    // a long move pulls back a little first), the tilt turned along. Resolves when there, or when another move takes over.
    _moveTo(end, animate) {
        const W = Math.max(1, this.el.clientWidth), t0 = this.controls.target.clone();
        const iz = d3.interpolateZoom([t0.x, t0.z, W / this.camera.zoom], [end.target.x, end.target.z, W / end.zoom]);
        const s0 = new THREE.Spherical().setFromVector3(this.camera.position.clone().sub(t0));
        const s1 = new THREE.Spherical().setFromVector3(end.position.clone().sub(end.target));
        const dTheta = ((s1.theta - s0.theta + 3 * Math.PI) % (2 * Math.PI)) - Math.PI;
        const sp = new THREE.Spherical(), off = new THREE.Vector3();
        const apply = (t) => {
            const e = t < 1 ? d3.easeCubicInOut(t) : 1, [x, z, w] = iz(e);
            this.controls.target.set(x, t0.y + (end.target.y - t0.y) * e, z);
            sp.set(s0.radius + (s1.radius - s0.radius) * e, s0.phi + (s1.phi - s0.phi) * e, s0.theta + dTheta * e);
            this.camera.position.copy(this.controls.target).add(off.setFromSpherical(sp));
            this.camera.zoom = W / w;
            this.camera.updateProjectionMatrix();
            this.controls.update();
        };
        const ms = animate ? THREE.MathUtils.clamp(iz.duration * 0.5, 550, 1100) : 0;
        return new Promise((resolve) => this._tween('move', ms, apply, resolve));
    }

    // ── The economy under the pointer: a tint and an outline ─────────────────
    setHover(iso) {
        if (iso === this.hoverIso) return;
        this.hoverIso = iso;
        if (this.columns) this.columns.material.uniforms.uHover.value = iso ? this.plantsData.isos.indexOf(iso) : -1;
        if (this.hoverObj) this.scene.remove(this.hoverObj);
        this.hoverObj = null;
        if (iso && this.view && !(this.view.kind === 'economy' && iso === this.view.iso)) {
            if (!this._hoverCache.has(iso)) this._hoverCache.set(iso, this._hoverShape(iso));
            this.hoverObj = this._hoverCache.get(iso);
            if (this.hoverObj) {
                // just above the ground; on the flat map, above the flat columns
                this.hoverObj.position.y = this.span * (this.mode === 'flat' ? 0.0006 : 0.00001);
                this.scene.add(this.hoverObj);
            }
        }
        this.invalidate();
    }

    // Its land, every part (holes, such as an economy it encloses, left out)
    _hoverShape(iso) {
        const shapes = [], seg = [];
        for (const f of this.features) {
            if (this.isoOfFeature(f) !== iso || !f.geometry) continue;
            const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.type === 'MultiPolygon' ? f.geometry.coordinates : [];
            for (const poly of polys) {
                const rings = poly.map(r => r.map(p => this.proj(p)).filter(Boolean));
                if (rings[0].length < 3) continue;
                const shape = new THREE.Shape(rings[0].map(([x, z]) => new THREE.Vector2(x, z)));
                for (const h of rings.slice(1)) if (h.length >= 3) shape.holes.push(new THREE.Path(h.map(([x, z]) => new THREE.Vector2(x, z))));
                shapes.push(shape);
                for (const r of rings) for (let k = 0; k < r.length; k++) { const a = r[k], b = r[(k + 1) % r.length]; seg.push(a[0], 0, a[1], b[0], 0, b[1]); }
            }
        }
        if (!shapes.length) return null;
        const grp = new THREE.Group();
        const fill = new THREE.Mesh(new THREE.ShapeGeometry(shapes).rotateX(Math.PI / 2), HOVER_FILL);
        const line = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(seg, 3)), HOVER_LINE);
        fill.renderOrder = 1; line.renderOrder = 5;
        grp.add(fill, line);
        return grp;
    }

    _render() {
        // zoomed in, the columns shrink so they keep about the height they had on the whole place (no wall of blue)
        if (this.columns) this.columns.scale.y = this.grow * (this.fitZoom ? Math.min(1, Math.pow(this.fitZoom / this.camera.zoom, 1.5)) : 1);
        // a city's 1 km cells: shown when close enough, rising the first time (then the same height rule)
        const D = this.detail;
        if (D) {
            const on = this.camera.zoom >= D.minZoom;
            if (on !== D.on) {
                D.on = on;
                D.mesh.visible = on;
                const u = this.columns?.material.uniforms.uFade;
                if (u) { const from = u.value, to = on ? 0.78 : 0; this._tween('fade', 400, (t) => { u.value = from + (to - from) * t; }); }
                this._placeColumns();
                if (on && !D.t0) D.t0 = performance.now();
            }
            if (on) {
                const t = prefersReducedMotion() || this.mode === 'flat' ? 1 : Math.min(1, (performance.now() - D.t0) / 650);
                D.mesh.scale.y = this.grow * (1 - Math.pow(1 - t, 3)) * Math.min(1, Math.pow(D.zoom / this.camera.zoom, 1.5));
                if (t < 1) this.invalidate();
            }
        }
        this.renderer.render(this.scene, this.camera);
        this.labels.render(this.scene, this.camera);
        this._declutter();
        this.handlers.onRender?.();
    }

    // ── Pointing: a plant, a cell, or the land of an economy ────────────────
    _bindPointer() {
        const el = this.renderer.domElement;
        let pending = null, down = null;
        el.addEventListener('pointermove', (e) => {
            pending = e;
            if (this._raf) return;
            this._raf = requestAnimationFrame(() => { this._raf = null; this.handlers.onHover?.(this.pick(pending), pending); });
        });
        el.addEventListener('pointerleave', () => this.handlers.onHover?.(null));
        el.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
        el.addEventListener('click', (e) => {
            if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4) return;   // a drag, not a click
            this.handlers.onClick?.(this.pick(e), e);
        });
    }

    pick(e) {
        if (!this.view) return null;
        const r = this.el.getBoundingClientRect();
        const mx = e.clientX - r.left, my = e.clientY - r.top;
        const ndc = new THREE.Vector2(mx / r.width * 2 - 1, -(my / r.height) * 2 + 1);
        // a plant: the nearest drawn dot under the pointer (the smallest on top wins ties)
        if (this.plantPts) {
            const pos = this.plantPts.geometry.getAttribute('position').array, lvl = this.plantPts.geometry.getAttribute('aLvl').array;
            const sz = this.plantPts.geometry.getAttribute('aSize').array;
            const v = new THREE.Vector3();
            let best = -1, bestD = Infinity;
            for (let j = 0; j < this.plantIdx.length; j++) {
                if (!this.levels[lvl[j]]) continue;
                v.set(pos[3 * j], 0, pos[3 * j + 2]).project(this.camera);
                const d = Math.hypot((v.x + 1) / 2 * r.width - mx, (1 - v.y) / 2 * r.height - my);
                if (d <= sz[j] / 2 + 3 && d <= bestD) { best = j; bestD = d; }
            }
            if (best >= 0) return { type: 'plant', i: this.plantIdx[best] };
        }
        this.raycaster.setFromCamera(ndc, this.camera);
        const D = this.detail?.on ? this.detail : null;
        if (this.mode !== 'flat') {
            const dh = D && this.raycaster.intersectObject(D.mesh, false)[0];
            if (dh) return { type: 'cell', ...this._detailInfo(dh.instanceId) };
            const hit = this.columns && this.raycaster.intersectObject(this.columns, false)[0];
            if (hit) return { type: 'cell', ...this._cellInfo(hit.instanceId) };
        }
        const q = new THREE.Vector3();
        if (!this.raycaster.ray.intersectPlane(this.plane, q)) return null;
        if (this.mode === 'flat') {
            const inCell = (dims, j) => Math.abs(q.x - dims[j * 4]) <= dims[j * 4 + 2] / 2 && Math.abs(q.z - dims[j * 4 + 1]) <= dims[j * 4 + 3] / 2;
            if (D) for (let j = 0; j < D.heights.length; j++) if (inCell(D.dims, j)) return { type: 'cell', ...this._detailInfo(j) };
            if (this.columns) {
                for (let j = 0; j < this.cellIndex.length; j++) {
                    if (!D?.under[j] && inCell(this.cellDims, j)) return { type: 'cell', ...this._cellInfo(j) };
                }
            }
        }
        const ll = this.proj.invert([q.x, q.z]);
        if (!ll || !isFinite(ll[0])) return null;
        const f = this.features.find(ft => d3.geoContains(ft, ll));
        const iso = f ? this.isoOfFeature(f) : null;
        return iso ? { type: 'land', iso } : null;
    }

    // iso: the economy the cell belongs to (the world's and the regions' cells; null in an economy's own grid)
    _cellInfo(j) {
        const i = this.cellIndex[j], g = this.view.grid, e = g.eco ? g.eco[i] : 65535;
        return {
            pop: g.pop[i], dens: this.cells.dens[i], km: g.step * 111.32, far: g.far ? g.far[i] / 255 : null,
            iso: e === 65535 ? null : this.plantsData.isos[e] || null,
        };
    }

    _detailInfo(i) {
        const D = this.detail;
        return { pop: D.grid.pop[i], dens: D.cells.dens[i], km: D.grid.step * 111.32, far: D.grid.far ? D.grid.far[i] / 255 : null };
    }
}
