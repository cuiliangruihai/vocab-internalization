import { LocalAudio } from "../components/LocalMedia";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Check } from "lucide-react";
import { UiButton, UiCard, UiInput, UiLabel, UiSelect, UiTextarea } from "../components/primitives";
import { Field } from "../components/ui";
import { request, requestBlob } from "../api/client";
import { skillLabels } from "../constants";
import { getInterfaceTheme, saveInterfaceTheme, type InterfaceTheme } from "../lib/interfaceTheme";
import { isHosted } from "../lib/hostedMode";
import type { AppSettings, SkillName, UnlockRule, View } from "../types";
import { DesktopSettings } from "../components/desktop/DesktopSettings";
import { SyncSettingsCard } from "../components/SyncSettingsCard";
import dictionaryLicense from "../../data/offline-dictionary-license.txt?raw";
import "./settings.css";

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
      <p className="flow-editor-pan-hint">在窄屏上可左右滑动查看完整解锁图。</p>
      <svg ref={svgRef} viewBox={`0 0 ${canvasW} ${H}`} preserveAspectRatio="xMidYMid meet"
        onMouseMove={onMove} onMouseUp={() => setDragging(null)} onMouseLeave={() => setDragging(null)}
        style={{ cursor: dragging ? "grabbing" : "default" }}>
        <defs>
          <marker id="fa" viewBox="0 0 10 6" refX="9" refY="3" markerWidth="8" markerHeight="6" orient="auto-start-reverse">
            <path d="M0,0 L10,3 L0,6 Z" fill="var(--ed-muted, var(--studio-muted))" />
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
                fill="none" stroke="var(--ed-muted, var(--studio-muted))" strokeWidth="1.5" markerEnd="url(#fa)" />
              {/* Hit area */}
              <path d={`M${from.x},${fy} C${from.x},${my} ${to.x},${my} ${to.x},${ty}`}
                fill="none" stroke="transparent" strokeWidth="14" style={{ cursor: "pointer" }}
                onClick={(e) => { e.stopPropagation(); setEditingEdge(rule.id); setEditingValue(String(rule.min_score)); setAddingFrom(null); }} />
              {/* Threshold label */}
              {!isEditing && (
                <g onClick={(e) => { e.stopPropagation(); setEditingEdge(rule.id); setEditingValue(String(rule.min_score)); setAddingFrom(null); }}
                  style={{ cursor: "pointer" }}>
                  <rect x={mx - 26} y={my - 13} width="52" height="26" rx="2" fill="var(--ed-paper, var(--studio-surface))" stroke="var(--ed-rule-strong, var(--studio-line))" />
                  <text x={mx} y={my + 4} textAnchor="middle" fontSize="12" fill="var(--ed-ink, var(--studio-green))" fontWeight="600">
                    {">"}{rule.min_score}
                  </text>
                </g>
              )}
              {/* Inline edit */}
              {isEditing && (
                <foreignObject x={mx - 30} y={my - 15} width="60" height="30">
                  <input type="number" value={editingValue} min={0} max={100}
                    onChange={(e) => setEditingValue(e.target.value)}
                    onBlur={commitEdit}
                    onKeyDown={(e) => { if (e.key === "Enter") commitEdit(); if (e.key === "Escape") setEditingEdge(null); }}
                    autoFocus
                    style={{ width: "100%", height: "100%", boxSizing: "border-box", textAlign: "center", borderRadius: 0, border: "1px solid var(--ed-rule-strong, var(--studio-green))", fontSize: 13, fontWeight: 600, outline: "none", background: "var(--ed-paper, var(--studio-surface))", color: "var(--ed-ink, var(--studio-green))", padding: 0, appearance: "textfield", boxShadow: "none" }}
                  />
                </foreignObject>
              )}
              {/* Delete button — hidden while editing this edge */}
              {!isEditing && (
                <g onClick={(e) => { e.stopPropagation(); onRemove(rule.id); }} style={{ cursor: "pointer" }}>
                  <circle cx={mx + 40} cy={my} r="10" fill="var(--ed-paper, var(--studio-surface))" stroke="var(--ed-error-border, var(--studio-danger))" />
                  <text x={mx + 40} y={my + 4} textAnchor="middle" fontSize="12" fill="var(--ed-error-ink, var(--studio-danger))">×</text>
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
              <rect x={p.x - 62} y={p.y - NH / 2} width="124" height={NH} rx="2"
                fill={free ? "var(--ed-paper, var(--studio-soft-green))" : "var(--ed-paper-tinted, var(--studio-warning-soft))"}
                stroke={free ? "var(--ed-rule-strong, var(--studio-green))" : "var(--ed-rule, var(--studio-warning))"}
                strokeWidth="1.5" />
              <text x={p.x} y={p.y + 5} textAnchor="middle" fontSize="14" fill="var(--ed-ink, var(--studio-ink))" fontWeight="600"
                style={{ pointerEvents: "none" }}>{labels[skill]}</text>
              {/* + button to add rule from this node */}
              <g onClick={(e) => { e.stopPropagation(); setAddingFrom(addingFrom === skill ? null : skill); setEditingEdge(null); }}>
                <circle cx={p.x + 52} cy={p.y + 17} r="11" fill="var(--ed-paper, var(--studio-surface))" stroke="var(--ed-rule-strong, var(--studio-line))" strokeWidth="1.25" />
                <text x={p.x + 52} y={p.y + 21} textAnchor="middle" fontSize="15" fill="var(--ed-ink, var(--studio-green))" fontWeight="600">+</text>
              </g>
            </g>
          );
        })}
        {/* Add-rule dropdown */}
        {addingFrom && (() => {
          const p = positions[addingFrom];
          if (!p) return null;
          const targets = allSkills.filter((s) => s !== addingFrom && !rules.some((r) => r.from_skill === addingFrom && r.target_skill === s));
          const bh = Math.max(26, targets.length * 26) + 6;
          const bx = p.x + 54 + 90 > canvasW ? p.x - 144 : p.x + 54, by = p.y - NH / 2;
          return (
            <g>
              <rect x={bx} y={by} width="90" height={bh} rx="2" fill="var(--ed-paper, var(--studio-surface))" stroke="var(--ed-rule-strong, var(--studio-line))" />
              {targets.map((t, i) => (
                <g key={t} onClick={(e) => { e.stopPropagation(); onAdd(addingFrom as SkillName, t); setAddingFrom(null); }}>
                  <rect x={bx + 3} y={by + 3 + i * 26} width="84" height="24" rx="2" fill="transparent" />
                  <text x={bx + 10} y={by + 18 + i * 26} fontSize="11" fill="var(--ed-ink, var(--studio-ink))">{labels[t]}</text>
                </g>
              ))}
              {targets.length === 0 && (
                <text x={bx + 10} y={by + 18} fontSize="10" fill="var(--ed-muted, var(--studio-muted))">已全部连接</text>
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

function SettingsPageHeading() {
  return (
    <header className="studio-settings-header">
      {!isHosted && <UiLabel className="mb-1.5 block">系统配置</UiLabel>}
      <h1>{isHosted ? "练习设置" : "设置"}</h1>
      <p>{isHosted ? "管理每日练习形式、关联计分与背诵范围。" : "管理外观、同步账户、大模型、语音服务与练习策略。"}</p>
    </header>
  );
}

function AppearanceSettings({ theme, onChange }: { theme: InterfaceTheme; onChange: (theme: InterfaceTheme) => void }) {
  return (
    <UiCard className="studio-appearance-card studio-settings-card" hover={false}>
      <div className="studio-settings-card-head">
        <div>
          <h2 className="studio-settings-card-title">外观</h2>
          <p className="studio-settings-card-desc">选择界面主题。更改会立即生效，并保存在当前浏览器。</p>
        </div>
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
  const [saveError, setSaveError] = useState("");
  const [interfaceTheme, setInterfaceTheme] = useState<InterfaceTheme>(() => isHosted ? "classic" : getInterfaceTheme());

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
    setSaveError("");
    try {
      const updated = await request<AppSettings>("/settings", {
        method: "PUT",
        body: JSON.stringify(isHosted ? { practice: settings.practice } : {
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
    } catch (error) {
      setSaveError(`设置未保存：${error instanceof Error ? error.message : "请稍后重试"}`);
    } finally {
      setSaving(false);
    }
  }

  const practiceSettingsRef = useRef<string | null>(null);
  useEffect(() => {
    if (isHosted || !settings) return;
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


  return (
    <section className="studio-settings-page">
      <SettingsPageHeading />

      <div className="studio-settings-stack">
        {!isHosted && <AppearanceSettings theme={interfaceTheme} onChange={changeInterfaceTheme} />}
        {!isHosted && <><DesktopSettings /><SyncSettingsCard /></>}
        {!settings ? (
          settingsError ? <div className="studio-items-message" role="alert">{settingsError}<button type="button" onClick={() => setReloadKey((key) => key + 1)}>重试</button></div> : <div className="studio-settings-loading" role="status">设置加载中…</div>
        ) : <>
        {!isHosted && <>
        <UiCard className="studio-settings-card" hover={false}>
          <h2 className="studio-settings-card-title">离线词典</h2>
          <p className="studio-settings-card-desc">内置词书和常用词的中文释义可直接查询，无需联网或填写 AI 密钥。</p>
          <details className="studio-settings-dictionary-details">
            <summary>词典来源与许可证</summary>
            <p className="mt-3">ECDICT · MIT License</p>
            <p className="mt-1 break-all">https://github.com/skywind3000/ECDICT</p>
            <pre>{dictionaryLicense}</pre>
          </details>
        </UiCard>
        <UiCard className="studio-settings-card" hover={false}>
          <div className="studio-settings-card-head">
            <div>
              <h2 className="studio-settings-card-title">学习助手大模型</h2>
              <p className="studio-settings-card-desc">Sensenova 用于从对话中提取学习项和释义。</p>
            </div>
            <label className="studio-settings-toggle">
              <input type="checkbox" checked={settings.agent.enabled} onChange={(event) => updateAgent("enabled", event.target.checked)} />
              <span>{settings.agent.enabled ? "已启用" : "已关闭"}</span>
            </label>
          </div>
          <div className="studio-settings-form-grid">
            <div className="studio-settings-field-full">
              <Field label="请求地址" value={settings.agent.api_url} onChange={(value) => updateAgent("api_url", value)} />
            </div>
            <label className="block studio-settings-field-full">
              <span className="studio-settings-field-label">模型 ID</span>
              <UiSelect value={settings.agent.model} onChange={(event) => updateAgent("model", event.target.value)}>
                {!settings.agent.model_options.includes(settings.agent.model) && (
                  <option value={settings.agent.model}>{settings.agent.model}（当前配置）</option>
                )}
                {settings.agent.model_options.map((model) => (
                  <option key={model} value={model}>{model}</option>
                ))}
              </UiSelect>
            </label>
            <label className="block studio-settings-field-full">
              <span className="studio-settings-field-label">API Keys（每行一个，并行轮询）</span>
              <UiTextarea
                value={agentKeys}
                placeholder={settings.agent.api_keys.length ? `已配置 ${settings.agent.api_keys.length} 个 Key，输入后替换，留空不修改` : "未配置，输入后保存；每行一个 Key"}
                onChange={(event) => setAgentKeys(event.target.value)}
              />
              {settings.agent.api_keys.length > 0 && (
                <div className="studio-settings-key-tags">
                  {settings.agent.api_keys.map((key, index) => (
                    <span key={`${key.preview}-${index}`} className="studio-settings-key-tag">Key {index + 1} {key.preview}</span>
                  ))}
                </div>
              )}
            </label>
          </div>
        </UiCard>

        {/* Vocabulary audio */}
        <UiCard className="studio-settings-card" hover={false}>
          <div className="studio-settings-card-head">
            <div>
              <h2 className="studio-settings-card-title">单词发音语音 (TTS)</h2>
              <p className="studio-settings-card-desc">支持 ElevenLabs 与 Gemini TTS 生成试听与补全发音；练习中的 pronunciation-audio 真人录音保持原样。</p>
            </div>
            <label className="studio-settings-toggle">
              <input
                type="checkbox"
                checked={settings.tts.enabled}
                onChange={(event) => setSettings((prev) => prev ? { ...prev, tts: { ...prev.tts, enabled: event.target.checked } } : prev)}
              />
              <span>{settings.tts.enabled ? "已启用" : "已关闭"}</span>
            </label>
          </div>
          <div className="studio-settings-form-grid">
            <label className="block studio-settings-field-full">
              <span className="studio-settings-field-label">TTS 服务商</span>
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
              <span className="studio-settings-field-label">模型</span>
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
              <span className="studio-settings-field-label">声音</span>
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
            <div className="block studio-settings-field-full">
              <label className="block">
                <span className="studio-settings-field-label">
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
                <a className="studio-settings-link" href="https://elevenlabs.io/app/settings/api-keys" target="_blank" rel="noreferrer">
                  在 ElevenLabs 管理 API Key (Profile → API Keys)
                </a>
              ) : (
                <a className="studio-settings-link" href="https://aistudio.google.com/app/apikey" target="_blank" rel="noreferrer">
                  在 Google AI Studio 管理 API Key
                </a>
              )}
            </div>
            <label className="block studio-settings-field-full">
              <span className="studio-settings-field-label">试听文本</span>
              <UiInput value={ttsPreviewText} maxLength={1024} onChange={(event) => setTtsPreviewText(event.target.value)} />
            </label>
            <div className="studio-settings-field-full flex flex-wrap items-center gap-3">
              <UiButton type="button" variant="secondary" onClick={previewGeminiTts} disabled={ttsPreviewing || !settings.tts.enabled || !settings.tts.api_key.configured}>
                {ttsPreviewing ? "正在生成…" : "生成试听"}
              </UiButton>
              {!settings.tts.api_key.configured && <span className="studio-settings-inline-note">保存 API Key 后即可试听。</span>}
              {ttsPreviewError && <span role="alert" className="studio-settings-inline-error">{ttsPreviewError}</span>}
              {ttsPreviewNotice && <span role="status" className="studio-settings-inline-note">{ttsPreviewNotice}</span>}
              {ttsPreviewUrl && <LocalAudio ref={ttsPreviewAudioRef} controls preload="auto" src={ttsPreviewUrl} aria-label="TTS 试听音频" />}
            </div>
          </div>
        </UiCard>

        </>}
        {/* Available study skills */}
        <UiCard className="studio-settings-card" hover={false}>
          <div className="studio-settings-card-head">
            <div>
              <h2 className="studio-settings-card-title">每日练习形式</h2>
              <p className="studio-settings-card-desc">选择要学习的能力。关闭某项后，后续每日计划、混合练习和首页入口都会跳过这种练习。</p>
            </div>
          </div>
          <div className="studio-settings-check-grid">
            {(Object.keys(skillLabels) as SkillName[]).map((skill) => {
              const checked = settings.practice.mixed_skills.includes(skill);
              return (
                <label key={skill} className={`studio-settings-option-tile${checked ? " is-active" : ""}`}>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleMixedSkill(skill)}
                    disabled={settings.practice.mixed_skills.length === 1 && checked}
                  />
                  <strong>{skillLabels[skill]}</strong>
                </label>
              );
            })}
          </div>
        </UiCard>

        <UiCard className="studio-settings-card" hover={false}>
          <div className="studio-settings-card-head studio-settings-card-head--flat">
            <div>
              <h2 className="studio-settings-card-title">能力关联计分</h2>
              <p className="studio-settings-card-desc">
                听力会小幅影响口语分，拼写会小幅影响阅读分。关闭后保留已有分数和复习日期。
              </p>
            </div>
            <label className="studio-settings-toggle">
              <input
                type="checkbox"
                aria-label="能力关联计分"
                checked={settings.practice.cross_skill_scoring_enabled}
                onChange={(event) => updatePractice("cross_skill_scoring_enabled", event.target.checked)}
              />
              <span>{settings.practice.cross_skill_scoring_enabled ? "已启用" : "已关闭"}</span>
            </label>
          </div>
        </UiCard>

        {/* Progressive / DAG */}
        <UiCard className="studio-settings-card" hover={false}>
          <div className="studio-settings-card-head">
            <div>
              <h2 className="studio-settings-card-title">循序渐进模式</h2>
              <p className="studio-settings-card-desc">在流程图中直接操作：拖动节点调整布局，点击箭头编辑分数，点 + 添加规则。</p>
            </div>
            <label className="studio-settings-toggle">
              <input
                type="checkbox"
                checked={settings.practice.progressive_enabled}
                onChange={(event) => updatePractice("progressive_enabled", event.target.checked)}
              />
              <span>{settings.practice.progressive_enabled ? "已启用" : "已关闭"}</span>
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
        <UiCard className="studio-settings-card" hover={false}>
          <div className="studio-settings-card-head">
            <div>
              <h2 className="studio-settings-card-title">背诵词汇范围</h2>
              <p className="studio-settings-card-desc">控制首页开始练习时从哪些学习项里出题。</p>
            </div>
          </div>
          <div className="studio-settings-scope-grid">
            <label className={`studio-settings-option-tile${settings.practice.item_scope === "all" ? " is-active" : ""}`}>
              <input
                type="radio"
                name="practice-item-scope"
                checked={settings.practice.item_scope === "all"}
                onChange={() => updatePracticeScope("all")}
              />
              <span>
                <strong>全部学习项</strong>
                <small>手动添加和词书词汇都会进入今日练习。</small>
              </span>
            </label>
            <label className={`studio-settings-option-tile${settings.practice.item_scope === "cet4_6_only" ? " is-active" : ""}`}>
              <input
                type="radio"
                name="practice-item-scope"
                checked={settings.practice.item_scope === "cet4_6_only"}
                onChange={() => updatePracticeScope("cet4_6_only")}
              />
              <span>
                <strong>只背 CET4/6 词汇</strong>
                <small>首页今日练习只出 CET4/6 词汇表中的学习项。</small>
              </span>
            </label>
          </div>
        </UiCard>
        </>}
      </div>

      {settings && <div className="studio-settings-footer">
        {saveError && <p role="alert" className="studio-settings-error">{saveError}</p>}
        <UiButton onClick={save} disabled={saving}>
          <Check size={17} aria-hidden="true" />
          保存设置
        </UiButton>
        <UiButton variant="outline" onClick={() => setView({ name: "dashboard" })}>
          <ArrowLeft size={17} aria-hidden="true" />
          返回首页
        </UiButton>
      </div>}
    </section>
  );
}
