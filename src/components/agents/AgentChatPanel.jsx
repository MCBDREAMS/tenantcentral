import React, { useState, useEffect, useRef, useCallback } from "react";
import { base44 } from "@/api/base44Client";
import { Bot, Plus, Send, Loader2, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import PageHeader from "@/components/shared/PageHeader";
import MessageBubble from "@/components/agents/MessageBubble";

export default function AgentChatPanel({
  agentName, title, subtitle, icon: Icon = Bot, suggestions = [],
  emptyTitle, emptyText, placeholder, conversationName, selectedTenant,
}) {
  const [conversation, setConversation] = useState(null);
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const endRef = useRef(null);

  const tenantHint = selectedTenant
    ? `tenant "${selectedTenant.name}", tenant_record_id=${selectedTenant.id}, azure_tenant_id=${selectedTenant.tenant_id || "not configured"}`
    : "no tenant selected - ask the user to choose a tenant in the sidebar first";

  const startConversation = useCallback(async () => {
    try {
      const convos = await base44.agents.listConversations({ agent_name: agentName });
      convos.sort((a, b) => new Date(b.updated_date || b.created_date || 0) - new Date(a.updated_date || a.created_date || 0));
      if (convos.length > 0) {
        setConversation(convos[0]);
        return;
      }
      const created = await base44.agents.createConversation({
        agent_name: agentName,
        metadata: { name: conversationName, description: conversationName },
      });
      setConversation(created);
    } catch (e) {
      setError("Could not load conversations: " + e.message);
    }
  }, [agentName, conversationName]);

  useEffect(() => { startConversation(); }, [startConversation]);

  useEffect(() => {
    if (!conversation?.id) { setMessages([]); return; }
    let active = true;
    (async () => {
      try {
        const full = await base44.agents.getConversation(conversation.id);
        if (active) setMessages(full.messages || []);
      } catch {
        if (active) setMessages([]);
      }
    })();
    const unsubscribe = base44.agents.subscribeToConversation(conversation.id, (data) => {
      setMessages(data.messages || []);
    });
    return () => { active = false; unsubscribe(); };
  }, [conversation?.id]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const visible = messages.filter((m) => m.role === "user" || m.role === "assistant");
  const last = visible[visible.length - 1];
  const awaitingReply = !error && last?.role === "user";

  const newConversation = async () => {
    const created = await base44.agents.createConversation({
      agent_name: agentName,
      metadata: { name: conversationName, description: conversationName },
    });
    setConversation(created);
    setMessages([]);
    setError("");
  };

  const send = async (text) => {
    const content = (text ?? input).trim();
    if (!content || sending || awaitingReply || !conversation) return;
    setInput("");
    setSending(true);
    setError("");
    try {
      await base44.agents.addMessage(conversation, {
        role: "user",
        content: `${content}\n\n(Context: ${tenantHint})`,
      });
    } catch (e) {
      setError("Failed to send: " + e.message);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex flex-col h-[calc(100vh-3.5rem)]">
      <div className="p-4 pb-0 max-w-5xl w-full mx-auto">
        <PageHeader
          title={title}
          subtitle={subtitle}
          icon={Icon}
          actions={
            <Button variant="outline" onClick={newConversation} className="gap-2">
              <Plus className="h-4 w-4" /> New chat
            </Button>
          }
        />
      </div>

      <div className="flex-1 overflow-auto max-w-5xl w-full mx-auto px-4 py-4">
        <div className="flex flex-col gap-3">
          {visible.length === 0 && !awaitingReply && (
            <div className="text-center py-8">
              <div className="h-14 w-14 rounded-2xl bg-gradient-to-br from-blue-600 to-cyan-400 mx-auto flex items-center justify-center mb-4">
                <Sparkles className="h-7 w-7 text-white" />
              </div>
              <p className="font-semibold text-slate-700 mb-1">{emptyTitle}</p>
              <p className="text-sm text-slate-400 mb-5 max-w-xl mx-auto">{emptyText}</p>
              <div className="grid sm:grid-cols-2 gap-2 max-w-2xl mx-auto">
                {suggestions.map((s) => (
                  <button
                    key={s}
                    onClick={() => send(s)}
                    className="text-left text-sm px-3 py-2.5 rounded-lg border border-slate-200 bg-white hover:border-blue-300 hover:bg-blue-50/40 text-slate-600 transition-colors"
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
          )}

          {visible.map((m, idx) => (
            <MessageBubble key={idx} message={m} tenantName={selectedTenant?.name} />
          ))}

          {awaitingReply && (
            <div className="flex gap-2.5">
              <div className="h-7 w-7 rounded-full bg-slate-800 flex items-center justify-center shrink-0">
                <Bot className="h-3.5 w-3.5 text-white" />
              </div>
              <div className="bg-white border border-slate-200 rounded-2xl rounded-tl-sm px-4 py-3 shadow-sm">
                <Loader2 className="h-4 w-4 animate-spin text-slate-400" />
              </div>
            </div>
          )}

          {error && <p className="text-sm text-red-500 text-center">{error}</p>}
          <div ref={endRef} />
        </div>
      </div>

      <div className="border-t border-border bg-card shrink-0">
        <div className="max-w-5xl mx-auto p-3">
          <form
            onSubmit={(e) => { e.preventDefault(); send(); }}
            className="flex items-center gap-2"
          >
            <Input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={placeholder}
              disabled={!conversation || awaitingReply}
              className="flex-1"
            />
            <Button type="submit" disabled={sending || awaitingReply || !input.trim() || !conversation} className="gap-2">
              {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              Send
            </Button>
          </form>
        </div>
      </div>
    </div>
  );
}