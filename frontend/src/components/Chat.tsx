'use client';

import { useState, useRef, useEffect } from 'react';
import Image from 'next/image';
import { Send, Bot, User, FileText, Circle } from 'lucide-react';

const API_BASE = process.env.NEXT_PUBLIC_API_BASE || 'http://localhost:8000';

interface SourceItem {
  file: string;
  score: number;    // provisto por el backend
  percent: number;  // provisto por el backend (0..100)
}

interface Message {
  id: string;
  content: string;
  sender: 'user' | 'ai';
  timestamp: Date;
  sources?: SourceItem[];
}

export default function Chat() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [inputValue, setInputValue] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [isConnected, setIsConnected] = useState(false);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // scroll al último mensaje
  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };
  useEffect(() => { scrollToBottom(); }, [messages]);

  // auto-resize del textarea
  useEffect(() => {
    if (!textareaRef.current) return;
    textareaRef.current.style.height = 'auto';
    textareaRef.current.style.height = textareaRef.current.scrollHeight + 'px';
  }, [inputValue]);

  // ping al backend
  useEffect(() => {
    let mounted = true;
    const check = async () => {
      try {
        const r = await fetch(`${API_BASE}/status`, { cache: 'no-store' });
        if (!mounted) return;
        setIsConnected(r.ok);
      } catch {
        if (!mounted) return;
        setIsConnected(false);
      }
    };
    check();
    const id = setInterval(check, 10000);
    return () => { mounted = false; clearInterval(id); };
  }, []);

  const sendMessage = async () => {
    if (!inputValue.trim() || isLoading) return;

    const now = new Date();
    const userMsg: Message = {
      id: String(+now),
      content: inputValue,
      sender: 'user',
      timestamp: now,
    };
    setMessages((prev) => [...prev, userMsg]);

    const toSend = inputValue;
    setInputValue('');
    setIsLoading(true);

    try {
      const res = await fetch(
        `${API_BASE}/query?q=${encodeURIComponent(toSend)}`,
        { method: 'GET', headers: { 'Accept': 'application/json' } }
      );
      const data = await res.json();

      if (!res.ok) {
        throw new Error(data?.detail || `Error ${res.status}`);
      }

      const aiNow = new Date();
      const sources: SourceItem[] = Array.isArray(data.sources) ? data.sources : [];

      const aiMsg: Message = {
        id: String(+aiNow),
        content: data.response,
        sender: 'ai',
        timestamp: aiNow,
        sources,
      };
      setMessages((prev) => [...prev, aiMsg]);
    } catch (err) {
      const eNow = new Date();
      const msg = err instanceof Error ? err.message : 'Error desconocido';
      setMessages((prev) => [
        ...prev,
        { id: String(+eNow), content: `Error: ${msg}`, sender: 'ai', timestamp: eNow },
      ]);
    } finally {
      setIsLoading(false);
    }
  };

  // enviar con Enter (Shift+Enter = salto de línea)
  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  };

  const useSuggestion = (text: string) => {
    setInputValue(text);
  };

  return (
    <div className="flex flex-col h-screen bg-gradient-to-br from-slate-50 via-blue-50 to-indigo-50">
      {/* Header */}
      <div className="backdrop-blur-md bg-white/70 shadow-sm border-b border-white/20 p-4 sticky top-0 z-10">
        <div className="max-w-4xl mx-auto flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-white/70 rounded-xl shadow-lg">
              <Image
                src="/logo.png"
                alt="Logo"
                width={32}
                height={32}
                className="rounded-md"
                priority
              />
            </div>
            <div>
              <h1 className="text-xl font-bold bg-gradient-to-r from-gray-800 to-gray-600 bg-clip-text text-transparent">
                Document Assistant
              </h1>
              <p className="text-sm text-gray-500">Tu asistente inteligente de documentos</p>
            </div>
          </div>

          <div className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-white/50 backdrop-blur-sm border border-white/30">
            <Circle
              className={`w-2 h-2 ${
                isConnected ? 'fill-green-500 text-green-500' : 'fill-red-500 text-red-500'
              } animate-pulse`}
            />
            <span className="text-xs font-medium text-gray-700">
              {isConnected ? 'Conectado' : 'Desconectado'}
            </span>
          </div>
        </div>
      </div>

      {/* Zona de mensajes */}
      <div className="flex-1 overflow-y-auto p-4">
        <div className="max-w-4xl mx-auto space-y-6">
          {messages.length === 0 && (
            <div className="text-center py-12">
              <div className="inline-flex p-3 bg-white/70 rounded-2xl shadow-xl mb-6">
                <Image src="/logo.png" alt="Logo" width={56} height={56} className="rounded-xl" />
              </div>
              <h2 className="text-2xl font-bold text-gray-800 mb-3">
                ¡Hola! Soy tu Asistente Inteligente.
              </h2>
              <p className="text-gray-600 max-w-md mx-auto leading-relaxed">
                Preguntame lo que quieras, responderé basándome en tus documentos.
              </p>
              <div className="flex justify-center gap-2 sm:gap-4 mt-6 flex-wrap">
                <button
                  onClick={() => useSuggestion('¿Qué es LlamaIndex?')}
                  className="px-4 py-2 bg-blue-100 text-blue-700 rounded-full text-sm font-medium hover:bg-blue-200 transition"
                >
                  ¿Qué es LlamaIndex?
                </button>
                <button
                  onClick={() => useSuggestion('¿Para qué sirve FastAPI?')}
                  className="px-4 py-2 bg-green-100 text-green-700 rounded-full text-sm font-medium hover:bg-green-200 transition"
                >
                  ¿Para qué sirve FastAPI?
                </button>
              </div>
            </div>
          )}

          {messages.map((m) => (
            <div
              key={m.id}
              className={`flex items-start gap-4 ${m.sender === 'user' ? 'flex-row-reverse' : 'flex-row'}`}
            >
              {/* Avatar */}
              <div
                className={`flex-shrink-0 w-10 h-10 rounded-xl flex items-center justify-center shadow-lg ${
                  m.sender === 'user'
                    ? 'bg-gradient-to-r from-blue-500 to-blue-600'
                    : 'bg-white'
                }`}
              >
                {m.sender === 'user' ? (
                  <User className="w-5 h-5 text-white" />
                ) : (
                  <Image
                    src="/logo.png"
                    alt="Logo"
                    width={24}
                    height={24}
                    className="rounded-md"
                    priority
                  />
                )}
              </div>

              {/* Burbuja */}
              <div className={`max-w-xs lg:max-w-2xl ${m.sender === 'user' ? 'ml-auto' : 'mr-auto'}`}>
                <div
                  className={`rounded-2xl px-4 py-3 shadow-lg backdrop-blur-sm border ${
                    m.sender === 'user'
                      ? 'bg-gradient-to-r from-blue-500 to-blue-600 text-white border-blue-300/30'
                      : 'bg-white/80 text-gray-800 border-white/30'
                  }`}
                >
                  <div className="whitespace-pre-wrap leading-relaxed">{m.content}</div>

                  {/* Fuentes */}
                  {m.sources && m.sources.length > 0 && (
                    <div className="mt-4 pt-3 border-t border-gray-200/30">
                      <div className="flex items-center gap-2 mb-2">
                        <FileText className="w-4 h-4 text-gray-500" />
                        <span className="text-xs font-medium text-gray-500 uppercase tracking-wide">
                          Fuentes consultadas
                        </span>
                      </div>
                      <div className="space-y-1">
                        {m.sources
                          .filter((s) => s.percent > 0)                 // por si vinieran 0
                          .sort((a, b) => b.percent - a.percent)        // mayor porcentaje primero
                          .map((s, i) => (
                            <div
                              key={`${s.file}-${i}`}
                              className="flex items-center justify-between text-xs bg-gray-50/50 rounded-lg px-2 py-1"
                            >
                              <span className="text-gray-700 font-medium">{s.file}</span>
                              <span className="text-gray-600 bg-gray-200/50 px-2 py-0.5 rounded-full tabular-nums">
                                {s.percent.toFixed(2)}%
                              </span>
                            </div>
                          ))}
                      </div>
                    </div>
                  )}
                </div>
                <div
                  className={`text-xs text-gray-400 mt-1 px-1 ${m.sender === 'user' ? 'text-right' : 'text-left'}`}
                >
                  {m.timestamp.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </div>
              </div>
            </div>
          ))}

          {/* Indicador de carga */}
          {isLoading && (
            <div className="flex items-start gap-4">
              <div className="flex-shrink-0 w-10 h-10 rounded-xl bg-white flex items-center justify-center shadow-lg">
                {/* Durante carga seguimos mostrando el ícono, o podés usar el logo también */}
                <Image src="/logo.png" alt="Logo" width={24} height={24} className="rounded-md" />
              </div>
              <div className="bg-white/80 backdrop-blur-sm border border-white/30 rounded-2xl px-4 py-3 shadow-lg">
                <div className="flex items-center space-x-3">
                  <div className="flex space-x-1">
                    <div className="w-2 h-2 bg-indigo-400 rounded-full animate-bounce" />
                    <div className="w-2 h-2 bg-indigo-400 rounded-full animate-bounce" style={{ animationDelay: '0.1s' }} />
                    <div className="w-2 h-2 bg-indigo-400 rounded-full animate-bounce" style={{ animationDelay: '0.2s' }} />
                  </div>
                  <span className="text-sm text-gray-600 font-medium">Analizando documentos...</span>
                </div>
              </div>
            </div>
          )}

          <div ref={messagesEndRef} />
        </div>
      </div>

      {/* Input */}
      <div className="backdrop-blur-md bg-white/70 border-t border-white/20 p-4">
        <div className="max-w-4xl mx-auto">
          <div className="relative">
            <textarea
              ref={textareaRef}
              value={inputValue}
              onChange={(e) => setInputValue(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Preguntá lo que quieras..."
              className="w-full pl-4 pr-16 py-4 bg-white/80 backdrop-blur-sm border border-white/30 rounded-2xl resize-none focus:outline-none focus:ring-2 focus:ring-indigo-300/50 focus:border-indigo-300/50 shadow-lg transition-all duration-200 min-h-[56px] max-h-32"
              rows={1}
              disabled={isLoading || !isConnected}
            />
            <button
              onClick={sendMessage}
              disabled={isLoading || !inputValue.trim() || !isConnected}
              className="absolute right-3 top-1/2 -translate-y-1/2 p-3 rounded-xl text-gray-800 bg-white border border-white/40 shadow-lg hover:shadow-xl focus:outline-none focus:ring-2 focus:ring-indigo-300/50 focus:ring-offset-2 focus:ring-offset-white/50 disabled:opacity-50 disabled:cursor-not-allowed transition-all duration-200"
              aria-label="Enviar"
              title="Enviar"
            >
              <Send className="w-5 h-5" />
            </button>
          </div>

          {!isConnected && (
            <div className="mt-3 flex items-center gap-2 text-sm text-red-600 bg-red-50/80 backdrop-blur-sm px-3 py-2 rounded-lg border border-red-200/50">
              <Circle className="w-3 h-3 fill-red-500 text-red-500" />
              Backend desconectado. Verificá que esté corriendo en {API_BASE}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
