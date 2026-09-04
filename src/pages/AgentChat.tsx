import { useState } from "react";
import { Bot, Send } from "lucide-react";
import { NeoButton, NeoCard, NeoInput, NeoLabel } from "../components/neo";
import { BackButton } from "../components/ui";
import { WordCardModal } from "../components/WordCardModal";
import { request } from "../api/client";
import type { AgentChatResponse, Item, View } from "../types";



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
    <section className="mx-auto max-w-3xl px-4 py-8">
      <BackButton onClick={() => setView({ name: "dashboard" })} />
      <NeoCard className="p-6">
        <div className="mb-6 flex items-center gap-4 border-b-4 border-neo-black pb-4">
          <div className="flex h-12 w-12 items-center justify-center border-4 border-neo-black bg-neo-secondary shadow-neo-sm">
            <Bot size={24} />
          </div>
          <div>
            <NeoLabel className="mb-1 block text-neo-accent">内置 AI Agent v1</NeoLabel>
            <h1 className="text-2xl font-black uppercase tracking-tight">学习助手</h1>
          </div>
        </div>
        <div className="mb-4 flex h-[360px] flex-col gap-3 overflow-auto border-4 border-neo-black bg-neo-cream p-4">
          {messages.map((message, index) => (
            <div key={`${message.role}-${index}`} className={`max-w-[80%] border-4 border-neo-black p-3 shadow-neo-sm ${message.role === "user" ? "self-end bg-neo-accent text-white" : "self-start bg-white"}`}>
              <p className="font-bold">{message.text}</p>
              {message.items?.length ? (
                <div className="mt-2 flex flex-col gap-2">
                  {message.items.map((item) => (
                    <button key={item.id} type="button" onClick={() => void openWordCard(item)} className="border-4 border-neo-black bg-neo-cream p-2 text-left shadow-neo-sm transition-transform active:translate-x-1 active:translate-y-1 active:shadow-none">
                      <strong className="block">{item.text}</strong>
                      <span className="text-sm text-neo-black/70">{item.meaning_zh}</span>
                    </button>
                  ))}
                </div>
              ) : null}
              {message.provider && <small className="mt-1 block text-xs font-black opacity-70">{agentProviderLabel(message.provider)}</small>}
            </div>
          ))}
        </div>
        <div className="flex gap-2">
          <NeoInput
            value={input}
            placeholder="例如：学习 apple，banana"
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") send();
            }}
          />
          <NeoButton onClick={send} disabled={!input.trim() || loading}>
            <Send size={18} />
            发送
          </NeoButton>
        </div>
      </NeoCard>
      {wordCardItem && <WordCardModal
        item={wordCardItem}
        onClose={() => setWordCardItem(null)}
        onItemChange={setWordCardItem}
        onOpenDetails={wordCardItem.id ? () => setView({ name: "detail", id: wordCardItem.id }) : undefined}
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
