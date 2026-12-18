import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  Crosshair,
  FileSpreadsheet,
  FileText,
  Flag,
  Layers,
  Loader2,
  Map as MapIcon,
  MapPin,
  Package,
  Pause,
  Pencil,
  Play,
  RotateCcw,
  Route,
  Save,
  Trash2,
  Undo2,
  Upload,
  Users,
  X,
  Zap,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  AferMode,
  CustomTulipaVectorData,
  DataloggerSubmission,
  EventCheckPoint,
  ParsedRoadbook,
  RaceMilestoneKind,
  RallyCategory,
  RallyEvent,
  RoadbookCreatorMode,
  RoadbookSpeedMode,
  RoadbookTulipa,
  RouteAnchorPoint,
  StageBlockKind,
  StageControlKind,
  StageItineraryItem,
  StageItineraryItemKind,
  StageSectionHeader,
  TeamRegistration,
  TulipaComposition,
  TulipaIconKind,
} from '../types/rally';
import { computeSurveyPcIdealTimeMs } from '../utils/dataloggerEngine';
import { GnssHybridProcessor } from '../utils/gnssHybridEngine';
import { createPitStopOfflineTileLayer } from '../utils/leafletOfflineLayer';
import {
  exportEntrantsListOfficialPdf,
  exportPitstopEventPackage,
  exportResultsOfficialPdf,
  exportRoadbookDigitalZipPackage,
  exportRoadbookKml,
  exportRoadbookOfficialPdf,
  exportStageItineraryPdf,
  exportRoadbookOpenRallyGpx,
  exportStartListOfficialPdf,
} from '../utils/officialExports';
import {
  calculateRoadbookIdealTimes,
  fetchOsmRoadJunctionsAlongTrack,
  findAllRoutePassagesNearPoint,
  formatIdealSingleHourCentisMs,
  formatTdnDurationLabel,
  generateAutoReferencesFromRoute,
  generateAutoSecretPcsAlongRoute,
  getAferBannerLabel,
  getRaceMilestoneLabel,
  getTulipaTdnMsForTier,
  haversineMeters,
  resolveEventCategories,
  resolveTulipaAferMode,
  roadbookSupportsAbcSpeeds,
  sortTulipasChronologically,
  type RoutePassageMatch,
} from '../utils/rallyEngine';
import {
  calibrationPctToFactor,
  computeExitCapAlongTrack,
  createDefaultStageSections,
  createStandardStageSectionTemplate,
  duplicateStageSection,
  enrichTulipasWithRouteCap,
  factorToCalibrationPct,
  formatCapDeg,
  getStageBlockColorHex,
  getStageBlockLabel,
  getStageControlBadgeLabel,
  parseUniversalGeoTrackWithCalibration,
  recalculateStageRoadbook,
  recalculateStageTrackDistances,
  validateStageRoadbookIntegrity,
  type StageTrackPoint,
  type StageValidationIssue,
} from '../utils/stageRoadbook';
import {
  buildBendReferences,
  createGuidedSection,
  deriveGuidedNextStep,
  guidedFlowControls,
  guidedSectionName,
  type GuidedNextStep,
} from '../utils/stageGuidedFlow';
import {
  computeSequenceRows,
  ITINERARY_ITEM_LABELS,
  seedSequenceFromBlocks,
  sequenceToItineraryBlocks,
} from '../utils/stageItinerarySequence';
import { backgroundGpsService } from '../services/BackgroundGpsService';
import { getEventType, getEventTypeFullLabel } from '../utils/eventType';
import {
  computeAverageKmh,
  getStageSectionTotalKm,
  parseDurationToMinutes,
} from '../utils/stageItinerary';
import { playToneBeep } from '../utils/voiceAlertEngine';
import { StageSectionPanel } from './StageSectionPanel';
import {
  DangerSkullsBadge,
  FiaControlBadgeIcon,
  TULIPA_CATALOG,
  TulipaComposerModal,
  TulipaDiagram,
  inferTulipaIconFromRow,
} from './TulipaDiagram';

interface OrganizerSurveyModeProps {
  event: RallyEvent;
  calibrationPct: number;
  creatorEmail?: string;
  dataloggers?: DataloggerSubmission[];
  onSaveEvent: (updated: RallyEvent) => Promise<void>;
  onTestInCockpit: (event: RallyEvent) => void;
  onBack: () => void;
}

const DEFAULT_STAGE_FALLBACK = 'Prova 1';

const osrmRouteCache = new Map<string, Array<{ lat: number; lon: number }>>();

function localSegBearingDeg(
  a: { lat: number; lon: number },
  b: { lat: number; lon: number }
): number {
  const cosLat = Math.max(0.2, Math.cos(((a.lat + b.lat) * 0.5 * Math.PI) / 180));
  const dx = (b.lon - a.lon) * cosLat;
  const dy = b.lat - a.lat;
  return (((Math.atan2(dx, dy) * 180) / Math.PI) + 360) % 360;
}

function signedDegDiff(a: number, b: number): number {
  let d = ((a - b + 180) % 360 + 360) % 360 - 180;
  if (d <= -180) d += 360;
  return d;
}

/**
 * Remove bicos e rabichos de ida-e-volta gerados quando o clique cai fora do eixo da via
 * ou logo após uma esquina (ex.: ida < 80m e retorno >= 165° pelo mesmo trecho).
 */
function cleanRouteBacktrackSpikes<T extends { lat: number; lon: number }>(pts: T[]): T[] {
  if (pts.length <= 2) return pts;

  // Remove duplicados consecutivos muito próximos (< 0.8m), preservando início e fim
  const out: T[] = [pts[0]];
  for (let i = 1; i < pts.length - 1; i += 1) {
    const prev = out[out.length - 1];
    if (haversineMeters(prev.lat, prev.lon, pts[i].lat, pts[i].lon) >= 0.8) {
      out.push(pts[i]);
    }
  }
  const lastPt = pts[pts.length - 1];
  if (haversineMeters(out[out.length - 1].lat, out[out.length - 1].lon, lastPt.lat, lastPt.lon) >= 0.8) {
    out.push(lastPt);
  } else if (out.length === 1) {
    out.push(lastPt);
  }

  for (let pass = 0; pass < 14 && out.length >= 3; pass += 1) {
    let changed = false;

    // 1. Vértice único em bico agudo (retorno >= 165° em perna curta < 80m)
    for (let i = 1; i < out.length - 1; i += 1) {
      const a = out[i - 1];
      const b = out[i];
      const c = out[i + 1];
      const dAB = haversineMeters(a.lat, a.lon, b.lat, b.lon);
      const dBC = haversineMeters(b.lat, b.lon, c.lat, c.lon);
      if (dAB < 0.8 || dBC < 0.8) {
        out.splice(i, 1);
        changed = true;
        break;
      }
      const b1 = localSegBearingDeg(a, b);
      const b2 = localSegBearingDeg(b, c);
      const turnDeg = Math.abs(signedDegDiff(b2, b1));
      if (turnDeg >= 165 && Math.min(dAB, dBC) < 80) {
        out.splice(i, 1);
        changed = true;
        break;
      }
    }
    if (changed) continue;

    // 2. Pequenos rabichos multi-vértice (excursão total < 120m voltando a < 10m da base com inversão >= 160°)
    for (let i = 0; i < out.length - 3 && !changed; i += 1) {
      let accDist = haversineMeters(out[i].lat, out[i].lon, out[i + 1].lat, out[i + 1].lon);
      for (let k = i + 2; k <= Math.min(out.length - 1, i + 5); k += 1) {
        accDist += haversineMeters(out[k - 1].lat, out[k - 1].lon, out[k].lat, out[k].lon);
        if (accDist >= 120) break;
        if (haversineMeters(out[i].lat, out[i].lon, out[k].lat, out[k].lon) < 10) {
          let hasSharpReversal = false;
          for (let m = i + 1; m < k; m += 1) {
            const bPrev = localSegBearingDeg(out[m - 1], out[m]);
            const bNext = localSegBearingDeg(out[m], out[m + 1]);
            if (Math.abs(signedDegDiff(bNext, bPrev)) >= 160) {
              hasSharpReversal = true;
              break;
            }
          }
          if (hasSharpReversal) {
            out.splice(i + 1, k - i - 1);
            changed = true;
            break;
          }
        }
      }
    }

    if (!changed) break;
  }

  return out;
}

async function fetchOsrmRoadRoute(
  p1: { lat: number; lon: number },
  p2: { lat: number; lon: number }
): Promise<Array<{ lat: number; lon: number }>> {
  const straight = [
    { lat: Number(p1.lat.toFixed(6)), lon: Number(p1.lon.toFixed(6)) },
    { lat: Number(p2.lat.toFixed(6)), lon: Number(p2.lon.toFixed(6)) },
  ];
  const distM = haversineMeters(p1.lat, p1.lon, p2.lat, p2.lon);
  if (!Number.isFinite(distM) || distM < 12 || distM > 250_000) {
    return straight;
  }
  const key = `${p1.lat.toFixed(5)},${p1.lon.toFixed(5)}->${p2.lat.toFixed(5)},${p2.lon.toFixed(5)}`;
  const cached = osrmRouteCache.get(key);
  if (cached) return cached;

  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 3000);
  try {
    const url = `https://router.project-osrm.org/route/v1/driving/${p1.lon},${p1.lat};${p2.lon},${p2.lat}?overview=full&geometries=geojson`;
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) return straight;
    const json = (await res.json()) as {
      routes?: Array<{ geometry?: { coordinates?: Array<[number, number]> } }>;
      waypoints?: Array<{ location?: [number, number] }>;
    };
    const coords = json?.routes?.[0]?.geometry?.coordinates;
    if (!Array.isArray(coords) || coords.length < 2) return straight;
    const mapped = coords.map(([lon, lat]) => ({
      lat: Number(lat.toFixed(6)),
      lon: Number(lon.toFixed(6)),
    }));
    // Mantém início e fim exatamente projetados sobre o eixo da via (waypoints[].location), nunca no clique bruto fora da estrada
    const wpStart = json?.waypoints?.[0]?.location;
    if (Array.isArray(wpStart) && Number.isFinite(wpStart[0]) && Number.isFinite(wpStart[1])) {
      mapped[0] = {
        lat: Number(wpStart[1].toFixed(6)),
        lon: Number(wpStart[0].toFixed(6)),
      };
    }
    const wpEnd = json?.waypoints?.[json.waypoints.length - 1]?.location;
    if (Array.isArray(wpEnd) && Number.isFinite(wpEnd[0]) && Number.isFinite(wpEnd[1])) {
      mapped[mapped.length - 1] = {
        lat: Number(wpEnd[1].toFixed(6)),
        lon: Number(wpEnd[0].toFixed(6)),
      };
    }
    const cleaned = cleanRouteBacktrackSpikes(mapped);
    osrmRouteCache.set(key, cleaned);
    return cleaned;
  } catch {
    return straight;
  } finally {
    window.clearTimeout(timer);
  }
}

function recalculateTrackDistances(
  pts: Array<{ lat: number; lon: number; km?: number; speedKmh?: number }>,
  calibrationFactor = 1
): Array<{ lat: number; lon: number; km: number; speedKmh?: number }> {
  const safeFactor =
    Number.isFinite(calibrationFactor) && calibrationFactor > 0 ? calibrationFactor : 1;
  let accKm = 0;
  return pts.map((pt, i) => {
    if (i > 0) {
      accKm +=
        (haversineMeters(pts[i - 1].lat, pts[i - 1].lon, pt.lat, pt.lon) / 1000) * safeFactor;
    }
    return {
      lat: Number(pt.lat.toFixed(6)),
      lon: Number(pt.lon.toFixed(6)),
      km: Number(accKm.toFixed(3)),
      speedKmh: pt.speedKmh,
    };
  });
}

function findNearestTrackIndexMonotonic(
  track: Array<{ lat: number; lon: number; km: number }>,
  lat: number,
  lon: number,
  minIdx = 0
): number {
  if (track.length === 0) return -1;
  let bestIdx = Math.min(Math.max(0, minIdx), track.length - 1);
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = bestIdx; i < track.length; i++) {
    const d = haversineMeters(lat, lon, track[i].lat, track[i].lon);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  return bestIdx;
}

interface TrackProjectionResult {
  segIdx: number;
  t: number;
  projLat: number;
  projLon: number;
  km: number;
  distM: number;
  totalTrackKm: number;
}

function projectPointOntoTrack(
  track: Array<{ lat: number; lon: number; km?: number }>,
  lat: number,
  lon: number
): TrackProjectionResult | null {
  if (track.length < 2) return null;
  const withKm = recalculateTrackDistances(track);
  const totalTrackKm = withKm[withKm.length - 1]?.km ?? 0;
  const cosLat = Math.max(0.2, Math.cos((lat * Math.PI) / 180));

  let bestSegIdx = 0;
  let bestT = 0;
  let bestProjLat = withKm[0].lat;
  let bestProjLon = withKm[0].lon;
  let bestDistM = Number.POSITIVE_INFINITY;
  let bestKm = 0;

  for (let i = 0; i < withKm.length - 1; i++) {
    const a = withKm[i];
    const b = withKm[i + 1];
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
    if (distM < bestDistM) {
      bestDistM = distM;
      bestSegIdx = i;
      bestT = t;
      bestProjLat = projLat;
      bestProjLon = projLon;
      const segKm = (haversineMeters(a.lat, a.lon, b.lat, b.lon) / 1000) * t;
      bestKm = Number((a.km + segKm).toFixed(3));
    }
  }

  return {
    segIdx: bestSegIdx,
    t: bestT,
    projLat: Number(bestProjLat.toFixed(6)),
    projLon: Number(bestProjLon.toFixed(6)),
    km: bestKm,
    distM: bestDistM,
    totalTrackKm,
  };
}

function interpolateCoordAtKm(
  track: Array<{ lat: number; lon: number; km?: number }>,
  targetKm: number
): { lat: number; lon: number; segIdx: number } | null {
  if (track.length < 2) return null;
  const withKm = recalculateTrackDistances(track);
  for (let i = 0; i < withKm.length - 1; i++) {
    const a = withKm[i];
    const b = withKm[i + 1];
    if (targetKm >= a.km - 0.0005 && targetKm <= b.km + 0.0005) {
      const span = Math.max(1e-6, b.km - a.km);
      const t = Math.max(0, Math.min(1, (targetKm - a.km) / span));
      return {
        lat: Number((a.lat + t * (b.lat - a.lat)).toFixed(6)),
        lon: Number((a.lon + t * (b.lon - a.lon)).toFixed(6)),
        segIdx: i,
      };
    }
  }
  const last = withKm[withKm.length - 1];
  return { lat: last.lat, lon: last.lon, segIdx: Math.max(0, withKm.length - 2) };
}

function findBestInsertionSegmentIndex(
  polyPoints: Array<[number, number]>,
  lat: number,
  lon: number
): number {
  if (polyPoints.length < 2) return 0;
  let bestIdx = 0;
  let bestScore = Number.POSITIVE_INFINITY;
  const cosLat = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  for (let i = 0; i < polyPoints.length - 1; i++) {
    const a = polyPoints[i];
    const b = polyPoints[i + 1];
    const ax = a[1] * cosLat;
    const ay = a[0];
    const bx = b[1] * cosLat;
    const by = b[0];
    const px = lon * cosLat;
    const py = lat;
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    const t = lenSq > 1e-12 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq)) : 0;
    const projX = ax + t * dx;
    const projY = ay + t * dy;
    const dist = Math.hypot(px - projX, py - projY);
    if (dist < bestScore) {
      bestScore = dist;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function makeAnchorId(): string {
  return `anc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function deriveAnchorsFromTrack(
  track: Array<{
    lat: number;
    lon: number;
    stageSectionId?: string;
    stageBlockKind?: StageBlockKind;
  }>
): RouteAnchorPoint[] {
  if (track.length === 0) return [];
  const first = track[0];
  if (track.length === 1) {
    return [
      {
        id: makeAnchorId(),
        lat: Number(first.lat.toFixed(6)),
        lon: Number(first.lon.toFixed(6)),
        stageSectionId: first.stageSectionId,
        stageBlockKind: first.stageBlockKind,
      },
    ];
  }

  // Calcula distância total aproximada para manter no máximo ~24 âncoras limpas em trilhas longas
  let totalM = 0;
  for (let i = 1; i < track.length; i += 1) {
    totalM += haversineMeters(track[i - 1].lat, track[i - 1].lon, track[i].lat, track[i].lon);
  }
  const minDistM = Math.max(220, Math.round(totalM / 22));

  const anchors: RouteAnchorPoint[] = [
    {
      id: makeAnchorId(),
      lat: Number(first.lat.toFixed(6)),
      lon: Number(first.lon.toFixed(6)),
      stageSectionId: first.stageSectionId,
      stageBlockKind: first.stageBlockKind,
    },
  ];
  let lastAnchorIdx = 0;

  for (let i = 1; i < track.length - 1; i += 1) {
    const prevA = track[lastAnchorIdx];
    const curr = track[i];
    const distFromLastA = haversineMeters(prevA.lat, prevA.lon, curr.lat, curr.lon);
    const b1 = localSegBearingDeg(track[i - 1], curr);
    const b2 = localSegBearingDeg(curr, track[i + 1]);
    const turn = Math.abs(signedDegDiff(b2, b1));
    const sectionChanged =
      Boolean(curr.stageSectionId) && curr.stageSectionId !== prevA.stageSectionId;

    if (
      sectionChanged ||
      (anchors.length < 23 && (distFromLastA >= minDistM || (turn >= 48 && distFromLastA >= 90)))
    ) {
      anchors.push({
        id: makeAnchorId(),
        lat: Number(curr.lat.toFixed(6)),
        lon: Number(curr.lon.toFixed(6)),
        stageSectionId: curr.stageSectionId,
        stageBlockKind: curr.stageBlockKind,
      });
      lastAnchorIdx = i;
    }
  }

  const last = track[track.length - 1];
  if (
    haversineMeters(
      anchors[anchors.length - 1].lat,
      anchors[anchors.length - 1].lon,
      last.lat,
      last.lon
    ) >= 8 ||
    anchors.length === 1
  ) {
    anchors.push({
      id: makeAnchorId(),
      lat: Number(last.lat.toFixed(6)),
      lon: Number(last.lon.toFixed(6)),
      stageSectionId: last.stageSectionId,
      stageBlockKind: last.stageBlockKind,
    });
  }
  return anchors;
}

function computeAnchorIndicesForTrack(
  track: Array<{ lat: number; lon: number }>,
  anchors: RouteAnchorPoint[]
): number[] {
  if (track.length === 0 || anchors.length === 0) return [];
  const indices: number[] = [];
  let searchFrom = 0;
  for (let ai = 0; ai < anchors.length; ai += 1) {
    if (ai === 0) {
      indices.push(0);
      continue;
    }
    if (ai === anchors.length - 1) {
      indices.push(track.length - 1);
      continue;
    }
    const anc = anchors[ai];
    let bestIdx = searchFrom;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let ti = searchFrom; ti < track.length; ti += 1) {
      const d = haversineMeters(anc.lat, anc.lon, track[ti].lat, track[ti].lon);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = ti;
      }
      if (d < 4 && ti > searchFrom) break;
    }
    indices.push(bestIdx);
    searchFrom = bestIdx;
  }
  return indices;
}

function resolveAnchorLegIndex(
  segIdx: number,
  anchors: RouteAnchorPoint[],
  track: Array<{ lat: number; lon: number }>,
  cachedAnchorIndices: number[]
): number {
  if (anchors.length <= 2) return 0;
  const anchorIndices =
    cachedAnchorIndices.length === anchors.length
      ? cachedAnchorIndices
      : computeAnchorIndicesForTrack(track, anchors);

  for (let leg = 0; leg < anchorIndices.length - 1; leg += 1) {
    if (segIdx >= anchorIndices[leg] && segIdx < anchorIndices[leg + 1]) {
      return leg;
    }
  }
  return Math.max(0, anchors.length - 2);
}

function computeRoadNormalSegment(
  lat: number,
  lon: number,
  polyPoints: Array<[number, number]>,
  halfWidthMeters = 19,
  angleOffsetDeg = 0,
  preferredSegIdx?: number
): [[number, number], [number, number]] {
  // Find segment bearing nearest to (lat, lon) or locked to preferredSegIdx (loop-safe)
  let bearingLat = 1;
  let bearingLon = 0;
  const cosLat = Math.max(0.15, Math.cos((lat * Math.PI) / 180));

  if (
    typeof preferredSegIdx === 'number' &&
    preferredSegIdx >= 0 &&
    preferredSegIdx < polyPoints.length - 1
  ) {
    const a = polyPoints[preferredSegIdx];
    const b = polyPoints[preferredSegIdx + 1];
    const dLat = b[0] - a[0];
    const dLon = (b[1] - a[1]) * cosLat;
    const len = Math.hypot(dLat, dLon);
    if (len > 1e-7) {
      bearingLat = dLat / len;
      bearingLon = dLon / len;
    }
  } else if (polyPoints.length >= 2) {
    let bestDist = Number.POSITIVE_INFINITY;
    for (let i = 0; i < polyPoints.length - 1; i++) {
      const a = polyPoints[i];
      const b = polyPoints[i + 1];
      const midLat = (a[0] + b[0]) / 2;
      const midLon = (a[1] + b[1]) / 2;
      const d = haversineMeters(lat, lon, midLat, midLon);
      if (d < bestDist) {
        const dLat = b[0] - a[0];
        const dLon = (b[1] - a[1]) * cosLat;
        const len = Math.hypot(dLat, dLon);
        if (len > 1e-7) {
          bestDist = d;
          bearingLat = dLat / len;
          bearingLon = dLon / len;
        }
      }
    }
  }

  // Normal vector perpendicular to road bearing rotated by angleOffsetDeg
  const rad = (angleOffsetDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);
  const baseNormLat = -bearingLon;
  const baseNormLon = bearingLat;
  const normLat = baseNormLat * cosA - baseNormLon * sinA;
  const normLon = baseNormLat * sinA + baseNormLon * cosA;
  const metersPerDegLat = 111320;
  const dLatDeg = (normLat * halfWidthMeters) / metersPerDegLat;
  const dLonDeg = (normLon * halfWidthMeters) / (metersPerDegLat * cosLat);
  return [
    [lat - dLatDeg, lon - dLonDeg],
    [lat + dLatDeg, lon + dLonDeg],
  ];
}

function mergeLegacyPcsIntoTulipas(
  rawTulipas: RoadbookTulipa[],
  rawPcs: EventCheckPoint[],
  mode: RoadbookSpeedMode
): RoadbookTulipa[] {
  const list = rawTulipas.map((t) => ({ ...t }));
  const pcs = rawPcs || [];

  pcs.forEach((pc) => {
    // 1) Already explicitly linked by sourceTulipaIndex
    if (
      typeof pc.sourceTulipaIndex === 'number' &&
      list[pc.sourceTulipaIndex] &&
      Math.abs(list[pc.sourceTulipaIndex].totalKm - pc.km) < 0.05
    ) {
      list[pc.sourceTulipaIndex] = {
        ...list[pc.sourceTulipaIndex],
        isPc: true,
        isHiddenSecretPc:
          list[pc.sourceTulipaIndex].isHiddenSecretPc ?? Boolean(pc.hiddenFromRoadbook),
        pcStageName: list[pc.sourceTulipaIndex].pcStageName || pc.stageName,
        pcRadiusM: list[pc.sourceTulipaIndex].pcRadiusM || pc.radiusM || 15,
        pcDiscardable: list[pc.sourceTulipaIndex].pcDiscardable ?? Boolean(pc.discardable),
        pcLineAngleDeg: list[pc.sourceTulipaIndex].pcLineAngleDeg ?? pc.lineAngleDeg ?? 0,
      };
      return;
    }

    // 2) Match nearest existing tulipa within 20m / 0.020km
    let matchIdx = -1;
    let bestDelta = Number.POSITIVE_INFINITY;
    list.forEach((t, idx) => {
      const kmDelta = Math.abs(t.totalKm - pc.km);
      const geoDist =
        t.lat && t.lon && pc.lat && pc.lon ? haversineMeters(t.lat, t.lon, pc.lat, pc.lon) : 9999;
      if ((kmDelta <= 0.015 || geoDist <= 18) && !t.isPc && kmDelta < bestDelta) {
        bestDelta = kmDelta;
        matchIdx = idx;
      }
    });

    if (matchIdx >= 0) {
      list[matchIdx] = {
        ...list[matchIdx],
        isPc: true,
        isHiddenSecretPc: list[matchIdx].isHiddenSecretPc ?? Boolean(pc.hiddenFromRoadbook),
        pcStageName: list[matchIdx].pcStageName || pc.stageName,
        pcRadiusM: list[matchIdx].pcRadiusM || pc.radiusM || 15,
        pcDiscardable: list[matchIdx].pcDiscardable ?? Boolean(pc.discardable),
        pcLineAngleDeg: list[matchIdx].pcLineAngleDeg ?? pc.lineAngleDeg ?? 0,
      };
      return;
    }

    // 3) Insert standalone PC as a unified reference at its exact KM
    let refPrev: RoadbookTulipa | undefined;
    for (const t of list) {
      if (t.totalKm <= pc.km) refPrev = t;
    }
    const inserted: RoadbookTulipa = {
      tulipa: list.length + 1,
      totalKm: Number(pc.km.toFixed(3)),
      displayKm: Number(pc.km.toFixed(3)),
      interKm: 0,
      lat: pc.lat,
      lon: pc.lon,
      cap: null,
      idealTimeStr: formatIdealSingleHourCentisMs(pc.idealTimeMs),
      idealTimeMs: pc.idealTimeMs,
      type: refPrev?.type === 'N' ? 'V' : refPrev?.type || 'V',
      section: refPrev?.section || 1,
      speedMode: mode,
      avgSpeedKmh: refPrev?.avgSpeedKmhA ?? refPrev?.avgSpeedKmh ?? 45,
      avgSpeedKmhA: refPrev?.avgSpeedKmhA ?? refPrev?.avgSpeedKmh ?? 45,
      avgSpeedKmhB: refPrev?.avgSpeedKmhB ?? refPrev?.avgSpeedKmh ?? 40,
      avgSpeedKmhC: refPrev?.avgSpeedKmhC ?? refPrev?.avgSpeedKmh ?? 35,
      tulipaIcon: 'straight',
      notes: pc.hiddenFromRoadbook ? `PC Secreto ${pc.number}` : `PC ${pc.number} · ${pc.stageName}`,
      isPc: true,
      isHiddenSecretPc: Boolean(pc.hiddenFromRoadbook),
      pcStageName: pc.stageName,
      pcRadiusM: pc.radiusM || 15,
      pcDiscardable: Boolean(pc.discardable),
      pcLineAngleDeg: pc.lineAngleDeg ?? 0,
    };
    list.push(inserted);
  });

  list.sort((a, b) => a.totalKm - b.totalKm);
  return calculateRoadbookIdealTimes(list, mode);
}

function derivePcsFromTulipas(
  list: RoadbookTulipa[],
  defaultStageName: string
): EventCheckPoint[] {
  const result: EventCheckPoint[] = [];
  list.forEach((t, idx) => {
    if (!t.isPc) return;
    const number = result.length + 1;
    result.push({
      id: `pc_ref_${idx}_${Math.round(t.totalKm * 1000)}`,
      number,
      stageName: t.pcStageName || defaultStageName,
      km: Number(t.totalKm.toFixed(3)),
      lat: t.lat,
      lon: t.lon,
      radiusM: t.pcRadiusM && t.pcRadiusM > 0 ? t.pcRadiusM : 15,
      idealTimeMs: computeSurveyPcIdealTimeMs(list, t.totalKm, 'A'),
      discardable: Boolean(t.pcDiscardable),
      hiddenFromRoadbook: Boolean(t.isHiddenSecretPc),
      sourceTulipaIndex: idx,
      lineAngleDeg: t.pcLineAngleDeg ?? 0,
    });
  });
  return result;
}

export const OrganizerSurveyMode: React.FC<OrganizerSurveyModeProps> = ({
  event,
  calibrationPct,
  creatorEmail,
  dataloggers = [],
  onSaveEvent,
  onTestInCockpit,
  onBack,
}) => {
  // Tipo travado na criação do evento (legado sem creatorMode = Regularidade).
  const creatorMode: RoadbookCreatorMode = getEventType(event);
  const isVelocidadeMode = creatorMode === 'velocidade';

  const [odometerFactor, setOdometerFactor] = useState<number>(
    () => event.odometerCalibrationFactor ?? calibrationPctToFactor(calibrationPct)
  );
  const [pdfPageFormat, setPdfPageFormat] = useState<'a4' | 'a5'>('a4');
  const [importingGeoTrack, setImportingGeoTrack] = useState(false);
  const geoFileInputRef = useRef<HTMLInputElement | null>(null);

  const [activeSubTab, setActiveSubTab] = useState<'levantamento' | 'duplas'>('levantamento');
  const [mobilePane, setMobilePane] = useState<'map' | 'roadbook'>('map');
  const [roadbookFilter, setRoadbookFilter] = useState<'all' | 'pcs'>('all');
  const [isVerifyingRoadbook, setIsVerifyingRoadbook] = useState(false);
  const [verifyIdx, setVerifyIdx] = useState(0);
  const [verifyAutoLap, setVerifyAutoLap] = useState(false);
  const verifyClosestGeoMRef = useRef<{ idx: number; minGeoM: number } | null>(null);
  const verifyRowRefs = useRef<Map<number, HTMLDivElement>>(new Map());

  const initialMode: RoadbookSpeedMode =
    event.roadbook?.speedMode ||
    event.defaultSpeedMode ||
    (roadbookSupportsAbcSpeeds(event.roadbook) ? 'abc' : 'abc');

  const [eventName, setEventName] = useState(event.name);
  const [eventDate, setEventDate] = useState(event.date);
  const [eventLocation, setEventLocation] = useState(event.location || '');

  // Dados 100% isolados: Aba 1 (Modo Regularidade TSD)
  const [tulipas, setTulipas] = useState<RoadbookTulipa[]>(() =>
    mergeLegacyPcsIntoTulipas(event.roadbook?.tulipas || [], event.pcs || [], initialMode)
  );
  const [officialTrack, setOfficialTrack] = useState<
    Array<{ lat: number; lon: number; km: number; speedKmh?: number }>
  >(() => event.officialTrack || []);
  const [officialAnchors, setOfficialAnchors] = useState<RouteAnchorPoint[]>(() =>
    event.officialAnchors && event.officialAnchors.length > 0
      ? event.officialAnchors
      : deriveAnchorsFromTrack(event.officialTrack || [])
  );

  // Dados 100% isolados: Aba 2 (Modo Velocidade Stage & Road Rally CBA/FIA)
  const [stageSections, setStageSections] = useState<StageSectionHeader[]>(() =>
    event.stageSections && event.stageSections.length > 0
      ? event.stageSections
      : createDefaultStageSections()
  );
  const [activeStageSectionId, setActiveStageSectionId] = useState<string>(
    () => event.stageSections?.[0]?.id || 'sec_desl_1'
  );
  const [stageTrack, setStageTrack] = useState<StageTrackPoint[]>(
    () => (event.stageTrack as StageTrackPoint[]) || []
  );
  const [stageAnchors, setStageAnchors] = useState<RouteAnchorPoint[]>(() =>
    event.stageAnchors && event.stageAnchors.length > 0
      ? event.stageAnchors
      : deriveAnchorsFromTrack((event.stageTrack as StageTrackPoint[]) || [])
  );
  const [stageTulipas, setStageTulipas] = useState<RoadbookTulipa[]>(() => {
    const secs =
      event.stageSections && event.stageSections.length > 0
        ? event.stageSections
        : createDefaultStageSections();
    const trk = (event.stageTrack as StageTrackPoint[]) || [];
    const raw = event.stageRoadbook?.tulipas || [];
    return raw.length > 0 ? recalculateStageRoadbook(raw, secs, trk).tulipas : [];
  });
  const [stageTraceUndoHistory, setStageTraceUndoHistory] = useState<
    Array<{ track: StageTrackPoint[]; anchors: RouteAnchorPoint[] }>
  >([]);

  const [teams, setTeams] = useState<TeamRegistration[]>(() => event.teams || []);

  const availableStages = useMemo(() => {
    if (event.stages && event.stages.length > 0) {
      return event.stages.map((s) => s.name);
    }
    const existing = Array.from(
      new Set([
        ...(event.pcs || []).map((p) => p.stageName).filter(Boolean),
        ...tulipas.map((t) => t.pcStageName || '').filter(Boolean),
      ])
    );
    return existing.length > 0 ? existing : [DEFAULT_STAGE_FALLBACK];
  }, [event.stages, event.pcs, tulipas]);

  const pcs = useMemo(
    () => derivePcsFromTulipas(tulipas, availableStages[0] || DEFAULT_STAGE_FALLBACK),
    [tulipas, availableStages]
  );

  const activeStageSection = useMemo(
    () => stageSections.find((s) => s.id === activeStageSectionId) || stageSections[0],
    [stageSections, activeStageSectionId]
  );

  const stageValidationIssues = useMemo(
    () => (isVelocidadeMode ? validateStageRoadbookIntegrity(stageTulipas, stageSections) : []),
    [isVelocidadeMode, stageTulipas, stageSections]
  );

  const activeTulipas = isVelocidadeMode ? stageTulipas : tulipas;
  const activeTrack = isVelocidadeMode ? stageTrack : officialTrack;
  const activePcs = isVelocidadeMode ? [] : pcs;

  // Odômetro de levantamento WGS-84
  const processorRef = useRef(new GnssHybridProcessor(calibrationPct));
  const [gpsRunning, setGpsRunning] = useState(false);
  const [odoKm, setOdoKm] = useState(() => {
    const startTulipas =
      creatorMode === 'velocidade'
        ? event.stageRoadbook?.tulipas
        : event.roadbook?.tulipas;
    const lastT = startTulipas?.[startTulipas.length - 1];
    return lastT ? lastT.totalKm : 0;
  });
  const [speedKmh, setSpeedKmh] = useState(0);
  const [lastCoord, setLastCoord] = useState<{ lat: number; lon: number }>(() => {
    const first =
      event.officialTrack?.[0] ||
      event.stageTrack?.[0] ||
      event.roadbook?.tulipas?.[0] ||
      event.stageRoadbook?.tulipas?.[0] ||
      event.pcs?.[0];
    return first
      ? { lat: first.lat, lon: first.lon }
      : { lat: -27.67286, lon: -52.3512 };
  });
  const [hzMode, setHzMode] = useState<'internal_1hz' | 'external_10hz'>('internal_1hz');
  const [saving, setSaving] = useState(false);
  const [savedToast, setSavedToast] = useState('');

  // Estado interativo do Mapa
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const baseLayersRef = useRef<{ streets: L.GridLayer; satellite: L.GridLayer } | null>(null);
  const overlayLayerRef = useRef<L.LayerGroup | null>(null);
  const carMarkerRef = useRef<L.CircleMarker | null>(null);

  const [mapStyle, setMapStyle] = useState<'streets' | 'satellite'>('satellite');
  const [autoFollow, setAutoFollow] = useState(true);
  const [tapMapToPlace, setTapMapToPlace] = useState(true);
  const [tappedCoord, setTappedCoord] = useState<{ lat: number; lon: number } | null>(null);
  const [tappedRouteAnchor, setTappedRouteAnchor] = useState<RoutePassageMatch | null>(null);

  // Levantamento em 2 etapas (1. Traçar Rota -> 2. Colocar Tulipas & PCs) com suporte nativo a laços
  const [surveyStageMode, setSurveyStageMode] = useState<'trace_route' | 'place_refs'>(() =>
    (creatorMode === 'velocidade'
      ? event.stageRoadbook?.tulipas?.length
      : event.roadbook?.tulipas?.length)
      ? 'place_refs'
      : 'trace_route'
  );
  const [traceSnapMode, setTraceSnapMode] = useState<'road' | 'direct'>('road');
  const [traceUndoHistory, setTraceUndoHistory] = useState<
    Array<{
      track: Array<{ lat: number; lon: number; km: number; speedKmh?: number }>;
      anchors: RouteAnchorPoint[];
    }>
  >([]);
  const activeTraceUndoHistory = isVelocidadeMode ? stageTraceUndoHistory : traceUndoHistory;
  const officialAnchorIndicesRef = useRef<number[]>(
    computeAnchorIndicesForTrack(
      event.officialTrack || [],
      event.officialAnchors && event.officialAnchors.length > 0
        ? event.officialAnchors
        : deriveAnchorsFromTrack(event.officialTrack || [])
    )
  );
  const stageAnchorIndicesRef = useRef<number[]>(
    computeAnchorIndicesForTrack(
      (event.stageTrack as StageTrackPoint[]) || [],
      event.stageAnchors && event.stageAnchors.length > 0
        ? event.stageAnchors
        : deriveAnchorsFromTrack((event.stageTrack as StageTrackPoint[]) || [])
    )
  );
  const [routePointMenu, setRoutePointMenu] = useState<{
    lat: number;
    lon: number;
    x: number;
    y: number;
    anchorIdx: number | null;
    passages: RoutePassageMatch[];
    selectedPassIdx: number;
  } | null>(null);
  const handleMapClickRef = useRef<((lat: number, lon: number) => void) | null>(null);
  const openPlaceRefMenuAtRef = useRef<
    ((lat: number, lon: number, anchorIdx: number | null) => void) | null
  >(null);
  const lineMouseDownHandledRef = useRef(0);
  // Tocar-para-posicionar: controle/referência armado aguardando toque no mapa
  // (nunca cai no ponto fixo de GPS ao criar no computador).
  const [pendingPlacementLabel, setPendingPlacementLabel] = useState<string | null>(null);
  const pendingPlacementRef = useRef<{
    label: string;
    run: (coord: { lat: number; lon: number }, anchor: RoutePassageMatch | null) => void;
  } | null>(null);
  const cancelPendingPlacementRef = useRef<(() => void) | null>(null);

  // Popover ⚡ PCs Auto & Gerador 🪄 Criar Referências
  const [showAutoPcPopover, setShowAutoPcPopover] = useState(false);
  const [autoPcIntervalKm, setAutoPcIntervalKm] = useState('2.0');
  const [autoPcOnlyV, setAutoPcOnlyV] = useState(true);
  const [autoPcReplacePrev, setAutoPcReplacePrev] = useState(true);
  const [generatingAutoRefs, setGeneratingAutoRefs] = useState(false);

  // Parâmetros rápidos de inserção de Tulipa (suporte Médias A/B/C ou Única)
  const [speedMode] = useState<RoadbookSpeedMode>(() =>
    event.roadbook?.speedMode ||
    event.defaultSpeedMode ||
    (roadbookSupportsAbcSpeeds(event.roadbook) ? 'abc' : 'abc')
  );
  const [tAvg] = useState(48);
  const [tAvgB] = useState(42);
  const [tAvgC] = useState(36);
  const [tDispMinA] = useState(6);
  const [tDispMinB] = useState(10);
  const [tDispMinC] = useState(15);
  const [tType] = useState<'V' | 'D' | 'N'>('V');
  const [tNeutralSec] = useState(90);
  const [tNeutralSecB] = useState(90);
  const [tNeutralSecC] = useState(90);
  const [tNote, setTNote] = useState('');
  const routeSeqRef = useRef(0);
  const pinnedHandleKeysRef = useRef<Set<string>>(new Set());
  const reopenPcPopupIdxRef = useRef<number | null>(null);

  // Refs para o watcher de GPS e callbacks assíncronos acompanharem modo ativo sem stale closure
  const creatorModeRef = useRef<RoadbookCreatorMode>(creatorMode);
  creatorModeRef.current = creatorMode;
  const activeStageSectionRef = useRef<StageSectionHeader | undefined>(activeStageSection);
  activeStageSectionRef.current = activeStageSection;
  const officialAnchorsRef = useRef<RouteAnchorPoint[]>(officialAnchors);
  officialAnchorsRef.current = officialAnchors;
  const stageAnchorsRef = useRef<RouteAnchorPoint[]>(stageAnchors);
  stageAnchorsRef.current = stageAnchors;
  const officialTrackRef = useRef(officialTrack);
  officialTrackRef.current = officialTrack;
  const stageTrackRef = useRef(stageTrack);
  stageTrackRef.current = stageTrack;
  const activeTulipasRef = useRef(activeTulipas);
  activeTulipasRef.current = activeTulipas;

  // DESFAZER GLOBAL do criador: histórico de snapshots (rota + tulipas +
  // blocos + âncoras) de qualquer ação — inserir controle/tulipa, ponto de
  // rota, editar, excluir — visível em todas as etapas, não só em Traçar Rota.
  type SurveySnapshot = {
    tulipas: RoadbookTulipa[];
    stageTulipas: RoadbookTulipa[];
    officialTrack: Array<{ lat: number; lon: number; km: number; speedKmh?: number }>;
    stageTrack: StageTrackPoint[];
    officialAnchors: RouteAnchorPoint[];
    stageAnchors: RouteAnchorPoint[];
    stageSections: StageSectionHeader[];
    odoKm: number;
  };
  const [undoHistory, setUndoHistory] = useState<SurveySnapshot[]>([]);
  const undoPrevRef = useRef<SurveySnapshot | null>(null);
  const undoPendingRef = useRef<SurveySnapshot | null>(null);
  const undoTimerRef = useRef<number | null>(null);
  const undoRestoringRef = useRef(false);
  const odoKmRef = useRef(odoKm);
  odoKmRef.current = odoKm;

  useEffect(() => {
    const snap: SurveySnapshot = {
      tulipas,
      stageTulipas,
      officialTrack,
      stageTrack,
      officialAnchors,
      stageAnchors,
      stageSections,
      odoKm: odoKmRef.current,
    };
    if (!undoPrevRef.current) {
      undoPrevRef.current = snap;
      return;
    }
    if (undoRestoringRef.current) {
      undoRestoringRef.current = false;
      undoPrevRef.current = snap;
      return;
    }
    // Coalesce mudanças em rajada (ex.: inserir + recálculo OSRM) numa ação só.
    if (!undoPendingRef.current) undoPendingRef.current = undoPrevRef.current;
    if (undoTimerRef.current !== null) window.clearTimeout(undoTimerRef.current);
    undoTimerRef.current = window.setTimeout(() => {
      if (undoPendingRef.current) {
        const pending = undoPendingRef.current;
        undoPendingRef.current = null;
        setUndoHistory((prev) => [...prev.slice(-49), pending]);
      }
    }, 1200);
    undoPrevRef.current = snap;
  }, [tulipas, stageTulipas, officialTrack, stageTrack, officialAnchors, stageAnchors, stageSections]);

  const handleGlobalUndo = () => {
    let target: SurveySnapshot | null = null;
    if (undoPendingRef.current) {
      target = undoPendingRef.current;
      undoPendingRef.current = null;
      if (undoTimerRef.current !== null) window.clearTimeout(undoTimerRef.current);
    } else if (undoHistory.length > 0) {
      target = undoHistory[undoHistory.length - 1];
      setUndoHistory((prev) => prev.slice(0, -1));
    }
    if (!target) {
      setSavedToast('Nada para desfazer.');
      window.setTimeout(() => setSavedToast(''), 1600);
      return;
    }
    ++routeSeqRef.current; // cancela OSRM em andamento
    undoRestoringRef.current = true;
    cancelPendingPlacementRef.current?.();
    setTulipas(target.tulipas);
    setStageTulipas(target.stageTulipas);
    setOfficialTrack(target.officialTrack);
    setStageTrack(target.stageTrack);
    setOfficialAnchors(target.officialAnchors);
    setStageAnchors(target.stageAnchors);
    officialAnchorsRef.current = target.officialAnchors;
    stageAnchorsRef.current = target.stageAnchors;
    officialAnchorIndicesRef.current = computeAnchorIndicesForTrack(
      target.officialTrack,
      target.officialAnchors
    );
    stageAnchorIndicesRef.current = computeAnchorIndicesForTrack(
      target.stageTrack,
      target.stageAnchors
    );
    setStageSections(target.stageSections);
    setOdoKm(target.odoKm);
    setRoutePointMenu(null);
    setTappedCoord(null);
    setTappedRouteAnchor(null);
    setSavedToast('Ação desfeita.');
    window.setTimeout(() => setSavedToast(''), 1800);
  };
  const handleGlobalUndoRef = useRef(handleGlobalUndo);
  handleGlobalUndoRef.current = handleGlobalUndo;
  const canUndo = undoHistory.length > 0 || undoPendingRef.current !== null;

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (!(ev.ctrlKey || ev.metaKey) || ev.key.toLowerCase() !== 'z' || ev.shiftKey) return;
      const el = ev.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
      ev.preventDefault();
      handleGlobalUndoRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Compositor Interativo de Tulipas CBA & Sincronia Mapa <-> Planilha
  const [showComposerModal, setShowComposerModal] = useState(false);
  const [editingTulipaIdx, setEditingTulipaIdx] = useState<number | null>(null);
  const [selectedRefId, setSelectedRefId] = useState<number | null>(null);

  const composerRoutePoints = useMemo(() => {
    if (activeTrack.length >= 2) {
      return activeTrack.map((p) => ({ lat: p.lat, lon: p.lon }));
    }
    return activeTulipas
      .filter((t) => Number.isFinite(t.lat) && Number.isFinite(t.lon) && (t.lat !== 0 || t.lon !== 0))
      .map((t) => ({ lat: t.lat, lon: t.lon }));
  }, [activeTrack, activeTulipas]);

  const eventCategories = useMemo(() => resolveEventCategories(event), [event]);

  // Nova Dupla
  const [newTeam, setNewTeam] = useState<{
    carNumber: string;
    category: RallyCategory;
    vehicle: string;
    pilotName: string;
    pilotEmail: string;
    navigatorName: string;
    navigatorEmail: string;
    startTime: string;
  }>({
    carNumber: '',
    category: eventCategories[0] || 'Graduado',
    vehicle: '',
    pilotName: '',
    pilotEmail: '',
    navigatorName: '',
    navigatorEmail: '',
    startTime: '09:05:00',
  });
  const [exportingKind, setExportingKind] = useState<string | null>(null);

  useEffect(() => {
    processorRef.current.setCalibrationPct(factorToCalibrationPct(odometerFactor));
  }, [odometerFactor]);

  // GPS live watcher via Foreground Service (BackgroundGpsService) + gravação automática do track ativo
  useEffect(() => {
    if (!gpsRunning) return;
    let active = true;
    let handleRef: { stop: () => Promise<void> } | null = null;

    void backgroundGpsService
      .startWatcher({
        backgroundTitle: 'PitStop Levantamento · GPS Ativo',
        backgroundMessage: 'Gravando pista oficial e referências em segundo plano.',
        distanceFilterM: 0,
        onFix: (fix) => {
          if (!active) return;
          const snap = processorRef.current.ingestFix({
            lat: fix.lat,
            lon: fix.lon,
            timestampMs: fix.timestampMs,
            accuracyM: fix.accuracyM,
            speedMs: fix.speedMs,
            source: 'internal',
          });
          setOdoKm(snap.odometerKm);
          setSpeedKmh(snap.speedKmh);
          setHzMode(snap.hzMode);
          if (snap.lastLat !== null && snap.lastLon !== null) {
            const coord = { lat: snap.lastLat, lon: snap.lastLon };
            setLastCoord(coord);
            if (creatorModeRef.current === 'velocidade') {
              const sec = activeStageSectionRef.current;
              setStageTrack((prev) => {
                const last = prev[prev.length - 1];
                if (
                  !last ||
                  Math.abs(snap.odometerKm - last.km) >= 0.003 ||
                  haversineMeters(last.lat, last.lon, coord.lat, coord.lon) >= 4
                ) {
                  return [
                    ...prev,
                    {
                      lat: Number(coord.lat.toFixed(6)),
                      lon: Number(coord.lon.toFixed(6)),
                      km: Number(snap.odometerKm.toFixed(3)),
                      speedKmh: Number(snap.speedKmh.toFixed(1)),
                      stageSectionId: sec?.id,
                      stageBlockKind: sec?.blockKind || 'DESL',
                    },
                  ];
                }
                return prev;
              });
            } else {
              setOfficialTrack((prev) => {
                const last = prev[prev.length - 1];
                if (
                  !last ||
                  Math.abs(snap.odometerKm - last.km) >= 0.003 ||
                  haversineMeters(last.lat, last.lon, coord.lat, coord.lon) >= 4
                ) {
                  return [
                    ...prev,
                    {
                      lat: Number(coord.lat.toFixed(6)),
                      lon: Number(coord.lon.toFixed(6)),
                      km: Number(snap.odometerKm.toFixed(3)),
                      speedKmh: Number(snap.speedKmh.toFixed(1)),
                    },
                  ];
                }
                return prev;
              });
            }
          }
        },
      })
      .then((handle) => {
        if (!active) {
          void handle.stop();
          return;
        }
        handleRef = handle;
      });

    const drTimer = window.setInterval(() => {
      const snap = processorRef.current.stepDeadReckoning(Date.now(), true);
      setOdoKm(snap.odometerKm);
      setSpeedKmh(snap.speedKmh);
    }, 50);

    return () => {
      active = false;
      window.clearInterval(drTimer);
      if (handleRef) {
        void handleRef.stop();
      }
      if (creatorModeRef.current === 'velocidade') {
        const trk = stageTrackRef.current;
        if (trk.length >= 2) {
          const derived = deriveAnchorsFromTrack(trk);
          setStageAnchors(derived);
          stageAnchorIndicesRef.current = computeAnchorIndicesForTrack(trk, derived);
        }
      } else {
        const trk = officialTrackRef.current;
        if (trk.length >= 2) {
          const derived = deriveAnchorsFromTrack(trk);
          setOfficialAnchors(derived);
          officialAnchorIndicesRef.current = computeAnchorIndicesForTrack(trk, derived);
        }
      }
    };
  }, [gpsRunning]);

  // Inicializa Leaflet Map quando na aba Levantamento
  useEffect(() => {
    if (activeSubTab !== 'levantamento') return;
    const el = mapContainerRef.current;
    if (!el || mapRef.current) return;

    const map = L.map(el, {
      center: [lastCoord.lat, lastCoord.lon],
      zoom: 16,
      zoomControl: false,
      attributionControl: false,
    });

    const streets = createPitStopOfflineTileLayer('streets', 18);
    const satellite = createPitStopOfflineTileLayer('satellite', 18);
    baseLayersRef.current = { streets, satellite };
    if (mapStyle === 'satellite') {
      satellite.addTo(map);
    } else {
      streets.addTo(map);
    }

    const overlay = L.layerGroup().addTo(map);
    overlayLayerRef.current = overlay;

    const car = L.circleMarker([lastCoord.lat, lastCoord.lon], {
      radius: 8,
      color: '#FFFFFF',
      weight: 3,
      fillColor: '#10B981',
      fillOpacity: 1,
    }).addTo(map);
    carMarkerRef.current = car;

    map.on('dragstart', () => {
      setAutoFollow(false);
    });

    map.on('movestart zoomstart', () => {
      setRoutePointMenu(null);
    });

    map.on('click', (ev: L.LeafletMouseEvent) => {
      const lat = Number(ev.latlng.lat.toFixed(6));
      const lon = Number(ev.latlng.lng.toFixed(6));
      if (handleMapClickRef.current) {
        handleMapClickRef.current(lat, lon);
      } else {
        setTappedCoord({ lat, lon });
      }
    });

    const initialTrackForBounds =
      creatorMode === 'velocidade' ? stageTrack : officialTrack;
    const initialTulipasForBounds =
      creatorMode === 'velocidade' ? stageTulipas : tulipas;
    const allLatLngs: [number, number][] = [
      ...initialTrackForBounds.map((p) => [p.lat, p.lon] as [number, number]),
      ...initialTulipasForBounds
        .filter((t) => t.lat && t.lon)
        .map((t) => [t.lat, t.lon] as [number, number]),
      ...(creatorMode === 'regularidade' ? pcs.map((p) => [p.lat, p.lon] as [number, number]) : []),
    ];
    if (allLatLngs.length >= 2) {
      map.fitBounds(L.latLngBounds(allLatLngs), { padding: [36, 36], maxZoom: 17 });
      setAutoFollow(false);
    }

    mapRef.current = map;
    const resizeTimer = window.setTimeout(() => map.invalidateSize(), 150);
    return () => {
      window.clearTimeout(resizeTimer);
      map.remove();
      mapRef.current = null;
      baseLayersRef.current = null;
      overlayLayerRef.current = null;
      carMarkerRef.current = null;
    };
  }, [activeSubTab]);

  // Recalcula tamanho do mapa ao alternar aba no celular
  useEffect(() => {
    if (activeSubTab === 'levantamento' && mobilePane === 'map' && mapRef.current) {
      const t = window.setTimeout(() => mapRef.current?.invalidateSize(), 120);
      return () => window.clearTimeout(t);
    }
  }, [activeSubTab, mobilePane]);

  // Alterna camada Satélite / Ruas
  useEffect(() => {
    const map = mapRef.current;
    const layers = baseLayersRef.current;
    if (!map || !layers) return;
    if (mapStyle === 'satellite') {
      if (map.hasLayer(layers.streets)) map.removeLayer(layers.streets);
      if (!map.hasLayer(layers.satellite)) layers.satellite.addTo(map);
    } else {
      if (map.hasLayer(layers.satellite)) map.removeLayer(layers.satellite);
      if (!map.hasLayer(layers.streets)) layers.streets.addTo(map);
    }
  }, [mapStyle]);

  // Atualiza marcador do carro & auto-follow
  useEffect(() => {
    const map = mapRef.current;
    const car = carMarkerRef.current;
    if (!map || !car) return;
    car.setLatLng([lastCoord.lat, lastCoord.lon]);
    if (autoFollow) {
      map.panTo([lastCoord.lat, lastCoord.lon], { animate: true, duration: 0.25 });
    }
  }, [lastCoord, autoFollow]);


  const handleChangeOdometerFactor = (rawVal: string) => {
    const num = Number(rawVal.replace(',', '.'));
    if (!Number.isFinite(num) || num < 0.8 || num > 1.25) {
      setOdometerFactor(Number.isFinite(num) ? num : 1);
      return;
    }
    const cleanFactor = Number(num.toFixed(4));
    setOdometerFactor(cleanFactor);

    if (isVelocidadeMode) {
      const recalcTrack = recalculateStageTrackDistances(stageTrack, cleanFactor);
      setStageTrack(recalcTrack);
      const mapped = stageTulipas.map((t) => {
        if (typeof t.routePointIndex === 'number' && recalcTrack[t.routePointIndex]) {
          const km = recalcTrack[t.routePointIndex].km;
          return { ...t, totalKm: km, distanceAlongRouteKm: km };
        }
        return t;
      });
      const res = recalculateStageRoadbook(mapped, stageSections, recalcTrack);
      setStageTulipas(res.tulipas);
      setStageSections(res.sections);
      setOdoKm(res.totalKm);
    } else {
      const recalcTrack = recalculateTrackDistances(officialTrack, cleanFactor);
      setOfficialTrack(recalcTrack);
      const mapped = tulipas.map((t) => {
        if (typeof t.routePointIndex === 'number' && recalcTrack[t.routePointIndex]) {
          const km = recalcTrack[t.routePointIndex].km;
          return { ...t, totalKm: km, distanceAlongRouteKm: km };
        }
        return t;
      });
      const synced = enrichTulipasWithRouteCap(
        calculateRoadbookIdealTimes(mapped, speedMode),
        recalcTrack,
        true
      );
      setTulipas(synced);
      if (recalcTrack.length > 0) setOdoKm(recalcTrack[recalcTrack.length - 1].km);
    }
  };

  const handleImportGeoTrackFile = async (file: File) => {
    setImportingGeoTrack(true);
    try {
      const res = await parseUniversalGeoTrackWithCalibration(file, odometerFactor, {
        activeSectionId: isVelocidadeMode ? activeStageSection?.id : undefined,
        activeBlockKind: isVelocidadeMode ? activeStageSection?.blockKind || 'DESL' : undefined,
      });

      if (res.track.length < 2) {
        setSavedToast('Arquivo sem pontos de rota válidos.');
        window.setTimeout(() => setSavedToast(''), 2400);
        return;
      }

      if (isVelocidadeMode) {
        setStageTrack(res.track);
        const importedAnchors = deriveAnchorsFromTrack(res.track);
        setStageAnchors(importedAnchors);
        stageAnchorIndicesRef.current = computeAnchorIndicesForTrack(res.track, importedAnchors);
        const nextTulipas =
          res.waypointTulipas.length > 0 ? res.waypointTulipas : stageTulipas;
        const synced = recalculateStageRoadbook(nextTulipas, stageSections, res.track);
        setStageTulipas(synced.tulipas);
        setStageSections(synced.sections);
        setOdoKm(synced.totalKm);
      } else {
        const plainTrack = res.track.map((pt) => ({
          lat: pt.lat,
          lon: pt.lon,
          km: pt.km,
          speedKmh: pt.speedKmh,
        }));
        setOfficialTrack(plainTrack);
        const importedAnchors = deriveAnchorsFromTrack(plainTrack);
        setOfficialAnchors(importedAnchors);
        officialAnchorIndicesRef.current = computeAnchorIndicesForTrack(
          plainTrack,
          importedAnchors
        );
        if (res.waypointTulipas.length > 0) {
          const synced = enrichTulipasWithRouteCap(
            calculateRoadbookIdealTimes(res.waypointTulipas, speedMode),
            plainTrack,
            true
          );
          setTulipas(synced);
        }
        setOdoKm(res.totalKm);
      }

      const map = mapRef.current;
      if (map && res.track.length >= 2) {
        map.fitBounds(
          L.latLngBounds(res.track.map((p) => [p.lat, p.lon] as [number, number])),
          { padding: [36, 36], maxZoom: 17 }
        );
        setAutoFollow(false);
      }

      setSurveyStageMode(res.waypointTulipas.length > 0 ? 'place_refs' : 'trace_route');
      setSavedToast(
        `${res.documentName} importado (${res.totalKm.toFixed(3)} km · fator ${odometerFactor.toFixed(4)})!`
      );
      window.setTimeout(() => setSavedToast(''), 3000);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao importar trilha GPX/KML/KMZ.';
      setSavedToast(msg);
      window.setTimeout(() => setSavedToast(''), 3000);
    } finally {
      setImportingGeoTrack(false);
    }
  };

  const handleAddStageSection = (kind: StageBlockKind) => {
    const countSame = stageSections.filter((s) => s.blockKind === kind).length + 1;
    const defaultName =
      kind === 'SS'
        ? `SS ${countSame} / PE ${countSame}`
        : kind === 'DESL'
          ? `Deslocamento ${countSame}`
          : kind === 'REAGR'
            ? `Reagrupamento ${countSame}`
            : kind === 'PARK'
              ? `Parque de Apoio ${countSame}`
              : kind === 'ZVC'
                ? `ZVC ${countSame}`
                : `Neutralização ${countSame}`;
    const newSec: StageSectionHeader = {
      id: `sec_${kind.toLowerCase()}_${Date.now()}`,
      blockKind: kind,
      name: defaultName,
      dayLabel: activeStageSection?.dayLabel || 'Dia 1',
      sectionLabel: activeStageSection?.sectionLabel || 'Seção 1',
      firstCarIdealTime: '09:00',
      idealDurationStr: kind === 'SS' ? '00:15' : '00:25',
      timeAllowedStr: kind === 'SS' ? '00:25' : '00:35',
      chCode: kind === 'DESL' ? `CH ${countSame}` : undefined,
      maxSpeedZvcKmh: kind === 'ZVC' ? 40 : undefined,
    };
    const nextSections = [...stageSections, newSec];
    const res = recalculateStageRoadbook(stageTulipas, nextSections, stageTrack);
    setStageSections(res.sections);
    setStageTulipas(res.tulipas);
    setActiveStageSectionId(newSec.id);
    setSavedToast(`Bloco "${defaultName}" criado e selecionado.`);
    window.setTimeout(() => setSavedToast(''), 2000);
  };

  const handleUpdateStageSection = (id: string, patch: Partial<StageSectionHeader>) => {
    const updated = stageSections.map((s) => (s.id === id ? { ...s, ...patch } : s));
    const res = recalculateStageRoadbook(stageTulipas, updated, stageTrack);
    setStageSections(res.sections);
    setStageTulipas(res.tulipas);
  };

  const handleDeleteStageSection = (id: string) => {
    if (stageSections.length <= 1) return;
    const nextSections = stageSections.filter((s) => s.id !== id);
    const fallbackId = nextSections[0].id;
    const fallbackKind = nextSections[0].blockKind;
    const nextTulipas = stageTulipas.map((t) =>
      t.stageSectionId === id ? { ...t, stageSectionId: fallbackId, stageBlockKind: fallbackKind } : t
    );
    const nextTrack = stageTrack.map((pt) =>
      pt.stageSectionId === id ? { ...pt, stageSectionId: fallbackId, stageBlockKind: fallbackKind } : pt
    );
    const res = recalculateStageRoadbook(nextTulipas, nextSections, nextTrack);
    setStageSections(res.sections);
    setStageTulipas(res.tulipas);
    setStageTrack(nextTrack);
    if (activeStageSectionId === id) {
      setActiveStageSectionId(fallbackId);
    }
  };


  const handleApplyStandardStageTemplate = () => {
    const template = createStandardStageSectionTemplate(stageSections);
    const nextSections = [...stageSections, ...template];
    const res = recalculateStageRoadbook(stageTulipas, nextSections, stageTrack);
    setStageSections(res.sections);
    setStageTulipas(res.tulipas);
    setActiveStageSectionId(template[1]?.id || template[0].id);
    setSavedToast('Modelo de seção acrescentado ao final (nada foi apagado).');
    window.setTimeout(() => setSavedToast(''), 2500);
  };

  const handleDuplicateStageSection = (sectionId: string) => {
    const result = duplicateStageSection({
      sections: stageSections,
      tulipas: stageTulipas,
      track: stageTrack,
      sectionId,
    });
    if (!result.newSectionId) return;
    setStageSections(result.sections);
    setStageTulipas(result.tulipas);
    setStageTrack(result.track);
    setStageAnchors(deriveAnchorsFromTrack(result.track));
    setActiveStageSectionId(result.newSectionId);
    setSavedToast(
      `Bloco duplicado logo depois do original (+${result.shiftKm.toFixed(3)} km nos seguintes). Confira e salve.`
    );
    window.setTimeout(() => setSavedToast(''), 3000);
  };

  const applyTrackReshapeAndCascade = (
    nextTrackRaw: StageTrackPoint[] | Array<{ lat: number; lon: number; km?: number; speedKmh?: number }>,
    currentTulipas: RoadbookTulipa[],
    toastMsg?: string,
    vertexShift?: { atIdx: number; delta: number },
    forceRematchTrackIndices = false
  ) => {
    if (isVelocidadeMode) {
      const recalculatedTrack = recalculateStageTrackDistances(
        nextTrackRaw.map((pt) => ({
          ...pt,
          stageSectionId:
            (pt as StageTrackPoint).stageSectionId || activeStageSection?.id,
          stageBlockKind:
            (pt as StageTrackPoint).stageBlockKind || activeStageSection?.blockKind || 'DESL',
        })),
        odometerFactor
      );
      setStageTrack(recalculatedTrack);
      stageAnchorIndicesRef.current = computeAnchorIndicesForTrack(
        recalculatedTrack,
        stageAnchorsRef.current
      );

      if (currentTulipas.length > 0 && recalculatedTrack.length >= 2) {
        let minIdx = 0;
        const mapped = currentTulipas.map((t, ti) => {
          if (ti === 0 && (t.totalKm ?? 0) <= 0.001) {
            minIdx = 0;
            return { ...t, totalKm: 0, distanceAlongRouteKm: 0, routePointIndex: 0 };
          }
          let nextRouteIdx = t.routePointIndex;
          if (typeof nextRouteIdx === 'number' && vertexShift && nextRouteIdx > vertexShift.atIdx) {
            nextRouteIdx = Math.max(
              0,
              Math.min(recalculatedTrack.length - 1, nextRouteIdx + vertexShift.delta)
            );
          }
          if (
            !forceRematchTrackIndices &&
            typeof nextRouteIdx === 'number' &&
            nextRouteIdx >= 0 &&
            nextRouteIdx < recalculatedTrack.length &&
            haversineMeters(
              recalculatedTrack[nextRouteIdx].lat,
              recalculatedTrack[nextRouteIdx].lon,
              t.lat,
              t.lon
            ) <= 220
          ) {
            minIdx = Math.max(minIdx, nextRouteIdx);
            const kmAtPoint = recalculatedTrack[nextRouteIdx]?.km ?? t.totalKm;
            return {
              ...t,
              routePointIndex: nextRouteIdx,
              distanceAlongRouteKm: Number(kmAtPoint.toFixed(3)),
              totalKm: Number(kmAtPoint.toFixed(3)),
            };
          }
          const matchedIdx = findNearestTrackIndexMonotonic(recalculatedTrack, t.lat, t.lon, minIdx);
          minIdx = Math.max(minIdx, matchedIdx);
          const kmAtPoint = recalculatedTrack[matchedIdx]?.km ?? t.totalKm;
          return {
            ...t,
            routePointIndex: matchedIdx,
            distanceAlongRouteKm: Number(kmAtPoint.toFixed(3)),
            totalKm: Number(kmAtPoint.toFixed(3)),
          };
        });
        const stageRes = recalculateStageRoadbook(mapped, stageSections, recalculatedTrack);
        setStageTulipas(stageRes.tulipas);
        setStageSections(stageRes.sections);
        setOdoKm(stageRes.totalKm);
      } else if (recalculatedTrack.length >= 1) {
        setOdoKm(recalculatedTrack[recalculatedTrack.length - 1]?.km ?? 0);
      }
      if (toastMsg) {
        setSavedToast(toastMsg);
        window.setTimeout(() => setSavedToast(''), 2000);
      }
      return;
    }

    const recalculatedTrack = recalculateTrackDistances(nextTrackRaw, odometerFactor);
    setOfficialTrack(recalculatedTrack);
    officialAnchorIndicesRef.current = computeAnchorIndicesForTrack(
      recalculatedTrack,
      officialAnchorsRef.current
    );

    if (currentTulipas.length > 0 && recalculatedTrack.length >= 2) {
      let minIdx = 0;
      const mapped = currentTulipas.map((t, ti) => {
        if (ti === 0 && (t.totalKm ?? 0) <= 0.001) {
          minIdx = 0;
          return {
            ...t,
            totalKm: 0,
            distanceAlongRouteKm: 0,
            routePointIndex: 0,
          };
        }

        // Preserva vínculo exato com o segmento/laço quando routePointIndex existe e não houve reroteamento total
        let nextRouteIdx = t.routePointIndex;
        if (typeof nextRouteIdx === 'number' && vertexShift && nextRouteIdx > vertexShift.atIdx) {
          nextRouteIdx = Math.max(0, Math.min(recalculatedTrack.length - 1, nextRouteIdx + vertexShift.delta));
        }

        if (
          !forceRematchTrackIndices &&
          typeof nextRouteIdx === 'number' &&
          nextRouteIdx >= 0 &&
          nextRouteIdx < recalculatedTrack.length &&
          haversineMeters(
            recalculatedTrack[nextRouteIdx].lat,
            recalculatedTrack[nextRouteIdx].lon,
            t.lat,
            t.lon
          ) <= 220
        ) {
          minIdx = Math.max(minIdx, nextRouteIdx);
          const kmAtPoint = recalculatedTrack[nextRouteIdx]?.km ?? t.totalKm;
          return {
            ...t,
            routePointIndex: nextRouteIdx,
            distanceAlongRouteKm: Number(kmAtPoint.toFixed(3)),
            totalKm: Number(kmAtPoint.toFixed(3)),
          };
        }

        const matchedIdx = findNearestTrackIndexMonotonic(recalculatedTrack, t.lat, t.lon, minIdx);
        minIdx = Math.max(minIdx, matchedIdx);
        const kmAtPoint = recalculatedTrack[matchedIdx]?.km ?? t.totalKm;
        return {
          ...t,
          routePointIndex: matchedIdx,
          distanceAlongRouteKm: Number(kmAtPoint.toFixed(3)),
          totalKm: Number(kmAtPoint.toFixed(3)),
        };
      });
      const cascaded = enrichTulipasWithRouteCap(
        calculateRoadbookIdealTimes(sortTulipasChronologically(mapped), speedMode),
        recalculatedTrack,
        true
      );
      setTulipas(cascaded);
      if (cascaded.length > 0) {
        setOdoKm(
          recalculatedTrack[recalculatedTrack.length - 1]?.km ??
            cascaded[cascaded.length - 1].totalKm
        );
      }
    } else if (recalculatedTrack.length >= 1) {
      setOdoKm(recalculatedTrack[recalculatedTrack.length - 1]?.km ?? 0);
    }

    if (toastMsg) {
      setSavedToast(toastMsg);
      window.setTimeout(() => setSavedToast(''), 2000);
    }
  };

  const getBaseTrackForEdit = (): StageTrackPoint[] => {
    if (activeTrack.length >= 2) return activeTrack as StageTrackPoint[];
    return activeTulipas
      .filter((t) => t.lat && t.lon)
      .map((t) => ({
        lat: t.lat,
        lon: t.lon,
        km: t.totalKm,
        speedKmh: (t.avgSpeedKmhA ?? t.avgSpeedKmh) ?? undefined,
        stageSectionId: t.stageSectionId,
        stageBlockKind: t.stageBlockKind,
      }));
  };

  const getBaseAnchorsForEdit = (): RouteAnchorPoint[] => {
    const existing = isVelocidadeMode ? stageAnchorsRef.current : officialAnchorsRef.current;
    if (existing.length > 0) return existing;
    const trk = getBaseTrackForEdit();
    if (trk.length > 0) return deriveAnchorsFromTrack(trk);
    return [];
  };

  /**
   * Recalcula a routePolyline EXCLUSIVAMENTE na ordem sequencial dos anchorPoints (A[0] -> A[1] -> A[2]...),
   * substituindo integralmente a polilinha anterior para eliminar 100% de teias de aranha e triângulos sobrepostos.
   */
  const rerouteFromAnchors = (
    nextAnchors: RouteAnchorPoint[],
    opts?: { pushUndo?: boolean; toastMsg?: string }
  ) => {
    const curModeIsVel = creatorModeRef.current === 'velocidade';
    const currentTrackSnapshot = (curModeIsVel ? stageTrackRef.current : officialTrackRef.current).map(
      (pt) => ({ ...pt })
    );
    const currentAnchorsSnapshot = (
      curModeIsVel ? stageAnchorsRef.current : officialAnchorsRef.current
    ).map((a) => ({ ...a }));

    if (opts?.pushUndo) {
      if (curModeIsVel) {
        setStageTraceUndoHistory((prev) => [
          ...prev.slice(-39),
          { track: currentTrackSnapshot as StageTrackPoint[], anchors: currentAnchorsSnapshot },
        ]);
      } else {
        setTraceUndoHistory((prev) => [
          ...prev.slice(-39),
          { track: currentTrackSnapshot, anchors: currentAnchorsSnapshot },
        ]);
      }
    }

    const reqId = ++routeSeqRef.current;

    if (curModeIsVel) {
      stageAnchorsRef.current = nextAnchors;
      setStageAnchors(nextAnchors);
    } else {
      officialAnchorsRef.current = nextAnchors;
      setOfficialAnchors(nextAnchors);
    }

    if (nextAnchors.length === 0) {
      if (curModeIsVel) {
        stageAnchorIndicesRef.current = [];
        setStageTrack([]);
      } else {
        officialAnchorIndicesRef.current = [];
        setOfficialTrack([]);
      }
      setOdoKm(0);
      return;
    }

    if (nextAnchors.length === 1) {
      const a0 = nextAnchors[0];
      const singlePt: StageTrackPoint = {
        lat: a0.lat,
        lon: a0.lon,
        km: 0,
        speedKmh: tAvg,
        stageSectionId: a0.stageSectionId || activeStageSectionRef.current?.id,
        stageBlockKind: a0.stageBlockKind || activeStageSectionRef.current?.blockKind || 'DESL',
      };
      if (curModeIsVel) {
        stageAnchorIndicesRef.current = [0];
        setStageTrack([singlePt]);
      } else {
        officialAnchorIndicesRef.current = [0];
        setOfficialTrack([{ lat: singlePt.lat, lon: singlePt.lon, km: 0, speedKmh: singlePt.speedKmh }]);
      }
      setOdoKm(0);
      return;
    }

    const stitchLegs = (legs: Array<Array<{ lat: number; lon: number }>>) => {
      const stitched: StageTrackPoint[] = [];
      const anchorIndices: number[] = [0];
      for (let i = 0; i < legs.length; i += 1) {
        const rawLeg = legs[i];
        const cleanedLeg = cleanRouteBacktrackSpikes(
          rawLeg.length >= 2
            ? rawLeg
            : [
                { lat: nextAnchors[i].lat, lon: nextAnchors[i].lon },
                { lat: nextAnchors[i + 1].lat, lon: nextAnchors[i + 1].lon },
              ]
        );
        const legSecId =
          nextAnchors[i].stageSectionId ||
          nextAnchors[i + 1].stageSectionId ||
          activeStageSectionRef.current?.id;
        const legBlockKind =
          nextAnchors[i].stageBlockKind ||
          nextAnchors[i + 1].stageBlockKind ||
          activeStageSectionRef.current?.blockKind ||
          'DESL';

        const sliceStart = i === 0 ? 0 : 1;
        for (let k = sliceStart; k < cleanedLeg.length; k += 1) {
          stitched.push({
            lat: Number(cleanedLeg[k].lat.toFixed(6)),
            lon: Number(cleanedLeg[k].lon.toFixed(6)),
            km: 0,
            speedKmh: tAvg,
            stageSectionId: legSecId,
            stageBlockKind: legBlockKind,
          });
        }
        anchorIndices.push(Math.max(0, stitched.length - 1));
      }
      return { stitched, anchorIndices };
    };

    if (traceSnapMode === 'direct') {
      const directLegs = nextAnchors.slice(0, -1).map((a, i) => [a, nextAnchors[i + 1]]);
      const { stitched, anchorIndices } = stitchLegs(directLegs);
      if (curModeIsVel) {
        stageAnchorIndicesRef.current = anchorIndices;
      } else {
        officialAnchorIndicesRef.current = anchorIndices;
      }
      applyTrackReshapeAndCascade(stitched, activeTulipasRef.current, opts?.toastMsg, undefined, true);
      return;
    }

    // Pré-visualização imediata usando trechos em cache e linha reta para os recém-movidos
    const previewLegs = nextAnchors.slice(0, -1).map((a, i) => {
      const b = nextAnchors[i + 1];
      const key = `${a.lat.toFixed(5)},${a.lon.toFixed(5)}->${b.lat.toFixed(5)},${b.lon.toFixed(5)}`;
      return osrmRouteCache.get(key) || [a, b];
    });
    const preview = stitchLegs(previewLegs);
    if (curModeIsVel) {
      stageAnchorIndicesRef.current = preview.anchorIndices;
      const previewStage = recalculateStageTrackDistances(preview.stitched, odometerFactor);
      setStageTrack(previewStage);
      setOdoKm(previewStage[previewStage.length - 1]?.km ?? 0);
    } else {
      officialAnchorIndicesRef.current = preview.anchorIndices;
      const previewReg = recalculateTrackDistances(preview.stitched, odometerFactor);
      setOfficialTrack(previewReg);
      setOdoKm(previewReg[previewReg.length - 1]?.km ?? 0);
    }

    void Promise.all(
      nextAnchors.slice(0, -1).map((a, i) => fetchOsrmRoadRoute(a, nextAnchors[i + 1]))
    ).then((roadLegs) => {
      if (routeSeqRef.current !== reqId) return;
      const { stitched, anchorIndices } = stitchLegs(roadLegs);
      if (curModeIsVel) {
        stageAnchorIndicesRef.current = anchorIndices;
      } else {
        officialAnchorIndicesRef.current = anchorIndices;
      }
      applyTrackReshapeAndCascade(stitched, activeTulipasRef.current, opts?.toastMsg, undefined, true);
    });
  };

  // Recálculo instantâneo em cascata (polilinha pelas estradas OSRM, WGS-84 e tempos + CAP) ao arrastar pino
  const handleDragTulipaPin = (idx: number, newLat: number, newLon: number) => {
    const fixedLat = Number(newLat.toFixed(6));
    const fixedLon = Number(newLon.toFixed(6));
    const currentList = activeTulipas;
    const oldT = currentList[idx];
    if (!oldT) return;

    const updatedCoords = currentList.map((item, i) =>
      i === idx ? { ...item, lat: fixedLat, lon: fixedLon } : { ...item }
    );

    const rebuilt: RoadbookTulipa[] = [];
    let runningKm = 0;
    for (let i = 0; i < updatedCoords.length; i++) {
      const curr = updatedCoords[i];
      if (i === 0) {
        runningKm = 0;
      } else {
        const prev = updatedCoords[i - 1];
        const origCurr = currentList[i];
        const origPrev = currentList[i - 1];
        const touched = i === idx || i === idx + 1;
        if (touched || activeTrack.length <= updatedCoords.length + 3) {
          const segKm =
            curr.lat && curr.lon && prev.lat && prev.lon
              ? (haversineMeters(prev.lat, prev.lon, curr.lat, curr.lon) / 1000) * odometerFactor
              : Math.max(0, (origCurr?.totalKm ?? 0) - (origPrev?.totalKm ?? 0));
          runningKm += segKm;
        } else {
          const origSegKm = Math.max(0, (origCurr?.totalKm ?? 0) - (origPrev?.totalKm ?? 0));
          runningKm += origSegKm;
        }
      }
      rebuilt.push({
        ...curr,
        totalKm: Number(runningKm.toFixed(3)),
      });
    }

    const baseTrack = getBaseTrackForEdit();
    let bestTrackIdx = -1;
    let bestDist = Number.POSITIVE_INFINITY;
    baseTrack.forEach((pt, ti) => {
      const d = haversineMeters(oldT.lat, oldT.lon, pt.lat, pt.lon);
      if (d < bestDist) {
        bestDist = d;
        bestTrackIdx = ti;
      }
    });

    const editedTrackRaw =
      bestTrackIdx >= 0
        ? baseTrack.map((pt, ti) =>
            ti === bestTrackIdx ? { ...pt, lat: fixedLat, lon: fixedLon } : pt
          )
        : rebuilt
            .filter((t) => t.lat && t.lon)
            .map((t) => ({
              lat: t.lat,
              lon: t.lon,
              km: t.totalKm,
              speedKmh: (t.avgSpeedKmhA ?? t.avgSpeedKmh) ?? undefined,
              stageSectionId: t.stageSectionId,
              stageBlockKind: t.stageBlockKind,
            }));

    if (isVelocidadeMode) {
      const editedStageTrack = recalculateStageTrackDistances(editedTrackRaw, odometerFactor);
      const res = recalculateStageRoadbook(rebuilt, stageSections, editedStageTrack);
      setStageTulipas(res.tulipas);
      setStageSections(res.sections);
      setStageTrack(editedStageTrack);
      setOdoKm(res.totalKm);
      setSavedToast(
        `Ref #${res.tulipas[idx]?.tulipa || idx + 1} movida · Recalculando rota na estrada...`
      );
    } else {
      const editedTrack = recalculateTrackDistances(editedTrackRaw, odometerFactor);
      const immediateCascaded = enrichTulipasWithRouteCap(
        calculateRoadbookIdealTimes(rebuilt, speedMode),
        editedTrack,
        true
      );
      setTulipas(immediateCascaded);
      setOfficialTrack(editedTrack);
      if (immediateCascaded.length > 0) {
        setOdoKm(immediateCascaded[immediateCascaded.length - 1].totalKm);
      }
      setSavedToast(
        `Ref #${immediateCascaded[idx]?.tulipa || idx + 1} movida · Recalculando rota na estrada...`
      );
    }

    const reqId = ++routeSeqRef.current;
    const prevT = idx > 0 ? updatedCoords[idx - 1] : null;
    const movedT = updatedCoords[idx];
    const nextT = idx < updatedCoords.length - 1 ? updatedCoords[idx + 1] : null;

    void (async () => {
      const [segBefore, segAfter] = await Promise.all([
        prevT && prevT.lat && prevT.lon ? fetchOsrmRoadRoute(prevT, movedT) : Promise.resolve(null),
        nextT && nextT.lat && nextT.lon ? fetchOsrmRoadRoute(movedT, nextT) : Promise.resolve(null),
      ]);
      if (routeSeqRef.current !== reqId) return;

      const editedNow = getBaseTrackForEdit();
      const prevAnchorIdx = prevT
        ? findNearestTrackIndexMonotonic(editedNow, prevT.lat, prevT.lon, 0)
        : 0;
      const movedAnchorIdx = findNearestTrackIndexMonotonic(
        editedNow,
        movedT.lat,
        movedT.lon,
        prevAnchorIdx
      );
      const nextAnchorIdx = nextT
        ? findNearestTrackIndexMonotonic(editedNow, nextT.lat, nextT.lon, movedAnchorIdx)
        : Math.max(0, editedNow.length - 1);

      const movedSecId = movedT.stageSectionId || activeStageSection?.id;
      const movedKind = movedT.stageBlockKind || activeStageSection?.blockKind || 'DESL';
      const stitched: StageTrackPoint[] = [];
      if (prevT && segBefore && segBefore.length >= 2) {
        stitched.push(...editedNow.slice(0, prevAnchorIdx));
        stitched.push(
          ...segBefore.map((p) => ({
            lat: p.lat,
            lon: p.lon,
            km: 0,
            stageSectionId: movedSecId,
            stageBlockKind: movedKind,
          }))
        );
      } else {
        stitched.push(...editedNow.slice(0, movedAnchorIdx));
        stitched.push({
          lat: movedT.lat,
          lon: movedT.lon,
          km: 0,
          stageSectionId: movedSecId,
          stageBlockKind: movedKind,
        });
      }
      if (nextT && segAfter && segAfter.length >= 2) {
        stitched.push(
          ...segAfter.slice(1).map((p) => ({
            lat: p.lat,
            lon: p.lon,
            km: 0,
            stageSectionId: movedSecId,
            stageBlockKind: movedKind,
          }))
        );
        stitched.push(...editedNow.slice(nextAnchorIdx + 1));
      } else {
        stitched.push(...editedNow.slice(movedAnchorIdx + 1));
      }

      applyTrackReshapeAndCascade(
        cleanRouteBacktrackSpikes(stitched),
        updatedCoords,
        `Ref #${updatedCoords[idx]?.tulipa || idx + 1} ajustada pela via!`,
        undefined,
        true
      );
    })();
  };

  // Renderiza polilinha (Azul em Regularidade · Multi-bloco colorida em Velocidade), vértices arrastáveis, pinos numerados e badges FIA/PCs
  useEffect(() => {
    const overlay = overlayLayerRef.current;
    if (!overlay) return;
    overlay.clearLayers();

    const baseTrack = getBaseTrackForEdit();
    const polyPoints: [number, number][] = baseTrack.map((p) => [p.lat, p.lon]);

    if (polyPoints.length === 1) {
      L.circleMarker(polyPoints[0], {
        radius: 7,
        color: isVelocidadeMode ? getStageBlockColorHex(baseTrack[0]?.stageBlockKind || 'DESL') : '#0284C7',
        weight: 3,
        fillColor: '#FFFFFF',
        fillOpacity: 1,
      }).addTo(overlay);
    }

    const baseAnchors = getBaseAnchorsForEdit();
    const cachedAnchorIndices = isVelocidadeMode
      ? stageAnchorIndicesRef.current
      : officialAnchorIndicesRef.current;

    // Arrastar a LINHA da rota para outra estrada (mouse e toque), nos dois
    // modos do criador. Antes, com referências criadas o mapa abria em
    // "Colocar Tulipas" e arrastar a linha só abria o menu/movia o mapa;
    // e a linha visível (5-6 px) era difícil de pegar. Agora uma faixa
    // invisível larga captura o gesto: clique curto mantém o comportamento
    // de sempre (menu de tulipa/controle ou inserir âncora no Traçar) e
    // arrastar cria um ponto de passagem onde soltou, recalculando o trecho
    // entre as âncoras vizinhas pela estrada (OSRM, com fallback em linha
    // reta dentro de rerouteFromAnchors/fetchOsrmRoadRoute).
    const attachRouteLineInteractions = (line: L.Polyline, latLngs: [number, number][]) => {
      const baseWeight = typeof line.options.weight === 'number' ? line.options.weight : 5;
      const baseOpacity = typeof line.options.opacity === 'number' ? line.options.opacity : 0.94;

      const hitLine = L.polyline(latLngs, {
        color: '#000000',
        weight: 28,
        opacity: 0,
        lineCap: 'round',
        lineJoin: 'round',
        className: 'gufo-route-hit-line',
      }).addTo(overlay);
      hitLine.bindTooltip('Arraste a linha para mudar a rota de estrada', {
        sticky: true,
        direction: 'top',
        opacity: 0.92,
        className: 'gufo-route-drag-tooltip',
      });

      const highlight = (on: boolean) => {
        line.setStyle({
          weight: on ? baseWeight + 3 : baseWeight,
          opacity: on ? 1 : baseOpacity,
        });
      };
      hitLine.on('mouseover', () => highlight(true));
      hitLine.on('mouseout', () => highlight(false));

      const el = hitLine.getElement() as SVGElement | undefined;
      if (!el) return;
      el.style.cursor = 'grab';
      el.style.touchAction = 'none';

      el.addEventListener('pointerdown', (downEv: PointerEvent) => {
        if (gpsRunning) return;
        if (downEv.pointerType === 'mouse' && downEv.button !== 0) return;
        const map = mapRef.current;
        if (!map) return;

        downEv.preventDefault();
        downEv.stopPropagation();

        const startX = downEv.clientX;
        const startY = downEv.clientY;
        const startLatLng = map.mouseEventToLatLng(downEv as unknown as MouseEvent);
        const segIdx = findBestInsertionSegmentIndex(polyPoints, startLatLng.lat, startLatLng.lng);
        const legIdx = resolveAnchorLegIndex(segIdx, baseAnchors, baseTrack, cachedAnchorIndices);
        const inheritPt = baseTrack[segIdx];
        const prevAnchor = baseAnchors[legIdx];
        const nextAnchor = baseAnchors[legIdx + 1];
        const startPt: [number, number] = prevAnchor
          ? [prevAnchor.lat, prevAnchor.lon]
          : polyPoints[segIdx];
        const endPt: [number, number] = nextAnchor
          ? [nextAnchor.lat, nextAnchor.lon]
          : polyPoints[Math.min(segIdx + 1, polyPoints.length - 1)];

        let dragging = false;
        let lastLatLng = startLatLng;
        let previewLine: L.Polyline | null = null;
        let previewDot: L.Marker | null = null;

        map.dragging.disable();
        try {
          el.setPointerCapture(downEv.pointerId);
        } catch {
          // captura é só um reforço; os listeners na janela cobrem o gesto
        }

        const beginDrag = () => {
          dragging = true;
          hitLine.closeTooltip();
          setRoutePointMenu(null);
          el.style.cursor = 'grabbing';
          highlight(true);
          previewLine = L.polyline([startPt, [lastLatLng.lat, lastLatLng.lng], endPt], {
            color: '#FBBF24',
            weight: 4,
            dashArray: '6 4',
            opacity: 0.95,
            interactive: false,
          }).addTo(overlay);
          previewDot = L.marker([lastLatLng.lat, lastLatLng.lng], {
            interactive: false,
            zIndexOffset: 650,
            icon: L.divIcon({
              html: '<div style="width:15px;height:15px;border-radius:9999px;background:#FFFFFF;border:3px solid #0284C7;box-shadow:0 2px 6px rgba(0,0,0,0.75);"></div>',
              className: '',
              iconSize: [15, 15],
              iconAnchor: [7, 7],
            }),
          }).addTo(overlay);
        };

        const onMove = (moveEv: PointerEvent) => {
          if (moveEv.pointerId !== downEv.pointerId) return;
          lastLatLng = map.mouseEventToLatLng(moveEv as unknown as MouseEvent);
          if (!dragging) {
            if (Math.hypot(moveEv.clientX - startX, moveEv.clientY - startY) < 7) return;
            beginDrag();
          }
          moveEv.preventDefault();
          previewLine?.setLatLngs([startPt, [lastLatLng.lat, lastLatLng.lng], endPt]);
          previewDot?.setLatLng(lastLatLng);
        };

        const cleanup = () => {
          window.removeEventListener('pointermove', onMove, true);
          window.removeEventListener('pointerup', onUp, true);
          window.removeEventListener('pointercancel', onCancel, true);
          map.dragging.enable();
          hitLine.closeTooltip();
          el.style.cursor = 'grab';
          highlight(false);
          if (previewLine && overlay.hasLayer(previewLine)) overlay.removeLayer(previewLine);
          if (previewDot && overlay.hasLayer(previewDot)) overlay.removeLayer(previewDot);
        };

        // O clique que o navegador dispara depois do pointerup não pode
        // cair no handler de clique do mapa (senão insere âncora no fim da
        // rota / reabre menu por cima do arrasto).
        const suppressNextClick = () => {
          const suppress = (clickEv: MouseEvent) => {
            clickEv.preventDefault();
            clickEv.stopPropagation();
          };
          window.addEventListener('click', suppress, { capture: true, once: true });
          window.setTimeout(() => {
            window.removeEventListener('click', suppress, true);
          }, 400);
        };

        const insertAnchorAt = (lat: number, lon: number, toastMsg: string) => {
          const newAnchor: RouteAnchorPoint = {
            id: makeAnchorId(),
            lat: Number(lat.toFixed(6)),
            lon: Number(lon.toFixed(6)),
            stageSectionId: inheritPt?.stageSectionId || activeStageSection?.id,
            stageBlockKind: inheritPt?.stageBlockKind || activeStageSection?.blockKind || 'DESL',
          };
          const nextAnchors = [
            ...baseAnchors.slice(0, legIdx + 1),
            newAnchor,
            ...baseAnchors.slice(legIdx + 1),
          ];
          rerouteFromAnchors(nextAnchors, { pushUndo: true, toastMsg });
        };

        const onUp = (upEv: PointerEvent) => {
          if (upEv.pointerId !== downEv.pointerId) return;
          upEv.preventDefault();
          upEv.stopPropagation();
          const wasDragging = dragging;
          cleanup();
          suppressNextClick();
          lineMouseDownHandledRef.current = Date.now();
          if (wasDragging) {
            insertAnchorAt(lastLatLng.lat, lastLatLng.lng, 'Rota desviada para a nova estrada!');
          } else if (surveyStageMode === 'place_refs') {
            // Clique curto: comportamento de sempre (menu tulipa/controle,
            // inclusive posicionar controle armado).
            openPlaceRefMenuAtRef.current?.(
              Number(startLatLng.lat.toFixed(6)),
              Number(startLatLng.lng.toFixed(6)),
              null
            );
          } else {
            insertAnchorAt(startLatLng.lat, startLatLng.lng, 'Âncora inserida · Rota recalculada pela via!');
          }
        };

        const onCancel = (cancelEv: PointerEvent) => {
          if (cancelEv.pointerId !== downEv.pointerId) return;
          cleanup();
        };

        window.addEventListener('pointermove', onMove, true);
        window.addEventListener('pointerup', onUp, true);
        window.addEventListener('pointercancel', onCancel, true);
      });
    };

    if (polyPoints.length >= 2) {
      if (isVelocidadeMode) {
        // Divide a trilha pelos blocos contíguos (SS vermelho, DESL azul, REAGR/NEUT/PARK amarelo, ZVC laranja)
        const secMap = new Map(stageSections.map((s) => [s.id, s]));
        let segStart = 0;
        const resolvePtKind = (p: StageTrackPoint): StageBlockKind =>
          p.stageBlockKind || (p.stageSectionId ? secMap.get(p.stageSectionId)?.blockKind : undefined) || 'DESL';
        let curKind = resolvePtKind(baseTrack[0]);

        for (let i = 1; i <= baseTrack.length; i++) {
          const nextKind = i < baseTrack.length ? resolvePtKind(baseTrack[i]) : null;
          if (nextKind !== curKind || i === baseTrack.length) {
            const sliceEnd = i < baseTrack.length ? i + 1 : i;
            const segLatLngs = polyPoints.slice(segStart, sliceEnd);
            if (segLatLngs.length >= 2) {
              const colorHex = getStageBlockColorHex(curKind);
              const line = L.polyline(segLatLngs, {
                color: colorHex,
                weight: curKind === 'SS' ? 6 : 5,
                opacity: 0.94,
                interactive: false,
              }).addTo(overlay);
              attachRouteLineInteractions(line, segLatLngs);
            }
            segStart = i - 1;
            if (nextKind) curKind = nextKind;
          }
        }
      } else {
        const routeLine = L.polyline(polyPoints, {
          color: '#38BDF8',
          weight: 5,
          opacity: 0.92,
          interactive: false,
        }).addTo(overlay);
        attachRouteLineInteractions(routeLine, polyPoints);
      }

      // Renderiza EXCLUSIVAMENTE os anchorPoints reais (+ 1 ponto médio por perna >= 45m), nunca os vértices densos do OSRM
      const isNearAnyTulipa = (lat: number, lon: number) =>
        activeTulipas.some(
          (t) =>
            Number.isFinite(t.lat) &&
            Number.isFinite(t.lon) &&
            haversineMeters(lat, lon, t.lat, t.lon) < 15
        );

      type AnchorHandle =
        | { kind: 'anchor'; anchorIdx: number; lat: number; lon: number }
        | { kind: 'anchor_midpoint'; legIdx: number; lat: number; lon: number };

      const handleCandidates: AnchorHandle[] = [];
      baseAnchors.forEach((anc, aIdx) => {
        if (!isNearAnyTulipa(anc.lat, anc.lon)) {
          handleCandidates.push({
            kind: 'anchor',
            anchorIdx: aIdx,
            lat: anc.lat,
            lon: anc.lon,
          });
        }
      });

      const resolvedIndices =
        cachedAnchorIndices.length === baseAnchors.length
          ? cachedAnchorIndices
          : computeAnchorIndicesForTrack(baseTrack, baseAnchors);

      for (let legIdx = 0; legIdx < baseAnchors.length - 1; legIdx += 1) {
        const startIdx = resolvedIndices[legIdx] ?? 0;
        const endIdx = resolvedIndices[legIdx + 1] ?? baseTrack.length - 1;
        const a = baseAnchors[legIdx];
        const b = baseAnchors[legIdx + 1];
        if (haversineMeters(a.lat, a.lon, b.lat, b.lon) < 45) continue;

        let midLat = (a.lat + b.lat) / 2;
        let midLon = (a.lon + b.lon) / 2;
        if (endIdx - startIdx >= 2) {
          const midPt = baseTrack[Math.floor((startIdx + endIdx) / 2)];
          if (midPt) {
            midLat = midPt.lat;
            midLon = midPt.lon;
          }
        }
        if (!isNearAnyTulipa(midLat, midLon)) {
          handleCandidates.push({
            kind: 'anchor_midpoint',
            legIdx,
            lat: Number(midLat.toFixed(6)),
            lon: Number(midLon.toFixed(6)),
          });
        }
      }

      handleCandidates.forEach((h) => {
        const isMid = h.kind === 'anchor_midpoint';
        const handleIcon = L.divIcon({
          html: `<div style="width:${isMid ? 11 : 14}px;height:${isMid ? 11 : 14}px;border-radius:9999px;background:${isMid ? 'rgba(255,255,255,0.85)' : '#FFFFFF'};border:${isMid ? '2px solid #38BDF8' : '2.5px solid #0284C7'};box-shadow:0 1px 5px rgba(0,0,0,0.7);cursor:grab;"></div>`,
          className: '',
          iconSize: [14, 14],
          iconAnchor: [7, 7],
        });
        const handleMarker = L.marker([h.lat, h.lon], {
          draggable: true,
          icon: handleIcon,
          zIndexOffset: isMid ? 180 : 230,
        }).addTo(overlay);

        if (h.kind === 'anchor' && !gpsRunning && baseAnchors.length > 1) {
          handleMarker.on('contextmenu', (ev: L.LeafletMouseEvent) => {
            if (ev.originalEvent) {
              L.DomEvent.preventDefault(ev.originalEvent);
              L.DomEvent.stopPropagation(ev.originalEvent);
            }
            handleMarker.closePopup();
            setRoutePointMenu(null);
            const nextAnchors = baseAnchors.filter((_, ai) => ai !== h.anchorIdx);
            rerouteFromAnchors(nextAnchors, {
              pushUndo: true,
              toastMsg: 'Âncora removida · Rota recalculada!',
            });
          });
        }

        if (surveyStageMode === 'place_refs' && !gpsRunning) {
          handleMarker.on('click', (ev: L.LeafletMouseEvent) => {
            if (ev.originalEvent) {
              L.DomEvent.stopPropagation(ev.originalEvent);
            }
            openPlaceRefMenuAtRef.current?.(
              Number(h.lat.toFixed(6)),
              Number(h.lon.toFixed(6)),
              h.kind === 'anchor' ? h.anchorIdx : null
            );
          });
        } else if (h.kind === 'anchor') {
          const whitePopup = document.createElement('div');
          whitePopup.style.cssText = 'font-family:sans-serif;min-width:205px;display:flex;flex-direction:column;gap:6px;padding:2px;';
          const whiteTitle = document.createElement('div');
          whiteTitle.style.cssText = 'font-size:11px;font-weight:800;color:#0f172a;';
          whiteTitle.textContent = `Âncora #${h.anchorIdx + 1} da Rota (Arraste ou clique direito)`;
          whitePopup.appendChild(whiteTitle);

          const convertBtn = document.createElement('button');
          convertBtn.type = 'button';
          convertBtn.textContent = isVelocidadeMode ? '📍 Colocar Tulipa / FIA Aqui' : '📍 Colocar Tulipa / PC Aqui';
          convertBtn.style.cssText =
            'width:100%;padding:7px 10px;border-radius:8px;border:none;background:#FBBF24;color:#090A0D;font-size:11px;font-weight:900;cursor:pointer;text-align:left;';
          convertBtn.onclick = (ev) => {
            ev.stopPropagation();
            handleMarker.closePopup();
            const fixedLat = Number(h.lat.toFixed(6));
            const fixedLon = Number(h.lon.toFixed(6));
            setGpsRunning(false);
            setSurveyStageMode('place_refs');
            setTapMapToPlace(true);
            openPlaceRefMenuAtRef.current?.(fixedLat, fixedLon, h.anchorIdx);
          };
          whitePopup.appendChild(convertBtn);

          if (baseAnchors.length > 1) {
            const removeBtn = document.createElement('button');
            removeBtn.type = 'button';
            removeBtn.textContent = '🗑️ Remover Âncora (Excluir ponto)';
            removeBtn.style.cssText =
              'width:100%;padding:6px 10px;border-radius:8px;border:1px solid #FECACA;background:#FEF2F2;color:#B91C1C;font-size:11px;font-weight:800;cursor:pointer;text-align:left;';
            removeBtn.onclick = (ev) => {
              ev.stopPropagation();
              handleMarker.closePopup();
              const nextAnchors = baseAnchors.filter((_, ai) => ai !== h.anchorIdx);
              rerouteFromAnchors(nextAnchors, {
                pushUndo: true,
                toastMsg: 'Âncora removida · Rota recalculada!',
              });
            };
            whitePopup.appendChild(removeBtn);
          }

          handleMarker.bindPopup(whitePopup, { closeButton: true, minWidth: 210 });
        }

        handleMarker.on('dragstart', () => {
          handleMarker.closePopup();
          setRoutePointMenu(null);
        });

        handleMarker.on('dragend', () => {
          const pos = handleMarker.getLatLng();
          const fixedLat = Number(pos.lat.toFixed(6));
          const fixedLon = Number(pos.lng.toFixed(6));

          if (h.kind === 'anchor') {
            const nextAnchors = baseAnchors.map((anc, ai) =>
              ai === h.anchorIdx ? { ...anc, lat: fixedLat, lon: fixedLon } : anc
            );
            rerouteFromAnchors(nextAnchors, {
              pushUndo: true,
              toastMsg: 'Rota recalculada pela via!',
            });
          } else {
            const prevAnc = baseAnchors[h.legIdx];
            const newAnchor: RouteAnchorPoint = {
              id: makeAnchorId(),
              lat: fixedLat,
              lon: fixedLon,
              stageSectionId: prevAnc?.stageSectionId || activeStageSection?.id,
              stageBlockKind: prevAnc?.stageBlockKind || activeStageSection?.blockKind || 'DESL',
            };
            const nextAnchors = [
              ...baseAnchors.slice(0, h.legIdx + 1),
              newAnchor,
              ...baseAnchors.slice(h.legIdx + 1),
            ];
            rerouteFromAnchors(nextAnchors, {
              pushUndo: true,
              toastMsg: 'Nova âncora inserida e rota recalculada!',
            });
          }
        });
      });
    }

    // Mapeia índice da tulipa -> número do PC (somente Regularidade)
    const pcNumberByIndex = new Map<number, EventCheckPoint>();
    activePcs.forEach((pc) => {
      if (typeof pc.sourceTulipaIndex === 'number') {
        pcNumberByIndex.set(pc.sourceTulipaIndex, pc);
      }
    });

    // Pinos numerados (1, 2, 3...) + Linha transversal nos PCs / Badges FIA em Velocidade
    activeTulipas.forEach((t, idx) => {
      if (!Number.isFinite(t.lat) || !Number.isFinite(t.lon) || (t.lat === 0 && t.lon === 0)) {
        return;
      }
      const pcInfo = pcNumberByIndex.get(idx);

      if (pcInfo) {
        const radius = pcInfo.radiusM > 0 ? pcInfo.radiusM : 15;
        L.circle([t.lat, t.lon], {
          radius,
          color: '#EF4444',
          weight: 1.5,
          fillColor: '#EF4444',
          fillOpacity: 0.14,
        }).addTo(overlay);

        const crossSeg = computeRoadNormalSegment(
          t.lat,
          t.lon,
          polyPoints,
          19,
          pcInfo.lineAngleDeg ?? t.pcLineAngleDeg ?? 0,
          t.routePointIndex
        );
        L.polyline(crossSeg, {
          color: '#EF4444',
          weight: 5,
          opacity: 0.96,
        }).addTo(overlay);
      }

      const badgeTags: string[] = [];
      if (pcInfo) {
        badgeTags.push(
          `<span style="background:#DC2626;color:#FFFFFF;padding:1px 4px;border-radius:4px;font-size:8px;font-weight:900;border:1px solid #FFFFFF;">PC ${pcInfo.number}${t.isHiddenSecretPc ? '·SEC' : ''}</span>`
        );
      }
      if (isVelocidadeMode) {
        const fiaBadge = getStageControlBadgeLabel(t.stageControlKind, t.chLabel, t.maxSpeedZvcKmh);
        if (fiaBadge) {
          const fiaBg =
            t.stageControlKind === 'stop' || t.stageControlKind === 'ss_start'
              ? '#DC2626'
              : t.stageControlKind === 'flying_finish'
                ? '#EAB308'
                : t.stageControlKind === 'zvc_start' || t.stageControlKind === 'zvc_end'
                  ? '#F97316'
                  : t.stageControlKind === 'service_park' || t.stageControlKind === 'regroup'
                    ? '#CA8A04'
                    : t.stageControlKind === 'ambulance'
                      ? '#1D4ED8'
                      : t.stageControlKind === 'chicane'
                        ? '#EAB308'
                        : t.stageControlKind === 'parc_ferme'
                          ? '#111827'
                          : '#2563EB';
          const fiaTxt = t.stageControlKind === 'flying_finish' || t.stageControlKind === 'chicane' ? '#090A0D' : '#FFFFFF';
          badgeTags.push(
            `<span style="background:${fiaBg};color:${fiaTxt};padding:1px 4px;border-radius:4px;font-size:8px;font-weight:900;border:1px solid #FFFFFF;">${fiaBadge}</span>`
          );
        }
      }
      if (t.resetsOdometer) {
        badgeTags.push(
          '<span style="background:#090A0D;color:#FFFFFF;padding:1px 4px;border-radius:4px;font-size:8px;font-weight:900;border:1px solid #FBBF24;">0.000</span>'
        );
      }
      if (!isVelocidadeMode && t.isCalibrationMark) {
        badgeTags.push(
          '<span style="background:#090A0D;color:#FBBF24;padding:1px 4px;border-radius:4px;font-size:8px;font-weight:900;border:1px solid #FBBF24;">AFER</span>'
        );
      }

      const pinBg = isVelocidadeMode
        ? t.stageControlKind === 'stop' || t.stageControlKind === 'ss_start'
          ? '#DC2626'
          : t.stageControlKind === 'flying_finish'
            ? '#EAB308'
            : t.stageControlKind === 'zvc_start' || t.stageControlKind === 'zvc_end'
              ? '#F97316'
              : t.stageControlKind === 'ch' || t.stageControlKind === 'ambulance'
                ? '#2563EB'
                : t.stageControlKind === 'chicane'
                  ? '#EAB308'
                  : t.stageControlKind === 'parc_ferme'
                    ? '#111827'
                    : getStageBlockColorHex(t.stageBlockKind)
        : pcInfo
          ? '#DC2626'
          : t.type === 'N'
            ? '#0EA5E9'
            : t.type === 'D'
              ? '#E5E7EB'
              : '#FBBF24';
      const pinColor = isVelocidadeMode
        ? t.stageControlKind === 'flying_finish' || t.stageBlockKind === 'REAGR' || t.stageBlockKind === 'PARK' || t.stageBlockKind === 'NEUT'
          ? '#090A0D'
          : '#FFFFFF'
        : pcInfo || t.type === 'N'
          ? '#FFFFFF'
          : '#090A0D';

      const isPinnedFocus = selectedRefId !== null && selectedRefId === t.tulipa;
      const iconHtml = `
        <div style="display:flex;flex-direction:column;align-items:center;gap:2px;">
          <div style="display:flex;align-items:center;justify-content:center;min-width:24px;height:24px;padding:0 5px;border-radius:9999px;background:${pinBg};color:${pinColor};font-family:monospace;font-size:11px;font-weight:900;border:2px solid #090A0D;box-shadow:${isPinnedFocus ? '0 0 0 3px #FBBF24, 0 2px 8px rgba(0,0,0,0.8)' : '0 2px 6px rgba(0,0,0,0.7)'};">
            ${t.tulipa}
          </div>
          ${badgeTags.length > 0 ? `<div style="display:flex;gap:2px;white-space:nowrap;">${badgeTags.join('')}</div>` : ''}
        </div>
      `;

      const marker = L.marker([t.lat, t.lon], {
        draggable: true,
        zIndexOffset: isPinnedFocus ? 650 : 500,
        icon: L.divIcon({
          html: iconHtml,
          className: '',
          iconSize: [86, badgeTags.length > 0 ? 40 : 26],
          iconAnchor: [43, 13],
        }),
      }).addTo(overlay);

      const focusCardInRoadbookList = () => {
        setSelectedRefId(t.tulipa);
        if (roadbookFilter === 'pcs' && !pcInfo) {
          setRoadbookFilter('all');
        }
        window.setTimeout(() => {
          verifyRowRefs.current.get(idx)?.scrollIntoView({
            behavior: 'smooth',
            block: 'center',
          });
        }, 50);
      };

      if (surveyStageMode === 'place_refs' && !gpsRunning) {
        marker.on('click', (ev: L.LeafletMouseEvent) => {
          if (ev.originalEvent) {
            L.DomEvent.stopPropagation(ev.originalEvent);
          }
          // Clique na tulipa no MAPA: só leva/destaca no Livro de Bordo.
          // Edição só clicando nela dentro do livro.
          focusCardInRoadbookList();
          setRoutePointMenu(null);
          setTappedCoord(null);
        });
      } else if (pcInfo && !isVelocidadeMode) {
        const currentAngle = pcInfo.lineAngleDeg ?? t.pcLineAngleDeg ?? 0;
        const pcPopup = document.createElement('div');
        pcPopup.style.cssText = 'font-family:sans-serif;font-size:12px;min-width:225px;color:#0f172a;';

        const headerEl = document.createElement('div');
        headerEl.style.cssText = 'font-weight:900;font-size:12px;margin-bottom:2px;';
        headerEl.textContent = `#${t.tulipa} · ${t.type || 'V'} ${t.section ?? 1} · PC ${pcInfo.number} (${t.totalKm.toFixed(3)} km)`;
        pcPopup.appendChild(headerEl);

        const notesEl = document.createElement('div');
        notesEl.style.cssText = 'font-size:11px;color:#475569;margin-bottom:3px;';
        notesEl.textContent = t.notes || 'Sem observação';
        pcPopup.appendChild(notesEl);

        const idealEl = document.createElement('div');
        idealEl.style.cssText = 'font-size:11px;font-weight:800;color:#DC2626;margin-bottom:6px;';
        idealEl.textContent = `Ideal PC: ${formatIdealSingleHourCentisMs(pcInfo.idealTimeMs)}${
          t.isHiddenSecretPc ? ' · PC SECRETO' : ''
        }`;
        pcPopup.appendChild(idealEl);

        const angleBox = document.createElement('div');
        angleBox.style.cssText =
          'border-top:1px solid #E2E8F0;padding-top:6px;display:flex;flex-direction:column;gap:4px;';

        const angleLabel = document.createElement('div');
        angleLabel.style.cssText = 'font-size:10px;font-weight:800;text-transform:uppercase;color:#334155;display:flex;justify-content:space-between;';
        angleLabel.innerHTML = `<span>Linha Vermelha</span><span style="font-family:monospace;color:#DC2626;">${currentAngle}°</span>`;
        angleBox.appendChild(angleLabel);

        const btnRow = document.createElement('div');
        btnRow.style.cssText = 'display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:3px;';

        const normalizeAngle = (deg: number): number => {
          let a = Math.round(deg);
          while (a > 90) a -= 180;
          while (a < -90) a += 180;
          return a;
        };

        const applyAngle = (nextAngle: number) => {
          reopenPcPopupIdxRef.current = idx;
          setTulipas((curr) =>
            curr.map((row, ri) => (ri === idx ? { ...row, pcLineAngleDeg: nextAngle } : row))
          );
        };

        const rotButtons: Array<{ label: string; onPick: () => void }> = [
          { label: '↺ -15°', onPick: () => applyAngle(normalizeAngle(currentAngle - 15)) },
          { label: '-5°', onPick: () => applyAngle(normalizeAngle(currentAngle - 5)) },
          { label: '+5°', onPick: () => applyAngle(normalizeAngle(currentAngle + 5)) },
          { label: '+15° ↻', onPick: () => applyAngle(normalizeAngle(currentAngle + 15)) },
          { label: '90°', onPick: () => applyAngle(currentAngle === 90 ? 0 : 90) },
        ];

        rotButtons.forEach((cfg) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.textContent = cfg.label;
          btn.style.cssText =
            'padding:5px 2px;border-radius:6px;border:1px solid #CBD5E1;background:#F8FAFC;color:#0F172A;font-family:monospace;font-size:10px;font-weight:900;cursor:pointer;white-space:nowrap;';
          btn.onclick = (ev) => {
            ev.stopPropagation();
            cfg.onPick();
          };
          btnRow.appendChild(btn);
        });

        angleBox.appendChild(btnRow);
        pcPopup.appendChild(angleBox);
        marker.bindPopup(pcPopup, { minWidth: 235 });
        marker.on('click', focusCardInRoadbookList);
        if (reopenPcPopupIdxRef.current === idx) {
          reopenPcPopupIdxRef.current = null;
          marker.openPopup();
        }
      } else {
        const subTag = isVelocidadeMode
          ? getStageControlBadgeLabel(t.stageControlKind, t.chLabel, t.maxSpeedZvcKmh) ||
            t.stageBlockKind ||
            'REF'
          : `${t.type || 'V'} ${t.section ?? 1}`;
        marker.bindPopup(
          `<div style="font-family:sans-serif;font-size:12px;">
            <strong>#${t.tulipa} · ${subTag}</strong> (${t.totalKm.toFixed(3)} km · ${formatCapDeg(t.cap)})<br/>
            <span>${t.notes || 'Sem observação'}</span><br/>
            <small>Mude para "2. Colocar Tulipas" para editar ou excluir.</small>
          </div>`
        );
        marker.on('click', focusCardInRoadbookList);
      }

      marker.on('dragstart', () => {
        setRoutePointMenu(null);
      });

      marker.on('dragend', () => {
        const pos = marker.getLatLng();
        handleDragTulipaPin(idx, pos.lat, pos.lng);
      });
    });

    if (tapMapToPlace && tappedCoord) {
      L.circleMarker([tappedCoord.lat, tappedCoord.lon], {
        radius: 9,
        color: '#F59E0B',
        weight: 3,
        fillColor: '#FEF08A',
        fillOpacity: 0.7,
      }).addTo(overlay);
    }
  }, [
    creatorMode,
    officialTrack,
    stageTrack,
    officialAnchors,
    stageAnchors,
    tulipas,
    stageTulipas,
    stageSections,
    activeStageSection,
    pcs,
    tapMapToPlace,
    tappedCoord,
    speedMode,
    surveyStageMode,
    gpsRunning,
    selectedRefId,
    roadbookFilter,
    odometerFactor,
  ]);

  const activeInsertCoord = tapMapToPlace && tappedCoord ? tappedCoord : lastCoord;

  const cancelPendingPlacement = () => {
    pendingPlacementRef.current = null;
    setPendingPlacementLabel(null);
  };
  cancelPendingPlacementRef.current = cancelPendingPlacement;

  const armPlacement = (
    label: string,
    run: (coord: { lat: number; lon: number }, anchor: RoutePassageMatch | null) => void
  ) => {
    if (gpsRunning) {
      // Em campo, com GPS rodando, insere na posição atual do carro.
      run(lastCoord, null);
      return;
    }
    pendingPlacementRef.current = { label, run };
    setPendingPlacementLabel(label);
    setSurveyStageMode('place_refs');
    setMobilePane('map');
    setRoutePointMenu(null);
    setTappedCoord(null);
    setTappedRouteAnchor(null);
    setSavedToast(`Toque no mapa onde quer colocar: ${label}`);
    window.setTimeout(() => setSavedToast(''), 3500);
  };

  const tryPlacePendingAt = (lat: number, lon: number): boolean => {
    const pending = pendingPlacementRef.current;
    if (!pending) return false;
    const baseTrack = getBaseTrackForEdit();
    let anchor: RoutePassageMatch | null = null;
    if (baseTrack.length >= 2) {
      // Snap SÓ se o clique foi bem em cima da rota (<30 m). Longe disso, o
      // ponto clicado é assumido exatamente como clicado — nunca jogado
      // para outro lugar da rota.
      // Atenção: findAllRoutePassagesNearPoint devolve a passagem mais
      // próxima mesmo longe — só aceitar se estiver de fato a <30 m.
      const passages = findAllRoutePassagesNearPoint(baseTrack, lat, lon, 30).filter(
        (pass) => pass.distM <= 30
      );
      if (passages.length > 0) {
        anchor = passages[0];
      } else {
        const proj = projectPointOntoTrack(baseTrack, lat, lon);
        if (proj && proj.distM <= 30) anchor = { ...proj, passNumber: 1 };
      }
    }
    const coord = anchor ? { lat: anchor.projLat, lon: anchor.projLon } : { lat, lon };
    cancelPendingPlacement();
    pending.run(coord, anchor);
    return true;
  };

  const openPlaceRefMenuAt = (lat: number, lon: number, anchorIdx: number | null) => {
    if (tryPlacePendingAt(lat, lon)) return;
    const baseTrack = getBaseTrackForEdit();
    let passages: RoutePassageMatch[] = [];
    if (baseTrack.length >= 2) {
      passages = findAllRoutePassagesNearPoint(baseTrack, lat, lon, 30).filter(
        (pass) => pass.distM <= 30
      );
      if (passages.length === 0) {
        const proj = projectPointOntoTrack(baseTrack, lat, lon);
        if (proj && proj.distM <= 30) {
          passages = [{ ...proj, passNumber: 1 }];
        }
      }
    }
    const anchorLat = passages[0]?.projLat ?? lat;
    const anchorLon = passages[0]?.projLon ?? lon;
    const pt = mapRef.current?.latLngToContainerPoint([anchorLat, anchorLon]);
    const containerW = mapContainerRef.current?.clientWidth ?? 360;
    const containerH = mapContainerRef.current?.clientHeight ?? 480;
    const x = pt ? pt.x : containerW / 2;
    const y = pt ? pt.y : containerH * 0.55;

    setTapMapToPlace(true);
    setTappedCoord({ lat: anchorLat, lon: anchorLon });
    setTappedRouteAnchor(passages[0] ?? null);
    setRoutePointMenu({
      lat: anchorLat,
      lon: anchorLon,
      x,
      y,
      anchorIdx,
      passages,
      selectedPassIdx: 0,
    });
  };
  openPlaceRefMenuAtRef.current = openPlaceRefMenuAt;

  // Handler atualizado por renderização para cliques no mapa nos modos 1 (Traçar Rota) e 2 (Colocar Tulipas)
  handleMapClickRef.current = (lat: number, lon: number) => {
    if (pendingPlacementRef.current && !gpsRunning) {
      tryPlacePendingAt(lat, lon);
      return;
    }
    if (surveyStageMode === 'trace_route' && !gpsRunning) {
      // MODO 1: Traçar Rota adicionando exclusivamente 1 anchorPoint limpo e recalculando sequencialmente via OSRM
      setRoutePointMenu(null);
      setTappedCoord(null);
      setTappedRouteAnchor(null);
      const baseAnchors = getBaseAnchorsForEdit();
      const newAnchor: RouteAnchorPoint = {
        id: makeAnchorId(),
        lat,
        lon,
        stageSectionId: isVelocidadeMode ? activeStageSection?.id : undefined,
        stageBlockKind: isVelocidadeMode ? activeStageSection?.blockKind || 'DESL' : undefined,
      };
      rerouteFromAnchors([...baseAnchors, newAnchor], { pushUndo: true });
      return;
    }

    // MODO 2: Colocar Tulipas & Controles sobre qualquer trecho da rota ou ponto do mapa (com suporte a laços)
    if (!gpsRunning && surveyStageMode === 'place_refs') {
      openPlaceRefMenuAt(lat, lon, null);
    }
  };

  const handleUndoTracePoint = () => {
    ++routeSeqRef.current; // cancela qualquer OSRM em andamento
    if (activeTraceUndoHistory.length > 0) {
      const prevSnapshot = activeTraceUndoHistory[activeTraceUndoHistory.length - 1];
      if (isVelocidadeMode) {
        setStageTraceUndoHistory((prev) => prev.slice(0, -1));
        stageAnchorsRef.current = prevSnapshot.anchors;
        setStageAnchors(prevSnapshot.anchors);
        stageAnchorIndicesRef.current = computeAnchorIndicesForTrack(
          prevSnapshot.track,
          prevSnapshot.anchors
        );
      } else {
        setTraceUndoHistory((prev) => prev.slice(0, -1));
        officialAnchorsRef.current = prevSnapshot.anchors;
        setOfficialAnchors(prevSnapshot.anchors);
        officialAnchorIndicesRef.current = computeAnchorIndicesForTrack(
          prevSnapshot.track,
          prevSnapshot.anchors
        );
      }
      applyTrackReshapeAndCascade(prevSnapshot.track, activeTulipas, undefined, undefined, true);
      return;
    }
    const baseAnchors = getBaseAnchorsForEdit();
    if (baseAnchors.length > 0) {
      rerouteFromAnchors(baseAnchors.slice(0, -1));
    }
  };

  const cursorProjection = useMemo(() => {
    if (tappedRouteAnchor) {
      return {
        ...tappedRouteAnchor,
        isMidRouteInsertion: true,
      };
    }
    if (!tapMapToPlace || !tappedCoord || gpsRunning) return null;
    const baseTrack = getBaseTrackForEdit();
    const proj = projectPointOntoTrack(baseTrack, tappedCoord.lat, tappedCoord.lon);
    if (!proj) return null;
    const isMidRouteInsertion =
      (activeTrack.length >= 2 && proj.distM <= 140) ||
      (activeTulipas.length >= 2 &&
        proj.totalTrackKm > 0.03 &&
        proj.distM <= 250 &&
        proj.km < proj.totalTrackKm - 0.015);
    return {
      ...proj,
      isMidRouteInsertion,
    };
  }, [tappedRouteAnchor, tapMapToPlace, tappedCoord, gpsRunning, activeTrack, activeTulipas]);

  const effectiveModalInsertKm = useMemo(() => {
    if (cursorProjection?.isMidRouteInsertion) {
      return cursorProjection.km;
    }
    if (tapMapToPlace && tappedCoord && !gpsRunning && activeTulipas.length > 0) {
      const prev = activeTulipas[activeTulipas.length - 1];
      const distKm =
        (haversineMeters(prev.lat, prev.lon, tappedCoord.lat, tappedCoord.lon) / 1000) * odometerFactor;
      return Number((prev.totalKm + distKm).toFixed(3));
    }
    return Number(odoKm.toFixed(3));
  }, [cursorProjection, tapMapToPlace, tappedCoord, gpsRunning, activeTulipas, odoKm, odometerFactor]);

  const effectivePrevTulipaForInsert = useMemo(() => {
    if (activeTulipas.length === 0) return null;
    if (cursorProjection?.isMidRouteInsertion) {
      let best: RoadbookTulipa = activeTulipas[0];
      for (const t of activeTulipas) {
        const tKm = t.distanceAlongRouteKm ?? t.totalKm;
        if (tKm <= cursorProjection.km + 0.0005) {
          best = t;
        }
      }
      return best;
    }
    return activeTulipas[activeTulipas.length - 1];
  }, [activeTulipas, cursorProjection]);

  const insertQuickTulipa = (
    iconKind: TulipaIconKind,
    customSvg?: CustomTulipaVectorData,
    composition?: TulipaComposition,
    overrideMeta?: {
      notes?: string;
      type?: 'V' | 'D' | 'N';
      avgSpeedKmh?: number;
      avgSpeedKmhA?: number;
      avgSpeedKmhB?: number;
      avgSpeedKmhC?: number;
      neutralSec?: number;
      neutralSecA?: number;
      neutralSecB?: number;
      neutralSecC?: number;
      tdnMs?: number | null;
      tdnMsA?: number | null;
      tdnMsB?: number | null;
      tdnMsC?: number | null;
      resetsOdometer?: boolean;
      isCalibrationMark?: boolean;
      aferMode?: AferMode;
      raceMilestone?: RaceMilestoneKind;
      dangerLevel?: 0 | 1 | 2 | 3;
      isPc?: boolean;
      isHiddenSecretPc?: boolean;
      pcStageName?: string;
      pcRadiusM?: number;
      pcDiscardable?: boolean;
      pcLineAngleDeg?: number;
      stageControlKind?: StageControlKind;
      chLabel?: string;
      maxSpeedZvcKmh?: number;
      totalKmOverride?: number;
      anchorOverride?: RoutePassageMatch | null;
      coordOverride?: { lat: number; lon: number };
    }
  ) => {
    const baseTrack = getBaseTrackForEdit();
    const currentList = activeTulipas;
    const lastExistingKm = currentList.length > 0 ? currentList[currentList.length - 1].totalKm : 0;
    const effCoord = overrideMeta?.coordOverride ?? activeInsertCoord;
    const proj =
      overrideMeta?.anchorOverride !== undefined
        ? overrideMeta.anchorOverride
        : tappedRouteAnchor ??
          (tapMapToPlace && effCoord && !gpsRunning && baseTrack.length >= 2
            ? projectPointOntoTrack(baseTrack, effCoord.lat, effCoord.lon)
            : null);

    // TOQUE EXATO: clique longe da rota (>30 m, sem âncora de snap) assume o
    // ponto clicado como vértice da rota — estende no fim ou insere no
    // segmento mais próximo — e o controle nasce ali, com o km desse ponto.
    // Antes caía no km do odômetro (0) e todos os controles empilhavam.
    if (overrideMeta?.coordOverride && !gpsRunning) {
      // Toque manda: cancela recálculo OSRM pendente para ele não
      // sobrescrever depois o controle colocado onde o usuário tocou.
      ++routeSeqRef.current;
    }
    const exactTap =
      Boolean(overrideMeta?.coordOverride) &&
      overrideMeta?.anchorOverride === null &&
      typeof overrideMeta?.totalKmOverride !== 'number' &&
      !gpsRunning;
    let exactPlan: { track: StageTrackPoint[]; idx: number; km: number } | null = null;
    if (exactTap) {
      const clickPt: StageTrackPoint = {
        lat: effCoord.lat,
        lon: effCoord.lon,
        km: 0,
        speedKmh: tAvg,
        stageSectionId: activeStageSection?.id,
        stageBlockKind: activeStageSection?.blockKind || 'DESL',
      };
      let raw: StageTrackPoint[];
      let idx: number;
      if (baseTrack.length < 2) {
        raw = [...baseTrack, clickPt];
        idx = raw.length - 1;
      } else {
        const projFar = projectPointOntoTrack(baseTrack, effCoord.lat, effCoord.lon);
        const totalTrackKm = baseTrack[baseTrack.length - 1]?.km ?? 0;
        if (!projFar || projFar.km >= totalTrackKm - 0.015) {
          raw = [...baseTrack, clickPt];
          idx = raw.length - 1;
        } else {
          idx = projFar.segIdx + 1;
          const inherit = baseTrack[projFar.segIdx];
          raw = [
            ...baseTrack.slice(0, idx),
            {
              ...clickPt,
              stageSectionId: inherit?.stageSectionId || clickPt.stageSectionId,
              stageBlockKind: inherit?.stageBlockKind || clickPt.stageBlockKind,
            },
            ...baseTrack.slice(idx),
          ];
        }
      }
      const recalc = recalculateStageTrackDistances(raw, odometerFactor) as StageTrackPoint[];
      exactPlan = { track: recalc, idx, km: recalc[idx]?.km ?? 0 };
      // Inserção no meio: referências seguintes deslocam pelo desvio do clique.
      if (idx < baseTrack.length && recalc[idx + 1] && baseTrack[idx]) {
        const deltaKm = Number((recalc[idx + 1].km - baseTrack[idx].km).toFixed(3));
        if (deltaKm !== 0) {
          const shift = (rows: RoadbookTulipa[]) =>
            rows.map((r) =>
              typeof r.routePointIndex === 'number' && r.routePointIndex >= idx
                ? {
                    ...r,
                    totalKm: Number((r.totalKm + deltaKm).toFixed(3)),
                    routePointIndex: r.routePointIndex + 1,
                  }
                : r
            );
          if (isVelocidadeMode) setStageTulipas((prev) => shift(prev));
          else setTulipas((prev) => shift(prev));
        }
      }
    }

    const hasPreTracedRouteAnchor =
      !exactPlan &&
      typeof overrideMeta?.totalKmOverride !== 'number' &&
      Boolean(proj) &&
      activeTrack.length >= 2 &&
      (proj?.distM ?? Number.POSITIVE_INFINITY) <= 140;

    const mapMidRoute =
      hasPreTracedRouteAnchor ||
      (!exactPlan &&
        typeof overrideMeta?.totalKmOverride !== 'number' &&
        Boolean(proj) &&
        currentList.length >= 2 &&
        (proj?.totalTrackKm ?? 0) > 0.03 &&
        (proj?.distM ?? Number.POSITIVE_INFINITY) <= 250 &&
        (proj?.km ?? 0) < (proj?.totalTrackKm ?? 0) - 0.015);

    const manualMidRoute =
      !exactPlan &&
      typeof overrideMeta?.totalKmOverride === 'number' &&
      currentList.length >= 2 &&
      overrideMeta.totalKmOverride < lastExistingKm - 0.015;

    const isMidRoute = mapMidRoute || manualMidRoute;

    let targetKm = Number(odoKm.toFixed(3));
    let insertLat = effCoord.lat;
    let insertLon = effCoord.lon;
    let insertSegIdx = Math.max(0, baseTrack.length - 2);

    if (exactPlan) {
      targetKm = exactPlan.km;
      insertSegIdx = exactPlan.idx;
      insertLat = effCoord.lat;
      insertLon = effCoord.lon;
      setOdoKm(targetKm);
    } else if (mapMidRoute && proj) {
      targetKm = proj.km;
      insertSegIdx = proj.segIdx;
      insertLat = proj.distM <= 55 ? proj.projLat : effCoord.lat;
      insertLon = proj.distM <= 55 ? proj.projLon : effCoord.lon;
    } else if (manualMidRoute && typeof overrideMeta?.totalKmOverride === 'number') {
      targetKm = Number(Math.max(0, overrideMeta.totalKmOverride).toFixed(3));
      if (tapMapToPlace && effCoord && proj && proj.distM <= 250) {
        insertSegIdx = proj.segIdx;
        insertLat = proj.distM <= 45 ? proj.projLat : effCoord.lat;
        insertLon = proj.distM <= 45 ? proj.projLon : effCoord.lon;
      } else if (baseTrack.length >= 2) {
        const interp = interpolateCoordAtKm(baseTrack, targetKm);
        if (interp) {
          insertLat = interp.lat;
          insertLon = interp.lon;
          insertSegIdx = interp.segIdx;
        }
      }
    } else if (typeof overrideMeta?.totalKmOverride === 'number') {
      targetKm = Number(Math.max(lastExistingKm, overrideMeta.totalKmOverride).toFixed(3));
      setOdoKm(targetKm);
    } else if (tapMapToPlace && tappedCoord && currentList.length > 0 && !gpsRunning) {
      const lastRef = currentList[currentList.length - 1];
      const distKm =
        (haversineMeters(lastRef.lat, lastRef.lon, tappedCoord.lat, tappedCoord.lon) / 1000) * odometerFactor;
      targetKm = Number((lastRef.totalKm + distKm).toFixed(3));
      setOdoKm(targetKm);
    }

    // Referência imediatamente anterior na ordem cronológica do KM
    let prev: RoadbookTulipa | undefined = currentList[currentList.length - 1];
    if (isMidRoute) {
      prev = currentList[0];
      for (const item of currentList) {
        if (item.totalKm <= targetKm + 0.0005) {
          prev = item;
        }
      }
    }

    const interKm = prev ? Number(Math.max(0, targetKm - prev.totalKm).toFixed(3)) : targetKm;
    const idealTimeMs = isVelocidadeMode ? 0 : computeSurveyPcIdealTimeMs(currentList, targetKm, 'A');
    const catalogMeta = TULIPA_CATALOG.find((c) => c.kind === iconKind);
    const effectiveType: 'V' | 'D' | 'N' =
      overrideMeta?.type ||
      (iconKind === 'neutral'
        ? 'N'
        : isMidRoute && prev && (prev.type === 'V' || prev.type === 'D')
          ? prev.type
          : tType);
    const effectiveAvgA = isVelocidadeMode
      ? 0
      : overrideMeta?.avgSpeedKmhA ??
        overrideMeta?.avgSpeedKmh ??
        (isMidRoute && prev?.avgSpeedKmhA ? prev.avgSpeedKmhA : prev?.avgSpeedKmh ?? tAvg);
    const effectiveAvgB = isVelocidadeMode
      ? 0
      : speedMode === 'single'
        ? effectiveAvgA
        : overrideMeta?.avgSpeedKmhB ?? (isMidRoute && prev?.avgSpeedKmhB ? prev.avgSpeedKmhB : tAvgB);
    const effectiveAvgC = isVelocidadeMode
      ? 0
      : speedMode === 'single'
        ? effectiveAvgA
        : overrideMeta?.avgSpeedKmhC ?? (isMidRoute && prev?.avgSpeedKmhC ? prev.avgSpeedKmhC : tAvgC);

    const effectiveNeuA = overrideMeta?.neutralSecA ?? overrideMeta?.neutralSec ?? tNeutralSec;
    const effectiveNeuB =
      speedMode === 'single'
        ? effectiveNeuA
        : overrideMeta?.neutralSecB ?? overrideMeta?.neutralSec ?? tNeutralSecB;
    const effectiveNeuC =
      speedMode === 'single'
        ? effectiveNeuA
        : overrideMeta?.neutralSecC ?? overrideMeta?.neutralSec ?? tNeutralSecC;

    const tdnMsA = isVelocidadeMode
      ? null
      : overrideMeta?.tdnMsA !== undefined
        ? overrideMeta.tdnMsA
        : effectiveType === 'N'
          ? Math.max(0, Math.round(effectiveNeuA * 1000))
          : effectiveType === 'D'
            ? Math.max(0, Math.round(tDispMinA * 60_000))
            : null;
    const tdnMsB = isVelocidadeMode
      ? null
      : overrideMeta?.tdnMsB !== undefined
        ? overrideMeta.tdnMsB
        : effectiveType === 'N'
          ? Math.max(0, Math.round(effectiveNeuB * 1000))
          : effectiveType === 'D'
            ? speedMode === 'single'
              ? tdnMsA
              : Math.max(0, Math.round(tDispMinB * 60_000))
            : null;
    const tdnMsC = isVelocidadeMode
      ? null
      : overrideMeta?.tdnMsC !== undefined
        ? overrideMeta.tdnMsC
        : effectiveType === 'N'
          ? Math.max(0, Math.round(effectiveNeuC * 1000))
          : effectiveType === 'D'
            ? speedMode === 'single'
              ? tdnMsA
              : Math.max(0, Math.round(tDispMinC * 60_000))
            : null;

    const tentativeNum = currentList.length + 1;
    const fiaBadgeNote = isVelocidadeMode
      ? getStageControlBadgeLabel(
          overrideMeta?.stageControlKind,
          overrideMeta?.chLabel,
          overrideMeta?.maxSpeedZvcKmh
        )
      : null;
    const noteFinal =
      overrideMeta?.notes?.trim() ||
      tNote.trim() ||
      (overrideMeta?.isPc && !isVelocidadeMode
        ? overrideMeta.isHiddenSecretPc
          ? `PC Secreto ${pcs.length + 1}`
          : `PC ${pcs.length + 1}`
        : fiaBadgeNote || `${catalogMeta?.label || 'Referência'} #${tentativeNum}`);

    const effAferMode = isVelocidadeMode
      ? 'none'
      : overrideMeta?.aferMode ??
        (overrideMeta?.isCalibrationMark ? (overrideMeta?.resetsOdometer ? 'end' : 'checkpoint') : 'none');

    const pointSecId =
      isVelocidadeMode
        ? baseTrack[insertSegIdx]?.stageSectionId || activeStageSection?.id
        : undefined;
    const pointBlockKind =
      isVelocidadeMode
        ? baseTrack[insertSegIdx]?.stageBlockKind || activeStageSection?.blockKind || 'DESL'
        : undefined;

    const computedCap = computeExitCapAlongTrack(
      { lat: insertLat, lon: insertLon, routePointIndex: insertSegIdx },
      tentativeNum - 1,
      currentList,
      baseTrack
    );

    const nextTulipa: RoadbookTulipa = {
      tulipa: tentativeNum,
      totalKm: targetKm,
      displayKm: targetKm,
      interKm,
      lat: insertLat,
      lon: insertLon,
      cap: computedCap,
      idealTimeStr: formatIdealSingleHourCentisMs(idealTimeMs),
      idealTimeMs,
      type: effectiveType,
      section: prev?.section || 1,
      speedMode,
      avgSpeedKmh: effectiveType === 'N' ? 0 : effectiveAvgA,
      avgSpeedKmhA: effectiveType === 'N' ? 0 : effectiveAvgA,
      avgSpeedKmhB: effectiveType === 'N' ? 0 : effectiveAvgB,
      avgSpeedKmhC: effectiveType === 'N' ? 0 : effectiveAvgC,
      tdnMs: tdnMsA,
      tdnMsA,
      tdnMsB,
      tdnMsC,
      resetsOdometer:
        effAferMode === 'end'
          ? true
          : effAferMode === 'start'
            ? false
            : Boolean(overrideMeta?.resetsOdometer),
      isCalibrationMark: effAferMode !== 'none' || Boolean(overrideMeta?.isCalibrationMark),
      aferMode: effAferMode,
      raceMilestone: overrideMeta?.raceMilestone || 'none',
      dangerLevel: overrideMeta?.dangerLevel ?? 0,
      tulipaIcon: iconKind,
      customTulipaSvg: customSvg,
      tulipaComposition: composition || { baseSymbol: iconKind, stamps: [] },
      notes: noteFinal,
      isPc: isVelocidadeMode ? false : Boolean(overrideMeta?.isPc),
      isHiddenSecretPc: isVelocidadeMode ? false : Boolean(overrideMeta?.isPc && overrideMeta?.isHiddenSecretPc),
      pcStageName: overrideMeta?.pcStageName || prev?.pcStageName || availableStages[0] || DEFAULT_STAGE_FALLBACK,
      pcRadiusM: overrideMeta?.pcRadiusM || 15,
      pcDiscardable: Boolean(overrideMeta?.pcDiscardable),
      pcLineAngleDeg: overrideMeta?.pcLineAngleDeg ?? 0,
      stageSectionId: pointSecId,
      stageBlockKind: pointBlockKind,
      stageControlKind: isVelocidadeMode ? overrideMeta?.stageControlKind || 'none' : undefined,
      chLabel: isVelocidadeMode ? overrideMeta?.chLabel : undefined,
      maxSpeedZvcKmh: isVelocidadeMode ? overrideMeta?.maxSpeedZvcKmh : undefined,
      altitudeM: baseTrack[insertSegIdx]?.alt ?? null,
      routePointIndex: insertSegIdx,
      distanceAlongRouteKm: targetKm,
    };

    const mergedRaw = sortTulipasChronologically([...currentList, nextTulipa]);
    let nextList: RoadbookTulipa[];

    if (isVelocidadeMode) {
      const stageRes = recalculateStageRoadbook(
        mergedRaw,
        stageSections,
        exactPlan ? exactPlan.track : baseTrack
      );
      nextList = stageRes.tulipas;
      setStageTulipas(nextList);
      setStageSections(stageRes.sections);
    } else {
      nextList = enrichTulipasWithRouteCap(
        calculateRoadbookIdealTimes(mergedRaw, speedMode),
        baseTrack,
        true
      );
      setTulipas(nextList);
    }

    setTappedRouteAnchor(null);
    setTappedCoord(null);

    if (isMidRoute) {
      const shouldKeepOriginalTrack = hasPreTracedRouteAnchor && proj && proj.distM <= 18;
      if (!shouldKeepOriginalTrack && baseTrack.length >= 2) {
        const trackVertexLat = proj ? proj.projLat : insertLat;
        const trackVertexLon = proj ? proj.projLon : insertLon;
        const rawMidTrack = [
          ...baseTrack.slice(0, insertSegIdx + 1),
          {
            lat: trackVertexLat,
            lon: trackVertexLon,
            km: targetKm,
            speedKmh: effectiveType === 'N' ? 0 : effectiveAvgA,
            stageSectionId: pointSecId,
            stageBlockKind: pointBlockKind,
          },
          ...baseTrack.slice(insertSegIdx + 1),
        ];
        if (isVelocidadeMode) {
          setStageTrack(recalculateStageTrackDistances(rawMidTrack, odometerFactor));
        } else {
          setOfficialTrack(recalculateTrackDistances(rawMidTrack, odometerFactor));
        }
      }
      if (nextList.length > 0) {
        setOdoKm(
          baseTrack[baseTrack.length - 1]?.km ?? nextList[nextList.length - 1].totalKm
        );
      }
      setTNote('');
      setSavedToast(
        overrideMeta?.isPc && !isVelocidadeMode
          ? `PC inserido na rota (${targetKm.toFixed(3)} km)!`
          : `Tulipa inserida na rota (${targetKm.toFixed(3)} km)!`
      );
      window.setTimeout(() => setSavedToast(''), 2000);
      return;
    }

    if (exactPlan) {
      if (isVelocidadeMode) {
        setStageTrack(exactPlan.track);
      } else {
        setOfficialTrack(
          exactPlan.track.map((pt) => ({
            lat: pt.lat,
            lon: pt.lon,
            km: pt.km,
            speedKmh: pt.speedKmh,
          }))
        );
      }
      setTNote('');
      setSavedToast(`Inserido onde você tocou (${targetKm.toFixed(3)} km)!`);
      window.setTimeout(() => setSavedToast(''), 2000);
      return;
    }

    const rawAppended = [
      ...baseTrack,
      {
        lat: insertLat,
        lon: insertLon,
        km: targetKm,
        speedKmh: effectiveType === 'N' ? 0 : effectiveAvgA,
        stageSectionId: pointSecId,
        stageBlockKind: pointBlockKind,
      },
    ];
    if (isVelocidadeMode) {
      setStageTrack(recalculateStageTrackDistances(rawAppended, odometerFactor));
    } else {
      setOfficialTrack(recalculateTrackDistances(rawAppended, odometerFactor));
    }
    setTNote('');
    setSavedToast(
      overrideMeta?.isPc && !isVelocidadeMode
        ? `PC ${pcs.length + 1} inserido (${targetKm.toFixed(3)} km)!`
        : `Ref #${tentativeNum} inserida em ${targetKm.toFixed(3)} km!`
    );
    window.setTimeout(() => setSavedToast(''), 1800);

    if (!gpsRunning && prev && prev.lat && prev.lon) {
      const destCoord = { lat: insertLat, lon: insertLon };
      const reqId = ++routeSeqRef.current;
      void fetchOsrmRoadRoute(prev, destCoord).then((roadPts) => {
        if (routeSeqRef.current !== reqId || roadPts.length < 2) return;
        const stitched: StageTrackPoint[] = [
          ...baseTrack,
          ...roadPts.slice(1).map((pt) => ({
            lat: pt.lat,
            lon: pt.lon,
            km: 0,
            speedKmh: effectiveType === 'N' ? 0 : effectiveAvgA,
            stageSectionId: pointSecId,
            stageBlockKind: pointBlockKind,
          })),
        ];
        applyTrackReshapeAndCascade(cleanRouteBacktrackSpikes(stitched), nextList);
      });
    }
  };

  const handleQuickInsertStageControl = (controlKind: StageControlKind, sectionOverrideId?: string) => {
    const iconMap: Record<StageControlKind, TulipaIconKind> = {
      none: 'straight',
      ch: 'fia_ch',
      ss_start: 'fia_ss_start',
      flying_finish: 'fia_flying_finish',
      stop: 'fia_stop',
      zvc_start: 'fia_zvc',
      zvc_end: 'fia_zvc',
      service_park: 'fia_service_park',
      regroup: 'fia_service_park',
      ambulance: 'fia_ambulance',
      chicane: 'fia_chicane',
      parc_ferme: 'fia_parc_ferme',
    };
    const targetSection =
      stageSections.find((sec) => sec.id === sectionOverrideId) || activeStageSection;
    const chLabel = controlKind === 'ch' ? targetSection?.chCode || 'CH' : undefined;
    const zvcSpeed =
      controlKind === 'zvc_start' ? targetSection?.maxSpeedZvcKmh || 40 : undefined;
    const badge = getStageControlBadgeLabel(controlKind, chLabel, zvcSpeed) || 'Controle FIA';
    armPlacement(badge, (coord, anchor) => {
      insertQuickTulipa(iconMap[controlKind], undefined, undefined, {
        notes: badge,
        stageControlKind: controlKind,
        chLabel,
        maxSpeedZvcKmh: zvcSpeed,
        resetsOdometer: controlKind === 'ss_start',
        coordOverride: coord,
        anchorOverride: anchor,
      });
    });
  };


  // Clicar numa pendência da Validação CBA/FIA leva ao local do ajuste:
  // seleciona o bloco, centraliza o mapa no km da pendência e arma a
  // colocação do controle que falta (CH, Largada, Chegada, STOP...).
  const handleValidationIssueClick = (issue: StageValidationIssue) => {
    if (issue.sectionId) setActiveStageSectionId(issue.sectionId);
    setSurveyStageMode('place_refs');
    setMobilePane('map');
    const targetKm = issue.anchorKm;
    let coord: { lat: number; lon: number } | null = null;
    if (typeof targetKm === 'number') {
      let best: StageTrackPoint | null = null;
      let bestDiff = Infinity;
      stageTrack.forEach((pt) => {
        const d = Math.abs(pt.km - targetKm);
        if (d < bestDiff) { bestDiff = d; best = pt; }
      });
      if (best) coord = { lat: (best as StageTrackPoint).lat, lon: (best as StageTrackPoint).lon };
      if (!coord) {
        const row = [...stageTulipas].sort(
          (a, b) => Math.abs(a.totalKm - targetKm) - Math.abs(b.totalKm - targetKm)
        )[0];
        if (row) coord = { lat: row.lat, lon: row.lon };
      }
    }
    if (!coord && issue.sectionId) {
      const row = stageTulipas.find((t) => t.stageSectionId === issue.sectionId);
      if (row) coord = { lat: row.lat, lon: row.lon };
    }
    if (coord) {
      mapRef.current?.setView([coord.lat, coord.lon], Math.max(mapRef.current.getZoom(), 16), { animate: true });
      setLastCoord(coord);
    }
    if (issue.fixControlKind) {
      handleQuickInsertStageControl(issue.fixControlKind, issue.sectionId);
    } else {
      setSavedToast(`Ajuste em "${issue.sectionName}": ${issue.message}`);
      window.setTimeout(() => setSavedToast(''), 3800);
    }
  };

  // ===== Fluxo guiado velocidade: Parque → Largada → Chegada → Largada… → Parque
  // Blocos DESL/SS nascem da sequência de controles; rota por estradas (OSRM)
  // entre pontos consecutivos; referências automáticas dentro da especial.
  const guidedStep = isVelocidadeMode ? deriveGuidedNextStep(stageTulipas) : null;
  // Pendência vencida (a rota já passou dela e seguiu para os próximos
  // blocos) vem ANTES do próximo passo guiado: é o ajuste na ordem certa,
  // não pedir a próxima largada com erro aberto atrás.
  const routeMaxKm = stageTrack.length > 0
    ? stageTrack[stageTrack.length - 1].km
    : stageTulipas[stageTulipas.length - 1]?.totalKm ?? 0;
  const overdueIssue = isVelocidadeMode
    ? stageValidationIssues.find(
        (i) => i.fixControlKind && typeof i.anchorKm === 'number' && i.anchorKm < routeMaxKm - 0.05
      ) || null
    : null;
  const [guidedBusy, setGuidedBusy] = useState(false);
  const [guidedSsName, setGuidedSsName] = useState('');
  const guidedSsNameRef = useRef('');
  const [itinerarySequence, setItinerarySequence] = useState<StageItineraryItem[]>(
    () => event.stageItinerarySequence || []
  );
  const parkCoord = (() => {
    const park = stageTulipas.find((t) => t.stageControlKind === 'service_park');
    return park ? { lat: park.lat, lon: park.lon } : null;
  })();
  const sequenceRows = isVelocidadeMode
    ? computeSequenceRows(itinerarySequence, stageSections, stageTulipas, parkCoord)
    : null;
  const addSequenceItem = (kind: StageItineraryItemKind, sectionId?: string, name?: string) =>
    setItinerarySequence((prev) => [
      ...prev,
      { id: `seq_${Date.now()}_${prev.length}`, kind, sectionId, name: name || ITINERARY_ITEM_LABELS[kind] },
    ]);
  const moveSequenceItem = (idx: number, dir: -1 | 1) =>
    setItinerarySequence((prev) => {
      const next = [...prev];
      const j = idx + dir;
      if (j < 0 || j >= next.length) return prev;
      [next[idx], next[j]] = [next[j], next[idx]];
      return next;
    });

  const makeGuidedTulipa = (
    partial: Partial<RoadbookTulipa> & { lat: number; lon: number; totalKm: number }
  ): RoadbookTulipa =>
    ({
      tulipa: 1,
      type: 'V',
      section: 1,
      interKm: 0,
      displayKm: partial.totalKm,
      distanceAlongRouteKm: partial.totalKm,
      cap: null,
      idealTimeStr: '0:00:00.00',
      idealTimeMs: 0,
      speedMode,
      avgSpeedKmh: 0,
      avgSpeedKmhA: 0,
      avgSpeedKmhB: 0,
      avgSpeedKmhC: 0,
      resetsOdometer: false,
      isPc: false,
      isHiddenSecretPc: false,
      dangerLevel: 0,
      tulipaIcon: 'straight',
      notes: '',
      ...partial,
    }) as RoadbookTulipa;

  const placeGuidedPoint = async (
    step: GuidedNextStep,
    coord: { lat: number; lon: number }
  ) => {
    if (guidedBusy) return;
    setGuidedBusy(true);
    try {
      const controls = guidedFlowControls(stageTulipas);
      const prev = controls[controls.length - 1];
      const park = controls.find((t) => t.stageControlKind === 'service_park');
      const dest =
        (step.kind === 'return_park' || step.kind === 'park_stop') && park ? { lat: park.lat, lon: park.lon } : coord;

      // Primeiro ponto: Parque de Apoio (sem trecho ainda).
      if (step.kind === 'service_park' || !prev) {
        const reuseDefault =
          stageTulipas.length === 0 &&
          stageSections.length === 1 &&
          stageSections[0].blockKind === 'DESL';
        const sec = reuseDefault
          ? stageSections[0]
          : createGuidedSection('DESL', 'Deslocamento 1', `${Date.now()}`, 1);
        const sections = reuseDefault ? stageSections : [...stageSections, sec];
        const track: StageTrackPoint[] = [
          { lat: dest.lat, lon: dest.lon, km: 0, speedKmh: tAvg, stageSectionId: sec.id, stageBlockKind: 'DESL' },
        ];
        const rows = [
          makeGuidedTulipa({
            lat: dest.lat,
            lon: dest.lon,
            totalKm: 0,
            routePointIndex: 0,
            stageSectionId: sec.id,
            stageBlockKind: 'DESL',
            stageControlKind: 'service_park',
            tulipaIcon: 'fia_service_park',
            notes: 'PARQUE DE APOIO',
          }),
        ];
        const res = recalculateStageRoadbook(rows, sections, track);
        setStageSections(res.sections);
        setStageTrack(track);
        setStageTulipas(res.tulipas);
        setStageAnchors([
          { id: makeAnchorId(), lat: dest.lat, lon: dest.lon, stageSectionId: sec.id, stageBlockKind: 'DESL' },
        ]);
        setActiveStageSectionId(sec.id);
        setOdoKm(0);
        setSavedToast('Parque de Apoio criado. Agora toque onde fica a Largada da SS1.');
        window.setTimeout(() => setSavedToast(''), 3200);
        return;
      }

      // Trecho entre o controle anterior e o ponto tocado.
      const legKind: StageBlockKind = step.legBlockKind;
      const reuseDefault =
        legKind === 'DESL' &&
        stageSections.length === 1 &&
        stageSections[0].blockKind === 'DESL' &&
        !stageTulipas.some((t) => t.stageSectionId === stageSections[0].id && t.stageControlKind !== 'service_park');
      const ssCustomName =
        guidedSsNameRef.current.trim() ||
        (step.kind === 'flying_finish'
          ? [...stageTulipas].reverse().find((t) => t.stageControlKind === 'ss_start')
              ?.notes?.replace(/^LARGADA\s+/i, '').trim() || ''
          : '');
      const secName =
        legKind === 'SS'
          ? ssCustomName || `SS${step.ssNumber}`
          : step.kind === 'return_park'
            ? 'Deslocamento — Volta ao Parque'
            : step.kind === 'park_stop'
              ? 'Deslocamento — Parque de Apoio'
              : reuseDefault
                ? 'Deslocamento 1'
                : guidedSectionName('DESL', stageTulipas, stageSections);
      const sec = reuseDefault
        ? { ...stageSections[0], name: secName }
        : createGuidedSection(
            legKind,
            secName,
            `${Date.now()}`,
            stageSections.filter((s) => s.blockKind === 'DESL').length + 1
          );
      const sections = reuseDefault
        ? stageSections.map((s) => (s.id === sec.id ? sec : s))
        : [...stageSections, sec];

      // Preview instantâneo: linha reta + controle NA HORA do toque; OSRM
      // refina em segundo plano (timeout 3s) sem travar a UI nem gerar
      // referências. Se ele ajustar a rota antes, o refinamento é descartado.
      const ssNameAtPlace = guidedSsNameRef.current.trim();
      const commitLeg = (roadPts: Array<{ lat: number; lon: number }>, isPreview = false) => {
      const baseTrack = stageTrack.length > 0 ? stageTrack : [
        { lat: prev.lat, lon: prev.lon, km: prev.totalKm, stageSectionId: prev.stageSectionId, stageBlockKind: prev.stageBlockKind } as StageTrackPoint,
      ];
      const legStartIdx = baseTrack.length - 1;
      const legPts: StageTrackPoint[] = roadPts.slice(1).map((pt) => ({
        lat: pt.lat,
        lon: pt.lon,
        km: 0,
        speedKmh: tAvg,
        stageSectionId: sec.id,
        stageBlockKind: legKind,
      }));
      if (legPts.length === 0) {
        legPts.push({ lat: dest.lat, lon: dest.lon, km: 0, speedKmh: tAvg, stageSectionId: sec.id, stageBlockKind: legKind });
      }
      const track = recalculateStageTrackDistances([...baseTrack, ...legPts], odometerFactor);
      const endIdx = track.length - 1;
      const endKm = track[endIdx].km;
      const legTrack = track.slice(legStartIdx);

      const controlKind: StageControlKind =
        step.kind === 'ss_start'
          ? 'ss_start'
          : step.kind === 'flying_finish'
            ? 'flying_finish'
            : 'service_park';
      const controlRow = makeGuidedTulipa({
        lat: track[endIdx].lat,
        lon: track[endIdx].lon,
        totalKm: endKm,
        routePointIndex: endIdx,
        stageSectionId: sec.id,
        stageBlockKind: legKind,
        stageControlKind: controlKind,
        tulipaIcon:
          controlKind === 'ss_start'
            ? 'fia_ss_start'
            : controlKind === 'flying_finish'
              ? 'fia_flying_finish'
              : 'fia_service_park',
        notes:
          controlKind === 'ss_start'
            ? `LARGADA ${ssNameAtPlace || `SS${step.ssNumber}`}`
            : controlKind === 'flying_finish'
              ? `CHEGADA LANÇADA ${secName}`
              : step.kind === 'park_stop'
                ? 'PARQUE DE APOIO'
                : 'PARQUE DE APOIO (CHEGADA)',
        resetsOdometer: controlKind === 'ss_start',
      });

      // Só o risco azul + controle: tulipas/referências automáticas SÓ
      // quando o organizador clicar em 🪄 Criar Referências (regra do Márlon).
      const rows = [...stageTulipas, controlRow].sort((a, b) => a.totalKm - b.totalKm);
      const res = recalculateStageRoadbook(rows, sections, track);
      setStageSections(res.sections);
      setStageTrack(track);
      setStageTulipas(enrichTulipasWithRouteCap(res.tulipas, track, true));
      if (isPreview) {
        setStageAnchors((prevAnchors) => [
          ...prevAnchors,
          { id: makeAnchorId(), lat: dest.lat, lon: dest.lon, stageSectionId: sec.id, stageBlockKind: legKind },
        ]);
      }
      setActiveStageSectionId(sec.id);
      setOdoKm(endKm);
      if (step.kind === 'flying_finish') { guidedSsNameRef.current = ''; setGuidedSsName(''); }
      const next = deriveGuidedNextStep(res.tulipas);
      setSavedToast(
        step.kind === 'return_park'
          ? 'Roteiro fechado no Parque de Apoio ✓'
          : `${secName} criado (${(endKm - (track[legStartIdx]?.km ?? 0)).toFixed(2)} km). ${next.title}.`
      );
      window.setTimeout(() => setSavedToast(''), 3800);
        return track;
      };
      const previewTrack = commitLeg([prev, dest], true);
      setGuidedBusy(false);
      void fetchOsrmRoadRoute(prev, dest).then((roadPts) => {
        if (roadPts.length < 3) return;
        const cur = stageTrackRef.current;
        const untouched =
          cur.length === previewTrack.length &&
          Math.abs((cur[cur.length - 1]?.km ?? 0) - (previewTrack[previewTrack.length - 1]?.km ?? 0)) < 0.001 &&
          cur[cur.length - 1]?.lat === previewTrack[previewTrack.length - 1]?.lat &&
          cur[cur.length - 1]?.lon === previewTrack[previewTrack.length - 1]?.lon;
        if (untouched) commitLeg(roadPts);
      });
      return;
    } finally {
      setGuidedBusy(false);
    }
  };

  // Âncora já traçada como ponto do fluxo guiado: insere só o controle
  // naquele km exato, sem criar ponto novo nem duplicar o trecho.
  const placeGuidedPointAtExistingAnchor = (coord: { lat: number; lon: number }): boolean => {
    if (!guidedStep || guidedStep.finished || guidedBusy) return false;
    const step = guidedStep;
    const controls = guidedFlowControls(stageTulipas);
    const prev = controls[controls.length - 1];
    let bestIdx = -1; let bestDist = Infinity;
    stageTrack.forEach((pt, i) => {
      const d = haversineMeters(coord.lat, coord.lon, pt.lat, pt.lon);
      if (d < bestDist) { bestDist = d; bestIdx = i; }
    });
    if (bestIdx < 0 || bestDist > 60) return false;
    const pt = stageTrack[bestIdx];
    if (prev && pt.km <= prev.totalKm + 0.02) return false;
    const controlKind: StageControlKind =
      step.kind === 'ss_start' ? 'ss_start' : step.kind === 'flying_finish' ? 'flying_finish' : 'service_park';
    const ssName = guidedSsNameRef.current.trim() ||
      (step.kind === 'flying_finish'
        ? [...stageTulipas].reverse().find((t) => t.stageControlKind === 'ss_start')?.notes?.replace(/^LARGADA\s+/i, '').trim() || `SS${step.ssNumber}`
        : `SS${step.ssNumber}`);
    const row = makeGuidedTulipa({
      lat: pt.lat, lon: pt.lon, totalKm: pt.km, routePointIndex: bestIdx,
      stageSectionId: pt.stageSectionId, stageBlockKind: pt.stageBlockKind,
      stageControlKind: controlKind,
      tulipaIcon: controlKind === 'ss_start' ? 'fia_ss_start' : controlKind === 'flying_finish' ? 'fia_flying_finish' : 'fia_service_park',
      notes: controlKind === 'ss_start' ? `LARGADA ${ssName}` : controlKind === 'flying_finish' ? `CHEGADA LANÇADA ${ssName}` : 'PARQUE DE APOIO',
      resetsOdometer: controlKind === 'ss_start',
    });
    const rows = [...stageTulipas, row].sort((a, b) => a.totalKm - b.totalKm);
    const res = recalculateStageRoadbook(rows, stageSections, stageTrack);
    setStageTulipas(enrichTulipasWithRouteCap(res.tulipas, stageTrack, true));
    if (step.kind === 'flying_finish') { guidedSsNameRef.current = ''; setGuidedSsName(''); }
    const next = deriveGuidedNextStep(res.tulipas);
    setSavedToast(`${step.title.replace('Toque onde fica a ', '')} marcada neste ponto (km ${pt.km.toFixed(3)}). ${next.title}.`);
    window.setTimeout(() => setSavedToast(''), 3800);
    return true;
  };

  const armGuidedStep = () => {
    if (!guidedStep || guidedStep.finished) return;
    const step = guidedStep;
    armPlacement(step.title, (coord) => {
      if (!placeGuidedPointAtExistingAnchor(coord)) void placeGuidedPoint(step, coord);
    });
  };

  const handleReturnToPark = () => {
    if (!guidedStep?.canReturnToPark) return;
    void placeGuidedPoint(
      { ...guidedStep, kind: 'return_park', legBlockKind: 'DESL' },
      { lat: 0, lon: 0 }
    );
  };

  // Parque de Apoio entre voltas (SS1 SS2 SS3 → apoio → SS1 SS2 SS3…).
  const handleParkStop = () => {
    if (!guidedStep?.canReturnToPark) return;
    void placeGuidedPoint(
      { ...guidedStep, kind: 'park_stop', legBlockKind: 'DESL' },
      { lat: 0, lon: 0 }
    );
  };

  const previousStages = stageSections.filter((s) => s.blockKind === 'SS');

  // Repetir especial já criada: deslocamento até a mesma largada + nova
  // passagem pela mesma pista (mesmo nome, passagem numerada), em qualquer ordem.
  const handleRepeatStage = async (sourceSecId: string) => {
    if (guidedBusy || !guidedStep || guidedStep.kind !== 'ss_start') return;
    const sourceSec = stageSections.find((s) => s.id === sourceSecId);
    const srcRows = stageTulipas.filter((t) => t.stageSectionId === sourceSecId);
    const srcFinish = srcRows.find((t) => t.stageControlKind === 'flying_finish');
    const srcStart =
      srcRows.find((t) => t.stageControlKind === 'ss_start') ||
      [...stageTulipas]
        .filter((t) => t.stageControlKind === 'ss_start' && srcFinish && t.totalKm <= srcFinish.totalKm)
        .sort((a, b) => b.totalKm - a.totalKm)[0];
    const controls = guidedFlowControls(stageTulipas);
    const prev = controls[controls.length - 1];
    if (!sourceSec || !srcStart || !srcFinish || !prev) return;
    setGuidedBusy(true);
    try {
      const passage =
        stageSections.filter(
          (s) => s.blockKind === 'SS' && s.name.replace(/\s+\d+$/, '') === sourceSec.name.replace(/\s+\d+$/, '')
        ).length + 1;
      const baseName = sourceSec.name.replace(/\s+\d+$/, '');
      const newName = /^SS\d+$/.test(baseName) ? `SS${guidedStep.ssNumber}` : `${baseName} ${passage}`;
      const deslSec = createGuidedSection(
        'DESL',
        guidedSectionName('DESL', stageTulipas, stageSections),
        `${Date.now()}d`,
        stageSections.filter((s) => s.blockKind === 'DESL').length + 1
      );
      const ssSec = createGuidedSection('SS', newName, `${Date.now()}s`, 0);

      let track = stageTrack.length > 0 ? [...stageTrack] : [
        { lat: prev.lat, lon: prev.lon, km: prev.totalKm, stageSectionId: prev.stageSectionId, stageBlockKind: prev.stageBlockKind } as StageTrackPoint,
      ];
      const appendLeg = async (
        from: { lat: number; lon: number },
        to: { lat: number; lon: number },
        sec: StageSectionHeader,
        kind: StageBlockKind,
        preFetched?: Array<{ lat: number; lon: number }>
      ) => {
        const road = preFetched ?? (await fetchOsrmRoadRoute(from, to));
        const pts = road.slice(1).map((pt) => ({
          lat: pt.lat, lon: pt.lon, km: 0, speedKmh: tAvg, stageSectionId: sec.id, stageBlockKind: kind,
        }));
        if (pts.length === 0) pts.push({ lat: to.lat, lon: to.lon, km: 0, speedKmh: tAvg, stageSectionId: sec.id, stageBlockKind: kind });
        const startIdx = track.length - 1;
        track = recalculateStageTrackDistances([...track, ...pts], odometerFactor);
        return { startIdx, endIdx: track.length - 1, endKm: track[track.length - 1].km };
      };

      const [deslRoad, ssRoad] = await Promise.all([fetchOsrmRoadRoute(prev, srcStart), fetchOsrmRoadRoute(srcStart, srcFinish)]);
      const desl = await appendLeg(prev, srcStart, deslSec, 'DESL', deslRoad);
      const startRow = makeGuidedTulipa({
        lat: track[desl.endIdx].lat, lon: track[desl.endIdx].lon, totalKm: desl.endKm,
        routePointIndex: desl.endIdx, stageSectionId: deslSec.id, stageBlockKind: 'DESL',
        stageControlKind: 'ss_start', tulipaIcon: 'fia_ss_start',
        notes: `LARGADA ${newName}`, resetsOdometer: true,
      });
      const ss = await appendLeg(srcStart, srcFinish, ssSec, 'SS', ssRoad);
      const finishRow = makeGuidedTulipa({
        lat: track[ss.endIdx].lat, lon: track[ss.endIdx].lon, totalKm: ss.endKm,
        routePointIndex: ss.endIdx, stageSectionId: ssSec.id, stageBlockKind: 'SS',
        stageControlKind: 'flying_finish', tulipaIcon: 'fia_flying_finish',
        notes: `CHEGADA LANÇADA ${newName}`,
      });
      // Referências copiadas da passagem original, deslocadas para o novo km.
      const kmDelta = desl.endKm - srcStart.totalKm;
      const refRows = srcRows
        .filter((t) => !t.stageControlKind || t.stageControlKind === 'none')
        .map((t) => {
          const km = Number((t.totalKm + kmDelta).toFixed(3));
          let idx = ss.startIdx;
          let best = Infinity;
          track.forEach((pt, i) => {
            const d = Math.abs(pt.km - km);
            if (i >= ss.startIdx && d < best) { best = d; idx = i; }
          });
          return makeGuidedTulipa({
            ...t, totalKm: km, routePointIndex: idx,
            stageSectionId: ssSec.id, stageBlockKind: 'SS', stageControlKind: 'none',
          });
        });

      const sections = [...stageSections, deslSec, ssSec];
      const rows = [...stageTulipas, startRow, ...refRows, finishRow].sort((a, b) => a.totalKm - b.totalKm);
      const res = recalculateStageRoadbook(rows, sections, track);
      setStageSections(res.sections);
      setStageTrack(track);
      setStageTulipas(enrichTulipasWithRouteCap(res.tulipas, track, true));
      setActiveStageSectionId(ssSec.id);
      setOdoKm(ss.endKm);
      setSavedToast(`${newName} criada repetindo ${sourceSec.name}. ${deriveGuidedNextStep(res.tulipas).title}.`);
      window.setTimeout(() => setSavedToast(''), 3800);
    } finally {
      setGuidedBusy(false);
    }
  };

  const handleGuidedItineraryPdf = async () => {
    if (itinerarySequence.length > 0) {
      const blocks = sequenceToItineraryBlocks(itinerarySequence, stageSections, stageTulipas, parkCoord);
      await exportStageItineraryPdf(
        {
          ...event,
          name: eventName.trim() || event.name,
          date: eventDate,
          location: eventLocation.trim() || event.location,
          stageSections: blocks.sections,
          stageTrack: blocks.track,
          stageRoadbook: {
            id: event.stageRoadbook?.id || `rb_stage_${event.id}`,
            eventName: eventName.trim() || event.name,
            fileName: event.stageRoadbook?.fileName || `${event.id}_stage.nbp`,
            sourceFormat: 'STAGE_FIA',
            speedMode: 'single',
            tulipas: blocks.tulipas,
            countV: blocks.tulipas.length,
            countD: 0,
            countN: 0,
            totalKm: blocks.track[blocks.track.length - 1]?.km ?? 0,
          },
        },
        { pageFormat: pdfPageFormat }
      );
      return;
    }
    const synced = recalculateStageRoadbook(stageTulipas, stageSections, stageTrack);
    await exportStageItineraryPdf(
      {
        ...event,
        name: eventName.trim() || event.name,
        date: eventDate,
        location: eventLocation.trim() || event.location,
        stageSections: synced.sections,
        stageTrack,
        stageRoadbook: {
          id: event.stageRoadbook?.id || `rb_stage_${event.id}`,
          eventName: eventName.trim() || event.name,
          fileName: event.stageRoadbook?.fileName || `${event.id}_stage.nbp`,
          sourceFormat: 'STAGE_FIA',
          speedMode: 'single',
          tulipas: synced.tulipas,
          countV: synced.tulipas.length,
          countD: 0,
          countN: 0,
          totalKm: synced.totalKm,
        },
      },
      { pageFormat: pdfPageFormat }
    );
  };

  const handleGenerateAutoPcs = () => {
    if (isVelocidadeMode) return;
    const parsedInterval = Number(String(autoPcIntervalKm).replace(',', '.'));
    if (!Number.isFinite(parsedInterval) || parsedInterval < 0.2) {
      setSavedToast('Informe um intervalo válido (mínimo 0.2 km).');
      window.setTimeout(() => setSavedToast(''), 2200);
      return;
    }
    const trackForAuto = getBaseTrackForEdit();
    if (trackForAuto.length < 2) {
      setSavedToast('Trace a linha azul no mapa ou tenha ao menos 2 pontos antes de gerar PCs.');
      window.setTimeout(() => setSavedToast(''), 2500);
      return;
    }

    const res = generateAutoSecretPcsAlongRoute(tulipas, trackForAuto, {
      intervalKm: parsedInterval,
      onlyAverageSpeedV: autoPcOnlyV,
      replacePreviousAutoPcs: autoPcReplacePrev,
      speedMode,
      defaultStageName: availableStages[0] || DEFAULT_STAGE_FALLBACK,
      radiusM: 15,
    });
    setTulipas(enrichTulipasWithRouteCap(res.tulipas, trackForAuto, true));
    setShowAutoPcPopover(false);
    setSavedToast(
      res.generatedCount > 0
        ? `⚡ ${res.generatedCount} PC${res.generatedCount > 1 ? 's' : ''} Secreto${res.generatedCount > 1 ? 's' : ''} gerado${res.generatedCount > 1 ? 's' : ''} a cada ${parsedInterval.toFixed(1)} km${
            res.skippedNonVCount > 0 ? ` (${res.skippedNonVCount} trecho(s) N/D pulado(s))` : ''
          }!`
        : 'Nenhum novo PC inserido nesse intervalo (verifique extensão da rota ou trechos N/D).'
    );
    window.setTimeout(() => setSavedToast(''), 3200);
  };

  const handleGenerateAutoReferences = async () => {
    const trackForAuto = getBaseTrackForEdit();
    if (trackForAuto.length < 2) {
      setSavedToast('Trace a rota no mapa (mínimo 2 pontos) antes de criar referências.');
      window.setTimeout(() => setSavedToast(''), 2600);
      return;
    }

    setGeneratingAutoRefs(true);
    try {
      const osmRes = await fetchOsmRoadJunctionsAlongTrack(trackForAuto).catch(() => ({
        hints: [],
        osmAvailable: false,
      }));
      const res = generateAutoReferencesFromRoute(trackForAuto, activeTulipas, {
        speedMode,
        avgSpeedKmh: tAvg,
        avgSpeedKmhB: tAvgB,
        avgSpeedKmhC: tAvgC,
        defaultStageName: availableStages[0] || DEFAULT_STAGE_FALLBACK,
        odometerCalibrationFactor: odometerFactor,
        osmIntersections: osmRes.hints,
        osmAvailable: osmRes.osmAvailable,
      });

      let addedRefs = res.generatedCount;
      if (isVelocidadeMode) {
        // Mescla com o que já existe (controles Parque/Largada/Chegada NÃO são
        // apagados) e, sem cruzamentos OSM, gera referências nas curvas da
        // rota — antes substituía tudo e gerava zero no meio do trecho.
        const totalKm = trackForAuto[trackForAuto.length - 1]?.km ?? res.totalRouteKm;
        const nearExisting = (km: number) =>
          stageTulipas.some((t) => Math.abs(t.totalKm - km) < 0.015);
        const secForKm = (km: number, routePointIndex?: number) => {
          const pt =
            typeof routePointIndex === 'number' ? trackForAuto[routePointIndex] : undefined;
          return {
            stageSectionId: pt?.stageSectionId || activeStageSection?.id,
            stageBlockKind: pt?.stageBlockKind || activeStageSection?.blockKind || ('DESL' as StageBlockKind),
          };
        };
        let fresh: RoadbookTulipa[] = res.tulipas
          .filter((t) => t.totalKm > 0.02 && t.totalKm < totalKm - 0.02 && !nearExisting(t.totalKm))
          .map((t) => ({
            ...t,
            ...secForKm(t.totalKm, t.routePointIndex),
            stageControlKind: 'none' as StageControlKind,
            isPc: false,
            isHiddenSecretPc: false,
            resetsOdometer: false,
          }));
        {
          const bendFresh = buildBendReferences(trackForAuto, { minTurnDeg: 45, minSpacingM: 60 })
            .filter((b) => !nearExisting(b.totalKm) && !fresh.some((t) => Math.abs(t.totalKm - b.totalKm) < 0.03))
            .map((b) =>
              makeGuidedTulipa({
                lat: b.lat,
                lon: b.lon,
                totalKm: b.totalKm,
                routePointIndex: b.routePointIndex,
                cap: b.cap,
                tulipaIcon: b.icon,
                notes: b.notes,
                ...secForKm(b.totalKm, b.routePointIndex),
                stageControlKind: 'none',
              })
            );
          fresh = [...fresh, ...bendFresh].sort((a, b) => a.totalKm - b.totalKm);
        }
        addedRefs = fresh.length;
        const merged = [...stageTulipas, ...fresh].sort((a, b) => a.totalKm - b.totalKm);
        const stageRes = recalculateStageRoadbook(merged, stageSections, trackForAuto);
        setStageTulipas(enrichTulipasWithRouteCap(stageRes.tulipas, trackForAuto, true));
        setStageSections(stageRes.sections);
        setOdoKm(stageRes.totalKm);
      } else {
        setTulipas(enrichTulipasWithRouteCap(res.tulipas, trackForAuto, true));
        setOdoKm(res.totalRouteKm);
      }

      setShowAutoPcPopover(false);
      setSavedToast(
        `🪄 ${addedRefs} referências geradas (${res.totalRouteKm.toFixed(3)} km)${
          res.osmIntersectionsUsed > 0
            ? ` · ${res.osmIntersectionsUsed} cruzamento(s)/entroncamento(s) reais OSM`
            : osmRes.osmAvailable
              ? ' · Nenhum cruzamento lateral detectado na malha OSM'
              : ' · Sem conexão Overpass OSM (apenas Largada/Fim/Laços)'
        }!`
      );
      window.setTimeout(() => setSavedToast(''), 3400);
    } finally {
      setGeneratingAutoRefs(false);
    }
  };

  const handleAddTeam = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTeam.carNumber.trim() || !newTeam.pilotName.trim() || !newTeam.navigatorName.trim()) {
      return;
    }
    const cleanCar = newTeam.carNumber.trim();
    const created: TeamRegistration = {
      teamId: `PS-${cleanCar.replace(/[^A-Z0-9]/gi, '').toUpperCase()}`,
      eventId: event.id,
      carNumber: cleanCar,
      category: newTeam.category,
      vehicle: newTeam.vehicle.trim() || undefined,
      pilotName: newTeam.pilotName.trim(),
      pilotEmail: newTeam.pilotEmail.trim().toLowerCase(),
      navigatorName: newTeam.navigatorName.trim(),
      navigatorEmail: newTeam.navigatorEmail.trim().toLowerCase(),
      startTime: newTeam.startTime.trim() || '09:00:00',
      registrationStatus: 'confirmed',
    };
    setTeams((curr) => [...curr, created]);
    setNewTeam((prev) => ({
      ...prev,
      carNumber: '',
      vehicle: '',
      pilotName: '',
      pilotEmail: '',
      navigatorName: '',
      navigatorEmail: '',
    }));
  };

  const buildUpdatedEvent = (): RallyEvent => {
    const syncedTulipas = enrichTulipasWithRouteCap(
      calculateRoadbookIdealTimes(tulipas, speedMode),
      officialTrack,
      false
    );
    const totalKm =
      syncedTulipas.length > 0 ? syncedTulipas[syncedTulipas.length - 1].totalKm : 0;
    const roadbook: ParsedRoadbook = {
      id: event.roadbook?.id || `rb_${event.id}`,
      eventName: eventName.trim() || event.name,
      fileName: event.roadbook?.fileName || `${event.id}.nbp`,
      sourceFormat: 'SURVEY',
      speedMode,
      tulipas: syncedTulipas,
      countV: syncedTulipas.filter((t) => t.type === 'V').length,
      countD: syncedTulipas.filter((t) => t.type === 'D').length,
      countN: syncedTulipas.filter((t) => t.type === 'N').length,
      totalKm: Number(totalKm.toFixed(3)),
    };

    const syncedStage = recalculateStageRoadbook(stageTulipas, stageSections, stageTrack);
    const stageRoadbook: ParsedRoadbook = {
      id: event.stageRoadbook?.id || `rb_stage_${event.id}`,
      eventName: eventName.trim() || event.name,
      fileName: event.stageRoadbook?.fileName || `${event.id}_stage.nbp`,
      sourceFormat: 'STAGE_FIA',
      speedMode: 'single',
      tulipas: syncedStage.tulipas,
      countV: syncedStage.tulipas.length,
      countD: 0,
      countN: 0,
      totalKm: syncedStage.totalKm,
    };

    return {
      ...event,
      name: eventName.trim() || event.name,
      date: eventDate,
      location: eventLocation.trim() || event.location,
      createdByEmail: event.createdByEmail || creatorEmail,
      creatorMode,
      odometerCalibrationFactor: odometerFactor,
      defaultSpeedMode: speedMode,
      roadbookId: roadbook.id,
      roadbook,
      officialTrack,
      officialAnchors,
      pcs,
      stageRoadbook,
      stageTrack,
      stageAnchors,
      stageSections: syncedStage.sections,
      stageItinerarySequence: itinerarySequence,
      teams,
      updatedAtIso: new Date().toISOString(),
    };
  };

  const handleExportOfficial = async (
    kind:
      | 'roadbook'
      | 'nbp'
      | 'rbk'
      | 'gpx'
      | 'kml'
      | 'startlist'
      | 'entrants'
      | 'results'
      | 'pitstop'
  ) => {
    setExportingKind(kind);
    try {
      const snapshot = buildUpdatedEvent();
      if (kind === 'roadbook') {
        await exportRoadbookOfficialPdf(snapshot, {
          speedMode,
          creatorMode,
          pageFormat: pdfPageFormat,
        });
        setSavedToast(`PDF ${pdfPageFormat.toUpperCase()} do Livro de Bordo gerado!`);
      } else if (kind === 'nbp') {
        await exportRoadbookDigitalZipPackage(snapshot, {
          ext: 'nbp',
          creatorMode,
          speedMode,
        });
        setSavedToast('Pacote Digital .NBP exportado!');
      } else if (kind === 'rbk') {
        await exportRoadbookDigitalZipPackage(snapshot, {
          ext: 'rbk',
          creatorMode,
          speedMode,
        });
        setSavedToast('Pacote Digital .RBK exportado!');
      } else if (kind === 'gpx') {
        await exportRoadbookOpenRallyGpx(snapshot, creatorMode);
        setSavedToast('Arquivo .GPX OpenRally exportado!');
      } else if (kind === 'kml') {
        await exportRoadbookKml(snapshot, creatorMode);
        setSavedToast('Arquivo .KML Google Earth exportado!');
      } else if (kind === 'startlist') {
        await exportStartListOfficialPdf(snapshot);
        setSavedToast('PDF da Lista de Largada Oficial gerado!');
      } else if (kind === 'entrants') {
        await exportEntrantsListOfficialPdf(snapshot);
        setSavedToast('PDF da Lista Geral de Inscritos gerado!');
      } else if (kind === 'results') {
        await exportResultsOfficialPdf(snapshot, dataloggers);
        setSavedToast('PDF da Classificação Oficial gerado!');
      } else {
        await exportPitstopEventPackage(snapshot);
        setSavedToast('Pacote Digital .pitstop exportado!');
      }
      window.setTimeout(() => setSavedToast(''), 2500);
    } finally {
      setExportingKind(null);
    }
  };

  // Auto-save contínuo: 1,5s após qualquer modificação + backup a cada 15s.
  // Não salva o estado inicial sem modificação e não entra em loop: o
  // fingerprint é do estado local editável, que o salvamento não altera.
  const [autoSaveState, setAutoSaveState] = useState<'idle' | 'dirty' | 'saving' | 'saved'>('idle');
  const editableFingerprint = useMemo(
    () =>
      JSON.stringify({
        eventName, eventDate, eventLocation, odometerFactor, speedMode,
        tulipas, officialTrack, officialAnchors,
        stageSections, stageTrack, stageAnchors, stageTulipas, teams, itinerarySequence,
      }),
    [
      eventName, eventDate, eventLocation, odometerFactor, speedMode,
      tulipas, officialTrack, officialAnchors,
      stageSections, stageTrack, stageAnchors, stageTulipas, teams, itinerarySequence,
    ]
  );
  const lastSavedFingerprintRef = useRef<string | null>(null);
  const autoSavingRef = useRef(false);
  const buildUpdatedEventRef = useRef(buildUpdatedEvent);
  buildUpdatedEventRef.current = buildUpdatedEvent;
  const onSaveEventRef = useRef(onSaveEvent);
  onSaveEventRef.current = onSaveEvent;
  const fingerprintRef = useRef(editableFingerprint);
  fingerprintRef.current = editableFingerprint;

  const runAutoSave = useCallback(async () => {
    const fingerprint = fingerprintRef.current;
    if (lastSavedFingerprintRef.current === null) {
      lastSavedFingerprintRef.current = fingerprint;
      return;
    }
    if (fingerprint === lastSavedFingerprintRef.current || autoSavingRef.current) return;
    autoSavingRef.current = true;
    setAutoSaveState('saving');
    try {
      await onSaveEventRef.current(buildUpdatedEventRef.current());
      lastSavedFingerprintRef.current = fingerprint;
      setAutoSaveState(fingerprintRef.current === fingerprint ? 'saved' : 'dirty');
    } catch {
      setAutoSaveState('dirty');
    } finally {
      autoSavingRef.current = false;
    }
  }, []);

  useEffect(() => {
    if (lastSavedFingerprintRef.current === null) {
      lastSavedFingerprintRef.current = editableFingerprint;
      return;
    }
    if (editableFingerprint === lastSavedFingerprintRef.current) return;
    setAutoSaveState('dirty');
    const timer = window.setTimeout(() => void runAutoSave(), 1500);
    return () => window.clearTimeout(timer);
  }, [editableFingerprint, runAutoSave]);

  useEffect(() => {
    const timer = window.setInterval(() => void runAutoSave(), 15000);
    return () => window.clearInterval(timer);
  }, [runAutoSave]);

  const handleSave = async () => {
    setSaving(true);
    setAutoSaveState('saving');
    try {
      const updated = buildUpdatedEvent();
      await onSaveEvent(updated);
      lastSavedFingerprintRef.current = fingerprintRef.current;
      setAutoSaveState('saved');
      setSavedToast('Evento, mapa, planilha, PCs e duplas salvos!');
      window.setTimeout(() => setSavedToast(''), 2500);
    } finally {
      setSaving(false);
    }
  };

  const idealAtCursor = useMemo(
    () =>
      isVelocidadeMode
        ? activeStageSection?.firstCarIdealTime || '--:--'
        : formatIdealSingleHourCentisMs(computeSurveyPcIdealTimeMs(tulipas, odoKm)),
    [isVelocidadeMode, activeStageSection, tulipas, odoKm]
  );

  const verifyTarget =
    !isVelocidadeMode && isVerifyingRoadbook ? tulipas[verifyIdx] ?? null : null;
  const verifyMetrics = useMemo(() => {
    if (!verifyTarget) {
      return { odoDiffM: 0, geoDistM: null as number | null, signedDeltaM: 0, inWindow: false };
    }
    const odoDiffM = Math.round((odoKm - verifyTarget.totalKm) * 1000);
    const hasCoords = Boolean(verifyTarget.lat && verifyTarget.lon);
    const geoDistM = hasCoords
      ? Math.round(
          haversineMeters(lastCoord.lat, lastCoord.lon, verifyTarget.lat, verifyTarget.lon)
        )
      : null;

    if (odoDiffM >= -50 && odoDiffM <= 20) {
      return { odoDiffM, geoDistM, signedDeltaM: odoDiffM, inWindow: true };
    }
    if (geoDistM !== null && geoDistM <= 50) {
      const signed =
        odoKm >= verifyTarget.totalKm ? Math.min(20, geoDistM) : -Math.min(50, geoDistM);
      return { odoDiffM, geoDistM, signedDeltaM: signed, inWindow: true };
    }
    return { odoDiffM, geoDistM, signedDeltaM: odoDiffM, inWindow: false };
  }, [lastCoord.lat, lastCoord.lon, odoKm, verifyTarget]);

  const confirmVerifyTulipa = (targetIndex: number, deltaMeters: number) => {
    const target = tulipas[targetIndex];
    if (!target) return;
    const nowIso = new Date().toISOString();
    setTulipas((prev) =>
      prev.map((item, i) =>
        i === targetIndex
          ? { ...item, verifiedDeltaM: deltaMeters, verifiedAtIso: nowIso }
          : item
      )
    );
    playToneBeep(1180, 0.14, 0.28, 'triangle');
    setSavedToast(
      `Tulipa #${target.tulipa} conferida (${deltaMeters > 0 ? `+${deltaMeters}` : deltaMeters}m)`
    );
    window.setTimeout(() => setSavedToast(''), 2000);
    verifyClosestGeoMRef.current = null;
    setVerifyIdx((curr) => Math.min(Math.max(0, tulipas.length - 1), curr + 1));
  };

  useEffect(() => {
    if (isVelocidadeMode || !isVerifyingRoadbook || !verifyAutoLap || !gpsRunning || !verifyTarget) return;
    if (
      verifyTarget.verifiedDeltaM !== undefined &&
      verifyTarget.verifiedDeltaM !== null
    ) {
      return;
    }

    // 1) Cruzou 0m pelo odômetro dentro da janela [0..+20m]
    if (verifyMetrics.odoDiffM >= 0 && verifyMetrics.odoDiffM <= 20) {
      confirmVerifyTulipa(verifyIdx, verifyMetrics.odoDiffM);
      return;
    }

    // 2) Cruzou ponto de máxima aproximação GNSS dentro de 18m
    if (verifyMetrics.geoDistM !== null && verifyMetrics.geoDistM <= 25) {
      const prev = verifyClosestGeoMRef.current;
      if (!prev || prev.idx !== verifyIdx) {
        verifyClosestGeoMRef.current = { idx: verifyIdx, minGeoM: verifyMetrics.geoDistM };
      } else if (verifyMetrics.geoDistM < prev.minGeoM) {
        prev.minGeoM = verifyMetrics.geoDistM;
      } else if (prev.minGeoM <= 15 && verifyMetrics.geoDistM >= prev.minGeoM + 3) {
        confirmVerifyTulipa(verifyIdx, verifyMetrics.signedDeltaM);
      }
    }
  }, [isVelocidadeMode, gpsRunning, isVerifyingRoadbook, verifyAutoLap, verifyIdx, verifyMetrics, verifyTarget]);

  useEffect(() => {
    if (!isVerifyingRoadbook) return;
    const rowEl = verifyRowRefs.current.get(verifyIdx);
    rowEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [isVerifyingRoadbook, verifyIdx]);

  const verifiedCount = useMemo(
    () =>
      tulipas.filter(
        (t) => t.verifiedDeltaM !== undefined && t.verifiedDeltaM !== null
      ).length,
    [tulipas]
  );

  const toggleVerificationMode = () => {
    if (isVelocidadeMode) return;
    if (isVerifyingRoadbook) {
      setIsVerifyingRoadbook(false);
      verifyClosestGeoMRef.current = null;
      return;
    }
    setActiveSubTab('levantamento');
    const firstPending = tulipas.findIndex(
      (t) => t.verifiedDeltaM === undefined || t.verifiedDeltaM === null
    );
    const startIdx = firstPending >= 0 ? firstPending : 0;
    setVerifyIdx(startIdx);
    verifyClosestGeoMRef.current = null;
    setIsVerifyingRoadbook(true);
    setGpsRunning(true);
  };

  return (
    <div className="flex flex-col h-full min-h-0 bg-[var(--bg-app)] text-[var(--text-primary)]">
      {/* Cabeçalho Organizador */}
      <div className="shrink-0 px-3 py-1.5 bg-[var(--bg-surface)] border-b border-[var(--border-color)]">
        <div className="mx-auto w-full max-w-7xl flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={onBack}
              className="min-h-[34px] px-2.5 rounded-xl bg-[var(--bg-elevated)] hover:opacity-90 border border-[var(--border-color)] text-xs font-bold text-[var(--text-primary)] flex items-center gap-1 whitespace-nowrap"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> Voltar
            </button>
            <div className="min-w-0 flex items-baseline gap-2">
              <div
                className={`text-[10px] font-black uppercase tracking-wider whitespace-nowrap ${
                  isVelocidadeMode ? 'text-rose-400' : 'text-amber-400'
                }`}
              >
                {isVelocidadeMode ? 'Velocidade' : 'Regularidade'}
              </div>
              <div className="text-xs font-bold text-[var(--text-primary)] truncate">
                {eventName}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {!isVelocidadeMode && (
              <button
                type="button"
                disabled={tulipas.length === 0}
                onClick={toggleVerificationMode}
                className={`min-h-[34px] px-3 rounded-xl text-xs font-extrabold flex items-center gap-1 whitespace-nowrap border transition ${
                  isVerifyingRoadbook
                    ? 'bg-amber-400 text-zinc-950 border-amber-300'
                    : 'bg-[var(--bg-elevated)] hover:border-emerald-400 text-emerald-300 border-emerald-500/40'
                } disabled:opacity-40`}
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                {isVerifyingRoadbook ? 'Sair Conferência' : 'Conferir Planilha'}
              </button>
            )}
            <span
              className={`text-[10px] font-black uppercase whitespace-nowrap ${
                autoSaveState === 'saved'
                  ? 'text-emerald-400'
                  : autoSaveState === 'idle'
                    ? 'text-[var(--text-secondary)]'
                    : 'text-amber-300'
              }`}
              title="Auto-save: salva 1,5s após cada alteração (backup a cada 15s)"
            >
              {autoSaveState === 'saving'
                ? 'Salvando...'
                : autoSaveState === 'dirty'
                  ? 'Alterações...'
                  : autoSaveState === 'saved'
                    ? '✓ Salvo auto'
                    : 'Auto-save ativo'}
            </span>
            <button
              type="button"
              disabled={saving}
              onClick={handleSave}
              className="min-h-[34px] px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-extrabold text-white flex items-center gap-1 whitespace-nowrap"
            >
              <Save className="w-3.5 h-3.5" /> Salvar
            </button>
            <button
              type="button"
              onClick={() => onTestInCockpit(buildUpdatedEvent())}
              className="min-h-[34px] px-3 rounded-xl bg-sky-600 hover:bg-sky-500 text-xs font-extrabold text-white flex items-center gap-1 whitespace-nowrap"
            >
              <Play className="w-3.5 h-3.5" /> Testar
            </button>
          </div>
        </div>
      </div>

      {/* Selo do tipo (só regularidade; na velocidade o topo fica limpo) */}
      {!isVelocidadeMode && (
      <div className="shrink-0 px-3 py-1.5 bg-[var(--bg-app)] border-b border-[var(--border-color)]">
        <div className="mx-auto w-full max-w-7xl flex flex-wrap items-center gap-2">
          <span
            className={`min-h-[32px] px-3 rounded-xl text-[11px] font-black uppercase tracking-wider border flex items-center gap-2 whitespace-nowrap ${
              isVelocidadeMode
                ? 'bg-[#DC2626] text-white border-red-400'
                : 'bg-amber-400 text-zinc-950 border-amber-300'
            }`}
            title="O tipo é definido na criação do evento e não muda no levantamento"
          >
            <span className={`w-2 h-2 rounded-full shrink-0 ${isVelocidadeMode ? 'bg-white' : 'bg-zinc-950'}`} />
            {getEventTypeFullLabel(creatorMode)} · tipo travado
          </span>
          {isVelocidadeMode && (
            <div className="flex flex-wrap items-center gap-1 text-[10px] font-black uppercase tracking-wide text-[var(--text-secondary)]">
              {['1 Blocos', '2 Traçado', '3 Controles', '4 Conferência', '5 Documentos'].map(
                (step, idx) => (
                  <span key={step} className="flex items-center gap-1">
                    {idx > 0 && <span aria-hidden="true">→</span>}
                    <span className="px-2 py-1 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-color)] whitespace-nowrap">
                      {step}
                    </span>
                  </span>
                )
              )}
            </div>
          )}
        </div>
      </div>
      )}

      {savedToast && (
        <div className="shrink-0 bg-emerald-600/20 border-b border-emerald-500/40 px-3 py-1.5 text-xs font-bold text-emerald-300">
          <div className="mx-auto w-full max-w-7xl flex items-center gap-1.5">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span className="truncate">{savedToast}</span>
          </div>
        </div>
      )}

      {/* Abas Levantamento | Duplas (só regularidade; velocidade: duplas no Fluxo da Prova) */}
      {!isVelocidadeMode && (
      <div className="shrink-0 bg-[var(--bg-card)] border-b border-[var(--border-color)]">
        <div className="mx-auto w-full max-w-7xl grid grid-cols-2">
          <button
            type="button"
            onClick={() => setActiveSubTab('levantamento')}
            className={`min-h-[42px] text-xs font-black uppercase tracking-wider border-b-2 whitespace-nowrap ${
              activeSubTab === 'levantamento'
                ? 'border-amber-400 text-amber-300'
                : 'border-transparent text-[var(--text-secondary)]'
            }`}
          >
            Mapa & Livro de Bordo ({activeTulipas.length} ·{' '}
            {isVelocidadeMode ? `${stageSections.length} Blocos` : `${pcs.length} PCs`})
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab('duplas')}
            className={`min-h-[42px] text-xs font-black uppercase tracking-wider border-b-2 flex items-center justify-center gap-1.5 whitespace-nowrap ${
              activeSubTab === 'duplas'
                ? 'border-amber-400 text-amber-300'
                : 'border-transparent text-[var(--text-secondary)]'
            }`}
          >
            <Users className="w-3.5 h-3.5" /> Duplas & Exportações ({teams.length})
          </button>
        </div>
      </div>
      )}

      {activeSubTab === 'levantamento' || isVelocidadeMode ? (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {/* Toggle Mobile: Mapa | Livro de Bordo */}
          <div className="md:hidden shrink-0 grid grid-cols-2 bg-[var(--bg-surface)] border-b border-[var(--border-color)]">
            <button
              type="button"
              onClick={() => setMobilePane('map')}
              className={`min-h-[40px] text-[11px] font-black uppercase flex items-center justify-center gap-1.5 border-b-2 ${
                mobilePane === 'map'
                  ? 'border-sky-400 text-sky-400 bg-sky-500/10'
                  : 'border-transparent text-[var(--text-secondary)]'
              }`}
            >
              <MapIcon className="w-3.5 h-3.5" /> Mapa Satélite
            </button>
            <button
              type="button"
              onClick={() => setMobilePane('roadbook')}
              className={`min-h-[40px] text-[11px] font-black uppercase flex items-center justify-center gap-1.5 border-b-2 ${
                mobilePane === 'roadbook'
                  ? 'border-amber-400 text-amber-300 bg-amber-400/10'
                  : 'border-transparent text-[var(--text-secondary)]'
              }`}
            >
              <BookOpen className="w-3.5 h-3.5" /> Livro de Bordo ({activeTulipas.length})
            </button>
          </div>

          {/* Banner Ativo de Conferência de Planilha (-50m a +20m + AutoLap) */}
          {!isVelocidadeMode && isVerifyingRoadbook && verifyTarget && (
            <div className="shrink-0 bg-emerald-950/85 border-b border-emerald-500/45 px-3 py-2 text-white">
              <div className="mx-auto w-full max-w-7xl flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        verifyClosestGeoMRef.current = null;
                        setVerifyIdx((i) => Math.max(0, i - 1));
                      }}
                      className="min-h-[34px] px-2 rounded-lg bg-black/40 border border-white/20 text-xs font-black"
                      title="Referência anterior"
                    >
                      ‹
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        verifyClosestGeoMRef.current = null;
                        setVerifyIdx((i) => Math.min(Math.max(0, tulipas.length - 1), i + 1));
                      }}
                      className="min-h-[34px] px-2 rounded-lg bg-black/40 border border-white/20 text-xs font-black"
                      title="Próxima referência"
                    >
                      ›
                    </button>
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="px-1.5 py-0.5 rounded bg-emerald-400 text-zinc-950 font-mono text-[10px] font-black uppercase">
                        Conferindo #{verifyTarget.tulipa}
                      </span>
                      <span className="font-mono text-xs font-black text-amber-300 tabular-nums">
                        KM {verifyTarget.totalKm.toFixed(3)}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded font-mono text-[10px] font-black tabular-nums ${
                          verifyMetrics.inWindow
                            ? 'bg-emerald-500 text-zinc-950 animate-pulse'
                            : 'bg-black/45 text-zinc-200 border border-white/15'
                        }`}
                      >
                        {verifyMetrics.signedDeltaM === 0
                          ? 'NO PONTO (0m)'
                          : verifyMetrics.signedDeltaM < 0
                            ? `${verifyMetrics.signedDeltaM}m (Faltam ${Math.abs(verifyMetrics.signedDeltaM)}m)`
                            : `+${verifyMetrics.signedDeltaM}m após`}
                      </span>
                    </div>
                    <div className="text-[11px] text-emerald-100/85 truncate">
                      {verifyTarget.notes || 'Sem observação'} · Conferidas: {verifiedCount}/{tulipas.length}
                      {verifyMetrics.geoDistM !== null ? ` · Dist GPS ${verifyMetrics.geoDistM}m` : ''}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      processorRef.current.setOdometerKm(verifyTarget.totalKm);
                      setOdoKm(verifyTarget.totalKm);
                      setSavedToast(`Odômetro sincronizado na #${verifyTarget.tulipa} (${verifyTarget.totalKm.toFixed(3)} km)`);
                      window.setTimeout(() => setSavedToast(''), 2000);
                    }}
                    className="min-h-[36px] px-2.5 rounded-xl bg-black/45 border border-white/20 text-[11px] font-bold text-white"
                    title="Ajustar odômetro do carro exatamente ao KM desta referência"
                  >
                    Sinc. Odo
                  </button>

                  <button
                    type="button"
                    onClick={() => setVerifyAutoLap((v) => !v)}
                    className={`min-h-[36px] px-2.5 rounded-xl text-[11px] font-black uppercase border ${
                      verifyAutoLap
                        ? 'bg-amber-400 text-zinc-950 border-amber-300'
                        : 'bg-black/45 text-zinc-200 border-white/20'
                    }`}
                  >
                    AutoLap: {verifyAutoLap ? 'ON' : 'OFF'}
                  </button>

                  <button
                    type="button"
                    onClick={() => confirmVerifyTulipa(verifyIdx, verifyMetrics.signedDeltaM)}
                    className={`min-h-[36px] px-3.5 rounded-xl text-xs font-black uppercase shadow-md ${
                      verifyMetrics.inWindow
                        ? 'bg-emerald-400 text-zinc-950 ring-2 ring-white'
                        : 'bg-emerald-600 hover:bg-emerald-500 text-white'
                    }`}
                  >
                    Conferir ({verifyMetrics.signedDeltaM > 0 ? `+${verifyMetrics.signedDeltaM}` : verifyMetrics.signedDeltaM}m)
                  </button>

                  {verifiedCount > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        setTulipas((prev) =>
                          prev.map((item) => ({
                            ...item,
                            verifiedDeltaM: null,
                            verifiedAtIso: undefined,
                          }))
                        )
                      }
                      className="min-h-[36px] px-2.5 rounded-xl bg-rose-500/20 border border-rose-400/40 text-[11px] font-bold text-rose-200"
                    >
                      Limpar
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Split-Screen Principal (Mapa à Esquerda | Livro de Bordo Vivo à Direita) */}
          <div className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-[1.15fr_0.85fr] overflow-hidden">
            {/* PAINEL ESQUERDO: Mapa Satélite Interativo */}
            <div
              className={`relative min-h-0 flex-col overflow-hidden border-r border-[var(--border-color)] ${
                mobilePane === 'map' ? 'flex' : 'hidden md:flex'
              }`}
            >
              <div ref={mapContainerRef} className="absolute inset-0 z-0 bg-[var(--bg-app)]" />

              {pendingPlacementLabel && (
                <div className="absolute left-1/2 top-3 z-40 flex -translate-x-1/2 items-center gap-2 rounded-2xl border border-amber-300/60 bg-amber-400 px-3 py-2 shadow-2xl">
                  <MapPin className="h-4 w-4 shrink-0 text-zinc-950" />
                  <span className="whitespace-nowrap text-xs font-black uppercase text-zinc-950">
                    Toque no mapa: {pendingPlacementLabel}
                  </span>
                  <button
                    type="button"
                    onClick={cancelPendingPlacement}
                    className="rounded-lg bg-zinc-950/85 px-2 py-1 text-[10px] font-black uppercase text-white"
                  >
                    Cancelar
                  </button>
                </div>
              )}

              {/* HUD Superior do Mapa */}
              <div className="relative z-10 p-2 pointer-events-none space-y-1.5">
                <div className="pointer-events-auto rounded-2xl bg-[var(--bg-surface)]/92 backdrop-blur-md border border-[var(--border-color)] px-3 py-2 shadow-xl flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-3">
                    <div>
                      <div className="text-[9px] font-bold uppercase text-[var(--text-secondary)]">
                        KM WGS-84 ({hzMode === 'external_10hz' ? '10Hz' : '1Hz'})
                      </div>
                      <div className="text-lg font-mono tabular-nums font-black text-[var(--text-primary)] leading-none">
                        {odoKm.toFixed(3)}{' '}
                        <span className="text-[11px] text-[var(--text-secondary)]">km</span>
                      </div>
                    </div>
                    <div className="h-6 w-px bg-[var(--border-color)]" />
                    <div>
                      <div className="text-[9px] font-bold uppercase text-[var(--text-secondary)]">
                        Vel.
                      </div>
                      <div className="text-base font-mono tabular-nums font-black text-amber-300 leading-none">
                        {Math.round(speedKmh)}{' '}
                        <span className="text-[10px] text-[var(--text-secondary)]">km/h</span>
                      </div>
                    </div>
                    <div className="hidden sm:block h-6 w-px bg-[var(--border-color)]" />
                    <div className="hidden sm:block">
                      <div className="text-[9px] font-bold uppercase text-[var(--text-secondary)]">
                        {isVelocidadeMode ? 'Bloco Ativo' : 'Ideal'}
                      </div>
                      <div className="text-xs font-mono tabular-nums font-bold text-emerald-300 leading-none truncate max-w-[110px]">
                        {isVelocidadeMode ? activeStageSection?.name || 'Etapa' : idealAtCursor}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1">
                    <button
                      type="button"
                      onClick={handleGlobalUndo}
                      disabled={!canUndo}
                      className="min-h-[36px] px-2.5 rounded-xl bg-rose-600/90 hover:bg-rose-500 border border-rose-400/60 text-[11px] font-black uppercase text-white flex items-center gap-1 disabled:opacity-40"
                      title="Desfazer a última ação (controle, tulipa, ponto de rota, edição) — Ctrl+Z"
                      aria-label="Desfazer a última ação"
                    >
                      <Undo2 className="w-3.5 h-3.5" /> Desfazer
                    </button>
                    <button
                      type="button"
                      onClick={() => setGpsRunning((r) => !r)}
                      className={`min-h-[36px] px-2.5 rounded-xl text-[11px] font-black uppercase flex items-center gap-1 ${
                        gpsRunning ? 'bg-amber-400 text-zinc-950' : 'bg-emerald-600 text-white'
                      }`}
                    >
                      {gpsRunning ? (
                        <Pause className="w-3.5 h-3.5" />
                      ) : (
                        <Play className="w-3.5 h-3.5" />
                      )}
                      {gpsRunning ? 'Pausar' : 'GPS'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        processorRef.current.resetAll(0);
                        setOdoKm(0);
                      }}
                      className="min-h-[36px] px-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-color)] text-[var(--text-primary)]"
                      title="Zerar odômetro do GPS"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setMapStyle((s) => (s === 'satellite' ? 'streets' : 'satellite'))
                      }
                      className="min-h-[36px] px-2.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-color)] text-[11px] font-bold text-[var(--text-primary)] flex items-center gap-1"
                    >
                      <Layers className="w-3.5 h-3.5 text-sky-400" />
                      <span className="hidden sm:inline">
                        {mapStyle === 'satellite' ? 'Satélite' : 'Ruas'}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => mapRef.current?.zoomIn()}
                      className="min-h-[36px] px-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-color)] text-[var(--text-primary)]"
                      title="Aproximar mapa"
                    >
                      <ZoomIn className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => mapRef.current?.zoomOut()}
                      className="min-h-[36px] px-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-color)] text-[var(--text-primary)]"
                      title="Afastar mapa"
                    >
                      <ZoomOut className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAutoFollow(true);
                        mapRef.current?.setView([lastCoord.lat, lastCoord.lon], 17, {
                          animate: true,
                        });
                      }}
                      className={`min-h-[36px] px-2 rounded-xl text-[11px] font-bold border ${
                        autoFollow
                          ? 'bg-sky-600 border-sky-500 text-white'
                          : 'bg-[var(--bg-elevated)] border-[var(--border-color)] text-[var(--text-secondary)]'
                      }`}
                      title="Centralizar no carro"
                    >
                      <Crosshair className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Seletor de 2 Etapas no Topo do Mapa + Importar GPX/KML/KMZ + Fator de Calibração */}
                <div className="pointer-events-auto rounded-2xl bg-[var(--bg-surface)]/92 backdrop-blur-md border border-[var(--border-color)] p-1.5 shadow-xl space-y-1.5">
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setGpsRunning(false);
                        setRoutePointMenu(null);
                        setTappedCoord(null);
                        setSurveyStageMode('trace_route');
                      }}
                      className={`min-h-[36px] px-2.5 rounded-xl text-[11px] font-black uppercase tracking-wide flex items-center justify-center gap-1.5 border transition ${
                        surveyStageMode === 'trace_route'
                          ? 'bg-sky-500 text-zinc-950 border-sky-300 shadow-sm'
                          : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] border-[var(--border-color)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <Pencil className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">
                        1. Traçar Rota ({isVelocidadeMode ? activeStageSection?.blockKind || 'DESL' : 'Linha Azul'})
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setGpsRunning(false);
                        setRoutePointMenu(null);
                        setSurveyStageMode('place_refs');
                        setTapMapToPlace(true);
                      }}
                      className={`min-h-[36px] px-2.5 rounded-xl text-[11px] font-black uppercase tracking-wide flex items-center justify-center gap-1.5 border transition ${
                        surveyStageMode === 'place_refs'
                          ? 'bg-amber-400 text-zinc-950 border-amber-300 shadow-sm'
                          : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] border-[var(--border-color)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <MapPin className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">
                        2. Colocar Tulipas{isVelocidadeMode ? ' & FIA' : ' & PCs'}
                      </span>
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-1.5 px-1">
                    {surveyStageMode === 'trace_route' ? (
                      <div className="flex flex-wrap items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setTraceSnapMode('road')}
                          className={`min-h-[30px] px-2 rounded-lg text-[10px] font-extrabold uppercase border flex items-center gap-1 ${
                            traceSnapMode === 'road'
                              ? 'bg-sky-500/20 border-sky-400 text-sky-300'
                              : 'bg-[var(--bg-elevated)] border-[var(--border-color)] text-[var(--text-secondary)]'
                          }`}
                        >
                          <Route className="w-3 h-3" /> Pela Estrada
                        </button>
                        <button
                          type="button"
                          onClick={() => setTraceSnapMode('direct')}
                          className={`min-h-[30px] px-2 rounded-lg text-[10px] font-extrabold uppercase border ${
                            traceSnapMode === 'direct'
                              ? 'bg-amber-500/20 border-amber-400 text-amber-300'
                              : 'bg-[var(--bg-elevated)] border-[var(--border-color)] text-[var(--text-secondary)]'
                          }`}
                        >
                          Off-Road Direto
                        </button>
                        <button
                          type="button"
                          disabled={!canUndo}
                          onClick={handleGlobalUndo}
                          className="min-h-[30px] px-2 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-color)] text-[10px] font-black text-[var(--text-primary)] flex items-center gap-1 disabled:opacity-40"
                          title="Desfazer a última ação (ponto de rota, controle, tulipa) — Ctrl+Z"
                        >
                          <Undo2 className="w-3 h-3 text-rose-400" /> Desfazer
                        </button>
                      </div>
                    ) : (
                      <div className="text-[10px] font-semibold text-[var(--text-secondary)] flex items-center gap-2 min-w-0">
                        <span className="truncate">
                          Toque na rota para inserir {isVelocidadeMode ? 'Tulipa/Controle FIA' : 'Tulipa/PC'} · arraste a linha para mudar de estrada.
                        </span>
                        {tappedRouteAnchor && (
                          <span className="shrink-0 font-mono font-black text-amber-300 tabular-nums">
                            KM {tappedRouteAnchor.km.toFixed(3)}
                          </span>
                        )}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-1.5 ml-auto">
                      <span className="font-mono text-[10px] font-bold text-sky-300 tabular-nums">
                        {activeTrack.length} pts · {(activeTrack[activeTrack.length - 1]?.km ?? odoKm).toFixed(3)} km
                      </span>

                      <label
                        className="flex items-center gap-1 px-1.5 py-0.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-color)] text-[10px] font-bold text-[var(--text-secondary)]"
                        title="Fator de Calibração do Odômetro (1.0000 = padrão)"
                      >
                        <span>Fator</span>
                        <input
                          type="number"
                          step="0.0005"
                          min="0.8"
                          max="1.25"
                          value={odometerFactor}
                          onChange={(e) => handleChangeOdometerFactor(e.target.value)}
                          className="w-16 bg-transparent font-mono font-black text-[10px] text-amber-300 tabular-nums outline-none"
                        />
                      </label>

                      <input
                        ref={geoFileInputRef}
                        type="file"
                        accept=".gpx,.kml,.kmz,.geojson"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) {
                            void handleImportGeoTrackFile(file);
                          }
                          e.target.value = '';
                        }}
                      />
                      <button
                        type="button"
                        disabled={importingGeoTrack}
                        onClick={() => geoFileInputRef.current?.click()}
                        className="min-h-[30px] px-2 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/45 text-[10px] font-black text-emerald-300 flex items-center gap-1 whitespace-nowrap disabled:opacity-50"
                        title="Importar trilha GPX, KML ou KMZ com recalibração pelo fator"
                      >
                        {importingGeoTrack ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Upload className="w-3 h-3" />
                        )}
                        <span>Importar GPX/KML</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              {/* Legenda de Cores Contíguas no Mapa (Modo Velocidade CBA/FIA) */}
              {isVelocidadeMode && (
                <div className="absolute bottom-3 left-3 z-10 pointer-events-none rounded-xl bg-[var(--bg-surface)]/92 backdrop-blur-md border border-[var(--border-color)] px-2.5 py-1.5 shadow-lg flex flex-wrap items-center gap-2.5 text-[10px] font-black uppercase">
                  <span className="flex items-center gap-1 text-rose-300">
                    <span className="w-2.5 h-2.5 rounded-full bg-[#DC2626]" /> SS / PE
                  </span>
                  <span className="flex items-center gap-1 text-blue-300">
                    <span className="w-2.5 h-2.5 rounded-full bg-[#2563EB]" /> DESL
                  </span>
                  <span className="flex items-center gap-1 text-yellow-300">
                    <span className="w-2.5 h-2.5 rounded-full bg-[#EAB308]" /> REAGR / APOIO
                  </span>
                  <span className="flex items-center gap-1 text-orange-300">
                    <span className="w-2.5 h-2.5 rounded-full bg-[#F97316]" /> ZVC
                  </span>
                </div>
              )}

              {/* Menu Compacto Flutuante no Ponto Selecionado (Modo 2: Colocar Tulipas & PCs / FIA) */}
              {routePointMenu && surveyStageMode === 'place_refs' && !gpsRunning && (
                (() => {
                  const mapW = mapContainerRef.current?.clientWidth ?? 360;
                  const mapH = mapContainerRef.current?.clientHeight ?? 480;
                  const menuW = 248;
                  const estMenuH =
                    (routePointMenu.passages.length > 1 ? 76 : 0) +
                    (routePointMenu.anchorIdx !== null ? 185 : 145);
                  const leftPx = Math.max(10, Math.min(mapW - menuW - 10, Math.round(routePointMenu.x - menuW / 2)));
                  const preferAbove = routePointMenu.y > mapH * 0.56;
                  const topPx = preferAbove
                    ? Math.max(120, Math.round(routePointMenu.y - estMenuH - 14))
                    : Math.max(120, Math.min(mapH - estMenuH - 10, Math.round(routePointMenu.y + 14)));
                  const selectedPass =
                    routePointMenu.passages[routePointMenu.selectedPassIdx] ??
                    routePointMenu.passages[0] ??
                    null;

                  return (
                    <div
                      style={{ left: `${leftPx}px`, top: `${topPx}px`, width: `${menuW}px` }}
                      className="absolute z-30 rounded-2xl bg-[var(--bg-surface)]/96 backdrop-blur-md border border-[var(--border-strong)] shadow-2xl p-2.5 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-color)] pb-1.5">
                        <span className="font-mono text-[11px] font-black text-amber-300 truncate">
                          {selectedPass
                            ? `KM ${selectedPass.km.toFixed(3)}`
                            : `${routePointMenu.lat.toFixed(5)}, ${routePointMenu.lon.toFixed(5)}`}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setRoutePointMenu(null);
                            setTappedCoord(null);
                          }}
                          className="p-0.5 rounded text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      {routePointMenu.passages.length > 1 && (
                        <div className="space-y-1">
                          <div className="text-[9px] font-black uppercase text-[var(--text-secondary)]">
                            Laço detectado · Escolha a passagem:
                          </div>
                          <div className="grid grid-cols-2 gap-1">
                            {routePointMenu.passages.map((pass, pIdx) => {
                              const activePass = routePointMenu.selectedPassIdx === pIdx;
                              return (
                                <button
                                  key={`${pass.segIdx}-${pass.passNumber}`}
                                  type="button"
                                  onClick={() => {
                                    setTappedCoord({ lat: pass.projLat, lon: pass.projLon });
                                    setTappedRouteAnchor(pass);
                                    setRoutePointMenu((curr) =>
                                      curr ? { ...curr, selectedPassIdx: pIdx } : null
                                    );
                                  }}
                                  className={`px-2 py-1 rounded-lg text-[10px] font-black border text-left truncate ${
                                    activePass
                                      ? 'bg-amber-400 text-zinc-950 border-amber-300'
                                      : 'bg-[var(--bg-elevated)] text-[var(--text-primary)] border-[var(--border-color)]'
                                  }`}
                                >
                                  {pass.passNumber}ª Pass · {pass.km.toFixed(2)}km
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      <div className="flex flex-col gap-1.5">
                        {isVelocidadeMode && guidedStep && !guidedStep.finished && routePointMenu.anchorIdx !== null && (
                          <button
                            type="button"
                            disabled={guidedBusy}
                            onClick={() => {
                              const coord = { lat: routePointMenu.lat, lon: routePointMenu.lon };
                              setRoutePointMenu(null);
                              setTappedCoord(null);
                              if (!placeGuidedPointAtExistingAnchor(coord)) {
                                void placeGuidedPoint(guidedStep, coord);
                              }
                            }}
                            className="w-full min-h-[40px] px-2.5 rounded-xl bg-[#DC2626] hover:bg-red-500 text-white text-xs font-black flex items-center gap-1.5 shadow-sm disabled:opacity-50"
                          >
                            <Flag className="w-4 h-4 shrink-0" />
                            <span>{guidedStep.kind === 'flying_finish' ? `🏁 Chegada da SS${guidedStep.ssNumber} aqui` : guidedStep.kind === 'ss_start' ? `🏁 Largada da SS${guidedStep.ssNumber} aqui` : '🏁 Parque de Apoio aqui'}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            const chosen = selectedPass;
                            const targetCoord = chosen
                              ? { lat: chosen.projLat, lon: chosen.projLon }
                              : { lat: routePointMenu.lat, lon: routePointMenu.lon };
                            setTappedCoord(targetCoord);
                            setTappedRouteAnchor(chosen);
                            setRoutePointMenu(null);
                            setEditingTulipaIdx(null);
                            setShowComposerModal(true);
                          }}
                          className="w-full min-h-[36px] px-2.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-zinc-950 text-xs font-black flex items-center gap-1.5 shadow-sm"
                        >
                          <MapPin className="w-3.5 h-3.5 shrink-0" />
                          <span>Colocar Tulipa Aqui</span>
                        </button>

                        {isVelocidadeMode ? (
                          <div className="grid grid-cols-2 gap-1">
                            {(
                              [
                                { kind: 'ch', help: 'CH = Controle Horário: apresentar o cartão na hora ideal; atraso/adianto penaliza.', label: '+ CH', icon: 'fia_ch', cls: 'bg-sky-600/25 border-sky-400/50 text-sky-200' },
                                { kind: 'ss_start', help: 'Largada SS: início da especial cronometrada.', label: '+ Largada SS', icon: 'fia_ss_start', cls: 'bg-red-600/25 border-red-400/50 text-rose-200' },
                                { kind: 'flying_finish', help: 'Chegada Lançada: fim da cronometragem, sem parar; depois vem o STOP.', label: '+ Cheg. Lanç.', icon: 'fia_flying_finish', cls: 'bg-yellow-500/25 border-yellow-400/50 text-yellow-200' },
                                { kind: 'stop', help: 'STOP: parada após a chegada para entregar o tempo/cartão.', label: '+ STOP', icon: 'fia_stop', cls: 'bg-rose-600/25 border-rose-400/50 text-rose-200' },
                                { kind: 'ambulance', help: 'Ambulância: ponto de resgate após a largada.', label: '+ Ambulância', icon: 'fia_ambulance', cls: 'bg-blue-600/25 border-blue-400/50 text-blue-200' },
                                { kind: 'chicane', help: 'Chicane: redutor de velocidade antes do STOP/controle.', label: '+ Chicane', icon: 'fia_chicane', cls: 'bg-yellow-500/25 border-yellow-400/50 text-yellow-200' },
                                { kind: 'parc_ferme', help: 'Parque Fechado: carros guardados sem assistência.', label: '+ Pq. Fechado', icon: 'fia_parc_ferme', cls: 'bg-zinc-700/40 border-zinc-500/60 text-zinc-100' },
                              ] as Array<{ kind: StageControlKind; label: string; icon: TulipaIconKind; cls: string; help: string }>
                            ).map((ctrl) => (
                              <button
                                key={ctrl.kind}
                                type="button"
                                onClick={() => {
                                  const chosen = selectedPass;
                                  const targetCoord = chosen
                                    ? { lat: chosen.projLat, lon: chosen.projLon }
                                    : { lat: routePointMenu.lat, lon: routePointMenu.lon };
                                  const chLabel = ctrl.kind === 'ch' ? activeStageSection?.chCode || 'CH' : undefined;
                                  const badge = getStageControlBadgeLabel(ctrl.kind, chLabel) || ctrl.label;
                                  setRoutePointMenu(null);
                                  insertQuickTulipa(ctrl.icon, undefined, undefined, {
                                    notes: badge,
                                    stageControlKind: ctrl.kind,
                                    chLabel,
                                    resetsOdometer: ctrl.kind === 'ss_start',
                                    anchorOverride: chosen,
                                    coordOverride: targetCoord,
                                  });
                                }}
                                title={ctrl.help}
                                aria-label={ctrl.help}
                                className={`min-h-[32px] px-2 rounded-xl border text-[10px] font-black uppercase flex items-center justify-center ${ctrl.cls}`}
                              >
                                {ctrl.label}
                              </button>
                            ))}
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              const chosen = selectedPass;
                              const targetCoord = chosen
                                ? { lat: chosen.projLat, lon: chosen.projLon }
                                : { lat: routePointMenu.lat, lon: routePointMenu.lon };
                              const number = pcs.length + 1;
                              setRoutePointMenu(null);
                              insertQuickTulipa('straight', undefined, undefined, {
                                type: tType === 'N' ? 'V' : tType,
                                notes: `PC Secreto ${number}`,
                                isPc: true,
                                isHiddenSecretPc: true,
                                pcStageName: availableStages[0] || DEFAULT_STAGE_FALLBACK,
                                pcRadiusM: 15,
                                pcLineAngleDeg: 0,
                                anchorOverride: chosen,
                                coordOverride: targetCoord,
                              });
                            }}
                            className="w-full min-h-[36px] px-2.5 rounded-xl bg-[#DC2626] hover:bg-red-500 text-white text-xs font-black flex items-center gap-1.5 shadow-sm"
                          >
                            <Flag className="w-3.5 h-3.5 shrink-0" />
                            <span>Colocar PC Secreto Aqui</span>
                          </button>
                        )}

                        {routePointMenu.anchorIdx !== null && getBaseAnchorsForEdit().length > 1 && (
                          <button
                            type="button"
                            onClick={() => {
                              const aIdx = routePointMenu.anchorIdx;
                              const baseAnchors = getBaseAnchorsForEdit();
                              if (aIdx !== null && baseAnchors[aIdx]) {
                                const nextAnchors = baseAnchors.filter((_, ai) => ai !== aIdx);
                                rerouteFromAnchors(nextAnchors, {
                                  pushUndo: true,
                                  toastMsg: 'Âncora removida · Rota recalculada!',
                                });
                              }
                              setRoutePointMenu(null);
                              setTappedCoord(null);
                            }}
                            className="w-full min-h-[34px] px-2.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-rose-300 text-xs font-black flex items-center gap-1.5"
                          >
                            <Trash2 className="w-3.5 h-3.5 shrink-0" />
                            <span>Remover Âncora (Excluir ponto)</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })()
              )}
            </div>

            {/* PAINEL DIREITO: Livro de Bordo Vivo em Tempo Real */}
            <div
              className={`min-h-0 flex-col bg-[var(--bg-app)] overflow-hidden relative ${
                mobilePane === 'roadbook' ? 'flex' : 'hidden md:flex'
              }`}
            >
              <div className="relative z-20 shrink-0 px-2.5 py-1.5 bg-[var(--bg-surface)] border-b border-[var(--border-color)] flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-black uppercase tracking-wider text-amber-300">
                  <BookOpen className="w-4 h-4" />
                  <span>
                    {isVelocidadeMode ? 'Livro de Bordo' : 'Livro de Bordo & PCs'}
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  {!isVelocidadeMode ? (
                    <>
                      {(
                        [
                          { id: 'all', label: `Todas (${tulipas.length})` },
                          { id: 'pcs', label: `Só PCs (${pcs.length})` },
                        ] as const
                      ).map((tab) => (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => setRoadbookFilter(tab.id)}
                          className={`px-2 py-1 rounded-lg text-[10px] font-black uppercase border ${
                            roadbookFilter === tab.id
                              ? 'bg-amber-400 text-zinc-950 border-amber-300'
                              : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] border-[var(--border-color)]'
                          }`}
                        >
                          {tab.label}
                        </button>
                      ))}

                      <button
                        type="button"
                        onClick={() => setShowAutoPcPopover((v) => !v)}
                        className={`px-2 py-1 rounded-lg text-[10px] font-black uppercase border flex items-center gap-1 transition ${
                          showAutoPcPopover
                            ? 'bg-red-600 text-white border-red-400'
                            : 'bg-red-600/15 text-rose-300 border-red-500/45 hover:bg-red-600/25'
                        }`}
                        title="Gerar PCs Secretos automaticamente ao longo da rota"
                      >
                        <Zap className="w-3 h-3" />
                        <span>PCs Auto</span>
                      </button>
                    </>
                  ) : (
                    <span className="px-2 py-1 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-color)] font-mono text-[10px] font-black text-[var(--text-secondary)]">
                      {stageTulipas.length} Refs · {stageSections.length} Blocos
                    </span>
                  )}

                  <button
                    type="button"
                    disabled={generatingAutoRefs}
                    onClick={() => {
                      void handleGenerateAutoReferences();
                    }}
                    className="px-2 py-1 rounded-lg text-[10px] font-black uppercase border bg-amber-400/15 text-amber-300 border-amber-400/45 hover:bg-amber-400/25 flex items-center gap-1 transition disabled:opacity-50"
                    title="Detectar cruzamentos reais na linha traçada e gerar planilha"
                  >
                    {generatingAutoRefs && <Loader2 className="w-3 h-3 animate-spin" />}
                    <span>{generatingAutoRefs ? 'Gerando...' : '🪄 Criar Referências'}</span>
                  </button>
                </div>

                {/* Popover rápido ⚡ PCs Auto (Regularidade) */}
                {!isVelocidadeMode && showAutoPcPopover && (
                  <div className="absolute right-2 top-full mt-1.5 z-40 w-[300px] sm:w-[330px] rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-3.5 shadow-2xl space-y-3">
                    <div className="flex items-center justify-between gap-2 border-b border-[var(--border-color)] pb-2">
                      <div className="flex items-center gap-1.5 text-xs font-black uppercase text-rose-300">
                        <Zap className="w-4 h-4 text-red-400" />
                        <span>Gerar PCs Secretos na Rota</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setShowAutoPcPopover(false)}
                        className="p-1 rounded-lg text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-[10px] font-bold uppercase text-[var(--text-secondary)] block">
                        Intervalo em KM
                      </label>
                      <div className="flex items-center gap-2">
                        <input
                          type="number"
                          step="0.1"
                          min="0.2"
                          value={autoPcIntervalKm}
                          onChange={(e) => setAutoPcIntervalKm(e.target.value)}
                          className="w-24 min-h-[38px] px-2.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-strong)] font-mono text-sm font-black text-[var(--text-primary)]"
                        />
                        <div className="flex flex-wrap gap-1">
                          {['1', '1.5', '2', '3', '5'].map((preset) => (
                            <button
                              key={preset}
                              type="button"
                              onClick={() => setAutoPcIntervalKm(preset)}
                              className={`px-2 py-1 rounded-lg font-mono text-[10px] font-black border ${
                                Number(autoPcIntervalKm) === Number(preset)
                                  ? 'bg-amber-400 text-zinc-950 border-amber-300'
                                  : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] border-[var(--border-color)]'
                              }`}
                            >
                              {preset} km
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>

                    <label className="flex items-center justify-between gap-2 rounded-xl bg-[var(--bg-card)] border border-[var(--border-color)] p-2 text-[11px] font-bold text-[var(--text-primary)] cursor-pointer">
                      <span>Somente trechos de Média (V)</span>
                      <input
                        type="checkbox"
                        checked={autoPcOnlyV}
                        onChange={(e) => setAutoPcOnlyV(e.target.checked)}
                        className="w-4 h-4 accent-amber-400 shrink-0"
                      />
                    </label>

                    <label className="flex items-center justify-between gap-2 rounded-xl bg-[var(--bg-card)] border border-[var(--border-color)] p-2 text-[11px] font-bold text-[var(--text-primary)] cursor-pointer">
                      <span>Substituir PCs automáticos anteriores</span>
                      <input
                        type="checkbox"
                        checked={autoPcReplacePrev}
                        onChange={(e) => setAutoPcReplacePrev(e.target.checked)}
                        className="w-4 h-4 accent-red-500 shrink-0"
                      />
                    </label>

                    <button
                      type="button"
                      onClick={handleGenerateAutoPcs}
                      className="w-full min-h-[42px] rounded-xl bg-[#E10600] hover:bg-[#FF1A14] text-xs font-black uppercase tracking-wider text-white flex items-center justify-center gap-1.5 shadow"
                    >
                      <Zap className="w-3.5 h-3.5" />
                      <span>Gerar PCs na Rota</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Rolagem única do painel: blocos + lista sempre alcançáveis,
                  sem a lista ser espremida pelos blocos fixos acima dela. */}
              <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain" data-roadbook-scroll>
              {isVelocidadeMode && guidedStep && (
                <div className="shrink-0 mx-2 mt-2 rounded-xl border border-amber-400/50 bg-amber-400/10 p-2">
                  {overdueIssue && (
                    <div className="mb-2 rounded-lg border border-rose-500/50 bg-rose-950/50 p-2">
                      <div className="text-[10px] font-black uppercase text-rose-300">
                        ⚠️ Ajuste antes de continuar (na ordem)
                      </div>
                      <div className="text-[12px] font-bold text-rose-100 mt-0.5">{overdueIssue.message}</div>
                      <button
                        type="button"
                        onClick={() => handleValidationIssueClick(overdueIssue)}
                        className="mt-1.5 min-h-[32px] px-3 rounded-xl bg-[#DC2626] hover:bg-red-500 text-[11px] font-black uppercase text-white"
                        title="Centraliza o mapa no local e arma a colocação do controle que falta"
                      >
                        📍 {overdueIssue.fixLabel || 'Ir para o ajuste'}
                      </button>
                    </div>
                  )}
                  <div className="text-[13px] font-black text-[var(--text-primary)]" title={guidedStep.hint}>
                    🏁 {overdueIssue ? `Depois: ${guidedStep.title}` : guidedStep.title}
                  </div>
                  {guidedStep.kind === 'ss_start' && (
                    <input
                      value={guidedSsName}
                      onChange={(e) => { setGuidedSsName(e.target.value); guidedSsNameRef.current = e.target.value; }}
                      placeholder={`Nome da especial SS${guidedStep.ssNumber} (ex.: SS Paludo)`}
                      className="mt-2 w-full min-h-[32px] px-2.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-sm font-bold text-[var(--text-primary)]"
                    />
                  )}
                  {!guidedStep.finished && (
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        disabled={guidedBusy}
                        onClick={armGuidedStep}
                        className="min-h-[32px] px-3 rounded-xl bg-amber-400 hover:bg-amber-300 text-[11px] font-black uppercase text-zinc-950 disabled:opacity-50"
                        title="Depois toque no mapa exatamente onde fica o ponto"
                      >
                        {guidedBusy ? 'Traçando rota…' : '📍 Colocar ponto no mapa'}
                      </button>
                      {guidedStep.canReturnToPark && (
                        <button
                          type="button"
                          disabled={guidedBusy}
                          onClick={handleParkStop}
                          className="min-h-[32px] px-3 rounded-xl bg-sky-600 hover:bg-sky-500 text-[11px] font-black uppercase text-white disabled:opacity-50"
                          title="Deslocamento até o Parque de Apoio entre voltas, sem fechar o roteiro"
                        >
                          🅿️ Parque de Apoio (volta)
                        </button>
                      )}
                      {guidedStep.kind === 'ss_start' && previousStages.map((sec) => (
                        <button
                          key={sec.id}
                          type="button"
                          disabled={guidedBusy}
                          onClick={() => void handleRepeatStage(sec.id)}
                          className="min-h-[32px] px-3 rounded-xl bg-violet-600 hover:bg-violet-500 text-[11px] font-black uppercase text-white disabled:opacity-50"
                          title={`Nova passagem pela mesma pista ${sec.name} (mesma largada e chegada)`}
                        >
                          🔁 Repetir {sec.name}
                        </button>
                      ))}
                      {guidedStep.canReturnToPark && (
                        <button
                          type="button"
                          disabled={guidedBusy}
                          onClick={handleReturnToPark}
                          className="min-h-[32px] px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-[11px] font-black uppercase text-white disabled:opacity-50"
                          title="Cria o deslocamento de volta até o Parque de Apoio e fecha o roteiro"
                        >
                          🏁 Voltar ao Parque de Apoio
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}

              {isVelocidadeMode && stageTulipas.length > 0 && (
                <div className="shrink-0 mx-2 mt-1.5">
                  <button
                    type="button"
                    onClick={() => void handleGuidedItineraryPdf()}
                    className="w-full min-h-[32px] px-3 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[11px] font-black uppercase text-[var(--text-primary)]"
                    title="Folha de itinerário pros competidores: km de especial/deslocamento/total, tempos e médias por bloco"
                  >
                    📄 Folha de Itinerário (PDF)
                  </button>
                </div>
              )}

              {isVelocidadeMode && (
                <div className="shrink-0 mx-2 mt-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-2">
                  <div className="text-[11px] font-black uppercase tracking-wider text-sky-300" title="Adicione especiais e paradas na ordem da prova — ex.: SS1, SS2, Apoio, SS1, SS2. Deslocamentos calculados automaticamente.">
                    🗓️ Itinerário (ordem das voltas)
                  </div>
                  {itinerarySequence.length === 0 && previousStages.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setItinerarySequence(seedSequenceFromBlocks(stageSections, stageTulipas))}
                      className="mt-2 min-h-[30px] px-2.5 rounded-xl bg-sky-600/20 border border-sky-400/50 text-[11px] font-black uppercase text-sky-200"
                    >
                      Começar com as especiais criadas
                    </button>
                  )}
                  <div className="mt-1.5 space-y-1">
                    {sequenceRows?.rows.map((row, idx) => (
                      <div key={row.item.id} className="flex items-center gap-1.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-color)] px-2 py-1.5">
                        <span className="font-mono text-[10px] font-black text-[var(--text-secondary)]">{idx + 1}.</span>
                        <span className="flex-1 min-w-0 truncate text-xs font-black text-[var(--text-primary)]">
                          {row.item.kind === 'ss' ? '🏁 ' : row.item.kind === 'park' ? '🅿️ ' : row.item.kind === 'fuel' ? '⛽ ' : row.item.kind === 'regroup' ? '🔄 ' : '🔒 '}
                          {row.item.name}
                        </span>
                        <span className="font-mono text-[10px] text-[var(--text-secondary)] whitespace-nowrap">
                          {row.liaisonKm > 0 ? `desl ${row.liaisonKm.toFixed(2)} · ` : ''}{row.peKm > 0 ? `PE ${row.peKm.toFixed(2)} km` : ''}
                        </span>
                        <button type="button" title="Subir" onClick={() => moveSequenceItem(idx, -1)} className="px-1.5 py-1 rounded-lg bg-[var(--bg-card)] text-xs font-black">↑</button>
                        <button type="button" title="Descer" onClick={() => moveSequenceItem(idx, 1)} className="px-1.5 py-1 rounded-lg bg-[var(--bg-card)] text-xs font-black">↓</button>
                        <button type="button" title="Remover" onClick={() => setItinerarySequence((prev) => prev.filter((_, i) => i !== idx))} className="px-1.5 py-1 rounded-lg bg-rose-500/20 text-rose-300 text-xs font-black">✕</button>
                      </div>
                    ))}
                    {itinerarySequence.length === 0 && (
                      <div className="text-[11px] font-semibold text-[var(--text-secondary)]">Sequência vazia.</div>
                    )}
                  </div>
                  {sequenceRows && itinerarySequence.length > 0 && (
                    <div className="mt-2 font-mono text-[11px] font-black text-amber-300">
                      PE {sequenceRows.peKm.toFixed(2)} km · Deslocamento {sequenceRows.liaisonKm.toFixed(2)} km · Total {sequenceRows.totalKm.toFixed(2)} km
                    </div>
                  )}
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {previousStages.map((sec) => (
                      <button key={sec.id} type="button" onClick={() => addSequenceItem('ss', sec.id, sec.name)}
                        className="min-h-[30px] px-2.5 rounded-xl bg-red-600/20 border border-red-400/50 text-[11px] font-black uppercase text-red-200">
                        + {sec.name}
                      </button>
                    ))}
                    {(['park', 'fuel', 'regroup', 'parc_ferme'] as StageItineraryItemKind[]).map((kind) => (
                      <button key={kind} type="button" onClick={() => addSequenceItem(kind)}
                        className="min-h-[30px] px-2.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[11px] font-black uppercase text-[var(--text-primary)]">
                        + {ITINERARY_ITEM_LABELS[kind]}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {isVelocidadeMode && (
                <StageSectionPanel
                  sections={stageSections}
                  activeSectionId={activeStageSectionId}
                  onSelectSection={setActiveStageSectionId}
                  onAddSection={handleAddStageSection}
                  onUpdateSection={handleUpdateStageSection}
                  onDeleteSection={handleDeleteStageSection}
                  onQuickInsertControl={handleQuickInsertStageControl}
                  onApplyStandardTemplate={handleApplyStandardStageTemplate}
                  onDuplicateSection={handleDuplicateStageSection}
                  activeSectionAverageKmh={
                    activeStageSection
                      ? computeAverageKmh(
                          getStageSectionTotalKm(activeStageSection, stageTulipas, stageTrack),
                          parseDurationToMinutes(activeStageSection.timeAllowedStr) ??
                            parseDurationToMinutes(activeStageSection.idealDurationStr)
                        )
                      : null
                  }
                  validationIssues={stageValidationIssues}
                  onValidationIssueClick={handleValidationIssueClick}
                  totalEtapaKm={
                    stageTrack.length > 0
                      ? stageTrack[stageTrack.length - 1].km
                      : stageTulipas[stageTulipas.length - 1]?.totalKm ?? 0
                  }
                />
              )}

              <div className="p-2.5 space-y-1.5">
                {(() => {
                  const pcByIdx = new Map<number, EventCheckPoint>();
                  if (!isVelocidadeMode) {
                    pcs.forEach((pc) => {
                      if (typeof pc.sourceTulipaIndex === 'number') {
                        pcByIdx.set(pc.sourceTulipaIndex, pc);
                      }
                    });
                  }
                  const secMap = new Map(stageSections.map((s) => [s.id, s]));
                  const visibleEntries = activeTulipas
                    .map((t, idx) => ({ t, idx, pc: pcByIdx.get(idx) }))
                    .filter((entry) =>
                      !isVelocidadeMode && roadbookFilter === 'pcs' ? Boolean(entry.pc) : true
                    );

                  if (visibleEntries.length === 0) {
                    return (
                      <div className="p-6 text-center text-xs text-[var(--text-secondary)] rounded-xl bg-[var(--bg-card)] border border-[var(--border-color)]">
                        {!isVelocidadeMode && roadbookFilter === 'pcs'
                          ? 'Nenhum PC marcado ainda. No modo "2. Colocar Tulipas & PCs", toque na linha azul ou use ⚡ PCs Auto.'
                          : `Nenhuma referência inserida. Trace a rota no modo 1 (ou importe GPX/KML/KMZ) e toque sobre ela no modo 2 para colocar tulipas${isVelocidadeMode ? ' e controles FIA' : ' ou PCs'}.`}
                      </div>
                    );
                  }

                  let lastSectionBannerId: string | undefined;

                  return visibleEntries.map(({ t, idx, pc }) => {
                    const interVal = t.interKm ?? 0;
                    const displayTotalVal = t.displayKm ?? t.totalKm ?? 0;
                    const spdA = Math.round(t.avgSpeedKmhA ?? t.avgSpeedKmh ?? 0);
                    const spdB = Math.round(t.avgSpeedKmhB ?? t.avgSpeedKmh ?? 0);
                    const spdC = Math.round(t.avgSpeedKmhC ?? t.avgSpeedKmh ?? 0);
                    const tdnA = getTulipaTdnMsForTier(t, 'A');
                    const tdnB = getTulipaTdnMsForTier(t, 'B');
                    const tdnC = getTulipaTdnMsForTier(t, 'C');
                    const tA = formatIdealSingleHourCentisMs(t.idealTimeMsA ?? t.idealTimeMs ?? 0);
                    const tB = formatIdealSingleHourCentisMs(t.idealTimeMsB ?? t.idealTimeMs ?? 0);
                    const tC = formatIdealSingleHourCentisMs(t.idealTimeMsC ?? t.idealTimeMs ?? 0);

                    const isVerifyTargetRow =
                      !isVelocidadeMode && isVerifyingRoadbook && verifyIdx === idx;
                    const isSelectedRefRow = selectedRefId !== null && selectedRefId === t.tulipa;
                    const hasVerified =
                      !isVelocidadeMode && t.verifiedDeltaM !== undefined && t.verifiedDeltaM !== null;
                    const vDelta = hasVerified ? Number(t.verifiedDeltaM) : 0;
                    const milestoneLabel = getRaceMilestoneLabel(t.raceMilestone);
                    const rowAferMode = resolveTulipaAferMode(t);
                    const aferBanner = getAferBannerLabel(rowAferMode);

                    const rowSec = isVelocidadeMode
                      ? (t.stageSectionId ? secMap.get(t.stageSectionId) : undefined) ||
                        activeStageSection
                      : undefined;
                    const showSectionBanner =
                      isVelocidadeMode && rowSec && rowSec.id !== lastSectionBannerId;
                    if (isVelocidadeMode && rowSec) {
                      lastSectionBannerId = rowSec.id;
                    }
                    const fiaCtrl = t.stageControlKind || 'none';
                    const fiaBadgeText = getStageControlBadgeLabel(
                      fiaCtrl,
                      t.chLabel,
                      t.maxSpeedZvcKmh
                    );

                    return (
                      <React.Fragment key={`${t.tulipa}-${idx}`}>
                        {showSectionBanner && rowSec && (
                          <div
                            onClick={() => setActiveStageSectionId(rowSec.id)}
                            className="mt-1.5 first:mt-0 rounded-xl px-2.5 py-1.5 border border-[var(--border-color)] bg-[var(--bg-surface)] flex flex-wrap items-center justify-between gap-2 cursor-pointer"
                            style={{ borderLeftWidth: '4px', borderLeftColor: getStageBlockColorHex(rowSec.blockKind) }}
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span
                                  className="px-1.5 py-0.5 rounded text-[9px] font-black uppercase text-white"
                                  style={{ backgroundColor: getStageBlockColorHex(rowSec.blockKind) }}
                                >
                                  {rowSec.blockKind}
                                </span>
                                <span className="text-[11px] font-black text-[var(--text-primary)] truncate">
                                  {rowSec.name}
                                  {rowSec.chCode ? ` · ${rowSec.chCode}` : ''}
                                </span>
                              </div>
                              <div className="text-[9px] font-mono tabular-nums text-[var(--text-secondary)] truncate">
                                {[
                                  rowSec.dayLabel,
                                  rowSec.sectionLabel,
                                  rowSec.firstCarIdealTime ? `1º Carro ${rowSec.firstCarIdealTime}` : '',
                                  rowSec.idealDurationStr ? `Ideal ${rowSec.idealDurationStr}` : '',
                                  rowSec.timeAllowedStr ? `Allowed ${rowSec.timeAllowedStr}` : '',
                                ]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </div>
                            </div>
                            {typeof rowSec.stageDistanceKm === 'number' && (
                              <span className="font-mono text-[10px] font-black text-amber-300 tabular-nums">
                                {rowSec.stageDistanceKm.toFixed(3)} km
                              </span>
                            )}
                          </div>
                        )}

                        <div
                          ref={(el) => {
                            if (el) verifyRowRefs.current.set(idx, el);
                            else verifyRowRefs.current.delete(idx);
                          }}
                          onClick={() => {
                            setSelectedRefId(t.tulipa);
                            if (!isVelocidadeMode && isVerifyingRoadbook) {
                              verifyClosestGeoMRef.current = null;
                              setVerifyIdx(idx);
                            }
                            setAutoFollow(false);
                            mapRef.current?.setView([t.lat, t.lon], 17, { animate: true });
                            // Edição abre clicando na tulipa dentro do Livro de Bordo
                            // (na conferência/verificação, o clique só posiciona).
                            if (!isVerifyingRoadbook) {
                              setEditingTulipaIdx(idx);
                              setShowComposerModal(true);
                            }
                          }}
                          title="Clique para editar esta tulipa"
                          className={`rounded-xl hover:bg-[var(--bg-elevated)] border p-2 flex items-center gap-2.5 cursor-pointer transition ${
                            isVerifyTargetRow
                              ? 'border-emerald-400 ring-2 ring-emerald-400/70 bg-emerald-500/10'
                              : isSelectedRefRow
                                ? 'border-amber-400 ring-2 ring-amber-400 bg-amber-500/10'
                                : pc
                                  ? 'bg-[var(--bg-card)] border-rose-500/45'
                                  : isVelocidadeMode && fiaCtrl !== 'none'
                                    ? 'bg-[var(--bg-card)] border-red-500/40'
                                    : 'bg-[var(--bg-card)] border-[var(--border-color)]'
                          }`}
                        >
                          {/* Coluna KM Parcial (topo) + KM Total Trecho (grande) + 0.000/AFER */}
                          <div className="w-16 shrink-0 flex flex-col items-center text-center border-r border-[var(--border-color)] pr-2">
                            <span className="text-[10px] font-mono tabular-nums font-bold text-[var(--text-secondary)]">
                              {interVal.toFixed(3)}
                            </span>
                            <span className="text-sm font-mono tabular-nums font-black text-[var(--text-primary)] leading-tight">
                              {displayTotalVal.toFixed(3)}
                            </span>
                            {t.resetsOdometer && (
                              <span className="mt-0.5 px-1 py-0.5 rounded bg-zinc-950 text-white border border-amber-400/60 font-mono text-[8px] font-black leading-none">
                                0.000
                              </span>
                            )}
                            {!isVelocidadeMode && (rowAferMode !== 'none' || t.isCalibrationMark) && (
                              <span className="mt-0.5 px-1 py-0.5 rounded bg-zinc-950 text-amber-300 border border-amber-400/60 text-[8px] font-black leading-none">
                                AFER
                              </span>
                            )}
                          </div>

                          {/* Diagrama da Tulipa */}
                          <div className="shrink-0 relative">
                            <TulipaDiagram
                              icon={inferTulipaIconFromRow(t)}
                              customSvg={t.customTulipaSvg}
                              composition={t.tulipaComposition}
                              size={46}
                            />
                            <span className="absolute -bottom-1 -right-1 px-1 rounded bg-zinc-950 text-white font-mono text-[9px] font-black border border-white/25">
                              #{t.tulipa}
                            </span>
                          </div>

                          {/* Conteúdo do Card (Isolado por Modalidade) + Rumo CAP */}
                          <div className="min-w-0 flex-1 space-y-0.5">
                            {(milestoneLabel || (!isVelocidadeMode && aferBanner)) && (
                              <div className="flex flex-wrap gap-1">
                                {milestoneLabel && (
                                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/50 text-[9px] font-black uppercase">
                                    {milestoneLabel}
                                  </span>
                                )}
                                {!isVelocidadeMode && aferBanner && (
                                  <span className="px-1.5 py-0.5 rounded bg-zinc-950 text-amber-300 border border-amber-400/60 text-[9px] font-black uppercase">
                                    {aferBanner}
                                  </span>
                                )}
                              </div>
                            )}

                            <div className="flex flex-wrap items-center gap-1">
                              {isVelocidadeMode ? (
                                <>
                                  {fiaCtrl !== 'none' && (
                                    <FiaControlBadgeIcon
                                      kind={fiaCtrl}
                                      size={20}
                                      label={t.chLabel}
                                    />
                                  )}
                                  <span
                                    className="px-1.5 py-0.5 rounded text-[9px] font-mono font-black text-white"
                                    style={{
                                      backgroundColor: getStageBlockColorHex(
                                        t.stageBlockKind || rowSec?.blockKind || 'DESL'
                                      ),
                                    }}
                                  >
                                    {t.stageBlockKind || rowSec?.blockKind || 'DESL'}
                                  </span>
                                  {fiaBadgeText && (
                                    <span className="px-1.5 py-0.5 rounded bg-red-600/20 border border-red-500/50 text-[9px] font-black text-rose-200 uppercase">
                                      {fiaBadgeText}
                                    </span>
                                  )}
                                  <span className="px-1.5 py-0.5 rounded bg-sky-500/15 border border-sky-500/35 font-mono tabular-nums text-[9px] font-black text-sky-300">
                                    {formatCapDeg(t.cap)}
                                  </span>
                                  {typeof t.altitudeM === 'number' && Number.isFinite(t.altitudeM) && (
                                    <span className="font-mono text-[9px] text-[var(--text-secondary)] tabular-nums">
                                      {Math.round(t.altitudeM)}m
                                    </span>
                                  )}
                                  {(t.dangerLevel || 0) > 0 && (
                                    <DangerSkullsBadge level={t.dangerLevel} size={12} />
                                  )}
                                </>
                              ) : (
                                <>
                                  {hasVerified && (
                                    <span
                                      className={`px-1.5 py-0.5 rounded font-mono text-[10px] font-black border ${
                                        Math.abs(vDelta) <= 5
                                          ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50'
                                          : Math.abs(vDelta) <= 15
                                            ? 'bg-amber-500/20 text-amber-300 border-amber-500/50'
                                            : 'bg-rose-500/20 text-rose-300 border-rose-500/50'
                                      }`}
                                    >
                                      ✓ {vDelta > 0 ? `+${vDelta}` : vDelta}m
                                    </span>
                                  )}
                                  {pc && (
                                    <span className="px-1.5 py-0.5 rounded bg-red-600 text-white font-mono text-[10px] font-black">
                                      PC {pc.number}
                                    </span>
                                  )}
                                  {pc && t.isHiddenSecretPc && (
                                    <span className="px-1.5 py-0.5 rounded bg-zinc-950 text-rose-300 border border-rose-500/60 text-[9px] font-black uppercase">
                                      Secreto
                                    </span>
                                  )}
                                  <span
                                    className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-black ${
                                      t.type === 'N'
                                        ? 'bg-sky-500/20 text-sky-300'
                                        : t.type === 'D'
                                          ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] border border-[var(--border-color)]'
                                          : 'bg-amber-400/20 text-amber-300'
                                    }`}
                                  >
                                    {t.type || 'V'} {t.section ?? 1}
                                  </span>
                                  <span className="px-1 py-0.5 rounded bg-sky-500/15 border border-sky-500/30 font-mono tabular-nums text-[9px] font-bold text-sky-300">
                                    {formatCapDeg(t.cap)}
                                  </span>
                                  {t.type === 'N' ? (
                                    <span className="text-[10px] font-mono font-bold text-sky-300">
                                      {speedMode === 'abc' &&
                                      (tdnA !== tdnB || tdnB !== tdnC)
                                        ? `${formatTdnDurationLabel(tdnA)}/${formatTdnDurationLabel(tdnB)}/${formatTdnDurationLabel(tdnC)}`
                                        : formatTdnDurationLabel(tdnA)}
                                    </span>
                                  ) : t.type === 'D' ? (
                                    <span className="text-[10px] font-mono font-bold text-sky-300">
                                      {tdnA && tdnA > 0
                                        ? speedMode === 'abc'
                                          ? `${formatTdnDurationLabel(tdnA)}/${formatTdnDurationLabel(tdnB)}/${formatTdnDurationLabel(tdnC)}`
                                          : formatTdnDurationLabel(tdnA)
                                        : speedMode === 'abc'
                                          ? `${spdA}/${spdB}/${spdC} km/h`
                                          : `${spdA} km/h`}
                                    </span>
                                  ) : speedMode === 'abc' ? (
                                    <span className="text-[10px] font-mono font-bold text-[var(--text-secondary)]">
                                      {spdA}/{spdB}/{spdC} km/h
                                    </span>
                                  ) : (
                                    <span className="text-[10px] font-mono font-bold text-[var(--text-secondary)]">
                                      {spdA} km/h
                                    </span>
                                  )}
                                  {(t.dangerLevel || 0) > 0 && (
                                    <DangerSkullsBadge level={t.dangerLevel} size={12} />
                                  )}
                                </>
                              )}
                            </div>

                            <div className="text-[11px] font-semibold text-[var(--text-primary)] line-clamp-2 leading-snug">
                              {t.notes}
                            </div>

                            {!isVelocidadeMode && (
                              <div className="text-[9px] font-mono tabular-nums text-emerald-300/90 truncate">
                                {speedMode === 'abc' ? `A ${tA} · B ${tB} · C ${tC}` : `Tempo ${tA}`}
                              </div>
                            )}

                            {!isVelocidadeMode && pc && (
                              <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] font-mono text-rose-300">
                                <span>
                                  Ideal PC: {formatIdealSingleHourCentisMs(pc.idealTimeMs)} · {pc.stageName} · Raio {pc.radiusM}m
                                </span>
                                <div
                                  className="flex items-center gap-1"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setTulipas((curr) =>
                                        curr.map((row, ri) =>
                                          ri === idx
                                            ? { ...row, pcLineAngleDeg: (row.pcLineAngleDeg ?? 0) - 15 }
                                            : row
                                        )
                                      )
                                    }
                                    className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-color)] text-[9px] font-black text-[var(--text-primary)] hover:border-rose-400"
                                    title="Girar linha vermelha do PC -15°"
                                  >
                                    ↺ -15°
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setTulipas((curr) =>
                                        curr.map((row, ri) =>
                                          ri === idx ? { ...row, pcLineAngleDeg: 0 } : row
                                        )
                                      )
                                    }
                                    className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-color)] text-[9px] font-bold text-amber-300"
                                    title="Resetar ângulo perpendicular (0°)"
                                  >
                                    {pc.lineAngleDeg ?? 0}°
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setTulipas((curr) =>
                                        curr.map((row, ri) =>
                                          ri === idx
                                            ? { ...row, pcLineAngleDeg: (row.pcLineAngleDeg ?? 0) + 15 }
                                            : row
                                        )
                                      )
                                    }
                                    className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-color)] text-[9px] font-black text-[var(--text-primary)] hover:border-rose-400"
                                    title="Girar linha vermelha do PC +15°"
                                  >
                                    ↻ +15°
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>

                          {/* Ações Diretas: Editar / Excluir */}
                          <div
                            className="flex flex-col gap-1 shrink-0"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setEditingTulipaIdx(idx);
                                setShowComposerModal(true);
                              }}
                              className="p-1.5 rounded-lg bg-amber-500/20 border border-amber-500/40 text-amber-300"
                              title="Editar referência"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                if (isVelocidadeMode) {
                                  const nextRes = recalculateStageRoadbook(
                                    stageTulipas.filter((_, i) => i !== idx),
                                    stageSections,
                                    stageTrack
                                  );
                                  setStageTulipas(nextRes.tulipas);
                                  setStageSections(nextRes.sections);
                                } else {
                                  setTulipas((curr) =>
                                    calculateRoadbookIdealTimes(
                                      curr.filter((_, i) => i !== idx),
                                      speedMode
                                    )
                                  );
                                }
                              }}
                              className="p-1.5 rounded-lg bg-rose-500/15 border border-rose-500/35 text-rose-400"
                              title="Excluir referência"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      </React.Fragment>
                    );
                  });
                })()}
              </div>
              </div>
            </div>
          </div>
        </div>
      ) : (
        /* Aba Gestão de Duplas Inscritas por E-mail + Metadados + PDFs + Exportações Digitais */
        <div className="flex-1 overflow-y-auto p-3 sm:p-4">
          <div className="mx-auto w-full max-w-5xl space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 p-3 rounded-2xl bg-[var(--bg-card)] border border-[var(--border-color)]">
              <div>
                <label className="text-[10px] font-bold uppercase text-[var(--text-secondary)] block mb-1">
                  Nome do Evento
                </label>
                <input
                  type="text"
                  value={eventName}
                  onChange={(e) => setEventName(e.target.value)}
                  className="w-full min-h-[38px] px-2.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-xs text-[var(--text-primary)]"
                />
              </div>
              <div>
                <label className="text-[10px] font-bold uppercase text-[var(--text-secondary)] block mb-1">
                  Data do Evento
                </label>
                <input
                  type="date"
                  value={eventDate}
                  onChange={(e) => setEventDate(e.target.value)}
                  className="w-full min-h-[38px] px-2.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-xs text-[var(--text-primary)]"
                />
              </div>
              <div>
                <label className="text-[10px] font-bold uppercase text-[var(--text-secondary)] block mb-1">
                  Local / Cidade
                </label>
                <input
                  type="text"
                  value={eventLocation}
                  onChange={(e) => setEventLocation(e.target.value)}
                  placeholder="Ex: Erechim / RS"
                  className="w-full min-h-[38px] px-2.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-xs text-[var(--text-primary)]"
                />
              </div>
            </div>

            <div className="p-3 rounded-2xl bg-[var(--bg-card)] border border-[var(--border-color)] space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-black uppercase tracking-wider text-emerald-300">
                  Exportar Documentos & Arquivos ({isVelocidadeMode ? 'Modo Velocidade CBA/FIA' : 'Modo Regularidade TSD'})
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="text-[10px] font-bold uppercase text-[var(--text-secondary)]">
                    Formato PDF:
                  </span>
                  {(['a4', 'a5'] as const).map((fmt) => (
                    <button
                      key={fmt}
                      type="button"
                      onClick={() => setPdfPageFormat(fmt)}
                      className={`px-2.5 py-1 rounded-lg font-mono text-[10px] font-black uppercase border ${
                        pdfPageFormat === fmt
                          ? 'bg-amber-400 text-zinc-950 border-amber-300'
                          : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] border-[var(--border-color)]'
                      }`}
                    >
                      {fmt.toUpperCase()}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                <button
                  type="button"
                  disabled={exportingKind === 'roadbook'}
                  onClick={() => void handleExportOfficial('roadbook')}
                  className="min-h-[40px] px-2.5 rounded-xl bg-[var(--bg-elevated)] hover:opacity-90 border border-[var(--border-color)] text-[11px] font-extrabold text-amber-300 flex items-center justify-center gap-1.5"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 shrink-0" />
                  <span>PDF Livro ({pdfPageFormat.toUpperCase()})</span>
                </button>
                <button
                  type="button"
                  disabled={exportingKind === 'startlist'}
                  onClick={() => void handleExportOfficial('startlist')}
                  className="min-h-[40px] px-2.5 rounded-xl bg-[var(--bg-elevated)] hover:opacity-90 border border-[var(--border-color)] text-[11px] font-extrabold text-[var(--text-primary)] flex items-center justify-center gap-1.5"
                >
                  <Users className="w-3.5 h-3.5 shrink-0 text-sky-400" />
                  <span>PDF Lista de Largada</span>
                </button>
                <button
                  type="button"
                  disabled={exportingKind === 'entrants'}
                  onClick={() => void handleExportOfficial('entrants')}
                  className="min-h-[40px] px-2.5 rounded-xl bg-[var(--bg-elevated)] hover:opacity-90 border border-[var(--border-color)] text-[11px] font-extrabold text-[var(--text-primary)] flex items-center justify-center gap-1.5"
                >
                  <Users className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
                  <span>PDF Lista Inscritos</span>
                </button>
                <button
                  type="button"
                  disabled={exportingKind === 'results'}
                  onClick={() => void handleExportOfficial('results')}
                  className="min-h-[40px] px-2.5 rounded-xl bg-[var(--bg-elevated)] hover:opacity-90 border border-[var(--border-color)] text-[11px] font-extrabold text-[var(--text-primary)] flex items-center justify-center gap-1.5"
                >
                  <FileText className="w-3.5 h-3.5 shrink-0 text-rose-400" />
                  <span>PDF Resultados</span>
                </button>
                <button
                  type="button"
                  disabled={exportingKind === 'pitstop'}
                  onClick={() => void handleExportOfficial('pitstop')}
                  className="min-h-[40px] px-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-[11px] font-black text-white flex items-center justify-center gap-1.5 col-span-2 sm:col-span-1"
                >
                  <Package className="w-3.5 h-3.5 shrink-0" />
                  <span>Exportar .pitstop</span>
                </button>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 border-t border-[var(--border-color)]">
                <button
                  type="button"
                  disabled={exportingKind === 'nbp'}
                  onClick={() => void handleExportOfficial('nbp')}
                  className="min-h-[38px] px-2.5 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/40 text-[11px] font-black text-sky-300 flex items-center justify-center gap-1.5"
                >
                  <Package className="w-3.5 h-3.5 shrink-0" />
                  <span>Pacote .NBP (Digital)</span>
                </button>
                <button
                  type="button"
                  disabled={exportingKind === 'rbk'}
                  onClick={() => void handleExportOfficial('rbk')}
                  className="min-h-[38px] px-2.5 rounded-xl bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-500/40 text-[11px] font-black text-indigo-300 flex items-center justify-center gap-1.5"
                >
                  <Package className="w-3.5 h-3.5 shrink-0" />
                  <span>Pacote .RBK (Digital)</span>
                </button>
                <button
                  type="button"
                  disabled={exportingKind === 'gpx'}
                  onClick={() => void handleExportOfficial('gpx')}
                  className="min-h-[38px] px-2.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-[11px] font-black text-amber-300 flex items-center justify-center gap-1.5"
                >
                  <Route className="w-3.5 h-3.5 shrink-0" />
                  <span>.GPX (OpenRally)</span>
                </button>
                <button
                  type="button"
                  disabled={exportingKind === 'kml'}
                  onClick={() => void handleExportOfficial('kml')}
                  className="min-h-[38px] px-2.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-[11px] font-black text-rose-300 flex items-center justify-center gap-1.5"
                >
                  <MapIcon className="w-3.5 h-3.5 shrink-0" />
                  <span>.KML (Google Earth)</span>
                </button>
              </div>
            </div>

            <form
              onSubmit={handleAddTeam}
              className="p-3 rounded-2xl bg-[var(--bg-card)] border border-[var(--border-color)] space-y-2"
            >
              <div className="text-xs font-black uppercase text-amber-300">
                + Cadastrar Dupla (Vínculo por E-mail)
              </div>
              <div className="grid grid-cols-3 gap-2">
                <input
                  type="text"
                  placeholder="Nº Carro"
                  value={newTeam.carNumber}
                  onChange={(e) => setNewTeam({ ...newTeam, carNumber: e.target.value })}
                  className="min-h-[38px] px-2.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-xs text-[var(--text-primary)]"
                />
                <select
                  value={newTeam.category}
                  onChange={(e) =>
                    setNewTeam({ ...newTeam, category: e.target.value as RallyCategory })
                  }
                  className="min-h-[38px] px-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-xs text-[var(--text-primary)]"
                >
                  {eventCategories.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  placeholder="Largada HH:MM:SS"
                  value={newTeam.startTime}
                  onChange={(e) => setNewTeam({ ...newTeam, startTime: e.target.value })}
                  className="min-h-[38px] px-2.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-xs font-mono text-[var(--text-primary)]"
                />
              </div>
              <input
                type="text"
                placeholder="Veículo (ex: Troller T4 3.2)"
                value={newTeam.vehicle}
                onChange={(e) => setNewTeam({ ...newTeam, vehicle: e.target.value })}
                className="w-full min-h-[38px] px-2.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-xs text-[var(--text-primary)]"
              />
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  placeholder="Nome Piloto(a)"
                  value={newTeam.pilotName}
                  onChange={(e) => setNewTeam({ ...newTeam, pilotName: e.target.value })}
                  className="min-h-[38px] px-2.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-xs text-[var(--text-primary)]"
                />
                <input
                  type="email"
                  placeholder="E-mail Piloto(a)"
                  value={newTeam.pilotEmail}
                  onChange={(e) => setNewTeam({ ...newTeam, pilotEmail: e.target.value })}
                  className="min-h-[38px] px-2.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-xs text-[var(--text-primary)]"
                />
                <input
                  type="text"
                  placeholder="Nome Navegador(a)"
                  value={newTeam.navigatorName}
                  onChange={(e) => setNewTeam({ ...newTeam, navigatorName: e.target.value })}
                  className="min-h-[38px] px-2.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-xs text-[var(--text-primary)]"
                />
                <input
                  type="email"
                  placeholder="E-mail Navegador(a)"
                  value={newTeam.navigatorEmail}
                  onChange={(e) => setNewTeam({ ...newTeam, navigatorEmail: e.target.value })}
                  className="min-h-[38px] px-2.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-xs text-[var(--text-primary)]"
                />
              </div>
              <button
                type="submit"
                className="w-full min-h-[40px] rounded-xl bg-amber-400 text-zinc-950 text-xs font-black uppercase"
              >
                Adicionar Dupla ao Evento
              </button>
            </form>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-2">
              {teams.map((t) => (
                <div
                  key={t.teamId}
                  className="p-3 rounded-xl bg-[var(--bg-card)] border border-[var(--border-color)] flex items-center justify-between gap-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-black text-[var(--text-primary)]">
                      Nº {t.carNumber} · {t.category} · Largada {t.startTime}
                      {t.vehicle ? ` · ${t.vehicle}` : ''}
                    </div>
                    <div className="text-[11px] text-[var(--text-secondary)] truncate">
                      Piloto: {t.pilotName} ({t.pilotEmail || 'sem e-mail'})
                    </div>
                    <div className="text-[11px] text-[var(--text-secondary)] truncate">
                      Nav: {t.navigatorName} ({t.navigatorEmail || 'sem e-mail'})
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setTeams((curr) => curr.filter((x) => x.teamId !== t.teamId))}
                    className="p-2 text-rose-400 hover:text-rose-300 shrink-0"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Compositor Interativo de Tulipas CBA & Controles FIA */}
      <TulipaComposerModal
        open={showComposerModal}
        creatorMode={creatorMode}
        speedMode={speedMode}
        title={
          editingTulipaIdx !== null && activeTulipas[editingTulipaIdx]
            ? `Editar Tulipa #${activeTulipas[editingTulipaIdx].tulipa}`
            : `Compor Nova Tulipa #${activeTulipas.length + 1}`
        }
        initialComposition={
          editingTulipaIdx !== null ? activeTulipas[editingTulipaIdx]?.tulipaComposition : undefined
        }
        initialIcon={
          editingTulipaIdx !== null && activeTulipas[editingTulipaIdx]
            ? inferTulipaIconFromRow(activeTulipas[editingTulipaIdx])
            : 'straight'
        }
        initialCustomSvg={
          editingTulipaIdx !== null ? activeTulipas[editingTulipaIdx]?.customTulipaSvg : undefined
        }
        initialNotes={
          editingTulipaIdx !== null ? activeTulipas[editingTulipaIdx]?.notes || '' : tNote
        }
        initialType={
          editingTulipaIdx !== null ? activeTulipas[editingTulipaIdx]?.type || 'V' : tType
        }
        initialCapDeg={
          editingTulipaIdx !== null && activeTulipas[editingTulipaIdx]
            ? activeTulipas[editingTulipaIdx].cap
            : computeExitCapAlongTrack(
                activeInsertCoord,
                activeTulipas.length,
                activeTulipas,
                activeTrack
              )
        }
        initialStageControlKind={
          editingTulipaIdx !== null
            ? activeTulipas[editingTulipaIdx]?.stageControlKind || 'none'
            : 'none'
        }
        initialChLabel={
          editingTulipaIdx !== null
            ? activeTulipas[editingTulipaIdx]?.chLabel || activeStageSection?.chCode || ''
            : activeStageSection?.chCode || ''
        }
        initialMaxSpeedZvcKmh={
          editingTulipaIdx !== null
            ? activeTulipas[editingTulipaIdx]?.maxSpeedZvcKmh ??
              activeStageSection?.maxSpeedZvcKmh ??
              40
            : activeStageSection?.maxSpeedZvcKmh ?? 40
        }
        initialAvgSpeedKmh={
          editingTulipaIdx !== null ? activeTulipas[editingTulipaIdx]?.avgSpeedKmh ?? tAvg : tAvg
        }
        initialAvgSpeedKmhA={
          editingTulipaIdx !== null
            ? activeTulipas[editingTulipaIdx]?.avgSpeedKmhA ??
              activeTulipas[editingTulipaIdx]?.avgSpeedKmh ??
              tAvg
            : tAvg
        }
        initialAvgSpeedKmhB={
          editingTulipaIdx !== null ? activeTulipas[editingTulipaIdx]?.avgSpeedKmhB ?? tAvgB : tAvgB
        }
        initialAvgSpeedKmhC={
          editingTulipaIdx !== null ? activeTulipas[editingTulipaIdx]?.avgSpeedKmhC ?? tAvgC : tAvgC
        }
        initialNeutralSec={
          editingTulipaIdx !== null && activeTulipas[editingTulipaIdx]?.type === 'N'
            ? Math.round((getTulipaTdnMsForTier(activeTulipas[editingTulipaIdx], 'A') ?? 60_000) / 1000)
            : tNeutralSec
        }
        initialNeutralSecA={
          editingTulipaIdx !== null && activeTulipas[editingTulipaIdx]?.type === 'N'
            ? Math.round((getTulipaTdnMsForTier(activeTulipas[editingTulipaIdx], 'A') ?? 60_000) / 1000)
            : tNeutralSec
        }
        initialNeutralSecB={
          editingTulipaIdx !== null && activeTulipas[editingTulipaIdx]?.type === 'N'
            ? Math.round((getTulipaTdnMsForTier(activeTulipas[editingTulipaIdx], 'B') ?? 60_000) / 1000)
            : tNeutralSecB
        }
        initialNeutralSecC={
          editingTulipaIdx !== null && activeTulipas[editingTulipaIdx]?.type === 'N'
            ? Math.round((getTulipaTdnMsForTier(activeTulipas[editingTulipaIdx], 'C') ?? 60_000) / 1000)
            : tNeutralSecC
        }
        initialDispMinA={
          editingTulipaIdx !== null && activeTulipas[editingTulipaIdx]?.type === 'D'
            ? Number((((getTulipaTdnMsForTier(activeTulipas[editingTulipaIdx], 'A') ?? 600_000) / 60_000)).toFixed(2))
            : tDispMinA
        }
        initialDispMinB={
          editingTulipaIdx !== null && activeTulipas[editingTulipaIdx]?.type === 'D'
            ? Number((((getTulipaTdnMsForTier(activeTulipas[editingTulipaIdx], 'B') ?? 600_000) / 60_000)).toFixed(2))
            : tDispMinB
        }
        initialDispMinC={
          editingTulipaIdx !== null && activeTulipas[editingTulipaIdx]?.type === 'D'
            ? Number((((getTulipaTdnMsForTier(activeTulipas[editingTulipaIdx], 'C') ?? 600_000) / 60_000)).toFixed(2))
            : tDispMinC
        }
        initialResetsOdometer={
          editingTulipaIdx !== null
            ? Boolean(activeTulipas[editingTulipaIdx]?.resetsOdometer)
            : false
        }
        initialIsCalibrationMark={
          editingTulipaIdx !== null
            ? Boolean(activeTulipas[editingTulipaIdx]?.isCalibrationMark)
            : false
        }
        initialAferMode={
          editingTulipaIdx !== null && activeTulipas[editingTulipaIdx]
            ? resolveTulipaAferMode(activeTulipas[editingTulipaIdx])
            : 'none'
        }
        initialRaceMilestone={
          editingTulipaIdx !== null
            ? activeTulipas[editingTulipaIdx]?.raceMilestone || 'none'
            : 'none'
        }
        initialDangerLevel={
          editingTulipaIdx !== null ? activeTulipas[editingTulipaIdx]?.dangerLevel ?? 0 : 0
        }
        initialIsPc={
          editingTulipaIdx !== null ? Boolean(activeTulipas[editingTulipaIdx]?.isPc) : false
        }
        initialIsHiddenSecretPc={
          editingTulipaIdx !== null ? Boolean(activeTulipas[editingTulipaIdx]?.isHiddenSecretPc) : false
        }
        initialPcStageName={
          editingTulipaIdx !== null
            ? activeTulipas[editingTulipaIdx]?.pcStageName || availableStages[0] || DEFAULT_STAGE_FALLBACK
            : availableStages[0] || DEFAULT_STAGE_FALLBACK
        }
        initialPcRadiusM={
          editingTulipaIdx !== null ? activeTulipas[editingTulipaIdx]?.pcRadiusM || 15 : 15
        }
        initialPcLineAngleDeg={
          editingTulipaIdx !== null ? activeTulipas[editingTulipaIdx]?.pcLineAngleDeg ?? 0 : 0
        }
        enableDistanceEdit
        prevTotalKm={
          editingTulipaIdx !== null
            ? editingTulipaIdx > 0
              ? activeTulipas[editingTulipaIdx - 1]?.totalKm ?? 0
              : 0
            : effectivePrevTulipaForInsert?.totalKm ?? 0
        }
        initialTotalKm={
          editingTulipaIdx !== null
            ? activeTulipas[editingTulipaIdx]?.totalKm ?? 0
            : effectiveModalInsertKm
        }
        initialInterKm={
          editingTulipaIdx !== null
            ? editingTulipaIdx > 0
              ? Number(
                  Math.max(
                    0,
                    (activeTulipas[editingTulipaIdx]?.totalKm ?? 0) -
                      (activeTulipas[editingTulipaIdx - 1]?.totalKm ?? 0)
                  ).toFixed(3)
                )
              : activeTulipas[editingTulipaIdx]?.totalKm ?? 0
            : effectivePrevTulipaForInsert
              ? Number(Math.max(0, effectiveModalInsertKm - effectivePrevTulipaForInsert.totalKm).toFixed(3))
              : effectiveModalInsertKm
        }
        availableStages={availableStages}
        junctionMapContext={
          editingTulipaIdx !== null && activeTulipas[editingTulipaIdx]
            ? {
                lat: activeTulipas[editingTulipaIdx].lat,
                lon: activeTulipas[editingTulipaIdx].lon,
                routePoints: composerRoutePoints,
                refNumber: activeTulipas[editingTulipaIdx].tulipa,
              }
            : {
                lat: activeInsertCoord.lat,
                lon: activeInsertCoord.lon,
                routePoints: composerRoutePoints,
                refNumber: activeTulipas.length + 1,
              }
        }
        onSave={(res) => {
          if (editingTulipaIdx !== null && activeTulipas[editingTulipaIdx]) {
            const targetIdx = editingTulipaIdx;
            const prevRowKm = targetIdx > 0 ? activeTulipas[targetIdx - 1]?.totalKm ?? 0 : 0;
            const oldTotalKm = activeTulipas[targetIdx].totalKm;
            const nextTotalKm =
              typeof res.totalKm === 'number'
                ? Number(Math.max(prevRowKm, res.totalKm).toFixed(3))
                : oldTotalKm;
            const deltaKm = Number((nextTotalKm - oldTotalKm).toFixed(3));

            if (isVelocidadeMode) {
              const updatedList = stageTulipas.map((item, i) => {
                if (i === targetIdx) {
                  return {
                    ...item,
                    tulipaIcon: res.tulipaIcon,
                    customTulipaSvg: res.customTulipaSvg,
                    tulipaComposition: res.tulipaComposition,
                    totalKm: nextTotalKm,
                    interKm: Number(Math.max(0, nextTotalKm - prevRowKm).toFixed(3)),
                    resetsOdometer: res.resetsOdometer,
                    resetOdometer: res.resetsOdometer,
                    isCalibrationMark: res.isCalibrationMark,
                    aferMode: res.aferMode,
                    raceMilestone: res.raceMilestone,
                    dangerLevel: res.dangerLevel,
                    stageControlKind: res.stageControlKind || 'none',
                    chLabel: res.chLabel,
                    maxSpeedZvcKmh: res.maxSpeedZvcKmh,
                    notes: res.notes || item.notes,
                  };
                }
                if (i > targetIdx && deltaKm !== 0) {
                  const shifted = Number(Math.max(prevRowKm, item.totalKm + deltaKm).toFixed(3));
                  return { ...item, totalKm: shifted };
                }
                return item;
              });
              const stageRes = recalculateStageRoadbook(updatedList, stageSections, stageTrack);
              setStageTulipas(stageRes.tulipas);
              setStageSections(stageRes.sections);
              if (deltaKm !== 0 && stageRes.tulipas.length > 0) {
                setOdoKm(stageRes.totalKm);
              }
              setSavedToast(`Tulipa #${stageTulipas[targetIdx].tulipa} atualizada!`);
            } else {
              setTulipas((curr) => {
                const updatedList = curr.map((item, i) => {
                  if (i === targetIdx) {
                    return {
                      ...item,
                      tulipaIcon: res.tulipaIcon,
                      customTulipaSvg: res.customTulipaSvg,
                      tulipaComposition: res.tulipaComposition,
                      type: res.type,
                      speedMode,
                      totalKm: nextTotalKm,
                      interKm: Number(Math.max(0, nextTotalKm - prevRowKm).toFixed(3)),
                      avgSpeedKmh: res.type === 'N' ? 0 : res.avgSpeedKmh,
                      avgSpeedKmhA: res.type === 'N' ? 0 : res.avgSpeedKmhA,
                      avgSpeedKmhB: res.type === 'N' ? 0 : res.avgSpeedKmhB,
                      avgSpeedKmhC: res.type === 'N' ? 0 : res.avgSpeedKmhC,
                      tdnMs: res.tdnMs,
                      tdnMsA: res.tdnMsA,
                      tdnMsB: res.tdnMsB,
                      tdnMsC: res.tdnMsC,
                      resetsOdometer: res.resetsOdometer,
                      resetOdometer: res.resetsOdometer,
                      isCalibrationMark: res.isCalibrationMark,
                      aferMode: res.aferMode,
                      raceMilestone: res.raceMilestone,
                      dangerLevel: res.dangerLevel,
                      isPc: res.isPc,
                      isHiddenSecretPc: res.isPc ? res.isHiddenSecretPc : false,
                      pcStageName: res.pcStageName,
                      pcRadiusM: res.pcRadiusM,
                      pcLineAngleDeg: res.pcLineAngleDeg ?? 0,
                      notes: res.notes || item.notes,
                    };
                  }
                  if (i > targetIdx && deltaKm !== 0) {
                    const shifted = Number(Math.max(prevRowKm, item.totalKm + deltaKm).toFixed(3));
                    return {
                      ...item,
                      totalKm: shifted,
                    };
                  }
                  return item;
                });
                const cascaded = enrichTulipasWithRouteCap(
                  calculateRoadbookIdealTimes(updatedList, speedMode),
                  officialTrack,
                  true
                );
                if (deltaKm !== 0 && cascaded.length > 0) {
                  setOdoKm(cascaded[cascaded.length - 1].totalKm);
                }
                return cascaded;
              });
              setSavedToast(`Tulipa #${tulipas[targetIdx].tulipa} atualizada!`);
            }
            window.setTimeout(() => setSavedToast(''), 1800);
          } else {
            const insertMeta = {
              notes: res.notes,
              type: res.type,
              avgSpeedKmh: res.avgSpeedKmh,
              avgSpeedKmhA: res.avgSpeedKmhA,
              avgSpeedKmhB: res.avgSpeedKmhB,
              avgSpeedKmhC: res.avgSpeedKmhC,
              neutralSec: res.neutralSec,
              neutralSecA: res.neutralSecA,
              neutralSecB: res.neutralSecB,
              neutralSecC: res.neutralSecC,
              tdnMs: res.tdnMs,
              tdnMsA: res.tdnMsA,
              tdnMsB: res.tdnMsB,
              tdnMsC: res.tdnMsC,
              resetsOdometer: res.resetsOdometer,
              isCalibrationMark: res.isCalibrationMark,
              aferMode: res.aferMode,
              raceMilestone: res.raceMilestone,
              dangerLevel: res.dangerLevel,
              isPc: res.isPc,
              isHiddenSecretPc: res.isHiddenSecretPc,
              pcStageName: res.pcStageName,
              pcRadiusM: res.pcRadiusM,
              pcLineAngleDeg: res.pcLineAngleDeg,
              stageControlKind: res.stageControlKind,
              chLabel: res.chLabel,
              maxSpeedZvcKmh: res.maxSpeedZvcKmh,
              totalKmOverride: cursorProjection?.isMidRouteInsertion ? undefined : res.totalKm,
            };
            if (!tappedCoord && !gpsRunning) {
              // Sem ponto tocado no mapa: não cair no GPS fixo; aguardar toque.
              const label =
                res.notes?.trim() ||
                getStageControlBadgeLabel(res.stageControlKind, res.chLabel, res.maxSpeedZvcKmh) ||
                'Referência';
              armPlacement(label, (coord, anchor) => {
                insertQuickTulipa(res.tulipaIcon, res.customTulipaSvg, res.tulipaComposition, {
                  ...insertMeta,
                  totalKmOverride: undefined,
                  coordOverride: coord,
                  anchorOverride: anchor,
                });
              });
            } else {
              insertQuickTulipa(res.tulipaIcon, res.customTulipaSvg, res.tulipaComposition, insertMeta);
            }
          }
          setShowComposerModal(false);
          setEditingTulipaIdx(null);
        }}
        onDelete={
          editingTulipaIdx !== null
            ? () => {
                const targetIdx = editingTulipaIdx;
                if (isVelocidadeMode) {
                  const stageRes = recalculateStageRoadbook(
                    stageTulipas.filter((_, i) => i !== targetIdx),
                    stageSections,
                    stageTrack
                  );
                  setStageTulipas(stageRes.tulipas);
                  setStageSections(stageRes.sections);
                } else {
                  setTulipas((curr) =>
                    calculateRoadbookIdealTimes(
                      curr.filter((_, i) => i !== targetIdx),
                      speedMode
                    )
                  );
                }
                setShowComposerModal(false);
                setEditingTulipaIdx(null);
                setTappedCoord(null);
                setSavedToast('Referência removida da planilha.');
                window.setTimeout(() => setSavedToast(''), 1800);
              }
            : undefined
        }
        onClose={() => {
          setShowComposerModal(false);
          setEditingTulipaIdx(null);
          setTappedCoord(null);
        }}
      />
    </div>
  );
};
