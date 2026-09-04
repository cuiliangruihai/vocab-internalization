import type { ReactNode, InputHTMLAttributes, ButtonHTMLAttributes } from "react";

/* ─── Neo-brutalism primitives ─── */

export function NeoPage({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div className={`min-h-screen bg-neo-cream font-sans text-neo-black ${className}`}>
      {children}
    </div>
  );
}

export function NeoCard({
  children,
  className = "",
  hover = true,
  color = "white",
  shadow = "neo",
}: {
  children: ReactNode;
  className?: string;
  hover?: boolean;
  color?: "white" | "secondary" | "muted" | "accent" | "black";
  shadow?: "neo-sm" | "neo" | "neo-md" | "neo-lg" | "none";
}) {
  const bgMap = {
    white: "bg-white",
    secondary: "bg-neo-secondary",
    muted: "bg-neo-muted",
    accent: "bg-neo-accent",
    black: "bg-neo-black",
  };

  return (
    <div
      className={`border-4 border-neo-black ${
        shadow === "none" ? "" : `shadow-${shadow}`
      } ${bgMap[color]} ${hover ? "transition-transform duration-200 hover:-translate-y-1" : ""} ${className}`}
    >
      {children}
    </div>
  );
}

export function NeoButton({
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
    primary: "bg-neo-accent text-white border-neo-black",
    secondary: "bg-neo-secondary text-neo-black border-neo-black",
    outline: "bg-white text-neo-black border-neo-black",
    ghost: "bg-transparent text-neo-black border-2 border-transparent hover:border-neo-black",
  };

  const sizeClasses = {
    sm: "px-3 py-1 text-sm",
    md: "px-4 py-2 text-base",
    lg: "px-6 py-3 text-lg",
  };

  return (
    <button
      className={`inline-flex items-center justify-center border-4 font-black uppercase tracking-wider shadow-neo-sm transition-all duration-100 active:translate-x-1 active:translate-y-1 active:shadow-none disabled:opacity-50 disabled:cursor-not-allowed ${variantClasses[variant]} ${sizeClasses[size]} ${className}`}
      {...props}
    >
      {children}
    </button>
  );
}

export function NeoInput({ className = "", ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={`w-full border-4 border-neo-black bg-white px-4 py-3 font-bold text-neo-black placeholder:text-neo-black/40 outline-none focus:bg-neo-secondary focus:shadow-neo-sm ${className}`}
      {...props}
    />
  );
}

export function NeoTextarea({ className = "", ...props }: InputHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      className={`w-full min-h-[120px] border-4 border-neo-black bg-white px-4 py-3 font-bold text-neo-black placeholder:text-neo-black/40 outline-none focus:bg-neo-secondary focus:shadow-neo-sm ${className}`}
      {...props}
    />
  );
}

export function NeoSelect({ className = "", children, ...props }: InputHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={`w-full border-4 border-neo-black bg-white px-4 py-3 font-bold text-neo-black outline-none focus:bg-neo-secondary focus:shadow-neo-sm ${className}`}
      {...props}
    >
      {children}
    </select>
  );
}

export function NeoBadge({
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
    accent: "bg-neo-accent text-white",
    secondary: "bg-neo-secondary text-neo-black",
    muted: "bg-neo-muted text-neo-black",
    white: "bg-white text-neo-black",
    black: "bg-neo-black text-white",
  };

  return (
    <span
      className={`inline-block border-4 border-neo-black px-2 py-0.5 font-black text-xs uppercase tracking-widest shadow-neo-sm ${colorMap[color]} ${className}`}
      style={{ transform: `rotate(${rotate}deg)` }}
    >
      {children}
    </span>
  );
}

export function NeoLabel({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <span className={`font-black text-xs uppercase tracking-widest text-neo-black/70 ${className}`}>
      {children}
    </span>
  );
}

export function NeoTitle({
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

  return <Tag className={`font-black uppercase tracking-tight ${sizeClasses[size]} ${className}`}>{children}</Tag>;
}

export function NeoSection({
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
          {eyebrow && <NeoLabel className="mb-2 block text-neo-accent">{eyebrow}</NeoLabel>}
          {title && <NeoTitle>{title}</NeoTitle>}
        </div>
      )}
      {children}
    </section>
  );
}

export function NeoGrid({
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
