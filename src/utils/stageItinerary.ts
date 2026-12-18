import type {
  RallyEvent,
  RoadbookTulipa,
  StageBlockKind,
  StageControlKind,
  StageSectionHeader,
} from '../types/rally';

export interface StageItineraryTrackPoint {
  lat: number;
  lon: number;
  km: number;
  stageSectionId?: string;
  stageBlockKind?: StageBlockKind;
}

export interface StageItineraryRow {
  sectionId: string;
  blockKind: StageBlockKind;
  dayLabel: string;
  sectionLabel: string;
  /** TC / local exibido no itinerário (código do CH quando houver). */
  tcLabel: string;
  name: string;
  /** km de prova especial (PE/SS) dentro do trecho. */
  peKm: number;
  /** km de enlace/deslocamento dentro do trecho. */
  liaisonKm: number;
  /** km total do trecho (PE + enlace). */
  totalKm: number;
  timeAllowedMin: number | null;
  averageKmh: number | null;
  firstCarTime: string | null;
  firstCarMinutes: number | null;
}

export interface StageItineraryIssue {
  id: string;
  severity: 'error' | 'warning';
  sectionId?: string;
  message: string;
}

export interface StageItinerary {
  rows: StageItineraryRow[];
  totals: {
    peKm: number;
    liaisonKm: number;
    totalKm: number;
    pePercent: number;
    liaisonPercent: number;
  };
  issues: StageItineraryIssue[];
  maxLatenessMin?: number;
  fuelRangeKm?: number;
  waypointCount: number;
}

const round3 = (value: number) => Number(value.toFixed(3));
const round2 = (value: number) => Number(value.toFixed(2));

/**
 * Aceita "00:35" (35 min), "01:30" (90 min), "1:30:00", "35" e "35min".
 * Retorna minutos ou null quando não dá para interpretar.
 */
export function parseDurationToMinutes(raw: string | number | null | undefined): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) && raw > 0 ? raw : null;
  if (!raw) return null;
  const text = String(raw).trim().toLowerCase().replace(',', '.');
  if (!text) return null;
  const plain = text.match(/^(\d+(?:\.\d+)?)\s*(min|m)?$/);
  if (plain && !text.includes(':')) {
    const value = Number(plain[1]);
    return Number.isFinite(value) && value > 0 ? value : null;
  }
  const parts = text.split(':').map((part) => Number(part));
  if (parts.some((part) => !Number.isFinite(part) || part < 0)) return null;
  let minutes: number;
  if (parts.length === 2) minutes = parts[0] * 60 + parts[1];
  else if (parts.length === 3) minutes = parts[0] * 60 + parts[1] + parts[2] / 60;
  else return null;
  return minutes > 0 ? minutes : null;
}

export function formatDurationMinutes(minutes: number | null | undefined): string {
  if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes < 0) return '--:--';
  const totalSeconds = Math.round(minutes * 60);
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  const base = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  return s > 0 ? `${base}:${String(s).padStart(2, '0')}` : base;
}

/** "08:00", "8:00", "08:00:30" -> minutos desde 00:00. */
export function parseClockToMinutes(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const match = String(raw).trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  const s = Number(match[3] || 0);
  if (h > 47 || m > 59 || s > 59) return null;
  return h * 60 + m + s / 60;
}

export function formatClockMinutes(minutes: number | null | undefined): string | null {
  if (typeof minutes !== 'number' || !Number.isFinite(minutes)) return null;
  const normalized = ((Math.round(minutes) % (24 * 60)) + 24 * 60) % (24 * 60);
  const h = Math.floor(normalized / 60);
  const m = normalized % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function computeAverageKmh(
  distanceKm: number | null | undefined,
  timeAllowedMin: number | null | undefined
): number | null {
  if (
    typeof distanceKm !== 'number' ||
    typeof timeAllowedMin !== 'number' ||
    !Number.isFinite(distanceKm) ||
    !Number.isFinite(timeAllowedMin) ||
    distanceKm <= 0 ||
    timeAllowedMin <= 0
  ) {
    return null;
  }
  return round2(distanceKm / (timeAllowedMin / 60));
}

function resolveControl(row: RoadbookTulipa): StageControlKind {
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

/** Distância total do bloco (trecho), incluindo enlace dentro do bloco SS. */
export function getStageSectionTotalKm(
  section: StageSectionHeader,
  tulipas: RoadbookTulipa[],
  track: StageItineraryTrackPoint[] = []
): number {
  const rows = tulipas
    .filter((row) => row.stageSectionId === section.id)
    .sort((a, b) => a.totalKm - b.totalKm);
  const trackPts = track
    .filter((pt) => pt.stageSectionId === section.id)
    .sort((a, b) => a.km - b.km);

  const candidates: number[] = [];
  if (trackPts.length >= 2) {
    candidates.push(Math.max(0, trackPts[trackPts.length - 1].km - trackPts[0].km));
  }
  if (rows.length >= 2) {
    candidates.push(Math.max(0, rows[rows.length - 1].totalKm - rows[0].totalKm));
  }
  if (rows.length === 1 && rows[0].interKm > 0) candidates.push(rows[0].interKm);

  const span = candidates.length > 0 ? Math.max(...candidates) : 0;
  if (span > 0) return round3(span);
  // Sem referências/track: usa a distância gravada no cabeçalho, se houver.
  return typeof section.stageDistanceKm === 'number' && section.stageDistanceKm > 0
    ? round3(section.stageDistanceKm)
    : 0;
}

/** km de PE dentro do bloco: largada SS -> chegada lançada (ou fim do bloco). */
export function getStageSectionPeKm(
  section: StageSectionHeader,
  tulipas: RoadbookTulipa[],
  totalKm: number
): number {
  if (section.blockKind !== 'SS') return 0;
  const rows = tulipas
    .filter((row) => row.stageSectionId === section.id)
    .sort((a, b) => a.totalKm - b.totalKm);
  const start = rows.find((row) => resolveControl(row) === 'ss_start');
  const finish = [...rows].reverse().find((row) => resolveControl(row) === 'flying_finish');
  if (start && finish && finish.totalKm >= start.totalKm) {
    return round3(Math.min(totalKm || finish.totalKm - start.totalKm, finish.totalKm - start.totalKm));
  }
  if (start && rows.length > 0) {
    return round3(Math.max(0, rows[rows.length - 1].totalKm - start.totalKm));
  }
  // Bloco SS sem largada marcada: a distância gravada é a da especial.
  if (typeof section.stageDistanceKm === 'number' && section.stageDistanceKm > 0) {
    return round3(Math.min(totalKm || section.stageDistanceKm, section.stageDistanceKm));
  }
  return round3(totalKm);
}

export function buildStageItinerary(input: {
  sections?: StageSectionHeader[];
  tulipas?: RoadbookTulipa[];
  track?: StageItineraryTrackPoint[];
  maxLatenessMin?: number;
  fuelRangeKm?: number;
}): StageItinerary {
  const sections = input.sections || [];
  const tulipas = input.tulipas || [];
  const track = input.track || [];
  const issues: StageItineraryIssue[] = [];
  const rows: StageItineraryRow[] = [];

  let chainedFirstCarMin: number | null = null;

  sections.forEach((section) => {
    const totalKm = getStageSectionTotalKm(section, tulipas, track);
    const peKm = getStageSectionPeKm(section, tulipas, totalKm);
    const liaisonKm = round3(Math.max(0, totalKm - peKm));
    const timeAllowedMin =
      parseDurationToMinutes(section.timeAllowedStr) ??
      parseDurationToMinutes(section.idealDurationStr);
    const averageKmh = computeAverageKmh(totalKm, timeAllowedMin);

    if (chainedFirstCarMin === null) {
      chainedFirstCarMin = parseClockToMinutes(section.firstCarIdealTime);
    }
    const firstCarMinutes = chainedFirstCarMin;
    if (chainedFirstCarMin !== null && timeAllowedMin !== null) {
      chainedFirstCarMin += timeAllowedMin;
    } else if (chainedFirstCarMin !== null && timeAllowedMin === null && totalKm > 0) {
      // Sem tempo do trecho não dá para encadear os próximos horários com segurança.
      chainedFirstCarMin = null;
    }

    const chRow = tulipas.find(
      (row) => row.stageSectionId === section.id && resolveControl(row) === 'ch'
    );
    rows.push({
      sectionId: section.id,
      blockKind: section.blockKind,
      dayLabel: section.dayLabel || 'Dia 1',
      sectionLabel: section.sectionLabel || 'Seção 1',
      tcLabel: section.chCode?.trim() || chRow?.chLabel?.trim() || section.blockKind,
      name: section.name,
      peKm,
      liaisonKm,
      totalKm,
      timeAllowedMin,
      averageKmh,
      firstCarTime: formatClockMinutes(firstCarMinutes),
      firstCarMinutes,
    });

    if (totalKm > 0 && timeAllowedMin === null) {
      issues.push({
        id: `itin_no_time_${section.id}`,
        severity: 'warning',
        sectionId: section.id,
        message: `Trecho "${section.name}" com ${totalKm.toFixed(2)} km sem tempo permitido: média e horário do 1º carro não calculados.`,
      });
    }
    if (averageKmh !== null) {
      const isStage = section.blockKind === 'SS';
      const errorLimit = isStage ? 200 : 130;
      const warningLimit = isStage ? 140 : 80;
      if (averageKmh > errorLimit) {
        issues.push({
          id: `itin_avg_error_${section.id}`,
          severity: 'error',
          sectionId: section.id,
          message: `Média impossível no trecho "${section.name}": ${averageKmh.toFixed(2)} km/h. Confira distância e tempo permitido.`,
        });
      } else if (averageKmh > warningLimit) {
        issues.push({
          id: `itin_avg_warn_${section.id}`,
          severity: 'warning',
          sectionId: section.id,
          message: `Média alta no trecho "${section.name}": ${averageKmh.toFixed(2)} km/h. Confira distância e tempo permitido.`,
        });
      }
    }
  });

  const peKm = round3(rows.reduce((acc, row) => acc + row.peKm, 0));
  const liaisonKm = round3(rows.reduce((acc, row) => acc + row.liaisonKm, 0));
  const totalKm = round3(rows.reduce((acc, row) => acc + row.totalKm, 0));

  if (
    typeof input.fuelRangeKm === 'number' &&
    input.fuelRangeKm > 0 &&
    totalKm > input.fuelRangeKm &&
    !sections.some((section) => section.blockKind === 'PARK' || section.blockKind === 'REAGR')
  ) {
    issues.push({
      id: 'itin_fuel_range',
      severity: 'warning',
      message: `Percurso total de ${totalKm.toFixed(2)} km acima da autonomia informada (${input.fuelRangeKm} km) sem bloco de apoio/reagrupamento.`,
    });
  }

  return {
    rows,
    totals: {
      peKm,
      liaisonKm,
      totalKm,
      pePercent: totalKm > 0 ? round2((peKm / totalKm) * 100) : 0,
      liaisonPercent: totalKm > 0 ? round2((liaisonKm / totalKm) * 100) : 0,
    },
    issues,
    maxLatenessMin: input.maxLatenessMin,
    fuelRangeKm: input.fuelRangeKm,
    waypointCount: tulipas.length,
  };
}

export function buildStageItineraryFromEvent(event: RallyEvent): StageItinerary {
  return buildStageItinerary({
    sections: event.stageSections || [],
    tulipas: event.stageRoadbook?.tulipas || [],
    track: (event.stageTrack || []) as StageItineraryTrackPoint[],
    maxLatenessMin: event.stageMaxLatenessMin,
    fuelRangeKm: event.stageFuelRangeKm,
  });
}
