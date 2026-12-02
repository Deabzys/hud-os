import { useHudStore } from "../../store/useHudStore";
import { formatBytes } from "../../utils";

function Metric({ label, value, percent }: { label: string; value: string; percent: number }) {
  const normalized = Math.max(0, Math.min(percent, 100));
  return (
    <div className="metric">
      <div className="metric-label"><span>{label}</span><b>{value}</b></div>
      <div className="metric-track"><div style={{ width: `${normalized}%` }} /></div>
    </div>
  );
}

export default function RightPanel() {
  const { stats, activities } = useHudStore();
  const memoryPercent = stats?.memoryTotal ? (stats.memoryUsed / stats.memoryTotal) * 100 : 0;
  const diskPercent = stats?.diskTotal ? (stats.diskUsed / stats.diskTotal) * 100 : 0;

  return (
    <aside className="right-panel">
      <div className="right-section">
        <div className="right-heading">TELEMETRIA <span>LIVE</span></div>
        <Metric label="CPU LOAD" value={`${stats?.cpuPercent.toFixed(0) ?? "--"}%`} percent={stats?.cpuPercent ?? 0} />
        <Metric
          label="MEMORY"
          value={stats ? `${formatBytes(stats.memoryUsed)} / ${formatBytes(stats.memoryTotal)}` : "--"}
          percent={memoryPercent}
        />
      </div>
      <div className="right-section">
        <div className="right-heading">DISK USAGE</div>
        <Metric
          label="ALL VOLUMES"
          value={stats ? `${formatBytes(stats.diskUsed)} / ${formatBytes(stats.diskTotal)}` : "--"}
          percent={diskPercent}
        />
        {stats && <div className="disk-free">{formatBytes(Math.max(stats.diskTotal - stats.diskUsed, 0))} LIVRE</div>}
      </div>
      <div className="right-section recent-section">
        <div className="right-heading">SESSION LOG</div>
        {activities.slice(0, 10).map((activity) => (
          <div className="recent-item" key={activity.id}>
            <span>{activity.kind === "ai" ? "✦" : activity.kind === "app" ? "⌘" : "↓"}</span>
            <p>{activity.label}</p>
          </div>
        ))}
        {activities.length === 0 && <p className="empty-recent">Nenhuma atividade registrada.</p>}
      </div>
      <div className="right-footer"><span>HUD//OS</span><span>BUILD 0.1.0</span></div>
    </aside>
  );
}
