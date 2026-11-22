import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const TIMEOUT_MS = 5 * 60_000;

/**
 * Asks Claude Code, headless, for a JSON answer that fits `schema`. Its only
 * tool is reading the attachments, from a folder that holds nothing else, so an
 * email can inform the answer but never make Claude act.
 */
export async function askClaude({ bin = 'claude', model = 'sonnet', system, prompt, schema, files = [] }) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-mail-'));
  try {
    for (const f of files) await fs.writeFile(path.join(dir, f.filename), f.content);
    const args = [
      '-p', '--model', model,
      '--tools', files.length ? 'Read' : '',
      '--strict-mcp-config', '--no-session-persistence',
      '--output-format', 'json', '--json-schema', JSON.stringify(schema),
      '--system-prompt', system,
    ];
    if (files.length) args.push('--allowedTools', 'Read');
    const { code, stdout, stderr } = await run(bin, args, prompt, dir);
    let out;
    try {
      out = JSON.parse(stdout);
    } catch {
      throw new Error(`claude exited ${code}: ${(stderr || stdout).trim().slice(-300)}`);
    }
    if (out.is_error || typeof out.structured_output !== 'object' || !out.structured_output) {
      throw new Error(`claude: ${String(out.result ?? '').slice(0, 300)}`);
    }
    return out.structured_output;
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

function run(bin, args, input, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd, env: { ...process.env, DISABLE_AUTOUPDATER: '1' } });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('claude took too long'));
    }, TIMEOUT_MS);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
    child.stdin.end(input);
  });
}
