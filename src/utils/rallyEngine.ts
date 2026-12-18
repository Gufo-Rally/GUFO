import type {
  AferMode,
  ParsedRoadbook,
  PassageRecord,
  PendingCandidate,
  RaceMilestoneKind,
  RallyCategory,
  RallyEvent,
  RoadbookSpeedMode,
  RoadbookTulipa,
  SpeedTier,
  TulipaIconKind,
  TulipaStraightBranch,
  TulipaType,
} from '../types/rally';

// Constantes do elipsoide WGS-84
const WGS84_A = 6378137.0; // Semi-eixo maior (m)
const WGS84_E2 = 0.00669437999014; // Primeira excentricidade ao quadrado

/**
 * Calcula a distância geodésica usando o raio de curvatura local WGS-84
 * para a latitude média do trecho. Muito mais preciso que raio esférico fixo (6371km).
 */
export function haversineMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const lat1Rad = toRad(lat1);
  const lat2Rad = toRad(lat2);
  const midLat = (lat1Rad + lat2Rad) * 0.5;

  const sinMid = Math.sin(midLat);
  const denom = Math.sqrt(1 - WGS84_E2 * sinMid * sinMid);

  // Raio meridional (M) e primeiro vertical (N)
  const M = (WGS84_A * (1 - WGS84_E2)) / (denom * denom * denom);
  const N = WGS84_A / denom;

  const dLat = lat2Rad - lat1Rad;
  const dLon = toRad(lon2 - lon1);

  const dNorth = dLat * M;
  const dEast = dLon * N * Math.cos(midLat);

  return Math.hypot(dNorth, dEast);
}

/**
 * Converte coordenadas geográficas para plano tangente local (metros Norte/Leste)
 * relativo a um ponto de referência (alvo da tulipa).
 */
function toLocalMeters(
  lat: number,
  lon: number,
  refLat: number,
  refLon: number
): { x: number; y: number } {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const refLatRad = toRad(refLat);
  const sinLat = Math.sin(refLatRad);
  const denom = Math.sqrt(1 - WGS84_E2 * sinLat * sinLat);

  const M = (WGS84_A * (1 - WGS84_E2)) / (denom * denom * denom);
  const N = WGS84_A / denom;

  const x = toRad(lon - refLon) * N * Math.cos(refLatRad); // Leste (m)
  const y = toRad(lat - refLat) * M; // Norte (m)
  return { x, y };
}

/**
 * Interpolação Sub-Tick (Projeção Ortogonal no Segmento P1 -> P2):
 * Encontra o instante exato (ao milissegundo) e a coordenada exata em que o veículo
 * passou mais próximo do alvo entre dois pacotes consecutivos do GPS (ex: 10Hz).
 */
export function computeSubTickClosestApproach(
  prevFix: GpsFixInput,
  currFix: GpsFixInput,
  targetLat: number,
  targetLon: number
): {
  minDistanceM: number;
  bestTimestampMs: number;
  bestLat: number;
  bestLon: number;
} {
  const p1 = toLocalMeters(prevFix.lat, prevFix.lon, targetLat, targetLon);
  const p2 = toLocalMeters(currFix.lat, currFix.lon, targetLat, targetLon);

  const vx = p2.x - p1.x;
  const vy = p2.y - p1.y;
  const segLenSq = vx * vx + vy * vy;

  let alpha = 1.0; // Fração do segmento [0..1]
  if (segLenSq > 1e-6 && currFix.timestampMs > prevFix.timestampMs) {
    // Projeção de (0,0) - P1 sobre o vetor V = P2 - P1: alpha = -(P1 · V) / |V|^2
    const rawAlpha = -(p1.x * vx + p1.y * vy) / segLenSq;
    alpha = Math.max(0, Math.min(1, rawAlpha));
  }

  const closestX = p1.x + alpha * vx;
  const closestY = p1.y + alpha * vy;
  const minDistanceM = Math.hypot(closestX, closestY);

  const dt = currFix.timestampMs - prevFix.timestampMs;
  const bestTimestampMs = Math.round(prevFix.timestampMs + alpha * dt);
  const bestLat = prevFix.lat + alpha * (currFix.lat - prevFix.lat);
  const bestLon = prevFix.lon + alpha * (currFix.lon - prevFix.lon);

  return { minDistanceM, bestTimestampMs, bestLat, bestLon };
}

/**
 * Anchors a wall-clock time string (`HH:MM:SS`) to a race date (`YYYY-MM-DD`) in local time.
 */
export function parseRaceStartTimestampMs(dateStr: string, timeStr: string): number {
  const [year, month, day] = dateStr.split('-').map((n) => parseInt(n, 10));
  const [hour, min, sec] = timeStr.split(':').map((n) => parseInt(n, 10));
  const dt = new Date(
    year || new Date().getFullYear(),
    (month || 1) - 1,
    day || new Date().getDate(),
    hour || 0,
    min || 0,
    sec || 0,
    0
  );
  return dt.getTime();
}

export function formatClockMs(timestampMs: number, includeCentis = true): string {
  const d = new Date(timestampMs);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  if (!includeCentis) return `${hh}:${mm}:${ss}`;
  const cc = String(Math.floor(d.getMilliseconds() / 10)).padStart(2, '0');
  return `${hh}:${mm}:${ss}.${cc}`;
}

export function formatElapsedMs(ms: number): string {
  const sign = ms < 0 ? '-' : '';
  const abs = Math.abs(ms);
  const totalSec = Math.floor(abs / 1000);
  const hh = String(Math.floor(totalSec / 3600)).padStart(2, '0');
  const mm = String(Math.floor((totalSec % 3600) / 60)).padStart(2, '0');
  const ss = String(totalSec % 60).padStart(2, '0');
  return `${sign}${hh}:${mm}:${ss}`;
}

/**
 * Regra Oficial CBA (Décimos de Segundo):
 * - 1 ponto por cada décimo de segundo completo de diferença (10 pts/s).
 * - Diferenças entre -0,09s e +0,09s resultam em 0 pontos.
 * - Teto >= 600,0s (10 min): 6.000 pontos.
 */
export function computeCbaTenthsPointsFromDeltaSec(deltaSec: number): {
  signedPoints: number;
  absPoints: number;
} {
  const scaled = deltaSec * 10;
  const signed = Math.trunc(scaled + (scaled >= 0 ? 1e-9 : -1e-9)) || 0;
  return {
    signedPoints: signed,
    absPoints: Math.abs(signed),
  };
}

/**
 * Scoring rule:
 * - Only type === 'V' (Velocidade média) counts points.
 * - Types 'D' (Deslocamento) and 'N' (Neutralização) or blank always score 0 points.
 * - For 'V': 1 point per 0.1s complete (10 pts/s, Math.trunc(deltaSec * 10)), capped at 6.000 pts (>= 600s).
 */
export function computePassageScore(
  type: TulipaType,
  idealAbsoluteMs: number | null,
  actualTimestampMs: number
): { diffSec: number | null; points: number } {
  if (idealAbsoluteMs === null) {
    return { diffSec: null, points: 0 };
  }

  const deltaSegundos = (actualTimestampMs - idealAbsoluteMs) / 1000;
  const diffSec = Number(deltaSegundos.toFixed(3));
  if (type !== 'V') {
    return { diffSec, points: 0 };
  }

  if (Math.abs(deltaSegundos) >= 600) {
    return { diffSec, points: 6000 };
  }

  const { absPoints } = computeCbaTenthsPointsFromDeltaSec(deltaSegundos);
  return { diffSec, points: absPoints };
}

export function createInitialPassages(
  tulipas: RoadbookTulipa[],
  startTimestampMs: number
): PassageRecord[] {
  return tulipas.map((t) => {
    const idealAbsoluteMs =
      t.idealTimeMs !== null ? startTimestampMs + t.idealTimeMs : null;
    const isExempt = t.type !== 'V';
    return {
      tulipa: t.tulipa,
      type: t.type,
      section: t.section,
      totalKm: t.totalKm,
      idealTimeStr: t.idealTimeStr,
      idealTimeMs: t.idealTimeMs,
      idealAbsoluteMs,
      actualTimestampMs: null,
      actualLat: null,
      actualLon: null,
      actualAccuracyM: null,
      minDistanceM: null,
      diffSec: null,
      points: 0,
      status: isExempt ? 'NAO_PASSOU_ISENTO' : 'NAO_PASSOU',
    };
  });
}

function commitCandidate(
  passage: PassageRecord,
  candidate: PendingCandidate
): PassageRecord {
  const { diffSec, points } = computePassageScore(
    passage.type,
    passage.idealAbsoluteMs,
    candidate.bestTimestampMs
  );
  const isExempt = passage.type !== 'V';
  return {
    ...passage,
    actualTimestampMs: candidate.bestTimestampMs,
    actualLat: candidate.bestLat,
    actualLon: candidate.bestLon,
    actualAccuracyM: candidate.bestAccuracyM,
    minDistanceM: Number(candidate.minDistanceM.toFixed(2)),
    diffSec,
    points,
    status: isExempt ? 'PASSOU_ISENTO' : 'PASSOU',
  };
}

export interface GpsFixInput {
  lat: number;
  lon: number;
  accuracyM: number | null;
  timestampMs: number;
  speedMs?: number | null;
  headingDeg?: number | null;
}

export interface TrackerStepResult {
  passages: PassageRecord[];
  pending: Record<number, PendingCandidate>;
  nextExpectedIndex: number;
  newlyCommittedCount: number;
}

// Mantém o último fix válido em memória para interpolação sub-tick de alta precisão
let lastValidFix: GpsFixInput | null = null;

export function resetTrackerHistory(): void {
  lastValidFix = null;
}

/**
 * Closest-Point-of-Approach (CPA) GPS matcher com interpolação sub-tick (10Hz -> 1ms),
 * geodésia WGS-84 local e janela sequencial (+12 tulipas).
 */
export function processGpsFix(
  tulipas: RoadbookTulipa[],
  passages: PassageRecord[],
  pending: Record<number, PendingCandidate>,
  nextExpectedIndex: number,
  detectionRadiusM: number,
  fix: GpsFixInput
): TrackerStepResult {
  const updatedPassages = [...passages];
  const updatedPending: Record<number, PendingCandidate> = { ...pending };
  let updatedNextIdx = nextExpectedIndex;
  let newlyCommittedCount = 0;

  // Ignora pacotes fora de ordem temporal
  if (lastValidFix && fix.timestampMs < lastValidFix.timestampMs) {
    return {
      passages: updatedPassages,
      pending: updatedPending,
      nextExpectedIndex: updatedNextIdx,
      newlyCommittedCount: 0,
    };
  }

  // Rejeita fixes com precisão muito ruim (> 25m) se já tivermos histórico recente (< 3s)
  const isDegradedFix =
    fix.accuracyM !== null &&
    fix.accuracyM > 25 &&
    lastValidFix !== null &&
    fix.timestampMs - lastValidFix.timestampMs < 3000;

  if (isDegradedFix) {
    return {
      passages: updatedPassages,
      pending: updatedPending,
      nextExpectedIndex: updatedNextIdx,
      newlyCommittedCount: 0,
    };
  }

  const prevFix =
    lastValidFix && fix.timestampMs - lastValidFix.timestampMs <= 2000
      ? lastValidFix
      : fix;

  const windowEnd = Math.min(tulipas.length - 1, updatedNextIdx + 12);

  // 1. Atualiza candidatos pendentes com projeção sub-tick
  for (const key of Object.keys(updatedPending)) {
    const idx = Number(key);
    const cand = updatedPending[idx];
    const target = tulipas[idx];
    if (!target || updatedPassages[idx].actualTimestampMs !== null) {
      delete updatedPending[idx];
      continue;
    }

    const instantDist = haversineMeters(fix.lat, fix.lon, target.lat, target.lon);
    const subTick = computeSubTickClosestApproach(
      prevFix,
      fix,
      target.lat,
      target.lon
    );

    if (subTick.minDistanceM <= cand.minDistanceM) {
      updatedPending[idx] = {
        tulipaIndex: idx,
        minDistanceM: subTick.minDistanceM,
        bestTimestampMs: subTick.bestTimestampMs,
        bestLat: subTick.bestLat,
        bestLon: subTick.bestLon,
        bestAccuracyM: fix.accuracyM,
      };
    } else if (
      instantDist > detectionRadiusM ||
      instantDist > cand.minDistanceM + Math.max(6, detectionRadiusM * 0.35)
    ) {
      // Saiu do raio ou já afastou do ápice -> grava passagem com timestamp interpolado
      updatedPassages[idx] = commitCandidate(updatedPassages[idx], cand);
      delete updatedPending[idx];
      newlyCommittedCount += 1;
if (idx >= updatedNextIdx) {
updatedNextIdx = idx + 1;
}
}
}
// 2. Varre janela sequencial para entrada em nova tulipa
for (let idx = updatedNextIdx; idx <= windowEnd; idx++) {
if (updatedPassages[idx].actualTimestampMs !== null) continue;
if (updatedPending[idx]) continue;
const target = tulipas[idx];
const subTick = computeSubTickClosestApproach(
prevFix,
fix,
target.lat,
target.lon
);
if (subTick.minDistanceM <= detectionRadiusM) {
// Confirma candidatos anteriores pendentes antes de abrir o próximo
for (const pKey of Object.keys(updatedPending)) {
const pIdx = Number(pKey);
if (pIdx < idx) {
updatedPassages[pIdx] = commitCandidate(
updatedPassages[pIdx],
updatedPending[pIdx]
);
delete updatedPending[pIdx];
newlyCommittedCount += 1;
}
}
updatedPending[idx] = {
tulipaIndex: idx,
minDistanceM: subTick.minDistanceM,
bestTimestampMs: subTick.bestTimestampMs,
bestLat: subTick.bestLat,
bestLon: subTick.bestLon,
bestAccuracyM: fix.accuracyM,
};
break;
}
}
while (
updatedNextIdx < updatedPassages.length &&
updatedPassages[updatedNextIdx].actualTimestampMs !== null
) {
updatedNextIdx += 1;
}
lastValidFix = fix;
return {
passages: updatedPassages,
pending: updatedPending,
nextExpectedIndex: updatedNextIdx,
newlyCommittedCount,
};
}
/**
• Commits any still-pending candidates when the competitor finishes the rally inside a tulipa radius.
*/
export function finalizePendingPassages(
passages: PassageRecord[],
pending: Record<number, PendingCandidate>
): PassageRecord[] {
const finalized = [...passages];
for (const key of Object.keys(pending)) {
const idx = Number(key);
const cand = pending[idx];
if (cand && finalized[idx] && finalized[idx].actualTimestampMs === null) {
finalized[idx] = commitCandidate(finalized[idx], cand);
}
}
return finalized;
}

export const DEFAULT_RALLY_CATEGORIES: RallyCategory[] = [
  '4x4',
  'Graduado',
  'Turismo',
  'Novatos',
];

export const DEFAULT_CATEGORY_SPEED_TIERS: Record<string, SpeedTier> = {
  '4x4': 'A',
  Graduado: 'A',
  Turismo: 'B',
  Novatos: 'C',
};

export function resolveEventCategories(
  event?: Pick<RallyEvent, 'categoryOrder' | 'teams'> | null,
  extraCategories?: string[]
): RallyCategory[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  const pushCat = (raw?: string | null) => {
    const clean = (raw || '').trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      ordered.push(clean);
    }
  };

  if (event?.categoryOrder && event.categoryOrder.length > 0) {
    event.categoryOrder.forEach(pushCat);
  } else {
    DEFAULT_RALLY_CATEGORIES.forEach(pushCat);
  }

  (event?.teams || []).forEach((t) => pushCat(t.category));
  (extraCategories || []).forEach(pushCat);

  if (ordered.length === 0) {
    DEFAULT_RALLY_CATEGORIES.forEach(pushCat);
  }
  return ordered;
}

export function getSpeedTierForCategory(
  category?: RallyCategory | string | null,
  customMap?: Partial<Record<RallyCategory, SpeedTier>> | null
): SpeedTier {
  const norm = (category || '').trim().toLowerCase();
  if (customMap) {
    for (const [key, val] of Object.entries(customMap)) {
      if (key.trim().toLowerCase() === norm && (val === 'A' || val === 'B' || val === 'C')) {
        return val;
      }
      if (
        (norm === 'novato' || norm === 'novatos') &&
        key.trim().toLowerCase().startsWith('novat') &&
        (val === 'A' || val === 'B' || val === 'C')
      ) {
        return val;
      }
    }
  }
  if (norm.includes('turis')) return 'B';
  if (norm.includes('novat') || norm.includes('estrean') || norm.includes('inici')) return 'C';
  return 'A';
}

export function getCategorySpeedTierForEvent(
  event?: Pick<RallyEvent, 'categorySpeedTiers'> | null,
  category?: RallyCategory | string | null
): SpeedTier {
  return getSpeedTierForCategory(category, event?.categorySpeedTiers || null);
}

export function formatIdealCentisMs(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  const totalSec = Math.floor(safe / 1000);
  const hh = String(Math.floor(totalSec / 3600)).padStart(2, '0');
  const mm = String(Math.floor((totalSec % 3600) / 60)).padStart(2, '0');
  const ss = String(totalSec % 60).padStart(2, '0');
  const cc = String(Math.floor((safe % 1000) / 10)).padStart(2, '0');
  return `${hh}:${mm}:${ss}.${cc}`;
}

/**
 * Formata tempo acumulado no padrão oficial Kraken / CBA (`0:00:00.00`).
 */
export function formatIdealSingleHourCentisMs(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  const totalSec = Math.floor(safe / 1000);
  const hh = String(Math.floor(totalSec / 3600));
  const mm = String(Math.floor((totalSec % 3600) / 60)).padStart(2, '0');
  const ss = String(totalSec % 60).padStart(2, '0');
  const cc = String(Math.floor((safe % 1000) / 10)).padStart(2, '0');
  return `${hh}:${mm}:${ss}.${cc}`;
}

/**
 * Formata duração fixa de Deslocamento (D) ou Neutro (N) no padrão de planilha:
 * ex.: 360_000 -> "6'", 1_200_000 -> "20'", 30_000 -> "30s", 90_000 -> "1'30\"".
 */
export function formatTdnDurationLabel(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms <= 0) {
    return '--';
  }
  const totalSec = Math.max(0, Math.round(ms / 1000));
  if (totalSec < 60) {
    return `${totalSec}s`;
  }
  const mins = Math.floor(totalSec / 60);
  const remSec = totalSec % 60;
  if (remSec === 0) {
    return `${mins}'`;
  }
  return `${mins}'${String(remSec).padStart(2, '0')}"`;
}

export function getTulipaSpeedForTier(
  t: RoadbookTulipa,
  tier: SpeedTier
): number | null {
  if (t.type === 'N') return 0;
  const rawTier =
    tier === 'A'
      ? t.avgSpeedKmhA
      : tier === 'B'
        ? t.avgSpeedKmhB
        : t.avgSpeedKmhC;
  if (rawTier !== undefined && rawTier !== null && Number.isFinite(rawTier)) {
    return rawTier;
  }
  return t.avgSpeedKmh ?? null;
}

export function getTulipaTdnMsForTier(
  t: RoadbookTulipa,
  tier: SpeedTier
): number | null {
  const rawTier =
    tier === 'A'
      ? t.tdnMsA
      : tier === 'B'
        ? t.tdnMsB
        : t.tdnMsC;
  if (rawTier !== undefined && rawTier !== null && Number.isFinite(rawTier) && rawTier > 0) {
    return rawTier;
  }
  return t.tdnMs !== undefined && t.tdnMs !== null && Number.isFinite(t.tdnMs) && t.tdnMs > 0
    ? t.tdnMs
    : null;
}

export function roadbookSupportsAbcSpeeds(rb?: ParsedRoadbook | null): boolean {
  if (!rb) return false;
  if (rb.speedMode === 'abc') return true;
  return rb.tulipas.some(
    (t) =>
      (t.avgSpeedKmhA !== undefined && t.avgSpeedKmhA !== null) ||
      (t.avgSpeedKmhB !== undefined && t.avgSpeedKmhB !== null) ||
      (t.avgSpeedKmhC !== undefined && t.avgSpeedKmhC !== null) ||
      (t.tdnMsA !== undefined && t.tdnMsA !== null) ||
      (t.tdnMsB !== undefined && t.tdnMsB !== null) ||
      (t.tdnMsC !== undefined && t.tdnMsC !== null)
  );
}

interface DisplacementBlockMeta {
  blockStart: number;
  blockLast: number;
  blockExitIdx: number;
  kmTotalDeslocamento: number;
  durMsA: number;
  durMsB: number;
  durMsC: number;
  hasFixedTimeA: boolean;
  hasFixedTimeB: boolean;
  hasFixedTimeC: boolean;
}

function resolveRawTdnMsTriple(
  t: RoadbookTulipa,
  mode: RoadbookSpeedMode
): { a: number | null; b: number | null; c: number | null } {
  const baseA =
    t.tdnMsA !== undefined && t.tdnMsA !== null && Number.isFinite(t.tdnMsA) && t.tdnMsA > 0
      ? t.tdnMsA
      : t.tdnMs !== undefined && t.tdnMs !== null && Number.isFinite(t.tdnMs) && t.tdnMs > 0
        ? t.tdnMs
        : null;
  if (mode === 'single') {
    return { a: baseA, b: baseA, c: baseA };
  }
  const baseB =
    t.tdnMsB !== undefined && t.tdnMsB !== null && Number.isFinite(t.tdnMsB) && t.tdnMsB > 0
      ? t.tdnMsB
      : baseA;
  const baseC =
    t.tdnMsC !== undefined && t.tdnMsC !== null && Number.isFinite(t.tdnMsC) && t.tdnMsC > 0
      ? t.tdnMsC
      : baseA;
  return { a: baseA, b: baseB, c: baseC };
}

/**
 * Motor Único de Cálculo de Tempos Ideais (padrão Kraken / CBA):
 * - Referência 0 inicia sempre em 0:00:00.00 nas 3 médias (A, B e C).
 * - Regime V: deltaTempoSeg = (deltaKm / velocidadeKmh) * 3600 por categoria.
 * - Regime D: rateia tempo fixo (minutos * 60s) proporcionalmente à distância total do bloco de deslocamento.
 * - Regime N: soma exatamente neutroSeg[A, B, C] até a referência seguinte (mesmo quando deltaKm === 0).
 * - Zeragem (0.000): referencia com resetsOdometer exibe o KM acumulado encerrado e a seguinte reinicia do parcial,
 *   nunca zerando o relógio acumulado.
 */
export function calculateRoadbookIdealTimes(
  tulipas: RoadbookTulipa[],
  mode: RoadbookSpeedMode = 'abc'
): RoadbookTulipa[] {
  if (tulipas.length === 0) return [];

  // 1. Pré-resolução de tipos, velocidades V e blocos contínuos de Deslocamento (D)
  const resolvedTypes: Array<'V' | 'D' | 'N'> = tulipas.map((t) =>
    t.type === 'D' || t.type === 'N' || t.type === 'V' ? t.type : 'V'
  );

  const dBlockByIdx = new Array<DisplacementBlockMeta | null>(tulipas.length).fill(null);
  let scan = 0;
  while (scan < tulipas.length) {
    if (resolvedTypes[scan] !== 'D') {
      scan += 1;
      continue;
    }
    const blockStart = scan;
    const headTdn = resolveRawTdnMsTriple(tulipas[blockStart], mode);
    let blockLast = scan;
    while (blockLast + 1 < tulipas.length && resolvedTypes[blockLast + 1] === 'D') {
      const nextTdn = resolveRawTdnMsTriple(tulipas[blockLast + 1], mode);
      const nextHasExplicitDiff =
        nextTdn.a !== null &&
        headTdn.a !== null &&
        (Math.round(nextTdn.a) !== Math.round(headTdn.a) ||
          Math.round(nextTdn.b ?? nextTdn.a) !== Math.round(headTdn.b ?? headTdn.a) ||
          Math.round(nextTdn.c ?? nextTdn.a) !== Math.round(headTdn.c ?? headTdn.a));
      if (nextHasExplicitDiff) {
        break;
      }
      blockLast += 1;
    }

    const blockExitIdx = blockLast + 1 < tulipas.length ? blockLast + 1 : blockLast;
    const kmTotalDeslocamento = Math.max(
      0,
      tulipas[blockExitIdx].totalKm - tulipas[blockStart].totalKm
    );

    const headRow = tulipas[blockStart];
    const hasFixedTimeA = headTdn.a !== null && headTdn.a > 0;
    const hasFixedTimeB = headTdn.b !== null && headTdn.b > 0;
    const hasFixedTimeC = headTdn.c !== null && headTdn.c > 0;

    // Fallback para deslocamentos legados salvos apenas com km/h quando não houver tempo fixo (tdnMs)
    const legacySpdA = headRow.avgSpeedKmhA ?? headRow.avgSpeedKmh ?? 0;
    const legacySpdB = mode === 'single' ? legacySpdA : headRow.avgSpeedKmhB ?? legacySpdA;
    const legacySpdC = mode === 'single' ? legacySpdA : headRow.avgSpeedKmhC ?? legacySpdA;

    const durMsA = hasFixedTimeA
      ? (headTdn.a as number)
      : kmTotalDeslocamento > 0 && legacySpdA > 0
        ? (kmTotalDeslocamento / legacySpdA) * 3_600_000
        : 0;
    const durMsB = hasFixedTimeB
      ? (headTdn.b as number)
      : kmTotalDeslocamento > 0 && legacySpdB > 0
        ? (kmTotalDeslocamento / legacySpdB) * 3_600_000
        : durMsA;
    const durMsC = hasFixedTimeC
      ? (headTdn.c as number)
      : kmTotalDeslocamento > 0 && legacySpdC > 0
        ? (kmTotalDeslocamento / legacySpdC) * 3_600_000
        : durMsA;

    const meta: DisplacementBlockMeta = {
      blockStart,
      blockLast,
      blockExitIdx,
      kmTotalDeslocamento,
      durMsA,
      durMsB,
      durMsC,
      hasFixedTimeA,
      hasFixedTimeB,
      hasFixedTimeC,
    };
    for (let k = blockStart; k <= blockLast; k += 1) {
      dBlockByIdx[k] = meta;
    }
    scan = blockLast + 1;
  }

  // 2. Acumulação sequencial exata (relógio em 0:00:00.00 no índice 0)
  let accA = 0;
  let accB = 0;
  let accC = 0;
  let currentSection = 1;
  let lastPartialResetKm = tulipas[0].totalKm || 0;
  let lastSpdA = 45;
  let lastSpdB = mode === 'single' ? 45 : 40;
  let lastSpdC = mode === 'single' ? 45 : 35;

  const computedRows: RoadbookTulipa[] = tulipas.map((curr, idx) => {
    const currType = resolvedTypes[idx];
    const resolvedAfer: AferMode =
      curr.aferMode || (curr.isCalibrationMark ? 'checkpoint' : 'none');
    const isAferStart = resolvedAfer === 'start';
    const isAferEnd = resolvedAfer === 'end';
    const isReset = isAferEnd || Boolean(curr.resetsOdometer || curr.resetOdometer);
    const currTdn = resolveRawTdnMsTriple(curr, mode);
    const currDBlock = dBlockByIdx[idx];

    let currSpdA = 0;
    let currSpdB = 0;
    let currSpdC = 0;
    let effTdnA: number | null = null;
    let effTdnB: number | null = null;
    let effTdnC: number | null = null;

    if (currType === 'N') {
      currSpdA = 0;
      currSpdB = 0;
      currSpdC = 0;
      effTdnA = currTdn.a ?? 60_000;
      effTdnB = mode === 'single' ? effTdnA : currTdn.b ?? effTdnA;
      effTdnC = mode === 'single' ? effTdnA : currTdn.c ?? effTdnA;
    } else if (currType === 'D' && currDBlock) {
      effTdnA = currDBlock.hasFixedTimeA ? Math.round(currDBlock.durMsA) : currTdn.a;
      effTdnB = currDBlock.hasFixedTimeB ? Math.round(currDBlock.durMsB) : currTdn.b;
      effTdnC = currDBlock.hasFixedTimeC ? Math.round(currDBlock.durMsC) : currTdn.c;
      if (currDBlock.kmTotalDeslocamento > 0) {
        currSpdA =
          currDBlock.durMsA > 0
            ? Number(((currDBlock.kmTotalDeslocamento / currDBlock.durMsA) * 3_600_000).toFixed(2))
            : curr.avgSpeedKmhA ?? curr.avgSpeedKmh ?? 0;
        currSpdB =
          currDBlock.durMsB > 0
            ? Number(((currDBlock.kmTotalDeslocamento / currDBlock.durMsB) * 3_600_000).toFixed(2))
            : curr.avgSpeedKmhB ?? currSpdA;
        currSpdC =
          currDBlock.durMsC > 0
            ? Number(((currDBlock.kmTotalDeslocamento / currDBlock.durMsC) * 3_600_000).toFixed(2))
            : curr.avgSpeedKmhC ?? currSpdA;
      } else {
        currSpdA = curr.avgSpeedKmhA ?? curr.avgSpeedKmh ?? 0;
        currSpdB = mode === 'single' ? currSpdA : curr.avgSpeedKmhB ?? currSpdA;
        currSpdC = mode === 'single' ? currSpdA : curr.avgSpeedKmhC ?? currSpdA;
      }
    } else {
      currSpdA = curr.avgSpeedKmhA ?? curr.avgSpeedKmh ?? lastSpdA;
      currSpdB =
        mode === 'single'
          ? currSpdA
          : curr.avgSpeedKmhB ?? Math.max(20, currSpdA - 5);
      currSpdC =
        mode === 'single'
          ? currSpdA
          : curr.avgSpeedKmhC ?? Math.max(15, currSpdA - 10);
      lastSpdA = currSpdA;
      lastSpdB = currSpdB;
      lastSpdC = currSpdC;
    }

    if (idx === 0) {
      lastPartialResetKm = curr.totalKm || 0;
      const zeroStr = formatIdealSingleHourCentisMs(0);
      return {
        ...curr,
        tulipa: 1,
        type: currType,
        section: 1,
        interKm: 0,
        displayKm: isAferStart || isReset ? 0 : Number((curr.totalKm - lastPartialResetKm).toFixed(3)),
        resetsOdometer: isReset,
        resetOdometer: isReset,
        aferMode: resolvedAfer,
        isCalibrationMark: resolvedAfer === 'checkpoint',
        speedMode: mode,
        avgSpeedKmh: currSpdA,
        avgSpeedKmhA: currSpdA,
        avgSpeedKmhB: currSpdB,
        avgSpeedKmhC: currSpdC,
        tdnMs: effTdnA,
        tdnMsA: effTdnA,
        tdnMsB: effTdnB,
        tdnMsC: effTdnC,
        idealTimeMs: 0,
        idealTimeStr: zeroStr,
        idealTimeMsA: 0,
        idealTimeMsB: 0,
        idealTimeMsC: 0,
        idealTimeStrA: zeroStr,
        idealTimeStrB: zeroStr,
        idealTimeStrC: zeroStr,
      };
    }

    const prev = tulipas[idx - 1];
    const prevType = resolvedTypes[idx - 1];
    const dKm = Math.max(0, curr.totalKm - prev.totalKm);

    if (prevType === 'N') {
      const prevTdn = resolveRawTdnMsTriple(prev, mode);
      const nA = prevTdn.a ?? 60_000;
      const nB = mode === 'single' ? nA : prevTdn.b ?? nA;
      const nC = mode === 'single' ? nA : prevTdn.c ?? nA;
      accA += nA;
      accB += nB;
      accC += nC;
    } else if (prevType === 'D') {
      const prevBlk = dBlockByIdx[idx - 1];
      if (prevBlk) {
        if (prevBlk.kmTotalDeslocamento > 0 && dKm > 0) {
          const ratio = dKm / prevBlk.kmTotalDeslocamento;
          accA += ratio * prevBlk.durMsA;
          accB += ratio * prevBlk.durMsB;
          accC += ratio * prevBlk.durMsC;
        } else if (prevBlk.kmTotalDeslocamento <= 0 && idx === prevBlk.blockExitIdx) {
          accA += prevBlk.durMsA;
          accB += prevBlk.durMsB;
          accC += prevBlk.durMsC;
        }
      }
    } else if (dKm > 0) {
      const prevRowSpdA = prev.avgSpeedKmhA ?? prev.avgSpeedKmh ?? lastSpdA;
      const prevRowSpdB =
        mode === 'single'
          ? prevRowSpdA
          : prev.avgSpeedKmhB ?? Math.max(20, prevRowSpdA - 5);
      const prevRowSpdC =
        mode === 'single'
          ? prevRowSpdA
          : prev.avgSpeedKmhC ?? Math.max(15, prevRowSpdA - 10);

      if (prevRowSpdA > 0) accA += (dKm / prevRowSpdA) * 3_600_000;
      if (prevRowSpdB > 0) accB += (dKm / prevRowSpdB) * 3_600_000;
      if (prevRowSpdC > 0) accC += (dKm / prevRowSpdC) * 3_600_000;
    }

    // Regra oficial de numeração de trechos (section):
    // Incrementa na troca de regime (D/V/N), em cada Neutro (N), na saída do Neutro,
    // na troca de velocidades de V ou quando inicia um novo bloco de Deslocamento (D).
    const typeChanged = currType !== prevType;
    const neutralTrigger = currType === 'N' || prevType === 'N';
    const prevRowSpdA = prev.avgSpeedKmhA ?? prev.avgSpeedKmh ?? currSpdA;
    const prevRowSpdB =
      mode === 'single' ? prevRowSpdA : prev.avgSpeedKmhB ?? Math.max(20, prevRowSpdA - 5);
    const prevRowSpdC =
      mode === 'single' ? prevRowSpdA : prev.avgSpeedKmhC ?? Math.max(15, prevRowSpdA - 10);
    const vSpeedChanged =
      currType === 'V' &&
      prevType === 'V' &&
      (Math.round(currSpdA) !== Math.round(prevRowSpdA) ||
        (mode === 'abc' &&
          (Math.round(currSpdB) !== Math.round(prevRowSpdB) ||
            Math.round(currSpdC) !== Math.round(prevRowSpdC))));
    const dBlockChanged =
      currType === 'D' &&
      prevType === 'D' &&
      dBlockByIdx[idx]?.blockStart !== dBlockByIdx[idx - 1]?.blockStart;

    if (typeChanged || neutralTrigger || vSpeedChanged || dBlockChanged) {
      currentSection += 1;
    }

    // Zeragem de Odômetro & Aferição:
    // - Início de Aferição ('start'): força KM TOTAL = 0.000 nesta linha e inicia contagem a partir dela
    // - Fim de Aferição ('end'): mantém KM medido (ex: 3.000) nesta linha e ativa 0.000 para a próxima
    const displayKm = isAferStart
      ? 0
      : Number(Math.max(0, curr.totalKm - lastPartialResetKm).toFixed(3));
    if (isAferStart || isReset) {
      lastPartialResetKm = curr.totalKm;
    }

    const msA = Math.round(accA);
    const msB = Math.round(accB);
    const msC = Math.round(accC);

    return {
      ...curr,
      tulipa: idx + 1,
      type: currType,
      section: currentSection,
      interKm: Number(dKm.toFixed(3)),
      displayKm,
      resetsOdometer: isReset,
      resetOdometer: isReset,
      aferMode: resolvedAfer,
      isCalibrationMark: resolvedAfer === 'checkpoint',
      speedMode: mode,
      avgSpeedKmh: currSpdA,
      avgSpeedKmhA: currSpdA,
      avgSpeedKmhB: currSpdB,
      avgSpeedKmhC: currSpdC,
      tdnMs: effTdnA,
      tdnMsA: effTdnA,
      tdnMsB: effTdnB,
      tdnMsC: effTdnC,
      idealTimeMs: msA,
      idealTimeStr: formatIdealSingleHourCentisMs(msA),
      idealTimeMsA: msA,
      idealTimeMsB: msB,
      idealTimeMsC: msC,
      idealTimeStrA: formatIdealSingleHourCentisMs(msA),
      idealTimeStrB: formatIdealSingleHourCentisMs(msB),
      idealTimeStrC: formatIdealSingleHourCentisMs(msC),
    };
  });

  // 3. Preenchimento dos tempos de início/fim de cada trecho (sectionStartTimeMs / sectionEndTimeMs)
  const sectionBounds = new Map<number, { startMs: number; endMs: number }>();
  for (let i = 0; i < computedRows.length; i += 1) {
    const sec = computedRows[i].section ?? 1;
    const tMs = computedRows[i].idealTimeMs ?? 0;
    const nextMs = i + 1 < computedRows.length ? computedRows[i + 1].idealTimeMs ?? tMs : tMs;
    const existing = sectionBounds.get(sec);
    if (!existing) {
      sectionBounds.set(sec, { startMs: tMs, endMs: nextMs });
    } else {
      existing.endMs = nextMs;
    }
  }

  return computedRows.map((row) => {
    const bounds = sectionBounds.get(row.section ?? 1);
    if (!bounds) return row;
    return {
      ...row,
      sectionStartTimeMs: bounds.startMs,
      sectionEndTimeMs: bounds.endMs,
      sectionDurationMs: Math.max(0, bounds.endMs - bounds.startMs),
    };
  });
}

export function recalculateRoadbookMultiSpeeds(
  tulipas: RoadbookTulipa[],
  mode: RoadbookSpeedMode = 'abc'
): RoadbookTulipa[] {
  return calculateRoadbookIdealTimes(tulipas, mode);
}

/**
 * Projeta uma planilha A/B/C para o motor de navegação usar a velocidade, TDN (D/N) e os
 * tempos ideais exatos da letra selecionada (ou da categoria da dupla).
 */
export function projectRoadbookForTier(
  roadbook: ParsedRoadbook,
  tier: SpeedTier,
  options?: { includeHiddenSecretPcs?: boolean }
): ParsedRoadbook {
  const baseCalculated = calculateRoadbookIdealTimes(
    roadbook.tulipas,
    roadbook.speedMode || 'abc'
  );
  const supportsAbc = roadbookSupportsAbcSpeeds(roadbook);
  const visibleOnly = options?.includeHiddenSecretPcs
    ? baseCalculated
    : baseCalculated.filter((t) => !t.isHiddenSecretPc);

  const sectionBounds = new Map<number, { startMs: number; endMs: number }>();
  const projectedBase = visibleOnly.map((t, idx) => {
    const prevVisible = idx > 0 ? visibleOnly[idx - 1] : null;
    const interKm = prevVisible
      ? Number(Math.max(0, t.totalKm - prevVisible.totalKm).toFixed(3))
      : 0;
    const speed = supportsAbc ? getTulipaSpeedForTier(t, tier) : t.avgSpeedKmh ?? null;
    const tdnMs = supportsAbc ? getTulipaTdnMsForTier(t, tier) : t.tdnMs ?? null;
    const idealMs = !supportsAbc
      ? t.idealTimeMs
      : tier === 'A'
        ? t.idealTimeMsA ?? t.idealTimeMs
        : tier === 'B'
          ? t.idealTimeMsB ?? t.idealTimeMs
          : t.idealTimeMsC ?? t.idealTimeMs;
    const idealStr =
      idealMs !== null && idealMs !== undefined
        ? formatIdealSingleHourCentisMs(idealMs)
        : t.idealTimeStr;
    return {
      ...t,
      tulipa: idx + 1,
      interKm,
      avgSpeedKmh: speed,
      tdnMs,
      idealTimeMs: idealMs ?? null,
      idealTimeStr: idealStr,
    };
  });

  for (let i = 0; i < projectedBase.length; i += 1) {
    const sec = projectedBase[i].section ?? 1;
    const tMs = projectedBase[i].idealTimeMs ?? 0;
    const nextMs =
      i + 1 < projectedBase.length ? projectedBase[i + 1].idealTimeMs ?? tMs : tMs;
    const existing = sectionBounds.get(sec);
    if (!existing) {
      sectionBounds.set(sec, { startMs: tMs, endMs: nextMs });
    } else {
      existing.endMs = nextMs;
    }
  }

  const projected = projectedBase.map((row) => {
    const bounds = sectionBounds.get(row.section ?? 1);
    if (!bounds) return row;
    return {
      ...row,
      sectionStartTimeMs: bounds.startMs,
      sectionEndTimeMs: bounds.endMs,
      sectionDurationMs: Math.max(0, bounds.endMs - bounds.startMs),
    };
  });

  return {
    ...roadbook,
    tulipas: projected,
  };
}

/**
 * Ancora o horário de largada HH:MM:SS estritamente na data local de HOJE do dispositivo,
 * ignorando event.date / raceDate antigos para garantir T.NAV e contagem regressiva exatos no dia da prova.
 */
export function getTodayLocalStartTimestampMs(
  startTimeStr: string,
  referenceNowMs = Date.now()
): number | null {
  const parts = String(startTimeStr || '').trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!parts) return null;
  const hh = Number(parts[1]);
  const mm = Number(parts[2]);
  const ss = parts[3] ? Number(parts[3]) : 0;
  if (
    !Number.isFinite(hh) ||
    !Number.isFinite(mm) ||
    !Number.isFinite(ss) ||
    hh < 0 ||
    hh > 23 ||
    mm < 0 ||
    mm > 59 ||
    ss < 0 ||
    ss > 59
  ) {
    return null;
  }
  const today = new Date(referenceNowMs);
  today.setHours(hh, mm, ss, 0);
  return today.getTime();
}

export function resolveTulipaAferMode(tulipa?: Partial<RoadbookTulipa> | null): AferMode {
  if (!tulipa) return 'none';
  if (tulipa.aferMode) return tulipa.aferMode;
  return tulipa.isCalibrationMark ? 'checkpoint' : 'none';
}

export function getRaceMilestoneLabel(milestone?: RaceMilestoneKind | null): string | null {
  switch (milestone) {
    case 'official_start':
      return 'LARGADA OFICIAL';
    case 'official_finish':
      return 'FIM DE PROVA';
    case 'disp_start':
      return 'INÍCIO DE DESLOCAMENTO';
    case 'disp_end':
      return 'FIM DE DESLOCAMENTO';
    case 'neutral_start':
      return 'INÍCIO DE NEUTRO';
    case 'neutral_end':
      return 'FIM DE NEUTRO';
    default:
      return null;
  }
}

export function getAferBannerLabel(mode?: AferMode | null): string | null {
  switch (mode) {
    case 'start':
      return 'INÍCIO DE AFERIÇÃO';
    case 'end':
      return 'FIM DE AFERIÇÃO - ZERAR ODÔMETRO';
    case 'checkpoint':
      return 'AFER';
    default:
      return null;
  }
}

export interface TrackGeoPoint {
  lat: number;
  lon: number;
  km?: number;
  speedKmh?: number;
}

export interface RoutePassageMatch {
  passNumber: number;
  segIdx: number;
  t: number;
  projLat: number;
  projLon: number;
  km: number;
  distM: number;
  totalTrackKm: number;
}

export function recalculateRouteDistances(
  pts: TrackGeoPoint[]
): Array<{ lat: number; lon: number; km: number; speedKmh?: number }> {
  let accMeters = 0;
  return pts.map((pt, i) => {
    if (i > 0) {
      accMeters += haversineMeters(pts[i - 1].lat, pts[i - 1].lon, pt.lat, pt.lon);
    }
    return {
      lat: Number(pt.lat.toFixed(6)),
      lon: Number(pt.lon.toFixed(6)),
      km: Number((accMeters / 1000).toFixed(3)),
      speedKmh: pt.speedKmh,
    };
  });
}

function buildCumulativeMeters(track: TrackGeoPoint[]): number[] {
  const cumM: number[] = [];
  let acc = 0;
  for (let i = 0; i < track.length; i += 1) {
    if (i > 0) {
      acc += haversineMeters(track[i - 1].lat, track[i - 1].lon, track[i].lat, track[i].lon);
    }
    cumM.push(acc);
  }
  return cumM;
}

export function interpolateCoordinateAlongRouteKm(
  track: TrackGeoPoint[],
  targetKm: number
): {
  lat: number;
  lon: number;
  segIdx: number;
  tangentBearingDeg: number;
  perpAzimuthDeg: number;
} | null {
  if (track.length < 2) return null;
  const cumM = buildCumulativeMeters(track);
  const totalM = cumM[cumM.length - 1] ?? 0;
  const targetM = Math.max(0, Math.min(totalM, targetKm * 1000));

  for (let i = 0; i < track.length - 1; i += 1) {
    const startM = cumM[i];
    const endM = cumM[i + 1];
    if (targetM >= startM - 0.5 && targetM <= endM + 0.5) {
      const spanM = Math.max(1e-6, endM - startM);
      const t = Math.max(0, Math.min(1, (targetM - startM) / spanM));
      const a = track[i];
      const b = track[i + 1];
      const lat = Number((a.lat + t * (b.lat - a.lat)).toFixed(6));
      const lon = Number((a.lon + t * (b.lon - a.lon)).toFixed(6));
      const tangent = toLocalMeters(b.lat, b.lon, a.lat, a.lon);
      const bearingRad = Math.atan2(tangent.x, tangent.y);
      const tangentBearingDeg = Number((((bearingRad * 180) / Math.PI + 360) % 360).toFixed(1));
      const perpAzimuthDeg = Number(((tangentBearingDeg + 90) % 360).toFixed(1));
      return { lat, lon, segIdx: i, tangentBearingDeg, perpAzimuthDeg };
    }
  }

  const lastIdx = track.length - 1;
  const a = track[lastIdx - 1];
  const b = track[lastIdx];
  const tangent = toLocalMeters(b.lat, b.lon, a.lat, a.lon);
  const tangentBearingDeg = Number(
    ((((Math.atan2(tangent.x, tangent.y) * 180) / Math.PI) + 360) % 360).toFixed(1)
  );
  return {
    lat: Number(b.lat.toFixed(6)),
    lon: Number(b.lon.toFixed(6)),
    segIdx: Math.max(0, lastIdx - 1),
    tangentBearingDeg,
    perpAzimuthDeg: Number(((tangentBearingDeg + 90) % 360).toFixed(1)),
  };
}

/**
 * Encontra todas as passagens distintas da polilinha azul próximas a um ponto clicado,
 * permitindo suporte nativo a laços (1ª passagem vs 2ª passagem pelo mesmo cruzamento).
 */
export function findAllRoutePassagesNearPoint(
  track: TrackGeoPoint[],
  lat: number,
  lon: number,
  maxDistM = 65
): RoutePassageMatch[] {
  if (track.length < 2) return [];
  const cumM = buildCumulativeMeters(track);
  const totalTrackKm = Number(((cumM[cumM.length - 1] ?? 0) / 1000).toFixed(3));
  const cosLat = Math.max(0.2, Math.cos((lat * Math.PI) / 180));

  interface SegHit {
    segIdx: number;
    t: number;
    projLat: number;
    projLon: number;
    km: number;
    distM: number;
  }

  const allHits: SegHit[] = [];
  let globalBest: SegHit | null = null;

  for (let i = 0; i < track.length - 1; i += 1) {
    const a = track[i];
    const b = track[i + 1];
    const ax = a.lon * cosLat;
    const ay = a.lat;
    const bx = b.lon * cosLat;
    const by = b.lat;
    const px = lon * cosLat;
    const py = lat;
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    const t =
      lenSq > 1e-14 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq)) : 0;
    const projLat = a.lat + t * (b.lat - a.lat);
    const projLon = a.lon + t * (b.lon - a.lon);
    const distM = haversineMeters(lat, lon, projLat, projLon);
    const segMeters = cumM[i + 1] - cumM[i];
    const km = Number(((cumM[i] + segMeters * t) / 1000).toFixed(3));

    const hit: SegHit = {
      segIdx: i,
      t,
      projLat: Number(projLat.toFixed(6)),
      projLon: Number(projLon.toFixed(6)),
      km,
      distM,
    };

    if (!globalBest || distM < globalBest.distM) {
      globalBest = hit;
    }
    if (distM <= maxDistM) {
      allHits.push(hit);
    }
  }

  if (allHits.length === 0) {
    return globalBest ? [{ ...globalBest, passNumber: 1, totalTrackKm }] : [];
  }

  // Agrupa hits em passagens distintas: nova passagem quando a distância ao longo da rota
  // desde o grupo anterior for >= 0.120 km OU quando houve afastamento intermediário (> maxDistM * 1.7)
  const groups: SegHit[][] = [];
  for (const hit of allHits) {
    const lastGroup = groups[groups.length - 1];
    if (!lastGroup) {
      groups.push([hit]);
      continue;
    }
    const prevHit = lastGroup[lastGroup.length - 1];
    let leftCorridor = false;
    if (hit.segIdx > prevHit.segIdx + 1) {
      for (let s = prevHit.segIdx + 1; s < hit.segIdx; s += 1) {
        const pt = track[s];
        if (haversineMeters(lat, lon, pt.lat, pt.lon) > maxDistM * 1.7) {
          leftCorridor = true;
          break;
        }
      }
    }
    if (leftCorridor || hit.km - prevHit.km >= 0.12) {
      groups.push([hit]);
    } else {
      lastGroup.push(hit);
    }
  }

  return groups.map((group, idx) => {
    let best = group[0];
    for (const candidate of group) {
      if (candidate.distM < best.distM) {
        best = candidate;
      }
    }
    return {
      ...best,
      passNumber: idx + 1,
      totalTrackKm,
    };
  });
}

export function sortTulipasChronologically(list: RoadbookTulipa[]): RoadbookTulipa[] {
  return [...list].sort((a, b) => {
    const kmA = a.distanceAlongRouteKm ?? a.totalKm;
    const kmB = b.distanceAlongRouteKm ?? b.totalKm;
    if (Math.abs(kmA - kmB) >= 0.0005) {
      return kmA - kmB;
    }
    const idxA = a.routePointIndex ?? Number.MAX_SAFE_INTEGER;
    const idxB = b.routePointIndex ?? Number.MAX_SAFE_INTEGER;
    if (idxA !== idxB) return idxA - idxB;
    return (a.tulipa || 0) - (b.tulipa || 0);
  });
}

export interface AutoPcGeneratorOptions {
  intervalKm: number;
  onlyAverageSpeedV: boolean;
  replacePreviousAutoPcs: boolean;
  speedMode: RoadbookSpeedMode;
  defaultStageName: string;
  radiusM?: number;
}

export interface AutoPcGeneratorResult {
  tulipas: RoadbookTulipa[];
  generatedCount: number;
  skippedNonVCount: number;
  totalRouteKm: number;
}

/**
 * Gera PCs Secretos (ocultos no livro do competidor) ao longo da polilinha WGS-84
 * em intervalos exatos de KM, interpolando coordenada sobre a estrada, definindo corte
 * transversal perpendicular (90°) e recalculando tempos A, B e C em cascata.
 */
export function generateAutoSecretPcsAlongRoute(
  tulipas: RoadbookTulipa[],
  officialTrack: TrackGeoPoint[],
  options: AutoPcGeneratorOptions
): AutoPcGeneratorResult {
  const safeInterval = Math.max(0.1, Number(options.intervalKm) || 2.0);
  const trackSource: TrackGeoPoint[] =
    officialTrack.length >= 2
      ? officialTrack
      : tulipas
          .filter((t) => Number.isFinite(t.lat) && Number.isFinite(t.lon) && (t.lat !== 0 || t.lon !== 0))
          .map((t) => ({ lat: t.lat, lon: t.lon, km: t.totalKm }));

  const baseRaw = options.replacePreviousAutoPcs
    ? tulipas.filter(
        (t) => !t.isAutoPc && !(t.isHiddenSecretPc && (t.notes || '').startsWith('PC Secreto Auto'))
      )
    : [...tulipas];

  const baseList = calculateRoadbookIdealTimes(sortTulipasChronologically(baseRaw), options.speedMode);

  if (trackSource.length < 2) {
    return {
      tulipas: baseList,
      generatedCount: 0,
      skippedNonVCount: 0,
      totalRouteKm: baseList[baseList.length - 1]?.totalKm ?? 0,
    };
  }

  const cumM = buildCumulativeMeters(trackSource);
  const totalRouteKm = Number(((cumM[cumM.length - 1] ?? 0) / 1000).toFixed(3));
  const radiusM = Math.max(5, Math.min(200, options.radiusM ?? 15));

  const generatedPcs: RoadbookTulipa[] = [];
  let skippedNonVCount = 0;

  for (let step = 1; ; step += 1) {
    const targetKm = Number((step * safeInterval).toFixed(3));
    if (targetKm >= totalRouteKm - 0.015) break;

    let prevRef: RoadbookTulipa | undefined = baseList[0];
    for (const ref of baseList) {
      const refKm = ref.distanceAlongRouteKm ?? ref.totalKm;
      if (refKm <= targetKm + 0.0005) {
        prevRef = ref;
      }
    }

    const activeType = prevRef?.type === 'N' || prevRef?.type === 'D' ? prevRef.type : 'V';
    if (options.onlyAverageSpeedV && activeType !== 'V') {
      skippedNonVCount += 1;
      continue;
    }

    // Evita duplicar exatamente sobre outro PC manual já existente (< 12m) no mesmo trecho
    const hasNearbyManualPc = baseList.some((ref) => {
      if (!ref.isPc) return false;
      const refKm = ref.distanceAlongRouteKm ?? ref.totalKm;
      return Math.abs(refKm - targetKm) < 0.012;
    });
    if (hasNearbyManualPc) {
      continue;
    }

    const interp = interpolateCoordinateAlongRouteKm(trackSource, targetKm);
    if (!interp) continue;

    const avgA = prevRef?.avgSpeedKmhA ?? prevRef?.avgSpeedKmh ?? 45;
    const avgB =
      options.speedMode === 'single'
        ? avgA
        : prevRef?.avgSpeedKmhB ?? Math.max(20, avgA - 5);
    const avgC =
      options.speedMode === 'single'
        ? avgA
        : prevRef?.avgSpeedKmhC ?? Math.max(15, avgA - 10);

    generatedPcs.push({
      tulipa: baseList.length + generatedPcs.length + 1,
      type: activeType,
      section: prevRef?.section ?? 1,
      totalKm: targetKm,
      displayKm: targetKm,
      distanceAlongRouteKm: targetKm,
      routePointIndex: interp.segIdx,
      interKm: 0,
      lat: interp.lat,
      lon: interp.lon,
      cap: interp.tangentBearingDeg,
      idealTimeStr: '0:00:00.00',
      idealTimeMs: 0,
      speedMode: options.speedMode,
      avgSpeedKmh: avgA,
      avgSpeedKmhA: avgA,
      avgSpeedKmhB: avgB,
      avgSpeedKmhC: avgC,
      tdnMs: null,
      tdnMsA: null,
      tdnMsB: null,
      tdnMsC: null,
      tulipaIcon: 'straight',
      tulipaComposition: { baseSymbol: 'straight', stamps: [] },
      notes: `PC Secreto Auto (${targetKm.toFixed(2)} km)`,
      isPc: true,
      isHiddenSecretPc: true,
      isAutoPc: true,
      pcStageName: prevRef?.pcStageName || options.defaultStageName,
      pcRadiusM: radiusM,
      pcDiscardable: false,
      pcLineAngleDeg: 0, // 0° = corte transversal perpendicular exato (90°) sobre o segmento
    });
  }

  const merged = sortTulipasChronologically([...baseList, ...generatedPcs]);
  const cascaded = calculateRoadbookIdealTimes(merged, options.speedMode);

  return {
    tulipas: cascaded,
    generatedCount: generatedPcs.length,
    skippedNonVCount,
    totalRouteKm,
  };
}

export interface OsmIntersectionHint {
  lat: number;
  lon: number;
  km: number;
  inBearingDeg: number;
  outBearingDeg: number;
  roadNames: string[];
  /** Ângulos absolutos (bússola 0..360°) de todas as vias saindo deste nó */
  wayBearingsDeg: number[];
  /** Nome/ref da via de saída (a que o carro segue após o cruzamento). */
  exitRoadName?: string;
  /** Nome/ref da via de entrada (a que o carro vinha). */
  entryRoadName?: string;
  /** Nomes/refs das vias laterais que cruzam/entram neste ponto. */
  crossingRoadNames?: string[];
}

export interface OsmWayLite {
  id: number;
  name?: string;
  nodes: number[];
}

export interface OsmRoadQueryResult {
  hints: OsmIntersectionHint[];
  osmAvailable: boolean;
}

export interface AutoReferenceGeneratorOptions {
  speedMode: RoadbookSpeedMode;
  avgSpeedKmh: number;
  avgSpeedKmhB?: number;
  avgSpeedKmhC?: number;
  defaultStageName: string;
  odometerCalibrationFactor?: number;
  minDeflectionDeg?: number;
  minSpacingM?: number;
  osmIntersections?: OsmIntersectionHint[];
  osmAvailable?: boolean;
}

export interface AutoReferenceGeneratorResult {
  tulipas: RoadbookTulipa[];
  generatedCount: number;
  osmIntersectionsUsed: number;
  totalRouteKm: number;
  modeUsed: 'osm' | 'offline';
}

function normalizeSignedAngleDeg(deg: number): number {
  let d = ((deg + 180) % 360 + 360) % 360 - 180;
  if (d <= -180) d += 360;
  return d;
}

export function computeLocalBearingDeg(
  from: { lat: number; lon: number },
  to: { lat: number; lon: number }
): number {
  const m = toLocalMeters(to.lat, to.lon, from.lat, from.lon);
  return (((Math.atan2(m.x, m.y) * 180) / Math.PI) + 360) % 360;
}

interface SequentialOsmBBox {
  south: number;
  west: number;
  north: number;
  east: number;
}

function buildSequentialBoundingBoxes(
  track: TrackGeoPoint[],
  maxSpanDeg = 0.08,
  maxPointsPerBox = 260,
  padDeg = 0.0016
): SequentialOsmBBox[] {
  if (track.length === 0) return [];
  const boxes: SequentialOsmBBox[] = [];
  let minLat = track[0].lat;
  let maxLat = track[0].lat;
  let minLon = track[0].lon;
  let maxLon = track[0].lon;
  let count = 1;

  for (let i = 1; i < track.length; i += 1) {
    const pt = track[i];
    const nextMinLat = Math.min(minLat, pt.lat);
    const nextMaxLat = Math.max(maxLat, pt.lat);
    const nextMinLon = Math.min(minLon, pt.lon);
    const nextMaxLon = Math.max(maxLon, pt.lon);

    if (
      count >= maxPointsPerBox ||
      nextMaxLat - nextMinLat > maxSpanDeg ||
      nextMaxLon - nextMinLon > maxSpanDeg
    ) {
      boxes.push({
        south: Number((minLat - padDeg).toFixed(5)),
        west: Number((minLon - padDeg).toFixed(5)),
        north: Number((maxLat + padDeg).toFixed(5)),
        east: Number((maxLon + padDeg).toFixed(5)),
      });
      const prev = track[i - 1];
      minLat = Math.min(prev.lat, pt.lat);
      maxLat = Math.max(prev.lat, pt.lat);
      minLon = Math.min(prev.lon, pt.lon);
      maxLon = Math.max(prev.lon, pt.lon);
      count = 2;
    } else {
      minLat = nextMinLat;
      maxLat = nextMaxLat;
      minLon = nextMinLon;
      maxLon = nextMaxLon;
      count += 1;
    }
  }

  boxes.push({
    south: Number((minLat - padDeg).toFixed(5)),
    west: Number((minLon - padDeg).toFixed(5)),
    north: Number((maxLat + padDeg).toFixed(5)),
    east: Number((maxLon + padDeg).toFixed(5)),
  });
  return boxes;
}

function clusterBearingsDeg(bearings: number[], minSepDeg = 20): number[] {
  const unique: number[] = [];
  for (const b of bearings) {
    const norm = ((b % 360) + 360) % 360;
    if (!unique.some((u) => Math.abs(normalizeSignedAngleDeg(u - norm)) < minSepDeg)) {
      unique.push(norm);
    }
  }
  return unique;
}

async function fetchOverpassWithFallback(
  query: string,
  timeoutMs: number
): Promise<{
  elements?: Array<{
    type: 'node' | 'way';
    id: number;
    lat?: number;
    lon?: number;
    nodes?: number[];
    tags?: Record<string, string>;
  }>;
} | null> {
  const endpoints = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://lz4.overpass-api.de/api/interpreter',
    'https://overpass.openstreetmap.ru/api/interpreter',
  ];

  for (let round = 0; round < 2; round += 1) {
    for (const url of endpoints) {
      const ctrl = new AbortController();
      const timer =
        typeof window !== 'undefined'
          ? window.setTimeout(() => ctrl.abort(), timeoutMs)
          : undefined;
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
          body: `data=${encodeURIComponent(query)}`,
          signal: ctrl.signal,
        });
        if (res.ok) {
          return (await res.json()) as {
            elements?: Array<{
              type: 'node' | 'way';
              id: number;
              lat?: number;
              lon?: number;
              nodes?: number[];
              tags?: Record<string, string>;
            }>;
          };
        }
      } catch {
        // tenta próximo mirror
      } finally {
        if (timer !== undefined && typeof window !== 'undefined') {
          window.clearTimeout(timer);
        }
      }
    }
    if (round === 0) {
      await new Promise((resolve) => setTimeout(resolve, 650));
    }
  }
  return null;
}

function closestPointOnSegmentGeo(
  a: { lat: number; lon: number },
  b: { lat: number; lon: number },
  p: { lat: number; lon: number }
): { lat: number; lon: number; t: number; distM: number } {
  const cosLat = Math.max(0.2, Math.cos((p.lat * Math.PI) / 180));
  const ax = a.lon * cosLat;
  const ay = a.lat;
  const bx = b.lon * cosLat;
  const by = b.lat;
  const px = p.lon * cosLat;
  const py = p.lat;
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  const t = lenSq > 1e-14 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq)) : 0;
  const lat = a.lat + t * (b.lat - a.lat);
  const lon = a.lon + t * (b.lon - a.lon);
  return {
    lat,
    lon,
    t,
    distM: haversineMeters(p.lat, p.lon, lat, lon),
  };
}

function minDistToTrackCorridorM(
  lat: number,
  lon: number,
  track: TrackGeoPoint[],
  cumM: number[],
  minKm: number,
  maxKm: number
): number {
  let best = Number.POSITIVE_INFINITY;
  const p = { lat, lon };
  for (let i = 0; i < track.length - 1; i += 1) {
    const segStartKm = cumM[i] / 1000;
    const segEndKm = cumM[i + 1] / 1000;
    if (segEndKm < minKm || segStartKm > maxKm) continue;
    const proj = closestPointOnSegmentGeo(track[i], track[i + 1], p);
    if (proj.distM < best) {
      best = proj.distM;
    }
  }
  return best;
}

function closestPointOnRouteWindow(
  track: TrackGeoPoint[],
  cumM: number[],
  lat: number,
  lon: number,
  minKm: number,
  maxKm: number
): { km: number; projLat: number; projLon: number; distM: number; segIdx: number } | null {
  let bestDist = Number.POSITIVE_INFINITY;
  let best: { km: number; projLat: number; projLon: number; distM: number; segIdx: number } | null = null;
  const p = { lat, lon };

  for (let i = 0; i < track.length - 1; i += 1) {
    const segStartKm = cumM[i] / 1000;
    const segEndKm = cumM[i + 1] / 1000;
    if (segEndKm < minKm || segStartKm > maxKm) continue;
    const proj = closestPointOnSegmentGeo(track[i], track[i + 1], p);
    if (proj.distM < bestDist) {
      bestDist = proj.distM;
      const km = (cumM[i] + proj.t * (cumM[i + 1] - cumM[i])) / 1000;
      best = {
        km: Number(km.toFixed(3)),
        projLat: Number(proj.lat.toFixed(6)),
        projLon: Number(proj.lon.toFixed(6)),
        distM: proj.distM,
        segIdx: i,
      };
    }
  }
  return best;
}

function segmentToSegmentClosestGeo(
  rA: { lat: number; lon: number },
  rB: { lat: number; lon: number },
  sA: { lat: number; lon: number },
  sB: { lat: number; lon: number }
): {
  distM: number;
  rT: number;
  sT: number;
  rLat: number;
  rLon: number;
  sLat: number;
  sLon: number;
} {
  // 1. Verifica interseção geométrica exata 2D entre os segmentos R (rota) e S (via OSM)
  const p1 = { x: 0, y: 0 };
  const p2 = toLocalMeters(rB.lat, rB.lon, rA.lat, rA.lon);
  const q1 = toLocalMeters(sA.lat, sA.lon, rA.lat, rA.lon);
  const q2 = toLocalMeters(sB.lat, sB.lon, rA.lat, rA.lon);
  const rx = p2.x - p1.x;
  const ry = p2.y - p1.y;
  const sx = q2.x - q1.x;
  const sy = q2.y - q1.y;
  const denom = rx * sy - ry * sx;

  if (Math.abs(denom) > 1e-6) {
    const qpx = q1.x - p1.x;
    const qpy = q1.y - p1.y;
    const t = (qpx * sy - qpy * sx) / denom;
    const u = (qpx * ry - qpy * rx) / denom;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) {
      const hitLat = Number((rA.lat + t * (rB.lat - rA.lat)).toFixed(6));
      const hitLon = Number((rA.lon + t * (rB.lon - rA.lon)).toFixed(6));
      return {
        distM: 0,
        rT: t,
        sT: u,
        rLat: hitLat,
        rLon: hitLon,
        sLat: hitLat,
        sLon: hitLon,
      };
    }
  }

  // 2. Caso não se cruzem exatamente (ex.: T-junction com pequeno gap de nó), retorna a menor distância entre os dois segmentos
  const c1 = closestPointOnSegmentGeo(sA, sB, rA);
  let best = {
    distM: c1.distM,
    rT: 0,
    sT: c1.t,
    rLat: rA.lat,
    rLon: rA.lon,
    sLat: c1.lat,
    sLon: c1.lon,
  };

  const c2 = closestPointOnSegmentGeo(sA, sB, rB);
  if (c2.distM < best.distM) {
    best = {
      distM: c2.distM,
      rT: 1,
      sT: c2.t,
      rLat: rB.lat,
      rLon: rB.lon,
      sLat: c2.lat,
      sLon: c2.lon,
    };
  }

  const c3 = closestPointOnSegmentGeo(rA, rB, sA);
  if (c3.distM < best.distM) {
    best = {
      distM: c3.distM,
      rT: c3.t,
      sT: 0,
      rLat: c3.lat,
      rLon: c3.lon,
      sLat: sA.lat,
      sLon: sA.lon,
    };
  }

  const c4 = closestPointOnSegmentGeo(rA, rB, sB);
  if (c4.distM < best.distM) {
    best = {
      distM: c4.distM,
      rT: c4.t,
      sT: 1,
      rLat: c4.lat,
      rLon: c4.lon,
      sLat: sB.lat,
      sLon: sB.lon,
    };
  }

  return best;
}

function sampleWayPointAtDistanceM(
  wayNodes: number[],
  startNodeIdx: number,
  stepDir: -1 | 1,
  originCoord: { lat: number; lon: number },
  nodesById: Map<number, { lat: number; lon: number }>,
  targetDistM: number
): { lat: number; lon: number; walkedM: number } | null {
  let prevCoord = originCoord;
  let accM = 0;

  for (
    let idx = startNodeIdx + stepDir;
    idx >= 0 && idx < wayNodes.length;
    idx += stepDir
  ) {
    const nextCoord = nodesById.get(wayNodes[idx]);
    if (!nextCoord) continue;
    const segM = haversineMeters(prevCoord.lat, prevCoord.lon, nextCoord.lat, nextCoord.lon);
    if (accM + segM >= targetDistM && segM > 0.1) {
      const t = Math.max(0, Math.min(1, (targetDistM - accM) / segM));
      return {
        lat: prevCoord.lat + t * (nextCoord.lat - prevCoord.lat),
        lon: prevCoord.lon + t * (nextCoord.lon - prevCoord.lon),
        walkedM: targetDistM,
      };
    }
    accM += segM;
    prevCoord = nextCoord;
  }

  return accM > 0.5 ? { lat: prevCoord.lat, lon: prevCoord.lon, walkedM: accM } : null;
}

/**
 * Consulta todas as vias trafegáveis no corredor via Bounding Boxes em lotes (evitando HTTP 429)
 * e executa interseção/proximidade direta segmento-a-segmento (< 22m) entre a routePolyline e cada way[highway]:
 * 1) Amostra exatamente 18m, 30m e 45m ao longo do braço OSM para rejeitar 100% das curvas simples (braço que acompanha a rota);
 * 2) Aceita vias laterais/vicinais/bifurcações em Y (>= 15°) e continuações retas (±25°) em dobradas >= 40°;
 * 3) Deduplica apenas o mesmo cruzamento dentro de 12m.
 */
export async function fetchOsmRoadJunctionsAlongTrack(
  track: TrackGeoPoint[],
  timeoutMs = 18000
): Promise<OsmRoadQueryResult> {
  if (track.length < 2) return { hints: [], osmAvailable: false };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { hints: [], osmAvailable: false };
  }

  const cumM = buildCumulativeMeters(track);
  const totalMeters = cumM[cumM.length - 1] ?? 0;
  const totalKm = totalMeters / 1000;
  if (totalKm > 120) return { hints: [], osmAvailable: false };

  const bboxes = buildSequentialBoundingBoxes(track, 0.08, 260, 0.0024);
  const nodesById = new Map<number, { lat: number; lon: number }>();
  const waysById = new Map<number, { id: number; name?: string; nodes: number[] }>();
  let anyResponseOk = false;

  try {
    // Agrupa até 4 bounding boxes por requisição union Overpass para evitar HTTP 429 em rotas longas
    const batchSize = 4;
    for (let bIdx = 0; bIdx < bboxes.length; bIdx += batchSize) {
      const batch = bboxes.slice(bIdx, bIdx + batchSize);
      const unionClauses = batch
        .map(
          (box) =>
            `way["highway"]["highway"!~"^(footway|cycleway|steps|pedestrian|bridleway|corridor|construction|proposed)$"](${box.south},${box.west},${box.north},${box.east});`
        )
        .join('');
      const query = `[out:json][timeout:25][maxsize:33554432];(${unionClauses});(._;>;);out body qt;`;

      const json = await fetchOverpassWithFallback(query, timeoutMs);
      if (json) anyResponseOk = true;
      const elements = json?.elements || [];
      for (const el of elements) {
        if (el.type === 'node' && typeof el.lat === 'number' && typeof el.lon === 'number') {
          nodesById.set(el.id, { lat: el.lat, lon: el.lon });
        } else if (el.type === 'way' && Array.isArray(el.nodes) && el.nodes.length >= 2) {
          if (!waysById.has(el.id)) {
            waysById.set(el.id, {
              id: el.id,
              name: el.tags?.name || el.tags?.ref,
              nodes: el.nodes,
            });
          }
        }
      }
      if (bIdx + batchSize < bboxes.length) {
        await new Promise((resolve) => setTimeout(resolve, 350));
      }
    }

    const ways = Array.from(waysById.values());
    if (!anyResponseOk || ways.length === 0) {
      return { hints: [], osmAvailable: false };
    }

    interface OsmWaySegment {
      wayIdx: number;
      aIdx: number;
      bIdx: number;
      aCoord: { lat: number; lon: number };
      bCoord: { lat: number; lon: number };
      minLat: number;
      maxLat: number;
      minLon: number;
      maxLon: number;
      name?: string;
    }
    const allSegments: OsmWaySegment[] = [];

    ways.forEach((w, wayIdx) => {
      for (let s = 0; s < w.nodes.length - 1; s += 1) {
        const aCoord = nodesById.get(w.nodes[s]);
        const bCoord = nodesById.get(w.nodes[s + 1]);
        if (!aCoord || !bCoord) continue;
        allSegments.push({
          wayIdx,
          aIdx: s,
          bIdx: s + 1,
          aCoord,
          bCoord,
          minLat: Math.min(aCoord.lat, bCoord.lat),
          maxLat: Math.max(aCoord.lat, bCoord.lat),
          minLon: Math.min(aCoord.lon, bCoord.lon),
          maxLon: Math.max(aCoord.lon, bCoord.lon),
          name: w.name,
        });
      }
    });

    // Pré-calcula deflexão nos vértices da rota para detectar continuação reta e ancorar pinos na esquina real
    const sharpBendVertices: Array<{
      km: number;
      lat: number;
      lon: number;
      absTurnDeg: number;
    }> = [];
    for (let i = 1; i < track.length - 1; i += 1) {
      const vKm = cumM[i] / 1000;
      if (vKm <= 0.02 || vKm >= totalKm - 0.02) continue;
      const bPt = interpolateCoordinateAlongRouteKm(track, Math.max(0, vKm - 0.015));
      const fPt = interpolateCoordinateAlongRouteKm(track, Math.min(totalKm, vKm + 0.015));
      if (!bPt || !fPt) continue;
      const vIn = computeLocalBearingDeg(bPt, track[i]);
      const vOut = computeLocalBearingDeg(track[i], fPt);
      const vTurn = Math.abs(normalizeSignedAngleDeg(vOut - vIn));
      if (vTurn >= 40) {
        sharpBendVertices.push({
          km: Number(vKm.toFixed(3)),
          lat: Number(track[i].lat.toFixed(6)),
          lon: Number(track[i].lon.toFixed(6)),
          absTurnDeg: vTurn,
        });
      }
    }

    const rawHints: OsmIntersectionHint[] = [];
    const latPad = 0.00032; // ~35m
    const lonPad = 0.00042;

    // Interseção/proximidade direta (< 22m) entre cada segmento da routePolyline e os segmentos das vias OSM
    for (let rIdx = 0; rIdx < track.length - 1; rIdx += 1) {
      const rA = track[rIdx];
      const rB = track[rIdx + 1];
      const segMinLat = Math.min(rA.lat, rB.lat) - latPad;
      const segMaxLat = Math.max(rA.lat, rB.lat) + latPad;
      const segMinLon = Math.min(rA.lon, rB.lon) - lonPad;
      const segMaxLon = Math.max(rA.lon, rB.lon) + lonPad;

      for (const seg of allSegments) {
        if (
          seg.maxLat < segMinLat ||
          seg.minLat > segMaxLat ||
          seg.maxLon < segMinLon ||
          seg.minLon > segMaxLon
        ) {
          continue;
        }

        const closest = segmentToSegmentClosestGeo(rA, rB, seg.aCoord, seg.bCoord);
        if (closest.distM >= 30) continue;

        let hitKm = Number(
          ((cumM[rIdx] + closest.rT * (cumM[rIdx + 1] - cumM[rIdx])) / 1000).toFixed(3)
        );
        if (hitKm <= 0.02 || hitKm >= totalKm - 0.02) continue;

        // Se a interseção ocorreu a <= 18m de uma dobrada >= 40°, ancora a referência exatamente no vértice da esquina
        let hitLat = Number(closest.rLat.toFixed(6));
        let hitLon = Number(closest.rLon.toFixed(6));
        let nearbySharpBend: (typeof sharpBendVertices)[number] | null = null;
        for (const sb of sharpBendVertices) {
          const dkM = Math.abs(sb.km - hitKm) * 1000;
          if (dkM <= 20 && (!nearbySharpBend || sb.absTurnDeg > nearbySharpBend.absTurnDeg)) {
            nearbySharpBend = sb;
          }
        }
        if (nearbySharpBend && Math.abs(nearbySharpBend.km - hitKm) * 1000 <= 16) {
          hitKm = nearbySharpBend.km;
          hitLat = nearbySharpBend.lat;
          hitLon = nearbySharpBend.lon;
        }

        const backPt = interpolateCoordinateAlongRouteKm(track, Math.max(0, hitKm - 0.015));
        const fwdPt = interpolateCoordinateAlongRouteKm(track, Math.min(totalKm, hitKm + 0.015));
        const curPt = interpolateCoordinateAlongRouteKm(track, hitKm);
        if (!backPt || !fwdPt || !curPt) continue;

        const inBearingDeg = computeLocalBearingDeg(backPt, curPt);
        const outBearingDeg = computeLocalBearingDeg(curPt, fwdPt);
        const originCompass = (inBearingDeg + 180) % 360;
        const localAbsTurn = Math.abs(normalizeSignedAngleDeg(outBearingDeg - inBearingDeg));
        const effectiveAbsTurnDeg = Math.max(localAbsTurn, nearbySharpBend?.absTurnDeg ?? 0);

        const proj = { lat: closest.sLat, lon: closest.sLon };
        const w = ways[seg.wayIdx];
        const distToA = haversineMeters(proj.lat, proj.lon, seg.aCoord.lat, seg.aCoord.lon);
        const distToB = haversineMeters(proj.lat, proj.lon, seg.bCoord.lat, seg.bCoord.lon);

        interface WayArmSample {
          dirCoord: { lat: number; lon: number };
          midCoord: { lat: number; lon: number; walkedM: number };
          farCoord: { lat: number; lon: number; walkedM: number };
        }
        const armChecks: WayArmSample[] = [];

        if (distToA >= 3 || seg.aIdx > 0) {
          const startIdx = distToA >= 3 ? seg.aIdx + 1 : seg.aIdx;
          const dirCoord = sampleWayPointAtDistanceM(w.nodes, startIdx, -1, proj, nodesById, 12);
          const midCoord = sampleWayPointAtDistanceM(w.nodes, startIdx, -1, proj, nodesById, 22);
          const farCoord = sampleWayPointAtDistanceM(w.nodes, startIdx, -1, proj, nodesById, 34);
          if (dirCoord && midCoord && farCoord) {
            armChecks.push({ dirCoord, midCoord, farCoord });
          }
        }

        if (distToB >= 3 || seg.bIdx < w.nodes.length - 1) {
          const startIdx = distToB >= 3 ? seg.bIdx - 1 : seg.bIdx;
          const dirCoord = sampleWayPointAtDistanceM(w.nodes, startIdx, 1, proj, nodesById, 12);
          const midCoord = sampleWayPointAtDistanceM(w.nodes, startIdx, 1, proj, nodesById, 22);
          const farCoord = sampleWayPointAtDistanceM(w.nodes, startIdx, 1, proj, nodesById, 34);
          if (dirCoord && midCoord && farCoord) {
            armChecks.push({ dirCoord, midCoord, farCoord });
          }
        }

        const acceptedArms: number[] = [];
        for (const arm of armChecks) {
          if (arm.farCoord.walkedM < 8) continue;

          // Verifica em janela ampla (±300m) se o braço OSM realmente diverge da polilinha da rota ou se é a própria estrada curvando
          const midDistToTrack = minDistToTrackCorridorM(
            arm.midCoord.lat,
            arm.midCoord.lon,
            track,
            cumM,
            Math.max(0, hitKm - 0.30),
            Math.min(totalKm, hitKm + 0.30)
          );
          const farDistToTrack = minDistToTrackCorridorM(
            arm.farCoord.lat,
            arm.farCoord.lon,
            track,
            cumM,
            Math.max(0, hitKm - 0.30),
            Math.min(totalKm, hitKm + 0.30)
          );
          if (
            midDistToTrack <= Math.min(4, arm.midCoord.walkedM * 0.2) ||
            farDistToTrack <= Math.min(5, arm.farCoord.walkedM * 0.2)
          ) {
            continue;
          }

          const armBearing = computeLocalBearingDeg(proj, arm.dirCoord);
          const distFromExit = Math.abs(normalizeSignedAngleDeg(armBearing - outBearingDeg));
          const distFromOrigin = Math.abs(normalizeSignedAngleDeg(armBearing - originCompass));
          if (distFromExit < 12 || distFromOrigin < 14) continue;

          const relToIn = Math.abs(normalizeSignedAngleDeg(armBearing - inBearingDeg));
          const relToOut = Math.abs(normalizeSignedAngleDeg(armBearing - outBearingDeg));
          const isSideRoadAngle =
            (relToIn >= 12 && relToIn <= 165) || (relToOut >= 12 && relToOut <= 165);
          const isStraightContinuation = effectiveAbsTurnDeg >= 40 && relToIn <= 25;

          if (isSideRoadAngle || isStraightContinuation) {
            acceptedArms.push(armBearing);
          }
        }

        if (acceptedArms.length === 0) continue;

        const wayBearingsDeg = clusterBearingsDeg(
          [(inBearingDeg + 180) % 360, outBearingDeg, ...acceptedArms],
          20
        );
        if (wayBearingsDeg.length < 3) continue;

        const existing = rawHints.find(
          (h) =>
            Math.abs(h.km - hitKm) * 1000 <= 12 &&
            haversineMeters(h.lat, h.lon, hitLat, hitLon) <= 12
        );
        if (existing) {
          existing.wayBearingsDeg = clusterBearingsDeg(
            [...existing.wayBearingsDeg, ...acceptedArms],
            18
          );
          if (seg.name && !existing.roadNames.includes(seg.name)) {
            existing.roadNames.push(seg.name);
          }
        } else {
          rawHints.push({
            lat: hitLat,
            lon: hitLon,
            km: hitKm,
            inBearingDeg,
            outBearingDeg,
            roadNames: seg.name ? [seg.name] : [],
            wayBearingsDeg,
          });
        }
      }
    }

    // Deduplica apenas detecções finais do mesmo cruzamento dentro de 12 metros
    rawHints.sort((a, b) => a.km - b.km);
    const hints: OsmIntersectionHint[] = [];
    for (const h of rawHints) {
      const sameCorner = hints.find(
        (ex) =>
          Math.abs(ex.km - h.km) * 1000 <= 12 &&
          haversineMeters(ex.lat, ex.lon, h.lat, h.lon) <= 12
      );
      if (sameCorner) {
        sameCorner.wayBearingsDeg = clusterBearingsDeg(
          [...sameCorner.wayBearingsDeg, ...h.wayBearingsDeg],
          18
        );
        const mergedNames = new Set([...sameCorner.roadNames, ...h.roadNames]);
        sameCorner.roadNames = Array.from(mergedNames);
      } else {
        hints.push({ ...h });
      }
    }

    // Nós compartilhados: garante referência em TODA entrada/cruzamento,
    // inclusive seguir em frente cruzando outra rua.
    const nodeHints = detectOsmNodeJunctionHints(track, ways, nodesById);
    for (const nh of nodeHints) {
      const sameCorner = hints.find(
        (ex) =>
          Math.abs(ex.km - nh.km) * 1000 <= 15 &&
          haversineMeters(ex.lat, ex.lon, nh.lat, nh.lon) <= 20
      );
      if (sameCorner) {
        sameCorner.wayBearingsDeg = clusterBearingsDeg(
          [...sameCorner.wayBearingsDeg, ...nh.wayBearingsDeg],
          18
        );
        sameCorner.exitRoadName = sameCorner.exitRoadName || nh.exitRoadName;
        sameCorner.entryRoadName = sameCorner.entryRoadName || nh.entryRoadName;
        sameCorner.crossingRoadNames =
          sameCorner.crossingRoadNames || nh.crossingRoadNames;
        sameCorner.roadNames = Array.from(
          new Set([...sameCorner.roadNames, ...nh.roadNames])
        );
      } else {
        hints.push(nh);
      }
    }
    hints.sort((a, b) => a.km - b.km);
    enrichOsmHintRoadNames(hints, ways, nodesById);

    return { hints, osmAvailable: true };
  } catch {
    return { hints: [], osmAvailable: false };
  }
}

export async function fetchOsmRoadIntersectionsAlongTrack(
  track: TrackGeoPoint[],
  timeoutMs = 8500
): Promise<OsmIntersectionHint[]> {
  const res = await fetchOsmRoadJunctionsAlongTrack(track, timeoutMs);
  return res.hints;
}

interface OsmNodeArm {
  bearingDeg: number;
  name?: string;
}

/** Braços (direções + nome da via) que saem de cada nó OSM. */
function buildOsmNodeArms(
  ways: OsmWayLite[],
  nodesById: Map<number, { lat: number; lon: number }>
): Map<number, OsmNodeArm[]> {
  const armsByNode = new Map<number, OsmNodeArm[]>();
  const pushArm = (nodeId: number, arm: OsmNodeArm) => {
    const list = armsByNode.get(nodeId) || [];
    list.push(arm);
    armsByNode.set(nodeId, list);
  };
  for (const way of ways) {
    for (let s = 0; s < way.nodes.length - 1; s += 1) {
      const aId = way.nodes[s];
      const bId = way.nodes[s + 1];
      const a = nodesById.get(aId);
      const b = nodesById.get(bId);
      if (!a || !b) continue;
      // Amostra a ~15 m do nó para o rumo do braço não sofrer com vértice curto.
      const sampleFrom = (from: { lat: number; lon: number }, startIdx: number, dir: -1 | 1) =>
        sampleWayPointAtDistanceM(way.nodes, startIdx, dir, from, nodesById, 15) || from;
      const fromA = sampleFrom(a, s, 1);
      const fromB = sampleFrom(b, s + 1, -1);
      if (haversineMeters(a.lat, a.lon, fromA.lat, fromA.lon) > 3) {
        pushArm(aId, { bearingDeg: computeLocalBearingDeg(a, fromA), name: way.name });
      }
      if (haversineMeters(b.lat, b.lon, fromB.lat, fromB.lon) > 3) {
        pushArm(bId, { bearingDeg: computeLocalBearingDeg(b, fromB), name: way.name });
      }
    }
  }
  return armsByNode;
}

function classifyHintRoadNames(
  hint: OsmIntersectionHint,
  arms: OsmNodeArm[]
): void {
  const originCompass = (hint.inBearingDeg + 180) % 360;
  let bestExit: { diff: number; name?: string } | null = null;
  let bestEntry: { diff: number; name?: string } | null = null;
  const crossing: string[] = [];
  for (const arm of arms) {
    const diffExit = Math.abs(normalizeSignedAngleDeg(arm.bearingDeg - hint.outBearingDeg));
    const diffEntry = Math.abs(normalizeSignedAngleDeg(arm.bearingDeg - originCompass));
    if (diffExit <= 32 && (!bestExit || diffExit < bestExit.diff)) {
      bestExit = { diff: diffExit, name: arm.name };
    }
    if (diffEntry <= 32 && (!bestEntry || diffEntry < bestEntry.diff)) {
      bestEntry = { diff: diffEntry, name: arm.name };
    }
    if (diffExit > 32 && diffEntry > 32 && arm.name && !crossing.includes(arm.name)) {
      crossing.push(arm.name);
    }
  }
  if (bestExit?.name) hint.exitRoadName = bestExit.name;
  if (bestEntry?.name) hint.entryRoadName = bestEntry.name;
  const crossingClean = crossing.filter(
    (n) => n !== hint.exitRoadName && n !== hint.entryRoadName
  );
  if (crossingClean.length > 0) hint.crossingRoadNames = crossingClean;
  const allNames = new Set([
    ...hint.roadNames,
    ...(hint.exitRoadName ? [hint.exitRoadName] : []),
    ...(hint.entryRoadName ? [hint.entryRoadName] : []),
    ...crossingClean,
  ]);
  hint.roadNames = Array.from(allNames);
}

/**
 * Preenche exit/entry/crossingRoadNames de cada hint a partir dos braços do
 * nó OSM mais próximo (≤ 25 m). É o que permite escrever "Em frente na Rua
 * São Paulo · cruza Rua Bento Gonçalves" / "Dobrar à esquerda na ERS-211".
 */
export function enrichOsmHintRoadNames(
  hints: OsmIntersectionHint[],
  ways: OsmWayLite[],
  nodesById: Map<number, { lat: number; lon: number }>
): OsmIntersectionHint[] {
  if (hints.length === 0 || ways.length === 0) return hints;
  const armsByNode = buildOsmNodeArms(ways, nodesById);
  for (const hint of hints) {
    let bestNodeId: number | null = null;
    let bestDist = 25;
    for (const [nodeId, arms] of armsByNode) {
      if (arms.length < 3) continue;
      const coord = nodesById.get(nodeId);
      if (!coord) continue;
      const d = haversineMeters(hint.lat, hint.lon, coord.lat, coord.lon);
      if (d < bestDist) {
        bestDist = d;
        bestNodeId = nodeId;
      }
    }
    if (bestNodeId !== null) {
      classifyHintRoadNames(hint, armsByNode.get(bestNodeId) || []);
    }
  }
  return hints;
}

/**
 * Detecção por nó compartilhado: todo nó OSM onde vias se encontram
 * (cruzamento/entrada) a ≤ 25 m da rota vira referência — inclusive quando
 * a rota segue EM FRENTE cruzando outra rua, caso que a detecção por
 * segmento às vezes perdia. Função pura (testável sem rede).
 */
export function detectOsmNodeJunctionHints(
  track: TrackGeoPoint[],
  ways: OsmWayLite[],
  nodesById: Map<number, { lat: number; lon: number }>
): OsmIntersectionHint[] {
  if (track.length < 2 || ways.length === 0) return [];
  const cumM = buildCumulativeMeters(track);
  const totalKm = (cumM[cumM.length - 1] ?? 0) / 1000;
  const armsByNode = buildOsmNodeArms(ways, nodesById);
  const hints: OsmIntersectionHint[] = [];

  for (const [nodeId, arms] of armsByNode) {
    if (arms.length < 3) continue;
    const coord = nodesById.get(nodeId);
    if (!coord) continue;
    const closest = closestPointOnRouteWindow(track, cumM, coord.lat, coord.lon, 0, totalKm);
    if (!closest || closest.distM > 25) continue;
    const hitKm = closest.km;
    if (hitKm <= 0.02 || hitKm >= totalKm - 0.02) continue;

    const backPt = interpolateCoordinateAlongRouteKm(track, Math.max(0, hitKm - 0.015));
    const fwdPt = interpolateCoordinateAlongRouteKm(track, Math.min(totalKm, hitKm + 0.015));
    const curPt = interpolateCoordinateAlongRouteKm(track, hitKm);
    if (!backPt || !fwdPt || !curPt) continue;
    const inBearingDeg = computeLocalBearingDeg(backPt, curPt);
    const outBearingDeg = computeLocalBearingDeg(curPt, fwdPt);
    const originCompass = (inBearingDeg + 180) % 360;

    // Precisa existir braço lateral real (entrada/cruzamento), não só a
    // própria via da rota passando pelo nó.
    const sideArms = arms.filter((arm) => {
      const diffExit = Math.abs(normalizeSignedAngleDeg(arm.bearingDeg - outBearingDeg));
      const diffOrigin = Math.abs(normalizeSignedAngleDeg(arm.bearingDeg - originCompass));
      return diffExit > 18 && diffOrigin > 18;
    });
    if (sideArms.length === 0) continue;

    const hint: OsmIntersectionHint = {
      lat: Number(curPt.lat.toFixed(6)),
      lon: Number(curPt.lon.toFixed(6)),
      km: hitKm,
      inBearingDeg,
      outBearingDeg,
      roadNames: [],
      wayBearingsDeg: clusterBearingsDeg(arms.map((a) => a.bearingDeg), 18),
    };
    classifyHintRoadNames(hint, arms);
    hints.push(hint);
  }

  hints.sort((a, b) => a.km - b.km);
  return hints;
}

/**
 * Fallback geométrico offline/laço: verifica se outro trecho da própria linha azul passa
 * colinear à continuação da via (frente da chegada ou reverso da saída -> ex: retorno em T).
 */
function detectSelfRouteJunctionBranchAngles(
  track: TrackGeoPoint[],
  cumM: number[],
  turnKm: number,
  turnLat: number,
  turnLon: number,
  inBearingDeg: number,
  outBearingDeg: number
): number[] {
  const detectedRelAngles: number[] = [];
  const reverseOutBearing = (outBearingDeg + 180) % 360;
  const cosLat = Math.max(0.2, Math.cos((turnLat * Math.PI) / 180));

  for (let i = 0; i < track.length - 1; i += 1) {
    const a = track[i];
    const b = track[i + 1];
    const segMidKm = ((cumM[i] + cumM[i + 1]) * 0.5) / 1000;
    if (Math.abs(segMidKm - turnKm) < 0.085) continue;

    const ax = a.lon * cosLat;
    const ay = a.lat;
    const bx = b.lon * cosLat;
    const by = b.lat;
    const px = turnLon * cosLat;
    const py = turnLat;
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    const t =
      lenSq > 1e-14 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq)) : 0;
    const closestLat = a.lat + t * (b.lat - a.lat);
    const closestLon = a.lon + t * (b.lon - a.lon);
    const distM = haversineMeters(turnLat, turnLon, closestLat, closestLon);
    if (distM < 6 || distM > 85) continue;

    const toSegBearing = computeLocalBearingDeg(
      { lat: turnLat, lon: turnLon },
      { lat: closestLat, lon: closestLon }
    );
    const segBearing = computeLocalBearingDeg(a, b);
    const segAligned =
      Math.abs(normalizeSignedAngleDeg(segBearing - toSegBearing)) <= 32 ||
      Math.abs(normalizeSignedAngleDeg((segBearing + 180) % 360 - toSegBearing)) <= 32;
    if (!segAligned) continue;

    const matchesReverseOut =
      Math.abs(normalizeSignedAngleDeg(toSegBearing - reverseOutBearing)) <= 30;
    const matchesStraightIn =
      Math.abs(normalizeSignedAngleDeg(toSegBearing - inBearingDeg)) <= 24;

    if (matchesReverseOut || matchesStraightIn) {
      detectedRelAngles.push(normalizeSignedAngleDeg(toSegBearing - inBearingDeg));
    }
  }

  return detectedRelAngles;
}

interface SelfRouteCrossingEvent {
  km: number;
  lat: number;
  lon: number;
  segIdx: number;
  inBearingDeg: number;
  outBearingDeg: number;
  crossingWayBearingsDeg: number[];
}

/**
 * Detecta cruzamentos em X e sobreposições reais da própria linha azul (quando a rota cruza a si mesma).
 */
function detectSelfRouteCrossings(
  track: TrackGeoPoint[],
  cumM: number[],
  totalRouteKm: number
): SelfRouteCrossingEvent[] {
  const crossings: SelfRouteCrossingEvent[] = [];
  if (track.length < 4) return crossings;

  const refLat = track[0].lat;
  const pushAtKm = (km: number, segIdx: number, otherBearings: number[]) => {
    if (km <= 0.02 || km >= totalRouteKm - 0.02) return;
    const backPt = interpolateCoordinateAlongRouteKm(track, Math.max(0, km - 0.015));
    const fwdPt = interpolateCoordinateAlongRouteKm(track, Math.min(totalRouteKm, km + 0.015));
    const curPt = interpolateCoordinateAlongRouteKm(track, km);
    if (!backPt || !fwdPt || !curPt) return;
    crossings.push({
      km: Number(km.toFixed(3)),
      lat: curPt.lat,
      lon: curPt.lon,
      segIdx,
      inBearingDeg: computeLocalBearingDeg(backPt, curPt),
      outBearingDeg: computeLocalBearingDeg(curPt, fwdPt),
      crossingWayBearingsDeg: otherBearings,
    });
  };

  for (let i = 0; i < track.length - 1; i += 1) {
    const a1 = track[i];
    const a2 = track[i + 1];
    const kmAStart = cumM[i] / 1000;
    const kmASpan = (cumM[i + 1] - cumM[i]) / 1000;

    for (let j = i + 2; j < track.length - 1; j += 1) {
      const kmBStart = cumM[j] / 1000;
      if (kmBStart - (kmAStart + kmASpan) < 0.08) continue;

      const b1 = track[j];
      const b2 = track[j + 1];
      if (haversineMeters(a1.lat, a1.lon, b1.lat, b1.lon) > 2500) continue;

      const p1 = { x: 0, y: 0 };
      const p2 = toLocalMeters(a2.lat, a2.lon, a1.lat, a1.lon);
      const q1 = toLocalMeters(b1.lat, b1.lon, a1.lat, a1.lon);
      const q2 = toLocalMeters(b2.lat, b2.lon, a1.lat, a1.lon);

      const rx = p2.x - p1.x;
      const ry = p2.y - p1.y;
      const sx = q2.x - q1.x;
      const sy = q2.y - q1.y;
      const denom = rx * sy - ry * sx;
      if (Math.abs(denom) < 1e-6) continue;

      const qpx = q1.x - p1.x;
      const qpy = q1.y - p1.y;
      const t = (qpx * sy - qpy * sx) / denom;
      const u = (qpx * ry - qpy * rx) / denom;
      if (t >= 0 && t <= 1 && u >= 0 && u <= 1) {
        const kmBSpan = (cumM[j + 1] - cumM[j]) / 1000;
        const hitKmA = kmAStart + kmASpan * t;
        const hitKmB = kmBStart + kmBSpan * u;
        const bearA = computeLocalBearingDeg(a1, a2);
        const bearB = computeLocalBearingDeg(b1, b2);
        pushAtKm(hitKmA, i, [bearB, (bearB + 180) % 360]);
        pushAtKm(hitKmB, j, [bearA, (bearA + 180) % 360]);
      }
    }
  }
  void refLat;
  return crossings;
}

function snapSecondaryBranchAngle(rawAngle: number): number {
  const clamped = Math.max(-150, Math.min(150, rawAngle));
  if (Math.abs(clamped) <= 16) return 0;
  if (clamped >= 76 && clamped <= 104) return 90;
  if (clamped <= -76 && clamped >= -104) return -90;
  return Math.round(clamped / 5) * 5;
}

function roadPreposition(name: string): string {
  return /^(caminho|acesso|contorno|anel|viaduto|trecho|ramal)\b/i.test(name.trim())
    ? 'no'
    : 'na';
}

function classifyTurnFromAngles(
  signedTurnDeg: number,
  branchAnglesDeg: number[],
  roadNames?: { exitRoadName?: string; crossingRoadName?: string }
): {
  icon: TulipaIconKind;
  exitAngleDeg: number;
  branches: TulipaStraightBranch[];
  notes: string;
} {
  const clampedExit = Math.max(-150, Math.min(150, Math.round(signedTurnDeg)));
  const absTurn = Math.abs(clampedExit);
  const exitRoadName = roadNames?.exitRoadName?.trim() || undefined;
  const crossingRoadName =
    roadNames?.crossingRoadName?.trim() && roadNames.crossingRoadName.trim() !== exitRoadName
      ? roadNames.crossingRoadName.trim()
      : undefined;
  const crossingSuffix = crossingRoadName ? ` · cruza ${crossingRoadName}` : '';

  // Remove ramos cinzas que coincidam com a saída da seta preta ou com a origem (sul ±180°)
  const uniqueBranchAngles: number[] = [];
  for (const rawAngle of branchAnglesDeg) {
    const a = snapSecondaryBranchAngle(rawAngle);
    if (Math.abs(a) >= 152) continue;
    if (Math.abs(normalizeSignedAngleDeg(a - clampedExit)) < 24) continue;
    if (uniqueBranchAngles.some((u) => Math.abs(normalizeSignedAngleDeg(u - a)) < 24)) continue;
    uniqueBranchAngles.push(a);
  }

  const branches: TulipaStraightBranch[] = uniqueBranchAngles.slice(0, 3).map((angleDeg, idx) => ({
    id: `auto_br_${idx}_${angleDeg}`,
    kind: 'alt',
    position: 'cross',
    angleDeg,
  }));

  if (absTurn < 20) {
    const hasLeft = branches.some((b) => b.angleDeg <= -30 && b.angleDeg >= -140);
    const hasRight = branches.some((b) => b.angleDeg >= 30 && b.angleDeg <= 140);
    const icon: TulipaIconKind =
      hasLeft && hasRight
        ? 'crossroads'
        : hasRight
          ? 'secondary_right'
          : hasLeft
            ? 'secondary_left'
            : 'straight';
    if (exitRoadName) {
      return {
        icon,
        exitAngleDeg: 0,
        branches,
        notes: `Em frente ${roadPreposition(exitRoadName)} ${exitRoadName}${crossingSuffix}`,
      };
    }
    const detail =
      hasLeft && hasRight
        ? 'Cruzamento'
        : hasRight
          ? 'Entrada à direita'
          : hasLeft
            ? 'Entrada à esquerda'
            : 'Entroncamento';
    return {
      icon,
      exitAngleDeg: 0,
      branches,
      notes: `Em frente · ${detail}${crossingSuffix}`,
    };
  }

  const isRight = clampedExit > 0;
  const hasStraightBranch = branches.some((b) => Math.abs(b.angleDeg) <= 18);
  const isTJunction =
    branches.length === 1 &&
    absTurn >= 55 &&
    Math.abs(branches[0].angleDeg) >= 55 &&
    Math.sign(branches[0].angleDeg) !== Math.sign(clampedExit);

  let icon: TulipaIconKind;
  let baseDesc: string;

  if (branches.length === 0) {
    // Fonte B (Geometria da própria linha azul >= 52° sem cobertura OSM de via lateral)
    if (absTurn < 68) {
      icon = isRight ? 'slight_right' : 'slight_left';
      baseDesc = isRight
        ? `Dobra à direita 45° (${absTurn}°)`
        : `Dobra à esquerda 45° (${absTurn}°)`;
    } else if (absTurn < 118) {
      icon = isRight ? 'right' : 'left';
      baseDesc = isRight
        ? `Entra à direita 90° (${absTurn}°)`
        : `Entra à esquerda 90° (${absTurn}°)`;
    } else {
      icon = isRight ? 'sharp_right' : 'sharp_left';
      baseDesc = isRight
        ? `Cotovelo à direita (${absTurn}°)`
        : `Cotovelo à esquerda (${absTurn}°)`;
    }
  } else if (hasStraightBranch) {
    icon = isRight ? 'right' : 'left';
    baseDesc = isRight
      ? `Deixa principal à direita (${absTurn}°)`
      : `Deixa principal à esquerda (${absTurn}°)`;
  } else if (isTJunction) {
    icon = isRight ? 't_right' : 't_left';
    baseDesc = isRight
      ? `Entra à direita em T (${absTurn}°)`
      : `Entra à esquerda em T (${absTurn}°)`;
  } else if (absTurn < 60) {
    icon = isRight ? 'fork_right' : 'fork_left';
    baseDesc = isRight
      ? `Bifurcação à direita (${absTurn}°)`
      : `Bifurcação à esquerda (${absTurn}°)`;
  } else if (absTurn < 118) {
    icon = isRight ? 'right' : 'left';
    baseDesc = isRight
      ? `Entra à direita (${absTurn}°)`
      : `Entra à esquerda (${absTurn}°)`;
  } else {
    icon = isRight ? 'sharp_right' : 'sharp_left';
    baseDesc = isRight
      ? `Cotovelo à direita (${absTurn}°)`
      : `Cotovelo à esquerda (${absTurn}°)`;
  }

  return {
    icon,
    exitAngleDeg: clampedExit,
    branches,
    notes: exitRoadName
      ? `Dobrar à ${isRight ? 'direita' : 'esquerda'} ${roadPreposition(exitRoadName)} ${exitRoadName} (${absTurn}°)${crossingSuffix}`
      : `${baseDesc}${crossingSuffix}`,
  };
}

/**
 * Gera referências EXCLUSIVAMENTE onde existe cruzamento/entroncamento real de vias (OSM ou laço da própria linha),
 * jamais criando tulipas por simples curva da linha azul.
 */
export function generateAutoReferencesFromRoute(
  officialTrack: TrackGeoPoint[],
  existingTulipas: RoadbookTulipa[],
  options: AutoReferenceGeneratorOptions
): AutoReferenceGeneratorResult {
  const osmHints = options.osmIntersections || [];
  const osmAvailable = options.osmAvailable ?? osmHints.length > 0;
  const modeUsed: 'osm' | 'offline' = osmAvailable ? 'osm' : 'offline';

  if (officialTrack.length < 2) {
    return {
      tulipas: existingTulipas,
      generatedCount: 0,
      osmIntersectionsUsed: 0,
      totalRouteKm: existingTulipas[existingTulipas.length - 1]?.totalKm ?? 0,
      modeUsed,
    };
  }

  const odoFactor =
    Number.isFinite(options.odometerCalibrationFactor) &&
    (options.odometerCalibrationFactor ?? 0) > 0
      ? (options.odometerCalibrationFactor as number)
      : 1;
  const cumM = buildCumulativeMeters(officialTrack);
  const totalMeters = cumM[cumM.length - 1] ?? 0;
  const totalRouteKm = Number(((totalMeters * odoFactor) / 1000).toFixed(3));
  const rawTotalRouteKm = totalMeters / 1000;
  const scaleKm = (rawKm: number) => Number((rawKm * odoFactor).toFixed(3));
  // Deduplica apenas detecções do mesmo cruzamento dentro de 12m, preservando esquinas distintas e entradas rurais
  const sameCornerDedupM = Math.max(0, options.minSpacingM ?? 12);

  // Preserva PCs existentes para não perder marcações de cronometragem já colocadas
  const preservedPcs = existingTulipas.filter((t) => Boolean(t.isPc));
  const firstRef = existingTulipas[0];

  const baseAvgA = Math.max(10, options.avgSpeedKmh || firstRef?.avgSpeedKmhA || firstRef?.avgSpeedKmh || 45);
  const baseAvgB =
    options.speedMode === 'single'
      ? baseAvgA
      : Math.max(10, options.avgSpeedKmhB ?? firstRef?.avgSpeedKmhB ?? Math.max(20, baseAvgA - 5));
  const baseAvgC =
    options.speedMode === 'single'
      ? baseAvgA
      : Math.max(10, options.avgSpeedKmhC ?? firstRef?.avgSpeedKmhC ?? Math.max(15, baseAvgA - 10));

  interface JunctionEventCandidate {
    km: number;
    lat: number;
    lon: number;
    segIdx: number;
    inBearingDeg: number;
    outBearingDeg: number;
    signedTurnDeg: number;
    absTurnDeg: number;
    osmHint?: OsmIntersectionHint;
    extraCompassBearings: number[];
    isSelfLoopOrCrossing: boolean;
  }

  const rawEvents: JunctionEventCandidate[] = [];

  // A. Cruzamentos em X / sobreposições diretas da própria linha azul
  const selfCrossings = detectSelfRouteCrossings(officialTrack, cumM, rawTotalRouteKm);
  for (const sc of selfCrossings) {
    const signedTurnDeg = normalizeSignedAngleDeg(sc.outBearingDeg - sc.inBearingDeg);
    rawEvents.push({
      km: sc.km,
      lat: sc.lat,
      lon: sc.lon,
      segIdx: sc.segIdx,
      inBearingDeg: sc.inBearingDeg,
      outBearingDeg: sc.outBearingDeg,
      signedTurnDeg,
      absTurnDeg: Math.abs(signedTurnDeg),
      extraCompassBearings: sc.crossingWayBearingsDeg,
      isSelfLoopOrCrossing: true,
    });
  }

  // B. Laços reais da própria linha azul passando novamente por entroncamento em T/Y (zero criação por curva simples)
  for (let i = 1; i < officialTrack.length - 1; i += 1) {
    const km = Number((cumM[i] / 1000).toFixed(3));
    if (km <= 0.02 || km >= rawTotalRouteKm - 0.02) continue;

    const backPt = interpolateCoordinateAlongRouteKm(officialTrack, Math.max(0, km - 0.018));
    const fwdPt = interpolateCoordinateAlongRouteKm(
      officialTrack,
      Math.min(rawTotalRouteKm, km + 0.018)
    );
    const curPt = officialTrack[i];
    if (!backPt || !fwdPt) continue;

    const inBearingDeg = computeLocalBearingDeg(backPt, curPt);
    const outBearingDeg = computeLocalBearingDeg(curPt, fwdPt);
    const signedTurnDeg = normalizeSignedAngleDeg(outBearingDeg - inBearingDeg);
    const absTurnDeg = Math.abs(signedTurnDeg);

    const selfRelBranches =
      absTurnDeg >= 30
        ? detectSelfRouteJunctionBranchAngles(
            officialTrack,
            cumM,
            km,
            curPt.lat,
            curPt.lon,
            inBearingDeg,
            outBearingDeg
          )
        : [];

    if (selfRelBranches.length > 0) {
      rawEvents.push({
        km,
        lat: Number(curPt.lat.toFixed(6)),
        lon: Number(curPt.lon.toFixed(6)),
        segIdx: i,
        inBearingDeg,
        outBearingDeg,
        signedTurnDeg,
        absTurnDeg,
        extraCompassBearings: selfRelBranches.map((rel) => ((inBearingDeg + rel) % 360 + 360) % 360),
        isSelfLoopOrCrossing: true,
      });
    }
  }

  // C. Cruzamentos e entroncamentos reais da malha viária OpenStreetMap (interseção/proximidade < 18m)
  let osmIntersectionsUsed = 0;
  for (const hint of osmHints) {
    const nearbyExisting = rawEvents.find(
      (ev) =>
        Math.abs(ev.km - hint.km) * 1000 <= sameCornerDedupM &&
        haversineMeters(ev.lat, ev.lon, hint.lat, hint.lon) <= sameCornerDedupM
    );
    if (nearbyExisting) {
      if (!nearbyExisting.osmHint || hint.wayBearingsDeg.length > nearbyExisting.osmHint.wayBearingsDeg.length) {
        nearbyExisting.osmHint = hint;
        nearbyExisting.km = hint.km;
        nearbyExisting.lat = hint.lat;
        nearbyExisting.lon = hint.lon;
        nearbyExisting.inBearingDeg = hint.inBearingDeg;
        nearbyExisting.outBearingDeg = hint.outBearingDeg;
        nearbyExisting.signedTurnDeg = normalizeSignedAngleDeg(hint.outBearingDeg - hint.inBearingDeg);
        nearbyExisting.absTurnDeg = Math.abs(nearbyExisting.signedTurnDeg);
      }
    } else {
      const signedTurnDeg = normalizeSignedAngleDeg(hint.outBearingDeg - hint.inBearingDeg);
      const interp = interpolateCoordinateAlongRouteKm(officialTrack, hint.km);
      rawEvents.push({
        km: hint.km,
        lat: hint.lat,
        lon: hint.lon,
        segIdx: interp?.segIdx ?? 0,
        inBearingDeg: hint.inBearingDeg,
        outBearingDeg: hint.outBearingDeg,
        signedTurnDeg,
        absTurnDeg: Math.abs(signedTurnDeg),
        osmHint: hint,
        extraCompassBearings: [],
        isSelfLoopOrCrossing: false,
      });
    }
  }

  rawEvents.sort((a, b) => a.km - b.km);

  // Deduplica nós idênticos da mesma esquina (<= 6m)
  const finalEvents: JunctionEventCandidate[] = [];
  const scoreEvent = (ev: JunctionEventCandidate) =>
    (ev.osmHint ? ev.osmHint.wayBearingsDeg.length * 1000 : 0) +
    (ev.isSelfLoopOrCrossing ? 500 : 0) +
    ev.absTurnDeg;

  for (const ev of rawEvents) {
    const prev = finalEvents[finalEvents.length - 1];
    if (
      prev &&
      Math.abs(ev.km - prev.km) * 1000 <= sameCornerDedupM &&
      haversineMeters(ev.lat, ev.lon, prev.lat, prev.lon) <= sameCornerDedupM
    ) {
      if (scoreEvent(ev) > scoreEvent(prev)) {
        finalEvents[finalEvents.length - 1] = ev;
      }
      continue;
    }
    finalEvents.push(ev);
  }

  const startPt = officialTrack[0];
  const endPt = officialTrack[officialTrack.length - 1];
  const startBearing = computeLocalBearingDeg(startPt, officialTrack[1]);
  const endBearing = computeLocalBearingDeg(officialTrack[officialTrack.length - 2], endPt);

  const generatedList: RoadbookTulipa[] = [];

  // 1. Largada Oficial no KM 0.000
  generatedList.push({
    tulipa: 1,
    totalKm: 0,
    displayKm: 0,
    distanceAlongRouteKm: 0,
    routePointIndex: 0,
    interKm: 0,
    lat: Number(startPt.lat.toFixed(6)),
    lon: Number(startPt.lon.toFixed(6)),
    cap: Number(startBearing.toFixed(1)),
    idealTimeStr: '0:00:00.00',
    idealTimeMs: 0,
    type: 'V',
    section: 1,
    speedMode: options.speedMode,
    avgSpeedKmh: baseAvgA,
    avgSpeedKmhA: baseAvgA,
    avgSpeedKmhB: baseAvgB,
    avgSpeedKmhC: baseAvgC,
    tdnMs: null,
    tdnMsA: null,
    tdnMsB: null,
    tdnMsC: null,
    resetsOdometer: false,
    isCalibrationMark: false,
    aferMode: 'none',
    raceMilestone: 'official_start',
    dangerLevel: 0,
    tulipaIcon: 'start',
    tulipaComposition: {
      baseSymbol: 'start',
      exitAngleDeg: null,
      branches: [],
      stamps: [],
    },
    notes: 'Largada Oficial',
    isPc: false,
    pcStageName: options.defaultStageName,
    pcRadiusM: 15,
    pcLineAngleDeg: 0,
  });

  // 2. Tulipas intermediárias exclusivamente em junções/cruzamentos reais
  for (const ev of finalEvents) {
    const effectiveInBearing = ev.osmHint?.inBearingDeg ?? ev.inBearingDeg;
    const effectiveOutBearing = ev.osmHint?.outBearingDeg ?? ev.outBearingDeg;
    const effectiveTurnDeg = normalizeSignedAngleDeg(effectiveOutBearing - effectiveInBearing);
    const originCompass = (effectiveInBearing + 180) % 360;

    const allCompassBearings = [
      ...(ev.osmHint?.wayBearingsDeg || []),
      ...ev.extraCompassBearings,
    ];

    // Filtra qualquer braço cujo ângulo divirja > 15° tanto da origem (atrás do carro) quanto do vetor de saída
    const secondaryRelAngles = allCompassBearings
      .filter((wb) => {
        const distFromOrigin = Math.abs(normalizeSignedAngleDeg(wb - originCompass));
        const distFromExit = Math.abs(normalizeSignedAngleDeg(wb - effectiveOutBearing));
        return distFromOrigin > 17 && distFromExit > 15;
      })
      .map((wb) => normalizeSignedAngleDeg(wb - effectiveInBearing));

    const exitRoadName = ev.osmHint?.exitRoadName;
    const crossingRoadName =
      ev.osmHint?.crossingRoadNames?.find((n) => n !== exitRoadName) ||
      ev.osmHint?.roadNames?.find((n) => n !== exitRoadName && n !== ev.osmHint?.entryRoadName);
    const classified = classifyTurnFromAngles(effectiveTurnDeg, secondaryRelAngles, {
      exitRoadName,
      crossingRoadName,
    });

    // Regra absoluta: ZERO tulipas em curvas simples sem via lateral/cruzamento real
    if (classified.branches.length === 0) {
      continue;
    }

    if (ev.osmHint) {
      osmIntersectionsUsed += 1;
    }

    const scaledKm = scaleKm(ev.km);
    generatedList.push({
      tulipa: generatedList.length + 1,
      totalKm: scaledKm,
      displayKm: scaledKm,
      distanceAlongRouteKm: scaledKm,
      routePointIndex: ev.segIdx,
      interKm: 0,
      lat: ev.lat,
      lon: ev.lon,
      cap: Number(effectiveOutBearing.toFixed(1)),
      idealTimeStr: '0:00:00.00',
      idealTimeMs: 0,
      type: 'V',
      section: 1,
      speedMode: options.speedMode,
      avgSpeedKmh: baseAvgA,
      avgSpeedKmhA: baseAvgA,
      avgSpeedKmhB: baseAvgB,
      avgSpeedKmhC: baseAvgC,
      tdnMs: null,
      tdnMsA: null,
      tdnMsB: null,
      tdnMsC: null,
      resetsOdometer: false,
      isCalibrationMark: false,
      aferMode: 'none',
      raceMilestone: 'none',
      dangerLevel: 0,
      tulipaIcon: classified.icon,
      tulipaComposition: {
        baseSymbol: classified.icon,
        exitAngleDeg: classified.exitAngleDeg,
        branches: classified.branches,
        stamps: [],
      },
      notes: classified.notes,
      isPc: false,
      pcStageName: options.defaultStageName,
      pcRadiusM: 15,
      pcLineAngleDeg: 0,
    });
  }

  // 3. Fim de Prova no final da linha azul
  generatedList.push({
    tulipa: generatedList.length + 1,
    totalKm: totalRouteKm,
    displayKm: totalRouteKm,
    distanceAlongRouteKm: totalRouteKm,
    routePointIndex: officialTrack.length - 1,
    interKm: 0,
    lat: Number(endPt.lat.toFixed(6)),
    lon: Number(endPt.lon.toFixed(6)),
    cap: Number(endBearing.toFixed(1)),
    idealTimeStr: '0:00:00.00',
    idealTimeMs: 0,
    type: 'V',
    section: 1,
    speedMode: options.speedMode,
    avgSpeedKmh: baseAvgA,
    avgSpeedKmhA: baseAvgA,
    avgSpeedKmhB: baseAvgB,
    avgSpeedKmhC: baseAvgC,
    tdnMs: null,
    tdnMsA: null,
    tdnMsB: null,
    tdnMsC: null,
    resetsOdometer: false,
    isCalibrationMark: false,
    aferMode: 'none',
    raceMilestone: 'official_finish',
    dangerLevel: 0,
    tulipaIcon: 'finish',
    tulipaComposition: {
      baseSymbol: 'finish',
      exitAngleDeg: null,
      branches: [],
      stamps: [],
    },
    notes: 'Fim de Prova',
    isPc: false,
    pcStageName: options.defaultStageName,
    pcRadiusM: 15,
    pcLineAngleDeg: 0,
  });

  const merged = sortTulipasChronologically([...generatedList, ...preservedPcs]);
  const cascaded = calculateRoadbookIdealTimes(merged, options.speedMode);

  return {
    tulipas: cascaded,
    generatedCount: generatedList.length,
    osmIntersectionsUsed,
    totalRouteKm,
    modeUsed,
  };
}





