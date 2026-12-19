import { useEffect, useState } from 'react';
import {
  SUPABASE_PUBLISHABLE_KEY,
  SUPABASE_URL,
  getOrCreateDeviceIdentity,
  normalizeLicenseEmail,
} from './deviceLicenseService';
import {
  isAuthorizedOrganizerEmail,
  isSuperAdminEmail,
  loadAuthorizedOrganizers,
  saveAuthorizedOrganizers,
} from '../utils/rallyEventsStorage';

/**
 * Controle de acesso por e-mail (v3.0.12).
 *
 * O admin gerencia contas por e-mail na tabela `contas_email` do Supabase e
 * marca os perfis de cada e-mail (combináveis):
 *   - criar_pistas  -> organizador (criar pistas/eventos)
 *   - regularidade  -> menu Regularidade
 *   - velocidade    -> menu Velocidade
 *
 * Um e-mail liberado acessa em qualquer aparelho, mas UM aparelho por vez:
 * o primeiro login vincula `device_id`; login em outro aparelho é barrado
 * com "já está logado em outro aparelho" até o admin liberar o vínculo no
 * painel (ou o próprio aparelho vinculado sair/trocar de conta).
 *
 * Degradação graciosa: enquanto o SQL de docs/sql-contas-email.sql não for
 * rodado (tabela inexistente) ou se o e-mail ainda não tiver conta criada
 * pelo admin, o app mantém o comportamento anterior (menus de competidor
 * liberados; criar pistas só para e-mails da lista local de organizadores).
 * A partir do momento em que o admin cria a conta do e-mail, os perfis
 * marcados passam a valer e o vínculo de aparelho é exigido.
 */

export interface AccessProfiles {
  criarPistas: boolean;
  regularidade: boolean;
  velocidade: boolean;
}

export interface EmailAccountRecord {
  email: string;
  nome?: string | null;
  criar_pistas?: boolean | null;
  regularidade?: boolean | null;
  velocidade?: boolean | null;
  ativo?: boolean | null;
  /** Aparelho atualmente vinculado (um por vez). Nulo = livre p/ vincular. */
  device_id?: string | null;
  device_model?: string | null;
  last_seen_at?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export type EmailAccessStatus =
  | 'super_admin'
  | 'ok'
  | 'other_device'
  | 'inactive'
  | 'unregistered'
  | 'table_missing'
  | 'offline'
  | 'no_email';

export interface EmailAccess {
  email: string | null;
  status: EmailAccessStatus;
  profiles: AccessProfiles;
  /** true quando os perfis vieram de uma conta criada pelo admin. */
  registered: boolean;
  boundDeviceId: string | null;
  checkedAtMs: number;
}

const ACCESS_CACHE_KEY = 'pitstop_email_access_v1';
const ACCESS_EVENT = 'pitstop:email-access-updated';
const FETCH_TIMEOUT_MS = 8000;

export const FULL_PROFILES: AccessProfiles = {
  criarPistas: true,
  regularidade: true,
  velocidade: true,
};

/** Perfis do comportamento anterior (sem conta criada pelo admin). */
export function legacyProfiles(email: string | null): AccessProfiles {
  return {
    criarPistas: email ? isAuthorizedOrganizerEmail(email) : false,
    regularidade: true,
    velocidade: true,
  };
}

export function profilesFromRecord(record: EmailAccountRecord): AccessProfiles {
  return {
    criarPistas: record.criar_pistas === true,
    regularidade: record.regularidade === true,
    velocidade: record.velocidade === true,
  };
}

function getHeaders(): Record<string, string> {
  return {
    apikey: SUPABASE_PUBLISHABLE_KEY,
    Authorization: `Bearer ${SUPABASE_PUBLISHABLE_KEY}`,
    'Content-Type': 'application/json',
  };
}

async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    window.clearTimeout(timer);
  }
}

/** Tabela ainda não criada (SQL não rodado) ou coluna ausente. */
export function isMissingContasTableError(status: number, bodyText: string): boolean {
  if (status === 404) return true;
  return /(PGRST205|42P01|42703|PGRST204|schema cache|does not exist|não existe)/i.test(
    bodyText
  );
}

interface FetchAccountResult {
  record: EmailAccountRecord | null;
  tableMissing: boolean;
}

async function fetchAccountRecord(email: string): Promise<FetchAccountResult> {
  const res = await fetchWithTimeout(
    `${SUPABASE_URL}/rest/v1/contas_email?email=eq.${encodeURIComponent(email)}&select=*`,
    { method: 'GET', cache: 'no-store', headers: getHeaders() }
  );
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    if (isMissingContasTableError(res.status, text)) {
      return { record: null, tableMissing: true };
    }
    throw new Error(`HTTP ${res.status}`);
  }
  const rows = (await res.json()) as EmailAccountRecord[];
  return {
    record: Array.isArray(rows) && rows[0] ? rows[0] : null,
    tableMissing: false,
  };
}

async function patchAccount(
  email: string,
  patch: Partial<EmailAccountRecord>
): Promise<EmailAccountRecord | null> {
  const res = await fetchWithTimeout(
    `${SUPABASE_URL}/rest/v1/contas_email?email=eq.${encodeURIComponent(email)}`,
    {
      method: 'PATCH',
      headers: { ...getHeaders(), Prefer: 'return=representation' },
      body: JSON.stringify({ ...patch, updated_at: new Date().toISOString() }),
    }
  );
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    if (isMissingContasTableError(res.status, text)) return null;
    throw new Error(`HTTP ${res.status}`);
  }
  const rows = (await res.json().catch(() => [])) as EmailAccountRecord[];
  return Array.isArray(rows) && rows[0] ? rows[0] : null;
}

function readAccessCache(): EmailAccess | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(ACCESS_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<EmailAccess>;
    if (
      typeof parsed?.email === 'string' &&
      parsed.profiles &&
      typeof parsed.checkedAtMs === 'number'
    ) {
      return {
        email: parsed.email,
        status: (parsed.status as EmailAccessStatus) || 'offline',
        profiles: {
          criarPistas: parsed.profiles.criarPistas === true,
          regularidade: parsed.profiles.regularidade === true,
          velocidade: parsed.profiles.velocidade === true,
        },
        registered: parsed.registered === true,
        boundDeviceId:
          typeof parsed.boundDeviceId === 'string' ? parsed.boundDeviceId : null,
        checkedAtMs: parsed.checkedAtMs,
      };
    }
  } catch {
    // Ignore storage error
  }
  return null;
}

function saveAccessCache(access: EmailAccess): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(ACCESS_CACHE_KEY, JSON.stringify(access));
    window.dispatchEvent(new CustomEvent(ACCESS_EVENT, { detail: access }));
  } catch {
    // Ignore storage error
  }
}

/**
 * Mantém a lista local de organizadores em sincronia com o perfil
 * "criar pistas" da conta, para o gate interno do criador
 * (NavigationCockpit) respeitar o mesmo perfil.
 */
function syncOrganizerList(email: string, criarPistas: boolean): void {
  const list = loadAuthorizedOrganizers();
  const has = list.includes(email);
  if (criarPistas && !has) saveAuthorizedOrganizers([...list, email]);
  if (!criarPistas && has) {
    saveAuthorizedOrganizers(list.filter((item) => item !== email));
  }
}

/** Acesso conhecido sem rede (cache/legado), para montar os menus na hora. */
export function getCachedEmailAccess(emailRaw: string | null | undefined): EmailAccess {
  const email = normalizeLicenseEmail(emailRaw);
  if (!email) {
    return {
      email: null,
      status: 'no_email',
      profiles: legacyProfiles(null),
      registered: false,
      boundDeviceId: null,
      checkedAtMs: 0,
    };
  }
  if (isSuperAdminEmail(email)) {
    return {
      email,
      status: 'super_admin',
      profiles: FULL_PROFILES,
      registered: true,
      boundDeviceId: null,
      checkedAtMs: Date.now(),
    };
  }
  const cache = readAccessCache();
  if (cache && cache.email === email) return cache;
  return {
    email,
    status: 'unregistered',
    profiles: legacyProfiles(email),
    registered: false,
    boundDeviceId: null,
    checkedAtMs: 0,
  };
}

/**
 * Verifica o acesso do e-mail logado neste aparelho: perfis + vínculo de um
 * aparelho por vez (vincula no primeiro login se estiver livre).
 */
export async function verifyEmailAccess(
  emailRaw: string | null | undefined
): Promise<EmailAccess> {
  const email = normalizeLicenseEmail(emailRaw);
  if (!email) return getCachedEmailAccess(null);
  if (isSuperAdminEmail(email)) {
    const access = getCachedEmailAccess(email);
    saveAccessCache(access);
    return access;
  }

  try {
    const { record, tableMissing } = await fetchAccountRecord(email);
    if (tableMissing) {
      const access: EmailAccess = {
        email,
        status: 'table_missing',
        profiles: legacyProfiles(email),
        registered: false,
        boundDeviceId: null,
        checkedAtMs: Date.now(),
      };
      saveAccessCache(access);
      return access;
    }
    if (!record) {
      const access: EmailAccess = {
        email,
        status: 'unregistered',
        profiles: legacyProfiles(email),
        registered: false,
        boundDeviceId: null,
        checkedAtMs: Date.now(),
      };
      saveAccessCache(access);
      return access;
    }

    const profiles = profilesFromRecord(record);
    syncOrganizerList(email, profiles.criarPistas);

    if (record.ativo === false) {
      const access: EmailAccess = {
        email,
        status: 'inactive',
        profiles: { criarPistas: false, regularidade: false, velocidade: false },
        registered: true,
        boundDeviceId: record.device_id ?? null,
        checkedAtMs: Date.now(),
      };
      saveAccessCache(access);
      return access;
    }

    const identity = await getOrCreateDeviceIdentity();
    const boundDeviceId = record.device_id?.trim() || null;

    if (boundDeviceId && boundDeviceId !== identity.deviceId) {
      const access: EmailAccess = {
        email,
        status: 'other_device',
        profiles,
        registered: true,
        boundDeviceId,
        checkedAtMs: Date.now(),
      };
      saveAccessCache(access);
      return access;
    }

    // Livre ou já é este aparelho: vincula/renova o last_seen.
    patchAccount(email, {
      device_id: identity.deviceId,
      device_model: identity.deviceModel,
      last_seen_at: new Date().toISOString(),
    }).catch(() => {});

    const access: EmailAccess = {
      email,
      status: 'ok',
      profiles,
      registered: true,
      boundDeviceId: identity.deviceId,
      checkedAtMs: Date.now(),
    };
    saveAccessCache(access);
    return access;
  } catch {
    // Sem rede: usa o último acesso conhecido deste e-mail (ou o legado).
    const cached = getCachedEmailAccess(email);
    if (cached.status === 'other_device' || cached.status === 'inactive') {
      return cached;
    }
    return { ...cached, status: cached.registered ? 'offline' : cached.status };
  }
}

/** Libera o vínculo do próprio aparelho (ao trocar de conta/sair). */
export async function releaseOwnDeviceBinding(
  emailRaw: string | null | undefined
): Promise<void> {
  const email = normalizeLicenseEmail(emailRaw);
  if (!email || isSuperAdminEmail(email)) return;
  try {
    const identity = await getOrCreateDeviceIdentity();
    const { record, tableMissing } = await fetchAccountRecord(email);
    if (tableMissing || !record) return;
    if (record.device_id?.trim() === identity.deviceId) {
      await patchAccount(email, { device_id: null, device_model: null });
    }
  } catch {
    // Melhor esforço: se falhar, o admin libera pelo painel.
  }
}

/** Hook: acesso do e-mail logado, revalidado ao trocar de e-mail/online. */
export function useEmailAccess(emailRaw: string | null | undefined): EmailAccess {
  const email = normalizeLicenseEmail(emailRaw);
  const [access, setAccess] = useState<EmailAccess>(() => getCachedEmailAccess(email));

  useEffect(() => {
    setAccess(getCachedEmailAccess(email));
    if (!email) return;
    let cancelled = false;
    const run = () => {
      verifyEmailAccess(email)
        .then((next) => {
          if (!cancelled) setAccess(next);
        })
        .catch(() => {});
    };
    run();
    window.addEventListener('online', run);
    return () => {
      cancelled = true;
      window.removeEventListener('online', run);
    };
  }, [email]);

  return access;
}

// ---------------------------------------------------------------------------
// Admin: gestão das contas por e-mail (painel de contas/planos)
// ---------------------------------------------------------------------------

export interface EmailAccountsListResult {
  accounts: EmailAccountRecord[];
  tableMissing: boolean;
}

export async function fetchAllEmailAccounts(): Promise<EmailAccountsListResult> {
  const res = await fetchWithTimeout(
    `${SUPABASE_URL}/rest/v1/contas_email?select=*&order=email.asc`,
    { method: 'GET', cache: 'no-store', headers: getHeaders() }
  );
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    if (isMissingContasTableError(res.status, text)) {
      return { accounts: [], tableMissing: true };
    }
    throw new Error(`Erro ao listar contas (HTTP ${res.status}).`);
  }
  const rows = (await res.json()) as EmailAccountRecord[];
  return { accounts: Array.isArray(rows) ? rows : [], tableMissing: false };
}

export async function upsertEmailAccount(input: {
  email: string;
  nome?: string | null;
  profiles: AccessProfiles;
  ativo?: boolean;
}): Promise<EmailAccountRecord> {
  const email = normalizeLicenseEmail(input.email);
  if (!email || !(email.includes('@') || /^\d{10,11}$/.test(email))) {
    throw new Error('Informe telefone (DDD+número) ou e-mail válido.');
  }
  const body = {
    email,
    nome: input.nome?.trim() || null,
    criar_pistas: input.profiles.criarPistas,
    regularidade: input.profiles.regularidade,
    velocidade: input.profiles.velocidade,
    ativo: input.ativo !== false,
    updated_at: new Date().toISOString(),
  };
  const res = await fetchWithTimeout(`${SUPABASE_URL}/rest/v1/contas_email`, {
    method: 'POST',
    headers: {
      ...getHeaders(),
      Prefer: 'resolution=merge-duplicates,return=representation',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    if (isMissingContasTableError(res.status, text)) {
      throw new Error(
        'A tabela de contas ainda não existe no Supabase. Rode o SQL de docs/sql-contas-email.sql uma vez.'
      );
    }
    throw new Error(`Erro ao salvar conta (HTTP ${res.status}).`);
  }
  const rows = (await res.json().catch(() => [])) as EmailAccountRecord[];
  syncOrganizerList(email, input.profiles.criarPistas);
  return Array.isArray(rows) && rows[0] ? rows[0] : { ...body };
}

/** Admin libera/troca o vínculo: próximo login (em qualquer aparelho) vincula. */
export async function releaseEmailAccountDevice(email: string): Promise<void> {
  const normalized = normalizeLicenseEmail(email);
  if (!normalized) return;
  const updated = await patchAccount(normalized, {
    device_id: null,
    device_model: null,
  });
  if (!updated) {
    throw new Error(
      'A tabela de contas ainda não existe no Supabase. Rode o SQL de docs/sql-contas-email.sql uma vez.'
    );
  }
}

export async function deleteEmailAccount(email: string): Promise<void> {
  const normalized = normalizeLicenseEmail(email);
  if (!normalized) return;
  const res = await fetchWithTimeout(
    `${SUPABASE_URL}/rest/v1/contas_email?email=eq.${encodeURIComponent(normalized)}`,
    { method: 'DELETE', headers: getHeaders() }
  );
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    if (isMissingContasTableError(res.status, text)) {
      throw new Error(
        'A tabela de contas ainda não existe no Supabase. Rode o SQL de docs/sql-contas-email.sql uma vez.'
      );
    }
    throw new Error(`Erro ao excluir conta (HTTP ${res.status}).`);
  }
  syncOrganizerList(normalized, false);
}
