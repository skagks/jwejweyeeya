// Virtual file system: everything the viewer loads (dropped files, folders, zips, URLs, share links)
// ends up here as path -> bytes. Packs keep their inner folder structure so datapack/resource-pack
// paths (data/<ns>/function/..., textures/particle/...) can be resolved the same way the game does.
import { unzipSync } from 'fflate';

const ZIP_EXT = /\.(zip|mcpack|mcaddon|mcworld|jar)$/i;
const KEEP_EXT = /\.(json|mcfunction|png|tga|jpe?g|txt|mcmeta|ogg|java)$/i;
// Files that only matter to mod previews; never packed into share links.
export const HEAVY_EXT = /\.(ogg|java)$/i;
const MAX_FILE = 16 * 1024 * 1024;
// Files that mean "this is a mod (code), not VFX data": the viewer cannot run them.
const MOD_HINT = /(\.java|\.class|\.kt|(^|\/)build\.gradle(\.kts)?|(^|\/)(neoforge\.)?mods\.toml|(^|\/)(fabric|quilt)\.mod\.json)$/i;

const dec = new TextDecoder('utf-8');

export function normPath(p) {
  return String(p).replace(/\\/g, '/').replace(/^\.?\//, '').replace(/\/{2,}/g, '/');
}

export function stripJsonComments(src) {
  let out = '';
  let i = 0, inStr = false;
  while (i < src.length) {
    const c = src[i], n = src[i + 1];
    if (inStr) {
      out += c;
      if (c === '\\') { out += n ?? ''; i += 2; continue; }
      if (c === '"') inStr = false;
      i++; continue;
    }
    if (c === '"') { inStr = true; out += c; i++; continue; }
    if (c === '/' && n === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && n === '*') { i += 2; while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++; i += 2; continue; }
    out += c; i++;
  }
  return out.replace(/,(\s*[}\]])/g, '$1');
}

export function parseJsonLenient(text) {
  text = text.replace(/^﻿/, '');
  try { return JSON.parse(text); } catch (e) { return JSON.parse(stripJsonComments(text)); }
}

export class VFS {
  constructor() {
    this.files = new Map(); // lowercased path -> { path, bytes }
    this._urls = new Map();
    this.modHints = new Set();
    this.onWarn = () => {};
  }

  get size() { return this.files.size; }
  clear() {
    for (const u of this._urls.values()) if (typeof u === 'string' && u.startsWith('blob:')) URL.revokeObjectURL(u);
    this._urls.clear();
    this.files.clear();
    this.modHints.clear();
  }
  entries() { return [...this.files.values()]; }
  has(path) { return this.files.has(normPath(path).toLowerCase()); }
  get(path) { return this.files.get(normPath(path).toLowerCase()); }

  add(path, bytes) {
    path = normPath(path);
    if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
    if (ZIP_EXT.test(path)) return this.addZip(path, bytes);
    if (MOD_HINT.test(path)) { this.modHints.add(path); if (!/\.java$/i.test(path)) return 0; }
    if (!KEEP_EXT.test(path)) return 0;
    if (bytes.length > MAX_FILE) { this.onWarn(`파일이 너무 커서 건너뜀: ${path}`); return 0; }
    this.files.set(path.toLowerCase(), { path, bytes });
    this._urls.delete(path.toLowerCase());
    return 1;
  }

  addZip(path, bytes) {
    const isJar = /\.jar$/i.test(path);
    const base = path.replace(ZIP_EXT, '');
    let entries;
    try {
      entries = unzipSync(bytes, {
        filter: (f) => {
          const n = f.name;
          if (n.endsWith('/')) return false;
          if (MOD_HINT.test(n)) { this.modHints.add(`${base}/${n}`); return /\.java$/i.test(n) && f.originalSize <= MAX_FILE; }
          if (ZIP_EXT.test(n)) return true;
          if (!KEEP_EXT.test(n)) return false;
          // Minecraft client jars are huge: keep only what particles need.
          if (isJar) return /(^|\/)(textures\/particle\/|particles\/)/.test(n);
          return f.originalSize <= MAX_FILE;
        },
      });
    } catch (e) {
      this.onWarn(`압축 파일을 열 수 없습니다: ${path} (${e.message})`);
      return 0;
    }
    let count = 0;
    for (const [name, data] of Object.entries(entries)) {
      count += this.add(`${base}/${name}`, data);
    }
    return count;
  }

  text(path) {
    const f = this.get(path);
    if (!f) return null;
    return dec.decode(f.bytes).replace(/^﻿/, '');
  }

  json(path) {
    const t = this.text(path);
    if (t == null) return null;
    return parseJsonLenient(t);
  }

  /** Find a texture by a resource path such as "textures/particle/my_fx" (extension optional). */
  findTexture(resPath, nearPath = '') {
    if (!resPath) return null;
    let want = normPath(resPath).toLowerCase().replace(/\.(png|tga|jpe?g)$/, '');
    const exts = ['.png', '.tga', '.jpg', '.jpeg'];
    let best = null;
    // Prefer a file inside the same pack as the particle json.
    const packRoot = nearPath.toLowerCase().split('/particles/')[0];
    for (const [key, f] of this.files) {
      for (const ext of exts) {
        if (key === want + ext || key.endsWith('/' + want + ext)) {
          const score = packRoot && key.startsWith(packRoot) ? 2 : 1;
          if (!best || score > best.score) best = { f, score };
        }
      }
    }
    if (best) return best.f;
    // Loose files: match by file name only.
    const baseName = want.split('/').pop();
    for (const [key, f] of this.files) {
      for (const ext of exts) if (key.endsWith('/' + baseName + ext) || key === baseName + ext) return f;
    }
    return null;
  }

  /** Object URL (or data URL for TGA) for an image file. */
  imageUrl(file) {
    const key = file.path.toLowerCase();
    if (this._urls.has(key)) return this._urls.get(key);
    let url;
    if (/\.tga$/i.test(file.path)) {
      url = tgaToDataUrl(file.bytes);
    } else {
      const type = /\.jpe?g$/i.test(file.path) ? 'image/jpeg' : 'image/png';
      url = URL.createObjectURL(new Blob([file.bytes], { type }));
    }
    this._urls.set(key, url);
    return url;
  }

  // ------- loaders -------
  async addFileList(fileList) {
    let n = 0;
    for (const file of fileList) {
      const path = file.webkitRelativePath || file.name;
      n += this.add(path, new Uint8Array(await file.arrayBuffer()));
    }
    return n;
  }

  async addDataTransfer(dt) {
    const items = [...(dt.items || [])];
    const entries = items.map((it) => (it.webkitGetAsEntry ? it.webkitGetAsEntry() : null)).filter(Boolean);
    if (!entries.length) return this.addFileList(dt.files);
    let n = 0;
    const walk = async (entry, prefix) => {
      if (entry.isFile) {
        const file = await new Promise((res, rej) => entry.file(res, rej));
        n += this.add(prefix + file.name, new Uint8Array(await file.arrayBuffer()));
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        let batch;
        do {
          batch = await new Promise((res, rej) => reader.readEntries(res, rej));
          for (const e of batch) await walk(e, prefix + entry.name + '/');
        } while (batch.length);
      }
    };
    for (const e of entries) await walk(e, '');
    return n;
  }

  async addUrl(url, nameHint) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    let name = nameHint || decodeURIComponent(new URL(url, location.href).pathname.split('/').pop() || 'file');
    if (!/\.[a-z0-9]+$/i.test(name)) {
      const ct = res.headers.get('content-type') || '';
      if (ct.includes('zip')) name += '.zip';
      else if (ct.includes('png')) name += '.png';
      else if (ct.includes('json')) name += '.json';
      else if (bytes[0] === 0x50 && bytes[1] === 0x4b) name += '.zip';
      else name += '.mcfunction';
    }
    return this.add(name, bytes);
  }
}

// Minimal TGA decoder (uncompressed + RLE, 24/32-bit truecolor and 8-bit grayscale).
export function tgaToDataUrl(b) {
  const idLen = b[0], cmapType = b[1], type = b[2];
  const cmapLen = b[5] | (b[6] << 8), cmapDepth = b[7];
  const w = b[12] | (b[13] << 8), h = b[14] | (b[15] << 8), bpp = b[16], desc = b[17];
  let off = 18 + idLen + (cmapType ? cmapLen * (cmapDepth >> 3) : 0);
  const px = bpp >> 3;
  const out = new Uint8ClampedArray(w * h * 4);
  const rle = type === 10 || type === 11;
  const gray = type === 3 || type === 11;
  let i = 0;
  const put = (o) => {
    if (gray) { out[i] = out[i + 1] = out[i + 2] = b[o]; out[i + 3] = px === 2 ? b[o + 1] : 255; }
    else { out[i] = b[o + 2]; out[i + 1] = b[o + 1]; out[i + 2] = b[o]; out[i + 3] = px === 4 ? b[o + 3] : 255; }
    i += 4;
  };
  while (i < out.length && off < b.length) {
    if (rle) {
      const hdr = b[off++];
      const n = (hdr & 0x7f) + 1;
      if (hdr & 0x80) { for (let k = 0; k < n; k++) put(off); off += px; }
      else { for (let k = 0; k < n; k++) { put(off); off += px; } }
    } else { put(off); off += px; }
  }
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d');
  const img = new ImageData(out, w, h);
  const topOrigin = (desc & 0x20) !== 0;
  if (topOrigin) ctx.putImageData(img, 0, 0);
  else {
    const tmp = document.createElement('canvas');
    tmp.width = w; tmp.height = h;
    tmp.getContext('2d').putImageData(img, 0, 0);
    ctx.translate(0, h); ctx.scale(1, -1); ctx.drawImage(tmp, 0, 0);
  }
  return canvas.toDataURL('image/png');
}
