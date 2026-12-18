import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, Mail, UserPlus } from 'lucide-react';
import { APP_VERSION } from '../version';
import { normalizeEmail } from '../utils/rallyEventsStorage';
import { GufoWordmark } from './GufoWordmark';

interface GufoLoginScreenProps {
  deviceId: string;
  initialEmail?: string;
  onEnterRegularity: (email: string) => void;
  onOpenRegistration: (prefillEmail?: string) => void;
  onOpenSuperAdminLogin: () => void;
}

export const GufoLoginScreen: React.FC<GufoLoginScreenProps> = ({
  deviceId,
  initialEmail = '',
  onEnterRegularity,
  onOpenRegistration,
  onOpenSuperAdminLogin,
}) => {
  const [email, setEmail] = useState(initialEmail);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const secretTapCountRef = useRef(0);
  const secretTapTimerRef = useRef<number | null>(null);

  const videoSrc = `${import.meta.env.BASE_URL}assets/gufo-login.mp4`;
  const posterSrc = `${import.meta.env.BASE_URL}assets/gufo-login-poster.jpg`;
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [reducedMotion] = useState(
    () =>
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  );

  // Som só pode tocar após interação: na primeira, desmuta e reinicia
  // para ouvir a frase do GUFO desde o começo. Uma vez só.
  useEffect(() => {
    if (reducedMotion) return;
    const unlock = () => {
      const v = videoRef.current;
      if (!v) return;
      v.muted = false;
      v.currentTime = 0;
      void v.play().catch(() => undefined);
    };
    window.addEventListener('pointerdown', unlock, { once: true });
    window.addEventListener('keydown', unlock, { once: true });
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, [reducedMotion]);

  useEffect(() => {
    return () => {
      if (secretTapTimerRef.current !== null) {
        window.clearTimeout(secretTapTimerRef.current);
      }
    };
  }, []);

  const handleSecretFooterTap = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (secretTapTimerRef.current !== null) {
      window.clearTimeout(secretTapTimerRef.current);
    }
    const next = secretTapCountRef.current + 1;
    if (next >= 5) {
      secretTapCountRef.current = 0;
      secretTapTimerRef.current = null;
      onOpenSuperAdminLogin();
      return;
    }
    secretTapCountRef.current = next;
    secretTapTimerRef.current = window.setTimeout(() => {
      secretTapCountRef.current = 0;
      secretTapTimerRef.current = null;
    }, 2200);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = normalizeEmail(email);
    if (!cleaned || !cleaned.includes('@') || cleaned.length < 5) {
      setErrorMsg('Informe um e-mail válido para entrar.');
      return;
    }
    setErrorMsg(null);
    onEnterRegularity(cleaned);
  };

  const handleRegisterClick = () => {
    setErrorMsg(null);
    const cleaned = normalizeEmail(email);
    const validPrefill = cleaned && cleaned.includes('@') && cleaned.length >= 5 ? cleaned : undefined;
    onOpenRegistration(validPrefill);
  };

  return (
    <div className="relative flex min-h-dvh flex-col justify-end overflow-hidden bg-black px-4 pt-safe pb-safe text-[var(--ps-text)]">
      {/* GUFO animado falante em tela cheia, integrado ao fundo (sem quadrado) */}
      {reducedMotion ? (
        <img
          src={posterSrc}
          alt=""
          aria-hidden="true"
          draggable={false}
          className="pointer-events-none absolute inset-0 h-full w-full object-cover object-[center_22%]"
        />
      ) : (
        <video
          ref={videoRef}
          src={videoSrc}
          poster={posterSrc}
          autoPlay
          muted
          loop
          playsInline
          preload="auto"
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full object-cover object-[center_22%]"
        />
      )}
      {/* Degradê para preto na parte inferior, atrás dos textos e do card */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            'radial-gradient(90% 75% at 50% 34%, transparent 55%, rgba(0,0,0,0.85) 100%), linear-gradient(to bottom, transparent 38%, rgba(0,0,0,0.55) 62%, #000 88%)',
        }}
      />

      {/* Conteúdo: logo original logo acima do card de login original */}
      <main className="relative z-10 mx-auto flex w-full max-w-md flex-col items-center py-4">
        {/* Logotipo Tipográfico Emblema Motorsport GUFO RALLY */}
        <div className="flex justify-center">
          <GufoWordmark variant="hero" align="center" />
        </div>

        {/* Formulário limpo de entrada sem senha */}
        <form
          onSubmit={handleSubmit}
          noValidate
          className="mt-6 w-full space-y-3 rounded-2xl border border-[var(--ps-border-strong)] bg-[var(--ps-surface)]/95 p-5 shadow-xl backdrop-blur-sm"
        >
          <div className="space-y-1.5">
            <label
              htmlFor="gufo-login-email"
              className="block font-mono text-[11px] font-bold tracking-wider text-[var(--ps-muted)] uppercase"
            >
              Seu E-mail de Acesso
            </label>
            <div className="relative">
              <Mail className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[var(--ps-muted)]" />
              <input
                id="gufo-login-email"
                type="email"
                inputMode="email"
                autoComplete="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (errorMsg) setErrorMsg(null);
                }}
                placeholder="piloto@equipe.com.br"
                className="min-h-[48px] w-full rounded-xl border border-[var(--ps-border-strong)] bg-[var(--ps-card-deep)] pr-3.5 pl-10 text-sm font-semibold text-[var(--ps-text)] placeholder:text-[var(--ps-muted)] focus:border-[var(--ps-accent)] focus:outline-none"
              />
            </div>
            {errorMsg && (
              <p className="text-xs font-semibold text-[var(--ps-danger)]">{errorMsg}</p>
            )}
          </div>

          <button
            type="submit"
            className="pitstop-btn-red flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl px-4 text-sm font-black tracking-wide uppercase"
          >
            <span>Entrar</span>
            <ArrowRight className="h-4 w-4 shrink-0" />
          </button>

          <button
            type="button"
            onClick={handleRegisterClick}
            className="pitstop-btn-metal flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl px-4 text-xs font-extrabold tracking-wide text-[var(--ps-text)] uppercase"
          >
            <UserPlus className="h-4 w-4 shrink-0 text-[var(--ps-accent)]" />
            <span>Cadastrar-se / Inscrever-se em Prova</span>
          </button>
        </form>
      </main>

      {/* Rodapé Discreto: ID do Aparelho no canto + 5 Cliques Super Admin */}
      <footer className="relative z-10 mx-auto flex w-full max-w-2xl flex-wrap items-center justify-between gap-2 px-1 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className="rounded-md border border-[var(--ps-border)] bg-[var(--ps-card)]/80 px-1.5 py-0.5 font-mono text-[10px] font-black tracking-wider text-[var(--ps-text)] tabular-nums"
            title="Versão atual do GUFO Rally"
          >
            {APP_VERSION}
          </span>
          <span
            className="font-mono text-[10px] font-medium tracking-wider text-[var(--ps-muted)] opacity-75 select-all tabular-nums"
            title="ID deste dispositivo"
          >
            ID: {deviceId}
          </span>
        </div>

        <button
          type="button"
          onClick={handleSecretFooterTap}
          className="min-h-[36px] cursor-default select-none rounded-lg px-2 font-mono text-[10px] font-medium text-[var(--ps-muted)] opacity-75 transition-opacity hover:opacity-100 active:opacity-100"
        >
          GUFO Rally · PitStop Sports
        </button>
      </footer>
    </div>
  );
};
