import { DEFAULT_TEXT_METRICS, FONT_FAMILIES, SCREEN_FAMILY, TEXT_LINE_HEIGHT, cssFont, describeFont } from '../text.js';

// Browsers round font ascents and baselines to whole pixels. Measuring at a
// large size keeps that rounding small relative to the font, so the result
// is close to the font's design and right at every zoom level.
const PROBE_SIZE = 1000;

/** Where CSS puts the first baseline in one font, in em from the top. */
function measureBaseline(fontName) {
  const { family, weight, style } = cssFont(fontName);
  const probe = document.createElement('div');
  probe.className = 'text-metrics-probe';
  Object.assign(probe.style, { fontSize: `${PROBE_SIZE}px`, fontFamily: family, fontWeight: weight, fontStyle: style });
  probe.textContent = 'Hg';
  // A zero-height inline-block sits on the baseline.
  const marker = document.createElement('span');
  marker.className = 'text-metrics-marker';
  probe.append(marker);
  document.body.append(probe);
  const baseline = (marker.getBoundingClientRect().top - probe.getBoundingClientRect().top) / PROBE_SIZE;
  probe.remove();
  return Number.isFinite(baseline) && baseline > 0.5 && baseline < TEXT_LINE_HEIGHT ? baseline : null;
}

/**
 * Measures where CSS puts the first baseline of annotation text in every
 * font the editor offers. The exporter draws text at exactly that baseline,
 * so the downloaded PDF matches the screen whatever metrics the browser
 * uses.
 * @returns {Promise<Record<string, { lineHeight: number, baseline: number }>>}
 */
export async function measureTextMetrics() {
  const names = Object.values(FONT_FAMILIES).flatMap((family) => family.fonts);
  await Promise.all(
    names.map((name) => {
      const { weight, style } = cssFont(name);
      const family = SCREEN_FAMILY[describeFont(name).family];
      // Measure whatever font the browser falls back to if one fails: that is what shows.
      return document.fonts.load(`${style} ${weight} ${PROBE_SIZE}px '${family}'`).catch(() => {});
    }),
  );
  const metrics = {};
  for (const name of names) {
    const baseline = measureBaseline(name);
    metrics[name] = baseline ? { lineHeight: TEXT_LINE_HEIGHT, baseline } : DEFAULT_TEXT_METRICS;
  }
  return metrics;
}
