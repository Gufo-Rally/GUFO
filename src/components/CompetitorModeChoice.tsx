import React from 'react';
import { Flag, Gauge } from 'lucide-react';
import type { RallyMode } from '../types/rally';
import { GufoWordmark } from './GufoWordmark';

interface CompetitorModeChoiceProps {
  email: string;
  currentMode: RallyMode;
  onChoose: (mode: RallyMode) => void;
  /** Perfis do e-mail: sem o perfil, o card do menu não aparece. */
  allowRegularidade?: boolean;
  allowVelocidade?: boolean;
}

/** Tela limpa pós-login do competidor: Regularidade ou Velocidade. */
export const CompetitorModeChoice: React.FC<CompetitorModeChoiceProps> = ({
  email,
  currentMode,
  onChoose,
  allowRegularidade = true,
  allowVelocidade = true,
}) => {
  const mascotSrc = `${import.meta.env.BASE_URL}assets/gufo-mascot.png`;
  return (
    <div className="pitstop-home-motorsport-bg relative flex min-h-dvh flex-col items-center justify-center overflow-x-hidden px-4 pt-safe pb-safe text-[var(--ps-text)]">
      <img
        src={mascotSrc}
        alt="Mascote GUFO Rally"
        draggable={false}
        className="h-32 w-auto select-none object-contain drop-shadow-[0_14px_26px_rgba(0,0,0,0.38)] sm:h-40"
      />
      <div className="mt-2 flex justify-center">
        <GufoWordmark variant="hero" align="center" />
      </div>
      <p className="mt-4 text-center text-sm font-bold text-[var(--ps-muted)]">
        {email ? `Olá, ${email}. ` : ''}Qual rally você vai correr?
      </p>
      <div className="mt-5 grid w-full max-w-2xl grid-cols-1 gap-3 sm:grid-cols-2">
        {allowRegularidade && (
        <button
          type="button"
          onClick={() => onChoose('regularidade')}
          title="Rally de regularidade TSD: médias, PCs e planilha"
          className={`min-h-[140px] rounded-2xl border p-5 text-left transition hover:brightness-110 ${
            currentMode === 'regularidade'
              ? 'border-amber-400 bg-amber-400/15 ring-2 ring-amber-400/40'
              : 'border-[var(--ps-border-strong)] bg-[var(--ps-surface)]/95'
          }`}
        >
          <Gauge className="h-7 w-7 text-amber-300" />
          <span className="mt-3 block text-xl font-black uppercase text-amber-300">
            Regularidade
          </span>
          <span className="mt-1 block text-sm font-semibold text-[var(--ps-muted)]">
            TSD Brasil · médias, PCs e planilha
          </span>
        </button>
        )}
        {allowVelocidade && (
        <button
          type="button"
          onClick={() => onChoose('velocidade')}
          title="Rally de velocidade Stage & Road: SS/PE, CH e STOP"
          className={`min-h-[140px] rounded-2xl border p-5 text-left transition hover:brightness-110 ${
            currentMode === 'velocidade'
              ? 'border-red-500 bg-red-600/15 ring-2 ring-red-500/40'
              : 'border-[var(--ps-border-strong)] bg-[var(--ps-surface)]/95'
          }`}
        >
          <Flag className="h-7 w-7 text-rose-300" />
          <span className="mt-3 block text-xl font-black uppercase text-rose-300">
            Velocidade
          </span>
          <span className="mt-1 block text-sm font-semibold text-[var(--ps-muted)]">
            Stage &amp; Road CBA/FIA · SS/PE, CH e STOP
          </span>
        </button>
        )}
      </div>
      <p className="mt-4 text-center text-xs font-semibold text-[var(--ps-muted)]">
        Você pode trocar depois nas Configurações.
      </p>
    </div>
  );
};
