// Reads the boss's keyframe animations straight from the mod's AbsoluteAnimations.java (and the
// id → animation table from AbsolutePose.java) at load time, so edits to those files show up in
// the viewer as soon as the zip is opened again. Sampling mirrors Anim.localTime / Track.sample.

const FALLBACK_IDS = {
  1: 'SLASH', 2: 'CAST', 3: 'CAST_WORLD', 4: 'REWIND', 5: 'PHASE', 6: 'SLASH_ALT', 7: 'SLASH_SPIN', 8: 'SLASH_CHARGE',
  9: 'HAND_CAST', 10: 'TIME_BREAK', 11: 'STAGGER', 12: 'RING_CAST', 13: 'REAP', 14: 'REAP_CHARGE', 15: 'REAP_BACK',
  16: 'REAP_SPIN', 17: 'REAP_CHARGE_BACK',
};

export const ANIM_LABELS = {
  IDLE: '대기', WALK: '이동', SLASH: '베기', SLASH_ALT: '역베기', SLASH_SPIN: '회전 베기', SLASH_CHARGE: '발도 차징',
  HAND_CAST: '시계바늘 지휘', CAST: '영창', CAST_WORLD: '더 월드 시전', REWIND: '시간 역행', PHASE: '페이즈 전환',
  SUMMON: '소환 등장', DEATH: '사망', TIME_BREAK: '시간 파쇄', STAGGER: '그로기', RING_CAST: '고리 영창',
  REAP: '낫 베기', REAP_CHARGE: '낫 차징', REAP_BACK: '낫 역베기', REAP_SPIN: '낫 회전', REAP_CHARGE_BACK: '낫 역차징',
};

const num = (s) => parseFloat(String(s).trim().replace(/[fFdD]$/, ''));

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

/** Parse every `public static final AbsoluteAnimations.Anim NAME = new AbsoluteAnimations.Anim(len, mode, tracks)`. */
export function parseAnimations(javaSrc) {
  const src = stripComments(javaSrc);
  const out = {};
  const head = /public\s+static\s+final\s+(?:AbsoluteAnimations\.)?Anim\s+([A-Z0-9_]+)\s*=\s*new\s+(?:AbsoluteAnimations\.)?Anim\s*\(/g;
  let m;
  while ((m = head.exec(src))) {
    const name = m[1];
    let i = head.lastIndex, depth = 1;
    while (i < src.length && depth > 0) { const c = src[i++]; if (c === '(') depth++; else if (c === ')') depth--; }
    const body = src.slice(head.lastIndex, i - 1);
    const lm = body.match(/^\s*([-\d.]+[fF]?)\s*,\s*([-\d]+)\s*,/);
    if (!lm) continue;
    const tracks = [];
    const tr = /new\s+(?:AbsoluteAnimations\.)?Track\s*\(\s*(\d+)\s*,\s*(true|false)\s*,\s*new\s+float\s*\[\s*\]\s*\{([^}]*)\}\s*,\s*new\s+float\s*\[\s*\]\s*\{([^}]*)\}\s*\)/g;
    let t;
    while ((t = tr.exec(body))) {
      const times = t[3].split(',').filter((x) => x.trim()).map(num);
      const values = t[4].split(',').filter((x) => x.trim()).map(num);
      if (values.length !== times.length * 3) continue;
      tracks.push({ bone: +t[1], position: t[2] === 'true', times, values });
    }
    out[name] = { name, length: num(lm[1]), mode: +lm[2], tracks };
  }
  return out;
}

/** Parse the `case N -> AbsoluteAnimations.NAME;` table in AbsolutePose.byId. */
export function parseAnimIds(poseSrc) {
  const ids = {};
  if (poseSrc) {
    const re = /case\s+(\d+)\s*->\s*(?:AbsoluteAnimations\.)?([A-Z0-9_]+)\s*;/g;
    let m;
    while ((m = re.exec(stripComments(poseSrc)))) ids[+m[1]] = m[2];
  }
  return Object.keys(ids).length ? ids : { ...FALLBACK_IDS };
}

export function localTime(anim, t) {
  if (anim.mode === 1) return anim.length <= 0 ? 0 : t % anim.length;
  return Math.min(t, anim.length);
}

export function sampleTrack(track, t, out) {
  const { times, values } = track;
  const n = times.length;
  const copy = (k) => { out[0] = values[k * 3]; out[1] = values[k * 3 + 1]; out[2] = values[k * 3 + 2]; };
  if (t <= times[0]) return copy(0);
  if (t >= times[n - 1]) return copy(n - 1);
  for (let k = 0; k < n - 1; k++) {
    if (t <= times[k + 1]) {
      const span = times[k + 1] - times[k];
      let f = span <= 0 ? 0 : (t - times[k]) / span;
      f = f * f * (3 - 2 * f);
      for (let c = 0; c < 3; c++) out[c] = values[k * 3 + c] + (values[(k + 1) * 3 + c] - values[k * 3 + c]) * f;
      return;
    }
  }
}

export class AnimationSet {
  constructor(animSrc, poseSrc) {
    this.anims = parseAnimations(animSrc);
    this.ids = parseAnimIds(poseSrc);
  }
  get(name) { return this.anims[name] || null; }
  byId(id) { const n = this.ids[id]; return n ? this.anims[n] || null : null; }
  idOf(name) { for (const [k, v] of Object.entries(this.ids)) if (v === name) return +k; return 0; }
  names() { return Object.keys(this.anims); }
}
