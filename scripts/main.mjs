import { registerMarks } from './marks.mjs';
import { registerPings } from './pings.mjs';
import { registerWorldMarks } from './world-marks.mjs';

Hooks.once('init', () => {
  registerMarks();
  registerWorldMarks();
  registerPings();
});
