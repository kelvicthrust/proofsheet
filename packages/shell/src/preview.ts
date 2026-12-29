// Untrusted preview boundary: the document we assemble and the only message we accept back.

export type Pick = {
  locator: string;
  key?: string;
  quote?: string;
  viewport: [number, number];
  bounds: [number, number, number, number];
};

const MAX_TARGET_BYTES = 16 * 1024;
const clip = (value: unknown, max: number): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= max * 2 &&
  value.isWellFormed() &&
  [...value].length <= max;

function vector(value: unknown, length: number): value is number[] {
  if (!Array.isArray(value) || value.length !== length) return false;
  for (let i = 0; i < length; i++) {
    if (!Object.hasOwn(value, i) || !Number.isFinite(value[i])) return false;
  }
  return Object.keys(value).length === length;
}

export function parsePick(data: unknown, generation: number): Pick | null {
  // Structured clones can have cycles and shared graphs. Never serialize the incoming graph.
  if (!data || typeof data !== 'object' || Object.getPrototypeOf(data) !== Object.prototype) return null;
  const m = data as Record<string, unknown>;
  const allowed = ['type', 'generation', 'locator', 'key', 'quote', 'viewport', 'bounds'];
  if (m.type !== 'pick' || m.generation !== generation || Object.keys(m).some((k) => !allowed.includes(k)))
    return null;
  const { locator, key, quote, viewport, bounds } = m;
  if (
    !clip(locator, 1024) ||
    (key !== undefined && !clip(key, 240)) ||
    (quote !== undefined && !clip(quote, MAX_TARGET_BYTES))
  )
    return null;
  if (!vector(viewport, 2) || !viewport.every((n) => Number.isSafeInteger(n) && n > 0)) return null;
  if (!vector(bounds, 4) || bounds.some((n) => n < 0 || n > 1)) return null;
  if (bounds[2] <= 0 || bounds[3] <= 0 || bounds[0] + bounds[2] > 1 || bounds[1] + bounds[3] > 1) return null;
  const pick: Pick = {
    locator,
    ...(key === undefined ? {} : { key }),
    ...(quote === undefined ? {} : { quote }),
    viewport: [viewport[0], viewport[1]],
    bounds: [bounds[0], bounds[1], bounds[2], bounds[3]],
  };
  const json = JSON.stringify({ type: 'pick', generation, ...pick });
  return new TextEncoder().encode(json).byteLength <= MAX_TARGET_BYTES ? pick : null;
}

// Runs inside the opaque frame before any author script. It captures clicks while annotating,
// including inside a native modal dialog, so picking never activates the control.
const bridge = `(()=>{let port,gen,on=false,hov;
const clip=(s,n)=>{const a=Array.from(s);return a.length<=n?s:a.slice(0,n).join('')};
const style=()=>{if(hov){hov.style.outline='';hov.style.cursor='';hov=null}};
const path=el=>{const out=[];for(let e=el;e&&e.nodeType===1&&e!==document.documentElement;e=e.parentElement){let i=1;for(let s=e.previousElementSibling;s;s=s.previousElementSibling)if(s.localName===e.localName)i++;out.unshift(e.localName+':nth-of-type('+i+')')}return out.join('>').slice(-1024)||'html'};
const unit=n=>Math.min(1,Math.max(0,n));
addEventListener('message',e=>{if(e.source!==parent||!e.data||e.data.type!=='init'||port||!e.ports[0])return;e.stopImmediatePropagation();gen=e.data.generation;port=e.ports[0];port.onmessage=m=>{if(m.data.generation===gen&&m.data.type==='mode'){on=m.data.active===true;if(!on)style()}};port.postMessage({type:'ready',generation:gen})},true);
for(const type of ['pointerdown','pointerup','mousedown','mouseup','click','dblclick','auxclick','contextmenu','touchend','submit'])addEventListener(type,e=>{if(!on||!port)return;e.preventDefault();e.stopImmediatePropagation();
if(type!=='click')return;const el=e.target instanceof Element?e.target:null;if(!el)return;const r=el.getBoundingClientRect(),w=Math.max(1,innerWidth),h=Math.max(1,innerHeight),x=unit(r.left/w),y=unit(r.top/h);const msg={type:'pick',generation:gen,locator:path(el),viewport:[Math.round(w),Math.round(h)],bounds:[x,y,unit(Math.min(r.width/w,1-x)),unit(Math.min(r.height/h,1-y))]};const key=el.getAttribute('data-k');if(key)msg.key=clip(key,240);const quote=clip((el.textContent||'').trim(),240);if(quote)msg.quote=quote;port.postMessage(msg)},{capture:true,passive:false});
addEventListener('pointerover',e=>{if(!on||!(e.target instanceof HTMLElement))return;style();hov=e.target;hov.style.outline='2px dashed #2b40cf';hov.style.cursor='crosshair'},true);
})();`;

const policy =
  "default-src 'none'; script-src 'unsafe-inline' data:; style-src 'unsafe-inline' data:; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'";

/** The policy and bridge precede every author byte. */
export function assemble(html: string): string {
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}"><meta charset="utf-8"><script>${bridge}</script>${html.replace(/^\uFEFF?\s*<!doctype[^>]*>/i, '')}`;
}

const escAttr = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const wrapperPolicy =
  "default-src 'none'; script-src 'unsafe-inline' data:; style-src 'unsafe-inline' data:; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'self' about: data:; worker-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'";

/**
 * Wraps untrusted preview HTML inside a script-free host document containing a
 * full-viewport opaque sandboxed iframe (`sandbox="allow-scripts"`, no
 * `allow-same-origin`) so opening it in a new tab cannot touch Proofsheet's
 * origin, storage, or opener while still allowing interactive preview scripts
 * inside the inherited-CSP `srcdoc` frame.
 */
export function standaloneTabDocument(title: string, rawHtml: string): string {
  const safeTitle = escAttr(title || 'Preview');
  const inner = `<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}"><meta charset="utf-8">${rawHtml.replace(/^\uFEFF?\s*<!doctype[^>]*>/i, '')}`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="${wrapperPolicy}"><title>${safeTitle} · Proofsheet</title><style>html,body,iframe{margin:0;padding:0;width:100%;height:100%;border:0;display:block;overflow:hidden}</style></head><body><iframe sandbox="allow-scripts" referrerpolicy="no-referrer" title="${safeTitle}" srcdoc="${escAttr(inner)}"></iframe></body></html>`;
}
