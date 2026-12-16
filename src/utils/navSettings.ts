import { useCallback, useEffect, useState } from 'react';
import {
  generatePairingRoomCode,
  generatePairingRoomPin,
  normalizeRoomCode,
  normalizeRoomPin,
  type BondedBluetoothDevice,
  type PairingRole,
  type PairingTransportMode,
} from './pairingClient';

/**
 * Chave mestra do sistema de Conta & Assinatura PRO.
 * - false: libera 100% das funções PRO sem exigir login ou chamadas /api/auth/*.
 * - true: reativa login, verificação de assinatura e bloqueios FREE/PRO.
 */
export const ENABLE_SUBSCRIPTION_GATE = false;

export type HighlightTheme = 'yellow' | 'blue' | 'green';
export type SensorMode = 'gps' | 'blue';
export type VoiceUnit = 'meters' | 'seconds';
export type AlertStyle = 'voice' | 'beep_short' | 'beep_long' | 'vibration';
export type ScreenOrientationLock = 'auto' | 'portrait' | 'landscape';
export type AppThemeId =
  | 'gufo_red_light'
  | 'branco_puro'
  | 'gelo_profissional'
  | 'aston_british'
  | 'porsche_gt'
  | 'castrol_racing'
  | 'carbono_dark'
  | 'azul_noturno'
  | 'neon_racing';

export interface AppThemeOption {
  id: AppThemeId;
  name: string;
  tag: string;
  scalePct: number;
  description: string;
  bg: string;
  surface: string;
  card: string;
  accent: string;
  accent2: string;
  text: string;
  muted: string;
  border: string;
  fontClass: string;
  darkAccentText?: boolean;
  thinTypography?: boolean;
}

export const APP_THEME_OPTIONS: AppThemeOption[] = [
  // 1-3: Claros / Brancos de Alto Contraste
  {
    id: 'gufo_red_light',
    name: 'GUFO Red Light',
    tag: 'Claro · Oficial',
    scalePct: 100,
    description: 'Fundo branco/gelo limpo (#F8FAFC) com texto nítido e vermelho oficial GUFO (#DC2626).',
    bg: '#F8FAFC',
    surface: '#FFFFFF',
    card: '#FFFFFF',
    accent: '#DC2626',
    accent2: '#B91C1C',
    text: '#0F172A',
    muted: '#475569',
    border: '#CBD5E1',
    fontClass: 'font-mono',
  },
  {
    id: 'branco_puro',
    name: 'Branco Puro (Dia)',
    tag: 'Claro · Sol Forte',
    scalePct: 100,
    description: 'Fundo branco puro (#FFFFFF) e grafite/preto (#0F172A) para leitura máxima sob sol direto.',
    bg: '#FFFFFF',
    surface: '#F8FAFC',
    card: '#FFFFFF',
    accent: '#0F172A',
    accent2: '#334155',
    text: '#0F172A',
    muted: '#475569',
    border: '#CBD5E1',
    fontClass: 'font-mono',
  },
  {
    id: 'gelo_profissional',
    name: 'Gelo Profissional',
    tag: 'Claro · Técnico',
    scalePct: 100,
    description: 'Cinza-gelo suave (#F1F5F9), cartões brancos e azul petróleo (#0284C7) de alta precisão.',
    bg: '#F1F5F9',
    surface: '#FFFFFF',
    card: '#FFFFFF',
    accent: '#0284C7',
    accent2: '#0369A1',
    text: '#0F172A',
    muted: '#475569',
    border: '#CBD5E1',
    fontClass: 'font-mono',
  },

  // 4-6: Clássicos de Competição (Motorsport)
  {
    id: 'aston_british',
    name: 'Aston British',
    tag: 'Clássico · Racing',
    scalePct: 100,
    description: 'Verde britânico clássico (#002918 / #064E3B) com detalhes verde-limão (#A3E635).',
    bg: '#002918',
    surface: '#003A22',
    card: '#064E3B',
    accent: '#A3E635',
    accent2: '#84CC16',
    text: '#ECFDF5',
    muted: '#9AD3B6',
    border: 'rgba(163,230,53,0.28)',
    fontClass: 'font-mono',
    darkAccentText: true,
  },
  {
    id: 'porsche_gt',
    name: 'Porsche GT',
    tag: 'Clássico · GT',
    scalePct: 100,
    description: 'Cinza metálico/grafite (#18181B) com vermelho racing (#EF4444) e âmbar GT (#F59E0B).',
    bg: '#121215',
    surface: '#18181B',
    card: '#27272A',
    accent: '#EF4444',
    accent2: '#F59E0B',
    text: '#FAFAFA',
    muted: '#A1A1AA',
    border: 'rgba(245,158,11,0.28)',
    fontClass: 'font-mono',
  },
  {
    id: 'castrol_racing',
    name: 'Castrol Racing',
    tag: 'Clássico · Rally',
    scalePct: 100,
    description: 'Branco e preto esportivo com verde (#16A34A) e vermelho (#DC2626) limpos sem mistura.',
    bg: '#F4F7F5',
    surface: '#FFFFFF',
    card: '#FFFFFF',
    accent: '#16A34A',
    accent2: '#DC2626',
    text: '#090A0D',
    muted: '#3F4D44',
    border: '#A8BEB0',
    fontClass: 'font-mono',
  },

  // 7-9: Escuros Noturnos
  {
    id: 'carbono_dark',
    name: 'Carbono Dark',
    tag: 'Escuro · Oficial',
    scalePct: 100,
    description: 'Preto carbono (#090A0D), cartões #181B22 e vermelho oficial GUFO (#E10600).',
    bg: '#090A0D',
    surface: '#111318',
    card: '#181B22',
    accent: '#E10600',
    accent2: '#FF2A2A',
    text: '#F4F4F5',
    muted: '#A1A1AA',
    border: 'rgba(255,255,255,0.12)',
    fontClass: 'font-mono',
  },
  {
    id: 'azul_noturno',
    name: 'Azul Noturno',
    tag: 'Escuro · Noturno',
    scalePct: 100,
    description: 'Azul marinho profundo (#0B1120) com azul ciano limpo (#38BDF8) de instrumentação.',
    bg: '#0B1120',
    surface: '#0F172A',
    card: '#1E293B',
    accent: '#38BDF8',
    accent2: '#0EA5E9',
    text: '#F0F7FF',
    muted: '#94A3B8',
    border: 'rgba(56,189,248,0.22)',
    fontClass: 'font-mono',
    darkAccentText: true,
  },
  {
    id: 'neon_racing',
    name: 'Neon Racing',
    tag: 'Escuro · Neon',
    scalePct: 100,
    description: 'Preto profundo (#050505) com verde-esmeralda neon (#10B981) limpo sem mistura.',
    bg: '#050505',
    surface: '#0A0D0C',
    card: '#111715',
    accent: '#10B981',
    accent2: '#059669',
    text: '#ECFDF5',
    muted: '#86BFA6',
    border: 'rgba(16,185,129,0.25)',
    fontClass: 'font-mono',
    darkAccentText: true,
  },
];

const VALID_APP_THEME_IDS = new Set<AppThemeId>(APP_THEME_OPTIONS.map((t) => t.id));

const LEGACY_APP_THEME_MAP: Record<string, AppThemeId> = {
  pitstop: 'carbono_dark',
  pitstop_xl: 'carbono_dark',
  pitstop_light: 'gufo_red_light',
  pitstop_red_light: 'gufo_red_light',
  pitstop_light_xl: 'gufo_red_light',
  daylight_pro: 'branco_puro',
  solar: 'branco_puro',
  daylight_xl: 'branco_puro',
  rally_paper: 'branco_puro',
  areia_solar: 'branco_puro',
  solar_yellow_xl: 'branco_puro',
  gulf_racing_xl: 'gelo_profissional',
  subaru: 'azul_noturno',
  martini: 'azul_noturno',
  fueltech: 'azul_noturno',
  midnight_cobalt: 'azul_noturno',
  neon_cyan: 'azul_noturno',
  futuristic_hud: 'azul_noturno',
  castrol: 'castrol_racing',
  old_vdo: 'aston_british',
  aston_green: 'aston_british',
  esmeralda_trilha: 'aston_british',
  cyber_neon_verde: 'neon_racing',
  toxic_volt_xl: 'neon_racing',
  neon_lime: 'neon_racing',
  night: 'porsche_gt',
  noturno_vermelho: 'porsche_gt',
  audi_quattro: 'porsche_gt',
  neon_red: 'carbono_dark',
  neon_racing_vc: 'carbono_dark',
  electric_magenta_xl: 'carbono_dark',
  cyberpunk: 'carbono_dark',
  cyber_plasma: 'carbono_dark',
  carbon_titanium: 'porsche_gt',
  gt: 'porsche_gt',
  neo: 'carbono_dark',
  neo_xl: 'carbono_dark',
  old_terratrip: 'porsche_gt',
  dakar_stealth: 'carbono_dark',
  gulf: 'azul_noturno',
  hyper_orange_xl: 'porsche_gt',
  neon_amber: 'porsche_gt',
};

export interface PilotDisplayOptions {
  showDistance: boolean;
  showOdometer: boolean;
  showSpeed: boolean;
  showTargetSpeed: boolean;
  showTnav: boolean;
  showColorBar: boolean;
  showDeltaMeters: boolean;
  showClock: boolean;
  showDesenho: boolean;
  showCap: boolean;
  showObs: boolean;
}

export interface ShortcutBindings {
  syncHere: string;
  odoPlus: string;
  odoMinus: string;
  nextTulipa: string;
  prevTulipa: string;
  toggleRun: string;
}

export interface PairingSettings {
  enabled: boolean;
  role: PairingRole;
  roomCode: string;
  roomPin: string;
  transportMode: PairingTransportMode;
  bluetoothDevices: BondedBluetoothDevice[];
  bluetoothDeviceName?: string;
}

export interface CalibrationPassRecord {
  id: string;
  officialM: number;
  measuredM: number;
  suggestedW: number;
}

export interface VoiceTriggerPreferences {
  proximityCountdown: boolean;
  startCountdownBeeps: boolean;
  speedChange: boolean;
  resetAndNeutral: boolean;
  readObservation: boolean;
}

export interface PitStopNavSettings {
  raceDate: string;
  startTimeStr: string;
  clockOffsetMs: number;
  calibrationPct: number;
  sensorMode: SensorMode;
  wBaseValue: number;
  transitionAdvanceM: number;
  activeRowLine: 1 | 2;
  reducePassedRow: boolean;
  showPassedTick: boolean;
  highlightTheme: HighlightTheme;
  voiceEnabled: boolean;
  voiceUnit: VoiceUnit;
  voiceThresholds: number[];
  voiceRate: number;
  voiceTestText: string;
  voiceTriggers: VoiceTriggerPreferences;
  alertStyle: AlertStyle;
  pilotDisplay: PilotDisplayOptions;
  shortcuts: ShortcutBindings;
  pairing: PairingSettings;
  wPasses: CalibrationPassRecord[];
  baseServerUrl: string;
  screenOrientation: ScreenOrientationLock;
  goproAutoRecOnStart: boolean;
  appTheme: AppThemeId;
}

const STORAGE_KEY = 'pitstop_nav_settings_v1';
const SETTINGS_EVENT = 'pitstop:nav-settings-updated';

function getTodayDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getDefaultTime(): string {
  const now = new Date();
  return [
    String(now.getHours()).padStart(2, '0'),
    String(now.getMinutes()).padStart(2, '0'),
    String(now.getSeconds()).padStart(2, '0'),
  ].join(':');
}

export function getDefaultPilotDisplay(): PilotDisplayOptions {
  return {
    showDistance: true,
    showOdometer: true,
    showSpeed: true,
    showTargetSpeed: true,
    showTnav: true,
    showColorBar: true,
    showDeltaMeters: false,
    showClock: false,
    showDesenho: true,
    showCap: true,
    showObs: true,
  };
}

export function getDefaultShortcuts(): ShortcutBindings {
  return {
    syncHere: 'Enter',
    odoPlus: 'ArrowUp',
    odoMinus: 'ArrowDown',
    nextTulipa: 'ArrowRight',
    prevTulipa: 'ArrowLeft',
    toggleRun: ' ',
  };
}

export function getDefaultNavSettings(): PitStopNavSettings {
  return {
    raceDate: getTodayDate(),
    startTimeStr: getDefaultTime(),
    clockOffsetMs: 0,
    calibrationPct: 100.0,
    sensorMode: 'gps',
    wBaseValue: 4000,
    transitionAdvanceM: 5,
    activeRowLine: 2,
    reducePassedRow: true,
    showPassedTick: true,
    highlightTheme: 'yellow',
    voiceEnabled: true,
    voiceUnit: 'meters',
    voiceThresholds: [100, 50, 20],
    voiceRate: 1.15,
    voiceTestText: 'Em cinquenta metros, curva à direita, média quarenta e cinco.',
    voiceTriggers: {
      proximityCountdown: true,
      startCountdownBeeps: true,
      speedChange: true,
      resetAndNeutral: true,
      readObservation: true,
    },
    alertStyle: 'voice',
    pilotDisplay: getDefaultPilotDisplay(),
    shortcuts: getDefaultShortcuts(),
    pairing: {
      enabled: false,
      role: 'navigator',
      roomCode: generatePairingRoomCode(),
      roomPin: generatePairingRoomPin(),
      transportMode: 'auto',
      bluetoothDevices: [],
    },
    wPasses: [],
    baseServerUrl: '',
    screenOrientation: 'auto',
    goproAutoRecOnStart: false,
    appTheme: 'carbono_dark',
  };
}

export function getNavSettings(): PitStopNavSettings {
  const defaults = getDefaultNavSettings();
  if (typeof window === 'undefined') return defaults;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<PitStopNavSettings>;
    const alertStyle: AlertStyle =
      parsed.alertStyle === 'beep_short' ||
      parsed.alertStyle === 'beep_long' ||
      parsed.alertStyle === 'vibration'
        ? parsed.alertStyle
        : 'voice';
    const transportMode: PairingTransportMode =
      parsed.pairing?.transportMode === 'bluetooth_spp' ||
      parsed.pairing?.transportMode === 'wifi_ws'
        ? parsed.pairing.transportMode
        : 'auto';
    const rawDevices = Array.isArray(parsed.pairing?.bluetoothDevices)
      ? parsed.pairing!.bluetoothDevices.filter(
          (d): d is BondedBluetoothDevice =>
            Boolean(d && typeof d.address === 'string' && d.address.trim())
        )
      : [];
    return {
      ...defaults,
      ...parsed,
      activeRowLine: parsed.activeRowLine === 1 ? 1 : 2,
      highlightTheme:
        parsed.highlightTheme === 'blue' || parsed.highlightTheme === 'green'
          ? parsed.highlightTheme
          : 'yellow',
      sensorMode: parsed.sensorMode === 'blue' ? 'blue' : 'gps',
      voiceUnit: parsed.voiceUnit === 'seconds' ? 'seconds' : 'meters',
      alertStyle,
      pilotDisplay: {
        ...defaults.pilotDisplay,
        ...(parsed.pilotDisplay || {}),
      },
      shortcuts: {
        ...defaults.shortcuts,
        ...(parsed.shortcuts || {}),
      },
      pairing: {
        enabled: Boolean(parsed.pairing?.enabled),
        role: parsed.pairing?.role === 'pilot' ? 'pilot' : 'navigator',
        roomCode:
          normalizeRoomCode(parsed.pairing?.roomCode || '') || defaults.pairing.roomCode,
        roomPin:
          normalizeRoomPin(parsed.pairing?.roomPin || '') || defaults.pairing.roomPin,
        transportMode,
        bluetoothDevices: rawDevices.slice(0, 3),
        bluetoothDeviceName: parsed.pairing?.bluetoothDeviceName || '',
      },
      wPasses: Array.isArray(parsed.wPasses) ? parsed.wPasses.slice(0, 6) : [],
      screenOrientation:
        parsed.screenOrientation === 'portrait' || parsed.screenOrientation === 'landscape'
          ? parsed.screenOrientation
          : 'auto',
      goproAutoRecOnStart: Boolean(parsed.goproAutoRecOnStart),
      appTheme:
        parsed.appTheme && VALID_APP_THEME_IDS.has(parsed.appTheme as AppThemeId)
          ? (parsed.appTheme as AppThemeId)
          : parsed.appTheme && typeof parsed.appTheme === 'string' && LEGACY_APP_THEME_MAP[parsed.appTheme]
            ? LEGACY_APP_THEME_MAP[parsed.appTheme]
            : 'carbono_dark',
      voiceThresholds:
        Array.isArray(parsed.voiceThresholds) && parsed.voiceThresholds.length > 0
          ? parsed.voiceThresholds
              .map((n) => Number(n))
              .filter((n) => Number.isFinite(n) && n > 0)
              .sort((a, b) => b - a)
          : defaults.voiceThresholds,
      voiceRate:
        typeof parsed.voiceRate === 'number' && Number.isFinite(parsed.voiceRate)
          ? Math.max(0.8, Math.min(2.0, parsed.voiceRate))
          : defaults.voiceRate,
      voiceTestText:
        typeof parsed.voiceTestText === 'string' && parsed.voiceTestText.trim()
          ? parsed.voiceTestText
          : defaults.voiceTestText,
      voiceTriggers: {
        ...defaults.voiceTriggers,
        ...(parsed.voiceTriggers || {}),
      },
    };
  } catch {
    return defaults;
  }
}

export function applyAppThemeToDocument(themeId: AppThemeId): void {
  if (typeof document === 'undefined') return;
  const resolvedTheme =
    VALID_APP_THEME_IDS.has(themeId)
      ? themeId
      : LEGACY_APP_THEME_MAP[String(themeId)] ?? 'carbono_dark';
  document.documentElement.setAttribute('data-theme', resolvedTheme);
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    const colorMap: Record<AppThemeId, string> = {
      gufo_red_light: '#F8FAFC',
      branco_puro: '#FFFFFF',
      gelo_profissional: '#F1F5F9',
      aston_british: '#002918',
      porsche_gt: '#121215',
      castrol_racing: '#F4F7F5',
      carbono_dark: '#090A0D',
      azul_noturno: '#0B1120',
      neon_racing: '#050505',
    };
    metaTheme.setAttribute('content', colorMap[resolvedTheme]);
  }
}

if (typeof window !== 'undefined') {
  applyAppThemeToDocument(getNavSettings().appTheme);
}

export function updateNavSettings(
  patch: Partial<PitStopNavSettings> | ((prev: PitStopNavSettings) => PitStopNavSettings)
): PitStopNavSettings {
  const current = getNavSettings();
  const next = typeof patch === 'function' ? patch(current) : { ...current, ...patch };
  applyAppThemeToDocument(next.appTheme);
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent(SETTINGS_EVENT, { detail: next }));
  } catch {
    // Ignore quota errors
  }
  return next;
}

export function useNavSettings(): [
  PitStopNavSettings,
  (patch: Partial<PitStopNavSettings> | ((prev: PitStopNavSettings) => PitStopNavSettings)) => void
] {
  const [settings, setSettings] = useState<PitStopNavSettings>(() => getNavSettings());

  useEffect(() => {
    const onUpdate = (e: Event) => {
      const detail = (e as CustomEvent<PitStopNavSettings>).detail;
      if (detail) {
        setSettings(detail);
      } else {
        setSettings(getNavSettings());
      }
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) {
        setSettings(getNavSettings());
      }
    };
    window.addEventListener(SETTINGS_EVENT, onUpdate);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(SETTINGS_EVENT, onUpdate);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const update = useCallback(
    (patch: Partial<PitStopNavSettings> | ((prev: PitStopNavSettings) => PitStopNavSettings)) => {
      const saved = updateNavSettings(patch);
      setSettings(saved);
    },
    []
  );

  return [settings, update];
}

export function wValueFromCalibrationPct(
  calibrationPct: number,
  wBaseValue = 4000
): number {
  const safeBase = wBaseValue > 0 ? wBaseValue : 4000;
  return Math.round(safeBase * (calibrationPct / 100));
}

export function calibrationPctFromWValue(
  wValue: number,
  wBaseValue = 4000
): number {
  const safeBase = wBaseValue > 0 ? wBaseValue : 4000;
  if (!Number.isFinite(wValue) || wValue <= 0) return 100;
  return Number(Math.min(130, Math.max(70, (wValue / safeBase) * 100)).toFixed(2));
}
