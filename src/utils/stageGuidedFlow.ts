import type {
  RoadbookTulipa,
  StageBlockKind,
  StageControlKind,
  StageSectionHeader,
  TulipaIconKind,
} from '../types/rally';
import { computeLocalBearingDeg, haversineMeters } from './rallyEngine';
import type { StageTrackPoint } from './stageRoadbook';

/**
 * Fluxo guiado do criador de velocidade (lógica do Márlon, 2026-12-18):
 * Parque de Apoio → Largada SS1 (deslocamento) → Chegada SS1 (especial,
 * só o risco azul; tulipas só no 🪄 Criar Referências) → Largada SS2 → …
 * → Voltar ao Parque de Apoio (deslocamento final).
 * Os blocos DESL/SS nascem automaticamente da sequência de controles.
 */
export type GuidedStepKind = 'service_park' | 'ss_start' | 'flying_finish' | 'return_park' | 'park_stop';

export interface GuidedNextStep {
  kind: GuidedStepKind;
  /** Número da especial envolvida (1-based). */
  ssNumber: number;
  /** Tipo do bloco do trecho que será criado ao colocar este ponto. */
  legBlockKind: StageBlockKind;
  title: string;
  hint: string;
  /** Pode fechar o roteiro voltando ao parque (após uma chegada). */
  canReturnToPark: boolean;
  /** Roteiro já fechado no parque de apoio. */
  finished: boolean;
}

const FLOW_CONTROLS: StageControlKind[] = [
  'service_park',
  'regroup',
  'ss_start',
  'flying_finish',
  'stop',
  'parc_ferme',
];

export function guidedFlowControls(tulipas: RoadbookTulipa[]): RoadbookTulipa[] {
  return [...tulipas]
    .sort((a, b) => a.totalKm - b.totalKm)
    .filter((t) => t.stageControlKind && FLOW_CONTROLS.includes(t.stageControlKind));
}

export function deriveGuidedNextStep(tulipas: RoadbookTulipa[]): GuidedNextStep {
  const controls = guidedFlowControls(tulipas);
  const starts = controls.filter((t) => t.stageControlKind === 'ss_start').length;
  const finishes = controls.filter((t) => t.stageControlKind === 'flying_finish').length;
  const last = controls[controls.length - 1];
  const lastKind = last?.stageControlKind;

  if (!last || (starts === 0 && finishes === 0 && lastKind !== 'service_park' && lastKind !== 'regroup')) {
    if (!last) {
      return {
        kind: 'service_park',
        ssNumber: 1,
        legBlockKind: 'DESL',
        title: 'Toque onde fica o Parque de Apoio',
        hint: 'É o ponto de partida do roteiro.',
        canReturnToPark: false,
        finished: false,
      };
    }
  }

  // Parque no meio das voltas NÃO fecha o roteiro; só o retorno final
  // (marcado "(CHEGADA)") ou parque fechado encerram.
  if (
    lastKind === 'parc_ferme' ||
    (lastKind === 'service_park' && finishes > 0 && starts === finishes && /CHEGADA/i.test(last?.notes || ''))
  ) {
    return {
      kind: 'return_park',
      ssNumber: finishes,
      legBlockKind: 'DESL',
      title: 'Roteiro fechado no Parque de Apoio ✓',
      hint: 'Confira os blocos, tempos e documentos. Dá pra continuar editando manualmente.',
      canReturnToPark: false,
      finished: true,
    };
  }

  if (starts > finishes) {
    return {
      kind: 'flying_finish',
      ssNumber: starts,
      legBlockKind: 'SS',
      title: `Toque onde fica a Chegada da SS${starts}`,
      hint: `O trecho Largada→Chegada vira a especial SS${starts}: só o risco azul. Tulipas depois, no 🪄 Criar Referências.`,
      canReturnToPark: false,
      finished: false,
    };
  }

  const nextSs = finishes + 1;
  return {
    kind: 'ss_start',
    ssNumber: nextSs,
    legBlockKind: 'DESL',
    title: `Toque onde fica a Largada da SS${nextSs}`,
    hint:
      finishes === 0
        ? 'O trecho Parque de Apoio→Largada vira deslocamento, traçado por estradas.'
        : `O trecho Chegada SS${finishes}→Largada SS${nextSs} vira deslocamento. Nova especial, nova pista.`,
    canReturnToPark: finishes > 0 && (lastKind === 'flying_finish' || lastKind === 'stop'),
    finished: false,
  };
}

export function guidedSectionName(kind: StageBlockKind, tulipas: RoadbookTulipa[], sections: StageSectionHeader[]): string {
  if (kind === 'SS') {
    const n = tulipas.filter((t) => t.stageControlKind === 'ss_start').length + 1;
    return `SS${n}`;
  }
  const n = sections.filter((s) => s.blockKind === 'DESL').length + 1;
  return `Deslocamento ${n}`;
}

export function createGuidedSection(
  kind: StageBlockKind,
  name: string,
  idSeed: string,
  chNumber: number
): StageSectionHeader {
  return {
    id: `sec_guided_${idSeed}`,
    blockKind: kind,
    name,
    dayLabel: 'Dia 1',
    sectionLabel: 'Seção 1',
    firstCarIdealTime: '08:00',
    idealDurationStr: kind === 'SS' ? '00:30' : '00:25',
    timeAllowedStr: kind === 'SS' ? '00:30' : '00:35',
    chCode: kind === 'DESL' ? `CH ${chNumber}` : undefined,
  };
}

/**
 * Referências de reserva por curvas significativas da própria rota.
 * Usado quando o OSM/Overpass não devolve cruzamentos (ex.: especial rural
 * sem cobertura) — sem isso o "Criar Referências" gerava zero tulipas no
 * meio do trecho e parecia quebrado.
 */
export function buildBendReferences(
  track: StageTrackPoint[],
  opts: { minTurnDeg?: number; minSpacingM?: number; kmOffset?: number; indexOffset?: number } = {}
): Array<{ lat: number; lon: number; totalKm: number; routePointIndex: number; icon: TulipaIconKind; notes: string; cap: number }> {
  const minTurn = opts.minTurnDeg ?? 35;
  const minSpacing = opts.minSpacingM ?? 250;
  const kmOffset = opts.kmOffset ?? 0;
  const indexOffset = opts.indexOffset ?? 0;
  const out: ReturnType<typeof buildBendReferences> = [];
  if (track.length < 3) return out;
  const totalKm = track[track.length - 1].km;
  let lastKm = -Infinity;
  for (let i = 1; i < track.length - 1; i += 1) {
    const km = track[i].km;
    if (km - track[0].km < 0.15 || totalKm - km < 0.15) continue;
    if ((km - lastKm) * 1000 < minSpacing) continue;
    // Rumos medidos a ~60 m antes/depois para ignorar ruído de vértice.
    let back = i;
    while (back > 0 && (km - track[back].km) * 1000 < 60) back -= 1;
    let fwd = i;
    while (fwd < track.length - 1 && (track[fwd].km - km) * 1000 < 60) fwd += 1;
    if (haversineMeters(track[back].lat, track[back].lon, track[i].lat, track[i].lon) < 15) continue;
    if (haversineMeters(track[i].lat, track[i].lon, track[fwd].lat, track[fwd].lon) < 15) continue;
    const inB = computeLocalBearingDeg(track[back], track[i]);
    const outB = computeLocalBearingDeg(track[i], track[fwd]);
    let turn = ((outB - inB + 540) % 360) - 180;
    if (Math.abs(turn) < minTurn) continue;
    const right = turn > 0;
    const abs = Math.round(Math.abs(turn));
    const icon: TulipaIconKind =
      abs >= 110 ? (right ? 'sharp_right' : 'sharp_left') : abs >= 60 ? (right ? 'right' : 'left') : right ? 'slight_right' : 'slight_left';
    out.push({
      lat: track[i].lat,
      lon: track[i].lon,
      totalKm: Number((kmOffset + km).toFixed(3)),
      routePointIndex: indexOffset + i,
      icon,
      notes: `${right ? 'Direita' : 'Esquerda'} ${abs}°`,
      cap: Math.round(outB) % 360,
    });
    lastKm = km;
  }
  return out;
}
