import { INPUT_TEST } from '../shared/input-test';
import { contextBridge, ipcRenderer } from 'electron';
import { z } from 'zod';
import { DIAGNOSTICS_EXPORT, LIVE_DIAGNOSTIC, diagnosticExportSchema, liveDiagnosticEventSchema, type Diagnostic } from '../shared/diagnostics';
import { UPDATE_CANCEL, UPDATE_CHECK, UPDATE_DOWNLOAD, UPDATE_INSTALL, UPDATE_STATE, UPDATE_STATUS, updateDownloadSchema, updateSchema, versionSchema, type UpdateDownloadState } from '../shared/updates';
import { COPY_TEAM_HISTORY, type CopySide, ENEMY_HISTORY_COPIED_CHANNEL } from '../shared/enemy-history';
import { DONATION_CONFIG_CHANNEL, DONATION_IMAGE_CHANNEL, donationConfigSchema, donationImageSchema } from '../shared/donation';
import { FEEDBACK_CONTEXT_CHANNEL, FEEDBACK_SUBMIT_CHANNEL, feedbackContextSchema, feedbackInputSchema, feedbackResultSchema, type FeedbackInput } from '../shared/feedback';
import type { PersonalHistorySnapshot, PlayerSnapshot, QueueScope } from '../shared/domain';
import {
  MATCH_GET_CHANNEL,
  APP_VERSION_CHANNEL,
  MATCH_ROSTER_GET_CHANNEL,
  MATCH_CANCEL_CHANNEL,
  MATCH_RETRY_CHANNEL,
  GAMEFLOW_PHASE_GET_CHANNEL,
  GAMEFLOW_SESSION_GET_CHANNEL,
  CHAMPION_GUIDE_GET_CHANNEL,
  CHAMPION_CATALOG_GET_CHANNEL,
  CHAMPION_DETAILS_GET_CHANNEL,
  PERSONAL_HISTORY_GET_CHANNEL,
  PERSONAL_MATCH_DETAIL_CHANNEL,
  PERSONAL_MATCH_DETAIL_CANCEL_CHANNEL,
  personalMatchDetailRequestSchema,
  personalMatchDetailSchema,
  PLAYER_UPDATED_CHANNEL,
  SETTINGS_CLEAR_CACHE_CHANNEL,
  SETTINGS_GET_CHANNEL,
  SETTINGS_UPDATE_CHANNEL,
  appSettingsPatchSchema,
  appSettingsSchema,
  liveMatchSchema,
  liveRosterSchema,
  liveMatchRequestSchema,
  gameflowPhaseSchema,
  gameflowSessionIdentitySchema,
  playerUpdateSchema,
  playerSnapshotSchema,
  queueScopeSchema,
  championGuideRequestSchema,
  championGuideSchema,
  championCatalogSchema,
  championDetailsRequestSchema,
  championDetailsSchema,
  personalHistorySchema,
  personalHistoryTargetSchema,
  type AppSettings,
  type ChampionLane,
  type LiveMatch,
  type LiveRoster,
  type LolViewerApi,
  type PersonalHistoryTarget
} from '../shared/ipc';

const api: LolViewerApi = Object.freeze({
  getPersonalMatchDetail: async (matchId: string, target: PersonalHistoryTarget, requestId: number) => personalMatchDetailSchema.nullable().parse(
    await ipcRenderer.invoke(PERSONAL_MATCH_DETAIL_CHANNEL, personalMatchDetailRequestSchema.parse({ matchId, target, requestId }))
  ),
  cancelPersonalMatchDetail: async (requestId: number) => {
    await ipcRenderer.invoke(PERSONAL_MATCH_DETAIL_CANCEL_CHANNEL, z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).parse(requestId));
  },
  inputTest: (action: 'arm' | 'cancel') => ipcRenderer.invoke(INPUT_TEST, action),
  exportDiagnostics: async () => diagnosticExportSchema.parse(await ipcRenderer.invoke(DIAGNOSTICS_EXPORT)),
  onLiveDiagnostic: (callback: (diagnostic: Diagnostic, generation: number) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, input: unknown) => {
      const parsed = liveDiagnosticEventSchema.safeParse(input); if (parsed.success) callback(parsed.data.diagnostic, parsed.data.generation);
    };
    ipcRenderer.on(LIVE_DIAGNOSTIC, handler);
    return () => { ipcRenderer.removeListener(LIVE_DIAGNOSTIC, handler); };
  },
  checkUpdate: async () => updateSchema.nullable().parse(await ipcRenderer.invoke(UPDATE_CHECK)),
  downloadUpdate: async (version: string) => updateDownloadSchema.parse(await ipcRenderer.invoke(UPDATE_DOWNLOAD, versionSchema.parse(version))),
  installUpdate: async (version: string) => updateDownloadSchema.parse(await ipcRenderer.invoke(UPDATE_INSTALL, versionSchema.parse(version))),
  cancelUpdateDownload: async () => updateDownloadSchema.parse(await ipcRenderer.invoke(UPDATE_CANCEL)),
  getUpdateDownloadState: async () => updateDownloadSchema.parse(await ipcRenderer.invoke(UPDATE_STATUS)),
  onUpdateDownloadState: (callback: (state: UpdateDownloadState) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, input: unknown) => {
      const state = updateDownloadSchema.safeParse(input);
      if (state.success) callback(state.data);
    };
    ipcRenderer.on(UPDATE_STATE, handler);
    return () => { ipcRenderer.removeListener(UPDATE_STATE, handler); };
  },
  copyTeamHistory: async (side: CopySide) => await ipcRenderer.invoke(COPY_TEAM_HISTORY, side) === true,
  onEnemyHistoryCopied: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on(ENEMY_HISTORY_COPIED_CHANNEL, listener);
    return () => { ipcRenderer.removeListener(ENEMY_HISTORY_COPIED_CHANNEL, listener); };
  },
  getDonationConfig: async () => donationConfigSchema.parse(await ipcRenderer.invoke(DONATION_CONFIG_CHANNEL)),
  getDonationImage: async () => donationImageSchema.parse(await ipcRenderer.invoke(DONATION_IMAGE_CHANNEL)),
  getFeedbackContext: async () => feedbackContextSchema.parse(await ipcRenderer.invoke(FEEDBACK_CONTEXT_CHANNEL)),
  submitFeedback: async (input: FeedbackInput) => feedbackResultSchema.parse(await ipcRenderer.invoke(FEEDBACK_SUBMIT_CHANNEL, feedbackInputSchema.parse(input))),
  getPersonalHistory: async (target?: PersonalHistoryTarget, forceRefresh?: boolean): Promise<PersonalHistorySnapshot> => {
    const input = personalHistoryTargetSchema.optional().parse(target);
    return personalHistorySchema.parse(await (forceRefresh === true ? ipcRenderer.invoke(PERSONAL_HISTORY_GET_CHANNEL, input, true) : input === undefined
      ? ipcRenderer.invoke(PERSONAL_HISTORY_GET_CHANNEL)
      : ipcRenderer.invoke(PERSONAL_HISTORY_GET_CHANNEL, input)));
  },
  getAppVersion: async () => z.string().min(1).max(100).parse(await ipcRenderer.invoke(APP_VERSION_CHANNEL)),
  searchPlayer: async (input: string) => playerSearchResultSchema.parse(await ipcRenderer.invoke(PLAYER_SEARCH, playerSearchInputSchema.parse(input))),
  readClipboardPlayerId: async () => {
    const value: unknown = await ipcRenderer.invoke(PLAYER_SEARCH_CLIPBOARD);
    return typeof value === 'string' ? clipboardPlayerId(value) : undefined;
  },
  getLiveMatch: async (scope: QueueScope, generation = 0): Promise<LiveMatch> => {
    const input = liveMatchRequestSchema.parse({ scope: queueScopeSchema.parse(scope), generation });
    return liveMatchSchema.parse(await ipcRenderer.invoke(MATCH_GET_CHANNEL, input));
  },
  getLiveRoster: async (): Promise<LiveRoster> =>
    liveRosterSchema.parse(await ipcRenderer.invoke(MATCH_ROSTER_GET_CHANNEL)),
  getGameflowPhase: async (): Promise<string> =>
    gameflowPhaseSchema.parse(await ipcRenderer.invoke(GAMEFLOW_PHASE_GET_CHANNEL)),
  getGameflowSessionIdentity: async () =>
    gameflowSessionIdentitySchema.parse(await ipcRenderer.invoke(GAMEFLOW_SESSION_GET_CHANNEL)),
  retryLiveMatch: async (): Promise<void> => z.undefined().parse(await ipcRenderer.invoke(MATCH_RETRY_CHANNEL)),
  cancelLiveMatch: async (): Promise<void> => z.undefined().parse(await ipcRenderer.invoke(MATCH_CANCEL_CHANNEL)),
  onPlayerUpdated: (listener: (player: PlayerSnapshot, generation?: number) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, input: unknown): void => {
      const update = playerUpdateSchema.safeParse(input);
      if (update.success) listener(update.data.player, update.data.generation);
    };
    ipcRenderer.on(PLAYER_UPDATED_CHANNEL, handler);
    return () => ipcRenderer.removeListener(PLAYER_UPDATED_CHANNEL, handler);
  },
  getSettings: async (): Promise<AppSettings> =>
    appSettingsSchema.parse(await ipcRenderer.invoke(SETTINGS_GET_CHANNEL)),
  updateSettings: async (patch: Partial<AppSettings>): Promise<AppSettings> => {
    const input = appSettingsPatchSchema.parse(patch);
    return appSettingsSchema.parse(await ipcRenderer.invoke(SETTINGS_UPDATE_CHANNEL, input));
  },
  clearCache: async (): Promise<void> => {
    const result: unknown = await ipcRenderer.invoke(SETTINGS_CLEAR_CACHE_CHANNEL);
    z.undefined().parse(result);
  },
  getChampionGuide: async (championId: number, lane: ChampionLane) => {
    const input = championGuideRequestSchema.parse({ championId, lane });
    return championGuideSchema.parse(await ipcRenderer.invoke(CHAMPION_GUIDE_GET_CHANNEL, input));
  },
  getChampionCatalog: async () =>
    championCatalogSchema.parse(await ipcRenderer.invoke(CHAMPION_CATALOG_GET_CHANNEL)),
  getChampionDetails: async (championId: number) => {
    const input = championDetailsRequestSchema.parse({ championId });
    return championDetailsSchema.parse(await ipcRenderer.invoke(CHAMPION_DETAILS_GET_CHANNEL, input));
  }
});

contextBridge.exposeInMainWorld('lolViewer', api);
import { PLAYER_SEARCH, PLAYER_SEARCH_CLIPBOARD, clipboardPlayerId, playerSearchInputSchema, playerSearchResultSchema } from '../shared/player-search';
