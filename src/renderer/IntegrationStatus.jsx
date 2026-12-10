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
      {date.toLocaleString('en-US', {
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
          <h2 id="integration-health-title">Game integration: {gameName}</h2>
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
          {busy ? 'Checking…' : 'Check integration'}
        </button>
      </div>

      <details
        className="integration-health-diagnostics"
        open={diagnosticOpen}
        onToggle={(event) => setDiagnosticOpen(event.currentTarget.open)}
      >
        <summary>
          <ChevronRight size={14} aria-hidden="true" />
          View integration diagnostics
          <span>{status.steps.length} steps</span>
        </summary>
        <ol className="integration-health-steps" aria-label="Integration and highlight stages">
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
            <dt>Last authenticated signal</dt>
            <dd>
              <Timestamp value={status.lastPacketAt} empty="Not received yet" />
            </dd>
          </div>
          <div>
            <dt>Last automatic event</dt>
            <dd>
              {status.lastEvent ? (
                <>
                  <span>{status.lastEvent.label}</span>
                  <Timestamp value={status.lastEvent.timestamp} empty="No timestamp" />
                </>
              ) : (
                'No events recognized'
              )}
            </dd>
          </div>
          <div>
            <dt>Last automatic clip</dt>
            <dd>
              {status.lastClip ? (
                <>
                  <span>{status.lastClip.label}</span>
                  <Timestamp value={status.lastClip.timestamp} empty="No timestamp" />
                </>
              ) : (
                'No clips saved yet'
              )}
            </dd>
          </div>
        </dl>
        {installation?.found && (
          <div className="integration-health-executable">
            <div>
              <span>Executable found</span>
              <code title={installation.executablePath}>{installation.executablePath}</code>
            </div>
            <button
              type="button"
              className="button"
              onClick={actions.selectGameExecutable}
              disabled={locked}
              title={
                state.recording || state.busy ? 'Stop capture to locate another game.' : undefined
              }
            >
              <FolderSearch size={13} aria-hidden="true" />
              Choose another executable
            </button>
          </div>
        )}
      </details>

      <div className="integration-health-footer">
        <p>
          <Activity size={13} aria-hidden="true" />
          Game video and game events use separate connections. Automatic highlights need both.
        </p>
        <div className="integration-health-actions">
          {missingGame ? (
            <button
              type="button"
              className="button"
              onClick={actions.selectGameExecutable}
              disabled={locked}
              title={
                state.recording || state.busy ? 'Stop capture to locate another game.' : undefined
              }
            >
              <FolderSearch size={14} aria-hidden="true" />
              Locate {state.game === 'cs2' ? 'cs2.exe' : 'dota2.exe'}
            </button>
          ) : (
            <button
              type="button"
              className={`button ${repairNeeded ? 'integration-health-repair' : ''}`}
              onClick={actions.installIntegration}
              disabled={locked || !installation?.found}
              title={
                state.recording || state.busy
                  ? 'Stop capture to change the game configuration.'
                  : undefined
              }
            >
              <Wrench size={14} aria-hidden="true" />
              {installation?.configStatus === 'missing' ? 'Connect game' : 'Repair configuration'}
            </button>
          )}
          {onOpenSetup && (
            <button type="button" className="integration-health-help" onClick={onOpenSetup}>
              <CircleHelp size={14} aria-hidden="true" />
              View configuration <ChevronRight size={13} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
