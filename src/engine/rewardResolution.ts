import { revealHiddenMapNodes } from './mapGenerator';
import { DIFFICULTIES } from '../data/regions';
import { finalizeRunOutcome } from './runManager';
import type { CardInstance, CombatEnemy, RewardState, RunState, SaveDataV1 } from '../types/game';

export interface CombatVictorySummary {
  playerHp: number;
  turn: number;
  enemies: CombatEnemy[];
  isElite: boolean;
  reward: RewardState;
}

/** Converts a terminal combat into a reward screen exactly once. */
export function resolveCombatVictory(
  run: RunState,
  summary: CombatVictorySummary
): RunState | null {
  if (run.currentScreen !== 'COMBAT' || run.activeReward) return null;
  const slainLegendaryIds = summary.enemies.filter((enemy) => enemy.role === 'legendary').map((enemy) => enemy.defId);
  const slainLeaderIds = summary.enemies
    .filter((enemy) => enemy.role === 'leader' || enemy.role === 'boss')
    .map((enemy) => enemy.defId);
  const slainSecretIds = summary.enemies.filter((enemy) => enemy.role === 'secret_boss').map((enemy) => enemy.defId);

  return {
    ...run,
    hp: Math.min(run.maxHp, Math.max(1, summary.playerHp)),
    gold: run.gold + summary.reward.gold,
    earnedShards: run.earnedShards + summary.reward.shards,
    turnsTakenTotal: run.turnsTakenTotal + summary.turn,
    enemiesDefeated: run.enemiesDefeated + summary.enemies.length,
    elitesClearedCount: (run.elitesClearedCount ?? 0) + (summary.isElite ? 1 : 0),
    legendariesDefeatedThisRun: Array.from(new Set([...(run.legendariesDefeatedThisRun ?? []), ...slainLegendaryIds])),
    factionLeadersDefeatedThisRun: Array.from(new Set([...(run.factionLeadersDefeatedThisRun ?? []), ...slainLeaderIds])),
    secretBossesDefeatedThisRun: Array.from(new Set([...(run.secretBossesDefeatedThisRun ?? []), ...slainSecretIds])),
    currentScreen: 'REWARD',
    activeReward: summary.reward,
    activeCombatState: undefined,
    activeCombatEncounterIds: undefined,
    activeCombatModifier: undefined,
    activeIsBoss: undefined,
    activeIsElite: undefined,
    activeIsLegendary: undefined,
    activeIsSecretBoss: undefined,
  };
}

export function claimRewardCard(run: RunState, card: CardInstance): RunState {
  const reward = run.activeReward;
  if (
    run.currentScreen !== 'REWARD' || !reward || reward.cardPicked ||
    !reward.cardChoices.some((choice) => choice.uid === card.uid)
  ) return run;
  return {
    ...run,
    deck: [...run.deck, card],
    activeReward: { ...reward, cardPicked: true },
  };
}

export function skipRewardCard(run: RunState): RunState {
  const reward = run.activeReward;
  if (run.currentScreen !== 'REWARD' || !reward || reward.cardPicked) return run;
  return {
    ...run,
    gold: run.gold + 15,
    activeReward: { ...reward, cardPicked: true },
  };
}

export function claimRewardRelic(run: RunState): RunState {
  const reward = run.activeReward;
  if (run.currentScreen !== 'REWARD' || !reward || reward.relicPicked || !reward.relicId) return run;
  const relicAlreadyOwned = run.relics.includes(reward.relicId);
  const nextMap = !relicAlreadyOwned && reward.relicId === 'cartographers_astrolabe'
    ? revealHiddenMapNodes(run.map)
    : run.map;
  return {
    ...run,
    gold: run.gold + (!relicAlreadyOwned && reward.relicId === 'cartographers_astrolabe' ? 15 : 0),
    relics: relicAlreadyOwned ? run.relics : [...run.relics, reward.relicId],
    map: nextMap,
    activeReward: { ...reward, relicPicked: true },
  };
}

export function advancePastCombatReward(run: RunState): RunState | null {
  if (run.currentScreen !== 'REWARD' || !run.activeReward || run.activeReward.isBossReward) return null;
  return { ...run, currentScreen: 'EXPEDITION_MAP', activeReward: undefined };
}

export function finalizeBossReward(save: SaveDataV1): { save: SaveDataV1; run: RunState; bankedShards: number } | null {
  const run = save.activeRun;
  if (!run || run.currentScreen !== 'REWARD' || !run.activeReward?.isBossReward) return null;
  const diffMult = DIFFICULTIES.find((difficulty) => difficulty.id === run.difficulty)?.shardMultiplier ?? 1;
  const bankedShards = run.earnedShards + Math.round(35 * diffMult);
  return { save: finalizeRunOutcome(save, run, true), run, bankedShards };
}
