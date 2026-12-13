// Blockyard Inventory: reports online players' inventories to the server
// console, where the Blockyard panel reads them. /scriptevent needs cheats, so
// instead this checks every 2 seconds and writes a line when something changes
// (and every 4 minutes regardless), plus a line when a player leaves.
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
