import { EquipmentSlot, system, world } from "@minecraft/server";
import { DEFAULT_PROFESSION_TIER_ID, PROFESSIONS, PROFESSION_TIERS } from "./constants.js";
import { getPlayerProfession, getPlayerProfessionTier, sanitizePlayerSelections } from "./state.js";
import { professionTierValue } from "./profession_tier_values.js";

const VISUAL_SCAN_INTERVAL_TICKS = 5;
const ACTIONBAR_REFRESH_INTERVAL_MS = 1700;
const DUPLICATE_CONTEXT_COOLDOWN_MS = 900;

const BREWING_STAND_ITEM_ID = "minecraft:brewing_stand";
const BREWING_INGREDIENT_IDS = new Set([
  "minecraft:blaze_powder", "minecraft:dragon_breath", "minecraft:fermented_spider_eye", "minecraft:ghast_tear",
  "minecraft:glistering_melon_slice", "minecraft:glowstone_dust", "minecraft:golden_carrot", "minecraft:gunpowder",
  "minecraft:magma_cream", "minecraft:nether_wart", "minecraft:phantom_membrane", "minecraft:pufferfish",
  "minecraft:rabbit_foot", "minecraft:redstone", "minecraft:spider_eye", "minecraft:sugar", "minecraft:turtle_shell",
]);
const POTION_ITEM_IDS = new Set(["minecraft:potion", "minecraft:splash_potion", "minecraft:lingering_potion"]);
const CROP_ITEM_IDS = new Set([
  "minecraft:wheat", "minecraft:wheat_seeds", "minecraft:carrot", "minecraft:potato", "minecraft:beetroot",
  "minecraft:beetroot_seeds", "minecraft:sweet_berries", "minecraft:pumpkin", "minecraft:pumpkin_seeds",
  "minecraft:melon", "minecraft:melon_seeds", "minecraft:sugar_cane", "minecraft:hay_block",
]);
const CREATOR_ITEM_IDS = new Set([
  "minecraft:shears", "minecraft:egg", "minecraft:milk_bucket", "minecraft:lead", "minecraft:leather",
  "minecraft:feather", "minecraft:honeycomb", "minecraft:honey_bottle", "minecraft:wheat", "minecraft:carrot",
]);
const MERCHANT_ITEM_IDS = new Set([
  "minecraft:emerald", "minecraft:emerald_block", "minecraft:paper", "minecraft:book", "minecraft:writable_book",
  "minecraft:enchanted_book", "minecraft:compass", "minecraft:name_tag", "minecraft:map", "minecraft:clock",
  "minecraft:villager_spawn_egg", "minecraft:wandering_trader_spawn_egg",
]);
const ORE_AND_FORGE_ITEM_IDS = new Set([
  "minecraft:coal", "minecraft:coal_ore", "minecraft:deepslate_coal_ore", "minecraft:raw_copper", "minecraft:copper_ore",
  "minecraft:deepslate_copper_ore", "minecraft:copper_ingot", "minecraft:raw_iron", "minecraft:iron_ore",
  "minecraft:deepslate_iron_ore", "minecraft:iron_ingot", "minecraft:raw_gold", "minecraft:gold_ore",
  "minecraft:deepslate_gold_ore", "minecraft:nether_gold_ore", "minecraft:gold_ingot",
]);

const ARMOR_SLOTS = [
  { slotId: "head", enumValue: EquipmentSlot.Head, fallback: "Head" },
  { slotId: "chest", enumValue: EquipmentSlot.Chest, fallback: "Chest" },
  { slotId: "legs", enumValue: EquipmentSlot.Legs, fallback: "Legs" },
  { slotId: "feet", enumValue: EquipmentSlot.Feet, fallback: "Feet" },
];

const PLAYER_VISUAL_STATE = new Map();
let initialized = false;

const nowMs = () => Date.now();
const toPercent = (value) => Math.round((value ?? 0) * 100);
const isSword = (itemId) => typeof itemId === "string" && itemId.endsWith("_sword");
const isAxe = (itemId) => typeof itemId === "string" && itemId.endsWith("_axe");
const isPickaxe = (itemId) => typeof itemId === "string" && itemId.endsWith("_pickaxe");
const isHoe = (itemId) => typeof itemId === "string" && itemId.endsWith("_hoe");
const isBow = (itemId) => itemId === "minecraft:bow";
const isCrossbow = (itemId) => itemId === "minecraft:crossbow";
const isTrident = (itemId) => itemId === "minecraft:trident";
const isMace = (itemId) => itemId === "minecraft:mace";
const isShears = (itemId) => itemId === "minecraft:shears";
const isFerreiroWeapon = (itemId) => isSword(itemId) || isAxe(itemId) || isTrident(itemId) || isMace(itemId);

function tierValue(professionId, tierId, key) {
  return professionTierValue(professionId, tierId, key);
}

function isArmor(itemId) {
  return typeof itemId === "string" && (
    itemId.endsWith("_helmet") || itemId.endsWith("_chestplate") ||
    itemId.endsWith("_leggings") || itemId.endsWith("_boots") ||
    itemId === "minecraft:turtle_helmet"
  );
}

function isLogOrWoodItem(itemId) {
  return typeof itemId === "string" && (
    itemId.endsWith("_log") || itemId.endsWith("_wood") || itemId.endsWith("_stem") ||
    itemId.endsWith("_hyphae") || itemId.endsWith("_planks")
  );
}

function isSaplingItem(itemId) {
  return typeof itemId === "string" && (
    itemId.endsWith("_sapling") || itemId === "minecraft:mangrove_propagule" ||
    itemId === "minecraft:crimson_fungus" || itemId === "minecraft:warped_fungus"
  );
}

function isOreItem(itemId) {
  return ORE_AND_FORGE_ITEM_IDS.has(itemId);
}

function oreName(itemId) {
  if (!itemId) return undefined;
  if (itemId.includes("coal")) return "Carvão";
  if (itemId.includes("copper")) return "Cobre";
  if (itemId.includes("iron")) return "Ferro";
  if (itemId.includes("gold")) return "Ouro";
  return undefined;
}

function safeSelectedSlotIndex(player) {
  try { return player.selectedSlotIndex ?? 0; } catch { return 0; }
}

function getEquipmentSafe(player, slotEnum, fallbackSlot) {
  try {
    const equippable = player.getComponent("minecraft:equippable");
    return equippable?.getEquipment(slotEnum) ?? equippable?.getEquipment(fallbackSlot) ?? undefined;
  } catch {
    return undefined;
  }
}

function getMainhandItem(player) {
  return getEquipmentSafe(player, EquipmentSlot.Mainhand, "Mainhand");
}

function getArmorSnapshot(player) {
  return ARMOR_SLOTS.map(({ slotId, enumValue, fallback }) => ({
    slotId,
    itemId: getEquipmentSafe(player, enumValue, fallback)?.typeId ?? "",
  }));
}

function getPlayerContext(player) {
  try { sanitizePlayerSelections(player); } catch { /* Ignore transient failures. */ }
  const professionId = getPlayerProfession(player);
  if (!professionId) return undefined;
  return { professionId, tierId: getPlayerProfessionTier(player) ?? DEFAULT_PROFESSION_TIER_ID };
}

function percentBonusLine(value, label) {
  return typeof value === "number" && value > 0 ? `+${toPercent(value)}% ${label}` : undefined;
}

function flatBonusLine(value, label) {
  return typeof value === "number" && value > 0 ? `+${value} ${label}` : undefined;
}

function percentPenaltyLine(value, label) {
  return typeof value === "number" && value > 0 ? `-${toPercent(value)}% ${label}` : undefined;
}

function textBonusLine(label) {
  return label ? `+ ${label}` : undefined;
}

function textPenaltyLine(label) {
  return label ? `- ${label}` : undefined;
}

function cadenceBonusLine(value, label, every) {
  return typeof value === "number" && value > 0 && typeof every === "number" && every > 0 ? `+${value} ${label} /${every}` : undefined;
}

function milestoneBonusLine(everyTrades) {
  return typeof everyTrades === "number" && everyTrades > 0 ? `+1 Esmeralda /${everyTrades}` : undefined;
}

function chunkEntries(entries, size = 2) {
  const chunks = [];
  for (let i = 0; i < entries.length; i += size) chunks.push(entries.slice(i, i + size));
  return chunks;
}

function buildActionbarMessage(professionId, tierId, positives, negatives) {
  const header = `§6${PROFESSIONS[professionId]?.display ?? professionId} §7• §b${PROFESSION_TIERS[tierId]?.display ?? tierId}`;
  const lines = [header];

  for (const chunk of chunkEntries(positives)) lines.push(chunk.map((entry) => `§a${entry}`).join(" §8• "));
  if (negatives.length > 0) lines.push(negatives.map((entry) => `§c${entry}`).join(" §8• "));

  return lines.join("\n");
}

function createVisualCard(professionId, tierId, itemId, positives, negatives, options = {}) {
  const cleanPositives = positives.filter(Boolean);
  const cleanNegatives = negatives.filter(Boolean);
  if (cleanPositives.length === 0 && cleanNegatives.length === 0) return undefined;

  return {
    key: `${professionId}|${tierId}|${options.slotId ?? "mainhand"}|${itemId}`,
    message: buildActionbarMessage(professionId, tierId, cleanPositives, cleanNegatives),
    stickyWhileHeld: Boolean(options.stickyWhileHeld),
  };
}

function buildHunterCard(tierId, itemId, options) {
  const ranged = isBow(itemId) || isCrossbow(itemId);
  const huntingWeapon = isSword(itemId) || isTrident(itemId) || isMace(itemId);
  if (!ranged && !huntingWeapon) return undefined;

  return createVisualCard("cacador", tierId, itemId, [
    ranged ? percentBonusLine(tierValue("cacador", tierId, "bowDamage"), "Dano com Arco") : undefined,
    flatBonusLine(tierValue("cacador", tierId, "extraMeat"), "Carne"),
    tierId === "profissional" ? percentBonusLine(tierValue("cacador", tierId, "leatherChance"), "Couro") : undefined,
    tierId === "mestre" ? percentBonusLine(tierValue("cacador", tierId, "leatherOrFeatherChance"), "Couro/Pena") : undefined,
  ], [textPenaltyLine("Mineração")], options);
}

function buildAlquimistaCard(tierId, itemId, options) {
  const potion = POTION_ITEM_IDS.has(itemId);
  const ingredient = BREWING_INGREDIENT_IDS.has(itemId) || itemId === BREWING_STAND_ITEM_ID;
  if (!potion && !ingredient) return undefined;

  return createVisualCard("alquimista", tierId, itemId, [
    ingredient ? flatBonusLine(tierValue("alquimista", tierId, "netherWartExtra"), "Nether Wart") : undefined,
    ingredient ? percentBonusLine(tierValue("alquimista", tierId, "brewIngredientRefundChance"), "Reembolso") : undefined,
    potion ? percentBonusLine(tierValue("alquimista", tierId, "potionDurationBonus"), "Duração de Poção") : undefined,
  ], [percentPenaltyLine(tierValue("alquimista", tierId, "meleeDamagePenalty"), "Dano Corpo a Corpo")], options);
}

function buildFerreiroCard(tierId, itemId, options) {
  const armorContext = isArmor(itemId);
  const weaponContext = isFerreiroWeapon(itemId);
  const forgeContext = isOreItem(itemId);
  if (!armorContext && !weaponContext && !forgeContext) return undefined;

  return createVisualCard("ferreiro_armas", tierId, itemId, [
    weaponContext ? percentBonusLine(tierValue("ferreiro_armas", tierId, "craftedWeaponDamageBonus"), "Dano") : undefined,
    (weaponContext || armorContext) ? percentBonusLine(tierValue("ferreiro_armas", tierId, "durabilityRefundChance"), "Durabilidade") : undefined,
    (forgeContext || armorContext || weaponContext) ? percentBonusLine(tierValue("ferreiro_armas", tierId, "smeltingBonusChance"), "Forja") : undefined,
  ], [textPenaltyLine("Velocidade")], options);
}

function buildLenhadorCard(tierId, itemId, options) {
  const axe = isAxe(itemId);
  const wood = isLogOrWoodItem(itemId);
  const sapling = isSaplingItem(itemId);
  if (!axe && !wood && !sapling) return undefined;

  const positives = [];
  if (axe || wood) {
    if (tierId === "mestre") {
      positives.push(flatBonusLine(tierValue("lenhador", tierId, "extraLogsPerLog"), "Madeira"));
    } else {
      positives.push(cadenceBonusLine(tierValue("lenhador", tierId, "extraLogsOnStep"), "Madeira", tierValue("lenhador", tierId, "logCounterStep")));
      if (axe && tierId === "profissional") positives.push(textBonusLine("Corte Eficiente"));
    }
  }

  if (axe || sapling) positives.push(percentBonusLine(tierValue("lenhador", tierId, "saplingChance"), "Muda"));

  return createVisualCard("lenhador", tierId, itemId, positives, [textPenaltyLine("Mineração")], options);
}

function buildMineradorCard(tierId, itemId, options) {
  const pickaxe = isPickaxe(itemId);
  const ore = isOreItem(itemId);
  const armorFeet = isArmor(itemId) && options.slotId === "feet";
  if (!pickaxe && !ore && !armorFeet) return undefined;

  const oreLabel = oreName(itemId);
  const positives = [];

  if (pickaxe) {
    positives.push(textBonusLine("Mineração de Minério"));
    positives.push(flatBonusLine(tierValue("minerador", tierId, "coalExtra"), "Carvão"));
    positives.push(flatBonusLine(tierValue("minerador", tierId, "copperExtra"), "Cobre"));
    positives.push(flatBonusLine(tierValue("minerador", tierId, "ironExtra"), "Ferro"));
    positives.push(flatBonusLine(tierValue("minerador", tierId, "goldExtra"), "Ouro"));
  }

  if (ore && oreLabel) {
    const keyByOre = { "Carvão": "coalExtra", "Cobre": "copperExtra", "Ferro": "ironExtra", "Ouro": "goldExtra" };
    positives.push(flatBonusLine(tierValue("minerador", tierId, keyByOre[oreLabel]), oreLabel));
  }

  if (armorFeet) positives.push(percentBonusLine(tierValue("minerador", tierId, "fallDamageReduction"), "Queda"));

  return createVisualCard("minerador", tierId, itemId, positives, [textPenaltyLine("Fome ao correr")], options);
}

function buildCriadorCard(tierId, itemId, options) {
  const shears = isShears(itemId);
  const wool = typeof itemId === "string" && itemId.endsWith("_wool");
  const animalItem = CREATOR_ITEM_IDS.has(itemId);
  if (!shears && !wool && !animalItem) return undefined;

  return createVisualCard("criador", tierId, itemId, [
    shears || wool ? flatBonusLine(tierValue("criador", tierId, "extraWool"), "Lã") : undefined,
    shears || animalItem ? percentBonusLine(tierValue("criador", tierId, "animalGrowthChance"), "Crescimento") : undefined,
    shears || animalItem ? percentBonusLine(tierValue("criador", tierId, "extraBabyChance"), "Filhote") : undefined,
  ], [textPenaltyLine("Mineração")], options);
}

function buildLavradorCard(tierId, itemId, options) {
  const hoe = isHoe(itemId);
  const crop = CROP_ITEM_IDS.has(itemId);
  if (!hoe && !crop) return undefined;

  return createVisualCard("lavrador", tierId, itemId, [
    flatBonusLine(tierValue("lavrador", tierId, "harvestExtra"), "Colheita"),
    percentBonusLine(tierValue("lavrador", tierId, "cropGrowthChance"), "Crescimento"),
    percentBonusLine(tierValue("lavrador", tierId, "harvestExtraChance"), "Extra"),
  ], [percentPenaltyLine(tierValue("lavrador", tierId, "outgoingDamagePenalty"), "Dano")], options);
}

function buildMercadorCard(tierId, itemId, options) {
  if (!MERCHANT_ITEM_IDS.has(itemId)) return undefined;

  return createVisualCard("rei", tierId, itemId, [
    percentBonusLine(tierValue("rei", tierId, "villagerCashbackChance"), "Trocas/Esmeralda"),
    milestoneBonusLine(tierValue("rei", tierId, "villagerEmeraldEveryTrades")),
  ], [], options);
}

function buildVisualCardForItem(professionId, tierId, itemId, options = {}) {
  switch (professionId) {
    case "cacador": return buildHunterCard(tierId, itemId, options);
    case "alquimista": return buildAlquimistaCard(tierId, itemId, options);
    case "ferreiro_armas": return buildFerreiroCard(tierId, itemId, options);
    case "lenhador": return buildLenhadorCard(tierId, itemId, options);
    case "minerador": return buildMineradorCard(tierId, itemId, options);
    case "criador": return buildCriadorCard(tierId, itemId, options);
    case "lavrador": return buildLavradorCard(tierId, itemId, options);
    case "rei": return buildMercadorCard(tierId, itemId, options);
    default: return undefined;
  }
}

function getPlayerVisualSnapshot(player) {
  const context = getPlayerContext(player);
  return {
    context,
    professionId: context?.professionId,
    tierId: context?.tierId,
    selectedSlot: safeSelectedSlotIndex(player),
    mainhandItemId: getMainhandItem(player)?.typeId ?? "",
    armor: getArmorSnapshot(player),
  };
}

function snapshotFingerprint(snapshot) {
  return [snapshot.professionId ?? "-", snapshot.tierId ?? "-", snapshot.selectedSlot, snapshot.mainhandItemId || "-", ...snapshot.armor.map((entry) => entry.itemId || "-")].join("|");
}

function pickChangedArmorCard(snapshot, previousState) {
  const previousArmor = previousState?.armor ?? [];
  for (const armorEntry of snapshot.armor) {
    const previousEntry = previousArmor.find((entry) => entry.slotId === armorEntry.slotId);
    if ((previousEntry?.itemId ?? "") === armorEntry.itemId || !armorEntry.itemId) continue;

    const card = buildVisualCardForItem(snapshot.professionId, snapshot.tierId, armorEntry.itemId, { slotId: armorEntry.slotId, stickyWhileHeld: false });
    if (card) return card;
  }
  return undefined;
}

function pickFirstRelevantArmorCard(snapshot) {
  for (const armorEntry of snapshot.armor) {
    if (!armorEntry.itemId) continue;
    const card = buildVisualCardForItem(snapshot.professionId, snapshot.tierId, armorEntry.itemId, { slotId: armorEntry.slotId, stickyWhileHeld: false });
    if (card) return card;
  }
  return undefined;
}

function determineCardToShow(snapshot, previousState, timestamp) {
  if (!snapshot.context) return undefined;

  const mainhandCard = buildVisualCardForItem(snapshot.professionId, snapshot.tierId, snapshot.mainhandItemId, { slotId: "mainhand", stickyWhileHeld: true });
  const changed = !previousState || previousState.fingerprint !== snapshotFingerprint(snapshot);

  if (changed) {
    const professionChanged = !previousState || previousState.professionId !== snapshot.professionId || previousState.tierId !== snapshot.tierId;
    const mainhandChanged = !previousState || previousState.mainhandItemId !== snapshot.mainhandItemId || previousState.selectedSlot !== snapshot.selectedSlot;

    if ((professionChanged || mainhandChanged) && mainhandCard) return mainhandCard;

    const changedArmorCard = pickChangedArmorCard(snapshot, previousState);
    if (changedArmorCard) return changedArmorCard;

    if (professionChanged) return mainhandCard ?? pickFirstRelevantArmorCard(snapshot);
  }

  if (mainhandCard?.stickyWhileHeld && timestamp - (previousState?.lastRefreshAt ?? 0) >= ACTIONBAR_REFRESH_INTERVAL_MS) return mainhandCard;
  return undefined;
}

function showActionbar(player, message) {
  try {
    if (typeof player.onScreenDisplay?.setActionBar !== "function") return false;
    player.onScreenDisplay.setActionBar(message);
    return true;
  } catch {
    return false;
  }
}

function syncPlayerVisual(player) {
  if (player?.typeId !== "minecraft:player") return;

  const timestamp = nowMs();
  const snapshot = getPlayerVisualSnapshot(player);
  const previousState = PLAYER_VISUAL_STATE.get(player.id);
  const nextState = {
    fingerprint: snapshotFingerprint(snapshot),
    professionId: snapshot.professionId,
    tierId: snapshot.tierId,
    selectedSlot: snapshot.selectedSlot,
    mainhandItemId: snapshot.mainhandItemId,
    armor: snapshot.armor,
    lastShownKey: previousState?.lastShownKey,
    lastShownAt: previousState?.lastShownAt ?? 0,
    lastRefreshAt: previousState?.lastRefreshAt ?? 0,
  };

  const card = determineCardToShow(snapshot, previousState, timestamp);
  if (card && (card.key !== nextState.lastShownKey || timestamp - nextState.lastShownAt >= DUPLICATE_CONTEXT_COOLDOWN_MS)) {
    if (showActionbar(player, card.message)) {
      nextState.lastShownKey = card.key;
      nextState.lastShownAt = timestamp;
      nextState.lastRefreshAt = timestamp;
    }
  }

  PLAYER_VISUAL_STATE.set(player.id, nextState);
}

export function initializeProfessionItemVisualSystem() {
  if (initialized) return;
  initialized = true;

  if (world.afterEvents.playerLeave) {
    world.afterEvents.playerLeave.subscribe((eventData) => {
      PLAYER_VISUAL_STATE.delete(eventData.playerId);
    });
  }

  system.runInterval(() => {
    for (const player of world.getAllPlayers()) syncPlayerVisual(player);
  }, VISUAL_SCAN_INTERVAL_TICKS);
}




