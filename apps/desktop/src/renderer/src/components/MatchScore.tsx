import { metricScore, type rankedMatchForm } from '../../../shared/ranked-form';
import './match-score.css';

// 只转换展示分，玩家标签、CARRY 和重点对手仍使用原始百分制。
const anchors = [[0, 3], [20, 4.2], [35, 5.8], [50, 7.5], [65, 9.6], [80, 12.3], [90, 14.5], [100, 17]] as const;
const bands = [
  [15, 'extreme', '极致表现'], [13, 'carry', 'Carry 全场'], [11, 'excellent', '表现优秀'],
  [9, 'good', '表现不错'], [7, 'normal', '正常发挥'], [5, 'fair', '发挥一般'], [3, 'low', '表现较差']
] as const;

export default function MatchScore({ form, className = '' }: {
  form: ReturnType<typeof rankedMatchForm>;
  className?: string;
}) {
  if (!form || !Number.isFinite(form.score)) return null;
  const score = (Math.round(metricScore(form.score, anchors) * 10) / 10).toFixed(1);
  const [, tone, label] = bands.find(([min]) => Number(score) >= min)!;
  const summary = `综合评分 ${score}/17 · ${label}`;
  return <span className={`${className} match-score`} data-tone={tone}
    data-testid="match-score" aria-label={summary}
    title={`${summary} · 非官方\n${form.description}`}>{score}</span>;
}
