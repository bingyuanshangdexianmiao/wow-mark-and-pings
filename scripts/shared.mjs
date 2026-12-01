export const MODULE_ID = 'WMaP';
export const t = (key, data) => data ? game.i18n.format(`WMAP.${key}`, data) : game.i18n.localize(`WMAP.${key}`);

const palette = [
  ['circle', '#ff922c'], ['star', '#ffd449'], ['diamond', '#c76aff'], ['triangle', '#50dd5a'],
  ['moon', '#dbeaff'], ['square', '#37a6ff'], ['cross', '#ff554c'], ['skull', '#f5f0dd']
];

export const MARKS = Object.freeze(palette.map(([id, color]) => Object.freeze({
  id, color, label: `Mark.${id}`,
  get icon() { return foundry.utils.getRoute(`modules/${MODULE_ID}/assets/marks/${id}.svg`); }
})));
