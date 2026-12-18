import type { RallyEvent, RoadbookCreatorMode } from '../types/rally';

export type EventTypeFilter = 'todos' | RoadbookCreatorMode;

/**
 * Tipo oficial do evento. Eventos legados (sem creatorMode gravado)
 * continuam sendo tratados como Regularidade, sem apagar nem converter dados.
 */
export function getEventType(
  event: Pick<RallyEvent, 'creatorMode'> | null | undefined
): RoadbookCreatorMode {
  return event?.creatorMode === 'velocidade' ? 'velocidade' : 'regularidade';
}

export function isVelocityEvent(
  event: Pick<RallyEvent, 'creatorMode'> | null | undefined
): boolean {
  return getEventType(event) === 'velocidade';
}

export function isRegularityEvent(
  event: Pick<RallyEvent, 'creatorMode'> | null | undefined
): boolean {
  return getEventType(event) === 'regularidade';
}

export function getEventTypeLabel(type: RoadbookCreatorMode): string {
  return type === 'velocidade' ? 'Velocidade' : 'Regularidade';
}

export function getEventTypeFullLabel(type: RoadbookCreatorMode): string {
  return type === 'velocidade'
    ? 'Rally de Velocidade · Stage & Road (CBA/FIA)'
    : 'Rally de Regularidade · TSD Brasil';
}

export function getEventTypeShortBadge(type: RoadbookCreatorMode): string {
  return type === 'velocidade' ? 'VEL' : 'REG';
}

export function filterEventsByType<T extends Pick<RallyEvent, 'creatorMode'>>(
  events: T[],
  filter: EventTypeFilter
): T[] {
  if (filter === 'todos') return events;
  return events.filter((event) => getEventType(event) === filter);
}

export function countEventsByType<T extends Pick<RallyEvent, 'creatorMode'>>(
  events: T[]
): Record<EventTypeFilter, number> {
  return {
    todos: events.length,
    regularidade: events.filter((event) => getEventType(event) === 'regularidade').length,
    velocidade: events.filter((event) => getEventType(event) === 'velocidade').length,
  };
}

/** Referências do livro que vale para o tipo do evento (sem misturar os modos). */
export function getEventRoadbookTulipas(event: RallyEvent | null | undefined) {
  if (!event) return [];
  return isVelocityEvent(event)
    ? event.stageRoadbook?.tulipas || []
    : event.roadbook?.tulipas || [];
}

export function getEventRoadbookTotalKm(event: RallyEvent | null | undefined): number {
  if (!event) return 0;
  const book = isVelocityEvent(event) ? event.stageRoadbook : event.roadbook;
  if (typeof book?.totalKm === 'number' && Number.isFinite(book.totalKm)) return book.totalKm;
  const tulipas = getEventRoadbookTulipas(event);
  return tulipas.length > 0 ? tulipas[tulipas.length - 1].totalKm || 0 : 0;
}
