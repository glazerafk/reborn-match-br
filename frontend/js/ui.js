/** Creates elements without innerHTML: all text from the API is inserted as plain text. */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'class') el.className = value;
    else if (key in el && typeof value !== 'string') el[key] = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false).map((c) => (c instanceof Node ? c : String(c))));
  return el;
}

const PATHS = {
  queue: 'M12 3v4M12 17v4M3 12h4M17 12h4M12 8a4 4 0 1 0 .01 0', logout: 'M14 4h5v16h-5M10 8l-4 4 4 4M6 12h9', copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  flag: 'M5 21V4h13l-3 5 3 5H5', play: 'M7 4l12 8-12 8z', check: 'M4 12l5 5L20 6', close: 'M5 5l14 14M19 5L5 19',
};
export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('class', 'icon'); svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', PATHS[name]);
  svg.append(path);
  return svg;
}

export const avatar = (id, size = '') => h('img', { class: `avatar ${size}`, src: `assets/avatars/${/^[a-z]+$/.test(id) ? id : 'crosshair'}.svg`, alt: '' });
export const player = (p) => h('a', { class: 'player', href: `#/player/${encodeURIComponent(p.nickname)}` }, avatar(p.avatar), h('span', {}, p.nickname));
export const rank = (r, calibrating) => h('span', { class: 'rank' },
  h('span', { class: 'bars', 'aria-hidden': 'true' }, Array.from({ length: 8 }, (_, i) => h('i', { class: i < r.level ? 'on' : '' }))),
  calibrating ? `${r.name} (placement)` : r.name);
export const delta = (n) => h('span', { class: `num ${n > 0 ? 'pos' : n < 0 ? 'neg' : 'muted'}` }, n > 0 ? `+${n}` : String(n));

export const STATES = {
  ready: ['Ready check', 'warn'], voting: ['Map vote', 'live'], waiting_server: ['Waiting for server', 'warn'], live: ['Live', 'live'],
  awaiting_result: ['Waiting for result', 'warn'], finished: ['Finished', ''], cancelled: ['Cancelled', 'bad'],
};
export const stateTag = (state) => h('span', { class: `tag ${STATES[state][1]}` }, STATES[state][0]);
export const ROLES = { player: 'Player', moderator: 'Moderator', admin: 'Administrator', owner: 'Owner' };

export const date = (ms) => new Date(ms).toLocaleString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
export const clock = (ms) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
export const plural = (n, one, many) => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;

export const empty = (message, action) => h('div', { class: 'empty' }, h('p', {}, message), action);
export const sectionHead = (title, extra) => h('div', { class: 'section-head' }, h('h2', {}, title), extra);

export const matchRow = (m) => h('a', { class: 'match-row', href: `#/match/${m.id}` },
  h('strong', {}, m.map?.name ?? 'Map to be decided'),
  h('span', { class: 'muted small num' }, `Elo ${m.avgEloA ?? '–'} x ${m.avgEloB ?? '–'}`, m.finishedAt ? ` · ${date(m.finishedAt)}` : ''),
  stateTag(m.state),
  h('span', { class: 'score' }, m.scoreA === null ? '–' : `${m.scoreA} : ${m.scoreB}`));

export const pager = (data, go) => data.total <= data.pageSize ? null : h('nav', { class: 'pager', 'aria-label': 'Pagination' },
  h('button', { class: 'btn slim', type: 'button', disabled: data.page <= 1, onclick: () => go(data.page - 1) }, 'Previous'),
  h('span', { class: 'muted small num' }, `Page ${data.page} of ${Math.ceil(data.total / data.pageSize)}`),
  h('button', { class: 'btn slim', type: 'button', disabled: data.page * data.pageSize >= data.total, onclick: () => go(data.page + 1) }, 'Next'));

export function toast(message, error = false) {
  const el = h('div', { class: `toast ${error ? 'error' : ''}` }, message);
  document.getElementById('toasts').append(el);
  setTimeout(() => el.remove(), 5000);
}

/** Button that locks during the request and shows errors without breaking the page. */
export function action(label, run, props = {}) {
  const btn = h('button', { class: 'btn', type: 'button', ...props, onclick: async () => {
    btn.disabled = true;
    try { await run(); } catch (error) { toast(error.message, true); } finally { btn.disabled = Boolean(props.disabled); }
  } }, label);
  return btn;
}

export function field(label, props, hint) {
  const { options, multiline, ...rest } = props;
  const control = options ? h('select', rest, options.map((o) => { const [value, name] = Array.isArray(o) ? o : [o, o]; return h('option', { value }, name); }))
    : h(multiline ? 'textarea' : 'input', rest);
  return h('label', { class: 'field' }, h('span', {}, label), control, hint && h('small', {}, hint));
}
export const checkbox = (name, label, checked = false, onchange) => h('label', { class: 'check' }, h('input', { type: 'checkbox', name, checked, onchange }), h('span', {}, label));

export function form(fields, submitLabel, onsubmit, extra) {
  const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const button = h('button', { class: 'btn primary', type: 'submit' }, submitLabel);
  return h('form', { class: 'form', onsubmit: async (event) => {
    event.preventDefault();
    const target = event.currentTarget;
    const data = Object.fromEntries(new FormData(target));
    for (const el of target.elements) {
      if (el.type === 'checkbox') data[el.name] = el.checked;
      if (el.type === 'number') data[el.name] = el.valueAsNumber;
    }
    error.hidden = true;
    button.disabled = true;
    try { await onsubmit(data, target); } catch (e) { error.textContent = e.message; error.hidden = false; } finally { button.disabled = false; }
  } }, fields, error, h('div', { class: 'row' }, button, extra));
}

export function modal(title, build, { className = '', locked = false } = {}) {
  const dialog = h('dialog', { class: className, 'aria-label': title });
  const close = () => { dialog.close(); dialog.remove(); };
  dialog.addEventListener('cancel', (e) => { if (locked) e.preventDefault(); });
  dialog.addEventListener('close', () => dialog.remove());
  dialog.append(h('h2', {}, title), build(close));
  document.getElementById('layer').append(dialog);
  dialog.showModal();
  return { dialog, close };
}

export const recoveryDialog = (code, done) => modal('Save your recovery code', (close) => h('div', { class: 'form' },
  h('p', { class: 'muted' }, 'We do not ask for an email. This code is the only way to recover your account if you forget your password, and it will not be shown again.'),
  h('div', { class: 'secret' }, code),
  h('div', { class: 'row' },
    action([icon('copy'), 'Copy code'], async () => { await navigator.clipboard.writeText(code); toast('Code copied.'); }),
    h('button', { class: 'btn primary', type: 'button', onclick: () => { close(); done?.(); } }, 'I saved it'))), { locked: true });