import { expect, it } from 'vitest';
import { createFixtureLiveMatch } from '../main/fixtures/live-match';
import { alliedHistorySummary, enemyHistorySummary } from './enemy-history';

function fixture() {
  const match = { ...createFixtureLiveMatch('all'), gameId: '123', localTeamId: 100, queueId: 420 };
  const enemies = match.players.filter(p => p.teamId !== 100);
  enemies.forEach((p, index) => {
    p.status = 'ready'; p.championName = `英雄${index}`;
    p.matches = Array.from({ length: 10 }, (_, i) => ({ matchId: String(i), queueId: 420, endedAt: 100 - i,
      durationSeconds: 1800, championId: 99, win: true, kills: 10, deaths: 4, assists: 14,
      teamDamageShare: .35, teamDamageTakenShare: .35, killParticipation: .75 }));
  });
  return { match, enemies };
}
it('highlights at most two current champions using shared player labels', () => {
  const { match } = fixture();
  const text = enemyHistorySummary(match)!;
  expect(text).toBe('【敌方】★英雄010胜0负 均17.0分｜★英雄110胜0负 均17.0分｜英雄210胜0负 均17.0分｜英雄310胜0负 均17.0分｜英雄410胜0负 均17.0分');
  expect(text).toContain('英雄1'); expect(text).not.toContain('★英雄2');
  expect(text).not.toMatch(/CARRY|%/);
});
it('summarizes allies with wins, losses and ratings, rejecting incomplete rosters', () => {
  const { match } = fixture();
  const own = { ...match, localTeamId: 200, localPlayerId: match.players.filter(p => p.teamId === 200)[4].playerId };
  expect(alliedHistorySummary({...own, localPlayerId: undefined})).toBeUndefined();
  expect(alliedHistorySummary(own)).toBe('【队友】英雄010胜0负 均17.0分｜英雄110胜0负 均17.0分｜英雄210胜0负 均17.0分｜英雄310胜0负 均17.0分');
  own.players.find(p => p.teamId === 200)!.matches = [];
  expect(alliedHistorySummary(own)).toContain('英雄0暂无数据');
  expect(alliedHistorySummary({ ...own, players: own.players.slice(0, 1) })).toBeUndefined();
});
it('highlights only the leader with an eight point lead', () => {
  const { match, enemies } = fixture();
  enemies.slice(1).forEach(p => { p.matches = p.matches.map(m => ({ ...m, teamDamageShare: .25 })); });
  expect(enemyHistorySummary(match)).toContain('英雄0');
  expect(enemyHistorySummary(match)).not.toContain('★英雄1');
});
it('sanitizes fallback player names and discloses missing opponents', () => {
  const { match, enemies } = fixture();
  enemies[0].championName = undefined; enemies[0].displayName = '/all\n玩家\u202e';
  enemies[4].status = 'unavailable';
  const text = enemyHistorySummary(match)!;
  expect(text).toContain('英雄4暂无数据'); expect(text).toContain('all玩家');
  expect(text).not.toMatch(/[\n\u202e/]/);
  enemies[3].status = 'unavailable'; enemies[2].status = 'unavailable';
  expect(enemyHistorySummary(match)).not.toContain('★');
});
it('does not force a leader among ordinary records or rate non-ranked games', () => {
  const { match, enemies } = fixture();
  enemies.forEach(p => { p.matches = p.matches.map(m => ({ ...m, teamDamageShare: .2, teamDamageTakenShare: .2, killParticipation: .4, deaths: 10 })); });
  expect(enemyHistorySummary(match)).not.toContain('★');
  match.queueId = 450;
  expect(enemyHistorySummary(match)).toContain('【敌方】');
  expect(enemyHistorySummary(match)).not.toContain('分');
  expect(enemyHistorySummary(match)).not.toContain('★');
});

it('averages displayed ratings and skips only the players without enough valid games', () => {
  const { match, enemies } = fixture();
  // 5 场 17.0、5 场 3.0，均分 10.0。先平均百分制再换算会错误地得到 7.5。
  enemies[0].matches.slice(5).forEach(m => Object.assign(m, {
    win: false, kills: 0, assists: 0, teamDamageShare: 0, teamDamageTakenShare: 0, killParticipation: 0
  }));
  enemies[1].matches = enemies[1].matches.slice(0, 4);
  enemies[2].matches.slice(0, 3).forEach(m => { m.teamDamageShare = undefined; });
  const text = enemyHistorySummary(match)!;
  expect(text).toContain('英雄05胜5负 均10.0分｜');
  expect(text).toContain('英雄14胜0负｜');
  expect(text).toContain('英雄210胜0负｜');
});
