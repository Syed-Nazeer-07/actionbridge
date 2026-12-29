'use client';

import { useState } from 'react';
import { History, RotateCcw, Upload } from 'lucide-react';
import { Modal } from '@/components/app/Modal';
import { Tag } from '@/components/app/ui';
import {
  parseImportedWorkflow,
  type WorkflowDraftState,
  type WorkflowVersionSnapshot,
} from '@/lib/workflow-builder';

export function WorkflowVersionsModal({
  workflowName,
  versions,
  loading,
  restoringVersion,
  error,
  onClose,
  onLoadDraft,
  onRestoreVersion,
}: {
  workflowName: string;
  versions: WorkflowVersionSnapshot[];
  loading: boolean;
  restoringVersion: number | null;
  error: string | null;
  onClose: () => void;
  onLoadDraft: (snapshot: WorkflowVersionSnapshot) => void;
  onRestoreVersion: (version: number) => void;
}) {
  const latestVersion = versions[0]?.version ?? 1;

  return (
    <Modal label="Workflow version history" onClose={onClose}>
      <div className="ws-stack !gap-4">
        <div className="ws-between">
          <div className="flex items-center gap-2">
            <History size={18} aria-hidden="true" />
            <div>
              <h2>Version history</h2>
              <p className="ws-small ws-muted">{workflowName}</p>
            </div>
          </div>
          <button type="button" className="ws-btn ws-btn-sm" onClick={onClose}>
            Close
          </button>
        </div>

        <p className="ws-small ws-muted">
          ActionBridge snapshots each saved definition edit (up to 15 versions). Restoring an older version converts any automated writes back to per-run approval so you can review before running.
        </p>

        {error && (
          <div role="alert" className="ws-notice" data-tone="deny">
            {error}
          </div>
        )}

        {loading ? (
          <p role="status" className="ws-small ws-muted">
            Loading saved versions…
          </p>
        ) : versions.length === 0 ? (
          <p className="ws-small ws-muted">No saved version snapshots recorded yet.</p>
        ) : (
          <div className="ws-stack !gap-2 max-h-[56vh] overflow-y-auto pr-1">
            {versions.map((ver) => {
              const isCurrent = ver.version === latestVersion;
              return (
                <article
                  key={ver.version}
                  className="ws-stack !gap-2 rounded-[10px] border border-[var(--ab-border)] p-3"
                >
                  <div className="ws-between">
                    <div className="ws-row">
                      <strong>v{ver.version}</strong>
                      {isCurrent && <Tag tone="ok">Current</Tag>}
                      <Tag>{ver.stepCount} step{ver.stepCount === 1 ? '' : 's'}</Tag>
                    </div>
                    <span className="ws-small ws-muted">
                      {new Date(ver.savedAt).toLocaleString()}
                    </span>
                  </div>
                  <p className="ws-small">{ver.summary}</p>
                  <p className="ws-small ws-muted">
                    {ver.name} · {ver.triggerType}
                  </p>
                  <div className="ws-chips">
                    {ver.steps.map((s, idx) => (
                      <span key={String(s.id ?? idx)} className="ws-chip">
                        {idx + 1}. {String(s.name ?? s.id ?? 'Step')}
                      </span>
                    ))}
                  </div>
                  <div className="ws-row">
                    <button
                      type="button"
                      className="ws-btn ws-btn-sm"
                      onClick={() => onLoadDraft(ver)}
                    >
                      Load into editor
                    </button>
                    {!isCurrent && (
                      <button
                        type="button"
                        className="ws-btn ws-btn-pri ws-btn-sm"
                        disabled={restoringVersion !== null}
                        onClick={() => onRestoreVersion(ver.version)}
                      >
                        <RotateCcw size={13} aria-hidden="true" />
                        {restoringVersion === ver.version ? 'Restoring…' : `Restore v${ver.version}`}
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </Modal>
  );
}

export function WorkflowImportModal({
  onClose,
  onImport,
}: {
  onClose: () => void;
  onImport: (draft: WorkflowDraftState, sanitizedWriteCount: number) => void;
}) {
  const [rawJson, setRawJson] = useState('');
  const [fileError, setFileError] = useState<string | null>(null);

  const parsed = rawJson.trim() ? parseImportedWorkflow(rawJson) : null;

  const handleFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    setFileError(null);
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > 128 * 1024) {
      setFileError('Workflow JSON file exceeds the 128 KB size limit.');
      return;
    }
    try {
      const text = await file.text();
      setRawJson(text);
    } catch {
      setFileError('Could not read the selected file.');
    }
  };

  return (
    <Modal label="Import workflow JSON" onClose={onClose}>
      <div className="ws-stack !gap-4">
        <div className="ws-between">
          <div className="flex items-center gap-2">
            <Upload size={18} aria-hidden="true" />
            <div>
              <h2>Import workflow</h2>
              <p className="ws-small ws-muted">Load an exported ActionBridge workflow bundle into the visual editor.</p>
            </div>
          </div>
          <button type="button" className="ws-btn ws-btn-sm" onClick={onClose}>
            Close
          </button>
        </div>

        <label className="ws-field">
          Choose JSON file (.json)
          <input
            type="file"
            accept=".json,application/json"
            className="ws-input"
            onChange={(event) => void handleFile(event)}
          />
        </label>

        <label className="ws-field">
          Or paste workflow JSON
          <textarea
            aria-label="Workflow import JSON"
            className="ws-input ws-mono"
            rows={8}
            placeholder='{"schemaVersion":1,"workflow":{"name":"...","triggerType":"manual","steps":[...]}}'
            value={rawJson}
            onChange={(event) => {
              setFileError(null);
              setRawJson(event.target.value);
            }}
          />
        </label>

        {(fileError || (parsed && !parsed.ok)) && (
          <div role="alert" className="ws-notice" data-tone="deny">
            {fileError ?? (parsed && !parsed.ok ? parsed.error : '')}
          </div>
        )}

        {parsed && parsed.ok && (
          <div className="ws-notice ws-stack !gap-1" data-tone="ok">
            <strong>Ready to import: {parsed.draft.name}</strong>
            <span className="ws-small">
              Trigger: {parsed.draft.triggerType} · {parsed.draft.steps.length} step
              {parsed.draft.steps.length === 1 ? '' : 's'}
            </span>
            {parsed.sanitizedWriteCount > 0 && (
              <span className="ws-small">
                {parsed.sanitizedWriteCount} automated write step
                {parsed.sanitizedWriteCount === 1 ? ' was' : 's were'} reset to per-run approval for safety.
              </span>
            )}
          </div>
        )}

        <div className="ws-row justify-end">
          <button type="button" className="ws-btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="ws-btn ws-btn-pri"
            disabled={!parsed || !parsed.ok}
            onClick={() => {
              if (parsed && parsed.ok) {
                onImport(parsed.draft, parsed.sanitizedWriteCount);
              }
            }}
          >
            Import into editor
          </button>
        </div>
      </div>
    </Modal>
  );
}
