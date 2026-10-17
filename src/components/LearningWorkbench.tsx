import { useEffect, useId, useRef, type ReactNode } from "react";
import { X } from "lucide-react";

export function LearningDialog({
  title,
  open,
  busy = false,
  onClose,
  children,
}: {
  title: string;
  open: boolean;
  busy?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    if (!open) return;
    const dialog = ref.current;
    const previousOverflow = document.body.style.overflow;
    dialog?.showModal();
    document.body.style.overflow = "hidden";
    return () => {
      dialog?.close();
      document.body.style.overflow = previousOverflow;
    };
  }, [open]);
  return (
    <dialog
      ref={ref}
      className="lp-dialog"
      aria-labelledby={titleId}
      aria-busy={busy}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      onClick={(event) => {
        if (!busy && event.target === event.currentTarget) onClose();
      }}
    >
      <div className="lp-dialog-content">
        <div className="lp-section-heading">
          <h2 id={titleId}>{title}</h2>
          <button
            type="button"
            className="lp-icon-button"
            aria-label="关闭"
            disabled={busy}
            onClick={onClose}
          >
            <X size={21} aria-hidden="true" />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

export function LearningTabs<T extends string>({
  id,
  label,
  value,
  tabs,
  onChange,
  collection = false,
}: {
  id: string;
  label: string;
  value: T;
  tabs: Array<{ value: T; label: ReactNode }>;
  onChange: (value: T) => void;
  collection?: boolean;
}) {
  return (
    <div
      className={collection ? "lp-collection-tabs" : "lp-tabs"}
      role="tablist"
      aria-label={label}
    >
      {tabs.map((tab, index) => (
        <button
          type="button"
          role="tab"
          key={tab.value}
          id={`${id}-${tab.value}`}
          aria-selected={value === tab.value}
          tabIndex={value === tab.value ? 0 : -1}
          aria-controls={`${id}-panel`}
          onClick={() => onChange(tab.value)}
          onKeyDown={(event) => {
            let next = index;
            if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
            else if (event.key === "ArrowLeft")
              next = (index - 1 + tabs.length) % tabs.length;
            else if (event.key === "Home") next = 0;
            else if (event.key === "End") next = tabs.length - 1;
            else return;
            event.preventDefault();
            onChange(tabs[next].value);
            document.getElementById(`${id}-${tabs[next].value}`)?.focus();
          }}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}
