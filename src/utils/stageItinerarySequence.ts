import type {
  RoadbookTulipa,
  StageItineraryItem,
  StageSectionHeader,
} from '../types/rally';
import { haversineMeters } from './rallyEngine';
import { parseDurationToMinutes } from './stageItinerary';
import type { StageTrackPoint } from './stageRoadbook';

export const ITINERARY_ITEM_LABELS: Record<StageItineraryItem['kind'], string> = {
  ss: 'Especial',
  park: 'Parque de Apoio',
  fuel: 'Reabastecimento',
  regroup: 'Reagrupamento',
  parc_ferme: 'Parque Fechado',
};

export interface SequenceRow {
  item: StageItineraryItem;
  /** Deslocamento até este item (km), calculado entre o fim do anterior e o início deste. */
  liaisonKm: number;
  liaisonMin: number;
  /** Km de especial do item (0 fora de SS). */
  peKm: number;
  totalKm: number;
  timeAllowedMin: number | null;
}

const LIAISON_AVG_KMH = 50;

function ssCoords(sectionId: string | undefined, tulipas: RoadbookTulipa[]) {
  const rows = tulipas.filter((t) => t.stageSectionId === sectionId);
  const finish =
    rows.find((t) => t.stageControlKind === 'flying_finish') || rows[rows.length - 1];
  // A largada pertence ao bloco de deslocamento anterior; é o ss_start
  // imediatamente antes da chegada desta especial.
  const start =
    rows.find((t) => t.stageControlKind === 'ss_start') ||
    [...tulipas]
      .filter((t) => t.stageControlKind === 'ss_start' && finish && t.totalKm <= finish.totalKm)
      .sort((a, b) => b.totalKm - a.totalKm)[0] ||
    rows[0];
  return { start, finish, rows };
}

export function computeSequenceRows(
  sequence: StageItineraryItem[],
  sections: StageSectionHeader[],
  tulipas: RoadbookTulipa[],
  parkCoord?: { lat: number; lon: number } | null
): { rows: SequenceRow[]; peKm: number; liaisonKm: number; totalKm: number } {
  const secById = new Map(sections.map((s) => [s.id, s]));
  const rows: SequenceRow[] = [];
  let prevEnd: { lat: number; lon: number } | null = parkCoord || null;
  let peTotal = 0;
  let liaisonTotal = 0;

  for (const item of sequence) {
    let peKm = 0;
    let startCoord: { lat: number; lon: number } | null = parkCoord || null;
    let endCoord: { lat: number; lon: number } | null = parkCoord || null;
    let timeAllowedMin: number | null = null;

    if (item.kind === 'ss') {
      const sec = item.sectionId ? secById.get(item.sectionId) : undefined;
      const { start, finish } = ssCoords(item.sectionId, tulipas);
      if (start && finish) {
        peKm = Math.max(0, finish.totalKm - start.totalKm);
        startCoord = { lat: start.lat, lon: start.lon };
        endCoord = { lat: finish.lat, lon: finish.lon };
      } else if (sec?.stageDistanceKm) {
        peKm = sec.stageDistanceKm;
      }
      timeAllowedMin = sec
        ? parseDurationToMinutes(sec.timeAllowedStr) ?? parseDurationToMinutes(sec.idealDurationStr)
        : null;
    }

    const liaisonKm =
      prevEnd && startCoord
        ? Number(((haversineMeters(prevEnd.lat, prevEnd.lon, startCoord.lat, startCoord.lon) / 1000)).toFixed(3))
        : 0;
    const liaisonMin = Math.round((liaisonKm / LIAISON_AVG_KMH) * 60);
    rows.push({
      item,
      liaisonKm,
      liaisonMin,
      peKm: Number(peKm.toFixed(3)),
      totalKm: Number((liaisonKm + peKm).toFixed(3)),
      timeAllowedMin,
    });
    peTotal += peKm;
    liaisonTotal += liaisonKm;
    if (endCoord) prevEnd = endCoord;
  }

  return {
    rows,
    peKm: Number(peTotal.toFixed(3)),
    liaisonKm: Number(liaisonTotal.toFixed(3)),
    totalKm: Number((peTotal + liaisonTotal).toFixed(3)),
  };
}

/**
 * Converte a sequência em blocos/tulipas/track sintéticos para reaproveitar
 * a folha de itinerário/PDF existente (buildStageItinerary + export PDF),
 * com deslocamentos automáticos entre itens e nomes das especiais.
 */
export function sequenceToItineraryBlocks(
  sequence: StageItineraryItem[],
  sections: StageSectionHeader[],
  tulipas: RoadbookTulipa[],
  parkCoord?: { lat: number; lon: number } | null
): { sections: StageSectionHeader[]; tulipas: RoadbookTulipa[]; track: StageTrackPoint[] } {
  const { rows } = computeSequenceRows(sequence, sections, tulipas, parkCoord);
  const outSections: StageSectionHeader[] = [];
  const outTulipas: RoadbookTulipa[] = [];
  const outTrack: StageTrackPoint[] = [];
  let km = 0;
  let ch = 0;
  const base = parkCoord || { lat: -27.67286, lon: -52.3512 };

  const pushPoint = (secId: string, kind: StageTrackPoint['stageBlockKind'], atKm: number) => {
    outTrack.push({ lat: base.lat, lon: base.lon, km: Number(atKm.toFixed(3)), stageSectionId: secId, stageBlockKind: kind });
  };
  const mkRow = (partial: Partial<RoadbookTulipa>): RoadbookTulipa =>
    ({
      tulipa: outTulipas.length + 1,
      type: 'V',
      section: 1,
      totalKm: km,
      interKm: 0,
      lat: base.lat,
      lon: base.lon,
      cap: null,
      idealTimeStr: '0:00:00.00',
      idealTimeMs: 0,
      ...partial,
    }) as RoadbookTulipa;

  rows.forEach((row, i) => {
    if (row.liaisonKm > 0 || i === 0) {
      ch += 1;
      const sec: StageSectionHeader = {
        id: `seq_desl_${i}`,
        blockKind: 'DESL',
        name: `Deslocamento → ${row.item.name}`,
        dayLabel: 'Dia 1',
        sectionLabel: 'Seção 1',
        firstCarIdealTime: i === 0 ? '08:00' : '',
        idealDurationStr: '',
        timeAllowedStr: row.liaisonMin > 0 ? `00:${String(row.liaisonMin).padStart(2, '0')}` : '',
        chCode: `CH ${ch}`,
      };
      outSections.push(sec);
      pushPoint(sec.id, 'DESL', km);
      outTulipas.push(mkRow({ stageSectionId: sec.id, stageBlockKind: 'DESL', stageControlKind: 'ch', chLabel: `CH ${ch}`, notes: `CH ${ch}` }));
      km += row.liaisonKm;
      pushPoint(sec.id, 'DESL', km);
    }
    const kind = row.item.kind;
    const sec: StageSectionHeader = {
      id: `seq_item_${i}`,
      blockKind: kind === 'ss' ? 'SS' : kind === 'regroup' ? 'REAGR' : 'PARK',
      name: row.item.name,
      dayLabel: 'Dia 1',
      sectionLabel: 'Seção 1',
      firstCarIdealTime: '',
      idealDurationStr: '',
      timeAllowedStr:
        row.timeAllowedMin != null
          ? `${String(Math.floor(row.timeAllowedMin / 60)).padStart(2, '0')}:${String(row.timeAllowedMin % 60).padStart(2, '0')}`
          : '',
      stageDistanceKm: row.peKm,
    };
    outSections.push(sec);
    pushPoint(sec.id, sec.blockKind, km);
    outTulipas.push(
      mkRow({
        stageSectionId: sec.id,
        stageBlockKind: sec.blockKind,
        stageControlKind: kind === 'ss' ? 'ss_start' : kind === 'parc_ferme' ? 'parc_ferme' : kind === 'regroup' ? 'regroup' : 'service_park',
        notes: kind === 'ss' ? `LARGADA ${row.item.name}` : row.item.name.toUpperCase(),
        resetsOdometer: kind === 'ss',
      })
    );
    km += row.peKm;
    pushPoint(sec.id, sec.blockKind, km);
    if (kind === 'ss') {
      outTulipas.push(
        mkRow({
          stageSectionId: sec.id,
          stageBlockKind: 'SS',
          stageControlKind: 'flying_finish',
          notes: `CHEGADA LANÇADA ${row.item.name}`,
        })
      );
    }
  });

  return { sections: outSections, tulipas: outTulipas, track: outTrack };
}

/** Semeia a sequência a partir dos blocos já criados no fluxo guiado. */
export function seedSequenceFromBlocks(
  sections: StageSectionHeader[],
  tulipas: RoadbookTulipa[]
): StageItineraryItem[] {
  const items: StageItineraryItem[] = [];
  for (const sec of sections) {
    if (sec.blockKind === 'SS') {
      items.push({ id: `seq_${sec.id}`, kind: 'ss', sectionId: sec.id, name: sec.name });
    }
  }
  void tulipas;
  return items;
}
