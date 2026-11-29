import React, { useEffect, useRef, useState } from "react";
import { Sparkles, Trash2, AlertCircle } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import PageHeader from "@/components/shared/PageHeader";
import MessageBubble from "@/components/agents/MessageBubble";
import GrokComposer from "@/components/grok/GrokComposer";

const MODELS = [
  { value: "grok-4.7", label: "Grok 4.7 (default)" },
  { value: "grok-4", label: "Grok 4" },
  { value: "grok-3", label: "Grok 3" },
  { value: "grok-3-mini", label: "Grok 3 Mini (fast)" },
];

const SUGGESTIONS = [
  "Draft a PowerShell script that reports devices missing the latest Windows cumulative update.",
  "Explain the difference between a compliance policy and a configuration profile in Intune.",
  "Which Conditional Access gaps matter most for a hybrid Entra ID tenant?",
  "Write a Graph API call that lists all guest users with their last sign-in date.",
];

export default function GrokConsole({ selectedTenant }) {
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [model, setModel] = useState("grok-4.7");
  const [tenantContext, setTenantContext] = useState(true);
  const endRef = useRef(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, sending]);

  const buildSystem = () => {
    const base =
      "You are Grok, assisting a Microsoft cloud administrator inside CloudCommand, a multi-tenant administration tool for Azure, Entra ID, Intune, Exchange Online and Windows. " +
      "Give precise, current, production-safe guidance. PowerShell and Graph commands must be plain ASCII, copy-pasteable, and valid as written. " +
      "State assumptions and risks instead of guessing.";
    if (!tenantContext || !selectedTenant) return base;
    return `${base} Current tenant: ${selectedTenant.name} (domain ${selectedTenant.domain || "unknown"}, Azure tenant id ${selectedTenant.tenant_id || "not configured"}).`;
  };

  const send = async (text) => {
    const prompt = (text ?? input).trim();
    if (!prompt || sending) return;

    const history = [...messages, { role: "user", content: prompt }];
    setMessages(history);
    setInput("");
    setSending(true);
    setError("");

    try {
      const res = await base44.functions.invoke("grokBridge", {
        model,
        system: buildSystem(),
        messages: history.map(({ role, content }) => ({ role, content })),
      });
      const data = res.data || {};
      if (data.error) throw new Error(data.error);
      setMessages([...history, { role: "assistant", content: data.content }]);
    } catch (e) {
      setError(e?.response?.data?.error || e.message || "Grok request failed");
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="p-4 sm:p-6 max-w-5xl mx-auto">
      <PageHeader
        title="Grok Console"
        subtitle="Chat with xAI Grok from inside the app, with optional tenant context"
        icon={Sparkles}
        actions={
          messages.length > 0 && (
            <Button variant="outline" size="sm" onClick={() => { setMessages([]); setError(""); }}>
              <Trash2 className="h-3.5 w-3.5 mr-1.5" />Clear
            </Button>
          )
        }
      />

      <div className="rounded-xl border border-border bg-card overflow-hidden flex flex-col h-[calc(100vh-260px)] min-h-[420px]">
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {messages.length === 0 && !sending && (
            <div className="h-full flex flex-col items-center justify-center text-center gap-4 px-4">
              <div className="h-12 w-12 rounded-xl bg-gradient-to-br from-slate-800 to-slate-600 flex items-center justify-center">
                <Sparkles className="h-6 w-6 text-white" />
              </div>
              <div>
                <p className="font-medium text-foreground">Ask Grok anything cloud related</p>
                <p className="text-sm text-muted-foreground mt-1">
                  {selectedTenant
                    ? `Tenant context: ${selectedTenant.name}`
                    : "Select a tenant in the sidebar to include its details in the conversation"}
                </p>
              </div>
              <div className="grid gap-2 w-full max-w-xl">
                {SUGGESTIONS.map((s) => (
                  <button
                    key={s}
                    onClick={() => send(s)}
                    className="text-left text-sm px-3 py-2 rounded-lg border border-border hover:bg-muted transition-colors"
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((m, i) => (
            <MessageBubble key={i} message={m} tenantName={selectedTenant?.name} />
          ))}

          {sending && (
            <MessageBubble message={{ role: "assistant", content: "" }} isStreaming />
          )}

          {error && (
            <div className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
              <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div ref={endRef} />
        </div>

        <GrokComposer
          value={input}
          onChange={setInput}
          onSend={() => send()}
          sending={sending}
          model={model}
          onModelChange={setModel}
          models={MODELS}
          tenantContext={tenantContext}
          onTenantContextChange={setTenantContext}
          hasTenant={!!selectedTenant}
        />
      </div>
    </div>
  );
}