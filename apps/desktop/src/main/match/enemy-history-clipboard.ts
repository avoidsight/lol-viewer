import type Database from 'better-sqlite3';
import type { GameflowSessionIdentity, LiveMatch } from '../../shared/ipc';
import { copySide, type CopySide, alliedHistorySummary, enemyHistorySummary } from '../../shared/enemy-history';

export class EnemyHistoryClipboard {
  constructor(private readonly db: Database.Database, private readonly deps: {
    enabled(): boolean;
    identity(): Promise<GameflowSessionIdentity>;
    write(text: string): void;
    notify(): void;
  }) {}
  async copy(match: LiveMatch, signal?: AbortSignal, manualSide?: CopySide, observed?: GameflowSessionIdentity): Promise<boolean> {
    try {
      const allowed = () => !signal?.aborted && (manualSide !== undefined || this.deps.enabled());
      if (!allowed() || !match.gameId || match.gameId === '0') return false;
      const identity = observed ?? await this.deps.identity();
      const side = copySide(identity.phase);
      if (!allowed() || identity.connected === false || identity.gameId !== match.gameId
        || !side || (manualSide && side !== manualSide)) return false;
      const key = match.gameId + ':' + side;
      const copied = this.db.prepare('SELECT 1 FROM copied_enemy_games WHERE game_id = ?').get(key);
      if (!manualSide && copied) return false;
      const text = side === 'allies' ? alliedHistorySummary(match) : enemyHistorySummary(match);
      if (!text) return false;
      this.deps.write(text);
      this.db.prepare('INSERT OR REPLACE INTO copied_enemy_games (game_id, copied_at) VALUES (?, ?)').run(key, Date.now());
      this.db.prepare('DELETE FROM copied_enemy_games WHERE game_id NOT IN (SELECT game_id FROM copied_enemy_games ORDER BY copied_at DESC, rowid DESC LIMIT 100)').run();
      this.deps.notify();
      return true;
    } catch {
      // Clipboard/identity failure must never fail a match request or trigger more fetching.
      return false;
    }
  }
}
