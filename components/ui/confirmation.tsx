"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";

export type ConfirmationOptions = {
  message: string;
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "default" | "danger";
};

type ConfirmationRequest = ConfirmationOptions & {
  id: number;
  resolve: (confirmed: boolean) => void;
};

type ConfirmAction = (
  message: string,
  options?: Omit<ConfirmationOptions, "message">,
) => Promise<boolean>;

const ConfirmationContext = createContext<ConfirmAction | null>(null);

export function useConfirmAction(): ConfirmAction {
  const confirm = useContext(ConfirmationContext);
  if (!confirm) {
    throw new Error("useConfirmAction must be used within ConfirmationProvider.");
  }
  return confirm;
}

export function ConfirmationProvider({ children }: { children: ReactNode }) {
  const [active, setActive] = useState<ConfirmationRequest | null>(null);
  const activeRequest = useRef<ConfirmationRequest | null>(null);
  const queued = useRef<ConfirmationRequest[]>([]);
  const nextId = useRef(0);

  const confirm = useCallback<ConfirmAction>((message, options = {}) => new Promise(resolve => {
    // Repeated clicks must not queue multiple copies of a paid-action confirmation.
    if (activeRequest.current?.message === message || queued.current.some(request => request.message === message)) { resolve(false); return; }
    const request: ConfirmationRequest = {
      ...options,
      title: options.title ?? "Please confirm",
      confirmLabel: options.confirmLabel ?? "Continue",
      cancelLabel: options.cancelLabel ?? "Cancel",
      tone: options.tone ?? "default",
      message,
      id: ++nextId.current,
      resolve,
    };

    if (activeRequest.current) {
      queued.current.push(request);
      return;
    }

    activeRequest.current = request;
    setActive(request);
  }), []);

  const finish = useCallback((confirmed: boolean) => {
    const current = activeRequest.current;
    if (!current) return;

    current.resolve(confirmed);
    const next = queued.current.shift() ?? null;
    activeRequest.current = next;
    setActive(next);
  }, []);

  useEffect(() => () => {
    activeRequest.current?.resolve(false);
    queued.current.forEach(request => request.resolve(false));
    activeRequest.current = null;
    queued.current = [];
  }, []);

  return (
    <ConfirmationContext.Provider value={confirm}>
      {children}
      {active ? <ConfirmationDialog key={active.id} request={active} onResolve={finish} /> : null}
    </ConfirmationContext.Provider>
  );
}

function ConfirmationDialog({
  request,
  onResolve,
}: {
  request: ConfirmationRequest;
  onResolve: (confirmed: boolean) => void;
}) {
  const cancelButton = useRef<HTMLButtonElement>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const previousFocus = document.activeElement;
    cancelButton.current?.focus();
    return () => {
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) {
        previousFocus.focus();
      }
    };
  }, [request.id]);

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      onResolve(false);
      return;
    }
    if (event.key !== "Tab") return;

    const first = cancelButton.current;
    const last = confirmButton.current;
    if (!first || !last) return;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const titleId = `studio-confirm-title-${request.id}`;
  const messageId = `studio-confirm-message-${request.id}`;

  return (
    <div
      className="studio-confirm-backdrop"
      onMouseDown={event => {
        if (event.target === event.currentTarget) onResolve(false);
      }}
    >
      <section
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={messageId}
        className="studio-confirm-dialog"
        onKeyDown={handleKeyDown}
      >
        <h2 id={titleId}>{request.title}</h2>
        <p id={messageId}>{request.message}</p>
        <div className="studio-confirm-actions">
          <button ref={cancelButton} type="button" className="studio-confirm-cancel" onClick={() => onResolve(false)}>
            {request.cancelLabel}
          </button>
          <button
            ref={confirmButton}
            type="button"
            className={`studio-confirm-accept ${request.tone === "danger" ? "danger" : ""}`}
            onClick={() => onResolve(true)}
          >
            {request.confirmLabel}
          </button>
        </div>
      </section>
    </div>
  );
}
