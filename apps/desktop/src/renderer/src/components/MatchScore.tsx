import { FORM_SCORING, type rankedMatchForm } from '../../../shared/ranked-form';
import './match-score.css';

const bands = [
  [15, 'extreme', '极致表现'], [FORM_SCORING.carry, 'carry', 'Carry 全场'], [11, 'excellent', '表现优秀'],
  [9, 'good', '表现不错'], [7, 'normal', '正常发挥'], [5, 'fair', '发挥一般'], [3, 'low', '表现较差']
] as const;

export default function MatchScore({ form, className = '' }: {
  form: ReturnType<typeof rankedMatchForm>;
  className?: string;
}) {
  if (!form || !Number.isFinite(form.rating)) return null;
  const score = form.rating.toFixed(1);
  const [, tone, label] = bands.find(([min]) => form.rating >= min)!;
  const summary = `综合评分 ${score}/17 · ${label}`;
  return <span className={`${className} match-score`} data-tone={tone}
    data-testid="match-score" aria-label={summary}
    title={`${summary} · 非官方\n${form.description}`}>{score}</span>;
}
