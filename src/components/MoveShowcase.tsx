import React from 'react';
import { Swords, Shield, Wind, Zap } from 'lucide-react';
import { DUEL_MOVES, type DuelMoveId } from '../lib/duelMoves';
import { useLanguage } from '../i18n/LanguageContext';
import { cn } from '../lib/utils';

const ICONS: Record<DuelMoveId, React.ComponentType<{ className?: string }>> = {
  attack: Swords,
  guard: Shield,
  feint: Wind,
  charge: Zap,
};

/**
 * Read-only 2×2 board that shows the four moves, their cost and what they beat.
 * Shared by the landing and the arena so the rules read the same everywhere.
 */
export const MoveShowcase: React.FC<{ className?: string }> = ({ className }) => {
  const { t } = useLanguage();

  return (
    <div className={cn('grid grid-cols-2 gap-2.5', className)}>
      {DUEL_MOVES.map((move) => {
        const Icon = ICONS[move.id];
        return (
          <div
            key={move.id}
            className={cn(
              'move-card card rounded-move border p-3 text-start min-h-[104px] flex flex-col justify-between gap-2',
              `move-card-${move.id}`
            )}
            style={
              {
                '--move-color': `var(${move.colorVar})`,
                '--move-glow': move.glow,
                background: `linear-gradient(180deg, var(${move.softVar}) 0%, transparent 100%)`,
                borderColor: `color-mix(in srgb, var(${move.colorVar}) 40%, transparent)`,
              } as React.CSSProperties
            }
          >
            <div className="flex items-start justify-between gap-2">
              <span
                className="w-8 h-8 rounded-chip flex items-center justify-center border shrink-0"
                style={{
                  color: `var(${move.colorVar})`,
                  borderColor: `color-mix(in srgb, var(${move.colorVar}) 35%, transparent)`,
                  background: `color-mix(in srgb, var(${move.colorVar}) 12%, transparent)`,
                }}
              >
                <Icon className="w-4 h-4" />
              </span>
              <span
                className="text-micro font-mono font-bold px-1.5 py-0.5 rounded-chip border whitespace-nowrap"
                style={{
                  color: `var(${move.colorVar})`,
                  borderColor: `color-mix(in srgb, var(${move.colorVar}) 30%, transparent)`,
                }}
              >
                {move.cost}
              </span>
            </div>
            <div>
              <div className="text-h3 text-ink">{t(move.nameKey)}</div>
              <div className="text-meta text-ink-2 mt-0.5">{t(move.hintKey)}</div>
            </div>
          </div>
        );
      })}
    </div>
  );
};
