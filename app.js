(function () {
  'use strict';
  const C = window.Core;
  const $ = (id) => document.getElementById(id);
  const canvas = $('view');
  const gl = canvas.getContext('webgl2', { antialias: false });
  if (!gl) { $('status').textContent = 'הדפדפן לא תומך בתצוגת תלת-ממד (WebGL2).'; return; }

  // ---------- ציור ----------
  const VS = `#version 300 es
  void main() { vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`;

  const FS = `#version 300 es
  precision highp float;
  precision highp sampler3D;
  uniform vec2 res;
  uniform vec3 eye, fwd, right, up;
  uniform sampler2D frameA, frameB, ground;
  uniform sampler3D noise;
  uniform sampler2D relief;              // גובה קרקע במטרים (רק בגליל)
  uniform float blend, halfZ, top, hasGround, hasFrame, byHeight;
  uniform vec4 satRect;                  // החלון המוצג בתוך תמונת הלוויין
  uniform float hasRelief, meter, noiseScale, opacity;
  uniform sampler2D bldg, nearGround;    // גובה בניינים (מטרים כפול 2) וצילום חד של האזור הקרוב
  uniform vec4 nearRect;                 // האזור הקרוב בסצנה: x0, z0, רוחב, עומק
  uniform float hasNear, hasNearTex, cloudSteps;
  out vec4 outColor;

  uniform float fov, kmUnit, hazeA, hazeB;
  const vec3 SUN = normalize(vec3(-0.65, 0.62, 0.43));

  vec2 uvOf(vec3 p) { return vec2(p.x * 0.5 + 0.5, p.z / halfZ * 0.5 + 0.5); }

  const float SEA = 450.0;               // האפס של הסצנה נמצא 450 מ' מתחת לפני הים
  float seaY() { return hasRelief * SEA * meter; }
  vec2 nearUV(vec2 xz) { return (xz - nearRect.xy) / nearRect.zw; }
  bool inNear(vec2 u) { return hasNear > 0.5 && u.x >= 0.0 && u.y >= 0.0 && u.x <= 1.0 && u.y <= 1.0; }
  float groundY(vec2 xz) {
    if (hasRelief < 0.5) return 0.0;
    float b = 0.0;
    vec2 u = nearUV(xz);
    if (inNear(u)) b = texture(bldg, u).r * 127.5;           // מטרים
    return (texture(relief, uvOf(vec3(xz.x, 0.0, xz.y))).r + SEA + b) * meter;
  }

  // x = גובה צמרת (0..1), y = כיסוי
  vec2 cloudAt(vec2 uv) {
    uv = satRect.xy + uv * satRect.zw;
    vec2 s = mix(texture(frameA, uv).rg, texture(frameB, uv).rg, blend);
    return vec2(s.r / max(s.g, 0.001), s.g * hasFrame);
  }

  // cheap=true: בלי הפרטים הקטנים (לדגימות האור)
  float density(vec3 p, bool cheap) {
    // עיוות קל של המיקום, כדי ששולי הענן לא יעקבו אחרי ריבועי הלוויין
    vec3 q = p / noiseScale;
    vec2 warp = texture(noise, vec3(q.x * 3.7, 0.37, q.z * 3.7)).rb - 0.5;
    vec2 c = cloudAt(uvOf(p) + warp * (satRect.z < 0.5 ? 0.0017 : 0.014) / satRect.zw);
    if (c.y < 0.03) return 0.0;
    float h = (p.y - seaY()) / top;
    vec4 n = texture(noise, q * 6.0);
    float thick = min(c.x * 0.8, mix(0.025, 0.13, c.y));          // עובי משוער
    float hi = c.x + (n.g - 0.55) * 0.07;                         // צמרת גבשושית
    float lo = c.x - thick;
    float profile = smoothstep(lo - 0.008, lo + 0.018, h) * (1.0 - smoothstep(hi - 0.035, hi + 0.006, h));
    if (profile <= 0.0) return 0.0;
    float puff = n.g * 0.65 + n.r * 0.35;
    float d = c.y * profile - (1.0 - puff) * 0.62;
    if (!cheap && d > -0.1) {
      float fine = texture(noise, q * 19.0).g;
      d -= (1.0 - fine) * 0.22 * (1.0 - clamp(d * 2.0, 0.0, 1.0));
    }
    float edge = (1.0 - smoothstep(0.9, 1.0, abs(p.x))) * (1.0 - smoothstep(halfZ - 0.1, halfZ, abs(p.z)));
    return clamp(d * 2.6, 0.0, 1.0) * edge;
  }

  vec3 heightColor(float h) {
    float t = clamp(h, 0.0, 1.0) * 4.0;
    vec3 a = vec3(0.55, 0.2, 0.6), b = vec3(0.1, 0.35, 1.0), c = vec3(0.1, 0.85, 0.45), d = vec3(1.0, 0.8, 0.1), e = vec3(1.0, 0.25, 0.15);
    return t < 1.0 ? mix(a, b, t) : t < 2.0 ? mix(b, c, t - 1.0) : t < 3.0 ? mix(c, d, t - 2.0) : mix(d, e, t - 3.0);
  }

  void main() {
    vec2 q = (gl_FragCoord.xy * 2.0 - res) / res.y;
    vec3 rd = normalize(fwd + (q.x * right + q.y * up) * fov);
    vec3 col = mix(vec3(0.045, 0.08, 0.13), vec3(0.16, 0.27, 0.42), clamp(rd.y + 0.5, 0.0, 1.0));

    // קרקע
    float tGround = 1e5;
    bool wall = false;
    if (hasRelief < 0.5) {
      if (rd.y < -0.001) {
        float t = -eye.y / rd.y;
        vec3 p = eye + rd * t;
        if (abs(p.x) <= 1.0 && abs(p.z) <= halfZ) tGround = t;
      }
    } else {
      vec3 lo = vec3(-1.0, 0.0, -halfZ), hi = vec3(1.0, 2800.0 * meter, halfZ);
      vec3 a0 = (lo - eye) / rd, a1 = (hi - eye) / rd;
      vec3 mn = min(a0, a1), mx = max(a0, a1);
      float s0 = max(max(max(mn.x, mn.y), mn.z), 0.0), s1 = min(min(mx.x, mx.y), mx.z);
      float t = s0, prev = s0;
      float mPerUnit = kmUnit * 1000.0;
      vec3 entry = eye + rd * s0;
      if (s1 > s0 && entry.y < groundY(entry.xz) - 0.002) wall = true;   // דופן החתך בשולי המפה
      for (int i = 0; i < 900; i++) {
        if (wall) { tGround = s0; break; }
        if (t > s1) break;
        vec3 p = eye + rd * t;
        float gap = p.y - groundY(p.xz);
        if (gap < 0.0) {
          for (int k = 0; k < 8; k++) {                      // מדייקים את נקודת הפגיעה
            float m = (prev + t) * 0.5;
            vec3 pm = eye + rd * m;
            if (pm.y < groundY(pm.xz)) t = m; else prev = m;
          }
          tGround = t;
          break;
        }
        prev = t;
        // צעד קטן ליד העין (כדי לא לפספס בתים), גדל עם המרחק
        float stepMin = hasNear > 0.5 ? (2.0 + 0.006 * t * mPerUnit) / mPerUnit : 70.0 / mPerUnit;
        t += max(stepMin, gap * 0.35);
      }
    }
    if (tGround < 1e4) {
      vec3 p = eye + rd * tGround;
      vec2 uv = uvOf(p);
      // גודל פיקסל מסך על הקרקע, לבחירת רמת הפירוט של הצילום
      float pf = tGround * 2.0 * fov / res.y * 2.5;
      vec3 g = vec3(0.12, 0.2, 0.25);
      if (hasGround > 0.5) g = textureLod(ground, uv, max(0.0, log2(pf / (2.0 / float(textureSize(ground, 0).x))))).rgb;
      vec2 nu = nearUV(p.xz);
      bool near = inNear(nu);
      if (near && hasNearTex > 0.5) g = textureLod(nearGround, nu, max(0.0, log2(pf / (nearRect.z / float(textureSize(nearGround, 0).x))))).rgb;
      if (hasRelief > 0.5) {
        float e = near ? 3.0 / (kmUnit * 1000.0) : 0.004;
        vec3 nrm = normalize(vec3(groundY(p.xz - vec2(e, 0.0)) - groundY(p.xz + vec2(e, 0.0)), 2.0 * e,
                                  groundY(p.xz - vec2(0.0, e)) - groundY(p.xz + vec2(0.0, e))));
        float lit = max(dot(nrm, SUN), 0.0);
        // קירות בניינים: צבע אחיד (בלי למתוח את צבע הגג), גגות נשארים כמו בצילום
        float bm = near ? texture(bldg, nu).r * 127.5 : 0.0;
        if (bm > 0.0 && p.y / meter - (texture(relief, uvOf(p)).r + SEA) < bm - 0.8) g = vec3(0.78, 0.74, 0.68);
        g = pow(g, vec3(0.9)) * (0.55 + 0.75 * lit);
        g = mix(g, vec3(0.6, 0.7, 0.82), clamp((tGround * kmUnit - hazeA) * hazeB, 0.0, 0.8));   // אובך במרחק
      }
      vec3 s = p + SUN * (max(top * 0.35 + seaY() - p.y, 0.0) / SUN.y);
      float shade = cloudAt(uvOf(s)).y * opacity;
      col = g * (1.0 - 0.38 * shade);
      if (wall) col = vec3(0.2, 0.17, 0.14) * (0.6 + 0.4 * clamp(p.y / (900.0 * meter), 0.0, 1.0));
    } else if (hasRelief > 0.5) {
      col = mix(vec3(0.62, 0.72, 0.84), vec3(0.2, 0.36, 0.6), clamp(rd.y * 2.5 + 0.2, 0.0, 1.0));   // שמיים
    }

    // עננים: צעידה לאורך הקרן בתוך התיבה
    vec3 bmin = vec3(-1.0, 0.0, -halfZ), bmax = vec3(1.0, seaY() + top * 0.92, halfZ);
    vec3 inv = 1.0 / rd;
    vec3 t0 = (bmin - eye) * inv, t1 = (bmax - eye) * inv;
    vec3 tn = min(t0, t1), tf = max(t0, t1);
    float near = max(max(max(tn.x, tn.y), tn.z), 0.0);
    float far = min(min(min(tf.x, tf.y), tf.z), tGround);
    float lm = top / 0.31;               // קנה המידה של שכבת העננים
    if (far > near && opacity > 0.01) {
      const int STEPS = 220;
      float dt = max((far - near) / cloudSteps, 0.0035 * lm);
      float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
      float t = near + dt * jitter;
      vec3 acc = vec3(0.0);
      float alpha = 0.0;
      float phase = 1.0 + 0.35 * pow(max(dot(rd, SUN), 0.0), 4.0);
      for (int i = 0; i < STEPS; i++) {
        if (t > far || float(i) >= cloudSteps) break;
        vec3 p = eye + rd * t;
        float d = density(p, false);
        if (d > 0.002) {
          // כמה אור שמש מגיע לנקודה
          float shadow = density(p + SUN * 0.008 * lm, true) * 0.008 + density(p + SUN * 0.022 * lm, true) * 0.018
                       + density(p + SUN * 0.048 * lm, true) * 0.034 + density(p + SUN * 0.095 * lm, true) * 0.05;
          float sun = exp(-shadow * 48.0);
          float h = clamp((p.y - seaY()) / top * 1.8, 0.0, 1.0);
          vec3 sky = mix(vec3(0.36, 0.44, 0.58), vec3(0.62, 0.72, 0.86), h);
          vec3 c = sky * 0.74 + vec3(1.0, 0.94, 0.84) * sun * 0.62 * phase;
          if (byHeight > 0.5) c = heightColor(cloudAt(uvOf(p)).x) * (0.45 + 0.65 * sun);
          float a = (1.0 - exp(-d * dt * 85.0 / lm)) * opacity;
          acc += (1.0 - alpha) * a * c;
          alpha += (1.0 - alpha) * a;
          if (alpha > 0.98) break;
        }
        t += dt;
      }
      col = col * (1.0 - alpha) + acc;
    }
    outColor = vec4(col, 1.0);
  }`;

  function shader(type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  }
  const prog = gl.createProgram();
  gl.attachShader(prog, shader(gl.VERTEX_SHADER, VS));
  gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FS));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  gl.useProgram(prog);
  const U = {};
  for (const n of ['res', 'eye', 'fwd', 'right', 'up', 'frameA', 'frameB', 'ground', 'noise', 'blend', 'halfZ', 'top', 'hasGround', 'hasFrame', 'byHeight',
    'relief', 'satRect', 'hasRelief', 'meter', 'noiseScale', 'opacity', 'fov', 'kmUnit', 'hazeA', 'hazeB',
    'bldg', 'nearGround', 'nearRect', 'hasNear', 'hasNearTex', 'cloudSteps']) {
    U[n] = gl.getUniformLocation(prog, n);
  }
  gl.uniform1i(U.frameA, 0);
  gl.uniform1i(U.frameB, 1);
  gl.uniform1i(U.ground, 2);
  gl.uniform1i(U.noise, 3);
  gl.uniform1i(U.relief, 5);
  gl.uniform1i(U.bldg, 6);
  gl.uniform1i(U.nearGround, 7);

  function texture2d(internal, format, w, h, data) {
    const t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, gl.UNSIGNED_BYTE, data);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) {
      gl.texParameteri(gl.TEXTURE_2D, k, v);
    }
    return t;
  }
  const emptyTex = texture2d(gl.RG8, gl.RG, 1, 1, new Uint8Array(2));

  // ---------- מפות הקרקע (מצורפות, ראה build-map.js) ----------
  const grounds = {};
  // בארטיפקט המפות הן קבצים לצד הדף; בקובץ מקומי הן מוטמעות ב-map-data.js
  const SNAP = window.SNAPSHOT || null;
  const MAPS = SNAP && SNAP.maps ? SNAP.maps : window.MAP_DATA;
  function loadImage(key, src) {
    const img = new Image();
    if (/^https?:/.test(src)) img.crossOrigin = 'anonymous';   // תמונה מאתר חיצוני, כדי שאפשר יהיה לצייר אותה
    img.onload = () => {
      const t = gl.createTexture();
      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, img);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      grounds[key] = t;
      showStatus();
    };
    // נטפרי בודק תמונה חדשה ועונה בשגיאה בינתיים; מנסים שוב כל 20 שניות
    img.onerror = () => setTimeout(() => loadImage(key, src), 20000);
    img.src = src;
  }
  loadImage('region', MAPS.region);
  loadImage('galil', MAPS.galil.sat);

  // גבהי קרקע במטרים, תמונה אחת לכל אזור
  const reliefs = {}, heightData = {};
  function makeReliefTex(w, h, data) {
    const t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, w, h, 0, gl.RED, gl.FLOAT, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }
  const blankRelief = makeReliefTex(1, 1, new Float32Array(1));
  function decodeHeights(base64) {   // מטרים כמספרים של 16 ביט, מקודדים כטקסט
    return new Int16Array(Uint8Array.from(atob(base64.trim()), (ch) => ch.charCodeAt(0)).buffer);
  }
  function loadHeights(key, src) {
    const set = (text) => {
      const d = decodeHeights(text);
      heightData[key] = { d, w: src.w, h: src.h };
      reliefs[key] = makeReliefTex(src.w, src.h, Float32Array.from(d));
    };
    if (src.heightsUrl) fetch(src.heightsUrl).then((r) => r.text()).then(set).catch(() => {});
    else set(src.heights);
  }
  loadHeights('galil', MAPS.galil);

  // הנוף מהבניין בנוף הגליל: נטען רק כשמבקשים אותו (הצילום נמשך חי מ-Esri)
  const NOF = window.NOF_DATA || null;
  const BLD = window.BUILDINGS_DATA || null;
  let bldgTex = null;
  // מצייר את מיקומי הבניינים לתמונה: ערך האדום = גובה במטרים כפול 2
  function buildBuildings() {
    const N = 4096, c = document.createElement('canvas');
    c.width = N; c.height = N;
    const x = c.getContext('2d');
    x.fillStyle = '#000'; x.fillRect(0, 0, N, N);
    const n = BLD.near, k = 1e-5;
    const sx = N / (n.east - n.west), sy = N / (n.north - n.south);
    for (const [h, flat] of BLD.items) {
      x.fillStyle = `rgb(${Math.min(255, Math.round(h * 2))},0,0)`;
      x.beginPath();
      for (let i = 0; i < flat.length; i += 2) {
        const px = flat[i] * k * sx, py = N - flat[i + 1] * k * sy;
        if (i === 0) x.moveTo(px, py); else x.lineTo(px, py);
      }
      x.closePath(); x.fill();
    }
    bldgTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, bldgTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, c);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }
  let nofRequested = false;
  function ensureArea(key) {
    if (key !== 'nof' || nofRequested || !NOF) return;
    nofRequested = true;
    loadImage('nof', C.esriUrl(C.AREAS.nof.bbox, 2048, 2048));
    loadHeights('nof', NOF);
    if (BLD) {
      loadImage('nofNear', C.esriUrl(BLD.near, 3200, 3200));
      setTimeout(buildBuildings, 50);
    }
  }

  // רעש תלת-ממדי חוזר, לצורת "צמר גפן"
  (function makeNoise() {
    const N = 64;
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const mix = (a, b, f) => a + (b - a) * f;
    const sm = (f) => f * f * (3 - 2 * f);
    function value(octaves) {
      const data = new Float32Array(N * N * N);
      for (const [cells, amp] of octaves) {
        const lat = Float32Array.from({ length: cells ** 3 }, rnd);
        const at = (x, y, z) => lat[((z % cells) * cells + (y % cells)) * cells + (x % cells)];
        for (let z = 0; z < N; z++) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
          const fx = x * cells / N, fy = y * cells / N, fz = z * cells / N;
          const ix = fx | 0, iy = fy | 0, iz = fz | 0;
          const dx = sm(fx - ix), dy = sm(fy - iy), dz = sm(fz - iz);
          const plane = (k) => mix(mix(at(ix, iy, k), at(ix + 1, iy, k), dx), mix(at(ix, iy + 1, k), at(ix + 1, iy + 1, k), dx), dy);
          data[(z * N + y) * N + x] += amp * mix(plane(iz), plane(iz + 1), dz);
        }
      }
      return data;
    }
    // רעש "תאים": גושים עגולים, כמו ראשי כרובית
    function cellular(octaves) {
      const data = new Float32Array(N * N * N);
      for (const [cells, amp] of octaves) {
        const pts = Float32Array.from({ length: cells ** 3 * 3 }, rnd);
        const wrap = (v) => (v + cells) % cells;
        for (let z = 0; z < N; z++) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
          const fx = x * cells / N, fy = y * cells / N, fz = z * cells / N;
          const ix = fx | 0, iy = fy | 0, iz = fz | 0;
          let best = 9;
          for (let k = -1; k <= 1; k++) for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
            const o = ((wrap(iz + k) * cells + wrap(iy + j)) * cells + wrap(ix + i)) * 3;
            const dx = ix + i + pts[o] - fx, dy = iy + j + pts[o + 1] - fy, dz = iz + k + pts[o + 2] - fz;
            const d = dx * dx + dy * dy + dz * dz;
            if (d < best) best = d;
          }
          data[(z * N + y) * N + x] += amp * Math.max(0, 1 - Math.sqrt(best));
        }
      }
      return data;
    }
    const soft = value([[4, 0.55], [8, 0.3], [16, 0.15]]);
    const puff = cellular([[4, 0.6], [8, 0.28], [16, 0.12]]);
    const warp = value([[8, 0.65], [16, 0.35]]);
    const byte = (v) => Math.max(0, Math.min(255, v * 255));
    const bytes = new Uint8Array(N * N * N * 4);
    for (let i = 0; i < N * N * N; i++) {
      bytes[i * 4] = byte((soft[i] - 0.5) * 1.8 + 0.5);
      bytes[i * 4 + 1] = byte((puff[i] - 0.42) * 1.7 + 0.5);
      bytes[i * 4 + 2] = byte((warp[i] - 0.5) * 1.8 + 0.5);
    }
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_3D, gl.createTexture());
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, N, N, N, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, k, gl.REPEAT);
  })();

  // ---------- טעינה מהלוויין ----------
  const frames = new Map();     // זמן -> טקסטורה
  let wanted = [];
  let busy = false, retryTimer = null;
  let rangeChanged = false;     // הטווח שונה תוך כדי טעינה
  let current = null;           // הרגע המוצג (אלפיות שנייה), null = מההתחלה

  async function fetchPixels(url, w, h) {
    // נטפרי מחזיר שגיאה לתמונה שעוד לא נבדקה; במקרה כזה פשוט ננסה שוב מאוחר יותר
    const r = await fetch(url, { signal: AbortSignal.timeout(30000) });
    if (!r.ok || !(r.headers.get('content-type') || '').startsWith('image/')) throw new Error('HTTP ' + r.status);
    const bmp = await createImageBitmap(await r.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const x = c.getContext('2d', { willReadFrequently: true });
    x.drawImage(bmp, 0, 0, w, h);
    return x.getImageData(0, 0, w, h).data;
  }

  // בארטיפקט אין גישה לאתר הלוויין, ולכן התמונות מפורסמות לצד הדף (ראה build-artifact.js)
  const frameSrc = (t) => (SNAP ? `data/${t}.png` : C.frameUrl(t));

  async function load() {
    if (busy) return;
    busy = true;
    clearTimeout(retryTimer);
    const hours = Number($('hours').value);
    wanted = SNAP ? SNAP.times.filter((t) => t >= SNAP.times[SNAP.times.length - 1] - hours * 3600000)
      : C.frameTimes(Date.now(), hours);
    for (const [t, tex] of frames) if (!wanted.includes(t)) { gl.deleteTexture(tex); frames.delete(t); }

    // מהחדשה לישנה, שלוש במקביל
    const queue = wanted.filter((t) => !frames.has(t)).reverse();
    async function worker() {
      while (queue.length && !rangeChanged) {
        const t = queue.shift();
        try {
          const data = C.smoothFrame(C.decodeFrame(await fetchPixels(frameSrc(t), C.FRAME_W, C.FRAME_H)), C.FRAME_W, C.FRAME_H);
          if (wanted.includes(t)) frames.set(t, texture2d(gl.RG8, gl.RG, C.FRAME_W, C.FRAME_H, data));
        } catch (e) {
          console.debug('תמונה עוד לא זמינה', new Date(t).toISOString(), e.message);
        }
        showStatus();
      }
    }
    showStatus();
    await Promise.all([worker(), worker(), worker()]);
    busy = false;
    if (rangeChanged) { rangeChanged = false; load(); return; }
    showStatus();
    const missing = wanted.some((t) => !frames.has(t));
    retryTimer = setTimeout(load, missing ? 20000 : 5 * 60000);
  }

  function showStatus() {
    const n = frames.size, all = wanted.length;
    let s = `נטענו ${n} מתוך ${all} תמונות לוויין.`;
    if (!busy && n < all) s += ' השאר ממתינות (בדרך כלל לבדיקה בנטפרי), מנסה שוב לבד.';
    if (!busy && n === 0) s = 'עוד לא הגיעה אף תמונה. ייתכן שנטפרי עדיין בודק אותן, או שאין חיבור לאינטרנט. מנסה שוב בעוד 20 שניות.';
    if (SNAP) {
      const newest = SNAP.times[SNAP.times.length - 1];
      s = (n < all ? `טוען ${n} מתוך ${all} תמונות. ` : '') + `תמונת הלוויין האחרונה: ${clockFmt.format(newest)}.`;
      const age = Math.round((Date.now() - newest) / 3600000);
      if (age >= 2) s += ` לפני כ-${age} שעות; הדף לא עודכן מאז.`;
    }
    if (!grounds.region) s += ' מפת הרקע עדיין נטענת.';
    if (areaKey === 'nof' && !grounds.nof) s += ' צילום הנוף נטען, זה לוקח כחצי דקה.';
    if ($('status').textContent !== s) $('status').textContent = s;
  }

  // ---------- מצלמה ובקרות ----------
  // [סיבוב, זווית, מרחק]
  const VIEWS = {
    region: { tilt: [0.0, 0.75, 2.8], top: [0.0, 1.5, 3.1], side: [0.0, 0.14, 2.6], minDist: 0.8, exag: 11, cover: 100 },
    galil: { tilt: [-0.15, 0.42, 2.1], top: [0.0, 1.5, 2.9], side: [0.5, 0.17, 2.0], minDist: 0.35, exag: 4, cover: 55 },
    // הנוף מחלון הבניין: סיבוב (0 = צפון), זווית מבט, בלי מרחק
    nof: { tilt: [2.4, -0.1, 0], exag: 1, cover: 80, firstPerson: true },
  };
  let fov = 0.5;                       // זום בתצוגת הבניין
  const HEADINGS = ['צפון', 'צפון-מזרח', 'מזרח', 'דרום-מזרח', 'דרום', 'דרום-מערב', 'מערב', 'צפון-מערב'];
  let areaKey = 'region';
  let [yaw, pitch, dist] = VIEWS.region.tilt;
  let drag = null;
  canvas.addEventListener('pointerdown', (e) => { drag = [e.clientX, e.clientY]; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointerup', () => { drag = null; });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    if (VIEWS[areaKey].firstPerson) {
      yaw -= (e.clientX - drag[0]) * 0.004 * (fov / 0.5);
      pitch = Math.max(-0.6, Math.min(0.8, pitch + (e.clientY - drag[1]) * 0.004 * (fov / 0.5)));
    } else {
      yaw -= (e.clientX - drag[0]) * 0.006;
      pitch = Math.max(0.06, Math.min(1.5, pitch + (e.clientY - drag[1]) * 0.005));
    }
    drag = [e.clientX, e.clientY];
  });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (VIEWS[areaKey].firstPerson) { fov = Math.max(0.15, Math.min(1.0, fov * Math.exp(e.deltaY * 0.001))); return; }
    dist = Math.max(VIEWS[areaKey].minDist, Math.min(7, dist * Math.exp(e.deltaY * 0.001)));
  }, { passive: false });
  for (const b of document.querySelectorAll('[data-view]')) b.addEventListener('click', () => { [yaw, pitch, dist] = VIEWS[areaKey][b.dataset.view]; });
  function showArea(key) {
    areaKey = key;
    const v = VIEWS[key];
    [yaw, pitch, dist] = v.tilt;
    fov = 0.5;
    ensureArea(key);
    $('viewBtns').style.display = v.firstPerson ? 'none' : 'flex';
    $('nofControls').style.display = v.firstPerson ? 'flex' : 'none';
    $('heading').hidden = !v.firstPerson;
    $('exag').value = v.exag; $('exagVal').textContent = '×' + v.exag;
    $('cover').value = v.cover;
    for (const b of document.querySelectorAll('[data-area]')) b.setAttribute('aria-pressed', String(b.dataset.area === key));
    for (const c of cities) c.el.hidden = c.area !== key;
    showStatus();
  }
  for (const b of document.querySelectorAll('[data-area]')) b.addEventListener('click', () => showArea(b.dataset.area));
  if (!NOF) document.querySelector('[data-area=nof]').hidden = true;      // אין נתונים לנוף הבניין בגרסה הזו
  for (const b of document.querySelectorAll('[data-dir]')) b.addEventListener('click', () => { yaw = Number(b.dataset.dir) * Math.PI / 180; pitch = -0.1; });
  $('floor').addEventListener('input', () => { $('floorVal').textContent = $('floor').value; });

  let playing = true, hold = 0, seek = null;
  $('play').addEventListener('click', () => { playing = !playing; $('play').textContent = playing ? 'עצור' : 'נגן'; });
  $('time').addEventListener('input', () => {
    playing = false; $('play').textContent = 'נגן';
    seek = $('time').value / 1000;
  });
  $('hours').addEventListener('change', () => {
    current = null;
    if (busy) rangeChanged = true; else load();
  });
  $('exag').addEventListener('input', () => { $('exagVal').textContent = '×' + $('exag').value; });
  $('colors').addEventListener('change', () => { $('legend').hidden = !$('colors').checked; });

  (function drawScale() {
    const x = $('scale').getContext('2d');
    const g = x.createLinearGradient(0, 0, 220, 0);
    ['#8c3399', '#1a59ff', '#1ad973', '#ffcc1a', '#ff4026'].forEach((c, i) => g.addColorStop(i / 4, c));
    x.fillStyle = g; x.fillRect(0, 0, 220, 12);
  })();

  // גובה הקרקע (מטרים) בנקודה בגליל
  function heightAt(key, lon, lat) {
    const hd = heightData[key], b = C.AREAS[key].bbox;
    if (!hd) return 0;
    const fx = Math.max(0, Math.min(hd.w - 1, (lon - b.west) / (b.east - b.west) * hd.w - 0.5));
    const fy = Math.max(0, Math.min(hd.h - 1, (b.north - lat) / (b.north - b.south) * hd.h - 0.5));
    const i = Math.min(hd.w - 2, Math.floor(fx)), j = Math.min(hd.h - 2, Math.floor(fy)), u = fx - i, v = fy - j;
    const at = (ii, jj) => hd.d[jj * hd.w + ii];
    return (at(i, j) * (1 - u) + at(i + 1, j) * u) * (1 - v) + (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * v;
  }
  const PLACES = {
    region: [['ירושלים', 35.21, 31.78], ['תל אביב', 34.78, 32.08], ['חיפה', 34.99, 32.79], ['באר שבע', 34.79, 31.25],
      ['אילת', 34.95, 29.56], ['קהיר', 31.24, 30.04], ['ניקוסיה', 33.36, 35.17], ['דמשק', 36.29, 33.51]],
    galil: [['צפת', 35.496, 32.965], ['הר מירון', 35.415, 32.998], ['טבריה', 35.533, 32.793], ['הכנרת', 35.59, 32.825],
      ['כרמיאל', 35.296, 32.915], ['נצרת', 35.3, 32.7], ['הר תבור', 35.39, 32.687], ['קריית שמונה', 35.57, 33.207],
      ['עכו', 35.075, 32.925], ['נהריה', 35.095, 33.005], ['חיפה', 34.99, 32.81]],
    nof: [['הר תבור', 35.39, 32.687], ['נצרת', 35.3, 32.70], ['עפולה', 35.29, 32.61], ['הרי הגלבוע', 35.41, 32.48],
      ['מגידו', 35.18, 32.585], ['רכס הכרמל', 35.05, 32.69], ['שפרעם', 35.17, 32.805], ['טבריה', 35.53, 32.79],
      ['צפת', 35.497, 32.965], ['כפר תבור', 35.42, 32.69], ['יפיע', 35.27, 32.68], ['הרי נצרת', 35.33, 32.72]],
  };
  const cities = Object.entries(PLACES).flatMap(([key, list]) => list.map(([name, lon, lat]) => {
    const el = document.createElement('div');
    el.className = name === 'תל אביב' ? 'city west' : 'city';   // תל אביב לצד מערב, שלא תכסה את ירושלים
    el.textContent = name;
    el.hidden = key !== areaKey;
    $('labels').appendChild(el);
    return { el, area: key, lon, lat, p: C.toScene(lon, lat, C.AREAS[key]), m: 0 };
  }));

  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const norm = (a) => { const l = Math.hypot(...a); return a.map((v) => v / l); };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

  const clockFmt = new Intl.DateTimeFormat('he-IL', { timeZone: 'Asia/Jerusalem', weekday: 'short', hour: '2-digit', minute: '2-digit' });

  let last = performance.now(), slow = 0, maxWidth = 1800;
  function frame(now) {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;

    const times = [...frames.keys()].sort((a, b) => a - b);
    let a = null, b = null, blend = 0;
    if (times.length) {
      const start = times[0], end = times[times.length - 1], span = end - start;
      // שומרים רגע בזמן ולא אחוז, כדי שהשעה לא תקפוץ כשמגיעות תמונות נוספות
      if (seek !== null) { current = start + seek * span; seek = null; }
      current = current === null ? start : Math.max(start, Math.min(end, current));
      if (playing && span > 0) {
        if (current >= end) { hold += dt; if (hold > 1.5) { current = start; hold = 0; } }
        else current = Math.min(end, current + dt * Number($('speed').value) * C.STEP_MS);
      }
      if (span > 0) $('time').value = Math.round((current - start) / span * 1000);
      const t = current;
      let i = 0;
      while (i < times.length - 2 && times[i + 1] <= t) i++;
      a = times[i]; b = times[Math.min(i + 1, times.length - 1)];
      blend = b > a ? Math.max(0, Math.min(1, (t - a) / (b - a))) : 0;
      $('clock').textContent = clockFmt.format(t);
    } else {
      $('clock').textContent = '--:--';
    }

    // מצייר ברזולוציה מופחתת כדי לרוץ חלק גם בכרטיס מסך חלש
    if (dt > 0.045) slow++; else slow = Math.max(0, slow - 1);
    const q = $('quality').value;
    if (q === 'auto' && slow > 40 && maxWidth > 1100) { maxWidth -= 200; slow = 0; }   // מחשב שלא עומד בקצב: מעט פחות רזולוציה
    const cap = q === 'auto' ? maxWidth : Number(q);
    const scale = Math.min(Math.min(devicePixelRatio || 1, 1.5), cap / innerWidth);
    const w = Math.round(innerWidth * scale), h = Math.round(innerHeight * scale);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    gl.viewport(0, 0, w, h);

    const area = C.AREAS[areaKey], firstPerson = !!VIEWS[areaKey].firstPerson, relief = areaKey === 'galil' || firstPerson;
    const exag = Number($('exag').value);
    const meter = 0.001 / area.kmX * 2 * exag;             // כמה יחידות סצנה הן מטר אחד של גובה
    let eye, fwd;
    if (firstPerson) {
      // עומדים בחלון הבניין: גובה הקרקע + קומה (כ-3 מטר לקומה)
      const v = (BLD && BLD.own) || area.viewpoint, p = C.toScene(v.lon, v.lat, area);
      const ground = heightData[areaKey] ? heightAt(areaKey, v.lon, v.lat) : 500;
      // לפחות 4 מטר מעל הקרקע, כדי שהמצלמה לא תיקבר בגבעה
      const above = Math.max(4, 1.6 + (Number($('floor').value) - 1) * 3);
      eye = [p[0], (ground + 450 + above) * meter, p[1]];
      const cp = Math.cos(pitch);
      fwd = [Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp];
      const deg = ((yaw * 180 / Math.PI) % 360 + 360) % 360;
      $('heading').textContent = 'מביט לכיוון ' + HEADINGS[Math.round(deg / 45) % 8];
    } else {
      const target = [0, relief ? 700 * meter : 0.05, 0];
      // במסך צר מתרחקים כדי שכל האזור ייכנס
      const d = dist * Math.max(1, 1.25 / (innerWidth / innerHeight));
      eye = [target[0] + d * Math.cos(pitch) * Math.sin(yaw), target[1] + d * Math.sin(pitch), target[2] + d * Math.cos(pitch) * Math.cos(yaw)];
      fwd = norm([target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]]);
    }
    const fovNow = firstPerson ? fov : 0.55;
    const right = norm(cross(fwd, [0, 1, 0]));
    const up = cross(right, fwd);
    const top = C.MAX_HEIGHT * meter;

    [[0, a === null ? emptyTex : frames.get(a)], [1, b === null ? emptyTex : frames.get(b)], [2, grounds[areaKey] || emptyTex], [5, reliefs[areaKey] || blankRelief], [6, bldgTex || emptyTex], [7, grounds.nofNear || emptyTex]].forEach(([unit, tex]) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
    });
    gl.uniform2f(U.res, w, h);
    gl.uniform3fv(U.eye, eye);
    gl.uniform3fv(U.fwd, fwd);
    gl.uniform3fv(U.right, right);
    gl.uniform3fv(U.up, up);
    gl.uniform1f(U.blend, blend);
    gl.uniform1f(U.halfZ, area.halfZ);
    gl.uniform4fv(U.satRect, C.satRect(area));
    gl.uniform1f(U.hasRelief, relief ? 1 : 0);
    gl.uniform1f(U.meter, meter);
    gl.uniform1f(U.noiseScale, firstPerson ? 3.4 : relief ? 2.6 : 1);
    gl.uniform1f(U.fov, fovNow);
    const nb = BLD && BLD.near;
    if (nb) {
      const p0 = C.toScene(nb.west, nb.north, area), p1 = C.toScene(nb.east, nb.south, area);
      gl.uniform4f(U.nearRect, p0[0], p0[1], p1[0] - p0[0], p1[1] - p0[1]);
    }
    gl.uniform1f(U.hasNear, firstPerson && bldgTex ? 1 : 0);
    gl.uniform1f(U.hasNearTex, grounds.nofNear ? 1 : 0);
    gl.uniform1f(U.cloudSteps, firstPerson ? 90 : 220);
    gl.uniform1f(U.kmUnit, area.kmX / 2);
    gl.uniform1f(U.hazeA, firstPerson ? 6 : 50);
    gl.uniform1f(U.hazeB, firstPerson ? 0.03 : 0.0033);
    gl.uniform1f(U.opacity, Number($('cover').value) / 100);
    gl.uniform1f(U.top, top);
    gl.uniform1f(U.hasGround, grounds[areaKey] ? 1 : 0);
    gl.uniform1f(U.hasFrame, a === null ? 0 : 1);
    gl.uniform1f(U.byHeight, $('colors').checked ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    for (const c of cities) {
      if (c.area !== areaKey) continue;
      if (relief) c.m = heightAt(areaKey, c.lon, c.lat);
      const rel = [c.p[0] - eye[0], (relief ? (c.m + 450) * meter : 0) - eye[1], c.p[1] - eye[2]];
      const z = dot(rel, fwd);
      const x = dot(rel, right) / (z * fovNow), y = dot(rel, up) / (z * fovNow);
      c.el.style.display = z > 0 ? '' : 'none';
      c.el.style.left = (innerWidth / 2 + x * innerHeight / 2) + 'px';
      c.el.style.top = (innerHeight / 2 - y * innerHeight / 2) + 'px';
    }
    requestAnimationFrame(frame);
  }

  load();
  requestAnimationFrame(frame);
})();
