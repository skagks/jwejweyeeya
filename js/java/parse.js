// Command-line tokenizer, SNBT parser and text-component flattening for Java commands.

export class Reader {
  constructor(s) { this.s = s; this.i = 0; }
  skipWS() { while (this.i < this.s.length && (this.s[this.i] === ' ' || this.s[this.i] === '\t')) this.i++; }
  eof() { this.skipWS(); return this.i >= this.s.length; }
  /** Next whitespace-delimited token, keeping [...] {...} (...) and quoted strings intact. */
  word() {
    this.skipWS();
    const s = this.s;
    const start = this.i;
    let depth = 0, q = null;
    while (this.i < s.length) {
      const c = s[this.i];
      if (q) {
        if (c === '\\') { this.i += 2; continue; }
        if (c === q) q = null;
        this.i++; continue;
      }
      if ((c === '"' || c === "'") && (depth > 0 || this.i === start)) { q = c; this.i++; continue; }
      if (c === '[' || c === '{' || c === '(') depth++;
      else if (c === ']' || c === '}' || c === ')') depth--;
      else if (depth <= 0 && (c === ' ' || c === '\t')) break;
      this.i++;
    }
    return s.slice(start, this.i);
  }
  peek() { const at = this.i; const w = this.word(); this.i = at; return w; }
  rest() { this.skipWS(); const r = this.s.slice(this.i); this.i = this.s.length; return r; }
  expect(what) {
    const w = this.word();
    if (!w) throw new CmdError(`${what}이(가) 필요합니다`);
    return w;
  }
}

export class CmdError extends Error {}

// ---------------- SNBT ----------------
const NUM_RE = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?[bslfd]?$/i;

export function parseSNBT(str) {
  let i = 0;
  const s = String(str);
  const ws = () => { while (i < s.length && /\s/.test(s[i])) i++; };
  const fail = (m) => { throw new CmdError(`NBT 오류: ${m} (위치 ${i})`); };
  const quoted = () => {
    const q = s[i++];
    let out = '';
    while (i < s.length && s[i] !== q) {
      if (s[i] === '\\') { i++; const c = s[i++]; out += c === 'n' ? '\n' : c; continue; }
      out += s[i++];
    }
    if (s[i] !== q) fail('닫는 따옴표 없음');
    i++;
    return out;
  };
  const bare = () => {
    const st = i;
    while (i < s.length && !/[\s,:\]\}\[\{]/.test(s[i])) i++;
    return s.slice(st, i);
  };
  const scalar = (t) => {
    if (t === 'true') return true;
    if (t === 'false') return false;
    if (NUM_RE.test(t)) return parseFloat(t.replace(/[bslfd]$/i, ''));
    return t;
  };
  const value = () => {
    ws();
    const c = s[i];
    if (c === '{') {
      i++;
      const obj = {};
      ws();
      if (s[i] === '}') { i++; return obj; }
      for (;;) {
        ws();
        const key = s[i] === '"' || s[i] === "'" ? quoted() : bare();
        ws();
        if (s[i] !== ':') fail(`':' 필요 (${key})`);
        i++;
        obj[key] = value();
        ws();
        if (s[i] === ',') { i++; continue; }
        if (s[i] === '}') { i++; return obj; }
        fail("',' 또는 '}' 필요");
      }
    }
    if (c === '[') {
      i++;
      ws();
      if (/^[BIL];/.test(s.slice(i, i + 2))) i += 2;
      const arr = [];
      ws();
      if (s[i] === ']') { i++; return arr; }
      for (;;) {
        arr.push(value());
        ws();
        if (s[i] === ',') { i++; continue; }
        if (s[i] === ']') { i++; return arr; }
        fail("',' 또는 ']' 필요");
      }
    }
    if (c === '"' || c === "'") return quoted();
    const t = bare();
    if (!t) fail('값이 필요합니다');
    return scalar(t);
  };
  const v = value();
  return v;
}

export function toSNBT(v) {
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) return '[' + v.map(toSNBT).join(',') + ']';
  if (typeof v === 'object') return '{' + Object.entries(v).map(([k, x]) => `${/^[\w.+-]+$/.test(k) ? k : JSON.stringify(k)}:${toSNBT(x)}`).join(',') + '}';
  if (typeof v === 'string') return JSON.stringify(v);
  if (typeof v === 'boolean') return v ? '1b' : '0b';
  return String(v);
}

export function deepMerge(a, b) {
  for (const [k, v] of Object.entries(b)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && a[k] && typeof a[k] === 'object' && !Array.isArray(a[k])) deepMerge(a[k], v);
    else a[k] = v;
  }
  return a;
}

// ---------------- NBT paths ----------------
/** Parse `a.b[0]."c d"` into segments: strings (keys) and numbers (indices). */
export function parsePath(p) {
  const segs = [];
  let i = 0;
  while (i < p.length) {
    if (p[i] === '.') { i++; continue; }
    if (p[i] === '[') {
      const end = p.indexOf(']', i);
      const inner = p.slice(i + 1, end);
      if (inner === '') segs.push('*');
      else if (/^-?\d+$/.test(inner)) segs.push(parseInt(inner, 10));
      i = end + 1; continue;
    }
    if (p[i] === '{') { // compound filter — skip
      let d = 0;
      while (i < p.length) { if (p[i] === '{') d++; else if (p[i] === '}') { d--; if (!d) { i++; break; } } i++; }
      continue;
    }
    if (p[i] === '"') {
      let j = i + 1, out = '';
      while (j < p.length && p[j] !== '"') { if (p[j] === '\\') j++; out += p[j++]; }
      segs.push(out); i = j + 1; continue;
    }
    let j = i;
    while (j < p.length && p[j] !== '.' && p[j] !== '[' && p[j] !== '{') j++;
    segs.push(p.slice(i, j)); i = j;
  }
  return segs;
}

export function pathGet(root, segs) {
  let cur = root;
  for (const s of segs) {
    if (cur == null) return undefined;
    if (typeof s === 'number') { if (!Array.isArray(cur)) return undefined; cur = cur[s < 0 ? cur.length + s : s]; }
    else if (s === '*') { cur = Array.isArray(cur) ? cur[0] : undefined; }
    else cur = cur[s];
  }
  return cur;
}

export function pathSet(root, segs, value) {
  let cur = root;
  for (let k = 0; k < segs.length - 1; k++) {
    const s = segs[k];
    const next = segs[k + 1];
    let child = typeof s === 'number' ? cur[s < 0 ? cur.length + s : s] : cur[s];
    if (child == null || typeof child !== 'object') {
      child = typeof next === 'number' ? [] : {};
      if (typeof s === 'number') cur[s < 0 ? cur.length + s : s] = child; else cur[s] = child;
    }
    cur = child;
  }
  const last = segs[segs.length - 1];
  if (typeof last === 'number') cur[last < 0 ? cur.length + last : last] = value; else cur[last] = value;
}

export function pathRemove(root, segs) {
  const parent = pathGet(root, segs.slice(0, -1));
  if (parent == null) return false;
  const last = segs[segs.length - 1];
  if (Array.isArray(parent) && typeof last === 'number') { parent.splice(last < 0 ? parent.length + last : last, 1); return true; }
  if (last in parent) { delete parent[last]; return true; }
  return false;
}

// ---------------- ranges ----------------
export function parseRange(t) {
  if (t == null) return null;
  t = String(t);
  if (t.includes('..')) {
    const [a, b] = t.split('..');
    return { min: a === '' ? -Infinity : parseFloat(a), max: b === '' ? Infinity : parseFloat(b) };
  }
  const v = parseFloat(t);
  return { min: v, max: v };
}
export const inRange = (r, v) => v >= r.min && v <= r.max;

// ---------------- text components ----------------
export const MC_COLORS = {
  black: '#000000', dark_blue: '#0000aa', dark_green: '#00aa00', dark_aqua: '#00aaaa', dark_red: '#aa0000',
  dark_purple: '#aa00aa', gold: '#ffaa00', gray: '#aaaaaa', dark_gray: '#555555', blue: '#5555ff', green: '#55ff55',
  aqua: '#55ffff', red: '#ff5555', light_purple: '#ff55ff', yellow: '#ffff55', white: '#ffffff',
};

export function parseTextArg(raw) {
  raw = raw.trim();
  if (!raw) return { text: '', color: null };
  let v;
  try { v = JSON.parse(raw); } catch (e) {
    try { v = parseSNBT(raw); } catch (e2) { v = raw; }
  }
  const parts = [];
  let color = null;
  const walk = (n, inherited) => {
    if (n == null) return;
    if (typeof n === 'string' || typeof n === 'number' || typeof n === 'boolean') { parts.push(String(n)); return; }
    if (Array.isArray(n)) { n.forEach((x) => walk(x, inherited)); return; }
    const c = n.color || inherited;
    if (!color && c) color = c;
    if (n.text != null) parts.push(String(n.text));
    else if (n.translate) parts.push(n.fallback || n.translate);
    else if (n.keybind) parts.push(`[${n.keybind}]`);
    else if (n.selector) parts.push(n.selector);
    else if (n.score) parts.push(`${n.score.name}:${n.score.objective}`);
    if (n.extra) walk(n.extra, c);
  };
  walk(v, null);
  const hex = color ? (MC_COLORS[color] || (String(color).startsWith('#') ? color : null)) : null;
  return { text: parts.join(''), color: hex };
}
