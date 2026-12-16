import React, { useEffect, useId, useRef } from "react";

/**
 * @param {{ title: string, testId: string, onClose: () => void, busy?: boolean, children: React.ReactNode,
 *   onSubmit?: React.FormEventHandler<HTMLFormElement>, wide?: boolean }} props
 */
export function AcademyDialog({ title, testId, onClose, busy, onSubmit, children, wide }) {
  const ref = useRef(/** @type {HTMLDialogElement | null} */ (null));
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    const input = dialog?.querySelector("[data-initial-focus]") ?? dialog?.querySelector("input:not([readonly])");
    if (input instanceof HTMLElement) input.focus();
    return () => dialog?.close();
  }, []);

  return (
    <dialog ref={ref} className={wide ? "academy-modal academy-modal-wide" : "academy-modal"} aria-labelledby={titleId} data-testid={testId}
      onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}
      onKeyDown={(event) => { if (event.key === "Tab" || event.key === "Escape") event.stopPropagation(); }}>
      <form onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onSubmit?.(event);
      }}>
        <header className="academy-modal-header">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="academy-close" disabled={busy} onClick={onClose} aria-label="关闭弹窗">×</button>
        </header>
        {children}
      </form>
    </dialog>
  );
}
