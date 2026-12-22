// Visual flow editor: pan/zoom canvas, draggable nodes, connections, inspector, validation, test mode.
import { h, clear, icon, svg, toast } from './dom.js';
import { api, ApiError } from './api.js';
import { t, errText, vText } from './i18n.js';

const NODE_W = 224;
const ICONS = { start: 'play', text: 'mail', condition: 'branch', delay: 'clock', random: 'dice', action: 'bolt', end: 'stop' };
const OPS = ['contains', 'equals', 'starts_with', 'ends_with', 'contains_any', 'contains_all'];
const FILTERS = ['any', 'contains_any', 'contains_all', 'starts_with', 'equals'];
const clone = (o) => JSON.parse(JSON.stringify(o));
const rid = () => Math.random().toString(36).slice(2, 8);

export async function mountEditor(root, flowId, { exit }) {
  let data;
  try {
    const [f, ty, pg] = await Promise.all([api('GET', `/flows/${flowId}`), api('GET', '/node-types'), api('GET', '/pages')]);
    data = { f, ty, pg };
  } catch (e) {
    root.append(h('div', { class: 'main' }, h('div', { class: 'msg err' }, e instanceof ApiError ? errText(e.code) : errText('error')), h('a', { class: 'btn', href: '#/flows' }, t('back'))));
    return { destroy() {}, isDirty: () => false };
  }
  const types = Object.fromEntries(data.ty.types.map((x) => [x.type, x]));
  const handlesOf = (n) => {
    if (n.type === 'random') return n.config.branches.map((b) => b.id);
    return types[n.type].handles;
  };

  // ---------- state ----------
  const nodes = new Map();
  let edges = []; // {source, handle, target, vis, hit}
  const view = { x: 40, y: 40, k: 1 };
  let sel = null; // {kind:'node'|'edge', id}
  let dirty = false;
  let version = data.f.flow.version;
  let name = data.f.flow.name;
  let status = data.f.flow.status;
  let validation = data.f.validation;
  let armed = null;
  let testOpen = false;
  let destroyed = false;
  let vTimer = null;
  let showV = false;
  const ptrs = new Map();

  // ---------- DOM ----------
  const world = h('div', { class: 'world' });
  const edgeSvg = svg('svg', { class: 'edges' });
  world.append(edgeSvg);
  const cv = h('div', { class: 'cv' }, world);
  const insp = h('div', { class: 'insp' });
  const pal = h('div', { class: 'pal' });
  const nameInput = h('input', { type: 'text', class: 'nm', value: name, maxLength: 80, 'aria-label': t('flows.name'), oninput: () => { name = nameInput.value; setDirty(); } });
  const statusBadge = h('span', { class: 'badge' });
  const dirtyDot = h('span', { class: 'small', style: 'color:var(--wa)', hidden: true }, t('ed.unsaved'));
  const vBtn = h('button', { class: 'btn sm', onclick: () => { showV = !showV; renderV(); } });
  const testBtn = h('button', { class: 'btn sm', onclick: () => { testOpen = !testOpen; if (!testOpen) clearTrace(); renderInsp(); } }, icon('play', 16), t('ed.test'));
  const saveBtn = h('button', { class: 'btn sm pri', onclick: () => save() }, icon('save', 16), t('save'));
  const actBtn = h('button', { class: 'btn sm', onclick: toggleActive });
  const vBox = h('div', { class: 'vlist', hidden: true });
  const hint = h('div', { class: 'msg warn armhint', hidden: true }, t('ed.arm'));
  const zoom = h('div', { class: 'zoombar' },
    h('button', { class: 'btn ic sm', onclick: () => zoomBy(1.2), 'aria-label': '+' }, icon('plus', 16)),
    h('button', { class: 'btn ic sm', onclick: () => zoomBy(1 / 1.2), 'aria-label': '-' }, icon('minus', 16)),
    h('button', { class: 'btn ic sm', onclick: fit, title: t('ed.fit') }, icon('fit', 16)));
  cv.append(zoom, vBox, hint);
  const ed = h('div', { class: 'ed' },
    h('div', { class: 'ed-top' },
      h('button', { class: 'btn ic sm ghost', onclick: () => exit(), 'aria-label': t('back') }, icon('back', 16)),
      nameInput, statusBadge, dirtyDot, h('div', { class: 'grow' }), vBtn, testBtn, actBtn, saveBtn),
    h('div', { class: 'ed-body' }, pal, cv, insp));
  root.append(ed);

  // ---------- helpers ----------
  const setDirty = (v = true) => { dirty = v; dirtyDot.hidden = !v; if (v) scheduleValidate(); };
  const applyView = () => { world.style.transform = `translate(${view.x}px,${view.y}px) scale(${view.k})`; };
  const toWorld = (cx, cy) => { const r = cv.getBoundingClientRect(); return { x: (cx - r.left - view.x) / view.k, y: (cy - r.top - view.y) / view.k }; };
  const nodeTitle = (n) => n.label || t(`nt.${n.type}`);
  const handleLabel = (n, hd) => {
    if (n.type === 'condition') return t(`h.${hd}`);
    if (n.type === 'random') {
      const total = n.config.branches.reduce((a, b) => a + b.weight, 0) || 1;
      const b = n.config.branches.find((x) => x.id === hd);
      return `${hd.toUpperCase()} · ${Math.round(((b ? b.weight : 0) / total) * 100)}%`;
    }
    return '';
  };
  function summary(n) {
    const c = n.config;
    switch (n.type) {
      case 'start': return c.filter.mode === 'any' ? t('f.event_message') : `${t(`f.filter_${c.filter.mode}`)}: ${c.filter.value}`;
      case 'text': return c.text;
      case 'condition': { const r = c.rules[0]; return r ? `${t(`op.${r.op}`)} ${r.value}${c.rules.length > 1 ? `  +${c.rules.length - 1}` : ''}` : ''; }
      case 'delay': return `${c.seconds}s`;
      case 'random': return c.branches.map((b) => `${b.id.toUpperCase()} ${b.weight}`).join(' · ');
      case 'action': return t(`act.${c.action}`);
      default: return '';
    }
  }

  // ---------- nodes ----------
  function buildNode(n) {
    const el = h('div', { class: 'node', dataset: { key: n.key } },
      h('div', { class: 'nh' }, icon(ICONS[n.type], 16), h('span', { class: 'grow' }, nodeTitle(n))),
      h('div', { class: 'nb' }, summary(n)));
    el.style.setProperty('--nc', `var(--c-${n.type})`);
    if (types[n.type].inputs) el.append(h('div', { class: 'dot in', dataset: { in: '1' } }));
    const hs = handlesOf(n);
    if (hs.length) el.append(h('div', { class: 'nout' }, hs.map((hd) => h('div', { class: 'hrow', dataset: { h: hd } }, handleLabel(n, hd), h('div', { class: 'dot o', dataset: { h: hd, key: n.key } })))));
    el.style.left = `${n.x}px`;
    el.style.top = `${n.y}px`;
    return el;
  }
  function refreshNode(n) {
    const old = n.el;
    n.el = buildNode(n);
    if (old) old.replaceWith(n.el); else world.append(n.el);
    decorate(n);
    // drop edges whose output handle no longer exists
    const hs = handlesOf(n);
    const dead = edges.filter((e) => e.source === n.key && !hs.includes(e.handle));
    if (dead.length) { dead.forEach(removeEdgeEl); edges = edges.filter((e) => !dead.includes(e)); }
    edges.filter((e) => e.source === n.key || e.target === n.key).forEach(drawEdge);
  }
  function decorate(n) {
    n.el.classList.toggle('sel', !!sel && sel.kind === 'node' && sel.id === n.key);
    const ve = validation.errors.some((x) => x.node === n.key);
    const vw = validation.warnings.some((x) => x.node === n.key);
    n.el.classList.toggle('err', ve);
    n.el.classList.toggle('warn', vw);
    if (armed && armed.key === n.key) n.el.querySelector(`.dot.o[data-h="${armed.handle}"]`)?.classList.add('armed');
  }
  const decorateAll = () => nodes.forEach(decorate);
  function addNode(type, x, y) {
    if (type === 'start' && [...nodes.values()].some((n) => n.type === 'start')) return null;
    const n = { key: `${type}_${rid()}`, type, label: '', config: clone(types[type].defaults), x: Math.round(x), y: Math.round(y) };
    nodes.set(n.key, n);
    refreshNode(n);
    select({ kind: 'node', id: n.key });
    const r = cv.getBoundingClientRect();
    const sx = n.x * view.k + view.x; const sy = n.y * view.k + view.y;
    if (sx < 0 || sy < 0 || sx + NODE_W * view.k > r.width || sy + 90 * view.k > r.height) centerOn(n);
    setDirty();
    renderPal();
    return n;
  }
  function removeNode(key) {
    const n = nodes.get(key);
    if (!n) return;
    n.el.remove();
    nodes.delete(key);
    edges.filter((e) => e.source === key || e.target === key).forEach(removeEdgeEl);
    edges = edges.filter((e) => e.source !== key && e.target !== key);
    sel = null; setDirty(); renderInsp(); renderPal();
  }
  function duplicateNode(key) {
    const n = nodes.get(key);
    if (!n || n.type === 'start') return;
    addNode(n.type, n.x + 40, n.y + 40);
    const c = [...nodes.values()].pop();
    c.config = clone(n.config); c.label = n.label;
    refreshNode(c);
    renderInsp();
  }

  // ---------- edges ----------
  function handlePos(key, hd) {
    const n = nodes.get(key);
    const row = n.el.querySelector(`.hrow[data-h="${hd}"]`);
    return { x: n.x + NODE_W, y: n.y + (row ? row.offsetTop + row.offsetHeight / 2 : 40) };
  }
  const inPos = (key) => { const n = nodes.get(key); return { x: n.x, y: n.y + 19 }; };
  const pathD = (a, b) => { const dx = Math.max(60, Math.abs(b.x - a.x) / 2); return `M${a.x} ${a.y} C${a.x + dx} ${a.y} ${b.x - dx} ${b.y} ${b.x} ${b.y}`; };
  function drawEdge(e) {
    if (!nodes.has(e.source) || !nodes.has(e.target)) return;
    const d = pathD(handlePos(e.source, e.handle), inPos(e.target));
    if (!e.vis) {
      e.hit = svg('path', { class: 'hit', 'data-edge': `${e.source}|${e.handle}` });
      e.vis = svg('path', {});
      edgeSvg.append(e.vis, e.hit);
    }
    e.vis.setAttribute('d', d);
    e.hit.setAttribute('d', d);
    e.vis.classList.toggle('sel', !!sel && sel.kind === 'edge' && sel.id === `${e.source}|${e.handle}`);
  }
  function removeEdgeEl(e) { e.vis && e.vis.remove(); e.hit && e.hit.remove(); }
  function addEdge(source, handle, target) {
    const s = nodes.get(source); const d = nodes.get(target);
    if (!s || !d || source === target || !types[d.type].inputs || !handlesOf(s).includes(handle)) return;
    const old = edges.filter((e) => e.source === source && e.handle === handle);
    old.forEach(removeEdgeEl);
    edges = edges.filter((e) => !old.includes(e));
    const e = { source, handle, target };
    edges.push(e);
    drawEdge(e);
    setDirty();
  }

  // ---------- selection ----------
  function select(s) {
    sel = s;
    // Phones: the inspector is a bottom sheet; keep the selected node in the visible top half.
    if (s && s.kind === 'node' && window.innerWidth <= 820) {
      const n = nodes.get(s.id); const r = cv.getBoundingClientRect();
      const sy = n.y * view.k + view.y;
      if (sy + 60 * view.k > r.height * 0.48 || sy < 0) { view.y = r.height * 0.12 - n.y * view.k; applyView(); }
      const sx = n.x * view.k + view.x;
      if (sx < 0 || sx + NODE_W * view.k > r.width) { view.x = (r.width - NODE_W * view.k) / 2 - n.x * view.k; applyView(); }
    }
    nodes.forEach(decorate);
    edges.forEach(drawEdge);
    renderInsp();
  }
  function deleteSelection() {
    if (!sel) return;
    if (sel.kind === 'node') removeNode(sel.id);
    else {
      const [src, hd] = sel.id.split('|');
      const e = edges.find((x) => x.source === src && x.handle === hd);
      if (e) { removeEdgeEl(e); edges = edges.filter((x) => x !== e); }
      sel = null; setDirty(); renderInsp();
    }
  }

  // ---------- pointer interactions ----------
  let gesture = null;
  cv.addEventListener('pointerdown', (ev) => {
    if (ev.target.closest('.zoombar, .vlist, .armhint')) return;
    ptrs.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    cv.setPointerCapture(ev.pointerId);
    if (ptrs.size === 2) { startPinch(); return; }
    if (ptrs.size > 2) return;
    const dot = ev.target.closest('.dot.o');
    const nodeEl = ev.target.closest('.node');
    const edgeKey = ev.target.getAttribute && ev.target.getAttribute('data-edge');
    if (dot) {
      gesture = { type: 'connect', key: dot.dataset.key, handle: dot.dataset.h, sx: ev.clientX, sy: ev.clientY, moved: false, tmp: svg('path', { class: 'tmp' }) };
      edgeSvg.append(gesture.tmp);
    } else if (nodeEl) {
      const key = nodeEl.dataset.key;
      if (armed) { addEdge(armed.key, armed.handle, key); disarm(); return; }
      select({ kind: 'node', id: key });
      const n = nodes.get(key);
      gesture = { type: 'drag', key, sx: ev.clientX, sy: ev.clientY, ox: n.x, oy: n.y, moved: false };
    } else if (edgeKey) {
      disarm(); select({ kind: 'edge', id: edgeKey });
    } else {
      disarm();
      if (sel) select(null);
      gesture = { type: 'pan', sx: ev.clientX, sy: ev.clientY, ox: view.x, oy: view.y };
      cv.classList.add('pan');
    }
  });
  cv.addEventListener('pointermove', (ev) => {
    if (!ptrs.has(ev.pointerId)) return;
    ptrs.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (gesture && gesture.type === 'pinch') return doPinch();
    if (!gesture) return;
    const dx = ev.clientX - gesture.sx; const dy = ev.clientY - gesture.sy;
    if (Math.abs(dx) + Math.abs(dy) > 4) gesture.moved = true;
    if (gesture.type === 'pan') { view.x = gesture.ox + dx; view.y = gesture.oy + dy; applyView(); }
    else if (gesture.type === 'drag' && gesture.moved) {
      const n = nodes.get(gesture.key);
      n.x = Math.round(gesture.ox + dx / view.k); n.y = Math.round(gesture.oy + dy / view.k);
      n.el.style.left = `${n.x}px`; n.el.style.top = `${n.y}px`;
      edges.filter((e) => e.source === n.key || e.target === n.key).forEach(drawEdge);
    } else if (gesture.type === 'connect' && gesture.moved) {
      gesture.tmp.setAttribute('d', pathD(handlePos(gesture.key, gesture.handle), toWorld(ev.clientX, ev.clientY)));
    }
  });
  const endPtr = (ev) => {
    ptrs.delete(ev.pointerId);
    const g = gesture;
    if (g && g.type === 'pinch') { if (ptrs.size < 2) gesture = null; return; }
    gesture = null;
    cv.classList.remove('pan');
    if (!g) return;
    if (g.type === 'drag' && g.moved) setDirty();
    if (g.type === 'connect') {
      g.tmp.remove();
      if (!g.moved) { arm(g.key, g.handle); return; }
      const under = document.elementFromPoint(ev.clientX, ev.clientY);
      const tgt = under && under.closest && under.closest('.node');
      if (tgt) addEdge(g.key, g.handle, tgt.dataset.key);
    }
  };
  cv.addEventListener('pointerup', endPtr);
  cv.addEventListener('pointercancel', endPtr);
  function arm(key, handle) { armed = { key, handle }; hint.hidden = false; nodes.forEach(decorate); }
  function disarm() { armed = null; hint.hidden = true; cv.querySelectorAll('.dot.armed').forEach((d) => d.classList.remove('armed')); }

  function startPinch() {
    const [a, b] = [...ptrs.values()];
    gesture = { type: 'pinch', d: Math.hypot(a.x - b.x, a.y - b.y), k: view.k, vx: view.x, vy: view.y, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
  }
  function doPinch() {
    const [a, b] = [...ptrs.values()];
    if (!b) return;
    const g = gesture; const r = cv.getBoundingClientRect();
    const k = Math.min(2, Math.max(0.2, g.k * (Math.hypot(a.x - b.x, a.y - b.y) / g.d)));
    const mx = (a.x + b.x) / 2; const my = (a.y + b.y) / 2;
    const wx = (g.mx - r.left - g.vx) / g.k; const wy = (g.my - r.top - g.vy) / g.k;
    view.k = k; view.x = mx - r.left - wx * k; view.y = my - r.top - wy * k;
    applyView();
  }
  function zoomAt(f, cx, cy) {
    const r = cv.getBoundingClientRect();
    const k = Math.min(2, Math.max(0.2, view.k * f));
    const wx = (cx - r.left - view.x) / view.k; const wy = (cy - r.top - view.y) / view.k;
    view.k = k; view.x = cx - r.left - wx * k; view.y = cy - r.top - wy * k;
    applyView();
  }
  function zoomBy(f) { const r = cv.getBoundingClientRect(); zoomAt(f, r.left + r.width / 2, r.top + r.height / 2); }
  cv.addEventListener('wheel', (ev) => { ev.preventDefault(); zoomAt(ev.deltaY < 0 ? 1.1 : 1 / 1.1, ev.clientX, ev.clientY); }, { passive: false });
  function fit() {
    const r = cv.getBoundingClientRect();
    if (!nodes.size) { view.x = 40; view.y = 40; view.k = 1; return applyView(); }
    let x1 = Infinity; let y1 = Infinity; let x2 = -Infinity; let y2 = -Infinity;
    nodes.forEach((n) => { x1 = Math.min(x1, n.x); y1 = Math.min(y1, n.y); x2 = Math.max(x2, n.x + NODE_W); y2 = Math.max(y2, n.y + (n.el.offsetHeight || 100)); });
    const k = Math.min(1, (r.width - 60) / (x2 - x1), (r.height - 60) / (y2 - y1));
    view.k = Math.max(0.2, k);
    view.x = (r.width - (x2 - x1) * view.k) / 2 - x1 * view.k;
    view.y = (r.height - (y2 - y1) * view.k) / 2 - y1 * view.k;
    applyView();
  }
  function centerOn(n) {
    const r = cv.getBoundingClientRect();
    view.x = r.width / 2 - (n.x + NODE_W / 2) * view.k; view.y = r.height / 2 - (n.y + 40) * view.k; applyView();
  }

  // ---------- palette (click = add at center, drag = drop where released) ----------
  function renderPal() {
    clear(pal);
    const hasStart = [...nodes.values()].some((n) => n.type === 'start');
    for (const type of Object.keys(types)) {
      const b = h('button', { disabled: type === 'start' && hasStart, style: `border-inline-start:3px solid var(--c-${type})` }, icon(ICONS[type], 16), t(`nt.${type}`));
      b.addEventListener('pointerdown', (ev) => palDrag(ev, type, b));
      pal.append(b);
    }
  }
  function palDrag(ev, type, btn) {
    if (btn.disabled) return;
    const sx = ev.clientX; const sy = ev.clientY;
    let ghost = null;
    const move = (e) => {
      if (!ghost && Math.abs(e.clientX - sx) + Math.abs(e.clientY - sy) > 8) {
        ghost = h('div', { class: 'node', style: `position:fixed;z-index:300;pointer-events:none;width:150px;opacity:.85` }, h('div', { class: 'nh' }, t(`nt.${type}`)));
        ghost.style.setProperty('--nc', `var(--c-${type})`);
        document.body.append(ghost);
      }
      if (ghost) { ghost.style.left = `${e.clientX - 75}px`; ghost.style.top = `${e.clientY - 20}px`; }
    };
    const up = (e) => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
      if (ghost) {
        ghost.remove();
        const r = cv.getBoundingClientRect();
        if (e.clientX > r.left && e.clientX < r.right && e.clientY > r.top && e.clientY < r.bottom) {
          const p = toWorld(e.clientX, e.clientY); addNode(type, p.x - NODE_W / 2, p.y - 20);
        }
      } else {
        // Click: place to the right of the selected node (or last node), else at the view center.
        const anchor = (sel && sel.kind === 'node' && nodes.get(sel.id)) || [...nodes.values()].pop();
        if (anchor) {
          let x = anchor.x + NODE_W + 50; let y = anchor.y;
          const busy = () => [...nodes.values()].some((o) => Math.abs(o.x - x) < NODE_W && Math.abs(o.y - y) < 120);
          while (busy()) y += 130; // never stack on top of an existing node
          addNode(type, x, y);
        }
        else { const r = cv.getBoundingClientRect(); const p = toWorld(r.left + r.width / 2, r.top + r.height / 2); addNode(type, p.x - NODE_W / 2, p.y - 40); }
      }
    };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  }

  // ---------- inspector ----------
  function field(label, control) { return h('label', { class: 'f' }, label, control); }
  function renderInsp() {
    clear(insp);
    insp.classList.toggle('empty', !sel && !testOpen);
    if (testOpen) insp.append(testPanel());
    if (!sel) { if (!testOpen) insp.append(h('p', { class: 'muted' }, t('ed.select_hint'))); return; }
    if (sel.kind === 'edge') {
      insp.append(h('h2', null, t('ed.edge')), h('button', { class: 'btn dan', onclick: deleteSelection }, icon('trash', 16), t('delete')));
      return;
    }
    const n = nodes.get(sel.id);
    if (!n) return;
    const upd = () => { refreshNode(n); setDirty(); };
    insp.append(h('div', { class: 'row sp' }, h('h2', null, t(`nt.${n.type}`)),
      h('div', { class: 'row' },
        n.type !== 'start' ? h('button', { class: 'btn ic sm', title: t('duplicate'), onclick: () => duplicateNode(n.key) }, icon('copy', 16)) : null,
        h('button', { class: 'btn ic sm dan', title: t('delete'), onclick: deleteSelection }, icon('trash', 16)))),
      field(t('ed.label'), h('input', { type: 'text', value: n.label, maxLength: 60, oninput: (e) => { n.label = e.target.value; upd(); } })));
    const c = n.config;
    const reform = () => { upd(); renderInsp(); };
    if (n.type === 'start') {
      const val = h('textarea', { value: c.filter.value, maxLength: 500, hidden: c.filter.mode === 'any', oninput: (e) => { c.filter.value = e.target.value; upd(); } });
      insp.append(field(t('f.event'), h('input', { type: 'text', value: t('f.event_message'), disabled: true })),
        field(t('f.filter'), h('select', { onchange: (e) => { c.filter.mode = e.target.value; reform(); } }, FILTERS.map((m) => h('option', { value: m, selected: c.filter.mode === m }, t(`f.filter_${m}`))))),
        c.filter.mode === 'any' ? null : field(t('f.values'), val));
    } else if (n.type === 'text') {
      const cnt = h('div', { class: 'muted small' }, `${[...c.text].length}/2000 ${t('ed.chars')}`);
      insp.append(field(t('f.text'), h('textarea', { value: c.text, rows: 6, oninput: (e) => { c.text = e.target.value; cnt.textContent = `${[...c.text].length}/2000 ${t('ed.chars')}`; upd(); } })), cnt);
    } else if (n.type === 'condition') {
      insp.append(field(t('f.combine'), h('select', { onchange: (e) => { c.combine = e.target.value; upd(); } }, ['all', 'any'].map((m) => h('option', { value: m, selected: c.combine === m }, t(`f.${m}`))))));
      c.rules.forEach((r, i) => insp.append(h('div', { class: 'stack card', style: 'padding:.6rem' },
        h('div', { class: 'rule' }, h('select', { onchange: (e) => { r.op = e.target.value; upd(); } }, OPS.map((o) => h('option', { value: o, selected: r.op === o }, t(`op.${o}`)))),
          h('button', { class: 'btn ic sm dan', onclick: () => { c.rules.splice(i, 1); reform(); } }, icon('x', 14))),
        h('input', { type: 'text', value: r.value, maxLength: 500, placeholder: t('f.value'), oninput: (e) => { r.value = e.target.value; upd(); } }))));
      if (c.rules.length < 20) insp.append(h('button', { class: 'btn sm', onclick: () => { c.rules.push({ op: 'contains', value: '' }); reform(); } }, icon('plus', 14), t('f.add_rule')));
    } else if (n.type === 'delay') {
      insp.append(field(t('f.seconds'), h('input', { type: 'number', min: 1, max: 82800, value: c.seconds, oninput: (e) => { c.seconds = Math.trunc(Number(e.target.value)) || 0; upd(); } })));
    } else if (n.type === 'random') {
      insp.append(h('div', { class: 'muted small' }, t('f.branches')));
      c.branches.forEach((b, i) => insp.append(h('div', { class: 'rule' }, h('b', { style: 'width:2rem' }, b.id.toUpperCase()),
        h('input', { type: 'number', min: 0, max: 1000, value: b.weight, oninput: (e) => { b.weight = Math.max(0, Math.trunc(Number(e.target.value)) || 0); upd(); } }),
        c.branches.length > 2 ? h('button', { class: 'btn ic sm dan', onclick: () => { c.branches.splice(i, 1); reform(); } }, icon('x', 14)) : null)));
      if (c.branches.length < 6) insp.append(h('button', { class: 'btn sm', onclick: () => {
        let i = 1; while (c.branches.some((b) => b.id === `b${i}`)) i++;
        c.branches.push({ id: `b${i}`, weight: 50 }); reform();
      } }, icon('plus', 14), t('f.add_branch')));
    } else if (n.type === 'action') {
      insp.append(field(t('f.action'), h('select', { onchange: (e) => { c.action = e.target.value; upd(); } }, ['typing_on', 'mark_seen'].map((a) => h('option', { value: a, selected: c.action === a }, t(`act.${a}`))))));
    }
  }

  // ---------- validation ----------
  function scheduleValidate() { clearTimeout(vTimer); vTimer = setTimeout(runValidate, 400); }
  async function runValidate() {
    try { validation = await api('POST', '/flows/validate', graph()); } catch { return; }
    if (destroyed) return;
    decorateAll(); renderV(); renderTop();
  }
  function renderV() {
    const e = validation.errors; const w = validation.warnings;
    clear(vBtn).append(icon(e.length ? 'warn' : 'check', 16), e.length || w.length ? `${e.length} / ${w.length}` : t('ed.valid'));
    vBtn.style.color = e.length ? 'var(--er)' : w.length ? 'var(--wa)' : 'var(--ok)';
    vBox.hidden = !showV;
    clear(vBox);
    if (!e.length && !w.length) vBox.append(h('div', { class: 'muted' }, t('ed.valid')));
    [...e.map((x) => ['e', x]), ...w.map((x) => ['w', x])].forEach(([k, x]) => {
      const n = x.node && nodes.get(x.node);
      vBox.append(h('button', { class: k, onclick: () => { if (n) { select({ kind: 'node', id: n.key }); centerOn(n); } } },
        icon('warn', 14), `${vText(x.code)}${n ? ` — ${nodeTitle(n)}` : ''}${x.handle ? ` (${x.handle})` : ''}`));
    });
  }
  function renderTop() {
    statusBadge.className = `badge ${status}`;
    statusBadge.textContent = t(`status.${status}`);
    clear(actBtn).append(icon(status === 'active' ? 'pause' : 'play', 16), status === 'active' ? t('flows.pause') : t('flows.activate'));
  }

  // ---------- save / activate ----------
  const graph = () => ({
    nodes: [...nodes.values()].map((n) => ({ key: n.key, type: n.type, label: n.label, config: n.config, x: n.x, y: n.y })),
    edges: edges.map((e) => ({ source: e.source, handle: e.handle, target: e.target })),
  });
  async function save() {
    try {
      const r = await api('PUT', `/flows/${flowId}`, { name, version, ...graph() });
      version = r.flow.version; status = r.flow.status; validation = r.validation;
      setDirty(false); decorateAll(); renderV(); renderTop();
      toast(t('saved'), 'ok');
      if (r.paused) toast(t('ed.paused_invalid'), 'error');
      return true;
    } catch (e) {
      toast(e instanceof ApiError ? (e.code === 'version_conflict' ? t('ed.conflict') : errText(e.code)) : errText('error'), 'error');
      return false;
    }
  }
  async function toggleActive() {
    if (dirty && !(await save())) return;
    const next = status === 'active' ? 'paused' : 'active';
    try {
      const r = await api('POST', `/flows/${flowId}/status`, { status: next });
      status = r.flow.status; renderTop();
      for (const w of r.warnings || []) toast(t('overlap', { name: w.name }));
    } catch (e) {
      if (e instanceof ApiError && e.code === 'flow_invalid') { validation = { ...validation, errors: e.body.errors }; showV = true; decorateAll(); renderV(); }
      toast(e instanceof ApiError ? errText(e.code) : errText('error'), 'error');
    }
  }

  // ---------- test mode (simulation only) ----------
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  function clearTrace() {
    nodes.forEach((n) => { n.el.classList.remove('cur', 'done'); n.el.querySelector('.trace-chip')?.remove(); });
    edges.forEach((e) => e.vis && e.vis.classList.remove('trace'));
  }
  function testPanel() {
    const txt = h('input', { type: 'text', placeholder: t('ed.test_text'), maxLength: 2000 });
    const out = h('div', { class: 'stack' });
    const run = async () => {
      clearTrace(); clear(out);
      let r;
      try { r = await api('POST', `/flows/${flowId}/test`, { text: txt.value, ...graph() }); } catch (e) { out.append(h('div', { class: 'msg err' }, e instanceof ApiError ? errText(e.code) : errText('error'))); return; }
      if (!r.triggerMatches) out.append(h('div', { class: 'msg warn' }, t('ed.trigger_no')));
      for (let i = 0; i < r.trace.length; i++) {
        if (destroyed || !testOpen) return;
        const s = r.trace[i]; const n = nodes.get(s.node);
        nodes.forEach((x) => { x.el.classList.remove('cur'); });
        if (n) {
          n.el.classList.add('cur'); n.el.classList.add('done');
          const chipTxt = s.outcome.startsWith('branch:') ? handleLabel(n, s.outcome.slice(7)) : s.outcome === 'error' ? `! ${s.detail || ''}` : s.outcome;
          n.el.querySelector('.trace-chip')?.remove();
          n.el.append(h('span', { class: `trace-chip${s.outcome === 'error' ? ' error' : ''}` }, chipTxt));
          const hd = s.outcome.startsWith('branch:') ? s.outcome.slice(7) : 'out';
          edges.find((e) => e.source === n.key && e.handle === hd)?.vis?.classList.add('trace');
        }
        await sleep(380);
      }
      nodes.forEach((x) => x.el.classList.remove('cur'));
      if (r.error) out.append(h('div', { class: 'msg err' }, `${r.error}`));
      r.replies.forEach((m) => out.append(h('div', { class: 'bubble' }, m)));
    };
    return h('div', { class: 'testbox card' }, h('h2', null, t('ed.test')), h('div', { class: 'msg small' }, t('ed.test_note')), txt,
      h('button', { class: 'btn pri', onclick: run }, icon('play', 16), t('ed.run_test')), h('div', { class: 'muted small' }, t('ed.replies')), out);
  }

  // ---------- keyboard ----------
  const onKey = (ev) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement && document.activeElement.tagName);
    if ((ev.ctrlKey || ev.metaKey) && ev.key === 's') { ev.preventDefault(); save(); return; }
    if (typing) return;
    if (ev.key === 'Delete' || ev.key === 'Backspace') { ev.preventDefault(); deleteSelection(); }
    else if ((ev.ctrlKey || ev.metaKey) && ev.key === 'd' && sel && sel.kind === 'node') { ev.preventDefault(); duplicateNode(sel.id); }
    else if (ev.key === 'Escape') { disarm(); select(null); }
  };
  window.addEventListener('keydown', onKey);

  // ---------- load ----------
  for (const n of data.f.flow.nodes) { const node = { ...n, config: clone(n.config), label: n.label || '' }; nodes.set(node.key, node); refreshNode(node); }
  for (const e of data.f.flow.edges) { const edge = { source: e.source, handle: e.handle, target: e.target }; edges.push(edge); drawEdge(edge); }
  renderPal(); renderInsp(); renderV(); renderTop(); applyView();
  requestAnimationFrame(() => { fit(); edges.forEach(drawEdge); });

  return {
    isDirty: () => dirty,
    destroy() { destroyed = true; clearTimeout(vTimer); window.removeEventListener('keydown', onKey); ed.remove(); },
  };
}
