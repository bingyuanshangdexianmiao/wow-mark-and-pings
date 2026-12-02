import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { MARKS, MODULE_ID, t } from '../scripts/shared.mjs';

const root = new URL('../', import.meta.url);
const text = path => readFile(new URL(path, root), 'utf8');
const bytes = path => readFile(new URL(path, root));
const json = async path => JSON.parse(await text(path));
const at = (obj, key) => key.split('.').reduce((parent, part) => parent?.[part], obj);

test('manifest ID, scripts, styles and language paths are valid', async () => {
  const manifest = await json('module.json');
  assert.equal(manifest.id, MODULE_ID);
  assert.equal(manifest.title, 'WoW Mark and Pings');
  assert.equal(manifest.compatibility.minimum, '14');
  assert.equal(manifest.socket, true);
  for (const path of [...manifest.esmodules, ...manifest.styles, ...manifest.languages.map(item => item.path)]) {
    assert.ok((await text(path)).trim(), `${path} is empty`);
  }
});

test('eight unique mark IDs resolve under the Foundry route prefix', async () => {
  globalThis.foundry = { utils: { getRoute: path => `/foundry/${path}` } };
  assert.deepEqual(MARKS.map(m => m.id), ['circle', 'star', 'diamond', 'triangle', 'moon', 'square', 'cross', 'skull']);
  for (const mark of MARKS) {
    const path = `assets/marks/${mark.id}.png`;
    assert.equal(mark.icon, `/foundry/modules/${MODULE_ID}/${path}`);
    assert.deepEqual((await bytes(path)).subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  }
});

test('localization keys used in scripts exist in both languages', async () => {
  const [en, zh, ...scripts] = await Promise.all([json('lang/en.json'), json('lang/zh-cn.json'), text('scripts/marks.mjs'), text('scripts/pings.mjs')]);
  const keys = new Set(MARKS.map(mark => mark.label));
  for (const script of scripts) for (const [, key] of script.matchAll(/['"](?:WMAP\.)?((?:Mark|Ping)\.[\w]+)['"]/g)) keys.add(key);
  for (const [, key] of scripts[0].matchAll(/\b(?:word|notify)\('([A-Z]\w+)'\)/g)) keys.add(`Mark.${key}`);
  for (const kind of ['Title', 'Cancel', 'Attack', 'Danger', 'Assist', 'Gather']) keys.add(`Ping.${kind}`);
  for (const lang of [en, zh]) {
    globalThis.game = { i18n: { localize: key => at(lang, key) } };
    for (const key of keys) assert.ok(t(key), `missing translation WMAP.${key}`);
  }
});
