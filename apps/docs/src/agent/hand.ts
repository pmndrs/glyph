import { promptFor } from './tools.js';

/**
 * The ways a person hands this page to their agent. Each only fills in a prompt; none sends it. The main page and
 * the small page a phone opens from the QR code both draw these.
 */
export interface Way {
  readonly id: string;
  readonly label: string;
  /** What a pointer resting on it is told. */
  readonly hint: string;
  /** A link that opens the harness with the prompt filled in, */
  readonly href?: string;
  /** or words to put on the clipboard. */
  readonly copy?: string;
  /** A second choice, shown only on the small page. */
  readonly second?: boolean;
}

const quoted = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

export function ways(origin: string, session: string): Way[] {
  const prompt = promptFor(origin, session);
  const q = encodeURIComponent(prompt);
  return [
    {
      id: 'claude',
      label: 'Claude',
      hint: 'Open Claude with the prompt filled in',
      href: `https://claude.ai/new?q=${q}`,
    },
    {
      id: 'chatgpt',
      label: 'ChatGPT',
      hint: 'Open ChatGPT with the prompt filled in',
      href: `https://chatgpt.com/?prompt=${q}`,
    },
    {
      id: 'opencode',
      label: 'OpenCode',
      hint: 'Copy a terminal command that starts OpenCode with the prompt',
      copy: `opencode run ${quoted(prompt)}`,
    },
    { id: 'copy', label: 'Copy prompt', hint: 'Copy the prompt for any agent', copy: prompt },
    {
      id: 'claude-desktop',
      label: 'Claude desktop app',
      hint: '',
      href: `claude://claude.ai/new?q=${q}`,
      second: true,
    },
    { id: 'claude-code', label: 'Claude Code in a terminal', hint: '', href: `claude-cli://open?q=${q}`, second: true },
    { id: 'codex', label: 'Codex app', hint: '', href: `codex://new?prompt=${q}`, second: true },
    { id: 'cursor', label: 'Cursor', hint: '', href: `https://cursor.com/link/prompt?text=${q}`, second: true },
  ];
}

/** Line drawings in the page's own hand, not anyone's mark: a spark, a bubble, a prompt, two sheets. 16 by 16. */
export const DRAWN: Record<string, string> = {
  claude: 'M8 1.5v13M1.5 8h13M3.4 3.4l9.2 9.2M12.6 3.4l-9.2 9.2',
  chatgpt: 'M2.5 3.5h11v7.5H7l-3 2.5v-2.5H2.5z',
  opencode: 'M2 3h12v10H2zM4.5 6.5 6.5 8l-2 1.5M8 10h3',
  copy: 'M5.5 5.5h8v8h-8zM3 10.5h-.5v-8h8V3',
};
