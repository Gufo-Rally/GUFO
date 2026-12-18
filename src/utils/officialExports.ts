import React from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { jsPDF } from 'jspdf';
import JSZip from 'jszip';
import type {
  DataloggerSubmission,
  ParsedRoadbook,
  RallyCategory,
  RallyEvent,
  RoadbookCreatorMode,
  RoadbookSpeedMode,
  RoadbookTulipa,
  StageSectionHeader,
  TeamRegistration,
} from '../types/rally';
import { TulipaDiagram, inferTulipaIconFromRow } from '../components/TulipaDiagram';
import { normalizeDataloggerSubmissionCba } from './dataloggerEngine';
import {
  calculateRoadbookIdealTimes,
  formatElapsedMs,
  formatIdealSingleHourCentisMs,
  formatTdnDurationLabel,
  getAferBannerLabel,
  getRaceMilestoneLabel,
  getTulipaTdnMsForTier,
  resolveEventCategories,
  resolveTulipaAferMode,
  roadbookSupportsAbcSpeeds,
} from './rallyEngine';
import { parseNavigationBuffer } from './roadbookFormats';
import {
  buildColoredStageKmlXml,
  buildOpenRallyGpxXml,
  formatCapDeg,
  getStageControlBadgeLabel,
  recalculateStageRoadbook,
  type StageTrackPoint,
} from './stageRoadbook';
import {
  buildStageItinerary,
  buildStageItineraryFromEvent,
  formatDurationMinutes,
  type StageItinerary,
} from './stageItinerary';
import {
  computeStageStandings,
  deriveStageColumns,
  formatStageTime,
  formatStageTotalTime,
} from './stageResults';
import { isTeamConfirmed } from './rallyEventsStorage';

export interface PitstopEventPackageV1 {
  format: 'pitstop-event-v1';
  version: 1;
  exportedAtIso: string;
  event: RallyEvent;
}

export type UniversalRaceImportResult =
  | { kind: 'event_package'; event: RallyEvent }
  | { kind: 'roadbook'; roadbook: ParsedRoadbook };

function sanitizeFileSlug(raw: string): string {
  return (
    raw
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 60) || 'pitstop_rally'
  );
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export async function saveOrShareGeneratedFile(opts: {
  filename: string;
  mimeType: string;
  data: Uint8Array | string;
  shareTitle?: string;
}): Promise<void> {
  const bytes =
    typeof opts.data === 'string'
      ? new TextEncoder().encode(opts.data)
      : opts.data;

  if (Capacitor.isNativePlatform()) {
    try {
      const base64 = uint8ArrayToBase64(bytes);
      const written = await Filesystem.writeFile({
        path: opts.filename,
        data: base64,
        directory: Directory.Cache,
        recursive: true,
      });
      await Share.share({
        title: opts.shareTitle || opts.filename,
        text: `${opts.shareTitle || opts.filename} — GUFO Rally`,
        url: written.uri,
        dialogTitle: 'Compartilhar arquivo oficial',
      });
      return;
    } catch {
      // Fallback para download Web caso Filesystem/Share falhe
    }
  }

  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: opts.mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = opts.filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function loadImageFromSrc(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err);
    img.src = src;
  });
}

// Só a cabeça do GUFO (capacete vermelho PitStop Sports, fundo preto —
// combina com a faixa preta do cabeçalho) + wordmark na fonte do login
// (Chakra Petch itálica), renderizados em canvas e embutidos no PDF.
// Caminho com BASE_URL: absoluto '/assets/...' quebrava no GitHub Pages
// (subpasta /GUFO/) e caía no círculo vermelho de fallback.
const GUFO_MASCOT_SRC = `${import.meta.env.BASE_URL}assets/gufo-cabeca.jpg`;
let cachedGufoEmblemPng: string | null = null;
let cachedGufoEmblemAspect = 1;
let cachedGufoWordmarkPng: string | null = null;
let cachedGufoWordmarkAspect = 4.6;

async function ensureGufoEmblemPng(): Promise<string | null> {
  if (!cachedGufoWordmarkPng) {
    try {
      await document.fonts?.load("italic 800 84px 'Chakra Petch'");
      const probe = document.createElement('canvas').getContext('2d');
      if (probe) {
        probe.font = "italic 800 84px 'Chakra Petch', 'Barlow Condensed', sans-serif";
        const w = Math.ceil(probe.measureText('GUFO Rally').width) + 16;
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = 104;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.font = probe.font;
          ctx.fillStyle = '#ffffff';
          ctx.textBaseline = 'middle';
          ctx.fillText('GUFO Rally', 6, 54);
          cachedGufoWordmarkPng = canvas.toDataURL('image/png');
          cachedGufoWordmarkAspect = w / 104;
        }
      }
    } catch { /* fallback: texto helvetica */ }
  }
  if (cachedGufoEmblemPng) return cachedGufoEmblemPng;
  try {
    const img = await loadImageFromSrc(GUFO_MASCOT_SRC);
    const h = 192;
    const w = Math.max(1, Math.round((img.naturalWidth / img.naturalHeight) * h));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, w, h);
    // Fundo preto da foto funde com a faixa do cabeçalho: esmaece as bordas
    // (alfa radial) pra não aparecer o quadrado da imagem.
    try {
      const data = ctx.getImageData(0, 0, w, h);
      const px = data.data;
      const cx = w / 2;
      const cy = h / 2;
      const maxR = Math.min(w, h) / 2;
      for (let y = 0; y < h; y += 1) {
        for (let x = 0; x < w; x += 1) {
          const r = Math.hypot(x - cx, y - cy) / maxR;
          if (r > 0.78) {
            const t = Math.min(1, (r - 0.78) / 0.22);
            px[(y * w + x) * 4 + 3] = Math.round(px[(y * w + x) * 4 + 3] * (1 - t));
          }
        }
      }
      ctx.putImageData(data, 0, 0);
    } catch { /* sem esmaecer, usa a foto como está */ }
    cachedGufoEmblemPng = canvas.toDataURL('image/png');
    cachedGufoEmblemAspect = w / h;
    return cachedGufoEmblemPng;
  } catch {
    return null;
  }
}

/** Mascote + "GUFO Rally" na fonte do login. Retorna a largura usada (mm). */
function drawGufoBrand(doc: jsPDF, x: number, y: number, heightMm: number): number {
  let used = 0;
  if (cachedGufoEmblemPng) {
    try {
      const w = heightMm * cachedGufoEmblemAspect;
      doc.addImage(cachedGufoEmblemPng, 'PNG', x, y, w, heightMm);
      used += w + 2;
    } catch { /* sem mascote */ }
  }
  const wordH = heightMm * 0.42;
  if (cachedGufoWordmarkPng) {
    try {
      const w = wordH * cachedGufoWordmarkAspect;
      doc.addImage(cachedGufoWordmarkPng, 'PNG', x + used, y + heightMm * 0.08, w, wordH);
      used += w;
      return used;
    } catch { /* fallback texto */ }
  }
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('GUFO Rally', x + used, y + heightMm * 0.42);
  return used + 26;
}

async function rasterizeTulipaToPngDataUrl(
  row: RoadbookTulipa,
  cache: Map<string, string>
): Promise<string | null> {
  if (row.imageDataUrl) {
    const cached = cache.get(row.imageDataUrl);
    if (cached) return cached;
    try {
      const img = await loadImageFromSrc(row.imageDataUrl);
      const canvas = document.createElement('canvas');
      canvas.width = 192;
      canvas.height = 192;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, 192, 192);
        const scale = Math.min(180 / (img.width || 180), 180 / (img.height || 180));
        const dw = (img.width || 180) * scale;
        const dh = (img.height || 180) * scale;
        ctx.drawImage(img, (192 - dw) / 2, (192 - dh) / 2, dw, dh);
        const png = canvas.toDataURL('image/png');
        cache.set(row.imageDataUrl, png);
        return png;
      }
    } catch {
      // fallback to SVG diagram
    }
  }

  const cacheKey = JSON.stringify({
    icon: inferTulipaIconFromRow(row),
    custom: row.customTulipaSvg || null,
    comp: row.tulipaComposition || null,
  });
  const cachedSvg = cache.get(cacheKey);
  if (cachedSvg) return cachedSvg;

  const host = document.createElement('div');
  host.style.position = 'fixed';
  host.style.left = '-9999px';
  host.style.top = '-9999px';
  host.style.width = '192px';
  host.style.height = '192px';
  document.body.appendChild(host);

  const root = createRoot(host);
  try {
    flushSync(() => {
      root.render(
        React.createElement(TulipaDiagram, {
          icon: inferTulipaIconFromRow(row),
          customSvg: row.customTulipaSvg,
          composition: row.tulipaComposition,
          size: 192,
        })
      );
    });

    const svgEl = host.querySelector('svg');
    if (!svgEl) return null;
    svgEl.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    svgEl.setAttribute('width', '192');
    svgEl.setAttribute('height', '192');
    const serialized = new XMLSerializer().serializeToString(svgEl);
    const svgBlob = new Blob([serialized], { type: 'image/svg+xml;charset=utf-8' });
    const svgUrl = URL.createObjectURL(svgBlob);
    try {
      const img = await loadImageFromSrc(svgUrl);
      const canvas = document.createElement('canvas');
      canvas.width = 192;
      canvas.height = 192;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, 192, 192);
      ctx.drawImage(img, 0, 0, 192, 192);
      const png = canvas.toDataURL('image/png');
      cache.set(cacheKey, png);
      return png;
    } finally {
      URL.revokeObjectURL(svgUrl);
    }
  } catch {
    return null;
  } finally {
    root.unmount();
    host.remove();
  }
}

function drawSkullVector(doc: jsPDF, cx: number, cy: number, radius = 2.1): void {
  // Crânio preto + olhos brancos em alta definição vetorial
  doc.setFillColor(20, 20, 22);
  doc.circle(cx, cy - radius * 0.2, radius, 'F');
  doc.rect(cx - radius * 0.52, cy + radius * 0.4, radius * 1.04, radius * 0.65, 'F');
  doc.setFillColor(255, 255, 255);
  doc.circle(cx - radius * 0.36, cy - radius * 0.25, radius * 0.26, 'F');
  doc.circle(cx + radius * 0.36, cy - radius * 0.25, radius * 0.26, 'F');
  doc.setDrawColor(255, 255, 255);
  doc.setLineWidth(0.22);
  doc.line(cx - radius * 0.22, cy + radius * 0.55, cx - radius * 0.22, cy + radius * 1.0);
  doc.line(cx + radius * 0.22, cy + radius * 0.55, cx + radius * 0.22, cy + radius * 1.0);
}

function drawPitstopDocumentHeader(
  doc: jsPDF,
  opts: {
    docTitle: string;
    eventName: string;
    dateStr: string;
    locationStr?: string;
    subtitleRight?: string;
    pageFormat?: 'a4' | 'a5';
  }
): number {
  const isA5 = opts.pageFormat === 'a5';
  const marginX = isA5 ? 8 : 10;
  const topY = isA5 ? 7 : 10;
  const boxW = isA5 ? 132 : 190;
  const boxH = isA5 ? 19 : 22;
  const rightEdge = marginX + boxW - 3;

  // Faixa superior GUFO Rally
  doc.setFillColor(16, 17, 22);
  doc.rect(marginX, topY, boxW, boxH, 'F');

  // Mascote GUFO + GUFO Rally na fonte da tela de entrada
  const brandW = drawGufoBrand(doc, marginX + 2, topY + 1.2, isA5 ? 13 : 15);
  const brandX = marginX + 2 + (isA5 ? 13 : 15) * cachedGufoEmblemAspect + 2;

  doc.setFontSize(isA5 ? 5.2 : 6.2);
  doc.setTextColor(251, 191, 36);
  doc.text('ROTAS NA MEDIDA EXATA', brandX, topY + (isA5 ? 10.6 : 12.6));

  doc.setFontSize(isA5 ? 6.4 : 7.4);
  doc.setTextColor(251, 191, 36);
  doc.text(opts.docTitle.toUpperCase(), marginX + 3, topY + boxH - 2.6);

  const eventX = isA5 ? marginX + 54 : 84;
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(isA5 ? 8.8 : 10.5);
  doc.text(opts.eventName.slice(0, isA5 ? 28 : 44), eventX, topY + (isA5 ? 6.5 : 7.6));

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(isA5 ? 6.6 : 7.8);
  doc.setTextColor(200, 205, 214);
  const metaLine = [opts.dateStr, opts.locationStr].filter(Boolean).join(' · ');
  doc.text(metaLine.slice(0, isA5 ? 36 : 56), eventX, topY + (isA5 ? 11.2 : 13.2));

  if (opts.subtitleRight) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(isA5 ? 6.2 : 7.4);
    doc.setTextColor(251, 191, 36);
    doc.text(opts.subtitleRight, rightEdge, topY + (isA5 ? 6.2 : 7.2), { align: 'right' });
  }

  return topY + boxH + 2;
}

function stampPageNumbers(
  doc: jsPDF,
  generatedLabel: string,
  pageFormat: 'a4' | 'a5' = 'a4'
): void {
  const isA5 = pageFormat === 'a5';
  const marginX = isA5 ? 8 : 10;
  const pageW = isA5 ? 148 : 210;
  const pageH = isA5 ? 210 : 297;
  const topY = isA5 ? 7 : 10;
  const boxH = isA5 ? 19 : 22;
  const footerLineY = pageH - 11;
  const footerTextY = pageH - 6.5;
  const totalPages = doc.getNumberOfPages();
  for (let i = 1; i <= totalPages; i += 1) {
    doc.setPage(i);
    // Paginação no canto superior direito do cabeçalho
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(isA5 ? 6.8 : 8);
    doc.setTextColor(255, 255, 255);
    doc.text(`Página ${i} de ${totalPages}`, pageW - marginX - 3, topY + boxH - 2.6, { align: 'right' });

    // Rodapé discreto GUFO Rally
    doc.setDrawColor(210, 214, 220);
    doc.setLineWidth(0.25);
    doc.line(marginX, footerLineY, pageW - marginX, footerLineY);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(isA5 ? 6.2 : 7);
    doc.setTextColor(110, 115, 125);
    doc.text(
      `GUFO Rally · Rotas na medida exata · ${generatedLabel}`,
      marginX,
      footerTextY
    );
    doc.text(`Pág. ${i}/${totalPages}`, pageW - marginX, footerTextY, { align: 'right' });
  }
}

type ObsBlockKind = 'stage_banner' | 'black_banner' | 'plain';

interface ObsRenderBlock {
  kind: ObsBlockKind;
  lines: string[];
}

function classifyObsSegment(segment: string, row: RoadbookTulipa): ObsBlockKind {
  if (/^\s*\[.*\]\s*$/.test(segment)) {
    return 'black_banner';
  }
  if (
    /\b(LARGADA\s+OFICIAL|FIM\s+DE\s+PROVA|IN[IÍ]CIO\s+DE\s+DESLOCAMENTO|FIM\s+DE\s+DESLOCAMENTO|IN[IÍ]CIO\s+DE\s+NEUTRO|FIM\s+DE\s+NEUTRO)\b/i.test(
      segment
    ) ||
    /\b(IN[IÍ]CIO|LARGADA)\s*(DA\s*)?(\d+[ªºa°]?\s*)?(PROVA|ETAPA|ESPECIAL)\b/i.test(segment) ||
    /^(PROVA|ETAPA)\s+\d+/i.test(segment.trim())
  ) {
    return 'stage_banner';
  }
  if (
    /\b(IN[IÍ]CIO\s*(DE\s*)?AFERI|FINAL\s*(DE\s*)?AFERI|FIM\s*(DE\s*)?AFERI|POSTE\s+COM\s+TRAFO|TRAFO|ZERAR\s+OD|MATA[- ]?BURRO|PONTE\s+ESTREITA|ATEN[CÇ][AÃ]O|PERIGO|PARE|STOP)\b/i.test(
      segment
    ) ||
    (row.isCalibrationMark && /AFERI/i.test(segment))
  ) {
    return 'black_banner';
  }
  return 'plain';
}

function buildObsRenderBlocks(
  doc: jsPDF,
  notesRaw: string,
  row: RoadbookTulipa,
  maxTextWidthMm: number
): ObsRenderBlock[] {
  const milestoneLabel = getRaceMilestoneLabel(row.raceMilestone);
  const aferMode = resolveTulipaAferMode(row);
  const aferBanner = aferMode === 'start' || aferMode === 'end' ? getAferBannerLabel(aferMode) : null;

  const normalized = (notesRaw || `REFERÊNCIA #${row.tulipa}`).toUpperCase().trim();
  const rawSegments = normalized
    .split(/\r?\n|\s*[|·]\s*/)
    .map((s) => s.trim())
    .filter(Boolean);

  const prefixed: string[] = [];
  if (milestoneLabel && !rawSegments.some((s) => s.includes(milestoneLabel))) {
    prefixed.push(milestoneLabel);
  }
  if (aferBanner && !rawSegments.some((s) => s.includes(aferBanner))) {
    prefixed.push(aferBanner);
  }

  const combined = [...prefixed, ...rawSegments];
  const segments = combined.length > 0 ? combined : [`REFERÊNCIA #${row.tulipa}`];
  const blocks: ObsRenderBlock[] = [];
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.6);

  for (const seg of segments) {
    const kind = classifyObsSegment(seg, row);
    const cleaned = seg.replace(/^\[|\]$/g, '').trim();
    const lines = doc.splitTextToSize(cleaned, maxTextWidthMm) as string[];
    if (lines.length > 0) {
      blocks.push({ kind, lines });
    }
  }
  return blocks;
}

function formatCoordinateForPdf(row: RoadbookTulipa): string | null {
  const hasCoords =
    Number.isFinite(row.lat) && Number.isFinite(row.lon) && (row.lat !== 0 || row.lon !== 0);
  const parts: string[] = [];
  if (hasCoords) {
    parts.push(
      `${Math.abs(row.lat).toFixed(6)}° ${row.lat >= 0 ? 'N' : 'S'} · ${Math.abs(row.lon).toFixed(6)}° ${row.lon >= 0 ? 'E' : 'W'}`
    );
  }
  if (typeof row.altitudeM === 'number' && Number.isFinite(row.altitudeM)) {
    parts.push(`ALT ${Math.round(row.altitudeM)} m`);
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** Tabela de itinerário reutilizada no PDF próprio e na abertura do livro de bordo. */
function drawStageItineraryTable(
  doc: jsPDF,
  event: RallyEvent,
  itinerary: StageItinerary,
  pageFormat: 'a4' | 'a5',
  startY: number,
  docTitle: string
): number {
  const isA5 = pageFormat === 'a5';
  const marginX = isA5 ? 8 : 10;
  const usableW = isA5 ? 132 : 190;
  const maxPageY = isA5 ? 196 : 282;
  let curY = startY;

  const ensureSpace = (needed: number) => {
    if (curY + needed <= maxPageY) return;
    doc.addPage();
    curY = drawPitstopDocumentHeader(doc, {
      docTitle,
      eventName: event.name,
      dateStr: event.date,
      locationStr: event.location,
      subtitleRight: `Total: ${itinerary.totals.totalKm.toFixed(2)} km`,
      pageFormat,
    });
  };

  ensureSpace(18);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(isA5 ? 9 : 11);
  doc.setTextColor(18, 18, 22);
  doc.text('ITINERÁRIO', marginX, curY + 4);
  doc.setFontSize(isA5 ? 6.8 : 7.8);
  doc.setTextColor(80, 85, 95);
  const summaryParts = [
    `PE ${itinerary.totals.peKm.toFixed(2)} km (${itinerary.totals.pePercent.toFixed(0)}%)`,
    `Enlace ${itinerary.totals.liaisonKm.toFixed(2)} km (${itinerary.totals.liaisonPercent.toFixed(0)}%)`,
    `Total ${itinerary.totals.totalKm.toFixed(2)} km`,
    `${itinerary.waypointCount} referências`,
  ];
  if (typeof itinerary.maxLatenessMin === 'number') {
    summaryParts.push(`Atraso máx. CH ${itinerary.maxLatenessMin} min`);
  }
  if (typeof itinerary.fuelRangeKm === 'number' && itinerary.fuelRangeKm > 0) {
    summaryParts.push(`Autonomia ${itinerary.fuelRangeKm} km`);
  }
  doc.text(summaryParts.join(' · ').slice(0, isA5 ? 92 : 132), marginX, curY + 9);
  curY += 12;

  // TC/Trecho | PE | Enlace | Total | Tempo | Média | 1º Carro
  const ratios = [0.34, 0.1, 0.11, 0.11, 0.1, 0.13, 0.11];
  const colW = ratios.map((ratio) => usableW * ratio);
  const colX: number[] = [];
  let accX = marginX;
  colW.forEach((width) => {
    colX.push(accX);
    accX += width;
  });
  const headers = ['TC / TRECHO', 'PE km', 'ENLACE', 'TOTAL', 'TEMPO', 'MÉDIA', '1º CARRO'];
  const drawHeader = () => {
    doc.setFillColor(220, 38, 38);
    doc.setDrawColor(20, 20, 24);
    doc.setLineWidth(0.3);
    doc.rect(marginX, curY, usableW, 6.5, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(isA5 ? 5.8 : 7);
    doc.setTextColor(255, 255, 255);
    headers.forEach((header, idx) => {
      if (idx > 0) doc.line(colX[idx], curY, colX[idx], curY + 6.5);
      doc.text(header, idx === 0 ? colX[idx] + 2 : colX[idx] + colW[idx] - 2, curY + 4.4, {
        align: idx === 0 ? 'left' : 'right',
      });
    });
    curY += 6.5;
  };

  ensureSpace(14);
  drawHeader();
  let lastGroup = '';
  itinerary.rows.forEach((row) => {
    const group = `${row.dayLabel} · ${row.sectionLabel}`;
    if (group !== lastGroup) {
      ensureSpace(12);
      doc.setFillColor(235, 237, 242);
      doc.setDrawColor(120, 125, 135);
      doc.rect(marginX, curY, usableW, 5.5, 'FD');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(isA5 ? 6.4 : 7.4);
      doc.setTextColor(18, 18, 22);
      doc.text(group.toUpperCase(), marginX + 2, curY + 3.9);
      curY += 5.5;
      lastGroup = group;
    }
    ensureSpace(8);
    if (curY + 7 > maxPageY) drawHeader();
    doc.setDrawColor(170, 175, 185);
    doc.setLineWidth(0.22);
    doc.rect(marginX, curY, usableW, 7, 'D');
    for (let c = 1; c < colX.length; c += 1) doc.line(colX[c], curY, colX[c], curY + 7);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(isA5 ? 6.2 : 7.4);
    doc.setTextColor(18, 18, 22);
    doc.text(`${row.tcLabel} · ${row.name}`.slice(0, isA5 ? 34 : 48), colX[0] + 2, curY + 4.7);
    doc.setFont('courier', 'bold');
    const values = [
      row.peKm.toFixed(2),
      row.liaisonKm.toFixed(2),
      row.totalKm.toFixed(2),
      row.timeAllowedMin !== null ? formatDurationMinutes(row.timeAllowedMin) : '--:--',
      row.averageKmh !== null ? row.averageKmh.toFixed(2) : '--',
      row.firstCarTime || '--:--',
    ];
    values.forEach((value, idx) => {
      doc.text(value, colX[idx + 1] + colW[idx + 1] - 2, curY + 4.7, { align: 'right' });
    });
    curY += 7;
  });

  ensureSpace(10);
  doc.setFillColor(16, 17, 22);
  doc.rect(marginX, curY, usableW, 7.5, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(isA5 ? 6.6 : 7.8);
  doc.setTextColor(255, 255, 255);
  doc.text(
    `TOTAIS · PE ${itinerary.totals.peKm.toFixed(2)} km · ENLACE ${itinerary.totals.liaisonKm.toFixed(2)} km · TOTAL ${itinerary.totals.totalKm.toFixed(2)} km`,
    marginX + usableW / 2,
    curY + 5,
    { align: 'center' }
  );
  curY += 10;

  itinerary.issues.forEach((issue) => {
    ensureSpace(6);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(isA5 ? 6.2 : 7.2);
    doc.setTextColor(issue.severity === 'error' ? 185 : 146, issue.severity === 'error' ? 28 : 64, 20);
    const lines = doc.splitTextToSize(
      `${issue.severity === 'error' ? 'ERRO' : 'AVISO'}: ${issue.message}`,
      usableW - 4
    ) as string[];
    lines.forEach((line) => {
      ensureSpace(5);
      doc.text(line, marginX + 2, curY + 3.5);
      curY += 4.2;
    });
  });

  return curY;
}

export async function exportStageItineraryPdf(
  event: RallyEvent,
  options?: { pageFormat?: 'a4' | 'a5' }
): Promise<void> {
  await ensureGufoEmblemPng();
  const pageFormat: 'a4' | 'a5' = options?.pageFormat || 'a4';
  const itinerary = buildStageItineraryFromEvent(event);
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: pageFormat });
  const docTitle = `Itinerário Stage & Road (${pageFormat.toUpperCase()})`;
  const startY = drawPitstopDocumentHeader(doc, {
    docTitle,
    eventName: event.name,
    dateStr: event.date,
    locationStr: event.location,
    subtitleRight: `Total: ${itinerary.totals.totalKm.toFixed(2)} km`,
    pageFormat,
  });
  drawStageItineraryTable(doc, event, itinerary, pageFormat, startY, docTitle);
  stampPageNumbers(doc, new Date().toLocaleString('pt-BR'), pageFormat);
  const bytes = new Uint8Array(doc.output('arraybuffer'));
  await saveOrShareGeneratedFile({
    filename: `itinerario_velocidade_${pageFormat}_${sanitizeFileSlug(event.name)}.pdf`,
    mimeType: 'application/pdf',
    data: bytes,
    shareTitle: `Itinerário Stage & Road — ${event.name}`,
  });
}


/** PDF Velocidade: tabela completa por categoria (formato Scorpus). */
export async function exportStageResultsPdf(event: RallyEvent): Promise<void> {
  await ensureGufoEmblemPng();
  const columns = deriveStageColumns(event);
  const confirmed = (event.teams || []).filter((t) => isTeamConfirmed(t));
  const standings = computeStageStandings(event, confirmed);
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const pageW = 297;
  const pageH = 210;
  const marginX = 10;
  const usableW = pageW - marginX * 2;
  const drawBrandBand = () => {
    doc.setFillColor(16, 17, 22);
    doc.rect(marginX, 8, usableW, 17, 'F');
    drawGufoBrand(doc, marginX + 2, 9, 15);
  };
  drawBrandBand();
  let curY = 32;
  const ensureSpace = (h: number) => {
    if (curY + h > pageH - 14) {
      doc.addPage();
      drawBrandBand();
      curY = 32;
    }
  };
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.setTextColor(20, 20, 20);
  doc.text('Tabela Completa por Categoria - Resultado Oficial', marginX, curY);
  curY += 6;
  doc.setFontSize(10);
  doc.text(`${event.name} - ${event.date}${event.location ? ` - ${event.location}` : ''}`, marginX, curY);
  curY += 8;

  // Pos | No | Piloto/Nav + cidade | SS.. | Pen | Bonus | Tempo | DifAnt | Dif1
  const fixedW = 10 + 12 + 62 + 20 + 16 + 24 + 20 + 20;
  const ssW = Math.max(16, (usableW - fixedW) / Math.max(1, columns.length));
  const headers = [
    { label: 'Pos.', w: 10, align: 'left' as const },
    { label: 'No.', w: 12, align: 'left' as const },
    { label: 'Piloto / Navegador - Cidade', w: 62, align: 'left' as const },
    ...columns.map((c) => ({ label: c.label, w: ssW, align: 'right' as const })),
    { label: 'Penalização', w: 20, align: 'right' as const },
    { label: 'Bônus', w: 16, align: 'right' as const },
    { label: 'Tempo', w: 24, align: 'right' as const },
    { label: 'Dif. Ant', w: 20, align: 'right' as const },
    { label: 'Dif. 1o', w: 20, align: 'right' as const },
  ];
  const drawHeader = () => {
    ensureSpace(8);
    doc.setFillColor(24, 24, 27);
    doc.rect(marginX, curY - 4, usableW, 6.5, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(255, 255, 255);
    let x = marginX;
    headers.forEach((h) => {
      doc.text(h.label, h.align === 'right' ? x + h.w - 1 : x + 1, curY, { align: h.align });
      x += h.w;
    });
    curY += 6;
  };

  if (standings.length === 0) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.setTextColor(60, 60, 60);
    doc.text('Nenhuma dupla confirmada / nenhum tempo lançado ainda.', marginX, curY);
  }

  standings.forEach((group) => {
    ensureSpace(16);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(185, 28, 28);
    doc.text(group.category, marginX, curY);
    curY += 5;
    drawHeader();
    group.rows.forEach((row) => {
      ensureSpace(9);
      const crew = `${row.team.pilotName} / ${row.team.navigatorName}`;
      const sub = [row.team.vehicle, row.team.city].filter(Boolean).join(' - ');
      const cells: Array<{ text: string; bold?: boolean }> = [
        { text: row.position ? `${row.position}.` : '-', bold: true },
        { text: `#${row.team.carNumber}`, bold: true },
        { text: crew },
        ...row.ssTimesSec.map((t, i) => ({
          text: row.ssStatus[i] || (t !== null ? formatStageTime(t) : '-'),
        })),
        { text: row.penaltySec ? formatStageTotalTime(row.penaltySec) : '-' },
        { text: row.bonusSec ? formatStageTotalTime(row.bonusSec) : '-' },
        { text: row.totalSec !== null ? formatStageTotalTime(row.totalSec) : row.status || '-', bold: true },
        { text: row.diffPrevSec !== null ? `+${formatStageTotalTime(row.diffPrevSec)}` : '-' },
        { text: row.diffLeaderSec !== null ? `+${formatStageTotalTime(row.diffLeaderSec)}` : '-' },
      ];
      let x = marginX;
      doc.setTextColor(20, 20, 20);
      cells.forEach((cell, i) => {
        const h = headers[i];
        doc.setFont('helvetica', cell.bold ? 'bold' : 'normal');
        doc.setFontSize(7.5);
        const text = doc.splitTextToSize(cell.text, h.w - 2)[0] as string;
        doc.text(text, h.align === 'right' ? x + h.w - 1 : x + 1, curY, { align: h.align });
        x += h.w;
      });
      curY += 3.6;
      if (sub) {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(6.5);
        doc.setTextColor(90, 90, 90);
        doc.text(doc.splitTextToSize(sub, 60)[0] as string, marginX + 23, curY);
        curY += 3.2;
      }
      doc.setDrawColor(220, 220, 220);
      doc.line(marginX, curY - 1.4, marginX + usableW, curY - 1.4);
      curY += 1.6;
    });
    curY += 4;
  });

  const bytes = new Uint8Array(doc.output('arraybuffer'));
  await saveOrShareGeneratedFile({
    filename: `resultados_velocidade_${sanitizeFileSlug(event.name)}.pdf`,
    mimeType: 'application/pdf',
    data: bytes,
    shareTitle: `Resultados Velocidade - ${event.name}`,
  });
}

export async function exportStageRoadbookOfficialPdf(
  event: RallyEvent,
  options?: { pageFormat?: 'a4' | 'a5' }
): Promise<void> {
  await ensureGufoEmblemPng();
  const pageFormat: 'a4' | 'a5' = options?.pageFormat || 'a4';
  const isA5 = pageFormat === 'a5';
  const marginX = isA5 ? 8 : 10;
  const usableW = isA5 ? 132 : 190;
  const maxPageY = isA5 ? 196 : 282;

  const rawTulipas = event.stageRoadbook?.tulipas || [];
  const rawSections = event.stageSections || [];
  const rawTrack = (event.stageTrack || []) as StageTrackPoint[];
  const recalculated = recalculateStageRoadbook(rawTulipas, rawSections, rawTrack);
  const tulipas = recalculated.tulipas;
  const sectionMap = new Map<string, StageSectionHeader>();
  recalculated.sections.forEach((s) => sectionMap.set(s.id, s));
  const itinerary = buildStageItinerary({
    sections: recalculated.sections,
    tulipas,
    track: rawTrack,
    maxLatenessMin: event.stageMaxLatenessMin,
    fuelRangeKm: event.stageFuelRangeKm,
  });
  const itineraryRowBySection = new Map(itinerary.rows.map((row) => [row.sectionId, row]));
  const sectionEndKm = new Map<string, number>();
  tulipas.forEach((row) => {
    if (!row.stageSectionId) return;
    const current = sectionEndKm.get(row.stageSectionId);
    if (current === undefined || row.totalKm > current) {
      sectionEndKm.set(row.stageSectionId, row.totalKm);
    }
  });
  rawTrack.forEach((pt) => {
    if (!pt.stageSectionId) return;
    const current = sectionEndKm.get(pt.stageSectionId);
    if (current === undefined || pt.km > current) sectionEndKm.set(pt.stageSectionId, pt.km);
  });

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: pageFormat });
  const cache = new Map<string, string>();
  const pngList = await Promise.all(
    tulipas.map((row) => rasterizeTulipaToPngDataUrl(row, cache))
  );

  // Colunas Oficiais CBA / FIA: KM Total/Parcial | Tulipa | Ícones FIA / CAP | Notas & Perigos
  const colWidths = isA5 ? [24, 24, 28, 56] : [34, 34, 38, 84];
  const colX = [
    marginX,
    marginX + colWidths[0],
    marginX + colWidths[0] + colWidths[1],
    marginX + colWidths[0] + colWidths[1] + colWidths[2],
  ];
  const headers = ['KM TOTAL / PARCIAL / REGRESSIVA', 'TULIPA', 'ÍCONES FIA / CAP', 'NOTAS & PERIGOS'];

  const drawTableHeader = (y: number): number => {
    doc.setFillColor(235, 237, 242);
    doc.setDrawColor(40, 40, 45);
    doc.setLineWidth(0.35);
    doc.rect(marginX, y, usableW, 6.5, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(isA5 ? 6.2 : 7.2);
    doc.setTextColor(20, 20, 24);
    headers.forEach((h, idx) => {
      if (idx > 0) doc.line(colX[idx], y, colX[idx], y + 6.5);
      doc.text(h, colX[idx] + colWidths[idx] / 2, y + 4.4, { align: 'center' });
    });
    return y + 6.5;
  };

  const drawStageSectionBanner = (sec: StageSectionHeader, y: number): number => {
    const bannerH = isA5 ? 11.5 : 13;
    const rgb =
      sec.blockKind === 'SS'
        ? [220, 38, 38]
        : sec.blockKind === 'ZVC'
          ? [234, 88, 12]
          : sec.blockKind === 'NEUT' || sec.blockKind === 'REAGR' || sec.blockKind === 'PARK'
            ? [180, 125, 0]
            : [37, 99, 235];

    doc.setFillColor(rgb[0], rgb[1], rgb[2]);
    doc.setDrawColor(20, 20, 24);
    doc.setLineWidth(0.32);
    doc.rect(marginX, y, usableW, bannerH, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(isA5 ? 7.4 : 8.8);
    doc.setTextColor(255, 255, 255);
    const leftTitle = `${sec.blockKind} · ${sec.name.toUpperCase()} (${sec.dayLabel} · ${sec.sectionLabel})`;
    doc.text(leftTitle.slice(0, isA5 ? 46 : 64), marginX + 2.5, y + (isA5 ? 4.4 : 5.0));

    doc.setFont('courier', 'bold');
    doc.setFontSize(isA5 ? 6.2 : 7.4);
    const itineraryRow = itineraryRowBySection.get(sec.id);
    doc.text(
      `1º CARRO ${itineraryRow?.firstCarTime || sec.firstCarIdealTime || '--:--'} · IDEAL ${sec.idealDurationStr || '--:--'} · MAX ${sec.timeAllowedStr || '--:--'} · TRECHO ${(itineraryRow?.totalKm ?? sec.stageDistanceKm ?? 0).toFixed(3)} km${itineraryRow?.averageKmh ? ` · MÉDIA ${itineraryRow.averageKmh.toFixed(2)} km/h` : ''}`,
      marginX + 2.5,
      y + (isA5 ? 9.2 : 10.2)
    );
    return y + bannerH;
  };

  const roadbookDocTitle = `Livro de Bordo CBA/FIA (${pageFormat.toUpperCase()})`;
  let curY = drawPitstopDocumentHeader(doc, {
    docTitle: roadbookDocTitle,
    eventName: event.name,
    dateStr: event.date,
    locationStr: event.location,
    subtitleRight: `Etapa Total: ${recalculated.totalKm.toFixed(3)} km`,
    pageFormat,
  });
  // Abertura no padrão da referência: resumo + itinerário antes das tulipas.
  drawStageItineraryTable(doc, event, itinerary, pageFormat, curY, roadbookDocTitle);
  doc.addPage();
  curY = drawPitstopDocumentHeader(doc, {
    docTitle: roadbookDocTitle,
    eventName: event.name,
    dateStr: event.date,
    locationStr: event.location,
    subtitleRight: `Etapa Total: ${recalculated.totalKm.toFixed(3)} km`,
    pageFormat,
  });
  curY = drawTableHeader(curY);

  if (tulipas.length === 0) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    doc.setTextColor(80, 85, 95);
    doc.text('Nenhuma referência cadastrada no Modo Velocidade.', marginX + usableW / 2, curY + 18, {
      align: 'center',
    });
  }

  let lastSectionId: string | undefined;
  for (let i = 0; i < tulipas.length; i += 1) {
    const row = tulipas[i];
    const sec = row.stageSectionId ? sectionMap.get(row.stageSectionId) : undefined;
    const isNewSec = Boolean(sec && sec.id !== lastSectionId);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(isA5 ? 6.6 : 7.6);
    const coordinateLine = formatCoordinateForPdf(row);
    const noteText = [row.notes || `REFERÊNCIA #${row.tulipa}`, coordinateLine]
      .filter(Boolean)
      .join('\n')
      .toUpperCase();
    const noteLines = doc.splitTextToSize(noteText, colWidths[3] - 5) as string[];
    const hasDanger = (row.dangerLevel || 0) > 0;
    const rowH = Math.max(isA5 ? 25 : 33, noteLines.length * (isA5 ? 3.2 : 3.8) + (hasDanger ? 9 : 6));
    const neededH = rowH + (isNewSec ? (isA5 ? 12 : 14) : 0);

    if (curY + neededH > maxPageY) {
      doc.addPage();
      curY = drawPitstopDocumentHeader(doc, {
        docTitle: `Livro de Bordo CBA/FIA (${pageFormat.toUpperCase()})`,
        eventName: event.name,
        dateStr: event.date,
        locationStr: event.location,
        subtitleRight: `Etapa Total: ${recalculated.totalKm.toFixed(3)} km`,
        pageFormat,
      });
      curY = drawTableHeader(curY);
    }

    if (isNewSec && sec) {
      curY = drawStageSectionBanner(sec, curY);
      lastSectionId = sec.id;
    }

    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(50, 52, 58);
    doc.setLineWidth(0.3);
    doc.rect(marginX, curY, usableW, rowH, 'FD');
    for (let c = 1; c < 4; c += 1) {
      doc.line(colX[c], curY, colX[c], curY + rowH);
    }

    // 1) KM Total / Parcial
    const distX = colX[0];
    const distW = colWidths[0];
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(isA5 ? 8.2 : 10);
    doc.setTextColor(75, 80, 90);
    doc.text((row.interKm ?? 0).toFixed(3), distX + distW / 2, curY + (isA5 ? 4.8 : 6.0), { align: 'center' });

    doc.setFontSize(isA5 ? 14 : 18);
    doc.setTextColor(12, 12, 16);
    doc.text((row.displayKm ?? row.totalKm ?? 0).toFixed(3), distX + distW / 2, curY + (isA5 ? 12.2 : 15.5), { align: 'center' });

    const sectionEnd = row.stageSectionId ? sectionEndKm.get(row.stageSectionId) : undefined;
    if (typeof sectionEnd === 'number') {
      const remainingKm = Math.max(0, sectionEnd - row.totalKm);
      doc.setFont('courier', 'bold');
      doc.setFontSize(isA5 ? 6.4 : 7.4);
      doc.setTextColor(185, 28, 28);
      doc.text(`REG ${remainingKm.toFixed(3)}`, distX + distW / 2, curY + (isA5 ? 17.2 : 21.5), {
        align: 'center',
      });
    }

    if (row.resetsOdometer) {
      doc.setFillColor(18, 18, 22);
      doc.rect(distX + 2, curY + rowH - 5.8, distW - 4, 4.6, 'F');
      doc.setFont('courier', 'bold');
      doc.setFontSize(isA5 ? 6.6 : 7.8);
      doc.setTextColor(255, 255, 255);
      doc.text('0.000', distX + distW / 2, curY + rowH - 2.3, { align: 'center' });
    }

    // 2) Tulipa rasterizada
    const tulX = colX[1];
    const tulW = colWidths[1];
    const imgSize = Math.min(tulW - 5, rowH - 4.5, isA5 ? 19 : 25);
    const png = pngList[i];
    if (png) {
      doc.addImage(png, 'PNG', tulX + (tulW - imgSize) / 2, curY + (rowH - imgSize) / 2 - 0.5, imgSize, imgSize);
    }
    doc.setFont('courier', 'bold');
    doc.setFontSize(isA5 ? 6.4 : 7.4);
    doc.setTextColor(15, 15, 20);
    doc.text(`#${row.tulipa}`, tulX + tulW - 1.5, curY + rowH - 1.8, { align: 'right' });

    // 3) Ícones FIA / CAP
    const fiaX = colX[2];
    const fiaW = colWidths[2];
    const ctrlLabel = getStageControlBadgeLabel(row.stageControlKind, row.chLabel, row.maxSpeedZvcKmh);
    if (ctrlLabel) {
      const isDangerBadge = row.stageControlKind === 'stop' || row.stageControlKind === 'ss_start' || row.stageControlKind === 'ch';
      const isWarnBadge =
        row.stageControlKind === 'flying_finish' ||
        row.stageControlKind === 'zvc_start' ||
        row.stageControlKind === 'zvc_end' ||
        row.stageControlKind === 'chicane';
      if (isDangerBadge) doc.setFillColor(220, 38, 38);
      else if (isWarnBadge) doc.setFillColor(234, 179, 8);
      else if (row.stageControlKind === 'parc_ferme') doc.setFillColor(17, 24, 39);
      else doc.setFillColor(29, 78, 216);
      doc.rect(fiaX + 2, curY + 2.5, fiaW - 4, isA5 ? 5.2 : 6.2, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(isA5 ? 6 : 7);
      doc.setTextColor(isWarnBadge ? 15 : 255, isWarnBadge ? 15 : 255, isWarnBadge ? 20 : 255);
      doc.text(ctrlLabel.slice(0, 16), fiaX + fiaW / 2, curY + (isA5 ? 6.1 : 6.8), { align: 'center' });
    } else {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(isA5 ? 6.2 : 7.2);
      doc.setTextColor(100, 106, 118);
      doc.text(row.stageBlockKind || 'DESL', fiaX + fiaW / 2, curY + 7, { align: 'center' });
    }

    doc.setFont('courier', 'bold');
    doc.setFontSize(isA5 ? 8.5 : 10.5);
    doc.setTextColor(18, 20, 26);
    doc.text(formatCapDeg(row.cap), fiaX + fiaW / 2, curY + rowH / 2 + 4, { align: 'center' });

    // 4) Notas & Perigos
    const obsX = colX[3];
    const obsW = colWidths[3];
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(isA5 ? 6.6 : 7.6);
    doc.setTextColor(18, 18, 22);
    noteLines.forEach((ln, li) => {
      if (curY + 4.5 + li * (isA5 ? 3.2 : 3.8) < curY + rowH - (hasDanger ? 6 : 2)) {
        doc.text(ln, obsX + 2.4, curY + 4.6 + li * (isA5 ? 3.2 : 3.8));
      }
    });

    if (hasDanger && row.dangerLevel) {
      const skullY = curY + rowH - 3.8;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(isA5 ? 6 : 7);
      doc.setTextColor(180, 20, 20);
      doc.text(`PERIGO ${row.dangerLevel}`, obsX + 2.4, skullY + 0.8);
      for (let s = 0; s < row.dangerLevel; s += 1) {
        drawSkullVector(doc, obsX + obsW - 4.2 - s * 4.8, skullY, isA5 ? 1.6 : 2.0);
      }
    }

    curY += rowH;
  }

  // Fechamento: resumo + anotações do competidor.
  doc.addPage();
  let notesY = drawPitstopDocumentHeader(doc, {
    docTitle: roadbookDocTitle,
    eventName: event.name,
    dateStr: event.date,
    locationStr: event.location,
    subtitleRight: `Total: ${itinerary.totals.totalKm.toFixed(2)} km`,
    pageFormat,
  });
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(isA5 ? 10 : 12);
  doc.setTextColor(18, 18, 22);
  doc.text('RESUMO E ANOTAÇÕES DO COMPETIDOR', marginX, notesY + 6);
  doc.setFontSize(isA5 ? 7.4 : 8.6);
  doc.setTextColor(60, 65, 75);
  const summaryLines = [
    `PE ${itinerary.totals.peKm.toFixed(2)} km (${itinerary.totals.pePercent.toFixed(0)}%) · Enlace ${itinerary.totals.liaisonKm.toFixed(2)} km · Total ${itinerary.totals.totalKm.toFixed(2)} km`,
    `${itinerary.waypointCount} referências/waypoints · ${recalculated.sections.length} blocos`,
    typeof itinerary.maxLatenessMin === 'number'
      ? `Atraso máximo por CH: ${itinerary.maxLatenessMin} min`
      : '',
    typeof itinerary.fuelRangeKm === 'number' && itinerary.fuelRangeKm > 0
      ? `Autonomia de combustível informada: ${itinerary.fuelRangeKm} km`
      : '',
  ].filter(Boolean);
  summaryLines.forEach((line, idx) => {
    doc.text(line, marginX, notesY + 13 + idx * 5);
  });
  notesY += 16 + summaryLines.length * 5;
  doc.setDrawColor(190, 195, 205);
  doc.setLineWidth(0.25);
  while (notesY < maxPageY - 4) {
    doc.line(marginX, notesY, marginX + usableW, notesY);
    notesY += isA5 ? 8 : 9;
  }

  stampPageNumbers(doc, new Date().toLocaleString('pt-BR'), pageFormat);
  const bytes = new Uint8Array(doc.output('arraybuffer'));
  await saveOrShareGeneratedFile({
    filename: `livro_bordo_velocidade_${pageFormat}_${sanitizeFileSlug(event.name)}.pdf`,
    mimeType: 'application/pdf',
    data: bytes,
    shareTitle: `Livro de Bordo CBA/FIA — ${event.name}`,
  });
}

export async function exportRoadbookOfficialPdf(
  event: RallyEvent,
  options?: {
    speedMode?: RoadbookSpeedMode;
    pageFormat?: 'a4' | 'a5';
    creatorMode?: RoadbookCreatorMode;
  }
): Promise<void> {
  if (options?.creatorMode === 'velocidade') {
    await exportStageRoadbookOfficialPdf(event, { pageFormat: options?.pageFormat || 'a4' });
    return;
  }

  await ensureGufoEmblemPng();
  const pageFormat: 'a4' | 'a5' = options?.pageFormat || 'a4';
  const isA5 = pageFormat === 'a5';
  const marginX = isA5 ? 8 : 10;
  const usableW = isA5 ? 132 : 190;
  const maxPageY = isA5 ? 196 : 282;

  const rawTulipas = event.roadbook?.tulipas || [];
  const inferredMode: RoadbookSpeedMode =
    options?.speedMode ||
    event.roadbook?.speedMode ||
    event.defaultSpeedMode ||
    (roadbookSupportsAbcSpeeds(event.roadbook) ? 'abc' : 'single');

  const fullRecalc = calculateRoadbookIdealTimes(rawTulipas, inferredMode);
  const secretIndices = new Set(
    (event.pcs || [])
      .filter((p) => p.hiddenFromRoadbook && typeof p.sourceTulipaIndex === 'number')
      .map((p) => p.sourceTulipaIndex as number)
  );
  const visibleOnly = fullRecalc.filter(
    (t, idx) => !t.isHiddenSecretPc && !secretIndices.has(idx)
  );
  const tulipas = visibleOnly.map((t, idx) => {
    const prevVisible = idx > 0 ? visibleOnly[idx - 1] : null;
    const interKm = prevVisible
      ? Number(Math.max(0, t.totalKm - prevVisible.totalKm).toFixed(3))
      : 0;
    return {
      ...t,
      tulipa: idx + 1,
      interKm,
    };
  });

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: pageFormat });
  const cache = new Map<string, string>();
  const pngList = await Promise.all(
    tulipas.map((row) => rasterizeTulipaToPngDataUrl(row, cache))
  );

  // Colunas oficiais proporcionais (A4 = 190mm, A5 = 132mm)
  const colWidths = isA5 ? [21, 22, 19, 28, 42] : [30, 32, 28, 40, 60];
  const colX = [
    marginX,
    marginX + colWidths[0],
    marginX + colWidths[0] + colWidths[1],
    marginX + colWidths[0] + colWidths[1] + colWidths[2],
    marginX + colWidths[0] + colWidths[1] + colWidths[2] + colWidths[3],
  ];
  const headers = ['DISTÂNCIA', 'TULIPA', 'MÉDIA', 'TEMPO', 'OBSERVAÇÕES'];

  const drawTableHeader = (y: number): number => {
    doc.setFillColor(235, 237, 242);
    doc.setDrawColor(40, 40, 45);
    doc.setLineWidth(0.35);
    doc.rect(marginX, y, usableW, 7, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(isA5 ? 6.2 : 7.5);
    doc.setTextColor(20, 20, 24);
    headers.forEach((h, idx) => {
      if (idx > 0) {
        doc.line(colX[idx], y, colX[idx], y + 7);
      }
      doc.text(h, colX[idx] + colWidths[idx] / 2, y + 4.7, { align: 'center' });
    });
    return y + 7;
  };

  let curY = drawPitstopDocumentHeader(doc, {
    docTitle: `Livro de Bordo Oficial (${pageFormat.toUpperCase()})`,
    eventName: event.name,
    dateStr: event.date,
    locationStr: event.location,
    subtitleRight:
      inferredMode === 'abc'
        ? 'Médias A (Grad/4x4) · B (Tur) · C (Nov)'
        : 'Média Única Oficial',
    pageFormat,
  });
  curY = drawTableHeader(curY);

  if (tulipas.length === 0) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.setTextColor(80, 85, 95);
    doc.text('Nenhuma referência cadastrada na planilha deste evento.', marginX + usableW / 2, curY + 18, {
      align: 'center',
    });
  }

  for (let i = 0; i < tulipas.length; i += 1) {
    const row = tulipas[i];
    const prev = i > 0 ? tulipas[i - 1] : null;
    const isReset = Boolean(row.resetsOdometer || row.resetOdometer);
    const hasBothDistBadges = isReset && Boolean(row.isCalibrationMark);

    const obsBlocks = buildObsRenderBlocks(doc, row.notes || '', row, colWidths[4] - 6);
    const hasDanger = (row.dangerLevel || 0) > 0;
    const obsContentH = obsBlocks.reduce((sum, blk) => {
      const pad = blk.kind === 'plain' ? 1.5 : 3.2;
      return sum + blk.lines.length * (isA5 ? 3.2 : 3.7) + pad;
    }, 5);
    const neededNotesH = obsContentH + (hasDanger ? 6.8 : 2.0);
    const minDistH = isA5
      ? hasBothDistBadges ? 29.5 : 27.5
      : hasBothDistBadges ? 36.5 : 34.5;
    const rowH = Math.max(minDistH, Math.min(isA5 ? 46 : 58, neededNotesH));

    if (curY + rowH > maxPageY) {
      doc.addPage();
      curY = drawPitstopDocumentHeader(doc, {
        docTitle: `Livro de Bordo Oficial (${pageFormat.toUpperCase()})`,
        eventName: event.name,
        dateStr: event.date,
        locationStr: event.location,
        subtitleRight:
          inferredMode === 'abc'
            ? 'Médias A (Grad/4x4) · B (Tur) · C (Nov)'
            : 'Média Única Oficial',
        pageFormat,
      });
      curY = drawTableHeader(curY);
    }

    // Borda externa da linha
    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(50, 52, 58);
    doc.setLineWidth(0.32);
    doc.rect(marginX, curY, usableW, rowH, 'FD');
    for (let c = 1; c < 5; c += 1) {
      doc.line(colX[c], curY, colX[c], curY + rowH);
    }

    // 1) COLUNA DISTÂNCIA:
    //    Topo: KM Parcial (interKm, pequeno)
    //    Centro: KM Total do trecho (displayKm, negrito gigante 19pt)
    //    Base: tarja preta 0.000 (zeragem) / AFER (aferição)
    const distX = colX[0];
    const distW = colWidths[0];
    const partialVal = row.interKm ?? 0;
    const displayTotalVal = row.displayKm ?? row.totalKm ?? 0;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(75, 80, 90);
    doc.text(partialVal.toFixed(3), distX + distW / 2, curY + 5.6, {
      align: 'center',
    });

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(19);
    doc.setTextColor(12, 12, 15);
    doc.text(displayTotalVal.toFixed(3), distX + distW / 2, curY + 15.2, {
      align: 'center',
    });

    if (isReset && row.isCalibrationMark) {
      doc.setFillColor(18, 18, 22);
      doc.rect(distX + 2, curY + rowH - 11.4, distW - 4, 4.8, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.2);
      doc.setTextColor(255, 255, 255);
      doc.text('AFER', distX + distW / 2, curY + rowH - 7.9, { align: 'center' });

      doc.setFillColor(18, 18, 22);
      doc.rect(distX + 2, curY + rowH - 6.0, distW - 4, 4.8, 'F');
      doc.setFont('courier', 'bold');
      doc.setFontSize(7.8);
      doc.setTextColor(255, 255, 255);
      doc.text('0.000', distX + distW / 2, curY + rowH - 2.4, { align: 'center' });
    } else if (isReset) {
      doc.setFillColor(18, 18, 22);
      doc.rect(distX + 2, curY + rowH - 6.4, distW - 4, 5.2, 'F');
      doc.setFont('courier', 'bold');
      doc.setFontSize(8.2);
      doc.setTextColor(255, 255, 255);
      doc.text('0.000', distX + distW / 2, curY + rowH - 2.7, { align: 'center' });
    } else if (row.isCalibrationMark) {
      doc.setFillColor(18, 18, 22);
      doc.rect(distX + 2, curY + rowH - 6.4, distW - 4, 5.2, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.2);
      doc.setTextColor(255, 255, 255);
      doc.text('AFER', distX + distW / 2, curY + rowH - 2.7, { align: 'center' });
    }

    // 2) COLUNA TULIPA (Diagrama SVG rasterizado + # no canto inferior direito)
    const tulX = colX[1];
    const tulW = colWidths[1];
    const imgSize = Math.min(tulW - 6, rowH - 5, 26);
    const png = pngList[i];
    if (png) {
      doc.addImage(
        png,
        'PNG',
        tulX + (tulW - imgSize) / 2,
        curY + (rowH - imgSize) / 2 - 0.5,
        imgSize,
        imgSize
      );
    }
    doc.setFillColor(255, 255, 255);
    doc.rect(tulX + tulW - 9.5, curY + rowH - 5.3, 8.8, 4.6, 'F');
    doc.setFont('courier', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(15, 15, 20);
    doc.text(`#${row.tulipa}`, tulX + tulW - 1.4, curY + rowH - 1.9, { align: 'right' });

    // 3) COLUNA MÉDIA (Limpa: exibida somente na Linha 1, em trocas de regime/média/bloco ou em N)
    const medX = colX[2];
    const medW = colWidths[2];
    const rowType = row.type || 'V';
    const prevType = prev ? prev.type || 'V' : null;

    if (rowType === 'N') {
      const nA = getTulipaTdnMsForTier(row, 'A');
      const nB = getTulipaTdnMsForTier(row, 'B');
      const nC = getTulipaTdnMsForTier(row, 'C');
      const lblA = formatTdnDurationLabel(nA);
      const lblB = formatTdnDurationLabel(nB);
      const lblC = formatTdnDurationLabel(nC);
      const hasDistinctAbc =
        inferredMode === 'abc' && (lblA !== lblB || lblB !== lblC);

      const boxW = medW - 6;
      const boxX = medX + 3;
      const headH = 5.0;

      if (hasDistinctAbc) {
        const tierH = 5.2;
        const boxH = headH + tierH * 3;
        const boxY = curY + (rowH - boxH) / 2;
        doc.setFillColor(246, 248, 250);
        doc.setDrawColor(50, 54, 62);
        doc.setLineWidth(0.32);
        doc.rect(boxX, boxY, boxW, boxH, 'FD');

        doc.setFillColor(30, 34, 42);
        doc.rect(boxX, boxY, boxW, headH, 'F');
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.8);
        doc.setTextColor(255, 255, 255);
        doc.text('N', medX + medW / 2, boxY + 3.7, { align: 'center' });

        doc.setDrawColor(180, 185, 195);
        doc.setLineWidth(0.2);
        doc.line(boxX, boxY + headH + tierH, boxX + boxW, boxY + headH + tierH);
        doc.line(boxX, boxY + headH + tierH * 2, boxX + boxW, boxY + headH + tierH * 2);

        [
          { tag: 'A', val: lblA, yOff: boxY + headH + 3.8 },
          { tag: 'B', val: lblB, yOff: boxY + headH + tierH + 3.8 },
          { tag: 'C', val: lblC, yOff: boxY + headH + tierH * 2 + 3.8 },
        ].forEach((tr) => {
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(6.6);
          doc.setTextColor(100, 106, 118);
          doc.text(tr.tag, boxX + 2.2, tr.yOff);
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(9.2);
          doc.setTextColor(12, 14, 18);
          doc.text(tr.val, boxX + boxW - 2.4, tr.yOff, { align: 'right' });
        });
      } else {
        const boxH = 15;
        const boxY = curY + (rowH - boxH) / 2;
        doc.setFillColor(246, 248, 250);
        doc.setDrawColor(50, 54, 62);
        doc.setLineWidth(0.32);
        doc.rect(boxX, boxY, boxW, boxH, 'FD');
        doc.setFillColor(30, 34, 42);
        doc.rect(boxX, boxY, boxW, 5.2, 'F');
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.8);
        doc.setTextColor(255, 255, 255);
        doc.text('N', medX + medW / 2, boxY + 3.8, { align: 'center' });
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(10.5);
        doc.setTextColor(15, 23, 42);
        doc.text(lblA, medX + medW / 2, boxY + 11.8, { align: 'center' });
      }
    } else if (rowType === 'D') {
      const dA = getTulipaTdnMsForTier(row, 'A');
      const dB = getTulipaTdnMsForTier(row, 'B');
      const dC = getTulipaTdnMsForTier(row, 'C');
      const prevDA = prev ? getTulipaTdnMsForTier(prev, 'A') : null;
      const prevDB = prev ? getTulipaTdnMsForTier(prev, 'B') : null;
      const prevDC = prev ? getTulipaTdnMsForTier(prev, 'C') : null;

      const labelA =
        dA && dA > 0
          ? formatTdnDurationLabel(dA)
          : `${Math.round(row.avgSpeedKmhA ?? row.avgSpeedKmh ?? 0)}`;
      const labelB =
        dB && dB > 0
          ? formatTdnDurationLabel(dB)
          : `${Math.round(row.avgSpeedKmhB ?? row.avgSpeedKmh ?? 0)}`;
      const labelC =
        dC && dC > 0
          ? formatTdnDurationLabel(dC)
          : `${Math.round(row.avgSpeedKmhC ?? row.avgSpeedKmh ?? 0)}`;

      const changed =
        i === 0 ||
        prevType === 'N' ||
        prevType !== 'D' ||
        row.section !== prev?.section ||
        dA !== prevDA ||
        (inferredMode === 'abc' && (dB !== prevDB || dC !== prevDC));

      if (changed) {
        const boxW = medW - 6;
        const boxX = medX + 3;
        const headH = 5.0;

        if (inferredMode === 'abc') {
          const tierH = 5.2;
          const boxH = headH + tierH * 3;
          const boxY = curY + (rowH - boxH) / 2;

          doc.setFillColor(248, 250, 252);
          doc.setDrawColor(50, 54, 62);
          doc.setLineWidth(0.3);
          doc.rect(boxX, boxY, boxW, boxH, 'FD');

          doc.setFillColor(30, 34, 42);
          doc.rect(boxX, boxY, boxW, headH, 'F');
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(7.8);
          doc.setTextColor(255, 255, 255);
          doc.text('D', medX + medW / 2, boxY + 3.7, { align: 'center' });

          doc.setDrawColor(180, 185, 195);
          doc.setLineWidth(0.2);
          doc.line(boxX, boxY + headH + tierH, boxX + boxW, boxY + headH + tierH);
          doc.line(boxX, boxY + headH + tierH * 2, boxX + boxW, boxY + headH + tierH * 2);

          [
            { tag: 'A', val: labelA, yOff: boxY + headH + 3.8 },
            { tag: 'B', val: labelB, yOff: boxY + headH + tierH + 3.8 },
            { tag: 'C', val: labelC, yOff: boxY + headH + tierH * 2 + 3.8 },
          ].forEach((tr) => {
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(6.6);
            doc.setTextColor(100, 106, 118);
            doc.text(tr.tag, boxX + 2.2, tr.yOff);
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(9.5);
            doc.setTextColor(12, 14, 18);
            doc.text(tr.val, boxX + boxW - 2.4, tr.yOff, { align: 'right' });
          });
        } else {
          const boxH = 13.2;
          const boxY = curY + (rowH - boxH) / 2;
          doc.setFillColor(248, 250, 252);
          doc.setDrawColor(50, 54, 62);
          doc.setLineWidth(0.3);
          doc.rect(boxX, boxY, boxW, boxH, 'FD');
          doc.setFillColor(30, 34, 42);
          doc.rect(boxX, boxY, boxW, headH, 'F');
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(7.8);
          doc.setTextColor(255, 255, 255);
          doc.text('D', medX + medW / 2, boxY + 3.7, { align: 'center' });
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(11.5);
          doc.setTextColor(12, 14, 18);
          doc.text(labelA, medX + medW / 2, boxY + headH + 5.8, { align: 'center' });
        }
      }
    } else if (inferredMode === 'abc') {
      const spdA = Math.round(row.avgSpeedKmhA ?? row.avgSpeedKmh ?? 0);
      const spdB = Math.round(row.avgSpeedKmhB ?? row.avgSpeedKmh ?? 0);
      const spdC = Math.round(row.avgSpeedKmhC ?? row.avgSpeedKmh ?? 0);
      const prevA = prev ? Math.round(prev.avgSpeedKmhA ?? prev.avgSpeedKmh ?? 0) : -1;
      const prevB = prev ? Math.round(prev.avgSpeedKmhB ?? prev.avgSpeedKmh ?? 0) : -1;
      const prevC = prev ? Math.round(prev.avgSpeedKmhC ?? prev.avgSpeedKmh ?? 0) : -1;
      const changed =
        i === 0 ||
        prevType === 'N' ||
        prevType !== rowType ||
        row.section !== prev?.section ||
        spdA !== prevA ||
        spdB !== prevB ||
        spdC !== prevC;

      if (changed) {
        const boxW = medW - 6;
        const boxX = medX + 3;
        const headH = 5.0;
        const tierH = 5.2;
        const boxH = headH + tierH * 3;
        const boxY = curY + (rowH - boxH) / 2;

        doc.setFillColor(248, 250, 252);
        doc.setDrawColor(50, 54, 62);
        doc.setLineWidth(0.3);
        doc.rect(boxX, boxY, boxW, boxH, 'FD');

        doc.setFillColor(30, 34, 42);
        doc.rect(boxX, boxY, boxW, headH, 'F');
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.8);
        doc.setTextColor(255, 255, 255);
        doc.text(rowType, medX + medW / 2, boxY + 3.7, { align: 'center' });

        doc.setDrawColor(180, 185, 195);
        doc.setLineWidth(0.2);
        doc.line(boxX, boxY + headH + tierH, boxX + boxW, boxY + headH + tierH);
        doc.line(boxX, boxY + headH + tierH * 2, boxX + boxW, boxY + headH + tierH * 2);

        const tiers: Array<{ tag: string; spd: number; yOff: number }> = [
          { tag: 'A', spd: spdA, yOff: boxY + headH + 3.8 },
          { tag: 'B', spd: spdB, yOff: boxY + headH + tierH + 3.8 },
          { tag: 'C', spd: spdC, yOff: boxY + headH + tierH * 2 + 3.8 },
        ];
        tiers.forEach((tr) => {
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(6.6);
          doc.setTextColor(100, 106, 118);
          doc.text(tr.tag, boxX + 2.2, tr.yOff);
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(9.5);
          doc.setTextColor(12, 14, 18);
          doc.text(`${tr.spd}`, boxX + boxW - 2.4, tr.yOff, { align: 'right' });
        });
      }
    } else {
      const spd = Math.round(row.avgSpeedKmh ?? 0);
      const prevSpd = prev ? Math.round(prev.avgSpeedKmh ?? 0) : -1;
      const changed =
        i === 0 ||
        prevType === 'N' ||
        prevType !== rowType ||
        row.section !== prev?.section ||
        spd !== prevSpd;

      if (changed) {
        const boxW = medW - 6;
        const boxX = medX + 3;
        const headH = 5.0;
        const bodyH = 8.2;
        const boxH = headH + bodyH;
        const boxY = curY + (rowH - boxH) / 2;

        doc.setFillColor(248, 250, 252);
        doc.setDrawColor(50, 54, 62);
        doc.setLineWidth(0.3);
        doc.rect(boxX, boxY, boxW, boxH, 'FD');

        doc.setFillColor(30, 34, 42);
        doc.rect(boxX, boxY, boxW, headH, 'F');
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.8);
        doc.setTextColor(255, 255, 255);
        doc.text(rowType, medX + medW / 2, boxY + 3.7, { align: 'center' });

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(12);
        doc.setTextColor(12, 14, 18);
        doc.text(`${spd}`, medX + medW / 2, boxY + headH + 5.8, { align: 'center' });
      }
    }

    // 4) COLUNA TEMPO: Trecho sequencial no topo + 3 tempos acumulados (0:00:00.00)
    const tmpX = colX[3];
    const tmpW = colWidths[3];
    const sectionPrefix = row.type || 'V';
    const sectionNum = row.section ?? 1;
    doc.setFillColor(238, 240, 245);
    doc.rect(tmpX + 2, curY + 2, tmpW - 4, 5.2, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(25, 25, 30);
    doc.text(`${sectionPrefix} ${sectionNum}`, tmpX + tmpW / 2, curY + 5.7, {
      align: 'center',
    });

    if (inferredMode === 'abc') {
      const tA = formatIdealSingleHourCentisMs(row.idealTimeMsA ?? row.idealTimeMs ?? 0);
      const tB = formatIdealSingleHourCentisMs(row.idealTimeMsB ?? row.idealTimeMs ?? 0);
      const tC = formatIdealSingleHourCentisMs(row.idealTimeMsC ?? row.idealTimeMs ?? 0);
      const rowsTime = [
        { tag: 'A', val: tA, yOff: curY + 12.6 },
        { tag: 'B', val: tB, yOff: curY + 18.8 },
        { tag: 'C', val: tC, yOff: curY + 25.0 },
      ];
      rowsTime.forEach((rt) => {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7);
        doc.setTextColor(80, 84, 92);
        doc.text(rt.tag, tmpX + 3.2, rt.yOff);
        doc.setFont('courier', 'bold');
        doc.setFontSize(8.4);
        doc.setTextColor(12, 12, 16);
        doc.text(rt.val, tmpX + tmpW - 3, rt.yOff, { align: 'right' });
      });
    } else {
      const tSingle = formatIdealSingleHourCentisMs(row.idealTimeMs ?? 0);
      doc.setFont('courier', 'bold');
      doc.setFontSize(10.2);
      doc.setTextColor(12, 12, 16);
      doc.text(tSingle, tmpX + tmpW / 2, curY + rowH / 2 + 3.5, { align: 'center' });
    }

    // 5) COLUNA OBSERVAÇÕES: caixa alta + tarjas invertidas pretas + tarjas azuis/verdes + caveiras
    const obsX = colX[4];
    const obsW = colWidths[4];
    let textCursorY = curY + 3.4;
    const maxObsBottomY = curY + rowH - (hasDanger ? 7.8 : 2.0);

    for (const blk of obsBlocks) {
      const lineH = 3.7;
      const boxPadTop = blk.kind === 'plain' ? 0 : 1.3;
      const boxH = blk.lines.length * lineH + (blk.kind === 'plain' ? 0.5 : 2.2);
      if (textCursorY + boxH > maxObsBottomY + 1.5) break;

      if (blk.kind === 'stage_banner') {
        doc.setFillColor(3, 105, 161);
        doc.rect(obsX + 2, textCursorY, obsW - 4, boxH, 'F');
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.6);
        doc.setTextColor(255, 255, 255);
        blk.lines.forEach((ln, li) => {
          doc.text(ln, obsX + obsW / 2, textCursorY + boxPadTop + 2.7 + li * lineH, {
            align: 'center',
          });
        });
        textCursorY += boxH + 1.4;
      } else if (blk.kind === 'black_banner') {
        doc.setFillColor(18, 18, 22);
        doc.rect(obsX + 2, textCursorY, obsW - 4, boxH, 'F');
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.6);
        doc.setTextColor(255, 255, 255);
        blk.lines.forEach((ln, li) => {
          doc.text(ln, obsX + obsW / 2, textCursorY + boxPadTop + 2.7 + li * lineH, {
            align: 'center',
          });
        });
        textCursorY += boxH + 1.4;
      } else {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.6);
        doc.setTextColor(18, 18, 22);
        blk.lines.forEach((ln, li) => {
          doc.text(ln, obsX + 2.6, textCursorY + 2.8 + li * lineH);
        });
        textCursorY += blk.lines.length * lineH + 1.4;
      }
    }

    if (hasDanger && row.dangerLevel) {
      const level = row.dangerLevel;
      const skullY = curY + rowH - 4.2;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7);
      doc.setTextColor(180, 20, 20);
      doc.text(`PERIGO ${level}`, obsX + 2.5, skullY + 1);
      for (let s = 0; s < level; s += 1) {
        drawSkullVector(doc, obsX + obsW - 4.5 - s * 5.2, skullY, 2.0);
      }
    }

    curY += rowH;
  }

  stampPageNumbers(doc, new Date().toLocaleString('pt-BR'), pageFormat);
  const bytes = new Uint8Array(doc.output('arraybuffer'));
  await saveOrShareGeneratedFile({
    filename: `livro_bordo_${pageFormat}_${sanitizeFileSlug(event.name)}.pdf`,
    mimeType: 'application/pdf',
    data: bytes,
    shareTitle: `Livro de Bordo — ${event.name}`,
  });
}

function dataUrlToUint8Array(dataUrl: string): Uint8Array {
  const base64 = dataUrl.split(',')[1] || '';
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Exportação Pacote Digital Brasileiro (.NBP / .RBK):
 * ZIP com imagens PNG rasterizadas das tulipas + roadbook.xml + planilha.txt + metadata.json
 */
export async function exportRoadbookDigitalZipPackage(
  event: RallyEvent,
  options: {
    ext: 'nbp' | 'rbk';
    creatorMode: RoadbookCreatorMode;
    speedMode?: RoadbookSpeedMode;
  }
): Promise<void> {
  const isStage = options.creatorMode === 'velocidade';
  const rawTulipas = isStage ? event.stageRoadbook?.tulipas || [] : event.roadbook?.tulipas || [];
  const rawTrack = (isStage ? event.stageTrack || [] : event.officialTrack || []) as StageTrackPoint[];
  const sections = isStage ? event.stageSections || [] : [];

  const filteredTulipas = isStage
    ? recalculateStageRoadbook(rawTulipas, sections, rawTrack).tulipas
    : calculateRoadbookIdealTimes(
        rawTulipas.filter((t) => !t.isHiddenSecretPc),
        options.speedMode || event.defaultSpeedMode || 'abc'
      );

  const zip = new JSZip();
  const imgFolder = zip.folder('images');
  const cache = new Map<string, string>();
  const xmlRows: string[] = [];
  const txtRows: string[] = [];

  for (let i = 0; i < filteredTulipas.length; i += 1) {
    const row = filteredTulipas[i];
    const refNum = i + 1;
    const imgFileName = `REF_${String(refNum).padStart(4, '0')}.png`;
    const pngUrl = await rasterizeTulipaToPngDataUrl(row, cache);
    if (pngUrl && imgFolder) {
      imgFolder.file(imgFileName, dataUrlToUint8Array(pngUrl));
    }

    const ctrl = getStageControlBadgeLabel(row.stageControlKind, row.chLabel, row.maxSpeedZvcKmh);
    const noteClean = (row.notes || `Referência #${refNum}`).replace(/[\r\n]+/g, ' ').trim();
    const esc = (s: string) =>
      s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

    xmlRows.push(
      `  <tulipa num="${refNum}" type="${esc(row.type || 'V')}" section="${row.section ?? 1}" km_total="${row.totalKm.toFixed(3)}" km_parcial="${(row.interKm ?? 0).toFixed(3)}" cap="${row.cap ?? ''}" lat="${row.lat.toFixed(6)}" lon="${row.lon.toFixed(6)}" vel_a="${row.avgSpeedKmhA ?? row.avgSpeedKmh ?? 0}" vel_b="${row.avgSpeedKmhB ?? row.avgSpeedKmh ?? 0}" vel_c="${row.avgSpeedKmhC ?? row.avgSpeedKmh ?? 0}" tempo="${esc(row.idealTimeStr || '0:00:00.00')}" control="${esc(ctrl || '')}" zera="${row.resetsOdometer ? '1' : '0'}" perigo="${row.dangerLevel ?? 0}" img="images/${imgFileName}" notes="${esc(noteClean)}" />`
    );

    txtRows.push(
      `${refNum}|${row.type || 'V'}|${row.section ?? 1}|${row.totalKm.toFixed(3)}|${(row.interKm ?? 0).toFixed(3)}|${row.avgSpeedKmhA ?? row.avgSpeedKmh ?? 0}|${row.idealTimeStr || '0:00:00.00'}|${row.lat.toFixed(6)}|${row.lon.toFixed(6)}|${row.cap ?? ''}|${noteClean}`
    );
  }

  const xmlContent = `<?xml version="1.0" encoding="UTF-8"?>\n<roadbook event="${event.name.replace(/"/g, '')}" date="${event.date}" mode="${options.creatorMode}">\n${xmlRows.join('\n')}\n</roadbook>\n`;
  zip.file('roadbook.xml', xmlContent);
  zip.file('planilha.txt', txtRows.join('\n'));
  zip.file(
    'metadata.json',
    JSON.stringify(
      {
        format: `gufo-${options.ext}-v1`,
        creatorMode: options.creatorMode,
        eventName: event.name,
        date: event.date,
        odometerCalibrationFactor: event.odometerCalibrationFactor ?? 1,
        stageSections: sections,
        tulipasCount: filteredTulipas.length,
        exportedAtIso: new Date().toISOString(),
      },
      null,
      2
    )
  );

  const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  await saveOrShareGeneratedFile({
    filename: `${sanitizeFileSlug(event.name)}_${options.creatorMode}.${options.ext}`,
    mimeType: 'application/zip',
    data: bytes,
    shareTitle: `Livro Digital .${options.ext.toUpperCase()} — ${event.name}`,
  });
}

export async function exportRoadbookOpenRallyGpx(
  event: RallyEvent,
  creatorMode: RoadbookCreatorMode
): Promise<void> {
  const isStage = creatorMode === 'velocidade';
  const tulipas = isStage ? event.stageRoadbook?.tulipas || [] : event.roadbook?.tulipas || [];
  const track = (isStage ? event.stageTrack || [] : event.officialTrack || []) as StageTrackPoint[];
  const sections = isStage ? event.stageSections || [] : [];

  const xml = buildOpenRallyGpxXml({
    eventName: event.name,
    creatorMode,
    tulipas: tulipas.filter((t) => !t.isHiddenSecretPc),
    track,
    sections,
  });

  await saveOrShareGeneratedFile({
    filename: `${sanitizeFileSlug(event.name)}_${creatorMode}_openrally.gpx`,
    mimeType: 'application/gpx+xml',
    data: xml,
    shareTitle: `GPX OpenRally — ${event.name}`,
  });
}

export async function exportRoadbookKml(
  event: RallyEvent,
  creatorMode: RoadbookCreatorMode
): Promise<void> {
  const isStage = creatorMode === 'velocidade';
  const tulipas = isStage ? event.stageRoadbook?.tulipas || [] : event.roadbook?.tulipas || [];
  const track = (isStage ? event.stageTrack || [] : event.officialTrack || []) as StageTrackPoint[];
  const sections = isStage ? event.stageSections || [] : [];

  const xml = buildColoredStageKmlXml({
    eventName: event.name,
    creatorMode,
    tulipas: tulipas.filter((t) => !t.isHiddenSecretPc),
    track,
    sections,
  });

  await saveOrShareGeneratedFile({
    filename: `${sanitizeFileSlug(event.name)}_${creatorMode}.kml`,
    mimeType: 'application/vnd.google-earth.kml+xml',
    data: xml,
    shareTitle: `KML Google Earth — ${event.name}`,
  });
}

export async function exportStartListOfficialPdf(event: RallyEvent): Promise<void> {
  await ensureGufoEmblemPng();
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const generatedStr = new Date().toLocaleString('pt-BR');
  const confirmedTeams = (event.teams || []).filter(
    (t) => !t.registrationStatus || t.registrationStatus === 'confirmed'
  );

  let curY = drawPitstopDocumentHeader(doc, {
    docTitle: 'Lista Oficial de Largada',
    eventName: event.name,
    dateStr: event.date,
    locationStr: event.location,
    subtitleRight: `${confirmedTeams.length} duplas confirmadas`,
  });

  const drawGroupHeader = (cat: string, y: number): number => {
    doc.setFillColor(24, 24, 29);
    doc.rect(10, y, 190, 7.5, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(251, 191, 36);
    doc.text(`CATEGORIA ${cat.toUpperCase()}`, 13, y + 5.1);

    const thY = y + 7.5;
    doc.setFillColor(235, 237, 242);
    doc.setDrawColor(60, 62, 68);
    doc.setLineWidth(0.3);
    doc.rect(10, thY, 190, 6.5, 'FD');
    doc.setFontSize(7.5);
    doc.setTextColor(20, 20, 25);
    doc.text('Nº', 18, thY + 4.4, { align: 'center' });
    doc.text('LARGADA', 38, thY + 4.4, { align: 'center' });
    doc.text('PILOTO / NAVEGADOR', 55, thY + 4.4);
    doc.text('VEÍCULO', 148, thY + 4.4);
    return thY + 6.5;
  };

  let anyRendered = false;
  const orderedCategories = resolveEventCategories({ ...event, teams: confirmedTeams });

  for (const cat of orderedCategories) {
    const catTeams = confirmedTeams
      .filter((t) => t.category === cat)
      .slice()
      .sort((a, b) => (a.startTime || '').localeCompare(b.startTime || ''));

    if (catTeams.length === 0) continue;
    anyRendered = true;

    if (curY + 22 > 280) {
      doc.addPage();
      curY = drawPitstopDocumentHeader(doc, {
        docTitle: 'Lista Oficial de Largada',
        eventName: event.name,
        dateStr: event.date,
        locationStr: event.location,
        subtitleRight: `${confirmedTeams.length} duplas confirmadas`,
      });
    }

    curY = drawGroupHeader(cat, curY);

    for (let i = 0; i < catTeams.length; i += 1) {
      const team = catTeams[i];
      const rowH = 9.5;
      if (curY + rowH > 280) {
        doc.addPage();
        curY = drawPitstopDocumentHeader(doc, {
          docTitle: 'Lista Oficial de Largada',
          eventName: event.name,
          dateStr: event.date,
          locationStr: event.location,
          subtitleRight: `${confirmedTeams.length} duplas confirmadas`,
        });
        curY = drawGroupHeader(cat, curY);
      }

      doc.setFillColor(i % 2 === 0 ? 255 : 248, i % 2 === 0 ? 255 : 249, i % 2 === 0 ? 255 : 252);
      doc.setDrawColor(190, 195, 205);
      doc.setLineWidth(0.25);
      doc.rect(10, curY, 190, rowH, 'FD');

      doc.setFont('courier', 'bold');
      doc.setFontSize(9.5);
      doc.setTextColor(15, 15, 20);
      doc.text(team.carNumber, 18, curY + 6.2, { align: 'center' });

      doc.setTextColor(180, 20, 20);
      doc.text(team.startTime, 38, curY + 6.2, { align: 'center' });

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.setTextColor(20, 20, 26);
      doc.text(`${team.pilotName} / ${team.navigatorName}`.slice(0, 48), 55, curY + 6.2);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(65, 70, 80);
      doc.text((team.vehicle || 'Não informado').slice(0, 28), 148, curY + 6.2);

      curY += rowH;
    }

    curY += 5;
  }

  if (!anyRendered) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.setTextColor(80, 85, 95);
    doc.text('Nenhuma dupla inscrita neste evento.', 105, curY + 20, { align: 'center' });
  }

  stampPageNumbers(doc, generatedStr);
  const bytes = new Uint8Array(doc.output('arraybuffer'));
  await saveOrShareGeneratedFile({
    filename: `lista_largada_${sanitizeFileSlug(event.name)}.pdf`,
    mimeType: 'application/pdf',
    data: bytes,
    shareTitle: `Lista de Largada — ${event.name}`,
  });
}

export async function exportEntrantsListOfficialPdf(event: RallyEvent): Promise<void> {
  await ensureGufoEmblemPng();
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const generatedStr = new Date().toLocaleString('pt-BR');
  const allTeams = event.teams || [];
  const confirmedCount = allTeams.filter(
    (t) => !t.registrationStatus || t.registrationStatus === 'confirmed'
  ).length;
  const pendingCount = allTeams.filter((t) => t.registrationStatus === 'pending').length;

  let curY = drawPitstopDocumentHeader(doc, {
    docTitle: 'Lista Geral de Inscritos',
    eventName: event.name,
    dateStr: event.date,
    locationStr: event.location,
    subtitleRight: `${confirmedCount} confirmadas${pendingCount > 0 ? ` · ${pendingCount} pend.` : ''}`,
  });

  const drawGroupHeader = (cat: string, y: number): number => {
    doc.setFillColor(24, 24, 29);
    doc.rect(10, y, 190, 7.5, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(251, 191, 36);
    doc.text(`CATEGORIA ${cat.toUpperCase()}`, 13, y + 5.1);

    const thY = y + 7.5;
    doc.setFillColor(235, 237, 242);
    doc.setDrawColor(60, 62, 68);
    doc.setLineWidth(0.3);
    doc.rect(10, thY, 190, 6.5, 'FD');
    doc.setFontSize(7.4);
    doc.setTextColor(20, 20, 25);
    doc.text('Nº', 18, thY + 4.4, { align: 'center' });
    doc.text('PILOTO / NAVEGADOR', 30, thY + 4.4);
    doc.text('VEÍCULO', 120, thY + 4.4);
    doc.text('STATUS', 197, thY + 4.4, { align: 'right' });
    return thY + 6.5;
  };

  let anyRendered = false;
  const orderedCategories = resolveEventCategories({ ...event, teams: allTeams });

  for (const cat of orderedCategories) {
    const catTeams = allTeams
      .filter((t) => t.category === cat)
      .slice()
      .sort((a, b) => Number(a.carNumber || 0) - Number(b.carNumber || 0));

    if (catTeams.length === 0) continue;
    anyRendered = true;

    if (curY + 22 > 280) {
      doc.addPage();
      curY = drawPitstopDocumentHeader(doc, {
        docTitle: 'Lista Geral de Inscritos',
        eventName: event.name,
        dateStr: event.date,
        locationStr: event.location,
        subtitleRight: `${confirmedCount} confirmadas`,
      });
    }

    curY = drawGroupHeader(cat, curY);

    for (let i = 0; i < catTeams.length; i += 1) {
      const team = catTeams[i];
      const rowH = 10.5;
      if (curY + rowH > 280) {
        doc.addPage();
        curY = drawPitstopDocumentHeader(doc, {
          docTitle: 'Lista Geral de Inscritos',
          eventName: event.name,
          dateStr: event.date,
          locationStr: event.location,
          subtitleRight: `${confirmedCount} confirmadas`,
        });
        curY = drawGroupHeader(cat, curY);
      }

      doc.setFillColor(i % 2 === 0 ? 255 : 248, i % 2 === 0 ? 255 : 249, i % 2 === 0 ? 255 : 252);
      doc.setDrawColor(190, 195, 205);
      doc.setLineWidth(0.25);
      doc.rect(10, curY, 190, rowH, 'FD');

      doc.setFont('courier', 'bold');
      doc.setFontSize(9.5);
      doc.setTextColor(15, 15, 20);
      doc.text(team.carNumber || '-', 18, curY + 6.6, { align: 'center' });

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.4);
      doc.setTextColor(20, 20, 26);
      doc.text(`${team.pilotName} / ${team.navigatorName}`.slice(0, 44), 30, curY + 4.8);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.2);
      doc.setTextColor(90, 95, 105);
      const emailInfo = [team.pilotEmail, team.navigatorEmail].filter(Boolean).join(' · ');
      doc.text((emailInfo || 'Sem e-mail').slice(0, 52), 30, curY + 8.8);

      doc.setFontSize(8);
      doc.setTextColor(45, 50, 60);
      doc.text((team.vehicle || 'Não informado').slice(0, 28), 120, curY + 6.6);

      const status = team.registrationStatus || 'confirmed';
      const statusLabel =
        status === 'pending' ? 'PENDENTE' : status === 'rejected' ? 'RECUSADA' : 'CONFIRMADA';
      if (status === 'confirmed') doc.setTextColor(5, 120, 75);
      else if (status === 'pending') doc.setTextColor(180, 105, 0);
      else doc.setTextColor(185, 28, 28);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.6);
      doc.text(statusLabel, 197, curY + 6.6, { align: 'right' });

      curY += rowH;
    }

    curY += 5;
  }

  if (!anyRendered) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.setTextColor(80, 85, 95);
    doc.text('Nenhuma dupla inscrita neste evento.', 105, curY + 20, { align: 'center' });
  }

  stampPageNumbers(doc, generatedStr);
  const bytes = new Uint8Array(doc.output('arraybuffer'));
  await saveOrShareGeneratedFile({
    filename: `lista_inscritos_${sanitizeFileSlug(event.name)}.pdf`,
    mimeType: 'application/pdf',
    data: bytes,
    shareTitle: `Lista Geral de Inscritos — ${event.name}`,
  });
}

export async function exportResultsOfficialPdf(
  event: RallyEvent,
  dataloggers: DataloggerSubmission[]
): Promise<void> {
  await ensureGufoEmblemPng();
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const generatedStr = new Date().toLocaleString('pt-BR');
  const eventSubs = dataloggers
    .filter((d) => d.eventId === event.id)
    .map((d) => normalizeDataloggerSubmissionCba(d));

  // Etapas únicas presentes no evento/apuracão (máx 4 colunas por largura A4)
  const stageSet = new Set<string>();
  event.pcs.forEach((pc) => {
    if (pc.stageName) stageSet.add(pc.stageName);
  });
  eventSubs.forEach((sub) => {
    Object.keys(sub.stageTotals || {}).forEach((st) => stageSet.add(st));
  });
  const stageNames = Array.from(stageSet).slice(0, 4);

  const drawResultsHeader = () => {
    const baseY = drawPitstopDocumentHeader(doc, {
      docTitle: 'Classificação & Resultados Oficiais',
      eventName: event.name,
      dateStr: event.date,
      locationStr: event.location,
      subtitleRight: `${eventSubs.length} duplas apuradas`,
    });
    doc.setFillColor(245, 246, 250);
    doc.setDrawColor(210, 214, 220);
    doc.setLineWidth(0.25);
    doc.rect(10, baseY - 1, 190, 5.5, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(35, 38, 46);
    doc.text('Menor pontuação vence', 13, baseY + 2.8);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(95, 100, 110);
    doc.text('Teto: 6.000 pts (>= 600s / NC) · Descartes (N-x) e (N-i)', 197, baseY + 2.8, {
      align: 'right',
    });
    return baseY + 6.5;
  };

  let curY = drawResultsHeader();

  const vehicleMap = new Map<string, string>();
  event.teams.forEach((t) => {
    if (t.vehicle) vehicleMap.set(t.teamId, t.vehicle);
  });

  const drawStandingsHeader = (cat: RallyCategory, y: number): number => {
    doc.setFillColor(24, 24, 29);
    doc.rect(10, y, 190, 7.5, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(251, 191, 36);
    doc.text(`CLASSIFICAÇÃO · ${cat.toUpperCase()}`, 13, y + 5.1);

    const thY = y + 7.5;
    doc.setFillColor(235, 237, 242);
    doc.setDrawColor(60, 62, 68);
    doc.setLineWidth(0.3);
    doc.rect(10, thY, 190, 6.5, 'FD');
    doc.setFontSize(7.2);
    doc.setTextColor(20, 20, 25);
    doc.text('POS', 15.5, thY + 4.4, { align: 'center' });
    doc.text('Nº', 26, thY + 4.4, { align: 'center' });
    doc.text('DUPLA / VEÍCULO', 34, thY + 4.4);

    const stageSpan = 72;
    const stageStartX = 112;
    const stageColW = stageNames.length > 0 ? stageSpan / stageNames.length : 0;
    stageNames.forEach((st, idx) => {
      doc.text(
        st.toUpperCase().slice(0, 9),
        stageStartX + idx * stageColW + stageColW / 2,
        thY + 4.4,
        { align: 'center' }
      );
    });
    doc.text('TOTAL PTS', 197, thY + 4.4, { align: 'right' });
    return thY + 6.5;
  };

  const orderedCategories = resolveEventCategories(
    event,
    eventSubs.map((s) => s.category)
  );
  let anyRendered = false;
  for (const cat of orderedCategories) {
    const rows = eventSubs
      .filter((s) => s.category === cat)
      .slice()
      .sort((a, b) => a.totalPoints - b.totalPoints);

    if (rows.length === 0) continue;
    anyRendered = true;

    if (curY + 24 > 280) {
      doc.addPage();
      curY = drawResultsHeader();
    }

    curY = drawStandingsHeader(cat, curY);

    const stageSpan = 72;
    const stageStartX = 112;
    const stageColW = stageNames.length > 0 ? stageSpan / stageNames.length : 0;

    for (let idx = 0; idx < rows.length; idx += 1) {
      const sub = rows[idx];
      const rowH = 10.5;
      if (curY + rowH > 280) {
        doc.addPage();
        curY = drawResultsHeader();
        curY = drawStandingsHeader(cat, curY);
      }

      doc.setFillColor(
        idx % 2 === 0 ? 255 : 248,
        idx % 2 === 0 ? 255 : 249,
        idx % 2 === 0 ? 255 : 252
      );
      doc.setDrawColor(190, 195, 205);
      doc.setLineWidth(0.25);
      doc.rect(10, curY, 190, rowH, 'FD');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.5);
      doc.setTextColor(idx === 0 ? 180 : 20, idx === 0 ? 110 : 20, 20);
      doc.text(`${idx + 1}º`, 15.5, curY + 6.5, { align: 'center' });

      doc.setFont('courier', 'bold');
      doc.setFontSize(9);
      doc.setTextColor(20, 20, 26);
      doc.text(sub.carNumber, 26, curY + 6.5, { align: 'center' });

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.2);
      doc.text(`${sub.pilotName} / ${sub.navigatorName}`.slice(0, 38), 34, curY + 4.8);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7);
      doc.setTextColor(95, 100, 110);
      doc.text(
        (vehicleMap.get(sub.teamId) || `Largada ${sub.startTime}`).slice(0, 38),
        34,
        curY + 8.6
      );

      doc.setFont('courier', 'normal');
      doc.setFontSize(8.2);
      doc.setTextColor(35, 38, 46);
      stageNames.forEach((st, sIdx) => {
        const val = sub.stageTotals?.[st] ?? 0;
        doc.text(
          Math.round(val).toLocaleString('pt-BR'),
          stageStartX + sIdx * stageColW + stageColW / 2,
          curY + 6.5,
          { align: 'center' }
        );
      });

      doc.setFont('courier', 'bold');
      doc.setFontSize(10);
      doc.setTextColor(180, 20, 20);
      doc.text(Math.round(sub.totalPoints).toLocaleString('pt-BR'), 197, curY + 6.5, {
        align: 'right',
      });

      curY += rowH;
    }

    curY += 5;
  }

  if (!anyRendered) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.setTextColor(80, 85, 95);
    doc.text('Nenhuma apuração de datalogger disponível para este evento.', 105, curY + 20, {
      align: 'center',
    });
  }

  stampPageNumbers(doc, generatedStr);
  const bytes = new Uint8Array(doc.output('arraybuffer'));
  await saveOrShareGeneratedFile({
    filename: `classificacao_oficial_${sanitizeFileSlug(event.name)}.pdf`,
    mimeType: 'application/pdf',
    data: bytes,
    shareTitle: `Resultados Oficiais — ${event.name}`,
  });
}

export async function exportPitstopEventPackage(event: RallyEvent): Promise<void> {
  const pkg: PitstopEventPackageV1 = {
    format: 'pitstop-event-v1',
    version: 1,
    exportedAtIso: new Date().toISOString(),
    event,
  };
  const json = JSON.stringify(pkg, null, 2);
  await saveOrShareGeneratedFile({
    filename: `${sanitizeFileSlug(event.name)}.pitstop`,
    mimeType: 'application/json',
    data: json,
    shareTitle: `Pacote da Prova — ${event.name}`,
  });
}

export async function parseUniversalRaceFile(
  buffer: ArrayBuffer,
  fileName: string
): Promise<UniversalRaceImportResult> {
  const lower = fileName.toLowerCase();

  if (lower.endsWith('.pitstop') || lower.endsWith('.json')) {
    try {
      const text = new TextDecoder('utf-8').decode(buffer).replace(/^\uFEFF/, '').trim();
      if (text.startsWith('{')) {
        const parsed = JSON.parse(text) as Partial<PitstopEventPackageV1> & Partial<RallyEvent>;
        if (parsed.format === 'pitstop-event-v1' && parsed.event && parsed.event.id) {
          return { kind: 'event_package', event: parsed.event };
        }
        if (parsed.id && Array.isArray(parsed.teams) && Array.isArray(parsed.pcs)) {
          return { kind: 'event_package', event: parsed as RallyEvent };
        }
      }
    } catch {
      // Se não for pacote JSON PitStop, tenta fluxo padrão de planilha abaixo
    }
  }

  const hint = lower.endsWith('.nbp')
    ? 'nbp'
    : lower.endsWith('.bin')
      ? 'bin'
      : lower.endsWith('.rbk')
        ? 'rbk'
        : lower.endsWith('.txt')
          ? 'txt'
          : 'auto';

  const roadbook = await parseNavigationBuffer(buffer, fileName, hint);
  return { kind: 'roadbook', roadbook };
}

export function generateSequentialStartTimes(
  teams: TeamRegistration[],
  firstStartTime: string,
  intervalSec: number,
  options?: {
    categoryOrder?: RallyCategory[];
    preserveOrder?: boolean;
  }
): TeamRegistration[] {
  const cleanMatch = firstStartTime.trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  const hh = cleanMatch ? parseInt(cleanMatch[1], 10) : 9;
  const mm = cleanMatch ? parseInt(cleanMatch[2], 10) : 0;
  const ss = cleanMatch && cleanMatch[3] ? parseInt(cleanMatch[3], 10) : 0;
  const baseSec = hh * 3600 + mm * 60 + ss;
  const step = Math.max(10, Math.round(intervalSec || 60));

  let ordered: TeamRegistration[];
  if (options?.categoryOrder?.length || options?.preserveOrder) {
    const catOrder =
      options?.categoryOrder && options.categoryOrder.length > 0
        ? options.categoryOrder
        : resolveEventCategories({ categoryOrder: [], teams });
    ordered = [];
    for (const cat of catOrder) {
      ordered.push(...teams.filter((t) => t.category === cat));
    }
    const coveredIds = new Set(ordered.map((t) => t.teamId));
    ordered.push(...teams.filter((t) => !coveredIds.has(t.teamId)));
  } else {
    ordered = [...teams].sort((a, b) =>
      a.carNumber.localeCompare(b.carNumber, undefined, { numeric: true })
    );
  }

  return ordered.map((team, idx) => {
    const totalSec = (baseSec + idx * step) % 86400;
    const h = String(Math.floor(totalSec / 3600)).padStart(2, '0');
    const m = String(Math.floor((totalSec % 3600) / 60)).padStart(2, '0');
    const s = String(totalSec % 60).padStart(2, '0');
    return {
      ...team,
      startTime: `${h}:${m}:${s}`,
    };
  });
}

export function formatIdealSummaryPreview(ms: number): string {
  return ms > 0 ? formatElapsedMs(ms) : '00:00:00';
}
