/*
 * Raumblick – 3D-Grundriss-Karte für Home Assistant
 *
 * Ein Tipp auf einen Raum: Die Kamera fliegt hinein, und in der Ecke stehen sofort die Lampen und Geräte.
 *
 * Grundriss: Mit dem Stift oben rechts zeichnen (nur Administratoren). Er liegt danach unter "haus" in dieser
 * Karte. Ohne eigenen Plan liest die Karte den aus NeonPlan 3D, falls vorhanden, sonst zeigt sie ein Raster.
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
 *   editor: true               # false: kein Stift zum Bearbeiten
 *   live: { kamera: false }    # schaltet wetter, auto, energie, haushalt, musik oder kamera ab (sonst im Editor)
 *   strom: true                # zeigt live, wie viel Strom die messenden Geräte gerade brauchen
 *   stil: neon                 # neon | auto (nach Tageszeit) | wohnlich | hell | modell
 *   ansicht: eigen             # eigen: die 3D-Ansicht dieser Karte | neonplan: die Karte von NeonPlan 3D einbetten
 *   neonplan: { theme: cozy }  # nur bei ansicht: neonplan, weitere Einstellungen wie bei deren Karte
 *   bereiche:                  # Raum im Grundriss (Name) einem Home-Assistant-Bereich zuordnen
 *     Raum 1: zimmer_g
 *   plan: main                 # Id des NeonPlan-Grundrisses
 *   grundriss:                 # eigener Grundriss in Metern statt NeonPlan
 *     - { bereich: kuche, etage: Erdgeschoss, x: 0, y: 0, breite: 4, tiefe: 3 }
 */
(() => {
  const VERSION = "6.29.0";
  const DOMAINS = ["light", "cover", "climate", "fan", "media_player", "lock"];
  const OFF = ["unavailable", "unknown"];
  /** Kurzform einer Etage für schmale Bildschirme. */
  const shortFloor = (n) => { const m = /^(erd|ober|dach|unter|keller|zwischen)[- ]?gescho(?:ss|ß)$|^(keller|dachboden)$/i.exec(n.trim()); if (m) return { erd: "EG", ober: "OG", dach: "DG", unter: "UG", keller: "KG", zwischen: "ZG", dachboden: "DB" }[(m[1] ?? m[2]).toLowerCase()]; const k = /^(\d+)\.?\s*(ober|unter)gescho(?:ss|ß)$/i.exec(n.trim()); return k ? `${k[1]}. ${k[2][0].toUpperCase()}G` : null; };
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
    .neo{position:absolute;inset:0;display:none}.neo>*{display:block;height:100%}.has-neo .neo{display:block}.gl,.sky,.fx{pointer-events:none}.voll .cv{touch-action:none}.has-neo canvas,.has-neo .hint,.has-neo .dock{display:none}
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
    .cap{display:block;font-size:12.5px;color:#a9bac8;margin:4px 0 -4px 4px}.dots{display:flex;flex-wrap:wrap;gap:6px;padding:6px 0 4px}.dots button{position:relative;width:34px;height:34px;border-radius:17px;background:var(--f);box-shadow:0 0 10px -1px var(--f)}.dots button::after{content:"";position:absolute;inset:-4px}.dots [aria-pressed=true]{outline:3px solid #fff;outline-offset:2px}
    .chips{display:flex;flex-wrap:wrap;gap:6px}.chips button{min-height:44px;padding:0 14px;border-radius:12px;background:#24333f;font-size:14px;flex:1 1 auto}
    .note{margin:0;padding:8px 6px;font-size:14px;color:#a9bac8;line-height:1.4}
    .hint{position:absolute;left:14px;bottom:10px;right:14px;font-size:13px;color:#a9bac8;margin:0;pointer-events:none}.open .hint{display:none}.day .hint{color:#3d4247}
    .top .whole{width:44px;padding:0;justify-content:center}.top .whole i{display:none}.slim .top{gap:5px}.slim .top button{padding:0 11px}.slim .top .whole,.slim .top .pen{padding:0}
    .mark.sun{background:#ffd75e;color:#2a1c00;height:32px;padding:0 11px;border-radius:16px;font-size:14px}
    .hint a{color:inherit;pointer-events:auto}
    .top .anz+.pen{margin-left:0}.open .anz{display:none!important}
    .wahl{position:absolute;right:12px;top:64px;width:330px;box-sizing:border-box;max-height:calc(100% - 150px);display:flex;flex-direction:column;border-radius:18px;background:#0e171ff5;box-shadow:0 10px 40px #0009;z-index:4}.slim .wahl{left:8px;right:8px;top:auto;bottom:8px;width:auto;max-height:56%}.wahl .rolle{overflow-y:auto;padding:0 10px 12px;display:grid;gap:3px}.wahl h3{margin:10px 6px 2px;font-size:13.5px;font-weight:500;color:#a9bac8}.schalt{display:flex;align-items:center;gap:12px;min-height:46px;padding:0 4px 0 12px;border-radius:12px;background:#1a2631;font-size:15px;text-align:left;--mdc-icon-size:21px}.schalt>ha-icon{color:#8ea3b4;flex:none}.schalt>span:first-of-type{flex:1}.schalt.on>ha-icon{color:#ffc871}.wahl .chips{padding:2px 0}.wahl .chips [aria-pressed=true]{background:#e8eff5;color:#0c141b}.wahl .note{padding:8px 6px 2px}
    .top .pen{margin-left:auto;width:44px;min-height:44px;padding:0;justify-content:center}
    .marks{position:absolute;inset:0;overflow:hidden;pointer-events:none}.has-neo .marks{display:none}
    .mark{position:absolute;left:0;top:0;display:flex;align-items:center;gap:5px;height:26px;padding:0 5px;border-radius:13px;background:#0c1626e0;color:#a9bac8;font-size:12.5px;font-variant-numeric:tabular-nums;white-space:nowrap;--mdc-icon-size:16px;transition:opacity .3s,background .2s}
    .mark[hidden]{display:none}.mark.on{background:#ffc871;color:#281800}.mark.off{opacity:.45}.mark.move::before{content:"";position:absolute;inset:0;border-radius:inherit;border:2px solid #ffc871;animation:rb-ping 1.6s ease-out infinite}
    .mark.w1{background:#c9e6fb;color:#0b2233}.mark.w2{background:#ffc871;color:#281800}.mark.w3{background:#ff7f5c;color:#2b0a00}
    .luft{display:grid;grid-template-columns:auto 1fr;align-items:center;gap:4px 14px;padding:12px 14px;border-radius:12px;background:#1a2631;text-align:left}.luft[hidden],.luft [hidden]{display:none}.luft>i{width:22px;height:22px;border-radius:50%}.luft b{font-size:20px;font-weight:600;font-variant-numeric:tabular-nums}.luft .txt{display:flex;flex-direction:column}.luft small{font-size:14px;color:#a9bac8}.kurve{grid-column:1/-1;display:block;padding-top:8px}.kurve svg{display:block;width:100%;height:84px;overflow:visible}.zeit{display:flex;justify-content:space-between;padding-top:6px}.luft .zeit small{font-size:12px;font-variant-numeric:tabular-nums}
    .halt{position:relative;touch-action:manipulation;-webkit-touch-callout:none;user-select:none;-webkit-user-select:none}.haelt::after{content:"";position:absolute;inset:0;border-radius:inherit;padding:3.5px;background:conic-gradient(#ffc871 calc(var(--r,0)*360deg),#ffffff2e 0);-webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);-webkit-mask-composite:xor;mask:linear-gradient(#000 0 0) content-box exclude,linear-gradient(#000 0 0);pointer-events:none}.haelt{transform:scale(1.06)}.halt{transition:transform .2s}.dock .licht ha-icon{color:#ffc871}
    .echo{position:absolute;left:50%;bottom:max(92px,calc(var(--rb-safe,0px) + 82px));transform:translateX(-50%);display:flex;align-items:center;gap:6px;max-width:calc(100% - 24px);box-sizing:border-box;min-height:48px;padding:0 8px 0 18px;border-radius:24px;background:#0e171ff7;box-shadow:0 8px 30px #0008;font-size:15px;white-space:nowrap;z-index:5}.echo span{padding-right:10px}.echo button{min-height:40px;padding:0 14px;border-radius:20px;color:#ffc871;font-size:15px;font-weight:600}.slim.open .echo{bottom:auto;top:66px}
    .lichter{display:grid;gap:6px}.lichter:empty{display:none}.etagenkopf{display:flex;align-items:center;justify-content:space-between;padding:4px 2px 0 6px;font-size:14px;color:#a9bac8}.etagenkopf b{font-weight:500}.etagenkopf button{min-height:36px;padding:0 12px;border-radius:12px;font-size:14px;color:#ffc871}.raumlicht{display:flex;align-items:center;border-radius:12px;background:#1a2631;padding-right:6px}.raumlicht .main{flex:1;min-width:0;padding-left:12px}.raumlicht small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.schalter{flex:none;width:44px;height:44px;border-radius:22px;display:grid;place-items:center;background:#ffc871;color:#281800;--mdc-icon-size:21px}.dunkel{background:#ffc871!important;color:#281800;font-weight:600}
    .use{display:grid;gap:8px;border-radius:12px;background:#1a2631;padding:12px}.use h3{margin:0;font-size:15px;font-weight:500;display:flex;justify-content:space-between}.use button{display:grid;grid-template-columns:1fr auto;gap:4px 10px;text-align:left;font-size:14px;min-height:34px;align-items:center}.use i{grid-column:1/-1;height:4px;border-radius:2px;background:linear-gradient(90deg,var(--w,#8fd3ff) var(--p,0%),#33444f var(--p,0%))}.use b,.use h3 span{font-weight:500;font-variant-numeric:tabular-nums}
    .open:not(.pick) .mark{pointer-events:auto;height:38px;min-width:38px;justify-content:center;padding:0 10px;border-radius:19px;font-size:14px;--mdc-icon-size:21px}.open:not(.pick) .mark::after{content:"";position:absolute;inset:-4px}
    .dock{position:absolute;left:0;right:0;bottom:max(34px, calc(var(--rb-safe, 0px) + 24px));display:flex;gap:6px;padding:0 12px;overflow-x:auto;scrollbar-width:none;overscroll-behavior-x:contain}.dock::-webkit-scrollbar{display:none}.open .dock{display:none}ha-card:has(.draft) .dock{display:none}
    .dock button{flex:none;display:flex;align-items:center;gap:7px;min-height:44px;max-width:210px;padding:0 14px 0 11px;border-radius:22px;background:#0c141be0;font-size:14px;font-variant-numeric:tabular-nums;--mdc-icon-size:20px}.dock span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dock .an{background:#ffc871;color:#281800}.dock .rot{background:#ff6f5c;color:#2b0500}
    .mark.ruhig{width:32px;padding:0;justify-content:center}.open .mark.ruhig{min-width:38px}.marks .mark.etage{height:auto;padding:6px 13px 7px 10px;border-radius:14px;background:#e8eff5;color:#0c141b;font-weight:600;font-size:14px;--mdc-icon-size:18px;gap:8px}.mark.etage span{display:grid;line-height:1.2}.mark.etage small{font-weight:400;font-size:12px;color:#40505c}
    .mark.still{height:22px;min-width:22px;padding:0;justify-content:center;border-radius:11px;--mdc-icon-size:14px;background:#0c1626b0}
    .topic.pick .mark{pointer-events:none}
    .mark.tap{height:32px;padding:0 11px;border-radius:16px;font-size:14px;color:#e8eff5}.mark.tap::after{content:"";position:absolute;inset:-6px}.mark.tap.on,.mark.tap.sun{color:#281800}.mark.car{box-shadow:inset 0 -3px 0 var(--k,#4fd08a)}
    .mark.play{width:56px;height:56px;padding:0;border-radius:28px;justify-content:center;background-size:cover;background-position:center;border:2px solid #fff}.mark.bild ha-icon,.pic.bild ha-icon{visibility:hidden}.welle{display:none}.mark.play .welle{display:block;position:absolute;inset:-2px;border-radius:50%;border:2px solid #8fd3ff;opacity:0;pointer-events:none;animation:rb-welle 3s ease-out infinite;animation-delay:calc(var(--n) * .28s)}.mark.gut{background:#4fd08a;color:#04210f}
    .fact{display:flex;align-items:center;gap:10px;min-height:44px;padding:0 14px 0 12px;border-radius:12px;background:#1a2631;font-size:15px;text-align:left;--mdc-icon-size:20px}.fact ha-icon{color:#8ea3b4;flex:none}.fact span{flex:1}.fact b{font-weight:500;font-variant-numeric:tabular-nums;text-align:right}.fact[hidden],.use [hidden],.media [hidden],.chips [hidden]{display:none}
    .big{display:flex;align-items:center;gap:14px;padding:12px 14px;border-radius:12px;background:#1a2631;text-align:left;--mdc-icon-size:44px;flex-wrap:wrap}.big b{font-size:26px;font-weight:600;font-variant-numeric:tabular-nums}.big small{font-size:14px}.big>i{flex-basis:100%;height:8px;border-radius:4px;background:linear-gradient(90deg,var(--w,#4fd08a) var(--p,0%),#33444f var(--p,0%))}
    .days{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:4px;border-radius:12px;background:#1a2631;padding:10px 4px;text-align:center;font-size:14px}.days:empty{display:none}.days div{display:grid;gap:4px;justify-items:center}.days span{color:#a9bac8}.days b{font-weight:600}
    .chips button[aria-pressed=true]{background:#e8eff5;color:#0c141b}.done{min-height:36px;padding:0 12px;border-radius:10px;background:#24333f;font-size:13.5px;flex:none;margin-right:4px}
    .todo{display:grid;gap:6px}.row.alarm{background:#5a1f1a}.row.fertig ha-icon{color:#4fd08a}.row.batterie ha-icon,.row.post ha-icon{color:#ffc871}
    .media{display:grid;grid-template-columns:64px 1fr;gap:4px 12px;align-items:center;border-radius:12px;background:#1a2631;padding:10px 12px;--c:#8fd3ff}.pic{width:64px;height:64px;border-radius:10px;background:#24333f center/cover;display:grid;place-items:center;color:#8ea3b4;--mdc-icon-size:28px}.keys{grid-column:1/-1;display:flex;flex-wrap:wrap;justify-content:center;gap:6px}.keys .act{background:#24333f;border-radius:22px}.media .zeit{grid-column:1/-1;height:3px;border-radius:2px;background:linear-gradient(90deg,#8fd3ff var(--p,0%),#33444f var(--p,0%))}.media input{grid-column:1/-1;width:100%!important}.media.off{opacity:.55}.media.on:has(.pic.bild){grid-template-columns:104px 1fr}.media.on .pic.bild{width:104px;height:104px;border-radius:12px}
    .keys .talk{width:auto;padding:0 16px 0 12px;display:flex;align-items:center;gap:6px;font-size:14px}.keys .talk[aria-pressed=true]{background:#e8eff5;color:#0c141b}
    .say{grid-column:1/-1;display:grid;gap:8px;padding-top:8px;min-width:0}.say[hidden]{display:none}.say .note{margin:0}.say .bad{color:#ffb3a6}.say.busy{opacity:.7}.line2{display:flex;gap:6px;margin:0;min-width:0}.line2 button{min-height:44px;padding:0 16px;border-radius:12px;background:#ffc871;color:#281800;font-size:15px;font-weight:600;flex:none}
    .media input.txtin{flex:1;min-width:0;width:auto!important;height:44px;margin:0;box-sizing:border-box;padding:0 12px;border:1px solid #3b4d5b;border-radius:12px;background:#0f1922;color:#e8eff5;font:inherit;font-size:16px;-webkit-appearance:none;appearance:none}
    .say .rec{display:flex;align-items:center;justify-content:center;gap:6px;--mdc-icon-size:20px}.say .rec.an{background:#ff7f5c;color:#2b0a00}
    .wall{display:grid;gap:8px}.wall figure{margin:0;border-radius:12px;overflow:hidden;background:#1a2631}.wall .bild{aspect-ratio:16/9;background:#05090d;overflow:hidden;display:grid}.wall img{width:100%;height:100%;object-fit:cover;display:block}.wall .leer img{opacity:0}.wall .leer .bild::after{content:"Kein Standbild";grid-area:1/1;place-self:center;color:#a9bac8;font-size:14px}.wall figcaption{display:flex;align-items:center;gap:6px;padding:4px 6px 4px 14px;font-size:15px}.wall figcaption span{flex:1}.wall figcaption button{min-height:40px;min-width:40px;padding:0 12px;border-radius:10px;background:#24333f;font-size:14px}
    .slim.topic .panel{max-height:58%}
    @keyframes rb-welle{0%{transform:scale(1);opacity:.95}42%,to{transform:scale(1.95);opacity:0}}
    @keyframes rb-ping{to{transform:scale(1.7);opacity:0}}
    .draft{position:absolute;left:0;right:0;bottom:max(12px, var(--rb-safe, 0px));display:flex;gap:8px;justify-content:center;z-index:2}.draft button{min-height:46px;padding:0 18px;border-radius:23px;background:#e8eff5;color:#0c141b;font-size:15px;font-weight:600}.draft .go{background:#ffc871}.draft button{display:flex;align-items:center;gap:7px;--mdc-icon-size:20px}.draft:has([aria-pressed=true]) button:not([aria-pressed=true]):not(.go) span{display:none}.draft:has([aria-pressed=true]) button:not([aria-pressed=true]):not(.go){padding:0 13px}.draft.eng{gap:6px}.draft.eng button{padding:0 13px!important}.draft.eng button:not([aria-pressed=true]):not(.go) span{display:none}.open .draft{display:none}
    ha-card:has(.draft) .hint{display:none}.draft [aria-pressed=true]{background:#8fd3ff}.malen .marks{display:none}.malen .cv{touch-action:none}
    .alt{position:absolute;left:12px;right:12px;top:66px;max-width:520px;margin:0 auto;display:flex;align-items:center;gap:12px;padding:10px 12px 10px 16px;border-radius:14px;background:#ffc871;color:#281800;font-size:14px;line-height:1.35;z-index:3}.alt span{flex:1}.alt button{flex:none;min-height:40px;padding:0 14px;border-radius:12px;background:#281800;color:#ffe9c4;font-size:14px}
    .paint{position:absolute;left:8px;right:8px;bottom:calc(max(12px, var(--rb-safe, 0px)) + 56px);max-width:560px;margin:0 auto;display:grid;gap:8px;padding:10px 12px;border-radius:16px;background:#101a24f2;color:#e8eff5;z-index:2;min-width:0}.paint{user-select:none;-webkit-user-select:none}.paint p{margin:0;font-size:13.5px;color:#a9bac8}
    .farben,.zeile{display:flex;gap:6px;overflow-x:auto;scrollbar-width:none;min-width:0}.farben::-webkit-scrollbar,.zeile::-webkit-scrollbar{display:none}.farben{padding:3px}.farben button,.eigen{flex:none;width:38px;height:38px;border-radius:19px;border:1px solid #ffffff40;box-sizing:border-box}.farben [aria-pressed=true],.eigen.an{box-shadow:0 0 0 2px #101a24,0 0 0 4px #fff}
    .eigen{display:grid;place-items:center;background:conic-gradient(#e66,#ee6,#6e6,#6ee,#66e,#e6e,#e66);--mdc-icon-size:18px;color:#101a24}.farben .eigen{width:46px;height:38px}.eigen[aria-expanded=true]{box-shadow:0 0 0 2px #101a24,0 0 0 4px #ffc871}.meine{display:flex;gap:6px;flex:none}.meine:empty{display:none}.farben .natur{width:auto;padding:0 13px;background:#24333f;font-size:14px}.paint [hidden]{display:none!important}.paint button:disabled{opacity:.45}.regler{display:grid;gap:2px}.regler label{display:grid;grid-template-columns:74px 1fr 62px;align-items:center;gap:4px;font-size:13.5px}.regler output{text-align:right;font-variant-numeric:tabular-nums}.paint .zeile .rot{background:#5a2c2a;color:#ffd9d3}.paint .zeile button{display:flex;align-items:center;gap:6px;--mdc-icon-size:18px}.punkt{width:14px;height:14px;border-radius:7px;border:1px solid #ffffff55;flex:none}.dreh{display:flex;align-items:center;gap:7px;--mdc-icon-size:18px}.paint.seite{left:auto;right:12px;width:380px;box-sizing:border-box;bottom:auto;top:12px;max-height:calc(100% - 100px);overflow-y:auto}
    .mixer{display:grid;gap:2px;padding:8px 10px;border-radius:12px;background:#1a2631}.mixer[hidden]{display:none}.mixer label{display:grid;grid-template-columns:82px 1fr;align-items:center;font-size:13.5px}.mixer input[type=range]::-webkit-slider-runnable-track{background:var(--t);height:12px;border-radius:6px}.mixer input[type=range]::-moz-range-track{background:var(--t);height:12px;border-radius:6px}.mixer input[type=range]::-webkit-slider-thumb{margin-top:-5px}.fuss{display:flex;align-items:center;gap:10px;font-size:13.5px;padding-top:4px}.fuss i{width:72px;height:32px;border-radius:9px;border:1px solid #ffffff40}.fuss span{margin-left:auto}.code{width:96px;height:36px;box-sizing:border-box;padding:0 10px;border:1px solid #4a5d6b;border-radius:9px;background:#101a24;color:#e8eff5;font:500 16px ui-monospace,Menlo,monospace;user-select:text;-webkit-user-select:text}.code.falsch{border-color:#ff7f5c}
    @media(hover:hover) and (pointer:fine){.farben,.zeile{flex-wrap:wrap;overflow:visible}}
    .zeile button{flex:none;min-height:38px;padding:0 13px;border-radius:11px;background:#24333f;font-size:14px}.zeile [aria-pressed=true]{background:#e8eff5;color:#0c141b}
    .voll.slim .panel,.voll .panel.u{bottom:max(8px, var(--rb-safe, 0px))}.voll .hint{bottom:max(12px, var(--rb-safe, 0px))}
    .kurz{display:none}.slim .hat-kurz .lang,.quer .hat-kurz .lang,.knapp .hat-kurz .lang{display:none}.slim .hat-kurz .kurz,.quer .hat-kurz .kurz,.knapp .hat-kurz .kurz{display:inline}
    .rail{position:absolute;top:12px;bottom:max(12px, var(--rb-safe, 0px));right:12px;width:var(--rail,316px);box-sizing:border-box;display:none;flex-direction:column;gap:8px;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:none}.rail::-webkit-scrollbar{display:none}.rand .rail{display:flex}.rand.links .rail{right:auto;left:12px}
    .rand.open .rail,ha-card:has(.draft) .rail,.rand .dock{display:none}
    .rand .top{right:calc(var(--rail,316px) + 24px)}.rand.links .top{left:calc(var(--rail,316px) + 24px);right:12px}.rand .hint{right:calc(var(--rail,316px) + 28px)}.rand.links .hint{left:calc(var(--rail,316px) + 28px);right:14px}ha-card.rand:has(.draft) .top{right:12px;left:12px}
    .rand .panel{width:var(--rail,316px);top:12px!important;bottom:max(12px, var(--rb-safe, 0px))!important;max-height:none!important}.rand .wahl{right:calc(var(--rail,316px) + 24px);max-height:calc(100% - 90px)}.rand.links .wahl{right:12px}
    .rail>*{flex:none;box-sizing:border-box;border-radius:16px;background:#0e171fee}.rail [hidden],.rail>[hidden]{display:none}.rail button{text-align:left}
    .rail .uhr{display:flex;align-items:center;padding:10px 16px;gap:10px}.uhr span{flex:1;display:grid}.uhr b{font-size:42px;font-weight:300;line-height:1.05;font-variant-numeric:tabular-nums;letter-spacing:-.01em}.uhr small{font-size:15px;color:#a9bac8}.uhr button{display:grid;justify-items:end;min-height:56px;align-content:center;font-size:21px;font-variant-numeric:tabular-nums;--mdc-icon-size:30px;color:#cfe0ec}
    .rail .hin{display:grid;gap:6px;background:none}.rail .hin button{display:flex;align-items:center;gap:10px;min-height:48px;padding:6px 14px;border-radius:16px;font-size:16px;background:#ffc871;color:#281800;--mdc-icon-size:23px}.rail .hin .rot{background:#ff6f5c;color:#2b0500}
    .rail .leucht{display:flex;align-items:center;padding:6px 8px 6px 0}.leucht>button:first-child{flex:1;min-width:0;display:flex;align-items:center;gap:12px;min-height:52px;padding-left:16px;--mdc-icon-size:26px}.leucht>button:first-child ha-icon{color:#6f8496}.leucht.on>button:first-child ha-icon{color:#ffc871}.leucht .txt b{font-size:17px}.leucht .txt small{font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.leucht .txt{overflow:hidden}.leucht .aus{min-height:48px;padding:0 16px;border-radius:14px;background:#ffc871;color:#281800;font-size:16px;font-weight:600}
    .rail .strom{display:grid;grid-template-columns:repeat(3,1fr);padding:12px 8px;width:100%}.strom span{display:grid;justify-items:center;gap:1px;min-width:0;--mdc-icon-size:22px;color:var(--c)}.strom b{color:#e8eff5;font-size:18px;font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap}.strom small{color:#a9bac8;font-size:13.5px}
    .rail .zeilen{display:grid;padding:4px 6px}.zeilen button{display:flex;align-items:center;gap:12px;min-height:46px;padding:0 10px;font-size:16px;--mdc-icon-size:23px}.zeilen button ha-icon{color:#8ea3b4;flex:none}.zeilen button>i{width:15px;height:15px;margin:0 4px;border-radius:50%;flex:none}.zeilen span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.zeilen b{font-weight:500;font-variant-numeric:tabular-nums;white-space:nowrap}.zeilen button+button{border-top:1px solid #ffffff14}
    .rail .klang{display:grid;grid-template-columns:56px 1fr auto auto;align-items:center;gap:0 10px;padding:9px 8px 9px 10px}.klang .pic{width:56px;height:56px}.klang .txt b,.klang .txt small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.klang .txt{overflow:hidden}.klang .txt b{font-size:16px}.klang .txt small{font-size:14px}.klang .act{width:48px;height:48px;border-radius:24px;background:#24333f;display:grid;place-items:center;--mdc-icon-size:26px}
    .gross .top button{min-height:50px;font-size:17px;border-radius:25px;--mdc-icon-size:26px}.gross .top .whole,.gross .top .pen{width:52px}.gross .top i{min-width:25px;height:25px;line-height:25px;border-radius:13px;font-size:15px}
    .gross .mark:not(.still):not(.bild){height:33px;font-size:15.5px;padding:0 8px;border-radius:17px;--mdc-icon-size:20px}.gross .dock button{min-height:52px;font-size:16.5px;border-radius:26px;max-width:260px;--mdc-icon-size:24px}.gross .list>*{zoom:1.14}.gross .head h2{font-size:22px}.gross .head span{font-size:17px}.gross .x{width:52px;height:52px;--mdc-icon-size:28px}.gross .hint{font-size:14px}.gross .echo{font-size:18px;min-height:58px}.gross .echo button{font-size:18px;min-height:50px}
    .hoch .panel{left:12px!important;right:12px!important;top:auto!important;bottom:max(12px, var(--rb-safe, 0px))!important;width:auto;max-height:44%!important;transform-origin:50% 100%!important}.hoch .list{display:block;columns:2;column-gap:8px}.hoch .list>*{box-sizing:border-box;width:100%;break-inside:avoid;margin-bottom:6px}.hoch .list>.chips,.hoch .list>.note,.hoch .list>.wall,.hoch .list>:only-child{column-span:all}
    .quer .top{flex-direction:column;flex-wrap:nowrap;left:max(8px, env(safe-area-inset-left, 0px));right:auto;top:8px;bottom:8px;gap:5px;align-items:flex-start}.quer .top button{min-width:46px;min-height:42px;padding:0 10px;justify-content:center;gap:5px}.quer .top .pen{margin-left:0;min-height:42px;padding:0}.quer .top .anz{margin-top:auto}
    .quer .dock{left:auto;right:max(8px, env(safe-area-inset-right, 0px));top:8px;bottom:8px;flex-direction:column;align-items:flex-end;padding:0;overflow-x:hidden;overflow-y:auto;width:180px;pointer-events:none}.quer .dock button{pointer-events:auto;max-width:180px;box-sizing:border-box;min-height:42px}
    .quer .panel{top:8px!important;bottom:8px!important;max-height:none!important;right:max(8px, env(safe-area-inset-right, 0px))}.quer .panel.l{right:auto;left:max(8px, env(safe-area-inset-left, 0px))}.quer .hint{left:66px;right:170px;bottom:5px;font-size:11px}.quer:not(.aussen) .hint{display:none}.quer .wahl{top:8px;max-height:calc(100% - 16px)}.quer .echo{bottom:12px}
    .slim .mark:not(.tap):not(.still){height:23px;font-size:11.5px;padding:0 4px;--mdc-icon-size:14px}
    .slim .luft:not(.rot),.quer .luft:not(.rot){order:2}.slim .luft:not(.auf) .kurve,.quer .luft:not(.auf) .kurve{display:none}
    .slim .head{position:relative;touch-action:none;padding-top:16px;cursor:grab}.slim .head::before{content:"";position:absolute;left:50%;top:7px;width:38px;height:4px;margin-left:-19px;border-radius:2px;background:#5b6f7e}.slim .panel.zug{transition:none}
    .ziel{display:flex;align-items:center;gap:12px;min-height:58px;padding:6px 10px 6px 14px;border-radius:16px;background:#1b2833;box-sizing:border-box;--mdc-icon-size:24px}.ziel ha-icon{color:#8ea3b4;flex:none}.ziel.on ha-icon{color:#ffc871}.ziel .txt{flex:1;min-width:0}.ziel select{appearance:none;-webkit-appearance:none;font:inherit;font-size:16px;font-weight:600;color:#e8eff5;min-height:44px;min-width:92px;padding:0 32px 0 14px;border:0;border-radius:14px;background:#2a3b49 url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8'%3E%3Cpath d='M1 1l5 5 5-5' fill='none' stroke='%23a9bac8' stroke-width='2'/%3E%3C/svg%3E") no-repeat right 12px center}.ziel.on select{background-color:#ffc871;color:#281800}.ziel select:focus-visible{outline:2px solid #8fd3ff}.ziel option{color:#111;background:#fff}
    .kino:not(.slim):not(.hoch) .panel{width:min(640px, calc(100% - 24px))!important}.kino.rand .panel{bottom:auto!important;max-height:calc(100% - 24px)!important}.slim.kino .panel{max-height:88%}.hoch.kino .panel{max-height:70%!important}.kino.rand .top{right:min(664px, calc(100% - 200px))}.kino.rand.links .top{left:min(664px, calc(100% - 200px));right:12px}.kino .wall img{width:100%}.kino figcaption button{min-height:48px;font-size:16px}
    .rooms{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
    @media(prefers-reduced-motion:reduce){*,*::before{transition:none!important;animation:none!important}}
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
  Object.assign(STYLES.wohnlich, { real: true });
  STYLES.hell = { ...STYLES.wohnlich, day: true, bg: [0.86, 0.88, 0.89], ambient: 0.95, wall: "#f3efe7", wallOut: "#d5d0c7", wallTop: "#8b857c", top: "#6a645c", line: "#6d655b", lineA: 0.4, floor: { wood: "#c89f70", tiles: "#dcdfdd", carpet: "#b9afa2", outside: "#a9b89d" }, glass: [0.45, 0.68, 0.8, 0.4] };
  STYLES.modell = { bg: [0.9, 0.89, 0.87], day: true, ambient: 0.92, wall: "#f4f3f0", wallOut: "#dddbd6", wallTop: "#ffffff", line: "#8b8984", top: "#6f6d69", floor: { wood: "#e4e1da", tiles: "#dedcd8", carpet: "#d8d5cf", outside: "#cfd4c8" }, planks: 0.05, glass: [0.6, 0.72, 0.78, 0.35], lineA: 0.55, tone: { body: "#e9e7e2", front: "#f0eeea", soft: "#dcd9d3", pale: "#f6f5f2", wood: "#dfdbd3", dark: "#a5a29c", metal: "#c9c7c2", water: "#c6d6db" } };
  const STYLE_NAMES = { neon: "Neon", auto: "Wohnlich nach Tageszeit", wohnlich: "Wohnlich am Abend", hell: "Wohnlich bei Tag", modell: "Weißes Modell" };
  const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);

  const VERT = `#version 300 es
  in vec3 p; in vec3 n; in vec4 c; in float g; uniform mat4 m; uniform vec3 mp; uniform vec2 ms; uniform vec2 my; uniform float up; out vec3 vp; out vec3 vn; out vec4 vc; flat out float vg;
  void main(){ float s=sin(mp.z), k=cos(mp.z); vec2 d=p.xz-mp.xy; vp=vec3(mp.x+k*d.x-s*d.y+ms.x, my.x+(p.y-my.x)*my.y+up, mp.y+s*d.x+k*d.y+ms.y); vn=vec3(k*n.x-s*n.z, n.y, s*n.x+k*n.z); vc=c; vg=g; gl_Position=m*vec4(vp,1.); }`;
  // c.a kodiert das Material: 0 = glatt, 1 = Holzdielen, 2 = Fliesen, 3 = Foto, 4 = Latten senkrecht, 5 = Bretter waagrecht, 6 = Klinker
  const FRAG = `#version 300 es
  precision highp float; in vec3 vp; in vec3 vn; in vec4 vc; flat in float vg; out vec4 o;
  uniform float alpha, dim, ambient, planks, glow; uniform int count; uniform vec3 paper; uniform vec4 sun; uniform vec4 fog; uniform float snow; uniform vec3 eye; uniform sampler2D tex; uniform vec3 lp[24]; uniform vec3 lc[24]; uniform float lg[24]; uniform float ll[24]; uniform float lr[24]; uniform highp sampler2DArray mask; uniform vec4 mb;
  uniform vec4 tc;
  float hsh(vec2 p){ return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453); }
  float nse(vec2 p){ vec2 c=floor(p), f=fract(p); f=f*f*(3.-2.*f); return mix(mix(hsh(c),hsh(c+vec2(1,0)),f.x),mix(hsh(c+vec2(0,1)),hsh(c+1.),f.x),f.y); }
  // Material eines Möbels: Kennzahl 10 bis 16, im Nachkomma die Drehung des Möbels, damit die Maserung mitgeht
  float stoff(inout vec3 b,float a,vec3 n,vec3 p){
    float k=floor(a), r=(a-k-.05)/.9*3.14159265; vec2 t=vec2(cos(r),sin(r)), q; if(abs(n.y)>.6) q=vec2(dot(p.xz,t),dot(p.xz,vec2(-t.y,t.x))); else { vec2 h=normalize(vec2(-n.z,n.x)+vec2(1e-5,0.)); if(dot(h,t)<0.) h=-h; q=vec2(dot(p.xz,h),p.y); }
    float fw=length(fwidth(q)), near=clamp(1.4-fw/.004,0.,1.), mid=clamp(1.4-fw/.02,0.,1.);
    if(k<10.5){ float w=nse(q*vec2(1.3,7.))*7.; float ring=.5+.5*sin((q.y*30.+w)*1.9), fine=nse(q*vec2(9.,260.)); b*=1.+mid*(.13*(ring-.5)+.2*(nse(q*vec2(2.6,46.))-.5))+near*.16*(fine-.5); return .12; }
    if(k<11.5){ float g=sin(q.x*1150.)*sin(q.y*1150.); b*=1.+near*.2*g+.09*(nse(q*260.)-.5)*mid+.06*(nse(q*22.)-.5); return 0.; }
    if(k<12.5){ float g=nse(q*210.)*.6+nse(q*95.)*.4; b*=1.+mid*.3*(g-.5)+.12*(nse(q*9.)-.5); return .42+.12*g*mid; }
    if(k<13.5){ float g=nse(q*vec2(5.,520.)); b*=1.+mid*.16*(g-.5); return .62; }
    if(k<14.5) return 1.;
    if(k<15.5){ float m=0., v=.5; vec2 g=q*5.; for(int i=0;i<4;i++){ m+=v*nse(g); g=g*2.3+7.; v*=.5; } b*=.86+.3*m+mid*.16*(hsh(floor(q*320.))-.5); return .38; }
    return .92; }
  float seam(float x,float w){ float d=abs(fract(x/w)-.5)*w*2.; float f=fwidth(x)*1.5; return smoothstep(w-.012-f,w-.004,d); }
  void main(){
    vec3 b=vc.rgb;
    if(vc.a>16.95){ vec3 c=texture(tex,vc.rg).rgb; o=vec4(paper.r>=0.?mix(paper,c,dim):c*dim,alpha); return; }
    if(vc.a>.5&&vc.a<2.5&&vn.y>1.5||vc.a>.5&&vc.a<2.5&&abs(fract(vc.a+.5)-.5)>.004){
      float wood=step(vc.a,1.5), kind=floor(vn.y+.5), an=(vc.a-(wood>.5?1.:2.))/.4*1.5707963; vec2 q=mat2(cos(an),sin(an),-sin(an),cos(an))*vp.xz;
      if(wood>.5&&kind>1.5){
        // Fischgrät: Stäbe 9 x 45 cm, abwechselnd quer und längs
        const float w=.09, n=5.; vec2 p=q/w, c=floor(p), f=fract(p); float k=mod(c.x-c.y,2.*n), u, v; vec2 id; if(k<n){ u=k+f.x; v=f.y; id=vec2(c.x-k,c.y); } else { float j=2.*n-1.-k; u=j+f.y; v=f.x; id=vec2(c.x,c.y-j)+.5; }
        float e=min(min(v,1.-v),min(u,n-u))*w, fw=length(fwidth(q))*.7, r=fract(sin(dot(id,vec2(12.9898,78.233)))*43758.5), z=clamp(1.4-fw/.05,0.,1.);
        b*=1.-planks*1.15*z*smoothstep(.005+fw,.001,e); b*=1.+z*planks*(.7*(r-.5)+(k<n?.18:-.18)); }
      else if(wood>.5){ float row=floor(q.y/.16), x=q.x+mod(row*.77,1.9); b*=1.-planks*max(seam(q.y,.16),seam(x,1.9)*.8); b*=1.+planks*.35*(fract(sin(row*12.9898+floor(x/1.9)*78.23)*43758.5)-.5); }
      else if(kind>8.5){ vec2 g=vp.xz*1.7; float m=0., a=.5; for(int i=0;i<4;i++){ vec2 c=floor(g), f=fract(g); f=f*f*(3.-2.*f); vec4 h=fract(sin(vec4(dot(c,vec2(127.1,311.7)),dot(c+vec2(1,0),vec2(127.1,311.7)),dot(c+vec2(0,1),vec2(127.1,311.7)),dot(c+1.,vec2(127.1,311.7))))*43758.5); m+=a*mix(mix(h.x,h.y,f.x),mix(h.z,h.w,f.x),f.y); g*=2.3; a*=.5; } b*=1.+(m-.47)*min(planks*1.5,.4); }
      else { float w=kind>1.5?.8:.4; b*=1.-planks*max(seam(q.x,w),seam(q.y,w)); } }
    else if(vc.a>.5&&vc.a<1.5){ float row=floor(vp.z/.16); float s=max(seam(vp.z,.16),seam(vp.x+mod(row*.77,1.9),1.9)*.8); b*=1.-planks*s; b*=1.+planks*.35*(fract(sin(row*12.9898+floor((vp.x+mod(row*.77,1.9))/1.9)*78.23)*43758.5)-.5); }
    float glz=-1.; if(vc.a>9.9){ glz=stoff(b,vc.a,normalize(vn),vp); }
    else if(vc.a>3.5&&vc.a<6.5){
      float h=dot(vp.xz,normalize(vec2(-vn.z,vn.x)+vec2(1e-5,0.)));
      if(vc.a<4.5){ float i=floor(h/.11), r=fract(sin(i*12.9898)*43758.5), z=clamp(1.3-fwidth(h)/.05,0.,1.); b*=1.+z*(.2*(r-.5)+.05*sin(vp.y*2.3+r*40.)*sin(h*95.+r*9.)); b*=1.-(.14+.46*z)*seam(h,.11); }
      else if(vc.a<5.5){ float i=floor(vp.y/.15), r=fract(sin(i*12.9898)*43758.5), z=clamp(1.3-fwidth(vp.y)/.07,0.,1.); b*=1.+z*(.16*(r-.5)+.05*sin(h*2.3+r*40.)*sin(vp.y*80.+r*9.)); b*=1.-(.12+.43*z)*seam(vp.y,.15); }
      else { float i=floor(vp.y/.083), x=h+mod(i,2.)*.125, r=fract(sin(i*12.9898+floor(x/.25)*78.233)*43758.5), z=clamp(1.3-fwidth(h)/.05,0.,1.); b=mix(b*(1.+z*.34*(r-.5)),mix(b,vec3(dot(b,vec3(.333))),.6)*1.25,z*.7*max(seam(vp.y,.083),seam(x,.25))); }
    }
    else if(vc.a>8.5){ b=texture(tex,vc.rg).rgb; if(tc.a>0.) b=tc.rgb*clamp(dot(b,vec3(.3,.59,.11))/tc.a,0.,2.2); if(vc.a>9.25) b=b*.5+vec3(.3,.34,.42); } else if(vc.a>2.5&&vc.a<3.5) b=texture(tex,vc.rg).rgb; else if(vn.y<1.5&&abs(vc.a-2.)<.004){ b*=1.-planks*max(seam(vp.x,.4),seam(vp.z,.4)); }
    float far=1./gl_FragCoord.w, mist=fog.a>0.?1.-exp(-pow(far*fog.a,2.)):0.;
    if(glow>0.){ o=vec4(b,alpha*(1.-mist)); return; }
    vec3 N=normalize(vn); if(snow>0.&&vg>-1.5) b=mix(b,vec3(.95,.97,1.),snow*smoothstep(.55,.9,N.y));
    float sky=.72+.2*N.y+.1*N.x+.06*N.z; sky*=mix(.8,1.,clamp(vp.y/.5+max(N.y,0.),0.,1.));
    vec3 L=vec3(ambient*sky)+max(dot(N,sun.xyz),0.)*sun.w*vec3(1.,.95,.86);
    for(int i=0;i<count;i++){ vec3 d=lp[i]-vp; float q=dot(d,d), v=1.; if(q<lr[i]){ float m=max(lc[i].r,max(lc[i].g,lc[i].b)); L+=mix(lc[i],vec3(m),.35)*1.5; continue; }
      if(abs(lg[i]-vg)>.002){ if(vg<0.||q>90.||lr[i]<0.) continue; v=texture(mask,vec3((vp.xz+N.xz*.14-mb.xy)*mb.zw,ll[i])).r; if(abs(floor(lg[i])-floor(vg))<.5) v=mix(.22,1.,v); if(v<.01) continue; }
      float w=.3+.7*max(dot(N,normalize(d)),0.); L+=lc[i]*v*w/(1.+.42*q); }
    vec3 e=b*L;
    if(vc.a>6.5){ float g=glz>=0.?glz:vc.a>8.5?vc.b:clamp((vc.a-7.)/.9,0.,1.); vec3 V=normalize(eye-vp); if(dot(N,V)<0.) N=-N; float f=.045+.955*pow(1.-max(dot(N,V),0.),5.); vec3 r=reflect(-V,N); float up2=smoothstep(-.15,.55,r.y); vec3 env=mix(vec3(.16,.15,.14),mix(vec3(.62,.68,.75),vec3(1.05,1.1,1.18),smoothstep(.2,.9,r.y)),up2)*(ambient*.55+sun.w*.9);
      if(vc.a>12.95&&vc.a<14.99){ float pol=step(14.,vc.a); e=e*mix(.8,.55,pol)+(env*mix(.45,1.,pol)+.3)*b*mix(.4,.62,pol); }
      e+=env*f*g*g*1.5+vec3(1.,.96,.88)*sun.w*g*g*2.2*pow(max(dot(r,sun.xyz),0.),90.); for(int i=0;i<count;i++){ if(abs(floor(lg[i])-floor(vg))>.5) continue; e+=lc[i]*g*g*.35*pow(max(dot(r,normalize(lp[i]-vp)),0.),60.); } }
    if(paper.r<0.) e*=dim; vec3 q=1.-exp(-e*1.35); if(paper.r>=0.) q=mix(paper,q,dim); q=mix(q,fog.rgb,mist); o=vec4(q,alpha);
  }`;

  /** Ist dieser Mediaplayer ein Fernseher oder hängt er an einem? HomePods laufen auch über „apple_tv“. */
  const isTv = (hass, id) => { const s = hass.states[id], n = `${s?.attributes.friendly_name ?? ""} ${id}`; return s?.attributes.device_class === "tv" || (/^(apple_tv|androidtv|androidtv_remote|webostv|samsungtv|braviatv|roku|philips_js|vizio|panasonic_viera|firetv|kodi|sony_projector)$/.test(hass.entities?.[id]?.platform ?? "") && !/home ?pod/i.test(n)) || /\b(apple.?tv|fire.?tv|fernseher|chromecast)\b/i.test(n); };

  /** Materialien für Möbel: Name, Kennzahl im Shader (0 = glatt, null = durchsichtig) und übliche Farbe. */
  const STUFFS = { glatt: ["Glatt", 0, null], holz: ["Holz", 10, "#a9784a"], stoff: ["Stoff", 11, "#8d929a"], leder: ["Leder", 12, "#6b4630"], metall: ["Metall matt", 13, "#a9aeb3"], chrom: ["Metall glänzend", 14, "#c9ced3"], stein: ["Stein", 15, "#b9b4ab"], lack: ["Lack", 16, "#f1efe9"], glas: ["Glas", null, "#bcd9e2"] };
  /** Bereiche je Möbel: o = Oberfläche, f = Fronten, k = der Rest. */
  const ZONES = (() => { const kasten = { o: "Deckplatte", f: "Fronten", k: "Korpus" }, sofa = { o: "Kissen", k: "Gestell" }, tisch = { o: "Platte", k: "Beine" }, eins = { k: "Alles" }; return {
    table: tisch, desk: tisch, coffee_table: tisch, chair: { o: "Sitz", k: "Lehne und Beine" }, office_chair: { o: "Polster", k: "Gestell" }, sofa, sofa_l: sofa, armchair: sofa, bed: { o: "Bettzeug", k: "Rahmen" },
    nightstand: kasten, dresser: kasten, sideboard: kasten, wardrobe: kasten, tall_cabinet: kasten, kitchen_tall: kasten, kitchen_wall: kasten, fridge: kasten, kitchen: { ...kasten, o: "Arbeitsplatte" }, kitchen_island: { ...kasten, o: "Arbeitsplatte" }, sink: { ...kasten, o: "Arbeitsplatte" },
    shelf: { o: "Böden", k: "Seiten und Rückwand" }, bookcase: { o: "Böden", k: "Seiten und Rückwand" }, box: { o: "Oberseite", k: "Rest" }, washer: { o: "Oberseite", k: "Gehäuse" }, dryer: { o: "Oberseite", k: "Gehäuse" }, dishwasher: { o: "Oberseite", k: "Gehäuse" }, plant: { k: "Topf" }, eins }; })();
  /** Teile eines Modells ohne Bild, nach Farben zusammengefasst; das Größte zuerst. */
  const colorGroups = new WeakMap();
  function modelGroups(d) {
    if (colorGroups.has(d)) return colorGroups.get(d);
    const u = unpackModel(d), n = new Map(); for (const t of u.tint ?? []) n.set(t, (n.get(t) ?? 0) + 1);
    const col = (i) => [u.pal[i * 4], u.pal[i * 4 + 1], u.pal[i * 4 + 2]], groups = [], of = {};
    for (const [i, c] of [...n].sort((a, b) => b[1] - a[1])) { const v = col(i), near = groups.map((g, k) => [Math.hypot(...v.map((q, j) => q - g.c[j])), k]).sort((a, b) => a[0] - b[0])[0]; let k = near?.[1]; if (!near || (near[0] > 46 && groups.length < 6)) k = groups.push({ c: v, n: 0 }) - 1; groups[k].n += c; of[i] = k; }
    const out = { groups, of }; colorGroups.set(d, out); return out;
  }
  const zonesOf = (m, model) => (m.type !== "model" && !m.modell ? Object.entries(ZONES[m.type] ?? ZONES.eins) : !model ? [] : model.v === 3 ? [["alles", "Ganzes Modell"]] : model.v === 2 ? modelGroups(model).groups.map((g, i) => [`c${i}`, `Teil ${i + 1}`, `rgb(${g.c.join()})`]) : [["alles", "Ganzes Modell"]]);

  /** Bodenarten: Name, Material im Plan, Muster (Länge der Normalen im Shader), Grundton. */
  const FLOORS = { dielen: ["Dielen", "wood", 1, "wood"], fisch: ["Parkett, Fischgrät", "wood", 2, "wood"], fliesen: ["Fliesen", "tiles", 1, "tiles"], gross: ["Große Fliesen", "tiles", 2, "tiles"], beton: ["Beton", "concrete", 9, "carpet"], teppich: ["Teppich", "carpet", 1, "carpet"] };
  const floorKind = (floor, boden) => (boden?.muster in FLOORS && FLOORS[boden.muster][1] === (floor === "oak" || !floor ? "wood" : floor === "stone" ? "tiles" : floor) ? boden.muster : ["tiles", "stone"].includes(floor) ? "fliesen" : floor === "concrete" ? "beton" : floor === "carpet" ? "teppich" : "dielen");
  const setFloor = (room, art, winkel, farbe) => { room.floor_material = FLOORS[art][1]; const b = { muster: art, ...(winkel ? { winkel } : {}), ...(farbe ? { farbe } : {}) }; room.boden = b; };
  /** Farbe, Material und Normale eines Bodens. */
  const floorSkin = (r, st) => { const art = floorKind(r.floor, r.boden), [, mat, len, tone] = FLOORS[art], turn = (((((r.boden?.winkel ?? 0) + (art === "fisch" ? 45 : 0)) % 180) + 180) % 180), a = (turn > 90 ? turn - 180 : turn) / 90 * 0.4; return { col: dye(st, r.boden?.farbe, hex(st.floor[tone])), mat: mat === "carpet" ? 0 : (mat === "wood" ? 1 : 2) + (mat === "concrete" ? 0 : a), len }; };

  /** Oberflächen zum Streichen: Name und Kennzahl für den Shader. */
  const COATS = { putz: ["Glatt oder Putz", 0], latten: ["Holz, senkrecht", 4], bretter: ["Holz, waagrecht", 5], klinker: ["Klinker", 6] };
  const PAINTS = [["#f4f1ea", "Weiß"], ["#e8d9b8", "Creme"], ["#e3b96a", "Sonnengelb"], ["#c98a5e", "Terrakotta"], ["#b98350", "Lärche"], ["#8d5a34", "Lasur braun"], ["#54392a", "Dunkelbraun"], ["#a39d93", "Holz vergraut"], ["#c9cbca", "Hellgrau"], ["#7d8387", "Grau"], ["#3d4246", "Anthrazit"], ["#8c2f28", "Schwedenrot"], ["#8fa58a", "Salbei"], ["#6f93ad", "Taubenblau"]];
  /** Gewählte Farbe passend zum Stil: Neon bleibt dunkel, das weiße Modell blass, am Abend ist es außen dämmrig. */
  function dye(st, farbe, base, out) {
    if (!farbe || !/^#[0-9a-f]{6}$/i.test(farbe)) return base;
    const c = hex(farbe);
    if (st.real) return out && !st.day ? c.map((v) => v * 0.78) : c;
    return st === STYLES.neon ? c.map((v, i) => mix(base[i], v * 0.62, 0.82)) : c.map((v, i) => mix(base[i], v, 0.4));
  }

  /** So weit schwingt ein offenes Türblatt auf. */
  const SWING = 1.4;
  /** So weit rücken die Etagen in der auseinandergezogenen Ansicht auseinander (Meter je Etage). */
  const LIFT = 3.7;

  class Scene {
    constructor(canvas) {
      const gl = canvas.getContext("webgl2", { antialias: true, alpha: true, powerPreference: "low-power" });
      if (!gl) throw new Error("WebGL 2 fehlt");
      this.gl = gl;
      const shader = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
      const prog = (this.prog = gl.createProgram());
      gl.attachShader(prog, shader(gl.VERTEX_SHADER, VERT)); gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FRAG)); gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
      this.u = Object.fromEntries(["m", "alpha", "dim", "ambient", "planks", "glow", "paper", "sun", "fog", "snow", "count", "lp", "lc", "lg", "ll", "lr", "tex", "mask", "mb", "tc", "mp", "ms", "my", "up", "eye"].map((n) => [n, gl.getUniformLocation(prog, n)]));
      this.a = ["p", "n", "c", "g"].map((n) => gl.getAttribLocation(prog, n));
      this.buf = gl.createBuffer();
      this.vao = gl.createVertexArray();
      this.shades = gl.createTexture(); this.box2 = [0, 0, 1, 1]; this.setShades(1, 1, 1, new Uint8Array(1));
      this.photos = new Map();
      this.blank = this.texture(new Uint8Array([90, 100, 120, 255]));
    }

    setShades(w, h, n, data) {
      const { gl } = this, T = gl.TEXTURE_2D_ARRAY;
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(T, this.shades); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage3D(T, 0, gl.R8, w, h, n, 0, gl.RED, gl.UNSIGNED_BYTE, data);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(T, k, v);
      gl.activeTexture(gl.TEXTURE0);
    }

    /**
     * Rechnet für jede Lampe aus, wohin ihr Licht fällt: an Wänden ist Schluss, durch offene Türen und fehlende Wände
     * scheint es in den Nachbarraum. Mehrere leicht versetzte Strahlen machen die Schattenkanten weich.
     */
    shade(lamps, openOf) {
      const pts = this.floor.rooms.flatMap((r) => r.pts), n = Math.min(lamps.length, 64);
      if (!pts.length || !n) return;
      const lo = [0, 1].map((k) => Math.min(...pts.map((p) => p[k])) - 0.4), hi = [0, 1].map((k) => Math.max(...pts.map((p) => p[k])) + 0.4), cell = Math.max(0.1, Math.max(hi[0] - lo[0], hi[1] - lo[1]) / 192), w = Math.ceil((hi[0] - lo[0]) / cell), h = Math.ceil((hi[1] - lo[1]) / cell);
      const S = [[lo[0], lo[1], hi[0], lo[1]], [hi[0], lo[1], hi[0], hi[1]], [hi[0], hi[1], lo[0], hi[1]], [lo[0], hi[1], lo[0], lo[1]]];
      for (const q of this.segs) {
        if (!q.hole) { S.push([...q.a, ...q.b]); continue; }
        if (q.hole.blatt) continue; // durch Glas fällt Licht
        const k = clamp(openOf(q.hole), 0, 1), mix2 = (t) => [q.a[0] + (q.b[0] - q.a[0]) * t, q.a[1] + (q.b[1] - q.a[1]) * t];
        if (q.hole.style === "sliding" || k < 0.03) { if (k < 0.97) S.push(q.left ? [...q.a, ...mix2(1 - k)] : [...mix2(k), ...q.b]); }
        else if (q.leaf) { const t = q.leaf.ang * k, c = Math.cos(t), z = Math.sin(t), { hinge: [x, y], u } = q.leaf; S.push([x, y, x + u[0] * c - u[1] * z, y + u[0] * z + u[1] * c]); }
      }
      const cv = (this.shadeCv ??= document.createElement("canvas")); cv.width = w; cv.height = h;
      const g = cv.getContext("2d", { willReadFrequently: true }), out = new Uint8Array(w * h * n), J = 12;
      const ends = S.flatMap(([a, b, c, d]) => [[a, b], [c, d]]);
      for (let i = 0; i < n; i++) {
        g.globalCompositeOperation = "source-over"; g.fillStyle = "#000"; g.fillRect(0, 0, w, h); g.globalCompositeOperation = "lighter"; g.fillStyle = "rgb(22,22,22)";
        for (let j = 0; j < J; j++) {
          const r = 0.05 + 0.2 * (j / J), x = lamps[i].x + Math.cos(j * 2.4) * r, z = lamps[i].z + Math.sin(j * 2.4) * r, rays = [];
          for (const [ex, ez] of ends) { const a = Math.atan2(ez - z, ex - x); rays.push(a - 1e-4, a, a + 1e-4); }
          rays.sort((p, q) => p - q);
          g.beginPath();
          for (const a of rays) {
            const dx = Math.cos(a), dz = Math.sin(a); let best = 40;
            for (const [ax, az, bx, bz] of S) { const ux = bx - ax, uz = bz - az, det = dx * uz - dz * ux; if (Math.abs(det) < 1e-9) continue; const t = ((ax - x) * uz - (az - z) * ux) / det, v = ((ax - x) * dz - (az - z) * dx) / det; if (t > 0 && t < best && v >= -1e-6 && v <= 1.000001) best = t; }
            g.lineTo((x + dx * best - lo[0]) / cell, (z + dz * best - lo[1]) / cell);
          }
          g.fill();
        }
        const d = g.getImageData(0, 0, w, h).data;
        for (let k = 0; k < w * h; k++) out[i * w * h + k] = d[k * 4];
      }
      this.box2 = [lo[0], lo[1], 1 / (w * cell), 1 / (h * cell)];
      this.setShades(w, h, n, out);
    }

    texture(data) {
      const { gl } = this, t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      if (data instanceof Uint8Array) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
      else { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, data); gl.generateMipmap(gl.TEXTURE_2D); }
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, data instanceof Uint8Array ? gl.LINEAR : gl.LINEAR_MIPMAP_LINEAR);
      { const ani = gl.getExtension("EXT_texture_filter_anisotropic"); if (ani) gl.texParameteri(gl.TEXTURE_2D, ani.TEXTURE_MAX_ANISOTROPY_EXT, 4); }
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    }

    /** Foto eines Möbels als Textur; bis es geladen ist, eine graue Fläche. */
    /** Bild eines Fernsehers austauschen. */
    screen(url, canvas) { const old = this.photos.get(url); if (old && old !== this.blank) this.gl.deleteTexture(old); this.photos.set(url, this.texture(canvas)); }
    photo(url) {
      if (/^tv:/.test(url)) return this.photos.get(url) ?? this.blank;
      if (!this.photos.has(url)) {
        this.photos.set(url, this.blank);
        const img = new Image();
        img.onload = () => { this.photos.set(url, this.texture(img));
          // Mittlere Helligkeit, damit umgefärbte Bilder ihre Schatten behalten
          try { const c = document.createElement("canvas"); c.width = c.height = 24; const g = c.getContext("2d", { willReadFrequently: true }); g.drawImage(img, 0, 0, 24, 24); const d = g.getImageData(0, 0, 24, 24).data; let q = 0; for (let i = 0; i < d.length; i += 4) q += d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11; (this.hell ??= new Map()).set(url, clamp(q / (576 * 255), 0.15, 0.95)); } catch { /* bleibt beim Mittelwert */ }
          this.onphoto?.(); };
        img.src = url;
      }
      return this.photos.get(url);
    }

    /** Farbe eines Bauteils: Stil, eigene Farbe des Möbels oder Grundton seines Fotos. */
    tone(name) {
      const own = this.own;
      if (typeof name !== "string") return name;
      if (!own || ["metal", "dark", "water"].includes(name)) return hex(this.st.tone[name]);
      return name === "pale" ? own.map((v) => v + (1 - v) * 0.18) : own;
    }

    /* ---- Bausteine ---- */

    /** Beginnt ein neues Stück, das für sich ein- und ausgeblendet wird. */
    part(info) { this.parts.push((this.now = { t: [], l: [], a: 1, ...info })); return this.now; }
    quad(a, b, c, d, n, col, mat = col.mat ?? 0) { const T = col.glas ? (this.klar ??= []) : this.now.t; for (const v of [a, b, c, a, c, d]) T.push(...v, ...n, ...col, mat, this.group); }
    line(a, b, col) { for (const v of [a, b]) this.now.l.push(...v, 0, 1, 0, ...col, 0, this.group); }

    /** Quader im Möbel: Mitte (u, v), Unterkante y, Maße w (breit) × h (hoch) × d (tief). */
    box(u, y, v, w, h, d, tone, opt = {}) {
      const { o, st } = this, co = Math.cos(o.rot), si = Math.sin(o.rot), col = this.tone(tone);
      const ct = Math.cos(o.tilt ?? 0), sn = Math.sin(o.tilt ?? 0), at = (x0, y0, z) => { const x = x0 * ct - y0 * sn, yy = x0 * sn + y0 * ct; return [o.x + x * co - z * si, o.y + yy, o.z + x * si + z * co]; }, nn = (x, z) => [x * ct * co - z * si, x * sn, x * ct * si + z * co], up = [-sn * co, ct, -sn * si];
      const x0 = u - w / 2, x1 = u + w / 2, z0 = v - d / 2, z1 = v + d / 2, y1 = y + h;
      const A = at(x0, y, z0), B = at(x1, y, z0), C = at(x1, y, z1), D = at(x0, y, z1), E = at(x0, y1, z0), F = at(x1, y1, z0), G = at(x1, y1, z1), H = at(x0, y1, z1);
      // Fotos liegen wie ein Dia auf allen Flächen, die nach oben oder nach vorn zeigen
      const skin = this.skin, on = (side, pts, uv, n) => { [0, 1, 2, 0, 2, 3].forEach((i) => skin[side].push(...pts[i], ...n, ...uv[i], 0, 3, this.group)); };
      if (skin?.oben) on("oben", [E, F, G, H], [[x0, z0], [x1, z0], [x1, z1], [x0, z1]].map(([x, z]) => [clamp(x / skin.w + 0.5, 0, 1), clamp(z / skin.d + 0.5, 0, 1)]), up);
      else this.quad(E, F, G, H, up, opt.top ? this.tone(opt.top) : col);
      if (y > 0.05 || o.tilt) this.quad(A, B, C, D, up.map((v) => -v), col);
      this.quad(A, B, F, E, nn(0, -1), col); this.quad(B, C, G, F, nn(1, 0), col); if (skin?.vorn) on("vorn", [C, D, H, G], [[x1, y], [x0, y], [x0, y1], [x1, y1]].map(([x, yy]) => [clamp(x / skin.w + 0.5, 0, 1), clamp(1 - yy / skin.h, 0, 1)]), nn(0, 1)); else this.quad(C, D, H, G, nn(0, 1), col); this.quad(D, A, E, H, nn(-1, 0), col);
      if (opt.line === false) return;
      const lc = hex(opt.edge ?? st.line);
      for (const [p, q] of [[E, F], [F, G], [G, H], [H, E], [A, E], [B, F], [C, G], [D, H], [A, B], [B, C], [C, D], [D, A]]) this.line(p, q, lc);
    }

    /** Runder Körper (Prisma), oben etwas schmaler mit taper < 1. */
    tube(u, y, v, r, h, tone, taper = 1, sx = 1, sz = 1) {
      const { o, st } = this, co = Math.cos(o.rot), si = Math.sin(o.rot), col = this.tone(tone), N = 18, lc = hex(st.line);
      const at = (i, yy, k) => { const a = (i / N) * Math.PI * 2, x = u + Math.cos(a) * r * k * sx, z = v + Math.sin(a) * r * k * sz; return [o.x + x * co - z * si, o.y + yy, o.z + x * si + z * co]; };
      const mid = [o.x + u * co - v * si, o.y + y + h, o.z + u * si + v * co];
      for (let i = 0; i < N; i++) {
        const a = at(i, y, 1), b = at(i + 1, y, 1), c = at(i + 1, y + h, taper), d = at(i, y + h, taper), w = ((i + 0.5) / N) * Math.PI * 2 + o.rot;
        this.quad(a, b, c, d, [Math.cos(w), 0, Math.sin(w)], col);
        for (const p of [mid, c, d]) (col.glas ? (this.klar ??= []) : this.now.t).push(...p, 0, 1, 0, ...col, col.mat ?? 0, this.group);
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

    legs(w, d, h, t = 0.05, tone = "wood") { for (const i of [-1, 1]) for (const j of [-1, 1]) this.box((i * (w - t)) / 2, 0, (j * (d - t)) / 2, t, h, t, tone); }
    /** Farbe und Material eines Bereichs; ohne eigene Farbe gilt die übliche des Materials. */
    stuff(z, name) {
      const [, id, usual] = STUFFS[z.art] ?? STUFFS.glatt, base = hex(this.st.tone[typeof name === "string" ? name : "body"]), farbe = z.farbe ?? usual, c = [...(farbe ? dye(this.st, farbe, base) : this.tone(name))];
      if (id === null) c.glas = true; else if (id) { const r = ((this.o.rot % Math.PI) + Math.PI) % Math.PI; c.mat = id + 0.05 + (r / Math.PI) * 0.9; }
      return c;
    }

    furniture(m) {
      if (m.modell) return this.model(m);
      if (m.modell === null) return; // wird noch geholt
      const { w, d, h, type } = m, Z = m.flaechen ?? {}, zones = ZONES[type] ?? ZONES.eins, tones = { table: 0, desk: 0, coffee_table: 0 },
        // Welcher Bereich ist gemeint? Das ergibt sich aus Möbel und Grundton des Teils
        zone = (t) => (typeof t !== "string" ? null : /^(sofa|sofa_l|armchair)$/.test(type) ? (t === "pale" ? "o" : "k") : type === "bed" ? (t === "wood" ? "k" : "o") : type in tones ? "o" : type === "chair" || type === "office_chair" ? (t === "soft" ? "o" : "k") : /^(shelf|bookcase)$/.test(type) ? (t === "front" ? "o" : "k") : /^(kitchen|kitchen_island|sink)$/.test(type) && t === "wood" ? "o" : ["dark", "water"].includes(t) || (t === "metal" && type !== "fridge") ? null : "k"),
        pick = (t, z = zone(t)) => (z && Z[z] ? this.stuff(Z[z], t) : t), slab = zones.o && !/^(table|desk|coffee_table|chair|office_chair|sofa|sofa_l|armchair|bed|shelf|bookcase|kitchen|kitchen_island|sink)$/.test(type) && Z.o; let first = true;
      const B = (u, y, v, w, h, d, t, opt) => {
        // Seitenteile des Regals gehören zum Korpus
        const z = /^(shelf|bookcase)$/.test(type) && t === "front" && w < 0.04 && h > 0.1 ? "k" : zone(t), c = pick(t, z), top = first && slab; first = false;
        if (!top) return this.box(u, y, v, w, h, d, c, opt);
        this.box(u, y, v, w, h - 0.025, d, c, opt); this.box(u, y + h - 0.025, v, w + 0.006, 0.025, d + 0.006, this.stuff(Z.o, t), opt);
      }, L = (w, d, h, q) => this.legs(w, d, h, q, pick("wood", "k")), U = (u, y, v, r, h, t, ...more) => this.tube(u, y, v, r, h, pick(t, type === "office_chair" ? "k" : zone(t)), ...more),
        F = (w, h, d, cols, rows, y0 = 0) => { if (Z.f) this.box(0, y0 + 0.004, d / 2 + 0.005, w - 0.006, h - y0 - (slab ? 0.03 : 0.006), 0.012, this.stuff(Z.f, "front")); return this.fronts(w, h, d + (Z.f ? 0.022 : 0), cols, rows, y0); }, many = Math.max(1, Math.round(w / 0.6));
      switch (type) {
        case "table": case "desk": B(0, h - 0.04, 0, w, 0.04, d, "wood"); return L(w - 0.08, d - 0.08, h - 0.04, 0.06);
        case "coffee_table": B(0, h - 0.05, 0, w, 0.05, d, "wood"); return L(w - 0.06, d - 0.06, h - 0.05);
        case "chair": B(0, 0.42, 0, w, 0.05, d, "soft"); B(0, 0.47, -d / 2 + 0.025, w, h - 0.47, 0.05, "wood"); return L(w, d, 0.42, 0.04);
        case "office_chair": U(0, 0, 0, w * 0.45, 0.06, "dark"); U(0, 0.06, 0, 0.035, 0.36, "metal"); B(0, 0.42, 0.02, w * 0.8, 0.09, d * 0.75, "soft"); return B(0, 0.55, -d * 0.34, w * 0.72, h - 0.55, 0.07, "soft");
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
        case "nightstand": B(0, 0, 0, w, h, d, "wood"); return F(w, h, d, 1, 2);
        case "dresser": B(0, 0, 0, w, h, d, "wood"); return F(w, h, d, 1, 4);
        case "sideboard": B(0, 0.06, 0, w, h - 0.06, d, "wood"); return F(w, h, d, Math.max(2, Math.round(w / 0.5)), 1, 0.06);
        case "wardrobe": case "tall_cabinet": case "kitchen_tall": B(0, 0, 0, w, h, d, "front"); return w > 0.5 && F(w, h, d, many, type === "kitchen_tall" ? 2 : 1);
        case "shelf": case "bookcase": {
          if (w < 0.1 || h < 0.1 || d < 0.1) return B(0, 0, 0, w, h, d, "metal", { line: w > 0.1 });
          for (const i of [-1, 1]) B((i * (w - 0.03)) / 2, 0, 0, 0.03, h, d, "front");
          B(0, 0, -d / 2 + 0.01, w, h, 0.02, "body", { line: false });
          const n = Math.max(2, Math.round(h / 0.36));
          for (let i = 0; i <= n; i++) B(0, ((h - 0.03) * i) / n, 0, w - 0.06, 0.03, d, "front");
          return;
        }
        case "worktop": return B(0, h - 0.04, 0, w, 0.04, d, "wood");
        case "kitchen": case "kitchen_island": B(0, 0.08, 0, w, h - 0.12, d, "front"); B(0, h - 0.04, 0, w + 0.01, 0.04, d + 0.02, "wood"); return F(w, h - 0.04, d, many, 1, 0.08);
        case "stove": B(0, 0, 0, w, h - 0.02, d, "front"); B(0, h - 0.02, 0, w, 0.02, d, "dark"); B(0, 0.25, d / 2, w - 0.12, 0.4, 0.02, "dark"); for (const i of [-1, 1]) for (const j of [-1, 1]) U(i * w * 0.23, h, j * d * 0.23, 0.085, 0.006, "metal"); return;
        case "sink": B(0, 0.08, 0, w, h - 0.12, d, "front"); B(0, h - 0.04, 0, w + 0.01, 0.04, d + 0.02, "wood"); B(-w * 0.15, h, 0, 0.5, 0.008, d * 0.68, "metal"); B(-w * 0.15, h + 0.008, 0, 0.42, 0.004, d * 0.55, "dark"); B(-w * 0.15, h, -d * 0.4, 0.03, 0.28, 0.03, "metal"); B(-w * 0.15, h + 0.26, -d * 0.28, 0.03, 0.025, 0.2, "metal"); return F(w, h - 0.04, d, many, 1, 0.08);
        case "wc": B(0, 0.38, -d / 2 + 0.08, w, h - 0.38, 0.16, "pale"); U(0, 0, 0.06, w * 0.36, 0.38, "pale", 1.3, 1, 1.15); return U(0, 0.38, 0.06, w * 0.48, 0.04, "front", 1, 1, 1.15);
        case "washbasin": B(0, h - 0.14, 0, w, 0.14, d, "pale"); B(0, h, 0.02, w - 0.1, 0.004, d - 0.12, "water"); B(0, h, -d / 2 + 0.05, 0.03, 0.14, 0.03, "metal"); return U(0, 0, -d * 0.15, 0.08, h - 0.14, "pale");
        case "washer": case "dryer": case "dishwasher": B(0, 0, 0, w, h, d, "pale"); return type !== "dishwasher" && B(0, h * 0.28, d / 2, w * 0.55, h * 0.4, 0.02, "dark");
        case "fridge": B(0, 0, 0, w, h, d, "metal"); return F(w, h, d, 1, 2);
        case "bathtub": { const t = 0.08; for (const i of [-1, 1]) { B((i * (w - t)) / 2, 0, 0, t, h, d, "pale"); B(0, 0, (i * (d - t)) / 2, w - 2 * t, h, t, "pale"); } return B(0, 0.1, 0, w - 2 * t, 0.28, d - 2 * t, "water", { line: false }); }
        case "shower": B(0, 0, 0, w, 0.05, d, "pale"); B(-w / 2 + 0.12, 0.05, -d / 2 + 0.05, 0.03, h - 0.05, 0.03, "metal"); return U(-w / 2 + 0.2, h - 0.03, -d / 2 + 0.2, 0.11, 0.02, "metal");
        case "tv": {
          const q = Math.min(d, 0.06), rim = Math.min(0.018, w * 0.02), z = q / 2 + 0.004; B(0, 0, 0, w, h, q, "dark"); if (!m.schirm) return;
          const { o } = this, co = Math.cos(o.rot), si = Math.sin(o.rot), at = (x, y) => [o.x + x * co - z * si, o.y + y, o.z + x * si + z * co], n = [-si, 0, co], P = [[-w / 2 + rim, h - rim, 0, 0], [w / 2 - rim, h - rim, 1, 0], [w / 2 - rim, rim, 1, 1], [-w / 2 + rim, rim, 0, 1]];
          this.bild = { url: `tv:${m.schirm}`, t: [0, 1, 2, 0, 2, 3].flatMap((i) => [...at(P[i][0], P[i][1]), ...n, P[i][2], P[i][3], 0, 17, this.group]) }; return;
        }
        case "plant": U(0, 0, 0, w * 0.28, h * 0.25, "wood", 1.2); return U(0, h * 0.25, 0, w * 0.3, h * 0.7, this.st === STYLES.neon ? hex("#1f6a5c") : hex("#5f8452"), 0.7);
        case "picture": return B(0, 0, 0, w, h, d, "wood");
        case "kitchen_wall": B(0, 0, 0, w, h, d, "front"); return F(w, h, d, many, 1);
        case "fireplace": B(0, 0, 0, w, h, d, "dark"); return B(0, h * 0.35, d / 2, w * 0.7, h * 0.35, 0.02, [0.95, 0.5, 0.2], { line: false });
        case "christmas_tree": { const g = this.st === STYLES.neon ? hex("#1f7a5c") : hex("#3f6b43"); U(0, 0, 0, 0.05, h * 0.15, "wood"); for (const [y, r, k] of [[0.12, 0.5, 0.4], [0.38, 0.38, 0.35], [0.62, 0.26, 0.38]]) U(0, h * y, 0, w * r, h * k, g, 0.08); return; }
        case "rug": return B(0, 0, 0, w, 0.012, d, "soft");
        case "stairwell": return B(0, 0.002, 0, w, 0.004, d, "dark");
        default: return B(0, 0, 0, w, h, d, "body");
      }
    }

    /** Eingelesenes 3D-Modell, auf die Maße des Möbels gebracht. */
    /** Zeichnet ein eigenes Modell; false, wenn diese Fassung der Karte es nicht lesen kann. */
    model(m) {
      try { if ((m.modell.v ?? 1) > 3) throw new Error("neueres Format"); unpackModel(m.modell); } catch (err) { console.warn("Raumblick: Modell übersprungen.", err); this.broken = true; return false; }
      const { p, c, idx, vn, fn, lines, fine, tint, pal, uv, sheen } = unpackModel(m.modell), { o } = this, co = Math.cos(o.rot), si = Math.sin(o.rot), lc = hex(this.st.line), neon = this.st === STYLES.neon, body = hex(this.st.tone.pale);
      const at = (i) => { const x = (p[i * 3] / 32767) * (m.w / 2), y = ((p[i * 3 + 1] / 32767 + 1) * m.h) / 2, z = (p[i * 3 + 2] / 32767) * (m.d / 2); return [o.x + x * co - z * si, o.y + y, o.z + x * si + z * co]; };
      const real = (v) => { const x = v[0] / m.w, y = (v[1] / m.h) * 0.5 * 2, z = v[2] / m.d, k = Math.hypot(x, y, z) || 1; return [(x * co - z * si) / k, y / k, (x * si + z * co) / k]; };
      // Ein Modell mit Bild braucht ein eigenes Stück, weil je Stück nur ein Bild gezeichnet werden kann
      if (uv && !this.own) { const { t, l, ...info } = this.now; void t; void l; this.part({ ...info, url: m.modell.x, farbton: m.flaechen?.alles?.farbe ? dye(this.st, m.flaechen.alles.farbe, body) : null }); }
      if (fine) {
        // Viele Dreiecke: einmal ausrechnen und behalten, solange Platz und Stil gleich bleiben
        const key = [o.x, o.y, o.z, o.rot, m.w, m.h, m.d, neon, this.group, this.own ?? "", JSON.stringify(m.flaechen ?? "")].join(), cache = (this.fine ??= new Map()), kept = cache.get(m.modell);
        let data = kept?.key === key ? kept.data : null;
        if (!data) {
          const out = new Float32Array(idx.length * 11), P = new Float32Array(p.length); for (let i = 0; i < p.length / 3; i++) P.set(at(i), i * 3);
          const teile = !uv && m.flaechen ? modelGroups(m.modell) : null, neu = teile?.groups.map((g, i) => { const z = m.flaechen[`c${i}`]; return z ? this.stuff(z.farbe || STUFFS[z.art]?.[2] == null ? { ...z, farbe: z.farbe ?? `#${g.c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}` } : { ...z, farbe: `#${g.c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}` }, "body") : null; });
          const glanz = uv && m.flaechen?.alles?.art ? { glatt: 0.1, holz: 0.15, stoff: 0, leder: 0.5, metall: 0.65, chrom: 1, stein: 0.35, lack: 0.92, glas: 1 }[m.flaechen.alles.art] : null;
          for (let t = 0, w = 0; t < idx.length; t += 3) {
            const other = neu?.[teile.of[tint[t / 3]]];
            const f = fn[t / 3], fr = real(f), q = uv ? 0 : tint[t / 3] * 4, rgb = other ?? (uv ? this.own : this.own) ?? (uv ? null : [0, 1, 2].map((n) => { const v = pal[q + n] / 255; return neon ? v * 0.5 + body[n] * 0.4 : v; })), mat = other ? other.glas ? 7.9 : other.mat ?? 0 : uv ? (this.own ? 7.35 : neon ? 9.5 : 9) : 7 + (pal[q + 3] / 255) * 0.9;
            for (let j = 0; j < 3; j++) { const i = idx[t + j] * 3, l = Math.hypot(vn[i], vn[i + 1], vn[i + 2]) || 1, soft = (vn[i] * f[0] + vn[i + 1] * f[1] + vn[i + 2] * f[2]) / l > 0.72, N = soft ? real([vn[i], vn[i + 1], vn[i + 2]]) : fr; out[w++] = P[i]; out[w++] = P[i + 1]; out[w++] = P[i + 2]; out[w++] = N[0]; out[w++] = N[1]; out[w++] = N[2]; if (rgb) { out[w++] = rgb[0]; out[w++] = rgb[1]; out[w++] = rgb[2]; } else { const e = idx[t + j]; out[w++] = uv[e * 2] / 65535; out[w++] = uv[e * 2 + 1] / 65535; out[w++] = glanz ?? sheen[e] / 255; } out[w++] = mat; out[w++] = this.group; }
          }
          data = out; cache.set(m.modell, { key, data }); if (cache.size > 24) cache.delete(cache.keys().next().value);
        }
        // ein Möbel kann schon andere Teile im selben Paket haben
        if (this.now.t.length) { const old = this.now.t, all = new Float32Array(old.length + data.length); all.set(old); all.set(data, old.length); this.now.t = all; } else this.now.t = data;
        return;
      }
      for (let t = 0; t < idx.length; t += 3) {
        const f = fn[t / 3], fr = real(f);
        for (let j = 0; j < 3; j++) {
          const i = idx[t + j], v = [vn[i * 3], vn[i * 3 + 1], vn[i * 3 + 2]], k = Math.hypot(...v) || 1, soft = (v[0] * f[0] + v[1] * f[1] + v[2] * f[2]) / k > 0.72;
          const rgb = this.own ?? [c[i * 3] / 255, c[i * 3 + 1] / 255, c[i * 3 + 2] / 255];
          this.now.t.push(...at(i), ...(soft ? real(v) : fr), ...(neon && !this.own ? rgb.map((q, n) => q * 0.45 + body[n] * 0.55) : rgb), 0, this.group);
        }
      }
      if (neon || lines.length < 4000) for (let k = 0; k < lines.length; k += 2) this.line(at(lines[k]), at(lines[k + 1]), lc);
    }

    /* ---- Etage aufbauen ---- */

    /** Möbel und frei stehende Wände einer Etage. */
    things(floor, rooms, st) {
      const near = (p) => rooms.findIndex((r) => r.walls && inside(p, r.pts));
      const seen = new Set();
      for (const m of floor.boxes) {
        const i = near([m.x, m.z]), r = rooms[i] ?? null;
        const key = [m.x, m.z, m.w, m.d].map((v) => v.toFixed(2)).join();
        const deck = m.h > 1.9 && m.w * m.d > 2.5;
        if (deck && seen.has(key)) continue;
        if (deck) seen.add(key);
        this.group = r?.group ?? -1;
        this.o = { x: m.x, y: m.y, z: m.z, rot: m.rot, tilt: m.tilt };
        const high = m.y > 1.6 || deck, last = this.now;
        if (!(last.kind === "stuff" && last.room === r && last.high === high && last.url == null)) this.part({ kind: "stuff", room: r, high });
        this.own = m.farbe ? hex(m.farbe) : null;
        this.skin = m.foto && !high ? { w: m.w, d: m.d, h: m.h, vorn: m.foto.vorn ? [] : null, oben: m.foto.oben ? [] : null } : null;
        this.klar = this.bild = null; this.furniture(m);
        if (this.bild) { this.part({ kind: "stuff", room: r, high: false, url: this.bild.url }).t = this.bild.t; this.bild = null; }
        if (this.klar) { this.part({ kind: "stuff", room: r, high: false, url: "", a: 0.4 }).t = this.klar; this.klar = null; }
        const skin = this.skin;
        this.own = this.skin = null;
        for (const side of ["vorn", "oben"]) if (skin?.[side]?.length) { const p = this.part({ kind: "stuff", room: r, high: false, url: m.foto[side] }); p.t = skin[side]; }
      }
      for (const w of floor.free) {
        const len = Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]), mid = [(w.a[0] + w.b[0]) / 2, (w.a[1] + w.b[1]) / 2], r = rooms[near(mid)] ?? null;
        this.group = r?.group ?? -1;
        this.o = { x: mid[0], y: 0, z: mid[1], rot: Math.atan2(w.b[1] - w.a[1], w.b[0] - w.a[0]) };
        this.part({ kind: "stuff", room: r, high: false });
        this.box(0, 0, 0, len, w.h, w.t, hex((st.real && w.farbe) || st.wall), { edge: st.top });
      }
      this.o = { x: 0, y: 0, z: 0, rot: 0 };
    }

    /** Böden der Räume. */
    ground2(rooms, st, group) {
      for (const r of rooms) {
        const { col, mat, len } = floorSkin(r, st);
        for (const t of triangles(r.pts)) for (const [x, z] of t) this.now.t.push(x, 0, z, 0, len, 0, ...col, mat, group ?? r.group);
      }
    }

    /** Die Etage darunter, damit sie durchscheinen kann. */
    under(floor, dy, st) {
      const from = this.parts.length, keep = [this.segs, this.floor, this.faces], rooms = floor.rooms.filter((r) => r.walls), groups = rooms.map((r) => r.group);
      this.segs = this.faces = null; this.floor = floor; rooms.forEach((r) => { r.group = -1; }); this.group = -1;
      this.part({ kind: "floor" }); this.ground2(rooms, st, -1);
      this.wallTo = floor.height; this.walls(rooms, st); this.wallTo = null;
      this.things(floor, rooms, st);
      for (const p of this.parts.slice(from)) { p.ghost = true; p.down = dy; p.room = null; }
      rooms.forEach((r, i) => { r.group = groups[i]; });
      [this.segs, this.floor, this.faces] = keep; this.group = -1;
    }

    build(floor, styleName) {
      const st = (this.st = STYLES[styleName] ?? STYLES.neon), rooms = floor.rooms;
      this.parts = []; this.floor = floor; this.segs = []; this.faces = []; this.fassade = floor.fassade;
      // offen verbundene Räume teilen sich das Licht
      const up = rooms.map((_, i) => i), root = (i) => (up[i] === i ? i : (up[i] = root(up[i])));
      const near = (p) => rooms.findIndex((r) => r.walls && inside(p, r.pts));
      rooms.forEach((r, i) => r.openings.filter((o) => o.type === "gap" && o.width > 0.6).forEach((o) => {
        const a = r.pts[o.edge], b = r.pts[(o.edge + 1) % r.pts.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]), u = [(b[0] - a[0]) / len, (b[1] - a[1]) / len], m = [a[0] + u[0] * o.offset, a[1] + u[1] * o.offset];
        for (const s of [-0.3, 0.3]) { const j = near([m[0] - u[1] * s, m[1] + u[0] * s]); if (j >= 0) up[root(j)] = root(i); }
      }));
      rooms.forEach((r, i) => { r.group = (r.walls ? root(i) : 90 + i) + (i + 1) / 256; });
      this.o = { x: 0, y: 0, z: 0, rot: 0 };
      for (const r of rooms) {
        this.group = r.group;
        this.part({ kind: "floor", room: r });
        const { col, mat, len } = r.walls ? floorSkin(r, st) : { col: hex(st.floor.outside), mat: 0, len: 1 };
        for (const t of triangles(r.pts)) for (const [x, z] of t) this.now.t.push(x, r.walls ? 0 : -0.04, z, 0, len, 0, ...col, mat, r.group);
        if (!r.walls) r.pts.forEach((p, i) => { const q = r.pts[(i + 1) % r.pts.length]; this.line([p[0], -0.03, p[1]], [q[0], -0.03, q[1]], hex(st.line)); });
      }
      this.aura(rooms.filter((r) => r.walls).flatMap((r) => r.pts), floor.below ? floor.below.elevation - floor.elevation - 0.1 : -0.06);
      this.walls(rooms, st);
      this.things(floor, rooms, st);
      this.o = { x: 0, y: 0, z: 0, rot: 0 };
      if (floor.car) { this.group = floor.car.r?.group ?? -1; this.car({ ...floor.car, y: 0, room: floor.car.r }, st); }
      this.fixtures(rooms);
      if (floor.below) this.under(floor.below, floor.below.elevation - floor.elevation - 0.06, st);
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
      this.edgeList = edges;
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
          // Gemeinsame Wand: Hat einer der beiden Räume sie geöffnet, steht dort keine; sonst gilt die niedrigere Höhe
          const full = this.wallTo ?? WALL_H, high = (h) => (h == null ? full : Array.isArray(h) ? Math.max(...h.map((v) => v ?? full)) : Math.min(h, full));
          const H = Math.min(...edges.filter((f) => { if (f === e) return true; const x = mid[0] - f.a[0], z = mid[1] - f.a[1], t = x * f.u[0] + z * f.u[1]; return Math.abs(x * f.u[1] - z * f.u[0]) < 0.12 && t > 0 && t < f.len && Math.abs(f.u[0] * e.u[1] - f.u[1] * e.u[0]) < 0.1; }).map((f) => high(f.h)));
          if (H > 0) this.segment(e, t0, t1, H, at, who, st);
        }
      }
    }

    segment(e, t0, t1, H, at, who, st) {
      const n = [-e.u[1], e.u[0]], mid = at(e, (t0 + t1) / 2), A = who([mid[0] + n[0] * 0.35, mid[1] + n[1] * 0.35]), B = who([mid[0] - n[0] * 0.35, mid[1] - n[1] * 0.35]);
      const half = A && B ? 0.06 : 0.11, lc = hex(st.line), tc = hex(st.top), cap = hex(st.wallTop);
      const seg = this.part({ kind: "wall", n, mid, A, B });
      const P = (t, y, s) => { const p = at(e, t); return [p[0] + n[0] * half * s, y, p[1] + n[1] * half * s]; };
      // Anstrich beider Seiten: Er gehört zur Wand des Raums, innen „i“ und außen „a“
      const coats = [[1, A], [-1, B]].map(([s, r]) => {
        const owner = r ?? A ?? B ?? e.r, f = this.edgeList.find((q) => { if (q.r !== owner) return false; const x = mid[0] - q.a[0], z = mid[1] - q.a[1], t = x * q.u[0] + z * q.u[1]; return Math.abs(x * q.u[1] - z * q.u[0]) < 0.15 && t > -0.01 && t < q.len + 0.01 && Math.abs(q.u[0] * e.u[1] - q.u[1] * e.u[0]) < 0.1; }) ?? e;
        const list = f.r.anstrich?.[f.i]?.[r ? "i" : "a"] ?? [], own = list.find((q) => !q.x), base = own ?? (r ? null : this.fassade), raw = hex(r ? (st.real && r.wand) || st.wall : st.wallOut), at2 = (t) => { const p = at(e, t); return (p[0] - f.a[0]) * f.u[0] + (p[1] - f.a[1]) * f.u[1]; };
        this.faces?.push({ room: f.r.id, edge: f.i, side: r ? "i" : "a", o: [f.a[0] + n[0] * half * s, f.a[1] + n[1] * half * s], u: f.u, n: [n[0] * s, 0, n[1] * s], s0: Math.min(at2(t0), at2(t1)), s1: Math.max(at2(t0), at2(t1)), H, y0: 0, lift: 0 });
        return { s, r, raw, at: at2, col: dye(st, base?.farbe, raw, !r), mat: COATS[base?.art]?.[1] ?? 0, spots: list.filter((q) => q.x) };
      });
      const skin = coats.find((c) => !c.r);
      const front = (t, k) => {
        const p = at(e, t), R = who([p[0] + e.u[0] * k * 0.3, p[1] + e.u[1] * k * 0.3]), side = R ? "i" : "a";
        const f = this.edgeList.find((q) => { if (R ? q.r !== R : q.r !== A && q.r !== B) return false; const x = p[0] - q.a[0], z = p[1] - q.a[1], l = x * q.u[0] + z * q.u[1]; return Math.abs(x * q.u[1] - z * q.u[0]) < 0.25 && l > -0.2 && l < q.len + 0.2 && Math.abs(q.u[0] * e.u[0] + q.u[1] * e.u[1]) < 0.15; }); if (!f) return null;
        const l = (p[0] - f.a[0]) * f.u[0] + (p[1] - f.a[1]) * f.u[1], list = f.r.anstrich?.[f.i]?.[side] ?? [], on = (q) => q.x && l > q.x[0] - 0.15 && l < q.x[1] + 0.15 && q.y[0] < 0.1 && q.y[1] > H - 0.1, base = list.findLast(on) ?? list.find((q) => !q.x) ?? (R ? null : this.fassade);
        return { group: R?.group ?? -1, col: dye(st, base?.farbe, hex(R ? (st.real && R.wand) || st.wall : st.wallOut), !R), mat: COATS[base?.art]?.[1] ?? 0 };
      };
      let ends = null;
      const slab = (a, b, lo, hi) => {
        if (b - a < 0.005 || hi - lo < 0.005) return;
        for (const c of coats) {
          const { s, r } = c, N = [n[0] * s, 0, n[1] * s];
          this.group = r?.group ?? -1;
          this.quad(P(a, lo, s), P(b, lo, s), P(b, hi, s), P(a, hi, s), N, c.col, c.mat);
          // gestrichene Bereiche liegen als dünne Schicht darüber
          c.spots.forEach((q, i) => {
            const m0 = c.at(a), m1 = c.at(b), k = (m1 - m0) / (b - a), u = (q.x[0] - m0) / k + a, v = (q.x[1] - m0) / k + a, l = Math.min(u, v) < t0 + 0.02 && a < t0 ? a : Math.max(a, Math.min(u, v)), h = Math.max(u, v) > t1 - 0.02 && b > t1 ? b : Math.min(b, Math.max(u, v)), y0 = Math.max(lo, q.y[0]), y1 = Math.min(hi, q.y[1]), d = s * (1 + (0.004 + i * 0.002) / half);
            if (h - l > 0.004 && y1 - y0 > 0.004) this.quad(P(l, y0, d), P(h, y0, d), P(h, y1, d), P(l, y1, d), N, dye(st, q.farbe, c.raw, !r), COATS[q.art]?.[1] ?? 0);
          });
        }
        this.group = (A ?? B)?.group ?? -1;
        this.quad(P(a, hi, 1), P(b, hi, 1), P(b, hi, -1), P(a, hi, -1), [0, 1, 0], hi >= H - 0.01 ? cap : hex(st.wall));
        if (lo > 0.02) this.quad(P(a, lo, 1), P(b, lo, 1), P(b, lo, -1), P(a, lo, -1), [0, -1, 0], hex(st.wall));
        ends ??= [front(x0, -1), front(x1, 1)];
        for (const [t, k] of [[a, -1], [b, 1]]) { const end = t === x0 && k < 0 ? ends[0] : t === x1 && k > 0 ? ends[1] : null; if (end) this.group = end.group; this.quad(P(t, lo, 1), P(t, hi, 1), P(t, hi, -1), P(t, lo, -1), [e.u[0] * k, 0, e.u[1] * k], ...(end ? [end.col, end.mat] : skin && (t === x0 || t === x1) ? [skin.col, skin.mat] : [hex(st.wall)])); this.group = (A ?? B)?.group ?? -1; }
      };
      const block = (a, b, more) => { if (b - a > 0.01) this.segs?.push({ a: at(e, a), b: at(e, b), ...more }); }, tall = H > 1.5;
      const x0 = t0 - (t0 < 0.01 ? half : 0), x1 = t1 + (t1 > e.len - 0.01 ? half : 0);
      let pos = x0;
      for (const o of e.r.openings.filter((o) => o.edge === e.i && o.type !== "gap").sort((p, q) => p.offset - q.offset)) {
        const a = clamp(o.offset - o.width / 2, pos, x1), b = clamp(o.offset + o.width / 2, pos, x1);
        if (b - a < 0.05) continue;
        const lo = Math.min(o.sill ?? 0, H), hi = Math.min(lo + (o.height ?? 2), H);
        if (tall) { block(pos, a); if (!(o.type === "door" || o.type === "garage")) block(a, b); }
        slab(pos, a, 0, H); slab(a, b, 0, lo); slab(a, b, hi, H);
        for (const s of [1, -1]) { const q = [P(a, lo, s), P(b, lo, s), P(b, hi, s), P(a, hi, s)]; q.forEach((v, i) => this.line(v, q[(i + 1) % 4], lc)); }
        if (o.type === "window") {
          this.group = -1;
          (seg.glass ??= []).push({ o, a, b, lo, hi, q: [P(a, lo, 0), P(b, lo, 0), P(b, hi, 0), P(a, hi, 0)] });
          const m = P((a + b) / 2, lo, 0), m2 = P((a + b) / 2, hi, 0);
          if (b - a > 1.2 && !o.contact) this.line(m, m2, lc);
        }
        const side = (o.of ?? e.r) === B ? -1 : 1, inner = side === 1 ? A : B;
        if (o.type === "door") {
          const s = side * (o.swing === "out" ? -1 : 1), left = o.hinge !== "right", q = { o, a, b, lo, hi, s, left, room: (s === 1 ? A : B) ?? inner ?? e.r };
          (seg.doors ??= []).push(q);
          const hinge = at(e, left ? a + 0.02 : b - 0.02), w = b - a - 0.04;
          if (tall) block(a, b, { hole: o, left, leaf: { hinge: [hinge[0] + n[0] * half * s, hinge[1] + n[1] * half * s], u: [e.u[0] * w * (left ? 1 : -1), e.u[1] * w * (left ? 1 : -1)], ang: s * (left ? 1 : -1) * SWING } });
        }
        if (o.type === "garage" || o.cover) (seg.blinds ??= []).push({ o, a, b, lo, hi, s: A && B ? 1 : A ? -1 : 1, room: inner ?? e.r });
        pos = b;
      }
      if (tall) block(pos, x1);
      slab(pos, x1, 0, H);
      for (const s of [1, -1]) { this.line(P(x0, H, s), P(x1, H, s), tc); this.line(P(x0, 0, s), P(x1, 0, s), lc); }
      const corner = (t) => { this.line(P(t, H, 1), P(t, H, -1), tc); for (const s of [1, -1]) this.line(P(t, 0, s), P(t, H, s), lc); };
      if (t0 < 0.01) corner(x0);
      if (t1 > e.len - 0.01) corner(x1);
      // Türblätter: geschlossen gebaut, beim Zeichnen gedreht oder geschoben
      const rest = () => { this.o = { x: 0, y: 0, z: 0, rot: 0 }; }, face = Math.atan2(e.u[1], e.u[0]);
      for (const q of seg.doors ?? []) {
        const w = q.b - q.a - 0.04, slide = q.o.style === "sliding", hinge = at(e, q.left ? q.a + 0.02 : q.b - 0.02), off = (half + (slide ? 0.035 : 0)) * q.s, k = q.left ? 1 : -1, p = [hinge[0] + n[0] * off, hinge[1] + n[1] * off];
        this.group = q.room.group;
        const mv = { hole: q.o, leaf: true, at: p, ...(slide ? { slide: [-e.u[0] * k * w * 0.94, -e.u[1] * k * w * 0.94] } : { ang: q.s * k * SWING }) }, sort = q.o.blatt, H2 = q.hi - q.lo - 0.03, rim = sort === "rahmen" ? Math.min(0.1, w * 0.16) : 0;
        this.part({ kind: "stuff", room: q.room, high: false, mv });
        this.o = { x: p[0], y: q.lo, z: p[1], rot: face + (q.left ? 0 : Math.PI) };
        if (!sort) this.box(w / 2, 0.01, 0, w, H2, 0.04, "front");
        else if (rim) { this.box(rim / 2, 0.01, 0, rim, H2, 0.04, "front"); this.box(w - rim / 2, 0.01, 0, rim, H2, 0.04, "front"); this.box(w / 2, 0.01, 0, w - rim * 2, rim * 1.6, 0.04, "front"); this.box(w / 2, 0.01 + H2 - rim, 0, w - rim * 2, rim, 0.04, "front"); }
        else for (const y of [0.2, H2 - 0.26]) if (!slide) this.box(0.04, y, 0, 0.09, 0.05, 0.045, "metal", { line: false });
        this.box(w - 0.08, 1.0, 0, slide ? 0.03 : 0.1, slide ? 0.2 : 0.02, slide ? 0.06 : 0.12, "metal", { line: false });
        // Scheibe als eigenes, durchscheinendes Stück
        if (sort) { this.part({ kind: "glass", wall: seg, mv, dicht: sort === "milch" ? 2.3 : 1.15 }); const milk = sort === "milch" ? st.glass.slice(0, 3).map((v) => v + (1 - v) * 0.65) : st.glass.slice(0, 3); this.box(w / 2, 0.01 + rim * 1.6, 0, w - rim * 2, H2 - rim * 2.6, 0.015, milk); }
        rest();
      }
      // Jalousien und Tore: außen vor der Öffnung, werden nach oben gerafft
      for (const q of seg.blinds ?? []) {
        const mid2 = at(e, (q.a + q.b) / 2), off = (half + 0.035) * q.s, w = q.b - q.a, gate = q.o.type === "garage", step = gate ? 0.45 : 0.1;
        this.group = A && B ? q.room.group : -1;
        this.part({ kind: "stuff", wall: seg, high: false, mv: { hole: q.o, roll: gate && !q.o.cover ? "tor" : "cover", at: mid2, y: q.hi } });
        this.o = { x: mid2[0] + n[0] * off, y: 0, z: mid2[1] + n[1] * off, rot: face };
        for (let y = q.hi - step; y > q.lo - step * 0.6; y -= step) this.box(0, Math.max(q.lo, y), 0, w + 0.04, step * 0.82, 0.025, "metal", { line: gate || st === STYLES.neon });
        this.part({ kind: "stuff", wall: seg, high: false, mv: null }); // Kasten bleibt oben stehen
        this.box(0, q.hi - 0.02, 0, w + 0.1, 0.1, 0.09, "metal");
        rest();
      }
      for (const q of seg.glass ?? []) {
        const side = q.o.of ? (q.o.of === B ? -1 : 1) : A ? 1 : -1, hinge = at(e, q.o.hinge === "right" ? q.b : q.a);
        this.group = -1;
        const glass = this.part({ kind: "glass", wall: seg, ...(q.o.contact ? { mv: { hole: q.o, leaf: true, at: hinge, ang: side * (q.o.hinge === "right" ? -1 : 1) * 0.75 } } : {}) });
        this.quad(...q.q, [n[0], 0, n[1]], st.glass.slice(0, 3));
        if (q.o.contact) q.q.forEach((v, i) => glass.l.push(...v, 0, 1, 0, ...lc, 0, -1, ...q.q[(i + 1) % 4], 0, 1, 0, ...lc, 0, -1));
      }
    }

    fixtures(rooms) {
      for (const r of rooms) for (const l of r.lamps ?? []) {
        const s = l.spot ?? {}, below = this.floor.boxes.filter((b) => b.y < 0.1 && Math.abs(b.x - l.x) < b.w / 2 + 0.05 && Math.abs(b.z - l.z) < Math.max(b.d, 0.3) / 2 + 0.05).reduce((m, b) => Math.max(m, b.h), 0);
        if (s.type && !/^(lamp_|led_)/.test(s.type)) {
          l.y = (s.y ?? 0) + (s.h ?? 1) * 0.6; l.umriss = null; l.leib = 0;
          // Eigenes Modell: Licht im Leuchtkörper, antippbar ist die ganze Leuchte
          const b = this.floor.boxes.find((q) => q.modell && Math.abs(q.x - s.x) < 0.001 && Math.abs(q.z - s.z) < 0.001 && Math.abs(q.h - s.h) < 0.001);
          if (b) try { const o = lampOutline(b.modell), co = Math.cos(b.rot), si = Math.sin(b.rot), to = (q) => [b.x + q.x * b.w * co - q.z * b.d * si, b.y + q.y * b.h, b.z + q.x * b.w * si + q.z * b.d * co]; [l.x, l.y, l.z] = to(o.light); l.leib = o.leib ? (Math.hypot(((o.leib[1] - o.leib[0]) / 2 + 0.02) * b.h, (o.leib[2] * Math.max(b.w, b.d)) / 2) * 1.02) ** 2 : 0; l.umriss = o.bands.map((q) => ({ p: to(q), r: Math.max(q.w * b.w, q.d * b.d) / 2 })); } catch { /* unlesbares Modell: Mitte genügt */ }
          continue; }
        const kind = s.type ?? "lamp_ceiling", base = s.y ?? (kind === "lamp_table" ? below : kind === "lamp_wall" ? 1.75 : kind === "led_strip" ? 0.1 : kind === "lamp_floor" ? 0 : 1.95);
        this.group = r.group;
        this.o = { x: l.x, y: base, z: l.z, rot: s.rot ?? 0, tilt: s.tilt, soft: true };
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

    /** Schein rund um den Grundriss: viele hauchdünne, immer größere Flächen ergeben den weichen Rand. */
    aura(pts, y) {
      if (pts.length < 3) return;
      const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]), sorted = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]), half = (l) => { const h = []; for (const p of l) { while (h.length > 1 && cross(h.at(-2), h.at(-1), p) <= 0) h.pop(); h.push(p); } h.pop(); return h; };
      const hull = [...half(sorted), ...half([...sorted].reverse())], n = hull.length, mid = [0, 1].map((k) => hull.reduce((q, p) => q + p[k], 0) / n), big = Math.max(...[0, 1].map((k) => Math.max(...hull.map((p) => p[k])) - Math.min(...hull.map((p) => p[k])))), R = clamp(big * 0.2, 1.6, 3.4);
      this.group = -1; this.part({ kind: "luft" });
      for (let k = 1; k <= 40; k++) {
        const r = R * (k / 40) ** 1.35, out = [];
        hull.forEach((p, i) => { const a = hull[(i + n - 1) % n], b = hull[(i + 1) % n], w0 = Math.atan2(p[1] - a[1], p[0] - a[0]) - Math.PI / 2; let w1 = Math.atan2(b[1] - p[1], b[0] - p[0]) - Math.PI / 2; while (w1 < w0) w1 += Math.PI * 2; const m = Math.max(1, Math.ceil((w1 - w0) / 0.2)); for (let q = 0; q <= m; q++) { const w = w0 + ((w1 - w0) * q) / m; out.push([p[0] + Math.cos(w) * r, p[1] + Math.sin(w) * r]); } });
        out.forEach((p, i) => { const q = out[(i + 1) % out.length]; for (const [x, z] of [mid, p, q]) this.now.t.push(x, y, z, 0, 1, 0, 1, 1, 1, 0, -1); });
      }
    }
    upload() {
      const { gl } = this;
      let n = 0;
      for (const p of this.parts) { p.t0 = n; p.tn = p.t.length / 11; n += p.tn; }
      for (const p of this.parts) { p.l0 = n; p.ln = p.l.length / 11; n += p.ln; }
      const data = new Float32Array(n * 11);
      for (const p of this.parts) if (p.url) this.photo(p.url);
      for (const p of this.parts) { data.set(p.t, p.t0 * 11); data.set(p.l, p.l0 * 11); p.t = p.l = null; }
      gl.bindVertexArray(this.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      [[3, 0], [3, 12], [4, 24], [1, 40]].forEach(([size, off], i) => { if (this.a[i] < 0) return; gl.enableVertexAttribArray(this.a[i]); gl.vertexAttribPointer(this.a[i], size, gl.FLOAT, false, 44, off); });
    }

    /* ---- Zeichnen ---- */

    draw({ matrix, lights, toCam, focus, vis, lit, sun, fog, snow, hole, spread = 0, eye, look, luft }) {
      this.hole = hole;
      const { gl, u, st } = this;
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      fog ? gl.clearColor(0, 0, 0, 0) : gl.clearColor(...st.bg, 1);
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1.5, 2);
      gl.useProgram(this.prog); gl.bindVertexArray(this.vao);
      gl.uniformMatrix4fv(u.m, false, matrix);
      gl.uniform1f(u.ambient, st.ambient * (sun ? (st.day ? 1.02 + 0.75 * (1 - sun[3] / 0.8) : 1.05) : 1)); gl.uniform4fv(u.sun, sun ?? [0, 1, 0, 0]); gl.uniform3fv(u.eye, eye ?? [0, 50, 0]); gl.uniform4fv(u.fog, fog ?? [0, 0, 0, 0]); gl.uniform1f(u.snow, snow ?? 0); gl.uniform1f(u.planks, st.planks); gl.uniform3fv(u.paper, st.day ? st.bg : [-1, 0, 0]);
      const on = lights.slice(0, 24);
      gl.uniform1i(u.count, on.length);
      if (on.length) { gl.uniform3fv(u.lp, on.flatMap((l) => l.p)); gl.uniform3fv(u.lc, on.flatMap((l) => l.c)); gl.uniform1fv(u.lg, on.map((l) => l.g)); gl.uniform1fv(u.ll, on.map((l) => l.layer)); gl.uniform1fv(u.lr, on.map((l) => l.r2 ?? 0)); }
      gl.uniform1i(u.tex, 0); gl.uniform1i(u.mask, 1); gl.uniform4fv(u.mb, this.box2); gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.shades); gl.activeTexture(gl.TEXTURE0);
      this.move(null);
      let moving = false;
      const mid = focus?.mid, depth = (p) => p[0] * toCam[0] + p[1] * toCam[1];
      const ease1 = (p, goal) => { p.a = Math.abs(goal - p.a) < 0.02 ? goal : p.a + (goal - p.a) * 0.18; if (p.a !== goal) moving = true; };
      for (const p of this.parts) {
        if (p.ghost) { if (p.kind === "wall") p.front = !(p.n[0] * toCam[0] + p.n[1] * toCam[1] > 0 ? p.A : p.B); continue; }
        if (p.near) {
          p.a = 1; if (!eye) continue;
          // Steht es zwischen Kamera und Haus und ragt in die Sichtlinie?
          const n = p.near, dx = eye[0] - look[0], dz = eye[2] - look[1], l2 = dx * dx + dz * dz || 1, k = ((n.x - look[0]) * dx + (n.z - look[1]) * dz) / l2, off = Math.abs((n.x - look[0]) * dz - (n.z - look[1]) * dx) / Math.sqrt(l2), e = n.r / Math.sqrt(l2);
          if (k + e > 0.1 && k - e < 1.05 && off < n.r + 9 * Math.max(0, 1 - k) + 1.5 && n.top + 1 > eye[1] * clamp(k - e, 0, 1)) p.a = 0.07;
          continue;
        }
        if (p.outside) {
          p.a = p.see ?? 1;
          // Auseinandergezogen: Außenwände zum Betrachter hin werden durchsichtig, Anbaudächer verschwinden
          if (p.kind === "wall" && spread && !(p.n[0] * toCam[0] + p.n[1] * toCam[1] > 0 ? p.A : p.B)) p.a = Math.min(p.a, 1 - 0.86 * spread);
          else if (p.cap) p.a *= 1 - spread;
          else if (p.mv?.roll && p.wall) p.a = p.wall.a;
          continue;
        }
        if (p.mv?.roll && p.wall) { p.a = p.wall.a; continue; }
        if (p.kind === "wall") {
          // Wände, hinter denen man etwas sehen will, werden durchsichtig
          const s = p.n[0] * toCam[0] + p.n[1] * toCam[1] > 0, front = s ? p.A : p.B, back = s ? p.B : p.A;
          let goal = 1;
          if (focus) goal = back === focus && front !== focus ? 0.1 : p.A === focus || p.B === focus ? 1 : depth(p.mid) > depth(mid) - 0.2 ? 0.06 : 0.55;
          else if (!front) goal = 0.16;
          ease1(p, goal);
        } else if (p.kind === "stuff" && p.high) ease1(p, focus === p.room ? 0.3 : focus ? 0.12 : 0.5);
      }
      const paintAll = (p, lines, a) => { if (p.mv) this.move(p.mv); paint(p, lines, a); if (p.mv) this.move(null); };
      const show = (p, lines, a) => {
        if (p.mv) this.move(p.mv);
        const warn = lines && p.mv?.leaf && this.hole?.(p.mv.hole).an;
        if (warn) this.tint([1, 0.78, 0.44]);
        paint(p, lines, warn ? Math.max(a, 0.95) : a);
        if (warn) this.tint(null);
        if (p.mv) this.move(null);
      };
      const paint = (p, lines, a) => {
        const r = p.room, dim = r ? 0.35 + 0.65 * vis(r) : p.kind === "wall" && focus && p.A !== focus && p.B !== focus ? 0.5 : 1;
        gl.uniform1f(u.dim, dim); gl.uniform1f(u.alpha, a); gl.uniform1f(u.up, p.down ?? (p.lift ?? 0) * spread * LIFT);
        if (p.url) { gl.bindTexture(gl.TEXTURE_2D, this.photo(p.url)); const c = p.farbton; gl.uniform4f(u.tc, ...(c ?? [0, 0, 0]), c ? this.hell?.get(p.url) ?? 0.5 : 0); }
        if (lines) gl.drawArrays(gl.LINES, p.l0, p.ln); else gl.drawArrays(gl.TRIANGLES, p.t0, p.tn);
      };
      gl.uniform1f(u.glow, 0);
      const seen = this.parts.filter((p) => !p.ghost && !(p.inner && spread < 0.03)), solid = seen.filter((p) => p.a > 0.97 && p.kind !== "glass" && p.kind !== "lamp" && p.kind !== "luft"), clear = seen.filter((p) => p.a <= 0.97 && p.a > 0.02 && (p.kind === "wall" || p.kind === "stuff") && p.tn);
      const ghosts = this.parts.filter((p) => p.ghost && !p.blass && p.kind !== "glass" && !p.front && !p.wall?.front);
      if (ghosts.length) {
        // Untere Etage: erst nur die Tiefe, dann die vorderste Fläche zart darüber, damit sich nichts aufschaukelt
        gl.colorMask(false, false, false, false); ghosts.forEach((p) => paintAll(p, false, 1));
        gl.colorMask(true, true, true, true); ghosts.forEach((p) => paintAll(p, false, st.day ? 0.26 : 0.3));
        gl.uniform1f(u.glow, 1);
        for (const p of this.parts) if (p.ghost && !p.blass && p.ln && p.kind !== "glass") paintAll(p, true, st.lineA * (p.front ? 0.2 : 0.26));
        for (const p of this.parts) if (p.ghost && p.kind === "glass") { const on = lit?.(p.wall.A) || lit?.(p.wall.B); if (on) this.tint([1, 0.8, 0.46]); paintAll(p, false, on ? 0.5 : 0.1); if (on) this.tint(null); }
        gl.uniform1f(u.glow, 0);
      }
      solid.forEach((p) => show(p, false, 1));
      gl.uniform1f(u.glow, 1);
      for (const p of seen) if (p.kind === "lamp") { const c = p.lamp.show ?? [0.3, 0.36, 0.45]; gl.uniform1f(u.alpha, 1); gl.uniform1f(u.up, (p.lift ?? 0) * spread * LIFT); gl.vertexAttrib1f(this.a[3], 0); this.tint(c); gl.drawArrays(gl.TRIANGLES, p.t0, p.tn); this.tint(null); }
      solid.forEach((p) => p.ln && show(p, true, st.lineA * (p.room ? 0.25 + 0.75 * vis(p.room) : focus && p.kind === "wall" && p.A !== focus && p.B !== focus ? 0.3 : 1)));
      // Das abwesende Auto: ein zarter Schleier über allem, was schon da ist
      const pale = this.parts.filter((p) => p.blass && p.tn);
      if (pale.length) {
        gl.uniform1f(u.glow, 0); gl.colorMask(false, false, false, false); pale.forEach((p) => paintAll(p, false, 1));
        gl.colorMask(true, true, true, true); pale.forEach((p) => paintAll(p, false, p.blass)); gl.uniform1f(u.glow, 1); pale.forEach((p) => p.ln && paintAll(p, true, st.lineA * p.blass * 1.4));
      }
      gl.depthMask(false);
      gl.uniform1f(u.glow, 1);
      for (const p of seen) if (p.kind === "luft") { const c = spread > 0.05 ? null : luft?.(); if (c) { this.tint(c.slice(0, 3)); paint(p, false, c[3]); this.tint(null); } }
      gl.uniform1f(u.glow, 0);
      clear.forEach((p) => show(p, false, p.a));
      gl.uniform1f(u.glow, 1);
      for (const p of seen) if (p.kind === "glass" && p.outside) { const q = p.wall, on = lit?.(q.A) || lit?.(q.B); this.tint(on ? [1, 0.8, 0.46] : st.glass.slice(0, 3)); show(p, false, (on ? 0.95 : 0.75) * (0.25 + 0.75 * (p.wall.see ? 1 : p.wall.a))); this.tint(null); }
      for (const p of seen) if (p.kind === "glass" && !p.outside) show(p, false, Math.min(0.85, st.glass[3] * (p.dicht ?? 1)) * (0.35 + 0.65 * p.wall.a));
      gl.uniform1f(u.dim, 1); for (const p of seen) if (p.kind === "glass" && p.ln) show(p, true, st.lineA * (0.3 + 0.7 * (p.wall.a ?? 1)));
      clear.forEach((p) => p.ln && show(p, true, st.lineA * Math.min(1, 0.18 + p.a * 1.1)));
      gl.depthMask(true); gl.uniform1f(u.up, 0);
      return moving;
    }

    /** Stellt ein bewegliches Teil: Türblatt drehen oder schieben, Jalousie nach oben raffen. */
    move(mv) {
      const { gl, u } = this;
      if (!mv) { gl.uniform3f(u.mp, 0, 0, 0); gl.uniform2f(u.ms, 0, 0); gl.uniform2f(u.my, 0, 1); return; } // Ruhelage
      const h = this.hole?.(mv.hole) ?? { auf: 0.6, zu: 1 };
      gl.uniform3f(u.mp, mv.at[0], mv.at[1], mv.ang ? mv.ang * h.auf : 0);
      gl.uniform2f(u.ms, mv.slide ? mv.slide[0] * h.auf : 0, mv.slide ? mv.slide[1] * h.auf : 0);
      gl.uniform2f(u.my, mv.y ?? 0, mv.roll ? Math.max(0.05, mv.roll === "tor" ? 1 - h.auf : h.zu) : 1);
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

  /* ================= 3D-Modelle (GLB, glTF) einlesen und klein rechnen ================= */

  const b64 = (bytes) => { let s = ""; for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192)); return btoa(s); };
  const unb64 = (t) => Uint8Array.from(atob(t), (c) => c.charCodeAt(0));

  /** Zahlenfolge als Unterschiede zum Vorgänger, kleine Werte brauchen ein Byte. */
  function squeeze(list, stride = 1) {
    const out = [], last = new Array(stride).fill(0);
    for (let c = 0; c < stride; c++) for (let i = c; i < list.length; i += stride) { const d = list[i] - last[c]; last[c] = list[i]; let v = d < 0 ? -d * 2 - 1 : d * 2; while (v > 127) { out.push((v & 127) | 128); v >>>= 7; } out.push(v); }
    return out;
  }
  function spread(bytes, at, n, stride = 1) {
    const out = new Int32Array(n);
    for (let c = 0; c < stride; c++) { let last = 0; for (let i = c; i < n; i += stride) { let v = 0, s = 0, b; do { b = bytes[at.i++]; v |= (b & 127) << s; s += 7; } while (b & 128); last += v & 1 ? -((v + 1) >> 1) : v >> 1; out[i] = last; } }
    return out;
  }
  const flate = async (bytes, back) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(back ? new DecompressionStream("deflate-raw") : new CompressionStream("deflate-raw"))).arrayBuffer());
  const zipped = new WeakMap(), opened = new WeakMap(), shorts = (t, T) => new T(unb64(t).buffer);
  /** Packt ein Modell fürs Speichern: Dreiecke nach Nachbarschaft geordnet, Punkte auf 12 Bit, dann verdichtet. `most` = Platz fürs Bild. */
  async function packModel(d, most) {
    if (d.v === 4 || !d.p || !d.i) return d;
    const had = zipped.get(d); if (had && had.most <= most) return had.out;
    const old = d.v ?? 0, P = shorts(d.p, Int16Array), I = shorts(d.i, Uint16Array), nv = P.length / 3, nt = I.length / 3, U = old === 3 ? shorts(d.u, Uint16Array) : null, G = old === 3 ? unb64(d.g) : null, C = old ? null : unb64(d.c), tone = old === 2 ? unb64(d.t) : null;
    const first = new Int32Array(nv + 1), near = new Int32Array(nt * 3); for (const v of I) first[v + 1]++; for (let i = 0; i < nv; i++) first[i + 1] += first[i]; { const at = first.slice(); for (let i = 0; i < nt * 3; i++) near[at[I[i]]++] = (i / 3) | 0; }
    const done = new Uint8Array(nt), map = new Int32Array(nv).fill(-1), inv = [], code = [], tint = [], stack = []; let hi = 0;
    for (let s = 0; s < nt; s++) {
      if (done[s]) continue; done[s] = 1; stack.push(s);
      while (stack.length) {
        const t = stack.pop(); if (tone) tint.push(tone[t]);
        for (let j = 0; j < 3; j++) { const v = I[t * 3 + j]; if (map[v] < 0) { map[v] = inv.length; inv.push(v); } let c = hi - map[v]; if (!c) hi++; while (c > 127) { code.push((c & 127) | 128); c >>>= 7; } code.push(c); }
        for (let j = 0; j < 3; j++) { const v = I[t * 3 + j]; for (let k = first[v]; k < first[v + 1]; k++) if (!done[near[k]]) { done[near[k]] = 1; stack.push(near[k]); } }
      }
    }
    const get = (A, n, f) => { const l = new Int32Array(inv.length * n); inv.forEach((v, i) => { for (let k = 0; k < n; k++) l[i * n + k] = f(A[v * n + k]); }); return squeeze(l, n); };
    const bytes = Uint8Array.from([code, get(P, 3, (v) => Math.round(v / 16)), ...(U ? [get(U, 2, (v) => Math.round(v / 16)), get(G, 1, (v) => v >> 4)] : []), ...(C ? [get(C, 3, (v) => v >> 2)] : []), ...(tone ? [squeeze(tint)] : [])].flat());
    const out = { v: 4, a: old, n: [inv.length, nt], z: b64(await flate(bytes)), ...(d.k ? { k: d.k } : {}), ...(d.x ? { x: await fitImage(d.x, most) } : {}) };
    zipped.set(d, { most, out }); return out;
  }
  async function openModel(d) {
    if (d.v !== 4) return d; if (opened.has(d)) return opened.get(d);
    const bytes = await flate(unb64(d.z), true), [nv, nt] = d.n, at = { i: 0 }, I = new Uint16Array(nt * 3); let hi = 0;
    for (let i = 0; i < nt * 3; i++) { let v = 0, s = 0, b; do { b = bytes[at.i++]; v |= (b & 127) << s; s += 7; } while (b & 128); I[i] = hi - v; if (!v) hi++; }
    const raw = (A) => b64(new Uint8Array(A.buffer)), out = { p: raw(Int16Array.from(spread(bytes, at, nv * 3, 3), (v) => clamp(v * 16, -32767, 32767))), i: raw(I) };
    if (d.a) out.v = d.a;
    if (d.a === 3) { out.u = raw(Uint16Array.from(spread(bytes, at, nv * 2, 2), (v) => Math.min(65535, v * 16))); out.g = b64(Uint8Array.from(spread(bytes, at, nv), (v) => v * 17)); out.x = d.x; }
    if (!d.a) out.c = b64(Uint8Array.from(spread(bytes, at, nv * 3, 3), (v) => Math.min(255, v * 4 + 2)));
    if (d.a === 2) { out.t = b64(Uint8Array.from(spread(bytes, at, nt))); out.k = d.k; }
    opened.set(d, out); zipped.set(out, { most: d.x?.length ?? 0, out: d }); return out;
  }
  /** Rechnet ein Bild so weit herunter, dass es in den Platz passt. */
  async function fitImage(x, most) {
    if (x.length <= most) return x;
    try {
      const img = new Image(); img.src = x; await img.decode(); let w = img.naturalWidth, best = x;
      for (let i = 0; i < 9 && best.length > most && w > 300; i++) { const c = document.createElement("canvas"); c.width = c.height = w; const g = c.getContext("2d"); g.imageSmoothingQuality = "high"; g.drawImage(img, 0, 0, w, w); const y = await packed(c, 0.8); if (y.length < best.length) best = y; w = Math.round(w * clamp(Math.sqrt(most / y.length), 0.6, 0.92)); }
      return best;
    } catch { return x; }
  }
  /** Bild je Modell: ein Auto sieht man näher an als Möbel. */
  const PICTURE = 2.4e5, CARPIC = 5e5;
  /** Der Plan, wie er gespeichert wird: Modelle gepackt, bei Platznot mit kleineren Bildern. */
  async function packPlan(plan, goal = Infinity) {
    if (!plan.modelle || typeof CompressionStream === "undefined") return plan;
    const car = plan.live?.automodell?.modell, all = async (k) => { const modelle = {}; for (const [key, m] of Object.entries(plan.modelle)) { const most = Math.round((key === car ? CARPIC : PICTURE) * k), p = await packModel(m, most); modelle[key] = p.x?.length > most ? { ...p, x: await fitImage(p.x, most) } : p; } return { ...plan, modelle }; };
    let k = 1, out = await all(1);
    for (let i = 0; i < 3; i++) { const size = JSON.stringify(out).length; if (size <= goal) break; const pics = Object.values(out.modelle).reduce((n, m) => n + (m.x?.length ?? 0), 0), left = goal - (size - pics); if (left < pics * 0.12) break; out = await all((k *= (left / pics) * 0.93)); }
    return out;
  }
  const openPlan = async (plan) => (Object.values(plan?.modelle ?? {}).some((m) => m.v === 4) ? { ...plan, modelle: Object.fromEntries(await Promise.all(Object.entries(plan.modelle).map(async ([k, m]) => { try { return [k, await openModel(m)]; } catch { return [k, m]; } }))) } : plan);

  /**
   * Ablage für Modelle: Jedes liegt einzeln im Speicher von Home Assistant (frontend/…_system_data) statt im Dashboard.
   * Der Plan enthält nur den Verweis { v: 5, ref }. Der Name ergibt sich aus dem Inhalt, ein Eintrag ändert sich also nie.
   */
  const STORE = "raumblick_modell_", INDEX = "raumblick_modelle";
  const refs = new WeakMap(), fetched = new Map();
  const isOpen = (m) => !!m && (m.v ?? 1) <= 3;
  const refName = (t) => { let a = 0xdeadbeef ^ t.length, b = 0x41c6ce57 ^ t.length, c = 0x9e3779b9; for (let i = 0; i < t.length; i++) { const k = t.charCodeAt(i); a = Math.imul(a ^ k, 2654435761); b = Math.imul(b ^ k, 1597334677); c = Math.imul(c ^ k, 3266489917) ^ (c >>> 15); } return [a ^ (b >>> 16), b ^ (a >>> 13), c].map((v) => (v >>> 0).toString(36)).join("") + t.length.toString(36); };
  const getData = async (hass, key) => (await hass.callWS({ type: "frontend/get_system_data", key }))?.value ?? null;
  const setData = (hass, key, value) => hass.callWS({ type: "frontend/set_system_data", key, value });
  /** Zwischenspeicher im Browser, damit Modelle nicht bei jedem Öffnen neu übertragen werden. Fehlt er, geht es auch ohne. */
  const shelf = {
    open() { return (this.db ??= new Promise((ok) => { try { const q = indexedDB.open("raumblick", 1); q.onupgradeneeded = () => q.result.createObjectStore("modelle"); q.onsuccess = () => ok(q.result); q.onerror = q.onblocked = () => ok(null); setTimeout(() => ok(null), 1500); } catch { ok(null); } })); },
    async run(mode, job) { const db = await this.open(); if (!db) return null; return new Promise((ok) => { try { const q = job(db.transaction("modelle", mode).objectStore("modelle")); q.onsuccess = () => ok(q.result ?? null); q.onerror = () => ok(null); } catch { ok(null); } }); },
    get(ref) { return this.run("readonly", (t) => t.get(ref)); },
    put(ref, m) { return this.run("readwrite", (t) => t.put(m, ref)); },
    /** Behält nur, was der Plan noch braucht. */
    async tidy(keep) { for (const k of (await this.run("readonly", (t) => t.getAllKeys())) ?? []) if (!keep.has(k)) this.run("readwrite", (t) => t.delete(k)); },
  };
  /** Holt ein ausgelagertes Modell; gleichzeitige Anfragen teilen sich eine Übertragung. */
  function fetchStored(hass, m) {
    if (!fetched.has(m.ref)) fetched.set(m.ref, (async () => {
      let d = await shelf.get(m.ref); if (!d?.z) { d = await getData(hass, STORE + m.ref); if (!d?.z) throw new Error("fehlt"); shelf.put(m.ref, d); }
      const out = await openModel(d); refs.set(d, m); return out;
    })().catch((err) => { fetched.delete(m.ref); throw err; }));
    return fetched.get(m.ref);
  }
  /** Ersetzt Verweise durch die Modelle. Was nicht kommt, bleibt als Verweis stehen und geht so nie verloren. */
  async function openStored(hass, plan) {
    const list = Object.entries(plan?.modelle ?? {}).filter(([, m]) => m.v === 5); if (!list.length) return { plan, missing: 0 };
    const modelle = { ...plan.modelle }; let missing = 0;
    await Promise.all([0, 1, 2, 3].map(async () => { for (let e; (e = list.shift()); ) { try { modelle[e[0]] = await fetchStored(hass, e[1]); } catch { missing++; } } }));
    return { plan: { ...plan, modelle }, missing };
  }
  /** Legt die Modelle eines gepackten Plans einzeln ab. Liefert null, wenn dieses Home Assistant das nicht kann oder die Rechte fehlen. */
  async function storeModels(hass, plan, say = () => {}) {
    const list = Object.entries(plan.modelle ?? {}); if (!list.length) return { plan, used: [] };
    try {
      const modelle = {}, used = []; let n = 0;
      for (const [key, m] of list) {
        n++; if (m.v === 5) { modelle[key] = m; used.push(m); continue; } if (m.v !== 4) return null;
        let r = refs.get(m);
        if (!r) {
          const text = JSON.stringify(m), ref = refName(text); say(`Modelle werden gespeichert … ${n} von ${list.length}`);
          if (!(await getData(hass, STORE + ref))?.z) { await setData(hass, STORE + ref, m); if (!(await getData(hass, STORE + ref))?.z) return null; }
          r = { v: 5, ref, n: text.length }; refs.set(m, r); shelf.put(ref, m);
        }
        modelle[key] = r; used.push(r);
      }
      return { plan: { ...plan, modelle }, used };
    } catch (err) { console.info("Raumblick: Modelle bleiben im Dashboard.", err?.message ?? err?.code ?? err); return null; }
  }
  /** Merkt sich, welches Dashboard welche Modelle braucht. Was 30 Tage niemand braucht, wird geleert. */
  async function sweepModels(hass, where, used) {
    try {
      const all = { ...((await getData(hass, INDEX)) ?? {}) }, now = Date.now(), need = new Set(used.map((m) => m.ref));
      for (const m of used) { const e = all[m.ref]; all[m.ref] = { n: m.n, wo: [...new Set([...(e?.wo ?? []), where])] }; }
      for (const [ref, e] of Object.entries(all)) {
        if (need.has(ref)) continue;
        const wo = (e.wo ?? []).filter((w) => w !== where), frei = wo.length ? undefined : e.frei ?? now;
        if (frei && now - frei > 30 * 864e5) { await setData(hass, STORE + ref, null); delete all[ref]; } else all[ref] = { n: e.n, wo, ...(frei ? { frei } : {}) };
      }
      await setData(hass, INDEX, all);
    } catch { /* nur Aufräumen, beim nächsten Speichern wieder */ }
  }

  /** So groß darf der Plan werden: Home Assistant nimmt höchstens 4 MB auf einmal an, darin steckt auch das übrige Dashboard. */
  const ROOM = 3.7e6;
  /** Zerlegt eine GLB-Datei in ihren JSON-Teil und ihren Datenteil. */
  function openGlb(buf) {
    const v = new DataView(buf);
    if (buf.byteLength < 20 || v.getUint32(0, true) !== 0x46546c67) throw new Error("Das ist keine GLB-Datei. Lade das Modell im Format GLB herunter.");
    let json = null, bin = null;
    for (let at = 12; at + 8 <= buf.byteLength; ) {
      const len = v.getUint32(at, true), type = v.getUint32(at + 4, true);
      if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, at + 8, len))); else if (type === 0x004e4942) bin = new Uint8Array(buf, at + 8, len);
      at += 8 + len;
    }
    if (!json) throw new Error("Die GLB-Datei ist beschädigt.");
    return { json, bin };
  }

  /** Liest ein glTF-Modell: Dreiecke in Metern mit einer Farbe je Ecke. `load` holt Dateien, auf die es verweist. */
  async function readModel(json, bin, load, tinted = false, most = 2048) {
    if (json.extensionsRequired?.some((x) => /draco|meshopt/i.test(x))) throw new Error("Dieses Modell ist komprimiert gespeichert (Draco oder Meshopt). Lade es ohne Komprimierung herunter.");
    const uri = async (u) => (/^data:/.test(u) ? (await fetch(u)).arrayBuffer() : load ? load(decodeURIComponent(u)) : Promise.reject(new Error("Das Modell besteht aus mehreren Dateien. Lade es als GLB herunter.")));
    const buffers = await Promise.all((json.buffers ?? []).map((b, i) => (b.uri ? uri(b.uri) : i === 0 && bin ? bin : Promise.reject(new Error("Im Modell fehlen Daten.")))));
    const TYPES = { 5120: [Int8Array, 127], 5121: [Uint8Array, 255], 5122: [Int16Array, 32767], 5123: [Uint16Array, 65535], 5125: [Uint32Array, 1], 5126: [Float32Array, 1] }, WIDTH = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
    // Datei und Teilstück ansprechen, ohne sie zu kopieren
    const part = (i) => { const b = buffers[i]; return b instanceof Uint8Array ? [b.buffer, b.byteOffset] : [b, 0]; };
    const read = (i) => {
      const a = json.accessors[i], n = WIDTH[a.type], [T, max] = TYPES[a.componentType];
      if (a.bufferView === undefined) return { n, v: new Float32Array(a.count * n) };
      const bv = json.bufferViews[a.bufferView], size = T.BYTES_PER_ELEMENT, step = bv.byteStride || n * size, [data, off] = part(bv.buffer), from = off + (bv.byteOffset ?? 0) + (a.byteOffset ?? 0);
      if (step === n * size && from % size === 0 && !a.normalized) return { n, v: new T(data, from, a.count * n) };
      const out = new (a.normalized || T === Float32Array ? Float32Array : T)(a.count * n), dv = new DataView(data), get = "get" + T.name.replace("Array", "");
      for (let k = 0; k < a.count; k++) for (let c = 0; c < n; c++) out[k * n + c] = dv[get](from + k * step + c * size, true) / (a.normalized ? max : 1);
      return { n, v: out };
    };
    const pictures = new Map(), picture = async (ti, max = 512) => {
      const src = json.textures?.[ti]?.source ?? json.textures?.[ti]?.extensions?.EXT_texture_webp?.source, im = json.images?.[src];
      if (!im) return null;
      const id = `${src}/${max}`;
      if (!pictures.has(id)) pictures.set(id, (async () => {
        try {
          const bv = im.bufferView !== undefined && json.bufferViews[im.bufferView], data = bv ? new Uint8Array(part(bv.buffer)[0], part(bv.buffer)[1] + (bv.byteOffset ?? 0), bv.byteLength) : await uri(im.uri);
          const bmp = await createImageBitmap(new Blob([data], { type: im.mimeType ?? (/\.png$/i.test(im.uri ?? "") ? "image/png" : "image/jpeg") })), c = document.createElement("canvas"), k = Math.min(1, max / Math.max(bmp.width, bmp.height));
          c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
          const g = c.getContext("2d"); g.drawImage(bmp, 0, 0, c.width, c.height);
          return Object.assign(g.getImageData(0, 0, c.width, c.height), { cv: c });
        } catch { return null; }
      })());
      return pictures.get(id);
    };
    const lin = (v) => clamp(v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055, 0, 1), maps = [], jobs = [];
    const mul = (a, b) => { const o = new Array(16).fill(0); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k]; return o; };
    const local = (n) => { if (n.matrix) return n.matrix; const [x, y, z, w] = n.rotation ?? [0, 0, 0, 1], [a, b, c] = n.scale ?? [1, 1, 1], t = n.translation ?? [0, 0, 0]; return [(1 - 2 * (y * y + z * z)) * a, 2 * (x * y + z * w) * a, 2 * (x * z - y * w) * a, 0, 2 * (x * y - z * w) * b, (1 - 2 * (x * x + z * z)) * b, 2 * (y * z + x * w) * b, 0, 2 * (x * z + y * w) * c, 2 * (y * z - x * w) * c, (1 - 2 * (x * x + y * y)) * c, 0, ...t, 1]; };
    const visit = (i, parent) => {
      const node = json.nodes[i], m = mul(parent, local(node));
      for (const prim of json.meshes?.[node.mesh]?.primitives ?? []) if ((prim.mode ?? 4) === 4 && prim.attributes.POSITION !== undefined) jobs.push({ prim, m });
      for (const c of node.children ?? []) visit(c, m);
    };
    const roots = json.scenes?.[json.scene ?? 0]?.nodes ?? json.nodes?.map((_, i) => i) ?? [];
    for (const r of roots) visit(r, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    const all = jobs.reduce((n, { prim }) => n + Math.floor(json.accessors[prim.indices ?? prim.attributes.POSITION].count / 3), 0);
    if (!all) throw new Error("In der Datei steckt kein sichtbares Modell.");
    if (all > 2e7) throw new Error("Das Modell ist zu fein aufgelöst. Nimm eines mit weniger Dreiecken (bei Meshy: „Remesh“).");
    // Sehr feine Netze: Punkte auf ein Raster ziehen. Dreiecke, die kleiner sind als eine Masche, fallen gleich beim Lesen weg
    const move = (m, v, o, out) => { const x = v[o], y = v[o + 1], z = v[o + 2]; out[0] = m[0] * x + m[4] * y + m[8] * z + m[12]; out[1] = m[1] * x + m[5] * y + m[9] * z + m[13]; out[2] = m[2] * x + m[6] * y + m[10] * z + m[14]; }, A = [0, 0, 0];
    let grid = null, room = all;
    if (all > 9e5) {
      const lo = [1e30, 1e30, 1e30], hi = [-1e30, -1e30, -1e30];
      for (const { prim, m } of jobs) { const { v } = read(prim.attributes.POSITION); for (let i = 0; i < v.length; i += 3) { move(m, v, i, A); for (let k = 0; k < 3; k++) { if (A[k] < lo[k]) lo[k] = A[k]; if (A[k] > hi[k]) hi[k] = A[k]; } } }
      const big = Math.max(...hi.map((v, k) => v - lo[k])) || 1;
      for (const res of [1600, 1100, 750, 520]) {
        grid = { lo, cell: big / res }; room = 0;
        for (const { prim, m } of jobs) {
          const { v } = read(prim.attributes.POSITION), idx = prim.indices !== undefined ? read(prim.indices).v : null, key = new Float64Array(v.length / 3), n = idx ? idx.length : key.length;
          for (let i = 0; i < key.length; i++) { move(m, v, i * 3, A); key[i] = (Math.round((A[0] - lo[0]) / grid.cell) * 2048 + Math.round((A[1] - lo[1]) / grid.cell)) * 2048 + Math.round((A[2] - lo[2]) / grid.cell); }
          for (let k = 0; k + 2 < n; k += 3) { const a = key[idx ? idx[k] : k], b = key[idx ? idx[k + 1] : k + 1], c = key[idx ? idx[k + 2] : k + 2]; if (a !== b && b !== c && a !== c) room++; }
        }
        if (room <= 9e5) break;
      }
    }
    const pos = new Float32Array(room * 9), col = new Float32Array(room * 9), gloss = new Float32Array(room), uvs = new Float32Array(room * 6), which = new Int16Array(room).fill(-1), sheen = new Float32Array(room * 3), P = new Float64Array(9), t = [0, 0, 0], flat = [0, 0, 0, 0, 0, 0]; let w = 0;
    const snap = (v, k) => (grid ? Math.round((v - grid.lo[k]) / grid.cell) * grid.cell + grid.lo[k] : v), wrap = (v) => v - Math.floor(v);
    for (const { prim, m } of jobs) {
      const p = read(prim.attributes.POSITION), idx = prim.indices !== undefined ? read(prim.indices).v : null, mat = json.materials?.[prim.material] ?? {}, pbr = mat.pbrMetallicRoughness ?? {}, alt = mat.extensions?.KHR_materials_pbrSpecularGlossiness;
      const f = pbr.baseColorFactor ?? alt?.diffuseFactor ?? [0.8, 0.8, 0.8, 1], base = json.materials?.[prim.material] && !pbr.baseColorFactor && !alt?.diffuseFactor ? [1, 1, 1] : f, tone = base.slice(0, 3).map(lin), ref = pbr.baseColorTexture ?? alt?.diffuseTexture;
      const img = ref ? await picture(ref.index, most) : null, rt = pbr.metallicRoughnessTexture, rimg = rt ? await picture(rt.index) : null, uv = ref && prim.attributes[`TEXCOORD_${ref.texCoord ?? 0}`] !== undefined ? read(prim.attributes[`TEXCOORD_${ref.texCoord ?? 0}`]).v : null, vc = prim.attributes.COLOR_0 !== undefined ? read(prim.attributes.COLOR_0) : null, count = idx ? idx.length : p.v.length / 3;
      const clear = mat.extensions?.KHR_materials_transmission?.transmissionFactor > 0.3 || (mat.alphaMode === "BLEND" && (f[3] ?? 1) < 0.8), rough = pbr.roughnessFactor ?? 1, coat = mat.extensions?.KHR_materials_clearcoat?.clearcoatFactor ?? 0, shine = clear ? 1 : clamp(Math.max(1.05 - rough * 1.25, coat), 0, 1);
      // Das aufgeklebte Bild behalten: Nummer des Bildes und Lage jeder Ecke darin
      let map = -1; if (img && uv && !clear) { const key = `${ref.index}|${tone}`; map = maps.findIndex((q) => q.key === key); if (map < 0) map = maps.push({ key, tone, img }) - 1; }
      for (let k = 0; k + 2 < count; k += 3) {
        for (let j = 0; j < 3; j++) { t[j] = idx ? idx[k + j] : k + j; move(m, p.v, t[j] * 3, A); for (let c = 0; c < 3; c++) P[j * 3 + c] = snap(A[c], c); }
        if (grid && ((P[0] === P[3] && P[1] === P[4] && P[2] === P[5]) || (P[3] === P[6] && P[4] === P[7] && P[5] === P[8]) || (P[0] === P[6] && P[1] === P[7] && P[2] === P[8]))) continue;
        if (w >= room) break;
        const cu = uv ? (uv[t[0] * 2] + uv[t[1] * 2] + uv[t[2] * 2]) / 3 : 0, cv = uv ? (uv[t[0] * 2 + 1] + uv[t[1] * 2 + 1] + uv[t[2] * 2 + 1]) / 3 : 0;
        gloss[w] = shine; pos.set(P, w * 9);
        if (map >= 0) { const ou = Math.floor(cu), ov = Math.floor(cv); let ok = true; for (let j = 0; j < 3; j++) { flat[j * 2] = uv[t[j] * 2] - ou; flat[j * 2 + 1] = uv[t[j] * 2 + 1] - ov; } for (const v of flat) if (!(v > -0.004 && v < 1.004)) ok = false; if (ok) { which[w] = map; for (let q = 0; q < 6; q++) uvs[w * 6 + q] = clamp(flat[q], 0, 1); } }
        for (let j = 0; j < 3; j++) {
          const o = w * 9 + j * 3, u = uv ? uv[t[j] * 2] : 0, v = uv ? uv[t[j] * 2 + 1] : 0;
          sheen[w * 3 + j] = rimg && uv ? clamp(1.05 - 1.25 * rough * (rimg.data[(Math.min(rimg.height - 1, (wrap(v) * rimg.height) | 0) * rimg.width + Math.min(rimg.width - 1, (wrap(u) * rimg.width) | 0)) * 4 + 1] / 255), 0, 1) : shine;
          let at = -1;
          // etwas zur Dreiecksmitte hin gemessen, damit keine Nachbarfarben hineinlaufen
          if (img && uv) at = (Math.min(img.height - 1, (wrap(v * 0.8 + cv * 0.2) * img.height) | 0) * img.width + Math.min(img.width - 1, (wrap(u * 0.8 + cu * 0.2) * img.width) | 0)) * 4;
          for (let c = 0; c < 3; c++) {
            let q = tone[c]; if (vc) q *= lin(vc.v[t[j] * vc.n + c]); if (at >= 0) q = (q * img.data[at + c]) / 255;
            // Scheiben: dunkel getönt, sonst wären sie im Plan milchig weiß
            if (clear && tinted) q = q * 0.12 + (c === 0 ? 0.05 : c === 1 ? 0.065 : 0.075);
            col[o + c] = q;
          }
        }
        w++;
      }
    }
    if (!w) throw new Error("In der Datei steckt kein sichtbares Modell.");
    if (w < room) return { pos: pos.subarray(0, w * 9), col: col.subarray(0, w * 9), gloss: gloss.subarray(0, w), maps, uvs: uvs.subarray(0, w * 6), which: which.subarray(0, w), sheen: sheen.subarray(0, w * 3) };
    return { pos, col, gloss, maps, uvs, which, sheen };
  }

  /**
   * Welche Dreiecke sind von außen zu sehen? Zeichnet das Modell aus vielen Richtungen mit Nummern statt Farben.
   * Sitze, Motor und Innenseiten fallen so weg und das Sichtbare bekommt alle Dreiecke. Ohne WebGL bleibt alles.
   */
  function seenFrom(pos, lo, big, size) {
    const n = pos.length / 9, S = 1024, cv = document.createElement("canvas"); cv.width = cv.height = S;
    const gl = cv.getContext("webgl2", { antialias: false, alpha: true, preserveDrawingBuffer: true }); if (!gl) return null;
    try {
      const make = (type, src) => { const q = gl.createShader(type); gl.shaderSource(q, src); gl.compileShader(q); return q; }, prog = gl.createProgram();
      gl.attachShader(prog, make(gl.VERTEX_SHADER, "#version 300 es\nin vec3 p; uniform mat3 m; flat out int id; void main(){ id=gl_VertexID/3+1; vec3 q=m*p; gl_Position=vec4(q.xy*1.12,q.z*.55,1.); }"));
      gl.attachShader(prog, make(gl.FRAGMENT_SHADER, "#version 300 es\nprecision highp float; precision highp int; flat in int id; out vec4 o; void main(){ o=vec4(float(id&255),float((id>>8)&255),float((id>>16)&255),255.)/255.; }"));
      gl.linkProgram(prog); if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
      const data = new Float32Array(pos.length); for (let i = 0; i < pos.length; i++) { const k = i % 3; data[i] = ((pos[i] - lo[k] - size[k] / 2) / big) * 1.15; }
      gl.useProgram(prog); gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW); const a = gl.getAttribLocation(prog, "p"); gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 3, gl.FLOAT, false, 0, 0);
      gl.enable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.viewport(0, 0, S, S); gl.clearColor(0, 0, 0, 0);
      const seen = new Uint8Array(n), px = new Uint8Array(S * S * 4), u = gl.getUniformLocation(prog, "m");
      for (let v = 0; v < 40; v++) {
        // gleichmäßig verteilte Richtungen, nur wenige von unten
        const y = 1 - (v / 39) * 1.35, r = Math.sqrt(Math.max(0, 1 - y * y)), t = v * 2.39996, f = [Math.cos(t) * r, y, Math.sin(t) * r], h = Math.hypot(f[0], f[2]) || 1, x = h > 0.01 ? [f[2] / h, 0, -f[0] / h] : [1, 0, 0], w = [f[1] * x[2] - f[2] * x[1], f[2] * x[0] - f[0] * x[2], f[0] * x[1] - f[1] * x[0]];
        gl.uniformMatrix3fv(u, false, [x[0], w[0], -f[0], x[1], w[1], -f[1], x[2], w[2], -f[2]]);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); gl.drawArrays(gl.TRIANGLES, 0, n * 3); gl.readPixels(0, 0, S, S, gl.RGBA, gl.UNSIGNED_BYTE, px);
        for (let i = 0; i < px.length; i += 4) if (px[i + 3]) { const id = px[i] + px[i + 1] * 256 + px[i + 2] * 65536; if (id > 0 && id <= n) seen[id - 1] = 1; }
      }
      return seen;
    } catch { return null; } finally { gl.getExtension("WEBGL_lose_context")?.loseContext(); }
  }

  /** Vereinfacht ein Dreiecksnetz nach der Quadrik-Fehlermethode: flache Stellen zuerst, Farbgrenzen und Ränder bleiben. */
  function decimate(P, T, C, target, loose = false) {
    let nt = T.length / 3; const nv = P.length / 3, Q = new Float64Array(nv * 10), E = new Float64Array(nt * 4), N = new Float64Array(nt * 3), dead = new Uint8Array(nt), dirty = new Uint8Array(nt), rim = new Uint8Array(nv), ts = new Int32Array(nv), tc = new Int32Array(nv);
    let refs = [], refv = [], gone = 0;
    const add = (v, a, b, c, d, w) => { const o = v * 10; Q[o] += a * a * w; Q[o + 1] += a * b * w; Q[o + 2] += a * c * w; Q[o + 3] += a * d * w; Q[o + 4] += b * b * w; Q[o + 5] += b * c * w; Q[o + 6] += b * d * w; Q[o + 7] += c * c * w; Q[o + 8] += c * d * w; Q[o + 9] += d * d * w; };
    const normal = (t) => { const a = T[t * 3] * 3, b = T[t * 3 + 1] * 3, c = T[t * 3 + 2] * 3, ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2], x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx, l = Math.hypot(x, y, z) || 1e-30; N[t * 3] = x / l; N[t * 3 + 1] = y / l; N[t * 3 + 2] = z / l; return l / 2; };
    const link = () => { tc.fill(0); for (let i = 0; i < nt * 3; i++) tc[T[i]]++; let s = 0; for (let v = 0; v < nv; v++) { ts[v] = s; s += tc[v]; tc[v] = 0; } refs = new Array(s).fill(0); refv = new Array(s).fill(0); for (let i = 0; i < nt * 3; i++) { const v = T[i], at = ts[v] + tc[v]++; refs[at] = (i / 3) | 0; refv[at] = i % 3; } };
    const best = [0, 0, 0], q = new Float64Array(10);
    const cost = (x, y, z) => q[0] * x * x + 2 * q[1] * x * y + 2 * q[2] * x * z + 2 * q[3] * x + q[4] * y * y + 2 * q[5] * y * z + 2 * q[6] * y + q[7] * z * z + 2 * q[8] * z + q[9];
    const error = (a, b) => {
      for (let i = 0; i < 10; i++) q[i] = Q[a * 10 + i] + Q[b * 10 + i];
      const A = a * 3, B = b * 3, mx = (P[A] + P[B]) / 2, my = (P[A + 1] + P[B + 1]) / 2, mz = (P[A + 2] + P[B + 2]) / 2, len = Math.hypot(P[A] - P[B], P[A + 1] - P[B + 1], P[A + 2] - P[B + 2]);
      const c0 = q[4] * q[7] - q[5] * q[5], c1 = q[2] * q[5] - q[1] * q[7], c2 = q[1] * q[5] - q[2] * q[4], det = q[0] * c0 + q[1] * c1 + q[2] * c2;
      let e = Infinity;
      if (Math.abs(det) > 1e-18 && !(rim[a] || rim[b])) {
        const x = -(q[3] * c0 + q[6] * c1 + q[8] * c2) / det, y = -(q[3] * c1 + q[6] * (q[0] * q[7] - q[2] * q[2]) + q[8] * (q[1] * q[2] - q[0] * q[5])) / det, z = -(q[3] * c2 + q[6] * (q[1] * q[2] - q[0] * q[5]) + q[8] * (q[0] * q[4] - q[1] * q[1])) / det;
        if (Math.hypot(x - mx, y - my, z - mz) < len * 1.5) { e = cost(x, y, z); best[0] = x; best[1] = y; best[2] = z; }
      }
      if (e === Infinity) for (const [x, y, z] of [[mx, my, mz], [P[A], P[A + 1], P[A + 2]], [P[B], P[B + 1], P[B + 2]]]) { const k = cost(x, y, z); if (k < e) { e = k; best[0] = x; best[1] = y; best[2] = z; } }
      return Math.abs(e) + len * len * 1e-9;
    };
    // Kippt ein Dreieck um, wenn die Kante verschwindet?
    const flips = (v, other, mark) => {
      for (let k = 0; k < tc[v]; k++) {
        const t = refs[ts[v] + k]; if (dead[t]) { mark[k] = 0; continue; }
        const s = refv[ts[v] + k], a = T[t * 3 + ((s + 1) % 3)], b = T[t * 3 + ((s + 2) % 3)]; if (a === other || b === other) { mark[k] = 1; continue; }
        mark[k] = 0;
        let ux = P[a * 3] - best[0], uy = P[a * 3 + 1] - best[1], uz = P[a * 3 + 2] - best[2], vx = P[b * 3] - best[0], vy = P[b * 3 + 1] - best[1], vz = P[b * 3 + 2] - best[2]; const l1 = Math.hypot(ux, uy, uz) || 1e-30, l2 = Math.hypot(vx, vy, vz) || 1e-30;
        ux /= l1; uy /= l1; uz /= l1; vx /= l2; vy /= l2; vz /= l2; if (Math.abs(ux * vx + uy * vy + uz * vz) > 0.999) return true;
        const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx, l = Math.hypot(x, y, z) || 1e-30; if ((x * N[t * 3] + y * N[t * 3 + 1] + z * N[t * 3 + 2]) / l < 0.3) return true;
      }
      return false;
    };
    const tri = (t) => { const a = T[t * 3], b = T[t * 3 + 1], c = T[t * 3 + 2]; E[t * 4] = error(a, b); E[t * 4 + 1] = error(b, c); E[t * 4 + 2] = error(c, a); E[t * 4 + 3] = Math.min(E[t * 4], E[t * 4 + 1], E[t * 4 + 2]); };
    const move = (to, v, mark) => { for (let k = 0; k < tc[v]; k++) { const at = ts[v] + k, t = refs[at]; if (dead[t]) continue; if (mark[k]) { dead[t] = 1; gone++; continue; } T[t * 3 + refv[at]] = to; dirty[t] = 1; normal(t); refs.push(t); refv.push(refv[at]); } };
    link();
    for (let t = 0; t < nt; t++) { const w = Math.max(normal(t), 1e-12), a = T[t * 3] * 3, x = N[t * 3], y = N[t * 3 + 1], z = N[t * 3 + 2], d = -(x * P[a] + y * P[a + 1] + z * P[a + 2]); for (let j = 0; j < 3; j++) add(T[t * 3 + j], x, y, z, d, Math.sqrt(w)); }
    // Ränder und Farbgrenzen festhalten: senkrechte Hilfsebene durch die Kante
    { const side = new Map(); for (let t = 0; t < nt; t++) for (let j = 0; j < 3; j++) { const a = T[t * 3 + j], b = T[t * 3 + ((j + 1) % 3)], key = a < b ? a * nv + b : b * nv + a, o = side.get(key); if (o === undefined) side.set(key, t); else side.set(key, o >= 0 && C[o] === C[t] ? -1 : o >= 0 ? -2 - o : o); }
      for (const [key, o] of side) { if (o === -1) continue; const t = o >= 0 ? o : -2 - o, a = Math.floor(key / nv), b = key % nv, ex = P[b * 3] - P[a * 3], ey = P[b * 3 + 1] - P[a * 3 + 1], ez = P[b * 3 + 2] - P[a * 3 + 2], len = Math.hypot(ex, ey, ez) || 1e-30, nx = N[t * 3], ny = N[t * 3 + 1], nz = N[t * 3 + 2]; let x = (ey * nz - ez * ny) / len, y = (ez * nx - ex * nz) / len, z = (ex * ny - ey * nx) / len; const d = -(x * P[a * 3] + y * P[a * 3 + 1] + z * P[a * 3 + 2]); for (const v of [a, b]) { add(v, x, y, z, d, len * 6); rim[v] = 1; } } }
    for (let t = 0; t < nt; t++) tri(t);
    let left = nt; const m0 = new Uint8Array(4096), m1 = new Uint8Array(4096);
    for (let round = 0; round < 90 && left - gone > target; round++) {
      if (round && round % 4 === 0) { let k = 0; for (let t = 0; t < nt; t++) if (!dead[t]) { if (k !== t) { for (let j = 0; j < 3; j++) { T[k * 3 + j] = T[t * 3 + j]; N[k * 3 + j] = N[t * 3 + j]; } for (let j = 0; j < 4; j++) E[k * 4 + j] = E[t * 4 + j]; C[k] = C[t]; } k++; } nt = left = k; gone = 0; dead.fill(0); link(); }
      dirty.fill(0);
      const most = 1e-11 * (round + 3) ** 6;
      for (let t = 0; t < nt && left - gone > target; t++) {
        if (dead[t] || dirty[t] || E[t * 4 + 3] > most) continue;
        for (let j = 0; j < 3; j++) {
          if (E[t * 4 + j] > most) continue;
          const a = T[t * 3 + j], b = T[t * 3 + ((j + 1) % 3)]; if ((!loose && rim[a] !== rim[b]) || tc[a] > 4000 || tc[b] > 4000) continue;
          error(a, b); if (flips(a, b, m0) || flips(b, a, m1)) continue;
          for (let i = 0; i < 3; i++) P[a * 3 + i] = best[i]; for (let i = 0; i < 10; i++) Q[a * 10 + i] += Q[b * 10 + i];
          const start = refs.length; move(a, a, m0); move(a, b, m1); ts[a] = start; tc[a] = refs.length - start; tc[b] = 0;
          for (let k = 0; k < tc[a]; k++) tri(refs[start + k]);
          break;
        }
      }
    }
    const outT = [], outC = []; for (let t = 0; t < nt; t++) if (!dead[t]) { outT.push(T[t * 3], T[t * 3 + 1], T[t * 3 + 2]); outC.push(C[t]); }
    return { T: outT, C: outC };
  }

  /** Feines Modell für das Auto: nur Sichtbares, scharfe Farbgrenzen, eine Farbe mit Glanz je Dreieck. */
  function fineModel({ pos, gloss, col }, most = 60000) {
    const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9]; for (let i = 0; i < pos.length; i++) { const k = i % 3; if (pos[i] < lo[k]) lo[k] = pos[i]; if (pos[i] > hi[k]) hi[k] = pos[i]; }
    const size = hi.map((v, k) => Math.max(1e-6, v - lo[k])), big = Math.max(...size), n = pos.length / 9, cell = (i, res) => { const f = res / big; return Math.round((pos[i * 3] - lo[0]) * f) * 1073741824 + Math.round((pos[i * 3 + 1] - lo[1]) * f) * 32768 + Math.round((pos[i * 3 + 2] - lo[2]) * f); };
    const seen = seenFrom(pos, lo, big, size); let keep = null;
    if (seen) { const near = new Set(); for (let t = 0; t < n; t++) if (seen[t]) for (let j = 0; j < 3; j++) near.add(cell(t * 3 + j, 1200)); keep = new Uint8Array(n); for (let t = 0; t < n; t++) keep[t] = seen[t] || (near.has(cell(t * 3, 1200)) && near.has(cell(t * 3 + 1, 1200)) && near.has(cell(t * 3 + 2, 1200))) ? 1 : 0; }
    // höchstens 256 Farben, die häufigsten bleiben genau
    const count = new Map(), name = new Uint32Array(n);
    for (let t = 0; t < n; t++) { if (keep && !keep[t]) continue; let key = 0; for (let k = 0; k < 3; k++) key = key * 64 + Math.min(63, Math.round(((col[t * 9 + k] + col[t * 9 + 3 + k] + col[t * 9 + 6 + k]) / 3) * 63)); key = key * 8 + Math.round(gloss[t] * 7); name[t] = key; count.set(key, (count.get(key) ?? 0) + 1); }
    const rgbg = (key) => [(key >> 15) & 63, (key >> 9) & 63, (key >> 3) & 63, (key & 7) * 4], pal = [...count].sort((a, b) => b[1] - a[1]).slice(0, 255).map(([k]) => k), slot = new Map(pal.map((k, i) => [k, i])), vals = pal.map(rgbg);
    for (const k of count.keys()) if (!slot.has(k)) { const v = rgbg(k); let b = 0, d = 1e9; vals.forEach((w, i) => { const e = (v[0] - w[0]) ** 2 + (v[1] - w[1]) ** 2 + (v[2] - w[2]) ** 2 + (v[3] - w[3]) ** 2; if (e < d) { d = e; b = i; } }); slot.set(k, b); }
    const ids = new Map(), P = [], T = [], C = [];
    for (let t = 0; t < n; t++) {
      if (keep && !keep[t]) continue;
      const v = [0, 1, 2].map((j) => { const i = t * 3 + j, key = cell(i, 9000); let id = ids.get(key); if (id === undefined) { ids.set(key, (id = P.length / 3)); for (let k = 0; k < 3; k++) P.push((pos[i * 3 + k] - lo[k]) / big); } return id; });
      if (v[0] !== v[1] && v[1] !== v[2] && v[0] !== v[2]) { T.push(...v); C.push(slot.get(name[t])); }
    }
    const pp = Float64Array.from(P); let goal = most, out = null, use = null;
    for (let i = 0; i < 4; i++) {
      out = T.length / 3 > goal ? decimate(pp, Int32Array.from(out?.T ?? T), Uint8Array.from(out?.C ?? C), goal) : out ?? { T, C };
      use = new Map(); for (const v of out.T) if (!use.has(v)) use.set(v, use.size);
      if (use.size < 65000) break;
      goal = Math.min(goal, out.T.length / 3) * 0.8;
    }
    const p = new Int16Array(use.size * 3), k4 = new Uint8Array(vals.length * 4), clip = (v) => Math.round(clamp(v, -1, 1) * 32767);
    for (const [v, i] of use) for (let k = 0; k < 3; k++) p[i * 3 + k] = clip(((pp[v * 3 + k] * big) / size[k]) * 2 - 1);
    vals.forEach((v, i) => { for (let k = 0; k < 3; k++) k4[i * 4 + k] = Math.round((v[k] / 63) * 255); k4[i * 4 + 3] = Math.round((v[3] / 28) * 255); });
    return { size, tris: out.C.length, data: { v: 2, p: b64(new Uint8Array(p.buffer)), i: b64(new Uint8Array(Uint16Array.from(out.T, (v) => use.get(v)).buffer)), t: b64(Uint8Array.from(out.C)), k: b64(k4) } };
  }

  /** Lohnt es sich, das aufgeklebte Bild zu behalten? Ja, sobald es einen spürbaren Teil des Modells bedeckt. */
  const pictured = (raw) => { let n = 0; for (const w of raw.which ?? []) if (w >= 0) n++; return n > (raw.which?.length ?? 0) * 0.25; };

  /** Leinwand als eingebettetes Bild, auch in einem Arbeiter ohne Dokument. */
  async function packed(c, q = 0.85) {
    if (c.toDataURL) { const url = c.toDataURL("image/webp", q); return /^data:image\/webp/.test(url) ? url : c.toDataURL("image/jpeg", q - 0.03); }
    let blob = await c.convertToBlob({ type: "image/webp", quality: q }); if (blob.type !== "image/webp") blob = await c.convertToBlob({ type: "image/jpeg", quality: q - 0.03 });
    return `data:${blob.type};base64,${b64(new Uint8Array(await blob.arrayBuffer()))}`;
  }
  /**
   * Modell mit aufgeklebtem Bild (Meshy, Scans, Spiele): erst die Form vereinfachen, dann eine neue, passende
   * Bildtafel anlegen und die Farben Punkt für Punkt von der ursprünglichen Oberfläche übertragen.
   */
  async function skinModel({ pos, col, maps, uvs, which, sheen }, most = 32000, S = 2048, heavy = 9e5, say = async () => {}) {
    const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9]; for (let i = 0; i < pos.length; i++) { const k = i % 3; if (pos[i] < lo[k]) lo[k] = pos[i]; if (pos[i] > hi[k]) hi[k] = pos[i]; }
    const size = hi.map((v, k) => Math.max(1e-6, v - lo[k])), big = Math.max(...size), n = pos.length / 9, Q = pos; for (let i = 0; i < pos.length; i++) Q[i] = (pos[i] - lo[i % 3]) / big;
    await say("Form wird vereinfacht", 0.2);
    // 1. Punkte verschweißen; sehr feine Netze dabei so weit vergröbern, dass etwa 700 000 Dreiecke bleiben
    const weld = (res) => {
      const ids = new Map(), sum = [], T = [], v = [0, 0, 0], bits = Math.ceil(Math.log2(n * 2 + 16)), mask = 2 ** bits - 1, slot = new Int32Array(mask + 1), who = new Int32Array(n * 4), even = new Int8Array(n), dead = new Uint8Array(n); let m = 0;
      for (let t = 0; t < n; t++) {
        for (let j = 0; j < 3; j++) { const i = t * 9 + j * 3, key = (Math.round(Q[i] * res) * 16384 + Math.round(Q[i + 1] * res)) * 16384 + Math.round(Q[i + 2] * res); let id = ids.get(key); if (id === undefined) { ids.set(key, (id = sum.length / 4)); sum.push(0, 0, 0, 0); } const o = id * 4; sum[o] += Q[i]; sum[o + 1] += Q[i + 1]; sum[o + 2] += Q[i + 2]; sum[o + 3]++; v[j] = id; }
        if (v[0] === v[1] || v[1] === v[2] || v[0] === v[2]) continue;
        // Fallen Vorder- und Rückseite aufeinander, verschwinden beide, sonst entstünden offene Ränder
        const a = Math.min(v[0], v[1], v[2]), c = Math.max(v[0], v[1], v[2]), mid = v[0] + v[1] + v[2] - a - c, turn = (v[0] < v[1]) + (v[1] < v[2]) + (v[2] < v[0]) === 2 ? 1 : -1;
        let h = (Math.imul(a, 73856093) ^ Math.imul(mid, 19349663) ^ Math.imul(c, 83492791)) & mask, hit = -1;
        for (; slot[h]; h = (h + 1) & mask) { const q = slot[h] - 1; if (who[q * 4] === a && who[q * 4 + 1] === mid && who[q * 4 + 2] === c && !dead[q]) { hit = q; break; } }
        if (hit >= 0) { if (even[hit] !== turn) dead[hit] = 1; continue; }
        who[m * 4] = a; who[m * 4 + 1] = mid; who[m * 4 + 2] = c; even[m] = turn; slot[h] = m + 1; m++; T.push(v[0], v[1], v[2]);
      }
      const P = new Float64Array((sum.length / 4) * 3); for (let i = 0; i < P.length / 3; i++) for (let k = 0; k < 3; k++) P[i * 3 + k] = sum[i * 4 + k] / sum[i * 4 + 3];
      let w = 0; for (let i = 0; i < T.length; i += 3) if (!dead[i / 3]) { T[w] = T[i]; T[w + 1] = T[i + 1]; T[w + 2] = T[i + 2]; w += 3; } T.length = w;
      return { P, T };
    };
    let res = n > 4.5e5 ? 600 : 9000, net = weld(res); for (let i = 0; i < 4 && net.T.length / 3 > 5e5; i++) net = weld((res = Math.min(res, 600) * Math.sqrt(4e5 / (net.T.length / 3))));
    await say("Verdecktes wird entfernt", 0.3);
    // 2. Verdecktes weglassen
    { const { P, T } = net, flat = new Float32Array(T.length * 3); T.forEach((v, i) => { for (let k = 0; k < 3; k++) flat[i * 3 + k] = P[v * 3 + k]; }); const seen = seenFrom(flat, [0, 0, 0], 1, size.map((v) => v / big));
      if (seen) { const touch = new Uint8Array(P.length / 3); for (let t = 0; t < seen.length; t++) if (seen[t]) for (let j = 0; j < 3; j++) touch[T[t * 3 + j]] = 1; for (let r = 0; r < 5; r++) { const was = touch.slice(); for (let t = 0; t < T.length; t += 3) if (was[T[t]] || was[T[t + 1]] || was[T[t + 2]]) touch[T[t]] = touch[T[t + 1]] = touch[T[t + 2]] = 1; } const out = []; for (let t = 0; t < seen.length; t++) if (seen[t] || (touch[T[t * 3]] && touch[T[t * 3 + 1]] && touch[T[t * 3 + 2]])) out.push(T[t * 3], T[t * 3 + 1], T[t * 3 + 2]); if (out.length > 30) net.T = out; } }
    // 3. Form vereinfachen
    await say("Form wird vereinfacht", 0.4);
    const P = net.P; let F = net.T; for (const loose of [false, true]) if (F.length / 3 > most * (loose ? 1.2 : 1)) F = decimate(P, Int32Array.from(F), new Uint8Array(F.length / 3), most, loose).T;
    { const ok = []; for (let t = 0; t < F.length; t += 3) { const [a, b, c] = [F[t] * 3, F[t + 1] * 3, F[t + 2] * 3], u = [0, 1, 2].map((k) => P[b + k] - P[a + k]), v = [0, 1, 2].map((k) => P[c + k] - P[a + k]); if (Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) > 1e-11) ok.push(F[t], F[t + 1], F[t + 2]); } F = ok; }
    const m = F.length / 3;
    if (!m || m > 65000) throw new Error("Das Modell ist zu zerklüftet. Exportiere es mit weniger Dreiecken (bei Meshy: „Remesh“).");
    // 4. In flache Stücke zerlegen
    await say("Oberfläche wird angelegt", 0.6);
    const N = new Float64Array(m * 3), area = new Float64Array(m), near = new Map(), nb = Array.from({ length: m }, () => []);
    for (let t = 0; t < m; t++) {
      const [a, b, c] = [F[t * 3] * 3, F[t * 3 + 1] * 3, F[t * 3 + 2] * 3], u = [0, 1, 2].map((k) => P[b + k] - P[a + k]), v = [0, 1, 2].map((k) => P[c + k] - P[a + k]), f = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...f) || 1e-30; for (let k = 0; k < 3; k++) N[t * 3 + k] = f[k] / l; area[t] = l / 2;
      for (let j = 0; j < 3; j++) { const x = F[t * 3 + j], y = F[t * 3 + ((j + 1) % 3)], key = x < y ? x * 4194304 + y : y * 4194304 + x, o = near.get(key); if (o === undefined) near.set(key, t); else { nb[t].push(o); nb[o].push(t); } }
    }
    const order = Array.from({ length: m }, (_, i) => i).sort((a, b) => area[b] - area[a]); let part = new Int32Array(m).fill(-1), sheets = [];
    const grow = (free) => { for (const s of order) { if (!free[s]) continue; const id = sheets.length, list = [s], sum = [N[s * 3], N[s * 3 + 1], N[s * 3 + 2]].map((v) => v * (area[s] + 1e-12)); free[s] = 0; part[s] = id;
      for (let i = 0; i < list.length; i++) for (const o of nb[list[i]]) { if (!free[o]) continue; const l = Math.hypot(...sum) || 1; if (N[o * 3] * N[s * 3] + N[o * 3 + 1] * N[s * 3 + 1] + N[o * 3 + 2] * N[s * 3 + 2] < 0.55 || (N[o * 3] * sum[0] + N[o * 3 + 1] * sum[1] + N[o * 3 + 2] * sum[2]) / l < 0.6) continue; free[o] = 0; part[o] = id; list.push(o); for (let k = 0; k < 3; k++) sum[k] += N[o * 3 + k] * area[o]; }
      sheets.push({ list, sum }); } };
    // Ein Stück flach hinlegen und so drehen, dass es wenig Platz braucht
    const lay = (q) => {
      const l = Math.hypot(...q.sum) || 1, w = q.sum.map((v) => v / l), h = Math.abs(w[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; let x = cross(h, w); const xl = Math.hypot(...x); x = x.map((v) => v / xl); const y = cross(w, x);
      const flat = new Map(); for (const t of q.list) for (let j = 0; j < 3; j++) { const v = F[t * 3 + j]; if (!flat.has(v)) flat.set(v, [P[v * 3] * x[0] + P[v * 3 + 1] * x[1] + P[v * 3 + 2] * x[2], P[v * 3] * y[0] + P[v * 3 + 1] * y[1] + P[v * 3 + 2] * y[2]]); }
      let best = null; for (let a = 0; a < 90; a += 7.5) { const c = Math.cos((a * Math.PI) / 180), s = Math.sin((a * Math.PI) / 180); let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9; for (const [u, v] of flat.values()) { const X = u * c - v * s, Y = u * s + v * c; if (X < x0) x0 = X; if (X > x1) x1 = X; if (Y < y0) y0 = Y; if (Y > y1) y1 = Y; } const A = (x1 - x0) * (y1 - y0); if (!best || A < best.A) best = { A, c, s, x0, y0, w: x1 - x0, h: y1 - y0 }; }
      const turn = best.h > best.w; q.w = turn ? best.h : best.w; q.h = turn ? best.w : best.h; q.at = new Map([...flat].map(([v, [a, b]]) => { const X = a * best.c - b * best.s - best.x0, Y = a * best.s + b * best.c - best.y0; return [v, turn ? [Y, X] : [X, Y]]; }));
    };
    const PAD = 3, pack = () => {
      sheets.forEach((q) => q.at || lay(q)); const sorted = [...sheets].sort((a, b) => b.h - a.h); let k = Math.sqrt((S * S * 0.95) / sheets.reduce((s, q) => s + q.w * q.h, 1e-9));
      for (let i = 0; i < 400; i++, k *= 0.975) { let x = 0, y = 0, row = 0, ok = true; for (const q of sorted) { const w = Math.ceil(q.w * k) + PAD * 2, h = Math.ceil(q.h * k) + PAD * 2; if (x + w > S) { x = 0; y += row; row = 0; } if (w > S || y + h > S) { ok = false; break; } q.x = x + PAD; q.y = y + PAD; x += w; row = Math.max(row, h); } if (ok) break; }
      return k;
    };
    // 5. Jedes Dreieck in die Tafel zeichnen; überlappende Stellen kommen in ein eigenes Stück
    const own = new Int32Array(S * S), W = [0, 0, 0]; let k = 1;
    const corners = (t) => { const q = sheets[part[t]]; return [0, 1, 2].map((j) => { const a = q.at.get(F[t * 3 + j]); return [q.x + a[0] * k, q.y + a[1] * k]; }); };
    const raster = (t, slack, hit) => { const [a, b, c] = corners(t), d = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]); if (Math.abs(d) < 1e-9) return; const e = [Math.hypot(c[0] - b[0], c[1] - b[1]), Math.hypot(a[0] - c[0], a[1] - c[1]), Math.hypot(b[0] - a[0], b[1] - a[1])].map((l) => (-slack * l) / Math.abs(d)), x0 = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]) - slack - 0.5)), x1 = Math.min(S - 1, Math.ceil(Math.max(a[0], b[0], c[0]) + slack)), y0 = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]) - slack - 0.5)), y1 = Math.min(S - 1, Math.ceil(Math.max(a[1], b[1], c[1]) + slack));
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const X = x + 0.5, Y = y + 0.5; W[1] = ((X - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (Y - a[1])) / d; W[2] = ((b[0] - a[0]) * (Y - a[1]) - (X - a[0]) * (b[1] - a[1])) / d; W[0] = 1 - W[1] - W[2]; if (W[0] >= e[0] && W[1] >= e[1] && W[2] >= e[2]) hit(y * S + x); } };
    grow(new Uint8Array(m).fill(1)); k = pack();
    for (let round = 0; round < 4; round++) {
      own.fill(0); const out = []; for (let t = 0; t < m; t++) { let bad = 0, all = 0; raster(t, 0, (i) => { all++; if (own[i]) bad++; else own[i] = t + 1; }); if (bad > 3 && bad > all * 0.2) out.push(t); }
      if (!out.length) break;
      const free = new Uint8Array(m), hurt = new Set(); for (const t of out) { free[t] = 1; hurt.add(part[t]); } for (const h of hurt) { const q = sheets[h]; q.list = q.list.filter((t) => !free[t]); q.at = null; if (!q.list.length) { q.list = [out[0]]; } } grow(free); k = pack();
    }
    own.fill(0); for (let t = 0; t < m; t++) raster(t, 0, (i) => { own[i] ||= t + 1; }); for (let t = 0; t < m; t++) raster(t, 1.6, (i) => { own[i] ||= -(t + 1); });
    // 6. Suchgitter über die ursprünglichen Dreiecke
    const G = clamp(Math.round(Math.sqrt(n / 6)), 24, 220), dim = size.map((v) => Math.floor((v / big) * G) + 1), start = new Int32Array(dim[0] * dim[1] * dim[2] + 1), box = (t, f) => { const o = t * 9, r = []; for (let k = 0; k < 3; k++) { const a = Q[o + k], b = Q[o + 3 + k], c = Q[o + 6 + k]; r.push(Math.min(dim[k] - 1, Math.floor(Math.min(a, b, c) * G)), Math.min(dim[k] - 1, Math.floor(Math.max(a, b, c) * G))); } for (let x = r[0]; x <= r[1]; x++) for (let y = r[2]; y <= r[3]; y++) for (let z = r[4]; z <= r[5]; z++) f((x * dim[1] + y) * dim[2] + z); };
    for (let t = 0; t < n; t++) box(t, (c) => start[c + 1]++); for (let i = 1; i < start.length; i++) start[i] += start[i - 1]; const fill = start.slice(), items = new Int32Array(start[start.length - 1]); for (let t = 0; t < n; t++) box(t, (c) => { items[fill[c]++] = t; });
    const mark = new Int32Array(n); let tick = 0, bt = -1, bd = 0, b1 = 0, b2 = 0;
    const test = (t, x, y, z, nx, ny, nz) => {
      if (mark[t] === tick) return; mark[t] = tick;
      const o = t * 9, ax = Q[o], ay = Q[o + 1], az = Q[o + 2], ux = Q[o + 3] - ax, uy = Q[o + 4] - ay, uz = Q[o + 5] - az, vx = Q[o + 6] - ax, vy = Q[o + 7] - ay, vz = Q[o + 8] - az, px = x - ax, py = y - ay, pz = z - az;
      const d1 = ux * px + uy * py + uz * pz, d2 = vx * px + vy * py + vz * pz, uu = ux * ux + uy * uy + uz * uz, uv = ux * vx + uy * vy + uz * vz, vv = vx * vx + vy * vy + vz * vz, d3 = d1 - uu, d4 = d2 - uv, d5 = d1 - uv, d6 = d2 - vv, C = d1 * d4 - d3 * d2, B = d5 * d2 - d1 * d6, A = d3 * d6 - d5 * d4; let v, w;
      if (d1 <= 0 && d2 <= 0) v = w = 0; else if (d3 >= 0 && d4 <= d3) { v = 1; w = 0; } else if (C <= 0 && d1 >= 0 && d3 <= 0) { v = d1 / (d1 - d3 || 1); w = 0; } else if (d6 >= 0 && d5 <= d6) { v = 0; w = 1; } else if (B <= 0 && d2 >= 0 && d6 <= 0) { v = 0; w = d2 / (d2 - d6 || 1); } else if (A <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { w = (d4 - d3) / (d4 - d3 + d5 - d6 || 1); v = 1 - w; } else { const q = A + B + C || 1; v = B / q; w = C / q; }
      const ex = ux * v + vx * w - px, ey = uy * v + vy * w - py, ez = uz * v + vz * w - pz, fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx, facing = fx * nx + fy * ny + fz * nz; let e = ex * ex + ey * ey + ez * ez; if (e >= bd) return;
      // Flächen, die weit wegzeigen, gehören meist zur Rückseite oder zum Nachbarteil
      if (facing < 0.25 * Math.sqrt(fx * fx + fy * fy + fz * fz)) e = e * 6 + 1e-6; if (e < bd) { bd = e; bt = t; b1 = v; b2 = w; }
    };
    const find = (x, y, z, nx, ny, nz) => {
      tick++; bd = 1e9; const last = bt; bt = -1; if (last >= 0) test(last, x, y, z, nx, ny, nz); const X = Math.floor(x * G), Y = Math.floor(y * G), Z = Math.floor(z * G);
      for (let r = 0; r < 12; r++) { if (r > 0) { const d = (r - 1 + Math.min(x * G - X, X + 1 - x * G, y * G - Y, Y + 1 - y * G, z * G - Z, Z + 1 - z * G)) / G; if (d > 0 && d * d > bd) break; }
        for (let i = Math.max(0, X - r); i <= Math.min(dim[0] - 1, X + r); i++) for (let j = Math.max(0, Y - r); j <= Math.min(dim[1] - 1, Y + r); j++) { const edge = Math.abs(i - X) === r || Math.abs(j - Y) === r; for (let l = Math.max(0, Z - r); l <= Math.min(dim[2] - 1, Z + r); l++) { if (!edge && Math.abs(l - Z) !== r) continue; const c = (i * dim[1] + j) * dim[2] + l; if (start[c] === start[c + 1]) continue; const gx = Math.max(i / G - x, x - (i + 1) / G, 0), gy = Math.max(j / G - y, y - (j + 1) / G, 0), gz = Math.max(l / G - z, z - (l + 1) / G, 0); if (gx * gx + gy * gy + gz * gz >= bd) continue; for (let q = start[c]; q < start[c + 1]; q++) test(items[q], x, y, z, nx, ny, nz); } } }
      return bt;
    };
    // 7. Farben übertragen
    const sheet = document.createElement("canvas"); sheet.width = sheet.height = S; const sg = sheet.getContext("2d"), im = sg.createImageData(S, S), px = im.data;
    for (let y = 0; y < S; y++) { if (y % 48 === 0) await say("Farben werden übertragen", 0.65 + (0.3 * y) / S); for (let x = 0; x < S; x++) {
      const i = y * S + x, o = own[i]; if (!o) continue; const t = Math.abs(o) - 1, [a, b, c] = own.last === t ? own.pts : (own.pts = corners((own.last = t))), d = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]) || 1e-9, X = x + 0.5, Y = y + 0.5, w1 = clamp(((X - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (Y - a[1])) / d, 0, 1), w2 = clamp(((b[0] - a[0]) * (Y - a[1]) - (X - a[0]) * (b[1] - a[1])) / d, 0, 1), w0 = Math.max(0, 1 - w1 - w2), A = F[t * 3] * 3, B = F[t * 3 + 1] * 3, C = F[t * 3 + 2] * 3;
      const s = find(P[A] * w0 + P[B] * w1 + P[C] * w2, P[A + 1] * w0 + P[B + 1] * w1 + P[C + 1] * w2, P[A + 2] * w0 + P[B + 2] * w1 + P[C + 2] * w2, N[t * 3], N[t * 3 + 1], N[t * 3 + 2]); if (s < 0) continue;
      const s0 = 1 - b1 - b2, M = which[s] >= 0 ? maps[which[s]] : null, e = i * 4; px[e + 3] = 255;
      if (M) { const im2 = M.img, u = clamp((uvs[s * 6] * s0 + uvs[s * 6 + 2] * b1 + uvs[s * 6 + 4] * b2) * im2.width - 0.5, 0, im2.width - 1.001), v = clamp((uvs[s * 6 + 1] * s0 + uvs[s * 6 + 3] * b1 + uvs[s * 6 + 5] * b2) * im2.height - 0.5, 0, im2.height - 1.001), u0 = u | 0, v0 = v | 0, fu = u - u0, fv = v - v0, at = (v0 * im2.width + u0) * 4, dn = im2.width * 4, D = im2.data; for (let q = 0; q < 3; q++) px[e + q] = ((D[at + q] * (1 - fu) + D[at + 4 + q] * fu) * (1 - fv) + (D[at + dn + q] * (1 - fu) + D[at + dn + 4 + q] * fu) * fv) * M.tone[q]; }
      else for (let q = 0; q < 3; q++) px[e + q] = (col[s * 9 + q] * s0 + col[s * 9 + 3 + q] * b1 + col[s * 9 + 6 + q] * b2) * 255;
    } }
    sg.putImageData(im, 0, 0);
    // Lücken zwischen den Stücken mit den Nachbarfarben füllen
    const mk = (w) => { const c = document.createElement("canvas"); c.width = c.height = w; return c; }, all = mk(S), ag = all.getContext("2d"); ag.drawImage(sheet, 0, 0); ag.globalCompositeOperation = "destination-over"; { let low = sheet; for (let w = S; w > 2; ) { w = Math.max(1, Math.floor(w / 2)); const c = mk(w); c.getContext("2d").drawImage(low, 0, 0, w, w); low = c; ag.drawImage(c, 0, 0, S, S); if (w <= S / 8) ag.drawImage(c, 0, 0, S, S); } }
    const save = async (w) => { let c = all; if (w < S) { c = mk(w); const g = c.getContext("2d"); g.imageSmoothingQuality = "high"; g.drawImage(all, 0, 0, w, w); } return packed(c); };
    let x = await save(S); for (let w = S; x.length > heavy && w > 380; ) x = await save((w = Math.round(w * (x.length > heavy * 2 ? 0.7 : 0.85))));
    // 8. Ablegen: ein Punkt je Ecke und Stück
    const use = new Map(); for (let t = 0; t < m; t++) for (let j = 0; j < 3; j++) { const key = F[t * 3 + j] * 65536 + part[t]; if (!use.has(key)) use.set(key, use.size); } if (use.size > 65535) throw new Error("Das Modell ist zu zerklüftet. Exportiere es mit weniger Dreiecken (bei Meshy: „Remesh“).");
    const p = new Int16Array(use.size * 3), u = new Uint16Array(use.size * 2), sh = new Uint8Array(use.size), idx = new Uint16Array(m * 3), clip = (v) => Math.round(clamp(v, -1, 1) * 32767);
    for (let t = 0; t < m; t++) for (let j = 0; j < 3; j++) { const v = F[t * 3 + j], i = use.get(v * 65536 + part[t]), q = sheets[part[t]], a = q.at.get(v); idx[t * 3 + j] = i; for (let c = 0; c < 3; c++) p[i * 3 + c] = clip(((P[v * 3 + c] * big) / size[c]) * 2 - 1); u[i * 2] = clamp(Math.round(((q.x + a[0] * k) / S) * 65535), 0, 65535); u[i * 2 + 1] = clamp(Math.round(((q.y + a[1] * k) / S) * 65535), 0, 65535); if (!sh[i]) { const s = find(P[v * 3], P[v * 3 + 1], P[v * 3 + 2], N[t * 3], N[t * 3 + 1], N[t * 3 + 2]); if (s >= 0) sh[i] = Math.round((sheen[s * 3] * (1 - b1 - b2) + sheen[s * 3 + 1] * b1 + sheen[s * 3 + 2] * b2) * 255); } }
    return { size, tris: m, data: { v: 3, p: b64(new Uint8Array(p.buffer)), u: b64(new Uint8Array(u.buffer)), g: b64(sh), i: b64(new Uint8Array(idx.buffer)), x } };
  }

  /** Fasst nahe Punkte zusammen, bis höchstens `most` Dreiecke übrig sind, und packt das Ergebnis kompakt. */
  function shrinkModel({ pos, col }, most = 5000) {
    const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9], N = pos.length / 3;
    for (let i = 0; i < pos.length; i++) { const k = i % 3; if (pos[i] < lo[k]) lo[k] = pos[i]; if (pos[i] > hi[k]) hi[k] = pos[i]; }
    const size = hi.map((v, k) => Math.max(1e-6, v - lo[k])), big = Math.max(...size);
    const weld = (res) => {
      const ids = new Map(), sum = [], of = new Uint32Array(N), cell = big / res;
      for (let i = 0; i < N; i++) {
        const key = Math.round((pos[i * 3] - lo[0]) / cell) * 4194304 + Math.round((pos[i * 3 + 1] - lo[1]) / cell) * 2048 + Math.round((pos[i * 3 + 2] - lo[2]) / cell);
        let id = ids.get(key);
        if (id === undefined) { ids.set(key, (id = sum.length)); sum.push([0, 0, 0, 0, 0, 0, 0]); }
        const s = sum[id]; of[i] = id; s[6]++;
        for (let k = 0; k < 3; k++) { s[k] += pos[i * 3 + k]; s[k + 3] += col[i * 3 + k]; }
      }
      const tri = [], seen = new Set();
      for (let i = 0; i < N; i += 3) { const [a, b, c] = [of[i], of[i + 1], of[i + 2]]; if (a === b || b === c || a === c) continue; const m = Math.min(a, b, c), key = a === m ? `${a},${b},${c}` : b === m ? `${b},${c},${a}` : `${c},${a},${b}`; if (!seen.has(key)) { seen.add(key); tri.push(a, b, c); } }
      return { sum, tri };
    };
    let out = weld(2000);
    if (out.tri.length / 3 > most || out.sum.length > 65000) { let a = 8, b = 2000; for (let i = 0; i < 9; i++) { const m = Math.round((a + b) / 2), t = weld(m); if (t.tri.length / 3 > most) b = m; else { a = m; out = t; } } if (out.tri.length / 3 > most) out = weld(8); }
    const n = out.sum.length, p = new Int16Array(n * 3), c = new Uint8Array(n * 3);
    out.sum.forEach((s, i) => { for (let k = 0; k < 3; k++) { p[i * 3 + k] = Math.round((((s[k] / s[6] - lo[k]) / size[k]) * 2 - 1) * 32767); c[i * 3 + k] = Math.round((s[k + 3] / s[6]) * 255); } });
    return { size, tris: out.tri.length / 3, data: { p: b64(new Uint8Array(p.buffer)), c: b64(c), i: b64(new Uint8Array(Uint16Array.from(out.tri).buffer)) } };
  }

  /** Von der Datei zum fertigen Modell. `how`: car (fein) oder Möbel, `heavy` = Platz für das Bild. */
  async function cookModel({ buf, json, load }, how = {}, say = async () => {}) {
    await say("Datei wird gelesen", 0.05);
    let bin = null; if (buf) { if (new Uint8Array(buf, 0, 1)[0] === 123) json = JSON.parse(new TextDecoder().decode(buf)); else ({ json, bin } = openGlb(buf)); }
    const raw = await readModel(json, bin, load, !!how.car, 2048); bin = buf = json = null; await say("Form wird vereinfacht", 0.15);
    if (pictured(raw)) return how.car ? skinModel(raw, 32000, 2048, how.heavy ?? 9e5, say) : skinModel(raw, 12000, 1280, how.heavy ?? 2e5, say);
    if (how.car) return fineModel(raw);
    const few = new Set(); for (let i = 0; i < raw.col.length && few.size <= 60; i += 9) few.add([0, 1, 2].map((k) => Math.round(raw.col[i + k] * 24)).join());
    return few.size <= 60 ? fineModel(raw, 12000) : shrinkModel(raw, 8000);
  }
  /** Rechnet in einem eigenen Arbeiter, damit die Oberfläche bedienbar bleibt. Geht das nicht, dann hier mit Pausen. */
  async function cookAside(src, how, say) {
    const slow = async (t, k) => { say(t, k); await new Promise((r) => setTimeout(r, 0)); };
    if (!src.buf || typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined") return cookModel(src, how, slow);
    let w, url;
    try {
      const code = [openGlb, readModel, seenFrom, decimate, fineModel, packed, skinModel, shrinkModel, cookModel].map(String).join("\n"), consts = Object.entries({ clamp, b64, pictured }).map(([k, f]) => `const ${k} = ${f};`).join("\n");
      url = URL.createObjectURL(new Blob([`"use strict";\nconst document = { createElement: () => new OffscreenCanvas(1, 1) };\n${consts}\n${code}\nonmessage = async (e) => { try { const out = await cookModel(e.data.src, e.data.how, async (t, k) => postMessage({ t, k })); postMessage({ out }); } catch (err) { postMessage({ err: err?.message || String(err), eigen: err?.constructor === Error }); } };\npostMessage({ da: true });`], { type: "text/javascript" }));
      w = new Worker(url);
      // Meldet er sich nicht, ist er hier gesperrt
      await new Promise((ok, no) => { const t = setTimeout(no, 5000); w.onmessage = () => { clearTimeout(t); ok(); }; w.onerror = (e) => { e.preventDefault?.(); clearTimeout(t); no(); }; });
    } catch { w?.terminate(); if (url) URL.revokeObjectURL(url); return cookModel(src, how, slow); }
    try {
      return await new Promise((ok, no) => {
        w.onmessage = ({ data: d }) => { if (d.out) ok(d.out); else if (d.err) no(new Error(d.eigen ? d.err : "Das Modell konnte nicht verarbeitet werden. Exportiere es mit weniger Dreiecken (bei Meshy: „Remesh“).")); else if (d.t) say(d.t, d.k); };
        w.onerror = (e) => { e.preventDefault?.(); no(new Error("Für dieses Modell reicht der Speicher auf diesem Gerät nicht. Lade es am Computer oder exportiere es mit weniger Dreiecken.")); };
        w.postMessage({ src, how }, [src.buf]);
      });
    } finally { w.terminate(); URL.revokeObjectURL(url); }
  }

  /**
   * Umriss einer Leuchte als Modell: Mitte und Radius je Höhenband, dazu der Leuchtkörper. Das ist der dickste
   * zusammenhängende Teil, bei einer Hängeleuchte also die Kugel und nicht Kabel oder Baldachin. Alles in Anteilen von 0 bis 1.
   */
  const outlines = new WeakMap();
  function lampOutline(d) {
    if (outlines.has(d)) return outlines.get(d);
    const { p, idx } = unpackModel(d), N = 48, lo = Array.from({ length: N }, () => [9, 9]), hi = Array.from({ length: N }, () => [-9, -9]), put = (y, x, z) => { const b = clamp(Math.floor(y * N), 0, N - 1); lo[b][0] = Math.min(lo[b][0], x); hi[b][0] = Math.max(hi[b][0], x); lo[b][1] = Math.min(lo[b][1], z); hi[b][1] = Math.max(hi[b][1], z); }, at = (i) => [(p[i * 3 + 1] / 32767 + 1) / 2, p[i * 3] / 65534, p[i * 3 + 2] / 65534];
    for (let t = 0; t < idx.length; t += 3) for (let j = 0; j < 3; j++) { const a = at(idx[t + j]), b = at(idx[t + ((j + 1) % 3)]), n = Math.max(1, Math.ceil(Math.abs(a[0] - b[0]) * N * 1.5)); for (let k = 0; k <= n; k++) { const q = a.map((v, i) => v + ((b[i] - v) * k) / n); put(...q); } }
    const bands = lo.map((l, i) => (l[0] > 8 ? null : { y: (i + 0.5) / N, x: (l[0] + hi[i][0]) / 2, z: (l[1] + hi[i][1]) / 2, w: hi[i][0] - l[0], d: hi[i][1] - l[1] })), size = (b) => (b ? b.w * b.d : 0), most = Math.max(...bands.map(size));
    let best = null, now = null; bands.forEach((b) => { if (size(b) > most * 0.2) { (now ??= { m: 0, y: 0, x: 0, z: 0, a: b.y, w: 0 }).m += size(b); now.b = b.y; now.w = Math.max(now.w, Math.sqrt(size(b))); now.y += b.y * size(b); now.x += b.x * size(b); now.z += b.z * size(b); if (!best || now.m > best.m) best = now; } else now = null; });
    const out = { bands: bands.filter(Boolean), leib: best ? [best.a, best.b, best.w] : null, light: best ? { y: best.y / best.m, x: best.x / best.m, z: best.z / best.m } : { y: 0.6, x: 0, z: 0 } };
    outlines.set(d, out); return out;
  }

  const unpacked = new WeakMap();
  /** Entpackt ein gespeichertes Modell: Dreiecke mit weichen oder harten Kanten und die sichtbaren Kantenlinien. */
  function unpackModel(d) {
    if (unpacked.has(d)) return unpacked.get(d);
    const skin = d.v === 3, fine = d.v === 2 || skin, p = new Int16Array(unb64(d.p).buffer), c = fine ? null : unb64(d.c), idx = new Uint16Array(unb64(d.i).buffer), n = p.length / 3, vn = new Float32Array(n * 3), fn = [], edges = new Map(), lines = [], one = new Uint32Array(n);
    // An den Nähten des Bildes liegen Punkte doppelt: für weiche Kanten zählen sie als einer
    if (skin) { const at = new Map(); for (let i = 0; i < n; i++) { const k = (p[i * 3] + 32768) * 4294967296 + (p[i * 3 + 1] + 32768) * 65536 + p[i * 3 + 2] + 32768; if (!at.has(k)) at.set(k, i); one[i] = at.get(k); } } else for (let i = 0; i < n; i++) one[i] = i;
    for (let t = 0; t < idx.length; t += 3) {
      const [a, b, q] = [idx[t] * 3, idx[t + 1] * 3, idx[t + 2] * 3], u = [0, 1, 2].map((k) => p[b + k] - p[a + k]), v = [0, 1, 2].map((k) => p[q + k] - p[a + k]), f = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], len = Math.hypot(...f) || 1;
      for (const o of [a, b, q]) for (let k = 0; k < 3; k++) vn[one[o / 3] * 3 + k] += f[k] / 1e6;
      fn.push(f.map((x) => x / len));
      for (const [i, j] of [[one[idx[t]], one[idx[t + 1]]], [one[idx[t + 1]], one[idx[t + 2]]], [one[idx[t + 2]], one[idx[t]]]]) { const key = i < j ? i * 65536 + j : j * 65536 + i, e = edges.get(key); e ? e.push(t / 3) : edges.set(key, [t / 3]); }
    }
    for (const [key, f] of edges) if (f.length === 1 || (f.length === 2 && fn[f[0]].reduce((s, x, k) => s + x * fn[f[1]][k], 0) < (fine ? 0.4 : 0.72))) lines.push(Math.floor(key / 65536), key % 65536);
    if (skin) for (let i = 0; i < n; i++) if (one[i] !== i) for (let k = 0; k < 3; k++) vn[i * 3 + k] = vn[one[i] * 3 + k];
    const out = { p, c, idx, vn, fn, lines, fine, uv: skin ? new Uint16Array(unb64(d.u).buffer) : null, sheen: skin ? unb64(d.g) : null, tint: fine && !skin ? unb64(d.t) : null, pal: fine && !skin ? unb64(d.k) : null };
    unpacked.set(d, out);
    return out;
  }

  /* ================= Editor: Räume, Türen, Möbel, Lampen, LiDAR-Scan und Fotos ================= */

  /** Möbel im Katalog: Name, Breite, Tiefe, Höhe in Metern, Höhe über dem Boden. */
  const CATALOG = {
    Wohnen: { sofa: ["Sofa", 2.2, 0.95, 0.8], sofa_l: ["Ecksofa", 2.6, 2.2, 0.8], armchair: ["Sessel", 0.9, 0.9, 0.85], coffee_table: ["Couchtisch", 1.1, 0.6, 0.42], tv: ["Fernseher", 1.25, 0.06, 0.72, 0.6], shelf: ["Regal", 0.8, 0.35, 1.9], sideboard: ["Sideboard", 1.6, 0.42, 0.75], picture: ["Bild", 0.8, 0.03, 0.6, 1.3], rug: ["Teppich", 2, 1.4, 0.01], plant: ["Pflanze", 0.5, 0.5, 1.2], christmas_tree: ["Weihnachtsbaum", 1.1, 1.1, 1.9], fireplace: ["Ofen", 0.6, 0.5, 1.1] },
    Essen: { table: ["Tisch", 1.6, 0.9, 0.75], chair: ["Stuhl", 0.46, 0.5, 0.9] },
    Küche: { kitchen: ["Unterschrank", 0.6, 0.6, 0.92], kitchen_tall: ["Hochschrank", 0.6, 0.6, 2.1], kitchen_wall: ["Hängeschrank", 0.6, 0.35, 0.7, 1.45], stove: ["Herd", 0.6, 0.6, 0.92], sink: ["Spüle", 0.8, 0.6, 0.92], fridge: ["Kühlschrank", 0.6, 0.65, 1.85], dishwasher: ["Spülmaschine", 0.6, 0.6, 0.85] },
    Schlafen: { bed: ["Bett", 1.6, 2.1, 0.9], nightstand: ["Nachttisch", 0.45, 0.4, 0.5], wardrobe: ["Kleiderschrank", 2, 0.6, 2.1], dresser: ["Kommode", 0.8, 0.5, 0.9] },
    Büro: { desk: ["Schreibtisch", 1.6, 0.8, 0.75], office_chair: ["Bürostuhl", 0.65, 0.65, 1.1], tall_cabinet: ["Schrank", 0.8, 0.4, 1.9] },
    Bad: { wc: ["WC", 0.38, 0.6, 0.8], washbasin: ["Waschbecken", 0.6, 0.45, 0.85], bathtub: ["Badewanne", 1.8, 0.8, 0.58], shower: ["Dusche", 0.9, 0.9, 2], washer: ["Waschmaschine", 0.6, 0.6, 0.85], dryer: ["Trockner", 0.6, 0.6, 0.85] },
    Sonstiges: { box: ["Kasten", 0.6, 0.6, 0.6], worktop: ["Platte oder Stufe", 1, 0.3, 0.3], stairwell: ["Treppenöffnung", 2.5, 1, 0.02] },
  };
  const LAMPS = { lamp_ceiling: "Deckenlampe", lamp_table: "Tischlampe", lamp_floor: "Stehlampe", lamp_wall: "Wandlampe", led_strip: "LED-Streifen" };
  const KIND = Object.assign({}, ...Object.values(CATALOG));
  const isLamp = (m) => m.type in LAMPS;
  const nameOf = (m) => m.name || LAMPS[m.type] || KIND[m.type]?.[0] || "Möbel";
  const SCAN = { storage: "tall_cabinet", refrigerator: "fridge", stove: "stove", oven: "stove", bed: "bed", sink: "washbasin", washerDryer: "washer", toilet: "wc", bathtub: "bathtub", dishwasher: "dishwasher", table: "table", sofa: "sofa", chair: "chair", fireplace: "fireplace", television: "tv" };

  /** Kopie, bei der lange Texte (Fotos) nicht verdoppelt werden. */
  const copy = (v) => (Array.isArray(v) ? v.map(copy) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === "modelle" ? { ...x } : copy(x)])) : v);
  const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined && o[k] !== null).map((k) => [k, copy(o[k])]));
  const uid = () => Math.random().toString(36).slice(2, 8);
  const cm = (v) => Math.round(v * 100) / 100;
  const mm = (v) => Math.round(v * 1000) / 1000;

  /** Bringt einen Plan (eigener oder aus NeonPlan) auf das, was Raumblick braucht. */
  function tidyPlan(b) {
    const used = new Set((b?.floors ?? []).flatMap((f) => (f.furniture ?? []).map((m) => m.modell))).add(b?.live?.automodell?.modell), modelle = Object.fromEntries(Object.entries(b?.modelle ?? {}).filter(([k]) => used.has(k)));
    return { ...(b?.stil ? { stil: b.stil } : {}), ...houseOf(b), ...(b?.live && Object.keys(b.live).length ? { live: copy(b.live) } : {}), ...(b?.strom !== undefined ? { strom: !!b.strom } : {}), ...(b?.darunter === false ? { darunter: false } : {}), ...(Object.keys(modelle).length ? { modelle } : {}), floors: (b?.floors ?? []).map((f) => ({
      ...pick(f, ["id", "name", "height", "elevation"]), id: f.id ?? uid(),
      rooms: (f.rooms ?? []).map((r) => ({ id: uid(), ...pick(r, ["id", "name", "area_id", "points", "floor_material", "wall_heights", "panel", "hidden", "wand", "ohne", "anstrich", "boden", "schild"]) })),
      openings: (f.openings ?? []).filter((o) => !o.wall).map((o) => ({ id: uid(), ...pick(o, ["id", "room_id", "edge", "offset", "width", "type", "sill", "height", "style", "blatt", "contact", "contact_invert", "cover", "position_inverted", "hinge", "swing", "stand"]) })),
      furniture: (f.furniture ?? []).filter((m) => !m.show_if).map((m) => { const light = (/^light\./.test(m.entity ?? "") ? m.entity : Object.entries(m).find(([k, v]) => k !== "schalter" && typeof v === "string" && /^light\./.test(v))?.[1]); return { id: uid(), ...pick(m, ["id", "type", "x", "z", "w", "d", "h", "rotation", "neigung", "flaechen", "geraet", "mount_y", "name", "farbe", "foto", "modell", "strom", "schalter", "aus"]), ...(light ? { entity: light } : {}) }; }),
      placements: (f.placements ?? []).map((p) => ({ id: uid(), ...pick(p, ["id", "entity_id", "x", "z", "y", "mount", "name", "strom"]) })),
      walls: (f.walls ?? []).map((w) => ({ id: uid(), ...pick(w, ["id", "a", "b", "thickness", "height", "farbe"]) })),
      outdoor: (f.outdoor ?? []).filter((o) => o.area_id).map((o) => pick(o, ["id", "name", "area_id", "points"])),
    })) };
  }

  /** Liest einen RoomPlan-Scan (iPhone oder iPad mit LiDAR). */
  function readScan(data) {
    const found = [];
    (function look(v, depth) {
      if (!v || typeof v !== "object" || depth > 6) return;
      if (Array.isArray(v.walls) && v.walls[0]?.transform) return void found.push(v);
      Object.values(v).forEach((x) => look(x, depth + 1));
    })(data, 0);
    if (!found.length && Array.isArray(data?.rooms)) data.rooms.forEach((r) => r?.objects && found.push(r));
    if (!found.length) throw new Error("In der Datei steckt kein RoomPlan-Scan. Exportiere in der Scan-App das Format JSON, nicht USDZ.");
    const flat = (t) => { const m = (Array.isArray(t?.[0]) ? t.flat() : Array.isArray(t) ? t : Object.values(t ?? {}).flat(3)).map(Number); return m.length === 16 && m.every(Number.isFinite) ? m : null; };
    const list = (key) => found.flatMap((r) => r[key] ?? []).map((o) => ({ o, m: flat(o.transform), s: o.dimensions ?? [] })).filter((x) => x.m);
    const walls = list("walls").filter((w) => w.s[0] > 0.1).map(({ m, s }) => { const k = Math.hypot(m[0], m[2]) || 1, u = [m[0] / k, m[2] / k]; return { a: [m[12] - (u[0] * s[0]) / 2, m[14] - (u[1] * s[0]) / 2], b: [m[12] + (u[0] * s[0]) / 2, m[14] + (u[1] * s[0]) / 2], len: s[0], turn: Math.atan2(u[1], u[0]), base: m[13] - (s[1] ?? 2.5) / 2 }; });
    if (!walls.length) throw new Error("Im Scan sind keine Wände erkannt worden.");
    const base = walls.map((w) => w.base).sort((a, b) => a - b)[walls.length >> 1];
    // Hauptrichtung der Wände, damit der Raum gerade liegt
    const s4 = walls.reduce((q, w) => [q[0] + w.len * Math.cos(4 * w.turn), q[1] + w.len * Math.sin(4 * w.turn)], [0, 0]), turn = Math.atan2(s4[1], s4[0]) / 4;
    const hole = (type) => ({ m, s }) => ({ type, x: m[12], z: m[14], width: s[0] ?? 0.9, height: s[1] ?? 2, sill: type === "door" ? 0 : Math.max(0, m[13] - (s[1] ?? 1) / 2 - base) });
    return {
      walls, turn, holes: [...list("doors").map(hole("door")), ...list("windows").map(hole("window"))],
      things: list("objects").map(({ o, m, s }) => {
        const cat = typeof o.category === "string" ? o.category : Object.keys(o.category ?? {})[0] ?? "", y = Math.max(0, m[13] - (s[1] ?? 0.5) / 2 - base), type = SCAN[cat] ?? "box";
        return { type: cat === "storage" && y > 0.9 ? "kitchen_wall" : cat === "storage" && s[1] < 1.1 ? "sideboard" : cat === "sofa" && s[2] > 1.4 ? "sofa_l" : cat === "sofa" && s[0] < 1.2 ? "armchair" : type, x: m[12], z: m[14], w: s[0] ?? 0.5, h: s[1] ?? 0.5, d: s[2] ?? 0.5, y, rot: Math.atan2(m[2], m[0]), use: true };
      }),
    };
  }

  /** Entzerrt den Bildausschnitt zwischen vier Ecken zu einem Rechteck. */
  function straighten(src, corners, ratio) {
    const W = ratio >= 1 ? 512 : Math.max(32, Math.round(512 * ratio)), H = ratio >= 1 ? Math.max(32, Math.round(512 / ratio)) : 512;
    const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = corners, dx1 = x1 - x2, dx2 = x3 - x2, dy1 = y1 - y2, dy2 = y3 - y2, sx = x0 - x1 + x2 - x3, sy = y0 - y1 + y2 - y3;
    const det = dx1 * dy2 - dx2 * dy1 || 1e-9, g = (sx * dy2 - dx2 * sy) / det, h = (dx1 * sy - sx * dy1) / det;
    const a = x1 - x0 + g * x1, b = x3 - x0 + h * x3, d = y1 - y0 + g * y1, e = y3 - y0 + h * y3;
    const from = src.getContext("2d").getImageData(0, 0, src.width, src.height), out = document.createElement("canvas");
    out.width = W; out.height = H;
    const ctx = out.getContext("2d"), to = ctx.createImageData(W, H), sum = [0, 0, 0];
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const u = (i + 0.5) / W, v = (j + 0.5) / H, q = g * u + h * v + 1, x = clamp((a * u + b * v + x0) / q, 0, src.width - 1.001), y = clamp((d * u + e * v + y0) / q, 0, src.height - 1.001);
      const X = x | 0, Y = y | 0, fx = x - X, fy = y - Y, p = (Y * src.width + X) * 4, r = p + src.width * 4, k = (j * W + i) * 4;
      for (let c = 0; c < 3; c++) { const val = (from.data[p + c] * (1 - fx) + from.data[p + 4 + c] * fx) * (1 - fy) + (from.data[r + c] * (1 - fx) + from.data[r + 4 + c] * fx) * fy; to.data[k + c] = val; sum[c] += val; }
      to.data[k + 3] = 255;
    }
    ctx.putImageData(to, 0, 0);
    return { url: out.toDataURL("image/jpeg", 0.78), color: "#" + sum.map((s) => Math.round(s / (W * H)).toString(16).padStart(2, "0")).join("") };
  }

  const EDITOR_CSS = `
    dialog.ed{position:fixed;inset:0;width:100vw;height:100dvh;max-width:none;max-height:none;margin:0;padding:0;border:0;background:#0b121b;color:#e8eff5;font-family:var(--ha-font-family-body,Roboto,system-ui,sans-serif);overflow:hidden}
    dialog.ed[open]{display:flex;flex-direction:column}
    .ed *{box-sizing:border-box}.ed .bar{display:flex;gap:6px;align-items:center;padding:8px max(10px,env(safe-area-inset-right)) 8px max(10px,env(safe-area-inset-left));background:#0e171f}
    .ed .bar.up{padding-top:max(8px,env(safe-area-inset-top))}.ed .bar.down{overflow-x:auto;padding-bottom:max(8px,env(safe-area-inset-bottom));scrollbar-width:none}
    .ed .b{min-height:44px;padding:0 14px;border-radius:12px;background:#1a2631;font-size:15px;display:inline-flex;align-items:center;justify-content:center;gap:7px;white-space:nowrap;flex:none}
    .ed .b[aria-pressed=true]{background:#e8eff5;color:#0c141b}.ed .b.go{background:#ffc871;color:#281800;font-weight:600}.ed .b.bad{color:#ff9c8f}.ed .b:disabled{opacity:.4}.ed .b.sq{width:44px;padding:0}
    .ed .grow{flex:1;min-width:0}.ed .map{position:relative;flex:1;min-height:0}.ed .map canvas{position:absolute;inset:0;width:100%;height:100%;touch-action:none;cursor:default}
    .ed .say{position:absolute;left:12px;right:12px;top:10px;margin:0 auto;width:fit-content;max-width:calc(100% - 24px);padding:8px 14px;border-radius:12px;background:#e8eff5;color:#0c141b;font-size:14.5px;line-height:1.35;pointer-events:none}.ed .say:empty{display:none}
    .ed .sheet{max-height:46dvh;overflow-y:auto;background:#121d27;border-radius:18px 18px 0 0;padding:14px max(14px,env(safe-area-inset-right)) max(14px,env(safe-area-inset-bottom)) max(14px,env(safe-area-inset-left));display:grid;gap:12px;overscroll-behavior:contain}.ed .sheet[hidden]{display:none}
    .ed .sheet h3{margin:0;font-size:17px;font-weight:600;overflow-wrap:anywhere}.ed .sheet h4{margin:4px 0 -4px;font-size:14px;font-weight:500;color:#a9bac8}.ed .sheet p{margin:0;font-size:14.5px;line-height:1.45;color:#c3d2de}
    .ed .top3{display:flex;align-items:center;gap:8px}.ed .top3 h3{flex:1}.ed .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(96px,1fr));gap:8px}.ed .wrap{display:flex;flex-wrap:wrap;gap:8px}
    .ed label.f{display:grid;gap:4px;font-size:13px;color:#a9bac8}.ed label.f.wide{grid-column:1/-1}.ed .f input,.ed .f select{font:16px Roboto,system-ui,sans-serif;color:#e8eff5;background:#1f2d3a;border:1px solid #33444f;border-radius:10px;min-height:44px;padding:0 10px;width:100%;min-width:0}.ed .f input[type=color]{padding:4px}.ed .f textarea{font:16px/1.4 Roboto,system-ui,sans-serif;color:#e8eff5;background:#1f2d3a;border:1px solid #33444f;border-radius:10px;padding:8px 10px;width:100%;box-sizing:border-box;resize:vertical}
    .ed .pics{grid-template-columns:repeat(auto-fill,minmax(104px,1fr))}.ed .pic{flex-direction:column;height:auto;padding:8px;white-space:normal;font-size:13px;line-height:1.25;gap:4px}.ed .pic img{width:88px;height:88px;object-fit:contain}.ed .pic small{color:#a9bac8}.ed a{color:#8fd3ff}.ed .devs{display:grid;gap:6px}.ed .dev{justify-content:flex-start;text-align:left;white-space:normal;padding:6px 12px;min-height:50px}.ed .dev span{display:grid;line-height:1.25}.ed .dev small{color:#a9bac8;font-size:13px}
    .ed .ck{display:flex;gap:10px;align-items:center;min-height:40px;font-size:15px}.ed .ck input{width:22px;height:22px;accent-color:#ffc871;flex:none}
    @media(min-width:820px){.ed .mid{display:flex;flex:1;min-height:0}.ed .sheet{width:350px;max-height:none;border-radius:0;align-content:start;order:2}}
    @media(max-width:819.9px){.ed .mid{display:flex;flex-direction:column;flex:1;min-height:0}}
  `;

  /** Geräte, die als Symbol im Plan stehen können (Lampen haben ihr eigenes Werkzeug). */
  const MARK_CLASS = { binary_sensor: ["motion", "occupancy", "presence", "door", "window", "opening", "garage_door", "smoke", "moisture", "gas", "carbon_monoxide", "vibration", "sound", "plug"], sensor: ["temperature", "humidity", "carbon_dioxide", "illuminance", "power", "pm25", "volatile_organic_compounds"], switch: null, cover: null, climate: null, media_player: null, lock: null, camera: null, fan: null, vacuum: null, humidifier: null, alarm_control_panel: null, input_boolean: null };
  const canMark = (s) => { const d = domainOf(s.entity_id), c = MARK_CLASS[d]; if (d === "switch" && /Internetzugang|Kindersicherung|WLAN/i.test(s.attributes.friendly_name ?? "")) return false; return c !== undefined && (c === null || c.includes(s.attributes.device_class)); };
  const markHeight = (hass, id) => { const c = hass.states[id]?.attributes.device_class, d = domainOf(id); return ["motion", "occupancy", "presence", "smoke", "carbon_monoxide"].includes(c) || d === "camera" ? 2.1 : c === "moisture" || c === "power" || d === "switch" || d === "vacuum" ? 0.3 : 1.3; };
  function markIcon(s) {
    const c = s?.attributes.device_class, d = domainOf(s?.entity_id ?? ""), on = s?.state === "on" || s?.state === "open" || s?.state === "unlocked";
    if (s?.attributes.icon) return s.attributes.icon;
    const byClass = { motion: on ? "mdi:motion-sensor" : "mdi:motion-sensor-off", occupancy: "mdi:account", presence: "mdi:account", door: on ? "mdi:door-open" : "mdi:door-closed", window: on ? "mdi:window-open-variant" : "mdi:window-closed-variant", opening: "mdi:square-outline", garage_door: "mdi:garage", smoke: "mdi:smoke-detector", moisture: "mdi:water", gas: "mdi:gas-cylinder", carbon_monoxide: "mdi:molecule-co", temperature: "mdi:thermometer", humidity: "mdi:water-percent", carbon_dioxide: "mdi:molecule-co2", illuminance: "mdi:brightness-5", power: "mdi:flash" };
    return byClass[c] ?? { cover: "mdi:window-shutter", climate: "mdi:thermostat", media_player: "mdi:speaker", lock: on ? "mdi:lock-open-variant" : "mdi:lock", camera: "mdi:cctv", fan: "mdi:fan", vacuum: "mdi:robot-vacuum", switch: "mdi:power-socket-de", alarm_control_panel: "mdi:shield-home" }[d] ?? "mdi:eye";
  }

  /* ---- Strom ---- */

  /** Leistung eines Messfühlers in Watt; null, wenn er nichts meldet. */
  const wattOf = (hass, id) => { const s = hass.states[id], v = parseFloat(s?.state); return Number.isFinite(v) ? v * ({ kW: 1000, MW: 1e6, mW: 0.001 }[s.attributes.unit_of_measurement] ?? 1) : null; };
  const wattText = (w) => (w === null ? "–" : Math.abs(w) >= 1000 ? `${(w / 1000).toLocaleString("de-DE", { maximumFractionDigits: 2 })} kW` : `${w.toLocaleString("de-DE", { maximumFractionDigits: Math.abs(w) < 10 ? 1 : 0 })} W`);
  const wattClass = (w) => (w === null ? "" : w >= 1500 ? " w3" : w >= 200 ? " w2" : w >= 1 ? " w1" : " w0");

  /** Welche Geräte ihren Verbrauch messen: Gerät -> { power, name, outlet, area }. */
  function findMeters(hass) {
    const { states, entities = {}, devices = {} } = hass, dev = new Map();
    for (const e of Object.values(entities)) {
      const st = states[e.entity_id];
      if (!e.device_id || !st) continue;
      const d = dev.get(e.device_id) ?? { power: [], energy: false, outlet: null, area: devices[e.device_id]?.area_id ?? null }, c = st.attributes.device_class, k = domainOf(e.entity_id);
      if (k === "sensor" && c === "power" && !e.entity_category) { d.power.push(e.entity_id); d.area ??= e.area_id ?? null; if (e.area_id) d.area = e.area_id; }
      if (k === "sensor" && c === "energy") d.energy = true;
      if (k === "switch" && c === "outlet") d.outlet = e.entity_id;
      dev.set(e.device_id, d);
    }
    const out = new Map();
    for (const [id, d] of dev) {
      // Wechselrichter und Zähler haben viele Leistungswerte, die Wärmepumpe meldet Wärme: beides ist kein Verbrauch
      const names = new Set(d.power.map((p) => states[p].attributes.friendly_name));
      if (!d.power.length || names.size > 1 || (!d.energy && !d.outlet) || /wärme|solar|pv|erzeug|einspeis|batter/i.test([...names][0] ?? "")) continue;
      const power = d.power.find((p) => wattOf(hass, p) !== null) ?? d.power[0];
      out.set(id, { ...d, power, name: (devices[id]?.name_by_user ?? devices[id]?.name) || states[power].attributes.friendly_name.replace(/ (Leistung|Power)$/i, "") });
    }
    return out;
  }

  /* ================= Außenansicht: Dach, Photovoltaik, Nachbarschaft und Gelände ================= */

  const SITE_COLORS = {
    neon: { ground: "#142036", green: "#12382f", wood: "#0f2f2a", water: "#14507a", road: "#26324e", path: "#202a44", rail: "#3a3350", house: "#223056", roofN: "#2b3c6b", roof: "#26386c", edge: "#5b78ee", tree: "#1c5a4b", contour: "#2f5f8c", pv: "#0a1330", pvEdge: "#6f8bff" },
    wohnlich: { ground: "#4c5145", green: "#4b6240", wood: "#38502f", water: "#3d6d86", road: "#5d5b58", path: "#7a7263", rail: "#56504a", house: "#b9b0a2", roofN: "#8a5444", roof: "#7d4a3b", edge: "#3b3530", tree: "#3c5a34", contour: "#646a58", pv: "#10141c", pvEdge: "#5a6472" },
    hell: { ground: "#b9bf9c", green: "#94b46f", wood: "#769a5b", water: "#74b0cf", road: "#a5a29d", path: "#d1c7b2", rail: "#a39a90", house: "#ece6da", roofN: "#b9694f", roof: "#a85a44", edge: "#7a736a", tree: "#6f9458", contour: "#a4a88f", pv: "#1a2230", pvEdge: "#76808f" },
    modell: { ground: "#e3e1dc", green: "#d6dccb", wood: "#c6d0b8", water: "#c3d6de", road: "#cfccc6", path: "#dad7d0", rail: "#c4c0b9", house: "#f3f2ef", roofN: "#e2dfd9", roof: "#d3cfc8", edge: "#8b8984", tree: "#b9c7a8", contour: "#c2bfb8", pv: "#4b5058", pvEdge: "#9a9da2" },
  };
  const PV_W = 1.13, PV_H = 1.72, PV_GAP = 0.025;
  const ROOFS = { gable: "Satteldach", hip: "Walmdach", pent: "Pultdach", flat: "Flachdach", none: "ohne Dach" };

  /** Bringt Dach und Umgebung aus NeonPlan auf das eigene Format; eigene Daten bleiben, wie sie sind. */
  function houseOf(b) {
    const s = b?.settings ?? {}, r = s.roof, u = s.surroundings, out = {};
    if (b?.fassade && Object.keys(b.fassade).length) out.fassade = copy(b.fassade);
    if (b?.dach) out.dach = copy(b.dach);
    else if (r) out.dach = {
      type: ROOFS[r.type] ? r.type : "gable", pitch: r.pitch ?? 30, overhang: r.overhang ?? 0.5, ...(r.ridge === "short" ? { quer: true } : {}),
      pv: (r.solar ?? []).filter((f) => /:(a|b|top)$/.test(f.face)).map((f) => ({ id: f.id, face: f.face.split(":").pop(), u: f.u, v: f.v, rows: f.rows, cols: f.cols, hoch: f.portrait !== false, ...(f.skip?.length ? { skip: f.skip } : {}) })),
      ...((r.solar ?? []).find((f) => f.entity)?.entity ? { sensor: r.solar.find((f) => f.entity).entity } : {}),
    };
    const d1 = (p) => p.map((q) => [Math.round(q[0] * 10) / 10, Math.round(q[1] * 10) / 10]);
    if (b?.umgebung) out.umgebung = copy(b.umgebung);
    else if (u?.buildings) out.umgebung = {
      lat: u.lat, lon: u.lon, nord: s.north ?? 0, x: u.x, z: u.z, radius: u.radius ?? 250, ...(u.own != null ? { own: u.own } : {}), ...(u.hide?.length ? { hide: u.hide } : {}),
      buildings: u.buildings.map((q) => ({ p: d1(q.p), h: q.h })), ways: u.ways.map((q) => ({ p: d1(q.p), w: q.w, k: q.k })), areas: u.areas.map((q) => ({ p: d1(q.p), k: q.k })), trees: d1(u.trees ?? []),
    };
    return out;
  }

  /** Grundfläche des Hauses: die oberste Etage, auf der das Dach liegt. */
  function footprint(floors) {
    const top = [...floors].reverse().find((f) => f.rooms.some((r) => r.walls)), pts = top?.rooms.filter((r) => r.walls).flatMap((r) => r.pts) ?? [];
    if (!pts.length) return null;
    const x = pts.map((p) => p[0]), z = pts.map((p) => p[1]);
    return { top, x0: Math.min(...x) - 0.11, x1: Math.max(...x) + 0.11, z0: Math.min(...z) - 0.11, z1: Math.max(...z) + 0.11, y: top.elevation + top.height };
  }

  /** Dachflächen: Ecken, Traufe (o, Richtung e, Länge) und Neigung (Richtung s, Länge). */
  function roofFaces(f, d) {
    const o = d.type === "flat" ? Math.min(d.overhang, 0.3) : d.overhang, X0 = f.x0 - o, X1 = f.x1 + o, Z0 = f.z0 - o, Z1 = f.z1 + o, t = Math.tan((clamp(d.pitch, 0, 70) * Math.PI) / 180);
    const alongX = (X1 - X0 >= Z1 - Z0) !== !!d.quer, faces = [];
    // im Dachsystem läuft p entlang der Traufe und q quer dazu; `at` rechnet in den Plan zurück
    const [P0, P1, Q0, Q1] = alongX ? [X0, X1, Z0, Z1] : [Z0, Z1, X0, X1], at = (p, q, y) => (alongX ? [p, y, q] : [q, y, p]);
    const face = (key, pts) => { const [a, b, c] = pts, u = [0, 1, 2].map((i) => b[i] - a[i]), v = [0, 1, 2].map((i) => c[i] - b[i]), n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...n) || 1, k = n[1] < 0 ? -1 : 1; faces.push({ key, pts, n: n.map((w) => (w / l) * k) }); return faces.at(-1); };
    const eave = f.y - o * t, w = Q1 - Q0;
    if (d.type === "flat") { const q = face("top", [at(P0, Q0, f.y + 0.22), at(P1, Q0, f.y + 0.22), at(P1, Q1, f.y + 0.22), at(P0, Q1, f.y + 0.22)]); Object.assign(q, { o: at(P0, Q1, f.y + 0.22), e: at(1, 0, 0), s: at(0, -1, 0), lu: P1 - P0, ls: w }); return { faces, ridge: f.y + 0.22, alongX, eave: f.y, gables: [] }; }
    if (d.type === "pent") {
      const high = eave + w * t, q = face("b", [at(P0, Q1, eave), at(P1, Q1, eave), at(P1, Q0, high), at(P0, Q0, high)]), c = Math.hypot(1, t);
      Object.assign(q, { o: at(P1, Q1, eave), e: at(-1, 0, 0), s: at(0, -1 / c, t / c), lu: P1 - P0, ls: w * c });
      const wall = (p) => [at(p, f[alongX ? "z0" : "x0"], f.y), at(p, f[alongX ? "z1" : "x1"], f.y), at(p, f[alongX ? "z0" : "x0"], f.y + (w - 2 * o) * t)];
      const [a, b] = alongX ? [f.x0, f.x1] : [f.z0, f.z1], q0 = alongX ? f.z0 : f.x0, back = [at(a, q0, f.y), at(b, q0, f.y), at(b, q0, f.y + (w - 2 * o) * t), at(a, q0, f.y + (w - 2 * o) * t)];
      return { faces, ridge: high, alongX, eave, gables: [wall(a), wall(b), back] };
    }
    const mid = (Q0 + Q1) / 2, rise = (w / 2) * t, ridge = eave + rise, c = Math.hypot(1, t), cut = d.type === "hip" ? Math.min(w / 2, (P1 - P0) / 2) : 0;
    Object.assign(face("a", [at(P0, Q0, eave), at(P1, Q0, eave), at(P1 - cut, mid, ridge), at(P0 + cut, mid, ridge)]), { o: at(P0, Q0, eave), e: at(1, 0, 0), s: at(0, 1 / c, t / c), lu: P1 - P0, ls: (w / 2) * c });
    Object.assign(face("b", [at(P1, Q1, eave), at(P0, Q1, eave), at(P0 + cut, mid, ridge), at(P1 - cut, mid, ridge)]), { o: at(P1, Q1, eave), e: at(-1, 0, 0), s: at(0, -1 / c, t / c), lu: P1 - P0, ls: (w / 2) * c });
    if (cut) { face("c", [at(P0, Q1, eave), at(P0, Q0, eave), at(P0 + cut, mid, ridge)]); face("d", [at(P1, Q0, eave), at(P1, Q1, eave), at(P1 - cut, mid, ridge)]); }
    const [a, b, q0, q1] = alongX ? [f.x0, f.x1, f.z0, f.z1] : [f.z0, f.z1, f.x0, f.x1];
    return { faces, ridge, alongX, eave, gables: cut ? [] : [a, b].map((p) => [at(p, q0, f.y), at(p, q1, f.y), at(p, mid, f.y + ((q1 - q0) / 2) * t)]) };
  }

  /** Kartenmeter (Ost, Nord) -> Plan. */
  function mapper(u) { const a = ((u.nord ?? 0) * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a); return ([e, n]) => [u.x + e * c + n * s, u.z + e * s - n * c]; }

  /** Geländehöhe über dem Hausboden an einer Stelle der Karte (Meter), rund ums Haus eingeebnet. */
  function groundAt(u, level = -0.2) {
    const r = u?.relief;
    if (!r) return () => level;
    const N = r.n, R = r.r, h = r.h, k = r.stark ?? 1;
    return (e, n) => {
      const x = clamp(((e + R) / (2 * R)) * (N - 1), 0, N - 1.001), y = clamp(((R - n) / (2 * R)) * (N - 1), 0, N - 1.001), i = x | 0, j = y | 0, fx = x - i, fy = y - j, a = j * N + i;
      const v = (h[a] * (1 - fx) + h[a + 1] * fx) * (1 - fy) + (h[a + N] * (1 - fx) + h[a + N + 1] * fx) * fy, d = clamp((Math.hypot(e, n) - 11) / 16, 0, 1);
      return level + v * k * d * d * (3 - 2 * d);
    };
  }

  Object.assign(Scene.prototype, {
    /** Eine Fläche mit eigener Farbe, auch als Vieleck. */
    poly(pts, n, col, mat = 0) { for (let i = 1; i + 1 < pts.length; i++) for (const p of [pts[0], pts[i], pts[i + 1]]) this.now.t.push(...p, ...n, ...col, mat, this.group); },

    buildHouse(house, styleName) {
      const st = (this.st = STYLES[styleName] ?? STYLES.neon), pal = Object.fromEntries(Object.entries(SITE_COLORS[styleName] ?? SITE_COLORS.neon).map(([k, v]) => [k, hex(v)]));
      this.parts = []; this.floor = { boxes: [] }; this.group = -1; this.o = { x: 0, y: 0, z: 0, rot: 0 }; this.own = this.skin = null;
      const { floors, dach, umgebung: u } = house, base = footprint(floors);
      this.faces = []; this.fassade = house.fassade; pal.roof = dye(st, dach?.farbe, pal.roof, true);
      const ground = groundAt(u);
      this.setShades(1, 1, 1, new Uint8Array(1)); this.box2 = [0, 0, 1, 1];
      for (const [fi, f] of floors.entries()) {
        const from = this.parts.length, rooms = f.rooms.filter((r) => r.walls), up = floors.slice(floors.indexOf(f) + 1).flatMap((x) => x.rooms.filter((r) => r.walls));
        rooms.forEach((r, i) => { r.group = 1000 + fi * 50 + i; });
        this.part({ kind: "site" });
        this.ground2(rooms, st);
        this.wallTo = f.height;
        const f0 = this.faces.length;
        this.walls(rooms, st);
        for (const q of this.faces.slice(f0)) { q.y0 = f.elevation; q.lift = fi; }
        this.wallTo = null;
        const inner = this.parts.length;
        this.floor = f; this.things(f, rooms, st); this.fixtures(rooms); this.floor = { boxes: [] };
        for (const p of this.parts.slice(inner)) p.inner = true;
        // Anbauten ohne Etage darüber (Carport, Lager) bekommen ein flaches Dach
        this.group = -1;
        if (dach?.type !== "none" && f !== base?.top) for (const r of rooms) if (!up.some((q) => inside(centroid(r.pts), q.pts))) {
          this.part({ kind: "stuff", cap: true, ...(house.live?.platz?.r === r ? { see: 0.3 } : {}) });
          const c = centroid(r.pts), out = r.pts.map(([x, z]) => [x + Math.sign(x - c[0]) * 0.25, z + Math.sign(z - c[1]) * 0.25]), y0 = f.height, y1 = y0 + 0.18;
          for (const t of triangles(out)) this.poly(t.map(([x, z]) => [x, y1, z]), [0, 1, 0], pal.roof);
          for (const t of triangles(out)) this.poly(t.map(([x, z]) => [x, y0, z]), [0, -1, 0], pal.roof);
          out.forEach((p, i) => { const q = out[(i + 1) % out.length], l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1, m = [(q[1] - p[1]) / l, 0, -(q[0] - p[0]) / l], s = m[0] * (p[0] - c[0]) + m[2] * (p[1] - c[1]) < 0 ? -1 : 1; this.quad([p[0], y0, p[1]], [q[0], y0, q[1]], [q[0], y1, q[1]], [p[0], y1, p[1]], m.map((v) => v * s), pal.roof); this.line([p[0], y1, p[1]], [q[0], y1, q[1]], hex(st.top)); });
        }
        for (const p of this.parts.slice(from)) { p.outside = true; p.lift = fi; if (p.mv?.y !== undefined) p.mv.y += f.elevation; if (p.kind === "wall" && house.live?.platz?.r && (p.A === house.live.platz.r || p.B === house.live.platz.r) && !(p.A && p.B)) p.see = 0.3; for (const l of [p.t, p.l]) for (let i = 1; i < l.length; i += 11) l[i] += f.elevation; }
      }
      const tip = this.parts.length;
      if (base && dach && dach.type !== "none") this.roof(base, dach, pal, st);
      for (const p of this.parts.slice(tip)) p.lift = floors.length;
      for (const q of this.faces) if (q.poly) q.lift = floors.length;
      if (house.car) { this.group = -1; this.car({ ...house.car, outside: true }, st); }
      if (house.live?.stelle) this.bins(house.live.tonnen, house.live.stelle, st);
      this.group = -1;
      if (u) this.surroundings(u, ground, pal, st, floors);
      else { this.part({ kind: "site" }); const y = -0.2, R = 26, cx = base ? (base.x0 + base.x1) / 2 : 0, cz = base ? (base.z0 + base.z1) / 2 : 0, ring = Array.from({ length: 64 }, (_, i) => [cx + Math.cos((i / 32) * Math.PI) * R, y, cz + Math.sin((i / 32) * Math.PI) * R]); this.poly(ring, [0, 1, 0], pal.green); ring.forEach((p, i) => this.line(p, ring[(i + 1) % 64], pal.contour)); }
      this.aura([[base.x0, base.z0], [base.x1, base.z0], [base.x1, base.z1], [base.x0, base.z1]], 0.12);
      this.upload();
    },

    roof(base, d, pal, st) {
      const { faces, gables } = roofFaces(base, d), lc = hex(st.top), up = (p, n, k) => [p[0] + n[0] * k, p[1] + n[1] * k, p[2] + n[2] * k];
      this.part({ kind: "site" });
      for (const f of faces) {
        this.faces.push({ dach: true, poly: f.pts.map((p) => up(p, f.n, 0.16)), n: f.n });
        this.poly(f.pts.map((p) => up(p, f.n, 0.16)), f.n, pal.roof); this.poly(f.pts, f.n.map((v) => -v), pal.roof.map((v) => v * 0.7));
        f.pts.forEach((p, i) => { const q = f.pts[(i + 1) % f.pts.length], a = up(p, f.n, 0.16), b = up(q, f.n, 0.16); this.quad(p, q, b, a, [0, 0, 0.01], pal.roof.map((v) => v * 0.8)); this.line(a, b, lc); });
      }
      this.part({ kind: "site" });
      for (const [gi, g] of gables.entries()) { const [a, b, c] = g, n = Math.abs(a[0] - b[0]) < 1e-6 ? [Math.sign(a[0] - (base.x0 + base.x1) / 2), 0, 0] : [0, 0, Math.sign(a[2] - (base.z0 + base.z1) / 2)]; const coat = this.fassade?.giebel?.[gi] ?? this.fassade; this.faces.push({ giebel: gi, poly: g, n }); this.poly(g, n, dye(st, coat?.farbe, hex(st.wallOut), true), COATS[coat?.art]?.[1] ?? 0); g.forEach((p, i) => this.line(p, g[(i + 1) % g.length], hex(st.line))); void b; void c; }
      // Photovoltaik: Reihen ab der Traufe, u entlang der Traufe, v die Schräge hinauf
      this.part({ kind: "site" });
      this.group = -2;
      for (const pv of d.pv ?? []) {
        const f = faces.find((x) => x.key === pv.face && x.o);
        if (!f) continue;
        const [w, h] = pv.hoch === false ? [PV_H, PV_W] : [PV_W, PV_H], at = (a, b, k) => [0, 1, 2].map((i) => f.o[i] + f.e[i] * a + f.s[i] * b + f.n[i] * k);
        for (let r = 0; r < pv.rows; r++) for (let c = 0; c < pv.cols; c++) {
          if (pv.skip?.includes(`${r}:${c}`)) continue;
          const a = pv.u + c * (w + PV_GAP), b = pv.v + r * (h + PV_GAP), q = [at(a, b, 0.27), at(a + w, b, 0.27), at(a + w, b + h, 0.27), at(a, b + h, 0.27)], low = [at(a, b, 0.2), at(a + w, b, 0.2)];
          this.poly(q, f.n, pal.pv); this.quad(low[0], low[1], q[1], q[0], f.s.map((v) => -v), pal.pv);
          q.forEach((p, i) => this.line(p, q[(i + 1) % 4], pal.pvEdge));
          this.line(at(a + w / 2, b, 0.272), at(a + w / 2, b + h, 0.272), pal.pvEdge.map((v, i) => v * 0.45 + pal.pv[i] * 0.55));
        }
      }
      this.group = -1;
    },

    surroundings(u, ground, pal, st, floors) {
      const to = mapper(u), R = u.radius ?? 250, P = (e, n, y) => { const [x, z] = to([e, n]); return [x, y, z]; }, UP = [0, 1, 0];
      const rooms = floors.flatMap((f) => f.rooms.filter((r) => r.walls)), relief = !!u.relief;
      const kinds = u.areas.map((a) => ({ ...a, x0: Math.min(...a.p.map((q) => q[0])), x1: Math.max(...a.p.map((q) => q[0])), y0: Math.min(...a.p.map((q) => q[1])), y1: Math.max(...a.p.map((q) => q[1])) }));
      const slope = (e, n) => { if (!relief) return [0, 1, 0]; const d = 3, gx = (ground(e + d, n) - ground(e - d, n)) / (2 * d), gy = (ground(e, n + d) - ground(e, n - d)) / (2 * d), a = to([-gx, -gy]), o = to([0, 0]), l = Math.hypot(gx, gy, 1); return [(a[0] - o[0]) / l, 1 / l, (a[1] - o[1]) / l]; };
      const vert = (p, up, col) => this.now.t.push(...P(p[0], p[1], ground(p[0], p[1]) + up), ...slope(p[0], p[1]), ...col, 0, -1);
      // Boden als runde Scheibe, innen fein und außen gröber
      const RI = 56, SE = 144, rad = (i) => R * (i / RI) ** 1.25, pts = Array.from({ length: RI + 1 }, (_, i) => Array.from({ length: SE }, (_, j) => { const a = (j / SE) * Math.PI * 2, e = Math.cos(a) * rad(i), n = Math.sin(a) * rad(i); return { e, n, y: ground(e, n) }; }));
      const step = relief ? (() => { const y = pts.flat().map((p) => p.y), span = Math.max(...y) - Math.min(...y); return span > 80 ? 10 : span > 30 ? 5 : span > 8 ? 2 : 1; })() : 0;
      this.part({ kind: "site" });
      const tri = (a, b, c) => {
        const [A, B, C] = [a, b, c].map((p) => P(p.e, p.n, p.y));
        for (const p of [a, b, c]) vert([p.e, p.n], 0, pal.ground);
        if (step) for (let q = Math.ceil(Math.min(a.y, b.y, c.y) / step) * step; q <= Math.max(a.y, b.y, c.y); q += step) {
          const cut = [[A, B], [B, C], [C, A]].filter(([g, h]) => g[1] !== h[1] && (g[1] - q) * (h[1] - q) <= 0).map(([g, h]) => { const t = (q - g[1]) / (h[1] - g[1]); return [g[0] + (h[0] - g[0]) * t, q + 0.08, g[2] + (h[2] - g[2]) * t]; });
          if (cut.length >= 2) this.line(cut[0], cut[1], pal.contour);
        }
      };
      for (let i = 0; i < RI; i++) for (let j = 0; j < SE; j++) { const [a, b, c, d] = [pts[i][j], pts[i + 1][j], pts[i + 1][(j + 1) % SE], pts[i][(j + 1) % SE]]; tri(a, b, c); if (i) tri(a, c, d); }
      // Rand der Scheibe nach unten
      const low = Math.min(...pts[RI].map((p) => p.y)) - 6;
      pts[RI].forEach((p, j) => { const q = pts[RI][(j + 1) % SE], a = P(p.e, p.n, p.y), b = P(q.e, q.n, q.y), [cx, , cz] = P(0, 0, 0), n = [(a[0] - cx) / R, 0, (a[2] - cz) / R]; this.quad([a[0], low, a[2]], [b[0], low, b[2]], b, a, n, pal.ground.map((v) => v * 0.72)); this.line(a, b, pal.contour); });
      // Wiesen, Wälder, Gewässer: in kleine Dreiecke zerlegt, damit sie dem Gelände folgen
      for (const [kind, up] of relief ? [["green", 0.3], ["wood", 0.34], ["water", 0.38]] : [["green", 0.07], ["wood", 0.1], ["water", 0.13]]) {
        this.part({ kind: "site" });
        const cut = (a, b, c, deep) => {
          const l = [[a, b, c], [b, c, a], [c, a, b]].map(([p, q, r]) => [Math.hypot(p[0] - q[0], p[1] - q[1]), p, q, r]).sort((x, y) => y[0] - x[0])[0];
          if (Math.min(Math.hypot(...a), Math.hypot(...b), Math.hypot(...c)) > R && l[0] < 14) return;
          if (l[0] > (relief ? 5.5 : 14) && deep < 17) { const [, p, q, r] = l, m = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]; cut(p, m, r, deep + 1); cut(m, q, r, deep + 1); return; }
          for (const p of [a, b, c]) { const d = Math.hypot(...p), k = d > R ? R / d : 1; vert([p[0] * k, p[1] * k], up, pal[kind]); }
        };
        for (const a of kinds) if (a.k === kind && a.p.length > 2) for (const t of triangles(a.p)) if (t.length === 3) cut(...t, 0);
      }
      // Straßen, Wege, Bäche: Bänder, die dem Gelände folgen
      this.part({ kind: "site" });
      const lift = relief ? { path: 0.44, road: 0.5, rail: 0.54, water: 0.42 } : { path: 0.16, road: 0.22, rail: 0.26, water: 0.14 };
      for (const w of u.ways) {
        const line = [];
        for (let i = 0; i + 1 < w.p.length; i++) { const [a, b] = [w.p[i], w.p[i + 1]], len = Math.hypot(b[0] - a[0], b[1] - a[1]), k = Math.max(1, Math.ceil(len / 4)); for (let j = i ? 1 : 0; j <= k; j++) line.push([a[0] + ((b[0] - a[0]) * j) / k, a[1] + ((b[1] - a[1]) * j) / k]); }
        const side = line.map((p, i) => { const a = line[Math.max(0, i - 1)], b = line[Math.min(line.length - 1, i + 1)], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, n = [-(b[1] - a[1]) / l, (b[0] - a[0]) / l]; return [1, -1].map((s) => { const e = p[0] + (n[0] * s * w.w) / 2, m = p[1] + (n[1] * s * w.w) / 2; return P(e, m, Math.max(ground(e, m), ground(p[0], p[1])) + lift[w.k]); }); });
        for (let i = 0; i + 1 < side.length; i++) if (Math.hypot(...line[i]) < R && Math.hypot(...line[i + 1]) < R) this.quad(side[i][0], side[i + 1][0], side[i + 1][1], side[i][1], relief ? slope(...line[i]) : UP, pal[w.k]);
      }
      // Nachbarhäuser; nahe bekommen ein eigenes Teil, damit sie durchsichtig werden können, wenn sie im Blick stehen
      const far = this.part({ kind: "site" }), solo = (m, r, top) => { if (Math.hypot(m[0] - 0, m[1] - 0) > 95) this.now = far; else { const q = P(m[0], m[1], 0); this.part({ kind: "stuff", near: { x: q[0], z: q[2], r, top } }); } };
      const hide = new Set([...(u.hide ?? []), ...(u.own != null ? [u.own] : [])]);
      u.buildings.forEach((b, i) => {
        const mid = b.p.reduce((s, q) => [s[0] + q[0] / b.p.length, s[1] + q[1] / b.p.length], [0, 0]);
        if (hide.has(i) || b.p.length < 3 || Math.hypot(...mid) > R || rooms.some((r) => inside(to(mid), r.pts))) return;
        const ys = b.p.map((q) => ground(q[0], q[1])), foot = Math.min(...ys) - 0.4, base = ys.reduce((s, v) => s + v, 0) / ys.length;
        const area = Math.abs(b.p.reduce((s, q, j) => { const w = b.p[(j + 1) % b.p.length]; return s + q[0] * w[1] - w[0] * q[1]; }, 0)) / 2;
        // einfache Häuser bekommen ein Satteldach über ihrem längeren Maß
        let best = [0, 1, 0]; b.p.forEach((q, j) => { const w = b.p[(j + 1) % b.p.length], l = Math.hypot(w[0] - q[0], w[1] - q[1]); if (l > best[2]) best = [(w[0] - q[0]) / l, (w[1] - q[1]) / l, l]; });
        let [ux, uy] = best; const spanOf = (x, y) => { const v = b.p.map((q) => q[0] * x + q[1] * y); return [Math.min(...v), Math.max(...v)]; };
        let A = spanOf(ux, uy), B = spanOf(-uy, ux);
        if (A[1] - A[0] < B[1] - B[0]) { [ux, uy] = [-uy, ux]; A = spanOf(ux, uy); B = spanOf(-uy, ux); }
        const wide = B[1] - B[0], pitched = b.h >= 5 && area < 420 && area > 0.68 * (A[1] - A[0]) * wide, rise = pitched ? Math.min(wide * 0.36, b.h * 0.45) : 0, top = base + b.h - rise;
        solo(mid, Math.max(...b.p.map((q) => Math.hypot(q[0] - mid[0], q[1] - mid[1]))), top + rise);
        const ring = b.p.map((q) => P(q[0], q[1], 0)), c = P(mid[0], mid[1], 0);
        ring.forEach((p, j) => { const q = ring[(j + 1) % ring.length], l = Math.hypot(q[0] - p[0], q[2] - p[2]) || 1, n = [(q[2] - p[2]) / l, 0, -(q[0] - p[0]) / l], s = n[0] * ((p[0] + q[0]) / 2 - c[0]) + n[2] * ((p[2] + q[2]) / 2 - c[2]) < 0 ? -1 : 1; this.quad([p[0], foot, p[2]], [q[0], foot, q[2]], [q[0], top, q[2]], [p[0], top, p[2]], n.map((v) => v * s), pal.house); this.line([p[0], top, p[2]], [q[0], top, q[2]], pal.edge); this.line([p[0], ys[j], p[2]], [p[0], top, p[2]], pal.edge); });
        if (!pitched) { for (const t of triangles(b.p)) this.poly(t.map((q) => P(q[0], q[1], top)), [0, 1, 0], pal.roofN); return; }
        const M = (a, v, y) => P(ux * a - uy * v, uy * a + ux * v, y), m = (B[0] + B[1]) / 2, o = 0.35, q = [M(A[0] - o, B[0] - o, top), M(A[1] + o, B[0] - o, top), M(A[1] + o, m, top + rise), M(A[0] - o, m, top + rise), M(A[1] + o, B[1] + o, top), M(A[0] - o, B[1] + o, top)];
        const slope = (a, k) => { const d = M(0, k, 0), z = M(0, 0, 0), l = Math.hypot(d[0] - z[0], d[2] - z[2]) || 1, t = rise / (wide / 2); return [((d[0] - z[0]) / l) * t, 1, ((d[2] - z[2]) / l) * t].map((v) => v / Math.hypot(1, t)); };
        this.poly([q[0], q[1], q[2], q[3]], slope(0, -1), pal.roofN); this.poly([q[5], q[4], q[2], q[3]], slope(0, 1), pal.roofN);
        for (const [g, a] of [[[q[0], q[5], q[3]], -1], [[q[1], q[4], q[2]], 1]]) { const d = M(a, 0, 0), z = M(0, 0, 0); this.poly(g, [d[0] - z[0], 0, d[2] - z[2]], pal.house); }
        for (const [a, d] of [[0, 1], [1, 2], [2, 3], [3, 0], [2, 4], [4, 5], [5, 3]]) this.line(q[a], q[d], pal.edge);
      });
      // Bäume: einzelne aus der Karte, in Wäldern gestreut
      const wood = this.part({ kind: "site" }); let single = 0;
      let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
      const trees = u.trees.map((t) => [...t, 6 + rnd() * 3]), woods = kinds.filter((a) => a.k === "wood");
      for (const a of woods) { const n = Math.min(260, ((a.x1 - a.x0) * (a.y1 - a.y0)) / 70); for (let i = 0; i < n; i++) { const e = a.x0 + rnd() * (a.x1 - a.x0), m = a.y0 + rnd() * (a.y1 - a.y0); if (Math.hypot(e, m) < R - 3 && Math.hypot(e, m) > 14 && inside([e, m], a.p)) trees.push([e, m, 9 + rnd() * 8]); } }
      for (const [e, n, h] of trees.slice(0, 900)) {
        if (Math.hypot(e, n) > R) continue;
        const [x, y, z] = P(e, n, ground(e, n)), r = h * 0.2, k = 0.85 + rnd() * 0.3, col = pal.tree.map((v) => Math.min(1, v * k)), tip = [x, y + h, z];
        if (Math.hypot(e, n) < 60 && single++ < 70) this.part({ kind: "stuff", near: { x, z, r, top: y + h } }); else this.now = wood;
        for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2, b = ((i + 1) / 6) * Math.PI * 2, m = (a + b) / 2, p = [x + Math.cos(a) * r, y + h * 0.14, z + Math.sin(a) * r], q = [x + Math.cos(b) * r, y + h * 0.14, z + Math.sin(b) * r]; this.poly([p, q, tip], [Math.cos(m) * 0.9, 0.35, Math.sin(m) * 0.9], col); if (st === STYLES.neon) this.line(p, tip, pal.contour); }
      }
    },
  });

  /* ---- Karte und Höhen aus dem Netz ---- */

  const metres = (lat0, lon0, lat, lon) => { const k = Math.PI / 180; return [Math.round((lon - lon0) * k * 6378137 * Math.cos(lat0 * k) * 10) / 10, Math.round((lat - lat0) * k * 6378137 * 10) / 10]; };

  /** Holt Häuser, Straßen, Wasser und Grün aus OpenStreetMap. */
  async function loadMap(lat, lon, R) {
    const k = Math.PI / 180, dy = R / (6378137 * k), dx = dy / Math.cos(lat * k), box = [lat - dy, lon - dx, lat + dy, lon + dx].map((v) => v.toFixed(6)).join(",");
    const q = `[out:json][timeout:60][bbox:${box}];(way["building"];way["highway"];way["railway"~"^(rail|light_rail|tram|narrow_gauge)$"];way["waterway"~"^(river|stream|canal|ditch)$"];way["natural"~"^(water|wood)$"];way["landuse"~"^(forest|grass|meadow|orchard|recreation_ground|village_green|basin)$"];way["leisure"~"^(park|garden|pitch|playground)$"];node["natural"="tree"];);out tags geom;`;
    let data = null;
    for (const url of ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"]) { try { const r = await fetch(url, { method: "POST", body: new URLSearchParams({ data: q }) }); if (r.ok) { data = await r.json(); break; } } catch { /* nächster Server */ } }
    if (!data) throw new Error("Die Kartenserver sind gerade überlastet. Versuche es in ein paar Minuten noch einmal.");
    const out = { buildings: [], ways: [], areas: [], trees: [] }, num = (v) => { const n = parseFloat(String(v ?? "").replace(",", ".")); return n > 0 ? n : null; };
    const ROAD = { motorway: 14, trunk: 12, primary: 10, secondary: 8, tertiary: 7, residential: 6, unclassified: 5.5, living_street: 5, service: 3.5, pedestrian: 4 };
    for (const e of data.elements ?? []) {
      const t = e.tags ?? {};
      if (e.type === "node") { const p = metres(lat, lon, e.lat, e.lon); if (Math.hypot(...p) < R) out.trees.push(p); continue; }
      const p = (e.geometry ?? []).filter(Boolean).map((g) => metres(lat, lon, g.lat, g.lon));
      if (p.length < 2) continue;
      const closed = p.length > 3 && Math.hypot(p[0][0] - p.at(-1)[0], p[0][1] - p.at(-1)[1]) < 0.2;
      if (t.building) { if (closed) { const small = /garage|carport|shed|hut|roof|greenhouse|cabin/.test(t.building), h = num(t.height) ?? (num(t["building:levels"]) ? num(t["building:levels"]) * 3 + 2 : small ? 3 : /apartments|hotel/.test(t.building) ? 13 : /church|chapel/.test(t.building) ? 15 : 7.5); out.buildings.push({ p: p.slice(0, -1), h: Math.min(120, h) }); } continue; }
      if (t.highway) { if (t.area === "yes" || (t.tunnel && t.tunnel !== "no") || /proposed|construction/.test(t.highway)) continue; const path = /footway|path|cycleway|steps|track|bridleway/.test(t.highway); out.ways.push({ p, w: Math.min(20, num(t.width) ?? (path ? (t.highway === "track" ? 3 : 1.8) : ROAD[t.highway] ?? 5)), k: path ? "path" : "road" }); continue; }
      if (t.railway) { if (!t.tunnel || t.tunnel === "no") out.ways.push({ p, w: 3, k: "rail" }); continue; }
      if (t.waterway) { out.ways.push({ p, w: Math.min(60, num(t.width) ?? { river: 10, canal: 8, stream: 2 }[t.waterway] ?? 1.2), k: "water" }); continue; }
      if (closed) out.areas.push({ p: p.slice(0, -1), k: t.natural === "water" || t.landuse === "basin" ? "water" : t.natural === "wood" || t.landuse === "forest" ? "wood" : "green" });
    }
    return out;
  }

  /** Geländehöhen rund ums Haus als Raster, bezogen auf den Standort (Terrarium-Kacheln, sonst Open-Meteo). */
  async function loadRelief(lat, lon, R) {
    const n = 41, k = Math.PI / 180, spot = (i, j) => { const e = -R + (2 * R * i) / (n - 1), m = R - (2 * R * j) / (n - 1); return [lat + m / (6378137 * k), lon + e / (6378137 * k * Math.cos(lat * k))]; };
    let h = null;
    try {
      const z = 15, size = 256 * 2 ** z, tiles = new Map(), pixel = ([la, lo]) => [((lo + 180) / 360) * size, ((1 - Math.asinh(Math.tan(la * k)) / Math.PI) / 2) * size];
      const tile = (x, y) => { const key = `${x}/${y}`; if (!tiles.has(key)) tiles.set(key, (async () => { const r = await fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${key}.png`); if (!r.ok) throw new Error("Kachel fehlt"); const b = await createImageBitmap(await r.blob(), { colorSpaceConversion: "none", premultiplyAlpha: "none" }), c = document.createElement("canvas"); c.width = c.height = 256; const g = c.getContext("2d"); g.drawImage(b, 0, 0); return g.getImageData(0, 0, 256, 256).data; })()); return tiles.get(key); };
      const read = async (x, y) => { const d = await tile(x >> 8, y >> 8), i = ((y & 255) * 256 + (x & 255)) * 4; return d[i] * 256 + d[i + 1] + d[i + 2] / 256 - 32768; };
      h = [];
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const [x, y] = pixel(spot(i, j)), X = Math.floor(x - 0.5), Y = Math.floor(y - 0.5), fx = x - 0.5 - X, fy = y - 0.5 - Y, [a, b, c, d] = await Promise.all([read(X, Y), read(X + 1, Y), read(X, Y + 1), read(X + 1, Y + 1)]); h.push((a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy); }
      if (h.some((v) => !Number.isFinite(v) || v < -500 || v > 9000)) throw new Error("unbrauchbare Höhen");
    } catch {
      const m = 10, at = Array.from({ length: m * m }, (_, q) => spot(((q % m) / (m - 1)) * (n - 1), (Math.floor(q / m) / (m - 1)) * (n - 1)));
      let r;
      try { r = await fetch(`https://api.open-meteo.com/v1/elevation?latitude=${at.map((p) => p[0].toFixed(5)).join()}&longitude=${at.map((p) => p[1].toFixed(5)).join()}`); if (!r.ok) throw 0; } catch { throw new Error("Die Geländehöhen sind gerade nicht erreichbar."); }
      const v = (await r.json()).elevation;
      h = Array.from({ length: n * n }, (_, q) => { const x = clamp(((q % n) / (n - 1)) * (m - 1), 0, m - 1.001), y = clamp((Math.floor(q / n) / (n - 1)) * (m - 1), 0, m - 1.001), i = x | 0, j = y | 0, a = j * m + i, fx = x - i, fy = y - j; return (v[a] * (1 - fx) + v[a + 1] * fx) * (1 - fy) + (v[a + m] * (1 - fx) + v[a + m + 1] * fx) * fy; });
    }
    // Stufen der Messdaten glätten, dann auf die Höhe am Haus beziehen
    for (let pass = 0; pass < 2; pass++) h = h.map((v, q) => { const i = q % n, j = Math.floor(q / n); let s = 0, c = 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const x = i + a, y = j + b, w = a || b ? (a && b ? 1 : 2) : 4; if (x >= 0 && y >= 0 && x < n && y < n) { s += h[y * n + x] * w; c += w; } } return s / c; });
    const zero = h[(n * n - 1) / 2];
    return { n, r: R, meer: Math.round(zero), h: h.map((v) => Math.round((v - zero) * 10) / 10) };
  }

  /** Legt die Karte so unter den Plan, dass das Haus der Karte und die Räume übereinstimmen. */
  function alignMap(u, floors) {
    const f = footprint(floors), to0 = (b) => b.p.reduce((s, q) => [s[0] + q[0] / b.p.length, s[1] + q[1] / b.p.length], [0, 0]), dist = (b) => (inside([0, 0], b.p) ? 0 : Math.min(...b.p.map((q) => Math.hypot(...q))));
    const own = u.buildings.map((b, i) => [dist(b), i]).sort((a, b) => a[0] - b[0])[0];
    u.nord = 0; u.x = f ? (f.x0 + f.x1) / 2 : 0; u.z = f ? (f.z0 + f.z1) / 2 : 0;
    if (!f || !own || own[0] > 30) return false;
    u.own = own[1];
    const p = u.buildings[own[1]].p, s = p.reduce((q, a, i) => { const b = p[(i + 1) % p.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]), t = Math.atan2(-(b[1] - a[1]), b[0] - a[0]); return [q[0] + l * Math.cos(4 * t), q[1] + l * Math.sin(4 * t)]; }, [0, 0]), turn = (-Math.atan2(s[1], s[0]) / 4) * (180 / Math.PI);
    const want = (f.x1 - f.x0) / (f.z1 - f.z0);
    let best = null;
    for (const add of [0, 90, 180, 270]) { u.nord = (((turn + add) % 360) + 360) % 360; const q = p.map(mapper({ ...u, x: 0, z: 0 })), x = q.map((a) => a[0]), z = q.map((a) => a[1]), r = (Math.max(...x) - Math.min(...x)) / (Math.max(...z) - Math.min(...z)), tilt = Math.min(u.nord, 360 - u.nord), cost = Math.abs(Math.log(r / want)) * 100 + tilt * 0.05; if (!best || cost < best.cost) best = { cost, nord: u.nord, x: u.x - (Math.min(...x) + Math.max(...x)) / 2, z: u.z - (Math.min(...z) + Math.max(...z)) / 2 }; }
    u.nord = Math.round(best.nord * 10) / 10; u.x = cm(best.x); u.z = cm(best.z); void to0;
    return true;
  }

  /**
   * Lampen eines Raums, die von selbst ein Symbol bekommen: nicht die selbst platzierten, nicht die abgewählten und
   * keine doppelt. Eine Gruppe entfällt, sobald eine ihrer Lampen im Raum bekannt ist, und umgekehrt.
   */
  function autoLamps(ids, placed, ohne, states) {
    const parts = (id) => { const e = states[id]?.attributes.entity_id; return Array.isArray(e) ? e : e ? [...e] : []; }, known = new Set([...ids, ...placed, ...ohne]);
    return ids.filter((id) => !placed.has(id) && !ohne.includes(id) && !parts(id).some((m) => known.has(m)) && ![...placed].some((g) => parts(g).includes(id)));
  }
  /** Platz des i-ten von n Symbolen rund um die Raummitte. */
  function autoSpot(i, n, pts, mid) {
    const size = Math.min(...[0, 1].map((k) => Math.max(...pts.map((p) => p[k])) - Math.min(...pts.map((p) => p[k])))), a = (i / n) * Math.PI * 2, r = n > 1 ? size * 0.24 : 0, p = [mid[0] + Math.cos(a) * r, mid[1] + Math.sin(a) * r];
    return inside(p, pts) ? p : mid;
  }

  /** Mögliche Stellen für den Namen eines Raums, von der Mitte nach außen. */
  function roomSpots(r) {
    const x = r.pts.map((p) => p[0]), z = r.pts.map((p) => p[1]), out = [], m = r.mid;
    for (let a = Math.min(...x) + 0.3; a < Math.max(...x) - 0.2; a += 0.35) for (let b = Math.min(...z) + 0.3; b < Math.max(...z) - 0.2; b += 0.35) if (inside([a, b], r.pts)) out.push([a, b]);
    return [m, ...out.sort((p, q) => Math.hypot(p[0] - m[0], p[1] - m[1]) - Math.hypot(q[0] - m[0], q[1] - m[1]))];
  }

  class Editor {
    constructor(card, plan) {
      this.card = card;
      this.doc = tidyPlan(plan);
      if (card._config.strom ?? card._raw?.strom) this.doc.strom = true;
      this.doc.stil = card._config.stil ?? card._raw?.stil ?? "neon";
      if (!this.doc.floors.length) this.doc.floors.push(this.emptyFloor("Erdgeschoss"));
      this.at = Math.max(0, this.doc.floors.findIndex((f) => f.id === card._floor?.id));
      this.hist = [copy(this.doc)]; this.pos = 0; this.sel = null; this.mode = null; this.view = null; this.fingers = new Map();
      const d = (this.dlg = document.createElement("dialog"));
      d.className = "ed";
      d.innerHTML = `<div class="bar up"><button class="b sq" data-a="close" aria-label="Schließen"></button><button class="b grow" data-a="floors"></button><button class="b sq" data-a="undo" aria-label="Rückgängig"></button><button class="b sq" data-a="redo" aria-label="Wiederholen"></button><button class="b go" data-a="save">Speichern</button></div>
        <div class="mid"><div class="map"><canvas></canvas><p class="say" role="status"></p></div><div class="sheet" hidden></div></div>
        <div class="bar down"></div>`;
      const icon = (a, i) => d.querySelector(`[data-a=${a}]`).append(card._icon(i));
      icon("close", "mdi:close"); icon("undo", "mdi:undo"); icon("redo", "mdi:redo");
      this.cv = d.querySelector("canvas"); this.g = this.cv.getContext("2d"); this.sheet = d.querySelector(".sheet"); this.say = d.querySelector(".say"); this.tools = d.querySelector(".down");
      for (const [key, i, label] of [["room", "mdi:floor-plan", "Raum"], ["wand", "mdi:wall", "Wand"], ["door", "mdi:door", "Tür"], ["window", "mdi:window-closed-variant", "Fenster"], ["stuff", "mdi:sofa", "Möbel"], ["lamp", "mdi:lightbulb", "Lampe"], ["device", "mdi:motion-sensor", "Gerät"], ["scan", "mdi:cube-scan", "LiDAR-Scan"], ["house", "mdi:home-roof", "Haus und Umgebung"], ["live", "mdi:car-electric", "Live-Daten"], ["look", "mdi:rotate-3d", "In 3D ansehen"], ["more", "mdi:dots-horizontal", "Mehr"]]) {
        const b = document.createElement("button");
        b.className = "b"; b.dataset.a = key; b.append(card._icon(i), label);
        this.tools.append(b);
      }
      d.addEventListener("click", (e) => { const a = e.composedPath().find((n) => n.dataset?.a)?.dataset.a; if (a) this.act(a); });
      d.addEventListener("cancel", (e) => { e.preventDefault(); this.sel || this.mode ? this.choose(null) : this.act("close"); });
      d.addEventListener("keydown", (e) => this.key(e));
      this.bind();
      this.ro = new ResizeObserver(() => this.resize());
    }

    open() { this.card.shadowRoot.append(this.dlg); this.dlg.showModal(); this.ro.observe(this.cv); this.bars(); this.resize(); }
    hide() { this.dlg.close(); }
    end() { this.ro.disconnect(); this.dlg.close(); this.dlg.remove(); this.card._editor = null; }

    get floor() { return this.doc.floors[this.at]; }
    get dirty() { return this.pos > 0; }
    emptyFloor(name) { return { id: uid(), name, height: 2.5, rooms: [], openings: [], furniture: [], placements: [], walls: [], outdoor: [] }; }
    item(sel = this.sel) { return sel && (this.floor[{ room: "rooms", hole: "openings", stuff: "furniture", place: "placements", wall: "walls" }[sel.kind]] ?? []).find((x) => x.id === sel.id); }

    /** Eine Änderung ist fertig: für „Rückgängig“ merken. */
    done() {
      for (const f of this.doc.floors) for (const r of f.rooms) {
        const o = r.anstrich && !this.carried?.has(r.id) && this.hist[this.pos]?.floors.flatMap((q) => q.rooms).find((q) => q.id === r.id); if (!o || o.points.length !== r.points.length) continue;
        const was = this.edges(o), now = this.edges(r);
        for (const [i, w] of Object.entries(r.anstrich)) { const a = was[i], b = now[i]; if (!a || !b || Math.abs(a.len - b.len) < 0.01 || Math.abs(a.u[0] * b.u[1] - a.u[1] * b.u[0]) > 0.02) continue; const d = (b.a[0] - a.a[0]) * a.u[0] + (b.a[1] - a.a[1]) * a.u[1]; if (Math.abs(d) > 0.005) for (const l of Object.values(w)) for (const q of l) if (q.x) q.x = q.x.map((v) => cm(v - d)); }
      }
      this.carried = null;
      // Von Hand verlegte Leitungen folgen, wenn sich der Raum ändert, zu dem sie führen
      const own = this.doc.live?.leitungen, was = this.hist[this.pos];
      if (own && was) { const now = this.doc.floors.flatMap((f) => f.rooms); for (const r of was.floors.flatMap((f) => f.rooms)) { const l = own[`r/${r.id}`]; if (!l) continue; const n = now.find((q) => q.id === r.id); if (!n) { delete own[`r/${r.id}`]; continue; } const a = centroid(r.points), b = centroid(n.points), e = l.at(-1); if (e && Math.hypot(a[0] - b[0], a[1] - b[1]) > 0.01 && Math.hypot(e[0] - a[0], e[2] - a[1]) < 0.15) { e[0] = mm(b[0]); e[2] = mm(b[1]); } } }
      this.hist.splice(this.pos + 1); this.hist.push(copy(this.doc));
      if (this.hist.length > 60) this.hist.shift();
      this.pos = this.hist.length - 1;
      this.asked = false;
      this.bars(); this.draw();
    }
    step(k) { const n = this.pos + k; if (!this.hist[n]) return; this.pos = n; this.doc = copy(this.hist[n]); this.at = Math.min(this.at, this.doc.floors.length - 1); this.bars(); this.choose(this.item() ? this.sel : null); }

    bars() {
      const q = (a) => this.dlg.querySelector(`[data-a=${a}]`);
      q("undo").disabled = this.pos === 0; q("redo").disabled = this.pos === this.hist.length - 1; q("floors").textContent = this.floor.name;
      for (const b of this.tools.children) b.setAttribute("aria-pressed", String(b.dataset.a === this.mode));
    }
    tell(text, ms = 0) { this.say.textContent = text ?? ""; clearTimeout(this.sayT); if (ms) this.sayT = setTimeout(() => (this.say.textContent = ""), ms); }

    act(a) {
      if (a === "undo") return this.step(-1);
      if (a === "redo") return this.step(1);
      if (a === "save") return this.save();
      if (a === "close") {
        if (this.dirty && !this.asked) { this.asked = true; return this.tell("Du hast ungespeicherte Änderungen. Tippe noch einmal auf ×, um sie zu verwerfen.", 5000); }
        this.end(); return this.card._load();
      }
      if (a === "look") { this.hide(); return this.card._preview(this.doc, this.outside ? "#haus" : this.floor.id); }
      this.outside = a === "house" || a === "live";
      this.choose(null);
      this.mode = ["room", "wand", "door", "window"].includes(a) ? a : null;
      this.bars();
      if (a === "room") this.tell("Ziehe mit dem Finger ein Rechteck auf. Es rastet an Nachbarräumen ein.");
      if (a === "wand") this.tell("Ziehe eine Linie. So entsteht eine einzelne Wand, der Raum bleibt ganz.");
      if (a === "door" || a === "window") this.tell(this.floor.rooms.length ? `Tippe auf die Wand, in die ${a === "door" ? "die Tür" : "das Fenster"} kommt.` : "Zeichne zuerst einen Raum.");
      if (a === "stuff") this.showCatalog();
      if (a === "lamp") this.showLamps();
      if (a === "device") this.showDevices();
      if (a === "scan") this.showScan();
      if (a === "house") this.showHouse();
      if (a === "live") this.showLive();
      if (a === "floors") this.showFloors();
      if (a === "more") this.showMore();
    }

    key(e) {
      if (/INPUT|SELECT/.test(e.composedPath()[0].tagName)) return;
      const it = this.item(), k = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") { e.preventDefault(); return this.step(e.shiftKey ? 1 : -1); }
      if (it && k && it.x !== undefined) { e.preventDefault(); it.x = cm(it.x + k[0] * 0.05); it.z = cm(it.z + k[1] * 0.05); return this.done(); }
      if (it && (e.key === "Delete" || e.key === "Backspace")) { e.preventDefault(); this.remove(); }
    }

    /* ---- Formulare ---- */

    choose(sel) { this.car = false; this.sel = sel; this.mode = null; this.scan = null; this.tell(""); this.bars(); this.form(); this.draw(); }
    el(tag, props = {}, ...kids) { const n = document.createElement(tag); for (const [k, v] of Object.entries(props)) k in n && k !== "list" ? (n[k] = v) : n.setAttribute(k, v); n.append(...kids.filter((x) => x != null && x !== false)); return n; }
    btn(label, fn, cls = "", icon) { return this.el("button", { className: "b " + cls, onclick: fn }, icon ? this.card._icon(icon) : null, label); }
    head(title) { return this.el("div", { className: "top3" }, this.el("h3", {}, title), (() => { const b = this.btn("", () => this.choose(null), "sq", "mdi:close"); b.setAttribute("aria-label", "Schließen"); return b; })()); }
    fill(...kids) { this.sheet.hidden = !kids.length; this.sheet.replaceChildren(...kids.filter(Boolean)); this.sheet.scrollTop = 0; this.resize(); }

    /** Zahlenfeld in Zentimetern. */
    num(label, get, set, { min = 0, max = 3000, unit = "cm", f = 100 } = {}) {
      const i = this.el("input", { type: "number", inputMode: "decimal", min, max, step: 1, value: Math.round(get() * f) });
      i.oninput = () => { const v = parseFloat(i.value); if (Number.isFinite(v)) { set(clamp(v, min, max) / f); this.draw(); } };
      i.onchange = () => { i.value = Math.round(get() * f); this.done(); };
      return this.el("label", { className: "f" }, `${label} (${unit})`, i);
    }
    text(label, get, set, wide = true) { const i = this.el("input", { type: "text", value: get() ?? "" }); i.oninput = () => { set(i.value); this.draw(); }; i.onchange = () => this.done(); return this.el("label", { className: "f" + (wide ? " wide" : "") }, label, i); }
    select(label, options, get, set, wide = false) { const s = this.el("select"); for (const [v, t] of options) s.append(this.el("option", { value: v }, t)); s.value = get() ?? ""; s.onchange = () => { set(s.value || null); this.done(); }; return this.el("label", { className: "f" + (wide ? " wide" : "") }, label, s); }
    color(label, get, set, fallback) { const i = this.el("input", { type: "color", value: get() ?? fallback }); i.oninput = () => set(i.value); i.onchange = () => this.done(); return this.el("label", { className: "f" }, label, i); }
    /** Auswahl der Sensoren oder Jalousien für eine Öffnung. */
    holeIds(domain, auto, own) {
      const st = this.card._hass.states, name = (id) => st[id]?.attributes.friendly_name ?? id, list = Object.values(st).filter((q) => q.entity_id.startsWith(domain + ".") && (domain === "cover" || ["door", "window", "opening", "garage_door"].includes(q.attributes.device_class) || q.entity_id === own)).map((q) => [q.entity_id, name(q.entity_id)]).sort((a, b) => a[1].localeCompare(b[1], "de"));
      return [["", auto && !own ? `automatisch: ${name(auto)}` : own ? "automatisch" : "nichts verknüpft"], ["-", "nicht verknüpfen"], ...list];
    }
    areas() { return [["", "kein Bereich"], ...Object.values(this.card._hass.areas ?? {}).map((a) => [a.area_id, a.name]).sort((a, b) => a[1].localeCompare(b[1], "de"))]; }

    form() {
      const it = this.item(), k = this.sel?.kind;
      if (k === "auto") {
        const q = this.ghosts().find((g) => g.id === this.sel.id), t = q && this.card._hass.states[q.id]?.attributes.friendly_name;
        if (!q) return this.fill();
        return this.fill(this.head(t ?? q.id), this.el("p", {}, `Diese Lampe hat Raumblick selbst gesetzt, weil sie in Home Assistant zu „${q.room.name || "diesem Raum"}“ gehört. Ziehe sie an die richtige Stelle, dann bleibt sie dort.`),
          this.el("div", { className: "wrap" }, this.btn("Selbst einstellen", () => { this.adopt(q); this.done(); this.form(); this.draw(); }, "go", "mdi:pencil"), this.btn("Symbol löschen", () => { this.drop(q.room, q.id); this.choose(null); this.done(); this.tell("Gelöscht. In der Liste des Raums bleibt die Lampe. Zurückholen kannst du das Symbol beim Raum.", 5000); }, "bad", "mdi:delete"),
            this.btn("Auch aus der Liste nehmen", () => { q.room.hidden = [...new Set([...(q.room.hidden ?? []), q.id])]; this.choose(null); this.done(); }, "bad", "mdi:eye-off")));
      }
      if (!it) return this.fill();
      const grid = (...x) => this.el("div", { className: "grid" }, ...x), wrap = (...x) => this.el("div", { className: "wrap" }, ...x), del = () => this.btn("Löschen", () => this.remove(), "bad", "mdi:delete");
      if (k === "room") {
        const xs = it.points.map((p) => p[0]), zs = it.points.map((p) => p[1]), size = (i, v) => (n) => { const lo = Math.min(...v()), hi = Math.max(...v()); if (n < 0.3 || hi === lo) return; this.reshape(() => it.points.forEach((p) => (p[i] = mm(lo + ((p[i] - lo) * n) / (hi - lo))))); };
        return this.fill(this.head(it.name || "Raum"), grid(
          this.text("Name", () => it.name, (v) => (it.name = v)),
          this.select("Bereich in Home Assistant", this.areas(), () => it.area_id, (v) => (it.area_id = v), true),
          this.num("Breite", () => Math.max(...it.points.map((p) => p[0])) - Math.min(...it.points.map((p) => p[0])), size(0, () => it.points.map((p) => p[0])), { min: 30 }),
          this.num("Tiefe", () => Math.max(...it.points.map((p) => p[1])) - Math.min(...it.points.map((p) => p[1])), size(1, () => it.points.map((p) => p[1])), { min: 30 }),
          this.select("Boden", Object.entries(FLOORS).map(([k, [n]]) => [k, n]), () => floorKind(it.floor_material, it.boden), (v) => setFloor(it, v, it.boden?.winkel, it.boden?.farbe)), this.num("Boden drehen", () => it.boden?.winkel ?? 0, (v) => setFloor(it, floorKind(it.floor_material, it.boden), v, it.boden?.farbe), { max: 180, unit: "Grad", f: 1 }), this.color("Bodenfarbe", () => it.boden?.farbe, (v) => setFloor(it, floorKind(it.floor_material, it.boden), it.boden?.winkel, v), "#c89f70"),
          this.color("Wandfarbe", () => it.wand, (v) => (it.wand = v), "#e6dfd3")),
          wrap(this.btn("Wände in 3D streichen", () => { this.outside = false; this.paint = true; this.act("look"); }, "", "mdi:format-paint"), this.btn("Möbel in 3D bewegen", () => { this.outside = false; this.tool = "stuff"; this.act("look"); }, "", "mdi:cube-scan")),
          this.el("p", {}, "Ziehe Ecken und Wandmitten, um die Form zu ändern. Nachbarräume gehen mit. Am Namen verschiebst du den ganzen Raum."),
          wrap(this.btn("Teilen", () => { this.mode = "split"; this.tell("Ziehe eine Linie quer durch den Raum. Dort entsteht die neue Grenze."); }, "", "mdi:content-cut"), this.btn("Mit Nachbar verbinden", () => { this.mode = "merge"; this.tell(`Tippe auf den Raum, der zu „${it.name || "diesem Raum"}“ gehören soll.`); }, "", "mdi:vector-union"), it.schild && this.btn("Name wieder automatisch setzen", () => { delete it.schild; this.done(); this.form(); }, "", "mdi:format-text")),
          wrap(this.btn("Ecke einfügen", () => { this.mode = "corner"; this.tell("Tippe auf die Wand, die einen Knick bekommen soll."); }, "", "mdi:vector-point-plus"), this.btn("Wand öffnen oder schließen", () => { this.mode = "gap"; this.tell("Tippe auf die Wand dieses Raums."); }, "", "mdi:wall"), del()),
          ...[["ohne", "Ohne Symbol"], ["hidden", "Ganz ausgeblendet"]].filter(([key]) => it[key]?.length).flatMap(([key, text]) => [this.el("h4", {}, text), wrap(...it[key].map((id) => this.btn(`${this.card._hass.states[id]?.attributes.friendly_name ?? id} wieder zeigen`, () => { it[key] = it[key].filter((q) => q !== id); this.done(); this.form(); }, "", "mdi:eye")))]));
      }
      if (k === "hole") {
        const auto = this.card._holeAt?.find((q) => q.o.id === it.id)?.o, tick = (need, key, text) => it[need] && it[need] !== "-" && this.el("label", { className: "ck" }, this.el("input", { type: "checkbox", checked: !!it[key], onchange: (e) => { if (e.target.checked) it[key] = true; else delete it[key]; this.done(); } }), text);
        return this.fill(this.head(it.type === "window" ? "Fenster" : "Tür"), grid(
          this.select("Art", [["door", "Tür"], ["window", "Fenster"], ["garage", "Garagentor"]], () => it.type, (v) => { it.type = v; if (v !== "window") it.sill = 0; }),
          this.num("Breite", () => it.width, (v) => (it.width = v), { min: 20, max: 800 }), this.num("Höhe", () => it.height ?? 2, (v) => (it.height = v), { min: 20, max: 300 }),
          this.num("Brüstung", () => it.sill ?? 0, (v) => (it.sill = v), { max: 250 }),
          it.type === "door" && this.select("Türblatt", [["", "Drehtür"], ["sliding", "Schiebetür"]], () => (it.style === "sliding" ? "sliding" : ""), (v) => (it.style = v)),
          it.type === "door" && this.select("Material", [["", "Holz oder geschlossen"], ["glas", "Ganzglastür"], ["rahmen", "Glas mit Rahmen"], ["milch", "Milchglas"]], () => it.blatt, (v) => { v ? (it.blatt = v) : delete it.blatt; }),
          it.type !== "garage" && this.select(it.style === "sliding" ? "Schiebt nach" : "Anschlag", it.style === "sliding" ? [["left", "zur einen Seite"], ["right", "zur anderen Seite"]] : [["left", "eine Seite"], ["right", "andere Seite"]], () => it.hinge ?? "left", (v) => (it.hinge = v)),
          it.type === "door" && this.select("Liegt oder öffnet", [["in", "in diesen Raum"], ["out", "in den Nachbarraum"]], () => it.swing ?? "in", (v) => (it.swing = v)),
          this.select(it.type === "window" ? "Fenstersensor" : "Türsensor", this.holeIds("binary_sensor", auto?.contact, it.contact), () => it.contact, (v) => { v ? (it.contact = v) : delete it.contact; setTimeout(() => this.form()); }, true),
          it.type === "door" && !(it.contact && it.contact !== "-") && this.select("Ohne Sensor zeigen als", [["", "halb offen"], ["offen", "offen"], ["zu", "geschlossen"]], () => it.stand, (v) => { v ? (it.stand = v) : delete it.stand; }),
          it.type !== "door" && this.select(it.type === "garage" ? "Torantrieb" : "Jalousie oder Rollladen", this.holeIds("cover", auto?.cover, it.cover), () => it.cover, (v) => { v ? (it.cover = v) : delete it.cover; setTimeout(() => this.form()); }, true)),
          tick("contact", "contact_invert", "Sensor meldet umgekehrt"), tick("cover", "position_inverted", "Position ist umgekehrt (100 = zu)"),
          this.el("p", {}, "Ziehe sie auf dem Plan an die richtige Stelle. Mit Sensor öffnet und schließt sie sich in 3D von selbst."), wrap(del()));
      }
      if (k === "place") return this.fill(this.head(it.name || this.card._hass.states[it.entity_id]?.attributes.friendly_name || it.entity_id), grid(this.num("Über Boden", () => it.y ?? markHeight(this.card._hass, it.entity_id), (v) => (it.y = v), { max: 400 }), this.text("Eigener Name", () => it.name, (v) => (it.name = v || undefined)), this.select("Stromverbrauch messen mit", [["", "automatisch"], ...this.powers().slice(1)], () => it.strom, (v) => (v ? (it.strom = v) : delete it.strom), true)), this.el("p", {}, "Ziehe das Gerät an die richtige Stelle. In 3D erscheint es mit seinem aktuellen Zustand."), wrap(del()));
      if (k === "wall") return this.fill(this.head("Einzelne Wand"), grid(this.num("Höhe", () => it.height ?? 2.5, (v) => (it.height = v), { min: 10, max: 300 }), this.num("Dicke", () => it.thickness ?? 0.1, (v) => (it.thickness = v), { min: 2, max: 60 }), this.num("Länge", () => Math.hypot(it.b[0] - it.a[0], it.b[1] - it.a[1]), (v) => { const l = Math.hypot(it.b[0] - it.a[0], it.b[1] - it.a[1]) || 1; it.b = [0, 1].map((i) => mm(it.a[i] + ((it.b[i] - it.a[i]) * v) / l)); }, { min: 15 }), this.color("Farbe", () => it.farbe, (v) => (it.farbe = v), "#e6dfd3")), this.el("p", {}, "Diese Wand steht frei im Raum und teilt ihn nicht. Ziehe die Enden oder die ganze Wand."), wrap(del()));
      // Modelle behalten ihre Proportionen: Ein Maß ändert die anderen mit
      const was = { w: it.w, d: it.d, h: it.h }, size = (k) => (v) => { if (!it.modell) return void (it[k] = v); const f = v / was[k]; for (const n of ["w", "d", "h"]) it[n] = was[n] * f; for (const i of this.sheet.querySelectorAll("[data-size]")) if (i.dataset.size !== k) i.value = Math.round(it[i.dataset.size] * 100); };
      setTimeout(() => ["Breite", "Tiefe", "Höhe"].forEach((t, i) => { const f = [...this.sheet.querySelectorAll("label.f")].find((l) => l.firstChild.textContent.startsWith(t + " (")); f?.querySelector("input").setAttribute("data-size", "wdh"[i]); }));
      const lamp = isLamp(it), turn = (a) => () => { it.rotation = ((((it.rotation ?? 0) + a) % 360) + 360) % 360; this.done(); this.form(); };
      const photo = (side, label) => it.foto?.[side] ? this.btn(`${label} entfernen`, () => { delete it.foto[side]; if (!it.foto.vorn && !it.foto.oben) delete it.foto; this.done(); this.form(); }, "", "mdi:image-remove") : this.btn(label, () => this.takePhoto(it, side), "", "mdi:camera");
      return this.fill(this.head(nameOf(it)), wrap(this.btn("90°", turn(90), "", "mdi:rotate-right"), this.btn("15°", turn(15), "", "mdi:rotate-right"), this.btn("Kopie", () => { const c = { ...copy(it), id: uid(), x: cm(it.x + 0.4), z: cm(it.z + 0.4) }; this.floor.furniture.push(c); this.done(); this.choose({ kind: "stuff", id: c.id }); }, "", "mdi:content-copy"), del()),
        grid(lamp && this.select("Lampe", this.lights(), () => it.entity, (v) => (it.entity = v), true),
          lamp && it.entity && this.select("Strom über Wandschalter", [["", "automatisch"], ["-", "keiner"], ...this.switches(it.entity)], () => it.schalter, (v) => this.alike(it, "schalter", v), true),
          lamp && it.entity && it.schalter !== "-" && this.select("Ausschalten mit", [["", "automatisch"], ["strom", "Wandschalter"], ["lampe", "Lampe, Schalter bleibt an"]], () => it.aus, (v) => this.alike(it, "aus", v), true),
          !it.modell && this.select("Art", lamp ? Object.entries(LAMPS) : Object.entries(KIND).map(([t, v]) => [t, v[0]]).concat(it.type in KIND ? [] : [[it.type, nameOf(it)]]), () => it.type, (v) => { it.type = v; this.form(); }, true),
          this.num("Breite", () => it.w, size("w"), { min: 1 }), this.num("Tiefe", () => it.d, size("d"), { min: 1 }), !lamp && this.num("Höhe", () => it.h, size("h"), { min: 1, max: 400 }),
          this.num("Über Boden", () => it.mount_y ?? (lamp ? { lamp_ceiling: 1.95, lamp_wall: 1.75 }[it.type] ?? 0 : 0), (v) => (it.mount_y = v), { max: 400 }),
          this.num("Drehung", () => it.rotation ?? 0, (v) => (it.rotation = v), { max: 360, unit: "Grad", f: 1 }),
          it.type === "tv" && this.select("Zeigt an", [["", "automatisch: Gerät im Raum"], ["-", "nichts"], ...Object.values(this.card._hass.states).filter((s) => s.entity_id.startsWith("media_player.")).map((s) => [s.entity_id, s.attributes.friendly_name ?? s.entity_id]).sort((a, b) => a[1].localeCompare(b[1], "de"))], () => it.geraet, (v) => { v ? (it.geraet = v) : delete it.geraet; }, true),
          !lamp && this.el("div", { className: "wrap" }, this.btn("Farben und Material", () => { this.outside = false; this.tool = "stuff"; this.greif = it.id; this.act("look"); }, "", "mdi:palette-swatch")),
          !lamp && this.color("Farbe", () => it.farbe ?? it.foto?.farbe, (v) => (it.farbe = v), "#a9784a"),
          !lamp && this.text("Eigener Name", () => it.name, (v) => (it.name = v || undefined)),
          !lamp && this.select("Leuchtet mit", [["", "nichts"], ...this.lights().slice(1)], () => it.entity, (v) => (v ? (it.entity = v) : delete it.entity), true),
          !lamp && this.select("Stromverbrauch messen mit", this.powers(), () => it.strom, (v) => { if (v) { it.strom = v; this.doc.strom ??= true; } else delete it.strom; }, true)),
        !lamp && !it.modell && this.el("p", {}, "Ein echtes Foto liegt danach auf der Vorderseite oder Oberseite des Möbels. Fotografiere möglichst gerade von vorn oder oben."), !lamp && !it.modell && wrap(photo("vorn", "Foto vorn"), photo("oben", "Foto oben")));
    }

    /** Schalter, die einer Lampe den Strom geben können. */
    switches(own) {
      const h = this.card._hass, plain = (s) => (s.attributes.supported_color_modes ?? ["onoff"]).every((m) => m === "onoff");
      return Object.values(h.states).filter((s) => s.entity_id !== own && ((s.entity_id.startsWith("light.") && plain(s) && !s.attributes.is_hue_group) || (s.entity_id.startsWith("switch.") && !h.entities?.[s.entity_id]?.entity_category && !h.entities?.[s.entity_id]?.hidden))).map((s) => [s.entity_id, s.attributes.friendly_name ?? s.entity_id]).sort((a, b) => a[1].localeCompare(b[1], "de"));
    }
    /** Mehrere Symbole derselben Lampe teilen sich die Einstellung. */
    alike(it, key, v) { for (const f of this.doc.floors) for (const m of f.furniture) if (m.entity === it.entity) v ? (m[key] = v) : delete m[key]; }

    /** Auswahl der Leistungsfühler; messende Steckdosen und Geräte stehen oben. */
    powers() {
      const h = this.card._hass, own = new Map([...findMeters(h).values()].map((m) => [m.power, m.name])), rest = Object.values(h.states).filter((s) => s.attributes.device_class === "power" && s.entity_id.startsWith("sensor.") && !own.has(s.entity_id)).map((s) => [s.entity_id, s.attributes.friendly_name ?? s.entity_id]);
      const az = (a, b) => a[1].localeCompare(b[1], "de");
      return [["", "keine"], ...[...own].sort(az), ...rest.sort(az)];
    }
    /** Lampen, die Raumblick auf dieser Etage von selbst zeigt. */
    ghosts() {
      const st = this.card._hass.states, cf = this.card._floors.find((f) => f.id === this.floor.id), placed = new Set(this.doc.floors.flatMap((f) => f.furniture.map((m) => m.entity)).filter(Boolean));
      return this.floor.rooms.flatMap((r) => {
        const ids = cf?.rooms.find((q) => q.id === r.id)?.autoIds ?? [], own = autoLamps(ids.filter((id) => !(r.hidden ?? []).includes(id)), placed, r.ohne ?? [], st), mid = centroid(r.points);
        return own.map((id, i) => { const [x, z] = autoSpot(i, own.length, r.points, mid); return { id, room: r, x, z }; });
      });
    }
    /** Macht aus einer automatischen Lampe eine eigene, die sich verschieben und einstellen lässt. */
    adopt(q, type = "lamp_ceiling") {
      const m = { id: uid(), type, x: cm(q.x), z: cm(q.z), w: 0.3, d: 0.3, h: 0.3, rotation: 0, entity: q.id };
      this.floor.furniture.push(m); this.sel = { kind: "stuff", id: m.id };
      return m;
    }
    /** Gruppen, in denen eine Lampe steckt, verschwinden mit ihr. */
    drop(r, id) { r.ohne = [...new Set([...(r.ohne ?? []), id])]; }
    lights() { const { states, entities = {} } = this.card._hass; return [["", "Lampe wählen"], ...Object.values(states).filter((s) => s.entity_id.startsWith("light.") && !entities[s.entity_id]?.hidden).map((s) => [s.entity_id, s.attributes.friendly_name ?? s.entity_id]).sort((a, b) => a[1].localeCompare(b[1], "de"))]; }

    remove() {
      const it = this.item();
      if (!it) return;
      for (const key of ["rooms", "openings", "furniture", "placements", "walls"]) this.floor[key] = this.floor[key].filter((x) => x !== it);
      if (this.sel.kind === "room") this.floor.openings = this.floor.openings.filter((o) => o.room_id !== it.id);
      // Eine gelöschte Lampe soll nicht als automatisches Symbol zurückkommen
      const r = this.sel.kind === "stuff" && it.entity && isLamp(it) && !this.floor.furniture.some((m) => m.entity === it.entity) ? this.floor.rooms.find((q) => inside([it.x, it.z], q.points)) : null;
      if (r) this.drop(r, it.entity);
      this.choose(null); this.done();
    }

    /** Mitte des sichtbaren Plans, auf 5 cm gerundet. */
    centre() { const p = this.world(this.W / 2, this.H / 2); return p.map((v) => Math.round(v * 20) / 20); }
    add(type, extra = {}) {
      const [, w, d, h, y] = KIND[type] ?? ["", 0.3, 0.3, 0.3], [x, z] = this.centre(), m = { id: uid(), type, x, z, w, d, h, rotation: 0, ...(y ? { mount_y: y } : {}), ...extra };
      this.floor.furniture.push(m); this.done(); this.choose({ kind: "stuff", id: m.id });
      this.tell("Ziehe es an seinen Platz.", 3000);
    }
    showCatalog() { this.fill(this.head("Möbel hinzufügen"), this.el("div", { className: "wrap" }, this.btn("Modelle suchen", () => this.showSearch(), "go", "mdi:magnify"), this.btn("GLB-Datei laden", () => this.file(".glb,.gltf,model/gltf-binary", async (f) => {
      await this.cook({ buf: await f.arrayBuffer() }, {}, (out) => this.addModel(out, f.name.replace(/\.\w+$/, "").replace(/[_-]+/g, " ")), f.size);
    }), "", "mdi:file-import")), ...Object.entries(CATALOG).flatMap(([group, items]) => [this.el("h4", {}, group), this.el("div", { className: "wrap" }, ...Object.entries(items).map(([type, v]) => this.btn(v[0], () => this.add(type))))])); }
    /** Nachgereichte Modelle in den Entwurf und in alle Schritte für „Rückgängig“ einsetzen. */
    late(plan) { for (const d of [this.doc, ...this.hist]) for (const [k, m] of Object.entries(d.modelle ?? {})) if (m.v === 5 && isOpen(plan.modelle?.[k])) d.modelle[k] = plan.modelle[k]; if (!this.showing) this.draw(); else if (!this.card._brush && !this.card._werk) this.card._preview(this.doc, this.card._floor?.id); }
    /** Bereitet ein Modell auf und zeigt dabei, wie weit es ist. */
    async cook(src, how, done, bytes = 0) {
      if (this.busy) return this.tell("Es wird schon ein Modell geladen. Einen Moment noch.", 4000);
      this.busy = true;
      try {
        const out = await cookAside(src, { ...how, heavy: how.car ? CARPIC : PICTURE }, (t, k) => this.tell(`${t} … ${Math.round(k * 100)} %${bytes > 3e7 ? ". Große Dateien dauern etwas." : ""}`));
        if (this.dlg.isConnected) done(out);
      } finally { this.busy = false; }
    }
    /** Setzt ein eingelesenes Modell in seiner echten Größe in den Plan. */
    addModel({ size, tris, data }, name) {
      const big = Math.max(...size);
      // glTF rechnet in Metern; manche Dateien stehen trotzdem in Zentimetern, Millimetern oder Zoll
      const k = big >= 0.04 && big <= 6 ? 1 : [0.01, 0.001, 0.0254].find((f) => big * f >= 0.15 && big * f <= 4) ?? 1 / big, key = uid();
      (this.doc.modelle ??= {})[key] = data;
      const [w, h, d] = size.map((v) => Math.max(0.01, cm(v * k)));
      const [x, z] = this.centre(), m = { id: uid(), type: "model", modell: key, name: name.slice(0, 60), x, z, w, d, h, rotation: 0 };
      this.floor.furniture.push(m); this.done(); this.choose({ kind: "stuff", id: m.id });
      this.tell(`${Math.round(w * 100)} × ${Math.round(d * 100)} × ${Math.round(h * 100)} cm${k === 1 ? " laut Datei" : ", Maßstab geschätzt"}. Weicht das ab, gib ein Maß ein, der Rest passt sich an.`, 9000);
      return tris;
    }

    /** Freie Modelle von Poly Haven suchen und einsetzen. */
    async showSearch() {
      const WORDS = { sofa: "sofa", couch: "sofa", sessel: "armchair", stuhl: "chair", hocker: "stool", tisch: "table", couchtisch: "coffee", schreibtisch: "desk", schrank: "cabinet", kommode: "drawer", regal: "shelf", bett: "bed", nachttisch: "nightstand", lampe: "lamp", pflanze: "plant", vase: "vase", bild: "picture", fernseher: "television", uhr: "clock", korb: "basket", bank: "bench", kiste: "crate", spiegel: "mirror", buch: "book" };
      const input = this.el("input", { type: "search", placeholder: "z. B. Sofa, Tisch, Pflanze", enterKeyHint: "search" }), list = this.el("div", { className: "grid pics" }), credit = this.el("p", {});
      credit.append("Freie Modelle (CC0), ", this.el("a", { href: "https://polyhaven.com", target: "_blank", rel: "noopener" }, "Powered by Poly Haven"));
      this.fill(this.head("Modelle suchen"), this.el("label", { className: "f" }, "Suchbegriff", input), list, credit);
      const show = () => {
        const q = input.value.trim().toLowerCase(), word = WORDS[q] ?? q, hits = Object.entries(this.library ?? {}).filter(([id, a]) => !word ? /furniture|seating|table|shelv/i.test((a.categories ?? []).join()) : [id, a.name, ...(a.categories ?? []), ...(a.tags ?? [])].join(" ").toLowerCase().includes(word)).slice(0, 40);
        list.replaceChildren(...hits.map(([id, a]) => {
          const s = a.dimensions, b = this.btn("", () => this.fetchModel(id, a), "pic");
          b.append(this.el("img", { src: `https://cdn.polyhaven.com/asset_img/thumbs/${encodeURIComponent(id)}.png?width=160&height=160`, alt: "", loading: "lazy" }), this.el("span", {}, a.name ?? id), ...(Array.isArray(s) ? [this.el("small", {}, s.map((v) => Math.round(v / 10)).join(" × ") + " cm")] : []));
          return b;
        }));
        this.tell(this.library && !hits.length ? "Nichts gefunden. Versuche es mit dem englischen Wort." : "");
      };
      input.oninput = show;
      if (!this.library) {
        this.tell("Lade die Liste …");
        try { const r = await fetch("https://api.polyhaven.com/assets?type=models"); if (!r.ok) throw 0; this.library = await r.json(); } catch { return this.tell("Poly Haven ist gerade nicht erreichbar. Eine GLB-Datei kannst du trotzdem laden.", 9000); }
      }
      if (list.isConnected) show();
    }
    async fetchModel(id, info) {
      if (this.busy) return;
      this.busy = true;
      this.tell(`„${info.name ?? id}“ wird geladen …`);
      try {
        const get = async (url) => { const r = await fetch(url); if (!r.ok) throw new Error("Das Modell konnte nicht geladen werden."); return r; };
        const files = await (await get(`https://api.polyhaven.com/files/${encodeURIComponent(id)}`)).json(), sizes = files.gltf ?? {}, best = (sizes["1k"] ?? Object.values(sizes)[0])?.gltf;
        if (!best) throw new Error("Für dieses Modell gibt es keine passende Datei.");
        const json = await (await get(best.url)).json();
        this.busy = false; await this.cook({ json, load: async (u) => { const f = best.include?.[u]; if (!f) throw new Error("Im Modell fehlt eine Datei."); return (await get(f.url)).arrayBuffer(); } }, {}, (out) => this.addModel(out, info.name ?? id));
      } catch (err) { this.tell(err instanceof TypeError ? "Keine Verbindung zu Poly Haven." : err.message, 8000); }
      finally { this.busy = false; }
    }
    showLamps() {
      const used = new Set(this.doc.floors.flatMap((f) => [...f.furniture.map((m) => m.entity), ...f.placements.map((p) => p.entity_id)])), all = this.lights().slice(1);
      let type = "lamp_ceiling";
      const kinds = this.el("select", { onchange: (e) => (type = e.target.value) }, ...Object.entries(LAMPS).map(([v, t]) => this.el("option", { value: v }, t)));
      this.fill(this.head("Lampe platzieren"), this.el("label", { className: "f" }, "Art der Lampe", kinds), this.el("div", { className: "wrap" }, ...all.map(([id, name]) => this.btn(name + (used.has(id) ? " ✓" : ""), () => this.add(type, { entity: id, ...(type === "led_strip" ? { w: 2, d: 0.04 } : {}) })))), this.el("p", {}, all.length ? "Ein Häkchen heißt: Die Lampe steht schon im Plan. Gestrichelte Lampen setzt Raumblick selbst; tippe sie an, um sie zu verschieben oder zu löschen. Du kannst sie mehrfach setzen, wenn sie mehrere Leuchten hat." : "In Home Assistant gibt es noch keine Lampen."));
    }
    /** Bewegungsmelder, Fühler, Rollos und andere Geräte in den Plan setzen. */
    showDevices() {
      const h = this.card._hass, { states, entities = {}, devices = {}, areas = {} } = h, used = new Set(this.doc.floors.flatMap((f) => f.placements.map((p) => p.entity_id)));
      const meters = findMeters(h), plugs = new Set([...meters.values()].map((m) => m.outlet ?? m.power));
      // Steckdosen hinter einer Lampe versteckt Home Assistant; hier sollen sie trotzdem wählbar sein
      const all = Object.values(states).filter((s) => canMark(s) && (!entities[s.entity_id]?.hidden || plugs.has(s.entity_id)) && !entities[s.entity_id]?.entity_category).map((s) => {
        const e = entities[s.entity_id], room = areas[e?.area_id ?? devices[e?.device_id]?.area_id]?.name ?? "";
        return { id: s.entity_id, name: s.attributes.friendly_name ?? s.entity_id, room, plug: plugs.has(s.entity_id) || s.attributes.device_class === "outlet", rank: ["motion", "occupancy", "presence"].includes(s.attributes.device_class) ? 0 : 1 };
      }).sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name, "de"));
      const input = this.el("input", { type: "search", placeholder: "z. B. Bewegung, Temperatur, Flur" }), list = this.el("div", { className: "devs" });
      let only = false;
      const power = this.btn("Nur Steckdosen und Verbraucher", () => { only = !only; power.setAttribute("aria-pressed", String(only)); show(); }, "", "mdi:flash");
      const show = () => {
        const words = input.value.toLowerCase().split(/\s+/).filter(Boolean), hits = all.filter((x) => (!only || x.plug) && words.every((w) => `${x.name} ${x.room} ${x.id}`.toLowerCase().includes(w)));
        list.replaceChildren(...hits.slice(0, 50).map((x) => {
          const b = this.btn("", () => { const [cx, cz] = this.centre(), p = { id: uid(), entity_id: x.id, x: cx, z: cz, y: markHeight(h, x.id) }; this.floor.placements.push(p); this.done(); this.choose({ kind: "place", id: p.id }); this.tell("Ziehe das Gerät an seinen Platz.", 3000); }, "dev", markIcon(states[x.id]));
          b.append(this.el("span", {}, x.name + (used.has(x.id) ? " ✓" : ""), this.el("small", {}, [x.room || "ohne Bereich", x.plug && "misst Strom"].filter(Boolean).join(", "))));
          return b;
        }), hits.length > 50 ? this.el("p", {}, `${hits.length - 50} weitere. Suche genauer, um sie zu sehen.`) : hits.length ? null : this.el("p", {}, "Nichts gefunden."));
        for (const n of [...list.childNodes]) if (n.nodeType === 3) n.remove();
      };
      input.oninput = show; show();
      this.fill(this.head("Gerät platzieren"), this.el("label", { className: "f" }, "Suchen", input), this.el("div", { className: "wrap" }, power), list);
    }
    /** Dach, Photovoltaik, Nachbarschaft und Gelände. */
    showHouse() {
      const d = (this.doc.dach ??= { type: "gable", pitch: 30, overhang: 0.5, pv: [] }), u = this.doc.umgebung, grid = (...x) => this.el("div", { className: "grid" }, ...x), wrap = (...x) => this.el("div", { className: "wrap" }, ...x), again = () => { this.done(); this.showHouse(); };
      const plan = { floors: this.card._withHouse(this.card._fromNeonPlan(copy(this.doc)), true, this.doc).filter((f) => !f.outside) }, base = plan.floors.length ? footprint([...plan.floors].sort((a, b) => a.elevation - b.elevation)) : null, info = base && d.type !== "none" ? roofFaces(base, d) : null;
      const compass = (f) => { const v = Math.atan2(f.n[0], -f.n[2]) * (180 / Math.PI) - (u?.nord ?? 0); return ["Nord", "Nordost", "Ost", "Südost", "Süd", "Südwest", "West", "Nordwest"][Math.round((((v % 360) + 360) % 360) / 45) % 8]; };
      const sides = (info?.faces ?? []).filter((f) => f.o).map((f) => [f.key, f.key === "top" ? "Flachdach" : `Seite ${compass(f)}`]);
      const fields = (d.pv ??= []).flatMap((p, i) => { const [w, h] = p.hoch === false ? [PV_H, PV_W] : [PV_W, PV_H]; void w; void h; return [this.el("h4", {}, `Modulfeld ${i + 1}: ${p.rows * p.cols - (p.skip?.length ?? 0)} Module`), grid(
        this.select("Dachseite", sides, () => p.face, (v) => (p.face = v)), this.num("Reihen", () => p.rows, (v) => { p.rows = Math.round(v); delete p.skip; }, { min: 1, max: 12, unit: "Anzahl", f: 1 }), this.num("Module je Reihe", () => p.cols, (v) => { p.cols = Math.round(v); delete p.skip; }, { min: 1, max: 40, unit: "Anzahl", f: 1 }),
        this.num("Abstand seitlich", () => p.u, (v) => (p.u = v)), this.num("Abstand zur Traufe", () => p.v, (v) => (p.v = v)), this.select("Ausrichtung", [["1", "hochkant"], ["0", "quer"]], () => (p.hoch === false ? "0" : "1"), (v) => (p.hoch = v !== "0"))), wrap(this.btn("Modulfeld löschen", () => { d.pv.splice(i, 1); again(); }, "bad", "mdi:delete"))]; });
      this.fill(this.head("Haus und Umgebung"), this.btn("Haus von außen ansehen", () => { this.outside = true; this.act("look"); }, "go", "mdi:rotate-3d"),
        this.el("h4", {}, "Dach"), grid(this.select("Dachform", Object.entries(ROOFS), () => d.type, (v) => { d.type = v; setTimeout(() => this.showHouse()); }), d.type !== "flat" && d.type !== "none" && this.num("Neigung", () => d.pitch, (v) => (d.pitch = v), { min: 3, max: 65, unit: "Grad", f: 1 }), d.type !== "none" && this.num("Überstand", () => d.overhang, (v) => (d.overhang = v), { max: 200 }),
          d.type !== "none" && this.color("Dachfarbe", () => d.farbe, (v) => (d.farbe = v), "#a85a44"),
          d.type !== "flat" && d.type !== "none" && this.select("First", [["", "längs"], ["1", "quer"]], () => (d.quer ? "1" : ""), (v) => { d.quer = !!v; setTimeout(() => this.showHouse()); })),
        this.el("h4", {}, "Fassade"), grid(this.color("Farbe", () => this.doc.fassade?.farbe, (v) => ((this.doc.fassade ??= {}).farbe = v), "#d5d0c7"), this.select("Oberfläche", Object.entries(COATS).map(([k, v]) => [k, v[0]]), () => this.doc.fassade?.art ?? "putz", (v) => ((this.doc.fassade ??= {}).art = v))),
        wrap(this.btn("Wände in 3D streichen", () => { this.outside = true; this.paint = true; this.act("look"); }, "go", "mdi:format-paint"), (this.doc.fassade || d.farbe) && this.btn("Farben zurücksetzen", () => { delete this.doc.fassade; delete d.farbe; again(); }, "bad", "mdi:delete")),
        this.el("h4", {}, "Photovoltaik"), ...fields, wrap(this.btn("Modulfeld hinzufügen", () => { const all = info?.faces.filter((x) => x.o).sort((a, b) => b.n[2] - a.n[2]) ?? [], from = (x) => d.pv.filter((p) => p.face === x.key).reduce((m, p) => Math.max(m, p.v + p.rows * ((p.hoch === false ? PV_W : PV_H) + PV_GAP) + 0.05), 0.4), f = all.find((x) => from(x) + PV_H <= x.ls - 0.1); if (!f) return this.tell(all.length ? "Auf dem Dach ist kein Platz mehr für ein Modulfeld." : "Wähle zuerst eine Dachform.", 4000); const v0 = cm(from(f)); const cols = Math.max(1, Math.floor((f.lu - 1) / (PV_W + PV_GAP))); d.pv.push({ id: uid(), face: f.key, u: cm((f.lu - cols * (PV_W + PV_GAP)) / 2), v: v0, rows: Math.max(1, Math.min(2, Math.floor((f.ls - v0 - 0.1) / (PV_H + PV_GAP)))), cols, hoch: true }); again(); }, "", "mdi:solar-panel-large")),
this.el("p", {}, "Welche Leistung angezeigt wird, stellst du unter „Live-Daten“ ein."),
        this.el("h4", {}, "Nachbarschaft und Gelände"),
        u ? this.el("p", {}, `${u.buildings.length} Gebäude im Umkreis von ${u.radius} m. ${u.relief ? `Das Gelände ist geladen, dein Haus liegt auf etwa ${u.relief.meer} m.` : "Das Gelände fehlt noch, die Karte ist flach."}`) : this.el("p", {}, "Zeigt die Häuser, Straßen und Bäume um dein Haus und das echte Gelände. Dafür wird der Standort aus Home Assistant einmal an OpenStreetMap und den Höhendienst geschickt."),
        wrap(this.btn(u ? "Karte neu laden" : "Umgebung laden", () => this.fetchSite(true), u ? "" : "go", "mdi:map"), u && this.btn(u.relief ? "Gelände neu laden" : "Gelände laden", () => this.fetchSite(false), u.relief ? "" : "go", "mdi:terrain"), u && this.btn("Entfernen", () => { delete this.doc.umgebung; again(); }, "bad", "mdi:delete")),
        u && grid(this.num("Drehung zur Nordrichtung", () => u.nord ?? 0, (v) => (u.nord = v), { max: 360, unit: "Grad", f: 1 }), this.num("Karte nach rechts", () => u.x, (v) => (u.x = v), { min: -5000, max: 9000 }), this.num("Karte nach unten", () => u.z, (v) => (u.z = v), { min: -5000, max: 9000 }), u.relief && this.select("Gelände", [["1", "echte Höhen"], ["1.5", "1,5-fach überhöht"], ["2", "2-fach überhöht"], ["0", "flach"]], () => String(u.relief.stark ?? 1), (v) => (u.relief.stark = parseFloat(v)))),
        u && this.el("p", {}, "Passt die Karte nicht unter dein Haus, drehe oder verschiebe sie. Auf dem Plan siehst du die Gebäude als Umrisse."));
    }
    /** Wetter, Auto, Energie, Haushalt, Musik, Kameras: an, aus und woher die Werte kommen. */
    showLive() {
      const c = (this.doc.live ??= {}), h = this.card._hass, st = h.states, found = findLive(h, c), again = () => { this.done(); this.showLive(); };
      const grid = (...x) => this.el("div", { className: "grid" }, ...x), wrap = (...x) => this.el("div", { className: "wrap" }, ...x), nm = (id) => titleOf(st[id]);
      const ck = (k, text, dflt = true) => this.el("label", { className: "ck" }, this.el("input", { type: "checkbox", checked: dflt ? c[k] !== false : !!c[k], onchange: (e) => { if (e.target.checked === dflt) delete c[k]; else c[k] = e.target.checked; again(); } }), text);
      const watts = Object.values(st).filter((s) => s.entity_id.startsWith("sensor.") && s.attributes.device_class === "power").map((s) => [s.entity_id, titleOf(s)]).sort((a, b) => a[1].localeCompare(b[1], "de")), pickW = (label, k, auto) => this.select(label, [["", auto ? `automatisch: ${nm(auto)}` : "nicht gefunden"], ...watts], () => c[k], (v) => { v ? (c[k] = v) : delete c[k]; setTimeout(() => this.showLive()); }, true);
      const plan = this.card._live?.platz, spot = c.autoplatz, tonne = this.card._live?.stelle, bin = c.tonnenplatz, place = (key, from, label) => { const p = () => c[key] ?? from ?? { x: 0, z: 0, rot: 0 }, set = (k, v) => { c[key] = { x: cm(p().x), z: cm(p().z), rot: Math.round(c[key] ? c[key].rot ?? 0 : ((from?.rot ?? 0) * 180) / Math.PI), [k]: v }; }; return grid(this.num(`${label} nach rechts`, () => p().x, (v) => set("x", v), { min: -5000, max: 9000 }), this.num(`${label} nach unten`, () => p().z, (v) => set("z", v), { min: -5000, max: 9000 }), this.num("Drehung", () => (c[key] ? c[key].rot ?? 0 : ((p().rot ?? 0) * 180) / Math.PI), (v) => set("rot", v), { min: -360, max: 360, unit: "Grad", f: 1 })); };
      void spot; void bin;
      this.fill(this.head("Live-Daten"), this.btn("Haus von außen ansehen", () => { this.outside = true; this.act("look"); }, "go", "mdi:rotate-3d"),
        this.el("h4", {}, "Wetter"), ck("wetter_an", found.wetter ? `Himmel, Regen und Schnee nach ${nm(found.wetter)}` : "Kein Wetterdienst gefunden"),
        this.el("h4", {}, "Sonne"), this.select("Sonnenbahn mit Auf- und Untergang", [["", "nur in der Außenansicht"], ["etagen", "auch in den Etagen"], ["aus", "nicht zeigen"]], () => (c.sonne === false ? "aus" : c.sonne), (v) => { if (!v) delete c.sonne; else c.sonne = v === "aus" ? false : v; }, true),
        this.el("h4", {}, "Energie"), ck("fluss", "Stromfluss als Leitungen zeigen"), c.fluss !== false && ck("verbraucher", "Auch Verbraucher bekommen eine Leitung"), c.fluss !== false && c.verbraucher !== false && this.num("Verbraucher zeigen ab", () => c.fluss_ab ?? 100, (v) => (c.fluss_ab = v), { min: 1, max: 10000, unit: "Watt", f: 1 }), c.fluss !== false && wrap(this.btn("Leitungen in 3D verlegen", () => { this.outside = false; this.tool = "wire"; this.act("look"); }, "", "mdi:transmission-tower")), pickW("Photovoltaik", "pv", findLive(h, { ...c, pv: null }).pv), pickW("Netz (Bezug und Einspeisung)", "netz", findLive(h, { ...c, netz: null }).netz), found.netz && this.select("Was stimmt gerade?", (() => { const w = wattOf(h, found.netz) ?? 0, t = wattText(Math.abs(w)); return Math.abs(w) < 1 ? [["", "positiv = Bezug aus dem Netz"], ["umgekehrt", "positiv = Einspeisung"]] : [["", w > 0 ? `Ich beziehe ${t} aus dem Netz` : `Ich speise ${t} ein`], ["umgekehrt", w > 0 ? `Ich speise ${t} ein` : `Ich beziehe ${t} aus dem Netz`]]; })(), () => c.netz_richtung, (q) => { q ? (c.netz_richtung = q) : delete c.netz_richtung; delete c.netz_umgekehrt; }, true), pickW("Hausakku", "akku", findLive(h, { ...c, akku: null }).akku),
        this.el("h4", {}, "Auto"), found.auto ? this.el("p", {}, `${found.auto.name} mit Akkustand${found.box ? ", Wallbox gefunden" : ""}.`) : this.el("p", {}, "Kein Auto mit Akkustand und Reichweite gefunden."), ck("auto_an", "Auto im Plan zeigen"), found.auto && ck("autogeist", "Blass zeigen, wenn es unterwegs ist"),
        found.auto && wrap(this.btn("Von Hand drehen und verschieben", () => this.carStart(), "go", "mdi:rotate-3d-variant")),
        found.auto && this.select("Farbe", [["", "Weiß"], ["#2b2f33", "Schwarz"], ["#8d949a", "Grau"], ["#8f2430", "Rot"], ["#2d4a78", "Blau"]], () => c.autofarbe, (v) => { v ? (c.autofarbe = v) : delete c.autofarbe; }), found.auto && place("autoplatz", plan, "Auto"),
        found.auto && wrap(this.btn(c.automodell ? "Anderes 3D-Modell laden" : "Eigenes 3D-Modell laden", () => this.file(".glb,.gltf,model/gltf-binary", async (f) => {
          await this.cook({ buf: await f.arrayBuffer() }, { car: true }, ({ size, data }) => { const long = Math.max(size[0], size[2]), k = 4.85 / long, key = uid();
          (this.doc.modelle ??= {})[key] = data; c.automodell = { modell: key, name: f.name, w: cm(size[0] * k), h: cm(size[1] * k), d: cm(size[2] * k) }; again(); this.tell("Modell geladen und auf 4,85 m Länge gebracht. Zeigt es in die falsche Richtung, tippe auf „Modell drehen“.", 7000); }, f.size);
        }), "", "mdi:file-import"), c.automodell && this.btn("Modell drehen", () => { const m = c.automodell; m.dreh = ((m.dreh ?? (m.w > m.d ? 90 : 0)) + 90) % 360; again(); this.tell("Um 90 Grad gedreht. Der Stellplatz bleibt, wie er ist.", 3500); }, "", "mdi:rotate-right"), c.automodell && this.btn("Eingebautes Auto nehmen", () => { delete c.automodell; again(); }, "bad", "mdi:delete")),
        this.el("h4", {}, "Wärmepumpe"), found.pumpe ? this.el("p", {}, `Gefunden: ${[nm(found.pumpe.modus ?? found.pumpe.leistung), found.pumpe.strom && nm(found.pumpe.strom)].filter(Boolean).join(", ")}.`) : this.el("p", {}, "Keine Wärmepumpe gefunden."), ck("pumpe_an", "Wärmepumpe anzeigen"),
        found.pumpe && this.select("Eigener Stromzähler", [["", "keiner, Leistung schätzen"], ...watts.filter(([id]) => id !== found.pumpe.leistung)], () => c.pumpe_zaehler, (v) => { v ? (c.pumpe_zaehler = v) : delete c.pumpe_zaehler; }, true),
        found.pumpe && (() => { const p = () => c.pumpenplatz ?? { x: this.card._live?.pumpe?.platz?.[0] ?? 0, z: this.card._live?.pumpe?.platz?.[1] ?? 0 }, set = (k, v) => { c.pumpenplatz = { x: cm(p().x), z: cm(p().z), [k]: v }; }; return grid(this.num("Symbol nach rechts", () => p().x, (v) => set("x", v), { min: -5000, max: 9000 }), this.num("Symbol nach unten", () => p().z, (v) => set("z", v), { min: -5000, max: 9000 })); })(),
        ...(() => { const co = Object.values(st).filter((s) => s.entity_id.startsWith("sensor.") && s.attributes.device_class === "carbon_dioxide"); return [this.el("h4", {}, "Raumluft"), co.length ? ck("luft", `CO₂ als Ampel zeigen (${co.map((s) => titleOf(s)).join(", ")})`) : this.el("p", {}, "Kein CO₂-Sensor gefunden."), co.length && c.luft !== false && grid(this.num("Gelb ab", () => c.luft_gelb ?? 1000, (v) => (c.luft_gelb = v), { min: 400, max: 5000, unit: "ppm", f: 1 }), this.num("Rot über", () => c.luft_rot ?? 1500, (v) => (c.luft_rot = v), { min: 400, max: 5000, unit: "ppm", f: 1 }))]; })(),
        this.el("h4", {}, "Haushalt"), ck("haushalt_an", [found.tonnen.length && `${found.tonnen.length} Tonnen`, found.geraete.length && found.geraete.map((g) => g.name).join(", "), found.post && "Briefkasten"].filter(Boolean).join(", ") || "Nichts Passendes gefunden"), found.tonnen.length > 0 && place("tonnenplatz", tonne, "Tonnen"),
        this.el("h4", {}, "Musik und Kameras"), ck("musik_an", `${this.card._players().length} Lautsprecher`), (() => { const a = this.el("textarea", { rows: 4, value: (c.durchsagen ?? SAY).join("\n") }); a.onchange = () => { const l = a.value.split("\n").map((q) => q.trim()).filter(Boolean).slice(0, 12); if (l.length && l.join() !== SAY.join()) c.durchsagen = l; else delete c.durchsagen; this.done(); }; return this.el("label", { className: "f wide" }, "Fertige Durchsagen, eine je Zeile", a); })(), ck("kamera_an", found.kamera.map((k) => k.name).join(", ") || "Keine Kamera gefunden"));
    }
    /** Stellplatz des Autos im Entwurf: Mitte und Drehung in Grad. */
    carSpot() { const c = this.doc.live?.autoplatz, p = this.card._live?.platz; return c ? { x: c.x, z: c.z, rot: c.rot ?? 0 } : p ? { x: p.x, z: p.z, rot: (p.rot * 180) / Math.PI } : { ...(([x, z]) => ({ x, z }))(this.centre()), rot: 0 }; }
    /** Griff vor dem Auto, an dem es sich drehen lässt. */
    carGrip() { const c = this.carSpot(), a = (c.rot * Math.PI) / 180, l = 2.45 + 34 / this.view.s; return [c.x - Math.sin(a) * l, c.z + Math.cos(a) * l]; }
    carStart() {
      const floor = this.card._live?.platz?.floor, at = this.doc.floors.findIndex((f) => f.id === floor?.id); if (at >= 0) this.at = at;
      this.choose(null); this.car = true; this.carForm();
      const c = this.carSpot(), s = clamp(Math.min(this.W, this.H) / 9, 24, 90); this.view = { s, x: this.W / 2 - c.x * s, y: this.H / 2 - c.z * s }; this.bars(); this.draw();
    }
    carForm() {
      const c = this.carSpot(), set = (rot) => { (this.doc.live ??= {}).autoplatz = { x: cm(c.x), z: cm(c.z), rot: Math.round(((rot % 360) + 360) % 360) }; this.done(); this.carForm(); }, own = this.doc.live?.automodell;
      this.fill(this.el("div", { className: "top3" }, this.el("h3", {}, "Auto ausrichten"), (() => { const b = this.btn("", () => { this.car = false; this.showLive(); this.draw(); }, "sq", "mdi:close"); b.setAttribute("aria-label", "Schließen"); return b; })()),
        this.el("p", {}, `Ziehe das Auto an seinen Platz. Am runden Griff drehst du es. Drehung: ${Math.round(((c.rot % 360) + 360) % 360)} Grad.`),
        this.el("div", { className: "wrap" }, this.btn("90°", () => set(c.rot + 90), "", "mdi:rotate-right"), this.btn("Front und Heck tauschen", () => { if (own) { own.dreh = ((own.dreh ?? (own.w > own.d ? 90 : 0)) + 180) % 360; this.done(); this.tell("Getauscht. Der Pfeil zeigt die Fahrtrichtung des Stellplatzes.", 3500); } else set(c.rot + 180); }, "", "mdi:swap-vertical"), this.btn("In 3D ansehen", () => { this.car = false; this.outside = false; this.act("look"); }, "", "mdi:rotate-3d"), this.btn("Fertig", () => { this.car = false; this.showLive(); this.draw(); }, "go")));
    }
    drawCar() {
      const { g } = this, c = this.carSpot(), a = (c.rot * Math.PI) / 180, P = (u, v) => this.px([c.x + u * Math.cos(a) - v * Math.sin(a), c.z + u * Math.sin(a) + v * Math.cos(a)]), poly = (l, fill, line) => { g.beginPath(); l.forEach((p, i) => (i ? g.lineTo(...p) : g.moveTo(...p))); g.closePath(); if (fill) { g.fillStyle = fill; g.fill(); } if (line) { g.lineWidth = 2; g.strokeStyle = line; g.stroke(); } };
      const body = [[-0.7, -2.42], [0.7, -2.42], [0.95, -2.1], [0.95, 1.7], [0.7, 2.35], [-0.7, 2.35], [-0.95, 1.7], [-0.95, -2.1]].map(([u, v]) => P(u, v));
      poly(body, "#e8eff5", "#4fd08a"); poly([[-0.72, 0.95], [0.72, 0.95], [0.6, 0.35], [-0.6, 0.35]].map(([u, v]) => P(u, v)), "#33485a"); poly([[-0.6, -1.5], [0.6, -1.5], [0.68, -1.95], [-0.68, -1.95]].map(([u, v]) => P(u, v)), "#33485a");
      const grip = this.px(this.carGrip()), nose = P(0, 2.35); g.beginPath(); g.moveTo(...nose); g.lineTo(...grip); g.lineWidth = 3; g.strokeStyle = "#4fd08a"; g.stroke();
      g.beginPath(); g.arc(...grip, 15, 0, 7); g.fillStyle = "#4fd08a"; g.fill(); g.lineWidth = 3; g.strokeStyle = "#fff"; g.stroke();
      g.beginPath(); g.arc(...grip, 6, 0.6, 5.4); g.lineWidth = 2; g.strokeStyle = "#04210f"; g.stroke();
    }
    async fetchSite(map) {
      if (this.busy) return;
      const c = this.card._hass.config ?? {}, lat = this.doc.umgebung?.lat ?? c.latitude, lon = this.doc.umgebung?.lon ?? c.longitude, R = this.doc.umgebung?.radius ?? 250;
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return this.tell("In Home Assistant ist kein Standort eingestellt (Einstellungen, System, Allgemein).", 8000);
      this.busy = true;
      this.tell(map ? "Karte und Gelände werden geladen. Das dauert bis zu einer Minute." : "Gelände wird geladen …");
      try {
        let text = "", u = this.doc.umgebung;
        if (map) {
          u = { lat, lon, radius: R, nord: 0, x: 0, z: 0, ...(await loadMap(lat, lon, R)) };
          const fl = this.card._withHouse(this.card._fromNeonPlan(copy(this.doc)), true, this.doc).filter((f) => !f.outside).sort((a, b) => a.elevation - b.elevation), old = this.doc.umgebung;
          if (old) Object.assign(u, { nord: old.nord, x: old.x, z: old.z }, old.own != null ? { own: u.buildings.findIndex((b) => inside([0, 0], b.p)) } : {});
          else if (!alignMap(u, fl)) text = " Dein Haus habe ich auf der Karte nicht gefunden, richte sie von Hand aus.";
          if (u.own === -1) delete u.own;
          if (old?.relief) u.relief = old.relief;
        }
        if (!map || !u.relief) { try { u.relief = { ...(await loadRelief(lat, lon, R)), ...(u.relief?.stark !== undefined ? { stark: u.relief.stark } : {}) }; } catch (err) { if (!map) throw err; text += ` ${err.message}`; } }
        this.doc.umgebung = u; this.done(); this.showHouse();
        this.tell(`Geladen.${text} Schau es dir von außen an.`, 7000);
      } catch (err) { this.tell(err.message ?? "Das Laden hat nicht geklappt.", 9000); }
      finally { this.busy = false; }
    }
    showFloors() {
      const list = this.doc.floors.map((f, i) => this.el("div", { className: "top3" }, this.btn("Zeigen", () => { this.at = i; this.view = null; this.choose(null); this.resize(); this.showFloors(); }, i === this.at ? "go" : ""), this.el("div", { className: "grow" }, this.text("Name der Etage", () => f.name, (v) => (f.name = v))),
        this.doc.floors.length > 1 ? (() => { let sure = false; const b = this.btn("", () => { if (!sure) { sure = true; return this.tell(`Noch einmal tippen löscht „${f.name}“ mit allem darin.`, 4000); } this.doc.floors.splice(i, 1); this.at = 0; this.view = null; this.done(); this.showFloors(); }, "sq bad", "mdi:delete"); b.setAttribute("aria-label", `${f.name} löschen`); return b; })() : null));
      this.fill(this.head("Etagen"), ...list, this.btn("Etage hinzufügen", () => { this.doc.floors.push(this.emptyFloor("Neue Etage")); this.at = this.doc.floors.length - 1; this.view = null; this.done(); this.showFloors(); }, "", "mdi:plus"));
    }
    showMore() {
      this.fill(this.head("Mehr"), this.el("h4", {}, "Stil der 3D-Ansicht"), this.el("div", { className: "wrap" }, ...Object.entries(STYLE_NAMES).map(([k, t]) => { const b = this.btn(t, () => { this.doc.stil = k; this.done(); this.showMore(); this.tell("Tippe auf „In 3D ansehen“, um den Stil zu prüfen. „Speichern“ übernimmt ihn.", 6000); }); b.setAttribute("aria-pressed", String(k === (this.doc.stil ?? "neon"))); return b; })), this.el("label", { className: "ck" }, this.el("input", { type: "checkbox", checked: !!this.doc.strom, onchange: (e) => { this.doc.strom = e.target.checked; this.done(); } }), "Stromverbrauch live anzeigen"), this.el("label", { className: "ck" }, this.el("input", { type: "checkbox", checked: this.doc.darunter !== false, onchange: (e) => { if (e.target.checked) delete this.doc.darunter; else this.doc.darunter = false; this.done(); } }), "Untere Etage leicht durchscheinen lassen"), this.btn("Plandatei laden", () => this.file(".json,application/json", async (f) => {
        const d = JSON.parse(await f.text()), b = d.building ?? d.haus ?? d;
        if (!Array.isArray(b.floors)) throw new Error("Das ist keine Plandatei von Raumblick oder NeonPlan.");
        this.doc = tidyPlan(await openPlan(b)); this.at = 0; this.view = null; this.done(); this.choose(null); this.resize(); this.tell("Plan geladen. Mit „Rückgängig“ kommst du zurück.", 5000);
      }), "", "mdi:file-import"), this.btn("Plan als Datei sichern", () => this.share(), "", "mdi:file-export"),
        (() => {
          const p = this.el("p", {}, "Platz wird berechnet …"), z = (v) => (v / 1e6).toLocaleString("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
          (async () => {
            const q = await packPlan(tidyPlan(this.doc)), list = Object.values(q.modelle ?? {}), big = list.reduce((n, m) => n + (m.v === 5 ? m.n : JSON.stringify(m).length), 0), rest = JSON.stringify({ ...q, modelle: undefined }).length; let apart = false;
            try { await getData(this.card._hass, INDEX); apart = this.card._hass.user?.is_admin !== false; } catch { /* älteres Home Assistant */ }
            p.textContent = apart ? `Der Plan selbst braucht ${z(rest)} MB von ${z(ROOM)} MB. Dazu kommen ${list.length} ${list.length === 1 ? "Modell" : "Modelle"} mit zusammen ${z(big)} MB, die Home Assistant getrennt speichert.` : `Der Plan braucht ${z(rest + big)} MB von ${z(ROOM)} MB. Wird es eng, rechnet Raumblick die Bilder der Modelle kleiner.`;
          })();
          return p;
        })(),
        this.el("p", {}, "Der gespeicherte Plan liegt in diesem Dashboard. Wer das Dashboard öffnen darf, kann ihn auch lesen."));
    }
    file(accept, use) {
      const i = this.el("input", { type: "file", accept, hidden: true });
      i.onchange = async () => { const f = i.files[0]; i.remove(); if (!f) return; try { await use(f); } catch (err) { this.tell(err instanceof SyntaxError ? "Die Datei konnte nicht gelesen werden." : err.message, 7000); } };
      this.dlg.append(i); i.click();
    }
    async share() {
      const all = await openStored(this.card._hass, tidyPlan(this.doc)); if (all.missing) return this.tell("Ein Teil der Modelle ist gerade nicht erreichbar. Versuche es gleich noch einmal.", 5000);
      const text = JSON.stringify({ format: "raumblick", version: 1, building: await packPlan(all.plan) }), f = new File([text], "raumblick-plan.json", { type: "application/json" });
      try { if (navigator.canShare?.({ files: [f] })) return await navigator.share({ files: [f] }); } catch (err) { if (err.name === "AbortError") return; }
      const a = this.el("a", { href: URL.createObjectURL(f), download: f.name }); this.dlg.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    }

    /* ---- Foto ---- */

    takePhoto(it, side) {
      this.file("image/*", async (f) => {
        const url = URL.createObjectURL(f), img = new Image();
        try { img.src = url; await img.decode(); } catch { throw new Error("Dieses Bild kann der Browser nicht öffnen. Nimm ein JPG oder PNG."); } finally { URL.revokeObjectURL(url); }
        const k = Math.min(1, 1400 / Math.max(img.naturalWidth, img.naturalHeight)), src = document.createElement("canvas");
        src.width = Math.round(img.naturalWidth * k); src.height = Math.round(img.naturalHeight * k);
        src.getContext("2d", { willReadFrequently: true }).drawImage(img, 0, 0, src.width, src.height);
        const m = 0.1; this.photo = { src, it, side, c: [[m, m], [1 - m, m], [1 - m, 1 - m], [m, 1 - m]].map(([x, y]) => [x * src.width, y * src.height]) };
        const back = () => { this.photo = null; this.tell(""); this.form(); this.draw(); };
        this.tell(`Ziehe die vier Punkte auf die Ecken der ${side === "vorn" ? "Vorderseite" : "Oberseite"}.`);
        this.fill(this.el("h3", {}, `Foto für ${nameOf(it)}`), this.el("div", { className: "wrap" }, this.btn("Übernehmen", () => {
          const r = straighten(src, this.photo.c, side === "vorn" ? it.w / it.h : it.w / it.d);
          it.foto = { ...(it.foto ?? {}), [side]: r.url, ...(side === "vorn" || !it.foto?.farbe ? { farbe: r.color } : {}) };
          back(); this.done(); this.tell("Foto liegt auf dem Möbel. Schau es dir in 3D an.", 5000);
        }, "go"), this.btn("Abbrechen", back)));
        this.draw();
      });
    }
    photoBox() { const { src } = this.photo, k = Math.min((this.W - 40) / src.width, (this.H - 70) / src.height); return { k, x: (this.W - src.width * k) / 2, y: 50 + (this.H - 60 - src.height * k) / 2 }; }

    /* ---- LiDAR-Scan ---- */

    showScan() {
      this.fill(this.head("Möbel aus einem LiDAR-Scan"), this.el("p", {}, "Der Scan selbst läuft in einer App auf einem iPhone Pro oder iPad Pro, die Apples RoomPlan nutzt. Scanne einen Raum, exportiere ihn als JSON und lade die Datei hier."), this.btn("Scan laden (JSON)", () => this.file(".json,application/json,text/plain", async (f) => { this.scan = { ...readScan(JSON.parse(await f.text())), k: 0, dx: 0, dz: 0 }; this.scanStart(); }), "go", "mdi:cube-scan"));
    }
    scanStart() {
      const s = this.scan, size = (pts) => { const x = pts.map((p) => p[0]), z = pts.map((p) => p[1]); return [Math.max(...x) - Math.min(...x), Math.max(...z) - Math.min(...z)]; };
      const [w, d] = size(s.walls.flatMap((q) => [q.a, q.b]).map((p) => this.spin(p, -s.turn)));
      const fit = (r) => { const [a, b] = size(r.points); return Math.min(Math.abs(a - w) + Math.abs(b - d), Math.abs(a - d) + Math.abs(b - w)); };
      const best = [...this.floor.rooms].sort((a, b) => fit(a) - fit(b))[0];
      s.room = best && fit(best) < 1.6 ? best.id : "";
      this.scanTurn(); this.scanForm();
    }
    spin([x, z], a) { const c = Math.cos(a), n = Math.sin(a); return [x * c - z * n, x * n + z * c]; }
    /** Beste der vier Lagen: Maße und Türen müssen zum Raum passen. */
    scanTurn() {
      const s = this.scan, r = this.floor.rooms.find((x) => x.id === s.room);
      if (!r) return;
      const holes = this.floor.openings.filter((o) => o.room_id === r.id || this.edges(r).some((e) => { const p = this.holeAt(o); return p && this.off(e, p).d < 0.25; })).map((o) => this.holeAt(o)).filter(Boolean);
      let best = 1e9, k0 = 0;
      for (let k = 0; k < 4; k++) {
        s.k = k;
        const p = this.scanPlace(), xs = p.walls.flatMap((w) => [w.a[0], w.b[0]]), zs = p.walls.flatMap((w) => [w.a[1], w.b[1]]), rx = r.points.map((q) => q[0]), rz = r.points.map((q) => q[1]);
        let cost = 3 * (Math.abs(Math.max(...xs) - Math.max(...rx)) + Math.abs(Math.max(...zs) - Math.max(...rz)));
        for (const h of p.holes) cost += Math.min(2, ...holes.map((q) => Math.hypot(q[0] - h.x, q[1] - h.z)));
        if (cost < best) { best = cost; k0 = k; }
      }
      s.k = k0;
    }
    /** Der Scan, gedreht und in den gewählten Raum (oder in die Bildmitte) gelegt. */
    scanPlace() {
      const s = this.scan, a = -s.turn + (s.k * Math.PI) / 2, r = this.floor.rooms.find((x) => x.id === s.room), pts = s.walls.flatMap((w) => [w.a, w.b]).map((p) => this.spin(p, a));
      const mid = (l, i) => (Math.min(...l.map((p) => p[i])) + Math.max(...l.map((p) => p[i]))) / 2, to = r ? [mid(r.points, 0), mid(r.points, 1)] : (s.spot ??= this.centre()), d = [to[0] - mid(pts, 0) + s.dx, to[1] - mid(pts, 1) + s.dz];
      const put = (p) => { const q = this.spin(p, a); return [cm(q[0] + d[0]), cm(q[1] + d[1])]; };
      return { walls: s.walls.map((w) => ({ a: put(w.a), b: put(w.b) })), holes: s.holes.map((h) => { const [x, z] = put([h.x, h.z]); return { ...h, x, z }; }), things: s.things.map((t) => { const [x, z] = put([t.x, t.z]); return { ...t, x, z, rot: t.rot + a }; }) };
    }
    scanForm() {
      const s = this.scan, name = (t) => KIND[t.type]?.[0] ?? "Möbel";
      const room = this.el("select", { onchange: (e) => { s.room = e.target.value; s.dx = s.dz = 0; this.scanTurn(); this.draw(); } }, this.el("option", { value: "" }, "als neuen Raum anlegen"), ...this.floor.rooms.map((r) => this.el("option", { value: r.id }, r.name || "Raum")));
      room.value = s.room;
      this.tell("Ziehe den Scan zurecht, falls er nicht genau sitzt.", 5000);
      this.fill(this.el("h3", {}, `${s.things.length} Möbel erkannt`), this.el("label", { className: "f" }, "Gehört zu diesem Raum", room),
        this.el("div", {}, ...s.things.map((t) => this.el("label", { className: "ck" }, this.el("input", { type: "checkbox", checked: t.use, onchange: (e) => { t.use = e.target.checked; this.draw(); } }), `${name(t)}, ${Math.round(t.w * 100)} × ${Math.round(t.d * 100)} × ${Math.round(t.h * 100)} cm`))),
        this.el("div", { className: "wrap" }, this.btn("Übernehmen", () => this.scanTake(), "go"), this.btn("90° drehen", () => { s.k = (s.k + 1) % 4; this.draw(); }, "", "mdi:rotate-right"), this.btn("Abbrechen", () => this.choose(null))));
      this.draw();
    }
    scanTake() {
      const s = this.scan, p = this.scanPlace(), f = this.floor;
      if (!s.room) {
        const xs = p.walls.flatMap((w) => [w.a[0], w.b[0]]), zs = p.walls.flatMap((w) => [w.a[1], w.b[1]]), [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)].map(cm);
        const r = { id: uid(), name: "Neuer Raum", points: [[x0, z0], [x1, z0], [x1, z1], [x0, z1]], floor_material: "wood" };
        f.rooms.push(r);
        for (const h of p.holes) { const e = this.edges(r).map((e) => ({ e, ...this.off(e, [h.x, h.z]) })).sort((a, b) => a.d - b.d)[0]; if (e.d < 0.6) f.openings.push({ id: uid(), room_id: r.id, edge: e.e.i, offset: cm(e.t), width: cm(h.width), type: h.type, sill: cm(h.sill), height: cm(h.height) }); }
      }
      const n = p.things.filter((t) => t.use);
      for (const t of n) f.furniture.push({ id: uid(), type: t.type, x: t.x, z: t.z, w: cm(t.w), d: cm(t.d), h: cm(t.h), rotation: Math.round(((((t.rot * 180) / Math.PI) % 360) + 360) % 360), ...(t.y > 0.12 ? { mount_y: cm(t.y) } : {}) });
      this.done(); this.choose(null);
      this.tell(`${n.length} Möbel übernommen. Steht eines verkehrt herum, tippe es an und drehe es.`, 7000);
    }

    /* ---- Geometrie ---- */

    edges(r) { return r.points.map((a, i) => { const b = r.points[(i + 1) % r.points.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1e-6; return { r, i, a, b, len, u: [(b[0] - a[0]) / len, (b[1] - a[1]) / len] }; }); }
    off(e, p) { const x = p[0] - e.a[0], z = p[1] - e.a[1], t = clamp(x * e.u[0] + z * e.u[1], 0, e.len); return { t, d: Math.hypot(x - e.u[0] * t, z - e.u[1] * t) }; }
    nearWall(p, rooms = this.floor.rooms) { return rooms.flatMap((r) => this.edges(r)).map((e) => ({ e, ...this.off(e, p) })).sort((a, b) => a.d - b.d)[0]; }
    holeAt(o) { const r = this.floor.rooms.find((x) => x.id === o.room_id), e = r && this.edges(r)[o.edge]; return e && [e.a[0] + e.u[0] * o.offset, e.a[1] + e.u[1] * o.offset]; }
    /** Ändert Räume und hängt Türen und Fenster danach wieder an ihre Stelle. */
    reshape(change) {
      const was = this.floor.openings.map((o) => [o, this.holeAt(o)]);
      change();
      for (const [o, p] of was) { const r = this.floor.rooms.find((x) => x.id === o.room_id); if (!r || !p) continue; const n = this.nearWall(p, [r]); o.edge = n.e.i; o.offset = mm(n.t); }
    }
    /** Neue Umrisse eines Raums: Farben, offene Wände und Höhen kommen von der alten Wand an derselben Stelle. */
    carry(room, points, old, open = () => false) {
      (this.carried ??= new Set()).add(room.id);
      const src = old.flatMap((r) => this.edges(r).map((e) => ({ ...e, h: r.wall_heights?.[e.i] ?? null, paint: r.anstrich?.[e.i] }))), heights = [], coat = {};
      room.points = points;
      for (const e of this.edges(room)) {
        const mid = [(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2], s = e.len > 0.01 && src.filter((q) => q.len > 0.01 && Math.abs(q.u[0] * e.u[1] - q.u[1] * e.u[0]) < 0.02 && this.off(q, mid).d < 0.03).sort((a, b) => a.len - b.len)[0];
        heights.push(open(e) ? 0 : s ? s.h : null);
        if (!s?.paint || open(e)) continue;
        const dir = s.u[0] * e.u[0] + s.u[1] * e.u[1] > 0, o = (e.a[0] - s.a[0]) * s.u[0] + (e.a[1] - s.a[1]) * s.u[1], out = {};
        for (const [side, list] of Object.entries(s.paint)) { const l = copy(list).map((q) => { if (!q.x) return q; const x = (dir ? [q.x[0] - o, q.x[1] - o] : [o - q.x[1], o - q.x[0]]).map((v) => cm(clamp(v, 0, e.len))); return x[1] - x[0] < 0.03 ? null : { ...q, x }; }).filter(Boolean); if (l.length) out[side] = l; }
        if (Object.keys(out).length) coat[e.i] = out;
      }
      if (heights.some((h) => h !== null)) room.wall_heights = heights; else delete room.wall_heights;
      if (Object.keys(coat).length) room.anstrich = coat; else delete room.anstrich;
    }
    /** Teilt einen Raum an der gezogenen Linie; die Grenze bleibt offen, es entsteht keine Wand. */
    split(it, a, b) {
      const ax = Math.abs(b[0] - a[0]) > Math.abs(b[1] - a[1]) ? 1 : 0, al = 1 - ax, c = this.snapFree((a[ax] + b[ax]) / 2, ax, []), s0 = (a[al] + b[al]) / 2, P = it.points; let best = null;
      for (const low of [(v) => v < c, (v) => v <= c]) {
        const cut = P.map((p, i) => [p, P[(i + 1) % P.length], i]).filter(([p, q]) => low(p[ax]) !== low(q[ax])).map(([p, q, i]) => { const t = clamp((c - p[ax]) / (q[ax] - p[ax]), 0, 1), o = []; o[ax] = mm(c); o[al] = mm(p[al] + (q[al] - p[al]) * t); return { i, o }; }).sort((p, q) => p.o[al] - q.o[al]);
        for (let i = 0; i + 1 < cut.length; i += 2) { const len = cut[i + 1].o[al] - cut[i].o[al]; if (s0 > cut[i].o[al] - 0.02 && s0 < cut[i + 1].o[al] + 0.02 && len > 0.2 && (!best || len < best.len)) best = { len, l: [cut[i], cut[i + 1]].sort((p, q) => p.i - q.i) }; }
      }
      if (!best) return null;
      const [A, B] = best.l, tidy = (l) => l.filter((p, i) => { const q = l[(i + 1) % l.length]; return Math.hypot(p[0] - q[0], p[1] - q[1]) > 0.02; }).map((p) => [...p]), one = tidy([A.o, ...P.slice(A.i + 1, B.i + 1), B.o]), two = tidy([B.o, ...P.slice(B.i + 1), ...P.slice(0, A.i + 1), A.o]);
      const size = (l) => Math.abs(l.reduce((q, [x, z], i) => { const [u, w] = l[(i + 1) % l.length]; return q + x * w - u * z; }, 0)) / 2;
      if (one.length < 3 || two.length < 3 || Math.min(size(one), size(two)) < 0.3) return null;
      const [big, small] = size(one) >= size(two) ? [one, two] : [two, one], old = copy(it), line = (e) => Math.abs(e.a[ax] - c) < 0.02 && Math.abs(e.b[ax] - c) < 0.02 && Math.min(e.a[al], e.b[al]) > Math.min(A.o[al], B.o[al]) - 0.02 && Math.max(e.a[al], e.b[al]) < Math.max(A.o[al], B.o[al]) + 0.02;
      const neu = { ...copy(pick(it, ["floor_material", "boden", "wand", "ohne", "hidden"])), id: uid(), name: "Neuer Bereich" }, holes = this.floor.openings.filter((o) => o.room_id === it.id).map((o) => [o, this.holeAt(o)]);
      this.carry(it, big, [old], line); this.carry(neu, small, [old], line);
      if (it.schild && !inside(it.schild, big)) delete it.schild;
      this.floor.rooms.push(neu); this.rehang(holes, [it, neu]); return neu;
    }
    /** Verbindet zwei Räume, die sich eine Grenze teilen. */
    merge(it, other) {
      const area = (r) => r.points.reduce((q, [x, z], i) => { const [u, w] = r.points[(i + 1) % r.points.length]; return q + x * w - u * z; }, 0), near = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.035, turned = area(it) > 0 !== area(other) > 0, flip = turned ? { ...other, points: [...other.points].reverse() } : other;
      const sides = (r, q) => this.edges(r).flatMap((e) => { const on = q.points.map((p) => ({ p, ...this.off(e, p) })).filter((v) => v.d < 0.035 && v.t > 0.035 && v.t < e.len - 0.035).sort((a, b) => a.t - b.t).map((v) => v.p), l = [e.a, ...on, e.b]; return l.slice(1).map((p, i) => [l[i], p]).filter(([a, b]) => !near(a, b)); });
      let one = sides(it, flip), two = sides(flip, it); const all = one.length, gone = [];
      one = one.filter((e) => { const i = two.findIndex((q) => near(q[0], e[1]) && near(q[1], e[0])); if (i < 0) return true; two.splice(i, 1); gone.push(e); return false; });
      if (one.length === all) return false;
      const rest = [...one, ...two], pts = [rest[0][0]]; let now = rest.shift();
      while (rest.length) { const i = rest.findIndex((e) => near(e[0], now[1])); if (i < 0) return false; pts.push(now[1]); [now] = rest.splice(i, 1); }
      if (!near(now[1], pts[0])) return false;
      const old = [copy(it), copy(other)], holes = this.floor.openings.filter((o) => o.room_id === it.id || o.room_id === other.id).map((o) => [o, this.holeAt(o)]), look = (e) => JSON.stringify([old.flatMap((r) => this.edges(r).filter((q) => Math.abs(q.u[0] * e.u[1] - q.u[1] * e.u[0]) < 0.02 && this.off(q, [(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2]).d < 0.03).slice(0, 1).map((q) => [r.wall_heights?.[q.i] ?? null, r.anstrich?.[q.i] ?? null]))]);
      // Punkte mitten in einer geraden, gleich aussehenden Wand fallen weg
      const E = this.edges({ points: pts }), keep = pts.filter((_, i) => { const a = E[(i + E.length - 1) % E.length], b = E[i]; return Math.abs(a.u[0] * b.u[1] - a.u[1] * b.u[0]) > 0.01 || look(a) !== look(b); }).map((p) => [...p]);
      const lost = holes.filter(([, p]) => p && gone.some(([a, b]) => { const len = Math.hypot(b[0] - a[0], b[1] - a[1]); return this.off({ a, len, u: [(b[0] - a[0]) / len, (b[1] - a[1]) / len] }, p).d < 0.05; })).map(([o]) => o);
      this.carry(it, keep, old);
      for (const k of ["ohne", "hidden", "panel"]) if (other[k]?.length) it[k] = [...new Set([...(it[k] ?? []), ...other[k]])];
      if (turned) for (const [o] of holes) if (o.room_id === other.id) o.hinge = o.hinge === "right" ? "left" : "right";
      this.floor.rooms = this.floor.rooms.filter((r) => r !== other); this.floor.openings = this.floor.openings.filter((o) => !lost.includes(o));
      this.rehang(holes.filter(([o]) => !lost.includes(o)), [it]); return true;
    }
    /** Entfernt Punkte, die nach dem Ziehen aufeinander liegen. */
    neat() { for (const r of this.floor.rooms) { const l = r.points.filter((p, i) => { const q = r.points[(i + 1) % r.points.length]; return Math.hypot(p[0] - q[0], p[1] - q[1]) > 0.02; }); if (l.length === r.points.length || l.length < 3) continue; const holes = this.floor.openings.filter((o) => o.room_id === r.id).map((o) => [o, this.holeAt(o)]); this.carry(r, l, [copy(r)]); this.rehang(holes, [r]); } }
    /** Hängt Türen und Fenster an die nächste Wand der genannten Räume. */
    rehang(holes, rooms) { for (const [o, p] of holes) { if (!p) continue; const n = this.nearWall(p, rooms); o.room_id = n.e.r.id; o.edge = n.e.i; o.offset = mm(n.t); } }
    /** Nachbarn, die nur zum Teil an dieser Wand liegen, bekommen beim Verschieben eine Stufe, statt sich zu überlappen. */
    steps(it, edge, skip) {
      const jobs = [];
      for (const r of this.floor.rooms) if (r !== it) for (const e of this.edges(r)) {
        if (skip.has(r.points[e.i]) || Math.abs(e.u[0] * edge.u[1] - e.u[1] * edge.u[0]) > 0.02 || Math.abs((edge.a[0] - e.a[0]) * e.u[1] - (edge.a[1] - e.a[1]) * e.u[0]) > 0.03) continue;
        const [t0, t1] = [edge.a, edge.b].map((p) => (p[0] - e.a[0]) * e.u[0] + (p[1] - e.a[1]) * e.u[1]).sort((a, b) => a - b), lo = Math.max(0, t0), hi = Math.min(e.len, t1);
        if (hi - lo > 0.05) jobs.push({ r, offen: r.wall_heights?.[e.i] === 0, i: e.i, lo, hi, len: e.len, at: (t) => [mm(e.a[0] + e.u[0] * t), mm(e.a[1] + e.u[1] * t)] });
      }
      const out = [];
      for (const j of jobs.sort((a, b) => b.i - a.i)) {
        const { r, i } = j, old = copy(r), holes = this.floor.openings.filter((o) => o.room_id === r.id).map((o) => [o, this.holeAt(o)]), n = r.points.length, a = r.points[i], b = r.points[(i + 1) % n], move = [], side = [], add = [];
        if (j.lo < 0.05) move.push(a); else { const f = j.at(j.lo), m = [...f]; add.push(f, m); move.push(m); side.push(f); }
        if (j.hi > j.len - 0.05) move.push(b); else { const m = j.at(j.hi), f = [...m]; add.push(m, f); move.push(m); side.push(m); }
        const pts = [...r.points]; pts.splice(i + 1, 0, ...add);
        this.carry(r, pts, [old]); this.rehang(holes, [r]); out.push({ r, move, side, offen: j.offen });
      }
      return out;
    }
    snap(v, axis, skip) {
      let best = Math.round(v * 20) / 20, d = 10 / this.view.s;
      for (const r of this.floor.rooms) if (r !== skip) for (const p of r.points) if (Math.abs(p[axis] - v) < d) { d = Math.abs(p[axis] - v); best = p[axis]; }
      return best;
    }
    /** Möbel rasten an den Wänden ihres Raums ein. */
    dock(m, x, z) {
      x = Math.round(x * 20) / 20; z = Math.round(z * 20) / 20;
      const q = (((m.rotation ?? 0) % 180) + 180) % 180, r = this.floor.rooms.find((o) => inside([x, z], o.points));
      if (!r || (q !== 0 && q !== 90)) return [x, z];
      const hw = (q ? m.d : m.w) / 2, hd = (q ? m.w : m.d) / 2, pos = [x, z], half = [hw, hd];
      for (const e of this.edges(r)) {
        const ax = Math.abs(e.u[0]) > 0.99 ? 1 : Math.abs(e.u[1]) > 0.99 ? 0 : -1;
        if (ax < 0 || this.off(e, pos).d > half[ax] + 0.3) continue;
        const line = e.a[ax], s = Math.sign(pos[ax] - line) || 1, want = line + s * (half[ax] + 0.08);
        if (Math.abs(pos[ax] - want) < 0.12) pos[ax] = cm(want);
      }
      return pos;
    }

    /* ---- Zeichnen ---- */

    resize() {
      const w = this.cv.clientWidth, h = this.cv.clientHeight, k = Math.min(devicePixelRatio || 1, 2);
      if (!w || !h) return;
      const dx = this.W ? (w - this.W) / 2 : 0, dy = this.H ? (h - this.H) / 2 : 0;
      this.W = w; this.H = h; this.k = k; this.cv.width = Math.round(w * k); this.cv.height = Math.round(h * k);
      if (!this.view) {
        const pts = this.floor.rooms.flatMap((r) => r.points), x = pts.map((p) => p[0]), z = pts.map((p) => p[1]);
        const b = pts.length ? [Math.min(...x), Math.min(...z), Math.max(...x), Math.max(...z)] : [0, 0, 8, 8], s = Math.min((w - 40) / (b[2] - b[0]), (h - 60) / (b[3] - b[1]));
        this.view = { s, x: w / 2 - ((b[0] + b[2]) / 2) * s, y: h / 2 - ((b[1] + b[3]) / 2) * s };
      } else {
        this.view.x += dx; this.view.y += dy;
        const it = this.item(), p = it && (it.x !== undefined ? [it.x, it.z] : this.sel.kind === "hole" ? this.holeAt(it) : null);
        if (p) { const [sx, sy] = this.px(p); this.view.x += clamp(sx, 50, w - 50) - sx; this.view.y += clamp(sy, 60, h - 50) - sy; }
      }
      this.draw();
    }
    px(p) { return [this.view.x + p[0] * this.view.s, this.view.y + p[1] * this.view.s]; }
    world(x, y) { return [(x - this.view.x) / this.view.s, (y - this.view.y) / this.view.s]; }

    draw() {
      const { g, view } = this;
      if (!view || !this.W) return;
      g.setTransform(this.k, 0, 0, this.k, 0, 0); g.clearRect(0, 0, this.W, this.H);
      if (this.photo) return this.drawPhoto();
      const path = (pts) => { g.beginPath(); pts.forEach((p, i) => { const q = this.px(p); i ? g.lineTo(...q) : g.moveTo(...q); }); };
      g.lineWidth = 1; g.strokeStyle = "#16222d"; g.beginPath();
      const [x0, z0] = this.world(0, 0).map(Math.floor), [x1, z1] = this.world(this.W, this.H);
      for (let x = x0; x <= x1; x++) { const [a] = this.px([x, 0]); g.moveTo(a, 0); g.lineTo(a, this.H); }
      for (let z = z0; z <= z1; z++) { const [, a] = this.px([0, z]); g.moveTo(0, a); g.lineTo(this.W, a); }
      g.stroke();
      const f = this.floor, it = this.item();
      for (const r of [...f.outdoor.map((o) => ({ ...o, out: true })), ...f.rooms]) { path(r.points); g.closePath(); g.fillStyle = r.out ? "#13211c" : r === it ? "#2b4560" : "#1b2b3a"; g.fill(); }
      if (this.outside && this.doc.umgebung) { const u = this.doc.umgebung, to = mapper(u); u.buildings.forEach((b, i) => { path(b.p.map(to)); g.closePath(); g.lineWidth = i === u.own ? 2.5 : 1; g.setLineDash(i === u.own ? [7, 5] : []); g.strokeStyle = i === u.own ? "#ffc871" : "#4d6376"; g.stroke(); }); g.setLineDash([]); }
      const wall = clamp(view.s * 0.12, 2, 12);
      // Offen ist eine Wand auch, wenn nur der Nachbarraum sie geöffnet hat; so zeigt der Plan dasselbe wie 3D
      const kanten = f.rooms.flatMap((r) => this.edges(r)), ecken = f.rooms.flatMap((r) => r.points);
      for (const e of kanten) {
        const cut = [0, ...ecken.map((c) => this.off(e, c)).filter((v) => v.d < 0.1 && v.t > 0.05 && v.t < e.len - 0.05).map((v) => v.t).sort((a, b) => a - b), e.len];
        for (let i = 0; i + 1 < cut.length; i++) {
          if (cut[i + 1] - cut[i] < 0.02) continue;
          const at = (t) => [e.a[0] + e.u[0] * t, e.a[1] + e.u[1] * t], mid = at((cut[i] + cut[i + 1]) / 2), auf = kanten.some((q) => q.r.wall_heights?.[q.i] === 0 && Math.abs(q.u[0] * e.u[1] - q.u[1] * e.u[0]) < 0.1 && this.off(q, mid).d < 0.1);
          path([at(cut[i]), at(cut[i + 1])]); g.setLineDash(auf ? [6, 6] : []); g.lineWidth = auf ? 1.5 : wall; g.lineCap = "round"; g.strokeStyle = e.r === it ? "#8fd3ff" : "#7d93a6"; g.stroke();
        }
      }
      g.setLineDash([]);
      for (const w of f.walls) { path([w.a, w.b]); g.lineWidth = Math.max(2, view.s * (w.thickness ?? 0.1)); g.strokeStyle = w === it ? "#8fd3ff" : "#64798b"; g.stroke(); }
      for (const o of f.openings) {
        const r = f.rooms.find((x) => x.id === o.room_id), e = r && this.edges(r)[o.edge], c = this.holeAt(o);
        if (!c) continue;
        const h = o.width / 2, a = [c[0] - e.u[0] * h, c[1] - e.u[1] * h], b = [c[0] + e.u[0] * h, c[1] + e.u[1] * h];
        path([a, b]); g.lineCap = "butt"; g.lineWidth = wall + 3; g.strokeStyle = o === it ? "#ffc871" : "#0b121b"; g.stroke();
        path([a, b]); g.lineWidth = Math.max(2, wall * 0.45); g.strokeStyle = o.type === "window" ? "#6fd6ea" : "#c89a6a"; g.stroke();
        if ((o.contact && o.contact !== "-") || (o.cover && o.cover !== "-")) { g.beginPath(); g.arc(...this.px(c), 5, 0, 7); g.fillStyle = "#4fd08a"; g.fill(); }
      }
      const order = [...f.furniture].sort((a, b) => isLamp(a) - isLamp(b) || (a.mount_y ?? 0) - (b.mount_y ?? 0));
      for (const m of order) this.drawThing(m, m === it);
      // Automatisch gesetzte Lampen: gestrichelter Ring
      for (const q of this.ghosts()) { const [x, y] = this.px([q.x, q.z]), on = this.sel?.kind === "auto" && this.sel.id === q.id; g.beginPath(); g.arc(x, y, on ? 12 : 9, 0, 7); g.fillStyle = on ? "#ffc871aa" : "#ffc87133"; g.fill(); g.lineWidth = 2; g.strokeStyle = on ? "#fff" : "#ffc871"; g.setLineDash([4, 3]); g.stroke(); g.setLineDash([]); }
      for (const p of f.placements) { const [x, y] = this.px([p.x, p.z]); g.beginPath(); g.arc(x, y, p === it ? 11 : 8, 0, 7); g.fillStyle = "#9d8cf0"; g.fill(); if (p === it) { g.lineWidth = 3; g.strokeStyle = "#fff"; g.stroke(); } }
      g.textAlign = "center"; g.textBaseline = "middle"; g.font = "600 13px Roboto,system-ui,sans-serif";
      for (const r of f.rooms) { const c = centroid(r.points), [x, y] = this.px(c), t = r.name || "Raum"; g.lineWidth = 4; g.strokeStyle = "#0b121bcc"; g.strokeText(t, x, y); g.fillStyle = "#e8eff5"; g.fillText(t, x, y); }
      if (this.sel?.kind === "room" && it) {
        g.font = "500 12px Roboto,system-ui,sans-serif";
        for (const e of this.edges(it)) {
          const m = this.px([(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2]), n = [e.u[1], -e.u[0]], s = inside([(e.a[0] + e.b[0]) / 2 + n[0] * 0.1, (e.a[1] + e.b[1]) / 2 + n[1] * 0.1], it.points) ? 1 : -1, t = `${Math.round(e.len * 100)}`;
          g.fillStyle = "#8fd3ff"; g.fillRect(m[0] - 7, m[1] - 7, 14, 14);
          if (e.len * view.s > 44) { const q = [m[0] + n[0] * s * 20, m[1] + n[1] * s * 20]; g.lineWidth = 3; g.strokeStyle = "#0b121b"; g.strokeText(t, ...q); g.fillStyle = "#c9e6fb"; g.fillText(t, ...q); }
        }
        for (const p of it.points) { const q = this.px(p); g.beginPath(); g.arc(...q, 9, 0, 7); g.fillStyle = "#fff"; g.fill(); g.lineWidth = 3; g.strokeStyle = "#2a7fb8"; g.stroke(); }
      }
      if (this.sel?.kind === "wall" && it) for (const p of [it.a, it.b]) { g.beginPath(); g.arc(...this.px(p), 9, 0, 7); g.fillStyle = "#fff"; g.fill(); }
      if (this.cut) { const [a, b] = this.cut.map((q) => this.px(q)); g.beginPath(); g.moveTo(...a); g.lineTo(...b); g.lineWidth = 4; g.strokeStyle = "#ffc871"; g.stroke(); if (this.mode === "wand") { g.font = "600 13px Roboto,system-ui,sans-serif"; g.lineWidth = 4; g.strokeStyle = "#0b121b"; const t = `${Math.round(Math.hypot(this.cut[1][0] - this.cut[0][0], this.cut[1][1] - this.cut[0][1]) * 100)} cm`, x = (a[0] + b[0]) / 2 + 26, y = (a[1] + b[1]) / 2 - 16; g.strokeText(t, x, y); g.fillStyle = "#fff"; g.fillText(t, x, y); } }
      if (this.rect) { const [a, b] = this.rect; path([a, [b[0], a[1]], b, [a[0], b[1]]]); g.closePath(); g.fillStyle = "#8fd3ff33"; g.fill(); g.lineWidth = 2; g.strokeStyle = "#8fd3ff"; g.stroke(); const q = this.px([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]); g.fillStyle = "#fff"; g.fillText(`${Math.round(Math.abs(b[0] - a[0]) * 100)} × ${Math.round(Math.abs(b[1] - a[1]) * 100)} cm`, ...q); }
      if (this.scan?.walls) {
        const p = this.scanPlace();
        g.lineWidth = 3; g.strokeStyle = "#ffc871"; for (const w of p.walls) { path([w.a, w.b]); g.stroke(); }
        for (const t of p.things) if (t.use) this.drawThing({ ...t, rotation: (t.rot * 180) / Math.PI }, true);
      }
      if (this.car) this.drawCar();
    }
    corners(m) { const a = ((m.rotation ?? 0) * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a); return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => { const u = (i * m.w) / 2, v = (j * m.d) / 2; return [m.x + u * c - v * s, m.z + u * s + v * c]; }); }
    drawThing(m, on) {
      const { g } = this, [x, y] = this.px([m.x, m.z]);
      if (isLamp(m) && m.type !== "led_strip") { g.beginPath(); g.arc(x, y, on ? 11 : 8, 0, 7); g.fillStyle = "#ffc871"; g.fill(); if (on) { g.lineWidth = 3; g.strokeStyle = "#fff"; g.stroke(); } return; }
      const c = this.corners(m).map((p) => this.px(p));
      g.beginPath(); c.forEach((p, i) => (i ? g.lineTo(...p) : g.moveTo(...p))); g.closePath();
      g.globalAlpha = on ? 0.95 : (m.mount_y ?? 0) > 1.6 || m.h > 1.9 && m.w * m.d > 2.5 ? 0.25 : 0.8;
      g.fillStyle = on ? "#c98d3c" : isLamp(m) ? "#ffc871" : m.farbe ?? m.foto?.farbe ?? "#3f5871"; g.fill();
      g.globalAlpha = 1; g.lineWidth = on ? 2.5 : 1; g.strokeStyle = on ? "#ffe2b0" : "#8aa3b8"; g.stroke();
      // Strich an der Vorderseite
      g.beginPath(); g.moveTo(...c[2]); g.lineTo(...c[3]); g.lineWidth = on ? 5 : 2.5; g.stroke();
    }
    drawPhoto() {
      const { g } = this, { src, c } = this.photo, b = this.photoBox(), p = c.map(([x, y]) => [b.x + x * b.k, b.y + y * b.k]);
      g.drawImage(src, b.x, b.y, src.width * b.k, src.height * b.k);
      g.beginPath(); p.forEach((q, i) => (i ? g.lineTo(...q) : g.moveTo(...q))); g.closePath(); g.lineWidth = 2.5; g.strokeStyle = "#ffc871"; g.stroke();
      for (const q of p) { g.beginPath(); g.arc(...q, 13, 0, 7); g.fillStyle = "#ffc871aa"; g.fill(); g.lineWidth = 3; g.strokeStyle = "#fff"; g.stroke(); }
    }

    /* ---- Finger und Maus ---- */

    hit(x, y) {
      const f = this.floor, p = this.world(x, y), r = 16 / this.view.s, near = (q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < r;
      const on = (m) => { const a = -((m.rotation ?? 0) * Math.PI) / 180, [u, v] = this.spin([p[0] - m.x, p[1] - m.z], a), pad = Math.max(0.03, 5 / this.view.s); return Math.abs(u) < m.w / 2 + pad && Math.abs(v) < m.d / 2 + pad; };
      const lamp = f.furniture.find((m) => isLamp(m) && (near([m.x, m.z]) || (m.type === "led_strip" && on(m)))), place = f.placements.find((q) => near([q.x, q.z])), hole = f.openings.map((o) => ({ o, c: this.holeAt(o) })).find(({ o, c }) => c && Math.hypot(c[0] - p[0], c[1] - p[1]) < Math.max(r, Math.min(o.width / 2, 0.45)));
      const thing = f.furniture.filter((m) => !isLamp(m) && on(m)).sort((a, b) => a.w * a.d - b.w * b.d)[0], wall = f.walls.find((w) => this.off({ a: w.a, len: Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]) || 1e-6, u: [(w.b[0] - w.a[0]) / (Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]) || 1), (w.b[1] - w.a[1]) / (Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]) || 1)] }, p).d < r * 0.6), room = f.rooms.find((q) => inside(p, q.points));
      const ghost = this.ghosts().find((q) => near([q.x, q.z]));
      return lamp ? { kind: "stuff", id: lamp.id } : ghost ? { kind: "auto", id: ghost.id } : place ? { kind: "place", id: place.id } : hole ? { kind: "hole", id: hole.o.id } : thing ? { kind: "stuff", id: thing.id } : wall ? { kind: "wall", id: wall.id } : room ? { kind: "room", id: room.id } : null;
    }

    /** Was ein Zug ab hier bewegt; null heißt: den Plan verschieben. */
    grab(x, y) {
      const p = this.world(x, y), it = this.item(), close = (q, r = 24) => { const s = this.px(q); return Math.hypot(s[0] - x, s[1] - y) < r; };
      if (this.photo) { const b = this.photoBox(), c = this.photo.c.map((q) => [b.x + q[0] * b.k, b.y + q[1] * b.k]), i = c.map((q, i) => [Math.hypot(q[0] - x, q[1] - y), i]).sort((a, b) => a[0] - b[0])[0]; return i[0] < 44 ? { soft: true, move: (mx, my) => { this.photo.c[i[1]] = [clamp((mx - b.x) / b.k, 0, this.photo.src.width), clamp((my - b.y) / b.k, 0, this.photo.src.height)]; } } : { soft: true, move: () => {} }; }
      if (this.scan?.walls) { const s = this.scan, d0 = [s.dx, s.dz]; return { soft: true, move: (mx, my) => { const q = this.world(mx, my); s.dx = d0[0] + q[0] - p[0]; s.dz = d0[1] + q[1] - p[1]; } }; }
      if (this.mode === "room") { const a = [this.snap(p[0], 0), this.snap(p[1], 1)]; return { soft: true, move: (mx, my) => { const q = this.world(mx, my); this.rect = [a, [this.snap(q[0], 0), this.snap(q[1], 1)]]; }, end: () => { const r = this.rect; this.rect = null; if (r && Math.abs(r[1][0] - r[0][0]) > 0.3 && Math.abs(r[1][1] - r[0][1]) > 0.3) this.newRoom(r); } }; }
      if (this.mode === "wand") {
        const a = [this.snap(p[0], 0), this.snap(p[1], 1)];
        return { soft: true, move: (mx, my) => {
          const q = this.world(mx, my), dx = Math.abs(q[0] - a[0]), dz = Math.abs(q[1] - a[1]), b = [this.snap(q[0], 0), this.snap(q[1], 1)];
          if (dz < dx * 0.18) b[1] = a[1]; else if (dx < dz * 0.18) b[0] = a[0]; this.cut = [a, b];
        }, end: () => {
          const l = this.cut; this.cut = null; if (!l || Math.hypot(l[1][0] - l[0][0], l[1][1] - l[0][1]) < 0.15) return this.tell("Ziehe die Linie etwas länger.", 3000);
          const w = { id: uid(), a: l[0].map(mm), b: l[1].map(mm), thickness: 0.1, height: this.floor.height ?? 2.5 }; this.floor.walls.push(w); this.done(); this.choose({ kind: "wall", id: w.id }); this.tell("Zum Ändern die Enden oder die ganze Wand ziehen.", 4000);
        } };
      }
      if (this.mode === "split" && it?.points) return { soft: true, move: (mx, my) => { const q = this.world(mx, my), ax = Math.abs(q[0] - p[0]) > Math.abs(q[1] - p[1]) ? 1 : 0, c = this.snapFree((q[ax] + p[ax]) / 2, ax, []); this.cut = [[...p], [...q]]; this.cut[0][ax] = this.cut[1][ax] = c; }, end: () => { const l = this.cut; this.cut = null; if (!l) return; const neu = this.split(it, ...l); if (!neu) return this.tell("Hier lässt sich der Raum nicht teilen. Ziehe die Linie ganz durch den Raum.", 4000); this.done(); this.choose({ kind: "room", id: neu.id }); this.tell("Geteilt. Gib dem neuen Bereich einen Namen oder verbinde ihn mit einem Nachbarn.", 6000); } };
      if (this.car) {
        const c = this.carSpot(), put = (v) => { (this.doc.live ??= {}).autoplatz = { x: cm(c.x), z: cm(c.z), rot: Math.round(c.rot), ...v }; }, end = () => { this.done(); this.carForm(); };
        // Drehen: rastet bei geraden Winkeln ein, sonst in 1-Grad-Schritten
        if (close(this.carGrip(), 34)) return { move: (mx, my) => { const q = this.world(mx, my); let r = (Math.atan2(-(q[0] - c.x), q[1] - c.z) * 180) / Math.PI; const near = Math.round(r / 45) * 45; if (Math.abs(r - near) < 4) r = near; put({ rot: Math.round((r + 360) % 360) }); }, end };
        const a = (c.rot * Math.PI) / 180, dx = p[0] - c.x, dz = p[1] - c.z; if (Math.abs(dx * Math.cos(a) + dz * Math.sin(a)) > 1.1 || Math.abs(-dx * Math.sin(a) + dz * Math.cos(a)) > 2.5) return null;
        return { move: (mx, my) => { const q = this.world(mx, my); put({ x: cm(c.x + q[0] - p[0]), z: cm(c.z + q[1] - p[1]) }); }, end };
      }
      if (this.sel?.kind === "auto" && !this.mode) {
        const q = this.ghosts().find((g) => g.id === this.sel.id);
        if (!q || !close([q.x, q.z])) return null;
        let m = null;
        return { move: (mx, my) => { m ??= this.adopt(q); const w = this.world(mx, my); m.x = Math.round((w[0] + q.x - p[0]) * 20) / 20; m.z = Math.round((w[1] + q.z - p[1]) * 20) / 20; } };
      }
      if (!it || this.mode) return null;
      const far = [it.x - p[0], it.z - p[1]];
      if (this.sel.kind === "stuff" || this.sel.kind === "place") {
        const h = this.hit(x, y);
        if (h?.id !== it.id && !close([it.x, it.z])) return null;
        return { move: (mx, my) => { const q = this.world(mx, my), x2 = q[0] + far[0], z2 = q[1] + far[1]; [it.x, it.z] = this.sel.kind === "stuff" && !isLamp(it) ? this.dock(it, x2, z2) : [Math.round(x2 * 20) / 20, Math.round(z2 * 20) / 20]; } };
      }
      if (this.sel.kind === "hole") { if (!close(this.holeAt(it), 34)) return null; const r = this.floor.rooms.find((q) => q.id === it.room_id); return { move: (mx, my) => { const n = this.nearWall(this.world(mx, my), [r]); it.edge = n.e.i; it.offset = cm(clamp(n.t, Math.min(it.width / 2, n.e.len / 2), Math.max(n.e.len - it.width / 2, n.e.len / 2))); } }; }
      if (this.sel.kind === "wall") {
        const end = [it.a, it.b].find((q) => close(q));
        if (end) return { move: (mx, my) => { const q = this.world(mx, my); end[0] = this.snap(q[0], 0); end[1] = this.snap(q[1], 1); } };
        if (this.hit(x, y)?.id !== it.id) return null;
        const a = [...it.a], b = [...it.b];
        return { move: (mx, my) => { const q = this.world(mx, my), dx = Math.round((q[0] - p[0]) * 20) / 20, dz = Math.round((q[1] - p[1]) * 20) / 20; it.a = [cm(a[0] + dx), cm(a[1] + dz)]; it.b = [cm(b[0] + dx), cm(b[1] + dz)]; } };
      }
      // Raum: Ecke, Wandmitte oder alles
      const all = () => this.floor.rooms.flatMap((r) => r.points), corner = it.points.find((q) => close(q));
      if (corner) { const c0 = [...corner], same = all().filter((q) => Math.hypot(q[0] - c0[0], q[1] - c0[1]) < 0.03); return { move: (mx, my) => { const q = this.world(mx, my); this.reshape(() => same.forEach((s) => { s[0] = this.snapFree(q[0], 0, same); s[1] = this.snapFree(q[1], 1, same); })); } }; }
      const edge = this.edges(it).find((e) => close([(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2]));
      if (edge) {
        const n = [-edge.u[1], edge.u[0]], on = new Set([it.points[edge.i], it.points[(edge.i + 1) % it.points.length]]);
        // Nachbarwände gehen mit, wenn sie überwiegend auf dieser Wand liegen; sonst würden Räume schief
        for (const r of this.floor.rooms) if (r !== it) for (const e of this.edges(r)) {
          const t = [e.a, e.b].map((q) => (q[0] - edge.a[0]) * edge.u[0] + (q[1] - edge.a[1]) * edge.u[1]), d = [e.a, e.b].map((q) => Math.abs((q[0] - edge.a[0]) * n[0] + (q[1] - edge.a[1]) * n[1]));
          if (Math.max(...d) < 0.03 && Math.min(edge.len, Math.max(...t)) - Math.max(0, Math.min(...t)) > e.len * 0.5) { on.add(r.points[e.i]); on.add(r.points[(e.i + 1) % r.points.length]); }
        }
        let stage = null; const innen = inside([(edge.a[0] + edge.b[0]) / 2 + n[0] * 0.05, (edge.a[1] + edge.b[1]) / 2 + n[1] * 0.05], it.points);
        const pts = [...on].map((q) => [q, [...q]]), ax = Math.abs(n[0]) > 0.99 ? 0 : Math.abs(n[1]) > 0.99 ? 1 : -1;
        return { move: (mx, my) => { const q = this.world(mx, my); let d = (q[0] - p[0]) * n[0] + (q[1] - p[1]) * n[1]; if (ax >= 0) { const v = pts[0][1][ax] + n[ax] * d; d = (this.snapFree(v, ax, pts.map((t) => t[0])) - pts[0][1][ax]) * n[ax]; } if (!stage) { stage = this.steps(it, edge, on); for (const j of stage) for (const q of j.move) if (!pts.some(([t]) => t === q)) pts.push([q, [...q]]); }
          this.reshape(() => pts.forEach(([t, o]) => { t[0] = mm(o[0] + n[0] * d); t[1] = mm(o[1] + n[1] * d); }));
          // Wächst ein offener Bereich in den Nachbarn hinein, bleibt auch die neue Seite offen
          const free = it.wall_heights?.[edge.i] === 0, away = innen ? d < 0 : d > 0;
          for (const j of stage) if (j.side.length) { const hs = (j.r.wall_heights ??= []); while (hs.length < j.r.points.length) hs.push(null); for (const q of j.side) { const i = j.r.points.indexOf(q), e = this.edges(j.r)[(i) % j.r.points.length]; if (i >= 0 && e) hs[i] = away && (free || j.offen) ? 0 : null; } } } };
      }
      if (!close(centroid(it.points), 34)) return null;
      const start = it.points.map((q) => [...q]), stuff = [...this.floor.furniture, ...this.floor.placements].filter((m) => inside([m.x, m.z], start)).map((m) => [m, m.x, m.z]);
      return { move: (mx, my) => { const q = this.world(mx, my), dx = this.snap(start[0][0] + q[0] - p[0], 0, it) - start[0][0], dz = this.snap(start[0][1] + q[1] - p[1], 1, it) - start[0][1]; it.points.forEach((t, i) => { t[0] = mm(start[i][0] + dx); t[1] = mm(start[i][1] + dz); }); stuff.forEach(([m, a, b]) => { m.x = cm(a + dx); m.z = cm(b + dz); }); } };
    }
    snapFree(v, axis, own) { let best = Math.round(v * 20) / 20, d = 10 / this.view.s; for (const r of this.floor.rooms) for (const p of r.points) if (!own.includes(p) && Math.abs(p[axis] - v) < d) { d = Math.abs(p[axis] - v); best = p[axis]; } return best; }

    newRoom([a, b]) {
      const [x0, x1] = [a[0], b[0]].sort((p, q) => p - q), [z0, z1] = [a[1], b[1]].sort((p, q) => p - q), r = { id: uid(), name: "Neuer Raum", points: [[x0, z0], [x1, z0], [x1, z1], [x0, z1]], floor_material: "wood" };
      this.floor.rooms.push(r); this.done(); this.choose({ kind: "room", id: r.id });
    }

    tap(x, y) {
      const p = this.world(x, y), it = this.item();
      if (this.photo || this.scan?.walls || this.car) return;
      if (this.mode === "room") return this.newRoom([[this.snap(p[0] - 1.5, 0), this.snap(p[1] - 1.5, 1)], [this.snap(p[0] + 1.5, 0), this.snap(p[1] + 1.5, 1)]]);
      if (this.mode === "door" || this.mode === "window") {
        const n = this.nearWall(p);
        if (!n || n.d > Math.max(0.5, 26 / this.view.s)) return this.tell("Tippe genau auf eine Wand.", 3000);
        const door = this.mode === "door", width = Math.min(door ? 0.9 : 1.2, n.e.len), o = { id: uid(), room_id: n.e.r.id, edge: n.e.i, offset: cm(clamp(n.t, width / 2, Math.max(width / 2, n.e.len - width / 2))), width, type: this.mode, sill: door ? 0 : 0.9, height: door ? 2.01 : 1.2 };
        this.floor.openings.push(o); this.done(); return this.choose({ kind: "hole", id: o.id });
      }
      if (this.mode === "wand") return this.tell("Ziehe mit dem Finger eine Linie.", 3000);
      if (this.mode === "split") return this.tell("Ziehe mit dem Finger eine Linie quer durch den Raum.", 4000);
      if (this.mode === "merge" && it?.points) {
        const o = this.floor.rooms.find((r) => r !== it && inside(p, r.points)); if (!o) return this.tell("Tippe in den Raum daneben.", 3000);
        if (!this.merge(it, o)) return this.tell(`„${o.name || "Dieser Raum"}“ grenzt nicht passend an „${it.name || "diesen Raum"}“.`, 4000);
        this.done(); this.choose({ kind: "room", id: it.id }); return this.tell("Verbunden.", 3000);
      }
      if ((this.mode === "corner" || this.mode === "gap") && it?.points) {
        const n = this.nearWall(p, [it]), gap = this.mode === "gap"; let zu = false;
        if (n.d > Math.max(0.5, 26 / this.view.s)) return this.tell("Tippe genau auf eine Wand dieses Raums.", 3000);
        const hs = (it.wall_heights ??= it.points.map(() => null));
        while (hs.length < it.points.length) hs.push(null);
        if (gap) {
          const q = [n.e.a[0] + n.e.u[0] * n.t, n.e.a[1] + n.e.u[1] * n.t], hit = this.floor.rooms.flatMap((r) => this.edges(r)).filter((e) => Math.abs(e.u[0] * n.e.u[1] - e.u[1] * n.e.u[0]) < 0.05 && this.off(e, q).d < 0.05), offen = hit.filter((e) => e.r.wall_heights?.[e.i] === 0);
          // Grenzen hier mehrere Räume an, ändert sich nur das Stück bis zum nächsten Raum
          for (const e of offen.length ? offen : [n.e]) {
            const r = e.r, m = this.off(e, q).t, on = this.floor.rooms.filter((o) => o !== r).flatMap((o) => o.points).map((c) => this.off(e, c)).filter((v) => v.d < 0.035 && v.t > 0.05 && v.t < e.len - 0.05).map((v) => v.t), lo = Math.max(0, ...on.filter((t) => t < m)), hi = Math.min(e.len, ...on.filter((t) => t >= m)), put = [lo, hi].filter((t) => t > 0 && t < e.len).map((t) => [mm(e.a[0] + e.u[0] * t), mm(e.a[1] + e.u[1] * t)]);
            if (put.length) { const old = copy(r), holes = this.floor.openings.filter((o) => o.room_id === r.id).map((o) => [o, this.holeAt(o)]), l = [...r.points]; l.splice(e.i + 1, 0, ...put); this.carry(r, l, [old]); this.rehang(holes, [r]); }
            const k = this.nearWall(q, [r]).e, h = (r.wall_heights ??= []); while (h.length < r.points.length) h.push(null); h[k.i] = offen.length ? null : 0;
          }
          zu = !!offen.length;
        }
        else {
          // Stufe: zwei Punkte, damit sich die Hälfte der Wand verschieben lässt
          const q = [cm(n.e.a[0] + n.e.u[0] * n.t), cm(n.e.a[1] + n.e.u[1] * n.t)];
          this.reshape(() => { it.points.splice(n.e.i + 1, 0, [...q], [...q]); hs.splice(n.e.i + 1, 0, null, hs[n.e.i]); if (it.anstrich) { const old = it.anstrich, base = old[n.e.i] && Object.fromEntries(Object.entries(old[n.e.i]).map(([k, l]) => [k, l.filter((v) => !v.x)]).filter(([, l]) => l.length)); it.anstrich = Object.fromEntries(Object.entries(old).map(([k, v]) => [+k > n.e.i ? +k + 2 : k, v])); if (base && Object.keys(base).length) it.anstrich[n.e.i + 2] = copy(base); } it.points[n.e.i + 2] = [cm(q[0] + n.e.u[1] * 0.0), q[1]]; const m = [-n.e.u[1], n.e.u[0]], s = inside([q[0] + n.e.u[0] * 0.1 + m[0] * 0.1, q[1] + n.e.u[1] * 0.1 + m[1] * 0.1], it.points) ? 1 : -1, k = (n.e.i + 3) % it.points.length; for (const t of [it.points[n.e.i + 2], it.points[k]]) { t[0] = cm(t[0] + m[0] * s * 0.5); t[1] = cm(t[1] + m[1] * s * 0.5); } });
        }
        this.mode = null; this.done(); this.form(); return this.tell(gap ? (zu ? "Wand geschlossen." : "Wand geöffnet.") : "Ziehe jetzt Ecken und Wandmitten zurecht.", gap ? 2500 : 4000);
      }
      this.choose(this.hit(x, y));
    }

    bind() {
      const cv = this.cv, at = (e) => { const b = cv.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; }, span = () => { const [a, b] = [...this.fingers.values()]; return { d: Math.hypot(a[0] - b[0], a[1] - b[1]), c: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] }; };
      const zoom = (k, x, y) => { const v = this.view, s = clamp(v.s * k, 8, 400); v.x = x - ((x - v.x) * s) / v.s; v.y = y - ((y - v.y) * s) / v.s; v.s = s; };
      cv.addEventListener("pointerdown", (e) => {
        const p = at(e);
        this.fingers.set(e.pointerId, p);
        try { cv.setPointerCapture(e.pointerId); } catch { /* Zeiger schon weg */ }
        if (this.fingers.size === 1) this.drag = { p, last: p, what: this.grab(...p) };
        else if (this.fingers.size === 2) { this.drag = { moved: true, two: span() }; this.rect = null; }
      });
      cv.addEventListener("pointermove", (e) => {
        if (!this.fingers.has(e.pointerId) || !this.drag) return;
        const p = at(e), d = this.drag;
        this.fingers.set(e.pointerId, p);
        if (d.two) { if (this.fingers.size < 2 || this.photo) return; const n = span(); zoom(n.d / d.two.d, ...n.c); this.view.x += n.c[0] - d.two.c[0]; this.view.y += n.c[1] - d.two.c[1]; d.two = n; return this.draw(); }
        if (!d.moved && Math.hypot(p[0] - d.p[0], p[1] - d.p[1]) < 7) return;
        d.moved = true;
        if (d.what) d.what.move(...p); else { this.view.x += p[0] - d.last[0]; this.view.y += p[1] - d.last[1]; }
        d.last = p; this.draw();
      });
      const up = (e) => {
        const d = this.drag, p = at(e);
        this.fingers.delete(e.pointerId);
        if (this.fingers.size || !d) return;
        this.drag = null;
        if (d.what?.end && d.moved) d.what.end(); else if (d.what && d.moved && !d.what.soft) { this.neat(); this.done(); this.form(); } else if (!d.moved && e.type === "pointerup") this.tap(...p);
        this.draw();
      };
      cv.addEventListener("pointerup", up); cv.addEventListener("pointercancel", up);
      cv.addEventListener("wheel", (e) => { e.preventDefault(); if (this.photo) return; zoom(Math.exp(-e.deltaY * 0.0015), ...at(e)); this.draw(); }, { passive: false });
    }

    async save() {
      const b = this.dlg.querySelector("[data-a=save]");
      b.disabled = true; b.textContent = "Speichert …";
      try { await this.card._savePlan(this.doc); this.end(); }
      catch (err) { if (!this.dlg.open) this.dlg.showModal(); this.tell(err.message ?? "Speichern hat nicht geklappt.", 9000); }
      finally { b.disabled = false; b.textContent = "Speichern"; }
    }
  }

  /* ================= Live-Daten: Wetter, Energie, Auto, Haushalt, Musik, Kameras ================= */

  /** Takt der Schallwellen in Sekunden: Runde, Abstand der drei Wellen, Dauer einer Welle. */
  const WELLE = [3, 0.28, 1.26];
  /** Ampel für die Raumluft: grün, gelb, rot. */
  const LUFT = ["#4fd08a", "#ffc53d", "#ff5c4d"];
  const LIVE = { wetter: ["Wetter", "mdi:weather-partly-cloudy"], energie: ["Energie", "mdi:solar-power"], auto: ["Auto", "mdi:car-electric"], haushalt: ["Haushalt", "mdi:broom"], musik: ["Musik", "mdi:speaker"], kamera: ["Kameras", "mdi:cctv"], pumpe: ["Wärmepumpe", "mdi:heat-pump"], licht: ["Licht", "mdi:lightbulb-group"] };
  const SKY = {
    "clear-night": ["Klare Nacht", "mdi:weather-night", 0.05], cloudy: ["Bewölkt", "mdi:weather-cloudy", 0.9], fog: ["Nebel", "mdi:weather-fog", 0.8], hail: ["Hagel", "mdi:weather-hail", 0.95], lightning: ["Gewitter", "mdi:weather-lightning", 0.95],
    "lightning-rainy": ["Gewitter mit Regen", "mdi:weather-lightning-rainy", 1], partlycloudy: ["Teils bewölkt", "mdi:weather-partly-cloudy", 0.45], pouring: ["Starkregen", "mdi:weather-pouring", 1], rainy: ["Regen", "mdi:weather-rainy", 0.9], snowy: ["Schnee", "mdi:weather-snowy", 0.9],
    "snowy-rainy": ["Schneeregen", "mdi:weather-snowy-rainy", 0.95], sunny: ["Sonnig", "mdi:weather-sunny", 0], windy: ["Windig", "mdi:weather-windy", 0.3], "windy-variant": ["Windig und bewölkt", "mdi:weather-windy-variant", 0.7], exceptional: ["Unwetter", "mdi:alert", 0.9],
  };
  const FALL = { rainy: ["regen", 0.5], pouring: ["regen", 1], "lightning-rainy": ["regen", 0.9], hail: ["schnee", 0.4], snowy: ["schnee", 0.8], "snowy-rainy": ["beides", 0.6] };
  const BINS = [[/bio/i, "Biotonne", "#7a5230"], [/papier|altpapier|blaue/i, "Papiertonne", "#2f6fb5"], [/gelb|wertstoff|verpack/i, "Gelber Sack", "#e8c02c"], [/rest|haus ?müll|schwarze/i, "Restmüll", "#4a5058"], [/glas/i, "Glas", "#3f8a5a"], [/grün|garten|laub/i, "Grünabfall", "#5c8f3a"]];
  const WASH = /wasch|trockn|spül|spuel|washer|dryer|dishwash/i;
  const ok = (s) => !!s && !OFF.includes(s.state);
  const titleOf = (s) => s?.attributes.friendly_name ?? s?.entity_id ?? "";
  const clock = (t) => new Date(t).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
  const socColor = (v) => (v >= 50 ? "#4fd08a" : v >= 20 ? "#ffc871" : "#ff6f5c");

  /** Tage bis zur Abholung aus „heute“, „in 3 Tagen“, einer Zahl oder einem Datum. */
  function daysTo(s) {
    const v = String(s?.state ?? "").trim(), n = /(?:in\s+)?(\d+)\s*(?:tag|day)|^(\d{1,3})$/i.exec(v);
    if (/heute|today/i.test(v)) return 0;
    if (/übermorgen/i.test(v)) return 2;
    if (/morgen|tomorrow/i.test(v)) return 1;
    if (n) return +(n[1] ?? n[2]);
    const d = /^\d{4}-\d\d-\d\d/.test(v) ? new Date(v.length === 10 ? v + "T00:00" : v) : /(\d{1,2})\.(\d{1,2})\.(\d{4})/.test(v) ? new Date(+RegExp.$3, RegExp.$2 - 1, +RegExp.$1) : null;
    return d && !isNaN(d) ? Math.round((new Date(d).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 864e5) : null;
  }
  const dayText = (n) => (n === 0 ? "heute" : n === 1 ? "morgen" : n === 2 ? "übermorgen" : `in ${n} Tagen`);

  /** Sucht die passenden Geräte in Home Assistant; `own` (aus dem Editor) geht vor. */
  function findLive(hass, own = {}, hide = new Set()) {
    const { states, entities = {}, devices = {} } = hass, all = Object.values(states).filter((s) => !hide.has(s.entity_id)), cls = (s) => s.attributes.device_class, dev = new Map(), out = { kamera: [], musik: [], tonnen: [], geraete: [], warn: [], post: null };
    for (const e of Object.values(entities)) if (e.device_id && states[e.entity_id] && !hide.has(e.entity_id)) dev.has(e.device_id) ? dev.get(e.device_id).push(states[e.entity_id]) : dev.set(e.device_id, [states[e.entity_id]]);
    const is = (s, d, c) => domainOf(s.entity_id) === d && (!c || cls(s) === c), text = (s) => `${s.entity_id} ${titleOf(s)}`;
    const off = (k) => own[k] === false || own[`${k}_an`] === false;
    if (!off("wetter")) out.wetter = states[own.wetter]?.entity_id ?? all.find((s) => is(s, "weather") && ok(s))?.entity_id ?? null;
    // Auto: ein Gerät mit Akkustand und Reichweite
    if (!off("auto")) {
      const cars = [...dev].filter(([, l]) => l.some((s) => is(s, "sensor", "battery")) && l.some((s) => is(s, "sensor") && /reichweite|range/i.test(text(s)) && (cls(s) === "distance" || /km|mi/.test(s.attributes.unit_of_measurement ?? "")))).sort((a, b) => b[1].filter(ok).length / b[1].length - a[1].filter(ok).length / a[1].length);
      const hit = cars.find(([id]) => id === own.auto) ?? cars[0];
      if (hit) {
        const [id, l] = hit, find = (d, c, re) => l.find((s) => is(s, d, c) && (!re || re.test(text(s))))?.entity_id ?? null, name = devices[id]?.name_by_user ?? devices[id]?.name ?? "Auto";
        out.auto = { device: id, name, area: devices[id]?.area_id ?? entities[l[0].entity_id]?.area_id ?? null, soc: find("sensor", "battery"), range: find("sensor", null, /reichweite|range/i), lock: find("lock"), climate: find("climate"), charging: find("binary_sensor", "battery_charging"), plug: find("binary_sensor", "plug", { test: (q) => !/(^|[^a-z])dc([^a-z]|$)/i.test(q) }) ?? find("binary_sensor", "plug"),
          state: find("sensor", null, /fahrzeugzustand|vehicle.?state|zustand/i), rest: find("sensor", "duration", /restlade|remaining|verbleib/i), limit: find("sensor", null, /ladelimit|charge.?limit/i), odo: find("sensor", null, /kilometerstand|odometer/i), inside: find("sensor", "temperature", /innen|inside|cabin/i), tracker: find("device_tracker"), last: find("sensor", "timestamp", /letzte|last/i),
          open: l.filter((s) => is(s, "binary_sensor") && ["door", "window", "opening"].includes(cls(s))).map((s) => s.entity_id) };
      }
      const box = [...dev].filter(([id, l]) => id !== out.auto?.device && l.some((s) => is(s, "binary_sensor", "battery_charging")) && l.some((s) => is(s, "sensor", "power"))).sort((a, b) => b[1].filter(ok).length / b[1].length - a[1].filter(ok).length / a[1].length)[0];
      if (box) { const l = box[1], find = (d, c, re) => l.find((s) => is(s, d, c) && ok(s) && (!re || re.test(text(s))))?.entity_id ?? null; out.box = { power: find("sensor", "power"), charging: find("binary_sensor", "battery_charging"), plug: find("binary_sensor", "plug"), start: l.find((s) => is(s, "button") && /start/i.test(text(s)) && !/neu ?start|restart/i.test(text(s)))?.entity_id, stop: l.find((s) => is(s, "button") && /stop/i.test(text(s)))?.entity_id }; }
      out.mode = all.find((s) => ["input_select", "select"].includes(domainOf(s.entity_id)) && /lademodus|charge.?mode/i.test(text(s)) && ok(s))?.entity_id ?? null;
      // Auswahl „Schnellladen bis …“: ein Helfer mit Prozentwerten, das Zurückschalten übernimmt eine Automation in Home Assistant
      out.ziel = all.find((s) => ["input_select", "select"].includes(domainOf(s.entity_id)) && /schnell.?laden.?bis|ladeziel/i.test(text(s)) && (s.attributes.options ?? []).some((o) => /^\d+ ?%$/.test(o)))?.entity_id ?? null;
    }
    if (!off("energie")) {
      const watts = all.filter((s) => is(s, "sensor", "power")), pick1 = (...res) => { for (const re of res) { const q = watts.filter((s) => re.test(s.entity_id) || re.test(titleOf(s))), l = q.find(ok) ?? null; if (l) return l.entity_id; } return null; };
      const good = (id) => (states[id] ? id : null);
      out.pv = good(own.pv) ?? pick1(/(pv|solar|photovoltaik)[ _-]*(power|leistung|erzeugung)$/i);
      out.netz = good(own.netz) ?? pick1(/netzleistung|net_power|netzbezug$/i, /grid[ _-]*power$/i);
      out.akku = good(own.akku) ?? pick1(/(hausbatterie|batterie|battery)[ _-]*(power|leistung)$/i);
      out.soc = good(own.soc) ?? null;
      out.forecast = all.find((s) => is(s, "sensor", "energy") && /production_today$/.test(s.entity_id))?.entity_id ?? null;
    }
    if (!off("haushalt")) {
      const seen = new Set();
      for (const s of all) { if (!is(s, "sensor") || daysTo(s) === null || !/m[uü]ll|muell|tonne|abfall|waste|sack|papier/i.test(text(s))) continue; const b = BINS.find(([re]) => re.test(text(s))); if (b && !seen.has(b[1])) { seen.add(b[1]); out.tonnen.push({ id: s.entity_id, name: b[1], farbe: b[2] }); } }
      out.post = all.find((s) => is(s, "binary_sensor") && /briefkasten|postkasten|mailbox/i.test(text(s)) && cls(s) !== "battery")?.entity_id ?? null;
      const named = new Set();
      for (const s of all) if (is(s, "sensor", "power") && WASH.test(text(s))) { const n = devices[entities[s.entity_id]?.device_id]?.name_by_user ?? titleOf(s).replace(/ (Leistung|Power)$/i, ""); if (!named.has(n)) { named.add(n); out.geraete.push({ id: s.entity_id, name: n }); } }
      const mobile = new Set([...dev].filter(([id, l]) => id === out.auto?.device || l.some((s) => is(s, "device_tracker")) || l.some((s) => /battery_state$/.test(s.entity_id))).map(([id]) => id));
      out.warn = all.filter((s) => (is(s, "binary_sensor") && (["moisture", "smoke", "gas", "carbon_monoxide"].includes(cls(s)) || (["door", "opening"].includes(cls(s)) && /k[uü]hlschr|gefrier|fridge|freezer/i.test(text(s))))) || (is(s, "sensor", "battery") && s.attributes.unit_of_measurement === "%" && !mobile.has(entities[s.entity_id]?.device_id) && !/iphone|ipad|watch|handy|phone|macbook/i.test(text(s)))).map((s) => s.entity_id);
    }
    if (!off("kamera")) {
      // Eine Kamera mit mehreren Auflösungen erscheint einmal, mit der kleineren als Vorschau
      const by = new Map();
      for (const s of all) if (is(s, "camera")) { const k = entities[s.entity_id]?.device_id ?? s.entity_id; by.has(k) ? by.get(k).push(s.entity_id) : by.set(k, [s.entity_id]); }
      out.kamera = [...by].map(([k, l]) => { const low = l.find((id) => /standard|sub|niedrig|low|fluent/i.test(`${id} ${titleOf(states[id])}`)) ?? l[0], area = hass.areas?.[devices[k]?.area_id]?.name; return { id: low, name: l.length > 1 && area ? area : titleOf(states[low]).replace(/ (Standardauflösung|Hochauflösung|Fluent|Clear)$/i, "") }; });
    }
    if (!off("pumpe")) out.pumpe = findPump(hass, all, own);
    if (!off("musik")) out.musik = all.filter((s) => is(s, "media_player")).map((s) => s.entity_id);
    return out;
  }

  /** Wärmepumpe: Betriebsart, Strom, Wärme und Temperaturen aus derselben Integration. */
  function findPump(hass, all, own) {
    const { entities = {} } = hass, sensors = all.filter((s) => domainOf(s.entity_id) === "sensor"), text = (s) => `${s.entity_id} ${titleOf(s)}`, HP = /w[aä]e?rmepumpe|heat.?pump/i, cls = (s) => s.attributes.device_class;
    const hits = sensors.filter((s) => HP.test(text(s))), lead = hits.find((s) => !cls(s) && !s.attributes.unit_of_measurement && /betrieb(?!s?stund)|operation|modus|status/i.test(text(s)) && !/ruhemodus/i.test(text(s))) ?? hits.find((s) => cls(s) === "power" && /w[aä]e?rmeleistung|heat.?output|thermal/i.test(text(s)));
    if (!lead) return null;
    // Heizung und Statistik sind oft eigene Geräte derselben Integration; sonst zählt nur, was nach Wärmepumpe heißt
    const from = entities[lead.entity_id]?.platform, kit = from && !["template", "mqtt", "modbus", "group", "demo"].includes(from) ? sensors.filter((s) => entities[s.entity_id]?.platform === from) : hits;
    const find = (c, ...res) => kit.find((s) => (!c || cls(s) === c) && res.every((re) => (re.not ? !re.not.test(text(s)) : re.test(text(s)))))?.entity_id ?? null, no = (re) => ({ not: re });
    const EL = /elektr|electric|stromverbrauch|power.?consum/i, DAY = /heute|today|daily/i, YES = /gestern|yesterday/i, MON = /monat|month/i, HEAT = /gesamt.?energie|w[aä]e?rmemenge|heat.?(energy|produced)/i, COP = /arbeitszahl|cop|scop/i;
    const p = {
      modus: lead.attributes.unit_of_measurement ? null : lead.entity_id, leistung: find("power", /w[aä]e?rmeleistung|heat.?output|thermal/i), zaehler: hass.states[own.pumpe_zaehler] ? own.pumpe_zaehler : null,
      strom: find("energy", EL, DAY), stromGestern: find("energy", EL, YES), stromMonat: find("energy", EL, MON),
      waerme: find("energy", HEAT, DAY, no(EL), no(/ii|_ii_/i)), waermeGestern: find("energy", HEAT, YES, no(EL), no(/ii|_ii_/i)), zahl: find(null, COP, DAY), zahlGestern: find(null, COP, YES), zahlMonat: find(null, COP, MON),
      vorlauf: find("temperature", /vorlauf|flow/i, HP, no(/soll|anforderung|target/i)), wasser: find("temperature", /warmwasser.*temp|hot.?water|dhw/i, no(/soll|target/i)), stoerung: find(null, /st[oö]e?r|fault|error/i, HP, no(/frei/i)), area: entities[lead.entity_id]?.area_id ?? hass.devices?.[entities[lead.entity_id]?.device_id]?.area_id ?? null,
    };
    return p.modus || p.leistung ? p : null;
  }
  /** Fertige Durchsagen, solange im Editor keine eigenen stehen. */
  const SAY = ["Das Essen ist fertig!", "Kommst du bitte mal?", "Wir gehen gleich los.", "Bitte Zähne putzen!"];
  const PUMP = [[/defrost|abtau/i, "Taut ab", 1], [/oil|öl/i, "Ölrückführung", 1], [/hot.?water|warmwasser|dhw|_ww/i, "Warmwasser", 1], [/cool|kühl/i, "Kühlt", 1], [/standby|bereit|idle|_off|^off$|^aus$|stop/i, "Bereit", 0], [/heat(ing)?$|heiz/i, "Heizt", 1]];
  /** Laufzeit in Sekunden und Zahl der Starts zwischen a und b aus [[Zeit, läuft], …]. */
  function pumpDay(list, a, b) {
    let sec = 0, starts = 0, was = null;
    list.forEach(([t, on], i) => { const to = Math.min(list[i + 1]?.[0] ?? b, b), at = Math.max(t, a); if (on && to > at) sec += to - at; if (on && was === false && t >= a && t < b) starts++; was = on; });
    return { sec, starts };
  }

  /** Aufnahme als WAV (mono, 44,1 kHz, 16 Bit): Das spielen HomePod und Netzwerklautsprecher gleichermaßen. */
  async function toWav(blob) {
    const ctx = new (window.AudioContext ?? window.webkitAudioContext)(), src = await ctx.decodeAudioData(await blob.arrayBuffer()); ctx.close?.();
    if (src.duration < 0.4) throw new Error("Die Aufnahme war zu kurz.");
    const rate = 44100, off = new OfflineAudioContext(1, Math.ceil(src.duration * rate), rate), node = off.createBufferSource(); node.buffer = src; node.connect(off.destination); node.start();
    const pcm = (await off.startRendering()).getChannelData(0); let top = 0; for (const v of pcm) top = Math.max(top, Math.abs(v));
    if (top < 0.002) throw new Error("Auf der Aufnahme ist nichts zu hören.");
    const gain = Math.min(12, 0.9 / top), v = new DataView(new ArrayBuffer(44 + pcm.length * 2)), put = (at, t) => [...t].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
    put(0, "RIFF"); v.setUint32(4, 36 + pcm.length * 2, true); put(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); put(36, "data"); v.setUint32(40, pcm.length * 2, true);
    pcm.forEach((q, i) => v.setInt16(44 + i * 2, clamp(q * gain, -1, 1) * 32767, true));
    return { wav: v.buffer, sec: src.duration };
  }

  /** Laufzeiten eines Geräts aus dem Leistungsverlauf: läuft es noch, und wann war es fertig? */
  function lastRun(list, now, over = 8, gap = 6 * 60) {
    let start = null, end = null, on = null;
    const runs = [];
    for (let i = 0; i < list.length; i++) {
      const [t, w] = list[i];
      if (w > over) { if (start === null) start = t; else if (end !== null && t - end > gap) { runs.push([start, end]); start = t; } end = null; on = t; }
      else if (start !== null && end === null) end = t;
    }
    if (start === null) return null;
    const live = end === null || now - end <= gap;
    void on;
    if (live && now - start >= 60) return { laeuft: true, start };
    if (live) { const r = runs.filter(([a, b]) => b - a >= 600).at(-1); return r ? { laeuft: false, start: r[0], end: r[1] } : null; }
    runs.push([start, end]);
    const r = runs.filter(([a, b]) => b - a >= 600).at(-1);
    return r ? { laeuft: false, start: r[0], end: r[1] } : null;
  }

  Object.assign(Scene.prototype, {
    /** Schlichter Geländewagen, Schnauze in Richtung +z, 4,85 m lang. */
    car(c, st) {
      const co = Math.cos(c.rot), si = Math.sin(c.rot), at = (x, y, z) => [c.x + x * co - z * si, (c.y ?? 0) + y, c.z + x * si + z * co], dir = (x, y, z) => [x * co - z * si, y, x * si + z * co], paint = hex(c.farbe ?? (st === STYLES.neon ? "#cfdcff" : "#ffffff")), glass = st === STYLES.neon ? hex("#0d1a3a") : hex("#262c33"), lc = hex(st.line), dark = hex("#17191d");
      this.part({ kind: "stuff", high: false, outside: c.outside, room: c.fern ? null : c.room, ...(c.fern ? { ghost: true, blass: st === STYLES.neon ? 0.4 : 0.22 } : {}) });
      if (c.modell) { this.o = { x: c.x, y: c.y ?? 0, z: c.z, rot: c.rot + ((c.modell.dreh ?? 0) * Math.PI) / 180 }; const own = this.own; this.own = null; const fine = this.model(c.modell); this.own = own; this.o = { x: 0, y: 0, z: 0, rot: 0 }; if (fine !== false) return; }
      const face = (pts, n, col) => this.poly(pts.map((p) => at(...p)), dir(...n), col), side = [[-2.38, 0.34], [-2.43, 0.78], [-2.33, 1.08], [1.0, 1.1], [2.18, 0.98], [2.42, 0.68], [2.38, 0.32]], W = 0.95;
      for (const s of [-1, 1]) for (const t of triangles(side)) face(t.map(([z, y]) => [s * W, y, z]), [s, 0, 0], paint);
      side.forEach(([z, y], i) => { const [z1, y1] = side[(i + 1) % side.length], l = Math.hypot(z1 - z, y1 - y) || 1; face([[-W, y, z], [W, y, z], [W, y1, z1], [-W, y1, z1]], [0, Math.abs(z1 - z) / l * (i === side.length - 1 ? -1 : 1), i < 2 ? -(y1 - y) / l : i > 2 ? Math.abs(y1 - y) / l : 0], paint); for (const s of [-1, 1]) this.line(at(s * W, y, z), at(s * W, y1, z1), lc); this.line(at(-W, y, z), at(W, y, z), lc); });
      const B = [[-2.28, 1.08], [1.0, 1.1]], T = [[-1.85, 1.62], [0.1, 1.68]], w0 = 0.92, w1 = 0.72;
      for (const s of [-1, 1]) { const q = [[s * w0, B[0][1], B[0][0]], [s * w0, B[1][1], B[1][0]], [s * w1, T[1][1], T[1][0]], [s * w1, T[0][1], T[0][0]]]; face(q, [s * 0.9, 0.4, 0], glass); q.forEach((p, i) => this.line(at(...p), at(...q[(i + 1) % 4]), lc)); this.line(at(s * w0, 1.09, -0.6), at(s * w1, 1.655, -0.6), lc); }
      face([[-w0, B[1][1], B[1][0]], [w0, B[1][1], B[1][0]], [w1, T[1][1], T[1][0]], [-w1, T[1][1], T[1][0]]], [0, 0.8, 0.6], glass);
      face([[-w0, B[0][1], B[0][0]], [w0, B[0][1], B[0][0]], [w1, T[0][1], T[0][0]], [-w1, T[0][1], T[0][0]]], [0, 0.7, -0.7], glass);
      face([[-w1, T[0][1], T[0][0]], [w1, T[0][1], T[0][0]], [w1, T[1][1], T[1][0]], [-w1, T[1][1], T[1][0]]], [0, 1, 0], paint);
      for (const s of [-1, 1]) for (const z of [-1.5, 1.48]) { const ring = Array.from({ length: 16 }, (_, i) => [s * (W + 0.02), 0.38 + Math.sin((i / 8) * Math.PI) * 0.38, z + Math.cos((i / 8) * Math.PI) * 0.38]); face(ring, [s, 0, 0], dark); face(ring.map(([x, y, q]) => [x + s * 0.01, 0.38 + (y - 0.38) * 0.55, z + (q - z) * 0.55]), [s, 0, 0], hex("#a9afb5")); ring.forEach((p, i) => { const q = ring[(i + 1) % 16]; this.quad(at(...p), at(...q), at(q[0] - s * 0.22, q[1], q[2]), at(p[0] - s * 0.22, p[1], p[2]), dir(0, p[1] - 0.38, p[2] - z), dark); }); }
      for (const s of [-1, 1]) { face([[s * 0.55, 0.74, 2.41], [s * 0.92, 0.74, 2.36], [s * 0.92, 0.84, 2.3], [s * 0.55, 0.84, 2.33]], [0, 0.3, 1], hex("#fff4d8")); face([[s * 0.45, 0.84, -2.44], [s * 0.94, 0.84, -2.42], [s * 0.94, 0.94, -2.4], [s * 0.45, 0.94, -2.41]], [0, 0, -1], hex("#d6362f")); }
    },

    /** Mülltonnen nebeneinander. */
    bins(list, p, st) {
      this.part({ kind: "stuff", high: false, outside: true });
      this.group = -1;
      list.forEach((b, i) => {
        this.o = { x: p.x + Math.cos(p.rot) * (i - (list.length - 1) / 2) * 0.72, y: p.y ?? -0.2, z: p.z + Math.sin(p.rot) * (i - (list.length - 1) / 2) * 0.72, rot: p.rot };
        const col = hex(b.farbe);
        if (/sack/i.test(b.name)) return this.tube(0, 0, 0, 0.26, 0.6, col, 0.55);
        this.box(0, 0.06, 0, 0.5, 0.86, 0.54, hex(st === STYLES.neon ? "#1d2a4d" : "#3d4247")); this.box(0, 0.92, 0.01, 0.56, 0.1, 0.62, col); this.box(0, 0, -0.2, 0.52, 0.16, 0.12, hex("#17191d"));
      });
      this.o = { x: 0, y: 0, z: 0, rot: 0 };
    },
  });

  class RaumblickCard extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({ mode: "open" });
      this._floors = [];
      this._glow = new Map();
      this._rows = [];
      this._wait = new Map();
      this._soon = new Map();
      this._tone = new Map();
      this._cam = { ...HOME, dist: 0, x: 0, y: 1, z: 0, ox: 0, oy: 0 };
      this._pointers = new Map();
    }

    static getStubConfig() { return { hoehe: 480, ecke: "rechts-oben" }; }

    static getConfigForm() {
      return {
        schema: [
          { name: "hoehe", selector: { number: { min: 260, max: 1400, step: 10, mode: "box", unit_of_measurement: "px" } } },
          { name: "voll", selector: { boolean: {} } },
          { name: "stil", selector: { select: { mode: "dropdown", options: Object.entries(STYLE_NAMES).map(([value, label]) => ({ value, label })) } } },
          { name: "strom", selector: { boolean: {} } },
          { name: "ecke", selector: { select: { mode: "dropdown", options: [
            { value: "rechts-oben", label: "Rechts oben" }, { value: "rechts-unten", label: "Rechts unten" },
            { value: "links-oben", label: "Links oben" }, { value: "links-unten", label: "Links unten" }] } } },
          { name: "etage", selector: { text: {} } },
          { name: "zurueck_nach", selector: { number: { min: 0, max: 600, step: 5, mode: "box", unit_of_measurement: "s" } } },
          { name: "ausblenden", selector: { entity: { multiple: true } } },
        ],
        computeLabel: (s) => ({ hoehe: "Höhe", voll: "Bis zum unteren Bildschirmrand", stil: "Stil", strom: "Stromverbrauch live anzeigen", ecke: "Ecke für die Geräte", etage: "Etage beim Öffnen", zurueck_nach: "Zurück zur Übersicht nach", ausblenden: "Geräte ausblenden" })[s.name] ?? s.name,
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
      if (this._live) this._runs();
      setTimeout(() => this._fillScreen(), 1200);
      this._onShow ??= () => { if (!document.hidden) { setTimeout(() => this._fillScreen(), 400); this._frame(); if (this._live) this._runs(); } };
      document.addEventListener("visibilitychange", this._onShow);
      this._ro ??= new ResizeObserver(() => this._resize());
      this._ro.observe(this);
      if (this._hass && !this._unsub) this._subscribe();
      // Die App legt Kopfzeile und Ränder manchmal erst kurz nach dem Öffnen fest
      this._onWin ??= () => this._resize();
      window.addEventListener("resize", this._onWin);
      for (const ms of [100, 600, 1500]) setTimeout(this._onWin, ms);
    }

    disconnectedCallback() {
      this._ro?.disconnect();
      window.removeEventListener("resize", this._onWin);
      cancelAnimationFrame(this._raf);
      this._raf = 0;
      clearTimeout(this._idle); clearTimeout(this._runT); clearTimeout(this._fxT); clearInterval(this._shotT);
      document.removeEventListener("visibilitychange", this._onShow);
      this._unsub?.then((stop) => stop?.()).catch(() => {});
      this._unsub = null;
    }

    /* ---------- Aufbau ---------- */

    _build() {
      const root = this.shadowRoot;
      if (!this._card) {
        root.innerHTML = `<style>${CSS}${EDITOR_CSS}</style><ha-card><div class="neo"></div><canvas class="sky" aria-hidden="true"></canvas><canvas class="gl" aria-hidden="true"></canvas><canvas class="fx" aria-hidden="true"></canvas><canvas class="cv" aria-hidden="true"></canvas><div class="marks"></div><div class="dock"></div><div class="top"></div><aside class="rail" aria-label="Auf einen Blick"></aside>
          <p class="hint"></p><nav class="rooms" aria-label="Räume"></nav>
          <section class="panel" aria-live="off"><div class="head"><h2></h2><span></span><button class="x" aria-label="Schließen"><ha-icon icon="mdi:close"></ha-icon></button></div><div class="list"></div></section></ha-card>`;
        this._card = root.querySelector("ha-card");
        this._cv = root.querySelector(".cv");
        this._gl = root.querySelector(".gl");
        this._ctx = this._cv.getContext("2d");
        this._skyCv = root.querySelector(".sky"); this._skyG = this._skyCv.getContext("2d"); this._fxCv = root.querySelector(".fx"); this._fxG = this._fxCv.getContext("2d");
        this._panel = root.querySelector(".panel");
        this._list = root.querySelector(".list");
        root.querySelector(".x").onclick = () => this._leave();
        this._card.addEventListener("pointerdown", () => this._touch(), true);
        this._card.addEventListener("keydown", (e) => { this._touch(); if (e.key === "Escape") this._leave(); });
        this._bindCanvas(); this._bindSheet();
      }
      const [side, edge] = String(this._config.ecke ?? "rechts-oben").split("-");
      this._side = side === "links" ? "l" : "r";
      this._panel.className = `panel ${this._side} ${edge === "unten" ? "u" : "o"}`;
      this._card.classList.toggle("links", this._side === "l"); this._card.classList.toggle("voll", !!this._config.voll);
      this._full = null;
      this._card.style.setProperty("--rb-h", this._config.voll ? "calc(100dvh - var(--header-height,56px) - 16px)" : `${this._config.hoehe ?? 480}px`);
    }

    /** Stellt die Außenansicht mit Dach und Umgebung vor die Etagen. */
    _withHouse(floors, real, raw = this._raw) {
      if (!real || !floors.length) return floors;
      let y = 0;
      for (const f of floors) { f.elevation ??= y; y = f.elevation + f.height; }
      const data = { floors: [...floors].sort((a, b) => a.elevation - b.elevation), dach: { type: "gable", pitch: 30, overhang: 0.5, pv: [] }, ...houseOf(raw) }, base = footprint(data.floors);
      if (!base) return floors;
      const roof = data.dach && data.dach.type !== "none" ? roofFaces(base, data.dach) : null, z = (base.z0 + base.z1) / 2;
      const marks = [];
      if (data.dach?.sensor) marks.push({ id: data.dach.sensor, power: data.dach.sensor, sun: true, name: "Photovoltaik", x: (base.x0 + base.x1) / 2, y: (roof?.ridge ?? base.y) + 1.4, z });
      const house = { id: "#haus", name: "Haus", outside: true, data, base, rooms: [], spots: [], boxes: [], free: [], marks, top: roof?.ridge ?? base.y };
      const thru = (this._editor?.showing ? this._editor.doc.darunter : raw?.darunter) !== false;
      for (const f of floors) f.fassade = data.fassade;
      for (const f of floors) f.below = thru ? data.floors.filter((q) => q.elevation < f.elevation - 1 && q.rooms.some((r) => r.walls)).at(-1) ?? null : null;
      return [house, ...floors];
    }

    /** Punkte, die im Bild sein sollen: die Räume der Etage oder das Haus mit etwas Garten. */
    _extent() { const b0 = this._floor.base; if (this._lay === "slim" && b0 && this._floor.outside && !this._apart && !this._brush) return [[b0.x0 - 2.5, b0.z0 - 2.5], [b0.x1 + 2.5, b0.z0 - 2.5], [b0.x1 + 2.5, b0.z1 + 2.5], [b0.x0 - 2.5, b0.z1 + 2.5]]; const sun = this._sunOn?.() && this._sunRing(); if (sun) { const r = sun.r * (this._floor.outside ? 1 : 1.08); return Array.from({ length: 16 }, (_, i) => [sun.x + Math.cos((i / 8) * Math.PI) * r, sun.z + Math.sin((i / 8) * Math.PI) * r]); } const b = this._floor.base, far = this._floor.outside && (this._apart || this._brush); return far ? [[b.x0 - 1, b.z0 - 1], [b.x1 + 1, b.z0 - 1], [b.x1 + 1, b.z1 + 1], [b.x0 - 1, b.z1 + 1]] : b ? [[b.x0 - 5, b.z0 - 5], [b.x1 + 5, b.z0 - 5], [b.x1 + 5, b.z1 + 5], [b.x0 - 5, b.z1 + 5]] : this._floor.rooms.flatMap((r) => r.pts); }
    /** Richtung zur Sonne im Plan und ihre Stärke; nachts leuchtet der Mond schwach von Südosten. */
    _sun() {
      const a = this._hass?.states["sun.sun"]?.attributes ?? {}, day = !!STYLES[this._style()].day, up = typeof a.elevation === "number" && a.elevation > 0;
      const az = ((up && day ? a.azimuth : 140) * Math.PI) / 180, el = ((up && day ? clamp(a.elevation, 22, 65) : 45) * Math.PI) / 180, u = this._floor.data?.umgebung, to = mapper({ nord: u?.nord, x: 0, z: 0 }), [x, z] = to([Math.sin(az), Math.cos(az)]);
      return [x * Math.cos(el), Math.sin(el), z * Math.cos(el), (day ? 0.8 : this._style() === "neon" ? 0.45 : 0.5) * (1 - 0.7 * this._weather().cloud)];
    }
    /** Etagen auseinanderziehen oder wieder zusammensetzen. */
    _pull(on = !this._apart) { this._apart = on; if (this._topic) this._leave(); this._refresh(); this._fly({ pitch: on ? 0.62 : this._home().pitch }); }
    _home() {
      if (this._floor?.outside) return { yaw: -0.55, pitch: this._lay === "slim" ? 0.62 : 0.5 };
      if (!this._w || this._neo || this._room || this._topic || !["slim", "hoch"].includes(this._lay) || !this._floor?.rooms.length) return HOME;
      // Hochformat: so drehen, dass die lange Seite des Hauses nach hinten läuft, und steiler von oben
      // Alle Etagen bekommen dieselbe Richtung, damit beim Wechsel nichts kippt
      const key = `${this._lay}/${this._w}/${this._h}`; if (this._best?.key === key && this._best.of === this._floors) return this._best.cam;
      const pitch = this._lay === "slim" ? 1.02 : 0.95, now = this._floor; let best = null;
      for (const [yaw, extra] of [[HOME.yaw, 1], [-0.16, 1.04], [Math.PI / 2 - 0.16, 1.08], [-Math.PI / 2 + 0.16, 1.09]]) { let d = extra; for (const f of this._floors) if (!f.outside && f.rooms.length) { this._floor = f; d *= Math.sqrt(this._view({ yaw, pitch }).dist); } if (!best || d < best.d) best = { d, yaw }; }
      this._floor = now; this._layout(); this._best = { key, of: this._floors, cam: { yaw: best.yaw, pitch } };
      return { yaw: best.yaw, pitch };
    }

    /** Nachgereichte Modelle einsetzen, ohne Ansicht oder geöffneten Raum zu ändern. */
    _reload() { const plan = this._raw; this._loads = (this._loads ?? 0) + 1; this._floors = this._withHouse(this._fromNeonPlan(plan), true); this._floor = this._floors.find((f) => f.id === this._floor?.id) ?? this._floors[0]; this._room = this._floor?.rooms.find((r) => r.id === this._room?.id) ?? null; this._link(); this._tabs(); this._built = null; this._refresh(); this._resize(); }
    /** Ließ sich ein Modell nicht holen, nach kurzer Zeit noch einmal versuchen. */
    _lost(n) { clearTimeout(this._lostT); if (!n) { this._tries = 0; return; } if ((this._tries = (this._tries ?? 0) + 1) > 4) return; this._lostT = setTimeout(() => this.isConnected && !this._editor && this._load(), 4000 * this._tries); }

    async _load() {
      const job = (this._job = {});
      let floors = null, source = "plan";
      if (this._config.grundriss) floors = this._fromConfig(this._config.grundriss);
      else if (this._config.haus?.floors?.length) { let plan = await openPlan(this._config.haus); if (job !== this._job) return;
        if (Object.values(plan.modelle ?? {}).some((m) => m.v === 5)) {
          const more = openStored(this._hass, plan), fast = await Promise.race([more, new Promise((ok) => setTimeout(ok, 500))]); if (job !== this._job) return;
          if (fast) { plan = fast.plan; this._lost(fast.missing); }
          else more.then((r) => { if (job !== this._job) return; this._lost(r.missing); if (this._editor) return this._editor.late?.(r.plan); this._raw = r.plan; this._reload(); });
        }
        this._raw = plan; floors = this._fromNeonPlan(this._raw); source = "haus"; }
      else {
        try {
          const plan = this._config.plan;
          const { building } = await this._hass.callWS({ type: "neonplan3d/building/get", ...(plan && plan !== "main" ? { plan } : {}) });
          floors = this._fromNeonPlan(building);
          this._raw = building;
          this._subscribe();
        } catch { /* NeonPlan ist nicht installiert */ }
        if (!floors?.length) { floors = this._fromAreas(); source = "raster"; this._raw = null; }
      }
      if (job !== this._job || this._editor?.showing) return;
      this._loads = (this._loads ?? 0) + 1;
      this._floors = this._withHouse(floors.length ? floors : this._fromAreas(), source === "haus" || (source === "plan" && this._config.ansicht !== "neonplan"));
      this._source = source;
      const want = String(this._config.etage ?? "").toLowerCase();
      const keep = this._floors.find((f) => f.id === this._floor?.id);
      this._floor = keep ?? this._floors.find((f) => f.name.toLowerCase() === want || f.id === want) ?? this._floors.find((f) => f.rooms.some((r) => r.walls)) ?? this._floors[0];
      if (this._floor?.outside && !keep) this._cam = { ...this._cam, ...this._home() };
      this._room = this._floor?.rooms.find((r) => r.id === this._room?.id) ?? null;
      this._link();
      this._tabs();
      this._refresh();
      this._resize();
      this._mountNeo();
    }

    /* ---------- Bearbeiten ---------- */

    _edit() {
      const plan = this._raw ?? { floors: this._floors.map((f) => ({ id: f.id, name: f.name, rooms: f.rooms.map((r) => ({ id: r.id, name: r.label, area_id: r.area, points: r.pts })) })) };
      this._leave();
      const ed = (this._editor = new Editor(this, plan));
      ed.open();
      if (this._source === "haus" && !this._raw.umgebung && !this._raw.dach) this._hass.callWS({ type: "neonplan3d/building/get" }).then(({ building }) => {
        const h = houseOf(building);
        if (this._editor !== ed || ed.doc.umgebung || (!h.umgebung && !h.dach)) return;
        ed.doc.dach = h.dach ?? ed.doc.dach; if (h.umgebung) ed.doc.umgebung = h.umgebung;
        ed.done(); ed.tell("Dach und Nachbarschaft habe ich aus NeonPlan übernommen. Mit „Speichern“ bleiben sie.", 8000);
      }).catch(() => {});
    }

    /** Zeigt den Entwurf in 3D, ohne zu speichern. */
    _preview(doc, id) {
      this._choice(false);
      const ed = this._editor;
      ed.showing = true;
      this._loads = (this._loads ?? 0) + 1;
      this._floors = this._withHouse(this._fromNeonPlan(copy(doc)), true, doc);
      if (!this._floors.length) { ed.showing = false; ed.dlg.showModal(); return ed.tell("Zeichne zuerst einen Raum.", 3000); }
      this._floor = this._floors.find((f) => f.id === id) ?? this._floors[0];
      this._room = null;
      this._link(); this._tabs(); this._refresh(); this._resize();
      const bar = document.createElement("div"), back = document.createElement("button"), save = document.createElement("button");
      bar.className = "draft";
      back.append(this._icon("mdi:arrow-left"), Object.assign(document.createElement("span"), { textContent: "Zurück zum Plan" })); back.setAttribute("aria-label", "Zurück zum Plan"); save.textContent = "Speichern"; save.className = "go";
      const tool = (icon, name, run) => { const b = document.createElement("button"); b.className = "tool"; b.append(this._icon(icon), Object.assign(document.createElement("span"), { textContent: name })); b.setAttribute("aria-label", name); b.setAttribute("aria-pressed", "false"); b.onclick = () => run(b); return b; };
      const brush = tool("mdi:format-paint", "Streichen", (b) => { const on = !this._brush; this._editMode(null); this._paintMode(on, b); });
      const stuff = tool("mdi:sofa", "Möbel", () => { const on = this._werk?.kind !== "stuff"; this._paintMode(false, brush); this._editMode(on ? "stuff" : null); });
      const wire = tool("mdi:transmission-tower", "Leitungen", () => { const on = this._werk?.kind !== "wire"; this._paintMode(false, brush); this._editMode(on ? "wire" : null); });
      this._tools = { stuff, wire };
      const away = () => { this._editMode(null); this._paintMode(false, brush); this._tools = null; bar.remove(); ed.showing = false; this._leave(); };
      back.onclick = () => { away(); ed.dlg.showModal(); ed.resize(); };
      save.onclick = () => { away(); ed.save(); };
      bar.append(back, brush, stuff, wire, save); bar.classList.toggle("eng", this._w < 640);
      this._card.append(bar);
      if (ed.paint) { ed.paint = false; this._paintMode(true, brush); }
      if (ed.tool) { const t = ed.tool, id = ed.greif; ed.tool = ed.greif = null; this._editMode(t); if (id && this._werk) { this._werk.look = true; this._editPick(id); } }
    }

    /* ---- Streichen in 3D ---- */

    _paintMode(on, button) {
      this._card.classList.toggle("malen", on); button.setAttribute("aria-pressed", String(on));
      this._paintBox?.remove(); this._paintBox = this._stroke = this._paintSync = this._mixSync = null;
      if (!on) { const was = this._brush; this._brush = null; return was ? this._fly(this._home()) : this._frame(); }
      const B = (this._brush = this._brushLast ??= { farbe: "#b98350", art: "latten", mode: "wand" }), el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; if (tag === "button") n.type = "button"; return n; };
      this._apart = false; this._spread = 0;
      const box = (this._paintBox = el("div", "paint")), hint = el("p"), colors = el("div", "farben"), arts = el("div", "zeile"), modes = el("div", "zeile"), own = el("button", "eigen"), mix = el("div", "mixer"), mine = el("span", "meine");
      const sync = () => {
        for (const b of colors.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.c === B.farbe));
        // Eigene Farben, die im Haus schon vorkommen, stehen gleich neben dem Farbrad
        const ed = this._editor.doc, had = [...new Set(JSON.stringify([ed.fassade, ed.dach?.farbe, ed.floors.map((f) => f.rooms.map((r) => [r.anstrich, r.boden?.farbe]))]).match(/#[0-9a-f]{6}/gi) ?? [])].filter((c) => !PAINTS.some(([p]) => p === c)).slice(-6).reverse();
        if (mine.dataset.k !== had.join()) { mine.dataset.k = had.join(); mine.replaceChildren(...had.map((c) => swatch(c, `Eigene Farbe ${c}`))); }
        for (const b of mine.children) b.setAttribute("aria-pressed", String(b.dataset.c === B.farbe));
        const free = !PAINTS.some(([c]) => c === B.farbe) && !had.includes(B.farbe); own.classList.toggle("an", free); own.setAttribute("aria-expanded", String(!mix.hidden)); this._mixSync?.();
        for (const b of arts.children) b.setAttribute("aria-pressed", String(b.dataset.k === B.art));
        for (const b of modes.children) if (b.dataset.k) b.setAttribute("aria-pressed", String(b.dataset.k === B.mode));
        const flat = B.mode === "boden", fa = B.boden; arts.hidden = flat; floors.hidden = natur.hidden = !flat;
        natur.setAttribute("aria-pressed", String(flat && !fa.farbe)); if (flat && !fa.farbe) for (const b of colors.querySelectorAll("button:not(.natur)")) b.setAttribute("aria-pressed", "false");
        for (const b of floors.children) if (b.dataset.k) b.setAttribute("aria-pressed", String(b.dataset.k === fa.art)); turn.lastChild.textContent = `Drehen, ${fa.winkel}°`; turn.hidden = ["beton", "teppich"].includes(fa.art); for (const b of [...floors.children, natur]) b.disabled = !B.raum; if (flat && !B.raum) for (const b of [...floors.children, natur]) b.setAttribute("aria-pressed", "false");
        hint.textContent = { boden: B.raum ? `${B.raum.name}: Wähle Art, Farbe und Richtung.` : "Tippe zuerst auf den Boden, den du ändern willst.", breite: "Ziehe auf der Wand nach links oder rechts. Gestrichen wird genau diese Breite, vom Boden bis zur Decke.", stueck: "Tippe auf ein Wandstück: Gestrichen wird nur bis zur nächsten Querwand.", wand: this._floor.outside ? "Tippe auf eine Wand, einen Giebel oder das Dach." : "Tippe auf eine Wand.", bereich: "Ziehe auf einer Wand ein Rechteck auf. Neben dem Haus ziehen dreht die Ansicht.", alles: this._floor.outside ? "Tippe auf das Haus: Alle Außenwände bekommen diese Farbe." : "Tippe auf eine Wand: Der ganze Raum bekommt diese Farbe.", weg: "Tippe auf eine Farbe, um sie zu entfernen." }[B.mode];
      };
      const use = (c) => { B.farbe = c; if (B.mode === "boden") { B.boden.farbe = c; clearTimeout(this._floorT); this._floorT = setTimeout(() => this._layFloor(), 180); } if (B.mode === "weg") B.mode = "wand"; sync(); }, swatch = (c, name) => { const b = el("button"); b.dataset.c = c; b.style.background = c; b.setAttribute("aria-label", name); b.title = name; b.onclick = () => use(c); return b; };
      own.append(this._icon("mdi:palette")); own.title = "Eigene Farbe mischen"; own.setAttribute("aria-label", own.title); own.onclick = () => { mix.hidden = !mix.hidden; sync(); };
      this._mixer(el, mix, () => B.farbe, use);
      colors.append(own, mine, ...PAINTS.map(([c, name]) => swatch(c, name)));
      B.boden ??= { art: "dielen", winkel: 0, farbe: null };
      const floors = el("div", "zeile"), natur = el("button", "natur", "Natur"); natur.title = "Übliche Farbe dieses Bodens"; natur.onclick = () => { B.boden.farbe = null; this._layFloor(); sync(); }; own.after(natur);
      for (const [k, [name]] of Object.entries(COATS)) { const b = el("button", "", name); b.dataset.k = k; b.onclick = () => { B.art = k; sync(); }; arts.append(b); }
      for (const [k, [name]] of Object.entries(FLOORS)) { const b = el("button", "", name); b.dataset.k = k; b.onclick = () => { B.boden.art = k; this._layFloor(); sync(); }; floors.append(b); }
      const turn = el("button", "dreh"); turn.append(this._icon("mdi:rotate-right"), el("span")); turn.onclick = () => { B.boden.winkel = (B.boden.winkel + 45) % 180; this._layFloor(); sync(); }; floors.append(turn);
      if (this._floor.outside && B.mode === "boden") B.mode = "wand"; B.raum = null;
      for (const [k, name] of [["stueck", "Nur dieses Stück"], ["breite", "Breite ziehen"], ["wand", "Ganze Wand"], ["bereich", "Bereich"], ["alles", this._floor.outside ? "Ganzes Haus" : "Ganzer Raum"], ...(this._floor.outside ? [] : [["boden", "Boden"]]), ["weg", "Entfernen"]]) { const b = el("button", "", name); b.dataset.k = k; b.onclick = () => { B.mode = k; B.raum = null; sync(); }; modes.append(b); }
      const undo = el("button", "", "Rückgängig"); undo.onclick = () => { if (this._editor.pos > (B.from ?? 0)) { this._editor.step(-1); this._repaint(); const r = B.raum && this._editor.doc.floors.flatMap((f) => f.rooms).find((q) => q.id === B.raum.id); if (r) B.boden = { art: floorKind(r.floor_material, r.boden), winkel: r.boden?.winkel ?? 0, farbe: r.boden?.farbe ?? null }; sync(); } }; B.from = this._editor.pos; modes.append(undo);
      box.append(hint, colors, mix, arts, floors, modes); box.classList.toggle("seite", this._w > 860); this._card.append(box); this._paintSync = sync; sync(); this._fly(this._floor.outside ? { pitch: 0.36 } : {});
    }
    /** Farbmischer mit drei Reglern und einem Feld für den Farbcode; läuft überall gleich, auch in der Mac-App. */
    _mixer(el, box, get, set) {
      box.hidden = true; let H = 30, S = 50, L = 50, last = "";
      const toHex = () => { const s = S / 100, l = L / 100, a = s * Math.min(l, 1 - l), f = (n) => { const k = (n + H / 30) % 12; return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, "0"); }; return `#${f(0)}${f(8)}${f(4)}`; };
      const from = (c) => { const [r, g, b] = hex(c), hi = Math.max(r, g, b), lo = Math.min(r, g, b), d = hi - lo; L = ((hi + lo) / 2) * 100; if (d > 0.002) { S = (d / (1 - Math.abs(hi + lo - 1) || 1)) * 100; H = ((hi === r ? (g - b) / d + 6 : hi === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60) % 360; } else S = 0; };
      const code = el("input", "code"), show = el("i"), rows = [["Farbton", 360, () => H, (v) => (H = v), () => `linear-gradient(90deg,${[0, 60, 120, 180, 240, 300, 360].map((h) => `hsl(${h} 80% 55%)`).join()})`], ["Kräftigkeit", 100, () => S, (v) => (S = v), () => `linear-gradient(90deg,hsl(${H} 0% ${L}%),hsl(${H} 100% ${L}%))`], ["Helligkeit", 100, () => L, (v) => (L = v), () => `linear-gradient(90deg,#000,hsl(${H} ${S}% 50%),#fff)`]].map(([name, max, read, write, track]) => {
        const l = el("label"), r = el("input"); r.type = "range"; r.min = 0; r.max = max; r.step = 1; r.setAttribute("aria-label", name); l.append(el("span", "", name), r); r.oninput = () => { write(+r.value); last = toHex(); set(last); }; box.append(l);
        return () => { r.value = Math.round(read()); r.style.setProperty("--t", track()); };
      });
      code.type = "text"; code.maxLength = 7; code.spellcheck = false; code.autocapitalize = "off"; code.setAttribute("aria-label", "Farbcode"); for (const t of ["keydown", "keyup", "keypress"]) code.addEventListener(t, (e) => { e.stopPropagation(); if (t === "keydown" && e.key === "Enter") code.blur(); });
      code.oninput = () => { const m = code.value.trim().match(/^#?([0-9a-f]{6}|[0-9a-f]{3})$/i); code.classList.toggle("falsch", !m && code.value.length > 6); if (m) set(`#${(m[1].length === 3 ? [...m[1]].map((q) => q + q).join("") : m[1]).toLowerCase()}`); };
      code.onblur = () => { code.value = get(); code.classList.remove("falsch"); };
      const foot = el("div", "fuss"); foot.append(show, el("span", "", "Farbcode"), code); box.append(foot);
      this._mixSync = () => { const c = get(); if (c !== last) { from(c); last = c; } rows.forEach((f) => f()); show.style.background = c; if (this.shadowRoot.activeElement !== code) code.value = c; };
    }
    /** Baut die Vorschau nach einem Pinselstrich neu, ohne die Kamera zu bewegen. */
    _repaint() {
      const ed = this._editor, id = this._floor.id;
      this._loads = (this._loads ?? 0) + 1;
      this._floors = this._withHouse(this._fromNeonPlan(copy(ed.doc)), true, ed.doc);
      this._floor = this._floors.find((f) => f.id === id) ?? this._floors[0];
      this._built = null; this._link(); this._tabs(); this._refresh(); this._frame();
    }
    /** Die vorderste sichtbare Fläche unter einem Bildpunkt; ein fester Partner erlaubt auch Punkte neben der Wand. */
    _face(p, only) {
      const ax = this._axes(), a = (p[0] - this._cam.ox) / ax.F, b = -(p[1] - this._cam.oy) / ax.F, d = [0, 1, 2].map((i) => ax.f[i] + ax.r[i] * a + ax.u[i] * b), out = this._floor.outside;
      let best = null;
      for (const f of only ? [only] : this._scene?.faces ?? []) {
        const dn = d[0] * f.n[0] + d[1] * f.n[1] + d[2] * f.n[2]; if (dn > -1e-4) continue;
        if (f.poly) {
          const o = f.poly[0], t = ((o[0] - ax.at[0]) * f.n[0] + (o[1] - ax.at[1]) * f.n[1] + (o[2] - ax.at[2]) * f.n[2]) / dn; if (t < 0.1 || (best && t > best.t)) continue;
          const q = d.map((v, i) => ax.at[i] + v * t), k = f.n.map(Math.abs).indexOf(Math.max(...f.n.map(Math.abs))), flat = (v) => v.filter((_, i) => i !== k);
          if (inside(flat(q), f.poly.map(flat))) best = { f, t };
          continue;
        }
        if ((f.side === "a") !== !!out) continue;
        const t = ((f.o[0] - ax.at[0]) * f.n[0] + (f.o[1] - ax.at[2]) * f.n[2]) / dn; if (t < 0.1 || (best && t > best.t)) continue;
        const q = d.map((v, i) => ax.at[i] + v * t), s = (q[0] - f.o[0]) * f.u[0] + (q[2] - f.o[1]) * f.u[1], y = q[1] - f.y0;
        if (only || (s > f.s0 - 0.12 && s < f.s1 + 0.12 && y > -0.05 && y < f.H + 0.02)) best = { f, t, s: clamp(s, f.s0, f.s1), y: clamp(y, 0, f.H) };
      }
      return best;
    }
    _coat(hit, rect) {
      const ed = this._editor, doc = ed.doc, B = this._brush, { f } = hit, paint = { farbe: B.farbe, art: B.art }, gone = B.mode === "weg", rooms = doc.floors.flatMap((q) => q.rooms), room = rooms.find((r) => r.id === f.room);
      if (f.dach) { doc.dach ??= { type: "gable", pitch: 30, overhang: 0.5, pv: [] }; if (gone) delete doc.dach.farbe; else doc.dach.farbe = B.farbe; }
      else if (B.mode === "alles" && this._floor.outside) { doc.fassade = { ...paint }; for (const r of rooms) for (const k of Object.keys(r.anstrich ?? {})) { if (r.anstrich[k].a) r.anstrich[k].a = r.anstrich[k].a.filter((q) => q.x); if (!r.anstrich[k].a?.length) delete r.anstrich[k].a; } }
      else if (f.giebel !== undefined) { const F = (doc.fassade ??= {}), G = (F.giebel ??= {}); if (gone) delete G[f.giebel]; else G[f.giebel] = paint; if (!Object.keys(G).length) delete F.giebel; if (!Object.keys(F).length) delete doc.fassade; }
      else if (room) {
        const set = (i, job) => { const all = (room.anstrich ??= {}), W = (all[i] ??= {}), L = job(W[f.side] ?? []); if (L.length) W[f.side] = L; else delete W[f.side]; if (!Object.keys(W).length) delete all[i]; if (!Object.keys(all).length) delete room.anstrich; };
        if (B.mode === "stueck" && !rect && !gone) { const x = [cm(f.s0), cm(f.s1)]; set(f.edge, (L) => [...L.filter((q) => !q.x || q.x[0] < x[0] - 0.03 || q.x[1] > x[1] + 0.03).slice(-14), { ...paint, x, y: [0, 9] }]); }
        else if (rect) set(f.edge, (L) => [...L.slice(-14), { ...paint, ...rect }]);
        else if (gone) set(f.edge, (L) => { const i = L.findLastIndex((q) => q.x && hit.s >= q.x[0] && hit.s <= q.x[1] && hit.y >= q.y[0] && hit.y <= q.y[1]), j = i >= 0 ? i : L.findIndex((q) => !q.x); return L.filter((_, k) => k !== j); });
        else if (B.mode === "alles") room.points.forEach((_, i) => set(i, (L) => [paint, ...L.filter((q) => q.x)]));
        else set(f.edge, () => [paint]);
      }
      ed.done(); if (this._paintBox && !this._paintBox.classList.contains("seite")) this._paintBox.querySelector(".mixer").hidden = true; this._repaint(); this._paintSync?.();
    }
    /** Legt den gewählten Boden in den angetippten Raum; ohne Punkt in den zuletzt angetippten. */
    _layFloor(at) {
      const ed = this._editor, B = this._brush, f = ed.doc.floors.find((q) => q.id === this._floor.id) ?? ed.doc.floors[this._floors.filter((q) => !q.outside).indexOf(this._floor)]; if (!B) return;
      const room = at ? f?.rooms.find((r) => r.points?.length > 2 && inside(at, r.points)) : f?.rooms.find((r) => r.id === B.raum?.id); if (!room) return;
      if (at) { B.raum = { id: room.id, name: this._floor.rooms.find((r) => r.id === room.id)?.label ?? room.name ?? "Raum" }; B.boden = { art: floorKind(room.floor_material, room.boden), winkel: room.boden?.winkel ?? 0, farbe: room.boden?.farbe ?? null }; if (B.boden.farbe) B.farbe = B.boden.farbe; this._frame(); }
      else { setFloor(room, B.boden.art, B.boden.winkel, B.boden.farbe); ed.done(); this._repaint(); }
      this._paintSync?.();
    }
    /** Beginnt, zieht und beendet ein Rechteck auf einer Wand. */
    _strokeTo(p, phase) {
      if (phase === 0) { const h = this._face(p); if (!h || h.f.poly) return false; 
        // Über Querwände hinweg: alle Stücke derselben Wand gehören zusammen
        const all = this._scene.faces.filter((f) => !f.poly && f.room === h.f.room && f.edge === h.f.edge && f.side === h.f.side && f.lift === h.f.lift && Math.abs(f.y0 - h.f.y0) < 0.01 && Math.abs(f.o[0] - h.f.o[0]) + Math.abs(f.o[1] - h.f.o[1]) < 0.15), f = { ...h.f, s0: Math.min(...all.map((q) => q.s0)), s1: Math.max(...all.map((q) => q.s1)), snap: all.flatMap((q) => [q.s0, q.s1]) };
        this._stroke = { f, a: [h.s, h.y], b: [h.s, h.y], tall: this._brush.mode === "breite" }; return true; }
      const S = this._stroke; if (!S) return false;
      const h = this._face(p, S.f); if (h) { const near = (v, lo, hi) => (v - lo < 0.12 ? lo : hi - v < 0.12 ? hi : Math.round(v * 20) / 20); const wide = (v) => S.f.snap.find((q) => Math.abs(q - v) < 0.12) ?? near(v, S.f.s0, S.f.s1); S.b = [wide(h.s), S.tall ? S.f.H : near(h.y, 0, S.f.H)]; S.c = [wide(S.a[0]), S.tall ? 0 : near(S.a[1], 0, S.f.H)]; }
      if (phase === 2) {
        this._stroke = null; const c = S.c ?? S.a, x = [c[0], S.b[0]].sort((q, r) => q - r), y = [c[1], S.b[1]].sort((q, r) => q - r);
        if (x[1] - x[0] > 0.1 && y[1] - y[0] > 0.1) this._coat({ f: S.f }, { x: x.map(cm), y: S.tall ? [0, 9] : y.map(cm) });
      }
      this._fx();
      return true;
    }
    _strokeFx(g, at) {
      const { f, b } = this._stroke, a = this._stroke.c ?? this._stroke.a, P = (s, y) => at([f.o[0] + f.u[0] * s, f.y0 + y, f.o[1] + f.u[1] * s]), q = [P(a[0], a[1]), P(b[0], a[1]), P(b[0], b[1]), P(a[0], b[1])];
      g.beginPath(); q.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]))); g.closePath(); g.globalAlpha = 0.6; g.fillStyle = this._brush.farbe; g.fill(); g.globalAlpha = 1; g.lineWidth = 2; g.strokeStyle = "#fff"; g.stroke();
      const text = `${Math.abs(b[0] - a[0]).toLocaleString("de-DE", { maximumFractionDigits: 2 })} × ${Math.abs(b[1] - a[1]).toLocaleString("de-DE", { maximumFractionDigits: 2 })} m`, m = [(q[0][0] + q[2][0]) / 2, Math.min(...q.map((p) => p[1])) - 12]; g.font = "600 13px Roboto,system-ui,sans-serif"; g.textAlign = "center"; g.lineWidth = 4; g.strokeStyle = "rgba(5,8,18,.85)"; g.strokeText(text, m[0], m[1]); g.fillStyle = "#fff"; g.fillText(text, m[0], m[1]);
    }

    /** Legt den Plan in der Konfiguration dieser Karte ab, also im Dashboard. */
    async _savePlan(doc) {
      let haus = await packPlan(tidyPlan(doc)); const kept = await storeModels(this._hass, haus, (t) => this._editor?.tell(t));
      if (kept) haus = kept.plan;
      else if (Object.values(haus.modelle ?? {}).some((m) => m.v === 5)) throw new Error("Ein Teil der Modelle ist gerade nicht erreichbar. Warte kurz und speichere noch einmal.");
      else haus = await packPlan(haus, ROOM);
      if (JSON.stringify(haus).length > ROOM) throw new Error("Der Plan ist zu groß: Home Assistant nimmt höchstens 4 MB an. Entferne ein paar Modelle oder Fotos.");
      const first = location.pathname.split("/")[1], url_path = !first || first === "lovelace" ? null : first, found = [];
      let config;
      try { config = copy(await this._hass.callWS({ type: "lovelace/config", url_path, force: true })); } catch { throw new Error("Dieses Dashboard lässt sich nicht lesen. Sichere den Plan unter „Mehr“ als Datei."); }
      (function look(v) { if (!v || typeof v !== "object") return; if (v.type === "custom:raumblick-card") found.push(v); Object.values(v).forEach(look); })(config);
      const plain = (c) => JSON.stringify({ ...c, haus: null }), mine = found.find((c) => plain(c) === plain(this._config)) ?? (found.length === 1 ? found[0] : null);
      if (!mine) throw new Error("Die Karte wurde im Dashboard nicht gefunden. Lade die Seite neu oder sichere den Plan unter „Mehr“ als Datei.");
      haus.raumblick = VERSION;
      mine.haus = haus;
      if (haus.strom !== undefined) delete mine.strom; // was im Editor eingestellt ist, gilt
      if (haus.stil) delete mine.stil;
      if (new Blob([JSON.stringify(config)]).size > 4.15e6) throw new Error("Dieses Dashboard ist zusammen mit dem Plan zu groß: Home Assistant nimmt höchstens 4 MB an. Entferne ein paar Modelle oder lege Raumblick in ein eigenes Dashboard.");
      try { await this._hass.callWS({ type: "lovelace/config/save", url_path, config }); } catch (err) { throw new Error(`Home Assistant hat das Speichern abgelehnt: ${err.message ?? err.code ?? "unbekannter Grund"}`); }
      if (kept) { sweepModels(this._hass, url_path ?? "lovelace", kept.used); shelf.tidy(new Set(kept.used.map((m) => m.ref))); }
      this._config = { ...this._config, haus };
      if (haus.strom !== undefined) delete this._config.strom;
      if (haus.stil) delete this._config.stil;
      this._editor = null;
      this._unsub?.then((stop) => stop?.()).catch(() => {});
      this._unsub = null;
      await this._load();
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
      if (this._unsub || this._config?.grundriss || this._config?.haus || !this._hass?.connection?.subscribeMessage) return;
      const plan = this._config?.plan;
      let first = true;
      this._unsub = this._hass.connection.subscribeMessage(() => { if (first) first = false; else this._load(); },
        { type: "neonplan3d/building/subscribe", ...(plan && plan !== "main" ? { plan } : {}) });
      this._unsub.catch(() => {});
      setTimeout(() => { first = false; }, 1500);
    }

    /* ---------- Grundriss ---------- */

    _fromNeonPlan(b) {
      const lights = (m) => [...new Set(Object.entries(m).filter(([k, v]) => k !== "schalter" && typeof v === "string" && /^light\./.test(v)).map(([, v]) => v))];
      return (b?.floors ?? []).map((f) => {
        const rooms = (f.rooms ?? []).filter((r) => r.points?.length > 2).map((r) => ({
          id: r.id, name: r.name, area: r.area_id, pts: r.points, walls: true, floor: r.floor_material, boden: r.boden, wand: r.wand, schild: r.schild, anstrich: r.anstrich, heights: r.wall_heights ?? [],
          hidden: r.hidden ?? [], ohne: r.ohne ?? [], extra: r.panel ?? [], openings: (f.openings ?? []).filter((o) => o.room_id === r.id && !o.wall).map((o) => ({ ...o })),
        }));
        this._shareWalls(rooms);
        const outside = (f.outdoor ?? []).filter((o) => o.area_id && o.points?.length > 2).map((o) => ({
          id: o.id, name: o.name || null, area: o.area_id, pts: o.points, walls: false, heights: [], hidden: o.hidden ?? [], extra: o.panel ?? [], openings: [],
        }));
        return {
          id: f.id,
          name: f.name || "Etage",
          elevation: f.elevation, height: f.height ?? 2.6,
          rooms: [...rooms, ...outside],
          free: (f.walls ?? []).filter((w) => w.a && w.b).map((w) => ({ a: w.a, b: w.b, h: Math.min(w.height ?? 2.5, 2.5), t: w.thickness ?? 0.1, farbe: w.farbe })),
          spots: [
            ...(f.placements ?? []).map((p) => ({ id: p.entity_id, x: p.x, z: p.z, y: p.y, type: { floor: "lamp_floor", table: "lamp_table", wall: "lamp_wall" }[p.mount] })),
            ...(f.furniture ?? []).flatMap((m) => lights(m).map((id) => ({ id, x: m.x, z: m.z, y: m.mount_y, w: m.w, h: m.h, type: m.type, rot: ((m.rotation || 0) * Math.PI) / 180, ...(m.neigung ? { tilt: (m.neigung * Math.PI) / 180 } : {}) }))),
          ],
          marks: (f.placements ?? []).filter((p) => p.entity_id && !p.entity_id.startsWith("light.")).map((p) => ({ id: p.entity_id, x: p.x, y: p.y ?? undefined, z: p.z, name: p.name, strom: p.strom, room: rooms.find((r) => inside([p.x, p.z], r.pts)) ?? rooms.find((r) => [[0.3, 0], [-0.3, 0], [0, 0.3], [0, -0.3]].some(([a, c]) => inside([p.x + a, p.z + c], r.pts))) ?? null })).concat((f.furniture ?? []).filter((m) => m.strom).map((m) => ({ id: m.strom, strom: m.strom, thing: true, name: m.name || KIND[m.type]?.[0], x: m.x, y: (m.mount_y ?? 0) + Math.min(m.h, 2.2) + 0.15, z: m.z, room: rooms.find((r) => inside([m.x, m.z], r.pts)) ?? null }))),
          boxes: (f.furniture ?? []).filter((m) => m.w > 0 && m.d > 0 && m.h > 0 && !m.show_if && !/^(lamp_|led_)/.test(m.type) && rooms.some((r) => inside([m.x, m.z], r.pts)))
            .map((m) => ({ type: m.type, geraet: m.geraet, x: m.x, y: m.mount_y ?? 0, z: m.z, w: m.w, d: m.d, h: m.h, rot: ((m.rotation || 0) * Math.PI) / 180, ...(m.neigung ? { tilt: (m.neigung * Math.PI) / 180 } : {}), farbe: m.farbe ?? m.foto?.farbe, flaechen: m.flaechen, foto: m.foto, modell: isOpen(b.modelle?.[m.modell]) ? b.modelle[m.modell] : b.modelle?.[m.modell]?.v === 5 ? null : b.modelle?.[m.modell] })),
        };
      }).filter((f) => f.rooms.length);
    }

    /** Zwei Räume teilen sich eine Wand: Türen, Fenster und offene Stücke des einen gelten auch für den anderen. */
    _shareWalls(rooms) {
      const edge = (r, i) => {
        const a = r.pts[i], b = r.pts[(i + 1) % r.pts.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        return { a, len, u: [(b[0] - a[0]) / len, (b[1] - a[1]) / len], b };
      };
      rooms.forEach((r) => r.openings.forEach((o) => { o.of = r; }));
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
      this._watch = this._floors.flatMap((f) => (f.marks ?? []).map((m) => m.id)).filter(Boolean).concat("sun.sun");
      this._linked = (this._linked ?? 0) + 1;
      const meters = (this._meters = findMeters(this._hass)), powerOf = (id) => (id && states[id]?.attributes.device_class === "power" ? id : meters.get(entities[id]?.device_id)?.power ?? null), meterName = new Map([...meters.values()].map((m) => [m.power, m.name]));
      this._strom = this._editor?.showing ? !!this._editor.doc.strom : (this._mine().werte ?? this._config.strom ?? this._raw?.strom ?? false);
      // Ein platziertes Messgerät zählt in dem Raum, in dem es steht
      const metered = new Map();
      for (const f of this._floors) for (const m of f.marks ?? []) { if (m.sun) continue; m.power = m.strom ?? powerOf(m.id); if (m.power && m.room) metered.set(m.power, m.room); }
      for (const f of this._floors) for (const p of f.spots) { const w = (p.power = powerOf(p.id)), r = w && !metered.has(w) && f.rooms.find((q) => inside([p.x, p.z], q.pts)); if (r) metered.set(w, r); }
      // Einstellungen aus dem Editor: Wandschalter einer Lampe und womit sie ausgeht
      const wired = new Map();
      for (const f of (this._editor?.showing ? this._editor.doc : this._raw)?.floors ?? []) for (const m of f.furniture ?? []) if (m.entity && (m.schalter || m.aus)) wired.set(m.entity, { ...wired.get(m.entity), ...pick(m, ["schalter", "aus"]) });
      this._feed = new Map();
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
          // von Hand zugeordnete Räume heißen wie ihr Bereich ("Raum 1" -> "Gästezimmer")
          const mapped = given.some(([k]) => k === (room.name ?? "").toLowerCase() || k === room.id);
          room.label = (mapped && area?.name) || room.name || area?.name || "Raum";
          room.mid ??= centroid(room.pts);
          const entries = byArea[area?.area_id] ?? [];
          const free = (id) => !hide.has(id) && !room.hidden.includes(id) && states[id];
          const auto = entries.filter((e) => !e.hidden && !e.entity_category && free(e.entity_id) && (home.has(e.entity_id) ? home.get(e.entity_id).has(room) : main.get(area.area_id).r === room));
          const placed = floor.spots.filter((s) => inside([s.x, s.z], room.pts)).map((s) => s.id);
          const more = [...room.extra, ...room.openings.map((o) => o.cover).filter((id) => id && id !== "-"), ...(this._config.zusatz?.[area?.area_id] ?? []), ...placed.filter((id) => DOMAINS.includes(domainOf(id)) || domainOf(id) === "switch")];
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
          // Hue-Räume mit nur einer Lampe sind dasselbe Licht noch einmal: die platzierte Hälfte bleibt, sonst die Lampe
          for (const g of [...room.items]) {
            const m = states[g]?.attributes.is_hue_group ? [...(states[g].attributes.entity_id ?? [])] : [];
            if (m.length === 1 && room.items.includes(m[0])) { const drop = placed.includes(g) && !placed.includes(m[0]) ? m[0] : g; room.items = room.items.filter((id) => id !== drop); }
          }
          // Wandschalter und die Lampen, denen er den Strom gibt, werden zusammen bedient
          const words = (id) => (states[id]?.attributes.friendly_name ?? "").toLowerCase().split(/[^a-z0-9äöüß]+/).filter((w) => w.length > 2 && !/^(licht|lampe|schalter|light|switch|eve|hue)$/.test(w));
          const bulbs = room.items.filter((id) => domainOf(id) === "light" && !room.feeds.has(id)), autoFeed = (id) => {
            if (entities[id]?.platform !== "hue" || !room.feeds.size) return null;
            const all = [...room.feeds]; if (all.length === 1) return all[0];
            const own = new Set(words(id)), fit = all.filter((f) => words(f).some((w) => own.has(w)));
            return fit.length === 1 ? fit[0] : null;
          };
          for (const id of bulbs) { const w = wired.get(id) ?? {}, sw = w.schalter === "-" ? null : w.schalter && states[w.schalter] ? w.schalter : autoFeed(id); if (sw && sw !== id) this._feed.set(id, { sw, aus: w.aus }); }
          const used = new Set(bulbs.map((id) => this._feed.get(id)?.sw).filter(Boolean)), members = (id) => (states[id].attributes.is_hue_group ? [...(states[id].attributes.entity_id ?? [])] : [id]);
          // Hängen mehrere Lampen an einem Schalter, bleibt er an: So reagieren sie weiter auf Bewegungsmelder und Apps
          for (const sw of used) { const own = bulbs.filter((id) => this._feed.get(id)?.sw === sw), many = new Set(own.flatMap(members)).size > 1; for (const id of own) this._feed.get(id).aus ??= many ? "lampe" : "strom"; }
          room.items = room.items.filter((id) => !used.has(id));
          for (const sw of used) room.feeds.delete(sw);
          this._watch.push(...used);
          room.scenes = auto.map((e) => e.entity_id).filter((id) => domainOf(id) === "scene");
          const temps = auto.map((e) => e.entity_id).filter((id) => domainOf(id) === "sensor" && states[id].attributes.device_class === "temperature");
          room.temp = temps.length && temps.length <= 2 ? temps[0] : null;
          room.air = auto.map((e) => e.entity_id).find((id) => domainOf(id) === "sensor" && states[id].attributes.device_class === "carbon_dioxide") ?? null;
          room.contacts = auto.map((e) => e.entity_id).filter((id) => domainOf(id) === "binary_sensor" && ["window", "door", "garage_door"].includes(states[id].attributes.device_class));
          const lamps = room.items.filter((id) => domainOf(id) === "light" && !room.feeds.has(id));
          const size = Math.min(...[0, 1].map((k) => Math.max(...room.pts.map((p) => p[k])) - Math.min(...room.pts.map((p) => p[k]))));
          room.lights = lamps.filter((id) => { const m = members(id); return !states[id].attributes.is_hue_group || !m.length || !m.every((q) => lamps.includes(q)); });
          // Wer im Editor den Wandschalter als Lampe gesetzt hat, meint die Lampe daran
          const stand = new Map(); for (const id of [...lamps].sort((a, b) => members(b).length - members(a).length)) { const sw = this._feed.get(id)?.sw; if (sw && !stand.has(sw)) stand.set(sw, id); }
          const isSpot = (q, id) => (q.id === id || stand.get(q.id) === id) && inside([q.x, q.z], room.pts);
          room.power = new Map();
          const count = (id, name) => { if (id && !room.power.has(id) && (metered.get(id) ?? room) === room) room.power.set(id, name ?? meterName.get(id) ?? states[id]?.attributes.friendly_name ?? id); };
          for (const m of floor.marks ?? []) if (m.room === room) count(m.power, m.name);
          for (const id of room.items) count(powerOf(id));
          if (area && main.get(area.area_id).r === room) for (const m of meters.values()) if (m.area === area.area_id && !hide.has(m.power)) count(m.power);
          this._watch.push(...room.power.keys());
          const put = new Set(lamps.filter((id) => floor.spots.some((q) => isSpot(q, id))));
          room.autoIds = lamps;
          const own = autoLamps(lamps, put, room.ohne ?? [], states);
          room.lamps = lamps.flatMap((id) => {
            if (put.has(id)) return floor.spots.filter((q) => isSpot(q, id)).map((q) => ({ id, x: q.x, z: q.z, spot: q }));
            const i = own.indexOf(id);
            if (i < 0) return [];
            const [x, z] = autoSpot(i, own.length, room.pts, room.mid);
            return [{ id, x, z }];
          });
          this._watch.push(...room.items, ...room.scenes, ...room.contacts, ...(room.temp ? [room.temp] : []), ...(room.air ? [room.air] : []), ...room.items.flatMap((id) => states[id].attributes.is_hue_group ? states[id].attributes.entity_id ?? [] : []));
        }
      }
      this._linkHoles();
      this._linkLive();
      if (this._room) this._openPanel(); else if (this._topic === "geraet") this._hass.states[this._one?.id] ? this._openTopic("geraet") : this._leave(); else if (this._topic) this._live[this._topic] || this._topic === "energie" || this._topic === "haushalt" || this._topic === "licht" ? this._openTopic(this._topic) : this._leave();
    }

    /** Verknüpft Türen und Fenster mit Sensoren und Jalousien: aus dem Editor, sonst nach Namen und Lage. */
    _linkHoles() {
      const { states } = this._hass, plain = (t) => (t ?? "").toLowerCase().replace(/(schiebe|haus|zimmer)?t[uü](e)?r(e|kontakt|sensor)?\b|fenster|kontakt|contact|sensor|zustand|offen/g, " ").replace(/[^a-z0-9äöüß]+/g, " ").trim();
      const kind = { door: "door", window: "window", garage_door: "garage", opening: "door" }, sensors = Object.values(states).filter((q) => domainOf(q.entity_id) === "binary_sensor" && kind[q.attributes.device_class]);
      this._holeAt = [];
      for (const f of this._floors) if (!f.outside) {
        const by = new Map();
        for (const r of f.rooms) for (const o of r.openings) if (o.type !== "gap" && o.id) {
          if (!by.has(o.id)) { const a = r.pts[o.edge], b = r.pts[(o.edge + 1) % r.pts.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; by.set(o.id, { o, all: [], rooms: [], u: [(b[0] - a[0]) / l, (b[1] - a[1]) / l], x: a[0] + ((b[0] - a[0]) * o.offset) / l, z: a[1] + ((b[1] - a[1]) * o.offset) / l }); }
          by.get(o.id).all.push(o); by.get(o.id).rooms.push(r);
        }
        const set = (h, key, id) => h.all.forEach((o) => { o[key] = id; }), taken = new Set([...by.values()].flatMap((h) => [h.o.contact, h.o.cover]));
        for (const r of f.rooms) for (const type of ["door", "window", "garage"]) {
          const holes = [...by.values()].filter((h) => h.rooms.includes(r) && h.o.type === type), name = plain(r.label);
          const hit = holes.length === 1 && !holes[0].o.contact && name ? sensors.find((q) => kind[q.attributes.device_class] === type && !taken.has(q.entity_id) && plain(q.attributes.friendly_name) === name) : null;
          if (hit) { set(holes[0], "contact", hit.entity_id); taken.add(hit.entity_id); }
        }
        for (const m of f.marks ?? []) if (domainOf(m.id ?? "") === "cover" && !taken.has(m.id)) {
          const h = [...by.values()].filter((q) => q.o.type !== "door" && !q.o.cover).map((q) => ({ q, d: Math.hypot(q.x - m.x, q.z - m.z) })).sort((a, b) => a.d - b.d)[0];
          if (h && h.d < 0.9) { set(h.q, "cover", m.id); taken.add(m.id); }
        }
        for (const h of by.values()) {
          for (const key of ["contact", "cover"]) if (h.o[key] === "-" || (h.o[key] && !states[h.o[key]])) set(h, key, null);
          if (h.o.contact) for (const r of h.rooms) if (!r.contacts.includes(h.o.contact)) r.contacts.push(h.o.contact);
          if (h.o.contact || h.o.cover) { this._holeAt.push({ f, ...h }); this._watch.push(...[h.o.contact, h.o.cover].filter(Boolean)); }
        }
      }
    }

    /** Soll-Zustand einer Öffnung: auf (0 … 1), zu = heruntergelassene Jalousie (0 … 1), an = laut Sensor offen. */
    _holeGoal(o) {
      const st = this._hass.states, c = st[o.contact], b = st[o.cover], known = ok(c);
      const open = known ? ((c.state === "on") !== !!o.contact_invert ? 1 : 0) : o.type === "door" ? { offen: 1, zu: 0 }[o.stand] ?? 0.6 : 0;
      let pos = !ok(b) ? 100 : b.attributes.current_position ?? (b.state === "closed" ? 0 : 100);
      if (o.position_inverted) pos = 100 - pos;
      return { auf: open, zu: ok(b) ? 1 - pos / 100 : 0, an: known && open === 1 };
    }

    /** Bewegt Türen und Jalousien sanft zu ihrem Soll; gibt zurück, ob noch etwas in Bewegung ist. */
    _moveHoles() {
      const now = (this._holeNow ??= new Map()); let busy = false;
      for (const p of this._scene.parts) if (p.mv) {
        const o = p.mv.hole, g = this._holeGoal(o), was = now.get(o.id);
        if (was?.stamp === this._stamp) continue;
        const go = (a, b) => { const v = Math.abs(b - a) < 0.012 ? b : a + (b - a) * 0.14; if (v !== b) busy = true; return v; };
        now.set(o.id, { auf: was ? go(was.auf, g.auf) : g.auf, zu: was ? go(was.zu, g.zu) : g.zu, an: g.an, stamp: this._stamp });
      }
      return busy;
    }

    _rank(room, id) {
      return (this._gone(id) ? 100 : 0) + (room.feeds.has(id) ? 10 : 0) + DOMAINS.concat("switch", "input_boolean").indexOf(domainOf(id));
    }

    /** Nicht erreichbar. Eine Lampe ohne Strom vom Wandschalter ist nur aus. */
    _gone(id) {
      const f = this._feed?.get(id);
      if (!f || this._dead(f.sw)) return this._dead(id);
      const s = this._hass.states[f.sw];
      if (!this._hass.states[id]) return true;
      return s.state === "on" && this._dead(id) && !this._soon.has(id) && Date.now() - new Date(s.last_changed ?? 0) > 45e3;
    }

    _dead(id) {
      const st = this._hass.states[id];
      if (!st || st.state === "unavailable") return true;
      const members = st.attributes.is_hue_group && st.attributes.entity_id;
      return !!members?.length && members.every((m) => this._hass.states[m]?.state === "unavailable");
    }

    _isOn(id) {
      if (this._gone(id)) return false;
      const w = this._wait.get(id);
      if (w) return w.on;
      const f = this._feed?.get(id), sw = f && this._hass.states[f.sw]?.state;
      if (sw === "off" || (sw === "on" && this._dead(id))) return false;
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

    /** Lampe einschalten oder einstellen; gibt ihr vorher Strom, falls der Wandschalter aus ist. */
    _light(id, data = {}) {
      const f = this._feed?.get(id);
      if (!f || this._dead(f.sw) || (this._hass.states[f.sw].state === "on" && !this._dead(id) && !this._soon.has(id))) return this._call("light", "turn_on", id, data);
      const token = {}, before = this._soon.get(id), end = () => { if (this._wait.get(id)?.token !== token) return; this._wait.delete(id); this._soon.delete(id); this._refresh(); };
      const mine = [...this._soon.keys()].some((q) => this._feed.get(q)?.sw === f.sw);
      this._soon.set(id, { data: { ...before?.data, ...data }, at: 0 });
      this._wait.set(id, { on: true, token });
      setTimeout(end, 30000);
      this._refresh();
      if (this._hass.states[f.sw].state !== "on" && !mine) return this._call(domainOf(f.sw), "turn_on", f.sw)?.catch?.(end);
    }

    /** Sobald die Lampe nach dem Einschalten erreichbar ist, bekommt sie die gewünschte Einstellung. */
    _ready() {
      for (const [id, job] of this._soon) {
        const f = this._feed.get(id), s = this._hass.states[id], m = s?.attributes.is_hue_group ? [...(s.attributes.entity_id ?? [])] : [];
        if (job.at || !f || this._hass.states[f.sw]?.state !== "on" || this._dead(id) || m.some((q) => this._dead(q))) continue;
        // kurz warten: Eine Automation auf den Schalter stellt die Lampe oft im selben Moment
        job.at = setTimeout(() => {
          if (this._soon.get(id) !== job) return;
          this._soon.delete(id);
          if (Object.keys(job.data).length || this._hass.states[id]?.state !== "on") this._call("light", "turn_on", id, job.data)?.catch?.(() => {});
          setTimeout(() => { if (!this._soon.has(id)) { this._wait.delete(id); this._refresh(); } }, 1500);
        }, 900);
      }
    }

    _set(ids, on) {
      for (const id of ids) {
        const f = this._feed?.get(id), live = f && !this._dead(f.sw), power = live && this._hass.states[f.sw].state === "on";
        if (on && live && (!power || this._dead(id))) { this._light(id); continue; }
        if (!on && live) {
          const job = this._soon.get(id); clearTimeout(job?.at); this._soon.delete(id);
          if (!power && !job) continue;
        }
        const token = {};
        this._wait.set(id, { on, token });
        const done = () => { if (this._wait.get(id)?.token === token) { this._wait.delete(id); this._refresh(); } };
        setTimeout(done, 2500);
        if (!on && live && (f.aus === "strom" || this._dead(id))) this._call(domainOf(f.sw), "turn_off", f.sw)?.catch?.(done);
        else this._call(domainOf(id), on ? "turn_on" : "turn_off", id)?.catch?.(done);
      }
      this._refresh();
    }

    /** Wählt ein Gerät aus: im offenen Raum seine Zeile, sonst eine kleine Karte mit seiner Bedienung. */
    _choose(id, room = null) {
      if (this._room) {
        const row = [...this._list.children].find((q) => q.dataset?.id === id);
        if (!row) return this._info(id);
        row.scrollIntoView({ block: "nearest", behavior: "smooth" }); row.animate?.([{ boxShadow: "0 0 0 3px #ffc871" }, { boxShadow: "0 0 0 3px #ffc871", offset: 0.6 }, { boxShadow: "0 0 0 3px #ffc87100" }], 1100);
        return;
      }
      this._one = { id, room }; this._shown = null;
      this._openTopic("geraet");
    }

    _toggle(id) { if (!this._gone(id)) this._set([id], !this._isOn(id)); }

    _info(id) { this.dispatchEvent(new CustomEvent("hass-more-info", { detail: { entityId: id }, bubbles: true, composed: true })); }

    _touch() {
      clearTimeout(this._idle);
      const s = +this._config.zurueck_nach || 0;
      if (s > 0) this._idle = setTimeout(() => this._leave(), s * 1000);
    }

    _enter(room) {
      this._choice(false);
      this._room = room; this._topic = null; this._card.classList.remove("topic", "pick", "kino");
      this._openPanel();
      this._refresh();
      this._fly();
    }

    _leave() {
      if (!this._room && !this._topic) return;
      const light = this._topic === "geraet";
      this._room = this._topic = null; this._sheet = null; this._panel.style.height = this._panel.style.maxHeight = "";
      this._card.classList.remove("open", "topic", "pick", "kino");
      if (light) { this._refresh(); return; }
      this._cam.yaw = ((this._cam.yaw + Math.PI) % (2 * Math.PI)) - Math.PI;
      this._refresh();
      this._fly(this._home());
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
        const kurz = shortFloor(f.name), voll = document.createElement("span"); voll.className = "lang"; voll.textContent = f.name; b.append(voll);
        if (kurz) { const k = document.createElement("span"); k.className = "kurz"; k.textContent = kurz; k.setAttribute("aria-hidden", "true"); b.classList.add("hat-kurz"); b.setAttribute("aria-label", f.name); b.append(k); }
        b.append(n);
        b.onclick = () => { this._floor = f; this._room = this._topic = null; this._card.classList.remove("kino"); if (this._brush) { const q = this._card.querySelector(".draft [aria-pressed]"); setTimeout(() => this._paintMode(true, q)); } if (this._werk) { const k = this._werk.kind; setTimeout(() => this._editMode(k)); } this._card.classList.remove("open", "topic"); this._roomNav(); this._refresh(); this._fly(this._home(), true); };
        if (f.outside) { b.classList.add("whole"); b.setAttribute("aria-label", "Haus von außen"); this._holdable(b, () => this._dark()); b.replaceChildren(this._icon("mdi:home"), n); }
        top.append(b);
        return { f, b, n };
      });
      if (!this._editor?.showing && this._source !== "raster") {
        const e = document.createElement("button"); e.className = "floor pen anz"; e.append(this._icon("mdi:tune-variant")); e.setAttribute("aria-label", "Anzeige einstellen"); e.setAttribute("aria-pressed", String(!!this._wahl)); e.onclick = () => this._choice(!this._wahl); top.append(e);
      }
      if (this._hass.user?.is_admin && this._config.editor !== false && !this._config.grundriss && !this._editor) {
        const e = document.createElement("button");
        e.className = "floor pen";
        e.append(this._icon("mdi:pencil"));
        e.setAttribute("aria-label", "Grundriss bearbeiten");
        e.onclick = () => this._edit();
        top.append(e);
      }
      this.shadowRoot.querySelector(".hint").textContent = this._source === "raster"
        ? "Vorläufiges Raster aus deinen Bereichen. Mit dem Stift zeichnest du deinen Grundriss."
        : "Raum antippen, wischen zum Drehen, mit zwei Fingern schieben und zoomen";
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
      this._shown = room.id; if (this._lay === "slim") this._sheetPut();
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
      for (const id of room.items) this._list.append(domainOf(id) === "media_player" ? this._media(el, id) : this._row(room, id, el));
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
      if (this._strom && room.power.size) {
        const box = el("div", "use"), sum = el("span"), title = el("h3", "", "Strom gerade");
        title.append(sum); box.append(title);
        const rows = [...room.power].map(([id, name]) => { const b = el("button"), w = el("b"), bar = el("i"); b.append(el("span", "", name), w, bar); b.onclick = () => this._info(id); box.append(b); return { id, b, w, bar }; });
        this._list.append(box);
        this._rows.push(() => {
          sum.textContent = wattText(this._watts([room]));
          const v = rows.map((r) => ({ ...r, v: wattOf(this._hass, r.id) })), top = Math.max(1, ...v.map((r) => r.v ?? 0));
          for (const r of v) { r.w.textContent = r.v === null ? "keine Daten" : wattText(r.v); r.bar.style.setProperty("--p", `${clamp(((r.v ?? 0) / top) * 100, 0, 100)}%`); r.bar.style.setProperty("--w", (r.v ?? 0) >= 1500 ? "#ff7f5c" : (r.v ?? 0) >= 200 ? "#ffc871" : "#8fd3ff"); }
        });
      }
      if (room.air && this._show("co2")) this._luftBox(el, room);
      const open = el("p", "note");
      this._list.append(open);
      this._rows.push(() => {
        const names = room.contacts.filter((id) => this._hass.states[id]?.state === "on").map((id) => this._hass.states[id].attributes.friendly_name);
        open.textContent = names.length ? `Offen: ${names.join(", ")}` : room.items.length || room.scenes.length || (this._strom && room.power.size) || this._luft(room) ? "" : "In diesem Raum gibt es noch keine Lampen oder Geräte.";
        open.hidden = !open.textContent;
      });
      this._list.scrollTop = top;
    }

    _row(room, id, el) {
      const d = domainOf(id), feed = room.feeds.has(id), lamp = d === "light" && !feed;
      const row = el("div", "row"); row.dataset.id = id; const line = el("div", "line"), main = el("button", "main"), txt = el("span", "txt"), b = el("b"), small = el("small");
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
        const cap = el("span", "cap", cls === "k" ? "Farbtemperatur" : label);
        i.oninput = () => { i._drag = true; i.style.setProperty("--p", `${((i.value - min) / (max - min)) * 100}%`); if (cls !== "k") small.textContent = `${i.value} %`; };
        i.onchange = () => { write(+i.value); setTimeout(() => { i._drag = false; }, 1500); };
        i.cap = cap; row.append(cap, i);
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
          const dim = slider("", "Helligkeit", 1, 100, () => { const q = this._soon.get(id)?.data.brightness_pct; return q ?? Math.round(((st().attributes.brightness ?? 0) / 255) * 100); }, (v) => this._light(id, { brightness_pct: v }));
          const dimEl = row.lastChild;
          let warmEl = null;
          if (modes.includes("color_temp")) {
            const lo = st().attributes.min_color_temp_kelvin ?? 2200, hi = st().attributes.max_color_temp_kelvin ?? 6500;
            syncs.push(slider("k", "Lichtfarbe von warm bis kalt", lo, hi, () => { const q = this._soon.get(id)?.data.color_temp_kelvin ?? st().attributes.color_temp_kelvin; if (q) this._tone.set(id, q); return this._tone.get(id) ?? lo; }, (v) => this._light(id, { color_temp_kelvin: v })));
            warmEl = row.lastChild;
          }
          let dotsEl = null;
          if (modes.some((m) => ["hs", "rgb", "rgbw", "rgbww", "xy"].includes(m))) {
            // Farbpunkte zum schnellen Wählen; der gewählte bekommt einen Ring
            dotsEl = el("div", "dots");
            for (const [name, c] of [["Bernstein", [255, 160, 60]], ["Warmweiß", [255, 226, 190]], ["Türkis", [90, 215, 255]], ["Blau", [70, 100, 255]], ["Pink", [240, 80, 200]], ["Grün", [110, 255, 120]]]) { const b2 = el("button"); b2.style.setProperty("--f", `rgb(${c})`); b2.setAttribute("aria-label", name); b2.title = name; b2.rgb = c; b2.onclick = () => this._light(id, { rgb_color: c }); dotsEl.append(b2); }
            row.append(dotsEl);
            syncs.push(() => { const now = this._isOn(id) && ["hs", "rgb", "rgbw", "rgbww", "xy"].includes(st().attributes.color_mode) ? st().attributes.rgb_color : null; for (const b2 of dotsEl.children) b2.setAttribute("aria-pressed", String(!!now && b2.rgb.every((v, k) => Math.abs(v - now[k]) < 40))); });
          }
          syncs.push(dim, () => { const on = this._isOn(id) || (this._feed?.has(id) && !this._gone(id)); dimEl.hidden = !on; for (const q of [dimEl, warmEl, dotsEl]) if (q) { q.style.display = on ? "" : "none"; if (q.cap) q.cap.style.display = q.style.display; } });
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
          : lamp && this._soon.has(id) ? "Wird eingeschaltet …"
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
      this._oldHint();
      if (this._soon.size) this._ready();
      for (const { f, b, n } of this._floorTabs ?? []) {
        const on = f.rooms.reduce((sum, r) => sum + this._lampsOn(r).length, 0);
        b.setAttribute("aria-pressed", String(f === this._floor));
        n.textContent = on;
        n.style.display = on ? "" : "none";
        n.title = `${on} Lampen an`;
      }
      this._markStates();
      const hint = this.shadowRoot.querySelector(".hint"), u = this._floor.data?.umgebung;
      if (this._floor.outside) {
        const link = document.createElement("a"); Object.assign(link, { href: "https://www.openstreetmap.org/copyright", target: "_blank", rel: "noopener", textContent: "© OpenStreetMap" });
        hint.replaceChildren(...(u ? ["Karte: ", link, u.relief ? ", Höhen: Mapzen Terrain Tiles" : ""] : ["Haus antippen öffnet die Etage"]));
      } else if (!this._strom && this._source !== "raster") hint.textContent = "Raum antippen, wischen zum Drehen, mit zwei Fingern schieben und zoomen";
      else if (this._source !== "raster" && this._strom) { const w = this._watts(this._floors.flatMap((f) => f.rooms)); this.shadowRoot.querySelector(".hint").textContent = w === null ? "Kein Gerät meldet gerade seinen Verbrauch." : `Gemessene Geräte im Haus: ${wattText(w)}`; }
      if (this._room) {
        this.shadowRoot.querySelector(".head span").textContent = this._temp(this._room) ?? "";
        this._rows.forEach((f) => f());
      } else if (this._topic) this._rows.forEach((f) => f());
      this._dock();
      this._screens();
      this._frame();
    }

    /** Symbole der platzierten Geräte: Zustand und Farbe. Ihre Lage folgt der Kamera in _markPlaces. */
    _markStates() {
      const box = this.shadowRoot.querySelector(".marks"), hide = new Set(this._config.ausblenden ?? []), marks = [...(this._floor.marks ?? []).filter((m) => !m.sun), ...(this._floor.autos ?? [])].filter((m) => !hide.has(m.id));
      if (this._marksOf !== this._floor) {
        this._marksOf = this._floor;
        this._marks = marks.map((m) => { const b = document.createElement("button"), i = this._icon("mdi:eye"), t = document.createElement("span"); b.className = "mark"; b.append(i, t); b.onclick = () => (m.kind === "etage" ? this._floorTabs.find((q) => q.f === m.f)?.b.click() : m.kind ? (m.kind === "musik" && m.id ? this._choose(m.id, m.room) : this._openTopic(m.kind)) : domainOf(m.id) === "camera" && this._live?.kamera.length ? this._openTopic("kamera") : this._choose(m.id, m.room)); return { m, b, i, t }; });
        box.replaceChildren(...this._marks.map((x) => x.b));
      }
      for (const { m, b, i, t } of this._marks) {
        // Selbst platzierte Lautsprecher sehen aus wie die automatischen, mit Cover und Wellen
        if (!m.kind && domainOf(m.id) === "media_player") { m.kind = "musik"; m.fest = true; }
        if (m.kind) { this._liveMark({ m, b, i, t }); if (m.fest) { b.classList.toggle("off", !!m.weg); m.weg = false; } continue; }
        const s = this._hass.states[m.id], d = domainOf(m.id), gone = !s || ["unavailable", "unknown"].includes(s.state), on = !gone && ["on", "open", "unlocked", "playing", "opening", "heat", "cleaning", "triggered"].includes(s.state);
        const word = gone ? "nicht erreichbar" : this._hass.formatEntityState?.(s) ?? s.state, n = parseFloat(s?.state);
        i.setAttribute("icon", markIcon(s));
        const watt = this._strom && m.power ? wattOf(this._hass, m.power) : null, plug = m.power && (d === "switch" || m.id === m.power);
        if (plug) i.setAttribute("icon", m.thing || m.id === m.power ? "mdi:flash" : "mdi:power-socket-de");
        t.textContent = plug && this._strom ? wattText(watt) : d === "sensor" && Number.isFinite(n) ? `${n.toLocaleString("de-DE", { maximumFractionDigits: 1 })} ${s.attributes.unit_of_measurement ?? ""}`.trim() : "";
        const run = this._live?.lauf[m.power];
        if (run && !run.laeuft && this._seen(m.power) < run.end) { t.textContent = "Fertig!"; m.fertig = true; } else m.fertig = false;
        if (d === "media_player") this._cover(b, this._hass.states[this._twins(m.id)]);
        const idle = !this._room && !on && !m.fertig && !(watt >= 0.5) && (plug || !t.textContent);
        t.hidden = !t.textContent || (idle && plug);
        b.className = `mark${plug && this._strom ? wattClass(watt) : on ? " on" : ""}${gone ? " off" : ""}${idle ? " still" : ""}${on && ["motion", "occupancy", "presence"].includes(s.attributes.device_class) ? " move" : ""}`;
        b.setAttribute("aria-label", `${m.name || s?.attributes.friendly_name || m.id}: ${plug && this._strom ? wattText(watt) : word}`);
        b.title = b.getAttribute("aria-label");
      }
    }

    _markPlaces() {
      const put = [];
      for (const q of this._marks ?? []) {
        const { m, b } = q;
        const up = this._floor.outside ? (this._spread ?? 0) * LIFT : 0;
        if (m.kind === "etage" && this._floor.base) {
          // Schild an der Hausecke, die im Bild am weitesten rechts liegt
          const c = this._floor.base, h = m.f.elevation + 1.3 + m.stufe * up, best = [[c.x0, c.z0], [c.x1, c.z0], [c.x1, c.z1], [c.x0, c.z1]].map(([a, d]) => ({ a, d, p: this._pt(a, h, d) })).sort((a, d) => d.p[0] - a.p[0])[0];
          [m.x, m.y, m.z] = [best.a, h, best.d];
        }
        let [x, y] = this._pt(m.x, (m.y ?? markHeight(this._hass, m.id)) + (m.rolle === "pv" ? up * this._floor.data.floors.length : 0), m.z);
        if (this._lay === "slim" && m.kind && x > -40 && x < this._w + 40) x = clamp(x, b.offsetWidth / 2 + 6, this._w - b.offsetWidth / 2 - 6);
        if (m.kind === "etage") x = Math.min(x + b.offsetWidth * 0.35, this._w - b.offsetWidth / 2 - 8); const away = this._room && m.room !== this._room;
        b.hidden = away || m.weg || (m.kind !== "etage" && !m.fertig && !this._show("symbole")) || (this._floor.outside && this._apart && m.kind !== "etage" && m.rolle !== "pv") || (m.rolle === "netz" && up > 1) || (m.wand && this._behind([m.x, 1.5, m.z])) || (this._topic && this._topic !== "geraet" && this._topic !== m.kind) || (m.thing && !this._strom) || x < -40 || y < -40 || x > this._w + 40 || y > this._h + 40;
        if (this._lay === "slim" && !this._room && !this._topic && b.classList.contains("still") && this._cam.dist > (this._fit ?? 0) * 0.75) b.hidden = true;
        b.tabIndex = this._room || m.kind ? 0 : -1;
        q.at = null;
        if (b.hidden) continue;
        // Symbole, die sich verdecken, rücken nach oben oder unten auseinander
        const w = b.offsetWidth, h = b.offsetHeight, y0 = y, hits = () => put.some((p) => Math.abs(p.x - x) < (p.w + w) / 2 + 1 && Math.abs(p.y - y) < (p.h + h) / 2 + 1);
        for (let d = 4; hits() && d <= 44; d += 4) { y = y0 + d; if (!hits()) break; y = y0 - d; }
        if (hits()) y = y0;
        put.push({ x, y, w, h }); q.at = { x, y };
        b.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) translate(-50%,-50%)`;
      }
    }

    /** Summe der Verbraucher in Watt; null, wenn in den Räumen nichts misst. */
    _watts(rooms, skip = null) { const v = rooms.flatMap((r) => [...(r.power?.keys() ?? [])]).filter((id, i, all) => all.indexOf(id) === i && !skip?.has(id)).map((id) => wattOf(this._hass, id)).filter((w) => w !== null); return v.length ? v.reduce((a, b) => a + b, 0) : null; }

    /** Luftgüte eines Raums nach CO₂: 0 gut, 1 bald lüften, 2 lüften. */
    _luft(room) {
      const c = this._liveConf(); if (!room?.air || !this._show("co2")) return null;
      const v = parseFloat(this._hass.states[room.air]?.state); if (!Number.isFinite(v)) return null;
      const gelb = c.luft_gelb ?? 1000, rot = c.luft_rot ?? 1500, stufe = v > rot ? 2 : v >= gelb ? 1 : 0;
      return { v, gelb, rot, stufe, text: `${Math.round(v).toLocaleString("de-DE")} ppm`, wort: ["Gute Luft", "Bald lüften", "Bitte lüften"][stufe], farbe: LUFT[stufe] };
    }
    /** Schlechteste Luft im ganzen Haus. */
    _luftHaus() { return Math.max(0, ...this._floors.flatMap((f) => (f.outside ? [] : f.rooms)).map((r) => this._luft(r)?.stufe ?? 0)); }
    /** Farbe und Deckkraft je Schicht für den Schein ums Haus; unter Gelb gibt es keinen. */
    _luftTint() {
      const l = this._brush || this._werk || !this._show("schein") ? 0 : this._luftHaus(); if (!l) return null;
      const calm = matchMedia("(prefers-reduced-motion:reduce)").matches, day = !!STYLES[this._style()].day, wave = calm ? 0 : Math.sin((Date.now() / 3200) * Math.PI * 2);
      return l === 1 ? [1, 0.6, 0, day ? 0.014 : 0.01] : [1, 0.16, 0.1, (day ? 0.018 : 0.015) + 0.007 * wave];
    }
    /** Karte im Raum: Wert, Ampel und Verlauf der letzten zwölf Stunden. */
    _luftBox(el, room) {
      const box = el("button", "luft"), dot = el("i"), t = el("span", "txt"), b = el("b"), sm = el("small"), pic = el("span", "kurve"); t.append(b, sm); box.append(dot, t, pic); box.onclick = () => { if (["slim", "quer"].includes(this._lay) && !box.classList.contains("auf") && !pic.hidden) box.classList.add("auf"); else this._info(room.air); };
      this._list.prepend(box);
      const draw = () => {
        const l = this._luft(room), H = 12 * 36e5, now = Date.now(), list = (room.airLog?.id === room.air ? room.airLog.list : []).filter((q) => q[0] > now - H); if (!l) return pic.replaceChildren();
        const pts = [...list, [now, l.v]], top = Math.max(l.rot * 1.15, ...pts.map((q) => q[1] * 1.05)), low = Math.min(400, ...pts.map((q) => q[1])), W = 300, h = 84, X = (q) => ((q - now + H) / H) * W, Y = (v) => h - ((v - low) / (top - low)) * h, cut = (v) => clamp(Y(v) / h, 0, 1);
        const id = `l${uid()}`, d = pts.map((q, i) => `${i ? "L" : "M"}${X(q[0]).toFixed(1)} ${Y(q[1]).toFixed(1)}`).join(""), lines = [[l.gelb, LUFT[1]], [l.rot, LUFT[2]]].map(([v, c]) => `<line x1="0" x2="${W}" y1="${Y(v)}" y2="${Y(v)}" stroke="${c}" stroke-width="1" stroke-dasharray="3 4" opacity=".7" vector-effect="non-scaling-stroke"/>`).join("");
        const stops = [[0, 2], [cut(l.rot), 2], [cut(l.rot), 1], [cut(l.gelb), 1], [cut(l.gelb), 0], [1, 0]].map(([o, k]) => `<stop offset="${o}" stop-color="${LUFT[k]}"/>`).join("");
        pic.innerHTML = pts.length < 3 ? "" : `<svg viewBox="0 0 ${W} ${h}" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="0" y2="${h}">${stops}</linearGradient></defs>${lines}<path d="${d}L${W} ${h}L${X(pts[0][0]).toFixed(1)} ${h}Z" fill="url(#${id})" opacity=".16"/><path d="${d}" fill="none" stroke="url(#${id})" stroke-width="2.5" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>`;
        if (pts.length >= 3) { const foot = el("span", "zeit"); [12, 8, 4, 0].forEach((q) => foot.append(el("small", "", q ? clock(now - q * 36e5) : "jetzt"))); pic.append(foot); }
        pic.hidden = pts.length < 3;
      };
      this._rows.push(() => {
        const l = this._luft(room); box.hidden = !l; if (!l) return; box.classList.toggle("rot", l.stufe === 2);
        const q = (room.airLog?.list ?? []).filter((v) => v[0] <= Date.now() - 20 * 6e4).at(-1), d = q ? l.v - q[1] : 0;
        dot.style.background = l.farbe; b.textContent = l.text; sm.textContent = [l.wort, d > 40 ? "steigt" : d < -40 ? "sinkt" : ""].filter(Boolean).join(", "); box.setAttribute("aria-label", `CO₂: ${b.textContent}, ${sm.textContent}`); draw();
      });
      if (!room.airLog || room.airLog.id !== room.air || Date.now() - room.airLog.at > 5 * 6e4) (async () => {
        try {
          const now = Date.now(), got = await this._hass.callWS({ type: "history/history_during_period", start_time: new Date(now - 12 * 36e5).toISOString(), end_time: new Date(now).toISOString(), entity_ids: [room.air], minimal_response: true, no_attributes: true, significant_changes_only: false });
          const all = (got?.[room.air] ?? []).map((q) => [Math.max((q.lc ?? q.lu) * 1000, now - 12 * 36e5 + 1), parseFloat(q.s)]).filter((q) => Number.isFinite(q[1])), step = Math.max(1, Math.ceil(all.length / 240));
          room.airLog = { id: room.air, at: now, list: all.filter((_, i) => i % step === 0 || i === all.length - 1) }; if (this._room === room) this._refresh();
        } catch { /* ohne Verlauf bleibt der aktuelle Wert */ }
      })();
    }
    _temp(room) {
      const v = parseFloat(this._hass.states[room.temp]?.state);
      return Number.isFinite(v) ? `${v.toLocaleString("de-DE", { maximumFractionDigits: 1 })} °C` : null;
    }

    /* ---------- Kamera ---------- */

    /** Füllt die Karte bis zum unteren Rand: Gemessen wird, wo sie wirklich beginnt (Kopfzeile, Kamera-Aussparung). */
    _fillScreen() {
      if (!this._config?.voll || !this._card || !this.isConnected) return;
      const page = document.scrollingElement ?? document.documentElement, top = Math.max(0, Math.round(this._card.getBoundingClientRect().top + page.scrollTop));
      if (top > window.innerHeight * 0.6) return;
      const set = () => { const h = `max(260px, calc(100dvh - ${top + (this._pad ?? 0)}px))`; if (this._full !== h) { this._full = h; this._card.style.setProperty("--rb-h", h); } };
      const over = () => page.scrollHeight - window.innerHeight;
      this.style.marginBottom = ""; this._pad = 0; set();
      // Home Assistant lässt unter der Karte einen Rand. Die Karte legt sich darüber; geht das nicht, wird sie so
      // viel niedriger, dass die Seite nicht scrollt. Bringt auch das nichts, kommt der Überstand von woanders.
      const was = over();
      if (was > 0 && was < 200) {
        this.style.marginBottom = `${-was}px`;
        if (over() > 1) { this.style.marginBottom = ""; this._pad = was; set(); if (over() > was / 2) { this._pad = 0; set(); } }
      }
      this._card.style.setProperty("--rb-safe", (this._pad ?? 0) >= 16 ? "0px" : "max(env(safe-area-inset-bottom, 0px), var(--safe-area-inset-bottom, 0px))");
    }

    _resize() {
      if (!this._cv) return;
      this._fillScreen();
      const w = this._card.clientWidth, h = this._card.clientHeight, r = Math.min(window.devicePixelRatio || 1, 2);
      if (!w || !h) return;
      for (const c of [this._cv, this._gl, this._skyCv, this._fxCv]) if (c.width !== Math.round(w * r) || c.height !== Math.round(h * r)) { c.width = Math.round(w * r); c.height = Math.round(h * r); }
      this._w = w; this._h = h; this._dpr = r;
      const was = this._lay; this._layout();
      if (was !== this._lay && this._floor && !this._room && !this._topic && !this._brush && !this._werk) this._fly(this._home(), true); else this._fly({}, true);
    }

    /** Wählt die Anordnung nach Breite und Höhe: slim (Handy hoch), quer (Handy quer), hoch (Tablet hoch), rand (Tablet quer mit Seitenleiste). */
    _layout() {
      const w = this._w, h = this._h, c = this._card.classList, quer = w >= 540 && h < 480 && w > h * 1.3, slim = !quer && w < 620, hoch = !slim && !quer && h > w * 1.05, flach = !slim && !quer && !hoch && w >= 780 && h >= 520;
      this._canRail = flach; const rand = flach && !this._neo && !!this._live && this._show("rand");
      this._lay = quer ? "quer" : slim ? "slim" : hoch ? "hoch" : rand ? "rand" : "";
      for (const k of ["slim", "quer", "hoch", "rand"]) c.toggle(k, this._lay === k);
      this._railW = clamp(Math.round(w * 0.3), 290, 360); this._card.style.setProperty("--rail", `${this._railW}px`);
      c.toggle("knapp", rand && w - this._railW < 640);
      c.toggle("gross", !slim && !quer && this._show("gross")); c.toggle("aussen", !!this._floor?.outside);
      if (this._sheet && !slim) this._panel.style.height = this._panel.style.maxHeight = "";
    }

    /** Handy: Das Raumfenster lässt sich an der Kopfzeile größer und kleiner ziehen, ganz nach unten schließt es. */
    _bindSheet() {
      const head = this.shadowRoot.querySelector(".head"), p = this._panel; let drag = null;
      const put = (h) => { p.style.height = p.style.maxHeight = h ? `${Math.round(h)}px` : ""; };
      this._sheetPut = () => put(this._sheet ? this._h * this._sheet : 0);
      head.addEventListener("pointerdown", (e) => { if (this._lay !== "slim" || e.target.closest(".x")) return; drag = { y: e.clientY, h: p.offsetHeight, v: 0, t: e.timeStamp, last: e.clientY }; head.setPointerCapture(e.pointerId); p.classList.add("zug"); });
      head.addEventListener("pointermove", (e) => { if (!drag) return; const dt = Math.max(1, e.timeStamp - drag.t); drag.v = (e.clientY - drag.last) / dt; drag.last = e.clientY; drag.t = e.timeStamp; if (Math.abs(e.clientY - drag.y) > 4) drag.moved = true; if (drag.moved) put(clamp(drag.h + drag.y - e.clientY, 60, this._h - 70)); });
      const end = () => {
        if (!drag) return; const d = drag; drag = null; p.classList.remove("zug");
        const now = d.moved ? p.offsetHeight - d.v * 160 : 0, steps = [0.3, 0.52, 0.86];
        if (d.moved && now < this._h * 0.16) { this._sheet = null; put(0); return this._leave(); }
        const cur = this._sheet ?? 0.52;
        this._sheet = d.moved ? steps.reduce((a, b) => (Math.abs(b * this._h - now) < Math.abs(a * this._h - now) ? b : a)) : cur > 0.6 ? 0.52 : 0.86;
        this._sheetPut(); this._fly({});
      };
      head.addEventListener("pointerup", end); head.addEventListener("pointercancel", end);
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
      this._layout();
      const open = !!this._room, panel = open || !!this._topic, car = this._topic === "auto" && this._live?.platz && (this._floor.outside || this._live.platz.floor === this._floor) ? this._live.platz : null, lay = this._lay, slim = lay === "slim", big = this._card.classList.contains("gross");
      const cam = { yaw: this._cam.yaw, pitch: this._cam.pitch, ...over, ox: 0, oy: 0 };
      const pts = open ? this._room.pts : car ? [[car.x - 4, car.z - 4], [car.x + 4, car.z - 4], [car.x + 4, car.z + 4], [car.x - 4, car.z + 4]] : this._extent(), spread = this._floor.outside && !car ? this._floor.data.floors.length * LIFT * (this._apart ? 1 : 0) : 0, low = this._floor.below && !open && !car ? -2.2 : 0, tops = car ? 2 : this._floor.outside ? this._floor.top + spread : this._floor.rooms.some((r) => r.walls) ? WALL_H : 0.5;
      const box = { l: 14, t: big ? 74 : 62, r: 14, b: panel ? 24 : this._card.classList.contains("has-dock") ? 84 : 34 };
      if (this._paintBox) { if (this._paintBox.classList.contains("seite")) { box.r = 406; box.b = 84; } else box.b = this._paintBox.offsetHeight + 82; }
      const rail = lay === "rand" && !this._card.querySelector(".draft");
      if (lay === "quer") { box.t = 10; box.b = this._paintBox ? this._paintBox.offsetHeight + 72 : this._floor.outside ? 34 : 10; box.l = 72; if (!this._paintBox) box.r = panel ? 14 : 100; }
      const kino = panel && this._topic === "kamera", breit = Math.min(640, this._w - 24) + 24;
      if (panel && (slim || lay === "hoch")) box.b = Math.min(this._h * (this._sheet === 0.3 && slim ? 0.3 : lay === "hoch" ? 0.44 : open ? 0.52 : 0.58), this._panel.offsetHeight || this._h * 0.45) + 14;
      else if (kino) { if (this._w - breit > 220) box[this._side] = breit; box.b = 24; }
      else if (rail) { box[this._side] += this._railW + 10; box.b = panel ? 24 : 38; }
      else if (panel) box[this._side] += 312;
      const xs = pts.map((p) => p[0]), zs = pts.map((p) => p[1]);
      cam.x = (Math.min(...xs) + Math.max(...xs)) / 2; cam.z = (Math.min(...zs) + Math.max(...zs)) / 2; cam.y = open || car ? 0.9 : this._floor.outside ? 3 + spread * 0.5 : 1;
      const aw = Math.max(60, this._w - box.l - box.r), ah = Math.max(60, this._h - box.t - box.b);
      const frame = (dist) => { cam.dist = dist; const ax = this._axes(cam), q = pts.flatMap(([x, z]) => [this._project(ax, cam, x, low, z), this._project(ax, cam, x, tops, z)]), X = q.map((p) => p[0]), Y = q.map((p) => p[1]); return { x0: Math.min(...X), x1: Math.max(...X), y0: Math.min(...Y), y1: Math.max(...Y) }; };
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
      const to = this._view(over); this._fit = to.dist;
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

    _ground(px, py, y = 0) {
      const ax = this._axes(), a = (px - this._cam.ox) / ax.F, b = -(py - this._cam.oy) / ax.F, d = [0, 1, 2].map((i) => ax.f[i] + ax.r[i] * a + ax.u[i] * b);
      if (d[1] >= -1e-4) return [1e6, 1e6];
      const t = (y - ax.at[1]) / d[1];
      return [ax.at[0] + d[0] * t, ax.at[2] + d[2] * t];
    }

    _depth(x, z) { return x * Math.sin(this._cam.yaw) + z * Math.cos(this._cam.yaw); }

    /* ---------- Zeichnen ---------- */

    /** Eigene Auswahl dieses Geräts, was der Plan zeigt; der Plan selbst bleibt für alle gleich. */
    _mine() {
      if (this._editor?.showing) return {};
      if (!this._own) { try { this._own = JSON.parse(localStorage.getItem("raumblick-anzeige") ?? "{}") ?? {}; } catch { this._own = {}; } }
      return this._own;
    }
    _show(key) {
      const v = this._mine()[key]; if (v !== undefined) return v;
      const c = this._liveConf(); return key === "leitung" ? c.fluss !== false : key === "verteilung" ? c.fluss !== false && c.verbraucher !== false : key === "werte" ? !!this._strom : key === "rand" || key === "gross" ? !!this._canRail && matchMedia("(pointer:coarse)").matches : key === "co2" ? c.luft !== false : true;
    }
    _setMine(key, v) {
      const o = this._mine(); if (v === undefined) delete o[key]; else o[key] = v;
      try { localStorage.setItem("raumblick-anzeige", JSON.stringify(o)); } catch { /* gilt dann bis zum Neuladen */ }
      if (key === "stil") this._built = null; this._link(); this._refresh(); if (["rand", "gross", "stil"].includes(key)) { this._layout(); this._dock?.(); this._room || this._topic ? this._fly({}) : this._fly(this._home()); } this._frame();
    }
    /** Auswahl „Anzeige“: schaltet sofort um, das Haus bleibt dabei sichtbar. */
    _choice(on) {
      this._wahl?.remove(); this._wahl = null; this.shadowRoot.querySelector(".anz")?.setAttribute("aria-pressed", String(!!on)); if (!on) return;
      const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; if (tag === "button") n.type = "button"; return n; };
      const box = (this._wahl = el("section", "wahl")), head = el("div", "head"), x = el("button", "x"), roll = el("div", "rolle"), syncs = [], sync = () => syncs.forEach((f) => f());
      x.append(this._icon("mdi:close")); x.setAttribute("aria-label", "Schließen"); x.onclick = () => this._choice(false); head.append(el("h2", "", "Anzeige"), el("span"), x); box.append(head, roll);
      const part = (t) => roll.append(el("h3", "", t)), put = (key, icon, text) => { const b = el("button", "schalt"); b.setAttribute("role", "switch"); b.append(this._icon(icon), el("span", "", text), el("span", "sw")); b.onclick = () => { this._setMine(key, !this._show(key)); sync(); }; syncs.push(() => { const v = this._show(key); b.classList.toggle("on", v); b.setAttribute("aria-checked", String(v)); }); roll.append(b); return b; };
      const pick = (list, read, write) => { const bar = el("div", "chips"); for (const [v, t] of list) { const b = el("button", "", t); b.onclick = () => { write(v); sync(); }; syncs.push(() => b.setAttribute("aria-pressed", String(read() === v))); bar.append(b); } roll.append(bar); return bar; };
      const rooms = this._floors.flatMap((f) => (f.outside ? [] : f.rooms)), L = this._live ?? {};
      part("Strom");
      if (L.pv || L.netz || L.box) put("leitung", "mdi:transmission-tower", "Hauptleitungen (Solar, Netz, Auto)");
      put("verteilung", "mdi:source-branch", "Verteilung zu den Verbrauchern");
      const ab = pick([[50, "ab 50 W"], [100, "100 W"], [300, "300 W"], [1000, "1 kW"]], () => this._mine().ab ?? this._liveConf().fluss_ab ?? 100, (v) => this._setMine("ab", v)); syncs.push(() => { ab.hidden = !this._show("verteilung"); });
      put("werte", "mdi:flash", "Verbrauch in Watt");
      part("Räume");
      put("namen", "mdi:format-text", "Raumnamen"); if (rooms.some((r) => r.temp)) put("temp", "mdi:thermometer", "Temperaturen");
      if (rooms.some((r) => r.air)) { put("co2", "mdi:molecule-co2", "CO₂-Wert"); put("schein", "mdi:home-alert-outline", "Leuchten ums Haus bei schlechter Luft"); }
      part("Plan");
      put("symbole", "mdi:map-marker-outline", "Gerätesymbole"); put("leiste", "mdi:dock-bottom", "Leiste unten");
      if (this._floors[0]?.outside) { if (this._liveConf().sonne !== false) put("sonne", "mdi:weather-sunny", "Sonnenbahn"); put("wetter", "mdi:weather-snowy-rainy", "Regen und Schnee"); }
      if (this._w >= 620 && this._h >= 480) { part("Tablet an der Wand"); if (this._canRail) put("rand", "mdi:dock-right", "Seitenleiste mit Uhr, Licht und Strom"); put("gross", "mdi:format-size", "Größere Schrift und Knöpfe"); }
      part("Stil"); pick([[undefined, "Wie im Plan"], ["auto", "Tag und Nacht"], ["hell", "Tag"], ["wohnlich", "Abend"], ["neon", "Neon"], ["modell", "Modell"]], () => this._mine().stil, (v) => this._setMine("stil", v));
      const back = el("div", "chips"), all = el("button", "", "Alles zurücksetzen"); all.onclick = () => { for (const k of Object.keys(this._mine())) delete this._own[k]; this._setMine("stil", undefined); sync(); }; back.append(all); roll.append(el("p", "note", "Gilt nur auf diesem Gerät. So kann das Tablet mehr zeigen als das Handy."), back);
      sync(); this._card.append(box);
    }
    _style() { const s = this._editor?.showing ? this._editor.doc.stil : this._mine().stil ?? this._config.stil ?? this._raw?.stil; return s === "auto" ? (this._isDay() ? "hell" : "wohnlich") : STYLES[s] ? s : "neon"; }
    /** Tag ist von kurz vor Sonnenaufgang bis kurz nach Sonnenuntergang (bürgerliche Dämmerung). */
    _isDay() { const s = this._hass?.states["sun.sun"], e = s?.attributes.elevation, h = new Date().getHours(); return typeof e === "number" ? e > -4 : s ? s.state === "above_horizon" : h >= 7 && h < 19; }

    /** Hebt die Kamera an, wenn ein Hang zwischen ihr und dem Haus liegt. */
    /** Dunst in der Ferne und Schnee auf Dächern und Wiesen. */
    _air() { const t = this._skyTone(), w = this._weather(), R = this._floor.data?.umgebung?.radius ?? 60, thick = w.state === "fog" ? 0.011 : FALL[w.state] ? 0.0022 : 0.0009; return { fog: [...t.low.map((v) => v / 255), Math.min(thick, 60 / Math.max(this._cam.dist, 30) * thick * 3)], snow: this._style() === "neon" ? (FALL[w.state]?.[0] === "schnee" ? 0.28 : 0) : FALL[w.state]?.[0] === "schnee" && w.state !== "hail" ? 0.8 : 0, R }; }
    _overHill() {
      const u = this._floor.data?.umgebung, c = this._cam;
      if (!u?.relief) return;
      const y = (this._land?.of === u.relief && this._land.k === u.relief.stark ? this._land : (this._land = { of: u.relief, k: u.relief.stark, at: groundAt(u) })).at, a = ((u.nord ?? 0) * Math.PI) / 180, cs = Math.cos(a), sn = Math.sin(a);
      const free = () => { const p = this._axes().at; for (let k = 0.35; k <= 1.001; k += 0.13) { const X = c.x + (p[0] - c.x) * k - u.x, Z = c.z + (p[2] - c.z) * k - u.z, e = X * cs + Z * sn, n = X * sn - Z * cs; if (Math.hypot(e, n) < u.radius && y(e, n) + 5 * k > c.y + (p[1] - c.y) * k) return false; } return true; };
      while (c.pitch < 1.45 && !free()) c.pitch = Math.min(1.45, c.pitch + 0.03);
    }

    _draw() {
      if (this._floor.outside) this._overHill();
      try { if (!this._scene) { this._scene = new Scene(this._gl); this._scene.onphoto = () => this._frame(); } }
      catch (err) {
        if (!this._noGl) { this._noGl = true; console.warn("Raumblick:", err); const h = this.shadowRoot.querySelector(".hint"); h.textContent = "Dieses Gerät kann die 3D-Ansicht nicht zeigen."; }
        return false;
      }
      const L = this._live, home = this._carHome() && L?.platz, spot = L?.platz && (home || this._liveConf().autogeist !== false) ? (home ? L.platz : { ...L.platz, fern: true }) : null, parked = spot && L.platz.floor === this._floor ? spot : null;
      if (this._floor.outside) this._floor.data.car = spot; else this._floor.car = parked;
      const key = this._floor.id + this._style() + (spot ? (spot.fern ? "fern" : "da") : "") + (this._floor.outside ? `${this._loads}.${this._linked}` : this._linked);
      if (this._built !== key) { this._built = key; try { this._floor.outside ? this._scene.buildHouse(this._floor.data, this._style()) : this._scene.build(this._floor, this._style()); } catch (err) { console.error("Raumblick:", err); this._defect = true; this._oldHint(); } this._card.classList.toggle("day", !!STYLES[this._style()].day); }
      this._stamp = (this._stamp ?? 0) + 1;
      const swinging = this._moveHoles(), hole = (o) => this._holeNow.get(o.id) ?? { auf: 0.6, zu: 0 };
      if (!this._floor.outside) {
        const all = this._floor.rooms.flatMap((r) => r.lamps ?? []), sig = key + this._scene.segs.filter((q) => q.hole).map((q) => Math.round(hole(q.hole).auf * 4)).join("");
        if (this._shaded !== sig) { this._shaded = sig; all.forEach((l, i) => { l.layer = Math.min(i, 63); }); this._scene.shade(all, (o) => hole(o).auf); }
      } else this._shaded = null;
      const c = this._cam, ax = this._axes(), { _w: w, _h: h } = this, near = this._floor.outside ? Math.max(0.3, c.dist * 0.03) : 0.1, far = c.dist * 3 + (this._floor.outside ? 900 : 60);
      const row = (v) => [v[0], v[1], v[2], -(v[0] * ax.at[0] + v[1] * ax.at[1] + v[2] * ax.at[2])], R = row(ax.r), U = row(ax.u), Z = row(ax.f);
      const X = R.map((v, i) => (2 * ax.F * v) / w + ((2 * c.ox) / w - 1) * Z[i]), Y = U.map((v, i) => (2 * ax.F * v) / h + (1 - (2 * c.oy) / h) * Z[i]);
      const D = Z.map((v, i) => ((far + near) / (far - near)) * v - (i === 3 ? (2 * far * near) / (far - near) : 0));
      const matrix = new Float32Array([0, 1, 2, 3].flatMap((i) => [X[i], Y[i], D[i], Z[i]]));
      const lights = [], halos = [];
      const goal = this._floor.outside && this._apart ? 1 : 0, was = this._spread ?? 0;
      this._spread = !this._floor.outside || matchMedia("(prefers-reduced-motion:reduce)").matches || Math.abs(goal - was) < 0.004 ? goal : was + (goal - was) * 0.11;
      const pulling = this._floor.outside && this._spread !== goal;
      if (this._floor.outside && this._spread > 0.03) this._floor.data.floors.forEach((f, i) => { for (const r of f.rooms) for (const l of r.lamps ?? []) {
        const on = this._isOn(l.id), col = this._color(l.id), v = on ? clamp((this._hass.states[l.id].attributes.brightness ?? 220) / 255, 0.25, 1) : 0;
        l.show = v ? col.map((q) => mix(0.32, mix(q / 255, 1, 0.45), v)) : this._style() === "neon" ? [0.24, 0.31, 0.5] : [0.62, 0.6, 0.57];
        if (v) lights.push({ p: [l.x, (l.y ?? 1.8) + f.elevation + i * LIFT * this._spread, l.z], c: col.map((q) => ((q / 255) * (this._style() === "neon" ? 3.6 : 2.2) * v * this._spread) / Math.sqrt(r.lamps.filter((o) => o.id === l.id).length)), g: r.group ?? 0, layer: 0 });
      } });
      for (const r of this._floor.rooms) for (const l of r.lamps ?? []) {
        const { v, c: col } = this._glow.get(l.id) ?? { v: 0, c: [255, 200, 113] }, share = r.lamps.filter((o) => o.id === l.id).length;
        l.show = v ? col.map((q) => mix(0.32, mix(q / 255, 1, 0.45), v)) : this._style() === "neon" ? [0.24, 0.31, 0.5] : [0.62, 0.6, 0.57];
        if (r.vis < 1) l.show = l.show.map((q) => q * (0.3 + 0.7 * r.vis));
        const [x, y] = this._pt(l.x, l.y ?? 1.8, l.z);
        l.hit = [x, y];
        if (!v) continue;
        lights.push({ p: [l.x, l.y ?? 1.8, l.z], c: col.map((q) => ((q / 255) * (this._style() === "neon" ? 3.6 : 2.2) * v) / Math.sqrt(share)), g: r.group ?? 0, layer: l.layer ?? 0, own: r === this._room, r2: l.umriss ? l.leib : 0 });
        halos.push({ x, y, v: v * (0.25 + 0.75 * (r.vis ?? 1)), c: col });
      }
      // Fernseher werfen einen schwachen Schein in den Raum, in der Farbe ihres Bildes; Wände lässt er nicht durch
      for (const b of this._floor.schirme ?? []) {
        const q = this._tv?.get(b.schirm), r = this._floor.rooms.find((k) => k.walls && inside([b.x, b.z], k.pts)); if (!q?.schein || !r) continue;
        const v = (this._style() === "neon" ? 1.5 : this._style() === "wohnlich" ? 1.15 : 0.8) * (q.laeuft ? 1 : 0.55);
        lights.push({ p: [b.x - Math.sin(b.rot) * 0.55, b.y + b.h * 0.45, b.z + Math.cos(b.rot) * 0.55], c: q.schein.map((k) => k * v), g: r.group ?? 0, layer: 0, own: true, r2: -1 });
      }
      lights.sort((a, b) => b.own - a.own);
      const more = this._scene.draw({ luft: () => this._luftTint(), eye: this._axes().at, look: [c.x, c.z], matrix, lights, toCam: [Math.sin(c.yaw), Math.cos(c.yaw)], focus: this._room, vis: (r) => (this._floor.outside ? 1 : clamp(((r.vis ?? 1) - 0.25) / 0.75, 0, 1)), spread: this._floor.outside ? this._spread : 0, hole, lit: (r) => !!r?.lights && this._lampsOn(r).length > 0, sun: this._floor.outside ? this._sun() : null, ...(this._floor.outside ? this._air() : {}) });
      if (this._floor.outside) this._paintSky();
      this._skyCv.style.display = this._floor.outside ? "" : "none";
      clearTimeout(this._fxT); cancelAnimationFrame(this._fxR); this._fx();
      const g = this._ctx, rad = clamp((ax.F / c.dist) * 0.55, 14, 90);
      g.setTransform(this._dpr, 0, 0, this._dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      for (const { x, y, v, c: col } of halos) { const q = g.createRadialGradient(x, y, 0, x, y, rad); q.addColorStop(0, rgba(col, 0.5 * v)); q.addColorStop(0.35, rgba(col, 0.16 * v)); q.addColorStop(1, rgba(col, 0)); g.fillStyle = q; g.fillRect(x - rad, y - rad, rad * 2, rad * 2); }
      if (this._topic === "geraet") {
        const id = this._one.id, at = [...this._floor.rooms.flatMap((r) => r.lamps ?? []).filter((l) => l.id === id).map((l) => l.hit), ...(this._holeAt ?? []).filter((q) => q.f === this._floor && (q.o.cover === id || q.o.contact === id)).map((q) => this._pt(q.x, 1.1, q.z)), ...(this._marks ?? []).filter((q) => q.m.id === id && !(this._holeAt ?? []).some((z) => z.o.cover === id)).map((q) => this._pt(q.m.x, q.m.y ?? markHeight(this._hass, id), q.m.z))];
        for (const [x, y] of at) { g.beginPath(); g.arc(x, y, 21, 0, 7); g.lineWidth = 5; g.strokeStyle = "rgba(10,14,20,.55)"; g.stroke(); g.lineWidth = 2.5; g.strokeStyle = "#ffc871"; g.stroke(); }
      }
      const sel = this._brush?.mode === "boden" && this._brush.raum && this._floor.rooms.find((r) => r.id === this._brush.raum.id);
      if (sel) { g.beginPath(); sel.pts.forEach(([x, z], i) => { const p = this._pt(x, 0.03, z); i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]); }); g.closePath(); g.lineJoin = "round"; g.lineWidth = 6; g.strokeStyle = "rgba(10,14,20,.5)"; g.stroke(); g.lineWidth = 3; g.strokeStyle = "#ffc871"; g.stroke(); }
      this._markPlaces();
      this._labels();
      // Rot atmet langsam; dafür reichen wenige Bilder je Sekunde
      clearTimeout(this._luftT); if (!document.hidden && !this._brush && !this._werk && this._show("schein") && !matchMedia("(prefers-reduced-motion:reduce)").matches && this._luftHaus() === 2) this._luftT = setTimeout(() => this.isConnected && this._frame(), 90);
      return more || swinging || pulling;
    }

    _labels() {
      const g = this._ctx, st = STYLES[this._style()], day = !!st.day;
      g.textAlign = "center"; g.textBaseline = "middle"; g.lineJoin = "round";
      // Was ein eigenes Symbol im Plan hat, steht nicht noch einmal unter dem Raumnamen
      const placed = new Set((this._marks ?? []).map((q) => q.m.power).filter(Boolean));
      const used = (this._marks ?? []).filter((q) => q.at).map(({ at, b }) => { const w = b.offsetWidth || 26, h = b.offsetHeight || 26; return { x: at.x - w / 2, y: at.y - h / 2, w, h }; });
      const luftOf = (r) => this._luft(r)?.stufe ?? 0, big = this._w < 620 ? 13 : this._card.classList.contains("gross") ? 18 : 15, sizes = [big, big - 1.5, big - 3], area = (r) => (r.area2 ??= Math.abs(r.pts.reduce((q, [x, z], i) => { const [u, w] = r.pts[(i + 1) % r.pts.length]; return q + x * w - u * z; }, 0)));
      for (const b of this._floor.schirme ?? []) b.schild = null;
      // Von weitem ist der Bildschirm zu klein zum Lesen: Dann steht der Titel darüber
      if (this._show("symbole") && !this._brush && !this._werk && !this._room && !(this._topic && this._topic !== "geraet")) for (const b of this._floor.schirme ?? []) {
        const s = this._hass.states[b.schirm]; if (!["playing", "paused"].includes(s?.state)) continue; const co = Math.cos(b.rot) * b.w / 2, si = Math.sin(b.rot) * b.w / 2, p = this._pt(b.x - co, b.y, b.z - si), q = this._pt(b.x + co, b.y, b.z + si), m = this._pt(b.x, b.y + b.h, b.z); if (Math.hypot(p[0] - q[0], p[1] - q[1]) > 110) continue;
        let t = s.attributes.media_title ?? s.attributes.app_name; if (!t) continue; g.font = `600 ${big - 1}px Roboto,system-ui,sans-serif`; const most = 150; if (g.measureText(t).width > most) { while (g.measureText(`${t}…`).width > most) t = t.slice(0, -1); t = `${t.trimEnd()}…`; }
        const w = g.measureText(t).width + 38, h = 26, x = clamp(m[0], w / 2 + 4, this._w - w / 2 - 4), y = m[1] - 20; if (m[1] < 70 || m[1] > this._h) continue;
        used.push({ x: x - w / 2, y: y - h / 2, w, h }); b.schild = [x, y, w, h]; g.globalAlpha = 1; g.beginPath(); g.roundRect(x - w / 2, y - h / 2, w, h, 13); g.fillStyle = "rgba(12,20,27,.9)"; g.fill(); g.beginPath(); g.moveTo(m[0] - 5, y + h / 2 - 0.5); g.lineTo(m[0] + 5, y + h / 2 - 0.5); g.lineTo(m[0], y + h / 2 + 5); g.fill();
        const ix = x - w / 2 + 11; g.strokeStyle = "#8fd3ff"; g.lineWidth = 1.7; g.strokeRect(ix, y - 5.5, 13, 9); g.beginPath(); g.moveTo(ix + 3, y + 6.5); g.lineTo(ix + 10, y + 6.5); g.stroke(); g.textAlign = "left"; g.fillStyle = "#e8eff5"; g.fillText(t, ix + 19, y + 0.5); g.textAlign = "center";
      }
      // Kleine Räume zuerst: Sie haben am wenigsten Ausweichplätze
      for (const r of this._room || (this._topic && this._topic !== "geraet") ? [] : [...this._floor.rooms].sort((a, b) => !!b.schild - !!a.schild || area(a) - area(b))) {
        r.box = null; const spots = (r.schild ? [r.schild] : (r.spots2 ??= roomSpots(r))).map(([x, z]) => this._pt(x, 0.05, z));
        const use = this._strom ? this._watts([r], placed) : null, luft = this._luft(r), warm = this._show("temp") ? this._temp(r) : null, co = luft ? `● ${luft.text}` : null, full = [warm, co, use !== null && use >= 0.05 ? wattText(use) : null].filter(Boolean).join(" · "), subs = [full, ...(co ? [[warm, co].filter(Boolean).join(" · "), co, "●"] : []), ""].filter((t, i, all) => all.indexOf(t) === i), words = r.label.split(/ |(?<=\/)/);
        const forms = !this._show("namen") ? [[]] : [[r.label], ...(words.length > 1 ? [[words.slice(0, -1).join(" "), words.at(-1)]] : [])];
        const px = r.pts.map(([x, z]) => this._pt(x, 0.05, z)[0]), room = Math.max(...px) - Math.min(...px);
        let hit = null;
        search: for (const size of sizes) for (const sub of subs) for (const lines of forms) {
          g.font = `600 ${size}px Roboto,system-ui,sans-serif`;
          if (!lines.length && !sub) break search;
          const wide = Math.max(0, ...lines.map((t) => g.measureText(t).width)), w = Math.max(wide, sub ? g.measureText(sub).width * 0.9 : 0) + 4, h = lines.length * (size + 2) + (sub ? size + 1 : 0);
          if (!r.schild && wide > room * 1.05 && !(lines === forms.at(-1) && size === sizes[2] && wide < room * 1.45)) continue;
          const last = r.spotNow ?? 0;
          for (const k of [last, ...spots.keys()]) {
            const p = spots[k]; if (!p) continue;
            const x = p[0] - w / 2, y = p[1] - h / 2;
            if (x < 3 || x + w > this._w - 3 || y < 3 || y + h > this._h - 3) continue;
            if (!r.schild && used.some((u) => x < u.x + u.w + 1 && u.x < x + w + 1 && y < u.y + u.h && u.y < y + h)) continue;
            r.spotNow = k; hit = { x: p[0], y, w, h, size, sub, lines }; used.push({ x, y, w, h }); break search;
          }
        }
        if (!hit) continue; // kein Platz: Der Name erscheint beim Heranzoomen
        r.box = hit;
        if (this._werk?.kind === "stuff" && !this._werk.look) { const w = hit.w + 14, h = hit.h + 8; g.globalAlpha = 1; g.beginPath(); g.roundRect(hit.x - w / 2, hit.y - 4, w, h, 9); g.fillStyle = this._werk.drag?.r === r ? "rgba(255,200,113,.55)" : day ? "rgba(255,255,255,.45)" : "rgba(16,26,36,.5)"; g.fill(); g.lineWidth = 1.5; g.setLineDash([4, 4]); g.strokeStyle = "#ffc871"; g.stroke(); g.setLineDash([]); }
        g.globalAlpha = r.vis ?? 1;
        const write = (t, y, font, col) => { g.font = font; g.lineWidth = 3.5; g.strokeStyle = day ? "rgba(255,255,255,.8)" : "rgba(8,10,16,.78)"; g.strokeText(t, hit.x, y); g.fillStyle = col; g.fillText(t, hit.x, y); };
        let y = hit.y + (hit.size + 2) / 2;
        for (const t of hit.lines) { write(t, y, `600 ${hit.size}px Roboto,system-ui,sans-serif`, day ? "#1b2229" : "#f6f9fc"); y += hit.size + 2; }
        if (hit.sub.includes("●")) {
          // Der Punkt trägt die Ampelfarbe, der Rest bleibt schlicht
          const font = `400 ${hit.size - 1}px Roboto,system-ui,sans-serif`, [a, b] = hit.sub.split("●"), rad = hit.size * 0.33, gap = b ? 1 : 0; g.font = font; const wa = g.measureText(a).width + (a ? 3 : 0), wb = g.measureText(b).width, x0 = hit.x - (wa + rad * 2 + gap + wb) / 2, mid = hit.x;
          g.textAlign = "left"; hit.x = x0; if (a) write(a, y, font, day ? "#3d4a55" : "#d5dee7"); hit.x = x0 + wa + rad * 2 + gap; if (b) write(b, y, font, day ? "#3d4a55" : "#d5dee7"); g.textAlign = "center"; hit.x = mid;
          g.beginPath(); g.arc(x0 + wa + rad, y - 0.5, rad, 0, 7); g.lineWidth = 3; g.strokeStyle = day ? "rgba(255,255,255,.9)" : "rgba(8,10,16,.78)"; g.stroke(); g.fillStyle = day ? ["#23a566", "#f0a800", "#e23b2e"][luftOf(r)] : LUFT[luftOf(r)]; g.fill();
        } else if (hit.sub) write(hit.sub, y, `400 ${hit.size - 1}px Roboto,system-ui,sans-serif`, day ? "#3d4a55" : "#d5dee7");
      }
      g.globalAlpha = 1;
    }

    /* ---------- Tippen, Drehen, Zoomen ---------- */

    _bindCanvas() {
      const cv = this._cv, at = (e) => { const b = cv.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
      const spread = () => { const [a, b] = [...this._pointers.values()]; return Math.hypot(a[0] - b[0], a[1] - b[1]); };
      const middle = () => { const [a, b] = [...this._pointers.values()]; return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; };
      // Hält den Punkt `g` auf dem Boden unter dem Finger fest; so schieben und zoomen zwei Finger zugleich
      const hold = (g, p) => {
        const q = this._ground(...p), far = this._floor.outside ? (this._floor.data.umgebung?.radius ?? 20) : 0, pts = far ? this._extent().map(([x, z]) => [x, z]).concat([[this._floor.base.x0 - far, this._floor.base.z0 - far], [this._floor.base.x1 + far, this._floor.base.z1 + far]]) : this._extent();
        if (Math.abs(q[0]) > 1e5 || Math.abs(g[0]) > 1e5) return;
        ["x", "z"].forEach((k, i) => { const v = pts.map((t) => t[i]); this._cam[k] = clamp(this._cam[k] + g[i] - q[i], Math.min(...v) - 2, Math.max(...v) + 2); });
      };
      cv.addEventListener("contextmenu", (e) => e.preventDefault());
      cv.addEventListener("pointerdown", (e) => {
        this._pointers.set(e.pointerId, at(e));
        try { cv.setPointerCapture(e.pointerId); } catch { /* Zeiger schon weg */ }
        if (this._pointers.size === 1 && ["bereich", "breite"].includes(this._brush?.mode) && this._strokeTo(at(e), 0)) { this._down = { stroke: true, moved: true }; return; }
        if (this._stroke) { this._stroke = null; this._fx(); }
        if (this._werk?.drag) { this._werk.drag = null; this._editEnd(); }
        if (this._pointers.size === 1 && this._werk && this._editDown(at(e))) { this._down = { edit: true, moved: true }; return; }
        if (this._pointers.size === 1) this._down = { p: at(e), pan: e.pointerType === "mouse" && (e.button === 2 || e.shiftKey) ? this._ground(...at(e)) : null, moved: false, yaw: this._cam.yaw, pitch: this._cam.pitch };
        else if (this._pointers.size === 2) { this._down = { moved: true }; this._trip = null; this._pinch = { d: spread(), s: this._cam.dist, g: this._ground(...middle()) }; }
      });
      // Lange drücken zeigt das Menü einer Lampe, ohne sie zu schalten
      cv.addEventListener("pointerdown", (e) => {
        clearTimeout(this._holdT); if (this._pointers.size !== 1 || this._brush || this._room || !this._floor || this._floor.outside || e.button) return;
        const p = at(e), d = this._down;
        this._holdT = setTimeout(() => { if (this._down !== d || !d?.p || d.moved || this._pointers.size !== 1) return; const q = this._thingAt(p); if (!q) return; d.moved = true; d.p = null; navigator.vibrate?.(12); this._choose(q.id, q.r); }, 480);
      });
      cv.addEventListener("contextmenu", (e) => { if (this._thingAt && !this._room && this._floor && !this._floor.outside && this._thingAt(at(e))) e.preventDefault(); });
      cv.addEventListener("pointermove", (e) => {
        if (!this._pointers.has(e.pointerId)) return;
        const p = at(e), d = this._down;
        this._pointers.set(e.pointerId, p);
        if (this._pinch && this._pointers.size === 2) { this._trip = null; this._cam.dist = clamp((this._pinch.s * this._pinch.d) / spread(), 4, this._floor.outside ? 700 : 90); hold(this._pinch.g, middle()); return this._frame(); }
        if (d?.stroke) return void this._strokeTo(p, 1);
        if (d?.edit) return void this._editMove(p);
        if (!d?.p) return;
        const dx = p[0] - d.p[0], dy = p[1] - d.p[1];
        if (!d.moved && Math.hypot(dx, dy) < 8) return;
        d.moved = true;
        this._trip = null;
        if (d.pan) { hold(d.pan, p); return this._frame(); }
        this._cam.yaw = d.yaw - dx * 0.007;
        this._cam.pitch = clamp(d.pitch + (e.pointerType === "mouse" || this._config.voll || this._brush || this._werk ? dy * 0.005 : 0), this._floor.outside ? 0.07 : 0.3, 1.5);
        if (this._floor.outside) this._above();
        this._frame();
      });
      const up = (e) => {
        const tap = e.type === "pointerup" && this._pointers.size === 1 && this._down?.p && !this._down.moved;
        if (this._down?.edit && this._werk?.drag) { const D = this._werk.drag; this._werk.drag = null; if (D.moved || D.neu) this._editEnd(); else if (D.tap) this._editTap(at(e)); else this._fx(); }
        if (this._down?.stroke) { if (e.type === "pointerup") this._strokeTo(at(e), 2); else { this._stroke = null; this._fx(); } }
        clearTimeout(this._holdT);
        this._pointers.delete(e.pointerId);
        if (this._pointers.size < 2) this._pinch = null;
        if (tap) this._tap(at(e));
        if (!this._pointers.size) this._down = null;
      };
      cv.addEventListener("wheel", (e) => {
        if (!this._config.voll && !e.ctrlKey) return;
        e.preventDefault();
        this._trip = null;
        this._cam.dist = clamp(this._cam.dist * Math.exp(e.deltaY * 0.001), 4, this._floor.outside ? 700 : 90);
        this._frame();
      }, { passive: false });
      cv.addEventListener("pointerup", up);
      cv.addEventListener("pointercancel", up);
    }

    /** Abstand eines Tipps zu einer Tür oder einem Fenster in Bildpunkten; 0 bis 8 heißt getroffen. */
    _holeHit(q, p) {
      const w = q.o.width / 2, lo = q.o.sill ?? 0, hi = Math.min(lo + (q.o.height ?? 2), 2.2), c = [[-w, lo], [w, lo], [w, hi], [-w, hi]].map(([t, y]) => this._pt(q.x + q.u[0] * t, y, q.z + q.u[1] * t));
      const m = [0, 1].map((k) => c.reduce((a, v) => a + v[k], 0) / 4), d = Math.hypot(m[0] - p[0], m[1] - p[1]);
      return inside(p, c) ? Math.min(8, d) : d;
    }

    /** Lampe, Jalousie oder verknüpfte Tür unter einem Bildpunkt der Übersicht. */
    /** Abstand eines Tipps zu einer Leuchte in Bildpunkten; auf dem Modell selbst 0. */
    _lampDist(l, p) {
      let d = l.hit ? Math.hypot(l.hit[0] - p[0], l.hit[1] - p[1]) : 99; if (!l.umriss) return d;
      const F = this._axes().F, q = l.umriss.map((b) => { const s = this._pt(...b.p); return [s[0], s[1], (b.r * F) / s[2]]; });
      q.forEach((b, i) => { const a = q[i - 1] ?? b, dx = b[0] - a[0], dy = b[1] - a[1], k = clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1), 0, 1), e = Math.hypot(p[0] - a[0] - dx * k, p[1] - a[1] - dy * k) - Math.max(a[2] + (b[2] - a[2]) * k, 0); d = Math.min(d, e <= 0 ? 0 : e + 10); });
      return d;
    }
    _thingAt(p) {
      const lamps = this._floor.rooms.flatMap((r) => (r.lamps ?? []).map((l) => ({ id: l.id, r, lamp: true, d: this._lampDist(l, p), max: l.spot ? 24 : 17 })));
      const holes = (this._holeAt ?? []).filter((q) => q.f === this._floor).map((q) => ({ id: q.o.cover ?? q.o.contact, r: q.rooms.at(-1), d: this._holeHit(q, p), max: 20 }));
      const F = this._floor, tvs = (F.schirme ?? []).map((b) => { const co = Math.cos(b.rot), si = Math.sin(b.rot), q = [[-1, 0], [1, 0], [1, 1], [-1, 1]].map(([x, y]) => this._pt(b.x + (x * b.w * co) / 2, b.y + y * b.h, b.z + (x * b.w * si) / 2)); return { id: b.schirm, r: F.rooms.find((r) => inside([b.x, b.z], r.pts)) ?? null, d: inside(p, q) || (b.schild && Math.abs(p[0] - b.schild[0]) < b.schild[2] / 2 && Math.abs(p[1] - b.schild[1]) < 20) ? 4 : 99, max: 20 }; });
      return [...lamps, ...holes, ...tvs].filter((q) => q.d < q.max).sort((a, b) => a.d - b.d)[0] ?? null;
    }
    /** Hat die Lampe mehr zu bieten als an und aus? */
    _lampRich(id) { return (this._hass.states[id]?.attributes.supported_color_modes ?? []).some((m) => m !== "onoff"); }
    /** Tipp auf eine Lampe: schalten. Beim Einschalten einer dimmbaren Lampe erscheint dazu ihr kleines Menü. */
    _lampTap(id, room) {
      if (this._gone(id)) return this._choose(id, room);
      const on = !this._isOn(id);
      this._toggle(id);
      if (this._topic === "geraet" || (on && this._lampRich(id))) this._choose(id, room);
    }
    _tap(p) {
      if (!this._floor) return;
      if (this._werk) return void this._editTap(p);
      if (this._brush?.mode === "boden") return void this._layFloor(this._ground(...p)); if (this._brush) { const h = ["bereich", "breite"].includes(this._brush.mode) ? null : this._face(p); return void (h && this._coat(h)); }
      // Symbole wie Auto oder Lautsprecher: Tippen öffnet sie, Wischen und Zoomen geht auch über ihnen
      const near2 = (x, y) => Math.hypot(x - p[0], y - p[1]), signs = this._room ? [] : (this._marks ?? []).filter((q) => q.at && Math.abs(q.at.x - p[0]) < Math.max(18, q.b.offsetWidth / 2 + 5) && Math.abs(q.at.y - p[1]) < Math.max(18, q.b.offsetHeight / 2 + 5)).sort((a, b) => near2(a.at.x, a.at.y) - near2(b.at.x, b.at.y));
      if (!this._room && !this._floor.outside) {
        // Lampen schalten direkt; Jalousien und verknüpfte Türen lassen sich auswählen
        const best = this._thingAt(p);
        if (best && !(signs[0] && near2(signs[0].at.x, signs[0].at.y) < best.d)) return best.lamp ? this._lampTap(best.id, best.r) : this._choose(best.id, best.r);
      }
      if (signs[0]) return signs[0].b.onclick();
      const car = !this._room && this._live?.auto ? this._live.platz : null;
      if (car && (this._carHome() || this._liveConf().autogeist !== false) && (this._floor.outside ? !this._apart && !this._behind([car.x, 0.8, car.z]) : car.floor === this._floor)) {
        // Das Auto antippen, auch wenn es gerade nur blass zu sehen ist
        const y0 = this._floor.outside ? car.y : car.y - car.floor.elevation;
        for (const y of [1.3, 0.8, 0.3]) { const q = this._ground(...p, y0 + y), dx = q[0] - car.x, dz = q[1] - car.z, u = dx * Math.cos(car.rot) + dz * Math.sin(car.rot), v = -dx * Math.sin(car.rot) + dz * Math.cos(car.rot); if (Math.abs(u) < (y > 1 ? 0.8 : 1) && Math.abs(v) < (y > 1 ? 1.5 : 2.4)) return this._openTopic("auto"); }
      }
      if (this._floor.outside) {
        // Tipp aufs Haus öffnet die getroffene Etage; das Dach gehört zur obersten
        const { floors } = this._floor.data, { base, top } = this._floor;
        if (this._apart) {
          for (let i = floors.length - 1; i >= 0; i--) for (let y = floors[i].elevation + 1.2; y >= floors[i].elevation; y -= 0.15) {
            const q = this._ground(...p, y + i * LIFT * this._spread), r = floors[i].rooms.find((w) => w.walls && inside(q, w.pts));
            if (r) { this._floorTabs.find((t) => t.f === floors[i])?.b.click(); return this._enter(r); }
          }
          return;
        }
        for (let y = top; y >= 0; y -= 0.1) {
          const q = this._ground(...p, y), f = [...floors].reverse().find((x) => x.elevation <= y + 0.01), roof = q[0] > base.x0 && q[0] < base.x1 && q[1] > base.z0 && q[1] < base.z1;
          if (f && (y > base.y ? roof : y < f.elevation + f.height && f.rooms.some((r) => r.walls && inside(q, r.pts)))) return this._floorTabs.find((t) => t.f === f)?.b.click();
        }
        return;
      }
      if (this._room) {
        const near = this._room.lamps.map((l) => ({ l, d: this._lampDist(l, p) })).sort((a, b) => a.d - b.d)[0];
        if (near && near.d < 24) return this._toggle(near.l.id);
        const door = (this._holeAt ?? []).filter((q) => q.f === this._floor && q.rooms.includes(this._room)).map((q) => ({ q, d: this._holeHit(q, p) })).sort((a, b) => a.d - b.d)[0];
        if (door && door.d < 20) return this._choose(door.q.o.cover ?? door.q.o.contact);
      }
      // Der kleinste getroffene Raum gewinnt (ein Raum kann in einer Außenfläche liegen)
      const area = (r) => Math.abs(r.pts.reduce((s, [x, z], i) => { const [u, w] = r.pts[(i + 1) % r.pts.length]; return s + x * w - u * z; }, 0));
      const hit = this._floor.rooms.filter((r) => inside(this._ground(...p), r.pts)).sort((a, b) => area(a) - area(b))[0];
      if (!hit) return this._leave();
      if (hit !== this._room) this._enter(hit);
    }
  }


  Object.assign(RaumblickCard.prototype, {
    /* ---------- Live-Daten: suchen und im Plan verankern ---------- */

    _liveConf() { return (this._editor?.showing ? this._editor.doc.live : this._config.live ?? this._raw?.live) ?? {}; },

    _linkLive() {
      const conf = this._liveConf(), { states, areas = {} } = this._hass, house = this._floors[0]?.outside ? this._floors[0] : null, plans = this._floors.filter((f) => !f.outside), old = this._live;
      const L = (this._live = findLive(this._hass, conf, new Set(this._config.ausblenden ?? [])));
      if (!conf.pv && ok(states[house?.data.dach?.sensor])) L.pv = house.data.dach.sensor;
      L.lauf = old?.lauf ?? {}; L.fahrt = old?.fahrt ?? null;
      for (const f of this._floors) { f.autos = []; f.car = null; }
      const rooms = plans.flatMap((f) => f.rooms.map((r) => ({ f, r }))), named = (re) => rooms.find(({ r }) => re.test(r.label ?? r.name ?? ""));
      const technik = named(/technik|hausanschluss|heizraum|keller/i), base = house?.base;
      L.hub = technik ? [technik.r.mid[0], technik.f.elevation + 1.2, technik.r.mid[1]] : base ? [(base.x0 + base.x1) / 2, 1.2, (base.z0 + base.z1) / 2] : null;
      if (conf.zaehlerplatz) L.hub = [...conf.zaehlerplatz];
      if (L.auto) {
        const at = conf.autoplatz, spot = rooms.find(({ r }) => at && inside([at.x, at.z], r.pts)) ?? rooms.find(({ r }) => L.auto.area && r.area === L.auto.area) ?? named(/carport|garage|stellplatz|einfahrt/i);
        if (spot || at) {
          const pts = spot?.r.pts ?? [], len = [0, 1].map((k) => Math.max(...pts.map((p) => p[k])) - Math.min(...pts.map((p) => p[k])));
          L.platz = at ? { x: at.x, z: at.z, rot: ((at.rot ?? 0) * Math.PI) / 180 } : { x: spot.r.mid[0], z: spot.r.mid[1], rot: len[0] > len[1] ? -Math.PI / 2 : 0 };
          const mod = conf.automodell, plan = (this._editor?.showing ? this._editor.doc : this._raw)?.modelle; if (mod && isOpen(plan?.[mod.modell])) L.platz.modell = { modell: plan[mod.modell], w: mod.w, d: mod.d, h: mod.h, dreh: mod.dreh ?? (mod.w > mod.d ? 90 : 0) };
          L.platz.farbe = conf.autofarbe;
          L.platz.y = spot ? spot.f.elevation : -0.2; L.platz.floor = spot?.f ?? null; L.platz.r = spot?.r ?? null;
        }
      }
      // Tonnen neben dem Haus, an einer freien Stelle
      if (house && L.tonnen.length) {
        const b = base, m = (b.z0 + b.z1) / 2, tries = [[b.x1 + 0.7, m, Math.PI / 2], [b.x0 - 0.7, m, -Math.PI / 2], [(b.x0 + b.x1) / 2, b.z1 + 0.7, 0], [(b.x0 + b.x1) / 2, b.z0 - 0.7, Math.PI]], own = conf.tonnenplatz, free = tries.find(([x, z]) => !rooms.some(({ r }) => inside([x, z], r.pts))) ?? tries[0];
        L.stelle = own ? { x: own.x, z: own.z, rot: ((own.rot ?? 0) * Math.PI) / 180 } : { x: free[0], z: free[1], rot: free[2] };
      }
      if (house) {
        house.data.live = L;
        const d = house.data, top = house.top;
        house.data.floors.forEach((f, i) => house.autos.push({ kind: "etage", f, stufe: i, x: base.x1, y: 0, z: base.z1 }));
        if (L.pv) house.autos.push({ kind: "energie", rolle: "pv", x: (base.x0 + base.x1) / 2, y: top + 1.6, z: (base.z0 + base.z1) / 2 });
        // Netz: von der nächsten Straße, sonst von der Grundstücksseite
        let best = null; const u = d.umgebung;
        if (u) { const to = mapper(u); for (const w of u.ways) if (w.k === "road") w.p.forEach((q, i) => { const e = w.p[i + 1]; if (!e) return; for (let k = 0; k <= 1; k += 0.1) { const m = [q[0] + (e[0] - q[0]) * k, q[1] + (e[1] - q[1]) * k], p = to(m), l = Math.hypot(p[0] - L.hub[0], p[1] - L.hub[2]); if (l < 60 && (!best || l < best.l)) best = { l, p, y: groundAt(u)(m[0], m[1]) }; } }); }
        L.strasse = best ? [best.p[0], best.y + 0.5, best.p[1]] : [base.x0 - 9, 0.2, L.hub[2]];
        if (L.netz) house.autos.push({ kind: "energie", rolle: "netz", x: L.strasse[0], y: L.strasse[1] + 1.6, z: L.strasse[2] });
        if (L.platz) house.autos.push({ kind: "auto", x: L.platz.x, y: L.platz.y + 2.9, z: L.platz.z });
        if (L.stelle) house.autos.push({ kind: "haushalt", rolle: "tonne", x: L.stelle.x, y: 1.5, z: L.stelle.z });
      }
      // Wärmepumpe: eigener Platz aus dem Editor, sonst ihr Raum
      if (L.pumpe) {
        const at = conf.pumpenplatz, spot = rooms.find(({ r }) => (at ? r.walls && inside([at.x, at.z], r.pts) : L.pumpe.area && r.area === L.pumpe.area)) ?? (at ? { f: technik?.f ?? plans[0], r: null } : technik);
        L.pumpe.lauf = old?.pumpe?.lauf ?? null;
        L.pumpe.platz = at ? [at.x, at.z] : spot?.r ? [spot.r.mid[0], spot.r.mid[1]] : null;
        if (spot?.f) spot.f.autos.push({ kind: "pumpe", room: spot.r, x: L.pumpe.platz[0], y: 1.3, z: L.pumpe.platz[1] });
      }
      if (L.platz?.floor) L.platz.floor.autos.push({ kind: "auto", room: L.platz.r, x: L.platz.x, y: L.platz.y - L.platz.floor.elevation + 2.1, z: L.platz.z });
      // Spielende Lautsprecher ohne eigenes Symbol erscheinen in der Raummitte
      // Fernseher: vorhandene zeigen das Gerät ihres Raums; fehlt einer im Plan, hängt vorläufig einer an der längsten freien Wand
      const shown = new Set(plans.flatMap((f) => [...f.boxes.map((b) => b.geraet), ...(f.marks ?? []).map((m) => m.id)]).filter(Boolean));
      for (const f of plans) {
        f.boxes = f.boxes.filter((b) => !b.auto); for (const b of f.boxes) if (b.type === "tv") b.schirm = b.geraet && b.geraet !== "-" && states[b.geraet] ? b.geraet : null;
        for (const r of f.rooms) for (const id of (r.items ?? []).filter((q) => domainOf(q) === "media_player" && !shown.has(q) && isTv(this._hass, q))) {
          const own = f.boxes.find((b) => b.type === "tv" && !b.geraet && !b.schirm && inside([b.x, b.z], r.pts)); shown.add(id);
          if (own) { own.schirm = id; continue; }
          let best = null; r.pts.forEach((a, i) => { const b = r.pts[(i + 1) % r.pts.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]); if (len < 1.5) return; const u = [(b[0] - a[0]) / len, (b[1] - a[1]) / len], cuts = [0, ...(r.openings ?? []).filter((o) => o.edge === i).flatMap((o) => [o.offset - o.width / 2, o.offset + o.width / 2]).sort((p, q) => p - q), len]; for (let k = 0; k + 1 < cuts.length; k += 2) { const l = cuts[k + 1] - cuts[k], m = (cuts[k] + cuts[k + 1]) / 2; if (!best || l > best.l) best = { l, p: [a[0] + u[0] * m, a[1] + u[1] * m], u }; } });
          if (!best) continue; let n = [-best.u[1], best.u[0]]; if (!inside([best.p[0] + n[0] * 0.2, best.p[1] + n[1] * 0.2], r.pts)) n = [-n[0], -n[1]];
          f.boxes.push({ type: "tv", auto: true, schirm: id, x: cm(best.p[0] + n[0] * 0.13), z: cm(best.p[1] + n[1] * 0.13), y: 0.75, w: 1.25, d: 0.06, h: 0.72, rot: Math.atan2(-n[0], n[1]) });
        }
        f.schirme = f.boxes.filter((b) => b.schirm);
      }
      const screens = new Set(plans.flatMap((f) => f.schirme.map((b) => b.schirm)));
      for (const f of plans) for (const r of f.rooms) { const id = r.items?.find((i) => domainOf(i) === "media_player" && !screens.has(i)); if (id && !(f.marks ?? []).some((m) => domainOf(m.id) === "media_player" && m.room === r)) f.autos.push({ kind: "musik", id, room: r, x: r.mid[0], y: 1.9, z: r.mid[1] - 0.5, spielt: true }); }
      void areas;
      this._watch.push(...[L.wetter, L.pv, L.netz, L.akku, "input_text.raumblick_erledigt", L.soc, L.mode, L.ziel, L.post, ...Object.values(L.auto ?? {}), ...(L.auto?.open ?? []), ...Object.values(L.box ?? {}), ...L.tonnen.map((t) => t.id), ...L.geraete.map((g) => g.id), ...L.warn, ...L.musik, ...L.kamera.map((k) => k.id), ...Object.values(L.pumpe ?? {})].filter((v) => typeof v === "string" && v.includes(".")));
      this._marksOf = null;
      if (!old) this._runs();
    },

    /** Auto und Wallbox melden beide ein angestecktes Kabel: Dann steht das Auto sicher zu Hause. */
    _carPlugged() {
      const L = this._live, st = this._hass.states;
      return !!L?.auto && st[L.auto.plug]?.state === "on" && st[L.box?.plug]?.state === "on";
    },

    /** Steht das Auto zu Hause? Ohne Standort gilt „geparkt“ als zu Hause. */
    _carHome() {
      const a = this._live?.auto, st = this._hass.states, t = st[a?.tracker], s = st[a?.state];
      if (!a) return false;
      if (ok(t)) return t.state === "home";
      if (ok(s) && /driv|fahr|moving|unterwegs/i.test(s.state)) return false;
      if (this._carPlugged()) return true;
      const p = this._live.fahrt, own = this._seen("auto-ort");
      if (own && Math.abs(own.t - (p?.ende ?? 0)) < 2) return own.da;
      return p?.da ?? true;
    },

    /**
     * Ohne Standort im Auto: Wer während der letzten Fahrt nicht zu Hause war und beim Abstellen zu Hause ankam,
     * hat das Auto mitgebracht. Kam niemand an, steht es woanders.
     */
    async _whereCar(now) {
      const L = this._live, a = L?.auto; if (!a?.state || a.tracker) return;
      const people = Object.keys(this._hass.states).filter((id) => id.startsWith("person.") && ["home", "not_home"].includes(this._hass.states[id].state) || (id.startsWith("person.") && ok(this._hass.states[id])));
      const got = await this._hass.callWS({ type: "history/history_during_period", start_time: new Date(now - 72 * 36e5).toISOString(), end_time: new Date(now).toISOString(), entity_ids: [a.state, ...people], minimal_response: true, no_attributes: true, significant_changes_only: false });
      const list = (got[a.state] ?? []).map((q) => [q.lc ?? q.lu, /driv|fahr|moving/i.test(q.s) ? 1 : OFF.includes(q.s) ? null : 0]).filter((q) => q[1] !== null);
      let von = null, ende = null; for (let i = 1; i < list.length; i++) { if (list[i][1] && !list[i - 1][1]) von = list[i][0]; if (!list[i][1] && list[i - 1][1]) ende = list[i][0]; }
      if (von === null || ende === null || ende < von) return void (L.fahrt = { ende: 0, da: null });
      const at = (l, t) => l.filter((q) => (q.lc ?? q.lu) <= t && !OFF.includes(q.s)).at(-1)?.s, out = people.map((id) => got[id] ?? []).filter((l) => l.length && [at(l, von - 60), ...l.filter((q) => (q.lc ?? q.lu) >= von - 60 && (q.lc ?? q.lu) <= ende).map((q) => q.s)].some((v) => v && v !== "home" && !OFF.includes(v)));
      L.fahrt = { ende: Math.round(ende), da: out.length ? out.some((l) => at(l, Math.min(now / 1000, ende + 600)) === "home") : null };
    },

    /** Liest alle paar Minuten den Leistungsverlauf: Was läuft, was ist fertig, wann war Post da? */
    async _runs() {
      clearTimeout(this._runT);
      if (!this.isConnected) return;
      this._runT = setTimeout(() => this._runs(), 150000);
      const L = this._live, now = Date.now(), ids = [...(L?.geraete ?? []).map((g) => g.id), ...(L?.post ? [L.post] : [])];
      if (document.hidden) return;
      try { await this._whereCar(now); this._refresh(); } catch { /* ohne Verlauf gilt „zu Hause“ */ }
      const W = L?.pumpe, wid = W?.modus ?? W?.leistung;
      if (wid) try {
        const day = new Date().setHours(0, 0, 0, 0), eve = new Date(day - 432e5).setHours(0, 0, 0, 0);
        const got = await this._hass.callWS({ type: "history/history_during_period", start_time: new Date(eve).toISOString(), end_time: new Date(now).toISOString(), entity_ids: [wid], minimal_response: true, no_attributes: true, significant_changes_only: false });
        const list = (got[wid] ?? []).filter((q) => !OFF.includes(q.s)).map((q) => [q.lc ?? q.lu, this._pumpMode(q.s, wid).an]), n = now / 1000;
        if (list.length && this._live?.pumpe) { let since = null; for (const [t, on] of list) since = on ? since ?? t : null; this._live.pumpe.lauf = { heute: pumpDay(list, day / 1000, n), gestern: pumpDay(list, eve / 1000, day / 1000), seit: since, ganz: list[0][0] <= eve / 1000 + 60 }; this._refresh(); }
      } catch { /* ohne Verlauf fehlen nur Laufzeit und Starts */ }
      if (!ids.length) return;
      try {
        const got = await this._hass.callWS({ type: "history/history_during_period", start_time: new Date(now - 14 * 36e5).toISOString(), end_time: new Date(now).toISOString(), entity_ids: ids, minimal_response: true, no_attributes: true, significant_changes_only: false });
        const lauf = {};
        for (const g of L.geraete) { const k = { kW: 1000 }[this._hass.states[g.id]?.attributes.unit_of_measurement] ?? 1, run = lastRun((got[g.id] ?? []).map((q) => [q.lu ?? q.lc, parseFloat(q.s) * k]).filter((q) => Number.isFinite(q[1])), now / 1000); if (run) lauf[g.id] = run; }
        const day = new Date().setHours(0, 0, 0, 0) / 1000, hits = (got[L.post] ?? []).filter((q, i) => i && q.s === "on" && (q.lc ?? q.lu) > day);
        if (hits.length) lauf.post = (hits.at(-1).lc ?? hits.at(-1).lu);
        this._live.lauf = lauf;
        this._refresh();
      } catch { /* ohne Verlauf bleibt es bei der aktuellen Leistung */ }
    },

    /**
     * Was erledigt ist, gilt für alle: Es steht im Helfer input_text.raumblick_erledigt, kurz als „Name:Zeit;Name:Zeit“.
     * Ohne den Helfer merkt es sich jedes Gerät für sich.
     */
    _seen(key, at) {
      const id = "input_text.raumblick_erledigt", s = this._hass.states[id];
      if (!s || s.state === "unavailable") return this._seenOwn(key, at);
      if (this._seenAll?.raw !== s.state) this._seenAll = { raw: s.state, map: new Map((s.state.match(/[^;]+/g) ?? []).map((p) => p.split(":")).filter((p) => p.length === 2)) };
      let h = 7; for (const c of key) h = (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0; const name = h.toString(36), map = this._seenAll.map;
      const read = () => { const v = map.get(name); if (v === undefined) return 0; return /^[jn]/.test(v) && key === "auto-ort" ? { t: parseInt(v.slice(1), 36), da: v[0] === "j" } : parseInt(v, 36) || 0; };
      if (at !== undefined) {
        // Zeitpunkt des Tippens: Jedes Gerät errechnet das Ende eines Laufs leicht anders
        map.delete(name); map.set(name, typeof at === "object" ? (at.da ? "j" : "n") + Math.round(at.t).toString(36) : Math.ceil(Math.max(at, Date.now() / 1000)).toString(36));
        let text; while ((text = [...map].map((p) => p.join(":")).join(";")).length > 250) map.delete(map.keys().next().value);
        this._call("input_text", "set_value", id, { value: text });
      }
      const v = read(), own = this._seenOwn(key); return typeof v === "number" && typeof own === "number" ? Math.max(v, own) : v || own;
    },
    _seenOwn(key, at) { try { const v = JSON.parse(localStorage.getItem("raumblick-gesehen") ?? "{}"); if (at === undefined) return v[key] ?? 0; v[key] = at; localStorage.setItem("raumblick-gesehen", JSON.stringify(v)); } catch { (this._seenHere ??= {})[key] = at ?? this._seenHere?.[key] ?? 0; } return this._seenHere?.[key] ?? 0; },

    /** Was im Haushalt gerade zu tun ist: { text, sub, icon, art, key, at }. */
    _todo() {
      const L = this._live, st = this._hass.states, out = [];
      if (!L) return out;
      for (const id of L.warn) {
        const s = st[id], c = s?.attributes.device_class;
        if (!ok(s)) continue;
        if (c === "battery") { const v = parseFloat(s.state); if (v <= 15) out.push({ art: "batterie", icon: "mdi:battery-alert", text: titleOf(s).replace(/ (Batterie|Battery|Batteriestand)$/i, ""), sub: `Batterie bei ${Math.round(v)} %`, id }); }
        else if (s.state === "on") out.push({ art: "alarm", icon: c === "moisture" ? "mdi:water-alert" : ["door", "opening"].includes(c) ? "mdi:fridge-alert" : "mdi:smoke-detector-alert", text: titleOf(s), sub: c === "moisture" ? "Wasser erkannt" : ["door", "opening"].includes(c) ? `offen seit ${clock(s.last_changed)}` : "Alarm", id });
      }
      for (const t of L.tonnen) { const n = daysTo(st[t.id]); if (n === 0 || n === 1) out.push({ art: "tonne", icon: "mdi:trash-can", farbe: t.farbe, text: t.name, sub: n ? "wird morgen abgeholt" : "wird heute abgeholt", id: t.id }); }
      for (const g of L.geraete) { const r = L.lauf[g.id]; if (r && !r.laeuft && this._seen(g.id) < r.end) out.push({ art: "fertig", icon: "mdi:check-circle", text: g.name, sub: `fertig seit ${clock(r.end * 1000)}`, id: g.id, key: g.id, at: r.end }); }
      if (L.lauf.post && this._seen("post") < L.lauf.post) out.push({ art: "post", icon: "mdi:email", text: "Briefkasten", sub: `bewegt um ${clock(L.lauf.post * 1000)}`, id: L.post, key: "post", at: L.lauf.post });
      return out;
    },

    /** Leistungen in Watt; Netz: positiv = Bezug. */
    _power() {
      const L = this._live ?? {}, c = this._liveConf(), v = (id) => (id ? wattOf(this._hass, id) : null), turn = (w, f) => (w === null ? null : f ? -w : w);
      const pv = v(L.pv), netz = turn(v(L.netz), c.netz_richtung === "umgekehrt"), akku = turn(v(L.akku), c.akku_umgekehrt), auto = v(L.box?.power);
      return { pv, netz, akku, auto, haus: netz === null ? null : Math.max(0, (pv ?? 0) + netz + (akku ?? 0) - (auto ?? 0)) };
    },

    /* ---------- Leiste unten ---------- */

    /** Räume mit eingeschalteten Lampen, oberste Etage zuerst; jede Lampe zählt nur einmal. */
    _lit() {
      const seen = new Set(), out = [];
      for (const f of this._floors.filter((q) => !q.outside).reverse()) for (const r of f.rooms) for (const id of r.lights ?? []) if (!seen.has(id) && this._isOn(id) && !this._gone(id)) { seen.add(id); out.push({ f, r, id }); }
      return out;
    },
    /** Schaltet Lampen nacheinander aus, Raum für Raum von oben nach unten, und bietet „Rückgängig“ an. */
    _dark(list = this._lit()) {
      if (!list.length) return this._echo("Es brennt kein Licht.");
      const calm = matchMedia("(prefers-reduced-motion:reduce)").matches, ids = list.map((q) => q.id), jobs = []; let t = 0, last = null;
      for (const r of new Set(list.map((q) => q.r))) { const mine = list.filter((q) => q.r === r); if (last && last !== mine[0].f) t += 260; last = mine[0].f; const go = () => this._set(mine.map((q) => q.id), false); calm || !t ? go() : jobs.push(setTimeout(go, t)); t += 150; }
      this._echo(ids.length === 1 ? "1 Lampe ausgeschaltet" : `${ids.length} Lampen ausgeschaltet`, "Rückgängig", () => { jobs.forEach(clearTimeout); this._set(ids.filter((id) => !this._isOn(id)), true); });
    },
    /** Kurze Meldung unten, auf Wunsch mit einem Knopf. */
    _echo(text, label, run) {
      this._echoBox?.remove(); clearTimeout(this._echoT);
      const b = (this._echoBox = document.createElement("div")), t = document.createElement("span"); b.className = "echo"; b.setAttribute("role", "status"); t.textContent = text; b.append(t);
      const end = () => { b.remove(); if (this._echoBox === b) this._echoBox = null; };
      if (label) { const q = document.createElement("button"); q.type = "button"; q.textContent = label; q.onclick = () => { end(); run(); }; b.append(q); }
      this._card.append(b); this._echoT = setTimeout(end, label ? 9000 : 2600);
    },
    /** Gedrückthalten: Ein Ring füllt sich, erst danach geschieht etwas. Loslassen bricht ab. */
    _holdable(b, run, ms = 900) {
      let t0 = 0, raf = 0, from = null, done = false; b.classList.add("halt");
      const stop = () => { cancelAnimationFrame(raf); t0 = 0; b.classList.remove("haelt"); b.style.removeProperty("--r"); };
      const step = (t) => { if (!t0) return; const k = clamp((t - t0) / ms, 0, 1); b.style.setProperty("--r", k); if (k > 0.18) b.classList.add("haelt"); if (k < 1) return void (raf = requestAnimationFrame(step)); stop(); done = true; navigator.vibrate?.(20); run(); };
      b.addEventListener("pointerdown", (e) => { if (e.button) return; done = false; from = [e.clientX, e.clientY]; t0 = performance.now(); raf = requestAnimationFrame(step); });
      b.addEventListener("pointermove", (e) => { if (t0 && Math.hypot(e.clientX - from[0], e.clientY - from[1]) > 14) stop(); });
      for (const n of ["pointerup", "pointercancel", "pointerleave"]) b.addEventListener(n, stop);
      b.addEventListener("contextmenu", (e) => e.preventDefault());
      b.addEventListener("click", (e) => { if (done) { done = false; e.stopImmediatePropagation(); e.preventDefault(); } }, true);
    },
    _topic_licht(el) {
      const box = el("div", "lichter"), foot = el("div", "chips"), all = el("button", "dunkel", "Alle Lampen aus"), none = el("p", "note", "Im ganzen Haus brennt kein Licht."); all.onclick = () => this._dark(); foot.append(all);
      this._list.append(none, foot, box, el("p", "note", "Schneller geht es mit Gedrückthalten auf dem Lampen-Knopf oder dem Haus-Symbol."));
      let key = "";
      this._rows.push(() => {
        const lit = this._lit(), k = lit.map((q) => q.id).join(); none.hidden = !!lit.length; foot.hidden = !lit.length; if (k === key) return; key = k;
        box.replaceChildren(...[...new Set(lit.map((q) => q.f))].flatMap((f) => {
          const mine = lit.filter((q) => q.f === f), head = el("div", "etagenkopf"), off = el("button", "", "Etage aus"); off.onclick = () => this._dark(this._lit().filter((q) => q.f === f)); head.append(el("b", "", f.name), off);
          return [head, ...[...new Set(mine.map((q) => q.r))].map((r) => { const own = mine.filter((q) => q.r === r), row = el("div", "raumlicht"), go = el("button", "main"), txt = el("span", "txt"), sw = el("button", "schalter"), c = this._color(own[0].id); const icon = this._icon("mdi:lightbulb"); icon.style.color = `rgb(${c.map(Math.round).join()})`; txt.append(el("b", "", r.label), el("small", "", own.map((q) => { const t = titleOf(this._hass.states[q.id]); return t.toLowerCase().startsWith(r.label.toLowerCase() + " ") ? t.slice(r.label.length + 1) : t; }).join(", "))); go.append(icon, txt); go.onclick = () => { this._floorTabs.find((t) => t.f === f)?.b.click(); this._enter(r); }; sw.append(this._icon("mdi:power")); sw.setAttribute("aria-label", `${r.label}: Licht aus`); sw.onclick = () => this._dark(this._lit().filter((q) => q.r === r)); row.append(go, sw); return row; })];
        }));
      });
    },
    _dock() {
      const box = this.shadowRoot.querySelector(".dock"), L = this._live, st = this._hass.states;
      if (!box) return;
      this._layout(); const out = !!this._floor?.outside, chips = [], todo = this._todo(), add = (kind, icon, text, cls = "") => chips.push({ kind, icon, text, cls });
      if (L && this._floors[0]?.outside && !this._neo) {
        if (out) {
          if (this._floor.data.floors.length > 1) chips.push({ kind: "etagen", icon: this._apart ? "mdi:arrow-collapse-vertical" : "mdi:arrow-expand-vertical", text: this._apart ? "Zusammensetzen" : "Auseinanderziehen", cls: "", run: () => this._pull() });
          const w = st[L.wetter];
          if (ok(w)) add("wetter", SKY[w.state]?.[1] ?? "mdi:weather-partly-cloudy", w.attributes.temperature != null ? `${Math.round(w.attributes.temperature)} °C` : SKY[w.state]?.[0] ?? "Wetter");
          const p = this._power();
          if (p.pv !== null || p.netz !== null) add("energie", (p.pv ?? 0) > 20 ? "mdi:solar-power" : "mdi:transmission-tower", (p.pv ?? 0) > 20 ? wattText(p.pv) : p.haus !== null ? wattText(p.haus) : wattText(p.pv));
          if (L.auto) { const soc = parseFloat(st[L.auto.soc]?.state), lädt = st[L.auto.charging]?.state === "on" || st[L.box?.charging]?.state === "on"; add("auto", lädt ? "mdi:ev-station" : "mdi:car-electric", Number.isFinite(soc) ? `${Math.round(soc)} %` : L.auto.name); }
          const wp = this._pump(); if (wp) add("pumpe", wp.fault ? "mdi:alert" : "mdi:heat-pump", wp.fault ? "Störung" : [wp.text, this._say(L.pumpe.strom)].filter(Boolean).join(" · "), wp.fault ? "rot" : "");
          if (L.kamera.length) add("kamera", "mdi:cctv", L.kamera.length > 1 ? `${L.kamera.length} Kameras` : "Kamera");
        }
        const sings = this._players().find((id) => st[id].state === "playing");
        if (out || sings) if (L.musik.length) add("musik", "mdi:speaker", sings ? st[sings].attributes.media_title ?? "Musik läuft" : "Musik");
        const hot = todo.filter((t) => t.art !== "batterie");
        if (out && (L.tonnen.length || L.geraete.length || L.warn.length)) add("haushalt", todo.some((t) => t.art === "alarm") ? "mdi:alert" : "mdi:broom", todo.length ? `${todo.length} im Haushalt` : "Haushalt", todo.some((t) => t.art === "alarm") ? "rot" : hot.length ? "an" : "");
        else if (hot.length) add("haushalt", hot[0].icon, hot.length > 1 ? `${hot[0].text} und ${hot.length - 1} mehr` : hot[0].art === "tonne" ? `${hot[0].text}: ${/morgen/.test(hot[0].sub) ? "morgen" : "heute"}` : hot[0].art === "fertig" ? `${hot[0].text} fertig` : hot[0].text, hot[0].art === "alarm" ? "rot" : "an");
      }
      // Der CO₂-Wert gilt als Anzeiger fürs ganze Haus: ein Hinweis ohne Raumnamen, er öffnet den Raum mit dem höchsten Wert
      if (!this._neo) { const bad = this._floors.flatMap((f) => (f.outside ? [] : f.rooms.map((r) => ({ f, r, l: this._luft(r) })))).filter((q) => q.l?.stufe === 2).sort((p, q) => q.l.v - p.l.v)[0]; if (bad && bad.r !== this._room) chips.unshift({ kind: "luft", icon: "mdi:window-open-variant", text: "Lüften", cls: "rot", run: () => { this._floorTabs.find((t) => t.f === bad.f)?.b.click(); this._enter(bad.r); } }); }
      if (!this._show("leiste")) chips.splice(0, chips.length, ...chips.filter((c) => c.cls === "rot"));
      const an = this._neo ? 0 : this._lit().length, wo = chips.findIndex((c) => c.cls !== "rot");
      if (an && this._show("leiste")) chips.splice(wo < 0 ? chips.length : wo, 0, { kind: "licht", icon: "mdi:lightbulb-group", text: `${an} an`, cls: "licht" });
      this._rail(chips);
      const key = chips.map((c) => c.kind).join();
      if (this._dockKey !== key) { this._dockKey = key; box.replaceChildren(...chips.map((c) => { const b = document.createElement("button"), t = document.createElement("span"); b.append(this._icon(c.icon), t); b.onclick = () => (c.run ? c.run() : this._openTopic(c.kind)); if (c.kind === "licht") { b.title = "Tippen für die Liste, gedrückt halten für alles aus"; this._holdable(b, () => this._dark()); } return b; })); }
      [...box.children].forEach((b, i) => { const c = chips[i]; b.className = c.cls; b.firstChild.setAttribute("icon", c.icon); b.lastChild.textContent = c.text; b.setAttribute("aria-label", LIVE[c.kind] ? `${LIVE[c.kind][0]}: ${c.text}` : c.kind === "etagen" ? `Etagen: ${c.text}` : c.text); });
      this._card.classList.toggle("has-dock", !!chips.length);
    },

    /** Seitenleiste fürs Tablet im Querformat: Uhr, Wetter, Hinweise, Licht, Strom, Luft und Musik auf einen Blick. */
    _rail(chips) {
      const box = this.shadowRoot.querySelector(".rail"); if (this._lay !== "rand") { if (box.firstChild) { box.replaceChildren(); this._railRows = null; } clearTimeout(this._uhrT); return; }
      if (!this._railRows || this._railOf !== this._floors) this._railBuild(box);
      this._railChips = chips; this._railRows.forEach((f) => f());
      clearTimeout(this._uhrT); this._uhrT = setTimeout(() => this.isConnected && this._lay === "rand" && this._rail(this._railChips), 60050 - (Date.now() % 60000));
    },
    _railBuild(box) {
      const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; if (tag === "button") n.type = "button"; return n; }, rows = (this._railRows = []), st = () => this._hass.states, L = this._live, set = (n, t) => { if (n.textContent !== t) n.textContent = t; };
      this._railOf = this._floors; box.replaceChildren();
      const uhr = el("div", "uhr"), zeit = el("span"), b = el("b"), tag = el("small"), wetter = el("button"), wi = this._icon("mdi:weather-partly-cloudy"), wt = el("span"); zeit.append(b, tag); wetter.append(wi, wt); wetter.onclick = () => this._openTopic("wetter"); uhr.append(zeit, wetter); box.append(uhr);
      rows.push(() => { const d = new Date(), w = st()[L.wetter]; set(b, d.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" })); set(tag, d.toLocaleDateString("de-DE", { weekday: "long", day: "numeric", month: "long" })); wetter.hidden = !ok(w); if (ok(w)) { wi.setAttribute("icon", SKY[w.state]?.[1] ?? "mdi:weather-partly-cloudy"); set(wt, w.attributes.temperature != null ? `${Math.round(w.attributes.temperature)} °C` : ""); wetter.setAttribute("aria-label", `Wetter: ${SKY[w.state]?.[0] ?? ""} ${wt.textContent}`); } });
      const hin = el("div", "hin"); box.append(hin); let old = "";
      rows.push(() => { const l = (this._railChips ?? []).filter((c) => c.cls === "rot" || c.cls === "an"), key = l.map((c) => c.kind + c.text + c.cls + c.icon).join("|"); hin.hidden = !l.length; if (key === old) return; old = key; hin.replaceChildren(...l.map((c) => { const q = el("button", c.cls); q.append(this._icon(c.icon), el("span", "", c.text)); q.onclick = () => (c.run ? c.run() : this._openTopic(c.kind)); return q; })); });
      const licht = el("div", "leucht"), lb = el("button"), lt = el("span", "txt"), l1 = el("b"), l2 = el("small"), aus = el("button", "aus", "Alle aus"); lt.append(l1, l2); lb.append(this._icon("mdi:lightbulb-group"), lt); lb.onclick = () => this._openTopic("licht"); aus.onclick = () => this._dark(); licht.append(lb, aus); box.append(licht);
      rows.push(() => { const l = this._lit(), n = l.length, r = [...new Set(l.map((q) => q.r.label))]; licht.classList.toggle("on", !!n); aus.hidden = !n; set(l1, n ? `${n} ${n === 1 ? "Lampe" : "Lampen"} an` : "Alles dunkel"); set(l2, n ? r.join(", ") : "Keine Lampe brennt"); });
      if (L.pv || L.netz) {
        const s = el("button", "strom"), part = (icon, c, name) => { const q = el("span"), v = el("b"), t = el("small", "", name); q.style.setProperty("--c", c); q.append(this._icon(icon), v, t); s.append(q); return { q, v, t }; }, pv = part("mdi:solar-power", "#ffd75e", "Solar"), ha = part("mdi:home-lightning-bolt", "#8fd3ff", "Haus"), ne = part("mdi:transmission-tower", "#b79bff", "Netz");
        s.onclick = () => this._openTopic("energie"); box.append(s);
        rows.push(() => { const p = this._power(); for (const [o, v] of [[pv, p.pv], [ha, p.haus], [ne, p.netz]]) { o.q.hidden = v === null; if (v !== null) set(o.v, wattText(Math.abs(v))); } if (p.netz !== null) { set(ne.t, p.netz < -5 ? "ins Netz" : "vom Netz"); ne.q.style.setProperty("--c", p.netz < -5 ? "#4fd08a" : "#b79bff"); } });
      }
      const zeilen = el("div", "zeilen"), zeile = (lead, name, run, read) => { const q = el("button"), t = el("span", "", name), v = el("b"); q.append(lead, t, v); q.onclick = run; zeilen.append(q); rows.push(() => { const r = read(lead, t); q.hidden = r == null; if (r != null) set(v, r); }); };
      for (const f of this._floors) if (!f.outside) for (const r of f.rooms.filter((q) => q.air).slice(0, 4)) zeile(el("i"), this._floors.flatMap((q) => (q.outside ? [] : q.rooms)).filter((q) => q.air).length > 1 ? r.label : "Luft", () => { this._floorTabs.find((t) => t.f === f)?.b.click(); this._enter(r); }, (dot) => { const l = this._show("co2") ? this._luft(r) : null; if (!l) return null; dot.style.background = LUFT[l.stufe]; return l.text; });
      if (L.auto) zeile(this._icon("mdi:car-electric"), L.auto.name ?? "Auto", () => this._openTopic("auto"), (i) => { const soc = parseFloat(st()[L.auto.soc]?.state), on = st()[L.auto.charging]?.state === "on" || st()[L.box?.charging]?.state === "on"; i.setAttribute("icon", on ? "mdi:ev-station" : "mdi:car-electric"); return Number.isFinite(soc) ? `${on ? "lädt · " : ""}${Math.round(soc)} %` : null; });
      if (L.pumpe) zeile(this._icon("mdi:heat-pump"), "Wärmepumpe", () => this._openTopic("pumpe"), () => { const w = this._pump(); return w ? (w.fault ? "Störung" : w.text || "") : null; });
      if (L.tonnen.length || L.geraete.length || L.warn.length) zeile(this._icon("mdi:broom"), "Haushalt", () => this._openTopic("haushalt"), () => { const n = this._todo().length; return (this._railChips ?? []).some((c) => c.kind === "haushalt" && c.cls) ? null : n ? `${n} offen` : "alles erledigt"; });
      if (L.kamera.length) zeile(this._icon("mdi:cctv"), L.kamera.length > 1 ? "Kameras" : "Kamera", () => this._openTopic("kamera"), () => (L.kamera.length > 1 ? String(L.kamera.length) : ""));
      if (this._floors[0]?.outside && this._floors[0].data.floors.length > 1) zeile(this._icon("mdi:layers-triple-outline"), "Etagen auseinanderziehen", () => this._pull(), (i, t) => { if (!this._floor.outside) return null; set(t, this._apart ? "Etagen zusammensetzen" : "Etagen auseinanderziehen"); return ""; });
      if (zeilen.children.length) box.append(zeilen);
      if (L.musik.length) {
        const k = el("div", "klang"), pic = el("button", "pic"), t = el("button", "txt"), k1 = el("b"), k2 = el("small"), play = el("button", "act"), next = el("button", "act"), pi = this._icon("mdi:play"); let id = null;
        pic.append(this._icon("mdi:speaker")); t.append(k1, k2); play.append(pi); next.append(this._icon("mdi:skip-next")); next.setAttribute("aria-label", "Nächster Titel"); pic.setAttribute("aria-label", "Musik öffnen"); pic.onclick = t.onclick = () => this._openTopic("musik"); play.onclick = () => this._call("media_player", "media_play_pause", id); next.onclick = () => this._call("media_player", "media_next_track", id); k.append(pic, t, play, next); box.append(k);
        rows.push(() => { const all = this._players(); id = all.find((i) => st()[i].state === "playing") ?? all.find((i) => st()[i].state === "paused") ?? null; const s = st()[id], on = s?.state === "playing"; play.hidden = next.hidden = !s; set(k1, s ? s.attributes.media_title ?? titleOf(s) : "Musik"); set(k2, s ? [on ? null : "Pause", s.attributes.media_title ? titleOf(s) : null].filter(Boolean).join(" · ") : `${all.length} Lautsprecher`); pi.setAttribute("icon", on ? "mdi:pause" : "mdi:play"); play.setAttribute("aria-label", on ? "Pause" : "Weiter"); this._cover(pic, s, ["playing", "paused"]); });
      }
    },

    /** Lautsprecher im Haus; derselbe aus mehreren Integrationen nur einmal, der spielende zuerst. */
    /** Güte der Anbindung eines Lautsprechers: herstellereigene zuerst, einfaches DLNA zuletzt. */
    _via(i) { const p = this._hass.entities?.[i]?.platform ?? ""; return /dlna/.test(p) ? 3 : p === "linkplay" ? 2 : ["wiim", "sonos", "music_assistant", "apple_tv"].includes(p) ? 0 : 1; },
    _twins(id) { const st = this._hass.states, n = titleOf(st[id]), r = (i) => (st[i].state === "playing" ? 0 : st[i].state === "paused" ? 1 : OFF.includes(st[i].state) ? 4 : 2) + (st[i].attributes.entity_picture_local ? 0 : st[i].attributes.entity_picture ? 0.2 : 0.4) + this._via(i) * 0.1; return (this._live?.musik ?? []).filter((i) => st[i] && titleOf(st[i]) === n).sort((a, b) => r(a) - r(b))[0] ?? id; },
    _players() { const seen = new Set(), st = this._hass.states; return (this._live?.musik ?? []).filter((id) => st[id] && !seen.has(titleOf(st[id])) && seen.add(titleOf(st[id]))).map((id) => this._twins(id)); },

    /* ---------- Karten in der Ecke ---------- */

    _openTopic(kind) {
      this._choice(false);
      const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
      const one = kind === "geraet", same = this._topic === kind, top = same ? this._list.scrollTop : 0;
      this._room = null; this._topic = kind; this._shown = null; this._rows = [];
      if (this._lay === "slim") this._sheetPut(); this._card.classList.add("open", "topic"); this._card.classList.toggle("kino", kind === "kamera"); this._card.classList.toggle("pick", one);
      this.shadowRoot.querySelector(".head h2").textContent = one ? this._one.room?.label ?? "Gerät" : kind === "haushalt" ? "Heute im Haushalt" : kind === "auto" ? this._live.auto?.name ?? "Auto" : LIVE[kind][0];
      this.shadowRoot.querySelector(".head span").textContent = "";
      this._list.replaceChildren();
      this[`_topic_${kind}`](el);
      this._list.scrollTop = top;
      this._refresh();
      if (!same && !one) this._fly(kind === "auto" && this._live.platz && (this._floor.outside || this._live.platz.floor === this._floor) ? { yaw: this._floor.outside ? this._carYaw() : this._cam.yaw, pitch: this._floor.outside ? 0.5 : 0.8 } : {});
    },

    _topic_geraet(el) {
      const { id, room } = this._one, d = domainOf(id), s = this._hass.states[id];
      if (d === "media_player") this._list.append(this._media(el, id));
      else if (["light", "switch", "input_boolean", "fan", "cover", "climate", "lock"].includes(d) && !(d === "switch" && this._meters?.has(this._hass.entities?.[id]?.device_id))) this._list.append(this._row({ feeds: room?.feeds ?? new Set() }, id, el));
      else this._fact(el, titleOf(s), () => (d === "sensor" && s.attributes.device_class === "power" ? wattText(wattOf(this._hass, id)) : this._say(id) ?? "nicht erreichbar"), id, markIcon(s));
      if (room) this._chips(el, [["Raum öffnen", () => this._enter(room)], ["Mehr", () => this._info(d === "media_player" ? this._twins(id) : id)]]);
      else this._chips(el, [["Mehr", () => this._info(d === "media_player" ? this._twins(id) : id)]]);
    },

    /** Blickrichtung aufs Auto, bei der das Haus dahinter liegt. */
    _carYaw() { const b = this._floor.base, c = this._live.platz, a = Math.atan2(c.x - (b.x0 + b.x1) / 2, c.z - (b.z0 + b.z1) / 2) + 0.6; return a; },

    /** Zeile mit Beschriftung und Wert, die sich selbst aktualisiert. */
    _fact(el, label, read, id, icon) {
      const b = el(id ? "button" : "div", "fact"), v = el("b");
      if (icon) b.append(this._icon(icon));
      b.append(el("span", "", label), v);
      if (id) b.onclick = () => this._info(id);
      this._rows.push(() => { const t = read(); b.hidden = t == null; v.textContent = t ?? ""; });
      this._list.append(b);
      return b;
    },
    _say(id) { const s = this._hass.states[id]; if (!ok(s)) return null; const t = this._hass.formatEntityState?.(s) ?? s.state, u = s.attributes.unit_of_measurement; if (u && s.entity_id.startsWith("sensor.") && Number.isFinite(+s.state)) return `${(+s.state).toLocaleString("de-DE", { maximumFractionDigits: 1 })} ${u}`; return u && !String(t).includes(u) ? `${(+s.state).toLocaleString("de-DE", { maximumFractionDigits: 1 })} ${u}` : t; },
    _chips(el, list) { const bar = el("div", "chips"); for (const [t, fn] of list) { const b = el("button", "", t); b.onclick = () => fn(b); bar.append(b); } this._list.append(bar); return bar; },

    _topic_wetter(el) {
      const id = this._live.wetter, s = () => this._hass.states[id], a = () => s().attributes, days = el("div", "days"), big = el("button", "big"), i = this._icon("mdi:weather-sunny"), t = el("span", "txt"), b = el("b"), sm = el("small");
      t.append(b, sm); big.append(i, t); big.onclick = () => this._info(id); this._list.append(big);
      this._rows.push(() => { i.setAttribute("icon", SKY[s().state]?.[1] ?? "mdi:weather-partly-cloudy"); b.textContent = a().temperature != null ? `${a().temperature.toLocaleString("de-DE")} ${a().temperature_unit ?? "°C"}` : "–"; sm.textContent = SKY[s().state]?.[0] ?? s().state; });
      this._list.append(days);
      this._fact(el, "Wind", () => (a().wind_speed != null ? `${Math.round(a().wind_speed)} ${a().wind_speed_unit ?? "km/h"}` : null), null, "mdi:weather-windy");
      this._fact(el, "Luftfeuchte", () => (a().humidity != null ? `${Math.round(a().humidity)} %` : null), null, "mdi:water-percent");
      this._fact(el, "Bewölkung", () => (a().cloud_coverage != null ? `${Math.round(a().cloud_coverage)} %` : null), null, "mdi:weather-cloudy");
      this._fact(el, "Mond", () => moonName(moonPhase()), null, "mdi:moon-waning-crescent");
      this._hass.callWS({ type: "call_service", domain: "weather", service: "get_forecasts", service_data: { type: "daily" }, target: { entity_id: id }, return_response: true }).then((r) => {
        for (const d of (r?.response?.[id]?.forecast ?? []).slice(0, 5)) { const c = el("div"); c.append(el("span", "", new Date(d.datetime).toLocaleDateString("de-DE", { weekday: "short" })), this._icon(SKY[d.condition]?.[1] ?? "mdi:weather-cloudy"), el("b", "", `${Math.round(d.temperature)}°`), el("span", "", d.templow != null ? `${Math.round(d.templow)}°` : "")); days.append(c); }
      }).catch(() => {});
    },

    _topic_energie(el) {
      const L = this._live, box = el("div", "use"), rows = [["pv", "Photovoltaik", "mdi:solar-power", "#ffd75e", L.pv], ["netz", "Netz", "mdi:transmission-tower", "#b79bff", L.netz], ["akku", "Hausakku", "mdi:battery", "#4fd08a", L.akku], ["haus", "Haus", "mdi:home", "#8fd3ff", null], ["auto", "Auto lädt", "mdi:ev-station", "#5fe0d0", L.box?.power]].map(([k, n, ic, c, id]) => { const b = el("button", "flow"), name = el("span", "", n), w = el("b"), bar = el("i"); b.append(name, w, bar); void ic; bar.style.setProperty("--w", c); if (id) b.onclick = () => this._info(id); box.append(b); return { k, b, name, w, bar }; });
      this._list.append(box);
      this._rows.push(() => {
        const p = this._power(), top = Math.max(100, ...Object.values(p).map((v) => Math.abs(v ?? 0)));
        for (const r of rows) { const v = p[r.k]; r.b.hidden = v === null || (r.k === "auto" && v < 5); if (v === null) continue; r.w.textContent = wattText(Math.abs(v)); r.bar.style.setProperty("--p", `${(Math.abs(v) / top) * 100}%`); if (r.k === "netz") r.bar.style.setProperty("--w", v < -5 ? "#4fd08a" : "#b79bff"); if (r.k === "netz") r.name.textContent = v > 5 ? "Aus dem Netz" : v < -5 ? "Ins Netz" : "Netz"; if (r.k === "akku") r.name.textContent = v > 5 ? "Aus dem Hausakku" : v < -5 ? "In den Hausakku" : "Hausakku"; }
      });
      this._fact(el, "Anteil Solarstrom gerade", () => { const p = this._power(), use = (p.haus ?? 0) + (p.auto ?? 0); return p.netz === null || !use ? null : `${Math.round(clamp(1 - Math.max(0, p.netz) / use, 0, 1) * 100)} %`; }, null, "mdi:white-balance-sunny");
      if (L.soc) this._fact(el, "Hausakku", () => this._say(L.soc), L.soc, "mdi:battery");
      if (L.forecast) this._fact(el, "Sonnenprognose heute", () => this._say(L.forecast), L.forecast, "mdi:weather-sunny");
      const meters = [...new Map(this._floors.flatMap((f) => f.rooms).flatMap((r) => [...(r.power ?? [])]))].filter(([id]) => id !== L.box?.power);
      const now = el("div", "use"), h = el("h3", "", "Geräte gerade"); now.append(h); this._list.append(now);
      const list = meters.map(([id, name]) => { const b = el("button"), w = el("b"), bar = el("i"); b.append(el("span", "", name), w, bar); b.onclick = () => this._info(id); now.append(b); return { id, b, w, bar }; });
      this._rows.push(() => { const v = list.map((r) => ({ ...r, v: wattOf(this._hass, r.id) })), top = Math.max(1, ...v.map((r) => r.v ?? 0)); now.hidden = !v.some((r) => r.v >= 0.5); for (const r of v) { r.b.hidden = !(r.v >= 0.5); r.w.textContent = wattText(r.v); r.bar.style.setProperty("--p", `${((r.v ?? 0) / top) * 100}%`); } });
    },

    _topic_auto(el) {
      const L = this._live, a = L.auto, x = L.box, st = () => this._hass.states, big = el("button", "big soc"), t = el("span", "txt"), b = el("b"), sm = el("small"), bar = el("i");
      t.append(b, sm); big.append(this._icon("mdi:car-electric"), t, bar); big.onclick = () => this._info(a.soc); this._list.append(big);
      const loads = () => st()[a.charging]?.state === "on" || st()[x?.charging]?.state === "on";
      this._rows.push(() => { const v = parseFloat(st()[a.soc]?.state); b.textContent = Number.isFinite(v) ? `${Math.round(v)} %` : "–"; sm.textContent = [this._say(a.range) && `${this._say(a.range)} Reichweite`, loads() ? "lädt" : (st()[a.plug]?.state === "on" || st()[x?.plug]?.state === "on") ? "angesteckt" : null, this._carHome() ? null : "unterwegs"].filter(Boolean).join(" · "); bar.style.setProperty("--p", `${v || 0}%`); bar.style.setProperty("--w", socColor(v)); });
      const bars = [];
      if (a.lock) bars.push(["Verriegeln", (btn) => {
        const open = st()[a.lock]?.state === "unlocked";
        if (open) return this._call("lock", "lock", a.lock);
        if (!btn.sure) { btn.sure = true; btn.textContent = "Wirklich entriegeln?"; setTimeout(() => { btn.sure = false; this._refresh(); }, 4000); return; }
        btn.sure = false; this._call("lock", "unlock", a.lock);
      }]);
      const climateOn = () => ok(st()[a.climate]) && st()[a.climate].state !== "off";
      if (a.climate) bars.push(["Klima an", () => { const s = st()[a.climate], f = s.attributes.supported_features ?? 0, on = climateOn(); if (f & (on ? 128 : 256)) this._call("climate", on ? "turn_off" : "turn_on", a.climate); else this._call("climate", "set_hvac_mode", a.climate, { hvac_mode: on ? "off" : (s.attributes.hvac_modes ?? []).find((m) => m !== "off") ?? "heat_cool" }); }]);
      // Gibt es einen Lademodus (evcc), läuft alles darüber. Die Wallbox direkt zu schalten würde evcc in die Quere kommen
      const modes = st()[L.mode]?.attributes.options ?? [], off = modes.find((o) => /^(aus|off|stopp?|gestoppt)$/i.test(o)), fast = modes.find((o) => /schnell|sofort|^now$|fast/i.test(o));
      if (L.mode) { if (off && fast) bars.push(["Laden", () => this._call(domainOf(L.mode), "select_option", L.mode, { option: loads() ? off : fast })]); }
      else if (x?.start && x?.stop) bars.push(["Laden", () => this._call("button", "press", loads() ? x.stop : x.start)]);
      const row = bars.length ? this._chips(el, bars) : null;
      this._rows.push(() => { for (const c of row?.children ?? []) { if (c.sure) continue; const i = [...row.children].indexOf(c), k = bars[i][0]; if (k === "Verriegeln") c.textContent = st()[a.lock]?.state === "unlocked" ? "Verriegeln" : "Entriegeln"; if (k === "Klima an") c.textContent = climateOn() ? "Klima aus" : "Klima an"; if (k === "Laden") { c.textContent = loads() ? "Laden stoppen" : "Laden starten"; c.hidden = !loads() && st()[x?.plug]?.state === "off"; } } });
      if (L.mode) { const s = st()[L.mode]; this._list.append(el("p", "note", titleOf(s))); const m = this._chips(el, (s.attributes.options ?? []).map((o) => [o, () => this._call(domainOf(L.mode), "select_option", L.mode, { option: o })])); this._rows.push(() => { for (const c of m.children) c.setAttribute("aria-pressed", String(c.textContent === st()[L.mode]?.state)); }); }
      if (L.ziel) {
        const row = el("label", "ziel"), name = el("span", "txt"), n1 = el("b", "", "Schnell laden bis"), n2 = el("small"), pick = el("select"); name.append(n1, n2); row.append(this._icon("mdi:battery-charging-high"), name, pick);
        for (const o of st()[L.ziel].attributes.options ?? []) pick.append(Object.assign(el("option", "", /\d/.test(o) ? o : "–"), { value: o }));
        pick.setAttribute("aria-label", "Schnell laden bis"); pick.onchange = () => this._call(domainOf(L.ziel), "select_option", L.ziel, { option: pick.value }); this._list.append(row);
        this._rows.push(() => {
          const s = st()[L.ziel], to = parseFloat(s?.state), soc = parseFloat(st()[a.soc]?.state), w = this._power().auto, kwh = parseFloat(Object.values(st()).find((q) => /vehicle_capacity$/.test(q.entity_id))?.state);
          if (this.shadowRoot.activeElement !== pick) pick.value = s?.state ?? ""; pick.disabled = !ok(s); row.classList.toggle("on", to > 0);
          const h = to > soc && w > 500 && kwh > 10 ? ((to - soc) / 100) * kwh * 1000 / w : 0, min = Math.round((h * 60) / 5) * 5;
          n2.textContent = !(to > 0) ? "Sonst nur mit Sonnenstrom" : h ? `noch etwa ${min >= 60 ? `${Math.floor(min / 60)} Std. ` : ""}${min % 60 || min < 60 ? `${Math.max(5, min % 60)} Min.` : ""}` : "danach wieder PV-Überschuss";
        });
      }
      this._fact(el, "Türen", () => (ok(st()[a.lock]) ? (st()[a.lock].state === "locked" ? "verriegelt" : "nicht verriegelt") : null), a.lock, "mdi:lock");
      this._fact(el, "Offen", () => { const l = a.open.filter((id) => st()[id]?.state === "on").map((id) => titleOf(st()[id]).replace(a.name, "").trim()); const fine = l.filter((n) => !/^(Türen|Fenster)$/i.test(n)); return (fine.length ? fine : l).join(", ") || null; }, null, "mdi:car-door");
      this._fact(el, "Ladeleistung", () => { const w = this._power().auto; return w > 5 ? wattText(w) : null; }, x?.power, "mdi:flash");
      this._fact(el, "Restladezeit", () => { const v = parseFloat(st()[a.rest]?.state); return loads() && v > 0 ? `${Math.floor(v / 60) ? `${Math.floor(v / 60)} Std. ` : ""}${Math.round(v % 60)} Min.` : null; }, a.rest, "mdi:timer-outline");
      this._fact(el, "Ladelimit", () => this._say(a.limit), a.limit, "mdi:battery-charging-80");
      this._fact(el, "Innen", () => this._say(a.inside), a.inside, "mdi:thermometer");
      this._fact(el, "Kilometerstand", () => this._say(a.odo), a.odo, "mdi:counter");
      this._fact(el, "Letzte Meldung", () => (ok(st()[a.last]) ? new Date(st()[a.last].state).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : null), a.last, "mdi:clock-outline");
      if (a.state && !a.tracker) {
        const f = this._fact(el, "Steht", () => (/driv|fahr/i.test(st()[a.state]?.state ?? "") ? "unterwegs" : this._carPlugged() ? "zu Hause" : `${this._carHome() ? "zu Hause" : "woanders"} (vermutet)`), null, "mdi:map-marker");
        const fix = el("button", "done", "Stimmt nicht"); fix.onclick = () => { this._seen("auto-ort", { t: this._live.fahrt?.ende ?? 0, da: !this._carHome() }); this._refresh(); }; f.append(fix);
        this._rows.push(() => { fix.hidden = this._carPlugged() || /driv|fahr/i.test(st()[a.state]?.state ?? ""); });
      }
      if (a.tracker) this._fact(el, "Standort", () => this._say(a.tracker), a.tracker, "mdi:map-marker");
    },

    /** Betriebsart als Wort und ob der Verdichter arbeitet; ohne Betriebsart entscheidet die Wärmeleistung. */
    _pumpMode(state, id) {
      if (id !== this._live.pumpe?.modus) { const an = parseFloat(state) > 0; return { an, text: an ? "Läuft" : "Bereit" }; }
      const hit = PUMP.find(([re]) => re.test(state)), s = this._hass.states[id];
      return hit ? { an: !!hit[2], text: hit[1] } : { an: true, text: s?.state === state ? this._say(id) ?? "Läuft" : "Läuft" };
    },
    _pump() {
      const P = this._live?.pumpe, st = this._hass.states;
      if (!P) return null;
      const id = ok(st[P.modus]) ? P.modus : P.leistung, s = st[id], m = ok(s) ? this._pumpMode(s.state, id) : { an: false, text: "nicht erreichbar" };
      const f = st[P.stoerung], fault = ok(f) && !/frei|65535|^(0|off|ok|none|keine)|no.?(error|fault)/i.test(f.state);
      // Strom gerade: gemessen, sonst aus Wärmeleistung und Arbeitszahl geschätzt
      const heat = P.leistung ? wattOf(this._hass, P.leistung) : null, cop = [P.zahl, P.zahlGestern, P.zahlMonat].map((q) => parseFloat(st[q]?.state)).find((v) => v >= 1.5 && v < 9), real = P.zaehler ? wattOf(this._hass, P.zaehler) : null;
      return { ...m, fault, heat, real, guess: real === null && m.an && heat > 0 && cop && !/taut|warmwasser/i.test(m.text) ? Math.round(heat / cop / 100) * 100 : null };
    },
    _topic_pumpe(el) {
      const P = this._live.pumpe, big = el("button", "big"), i = this._icon("mdi:heat-pump"), t = el("span", "txt"), b = el("b"), sm = el("small"), id = P.modus ?? P.leistung;
      t.append(b, sm); big.append(i, t); big.onclick = () => this._info(id); this._list.append(big);
      this._rows.push(() => { const p = this._pump(), r = this._live.pumpe.lauf; if (!p) return; b.textContent = p.text; sm.textContent = p.fault ? "meldet eine Störung" : p.an && r?.seit ? `läuft seit ${clock(r.seit * 1000)}` : p.an ? "läuft" : "Verdichter aus"; });
      const num = (q) => { const v = parseFloat(this._hass.states[q]?.state); return Number.isFinite(v) && v > 0 ? v.toLocaleString("de-DE", { maximumFractionDigits: 1 }) : null; }, dur = (d) => { const m = Math.round(d.sec / 60), h = Math.floor(m / 60); return `${h ? `${h} Std. ` : ""}${m % 60} Min., ${d.starts} ${d.starts === 1 ? "Start" : "Starts"}`; };
      const row = (label, q, icon, read = () => this._say(q)) => q && this._fact(el, label, read, q, icon), note = (text) => this._list.append(el("p", "note", text));
      row("Störung", P.stoerung, "mdi:alert", () => (this._pump()?.fault ? this._say(P.stoerung) : null));
      note("Stromverbrauch");
      this._fact(el, P.zaehler ? "Gerade" : "Gerade, geschätzt", () => { const p = this._pump(); return p?.real != null ? wattText(p.real) : p?.guess ? `ca. ${wattText(p.guess)}` : null; }, P.zaehler ?? P.leistung, "mdi:flash");
      row("Heute", P.strom, "mdi:lightning-bolt"); row("Gestern", P.stromGestern, "mdi:lightning-bolt-outline"); row("Dieser Monat", P.stromMonat, "mdi:calendar-month");
      if (P.waerme || P.leistung || P.zahl) note("Wärme und Arbeitszahl");
      row("Wärmeleistung gerade", P.leistung, "mdi:fire", () => { const h = this._pump()?.heat; return h > 0 ? wattText(h) : null; });
      row("Erzeugte Wärme heute", P.waerme, "mdi:radiator"); row("Erzeugte Wärme gestern", P.waermeGestern, "mdi:radiator");
      row("Arbeitszahl heute", P.zahl, "mdi:chart-line", () => num(P.zahl)); row("Arbeitszahl im Monat", P.zahlMonat, "mdi:chart-line", () => num(P.zahlMonat));
      note("Betrieb");
      this._fact(el, "Laufzeit heute", () => { const r = this._live.pumpe?.lauf; return r ? dur(r.heute) : null; }, id, "mdi:timer-outline");
      this._fact(el, "Laufzeit gestern", () => { const r = this._live.pumpe?.lauf; return r?.ganz ? dur(r.gestern) : null; }, id, "mdi:history");
      row("Vorlauf", P.vorlauf, "mdi:thermometer"); row("Warmwasser", P.wasser, "mdi:water-thermometer");
    },

    _topic_haushalt(el) {
      const box = el("div", "todo"), L = this._live, st = () => this._hass.states;
      this._list.append(box);
      this._rows.push(() => {
        const list = this._todo(), key = JSON.stringify(list);
        if (box.key === key) return;
        box.key = key;
        box.replaceChildren(...list.map((t) => { const r = el("div", `row ${t.art}`), line = el("div", "line"), m = el("button", "main"), i = this._icon(t.icon), x = el("span", "txt"); if (t.farbe) i.style.color = t.farbe; x.append(el("b", "", t.text), el("small", "", t.sub)); m.append(i, x); m.onclick = () => this._info(t.id); line.append(m); if (t.key) { const d = el("button", "done", "Erledigt"); d.onclick = () => { this._seen(t.key, t.at); this._refresh(); }; line.append(d); } r.append(line); return r; }));
        if (!list.length) box.append(el("p", "note", "Gerade ist nichts zu tun."));
      });
      for (const g of L.geraete) this._fact(el, g.name, () => { const r = this._live.lauf[g.id], w = wattOf(this._hass, g.id); return r?.laeuft || w > 8 ? `läuft${r?.laeuft ? ` seit ${clock(r.start * 1000)}` : ""}, ${wattText(w)}` : "aus"; }, g.id, /trockn/i.test(g.name) ? "mdi:tumble-dryer" : /wasch/i.test(g.name) ? "mdi:washing-machine" : "mdi:dishwasher");
      const bins = L.tonnen.map((t) => ({ ...t, n: daysTo(st()[t.id]) })).sort((a, b) => a.n - b.n);
      if (bins.length) this._list.append(el("p", "note", "Nächste Abholung"));
      for (const t of bins) { const b = this._fact(el, t.name, () => { const n = daysTo(st()[t.id]); return n === null ? null : dayText(n); }, t.id, "mdi:trash-can"); b.firstChild.style.color = t.farbe; }
    },

    _media(el, first) {
      const st = this._hass.states, card = el("div", "media"), pic = el("button", "pic"), t = el("span", "txt"), b = el("b"), sm = el("small"), bar = el("div", "keys"), s = () => { const i = this._twins(first); return this._hass.states[i]; }, f = () => s().attributes.supported_features ?? 0, call = (srv, data) => this._call("media_player", srv, s().entity_id, data);
      const key = (icon, label, fn) => { const k = el("button", "act"); k.append(this._icon(icon)); k.setAttribute("aria-label", label); k.onclick = fn; bar.append(k); return k; };
      const prev = key("mdi:skip-previous", "Voriger Titel", () => call("media_previous_track")), play = key("mdi:play", "Wiedergabe oder Pause", () => call("media_play_pause")), next = key("mdi:skip-next", "Nächster Titel", () => call("media_next_track")), mute = key("mdi:volume-high", "Stumm", () => call("volume_mute", { is_volume_muted: !s().attributes.is_volume_muted }));
      const vol = el("input"); Object.assign(vol, { type: "range", min: 0, max: 100 }); vol.setAttribute("aria-label", "Lautstärke");
      vol.oninput = () => { vol.busy = true; vol.style.setProperty("--p", `${vol.value}%`); }; vol.onchange = () => { call("volume_set", { volume_level: vol.value / 100 }); setTimeout(() => (vol.busy = false), 1500); };
      let say = null;
      const talk = key("mdi:bullhorn", "Durchsage", () => { if (say && !say.hidden) { say.close(); say.hidden = true; } else if (say) say.hidden = false; else card.append((say = this._sayBox(el, first, titleOf(s())))); this._sayOpen = say.hidden ? null : first; talk.setAttribute("aria-pressed", String(!say.hidden)); this._rows.forEach((f) => f()); if (!say.hidden) say.scrollIntoView?.({ block: "nearest", behavior: "smooth" }); });
      talk.classList.add("talk"); talk.append("Durchsage"); talk.setAttribute("aria-pressed", "false");
      const line = el("i", "zeit"); t.append(b, sm); pic.append(this._icon(isTv(this._hass, first) ? "mdi:television" : "mdi:speaker")); pic.setAttribute("aria-label", "Mehr zum Lautsprecher"); pic.onclick = () => this._info(s().entity_id);
      card.append(pic, t, bar, line, vol); void st;
      if (this._sayOpen === first) { say = this._sayBox(el, first, titleOf(s())); card.append(say); talk.setAttribute("aria-pressed", "true"); }
      this._rows.push(() => {
        const q = s(), a = q.attributes, on = q.state === "playing";
        card.className = `media${on ? " on" : ""}${OFF.includes(q.state) ? " off" : ""}`;
        this._cover(pic, q, ["playing", "paused"]);
        const live = ["playing", "paused"].includes(q.state) && a.media_title;
        b.textContent = live ? a.media_title : titleOf(q);
        sm.textContent = live ? [a.media_artist, titleOf(q)].filter(Boolean).join(" · ") : OFF.includes(q.state) ? "Nicht erreichbar" : this._hass.formatEntityState?.(q) ?? q.state;
        talk.hidden = !this._speaker(first) || !this._speech();
        play.firstChild.setAttribute("icon", on ? "mdi:pause" : "mdi:play"); play.hidden = !(f() & 16385); prev.hidden = !(f() & 16) || !live; next.hidden = !(f() & 32) || !live; mute.hidden = !(f() & 8); mute.firstChild.setAttribute("icon", a.is_volume_muted ? "mdi:volume-off" : "mdi:volume-high");
        vol.hidden = !(f() & 4) || a.volume_level == null; if (!vol.busy && !vol.hidden) { vol.value = Math.round(a.volume_level * 100); vol.style.setProperty("--p", `${vol.value}%`); }
        const pos = live && a.media_duration > 0 && a.media_position != null ? clamp((a.media_position + (on && a.media_position_updated_at ? (Date.now() - new Date(a.media_position_updated_at)) / 1000 : 0)) / a.media_duration, 0, 1) : null; line.hidden = pos === null; line.style.setProperty("--p", `${(pos ?? 0) * 100}%`);
      });
      return card;
    },
    /** Der Weg, über den ein Lautsprecher am besten eine Durchsage abspielt; null, wenn keiner geht. */
    _speaker(id) {
      const st = this._hass.states, n = titleOf(st[id]);
      return [...new Set([...(this._live?.musik ?? []), id])].filter((i) => ok(st[i]) && titleOf(st[i]) === n && (st[i].attributes.supported_features ?? 0) & 512).sort((a, b) => this._via(a) - this._via(b))[0] ?? null;
    },
    _speech() { const l = Object.values(this._hass.states).filter((q) => domainOf(q.entity_id) === "tts" && q.state !== "unavailable").map((q) => q.entity_id); return l.find((i) => /cloud/.test(i)) ?? l[0] ?? null; },
    async _speak(text, to) {
      const id = this._speech(), lang = this._hass.language ?? this._hass.config?.language ?? "de";
      if (!id) throw new Error("In Home Assistant ist keine Sprachausgabe eingerichtet.");
      await this._call("tts", "speak", id, { media_player_entity_id: to, message: text, cache: true, ...(/cloud/.test(id) ? (/^de\b/.test(lang) ? { language: "de-DE" } : {}) : { language: lang.split("-")[0] }) });
    },
    /** Eigene Stimme: als WAV ablegen, abspielen und danach wieder löschen. */
    async _playVoice(blob, to) {
      const { wav, sec } = await toWav(blob), ws = (m) => this._hass.callWS(m), old = this._voices();
      for (const o of old) if (o.bis < Date.now()) this._dropVoice(o.id);
      const root = await ws({ type: "media_source/browse_media", media_content_id: "media-source://media_source" }), folder = [root, ...(root.children ?? [])].map((q) => /^media-source:\/\/media_source\/([^/]+)/.exec(q.media_content_id ?? "")?.[1]).find(Boolean) ?? "local", dir = `media-source://media_source/${folder}`, form = new FormData();
      form.append("media_content_id", dir); form.append("file", new File([wav], `raumblick-durchsage-${Date.now()}.wav`, { type: "audio/wav" }));
      const res = await this._hass.fetchWithAuth("/api/media_source/local_source/upload", { method: "POST", body: form });
      if (!res.ok) throw new Error(res.status === 401 || res.status === 403 ? "Aufnahmen darf nur ein Administrator abspielen." : "Home Assistant hat die Aufnahme nicht angenommen.");
      const { media_content_id: id } = await res.json(), wait = sec * 1000 + 6e4;
      this._voices([...this._voices(), { id, bis: Date.now() + wait }]);
      setTimeout(() => this._dropVoice(id), wait);
      await this._call("media_player", "play_media", to, { media_content_id: id, media_content_type: "music" });
    },
    _voices(list) { try { if (list) localStorage.setItem("raumblick-durchsagen", JSON.stringify(list)); return JSON.parse(localStorage.getItem("raumblick-durchsagen") ?? "[]"); } catch { return []; } },
    async _dropVoice(id) { try { await this._hass.callWS({ type: "media_source/local_source/remove", media_content_id: id }); } catch (err) { if (!/not.?exist|not.?found/i.test(`${err?.code} ${err?.message}`)) return; } this._voices(this._voices().filter((q) => q.id !== id)); },

    /** Durchsage an einen Lautsprecher: fertiger Satz, eigener Text oder eigene Stimme. */
    _sayBox(el, first, name) {
      const box = el("div", "say"), info = el("p", "note"), chips = el("div", "chips"), form = el("form", "line2"), input = el("input", "txtin"), send = el("button", "", "Sprechen"), rec = el("button", "rec"), recText = el("span", "", "Aufnehmen"), stop = el("button", "", "Verwerfen"), row = el("div", "chips"), wide = el("button", "", "Auf allen Lautsprechern"), own = this._liveConf().durchsagen;
      const targets = () => { const all = wide.getAttribute("aria-pressed") === "true" ? this._players().filter((i) => !/apple.?tv/i.test(titleOf(this._hass.states[i]))) : [first]; return [...new Set(all.map((i) => this._speaker(i)).filter(Boolean))]; };
      const tell = (text, bad) => { info.textContent = text; info.classList.toggle("bad", !!bad); info.hidden = !text; };
      const run = async (job, done) => {
        const to = targets();
        if (!to.length) return tell("Der Lautsprecher ist gerade nicht erreichbar.", true);
        if (box.busy) return;
        box.busy = true; box.classList.add("busy"); tell("Wird gesendet …");
        try { await job(to); tell("Durchsage gesendet."); done?.(); setTimeout(() => info.textContent === "Durchsage gesendet." && tell(""), 5000); }
        catch (err) { tell(err?.message && typeof err.message === "string" ? err.message : "Die Durchsage hat nicht geklappt.", true); }
        box.busy = false; box.classList.remove("busy");
      };
      for (const text of own?.length ? own : SAY) { const b = el("button", "", text); b.type = "button"; b.onclick = () => run((to) => this._speak(text, to)); chips.append(b); }
      Object.assign(input, { type: "text", placeholder: "Eigene Nachricht", maxLength: 300, enterKeyHint: "send" }); input.setAttribute("aria-label", `Nachricht für ${name}`);
      input.value = this._sayText ?? ""; input.oninput = () => { this._sayText = input.value; };
      form.append(input, send);
      form.onsubmit = (e) => { e.preventDefault(); const text = input.value.trim(); if (text) run((to) => this._speak(text, to), () => { input.value = this._sayText = ""; }); };
      wide.type = rec.type = stop.type = "button"; wide.setAttribute("aria-pressed", "false"); wide.onclick = () => wide.setAttribute("aria-pressed", String(wide.getAttribute("aria-pressed") !== "true"));
      rec.append(this._icon("mdi:microphone"), recText); stop.hidden = true;
      let live = null;
      const end = (keep) => { if (!live) return; const l = live; live = null; clearInterval(l.tick); l.keep = keep; if (l.m.state !== "inactive") l.m.stop(); l.stream.getTracks().forEach((t) => t.stop()); recText.textContent = "Aufnehmen"; rec.firstChild.setAttribute("icon", "mdi:microphone"); rec.classList.remove("an"); stop.hidden = true; if (!keep) tell(""); };
      rec.onclick = async () => {
        if (live) return end(true);
        if (box.busy) return;
        if (this._hass.user && !this._hass.user.is_admin) return tell("Aufnahmen darf nur ein Administrator abspielen. Text geht trotzdem.", true);
        if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return tell("Das Mikrofon geht nur, wenn Home Assistant über eine https-Adresse geöffnet ist. Text geht trotzdem.", true);
        let stream;
        try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); } catch { return tell("Kein Zugriff auf das Mikrofon. Erlaube es in den Einstellungen des Geräts.", true); }
        if (!box.isConnected) return stream.getTracks().forEach((t) => t.stop());
        const m = new MediaRecorder(stream), parts = [], l = (live = { m, stream, at: Date.now() });
        m.ondataavailable = (e) => e.data.size && parts.push(e.data);
        m.onstop = () => { if (l.keep) run((to) => this._playVoice(new Blob(parts, { type: m.mimeType }), to)); };
        m.start(); tell("Sprich jetzt. Tippe zum Abspielen auf „Fertig“."); rec.classList.add("an"); rec.firstChild.setAttribute("icon", "mdi:send"); stop.hidden = false;
        const tick = () => { const t = Math.floor((Date.now() - l.at) / 1000); recText.textContent = `Fertig (${t} s)`; if (!box.isConnected || box.hidden) end(false); else if (t >= 30) end(true); };
        l.tick = setInterval(tick, 250); tick();
      };
      stop.onclick = () => end(false);
      row.append(rec, stop); if (this._players().filter((i) => this._speaker(i)).length > 1) row.append(wide);
      const hint = el("p", "note"); this._rows.push(() => { hint.hidden = this._hass.states[this._twins(first)]?.state !== "playing"; }); hint.textContent = "Die laufende Musik wird dabei unterbrochen.";
      info.setAttribute("role", "status"); tell("");
      box.append(info, chips, form, row, hint); box.close = () => end(false);
      return box;
    },

    _url(p) { return /^(https?:|data:|blob:)/.test(p) ? p : this._hass.hassUrl?.(p) ?? p; },

    _topic_musik(el) { const l = this._players().sort((a, b) => (OFF.includes(this._hass.states[a].state) ? 1 : 0) - (OFF.includes(this._hass.states[b].state) ? 1 : 0)); for (const id of l) this._list.append(this._media(el, id)); if (!l.length) this._list.append(el("p", "note", "Home Assistant kennt noch keinen Lautsprecher.")); },

    _topic_kamera(el) {
      const wall = el("div", "wall");
      for (const k of this._live.kamera) {
        const box = el("figure"), img = el("img"), cap = el("figcaption"), name = el("span", "", k.name), go = el("button", "", "Live"), more = el("button"), hold = el("div", "bild"), s = () => this._hass.states[k.id];
        img.alt = `Standbild ${k.name}`; more.append(this._icon("mdi:fullscreen")); more.setAttribute("aria-label", `${k.name} groß zeigen`); more.onclick = () => this._info(k.id);
        const shot = () => { const p = s()?.attributes.entity_picture; if (p && !box.live && !document.hidden) img.src = /^data:/.test(p) ? p : `${this._url(p)}${p.includes("?") ? "&" : "?"}t=${Math.floor(Date.now() / 1000)}`; };
        img.onerror = () => { box.classList.add("leer"); }; img.onload = () => { box.classList.remove("leer"); };
        go.onclick = async () => {
          if (box.live) { box.live.remove(); box.live = null; go.textContent = "Live"; img.hidden = false; return shot(); }
          try { const h = await window.loadCardHelpers(), c = h.createCardElement({ type: "picture-entity", entity: k.id, camera_view: "live", show_name: false, show_state: false, tap_action: { action: "none" } }); c.hass = this._hass; box.live = c; hold.append(c); img.hidden = true; go.textContent = "Standbild"; }
          catch { this._info(k.id); }
        };
        hold.append(img); cap.append(name, go, more); box.append(hold, cap); wall.append(box); shot();
        this._shots ??= []; this._shots.push({ shot, box });
        this._rows.push(() => { if (box.live) box.live.hass = this._hass; });
      }
      this._list.append(wall);
      clearInterval(this._shotT);
      this._shotT = setInterval(() => { this._shots = this._shots.filter((q) => q.box.isConnected); if (!this._shots.length || !this.isConnected) return clearInterval(this._shotT); this._shots.forEach((q) => q.shot()); }, 10000);
    },

    /* ---------- Symbole im Plan ---------- */

    /** Malt, was auf den Fernsehern läuft: Bild, wenn das Gerät eins liefert, sonst Sender und Titel. */
    _screens() {
      if (!this._scene?.screen) return; const memo = (this._tv ??= new Map());
      for (const id of new Set((this._floor?.schirme ?? []).map((b) => b.schirm))) {
        const s = this._hass.states[id]; if (!s) continue; const a = s.attributes, on = ["playing", "paused", "buffering"].includes(s.state), wake = on || ["on", "idle"].includes(s.state);
        const box = memo.get(id) ?? { style: {}, isConnected: true, cover: null, classList: { toggle: () => { box.pic = null; const u = box.cover; if (!u) return this._screens(); const img = new Image(); if (/^https?:/.test(u) && !u.startsWith(location.origin)) img.crossOrigin = "anonymous"; img.onload = () => { if (box.cover === u) { box.pic = img; this._screens(); } }; img.src = u; } } }; memo.set(id, box);
        this._cover(box, s, ["playing", "paused"]);
        const pos = on && a.media_duration > 0 ? clamp((a.media_position ?? 0) + (s.state === "playing" && a.media_position_updated_at ? (Date.now() - new Date(a.media_position_updated_at)) / 1000 : 0), 0, a.media_duration) / a.media_duration : null;
        const title = on ? a.media_title ?? a.app_name ?? "" : "", sub = on ? [a.app_name !== title ? a.app_name : null, a.media_series_title ?? a.media_artist].filter(Boolean).join(" · ") : "", name = titleOf(s);
        const key = [s.state, title, sub, box.pic?.src ?? "", pos === null ? "" : Math.round(pos * 50)].join("|"); if (box.key === key && box.scene === this._scene) continue; box.key = key; box.scene = this._scene;
        const W = 768, H = 432, c = (box.cv ??= Object.assign(document.createElement("canvas"), { width: W, height: H })), g = c.getContext("2d"), F = "Roboto,system-ui,-apple-system,sans-serif";
        const fit = (t, size, w, bold = 700) => { do g.font = `${bold} ${size}px ${F}`; while (g.measureText(t).width > w && (size -= 2) > 22); return size; }, cut = (t, w) => { if (g.measureText(t).width <= w) return t; while (t.length > 1 && g.measureText(`${t}…`).width > w) t = t.slice(0, -1); return `${t.trimEnd()}…`; };
        g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 1; const bg = g.createLinearGradient(0, 0, W, H);
        if (!wake) { bg.addColorStop(0, "#15181c"); bg.addColorStop(0.5, "#08090b"); bg.addColorStop(1, "#0c0e11"); g.fillStyle = bg; g.fillRect(0, 0, W, H); }
        else {
          let hue = 210; for (const q of a.app_name ?? name) hue = (hue * 31 + q.charCodeAt(0)) % 360;
          bg.addColorStop(0, `hsl(${hue} 55% 30%)`); bg.addColorStop(1, `hsl(${(hue + 40) % 360} 60% 12%)`); g.fillStyle = bg; g.fillRect(0, 0, W, H);
          const p = box.pic; if (p) { const big = Math.max(W / p.naturalWidth, H / p.naturalHeight), small = Math.min(W / p.naturalWidth, H / p.naturalHeight), wide = p.naturalWidth / p.naturalHeight > 1.35, put = (k) => g.drawImage(p, (W - p.naturalWidth * k) / 2, (H - p.naturalHeight * k) / 2, p.naturalWidth * k, p.naturalHeight * k); if (!wide) { g.globalAlpha = 0.4; put(big); g.globalAlpha = 1; put(small); } else put(big); }
          g.textAlign = p ? "left" : "center"; g.textBaseline = "alphabetic"; g.fillStyle = "#fff"; const x = p ? 36 : W / 2;
          if (p) { const sh = g.createLinearGradient(0, H * 0.5, 0, H); sh.addColorStop(0, "rgba(0,0,0,0)"); sh.addColorStop(1, "rgba(0,0,0,.85)"); g.fillStyle = sh; g.fillRect(0, H * 0.5, W, H * 0.5); g.fillStyle = "#fff"; fit(title, 54, W - 72); g.fillText(cut(title, W - 72), x, H - 62); }
          else if (!on) { fit(name, 76, W - 90); g.globalAlpha = 0.9; g.fillText(cut(name, W - 90), x, H / 2 + 26); }
          else { if (sub) { g.globalAlpha = 0.85; fit(sub, 46, W - 90, 500); g.fillText(cut(sub, W - 90), x, H * 0.3); g.globalAlpha = 1; }
            const words = title.split(" "); let size = 92, lines = []; for (; size > 40; size -= 4) { g.font = `700 ${size}px ${F}`; lines = [""]; for (const w of words) { const t = `${lines.at(-1)} ${w}`.trim(); if (g.measureText(t).width > W - 80 && lines.at(-1)) lines.push(w); else lines[lines.length - 1] = t; } if (lines.length <= 2 && lines.every((t) => g.measureText(t).width <= W - 80)) break; }
            lines.slice(0, 2).forEach((t, i) => g.fillText(cut(t, W - 80), x, H * 0.58 + (i - (Math.min(lines.length, 2) - 1) / 2) * size * 1.08 + size * 0.2)); }
          if (pos !== null) { g.fillStyle = "rgba(255,255,255,.28)"; g.fillRect(36, H - 34, W - 72, 10); g.fillStyle = "#ffc871"; g.fillRect(36, H - 34, (W - 72) * pos, 10); }
          if (s.state === "paused") { g.fillStyle = "rgba(0,0,0,.55)"; g.beginPath(); g.arc(W - 62, 62, 40, 0, 7); g.fill(); g.fillStyle = "#fff"; g.fillRect(W - 78, 43, 11, 38); g.fillRect(W - 57, 43, 11, 38); }
        }
        // Mittlere Farbe des Bildes, aufgehellt: das ist die Farbe des Scheins
        box.laeuft = s.state === "playing"; box.schein = null;
        if (wake) try { const k = (box.mini ??= Object.assign(document.createElement("canvas"), { width: 8, height: 8 })), m = k.getContext("2d", { willReadFrequently: true }); m.drawImage(c, 0, 0, 8, 8); const d = m.getImageData(0, 0, 8, 8).data, v = [0, 0, 0]; for (let i = 0; i < d.length; i++) if (i % 4 < 3) v[i % 4] += d[i] / 64 / 255; const top = Math.max(...v, 0.02); box.schein = v.map((q) => mix(q / top, 1, 0.3)); } catch { box.schein = [0.7, 0.82, 1]; }
        try { this._scene.screen(`tv:${id}`, c); } catch { box.pic = null; box.key = null; box.cover = null; } this._frame();
      }
    },
    _liveMark({ m, b, i, t }) {
      if (m.kind === "etage") {
        const rooms = m.f.rooms.filter((r) => r.walls), on = rooms.reduce((q, r) => q + this._lampsOn(r).length, 0);
        b.className = "mark tap etage"; m.weg = !this._apart; i.setAttribute("icon", on ? "mdi:lightbulb-on" : "mdi:layers-outline"); t.hidden = false; t.replaceChildren(m.f.name, Object.assign(document.createElement("small"), { textContent: on ? `${on} ${on === 1 ? "Licht" : "Lichter"} an` : "alles aus" }));
        return b.setAttribute("aria-label", `${m.f.name} öffnen`);
      }
      const L = this._live, st = this._hass.states; let cls = "mark tap", icon = LIVE[m.kind][1], text = "", hide = false;
      if (m.kind === "auto") { const v = parseFloat(st[L.auto?.soc]?.state), on = st[L.auto?.charging]?.state === "on" || st[L.box?.charging]?.state === "on"; hide = !L.auto; icon = on ? "mdi:ev-station" : this._carHome() ? "mdi:car-electric" : "mdi:map-marker-distance"; text = [Number.isFinite(v) ? `${Math.round(v)} %` : null, this._carHome() ? this._say(L.auto?.range) : "unterwegs"].filter(Boolean).join(" · "); b.style.setProperty("--k", socColor(v)); cls += ` car${on ? " move" : ""}`; }
      if (m.rolle === "pv") { const w = this._power().pv; hide = !(w >= 1); icon = "mdi:solar-power"; text = wattText(w); cls += w > 20 ? " sun" : ""; }
      if (m.rolle === "netz") { const w = this._power().netz; hide = w === null; icon = "mdi:transmission-tower"; text = w === null ? "" : `${w < -5 ? "Einspeisung" : "Bezug"} ${wattText(Math.abs(w))}`; }
      if (m.rolle === "tonne") { const l = this._todo().filter((q) => q.art === "tonne"); hide = !l.length; icon = "mdi:trash-can"; text = l.length ? `${/morgen/.test(l[0].sub) ? "Morgen" : "Heute"}: ${l.map((q) => q.text).join(", ")}` : ""; cls += " on"; }
      if (m.kind === "pumpe") { const p = this._pump(); hide = !p; icon = p?.fault ? "mdi:alert" : "mdi:heat-pump"; text = [p?.fault ? "Störung" : p?.text, this._say(L.pumpe?.strom)].filter(Boolean).join(" · "); cls += p?.fault || p?.an ? " on" : ""; }
      if (m.kind === "musik" && isTv(this._hass, m.id)) icon = "mdi:television";
      if (m.kind === "musik") { const s = st[this._twins(m.id)]; hide = !ok(s); this._cover(b, s); text = ""; if (s?.state === "playing") cls += " play"; else cls += " ruhig"; if (!b.querySelector(".welle")) for (let n = 0; n < 3; n++) { const w = document.createElement("i"); w.className = "welle"; w.style.setProperty("--n", n); b.append(w); } }
      b.className = cls + (b.cover ? " bild" : ""); i.setAttribute("icon", icon); t.textContent = text; t.hidden = !text; m.weg = hide; m.wand = this._floor.outside && m.rolle !== "pv"; b.setAttribute("aria-label", `${LIVE[m.kind][0]}: ${text || "öffnen"}`);
    },
    /**
     * Cover auf ein Element legen. Manche Lautsprecher nennen eine Bildadresse im Heimnetz mit eigenem Zertifikat, die
     * der Browser ablehnt; darum zuerst der Weg über Home Assistant, dann der Reihe nach alles andere, bis eins lädt.
     */
    _cover(b, s, states = ["playing"]) {
      const all = states.includes(s?.state) ? [s, ...(this._live?.musik ?? []).map((i) => this._hass.states[i]).filter((q) => q && q !== s && titleOf(q) === titleOf(s) && q.state === s.state && (q.attributes.media_title ?? "") === (s.attributes.media_title ?? ""))] : [];
      const pics = all.map((q) => q.attributes.entity_picture).filter(Boolean), far = (u) => /^https?:/.test(u), urls = [...new Set([...all.map((q) => q.attributes.entity_picture_local).filter(Boolean), ...pics.filter((u) => !far(u)), ...pics.filter(far)])], key = urls.join("|");
      if (b.art === key) return;
      b.art = key;
      const show = (u) => { b.cover = u; b.style.backgroundImage = u ? `url("${u.replace(/"/g, "%22")}")` : ""; b.classList.toggle("bild", !!u); };
      if (!urls.length) return show(null);
      let again = true;
      const next = (k) => {
        if (b.art !== key) return;
        if (k >= urls.length) { show(null); if (again) { again = false; setTimeout(() => b.isConnected && next(0), 8000); } return; }
        const img = new Image(), u = this._url(urls[k]);
        img.onload = () => b.art === key && (img.naturalWidth > 1 ? show(u) : next(k + 1)); img.onerror = () => next(k + 1);
        img.src = u;
      };
      next(0);
    },
  });

  /** Sonnenstand: Himmelsrichtung (Grad ab Norden) und Höhe über dem Horizont. */
  function sunAt(t, lat, lon) {
    const r = Math.PI / 180, d = t / 864e5 - 10957.5, g = (357.529 + 0.98560028 * d) * r, L = (280.459 + 0.98564736 * d + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * r, e = (23.439 - 0.00000036 * d) * r;
    const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)), dec = Math.asin(Math.sin(e) * Math.sin(L)), H = ((18.697374558 + 24.06570982441908 * d) * 15 + lon) * r - ra, p = lat * r;
    return { el: Math.asin(Math.sin(p) * Math.sin(dec) + Math.cos(p) * Math.cos(dec) * Math.cos(H)) / r, az: (Math.atan2(-Math.sin(H), Math.tan(dec) * Math.cos(p) - Math.sin(p) * Math.cos(H)) / r + 360) % 360 };
  }
  /** Bahn eines Tages über dem Horizont mit Auf- und Untergang; Brechung und Sonnenrand zählen mit (-0,833 Grad). */
  function sunDay(now, lat, lon) {
    const from = new Date(now).setHours(0, 0, 0, 0), to = new Date(from + 36 * 36e5).setHours(0, 0, 0, 0), up = (t) => sunAt(t, lat, lon).el + 0.833, cross = (a, b) => { const s = up(a) > 0; for (let i = 0; i < 16; i++) { const m = (a + b) / 2; if (up(m) > 0 === s) a = m; else b = m; } return (a + b) / 2; };
    let rise = null, set = null; const pts = [], add = (t) => pts.push({ t, ...sunAt(t, lat, lon) });
    for (let t = from; t < to; t += 6e5) { const n = Math.min(t + 6e5, to), a = up(t) > 0, b = up(n) > 0; if (a) add(t); if (a !== b) { const c = cross(t, n); if (b) rise = c; else set = c; add(c); } }
    return { rise, set, pts };
  }

  /** Mondphase 0 … 1 (0 = Neumond, 0,5 = Vollmond). */
  const moonPhase = (t = Date.now()) => ((((t / 864e5 - 10962.76) / 29.530588853) % 1) + 1) % 1;
  const moonName = (p) => ["Neumond", "zunehmende Sichel", "zunehmender Halbmond", "zunehmender Mond", "Vollmond", "abnehmender Mond", "abnehmender Halbmond", "abnehmende Sichel"][Math.round(p * 8) % 8];

  Object.assign(RaumblickCard.prototype, {
    /* ---------- Himmel, Niederschlag, Stromfluss ---------- */

    _weather() { const s = this._live?.wetter ? this._hass.states[this._live.wetter] : null; if (!ok(s)) return { cloud: 0.25, state: null }; return { state: s.state, cloud: s.attributes.cloud_coverage != null && !FALL[s.state] ? clamp(s.attributes.cloud_coverage / 100, 0, 1) : SKY[s.state]?.[2] ?? 0.3, wind: s.attributes.wind_speed ?? 5, from: s.attributes.wind_bearing ?? 270 }; },

    /** Farben des Himmels: oben, am Horizont. */
    _skyTone() {
      const style = this._style(), a = this._hass.states["sun.sun"]?.attributes ?? {}, el = typeof a.elevation === "number" ? a.elevation : this._isDay() ? 30 : -20, { cloud } = this._weather(), day = clamp((el + 6) / 14, 0, 1), dusk = clamp(1 - Math.abs(el + 1) / 8, 0, 1) * (1 - cloud * 0.7), m = (p, q, k) => p.map((v, i) => v + (q[i] - v) * k);
      let top = m([9, 14, 32], [74, 138, 206], day), low = m([24, 34, 58], [186, 212, 232], day);
      top = m(top, m([30, 34, 42], [142, 152, 164], day), cloud * 0.85); low = m(low, m([48, 53, 62], [196, 202, 208], day), cloud * 0.85);
      low = m(low, [240, 150, 96], dusk * 0.7);
      if (style === "neon") { top = m([5, 8, 20], [12, 24, 58], day); low = m([16, 24, 52], [36, 58, 116], day); }
      if (style === "modell") { top = m([196, 200, 206], [226, 230, 233], day); low = [236, 236, 233]; }
      return { top, low, el, day, cloud };
    },

    _paintSky() {
      const c = this._skyCv, g = this._skyG, { _w: w, _h: h } = this, q = this._skyTone(), cam = this._cam, ax = this._axes(), css = (v, a = 1) => `rgba(${v.map((n) => Math.round(n)).join()},${a})`;
      void c;
      g.setTransform(this._dpr, 0, 0, this._dpr, 0, 0);
      const hor = cam.oy - ax.F * Math.tan(cam.pitch), grad = g.createLinearGradient(0, hor - h * 0.9, 0, hor);
      grad.addColorStop(0, css(q.top)); grad.addColorStop(1, css(q.low));
      g.fillStyle = grad; g.fillRect(0, 0, w, h);
      const u = this._floor.data?.umgebung, to = mapper({ nord: u?.nord, x: 0, z: 0 }), dir = (az, el) => { const a = (az * Math.PI) / 180, e = (el * Math.PI) / 180, [x, z] = to([Math.sin(a), Math.cos(a)]), d = [x * Math.cos(e), Math.sin(e), z * Math.cos(e)], dot = (v) => d[0] * v[0] + d[1] * v[1] + d[2] * v[2], f = dot(ax.f); return f > 0.05 ? [cam.ox + (ax.F * dot(ax.r)) / f, cam.oy - (ax.F * dot(ax.u)) / f] : null; };
      if (hor < -60) return;
      let seed = 3; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      if (q.day < 0.4) for (let i = 0; i < 160; i++) { const p = dir(rnd() * 360, 3 + rnd() * 70), k = rnd(); if (p && p[1] < hor) { g.fillStyle = `rgba(255,255,255,${(0.25 + k * 0.6) * (1 - q.cloud) * (1 - q.day * 2)})`; g.fillRect(p[0], p[1], 0.8 + k, 0.8 + k); } }
      const sun = this._hass.states["sun.sun"]?.attributes ?? {}, ball = (p, r, col, halo) => { const s = g.createRadialGradient(p[0], p[1], r * 0.6, p[0], p[1], r * 5); s.addColorStop(0, halo); s.addColorStop(1, "rgba(255,255,255,0)"); g.fillStyle = s; g.fillRect(p[0] - r * 5, p[1] - r * 5, r * 10, r * 10); g.fillStyle = col; g.beginPath(); g.arc(p[0], p[1], r, 0, 7); g.fill(); };
      const az = sun.azimuth ?? 180;
      if (q.el > -2) { const p = dir(az, 1.5 + Math.max(0, q.el) * 0.3); if (p) { if (hor > 76) p[1] = Math.max(p[1], 64); g.globalAlpha = 1 - q.cloud * 0.7; ball(p, 15, "#fff3c4", "rgba(255,226,140,.6)"); g.globalAlpha = 1; } }
      if (q.el < 4) {
        // vereinfachte Mondbahn: Abstand zur Sonne nach der Mondphase
        const ph = moonPhase(), maz = (az - ph * 360 + 720) % 360, mel = 40 * Math.sin((clamp((maz - 80) / 200, 0, 1)) * Math.PI), p = mel > 2 ? dir(maz, mel) : null;
        if (p) { g.globalAlpha = 1 - q.cloud * 0.75; ball(p, 11, "#2b3448", "rgba(214,224,245,.28)"); g.fillStyle = "#edf1fa"; g.beginPath(); const s = Math.cos(ph * 2 * Math.PI), wax = ph < 0.5 ? 1 : -1; g.arc(p[0], p[1], 11, -Math.PI / 2, Math.PI / 2, wax < 0); g.ellipse(p[0], p[1], Math.abs(s) * 11, 11, 0, Math.PI / 2, -Math.PI / 2, wax > 0 ? s > 0 : s < 0); g.fill(); g.globalAlpha = 1; }
      }
      const puff = q.day > 0.5 ? [255, 255, 255] : [74, 84, 104], tone = puff.map((v, i) => v + ((q.day > 0.5 ? [176, 184, 194] : [50, 56, 68])[i] - v) * q.cloud);
      if (this._style() !== "modell") for (let i = 0; i < Math.round(q.cloud * 34); i++) { const p = dir((rnd() * 360 + Date.now() / 60000) % 360, 4 + rnd() * 26), r = 26 + rnd() * 46, k = [rnd(), rnd(), rnd(), rnd()]; if (!p || p[1] > hor + 10) continue; for (let j = 0; j < 4; j++) { const x = p[0] + (j - 1.5) * r * 0.8, y = p[1] - k[j] * r * 0.35, s = r * (0.6 + k[j] * 0.5), f = g.createRadialGradient(x, y, 0, x, y, s); f.addColorStop(0, css(tone, 0.5)); f.addColorStop(1, css(tone, 0)); g.fillStyle = f; g.fillRect(x - s, y - s, s * 2, s * 2); } }
    },

    /** Hinweis, wenn der Plan mit einer neueren Fassung gespeichert wurde als der, die dieses Gerät noch im Speicher hat. */
    _oldHint() {
      const num = (v) => String(v ?? "0").split(".").reduce((a, q) => a * 1000 + (+q || 0), 0), old = num(this._config.haus?.raumblick) > num(VERSION), box = this._card?.querySelector(".alt");
      if (!old && !this._defect) return box?.remove();
      if (box || !this._card) return;
      const b = document.createElement("div"), t = document.createElement("span"), x = document.createElement("button"); b.className = "alt"; b.setAttribute("role", "status");
      t.textContent = old ? `Dieses Gerät nutzt noch Raumblick ${VERSION}. Der Plan stammt aus ${this._config.haus.raumblick}. Setze in den Einstellungen der App den Frontend-Cache zurück.` : "Ein Teil des Plans ließ sich nicht zeichnen. Lade die Seite neu.";
      x.type = "button"; x.textContent = "Neu laden"; x.onclick = () => location.reload(); b.append(t, x); this._card.append(b);
    },
    /** Hebt die Kamera an, bis sie über dem Gelände steht. */
    _above() {
      const u = this._floor.data?.umgebung; if (!u?.relief) return;
      if (this._reliefOf !== u) { this._reliefOf = u; this._relief = groundAt(u); }
      const a = ((u.nord ?? 0) * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
      for (let i = 0; i < 60 && this._cam.pitch < 1.5; i++) { const [x, y, z] = this._axes().at, X = x - u.x, Z = z - u.z; if (y > this._relief(X * c + Z * s, X * s - Z * c) + 2) return; this._cam.pitch += 0.02; }
    },
    /** Ort des Hauses für die Sonnenbahn; ohne ihn gibt es keine. */
    _site() { const c = this._hass.config ?? {}, u = this._floors?.[0]?.data?.umgebung ?? {}, lat = c.latitude ?? u.lat, lon = c.longitude ?? u.lon; return Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null; },
    _sunToday() { const p = this._site(), key = p && `${new Date().toDateString()} ${p.lat} ${p.lon}`; if (!p) return null; if (this._sunKey !== key) { this._sunKey = key; this._sunCache = sunDay(Date.now(), p.lat, p.lon); } return this._sunCache; },
    /** Soll die Sonnenbahn auf dieser Etage zu sehen sein? */
    _sunOn() { const m = this._liveConf().sonne; return !this._brush && this._show("sonne") && !!this._live && !this._neo && !this._room && !this._topic && m !== false && (this._floor?.outside ? !!this._floor.base : m === "etagen") && !!this._site(); },
    /** Mitte und Radius des Kompassrings. */
    _sunRing() {
      const f = this._floor, all = f.outside ? f.data.floors.flatMap((q) => q.rooms) : f.rooms, p = all.filter((r) => r.walls).flatMap((r) => r.pts); if (!p.length) return null;
      const x = p.map((q) => q[0]), z = p.map((q) => q[1]), x0 = Math.min(...x), x1 = Math.max(...x), z0 = Math.min(...z), z1 = Math.max(...z);
      return { x: (x0 + x1) / 2, z: (z0 + z1) / 2, r: Math.hypot(x1 - x0, z1 - z0) / 2 + (f.outside ? 4 : 1.5), box: [x0, x1, z0, z1] };
    },
    _paintSun(g, ax, c) {
      const day = this._sunToday(), ring = this._sunRing(); if (!day || !ring) return;
      const light = !!STYLES[this._style()].day, a = this._hass.states["sun.sun"]?.attributes ?? {}, now = Date.now(), here = this._site(), pos = typeof a.elevation === "number" && typeof a.azimuth === "number" ? { el: a.elevation, az: a.azimuth } : sunAt(now, here.lat, here.lon);
      const to = mapper({ nord: this._floors[0]?.data?.umgebung?.nord ?? 0, x: 0, z: 0 }), R = ring.r, spread = this._floor.outside ? (this._spread ?? 0) : 0, k = clamp(ax.F / c.dist / 26, 0.6, 1.5);
      const spot = (az, el, q = 1) => { const u = (az * Math.PI) / 180, e = (Math.max(0, el) * Math.PI) / 180, [x, z] = to([Math.sin(u), Math.cos(u)]); return [ring.x + x * Math.cos(e) * R * q, 0.05 + Math.sin(e) * R * q, ring.z + z * Math.cos(e) * R * q]; };
      const at = (p) => this._project(ax, c, p[0], p[1], p[2]), b = this._floor.base, high = b ? this._floor.top + spread * LIFT * this._floor.data.floors.length : 0;
      // Was hinter dem Haus liegt, schimmert nur schwach durch
      const hid = (p) => { if (!b) return false; if (spread < 0.05) return this._behind(p); for (let i = 1; i < 50; i++) { const q = p.map((v, j) => v + ((ax.at[j] - v) * i) / 50); if (q[1] > high) return false; if (q[0] > b.x0 && q[0] < b.x1 && q[2] > b.z0 && q[2] < b.z1) return true; } return false; };
      const key = [c.yaw, c.pitch, c.dist, c.x, c.y, c.z, c.ox, c.oy, this._w, this._h, spread, R].map((v) => Math.round(v * 500)).join() + this._sunKey;
      if (this._sunView?.key !== key) {
        const line = (l) => l.map((p) => { const q = at(p); return { p: q, h: hid(p) }; });
        this._sunView = { key, ring: line(Array.from({ length: 73 }, (_, i) => spot(i * 5, 0))), way: line(day.pts.map((q) => spot(q.az, q.el))) };
      }
      const V = this._sunView, faint = light ? [120, 84, 30] : [222, 170, 96], stroke = (m, n, col, lw) => { if (m.p[2] < 0.3 || n.p[2] < 0.3) return; g.strokeStyle = col; g.lineWidth = lw; g.beginPath(); g.moveTo(m.p[0], m.p[1]); g.lineTo(n.p[0], n.p[1]); g.stroke(); };
      g.save(); g.lineCap = "butt";
      for (let i = 1; i < V.ring.length; i++) stroke(V.ring[i - 1], V.ring[i], rgba(faint, (V.ring[i].h ? 0.08 : 0.42)), 1);
      for (let i = 0; i < 24; i++) { const p = spot(i * 15, 0), q = spot(i * 15, 0, i % 6 ? 0.965 : 0.93); if (!hid(p)) stroke({ p: at(p) }, { p: at(q) }, rgba(faint, 0.55), 1); }
      g.textAlign = "center"; g.textBaseline = "middle";
      const edge = light ? "rgba(255,255,255,.85)" : "rgba(5,8,18,.85)";
      for (const [t, az] of [["N", 0], ["O", 90], ["S", 180], ["W", 270]]) { const w = spot(az, 0, 1.07), p = at(w); if (p[2] < 0.3) continue; g.globalAlpha = hid(w) ? 0.2 : 1; g.font = `700 ${Math.round(13 * clamp(k, 0.85, 1.2))}px Roboto,system-ui,sans-serif`; g.lineWidth = 3; g.strokeStyle = edge; g.strokeText(t, p[0], p[1]); g.fillStyle = t === "N" ? (light ? "#b5401f" : "#ff9c7a") : light ? "#5a4420" : "#e9d3ac"; g.fillText(t, p[0], p[1]); g.globalAlpha = 1; }
      // Bahn: rot am Horizont, hell am Mittag; der Rest des Tages ist blasser
      const tone = (el) => { const q = clamp(el / 28, 0, 1); return light ? [mix(206, 232, q), mix(72, 150, q), mix(28, 20, q)] : [255, mix(104, 224, q), mix(58, 150, q)]; };
      g.lineJoin = "round";
      for (let i = 1, run = null; i <= V.way.length; i++) {
        const n = V.way[i], ok2 = n && n.p[2] > 0.3 && V.way[i - 1].p[2] > 0.3 && day.pts[i].t - day.pts[i - 1].t < 12e5, kind = ok2 ? `${n.h}${day.pts[i].t <= now}` : null;
        if (run && run.kind !== kind) { g.strokeStyle = rgba(tone(run.el / run.n), run.f); g.lineWidth = 12 * k; g.beginPath(); run.l.forEach((p, j) => (j ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]))); g.stroke(); run = null; }
        if (ok2) { run ??= { kind, el: 0, n: 0, f: 0.2 * (n.h ? 0.16 : 1) * (day.pts[i].t <= now ? 1 : 0.7), l: [V.way[i - 1].p] }; run.l.push(n.p); run.el += day.pts[i].el; run.n++; }
      }
      for (let i = 1; i < V.way.length; i++) { const m = V.way[i - 1], n = V.way[i], q = day.pts[i], f = (n.h ? 0.16 : 1) * (q.t <= now ? 1 : 0.7); if (day.pts[i].t - day.pts[i - 1].t > 12e5) continue; stroke(m, n, rgba(tone(q.el), 0.95 * f), 3.4 * k); }
      if (pos.el > -0.8) {
        const w = spot(pos.az, pos.el), p = at(w), r = 5 * k, veil = 1 - this._weather().cloud * 0.55;
        if (p[2] > 0.3) { const dim = hid(w) ? 0.3 : 1, s = g.createRadialGradient(p[0], p[1], r * 0.4, p[0], p[1], r * 4.2); s.addColorStop(0, `rgba(255,214,110,${0.75 * veil * dim})`); s.addColorStop(1, "rgba(255,200,90,0)"); g.fillStyle = s; g.beginPath(); g.arc(p[0], p[1], r * 4.2, 0, 7); g.fill(); g.globalAlpha = dim; g.strokeStyle = light ? "#c98a1a" : "#ffe7a8"; for (let i = 0; i < 12; i++) { const q = (i / 12) * Math.PI * 2, n = r * (i % 3 ? 2.1 : 3.3); g.lineWidth = i % 3 ? 1 : 1.6; g.beginPath(); g.moveTo(p[0] + Math.cos(q) * r * 0.9, p[1] + Math.sin(q) * r * 0.9); g.lineTo(p[0] + Math.cos(q) * n, p[1] + Math.sin(q) * n); g.stroke(); } g.fillStyle = light ? "#ffd24a" : "#fffbea"; g.beginPath(); g.arc(p[0], p[1], r, 0, 7); g.fill(); if (light) { g.lineWidth = 1.2; g.stroke(); } g.globalAlpha = 1; }
      }

      // Auf- und Untergang mit Uhrzeit
      g.font = "600 13px Roboto,system-ui,sans-serif";
      for (const [t, arrow] of [[day.rise, "↑"], [day.set, "↓"]]) {
        if (t === null) continue;
        const q = sunAt(t, here.lat, here.lon), e = spot(q.az, 0, 1.0), p = at(e); if (p[2] < 0.3) continue;
        const text = `${arrow} ${clock(t)}`, bw = g.measureText(text).width + 18, x = clamp(p[0], bw / 2 + 6, this._w - bw / 2 - 6), y = p[1] + 16;
        g.globalAlpha = hid(e) ? 0.45 : 1; g.fillStyle = light ? "rgba(255,248,232,.94)" : "rgba(52,38,24,.92)"; g.strokeStyle = light ? "#b9843a" : "#e2b36c"; g.lineWidth = 1.2; g.beginPath(); g.roundRect ? g.roundRect(x - bw / 2, y - 12, bw, 24, 12) : g.rect(x - bw / 2, y - 12, bw, 24); g.fill(); g.stroke(); g.fillStyle = light ? "#4a3110" : "#ffe9c4"; g.fillText(text, x, y + 0.5); g.globalAlpha = 1;
      }
      g.restore();
    },

    /** Alle Leitungen im Haus, auch ruhende: Anfang, Stützpunkte und Ende in Hauskoordinaten. */
    _wires() {
      const L = this._live, h = this._floors[0]?.outside ? this._floors[0] : null, conf = this._liveConf(); if (!L?.hub) return [];
      const p = this._power(), out = [], hub = L.hub, low = [hub[0], 0.4, hub[2]];
      const add = (key, name, w, c, from, mid, to, more = {}) => out.push({ key, name, w: w ?? 0, c, from, mid: conf.leitungen?.[key] ?? mid, to, eigen: !!conf.leitungen?.[key], aus: !!conf.leitungen_aus?.includes(key), ...more });
      if (h && p.pv !== null) {
        const { base } = h, d = h.data.dach, v = d?.pv?.[0], f = v && d.type !== "none" ? roofFaces(base, d).faces.find((x) => x.key === v.face && x.o) : null;
        const at = (a, b, k) => [0, 1, 2].map((i) => f.o[i] + f.e[i] * a + f.s[i] * b + f.n[i] * k);
        if (f) { const w = v.hoch === false ? PV_H : PV_W, a = v.u + (v.cols * w) / 2, l = at(a, 0, 0.35); add("pv", "Photovoltaik", p.pv > 20 ? p.pv : 0, [255, 215, 94], at(a, v.v + 1.2, 0.4), [l, [l[0], 0.4, l[2]], low], hub); }
        else add("pv", "Photovoltaik", p.pv > 20 ? p.pv : 0, [255, 215, 94], [(base.x0 + base.x1) / 2, h.top + 0.5, (base.z0 + base.z1) / 2], [[(base.x0 + base.x1) / 2, 0.4, (base.z0 + base.z1) / 2]], hub);
      }
      if (h && p.netz !== null && L.strasse) add("netz", "Netz", Math.abs(p.netz) > 5 ? Math.abs(p.netz) : 0, p.netz > 0 ? [183, 155, 255] : [79, 208, 138], L.strasse, [low], hub, { zurueck: !(p.netz > 0) });
      if (L.platz && L.box) add("auto", "Auto", p.auto > 5 ? p.auto : 0, [95, 224, 208], hub, [low], [L.platz.x, 0.4, L.platz.z], { floor: L.platz.floor });
      if (this._show("verteilung") || this._werk?.kind === "wire") {
        const ab = this._mine().ab ?? conf.fluss_ab ?? 100, skip = new Set([L.pv, L.netz, L.akku, L.box?.power, L.pumpe?.leistung, L.pumpe?.zaehler].filter(Boolean)), seen = new Set(), heat = (w) => (w >= 1500 ? [255, 116, 82] : [255, 190, 92]);
        const line = (key, name, w, f, to) => { const y = f.elevation + 0.06, corner = [to[0], y, hub[2]]; add(key, name, w >= ab ? w : 0, heat(w), hub, [[hub[0], y, hub[2]], ...(Math.abs(to[0] - hub[0]) > 0.3 && Math.abs(to[2] - hub[2]) > 0.3 ? [corner] : []), [to[0], y, to[2]]], to, { floor: f }); };
        for (const f of this._floors) if (!f.outside) {
          for (const r of f.rooms) {
            let rest = 0, some = false;
            for (const [id, name] of r.power ?? []) {
              if (skip.has(id) || seen.has(id)) continue; seen.add(id);
              const w = wattOf(this._hass, id) ?? 0, m = (f.marks ?? []).find((q) => q.power === id);
              if (m) line(`v/${id}`, name, w, f, [m.x, f.elevation + Math.min(m.y ?? markHeight(this._hass, m.id), 1.4), m.z]); else {
                const s = f.spots.find((q) => q.power === id && inside([q.x, q.z], r.pts));
                if (s) line(`v/${id}`, name, w, f, [s.x, f.elevation + clamp(s.y ?? 0.3, 0.1, 2.2), s.z]); else { rest += w; some = true; }
              }
            }
            // Was nicht im Plan steht, wird je Raum zusammengefasst
            if (some && r.mid) line(`r/${r.id ?? r.label}`, `${r.label}, übrige Geräte`, rest, f, [r.mid[0], f.elevation + 0.3, r.mid[1]]);
          }
          const m = (f.autos ?? []).find((q) => q.kind === "pumpe"), wp = m && this._pump(), w = wp ? wp.real ?? wp.guess ?? 0 : 0; if (m) line("pumpe", "Wärmepumpe", w, f, [m.x, f.elevation + 1, m.z]);
        }
      }
      return out;
    },
    /** Leitung in den Koordinaten der gezeigten Ansicht; in einer Etage nur, was dort verläuft. */
    _wirePts(q) {
      const f = this._floor, all = [q.from, ...q.mid, q.to]; if (f.outside) return all;
      const e = f.elevation, top = (f.height ?? 2.6) + 0.4; if (q.floor !== f) return [];
      return all.map((p) => [p[0], p[1] - e, p[2]]).filter((p) => p[1] > -0.5 && p[1] < top);
    },
    /** Leitungen, in denen gerade Strom fließt. */
    _flows() {
      const haupt = this._show("leitung"); return this._wires().filter((q) => q.w > 0 && !q.aus && (haupt || !["pv", "netz", "auto"].includes(q.key))).map((q) => { const pts = this._wirePts(q); return { w: q.w, c: q.c, pts: q.zurueck ? pts.reverse() : pts, floor: q.floor, key: q.key }; }).filter((q) => q.pts.length > 1);
    },
    _flowFx(g, at, ax, s, list) {
      const c = this._cam, light = !!STYLES[this._style()].day;
      for (const f of list) {
        const px = f.pts.map(at), len = f.pts.map((p, i) => (i ? Math.hypot(...p.map((v, k) => v - f.pts[i - 1][k])) : 0)), sum = len.reduce((a, b) => a + b, 0), k = clamp(ax.F / c.dist / 26, 0.5, this._floor.outside ? 1.7 : 1.35);
        const run = (col, lw) => { g.strokeStyle = col; g.lineWidth = lw; g.beginPath(); px.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]))); g.stroke(); };
        g.lineJoin = g.lineCap = "round"; if (!this._floor.outside && light) run("rgba(38,30,20,.42)", 5.2 * k); run(rgba(f.c, 0.22), 7 * k); run(rgba(f.c, light && !this._floor.outside ? 1 : 0.75), (this._floor.outside ? 1.8 : 2.4) * k);
        const speed = 1.2 + 3.2 * clamp(Math.log10(f.w) / 4, 0, 1), step = this._floor.outside ? 2.2 : 1.4;
        for (let q = (s * speed * (this._floor.outside ? 1 : 0.6)) % step; q < sum; q += step) { let r = q, i = 1; while (i < len.length - 1 && r > len[i]) r -= len[i++]; const e = len[i] ? r / len[i] : 0, p = at(f.pts[i].map((v, j) => f.pts[i - 1][j] + (v - f.pts[i - 1][j]) * e)); g.fillStyle = rgba(f.c, 0.55); g.beginPath(); g.arc(p[0], p[1], 4.4 * k, 0, 7); g.fill(); g.fillStyle = "#fff"; g.beginPath(); g.arc(p[0], p[1], 2 * k, 0, 7); g.fill(); }
      }
    },

    /* ---------- Einrichten in 3D: Möbel, Lampen und Leitungen ---------- */

    _editMode(kind) {
      const was = this._werk; this._werk = null; clearTimeout(this._editT);
      for (const [k, b] of Object.entries(this._tools ?? {})) b.setAttribute("aria-pressed", String(k === kind));
      if (was) { this._paintBox?.remove(); this._paintBox = null; }
      this._card.classList.toggle("malen", !!kind || !!this._brush);
      if (!kind) { if (was) this._fly(this._home()); return; }
      if (kind === "stuff" && this._floor.outside) { const t = this._floorTabs.find((q) => !q.f.outside); if (t) { t.b.click(); } }
      this._apart = false; this._spread = 0;
      const box = (this._paintBox = document.createElement("div")); box.className = "paint"; this._card.append(box); box.classList.toggle("seite", this._w > 860);
      this._werk = { kind }; this._editPanel(); this._fly(this._floor.outside ? { pitch: 0.45 } : {});
    },
    /** Etage im Entwurf, die gerade gezeigt wird. */
    _docFloor() { return this._editor.doc.floors.find((q) => q.id === this._floor.id); },
    _docItem(id = this._werk?.id) { const f = this._docFloor(); return f?.furniture.find((m) => m.id === id) ?? f?.placements.find((m) => m.id === id); },
    _tiltable(m) { return m.type === "led_strip" || m.type === "worktop"; },
    /** Unterkante eines Möbels oder einer Lampe über dem Boden. */
    _baseOf(m) {
      if (m.entity_id) return m.y ?? markHeight(this._hass, m.entity_id);
      if (m.mount_y != null) return m.mount_y;
      if (m.type === "lamp_table") return this._docFloor().furniture.filter((b) => !isLamp(b) && !(b.mount_y > 0.1) && Math.abs(b.x - m.x) < b.w / 2 + 0.05 && Math.abs(b.z - m.z) < Math.max(b.d, 0.3) / 2 + 0.05).reduce((q, b) => Math.max(q, b.h), 0);
      return { lamp_wall: 1.75, led_strip: 0.1, lamp_ceiling: 1.95 }[m.type] ?? 0;
    },
    _lift(m, v) { if (m.entity_id) m.y = cm(v); else m.mount_y = cm(v); },
    _sizeOf(m) { return m.entity_id ? [0.24, 0.24, 0.24] : isLamp(m) ? { led_strip: [m.w ?? 1, 0.06, 0.06], lamp_floor: [0.4, 1.6, 0.4], lamp_table: [0.28, 0.32, 0.28], lamp_wall: [0.18, 0.14, 0.16] }[m.type] ?? [0.44, 0.4, 0.44] : [m.w, m.h, m.d]; },
    /** Punkt am Möbel (Maße im Möbel) als Ort im Raum. */
    _onItem(m, x, y, z) { const r = ((m.rotation ?? 0) * Math.PI) / 180, t = ((m.neigung ?? 0) * Math.PI) / 180, X = x * Math.cos(t) - y * Math.sin(t), Y = x * Math.sin(t) + y * Math.cos(t); return [m.x + X * Math.cos(r) - z * Math.sin(r), this._baseOf(m) + Y, m.z + X * Math.sin(r) + z * Math.cos(r)]; },
    /** Alles unter dem Finger, das Vorderste zuerst; auch Verdecktes, damit man weiterblättern kann. */
    _under(p) {
      const ax = this._axes(), a = (p[0] - this._cam.ox) / ax.F, b = -(p[1] - this._cam.oy) / ax.F, d = [0, 1, 2].map((i) => ax.f[i] + ax.r[i] * a + ax.u[i] * b), hits = [];
      const seg = (q, r) => { const dx = r[0] - q[0], dy = r[1] - q[1], k = clamp(((p[0] - q[0]) * dx + (p[1] - q[1]) * dy) / (dx * dx + dy * dy || 1), 0, 1); return Math.hypot(p[0] - q[0] - dx * k, p[1] - q[1] - dy * k); }, put = (id, x, y, z, far) => hits.push({ id, t: Math.hypot(ax.at[0] - x, ax.at[1] - y, ax.at[2] - z) - 0.4, far });
      for (const m of this._docFloor()?.furniture ?? []) {
        if (m.show_if) continue;
        const [w, h, dd] = this._sizeOf(m);
        if (isLamp(m)) {
          const e = m.type === "led_strip" ? w / 2 : 0, q = this._onItem(m, -e, h / 2, 0), r = this._onItem(m, e, h / 2, 0), far = seg(this._pt(...q), this._pt(...r)); if (far < 20) put(m.id, m.x, this._baseOf(m), m.z, far); continue;
        }
        const r = ((m.rotation ?? 0) * Math.PI) / 180, t = ((m.neigung ?? 0) * Math.PI) / 180, back = (v) => { const x = v[0] * Math.cos(r) + v[2] * Math.sin(r), z = -v[0] * Math.sin(r) + v[2] * Math.cos(r); return [x * Math.cos(t) + v[1] * Math.sin(t), -x * Math.sin(t) + v[1] * Math.cos(t), z]; };
        const o = back([ax.at[0] - m.x, ax.at[1] - this._baseOf(m), ax.at[2] - m.z]), v = back(d), lo = [-w / 2, 0, -dd / 2], hi = [w / 2, h, dd / 2]; let t0 = 0, t1 = 1e9;
        for (let i = 0; i < 3; i++) { if (Math.abs(v[i]) < 1e-9) { if (o[i] < lo[i] || o[i] > hi[i]) t1 = -1; continue; } const q = (lo[i] - o[i]) / v[i], z = (hi[i] - o[i]) / v[i]; t0 = Math.max(t0, Math.min(q, z)); t1 = Math.min(t1, Math.max(q, z)); }
        if (t1 > t0) hits.push({ id: m.id, t: t0 * Math.hypot(...d), far: 0 });
      }
      // Geräte mit eigenem Symbol und solche, die Raumblick selbst gesetzt hat
      for (const q of this._deviceSpots()) { const s = this._pt(q.x, q.y + 0.12, q.z), far = Math.hypot(s[0] - p[0], s[1] - p[1]); if (far < 22) put(q.key, q.x, q.y, q.z, far); }
      for (const b of this._floor.boxes.filter((q) => q.auto)) { const co = Math.cos(b.rot), si = Math.sin(b.rot), q = [[-1, 0], [1, 0], [1, 1], [-1, 1]].map(([x, y]) => this._pt(b.x + (x * b.w * co) / 2, b.y + y * b.h, b.z + (x * b.w * si) / 2)); if (inside(p, q)) put(`tv/${b.schirm}`, b.x, b.y, b.z, 0); }
      // Lampen, die Raumblick selbst gesetzt hat
      for (const r of this._floor.rooms) for (const l of r.lamps ?? []) if (!l.spot && l.hit && Math.hypot(l.hit[0] - p[0], l.hit[1] - p[1]) < 20) put(`auto/${l.id}`, l.x, 1.9, l.z, 0);
      return hits.sort((x, y) => x.t - y.t);
    },
    /** Gerätesymbole der Etage mit Ort: platzierte aus dem Plan, dazu automatisch gesetzte Lautsprecher. */
    _deviceSpots() {
      const f = this._docFloor(); if (!f) return [];
      const own = f.placements.filter((q) => q.entity_id && this._hass.states[q.entity_id]).map((q) => ({ key: q.id, id: q.entity_id, x: q.x, z: q.z, y: this._baseOf(q) }));
      return [...own, ...(this._floor.autos ?? []).filter((q) => q.kind === "musik" && q.id).map((q) => ({ key: `laut/${q.id}`, id: q.id, x: q.x, z: q.z, y: 1.3 }))];
    },
    _editPick(id) {
      const E = this._werk, ed = this._editor;
      // Vorläufig Gesetztes wird beim Antippen zum festen Teil des Plans
      if (id?.startsWith("tv/")) { const b = this._floor.boxes.find((q) => q.auto && `tv/${q.schirm}` === id); if (!b) return; const m = { id: uid(), type: "tv", geraet: b.schirm, x: b.x, z: b.z, w: b.w, d: b.d, h: b.h, mount_y: b.y, rotation: ((Math.round((b.rot * 180) / Math.PI) % 360) + 360) % 360 }; this._docFloor().furniture.push(m); ed.done(); this._repaint(); id = m.id; }
      if (id?.startsWith("laut/")) { const q = this._deviceSpots().find((v) => v.key === id); if (!q) return; const m = { id: uid(), entity_id: q.id, x: cm(q.x), z: cm(q.z), y: 1.3 }; this._docFloor().placements.push(m); ed.done(); this._repaint(); id = m.id; }
      if (id?.startsWith("auto/")) { ed.at = Math.max(0, ed.doc.floors.findIndex((f) => f.id === this._floor.id)); const g = ed.ghosts().find((q) => q.id === id.slice(5)); if (!g) return; const m = ed.adopt(g); ed.sel = null; ed.done(); this._repaint(); id = m.id; }
      E.id = id; this._editPanel(); this._editView();
    },
    /** Schiebt das Bild so weit, dass das gewählte Stück neben oder über dem Bedienfeld frei liegt. */
    _editView() {
      this._frame(); const m = this._docItem(), box = this._paintBox; if (!m || !box) return;
      const [, h] = this._sizeOf(m), p = this._pt(...this._onItem(m, 0, h / 2, 0)), side = box.classList.contains("seite"), r = side ? this._w - 410 : this._w - 50, b = side ? this._h - 90 : box.offsetTop - 62, dx = p[0] > r ? r - p[0] : p[0] < 50 ? 50 - p[0] : 0, dy = p[1] > b ? (b + 100) / 2 - p[1] : p[1] < 100 ? 110 - p[1] : 0;
      if (!dx && !dy) return;
      const to = { ...this._cam, ox: this._cam.ox + dx, oy: this._cam.oy + dy };
      if (matchMedia("(prefers-reduced-motion:reduce)").matches) this._cam = to; else this._trip = { from: { ...this._cam }, to, at: performance.now(), ms: 350 };
      this._frame();
    },
    _editTap(p) {
      const E = this._werk;
      if (E.kind === "wire") {
        const near = this._wires().map((q) => { const l = this._wirePts(q).map((v) => this._pt(...v)); let d = 1e9; for (let i = 1; i < l.length; i++) { const [a, b] = [l[i - 1], l[i]], dx = b[0] - a[0], dy = b[1] - a[1], k = clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1), 0, 1); d = Math.min(d, Math.hypot(p[0] - a[0] - dx * k, p[1] - a[1] - dy * k)); } return { q, d }; }).filter((v) => v.d < 16).sort((a, b) => a.d - b.d);
        if (near[0]) { const i = near.findIndex((v) => v.q.key === E.key); E.key = near[(i + 1) % near.length].q.key; E.pt = null; this._editPanel(); this._fx(); } return;
      }
      const hits = this._under(p), again = E.last && Math.hypot(E.last[0] - p[0], E.last[1] - p[1]) < 14, i = hits.findIndex((h) => h.id === E.id);
      E.last = p; if (!hits.length) return this._editPick(null);
      E.hits = hits.map((h) => h.id); this._editPick(E.hits[again && i >= 0 ? (i + 1) % hits.length : 0]);
    },
    /** Griffe des gewählten Stücks auf dem Bildschirm. */
    _grips() {
      const E = this._werk;
      if (E.kind === "wire") {
        const e = this._floor.outside ? 0 : this._floor.elevation, top = (this._floor.height ?? 2.6) + 0.4, vis = (v) => this._floor.outside || (v[1] - e > -0.5 && v[1] - e < top), at = (v) => this._pt(v[0], v[1] - e, v[2]), out = [], hub = this._live?.hub;
        if (hub && vis(hub)) out.push({ kind: "hub", p: at(hub), y: hub[1] - e });
        const q = this._wires().find((w) => w.key === E.key && (this._floor.outside || w.floor === this._floor)); if (!q) return out;
        q.mid.forEach((v, i) => vis(v) && out.push({ kind: "pt", i, p: at(v), y: v[1] - e }));
        const all = [q.from, ...q.mid, q.to]; all.forEach((v, i) => { const n = all[i + 1]; if (!n || !vis(v) || !vis(n)) return; const m = v.map((c, k) => (c + n[k]) / 2), a = at(v), b = at(n); if (Math.hypot(a[0] - b[0], a[1] - b[1]) > 60) out.push({ kind: "neu", i, m, p: at(m), y: m[1] - e }); });
        return out;
      }
      const m = this._docItem(); if (!m) return [];
      const [w, h] = this._sizeOf(m), up = this._onItem(m, 0, h, 0), mid = this._pt(...up), out = [{ kind: "hoch", p: [mid[0], mid[1] - 34] }];
      if (!m.entity_id && m.type !== "lamp_ceiling" && m.type !== "lamp_table" && m.type !== "lamp_floor") { const a = this._onItem(m, w / 2 + 0.3, 0, 0); a[1] = this._baseOf(m); out.push({ kind: "dreh", p: this._pt(...a), y: a[1] }); }
      if (this._tiltable(m)) out.push({ kind: "neig", p: this._pt(...this._onItem(m, -w / 2 - 0.12, h / 2, 0)) });
      // Bei kleinen Stücken rücken die Griffe nach außen, damit das Stück selbst greifbar bleibt
      const c = this._pt(...this._onItem(m, 0, h / 2, 0)); for (const q of out) { const dx = q.p[0] - c[0], dy = q.p[1] - c[1], l = Math.hypot(dx, dy) || 1; if (l < 50) q.p = [c[0] + (dx / l) * 50, c[1] + (dy / l) * 50]; }
      return out;
    },
    _editDown(p) {
      const E = this._werk, g = this._grips().map((q) => ({ q, d: Math.hypot(q.p[0] - p[0], q.p[1] - p[1]) })).filter((v) => v.d < 21).sort((a, b) => a.d + (a.q.kind === "neu" ? 8 : 0) - b.d - (b.q.kind === "neu" ? 8 : 0))[0]?.q;
      if (E.kind === "wire") {
        if (!g) return false;
        const live = (this._editor.doc.live ??= {});
        if (g.kind === "hub") { live.zaehlerplatz = [...this._live.hub]; E.drag = { kind: "hub", y: g.y }; E.pt = null; return true; }
        const q = this._wires().find((w) => w.key === E.key), own = ((live.leitungen ??= {})[E.key] ??= q.mid.map((v) => v.map(mm))); let i = g.i;
        if (g.kind === "neu") own.splice(i, 0, g.m.map(mm));
        E.pt = i; E.drag = { kind: "pt", i, y: g.y, neu: g.kind === "neu" }; this._editPanel(); this._fx(); return true;
      }
      const m = this._docItem(), name = E.kind === "stuff" && !E.look && !g && this._floor.rooms.find((r) => r.box && Math.abs(p[0] - r.box.x) < r.box.w / 2 + 8 && p[1] > r.box.y - 7 && p[1] < r.box.y + r.box.h + 7);
      if (name && !(m && this._under(p).some((h) => h.id === m.id))) { const q = this._ground(...p, 0.05), c = this._ground(name.box.x, name.box.y + name.box.h / 2, 0.05); E.drag = { kind: "name", r: name, dx: c[0] - q[0], dz: c[1] - q[1], from: p, tap: true }; return true; }
      if (!m || (E.look && !m.entity_id)) return false;
      if (g) { E.drag = { kind: g.kind, p, y0: this._baseOf(m), n0: m.neigung ?? 0, per: Math.max(18, Math.abs(this._pt(m.x, this._baseOf(m) + 1, m.z)[1] - this._pt(m.x, this._baseOf(m), m.z)[1])), y: g.y }; return true; }
      const hit = this._under(p).find((h) => h.id === m.id); if (!hit) return false;
      const y = this._baseOf(m) + (isLamp(m) || m.entity_id ? 0 : Math.min(m.h, 1) / 2), q = this._ground(...p, y); E.drag = { kind: "zieh", y, dx: m.x - q[0], dz: m.z - q[1], from: p, tap: true }; return true;
    },
    _editMove(p) {
      const E = this._werk, D = E?.drag; if (!D) return;
      if (E.kind === "wire") {
        const live = this._editor.doc.live, [x, z] = this._ground(...p, D.y); if (Math.abs(x) > 500 || Math.abs(z) > 500) return;
        const v = D.kind === "hub" ? live.zaehlerplatz : live.leitungen[E.key][D.i], q = this._wires().find((w) => w.key === E.key), all = q ? [q.from, ...q.mid, q.to] : [], near = D.kind === "hub" ? [] : [all[D.i], all[D.i + 2]].filter(Boolean);
        v[0] = mm(near.find((n) => Math.abs(n[0] - x) < 0.14)?.[0] ?? Math.round(x * 20) / 20); v[2] = mm(near.find((n) => Math.abs(n[2] - z) < 0.14)?.[2] ?? Math.round(z * 20) / 20);
        if (D.kind === "hub") this._live.hub = [...v]; D.moved = true; return this._fx();
      }
      if (D.kind === "name") {
        if (D.tap && Math.hypot(p[0] - D.from[0], p[1] - D.from[1]) < 6) return; D.tap = false; const [x, z] = this._ground(...p, 0.05), r = this._docFloor().rooms.find((q) => q.id === D.r.id); if (!r || Math.abs(x) > 500 || Math.abs(z) > 500) return;
        r.schild = D.r.schild = [cm(x + D.dx), cm(z + D.dz)]; D.r.spotNow = 0; D.moved = true; return this._frame();
      }
      const m = this._docItem(); if (!m) return;
      if (D.kind === "zieh") { if (D.tap && Math.hypot(p[0] - D.from[0], p[1] - D.from[1]) < 6) return; D.tap = false; const [x, z] = this._ground(...p, D.y); if (Math.abs(x) > 500) return; m.x = cm(Math.round((x + D.dx) * 50) / 50); m.z = cm(Math.round((z + D.dz) * 50) / 50); }
      else if (D.kind === "hoch") this._lift(m, clamp(Math.round((D.y0 - (p[1] - D.p[1]) / D.per) * 50) / 50, 0, 6));
      else if (D.kind === "dreh") { const [x, z] = this._ground(...p, D.y); let a = (Math.atan2(z - m.z, x - m.x) * 180) / Math.PI; const s = Math.round(a / 45) * 45; a = Math.abs(a - s) < 4 ? s : Math.round(a); m.rotation = ((a % 360) + 360) % 360; }
      else if (D.kind === "neig") { const w = this._sizeOf(m)[0] / 2 + 0.12, dy = -(p[1] - D.p[1]) / D.per; this._setTilt(m, (Math.asin(clamp(Math.sin((D.n0 * Math.PI) / 180) - dy / w, -1, 1)) * 180) / Math.PI); }
      D.moved = true; this._editSync?.(); this._fx();
    },
    _setTilt(m, v) { v = Math.round(clamp(v, -90, 90)); if (Math.abs(v) < 2) v = 0; if (v) m.neigung = v; else delete m.neigung; },
    /** Nach dem Loslassen: merken und das Modell neu bauen. */
    _editEnd() {
      const E = this._werk; if (!E) return;
      // Nur angetippt, nicht gezogen: weiterblättern zum nächsten Stück darunter
      const ed = this._editor; clearTimeout(this._editT); ed.done(); this._repaint(); this._editPanel();
    },
    _editFx(g, at, ax) {
      const E = this._werk, dot = (p, icon, col = "#ffc871") => { g.beginPath(); g.arc(p[0], p[1], 15, 0, 7); g.fillStyle = "#101a24"; g.fill(); g.lineWidth = 2.5; g.strokeStyle = col; g.stroke(); g.fillStyle = "#fff"; g.font = "600 17px system-ui,sans-serif"; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(icon, p[0], p[1] + 0.5); };
      g.lineJoin = g.lineCap = "round";
      if (E.kind === "wire") {
        for (const q of this._wires()) { const px = this._wirePts(q).map(at); if (px.length < 2) continue; const sel = q.key === E.key, run = (col, lw) => { g.strokeStyle = col; g.lineWidth = lw; g.beginPath(); px.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]))); g.stroke(); }; g.globalAlpha = q.aus ? 0.3 : sel || !E.key ? 1 : 0.55; run("rgba(16,22,30,.6)", sel ? 7 : 4.5); run(rgba(q.c, 1), sel ? 4 : 2); }
        g.globalAlpha = 1;
        for (const q of this._grips()) if (q.kind === "hub") dot(q.p, "⚡"); else if (q.kind === "pt") { g.beginPath(); g.arc(q.p[0], q.p[1], q.i === E.pt ? 11 : 8, 0, 7); g.fillStyle = q.i === E.pt ? "#ffc871" : "#fff"; g.fill(); g.lineWidth = 2.5; g.strokeStyle = "#101a24"; g.stroke(); } else { g.beginPath(); g.arc(q.p[0], q.p[1], 9, 0, 7); g.fillStyle = "rgba(16,26,36,.85)"; g.fill(); g.fillStyle = "#fff"; g.font = "600 15px system-ui,sans-serif"; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText("+", q.p[0], q.p[1] + 0.5); }
        return;
      }
      if (!E.look) for (const q of this._deviceSpots()) { const s = at([q.x, q.y + 0.12, q.z]); if (q.key === E.id) continue; g.beginPath(); g.arc(s[0], s[1], 9, 0, 7); g.fillStyle = "#101a24"; g.fill(); g.lineWidth = 2; g.strokeStyle = "#8fd3ff"; g.stroke(); g.font = "600 11.5px Roboto,system-ui,sans-serif"; g.textAlign = "center"; g.textBaseline = "alphabetic"; const t = titleOf(this._hass.states[q.id]); g.lineWidth = 3; g.strokeStyle = "rgba(10,14,20,.8)"; g.strokeText(t, s[0], s[1] - 14); g.fillStyle = "#cfeaff"; g.fillText(t, s[0], s[1] - 14); }
      const m = this._docItem(); if (!m) return;
      const [w, h, d] = this._sizeOf(m), P = (x, y, z) => at(this._onItem(m, x, y, z)), lo = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => P((a * w) / 2, 0, (b * d) / 2)), hi = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => P((a * w) / 2, h, (b * d) / 2)), line = (l, shut) => { g.beginPath(); l.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]))); if (shut) g.closePath(); };
      // Beim Einfärben bleibt das Möbel frei sichtbar, nur seine Ecken sind markiert
      if (E.look) { g.lineWidth = 2; g.strokeStyle = "rgba(255,200,113,.8)"; lo.forEach((p, i) => { for (const l of [lo, hi]) { const a = l[i]; for (const b of [l[(i + 1) % 4], l[(i + 3) % 4], (l === lo ? hi : lo)[i]]) { const n = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, q = Math.min(9, n / 3) / n; line([a, [a[0] + (b[0] - a[0]) * q, a[1] + (b[1] - a[1]) * q]]); g.stroke(); } } }); return; }
      g.fillStyle = "rgba(255,200,113,.2)"; line(hi, true); g.fill(); line(lo, true); g.fill();
      for (const [col, lw] of [["rgba(16,22,30,.6)", 5], ["#ffc871", 2.4]]) { g.strokeStyle = col; g.lineWidth = lw; line(lo, true); g.stroke(); line(hi, true); g.stroke(); lo.forEach((p, i) => { line([p, hi[i]]); g.stroke(); }); }
      // Lot zum Boden, damit man die Höhe erkennt
      if (this._baseOf(m) > 0.15) { const a = at([m.x, this._baseOf(m), m.z]), b = at([m.x, 0, m.z]); g.setLineDash([4, 5]); g.strokeStyle = "rgba(16,22,30,.75)"; g.lineWidth = 2; line([a, b]); g.stroke(); g.setLineDash([]); }
      for (const q of this._grips()) dot(q.p, { hoch: "↕", dreh: "⟳", neig: "∠" }[q.kind]);
      void ax;
    },
    /** Farben und Material: Bereich wählen, dann Farbe und Oberfläche. */
    _lookPanel(m, box, hint) {
      const E = this._werk, ed = this._editor, el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; if (tag === "button") n.type = "button"; return n; };
      const model = m.modell && isOpen(ed.doc.modelle?.[m.modell]) ? ed.doc.modelle[m.modell] : null, zones = zonesOf(m, model); if (!zones.some(([k]) => k === E.zone)) E.zone = zones[0]?.[0];
      const now = () => m.flaechen?.[E.zone] ?? {}, usual = () => zones.find(([k]) => k === E.zone)?.[2], later = () => { clearTimeout(this._editT); this._editT = setTimeout(() => { ed.done(); this._repaint(); }, 160); };
      const put = (v) => { const z = { ...now(), ...v }; for (const k of Object.keys(z)) if (z[k] == null) delete z[k]; const all = { ...(m.flaechen ?? {}) }; if (Object.keys(z).length) all[E.zone] = z; else delete all[E.zone]; if (Object.keys(all).length) m.flaechen = all; else delete m.flaechen; later(); sync(); };
      const parts = el("div", "zeile"), colors = el("div", "farben"), mats = el("div", "zeile"), mix = el("div", "mixer"), foot = el("div", "zeile"), wheel = el("button", "eigen"), plain = el("button", "natur", "Original"), dots = [];
      hint.textContent = `${nameOf(m)}: ${zones.length > 1 ? "Bereich wählen, dann Farbe und Material." : "Farbe und Material wählen."}`;
      for (const [k, name, c] of zones) { const b = el("button"); if (c) { const d = el("i", "punkt"); d.style.background = c; b.append(d); } b.append(el("span", "", name)); b.dataset.k = k; b.onclick = () => { E.zone = k; sync(); }; parts.append(b); }
      wheel.append(this._icon("mdi:palette")); wheel.title = "Eigene Farbe mischen"; wheel.setAttribute("aria-label", wheel.title); wheel.onclick = () => { mix.hidden = !mix.hidden; sync(); };
      plain.onclick = () => put({ farbe: null }); colors.append(wheel, plain);
      const had = [...new Set(JSON.stringify(ed.doc.floors.flatMap((f) => f.furniture.map((q) => q.flaechen))).match(/#[0-9a-f]{6}/gi) ?? [])].filter((c) => !PAINTS.some(([q]) => q === c)).slice(-6);
      for (const [c, name] of [...had.map((c) => [c, `Eigene Farbe ${c}`]), ...PAINTS]) { const b = el("button"); b.dataset.c = c; b.style.background = c; b.title = name; b.setAttribute("aria-label", name); b.onclick = () => put({ farbe: c }); colors.append(b); }
      for (const [k, [name]] of Object.entries(STUFFS)) { if (m.type === "model" && k === "glas" && model?.v !== 3) continue; const b = el("button", "", name); b.dataset.k = k; b.onclick = () => put({ art: k === "glatt" && !model ? null : now().art === k ? null : k }); mats.append(b); }
      this._mixer(el, mix, () => now().farbe ?? STUFFS[now().art]?.[2] ?? "#a9784a", (c) => put({ farbe: c }));
      const back = el("button"), reset = el("button", "", "Alles zurücksetzen"), undo = el("button"); back.append(this._icon("mdi:cursor-move"), el("span", "", "Wieder bewegen")); back.onclick = () => { clearTimeout(this._editT); E.look = false; this._editEnd(); }; reset.onclick = () => { delete m.flaechen; delete m.farbe; later(); sync(); }; undo.append(this._icon("mdi:undo"), el("span", "", "Rückgängig")); undo.onclick = () => { clearTimeout(this._editT); if (ed.pos > (E.from ?? 0)) { ed.step(-1); this._repaint(); this._editPanel(); } }; foot.append(back, undo, reset);
      const sync = () => {
        const z = now(); for (const b of parts.children) b.setAttribute("aria-pressed", String(b.dataset.k === E.zone));
        plain.setAttribute("aria-pressed", String(!z.farbe)); for (const b of colors.querySelectorAll("[data-c]")) b.setAttribute("aria-pressed", String(b.dataset.c === z.farbe));
        wheel.setAttribute("aria-expanded", String(!mix.hidden)); for (const b of mats.children) b.setAttribute("aria-pressed", String(b.dataset.k === (z.art ?? (model ? "" : "glatt")))); this._mixSync?.(); void usual; void dots;
      };
      parts.hidden = zones.length < 2; this._editSync = sync; box.replaceChildren(hint, parts, colors, mix, mats, foot); sync();
    },
    _editPanel() {
      const box = this._paintBox, E = this._werk, ed = this._editor; if (!box || !E) return;
      const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; if (tag === "button") n.type = "button"; return n; }, row = () => el("div", "zeile"), btn = (icon, text, run, cls = "") => { const b = el("button", cls); if (icon) b.append(this._icon(icon)); b.append(el("span", "", text)); b.onclick = run; return b; };
      const hint = el("p"), out = [hint], rules = el("div", "regler"), syncs = [], keep = [...box.querySelectorAll(".zeile")].map((q) => q.scrollLeft);
      const rule = (name, min, max, step, read, write, unit, later) => { const l = el("label"), r = el("input"), o = el("output"); r.type = "range"; r.min = min; r.max = max; r.step = step; r.setAttribute("aria-label", name); r.oninput = () => { write(+r.value); this._editSync(); this._fx(); if (later) { clearTimeout(this._editT); this._editT = setTimeout(later, 140); } }; r.onchange = () => { clearTimeout(this._editT); this._editEnd(); }; l.append(el("span", "", name), r, o); rules.append(l); syncs.push(() => { r.value = read(); r.style.setProperty("--p", `${((read() - min) / (max - min)) * 100}%`); o.textContent = `${Math.round(read() * (unit === "cm" ? 100 : 1))} ${unit}`; }); };
      const undo = btn("mdi:undo", "Rückgängig", () => { if (ed.pos > (E.from ?? 0)) { ed.step(-1); this._repaint(); this._editPanel(); } }); E.from ??= ed.pos; undo.disabled = ed.pos <= E.from;
      this._editSync = () => syncs.forEach((f) => f());
      if (E.kind === "stuff") {
        const m = this._docItem(), r = row();
        if (!m) { hint.textContent = "Tippe auf ein Möbel, eine Lampe oder ein Gerät. Liegt etwas darunter, tippe auf „Nächstes dahinter“. Raumnamen mit gestricheltem Rand kannst du verschieben."; r.append(undo); out.push(r); }
        else {
          const dev = m.entity_id; hint.textContent = dev ? `${titleOf(this._hass.states[dev])}: ziehen zum Verschieben.` : `${m.type === "model" || !isLamp(m) ? nameOf(m) : `${this._hass.states[m.entity]?.attributes.friendly_name ?? ""} ${nameOf(m)}`.trim()}: ziehen zum Verschieben.`;
          if (!dev) rule("Drehen", 0, 359, 1, () => m.rotation ?? 0, (v) => (m.rotation = v), "°"); rule("Höhe", 0, 2.6, 0.01, () => this._baseOf(m), (v) => this._lift(m, v), "cm");
          if (this._tiltable(m)) { rule("Neigung", -90, 90, 1, () => m.neigung ?? 0, (v) => this._setTilt(m, v), "°"); rule("Länge", 0.2, 6, 0.05, () => m.w, (v) => (m.w = cm(v)), "cm"); }
          if (E.look && !dev && !(isLamp(m) && m.type !== "model")) return this._lookPanel(m, box, hint);
          const change = (f) => () => { f(); ed.done(); this._repaint(); this._editPanel(); };
          if (E.hits?.length > 1) r.append(btn("mdi:layers-triple-outline", "Nächstes dahinter", () => { const i = E.hits.indexOf(E.id); this._editPick(E.hits[(i + 1) % E.hits.length]); }));
          if (!dev && !isLamp(m)) r.append(btn("mdi:palette-swatch", "Farbe und Material", () => { E.look = true; this._editPanel(); this._editView(); }));
          r.append(btn("mdi:delete", "Löschen", () => { ed.at = ed.doc.floors.indexOf(this._docFloor()); ed.sel = { kind: dev ? "place" : "stuff", id: m.id }; ed.remove(); E.id = null; this._repaint(); this._editPanel(); }, "rot")); if (dev) r.append(undo); else r.append(btn("mdi:rotate-right", "90°", change(() => (m.rotation = ((m.rotation ?? 0) + 90) % 360))), btn("mdi:arrow-down", "Auf den Boden", change(() => { if (isLamp(m)) m.mount_y = 0; else delete m.mount_y; })), btn("mdi:content-copy", "Kopie", change(() => { const c = { ...copy(m), id: uid(), x: cm(m.x + 0.4), z: cm(m.z + 0.4) }; this._docFloor().furniture.push(c); E.id = c.id; })), undo);
          out.push(rules, r);
          if (isLamp(m)) { const k = row(); for (const [t, name] of Object.entries(LAMPS)) { const b = btn(null, name, change(() => { if (m.type === t) return; m.type = t; delete m.mount_y; delete m.neigung; if (t === "led_strip") Object.assign(m, { w: 2, d: 0.04, h: 0.05 }); else Object.assign(m, { w: 0.3, d: 0.3, h: 0.3 }); })); b.setAttribute("aria-pressed", String(m.type === t)); k.append(b); } out.push(k); }
        }
      } else {
        const all = this._wires().filter((q) => this._floor.outside || q.floor === this._floor), q = all.find((w) => w.key === E.key), names = row(), live = (ed.doc.live ??= {});
        hint.textContent = q ? "Ziehe die Punkte, auf + entsteht ein neuer. ⚡ ist der Zählerschrank." : "Wähle eine Leitung. ⚡ ist der Zählerschrank, auch er lässt sich ziehen.";
        for (const w of all) { const b = btn(null, w.name + (w.aus ? " (aus)" : ""), () => { E.key = w.key; E.pt = null; this._editPanel(); this._fx(); }); b.setAttribute("aria-pressed", String(w.key === E.key)); names.append(b); }
        out.push(names);
        const r = row(), v = q && E.pt != null ? live.leitungen?.[E.key]?.[E.pt] : null, e = this._floor.outside ? 0 : this._floor.elevation;
        if (v) { rule("Höhe", this._floor.outside ? -1 : 0, this._floor.outside ? 9 : 2.6, 0.01, () => v[1] - e, (n) => (v[1] = mm(n + e)), "cm"); out.push(rules); r.append(btn("mdi:delete", "Punkt löschen", () => { live.leitungen[E.key].splice(E.pt, 1); E.pt = null; this._editEnd(); }, "rot")); }
        if (q) { r.append(btn(q.aus ? "mdi:eye" : "mdi:eye-off", q.aus ? "Wieder zeigen" : "Ausblenden", () => { const l = new Set(live.leitungen_aus ?? []); q.aus ? l.delete(q.key) : l.add(q.key); if (l.size) live.leitungen_aus = [...l]; else delete live.leitungen_aus; this._editEnd(); })); if (q.eigen) r.append(btn("mdi:auto-fix", "Automatisch verlegen", () => { delete live.leitungen[q.key]; if (!Object.keys(live.leitungen).length) delete live.leitungen; E.pt = null; this._editEnd(); })); }
        r.append(undo); out.push(r);
        if (!all.length) hint.textContent = "Hier gibt es keine Leitung. Dafür braucht ein Gerät eine Leistungsmessung.";
      }
      box.replaceChildren(...out); [...box.querySelectorAll(".zeile")].forEach((n, i) => (n.scrollLeft = keep[i] ?? 0)); this._editSync();
    },

    /** Liegt das Haus zwischen der Kamera und diesem Punkt? */
    _behind(p) { if (this._spread > 0.3) return false; const b = this._floor.base, e = this._axes().at; for (let k = 0.02; k < 1; k += 0.02) { const q = p.map((v, i) => v + (e[i] - v) * k); if (q[1] > this._floor.top) return false; if (q[0] > b.x0 && q[0] < b.x1 && q[2] > b.z0 && q[2] < b.z1) { const k2 = b.x1 - b.x0 > b.z1 - b.z0 ? 2 : 0, [m, h] = k2 ? [(b.z0 + b.z1) / 2, (b.z1 - b.z0) / 2] : [(b.x0 + b.x1) / 2, (b.x1 - b.x0) / 2]; if (q[1] < b.y + (this._floor.top - b.y) * (1 - Math.abs(q[k2] - m) / h)) return true; } } return false; },

    /** Zeichnet Bewegtes auf eine eigene Ebene, ohne die 3D-Szene neu zu rechnen. */
    _fx(t = performance.now()) {
      const g = this._fxG; if (!g || !this._floor || !this._w) return;
      const still = matchMedia("(prefers-reduced-motion:reduce)").matches, { _w: w, _h: h } = this, ax = this._axes(), c = this._cam, at = (p) => this._project(ax, c, p[0], p[1], p[2]);
      g.setTransform(this._dpr, 0, 0, this._dpr, 0, 0); g.clearRect(0, 0, w, h);
      if (this._stroke) this._strokeFx(g, at);
      if (this._werk) this._editFx(g, at, ax);
      if (this._brush || this._werk) return;
      if (this._neo || (this._editor && !this._editor.showing) || !this._live) return;
      let moving = false; const s = still ? 0 : t / 1000;
      if (this._sunOn()) this._paintSun(g, ax, c);
      if (this._floor.outside) {
        const conf = this._liveConf();
        // Module schimmern nach ihrer Leistung
        const d = this._floor.data.dach, pw = this._power().pv, n = (d?.pv ?? []).reduce((q, v) => q + v.rows * v.cols - (v.skip?.length ?? 0), 0), ratio = n && pw > 20 ? clamp(pw / (n * 400), 0.06, 1) : 0;
        if (ratio && !(this._spread > 0.05)) { moving = true; for (const v of d.pv) { const f = roofFaces(this._floor.base, d).faces.find((x) => x.key === v.face && x.o); if (!f) continue; const mid = [0, 1, 2].map((i) => f.o[i] + f.e[i] * v.u), see = f.n.reduce((q, k, i) => q + k * (ax.at[i] - mid[i]), 0) > 0; if (!see) continue; const [mw, mh] = v.hoch === false ? [PV_H, PV_W] : [PV_W, PV_H], P = (a, b) => at([0, 1, 2].map((i) => f.o[i] + f.e[i] * a + f.s[i] * b + f.n[i] * 0.29)); for (let r = 0; r < v.rows; r++) for (let k = 0; k < v.cols; k++) { if (v.skip?.includes(`${r}:${k}`)) continue; const a = v.u + k * (mw + PV_GAP), b = v.v + r * (mh + PV_GAP), q = [P(a, b), P(a + mw, b), P(a + mw, b + mh), P(a, b + mh)], glow = 0.05 + 0.5 * (0.35 + 0.65 * ratio) * Math.max(0, Math.sin(s * 1.5 - k * 0.5 - r * 0.4)) ** 4; g.fillStyle = `rgba(255,236,170,${glow})`; g.beginPath(); q.forEach((z, i) => (i ? g.lineTo(z[0], z[1]) : g.moveTo(z[0], z[1]))); g.fill(); } } }
        const flows = this._spread > 0.05 ? [] : this._flows(); if (flows.length) { moving = true; this._flowFx(g, at, ax, s, flows); }
        const we = this._weather(), fall = this._show("wetter") && FALL[we.state];
        if (fall) {
          moving = true;
          const R = clamp(c.dist * 0.62, 16, 170), H = R * 1.1, N = Math.round((this._w < 620 ? 260 : 420) * fall[1]) + 60, to = mapper({ nord: this._floor.data.umgebung?.nord, x: 0, z: 0 }), a = ((we.from + 180) * Math.PI) / 180, dir = to([Math.sin(a), Math.cos(a)]), blow = clamp((we.wind ?? 5) / 40, 0.05, 1);
          let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647, light = STYLES[this._style()].day;
          for (let i = 0; i < N; i++) {
            const rx = rnd(), rz = rnd(), ry = rnd(), rk = rnd(), snow = fall[0] === "schnee" || (fall[0] === "beides" && rk > 0.5), v = snow ? H * (0.06 + rk * 0.05) : H * (0.75 + rk * 0.35), y = H - ((ry * H + s * v) % H), drift = ((H - y) / H) * R * blow * (snow ? 0.8 : 0.3), sway = snow ? Math.sin(s * (0.5 + rk) + i) * R * 0.012 : 0;
            const x = c.x + (rx * 2 - 1) * R + dir[0] * drift + sway, z = c.z + (rz * 2 - 1) * R + dir[1] * drift, p = at([x, y, z]);
            if (p[2] < 0.8 || p[0] < -20 || p[0] > w + 20 || p[1] < -20 || p[1] > h + 20) continue;
            if (snow) { const r = clamp((ax.F * R * 0.0016) / p[2] * (0.6 + rk), 0.8, 5); g.fillStyle = `rgba(255,255,255,${0.55 + rk * 0.4})`; g.beginPath(); g.arc(p[0], p[1], r, 0, 7); g.fill(); if (light) { g.strokeStyle = "rgba(120,140,165,.35)"; g.lineWidth = 0.6; g.stroke(); } }
            else { const e = at([x - dir[0] * blow * H * 0.012, y + H * 0.04, z - dir[1] * blow * H * 0.012]); g.strokeStyle = light ? `rgba(70,100,135,${0.28 + rk * 0.3})` : `rgba(168,200,235,${0.25 + rk * 0.35})`; g.lineWidth = 1; g.beginPath(); g.moveTo(p[0], p[1]); g.lineTo(e[0], e[1]); g.stroke(); }
          }
        }
      } else {
        const quiet = this._topic && this._topic !== "geraet", flows = quiet ? [] : this._flows().filter((q) => !this._room || q.key.startsWith("v/") && this._room.power?.has(q.key.slice(2)) || q.key === `r/${this._room.id ?? this._room.label}`);
        if (flows.length) { moving = true; this._flowFx(g, at, ax, s, flows); }
        // Schallwellen am Fernseher, im selben Takt wie bei den Lautsprechern: drei schnell, dann Pause
        for (const b of this._floor.schirme ?? []) {
          const a = this._hass.states[b.schirm]?.attributes; if (this._hass.states[b.schirm]?.state !== "playing" || a?.is_volume_muted || !this._show("symbole") || quiet || (this._room && !inside([b.x, b.z], this._room.pts))) continue;
          moving = true; const co = Math.cos(b.rot), si = Math.sin(b.rot), T = WELLE[0], col = STYLES[this._style()].day ? [40, 130, 205] : [143, 211, 255], front = [-si, co];
          for (let n = 0; n < 3; n++) {
            const k = (((s - n * WELLE[1]) % T) + T) % T / WELLE[2]; if (k > 1) continue; const e = 1 - (1 - k) ** 2, m = 0.04 + e * 0.5, W = b.w / 2 + m, H = b.h / 2 + m, r = Math.min(m + 0.05, H), z = 0.05 + e * 0.35, pts = [];
            for (const [cx, cy, w0] of [[1, 1, 0], [-1, 1, 1], [-1, -1, 2], [1, -1, 3]]) for (let i = 0; i <= 5; i++) { const w = (w0 + i / 5) * Math.PI / 2, x = cx * (W - r) + Math.cos(w) * r, y = cy * (H - r) + Math.sin(w) * r; pts.push(at([b.x + x * co + front[0] * z, Math.max(0.02, b.y + b.h / 2 + y), b.z + x * si + front[1] * z])); }
            g.strokeStyle = rgba(col, (1 - k) * 0.8); g.lineWidth = 2.4; g.lineJoin = "round"; g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]))); g.closePath(); g.stroke();
          }
        }
        // Weg der letzten Bewegungen: verbindet die Melder der Etage in der Reihenfolge, in der sie ausgelöst haben
        const now = Date.now(), hits = (this._floor.marks ?? []).filter((m) => ["motion", "occupancy", "presence"].includes(this._hass.states[m.id]?.attributes.device_class)).map((m) => ({ m, s: this._hass.states[m.id] })).filter(({ s: q }) => ok(q) && q.last_changed).map(({ m, s: q }) => ({ m, age: q.state === "on" ? 0 : (now - new Date(q.last_changed)) / 6e4 })).filter((q) => q.age < 10).sort((a, b) => b.age - a.age);
        for (let i = 1; i < hits.length; i++) { moving = true; const a = hits[i - 1], b = hits[i], p = at([a.m.x, 0.1, a.m.z]), q = at([b.m.x, 0.1, b.m.z]); g.strokeStyle = `rgba(255,200,113,${0.75 * (1 - a.age / 10)})`; g.lineWidth = 3; g.setLineDash([2, 9]); g.lineCap = "round"; g.lineDashOffset = -s * 14; g.beginPath(); g.moveTo(p[0], p[1]); g.lineTo(q[0], q[1]); g.stroke(); g.setLineDash([]); }
      }
      const L = this._live, car = L.platz, here = car && this._carHome() && L.auto && (this._floor.outside || car.floor === this._floor) && !(this._room && this._room !== car.r);
      if (here && !(this._floor.outside && (this._spread > 0.3 || this._behind([car.x, 0.5, car.z])))) {
        // Lichtband rund um das Auto in der Farbe des Ladestands, gefüllt bis zum Ladestand
        const v = parseFloat(this._hass.states[L.auto.soc]?.state), on = this._hass.states[L.auto.charging]?.state === "on" || this._hass.states[L.box?.charging]?.state === "on", y = this._floor.outside ? car.y + 0.06 : 0.06, co = Math.cos(car.rot), si = Math.sin(car.rot), ring = [];
        const X = 1.18, Z = 2.62; for (const [a, b, e, f] of [[-X, Z, X, Z], [X, Z, X, -Z], [X, -Z, -X, -Z], [-X, -Z, -X, Z]]) for (let k = 0; k < 12; k++) { const x = a + ((e - a) * k) / 12, z = b + ((f - b) * k) / 12; ring.push(at([car.x + x * co - z * si, y, car.z + x * si + z * co])); }
        const run = (n, style, lw) => { g.strokeStyle = style; g.lineWidth = lw; g.beginPath(); for (let i = 0; i <= n; i++) { const p = ring[i % ring.length]; i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]); } g.stroke(); }, col = hex(socColor(v)).map((q) => q * 255), k = clamp(ax.F / c.dist / 26, 0.5, 1.8);
        g.lineCap = "round"; run(ring.length, rgba(col, 0.18), 3 * k); if (Number.isFinite(v)) run(Math.round((v / 100) * ring.length), rgba(col, on ? 0.55 + 0.35 * Math.sin(s * 3) : 0.8), 3 * k);
        if (on) moving = true;
      }
      if (moving && !still) { clearTimeout(this._fxT); this._fxT = setTimeout(() => { if (this.isConnected && !document.hidden) this._fxR = requestAnimationFrame((q) => this._fx(q)); }, 40); }
    },
  });

  if (!customElements.get("raumblick-card")) {
    customElements.define("raumblick-card", RaumblickCard);
    (window.customCards ||= []).push({ type: "raumblick-card", name: "Raumblick", description: "3D-Grundriss: Raum antippen, hineinfliegen, Lampen in der Ecke schalten", preview: false });
    console.info(`Raumblick ${VERSION}`);
  }
})();
