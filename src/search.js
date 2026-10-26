// "Find an economy": type a few letters, pick from the list (arrows + Enter, or a click). Replaces the exporter / importer pickers.
import { STATE } from './config.js';

export function initSearch(inputId, listId, onPick) {
    const input = document.getElementById(inputId), list = document.getElementById(listId);
    let items = [], at = -1;
    const index = () => Object.entries(STATE.countries)
        .filter(([iso]) => STATE.walls[iso] || STATE.tariffs[iso] || STATE.water[iso])
        .map(([iso, c]) => ({ iso, name: c.name, region: c.region || '' }))
        .sort((a, b) => a.name.localeCompare(b.name));
    let all = null;
    const close = () => { list.classList.add('hidden'); input.setAttribute('aria-expanded', 'false'); at = -1; };
    const draw = () => {
        list.innerHTML = items.map((it, i) => `<li role="option" data-iso="${it.iso}" class="${i === at ? 'on' : ''}" aria-selected="${i === at}">
            <span>${it.name}</span><small>${it.region}</small></li>`).join('') || '<li class="none">No economy of that name</li>';
        list.classList.remove('hidden');
        input.setAttribute('aria-expanded', 'true');
    };
    const pick = (iso) => { close(); input.value = ''; input.blur(); onPick(iso); };
    input.addEventListener('input', () => {
        const q = input.value.trim().toLowerCase();
        if (!q) { close(); return; }
        all ||= index();
        const starts = all.filter(it => it.name.toLowerCase().startsWith(q));
        const has = all.filter(it => !starts.includes(it) && (it.name.toLowerCase().includes(q) || it.iso.toLowerCase() === q));
        items = [...starts, ...has].slice(0, 8);
        at = items.length ? 0 : -1;
        draw();
    });
    input.addEventListener('keydown', (e) => {
        if (list.classList.contains('hidden')) return;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            at = Math.max(0, Math.min(items.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)));
            draw();
        } else if (e.key === 'Enter' && items[at]) { e.preventDefault(); pick(items[at].iso); }
        else if (e.key === 'Escape') { e.stopPropagation(); close(); }
    });
    list.addEventListener('mousedown', (e) => {
        const li = e.target.closest('[data-iso]');
        if (li) { e.preventDefault(); pick(li.dataset.iso); }
    });
    input.addEventListener('blur', () => setTimeout(close, 120));
}
