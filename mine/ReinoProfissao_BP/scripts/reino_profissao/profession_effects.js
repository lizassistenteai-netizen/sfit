import { EquipmentSlot, ItemStack, system, world } from "@minecraft/server";
import { DEFAULT_PROFESSION_TIER_ID } from "./constants.js";
import { getPlayerProfession, getPlayerProfessionTier, sanitizePlayerSelections } from "./state.js";
import { professionTierValue } from "./profession_tier_values.js";

const CROP_GROWTH_INTERVAL_TICKS = 20;
const ANIMAL_GROWTH_INTERVAL_TICKS = 100;
const VILLAGER_SESSION_INTERVAL_TICKS = 10;
const CLEANUP_INTERVAL_TICKS = 200;

const SHEEP_SHEAR_COOLDOWN_MS = 30000;
const BREW_REFUND_CHECK_TTL_MS = 4000;
const BREEDING_HINT_TTL_MS = 12000;
const VILLAGER_SESSION_TTL_MS = 15000;
const VILLAGER_BLOCK_MESSAGE_COOLDOWN_MS = 1500;

const TRADE_COUNTER_OBJECTIVE_ID = "rp_trade_count";
const EXTRA_BABY_SKIP_TAG = "rp:extra_baby_generated";

const VILLAGER_TYPES = new Set(["minecraft:villager", "minecraft:villager_v2", "minecraft:wandering_trader"]);
const BREW_INGREDIENTS = new Set([
  "minecraft:blaze_powder",
  "minecraft:dragon_breath",
  "minecraft:fermented_spider_eye",
  "minecraft:ghast_tear",
  "minecraft:glistering_melon_slice",
  "minecraft:glowstone_dust",
  "minecraft:golden_carrot",
  "minecraft:gunpowder",
  "minecraft:magma_cream",
  "minecraft:nether_wart",
  "minecraft:phantom_membrane",
  "minecraft:pufferfish",
  "minecraft:rabbit_foot",
  "minecraft:redstone",
  "minecraft:spider_eye",
  "minecraft:sugar",
  "minecraft:turtle_shell",
]);

const ORE_BONUS = {
  coal: { blocks: new Set(["minecraft:coal_ore", "minecraft:deepslate_coal_ore"]), item: "minecraft:coal" },
  copper: { blocks: new Set(["minecraft:copper_ore", "minecraft:deepslate_copper_ore"]), item: "minecraft:raw_copper" },
  iron: { blocks: new Set(["minecraft:iron_ore", "minecraft:deepslate_iron_ore"]), item: "minecraft:raw_iron" },
  gold: { blocks: new Set(["minecraft:gold_ore", "minecraft:deepslate_gold_ore", "minecraft:nether_gold_ore"]), item: "minecraft:raw_gold" },
};

const SMELT_BONUS = {
  "minecraft:iron_ore": "minecraft:iron_ingot",
  "minecraft:deepslate_iron_ore": "minecraft:iron_ingot",
  "minecraft:gold_ore": "minecraft:gold_ingot",
  "minecraft:deepslate_gold_ore": "minecraft:gold_ingot",
  "minecraft:nether_gold_ore": "minecraft:gold_ingot",
  "minecraft:copper_ore": "minecraft:copper_ingot",
  "minecraft:deepslate_copper_ore": "minecraft:copper_ingot",
};

const CROP_CONFIG = {
  "minecraft:wheat": { itemId: "minecraft:wheat", stateName: "growth", maxState: 7 },
  "minecraft:carrots": { itemId: "minecraft:carrot", stateName: "growth", maxState: 7 },
  "minecraft:potatoes": { itemId: "minecraft:potato", stateName: "growth", maxState: 7 },
  "minecraft:beetroot": { itemId: "minecraft:beetroot", stateName: "growth", maxState: 3 },
  "minecraft:sweet_berry_bush": { itemId: "minecraft:sweet_berries", stateName: "age", maxState: 3 },
};

const MEAT_DROPS = {
  "minecraft:cow": "minecraft:beef",
  "minecraft:mooshroom": "minecraft:beef",
  "minecraft:pig": "minecraft:porkchop",
  "minecraft:chicken": "minecraft:chicken",
  "minecraft:sheep": "minecraft:mutton",
  "minecraft:rabbit": "minecraft:rabbit",
  "minecraft:goat": "minecraft:mutton",
  "minecraft:hoglin": "minecraft:porkchop",
};

const BREEDING_ITEMS = {
  "minecraft:cow": new Set(["minecraft:wheat"]),
  "minecraft:mooshroom": new Set(["minecraft:wheat"]),
  "minecraft:sheep": new Set(["minecraft:wheat"]),
  "minecraft:goat": new Set(["minecraft:wheat"]),
  "minecraft:pig": new Set(["minecraft:carrot", "minecraft:potato", "minecraft:beetroot"]),
  "minecraft:chicken": new Set(["minecraft:wheat_seeds", "minecraft:beetroot_seeds", "minecraft:pumpkin_seeds", "minecraft:melon_seeds"]),
  "minecraft:rabbit": new Set(["minecraft:carrot", "minecraft:dandelion", "minecraft:golden_carrot"]),
};

const LEGACY_EFFECTS = ["haste", "hunger", "mining_fatigue", "slowness", "speed"];

const logCounters = new Map();
const sheepCooldown = new Map();
const sheepTouch = new Map();
const villagerSessions = new Map();
const villagerCooldown = new Map();
const brewChecks = new Map();
const breedingHints = new Map();
const skipSpawn = new Map();

let tradeObjective;
let initialized = false;

function nowMs() { return Date.now(); }
function randomChance(chance) { return Math.random() < chance; }
function isPlayer(entity) { return entity?.typeId === "minecraft:player"; }
function isAxe(itemId) { return typeof itemId === "string" && itemId.endsWith("_axe"); }
function isFerreiroWeapon(itemId) { return typeof itemId === "string" && (itemId.endsWith("_sword") || itemId.endsWith("_axe") || itemId === "minecraft:trident" || itemId === "minecraft:mace"); }

function getProfessionContext(player) {
  sanitizePlayerSelections(player);
  const professionId = getPlayerProfession(player);
  if (!professionId) return undefined;
  return { professionId, tierId: getPlayerProfessionTier(player) ?? DEFAULT_PROFESSION_TIER_ID };
}

function getMainhandItem(player) {
  try {
    const eq = player.getComponent("minecraft:equippable");
    return eq?.getEquipment(EquipmentSlot.Mainhand) ?? eq?.getEquipment("Mainhand") ?? undefined;
  } catch {
    return undefined;
  }
}

function setMainhandItem(player, itemStack) {
  try {
    const eq = player.getComponent("minecraft:equippable");
    if (!eq) return false;
    eq.setEquipment(EquipmentSlot.Mainhand, itemStack);
    return true;
  } catch {
    try {
      const eq = player.getComponent("minecraft:equippable");
      if (!eq) return false;
      eq.setEquipment("Mainhand", itemStack);
      return true;
    } catch {
      return false;
    }
  }
}

function getPlayerById(playerId) {
  for (const player of world.getAllPlayers()) {
    if (player.id === playerId) return player;
  }
  return undefined;
}

function addItemToPlayerOrDrop(player, itemId, amount, location = player.location) {
  if (!amount || amount <= 0) return;
  let remaining = Math.floor(amount);
  while (remaining > 0) {
    const stackAmount = Math.min(64, remaining);
    remaining -= stackAmount;
    let stack;
    try { stack = new ItemStack(itemId, stackAmount); } catch { continue; }
    let leftover = stack;
    try {
      const inv = player.getComponent("minecraft:inventory")?.container;
      leftover = inv ? inv.addItem(stack) : stack;
    } catch {
      leftover = stack;
    }
    if (!leftover) continue;
    try {
      player.dimension.spawnItem(leftover, { x: (location?.x ?? player.location.x) + 0.5, y: (location?.y ?? player.location.y) + 0.5, z: (location?.z ?? player.location.z) + 0.5 });
    } catch {
      // Ignore.
    }
  }
}

function countInventoryItem(player, itemId) {
  try {
    const inv = player.getComponent("minecraft:inventory")?.container;
    if (!inv) return 0;
    let total = 0;
    for (let i = 0; i < inv.size; i += 1) {
      const stack = inv.getItem(i);
      if (stack?.typeId === itemId) total += stack.amount ?? 0;
    }
    return total;
  } catch {
    return 0;
  }
}

function tierValue(professionId, tierId, key) {
  return professionTierValue(professionId, tierId, key);
}

function getStateSafe(permutation, stateName) {
  try { return permutation?.getState(stateName); } catch { return undefined; }
}

function isSheepSheared(entity) {
  try {
    const sheared = entity.getComponent("minecraft:is_sheared");
    if (typeof sheared?.value === "boolean") return sheared.value;
  } catch {
    // Ignore.
  }
  try {
    return entity.hasTag("sheared");
  } catch {
    return false;
  }
}

function clearLegacyProfessionEffects(player) {
  if (!isPlayer(player)) return;
  for (const effectId of LEGACY_EFFECTS) {
    try { player.removeEffect(effectId); } catch { /* Ignore */ }
  }
}

function isLogBlock(typeId) {
  return typeof typeId === "string" && (typeId.endsWith("_log") || typeId.endsWith("_wood") || typeId.endsWith("_stem") || typeId.endsWith("_hyphae"));
}

function resolveSaplingFromLog(typeId) {
  if (!typeId) return undefined;
  if (typeId.includes("crimson_stem")) return "minecraft:crimson_fungus";
  if (typeId.includes("warped_stem")) return "minecraft:warped_fungus";
  const base = typeId.replace("minecraft:", "").replace("_log", "").replace("_wood", "").replace("_stem", "").replace("_hyphae", "");
  return base ? `minecraft:${base}_sapling` : undefined;
}

function handlePlayerBreakBlock(eventData) {
  const player = eventData.player;
  if (!isPlayer(player)) return;
  const ctx = getProfessionContext(player);
  if (!ctx) return;

  const typeId = eventData.brokenBlockPermutation?.type?.id ?? eventData.brokenBlockPermutation?.typeId ?? eventData.block?.typeId ?? "";
  const location = eventData.block?.location ?? player.location;

  if (ctx.professionId === "lenhador" && isLogBlock(typeId)) {
    if (ctx.tierId === "mestre") {
      addItemToPlayerOrDrop(player, typeId, tierValue("lenhador", ctx.tierId, "extraLogsPerLog") ?? 0, location);
      const saplingChance = tierValue("lenhador", ctx.tierId, "saplingChance") ?? 0;
      const saplingId = resolveSaplingFromLog(typeId);
      if (saplingId && saplingChance > 0 && randomChance(saplingChance)) addItemToPlayerOrDrop(player, saplingId, 1, location);
    } else {
      const step = tierValue("lenhador", ctx.tierId, "logCounterStep") ?? 0;
      const extra = tierValue("lenhador", ctx.tierId, "extraLogsOnStep") ?? 0;
      if (step > 0 && extra > 0) {
        const next = (logCounters.get(player.id) ?? 0) + 1;
        logCounters.set(player.id, next);
        if (next % step === 0) addItemToPlayerOrDrop(player, typeId, extra, location);
      }
    }
  }

  if (ctx.professionId === "minerador") {
    for (const [oreKey, conf] of Object.entries(ORE_BONUS)) {
      if (!conf.blocks.has(typeId)) continue;
      addItemToPlayerOrDrop(player, conf.item, tierValue("minerador", ctx.tierId, `${oreKey}Extra`) ?? 0, location);
      break;
    }
  }

  if (ctx.professionId === "lavrador") {
    const conf = CROP_CONFIG[typeId];
    if (conf) {
      const mature = (getStateSafe(eventData.brokenBlockPermutation, conf.stateName) ?? -1) >= conf.maxState;
      if (mature) {
        addItemToPlayerOrDrop(player, conf.itemId, tierValue("lavrador", ctx.tierId, "harvestExtra") ?? 0, location);
        const chance = tierValue("lavrador", ctx.tierId, "harvestExtraChance") ?? 0;
        if (chance > 0 && randomChance(chance)) addItemToPlayerOrDrop(player, conf.itemId, 1, location);
      }
    }
  }

  if (ctx.professionId === "alquimista" && typeId === "minecraft:nether_wart") {
    const mature = (getStateSafe(eventData.brokenBlockPermutation, "age") ?? -1) >= 3;
    if (mature) addItemToPlayerOrDrop(player, "minecraft:nether_wart", tierValue("alquimista", ctx.tierId, "netherWartExtra") ?? 0, location);
  }

  if (ctx.professionId === "ferreiro_armas") {
    const chance = tierValue("ferreiro_armas", ctx.tierId, "smeltingBonusChance") ?? 0;
    const ingot = SMELT_BONUS[typeId];
    if (ingot && chance > 0 && randomChance(chance)) addItemToPlayerOrDrop(player, ingot, 1, location);
  }
}

function normalizeCause(cause) { return `${cause ?? ""}`.toLowerCase(); }
function isProjectileCause(cause) { return cause.includes("projectile") || cause.includes("arrow") || cause.includes("trident"); }
function isMeleeCause(cause) { return cause.includes("entity_attack") || cause === ""; }
function isFallCause(cause) { return cause.includes("fall"); }

function resolveAttacker(damageSource) {
  const direct = damageSource?.damagingEntity;
  if (isPlayer(direct)) return direct;
  const owner = damageSource?.damagingProjectile?.owner;
  return isPlayer(owner) ? owner : undefined;
}

function handleEntityHurtBefore(eventData) {
  const cause = normalizeCause(eventData.damageSource?.cause);
  const hurt = eventData.hurtEntity;
  const attacker = resolveAttacker(eventData.damageSource);

  let outMult = 1;
  if (attacker) {
    const ctx = getProfessionContext(attacker);
    if (ctx?.professionId === "cacador" && isProjectileCause(cause)) outMult *= 1 + (tierValue("cacador", ctx.tierId, "bowDamage") ?? 0);
    if (ctx?.professionId === "alquimista" && isMeleeCause(cause)) outMult *= 1 - (tierValue("alquimista", ctx.tierId, "meleeDamagePenalty") ?? 0);
    if (ctx?.professionId === "lavrador") outMult *= 1 - (tierValue("lavrador", ctx.tierId, "outgoingDamagePenalty") ?? 0);
    if (ctx?.professionId === "ferreiro_armas" && ctx.tierId === "mestre" && isMeleeCause(cause) && isFerreiroWeapon(getMainhandItem(attacker)?.typeId ?? "")) outMult *= 1 + (tierValue("ferreiro_armas", ctx.tierId, "craftedWeaponDamageBonus") ?? 0);
  }

  let inMult = 1;
  if (isPlayer(hurt)) {
    const ctx = getProfessionContext(hurt);
    if (ctx?.professionId === "minerador" && ctx.tierId === "mestre" && isFallCause(cause)) inMult *= 1 - (tierValue("minerador", ctx.tierId, "fallDamageReduction") ?? 0);
  }

  eventData.damage = Math.max(0, (eventData.damage ?? 0) * outMult * inMult);
}

function handleWeaponDurabilityRefund(eventData) {
  const player = eventData.damagingEntity;
  if (!isPlayer(player)) return;
  const ctx = getProfessionContext(player);
  if (!ctx || ctx.professionId !== "ferreiro_armas") return;

  const chance = tierValue("ferreiro_armas", ctx.tierId, "durabilityRefundChance") ?? 0;
  if (chance <= 0 || !randomChance(chance)) return;

  const item = getMainhandItem(player);
  if (!item) return;
  try {
    const durability = item.getComponent("minecraft:durability");
    if (!durability || (durability.damage ?? 0) <= 0) return;
    durability.damage = Math.max(0, durability.damage - 1);
    setMainhandItem(player, item);
  } catch {
    // Ignore.
  }
}

function handleHunterKillDrops(eventData) {
  const killer = resolveAttacker(eventData.damageSource);
  if (!isPlayer(killer)) return;
  const ctx = getProfessionContext(killer);
  if (!ctx || ctx.professionId !== "cacador") return;

  const dead = eventData.deadEntity;
  const location = dead?.location ?? killer.location;

  const meat = MEAT_DROPS[dead?.typeId];
  if (meat) addItemToPlayerOrDrop(killer, meat, tierValue("cacador", ctx.tierId, "extraMeat") ?? 0, location);

  if (ctx.tierId === "profissional") {
    const chance = tierValue("cacador", ctx.tierId, "leatherChance") ?? 0;
    if (chance > 0 && randomChance(chance)) addItemToPlayerOrDrop(killer, "minecraft:leather", 1, location);
  }

  if (ctx.tierId === "mestre") {
    const chance = tierValue("cacador", ctx.tierId, "leatherOrFeatherChance") ?? 0;
    if (chance > 0 && randomChance(chance)) addItemToPlayerOrDrop(killer, dead?.typeId === "minecraft:chicken" ? "minecraft:feather" : "minecraft:leather", 1, location);
  }
}

function ensureTradeObjective() {
  if (tradeObjective) return tradeObjective;
  try {
    tradeObjective = world.scoreboard.getObjective(TRADE_COUNTER_OBJECTIVE_ID) ?? world.scoreboard.addObjective(TRADE_COUNTER_OBJECTIVE_ID, "RP Trades");
  } catch {
    tradeObjective = undefined;
  }
  return tradeObjective;
}

function incrementTradeCount(player) {
  const objective = ensureTradeObjective();
  if (!objective) return 0;
  try {
    const id = player.scoreboardIdentity;
    const current = objective.getScore(id) ?? 0;
    const next = current + 1;
    objective.setScore(id, next);
    return next;
  } catch {
    return 0;
  }
}

function handleVillagerBefore(eventData) {
  const player = eventData.player;
  const target = eventData.target;
  if (!isPlayer(player) || !VILLAGER_TYPES.has(target?.typeId ?? "")) return;

  const ctx = getProfessionContext(player);
  if (!ctx || ctx.professionId !== "rei") {
    const t = nowMs();
    const last = villagerCooldown.get(player.id) ?? 0;
    if (t - last >= VILLAGER_BLOCK_MESSAGE_COOLDOWN_MS) {
      player.sendMessage("§cSomente quem é Mercador do Reino pode negociar com villagers.");
      villagerCooldown.set(player.id, t);
    }
    try { eventData.cancel = true; } catch { /* Ignore */ }
    return;
  }

  villagerSessions.set(player.id, {
    expiresAt: nowMs() + VILLAGER_SESSION_TTL_MS,
    tierId: ctx.tierId,
    villagerLoc: { x: target.location?.x ?? 0, y: target.location?.y ?? 0, z: target.location?.z ?? 0 },
    dimId: player.dimension?.id,
    emeraldBefore: countInventoryItem(player, "minecraft:emerald"),
  });
}

function processVillagerSessions() {
  const t = nowMs();
  for (const [playerId, session] of villagerSessions.entries()) {
    const player = getPlayerById(playerId);
    if (!player || t > session.expiresAt || player.dimension?.id !== session.dimId) {
      villagerSessions.delete(playerId);
      continue;
    }

    const dx = (player.location?.x ?? 0) - session.villagerLoc.x;
    const dy = (player.location?.y ?? 0) - session.villagerLoc.y;
    const dz = (player.location?.z ?? 0) - session.villagerLoc.z;
    if (dx * dx + dy * dy + dz * dz > 100) continue;

    const emeraldNow = countInventoryItem(player, "minecraft:emerald");
    if (emeraldNow >= session.emeraldBefore) continue;

    const cashback = tierValue("rei", session.tierId, "villagerCashbackChance") ?? 0;
    if (cashback > 0 && randomChance(cashback)) addItemToPlayerOrDrop(player, "minecraft:emerald", 1, player.location);

    const milestone = tierValue("rei", session.tierId, "villagerEmeraldEveryTrades") ?? 0;
    const trades = incrementTradeCount(player);
    if (milestone > 0 && trades > 0 && trades % milestone === 0) addItemToPlayerOrDrop(player, "minecraft:emerald", 1, player.location);

    villagerSessions.delete(playerId);
  }
}

function handleBrewUseOn(eventData) {
  const player = eventData.source;
  if (!isPlayer(player) || eventData.block?.typeId !== "minecraft:brewing_stand") return;
  const ctx = getProfessionContext(player);
  if (!ctx || ctx.professionId !== "alquimista") return;

  const itemId = eventData.itemStack?.typeId;
  if (!BREW_INGREDIENTS.has(itemId)) return;

  const chance = tierValue("alquimista", ctx.tierId, "brewIngredientRefundChance") ?? 0;
  if (chance <= 0) return;

  brewChecks.set(player.id, {
    itemId,
    beforeCount: countInventoryItem(player, itemId),
    chance,
    expiresAt: nowMs() + BREW_REFUND_CHECK_TTL_MS,
  });

  system.runTimeout(() => {
    const check = brewChecks.get(player.id);
    brewChecks.delete(player.id);
    if (!check || nowMs() > check.expiresAt) return;
    const after = countInventoryItem(player, check.itemId);
    if (after >= check.beforeCount || !randomChance(check.chance)) return;
    addItemToPlayerOrDrop(player, check.itemId, 1, player.location);
  }, 4);
}

function handlePlayerInteractBefore(eventData) {
  const player = eventData.player;
  const target = eventData.target;
  if (!isPlayer(player) || !target) return;

  if (VILLAGER_TYPES.has(target.typeId)) {
    handleVillagerBefore(eventData);
    return;
  }

  const t = nowMs();

  if (target.typeId === "minecraft:sheep") {
    sheepTouch.set(player.id, { sheepId: target.id, beforeSheared: isSheepSheared(target), touchedAt: t });
  }

  const ctx = getProfessionContext(player);
  const itemId = eventData.itemStack?.typeId ?? getMainhandItem(player)?.typeId;
  if (ctx?.professionId === "criador" && ctx.tierId === "mestre" && itemId) {
    const allowed = BREEDING_ITEMS[target.typeId];
    if (allowed?.has(itemId)) {
      const chance = tierValue("criador", ctx.tierId, "extraBabyChance") ?? 0;
      if (chance > 0) {
        const list = breedingHints.get(target.typeId) ?? [];
        list.push({ playerId: player.id, chance, expiresAt: t + BREEDING_HINT_TTL_MS, location: { x: target.location?.x ?? 0, y: target.location?.y ?? 0, z: target.location?.z ?? 0 } });
        breedingHints.set(target.typeId, list);
      }
    }
  }
}

function handlePlayerInteractAfter(eventData) {
  const player = eventData.player;
  const target = eventData.target;
  if (!isPlayer(player) || target?.typeId !== "minecraft:sheep") return;

  const rec = sheepTouch.get(player.id);
  sheepTouch.delete(player.id);
  if (!rec || rec.sheepId !== target.id) return;
  if (nowMs() - rec.touchedAt > 1500) return;

  const isSheared = isSheepSheared(target);
  if (rec.beforeSheared || !isSheared) return;

  const cooldown = sheepCooldown.get(target.id) ?? 0;
  if (nowMs() < cooldown) return;

  const ctx = getProfessionContext(player);
  if (!ctx || ctx.professionId !== "criador") return;

  const extra = tierValue("criador", ctx.tierId, "extraWool") ?? 0;
  if (extra <= 0) return;

  addItemToPlayerOrDrop(player, "minecraft:white_wool", extra, target.location ?? player.location);
  sheepCooldown.set(target.id, nowMs() + SHEEP_SHEAR_COOLDOWN_MS);
}

function handleEntitySpawn(eventData) {
  const entity = eventData.entity;
  if (!entity) return;

  try {
    if (entity.hasTag(EXTRA_BABY_SKIP_TAG)) {
      entity.removeTag(EXTRA_BABY_SKIP_TAG);
      return;
    }
  } catch {
    // Ignore.
  }

  const skip = skipSpawn.get(entity.typeId) ?? 0;
  if (skip > 0) {
    skipSpawn.set(entity.typeId, skip - 1);
    return;
  }

  const hints = breedingHints.get(entity.typeId) ?? [];
  if (hints.length === 0) return;

  const t = nowMs();
  const valid = hints.filter((h) => t <= h.expiresAt);
  breedingHints.set(entity.typeId, valid);
  if (valid.length === 0) return;

  const hint = valid.shift();
  breedingHints.set(entity.typeId, valid);
  if (!hint || !randomChance(hint.chance)) return;

  try {
    skipSpawn.set(entity.typeId, (skipSpawn.get(entity.typeId) ?? 0) + 1);
    const extra = entity.dimension.spawnEntity(entity.typeId, entity.location);
    extra.addTag(EXTRA_BABY_SKIP_TAG);
  } catch {
    // Ignore.
  }
}

function runCropGrowthTick() {
  for (const player of world.getAllPlayers()) {
    const ctx = getProfessionContext(player);
    if (!ctx || ctx.professionId !== "lavrador") continue;
    const chance = tierValue("lavrador", ctx.tierId, "cropGrowthChance") ?? 0;
    if (chance <= 0) continue;

    for (let i = 0; i < 6; i += 1) {
      const x = Math.floor(player.location.x) + (Math.floor(Math.random() * 11) - 5);
      const y = Math.floor(player.location.y) + (Math.floor(Math.random() * 3) - 1);
      const z = Math.floor(player.location.z) + (Math.floor(Math.random() * 11) - 5);
      let block;
      try { block = player.dimension.getBlock({ x, y, z }); } catch { block = undefined; }
      const conf = CROP_CONFIG[block?.typeId ?? ""];
      if (!conf || !randomChance(chance)) continue;
      const growth = getStateSafe(block.permutation, conf.stateName);
      if (typeof growth !== "number" || growth >= conf.maxState) continue;
      try { block.setPermutation(block.permutation.withState(conf.stateName, growth + 1)); } catch { /* Ignore */ }
    }
  }
}

function runAnimalGrowthTick() {
  for (const player of world.getAllPlayers()) {
    const ctx = getProfessionContext(player);
    if (!ctx || ctx.professionId !== "criador") continue;
    const chance = tierValue("criador", ctx.tierId, "animalGrowthChance") ?? 0;
    if (chance <= 0) continue;

    let entities = [];
    try {
      entities = player.dimension.getEntities({ location: player.location, maxDistance: 10, excludeTypes: ["minecraft:player"] });
    } catch {
      entities = [];
    }

    for (const entity of entities) {
      if (!BREEDING_ITEMS[entity.typeId] || !randomChance(chance)) continue;
      try {
        const ageable = entity.getComponent("minecraft:ageable");
        if (typeof ageable?.growUp === "function") ageable.growUp(0.25);
      } catch {
        // Ignore.
      }
    }
  }
}

function runCleanupTick() {
  const t = nowMs();
  for (const [playerId, s] of villagerSessions.entries()) if (t > s.expiresAt) villagerSessions.delete(playerId);
  for (const [playerId, c] of brewChecks.entries()) if (t > c.expiresAt) brewChecks.delete(playerId);
  for (const [typeId, hints] of breedingHints.entries()) breedingHints.set(typeId, hints.filter((h) => t <= h.expiresAt));
  for (const [entityId, cooldown] of sheepCooldown.entries()) if (t > cooldown) sheepCooldown.delete(entityId);
  for (const [typeId, count] of skipSpawn.entries()) if (count <= 0) skipSpawn.delete(typeId);
}

export function handleProfessionGameplayPlayerLeave(playerId) {
  logCounters.delete(playerId);
  sheepTouch.delete(playerId);
  villagerCooldown.delete(playerId);
  villagerSessions.delete(playerId);
  brewChecks.delete(playerId);
}

export function initializeProfessionGameplaySystem() {
  if (initialized) return;
  initialized = true;

  if (world.afterEvents.playerBreakBlock) world.afterEvents.playerBreakBlock.subscribe(handlePlayerBreakBlock);
  if (world.afterEvents.entityDie) world.afterEvents.entityDie.subscribe(handleHunterKillDrops);
  if (world.beforeEvents?.entityHurt) world.beforeEvents.entityHurt.subscribe(handleEntityHurtBefore);
  if (world.afterEvents.entityHitEntity) world.afterEvents.entityHitEntity.subscribe(handleWeaponDurabilityRefund);
  if (world.beforeEvents?.playerInteractWithEntity) world.beforeEvents.playerInteractWithEntity.subscribe(handlePlayerInteractBefore);
  if (world.afterEvents.playerInteractWithEntity) world.afterEvents.playerInteractWithEntity.subscribe(handlePlayerInteractAfter);
  if (world.beforeEvents?.itemUseOn) world.beforeEvents.itemUseOn.subscribe(handleBrewUseOn);
  if (world.afterEvents.entitySpawn) world.afterEvents.entitySpawn.subscribe(handleEntitySpawn);

  if (world.afterEvents.playerSpawn) {
    world.afterEvents.playerSpawn.subscribe((eventData) => {
      clearLegacyProfessionEffects(eventData.player);
    });
  }

  if (world.afterEvents.playerLeave) {
    world.afterEvents.playerLeave.subscribe((eventData) => {
      handleProfessionGameplayPlayerLeave(eventData.playerId);
    });
  }

  for (const player of world.getAllPlayers()) clearLegacyProfessionEffects(player);

  system.runInterval(runCropGrowthTick, CROP_GROWTH_INTERVAL_TICKS);
  system.runInterval(runAnimalGrowthTick, ANIMAL_GROWTH_INTERVAL_TICKS);
  system.runInterval(processVillagerSessions, VILLAGER_SESSION_INTERVAL_TICKS);
  system.runInterval(runCleanupTick, CLEANUP_INTERVAL_TICKS);
  system.run(ensureTradeObjective);
}

