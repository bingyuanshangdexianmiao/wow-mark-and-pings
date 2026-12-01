import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { registerMarks } from '../scripts/marks.mjs';

class Node {
  constructor(tag) { this.tag = tag; this.children = []; this.dataset = {}; this.attrs = {}; this.events = {}; this.style = {}; this.classList = {toggle() {}}; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  setAttribute(k, v) { this.attrs[k] = v; }
  querySelector(s) { return ['.col.right', '.message-content'].includes(s) ? this.children[0] : undefined; }
  addEventListener(k, cb) { this.events[k] = cb; }
  removeEventListener() {}
  contains(n) { return n === this || this.children.some(child => child.contains(n)); }
  focus() {}
  getBoundingClientRect() { return {left:62,top:124,width:182,height:150}; }
  get outerHTML() { return `<${this.tag}>${this.textContent ?? ''}</${this.tag}>`; }
}
class Sprite {
  constructor(texture) { this.texture = texture; this.anchor = {set() {}}; this.position = {set: (...v) => { this.xy = v; }}; }
  destroy() { this.destroyed = true; }
}

test('token HUD persists mark, controls visibility, clears, and non-owner marks directly without a GM', async () => {
  const hooks = {}, prefs = new Map();
  globalThis.Hooks = {on: (k, cb) => { hooks[k] = cb; }};
  globalThis.document = Object.assign(new Node('document'), {createElement: type => new Node(type)});
  document.body = new Node('body');
  globalThis.window = {innerWidth:900,innerHeight:700,addEventListener() {}};
  globalThis.localStorage = {getItem: key => prefs.get(key),setItem: (key,value) => prefs.set(key,value)};
  globalThis.PIXI = {Sprite, Texture: {EMPTY: 'empty'}};
  globalThis.foundry = {utils: {getRoute: p => `/${p}`}, canvas: {loadTexture: async p => p}};
  globalThis.ui = {notifications: {info() {}, warn() {}, error() {}}};
  const scene = {id:'scene'}, sprites = [], token = {id:'token', w:100,h:100,mesh:{},visible:true,addChild(s) { sprites.push(s); return s; }};
  let legacy = 'moon';
  token.document = {id:'token',parent:scene,object:token,name:'Goblin',isOwner:false,hidden:false,getFlag: () => legacy};
  const tokens = {get: () => token, hover:token, controlled:[], hud:{object:token},placeables:[token]};
  globalThis.canvas = {ready:true, scene, dimensions:{size:100}, activeLayer:tokens, tokens, app:{view:new Node('canvas')}, canvasCoordinatesFromClient: p => p};
  const path = 'marks.scene.token';
  let playerFlag, remoteFlag;
  const player = {id:'player',isGM:false,targets:new Set(),_stats:{modifiedTime:Date.now()},getFlag: () => playerFlag,
    setFlag: async (ns,key,value) => {assert.equal(`${ns}.${key}`,`WMaP.${path}`); playerFlag=value;
      hooks.updateUser(player,{flags:{WMaP:{marks:{scene:{token:value}}}}});}};
  const remote = {id:'remote',isGM:false,active:false,_stats:{modifiedTime:Date.now()},getFlag: () => remoteFlag};
  globalThis.game = {user:player, users:[player,remote],
    world:{id:'world'},i18n:{localize:k=>k}};
  registerMarks();
  const root=new Node('root'), col=new Node('div'); root.append(col);
  hooks.renderTokenHUD(tokens.hud,root);
  const [, panel]=col.children[0].children;
  assert.equal(panel.hidden,true);
  const press = async id => panel.children.find(b=>b.dataset.wmapMark===id).events.click({stopPropagation(){}});
  hooks.drawToken(token); await setImmediate();
  assert.match(sprites.at(-1).texture,/moon\.svg$/);
  legacy = 'square'; hooks.updateToken(token.document); await setImmediate();
  assert.match(sprites.at(-1).texture,/square\.svg$/);
  await press('star'); await setImmediate();
  assert.equal(playerFlag.id,'star'); assert.equal(sprites.at(-1).visible,true);
  assert.match(sprites.at(-1).texture,/star\.svg$/);
  assert.ok(sprites.at(-1).xy[1] < 0);
  token.document.hidden=true; hooks.refreshToken(token); assert.equal(sprites.at(-1).visible,false);
  token.document.hidden=false; hooks.refreshToken(token); assert.equal(sprites.at(-1).visible,true);
  remoteFlag = {id:'skull',at:playerFlag.at+1};
  hooks.updateUser(remote,{[`flags.WMaP.${path}`]:remoteFlag}); await setImmediate();
  assert.match(sprites.at(-1).texture,/skull\.svg$/);
  await press('clear'); assert.equal(playerFlag.id,'clear'); assert.equal(sprites.at(-1).destroyed,true);
  remoteFlag = {id:'star',at:Date.now()+86400000};
  hooks.updateUser(remote,{flags:{WMaP:{}}}); assert.equal(sprites.at(-1).destroyed,true);
  hooks.ready(); hooks.ready();
  assert.equal(document.body.children.length,1);
  const [header,body] = document.body.children[0].children;
  const [status,grid,cancel] = body.children;
  const choose = id => grid.children.find(b=>b.dataset.wmapMark===id).events.click();
  assert.equal(body.hidden,false);
  assert.equal(status.textContent,'WMAP.Mark.TargetHint');
  await choose('diamond');
  assert.equal(playerFlag.id,'clear','hover alone does not apply');
  assert.equal(cancel.hidden,false);
  document.events.keydown({key:'Escape',preventDefault(){},stopPropagation(){}});
  assert.equal(cancel.hidden,true);
  await choose('diamond');
  token.x=5; token.y=5; token.hitArea={contains:(x,y)=>x===5&&y===5};
  const mapPick = {button:0,target:canvas.app.view,clientX:10,clientY:10,preventDefault(){},stopImmediatePropagation(){}};
  token.document.hidden=true; document.events.pointerdown(mapPick);
  assert.equal(playerFlag.id,'clear');
  token.document.hidden=false; document.events.pointerdown(mapPick); await setImmediate();
  assert.equal(playerFlag.id,'diamond');
  assert.match(sprites.at(-1).texture,/diamond\.svg$/);
  player.targets.add(token); hooks.targetToken(player); await Promise.resolve();
  assert.match(status.textContent,/Goblin/);
  await choose('skull'); assert.equal(playerFlag.id,'skull');
  player.targets.add({}); hooks.targetToken(player); await Promise.resolve();
  assert.equal(status.textContent,'WMAP.Mark.MultipleTargets');
  await choose('star'); assert.equal(playerFlag.id,'skull');
  header.children[2].events.click();
  assert.equal(body.hidden,true); assert.equal(cancel.hidden,true);
  assert.equal(JSON.parse(prefs.get('WMaP.markPanel.world.player')).collapsed,true);
});
