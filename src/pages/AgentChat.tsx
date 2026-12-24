import { useEffect, useRef, useState } from "react";
import { Bot, LoaderCircle, Send } from "lucide-react";
import { UiButton, UiCard, UiInput, UiLabel } from "../components/primitives";
import { WordCardModal } from "../components/WordCardModal";
import { request } from "../api/client";
import type { AgentChatResponse, Item, View } from "../types";
import "./agent-chat.css";



export function AgentChat({ setView }: { setView: (view: View) => void }) {
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [wordCardItem, setWordCardItem] = useState<Item | null>(null);
  const [messages, setMessages] = useState<Array<{ role: "user" | "agent"; text: string; items?: Item[]; provider?: string }>>([
    {
      role: "agent",
      text: "告诉我你想学习哪些单词或短语。例如：学习 apple，banana。"
    }
  ]);
  const transcriptRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = transcriptRef.current;
    if (container) container.scrollTop = container.scrollHeight;
  }, [messages, loading]);

  async function openWordCard(item: Item) {
    try {
      setWordCardItem(item.id ? await request<Item>(`/items/${item.id}`) : item);
    } catch {
      setWordCardItem(item);
    }
  }

  async function send() {
    const message = input.trim();
    if (!message || loading) return;
    setInput("");
    setMessages((prev) => [...prev, { role: "user", text: message }]);
    setLoading(true);
    try {
      const response = await request<AgentChatResponse>("/agent/chat", {
        method: "POST",
        timeoutMs: 60_000,
        body: JSON.stringify({ message })
      });
      setMessages((prev) => [
        ...prev,
        {
          role: "agent",
          text: response.reply,
          provider: response.provider,
          items: [...response.created_items, ...response.existing_items]
        }
      ]);
    } catch (error) {
      setMessages((prev) => [
        ...prev,
        { role: "agent", text: error instanceof Error ? error.message : "学习助手暂时不可用" }
      ]);
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="studio-agent-page">
      <header className="studio-agent-header">
        <div className="studio-agent-header-main">
          <div className="studio-agent-mark" aria-hidden="true">
            <Bot size={22} strokeWidth={1.8} />
          </div>
          <div>
            <UiLabel className="mb-1 block">STUDY ASSISTANT</UiLabel>
            <h1>学习助手</h1>
            <p>随时帮你整理想学的单词或短语，点击结果卡片可直接打开单词卡。</p>
          </div>
        </div>
      </header>

      <UiCard className="studio-agent-workbench p-0" hover={false}>
        <div ref={transcriptRef} className="studio-agent-transcript" aria-label="对话记录">
          {messages.map((message, index) => (
            <div key={`${message.role}-${index}`} className={`studio-agent-turn studio-agent-turn--${message.role}`}>
              <span className="studio-agent-turn-role">{message.role === "user" ? "你" : "学习助手"}</span>
              <p className="studio-agent-turn-text">{message.text}</p>
              {message.items?.length ? (
                <div className="studio-agent-items">
                  {message.items.map((item) => (
                    <button key={item.id} type="button" onClick={() => void openWordCard(item)} className="studio-agent-item-card">
                      <strong lang="en">{item.text}</strong>
                      <span>{item.meaning_zh}</span>
                    </button>
                  ))}
                </div>
              ) : null}
              {message.provider && <small className="studio-agent-provider">{agentProviderLabel(message.provider)}</small>}
            </div>
          ))}
          {loading && (
            <div className="studio-agent-turn studio-agent-turn--agent" role="status" aria-live="polite">
              <span className="studio-agent-turn-role">学习助手</span>
              <p className="studio-agent-loading"><LoaderCircle size={15} className="studio-agent-spinner" aria-hidden="true" />正在整理学习项…</p>
            </div>
          )}
        </div>
        <form className="studio-agent-compose" onSubmit={(event) => { event.preventDefault(); void send(); }}>
          <UiInput
            aria-label="给学习助手发送消息"
            className="studio-agent-input"
            value={input}
            placeholder="例如：学习 apple，banana"
            onChange={(event) => setInput(event.target.value)}
          />
          <UiButton type="submit" className="studio-agent-submit" disabled={!input.trim() || loading}>
            <Send size={16} aria-hidden="true" />
            发送
          </UiButton>
        </form>
      </UiCard>
      {wordCardItem && <WordCardModal
        item={wordCardItem}
        setView={setView}
        onClose={() => setWordCardItem(null)}
        onItemChange={setWordCardItem}
        onOpenDetails={wordCardItem.id ? () => setView({ name: "detail", id: wordCardItem.id }) : undefined}
        onPlayVideoContext={(videoContext) => setView({ name: "videos", clipId: videoContext.video_id, startAt: videoContext.start_seconds })}
        closeLabel="关闭单词卡"
      />}
    </section>
  );
}

export function agentProviderLabel(provider: string) {
  return {
    sensenova: "Sensenova 大模型解析",
    dictionary_parser: "词典文本解析",
    local_fallback: "本地规则兜底解析",
    local: "本地规则解析",
    disabled: "模型解析已关闭",
    not_configured: "模型未配置"
  }[provider] ?? provider;
}

export function lookupSourceLabel(source: string) {
  return {
    local: "本地学习项",
    sensenova: "Sensenova 查词",
    local_fallback: "本地兜底",
    disabled: "模型已关闭",
    not_configured: "模型未配置"
  }[source] ?? source;
}




/* ─── Skill Flow Editor (DAG) ─── */
