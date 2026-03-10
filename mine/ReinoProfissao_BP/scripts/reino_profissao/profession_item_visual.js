import { EquipmentSlot, system, world } from "@minecraft/server";
import { DEFAULT_PROFESSION_TIER_ID, PROFESSIONS, PROFESSION_TIERS } from "./constants.js";
import { getPlayerProfession, getPlayerProfessionTier, sanitizePlayerSelections } from "./state.js";

const VISUAL_SCAN_INTERVAL_TICKS = 5;
const ACTIONBAR_REFRESH_INTERVAL_MS = 1700;
const DUPLICATE_CONTEXT_COOLDOWN_MS = 900;
const BREWING_STAND_ITEM_ID = "minecraft:brewing_stand";

const BREWING_INGREDIENT_IDS = new Set([
  "minecraft:blaze_powder", "minecraft:dragon_breath", "minecraft:fermented_spider_eye",
  "minecraft:ghast_tear", "minecraft:glistering_melon_slice", "minecraft:glowstone_dust",
  "minecraft:golden_carrot", "minecraft:gunpowder", "minecraft:magma_cream",
  "minecraft:nether_wart", "minecraft:phantom_membrane", "minecraft:pufferfish",
  "minecraft:rabbit_foot", "minecraft:redstone", "minecraft:spider_eye", "minecraft:sugar",
  "minecraft:turtle_shell",
]);
const POTION_ITEM_IDS = new Set(["minecraft:potion", "minecraft:splash_potion", "minecraft:lingering_potion"]);
const CROP_ITEM_IDS = new Set([
  "minecraft:wheat", "minecraft:wheat_seeds", "minecraft:carrot", "minecraft:potato",
  "minecraft:beetroot", "minecraft:beetroot_seeds", "minecraft:sweet_berries",
  "minecraft:pumpkin", "minecraft:pumpkin_seeds", "minecraft:melon", "minecraft:melon_seeds",
  "minecraft:sugar_cane", "minecraft:hay_block",
]);
const CREATOR_ITEM_IDS = new Set([
  "minecraft:shears", "minecraft:egg", "minecraft:milk_bucket", "minecraft:lead",
  "minecraft:leather", "minecraft:feather", "minecraft:honeycomb", "minecraft:honey_bottle",
]);
const MERCHANT_ITEM_IDS = new Set([
  "minecraft:emerald", "minecraft:emerald_block", "minecraft:paper", "minecraft:book",
  "minecraft:writable_book", "minecraft:enchanted_book", "minecraft:compass", "minecraft:name_tag",
  "minecraft:villager_spawn_egg", "minecraft:wandering_trader_spawn_egg",
]);
const ORE_AND_FORGE_ITEM_IDS = new Set([
  "minecraft:coal", "minecraft:coal_ore", "minecraft:deepslate_coal_ore", "minecraft:raw_copper",
  "minecraft:copper_ore", "minecraft:deepslate_copper_ore", "minecraft:copper_ingot",
  "minecraft:raw_iron", "minecraft:iron_ore", "minecraft:deepslate_iron_ore", "minecraft:iron_ingot",
  "minecraft:raw_gold", "minecraft:gold_ore", "minecraft:deepslate_gold_ore",
  "minecraft:nether_gold_ore", "minecraft:gold_ingot",
]);
const ARMOR_SLOTS = [
  { slotId: "head", enumValue: EquipmentSlot.Head, fallback: "Head" },
  { slotId: "chest", enumValue: EquipmentSlot.Chest, fallback: "Chest" },
  { slotId: "legs", enumValue: EquipmentSlot.Legs, fallback: "Legs" },
  { slotId: "feet", enumValue: EquipmentSlot.Feet, fallback: "Feet" },
];

const VISUAL_TIER_VALUES = {
  cacador: {
    aprendiz: { bowDamage: 0.15, extraMeat: 1, miningFatigueEffect: 0 },
    profissional: { bowDamage: 0.22, extraMeat: 3, leatherChance: 0.3, miningFatigueEffect: 0 },
    mestre: { bowDamage: 0.35, extraMeat: 4, leatherOrFeatherChance: 0.4, runningSpeedEffect: 0, miningFatigueEffect: 0 },
  },
  alquimista: {
    aprendiz: { netherWartExtra: 1, meleeDamagePenalty: 0.1 },
    profissional: { netherWartExtra: 3, brewIngredientRefundChance: 0.3, meleeDamagePenalty: 0.1 },
    mestre: { netherWartExtra: 5, brewIngredientRefundChance: 0.45, potionDurationBonus: 0.3, meleeDamagePenalty: 0.1 },
  },
  ferreiro_armas: {
    aprendiz: { durabilityRefundChance: 0.15, movementSlowEffect: 0 },
    profissional: { durabilityRefundChance: 0.3, movementSlowEffect: 0, smeltingBonusChance: 0.25 },
    mestre: { durabilityRefundChance: 0.5, movementSlowEffect: 0, smeltingBonusChance: 0.4, craftedWeaponDamageBonus: 0.15 },
  },
  lenhador: {
    aprendiz: { logCounterStep: 3, extraLogsOnStep: 1, miningFatigueEffect: 1 },
    profissional: { logCounterStep: 2, extraLogsOnStep: 2, woodCuttingHasteEffect: 1, miningFatigueEffect: 1 },
    mestre: { extraLogsPerLog: 2, woodCuttingHasteEffect: 2, saplingChance: 0.3, miningFatigueEffect: 1 },
  },
  minerador: {
    aprendiz: { coalExtra: 1, miningHasteEffect: 0, runningHungerEffect: 0 },
    profissional: { coalExtra: 2, copperExtra: 2, miningHasteEffect: 1, runningHungerEffect: 0 },
    mestre: { coalExtra: 3, ironExtra: 2, goldExtra: 2, miningHasteEffect: 2, fallDamageReduction: 0.45, runningHungerEffect: 0 },
  },
  criador: {
    aprendiz: { extraWool: 1, miningFatigueEffect: 0 },
    profissional: { extraWool: 3, animalGrowthChance: 0.3, miningFatigueEffect: 0 },
    mestre: { extraWool: 4, animalGrowthChance: 0.45, extraBabyChance: 0.3, miningFatigueEffect: 0 },
  },
  lavrador: {
    aprendiz: { harvestExtra: 1, outgoingDamagePenalty: 0.15 },
    profissional: { harvestExtra: 3, cropGrowthChance: 0.35, outgoingDamagePenalty: 0.15 },
    mestre: { harvestExtra: 5, cropGrowthChance: 0.55, harvestExtraChance: 0.35, outgoingDamagePenalty: 0.15 },
  },
  rei: {
    aprendiz: { villagerCashbackChance: 0.12 },
    profissional: { villagerCashbackChance: 0.25, villagerEmeraldEveryTrades: 5 },
    mestre: { villagerCashbackChance: 0.4, villagerEmeraldEveryTrades: 2 },
  },
};

const PLAYER_VISUAL_STATE = new Map();
let initialized = false;

const tierValue = (professionId, tierId, key) => VISUAL_TIER_VALUES[professionId]?.[tierId]?.[key];
const nowMs = () => Date.now();
const toPercent = (value) => Math.round((value ?? 0) * 100);
const toRoman = (value) => ["I", "II", "III", "IV", "V"][value - 1] ?? String(value);
const isSword = (itemId) => typeof itemId === "string" && itemId.endsWith("_sword");
const isAxe = (itemId) => typeof itemId === "string" && itemId.endsWith("_axe");
const isPickaxe = (itemId) => typeof itemId === "string" && itemId.endsWith("_pickaxe");
const isHoe = (itemId) => typeof itemId === "string" && itemId.endsWith("_hoe");
const isBow = (itemId) => itemId === "minecraft:bow";
const isCrossbow = (itemId) => itemId === "minecraft:crossbow";
const isTrident = (itemId) => itemId === "minecraft:trident";
const isMace = (itemId) => itemId === "minecraft:mace";
const isFerreiroWeapon = (itemId) => isSword(itemId) || isAxe(itemId) || isTrident(itemId) || isMace(itemId);
const isMerchantItem = (itemId) => typeof itemId === "string" && MERCHANT_ITEM_IDS.has(itemId);
const isMiningItem = (itemId) => isPickaxe(itemId) || (typeof itemId === "string" && ORE_AND_FORGE_ITEM_IDS.has(itemId));
const isCreatorItem = (itemId) => typeof itemId === "string" && (CREATOR_ITEM_IDS.has(itemId) || itemId.endsWith("_wool"));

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

function safeSelectedSlotIndex(player) {
  try {
    return player.selectedSlotIndex ?? 0;
  } catch {
    return 0;
  }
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
  try {
    sanitizePlayerSelections(player);
  } catch {
    // Ignore transient tag sync failures for the display helper.
  }

  const professionId = getPlayerProfession(player);
  if (!professionId) {
    return undefined;
  }

  return { professionId, tierId: getPlayerProfessionTier(player) ?? DEFAULT_PROFESSION_TIER_ID };
}

function effectBonusLine(label, amplifier) {
  return typeof amplifier === "number" ? `+ ${label} ${toRoman(amplifier + 1)}` : undefined;
}

function penaltyStatusLine(label, amplifier) {
  if (typeof amplifier !== "number") {
    return undefined;
  }

  return amplifier <= 0 ? `- ${label}` : `- ${label} ${toRoman(amplifier + 1)}`;
}

function percentBonusLine(value, label) {
  return typeof value === "number" && value > 0 ? `+${toPercent(value)}% ${label}` : undefined;
}

function percentPenaltyLine(value, label) {
  return typeof value === "number" && value > 0 ? `-${toPercent(value)}% ${label}` : undefined;
}

function reductionBonusLine(value, label) {
  return typeof value === "number" && value > 0 ? `-${toPercent(value)}% ${label}` : undefined;
}

function flatBonusLine(value, label) {
  return typeof value === "number" && value > 0 ? `+${value} ${label}` : undefined;
}

function cadenceBonusLine(value, label, every) {
  return typeof value === "number" && value > 0 && typeof every === "number" && every > 0
    ? `+${value} ${label} /${every}`
    : undefined;
}

function milestoneBonusLine(everyTrades) {
  return typeof everyTrades === "number" && everyTrades > 0 ? `+1 Esmeralda /${everyTrades}` : undefined;
}

function chunkEntries(entries, size = 2) {
  const chunks = [];
  for (let index = 0; index < entries.length; index += size) {
    chunks.push(entries.slice(index, index + size));
  }
  return chunks;
}

function buildActionbarMessage(professionId, tierId, positives, negatives) {
  const header = `§6${PROFESSIONS[professionId]?.display ?? professionId} §7• §b${PROFESSION_TIERS[tierId]?.display ?? tierId}`;
  const lines = [header];

  for (const chunk of chunkEntries(positives)) {
    lines.push(chunk.map((entry) => `§a${entry}`).join(" §8• "));
  }

  if (negatives.length > 0) {
    lines.push(negatives.map((entry) => `§c${entry}`).join(" §8• "));
  }

  return lines.join("\n");
}

function createVisualCard(professionId, tierId, itemId, positives, negatives, options = {}) {
  const cleanPositives = positives.filter(Boolean);
  const cleanNegatives = negatives.filter(Boolean);

  if (cleanPositives.length === 0 && cleanNegatives.length === 0) {
    return undefined;
  }

  return {
    key: `${professionId}|${tierId}|${options.slotId ?? "mainhand"}|${itemId}`,
    message: buildActionbarMessage(professionId, tierId, cleanPositives, cleanNegatives),
    stickyWhileHeld: Boolean(options.stickyWhileHeld),
  };
}

function buildHunterCard(tierId, itemId, options) {
  const ranged = isBow(itemId) || isCrossbow(itemId);
  if (!ranged && !isSword(itemId)) {
    return undefined;
  }

  return createVisualCard("cacador", tierId, itemId, [
    ranged ? percentBonusLine(tierValue("cacador", tierId, "bowDamage"), "Dano com Arco") : undefined,
    flatBonusLine(tierValue("cacador", tierId, "extraMeat"), "Carne"),
    tierId === "profissional" ? percentBonusLine(tierValue("cacador", tierId, "leatherChance"), "Couro") : undefined,
    tierId === "mestre" ? percentBonusLine(tierValue("cacador", tierId, "leatherOrFeatherChance"), "Couro/Pena") : undefined,
  ], [penaltyStatusLine("Mineração", tierValue("cacador", tierId, "miningFatigueEffect"))], options);
}

function buildAlquimistaCard(tierId, itemId, options) {
  const potion = POTION_ITEM_IDS.has(itemId);
  const ingredient = BREWING_INGREDIENT_IDS.has(itemId) || itemId === BREWING_STAND_ITEM_ID;
  if (!potion && !ingredient) {
    return undefined;
  }

  const positives = [
    ingredient ? flatBonusLine(tierValue("alquimista", tierId, "netherWartExtra"), "Nether Wart") : undefined,
    ingredient ? percentBonusLine(tierValue("alquimista", tierId, "brewIngredientRefundChance"), "Ingrediente") : undefined,
    potion || (ingredient && tierId === "mestre") ? percentBonusLine(tierValue("alquimista", tierId, "potionDurationBonus"), "Duração") : undefined,
  ];

  return positives.some(Boolean)
    ? createVisualCard("alquimista", tierId, itemId, positives, [percentPenaltyLine(tierValue("alquimista", tierId, "meleeDamagePenalty"), "Corpo a Corpo")], options)
    : undefined;
}

function buildFerreiroCard(tierId, itemId, options) {
  if (!isFerreiroWeapon(itemId) && !ORE_AND_FORGE_ITEM_IDS.has(itemId)) {
    return undefined;
  }

  return createVisualCard("ferreiro_armas", tierId, itemId, [
    percentBonusLine(tierValue("ferreiro_armas", tierId, "craftedWeaponDamageBonus"), "Dano"),
    percentBonusLine(tierValue("ferreiro_armas", tierId, "durabilityRefundChance"), "Durabilidade"),
    percentBonusLine(tierValue("ferreiro_armas", tierId, "smeltingBonusChance"), "Forja"),
  ], [penaltyStatusLine("Velocidade", tierValue("ferreiro_armas", tierId, "movementSlowEffect"))], options);
}

function buildLenhadorCard(tierId, itemId, options) {
  if (!isAxe(itemId) && !isLogOrWoodItem(itemId) && !isSaplingItem(itemId)) {
    return undefined;
  }

  const positives = tierId === "mestre"
    ? [
        flatBonusLine(tierValue("lenhador", tierId, "extraLogsPerLog"), "Madeira"),
        percentBonusLine(tierValue("lenhador", tierId, "saplingChance"), "Muda"),
        effectBonusLine("Corte", tierValue("lenhador", tierId, "woodCuttingHasteEffect")),
      ]
    : [
        cadenceBonusLine(tierValue("lenhador", tierId, "extraLogsOnStep"), "Madeira", tierValue("lenhador", tierId, "logCounterStep")),
        effectBonusLine("Corte", tierValue("lenhador", tierId, "woodCuttingHasteEffect")),
      ];

  return createVisualCard("lenhador", tierId, itemId, positives, [penaltyStatusLine("Mineração", tierValue("lenhador", tierId, "miningFatigueEffect"))], options);
}

function buildMineradorCard(tierId, itemId, options) {
  const bootsContext = isArmor(itemId) && options.slotId === "feet";
  if (!isMiningItem(itemId) && !bootsContext) {
    return undefined;
  }

  const positives = bootsContext
    ? [reductionBonusLine(tierValue("minerador", tierId, "fallDamageReduction"), "Queda")]
    : [
        effectBonusLine("Mineração", tierValue("minerador", tierId, "miningHasteEffect")),
        flatBonusLine(tierValue("minerador", tierId, "coalExtra"), "Carvão"),
        flatBonusLine(tierValue("minerador", tierId, "copperExtra"), "Cobre"),
        flatBonusLine(tierValue("minerador", tierId, "ironExtra"), "Ferro"),
        flatBonusLine(tierValue("minerador", tierId, "goldExtra"), "Ouro"),
      ];

  return createVisualCard("minerador", tierId, itemId, positives, [penaltyStatusLine("Fome", tierValue("minerador", tierId, "runningHungerEffect"))], options);
}

function buildCriadorCard(tierId, itemId, options) {
  if (!isCreatorItem(itemId)) {
    return undefined;
  }

  return createVisualCard("criador", tierId, itemId, [
    flatBonusLine(tierValue("criador", tierId, "extraWool"), "Lã"),
    percentBonusLine(tierValue("criador", tierId, "animalGrowthChance"), "Crescimento"),
    percentBonusLine(tierValue("criador", tierId, "extraBabyChance"), "Filhote"),
  ], [penaltyStatusLine("Mineração", tierValue("criador", tierId, "miningFatigueEffect"))], options);
}

function buildLavradorCard(tierId, itemId, options) {
  if (!isHoe(itemId) && !CROP_ITEM_IDS.has(itemId)) {
    return undefined;
  }

  return createVisualCard("lavrador", tierId, itemId, [
    flatBonusLine(tierValue("lavrador", tierId, "harvestExtra"), "Colheita"),
    percentBonusLine(tierValue("lavrador", tierId, "cropGrowthChance"), "Crescimento"),
    percentBonusLine(tierValue("lavrador", tierId, "harvestExtraChance"), "Extra"),
  ], [percentPenaltyLine(tierValue("lavrador", tierId, "outgoingDamagePenalty"), "Dano")], options);
}

function buildMercadorCard(tierId, itemId, options) {
  if (!isMerchantItem(itemId)) {
    return undefined;
  }

  return createVisualCard("rei", tierId, itemId, [
    percentBonusLine(tierValue("rei", tierId, "villagerCashbackChance"), "Cashback"),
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
  return [
    snapshot.professionId ?? "-",
    snapshot.tierId ?? "-",
    snapshot.selectedSlot,
    snapshot.mainhandItemId || "-",
    ...snapshot.armor.map((entry) => entry.itemId || "-"),
  ].join("|");
}

function pickChangedArmorCard(snapshot, previousState) {
  const previousArmor = previousState?.armor ?? [];

  for (const armorEntry of snapshot.armor) {
    const previousEntry = previousArmor.find((entry) => entry.slotId === armorEntry.slotId);
    if ((previousEntry?.itemId ?? "") === armorEntry.itemId || !armorEntry.itemId) {
      continue;
    }

    const card = buildVisualCardForItem(snapshot.professionId, snapshot.tierId, armorEntry.itemId, {
      slotId: armorEntry.slotId,
      stickyWhileHeld: false,
    });

    if (card) {
      return card;
    }
  }

  return undefined;
}

function pickFirstRelevantArmorCard(snapshot) {
  for (const armorEntry of snapshot.armor) {
    if (!armorEntry.itemId) {
      continue;
    }

    const card = buildVisualCardForItem(snapshot.professionId, snapshot.tierId, armorEntry.itemId, {
      slotId: armorEntry.slotId,
      stickyWhileHeld: false,
    });

    if (card) {
      return card;
    }
  }

  return undefined;
}

function determineCardToShow(snapshot, previousState, timestamp) {
  if (!snapshot.context) {
    return undefined;
  }

  const mainhandCard = buildVisualCardForItem(snapshot.professionId, snapshot.tierId, snapshot.mainhandItemId, {
    slotId: "mainhand",
    stickyWhileHeld: true,
  });
  const changed = !previousState || previousState.fingerprint !== snapshotFingerprint(snapshot);

  if (changed) {
    const professionChanged = !previousState || previousState.professionId !== snapshot.professionId || previousState.tierId !== snapshot.tierId;
    const mainhandChanged = !previousState || previousState.mainhandItemId !== snapshot.mainhandItemId || previousState.selectedSlot !== snapshot.selectedSlot;

    if ((professionChanged || mainhandChanged) && mainhandCard) {
      return mainhandCard;
    }

    const changedArmorCard = pickChangedArmorCard(snapshot, previousState);
    if (changedArmorCard) {
      return changedArmorCard;
    }

    if (professionChanged) {
      return mainhandCard ?? pickFirstRelevantArmorCard(snapshot);
    }
  }

  if (mainhandCard?.stickyWhileHeld && timestamp - (previousState?.lastRefreshAt ?? 0) >= ACTIONBAR_REFRESH_INTERVAL_MS) {
    return mainhandCard;
  }

  return undefined;
}

function showActionbar(player, message) {
  try {
    if (typeof player.onScreenDisplay?.setActionBar !== "function") {
      return false;
    }

    player.onScreenDisplay.setActionBar(message);
    return true;
  } catch {
    return false;
  }
}

function syncPlayerVisual(player) {
  if (player?.typeId !== "minecraft:player") {
    return;
  }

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
  if (initialized) {
    return;
  }

  initialized = true;

  if (world.afterEvents.playerLeave) {
    world.afterEvents.playerLeave.subscribe((eventData) => {
      PLAYER_VISUAL_STATE.delete(eventData.playerId);
    });
  }

  system.runInterval(() => {
    for (const player of world.getAllPlayers()) {
      syncPlayerVisual(player);
    }
  }, VISUAL_SCAN_INTERVAL_TICKS);
}
