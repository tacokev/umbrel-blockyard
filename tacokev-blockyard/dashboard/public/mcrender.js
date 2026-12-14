// Blockyard's Minecraft-style renderer: item icons drawn from the game's own
// item and model definitions (downloaded from Mojang on the Umbrel, never
// bundled), the inventory screen, the pixel font and a 3D player.
(function () {
  'use strict';
  const MC = {};
  let BASE = 'api/mc/asset/';
  MC.setBase = b => { BASE = b; };

  // ------------------------------------------------------------ loading
  const jsonCache = new Map(), imgCache = new Map();
  const strip = s => String(s || '').replace(/^minecraft:/, '');
  function getJson(rel) {
    if (!jsonCache.has(rel)) jsonCache.set(rel, fetch(BASE + rel).then(r => (r.ok ? r.json() : null)).catch(() => null));
    return jsonCache.get(rel);
  }
  function loadImage(src) {
    return new Promise(res => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = src; });
  }
  function getImg(rel) {
    if (!imgCache.has(rel)) {
      // Armor trim textures aren't files: the game makes them by recolouring a
      // gray pattern with a material's palette. Item icons name them
      // trims/items/<piece>_trim_<material>; the worn armor layer uses
      // trims/entity/<layer>/<pattern>@<material> (our own naming).
      const it = /^textures\/trims\/items\/([a-z]+)_trim_([a-z_]+)\.png$/.exec(rel);
      const en = /^textures\/trims\/entity\/(humanoid(?:_leggings)?)\/([a-z_]+)@([a-z_]+)\.png$/.exec(rel);
      imgCache.set(rel, it ? paletted(`textures/trims/items/${it[1]}_trim.png`, it[2])
        : en ? paletted(`textures/trims/entity/${en[1]}/${en[2]}.png`, en[3]) : loadImage(BASE + rel));
    }
    return imgCache.get(rel);
  }
  async function paletted(baseRel, material) {
    const [base, key, pal] = await Promise.all([getImg(baseRel), getImg('textures/palettes/trim_base.png'), getImg(`textures/palettes/trim/${material}.png`)]);
    if (!base || !key || !pal) return null;
    const pixels = img => {
      const c = document.createElement('canvas');
      c.width = img.width; c.height = img.height;
      const x = c.getContext('2d');
      x.drawImage(img, 0, 0);
      return { c, x, d: x.getImageData(0, 0, c.width, c.height) };
    };
    const K = pixels(key).d.data, P = pixels(pal).d.data;
    const map = new Map();
    for (let o = 0; o < Math.min(K.length, P.length); o += 4) map.set((K[o] << 16) | (K[o + 1] << 8) | K[o + 2], [P[o], P[o + 1], P[o + 2]]);
    const B = pixels(base), D = B.d.data;
    for (let o = 0; o < D.length; o += 4) {
      if (!D[o + 3]) continue;
      const m = map.get((D[o] << 16) | (D[o + 1] << 8) | D[o + 2]);
      if (m) { D[o] = m[0]; D[o + 1] = m[1]; D[o + 2] = m[2]; }
    }
    B.x.putImageData(B.d, 0, 0);
    return B.c;
  }
  MC.image = getImg;
  const texRel = t => `textures/${strip(t)}.png`;

  // ------------------------------------------------------------ names
  let lang = null;
  MC.loadLang = async () => { lang = lang || (await getJson('lang/en_us.json')) || {}; return lang; };
  MC.itemName = id => {
    const k = strip(id);
    if (lang) for (const p of ['item', 'block']) { const v = lang[`${p}.minecraft.${k}`]; if (v) return v; }
    return k.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  };
  MC.enchantName = id => {
    const k = strip(id);
    return (lang && lang[`enchantment.minecraft.${k}`]) || k.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  };

  // ------------------------------------------------------------ models
  const modelCache = new Map();
  function loadModel(name) {
    name = strip(name);
    if (!modelCache.has(name)) modelCache.set(name, (async () => {
      if (name.startsWith('builtin/')) return { builtin: name, textures: {}, display: {}, generated: name === 'builtin/generated' };
      const j = await getJson(`models/${name}.json`);
      if (!j) return null;
      const parent = j.parent ? await loadModel(j.parent) : null;
      return {
        textures: Object.assign({}, parent && parent.textures, j.textures),
        elements: j.elements || (parent && parent.elements) || null,
        display: Object.assign({}, parent && parent.display, j.display),
        guiLight: j.gui_light || (parent && parent.guiLight) || 'side',
        generated: !j.elements && !!(parent && parent.generated),
      };
    })());
    return modelCache.get(name);
  }
  function resolveTex(textures, ref) {
    // Newer versions can write a texture as { sprite, force_translucent }.
    const plain = r => (r && typeof r === 'object' ? r.sprite : r);
    ref = plain(ref);
    for (let i = 0; i < 10 && ref && ref[0] === '#'; i++) ref = plain(textures[ref.slice(1)]);
    return ref && ref[0] !== '#' ? ref : null;
  }

  // ------------------------------------------------------------ tints
  let grassMap = null;
  async function loadGrassMap() {
    if (grassMap) return;
    const img = await getImg('textures/colormap/grass.png');
    if (!img) { grassMap = { get: () => [124, 189, 107] }; return; }
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    const x = c.getContext('2d'); x.drawImage(img, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data;
    grassMap = { get: (px, py) => { const i = (py * c.width + px) * 4; return [d[i], d[i + 1], d[i + 2]]; } };
  }
  function tintRGB(t) {
    if (!t) return null;
    const type = strip(t.type);
    if (type === 'grass') {
      const temp = Math.max(0, Math.min(1, t.temperature)), down = Math.max(0, Math.min(1, t.downfall)) * temp;
      return grassMap ? grassMap.get(Math.floor((1 - temp) * 255), Math.floor((1 - down) * 255)) : [124, 189, 107];
    }
    let v = type === 'constant' ? t.value : t.default;
    if (v == null) return null;
    if (Array.isArray(v)) return v.map(n => Math.round(n * 255));
    v >>>= 0;
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  }

  // ------------------------------------------------------------ item definitions
  // Walk an item's model tree the way the game would for an inventory slot.
  async function collect(node, parts, translate, info = {}) {
    if (!node) return;
    const t = strip(node.type);
    const tr = node.transformation && node.transformation.translation;
    const shift = tr ? [translate[0] + tr[0] * 16, translate[1] + tr[1] * 16, translate[2] + tr[2] * 16] : translate;
    if (t === 'model') {
      const m = await loadModel(node.model);
      if (m) parts.push({ model: m, tints: (node.tints || []).map(tintRGB), rawTints: node.tints || [], shift });
    } else if (t === 'composite') {
      for (const n of node.models || []) await collect(n, parts, shift, info);
    } else if (t === 'select') {
      let pick = null;
      const prop = strip(node.property);
      const want = prop === 'display_context' ? 'gui' : prop === 'trim_material' && info.trim ? strip(info.trim.material) : null;
      if (want) {
        const c = (node.cases || []).find(c => [].concat(c.when).map(strip).includes(want));
        if (c) pick = c.model;
      }
      // An untrimmed armor piece has no trim: use the plain model, not the first case.
      const first = prop === 'trim_material' ? null : node.cases && node.cases[0] && node.cases[0].model;
      await collect(pick || node.fallback || first, parts, shift, info);
    } else if (t === 'condition') {
      await collect(node.on_false, parts, shift, info);
    } else if (t === 'range_dispatch') {
      await collect(node.fallback || (node.entries && node.entries[0] && node.entries[0].model), parts, shift, info);
    } else if (t === 'special') {
      parts.push({ special: node.model, base: await loadModel(node.base), shift });
    }
  }

  // ------------------------------------------------------------ geometry
  const DEG = Math.PI / 180;
  const mul = (a, b) => a.map((r, i) => [0, 1, 2].map(j => r[0] * b[0][j] + r[1] * b[1][j] + r[2] * b[2][j]));
  const app = (m, v) => [m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2], m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2], m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2]];
  const rx = a => { const c = Math.cos(a), s = Math.sin(a); return [[1, 0, 0], [0, c, -s], [0, s, c]]; };
  const ry = a => { const c = Math.cos(a), s = Math.sin(a); return [[c, 0, s], [0, 1, 0], [-s, 0, c]]; };
  const rz = a => { const c = Math.cos(a), s = Math.sin(a); return [[c, -s, 0], [s, c, 0], [0, 0, 1]]; };
  const norm = v => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

  // The game's inventory lighting for 3D items: two lights, turned into view
  // space by the same fixed rotation the game uses (Lighting.setupFor3DItems).
  const LIGHT_M = mul(mul(mul(ry(1.0821041), rx(3.2375858)), ry(-0.3926991)), rx(2.3561945));
  const LIGHTS = [norm([0.2, 1, -0.7]), norm([-0.2, 1, 0.7])].map(l => norm(app(LIGHT_M, l)));
  function shade(n, light) {
    if (light === 'front') return 1;
    const v = 0.4 + 0.6 * (Math.max(0, dot(n, LIGHTS[0])) + Math.max(0, dot(n, LIGHTS[1])));
    return Math.min(1, v);
  }

  const NORMALS = { up: [0, 1, 0], down: [0, -1, 0], north: [0, 0, -1], south: [0, 0, 1], west: [-1, 0, 0], east: [1, 0, 0] };
  // Corners of each face as the game maps texture u/v onto them: top-left,
  // top-right, bottom-left.
  function faceCorners(dir, f, t) {
    const [x0, y0, z0] = f, [x1, y1, z1] = t;
    switch (dir) {
      case 'up': return [[x0, y1, z0], [x1, y1, z0], [x0, y1, z1]];
      case 'down': return [[x0, y0, z1], [x1, y0, z1], [x0, y0, z0]];
      case 'north': return [[x1, y1, z0], [x0, y1, z0], [x1, y0, z0]];
      case 'south': return [[x0, y1, z1], [x1, y1, z1], [x0, y0, z1]];
      case 'west': return [[x0, y1, z0], [x0, y1, z1], [x0, y0, z0]];
      case 'east': return [[x1, y1, z1], [x1, y1, z0], [x1, y0, z1]];
    }
  }
  function defaultUV(dir, f, t) {
    const [x0, y0, z0] = f, [x1, y1, z1] = t;
    switch (dir) {
      case 'down': return [x0, 16 - z1, x1, 16 - z0];
      case 'up': return [x0, z0, x1, z1];
      case 'north': return [16 - x1, 16 - y1, 16 - x0, 16 - y0];
      case 'south': return [x0, 16 - y1, x1, 16 - y0];
      case 'west': return [z0, 16 - y1, z1, 16 - y0];
      case 'east': return [16 - z1, 16 - y1, 16 - z0, 16 - y0];
    }
  }
  function rotateElement(e) {
    const r = e.rotation;
    if (!r || !r.angle) return null;
    const a = r.angle * DEG, o = r.origin || [8, 8, 8];
    const m = r.axis === 'x' ? rx(a) : r.axis === 'y' ? ry(a) : rz(a);
    return { m, o };
  }
  // Faces from block/item model elements.
  function modelFaces(part) {
    const out = [], m = part.model, sh = part.shift || [0, 0, 0];
    for (const e of m.elements || []) {
      const rot = rotateElement(e);
      for (const [dir, face] of Object.entries(e.faces || {})) {
        const tex = resolveTex(m.textures, face.texture);
        if (!tex) continue;
        let corners = faceCorners(dir, e.from, e.to), n = NORMALS[dir];
        if (rot) {
          corners = corners.map(c => { const v = app(rot.m, [c[0] - rot.o[0], c[1] - rot.o[1], c[2] - rot.o[2]]); return [v[0] + rot.o[0], v[1] + rot.o[1], v[2] + rot.o[2]]; });
          n = app(rot.m, n);
        }
        corners = corners.map(c => [c[0] + sh[0], c[1] + sh[1], c[2] + sh[2]]);
        out.push({
          corners, n, tex: texRel(tex), uv: face.uv || defaultUV(dir, e.from, e.to), rot: face.rotation || 0,
          tint: face.tintindex != null && face.tintindex >= 0 ? part.tints[face.tintindex] || null : null,
        });
      }
    }
    return out;
  }

  // Entity-style boxes (chests, heads, the player...): texture laid out the
  // standard way around (u, v), with the box's front facing south (+z).
  // Sizes are in texture pixels; uvs on these faces are in pixels too.
  function box(tex, from, to, u, v, w, h, d, opts = {}) {
    const R = { // pixel rects [u0, v0, u1, v1] for each face
      up: [u + d, v, u + d + w, v + d],
      down: [u + d + w, v + d, u + d + w + w, v],
      west: [u, v + d, u + d, v + d + h],
      south: [u + d, v + d, u + d + w, v + d + h],
      east: [u + d + w, v + d, u + d + w + d, v + d + h],
      north: [u + d + w + d, v + d, u + d + w + d + w, v + d + h],
    };
    if (opts.mirror) { // the game's mirrored parts: left and right swap, every face flips sideways
      [R.west, R.east] = [R.east, R.west];
      for (const k of Object.keys(R)) R[k] = [R[k][2], R[k][1], R[k][0], R[k][3]];
    }
    const g = opts.inflate || 0;
    const f = from.map(x => x - g), t = to.map(x => x + g);
    return Object.keys(R).map(dir => ({ corners: faceCorners(dir, f, t), n: NORMALS[dir], tex, uv: R[dir], px: true, rot: 0, tint: opts.tint || null }));
  }
  // The game draws chests, shulker boxes, banners and shields upside down and
  // back to front (entity space), then turns them over. Build the box where
  // it sits before that turn, then turn it, so every face gets its picture
  // the right way round. from/to are where the box ends up.
  function entBox(tex, f, t, u, v, w, h, d, opts) {
    const pf = [f[0], 16 - t[1], 16 - t[2]], pt = [t[0], 16 - f[1], 16 - f[2]];
    return box(tex, pf, pt, u, v, w, h, d, opts).map(fc => ({
      ...fc, corners: fc.corners.map(c => [c[0], 16 - c[1], 16 - c[2]]), n: [fc.n[0], -fc.n[1], -fc.n[2]],
    }));
  }
  const turnY = (faces, deg, o = [8, 8, 8]) => {
    const m = ry(deg * DEG);
    return faces.map(fc => ({ ...fc, corners: fc.corners.map(c => { const v = app(m, [c[0] - o[0], c[1] - o[1], c[2] - o[2]]); return [v[0] + o[0], v[1] + o[1], v[2] + o[2]]; }), n: app(m, fc.n) }));
  };

  // Items the game draws with entity models. Shapes follow the game's own
  // models, placed in block space (16 units per block, y up).
  const DYE = { white: 0xF9FFFE, orange: 0xF9801D, magenta: 0xC74EBD, light_blue: 0x3AB3DA, yellow: 0xFED83D, lime: 0x80C71F, pink: 0xF38BAA, gray: 0x474F52, light_gray: 0x9D9D97, cyan: 0x169C9C, purple: 0x8932B8, blue: 0x3C44AA, brown: 0x835432, green: 0x5E7C16, red: 0xB02E26, black: 0x1D1D21 };
  const rgbOf = n => [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  function specialFaces(sp, id) {
    const type = strip(sp.type);
    if (type === 'chest') {
      const tex = `textures/entity/chest/${strip(sp.texture || 'normal')}.png`;
      return [
        ...entBox(tex, [1, 0, 1], [15, 10, 15], 0, 19, 14, 10, 14),
        ...entBox(tex, [1, 9, 1], [15, 14, 15], 0, 0, 14, 5, 14),
        ...entBox(tex, [7, 7, 15], [9, 11, 16], 0, 0, 2, 4, 1),
      ];
    }
    if (type === 'shulker_box') {
      const tex = `textures/entity/shulker/${sp.texture ? strip(sp.texture) : 'shulker'}.png`;
      return [
        // Unlike chests, the shulker texture is laid out the right way up.
        ...box(tex, [0, 0, 0], [16, 8, 16], 0, 28, 16, 8, 16),
        ...box(tex, [0, 4, 0], [16, 16, 16], 0, 0, 16, 12, 16),
      ];
    }
    if (type === 'head' || type === 'player_head') {
      const kind = strip(sp.kind || (type === 'player_head' ? 'player' : 'skeleton'));
      const texes = { skeleton: 'skeleton/skeleton', wither_skeleton: 'skeleton/wither_skeleton', zombie: 'zombie/zombie', creeper: 'creeper/creeper', piglin: 'piglin/piglin', dragon: 'enderdragon/dragon', player: 'player/wide/steve' };
      const tex = `textures/entity/${texes[kind] || texes.skeleton}.png`;
      const faces = box(tex, [4, 0, 4], [12, 8, 12], 0, 0, 8, 8, 8);
      if (kind === 'player' || kind === 'zombie') faces.push(...box(tex, [4, 0, 4], [12, 8, 12], 32, 0, 8, 8, 8, { inflate: 0.25 }));
      return faces;
    }
    if (type === 'banner') {
      // The game draws banners at two thirds size: a 42-pixel pole with a
      // 20x40 flag hanging from a crossbar, flag dyed with the banner colour.
      const color = DYE[strip(sp.color)] != null ? rgbOf(DYE[strip(sp.color)]) : [255, 255, 255];
      const s3 = q => [8 + (q[0] - 8) * 2 / 3, q[1] * 2 / 3, 8 + (q[2] - 8) * 2 / 3];
      const scaled = faces => faces.map(fc => ({ ...fc, corners: fc.corners.map(s3) }));
      const wood = 'textures/entity/banner/banner_base.png', flag = 'textures/entity/banner/base.png';
      return scaled([
        ...entBox(wood, [7, 0, 9], [9, 42, 11], 44, 0, 2, 42, 2),
        ...entBox(wood, [-2, 40, 9], [18, 42, 11], 0, 42, 20, 2, 2),
        ...entBox(flag, [-2, 0, 11], [18, 40, 12], 0, 0, 20, 40, 1, { tint: color }),
      ]);
    }
    if (type === 'shield') {
      const tex = 'textures/entity/shield/shield_base_nopattern.png';
      return [...entBox(tex, [2, -3, 8], [14, 19, 9], 0, 0, 12, 22, 1), ...entBox(tex, [7, 5, 2], [9, 11, 8], 26, 0, 2, 6, 6)];
    }
    if (type === 'conduit') return box('textures/entity/conduit/base.png', [5, 5, 5], [11, 11, 11], 0, 0, 6, 6, 6);
    if (type === 'decorated_pot') {
      const tex = 'textures/entity/decorated_pot/decorated_pot_base.png';
      const side = 'textures/entity/decorated_pot/decorated_pot_side.png';
      const faces = [...box(tex, [1, 0, 1], [15, 1, 15], 0, 13, 14, 0, 14), ...box(tex, [5, 16, 5], [11, 17, 11], 0, 0, 6, 1, 6), ...box(tex, [4, 17, 4], [12, 20, 12], 0, 5, 8, 3, 8)];
      for (const dir of ['north', 'south', 'east', 'west']) {
        faces.push({ corners: faceCorners(dir, [1, 0, 1], [15, 16, 15]), n: NORMALS[dir], tex: side, uv: [1, 0, 15, 16], px: true, rot: 0, tint: null });
      }
      return faces;
    }
    return null;
  }
  // ------------------------------------------------------------ face drawing
  const faceCache = new Map();
  function prepFace(img, rel, uv, px, rot, tint, bright) {
    const key = `${rel}|${uv.join(',')}|${px ? 1 : 0}|${rot}|${tint ? tint.join(',') : ''}|${bright.toFixed(3)}`;
    if (faceCache.has(key)) return faceCache.get(key);
    // Animated block textures are a strip of frames; use the first.
    const animated = /^textures\/(block|item)\//.test(rel) && img.height > img.width;
    const texH = animated ? img.width : img.height;
    const su = px ? 1 : img.width / 16, sv = px ? 1 : texH / 16;
    let [u0, v0, u1, v1] = uv;
    const sx = Math.min(u0, u1) * su, sy = Math.min(v0, v1) * sv;
    const sw = Math.abs(u1 - u0) * su, sh = Math.abs(v1 - v0) * sv;
    if (sw < 0.01 || sh < 0.01) { faceCache.set(key, null); return null; }
    const W = Math.max(1, Math.round(sw)), H = Math.max(1, Math.round(sh));
    let c = document.createElement('canvas');
    c.width = W; c.height = H;
    let x = c.getContext('2d');
    x.imageSmoothingEnabled = false;
    x.save();
    x.translate(u1 < u0 ? W : 0, v1 < v0 ? H : 0);
    x.scale(u1 < u0 ? -1 : 1, v1 < v0 ? -1 : 1);
    x.drawImage(img, sx, sy, sw, sh, 0, 0, W, H);
    x.restore();
    if (tint || bright < 0.999) {
      const d = x.getImageData(0, 0, W, H), p = d.data;
      const r = (tint ? tint[0] / 255 : 1) * bright, g = (tint ? tint[1] / 255 : 1) * bright, b = (tint ? tint[2] / 255 : 1) * bright;
      for (let i = 0; i < p.length; i += 4) { p[i] *= r; p[i + 1] *= g; p[i + 2] *= b; }
      x.putImageData(d, 0, 0);
    }
    if (rot) { // rotate the picture clockwise on its face
      const turns = ((rot / 90) % 4 + 4) % 4;
      const r2 = document.createElement('canvas');
      r2.width = turns % 2 ? H : W; r2.height = turns % 2 ? W : H;
      const y = r2.getContext('2d');
      y.imageSmoothingEnabled = false;
      y.translate(r2.width / 2, r2.height / 2);
      y.rotate(turns * Math.PI / 2);
      y.drawImage(c, -W / 2, -H / 2);
      c = r2;
    }
    faceCache.set(key, c);
    return c;
  }

  // Draw 3D faces with the given gui display transform at size px.
  // view (optional): { center, unit (pixels per model unit), ox, oy }.
  async function draw3D(ctx, faces, display, light, px, view) {
    const g = display || {};
    const rot = g.rotation || [0, 0, 0], tr = g.translation || [0, 0, 0], sc = g.scale || [1, 1, 1];
    const M = mul(mul(rx(rot[0] * DEG), ry(rot[1] * DEG)), rz(rot[2] * DEG));
    const K = px / 16;
    const V = view || { center: [8, 8, 8], unit: K, ox: 8 * K, oy: 8 * K };
    const proj = c => {
      const v = app(M, [(c[0] - V.center[0]) * sc[0], (c[1] - V.center[1]) * sc[1], (c[2] - V.center[2]) * sc[2]]);
      return [V.ox + (v[0] + tr[0]) * V.unit, V.oy - (v[1] + tr[1]) * V.unit, v[2] + tr[2]];
    };
    const list = [];
    for (const fc of faces) {
      const n = app(M, fc.n);
      if (n[2] <= 1e-4) continue; // facing away
      const p = fc.corners.map(proj);
      const depth = (p[1][2] + p[2][2]) / 2;
      list.push({ fc, p, depth, bright: shade(norm(n), light) });
    }
    list.sort((a, b) => a.depth - b.depth);
    for (const { fc, p, bright } of list) {
      const img = await getImg(fc.tex);
      if (!img) continue;
      const c = prepFace(img, fc.tex, fc.uv, fc.px, fc.rot, fc.tint, bright);
      if (!c) continue;
      // Grow each face a hair so neighbouring faces don't show seams.
      const [a, b, d] = p;
      const cx = (b[0] + d[0]) / 2, cy = (b[1] + d[1]) / 2;
      const len = Math.min(Math.hypot(b[0] - a[0], b[1] - a[1]), Math.hypot(d[0] - a[0], d[1] - a[1])) || 1;
      const f = Math.min(0.08, 0.45 / len);
      const grow = q => [q[0] + (q[0] - cx) * f, q[1] + (q[1] - cy) * f];
      const A = grow(a), B = grow(b), D = grow(d);
      ctx.save();
      ctx.setTransform((B[0] - A[0]) / c.width, (B[1] - A[1]) / c.width, (D[0] - A[0]) / c.height, (D[1] - A[1]) / c.height, A[0], A[1]);
      ctx.drawImage(c, 0, 0);
      ctx.restore();
    }
  }

  // ------------------------------------------------------------ items
  const itemCache = new Map();
  // info: the item's data that changes its picture: { color } for dyed
  // leather, { trim: { material, pattern } } for trimmed armor.
  MC.renderItem = (id, px = 64, info = {}) => {
    const color = info.color != null ? info.color : null, trim = info.trim ? strip(info.trim.material) : '';
    const key = `${strip(id)}@${px}${color != null ? `#${color}` : ''}${trim ? `~${trim}` : ''}`;
    if (!itemCache.has(key)) itemCache.set(key, renderItemNow(strip(id), px, color, info));
    return itemCache.get(key);
  };
  async function itemParts(id, info) {
    await loadGrassMap();
    const def = await getJson(`items/${id}.json`);
    const parts = [];
    if (def) await collect(def.model, parts, [0, 0, 0], info || {});
    if (!parts.length) { // older or Bedrock-only ids: try a model by the same name
      for (const name of [`item/${id}`, `block/${id}`]) {
        const m = await loadModel(name);
        if (m && (m.generated || m.elements)) { parts.push({ model: m, tints: [], shift: [0, 0, 0] }); break; }
      }
    }
    return parts;
  }
  async function renderItemNow(id, px, color, info) {
    let parts = await itemParts(id, info);
    if (color != null) parts = parts.map(p => (p.rawTints ? { ...p, tints: p.rawTints.map(t => (strip(t.type) === 'dye' ? rgbOf(color) : tintRGB(t))) } : p));
    if (!parts.length) return null;
    const c = document.createElement('canvas');
    c.width = c.height = px;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    const faces = [];
    let display = null, light = 'side', drew = false;
    for (const part of parts) {
      if (part.special) {
        const f = specialFaces(part.special, id);
        if (f) {
          faces.push(...f);
          display = display || (part.base && part.base.display && part.base.display.gui);
          light = part.base ? part.base.guiLight : light;
        } else if (part.base) { // unknown special: use the base model's picture
          const t = resolveTex(part.base.textures, '#particle');
          if (t) { const img = await getImg(texRel(t)); if (img) { ctx.drawImage(img, 0, 0, img.width, Math.min(img.width, img.height), 0, 0, px, px); drew = true; } }
        }
      } else if (part.model.generated) {
        for (let i = 0; i < 8; i++) {
          const t = resolveTex(part.model.textures, `#layer${i}`);
          if (!t) break;
          const img = await getImg(texRel(t));
          if (!img) continue;
          const frame = prepFace(img, texRel(t), [0, 0, 16, 16], false, 0, part.tints[i] || null, 1);
          if (frame) { ctx.drawImage(frame, 0, 0, px, px); drew = true; }
        }
      } else if (part.model.elements) {
        faces.push(...modelFaces(part));
        display = display || part.model.display.gui;
        light = part.model.guiLight;
      }
    }
    if (faces.length) { await draw3D(ctx, faces, display, light, px); drew = true; }
    return drew ? c : null;
  }

  // ------------------------------------------------------------ font
  // The game's ASCII bitmap font: 16x16 grid of 8x8 glyphs, width measured
  // from each glyph's pixels like the game does.
  let font = null;
  async function loadFont() {
    if (font) return font;
    const img = await getImg('textures/font/ascii.png');
    if (!img) return (font = { ok: false });
    const cell = img.width / 16;
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    const x = c.getContext('2d'); x.drawImage(img, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data;
    const widths = [];
    for (let ch = 0; ch < 256; ch++) {
      const gx = (ch % 16) * cell, gy = Math.floor(ch / 16) * cell;
      let w = 0;
      for (let px = cell - 1; px >= 0 && !w; px--) for (let py = 0; py < cell; py++) if (d[((gy + py) * c.width + gx + px) * 4 + 3] > 0) { w = px + 1; break; }
      widths[ch] = ch === 32 ? 3 : w;
    }
    const tinted = new Map();
    const colored = col => {
      if (!tinted.has(col)) {
        const t = document.createElement('canvas'); t.width = img.width; t.height = img.height;
        const y = t.getContext('2d'); y.drawImage(img, 0, 0);
        y.globalCompositeOperation = 'source-in'; y.fillStyle = col; y.fillRect(0, 0, t.width, t.height);
        tinted.set(col, t);
      }
      return tinted.get(col);
    };
    return (font = { ok: true, img, cell, widths, colored });
  }
  MC.loadFont = loadFont;
  const glyphOf = ch => { const c = ch.charCodeAt(0); return c < 256 ? c : 63; };
  MC.textWidth = text => {
    if (!font || !font.ok) return text.length * 6;
    let w = 0;
    for (const ch of text) w += font.widths[glyphOf(ch)] + 1;
    return w;
  };
  // Draw text in GUI pixels (scaled by k), with the game's drop shadow.
  MC.drawText = (ctx, text, x, y, color, k, opts = {}) => {
    if (!font || !font.ok) return;
    const shadow = opts.shadow !== false;
    const pass = (col, dx) => {
      const src = font.colored(col);
      let cx = x;
      for (const ch of text) {
        const g = glyphOf(ch), w = font.widths[g];
        const sx = (g % 16) * font.cell, sy = Math.floor(g / 16) * font.cell;
        if (opts.italic) {
          for (let row = 0; row < 8; row++) {
            const skew = (7 - row) / 4 - 1; // the game leans glyphs about one pixel
            ctx.drawImage(src, sx, sy + row * font.cell / 8, font.cell, font.cell / 8, (cx + dx + skew) * k, (y + dx + row) * k, 8 * k, k);
          }
        } else ctx.drawImage(src, sx, sy, font.cell, font.cell, (cx + dx) * k, (y + dx) * k, 8 * k, 8 * k);
        if (opts.bold) ctx.drawImage(src, sx, sy, font.cell, font.cell, (cx + dx + 1) * k, (y + dx) * k, 8 * k, 8 * k);
        cx += w + 1 + (opts.bold ? 1 : 0);
      }
    };
    if (shadow) pass(shadowOf(color), 1);
    pass(color, 0);
  };
  function shadowOf(hex) {
    const n = parseInt(hex.slice(1), 16);
    const r = ((n >> 16) & 0xfc) >> 2, g = ((n >> 8) & 0xfc) >> 2, b = (n & 0xfc) >> 2;
    return `rgb(${r},${g},${b})`;
  }

  // ------------------------------------------------------------ durability
  // Durability for items whose saved data doesn't say (Java only stores damage).
  const TIERS = { wooden: 59, stone: 131, copper: 190, iron: 250, golden: 32, diamond: 1561, netherite: 2031 };
  const ARMOR = { leather: [55, 80, 75, 65], chainmail: [165, 240, 225, 195], iron: [165, 240, 225, 195], copper: [121, 176, 165, 143], golden: [77, 112, 105, 91], diamond: [363, 528, 495, 429], netherite: [407, 592, 555, 481], turtle: [275] };
  const OTHER = { bow: 384, crossbow: 465, trident: 250, shield: 336, elytra: 432, fishing_rod: 64, flint_and_steel: 64, shears: 238, carrot_on_a_stick: 25, warped_fungus_on_a_stick: 100, brush: 64, mace: 500, wolf_armor: 64 };
  MC.maxDurability = id => {
    const k = strip(id);
    if (OTHER[k]) return OTHER[k];
    let m = /^(wooden|stone|copper|iron|golden|diamond|netherite)_(sword|pickaxe|axe|shovel|hoe|spear)$/.exec(k);
    if (m) return TIERS[m[1]];
    m = /^(leather|chainmail|iron|copper|golden|diamond|netherite|turtle)_(helmet|chestplate|leggings|boots)$/.exec(k);
    if (m) return ARMOR[m[1]][['helmet', 'chestplate', 'leggings', 'boots'].indexOf(m[2])] || ARMOR[m[1]][0];
    return null;
  };

  // ------------------------------------------------------------ player
  // The player in the inventory's black box, built from their skin the way the
  // game's player model is (with the outer layers slightly larger).
  // Worn armor, drawn the way the game does: helmet, chestplate and boots one
  // pixel out from the body, leggings half a pixel out, with the textures
  // from entity/equipment. Leather is dyed (brown unless we know the colour).
  const ARMOR_MATERIAL = { leather: 'leather', chainmail: 'chainmail', iron: 'iron', golden: 'gold', diamond: 'diamond', netherite: 'netherite', copper: 'copper' };
  function armorMaterial(id) {
    const n = strip(id);
    if (n === 'turtle_helmet') return 'turtle_scute';
    const m = /^([a-z]+)_(helmet|chestplate|leggings|boots)$/.exec(n);
    return m ? ARMOR_MATERIAL[m[1]] || null : null;
  }
  // A box from one of the game's entity models (y down, front towards -z,
  // 1 unit = 1 pixel), posed on its pivot with the game's Z-Y-X rotation,
  // then placed on our player (feet at y=0, facing +z, body centred on x=8).
  function partBox(tex, from, size, u, v, opts, pose) {
    const f = [from[0], -(from[1] + size[1]), -(from[2] + size[2])], t = [from[0] + size[0], -from[1], -from[2]];
    const [xr, yr, zr] = (pose.rot || [0, 0, 0]).map(a => a * DEG);
    const M = mul(mul(rz(-zr), ry(-yr)), rx(xr));
    const p = pose.pivot || [0, 0, 0];
    const P = [8 + p[0], 24 - p[1], 10 - p[2]];
    return box(tex, f, t, u, v, size[0], size[1], size[2], opts).map(fc => ({
      ...fc, corners: fc.corners.map(c => { const q = app(M, c); return [q[0] + P[0], q[1] + P[1], q[2] + P[2]]; }), n: app(M, fc.n),
    }));
  }
  // The elytra's two wings hang from the shoulders, tilted out, two pixels
  // behind the back (the game's ElytraModel at rest).
  function elytraFaces() {
    const T = 'textures/entity/equipment/wings/elytra.png';
    return [
      ...partBox(T, [-10, 0, 0], [10, 20, 2], 22, 0, { inflate: 1 }, { pivot: [5, 0, 2], rot: [15, 0, -15] }),
      ...partBox(T, [0, 0, 0], [10, 20, 2], 22, 0, { inflate: 1, mirror: true }, { pivot: [-5, 0, 2], rot: [15, 0, 15] }),
    ];
  }
  async function armorFaces(armor) {
    const out = [];
    if (armor && armor.chest && strip(armor.chest.id) === 'elytra' && await getImg('textures/entity/equipment/wings/elytra.png')) out.push(...elytraFaces());
    const piece = async (slot, layerDir, build) => {
      const it = armor && armor[slot];
      const mat = it && armorMaterial(it.id);
      if (!mat) return;
      const rel = `textures/entity/equipment/${layerDir}/${mat}.png`;
      if (!(await getImg(rel))) return;
      const dyed = mat === 'leather' ? rgbOf(it.color != null ? it.color : 0xA06540) : null;
      out.push(...build(rel, dyed));
      if (mat === 'leather' && await getImg(`textures/entity/equipment/${layerDir}/leather_overlay.png`)) out.push(...build(`textures/entity/equipment/${layerDir}/leather_overlay.png`, null));
      // Armor trim: the pattern in the material's colours, a shade darker when
      // trim and armor are the same material, so it still shows.
      const tr = it.trim;
      if (tr && typeof tr.pattern === 'string' && typeof tr.material === 'string') {
        let tm = strip(tr.material);
        if (tm === mat && await getImg(`textures/palettes/trim/${tm}_darker.png`)) tm += '_darker';
        const rel = `textures/trims/entity/${layerDir}/${strip(tr.pattern)}@${tm}.png`;
        if (await getImg(rel)) out.push(...build(rel, null));
      }
    };
    const o = (inflate, tint, mirror) => ({ inflate, tint, mirror });
    await piece('head', 'humanoid', (T, c) => box(T, [4, 24, 6], [12, 32, 14], 0, 0, 8, 8, 8, o(1, c)));
    await piece('chest', 'humanoid', (T, c) => [
      ...box(T, [4, 12, 8], [12, 24, 12], 16, 16, 8, 12, 4, o(1, c)),
      ...box(T, [0, 12, 8], [4, 24, 12], 40, 16, 4, 12, 4, o(1, c)),
      ...box(T, [12, 12, 8], [16, 24, 12], 40, 16, 4, 12, 4, o(1, c, true)),
    ]);
    await piece('legs', 'humanoid_leggings', (T, c) => [
      ...box(T, [4, 12, 8], [12, 24, 12], 16, 16, 8, 12, 4, o(0.5, c)),
      ...box(T, [4, 0, 8], [8, 12, 12], 0, 16, 4, 12, 4, o(0.5, c)),
      ...box(T, [8, 0, 8], [12, 12, 12], 0, 16, 4, 12, 4, o(0.5, c, true)),
    ]);
    await piece('feet', 'humanoid', (T, c) => [
      ...box(T, [4, 0, 8], [8, 12, 12], 0, 16, 4, 12, 4, o(1, c)),
      ...box(T, [8, 0, 8], [12, 12, 12], 0, 16, 4, 12, 4, o(1, c, true)),
    ]);
    return out;
  }

  MC.renderPlayer = async (skinUrl, slim, w, h, k, armor) => {
    const rel = skinUrl ? null : 'textures/entity/player/wide/steve.png';
    let img = skinUrl ? await loadImage(skinUrl) : await getImg(rel);
    if (!img) img = await getImg('textures/entity/player/wide/steve.png');
    if (!img) return null;
    const key = skinUrl || rel;
    imgCache.set(`skin:${key}`, Promise.resolve(img));
    const T = `skin:${key}`;
    const legacy = img.height === 32;
    const aw = slim ? 3 : 4;
    // Feet at y=0, model faces south; all units are skin pixels.
    const parts = [
      box(T, [4, 24, 6], [12, 32, 14], 0, 0, 8, 8, 8),
      box(T, [4, 12, 8], [12, 24, 12], 16, 16, 8, 12, 4),
      box(T, [4 - aw, 12, 8], [4, 24, 12], 40, 16, aw, 12, 4),
      box(T, [12, 12, 8], [12 + aw, 24, 12], legacy ? 40 : 32, legacy ? 16 : 48, aw, 12, 4),
      box(T, [4, 0, 8], [8, 12, 12], 0, 16, 4, 12, 4),
      box(T, [8, 0, 8], [12, 12, 12], legacy ? 0 : 16, legacy ? 16 : 48, 4, 12, 4),
      box(T, [4, 24, 6], [12, 32, 14], 32, 0, 8, 8, 8, { inflate: 0.5 }),
    ];
    if (!legacy) parts.push(
      box(T, [4, 12, 8], [12, 24, 12], 16, 32, 8, 12, 4, { inflate: 0.25 }),
      box(T, [4 - aw, 12, 8], [4, 24, 12], 40, 32, aw, 12, 4, { inflate: 0.25 }),
      box(T, [12, 12, 8], [12 + aw, 24, 12], 48, 48, aw, 12, 4, { inflate: 0.25 }),
      box(T, [4, 0, 8], [8, 12, 12], 0, 32, 4, 12, 4, { inflate: 0.25 }),
      box(T, [8, 0, 8], [12, 12, 12], 0, 48, 4, 12, 4, { inflate: 0.25 }),
    );
    // Facing us (south), so the skin's right arm and leg are on our left.
    const faces = [...parts.flat(), ...await armorFaces(armor)];
    const c = document.createElement('canvas');
    c.width = w * k; c.height = h * k;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    const unit = k * (h - 12) / 32; // 32 skin pixels tall, filling the box like the game
    await draw3D(ctx, faces, { rotation: [6, -22, 0] }, 'side', 16, { center: [8, 16, 10], unit, ox: w * k / 2, oy: h * k / 2 });
    return c;
  };


  // ------------------------------------------------------------ inventory screen
  // The survival inventory, laid out exactly like the game's (176x166 GUI
  // pixels on gui/container/inventory.png), drawn at scale k.
  const ARMOR_SLOTS = [['head', 'helmet'], ['chest', 'chestplate'], ['legs', 'leggings'], ['feet', 'boots']];
  const iconKey = it => `${it.id}${it.color != null ? `#${it.color}` : ''}${it.trim ? `~${strip(it.trim.material)}` : ''}`;
  MC.inventoryLayout = () => {
    const slots = [];
    ARMOR_SLOTS.forEach(([key, empty], i) => slots.push({ key, x: 8, y: 8 + i * 18, empty }));
    slots.push({ key: 'offhand', x: 77, y: 62, empty: 'shield' });
    for (let r = 0; r < 3; r++) for (let c = 0; c < 9; c++) slots.push({ key: 9 + r * 9 + c, x: 8 + c * 18, y: 84 + r * 18 });
    for (let c = 0; c < 9; c++) slots.push({ key: c, x: 8 + c * 18, y: 142 });
    return { w: 176, h: 166, slots, player: { x: 26, y: 8, w: 49, h: 70 } };
  };
  MC.enderLayout = () => {
    const slots = [];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 9; c++) slots.push({ key: r * 9 + c, x: 8 + c * 18, y: 18 + r * 18 });
    return { w: 176, h: 78, slots };
  };
  // Preload everything a screen needs, so drawing is synchronous.
  MC.prepare = async (items, k) => {
    const gui = ['textures/gui/container/inventory.png', 'textures/gui/container/generic_54.png', 'textures/gui/sprites/container/slot/shield.png',
      ...ARMOR_SLOTS.map(a => `textures/gui/sprites/container/slot/${a[1]}.png`)];
    await Promise.all([loadFont(), MC.loadLang(), ...gui.map(async rel => syncImgs.set(rel, await getImg(rel))),
      getImg('textures/misc/enchanted_glint_item.png').then(i => { glintImg = i; })]);
    const icons = new Map();
    await Promise.all(items.filter(Boolean).map(async it => { const key = iconKey(it); if (!icons.has(key)) icons.set(key, await MC.renderItem(it.id, 16 * k, it).catch(() => null)); }));
    return icons;
  };
  // Draw one item in a slot at GUI position (x, y): icon, glint, durability
  // bar and count, the way the game does.
  MC.drawSlotItem = (ctx, it, icon, x, y, k, t) => {
    if (icon) {
      ctx.drawImage(icon, x * k, y * k, 16 * k, 16 * k);
      if (it.enchantments && it.enchantments.length && glintImg) drawGlint(ctx, icon, x, y, k, t);
    } else { // no picture for this item: a plain marker with its initials
      ctx.fillStyle = '#6b6b6b'; ctx.fillRect((x + 1) * k, (y + 1) * k, 14 * k, 14 * k);
      MC.drawText(ctx, strip(it.id).split('_').map(w => w[0] || '').join('').slice(0, 2).toUpperCase(), x + 2, y + 4, '#ffffff', k);
    }
    const max = it.maxDamage || MC.maxDurability(it.id);
    if (it.damage && max) {
      const f = Math.max(0, (max - it.damage) / max);
      const w = Math.round(13 - it.damage * 13 / max);
      ctx.fillStyle = '#000'; ctx.fillRect((x + 2) * k, (y + 13) * k, 13 * k, 2 * k);
      ctx.fillStyle = `hsl(${f * 120},100%,50%)`; ctx.fillRect((x + 2) * k, (y + 13) * k, Math.max(0, w) * k, k);
    }
    if (it.count > 1) {
      const s2 = String(it.count);
      MC.drawText(ctx, s2, x + 17 - MC.textWidth(s2), y + 9, '#ffffff', k);
    }
  };
  let glintImg = null;
  const glintCache = new Map();
  function drawGlint(ctx, icon, x, y, k, t) {
    // The game scrolls a purple shimmer texture across enchanted items.
    let g = glintCache.get(icon);
    if (!g) { g = document.createElement('canvas'); g.width = icon.width; g.height = icon.height; glintCache.set(icon, g); }
    const gx = g.getContext('2d');
    gx.clearRect(0, 0, g.width, g.height);
    gx.globalCompositeOperation = 'source-over';
    // A slow drift, like the game's: right and down, each on its own loop.
    const size = g.width * 8, tt = t || 0;
    const offX = (tt % 40000) / 40000 * size, offY = (tt % 25000) / 25000 * size;
    gx.save();
    gx.rotate(-10 * DEG);
    for (const dx of [-size, 0]) for (const dy of [-size, 0]) gx.drawImage(glintImg, dx + offX - size / 2, dy + offY - size / 2, size, size);
    gx.restore();
    gx.globalCompositeOperation = 'destination-in';
    gx.drawImage(icon, 0, 0);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.75;
    ctx.drawImage(g, x * k, y * k, 16 * k, 16 * k);
    ctx.restore();
  }
  MC.drawInventory = (ctx, inv, icons, playerCanvas, k, hover, t) => {
    const L = MC.inventoryLayout();
    const bg = imgSync('textures/gui/container/inventory.png');
    if (bg) ctx.drawImage(bg, 0, 0, L.w, L.h, 0, 0, L.w * k, L.h * k);
    MC.drawText(ctx, 'Crafting', 97, 8, '#404040', k, { shadow: false });
    if (playerCanvas) ctx.drawImage(playerCanvas, L.player.x * k, L.player.y * k);
    const bySlot = {};
    for (const it of inv.inventory || []) bySlot[it.slot] = it;
    for (const s of L.slots) {
      const it = typeof s.key === 'number' ? bySlot[s.key] : (inv.armor || {})[s.key];
      if (it) MC.drawSlotItem(ctx, it, icons.get(iconKey(it)), s.x, s.y, k, t);
      else if (s.empty) { const e = imgSync(`textures/gui/sprites/container/slot/${s.empty}.png`); if (e) ctx.drawImage(e, s.x * k, s.y * k, 16 * k, 16 * k); }
      if (hover != null && hover === s.key) { ctx.fillStyle = 'rgba(255,255,255,0.5)'; ctx.fillRect(s.x * k, s.y * k, 16 * k, 16 * k); }
    }
  };
  MC.drawEnder = (ctx, items, icons, k, hover, t) => {
    const L = MC.enderLayout();
    const bg = imgSync('textures/gui/container/generic_54.png');
    if (bg) { ctx.drawImage(bg, 0, 0, 176, 71, 0, 0, 176 * k, 71 * k); ctx.drawImage(bg, 0, 215, 176, 7, 0, 71 * k, 176 * k, 7 * k); }
    MC.drawText(ctx, MC.itemName('ender_chest'), 8, 6, '#404040', k, { shadow: false });
    const bySlot = {};
    for (const it of items || []) bySlot[it.slot] = it;
    for (const s of L.slots) {
      const it = bySlot[s.key];
      if (it) MC.drawSlotItem(ctx, it, icons.get(iconKey(it)), s.x, s.y, k, t);
      if (hover != null && hover === s.key) { ctx.fillStyle = 'rgba(255,255,255,0.5)'; ctx.fillRect(s.x * k, s.y * k, 16 * k, 16 * k); }
    }
  };
  const syncImgs = new Map();
  function imgSync(rel) {
    if (!syncImgs.has(rel)) { syncImgs.set(rel, null); getImg(rel).then(i => syncImgs.set(rel, i)); }
    return syncImgs.get(rel);
  }
  MC.imgSync = imgSync;

  // Tooltip lines like the game's: name (aqua when enchanted, italic when
  // renamed), enchantments in gray (curses in red), then durability and id.
  const TRIM_COLORS = { amethyst: '#9A5CC6', copper: '#B4684D', diamond: '#6EECD2', emerald: '#11A036', gold: '#DEB12D', iron: '#ECECEC', lapis: '#416E97', netherite: '#625859', quartz: '#E3D4C4', redstone: '#971607', resin: '#FC7812' };
  MC.tooltipLines = it => {
    const ench = (it.enchantments || []);
    const lines = [{ text: it.name || MC.itemName(it.id), color: ench.length ? '#55FFFF' : '#FFFFFF', italic: !!it.name }];
    if (it.trim && typeof it.trim.material === 'string' && typeof it.trim.pattern === 'string') {
      const tm = strip(it.trim.material), tp = strip(it.trim.pattern);
      const col = TRIM_COLORS[tm] || '#AAAAAA';
      const nm = (key, fb) => (lang && lang[key]) || fb.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
      lines.push({ text: (lang && lang['item.minecraft.smithing_template.upgrade']) || 'Upgrade:', color: '#AAAAAA' },
        { text: ` ${nm(`trim_pattern.minecraft.${tp}`, `${tp} Armor Trim`)}`, color: col },
        { text: ` ${nm(`trim_material.minecraft.${tm}`, `${tm} Material`)}`, color: col });
    }
    for (const e of ench) {
      const curse = /curse/.test(e.id);
      const lvl = e.level > 1 || !/^(minecraft:)?(mending|infinity|silk_touch|aqua_affinity|flame|multishot|channeling|binding_curse|vanishing_curse)$/.test(e.id)
        ? ` ${['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'][e.level] || e.level}` : '';
      lines.push({ text: MC.enchantName(e.id) + lvl, color: curse ? '#FF5555' : '#AAAAAA' });
    }
    const max = it.maxDamage || MC.maxDurability(it.id);
    if (max && it.damage) lines.push({ text: `Durability: ${max - it.damage} / ${max}`, color: '#FFFFFF' });
    lines.push({ text: `minecraft:${strip(it.id)}`, color: '#555555' });
    return lines;
  };
  // Draw a tooltip box on its own canvas (GUI pixels x scale k).
  MC.renderTooltip = (lines, k) => {
    const w = Math.max(...lines.map(l => MC.textWidth(l.text) + (l.italic ? 1 : 0))) + 7;
    const h = 8 + (lines.length - 1) * 10 + (lines.length > 1 ? 2 : 0) + 7;
    const c = document.createElement('canvas');
    c.width = (w + 2) * k; c.height = (h + 2) * k;
    const x = c.getContext('2d');
    x.imageSmoothingEnabled = false;
    const R = (px, py, pw, ph, col) => { x.fillStyle = col; x.fillRect(px * k, py * k, pw * k, ph * k); };
    const bg = 'rgba(16,0,16,0.94)';
    R(1, 0, w, 1, bg); R(1, h + 1, w, 1, bg); R(0, 1, 1, h, bg); R(w + 1, 1, 1, h, bg); R(1, 1, w, h, bg);
    const grad = x.createLinearGradient(0, k, 0, h * k);
    grad.addColorStop(0, 'rgba(80,0,255,0.31)'); grad.addColorStop(1, 'rgba(40,0,127,0.31)');
    x.fillStyle = grad;
    x.fillRect(k, k, w * k, k); x.fillRect(k, h * k, w * k, k); x.fillRect(k, k, k, h * k); x.fillRect(w * k, k, k, h * k);
    let y = 4;
    lines.forEach((l, i) => {
      MC.drawText(x, l.text, 4, y, l.color, k, { italic: l.italic });
      y += i === 0 && lines.length > 1 ? 12 : 10;
    });
    return c;
  };

  window.MC = MC;
})();
