import React, { useMemo, useState } from 'react';
import { FileText, Trophy } from 'lucide-react';
import type {
  RallyEvent,
  StageResultStatus,
  StageResultsData,
  StageTeamResult,
  TeamRegistration,
} from '../types/rally';
import {
  computeStageStandings,
  deriveStageColumns,
  formatStageTime,
  formatStageTotalTime,
  parseStageTime,
} from '../utils/stageResults';

interface StageResultsAdminProps {
  event: RallyEvent;
  confirmedTeams: TeamRegistration[];
  onSaveEvent: (updated: RallyEvent) => Promise<void>;
  showToast: (msg: string) => void;
  onExportPdf: () => void;
  exportingPdf: boolean;
}

/**
 * Tempos & Resultados da Velocidade: admin lança o tempo de cada dupla em
 * cada SS (grade dupla x SS), penalização, bônus e NC/NL. A classificação
 * por categoria (formato Scorpus) é calculada na hora.
 */
export const StageResultsAdmin: React.FC<StageResultsAdminProps> = ({
  event,
  confirmedTeams,
  onSaveEvent,
  showToast,
  onExportPdf,
  exportingPdf,
}) => {
  const columns = useMemo(() => deriveStageColumns(event), [event]);
  const hasSsBlocks = (event.stageSections || []).some((s) => s.blockKind === 'SS');
  const standings = useMemo(
    () => computeStageStandings(event, confirmedTeams),
    [event, confirmedTeams]
  );
  const [saving, setSaving] = useState(false);

  const saveResults = async (next: StageResultsData) => {
    setSaving(true);
    try {
      await onSaveEvent({
        ...event,
        stageResults: next,
        updatedAtIso: new Date().toISOString(),
      });
    } finally {
      setSaving(false);
    }
  };

  const updateEntry = (teamId: string, patch: Partial<StageTeamResult>) => {
    const entries = { ...(event.stageResults?.entries || {}) };
    const current: StageTeamResult = entries[teamId] || { teamId, ss: [] };
    entries[teamId] = { ...current, ...patch, teamId };
    void saveResults({ ...event.stageResults, entries });
  };

  const handleSsTimeBlur = (team: TeamRegistration, ssIndex: number, raw: string) => {
    const entry = event.stageResults?.entries?.[team.teamId];
    const ss = [...(entry?.ss || [])];
    while (ss.length < columns.length) ss.push({});
    const text = raw.trim();
    if (!text) {
      if (ss[ssIndex]?.timeSec === undefined) return;
      ss[ssIndex] = { ...ss[ssIndex], timeSec: undefined };
      updateEntry(team.teamId, { ss });
      return;
    }
    const parsed = parseStageTime(text);
    if (parsed === null) {
      showToast(`Tempo inválido "${text}". Use mm:ss.cc (ex: 6:58.71).`);
      return;
    }
    if (ss[ssIndex]?.timeSec === parsed && !ss[ssIndex]?.status) return;
    ss[ssIndex] = { timeSec: parsed };
    updateEntry(team.teamId, { ss });
  };

  const handleSsStatus = (
    team: TeamRegistration,
    ssIndex: number,
    status: StageResultStatus | ''
  ) => {
    const entry = event.stageResults?.entries?.[team.teamId];
    const ss = [...(entry?.ss || [])];
    while (ss.length < columns.length) ss.push({});
    ss[ssIndex] = status ? { status } : {};
    updateEntry(team.teamId, { ss });
  };

  const handlePenaltyBonusBlur = (
    team: TeamRegistration,
    field: 'penaltySec' | 'bonusSec',
    raw: string
  ) => {
    const entry = event.stageResults?.entries?.[team.teamId];
    const text = raw.trim();
    const parsed = text ? parseStageTime(text) : 0;
    if (parsed === null) {
      showToast(`Valor inválido "${text}". Use mm:ss.cc ou segundos.`);
      return;
    }
    if ((entry?.[field] || 0) === parsed) return;
    updateEntry(team.teamId, { [field]: parsed || undefined });
  };

  const inputClass =
    'w-[86px] min-h-[34px] px-1.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[11px] font-mono tabular-nums text-center text-[var(--text-primary)]';
  const selectClass =
    'min-h-[34px] px-1 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-color)] text-[10px] font-black text-[var(--text-secondary)]';

  return (
    <div className="flex-1 overflow-y-auto p-3 sm:p-5">
      <div className="mx-auto w-full max-w-6xl space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-sm font-black uppercase tracking-wider text-rose-300 flex items-center gap-1.5">
              <Trophy className="w-4 h-4" /> Tempos &amp; Resultados · Velocidade
            </h2>
            <p className="text-[11px] text-[var(--text-secondary)] mt-0.5">
              Lance o tempo de cada dupla em cada SS (mm:ss.cc, ex: 6:58.71). Salva ao sair do
              campo{saving ? ' · salvando...' : ''}.
            </p>
          </div>
          <button
            type="button"
            disabled={exportingPdf}
            onClick={onExportPdf}
            className="min-h-[38px] px-3 rounded-xl bg-[#DC2626] hover:bg-red-500 text-xs font-black uppercase text-white flex items-center gap-1.5 whitespace-nowrap"
          >
            <FileText className="w-3.5 h-3.5" />
            {exportingPdf ? 'Gerando...' : 'PDF Resultados'}
          </button>
        </div>

        {!hasSsBlocks && (
          <label className="flex items-center gap-2 text-[11px] font-bold text-[var(--text-secondary)]">
            Nº de SS (sem blocos SS no levantamento):
            <input
              type="number"
              min={1}
              max={30}
              defaultValue={columns.length}
              key={columns.length}
              onBlur={(e) => {
                const value = Math.max(1, Math.min(30, Number(e.target.value) || 6));
                if (value !== columns.length) {
                  void saveResults({ ...event.stageResults, ssCount: value, entries: event.stageResults?.entries || {} });
                }
              }}
              className="w-16 min-h-[34px] px-2 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-xs font-mono text-center text-[var(--text-primary)]"
            />
          </label>
        )}

        {confirmedTeams.length === 0 ? (
          <div className="p-6 rounded-2xl bg-[var(--bg-card)] border border-[var(--border-color)] text-center text-xs text-[var(--text-secondary)]">
            Nenhuma dupla confirmada ainda. Cadastre/confirme as duplas em “2. Duplas &amp;
            Categorias” para lançar os tempos.
          </div>
        ) : (
          <>
            {/* Grade de lançamento */}
            <section className="rounded-2xl bg-[var(--bg-card)] border border-[var(--border-color)] overflow-hidden">
              <div className="px-3.5 py-2.5 border-b border-[var(--border-color)] text-xs font-black uppercase tracking-wider text-[var(--text-primary)]">
                Lançamento de tempos por SS
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[760px] text-[11px]">
                  <thead>
                    <tr className="text-left text-[var(--text-secondary)] uppercase">
                      <th className="px-3 py-2">Nº · Dupla</th>
                      {columns.map((col) => (
                        <th key={col.label} className="px-1.5 py-2 text-center" title={col.name}>
                          {col.label}
                        </th>
                      ))}
                      <th className="px-1.5 py-2 text-center">Penalização</th>
                      <th className="px-1.5 py-2 text-center">Bônus</th>
                      <th className="px-1.5 py-2 text-center">Geral</th>
                    </tr>
                  </thead>
                  <tbody>
                    {confirmedTeams.map((team) => {
                      const entry = event.stageResults?.entries?.[team.teamId];
                      return (
                        <tr key={team.teamId} className="border-t border-[var(--border-color)]">
                          <td className="px-3 py-2 min-w-[170px]">
                            <div className="font-black text-[var(--text-primary)]">
                              #{team.carNumber} · {team.category}
                            </div>
                            <div className="text-[var(--text-secondary)] truncate">
                              {team.pilotName} / {team.navigatorName}
                            </div>
                          </td>
                          {columns.map((col) => {
                            const item = entry?.ss?.[col.index];
                            return (
                              <td key={col.label} className="px-1.5 py-1.5">
                                <div className="flex items-center justify-center gap-1">
                                  <input
                                    type="text"
                                    inputMode="decimal"
                                    placeholder="mm:ss.cc"
                                    defaultValue={
                                      typeof item?.timeSec === 'number'
                                        ? formatStageTime(item.timeSec)
                                        : ''
                                    }
                                    key={`${team.teamId}-${col.index}-${item?.timeSec ?? ''}-${item?.status ?? ''}`}
                                    onBlur={(e) => handleSsTimeBlur(team, col.index, e.target.value)}
                                    className={inputClass}
                                    aria-label={`Tempo ${col.label} carro ${team.carNumber}`}
                                  />
                                  <select
                                    value={item?.status || ''}
                                    onChange={(e) =>
                                      handleSsStatus(
                                        team,
                                        col.index,
                                        e.target.value as StageResultStatus | ''
                                      )
                                    }
                                    className={selectClass}
                                    aria-label={`Status ${col.label} carro ${team.carNumber}`}
                                    title="NC = não completou · NL = não largou"
                                  >
                                    <option value="">—</option>
                                    <option value="NC">NC</option>
                                    <option value="NL">NL</option>
                                  </select>
                                </div>
                              </td>
                            );
                          })}
                          <td className="px-1.5 py-1.5 text-center">
                            <input
                              type="text"
                              inputMode="decimal"
                              placeholder="0:00.00"
                              defaultValue={entry?.penaltySec ? formatStageTime(entry.penaltySec) : ''}
                              key={`${team.teamId}-pen-${entry?.penaltySec ?? ''}`}
                              onBlur={(e) => handlePenaltyBonusBlur(team, 'penaltySec', e.target.value)}
                              className={inputClass}
                              aria-label={`Penalização carro ${team.carNumber}`}
                            />
                          </td>
                          <td className="px-1.5 py-1.5 text-center">
                            <input
                              type="text"
                              inputMode="decimal"
                              placeholder="0:00.00"
                              defaultValue={entry?.bonusSec ? formatStageTime(entry.bonusSec) : ''}
                              key={`${team.teamId}-bon-${entry?.bonusSec ?? ''}`}
                              onBlur={(e) => handlePenaltyBonusBlur(team, 'bonusSec', e.target.value)}
                              className={inputClass}
                              aria-label={`Bônus carro ${team.carNumber}`}
                            />
                          </td>
                          <td className="px-1.5 py-1.5 text-center">
                            <select
                              value={entry?.status || ''}
                              onChange={(e) =>
                                updateEntry(team.teamId, {
                                  status: (e.target.value || undefined) as
                                    | StageResultStatus
                                    | undefined,
                                })
                              }
                              className={selectClass}
                              aria-label={`Status geral carro ${team.carNumber}`}
                              title="Status geral forçado: NC = não completou · NL = não largou"
                            >
                              <option value="">Auto</option>
                              <option value="NC">NC</option>
                              <option value="NL">NL</option>
                            </select>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Classificação formato Scorpus */}
            {standings.map((group) => (
              <section
                key={group.category}
                className="rounded-2xl bg-[var(--bg-card)] border border-[var(--border-color)] overflow-hidden"
              >
                <div className="px-3.5 py-2.5 border-b border-[var(--border-color)] text-xs font-black uppercase tracking-wider text-rose-300">
                  {group.category}
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[860px] text-[11px]">
                    <thead>
                      <tr className="text-left text-[var(--text-secondary)] uppercase">
                        <th className="px-3 py-2">Pos.</th>
                        <th className="px-2 py-2">Nº</th>
                        <th className="px-2 py-2">Piloto / Navegador · Cidade</th>
                        {columns.map((col) => (
                          <th key={col.label} className="px-2 py-2 text-right">
                            {col.label}
                          </th>
                        ))}
                        <th className="px-2 py-2 text-right">Penalização</th>
                        <th className="px-2 py-2 text-right">Bônus</th>
                        <th className="px-2 py-2 text-right">Tempo</th>
                        <th className="px-2 py-2 text-right">Dif. Ant</th>
                        <th className="px-3 py-2 text-right">Dif. 1º</th>
                      </tr>
                    </thead>
                    <tbody className="font-mono tabular-nums">
                      {group.rows.map((row) => (
                        <tr key={row.team.teamId} className="border-t border-[var(--border-color)]">
                          <td className="px-3 py-2 font-black">
                            {row.position ? `${row.position}.` : '—'}
                          </td>
                          <td className="px-2 py-2 font-black">#{row.team.carNumber}</td>
                          <td className="px-2 py-2 font-sans">
                            <div className="font-bold text-[var(--text-primary)]">
                              {row.team.pilotName} / {row.team.navigatorName}
                            </div>
                            <div className="text-[10px] text-[var(--text-secondary)]">
                              {[row.team.vehicle, row.team.city].filter(Boolean).join(' · ')}
                            </div>
                          </td>
                          {row.ssTimesSec.map((t, i) => (
                            <td key={i} className="px-2 py-2 text-right">
                              {row.ssStatus[i] || (t !== null ? formatStageTime(t) : '—')}
                            </td>
                          ))}
                          <td className="px-2 py-2 text-right">
                            {row.penaltySec ? formatStageTotalTime(row.penaltySec) : '—'}
                          </td>
                          <td className="px-2 py-2 text-right">
                            {row.bonusSec ? formatStageTotalTime(row.bonusSec) : '—'}
                          </td>
                          <td className="px-2 py-2 text-right font-black text-[var(--text-primary)]">
                            {row.totalSec !== null
                              ? formatStageTotalTime(row.totalSec)
                              : row.status || '—'}
                          </td>
                          <td className="px-2 py-2 text-right">
                            {row.diffPrevSec !== null
                              ? `+${formatStageTotalTime(row.diffPrevSec)}`
                              : '—'}
                          </td>
                          <td className="px-3 py-2 text-right">
                            {row.diffLeaderSec !== null
                              ? `+${formatStageTotalTime(row.diffLeaderSec)}`
                              : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            ))}
          </>
        )}
      </div>
    </div>
  );
};
