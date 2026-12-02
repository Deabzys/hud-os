import { useEffect, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { invoke } from "@tauri-apps/api/core";
import AiStudio from "./components/modules/AiStudio";
import AppLauncher from "./components/modules/AppLauncher";
import Downloader from "./components/modules/Downloader";
import FileConverter from "./components/modules/FileConverter";
import MediaPlayer, { PersistentPlayer } from "./components/modules/MediaPlayer";
import TaskManager from "./components/modules/TaskManager";
import TerminalMacros from "./components/modules/TerminalMacros";
import VaultNotes from "./components/modules/VaultNotes";
import Settings from "./components/modules/Settings";
import WebBrowser from "./components/modules/WebBrowser";
import CommandBar from "./components/layout/CommandBar";
import CommandHelpDialog from "./components/layout/CommandHelpDialog";
import RightPanel from "./components/layout/RightPanel";
import Sidebar from "./components/layout/Sidebar";
import TopBar from "./components/layout/TopBar";
import { HudStoreProvider, useHudStore } from "./store/useHudStore";
import type { ModuleId } from "./types";
import { errorMessage } from "./utils";

const moduleTitles: Record<ModuleId, string> = {
  ai: "IA & CRIAÇÃO",
  downloads: "DOWNLOADS",
  apps: "APLICATIVOS",
  media: "BIBLIOTECA DE MÍDIA",
  web: "NAVEGADOR",
  processes: "PROCESSOS & SISTEMA",
  converter: "CONVERSOR & COMPRESSOR",
  terminal: "TERMINAL & MACROS",
  vault: "COFRE & NOTAS",
  settings: "CONFIGURAÇÕES",
};

function HudApplication() {
  const {
    activeModule,
    setActiveModule,
    theaterMode,
    aiMode,
    sendPrompt,
    setAiMode,
    startDownload,
    downloadFormat,
    mediaFiles,
    playTrack,
    requestBrowserNavigation,
    addActivity,
    addNote,
    setNotice,
    aiSettings,
    chatReady,
    notice,
    setNotice: clearNotice,
    hudPreferences,
  } = useHudStore();
  const [panelLayout, setPanelLayout] = useState<"auto" | "expanded" | "compact">("auto");
  const [helpOpen, setHelpOpen] = useState(false);
  const [prefillCommand, setPrefillCommand] = useState<{ text: string; nonce: number } | null>(null);
  const isVisualView = activeModule === "web" || (activeModule === "ai" && aiMode === "image");
  const sidePanelsExpanded = !theaterMode && (panelLayout === "expanded"
    || (panelLayout === "auto" && !isVisualView));
  const wallpaperUrl = hudPreferences.wallpaperPath
    ? convertFileSrc(hudPreferences.wallpaperPath)
    : hudPreferences.wallpaperUrl;
  const wallpaperImage = wallpaperUrl
    ? `url("${wallpaperUrl.replace(/["\\\r\n]/g, "")}")`
    : "none";

  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--accent", hudPreferences.accent);
    root.style.setProperty("--accent2", hudPreferences.accent2);
    root.style.setProperty("--purple", hudPreferences.accent2);
    root.style.setProperty("--bg", hudPreferences.background);
    root.style.setProperty("--panel", hudPreferences.panel);
    let quickCss = document.getElementById("hud-quick-css") as HTMLStyleElement | null;
    if (!quickCss) {
      quickCss = document.createElement("style");
      quickCss.id = "hud-quick-css";
      document.head.append(quickCss);
    }
    quickCss.textContent = hudPreferences.quickCssEnabled ? hudPreferences.quickCss : "";
  }, [hudPreferences]);

  function toggleSidePanels() {
    setPanelLayout(sidePanelsExpanded ? "compact" : "expanded");
  }

  async function executeCommand(command: string) {
    const raw = command.trim();
    if (raw.toLowerCase() === "help" || raw === "?") {
      setHelpOpen(true);
      return;
    }
    const firstSpace = raw.indexOf(" ");
    const prefix = (firstSpace < 0 ? raw : raw.slice(0, firstSpace)).toLowerCase();
    const argument = firstSpace < 0 ? "" : raw.slice(firstSpace + 1).trim();

    switch (prefix) {
      case "open":
        if (!argument) {
          setNotice("Use: open [app]");
          return;
        }
        try {
          await invoke("launch_app", { appName: argument });
          addActivity("app", `open ${argument}`);
          setNotice(`${argument} iniciado.`);
        } catch (error) {
          setNotice(errorMessage(error));
        }
        return;
      case "dl":
      case "mp3":
        if (!argument) {
          setNotice(`Use: ${prefix} [url]`);
          return;
        }
        await startDownload(argument, prefix === "mp3" ? "mp3" : downloadFormat);
        setActiveModule("downloads");
        return;
      case "img":
        setAiMode("image");
        setActiveModule("ai");
        return;
      case "web":
      case "search":
        requestBrowserNavigation(argument);
        setActiveModule("web");
        return;
      case "play": {
        const track = mediaFiles.find((file) =>
          file.path.toLowerCase() === argument.toLowerCase()
          || file.name.toLowerCase() === argument.toLowerCase(),
        );
        if (track) {
          playTrack(track);
          setActiveModule("media");
        } else {
          setNotice("Arquivo não encontrado na biblioteca. Abra BIBLIOTECA e atualize a lista.");
        }
        return;
      }
      case "kill": {
        if (!argument) {
          setNotice("Use: kill [nome do processo]");
          return;
        }
        try {
          const processes = await invoke<Array<{ pid: number; name: string }>>("list_processes", { sortBy: "memory" });
          const target = processes.find((process) =>
            process.name.toLowerCase().includes(argument.toLowerCase()),
          );
          if (!target) {
            setNotice(`Processo não encontrado: ${argument}`);
            return;
          }
          if (!window.confirm(`Encerrar ${target.name} (PID ${target.pid})? O trabalho não salvo pode ser perdido.`)) return;
          await invoke("kill_process", { pid: target.pid });
          setNotice(`${target.name} (PID ${target.pid}) encerrado.`);
        } catch (error) {
          setNotice(errorMessage(error));
        }
        return;
      }
      case "note":
        if (!argument) {
          setNotice("Use: note [texto]");
          return;
        }
        try {
          localStorage.setItem("hud-vault-initial-tab", "notes");
        } catch (error) {
          setNotice(`Não foi possível preparar a nota: ${errorMessage(error)}`);
        }
        addNote(argument);
        setActiveModule("vault");
        setNotice("Nota rápida criada.");
        return;
      case "exec":
        if (!argument) {
          setNotice("Use: exec [comando PowerShell]");
          return;
        }
        try {
          localStorage.setItem("hud-terminal-pending-command", argument);
          setActiveModule("terminal");
        } catch (error) {
          setNotice(`Não foi possível preparar o terminal: ${errorMessage(error)}`);
        }
        return;
      default:
        if (!chatReady) {
          requestBrowserNavigation(raw);
          setActiveModule("web");
        } else {
          setActiveModule("ai");
          await sendPrompt(raw);
        }
    }
  }

  return (
    <div className={`app-shell${theaterMode ? " theater-mode" : ""}`}>
      <div
        className="wallpaper-layer"
        aria-hidden="true"
        style={{
          backgroundImage: wallpaperImage,
          opacity: hudPreferences.wallpaperOpacity / 100,
          filter: `blur(${hudPreferences.wallpaperBlur}px) brightness(${1 - hudPreferences.wallpaperDarken / 100 * 0.7})`,
        }}
      />
      <TopBar
        sidePanelsExpanded={sidePanelsExpanded}
        onToggleSidePanels={toggleSidePanels}
      />
      <CommandBar
        onExecute={(command) => void executeCommand(command)}
        prefillCommand={prefillCommand}
      />
      <div className={`workspace${sidePanelsExpanded ? "" : " panels-compact"}`}>
        <Sidebar compact={!sidePanelsExpanded} />
        <main className={`main-content${isVisualView ? " main-content-visual" : ""}`}>
          {!isVisualView && (
            <div className="module-heading">
              <div>
                <div className="eyebrow">HUD//OS <span>/</span> {activeModule.toUpperCase()}</div>
                <h1>{moduleTitles[activeModule]}</h1>
              </div>
            </div>
          )}
          {notice && (
            <div className="notice" role="status">
              {notice}
              <button aria-label="Fechar aviso" onClick={() => clearNotice("")}>×</button>
            </div>
          )}
          {activeModule === "ai" && <AiStudio />}
          {activeModule === "downloads" && <Downloader />}
          {activeModule === "apps" && <AppLauncher />}
          {activeModule === "media" && <MediaPlayer />}
          {activeModule === "web" && <WebBrowser />}
          {activeModule === "processes" && <TaskManager />}
          {activeModule === "converter" && <FileConverter />}
          {activeModule === "terminal" && <TerminalMacros />}
          {activeModule === "vault" && <VaultNotes />}
          {activeModule === "settings" && <Settings />}
        </main>
        <RightPanel />
      </div>
      <PersistentPlayer />
      <footer className="statusbar">
        <span><i /> READY</span>
        <span>AI {chatReady ? `${aiSettings.chatProvider.toUpperCase()} CONNECTED` : "SETUP NEEDED"}</span>
        <span>LOCAL SESSION</span>
        <span className="statusbar-right">© HUD//OS — DESKTOP ENVIRONMENT</span>
      </footer>
      {helpOpen && (
        <CommandHelpDialog
          onClose={() => setHelpOpen(false)}
          onChoose={(text) => {
            setPrefillCommand({ text, nonce: Date.now() });
            setHelpOpen(false);
          }}
        />
      )}
    </div>
  );
}

export default function App() {
  return (
    <HudStoreProvider>
      <HudApplication />
    </HudStoreProvider>
  );
}
