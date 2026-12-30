/*
 * Raumblick – 3D-Grundriss-Karte für Home Assistant
 *
 * Ein Tipp auf einen Raum: Die Kamera fliegt hinein, und in der Ecke stehen sofort die Lampen und Geräte.
 *
 * Grundriss: Wird, falls vorhanden, aus NeonPlan 3D gelesen (nur lesend). Sonst entsteht ein einfaches
 * Raster aus den Bereichen und Etagen von Home Assistant, oder man gibt ihn unter "grundriss" selbst an.
 *
 *   type: custom:raumblick-card
 *   hoehe: 520                 # Pixel (Standard 480)
 *   voll: false                # true: bis zum unteren Bildschirmrand
 *   ecke: rechts-oben          # rechts-oben | rechts-unten | links-oben | links-unten (am Handy immer unten)
 *   etage: Erdgeschoss         # Etage beim Öffnen
 *   zurueck_nach: 0            # Sekunden ohne Berührung bis zur Übersicht (0 = nie)
 *   ausblenden: [light.xyz]    # Geräte, die nie erscheinen
 *   zusatz:                    # Geräte, die zusätzlich in einem Raum erscheinen (z. B. Steckdosen)
 *     buro: [switch.xyz]
 *   stil: neon                 # neon | wohnlich
 *   ansicht: eigen             # eigen: die 3D-Ansicht dieser Karte | neonplan: die Karte von NeonPlan 3D einbetten
 *   neonplan: { theme: cozy }  # nur bei ansicht: neonplan, weitere Einstellungen wie bei deren Karte
 *   bereiche:                  # Raum im Grundriss (Name) einem Home-Assistant-Bereich zuordnen
 *     Zimmer 1: zimmer_g
 *   plan: main                 # Id des NeonPlan-Grundrisses
 *   grundriss:                 # eigener Grundriss in Metern statt NeonPlan
 *     - { bereich: kuche, etage: Erdgeschoss, x: 0, y: 0, breite: 4, tiefe: 3 }
 */
(() => {
  const VERSION = "3.0.0";
  const DOMAINS = ["light", "cover", "climate", "fan", "media_player", "lock"];
  const OFF = ["unavailable", "unknown"];
  const HOME = { yaw: -0.52, pitch: 0.86 };
  const ICON = {
    light: "mdi:lightbulb", plug: "mdi:power-socket-de", cover: "mdi:window-shutter", climate: "mdi:thermostat",
    fan: "mdi:fan", media_player: "mdi:speaker", lock: "mdi:lock", switch: "mdi:toggle-switch", wall: "mdi:light-switch",
  };

  const ease = (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
  const mix = (a, b, t) => a + (b - a) * t;
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const domainOf = (id) => id.split(".")[0];
  const rgba = (c, a) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;

  function centroid(pts) {
    let a = 0, x = 0, z = 0;
    pts.forEach(([x0, z0], i) => {
      const [x1, z1] = pts[(i + 1) % pts.length];
      const f = x0 * z1 - x1 * z0;
      a += f; x += (x0 + x1) * f; z += (z0 + z1) * f;
    });
    const c = Math.abs(a) < 1e-6 ? pts[0] : [x / (3 * a), z / (3 * a)];
    if (inside(c, pts)) return c;
    // Winkelräume: Mitte des breitesten Stücks auf der Höhe des Schwerpunkts
    const cut = [];
    pts.forEach(([x0, z0], i) => {
      const [x1, z1] = pts[(i + 1) % pts.length];
      if (z0 > c[1] !== z1 > c[1]) cut.push(x0 + ((c[1] - z0) / (z1 - z0)) * (x1 - x0));
    });
    cut.sort((p, q) => p - q);
    let best = c, w = 0;
    for (let i = 0; i + 1 < cut.length; i += 2) if (cut[i + 1] - cut[i] > w) { w = cut[i + 1] - cut[i]; best = [(cut[i] + cut[i + 1]) / 2, c[1]]; }
    return best;
  }

  function inside([x, z], pts) {
    let hit = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, zi] = pts[i], [xj, zj] = pts[j];
      if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) hit = !hit;
    }
    return hit;
  }

  const CSS = `
    :host{display:block}
    ha-card{display:block;box-sizing:border-box;position:relative;overflow:hidden;height:var(--rb-h,480px);background:radial-gradient(120% 90% at 50% 35%,#18242f,#0a1016 75%);color:#e8eff5;border:0;font-family:var(--ha-font-family-body,Roboto,system-ui,sans-serif)}
    canvas{position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:pan-y;cursor:pointer}
    .neo{position:absolute;inset:0;display:none}.neo>*{display:block;height:100%}.has-neo .neo{display:block}.gl{pointer-events:none}.voll .cv{touch-action:none}.has-neo canvas,.has-neo .hint{display:none}
    button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;-webkit-tap-highlight-color:transparent}
    button:focus-visible,input:focus-visible{outline:2px solid #8fd3ff;outline-offset:2px}
    .top{position:absolute;left:12px;top:12px;right:12px;display:flex;gap:6px;flex-wrap:wrap;pointer-events:none}
    .top button{pointer-events:auto;min-height:40px;padding:0 14px;border-radius:20px;background:#0c141bcc;font-size:14px;display:flex;align-items:center;gap:8px}
    .top button[aria-pressed=true]{background:#e8eff5;color:#0c141b}
    .top i{font-style:normal;min-width:20px;height:20px;line-height:20px;border-radius:10px;text-align:center;font-size:12px;background:#ffc871;color:#281800}
    .back{display:none!important}.open .back{display:flex!important}.open .floor{display:none!important}
    .panel{position:absolute;width:300px;max-height:calc(100% - 24px);display:flex;flex-direction:column;border-radius:18px;background:#0e171fee;box-shadow:0 10px 40px #0009;opacity:0;visibility:hidden;transform:scale(.94);transition:opacity .25s,transform .25s,visibility .25s}
    .open .panel{opacity:1;visibility:visible;transform:none}
    .panel.r{right:12px}.panel.l{left:12px}.panel.o{top:12px}.panel.u{bottom:12px}
    .panel.r.o{transform-origin:100% 0}.panel.r.u{transform-origin:100% 100%}.panel.l.o{transform-origin:0 0;top:64px;max-height:calc(100% - 76px)}.panel.l.u{transform-origin:0 100%;max-height:calc(100% - 76px)}
    .slim .panel{left:8px;right:8px;top:auto;bottom:8px;width:auto;max-height:52%;transform-origin:50% 100%}
    .head{display:flex;align-items:center;gap:8px;padding:12px 8px 8px 16px}
    .head h2{margin:0;font-size:18px;font-weight:600;line-height:1.2;flex:1;overflow-wrap:anywhere}
    .head span{font-size:14px;color:#a9bac8;font-variant-numeric:tabular-nums}
    .x{width:44px;height:44px;border-radius:22px;display:grid;place-items:center}
    .list{overflow-y:auto;overscroll-behavior:contain;padding:0 10px 10px;display:grid;gap:6px}
    .row{border-radius:12px;background:#1a2631;padding:4px 4px 4px 12px}
    .line{display:flex;align-items:center;gap:10px;min-height:44px}
    .main{flex:1;min-width:0;display:flex;align-items:center;gap:10px;min-height:44px;text-align:left}
    .main ha-icon{--mdc-icon-size:22px;color:var(--c,#6f8496);flex:none}
    .txt{min-width:0;display:grid}.txt b{font-weight:500;font-size:15px;line-height:1.25;overflow-wrap:anywhere}.txt small{font-size:12.5px;color:#a9bac8}
    .sw{position:relative;width:46px;height:28px;border-radius:14px;background:#33444f;flex:none;margin-right:8px;transition:background .2s}
    .sw::after{content:"";position:absolute;left:3px;top:3px;width:22px;height:22px;border-radius:11px;background:#e8eff5;transition:transform .2s}
    .on .sw{background:var(--c,#ffc871)}.on .sw::after{transform:translateX(18px)}
    .off{opacity:.5}.wait .sw{opacity:.55}
    .act{width:44px;height:44px;border-radius:10px;display:grid;place-items:center;flex:none}.act:active,.x:active{background:#ffffff1a}
    input[type=range]{-webkit-appearance:none;appearance:none;display:block;width:calc(100% - 8px);height:32px;margin:0;background:none;cursor:pointer}
    input[type=range]::-webkit-slider-runnable-track{height:8px;border-radius:4px;background:linear-gradient(90deg,var(--c,#ffc871) var(--p,0%),#33444f var(--p,0%))}
    input[type=range]::-moz-range-track{height:8px;border-radius:4px;background:linear-gradient(90deg,var(--c,#ffc871) var(--p,0%),#33444f var(--p,0%))}
    input.k::-webkit-slider-runnable-track{background:linear-gradient(90deg,#ffb35c,#fff3e0,#cfe4ff)}
    input.k::-moz-range-track{background:linear-gradient(90deg,#ffb35c,#fff3e0,#cfe4ff)}
    input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;width:22px;height:22px;margin-top:-7px;border-radius:11px;background:#fff;box-shadow:0 1px 4px #0008}
    input[type=range]::-moz-range-thumb{width:22px;height:22px;border:0;border-radius:11px;background:#fff}
    .chips{display:flex;flex-wrap:wrap;gap:6px}.chips button{min-height:44px;padding:0 14px;border-radius:12px;background:#24333f;font-size:14px;flex:1 1 auto}
    .note{margin:0;padding:8px 6px;font-size:14px;color:#a9bac8;line-height:1.4}
    .hint{position:absolute;left:14px;bottom:10px;right:14px;font-size:13px;color:#a9bac8;margin:0;pointer-events:none}.open .hint{display:none}
    .rooms{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
    @media(prefers-reduced-motion:reduce){*{transition:none!important}}
  `;

  /* ================= 3D-Szene: baut aus einer Etage Dreiecke und Linien und zeichnet sie mit WebGL ================= */

  const WALL_H = 2.5;
  const STYLES = {
    neon: {
      bg: [0.027, 0.043, 0.078], ambient: 0.8, wall: "#2a3c68", wallOut: "#1a2848", wallTop: "#1f6f78", line: "#6f8bff", top: "#5ff5ec", floor: { wood: "#22305a", tiles: "#1f3a58", carpet: "#2a3060", outside: "#15262e" },
      planks: 0.05, glass: [0.25, 0.8, 0.95, 0.28], lineA: 0.95, tone: { body: "#2b4180", front: "#35509a", soft: "#364c9a", pale: "#4460b4", wood: "#30498c", dark: "#101a30", metal: "#4a69c0", water: "#23718f" },
    },
    wohnlich: {
      bg: [0.075, 0.07, 0.075], ambient: 0.66, wall: "#e6dfd3", wallOut: "#9d968c", wallTop: "#3b3835", line: "#4a423a", top: "#26221f", floor: { wood: "#b58a5c", tiles: "#c9ccca", carpet: "#a79c8e", outside: "#5d655a" },
      planks: 0.22, glass: [0.62, 0.8, 0.9, 0.35], lineA: 0.35, tone: { body: "#ece7dd", front: "#f5f1e9", soft: "#7f8790", pale: "#f3efe8", wood: "#a9784a", dark: "#2f2c2a", metal: "#b9bdc1", water: "#a8c8d2" },
    },
  };
  const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);

  const VERT = `#version 300 es
  in vec3 p; in vec3 n; in vec4 c; in float g; uniform mat4 m; out vec3 vp; out vec3 vn; out vec4 vc; flat out float vg;
  void main(){ vp=p; vn=n; vc=c; vg=g; gl_Position=m*vec4(p,1.); }`;
  // c.a kodiert das Material: 0 = glatt, 1 = Holzdielen, 2 = Fliesen
  const FRAG = `#version 300 es
  precision highp float; in vec3 vp; in vec3 vn; in vec4 vc; flat in float vg; out vec4 o;
  uniform float alpha, dim, ambient, planks, glow; uniform int count; uniform vec3 lp[24]; uniform vec3 lc[24]; uniform float lg[24];
  float seam(float x,float w){ float d=abs(fract(x/w)-.5)*w*2.; float f=fwidth(x)*1.5; return smoothstep(w-.012-f,w-.004,d); }
  void main(){
    vec3 b=vc.rgb;
    if(vc.a>.5&&vc.a<1.5){ float row=floor(vp.z/.16); float s=max(seam(vp.z,.16),seam(vp.x+mod(row*.77,1.9),1.9)*.8); b*=1.-planks*s; b*=1.+planks*.35*(fract(sin(row*12.9898+floor((vp.x+mod(row*.77,1.9))/1.9)*78.23)*43758.5)-.5); }
    if(vc.a>1.5){ b*=1.-planks*max(seam(vp.x,.4),seam(vp.z,.4)); }
    if(glow>0.){ o=vec4(b,alpha); return; }
    vec3 N=normalize(vn);
    float sky=.72+.2*N.y+.1*N.x+.06*N.z; sky*=mix(.8,1.,clamp(vp.y/.5+max(N.y,0.),0.,1.));
    vec3 L=vec3(ambient*sky);
    for(int i=0;i<count;i++){ if(abs(lg[i]-vg)>.5) continue; vec3 d=lp[i]-vp; float q=dot(d,d); float w=.3+.7*max(dot(N,normalize(d)),0.); L+=lc[i]*w/(1.+.42*q); }
    vec3 e=b*L*dim; o=vec4(1.-exp(-e*1.35),alpha);
  }`;

  class Scene {
    constructor(canvas) {
      const gl = canvas.getContext("webgl2", { antialias: true, alpha: false, powerPreference: "low-power" });
      if (!gl) throw new Error("WebGL 2 fehlt");
      this.gl = gl;
      const shader = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
      const prog = (this.prog = gl.createProgram());
      gl.attachShader(prog, shader(gl.VERTEX_SHADER, VERT)); gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FRAG)); gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
      this.u = Object.fromEntries(["m", "alpha", "dim", "ambient", "planks", "glow", "count", "lp", "lc", "lg"].map((n) => [n, gl.getUniformLocation(prog, n)]));
      this.a = ["p", "n", "c", "g"].map((n) => gl.getAttribLocation(prog, n));
      this.buf = gl.createBuffer();
      this.vao = gl.createVertexArray();
    }

    /* ---- Bausteine ---- */

    /** Beginnt ein neues Stück, das für sich ein- und ausgeblendet wird. */
    part(info) { this.parts.push((this.now = { t: [], l: [], a: 1, ...info })); return this.now; }
    quad(a, b, c, d, n, col, mat = 0) { for (const v of [a, b, c, a, c, d]) this.now.t.push(...v, ...n, ...col, mat, this.group); }
    line(a, b, col) { for (const v of [a, b]) this.now.l.push(...v, 0, 1, 0, ...col, 0, this.group); }

    /** Quader im Möbel: Mitte (u, v), Unterkante y, Maße w (breit) × h (hoch) × d (tief). */
    box(u, y, v, w, h, d, tone, opt = {}) {
      const { o, st } = this, co = Math.cos(o.rot), si = Math.sin(o.rot), col = typeof tone === "string" ? hex(st.tone[tone]) : tone;
      const at = (x, yy, z) => [o.x + x * co - z * si, o.y + yy, o.z + x * si + z * co], nn = (x, z) => [x * co - z * si, 0, x * si + z * co];
      const x0 = u - w / 2, x1 = u + w / 2, z0 = v - d / 2, z1 = v + d / 2, y1 = y + h;
      const A = at(x0, y, z0), B = at(x1, y, z0), C = at(x1, y, z1), D = at(x0, y, z1), E = at(x0, y1, z0), F = at(x1, y1, z0), G = at(x1, y1, z1), H = at(x0, y1, z1);
      this.quad(E, F, G, H, [0, 1, 0], opt.top ? hex(st.tone[opt.top]) : col);
      if (y > 0.05) this.quad(A, B, C, D, [0, -1, 0], col);
      this.quad(A, B, F, E, nn(0, -1), col); this.quad(B, C, G, F, nn(1, 0), col); this.quad(C, D, H, G, nn(0, 1), col); this.quad(D, A, E, H, nn(-1, 0), col);
      if (opt.line === false) return;
      const lc = hex(opt.edge ?? st.line);
      for (const [p, q] of [[E, F], [F, G], [G, H], [H, E], [A, E], [B, F], [C, G], [D, H], [A, B], [B, C], [C, D], [D, A]]) this.line(p, q, lc);
    }

    /** Runder Körper (Prisma), oben etwas schmaler mit taper < 1. */
    tube(u, y, v, r, h, tone, taper = 1, sx = 1, sz = 1) {
      const { o, st } = this, co = Math.cos(o.rot), si = Math.sin(o.rot), col = typeof tone === "string" ? hex(st.tone[tone]) : tone, N = 18, lc = hex(st.line);
      const at = (i, yy, k) => { const a = (i / N) * Math.PI * 2, x = u + Math.cos(a) * r * k * sx, z = v + Math.sin(a) * r * k * sz; return [o.x + x * co - z * si, o.y + yy, o.z + x * si + z * co]; };
      const mid = [o.x + u * co - v * si, o.y + y + h, o.z + u * si + v * co];
      for (let i = 0; i < N; i++) {
        const a = at(i, y, 1), b = at(i + 1, y, 1), c = at(i + 1, y + h, taper), d = at(i, y + h, taper), w = ((i + 0.5) / N) * Math.PI * 2 + o.rot;
        this.quad(a, b, c, d, [Math.cos(w), 0, Math.sin(w)], col);
        for (const p of [mid, c, d]) this.now.t.push(...p, 0, 1, 0, ...col, 0, this.group);
        this.line(d, c, lc);
        if (!this.o.soft) this.line(a, b, lc);
      }
    }

    /** Fugen für Türen und Schubladen auf der Vorderseite. */
    fronts(w, h, d, cols, rows, y0 = 0) {
      const z = d / 2 + 0.004, { o } = this, co = Math.cos(o.rot), si = Math.sin(o.rot), lc = hex(this.st.line);
      const at = (x, y) => [o.x + x * co - z * si, o.y + y, o.z + x * si + z * co];
      for (let i = 1; i < cols; i++) { const x = -w / 2 + (w * i) / cols; this.line(at(x, y0), at(x, h), lc); }
      for (let i = 1; i < rows; i++) { const y = y0 + ((h - y0) * i) / rows; this.line(at(-w / 2, y), at(w / 2, y), lc); }
    }

    legs(w, d, h, t = 0.05) { for (const i of [-1, 1]) for (const j of [-1, 1]) this.box((i * (w - t)) / 2, 0, (j * (d - t)) / 2, t, h, t, "wood"); }

    furniture(m) {
      const { w, d, h, type } = m, B = this.box.bind(this), many = Math.max(1, Math.round(w / 0.6));
      switch (type) {
        case "table": case "desk": B(0, h - 0.04, 0, w, 0.04, d, "wood"); return this.legs(w - 0.08, d - 0.08, h - 0.04, 0.06);
        case "coffee_table": B(0, h - 0.05, 0, w, 0.05, d, "wood"); return this.legs(w - 0.06, d - 0.06, h - 0.05);
        case "chair": B(0, 0.42, 0, w, 0.05, d, "soft"); B(0, 0.47, -d / 2 + 0.025, w, h - 0.47, 0.05, "wood"); return this.legs(w, d, 0.42, 0.04);
        case "office_chair": this.tube(0, 0, 0, w * 0.45, 0.06, "dark"); this.tube(0, 0.06, 0, 0.035, 0.36, "metal"); B(0, 0.42, 0.02, w * 0.8, 0.09, d * 0.75, "soft"); return B(0, 0.55, -d * 0.34, w * 0.72, h - 0.55, 0.07, "soft");
        case "sofa": case "sofa_l": case "armchair": {
          const s = 0.42, back = 0.2, deep = Math.min(0.95, d), n = Math.max(1, Math.round((w - 0.3) / 0.75));
          B(0, 0.05, -d / 2 + deep / 2, w, s - 0.17, deep, "soft"); B(0, 0.05, -d / 2 + back / 2, w, h - 0.05, back, "soft"); B(w / 2 - 0.09, 0.05, -d / 2 + deep / 2, 0.18, 0.55, deep, "soft");
          const left = type === "sofa_l" ? deep : 0.18;
          if (type === "sofa_l") {
            const len = d - deep, k = Math.max(1, Math.round(len / 0.75));
            B(-w / 2 + deep / 2, 0.05, deep / 2, deep, s - 0.17, len, "soft"); B(-w / 2 + back / 2, 0.05, 0, back, h - 0.05, d, "soft"); B(-w / 2 + deep / 2, 0.05, d / 2 - 0.09, deep, 0.55, 0.18, "soft");
            for (let i = 0; i < k; i++) { const e = (len - 0.18) / k, z = -d / 2 + deep + e * (i + 0.5); B(-w / 2 + back + (deep - back) / 2, s - 0.12, z, deep - back - 0.02, 0.15, e - 0.03, "pale"); B(-w / 2 + back + 0.07, s + 0.04, z, 0.13, 0.32, e - 0.08, "pale"); }
            B(-w / 2 + back + (deep - back) / 2, s - 0.12, -d / 2 + back + (deep - back) / 2, deep - back - 0.02, 0.15, deep - back - 0.02, "pale");
          } else B(-w / 2 + 0.09, 0.05, -d / 2 + deep / 2, 0.18, 0.55, deep, "soft");
          const room = w - left - 0.18;
          const cushions = type === "sofa_l" ? Math.max(1, Math.round(room / 0.75)) : n;
          for (let i = 0; i < cushions; i++) { const e = room / cushions, x = -w / 2 + left + e * (i + 0.5); B(x, s - 0.12, -d / 2 + back + (deep - back) / 2, e - 0.03, 0.15, deep - back - 0.02, "pale"); B(x, s + 0.04, -d / 2 + back + 0.07, e - 0.08, 0.32, 0.13, "pale"); }
          return;
        }
        case "bed": {
          B(0, 0.08, 0, w, 0.22, d, "wood"); B(0, 0, -d / 2 + 0.04, w, h, 0.08, "wood"); B(0, 0.3, 0.03, w - 0.08, 0.2, d - 0.14, "pale"); B(0, 0.5, d * 0.14, w - 0.04, 0.05, d * 0.66, "soft");
          const n = w > 1.35 ? 2 : 1, e = (w - 0.16) / n;
          for (let i = 0; i < n; i++) B(-w / 2 + 0.08 + e * (i + 0.5), 0.5, -d / 2 + 0.33, e - 0.08, 0.11, 0.4, "front");
          return;
        }
        case "nightstand": B(0, 0, 0, w, h, d, "wood"); return this.fronts(w, h, d, 1, 2);
        case "dresser": B(0, 0, 0, w, h, d, "wood"); return this.fronts(w, h, d, 1, 4);
        case "sideboard": B(0, 0.06, 0, w, h - 0.06, d, "wood"); return this.fronts(w, h, d, Math.max(2, Math.round(w / 0.5)), 1, 0.06);
        case "wardrobe": case "tall_cabinet": case "kitchen_tall": B(0, 0, 0, w, h, d, "front"); return w > 0.5 && this.fronts(w, h, d, many, type === "kitchen_tall" ? 2 : 1);
        case "shelf": case "bookcase": {
          if (w < 0.1 || h < 0.1 || d < 0.1) return B(0, 0, 0, w, h, d, "metal", { line: w > 0.1 });
          for (const i of [-1, 1]) B((i * (w - 0.03)) / 2, 0, 0, 0.03, h, d, "front");
          B(0, 0, -d / 2 + 0.01, w, h, 0.02, "body", { line: false });
          const n = Math.max(2, Math.round(h / 0.36));
          for (let i = 0; i <= n; i++) B(0, ((h - 0.03) * i) / n, 0, w - 0.06, 0.03, d, "front");
          return;
        }
        case "worktop": return B(0, h - 0.04, 0, w, 0.04, d, "wood");
        case "kitchen": case "kitchen_island": B(0, 0.08, 0, w, h - 0.12, d, "front"); B(0, h - 0.04, 0, w + 0.01, 0.04, d + 0.02, "wood"); return this.fronts(w, h - 0.04, d, many, 1, 0.08);
        case "stove": B(0, 0, 0, w, h - 0.02, d, "front"); B(0, h - 0.02, 0, w, 0.02, d, "dark"); B(0, 0.25, d / 2, w - 0.12, 0.4, 0.02, "dark"); for (const i of [-1, 1]) for (const j of [-1, 1]) this.tube(i * w * 0.23, h, j * d * 0.23, 0.085, 0.006, "metal"); return;
        case "sink": B(0, 0.08, 0, w, h - 0.12, d, "front"); B(0, h - 0.04, 0, w + 0.01, 0.04, d + 0.02, "wood"); B(-w * 0.15, h, 0, 0.5, 0.008, d * 0.68, "metal"); B(-w * 0.15, h + 0.008, 0, 0.42, 0.004, d * 0.55, "dark"); B(-w * 0.15, h, -d * 0.4, 0.03, 0.28, 0.03, "metal"); B(-w * 0.15, h + 0.26, -d * 0.28, 0.03, 0.025, 0.2, "metal"); return this.fronts(w, h - 0.04, d, many, 1, 0.08);
        case "wc": B(0, 0.38, -d / 2 + 0.08, w, h - 0.38, 0.16, "pale"); this.tube(0, 0, 0.06, w * 0.36, 0.38, "pale", 1.3, 1, 1.15); return this.tube(0, 0.38, 0.06, w * 0.48, 0.04, "front", 1, 1, 1.15);
        case "washbasin": B(0, h - 0.14, 0, w, 0.14, d, "pale"); B(0, h, 0.02, w - 0.1, 0.004, d - 0.12, "water"); B(0, h, -d / 2 + 0.05, 0.03, 0.14, 0.03, "metal"); return this.tube(0, 0, -d * 0.15, 0.08, h - 0.14, "pale");
        case "washer": case "dryer": case "dishwasher": B(0, 0, 0, w, h, d, "pale"); return type !== "dishwasher" && B(0, h * 0.28, d / 2, w * 0.55, h * 0.4, 0.02, "dark");
        case "fridge": B(0, 0, 0, w, h, d, "metal"); return this.fronts(w, h, d, 1, 2);
        case "bathtub": { const t = 0.08; for (const i of [-1, 1]) { B((i * (w - t)) / 2, 0, 0, t, h, d, "pale"); B(0, 0, (i * (d - t)) / 2, w - 2 * t, h, t, "pale"); } return B(0, 0.1, 0, w - 2 * t, 0.28, d - 2 * t, "water", { line: false }); }
        case "shower": B(0, 0, 0, w, 0.05, d, "pale"); B(-w / 2 + 0.12, 0.05, -d / 2 + 0.05, 0.03, h - 0.05, 0.03, "metal"); return this.tube(-w / 2 + 0.2, h - 0.03, -d / 2 + 0.2, 0.11, 0.02, "metal");
        case "tv": B(0, 0, 0, w, h, Math.min(d, 0.06), "dark"); return;
        case "plant": this.tube(0, 0, 0, w * 0.28, h * 0.25, "wood", 1.2); return this.tube(0, h * 0.25, 0, w * 0.3, h * 0.7, this.st === STYLES.neon ? hex("#1f6a5c") : hex("#5f8452"), 0.7);
        case "rug": return B(0, 0, 0, w, 0.012, d, "soft");
        case "stairwell": return B(0, 0.002, 0, w, 0.004, d, "dark");
        default: return B(0, 0, 0, w, h, d, "body");
      }
    }

    /* ---- Etage aufbauen ---- */

    build(floor, styleName) {
      const st = (this.st = STYLES[styleName] ?? STYLES.neon), rooms = floor.rooms;
      this.parts = []; this.floor = floor; this.segs = [];
      // offen verbundene Räume teilen sich das Licht
      const up = rooms.map((_, i) => i), root = (i) => (up[i] === i ? i : (up[i] = root(up[i])));
      const near = (p) => rooms.findIndex((r) => r.walls && inside(p, r.pts));
      rooms.forEach((r, i) => r.openings.filter((o) => o.type === "gap" && o.width > 0.6).forEach((o) => {
        const a = r.pts[o.edge], b = r.pts[(o.edge + 1) % r.pts.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]), u = [(b[0] - a[0]) / len, (b[1] - a[1]) / len], m = [a[0] + u[0] * o.offset, a[1] + u[1] * o.offset];
        for (const s of [-0.3, 0.3]) { const j = near([m[0] - u[1] * s, m[1] + u[0] * s]); if (j >= 0) up[root(j)] = root(i); }
      }));
      rooms.forEach((r, i) => { r.group = r.walls ? root(i) : 90 + i; });
      this.o = { x: 0, y: 0, z: 0, rot: 0 };
      for (const r of rooms) {
        this.group = r.group;
        this.part({ kind: "floor", room: r });
        const mat = !r.walls ? 0 : ["tiles", "stone"].includes(r.floor) ? 2 : ["carpet", "concrete"].includes(r.floor) ? 0 : 1;
        const col = hex(!r.walls ? st.floor.outside : mat === 2 ? st.floor.tiles : mat === 0 ? st.floor.carpet : st.floor.wood);
        for (const t of triangles(r.pts)) for (const [x, z] of t) this.now.t.push(x, r.walls ? 0 : -0.04, z, 0, 1, 0, ...col, mat, r.group);
        if (!r.walls) r.pts.forEach((p, i) => { const q = r.pts[(i + 1) % r.pts.length]; this.line([p[0], -0.03, p[1]], [q[0], -0.03, q[1]], hex(st.line)); });
      }
      this.walls(rooms, st);
      const seen = new Set();
      for (const m of floor.boxes) {
        const i = near([m.x, m.z]), r = rooms[i] ?? null;
        const key = [m.x, m.z, m.w, m.d].map((v) => v.toFixed(2)).join();
        const deck = m.h > 1.9 && m.w * m.d > 2.5;
        if (deck && seen.has(key)) continue;
        if (deck) seen.add(key);
        this.group = r?.group ?? -1;
        this.o = { x: m.x, y: m.y, z: m.z, rot: m.rot };
        const high = m.y > 1.6 || deck, last = this.now;
        if (!(last.kind === "stuff" && last.room === r && last.high === high)) this.part({ kind: "stuff", room: r, high });
        this.furniture(m);
      }
      for (const w of floor.free) {
        const len = Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]), mid = [(w.a[0] + w.b[0]) / 2, (w.a[1] + w.b[1]) / 2], r = rooms[near(mid)] ?? null;
        this.group = r?.group ?? -1;
        this.o = { x: mid[0], y: 0, z: mid[1], rot: Math.atan2(w.b[1] - w.a[1], w.b[0] - w.a[0]) };
        this.part({ kind: "stuff", room: r, high: false });
        this.box(0, 0, 0, len, w.h, w.t, hex(st.wall), { edge: st.top });
      }
      this.o = { x: 0, y: 0, z: 0, rot: 0 };
      this.fixtures(rooms);
      this.upload();
    }

    walls(rooms, st) {
      const edges = [];
      rooms.forEach((r) => r.walls && r.pts.forEach((a, i) => {
        const b = r.pts[(i + 1) % r.pts.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (len > 0.02) edges.push({ r, i, a, b, len, u: [(b[0] - a[0]) / len, (b[1] - a[1]) / len], h: r.heights[i] });
      }));
      const corners = rooms.filter((r) => r.walls).flatMap((r) => r.pts), done = [];
      const at = (e, t) => [e.a[0] + e.u[0] * t, e.a[1] + e.u[1] * t];
      const who = (p) => rooms.find((r) => r.walls && inside(p, r.pts)) ?? null;
      for (const e of edges) {
        const cuts = [0, e.len];
        for (const [x, z] of corners) { const dx = x - e.a[0], dz = z - e.a[1], t = dx * e.u[0] + dz * e.u[1]; if (Math.abs(dx * e.u[1] - dz * e.u[0]) < 0.12 && t > 0.05 && t < e.len - 0.05) cuts.push(t); }
        cuts.sort((p, q) => p - q);
        for (let k = 0; k + 1 < cuts.length; k++) {
          const [t0, t1] = [cuts[k], cuts[k + 1]];
          if (t1 - t0 < 0.04) continue;
          const mid = at(e, (t0 + t1) / 2);
          if (done.some((q) => Math.hypot(q.mid[0] - mid[0], q.mid[1] - mid[1]) < 0.15 && Math.abs(q.u[0] * e.u[1] - q.u[1] * e.u[0]) < 0.1)) continue;
          done.push({ mid, u: e.u });
          const H = e.h == null ? WALL_H : Array.isArray(e.h) ? Math.max(...e.h.map((v) => v ?? WALL_H)) : Math.min(e.h, WALL_H);
          if (H > 0) this.segment(e, t0, t1, H, at, who, st);
        }
      }
    }

    segment(e, t0, t1, H, at, who, st) {
      const n = [-e.u[1], e.u[0]], mid = at(e, (t0 + t1) / 2), A = who([mid[0] + n[0] * 0.35, mid[1] + n[1] * 0.35]), B = who([mid[0] - n[0] * 0.35, mid[1] - n[1] * 0.35]);
      const half = A && B ? 0.06 : 0.11, lc = hex(st.line), tc = hex(st.top), cap = hex(st.wallTop);
      const seg = this.part({ kind: "wall", n, mid, A, B });
      const P = (t, y, s) => { const p = at(e, t); return [p[0] + n[0] * half * s, y, p[1] + n[1] * half * s]; };
      const slab = (a, b, lo, hi) => {
        if (b - a < 0.005 || hi - lo < 0.005) return;
        for (const [s, r] of [[1, A], [-1, B]]) { this.group = r?.group ?? -1; this.quad(P(a, lo, s), P(b, lo, s), P(b, hi, s), P(a, hi, s), [n[0] * s, 0, n[1] * s], hex(r ? st.wall : st.wallOut)); }
        this.group = (A ?? B)?.group ?? -1;
        this.quad(P(a, hi, 1), P(b, hi, 1), P(b, hi, -1), P(a, hi, -1), [0, 1, 0], hi >= H - 0.01 ? cap : hex(st.wall));
        if (lo > 0.02) this.quad(P(a, lo, 1), P(b, lo, 1), P(b, lo, -1), P(a, lo, -1), [0, -1, 0], hex(st.wall));
        for (const [t, k] of [[a, -1], [b, 1]]) this.quad(P(t, lo, 1), P(t, hi, 1), P(t, hi, -1), P(t, lo, -1), [e.u[0] * k, 0, e.u[1] * k], hex(st.wall));
      };
      const x0 = t0 - (t0 < 0.01 ? half : 0), x1 = t1 + (t1 > e.len - 0.01 ? half : 0);
      let pos = x0;
      for (const o of e.r.openings.filter((o) => o.edge === e.i && o.type !== "gap").sort((p, q) => p.offset - q.offset)) {
        const a = clamp(o.offset - o.width / 2, pos, x1), b = clamp(o.offset + o.width / 2, pos, x1);
        if (b - a < 0.05) continue;
        const lo = Math.min(o.sill ?? 0, H), hi = Math.min(lo + (o.height ?? 2), H);
        slab(pos, a, 0, H); slab(a, b, 0, lo); slab(a, b, hi, H);
        for (const s of [1, -1]) { const q = [P(a, lo, s), P(b, lo, s), P(b, hi, s), P(a, hi, s)]; q.forEach((v, i) => this.line(v, q[(i + 1) % 4], lc)); }
        if (o.type === "window") {
          this.group = -1;
          (seg.glass ??= []).push([P(a, lo, 0), P(b, lo, 0), P(b, hi, 0), P(a, hi, 0)]);
          const m = P((a + b) / 2, lo, 0), m2 = P((a + b) / 2, hi, 0);
          if (b - a > 1.2) this.line(m, m2, lc);
        }
        if (o.type === "door" && o.own !== false && o.style !== "sliding") (seg.doors ??= []).push({ a, b, lo, hi, room: e.r });
        pos = b;
      }
      slab(pos, x1, 0, H);
      for (const s of [1, -1]) { this.line(P(x0, H, s), P(x1, H, s), tc); this.line(P(x0, 0, s), P(x1, 0, s), lc); }
      const corner = (t) => { this.line(P(t, H, 1), P(t, H, -1), tc); for (const s of [1, -1]) this.line(P(t, 0, s), P(t, H, s), lc); };
      if (t0 < 0.01) corner(x0);
      if (t1 > e.len - 0.01) corner(x1);
      // Türblätter stehen halb offen in ihren Raum hinein
      for (const q of seg.doors ?? []) {
        const s = q.room === A ? 1 : -1, w = q.b - q.a - 0.04, hinge = at(e, q.a + 0.02), turn = Math.atan2(e.u[1], e.u[0]) + s * 1.15;
        this.group = q.room.group;
        this.part({ kind: "stuff", room: q.room, high: false });
        this.o = { x: hinge[0] + n[0] * half * s, y: q.lo, z: hinge[1] + n[1] * half * s, rot: turn };
        this.box(w / 2, 0.01, 0, w, q.hi - q.lo - 0.03, 0.04, "front");
        this.box(w - 0.08, 1.0, 0, 0.1, 0.02, 0.12, "metal", { line: false });
        this.o = { x: 0, y: 0, z: 0, rot: 0 };
      }
      if (seg.glass) {
        const glass = this.part({ kind: "glass", wall: seg });
        for (const q of seg.glass) this.quad(...q, [n[0], 0, n[1]], st.glass.slice(0, 3));
      }
    }

    fixtures(rooms) {
      for (const r of rooms) for (const l of r.lamps ?? []) {
        const s = l.spot ?? {}, below = this.floor.boxes.filter((b) => b.y < 0.1 && Math.abs(b.x - l.x) < b.w / 2 + 0.05 && Math.abs(b.z - l.z) < Math.max(b.d, 0.3) / 2 + 0.05).reduce((m, b) => Math.max(m, b.h), 0);
        const kind = s.type ?? "lamp_ceiling", base = s.y ?? (kind === "lamp_table" ? below : kind === "lamp_wall" ? 1.75 : kind === "led_strip" ? 0.1 : kind === "lamp_floor" ? 0 : 1.95);
        this.group = r.group;
        this.o = { x: l.x, y: base, z: l.z, rot: s.rot ?? 0, soft: true };
        this.part({ kind: "lamp", room: r, lamp: l });
        const white = [1, 1, 1];
        if (kind === "lamp_table") { this.tube(0, 0, 0, 0.05, 0.14, white); this.tube(0, 0.14, 0, 0.14, 0.18, white, 0.7); l.y = base + 0.3; }
        else if (kind === "lamp_floor") { this.tube(0, 0, 0, 0.02, 1.35, white); this.tube(0, 1.35, 0, 0.2, 0.25, white, 0.75); l.y = 1.55; }
        else if (kind === "lamp_wall") { this.box(0, 0, 0, 0.16, 0.12, 0.14, white, { line: false }); l.y = base + 0.05; }
        else if (kind === "led_strip") { this.box(0, 0, 0, s.w ?? 1, 0.05, 0.04, white, { line: false }); l.y = base + 0.1; }
        else { const q = Math.min(0.24, (s.w ?? 0.36) / 2); this.tube(0, 0, 0, q * 0.62, q * 0.38, white, 1.6); this.tube(0, q * 0.38, 0, q * 0.99, q * 0.9, white); this.tube(0, q * 1.28, 0, q * 0.99, q * 0.38, white, 0.62); l.y = base + q * 0.8; }
      }
      this.o = { x: 0, y: 0, z: 0, rot: 0 };
    }

    upload() {
      const { gl } = this;
      let n = 0;
      for (const p of this.parts) { p.t0 = n; p.tn = p.t.length / 11; n += p.tn; }
      for (const p of this.parts) { p.l0 = n; p.ln = p.l.length / 11; n += p.ln; }
      const data = new Float32Array(n * 11);
      for (const p of this.parts) { data.set(p.t, p.t0 * 11); data.set(p.l, p.l0 * 11); p.t = p.l = null; }
      gl.bindVertexArray(this.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      [[3, 0], [3, 12], [4, 24], [1, 40]].forEach(([size, off], i) => { if (this.a[i] < 0) return; gl.enableVertexAttribArray(this.a[i]); gl.vertexAttribPointer(this.a[i], size, gl.FLOAT, false, 44, off); });
    }

    /* ---- Zeichnen ---- */

    draw({ matrix, lights, toCam, focus, vis }) {
      const { gl, u, st } = this;
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      gl.clearColor(...st.bg, 1);
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1.5, 2);
      gl.useProgram(this.prog); gl.bindVertexArray(this.vao);
      gl.uniformMatrix4fv(u.m, false, matrix);
      gl.uniform1f(u.ambient, st.ambient); gl.uniform1f(u.planks, st.planks);
      const on = lights.slice(0, 24);
      gl.uniform1i(u.count, on.length);
      if (on.length) { gl.uniform3fv(u.lp, on.flatMap((l) => l.p)); gl.uniform3fv(u.lc, on.flatMap((l) => l.c)); gl.uniform1fv(u.lg, on.map((l) => l.g)); }
      let moving = false;
      const mid = focus?.mid, depth = (p) => p[0] * toCam[0] + p[1] * toCam[1];
      const ease1 = (p, goal) => { p.a = Math.abs(goal - p.a) < 0.02 ? goal : p.a + (goal - p.a) * 0.18; if (p.a !== goal) moving = true; };
      for (const p of this.parts) {
        if (p.kind === "wall") {
          // Wände, hinter denen man etwas sehen will, werden durchsichtig
          const s = p.n[0] * toCam[0] + p.n[1] * toCam[1] > 0, front = s ? p.A : p.B, back = s ? p.B : p.A;
          let goal = 1;
          if (focus) goal = back === focus && front !== focus ? 0.1 : p.A === focus || p.B === focus ? 1 : depth(p.mid) > depth(mid) - 0.2 ? 0.06 : 0.55;
          else if (!front) goal = 0.16;
          ease1(p, goal);
        } else if (p.kind === "stuff" && p.high) ease1(p, focus === p.room ? 0.3 : focus ? 0.12 : 0.5);
      }
      const show = (p, lines, a) => {
        const r = p.room, dim = r ? 0.35 + 0.65 * vis(r) : p.kind === "wall" && focus && p.A !== focus && p.B !== focus ? 0.5 : 1;
        gl.uniform1f(u.dim, dim); gl.uniform1f(u.alpha, a);
        if (lines) gl.drawArrays(gl.LINES, p.l0, p.ln); else gl.drawArrays(gl.TRIANGLES, p.t0, p.tn);
      };
      gl.uniform1f(u.glow, 0);
      const solid = this.parts.filter((p) => p.a > 0.97 && p.kind !== "glass" && p.kind !== "lamp"), clear = this.parts.filter((p) => p.a <= 0.97 && (p.kind === "wall" || p.kind === "stuff"));
      solid.forEach((p) => show(p, false, 1));
      gl.uniform1f(u.glow, 1);
      for (const p of this.parts) if (p.kind === "lamp") { const c = p.lamp.show ?? [0.3, 0.36, 0.45]; gl.uniform1f(u.alpha, 1); gl.vertexAttrib1f(this.a[3], 0); this.tint(c); gl.drawArrays(gl.TRIANGLES, p.t0, p.tn); this.tint(null); }
      solid.forEach((p) => p.ln && show(p, true, st.lineA * (p.room ? 0.25 + 0.75 * vis(p.room) : focus && p.kind === "wall" && p.A !== focus && p.B !== focus ? 0.3 : 1)));
      gl.depthMask(false);
      gl.uniform1f(u.glow, 0);
      clear.forEach((p) => show(p, false, p.a));
      gl.uniform1f(u.glow, 1);
      for (const p of this.parts) if (p.kind === "glass") show(p, false, st.glass[3] * (0.35 + 0.65 * p.wall.a));
      clear.forEach((p) => p.ln && show(p, true, st.lineA * Math.min(1, 0.18 + p.a * 1.1)));
      gl.depthMask(true);
      return moving;
    }

    /** Leuchten bekommen ihre Farbe beim Zeichnen: Das Farbattribut wird kurz durch einen festen Wert ersetzt. */
    tint(c) { const { gl } = this, i = this.a[2]; if (c) { gl.disableVertexAttribArray(i); gl.vertexAttrib4f(i, ...c, 0); } else gl.enableVertexAttribArray(i); }
  }

  /** Zerlegt ein einfaches Vieleck in Dreiecke (Ohren abschneiden). */
  function triangles(pts) {
    const p = pts.slice(), out = [];
    const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    const turn = Math.sign(p.reduce((s, a, i) => { const b = p[(i + 1) % p.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0)) || 1;
    for (let guard = 0; p.length > 3 && guard < 2000; guard++) {
      const i = p.findIndex((b, k) => {
        const a = p[(k + p.length - 1) % p.length], c = p[(k + 1) % p.length], x = cross(a, b, c) * turn;
        if (x <= 1e-9) return Math.abs(x) <= 1e-9;
        return !p.some((q) => q !== a && q !== b && q !== c && cross(a, b, q) * turn > 0 && cross(b, c, q) * turn > 0 && cross(c, a, q) * turn > 0);
      });
      const k = i < 0 ? 0 : i, a = p[(k + p.length - 1) % p.length], c = p[(k + 1) % p.length];
      if (Math.abs(cross(a, p[k], c)) > 1e-9) out.push([a, p[k], c]);
      p.splice(k, 1);
    }
    out.push(p);
    return out;
  }

  class RaumblickCard extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({ mode: "open" });
      this._floors = [];
      this._glow = new Map();
      this._rows = [];
      this._wait = new Map();
      this._cam = { ...HOME, dist: 0, x: 0, y: 1, z: 0, ox: 0, oy: 0 };
      this._pointers = new Map();
    }

    static getStubConfig() { return { hoehe: 480, ecke: "rechts-oben" }; }

    static getConfigForm() {
      return {
        schema: [
          { name: "hoehe", selector: { number: { min: 260, max: 1400, step: 10, mode: "box", unit_of_measurement: "px" } } },
          { name: "voll", selector: { boolean: {} } },
          { name: "stil", selector: { select: { mode: "dropdown", options: [{ value: "neon", label: "Neon" }, { value: "wohnlich", label: "Wohnlich" }] } } },
          { name: "ecke", selector: { select: { mode: "dropdown", options: [
            { value: "rechts-oben", label: "Rechts oben" }, { value: "rechts-unten", label: "Rechts unten" },
            { value: "links-oben", label: "Links oben" }, { value: "links-unten", label: "Links unten" }] } } },
          { name: "etage", selector: { text: {} } },
          { name: "zurueck_nach", selector: { number: { min: 0, max: 600, step: 5, mode: "box", unit_of_measurement: "s" } } },
          { name: "ausblenden", selector: { entity: { multiple: true } } },
        ],
        computeLabel: (s) => ({ hoehe: "Höhe", voll: "Bis zum unteren Bildschirmrand", stil: "Stil", ecke: "Ecke für die Geräte", etage: "Etage beim Öffnen", zurueck_nach: "Zurück zur Übersicht nach", ausblenden: "Geräte ausblenden" })[s.name] ?? s.name,
      };
    }

    getCardSize() { return Math.ceil((this._config?.hoehe ?? 480) / 50); }
    getGridOptions() { return { columns: "full", min_columns: 6 }; }

    setConfig(config) {
      if (config.grundriss && !Array.isArray(config.grundriss)) throw new Error("grundriss muss eine Liste von Räumen sein");
      if (config.ausblenden && !Array.isArray(config.ausblenden)) throw new Error("ausblenden muss eine Liste von Geräten sein");
      const before = this._config;
      this._config = config;
      this._build();
      if (this._hass && before) this._load();
    }

    set hass(hass) {
      const old = this._hass;
      this._hass = hass;
      if (this._neo) this._neo.hass = hass;
      if (!old) return void this._load();
      if (old.areas !== hass.areas || old.entities !== hass.entities || old.devices !== hass.devices) this._link();
      else if (!this._watch?.some((id) => old.states[id] !== hass.states[id])) return;
      this._refresh();
    }
    get hass() { return this._hass; }

    connectedCallback() {
      this._ro ??= new ResizeObserver(() => this._resize());
      this._ro.observe(this);
      if (this._hass && !this._unsub) this._subscribe();
    }

    disconnectedCallback() {
      this._ro?.disconnect();
      cancelAnimationFrame(this._raf);
      this._raf = 0;
      clearTimeout(this._idle);
      this._unsub?.then((stop) => stop?.()).catch(() => {});
      this._unsub = null;
    }

    /* ---------- Aufbau ---------- */

    _build() {
      const root = this.shadowRoot;
      if (!this._card) {
        root.innerHTML = `<style>${CSS}</style><ha-card><div class="neo"></div><canvas class="gl" aria-hidden="true"></canvas><canvas class="cv" aria-hidden="true"></canvas><div class="top"></div>
          <p class="hint"></p><nav class="rooms" aria-label="Räume"></nav>
          <section class="panel" aria-live="off"><div class="head"><h2></h2><span></span><button class="x" aria-label="Schließen"><ha-icon icon="mdi:close"></ha-icon></button></div><div class="list"></div></section></ha-card>`;
        this._card = root.querySelector("ha-card");
        this._cv = root.querySelector(".cv");
        this._gl = root.querySelector(".gl");
        this._ctx = this._cv.getContext("2d");
        this._panel = root.querySelector(".panel");
        this._list = root.querySelector(".list");
        root.querySelector(".x").onclick = () => this._leave();
        this._card.addEventListener("pointerdown", () => this._touch(), true);
        this._card.addEventListener("keydown", (e) => { this._touch(); if (e.key === "Escape") this._leave(); });
        this._bindCanvas();
      }
      const [side, edge] = String(this._config.ecke ?? "rechts-oben").split("-");
      this._side = side === "links" ? "l" : "r";
      this._panel.className = `panel ${this._side} ${edge === "unten" ? "u" : "o"}`;
      this._card.classList.toggle("voll", !!this._config.voll);
      this._card.style.setProperty("--rb-h", this._config.voll ? "calc(100dvh - var(--header-height,56px) - 16px)" : `${this._config.hoehe ?? 480}px`);
    }

    async _load() {
      const job = (this._job = {});
      let floors = null, source = "plan";
      if (this._config.grundriss) floors = this._fromConfig(this._config.grundriss);
      else {
        try {
          const plan = this._config.plan;
          const { building } = await this._hass.callWS({ type: "neonplan3d/building/get", ...(plan && plan !== "main" ? { plan } : {}) });
          floors = this._fromNeonPlan(building);
          this._subscribe();
        } catch { /* NeonPlan ist nicht installiert */ }
        if (!floors?.length) { floors = this._fromAreas(); source = "raster"; }
      }
      if (job !== this._job) return;
      this._floors = floors;
      this._source = source;
      const want = String(this._config.etage ?? "").toLowerCase();
      const keep = this._floors.find((f) => f.id === this._floor?.id);
      this._floor = keep ?? this._floors.find((f) => f.name.toLowerCase() === want || f.id === want) ?? this._floors.find((f) => f.rooms.some((r) => r.walls)) ?? this._floors[0];
      this._room = this._floor?.rooms.find((r) => r.id === this._room?.id) ?? null;
      this._link();
      this._tabs();
      this._refresh();
      this._resize();
      this._mountNeo();
    }

    /* ---------- Die 3D-Ansicht von NeonPlan ---------- */

    /** Bettet die Karte von NeonPlan 3D ein; ohne sie (oder nach einem Umbau dort) bleibt das eigene Modell. */
    async _mountNeo() {
      const box = this.shadowRoot.querySelector(".neo");
      if (this._source !== "plan" || this._config.grundriss || this._config.ansicht !== "neonplan") {
        box.replaceChildren();
        this._neo = null;
        this._card.classList.remove("has-neo");
        return this._resize();
      }
      if (this._neo) return this._syncNeo();
      const job = (this._neoJob = {});
      const known = await Promise.race([customElements.whenDefined("neonplan3d-card").then(() => true), new Promise((r) => setTimeout(() => r(false), 8000))]);
      if (!known || job !== this._neoJob || this._neo) return;
      let neo;
      try {
        neo = document.createElement("neonplan3d-card");
        if (!("_roomId" in neo)) return;
        neo.setConfig(this._neoConfig());
      } catch (err) { return void console.warn("Raumblick: NeonPlan-Ansicht nicht verfügbar", err); }
      this._neoFloor = this._floor.id;
      neo.hass = this._hass;
      const follow = () => setTimeout(() => this._followNeo(), 0);
      for (const type of ["room-tap", "floor-tap", "back", "close"]) neo.addEventListener(type, follow);
      this._neo = neo;
      box.replaceChildren(neo);
      this._card.classList.add("has-neo");
      await neo.updateComplete;
      // NeonPlan lässt Platz für seine eigene Geräteliste; an ihrer Stelle steht die von Raumblick
      const css = document.createElement("style");
      css.textContent = "ha-card{border:0!important;border-radius:0!important;box-shadow:none!important}.fp3d-card-body{height:100%!important}.fp3d-card-panel,.fp3d-card-full{display:none!important}";
      neo.shadowRoot?.append(css);
      this._syncNeo();
    }

    _neoConfig() {
      return { type: "custom:neonplan3d-card", height: 480, markers: "none", central: false, walk: false, scenes: false, controls: false,
        ...(this._config.plan ? { plan: this._config.plan } : {}), ...(this._config.neonplan ?? {}), floor: this._floor.id, floor_thumbs: false, room_panel: true };
    }

    /** Raumblick -> NeonPlan: Etage und Raum. */
    _syncNeo() {
      const neo = this._neo;
      if (!neo) return;
      const config = JSON.stringify(this._neoConfig());
      if (config !== this._neoSent) { this._neoSent = config; neo.setConfig(JSON.parse(config)); }
      const id = this._room?.id ?? null;
      if (neo._roomId !== id) neo._roomId = id;
    }

    /** NeonPlan -> Raumblick: In der 3D-Ansicht wurde ein Raum angetippt oder verlassen. */
    _followNeo() {
      const id = this._neo?._roomId ?? null;
      if (id === (this._room?.id ?? null)) return;
      const room = this._floor.rooms.find((r) => r.id === id);
      if (room) this._enter(room); else this._leave();
    }

    _subscribe() {
      if (this._unsub || this._config?.grundriss || !this._hass?.connection?.subscribeMessage) return;
      const plan = this._config?.plan;
      let first = true;
      this._unsub = this._hass.connection.subscribeMessage(() => { if (first) first = false; else this._load(); },
        { type: "neonplan3d/building/subscribe", ...(plan && plan !== "main" ? { plan } : {}) });
      this._unsub.catch(() => {});
      setTimeout(() => { first = false; }, 1500);
    }

    /* ---------- Grundriss ---------- */

    _fromNeonPlan(b) {
      const lights = (m) => [...new Set(Object.values(m).filter((v) => typeof v === "string" && /^light\./.test(v)))];
      return (b?.floors ?? []).map((f) => {
        const rooms = (f.rooms ?? []).filter((r) => r.points?.length > 2).map((r) => ({
          id: r.id, name: r.name, area: r.area_id, pts: r.points, walls: true, floor: r.floor_material, heights: r.wall_heights ?? [],
          hidden: r.hidden ?? [], extra: r.panel ?? [], openings: (f.openings ?? []).filter((o) => o.room_id === r.id && !o.wall),
        }));
        this._shareWalls(rooms);
        const outside = (f.outdoor ?? []).filter((o) => o.area_id && o.points?.length > 2).map((o) => ({
          id: o.id, name: o.name || null, area: o.area_id, pts: o.points, walls: false, heights: [], hidden: o.hidden ?? [], extra: o.panel ?? [], openings: [],
        }));
        return {
          id: f.id,
          name: f.name || "Etage",
          rooms: [...rooms, ...outside],
          free: (f.walls ?? []).filter((w) => w.a && w.b).map((w) => ({ a: w.a, b: w.b, h: Math.min(w.height ?? 2.5, 2.5), t: w.thickness ?? 0.1 })),
          spots: [
            ...(f.placements ?? []).map((p) => ({ id: p.entity_id, x: p.x, z: p.z, y: p.y, type: { floor: "lamp_floor", table: "lamp_table", wall: "lamp_wall" }[p.mount] })),
            ...(f.furniture ?? []).flatMap((m) => lights(m).map((id) => ({ id, x: m.x, z: m.z, y: m.mount_y, w: m.w, type: m.type, rot: ((m.rotation || 0) * Math.PI) / 180 }))),
          ],
          boxes: (f.furniture ?? []).filter((m) => m.w > 0 && m.d > 0 && m.h > 0 && !m.show_if && !lights(m).length && rooms.some((r) => inside([m.x, m.z], r.pts)))
            .map((m) => ({ type: m.type, x: m.x, y: m.mount_y ?? 0, z: m.z, w: m.w, d: m.d, h: m.h, rot: ((m.rotation || 0) * Math.PI) / 180 })),
        };
      }).filter((f) => f.rooms.length);
    }

    /** Zwei Räume teilen sich eine Wand: Türen, Fenster und offene Stücke des einen gelten auch für den anderen. */
    _shareWalls(rooms) {
      const edge = (r, i) => {
        const a = r.pts[i], b = r.pts[(i + 1) % r.pts.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        return { a, len, u: [(b[0] - a[0]) / len, (b[1] - a[1]) / len], b };
      };
      const own = rooms.map((r) => r.openings.slice());
      const foot = (e, p) => { const x = p[0] - e.a[0], z = p[1] - e.a[1]; return { t: x * e.u[0] + z * e.u[1], off: Math.abs(x * e.u[1] - z * e.u[0]) }; };
      rooms.forEach((r, ri) => r.pts.forEach((_, i) => {
        const e = edge(r, i);
        rooms.forEach((q, qi) => q !== r && q.pts.forEach((__, j) => {
          const g = edge(q, j);
          if (Math.abs(e.u[0] * g.u[1] - e.u[1] * g.u[0]) > 0.05 || foot(e, g.a).off > 0.2) return;
          for (const o of own[qi].filter((o) => o.edge === j)) {
            const { t } = foot(e, [g.a[0] + g.u[0] * o.offset, g.a[1] + g.u[1] * o.offset]);
            if (t > 0 && t < e.len) r.openings.push({ ...o, edge: i, offset: t });
          }
          if (q.heights[j] === 0) {
            const [t0, t1] = [foot(e, g.a).t, foot(e, g.b).t].sort((x, y) => x - y), lo = Math.max(0, t0), hi = Math.min(e.len, t1);
            if (hi - lo > 0.05) r.openings.push({ type: "gap", edge: i, offset: (lo + hi) / 2, width: hi - lo });
          }
        }));
      }));
    }

    _rect(id, name, area, x, z, w, d) {
      return { id, name, area, pts: [[x, z], [x + w, z], [x + w, z + d], [x, z + d]], walls: true, heights: [], hidden: [], extra: [], openings: [] };
    }

    _fromConfig(list) {
      const floors = new Map();
      list.forEach((r, i) => {
        const name = String(r.etage ?? "Zuhause");
        if (!floors.has(name)) floors.set(name, { id: name, name, rooms: [], spots: [], boxes: [], free: [] });
        floors.get(name).rooms.push(this._rect(`g${i}`, r.name ?? null, r.bereich ?? null, +r.x || 0, +r.y || 0, +r.breite || 3, +r.tiefe || 3));
      });
      return [...floors.values()];
    }

    _fromAreas() {
      const { areas = {}, floors = {} } = this._hass;
      const all = Object.values(floors).sort((a, b) => (a.level ?? 99) - (b.level ?? 99));
      const groups = all.length ? all : [{ floor_id: null, name: "Zuhause" }];
      return groups.map((f) => {
        const own = Object.values(areas).filter((a) => !all.length || a.floor_id === f.floor_id);
        const cols = Math.ceil(Math.sqrt(own.length)), width = cols * 4;
        const rooms = own.map((a, i) => {
          const row = Math.floor(i / cols), n = Math.min(cols, own.length - row * cols), w = width / n;
          return this._rect(a.area_id, null, a.area_id, (i % cols) * w, row * 3.4, w, 3.4);
        });
        return { id: f.floor_id ?? "haus", name: f.name, rooms, spots: [], boxes: [], free: [] };
      }).filter((f) => f.rooms.length);
    }

    /* ---------- Geräte je Raum ---------- */

    _link() {
      const { entities = {}, devices = {}, areas = {}, states } = this._hass;
      const hide = new Set(this._config.ausblenden ?? []);
      const byArea = {}, plugs = new Set(), mains = new Set();
      for (const e of Object.values(entities)) {
        const area = e.area_id || devices[e.device_id]?.area_id;
        if (area) (byArea[area] ??= []).push(e);
        if (e.device_id && domainOf(e.entity_id) === "switch" && states[e.entity_id]?.attributes.device_class === "outlet") plugs.add(e.device_id);
        if (area && e.platform === "hue" && domainOf(e.entity_id) === "light") mains.add(area);
      }
      this._watch = [];
      this._linked = (this._linked ?? 0) + 1;
      const given = Object.entries(this._config.bereiche ?? {}).map(([k, v]) => [k.toLowerCase(), v]);
      const areaOf = (room) => {
        const name = (room.name ?? "").toLowerCase();
        return areas[given.find(([k]) => k === name || k === room.id)?.[1]] ?? areas[room.area] ?? (name && Object.values(areas).find((a) => a.name.toLowerCase() === name)) ?? undefined;
      };
      // Steht ein Gerät im Plan, gehört es in den Raum, in dem es steht. Der Rest eines Bereichs, den sich mehrere
      // Räume teilen, geht an den gleichnamigen Raum, sonst an den größten.
      const home = new Map(), main = new Map();
      const size2 = (r) => Math.abs(r.pts.reduce((q, [x, z], i) => { const [u, w] = r.pts[(i + 1) % r.pts.length]; return q + x * w - u * z; }, 0));
      for (const f of this._floors) for (const r of f.rooms) {
        for (const p of f.spots) if (inside([p.x, p.z], r.pts)) home.has(p.id) ? home.get(p.id).add(r) : home.set(p.id, new Set([r]));
        const a = areaOf(r);
        if (!a) continue;
        const score = size2(r) + ((r.name ?? "").toLowerCase() === a.name.toLowerCase() ? 1e6 : 0);
        if (!main.has(a.area_id) || score > main.get(a.area_id).score) main.set(a.area_id, { r, score });
      }
      for (const floor of this._floors) {
        for (const room of floor.rooms) {
          const area = areaOf(room);
          // von Hand zugeordnete Räume heißen wie ihr Bereich ("Zimmer 1" -> "Zimmer G")
          const mapped = given.some(([k]) => k === (room.name ?? "").toLowerCase() || k === room.id);
          room.label = (mapped && area?.name) || room.name || area?.name || "Raum";
          room.mid ??= centroid(room.pts);
          const entries = byArea[area?.area_id] ?? [];
          const free = (id) => !hide.has(id) && !room.hidden.includes(id) && states[id];
          const auto = entries.filter((e) => !e.hidden && !e.entity_category && free(e.entity_id) && (home.has(e.entity_id) ? home.get(e.entity_id).has(room) : main.get(area.area_id).r === room));
          const placed = floor.spots.filter((s) => inside([s.x, s.z], room.pts)).map((s) => s.id);
          const more = [...room.extra, ...(this._config.zusatz?.[area?.area_id] ?? []), ...placed.filter((id) => DOMAINS.includes(domainOf(id)) || domainOf(id) === "switch")];
          const ids = [...new Set([...auto.map((e) => e.entity_id).filter((id) => DOMAINS.includes(domainOf(id))), ...more.filter((id) => free(id) && [...DOMAINS, "switch", "input_boolean"].includes(domainOf(id)))])];
          // Wandschalter, der nur den Strom für Hue-Lampen gibt: leuchtet nicht selbst und bleibt bei "Alle aus" an
          room.feeds = new Set(ids.filter((id) => mains.has(area?.area_id) && domainOf(id) === "light" && entities[id]?.platform !== "hue"
            && (states[id].attributes.supported_color_modes ?? ["onoff"]).every((m) => m === "onoff") && !plugs.has(entities[id]?.device_id)));
          const seen = new Map();
          room.items = ids.filter((id) => {
            if (domainOf(id) !== "media_player") return true;
            const key = states[id].attributes.friendly_name; // derselbe Lautsprecher aus mehreren Integrationen
            if (seen.has(key)) return false;
            seen.set(key, id);
            return true;
          }).sort((a, b) => this._rank(room, a) - this._rank(room, b));
          room.scenes = auto.map((e) => e.entity_id).filter((id) => domainOf(id) === "scene");
          const temps = auto.map((e) => e.entity_id).filter((id) => domainOf(id) === "sensor" && states[id].attributes.device_class === "temperature");
          room.temp = temps.length && temps.length <= 2 ? temps[0] : null;
          room.contacts = auto.map((e) => e.entity_id).filter((id) => domainOf(id) === "binary_sensor" && ["window", "door", "garage_door"].includes(states[id].attributes.device_class));
          const lamps = room.items.filter((id) => domainOf(id) === "light" && !room.feeds.has(id));
          const size = Math.min(...[0, 1].map((k) => Math.max(...room.pts.map((p) => p[k])) - Math.min(...room.pts.map((p) => p[k]))));
          room.lights = lamps;
          room.lamps = lamps.flatMap((id, i) => {
            const at = floor.spots.filter((s) => s.id === id && inside([s.x, s.z], room.pts));
            if (at.length) return at.map((s) => ({ id, x: s.x, z: s.z, spot: s }));
            const a = (i / lamps.length) * Math.PI * 2, r = lamps.length > 1 ? size * 0.24 : 0;
            const p = [room.mid[0] + Math.cos(a) * r, room.mid[1] + Math.sin(a) * r];
            return inside(p, room.pts) ? { id, x: p[0], z: p[1] } : { id, x: room.mid[0], z: room.mid[1] };
          });
          this._watch.push(...room.items, ...room.scenes, ...room.contacts, ...(room.temp ? [room.temp] : []), ...room.items.flatMap((id) => states[id].attributes.is_hue_group ? states[id].attributes.entity_id ?? [] : []));
        }
      }
      if (this._room) this._openPanel();
    }

    _rank(room, id) {
      return (this._gone(id) ? 100 : 0) + (room.feeds.has(id) ? 10 : 0) + DOMAINS.concat("switch", "input_boolean").indexOf(domainOf(id));
    }

    _gone(id) {
      const st = this._hass.states[id];
      if (!st || st.state === "unavailable") return true;
      const members = st.attributes.is_hue_group && st.attributes.entity_id;
      return !!members?.length && members.every((m) => this._hass.states[m]?.state === "unavailable");
    }

    _isOn(id) {
      if (this._gone(id)) return false;
      const w = this._wait.get(id);
      if (w) return w.on;
      return this._hass.states[id].state === "on";
    }

    _color(id) {
      const a = this._hass.states[id]?.attributes ?? {};
      if (Array.isArray(a.rgb_color)) return a.rgb_color;
      return [255, 200, 113];
    }

    _lampsOn(room) { return room.lights.filter((id) => this._isOn(id)); }

    /* ---------- Bedienung ---------- */

    _call(domain, service, id, data = {}) {
      return this._hass.callService(domain, service, { entity_id: id, ...data });
    }

    _set(ids, on) {
      for (const id of ids) {
        const token = {};
        this._wait.set(id, { on, token });
        const done = () => { if (this._wait.get(id)?.token === token) { this._wait.delete(id); this._refresh(); } };
        setTimeout(done, 2500);
        this._call(domainOf(id), on ? "turn_on" : "turn_off", id)?.catch?.(done);
      }
      this._refresh();
    }

    _toggle(id) { if (!this._gone(id)) this._set([id], !this._isOn(id)); }

    _info(id) { this.dispatchEvent(new CustomEvent("hass-more-info", { detail: { entityId: id }, bubbles: true, composed: true })); }

    _touch() {
      clearTimeout(this._idle);
      const s = +this._config.zurueck_nach || 0;
      if (s > 0) this._idle = setTimeout(() => this._leave(), s * 1000);
    }

    _enter(room) {
      this._room = room;
      this._openPanel();
      this._refresh();
      this._fly();
    }

    _leave() {
      if (!this._room) return;
      this._room = null;
      this._card.classList.remove("open");
      this._cam.yaw = ((this._cam.yaw + Math.PI) % (2 * Math.PI)) - Math.PI;
      this._refresh();
      this._fly({ yaw: HOME.yaw, pitch: HOME.pitch });
    }

    _tabs() {
      const top = this.shadowRoot.querySelector(".top");
      top.replaceChildren();
      const back = document.createElement("button");
      back.className = "back";
      back.append(this._icon("mdi:arrow-left"), "Übersicht");
      back.onclick = () => this._leave();
      top.append(back);
      this._floorTabs = this._floors.map((f) => {
        const b = document.createElement("button"), n = document.createElement("i");
        b.className = "floor";
        b.append(f.name, n);
        b.onclick = () => { this._floor = f; this._room = null; this._card.classList.remove("open"); this._roomNav(); this._refresh(); this._fly(HOME, true); };
        top.append(b);
        return { f, b, n };
      });
      this.shadowRoot.querySelector(".hint").textContent = this._source === "raster"
        ? "Vorläufiges Raster aus deinen Bereichen. Zeichne den Grundriss in NeonPlan 3D, dann erscheint er hier."
        : "Raum antippen, seitlich wischen zum Drehen";
      this._roomNav();
    }

    _roomNav() {
      const nav = this.shadowRoot.querySelector(".rooms");
      nav.replaceChildren(...(this._floor?.rooms ?? []).map((r) => {
        const b = document.createElement("button");
        b.textContent = r.label;
        b.onclick = () => this._enter(r);
        return b;
      }));
    }

    _icon(name) { const i = document.createElement("ha-icon"); i.setAttribute("icon", name); return i; }

    /* ---------- Geräteliste in der Ecke ---------- */

    _openPanel() {
      const room = this._room, el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
      const top = this._shown === room.id ? this._list.scrollTop : 0;
      this._shown = room.id;
      this._card.classList.add("open");
      this.shadowRoot.querySelector(".head h2").textContent = room.label;
      this._list.replaceChildren();
      this._rows = [];

      if (room.lights.length > 1) {
        const bar = el("div", "chips"), on = el("button", "", "Alle an"), off = el("button", "", "Alle aus");
        on.onclick = () => this._set([...room.feeds, ...room.lights].filter((id) => !this._gone(id)), true);
        off.onclick = () => this._set(room.lights.filter((id) => !this._gone(id)), false);
        bar.append(on, off);
        this._list.append(bar);
      }
      for (const id of room.items) this._list.append(this._row(room, id, el));
      if (room.scenes.length) {
        const bar = el("div", "chips");
        for (const id of room.scenes) {
          const full = this._hass.states[id].attributes.friendly_name ?? id;
          const b = el("button", "", full.toLowerCase().startsWith(room.label.toLowerCase() + " ") ? full.slice(room.label.length + 1) : full);
          b.onclick = () => this._call("scene", "turn_on", id);
          bar.append(b);
        }
        this._list.append(bar);
      }
      const open = el("p", "note");
      this._list.append(open);
      this._rows.push(() => {
        const names = room.contacts.filter((id) => this._hass.states[id]?.state === "on").map((id) => this._hass.states[id].attributes.friendly_name);
        open.textContent = names.length ? `Offen: ${names.join(", ")}` : room.items.length || room.scenes.length ? "" : "In diesem Raum gibt es noch keine Lampen oder Geräte.";
        open.hidden = !open.textContent;
      });
      this._list.scrollTop = top;
    }

    _row(room, id, el) {
      const d = domainOf(id), feed = room.feeds.has(id), lamp = d === "light" && !feed;
      const row = el("div", "row"), line = el("div", "line"), main = el("button", "main"), txt = el("span", "txt"), b = el("b"), small = el("small");
      const icon = this._icon(ICON.light);
      txt.append(b, small);
      main.append(icon, txt);
      line.append(main);
      row.append(line);
      const st = () => this._hass.states[id];
      const act = (name, label, fn) => { const x = el("button", "act"); x.append(this._icon(name)); x.setAttribute("aria-label", label); x.onclick = fn; line.append(x); return x; };
      const slider = (cls, label, min, max, read, write) => {
        const i = el("input", cls);
        Object.assign(i, { type: "range", min, max });
        i.setAttribute("aria-label", label);
        i.oninput = () => { i._drag = true; i.style.setProperty("--p", `${((i.value - min) / (max - min)) * 100}%`); if (cls !== "k") small.textContent = `${i.value} %`; };
        i.onchange = () => { write(+i.value); setTimeout(() => { i._drag = false; }, 1500); };
        row.append(i);
        return () => { if (i._drag) return; const v = read(); i.value = v; i.style.setProperty("--p", `${((v - min) / (max - min)) * 100}%`); };
      };
      const syncs = [];

      if (["light", "switch", "input_boolean", "fan"].includes(d)) {
        const sw = el("span", "sw");
        main.append(sw);
        sw.style.marginLeft = "auto";
        main.onclick = () => this._toggle(id);
        const modes = st().attributes.supported_color_modes ?? [];
        if (lamp && modes.some((m) => m !== "onoff")) {
          const dim = slider("", "Helligkeit", 1, 100, () => Math.round(((st().attributes.brightness ?? 0) / 255) * 100), (v) => this._call("light", "turn_on", id, { brightness_pct: v }));
          const dimEl = row.lastChild;
          let warmEl = null;
          if (modes.includes("color_temp")) {
            const lo = st().attributes.min_color_temp_kelvin ?? 2200, hi = st().attributes.max_color_temp_kelvin ?? 6500;
            syncs.push(slider("k", "Lichtfarbe von warm bis kalt", lo, hi, () => st().attributes.color_temp_kelvin ?? lo, (v) => this._call("light", "turn_on", id, { color_temp_kelvin: v })));
            warmEl = row.lastChild;
          }
          syncs.push(dim, () => { const on = this._isOn(id); dimEl.hidden = !on; dimEl.style.display = on ? "" : "none"; if (warmEl) warmEl.style.display = on ? "" : "none"; });
        }
        if (lamp && modes.some((m) => ["hs", "rgb", "rgbw", "rgbww", "xy"].includes(m))) act("mdi:palette", "Farbe wählen", () => this._info(id));
      } else if (d === "cover") {
        main.onclick = () => this._info(id);
        act("mdi:arrow-up", "Öffnen", () => this._call("cover", "open_cover", id));
        if ((st().attributes.supported_features ?? 0) & 8) act("mdi:stop", "Anhalten", () => this._call("cover", "stop_cover", id));
        act("mdi:arrow-down", "Schließen", () => this._call("cover", "close_cover", id));
      } else if (d === "climate") {
        main.onclick = () => this._info(id);
        const step = (k) => { const a = st().attributes; if (a.temperature != null) this._call("climate", "set_temperature", id, { temperature: clamp(a.temperature + k * (a.target_temp_step ?? 0.5), a.min_temp ?? 5, a.max_temp ?? 30) }); };
        if (st().attributes.temperature != null) { act("mdi:minus", "Kälter", () => step(-1)); act("mdi:plus", "Wärmer", () => step(1)); }
      } else if (d === "media_player") {
        main.onclick = () => this._info(id);
        const p = act("mdi:play", "Wiedergabe oder Pause", () => this._call("media_player", "media_play_pause", id));
        syncs.push(() => p.firstChild.setAttribute("icon", st().state === "playing" ? "mdi:pause" : "mdi:play"));
      } else main.onclick = () => this._info(id);

      this._rows.push(() => {
        const s = st();
        if (!s) return;
        const gone = this._gone(id), on = this._isOn(id) || (["cover", "media_player", "climate"].includes(d) && ["open", "playing", "heat", "cool", "auto", "heat_cool"].includes(s.state));
        row.className = `row${on ? " on" : ""}${gone ? " off" : ""}${this._wait.has(id) ? " wait" : ""}`;
        const c = lamp && on ? rgba(this._color(id), 1) : on ? "#8fd3ff" : "";
        c ? row.style.setProperty("--c", c) : row.style.removeProperty("--c");
        icon.setAttribute("icon", s.attributes.icon ?? (feed ? ICON.wall : ICON[d] ?? ICON.light));
        b.textContent = s.attributes.friendly_name ?? id;
        const bri = s.attributes.brightness;
        const word = this._hass.formatEntityState?.(s) ?? s.state;
        small.textContent = gone ? (lamp && room.feeds.size ? "Kein Strom oder nicht erreichbar" : "Nicht erreichbar")
          : feed ? `Wandschalter ${on ? "an" : "aus"}`
          : lamp ? (on ? (bri ? `${Math.round((bri / 255) * 100)} %` : "An") : "Aus")
          : d === "climate" && s.attributes.temperature != null ? `${s.attributes.temperature}° eingestellt`
          : d === "media_player" && s.attributes.media_title ? s.attributes.media_title : word;
        if (["light", "switch", "fan", "input_boolean"].includes(d)) main.setAttribute("aria-pressed", String(on));
        syncs.forEach((f) => f());
      });
      return row;
    }

    /* ---------- Aktualisieren ---------- */

    _refresh() {
      if (!this._floor || !this._hass) return;
      for (const { f, b, n } of this._floorTabs ?? []) {
        const on = f.rooms.reduce((sum, r) => sum + this._lampsOn(r).length, 0);
        b.setAttribute("aria-pressed", String(f === this._floor));
        n.textContent = on;
        n.style.display = on ? "" : "none";
        n.title = `${on} Lampen an`;
      }
      if (this._room) {
        this.shadowRoot.querySelector(".head span").textContent = this._temp(this._room) ?? "";
        this._rows.forEach((f) => f());
      }
      this._frame();
    }

    _temp(room) {
      const v = parseFloat(this._hass.states[room.temp]?.state);
      return Number.isFinite(v) ? `${v.toLocaleString("de-DE", { maximumFractionDigits: 1 })} °C` : null;
    }

    /* ---------- Kamera ---------- */

    _resize() {
      if (!this._cv) return;
      const w = this._card.clientWidth, h = this._card.clientHeight, r = Math.min(window.devicePixelRatio || 1, 2);
      if (!w || !h) return;
      for (const c of [this._cv, this._gl]) if (c.width !== Math.round(w * r) || c.height !== Math.round(h * r)) { c.width = Math.round(w * r); c.height = Math.round(h * r); }
      this._w = w; this._h = h; this._dpr = r;
      this._card.classList.toggle("slim", w < 620);
      this._fly({}, true);
    }

    /** Achsen der Kamera: Standort, Blickrichtung, rechts, oben. */
    _axes(c = this._cam) {
      const sy = Math.sin(c.yaw), cy = Math.cos(c.yaw), sp = Math.sin(c.pitch), cp = Math.cos(c.pitch);
      return { at: [c.x + sy * cp * c.dist, c.y + sp * c.dist, c.z + cy * cp * c.dist], f: [-sy * cp, -sp, -cy * cp], r: [cy, 0, -sy], u: [-sy * sp, cp, -cy * sp], F: 1.45 * Math.max(this._h, this._w * 0.7) };
    }

    _project(ax, c, x, y, z) {
      const d = [x - ax.at[0], y - ax.at[1], z - ax.at[2]], dot = (v) => d[0] * v[0] + d[1] * v[1] + d[2] * v[2], q = Math.max(0.05, dot(ax.f));
      return [c.ox + (ax.F * dot(ax.r)) / q, c.oy - (ax.F * dot(ax.u)) / q, q];
    }

    _view(over = {}) {
      const open = !!this._room, slim = this._w < 620;
      const cam = { yaw: this._cam.yaw, pitch: this._cam.pitch, ...over, ox: 0, oy: 0 };
      const pts = open ? this._room.pts : this._floor.rooms.flatMap((r) => r.pts), tops = this._floor.rooms.some((r) => r.walls) ? WALL_H : 0.5;
      const box = { l: 14, t: 62, r: 14, b: open ? 24 : 34 };
      if (open && slim) box.b = Math.min(this._h * 0.52, this._panel.offsetHeight || this._h * 0.45) + 14;
      else if (open) box[this._side] += 312;
      const xs = pts.map((p) => p[0]), zs = pts.map((p) => p[1]);
      cam.x = (Math.min(...xs) + Math.max(...xs)) / 2; cam.z = (Math.min(...zs) + Math.max(...zs)) / 2; cam.y = open ? 0.9 : 1;
      const aw = Math.max(60, this._w - box.l - box.r), ah = Math.max(60, this._h - box.t - box.b);
      const frame = (dist) => { cam.dist = dist; const ax = this._axes(cam), q = pts.flatMap(([x, z]) => [this._project(ax, cam, x, 0, z), this._project(ax, cam, x, tops, z)]), X = q.map((p) => p[0]), Y = q.map((p) => p[1]); return { x0: Math.min(...X), x1: Math.max(...X), y0: Math.min(...Y), y1: Math.max(...Y) }; };
      const reach = Math.max(...xs) - Math.min(...xs) + Math.max(...zs) - Math.min(...zs);
      let lo = reach * 0.6 + 2, hi = reach * 12 + 30;
      for (let i = 0; i < 26; i++) { const m = (lo + hi) / 2, b = frame(m); if (b.x1 - b.x0 > aw || b.y1 - b.y0 > ah) lo = m; else hi = m; }
      if (open) hi = Math.max(hi, 7);
      const b = frame(hi);
      cam.ox = box.l + aw / 2 - (b.x0 + b.x1) / 2; cam.oy = box.t + ah / 2 - (b.y0 + b.y1) / 2;
      return cam;
    }

    _fly(over = {}, now = false) {
      if (!this._floor || (!this._w && !this._neo)) return;
      if (this._neo) return this._syncNeo();
      const to = this._view(over);
      if (now || !this._cam.dist || matchMedia("(prefers-reduced-motion:reduce)").matches) { this._cam = to; this._trip = null; }
      else this._trip = { from: { ...this._cam }, to, at: performance.now(), ms: 850 };
      this._frame();
    }

    _frame() { if (!this._neo) this._raf ||= requestAnimationFrame((t) => { this._raf = 0; this._tick(t); }); }

    _tick(t) {
      let more = false;
      if (!this._floor || !this._w) return;
      if (this._trip) {
        const { from, to, at, ms } = this._trip, k = clamp((t - at) / ms, 0, 1), e = ease(k);
        for (const key of Object.keys(to)) this._cam[key] = key === "dist" ? from.dist * (to.dist / from.dist) ** e : mix(from[key], to[key], e);
        if (k < 1) more = true; else this._trip = null;
      }
      for (const r of this._floor.rooms) {
        const goal = !this._room || this._room === r ? 1 : 0.25, now = r.vis ?? goal;
        r.vis = Math.abs(goal - now) < 0.02 ? goal : mix(now, goal, 0.16);
        if (r.vis !== goal) more = true;
        for (const l of r.lamps ?? []) {
          const want = this._isOn(l.id) ? clamp((this._hass.states[l.id].attributes.brightness ?? 220) / 255, 0.25, 1) : 0;
          const g = this._glow.get(l.id) ?? { v: want, c: this._color(l.id) };
          if (want) g.c = this._color(l.id);
          g.v = Math.abs(want - g.v) < 0.02 ? want : mix(g.v, want, 0.2);
          if (g.v !== want) more = true;
          this._glow.set(l.id, g);
        }
      }
      if (this._draw()) more = true;
      if (more) this._frame();
    }

    _pt(x, y, z) { return this._project(this._axes(), this._cam, x, y, z); }

    _ground(px, py) {
      const ax = this._axes(), a = (px - this._cam.ox) / ax.F, b = -(py - this._cam.oy) / ax.F, d = [0, 1, 2].map((i) => ax.f[i] + ax.r[i] * a + ax.u[i] * b);
      if (d[1] >= -1e-4) return [1e6, 1e6];
      const t = -ax.at[1] / d[1];
      return [ax.at[0] + d[0] * t, ax.at[2] + d[2] * t];
    }

    _depth(x, z) { return x * Math.sin(this._cam.yaw) + z * Math.cos(this._cam.yaw); }

    /* ---------- Zeichnen ---------- */

    _style() { return STYLES[this._config.stil] ? this._config.stil : "neon"; }

    _draw() {
      try { this._scene ??= new Scene(this._gl); }
      catch (err) {
        if (!this._noGl) { this._noGl = true; console.warn("Raumblick:", err); const h = this.shadowRoot.querySelector(".hint"); h.textContent = "Dieses Gerät kann die 3D-Ansicht nicht zeigen."; }
        return false;
      }
      const key = this._floor.id + this._style() + this._linked;
      if (this._built !== key) { this._built = key; this._scene.build(this._floor, this._style()); }
      const c = this._cam, ax = this._axes(), { _w: w, _h: h } = this, near = 0.1, far = c.dist * 3 + 60;
      const row = (v) => [v[0], v[1], v[2], -(v[0] * ax.at[0] + v[1] * ax.at[1] + v[2] * ax.at[2])], R = row(ax.r), U = row(ax.u), Z = row(ax.f);
      const X = R.map((v, i) => (2 * ax.F * v) / w + ((2 * c.ox) / w - 1) * Z[i]), Y = U.map((v, i) => (2 * ax.F * v) / h + (1 - (2 * c.oy) / h) * Z[i]);
      const D = Z.map((v, i) => ((far + near) / (far - near)) * v - (i === 3 ? (2 * far * near) / (far - near) : 0));
      const matrix = new Float32Array([0, 1, 2, 3].flatMap((i) => [X[i], Y[i], D[i], Z[i]]));
      const lights = [], halos = [];
      for (const r of this._floor.rooms) for (const l of r.lamps ?? []) {
        const { v, c: col } = this._glow.get(l.id) ?? { v: 0, c: [255, 200, 113] }, share = r.lamps.filter((o) => o.id === l.id).length;
        l.show = v ? col.map((q) => mix(0.32, mix(q / 255, 1, 0.45), v)) : this._style() === "neon" ? [0.24, 0.31, 0.5] : [0.62, 0.6, 0.57];
        if (r.vis < 1) l.show = l.show.map((q) => q * (0.3 + 0.7 * r.vis));
        const [x, y] = this._pt(l.x, l.y ?? 1.8, l.z);
        l.hit = [x, y];
        if (!v) continue;
        lights.push({ p: [l.x, l.y ?? 1.8, l.z], c: col.map((q) => ((q / 255) * (this._style() === "neon" ? 3.6 : 2.2) * v) / Math.sqrt(share)), g: r.group ?? 0, own: r === this._room });
        halos.push({ x, y, v: v * (0.25 + 0.75 * (r.vis ?? 1)), c: col });
      }
      lights.sort((a, b) => b.own - a.own);
      const more = this._scene.draw({ matrix, lights, toCam: [Math.sin(c.yaw), Math.cos(c.yaw)], focus: this._room, vis: (r) => clamp(((r.vis ?? 1) - 0.25) / 0.75, 0, 1) });
      const g = this._ctx, rad = clamp((ax.F / c.dist) * 0.55, 14, 90);
      g.setTransform(this._dpr, 0, 0, this._dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      for (const { x, y, v, c: col } of halos) { const q = g.createRadialGradient(x, y, 0, x, y, rad); q.addColorStop(0, rgba(col, 0.5 * v)); q.addColorStop(0.35, rgba(col, 0.16 * v)); q.addColorStop(1, rgba(col, 0)); g.fillStyle = q; g.fillRect(x - rad, y - rad, rad * 2, rad * 2); }
      this._labels();
      return more;
    }

    _labels() {
      const g = this._ctx, light = this._style() !== "neon";
      g.textAlign = "center"; g.textBaseline = "middle";
      const used = [];
      for (const r of this._room ? [] : [...this._floor.rooms].sort((a, b) => this._depth(...b.mid) - this._depth(...a.mid))) {
        const [x, y] = this._pt(r.mid[0], 0.05, r.mid[1]), size = this._w < 620 ? 12.5 : 14.5;
        g.font = `600 ${size}px Roboto,system-ui,sans-serif`;
        const temp = this._temp(r), words = r.label.split(/ |(?<=\/)/);
        const lines = g.measureText(r.label).width > 92 && words.length > 1 ? [words.slice(0, -1).join(" "), words.at(-1)] : [r.label];
        const w = Math.max(...lines.map((t) => g.measureText(t).width), 0) + 16, h = lines.length * (size + 3) + (temp ? size + 2 : 0) + 8;
        const box = { x: clamp(x - w / 2, 4, this._w - w - 4), y: y - h / 2, w, h };
        for (let i = 0; i < 40 && used.some((u) => box.x < u.x + u.w + 2 && u.x < box.x + box.w + 2 && box.y < u.y + u.h + 2 && u.y < box.y + box.h + 2); i++) box.y -= 4;
        used.push(box);
        g.globalAlpha = r.vis ?? 1;
        g.fillStyle = light ? "rgba(28,25,23,.78)" : "rgba(9,15,32,.78)";
        g.beginPath(); g.roundRect(box.x, box.y, w, h, 9); g.fill();
        g.fillStyle = "#f4f8fb";
        let ty = box.y + 4 + (size + 3) / 2;
        const cx = box.x + w / 2;
        for (const t of lines) { g.fillText(t, cx, ty); ty += size + 3; }
        if (temp) { g.font = `400 ${size - 1}px Roboto,system-ui,sans-serif`; g.fillStyle = light ? "#ddd3c6" : "#a9c4e8"; g.fillText(temp, cx, ty); }
      }
      g.globalAlpha = 1;
    }

    /* ---------- Tippen, Drehen, Zoomen ---------- */

    _bindCanvas() {
      const cv = this._cv, at = (e) => { const b = cv.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
      const spread = () => { const [a, b] = [...this._pointers.values()]; return Math.hypot(a[0] - b[0], a[1] - b[1]); };
      cv.addEventListener("pointerdown", (e) => {
        this._pointers.set(e.pointerId, at(e));
        try { cv.setPointerCapture(e.pointerId); } catch { /* Zeiger schon weg */ }
        if (this._pointers.size === 1) this._down = { p: at(e), moved: false, yaw: this._cam.yaw, pitch: this._cam.pitch };
        else if (this._pointers.size === 2) { this._down = { moved: true }; this._pinch = { d: spread(), s: this._cam.dist }; }
      });
      cv.addEventListener("pointermove", (e) => {
        if (!this._pointers.has(e.pointerId)) return;
        const p = at(e), d = this._down;
        this._pointers.set(e.pointerId, p);
        if (this._pinch && this._pointers.size === 2) { this._trip = null; this._cam.dist = clamp((this._pinch.s * this._pinch.d) / spread(), 4, 90); return this._frame(); }
        if (!d?.p) return;
        const dx = p[0] - d.p[0], dy = p[1] - d.p[1];
        if (!d.moved && Math.hypot(dx, dy) < 8) return;
        d.moved = true;
        this._trip = null;
        this._cam.yaw = d.yaw - dx * 0.007;
        this._cam.pitch = clamp(d.pitch + (e.pointerType === "mouse" || this._config.voll ? dy * 0.005 : 0), 0.3, 1.5);
        this._frame();
      });
      const up = (e) => {
        const tap = e.type === "pointerup" && this._pointers.size === 1 && this._down?.p && !this._down.moved;
        this._pointers.delete(e.pointerId);
        if (this._pointers.size < 2) this._pinch = null;
        if (tap) this._tap(at(e));
        if (!this._pointers.size) this._down = null;
      };
      cv.addEventListener("wheel", (e) => {
        if (!this._config.voll && !e.ctrlKey) return;
        e.preventDefault();
        this._trip = null;
        this._cam.dist = clamp(this._cam.dist * Math.exp(e.deltaY * 0.001), 4, 90);
        this._frame();
      }, { passive: false });
      cv.addEventListener("pointerup", up);
      cv.addEventListener("pointercancel", up);
    }

    _tap(p) {
      if (!this._floor) return;
      if (this._room) {
        const near = this._room.lamps.map((l) => ({ l, d: l.hit ? Math.hypot(l.hit[0] - p[0], l.hit[1] - p[1]) : 99 })).sort((a, b) => a.d - b.d)[0];
        if (near && near.d < 24) return this._toggle(near.l.id);
      }
      // Der kleinste getroffene Raum gewinnt (ein Raum kann in einer Außenfläche liegen)
      const area = (r) => Math.abs(r.pts.reduce((s, [x, z], i) => { const [u, w] = r.pts[(i + 1) % r.pts.length]; return s + x * w - u * z; }, 0));
      const hit = this._floor.rooms.filter((r) => inside(this._ground(...p), r.pts)).sort((a, b) => area(a) - area(b))[0];
      if (!hit) return this._leave();
      if (hit !== this._room) this._enter(hit);
    }
  }

  if (!customElements.get("raumblick-card")) {
    customElements.define("raumblick-card", RaumblickCard);
    (window.customCards ||= []).push({ type: "raumblick-card", name: "Raumblick", description: "3D-Grundriss: Raum antippen, hineinfliegen, Lampen in der Ecke schalten", preview: false });
    console.info(`Raumblick ${VERSION}`);
  }
})();
