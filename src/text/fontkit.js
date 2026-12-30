// fontkit's shapers for Indic and other complex scripts are generator
// functions compiled for regenerator, which looks for a global runtime.
import regeneratorRuntime from 'regenerator-runtime/runtime.js';
import fontkit from '@pdf-lib/fontkit';

globalThis.regeneratorRuntime ??= regeneratorRuntime;

let patched = false;

/**
 * Mark positioning tables may leave an anchor empty, meaning "this mark
 * doesn't attach here" (Noto Sans Gurmukhi does). fontkit 1.x reads the
 * empty anchor and throws; leave such marks where they are instead.
 */
function patchMarkAnchors(font) {
  if (patched) return;
  let processor;
  try {
    processor = font._layoutEngine?.engine?.GPOSProcessor;
  } catch {
    return;
  }
  if (!processor) return;
  const proto = Object.getPrototypeOf(processor);
  const { applyAnchor, getAnchor } = proto;
  proto.applyAnchor = function applyAnchorUnlessEmpty(markRecord, baseAnchor, baseGlyphIndex) {
    if (!baseAnchor || !markRecord?.markAnchor) return undefined;
    return applyAnchor.call(this, markRecord, baseAnchor, baseGlyphIndex);
  };
  proto.getAnchor = function getAnchorOrOrigin(anchor) {
    return anchor ? getAnchor.call(this, anchor) : { x: 0, y: 0 };
  };
  patched = true;
}

export default {
  ...fontkit,
  create(buffer, postscriptName) {
    const font = fontkit.create(buffer, postscriptName);
    patchMarkAnchors(font);
    return font;
  },
};
