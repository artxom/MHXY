import { useState } from 'react';
import { Calculator, ChevronDown, ChevronUp, Coins, Sparkles } from 'lucide-react';
import type { UpgradeRecommendation } from '@shared/types';
import {
  CATEGORY_LABELS,
  PRIORITY_BADGE_CLASS,
  PRIORITY_LABELS,
  formatCompactWan,
  formatCurrencyBreakdown,
} from '@/store/format';

interface RecommendationCardProps {
  rec: UpgradeRecommendation;
  rank?: number;
}

export function RecommendationCard({ rec, rank }: RecommendationCardProps) {
  const [showProof, setShowProof] = useState(false);

  return (
    <div className="app-card p-3.5 hover:border-blue-500/40 transition-colors">
      <div className="flex items-start justify-between gap-3">
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-1.5 mb-1.5">
            {rank !== undefined && (
              <span className="inline-flex items-center justify-center h-5 min-w-[20px] px-1 rounded bg-slate-500/15 text-[11px] font-bold">
                #{rank}
              </span>
            )}
            <span
              className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${PRIORITY_BADGE_CLASS[rec.priority]}`}
            >
              {PRIORITY_LABELS[rec.priority]}
            </span>
            <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-500/15 app-secondary">
              {CATEGORY_LABELS[rec.category] ?? rec.category}
            </span>
            {rec.characterName && (
              <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-blue-500/10 text-blue-600 dark:text-blue-300 border border-blue-500/20">
                {rec.characterName}
              </span>
            )}
            {rec.usesIdleSilverOnly && (
              <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                <Sparkles className="h-3 w-3" />
                零金币白嫖
              </span>
            )}
          </div>

          <h4 className="text-sm font-semibold leading-snug">{rec.title}</h4>
          <p className="text-xs app-secondary mt-1">{rec.actionDetail}</p>
        </div>

        <div className="shrink-0 text-right">
          <div className="text-[11px] app-muted">ROI 评分</div>
          <div className="text-base font-bold text-amber-600 dark:text-amber-400 tabular-nums">
            {Number.isFinite(rec.roiScore) ? rec.roiScore.toFixed(1) : '—'}
          </div>
        </div>
      </div>

      {/* Cost & Gain Strip */}
      <div className="mt-3 pt-2.5 border-t flex flex-wrap items-center justify-between gap-2 text-xs" style={{ borderColor: 'var(--app-border)' }}>
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1 font-medium">
            <Coins className="h-3.5 w-3.5 text-amber-500" />
            <span>{formatCurrencyBreakdown(rec.cost)}</span>
            {rec.cost.equivalentGold > 0 && rec.cost.silver > 0 && (
              <span className="app-muted text-[11px]">
                (折合 {formatCompactWan(rec.cost.equivalentGold)}金)
              </span>
            )}
          </span>
          <span className="text-emerald-600 dark:text-emerald-400 font-medium">
            预期收益：{rec.expectedGainText}
          </span>
        </div>

        {rec.mathProof && (
          <button
            type="button"
            onClick={() => setShowProof((v) => !v)}
            className="inline-flex items-center gap-1 text-[11px] text-blue-500 hover:text-blue-400 font-medium"
          >
            <Calculator className="h-3 w-3" />
            公式验证
            {showProof ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
          </button>
        )}
      </div>

      {rec.rationale && (
        <div className="mt-2 text-xs app-muted leading-relaxed">
          理由：{rec.rationale}
        </div>
      )}

      {showProof && rec.mathProof && (
        <div className="mt-2 app-panel p-2.5 text-[11px] font-mono app-secondary whitespace-pre-wrap break-words">
          {rec.mathProof}
        </div>
      )}
    </div>
  );
}
