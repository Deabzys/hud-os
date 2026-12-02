import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useHudStore } from "../../store/useHudStore";
import type { MemoryOptimizationResult, ProcessInfo } from "../../types";
import { errorMessage } from "../../utils";

type SortMode = "memory" | "cpu";

export default function TaskManager() {
  const { activeModule, setNotice } = useHudStore();
  const [sortMode, setSortMode] = useState<SortMode>("memory");
  const [filter, setFilter] = useState("");
  const [processes, setProcesses] = useState<ProcessInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyPid, setBusyPid] = useState<number | null>(null);
  const [optimizing, setOptimizing] = useState(false);
  const [optimization, setOptimization] = useState<MemoryOptimizationResult | null>(null);

  async function refreshProcesses() {
    setLoading(true);
    try {
      setProcesses(await invoke<ProcessInfo[]>("list_processes", { sortBy: sortMode }));
    } catch (error) {
      setNotice(`Falha ao carregar processos: ${errorMessage(error)}`);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (activeModule !== "processes") return;
    let active = true;
    const refresh = () => {
      if (!active || document.hidden) return;
      void invoke<ProcessInfo[]>("list_processes", { sortBy: sortMode })
        .then((items) => {
          if (active) setProcesses(items);
        })
        .catch((error: unknown) => {
          if (active) setNotice(`Falha ao carregar processos: ${errorMessage(error)}`);
        });
    };
    refresh();
    const timer = window.setInterval(refresh, 3000);
    const onVisibilityChange = () => {
      if (!document.hidden) refresh();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [activeModule, sortMode, setNotice]);

  async function killProcess(process: ProcessInfo) {
    if (!window.confirm(`Encerrar ${process.name} (PID ${process.pid})? O trabalho não salvo pode ser perdido.`)) return;
    setBusyPid(process.pid);
    try {
      await invoke("kill_process", { pid: process.pid });
      setNotice(`${process.name} (PID ${process.pid}) encerrado.`);
      await refreshProcesses();
    } catch (error) {
      setNotice(errorMessage(error));
    } finally {
      setBusyPid(null);
    }
  }

  async function optimizeMemory() {
    setOptimizing(true);
    setOptimization(null);
    try {
      const result = await invoke<MemoryOptimizationResult>("optimize_memory");
      setOptimization(result);
      setNotice(`Working set liberado em ${result.processesCleared} processos não críticos.`);
      await refreshProcesses();
    } catch (error) {
      setNotice(errorMessage(error));
    } finally {
      setOptimizing(false);
    }
  }

  const visibleProcesses = processes.filter((process) =>
    `${process.name} ${process.pid}`.toLowerCase().includes(filter.trim().toLowerCase()),
  );

  return (
    <section className="panel task-manager">
      <div className="panel-header">
        <span>▤ PROCESSOS & SISTEMA</span>
        <div className="task-manager-actions">
          <button className="button-secondary" type="button" disabled={optimizing} onClick={() => void optimizeMemory()}>
            {optimizing ? "OTIMIZANDO..." : "OTIMIZAR RAM / LIMPAR CACHE"}
          </button>
          <button className="button-secondary" type="button" disabled={loading} onClick={() => void refreshProcesses()}>
            ATUALIZAR ↻
          </button>
        </div>
      </div>
      <div className="task-manager-summary">
        <span>PROCESSOS <b>{processes.length}</b></span>
        <span>ATUALIZAÇÃO <b>3 S</b></span>
        {optimization && (
          <span>
            RAM LIVRE <b>{optimization.beforeFreeMb} → {optimization.afterFreeMb} MB</b>
            <small> · {optimization.processesCleared} processos</small>
          </span>
        )}
      </div>
      <div className="task-manager-toolbar">
        <input
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder="Filtrar por nome ou PID..."
          aria-label="Filtrar processos"
        />
        <label>
          ORDENAR POR
          <select value={sortMode} onChange={(event) => setSortMode(event.target.value as SortMode)}>
            <option value="memory">RAM</option>
            <option value="cpu">CPU</option>
          </select>
        </label>
      </div>
      <div className="process-table-wrap">
        <table className="process-table">
          <thead>
            <tr><th>PROCESSO</th><th>PID</th><th>RAM</th><th>CPU</th><th>AÇÃO</th></tr>
          </thead>
          <tbody>
            {visibleProcesses.map((process) => (
              <tr key={process.pid}>
                <td title={process.name}>{process.name}</td>
                <td>{process.pid}</td>
                <td>{process.memoryMb.toLocaleString()} MB</td>
                <td>{process.cpuPercent.toFixed(1)}%</td>
                <td>
                  <button
                    className="text-button danger-text"
                    type="button"
                    disabled={busyPid === process.pid}
                    onClick={() => void killProcess(process)}
                  >
                    {busyPid === process.pid ? "ENCERRANDO..." : "ENCERRAR"}
                  </button>
                </td>
              </tr>
            ))}
            {visibleProcesses.length === 0 && (
              <tr><td className="empty-table" colSpan={5}>{loading ? "LENDO PROCESSOS..." : "NENHUM PROCESSO ENCONTRADO"}</td></tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="panel-note">A limpeza solicita ao Windows que libere páginas de memória em processos não críticos; ela não encerra processos.</div>
    </section>
  );
}
