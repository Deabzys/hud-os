import { useEffect, useRef, useState, type FormEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useHudStore } from "../../store/useHudStore";
import type { ProcessInfo, SavedMacro } from "../../types";
import { errorMessage } from "../../utils";

interface ShellOutputEvent {
  id: string;
  stream: string;
  text: string;
}

interface ShellCompleteEvent {
  id: string;
  exitCode: number | null;
  timedOut: boolean;
}

function readMacros(): SavedMacro[] {
  try {
    const stored = localStorage.getItem("hud-terminal-macros");
    const parsed: unknown = stored ? JSON.parse(stored) : [];
    return Array.isArray(parsed) ? parsed as SavedMacro[] : [];
  } catch {
    return [];
  }
}

export default function TerminalMacros() {
  const { setNotice } = useHudStore();
  const [command, setCommand] = useState("");
  const [output, setOutput] = useState<string[]>([]);
  const [runningIds, setRunningIds] = useState<string[]>([]);
  const [macros, setMacros] = useState<SavedMacro[]>(readMacros);
  const [macroName, setMacroName] = useState("");
  const [macroSteps, setMacroSteps] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [listenersReady, setListenersReady] = useState(false);
  const completedEvents = useRef(new Map<string, ShellCompleteEvent>());
  const completionWaiters = useRef(new Map<string, (event: ShellCompleteEvent) => void>());

  useEffect(() => {
    let active = true;
    let stopOutput: (() => void) | undefined;
    let stopComplete: (() => void) | undefined;
    void (async () => {
      try {
        stopOutput = await listen<ShellOutputEvent>("shell-output", ({ payload }) => {
          if (!active) return;
          setOutput((current) => [
            ...current,
            `[${payload.stream === "stderr" ? "ERR" : "OUT"}] ${payload.text}`,
          ].slice(-300));
        });
        stopComplete = await listen<ShellCompleteEvent>("shell-complete", ({ payload }) => {
          if (!active) return;
          setRunningIds((current) => current.filter((id) => id !== payload.id));
          completedEvents.current.set(payload.id, payload);
          const resolve = completionWaiters.current.get(payload.id);
          if (resolve) {
            completionWaiters.current.delete(payload.id);
            completedEvents.current.delete(payload.id);
            resolve(payload);
          }
          setOutput((current) => [
            ...current,
            payload.timedOut
              ? `[SYS] Processo ${payload.id} excedeu 120 segundos.`
              : `[SYS] Processo ${payload.id} terminou com código ${payload.exitCode ?? "desconhecido"}.`,
          ].slice(-300));
        });
        if (active) setListenersReady(true);
      } catch (error) {
        if (active) setNotice(`Falha ao iniciar o terminal integrado: ${errorMessage(error)}`);
      }
    })();
    return () => {
      active = false;
      stopOutput?.();
      stopComplete?.();
      completionWaiters.current.clear();
    };
  }, [setNotice]);

  useEffect(() => {
    try {
      localStorage.setItem("hud-terminal-macros", JSON.stringify(macros));
    } catch (error) {
      setNotice(`Falha ao salvar macros localmente: ${errorMessage(error)}`);
    }
  }, [macros, setNotice]);

  async function startShell(text: string, waitForCompletion: boolean): Promise<ShellCompleteEvent | null> {
    const trimmed = text.trim();
    if (!trimmed) return null;
    try {
      const id = await invoke<string>("run_shell_command", { command: trimmed });
      setRunningIds((current) => current.includes(id) ? current : [...current, id]);
      setOutput((current) => [...current, `[PS] ${trimmed}`, `[SYS] Iniciado: ${id}`].slice(-300));
      if (!waitForCompletion) return null;
      const completed = completedEvents.current.get(id);
      if (completed) {
        completedEvents.current.delete(id);
        return completed;
      }
      return await new Promise<ShellCompleteEvent>((resolve) => {
        completionWaiters.current.set(id, resolve);
      });
    } catch (error) {
      const message = errorMessage(error);
      setOutput((current) => [...current, `[ERR] ${message}`].slice(-300));
      setNotice(message);
      throw error;
    }
  }

  useEffect(() => {
    if (!listenersReady) return;
    let pending = "";
    try {
      pending = localStorage.getItem("hud-terminal-pending-command") ?? "";
      localStorage.removeItem("hud-terminal-pending-command");
    } catch (error) {
      setNotice(`Não foi possível ler o comando pendente: ${errorMessage(error)}`);
    }
    if (pending) {
      setCommand(pending);
      void startShell(pending, false);
    }
  }, [listenersReady]);

  async function submitCommand(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = command.trim();
    if (!value) return;
    setCommand("");
    await startShell(value, false);
  }

  function saveMacro(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = macroName.trim();
    const steps = macroSteps.split(/\r?\n/).map((step) => step.trim()).filter(Boolean);
    if (!name || steps.length === 0) {
      setNotice("Informe um nome e pelo menos uma etapa para salvar a macro.");
      return;
    }
    if (steps.some((step) => !/^(open|url|shell|kill)\s*:\s*.+/i.test(step))) {
      setNotice("Cada etapa deve começar com open:, url:, shell: ou kill:.");
      return;
    }
    const macro: SavedMacro = {
      id: editingId ?? `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name,
      steps,
      updatedAt: Date.now(),
    };
    setMacros((current) => editingId
      ? current.map((item) => item.id === editingId ? macro : item)
      : [macro, ...current],
    );
    setMacroName("");
    setMacroSteps("");
    setEditingId(null);
    setNotice("Macro salva localmente.");
  }

  async function executeMacro(macro: SavedMacro) {
    if (macro.steps.some((step) => /^(kill|shell)\s*:/i.test(step))
      && !window.confirm(`A macro "${macro.name}" contém ações de sistema (PowerShell/processos). Executar mesmo assim?`)) return;
    setOutput((current) => [...current, `[MACRO] ${macro.name} iniciada.`].slice(-300));
    try {
      for (const step of macro.steps) {
        const [rawType, ...rawValue] = step.split(":");
        const type = rawType.trim().toLowerCase();
        const value = rawValue.join(":").trim();
        if (type === "open") {
          await invoke("launch_app", { appName: value });
        } else if (type === "url") {
          await invoke("open_external_url", { url: value });
        } else if (type === "shell") {
          const result = await startShell(value, true);
          if (!result) {
            throw new Error("A etapa PowerShell não retornou um estado de conclusão.");
          }
          if (result.timedOut || (result.exitCode !== null && result.exitCode !== 0)) {
            throw new Error(`A etapa PowerShell terminou com código ${result.exitCode ?? "desconhecido"}.`);
          }
        } else if (type === "kill") {
          const processes = await invoke<ProcessInfo[]>("list_processes", { sortBy: "memory" });
          const target = processes.find((process) =>
            process.name.toLowerCase() === value.toLowerCase()
            || process.name.replace(/\.exe$/i, "").toLowerCase() === value.toLowerCase(),
          );
          if (!target) throw new Error(`Processo não encontrado: ${value}`);
          await invoke("kill_process", { pid: target.pid });
        }
      }
      setNotice(`Macro "${macro.name}" concluída.`);
    } catch (error) {
      setNotice(`Macro interrompida: ${errorMessage(error)}`);
    }
  }

  function editMacro(macro: SavedMacro) {
    setEditingId(macro.id);
    setMacroName(macro.name);
    setMacroSteps(macro.steps.join("\n"));
  }

  return (
    <div className="terminal-macros-grid">
      <section className="panel terminal-panel">
        <div className="panel-header">
          <span>&gt;_ TERMINAL POWERSHELL</span>
          <span className="subtle">{runningIds.length ? `${runningIds.length} PROCESSO(S) ATIVO(S)` : "LOCAL · SEM ELEVAÇÃO"}</span>
        </div>
        <div className="terminal-warning">
          Comandos PowerShell são executados na conta atual do Windows e podem alterar o sistema. Timeout de 120 s; saída limitada a 1 MB.
        </div>
        <div className="terminal-output" role="log" aria-live="polite">
          {output.length === 0 && <span className="terminal-muted">Saída e erros dos comandos aparecerão aqui.</span>}
          {output.map((line, index) => <div key={`${index}-${line}`} className={line.startsWith("[ERR]") ? "terminal-error" : ""}>{line}</div>)}
        </div>
        <form className="terminal-command-form" onSubmit={(event) => void submitCommand(event)}>
          <span>PS &gt;</span>
          <input value={command} onChange={(event) => setCommand(event.target.value)} placeholder="Get-Process | Sort-Object CPU -Descending | Select-Object -First 10" aria-label="Comando PowerShell" />
          <button className="button-primary" type="submit" disabled={!listenersReady}>EXECUTAR</button>
        </form>
      </section>

      <section className="panel macros-panel">
        <div className="panel-header"><span>⌘ MACROS & WORKFLOWS</span><span className="subtle">{macros.length} ROTINAS</span></div>
        <div className="macro-list">
          {macros.map((macro) => (
            <article className="macro-card" key={macro.id}>
              <div><strong>{macro.name}</strong><small>{macro.steps.length} etapas · {macro.steps.join(" → ")}</small></div>
              <div className="macro-actions">
                <button className="button-primary" type="button" onClick={() => void executeMacro(macro)}>EXECUTAR</button>
                <button className="text-button" type="button" onClick={() => editMacro(macro)}>EDITAR</button>
                <button className="text-button danger-text" type="button" onClick={() => setMacros((current) => current.filter((item) => item.id !== macro.id))}>EXCLUIR</button>
              </div>
            </article>
          ))}
          {macros.length === 0 && <p className="terminal-muted">Crie rotinas para iniciar aplicativos, abrir URLs, executar PowerShell ou encerrar processos.</p>}
        </div>
        <form className="macro-form" onSubmit={saveMacro}>
          <h2>{editingId ? "EDITAR MACRO" : "NOVA MACRO"}</h2>
          <input value={macroName} onChange={(event) => setMacroName(event.target.value)} placeholder="Nome da rotina (ex.: Modo Dev)" aria-label="Nome da macro" maxLength={60} />
          <textarea
            value={macroSteps}
            onChange={(event) => setMacroSteps(event.target.value)}
            placeholder={"Uma etapa por linha:\nopen: VS Code\nurl: https://github.com\nshell: Get-Date"}
            aria-label="Etapas da macro"
            rows={5}
          />
          <small>Etapas aceitas: <code>open:</code>, <code>url:</code>, <code>shell:</code>, <code>kill:</code>. Shell e kill são ações locais com efeitos reais.</small>
          <div className="macro-actions">
            <button className="button-primary" type="submit">SALVAR MACRO</button>
            {editingId && <button className="button-secondary" type="button" onClick={() => { setEditingId(null); setMacroName(""); setMacroSteps(""); }}>CANCELAR</button>}
          </div>
        </form>
      </section>
    </div>
  );
}
