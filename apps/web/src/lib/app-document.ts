import { APP_LIMITS, type AppSpec } from '@aidyagent/shared-types';

/**
 * Builds the srcdoc for a render_app frame.
 *
 * The meta CSP comes first and cannot be removed by anything the agent
 * writes after it: no network (default-src/connect-src 'none'), no forms, no
 * frames, inline script and style only. Combined with sandbox="allow-scripts"
 * (opaque origin, no same-origin, no popups) the app can only talk to the
 * host through aidy.submit().
 */
export function buildAppDocument(
  spec: AppSpec,
  nonce: string,
  dark: boolean,
): string {
  const csp = [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    'img-src data:',
    'font-src data:',
    "form-action 'none'",
    "base-uri 'none'",
  ].join('; ');
  const fg = dark ? '#f5f5f7' : '#1d1d1f';
  const muted = dark ? '#a1a1a6' : '#6e6e73';
  const accent = dark ? '#0a84ff' : '#007aff';
  const fill = dark ? 'rgba(118,118,128,.24)' : 'rgba(120,120,128,.12)';
  const bridge = `window.aidy={submit:function(d){var s;try{s=JSON.parse(JSON.stringify(d===undefined?null:d))}catch(e){throw new Error('aidy.submit needs JSON-serializable data')}parent.postMessage({type:'AIDY_APP_SUBMIT',nonce:${JSON.stringify(nonce)},data:s},'*')}};`;
  const base = `:root{color-scheme:${dark ? 'dark' : 'light'};--fg:${fg};--muted:${muted};--accent:${accent};--fill:${fill}}*{box-sizing:border-box}html{overflow:hidden}html,body{margin:0}body{height:100vh;overflow:auto;padding:12px;font:14px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:var(--fg);background:transparent}button{font:inherit;cursor:pointer}`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><script>${bridge}</script><style>${base}</style></head><body>${spec.html}</body></html>`;
}

export function appFrameHeight(spec: AppSpec): number {
  return spec.height ?? APP_LIMITS.defaultHeight;
}
