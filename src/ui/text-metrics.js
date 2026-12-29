import { DEFAULT_TEXT_METRICS, TEXT_LINE_HEIGHT } from '../text.js';

const PROBE_SIZE = 100;

/**
 * Measures where CSS puts the first baseline of annotation text, in em from
 * the top of the box. The exporter draws text at exactly that baseline, so
 * the downloaded PDF matches the screen whatever font metrics the browser
 * uses.
 * @returns {Promise<{ lineHeight: number, baseline: number }>}
 */
export async function measureTextMetrics() {
  try {
    await document.fonts.load(`${PROBE_SIZE}px "PDF Editor Sans"`);
  } catch {
    // Measure whatever font the browser falls back to; that is what shows.
  }

  const probe = document.createElement('div');
  probe.className = 'text-metrics-probe';
  probe.style.fontSize = `${PROBE_SIZE}px`;
  probe.textContent = 'Hg';
  // A zero-height inline-block sits on the baseline.
  const marker = document.createElement('span');
  marker.className = 'text-metrics-marker';
  probe.append(marker);
  document.body.append(probe);
  const baseline = (marker.getBoundingClientRect().top - probe.getBoundingClientRect().top) / PROBE_SIZE;
  probe.remove();

  const plausible = Number.isFinite(baseline) && baseline > 0.5 && baseline < TEXT_LINE_HEIGHT;
  return plausible ? { lineHeight: TEXT_LINE_HEIGHT, baseline } : DEFAULT_TEXT_METRICS;
}
