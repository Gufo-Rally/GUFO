import React, { useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronUp, Copy, LayoutTemplate, Plus, Settings2, Trash2 } from 'lucide-react';
import type { StageBlockKind, StageControlKind, StageSectionHeader } from '../types/rally';
import {
  getStageBlockColorHex,
  getStageBlockLabel,
  type StageValidationIssue,
} from '../utils/stageRoadbook';

interface StageSectionPanelProps {
  sections: StageSectionHeader[];
  activeSectionId: string;
  onSelectSection: (id: string) => void;
  onAddSection: (kind: StageBlockKind) => void;
  onUpdateSection: (id: string, patch: Partial<StageSectionHeader>) => void;
  onDeleteSection: (id: string) => void;
  onQuickInsertControl: (controlKind: StageControlKind) => void;
  onApplyStandardTemplate?: () => void;
  onDuplicateSection?: (id: string) => void;
  /** Média calculada do bloco ativo (distância total do trecho / tempo permitido). */
  activeSectionAverageKmh?: number | null;
  validationIssues: StageValidationIssue[];
  /** Clicar numa pendência leva ao local do ajuste e arma o controle que falta. */
  onValidationIssueClick?: (issue: StageValidationIssue) => void;
  totalEtapaKm: number;
}

const BLOCK_PRESETS: Array<{ kind: StageBlockKind; short: string; badgeClass: string; help: string }> = [
  { kind: 'DESL', help: 'Deslocamento (enlace): trecho de ligação entre controles, sem cronometrar. Tem tempo permitido e média calculada.', short: '+ DESL', badgeClass: 'bg-blue-600/20 border-blue-500/50 text-blue-300 hover:bg-blue-600/30' },
  { kind: 'SS', help: 'SS/PE: prova especial cronometrada, do controle de largada até a chegada lançada e o STOP.', short: '+ SS / PE', badgeClass: 'bg-red-600/20 border-red-500/50 text-rose-300 hover:bg-red-600/30' },
  { kind: 'REAGR', help: 'Reagrupamento/Apoio: parada para reagrupar os carros e/ou assistência da equipe.', short: '+ REAGR / APOIO', badgeClass: 'bg-yellow-500/20 border-yellow-500/50 text-yellow-300 hover:bg-yellow-500/30' },
  { kind: 'ZVC', help: 'ZVC: Zona de Velocidade Controlada, trecho com limite máximo de velocidade (ex.: área urbana).', short: '+ ZVC', badgeClass: 'bg-orange-500/20 border-orange-500/50 text-orange-300 hover:bg-orange-500/30' },
];

export const StageSectionPanel: React.FC<StageSectionPanelProps> = ({
  sections,
  activeSectionId,
  onSelectSection,
  onAddSection,
  onUpdateSection,
  onDeleteSection,
  onQuickInsertControl,
  onApplyStandardTemplate,
  onDuplicateSection,
  activeSectionAverageKmh,
  validationIssues,
  onValidationIssueClick,
  totalEtapaKm,
}) => {
  const [editingHeaderOpen, setEditingHeaderOpen] = useState(false);
  const activeSection = sections.find((s) => s.id === activeSectionId) || sections[0];

  return (
    <div className="shrink-0 bg-[var(--bg-surface)] border-b border-[var(--border-color)] px-2 py-1.5 space-y-1.5">
      {/* Linha 1: Blocos sequenciais & Botões rápidos de novo bloco */}
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex flex-wrap items-center gap-1 min-w-0">
          {sections.map((sec) => {
            const active = sec.id === activeSection?.id;
            const colorHex = getStageBlockColorHex(sec.blockKind);
            return (
              <button
                key={sec.id}
                type="button"
                onClick={() => onSelectSection(sec.id)}
                title={`Selecionar o bloco ${sec.name} para traçar e inserir controles nele`}
                className={`px-2 py-1 rounded-lg text-[10px] font-black uppercase border flex items-center gap-1.5 transition whitespace-nowrap ${
                  active
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] border-amber-400 shadow-sm'
                    : 'bg-[var(--bg-card)] text-[var(--text-secondary)] border-[var(--border-color)] hover:text-[var(--text-primary)]'
                }`}
              >
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: colorHex }}
                />
                <span>{sec.name}</span>
                {typeof sec.stageDistanceKm === 'number' && sec.stageDistanceKm > 0 && (
                  <span className="font-mono text-[9px] opacity-80 tabular-nums">
                    {sec.stageDistanceKm.toFixed(2)}km
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {onApplyStandardTemplate && (
            <button
              type="button"
              onClick={onApplyStandardTemplate}
              title="Acrescenta ao final: Parque de Apoio, Deslocamento, SS, Reagrupamento/Apoio e Parque Fechado (não apaga nada)"
              className="min-h-[28px] px-2.5 py-1 rounded-lg text-[10px] font-black uppercase border transition whitespace-nowrap bg-emerald-600/20 border-emerald-500/50 text-emerald-300 hover:bg-emerald-600/30 flex items-center gap-1"
            >
              <LayoutTemplate className="w-3 h-3" />
              Modelo de Seção
            </button>
          )}
          {BLOCK_PRESETS.map((preset) => (
            <button
              key={preset.kind}
              type="button"
              onClick={() => onAddSection(preset.kind)}
              title={preset.help}
              aria-label={preset.help}
              className={`min-h-[28px] px-2.5 py-1 rounded-lg text-[10px] font-black uppercase border transition whitespace-nowrap ${preset.badgeClass}`}
            >
              {preset.short}
            </button>
          ))}
        </div>
      </div>

      {/* Linha 2: Resumo do Cabeçalho Ativo + Botão Editar Cabeçalho + Controles FIA Rápidos */}
      {activeSection && (
        <div className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-color)] p-2 space-y-1.5 relative">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span
                className="px-1.5 py-0.5 rounded text-[9px] font-black uppercase text-white shrink-0"
                style={{ backgroundColor: getStageBlockColorHex(activeSection.blockKind) }}
              >
                {activeSection.blockKind}
              </span>
              <div className="min-w-0">
                <div className="text-[11px] font-black text-[var(--text-primary)] truncate">
                  {activeSection.name}
                  {activeSection.chCode ? ` · ${activeSection.chCode}` : ''}
                </div>
                <div className="text-[9px] font-mono tabular-nums text-[var(--text-secondary)] truncate">
                  {[
                    activeSection.dayLabel,
                    activeSection.sectionLabel,
                    activeSection.firstCarIdealTime ? `1º Carro ${activeSection.firstCarIdealTime}` : '',
                    activeSection.timeAllowedStr ? `T. Allowed ${activeSection.timeAllowedStr}` : '',
                    typeof activeSectionAverageKmh === 'number'
                      ? `Média ${activeSectionAverageKmh.toFixed(2)} km/h`
                      : '',
                    `${activeSection.blockKind === 'SS' ? 'Especial' : 'Trecho'} ${(activeSection.stageDistanceKm ?? 0).toFixed(3)}km`,
                    `Etapa ${totalEtapaKm.toFixed(3)}km`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setEditingHeaderOpen((v) => !v)}
                title="Editar nome, dia/seção, hora do 1º carro, tempo ideal e tempo permitido deste bloco"
                className="min-h-[28px] px-2.5 py-1 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-color)] text-[10px] font-bold text-[var(--text-primary)] flex items-center gap-1 whitespace-nowrap"
              >
                <Settings2 className="w-3 h-3 text-amber-400" />
                <span>Cabeçalho</span>
                {editingHeaderOpen ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
              </button>
              {onDuplicateSection && (
                <button
                  type="button"
                  onClick={() => onDuplicateSection(activeSection.id)}
                  className="min-h-[28px] px-2.5 py-1 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-color)] text-[10px] font-bold text-[var(--text-primary)] flex items-center gap-1 whitespace-nowrap"
                  title="Duplicar este bloco/SS logo depois, deslocando os km seguintes"
                >
                  <Copy className="w-3 h-3 text-sky-400" />
                  Duplicar Bloco
                </button>
              )}
              {sections.length > 1 && (
                <button
                  type="button"
                  onClick={() => onDeleteSection(activeSection.id)}
                  className="p-1.5 rounded-lg bg-rose-500/15 border border-rose-500/35 text-rose-400 hover:bg-rose-500/25"
                  title="Excluir bloco selecionado"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>

          {/* Editor Configurável do Cabeçalho da Seção */}
          {editingHeaderOpen && (
            <div className="relative z-30 pt-2 border-t border-[var(--border-color)] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
              <div>
                <label className="text-[9px] font-bold uppercase text-[var(--text-secondary)] block mb-0.5">
                  Nome do Trecho / SS
                </label>
                <input
                  type="text"
                  value={activeSection.name}
                  onChange={(e) => onUpdateSection(activeSection.id, { name: e.target.value })}
                  className="w-full min-h-[32px] px-2 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[11px] font-bold text-[var(--text-primary)]"
                />
              </div>
              <div className="relative z-30">
                <label className="text-[9px] font-bold uppercase text-[var(--text-secondary)] block mb-0.5">
                  Tipo de Bloco
                </label>
                <select
                  value={activeSection.blockKind}
                  onChange={(e) =>
                    onUpdateSection(activeSection.id, { blockKind: e.target.value as StageBlockKind })
                  }
                  className="relative z-30 w-full min-h-[32px] px-2 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[11px] font-bold text-[var(--text-primary)]"
                >
                  {(['DESL', 'SS', 'REAGR', 'PARK', 'NEUT', 'ZVC'] as StageBlockKind[]).map((bk) => (
                    <option key={bk} value={bk}>
                      {getStageBlockLabel(bk)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-[9px] font-bold uppercase text-[var(--text-secondary)] block mb-0.5">
                  Dia / Seção
                </label>
                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    type="text"
                    placeholder="Dia 1"
                    value={activeSection.dayLabel || ''}
                    onChange={(e) => onUpdateSection(activeSection.id, { dayLabel: e.target.value })}
                    className="w-full min-h-[32px] px-1.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[10px] text-[var(--text-primary)]"
                  />
                  <input
                    type="text"
                    placeholder="Seção 1"
                    value={activeSection.sectionLabel || ''}
                    onChange={(e) => onUpdateSection(activeSection.id, { sectionLabel: e.target.value })}
                    className="w-full min-h-[32px] px-1.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[10px] text-[var(--text-primary)]"
                  />
                </div>
              </div>
              <div>
                <label className="text-[9px] font-bold uppercase text-[var(--text-secondary)] block mb-0.5">
                  Código CH / Limite ZVC
                </label>
                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    type="text"
                    placeholder="CH 1"
                    value={activeSection.chCode || ''}
                    onChange={(e) => onUpdateSection(activeSection.id, { chCode: e.target.value })}
                    className="w-full min-h-[32px] px-1.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[10px] font-mono text-[var(--text-primary)]"
                  />
                  <input
                    type="number"
                    placeholder="km/h"
                    value={activeSection.maxSpeedZvcKmh ?? ''}
                    onChange={(e) =>
                      onUpdateSection(activeSection.id, {
                        maxSpeedZvcKmh: e.target.value ? Number(e.target.value) : undefined,
                      })
                    }
                    className="w-full min-h-[32px] px-1.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[10px] font-mono text-[var(--text-primary)]"
                  />
                </div>
              </div>
              <div>
                <label className="text-[9px] font-bold uppercase text-[var(--text-secondary)] block mb-0.5">
                  Hora Ideal 1º Carro
                </label>
                <input
                  type="text"
                  placeholder="08:30"
                  value={activeSection.firstCarIdealTime || ''}
                  onChange={(e) => onUpdateSection(activeSection.id, { firstCarIdealTime: e.target.value })}
                  className="w-full min-h-[32px] px-2 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[11px] font-mono text-[var(--text-primary)]"
                />
              </div>
              <div>
                <label className="text-[9px] font-bold uppercase text-[var(--text-secondary)] block mb-0.5">
                  Tempo Ideal
                </label>
                <input
                  type="text"
                  placeholder="00:25"
                  value={activeSection.idealDurationStr || ''}
                  onChange={(e) => onUpdateSection(activeSection.id, { idealDurationStr: e.target.value })}
                  className="w-full min-h-[32px] px-2 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[11px] font-mono text-[var(--text-primary)]"
                />
              </div>
              <div>
                <label className="text-[9px] font-bold uppercase text-[var(--text-secondary)] block mb-0.5">
                  Time Allowed
                </label>
                <input
                  type="text"
                  placeholder="00:35"
                  value={activeSection.timeAllowedStr || ''}
                  onChange={(e) => onUpdateSection(activeSection.id, { timeAllowedStr: e.target.value })}
                  className="w-full min-h-[32px] px-2 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[11px] font-mono text-[var(--text-primary)]"
                />
              </div>
              <div className="flex flex-col justify-end rounded-lg bg-[var(--bg-elevated)]/70 border border-[var(--border-color)] px-2 py-1 text-[9px] font-mono tabular-nums text-[var(--text-secondary)]">
                <span>
                  {activeSection.blockKind === 'SS' ? 'Dist. Especial' : 'Dist. Trecho'}:{' '}
                  <strong className="text-[var(--text-primary)]">
                    {(activeSection.stageDistanceKm ?? 0).toFixed(3)} km
                  </strong>
                </span>
                <span>
                  Média do Trecho:{' '}
                  <strong className="text-[var(--text-primary)]">
                    {typeof activeSectionAverageKmh === 'number'
                      ? `${activeSectionAverageKmh.toFixed(2)} km/h`
                      : '--'}
                  </strong>
                </span>
                <span>
                  Dist. Etapa:{' '}
                  <strong className="text-[var(--text-primary)]">
                    {totalEtapaKm.toFixed(3)} km
                  </strong>
                </span>
              </div>
            </div>
          )}

          {/* Barra Rápida de Controles Oficiais CBA/FIA */}
          <div className="relative z-10 pt-1.5 border-t border-[var(--border-color)] space-y-1">
            <div className="text-[9px] font-black uppercase tracking-wider text-[var(--text-secondary)]">
              Inserir Controle FIA
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { kind: 'ch', help: 'CH = Controle Horário: onde a dupla apresenta o cartão na hora ideal. Atraso ou adianto gera penalidade. Toque no mapa para posicionar.', label: 'CH', cls: 'bg-sky-500/15 border-sky-500/45 text-sky-300' },
                  { kind: 'ss_start', help: 'Largada SS: início da prova especial cronometrada. Toque no mapa para posicionar.', label: 'Largada SS', cls: 'bg-red-600/20 border-red-500/50 text-rose-300' },
                  { kind: 'flying_finish', help: 'Chegada Lançada: fim da cronometragem da especial, sem parar o carro. Depois dela vem o STOP. Toque no mapa para posicionar.', label: 'Cheg. Lançada', cls: 'bg-yellow-500/20 border-yellow-500/50 text-yellow-300' },
                  { kind: 'stop', help: 'STOP: parada logo após a chegada lançada para entregar o tempo/cartão. Toque no mapa para posicionar.', label: 'STOP', cls: 'bg-rose-600/20 border-rose-500/50 text-rose-300' },
                  { kind: 'zvc_start', help: 'Início ZVC: começa a Zona de Velocidade Controlada, com limite máximo de velocidade. Toque no mapa para posicionar.', label: 'Início ZVC', cls: 'bg-orange-500/20 border-orange-500/50 text-orange-300' },
                  { kind: 'zvc_end', help: 'Fim ZVC: termina a Zona de Velocidade Controlada. Toque no mapa para posicionar.', label: 'Fim ZVC', cls: 'bg-emerald-500/15 border-emerald-500/45 text-emerald-300' },
                  { kind: 'service_park', help: 'Apoio/Reagrupamento: ponto de assistência ou reagrupamento dos carros. Toque no mapa para posicionar.', label: 'Apoio / Reagr.', cls: 'bg-amber-500/15 border-amber-500/45 text-amber-300' },
                  { kind: 'ambulance', help: 'Ambulância: ponto de resgate posicionado após a largada da especial. Toque no mapa para posicionar.', label: 'Ambulância', cls: 'bg-blue-600/20 border-blue-500/50 text-blue-200' },
                  { kind: 'chicane', help: 'Chicane: redutor de velocidade, normalmente antes do STOP ou de um controle. Toque no mapa para posicionar.', label: 'Chicane', cls: 'bg-yellow-400/20 border-yellow-400/60 text-yellow-200' },
                  { kind: 'parc_ferme', help: 'Parque Fechado: onde os carros ficam guardados sem assistência, no fim do dia/prova. Toque no mapa para posicionar.', label: 'Parque Fechado', cls: 'bg-zinc-700/40 border-zinc-500/60 text-zinc-100' },
                ] as Array<{ kind: StageControlKind; label: string; cls: string; help: string }>
              ).map((btn) => (
                <button
                  key={btn.kind}
                  type="button"
                  onClick={() => onQuickInsertControl(btn.kind)}
                  title={btn.help}
                  aria-label={btn.help}
                  className={`min-h-[28px] px-2.5 py-1 rounded-lg text-[10px] font-black uppercase border flex items-center gap-1 whitespace-nowrap shrink-0 transition hover:brightness-110 ${btn.cls}`}
                >
                  <Plus className="w-3 h-3 shrink-0" />
                  <span>{btn.label}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Banner de Validação Automática de Integridade CBA/FIA */}
      {validationIssues.length > 0 ? (
        <div className="rounded-xl bg-rose-950/60 border border-rose-500/50 px-2.5 py-1.5 space-y-1">
          <div className="flex items-center gap-1.5 text-[10px] font-black uppercase text-rose-300">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>Validação CBA/FIA ({validationIssues.length} pendência{validationIssues.length > 1 ? 's' : ''}) — na ordem, clique para ajustar</span>
          </div>
          <div className="space-y-0.5">
            {validationIssues.map((issue) => (
              <button
                key={issue.id}
                type="button"
                title={issue.fixLabel ? `Ir para o local do ajuste e ${issue.fixLabel.toLowerCase()}` : 'Ir para o local do ajuste'}
                onClick={() => {
                  if (onValidationIssueClick) onValidationIssueClick(issue);
                  else if (issue.sectionId) onSelectSection(issue.sectionId);
                }}
                className="w-full text-left text-[10px] font-semibold text-rose-100/90 hover:text-white hover:bg-rose-500/15 rounded-lg px-1.5 py-1 flex items-center gap-1.5 transition"
              >
                <span className="w-1.5 h-1.5 rounded-full bg-rose-400 shrink-0" />
                <span className="flex-1 min-w-0">{issue.message}</span>
                <span className="shrink-0 text-[9px] font-black uppercase text-amber-300 whitespace-nowrap">
                  {issue.fixLabel ? `${issue.fixLabel} →` : 'Ir para o ajuste →'}
                </span>
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="rounded-xl bg-emerald-950/40 border border-emerald-500/35 px-2.5 py-1 flex items-center gap-1.5 text-[10px] font-bold text-emerald-300">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          <span>Sequência íntegra ✓</span>
        </div>
      )}
    </div>
  );
};
