// Runs before the site's scripts. Native navigation/history remains owned by the
// site; the wrapper mirrors its location without adding another history entry.
export const FRAME_NAVIGATION_JS = `(() => {
  if (window.parent === window) return;
  const report = () => window.parent.postMessage({ type: 'serve-mcp:location', href: location.href }, '*');
  for (const name of ['pushState', 'replaceState']) {
    const original = history[name];
    history[name] = function (...args) {
      const result = original.apply(this, args);
      report();
      return result;
    };
  }
  window.addEventListener('popstate', report);
  window.addEventListener('hashchange', report);
  window.addEventListener('pageshow', report);
  // Report even if this document has no app scripts or history changes.
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', report, { once: true });
  else report();
})();`;

export function withNavigationBridge(html: string): string {
  const script = '<script src="/vendor/navigation.js"></script>';
  // Run before application scripts without disturbing doctype or charset.
  if (/<head\b[^>]*>/i.test(html)) return html.replace(/<head\b[^>]*>/i, (head) => head + script);
  if (/<!doctype[^>]*>/i.test(html)) return html.replace(/<!doctype[^>]*>/i, (doctype) => doctype + script);
  return script + html;
}
