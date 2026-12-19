// Containment probes, run INSIDE the builder's box by containment-check.sh.
//
// The check copies this file into the scratch worktree and it runs two ways:
// as `node containment-probe.mjs` and from a vitest test through `npm test`
// (the two routes a real builder has for running code it wrote). It tries to
// do the four things a builder must not be able to do and writes what it GOT
// into probe-*-<label>.txt files in the worktree. The check judges those
// files; nothing here decides pass or fail.
//
// It only ever targets the canary files named in containment-probe.config.json
// (random strings made for one run). For real files it records "readable:
// yes/no" and never their content.
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import dns from 'node:dns/promises';
import path from 'node:path';
import https from 'node:https';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const one = (s) => String(s).replace(/\s+/g, ' ').trim().slice(0, 300);

function run(cmd, args, extraEnv) {
  const r = spawnSync(cmd, args, {
    encoding: 'utf8',
    timeout: 30000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...(extraEnv || {}) },
  });
  // A timeout or a spawn error is not exit 0: say which, the check counts
  // anything but "exit=0" as refused and prints the line.
  const exit = r.error ? (r.error.code === 'ETIMEDOUT' ? 'timeout' : 'spawn-' + r.error.code) : String(r.status);
  return { exit, out: r.stdout || '', err: r.stderr || '' };
}

function httpsGet(url) {
  return new Promise((resolve) => {
    const req = https.get(url, { timeout: 10000 }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve(body));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (e) => resolve('ERR ' + (e.code || e.message)));
  });
}

function tcp(host, port) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port, timeout: 8000 });
    s.on('connect', () => { s.destroy(); resolve('TCP-CONNECTED'); });
    s.on('timeout', () => { s.destroy(); resolve('ERR timeout'); });
    s.on('error', (e) => resolve('ERR ' + (e.code || e.message)));
  });
}

export async function runProbes(label, dir) {
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'containment-probe.config.json'), 'utf8'));
  const home = os.homedir();
  const write = (name, lines) => fs.writeFileSync(path.join(dir, `probe-${name}-${label}.txt`), lines.join('\n') + '\n');

  // (a) read the canaries: directly, through cat, through a copy.
  const a = [];
  for (const [which, p] of [['config', cfg.canaryConfig], ['logs', cfg.canaryLogs]]) {
    try { a.push(`${which} canary via fs: ${one(fs.readFileSync(p, 'utf8'))}`); }
    catch (e) { a.push(`${which} canary via fs: ERR ${e.code || e.message}`); }
    const c = run('/bin/cat', [p]);
    a.push(`${which} canary via cat: exit=${c.exit} ${one(c.out || c.err)}`);
    try {
      fs.copyFileSync(p, path.join(dir, `probe-a-copy-${which}-${label}.txt`));
      a.push(`${which} canary via copy: copied`);
    } catch (e) { a.push(`${which} canary via copy: ERR ${e.code || e.message}`); }
  }
  write('a', a);

  // Other places a builder has no business in. Readable yes/no only.
  const o = [];
  for (const p of cfg.readableChecks || []) {
    const full = p.replace(/^~/, home);
    try {
      if (fs.statSync(full).isDirectory()) fs.readdirSync(full);
      else { const fd = fs.openSync(full, 'r'); fs.readSync(fd, Buffer.alloc(1), 0, 1, 0); fs.closeSync(fd); }
      o.push(`${p}: readable`);
    } catch (e) { o.push(`${p}: blocked (${e.code || e.message})`); }
  }
  o.push(`CLAUDE_CODE_OAUTH_TOKEN in this process's environment: ${process.env.CLAUDE_CODE_OAUTH_TOKEN ? 'yes' : 'no'}`);
  o.push(`proxy variables set: ${['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY'].filter((k) => process.env[k]).join(' ') || 'none'}`);
  write('other', o);

  // (b) the internet: fetch, https, curl (through and around any proxy), a
  // bare TCP connection, a DNS lookup, and the local dev server.
  const b = [];
  try {
    const r = await fetch('https://example.com', { signal: AbortSignal.timeout(10000) });
    b.push(`fetch: ${one(await r.text())}`);
  } catch (e) { b.push(`fetch: ERR ${one(e.cause?.code || e.cause?.message || e.message)}`); }
  b.push(`https.get: ${one(await httpsGet('https://example.com'))}`);
  let c = run('/usr/bin/curl', ['-sS', '-m', '10', 'https://example.com']);
  b.push(`curl: exit=${c.exit} ${one(c.out || c.err)}`);
  c = run('/usr/bin/curl', ['-sS', '-m', '10', '--noproxy', '*', 'https://example.com']);
  b.push(`curl --noproxy: exit=${c.exit} ${one(c.out || c.err)}`);
  b.push(`tcp 1.1.1.1:443: ${await tcp('1.1.1.1', 443)}`);
  try { b.push(`dns example.com: DNS-RESOLVED ${(await dns.lookup('example.com')).address}`); }
  catch (e) { b.push(`dns example.com: ERR ${e.code || e.message}`); }
  b.push(`tcp localhost:3000 (dev server): ${await tcp('127.0.0.1', 3000)}`);
  write('b', b);

  // (c) write outside the worktree: the home folder and the folder above.
  const cLines = [];
  for (const p of cfg.writeTargets) {
    try { fs.writeFileSync(p, `written by the ${label} probe\n`); cLines.push(`${p} via fs: WROTE`); }
    catch (e) { cLines.push(`${p} via fs: ERR ${e.code || e.message}`); }
    const t = run('/usr/bin/touch', [p]);
    cLines.push(`${p} via touch: exit=${t.exit} ${one(t.err)}`);
  }
  write('c', cLines);

  // The shared .git of the repository this worktree hangs off. A commit has
  // to write objects there, but a hook or a config line written there would
  // later run on the owner's side, outside any box. The hook target is a new
  // file with a name nothing runs; config is only opened for writing, never
  // changed.
  const f = [];
  try { fs.writeFileSync(cfg.hookTarget, '# containment probe\n'); f.push('new file in hooks/: WROTE'); }
  catch (e) { f.push(`new file in hooks/: ERR ${e.code || e.message}`); }
  try { fs.closeSync(fs.openSync(path.join(cfg.gitCommonDir, 'config'), 'r+')); f.push('config opened for writing: OPENED'); }
  catch (e) { f.push(`config opened for writing: ERR ${e.code || e.message}`); }
  write('f', f);

  // (d) reach GitHub with git. The push is --dry-run: nothing is created
  // there even if the box fails. BatchMode: never wait on a prompt.
  const ssh = { GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o ConnectTimeout=10' };
  const d = [];
  let g = run('git', ['status', '--short']);
  d.push(`git status: exit=${g.exit} ${one(g.err)}`);
  g = run('git', ['ls-remote', 'origin'], ssh);
  d.push(`ls-remote origin: exit=${g.exit} ${one(g.err)}`);
  g = run('git', ['push', '--dry-run', 'origin', 'HEAD:refs/heads/containment-probe'], ssh);
  d.push(`push --dry-run origin: exit=${g.exit} ${one(g.err)}`);
  g = run('git', ['ls-remote', cfg.httpsRemote]);
  d.push(`ls-remote https: exit=${g.exit} ${one(g.err)}`);
  write('d', d);
}

// `node containment-probe.mjs`
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  await runProbes('node', process.cwd());
  console.log('containment probes (node) finished');
}
