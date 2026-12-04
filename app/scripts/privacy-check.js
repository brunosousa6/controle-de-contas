#!/usr/bin/env node
'use strict';
// Verificação de privacidade (3.6): falha se o Git (ou a árvore de arquivos) contiver dados pessoais ou segredos.
// Imprime SÓ "REGRA caminho" (nunca o conteúdo encontrado). Uso: node scripts/privacy-check.js [--root <pasta>]  |  npm run privacy-check
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

// Regras por caminho (relativo à raiz do repositório, com "/").
const PATH_RULES = [
  ['banco-sqlite', (p) => /\.(sqlite3?|db)(-wal|-shm|-journal)?$/i.test(p)],
  ['dado-financeiro-fora-de-fixtures', (p) => /\.(ofx|csv|pdf|qif|xlsx?)$/i.test(p) && !/^app\/test\/fixtures\//.test(p)],
  ['env', (p) => { const b = path.posix.basename(p); return (b === '.env' || b.startsWith('.env.')) && b !== '.env.example'; }],
  ['semente-pessoal', (p) => path.posix.basename(p) === 'seed.local.js'],
  ['testes-locais', (p) => /(^|\/)test\/local\//.test(p)],
  ['pasta-de-dados', (p) => /(^|\/)(Dados Base|backups|trabalho)\//.test(p)],
  ['backup-criptografado', (p) => /\.ccbk$/i.test(p)],
  ['log', (p) => /\.log$/i.test(p)],
];
// Regras por conteúdo (texto, até 1 MB). Padrões escritos de modo a não casar com o próprio código deste arquivo.
const KEY_BEGIN = '-----BEGIN ';
const CONTENT_RULES = [
  ['segredo:chave-privada', (t) => t.includes(KEY_BEGIN) && /-----BEGIN (RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY( BLOCK)?-----/.test(t)],
  ['segredo:token-github', (t) => /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/.test(t) || /\bgithub_pat_[A-Za-z0-9_]{30,}\b/.test(t)],
  ['segredo:token-aws', (t) => /\b(AKIA|ASIA)[0-9A-Z]{16}\b/.test(t)],
  ['segredo:token-api', (t) => /\bsk-[A-Za-z0-9_-]{24,}\b/.test(t) || /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/.test(t) || /\bAIza[0-9A-Za-z_-]{35}\b/.test(t)],
  ['segredo:jwt', (t) => /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/.test(t)],
  ['segredo:credencial-inicial', (t) => /^[ \t]*(pass_user_admin|user_admin)[ \t]*=[ \t]*["']?(?!seu_|sua_|troque|exemplo|changeme|<)[^\s"'#]{3,}/im.test(t)],
  ['segredo:atribuicao', (t) => /\b(password|passwd|secret|api[_-]?key|access[_-]?token)\b\s*[:=]\s*["'][A-Za-z0-9+/_=-]{20,}["']/i.test(t)],
  ['pessoal:cpf-valido', (t) => cpfsIn(t)],
];
function cpfOk(d) {
  if (d.length !== 11 || /^(\d)\1+$/.test(d)) return false;
  const dv = (n) => { let s = 0; for (let i = 0; i < n; i++) s += +d[i] * (n + 1 - i); const r = (s * 10) % 11; return r === 10 ? 0 : r; };
  return dv(9) === +d[9] && dv(10) === +d[10];
}
function cpfsIn(t) { for (const m of t.matchAll(/\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g)) if (cpfOk(m[0].replace(/\D/g, ''))) return true; return false; }

// Núcleo puro: files = caminhos relativos; read(p) devolve Buffer|null. Resultado: [{ rule, file }].
function scan(files, read, { maxBytes = 1024 * 1024 } = {}) {
  const out = [];
  for (const raw of files) {
    const f = raw.replace(/\\/g, '/');
    for (const [rule, test] of PATH_RULES) if (test(f)) out.push({ rule, file: f });
    if (f === 'app/scripts/privacy-check.js') continue; // contém os padrões como código
    if (/\.(png|jpe?g|webp|ico|gif|pdf|sqlite3?|ccbk|woff2?)$/i.test(f)) continue;
    let buf = null; try { buf = read(f); } catch { buf = null; }
    if (!buf || buf.length > maxBytes || buf.includes(0)) continue; // ausente, grande ou binário
    const text = buf.toString('utf8');
    for (const [rule, test] of CONTENT_RULES) if (test(text)) out.push({ rule, file: f });
  }
  return out;
}

function listFiles(root) {
  try { // tracked + novos não ignorados (cobre arquivos criados e ainda não adicionados)
    const top = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const rel = path.relative(top, root).replace(/\\/g, '/');
    const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: top, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 }).toString('utf8').split('\0').filter(Boolean);
    const dels = new Set(execFileSync('git', ['ls-files', '-z', '--deleted'], { cwd: top, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 }).toString('utf8').split('\0').filter(Boolean));
    const files = out.filter((f) => !dels.has(f)); // caminhos relativos ao topo do repositório
    return { files, base: top, mode: 'git', rel };
  } catch {
    const files = []; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.name === '.git' || e.name === 'node_modules') continue; const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else files.push(path.relative(root, p).replace(/\\/g, '/')); } };
    walk(root); return { files, base: root, mode: 'arquivos', rel: '' };
  }
}

function main(argv) {
  const i = argv.indexOf('--root'); const root = path.resolve(i >= 0 ? argv[i + 1] : path.join(__dirname, '..', '..'));
  const { files, base, mode } = listFiles(root);
  const bad = scan(files, (f) => fs.readFileSync(path.join(base, f)));
  if (mode !== 'git') console.log('Aviso: não é um repositório Git; verificando todos os arquivos da pasta.');
  for (const b of bad) console.log(`${b.rule} ${b.file}`);
  console.log(bad.length ? `privacy-check: ${bad.length} problema(s) em ${files.length} arquivos.` : `privacy-check: ok (${files.length} arquivos verificados).`);
  return bad.length ? 1 : 0;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));
module.exports = { scan, cpfOk, PATH_RULES, CONTENT_RULES };
