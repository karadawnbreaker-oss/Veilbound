import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { initializeCombat, endPlayerTurn, playCardFromHand } from './combatEngine';
import { createDefaultSaveData, getSaveLoadWarning, loadSaveData, resetAllSaveData, saveGameData } from './saveManager';
import { advancePastCombatReward, claimRewardCard, claimRewardRelic, finalizeBossReward, resolveCombatVictory, skipRewardCard } from './rewardResolution';
import { createCardInstance, startNewRun } from './runManager';
import type { RunState } from '../types/game';

class MemoryStorage {
  private values = new Map<string, string>();
  getItem(key: string): string | null { return this.values.get(key) ?? null; }
  setItem(key: string, value: string): void { this.values.set(key, String(value)); }
  removeItem(key: string): void { this.values.delete(key); }
  clear(): void { this.values.clear(); }
}

const storage = new MemoryStorage();
const originalStorage = globalThis.localStorage;

beforeEach(() => {
  storage.clear();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
});

afterEach(() => {
  if (originalStorage === undefined) {
    Reflect.deleteProperty(globalThis, 'localStorage');
  } else {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: originalStorage });
  }
});

function createCombat() {
  const { run } = startNewRun(
    createDefaultSaveData(),
    'vaelen',
    'ashen_marches',
    'standard',
    'combat-persistence-test'
  );
  const combat = initializeCombat(run, ['ash_stalker'], false, false);
  return { run, combat };
}

describe('combat resolution invariants', () => {
  it('consumes exactly the card energy cost and applies attack damage', () => {
    const { run, combat } = createCombat();
    const strike = createCardInstance('strike');
    const state = {
      ...combat,
      hand: [strike],
      energy: 3,
      enemies: combat.enemies.map((enemy) => ({ ...enemy, hp: 32, block: 0 })),
      selectedEnemyUid: combat.enemies[0].uid,
    };
    const next = playCardFromHand(state, strike.uid, state.selectedEnemyUid, run);
    assert.equal(next.energy, 2);
    assert.equal(next.enemies[0].hp, 26);
    assert.equal(next.hand.length, 0);
  });

  it('absorbs attack damage with enemy block before reducing HP', () => {
    const { run, combat } = createCombat();
    const strike = createCardInstance('strike');
    const state = {
      ...combat,
      hand: [strike],
      energy: 3,
      enemies: combat.enemies.map((enemy) => ({ ...enemy, hp: 32, block: 3 })),
      selectedEnemyUid: combat.enemies[0].uid,
    };
    const next = playCardFromHand(state, strike.uid, state.selectedEnemyUid, run);
    assert.equal(next.enemies[0].block, 0);
    assert.equal(next.enemies[0].hp, 29);
  });

  it('applies block from a defensive card without spending extra energy', () => {
    const { run, combat } = createCombat();
    const defend = createCardInstance('defend');
    const state = { ...combat, hand: [defend], energy: 3, playerBlock: 0 };
    const next = playCardFromHand(state, defend.uid, null, run);
    assert.equal(next.energy, 2);
    assert.equal(next.playerBlock, 5);
  });

  it('advances enemy actions and the player turn in a single end-turn resolution', () => {
    const { run, combat } = createCombat();
    const next = endPlayerTurn(combat, run);
    assert.equal(next.turn, 2);
    assert.ok(next.playerHp < combat.playerHp);
    assert.equal(next.phase, 'PLAYER_TURN');
  });

  it('applies a debuff and expires one stack after the enemy turn', () => {
    const { run, combat } = createCombat();
    const gaze = createCardInstance('weaken_gaze');
    const state = {
      ...combat,
      hand: [gaze],
      energy: 3,
      selectedEnemyUid: combat.enemies[0].uid,
    };
    const applied = playCardFromHand(state, gaze.uid, state.selectedEnemyUid, run);
    assert.equal(applied.enemies[0].statuses.weak, 2);
    const afterTurn = endPlayerTurn(applied, run);
    assert.equal(afterTurn.enemies[0].statuses.weak, 1);
  });

  it('uses player block to absorb incoming enemy damage', () => {
    const { run, combat } = createCombat();
    const state = { ...combat, playerBlock: 10 };
    const next = endPlayerTurn(state, run);
    assert.equal(next.playerHp, combat.playerHp);
  });

  it('ticks enemy statuses after the enemy action', () => {
    const { run, combat } = createCombat();
    const state = {
      ...combat,
      enemies: combat.enemies.map((enemy) => ({
        ...enemy,
        statuses: { ...enemy.statuses, burn: 2, poison: 2 },
      })),
    };
    const next = endPlayerTurn(state, run);
    assert.equal(next.enemies[0].statuses.burn, 1);
    assert.equal(next.enemies[0].statuses.poison, 1);
  });

  it('transitions to victory when the final enemy is killed', () => {
    const { run, combat } = createCombat();
    const strike = createCardInstance('strike');
    const state = {
      ...combat,
      hand: [strike],
      energy: 3,
      enemies: combat.enemies.map((enemy) => ({ ...enemy, hp: 1, block: 0 })),
      selectedEnemyUid: combat.enemies[0].uid,
    };
    const next = playCardFromHand(state, strike.uid, state.selectedEnemyUid, run);
    assert.equal(next.phase, 'VICTORY');
    assert.equal(next.enemies[0].hp, 0);
  });

  it('transitions to defeat when an enemy action reduces player HP to zero', () => {
    const { run, combat } = createCombat();
    const state = { ...combat, playerHp: 1, playerBlock: 0 };
    const next = endPlayerTurn(state, run);
    assert.equal(next.phase, 'DEFEAT');
    assert.equal(next.playerHp, 0);
  });
});

describe('save recovery and active combat persistence', () => {
  it('round-trips an active combat snapshot without dropping encounter state', () => {
    const { run, combat } = createCombat();
    const snapshot = {
      ...combat,
      turn: 4,
      playerHp: 37,
      energy: 1,
      enemies: combat.enemies.map((enemy) => ({ ...enemy, hp: 9, statuses: { burn: 3 } })),
    };
    const save = createDefaultSaveData();
    save.activeRun = { ...run, currentScreen: 'COMBAT', activeCombatEncounterIds: ['ash_stalker'], activeCombatState: snapshot };
    saveGameData(save);
    const loaded = loadSaveData();
    assert.equal(loaded.activeRun?.activeCombatState?.turn, 4);
    assert.equal(loaded.activeRun?.activeCombatState?.playerHp, 37);
    assert.equal(loaded.activeRun?.activeCombatState?.enemies[0].hp, 9);
    assert.equal(loaded.activeRun?.activeCombatState?.enemies[0].statuses.burn, 3);
  });

  it('recovers the last valid backup after primary save corruption', () => {
    const first = createDefaultSaveData();
    first.soulShards = 41;
    saveGameData(first);
    const second = { ...first, soulShards: 99 };
    saveGameData(second);
    storage.setItem('veilbound_ashen_crown_save', '{broken json');
    assert.equal(loadSaveData().soulShards, 41);
    assert.equal(storage.getItem('veilbound_ashen_crown_save_recovery'), '{broken json');
  });

  it('does not resurrect pre-reset progression from the backup', () => {
    const previous = createDefaultSaveData();
    previous.soulShards = 123;
    saveGameData(previous);
    storage.setItem('veilbound_ashen_crown_save_recovery', 'old damaged save');
    resetAllSaveData();
    assert.equal(storage.getItem('veilbound_ashen_crown_save_recovery'), null);
    storage.setItem('veilbound_ashen_crown_save', '{broken json');
    assert.equal(loadSaveData().soulShards, 20);
  });
});


describe('reward resolution idempotency', () => {
  it('converts one victory into one reward grant and rejects a repeated encounter resolution', () => {
    const { run, combat } = createCombat();
    const reward = {
      gold: 31, shards: 5, cardChoices: [createCardInstance('strike')],
      cardPicked: false, relicPicked: true,
    };
    const combatRun: RunState = { ...run, currentScreen: 'COMBAT' };
    const first = resolveCombatVictory(combatRun, {
      playerHp: combat.playerHp, turn: combat.turn, enemies: combat.enemies,
      isElite: false, reward,
    });
    assert.ok(first);
    assert.equal(first.gold, run.gold + reward.gold);
    assert.equal(first.earnedShards, run.earnedShards + reward.shards);
    assert.equal(first.enemiesDefeated, run.enemiesDefeated + combat.enemies.length);
    assert.equal(first.currentScreen, 'REWARD');
    assert.equal(resolveCombatVictory(first, {
      playerHp: combat.playerHp, turn: combat.turn, enemies: combat.enemies,
      isElite: false, reward,
    }), null);
  });

  it('grants a selected reward card only once', () => {
    const { run } = createCombat();
    const card = createCardInstance('strike');
    const rewardRun: RunState = {
      ...run, currentScreen: 'REWARD',
      activeReward: { gold: 0, shards: 0, cardChoices: [card], cardPicked: false, relicPicked: true },
    };
    const once = claimRewardCard(rewardRun, card);
    const twice = claimRewardCard(once, card);
    assert.equal(once.deck.length, run.deck.length + 1);
    assert.equal(twice.deck.length, once.deck.length);
    assert.equal(twice.activeReward?.cardPicked, true);
  });

  it('grants a relic and its associated bonus gold only once', () => {
    const { run } = createCombat();
    const rewardRun: RunState = {
      ...run, currentScreen: 'REWARD',
      activeReward: {
        gold: 0, shards: 0, cardChoices: [], cardPicked: true,
        relicPicked: false, relicId: 'cartographers_astrolabe',
      },
    };
    const once = claimRewardRelic(rewardRun);
    const twice = claimRewardRelic(once);
    assert.equal(once.gold, run.gold + 15);
    assert.equal(once.relics.filter((id) => id === 'cartographers_astrolabe').length, 1);
    assert.equal(twice.gold, once.gold);
    assert.equal(twice.relics.length, once.relics.length);
  });

  it('grants skip gold only once and advances a normal reward only once', () => {
    const { run } = createCombat();
    const rewardRun: RunState = {
      ...run, currentScreen: 'REWARD',
      activeReward: { gold: 0, shards: 0, cardChoices: [], cardPicked: false, relicPicked: true },
    };
    const once = skipRewardCard(rewardRun);
    const twice = skipRewardCard(once);
    assert.equal(once.gold, run.gold + 15);
    assert.equal(twice.gold, once.gold);
    const advanced = advancePastCombatReward(once);
    assert.equal(advanced?.currentScreen, 'EXPEDITION_MAP');
    assert.equal(advancePastCombatReward(advanced!), null);
  });

  it('persists reward collection flags and the claimed card across a reload', () => {
    const { run } = createCombat();
    const card = createCardInstance('strike');
    const rewardRun: RunState = {
      ...run, currentScreen: 'REWARD',
      activeReward: { gold: 0, shards: 0, cardChoices: [card], cardPicked: false, relicPicked: false, relicId: 'pale_compass' },
    };
    const save = createDefaultSaveData();
    save.activeRun = rewardRun;
    // Reset save-manager protection flags left by the corruption-recovery tests.
    loadSaveData();
    saveGameData(save);

    const reloaded = loadSaveData();
    assert.ok(reloaded.activeRun, getSaveLoadWarning() ?? 'Reward run failed save validation');
    const afterCard = claimRewardCard(reloaded.activeRun!, card);
    const afterRelic = claimRewardRelic(afterCard);
    saveGameData({ ...reloaded, activeRun: afterRelic });

    const resumed = loadSaveData().activeRun!;
    assert.equal(resumed.deck.length, run.deck.length + 1);
    assert.equal(resumed.relics.filter((id) => id === 'pale_compass').length, 1);
    assert.equal(resumed.activeReward?.cardPicked, true);
    assert.equal(resumed.activeReward?.relicPicked, true);
    assert.equal(claimRewardCard(resumed, card).deck.length, resumed.deck.length);
    assert.equal(claimRewardRelic(resumed).relics.length, resumed.relics.length);
  });

  it('finalizes a boss reward once and cannot bank its shards twice', () => {
    const { run } = createCombat();
    const save = createDefaultSaveData();
    const bossRun: RunState = {
      ...run, currentScreen: 'REWARD',
      activeReward: { gold: 0, shards: 0, cardChoices: [], cardPicked: true, relicPicked: true, isBossReward: true },
    };
    save.activeRun = bossRun;
    const first = finalizeBossReward(save);
    assert.ok(first);
    assert.equal(first.save.activeRun, null);
    assert.equal(first.save.totalVictories, save.totalVictories + 1);
    assert.equal(finalizeBossReward(first.save), null);
  });
});

describe('save schema validation and preservation', () => {
  it('sanitizes missing optional properties and invalid primitive collections safely', () => {
    const raw = {
      version: 1, soulShards: -40, settings: 'bad', characterProgress: [],
      unlockedRegions: [null, 'ashen_marches'], discoveredEnemies: 'not-an-array',
      worldState: null, activeRun: null, totalRuns: 'many', totalVictories: -2,
    };
    storage.setItem('veilbound_ashen_crown_save', JSON.stringify(raw));
    const loaded = loadSaveData();
    assert.equal(loaded.soulShards, 20);
    assert.equal(loaded.settings.masterVolume, 0.75);
    assert.deepEqual(loaded.discoveredEnemies, []);
    assert.equal(loaded.totalRuns, 0);
    assert.equal(loaded.totalVictories, 0);
    assert.ok(loaded.unlockedRegions.includes('ashen_marches'));
  });

  it('drops an invalid run while preserving permanent progression', () => {
    const save = createDefaultSaveData();
    save.soulShards = 77;
    storage.setItem('veilbound_ashen_crown_save', JSON.stringify({
      ...save, activeRun: { runId: 'partial', hp: 'high', map: [] },
    }));
    const loaded = loadSaveData();
    assert.equal(loaded.soulShards, 77);
    assert.equal(loaded.activeRun, null);
    assert.match(getSaveLoadWarning() ?? '', /expedition was damaged/i);
  });

  it('uses the last valid backup when the primary expedition payload is damaged', () => {
    const backup = createDefaultSaveData();
    backup.soulShards = 66;
    storage.setItem('veilbound_ashen_crown_save_backup', JSON.stringify(backup));
    const damagedPrimary = JSON.stringify({
      ...createDefaultSaveData(), soulShards: 99,
      activeRun: { runId: 'damaged-run', hp: 10, map: null },
    });
    storage.setItem('veilbound_ashen_crown_save', damagedPrimary);
    const loaded = loadSaveData();
    assert.equal(loaded.soulShards, 66);
    assert.equal(loaded.activeRun, null);
    assert.match(getSaveLoadWarning() ?? '', /backup is being used/i);
    assert.equal(storage.getItem('veilbound_ashen_crown_save'), damagedPrimary);
  });

  it('discards an invalid combat snapshot but keeps a valid expedition', () => {
    const { run } = createCombat();
    const save = createDefaultSaveData();
    save.activeRun = {
      ...run, currentScreen: 'COMBAT', activeCombatEncounterIds: ['ash_stalker'],
      activeCombatState: { phase: 'PLAYER_TURN', hand: 'not-an-array' } as unknown as RunState['activeCombatState'],
    };
    storage.setItem('veilbound_ashen_crown_save', JSON.stringify(save));
    const loaded = loadSaveData();
    assert.ok(loaded.activeRun);
    assert.equal(loaded.activeRun.activeCombatState, undefined);
    assert.equal(loaded.activeRun.currentScreen, 'COMBAT');
  });

  it('does not overwrite a future-version backup behind a damaged primary', () => {
    const current = { ...createDefaultSaveData(), soulShards: 88, activeRun: { runId: 'damaged' } };
    const futureBackup = JSON.stringify({ ...createDefaultSaveData(), version: 3, futureField: true });
    storage.setItem('veilbound_ashen_crown_save', JSON.stringify(current));
    storage.setItem('veilbound_ashen_crown_save_backup', futureBackup);
    const loaded = loadSaveData();
    assert.equal(loaded.soulShards, 88);
    assert.match(getSaveLoadWarning() ?? '', /backup uses unsupported save version 3/i);
    saveGameData(loaded);
    assert.equal(storage.getItem('veilbound_ashen_crown_save_backup'), futureBackup);
  });

  it('preserves a future-version backup during an otherwise valid save', () => {
    const current = createDefaultSaveData();
    // Reset module-level save protection from the preceding incompatibility tests.
    loadSaveData();
    saveGameData(current);
    const futureBackup = JSON.stringify({ ...createDefaultSaveData(), version: 4, futureField: 'keep' });
    storage.setItem('veilbound_ashen_crown_save_backup', futureBackup);
    saveGameData({ ...current, soulShards: 44 });
    assert.equal(storage.getItem('veilbound_ashen_crown_save_backup'), futureBackup);
    assert.equal(loadSaveData().soulShards, 44);
  });

  it('refuses to downgrade or overwrite a future-version primary save', () => {
    const future = JSON.stringify({ ...createDefaultSaveData(), version: 2, futureField: { value: 99 } });
    const backup = JSON.stringify(createDefaultSaveData());
    storage.setItem('veilbound_ashen_crown_save', future);
    storage.setItem('veilbound_ashen_crown_save_backup', backup);
    const loaded = loadSaveData();
    assert.equal(loaded.version, 1);
    assert.equal(storage.getItem('veilbound_ashen_crown_save'), future);
    assert.match(getSaveLoadWarning() ?? '', /version 2/i);
    saveGameData(loaded);
    assert.equal(storage.getItem('veilbound_ashen_crown_save'), future);
  });

  it('does not overwrite corrupt primary data when no valid backup exists', () => {
    const corrupt = '{partial write';
    storage.setItem('veilbound_ashen_crown_save', corrupt);
    assert.equal(loadSaveData().version, 1);
    saveGameData(createDefaultSaveData());
    assert.equal(storage.getItem('veilbound_ashen_crown_save'), corrupt);
    assert.match(getSaveLoadWarning() ?? '', /left untouched/i);
  });

  it('preserves the intentional reset behavior after an incompatible save is detected', () => {
    storage.setItem('veilbound_ashen_crown_save', JSON.stringify({ version: 99 }));
    loadSaveData();
    const fresh = resetAllSaveData();
    assert.equal(fresh.soulShards, 20);
    assert.equal(loadSaveData().soulShards, 20);
    assert.equal(JSON.parse(storage.getItem('veilbound_ashen_crown_save')!).version, 1);
  });
});
