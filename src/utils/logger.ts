const RESET = "\x1b[0m";
const BOLD = "\x1b[1m";
const DIM = "\x1b[2m";

export function isAnsiEnabled(): boolean {
  return Boolean(Bun.enableANSIColors && process.stdout.isTTY && !process.env.NO_COLOR);
}

function colorize(cssColor: string, text: string, bold = false): string {
  if (!isAnsiEnabled()) return text;
  const seq = Bun.color(cssColor, "ansi");
  if (!seq) return bold ? `${BOLD}${text}${RESET}` : text;
  return `${bold ? BOLD : ""}${seq}${text}${RESET}`;
}

export const c = {
  bold: (s: string) => (isAnsiEnabled() ? `${BOLD}${s}${RESET}` : s),
  dim: (s: string) => (isAnsiEnabled() ? `${DIM}${s}${RESET}` : s),
  green: (s: string) => colorize("#3fb950", s),
  greenBold: (s: string) => colorize("#3fb950", s, true),
  red: (s: string) => colorize("#f85149", s),
  yellow: (s: string) => colorize("#d29922", s),
  gray: (s: string) => colorize("#8b949e", s),
  blue: (s: string) => colorize("#58a6ff", s),
  cyan: (s: string) => colorize("#39c5cf", s),
  cyanBold: (s: string) => colorize("#39c5cf", s, true),
};

export function write(text: string): void {
  process.stdout.write(text);
}

function timestamp(): string {
  const d = new Date();
  return [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}

function formatLog(scope: string, level: string, cssColor: string, msg: string): string {
  const ts = timestamp();
  const ansiStderr = Boolean(Bun.enableANSIColors && process.stderr.isTTY && !process.env.NO_COLOR);
  const tag = scope ? `[${scope}:${level}]` : `[${level}]`;
  if (!ansiStderr) return `${tag} ${ts} ${msg}\n`;
  const seq = Bun.color(cssColor, "ansi") ?? "";
  const gray = Bun.color("#8b949e", "ansi") ?? "";
  return `${seq}${tag}${RESET} ${gray}${ts}${RESET} ${msg}\n`;
}

export interface ScopedLogger {
  info: (msg: string) => void;
  warn: (msg: string) => void;
  error: (msg: string) => void;
  success: (msg: string) => void;
  cmd: (msg: string) => void;
}

export function createLogger(scope = "SHIP", quiet = false): ScopedLogger {
  const emit = (level: string, color: string, msg: string) => {
    if (quiet) return;
    process.stderr.write(formatLog(scope, level, color, msg));
  };
  return {
    info: (msg) => emit("INFO", "#39c5cf", msg),
    warn: (msg) => emit("WARN", "#d29922", msg),
    error: (msg) => emit("ERROR", "#f85149", msg),
    success: (msg) => emit("OK", "#3fb950", msg),
    cmd: (msg) => emit("CMD", "#58a6ff", msg),
  };
}

export class Spinner {
  private timer: ReturnType<typeof setInterval> | null = null;
  private active = false;

  constructor(private readonly quiet = false) {}

  start(text: string): void {
    if (this.quiet) return;
    this.active = true;
    if (!isAnsiEnabled()) {
      process.stderr.write(`  ... ${text}\n`);
      return;
    }
    const frames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
    let i = 0;
    process.stderr.write(c.cyan(`  ${frames[0]} ${text}`));
    this.timer = setInterval(() => {
      i = (i + 1) % frames.length;
      process.stderr.write(`\r\x1b[2K${c.cyan(`  ${frames[i]} ${text}`)}`);
    }, 80);
    if (typeof this.timer.unref === "function") this.timer.unref();
  }

  stop(ok: boolean, text: string): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.quiet || !this.active) return;
    this.active = false;
    const icon = ok ? c.green("✓") : c.red("✗");
    const prefix = isAnsiEnabled() ? "\r\x1b[2K" : "";
    process.stderr.write(`${prefix}  ${icon} ${text}\n`);
  }
}

export function printStep(num: number, total: number, title: string, quiet = false): void {
  if (quiet) return;
  write(`\n${c.cyanBold(`▶ [STEP ${num}/${total}] ${title}`)}\n`);
  write(`${c.gray(`  ${"─".repeat(52)}`)}\n`);
}
