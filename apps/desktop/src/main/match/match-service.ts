import { z } from 'zod';
import { diagnosticEvent, diagnosticPhase, recordDiagnostic } from '../diagnostics/logger';
import type { Diagnostic } from '../../shared/diagnostics';
import type { Lane, MatchSummary, PlayerDataErrorCode, PlayerSnapshot, QueueScope } from '../../shared/domain';
import type { LiveMatch, LiveRoster } from '../../shared/ipc';
import { formatRank } from '../../shared/rank';
import type { LcuClient } from '../lcu/http-client';
import { adaptMatchHistory, describeQueue, matchHistoryResponseSchema } from '../lcu/match-adapter';
import type { SgpClient } from '../sgp/sgp-client';
import { LcuStaticDataCache, type LcuStaticDataProvider } from '../lcu/static-data-cache';
import { optionalWithin } from '../lcu/optional-data';
import type { PersonalHistoryService } from '../history/personal-history-service';
import { readHistorySource } from '../history/history-source';
import { historyErrorReason, historyErrorSource, isTransientHistoryError } from '../../shared/history-error';

const participantSchema = z.object({
  summonerId: z.union([z.string(), z.number()]),
  summonerName: z.string().optional().catch(undefined).transform(value => value ?? ''),
  teamId: z.number().int().optional().catch(undefined),
  selectedPosition: z.string().optional().catch(undefined),
  championId: z.number().int().nonnegative(),
  isLocalPlayer: z.boolean().optional().catch(undefined),
  puuid: z.string().min(1).optional().catch(undefined)
});

const gameflowTeamSchema = z.array(participantSchema).refine(
  (team) => team.length === 0 || team.length === 4 || team.length === 5,
  'Gameflow team must be empty or contain four or five players'
);

const championSelectionSchema = z.object({
  puuid: z.string(),
  championId: z.number().int().nonnegative()
});

const sessionSchema = z.object({
  phase: z.string().optional(),
  gameData: z.object({
    gameId: z.union([z.string(), z.number()]).optional(),
    teamOne: gameflowTeamSchema,
    teamTwo: gameflowTeamSchema,
    queue: z.object({ id: z.number().int().nonnegative() }).optional().catch(undefined),
    queueId: z.number().int().nonnegative().optional(),
    playerChampionSelections: z.array(championSelectionSchema).optional()
  })
});

const champSelectParticipantSchema = z.object({
  cellId: z.number().int().optional(),
  summonerId: z.union([z.string(), z.number()]),
  championId: z.number().int().nonnegative(),
  assignedPosition: z.string().optional().catch(undefined),
  gameName: z.string().optional().catch(undefined),
  playerAlias: z.string().optional().catch(undefined),
  puuid: z.string().min(1).optional().catch(undefined)
});

const champSelectSessionSchema = z.object({
  myTeam: z.array(champSelectParticipantSchema).length(5),
  theirTeam: z.array(champSelectParticipantSchema).max(5).nullish().transform(value => value ?? []),
  queueId: z.number().int().nonnegative().optional(),
  localPlayerCellId: z.number().int().optional()
});

const currentSummonerSchema = z.object({ summonerId: z.union([z.string(), z.number()]), gameName: z.string().optional().catch(undefined), tagLine: z.string().optional().catch(undefined), displayName: z.string().optional().catch(undefined), puuid: z.string().min(1).optional().catch(undefined) });
const rankedStatsSchema = z.object({
  queues: z.array(z.object({
    queueType: z.string(), tier: z.string(), division: z.string(), leaguePoints: z.number().int()
  }))
});
const summonerIdentitySchema = z.object({
  gameName: z.string().optional(),
  tagLine: z.string().optional(),
  displayName: z.string().optional(),
  puuid: z.string().optional()
});

const matchHistorySchema = matchHistoryResponseSchema;
const retryDelays = [250, 750] as const;
const lanes = new Set<Lane>(['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY', 'UNKNOWN']);
const standardPositions = new Set(['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY']);
type Participant = z.infer<typeof participantSchema> & { teamId: number };
type CurrentSummoner = z.infer<typeof currentSummonerSchema>;

function summonerName(identity?: { gameName?: string; tagLine?: string; displayName?: string }): string {
  const gameName = identity?.gameName?.trim();
  const tagLine = identity?.tagLine?.trim();
  return gameName ? `${gameName}${tagLine ? `#${tagLine}` : ''}` : identity?.displayName?.trim() ?? '';
}

interface LoadedRoster {
  participants: Participant[];
  gameId?: string;
  local?: Participant;
  localTeamId: number | null;
  queueId: number;
  modeName: string;
  positionOrderReliable: boolean;
  currentSummoner?: CurrentSummoner;
  champSelectFallback: boolean;
}

export interface MatchServiceOptions {
  personalHistory?: Pick<PersonalHistoryService, 'loadForLive'>;
  onSnapshot?: (match: LiveMatch) => void;
  sleep?: (milliseconds: number) => Promise<void>;
  cache?: MatchSnapshotCache;
  sgp?: SgpClient;
  staticData?: LcuStaticDataProvider;
}

export interface MatchSnapshotCache {
  get(playerId: string, scope: QueueScope): PlayerSnapshot | null;
  put(snapshot: PlayerSnapshot): void;
}

function laneOf(value: string | undefined): Lane {
  return value && lanes.has(value as Lane) ? (value as Lane) : 'UNKNOWN';
}

function isTransient(error: unknown): boolean {
  return isTransientHistoryError(error);
}

function classifyHistoryError(error: unknown, source: 'lcu' | 'sgp'): PlayerDataErrorCode {
  const reason = historyErrorReason(error);
  if (reason === 'PRIVACY') return 'PRIVACY_RESTRICTED';
  if (reason === 'CONNECTION' || reason === 'AUTH') return 'CLIENT_UNAVAILABLE';
  if (reason === 'SCHEMA' || reason === 'TOO_LARGE') return 'INVALID_RESPONSE';
  if (source === 'sgp') return 'DATA_SERVICE_UNAVAILABLE';
  return 'UNKNOWN';
}

interface MatchCancelledError extends Error { code: 'MATCH_CANCELLED' }
function cancelled(): MatchCancelledError {
  return Object.assign(new Error('Live match request cancelled'), { code: 'MATCH_CANCELLED' as const });
}

function checkCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw cancelled();
}

function hasReliablePositions(team: z.infer<typeof participantSchema>[]): boolean {
  const positions = team.map((participant) => participant.selectedPosition);
  return positions.every((position): position is string => position !== undefined && standardPositions.has(position))
    && new Set(positions).size === standardPositions.size;
}

async function mapLimit<T, R>(items: T[], limit: number, mapper: (item: T) => Promise<R>, signal?: AbortSignal): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < items.length) {
      checkCancelled(signal);
      const index = next++;
      results[index] = await mapper(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

export class MatchService {
  private readonly personalHistory: MatchServiceOptions['personalHistory'];
  private readonly onSnapshot: MatchServiceOptions['onSnapshot'];
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly cache: MatchSnapshotCache | undefined;
  private readonly sgp: SgpClient | undefined;
  private readonly staticData: LcuStaticDataProvider;

  constructor(private readonly client: LcuClient, options: MatchServiceOptions = {}) {
    this.personalHistory = options.personalHistory;
    this.onSnapshot = options.onSnapshot;
    this.sleep = options.sleep ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
    this.cache = options.cache;
    this.sgp = options.sgp;
    this.staticData = options.staticData ?? new LcuStaticDataCache();
  }

  async loadLiveRoster(signal?: AbortSignal): Promise<LiveRoster> {
    const roster = await this.loadRoster(signal);
    return {
      players: roster.participants.map((participant) => {
        const isLocalPlayer = participant === roster.local;
        return {
          playerId: String(isLocalPlayer && roster.currentSummoner ? roster.currentSummoner.summonerId : participant.summonerId),
          displayName: (isLocalPlayer ? summonerName(roster.currentSummoner) : '') || participant.summonerName.trim() || (isLocalPlayer ? '我的账号' : '未知玩家'),
          teamId: participant.teamId,
          ...(roster.localTeamId === null ? {} : { isLocalTeam: participant.teamId === roster.localTeamId }),
          lane: laneOf(participant.selectedPosition),
          championId: participant.championId
        };
      }),
      ...(roster.gameId ? { gameId: roster.gameId } : {}),
      localTeamId: roster.localTeamId,
      queueId: roster.queueId,
      modeName: roster.modeName,
      positionOrderReliable: roster.positionOrderReliable
    };
  }

  async loadLiveMatch(_scope: QueueScope, onPlayer: (player: PlayerSnapshot) => void, signal?: AbortSignal): Promise<LiveMatch> {
    const completedPlayers: PlayerSnapshot[] = [];
    const roster = await this.loadRoster(signal);
    const {
      participants,
      local,
      localTeamId,
      queueId,
      modeName,
      positionOrderReliable,
      currentSummoner,
      champSelectFallback
    } = roster;
    checkCancelled(signal);
    const localPlayerId = local ? String(currentSummoner?.summonerId ?? local.summonerId) : undefined;
    const metadata = Promise.all([
      optionalWithin(Promise.resolve().then(() => { checkCancelled(signal); return this.staticData.getAssetVersion(this.client); }), signal),
      optionalWithin(Promise.resolve().then(() => { checkCancelled(signal); return this.staticData.getItemIconPaths(this.client); }), signal),
      optionalWithin(Promise.resolve().then(() => { checkCancelled(signal); return this.staticData.getChampionMetadata?.(this.client); }), signal)
    ]);
    const players = await mapLimit(participants, 4, async (participant) => {
      checkCancelled(signal);
      const isLocalPlayer = participant === local;
      let displayName = (isLocalPlayer ? summonerName(currentSummoner) : '') || participant.summonerName.trim();
      let playerPuuid = participant.puuid
        ?? (isLocalPlayer ? currentSummoner?.puuid : undefined);
      const hiddenIdentity = !isLocalPlayer && !playerPuuid
        && (String(participant.summonerId) === '0' || String(participant.summonerId).startsWith('-'));
      if (!hiddenIdentity && (!displayName || !playerPuuid)) {
        try {
          const identity = summonerIdentitySchema.parse(await this.client.get(
            `/lol-summoner/v1/summoners/${encodeURIComponent(String(participant.summonerId))}`,
            summonerIdentitySchema
          ));
          playerPuuid = playerPuuid ?? identity.puuid;
          if (!displayName) {
            displayName = summonerName(identity);
          }
        } catch {
          checkCancelled(signal);
        }
      }
      const lookupId = playerPuuid ?? String(participant.summonerId);
      const base = {
        playerId: String(isLocalPlayer && currentSummoner ? currentSummoner.summonerId : participant.summonerId),
        displayName: displayName || (isLocalPlayer ? '我的账号' : '未知玩家'),
        teamId: participant.teamId,
        ...(localTeamId === null ? {} : { isLocalTeam: participant.teamId === localTeamId }),
        lane: laneOf(participant.selectedPosition),
        championId: participant.championId,
        scope: 'all' as const,
        updatedAt: Date.now()
      };
      let cached: PlayerSnapshot | null = null;
      try {
        cached = this.cache?.get(base.playerId, 'all') ?? null;
      } catch {
        // Cache availability must not affect live LCU history loading.
      }
      checkCancelled(signal);
      let matches: MatchSummary[] | null = cached?.matches ?? null;
      let historyErrorCode: PlayerDataErrorCode | undefined;
      let diagnostic: Diagnostic | undefined;
      let rank = cached?.rank;
      // Start optional rank lookup alongside, not ahead of, required history.
      const rankRequest = !cached && !hiddenIdentity ? optionalWithin(Promise.resolve().then(async () => {
          checkCancelled(signal);
          return rankedStatsSchema.parse(playerPuuid && this.sgp
            ? await this.sgp.getRankedStats(playerPuuid)
            : await this.client.get(
              `/lol-ranked/v1/ranked-stats/${encodeURIComponent(lookupId)}`, rankedStatsSchema
            ));
        }), signal) : Promise.resolve(undefined);
      checkCancelled(signal);
      if (!cached && !hiddenIdentity) {
        const historySource: 'lcu' | 'sgp' = playerPuuid && this.sgp ? 'sgp' : 'lcu';
        try {
          const lcuSource = { kind: 'lcu' as const, read: () => this.getHistoryWithRetry(lookupId, isLocalPlayer, signal) };
          let rawHistory: unknown;
          if (playerPuuid && this.sgp) {
            rawHistory = await readHistorySource({ kind: 'sgp', read: () => this.sgp!.getHistory(playerPuuid!, 20) }, lcuSource);
          } else {
            rawHistory = await readHistorySource(lcuSource);
          }
          matches = adaptMatchHistory(rawHistory, { scope: 'all', limit: 20 });
        } catch (error) {
          checkCancelled(signal);
          const reason = historyErrorReason(error);
          const canRecover = base.playerId && base.playerId !== '0' && !base.playerId.startsWith('-')
            && !['AUTH', 'PRIVACY', 'RATE_LIMIT'].includes(reason)
            && (error as { code?: string } | null)?.code !== 'MATCH_CANCELLED';
          let failure = error;
          if (canRecover && this.personalHistory) {
            diagnosticEvent('history.fallback');
            try {
              matches = await this.personalHistory.loadForLive(base.playerId, playerPuuid, signal);
            } catch (fallbackError) {
              failure = fallbackError;
            }
            checkCancelled(signal);
          }
          if (matches === null) {
            const source = historyErrorSource(failure) ?? historySource;
            diagnostic = recordDiagnostic('live.player', failure, { source });
            historyErrorCode = classifyHistoryError(failure, historySource);
          }
        }
      }
      if (hiddenIdentity) { matches = null; historyErrorCode = 'PRIVACY_RESTRICTED'; }
      const [[assetVersion, itemIcons, championMetadata], ranked] = await Promise.all([metadata, rankRequest]);
      if (ranked) {
        const rankQueueType = queueId === 440 ? 'RANKED_FLEX_SR' : 'RANKED_SOLO_5x5';
        const selectedRank = ranked.queues.find(queue => queue.queueType === rankQueueType);
        if (selectedRank) rank = formatRank(selectedRank.tier, selectedRank.division, selectedRank.leaguePoints);
      }
      const itemIconPaths = itemIcons ?? {};
      const champions = championMetadata ?? {};
      checkCancelled(signal);
      const recentMatches = matches ?? [];
      const wins = recentMatches.filter((match) => match.win).length;
      const championMatches = recentMatches.filter((match) => match.championId === base.championId);
      const currentChampionWins = championMatches.filter((match) => match.win).length;
      const player: PlayerSnapshot = {
        ...base,
        ...(assetVersion === undefined ? {} : { assetVersion }),
        ...(champions[base.championId] ? { championName: champions[base.championId].name } : {}),
        itemIconPaths: Object.fromEntries(recentMatches.flatMap((match) => (match.itemIds ?? [])
          .filter((id) => itemIconPaths[String(id)])
          .map((id) => [String(id), itemIconPaths[String(id)]]))),
        ...(rank === undefined ? {} : { rank }),
        matches: recentMatches,
        sampleSize: recentMatches.length,
        wins,
        losses: recentMatches.length - wins,
        winRate: recentMatches.length ? wins / recentMatches.length : 0,
        currentChampionGames: championMatches.length,
        currentChampionWins,
        currentChampionWinRate: championMatches.length ? currentChampionWins / championMatches.length : 0,
        status: matches === null ? 'unavailable' : 'ready',
        ...(historyErrorCode === undefined ? {} : { errorCode: historyErrorCode }),
        ...(diagnostic ? { diagnostic } : {}),
        ...(matches === null ? { error: 'Player history is unavailable' } : {})
      };
      if (player.status === 'ready' && !cached) {
        checkCancelled(signal);
        try {
          this.cache?.put(player);
        } catch {
          // Persisting a fresh snapshot is best-effort.
        }
      }
      checkCancelled(signal);
      try {
        onPlayer(player);
        completedPlayers.push(player);
        this.onSnapshot?.({ players: [...completedPlayers], ...(roster.gameId ? { gameId: roster.gameId } : {}), localPlayerId, localTeamId, queueId, modeName, positionOrderReliable });
      } catch {
        // A stale or faulty renderer listener must not affect match loading.
      }
      return player;
    }, signal);
    checkCancelled(signal);
    return { players, ...(roster.gameId ? { gameId: roster.gameId } : {}), localPlayerId, localTeamId, queueId, modeName, positionOrderReliable };
  }

  private async loadRoster(signal?: AbortSignal): Promise<LoadedRoster> {
    checkCancelled(signal);
    const gameflowSession = sessionSchema.parse(
      await this.client.get('/lol-gameflow/v1/session', sessionSchema)
    );
    diagnosticPhase(gameflowSession.phase ?? 'unknown');
    checkCancelled(signal);
    let teamOne = gameflowSession.gameData.teamOne.map((participant) => ({ ...participant, teamId: participant.teamId ?? 100 }));
    let teamTwo = gameflowSession.gameData.teamTwo.map((participant) => ({ ...participant, teamId: participant.teamId ?? 200 }));
    let champSelectFallback = false;
    let champSelectQueueId: number | undefined;
    if (gameflowSession.phase === 'ChampSelect' || (teamOne.length === 0 && teamTwo.length === 0)) {
      const champSelect = champSelectSessionSchema.parse(
        await this.client.get('/lol-champ-select/v1/session', champSelectSessionSchema)
      );
      checkCancelled(signal);
      const normalizeTeam = (
        team: z.infer<typeof champSelectParticipantSchema>[],
        teamId: number,
        sideName: string
      ): Array<z.infer<typeof participantSchema> & { teamId: number }> => team.map((participant, index) => ({
        summonerId: String(participant.summonerId) === '0' && !(participant.cellId !== undefined && participant.cellId === champSelect.localPlayerCellId)
          ? String(-teamId - index - 1) : participant.summonerId,
        summonerName: participant.gameName?.trim() || participant.playerAlias?.trim() || `${sideName}玩家 ${index + 1}`,
        teamId,
        selectedPosition: participant.assignedPosition,
        championId: participant.championId,
        ...(participant.puuid ? { puuid: participant.puuid } : {}),
        ...(participant.cellId !== undefined && participant.cellId === champSelect.localPlayerCellId ? { isLocalPlayer: true } : {})
      }));
      teamOne = normalizeTeam(champSelect.myTeam, 100, '己方');
      teamTwo = normalizeTeam(champSelect.theirTeam, 200, '敌方');
      while (teamTwo.length < 5) teamTwo.push({ summonerId: String(-201 - teamTwo.length), summonerName: `敌方玩家 ${teamTwo.length + 1}`, teamId: 200, championId: 0 });
      champSelectQueueId = champSelect.queueId;
      champSelectFallback = true;
    }
    const queueId = gameflowSession.gameData.queue?.id
      ?? gameflowSession.gameData.queueId
      ?? champSelectQueueId
      ?? 0;
    const modeName = describeQueue(queueId);
    let currentSummoner: CurrentSummoner | undefined;
    try {
      currentSummoner = currentSummonerSchema.parse(
        await this.client.get('/lol-summoner/v1/current-summoner', currentSummonerSchema)
      );
    } catch {
      checkCancelled(signal);
      currentSummoner = undefined;
    }
    const isCurrentSummoner = (participant: Participant): boolean => !!currentSummoner && (
      (String(currentSummoner.summonerId) !== '0' && String(participant.summonerId) === String(currentSummoner.summonerId))
      || (!!currentSummoner.puuid && participant.puuid === currentSummoner.puuid)
    );
    const localAlreadyPresent = [...teamOne, ...teamTwo].some(participant => isCurrentSummoner(participant) || participant.isLocalPlayer);
    if (!champSelectFallback && !localAlreadyPresent && currentSummoner?.puuid && teamOne.length + teamTwo.length === 9) {
      const selection = gameflowSession.gameData.playerChampionSelections?.find(
        (entry) => entry.puuid === currentSummoner?.puuid
      );
      const incompleteTeam = teamOne.length === 4 ? teamOne : teamTwo.length === 4 ? teamTwo : undefined;
      const teamId = teamOne.length === 4 ? 100 : teamTwo.length === 4 ? 200 : undefined;
      if (selection && incompleteTeam && teamId !== undefined) {
        incompleteTeam.push({
          summonerId: currentSummoner.summonerId,
          summonerName: summonerName(currentSummoner) || '我的账号',
          puuid: currentSummoner.puuid,
          teamId,
          championId: selection.championId,
          isLocalPlayer: true
        });
      }
    }
    if (teamOne.length !== 5 || teamTwo.length !== 5) {
      throw new Error('Live roster is incomplete');
    }
    const positionOrderReliable = queueId !== 0 && queueId !== 450
      && hasReliablePositions(teamOne)
      && hasReliablePositions(teamTwo);
    const allParticipants = [...teamOne, ...teamTwo];
    const local = allParticipants.find(isCurrentSummoner)
      ?? allParticipants.find((participant) => participant.isLocalPlayer);
    const localTeamId = local?.teamId ?? (champSelectFallback ? 100 : null);
    const participants: Participant[] = local ? [
      ...allParticipants.filter((participant) => participant.teamId === localTeamId),
      ...allParticipants.filter((participant) => participant.teamId !== localTeamId)
    ] : allParticipants;
    checkCancelled(signal);
    const gameId = gameflowSession.gameData.gameId === undefined
      ? undefined
      : String(gameflowSession.gameData.gameId);
    return { participants, ...(gameId ? { gameId } : {}), ...(local ? { local } : {}), localTeamId, queueId, modeName, positionOrderReliable, ...(currentSummoner ? { currentSummoner } : {}), champSelectFallback };
  }

  private async getHistoryWithRetry(playerId: string, useCurrentSummonerRoute = false, signal?: AbortSignal): Promise<unknown> {
    for (let attempt = 0; ; attempt += 1) {
      checkCancelled(signal);
      try {
        const result = await this.client.get(
          useCurrentSummonerRoute
            ? '/lol-match-history/v1/products/lol/current-summoner/matches?begIndex=0&endIndex=20'
            : `/lol-match-history/v1/products/lol/${encodeURIComponent(playerId)}/matches?begIndex=0&endIndex=20`,
          matchHistorySchema
        );
        checkCancelled(signal);
        return result;
      } catch (error) {
        checkCancelled(signal);
        if (!isTransient(error) || attempt >= retryDelays.length) throw error;
        await this.sleep(retryDelays[attempt]);
        checkCancelled(signal);
      }
    }
  }
}
