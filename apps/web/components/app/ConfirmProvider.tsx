'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Modal } from './Modal';

export interface ConfirmOptions {
  title: string;
  body: string;
  action: string;
  cancel?: string;
  danger?: boolean;
}

const Confirm = createContext<(options: ConfirmOptions) => Promise<boolean>>(async () => false);

/** `await confirm({...})` resolves true only when the person presses the action button. */
export function useConfirm() {
  return useContext(Confirm);
}

export function ConfirmProvider({ children }: { children: React.ReactNode }) {
  const [options, setOptions] = useState<ConfirmOptions | null>(null);
  const resolver = useRef<((value: boolean) => void) | null>(null);

  const answer = useCallback((value: boolean) => {
    resolver.current?.(value);
    resolver.current = null;
    setOptions(null);
  }, []);

  const confirm = useCallback((next: ConfirmOptions) => new Promise<boolean>((resolve) => {
    // A second request while one is open is refused rather than replacing what the person is reading.
    if (resolver.current) { resolve(false); return; }
    resolver.current = resolve;
    setOptions(next);
  }), []);

  // Leaving the workspace (sign-out, session change) counts as "no".
  useEffect(() => () => { resolver.current?.(false); resolver.current = null; }, []);

  return (
    <Confirm.Provider value={confirm}>
      {children}
      {options && (
        <Modal label={options.title} role="alertdialog" onClose={() => answer(false)}>
          <h2>{options.title}</h2>
          <p className="ws-muted mt-2 mb-4 ws-break">{options.body}</p>
          <div className="ws-row justify-end">
            <button type="button" className="ws-btn" autoFocus onClick={() => answer(false)}>{options.cancel ?? 'Cancel'}</button>
            <button type="button" className={'ws-btn ' + (options.danger ? 'ws-btn-bad' : 'ws-btn-pri')} onClick={() => answer(true)}>{options.action}</button>
          </div>
        </Modal>
      )}
    </Confirm.Provider>
  );
}
