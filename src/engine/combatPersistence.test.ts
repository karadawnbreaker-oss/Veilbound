import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { initializeCombat, endPlayerTurn, playCardFromHand } from './combatEngine';
import { createDefaultSaveData, loadSaveData, resetAllSaveData, saveGameData } from './saveManager';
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
    save.activeRun = { ...run, currentScreen: 'COMBAT', activeCombatState: snapshot };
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
  });

  it('does not resurrect pre-reset progression from the backup', () => {
    const previous = createDefaultSaveData();
    previous.soulShards = 123;
    saveGameData(previous);
    resetAllSaveData();
    storage.setItem('veilbound_ashen_crown_save', '{broken json');
    assert.equal(loadSaveData().soulShards, 20);
  });
});
