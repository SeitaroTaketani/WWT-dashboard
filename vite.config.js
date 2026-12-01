import { defineConfig } from 'vite';

// Vendor code changes rarely, so it gets its own long-cacheable chunks: an app update then re-downloads
// only the small app chunk. three.js (~0.6 MB minified, WebGLRenderer alone) cannot be shrunk further,
// hence the raised warning limit.
const vendorChunk = (id) => {
    if (!id.includes('/node_modules/')) return undefined;
    if (id.includes('/three/')) return 'three';
    if (/\/node_modules\/(d3|d3-[^/]+|internmap|delaunator|robust-predicates)\//.test(id)) return 'd3';
    return undefined;
};

// Link previews need absolute URLs: the address the site is published at (override with SITE_URL=… when it moves,
// e.g. to unctad.org). Must end with a slash.
const SITE_URL = (process.env.SITE_URL || 'https://seitarotaketani.github.io/WWT-dashboard/').replace(/\/?$/, '/');
const siteUrl = { name: 'site-url', transformIndexHtml: (html) => html.replaceAll('%SITE_URL%', SITE_URL) };

export default defineConfig({
    base: './',
    root: '.',
    publicDir: 'public',
    plugins: [siteUrl],
    server: { port: 5174 },
    build: {
        outDir: 'dist',
        emptyOutDir: true,
        chunkSizeWarningLimit: 700,
        // two pages: the Monitor (index.html) and "Where wastewater is treated" (treatment.html)
        rollupOptions: { input: { main: 'index.html', treatment: 'treatment.html' }, output: { manualChunks: vendorChunk } },
    },
});
