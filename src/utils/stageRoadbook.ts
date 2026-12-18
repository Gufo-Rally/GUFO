import type {
  RoadbookTulipa,
  StageBlockKind,
  StageControlKind,
  StageSectionHeader,
  TulipaIconKind,
} from '../types/rally';
import { parseTrackFileToGeoResult } from './geoKmlParser';
import { computeAverageKmh, parseDurationToMinutes } from './stageItinerary';
import { computeLocalBearingDeg, haversineMeters } from './rallyEngine';

export interface StageTrackPoint {
  lat: number;
  lon: number;
  km: number;
  speedKmh?: number;
  alt?: number | null;
  stageSectionId?: string;
  stageBlockKind?: StageBlockKind;
}

export interface StageValidationIssue {
  id: string;
  severity: 'error' | 'warning';
  sectionId?: string;
  sectionName: string;
  blockKind: StageBlockKind;
  message: string;
  /** Controle que falta: clicar na pendência arma a colocação dele. */
  fixControlKind?: StageControlKind;
  /** Rótulo curto do ajuste (ex.: "Colocar CH"). */
  fixLabel?: string;
  /** Km aproximado onde o ajuste deve ser feito (centraliza o mapa). */
  anchorKm?: number;
}

export function calibrationPctToFactor(calibrationPct: number): number {
  const safe = Number.isFinite(calibrationPct) ? calibrationPct : 0;
  return Number((1 + safe / 100).toFixed(4));
}

export function factorToCalibrationPct(factor: number): number {
  if (!Number.isFinite(factor) || factor <= 0) return 0;
  return Number(((factor - 1) * 100).toFixed(3));
}

export function formatCapDeg(cap: number | null | undefined): string {
  if (typeof cap !== 'number' || !Number.isFinite(cap)) return 'CAP ---°';
  const norm = Math.round(((cap % 360) + 360) % 360);
  return `CAP ${String(norm).padStart(3, '0')}°`;
}

export function getStageBlockColorHex(kind?: StageBlockKind): string {
  switch (kind) {
    case 'SS':
      return '#DC2626'; // Vermelho — Especial (SS / PE)
    case 'NEUT':
    case 'REAGR':
    case 'PARK':
      return '#EAB308'; // Amarelo — Neutralização / Reagrupamento / Parque
    case 'ZVC':
      return '#F97316'; // Laranja — Zona de Velocidade Controlada
    case 'DESL':
    default:
      return '#2563EB'; // Azul — Deslocamento / Liaison
  }
}

export function getStageBlockLabel(kind?: StageBlockKind): string {
  switch (kind) {
    case 'SS':
      return 'Especial (SS / PE)';
    case 'DESL':
      return 'Deslocamento (DESL)';
    case 'NEUT':
      return 'Neutralização';
    case 'REAGR':
      return 'Reagrupamento';
    case 'PARK':
      return 'Parque de Apoio';
    case 'ZVC':
      return 'ZVC (Vel. Controlada)';
    default:
      return 'Deslocamento';
  }
}

export function getStageControlBadgeLabel(
  kind?: StageControlKind,
  chLabel?: string,
  maxSpeedZvcKmh?: number
): string | null {
  switch (kind) {
    case 'ch':
      return chLabel?.trim() || 'CH';
    case 'ss_start':
      return 'LARGADA SS';
    case 'flying_finish':
      return 'CHEGADA LANÇADA';
    case 'stop':
      return 'STOP';
    case 'zvc_start':
      return `INÍCIO ZVC${maxSpeedZvcKmh ? ` (${maxSpeedZvcKmh})` : ''}`;
    case 'zvc_end':
      return 'FIM ZVC';
    case 'regroup':
      return 'REAGRUPAMENTO';
    case 'service_park':
      return 'PARQUE DE APOIO';
    case 'ambulance':
      return 'AMBULÂNCIA';
    case 'chicane':
      return 'CHICANE';
    case 'parc_ferme':
      return 'PARQUE FECHADO';
    default:
      return null;
  }
}

export function recalculateStageTrackDistances<
  T extends { lat: number; lon: number; km?: number; speedKmh?: number; alt?: number | null }
>(pts: T[], calibrationFactor = 1): Array<T & { km: number }> {
  const safeFactor = Number.isFinite(calibrationFactor) && calibrationFactor > 0 ? calibrationFactor : 1;
  let accKm = 0;
  return pts.map((pt, i) => {
    if (i > 0) {
      const rawMeters = haversineMeters(pts[i - 1].lat, pts[i - 1].lon, pt.lat, pt.lon);
      accKm += (rawMeters / 1000) * safeFactor;
    }
    return {
      ...pt,
      lat: Number(pt.lat.toFixed(6)),
      lon: Number(pt.lon.toFixed(6)),
      km: Number(accKm.toFixed(3)),
    };
  });
}

/**
 * Calcula o rumo magnético (CAP 000°–359°) na saída de uma tulipa ao longo da trilha geodésica.
 */
export function computeExitCapAlongTrack(
  row: { lat: number; lon: number; routePointIndex?: number },
  rowIdx: number,
  allRows: Array<{ lat: number; lon: number }>,
  track: Array<{ lat: number; lon: number }>
): number | null {
  if (!Number.isFinite(row.lat) || !Number.isFinite(row.lon)) return null;

  if (track.length >= 2) {
    let baseIdx =
      typeof row.routePointIndex === 'number' &&
      row.routePointIndex >= 0 &&
      row.routePointIndex < track.length
        ? row.routePointIndex
        : -1;

    if (baseIdx < 0) {
      let bestDist = Number.POSITIVE_INFINITY;
      for (let i = 0; i < track.length; i += 1) {
        const d = haversineMeters(row.lat, row.lon, track[i].lat, track[i].lon);
        if (d < bestDist) {
          bestDist = d;
          baseIdx = i;
        }
      }
    }

    if (baseIdx >= 0) {
      let fwdIdx = Math.min(track.length - 1, baseIdx + 1);
      while (
        fwdIdx < track.length - 1 &&
        haversineMeters(track[baseIdx].lat, track[baseIdx].lon, track[fwdIdx].lat, track[fwdIdx].lon) < 18
      ) {
        fwdIdx += 1;
      }
      if (
        fwdIdx > baseIdx &&
        haversineMeters(track[baseIdx].lat, track[baseIdx].lon, track[fwdIdx].lat, track[fwdIdx].lon) >= 2
      ) {
        return Math.round(computeLocalBearingDeg(track[baseIdx], track[fwdIdx])) % 360;
      }
      if (baseIdx > 0) {
        const prevIdx = Math.max(0, baseIdx - 1);
        if (haversineMeters(track[prevIdx].lat, track[prevIdx].lon, track[baseIdx].lat, track[baseIdx].lon) >= 2) {
          return Math.round(computeLocalBearingDeg(track[prevIdx], track[baseIdx])) % 360;
        }
      }
    }
  }

  const nextRow = allRows[rowIdx + 1];
  if (
    nextRow &&
    Number.isFinite(nextRow.lat) &&
    Number.isFinite(nextRow.lon) &&
    haversineMeters(row.lat, row.lon, nextRow.lat, nextRow.lon) >= 2
  ) {
    return Math.round(computeLocalBearingDeg(row, nextRow)) % 360;
  }

  const prevRow = rowIdx > 0 ? allRows[rowIdx - 1] : null;
  if (
    prevRow &&
    Number.isFinite(prevRow.lat) &&
    Number.isFinite(prevRow.lon) &&
    haversineMeters(prevRow.lat, prevRow.lon, row.lat, row.lon) >= 2
  ) {
    return Math.round(computeLocalBearingDeg(prevRow, row)) % 360;
  }

  return null;
}

export function enrichTulipasWithRouteCap(
  tulipas: RoadbookTulipa[],
  track: Array<{ lat: number; lon: number }>,
  forceRecalc = false
): RoadbookTulipa[] {
  return tulipas.map((t, idx) => {
    const computed = computeExitCapAlongTrack(t, idx, tulipas, track);
    if (computed !== null && (forceRecalc || t.cap === null || t.cap === undefined)) {
      return { ...t, cap: computed };
    }
    return t;
  });
}

export function createDefaultStageSections(): StageSectionHeader[] {
  return [
    {
      id: 'sec_desl_1',
      blockKind: 'DESL',
      name: 'Deslocamento 1',
      dayLabel: 'Dia 1',
      sectionLabel: 'Seção 1',
      firstCarIdealTime: '08:00',
      idealDurationStr: '00:25',
      timeAllowedStr: '00:35',
      chCode: 'CH 1',
    },
  ];
}

export function recalculateStageRoadbook(
  tulipas: RoadbookTulipa[],
  sections: StageSectionHeader[],
  track: StageTrackPoint[]
): { tulipas: RoadbookTulipa[]; sections: StageSectionHeader[]; totalKm: number } {
  const sorted = [...tulipas].sort((a, b) => a.totalKm - b.totalKm);
  const firstSectionId = sections[0]?.id;
  const sectionMap = new Map<string, StageSectionHeader>();
  sections.forEach((s) => sectionMap.set(s.id, s));

  let displayAcc = 0;
  const normalizedRows: RoadbookTulipa[] = sorted.map((row, idx) => {
    const prev = idx > 0 ? sorted[idx - 1] : null;
    const interKm = prev ? Number(Math.max(0, row.totalKm - prev.totalKm).toFixed(3)) : Number((row.totalKm || 0).toFixed(3));
    if (idx === 0) {
      displayAcc = Number((row.totalKm || 0).toFixed(3));
    } else if (prev?.resetsOdometer || prev?.resetOdometer) {
      displayAcc = interKm;
    } else {
      displayAcc = Number((displayAcc + interKm).toFixed(3));
    }

    const effectiveSecId =
      row.stageSectionId && sectionMap.has(row.stageSectionId)
        ? row.stageSectionId
        : firstSectionId;
    const sec = effectiveSecId ? sectionMap.get(effectiveSecId) : undefined;
    const cap = computeExitCapAlongTrack(row, idx, sorted, track) ?? row.cap ?? null;

    return {
      ...row,
      tulipa: idx + 1,
      interKm,
      displayKm: row.resetsOdometer ? 0 : displayAcc,
      stageSectionId: effectiveSecId,
      stageBlockKind: row.stageBlockKind || sec?.blockKind || 'DESL',
      cap,
    };
  });

  const trackMaxKm = track.length >= 2 ? track[track.length - 1].km : 0;
  const rowsMaxKm = normalizedRows.length > 0 ? normalizedRows[normalizedRows.length - 1].totalKm : 0;
  const totalEtapaKm = Math.max(trackMaxKm, rowsMaxKm);

  const updatedSections = sections.map((sec) => {
    const secRows = normalizedRows.filter((r) => r.stageSectionId === sec.id);
    const secTrackPts = track.filter((pt) => pt.stageSectionId === sec.id);
    let distKm = 0;

    if (sec.blockKind === 'SS') {
      const ssStartRow = secRows.find((r) => resolveControlKind(r) === 'ss_start');
      const flyingFinishRow = [...secRows]
        .reverse()
        .find((r) => resolveControlKind(r) === 'flying_finish');
      if (ssStartRow && flyingFinishRow && flyingFinishRow.totalKm >= ssStartRow.totalKm) {
        distKm = Math.max(0, flyingFinishRow.totalKm - ssStartRow.totalKm);
      } else if (ssStartRow && secRows.length >= 2) {
        distKm = Math.max(0, secRows[secRows.length - 1].totalKm - ssStartRow.totalKm);
      } else if (secTrackPts.length >= 2) {
        distKm = Math.max(0, secTrackPts[secTrackPts.length - 1].km - secTrackPts[0].km);
      } else if (secRows.length >= 2) {
        distKm = Math.max(0, secRows[secRows.length - 1].totalKm - secRows[0].totalKm);
      } else if (secRows.length === 1) {
        distKm = secRows[0].interKm || 0;
      }
    } else if (secTrackPts.length >= 2) {
      distKm = Math.max(0, secTrackPts[secTrackPts.length - 1].km - secTrackPts[0].km);
    } else if (secRows.length >= 2) {
      distKm = Math.max(0, secRows[secRows.length - 1].totalKm - secRows[0].totalKm);
    } else if (secRows.length === 1) {
      distKm = secRows[0].interKm || 0;
    }

    return {
      ...sec,
      stageDistanceKm: Number(distKm.toFixed(3)),
      etapaTotalDistanceKm: Number(totalEtapaKm.toFixed(3)),
    };
  });

  return {
    tulipas: normalizedRows,
    sections: updatedSections,
    totalKm: Number(totalEtapaKm.toFixed(3)),
  };
}

function resolveControlKind(row: RoadbookTulipa): StageControlKind {
  if (row.stageControlKind && row.stageControlKind !== 'none') return row.stageControlKind;
  if (row.tulipaIcon === 'fia_ch') return 'ch';
  if (row.tulipaIcon === 'fia_ss_start') return 'ss_start';
  if (row.tulipaIcon === 'fia_flying_finish') return 'flying_finish';
  if (row.tulipaIcon === 'fia_stop') return 'stop';
  if (row.tulipaIcon === 'fia_service_park') return 'service_park';
  if (row.tulipaIcon === 'fia_zvc') return 'zvc_start';
  if (row.tulipaIcon === 'fia_ambulance') return 'ambulance';
  if (row.tulipaIcon === 'fia_chicane') return 'chicane';
  if (row.tulipaIcon === 'fia_parc_ferme') return 'parc_ferme';
  return 'none';
}

/**
 * Validação Automática de Integridade CBA/FIA (Modo Velocidade):
 * - Todo bloco DESL aberto deve fechar com CH (Controle Horário).
 * - Todo bloco SS/PE aberto deve fechar com Chegada Lançada (Flying Finish) e STOP antes do próximo bloco.
 * - Qualquer Início de ZVC deve ter um Fim de ZVC ou encerramento explícito.
 */
export function validateStageRoadbookIntegrity(
  tulipas: RoadbookTulipa[],
  sections: StageSectionHeader[]
): StageValidationIssue[] {
  const issues: StageValidationIssue[] = [];
  if (sections.length === 0 && tulipas.length === 0) return issues;

  sections.forEach((sec) => {
    const rows = tulipas.filter((t) => t.stageSectionId === sec.id);
    if (rows.length === 0) return;
    const sorted = [...rows].sort((a, b) => a.totalKm - b.totalKm);
    const firstKm = sorted[0].totalKm;
    const lastKm = sorted[sorted.length - 1].totalKm;
    const kmOf = (kind: StageControlKind) =>
      sorted.find((t) => resolveControlKind(t) === kind)?.totalKm;

    const controls = rows.map(resolveControlKind);
    if (sec.blockKind === 'DESL') {
      const hasCh = controls.includes('ch');
      if (!hasCh) {
        issues.push({
          id: `val_desl_no_ch_${sec.id}`,
          severity: 'error',
          sectionId: sec.id,
          sectionName: sec.name,
          blockKind: 'DESL',
          message: `Deslocamento "${sec.name}" aberto sem fechamento por CH (Controle Horário).`,
          fixControlKind: 'ch', fixLabel: 'Colocar CH', anchorKm: lastKm,
        });
      }
    } else if (sec.blockKind === 'SS') {
      const hasSsStart = controls.includes('ss_start');
      const hasFlyingFinish = controls.includes('flying_finish');
      const hasStop = controls.includes('stop');
      if (!hasSsStart) {
        issues.push({
          id: `val_ss_no_start_${sec.id}`,
          severity: 'warning',
          sectionId: sec.id,
          sectionName: sec.name,
          blockKind: 'SS',
          message: `Especial "${sec.name}" sem marcação de Largada SS para apuração exata da distância.`,
          fixControlKind: 'ss_start', fixLabel: 'Colocar Largada SS', anchorKm: firstKm,
        });
      }
      if (!hasFlyingFinish && !hasStop) {
        issues.push({
          id: `val_ss_no_finish_stop_${sec.id}`,
          severity: 'error',
          sectionId: sec.id,
          sectionName: sec.name,
          blockKind: 'SS',
          message: `Especial "${sec.name}" sem Chegada Lançada (Flying Finish) e STOP de fechamento.`,
          fixControlKind: 'flying_finish', fixLabel: 'Colocar Chegada Lançada', anchorKm: lastKm,
        });
      } else if (!hasFlyingFinish) {
        issues.push({
          id: `val_ss_no_ff_${sec.id}`,
          severity: 'error',
          sectionId: sec.id,
          sectionName: sec.name,
          blockKind: 'SS',
          message: `Especial "${sec.name}" possui STOP, mas falta marcar a Chegada Lançada (Flying Finish).`,
          fixControlKind: 'flying_finish', fixLabel: 'Colocar Chegada Lançada', anchorKm: kmOf('stop') ?? lastKm,
        });
      } else if (!hasStop) {
        issues.push({
          id: `val_ss_no_stop_${sec.id}`,
          severity: 'error',
          sectionId: sec.id,
          sectionName: sec.name,
          blockKind: 'SS',
          message: `Especial "${sec.name}" possui Chegada Lançada, mas falta o controle STOP obrigatório.`,
          fixControlKind: 'stop', fixLabel: 'Colocar STOP', anchorKm: kmOf('flying_finish') ?? lastKm,
        });
      }
    } else if (sec.blockKind === 'ZVC') {
      const hasEnd = controls.includes('zvc_end');
      if (!hasEnd) {
        issues.push({
          id: `val_zvc_no_end_${sec.id}`,
          severity: 'warning',
          sectionId: sec.id,
          sectionName: sec.name,
          blockKind: 'ZVC',
          message: `Zona de Velocidade Controlada "${sec.name}" sem marcação de Fim ZVC.`,
          fixControlKind: 'zvc_end', fixLabel: 'Colocar Fim ZVC', anchorKm: lastKm,
        });
      }
    }

    // Segurança CBA/FIA: ambulância após a largada e chicane antes do STOP.
    if (sec.blockKind === 'SS' && rows.length > 0) {
      const sortedRows = [...rows].sort((a, b) => a.totalKm - b.totalKm);
      const sortedControls = sortedRows.map(resolveControlKind);
      const startIdx = sortedControls.indexOf('ss_start');
      const stopIdx = sortedControls.indexOf('stop');
      const ambulanceIdx = sortedControls.indexOf('ambulance');
      const chicaneIdx = sortedControls.indexOf('chicane');
      if (startIdx >= 0 && (ambulanceIdx < 0 || ambulanceIdx < startIdx)) {
        issues.push({
          id: `val_ss_no_ambulance_${sec.id}`,
          severity: 'warning',
          sectionId: sec.id,
          sectionName: sec.name,
          blockKind: 'SS',
          message: `Especial "${sec.name}" sem ambulância marcada após a largada SS.`,
          fixControlKind: 'ambulance', fixLabel: 'Colocar Ambulância', anchorKm: kmOf('ss_start') ?? firstKm,
        });
      }
      if (stopIdx >= 0 && chicaneIdx < 0) {
        issues.push({
          id: `val_ss_no_chicane_${sec.id}`,
          severity: 'warning',
          sectionId: sec.id,
          sectionName: sec.name,
          blockKind: 'SS',
          message: `Especial "${sec.name}" com STOP sem chicane de redução antes do controle.`,
          fixControlKind: 'chicane', fixLabel: 'Colocar Chicane', anchorKm: kmOf('stop') ?? lastKm,
        });
      }
      if (stopIdx >= 0 && chicaneIdx > stopIdx) {
        issues.push({
          id: `val_ss_chicane_after_stop_${sec.id}`,
          severity: 'error',
          sectionId: sec.id,
          sectionName: sec.name,
          blockKind: 'SS',
          message: `Chicane da especial "${sec.name}" está depois do STOP: ela deve ficar antes do controle.`,
          anchorKm: kmOf('chicane') ?? lastKm,
        });
      }
    }

    // Média do trecho: distância conhecida exige tempo; média absurda é erro/aviso.
    const secRowsSorted = [...rows].sort((a, b) => a.totalKm - b.totalKm);
    const secSpanKm =
      secRowsSorted.length >= 2
        ? Math.max(0, secRowsSorted[secRowsSorted.length - 1].totalKm - secRowsSorted[0].totalKm)
        : sec.stageDistanceKm || 0;
    const secTimeMin =
      parseDurationToMinutes(sec.timeAllowedStr) ?? parseDurationToMinutes(sec.idealDurationStr);
    if (secSpanKm > 0 && secTimeMin === null) {
      issues.push({
        id: `val_no_time_${sec.id}`,
        severity: 'warning',
        sectionId: sec.id,
        sectionName: sec.name,
        blockKind: sec.blockKind,
        message: `Trecho "${sec.name}" com distância conhecida sem tempo permitido: média não calculada.`,
        anchorKm: firstKm,
      });
    }
    const secAvg = computeAverageKmh(secSpanKm, secTimeMin);
    if (secAvg !== null) {
      const errorLimit = sec.blockKind === 'SS' ? 200 : 130;
      const warningLimit = sec.blockKind === 'SS' ? 140 : 80;
      if (secAvg > errorLimit) {
        issues.push({
          id: `val_avg_error_${sec.id}`,
          severity: 'error',
          sectionId: sec.id,
          sectionName: sec.name,
          blockKind: sec.blockKind,
          message: `Média impossível no trecho "${sec.name}": ${secAvg.toFixed(2)} km/h. Confira distância e tempo permitido.`,
          anchorKm: firstKm,
        });
      } else if (secAvg > warningLimit) {
        issues.push({
          id: `val_avg_warn_${sec.id}`,
          severity: 'warning',
          sectionId: sec.id,
          sectionName: sec.name,
          blockKind: sec.blockKind,
          message: `Média alta no trecho "${sec.name}": ${secAvg.toFixed(2)} km/h. Confira distância e tempo permitido.`,
          anchorKm: firstKm,
        });
      }
    }
  });

  // Fallback check if user started ZVC inside any section without Fim ZVC anywhere after
  let openZvcSection: string | null = null;
  for (const row of tulipas) {
    const ctrl = resolveControlKind(row);
    if (ctrl === 'zvc_start') {
      openZvcSection = row.stageSectionId || 'default';
    } else if (ctrl === 'zvc_end') {
      openZvcSection = null;
    }
  }
  if (openZvcSection && !issues.some((i) => i.blockKind === 'ZVC')) {
    const sec = sections.find((s) => s.id === openZvcSection);
    issues.push({
      id: `val_zvc_open_tail`,
      severity: 'warning',
      sectionId: sec?.id,
      sectionName: sec?.name || 'Trecho',
      blockKind: 'ZVC',
      message: `Início de ZVC marcado em "${sec?.name || 'Trecho'}" sem referência de Fim de ZVC.`,
      fixControlKind: 'zvc_end', fixLabel: 'Colocar Fim ZVC',
      anchorKm: tulipas.filter((t) => t.stageSectionId === sec?.id).sort((a, b) => b.totalKm - a.totalKm)[0]?.totalKm,
    });
  }

  // Ordem certa: ordem dos blocos, depois km do ajuste, depois a ordem
  // natural dos controles no trecho (CH/Largada → Ambulância → Chegada →
  // Chicane → STOP). É a fila que o fluxo guiado segue.
  const priority: Partial<Record<StageControlKind, number>> = {
    ch: 0, ss_start: 1, ambulance: 2, flying_finish: 3, chicane: 4, stop: 5, zvc_end: 6,
  };
  const secIndex = new Map(sections.map((sec, i) => [sec.id, i]));
  issues.sort((a, b) => {
    const sa = secIndex.get(a.sectionId || '') ?? 999;
    const sb = secIndex.get(b.sectionId || '') ?? 999;
    if (sa !== sb) return sa - sb;
    const ka = a.anchorKm ?? Infinity;
    const kb = b.anchorKm ?? Infinity;
    if (Math.abs(ka - kb) > 0.001) return ka - kb;
    return (priority[a.fixControlKind as StageControlKind] ?? 9) -
      (priority[b.fixControlKind as StageControlKind] ?? 9);
  });
  return issues;
}

function inferStageControlFromWaypointName(name: string): {
  controlKind: StageControlKind;
  icon: TulipaIconKind;
  blockHint?: StageBlockKind;
} {
  const upper = name.toUpperCase();
  if (/AMBUL|MEDICAL|MÉDIC|MEDIC|RESGATE/.test(upper)) {
    return { controlKind: 'ambulance', icon: 'fia_ambulance', blockHint: 'SS' };
  }
  if (/CHICANE|CHICANA/.test(upper)) {
    return { controlKind: 'chicane', icon: 'fia_chicane', blockHint: 'SS' };
  }
  if (/PARQUE\s*FECHADO|PARC\s*FERM/.test(upper)) {
    return { controlKind: 'parc_ferme', icon: 'fia_parc_ferme', blockHint: 'PARK' };
  }
  if (/\bSTOP\b|\bPARE\b/.test(upper)) {
    return { controlKind: 'stop', icon: 'fia_stop', blockHint: 'SS' };
  }
  if (/FLYING|CHEGADA\s*LAN|\bFF\b/.test(upper)) {
    return { controlKind: 'flying_finish', icon: 'fia_flying_finish', blockHint: 'SS' };
  }
  if (/LARGADA\s*SS|\bSS\s*\d+|\bPE\s*\d+|ESPECIAL/.test(upper)) {
    return { controlKind: 'ss_start', icon: 'fia_ss_start', blockHint: 'SS' };
  }
  if (/\bCH\s*\d*[A-Z]?\b|CONTROLE\s*HOR/.test(upper)) {
    return { controlKind: 'ch', icon: 'fia_ch', blockHint: 'DESL' };
  }
  if (/\bFIM\s*ZVC\b/.test(upper)) {
    return { controlKind: 'zvc_end', icon: 'fia_zvc', blockHint: 'ZVC' };
  }
  if (/\bZVC\b|VEL.*CTRL/.test(upper)) {
    return { controlKind: 'zvc_start', icon: 'fia_zvc', blockHint: 'ZVC' };
  }
  if (/PARQUE|SERVICE|APOIO|REAGRUP/.test(upper)) {
    return { controlKind: 'service_park', icon: 'fia_service_park', blockHint: 'PARK' };
  }
  return { controlKind: 'none', icon: 'straight' };
}

/**
 * Importação Universal (.GPX, .KML, .KMZ) no Criador de Planilhas com Fator de Calibração de Odômetro
 */
export async function parseUniversalGeoTrackWithCalibration(
  file: File,
  calibrationFactor: number,
  options?: {
    activeSectionId?: string;
    activeBlockKind?: StageBlockKind;
  }
): Promise<{
  documentName: string;
  track: StageTrackPoint[];
  waypointTulipas: RoadbookTulipa[];
  totalKm: number;
}> {
  const geo = await parseTrackFileToGeoResult(file);
  const rawPts: StageTrackPoint[] = [];

  geo.tracks.forEach((trk) => {
    const trkUpper = (trk.name || '').toUpperCase();
    const inferredKind: StageBlockKind =
      options?.activeBlockKind ||
      (/\bSS\b|\bPE\b|ESPECIAL/.test(trkUpper)
        ? 'SS'
        : /\bZVC\b/.test(trkUpper)
          ? 'ZVC'
          : /NEUTR|REAGR|APOIO|PARK/.test(trkUpper)
            ? 'REAGR'
            : 'DESL');

    if (trk.baseTrace && trk.baseTrace.length > 0) {
      trk.baseTrace.forEach((s) => {
        rawPts.push({
          lat: s.lat,
          lon: s.lon,
          km: 0,
          speedKmh: s.speedKmh || undefined,
          alt: s.altitudeM,
          stageSectionId: options?.activeSectionId,
          stageBlockKind: inferredKind,
        });
      });
    }
  });

  if (rawPts.length === 0 && geo.waypoints.length >= 2) {
    geo.waypoints.forEach((wp) => {
      rawPts.push({
        lat: wp.lat,
        lon: wp.lon,
        km: 0,
        alt: null,
        stageSectionId: options?.activeSectionId,
        stageBlockKind: options?.activeBlockKind || 'DESL',
      });
    });
  }

  const calibratedTrack = recalculateStageTrackDistances(rawPts, calibrationFactor);
  const totalKm = calibratedTrack.length > 0 ? calibratedTrack[calibratedTrack.length - 1].km : 0;

  // Map waypoints onto calibrated track with automatic CAP
  const waypointTulipas: RoadbookTulipa[] = geo.waypoints.map((wp, idx) => {
    let bestIdx = 0;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let i = 0; i < calibratedTrack.length; i += 1) {
      const d = haversineMeters(wp.lat, wp.lon, calibratedTrack[i].lat, calibratedTrack[i].lon);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    const matchedKm =
      calibratedTrack.length > 0 && bestDist <= 300
        ? calibratedTrack[bestIdx].km
        : Number(((totalKm * idx) / Math.max(1, geo.waypoints.length - 1)).toFixed(3));
    const inferred = inferStageControlFromWaypointName(wp.name || '');

    return {
      tulipa: idx + 1,
      type: 'V',
      section: 1,
      totalKm: matchedKm,
      displayKm: matchedKm,
      interKm: 0,
      lat: Number(wp.lat.toFixed(6)),
      lon: Number(wp.lon.toFixed(6)),
      cap: null,
      idealTimeStr: '0:00:00.00',
      idealTimeMs: 0,
      notes: [wp.name, wp.description].filter(Boolean).join(' · ') || `Ponto ${idx + 1}`,
      tulipaIcon: inferred.icon,
      tulipaComposition: { baseSymbol: inferred.icon, stamps: [] },
      stageSectionId: options?.activeSectionId,
      stageBlockKind: inferred.blockHint || options?.activeBlockKind || 'DESL',
      stageControlKind: inferred.controlKind,
      chLabel: inferred.controlKind === 'ch' ? wp.name : undefined,
      routePointIndex: calibratedTrack.length > 0 ? bestIdx : undefined,
      distanceAlongRouteKm: matchedKm,
      altitudeM: calibratedTrack[bestIdx]?.alt ?? null,
    };
  });

  const withCap = enrichTulipasWithRouteCap(waypointTulipas, calibratedTrack, true);

  return {
    documentName: geo.documentName || file.name.replace(/\.[^.]+$/, ''),
    track: calibratedTrack,
    waypointTulipas: withCap,
    totalKm,
  };
}

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Gera .GPX padrão OpenRally com metadados de SS, CH, STOP, ZVC, elevação e CAP
 */
export function buildOpenRallyGpxXml(opts: {
  eventName: string;
  creatorMode: 'regularidade' | 'velocidade';
  tulipas: RoadbookTulipa[];
  track: StageTrackPoint[];
  sections?: StageSectionHeader[];
}): string {
  const sectionMap = new Map<string, StageSectionHeader>();
  (opts.sections || []).forEach((s) => sectionMap.set(s.id, s));

  const wptsXml = opts.tulipas
    .filter((t) => Number.isFinite(t.lat) && Number.isFinite(t.lon) && (t.lat !== 0 || t.lon !== 0))
    .map((t) => {
      const sec = t.stageSectionId ? sectionMap.get(t.stageSectionId) : undefined;
      const ctrl = resolveControlKind(t);
      const typeTag =
        ctrl === 'ch'
          ? 'CH'
          : ctrl === 'ss_start'
            ? 'SS'
            : ctrl === 'flying_finish'
              ? 'FF'
              : ctrl === 'stop'
                ? 'STOP'
                : ctrl === 'zvc_start' || ctrl === 'zvc_end'
                  ? 'ZVC'
                  : ctrl === 'service_park' || ctrl === 'regroup'
                    ? 'PA'
                    : t.isPc
                      ? 'PC'
                      : t.stageBlockKind || t.type || 'WPT';

      const wptName =
        ctrl === 'ch' && t.chLabel
          ? t.chLabel
          : `#${t.tulipa} ${typeTag}`;
      const capStr = t.cap !== null && t.cap !== undefined ? String(Math.round(((t.cap % 360) + 360) % 360)) : '';
      const eleVal = typeof t.altitudeM === 'number' && Number.isFinite(t.altitudeM) ? t.altitudeM.toFixed(1) : '0.0';
      const descParts = [
        `KM ${t.totalKm.toFixed(3)}`,
        capStr ? `CAP ${capStr.padStart(3, '0')}°` : '',
        sec ? `${sec.blockKind}: ${sec.name}` : '',
        t.notes || '',
      ].filter(Boolean);

      return `  <wpt lat="${t.lat.toFixed(6)}" lon="${t.lon.toFixed(6)}">
    <ele>${eleVal}</ele>
    <name>${escapeXml(wptName)}</name>
    <cmt>${escapeXml(t.notes || '')}</cmt>
    <desc>${escapeXml(descParts.join(' | '))}</desc>
    <type>${escapeXml(typeTag)}</type>
    <extensions>
      <openrally:distance>${(t.totalKm * 1000).toFixed(0)}</openrally:distance>
      ${capStr ? `<openrally:cap>${capStr}</openrally:cap>` : ''}
      <openrally:control>${escapeXml(typeTag)}</openrally:control>
      ${sec ? `<openrally:stage>${escapeXml(sec.name)}</openrally:stage>` : ''}
      ${t.maxSpeedZvcKmh ? `<openrally:speed_limit>${t.maxSpeedZvcKmh}</openrally:speed_limit>` : ''}
      ${(t.dangerLevel || 0) > 0 ? `<openrally:danger>${t.dangerLevel}</openrally:danger>` : ''}
    </extensions>
  </wpt>`;
    })
    .join('\n');

  const trkPtsXml = opts.track
    .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon))
    .map((p) => {
      const eleVal = typeof p.alt === 'number' && Number.isFinite(p.alt) ? p.alt.toFixed(1) : '0.0';
      return `      <trkpt lat="${p.lat.toFixed(6)}" lon="${p.lon.toFixed(6)}"><ele>${eleVal}</ele></trkpt>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="GUFO Rally" xmlns="http://www.topografix.com/GPX/1/1" xmlns:openrally="http://www.openrally.org/xmlschemas/GpxExtensions/v1.0.3">
  <metadata>
    <name>${escapeXml(opts.eventName)}</name>
    <desc>${escapeXml(`GUFO Rally · ${opts.creatorMode === 'velocidade' ? 'CBA / FIA Stage Roadbook' : 'TSD Regularidade'}`)}</desc>
    <time>${new Date().toISOString()}</time>
  </metadata>
${wptsXml}
  <trk>
    <name>${escapeXml(opts.eventName)}</name>
    <trkseg>
${trkPtsXml}
    </trkseg>
  </trk>
</gpx>
`;
}

/**
 * Gera .KML enriquecido para Google Earth e cronometragem com blocos coloridos (SS vermelho, DESL azul, REAGR amarelo, ZVC laranja)
 */
export function buildColoredStageKmlXml(opts: {
  eventName: string;
  creatorMode: 'regularidade' | 'velocidade';
  tulipas: RoadbookTulipa[];
  track: StageTrackPoint[];
  sections?: StageSectionHeader[];
}): string {
  const sectionMap = new Map<string, StageSectionHeader>();
  (opts.sections || []).forEach((s) => sectionMap.set(s.id, s));

  // Agrupa trechos contíguos da polilinha por bloco (SS, DESL, REAGR/NEUT/PARK, ZVC)
  const segments: Array<{
    kind: StageBlockKind;
    name: string;
    pts: StageTrackPoint[];
  }> = [];

  for (let i = 0; i < opts.track.length; i += 1) {
    const pt = opts.track[i];
    const kind: StageBlockKind =
      opts.creatorMode === 'velocidade'
        ? pt.stageBlockKind || (pt.stageSectionId ? sectionMap.get(pt.stageSectionId)?.blockKind : undefined) || 'DESL'
        : 'DESL';
    const secName = pt.stageSectionId
      ? sectionMap.get(pt.stageSectionId)?.name || getStageBlockLabel(kind)
      : getStageBlockLabel(kind);

    const lastSeg = segments[segments.length - 1];
    if (!lastSeg || lastSeg.kind !== kind || lastSeg.name !== secName) {
      const overlap = lastSeg && lastSeg.pts.length > 0 ? [lastSeg.pts[lastSeg.pts.length - 1]] : [];
      segments.push({ kind, name: secName, pts: [...overlap, pt] });
    } else {
      lastSeg.pts.push(pt);
    }
  }

  const linePlacemarks = segments
    .filter((seg) => seg.pts.length >= 2)
    .map((seg, idx) => {
      const styleId =
        seg.kind === 'SS'
          ? 'style_ss'
          : seg.kind === 'ZVC'
            ? 'style_zvc'
            : seg.kind === 'NEUT' || seg.kind === 'REAGR' || seg.kind === 'PARK'
              ? 'style_reagr'
              : 'style_desl';
      const coordsStr = seg.pts
        .map((p) => `${p.lon.toFixed(6)},${p.lat.toFixed(6)},${typeof p.alt === 'number' && Number.isFinite(p.alt) ? p.alt.toFixed(1) : '0'}`)
        .join(' ');
      return `    <Placemark>
      <name>${escapeXml(`${idx + 1}. ${seg.name}`)}</name>
      <styleUrl>#${styleId}</styleUrl>
      <LineString>
        <tessellate>1</tessellate>
        <coordinates>${coordsStr}</coordinates>
      </LineString>
    </Placemark>`;
    })
    .join('\n');

  const wptPlacemarks = opts.tulipas
    .filter((t) => Number.isFinite(t.lat) && Number.isFinite(t.lon) && (t.lat !== 0 || t.lon !== 0))
    .map((t) => {
      const ctrl = resolveControlKind(t);
      const sec = t.stageSectionId ? sectionMap.get(t.stageSectionId) : undefined;
      const badge = getStageControlBadgeLabel(ctrl, t.chLabel, t.maxSpeedZvcKmh);
      const title = badge ? `#${t.tulipa} · ${badge}` : `#${t.tulipa} · KM ${t.totalKm.toFixed(3)}`;
      const capStr = formatCapDeg(t.cap);
      const eleVal = typeof t.altitudeM === 'number' && Number.isFinite(t.altitudeM) ? t.altitudeM.toFixed(1) : '0';
      return `    <Placemark>
      <name>${escapeXml(title)}</name>
      <description>${escapeXml(`${t.notes || ''} (${capStr})`)}</description>
      <ExtendedData>
        <Data name="km_total"><value>${t.totalKm.toFixed(3)}</value></Data>
        <Data name="km_parcial"><value>${(t.interKm || 0).toFixed(3)}</value></Data>
        <Data name="cap"><value>${capStr}</value></Data>
        <Data name="control"><value>${escapeXml(badge || 'REF')}</value></Data>
        <Data name="stage"><value>${escapeXml(sec?.name || '')}</value></Data>
      </ExtendedData>
      <Point>
        <coordinates>${t.lon.toFixed(6)},${t.lat.toFixed(6)},${eleVal}</coordinates>
      </Point>
    </Placemark>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${escapeXml(opts.eventName)}</name>
    <Style id="style_ss"><LineStyle><color>ff2626dc</color><width>5</width></LineStyle></Style>
    <Style id="style_desl"><LineStyle><color>ffeb6325</color><width>4</width></LineStyle></Style>
    <Style id="style_reagr"><LineStyle><color>ff08b3ea</color><width>4</width></LineStyle></Style>
    <Style id="style_zvc"><LineStyle><color>ff1673f9</color><width>5</width></LineStyle></Style>
    <Folder>
      <name>Trechos da Rota</name>
${linePlacemarks}
    </Folder>
    <Folder>
      <name>Referências &amp; Controles</name>
${wptPlacemarks}
    </Folder>
  </Document>
</kml>
`;
}

/**
 * Modelo padrão de seção de velocidade, para ACRESCENTAR ao final dos blocos
 * existentes (nunca apaga nem substitui o que o criador já montou):
 * Parque de Apoio -> Deslocamento -> SS/PE -> Reagrupamento/Apoio -> Parque Fechado.
 */
export function createStandardStageSectionTemplate(
  existingSections: StageSectionHeader[] = [],
  idSeed: string | number = Date.now()
): StageSectionHeader[] {
  const last = existingSections[existingSections.length - 1];
  const dayLabel = last?.dayLabel || 'Dia 1';
  const sectionLabel = last?.sectionLabel || 'Seção 1';
  const countKind = (kind: StageBlockKind) =>
    existingSections.filter((section) => section.blockKind === kind).length;
  const deslNumber = countKind('DESL') + 1;
  const ssNumber = countKind('SS') + 1;
  const base = {
    dayLabel,
    sectionLabel,
    firstCarIdealTime: '08:00',
  };
  return [
    {
      ...base,
      id: `sec_park_${idSeed}_apoio`,
      blockKind: 'PARK',
      name: 'Parque de Apoio',
      idealDurationStr: '00:20',
      timeAllowedStr: '00:20',
    },
    {
      ...base,
      id: `sec_desl_${idSeed}_${deslNumber}`,
      blockKind: 'DESL',
      name: `Deslocamento ${deslNumber}`,
      idealDurationStr: '00:25',
      timeAllowedStr: '00:35',
      chCode: `CH ${deslNumber}`,
    },
    {
      ...base,
      id: `sec_ss_${idSeed}_${ssNumber}`,
      blockKind: 'SS',
      name: `SS ${ssNumber} / PE ${ssNumber}`,
      idealDurationStr: '00:15',
      timeAllowedStr: '00:25',
    },
    {
      ...base,
      id: `sec_reagr_${idSeed}_${countKind('REAGR') + 1}`,
      blockKind: 'REAGR',
      name: 'Reagrupamento / Apoio',
      idealDurationStr: '00:20',
      timeAllowedStr: '00:20',
    },
    {
      ...base,
      id: `sec_park_${idSeed}_fechado`,
      blockKind: 'PARK',
      name: 'Parque Fechado',
      idealDurationStr: '00:10',
      timeAllowedStr: '00:10',
    },
  ];
}

function nextDuplicatedSectionName(name: string, existingNames: string[]): string {
  const trimmed = name.trim() || 'SS';
  const trailing = trimmed.match(/^(.*?)(\d+)\s*$/);
  let candidate = trailing
    ? `${trailing[1].trimEnd()} ${Number(trailing[2]) + 1}`
    : `${trimmed} 2`;
  let guard = 2;
  while (existingNames.includes(candidate)) {
    guard += 1;
    candidate = trailing
      ? `${trailing[1].trimEnd()} ${Number(trailing[2]) + guard - 1}`
      : `${trimmed} ${guard}`;
  }
  return candidate;
}

export interface DuplicateStageSectionResult {
  sections: StageSectionHeader[];
  tulipas: RoadbookTulipa[];
  track: StageTrackPoint[];
  newSectionId: string | null;
  shiftKm: number;
}

/**
 * Duplica um bloco/SS logo depois do original: copia cabeçalho, referências e
 * pontos de track da seção, deslocando em km tudo o que vem depois.
 * Índices de rota da cópia são remapeados para os pontos copiados; quando não
 * há correspondência segura, o índice é limpo para não apontar para ponto errado.
 */
export function duplicateStageSection(input: {
  sections: StageSectionHeader[];
  tulipas: RoadbookTulipa[];
  track: StageTrackPoint[];
  sectionId: string;
  idSeed?: string | number;
}): DuplicateStageSectionResult {
  const { sections, tulipas, track, sectionId } = input;
  const sectionIndex = sections.findIndex((section) => section.id === sectionId);
  if (sectionIndex < 0) {
    return { sections, tulipas, track, newSectionId: null, shiftKm: 0 };
  }
  const original = sections[sectionIndex];
  const sectionRows = tulipas
    .filter((row) => row.stageSectionId === sectionId)
    .sort((a, b) => a.totalKm - b.totalKm);
  const sectionTrackIndexes = track
    .map((pt, idx) => (pt.stageSectionId === sectionId ? idx : -1))
    .filter((idx) => idx >= 0);
  const sectionTrack = sectionTrackIndexes.map((idx) => track[idx]);

  const kmCandidates: number[] = [];
  if (sectionRows.length > 0) {
    kmCandidates.push(sectionRows[0].totalKm, sectionRows[sectionRows.length - 1].totalKm);
  }
  if (sectionTrack.length > 0) {
    kmCandidates.push(sectionTrack[0].km, sectionTrack[sectionTrack.length - 1].km);
  }
  const startKm = kmCandidates.length > 0 ? Math.min(...kmCandidates) : 0;
  const endKm = kmCandidates.length > 0 ? Math.max(...kmCandidates) : startKm;
  const shiftKm = Number(Math.max(0, endKm - startKm).toFixed(3));

  const newSectionId = `sec_dup_${input.idSeed ?? Date.now()}_${sectionId}`;
  const copiedSection: StageSectionHeader = {
    ...original,
    id: newSectionId,
    name: nextDuplicatedSectionName(
      original.name,
      sections.map((section) => section.name)
    ),
  };
  const nextSections = [
    ...sections.slice(0, sectionIndex + 1),
    copiedSection,
    ...sections.slice(sectionIndex + 1),
  ];

  // Track: copia os pontos da seção logo após o último ponto dela.
  const insertTrackIndex =
    sectionTrackIndexes.length > 0
      ? sectionTrackIndexes[sectionTrackIndexes.length - 1] + 1
      : track.findIndex((pt) => pt.km > endKm);
  const effectiveInsertTrackIndex = insertTrackIndex < 0 ? track.length : insertTrackIndex;
  const copiedTrack: StageTrackPoint[] = sectionTrack.map((pt) => ({
    ...pt,
    km: Number((pt.km + shiftKm).toFixed(3)),
    stageSectionId: newSectionId,
  }));
  const firstSectionTrackIndex = sectionTrackIndexes[0] ?? -1;
  const nextTrack: StageTrackPoint[] = [
    ...track.slice(0, effectiveInsertTrackIndex),
    ...copiedTrack,
    ...track.slice(effectiveInsertTrackIndex).map((pt) => ({
      ...pt,
      km: Number((pt.km + shiftKm).toFixed(3)),
    })),
  ];

  const sortedTulipas = [...tulipas].sort((a, b) => a.totalKm - b.totalKm);
  const copiedRows: RoadbookTulipa[] = sectionRows.map((row) => {
    let routePointIndex: number | undefined;
    if (
      typeof row.routePointIndex === 'number' &&
      firstSectionTrackIndex >= 0 &&
      sectionTrackIndexes.includes(row.routePointIndex)
    ) {
      routePointIndex =
        effectiveInsertTrackIndex + (row.routePointIndex - firstSectionTrackIndex);
    }
    return {
      ...row,
      totalKm: Number((row.totalKm + shiftKm).toFixed(3)),
      displayKm:
        typeof row.displayKm === 'number'
          ? Number((row.displayKm + shiftKm).toFixed(3))
          : row.displayKm,
      distanceAlongRouteKm:
        typeof row.distanceAlongRouteKm === 'number'
          ? Number((row.distanceAlongRouteKm + shiftKm).toFixed(3))
          : row.distanceAlongRouteKm,
      stageSectionId: newSectionId,
      routePointIndex,
      verifiedDeltaM: undefined,
      verifiedAtIso: undefined,
    };
  });

  const nextTulipas: RoadbookTulipa[] = [];
  let copyInserted = false;
  sortedTulipas.forEach((row) => {
    const isAfterSection =
      row.stageSectionId !== sectionId && row.totalKm > endKm;
    if (!copyInserted && isAfterSection) {
      nextTulipas.push(...copiedRows);
      copyInserted = true;
    }
    nextTulipas.push({
      ...row,
      totalKm: isAfterSection ? Number((row.totalKm + shiftKm).toFixed(3)) : row.totalKm,
      displayKm:
        isAfterSection && typeof row.displayKm === 'number'
          ? Number((row.displayKm + shiftKm).toFixed(3))
          : row.displayKm,
      distanceAlongRouteKm:
        isAfterSection && typeof row.distanceAlongRouteKm === 'number'
          ? Number((row.distanceAlongRouteKm + shiftKm).toFixed(3))
          : row.distanceAlongRouteKm,
      routePointIndex:
        typeof row.routePointIndex === 'number' &&
        row.routePointIndex >= effectiveInsertTrackIndex
          ? row.routePointIndex + copiedTrack.length
          : row.routePointIndex,
    });
  });
  if (!copyInserted) nextTulipas.push(...copiedRows);

  const recalculated = recalculateStageRoadbook(nextTulipas, nextSections, nextTrack);
  return {
    sections: recalculated.sections,
    tulipas: recalculated.tulipas,
    track: nextTrack,
    newSectionId,
    shiftKm,
  };
}
