import { useEffect, useRef, useState, type FormEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  OPENROUTER_MODEL_PRESETS,
} from "../../services/aiService";
import { useHudStore } from "../../store/useHudStore";
import type { BrowserBounds } from "../../types";
import { errorMessage, toggleHudFullscreen } from "../../utils";

function sameBounds(left: BrowserBounds | null, right: BrowserBounds): boolean {
  return left !== null
    && Math.abs(left.x - right.x) < 0.5
    && Math.abs(left.y - right.y) < 0.5
    && Math.abs(left.width - right.width) < 0.5
    && Math.abs(left.height - right.height) < 0.5;
}

export default function AiStudio() {
  const {
    messages,
    sendPrompt,
    aiBusy,
    aiSettings,
    updateAiSettings,
    chatReady,
    aiMode,
    setAiMode,
    setActiveModule,
    adblockEnabled,
    setAdblockEnabled,
    adblockBlockedCount,
    setNotice,
  } = useHudStore();
  const [prompt, setPrompt] = useState("");
  const [generatorReady, setGeneratorReady] = useState(false);
  const viewportRef = useRef<HTMLDivElement>(null);
  const adblockEnabledRef = useRef(adblockEnabled);
  adblockEnabledRef.current = adblockEnabled;

  useEffect(() => {
    if (aiMode !== "image") {
      setGeneratorReady(false);
      void invoke("toggle_perchance_webview", { visible: false })
        .catch((error: unknown) => setNotice(errorMessage(error)));
      return;
    }

    const viewport = viewportRef.current;
    if (!viewport) return;
    let active = true;
    let mountComplete = false;
    let mountInFlight = false;
    let mountFailed = false;
    let viewVisible = false;
    let animationFrame = 0;
    let resizeTimer = 0;
    let pendingBounds: BrowserBounds | null = null;
    let lastSentBounds: BrowserBounds | null = null;

    const synchronize = () => {
      const rect = viewport.getBoundingClientRect();
      const clip = viewport.closest(".main-content")?.getBoundingClientRect();
      const left = Math.max(rect.left, clip?.left ?? 0);
      const top = Math.max(rect.top, clip?.top ?? 0);
      const right = Math.min(rect.right, clip?.right ?? window.innerWidth);
      const bottom = Math.min(rect.bottom, clip?.bottom ?? window.innerHeight);
      if (right - left <= 10 || bottom - top <= 10) {
        if (viewVisible) {
          viewVisible = false;
          void invoke("toggle_perchance_webview", { visible: false })
            .catch((error: unknown) => {
              if (active) setNotice(`Falha ao ocultar o Perchance: ${errorMessage(error)}`);
            });
        }
        return;
      }

      const bounds: BrowserBounds = {
        x: left,
        y: top,
        width: right - left,
        height: bottom - top,
      };
      if (!mountComplete || !viewVisible) {
        if (mountInFlight || mountFailed) return;
        mountInFlight = true;
        void invoke("set_adblock_enabled", { enabled: adblockEnabledRef.current })
          .then(() => invoke("mount_perchance_webview", { bounds }))
          .then(() => {
            mountComplete = true;
            viewVisible = true;
            lastSentBounds = bounds;
            if (active) {
              setGeneratorReady(true);
              synchronize();
            }
          })
          .catch((error: unknown) => {
            mountInFlight = false;
            mountFailed = true;
            if (active) {
              const message = errorMessage(error);
              setGeneratorReady(false);
              setNotice(`Falha ao exibir o Perchance: ${message}`);
            }
          });
        return;
      }

      if (!sameBounds(lastSentBounds, bounds)) {
        pendingBounds = bounds;
        window.clearTimeout(resizeTimer);
        resizeTimer = window.setTimeout(() => {
          const nextBounds = pendingBounds;
          pendingBounds = null;
          if (!active || !nextBounds || sameBounds(lastSentBounds, nextBounds)) return;
          lastSentBounds = nextBounds;
          void invoke("resize_perchance_webview", { bounds: nextBounds }).catch((error: unknown) => {
            lastSentBounds = null;
            if (active) setNotice(`Falha ao redimensionar o Perchance: ${errorMessage(error)}`);
          });
        }, 80);
      }
    };

    const scheduleSynchronize = () => {
      window.cancelAnimationFrame(animationFrame);
      animationFrame = window.requestAnimationFrame(synchronize);
    };

    const observer = new ResizeObserver(scheduleSynchronize);
    observer.observe(viewport);
    const mainContent = viewport.closest(".main-content");
    if (mainContent) observer.observe(mainContent);
    window.addEventListener("resize", scheduleSynchronize);
    window.addEventListener("scroll", scheduleSynchronize, true);
    scheduleSynchronize();

    return () => {
      active = false;
      observer.disconnect();
      window.cancelAnimationFrame(animationFrame);
      window.clearTimeout(resizeTimer);
      window.removeEventListener("resize", scheduleSynchronize);
      window.removeEventListener("scroll", scheduleSynchronize, true);
      void invoke("toggle_perchance_webview", { visible: false })
        .catch((error: unknown) => setNotice(errorMessage(error)));
    };
  }, [aiMode, setNotice]);

  async function submitChat(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = prompt.trim();
    if (!value) return;
    setPrompt("");
    await sendPrompt(value);
  }

  async function runPerchanceCommand(command: string, successMessage: string) {
    try {
      await invoke(command);
      setNotice(successMessage);
    } catch (error) {
      setNotice(errorMessage(error));
    }
  }

  const openRouterPreset = OPENROUTER_MODEL_PRESETS.includes(
    aiSettings.openRouterModel as typeof OPENROUTER_MODEL_PRESETS[number],
  )
    ? aiSettings.openRouterModel
    : "custom";

  return (
    <section className={`panel ai-panel${aiMode === "image" ? " ai-panel-image" : ""}`}>
      <div className={`panel-header ai-header${aiMode === "image" ? " image-toolbar" : ""}`}>
        {aiMode === "chat" && <span className="ai-header-title">✦ CLOUD AI TERMINAL</span>}
        {aiMode === "chat" && aiSettings.chatProvider === "openrouter" && (
          <div className="ai-model-controls">
            <select
              aria-label="Modelos rápidos OpenRouter"
              value={openRouterPreset}
              onChange={(event) => {
                if (event.target.value !== "custom") {
                  updateAiSettings({ openRouterModel: event.target.value });
                }
              }}
            >
              {OPENROUTER_MODEL_PRESETS.map((model) => (
                <option key={model} value={model}>{model}</option>
              ))}
              <option value="custom">CUSTOM SLUG</option>
            </select>
            <input
              aria-label="Slug do modelo OpenRouter"
              value={aiSettings.openRouterModel}
              onChange={(event) => updateAiSettings({ openRouterModel: event.target.value })}
              placeholder="organization/model"
            />
          </div>
        )}
        {aiMode === "chat" && aiSettings.chatProvider === "custom" && (
          <span className="subtle">CUSTOM OPENAI-COMPATIBLE</span>
        )}
        <div className="mode-tabs">
          <button className={aiMode === "chat" ? "selected" : ""} onClick={() => setAiMode("chat")}>CHAT</button>
          <button className={aiMode === "image" ? "selected" : ""} onClick={() => setAiMode("image")}>IMAGE GEN</button>
        </div>
        {aiMode === "image" && (
          <>
            <span className="perchance-title">PERCHANCE</span>
            <button
              className="button-secondary visual-toolbar-button"
              type="button"
              disabled={!generatorReady}
              onClick={() => void runPerchanceCommand("reload_perchance", "Página Perchance recarregada.")}
            >
              RECARREGAR
            </button>
            <button
              className="button-secondary visual-toolbar-button"
              type="button"
              onClick={() => void runPerchanceCommand("open_downloads_folder", "Pasta Downloads aberta.")}
            >
              DOWNLOADS ↗
            </button>
            <button
              className={`button-secondary visual-toolbar-button browser-shield${adblockEnabled ? " is-enabled" : ""}`}
              type="button"
              aria-pressed={adblockEnabled}
              title={`AdBlock ${adblockEnabled ? "ligado" : "desligado"} · ${adblockBlockedCount} bloqueios`}
              onClick={() => setAdblockEnabled(!adblockEnabled)}
            >
              SHIELD {adblockEnabled ? "ON" : "OFF"} · {adblockBlockedCount}
            </button>
            <button
              className="button-secondary visual-toolbar-button fullscreen-button"
              type="button"
              onClick={() => void toggleHudFullscreen().catch((error: unknown) => {
                setNotice(`Falha ao alternar tela cheia: ${errorMessage(error)}`);
              })}
            >
              ⛶ TELA CHEIA HUD
            </button>
          </>
        )}
      </div>

      {aiMode === "chat" ? (
        <>
          <div className="chat-log">
            {messages.length === 0 && (
              <div className="empty-state">
                <span className="empty-glyph">✦</span>
                <strong>READY FOR INPUT</strong>
                <p>Chat via OpenRouter. Se um modelo retornar 429 ou 503, o HUD//OS tenta openrouter/free.</p>
                {!chatReady && <button className="button-secondary" onClick={() => setActiveModule("settings")}>CONFIGURAR CHAT</button>}
              </div>
            )}
            {messages.map((message, index) => (
              <article
                className={`message ${message.role} ${message.isError ? "message-error" : ""} ${message.isNotice ? "message-notice" : ""}`}
                key={`${index}-${message.role}`}
              >
                <div className="message-label">
                  {message.isError ? "API ERROR" : message.isNotice ? "AUTO-ROUTER" : message.role === "user" ? "YOU" : "AI"}
                </div>
                <div className="markdown-body">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{message.text}</ReactMarkdown>
                </div>
              </article>
            ))}
            {aiBusy && <div className="typing-indicator">AI PROCESSING<span>...</span></div>}
          </div>
          <form className="chat-input" onSubmit={(event) => void submitChat(event)}>
            <textarea
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder="Digite uma mensagem para o modelo selecionado..."
              rows={2}
            />
            <button className="button-primary" disabled={aiBusy || !prompt.trim()}>ENVIAR ↗</button>
          </form>
        </>
      ) : (
        <div className="perchance-studio">
          <div className="perchance-viewport" ref={viewportRef} />
        </div>
      )}
    </section>
  );
}
