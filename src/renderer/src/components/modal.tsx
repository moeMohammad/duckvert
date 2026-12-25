// A native <dialog> opened modally: focus is trapped, Escape closes it, and focus returns to
// the control that opened it.
import { type ReactNode, useEffect, useRef } from 'react';
import { UI } from '../lib/messages.ts';

export function Modal({
  title,
  onClose,
  children,
  footer,
}: {
  title: string;
  onClose(): void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<Element | null>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d || d.open) return;
    opener.current = document.activeElement;
    d.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      className="modal"
      aria-labelledby="modal-title"
      onClose={() => {
        onClose();
        if (opener.current instanceof HTMLElement) opener.current.focus();
      }}
    >
      <header>
        <h2 id="modal-title">{title}</h2>
      </header>
      <div className="modal-body">{children}</div>
      <footer>
        {footer}
        <button type="button" onClick={() => ref.current?.close()}>
          {UI.close}
        </button>
      </footer>
    </dialog>
  );
}
