import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as pause } from 'node:timers/promises';
import { registerPings } from '../scripts/pings.mjs';

class Element extends EventTarget {
  constructor() {
    super(); this.nodes = []; this.dataset = {}; this.style = {setProperty(key, value) { this[key] = value; }};
    this.classList = {add() {}, toggle() {}};
  }
  setAttribute() {}
  append(...nodes) { for (const n of nodes) { this.nodes.push(n); n.parent = this; } }
  remove() { if (this.parent) this.parent.nodes = this.parent.nodes.filter(x => x !== this); }
}

test('players can send and receive six-second pings, with cancellation, scene/floor, visibility and throttling', async ({mock}) => {
  const hooks = new Map(), bindings = new Map(), socket = new Map(), sent = [];
  globalThis.foundry = {utils: {getRoute: path => `/foundry/${path}`}};
  globalThis.Hooks = {on: (k, v) => hooks.set(k, v), once: (k, v) => hooks.set(k, v)};
  const user = (id, self, scene, level) => ({id, isSelf: self, isGM: false, active: true, viewedScene: scene, viewedLevel: level, hasPermission: () => false});
  const own = user('self', true, 's', 'l'), peer = user('peer', false, 's', 'l');
  const users = [own, peer, user('elsewhere', false, 'another', 'l'), user('upstairs', false, 's', 'up')];
  users.get = id => users.find(u => u.id === id);
  globalThis.game = {users, user: own, settings: {get: () => false}, keyboard: {hasFocus: false},
    keybindings: {register: (ns, key, opts) => bindings.set(`${ns}.${key}`, opts)}, i18n: {localize: k => k},
    socket: {connected: true, on: (key, fn) => socket.set(key, fn), emit: (...args) => sent.push(args)}};
  globalThis.window = new EventTarget();
  globalThis.innerWidth = 1000; globalThis.innerHeight = 800;
  globalThis.document = Object.assign(new EventTarget(), {body: new Element(), createElement: () => new Element(),
    elementFromPoint: () => ({id: 'board'})});
  const bounds = (x, y) => x >= 0 && y >= 0 && x < 800 && y < 800;
  globalThis.canvas = {ready: true, scene: {id: 's', tokenVision: true}, level: {id: 'l'}, dimensions: {sceneRect: {contains: bounds}},
    visibility: {testVisibility: ({x}) => x !== 700}, canvasCoordinatesFromClient: ({x,y}) => ({x:x-10,y:y-10}),
    clientCoordinatesFromCanvas: ({x,y}) => ({x:x+10,y:y+10})};
  const ev = (name, data) => window.dispatchEvent(Object.assign(new Event(name, {cancelable: true}), data));
  const node = cls => document.body.nodes.find(n => n.className === cls);
  registerPings(); hooks.get('ready')();
  const action = bindings.get('WMaP.pingWheel');
  assert.deepEqual(action.editable, [{key:'KeyY'}]);
  const start = () => { ev('pointermove', {clientX:500,clientY:400}); return action.onDown({event:{code:'KeyY'}}); };
  try {
    assert.equal(start(), true); action.onUp();
    assert.equal(document.body.nodes.length, 0);
    assert.equal(start(), true); await pause(270);
    assert.ok(node('wmap-ping-wheel'));
    ev('keydown', {code:'Escape'});
    assert.equal(document.body.nodes.length, 0);
    assert.equal(start(), true); await pause(270);
    mock.timers.enable({apis: ['setTimeout']});
    ev('pointermove', {clientX:500,clientY:320}); action.onUp();
    const first = node('wmap-map-ping');
    assert.equal(first.dataset.kind, 'Attack');
    assert.equal(first.style['--wmap-ping-life'], '6000ms');
    assert.deepEqual(sent, [['module.WMaP', {scene:'s', level:'l', x:490, y:390, kind:'Attack'}, {recipients:['peer']}]]);
    const receive = socket.get('module.WMaP');
    const count = () => document.body.nodes.filter(n => n.className === 'wmap-map-ping').length;
    const packet = {scene:'s',level:'l',kind:'Danger',x:600,y:300};
    receive({...packet,level:'up'}, 'peer'); assert.equal(count(), 1);
    receive({...packet,x:700}, 'peer'); assert.equal(count(), 1);
    await pause(460);
    receive(packet, 'peer'); assert.equal(count(), 2);
    receive(packet, 'peer'); assert.equal(count(), 2);
    mock.timers.tick(5999); assert.equal(count(), 2);
    mock.timers.tick(1); assert.equal(count(), 0);
  } finally { hooks.get('canvasTearDown')(); }
  assert.equal(document.body.nodes.length, 0);
});
