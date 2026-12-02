import { useEffect, useRef, useState, type FormEvent } from "react";
import { playCommand } from "../../services/sfxService";

interface CommandBarProps {
  onExecute: (command: string) => void;
  prefillCommand: { text: string; nonce: number } | null;
}

export default function CommandBar({ onExecute, prefillCommand }: CommandBarProps) {
  const [command, setCommand] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!prefillCommand) return;
    setCommand(prefillCommand.text);
    inputRef.current?.focus();
  }, [prefillCommand]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = command.trim();
    if (!value) return;
    setCommand("");
    playCommand();
    onExecute(value);
  }

  return (
    <form className="command-bar" onSubmit={submit}>
      <span className="prompt-mark">❯</span>
      <input
        ref={inputRef}
        autoComplete="off"
        value={command}
        onChange={(event) => setCommand(event.target.value)}
        placeholder="help  ·  open steam  ·  dl [url]  ·  note [texto]  ·  exec [PowerShell]"
        spellCheck={false}
        aria-label="Comando global"
      />
      <kbd>ENTER</kbd>
    </form>
  );
}
