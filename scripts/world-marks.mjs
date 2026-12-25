import { MODULE_ID, MARKS } from './shared.mjs';

const ids = MARKS.map(mark => mark.id);
const CLEAR_ALL = ids.length;
const FLAG = 'worldMarks';
const FUTURE_LIMIT = 30_000;
const views = new Map();
let layer;
let ticker;
let queued = false;
let writing = Promise.resolve();

function context() {
  if (!globalThis.canvas?.ready || !canvas.scene || !canvas.level || !canvas.grid) return null;
  return {scene: canvas.scene, level: canvas.level.id, grid: canvas.grid, rect: canvas.dimensions.sceneRect,
    path: `${FLAG}.${canvas.scene.id}.${canvas.level.id}`};
}
function inside(ctx, p) {
  return Number.isFinite(p?.x) && Number.isFinite(p?.y) && ctx.rect.contains(p.x, p.y);
}
function location(ctx, point, snap = true) {
  if (!inside(ctx, point)) return null;
  if (ctx.grid.isGridless) return {x: point.x, y: point.y, cell: null};
  const offset = ctx.grid.getOffset(point);
  const center = snap ? ctx.grid.getCenterPoint(offset) : point;
  return inside(ctx, center) ? {x: center.x, y: center.y, cell: `${offset.i}:${offset.j}`} : null;
}
function visible(point) {
  return game.user.isGM || !canvas.visibility.tokenVision || canvas.visibility.testVisibility(point, {tolerance: 0});
}
const compare = (a, b) => a.at - b.at || (a.user < b.user ? -1 : a.user === b.user ? 0 : 1);

// Every author owns only their User document. Each floor has 8 LWW slots and
// one floor-reset timestamp, not an append-only history or a privileged socket.
function read(ctx) {
  const slots = Array(ids.length).fill(null);
  let reset = null;
  let latest = 0;
  for (const user of game.users) {
    const data = user.getFlag(MODULE_ID, ctx.path);
    if (!Array.isArray(data)) continue;
    for (let i = 0; i <= CLEAR_ALL; i++) {
      const row = data[i];
      if (!Number.isSafeInteger(row?.at) || row.at <= 0) continue;
      const updated = user._stats?.modifiedTime;
      if (Number.isSafeInteger(updated) && row.at > updated + FUTURE_LIMIT) continue;
      const op = {at: row.at, user: user.id};
      if (i < CLEAR_ALL) {
        if (row.clear === true) op.clear = true;
        else {
          const pos = location(ctx, row, false);
          if (!pos) continue;
          Object.assign(op, pos);
        }
        if (!slots[i] || compare(op, slots[i]) > 0) slots[i] = op;
      } else if (!reset || compare(op, reset) > 0) reset = op;
      latest = Math.max(latest, op.at);
    }
  }
  return {slots, reset, latest};
}
function placements(state) {
  const candidates = state.slots.flatMap((op, index) => op && !op.clear && (!state.reset || compare(op, state.reset) > 0)
    ? [{...op, index}] : []);
  candidates.sort((a, b) => compare(b, a) || b.index - a.index);
  const cells = new Set();
  return candidates.filter(op => {
    if (op.cell === null) return true;
    if (cells.has(op.cell)) return false;
    cells.add(op.cell);
    return true;
  });
}
// Local drawing units per cell. Only the icon moves, never the saved point.
const CELL = 100;
const HEIGHT = 44;
const ICON = 39;
const BOB = 3;

function mutate(ctx, operation) {
  const user = game.user;
  const job = writing.then(async () => {
    const active = context();
    if (game.user !== user || active?.scene !== ctx.scene || active.level !== ctx.level) return false;
    const state = read(ctx);
    const prior = user.getFlag(MODULE_ID, ctx.path);
    const data = Array.from({length: CLEAR_ALL + 1}, (_, i) => prior?.[i] ?? null);
    const at = Math.max(Date.now(), state.latest + 1);
    const changed = operation(data, state, at);
    if (changed !== true) return changed === null;
    if (!await user.setFlag(MODULE_ID, ctx.path, data)) return false;
    queueRender();
    return true;
  });
  writing = job.catch(() => {});
  return job;
}

export async function placeWorldMark(id, point) {
  const index = ids.indexOf(id);
  const ctx = context();
  const pos = ctx && location(ctx, point);
  if (index < 0 || !pos || !visible(pos)) return false;
  return mutate(ctx, (data, state, at) => {
    if (!visible(pos)) return false;
    // Tombstone the displaced IDs so moving the winner out later does not
    // resurrect a marker that it already overwrote.
    if (pos.cell !== null) for (const [i, op] of state.slots.entries()) {
      if (i !== index && op?.cell === pos.cell && !op.clear) data[i] = {at, clear: true};
    }
    data[index] = {at, x: pos.x, y: pos.y};
    return true;
  });
}
export async function clearWorldMark(point) {
  const ctx = context();
  const pos = ctx && location(ctx, point);
  if (!pos || !visible(pos)) return false;
  return mutate(ctx, (data, state, at) => {
    if (!visible(pos)) return false;
    const shown = placements(state);
    let hit;
    if (pos.cell !== null) {
      hit = shown.find(op => op.cell === pos.cell && visible(op));
    } else {
      const distance = op => Math.hypot(op.x - pos.x, op.y - pos.y);
      hit = shown.filter(op => distance(op) <= ctx.grid.size * 0.35 && visible(op))
        .sort((a, b) => distance(a) - distance(b))[0];
    }
    // Ground targets take priority when the icon overlaps another cell.
    const scale = ctx.grid.size / CELL;
    hit ??= shown.find(op => Math.abs(point.x - op.x) <= ICON / 2 * scale &&
      Math.abs(point.y - op.y + HEIGHT * scale) <= (ICON / 2 + BOB) * scale && visible(op));
    if (!hit) return null;
    for (const [i, op] of state.slots.entries()) {
      if (i === hit.index || (hit.cell !== null && op?.cell === hit.cell)) data[i] = {at, clear: true};
    }
    return true;
  });
}
export async function clearAllWorldMarks() {
  const ctx = context();
  if (!ctx) return false;
  return mutate(ctx, (data, _state, at) => { data[CLEAR_ALL] = {at}; return true; });
}

function animate() {
  const time = performance.now() * 0.002;
  for (const {icon, beam, phase} of views.values()) {
    const lift = Math.sin(time + phase);
    icon.y = -HEIGHT - BOB * lift;
    beam.alpha = 0.85 + 0.15 * lift;
  }
}
function setTicker(next) {
  if (ticker === next) return;
  ticker?.remove(animate);
  ticker = next;
  ticker?.add(animate);
}
function unmount() {
  setTicker(null);
  if (layer && !layer.destroyed) layer.destroy({children: true});
  layer = null;
  views.clear();
}
function createView(mark, phase) {
  const root = new PIXI.Container();
  root.name = `${MODULE_ID}.worldMark.${mark.id}`;
  root.eventMode = 'none';
  layer.addChild(root);
  const color = Number.parseInt(mark.color.slice(1), 16);
  root.addChild(new PIXI.Graphics()
    .beginFill(0x080512, 0.32).drawEllipse(0, 2, 23, 8).endFill()
    .lineStyle(5, color, 0.18).drawEllipse(0, 0, 20, 6)
    .lineStyle(1.6, color, 0.98).drawEllipse(0, 0, 20, 6)
    .lineStyle(1, 0xffffff, 0.75).drawEllipse(0, 0, 9, 2.5));
  const beam = root.addChild(new PIXI.Graphics());
  for (let i = 1; i <= 8; i++) {
    const w = 2 * i;
    const h = 4 * i;
    beam.beginFill(color, 0.12).drawPolygon([-w, 0, -w / 2, -h, w / 2, -h, w, 0]).endFill();
  }
  beam.beginFill(0xffffff, 0.85).drawEllipse(0, 0, 5, 1.6).endFill();
  const icon = root.addChild(new PIXI.Container());
  icon.y = -HEIGHT;
  const shadow = icon.addChild(new PIXI.Sprite(PIXI.Texture.EMPTY));
  shadow.tint = 0x100918;
  shadow.alpha = 0.74;
  shadow.y = 2;
  const sprite = icon.addChild(new PIXI.Sprite(PIXI.Texture.EMPTY));
  foundry.canvas.loadTexture(mark.icon).then(texture => {
    if (!texture || root.destroyed || sprite.destroyed) return;
    for (const part of [shadow, sprite]) {
      part.anchor.set(0.5);
      part.texture = texture;
      part.width = part.height = ICON;
    }
  }).catch(error => console.warn(`${MODULE_ID} | ${mark.icon}`, error));
  return {root, icon, beam, phase};
}
function render() {
  const ctx = context();
  if (!ctx || !canvas.interface) return;
  if (!layer || layer.destroyed || layer.parent !== canvas.interface) {
    unmount();
    layer = canvas.interface.addChild(new PIXI.Container());
    layer.name = `${MODULE_ID}.worldMarks`;
    layer.eventMode = 'none';
    layer.interactiveChildren = false;
    layer.zIndex = 1;
  }
  const active = new Set();
  for (const op of placements(read(ctx))) {
    const mark = MARKS[op.index];
    if (!visible(op)) continue;
    active.add(mark.id);
    let view = views.get(mark.id);
    if (!view) {
      view = createView(mark, op.index * 1.7);
      views.set(mark.id, view);
    }
    view.root.scale.set(ctx.grid.size / CELL);
    view.root.position.set(op.x, op.y);
  }
  for (const [id, view] of views) {
    if (active.has(id)) continue;
    view.root.destroy({children: true});
    views.delete(id);
  }
  setTicker(views.size && !globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    ? canvas.app?.ticker : null);
}
function queueRender() {
  if (queued) return;
  queued = true;
  queueMicrotask(() => { queued = false; render(); });
}

function worldMarkFlagsChanged(change) {
  const flags = change?.flags;
  const moduleFlags = flags?.[MODULE_ID];
  if (moduleFlags && (Object.hasOwn(moduleFlags, FLAG) || Object.hasOwn(moduleFlags, `-=${FLAG}`))) return true;
  if (flags && Object.hasOwn(flags, `-=${MODULE_ID}`)) return true;
  return Object.keys(change ?? {}).some(key => key === `flags.${MODULE_ID}` || key === `flags.-=${MODULE_ID}` ||
    key === `flags.${MODULE_ID}.${FLAG}` || key.startsWith(`flags.${MODULE_ID}.${FLAG}.`) ||
    key === `flags.${MODULE_ID}.-=${FLAG}` || key.startsWith(`flags.${MODULE_ID}.-=${FLAG}.`));
}

function unsetOwnSceneMarks(scene) {
  const path = `${FLAG}.${scene.id}`;
  if (game.user.getFlag(MODULE_ID, path) == null) return;
  try {
    void game.user.unsetFlag(MODULE_ID, path).catch(error => console.warn(`${MODULE_ID} | flag cleanup ${path}`, error));
  } catch (error) { console.warn(`${MODULE_ID} | flag cleanup ${path}`, error); }
}

export function registerWorldMarks() {
  Hooks.on('canvasReady', queueRender);
  Hooks.on('canvasTearDown', unmount);
  Hooks.on('sightRefresh', queueRender);
  Hooks.on('deleteUser', queueRender);
  Hooks.on('deleteScene', unsetOwnSceneMarks);
  Hooks.on('updateUser', (_user, change) => { if (worldMarkFlagsChanged(change)) queueRender(); });
}
