import { registerMarks } from './marks.mjs';
import { registerPings } from './pings.mjs';

Hooks.once('init', () => {
  registerMarks();
  registerPings();
});
