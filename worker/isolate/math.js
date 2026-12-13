// The Math functions of node 26 (SPEC.md rule 13.11): a port of V8
// src/base/ieee754.cc (fdlibm), which node 26 uses for Math.sin, cos, tan,
// asin, acos, atan, atan2, exp, expm1, log, log1p, log2, log10, sinh, cosh,
// tanh, asinh, acosh, atanh and cbrt. workerd has a newer V8 that takes these
// functions from a C library (correctly rounded), so its doubles differ in
// the last bit for some inputs.
//
// The harness replaces those Math functions with these. The code reads only
// values that it made at module start: typed arrays and captured built-ins.
// A typed array element access never looks at a prototype, so a program
// that changes Array.prototype or Math cannot change a result.

const F = new Float64Array(1);
const U = new Uint32Array(F.buffer); // little-endian: U[0] low word, U[1] high word
const fabs = Math.abs;
const sqrt = Math.sqrt;
const floor = Math.floor;

const hi = (d) => { F[0] = d; return U[1] | 0; };
const lo = (d) => { F[0] = d; return U[0]; };
const words = (h, l) => { U[1] = h; U[0] = l; return F[0]; };
const setHigh = (d, h) => { F[0] = d; U[1] = h; return F[0]; };
const setLow = (d, l) => { F[0] = d; U[0] = l; return F[0]; };

// std::scalbn (exact, as in musl).
const scalbn = (x, n) => {
  let y = x;
  if (n > 1023) {
    y *= 8.98846567431158e307; // 2^1023
    n -= 1023;
    if (n > 1023) {
      y *= 8.98846567431158e307;
      n -= 1023;
      if (n > 1023) n = 1023;
    }
  } else if (n < -1022) {
    y *= 2.2250738585072014e-308 * 9007199254740992; // 2^-1022 * 2^53
    n += 1022 - 53;
    if (n < -1022) {
      y *= 2.2250738585072014e-308 * 9007199254740992;
      n += 1022 - 53;
      if (n < -1022) n = -1022;
    }
  }
  return y * words((0x3FF + n) << 20, 0);
};

const TWO_OVER_PI = new Int32Array([
  0xA2F983, 0x6E4E44, 0x1529FC, 0x2757D1, 0xF534DD, 0xC0DB62, 0x95993C,
  0x439041, 0xFE5163, 0xABDEBB, 0xC561B7, 0x246E3A, 0x424DD2, 0xE00649,
  0x2EEA09, 0xD1921C, 0xFE1DEB, 0x1CB129, 0xA73EE8, 0x8235F5, 0x2EBB44,
  0x84E99C, 0x7026B4, 0x5F7E41, 0x3991D6, 0x398353, 0x39F49C, 0x845F8B,
  0xBDF928, 0x3B1FF8, 0x97FFDE, 0x05980F, 0xEF2F11, 0x8B5A0A, 0x6D1F6D,
  0x367ECF, 0x27CB09, 0xB74F46, 0x3F669E, 0x5FEA2D, 0x7527BA, 0xC7EBE5,
  0xF17B3D, 0x0739F7, 0x8A5292, 0xEA6BFB, 0x5FB11F, 0x8D5D08, 0x560330,
  0x46FC7B, 0x6BABF0, 0xCFBC20, 0x9AF436, 0x1DA9E3, 0x91615E, 0xE61B08,
  0x659985, 0x5F14A0, 0x68408D, 0xFFD880, 0x4D7327, 0x310606, 0x1556CA,
  0x73A8C9, 0x60E27B, 0xC08C6B,
]);
const NPIO2_HW = new Int32Array([
  0x3FF921FB, 0x400921FB, 0x4012D97C, 0x401921FB, 0x401F6A7A, 0x4022D97C,
  0x4025FDBB, 0x402921FB, 0x402C463A, 0x402F6A7A, 0x4031475C, 0x4032D97C,
  0x40346B9C, 0x4035FDBB, 0x40378FDB, 0x403921FB, 0x403AB41B, 0x403C463A,
  0x403DD85A, 0x403F6A7A, 0x40407E4C, 0x4041475C, 0x4042106C, 0x4042D97C,
  0x4043A28C, 0x40446B9C, 0x404534AC, 0x4045FDBB, 0x4046C6CB, 0x40478FDB,
  0x404858EB, 0x404921FB,
]);
const PIO2 = new Float64Array([
  1.57079625129699707031e+00, 7.54978941586159635335e-08,
  5.39030252995776476554e-15, 3.28200341580791294123e-22,
  1.27065575308067607349e-29, 1.22933308981111328932e-36,
  2.73370053816464559624e-44, 2.16741683877804819444e-51,
]);

const Y = new Float64Array(2); // the result of remPio2
const TX = new Float64Array(3);
const KF = new Float64Array(20);
const KQ = new Float64Array(20);
const KFQ = new Float64Array(20);
const KIQ = new Int32Array(20);

// __kernel_rem_pio2 with prec 2 (the only use), ipio2 = TWO_OVER_PI.
function kernelRemPio2(x, y, e0, nx) {
  const two24 = 1.67772160000000000000e+07;
  const twon24 = 5.96046447753906250000e-08;
  const f = KF, q = KQ, fq = KFQ, iq = KIQ;
  const jk = 4;
  const jp = jk;
  const jx = nx - 1;
  let jv = ((e0 - 3) / 24) | 0;
  if (jv < 0) jv = 0;
  let q0 = e0 - 24 * (jv + 1);
  let i, j, k, fw, z, n, ih, carry;
  j = jv - jx;
  const m = jx + jk;
  for (i = 0; i <= m; i++, j++) f[i] = j < 0 ? 0 : TWO_OVER_PI[j];
  for (i = 0; i <= jk; i++) {
    for (j = 0, fw = 0.0; j <= jx; j++) fw += x[j] * f[jx + i - j];
    q[i] = fw;
  }
  let jz = jk;
  for (;;) {
    for (i = 0, j = jz, z = q[jz]; j > 0; i++, j--) {
      fw = (twon24 * z) | 0;
      iq[i] = (z - two24 * fw) | 0;
      z = q[j - 1] + fw;
    }
    z = scalbn(z, q0);
    z -= 8.0 * floor(z * 0.125);
    n = z | 0;
    z -= n;
    ih = 0;
    if (q0 > 0) {
      i = iq[jz - 1] >> (24 - q0);
      n += i;
      iq[jz - 1] -= i << (24 - q0);
      ih = iq[jz - 1] >> (23 - q0);
    } else if (q0 === 0) {
      ih = iq[jz - 1] >> 23;
    } else if (z >= 0.5) {
      ih = 2;
    }
    if (ih > 0) {
      n += 1;
      carry = 0;
      for (i = 0; i < jz; i++) {
        j = iq[i];
        if (carry === 0) {
          if (j !== 0) {
            carry = 1;
            iq[i] = 0x1000000 - j;
          }
        } else {
          iq[i] = 0xFFFFFF - j;
        }
      }
      if (q0 > 0) {
        if (q0 === 1) iq[jz - 1] &= 0x7FFFFF;
        else if (q0 === 2) iq[jz - 1] &= 0x3FFFFF;
      }
      if (ih === 2) {
        z = 1.0 - z;
        if (carry !== 0) z -= scalbn(1.0, q0);
      }
    }
    if (z === 0) {
      j = 0;
      for (i = jz - 1; i >= jk; i--) j |= iq[i];
      if (j === 0) {
        for (k = 1; jk >= k && iq[jk - k] === 0; k++) { /* count */ }
        for (i = jz + 1; i <= jz + k; i++) {
          f[jx + i] = TWO_OVER_PI[jv + i];
          for (j = 0, fw = 0.0; j <= jx; j++) fw += x[j] * f[jx + i - j];
          q[i] = fw;
        }
        jz += k;
        continue; // recompute
      }
    }
    break;
  }
  if (z === 0.0) {
    jz -= 1;
    q0 -= 24;
    while (iq[jz] === 0) {
      jz--;
      q0 -= 24;
    }
  } else {
    z = scalbn(z, -q0);
    if (z >= two24) {
      fw = (twon24 * z) | 0;
      iq[jz] = (z - two24 * fw) | 0;
      jz += 1;
      q0 += 24;
      iq[jz] = fw;
    } else {
      iq[jz] = z | 0;
    }
  }
  fw = scalbn(1.0, q0);
  for (i = jz; i >= 0; i--) {
    q[i] = fw * iq[i];
    fw *= twon24;
  }
  for (i = jz; i >= 0; i--) {
    for (fw = 0.0, k = 0; k <= jp && k <= jz - i; k++) fw += PIO2[k] * q[i + k];
    fq[jz - i] = fw;
  }
  fw = 0.0;
  for (i = jz; i >= 0; i--) fw += fq[i];
  y[0] = ih === 0 ? fw : -fw;
  fw = fq[0] - fw;
  for (i = 1; i <= jz; i++) fw += fq[i];
  y[1] = ih === 0 ? fw : -fw;
  return n & 7;
}

// __ieee754_rem_pio2: x - n*pi/2 in Y[0] + Y[1]; returns n.
function remPio2(x) {
  const half = 5.00000000000000000000e-01;
  const two24 = 1.67772160000000000000e+07;
  const invpio2 = 6.36619772367581382433e-01;
  const pio2_1 = 1.57079632673412561417e+00;
  const pio2_1t = 6.07710050650619224932e-11;
  const pio2_2 = 6.07710050630396597660e-11;
  const pio2_2t = 2.02226624879595063154e-21;
  const pio2_3 = 2.02226624871116645580e-21;
  const pio2_3t = 8.47842766036889956997e-32;
  const y = Y;
  let z = 0, w, t, r, fn, i, j, n;
  const hx = hi(x);
  const ix = hx & 0x7FFFFFFF;
  if (ix <= 0x3FE921FB) {
    y[0] = x;
    y[1] = 0;
    return 0;
  }
  if (ix < 0x4002D97C) {
    if (hx > 0) {
      z = x - pio2_1;
      if (ix !== 0x3FF921FB) {
        y[0] = z - pio2_1t;
        y[1] = (z - y[0]) - pio2_1t;
      } else {
        z -= pio2_2;
        y[0] = z - pio2_2t;
        y[1] = (z - y[0]) - pio2_2t;
      }
      return 1;
    }
    z = x + pio2_1;
    if (ix !== 0x3FF921FB) {
      y[0] = z + pio2_1t;
      y[1] = (z - y[0]) + pio2_1t;
    } else {
      z += pio2_2;
      y[0] = z + pio2_2t;
      y[1] = (z - y[0]) + pio2_2t;
    }
    return -1;
  }
  if (ix <= 0x413921FB) {
    t = fabs(x);
    n = (t * invpio2 + half) | 0;
    fn = n;
    r = t - fn * pio2_1;
    w = fn * pio2_1t;
    if (n < 32 && ix !== NPIO2_HW[n - 1]) {
      y[0] = r - w;
    } else {
      j = ix >> 20;
      y[0] = r - w;
      i = j - ((hi(y[0]) >> 20) & 0x7FF);
      if (i > 16) {
        t = r;
        w = fn * pio2_2;
        r = t - w;
        w = fn * pio2_2t - ((t - r) - w);
        y[0] = r - w;
        i = j - ((hi(y[0]) >> 20) & 0x7FF);
        if (i > 49) {
          t = r;
          w = fn * pio2_3;
          r = t - w;
          w = fn * pio2_3t - ((t - r) - w);
          y[0] = r - w;
        }
      }
    }
    y[1] = (r - y[0]) - w;
    if (hx < 0) {
      y[0] = -y[0];
      y[1] = -y[1];
      return -n;
    }
    return n;
  }
  if (ix >= 0x7FF00000) {
    y[0] = y[1] = x - x;
    return 0;
  }
  z = setLow(z, lo(x));
  const e0 = (ix >> 20) - 1046;
  z = setHigh(z, ix - (e0 << 20));
  const tx = TX;
  for (i = 0; i < 2; i++) {
    tx[i] = z | 0;
    z = (z - tx[i]) * two24;
  }
  tx[2] = z;
  let nx = 3;
  while (tx[nx - 1] === 0) nx--;
  n = kernelRemPio2(tx, y, e0, nx);
  if (hx < 0) {
    y[0] = -y[0];
    y[1] = -y[1];
    return -n;
  }
  return n;
}

function kernelCos(x, y) {
  const C1 = 4.16666666666666019037e-02;
  const C2 = -1.38888888888741095749e-03;
  const C3 = 2.48015872894767294178e-05;
  const C4 = -2.75573143513906633035e-07;
  const C5 = 2.08757232129817482790e-09;
  const C6 = -1.13596475577881948265e-11;
  const ix = hi(x) & 0x7FFFFFFF;
  if (ix < 0x3E400000) {
    if ((x | 0) === 0) return 1.0;
  }
  const z = x * x;
  const r = z * (C1 + z * (C2 + z * (C3 + z * (C4 + z * (C5 + z * C6)))));
  if (ix < 0x3FD33333) return 1.0 - (0.5 * z - (z * r - x * y));
  const qx = ix > 0x3FE90000 ? 0.28125 : words(ix - 0x00200000, 0);
  const iz = 0.5 * z - qx;
  const a = 1.0 - qx;
  return a - (iz - (z * r - x * y));
}

function kernelSin(x, y, iy) {
  const half = 5.00000000000000000000e-01;
  const S1 = -1.66666666666666324348e-01;
  const S2 = 8.33333333332248946124e-03;
  const S3 = -1.98412698298579493134e-04;
  const S4 = 2.75573137070700676789e-06;
  const S5 = -2.50507602534068634195e-08;
  const S6 = 1.58969099521155010221e-10;
  const ix = hi(x) & 0x7FFFFFFF;
  if (ix < 0x3E400000) {
    if ((x | 0) === 0) return x;
  }
  const z = x * x;
  const v = z * x;
  const r = S2 + z * (S3 + z * (S4 + z * (S5 + z * S6)));
  if (iy === 0) return x + v * (S1 + z * r);
  return x - ((z * (half * y - v * r) - y) - v * S1);
}

const T = new Float64Array([
  3.33333333333334091986e-01, 1.33333333333201242699e-01,
  5.39682539762260521377e-02, 2.18694882948595424599e-02,
  8.86323982359930005737e-03, 3.59207910759131235356e-03,
  1.45620945432529025516e-03, 5.88041240820264096874e-04,
  2.46463134818469906812e-04, 7.81794442939557092300e-05,
  7.14072491382608190305e-05, -1.85586374855275456654e-05,
  2.59073051863633712884e-05,
]);

function kernelTan(x, y, iy) {
  const one = 1.0;
  const pio4 = 7.85398163397448278999e-01;
  const pio4lo = 3.06161699786838301793e-17;
  let z, r, v, w, s;
  const hx = hi(x);
  const ix = hx & 0x7FFFFFFF;
  if (ix < 0x3E300000) {
    if ((x | 0) === 0) {
      const low = lo(x);
      if ((ix | low | (iy + 1)) === 0) return one / fabs(x);
      if (iy === 1) return x;
      z = w = x + y;
      z = setLow(z, 0);
      v = y - (z - x);
      let a, t;
      t = a = -one / w;
      t = setLow(t, 0);
      s = one + t * z;
      return t + a * (s + t * v);
    }
  }
  if (ix >= 0x3FE59428) {
    if (hx < 0) {
      x = -x;
      y = -y;
    }
    z = pio4 - x;
    w = pio4lo - y;
    x = z + w;
    y = 0.0;
  }
  z = x * x;
  w = z * z;
  r = T[1] + w * (T[3] + w * (T[5] + w * (T[7] + w * (T[9] + w * T[11]))));
  v = z * (T[2] + w * (T[4] + w * (T[6] + w * (T[8] + w * (T[10] + w * T[12])))));
  s = z * x;
  r = y + z * (s * (r + v) + y);
  r += T[0] * s;
  w = x + r;
  if (ix >= 0x3FE59428) {
    v = iy;
    return (1 - ((hx >> 30) & 2)) * (v - 2.0 * (x - (w * w / (w + v) - r)));
  }
  if (iy === 1) return w;
  z = w;
  z = setLow(z, 0);
  v = r - (z - x);
  let a, t;
  t = a = -1.0 / w;
  t = setLow(t, 0);
  s = 1.0 + t * z;
  return t + a * (s + t * v);
}

export function acos(x) {
  const one = 1.0;
  const pi = 3.14159265358979311600e+00;
  const pio2_hi = 1.57079632679489655800e+00;
  const pio2_lo = 6.12323399573676603587e-17;
  const pS0 = 1.66666666666666657415e-01;
  const pS1 = -3.25565818622400915405e-01;
  const pS2 = 2.01212532134862925881e-01;
  const pS3 = -4.00555345006794114027e-02;
  const pS4 = 7.91534994289814532176e-04;
  const pS5 = 3.47933107596021167570e-05;
  const qS1 = -2.40339491173441421878e+00;
  const qS2 = 2.02094576023350569471e+00;
  const qS3 = -6.88283971605453293030e-01;
  const qS4 = 7.70381505559019352791e-02;
  let z, p, q, r, w, s, c, df;
  const hx = hi(x);
  const ix = hx & 0x7FFFFFFF;
  if (ix >= 0x3FF00000) {
    const lx = lo(x);
    if (((ix - 0x3FF00000) | lx) === 0) {
      if (hx > 0) return 0.0;
      return pi + 2.0 * pio2_lo;
    }
    return NaN;
  }
  if (ix < 0x3FE00000) {
    if (ix <= 0x3C600000) return pio2_hi + pio2_lo;
    z = x * x;
    p = z * (pS0 + z * (pS1 + z * (pS2 + z * (pS3 + z * (pS4 + z * pS5)))));
    q = one + z * (qS1 + z * (qS2 + z * (qS3 + z * qS4)));
    r = p / q;
    return pio2_hi - (x - (pio2_lo - x * r));
  } else if (hx < 0) {
    z = (one + x) * 0.5;
    p = z * (pS0 + z * (pS1 + z * (pS2 + z * (pS3 + z * (pS4 + z * pS5)))));
    q = one + z * (qS1 + z * (qS2 + z * (qS3 + z * qS4)));
    s = sqrt(z);
    r = p / q;
    w = r * s - pio2_lo;
    return pi - 2.0 * (s + w);
  }
  z = (one - x) * 0.5;
  s = sqrt(z);
  df = s;
  df = setLow(df, 0);
  c = (z - df * df) / (s + df);
  p = z * (pS0 + z * (pS1 + z * (pS2 + z * (pS3 + z * (pS4 + z * pS5)))));
  q = one + z * (qS1 + z * (qS2 + z * (qS3 + z * qS4)));
  r = p / q;
  w = r * s + c;
  return 2.0 * (df + w);
}

export function acosh(x) {
  const one = 1.0;
  const ln2 = 6.93147180559945286227e-01;
  let t;
  const hx = hi(x);
  const lx = lo(x);
  if (hx < 0x3FF00000) return NaN;
  if (hx >= 0x41B00000) {
    if (hx >= 0x7FF00000) return x + x;
    return log(x) + ln2;
  }
  if (((hx - 0x3FF00000) | lx) === 0) return 0.0;
  if (hx > 0x40000000) {
    t = x * x;
    return log(2.0 * x - one / (x + sqrt(t - one)));
  }
  t = x - one;
  return log1p(t + sqrt(2.0 * t + t * t));
}

export function asin(x) {
  const one = 1.0;
  const huge = 1.000e+300;
  const pio2_hi = 1.57079632679489655800e+00;
  const pio2_lo = 6.12323399573676603587e-17;
  const pio4_hi = 7.85398163397448278999e-01;
  const pS0 = 1.66666666666666657415e-01;
  const pS1 = -3.25565818622400915405e-01;
  const pS2 = 2.01212532134862925881e-01;
  const pS3 = -4.00555345006794114027e-02;
  const pS4 = 7.91534994289814532176e-04;
  const pS5 = 3.47933107596021167570e-05;
  const qS1 = -2.40339491173441421878e+00;
  const qS2 = 2.02094576023350569471e+00;
  const qS3 = -6.88283971605453293030e-01;
  const qS4 = 7.70381505559019352791e-02;
  let t = 0, w, p, q, c, r, s;
  const hx = hi(x);
  const ix = hx & 0x7FFFFFFF;
  if (ix >= 0x3FF00000) {
    const lx = lo(x);
    if (((ix - 0x3FF00000) | lx) === 0) return x * pio2_hi + x * pio2_lo;
    return NaN;
  } else if (ix < 0x3FE00000) {
    if (ix < 0x3E400000) {
      if (huge + x > one) return x;
    } else {
      t = x * x;
    }
    p = t * (pS0 + t * (pS1 + t * (pS2 + t * (pS3 + t * (pS4 + t * pS5)))));
    q = one + t * (qS1 + t * (qS2 + t * (qS3 + t * qS4)));
    w = p / q;
    return x + x * w;
  }
  w = one - fabs(x);
  t = w * 0.5;
  p = t * (pS0 + t * (pS1 + t * (pS2 + t * (pS3 + t * (pS4 + t * pS5)))));
  q = one + t * (qS1 + t * (qS2 + t * (qS3 + t * qS4)));
  s = sqrt(t);
  if (ix >= 0x3FEF3333) {
    w = p / q;
    t = pio2_hi - (2.0 * (s + s * w) - pio2_lo);
  } else {
    w = s;
    w = setLow(w, 0);
    c = (t - w * w) / (s + w);
    r = p / q;
    p = 2.0 * s * r - (pio2_lo - 2.0 * c);
    q = pio4_hi - 2.0 * w;
    t = pio4_hi - (p - q);
  }
  return hx > 0 ? t : -t;
}

export function asinh(x) {
  const one = 1.0;
  const ln2 = 6.93147180559945286227e-01;
  const huge = 1.00000000000000000000e+300;
  let t, w;
  const hx = hi(x);
  const ix = hx & 0x7FFFFFFF;
  if (ix >= 0x7FF00000) return x + x;
  if (ix < 0x3E300000) {
    if (huge + x > one) return x;
  }
  if (ix > 0x41B00000) {
    w = log(fabs(x)) + ln2;
  } else if (ix > 0x40000000) {
    t = fabs(x);
    w = log(2.0 * t + one / (sqrt(x * x + one) + t));
  } else {
    t = x * x;
    w = log1p(fabs(x) + t / (one + sqrt(one + t)));
  }
  return hx > 0 ? w : -w;
}

const ATANHI = new Float64Array([
  4.63647609000806093515e-01, 7.85398163397448278999e-01,
  9.82793723247329054082e-01, 1.57079632679489655800e+00,
]);
const ATANLO = new Float64Array([
  2.26987774529616870924e-17, 3.06161699786838301793e-17,
  1.39033110312309984516e-17, 6.12323399573676603587e-17,
]);
const AT = new Float64Array([
  3.33333333333329318027e-01, -1.99999999998764832476e-01,
  1.42857142725034663711e-01, -1.11111104054623557880e-01,
  9.09088713343650656196e-02, -7.69187620504482999495e-02,
  6.66107313738753120669e-02, -5.83357013379057348645e-02,
  4.97687799461593236017e-02, -3.65315727442169155270e-02,
  1.62858201153657823623e-02,
]);

export function atan(x) {
  const one = 1.0;
  const huge = 1.0e300;
  let w, s1, s2, z, id;
  const hx = hi(x);
  const ix = hx & 0x7FFFFFFF;
  if (ix >= 0x44100000) {
    const low = lo(x);
    if (ix > 0x7FF00000 || (ix === 0x7FF00000 && low !== 0)) return x + x;
    if (hx > 0) return ATANHI[3] + ATANLO[3];
    return -ATANHI[3] - ATANLO[3];
  }
  if (ix < 0x3FDC0000) {
    if (ix < 0x3E400000) {
      if (huge + x > one) return x;
    }
    id = -1;
  } else {
    x = fabs(x);
    if (ix < 0x3FF30000) {
      if (ix < 0x3FE60000) {
        id = 0;
        x = (2.0 * x - one) / (2.0 + x);
      } else {
        id = 1;
        x = (x - one) / (x + one);
      }
    } else if (ix < 0x40038000) {
      id = 2;
      x = (x - 1.5) / (one + 1.5 * x);
    } else {
      id = 3;
      x = -1.0 / x;
    }
  }
  z = x * x;
  w = z * z;
  s1 = z * (AT[0] + w * (AT[2] + w * (AT[4] + w * (AT[6] + w * (AT[8] + w * AT[10])))));
  s2 = w * (AT[1] + w * (AT[3] + w * (AT[5] + w * (AT[7] + w * AT[9]))));
  if (id < 0) return x - x * (s1 + s2);
  z = ATANHI[id] - ((x * (s1 + s2) - ATANLO[id]) - x);
  return hx < 0 ? -z : z;
}

export function atan2(y, x) {
  const tiny = 1.0e-300;
  const zero = 0.0;
  const pi_o_4 = 7.8539816339744827900E-01;
  const pi_o_2 = 1.5707963267948965580E+00;
  const pi = 3.1415926535897931160E+00;
  const pi_lo = 1.2246467991473531772E-16;
  let z, k, m;
  const hx = hi(x);
  const lx = lo(x);
  const ix = hx & 0x7FFFFFFF;
  const hy = hi(y);
  const ly = lo(y);
  const iy = hy & 0x7FFFFFFF;
  if ((ix | ((lx | -lx) >>> 31)) > 0x7FF00000 || (iy | ((ly | -ly) >>> 31)) > 0x7FF00000) {
    return x + y;
  }
  if (((hx - 0x3FF00000) | lx) === 0) return atan(y);
  m = ((hy >> 31) & 1) | ((hx >> 30) & 2);
  if ((iy | ly) === 0) {
    switch (m) {
      case 0:
      case 1:
        return y;
      case 2:
        return pi + tiny;
      case 3:
        return -pi - tiny;
    }
  }
  if ((ix | lx) === 0) return hy < 0 ? -pi_o_2 - tiny : pi_o_2 + tiny;
  if (ix === 0x7FF00000) {
    if (iy === 0x7FF00000) {
      switch (m) {
        case 0: return pi_o_4 + tiny;
        case 1: return -pi_o_4 - tiny;
        case 2: return 3.0 * pi_o_4 + tiny;
        case 3: return -3.0 * pi_o_4 - tiny;
      }
    } else {
      switch (m) {
        case 0: return zero;
        case 1: return -zero;
        case 2: return pi + tiny;
        case 3: return -pi - tiny;
      }
    }
  }
  if (iy === 0x7FF00000) return hy < 0 ? -pi_o_2 - tiny : pi_o_2 + tiny;
  k = (iy - ix) >> 20;
  if (k > 60) {
    z = pi_o_2 + 0.5 * pi_lo;
    m &= 1;
  } else if (hx < 0 && k < -60) {
    z = 0.0;
  } else {
    z = atan(fabs(y / x));
  }
  switch (m) {
    case 0: return z;
    case 1: return -z;
    case 2: return pi - (z - pi_lo);
    default: return (z - pi_lo) - pi;
  }
}

export function cos(x) {
  const ix = hi(x) & 0x7FFFFFFF;
  if (ix <= 0x3FE921FB) return kernelCos(x, 0.0);
  if (ix >= 0x7FF00000) return x - x;
  const n = remPio2(x);
  switch (n & 3) {
    case 0: return kernelCos(Y[0], Y[1]);
    case 1: return -kernelSin(Y[0], Y[1], 1);
    case 2: return -kernelCos(Y[0], Y[1]);
    default: return kernelSin(Y[0], Y[1], 1);
  }
}

export function sin(x) {
  const ix = hi(x) & 0x7FFFFFFF;
  if (ix <= 0x3FE921FB) return kernelSin(x, 0.0, 0);
  if (ix >= 0x7FF00000) return x - x;
  const n = remPio2(x);
  switch (n & 3) {
    case 0: return kernelSin(Y[0], Y[1], 1);
    case 1: return kernelCos(Y[0], Y[1]);
    case 2: return -kernelSin(Y[0], Y[1], 1);
    default: return -kernelCos(Y[0], Y[1]);
  }
}

export function tan(x) {
  const ix = hi(x) & 0x7FFFFFFF;
  if (ix <= 0x3FE921FB) return kernelTan(x, 0.0, 1);
  if (ix >= 0x7FF00000) return x - x;
  const n = remPio2(x);
  return kernelTan(Y[0], Y[1], 1 - ((n & 1) << 1));
}

export function exp(x) {
  const one = 1.0;
  const o_threshold = 7.09782712893383973096e+02;
  const u_threshold = -7.45133219101941108420e+02;
  const ln2HI0 = 6.93147180369123816490e-01;
  const ln2LO0 = 1.90821492927058770002e-10;
  const invln2 = 1.44269504088896338700e+00;
  const P1 = 1.66666666666666019037e-01;
  const P2 = -2.77777777770155933842e-03;
  const P3 = 6.61375632143793436117e-05;
  const P4 = -1.65339022054652515390e-06;
  const P5 = 4.13813679705723846039e-08;
  const E = 2.718281828459045;
  const huge = 1.0e+300;
  const twom1000 = 9.33263618503218878990e-302;
  const two1023 = 8.988465674311579539e307;
  let y, hi_ = 0.0, lo_ = 0.0, c, t, twopk;
  let k = 0;
  let hx = hi(x) >>> 0;
  const xsb = (hx >>> 31) & 1;
  hx &= 0x7FFFFFFF;
  if (hx >= 0x40862E42) {
    if (hx >= 0x7FF00000) {
      const lx = lo(x);
      if (((hx & 0xFFFFF) | lx) !== 0) return x + x;
      return xsb === 0 ? x : 0.0;
    }
    if (x > o_threshold) return huge * huge;
    if (x < u_threshold) return twom1000 * twom1000;
  }
  if (hx > 0x3FD62E42) {
    if (hx < 0x3FF0A2B2) {
      if (x === 1.0) return E;
      hi_ = x - (xsb === 0 ? ln2HI0 : -ln2HI0);
      lo_ = xsb === 0 ? ln2LO0 : -ln2LO0;
      k = 1 - xsb - xsb;
    } else {
      k = (invln2 * x + (xsb === 0 ? 0.5 : -0.5)) | 0;
      t = k;
      hi_ = x - t * ln2HI0;
      lo_ = t * ln2LO0;
    }
    x = hi_ - lo_;
  } else if (hx < 0x3E300000) {
    if (huge + x > one) return one + x;
  } else {
    k = 0;
  }
  t = x * x;
  if (k >= -1021) {
    twopk = words(0x3FF00000 + (k << 20), 0);
  } else {
    twopk = words(0x3FF00000 + ((k + 1000) << 20), 0);
  }
  c = x - t * (P1 + t * (P2 + t * (P3 + t * (P4 + t * P5))));
  if (k === 0) return one - ((x * c) / (c - 2.0) - x);
  y = one - ((lo_ - (x * c) / (2.0 - c)) - hi_);
  if (k >= -1021) {
    if (k === 1024) return y * 2.0 * two1023;
    return y * twopk;
  }
  return y * twopk * twom1000;
}

export function atanh(x) {
  const one = 1.0;
  const huge = 1e300;
  const zero = 0.0;
  let t;
  const hx = hi(x);
  const lx = lo(x);
  const ix = hx & 0x7FFFFFFF;
  if ((ix | ((lx | -lx) >>> 31)) > 0x3FF00000) return NaN;
  if (ix === 0x3FF00000) return x > 0 ? Infinity : -Infinity;
  if (ix < 0x3E300000 && (huge + x) > zero) return x;
  x = setHigh(x, ix);
  if (ix < 0x3FE00000) {
    t = x + x;
    t = 0.5 * log1p(t + t * x / (one - x));
  } else {
    t = 0.5 * log1p((x + x) / (one - x));
  }
  return hx >= 0 ? t : -t;
}

export function log(x) {
  const ln2_hi = 6.93147180369123816490e-01;
  const ln2_lo = 1.90821492927058770002e-10;
  const two54 = 1.80143985094819840000e+16;
  const Lg1 = 6.666666666666735130e-01;
  const Lg2 = 3.999999999940941908e-01;
  const Lg3 = 2.857142874366239149e-01;
  const Lg4 = 2.222219843214978396e-01;
  const Lg5 = 1.818357216161805012e-01;
  const Lg6 = 1.531383769920937332e-01;
  const Lg7 = 1.479819860511658591e-01;
  const zero = 0.0;
  let hfsq, f, s, z, R, w, t1, t2, dk, i, j;
  let hx = hi(x);
  const lx = lo(x);
  let k = 0;
  if (hx < 0x00100000) {
    if (((hx & 0x7FFFFFFF) | lx) === 0) return -Infinity;
    if (hx < 0) return NaN;
    k -= 54;
    x *= two54;
    hx = hi(x);
  }
  if (hx >= 0x7FF00000) return x + x;
  k += (hx >> 20) - 1023;
  hx &= 0x000FFFFF;
  i = (hx + 0x95F64) & 0x100000;
  x = setHigh(x, hx | (i ^ 0x3FF00000));
  k += i >> 20;
  f = x - 1.0;
  if ((0x000FFFFF & (2 + hx)) < 3) {
    if (f === zero) {
      if (k === 0) return zero;
      dk = k;
      return dk * ln2_hi + dk * ln2_lo;
    }
    R = f * f * (0.5 - 0.33333333333333333 * f);
    if (k === 0) return f - R;
    dk = k;
    return dk * ln2_hi - ((R - dk * ln2_lo) - f);
  }
  s = f / (2.0 + f);
  dk = k;
  z = s * s;
  i = hx - 0x6147A;
  w = z * z;
  j = 0x6B851 - hx;
  t1 = w * (Lg2 + w * (Lg4 + w * Lg6));
  t2 = z * (Lg1 + w * (Lg3 + w * (Lg5 + w * Lg7)));
  i |= j;
  R = t2 + t1;
  if (i > 0) {
    hfsq = 0.5 * f * f;
    if (k === 0) return f - (hfsq - s * (hfsq + R));
    return dk * ln2_hi - ((hfsq - (s * (hfsq + R) + dk * ln2_lo)) - f);
  }
  if (k === 0) return f - s * (f - R);
  return dk * ln2_hi - ((s * (f - R) - dk * ln2_lo) - f);
}

export function log1p(x) {
  const ln2_hi = 6.93147180369123816490e-01;
  const ln2_lo = 1.90821492927058770002e-10;
  const two54 = 1.80143985094819840000e+16;
  const Lp1 = 6.666666666666735130e-01;
  const Lp2 = 3.999999999940941908e-01;
  const Lp3 = 2.857142874366239149e-01;
  const Lp4 = 2.222219843214978396e-01;
  const Lp5 = 1.818357216161805012e-01;
  const Lp6 = 1.531383769920937332e-01;
  const Lp7 = 1.479819860511658591e-01;
  const zero = 0.0;
  let hfsq, f = 0, c = 0, s, z, R, u, hu = 0;
  const hx = hi(x);
  const ax = hx & 0x7FFFFFFF;
  let k = 1;
  if (hx < 0x3FDA827A) {
    if (ax >= 0x3FF00000) {
      if (x === -1.0) return -Infinity;
      return NaN;
    }
    if (ax < 0x3E200000) {
      if (two54 + x > zero && ax < 0x3C900000) return x;
      return x - x * x * 0.5;
    }
    if (hx > 0 || hx <= (0xBFD2BEC4 | 0)) {
      k = 0;
      f = x;
      hu = 1;
    }
  }
  if (hx >= 0x7FF00000) return x + x;
  if (k !== 0) {
    if (hx < 0x43400000) {
      u = 1.0 + x;
      hu = hi(u);
      k = (hu >> 20) - 1023;
      c = k > 0 ? 1.0 - (u - x) : x - (u - 1.0);
      c /= u;
    } else {
      u = x;
      hu = hi(u);
      k = (hu >> 20) - 1023;
      c = 0;
    }
    hu &= 0x000FFFFF;
    if (hu < 0x6A09E) {
      u = setHigh(u, hu | 0x3FF00000);
    } else {
      k += 1;
      u = setHigh(u, hu | 0x3FE00000);
      hu = (0x00100000 - hu) >> 2;
    }
    f = u - 1.0;
  }
  hfsq = 0.5 * f * f;
  if (hu === 0) {
    if (f === zero) {
      if (k === 0) return zero;
      c += k * ln2_lo;
      return k * ln2_hi + c;
    }
    R = hfsq * (1.0 - 0.66666666666666666 * f);
    if (k === 0) return f - R;
    return k * ln2_hi - ((R - (k * ln2_lo + c)) - f);
  }
  s = f / (2.0 + f);
  z = s * s;
  R = z * (Lp1 + z * (Lp2 + z * (Lp3 + z * (Lp4 + z * (Lp5 + z * (Lp6 + z * Lp7))))));
  if (k === 0) return f - (hfsq - s * (hfsq + R));
  return k * ln2_hi - ((hfsq - (s * (hfsq + R) + (k * ln2_lo + c))) - f);
}

function kLog1p(f) {
  const Lg1 = 6.666666666666735130e-01;
  const Lg2 = 3.999999999940941908e-01;
  const Lg3 = 2.857142874366239149e-01;
  const Lg4 = 2.222219843214978396e-01;
  const Lg5 = 1.818357216161805012e-01;
  const Lg6 = 1.531383769920937332e-01;
  const Lg7 = 1.479819860511658591e-01;
  const s = f / (2.0 + f);
  const z = s * s;
  const w = z * z;
  const t1 = w * (Lg2 + w * (Lg4 + w * Lg6));
  const t2 = z * (Lg1 + w * (Lg3 + w * (Lg5 + w * Lg7)));
  const R = t2 + t1;
  const hfsq = 0.5 * f * f;
  return s * (hfsq + R);
}

export function log2(x) {
  const two54 = 1.80143985094819840000e+16;
  const ivln2hi = 1.44269504072144627571e+00;
  const ivln2lo = 1.67517131648865118353e-10;
  let f, hfsq, hi_, lo_, r, val_hi, val_lo, w, y, i;
  let hx = hi(x);
  const lx = lo(x);
  let k = 0;
  if (hx < 0x00100000) {
    if (((hx & 0x7FFFFFFF) | lx) === 0) return -Infinity;
    if (hx < 0) return NaN;
    k -= 54;
    x *= two54;
    hx = hi(x);
  }
  if (hx >= 0x7FF00000) return x + x;
  if (hx === 0x3FF00000 && lx === 0) return 0.0;
  k += (hx >> 20) - 1023;
  hx &= 0x000FFFFF;
  i = (hx + 0x95F64) & 0x100000;
  x = setHigh(x, hx | (i ^ 0x3FF00000));
  k += i >> 20;
  y = k;
  f = x - 1.0;
  hfsq = 0.5 * f * f;
  r = kLog1p(f);
  hi_ = f - hfsq;
  hi_ = setLow(hi_, 0);
  lo_ = (f - hi_) - hfsq + r;
  val_hi = hi_ * ivln2hi;
  val_lo = (lo_ + hi_) * ivln2lo + lo_ * ivln2hi;
  w = y + val_hi;
  val_lo += (y - w) + val_hi;
  val_hi = w;
  return val_lo + val_hi;
}

export function log10(x) {
  const two54 = 1.80143985094819840000e+16;
  const ivln10 = 4.34294481903251816668e-01;
  const log10_2hi = 3.01029995663611771306e-01;
  const log10_2lo = 3.69423907715893078616e-13;
  let hx = hi(x);
  let lx = lo(x);
  let k = 0;
  if (hx < 0x00100000) {
    if (((hx & 0x7FFFFFFF) | lx) === 0) return -Infinity;
    if (hx < 0) return NaN;
    k -= 54;
    x *= two54;
    hx = hi(x);
    lx = lo(x);
  }
  if (hx >= 0x7FF00000) return x + x;
  if (hx === 0x3FF00000 && lx === 0) return 0.0;
  k += (hx >> 20) - 1023;
  const i = (k & 0x80000000) >>> 31;
  hx = (hx & 0x000FFFFF) | ((0x3FF - i) << 20);
  const y = k + i;
  x = words(hx, lx);
  const z = y * log10_2lo + ivln10 * log(x);
  return z + y * log10_2hi;
}

export function expm1(x) {
  const one = 1.0;
  const tiny = 1.0e-300;
  const o_threshold = 7.09782712893383973096e+02;
  const ln2_hi = 6.93147180369123816490e-01;
  const ln2_lo = 1.90821492927058770002e-10;
  const invln2 = 1.44269504088896338700e+00;
  const Q1 = -3.33333333333331316428e-02;
  const Q2 = 1.58730158725481460165e-03;
  const Q3 = -7.93650757867487942473e-05;
  const Q4 = 4.00821782732936239552e-06;
  const Q5 = -2.01099218183624371326e-07;
  const huge = 1.0e+300;
  let y, hi_, lo_, c = 0, t, e, hxs, hfx, r1, twopk, k;
  let hx = hi(x) >>> 0;
  const xsb = hx & 0x80000000; // 0 or -2^31 (nonzero)
  hx &= 0x7FFFFFFF;
  if (hx >= 0x4043687A) {
    if (hx >= 0x40862E42) {
      if (hx >= 0x7FF00000) {
        const low = lo(x);
        if (((hx & 0xFFFFF) | low) !== 0) return x + x;
        return xsb === 0 ? x : -1.0;
      }
      if (x > o_threshold) return huge * huge;
    }
    if (xsb !== 0) {
      if (x + tiny < 0.0) return tiny - one;
    }
  }
  if (hx > 0x3FD62E42) {
    if (hx < 0x3FF0A2B2) {
      if (xsb === 0) {
        hi_ = x - ln2_hi;
        lo_ = ln2_lo;
        k = 1;
      } else {
        hi_ = x + ln2_hi;
        lo_ = -ln2_lo;
        k = -1;
      }
    } else {
      k = (invln2 * x + (xsb === 0 ? 0.5 : -0.5)) | 0;
      t = k;
      hi_ = x - t * ln2_hi;
      lo_ = t * ln2_lo;
    }
    x = hi_ - lo_;
    c = (hi_ - x) - lo_;
  } else if (hx < 0x3C900000) {
    t = huge + x;
    return x - (t - (huge + x));
  } else {
    k = 0;
  }
  hfx = 0.5 * x;
  hxs = x * hfx;
  r1 = one + hxs * (Q1 + hxs * (Q2 + hxs * (Q3 + hxs * (Q4 + hxs * Q5))));
  t = 3.0 - r1 * hfx;
  e = hxs * ((r1 - t) / (6.0 - x * t));
  if (k === 0) return x - (x * e - hxs);
  twopk = words(0x3FF00000 + (k << 20), 0);
  e = (x * (e - c) - c);
  e -= hxs;
  if (k === -1) return 0.5 * (x - e) - 0.5;
  if (k === 1) {
    if (x < -0.25) return -2.0 * (e - (x + 0.5));
    return one + 2.0 * (x - e);
  }
  if (k <= -2 || k > 56) {
    y = one - (e - x);
    if (k === 1024) y = y * 2.0 * 8.98846567431158e+307;
    else y = y * twopk;
    return y - one;
  }
  t = one;
  if (k < 20) {
    t = setHigh(t, 0x3FF00000 - (0x200000 >> k));
    y = t - (e - x);
    y = y * twopk;
  } else {
    t = setHigh(t, (0x3FF - k) << 20);
    y = x - (e + t);
    y += one;
    y = y * twopk;
  }
  return y;
}

export function cbrt(x) {
  const B1 = 715094163;
  const B2 = 696219795;
  const P0 = 1.87595182427177009643;
  const P1 = -1.88497979543377169875;
  const P2 = 1.621429720105354466140;
  const P3 = -0.758397934778766047437;
  const P4 = 0.145996192886612446982;
  let r, s, t = 0.0, w;
  let hx = hi(x) >>> 0;
  const low = lo(x);
  const sign = (hx & 0x80000000) >>> 0;
  hx = (hx ^ sign) >>> 0;
  if (hx >= 0x7FF00000) return x + x;
  if (hx < 0x00100000) {
    if ((hx | low) === 0) return x;
    t = setHigh(t, 0x43500000);
    t *= x;
    const high = hi(t) >>> 0;
    t = words(sign | (((high & 0x7FFFFFFF) / 3) >>> 0) + B2, 0);
  } else {
    t = words(sign | ((hx / 3) >>> 0) + B1, 0);
  }
  r = (t * t) * (t / x);
  t = t * ((P0 + r * (P1 + r * P2)) + ((r * r) * r) * (P3 + r * P4));
  // bits = (bits + 0x80000000) & 0xFFFFFFFFC0000000
  let h = hi(t) >>> 0;
  let l = lo(t) + 0x80000000;
  if (l >= 4294967296) {
    l -= 4294967296;
    h = (h + 1) >>> 0;
  }
  t = words(h, (l & 0xC0000000) >>> 0);
  s = t * t;
  r = x / s;
  w = t + t;
  r = (r - t) / (w + r);
  t = t + t * r;
  return t;
}

export function cosh(x) {
  const KCOSH_OVERFLOW = 710.4758600739439;
  const one = 1.0;
  const half = 0.5;
  const huge = 1.0e+300;
  const ix = hi(x) & 0x7FFFFFFF;
  if (ix < 0x3FD62E43) {
    const t = expm1(fabs(x));
    const w = one + t;
    if (ix < 0x3C800000) return w;
    return one + (t * t) / (w + w);
  }
  if (ix < 0x40360000) {
    const t = exp(fabs(x));
    return half * t + half / t;
  }
  if (ix < 0x40862E42) return half * exp(fabs(x));
  if (fabs(x) <= KCOSH_OVERFLOW) {
    const w = exp(half * fabs(x));
    const t = half * w;
    return t * w;
  }
  if (ix >= 0x7FF00000) return x * x;
  return huge * huge;
}

export function sinh(x) {
  const KSINH_OVERFLOW = 710.4758600739439;
  const TWO_M28 = 3.725290298461914e-9;
  const LOG_MAXD = 709.7822265625;
  const shuge = 1.0e307;
  const h = x < 0 ? -0.5 : 0.5;
  const ax = fabs(x);
  if (ax < 22) {
    if (ax < TWO_M28) return x;
    const t = expm1(ax);
    if (ax < 1) return h * (2 * t - t * t / (t + 1));
    return h * (t + t / (t + 1));
  }
  if (ax < LOG_MAXD) return h * exp(ax);
  if (ax <= KSINH_OVERFLOW) {
    const w = exp(0.5 * ax);
    const t = h * w;
    return t * w;
  }
  return x * shuge;
}

export function tanh(x) {
  const tiny = 1.0e-300;
  const one = 1.0;
  const two = 2.0;
  const huge = 1.0e300;
  let t, z;
  const jx = hi(x);
  const ix = jx & 0x7FFFFFFF;
  if (ix >= 0x7FF00000) {
    if (jx >= 0) return one / x + one;
    return one / x - one;
  }
  if (ix < 0x40360000) {
    if (ix < 0x3E300000) {
      if (huge + x > one) return x;
    }
    if (ix >= 0x3FF00000) {
      t = expm1(two * fabs(x));
      z = one - two / (t + two);
    } else {
      t = expm1(-two * fabs(x));
      z = -t / (t + two);
    }
  } else {
    z = one - tiny;
  }
  return jx >= 0 ? z : -z;
}
