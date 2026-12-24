import { useEffect, useRef, useState, type ReactNode } from "react";
import { motion } from "framer-motion";
import { useMotionPreference } from "../motion/useMotionPreference";
import { motionTokens } from "../motion/tokens";
import {
  ArrowUpRight,
  BarChart3,
  BookOpenCheck,
  Bot,
  ClipboardList,
  FileQuestion,
  FileText,
  GraduationCap,
  Layers3,
  ListChecks,
  Menu,
  Plus,
  Settings,
  Video,
  X,
  type LucideIcon,
} from "lucide-react";
import type { View } from "../types";
import { isHosted } from "../lib/hostedMode";
import { DesktopNetworkStatus } from "./desktop/DesktopRuntime";
import { PwaInstallControl, PwaStatus } from "./pwa/PwaStatus";

type Destination = "dashboard" | "learning" | "stats" | "items" | "decks" | "courses" | "videos" | "exams" | "notes" | "agent" | "settings";
type NavigationItem = { key: Destination; label: string; icon: LucideIcon };

const navigationGroups: Array<{ label: string; items: NavigationItem[] }> = [
  {
    label: "日常学习",
    items: [
      { key: "dashboard", label: "今日任务", icon: ClipboardList },
      { key: "learning", label: "学习计划", icon: ListChecks },
      { key: "stats", label: "学习进度", icon: BarChart3 },
    ],
  },
  {
    label: "学习资料",
    items: [
      { key: "items", label: "学习项", icon: BookOpenCheck },
      { key: "decks", label: "卡组", icon: Layers3 },
      { key: "courses", label: "课程", icon: GraduationCap },
      { key: "videos", label: "视频学习", icon: Video },
      { key: "exams", label: "试卷", icon: FileQuestion },
      { key: "notes", label: "笔记", icon: FileText },
    ],
  },
  {
    label: "工作台",
    items: [
      ...(!isHosted ? [{ key: "agent" as const, label: "学习助手", icon: Bot }] : []),
      { key: "settings", label: isHosted ? "练习设置" : "设置", icon: Settings },
    ],
  },
];

const allItems = navigationGroups.flatMap((group) => group.items);
const mobileItems = (["dashboard", "learning", "videos", "stats"] as Destination[])
  .map((key) => allItems.find((item) => item.key === key)!);
const moreItems = allItems
  .filter((item) => !mobileItems.some((mobile) => mobile.key === item.key));

function destinationFor(view: View): Destination {
  switch (view.name) {
    case "practice":
    case "coursePractice":
    case "semanticDemo":
      return "dashboard";
    case "wordbook":
      return "learning";
    case "new":
    case "detail":
      return "items";
    case "readingArticle":
    case "reading":
      return "videos";
    case "courseLessons":
    case "courseLesson":
      return "courses";
    default:
      return view.name;
  }
}

function viewTitle(view: View) {
  if (view.name === "coursePractice") return "课程练习";
  if (view.name === "practice") return "今日练习";
  if (view.name === "semanticDemo") return "语意训练";
  if (view.name === "new") return "添加学习项";
  if (view.name === "detail") return "学习项详情";
  if (view.name === "wordbook") return "词书";
  if (view.name === "courses" || view.name === "courseLessons" || view.name === "courseLesson") return "课程";
  if (view.name === "reading" || view.name === "readingArticle") return "视频学习";
  return navigationGroups.flatMap((group) => group.items).find((item) => item.key === view.name)?.label ?? "学习工作台";
}

export function AppShell({
  view,
  setView,
  preloadView,
  toast,
  children,
}: {
  view: View;
  setView: (view: View) => void;
  preloadView?: (view: View) => void;
  toast: string;
  children: ReactNode;
}) {
  const [moreOpen, setMoreOpen] = useState(false);
  const reducedMotion = useMotionPreference();
  const moreToggleRef = useRef<HTMLButtonElement>(null);
  const moreCloseRef = useRef<HTMLButtonElement>(null);
  const morePanelRef = useRef<HTMLDivElement>(null);
  const active = destinationFor(view);
  const focused = view.name === "practice" || view.name === "coursePractice" || view.name === "semanticDemo";
  const todayLabel = new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric", weekday: "long" }).format(new Date()).replace("日", "日 · ");

  useEffect(() => setMoreOpen(false), [view.name]);
  useEffect(() => { if (moreOpen) moreCloseRef.current?.focus(); }, [moreOpen]);
  useEffect(() => {
    if (!moreOpen) return;
    const onMobileBack = (event: Event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      setMoreOpen(false);
      moreToggleRef.current?.focus();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMoreOpen(false);
        moreToggleRef.current?.focus();
      } else if (event.key === "Tab") {
        const buttons = Array.from(morePanelRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
        const first = buttons[0];
        const last = buttons[buttons.length - 1];
        if (!first || !last) return;
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("vocab-mobile-back", onMobileBack, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("vocab-mobile-back", onMobileBack, true);
    };
  }, [moreOpen]);

  function navigate(key: Destination) {
    setMoreOpen(false);
    setView({ name: key } as View);
  }

  function closeMore() {
    setMoreOpen(false);
    moreToggleRef.current?.focus();
  }

  function navigationButton(item: NavigationItem, location: "sidebar" | "mobile" | "more") {
    const Icon = item.icon;
    return (
      <button
        key={item.key}
        type="button"
        className={`studio-nav-item studio-nav-item--${location}${active === item.key ? " is-active" : ""}`}
        aria-current={active === item.key ? "page" : undefined}
        onPointerEnter={() => preloadView?.({ name: item.key } as View)}
        onFocus={() => preloadView?.({ name: item.key } as View)}
        onTouchStart={() => preloadView?.({ name: item.key } as View)}
        onClick={() => navigate(item.key)}
      >
        {active === item.key && <motion.span
          className="studio-nav-highlight"
          aria-hidden="true"
          layoutId={reducedMotion ? undefined : `studio-nav-${location}`}
          transition={{ type: "spring", ...motionTokens.spring.navigation }}
        />}
        <Icon size={location === "mobile" ? 20 : 18} strokeWidth={active === item.key ? 2.1 : 1.75} aria-hidden="true" />
        <span>{item.label}</span>
        {item.key === "agent" && window.vocabDesktop && <small className="desktop-online-label">需联网</small>}
      </button>
    );
  }

  return (
    <div className={`studio-shell${focused ? " studio-shell--focused" : ""}`}>
      {!focused && <aside className="studio-sidebar" aria-label="主导航">
        <button type="button" className="studio-brand" onClick={() => navigate("dashboard")}>
          <span className="studio-brand-mark">
            <span className="studio-letter-brand" aria-hidden="true">a</span>
          </span>
          <span><strong>词汇内化</strong><small>LEARNING STUDIO</small></span>
        </button>
        <div className="studio-sidebar-body">
          {navigationGroups.map((group) => <nav key={group.label} className="studio-nav-group" aria-label={group.label}>
            <p className="studio-nav-label">{group.label}</p>
            {group.items.map((item) => navigationButton(item, "sidebar"))}
          </nav>)}
        </div>
        <button type="button" className="studio-sidebar-add" onPointerEnter={() => preloadView?.({ name: "new" })} onFocus={() => preloadView?.({ name: "new" })} onClick={() => setView({ name: "new" })}>
          <Plus size={19} aria-hidden="true" /> 添加学习项 <ArrowUpRight size={17} aria-hidden="true" />
        </button>
      </aside>}

      <div className="studio-main-column">
        {!focused && <header className="studio-topbar">
          <button type="button" className="studio-mobile-brand" onClick={() => navigate("dashboard")}
            aria-label="返回今日任务"><span className="studio-letter-brand" aria-hidden="true">a</span></button>
          <div className="studio-page-context"><span>学习工作台</span><strong>{viewTitle(view)}</strong></div>
          <div className="studio-topbar-right">
            {isHosted ? <a className="studio-account-link" href="/account">我的账号</a> : <>
              <PwaInstallControl />
              <DesktopNetworkStatus />
              <span className="studio-date">{todayLabel}</span>
            </>}
            <button type="button" className="studio-topbar-add" aria-label="添加学习项" onPointerEnter={() => preloadView?.({ name: "new" })} onFocus={() => preloadView?.({ name: "new" })} onClick={() => setView({ name: "new" })}>
              <Plus size={18} aria-hidden="true" /><span>添加学习项</span>
            </button>
          </div>
        </header>}
        {!isHosted && <PwaStatus />}
        <main className="studio-content" id="main-content">{children}</main>
      </div>

      {!focused && <>
        {moreOpen && <div className="studio-more-layer">
          <button type="button" className="studio-more-backdrop" aria-label="关闭更多菜单" onClick={closeMore} />
          <div ref={morePanelRef} id="studio-more-menu" className="studio-more-panel" role="dialog" aria-modal="true" aria-label="更多页面">
            <div className="studio-more-header"><strong>更多</strong><button ref={moreCloseRef} type="button" onClick={closeMore} aria-label="关闭更多菜单"><X size={21} /></button></div>
            <div className="studio-more-links">{moreItems.map((item) => navigationButton(item, "more"))}</div>
            <button type="button" className="studio-more-add" onPointerEnter={() => preloadView?.({ name: "new" })} onFocus={() => preloadView?.({ name: "new" })} onClick={() => { setMoreOpen(false); setView({ name: "new" }); }}><Plus size={19} />添加学习项</button>
          </div>
        </div>}
        <nav className="studio-mobile-nav" aria-label="手机导航">
          {mobileItems.map((item) => navigationButton(item, "mobile"))}
          <button ref={moreToggleRef} type="button" className={`studio-nav-item studio-nav-item--mobile${moreOpen || moreItems.some((item) => item.key === active) ? " is-active" : ""}`}
            aria-expanded={moreOpen} aria-controls={moreOpen ? "studio-more-menu" : undefined} onClick={() => setMoreOpen((open) => !open)}>
            {(moreOpen || moreItems.some((item) => item.key === active)) && <motion.span
              className="studio-nav-highlight"
              aria-hidden="true"
              layoutId={reducedMotion ? undefined : "studio-nav-mobile"}
              transition={{ type: "spring", ...motionTokens.spring.navigation }}
            />}
            <Menu size={20} strokeWidth={1.9} aria-hidden="true" /><span>更多</span>
          </button>
        </nav>
      </>}
      {toast && <div className="studio-toast" role="status" aria-live="polite">{toast}</div>}
    </div>
  );
}
