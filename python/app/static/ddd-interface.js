/* Optional progressive enhancement. Labels and forms work if the CDN is offline.
 * Reuse DDD's actual renderer and shape/tone styles, not a look-alike badge.
 * Upstream Apache-2.0: Pennsylvania State University, @haxtheweb/d-d-d 26.12.0. */
import { render, html, svg } from 'https://cdn.jsdelivr.net/npm/lit-html@3.3.2/+esm';
import { DDDIndicatorStyles, renderDDDIndicator } from 'https://cdn.jsdelivr.net/npm/@haxtheweb/d-d-d@26.12.0/lib/DDDIndicator.js/+esm';

const styles = document.createElement('style');
styles.textContent = DDDIndicatorStyles.map(style => style.cssText).join('\n');
document.head.append(styles);
const indicator = document.getElementById('cc-ai-dot');
if (indicator) {
  const update = () => {
    const ready = indicator.classList.contains('ready');
    const label = document.getElementById('cc-ai-label');
    if (label) label.dataset.connection = ready ? 'connected' : 'not configured';
    render(html`<span class="ddd-indicator-anchor">
      ${svg`<svg viewBox="0 0 24 24" width="24" height="24" focusable="false"><path d="M4 4h16v12H4zM8 20h8M12 16v4" fill="none" stroke="currentColor" stroke-width="2"/></svg>`}
      ${renderDDDIndicator({ state: ready ? 'online' : 'offline', corner: 'bottom' })}
    </span>`, indicator);
  };
  new MutationObserver(update).observe(indicator, { attributes: true, attributeFilter: ['class'] });
  update();
}
