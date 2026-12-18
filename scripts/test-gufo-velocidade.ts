import assert from 'node:assert/strict';
import { countEventsByType, filterEventsByType, getEventType } from '../src/utils/eventType';
import { detectOsmNodeJunctionHints, generateAutoReferencesFromRoute } from '../src/utils/rallyEngine';

import {
  buildStageItinerary,
  computeAverageKmh,
  formatClockMinutes,
  parseClockToMinutes,
  parseDurationToMinutes,
} from '../src/utils/stageItinerary';
import {
  createStandardStageSectionTemplate,
  duplicateStageSection,
  getStageControlBadgeLabel,
  validateStageRoadbookIntegrity,
  type StageTrackPoint,
} from '../src/utils/stageRoadbook';
import type { RallyEvent, RoadbookTulipa, StageSectionHeader, TeamRegistration } from '../src/types/rally';
import {
  computeStageStandings,
  deriveStageColumns,
  formatStageTime,
  formatStageTotalTime,
  parseStageTime,
  resolveVelocityCategories,
  VELOCITY_CATEGORIES,
} from '../src/utils/stageResults';

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

function tulipa(partial: Partial<RoadbookTulipa>): RoadbookTulipa {
  return {
    tulipa: 1,
    type: 'V',
    section: 1,
    totalKm: 0,
    interKm: 0,
    lat: -28.7,
    lon: -51.6,
    cap: 0,
    idealTimeStr: '0:00:00.00',
    idealTimeMs: 0,
    ...partial,
  };
}

function section(partial: Partial<StageSectionHeader>): StageSectionHeader {
  return {
    id: 'sec',
    blockKind: 'DESL',
    name: 'Trecho',
    dayLabel: 'Dia 1',
    sectionLabel: 'Seção 1',
    firstCarIdealTime: '08:00',
    idealDurationStr: '00:25',
    timeAllowedStr: '00:35',
    ...partial,
  };
}

check('getEventType: legado sem creatorMode é regularidade', () => {
  assert.equal(getEventType({}), 'regularidade');
  assert.equal(getEventType({ creatorMode: undefined }), 'regularidade');
  assert.equal(getEventType({ creatorMode: 'velocidade' }), 'velocidade');
  const events = [{}, { creatorMode: 'velocidade' as const }, { creatorMode: 'regularidade' as const }];
  assert.deepEqual(countEventsByType(events), { todos: 3, regularidade: 2, velocidade: 1 });
  assert.equal(filterEventsByType(events, 'velocidade').length, 1);
});

check('duração, relógio e média', () => {
  assert.equal(parseDurationToMinutes('00:35'), 35);
  assert.equal(parseDurationToMinutes('01:30'), 90);
  assert.equal(parseDurationToMinutes('35min'), 35);
  assert.equal(parseDurationToMinutes(''), null);
  assert.equal(parseClockToMinutes('08:18'), 498);
  assert.equal(formatClockMinutes(498), '08:18');
  assert.equal(computeAverageKmh(24.14, 30), 48.28);
  assert.equal(computeAverageKmh(10.48, 18), 34.93);
});

check('itinerário com exemplo do vídeo (SS Paludo 8,28 km em seção de 24,14 km/30 min)', () => {
  const sections = [
    section({
      id: 'desl1',
      blockKind: 'DESL',
      name: 'Parque de Serviços → SS Paludo',
      firstCarIdealTime: '08:00',
      timeAllowedStr: '00:18',
      chCode: 'CH 1',
    }),
    section({
      id: 'ss1',
      blockKind: 'SS',
      name: 'SS Paludo',
      firstCarIdealTime: '09:99',
      timeAllowedStr: '00:30',
    }),
  ];
  const tulipas = [
    tulipa({ tulipa: 1, totalKm: 0, stageSectionId: 'desl1', stageControlKind: 'service_park' }),
    tulipa({ tulipa: 2, totalKm: 10.48, stageSectionId: 'desl1', stageControlKind: 'ch', chLabel: 'CH 1' }),
    tulipa({ tulipa: 3, totalKm: 10.48, stageSectionId: 'ss1', stageControlKind: 'ch', chLabel: 'CH 1' }),
    tulipa({ tulipa: 4, totalKm: 15.48, stageSectionId: 'ss1', stageControlKind: 'ss_start' }),
    tulipa({ tulipa: 5, totalKm: 15.6, stageSectionId: 'ss1', stageControlKind: 'ambulance' }),
    tulipa({ tulipa: 6, totalKm: 23.76, stageSectionId: 'ss1', stageControlKind: 'flying_finish' }),
    tulipa({ tulipa: 7, totalKm: 24.5, stageSectionId: 'ss1', stageControlKind: 'chicane' }),
    tulipa({ tulipa: 8, totalKm: 34.62, stageSectionId: 'ss1', stageControlKind: 'stop' }),
  ];
  const itinerary = buildStageItinerary({ sections, tulipas, maxLatenessMin: 15, fuelRangeKm: 50 });
  assert.equal(itinerary.rows[0].totalKm, 10.48);
  assert.equal(itinerary.rows[0].averageKmh, 34.93);
  assert.equal(itinerary.rows[0].firstCarTime, '08:00');
  assert.equal(itinerary.rows[1].totalKm, 24.14);
  assert.equal(itinerary.rows[1].peKm, 8.28);
  assert.equal(itinerary.rows[1].liaisonKm, 15.86);
  assert.equal(itinerary.rows[1].averageKmh, 48.28);
  assert.equal(itinerary.rows[1].firstCarTime, '08:18');
  assert.equal(itinerary.totals.peKm, 8.28);
  assert.equal(itinerary.totals.liaisonKm, 26.34);
  assert.equal(itinerary.totals.totalKm, 34.62);
});

check('modelo padrão de seção só acrescenta blocos', () => {
  const existing = [section({ id: 'old', name: 'Deslocamento 1' })];
  const template = createStandardStageSectionTemplate(existing, 'teste');
  assert.equal(template.length, 5);
  assert.deepEqual(
    template.map((item) => item.blockKind),
    ['PARK', 'DESL', 'SS', 'REAGR', 'PARK']
  );
  assert.equal(template[4].name, 'Parque Fechado');
  assert.equal(existing.length, 1);
});

check('duplicar SS desloca referências e track seguintes', () => {
  const sections = [
    section({ id: 'ss1', blockKind: 'SS', name: 'SS Paludo', timeAllowedStr: '00:30' }),
    section({ id: 'desl2', blockKind: 'DESL', name: 'Deslocamento 2', chCode: 'CH 2' }),
  ];
  const tulipas = [
    tulipa({ tulipa: 1, totalKm: 0, stageSectionId: 'ss1', stageControlKind: 'ch', routePointIndex: 0 }),
    tulipa({ tulipa: 2, totalKm: 5, stageSectionId: 'ss1', stageControlKind: 'ss_start', routePointIndex: 1 }),
    tulipa({ tulipa: 3, totalKm: 13.28, stageSectionId: 'ss1', stageControlKind: 'flying_finish', routePointIndex: 2 }),
    tulipa({ tulipa: 4, totalKm: 24.14, stageSectionId: 'ss1', stageControlKind: 'stop', routePointIndex: 3 }),
    tulipa({ tulipa: 5, totalKm: 30, stageSectionId: 'desl2', stageControlKind: 'ch', routePointIndex: 4 }),
  ];
  const track: StageTrackPoint[] = [
    { lat: -28.7, lon: -51.6, km: 0, stageSectionId: 'ss1', stageBlockKind: 'SS' },
    { lat: -28.71, lon: -51.61, km: 5, stageSectionId: 'ss1', stageBlockKind: 'SS' },
    { lat: -28.72, lon: -51.62, km: 13.28, stageSectionId: 'ss1', stageBlockKind: 'SS' },
    { lat: -28.73, lon: -51.63, km: 24.14, stageSectionId: 'ss1', stageBlockKind: 'SS' },
    { lat: -28.74, lon: -51.64, km: 30, stageSectionId: 'desl2', stageBlockKind: 'DESL' },
  ];
  const result = duplicateStageSection({
    sections,
    tulipas,
    track,
    sectionId: 'ss1',
    idSeed: 'teste',
  });
  assert.equal(result.shiftKm, 24.14);
  assert.equal(result.sections.length, 3);
  assert.equal(result.sections[1].name, 'SS Paludo 2');
  const copiedStart = result.tulipas.find(
    (row) => row.stageSectionId === result.newSectionId && row.stageControlKind === 'ss_start'
  );
  assert.equal(copiedStart?.totalKm, 29.14);
  assert.equal(copiedStart?.routePointIndex, 5);
  const following = result.tulipas.find((row) => row.stageSectionId === 'desl2');
  assert.equal(following?.totalKm, 54.14);
  assert.equal(following?.routePointIndex, 8);
  assert.equal(result.track[result.track.length - 1].km, 54.14);
});

check('validação: ambulância e chicane', () => {
  const sections = [section({ id: 'ss1', blockKind: 'SS', name: 'SS Paludo', timeAllowedStr: '00:30' })];
  const base = [
    tulipa({ tulipa: 1, totalKm: 0, stageSectionId: 'ss1', stageControlKind: 'ss_start' }),
    tulipa({ tulipa: 2, totalKm: 8.28, stageSectionId: 'ss1', stageControlKind: 'flying_finish' }),
    tulipa({ tulipa: 3, totalKm: 9, stageSectionId: 'ss1', stageControlKind: 'stop' }),
  ];
  const missing = validateStageRoadbookIntegrity(base, sections);
  assert.ok(missing.some((issue) => issue.id.includes('no_ambulance') && issue.severity === 'warning'));
  assert.ok(missing.some((issue) => issue.id.includes('no_chicane') && issue.severity === 'warning'));

  const complete = [
    base[0],
    tulipa({ tulipa: 2, totalKm: 0.2, stageSectionId: 'ss1', stageControlKind: 'ambulance' }),
    base[1],
    tulipa({ tulipa: 4, totalKm: 8.6, stageSectionId: 'ss1', stageControlKind: 'chicane' }),
    base[2],
  ];
  const ok = validateStageRoadbookIntegrity(complete, sections);
  assert.ok(!ok.some((issue) => issue.id.includes('ambulance') || issue.id.includes('chicane')));

  const wrongOrder = [...complete, tulipa({ tulipa: 6, totalKm: 9.5, stageSectionId: 'ss1', stageControlKind: 'chicane' })]
    .filter((row) => row.totalKm !== 8.6);
  const wrong = validateStageRoadbookIntegrity(wrongOrder, sections);
  assert.ok(wrong.some((issue) => issue.id.includes('chicane_after_stop') && issue.severity === 'error'));
  assert.equal(getStageControlBadgeLabel('ambulance'), 'AMBULÂNCIA');
  assert.equal(getStageControlBadgeLabel('chicane'), 'CHICANE');
  assert.equal(getStageControlBadgeLabel('parc_ferme'), 'PARQUE FECHADO');
});


check('validação: pendências na ordem com destino do ajuste', () => {
  const sections = [
    section({ id: 'd1', blockKind: 'DESL', name: 'Deslocamento 1', timeAllowedStr: '00:35' }),
    section({ id: 'ss1', blockKind: 'SS', name: 'SS Infovia', timeAllowedStr: '00:30' }),
    section({ id: 'd2', blockKind: 'DESL', name: 'Deslocamento 2', timeAllowedStr: '00:35' }),
    section({ id: 'ss2', blockKind: 'SS', name: 'Sicredi', timeAllowedStr: '00:30' }),
  ];
  const rows = [
    tulipa({ tulipa: 1, totalKm: 0, stageSectionId: 'd1', stageControlKind: 'service_park' }),
    tulipa({ tulipa: 2, totalKm: 20.35, stageSectionId: 'd1' }),
    tulipa({ tulipa: 3, totalKm: 20.4, stageSectionId: 'ss1' }),
    tulipa({ tulipa: 4, totalKm: 28.9, stageSectionId: 'ss1', stageControlKind: 'flying_finish' }),
    tulipa({ tulipa: 5, totalKm: 29, stageSectionId: 'd2' }),
    tulipa({ tulipa: 6, totalKm: 35.5, stageSectionId: 'd2' }),
    tulipa({ tulipa: 7, totalKm: 35.6, stageSectionId: 'ss2' }),
    tulipa({ tulipa: 8, totalKm: 58.13, stageSectionId: 'ss2' }),
  ];
  const issues = validateStageRoadbookIntegrity(rows, sections);
  assert.deepEqual(
    issues.map((i) => i.fixControlKind),
    ['ch', 'ss_start', 'stop', 'ch', 'ss_start', 'flying_finish']
  );
  assert.equal(issues[0].anchorKm, 20.35);
  assert.equal(issues[1].anchorKm, 20.4);
  assert.ok(issues.every((i) => i.fixLabel && typeof i.anchorKm === 'number'));
});


check('tempos SS: parse e formato mm:ss.cc / hh:mm:ss.cc', () => {
  assert.equal(parseStageTime('6:58.71'), 418.71);
  assert.equal(parseStageTime('06:58,71'), 418.71);
  assert.equal(parseStageTime('1:02:49.65'), 3769.65);
  assert.equal(parseStageTime('00:06:58.71'), 418.71);
  assert.equal(parseStageTime(''), null);
  assert.equal(parseStageTime('abc'), null);
  assert.equal(parseStageTime('6:75.00'), null);
  assert.equal(formatStageTime(418.71), '06:58.71');
  assert.equal(formatStageTime(3769.65), '01:02:49.65');
  assert.equal(formatStageTotalTime(3769.65), '01:02:49.65');
  assert.equal(formatStageTotalTime(418.71), '00:06:58.71');
});

function team(partial: Partial<TeamRegistration>): TeamRegistration {
  return {
    teamId: 't1', eventId: 'ev1', carNumber: '22', category: 'Rally 2',
    pilotName: 'Piloto', pilotEmail: '', navigatorName: 'Nav', navigatorEmail: '',
    startTime: '08:00:00', registrationStatus: 'confirmed', ...partial,
  };
}

check('categorias velocidade sem médias e legado regularidade trocado', () => {
  assert.deepEqual(VELOCITY_CATEGORIES, ['Rally 2', 'Rally 3', 'Rally 4', 'Rally 5', 'Rally 5 Light', 'SSV']);
  assert.deepEqual(
    resolveVelocityCategories({ categoryOrder: ['4x4', 'Graduado', 'Turismo', 'Novatos'], teams: [] }),
    VELOCITY_CATEGORIES
  );
  assert.deepEqual(
    resolveVelocityCategories({ categoryOrder: ['Rally 4'], teams: [team({ category: 'SSV' })] }),
    ['Rally 4', 'SSV']
  );
});

check('colunas SS dos blocos ou ssCount editável', () => {
  const fromBlocks = deriveStageColumns({
    stageSections: [
      section({ id: 'd1', blockKind: 'DESL', name: 'Deslocamento 1' }),
      section({ id: 's1', blockKind: 'SS', name: 'SS Paludo' }),
      section({ id: 's2', blockKind: 'SS', name: 'SS Sicredi' }),
    ],
  });
  assert.deepEqual(fromBlocks.map((c) => c.label), ['SS1', 'SS2']);
  assert.equal(fromBlocks[0].name, 'SS Paludo');
  assert.equal(deriveStageColumns({ stageResults: { ssCount: 4, entries: {} } }).length, 4);
  assert.equal(deriveStageColumns({}).length, 6);
});

check('resultados Scorpus: soma, penalização, bônus, diffs, NC/NL', () => {
  const teams = [
    team({ teamId: 'a', carNumber: '22', category: 'Rally 5 Light' }),
    team({ teamId: 'b', carNumber: '67', category: 'Rally 5 Light' }),
    team({ teamId: 'c', carNumber: '50', category: 'Rally 5 Light' }),
    team({ teamId: 'd', carNumber: '98', category: 'SSV' }),
  ];
  const event = {
    categoryOrder: [...VELOCITY_CATEGORIES],
    teams,
    stageSections: [],
    stageResults: {
      ssCount: 2,
      entries: {
        a: { teamId: 'a', ss: [{ timeSec: 450.41 }, { timeSec: 820.23 }], penaltySec: 10, bonusSec: 5 },
        b: { teamId: 'b', ss: [{ timeSec: 440.16 }, { timeSec: 820.36 }] },
        c: { teamId: 'c', ss: [{ timeSec: 506.34 }, { status: 'NC' as const }] },
        d: { teamId: 'd', ss: [{ status: 'NL' as const }, { status: 'NL' as const }] },
      },
    },
  } as Pick<RallyEvent, 'categoryOrder' | 'teams' | 'stageSections' | 'stageResults'>;
  const standings = computeStageStandings(event, teams);
  const light = standings.find((g) => g.category === 'Rally 5 Light');
  assert.ok(light);
  assert.equal(light.rows[0].team.teamId, 'b');
  assert.equal(light.rows[0].position, 1);
  assert.equal(light.rows[0].totalSec, 1260.52);
  assert.equal(light.rows[1].team.teamId, 'a');
  assert.equal(light.rows[1].totalSec, 1275.64);
  assert.ok(Math.abs((light.rows[1].diffPrevSec || 0) - 15.12) < 0.001);
  assert.ok(Math.abs((light.rows[1].diffLeaderSec || 0) - 15.12) < 0.001);
  assert.equal(light.rows[2].status, 'NC');
  assert.equal(light.rows[2].position, null);
  const ssv = standings.find((g) => g.category === 'SSV');
  assert.equal(ssv?.rows[0].status, 'NL');
});

import { buildBendReferences, deriveGuidedNextStep } from '../src/utils/stageGuidedFlow';

check('fluxo guiado: Parque→Largada→Chegada→Largada→volta ao parque', () => {
  const park = tulipa({ totalKm: 0, stageControlKind: 'service_park' });
  const start1 = tulipa({ totalKm: 5, stageControlKind: 'ss_start' });
  const finish1 = tulipa({ totalKm: 15, stageControlKind: 'flying_finish' });
  const start2 = tulipa({ totalKm: 20, stageControlKind: 'ss_start' });
  const finish2 = tulipa({ totalKm: 32, stageControlKind: 'flying_finish' });
  const midPark = tulipa({ totalKm: 36, stageControlKind: 'service_park', notes: 'PARQUE DE APOIO' });
  const back = tulipa({ totalKm: 40, stageControlKind: 'service_park', notes: 'PARQUE DE APOIO (CHEGADA)' });

  let step = deriveGuidedNextStep([]);
  assert.equal(step.kind, 'service_park');
  step = deriveGuidedNextStep([park]);
  assert.equal(step.kind, 'ss_start');
  assert.equal(step.ssNumber, 1);
  assert.equal(step.legBlockKind, 'DESL');
  assert.equal(step.canReturnToPark, false);
  step = deriveGuidedNextStep([park, start1]);
  assert.equal(step.kind, 'flying_finish');
  assert.equal(step.legBlockKind, 'SS');
  step = deriveGuidedNextStep([park, start1, finish1]);
  assert.equal(step.kind, 'ss_start');
  assert.equal(step.ssNumber, 2);
  assert.equal(step.legBlockKind, 'DESL');
  assert.equal(step.canReturnToPark, true);
  step = deriveGuidedNextStep([park, start1, finish1, start2, finish2]);
  assert.equal(step.ssNumber, 3);
  assert.equal(step.canReturnToPark, true);
  step = deriveGuidedNextStep([park, start1, finish1, midPark]);
  assert.equal(step.finished, false);
  assert.equal(step.kind, 'ss_start');
  assert.equal(step.ssNumber, 2);
  step = deriveGuidedNextStep([park, start1, finish1, back]);
  assert.equal(step.finished, true);
});

check('referências por curvas quando OSM não traz cruzamentos', () => {
  const track: StageTrackPoint[] = [
    { lat: -27.67, lon: -52.35, km: 0 },
    { lat: -27.66, lon: -52.35, km: 1.11 },
    { lat: -27.66, lon: -52.34, km: 2.1 },
    { lat: -27.65, lon: -52.34, km: 3.21 },
  ];
  const refs = buildBendReferences(track);
  assert.ok(refs.length >= 2);
  assert.ok(refs.every((r) => r.totalKm > 0.15 && r.totalKm < 3.06));
});

import { computeSequenceRows, sequenceToItineraryBlocks } from '../src/utils/stageItinerarySequence';

check('sequência do itinerário: SS, apoio, SS repetida com deslocamentos', () => {
  const sections = [
    section({ id: 'ss1', blockKind: 'SS', name: 'SS Paludo', timeAllowedStr: '00:30' }),
    section({ id: 'ss2', blockKind: 'SS', name: 'SS Sicredi', timeAllowedStr: '00:30' }),
  ];
  const tulipas = [
    tulipa({ totalKm: 0, lat: -27.67, lon: -52.35, stageSectionId: 'ss1', stageControlKind: 'ss_start' }),
    tulipa({ totalKm: 8.28, lat: -27.60, lon: -52.30, stageSectionId: 'ss1', stageControlKind: 'flying_finish' }),
    tulipa({ totalKm: 20, lat: -27.58, lon: -52.28, stageSectionId: 'ss2', stageControlKind: 'ss_start' }),
    tulipa({ totalKm: 36.2, lat: -27.50, lon: -52.20, stageSectionId: 'ss2', stageControlKind: 'flying_finish' }),
  ];
  const park = { lat: -27.67286, lon: -52.3512 };
  const seq = [
    { id: '1', kind: 'ss' as const, sectionId: 'ss1', name: 'SS Paludo' },
    { id: '2', kind: 'ss' as const, sectionId: 'ss2', name: 'SS Sicredi' },
    { id: '3', kind: 'park' as const, name: 'Parque de Apoio' },
    { id: '4', kind: 'ss' as const, sectionId: 'ss1', name: 'SS Paludo' },
    { id: '5', kind: 'fuel' as const, name: 'Reabastecimento' },
    { id: '6', kind: 'parc_ferme' as const, name: 'Parque Fechado' },
  ];
  const { rows, peKm, liaisonKm, totalKm } = computeSequenceRows(seq, sections, tulipas, park);
  assert.equal(rows.length, 6);
  assert.equal(peKm, 32.76);
  assert.ok(liaisonKm > 0);
  assert.equal(totalKm, Number((peKm + liaisonKm).toFixed(3)));
  const blocks = sequenceToItineraryBlocks(seq, sections, tulipas, park);
  const itin = buildStageItinerary({ sections: blocks.sections, tulipas: blocks.tulipas, track: blocks.track });
  assert.ok(itin.rows.some((r) => r.name === 'SS Paludo' && r.peKm === 8.28));
  assert.ok(Math.abs(itin.totals.peKm - 32.76) < 0.01);
  assert.ok(itin.totals.totalKm > itin.totals.peKm);
});

check('toda entrada/cruzamento urbano gera referência (grade Paulo Bento)', () => {
  // Rota urbana em L: leste 800 m, depois norte 800 m; cruzamentos a cada 100 m.
  const lat0 = -27.673, lon0 = -52.350;
  const dLat = 100 / 111320, dLon = 100 / (111320 * Math.cos(lat0 * Math.PI / 180));
  const track = [];
  for (let i = 0; i <= 8; i++) track.push({ lat: lat0, lon: lon0 + i * dLon, km: i * 0.1 });
  for (let i = 1; i <= 8; i++) track.push({ lat: lat0 + i * dLat, lon: lon0 + 8 * dLon, km: 0.8 + i * 0.1 });
  const hints = [];
  for (let i = 1; i < 8; i++) hints.push({ lat: lat0, lon: lon0 + i * dLon, km: i * 0.1, inBearingDeg: 90, outBearingDeg: 90, roadNames: [`Rua ${i}`], wayBearingsDeg: [270, 90, 0, 180] });
  hints.push({ lat: lat0, lon: lon0 + 8 * dLon, km: 0.8, inBearingDeg: 90, outBearingDeg: 0, roadNames: ['ERS-211'], wayBearingsDeg: [270, 0, 90] });
  for (let i = 1; i < 8; i++) hints.push({ lat: lat0 + i * dLat, lon: lon0 + 8 * dLon, km: 0.8 + i * 0.1, inBearingDeg: 0, outBearingDeg: 0, roadNames: [`Travessa ${i}`], wayBearingsDeg: [180, 0, 90, 270] });
  const res = generateAutoReferencesFromRoute(track as never, [], {
    speedMode: 'single', avgSpeedKmh: 40, osmIntersections: hints, osmAvailable: true,
  } as never);
  // 15 cruzamentos + largada + fim
  assert.equal(res.osmIntersectionsUsed, 15);
  assert.equal(res.tulipas.length, 17);
  const bends = buildBendReferences(track as never, { minTurnDeg: 45, minSpacingM: 60 });
  assert.ok(bends.length >= 1 && Math.abs(bends[0].totalKm - 0.8) < 0.05);
});

check('nó OSM: em frente cruzando rua + dobrar com nome da via', () => {
  // Grade tipo Paulo Bento: rota leste pela Rua São Paulo cruzando Rua Bento
  // Gonçalves e Avenida Irmãs Consolata (segue em frente), depois dobra à
  // esquerda (norte) na ERS-211.
  const lat0 = -27.673, lon0 = -52.350;
  const dLat = 100 / 111320, dLon = 100 / (111320 * Math.cos(lat0 * Math.PI / 180));
  const nodes = new Map<number, { lat: number; lon: number }>();
  const nodeId = (x: number, y: number) => (y + 2) * 100 + (x + 2);
  for (let x = -1; x <= 4; x++) for (let y = -1; y <= 3; y++) {
    nodes.set(nodeId(x, y), { lat: lat0 + y * dLat, lon: lon0 + x * dLon });
  }
  const ways = [
    { id: 1, name: 'Rua São Paulo', nodes: [-1, 0, 1, 2, 3, 4].map((x) => nodeId(x, 0)) },
    { id: 2, name: 'Rua Bento Gonçalves', nodes: [-1, 0, 1].map((y) => nodeId(1, y)) },
    { id: 3, name: 'Avenida Irmãs Consolata', nodes: [-1, 0, 1].map((y) => nodeId(2, y)) },
    { id: 4, name: 'ERS-211', nodes: [-1, 0, 1, 2, 3].map((y) => nodeId(3, y)) },
  ];
  const track = [
    { lat: lat0, lon: lon0, km: 0 },
    { lat: lat0, lon: lon0 + dLon, km: 0.1 },
    { lat: lat0, lon: lon0 + 2 * dLon, km: 0.2 },
    { lat: lat0, lon: lon0 + 3 * dLon, km: 0.3 },
    { lat: lat0 + dLat, lon: lon0 + 3 * dLon, km: 0.4 },
    { lat: lat0 + 2 * dLat, lon: lon0 + 3 * dLon, km: 0.5 },
  ];
  const hints = detectOsmNodeJunctionHints(track as never, ways, nodes);
  assert.equal(hints.length, 3);
  assert.equal(hints[0].exitRoadName, 'Rua São Paulo');
  assert.deepEqual(hints[0].crossingRoadNames, ['Rua Bento Gonçalves']);
  assert.equal(hints[1].exitRoadName, 'Rua São Paulo');
  assert.deepEqual(hints[1].crossingRoadNames, ['Avenida Irmãs Consolata']);
  assert.equal(hints[2].exitRoadName, 'ERS-211');
  assert.equal(hints[2].entryRoadName, 'Rua São Paulo');

  const res = generateAutoReferencesFromRoute(track as never, [], {
    speedMode: 'single', avgSpeedKmh: 40, osmIntersections: hints, osmAvailable: true,
  } as never);
  const notes = res.tulipas.map((t) => t.notes);
  assert.ok(notes.includes('Em frente na Rua São Paulo · cruza Rua Bento Gonçalves'), notes.join(' | '));
  assert.ok(notes.includes('Em frente na Rua São Paulo · cruza Avenida Irmãs Consolata'), notes.join(' | '));
  assert.ok(notes.some((n) => n?.startsWith('Dobrar à esquerda na ERS-211')), notes.join(' | '));
});

console.log(`\n${passed} testes passaram.`);
