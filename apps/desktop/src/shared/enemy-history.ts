import type { LiveMatch } from './ipc';
import { isRankedQueue } from './queue';
import { rankedForm } from './ranked-form';
export const ENEMY_HISTORY_COPIED_CHANNEL = 'match:enemy-history-copied';
export const COPY_TEAM_HISTORY = 'match:copy-team-history';
export type CopySide = 'allies' | 'enemies';

export function copySide(phase?: string): CopySide | undefined {
  if (phase === 'ChampSelect') return 'allies';
  if (phase === 'GameStart' || phase === 'InProgress' || phase === 'Reconnect') return 'enemies';
}

const lanes = ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY'];
function cleanName(value: string): string {
  return [...value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}/\\]/gu, '').trim()].slice(0, 16).join('') || '未知玩家';
}

function teamSummary(match: LiveMatch, side: CopySide): string | undefined {
  if (!match.gameId || match.gameId === '0' || match.localTeamId == null) return;
  const own = side === 'allies';
  const team = match.players.filter(p => (p.teamId === match.localTeamId) === own);
  if (team.length !== 5 || new Set(team.map(p => p.teamId)).size !== 1
    || new Set(team.map(p => p.playerId)).size !== 5) return;
  // 选人时必须能明确排除本人，不能根据加载顺序猜测。
  const players = own ? team.filter(p => p.playerId !== match.localPlayerId) : team;
  if (players.length !== (own ? 4 : 5) || players.some(p => p.status === 'loading')) return;
  if (match.positionOrderReliable) players.sort((a,b) => lanes.indexOf(a.lane) - lanes.indexOf(b.lane));
  const ranked = isRankedQueue(match.queueId);
  const records = players.map(player => {
    const seen = new Set<string>();
    const recent = player.status !== 'ready' ? [] : [...player.matches]
      .filter(m => !m.remake && (!ranked || isRankedQueue(m.queueId)))
      .sort((a,b) => b.endedAt - a.endedAt)
      .filter(m => { if (seen.has(m.matchId)) return false; seen.add(m.matchId); return true; }).slice(0, 10);
    const name = cleanName(player.championName?.trim() || player.displayName);
    const wins = recent.filter(m => m.win).length;
    const form = ranked ? rankedForm(recent) : undefined;
    return { name, recent, wins, form };
  });
  if (!records.some(r => r.recent.length)) return;
  // 只用内部评分筛选重点对手，文案展示实际场次。
  const evaluated = records.filter(r => r.form).sort((a,b) => b.form!.averageScore - a.form!.averageScore);
  const leaders = !own && evaluated.length >= 3 ? evaluated.filter(r => r.form!.averageScore >= 70).slice(0, 2) : [];
  if (leaders.length === 2 && leaders[0].form!.averageScore - leaders[1].form!.averageScore >= 8) leaders.pop();
  const lines = records.map(record => {
    const { name, recent, wins, form } = record;
    if (!recent.length) return name + '：暂无数据';
    const carry = form?.carry ? '，' + form.carry + '场CARRY' : '';
    return (leaders.includes(record) ? '【重点】' : '') + name + '：近' + recent.length + '场' + wins + '胜' + (recent.length - wins) + '负' + carry;
  });
  return (own ? '队友' : '敌方') + '近期' + (ranked ? '排位' : '全部模式') + '：' + lines.join('；');
}

export const enemyHistorySummary = (match: LiveMatch) => teamSummary(match, 'enemies');
export const alliedHistorySummary = (match: LiveMatch) => teamSummary(match, 'allies');
