import type { ReactNode, InputHTMLAttributes, ButtonHTMLAttributes } from "react";

/* ─── Workbench UI primitives ─── */

export function UiPage({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div className={`min-h-screen bg-ui-cream font-sans text-ui-black ${className}`}>
      {children}
    </div>
  );
}

export function UiCard({
  children,
  className = "",
  hover = true,
  color = "white",
  shadow = "soft",
}: {
  children: ReactNode;
  className?: string;
  hover?: boolean;
  color?: "white" | "secondary" | "muted" | "accent" | "black";
  shadow?: "soft-sm" | "soft" | "soft-md" | "soft-lg" | "none";
}) {
  const bgMap = {
    white: "bg-white",
    secondary: "bg-ui-secondary",
    muted: "bg-ui-muted",
    accent: "bg-ui-accent",
    black: "bg-ui-black",
  };

  return (
    <div
      className={`ui-card min-w-0 border border-ui-black ${
        shadow === "none" ? "" : `shadow-${shadow}`
      } ${bgMap[color]} ${hover ? "motion-surface " : ""} ${className}`}
    >
      {children}
    </div>
  );
}

export function UiButton({
  children,
  className = "",
  variant = "primary",
  size = "md",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "outline" | "ghost";
  size?: "sm" | "md" | "lg";
}) {
  const variantClasses = {
    primary: "bg-ui-accent text-white border-ui-black",
    secondary: "bg-ui-secondary text-ui-black border-ui-black",
    outline: "bg-white text-ui-black border-ui-black",
    ghost: "bg-transparent text-ui-black border border-transparent hover:border-ui-black",
  };

  const sizeClasses = {
    sm: "min-h-[34px] px-3 py-1.5 text-sm",
    md: "min-h-[40px] px-4 py-2 text-sm",
    lg: "min-h-[46px] px-6 py-2.5 text-base",
  };

  return (
    <button
      className={`ui-button ui-button--${variant} motion-interactive inline-flex items-center justify-center border font-semibold tracking-normal shadow-soft-sm disabled:opacity-50 disabled:cursor-not-allowed ${variantClasses[variant]} ${sizeClasses[size]} ${className}`}
      {...props}
    >
      {children}
    </button>
  );
}

export function UiInput({ className = "", ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={`ui-input min-w-0 w-full min-h-[42px] border border-ui-black bg-white px-3.5 py-2.5 font-medium text-ui-black placeholder:text-ui-black/50 outline-none focus:bg-ui-secondary focus:shadow-soft-sm ${className}`}
      {...props}
    />
  );
}

export function UiTextarea({ className = "", ...props }: InputHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      className={`ui-input min-w-0 w-full min-h-[112px] border border-ui-black bg-white px-3.5 py-2.5 font-medium text-ui-black placeholder:text-ui-black/50 outline-none focus:bg-ui-secondary focus:shadow-soft-sm ${className}`}
      {...props}
    />
  );
}

export function UiSelect({ className = "", children, ...props }: InputHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={`ui-input min-w-0 w-full min-h-[42px] border border-ui-black bg-white px-3.5 py-2.5 font-medium text-ui-black outline-none focus:bg-ui-secondary focus:shadow-soft-sm ${className}`}
      {...props}
    >
      {children}
    </select>
  );
}

export function UiBadge({
  children,
  className = "",
  color = "accent",
  rotate = 0,
}: {
  children: ReactNode;
  className?: string;
  color?: "accent" | "secondary" | "muted" | "white" | "black";
  rotate?: number;
}) {
  const colorMap = {
    accent: "bg-ui-accent text-white",
    secondary: "bg-ui-secondary text-ui-black",
    muted: "bg-ui-muted text-ui-black",
    white: "bg-white text-ui-black",
    black: "bg-ui-black text-white",
  };

  return (
    <span
      className={`ui-badge inline-block border border-ui-black px-2 py-0.5 font-semibold text-xs tracking-wide shadow-soft-sm ${colorMap[color]} ${className}`}
      style={{ transform: rotate ? `rotate(${rotate}deg)` : undefined }}
    >
      {children}
    </span>
  );
}

export function UiLabel({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <span className={`font-semibold text-[11px] tracking-[0.1em] text-ui-black/70 ${className}`}>
      {children}
    </span>
  );
}

export function UiTitle({
  children,
  as: Tag = "h2",
  className = "",
  size = "md",
}: {
  children: ReactNode;
  as?: "h1" | "h2" | "h3" | "h4";
  className?: string;
  size?: "xl" | "lg" | "md" | "sm";
}) {
  const sizeClasses = {
    xl: "text-6xl md:text-7xl",
    lg: "text-4xl md:text-5xl",
    md: "text-2xl md:text-3xl",
    sm: "text-lg md:text-xl",
  };

  return <Tag className={`font-semibold tracking-tight ${sizeClasses[size]} ${className}`}>{children}</Tag>;
}

export function UiSection({
  children,
  className = "",
  title,
  eyebrow,
}: {
  children: ReactNode;
  className?: string;
  title?: ReactNode;
  eyebrow?: ReactNode;
}) {
  return (
    <section className={`py-12 ${className}`}>
      {(eyebrow || title) && (
        <div className="mb-6">
          {eyebrow && <UiLabel className="mb-2 block text-ui-accent">{eyebrow}</UiLabel>}
          {title && <UiTitle>{title}</UiTitle>}
        </div>
      )}
      {children}
    </section>
  );
}

export function UiGrid({
  children,
  className = "",
  cols = 3,
}: {
  children: ReactNode;
  className?: string;
  cols?: 1 | 2 | 3 | 4;
}) {
  const colsClass = {
    1: "grid-cols-1",
    2: "grid-cols-1 md:grid-cols-2",
    3: "grid-cols-1 md:grid-cols-2 lg:grid-cols-3",
    4: "grid-cols-1 md:grid-cols-2 lg:grid-cols-4",
  };

  return <div className={`grid gap-6 ${colsClass[cols]} ${className}`}>{children}</div>;
}
