import { DEFAULT_PROFESSION_TIER_ID } from "./constants.js";

const RAW_VALUES = {
  cacador: {
    aprendiz: {
      bowDamage: 0.15,
      extraMeat: 1,
      miningPenaltyLabel: "Mineracao",
    },
    profissional: {
      bowDamage: 0.22,
      extraMeat: 3,
      leatherChance: 0.3,
      miningPenaltyLabel: "Mineracao",
    },
    mestre: {
      bowDamage: 0.35,
      extraMeat: 4,
      leatherOrFeatherChance: 0.4,
      miningPenaltyLabel: "Mineracao",
    },
  },
  alquimista: {
    aprendiz: {
      netherWartExtra: 1,
      meleeDamagePenalty: 0.1,
    },
    profissional: {
      netherWartExtra: 3,
      brewIngredientRefundChance: 0.3,
      meleeDamagePenalty: 0.1,
    },
    mestre: {
      netherWartExtra: 5,
      brewIngredientRefundChance: 0.45,
      potionDurationBonus: 0.3,
      meleeDamagePenalty: 0.1,
    },
  },
  ferreiro_armas: {
    aprendiz: {
      durabilityRefundChance: 0.15,
      movementPenaltyLabel: "Velocidade",
    },
    profissional: {
      durabilityRefundChance: 0.3,
      smeltingBonusChance: 0.25,
      movementPenaltyLabel: "Velocidade",
    },
    mestre: {
      durabilityRefundChance: 0.5,
      smeltingBonusChance: 0.4,
      craftedWeaponDamageBonus: 0.15,
      movementPenaltyLabel: "Velocidade",
    },
  },
  lenhador: {
    aprendiz: {
      logCounterStep: 3,
      extraLogsOnStep: 1,
      miningPenaltyLabel: "Mineracao",
    },
    profissional: {
      logCounterStep: 2,
      extraLogsOnStep: 2,
      miningPenaltyLabel: "Mineracao",
    },
    mestre: {
      extraLogsPerLog: 2,
      saplingChance: 0.3,
      miningPenaltyLabel: "Mineracao",
    },
  },
  minerador: {
    aprendiz: {
      coalExtra: 1,
      staminaPenaltyLabel: "Fome ao correr",
    },
    profissional: {
      coalExtra: 2,
      copperExtra: 2,
      staminaPenaltyLabel: "Fome ao correr",
    },
    mestre: {
      coalExtra: 3,
      ironExtra: 2,
      goldExtra: 2,
      fallDamageReduction: 0.45,
      staminaPenaltyLabel: "Fome ao correr",
    },
  },
  criador: {
    aprendiz: {
      extraWool: 1,
      miningPenaltyLabel: "Mineracao",
    },
    profissional: {
      extraWool: 3,
      animalGrowthChance: 0.3,
      miningPenaltyLabel: "Mineracao",
    },
    mestre: {
      extraWool: 4,
      animalGrowthChance: 0.45,
      extraBabyChance: 0.3,
      miningPenaltyLabel: "Mineracao",
    },
  },
  lavrador: {
    aprendiz: {
      harvestExtra: 1,
      outgoingDamagePenalty: 0.15,
    },
    profissional: {
      harvestExtra: 3,
      cropGrowthChance: 0.35,
      outgoingDamagePenalty: 0.15,
    },
    mestre: {
      harvestExtra: 5,
      cropGrowthChance: 0.55,
      harvestExtraChance: 0.35,
      outgoingDamagePenalty: 0.15,
    },
  },
  rei: {
    aprendiz: {
      villagerCashbackChance: 0.12,
    },
    profissional: {
      villagerCashbackChance: 0.25,
      villagerEmeraldEveryTrades: 5,
    },
    mestre: {
      villagerCashbackChance: 0.4,
      villagerEmeraldEveryTrades: 2,
    },
  },
};

function deepFreezeProfessionValues(rawValues) {
  const frozenProfessions = {};

  for (const [professionId, tiers] of Object.entries(rawValues)) {
    const frozenTiers = {};

    for (const [tierId, values] of Object.entries(tiers)) {
      frozenTiers[tierId] = Object.freeze({ ...values });
    }

    frozenProfessions[professionId] = Object.freeze(frozenTiers);
  }

  return Object.freeze(frozenProfessions);
}

export const PROFESSION_TIER_VALUES = deepFreezeProfessionValues(RAW_VALUES);

export function professionTierValuesFor(professionId, tierId = DEFAULT_PROFESSION_TIER_ID) {
  return PROFESSION_TIER_VALUES[professionId]?.[tierId] ?? undefined;
}

export function professionTierValue(professionId, tierId = DEFAULT_PROFESSION_TIER_ID, key) {
  return professionTierValuesFor(professionId, tierId)?.[key];
}
