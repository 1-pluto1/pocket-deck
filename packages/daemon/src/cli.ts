#!/usr/bin/env node
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import QRCode from 'qrcode';
import { getConfigPath, loadConfig, saveConfig } from './config.js';
import { resolveWebDistDir } from './server/static.js';
import { buildPairingInfo, createPocketDeckServer } from './server.js';
import { getServerInfo } from './system.js';
import { DAEMON_VERSION } from './version.js';

const execFileAsync = promisify(execFile);

interface CliFlags {
  port?: number;
  host?: string;
  name?: string;
  cwd?: string;
  allowedRoot?: string;
  token?: string;
  stdin?: boolean;
  positional?: string;
  version?: boolean;
  help?: boolean;
}

function printHelp(): void {
  console.log(`PocketDeck Daemon CLI v${DAEMON_VERSION}

Usage:
  pocket-deck [start] [options]        Start HTTP/WS daemon and print pairing QR
  pocket-deck token                    Print Bearer auth token / password
  pocket-deck set-password [password]  Set custom login password (min 8 chars, or --stdin)
  pocket-deck set-name <alias>         Set custom machine alias (shown in app instead of IP)
  pocket-deck qr [options]             Print pairing URLs and terminal QR code
  pocket-deck doctor [options]         Inspect engines, Herdr, Tailscale, tmux, and notifications

Options:
  --port, -p <port>             Listen port (default: 8787)
  --host, -H <host>             Listen host (default: 0.0.0.0)
  --name, -n <alias>            Machine display alias (persisted in config.json)
  --cwd, -C <dir>               Default workspace directory
  --allowed-root <dir>          Root directory allowed for workspace browsing/API
  --token <token>               Override Bearer auth token
  --stdin                       Read password from stdin (for set-password)
  --version, -v                 Show PocketDeck version
  --help, -h                    Show this help message
`);
}

function parseArgs(argv: string[]): { command: string; flags: CliFlags } {
  const args = [...argv];
  let command = 'start';
  if (args[0] && !args[0].startsWith('-')) {
    command = args.shift()!;
  }

  const flags: CliFlags = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    const next = () => {
      i += 1;
      const val = args[i];
      if (val === undefined) {
        throw new Error(`Missing value for flag ${arg}`);
      }
      return val;
    };

    if (arg === '--help' || arg === '-h') {
      flags.help = true;
    } else if (arg === '--version' || arg === '-v') {
      flags.version = true;
    } else if (arg === '--port' || arg === '-p') {
      const parsed = Number(next());
      if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
        throw new Error(`Invalid port number`);
      }
      flags.port = parsed;
    } else if (arg === '--host' || arg === '-H') {
      flags.host = next();
    } else if (arg === '--name' || arg === '-n') {
      flags.name = next();
    } else if (arg === '--cwd' || arg === '-C') {
      flags.cwd = next();
    } else if (arg === '--allowed-root') {
      flags.allowedRoot = next();
    } else if (arg === '--token') {
      flags.token = next();
    } else if (arg === '--stdin') {
      flags.stdin = true;
    } else if (!arg.startsWith('-') && !flags.positional) {
      flags.positional = arg;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  return { command, flags };
}

function loadConfigWithFlags(flags: CliFlags) {
  return loadConfig({
    host: flags.host,
    port: flags.port,
    nodeName: flags.name,
    defaultCwd: flags.cwd,
    allowedRoot: flags.allowedRoot,
    authToken: flags.token,
  });
}

async function checkCommand(bin: string, args: string[]): Promise<{ ok: boolean; version?: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, { timeout: 2000 });
    return {
      ok: true,
      version: (stdout || stderr).trim().split('\n')[0],
    };
  } catch {
    return { ok: false };
  }
}

async function printPairingBanner(config: ReturnType<typeof loadConfig>, port: number): Promise<void> {
  const pairing = await buildPairingInfo(config, port);
  const terminalQr = await QRCode.toString(pairing.pairingUri, {
    type: 'terminal',
    small: true,
  });

  console.log('');
  console.log('=== PocketDeck Daemon ===');
  console.log(
    `Alias / Host:      ${pairing.alias ? `${pairing.alias} (${pairing.hostname})` : pairing.hostname}`,
  );
  console.log(`Local URL:         ${pairing.localUrl}`);
  console.log(`Tailscale IP URL:  ${pairing.tailscaleIpUrl ?? '(unavailable)'}`);
  console.log(`Tailscale DNS URL: ${pairing.tailscaleDnsUrl ?? '(unavailable)'}`);
  console.log(`Default CWD:       ${config.defaultCwd}`);
  console.log(`Allowed Root:      ${config.allowedRoot}`);
  console.log(`Bearer Token:      ${config.authToken}`);
  console.log(`Pairing URI:       ${pairing.pairingUri}`);
  console.log('');
  console.log(terminalQr);
}

async function runDoctor(flags: CliFlags): Promise<void> {
  const config = loadConfigWithFlags(flags);
  const [info, pyCheck, gitCheck, tmuxCheck] = await Promise.all([
    getServerInfo(config.defaultCwd, config.allowedRoot),
    checkCommand('python3', ['--version']),
    checkCommand('git', ['--version']),
    checkCommand('tmux', ['-V']),
  ]);

  const webDist = resolveWebDistDir();

  console.log(`=== PocketDeck Doctor (v${DAEMON_VERSION}) ===`);
  console.log(`Node.js:      ${process.version} (${info.platform}/${info.arch})`);
  console.log(`Config File:  ${getConfigPath()}`);
  console.log(`Data Dir:     ${config.dataDir}`);
  console.log(`Default CWD:  ${config.defaultCwd}`);
  console.log(`Allowed Root: ${config.allowedRoot}`);
  console.log(
    `Web UI Dist:  ${webDist ? `OK (${webDist})` : 'MISSING (run pnpm --filter @pocket-deck/web build)'}`,
  );
  console.log(
    `python3 PTY:  ${pyCheck.ok ? `OK (${pyCheck.version})` : 'MISSING (required for PTY bridge)'}`,
  );
  console.log(`git:          ${gitCheck.ok ? `OK (${gitCheck.version})` : 'MISSING'}`);
  console.log(
    `tmux:         ${tmuxCheck.ok ? `OK (${tmuxCheck.version}, ${info.system.tmuxSessions.length} sessions)` : 'MISSING (terminal falls back to shell)'}`,
  );
  console.log('');
  console.log('Agent Engines:');
  for (const eng of info.engines) {
    const detail = eng.version && eng.path ? `${eng.version} (${eng.path})` : eng.version || eng.path || '';
    console.log(`  - ${eng.id.padEnd(9)} ${eng.available ? 'OK     ' : 'MISSING'} ${detail}`);
  }
  console.log('');
  console.log(
    `Herdr:        ${info.herdr.available ? (info.herdr.running ? `RUNNING (${info.herdr.agents.length} agents, ${info.herdr.workspaces.length} workspaces)` : 'INSTALLED (server not running)') : 'NOT INSTALLED'}`,
  );
  console.log(
    `Tailscale:    ${info.tailscale.available ? (info.tailscale.online ? `ONLINE (${info.tailscale.selfIp || 'no-ip'} / ${info.tailscale.dnsName || 'no-dns'}, ${info.tailscale.peers.length} peers)` : 'OFFLINE') : 'NOT INSTALLED'}`,
  );
  console.log(
    `SSH Hosts:    ${info.sshHosts.length > 0 ? info.sshHosts.map((h) => h.alias).join(', ') : '(none found in ~/.ssh/config)'}`,
  );

  const channels: string[] = [];
  if (config.notify.ntfyUrl && config.notify.ntfyTopic) channels.push('ntfy');
  if (config.notify.serverChanKey) channels.push('serverchan');
  if (config.notify.webhookUrl) channels.push('webhook');
  console.log(`Notify:       ${channels.length > 0 ? channels.join(', ') : '(no channels configured)'}`);
}

export async function runCli(argv: string[] = process.argv.slice(2)): Promise<void> {
  const { command, flags } = parseArgs(argv);
  if (flags.version || command === 'version') {
    console.log(DAEMON_VERSION);
    return;
  }
  if (flags.help || command === 'help') {
    printHelp();
    return;
  }

  if (command === 'token') {
    const config = loadConfigWithFlags(flags);
    console.log(config.authToken);
    return;
  }

  if (command === 'set-password') {
    let nextPassword = flags.positional?.trim() || '';
    if (flags.stdin) {
      const chunks: Buffer[] = [];
      for await (const chunk of process.stdin) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      nextPassword = Buffer.concat(chunks).toString('utf8').trim();
    }
    if (!nextPassword) {
      throw new Error('Provide a password: pocket-deck set-password <password> (or --stdin)');
    }
    if (nextPassword.length < 8) {
      throw new Error('Password must be at least 8 characters long for security.');
    }
    const config = loadConfigWithFlags(flags);
    config.authToken = nextPassword;
    saveConfig(config);
    console.log('Password updated in', getConfigPath());
    console.log('Restart the PocketDeck daemon to apply the new password.');
    return;
  }

  if (command === 'set-name') {
    const nextAlias = (flags.positional || flags.name || '').trim();
    if (!nextAlias || nextAlias.length > 48) {
      throw new Error('Provide an alias (1-48 chars): pocket-deck set-name <alias>');
    }
    const config = loadConfigWithFlags(flags);
    config.nodeName = nextAlias;
    saveConfig(config);
    console.log(`Node alias updated to "${nextAlias}" in`, getConfigPath());
    return;
  }

  if (command === 'qr') {
    const config = loadConfigWithFlags(flags);
    await printPairingBanner(config, config.port);
    return;
  }

  if (command === 'doctor') {
    await runDoctor(flags);
    return;
  }

  if (command === 'start') {
    const config = loadConfigWithFlags(flags);
    const handle = createPocketDeckServer(config);
    const { port, host } = await handle.start();
    console.log(`PocketDeck daemon listening on http://${host}:${port}`);
    await printPairingBanner(config, port);

    let shuttingDown = false;
    const shutdown = async (signal: string) => {
      if (shuttingDown) return;
      shuttingDown = true;
      console.log(`\nReceived ${signal}, shutting down PocketDeck daemon...`);
      await handle.close();
      process.exit(0);
    };

    process.on('SIGINT', () => void shutdown('SIGINT'));
    process.on('SIGTERM', () => void shutdown('SIGTERM'));
    return;
  }

  throw new Error(`Unknown command: ${command}`);
}

export function isCliEntrypoint(entry: string | undefined, moduleUrl: string): boolean {
  if (!entry) return false;
  const selfPath = fileURLToPath(moduleUrl);
  try {
    return fs.realpathSync(entry) === fs.realpathSync(selfPath);
  } catch {
    return path.resolve(entry) === selfPath;
  }
}

/* v8 ignore start */
if (isCliEntrypoint(process.argv[1], import.meta.url)) {
  runCli(process.argv.slice(2)).catch((err) => {
    console.error(`Error: ${(err as Error).message}`);
    process.exit(1);
  });
}
/* v8 ignore stop */
