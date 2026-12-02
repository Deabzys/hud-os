import { useState, type FormEvent } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import { useHudStore } from "../../store/useHudStore";
import type { AppShortcut } from "../../types";
import { errorMessage } from "../../utils";

const builtinApps = [
  { name: "Steam", command: "steam", icon: "🎮" },
  { name: "Discord", command: "discord", icon: "◉" },
  { name: "Spotify", command: "spotify", icon: "♫" },
  { name: "VS Code", command: "vscode", icon: "⌘" },
  { name: "OBS Studio", command: "obs", icon: "◉" },
  { name: "VLC", command: "vlc", icon: "▶" },
  { name: "Terminal", command: "terminal", icon: "›_" },
];

const emptyShortcut: AppShortcut = { id: "", name: "", icon: "⚡", target: "" };

export default function AppLauncher() {
  const { shortcuts, refreshShortcuts, saveShortcut, deleteShortcut, addActivity, setNotice } = useHudStore();
  const [form, setForm] = useState<AppShortcut>(emptyShortcut);
  const [saving, setSaving] = useState(false);

  async function launch(name: string, label: string) {
    try {
      await invoke("launch_app", { appName: name });
      addActivity("app", `open ${label}`);
      setNotice(`${label} iniciado.`);
    } catch (error) {
      setNotice(errorMessage(error));
    }
  }

  async function selectExecutable() {
    try {
      const selected = await open({
        multiple: false,
        title: "Selecionar aplicativo",
        filters: [{ name: "Aplicativos Windows", extensions: ["exe"] }],
      });
      if (typeof selected === "string") setForm((current) => ({ ...current, target: selected }));
    } catch (error) {
      setNotice(`Falha ao abrir o seletor de arquivos: ${errorMessage(error)}`);
    }
  }

  async function submitShortcut(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form.name.trim() || !form.target.trim()) {
      setNotice("Informe o nome e o caminho do atalho.");
      return;
    }
    setSaving(true);
    try {
      await saveShortcut({ ...form, name: form.name.trim(), target: form.target.trim() });
      setForm(emptyShortcut);
      setNotice("Atalho salvo.");
    } catch (error) {
      setNotice(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="panel">
      <div className="panel-header">
        <span>⌘ APLICATIVOS DISPONÍVEIS</span>
        <button className="text-button" onClick={() => void refreshShortcuts()}>ATUALIZAR ↻</button>
      </div>
      <div className="app-grid">
        {builtinApps.map((app) => (
          <button className="app-card" key={app.command} onClick={() => void launch(app.command, app.name)}>
            <span className="app-icon">{app.icon}</span>
            <strong>{app.name}</strong>
            <small>EXECUTAR ↗</small>
          </button>
        ))}
        {shortcuts.map((shortcut) => (
          <div className="app-card custom-app-card" key={shortcut.id}>
            <button className="app-card-launch" onClick={() => void launch(shortcut.id, shortcut.name)}>
              <span className="app-icon">{shortcut.icon || "⚡"}</span>
              <strong>{shortcut.name}</strong>
              <small>EXECUTAR ↗</small>
            </button>
            <div className="shortcut-actions">
              <button className="text-button" onClick={() => setForm(shortcut)}>EDITAR</button>
              <button className="text-button danger-text" onClick={() => void deleteShortcut(shortcut.id)}>EXCLUIR</button>
            </div>
          </div>
        ))}
      </div>
      <form className="shortcut-form" onSubmit={(event) => void submitShortcut(event)}>
        <div className="mini-title">{form.id ? "EDITAR ATALHO" : "ADICIONAR ATALHO"}</div>
        <div className="shortcut-fields">
          <input
            value={form.name}
            onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))}
            placeholder="Nome"
            maxLength={48}
            aria-label="Nome do atalho"
          />
          <input
            className="icon-field"
            value={form.icon}
            onChange={(event) => setForm((current) => ({ ...current, icon: event.target.value }))}
            placeholder="Ícone"
            maxLength={12}
            aria-label="Ícone do atalho"
          />
          <input
            value={form.target}
            onChange={(event) => setForm((current) => ({ ...current, target: event.target.value }))}
            placeholder="Caminho .exe ou URI (ex.: steam://open/main)"
            aria-label="Caminho ou URI do atalho"
          />
          <button type="button" className="button-secondary" onClick={() => void selectExecutable()}>PROCURAR</button>
          <button className="button-primary" disabled={saving}>{saving ? "SALVANDO..." : "SALVAR +"}</button>
          {form.id && <button type="button" className="button-secondary" onClick={() => setForm(emptyShortcut)}>CANCELAR</button>}
        </div>
      </form>
      <div className="panel-note">Atalhos personalizados são armazenados em um arquivo JSON local do HUD//OS.</div>
    </section>
  );
}
