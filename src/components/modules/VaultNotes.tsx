import { useEffect, useMemo, useState, type FormEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { useHudStore } from "../../store/useHudStore";
import type { ClipboardEntry, QuickNote } from "../../types";
import { errorMessage } from "../../utils";

type VaultTab = "clipboard" | "notes" | "vault";

interface VaultEntry {
  id: string;
  label: string;
  username: string;
  secret: string;
  notes: string;
}

function safeVaultEntries(value: unknown): VaultEntry[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is VaultEntry =>
    typeof item === "object"
    && item !== null
    && typeof (item as VaultEntry).id === "string"
    && typeof (item as VaultEntry).label === "string"
    && typeof (item as VaultEntry).secret === "string",
  );
}

export default function VaultNotes() {
  const {
    clipboardHistory,
    setClipboardPinned,
    removeClipboardEntry,
    clipboardMonitoring,
    setClipboardMonitoring,
    notes,
    addNote,
    updateNote,
    deleteNote,
    startDownload,
    setActiveModule,
    setNotice,
  } = useHudStore();
  const [activeTab, setActiveTab] = useState<VaultTab>(() => {
    try {
      const requested = localStorage.getItem("hud-vault-initial-tab");
      localStorage.removeItem("hud-vault-initial-tab");
      return requested === "notes" ? "notes" : "clipboard";
    } catch {
      return "clipboard";
    }
  });
  const [search, setSearch] = useState("");
  const [noteId, setNoteId] = useState<string | null>(null);
  const [noteTitle, setNoteTitle] = useState("");
  const [noteContent, setNoteContent] = useState("");
  const [noteTags, setNoteTags] = useState("");
  const [vaultExists, setVaultExists] = useState(false);
  const [vaultUnlocked, setVaultUnlocked] = useState(false);
  const [masterPassword, setMasterPassword] = useState("");
  const [vaultEntries, setVaultEntries] = useState<VaultEntry[]>([]);
  const [vaultBusy, setVaultBusy] = useState(false);
  const [entryLabel, setEntryLabel] = useState("");
  const [entryUsername, setEntryUsername] = useState("");
  const [entrySecret, setEntrySecret] = useState("");
  const [entryNotes, setEntryNotes] = useState("");

  useEffect(() => {
    let active = true;
    void invoke<boolean>("vault_exists")
      .then((exists) => {
        if (active) setVaultExists(exists);
      })
      .catch((error: unknown) => {
        if (active) setNotice(`Falha ao consultar o cofre local: ${errorMessage(error)}`);
      });
    return () => {
      active = false;
    };
  }, [setNotice]);

  const visibleClipboard = useMemo(() => clipboardHistory
    .filter((entry) => entry.text.toLowerCase().includes(search.trim().toLowerCase()))
    .sort((left, right) => Number(right.pinned) - Number(left.pinned) || right.createdAt - left.createdAt),
  [clipboardHistory, search]);
  const visibleNotes = useMemo(() => notes.filter((note) =>
    `${note.title} ${note.content} ${note.tags.join(" ")}`.toLowerCase().includes(search.trim().toLowerCase()),
  ), [notes, search]);

  function selectNote(note: QuickNote) {
    setNoteId(note.id);
    setNoteTitle(note.title);
    setNoteContent(note.content);
    setNoteTags(note.tags.join(", "));
  }

  function resetNote() {
    setNoteId(null);
    setNoteTitle("");
    setNoteContent("");
    setNoteTags("");
  }

  function saveNote(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const title = noteTitle.trim() || noteContent.trim().split(/\r?\n/, 1)[0].slice(0, 80) || "Nota rápida";
    const tags = noteTags.split(",").map((tag) => tag.trim()).filter(Boolean).slice(0, 12);
    if (!noteContent.trim()) {
      setNotice("Escreva algum conteúdo antes de salvar a nota.");
      return;
    }
    if (noteId) {
      updateNote({ id: noteId, title, content: noteContent.trim(), tags, updatedAt: Date.now() });
    } else {
      addNote(noteContent.trim(), title, tags);
    }
    setNotice("Nota salva localmente.");
  }

  async function copyClipboardEntry(entry: ClipboardEntry) {
    try {
      await invoke("write_clipboard_text", { text: entry.text });
      setNotice("Texto copiado para o clipboard.");
    } catch (error) {
      setNotice(errorMessage(error));
    }
  }

  async function downloadClipboardLink(entry: ClipboardEntry) {
    try {
      const url = new URL(entry.text.trim());
      if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Somente links HTTP ou HTTPS podem ser enviados ao Downloader.");
      if (await startDownload(url.href)) setActiveModule("downloads");
    } catch (error) {
      setNotice(errorMessage(error));
    }
  }

  async function unlockVault(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!masterPassword) {
      setNotice("Informe a senha mestra.");
      return;
    }
    setVaultBusy(true);
    try {
      const encrypted = await invoke<string | null>("vault_load", { password: masterPassword });
      const entries = encrypted ? safeVaultEntries(JSON.parse(encrypted)) : [];
      setVaultEntries(entries);
      setVaultUnlocked(true);
      setVaultExists(encrypted !== null || vaultExists);
      setNotice(encrypted === null ? "Cofre novo pronto. Adicione um segredo para criar vault.enc." : "Cofre desbloqueado.");
    } catch (error) {
      setNotice(errorMessage(error));
    } finally {
      setVaultBusy(false);
    }
  }

  async function persistVault(nextEntries: VaultEntry[]) {
    if (!masterPassword) return;
    setVaultBusy(true);
    try {
      await invoke("vault_save", {
        password: masterPassword,
        plaintext: JSON.stringify(nextEntries),
      });
      setVaultEntries(nextEntries);
      setVaultExists(true);
      setNotice("Cofre criptografado salvo localmente.");
    } catch (error) {
      setNotice(errorMessage(error));
    } finally {
      setVaultBusy(false);
    }
  }

  async function addVaultEntry(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!entryLabel.trim() || !entrySecret) {
      setNotice("Informe o nome e o segredo.");
      return;
    }
    if (masterPassword.length < 10) {
      setNotice("A senha mestra precisa ter pelo menos 10 caracteres.");
      return;
    }
    const entry: VaultEntry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      label: entryLabel.trim(),
      username: entryUsername.trim(),
      secret: entrySecret,
      notes: entryNotes.trim(),
    };
    await persistVault([entry, ...vaultEntries]);
    setEntryLabel("");
    setEntryUsername("");
    setEntrySecret("");
    setEntryNotes("");
  }

  function lockVault() {
    setVaultUnlocked(false);
    setVaultEntries([]);
    setMasterPassword("");
    setEntrySecret("");
  }

  async function copySecret(secret: string) {
    try {
      await invoke("write_secret_clipboard_text", { text: secret });
      setNotice("Segredo copiado. O clipboard será limpo em 20 segundos se não for alterado antes.");
    } catch (error) {
      setNotice(errorMessage(error));
    }
  }

  return (
    <section className="panel vault-notes-panel">
      <div className="panel-header">
        <span>▣ COFRE PORTÁTIL & NOTAS</span>
        <span className="subtle">DADOS LOCAIS · SEM ENVIO AUTOMÁTICO</span>
      </div>
      <nav className="vault-tabs" aria-label="Ferramentas de produtividade">
        <button className={activeTab === "clipboard" ? "active" : ""} onClick={() => setActiveTab("clipboard")}>CLIPBOARD · {clipboardHistory.length}</button>
        <button className={activeTab === "notes" ? "active" : ""} onClick={() => setActiveTab("notes")}>NOTAS · {notes.length}</button>
        <button className={activeTab === "vault" ? "active" : ""} onClick={() => setActiveTab("vault")}>COFRE {vaultExists ? "· BLOQUEADO" : "· NOVO"}</button>
      </nav>

      {activeTab !== "vault" && (
        <div className="vault-search-row">
          <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Buscar textos, notas ou tags..." aria-label="Buscar no clipboard e nas notas" />
          {activeTab === "notes" && <button className="button-secondary" type="button" onClick={resetNote}>NOVA NOTA +</button>}
        </div>
      )}

      {activeTab === "clipboard" && (
        <div className="clipboard-content">
          <div className="clipboard-monitor-control">
            <label className="toggle-row">
              <input type="checkbox" checked={clipboardMonitoring} onChange={(event) => setClipboardMonitoring(event.target.checked)} />
              <span>MONITORAR TEXTO COPIADO EM SEGUNDO PLANO</span>
            </label>
            <small>Desligado por padrão. Quando ativado, captura texto/links localmente; não captura imagens nem envia conteúdo à nuvem.</small>
          </div>
          <div className="clipboard-list">
            {visibleClipboard.map((entry) => (
              <article className="clipboard-entry" key={entry.id}>
                <p>{entry.text}</p>
                <div className="clipboard-entry-actions">
                  <small>{new Date(entry.createdAt).toLocaleString()}</small>
                  <button className="text-button" type="button" onClick={() => void copyClipboardEntry(entry)}>COPIAR</button>
                  {/^https?:\/\//i.test(entry.text.trim()) && <button className="text-button" type="button" onClick={() => void downloadClipboardLink(entry)}>BAIXAR ↗</button>}
                  <button className="text-button" type="button" onClick={() => setClipboardPinned(entry.id, !entry.pinned)}>{entry.pinned ? "DESFIXAR" : "FIXAR ☆"}</button>
                  <button className="text-button danger-text" type="button" onClick={() => removeClipboardEntry(entry.id)}>REMOVER</button>
                </div>
              </article>
            ))}
            {visibleClipboard.length === 0 && <p className="vault-empty">Sem itens no histórico de clipboard.</p>}
          </div>
        </div>
      )}

      {activeTab === "notes" && (
        <div className="notes-workspace">
          <aside className="notes-list">
            {visibleNotes.map((note) => (
              <button className={note.id === noteId ? "selected" : ""} key={note.id} onClick={() => selectNote(note)}>
                <strong>{note.title}</strong>
                <small>{note.tags.map((tag) => `#${tag}`).join(" ") || new Date(note.updatedAt).toLocaleDateString()}</small>
              </button>
            ))}
            {visibleNotes.length === 0 && <p className="vault-empty">Nenhuma nota encontrada.</p>}
          </aside>
          <div className="note-editor">
            <form onSubmit={saveNote}>
              <input value={noteTitle} onChange={(event) => setNoteTitle(event.target.value)} placeholder="Título da nota" aria-label="Título da nota" maxLength={100} />
              <input value={noteTags} onChange={(event) => setNoteTags(event.target.value)} placeholder="Tags separadas por vírgula" aria-label="Tags da nota" />
              <textarea value={noteContent} onChange={(event) => setNoteContent(event.target.value)} placeholder="Escreva em Markdown..." aria-label="Conteúdo Markdown da nota" rows={10} />
              <div className="note-actions">
                <button className="button-primary" type="submit">SALVAR NOTA</button>
                {noteId && <button className="button-secondary danger-button" type="button" onClick={() => { deleteNote(noteId); resetNote(); }}>EXCLUIR</button>}
              </div>
            </form>
            <div className="note-preview">
              <span className="eyebrow">PREVIEW MARKDOWN</span>
              <div className="markdown-body"><ReactMarkdown remarkPlugins={[remarkGfm]}>{noteContent || "_Preview da nota_"}</ReactMarkdown></div>
            </div>
          </div>
        </div>
      )}

      {activeTab === "vault" && (
        <div className="vault-content">
          {!vaultUnlocked ? (
            <form className="vault-unlock" onSubmit={(event) => void unlockVault(event)}>
              <div className="vault-lock-glyph">▣</div>
              <h2>{vaultExists ? "DESBLOQUEAR COFRE" : "CRIAR COFRE LOCAL"}</h2>
              <p>Segredos são criptografados com AES-256-GCM e uma chave derivada por PBKDF2-SHA256. A senha mestra não é armazenada; não há recuperação se ela for perdida.</p>
              <label htmlFor="vault-master-password">SENHA MESTRA</label>
              <input id="vault-master-password" type="password" autoComplete="new-password" value={masterPassword} onChange={(event) => setMasterPassword(event.target.value)} placeholder="Mínimo de 10 caracteres para criar" />
              <button className="button-primary" type="submit" disabled={vaultBusy}>{vaultBusy ? "ABRINDO..." : "DESBLOQUEAR / CRIAR"}</button>
            </form>
          ) : (
            <>
              <div className="vault-unlocked-header">
                <span>COFRE DESBLOQUEADO · {vaultEntries.length} SEGREDOS</span>
                <button className="button-secondary" type="button" onClick={lockVault}>TRANCAR COFRE</button>
              </div>
              <form className="vault-entry-form" onSubmit={(event) => void addVaultEntry(event)}>
                <input value={entryLabel} onChange={(event) => setEntryLabel(event.target.value)} placeholder="Nome do segredo" aria-label="Nome do segredo" maxLength={80} />
                <input value={entryUsername} onChange={(event) => setEntryUsername(event.target.value)} placeholder="Usuário ou identificador (opcional)" aria-label="Usuário ou identificador" maxLength={120} />
                <input type="password" value={entrySecret} onChange={(event) => setEntrySecret(event.target.value)} placeholder="Senha, chave ou token" aria-label="Segredo" />
                <textarea value={entryNotes} onChange={(event) => setEntryNotes(event.target.value)} placeholder="Notas opcionais" aria-label="Notas do segredo" rows={2} />
                <button className="button-primary" type="submit" disabled={vaultBusy}>CRIPTOGRAFAR E SALVAR</button>
              </form>
              <div className="vault-entry-list">
                {vaultEntries.map((entry) => (
                  <article className="vault-entry" key={entry.id}>
                    <div><strong>{entry.label}</strong><small>{entry.username || "Sem usuário"}{entry.notes ? ` · ${entry.notes}` : ""}</small></div>
                    <div className="vault-entry-actions">
                      <button className="button-secondary" type="button" onClick={() => void copySecret(entry.secret)}>COPIAR SEGREDO · LIMPAR EM 20 S</button>
                      <button className="text-button danger-text" type="button" disabled={vaultBusy} onClick={() => void persistVault(vaultEntries.filter((item) => item.id !== entry.id))}>EXCLUIR</button>
                    </div>
                  </article>
                ))}
              </div>
            </>
          )}
        </div>
      )}
      <div className="panel-note">O Clipboard History fica desligado até você ativá-lo. O cofre usa arquivo vault.enc no diretório local de configuração do aplicativo.</div>
    </section>
  );
}
