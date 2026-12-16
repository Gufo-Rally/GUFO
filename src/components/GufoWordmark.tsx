import React, { useId } from 'react';

interface GufoWordmarkProps {
  variant?: 'hero' | 'header';
  align?: 'center' | 'left';
  className?: string;
}

/**
 * Logotipo tipográfico exclusivo "GUFO RALLY" estilo emblema motorsport:
 * Chakra Petch / Orbitron ExtraBold Italic (skewX(-10deg)), gradiente metálico
 * biselado com contorno escuro espesso, filete vermelho (#DC2626) em RALLY
 * e subtítulo ROTAS NA MEDIDA EXATA espaçado logo abaixo.
 */
export const GufoWordmark: React.FC<GufoWordmarkProps> = ({
  variant = 'hero',
  align = 'center',
  className = '',
}) => {
  const uid = useId().replace(/:/g, '');
  const metalGradId = `gufo-metal-${uid}`;
  const rallyRedGradId = `gufo-red-${uid}`;
  const bevelHighlightId = `gufo-bevel-${uid}`;
  const shadowFilterId = `gufo-shadow-${uid}`;

  const isHero = variant === 'hero';
  const isLeft = align === 'left';

  return (
    <div
      className={`flex flex-col ${
        isLeft ? 'items-start text-left' : 'items-center text-center'
      } select-none ${className}`}
    >
      <svg
        viewBox="0 0 420 64"
        role="img"
        aria-label="GUFO RALLY"
        className={
          isHero
            ? 'h-[48px] w-auto max-w-[320px] sm:h-[58px] sm:max-w-[380px] overflow-visible'
            : 'h-[30px] w-auto max-w-[215px] sm:h-[36px] sm:max-w-[260px] overflow-visible'
        }
        preserveAspectRatio={isLeft ? 'xMinYMid meet' : 'xMidYMid meet'}
      >
        <defs>
          {/* Gradiente metálico biselado: branco-prata no topo, cinza-aço no centro, chumbo na base */}
          <linearGradient id={metalGradId} x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#FFFFFF" />
            <stop offset="28%" stopColor="#E2E8F0" />
            <stop offset="52%" stopColor="#94A3B8" />
            <stop offset="60%" stopColor="#F8FAFC" />
            <stop offset="86%" stopColor="#64748B" />
            <stop offset="100%" stopColor="#CBD5E1" />
          </linearGradient>

          {/* Filete interno e acabamento metálico vermelho (#DC2626) para a palavra RALLY */}
          <linearGradient id={rallyRedGradId} x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#FCA5A5" />
            <stop offset="24%" stopColor="#EF4444" />
            <stop offset="55%" stopColor="#DC2626" />
            <stop offset="100%" stopColor="#7F1D1D" />
          </linearGradient>

          <linearGradient id={bevelHighlightId} x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#DC2626" stopOpacity="0" />
            <stop offset="18%" stopColor="#DC2626" stopOpacity="1" />
            <stop offset="82%" stopColor="#EF4444" stopOpacity="1" />
            <stop offset="100%" stopColor="#DC2626" stopOpacity="0" />
          </linearGradient>

          <filter id={shadowFilterId} x="-10%" y="-15%" width="125%" height="145%">
            <feDropShadow dx="0" dy="3" stdDeviation="2.2" floodColor="#000000" floodOpacity="0.62" />
          </filter>
        </defs>

        <g
          transform={isLeft ? 'translate(4, 0) skewX(-10)' : 'translate(36, 0) skewX(-10)'}
          filter={`url(#${shadowFilterId})`}
        >
          {/* Texto Principal: GUFO RALLY */}
          <text
            x="6"
            y="45"
            fontFamily="'Chakra Petch', 'Orbitron', 'Barlow Condensed', sans-serif"
            fontWeight="800"
            fontStyle="italic"
            fontSize="47"
            letterSpacing="2"
            stroke="#090D16"
            strokeWidth="7"
            strokeLinejoin="round"
            paintOrder="stroke fill"
          >
            <tspan fill={`url(#${metalGradId})`}>GUFO </tspan>
            <tspan
              fill={`url(#${metalGradId})`}
              stroke="#090D16"
              strokeWidth="7"
            >
              RALLY
            </tspan>
          </text>

          {/* Camada interna em filete vermelho #DC2626 sobre RALLY */}
          <text
            x="6"
            y="45"
            fontFamily="'Chakra Petch', 'Orbitron', 'Barlow Condensed', sans-serif"
            fontWeight="800"
            fontStyle="italic"
            fontSize="47"
            letterSpacing="2"
            fill="none"
          >
            <tspan fill="transparent">GUFO </tspan>
            <tspan
              fill={`url(#${rallyRedGradId})`}
              stroke="#DC2626"
              strokeWidth="1.35"
              strokeLinejoin="round"
              paintOrder="stroke fill"
              opacity="0.92"
            >
              RALLY
            </tspan>
          </text>

          {/* Bisel cromado superior fino sobre RALLY para manter o brilho metálico */}
          <text
            x="6"
            y="44.2"
            fontFamily="'Chakra Petch', 'Orbitron', 'Barlow Condensed', sans-serif"
            fontWeight="800"
            fontStyle="italic"
            fontSize="47"
            letterSpacing="2"
            fill="none"
          >
            <tspan fill="transparent">GUFO </tspan>
            <tspan
              fill="none"
              stroke="#FFFFFF"
              strokeWidth="0.7"
              opacity="0.6"
            >
              RALLY
            </tspan>
          </text>

          {/* Filete esportivo vermelho abaixo de RALLY */}
          <rect
            x="166"
            y="52"
            width="184"
            height="3.2"
            rx="1.6"
            fill={`url(#${bevelHighlightId})`}
          />
        </g>
      </svg>

      <p
        className={`mt-1 font-bold text-[10px] tracking-[0.28em] text-[var(--ps-amber)] uppercase leading-none ${
          isLeft ? 'text-left' : 'text-center'
        }`}
      >
        ROTAS NA MEDIDA EXATA
      </p>
    </div>
  );
};
