import React, { useEffect, useState } from 'react';
import {
  Activity,
  Check,
  ChevronRight,
  CircleAlert,
  CircleHelp,
  FolderSearch,
  LoaderCircle,
  Radio,
  RefreshCw,
  Wrench,
} from 'lucide-react';
import { describeIntegrationStatus } from '../core/integration-status.js';
import './integration-status.css';

function Timestamp({ value, empty }) {
  const date = value === null || value === undefined ? null : new Date(value);
  if (!date || !Number.isFinite(date.getTime())) return <span>{empty}</span>;
  return (
    <time dateTime={date.toISOString()}>
      {date.toLocaleString('pt-BR', {
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })}
    </time>
  );
}

function StepIcon({ state }) {
  if (state === 'ok') return <Check size={13} aria-hidden="true" />;
  if (state === 'error') return <CircleAlert size={13} aria-hidden="true" />;
  return <span className="integration-health-step-dot" aria-hidden="true" />;
}

/** Show configuration, live game data and recording as separate, verifiable stages. */
export function IntegrationStatus({ state, actions, onOpenSetup }) {
  const status = describeIntegrationStatus(state);
  const [diagnosticOpen, setDiagnosticOpen] = useState(status.tone !== 'success');
  useEffect(() => {
    setDiagnosticOpen(status.tone !== 'success');
  }, [status.tone, state.game]);
  const installation = state.gameInstallation;
  const gameName = state.game === 'cs2' ? 'CS2' : 'Dota 2';
  const busy = Boolean(state.integrationBusy);
  const locked = Boolean(state.recording || state.busy || busy);
  const missingGame = installation && !installation.found;
  const repairNeeded = installation?.found && !installation.configured;
  return (
    <section
      className={`integration-health tone-${status.tone}`}
      aria-labelledby="integration-health-title"
      data-integration-status={status.code}
    >
      <div className="integration-health-heading">
        <span className="integration-health-symbol" aria-hidden="true">
          <Radio size={20} />
        </span>
        <div className="integration-health-summary">
          <h2 id="integration-health-title">Integração do {gameName}</h2>
          <strong role="status" aria-live="polite" aria-atomic="true">
            {status.label}
          </strong>
          <p>{status.detail}</p>
        </div>
        <button
          type="button"
          className="button integration-health-refresh"
          onClick={actions.refreshIntegration}
          disabled={busy}
        >
          {busy ? (
            <LoaderCircle size={14} className="integration-health-spinning" aria-hidden="true" />
          ) : (
            <RefreshCw size={14} aria-hidden="true" />
          )}
          {busy ? 'Verificando…' : 'Verificar integração'}
        </button>
      </div>

      <details
        className="integration-health-diagnostics"
        open={diagnosticOpen}
        onToggle={(event) => setDiagnosticOpen(event.currentTarget.open)}
      >
        <summary>
          <ChevronRight size={14} aria-hidden="true" />
          Ver diagnóstico da integração
          <span>{status.steps.length} etapas</span>
        </summary>
        <ol className="integration-health-steps" aria-label="Etapas da integração e dos highlights">
          {status.steps.map((step) => (
            <li key={step.id} className={`step-${step.state}`}>
              <span className="integration-health-step-icon">
                <StepIcon state={step.state} />
              </span>
              <div>
                <strong>{step.label}</strong>
                <p>{step.detail}</p>
              </div>
            </li>
          ))}
        </ol>

        <dl className="integration-health-receipts">
          <div>
            <dt>Último sinal autenticado</dt>
            <dd>
              <Timestamp value={status.lastPacketAt} empty="Ainda não recebido" />
            </dd>
          </div>
          <div>
            <dt>Último evento automático</dt>
            <dd>
              {status.lastEvent ? (
                <>
                  <span>{status.lastEvent.label}</span>
                  <Timestamp value={status.lastEvent.timestamp} empty="Sem horário" />
                </>
              ) : (
                'Nenhum evento reconhecido'
              )}
            </dd>
          </div>
          <div>
            <dt>Último clipe automático</dt>
            <dd>
              {status.lastClip ? (
                <>
                  <span>{status.lastClip.label}</span>
                  <Timestamp value={status.lastClip.timestamp} empty="Sem horário" />
                </>
              ) : (
                'Nenhum clipe salvo ainda'
              )}
            </dd>
          </div>
        </dl>
        {installation?.found && (
          <div className="integration-health-executable">
            <div>
              <span>Executável encontrado</span>
              <code title={installation.executablePath}>{installation.executablePath}</code>
            </div>
            <button
              type="button"
              className="button"
              onClick={actions.selectGameExecutable}
              disabled={locked}
              title={
                state.recording || state.busy
                  ? 'Pare a captura para localizar outro jogo.'
                  : undefined
              }
            >
              <FolderSearch size={13} aria-hidden="true" />
              Escolher outro executável
            </button>
          </div>
        )}
      </details>

      <div className="integration-health-footer">
        <p>
          <Activity size={13} aria-hidden="true" />A imagem do jogo e os eventos são conexões
          separadas. O automático depende dos dois.
        </p>
        <div className="integration-health-actions">
          {missingGame ? (
            <button
              type="button"
              className="button"
              onClick={actions.selectGameExecutable}
              disabled={locked}
              title={
                state.recording || state.busy
                  ? 'Pare a captura para localizar outro jogo.'
                  : undefined
              }
            >
              <FolderSearch size={14} aria-hidden="true" />
              Localizar {state.game === 'cs2' ? 'cs2.exe' : 'dota2.exe'}
            </button>
          ) : (
            <button
              type="button"
              className={`button ${repairNeeded ? 'integration-health-repair' : ''}`}
              onClick={actions.installIntegration}
              disabled={locked || !installation?.found}
              title={
                state.recording || state.busy
                  ? 'Pare a captura para alterar a configuração do jogo.'
                  : undefined
              }
            >
              <Wrench size={14} aria-hidden="true" />
              {repairNeeded ? 'Conectar jogo' : 'Reparar configuração'}
            </button>
          )}
          {onOpenSetup && (
            <button type="button" className="integration-health-help" onClick={onOpenSetup}>
              <CircleHelp size={14} aria-hidden="true" />
              Ver configuração <ChevronRight size={13} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
