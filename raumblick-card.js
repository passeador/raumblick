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
 *   bereiche:                  # Raum im Grundriss (Name) einem Home-Assistant-Bereich zuordnen
 *     Zimmer 1: zimmer_g
 *   plan: main                 # Id des NeonPlan-Grundrisses
 *   grundriss:                 # eigener Grundriss in Metern statt NeonPlan
 *     - { bereich: kuche, etage: Erdgeschoss, x: 0, y: 0, breite: 4, tiefe: 3 }
 */
(() => {
  const VERSION = "1.2.0";
  const WALL = 1.15; // gezeichnete Wandhöhe in m
  const LAMP = 1.75; // Höhe der Lampen in m
  const DOMAINS = ["light", "cover", "climate", "fan", "media_player", "lock"];
  const OFF = ["unavailable", "unknown"];
  const HOME = { yaw: -0.62, pitch: 0.92 };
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

  class RaumblickCard extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({ mode: "open" });
      this._floors = [];
      this._glow = new Map();
      this._rows = [];
      this._wait = new Map();
      this._cam = { ...HOME, s: 30, x: 0, z: 0, ox: 0, oy: 0 };
      this._pointers = new Map();
    }

    static getStubConfig() { return { hoehe: 480, ecke: "rechts-oben" }; }

    static getConfigForm() {
      return {
        schema: [
          { name: "hoehe", selector: { number: { min: 260, max: 1400, step: 10, mode: "box", unit_of_measurement: "px" } } },
          { name: "voll", selector: { boolean: {} } },
          { name: "ecke", selector: { select: { mode: "dropdown", options: [
            { value: "rechts-oben", label: "Rechts oben" }, { value: "rechts-unten", label: "Rechts unten" },
            { value: "links-oben", label: "Links oben" }, { value: "links-unten", label: "Links unten" }] } } },
          { name: "etage", selector: { text: {} } },
          { name: "zurueck_nach", selector: { number: { min: 0, max: 600, step: 5, mode: "box", unit_of_measurement: "s" } } },
          { name: "ausblenden", selector: { entity: { multiple: true } } },
        ],
        computeLabel: (s) => ({ hoehe: "Höhe", voll: "Bis zum unteren Bildschirmrand", ecke: "Ecke für die Geräte", etage: "Etage beim Öffnen", zurueck_nach: "Zurück zur Übersicht nach", ausblenden: "Geräte ausblenden" })[s.name] ?? s.name,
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
        root.innerHTML = `<style>${CSS}</style><ha-card><canvas aria-hidden="true"></canvas><div class="top"></div>
          <p class="hint"></p><nav class="rooms" aria-label="Räume"></nav>
          <section class="panel" aria-live="off"><div class="head"><h2></h2><span></span><button class="x" aria-label="Schließen"><ha-icon icon="mdi:close"></ha-icon></button></div><div class="list"></div></section></ha-card>`;
        this._card = root.querySelector("ha-card");
        this._cv = root.querySelector("canvas");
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
          id: r.id, name: r.name, area: r.area_id, pts: r.points, walls: true, heights: r.wall_heights ?? [],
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
          free: (f.walls ?? []).filter((w) => w.a && w.b).map((w) => ({ a: w.a, b: w.b, h: Math.min(w.height ?? WALL, WALL) })),
          spots: [
            ...(f.placements ?? []).map((p) => ({ id: p.entity_id, x: p.x, z: p.z })),
            ...(f.furniture ?? []).flatMap((m) => lights(m).map((id) => ({ id, x: m.x, z: m.z }))),
          ],
          // Lampen selbst, Hängendes und Galerien über Kopfhöhe würden den Raum nur verdecken
          boxes: (f.furniture ?? []).filter((m) => m.w > 0 && m.d > 0 && m.h > 0.1 && !m.show_if && !lights(m).length && (m.mount_y ?? 0) < 1 && !(m.h > 1.9 && m.w * m.d > 2.5)
            && rooms.some((r) => inside([m.x, m.z], r.pts))).map((m) => ({ x: m.x, z: m.z, w: m.w, d: m.d, h: Math.min(m.h, 1), rot: ((m.rotation || 0) * Math.PI) / 180 })),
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
            if (at.length) return at.map((s) => ({ id, x: s.x, z: s.z }));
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
      if (this._cv.width !== Math.round(w * r) || this._cv.height !== Math.round(h * r)) { this._cv.width = Math.round(w * r); this._cv.height = Math.round(h * r); }
      this._w = w; this._h = h; this._dpr = r;
      this._card.classList.toggle("slim", w < 620);
      this._fly({}, true);
    }

    _view(over = {}) {
      const cam = { yaw: this._cam.yaw, pitch: this._cam.pitch, ...over };
      const pts = this._room ? this._room.pts : this._floor.rooms.flatMap((r) => r.pts);
      const slim = this._w < 620, open = !!this._room;
      const box = { l: 24, t: 66, r: 24, b: 36 };
      if (open && slim) box.b = Math.min(this._h * 0.52, this._panel.offsetHeight || this._h * 0.45) + 16;
      else if (open) box[this._side] += 312;
      const co = Math.cos(cam.yaw), si = Math.sin(cam.yaw), sp = Math.sin(cam.pitch), cp = Math.cos(cam.pitch);
      const xs = [], ys = [];
      for (const [x, z] of pts) { const rx = x * co - z * si, rz = (x * si + z * co) * sp; xs.push(rx); ys.push(rz, rz - (open ? LAMP : WALL) * cp); }
      const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
      const aw = Math.max(60, this._w - box.l - box.r), ah = Math.max(60, this._h - box.t - box.b);
      cam.s = Math.min(aw / (x1 - x0), ah / (y1 - y0), 130) * (open ? 0.92 : 1);
      const mx = (x0 + x1) / 2, my = (y0 + y1) / 2 / sp;
      cam.x = mx * co + my * si; cam.z = -mx * si + my * co;
      cam.ox = box.l + aw / 2; cam.oy = box.t + ah / 2;
      return cam;
    }

    _fly(over = {}, now = false) {
      if (!this._floor || !this._w) return;
      const to = this._view(over);
      if (now || matchMedia("(prefers-reduced-motion:reduce)").matches) { this._cam = to; this._trip = null; }
      else this._trip = { from: { ...this._cam }, to, at: performance.now(), ms: 750 };
      this._frame();
    }

    _frame() { this._raf ||= requestAnimationFrame((t) => { this._raf = 0; this._tick(t); }); }

    _tick(t) {
      let more = false;
      if (this._trip) {
        const { from, to, at, ms } = this._trip, k = clamp((t - at) / ms, 0, 1), e = ease(k);
        for (const key of Object.keys(to)) this._cam[key] = key === "s" ? from.s * (to.s / from.s) ** e : mix(from[key], to[key], e);
        if (k < 1) more = true; else this._trip = null;
      }
      for (const r of this._floor.rooms) {
        const goal = !this._room || this._room === r ? 1 : 0.28, now = r.vis ?? goal;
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
      this._draw();
      if (more) this._frame();
    }

    _pt(x, y, z) {
      const c = this._cam, dx = x - c.x, dz = z - c.z, co = Math.cos(c.yaw), si = Math.sin(c.yaw);
      return [c.ox + (dx * co - dz * si) * c.s, c.oy + ((dx * si + dz * co) * Math.sin(c.pitch) - y * Math.cos(c.pitch)) * c.s];
    }

    _ground(px, py) {
      const c = this._cam, a = (px - c.ox) / c.s, b = (py - c.oy) / c.s / Math.sin(c.pitch), co = Math.cos(c.yaw), si = Math.sin(c.yaw);
      return [c.x + a * co + b * si, c.z - a * si + b * co];
    }

    _depth(x, z) { return x * Math.sin(this._cam.yaw) + z * Math.cos(this._cam.yaw); }

    /* ---------- Zeichnen ---------- */

    _path(list) { const g = this._ctx; g.beginPath(); list.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); }

    _draw() {
      const g = this._ctx, cam = this._cam, sp = Math.sin(cam.pitch);
      g.setTransform(this._dpr, 0, 0, this._dpr, 0, 0);
      g.clearRect(0, 0, this._w, this._h);
      g.lineJoin = "round";
      const things = [];

      for (const r of this._floor.rooms) {
        const flat = r.pts.map(([x, z]) => this._pt(x, 0, z));
        g.globalAlpha = r.vis;
        this._path(flat);
        g.fillStyle = r.walls ? "#1d2a35" : "#15211f";
        g.fill();
        // Lichtkegel auf dem Boden, begrenzt auf den Raum
        let sum = [0, 0, 0], power = 0;
        g.save();
        g.clip();
        for (const l of r.lamps ?? []) {
          const { v, c } = this._glow.get(l.id) ?? { v: 0, c: [0, 0, 0] };
          if (!v) continue;
          sum = sum.map((s, i) => s + c[i] * v); power += v;
          const [x, y] = this._pt(l.x, 0, l.z), rad = 4.6 * cam.s;
          g.save();
          g.translate(x, y); g.scale(1, sp);
          const grad = g.createRadialGradient(0, 0, 0, 0, 0, rad);
          grad.addColorStop(0, rgba(c, 0.85 * v)); grad.addColorStop(0.3, rgba(c, 0.45 * v)); grad.addColorStop(1, rgba(c, 0.1 * v));
          g.fillStyle = grad;
          g.fillRect(-rad * 3, -rad * 3, rad * 6, rad * 6);
          g.restore();
        }
        g.restore();
        r.light = power ? { c: sum.map((s) => s / power), v: Math.min(1, power) } : null;
        if (!r.walls) { this._path(flat); g.strokeStyle = "#4b6a62"; g.lineWidth = 1.2; g.setLineDash([5, 5]); g.stroke(); g.setLineDash([]); }
        g.globalAlpha = 1;
        if (r.walls) this._walls(r, things);
        for (const l of r.lamps ?? []) things.push({ z: this._depth(l.x, l.z) + 0.05, draw: () => this._lamp(r, l) });
      }
      for (const b of this._floor.boxes) this._box(b, things);
      for (const w of this._floor.free) {
        w.room ??= this._floor.rooms.find((r) => inside([(w.a[0] + w.b[0]) / 2, (w.a[1] + w.b[1]) / 2], r.pts)) ?? { vis: 1 };
        const k = Math.max(1, Math.ceil(Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]) / 1.5)), at = (t) => [mix(w.a[0], w.b[0], t), mix(w.a[1], w.b[1], t)];
        for (let i = 0; i < k; i++) things.push({ z: this._depth(...at((i + 0.5) / k)), draw: () => this._wall(w.room, at(i / k), at((i + 1) / k), "wall", w.h) });
      }
      things.sort((a, b) => a.z - b.z).forEach((o) => o.draw());
      g.globalAlpha = 1;
      this._labels();
    }

    _walls(r, things) {
      const n = r.pts.length;
      for (let i = 0; i < n; i++) {
        const a = r.pts[i], b = r.pts[(i + 1) % n], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const set = r.heights[i];
        const high = Math.min(WALL, set == null ? WALL : Array.isArray(set) ? Math.max(...set.map((h) => h ?? WALL)) : set);
        if (len < 0.02 || high <= 0) continue;
        const at = (d) => [a[0] + ((b[0] - a[0]) * d) / len, a[1] + ((b[1] - a[1]) * d) / len];
        let pos = 0;
        const part = (from, to, kind, top) => { if (to - from > 0.01) things.push({ z: this._depth(...at((from + to) / 2)), draw: () => this._wall(r, at(from), at(to), kind, top) }); };
        // lange Wände in Stücke teilen, damit die Reihenfolge von hinten nach vorn stimmt
        const solid = (from, to) => { const k = Math.max(1, Math.ceil((to - from) / 1.5)); for (let j = 0; j < k; j++) part(from + ((to - from) * j) / k, from + ((to - from) * (j + 1)) / k, "wall", high); };
        for (const o of r.openings.filter((o) => o.edge === i).sort((p, q) => p.offset - q.offset)) {
          const from = clamp(o.offset - o.width / 2, pos, len), to = clamp(o.offset + o.width / 2, pos, len);
          solid(pos, from);
          if (o.type !== "gap") part(from, to, o.type === "window" ? "glass" : "door", o.type === "window" ? Math.min(o.sill ?? 0.9, high) : high);
          pos = to;
        }
        solid(pos, len);
      }
    }

    _wall(r, a, b, kind, top) {
      const g = this._ctx, on = r.light, line = on ? on.c.map((v) => mix(150, v, 0.75)) : [104, 134, 158];
      const p = (h) => [this._pt(a[0], h, a[1]), this._pt(b[0], h, b[1])];
      const quad = (lo, hi) => { const [a0, b0] = p(lo), [a1, b1] = p(hi); this._path([a0, b0, b1, a1]); };
      g.globalAlpha = r.vis;
      if (kind !== "door") {
        quad(0, top);
        const c = on ? on.c.map((v, i) => mix([52, 72, 90][i], v, 0.45 * on.v)) : [52, 72, 90];
        g.fillStyle = rgba(c, 0.42);
        g.fill();
      }
      const [s, e] = p(kind === "door" ? 0 : top);
      g.beginPath(); g.moveTo(...s); g.lineTo(...e);
      g.lineCap = "round";
      if (on && kind !== "door") { g.strokeStyle = rgba(on.c, 0.22 * on.v); g.lineWidth = 7; g.stroke(); }
      g.strokeStyle = rgba(line, kind === "door" ? 0.3 : 0.95); g.lineWidth = kind === "door" ? 1 : 1.8; g.stroke();
      if (kind === "glass") {
        quad(top, WALL);
        g.fillStyle = "rgba(150,205,240,.2)"; g.fill();
        const [s2, e2] = p(WALL);
        g.beginPath(); g.moveTo(...s2); g.lineTo(...e2); g.strokeStyle = "rgba(170,215,245,.8)"; g.lineWidth = 1; g.stroke();
      }
    }

    _box(b, things) {
      b.room ??= this._floor.rooms.find((r) => inside([b.x, b.z], r.pts)) ?? null;
      const co = Math.cos(b.rot), si = Math.sin(b.rot);
      const base = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => { const x = (u * b.w) / 2, z = (v * b.d) / 2; return [b.x + x * co - z * si, b.z + x * si + z * co]; });
      things.push({ z: this._depth(b.x, b.z), draw: () => {
        const g = this._ctx, on = b.room?.light, tint = (c, k) => (on ? c.map((v, i) => mix(v, on.c[i], k * on.v)) : c);
        g.globalAlpha = (b.room?.vis ?? 1) * 0.9;
        const order = base.map((p, i) => [p, base[(i + 1) % 4]]).sort((p, q) => this._depth(...p[0]) + this._depth(...p[1]) - this._depth(...q[0]) - this._depth(...q[1]));
        for (const [p, q] of order.slice(2)) { this._path([this._pt(p[0], 0, p[1]), this._pt(q[0], 0, q[1]), this._pt(q[0], b.h, q[1]), this._pt(p[0], b.h, p[1])]); g.fillStyle = rgba(tint([38, 53, 66], 0.22), 1); g.fill(); }
        this._path(base.map((p) => this._pt(p[0], b.h, p[1])));
        g.fillStyle = rgba(tint([58, 79, 96], 0.4), 1); g.fill();
      } });
    }

    _lamp(r, l) {
      const g = this._ctx, { v, c } = this._glow.get(l.id) ?? { v: 0, c: [255, 200, 113] };
      if (this._gone(l.id) && this._room !== r) return;
      const [x, y] = this._pt(l.x, LAMP * (this._room === r ? 1 : 0.8), l.z), k = clamp(this._cam.s / 40, 0.6, 1.7), rad = 5.5 * k;
      g.globalAlpha = r.vis;
      if (v) {
        const halo = g.createRadialGradient(x, y, 0, x, y, rad * 5);
        halo.addColorStop(0, rgba(c, 0.6 * v)); halo.addColorStop(1, rgba(c, 0));
        g.fillStyle = halo; g.beginPath(); g.arc(x, y, rad * 5, 0, 7); g.fill();
      }
      g.beginPath(); g.arc(x, y, rad, 0, 7);
      g.fillStyle = v ? rgba(c.map((q) => mix(q, 255, 0.55)), 1) : "#0e171f"; g.fill();
      if (!v) { g.strokeStyle = this._gone(l.id) ? "#51616d" : "#8fa6b8"; g.lineWidth = 1.6; g.stroke(); }
      l.hit = [x, y];
    }

    _labels() {
      const g = this._ctx;
      g.textAlign = "center"; g.textBaseline = "middle";
      const used = [];
      for (const r of this._room ? [] : [...this._floor.rooms].sort((a, b) => this._depth(...b.mid) - this._depth(...a.mid))) {
        const [x, y] = this._pt(r.mid[0], 0, r.mid[1]), size = this._w < 620 ? 13 : 15;
        g.font = `600 ${size}px Roboto,system-ui,sans-serif`;
        const temp = this._temp(r), words = r.label.split(" ");
        const lines = g.measureText(r.label).width > 92 && words.length > 1 ? [words.slice(0, -1).join(" "), words.at(-1)] : [r.label];
        const w = Math.max(...lines.map((t) => g.measureText(t).width)), h = lines.length * (size + 3) + (temp ? size + 2 : 0);
        const box = { x: x - w / 2 - 4, y: y + 4, w: w + 8, h };
        while (used.some((u) => box.x < u.x + u.w && u.x < box.x + box.w && box.y < u.y + u.h && u.y < box.y + box.h)) box.y -= 6;
        used.push(box);
        g.globalAlpha = r.vis;
        g.shadowColor = "#0a1016"; g.shadowBlur = 6;
        g.fillStyle = "#f4f8fb";
        let ty = box.y + size / 2 + 1;
        for (const t of lines) { g.strokeStyle = "rgba(10,16,22,.75)"; g.lineWidth = 3; g.strokeText(t, x, ty); g.fillText(t, x, ty); ty += size + 3; }
        if (temp) { g.font = `400 ${size - 1}px Roboto,system-ui,sans-serif`; g.fillStyle = "#c3d2de"; g.strokeText(temp, x, ty); g.fillText(temp, x, ty); }
        g.shadowBlur = 0;
      }
    }

    /* ---------- Tippen, Drehen, Zoomen ---------- */

    _bindCanvas() {
      const cv = this._cv, at = (e) => { const b = cv.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
      const spread = () => { const [a, b] = [...this._pointers.values()]; return Math.hypot(a[0] - b[0], a[1] - b[1]); };
      cv.addEventListener("pointerdown", (e) => {
        this._pointers.set(e.pointerId, at(e));
        try { cv.setPointerCapture(e.pointerId); } catch { /* Zeiger schon weg */ }
        if (this._pointers.size === 1) this._down = { p: at(e), moved: false, yaw: this._cam.yaw, pitch: this._cam.pitch };
        else if (this._pointers.size === 2) { this._down = { moved: true }; this._pinch = { d: spread(), s: this._cam.s }; }
      });
      cv.addEventListener("pointermove", (e) => {
        if (!this._pointers.has(e.pointerId)) return;
        const p = at(e), d = this._down;
        this._pointers.set(e.pointerId, p);
        if (this._pinch && this._pointers.size === 2) { this._trip = null; this._cam.s = clamp((this._pinch.s * spread()) / this._pinch.d, 8, 220); return this._frame(); }
        if (!d?.p) return;
        const dx = p[0] - d.p[0], dy = p[1] - d.p[1];
        if (!d.moved && Math.hypot(dx, dy) < 8) return;
        d.moved = true;
        this._trip = null;
        const cam = this._view({ yaw: d.yaw - dx * 0.007, pitch: clamp(d.pitch + (e.pointerType === "mouse" ? dy * 0.004 : 0), 0.55, 1.45) });
        this._cam = cam;
        this._frame();
      });
      const up = (e) => {
        const tap = e.type === "pointerup" && this._pointers.size === 1 && this._down?.p && !this._down.moved;
        this._pointers.delete(e.pointerId);
        if (this._pointers.size < 2) this._pinch = null;
        if (tap) this._tap(at(e));
        if (!this._pointers.size) this._down = null;
      };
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
