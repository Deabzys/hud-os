import { invoke } from "@tauri-apps/api/core";
import { useHudStore } from "../../store/useHudStore";
import { playClick } from "../../services/sfxService";
import { errorMessage } from "../../utils";
import type { ModuleId } from "../../types";

const navigation: Array<{ id: ModuleId; icon: string; label: string }> = [
  { id: "ai", icon: "✦", label: "IA" },
  { id: "downloads", icon: "↓", label: "DOWNLOADS" },
  { id: "apps", icon: "⌘", label: "APLICATIVOS" },
  { id: "media", icon: "♫", label: "BIBLIOTECA" },
  { id: "web", icon: "◎", label: "NAVEGADOR" },
  { id: "processes", icon: "▤", label: "PROCESSOS & SISTEMA" },
  { id: "converter", icon: "⇄", label: "CONVERSOR" },
  { id: "terminal", icon: ">_", label: "TERMINAL & MACROS" },
  { id: "vault", icon: "▣", label: "COFRE & NOTAS" },
];

export default function Sidebar({ compact }: { compact: boolean }) {
  const { activeModule, setActiveModule, downloads, refreshMedia, setNotice } = useHudStore();

  function openModule(module: ModuleId) {
    playClick();
    setActiveModule(module);
    if (module === "media") void refreshMedia();
  }

  async function openCreatorProfile() {
    playClick();
    try {
      await invoke("open_creator_profile");
    } catch (error) {
      setNotice(errorMessage(error));
    }
  }

  return (
    <aside className={`sidebar${compact ? " is-compact" : ""}`}>
      <div className="side-label">MENU</div>
      {navigation.map((item) => (
        <button
          className={`nav-item ${activeModule === item.id ? "active" : ""}`}
          key={item.id}
          aria-label={item.label}
          title={compact ? item.label : undefined}
          onClick={() => openModule(item.id)}
        >
          <span className="nav-icon">{item.icon}</span>
          <span className="nav-label">{item.label}</span>
          {item.id === "downloads" && downloads.length > 0 && <small>{downloads.length}</small>}
        </button>
      ))}
      <div className="side-divider" />
      <button
        className={`nav-item ${activeModule === "settings" ? "active" : ""}`}
        aria-label="CONFIGURAÇÕES"
        title={compact ? "CONFIGURAÇÕES" : undefined}
        onClick={() => openModule("settings")}
      >
        <span className="nav-icon">⚙</span>
        <span className="nav-label">CONFIGURAÇÕES</span>
      </button>
      <button
        className="sidebar-about"
        type="button"
        title="Abrir GitHub de Deabzys"
        aria-label="Abrir GitHub de Deabzys"
        onClick={() => void openCreatorProfile()}
      >
        <span aria-hidden="true">↗</span>
        <span className="sidebar-about-label">GITHUB · DEABZYS</span>
      </button>
      <div className="sidebar-foot">
        <span className="online-indicator" />
        <span className="sidebar-status-label">HUD//OS ONLINE</span>
      </div>
    </aside>
  );
}
