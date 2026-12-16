import React, { useId } from 'react';

interface GufoWordmarkProps {
  variant?: 'hero' | 'header';
  align?: 'center' | 'left';
  className?: string;
}

/**
 * Logotipo tipográfico limpo "GUFO RALLY":
 * Tipografia esportiva ExtraBold Italic de alto contraste,
 * "GUFO" em grafite/prata metálico escuro e "RALLY" em vermelho sólido #DC2626
 * com contorno fino definido (sem blur/mancha abaixo) e subtítulo alinhado.
 */
export const GufoWordmark: React.FC<GufoWordmarkProps> = ({
  variant = 'hero',
  align = 'center',
  className = '',
}) => {
  const uid = useId().replace(/:/g, '');
  const graphiteGradId = `gufo-graphite-${uid}`;

  const isHero = variant === 'hero';
  const isLeft = align === 'left';

  return (
    <div
      className={`flex flex-col ${
        isLeft ? 'items-start text-left' : 'items-center text-center'
      } select-none ${className}`}
    >
      <svg
        viewBox={isLeft ? '0 0 320 50' : '0 0 360 50'}
        role="img"
        aria-label="GUFO RALLY"
        className={
          isHero
            ? 'h-[44px] w-auto max-w-[320px] sm:h-[54px] sm:max-w-[370px] overflow-visible'
            : 'h-[28px] w-auto max-w-[215px] sm:h-[34px] sm:max-w-[255px] overflow-visible'
        }
        preserveAspectRatio={isLeft ? 'xMinYMid meet' : 'xMidYMid meet'}
      >
        <defs>
          {/* Grafite/prata metálico escuro nítido com alto contraste */}
          <linearGradient id={graphiteGradId} x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#E2E8F0" />
            <stop offset="35%" stopColor="#94A3B8" />
            <stop offset="68%" stopColor="#475569" />
            <stop offset="100%" stopColor="#64748B" />
          </linearGradient>
        </defs>

        <g transform="translate(8, 0) skewX(-10)">
          <text
            x={isLeft ? '2' : '180'}
            y="41"
            textAnchor={isLeft ? 'start' : 'middle'}
            fontFamily="'Chakra Petch', 'Barlow Condensed', 'Orbitron', sans-serif"
            fontWeight="800"
            fontStyle="italic"
            fontSize="44"
            letterSpacing="2"
            stroke="#090D16"
            strokeWidth="2.8"
            strokeLinejoin="round"
            paintOrder="stroke fill"
          >
            <tspan fill={`url(#${graphiteGradId})`}>GUFO </tspan>
            <tspan fill="#DC2626">RALLY</tspan>
          </text>
        </g>
      </svg>

      <p
        className={`mt-1 font-bold text-[10px] tracking-[0.26em] text-[var(--ps-amber)] uppercase leading-none ${
          isLeft ? 'text-left' : 'text-center'
        }`}
      >
        ROTAS NA MEDIDA EXATA
      </p>
    </div>
  );
};
