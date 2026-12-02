const examples = [
  { command: "open steam", description: "Inicia um aplicativo ou atalho cadastrado." },
  { command: "dl https://exemplo.com/video", description: "Baixa usando o formato selecionado." },
  { command: "mp3 https://exemplo.com/video", description: "Baixa e extrai áudio em MP3." },
  { command: "img", description: "Abre o gerador oficial Perchance." },
  { command: "web https://example.com", description: "Abre o endereço no navegador integrado." },
  { command: "play arquivo.mp4", description: "Procura e reproduz mídia da biblioteca." },
  { command: "kill chrome", description: "Pede confirmação e encerra uma correspondência do processo." },
  { command: "note Revisar o projeto amanhã", description: "Cria uma nota rápida local." },
  { command: "exec Get-Process | Select-Object -First 5", description: "Executa PowerShell local sem elevação." },
  { command: "help", description: "Mostra esta lista." },
];

export default function CommandHelpDialog({
  onClose,
  onChoose,
}: {
  onClose: () => void;
  onChoose: (command: string) => void;
}) {
  return (
    <div className="dialog-scrim" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <section className="command-help-dialog" role="dialog" aria-modal="true" aria-labelledby="command-help-title">
        <div className="panel-header">
          <span id="command-help-title">&gt;_ COMANDOS DO HUD//OS</span>
          <button className="text-button" type="button" aria-label="Fechar ajuda" onClick={onClose}>FECHAR ×</button>
        </div>
        <div className="command-help-list">
          {examples.map((item) => (
            <button type="button" key={item.command} onClick={() => onChoose(item.command)}>
              <code>{item.command}</code>
              <span>{item.description}</span>
            </button>
          ))}
        </div>
        <div className="panel-note">Clique em um exemplo para preencher a Omni-bar; ele não será executado automaticamente.</div>
      </section>
    </div>
  );
}
