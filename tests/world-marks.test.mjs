import test from 'node:test';
import assert from 'node:assert/strict';
import {registerWorldMarks, placeWorldMark, clearWorldMark, clearAllWorldMarks} from '../scripts/world-marks.mjs';

class Display {
  children = [];
  position = {set: (x, y) => { this.xy = [x, y]; }};
  anchor = {set() {}};
  scale = {set: n => { this.factor = n; }};
  addChild(c) { this.children.push(c); c.parent = this; return c; }
  destroy({children = false} = {}) {
    this.destroyed = true;
    if (children) for (const c of [...this.children]) c.destroy();
    if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this);
  }
  lineStyle() { return this; }
  beginFill() { return this; }
  drawEllipse() { return this; }
  drawPolygon() { return this; }
  endFill() { return this; }
}

test('persistent floor markers snap, move, overwrite, obey sight and synchronize', async () => {
  const callbacks = {};
  globalThis.Hooks = {on: (event, cb) => { callbacks[event] = cb; }};
  globalThis.PIXI = {Container: Display, Graphics: Display, Sprite: Display, Texture: {EMPTY: null}};
  globalThis.foundry = {utils: {getRoute: p => `/${p}`}, canvas: {loadTexture: async p => p}};
  // Keep the mock document reference, just like core Document.setFlag.
  function makeUser(id) {
    const result = {id, isGM: false, flags: new Map(), _stats: {modifiedTime: Date.now()}};
    result.getFlag = (scope, key) => { assert.equal(scope, 'WMaP'); return result.flags.get(key); };
    result.setFlag = async (_scope, key, value) => { result.flags.set(key, value); return result; };
    return result;
  }
  const owner = makeUser('first'), other = makeUser('second');
  globalThis.game = {user: owner, users: [owner, other]};
  const p = (x, y) => ({x, y});
  const square = {size: 100, getOffset: ({x, y}) => ({i: Math.floor(y / 100), j: Math.floor(x / 100)}),
    getCenterPoint: ({i, j}) => p(j * 100 + 50, i * 100 + 50)};
  globalThis.canvas = {ready: true, scene: {id: 'scene'}, level: {id: 'ground'}, grid: square,
    dimensions: {sceneRect: {contains: (x, y) => x >= 0 && y >= 0 && x < 700 && y < 700}},
    visibility: {tokenVision: true, testVisibility: ({x}) => x < 450}, interface: new Display()};
  const ticks = new Set();
  canvas.app = {ticker: {add: fn => ticks.add(fn), remove: fn => ticks.delete(fn)}};
  registerWorldMarks(); callbacks.canvasReady();
  const rendered = () => Object.fromEntries(canvas.interface.children[0].children.map(view => [view.name.split('.').at(-1), view.xy]));
  assert.equal(await placeWorldMark('star', p(410, 10)), false, 'snapped center is in fog');
  assert.equal(await placeWorldMark('fake', p(10, 10)), false);
  assert.equal(await placeWorldMark('star', p(10, 10)), true);
  assert.deepEqual(rendered(), {star: [50, 50]});
  const root = canvas.interface.children[0].children[0];
  const icon = root.children.at(-1);
  assert.equal(root.factor, 1);
  assert.equal(ticks.size, 1);
  for (const tick of ticks) tick();
  assert.ok(icon.y < -40 && icon.y > -48);
  assert.ok(icon.children.at(-1).width < 45);
  assert.deepEqual(root.xy, [50, 50]);
  assert.equal(await placeWorldMark('star', p(119, 30)), true);
  assert.deepEqual(rendered(), {star: [150, 50]});
  assert.equal(await placeWorldMark('diamond', p(103, 20)), true);
  assert.deepEqual(rendered(), {diamond: [150, 50]});
  assert.equal(await placeWorldMark('diamond', p(12, 30)), true);
  assert.deepEqual(rendered(), {diamond: [50, 50]}, 'moving overwrite does not revive star');
  assert.equal(await clearWorldMark(p(17, 90)), true);
  assert.deepEqual(rendered(), {});
  assert.equal(ticks.size, 0);
  await placeWorldMark('star', p(50, 150));
  await placeWorldMark('diamond', p(50, 50));
  await clearWorldMark(p(50, 96));
  assert.deepEqual(rendered(), {star: [50, 150]});
  await clearWorldMark(p(50, 96));
  assert.deepEqual(rendered(), {});
  const at = Date.now() + 10;
  other.flags.set('worldMarks.scene.ground', [{at, x: 150, y: 150}, null, null, {at, x: 550, y: 550}]);
  callbacks.updateUser(other, {flags: {WMaP: {worldMarks: {}}}}); await Promise.resolve();
  assert.deepEqual(rendered(), {circle: [150, 150]});
  canvas.visibility.testVisibility = () => true; callbacks.sightRefresh(); await Promise.resolve();
  assert.deepEqual(rendered(), {triangle: [550, 550], circle: [150, 150]});
  assert.equal(await clearAllWorldMarks(), true);
  assert.deepEqual(rendered(), {});
  assert.equal(owner.flags.get('worldMarks.scene.ground').length, 9);
  callbacks.canvasTearDown(); assert.equal(canvas.interface.children.length, 0);
  canvas.level.id = 'upstairs';
  let usedHexOffset = false;
  canvas.grid = {size: 100, getOffset: point => { assert.deepEqual(point, p(31, 72)); usedHexOffset = true; return {i: 1, j: 2}; },
    getCenterPoint: offset => { assert.deepEqual(offset, {i: 1, j: 2}); return p(212, 67); }};
  // Verify both square and hex use the host's offset and odd/even center.
  canvas.grid.getOffset = point => { if (point.x === 31) usedHexOffset = true; return {i: 1, j: 2}; };
  assert.equal(await placeWorldMark('star', p(31, 72)), true);
  assert.equal(usedHexOffset, true);
  assert.deepEqual(rendered(), {star: [212, 67]});
  callbacks.canvasTearDown(); canvas.level.id = 'lower'; canvas.grid = {isGridless: true, size: 100};
  assert.equal(await placeWorldMark('star', p(36.25, 77.75)), true);
  assert.deepEqual(rendered(), {star: [36.25, 77.75]});
  await clearWorldMark(p(36, 34));
  assert.deepEqual(rendered(), {});
  await placeWorldMark('star', p(36.25, 77.75));
  assert.equal(await clearWorldMark(p(50, 77)), true);
  assert.deepEqual(rendered(), {});
  callbacks.canvasTearDown(); canvas.level.id = 'upstairs'; canvas.grid = square;
  callbacks.canvasReady(); await Promise.resolve();
  assert.deepEqual(rendered(), {star: [212, 67]}, 'other floors are not affected by floor reset or clear');
  callbacks.canvasTearDown();
  assert.equal(ticks.size, 0);
});
