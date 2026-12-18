import type {
  RallyCategory,
  RallyEvent,
  StageResultStatus,
  StageTeamResult,
  TeamRegistration,
} from '../types/rally';

/** Categorias oficiais do rally de velocidade (sem médias A/B/C). */
export const VELOCITY_CATEGORIES: RallyCategory[] = [
  'Rally 2',
  'Rally 3',
  'Rally 4',
  'Rally 5',
  'Rally 5 Light',
  'SSV',
];

const REGULARITY_DEFAULT_CATEGORIES = ['4x4', 'graduado', 'turismo', 'novatos'];

/**
 * Categorias de um evento de velocidade. Eventos criados antes desta
 * separação podem ter gravadas as categorias de regularidade; nesse caso
 * (e só nesse) elas são trocadas pelas de velocidade, sem apagar duplas:
 * categoria de dupla existente sempre entra na lista.
 */
export function resolveVelocityCategories(
  event: Pick<RallyEvent, 'categoryOrder' | 'teams'> | null | undefined
): RallyCategory[] {
  const ordered: string[] = [];
  const seen = new Set<string>();
  const push = (raw?: string | null) => {
    const clean = (raw || '').trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      ordered.push(clean);
    }
  };
  const stored = (event?.categoryOrder || []).filter((c) => c.trim());
  const storedIsRegularityDefault =
    stored.length > 0 &&
    stored.every((c) => REGULARITY_DEFAULT_CATEGORIES.includes(c.trim().toLowerCase()));
  if (stored.length > 0 && !storedIsRegularityDefault) {
    stored.forEach(push);
  } else {
    VELOCITY_CATEGORIES.forEach(push);
  }
  (event?.teams || []).forEach((t) => push(t.category));
  return ordered;
}

/**
 * Aceita "6:58.71", "06:58.71", "6:58,71", "1:02:49.65", "00:06:58.71"
 * e segundos puros "418.71". Retorna segundos ou null se inválido.
 */
export function parseStageTime(raw: string | null | undefined): number | null {
  const text = (raw || '').trim().replace(',', '.');
  if (!text) return null;
  if (/^\d+(\.\d{1,3})?$/.test(text)) {
    const sec = Number(text);
    return Number.isFinite(sec) && sec >= 0 ? sec : null;
  }
  const match = text.match(/^(?:(\d+):)?(\d{1,3}):(\d{1,2})(?:\.(\d{1,3}))?$/);
  if (!match) return null;
  const hours = match[1] ? Number(match[1]) : 0;
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  if (seconds >= 60 || (match[1] && minutes >= 60)) return null;
  const centis = match[4] ? Number(match[4].padEnd(3, '0')) / 1000 : 0;
  return hours * 3600 + minutes * 60 + seconds + centis;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** Tempo de SS: mm:ss.cc (ou hh:mm:ss.cc acima de 1h). */
export function formatStageTime(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return '--:--.--';
  const totalCentis = Math.round(sec * 100);
  const centis = totalCentis % 100;
  const totalSec = Math.floor(totalCentis / 100);
  const s = totalSec % 60;
  const m = Math.floor(totalSec / 60) % 60;
  const h = Math.floor(totalSec / 3600);
  const base = `${pad2(m)}:${pad2(s)}.${pad2(centis)}`;
  return h > 0 ? `${pad2(h)}:${base}` : base;
}

/** Tempo total / penalização / bônus / diferenças: hh:mm:ss.cc. */
export function formatStageTotalTime(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return '--:--:--.--';
  const totalCentis = Math.round(Math.abs(sec) * 100);
  const centis = totalCentis % 100;
  const totalSec = Math.floor(totalCentis / 100);
  const s = totalSec % 60;
  const m = Math.floor(totalSec / 60) % 60;
  const h = Math.floor(totalSec / 3600);
  return `${sec < 0 ? '-' : ''}${pad2(h)}:${pad2(m)}:${pad2(s)}.${pad2(centis)}`;
}

export interface StageColumn {
  index: number;
  label: string;
  name: string;
  sectionId?: string;
}

/**
 * Colunas SS1..SSn: dos blocos SS do evento; sem blocos, do ssCount
 * editável gravado nos resultados (padrão 6, como na referência Scorpus).
 */
export function deriveStageColumns(
  event: Pick<RallyEvent, 'stageSections' | 'stageResults'> | null | undefined
): StageColumn[] {
  const ssBlocks = (event?.stageSections || []).filter((s) => s.blockKind === 'SS');
  if (ssBlocks.length > 0) {
    return ssBlocks.map((block, index) => ({
      index,
      label: `SS${index + 1}`,
      name: block.name || `SS${index + 1}`,
      sectionId: block.id,
    }));
  }
  const count = Math.max(1, Math.min(30, event?.stageResults?.ssCount || 6));
  return Array.from({ length: count }, (_, index) => ({
    index,
    label: `SS${index + 1}`,
    name: `SS${index + 1}`,
  }));
}

export interface StageStandingRow {
  team: TeamRegistration;
  entry: StageTeamResult | undefined;
  /** Tempo por SS em segundos (null = sem tempo). */
  ssTimesSec: Array<number | null>;
  ssStatus: Array<StageResultStatus | null>;
  penaltySec: number;
  bonusSec: number;
  /** Soma SS + penalização - bônus; null se não completou. */
  totalSec: number | null;
  status: StageResultStatus | null;
  position: number | null;
  diffPrevSec: number | null;
  diffLeaderSec: number | null;
}

export interface StageCategoryStandings {
  category: RallyCategory;
  rows: StageStandingRow[];
}

function computeRow(
  team: TeamRegistration,
  entry: StageTeamResult | undefined,
  ssCount: number
): StageStandingRow {
  const ssTimesSec: Array<number | null> = [];
  const ssStatus: Array<StageResultStatus | null> = [];
  for (let i = 0; i < ssCount; i += 1) {
    const item = entry?.ss?.[i];
    ssTimesSec.push(typeof item?.timeSec === 'number' ? item.timeSec : null);
    ssStatus.push(item?.status || null);
  }
  const penaltySec = entry?.penaltySec || 0;
  const bonusSec = entry?.bonusSec || 0;
  const hasAnyTime = ssTimesSec.some((t) => t !== null);
  const complete = ssTimesSec.every((t) => t !== null) && ssStatus.every((s) => !s);

  let status: StageResultStatus | null = entry?.status || null;
  if (!status && !complete) {
    if (!hasAnyTime && ssStatus.some((s) => s === 'NL')) status = 'NL';
    else if (hasAnyTime || ssStatus.some((s) => s === 'NC')) status = 'NC';
    else if (entry && (penaltySec || bonusSec)) status = 'NC';
  }
  const totalSec =
    complete && !status
      ? ssTimesSec.reduce((acc: number, t) => acc + (t || 0), 0) + penaltySec - bonusSec
      : null;
  return {
    team,
    entry,
    ssTimesSec,
    ssStatus,
    penaltySec,
    bonusSec,
    totalSec,
    status: totalSec !== null ? null : status,
    position: null,
    diffPrevSec: null,
    diffLeaderSec: null,
  };
}

/**
 * Classificação por categoria no formato Scorpus: classificados por tempo
 * total crescente (com dif. anterior e dif. 1º), depois NC, depois NL.
 * Só duplas confirmadas entram.
 */
export function computeStageStandings(
  event: Pick<RallyEvent, 'categoryOrder' | 'teams' | 'stageSections' | 'stageResults'>,
  confirmedTeams: TeamRegistration[]
): StageCategoryStandings[] {
  const columns = deriveStageColumns(event);
  const categories = resolveVelocityCategories({ ...event, teams: confirmedTeams });
  return categories
    .map((category) => {
      const rows = confirmedTeams
        .filter((t) => t.category === category)
        .map((team) =>
          computeRow(team, event.stageResults?.entries?.[team.teamId], columns.length)
        );
      const finishers = rows
        .filter((r) => r.totalSec !== null)
        .sort((a, b) => (a.totalSec || 0) - (b.totalSec || 0));
      const nc = rows.filter((r) => r.totalSec === null && r.status === 'NC');
      const nl = rows.filter((r) => r.totalSec === null && r.status === 'NL');
      const noResult = rows.filter((r) => r.totalSec === null && !r.status);
      finishers.forEach((row, idx) => {
        row.position = idx + 1;
        row.diffLeaderSec = (row.totalSec || 0) - (finishers[0].totalSec || 0);
        row.diffPrevSec =
          idx === 0 ? 0 : (row.totalSec || 0) - (finishers[idx - 1].totalSec || 0);
      });
      return { category, rows: [...finishers, ...nc, ...nl, ...noResult] };
    })
    .filter((group) => group.rows.length > 0);
}
