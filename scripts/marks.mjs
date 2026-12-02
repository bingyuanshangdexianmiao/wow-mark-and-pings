import { MODULE_ID, t, MARKS } from './shared.mjs';
import { placeWorldMark, clearWorldMark, clearAllWorldMarks } from './world-marks.mjs';

const FLAG = 'mark';
const CLEAR = 'clear';
const byId = id => MARKS.find(m => m.id === id);
const valid = id => id === CLEAR || !!byId(id);
const label = id => t(byId(id)?.label ?? 'Mark.Clear');
const word = key => t(`Mark.${key}`);
// A player's own User is a server-authorized, world-synchronized document. Each
// writer has one slot per token. Never touch another user's flags or a Token.
// serverTime is world uptime in v14, so persisted entries use epoch milliseconds.
const now = () => Date.now();
const CLOCK_SKEW = 30_000;
const marksPath = doc => `marks.${doc.parent.id}.${doc.id}`;
function latest(doc) {
  let best = null;
  for (const user of game.users) {
    const row = user.getFlag(MODULE_ID, marksPath(doc));
    if (!row || !valid(row.id) || !Number.isSafeInteger(row.at) || row.at <= 0) continue;
    const modified = user._stats?.modifiedTime;
    // Bound future claims using the server-stamped document, not each
    // observer's local clock. Network races tie-break by stable User ID.
    if (Number.isSafeInteger(modified) && row.at > modified + CLOCK_SKEW) continue;
    if (!best || row.at > best.at || (row.at === best.at && user.id > best.author))
      best = {id: row.id, at: row.at, author: user.id};
  }
  return best;
}
const allPath = scene => `tokenClearAll.${scene.id}`;
let cache = new WeakMap(), clearedScenes = new WeakMap();
function clearedAt(scene) {
  if (clearedScenes.has(scene)) return clearedScenes.get(scene);
  let time = 0;
  for (const user of game.users) {
    const at = user.getFlag(MODULE_ID, allPath(scene));
    const modified = user._stats?.modifiedTime;
    if (Number.isSafeInteger(at) && at > time && (!Number.isSafeInteger(modified) || at <= modified + CLOCK_SKEW)) time = at;
  }
  clearedScenes.set(scene, time);
  return time;
}
async function clearAllTokenMarks(scene) {
  let at = Math.max(now(), clearedAt(scene) + 1);
  for (const doc of scene.tokens) at = Math.max(at, (latest(doc)?.at ?? 0) + 1);
  await game.user.setFlag(MODULE_ID, allPath(scene), at);
}
function current(doc) {
  if (!cache.has(doc)) {
    const row = latest(doc), cleared = clearedAt(doc.parent);
    cache.set(doc, cleared && (!row || row.at <= cleared) ? CLEAR : row?.id ?? doc.getFlag(MODULE_ID, FLAG) ?? CLEAR);
  }
  return cache.get(doc);
}
const notify = key => ui.notifications.warn(word(key));
const report = error => { console.error(`${MODULE_ID} | Token mark`, error); ui.notifications.error(word('Failed')); };
const nodes = new WeakMap();
const hudViews = new WeakMap();

// Attach to the token, not the screen or a free-floating overlay: core controls
// movement, sorting, fog, level visibility, and destruction of its children.
function refresh(token) {
  if (!token || token.destroyed || token.isPreview || !token.mesh) return;
  let entry = nodes.get(token);
  const mark = byId(current(token.document));
  if (entry && entry.mark !== mark) {
    entry.sprite.destroy(); // never destroy Foundry's shared texture
    nodes.delete(token);
    entry = null;
  }
  if (!mark) return;
  if (!entry) {
    const sprite = token.addChild(new PIXI.Sprite(PIXI.Texture.EMPTY));
    sprite.name = 'wmap-mark';
    sprite.eventMode = 'none';
    sprite.zIndex = 10;
    sprite.anchor.set(0.5, 1);
    entry = {mark, sprite};
    nodes.set(token, entry);
    foundry.canvas.loadTexture(mark.icon).then(texture => {
      if (!texture || nodes.get(token) !== entry || sprite.destroyed || token.destroyed) return;
      sprite.texture = texture;
      refresh(token);
    }).catch(error => console.warn(`${MODULE_ID} | ${mark.icon}`, error));
  }
  const {sprite} = entry;
  const grid = canvas.dimensions.size;
  const size = Math.max(grid * 0.26, Math.min(grid * 0.53, token.w * 0.48, token.h * 0.48));
  sprite.width = sprite.height = size;
  const tip = token.tooltip;
  const lift = tip?.visible && tip.text ? tip.height : 0;
  sprite.position.set(token.w / 2, -Math.max(2, grid * 0.035) - lift);
  sprite.visible = token.visible && !token.document.isSecret && !token.detectionFilter && (game.user.isGM || !token.document.hidden);
  sprite.alpha = token.document.hidden ? 0.55 : 1;
}

function eligible(token) {
  return canvas.ready && token && !token.destroyed && !token.isPreview && token.document.parent === canvas.scene &&
    canvas.tokens.get(token.id) === token && token.visible && !token.document.isSecret && !token.detectionFilter &&
    (game.user.isGM || !token.document.hidden);
}
async function writeMark(token, id) {
  if (!eligible(token) || !valid(id)) return notify('Unavailable');
  const previous = latest(token.document);
  // Beat any observed prior action, even if both take place in the same ms.
  const at = Math.max(now(), (previous?.at ?? 0) + 1, clearedAt(token.document.parent) + 1);
  await game.user.setFlag(MODULE_ID, marksPath(token.document), {id, at});
}

function element(tag, cls, text) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text != null) el.textContent = text;
  return el;
}
function icon(mark) {
  const img = element('img');
  img.src = mark.icon;
  img.alt = '';
  img.draggable = false;
  return img;
}
function hudRender(hud, root) {
  const token = hud.object;
  const column = root.querySelector('.col.right');
  if (!token || !column) return;
  hudViews.get(hud)?.dispose();
  const wrap = element('div', 'wmap-mark-control');
  const toggle = element('button', 'control-icon wmap-mark-toggle');
  toggle.type = 'button';
  toggle.setAttribute('aria-label', word('Menu'));
  toggle.dataset.tooltip = '';
  const panel = element('div', 'wmap-mark-palette');
  panel.setAttribute('role', 'group');
  panel.setAttribute('aria-label', word('Menu'));
  panel.id = 'wmap-mark-palette';
  toggle.setAttribute('aria-controls', panel.id);
  const open = yes => {
    panel.hidden = !yes;
    toggle.setAttribute('aria-expanded', String(yes));
    if (yes && panel.getBoundingClientRect) {
      // The HUD inherits canvas zoom. Compare actual screen-space rectangles.
      panel.classList.remove('wmap-flip-x', 'wmap-flip-y');
      const box = panel.getBoundingClientRect();
      const side = document.querySelector('#sidebar')?.getBoundingClientRect();
      const edge = side?.width > 0 && side.left > 0 ? Math.min(side.left, window.innerWidth) : window.innerWidth;
      panel.classList.toggle('wmap-flip-x', box.right > edge - 4);
      panel.classList.toggle('wmap-flip-y', box.top < 4);
    }
  };
  open(false);
  const buttons = new Map();
  let busy = false;
  for (const mark of [...MARKS, null]) {
    const id = mark?.id ?? CLEAR;
    const b = element('button', mark ? 'wmap-mark-choice' : 'wmap-mark-choice wmap-mark-clear');
    b.type = 'button';
    b.dataset.wmapMark = id;
    const title = mark ? label(id) : word('ClearSelected');
    b.setAttribute('aria-label', title);
    b.title = title;
    b.append(mark ? icon(mark) : element('span', '', title));
    b.addEventListener('click', async event => {
      event.stopPropagation();
      if (busy || hud.object !== token) return;
      busy = true;
      try { await writeMark(token, id); open(false); toggle.focus({preventScroll: true}); }
      catch (error) { report(error); }
      finally { busy = false; }
    });
    buttons.set(id, b);
    panel.append(b);
  }
  const sync = () => {
    const active = byId(current(token.document));
    toggle.replaceChildren(active ? icon(active) : element('i', 'fa-solid fa-crown'));
    for (const [id, b] of buttons) b.setAttribute('aria-pressed', String((active?.id ?? CLEAR) === id));
  };
  toggle.addEventListener('click', ev => {
    ev.stopPropagation();
    const next = panel.hidden;
    if (next && hud.activePalette) hud.togglePalette(null);
    open(next);
    if (next && ev.detail === 0) panel.querySelector('[aria-pressed="true"]')?.focus();
  });
  wrap.addEventListener('keydown', ev => {
    if (ev.key !== 'Escape' || panel.hidden) return;
    ev.preventDefault(); ev.stopPropagation(); open(false); toggle.focus();
  });
  const outside = ev => { if (!wrap.contains(ev.target)) open(false); };
  document.addEventListener('pointerdown', outside, true);
  root.addEventListener('click', outside, true);
  wrap.append(toggle, panel);
  column.append(wrap);
  sync();
  hudViews.set(hud, {token, sync, dispose() {
    document.removeEventListener('pointerdown', outside, true);
    root.removeEventListener('click', outside, true);
    wrap.remove();
    hudViews.delete(hud);
  }});
}

// Native targets take priority. Never guess from a changing hover or select a
// controlled token when a native target exists but is ambiguous or invisible.
function panelTarget() {
  if (!canvas.ready) return {};
  const targets = Array.from(game.user.targets);
  const controlled = canvas.tokens.controlled ?? [];
  const candidates = targets.length ? targets : controlled;
  if (candidates.length === 1 && eligible(candidates[0])) return {token: candidates[0]};
  return {hint: targets.length > 1 ? 'MultipleTargets' : 'TargetHint'};
}

let floating;
const queuePanelSync = () => floating?.queue();
function mountPanel() {
  if (floating) return;
  const namespace = `${MODULE_ID}.markPanel.${game.world.id}.${game.user.id}`;
  let prefs = {};
  try {
    const saved = JSON.parse(localStorage.getItem(namespace));
    if (saved && typeof saved === 'object') prefs = saved;
  } catch { /* works without access to storage */ }
  const save = () => { try { localStorage.setItem(namespace, JSON.stringify(prefs)); } catch {} };
  const root = element('section', 'wmap-mark-float');
  root.id = 'wmap-mark-float';
  root.setAttribute('aria-label', word('Menu'));
  const bar = element('header', 'wmap-mark-bar');
  const title = element('span', 'wmap-mark-title', word('Menu'));
  const crown = element('i', 'fa-solid fa-crown'); crown.setAttribute('aria-hidden', 'true');
  const toggle = element('button', 'wmap-mark-fold'); toggle.type = 'button';
  const body = element('div', 'wmap-mark-body'); body.id = 'wmap-mark-float-body';
  toggle.setAttribute('aria-controls', body.id);
  const status = element('div', 'wmap-mark-status'); status.setAttribute('role', 'status');
  const plate = element('div', 'wmap-mark-grid');
  const modes = element('div', 'wmap-mark-modes');
  modes.setAttribute('role', 'group'); modes.setAttribute('aria-label', word('Mode'));
  const tokenMode = element('button', '', word('TokenMode'));
  const mapMode = element('button', '', word('MapMode'));
  tokenMode.type = mapMode.type = 'button'; modes.append(tokenMode, mapMode);
  const all = element('button', 'wmap-mark-choice wmap-mark-clear wmap-mark-all', word('ClearAll')); all.type = 'button';
  const cancel = element('button', 'wmap-mark-cancel', word('CancelPick')); cancel.type = 'button';
  bar.append(crown, title, toggle); body.append(modes, status, plate, cancel); root.append(bar, body);
  let mode = 'token', armed = null;
  let busy = false;
  const buttons = new Map();
  const sync = () => {
    const {token, hint = 'TargetHint'} = panelTarget();
    const id = mode === 'token' && token ? current(token.document) : null;
    const armedLabel = armed === CLEAR ? word('ClearSelected') : label(armed);
    const text = armed ? `${armedLabel} \u00b7 ${word(mode === 'map' ? 'ChooseGrid' : 'ChooseToken')}` : mode === 'map' ? word('GridHint') : token ? `${token.document.name} \u00b7 ${label(id)}` : word(hint);
    tokenMode.setAttribute('aria-pressed', String(mode === 'token'));
    mapMode.setAttribute('aria-pressed', String(mode === 'map'));
    all.disabled = busy || !canvas.ready;
    if (status.textContent !== text) status.textContent = text;
    cancel.hidden = !armed;
    root.classList.toggle('wmap-mark-armed', !!armed);
    for (const [key, button] of buttons) {
      button.disabled = busy || !canvas.ready;
      button.setAttribute('aria-pressed', String(key === (armed ?? id)));
    }
  };
  const apply = async operation => {
    busy = true; armed = null; sync();
    try { if (await operation() === false) notify('Unavailable'); }
    catch (error) { report(error); }
    finally { busy = false; sync(); }
  };
  const setMode = value => { mode = value; armed = null; sync(); };
  tokenMode.addEventListener('click', () => setMode('token'));
  mapMode.addEventListener('click', () => setMode('map'));
  all.addEventListener('click', () => {
    if (busy || !canvas.ready) return;
    const selectedMode = mode, scene = canvas.scene, level = canvas.level?.id;
    return apply(async () => {
      const hint = selectedMode === 'map' ? 'ConfirmClearMap' : 'ConfirmClearTokens';
      // DialogV2 in v14 accepts an HTMLElement only as an attribute-free DIV.
      const content = element('div');
      content.append(element('p', '', word(hint)));
      if (!await foundry.applications.api.DialogV2.confirm({window: {title: word('ClearAll')}, content})) return;
      if (!canvas.ready || canvas.scene !== scene || canvas.level?.id !== level) return false;
      return selectedMode === 'map' ? clearAllWorldMarks() : clearAllTokenMarks(scene);
    });
  });
  for (const mark of [...MARKS, null]) {
    const id = mark?.id ?? CLEAR;
    const button = element('button', mark ? 'wmap-mark-choice' : 'wmap-mark-choice wmap-mark-clear');
    button.type = 'button'; button.dataset.wmapMark = id;
    const title = mark ? label(id) : word('ClearSelected');
    button.title = title; button.setAttribute('aria-label', title);
    button.append(mark ? icon(mark) : element('span', '', title));
    button.addEventListener('click', () => {
      if (busy || !canvas.ready) return;
      const {token} = mode === 'token' ? panelTarget() : {};
      if (token) return apply(() => writeMark(token, id));
      armed = armed === id ? null : id; sync();
    });
    buttons.set(id, button); plate.append(button);
  }
  plate.append(all);
  const disarm = () => { if (armed) { armed = null; sync(); } };
  cancel.addEventListener('click', disarm);
  document.addEventListener('keydown', event => {
    if (!armed || event.key !== 'Escape') return;
    event.preventDefault(); event.stopPropagation(); disarm();
  }, true);
  document.addEventListener('pointerdown', event => {
    if (!armed || !canvas.ready || busy || event.button !== 0 || event.target !== canvas.app.view) return;
    const point = canvas.canvasCoordinatesFromClient({x: event.clientX, y: event.clientY});
    if (mode === 'map') {
      event.preventDefault(); event.stopImmediatePropagation();
      const id = armed;
      void apply(() => id === CLEAR ? clearWorldMark(point) : placeWorldMark(id, point));
      return;
    }
    // Reverse render order for stacks; convert canvas coordinates using the
    // position and hit-area geometry that FVTT uses for the native Token.
    const tokens = [...(canvas.tokens.objects?.children ?? canvas.tokens.placeables)].reverse();
    const token = tokens.find(token => eligible(token) && token.hitArea?.contains(point.x - token.x, point.y - token.y));
    if (!token) return;
    event.preventDefault(); event.stopImmediatePropagation();
    const id = armed;
    void apply(() => writeMark(token, id));
  }, true);
  const clamp = (x, y) => {
    const bounds = root.getBoundingClientRect();
    const maxX = Math.max(6, window.innerWidth - bounds.width - 6);
    const maxY = Math.max(6, window.innerHeight - bounds.height - 6);
    const left = Math.max(6, Math.min(x, maxX));
    const top = Math.max(6, Math.min(y, maxY));
    Object.assign(root.style, {left: `${left}px`, top: `${top}px`});
    return {x: left, y: top};
  };
  const place = () => {
    const rect = root.getBoundingClientRect();
    clamp(Number.isFinite(prefs.x) ? prefs.x : rect.left, Number.isFinite(prefs.y) ? prefs.y : rect.top);
  };
  const fold = () => {
    body.hidden = !!prefs.collapsed;
    const text = word(body.hidden ? 'Expand' : 'Collapse');
    toggle.title = text; toggle.setAttribute('aria-label', text);
    toggle.setAttribute('aria-expanded', String(!body.hidden));
    toggle.replaceChildren(element('i', `fa-solid fa-chevron-${body.hidden ? 'down' : 'up'}`));
  };
  toggle.addEventListener('click', () => {
    prefs.collapsed = !body.hidden; disarm(); fold(); place(); save();
  });
  let drag;
  bar.addEventListener('pointerdown', event => {
    if (event.button !== 0 || toggle.contains(event.target)) return;
    const bounds = root.getBoundingClientRect();
    drag = {id: event.pointerId, dx: event.clientX - bounds.left, dy: event.clientY - bounds.top};
    bar.setPointerCapture(event.pointerId); event.preventDefault();
  });
  bar.addEventListener('pointermove', event => {
    if (event.pointerId !== drag?.id) return;
    Object.assign(prefs, clamp(event.clientX - drag.dx, event.clientY - drag.dy));
  });
  bar.addEventListener('lostpointercapture', event => { if (event.pointerId === drag?.id) { drag = null; save(); } });
  window.addEventListener('resize', place);
  document.body.append(root); fold(); place(); sync();
  let queued = false;
  floating = {disarm, queue() {
    if (queued) return;
    queued = true;
    queueMicrotask(() => { queued = false; sync(); });
  }};
}

function refreshMarks() {
  cache = new WeakMap();
  clearedScenes = new WeakMap();
  if (!canvas.ready) return;
  for (const token of canvas.tokens.placeables) refresh(token);
  hudViews.get(canvas.tokens.hud)?.sync();
  queuePanelSync();
}

function refreshTokenMark(sceneId, tokenId) {
  const scene = canvas.scene?.id === sceneId ? canvas.scene : game.scenes?.get(sceneId);
  const doc = scene?.tokens?.get?.(tokenId);
  if (doc) cache.delete(doc);
  if (!canvas.ready || canvas.scene?.id !== sceneId) return;
  const token = canvas.tokens?.get(tokenId);
  if (!token) return queuePanelSync();
  cache.delete(token.document);
  refresh(token);
  const view = hudViews.get(canvas.tokens.hud);
  if (view?.token === token) view.sync();
  queuePanelSync();
}

function refreshSceneMarks(sceneId) {
  const scene = canvas.scene?.id === sceneId ? canvas.scene : game.scenes?.get(sceneId);
  if (scene) {
    clearedScenes.delete(scene);
    for (const doc of scene.tokens) cache.delete(doc);
  }
  if (!canvas.ready || canvas.scene?.id !== sceneId) return;
  for (const token of canvas.tokens.placeables) {
    cache.delete(token.document);
    refresh(token);
  }
  hudViews.get(canvas.tokens.hud)?.sync();
  queuePanelSync();
}

function changedModuleFlags(change) {
  const paths = new Set();
  let all = false;
  const collect = (value, prefix = '') => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      if (prefix) paths.add(prefix); else all = true;
      return;
    }
    const entries = Object.entries(value);
    if (!entries.length) { if (prefix) paths.add(prefix); else all = true; return; }
    for (const [key, child] of entries) {
      const path = prefix ? `${prefix}.${key}` : key;
      if (key.startsWith('-=')) paths.add(path);
      else collect(child, path);
    }
  };
  const flags = change?.flags;
  if (flags && Object.hasOwn(flags, MODULE_ID)) collect(flags[MODULE_ID]);
  if (flags && Object.hasOwn(flags, `-=${MODULE_ID}`)) all = true;
  for (const key of Object.keys(change ?? {})) {
    if (key === `flags.${MODULE_ID}` || key === `flags.-=${MODULE_ID}`) all = true;
    else if (key.startsWith(`flags.${MODULE_ID}.`)) paths.add(key.slice(`flags.${MODULE_ID}.`.length));
  }
  return {all, paths};
}

function refreshChangedMarks(change) {
  const {all, paths} = changedModuleFlags(change);
  if (all) return refreshMarks();
  const tokens = new Map(), scenes = new Set();
  for (const path of paths) {
    const token = /^marks\.([^.]+)\.([^.]+)(?:\.|$)/.exec(path);
    if (token && !token[1].startsWith('-=') && !token[2].startsWith('-=')) {
      if (!tokens.has(token[1])) tokens.set(token[1], new Set());
      tokens.get(token[1]).add(token[2]);
      continue;
    }
    const cleared = /^tokenClearAll\.([^.]+)(?:\.|$)/.exec(path);
    if (cleared && !cleared[1].startsWith('-=')) { scenes.add(cleared[1]); continue; }
    if (path === 'marks' || path.startsWith('marks.') || path === 'tokenClearAll' || path.startsWith('tokenClearAll.'))
      return refreshMarks();
  }
  for (const [sceneId, tokenIds] of tokens) for (const tokenId of tokenIds) refreshTokenMark(sceneId, tokenId);
  for (const sceneId of scenes) refreshSceneMarks(sceneId);
}

function unsetOwnFlag(path) {
  if (game.user.getFlag(MODULE_ID, path) == null) return;
  try {
    void game.user.unsetFlag(MODULE_ID, path).catch(error => console.warn(`${MODULE_ID} | flag cleanup ${path}`, error));
  } catch (error) { console.warn(`${MODULE_ID} | flag cleanup ${path}`, error); }
}

export function registerMarks() {
  Hooks.on('renderTokenHUD', hudRender);
  Hooks.on('closeTokenHUD', hud => hudViews.get(hud)?.dispose());
  Hooks.on('drawToken', refresh);
  Hooks.on('refreshToken', (token, flags) => {
    refresh(token);
    if (flags?.refreshVisibility && (token.controlled || game.user.targets.has(token))) queuePanelSync();
  });
  Hooks.on('updateToken', doc => {
    cache.delete(doc);
    if (!doc.object || doc.parent !== canvas.scene) return;
    refresh(doc.object);
    const hud = canvas.tokens?.hud;
    const view = hud && hudViews.get(hud);
    if (view?.token === doc.object) view.sync();
    queuePanelSync();
  });
  Hooks.on('updateUser', (_user, change) => refreshChangedMarks(change));
  Hooks.on('deleteUser', refreshMarks);
  Hooks.on('deleteToken', doc => {
    cache.delete(doc);
    unsetOwnFlag(marksPath(doc));
    queuePanelSync();
  });
  Hooks.on('deleteScene', scene => {
    unsetOwnFlag(`marks.${scene.id}`);
    unsetOwnFlag(allPath(scene));
  });
  Hooks.on('ready', mountPanel);
  Hooks.on('canvasReady', queuePanelSync);
  Hooks.on('canvasTearDown', () => { floating?.disarm(); queuePanelSync(); });
  Hooks.on('targetToken', user => { if (user === game.user) queuePanelSync(); });
  Hooks.on('controlToken', queuePanelSync);
}
