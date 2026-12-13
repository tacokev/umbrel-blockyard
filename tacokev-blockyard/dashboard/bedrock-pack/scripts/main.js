// Blockyard Inventory: answers "/scriptevent blockyard:inv <requestId> <player name>"
// by writing the player's inventory as one JSON line to the server console,
// where the Blockyard panel reads it.
import { system, world, EquipmentSlot } from "@minecraft/server";

function itemInfo(item, slot) {
  if (!item) return null;
  const out = { slot, id: item.typeId, count: item.amount };
  if (item.nameTag) out.name = item.nameTag;
  try {
    const ench = item.getComponent("minecraft:enchantable");
    if (ench) out.enchantments = ench.getEnchantments().map(e => ({ id: e.type.id, level: e.level }));
  } catch (e) { /* not available in this API version */ }
  try {
    const dur = item.getComponent("minecraft:durability");
    if (dur) { out.damage = dur.damage; out.maxDamage = dur.maxDurability; }
  } catch (e) { /* not available */ }
  return out;
}

function report(requestId, data) {
  console.warn(`BLOCKYARD_INV ${requestId} ${JSON.stringify(data)}`);
}

system.afterEvents.scriptEventReceive.subscribe(event => {
  if (event.id !== "blockyard:inv") return;
  const [requestId, ...rest] = event.message.trim().split(/\s+/);
  const name = rest.join(" ").replace(/^"|"$/g, "").toLowerCase();
  const player = world.getPlayers().find(p => p.name.toLowerCase() === name);
  if (!player) return report(requestId, { error: "offline" });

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
    for (const [key, slot] of Object.entries(slots)) {
      const info = itemInfo(eq.getEquipment(slot), key);
      if (info) armor[key] = info;
    }
  } catch (e) { /* not available */ }

  const stats = {};
  try { const h = player.getComponent("minecraft:health"); stats.health = h.currentValue; stats.maxHealth = h.effectiveMax; } catch (e) { }
  try { stats.xpLevel = player.level; } catch (e) { }
  try { stats.dimension = player.dimension.id; } catch (e) { }
  try { const l = player.location; stats.pos = [l.x, l.y, l.z].map(Math.floor); } catch (e) { }
  try { stats.gamemode = String(player.getGameMode()).toLowerCase(); } catch (e) { }

  report(requestId, { name: player.name, inventory, armor, stats });
});
