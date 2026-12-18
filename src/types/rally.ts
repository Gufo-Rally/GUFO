export type TulipaType = 'D' | 'V' | 'N' | '';
export type SpeedTier = 'A' | 'B' | 'C';
export type RoadbookSpeedMode = 'single' | 'abc';
export type RaceMilestoneKind =
  | 'none'
  | 'official_start'
  | 'official_finish'
  | 'disp_start'
  | 'disp_end'
  | 'neutral_start'
  | 'neutral_end';
export type AferMode = 'none' | 'start' | 'end' | 'checkpoint';
export type RoadbookCreatorMode = 'regularidade' | 'velocidade';
export type StageBlockKind = 'DESL' | 'SS' | 'NEUT' | 'ZVC' | 'REAGR' | 'PARK';
export type StageControlKind =
  | 'none'
  | 'ch'
  | 'ss_start'
  | 'flying_finish'
  | 'stop'
  | 'zvc_start'
  | 'zvc_end'
  | 'regroup'
  | 'service_park'
  | 'ambulance'
  | 'chicane'
  | 'parc_ferme';

export interface StageSectionHeader {
  id: string;
  blockKind: StageBlockKind;
  name: string;
  dayLabel: string;
  sectionLabel: string;
  firstCarIdealTime: string;
  idealDurationStr: string;
  timeAllowedStr: string;
  chCode?: string;
  maxSpeedZvcKmh?: number;
  stageDistanceKm?: number;
  etapaTotalDistanceKm?: number;
}

export type StageItineraryItemKind = 'ss' | 'park' | 'fuel' | 'regroup' | 'parc_ferme';

export interface StageItineraryItem {
  id: string;
  kind: StageItineraryItemKind;
  /** Especial existente (kind='ss'). */
  sectionId?: string;
  name: string;
}

export interface RoadbookTulipa {
  tulipa: number;
  type: TulipaType;
  section: number | null;
  totalKm: number;
  displayKm?: number;
  resetsOdometer?: boolean;
  resetOdometer?: boolean;
  isCalibrationMark?: boolean;
  aferMode?: AferMode;
  raceMilestone?: RaceMilestoneKind;
  dangerLevel?: 0 | 1 | 2 | 3;
  interKm: number;
  lat: number;
  lon: number;
  rawLat?: string;
  rawLon?: string;
  cap: number | null;
  idealTimeStr: string;
  idealTimeMs: number | null;
  speedMode?: RoadbookSpeedMode;
  avgSpeedKmh?: number | null;
  avgSpeedKmhA?: number | null;
  avgSpeedKmhB?: number | null;
  avgSpeedKmhC?: number | null;
  idealTimeMsA?: number | null;
  idealTimeMsB?: number | null;
  idealTimeMsC?: number | null;
  idealTimeStrA?: string;
  idealTimeStrB?: string;
  idealTimeStrC?: string;
  tdnMs?: number | null;
  tdnMsA?: number | null;
  tdnMsB?: number | null;
  tdnMsC?: number | null;
  sectionDurationMs?: number | null;
  sectionStartTimeMs?: number | null;
  sectionEndTimeMs?: number | null;
  notes?: string;
  imageDataUrl?: string;
  notesImageDataUrl?: string;
  imageIsComposite?: boolean;
  tulipaIcon?: TulipaIconKind;
  customTulipaSvg?: CustomTulipaVectorData;
  tulipaComposition?: TulipaComposition;
  isPc?: boolean;
  isHiddenSecretPc?: boolean;
  isAutoPc?: boolean;
  pcStageName?: string;
  pcRadiusM?: number;
  pcDiscardable?: boolean;
  pcLineAngleDeg?: number;
  routePointIndex?: number;
  distanceAlongRouteKm?: number;
  verifiedDeltaM?: number | null;
  verifiedAtIso?: string;
  stageSectionId?: string;
  stageBlockKind?: StageBlockKind;
  stageControlKind?: StageControlKind;
  chLabel?: string;
  maxSpeedZvcKmh?: number;
  altitudeM?: number | null;
}

export interface RoadbookRaceParameters {
  category?: string;
  estimatedDurationMs?: number | null;
  speedsKmh: number[];
  notesCount: number;
  sectionsCount: number;
  imagesCount: number;
  rawHeaderLines?: string[];
}

export interface RoadbookGeoWaypoint {
  id: string;
  name: string;
  description?: string;
  lat: number;
  lon: number;
  color?: string;
  folderName?: string;
}

export interface RoadbookGeoTrack {
  id: string;
  name: string;
  description?: string;
  color?: string;
  coords: Array<{ lat: number; lon: number }>;
}

export interface ParsedRoadbook {
  id?: string;
  eventName: string;
  fileName: string;
  sourceFormat?: string;
  convertedAtMs?: number;
  speedMode?: RoadbookSpeedMode;
  tulipas: RoadbookTulipa[];
  countV: number;
  countD: number;
  countN: number;
  totalKm: number;
  raceParameters?: RoadbookRaceParameters;
  geoTracks?: RoadbookGeoTrack[];
  geoWaypoints?: RoadbookGeoWaypoint[];
}

export type PassageStatus =
  | 'PASSOU'
  | 'PASSOU_ISENTO'
  | 'NAO_PASSOU'
  | 'NAO_PASSOU_ISENTO';

export interface PassageRecord {
  tulipa: number;
  type: TulipaType;
  section: number | null;
  totalKm: number;
  idealTimeStr: string;
  idealTimeMs: number | null;
  idealAbsoluteMs: number | null;
  idealHoraStr?: string;
  realHoraStr?: string;
  actualTimestampMs: number | null;
  actualLat: number | null;
  actualLon: number | null;
  actualAccuracyM: number | null;
  minDistanceM: number | null;
  diffSec: number | null;
  points: number;
  status: PassageStatus;
}

export interface SectionSummary {
  section: number | null;
  type: TulipaType;
  totalTulipas: number;
  recordedCount: number;
  points: number;
  earlySeconds: number;
  lateSeconds: number;
}

export interface PendingCandidate {
  tulipaIndex: number;
  minDistanceM: number;
  bestTimestampMs: number;
  bestLat: number;
  bestLon: number;
  bestAccuracyM: number | null;
}

export interface RallySessionConfig {
  carNumber: string;
  crewName: string;
  raceDate: string; // YYYY-MM-DD
  startTimeStr: string; // HH:MM:SS
  detectionRadiusM: number;
}

export interface CompetitorResultFile {
  id: string;
  fileName: string;
  eventName: string;
  carNumber: string;
  crewName: string;
  raceDate: string;
  startTimeStr: string;
  detectionRadiusM: number;
  recordedAt: string;
  passages: PassageRecord[];
}

export interface CompetitorSummary {
  result: CompetitorResultFile;
  totalV: number;
  recordedV: number;
  missedV: number;
  earlySecondsTotal: number;
  lateSecondsTotal: number;
  pointsFromV: number;
  missedPenaltyPoints: number;
  finalTotalPoints: number;
}

export interface PublicStandingRow {
  position: number;
  carNumber: string;
  crewName: string;
  totalV: number;
  recordedV: number;
  missedV: number;
  earlySecondsTotal: number;
  lateSecondsTotal: number;
  pointsFromV?: number;
  missedPenaltyPoints?: number;
  finalTotalPoints: number;
}

export interface PublishedStandingsSnapshot {
  slug: string;
  eventName: string;
  createdAt: string;
  publishedAtIso?: string;
  missedPenaltyPts: number;
  rows: PublicStandingRow[];
  txtReport: string;
  csvReport: string;
}

export type RallyMode = 'regularidade' | 'velocidade';

export type ActiveTab =
  | 'navegacao'
  | 'velocidade'
  | 'calculadora'
  | 'configuracoes'
  | 'apuracao';

export type RallyCategory = string;

export type TeamMemberRole = 'navigator' | 'pilot' | 'free';

export type TulipaIconKind =
  | 'start'
  | 'finish'
  | 'straight'
  | 'right'
  | 'left'
  | 'slight_right'
  | 'slight_left'
  | 'sharp_right'
  | 'sharp_left'
  | 's_right'
  | 's_left'
  | 'u_turn_right'
  | 'u_turn_left'
  | 'fork_right'
  | 'fork_left'
  | 'fork_y'
  | 'fork_asymmetric_right'
  | 'fork_asymmetric_left'
  | 't_right'
  | 't_left'
  | 't_both'
  | 'crossroads'
  | 'crossroads_x'
  | 'cross_right'
  | 'cross_left'
  | 'roundabout'
  | 'roundabout_balloon'
  | 'roundabout_1'
  | 'roundabout_2'
  | 'roundabout_3'
  | 'u_turn_balloon'
  | 'secondary_right'
  | 'secondary_left'
  | 'dual_carriageway'
  | 'bridge'
  | 'narrow_bridge'
  | 'cattle_guard'
  | 'gate'
  | 'water'
  | 'railroad'
  | 'steep_up'
  | 'steep_down'
  | 'danger'
  | 'neutral'
  | 'fia_ch'
  | 'fia_ss_start'
  | 'fia_flying_finish'
  | 'fia_stop'
  | 'fia_service_park'
  | 'fia_zvc'
  | 'fia_ambulance'
  | 'fia_chicane'
  | 'fia_parc_ferme';

export type TulipaStampIconId =
  // Categoria B — Construções e Marcos da Estrada
  | 'house'
  | 'church'
  | 'shed'
  | 'tower'
  | 'school'
  | 'pole'
  | 'pole_trafo'
  | 'bus_stop'
  | 'cemetery'
  | 'portico'
  | 'silo'
  | 'water_tank'
  | 'fuel_station'
  | 'sign'
  | 'stop_sign'
  | 'speed_60'
  | 'fence'
  // Categoria C — Natureza, Obstáculos e Alertas
  | 'tree'
  | 'trees'
  | 'araucaria'
  | 'bridge'
  | 'narrow_bridge'
  | 'cattle_guard'
  | 'double_cattle_guard'
  | 'gate'
  | 'gate_open'
  | 'gate_closed'
  | 'speed_bump'
  | 'electronic_bump'
  | 'rocks_curve'
  | 'ditch'
  | 'erosion'
  | 'step_drop'
  | 'water'
  | 'railroad'
  | 'steep_up'
  | 'steep_down'
  | 'danger_1'
  | 'danger_2'
  | 'danger_3'
  | 'skull_1'
  | 'skull_2'
  | 'skull_3';

export type TulipaBranchKind = 'alt' | 'main';
export type TulipaBranchPosition = 'before' | 'cross' | 'after';

export interface TulipaStraightBranch {
  id: string;
  kind: TulipaBranchKind;
  position: TulipaBranchPosition;
  angleDeg: number; // -165..+165 relativo ao sentido para cima (0° = cima, + = dir, - = esq)
}

export interface TulipaLayerTransform {
  x: number;
  y: number;
  rotation: number;
}

export interface TulipaStamp {
  id?: string;
  iconId: TulipaStampIconId;
  x: number; // 0..64 no viewBox da tulipa
  y: number; // 0..64 no viewBox da tulipa
  scale: number; // ex.: 0.75 (P), 1 (M), 1.35 (G)
  rotation: number; // graus (0..360)
}

export interface TulipaComposition {
  baseSymbol: TulipaIconKind;
  baseTransform?: TulipaLayerTransform;
  altTransform?: TulipaLayerTransform;
  exitAngleDeg?: number | null;
  branches?: TulipaStraightBranch[];
  customPaths?: {
    mainPath: string;
    mainStrokes?: string[];
    altPaths?: string[];
  };
  stamps: TulipaStamp[];
}

export interface CustomTulipaVectorData {
  mainPath: string;
  mainStrokes?: string[];
  altPaths?: string[];
  exitAngleDeg?: number | null;
  branches?: TulipaStraightBranch[];
  baseTransform?: TulipaLayerTransform;
  altTransform?: TulipaLayerTransform;
  badges?: Array<{
    kind: 'bridge' | 'cattle_guard' | 'danger' | 'gate' | 'water';
    x: number;
    y: number;
  }>;
}

export interface EventCheckPoint {
  id: string;
  number: number;
  stageName: string; // Ex.: 'Prova 1', 'Prova 2', 'Prova 3'
  km: number;
  lat: number;
  lon: number;
  radiusM: number; // padrão 15m
  idealTimeMs: number; // tempo ideal acumulado desde a largada (ms)
  discardable?: boolean;
  hiddenFromRoadbook?: boolean;
  sourceTulipaIndex?: number;
  label?: string;
  lineAngleDeg?: number;
}

export type TeamRegistrationStatus = 'confirmed' | 'pending' | 'rejected';

export interface TeamRegistration {
  teamId: string;
  eventId: string;
  carNumber: string;
  category: RallyCategory;
  vehicle?: string;
  /** Cidade da dupla (resultados de velocidade, formato Scorpus). */
  city?: string;
  pilotName: string;
  pilotEmail: string;
  navigatorName: string;
  navigatorEmail: string;
  startTime: string; // HH:MM:SS
  roomPin?: string;
  registrationStatus?: TeamRegistrationStatus;
}

/** Velocidade: NC = não completou, NL = não largou. */
export type StageResultStatus = 'NC' | 'NL';

export interface StageSsResult {
  /** Tempo da SS em segundos (com centésimos). */
  timeSec?: number;
  status?: StageResultStatus;
}

export interface StageTeamResult {
  teamId: string;
  /** Um item por SS, na ordem SS1..SSn. */
  ss: StageSsResult[];
  /** Penalização total em segundos (soma no tempo). */
  penaltySec?: number;
  /** Bônus total em segundos (subtrai do tempo). */
  bonusSec?: number;
  /** Status geral forçado pelo admin (senão derivado das SS). */
  status?: StageResultStatus;
}

export interface StageResultsData {
  /** Nº de SS quando não há blocos SS no evento (editável pelo admin). */
  ssCount?: number;
  entries: Record<string, StageTeamResult>;
}

export interface RallyEventStage {
  id: string;
  name: string;
  dayLabel?: string;
}

export interface RouteAnchorPoint {
  id: string;
  lat: number;
  lon: number;
  stageSectionId?: string;
  stageBlockKind?: StageBlockKind;
}

export interface RallyEvent {
  id: string;
  name: string;
  date: string; // YYYY-MM-DD
  location?: string;
  createdByEmail?: string;
  allowedEmails?: string[];
  acceptingRegistrations?: boolean;
  allowCompetitorStartTimeEdit?: boolean;
  defaultSpeedMode?: RoadbookSpeedMode;
  categorySpeedTiers?: Partial<Record<RallyCategory, SpeedTier>>;
  categoryOrder?: RallyCategory[];
  stages?: RallyEventStage[];
  roadbookId?: string;
  roadbook?: ParsedRoadbook;
  officialTrack?: Array<{ lat: number; lon: number; km: number; speedKmh?: number }>;
  officialAnchors?: RouteAnchorPoint[];
  creatorMode?: RoadbookCreatorMode;
  odometerCalibrationFactor?: number;
  stageRoadbook?: ParsedRoadbook;
  stageTrack?: Array<{
    lat: number;
    lon: number;
    km: number;
    speedKmh?: number;
    alt?: number | null;
    stageSectionId?: string;
    stageBlockKind?: StageBlockKind;
  }>;
  stageAnchors?: RouteAnchorPoint[];
  stageSections?: StageSectionHeader[];
  /** Velocidade: atraso máximo permitido por CH (min). Opcional/legado. */
  stageMaxLatenessMin?: number;
  /** Velocidade: autonomia de combustível informada (km). Opcional/legado. */
  stageFuelRangeKm?: number;
  /** Velocidade: tempos lançados manualmente pelo admin (Tempos & Resultados). */
  stageResults?: StageResultsData;
  /** Velocidade: sequência montada do itinerário (SS/apoio/reabastecimento…). */
  stageItinerarySequence?: StageItineraryItem[];
  pcs: EventCheckPoint[];
  teams: TeamRegistration[];
  createdAtIso: string;
  updatedAtIso: string;
  offlineCachedAtIso?: string;
}

export interface DataloggerTrackPoint {
  lat: number;
  lon: number;
  ts: number; // ms epoch ajustado pelo offset GPS
  odometerKm: number;
  speedKmh: number;
  accuracyM: number | null;
}

export interface PcPassageResult {
  pcId: string;
  pcNumber: number;
  stageName: string;
  km: number;
  idealTimeMs: number;
  idealClockStr: string;
  passageTimeMs: number | null;
  passageClockStr: string; // HH:MM:SS.cc ou --:--:--.--
  diffSec: number | null; // negativo = adiantado, positivo = atrasado
  signedPoints: number; // + pontos atraso, - pontos adianto, 0 zerado
  absPoints: number;
  discarded?: boolean;
  discardReason?: 'N-x' | 'N-i' | 'ceiling' | 'manual';
  status: 'PASSOU' | 'NAO_PASSOU';
  minDistanceM: number | null;
  speedKmh?: number | null;
  inPcPoints?: number; // pontos no PC
  upToPcPoints?: number; // acumulado na etapa até o PC
}

export interface DataloggerTrackSample extends DataloggerTrackPoint {
  deltaSec?: number;
}

export interface DataloggerSubmission {
  id: string;
  eventId: string;
  teamId: string;
  carNumber: string;
  category: RallyCategory;
  pilotName: string;
  pilotEmail: string;
  navigatorName: string;
  navigatorEmail: string;
  startTime: string;
  createdAtIso?: string;
  updatedAtIso?: string;
  submittedAtIso: string;
  syncedToServer: boolean;
  deviceLabel?: string;
  trackPointsCount: number;
  trackPoints?: DataloggerTrackSample[];
  pcPassages: PcPassageResult[];
  stageTotals: Record<string, number>;
  totalPoints: number;
}

