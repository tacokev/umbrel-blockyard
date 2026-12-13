// Blockyard add-on: reports to the server console, where the Blockyard panel
// reads it (/scriptevent needs cheats, so nothing is requested; it reports):
//  - BLOCKYARD_INV   a player's inventory, when it changes (and every 4 minutes)
//  - BLOCKYARD_LEFT  a player left
//  - BLOCKYARD_POS   everyone's position, when anyone moves (and every 10 seconds)
//  - BLOCKYARD_CHUNK the top block and height of each column in one chunk near a
//                    player, for the live map (one chunk per second)
import { system, world, EquipmentSlot } from "@minecraft/server";

function itemInfo(item, slot) {
  if (!item) return null;
  const out = { slot, id: item.typeId, count: item.amount };
  if (item.nameTag) out.name = item.nameTag;
  try {
    const ench = item.getComponent("minecraft:enchantable");
    if (ench) {
      const list = ench.getEnchantments().map(e => ({ id: e.type.id, level: e.level }));
      if (list.length) out.enchantments = list;
    }
  } catch (e) { /* not enchantable */ }
  try {
    const dur = item.getComponent("minecraft:durability");
    if (dur) { out.damage = dur.damage; out.maxDamage = dur.maxDurability; }
  } catch (e) { /* no durability */ }
  return out;
}

function snapshot(player) {
  const inventory = [];
  try {
    const container = player.getComponent("minecraft:inventory").container;
    for (let i = 0; i < container.size; i++) {
      const info = itemInfo(container.getItem(i), i);
      if (info) inventory.push(info);
    }
  } catch (e) { /* leave empty */ }

  const armor = {};
  try {
    const eq = player.getComponent("minecraft:equippable");
    const slots = { head: EquipmentSlot.Head, chest: EquipmentSlot.Chest, legs: EquipmentSlot.Legs, feet: EquipmentSlot.Feet, offhand: EquipmentSlot.Offhand };
    for (const key of Object.keys(slots)) {
      const info = itemInfo(eq.getEquipment(slots[key]), key);
      if (info) armor[key] = info;
    }
  } catch (e) { /* not available */ }

  const stats = {};
  try { const h = player.getComponent("minecraft:health"); stats.health = h.currentValue; stats.maxHealth = h.effectiveMax; } catch (e) { }
  try { stats.xpLevel = player.level; } catch (e) { }
  try { stats.dimension = player.dimension.id; } catch (e) { }
  try { stats.gamemode = String(player.getGameMode()).toLowerCase(); } catch (e) { }
  return { name: player.name, inventory, armor, stats };
}

const last = new Map(); // player name -> { key, time }

system.runInterval(() => {
  const now = Date.now();
  const online = new Set();
  for (const player of world.getPlayers()) {
    online.add(player.name);
    const snap = snapshot(player);
    const key = JSON.stringify(snap); // position is left out so walking doesn't count as a change
    const prev = last.get(player.name);
    if (!prev || prev.key !== key || now - prev.time > 240000) {
      try { const l = player.location; snap.stats.pos = [l.x, l.y, l.z].map(Math.floor); } catch (e) { }
      console.warn(`BLOCKYARD_INV ${JSON.stringify(snap)}`);
      last.set(player.name, { key, time: now });
    }
  }
  for (const name of [...last.keys()]) {
    if (!online.has(name)) {
      console.warn(`BLOCKYARD_LEFT ${JSON.stringify(name)}`);
      last.delete(name);
    }
  }
}, 40);

// ---------------------------------------------------------------- live map
let lastPos = "", lastPosTime = 0;
system.runInterval(() => {
  const now = Date.now();
  const pos = [];
  for (const p of world.getPlayers()) {
    try {
      const l = p.location;
      let yaw = 0;
      try { yaw = Math.round(p.getRotation().y); } catch (e) { }
      pos.push({ n: p.name, d: p.dimension.id.replace("minecraft:", ""), x: Math.floor(l.x), y: Math.floor(l.y), z: Math.floor(l.z), r: yaw });
    } catch (e) { }
  }
  const key = JSON.stringify(pos);
  if (key !== lastPos || now - lastPosTime > 10000) {
    console.warn(`BLOCKYARD_POS ${key}`);
    lastPos = key;
    lastPosTime = now;
  }
}, 20);

const RADIUS = 5;                 // chunks around each player
const RESCAN_MS = 10 * 60 * 1000; // refresh each chunk at most every 10 minutes
const scanned = new Map();
system.runInterval(() => {
  const now = Date.now();
  let best = null, bestDist = Infinity;
  for (const p of world.getPlayers()) {
    let dim, pcx, pcz;
    try { dim = p.dimension; pcx = Math.floor(p.location.x / 16); pcz = Math.floor(p.location.z / 16); } catch (e) { continue; }
    if (dim.id === "minecraft:nether") continue; // the roof hides everything from above
    for (let dx = -RADIUS; dx <= RADIUS; dx++) {
      for (let dz = -RADIUS; dz <= RADIUS; dz++) {
        const key = `${dim.id}:${pcx + dx}:${pcz + dz}`;
        const t = scanned.get(key);
        if (t && now - t < RESCAN_MS) continue;
        const dist = dx * dx + dz * dz;
        if (dist < bestDist) { bestDist = dist; best = { dim, cx: pcx + dx, cz: pcz + dz, key }; }
      }
    }
  }
  if (!best) return;
  scanned.set(best.key, now);
  const { dim, cx, cz } = best;
  let top = 320, bottom = -64;
  try { top = dim.heightRange.max - 1; bottom = dim.heightRange.min; } catch (e) { }
  const palette = [], index = new Map(), ids = [], heights = [];
  try {
    for (let z = 0; z < 16; z++) {
      for (let x = 0; x < 16; x++) {
        const hit = dim.getBlockFromRay(
          { x: cx * 16 + x + 0.5, y: top, z: cz * 16 + z + 0.5 },
          { x: 0, y: -1, z: 0 },
          { includeLiquidBlocks: true, includePassableBlocks: true, maxDistance: top - bottom }
        );
        const id = hit && hit.block ? hit.block.typeId.replace("minecraft:", "") : "air";
        if (!index.has(id)) { index.set(id, palette.length); palette.push(id); }
        ids.push(index.get(id));
        heights.push(hit && hit.block ? hit.block.location.y : bottom);
      }
    }
  } catch (e) {
    scanned.delete(best.key); // chunk not loaded yet; try again later
    return;
  }
  console.warn(`BLOCKYARD_CHUNK ${JSON.stringify({ d: dim.id.replace("minecraft:", ""), x: cx, z: cz, p: palette, i: ids, h: heights })}`);
}, 20);
