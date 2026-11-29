/**
 * Versioned local persistence manager for Veilbound: Ashen Crown.
 * Cleanly separates permanent meta-progression, user settings, and temporary active run state.
 */

import { CHARACTERS } from '../data/characters';
import { REGIONS } from '../data/regions';
import type {
  CharacterMetaProgress,
  FactionId,
  GameSettings,
  SaveDataV1,
  WorldState,
} from '../types/game';

const STORAGE_KEY = 'veilbound_ashen_crown_save';
const BACKUP_STORAGE_KEY = `${STORAGE_KEY}_backup`;
const QUARANTINE_STORAGE_KEY = `${STORAGE_KEY}_recovery`;
const BACKUP_QUARANTINE_STORAGE_KEY = `${STORAGE_KEY}_backup_recovery`;
export const CURRENT_SAVE_VERSION = 1;

const ALL_FACTIONS: FactionId[] = [
  'iron_penitent',
  'drowned_choir',
  'blighted_circle',
  'sunken_court',
  'iron_bastion',
  'veil_archivists',
  'eclipse_vanguard',
];

export function createDefaultFactionReputation(): Record<FactionId, number> {
  return {
    iron_penitent: 0,
    drowned_choir: 0,
    blighted_circle: 0,
    sunken_court: 0,
    iron_bastion: 0,
    veil_archivists: 0,
    eclipse_vanguard: -10,
  };
}

export function createDefaultWorldState(): WorldState {
  const regionStability: Record<string, number> = {};
  for (const reg of REGIONS) {
    regionStability[reg.id] = 60;
  }
  return {
    expeditionCount: 0,
    activeEvents: [
      { eventId: 'merchant_caravan_boom', remainingRuns: 2 },
    ],
    regionStability,
    recentChronicle: [
      'Wayfarer caravans currently bolster supply roads across the Ashen Marches.',
    ],
  };
}

function clampVolume(val: unknown, fallback: number): number {
  if (typeof val !== 'number' || Number.isNaN(val)) return fallback;
  return Math.max(0, Math.min(1, val));
}

export function createDefaultSettings(): GameSettings {
  return {
    masterVolume: 0.75,
    sfxVolume: 0.85,
    musicVolume: 0.45,
    ambientVolume: 0.45,
    muted: false,
    combatSpeed: 'normal',
    fastAnimations: false,
    reducedMotion: false,
    confirmEndTurn: false,
    graphicsQuality: 'balanced',
  };
}

export function createDefaultCharacterProgress(unlockedByDefault: boolean): CharacterMetaProgress {
  return {
    unlocked: unlockedByDefault,
    runsAttempted: 0,
    runsWon: 0,
    highestDifficultyWon: null,
    unlockedNodeIds: [],
    xp: 0,
    questStep: 0,
    questCompleted: false,
    selectedAuraStyle: 'default',
    unlockedAuraStyles: ['default'],
    useAlternateAbility: false,
  };
}

export function createDefaultSaveData(): SaveDataV1 {
  const characterProgress: Record<string, CharacterMetaProgress> = {};
  for (const char of CHARACTERS) {
    characterProgress[char.id] = createDefaultCharacterProgress(char.unlockedByDefault);
  }

  return {
    version: CURRENT_SAVE_VERSION,
    lastUpdated: Date.now(),
    soulShards: 20, // Small starter grant so players can explore Sanctuary unlocks early
    settings: createDefaultSettings(),
    characterProgress,
    unlockedRegions: REGIONS.filter((r) => r.unlockedByDefault).map((r) => r.id),
    discoveredEnemies: [],
    discoveredSecrets: [],
    discoveredCards: [],
    factionReputation: createDefaultFactionReputation(),
    worldState: createDefaultWorldState(),
    completedContractIds: [],
    defeatedLegendaries: [],
    defeatedSecretBosses: [],
    unlockedQuestCards: [],
    activeRun: null,
    totalVictories: 0,
    totalRuns: 0,
  };
}

function isRecord(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function finiteNumber(value: unknown, fallback: number, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function isRestorableCombatSnapshot(value: unknown): value is import('../types/game').CombatState {
  if (!isRecord(value)) return false;
  const state = value;
  return (
    ['PLAYER_TURN', 'RESOLVING', 'ENEMY_TURN', 'VICTORY', 'DEFEAT'].includes(state.phase) &&
    Number.isFinite(state.turn) && state.turn >= 1 &&
    Number.isFinite(state.playerHp) && Number.isFinite(state.playerMaxHp) && state.playerMaxHp > 0 &&
    Number.isFinite(state.energy) && state.energy >= 0 &&
    Array.isArray(state.drawPile) && state.drawPile.every((card: unknown) => isRecord(card) && typeof card.uid === 'string' && typeof card.defId === 'string') &&
    Array.isArray(state.hand) && state.hand.every((card: unknown) => isRecord(card) && typeof card.uid === 'string' && typeof card.defId === 'string') &&
    Array.isArray(state.discardPile) && state.discardPile.every((card: unknown) => isRecord(card) && typeof card.uid === 'string' && typeof card.defId === 'string') &&
    Array.isArray(state.exhaustPile) && state.exhaustPile.every((card: unknown) => isRecord(card) && typeof card.uid === 'string' && typeof card.defId === 'string') &&
    Array.isArray(state.enemies) && state.enemies.every((enemy: unknown) => isRecord(enemy) && typeof enemy.uid === 'string') &&
    Array.isArray(state.companions) && Array.isArray(state.pendingVisualEvents) &&
    Array.isArray(state.combatLog) && state.combatLog.every((entry: unknown) => typeof entry === 'string') &&
    Array.isArray(state.activeTraps) && Array.isArray(state.activeReactions) &&
    Array.isArray(state.delayedEffects) && Array.isArray(state.activeTriggers)
  );
}

function isValidActiveRun(value: unknown): value is import('../types/game').RunState {
  if (!isRecord(value)) return false;
  const run = value;
  const screens = [
    'EXPEDITION_MAP', 'COMBAT', 'REWARD', 'SHOP', 'REST', 'EVENT', 'TREASURE',
    'SHRINE', 'LIBRARY', 'CAMP', 'COMPANION_ENCOUNTER', 'CURSED_ALTAR',
    'CROSSROADS', 'RARE_ENCOUNTER',
  ];
  if (
    typeof run.runId !== 'string' || typeof run.seed !== 'string' ||
    !CHARACTERS.some((character) => character.id === run.characterId) ||
    !REGIONS.some((region) => region.id === run.regionId) ||
    !['standard', 'penance', 'eclipse'].includes(run.difficulty) ||
    !Number.isFinite(run.hp) || !Number.isFinite(run.maxHp) ||
    run.maxHp <= 0 || run.hp < 0 || run.hp > run.maxHp ||
    !Number.isFinite(run.gold) || run.gold < 0 ||
    !Number.isFinite(run.earnedShards) || run.earnedShards < 0 ||
    !Array.isArray(run.deck) || !run.deck.every((card: unknown) =>
      isRecord(card) && typeof card.uid === 'string' && typeof card.defId === 'string'
    ) ||
    !Array.isArray(run.relics) || !run.relics.every((id: unknown) => typeof id === 'string') ||
    !isRecord(run.map) || !isRecord(run.map.nodes) ||
    !Object.values(run.map.nodes).every((node: unknown) => isRecord(node) &&
      typeof node.id === 'string' && typeof node.label === 'string' &&
      Number.isFinite(node.row) && Number.isFinite(node.col) &&
      Number.isFinite(node.xPct) && Number.isFinite(node.yPct) &&
      Array.isArray(node.connections) && node.connections.every((id: unknown) => typeof id === 'string') &&
      typeof node.visited === 'boolean' && typeof node.revealed === 'boolean') ||
    !Array.isArray(run.map.startNodeIds) || !run.map.startNodeIds.every((id: unknown) => typeof id === 'string') ||
    typeof run.map.bossNodeId !== 'string' ||
    typeof run.map.regionId !== 'string' || typeof run.map.seed !== 'string' ||
    !(run.map.currentNodeId === null || typeof run.map.currentNodeId === 'string') ||
    !screens.includes(run.currentScreen) ||
    !Number.isFinite(run.turnsTakenTotal) || run.turnsTakenTotal < 0 ||
    !Number.isFinite(run.enemiesDefeated) || run.enemiesDefeated < 0 ||
    !Number.isFinite(run.nodesCleared) || run.nodesCleared < 0
  ) return false;

  if (run.currentScreen === 'COMBAT' &&
      (!Array.isArray(run.activeCombatEncounterIds) ||
       !run.activeCombatEncounterIds.every((id: unknown) => typeof id === 'string'))) return false;
  if (run.activeCombatState !== undefined && !isRestorableCombatSnapshot(run.activeCombatState)) {
    // An invalid optional snapshot is discarded without sacrificing the otherwise valid run.
    run.activeCombatState = undefined;
    saveLoadWarning = 'The expedition is intact, but its combat snapshot was damaged. The encounter may need to be restarted safely.';
  }
  if (run.activeReward !== undefined) {
    const reward = run.activeReward;
    if (!isRecord(reward) || !Array.isArray(reward.cardChoices) ||
        !reward.cardChoices.every((card: unknown) => isRecord(card) &&
          typeof card.uid === 'string' && typeof card.defId === 'string' && typeof card.upgraded === 'boolean') ||
        !Number.isFinite(reward.gold) || reward.gold < 0 ||
        !Number.isFinite(reward.shards) || reward.shards < 0 ||
        typeof reward.cardPicked !== 'boolean' || typeof reward.relicPicked !== 'boolean' ||
        (reward.relicId !== undefined && typeof reward.relicId !== 'string')) {
      run.activeReward = undefined;
      if (run.currentScreen === 'REWARD') run.currentScreen = 'EXPEDITION_MAP';
      saveLoadWarning = 'The saved reward choices were damaged. The expedition was recovered and returned to its map.';
    }
  }
  if (run.currentScreen === 'SHOP' &&
      (!isRecord(run.activeShop) || !Array.isArray(run.activeShop.cards) ||
       !Number.isFinite(run.activeShop.healPrice) || !Number.isFinite(run.activeShop.removeCardPrice))) {
    run.activeShop = undefined;
    run.currentScreen = 'EXPEDITION_MAP';
    saveLoadWarning = 'The saved shop inventory was damaged. The expedition was returned to its map.';
  }
  if (run.currentScreen === 'TREASURE' &&
      (!isRecord(run.activeTreasure) || typeof run.activeTreasure.isHidden !== 'boolean' ||
       !Number.isFinite(run.activeTreasure.gold) || !Number.isFinite(run.activeTreasure.shards))) {
    run.activeTreasure = undefined;
    run.currentScreen = 'EXPEDITION_MAP';
    saveLoadWarning = 'The saved treasure payload was damaged. The expedition was returned to its map.';
  }
  if (['SHRINE', 'LIBRARY', 'CAMP', 'COMPANION_ENCOUNTER', 'CURSED_ALTAR', 'CROSSROADS', 'RARE_ENCOUNTER'].includes(run.currentScreen) &&
      (!isRecord(run.activeLocation) || typeof run.activeLocation.title !== 'string' ||
       typeof run.activeLocation.description !== 'string')) {
    run.activeLocation = undefined;
    run.currentScreen = 'EXPEDITION_MAP';
    saveLoadWarning = 'The saved encounter location was damaged. The expedition was returned to its map.';
  }
  if (run.currentScreen === 'EVENT' && typeof run.activeEventId !== 'string') {
    run.currentScreen = 'EXPEDITION_MAP';
  }
  return true;
}

let saveLoadWarning: string | null = null;
let incompatiblePrimarySave = false;
let protectedCorruptSave = false;

export function getSaveLoadWarning(): string | null {
  return saveLoadWarning;
}

function migrateAndSanitize(raw: Record<string, any>): SaveDataV1 {
  const fallback = createDefaultSaveData();
  const rawSettings = isRecord(raw.settings) ? raw.settings : {};
  const derivedCombatSpeed =
    rawSettings.combatSpeed === 'deliberate' ||
    rawSettings.combatSpeed === 'normal' ||
    rawSettings.combatSpeed === 'fast'
      ? rawSettings.combatSpeed
      : rawSettings.fastAnimations === true ? 'fast' : 'normal';

  const mergedSettings: GameSettings = {
    ...fallback.settings,
    masterVolume: clampVolume(rawSettings.masterVolume, fallback.settings.masterVolume),
    sfxVolume: clampVolume(rawSettings.sfxVolume, fallback.settings.sfxVolume),
    musicVolume: clampVolume(rawSettings.musicVolume, fallback.settings.musicVolume),
    ambientVolume: clampVolume(rawSettings.ambientVolume, fallback.settings.ambientVolume),
    muted: typeof rawSettings.muted === 'boolean' ? rawSettings.muted : fallback.settings.muted,
    combatSpeed: derivedCombatSpeed,
    fastAnimations: derivedCombatSpeed === 'fast',
    reducedMotion: typeof rawSettings.reducedMotion === 'boolean' ? rawSettings.reducedMotion : false,
    confirmEndTurn: typeof rawSettings.confirmEndTurn === 'boolean' ? rawSettings.confirmEndTurn : false,
    graphicsQuality: ['high', 'balanced', 'lite'].includes(rawSettings.graphicsQuality)
      ? rawSettings.graphicsQuality : 'balanced',
  };

  const mergedCharacters: Record<string, CharacterMetaProgress> = { ...fallback.characterProgress };
  const sourceCharacters = isRecord(raw.characterProgress) ? raw.characterProgress : {};
  for (const char of CHARACTERS) {
    const existing = sourceCharacters[char.id];
    if (!isRecord(existing)) continue;
    const base = createDefaultCharacterProgress(char.unlockedByDefault);
    mergedCharacters[char.id] = {
      ...base,
      unlocked: char.unlockedByDefault || existing.unlocked === true,
      runsAttempted: finiteNumber(existing.runsAttempted, 0),
      runsWon: finiteNumber(existing.runsWon, 0),
      highestDifficultyWon: ['standard', 'penance', 'eclipse'].includes(existing.highestDifficultyWon)
        ? existing.highestDifficultyWon : null,
      unlockedNodeIds: stringArray(existing.unlockedNodeIds),
      xp: finiteNumber(existing.xp, 0),
      questStep: finiteNumber(existing.questStep, 0),
      questCompleted: existing.questCompleted === true,
      selectedAuraStyle: ['default', 'ascended', 'eclipse'].includes(existing.selectedAuraStyle)
        ? existing.selectedAuraStyle : 'default',
      unlockedAuraStyles: stringArray(existing.unlockedAuraStyles).filter((id) =>
        ['default', 'ascended', 'eclipse'].includes(id)
      ).length ? stringArray(existing.unlockedAuraStyles).filter((id) =>
        ['default', 'ascended', 'eclipse'].includes(id)
      ) as CharacterMetaProgress['unlockedAuraStyles'] : ['default'],
      useAlternateAbility: existing.useAlternateAbility === true,
    };
  }

  const unlockedRegions = Array.from(new Set([
    ...fallback.unlockedRegions,
    ...stringArray(raw.unlockedRegions),
  ]));
  const mergedFactionRep: Record<FactionId, number> = { ...fallback.factionReputation };
  const sourceRep = isRecord(raw.factionReputation) ? raw.factionReputation : {};
  for (const factionId of ALL_FACTIONS) {
    if (typeof sourceRep[factionId] === 'number' && Number.isFinite(sourceRep[factionId])) {
      mergedFactionRep[factionId] = Math.max(-100, Math.min(100, Math.round(sourceRep[factionId])));
    }
  }

  const sourceWorld = isRecord(raw.worldState) ? raw.worldState : {};
  const sourceStability = isRecord(sourceWorld.regionStability) ? sourceWorld.regionStability : {};
  const regionStability = { ...fallback.worldState.regionStability };
  for (const [regionId, value] of Object.entries(sourceStability)) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      regionStability[regionId] = Math.max(0, Math.min(100, value));
    }
  }
  const activeRun = raw.activeRun === null || raw.activeRun === undefined
    ? null
    : isValidActiveRun(raw.activeRun) ? raw.activeRun : null;
  if (raw.activeRun != null && !activeRun) {
    saveLoadWarning = 'The saved expedition was damaged and could not be safely resumed. Your permanent progression was recovered.';
  }

  return {
    version: CURRENT_SAVE_VERSION,
    lastUpdated: finiteNumber(raw.lastUpdated, Date.now()),
    soulShards: typeof raw.soulShards === 'number' && Number.isFinite(raw.soulShards) && raw.soulShards >= 0 ? raw.soulShards : fallback.soulShards,
    settings: mergedSettings,
    characterProgress: mergedCharacters,
    unlockedRegions,
    discoveredEnemies: stringArray(raw.discoveredEnemies),
    discoveredSecrets: stringArray(raw.discoveredSecrets),
    discoveredCards: stringArray(raw.discoveredCards),
    factionReputation: mergedFactionRep,
    worldState: {
      expeditionCount: finiteNumber(sourceWorld.expeditionCount, 0),
      activeEvents: Array.isArray(sourceWorld.activeEvents)
        ? sourceWorld.activeEvents.filter((event: unknown) => isRecord(event) &&
            typeof event.eventId === 'string' && Number.isFinite(event.remainingRuns))
        : fallback.worldState.activeEvents,
      regionStability,
      recentChronicle: stringArray(sourceWorld.recentChronicle).slice(-6),
    },
    completedContractIds: stringArray(raw.completedContractIds),
    defeatedLegendaries: stringArray(raw.defeatedLegendaries),
    defeatedSecretBosses: stringArray(raw.defeatedSecretBosses),
    unlockedQuestCards: stringArray(raw.unlockedQuestCards),
    activeRun,
    totalVictories: finiteNumber(raw.totalVictories, 0),
    totalRuns: finiteNumber(raw.totalRuns, 0),
  };
}

type StoredSaveResult =
  | { kind: 'empty' }
  | { kind: 'valid'; data: SaveDataV1 }
  | { kind: 'degraded'; data: SaveDataV1 }
  | { kind: 'corrupt' }
  | { kind: 'incompatible'; version: number };

function parseStoredSave(raw: string | null): StoredSaveResult {
  if (!raw) return { kind: 'empty' };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || typeof parsed.version !== 'number' || !Number.isInteger(parsed.version)) {
      return { kind: 'corrupt' };
    }
    if (parsed.version !== CURRENT_SAVE_VERSION) {
      return { kind: 'incompatible', version: parsed.version };
    }
    const data = migrateAndSanitize(parsed);
    if (
      (parsed.activeRun != null && data.activeRun === null) ||
      (isRecord(parsed.activeRun) && parsed.activeRun.activeCombatState !== undefined &&
        data.activeRun?.activeCombatState === undefined)
    ) return { kind: 'degraded', data };
    return { kind: 'valid', data };
  } catch {
    return { kind: 'corrupt' };
  }
}

export function loadSaveData(): SaveDataV1 {
  saveLoadWarning = null;
  incompatiblePrimarySave = false;
  protectedCorruptSave = false;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const primary = parseStoredSave(raw);
    if (primary.kind === 'valid') return primary.data;
    if (primary.kind === 'degraded') {
      const backupRaw = localStorage.getItem(BACKUP_STORAGE_KEY);
      const backup = parseStoredSave(backupRaw);
      if (backup.kind === 'valid' && backupRaw) {
        // Keep the damaged-but-partially-readable primary intact. The backup is
        // used for this session; the next successful save will rotate the old
        // primary into the backup slot instead of silently discarding it.
        saveLoadWarning = 'The main save contained a damaged expedition. Your last valid backup is being used; the original file has been preserved until the next successful save.';
        return backup.data;
      }
      if (backup.kind === 'incompatible') {
        incompatiblePrimarySave = true;
        protectedCorruptSave = true;
        saveLoadWarning = `The backup uses unsupported save version ${backup.version}. Both files have been preserved and saving is paused until a deliberate reset.`;
        return primary.data;
      }
      if (backup.kind === 'corrupt' && backupRaw) {
        try { localStorage.setItem(BACKUP_QUARANTINE_STORAGE_KEY, backupRaw); } catch { /* Keep the damaged backup untouched if possible. */ }
      }
      return primary.data;
    }

    if (primary.kind === 'incompatible') {
      incompatiblePrimarySave = true;
      saveLoadWarning = `This save uses version ${primary.version}, while this game supports version ${CURRENT_SAVE_VERSION}. It has been left untouched; start a deliberate reset only if you accept losing access to that save in this game version.`;
      return createDefaultSaveData();
    }

    const backupRaw = localStorage.getItem(BACKUP_STORAGE_KEY);
    const backup = parseStoredSave(backupRaw);
    if (backup.kind === 'valid' && backupRaw) {
      if (primary.kind === 'corrupt' && raw) {
        try { localStorage.setItem(QUARANTINE_STORAGE_KEY, raw); } catch { /* Preserve recovery in memory if possible. */ }
      }
      try { localStorage.setItem(STORAGE_KEY, backupRaw); } catch { /* Recovery remains in memory. */ }
      saveLoadWarning = primary.kind === 'corrupt'
        ? 'The main save was damaged. Your last valid backup has been restored, and the damaged file was preserved separately.'
        : 'The main save was missing. Your last valid backup has been restored.';
      return backup.data;
    }
    if (backup.kind === 'incompatible') {
      incompatiblePrimarySave = true;
      protectedCorruptSave = true;
      saveLoadWarning = `The available backup uses unsupported save version ${backup.version}. Both stored files have been left untouched.`;
      return createDefaultSaveData();
    }

    if (primary.kind === 'empty' && backup.kind === 'empty') {
      const fresh = createDefaultSaveData();
      saveGameData(fresh);
      return fresh;
    }
    protectedCorruptSave = primary.kind === 'corrupt';
    saveLoadWarning = 'The save files could not be read. They have been left untouched; a fresh session is available, but existing data may be recoverable.';
    return createDefaultSaveData();
  } catch {
    saveLoadWarning = 'Browser storage is unavailable. Progress cannot currently be saved in this session.';
    return createDefaultSaveData();
  }
}

export function saveGameData(data: SaveDataV1): void {
  if (incompatiblePrimarySave || protectedCorruptSave) return;
  try {
    const payload: SaveDataV1 = {
      ...data,
      version: CURRENT_SAVE_VERSION,
      lastUpdated: Date.now(),
    };
    const serialized = JSON.stringify(payload);
    const previousRaw = localStorage.getItem(STORAGE_KEY);
    const existingBackupRaw = localStorage.getItem(BACKUP_STORAGE_KEY);
    const existingBackupKind = parseStoredSave(existingBackupRaw).kind;
    localStorage.setItem(STORAGE_KEY, serialized);
    const previousKind = parseStoredSave(previousRaw).kind;
    if (existingBackupKind === 'incompatible') {
      // A backup from a newer game version is never replaced by this version.
    } else {
      if (existingBackupKind === 'corrupt' && existingBackupRaw) {
        try { localStorage.setItem(BACKUP_QUARANTINE_STORAGE_KEY, existingBackupRaw); } catch { /* Preserve where possible. */ }
      }
      if (previousKind === 'valid' || previousKind === 'degraded') {
        try { localStorage.setItem(BACKUP_STORAGE_KEY, previousRaw as string); } catch { /* Best effort. */ }
      }
    }
  } catch {
    // Ignore storage quota errors gracefully.
  }
}

export function resetAllSaveData(): SaveDataV1 {
  incompatiblePrimarySave = false;
  protectedCorruptSave = false;
  saveLoadWarning = null;
  const fresh = createDefaultSaveData();

  // A deliberate full reset must remove the previous recovery point as well.
  // Otherwise a later primary-save corruption could silently resurrect the
  // progression the player explicitly chose to erase.
  try {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(BACKUP_STORAGE_KEY);
    localStorage.removeItem(QUARANTINE_STORAGE_KEY);
    localStorage.removeItem(BACKUP_QUARANTINE_STORAGE_KEY);
  } catch {
    // Storage may be unavailable (for example, private browsing restrictions).
  }

  saveGameData(fresh);
  return fresh;
}
