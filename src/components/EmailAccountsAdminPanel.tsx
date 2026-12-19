import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Plus, RefreshCw, Save, Smartphone, Trash2, Unlock } from 'lucide-react';
import {
  type AccessProfiles,
  type EmailAccountRecord,
  deleteEmailAccount,
  fetchAllEmailAccounts,
  profilesFromRecord,
  releaseEmailAccountDevice,
  upsertEmailAccount,
} from '../services/emailAccessService';
import { normalizeEmail } from '../utils/rallyEventsStorage';

const PROFILE_LABELS: Array<{ key: keyof AccessProfiles; label: string; hint: string }> = [
  { key: 'criarPistas', label: 'Criar pistas', hint: 'Organizador' },
  { key: 'regularidade', label: 'Regularidade', hint: 'Menu competidor' },
  { key: 'velocidade', label: 'Velocidade', hint: 'Menu competidor' },
];

function ProfileToggles({
  profiles,
  onChange,
  disabled,
}: {
  profiles: AccessProfiles;
  onChange: (next: AccessProfiles) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {PROFILE_LABELS.map(({ key, label, hint }) => {
        const active = profiles[key];
        return (
          <button
            key={key}
            type="button"
            disabled={disabled}
            title={`${label} · ${hint}`}
            aria-pressed={active}
            onClick={() => onChange({ ...profiles, [key]: !active })}
            className={`min-h-[36px] rounded-lg border px-2.5 text-[11px] font-extrabold transition disabled:opacity-50 ${
              active
                ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300'
                : 'border-[var(--ps-border-strong)] bg-[var(--ps-card-deep)] text-[var(--ps-muted)]'
            }`}
          >
            {active ? '✓ ' : ''}
            {label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Gestão de contas/planos por e-mail (admin): perfis combináveis
 * (criar pistas / Regularidade / Velocidade) e vínculo de um aparelho
 * por vez, com botão para liberar/trocar o aparelho.
 */
export const EmailAccountsAdminPanel: React.FC = () => {
  const [accounts, setAccounts] = useState<EmailAccountRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [tableMissing, setTableMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; msg: string } | null>(null);
  const [busyEmail, setBusyEmail] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, AccessProfiles>>({});
  const [newEmail, setNewEmail] = useState('');
  const [newNome, setNewNome] = useState('');
  const [newProfiles, setNewProfiles] = useState<AccessProfiles>({
    criarPistas: false,
    regularidade: true,
    velocidade: true,
  });
  const [savingNew, setSavingNew] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await fetchAllEmailAccounts();
      setAccounts(result.accounts);
      setTableMissing(result.tableMissing);
      setDrafts(
        Object.fromEntries(
          result.accounts.map((a) => [normalizeEmail(a.email), profilesFromRecord(a)])
        )
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao listar contas.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreate = async () => {
    const email = normalizeEmail(newEmail);
    if (!(email.includes('@') || /^\d{10,11}$/.test(email))) {
      setFeedback({ ok: false, msg: 'Informe um e-mail válido para criar a conta.' });
      return;
    }
    setSavingNew(true);
    setFeedback(null);
    try {
      await upsertEmailAccount({ email, nome: newNome, profiles: newProfiles });
      setNewEmail('');
      setNewNome('');
      setFeedback({ ok: true, msg: `Conta ${email} salva com os perfis marcados.` });
      await load();
    } catch (err) {
      setFeedback({
        ok: false,
        msg: err instanceof Error ? err.message : 'Erro ao salvar conta.',
      });
    } finally {
      setSavingNew(false);
    }
  };

  const handleSaveProfiles = async (account: EmailAccountRecord) => {
    const email = normalizeEmail(account.email);
    const profiles = drafts[email] ?? profilesFromRecord(account);
    setBusyEmail(email);
    setFeedback(null);
    try {
      await upsertEmailAccount({
        email,
        nome: account.nome ?? null,
        profiles,
        ativo: account.ativo !== false,
      });
      setFeedback({ ok: true, msg: `Perfis de ${email} atualizados.` });
      await load();
    } catch (err) {
      setFeedback({
        ok: false,
        msg: err instanceof Error ? err.message : 'Erro ao atualizar perfis.',
      });
    } finally {
      setBusyEmail(null);
    }
  };

  const handleReleaseDevice = async (account: EmailAccountRecord) => {
    const email = normalizeEmail(account.email);
    setBusyEmail(email);
    setFeedback(null);
    try {
      await releaseEmailAccountDevice(email);
      setFeedback({
        ok: true,
        msg: `Aparelho de ${email} liberado. O próximo login vincula o novo aparelho.`,
      });
      await load();
    } catch (err) {
      setFeedback({
        ok: false,
        msg: err instanceof Error ? err.message : 'Erro ao liberar aparelho.',
      });
    } finally {
      setBusyEmail(null);
    }
  };

  const handleToggleActive = async (account: EmailAccountRecord) => {
    const email = normalizeEmail(account.email);
    setBusyEmail(email);
    setFeedback(null);
    try {
      await upsertEmailAccount({
        email,
        nome: account.nome ?? null,
        profiles: drafts[email] ?? profilesFromRecord(account),
        ativo: account.ativo === false,
      });
      setFeedback({
        ok: true,
        msg:
          account.ativo === false
            ? `Conta ${email} reativada.`
            : `Conta ${email} desativada (sem acesso aos menus).`,
      });
      await load();
    } catch (err) {
      setFeedback({
        ok: false,
        msg: err instanceof Error ? err.message : 'Erro ao alterar conta.',
      });
    } finally {
      setBusyEmail(null);
    }
  };

  const handleDelete = async (account: EmailAccountRecord) => {
    const email = normalizeEmail(account.email);
    setBusyEmail(email);
    setFeedback(null);
    try {
      await deleteEmailAccount(email);
      setFeedback({
        ok: true,
        msg: `Conta ${email} excluída (volta ao comportamento anterior).`,
      });
      await load();
    } catch (err) {
      setFeedback({
        ok: false,
        msg: err instanceof Error ? err.message : 'Erro ao excluir conta.',
      });
    } finally {
      setBusyEmail(null);
    }
  };

  return (
    <div className="space-y-3">
      <p className="text-[11px] leading-relaxed text-[var(--ps-muted)]">
        Acesso tudo pelo e-mail: marque os perfis de cada conta. O e-mail liberado
        entra em qualquer aparelho, mas <strong>um aparelho por vez</strong> — se
        tentar em outro, o app avisa que já está logado em outro aparelho até você
        liberar aqui.
      </p>

      {tableMissing && (
        <div className="flex gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] leading-relaxed text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            A tabela de contas ainda não existe no Supabase. Rode uma vez o SQL de{' '}
            <code className="font-mono">docs/sql-contas-email.sql</code> (Supabase &gt;
            SQL Editor). Enquanto isso o app segue no comportamento anterior, sem
            travar ninguém.
          </span>
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-red-500/35 bg-[var(--ps-card-deep)] px-3 py-2 text-xs text-red-300">
          {error}
        </div>
      )}
      {feedback && (
        <div
          className={`rounded-lg border bg-[var(--ps-card-deep)] px-3 py-2 text-xs font-medium ${
            feedback.ok
              ? 'border-emerald-500/35 text-emerald-300'
              : 'border-red-500/35 text-red-300'
          }`}
        >
          {feedback.msg}
        </div>
      )}

      {/* Nova conta */}
      <div className="space-y-2 rounded-xl border border-[var(--ps-border)] bg-[var(--ps-card-deep)] p-3">
        <p className="text-[11px] font-extrabold tracking-wide text-[var(--ps-text)] uppercase">
          Nova conta por e-mail
        </p>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            type="text"
            value={newEmail}
            onChange={(e) => setNewEmail(e.target.value)}
            placeholder="email@equipe.com.br"
            className="min-h-[40px] flex-1 rounded-lg border border-[var(--ps-border-strong)] bg-[var(--ps-surface)] px-3 text-[13px] font-medium text-[var(--ps-text)] focus:border-[var(--ps-accent)] focus:outline-none"
          />
          <input
            type="text"
            value={newNome}
            onChange={(e) => setNewNome(e.target.value)}
            placeholder="Nome (opcional)"
            className="min-h-[40px] flex-1 rounded-lg border border-[var(--ps-border-strong)] bg-[var(--ps-surface)] px-3 text-[13px] font-medium text-[var(--ps-text)] focus:border-[var(--ps-accent)] focus:outline-none"
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <ProfileToggles profiles={newProfiles} onChange={setNewProfiles} />
          <button
            type="button"
            disabled={savingNew || tableMissing}
            onClick={() => void handleCreate()}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[var(--ps-accent)]/50 bg-[var(--ps-accent)]/15 px-3 text-xs font-extrabold text-[var(--ps-accent)] disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" />
            {savingNew ? 'Salvando...' : 'Criar conta'}
          </button>
        </div>
      </div>

      <div className="flex items-center justify-between">
        <p className="text-[11px] font-extrabold tracking-wide text-[var(--ps-muted)] uppercase">
          Contas ({accounts.length})
        </p>
        <button
          type="button"
          disabled={loading}
          onClick={() => void load()}
          className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border border-[var(--ps-border-strong)] bg-[var(--ps-card-deep)] px-2.5 text-[11px] font-bold text-[var(--ps-muted)] disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Atualizar
        </button>
      </div>

      {!loading && !tableMissing && accounts.length === 0 && (
        <p className="rounded-lg border border-[var(--ps-border)] bg-[var(--ps-card-deep)] px-3 py-3 text-xs text-[var(--ps-muted)]">
          Nenhuma conta criada ainda. E-mails sem conta seguem no comportamento
          anterior; crie a conta para valer perfis e um aparelho por vez.
        </p>
      )}

      {accounts.map((account) => {
        const email = normalizeEmail(account.email);
        const profiles = drafts[email] ?? profilesFromRecord(account);
        const busy = busyEmail === email;
        const inactive = account.ativo === false;
        return (
          <div
            key={email}
            className={`space-y-2 rounded-xl border border-[var(--ps-border)] bg-[var(--ps-card-deep)] p-3 ${
              inactive ? 'opacity-60' : ''
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate text-[13px] font-extrabold text-[var(--ps-text)]">
                  {account.nome ? `${account.nome} · ` : ''}
                  {email}
                  {inactive ? ' · DESATIVADA' : ''}
                </p>
                <p className="inline-flex items-center gap-1 text-[11px] text-[var(--ps-muted)]">
                  <Smartphone className="h-3 w-3" />
                  {account.device_id
                    ? `Aparelho vinculado: ${account.device_id}${
                        account.device_model ? ` · ${account.device_model}` : ''
                      }`
                    : 'Sem aparelho vinculado (próximo login vincula)'}
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {account.device_id && (
                  <button
                    type="button"
                    disabled={busy}
                    title="Liberar/trocar o aparelho vinculado"
                    onClick={() => void handleReleaseDevice(account)}
                    className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-amber-500/50 bg-amber-500/10 px-2.5 text-[11px] font-extrabold text-amber-300 disabled:opacity-50"
                  >
                    <Unlock className="h-3.5 w-3.5" />
                    Liberar aparelho
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleToggleActive(account)}
                  className="inline-flex min-h-[34px] items-center rounded-lg border border-[var(--ps-border-strong)] bg-[var(--ps-surface)] px-2.5 text-[11px] font-bold text-[var(--ps-muted)] disabled:opacity-50"
                >
                  {inactive ? 'Reativar' : 'Desativar'}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  title="Excluir conta"
                  onClick={() => void handleDelete(account)}
                  className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-red-500/40 bg-red-500/10 px-2.5 text-[11px] font-bold text-red-300 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Excluir
                </button>
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <ProfileToggles
                profiles={profiles}
                disabled={busy}
                onChange={(next) => setDrafts((prev) => ({ ...prev, [email]: next }))}
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSaveProfiles(account)}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-emerald-500/50 bg-emerald-500/10 px-3 text-[11px] font-extrabold text-emerald-300 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" />
                Salvar perfis
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
};
