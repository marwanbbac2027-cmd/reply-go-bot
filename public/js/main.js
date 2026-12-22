import { h, clear, icon, toast, fmtTime } from './dom.js';
import { api, setCsrf, ApiError } from './api.js';
import { t, getLang, setLang, apply, errText } from './i18n.js';
import { mountEditor } from './editor.js';

const root = document.getElementById('root');
let user = null;
let editor = null;
let lastHash = '';
let navOpen = false;

const NAV = [['dashboard', 'home'], ['flows', 'flow'], ['runs', 'runs'], ['facebook', 'fb'], ['settings', 'cog']];
const fail = (e) => toast(e instanceof ApiError ? errText(e.code) : errText('error'), 'error');

async function boot() {
  apply();
  try {
    const me = await api('GET', '/auth/me');
    user = me.user;
    setCsrf(me.csrf);
    route();
  } catch (e) {
    if (e instanceof ApiError && e.code === 'setup_required') return renderMessage(t('setup_required'));
    renderLogin();
  }
}

function renderMessage(msg) {
  clear(root).append(h('div', { class: 'login' }, h('div', { class: 'card msg warn' }, msg)));
}

function langSwitch() {
  return h('button', { class: 'btn sm ghost', onclick: () => { setLang(getLang() === 'ar' ? 'fr' : 'ar'); route(true); } }, getLang() === 'ar' ? 'Français' : 'العربية');
}

function renderLogin() {
  const u = h('input', { type: 'text', autocomplete: 'username', value: 'admin' });
  const p = h('input', { type: 'password', autocomplete: 'current-password' });
  const err = h('div', { class: 'msg err', hidden: true });
  const submit = async (ev) => {
    ev.preventDefault();
    err.hidden = true;
    try {
      const r = await api('POST', '/auth/login', { username: u.value, password: p.value });
      user = r.user; setCsrf(r.csrf);
      location.hash = '#/dashboard';
      route();
    } catch (e) { err.textContent = e instanceof ApiError ? errText(e.code) : errText('error'); err.hidden = false; }
  };
  clear(root).append(h('div', { class: 'login' }, h('form', { class: 'card stack', onsubmit: submit },
    h('div', { class: 'brand' }, h('i'), t('app')),
    h('label', { class: 'f' }, t('username'), u), h('label', { class: 'f' }, t('password'), p), err,
    h('button', { class: 'btn pri', type: 'submit' }, t('login')), h('div', null, langSwitch()))));
}

function parseHash() {
  const [path, qs] = (location.hash.replace(/^#\/?/, '') || 'dashboard').split('?');
  return { parts: path.split('/'), query: new URLSearchParams(qs || '') };
}

async function route(force) {
  if (!user) return;
  const hash = location.hash;
  if (!force && editor && editor.isDirty() && hash !== lastHash && !confirm(t('ed.leave'))) { location.hash = lastHash; return; }
  if (editor) { editor.destroy(); editor = null; }
  lastHash = hash;
  const { parts, query } = parseHash();
  if (parts[0] === 'flows' && /^\d+$/.test(parts[1] || '')) {
    clear(root);
    editor = await mountEditor(root, Number(parts[1]), { exit: () => { editor && (editor.destroy(), editor = null); lastHash = '#/flows'; location.hash = '#/flows'; } });
    return;
  }
  const views = { dashboard: viewDashboard, flows: viewFlows, runs: viewRuns, facebook: viewFacebook, settings: viewSettings };
  const name = views[parts[0]] ? parts[0] : 'dashboard';
  const main = h('main', { class: 'main' }, h('p', { class: 'muted' }, t('loading')));
  const side = h('aside', { class: `side${navOpen ? ' open' : ''}` },
    h('div', { class: 'brand' }, h('i'), t('app')),
    NAV.map(([k, ic]) => h('a', { class: `navbtn${k === name ? ' on' : ''}`, href: `#/${k}`, onclick: () => { navOpen = false; } }, icon(ic), t(`nav.${k}`))),
    h('div', { class: 'grow' }),
    h('div', { class: 'row' }, langSwitch(), h('button', { class: 'btn sm ghost', onclick: logout }, icon('logout', 16), t('logout'))));
  const top = h('div', { class: 'topbar' }, h('button', { class: 'btn ic ghost', onclick: () => side.classList.toggle('open'), 'aria-label': 'menu' }, icon('menu')), h('b', null, t('app')));
  clear(root).append(h('div', { class: 'shell' }, side, h('div', null, top, main)));
  try { await views[name](main, query); } catch (e) {
    if (e instanceof ApiError && e.status === 401) { user = null; renderLogin(); return; }
    clear(main).append(h('div', { class: 'msg err' }, e instanceof ApiError ? errText(e.code) : errText('error')));
  }
}

async function logout() {
  try { await api('POST', '/auth/logout', {}); } catch { /* ignore */ }
  user = null; setCsrf(null); renderLogin();
}

const badge = (s) => h('span', { class: `badge ${s}` }, t(`status.${s}`));
const rerender = () => route(true);

// ---------------- dashboard ----------------
async function viewDashboard(main) {
  const [st, settings, fl, runs] = await Promise.all([api('GET', '/stats'), api('GET', '/settings'), api('GET', '/flows'), api('GET', '/runs?limit=8')]);
  const on = settings.autoReplyEnabled;
  clear(main).append(
    h('div', { class: 'row sp' }, h('h1', null, t('dash.title')), h('a', { class: 'btn pri', href: '#/flows' }, icon('plus'), t('dash.new'))),
    h('div', { class: 'grid', style: 'margin-top:1rem' },
      h('div', { class: 'card stat' }, h('b', { style: `color:var(--${on ? 'ok' : 'er'})` }, on ? t('dash.bot_on') : t('dash.bot_off')), h('span', null, t('dash.bot'))),
      stat(st.inboundTotal24h, t('dash.inbound')),
      stat(st.runs24h.completed + st.runs24h.running + st.runs24h.waiting + st.runs24h.failed, t('dash.runs')),
      stat(st.runs24h.failed, t('dash.failed')), stat(st.waitingNow, t('dash.waiting')), stat(st.errors24h, t('dash.errors')),
      stat(`${st.flows.active}/${fl.flows.length}`, t('dash.flows')), stat(st.pagesConnected, t('dash.pages')),
      h('div', { class: 'card stat' }, h('b', { style: 'font-size:1.05rem' }, fmtTime(st.lastInboundAt, getLang())), h('span', null, t('dash.last')))),
    h('h2', { style: 'margin:1.4rem 0 .6rem' }, t('dash.recent')),
    runsTable(runs.runs));
}
const stat = (n, label) => h('div', { class: 'card stat' }, h('b', null, n), h('span', null, label));
function runsTable(rows, onOpen) {
  if (!rows.length) return h('p', { class: 'muted' }, t('none'));
  return h('div', { class: 'card tablewrap' }, h('table', null,
    h('tbody', null, rows.map((r) => h('tr', { style: onOpen ? 'cursor:pointer' : '', onclick: onOpen ? () => onOpen(r) : null },
      h('td', null, `#${r.id}`), h('td', null, r.flowName), h('td', null, badge(r.status)), h('td', { class: 'muted' }, r.error || ''), h('td', { class: 'muted' }, fmtTime(r.startedAt, getLang())))))));
}

// ---------------- flows ----------------
async function viewFlows(main) {
  const [{ flows }, { pages }] = await Promise.all([api('GET', '/flows'), api('GET', '/pages')]);
  const act = (fn) => async () => { try { await fn(); } catch (e) { fail(e); } await rerender(); };
  const create = async () => {
    const name = prompt(t('flows.name'));
    if (!name) return;
    try { const r = await api('POST', '/flows', { name }); location.hash = `#/flows/${r.flow.id}`; } catch (e) { fail(e); }
  };
  const move = (i, d) => act(async () => {
    const ids = flows.map((f) => f.id); const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    await api('POST', '/flows/reorder', { ids });
  });
  const setStatus = (f, status) => act(async () => {
    const r = await api('POST', `/flows/${f.id}/status`, { status });
    for (const w of r.warnings || []) toast(t('overlap', { name: w.name }), 'info');
  });
  clear(main).append(
    h('div', { class: 'row sp' }, h('h1', null, t('flows.title')), h('button', { class: 'btn pri', onclick: create }, icon('plus'), t('dash.new'))),
    h('p', { class: 'muted small' }, t('flows.priority_hint')),
    flows.length ? h('div', { class: 'list' }, flows.map((f, i) => h('div', { class: 'card item' },
      h('div', { class: 'row' }, h('button', { class: 'btn ic sm ghost', onclick: move(i, -1), disabled: i === 0 }, icon('up', 16)), h('button', { class: 'btn ic sm ghost', onclick: move(i, 1), disabled: i === flows.length - 1 }, icon('down', 16))),
      h('div', { class: 't' }, h('a', { href: `#/flows/${f.id}`, style: 'color:inherit;font-weight:600' }, f.name), ' ', badge(f.status), f.isDefault ? h('span', { class: 'badge' }, t('flows.default')) : null,
        h('div', { class: 'muted small' }, `${f.nodeCount} ${t('flows.nodes')} · ${t('flows.updated')}: ${fmtTime(f.updatedAt, getLang())}`)),
      h('select', { style: 'width:auto', 'aria-label': t('flows.page'), onchange: async (ev) => { try { await api('PUT', `/flows/${f.id}/page`, { pageId: ev.target.value ? Number(ev.target.value) : null }); toast(t('saved'), 'ok'); } catch (e) { fail(e); } } },
        h('option', { value: '' }, t('flows.all_pages')), pages.map((p) => h('option', { value: p.id, selected: f.pageId === p.id }, p.name))),
      h('div', { class: 'row' },
        h('a', { class: 'btn sm', href: `#/flows/${f.id}` }, icon('flow', 16), t('edit')),
        f.status === 'active' ? h('button', { class: 'btn sm', onclick: setStatus(f, 'paused') }, icon('pause', 16), t('flows.pause')) : h('button', { class: 'btn sm', onclick: setStatus(f, 'active') }, icon('play', 16), t('flows.activate')),
        h('button', { class: 'btn sm', title: t(f.isDefault ? 'flows.unset_default' : 'flows.make_default'), onclick: act(() => api('POST', `/flows/${f.id}/default`, { value: !f.isDefault })) }, icon('star', 16)),
        h('button', { class: 'btn sm', title: t('duplicate'), onclick: act(() => api('POST', `/flows/${f.id}/duplicate`, {})) }, icon('copy', 16)),
        h('button', { class: 'btn sm dan', title: t('delete'), onclick: act(async () => { if (confirm(t('confirm_delete'))) await api('DELETE', `/flows/${f.id}`); }) }, icon('trash', 16)))))) : h('p', { class: 'muted' }, t('none')));
}

// ---------------- runs ----------------
async function viewRuns(main) {
  const [{ runs }, { errors }] = await Promise.all([api('GET', '/runs?limit=100'), api('GET', '/errors')]);
  const detail = h('div');
  const open = async (r) => {
    const { events } = await api('GET', `/runs/${r.id}/events`);
    clear(detail).append(h('div', { class: 'card', style: 'margin-top:.8rem' }, h('h2', null, `#${r.id} · ${t('runs.steps')}`),
      h('div', { class: 'tablewrap' }, h('table', null, h('tbody', null, events.map((e) => h('tr', null, h('td', null, e.node || ''), h('td', null, e.type || ''), h('td', null, e.outcome), h('td', { class: 'muted' }, e.detail || ''), h('td', { class: 'muted' }, fmtTime(e.ts, getLang())))))))));
  };
  clear(main).append(h('h1', null, t('runs.title')), h('p', { class: 'muted small' }, t('runs.privacy')),
    h('div', { style: 'margin-top:.8rem' }, runsTable(runs, open)), detail,
    h('h2', { style: 'margin:1.4rem 0 .6rem' }, t('runs.errors')),
    errors.length ? h('div', { class: 'card tablewrap' }, h('table', null, h('tbody', null, errors.map((e) => h('tr', null, h('td', null, e.source), h('td', null, e.code), h('td', { class: 'muted' }, e.detail || ''), h('td', { class: 'muted' }, fmtTime(e.ts, getLang()))))))) : h('p', { class: 'muted' }, t('none')));
}

// ---------------- facebook ----------------
async function viewFacebook(main, query) {
  const [{ pages, facebook, webhook }, pend] = await Promise.all([api('GET', '/pages'), api('GET', '/facebook/pending')]);
  const oauth = query.get('oauth');
  const sendBox = (p) => {
    const psid = h('input', { type: 'text', inputMode: 'numeric', placeholder: t('psid') });
    const text = h('input', { type: 'text', placeholder: t('message'), maxLength: 2000 });
    return h('details', null, h('summary', { class: 'muted small', style: 'cursor:pointer' }, t('fb.testsend')),
      h('div', { class: 'stack', style: 'margin-top:.5rem' }, h('div', { class: 'msg warn small' }, t('fb.testsend_warn')), psid, text,
        h('button', { class: 'btn sm', onclick: async () => { try { await api('POST', `/pages/${p.id}/test-send`, { psid: psid.value.trim(), text: text.value, confirm: true }); toast(t('fb.sent'), 'ok'); } catch (e) { fail(e); } } }, t('fb.send'))));
  };
  clear(main).append(h('h1', null, t('fb.title')),
    h('p', { class: 'muted small' }, t('fb.note')),
    oauth ? h('div', { class: `msg ${oauth === 'ok' ? '' : 'err'}`, style: 'margin:.6rem 0' }, oauth === 'ok' ? t('fb.oauth_ok') : errText(oauth)) : null,
    webhook.envTokenConfigured ? h('p', { class: 'muted small' }, t('fb.env_token')) : null,
    h('div', { class: 'row', style: 'margin:.8rem 0' },
      facebook.configured ? h('a', { class: 'btn pri', href: '/api/facebook/login' }, icon('fb'), t('fb.connect')) : h('div', { class: 'msg warn' }, t('fb.not_configured'))),
    pend.pages.length ? h('div', { class: 'card stack' }, h('h2', null, t('fb.pick')), pend.pages.map((p) => h('div', { class: 'row sp' }, p.name,
      h('button', { class: 'btn sm pri', onclick: async () => { try { await api('POST', '/facebook/connect', { fbPageId: p.id }); await rerender(); } catch (e) { fail(e); } } }, t('fb.connect'))))) : null,
    h('h2', { style: 'margin:1.2rem 0 .6rem' }, t('fb.pages')),
    pages.length ? h('div', { class: 'list' }, pages.map((p) => h('div', { class: 'card stack' },
      h('div', { class: 'row sp' }, h('div', null, h('b', null, p.name), ' ', h('span', { class: `badge ${p.status}` }, t(p.status === 'connected' ? 'fb.connected' : 'fb.disconnected'))),
        p.status === 'connected' ? h('button', { class: 'btn sm dan', onclick: async () => { if (confirm(t('confirm_delete'))) { try { await api('DELETE', `/pages/${p.id}`); await rerender(); } catch (e) { fail(e); } } } }, icon('link', 16), t('fb.disconnect')) : null),
      h('div', { class: 'muted small' }, `ID ${p.fbPageId} · ${t('fb.last_event')}: ${fmtTime(p.lastEventAt, getLang())}`),
      p.status === 'connected' ? sendBox(p) : null))) : h('p', { class: 'muted' }, t('none')));
}

// ---------------- settings ----------------
async function viewSettings(main) {
  const s = await api('GET', '/settings');
  const auto = h('input', { type: 'checkbox', checked: s.autoReplyEnabled });
  const fb = h('input', { type: 'checkbox', checked: s.fallbackReplyEnabled });
  const fbText = h('textarea', { maxLength: 2000 }, s.fallbackReplyText);
  const cur = h('input', { type: 'password', autocomplete: 'current-password' });
  const nw = h('input', { type: 'password', autocomplete: 'new-password' });
  clear(main).append(h('h1', null, t('set.title')),
    h('div', { class: 'card stack', style: 'margin-top:1rem' }, h('h2', null, t('set.bot')),
      h('label', { class: 'sw' }, auto, h('span', null, t('set.auto'), h('div', { class: 'muted small' }, t('set.auto_hint')))),
      h('label', { class: 'sw' }, fb, t('set.fallback')),
      h('label', { class: 'f' }, t('set.fallback_text'), fbText),
      h('div', null, h('button', { class: 'btn pri', onclick: async () => {
        try { await api('PUT', '/settings', { autoReplyEnabled: auto.checked, fallbackReplyEnabled: fb.checked, fallbackReplyText: fbText.value }); toast(t('saved'), 'ok'); } catch (e) { fail(e); }
      } }, icon('save', 16), t('save')))),
    h('div', { class: 'card stack', style: 'margin-top:1rem' }, h('h2', null, t('set.account')), h('div', { class: 'muted' }, user.username),
      h('label', { class: 'f' }, t('set.current_pw'), cur), h('label', { class: 'f' }, t('set.new_pw'), nw),
      h('div', null, h('button', { class: 'btn', onclick: async () => {
        try { await api('POST', '/account/password', { currentPassword: cur.value, newPassword: nw.value }); cur.value = nw.value = ''; toast(t('set.pw_changed'), 'ok'); } catch (e) { fail(e); }
      } }, t('set.change_pw')))),
    h('div', { class: 'card row', style: 'margin-top:1rem' }, h('b', null, t('set.language')), langSwitch()));
}

window.addEventListener('hashchange', () => route());
window.addEventListener('beforeunload', (e) => { if (editor && editor.isDirty()) { e.preventDefault(); e.returnValue = ''; } });
boot();
