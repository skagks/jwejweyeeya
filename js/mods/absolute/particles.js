// Port of com.absolute.client.particle.StarParticle and ClockSparkParticle (the mod's two particle
// types), registered with the viewer's particle system as 'absolute:star' and 'absolute:clock_spark'.
// Importing this module is enough to register them.
//
// Both are TextureSheetParticles drawn in PARTICLE_SHEET_TRANSLUCENT at full brightness
// (getLightColor -> 0xF000F0, i.e. p.lit = 1), animated through their SpriteSet by age.
import { registerParticleType } from '../../java/particles.js';

const R = Math.random;
const nextInt = (n) => Math.floor(R() * n);

/** assets/absolute/particles/star.json */
export const STAR_SPRITES = ['star_0', 'star_1', 'star_2', 'star_3'];
/** assets/absolute/particles/clock_spark.json */
export const CLOCK_SPARK_SPRITES = ['clock_spark_0', 'clock_spark_1', 'clock_spark_2', 'clock_spark_3'];

/** Twinkling four-point star with a pastel tint. */
export function initStarParticle(p, _opts, dx, dy, dz) {
  // super(level, x, y, z, dx, dy, dz): Particle's velocity constructor randomises the motion...
  p.vel7(dx, dy, dz);
  // ...which StarParticle then overwrites with the exact velocity it was given
  p.xd = dx;
  p.yd = dy;
  p.zd = dz;
  p.lifetime = 24 + nextInt(24);
  p.baseSize = 0.08 + R() * 0.10;
  p.quad = p.baseSize;
  p.hasPhysics = false;
  p.gravity = 0;
  p.friction = 0.92;
  p.twinkle = 0.3 + R() * 0.4;
  const tint = nextInt(3);
  if (tint === 0) { p.r = 1.0; p.g = 0.93; p.b = 0.7; } // gold
  else if (tint === 1) { p.r = 0.86; p.g = 0.8; p.b = 1.0; } // lavender
  else { p.r = 0.98; p.g = 0.82; p.b = 0.93; } // pink
  p.lit = 1; // getLightColor -> 0xF000F0
  p.pickSprite(STAR_SPRITES, 'age');
  p.spriteFromAge(); // setSpriteFromAge(sprites)
  p.tick = starTick;
}

function starTick() {
  this.baseTick(); // super.tick()
  this.spriteFromAge();
  const life = this.age / this.lifetime;
  this.quad = this.baseSize * (0.75 + 0.35 * Math.sin(this.age * this.twinkle * 3));
  this.a = life < 0.75 ? 1 : 1 - (life - 0.75) / 0.25;
}

/** Small golden gear spark, glows in the dark and spins down. */
export function initClockSparkParticle(p, _opts, dx, dy, dz) {
  p.vel7(dx, dy, dz); // Particle(level, x, y, z, xd, yd, zd) super constructor
  p.xd = dx;
  p.yd = dy;
  p.zd = dz;
  p.lifetime = 18 + nextInt(16);
  p.quad = 0.07 + R() * 0.06;
  p.hasPhysics = false;
  p.gravity = 0;
  p.friction = 0.9;
  p.spin = (R() - 0.5) * 0.4;
  p.lit = 1; // getLightColor -> 0xF000F0
  p.pickSprite(CLOCK_SPARK_SPRITES, 'age');
  p.spriteFromAge();
  p.tick = clockSparkTick;
}

function clockSparkTick() {
  this.baseTick(); // super.tick()
  this.oRoll = this.roll;
  this.roll += this.spin;
  this.spriteFromAge();
  const life = this.age / this.lifetime;
  this.a = life < 0.7 ? 1 : 1 - (life - 0.7) / 0.3;
}

registerParticleType('absolute:star', initStarParticle);
registerParticleType('absolute:clock_spark', initClockSparkParticle);
