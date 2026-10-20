import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Check } from "lucide-react";
import { UiButton, UiCard, UiInput, UiLabel, UiSelect, UiTextarea } from "../components/primitives";
import { BackButton, Field } from "../components/ui";
import { request, requestBlob } from "../api/client";
import { skillLabels } from "../constants";
import { getInterfaceTheme, saveInterfaceTheme, type InterfaceTheme } from "../lib/interfaceTheme";
import type { AppSettings, SkillName, UnlockRule, View } from "../types";
import { DesktopSettings } from "../components/desktop/DesktopRuntime";
import { SyncSettingsCard } from "../components/SyncSettingsCard";

const GEMINI_TTS_MODELS = ["gemini-3.8-flash-tts", "gemini-3.8-flash-lite-tts"];
const GEMINI_TTS_VOICES = [
  "Kore", "Zephyr", "Puck", "Charon", "Fenrir", "Leda", "Orus", "Aoede", "Callirrhoe", "Autonoe",
  "Enceladus", "Iapetus", "Umbriel", "Algieba", "Despina", "Erinome", "Algenib", "Rasalgethi",
  "Laomedeia", "Achernar", "Alnilam", "Schedar", "Gacrux", "Pulcherrima", "Achird", "Zubenelgenubi",
  "Vindemiatrix", "Sadachbia", "Sadaltager", "Sulafat",
];

const ELEVENLABS_TTS_MODELS = [
  "eleven_multilingual_v2",
  "eleven_turbo_v2_5",
  "eleven_flash_v2_5",
  "eleven_monolingual_v1",
];

const ELEVENLABS_TTS_VOICES: Array<{ id: string; label: string }> = [
  { id: "JBFqnCBsd6RMkjVDRZzb", label: "George (沉稳温和 · 英文)" },
  { id: "21m00Tcm4TlvDq8ikWAM", label: "Rachel (清澈自然 · 美语)" },
  { id: "AZnzlk1XvdvUeBnXmlld", label: "Domi (自信生动 · 美语)" },
  { id: "EXAVITQu4vr4xnSDxMaL", label: "Bella (亲切甜美 · 美语)" },
  { id: "ErXwobaYiN019PkySvjV", label: "Antoni (富有感染力 · 美语)" },
  { id: "MF3mGyEYCl7XYWbV9V6O", label: "Elli (年轻清爽 · 美语)" },
  { id: "TxGEqnHWrfWFTfGW9XjX", label: "Josh (深沉叙事 · 美语)" },
  { id: "VR6AewLTigWG4xSOukaG", label: "Arnold (稳重自信 · 美语)" },
  { id: "pNInz6obpgDQGcFmaJgB", label: "Adam (磁性旁白 · 美语)" },
  { id: "yoZ06aIUZVhUAFaxNbpM", label: "Sam (平实质朴 · 美语)" },
];


export function SkillFlowEditor({ rules, labels, onUpdate, onAdd, onRemove }: {
  rules: UnlockRule[];
  labels: Record<SkillName, string>;
  onUpdate: (id: string, patch: Partial<UnlockRule>) => void;
  onAdd: (from: SkillName, to: SkillName) => void;
  onRemove: (id: string) => void;
}) {
  const allSkills = Object.keys(labels) as SkillName[];
  const targetSkills = new Set(rules.map((r) => r.target_skill));
  const freeSkills = allSkills.filter((s) => !targetSkills.has(s));

  // Layered layout
  const initialLayout = useMemo(() => {
    const layers: SkillName[][] = [freeSkills];
    const placed = new Set(freeSkills);
    let safety = 10;
    while (placed.size < allSkills.length && safety-- > 0) {
      const layer: SkillName[] = [];
      for (const skill of allSkills) {
        if (placed.has(skill)) continue;
        const prereqs = rules.filter((r) => r.target_skill === skill).map((r) => r.from_skill);
        if (prereqs.every((p) => placed.has(p))) layer.push(skill);
      }
      if (!layer.length) { for (const s of allSkills) if (!placed.has(s)) { layer.push(s); break; } }
      layer.forEach((s) => placed.add(s));
      layers.push(layer);
    }
    const pos: Record<string, { x: number; y: number }> = {};
    const W = 640, NH = 52, LG = 92, PT = 34;
    layers.forEach((layer, li) => {
      const tw = layer.length * 188 - 38;
      const sx = (W - tw) / 2;
      layer.forEach((skill, si) => {
        pos[skill] = { x: sx + si * 188 + 62, y: PT + li * (NH + LG) + NH / 2 };
      });
    });
    return pos;
  }, [rules]);

  const [positions, setPositions] = useState(initialLayout);
  const [dragging, setDragging] = useState<string | null>(null);
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
  const [editingEdge, setEditingEdge] = useState<string | null>(null);
  const [editingValue, setEditingValue] = useState("");
  const [addingFrom, setAddingFrom] = useState<string | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  useEffect(() => { setPositions(initialLayout); }, [initialLayout]);

  const NH = 52;
  const allY = Object.values(positions).map((p) => p.y);
  const H = Math.max(240, (allY.length ? Math.max(...allY) : 200) + 44);
  const canvasW = Math.max(520, Math.max(...Object.values(positions).map((p) => p.x)) + 80);

  function svgPt(e: React.MouseEvent | React.TouchEvent) {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    const r = svg.getBoundingClientRect();
    const cx = "touches" in e ? e.touches[0].clientX : e.clientX;
    const cy = "touches" in e ? e.touches[0].clientY : e.clientY;
    return { x: ((cx - r.left) / r.width) * canvasW, y: ((cy - r.top) / r.height) * H };
  }

  function startDrag(skill: string, e: React.MouseEvent) {
    e.preventDefault(); e.stopPropagation();
    const pt = svgPt(e);
    setDragging(skill);
    setDragOffset({ x: pt.x - positions[skill].x, y: pt.y - positions[skill].y });
    setAddingFrom(null); setEditingEdge(null);
  }

  function onMove(e: React.MouseEvent) {
    if (!dragging) return;
    const pt = svgPt(e);
    setPositions((prev) => ({
      ...prev,
      [dragging]: { x: Math.max(54, Math.min(canvasW - 54, pt.x - dragOffset.x)), y: Math.max(22, Math.min(H - 22, pt.y - dragOffset.y)) },
    }));
  }

  function commitEdit() {
    if (editingEdge) {
      const v = Math.max(0, Math.min(100, parseInt(editingValue) || 60));
      onUpdate(editingEdge, { min_score: v });
    }
    setEditingEdge(null);
  }

  return (
    <div className="skill-flow-editor" tabIndex={0} role="region" aria-label="能力解锁图滚动区域">
      <div className="flow-editor-head">
        <div>
          <span className="flow-editor-kicker">能力解锁图</span>
          <strong>你的学习路径</strong>
        </div>
        <div className="flow-editor-summary">
          <span><b>{rules.length}</b> 条规则</span>
          <span><b>{freeSkills.length}</b> 个开放维度</span>
        </div>
      </div>
      <div className="flow-editor-help">
        <span className="flow-help-dot" /> 拖动节点调整布局
        <span className="flow-help-dot flow-help-dot-accent" /> 点击条件修改分数
        <span className="flow-help-plus">+</span> 从节点添加解锁关系
      </div>
      <svg ref={svgRef} viewBox={`0 0 ${canvasW} ${H}`} preserveAspectRatio="xMidYMid meet"
        onMouseMove={onMove} onMouseUp={() => setDragging(null)} onMouseLeave={() => setDragging(null)}
        style={{ cursor: dragging ? "grabbing" : "default" }}>
        <defs>
          <marker id="fa" viewBox="0 0 10 6" refX="9" refY="3" markerWidth="8" markerHeight="6" orient="auto-start-reverse">
            <path d="M0,0 L10,3 L0,6 Z" fill="var(--studio-muted)" />
          </marker>
        </defs>
        {/* Edges */}
        {rules.map((rule) => {
          const from = positions[rule.from_skill], to = positions[rule.target_skill];
          if (!from || !to) return null;
          const fy = from.y + NH / 2, ty = to.y - NH / 2;
          const my = (fy + ty) / 2, mx = (from.x + to.x) / 2;
          const isEditing = editingEdge === rule.id;
          return (
            <g key={rule.id}>
              <path d={`M${from.x},${fy} C${from.x},${my} ${to.x},${my} ${to.x},${ty}`}
                fill="none" stroke="var(--studio-muted)" strokeWidth="2" markerEnd="url(#fa)" />
              {/* Hit area */}
              <path d={`M${from.x},${fy} C${from.x},${my} ${to.x},${my} ${to.x},${ty}`}
                fill="none" stroke="transparent" strokeWidth="14" style={{ cursor: "pointer" }}
                onClick={(e) => { e.stopPropagation(); setEditingEdge(rule.id); setEditingValue(String(rule.min_score)); setAddingFrom(null); }} />
              {/* Threshold label */}
              {!isEditing && (
                <g onClick={(e) => { e.stopPropagation(); setEditingEdge(rule.id); setEditingValue(String(rule.min_score)); setAddingFrom(null); }}
                  style={{ cursor: "pointer" }}>
                  <rect x={mx - 26} y={my - 14} width="52" height="28" rx="14" fill="var(--studio-surface)" stroke="var(--studio-line)" />
                  <text x={mx} y={my + 4} textAnchor="middle" fontSize="12" fill="var(--studio-green)" fontWeight="700">
                    {">"}{rule.min_score}
                  </text>
                </g>
              )}
              {/* Inline edit */}
              {isEditing && (
                <foreignObject x={mx - 30} y={my - 16} width="60" height="32">
                  <input type="number" value={editingValue} min={0} max={100}
                    onChange={(e) => setEditingValue(e.target.value)}
                    onBlur={commitEdit}
                    onKeyDown={(e) => { if (e.key === "Enter") commitEdit(); if (e.key === "Escape") setEditingEdge(null); }}
                    autoFocus
                    style={{ width: "100%", height: "100%", boxSizing: "border-box", textAlign: "center", borderRadius: 14, border: "none", fontSize: 13, fontWeight: 700, outline: "none", background: "var(--studio-surface)", color: "var(--studio-green)", padding: 0, appearance: "textfield", boxShadow: "none" }}
                  />
                </foreignObject>
              )}
              {/* Delete button — hidden while editing this edge */}
              {!isEditing && (
                <g onClick={(e) => { e.stopPropagation(); onRemove(rule.id); }} style={{ cursor: "pointer" }}>
                  <circle cx={mx + 40} cy={my} r="10" fill="var(--studio-surface)" stroke="var(--studio-danger)" />
                  <text x={mx + 40} y={my + 4} textAnchor="middle" fontSize="12" fill="var(--studio-danger)">×</text>
                </g>
              )}
            </g>
          );
        })}
        {/* Nodes */}
        {allSkills.map((skill) => {
          const p = positions[skill];
          if (!p) return null;
          const free = freeSkills.includes(skill);
          return (
            <g key={skill} onMouseDown={(e) => startDrag(skill, e)} style={{ cursor: dragging === skill ? "grabbing" : "grab" }}>
              <rect x={p.x - 62} y={p.y - NH / 2} width="124" height={NH} rx="12"
                fill={free ? "var(--studio-soft-green)" : "var(--studio-warning-soft)"} stroke={free ? "var(--studio-green)" : "var(--studio-warning)"} strokeWidth="1.5" />
              <text x={p.x} y={p.y + 5} textAnchor="middle" fontSize="14" fill="var(--studio-ink)" fontWeight="700"
                style={{ pointerEvents: "none" }}>{labels[skill]}</text>
              {/* + button to add rule from this node */}
              <g onClick={(e) => { e.stopPropagation(); setAddingFrom(addingFrom === skill ? null : skill); setEditingEdge(null); }}>
                <circle cx={p.x + 52} cy={p.y + 17} r="11" fill="var(--studio-surface)" stroke="var(--studio-line)" strokeWidth="1.5" />
                <text x={p.x + 52} y={p.y + 21} textAnchor="middle" fontSize="16" fill="var(--studio-green)" fontWeight="700">+</text>
              </g>
            </g>
          );
        })}
        {/* Add-rule dropdown */}
        {addingFrom && (() => {
          const p = positions[addingFrom];
          if (!p) return null;
          const targets = allSkills.filter((s) => s !== addingFrom && !rules.some((r) => r.from_skill === addingFrom && r.target_skill === s));
          const bh = targets.length * 26 + 6;
          const bx = p.x + 54 + 90 > canvasW ? p.x - 144 : p.x + 54, by = p.y - NH / 2;
          return (
            <g>
              <rect x={bx} y={by} width="90" height={bh} rx="6" fill="var(--studio-surface)" stroke="var(--studio-line)" />
              {targets.map((t, i) => (
                <g key={t} onClick={(e) => { e.stopPropagation(); onAdd(addingFrom as SkillName, t); setAddingFrom(null); }}>
                  <rect x={bx + 3} y={by + 3 + i * 26} width="84" height="24" rx="4" fill="transparent" />
                  <text x={bx + 10} y={by + 18 + i * 26} fontSize="11" fill="var(--studio-ink)">{labels[t]}</text>
                </g>
              ))}
              {targets.length === 0 && (
                <text x={bx + 10} y={by + 18} fontSize="10" fill="var(--studio-muted)">已全部连接</text>
              )}
            </g>
          );
        })()}
      </svg>
      <div className="flow-editor-legend">
        <span className="flow-legend-free" /> 始终开放
        <span className="flow-legend-gated" /> 需要解锁
        <span style={{ marginLeft: "auto", fontSize: 11, color: "var(--studio-muted)" }}>拖动节点 · 点箭头编辑分数</span>
      </div>
    </div>
  );
}

function SettingsPageHeading({ setView }: { setView: (view: View) => void }) {
  return (
    <>
      <BackButton onClick={() => setView({ name: "dashboard" })} />
      <div className="mb-6">
        <UiLabel className="mb-1 block text-ui-accent">系统配置</UiLabel>
        <h1 className="text-3xl font-black uppercase tracking-tight">设置</h1>
      </div>
    </>
  );
}

function AppearanceSettings({ theme, onChange }: { theme: InterfaceTheme; onChange: (theme: InterfaceTheme) => void }) {
  return (
    <UiCard className="studio-appearance-card p-6">
      <div className="mb-4">
        <h2 className="text-xl font-black tracking-tight">外观</h2>
        <p className="text-sm font-bold text-ui-black/70">选择界面主题。更改会立即生效，并保存在当前浏览器。</p>
      </div>
      <fieldset className="studio-theme-options">
        <legend className="sr-only">选择界面主题</legend>
        <label className={`studio-theme-option${theme === "classic" ? " is-selected" : ""}`}>
          <input
            type="radio"
            name="interface-theme"
            value="classic"
            checked={theme === "classic"}
            onChange={() => onChange("classic")}
          />
          <span className="studio-theme-preview studio-theme-preview--classic" aria-hidden="true">
            <span className="studio-theme-preview-heading" />
            <span className="studio-theme-preview-card"><i /><b /></span>
            <span className="studio-theme-preview-action" />
          </span>
          <span className="studio-theme-option-copy">
            <strong>字母工作台</strong>
            <small>白底、墨黑与字母构图</small>
          </span>
        </label>
        <label className={`studio-theme-option${theme === "neumorphic" ? " is-selected" : ""}`}>
          <input
            type="radio"
            name="interface-theme"
            value="neumorphic"
            checked={theme === "neumorphic"}
            onChange={() => onChange("neumorphic")}
          />
          <span className="studio-theme-preview studio-theme-preview--neumorphic" aria-hidden="true">
            <span className="studio-theme-preview-heading" />
            <span className="studio-theme-preview-card"><i /><b /></span>
            <span className="studio-theme-preview-action" />
          </span>
          <span className="studio-theme-option-copy">
            <strong>新拟物风</strong>
            <small>暖米白、灰褐与砖橘</small>
          </span>
        </label>
      </fieldset>
    </UiCard>
  );
}

export function SettingsPage({ setView, flash }: { setView: (view: View) => void; flash: (message: string) => void }) {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [settingsError, setSettingsError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [agentKeys, setAgentKeys] = useState("");
  const [ttsApiKey, setTtsApiKey] = useState("");
  const [ttsPreviewText, setTtsPreviewText] = useState("Have a wonderful day!");
  const [ttsPreviewUrl, setTtsPreviewUrl] = useState("");
  const [ttsPreviewError, setTtsPreviewError] = useState("");
  const [ttsPreviewNotice, setTtsPreviewNotice] = useState("");
  const [ttsPreviewing, setTtsPreviewing] = useState(false);
  const ttsPreviewAudioRef = useRef<HTMLAudioElement>(null);
  const [saving, setSaving] = useState(false);
  const [interfaceTheme, setInterfaceTheme] = useState<InterfaceTheme>(() => getInterfaceTheme());

  function changeInterfaceTheme(theme: InterfaceTheme) {
    setInterfaceTheme(theme);
    saveInterfaceTheme(theme);
  }

  useEffect(() => {
    let active = true;
    setSettingsError("");
    request<AppSettings>("/settings")
      .then((data) => { if (active) setSettings(data); })
      .catch((error) => { if (active) setSettingsError(error instanceof Error ? error.message : "设置加载失败"); });
    return () => { active = false; };
  }, [reloadKey]);

  useEffect(() => () => {
    if (ttsPreviewUrl) URL.revokeObjectURL(ttsPreviewUrl);
  }, [ttsPreviewUrl]);

  useEffect(() => {
    const audio = ttsPreviewAudioRef.current;
    if (!ttsPreviewUrl || !audio) return;
    let active = true;
    void audio.play().then(() => {
      if (active) setTtsPreviewNotice("");
    }).catch(() => {
      if (active) setTtsPreviewNotice("浏览器未允许自动播放，请点击下方播放器的播放按钮。");
    });
    return () => { active = false; };
  }, [ttsPreviewUrl]);

  function updateAgent<K extends keyof AppSettings["agent"]>(key: K, value: AppSettings["agent"][K]) {
    setSettings((prev) => (prev ? { ...prev, agent: { ...prev.agent, [key]: value } } : prev));
  }

  function toggleMixedSkill(skill: SkillName) {
    setSettings((prev) => {
      if (!prev) return prev;
      const current = prev.practice.mixed_skills;
      const next = current.includes(skill) ? current.filter((item) => item !== skill) : [...current, skill];
      if (!next.length) return prev;
      return { ...prev, practice: { ...prev.practice, mixed_skills: next } };
    });
  }

  function updatePracticeScope(scope: AppSettings["practice"]["item_scope"]) {
    setSettings((prev) => (prev ? { ...prev, practice: { ...prev.practice, item_scope: scope } } : prev));
  }

  function updatePractice<K extends keyof AppSettings["practice"]>(key: K, value: AppSettings["practice"][K]) {
    setSettings((prev) => (prev ? { ...prev, practice: { ...prev.practice, [key]: value } } : prev));
  }

  function updateUnlockRule(id: string, patch: Partial<AppSettings["practice"]["unlock_rules"][number]>) {
    setSettings((prev) => {
      if (!prev) return prev;
      const skills = Object.keys(skillLabels) as SkillName[];
      return {
        ...prev,
        practice: {
          ...prev.practice,
          unlock_rules: prev.practice.unlock_rules.map((rule) => {
            if (rule.id !== id) return rule;
            const next = { ...rule, ...patch };
            if (next.from_skill === next.target_skill) {
              next.target_skill = skills.find((skill) => skill !== next.from_skill) ?? "spelling";
            }
            return next;
          }),
        },
      };
    });
  }

  function addUnlockRule() {
    setSettings((prev) => {
      if (!prev) return prev;
      const id = `rule-${Date.now()}`;
      return {
        ...prev,
        practice: {
          ...prev.practice,
          unlock_rules: [
            ...prev.practice.unlock_rules,
            { id, from_skill: "reading", target_skill: "spelling", min_score: 60 },
          ],
        },
      };
    });
  }

  function removeUnlockRule(id: string) {
    setSettings((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        practice: {
          ...prev.practice,
          unlock_rules: prev.practice.unlock_rules.filter((rule) => rule.id !== id),
        },
      };
    });
  }

  function moveUnlockRule(fromId: string, toId: string) {
    if (fromId === toId) return;
    setSettings((prev) => {
      if (!prev) return prev;
      const rules = [...prev.practice.unlock_rules];
      const fromIndex = rules.findIndex((rule) => rule.id === fromId);
      const toIndex = rules.findIndex((rule) => rule.id === toId);
      if (fromIndex < 0 || toIndex < 0) return prev;
      const [moved] = rules.splice(fromIndex, 1);
      rules.splice(toIndex, 0, moved);
      return { ...prev, practice: { ...prev.practice, unlock_rules: rules } };
    });
  }

  async function save() {
    if (!settings) return;
    setSaving(true);
    try {
      const updated = await request<AppSettings>("/settings", {
        method: "PUT",
        body: JSON.stringify({
          agent: {
            enabled: settings.agent.enabled,
            api_url: settings.agent.api_url,
            model: settings.agent.model,
            api_key: null,
            api_keys: agentKeys.trim() ? agentKeys.split(/[\n,]/).map((key) => key.trim()).filter(Boolean) : null,
          },
          tts: {
            provider: settings.tts.provider,
            enabled: settings.tts.enabled,
            base_url: settings.tts.base_url,
            model: settings.tts.model,
            voice: settings.tts.voice,
            api_key: ttsApiKey.trim() || null,
          },
          practice: {
            mixed_skills: settings.practice.mixed_skills,
            item_scope: settings.practice.item_scope,
            progressive_enabled: settings.practice.progressive_enabled,
            cross_skill_scoring_enabled: settings.practice.cross_skill_scoring_enabled,
            unlock_rules: settings.practice.unlock_rules
          }
        })
      });
      setSettings(updated);
      setAgentKeys("");
      setTtsApiKey("");
      flash("设置已保存");
    } finally {
      setSaving(false);
    }
  }

  const practiceSettingsRef = useRef<string | null>(null);
  useEffect(() => {
    if (!settings) return;
    const nextSignature = JSON.stringify(settings.practice);
    if (practiceSettingsRef.current === null) {
      practiceSettingsRef.current = nextSignature;
      return;
    }
    if (practiceSettingsRef.current === nextSignature) return;
    practiceSettingsRef.current = nextSignature;
    const timer = window.setTimeout(() => {
      request("/settings", {
        method: "PUT",
        body: JSON.stringify({
          agent: {
            enabled: settings.agent.enabled,
            api_url: settings.agent.api_url,
            model: settings.agent.model,
            api_key: null,
            api_keys: null,
          },
          tts: {
            provider: settings.tts.provider,
            enabled: settings.tts.enabled,
            base_url: settings.tts.base_url,
            model: settings.tts.model,
            voice: settings.tts.voice,
            api_key: null,
          },
          practice: settings.practice,
        }),
      }).catch(() => flash("设置未保存，请重试"));
    }, 500);
    return () => window.clearTimeout(timer);
  }, [settings, flash]);

  async function previewGeminiTts() {
    const text = ttsPreviewText.trim();
    if (!text) {
      setTtsPreviewError("请输入试听文本");
      return;
    }
    setTtsPreviewing(true);
    setTtsPreviewError("");
    setTtsPreviewNotice("");
    try {
      const audio = await requestBlob("/settings/tts/preview", {
        method: "POST",
        body: JSON.stringify({ text }),
        timeoutMs: 65_000,
      });
      setTtsPreviewUrl(URL.createObjectURL(audio));
    } catch (error) {
      setTtsPreviewError(error instanceof Error ? error.message : "试听生成失败");
    } finally {
      setTtsPreviewing(false);
    }
  }


  if (!settings) {
    return (
      <section className="studio-settings-page mx-auto max-w-5xl px-4 py-8">
        <SettingsPageHeading setView={setView} />
        <AppearanceSettings theme={interfaceTheme} onChange={changeInterfaceTheme} />
        <SyncSettingsCard />
        <DesktopSettings />
        {settingsError ? <div className="studio-items-message" role="alert">{settingsError}<button type="button" onClick={() => setReloadKey((key) => key + 1)}>重试</button></div> : <div className="empty" role="status">设置加载中...</div>}
      </section>
    );
  }

  return (
    <section className="studio-settings-page mx-auto max-w-5xl px-4 py-8">
      <SettingsPageHeading setView={setView} />
      <div className="mb-6">
        <AppearanceSettings theme={interfaceTheme} onChange={changeInterfaceTheme} />
      </div>

      <div className="grid grid-cols-1 gap-6">
        <DesktopSettings />
        <SyncSettingsCard />
        {/* Agent */}
        <UiCard className="p-6">
          <div className="studio-settings-card-head mb-4 flex items-start justify-between gap-4">
            <div>
              <h2 className="text-xl font-black uppercase tracking-tight">学习助手大模型</h2>
              <p className="text-sm font-bold text-ui-black/70">Sensenova 用于从对话中提取学习项和释义。</p>
            </div>
            <label className="studio-settings-toggle flex cursor-pointer items-center gap-2 border border-ui-black bg-white px-3 py-2 shadow-soft-sm">
              <input type="checkbox" checked={settings.agent.enabled} onChange={(event) => updateAgent("enabled", event.target.checked)} className="h-5 w-5 accent-ui-accent" />
              <span className="text-sm font-black">{settings.agent.enabled ? "已启用" : "已关闭"}</span>
            </label>
          </div>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <Field label="请求地址" value={settings.agent.api_url} onChange={(value) => updateAgent("api_url", value)} wide />
            <label className="block">
              <span className="mb-1 block font-black text-xs uppercase tracking-widest text-ui-black/70">模型 ID</span>
              <UiSelect value={settings.agent.model} onChange={(event) => updateAgent("model", event.target.value)}>
                {!settings.agent.model_options.includes(settings.agent.model) && (
                  <option value={settings.agent.model}>{settings.agent.model}（当前配置）</option>
                )}
                {settings.agent.model_options.map((model) => (
                  <option key={model} value={model}>{model}</option>
                ))}
              </UiSelect>
            </label>
            <label className="md:col-span-2">
              <span className="mb-1 block text-xs font-black uppercase tracking-widest text-ui-black/70">API Keys（每行一个，并行轮询）</span>
              <UiTextarea
                value={agentKeys}
                placeholder={settings.agent.api_keys.length ? `已配置 ${settings.agent.api_keys.length} 个 Key，输入后替换，留空不修改` : "未配置，输入后保存；每行一个 Key"}
                onChange={(event) => setAgentKeys(event.target.value)}
              />
              {settings.agent.api_keys.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2 text-xs font-black text-ui-black/70">
                  {settings.agent.api_keys.map((key, index) => (
                    <span key={`${key.preview}-${index}`} className="border border-ui-black bg-white px-2 py-1">Key {index + 1} {key.preview}</span>
                  ))}
                </div>
              )}
            </label>
          </div>
        </UiCard>

        {/* Vocabulary audio */}
        <UiCard className="p-6">
          <div className="studio-settings-card-head mb-4 flex items-start justify-between gap-4">
            <div>
              <h2 className="text-xl font-black uppercase tracking-tight">单词发音语音 (TTS)</h2>
              <p className="text-sm font-bold text-ui-black/70">支持 ElevenLabs 与 Gemini TTS 生成试听与补全发音；练习中的 pronunciation-audio 真人录音保持原样。</p>
            </div>
            <label className="studio-settings-toggle flex cursor-pointer items-center gap-2 border border-ui-black bg-white px-3 py-2 shadow-soft-sm">
              <input
                type="checkbox"
                checked={settings.tts.enabled}
                onChange={(event) => setSettings((prev) => prev ? { ...prev, tts: { ...prev.tts, enabled: event.target.checked } } : prev)}
                className="h-5 w-5 accent-ui-accent"
              />
              <span className="text-sm font-black">{settings.tts.enabled ? "已启用" : "已关闭"}</span>
            </label>
          </div>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <label className="block md:col-span-2">
              <span className="mb-1 block text-xs font-black uppercase tracking-widest text-ui-black/70">TTS 服务商</span>
              <UiSelect
                value={settings.tts.provider}
                onChange={(event) => {
                  const newProvider = event.target.value as "elevenlabs" | "gemini" | "mimo";
                  setSettings((prev) => {
                    if (!prev) return prev;
                    if (newProvider === "elevenlabs") {
                      return {
                        ...prev,
                        tts: {
                          ...prev.tts,
                          provider: "elevenlabs",
                          model: ELEVENLABS_TTS_MODELS[0],
                          voice: ELEVENLABS_TTS_VOICES[0].id,
                          base_url: "https://api.elevenlabs.io/v1",
                        },
                      };
                    } else if (newProvider === "gemini") {
                      return {
                        ...prev,
                        tts: {
                          ...prev.tts,
                          provider: "gemini",
                          model: GEMINI_TTS_MODELS[0],
                          voice: GEMINI_TTS_VOICES[0],
                          base_url: "https://generativelanguage.googleapis.com/v1beta",
                        },
                      };
                    }
                    return { ...prev, tts: { ...prev.tts, provider: newProvider } };
                  });
                }}
              >
                <option value="elevenlabs">ElevenLabs (推荐 · 逼真人声与自然语调)</option>
                <option value="gemini">Google Gemini TTS (Gemini 3.8 Flash)</option>
              </UiSelect>
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-black uppercase tracking-widest text-ui-black/70">模型</span>
              {settings.tts.provider === "elevenlabs" ? (
                <UiSelect
                  value={settings.tts.model}
                  onChange={(event) => setSettings((prev) => prev ? { ...prev, tts: { ...prev.tts, model: event.target.value } } : prev)}
                >
                  {!ELEVENLABS_TTS_MODELS.includes(settings.tts.model) && <option value={settings.tts.model}>{settings.tts.model}（当前配置）</option>}
                  {ELEVENLABS_TTS_MODELS.map((model) => <option key={model} value={model}>{model}</option>)}
                </UiSelect>
              ) : (
                <UiSelect
                  value={settings.tts.model}
                  onChange={(event) => setSettings((prev) => prev ? { ...prev, tts: { ...prev.tts, model: event.target.value } } : prev)}
                >
                  {!GEMINI_TTS_MODELS.includes(settings.tts.model) && <option value={settings.tts.model}>{settings.tts.model}（当前配置）</option>}
                  {GEMINI_TTS_MODELS.map((model) => <option key={model} value={model}>{model}</option>)}
                </UiSelect>
              )}
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-black uppercase tracking-widest text-ui-black/70">声音</span>
              {settings.tts.provider === "elevenlabs" ? (
                <UiSelect
                  value={settings.tts.voice}
                  onChange={(event) => setSettings((prev) => prev ? { ...prev, tts: { ...prev.tts, voice: event.target.value } } : prev)}
                >
                  {!ELEVENLABS_TTS_VOICES.some((v) => v.id === settings.tts.voice) && (
                    <option value={settings.tts.voice}>{settings.tts.voice}（当前 Voice ID）</option>
                  )}
                  {ELEVENLABS_TTS_VOICES.map((voice) => (
                    <option key={voice.id} value={voice.id}>{voice.label}</option>
                  ))}
                </UiSelect>
              ) : (
                <UiSelect
                  value={settings.tts.voice}
                  onChange={(event) => setSettings((prev) => prev ? { ...prev, tts: { ...prev.tts, voice: event.target.value } } : prev)}
                >
                  {!GEMINI_TTS_VOICES.includes(settings.tts.voice) && <option value={settings.tts.voice}>{settings.tts.voice}（当前配置）</option>}
                  {GEMINI_TTS_VOICES.map((voice) => <option key={voice} value={voice}>{voice}</option>)}
                </UiSelect>
              )}
            </label>
            <div className="block md:col-span-2">
              <label className="block">
                <span className="mb-1 block text-xs font-black uppercase tracking-widest text-ui-black/70">
                  {settings.tts.provider === "elevenlabs" ? "ElevenLabs API Key" : "Gemini API Key"}
                </span>
                <UiInput
                  type="password"
                  autoComplete="new-password"
                  value={ttsApiKey}
                  placeholder={settings.tts.api_key.configured ? `已配置 ${settings.tts.api_key.preview}；输入新 Key 可替换` : "尚未配置；创建后粘贴到这里"}
                  onChange={(event) => setTtsApiKey(event.target.value)}
                />
              </label>
              {settings.tts.provider === "elevenlabs" ? (
                <a className="mt-2 inline-block text-sm font-bold text-ui-accent underline" href="https://elevenlabs.io/app/settings/api-keys" target="_blank" rel="noreferrer">
                  在 ElevenLabs 管理 API Key (Profile → API Keys)
                </a>
              ) : (
                <a className="mt-2 inline-block text-sm font-bold text-ui-accent underline" href="https://aistudio.google.com/app/apikey" target="_blank" rel="noreferrer">
                  在 Google AI Studio 管理 API Key
                </a>
              )}
            </div>
            <label className="block md:col-span-2">
              <span className="mb-1 block text-xs font-black uppercase tracking-widest text-ui-black/70">试听文本</span>
              <UiInput value={ttsPreviewText} maxLength={1024} onChange={(event) => setTtsPreviewText(event.target.value)} />
            </label>
            <div className="flex flex-wrap items-center gap-3 md:col-span-2">
              <UiButton type="button" variant="secondary" onClick={previewGeminiTts} disabled={ttsPreviewing || !settings.tts.enabled || !settings.tts.api_key.configured}>
                {ttsPreviewing ? "正在生成…" : "生成试听"}
              </UiButton>
              {!settings.tts.api_key.configured && <span className="text-sm font-bold text-ui-black/60">保存 API Key 后即可试听。</span>}
              {ttsPreviewError && <span role="alert" className="text-sm font-bold text-red-700">{ttsPreviewError}</span>}
              {ttsPreviewNotice && <span role="status" className="text-sm font-bold text-ui-black/60">{ttsPreviewNotice}</span>}
              {ttsPreviewUrl && <audio ref={ttsPreviewAudioRef} controls preload="auto" src={ttsPreviewUrl} aria-label="TTS 试听音频" />}
            </div>
          </div>
        </UiCard>

        {/* Available study skills */}
        <UiCard className="p-6">
          <div className="mb-4">
            <h2 className="text-xl font-black uppercase tracking-tight">每日练习形式</h2>
            <p className="text-sm font-bold text-ui-black/70">选择要学习的能力。关闭某项后，后续每日计划、混合练习和首页入口都会跳过这种练习。</p>
          </div>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
            {(Object.keys(skillLabels) as SkillName[]).map((skill) => (
              <label key={skill} className={`flex cursor-pointer items-center gap-3 border border-ui-black p-3 shadow-soft-sm ${settings.practice.mixed_skills.includes(skill) ? "bg-ui-secondary" : "bg-white"}`}>
                <input
                  type="checkbox"
                  checked={settings.practice.mixed_skills.includes(skill)}
                  onChange={() => toggleMixedSkill(skill)}
                  disabled={settings.practice.mixed_skills.length === 1 && settings.practice.mixed_skills.includes(skill)}
                  className="h-5 w-5 accent-ui-accent"
                />
                <span className="font-black">{skillLabels[skill]}</span>
              </label>
            ))}
          </div>
        </UiCard>

        <UiCard className="p-6">
          <div className="studio-settings-card-head flex items-start justify-between gap-4">
            <div>
              <h2 className="text-xl font-black uppercase tracking-tight">能力关联计分</h2>
              <p className="text-sm font-bold text-ui-black/70">
                听力会小幅影响口语分，拼写会小幅影响阅读分。关闭后保留已有分数和复习日期。
              </p>
            </div>
            <label className="studio-settings-toggle flex cursor-pointer items-center gap-2 border border-ui-black bg-white px-3 py-2 shadow-soft-sm">
              <input
                type="checkbox"
                aria-label="能力关联计分"
                checked={settings.practice.cross_skill_scoring_enabled}
                onChange={(event) => updatePractice("cross_skill_scoring_enabled", event.target.checked)}
                className="h-5 w-5 accent-ui-accent"
              />
              <span className="text-sm font-black">{settings.practice.cross_skill_scoring_enabled ? "已启用" : "已关闭"}</span>
            </label>
          </div>
        </UiCard>

        {/* Progressive / DAG */}
        <UiCard className="p-6">
          <div className="studio-settings-card-head mb-4 flex items-start justify-between gap-4">
            <div>
              <h2 className="text-xl font-black uppercase tracking-tight">循序渐进模式</h2>
              <p className="text-sm font-bold text-ui-black/70">在流程图中直接操作：拖动节点调整布局，点击箭头编辑分数，点 + 添加规则。</p>
            </div>
            <label className="studio-settings-toggle flex cursor-pointer items-center gap-2 border border-ui-black bg-white px-3 py-2 shadow-soft-sm">
              <input
                type="checkbox"
                checked={settings.practice.progressive_enabled}
                onChange={(event) => updatePractice("progressive_enabled", event.target.checked)}
                className="h-5 w-5 accent-ui-accent"
              />
              <span className="text-sm font-black">{settings.practice.progressive_enabled ? "已启用" : "已关闭"}</span>
            </label>
          </div>
          <SkillFlowEditor
            rules={settings.practice.unlock_rules}
            labels={skillLabels}
            onUpdate={(id, patch) => updateUnlockRule(id, patch)}
            onAdd={(from, to) => {
              const id = `rule-${Date.now()}`;
              setSettings((prev) => {
                if (!prev) return prev;
                return { ...prev, practice: { ...prev.practice, unlock_rules: [...prev.practice.unlock_rules, { id, from_skill: from, target_skill: to, min_score: 60 }] } };
              });
            }}
            onRemove={(id) => removeUnlockRule(id)}
          />
        </UiCard>

        {/* Scope */}
        <UiCard className="p-6">
          <div className="mb-4">
            <h2 className="text-xl font-black uppercase tracking-tight">背诵词汇范围</h2>
            <p className="text-sm font-bold text-ui-black/70">控制首页开始练习时从哪些学习项里出题。</p>
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <label className={`flex cursor-pointer gap-3 border border-ui-black p-4 shadow-soft-sm ${settings.practice.item_scope === "all" ? "bg-ui-secondary" : "bg-white"}`}>
              <input
                type="radio"
                name="practice-item-scope"
                checked={settings.practice.item_scope === "all"}
                onChange={() => updatePracticeScope("all")}
                className="h-5 w-5 accent-ui-accent"
              />
              <span>
                <strong className="block font-black">全部学习项</strong>
                <small className="text-sm font-bold text-ui-black/70">手动添加和词书词汇都会进入今日练习。</small>
              </span>
            </label>
            <label className={`flex cursor-pointer gap-3 border border-ui-black p-4 shadow-soft-sm ${settings.practice.item_scope === "cet4_6_only" ? "bg-ui-secondary" : "bg-white"}`}>
              <input
                type="radio"
                name="practice-item-scope"
                checked={settings.practice.item_scope === "cet4_6_only"}
                onChange={() => updatePracticeScope("cet4_6_only")}
                className="h-5 w-5 accent-ui-accent"
              />
              <span>
                <strong className="block font-black">只背 CET4/6 词汇</strong>
                <small className="text-sm font-bold text-ui-black/70">首页今日练习只出 CET4/6 词汇表中的学习项。</small>
              </span>
            </label>
          </div>
        </UiCard>
      </div>

      <div className="mt-6 flex flex-wrap gap-3">
        <UiButton onClick={save} disabled={saving}>
          <Check size={18} />
          保存设置
        </UiButton>
        <UiButton variant="outline" onClick={() => setView({ name: "dashboard" })}>
          <ArrowLeft size={18} />
          返回首页
        </UiButton>
      </div>
    </section>
  );
}
