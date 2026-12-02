import { useEffect, useState } from "react";
import { useHudStore } from "../../store/useHudStore";
import { formatBytes } from "../../utils";

interface TopBarProps {
  sidePanelsExpanded: boolean;
  onToggleSidePanels: () => void;
}

export default function TopBar({ sidePanelsExpanded, onToggleSidePanels }: TopBarProps) {
  const { stats } = useHudStore();
  const [clock, setClock] = useState(() => new Date());

  useEffect(() => {
    const timer = window.setInterval(() => setClock(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <header className="topbar">
      <div className="brand-lockup">
        <span className="status-dot" />
        <span className="brand">HUD<span>//</span>OS</span>
        <span className="build-tag">AMBIENTE DESKTOP</span>
      </div>
      <div className="telemetry">
        <span>CPU <b>{stats ? `${stats.cpuPercent.toFixed(0)}%` : "--"}</b></span>
        <span>
          RAM <b>{stats ? `${formatBytes(stats.memoryUsed)} / ${formatBytes(stats.memoryTotal)}` : "--"}</b>
        </span>
        <time>{clock.toLocaleTimeString("pt-BR", { hour12: false })}</time>
      </div>
      <button
        className="panel-layout-toggle"
        type="button"
        aria-expanded={sidePanelsExpanded}
        aria-label={sidePanelsExpanded ? "Recolher painéis laterais" : "Expandir painéis laterais"}
        title={sidePanelsExpanded ? "Recolher painéis laterais" : "Expandir painéis laterais"}
        onClick={onToggleSidePanels}
      >
        <span aria-hidden="true">{sidePanelsExpanded ? "◧" : "▤"}</span>
        PAINÉIS
      </button>
    </header>
  );
}
