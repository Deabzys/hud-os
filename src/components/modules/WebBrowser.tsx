import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useHudStore } from "../../store/useHudStore";
import { errorMessage, toggleHudFullscreen } from "../../utils";
import type { BrowserBounds, WebviewLoadStatus } from "../../types";

const quickLinks = [
  { label: "GOOGLE", url: "https://www.google.com/" },
  { label: "YOUTUBE", url: "https://www.youtube.com/" },
  { label: "GITHUB", url: "https://github.com/" },
];

function normalizeAddress(input: string): string {
  const value = input.trim();
  if (!value) return "https://www.google.com/";
  if (/^https?:\/\//i.test(value)) return value;
  if (/\s/.test(value) || !value.includes(".")) {
    return `https://www.google.com/search?q=${encodeURIComponent(value)}`;
  }
  return `https://${value}`;
}

function sameBounds(left: BrowserBounds | null, right: BrowserBounds): boolean {
  return left !== null
    && Math.abs(left.x - right.x) < 0.5
    && Math.abs(left.y - right.y) < 0.5
    && Math.abs(left.width - right.width) < 0.5
    && Math.abs(left.height - right.height) < 0.5;
}

export default function WebBrowser() {
  const {
    browserAddress,
    setBrowserAddress,
    browserRequest,
    requestBrowserNavigation,
    savedPages,
    saveBrowserPage,
    removeSavedPage,
    adblockEnabled,
    setAdblockEnabled,
    adblockBlockedCount,
    setNotice,
  } = useHudStore();
  const viewportRef = useRef<HTMLDivElement>(null);
  const [bookmarkName, setBookmarkName] = useState("");
  const [favoritesOpen, setFavoritesOpen] = useState(false);
  const [browserReady, setBrowserReady] = useState(false);
  const [browserError, setBrowserError] = useState<string | null>(null);
  const [browserSessionClosed, setBrowserSessionClosed] = useState(false);
  const [closingSession, setClosingSession] = useState(false);
  const [webviewLoadStatus, setWebviewLoadStatus] = useState("AGUARDANDO");
  const [loadListenerReady, setLoadListenerReady] = useState(false);
  const browserAddressRef = useRef(browserAddress);
  browserAddressRef.current = browserAddress;
  const adblockEnabledRef = useRef(adblockEnabled);
  adblockEnabledRef.current = adblockEnabled;

  const currentBounds = useCallback((): BrowserBounds | null => {
    const element = viewportRef.current;
    if (!element) return null;
    const rect = element.getBoundingClientRect();
    return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
  }, []);

  const navigate = useCallback((address: string) => {
    setFavoritesOpen(false);
    setBrowserSessionClosed(false);
    requestBrowserNavigation(address);
  }, [requestBrowserNavigation]);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    void listen<WebviewLoadStatus>("webview-load-status", (event) => {
      if (!active || event.payload.label !== "hud-browser") return;
      let host = event.payload.url;
      try {
        host = new URL(event.payload.url).host;
      } catch {
        // Keep the emitted URL visible for diagnosis if it is not parseable.
      }
      setWebviewLoadStatus(`${event.payload.status.toUpperCase()} · ${host}`);
    }).then((stop) => {
      if (active) {
        unlisten = stop;
        setLoadListenerReady(true);
      }
      else stop();
    }).catch((error: unknown) => {
      if (active) {
        setLoadListenerReady(true);
        setNotice(`Falha ao acompanhar o carregamento do navegador: ${errorMessage(error)}`);
      }
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, [setNotice]);

  useEffect(() => {
    if (!loadListenerReady) return;
    if (browserSessionClosed) {
      setBrowserReady(false);
      return;
    }
    const element = viewportRef.current;
    if (!element) return;
    let active = true;
    let mounted = false;
    let mountInFlight = false;
    let animationFrame = 0;
    let resizeTimer = 0;
    let pendingBounds: BrowserBounds | null = null;
    let lastSentBounds: BrowserBounds | null = null;
    let pendingUrl: string | null = normalizeAddress(browserAddressRef.current);
    let mountFailed = false;
    setBrowserError(null);

    const synchronize = () => {
      if (!active) return;
      const bounds = currentBounds();
      if (!bounds || bounds.width <= 10 || bounds.height <= 10) return;

      if (pendingUrl && !mountInFlight && !mountFailed) {
        const url = pendingUrl;
        pendingUrl = null;
        mountInFlight = true;
        void invoke("set_adblock_enabled", { enabled: adblockEnabledRef.current })
          .then(() => invoke("browser_navigate", { url, bounds }))
          .then(() => {
            if (!active) return;
            mounted = true;
            lastSentBounds = bounds;
            setBrowserReady(true);
            setBrowserError(null);
            scheduleSynchronize();
          })
          .catch((error: unknown) => {
            mountFailed = true;
            if (active) {
              const message = errorMessage(error);
              setBrowserError(message);
              setNotice(`Falha ao montar o navegador: ${message}`);
            }
          })
          .finally(() => {
            mountInFlight = false;
          });
        return;
      }

      if (mounted && !sameBounds(lastSentBounds, bounds)) {
        pendingBounds = bounds;
        window.clearTimeout(resizeTimer);
        resizeTimer = window.setTimeout(() => {
          const nextBounds = pendingBounds;
          pendingBounds = null;
          if (!active || !nextBounds || sameBounds(lastSentBounds, nextBounds)) return;
          lastSentBounds = nextBounds;
          void invoke("browser_set_bounds", { bounds: nextBounds }).catch((error: unknown) => {
            lastSentBounds = null;
            if (active) {
              const message = errorMessage(error);
              setBrowserError(message);
              setNotice(`Falha ao redimensionar o navegador: ${message}`);
            }
          });
        }, 80);
      }
    };

    const scheduleSynchronize = () => {
      window.cancelAnimationFrame(animationFrame);
      animationFrame = window.requestAnimationFrame(synchronize);
    };

    const observer = new ResizeObserver(scheduleSynchronize);
    observer.observe(element);
    const mainContent = element.closest(".main-content");
    if (mainContent) observer.observe(mainContent);
    const mutations = new MutationObserver(scheduleSynchronize);
    if (mainContent) mutations.observe(mainContent, { childList: true, subtree: true });
    window.addEventListener("resize", scheduleSynchronize);
    window.addEventListener("scroll", scheduleSynchronize, true);
    let unlistenNavigation: (() => void) | undefined;
    void listen<string>("browser-navigated", (event) => {
      setBrowserAddress(event.payload);
    }).then((stop) => {
      if (active) unlistenNavigation = stop;
      else stop();
    }).catch((error: unknown) => {
      const message = errorMessage(error);
      if (active) {
        setBrowserError(message);
        setNotice(`Falha ao acompanhar a navegação: ${message}`);
      }
    });
    scheduleSynchronize();

    return () => {
      active = false;
      unlistenNavigation?.();
      observer.disconnect();
      mutations.disconnect();
      window.cancelAnimationFrame(animationFrame);
      window.clearTimeout(resizeTimer);
      window.removeEventListener("resize", scheduleSynchronize);
      window.removeEventListener("scroll", scheduleSynchronize, true);
      void invoke("browser_set_visible", { visible: false }).catch((error: unknown) => {
        setNotice(`Falha ao ocultar o navegador: ${errorMessage(error)}`);
      });
    };
  }, [browserRequest, browserSessionClosed, currentBounds, loadListenerReady, setBrowserAddress, setNotice]);

  async function history(direction: "back" | "forward" | "reload") {
    try {
      await invoke("browser_history", { direction });
    } catch (error) {
      setNotice(errorMessage(error));
    }
  }

  async function closeSession() {
    setClosingSession(true);
    try {
      await invoke("close_browser_webview");
      setBrowserReady(false);
      setBrowserError(null);
      setBrowserSessionClosed(true);
      setWebviewLoadStatus("SESSÃO ENCERRADA");
      setNotice("Sessão do navegador encerrada; WebView liberado.");
    } catch (error) {
      const message = errorMessage(error);
      setBrowserError(message);
      setNotice(`Falha ao encerrar o navegador: ${message}`);
    } finally {
      setClosingSession(false);
    }
  }

  return (
    <section className="panel browser-module">
      <div className="browser-toolbar">
        <div className="browser-controls">
          <button aria-label="Voltar" onClick={() => void history("back")}>←</button>
          <button aria-label="Avançar" onClick={() => void history("forward")}>→</button>
          <button aria-label="Recarregar" onClick={() => void history("reload")}>↻</button>
        </div>
        <form
          className="browser-address"
          onSubmit={(event) => {
            event.preventDefault();
            navigate(browserAddress);
          }}
        >
          <span>◎</span>
          <input
            value={browserAddress}
            onChange={(event) => setBrowserAddress(event.target.value)}
            aria-label="Endereço web"
            placeholder="Digite uma URL ou pesquisa..."
            spellCheck={false}
          />
          <button className="button-primary" type="submit" aria-label="Navegar">↗</button>
        </form>
        <button
          className={`button-secondary browser-toolbar-button${favoritesOpen ? " is-active" : ""}`}
          type="button"
          aria-expanded={favoritesOpen}
          aria-label="Abrir favoritos e links rápidos"
          title="Favoritos e links rápidos"
          onClick={() => setFavoritesOpen((open) => !open)}
        >
          ☆ {savedPages.length}
        </button>
        <span className="webview-load-status" title={webviewLoadStatus}>{webviewLoadStatus}</span>
        <button
          className={`button-secondary browser-shield${adblockEnabled ? " is-enabled" : ""}`}
          type="button"
          aria-pressed={adblockEnabled}
          title={`AdBlock ${adblockEnabled ? "ligado" : "desligado"} · ${adblockBlockedCount} bloqueios`}
          onClick={() => setAdblockEnabled(!adblockEnabled)}
        >
          SHIELD {adblockEnabled ? "ON" : "OFF"} · {adblockBlockedCount}
        </button>
        <button
          className="button-secondary browser-toolbar-button fullscreen-button"
          type="button"
          onClick={() => void toggleHudFullscreen().catch((error: unknown) => {
            setNotice(`Falha ao alternar tela cheia: ${errorMessage(error)}`);
          })}
        >
          ⛶ TELA CHEIA HUD
        </button>
        <button
          className="button-secondary browser-close-session"
          type="button"
          title="Encerrar sessão e liberar memória"
          aria-label="Encerrar sessão do navegador e liberar memória"
          disabled={!browserReady || browserSessionClosed || closingSession}
          onClick={() => void closeSession()}
        >
          LIBERAR RAM
        </button>
      </div>
      {favoritesOpen && (
        <div className="browser-favorites-popover">
          <div className="browser-quicklinks" aria-label="Links rápidos">
            {quickLinks.map((link) => (
              <button key={link.label} onClick={() => navigate(link.url)}>{link.label}</button>
            ))}
          </div>
          <form
            className="browser-save-form"
            onSubmit={(event) => {
              event.preventDefault();
              saveBrowserPage(normalizeAddress(browserAddress), bookmarkName);
              setBookmarkName("");
            }}
          >
            <input
              value={bookmarkName}
              onChange={(event) => setBookmarkName(event.target.value)}
              aria-label="Nome da página salva"
              placeholder="Nome do favorito (opcional)"
              maxLength={80}
            />
            <button className="button-secondary" type="submit">SALVAR PÁGINA ☆</button>
            <span>FAVORITOS LOCAIS · {savedPages.length}/40</span>
          </form>
          {savedPages.length > 0 && (
            <div className="browser-bookmarks" aria-label="Páginas salvas">
              {savedPages.map((page) => (
                <div className="browser-bookmark" key={page.id}>
                  <button
                    className="browser-bookmark-open"
                    title={page.url}
                    onClick={() => navigate(page.url)}
                  >
                    <strong>{page.title}</strong><small>{page.url}</small>
                  </button>
                  <button
                    className="text-button danger-text"
                    aria-label={`Remover ${page.title} dos favoritos`}
                    onClick={() => removeSavedPage(page.id)}
                  >×</button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      <div className="browser-viewport" ref={viewportRef}>
        {!browserReady && (
          <div className="browser-placeholder">
            <span className="empty-glyph">◎</span>
            <strong>WEBVIEW NATIVA</strong>
            <p>
              {browserSessionClosed
                ? "Sessão encerrada. O WebView foi fechado para liberar memória."
                : browserError ?? "Carregando o navegador embutido…"}
            </p>
            {(browserError || browserSessionClosed) && (
              <button
                className="button-secondary"
                type="button"
                onClick={() => navigate(browserAddress)}
              >
                {browserSessionClosed ? "ABRIR SESSÃO" : "TENTAR NOVAMENTE"}
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
