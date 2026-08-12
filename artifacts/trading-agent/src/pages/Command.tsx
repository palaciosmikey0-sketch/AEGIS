import { useState, useRef, useEffect, useCallback } from "react";
import { useSendCommand } from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Terminal, Send, CheckCircle, Clock, XCircle, AlertCircle, Mic, MicOff, Loader2 } from "lucide-react";

interface CommandResult {
  id: string;
  command: string;
  interpretation: string;
  actions: string[];
  status: string;
  timestamp: string;
  errorMessage?: string | null;
}

const EXAMPLE_COMMANDS = [
  "comprar 10 AAPL",
  "vender 20 TSLA",
  "analizar NVDA",
  "prepara la mejor oportunidad",
  "crea una estrategia con el capital actual",
  "analiza el mercado completo",
  "iniciar agente",
  "pausar agente",
  "detener agente",
  "escanear MSFT",
  "buy 5 GOOGL",
  "sell all SPY",
];

const statusConfig: Record<string, { icon: typeof CheckCircle; class: string; label: string }> = {
  executed: { icon: CheckCircle, class: "text-green-400", label: "Ejecutado" },
  pending: { icon: Clock, class: "text-yellow-400", label: "Pendiente" },
  rejected: { icon: XCircle, class: "text-red-400", label: "Rechazado" },
  error: { icon: AlertCircle, class: "text-red-400", label: "Error" },
};

interface SpeechRecognitionEvent extends Event {
  results: SpeechRecognitionResultList;
}
interface SpeechRecognitionErrorEvent extends Event {
  error: string;
}
interface ISpeechRecognition extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start(): void;
  stop(): void;
  onresult: ((event: SpeechRecognitionEvent) => void) | null;
  onend: (() => void) | null;
  onerror: ((event: SpeechRecognitionErrorEvent) => void) | null;
}
declare global {
  interface Window {
    SpeechRecognition: new () => ISpeechRecognition;
    webkitSpeechRecognition: new () => ISpeechRecognition;
  }
}

export default function Command() {
  const [input, setInput] = useState("");
  const [history, setHistory] = useState<CommandResult[]>([]);
  const [historyIdx, setHistoryIdx] = useState(-1);
  const [isListening, setIsListening] = useState(false);
  const [voiceSupported, setVoiceSupported] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const sendCommand = useSendCommand();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const recognitionRef = useRef<ISpeechRecognition | null>(null);

  useEffect(() => {
    const SpeechRecognitionAPI = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (SpeechRecognitionAPI) {
      setVoiceSupported(true);
      const recognition = new SpeechRecognitionAPI();
      recognition.continuous = false;
      recognition.interimResults = true;
      recognition.lang = "es-ES";

      recognition.onresult = (event) => {
        const transcript = Array.from(event.results)
          .map(r => r[0].transcript)
          .join("");
        setInput(transcript);
      };

      recognition.onend = () => {
        setIsListening(false);
      };

      recognition.onerror = (event) => {
        setIsListening(false);
        if (event.error === "not-allowed") {
          setVoiceError("Permiso de micrófono denegado. Actívalo en la configuración del navegador.");
        } else if (event.error === "no-speech") {
          setVoiceError("No se detectó voz. Intenta de nuevo.");
        } else {
          setVoiceError("Error de micrófono: " + event.error);
        }
        setTimeout(() => setVoiceError(null), 4000);
      };

      recognitionRef.current = recognition;
    }
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [history]);

  const toggleVoice = useCallback(() => {
    if (!recognitionRef.current) return;
    if (isListening) {
      recognitionRef.current.stop();
      setIsListening(false);
    } else {
      setInput("");
      setVoiceError(null);
      recognitionRef.current.start();
      setIsListening(true);
    }
  }, [isListening]);

  function handleSubmit() {
    const cmd = input.trim();
    if (!cmd || sendCommand.isPending) return;
    if (isListening) {
      recognitionRef.current?.stop();
      setIsListening(false);
    }
    setInput("");
    setHistoryIdx(-1);

    sendCommand.mutate(
      { data: { text: cmd } },
      {
        onSuccess: data => {
          setHistory(prev => [
            ...prev,
            {
              id: data.id,
              command: data.command,
              interpretation: data.interpretation,
              actions: data.actions,
              status: data.status,
              timestamp: data.timestamp,
              errorMessage: data.errorMessage,
            },
          ]);
        },
        onError: () => {
          setHistory(prev => [
            ...prev,
            {
              id: Date.now().toString(),
              command: cmd,
              interpretation: "Error al conectar con el servidor",
              actions: [],
              status: "error",
              timestamp: new Date().toISOString(),
            },
          ]);
        },
      }
    );
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      const cmds = history.map(h => h.command).reverse();
      const next = Math.min(historyIdx + 1, cmds.length - 1);
      setHistoryIdx(next);
      if (cmds[next]) setInput(cmds[next]);
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      const next = historyIdx - 1;
      if (next < 0) { setHistoryIdx(-1); setInput(""); }
      else {
        const cmds = history.map(h => h.command).reverse();
        setHistoryIdx(next);
        if (cmds[next]) setInput(cmds[next]);
      }
    }
  }

  return (
    <div className="space-y-4 h-full flex flex-col">
      <div className="flex items-center gap-3">
        <Terminal className="h-6 w-6 text-primary" />
        <h1 className="text-2xl font-bold tracking-tight">Chat con los Agentes IA</h1>
      </div>

      <p className="text-sm text-muted-foreground">
        Escribe o habla directamente a los agentes en español o inglés. Puedes pedir análisis, estrategia, gestión de riesgo, la mejor oportunidad o controlar el agente con tu voz.
      </p>

      {voiceSupported && (
        <div className={`flex items-center gap-2 text-xs px-3 py-2 rounded-lg border transition-colors ${isListening ? "border-red-500/50 bg-red-500/10 text-red-400" : "border-border bg-card text-muted-foreground"}`}>
          {isListening ? (
            <>
              <span className="h-2 w-2 rounded-full bg-red-500 animate-pulse" />
              Escuchando... habla ahora
            </>
          ) : (
            <>
              <Mic className="h-3.5 w-3.5" />
              Micrófono listo — toca el botón 🎤 para hablar
            </>
          )}
        </div>
      )}

      {voiceError && (
        <div className="text-xs text-red-400 px-3 py-2 rounded-lg border border-red-500/30 bg-red-500/10">
          {voiceError}
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        {EXAMPLE_COMMANDS.map(cmd => (
          <button
            key={cmd}
            onClick={() => { setInput(cmd); inputRef.current?.focus(); }}
            className="text-xs font-mono px-2 py-1 rounded border border-border bg-card hover:bg-muted hover:border-primary/40 transition-colors"
          >
            {cmd}
          </button>
        ))}
      </div>

      <Card className="flex-1 flex flex-col min-h-0">
        <CardHeader className="pb-3 border-b border-border">
          <CardTitle className="text-sm font-mono text-muted-foreground flex items-center gap-2">
            <span className="h-2 w-2 rounded-full bg-primary animate-pulse" />
            REGISTRO DE COMANDOS
          </CardTitle>
        </CardHeader>
        <CardContent className="flex-1 overflow-y-auto pt-4 pb-2 font-mono text-sm space-y-4">
          {history.length === 0 && (
            <div className="text-muted-foreground text-center pt-12 text-sm space-y-2">
              <p>Ningún comando enviado aún.</p>
              <p className="text-xs">Escribe un comando o toca 🎤 para hablar</p>
            </div>
          )}
          {history.map(item => {
            const status = statusConfig[item.status] ?? statusConfig.pending;
            const StatusIcon = status.icon;
            return (
              <div key={item.id} className="space-y-2">
                <div className="flex items-start gap-2">
                  <span className="text-primary shrink-0 mt-0.5">›</span>
                  <span className="text-foreground font-bold">{item.command}</span>
                  <span className="ml-auto text-xs text-muted-foreground shrink-0">{new Date(item.timestamp).toLocaleTimeString()}</span>
                </div>
                <div className="pl-4 space-y-1.5">
                  <div className="flex items-center gap-2 text-muted-foreground text-xs">
                    <span className="text-amber-500/70 shrink-0">INTERPRETACIÓN</span>
                    <span>{item.interpretation}</span>
                  </div>
                  {item.actions.map((action, i) => (
                    <div key={i} className="flex items-center gap-2 text-xs">
                      <span className="text-primary/60 shrink-0">ACCIÓN</span>
                      <span className="text-foreground/80">{action}</span>
                    </div>
                  ))}
                  {item.errorMessage && (
                    <div className="flex items-center gap-2 text-xs text-red-400">
                      <span className="shrink-0">ERROR</span>
                      <span>{item.errorMessage}</span>
                    </div>
                  )}
                  <div className={`flex items-center gap-1.5 text-xs ${status.class}`}>
                    <StatusIcon className="h-3.5 w-3.5" />
                    <span>{status.label}</span>
                  </div>
                </div>
                <div className="border-b border-border/40" />
              </div>
            );
          })}
          <div ref={bottomRef} />
        </CardContent>
      </Card>

      <div className="flex gap-2 items-end">
        <div className="flex-1 relative">
          <textarea
            ref={inputRef}
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={isListening ? "Escuchando tu voz..." : "Escribe un comando en español o inglés..."}
            rows={2}
            className="w-full resize-none rounded-lg border border-border bg-card px-4 py-3 font-mono text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
          />
        </div>

        {voiceSupported && (
          <Button
            onClick={toggleVoice}
            variant={isListening ? "destructive" : "outline"}
            className={`h-[66px] px-4 transition-all ${isListening ? "animate-pulse" : ""}`}
            title={isListening ? "Detener micrófono" : "Hablar con el agente"}
          >
            {isListening ? <MicOff className="h-5 w-5" /> : <Mic className="h-5 w-5" />}
          </Button>
        )}

        <Button
          onClick={handleSubmit}
          disabled={!input.trim() || sendCommand.isPending}
          className="gap-2 h-[66px] px-5"
        >
          {sendCommand.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          {sendCommand.isPending ? "Enviando..." : "Enviar"}
        </Button>
      </div>
    </div>
  );
}