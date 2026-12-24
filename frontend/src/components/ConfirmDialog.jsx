import { useState } from 'react';

function ConfirmDialogBody({
  title,
  message,
  confirmLabel,
  cancelLabel,
  requireText,
  danger,
  onConfirm,
  onCancel,
  children,
}) {
  const [typed, setTyped] = useState('');

  const isLocked = Boolean(requireText) && typed.trim() !== requireText;

  function handleConfirm() {
    if (isLocked) return;
    onConfirm?.();
  }

  function handleCancel() {
    onCancel?.();
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="confirm-title">
      <div className="modal-card">
        <h3 id="confirm-title">{title}</h3>
        {message && <p className="muted">{message}</p>}
        {children}
        {requireText && (
          <label className="field">
            <span>
              Type <code>{requireText}</code> to confirm
            </span>
            <input
              type="text"
              autoFocus
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              placeholder={requireText}
            />
          </label>
        )}
        <div className="modal-actions">
          <button type="button" className="btn btn-outline" onClick={handleCancel}>
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`}
            disabled={isLocked}
            onClick={handleConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  requireText = '',
  danger = false,
  onConfirm,
  onCancel,
  children,
}) {
  if (!open) return null;

  return (
    <ConfirmDialogBody
      title={title}
      message={message}
      confirmLabel={confirmLabel}
      cancelLabel={cancelLabel}
      requireText={requireText}
      danger={danger}
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      {children}
    </ConfirmDialogBody>
  );
}
