'use client';

import { useEffect, useRef } from 'react';

/** A native modal dialog: focus is trapped, Escape closes, and focus returns to the opener. */
export function Modal({ label, onClose, children, variant = 'dialog', role }: {
  label: string;
  onClose: () => void;
  children: React.ReactNode;
  variant?: 'dialog' | 'drawer';
  role?: 'alertdialog';
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const overflow = document.body.style.overflow;
    if (dialog && !dialog.open) dialog.showModal();
    document.body.style.overflow = 'hidden';
    return () => {
      if (dialog?.open) dialog.close();
      document.body.style.overflow = overflow;
      if (opener?.isConnected) opener.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      role={role}
      aria-label={label}
      aria-modal="true"
      className={variant === 'drawer' ? 'ws-drawer' : 'ws-dialog'}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => {
        // Only a click on the backdrop itself closes; clicks inside never target the dialog's padding box.
        if (event.target !== event.currentTarget) return;
        const box = event.currentTarget.getBoundingClientRect();
        const inside = event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom;
        if (!inside) onClose();
      }}
    >
      {children}
    </dialog>
  );
}
