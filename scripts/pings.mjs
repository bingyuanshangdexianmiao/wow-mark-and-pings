import { MODULE_ID, t } from './shared.mjs';

const CHANNEL = `module.${MODULE_ID}`;
const HOLD_MS = 220, LIFE_MS = 6000, COOLDOWN_MS = 450;
const kinds = ['Attack', 'Danger', 'Assist', 'Gather'];
// Fixed local artwork; no HTML, asset paths or names come from the network.
const artwork = [
  'M5 24 19.5 9.5 25 6l-3.5 6L8 26z M6 16l10 10 M4 28l4-4',
  'M16 3 29 26H3z M16 10v8 M16 21v1',
  'M16 3 27 7v9c0 6-5 10-11 13C10 26 5 22 5 16V7z M16 10v10 M11 15h10',
  'M8 28V4 M9 5c5-4 8 4 16 0v13c-8 4-11-4-16 0 M4 28h9'
];
const ns = 'http://www.w3.org/2000/svg';
const label = key => t(`Ping.${key}`);
const recent = new Map(), signals = new Set();
let pointer, gesture, registered = false;

function icon(i) {
  const svg = document.createElementNS(ns, 'svg'), path = document.createElementNS(ns, 'path');
  svg.setAttribute('viewBox', '0 0 32 32'); svg.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', artwork[i]); svg.append(path); return svg;
}
function element(tag, cls, text) {
  const node = document.createElement(tag); node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}
function validPoint(p) {
  return canvas.ready && p.scene === canvas.scene?.id && p.level === canvas.level?.id
    && Number.isFinite(p.x) && Number.isFinite(p.y) && canvas.dimensions.sceneRect.contains(p.x, p.y);
}
function visible(p) {
  return game.user.isGM || !canvas.scene.tokenVision || canvas.visibility.testVisibility({x:p.x,y:p.y}, {tolerance:0});
}
function boardUnder(p) {
  return p && document.elementFromPoint(p.x, p.y)?.id === 'board';
}
function cancel() {
  if (!gesture) return;
  clearTimeout(gesture.timer); gesture.wheel?.remove(); gesture = null;
}
function closeSignal(s) {
  clearTimeout(s.timer); s.node.remove(); signals.delete(s);
  if (!signals.size) canvas.app?.ticker?.remove(trackSignals);
}
function trackSignals() {
  for (const s of signals) positionSignal(s);
}
function relocate(s) {
  if (!validPoint(s.point) || !visible(s.point)) return closeSignal(s);
  positionSignal(s);
}
function positionSignal(s) {
  if (!canvas.ready) return;
  const {x,y} = canvas.clientCoordinatesFromCanvas(s.point);
  if (x === s.clientX && y === s.clientY) return;
  s.clientX=x; s.clientY=y;
  s.node.style.left = `${x}px`; s.node.style.top = `${y}px`;
}
function display(point) {
  if (signals.size >= 12) closeSignal(signals.values().next().value);
  const node = element('div','wmap-map-ping'); node.dataset.kind = point.kind;
  node.setAttribute('role','status');
  node.style.setProperty('--wmap-ping-life', `${LIFE_MS}ms`);
  if (game.settings.get('core','photosensitiveMode')) node.classList.add('wmap-still');
  const badge = element('span','wmap-ping-badge'); badge.append(icon(kinds.indexOf(point.kind)));
  node.append(element('span','wmap-ping-ripple'), badge, element('span','wmap-ping-caption',label(point.kind)));
  document.body.append(node);
  if (!signals.size) canvas.app?.ticker?.add(trackSignals);
  const s = {point, node}; signals.add(s); s.timer = setTimeout(() => closeSignal(s), LIFE_MS);
  relocate(s);
}
function throttle(id) {
  const now = performance.now();
  if (now - (recent.get(id) ?? -Infinity) < COOLDOWN_MS) return false;
  recent.set(id,now); return true;
}
function receive(p, senderId) {
  const sender = game.users.get(senderId);
  if (!p || !kinds.includes(p.kind) || !sender?.active || sender.isSelf) return;
  if (!validPoint(p) || sender.viewedScene !== p.scene || sender.viewedLevel !== p.level || !throttle(sender.id) || !visible(p)) return;
  display({scene:p.scene,level:p.level,kind:p.kind,x:p.x,y:p.y});
}
function finish(kind) {
  if (!gesture) return false;
  const p = {...gesture.point, kind}; cancel();
  if (!kinds.includes(kind) || !validPoint(p) || !visible(p) || !throttle(game.user.id)) return true;
  display(p);
  const recipients = game.users.filter(u => u.active && !u.isSelf && u.viewedScene === p.scene && u.viewedLevel === p.level).map(u => u.id);
  if (recipients.length && game.socket.connected) game.socket.emit(CHANNEL,p,{recipients});
  return true;
}
function highlight(g, kind) {
  if (g.selected === kind) return;
  g.selected = kind;
  for (const b of g.buttons) b.classList.toggle('is-active', b.dataset.kind === kind);
  g.hub.textContent = label(kind ?? 'Cancel');
}
function aim(g, x, y) {
  const dx=x-g.cx, dy=y-g.cy;
  if (Math.hypot(dx,dy) < g.size*0.16) return highlight(g,null);
  highlight(g,kinds[(Math.round(Math.atan2(dx,-dy)/(Math.PI/2)) + 4) % 4]);
}
function open(g) {
  if (g !== gesture || !validPoint(g.point) || !boardUnder(pointer)) return cancel();
  const size = Math.min(222,innerWidth-12,innerHeight-12), r=size/2+5;
  if (size < 120) return cancel();
  g.size=size; g.cx=Math.min(innerWidth-r,Math.max(r,g.start.x)); g.cy=Math.min(innerHeight-r,Math.max(r,g.start.y));
  const wheel=g.wheel=element('div','wmap-ping-wheel');
  wheel.setAttribute('role','group'); wheel.setAttribute('aria-label',label('Title'));
  wheel.style.cssText=`left:${g.cx}px;top:${g.cy}px;width:${size}px;height:${size}px`;
  g.buttons=kinds.map((kind,i) => {
    const b=element('button','wmap-ping-choice'); b.type='button'; b.dataset.kind=kind;
    b.append(icon(i),element('span','',label(kind))); wheel.append(b); return b;
  });
  g.hub=element('button','wmap-ping-hub',label('Cancel')); g.hub.type='button'; wheel.append(g.hub);
  wheel.addEventListener('pointerdown',e => {e.stopPropagation();e.preventDefault();});
  wheel.addEventListener('click',e => {e.stopPropagation();finish(e.target.closest('.wmap-ping-choice')?.dataset.kind);});
  document.body.append(wheel);
  // A clamped wheel near the window edge still starts neutral until the pointer moves.
  if (pointer.x !== g.start.x || pointer.y !== g.start.y) aim(g,pointer.x,pointer.y);
}
function begin(ctx) {
  if (gesture) return true;
  if (ctx.repeat || !canvas?.ready || game.keyboard.hasFocus || !boardUnder(pointer)) return false;
  const {x,y}=canvas.canvasCoordinatesFromClient(pointer);
  const point={scene:canvas.scene.id,level:canvas.level?.id,x:Math.round(x),y:Math.round(y)};
  if (!validPoint(point) || !visible(point)) return false;
  const g=gesture={start:{...pointer},point,code:ctx.event?.code,selected:null};
  g.timer=setTimeout(() => open(g), HOLD_MS); return true;
}
export function registerPings() {
  if (registered) return; registered=true;
  game.keybindings.register(MODULE_ID,'pingWheel',{
    name:'WMAP.Ping.Binding',hint:'WMAP.Ping.BindingHint',editable:[{key:'KeyY'}],
    onDown:begin,onUp:() => finish(gesture?.selected),repeat:false
  });
  Hooks.once('ready',() => {
    game.socket.on(CHANNEL,receive);
    window.addEventListener('pointermove',e => {
      pointer={x:e.clientX,y:e.clientY}; if (gesture?.wheel) aim(gesture,pointer.x,pointer.y);
    },true);
    window.addEventListener('keydown',e => {
      if (gesture && e.code==='Escape') {cancel();e.preventDefault();e.stopImmediatePropagation();}
    },true);
    // Core does not dispatch key-up after a modifier or focus change in all circumstances.
    window.addEventListener('keyup',e => {
      const g = gesture;
      if (g?.code && e.code === g.code) queueMicrotask(() => {if (gesture === g) finish(g.selected);});
    });
    window.addEventListener('pointerdown',e => {
      if (!gesture || (e.button===0 && gesture.wheel?.contains(e.target))) return;
      if (gesture.wheel) {e.preventDefault();e.stopImmediatePropagation();}
      cancel();
    },true);
    window.addEventListener('blur',cancel,true);
    window.addEventListener('resize',cancel);
    window.addEventListener('pointercancel',cancel);
    document.addEventListener('visibilitychange',() => {if (document.hidden) cancel();});
    document.addEventListener('focusin',e => {if (gesture && !gesture.wheel?.contains(e.target)) cancel();});
  });
  Hooks.on('canvasPan',() => {for (const s of signals) relocate(s);});
  Hooks.on('sightRefresh',() => {for (const s of signals) relocate(s);});
  Hooks.on('canvasTearDown',() => {cancel();pointer=null;for (const s of signals) closeSignal(s);});
}
