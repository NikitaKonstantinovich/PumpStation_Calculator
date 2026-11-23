"use client";
import { useEffect, useRef, type ReactNode } from "react";

type ActionIcon = "version" | "pumps" | "catalog" | "projects";
function Icon({ name }: { name: ActionIcon }) {
  return <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    {name === "version" ? <><path d="M20 7v5h-5M4 17v-5h5"/><path d="M6.2 6.2A8 8 0 0 1 20 12M4 12a8 8 0 0 0 13.8 5.8"/></> :
      name === "pumps" ? <><circle cx="12" cy="12" r="4"/><path d="M12 2v4m0 12v4M2 12h4m12 0h4M5 5l3 3m8 8 3 3M19 5l-3 3M8 16l-3 3"/></> :
      name === "catalog" ? <><path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5"/></> :
      <path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10H3V7Z"/>}
  </svg>;
}

export function ProductAction({ icon, children, description, disabled, onClick }: {
  icon: ActionIcon; children: ReactNode; description?: string; disabled?: boolean; onClick: () => void;
}) {
  return <button type="button" className="nt-workspace-menu__item" disabled={disabled} onClick={onClick}>
    <span className="nt-workspace-menu__icon"><Icon name={icon}/></span>
    <span className="nt-workspace-menu__text"><span className="nt-workspace-menu__label">{children}</span>{description && <small>{description}</small>}</span>
  </button>;
}

export function ProductActionsMenu({ children, version, archive }: { children: ReactNode; version?: string; archive?: ReactNode }) {
  const root = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const outside = (event: Event) => {
      if (root.current?.open && event.target instanceof Node && !root.current.contains(event.target)) root.current.open = false;
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !root.current?.open) return;
      event.preventDefault(); event.stopPropagation();
      root.current.open = false;
      root.current.querySelector("summary")?.focus();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape, true);
    };
  }, []);
  return <details ref={root} className="nt-workspace-menu" onClickCapture={event => {
    const button = event.target instanceof Element ? event.target.closest("button") : null;
    if (!button || button.disabled || !root.current?.open) return;
    // Close before an action opens a dialog or starts an asynchronous request.
    root.current.open = false;
    root.current.querySelector("summary")?.focus();
  }}>
    <summary><span>Действия продукта</span><svg className="nt-workspace-menu__chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d="m6 9 6 6 6-6"/></svg></summary>
    <div className="nt-workspace-menu__panel" role="group" aria-label="Действия продукта">
      <div className="nt-workspace-menu__heading">Обновление проекта</div>
      {children}
      {(version || archive) && <footer className="nt-workspace-menu__footer">{version && <span title={version}>Закреплённая версия <code>{version.slice(0, 8)}</code></span>}{archive}</footer>}
    </div>
  </details>;
}
