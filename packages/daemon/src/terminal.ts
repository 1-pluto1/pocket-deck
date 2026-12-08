import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { promisify } from 'node:util';
import type { ChatSession, HotSwitchResponse, TerminalClientMsg } from '@pocket-deck/shared';
import { isPathWithinRoot } from './config.js';

const execFileAsync = promisify(execFile);

export type TerminalAttachRequest = Extract<TerminalClientMsg, { type: 'attach' }>;
export type TerminalBackend = NonNullable<TerminalAttachRequest['backend']>;

const HERDR_AGENT_RE = /^[a-zA-Z0-9:_-]+$/;
const HERDR_SESSION_RE = /^[a-zA-Z0-9:._-]+$/;
const TMUX_SESSION_RE = /^[a-zA-Z0-9._:-]+$/;
const SSH_ALIAS_RE = /^[a-zA-Z0-9._-]+$/;

const PYTHON_PTY_SCRIPT = String.raw`
import base64, errno, fcntl, json, os, pty, select, signal, struct, sys, termios, time

cols = max(10, min(500, int(sys.argv[1])))
rows = max(4, min(200, int(sys.argv[2])))
cmd = sys.argv[3:]

pid, master_fd = pty.fork()
if pid == 0:
    try:
        fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))
    except Exception:
        pass
    try:
        os.execvp(cmd[0], cmd)
    except Exception as e:
        sys.stderr.write(f"execvp failed: {e}\n")
        os._exit(127)

def set_winsize(c, r, notify=True):
    try:
        c = max(10, min(500, int(c)))
        r = max(4, min(200, int(r)))
        fcntl.ioctl(master_fd, termios.TIOCSWINSZ, struct.pack('HHHH', r, c, 0, 0))
        if notify:
            signal_child(signal.SIGWINCH)
    except Exception:
        pass

set_winsize(cols, rows, notify=False)

stop_requested_at = None

def signal_child(sig):
    try:
        os.killpg(pid, sig)
    except Exception:
        try:
            os.kill(pid, sig)
        except Exception:
            pass

def forward_sig(signum, frame):
    global stop_requested_at
    if stop_requested_at is None:
        stop_requested_at = time.monotonic()
    signal_child(signal.SIGHUP)

signal.signal(signal.SIGTERM, forward_sig)
signal.signal(signal.SIGHUP, forward_sig)

stdin_fd = sys.stdin.fileno()
for fd in (master_fd, stdin_fd):
    flags = fcntl.fcntl(fd, fcntl.F_GETFL)
    fcntl.fcntl(fd, fcntl.F_SETFL, flags | os.O_NONBLOCK)

in_buf = bytearray()
write_buf = bytearray()
stdin_closed = False

def emit(obj):
    line = (json.dumps(obj, separators=(',', ':')) + '\n').encode('utf-8')
    sys.stdout.buffer.write(line)
    sys.stdout.buffer.flush()

def exit_code_from_status(status):
    if os.WIFEXITED(status):
        return os.WEXITSTATUS(status)
    if os.WIFSIGNALED(status):
        return 128 + os.WTERMSIG(status)
    return 1

while True:
    rlist = [master_fd]
    if not stdin_closed:
        rlist.append(stdin_fd)
    wlist = [master_fd] if write_buf else []
    try:
        readable, writable, _ = select.select(rlist, wlist, [], 0.2)
    except InterruptedError:
        continue

    if master_fd in writable and write_buf:
        try:
            n = os.write(master_fd, write_buf)
            del write_buf[:n]
        except BlockingIOError:
            pass
        except OSError:
            break

    if stdin_fd in readable:
        try:
            chunk = os.read(stdin_fd, 65536)
        except BlockingIOError:
            chunk = None
        except OSError:
            chunk = b''
        if chunk == b'':
            stdin_closed = True
            if stop_requested_at is None:
                stop_requested_at = time.monotonic()
            signal_child(signal.SIGHUP)
        elif chunk:
            in_buf.extend(chunk)
            while True:
                nl = in_buf.find(b'\n')
                if nl < 0:
                    break
                raw_line = bytes(in_buf[:nl])
                del in_buf[:nl + 1]
                if not raw_line.strip():
                    continue
                try:
                    msg = json.loads(raw_line.decode('utf-8'))
                    t = msg.get('t')
                    if t == 'i':
                        d = msg.get('d', '')
                        if d:
                            write_buf.extend(base64.b64decode(d))
                            try:
                                n = os.write(master_fd, write_buf)
                                del write_buf[:n]
                            except BlockingIOError:
                                pass
                            except OSError:
                                break
                    elif t == 'r':
                        set_winsize(msg.get('c', cols), msg.get('r', rows), notify=True)
                except Exception:
                    pass

    if master_fd in readable:
        try:
            data = os.read(master_fd, 65536)
        except BlockingIOError:
            data = None
        except OSError:
            data = b''
        if data == b'':
            break
        if data:
            emit({'t': 'o', 'd': base64.b64encode(data).decode('ascii')})

    try:
        wpid, status = os.waitpid(pid, os.WNOHANG)
        if wpid == pid:
            while True:
                try:
                    rem = os.read(master_fd, 65536)
                    if not rem:
                        break
                    emit({'t': 'o', 'd': base64.b64encode(rem).decode('ascii')})
                except Exception:
                    break
            emit({'t': 'x', 'c': exit_code_from_status(status)})
            sys.exit(0)
    except ChildProcessError:
        emit({'t': 'x', 'c': 0})
        sys.exit(0)

    if stop_requested_at is not None and (time.monotonic() - stop_requested_at) > 0.3:
        signal_child(signal.SIGTERM)
        if (time.monotonic() - stop_requested_at) > 0.8:
            signal_child(signal.SIGKILL)

try:
    os.close(master_fd)
except Exception:
    pass

code = 0
wait_start = time.monotonic()
while True:
    try:
        wpid, status = os.waitpid(pid, os.WNOHANG)
        if wpid == pid:
            code = exit_code_from_status(status)
            break
    except ChildProcessError:
        code = 0
        break
    elapsed = time.monotonic() - wait_start
    if elapsed > 0.8:
        signal_child(signal.SIGKILL)
    elif elapsed > 0.3:
        signal_child(signal.SIGTERM)
    else:
        signal_child(signal.SIGHUP)
    if elapsed > 2.0:
        code = 137
        break
    time.sleep(0.05)
emit({'t': 'x', 'c': code})
`;

async function resolveBinary(name: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync('which', [name], { timeout: 1500 });
    const found = stdout.trim().split('\n')[0]?.trim();
    return found || undefined;
  } catch {
    return undefined;
  }
}

function sanitizeDimension(raw: unknown, fallback: number, min: number, max: number): number {
  const num = Number(raw);
  const base = Number.isFinite(num) && num > 0 ? Math.floor(num) : fallback;
  return Math.max(min, Math.min(max, base));
}

function validateSafeIdentifier(value: string, re: RegExp, label: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith('-') || !re.test(trimmed)) {
    throw new Error(`Invalid ${label}: ${value}`);
  }
  return trimmed;
}

export interface ResolvedPtyCommand {
  backend: TerminalBackend;
  cmd: string[];
  cwd: string;
  target?: string;
  tmuxSession?: string;
}

export async function resolvePtyCommand(
  req: TerminalAttachRequest,
  defaultCwd: string,
  allowedRoot: string,
): Promise<ResolvedPtyCommand> {
  const requestedCwd = req.cwd ? path.resolve(req.cwd) : path.resolve(defaultCwd);
  if (!isPathWithinRoot(requestedCwd, allowedRoot)) {
    throw new Error(`Working directory is outside allowedRoot: ${requestedCwd}`);
  }
  if (!fs.existsSync(requestedCwd) || !fs.statSync(requestedCwd).isDirectory()) {
    throw new Error(`Working directory does not exist: ${requestedCwd}`);
  }

  const backend: TerminalBackend =
    req.backend ??
    (req.herdrTarget ? 'herdr-agent' : req.sshHost ? 'ssh' : req.tmuxSession ? 'tmux' : 'shell');

  const shell = process.env.SHELL || '/bin/bash';
  const [tmuxBin, herdrBin] = await Promise.all([
    backend === 'tmux' || backend === 'ssh' ? resolveBinary('tmux') : Promise.resolve(undefined),
    backend === 'herdr-agent' || backend === 'herdr-shell' || backend === 'herdr-session'
      ? resolveBinary('herdr')
      : Promise.resolve(undefined),
  ]);

  switch (backend) {
    case 'herdr-agent': {
      const target = validateSafeIdentifier(req.herdrTarget ?? '', HERDR_AGENT_RE, 'herdr agent target');
      if (!herdrBin) {
        throw new Error('herdr CLI is not available on this host');
      }
      return {
        backend,
        cmd: [herdrBin, 'agent', 'attach', target, '--takeover'],
        cwd: requestedCwd,
        target,
      };
    }

    case 'herdr-shell': {
      const target = validateSafeIdentifier(req.herdrTarget ?? '', HERDR_SESSION_RE, 'herdr terminal target');
      if (!herdrBin) {
        throw new Error('herdr CLI is not available on this host');
      }
      return {
        backend,
        cmd: [herdrBin, 'terminal', 'attach', target, '--takeover'],
        cwd: requestedCwd,
        target,
      };
    }

    case 'herdr-session': {
      const target = validateSafeIdentifier(
        req.herdrTarget || 'default',
        HERDR_SESSION_RE,
        'herdr session target',
      );
      if (!herdrBin) {
        throw new Error('herdr CLI is not available on this host');
      }
      return {
        backend,
        cmd: [herdrBin, 'session', 'attach', target],
        cwd: requestedCwd,
        target,
      };
    }

    case 'tmux': {
      const tmuxSession = validateSafeIdentifier(
        req.tmuxSession || 'pocket-deck',
        TMUX_SESSION_RE,
        'tmux session name',
      );
      if (tmuxBin) {
        return {
          backend,
          cmd: [tmuxBin, 'new-session', '-A', '-s', tmuxSession],
          cwd: requestedCwd,
          tmuxSession,
        };
      }
      return {
        backend: 'shell',
        cmd: [shell, '-l'],
        cwd: requestedCwd,
      };
    }

    case 'ssh': {
      const sshHost = validateSafeIdentifier(req.sshHost ?? '', SSH_ALIAS_RE, 'SSH host alias');
      const safeAlias = sshHost.replace(/[^a-zA-Z0-9_-]/g, '_');
      const tmuxSession = `ssh-${safeAlias}`;
      if (tmuxBin) {
        return {
          backend,
          cmd: [tmuxBin, 'new-session', '-A', '-s', tmuxSession, '--', 'ssh', sshHost],
          cwd: requestedCwd,
          target: sshHost,
          tmuxSession,
        };
      }
      return {
        backend,
        cmd: ['ssh', sshHost],
        cwd: requestedCwd,
        target: sshHost,
      };
    }

    case 'shell': {
      const command = req.command?.trim();
      return {
        backend,
        cmd: command ? [shell, '-lc', command] : [shell, '-l'],
        cwd: requestedCwd,
      };
    }

    default: {
      throw new Error(`Unsupported terminal backend: ${String(backend)}`);
    }
  }
}

export interface PtySessionHandlers {
  onOutput: (data: string) => void;
  onExit: (code: number | null) => void;
  onError: (message: string) => void;
}

export class PtySession {
  readonly id: string;
  readonly resolved: ResolvedPtyCommand;
  private proc: ChildProcessWithoutNullStreams;
  private decoder = new StringDecoder('utf8');
  private bridgeStdoutDecoder = new StringDecoder('utf8');
  private bridgeStderrDecoder = new StringDecoder('utf8');
  private stdoutBuf = '';
  private stderrBuf = '';
  private closed = false;
  private exited = false;
  private exitEmitted = false;
  private killTimer: ReturnType<typeof setTimeout> | null = null;

  private constructor(
    id: string,
    resolved: ResolvedPtyCommand,
    proc: ChildProcessWithoutNullStreams,
    private readonly handlers: PtySessionHandlers,
  ) {
    this.id = id;
    this.resolved = resolved;
    this.proc = proc;

    // Prevent unhandled EPIPE errors if input races with child exit
    this.proc.stdin.on('error', () => {});

    this.proc.stdout.on('data', (chunk: Buffer) => {
      this.stdoutBuf += this.bridgeStdoutDecoder.write(chunk);
      while (true) {
        const nl = this.stdoutBuf.indexOf('\n');
        if (nl < 0) break;
        const line = this.stdoutBuf.slice(0, nl).trim();
        this.stdoutBuf = this.stdoutBuf.slice(nl + 1);
        if (!line) continue;
        this.handleBridgeLine(line);
      }
    });

    this.proc.stderr.on('data', (chunk: Buffer) => {
      this.stderrBuf += this.bridgeStderrDecoder.write(chunk);
      if (this.stderrBuf.length > 4096) {
        this.stderrBuf = this.stderrBuf.slice(-4096);
      }
    });

    this.proc.on('error', (err) => {
      if (!this.closed) {
        this.handlers.onError(err.message);
      }
    });

    this.proc.on('exit', () => {
      this.exited = true;
    });

    this.proc.on('close', (code) => {
      this.exited = true;
      if (this.killTimer) {
        clearTimeout(this.killTimer);
        this.killTimer = null;
      }
      const bridgeTail = this.bridgeStdoutDecoder.end();
      if (bridgeTail) {
        this.stdoutBuf += bridgeTail;
      }
      const finalLine = this.stdoutBuf.trim();
      if (finalLine) {
        this.stdoutBuf = '';
        this.handleBridgeLine(finalLine);
      }
      this.stderrBuf += this.bridgeStderrDecoder.end();
      const tail = this.decoder.end();
      if (tail) {
        this.handlers.onOutput(tail);
      }
      if (!this.exitEmitted) {
        this.exitEmitted = true;
        if (code && code !== 0 && this.stderrBuf.trim()) {
          this.handlers.onError(this.stderrBuf.trim());
        }
        this.handlers.onExit(code);
      }
      this.closed = true;
    });
  }

  static async spawn(
    req: TerminalAttachRequest,
    defaultCwd: string,
    allowedRoot: string,
    handlers: PtySessionHandlers,
  ): Promise<PtySession> {
    const resolved = await resolvePtyCommand(req, defaultCwd, allowedRoot);
    const pythonBin = (await resolveBinary('python3')) ?? 'python3';
    const cols = sanitizeDimension(req.cols, 80, 10, 500);
    const rows = sanitizeDimension(req.rows, 24, 4, 200);
    const id = `pty_${crypto.randomBytes(6).toString('hex')}`;

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      TERM: process.env.TERM && process.env.TERM !== 'dumb' ? process.env.TERM : 'xterm-256color',
      COLORTERM: 'truecolor',
    };

    const proc = spawn(
      pythonBin,
      ['-u', '-c', PYTHON_PTY_SCRIPT, String(cols), String(rows), ...resolved.cmd],
      {
        cwd: resolved.cwd,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );

    return new PtySession(id, resolved, proc, handlers);
  }

  private handleBridgeLine(line: string): void {
    try {
      const msg = JSON.parse(line) as { t?: string; d?: string; c?: number };
      if (msg.t === 'o' && typeof msg.d === 'string') {
        const bytes = Buffer.from(msg.d, 'base64');
        const text = this.decoder.write(bytes);
        if (text) {
          this.handlers.onOutput(text);
        }
      } else if (msg.t === 'x') {
        const tail = this.decoder.end();
        if (tail) {
          this.handlers.onOutput(tail);
        }
        if (!this.exitEmitted) {
          this.exitEmitted = true;
          this.handlers.onExit(typeof msg.c === 'number' ? msg.c : null);
        }
      }
    } catch {
      // Ignore malformed bridge line
    }
  }

  writeInput(data: string): void {
    if (this.closed || !this.proc.stdin.writable || !data) return;
    const payload = JSON.stringify({
      t: 'i',
      d: Buffer.from(data, 'utf8').toString('base64'),
    });
    this.proc.stdin.write(`${payload}\n`);
  }

  resize(cols: number, rows: number): void {
    if (this.closed || !this.proc.stdin.writable) return;
    const c = sanitizeDimension(cols, 80, 10, 500);
    const r = sanitizeDimension(rows, 24, 4, 200);
    this.proc.stdin.write(`${JSON.stringify({ t: 'r', c, r })}\n`);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      if (this.proc.stdin.writable) {
        this.proc.stdin.end();
      }
    } catch {
      // Ignore
    }
    try {
      this.proc.kill('SIGTERM');
    } catch {
      // Ignore
    }
    this.killTimer = setTimeout(() => {
      try {
        if (!this.exited) {
          this.proc.kill('SIGKILL');
        }
      } catch {
        // Ignore
      }
    }, 1500);
    this.killTimer.unref();
  }
}

export async function handoffToTmux(session: ChatSession, resumeCommand: string): Promise<HotSwitchResponse> {
  const tmuxBin = await resolveBinary('tmux');
  if (!tmuxBin) {
    throw new Error('tmux is not installed on this server');
  }
  const cwd = path.resolve(session.cwd);
  if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
    throw new Error(`Session working directory does not exist: ${cwd}`);
  }

  const shortId =
    session.id
      .replace(/^s_/, '')
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .slice(0, 16) || 'session';
  const tmuxSession = `pd-${shortId}`;

  try {
    await execFileAsync(tmuxBin, ['kill-session', '-t', tmuxSession], { timeout: 2000 });
  } catch {
    // Session did not already exist
  }

  await execFileAsync(tmuxBin, ['new-session', '-d', '-s', tmuxSession, '-c', cwd, resumeCommand], {
    timeout: 4000,
    env: {
      ...process.env,
      TERM: process.env.TERM && process.env.TERM !== 'dumb' ? process.env.TERM : 'xterm-256color',
    },
  });

  return {
    tmuxSession,
    command: resumeCommand,
    cwd,
    nativeSessionId: session.nativeSessionId,
  };
}
