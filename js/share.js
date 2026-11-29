// Share links. Small deliveries are packed straight into the URL fragment (#b=...), which never
// reaches any server; larger ones are shared as ?src=<url> pointing at a hosted zip/json.
import { deflateSync, inflateSync, strToU8, strFromU8 } from 'fflate';

const TEXT_EXT = /\.(json|mcfunction|txt|mcmeta)$/i;

function toB64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromB64(b64) {
  const s = atob(b64);
  const u8 = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
  return u8;
}
const b64url = (b64) => b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = (s) => { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return s; };

export function encodeBundle(files, state) {
  const dec = new TextDecoder();
  const f = files.map(({ path, bytes }) => (TEXT_EXT.test(path) ? { p: path, t: dec.decode(bytes) } : { p: path, b: toB64(bytes) }));
  const json = JSON.stringify({ v: 1, f, s: state });
  return b64url(toB64(deflateSync(strToU8(json), { level: 9 })));
}

export function decodeBundle(str) {
  const json = JSON.parse(strFromU8(inflateSync(fromB64(unb64url(str)))));
  if (json.v !== 1) throw new Error('지원하지 않는 공유 링크 버전');
  const enc = new TextEncoder();
  const files = (json.f || []).map((x) => ({ path: x.p, bytes: x.t !== undefined ? enc.encode(x.t) : fromB64(x.b) }));
  return { files, state: json.s || {} };
}

/** Base URL for links: current page without query/fragment (overridable for embeds). */
export function baseUrl() {
  if (window.VFX_VIEWER_BASE_URL) return window.VFX_VIEWER_BASE_URL;
  return location.origin + location.pathname;
}

export function stateToQuery(state) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(state)) {
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) v.forEach((x) => q.append(k, x));
    else q.set(k, String(v));
  }
  return q.toString();
}
