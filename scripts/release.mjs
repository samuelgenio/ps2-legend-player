#!/usr/bin/env node
// Gera uma versão nova do app Android: aumenta a versão, gera o .aab assinado, confere a chave,
// monta as notas, faz o commit com tag e (se houver credencial) envia para o teste interno da
// Play Store. Configuração por app em release.config.json. Guia: RELEASE_AUTOMATION.md.
//
//   npm run release -- patch            1.0.9 -> 1.0.10
//   npm run release -- minor            1.0.9 -> 1.1.0
//   npm run release -- 2.0.0            versão exata
//   flags: --dry-run  --yes  --no-upload  --any-branch  --config=outro.json
//
// Sem npm (ex.: Player): node scripts/release.mjs patch

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';

const root = process.cwd();
const args = process.argv.slice(2);
const flag = name => args.includes(`--${name}`);
const bump = args.find(a => !a.startsWith('--'));
const DRY = flag('dry-run');
const YES = flag('yes');
const isWin = process.platform === 'win32';

const configArg = args.find(a => a.startsWith('--config='));
const configPath = join(root, configArg ? configArg.slice('--config='.length) : 'release.config.json');
if (!existsSync(configPath)) fail('release.config.json não encontrado. Rode o comando na raiz do projeto.');
const cfg = JSON.parse(readFileSync(configPath, 'utf8'));
cfg.prebuild ??= [];
cfg.tagPrefix ??= 'v';
// Onde fica a versão: no build.gradle (versionCode/versionName) ou num .properties (chaves próprias).
cfg.version ??= { file: cfg.gradleFile, format: 'gradle' };
const p = rel => resolve(root, rel);

if (!bump) fail('Informe patch, minor, major ou uma versão (ex.: npm run release -- patch).');

// ---------------------------------------------------------------------------------- utilidades

function fail(msg) {
  console.error(`\n✖ ${msg}`);
  process.exit(1);
}

function step(msg) {
  console.log(`\n▶ ${msg}`);
}

function run(cmd, opts = {}) {
  const r = spawnSync(cmd, { shell: true, stdio: opts.capture ? 'pipe' : 'inherit', cwd: opts.cwd ?? root, env: { ...process.env, ...opts.env }, encoding: 'utf8' });
  if (r.status !== 0 && !opts.allowFail) {
    if (opts.capture) console.error(r.stdout, r.stderr);
    throw new Error(`Falhou: ${cmd}`);
  }
  return opts.capture ? (r.stdout ?? '').trimEnd() : '';
}

const git = (a, allowFail = false) => run(`git ${a}`, { capture: true, allowFail });
const gradlew = task => run(`"${join(p(cfg.androidDir), isWin ? 'gradlew.bat' : 'gradlew')}" ${task}`, { cwd: p(cfg.androidDir) });

function readProps(file) {
  const out = {};
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([^#=\s]+)\s*=\s*(.*)$/);
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}

async function confirm(question) {
  if (YES) return true;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question(`${question} [s/N] `)).trim().toLowerCase();
  rl.close();
  return answer === 's' || answer === 'sim' || answer === 'y';
}

// ------------------------------------------------------------------------------------ versão

/** major×10000 + minor×100 + patch: 1.0.10 -> 10010. Sempre maior que o esquema antigo (109). */
const codeFor = ([ma, mi, pa]) => ma * 10000 + mi * 100 + pa;

function nextVersion(current, kind) {
  const [ma, mi, pa] = current.split('.').map(Number);
  if (kind === 'major') return [ma + 1, 0, 0];
  if (kind === 'minor') return [ma, mi + 1, 0];
  if (kind === 'patch') return [ma, mi, pa + 1];
  if (/^\d+\.\d+\.\d+$/.test(kind)) return kind.split('.').map(Number);
  fail(`Versão inválida: ${kind}`);
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function readVersion(text) {
  const v = cfg.version;
  if (v.format === 'properties') {
    const name = text.match(new RegExp(`^${escapeRe(v.nameKey)}=(.+)$`, 'm'))?.[1]?.trim();
    const code = Number(text.match(new RegExp(`^${escapeRe(v.codeKey)}=(\\d+)`, 'm'))?.[1]);
    return { name, code };
  }
  return {
    name: text.match(/versionName\s+"([^"]+)"/)?.[1],
    code: Number(text.match(/versionCode\s+(\d+)/)?.[1]),
  };
}

function writeVersion(text, name, code) {
  const v = cfg.version;
  if (v.format === 'properties') {
    return text
      .replace(new RegExp(`^${escapeRe(v.nameKey)}=[^\\r\\n]*`, 'm'), `${v.nameKey}=${name}`)
      .replace(new RegExp(`^${escapeRe(v.codeKey)}=[^\\r\\n]*`, 'm'), `${v.codeKey}=${code}`);
  }
  return text
    .replace(/versionCode\s+\d+/, `versionCode ${code}`)
    .replace(/versionName\s+"[^"]+"/, `versionName "${name}"`);
}

// ----------------------------------------------------------------------------- assinatura

function sha256Of(output) {
  const m = output.match(/SHA256:\s*([0-9A-F:]+)/i);
  return m ? m[1].toUpperCase() : null;
}

function verifySignature() {
  const props = readProps(p(cfg.keystoreProperties));
  const keystore = resolve(p(cfg.androidDir), props.storeFile);
  const expected = sha256Of(run(`keytool -list -v -keystore "${keystore}" -alias ${props.keyAlias} -storepass:env RELEASE_STORE_PASS`, {
    capture: true, env: { RELEASE_STORE_PASS: props.storePassword },
  }));
  const printed = run(`keytool -printcert -jarfile "${p(cfg.aab)}"`, { capture: true });
  const actual = sha256Of(printed);
  if (!expected) fail('Não consegui ler a impressão digital da chave de release.');
  if (!actual) fail('O .aab não está assinado.');
  if (/CN=Android Debug/i.test(printed)) fail(`O .aab foi assinado com a chave de DEBUG. Confira ${cfg.keystoreProperties}.`);
  if (actual !== expected) fail(`O .aab foi assinado com outra chave.\n  esperado: ${expected}\n  obtido:   ${actual}`);
  return actual;
}

// ------------------------------------------------------------------------------------- notas

function commitsSinceLastRelease() {
  const lastTag = git(`describe --tags --abbrev=0 --match "${cfg.tagPrefix}*"`, true);
  // Primeira versão: desde notesBaseRef (num fork, a branch de origem) ou os últimos 30 commits.
  const range = lastTag ? `${lastTag}..HEAD` : cfg.notesBaseRef ? `${cfg.notesBaseRef}..HEAD` : '-30';
  const log = git(`log ${range} --no-merges --pretty=format:%s`);
  return { lastTag, commits: log ? log.split('\n').filter(Boolean) : [] };
}

// ------------------------------------------------------------------------------------- fluxo

async function main() {
  console.log(`Release ${cfg.appName}${DRY ? ' (simulação: nada será commitado nem enviado)' : ''}`);

  step('Conferindo o git');
  const branch = git('rev-parse --abbrev-ref HEAD');
  if (!flag('any-branch') && !cfg.releaseBranches.includes(branch)) {
    fail(`Você está na branch "${branch}". Releases saem de: ${cfg.releaseBranches.join(', ')}. Use --any-branch para forçar.`);
  }
  const dirty = git('status --porcelain').split('\n').filter(Boolean)
    .map(l => l.slice(3).replace(/^"|"$/g, ''))
    .filter(f => !cfg.ignoreDirty.some(prefix => f.startsWith(prefix)));
  if (dirty.length && !DRY) fail(`Há mudanças sem commit:\n  ${dirty.join('\n  ')}`);
  if (dirty.length) console.log(`  (simulação: ignorando mudanças sem commit: ${dirty.join(', ')})`);

  for (const file of [cfg.keystoreProperties]) {
    if (!existsSync(p(file))) fail(`Arquivo de assinatura não encontrado: ${file}`);
  }

  step('Calculando a versão');
  const gradlePath = p(cfg.version.file);
  const gradleOriginal = readFileSync(gradlePath, 'utf8');
  const { name: curName, code: curCode } = readVersion(gradleOriginal);
  if (!curName || !curCode) fail(`Não achei a versão atual em ${cfg.version.file}.`);
  const parts = nextVersion(curName, bump);
  const name = parts.join('.');
  const code = codeFor(parts);
  if (code <= curCode) fail(`O novo versionCode (${code}) precisa ser maior que o atual (${curCode}).`);
  const tag = `${cfg.tagPrefix}${name}`;
  if (git(`tag -l ${tag}`)) fail(`A tag ${tag} já existe.`);
  console.log(`  ${curName} (${curCode})  →  ${name} (${code})`);

  step('Montando as notas da versão');
  const { lastTag, commits } = commitsSinceLastRelease();
  const notesPath = p(join(cfg.notesDir, `${tag}.md`));
  const playNotesPath = p(cfg.playNotesFile);
  const playNotesOriginal = existsSync(playNotesPath) ? readFileSync(playNotesPath, 'utf8') : null;
  // Pastas que a simulação cria e precisa apagar no fim.
  const createdDirs = [p(cfg.notesDir), p(cfg.playNotesFile.split('/release-notes/')[0])].filter(d => !existsSync(d));
  const notes = [
    `# ${cfg.appName} ${name} (${code})`,
    '',
    `Commits desde ${lastTag || 'o início do histórico recente'}:`,
    '',
    ...commits.map(c => `- ${c}`),
    '',
  ].join('\n');
  mkdirSync(dirname(notesPath), { recursive: true });
  writeFileSync(notesPath, notes);
  mkdirSync(dirname(playNotesPath), { recursive: true });
  if (playNotesOriginal === null) writeFileSync(playNotesPath, 'Melhorias e correções.\n');
  console.log(`  Histórico técnico: ${cfg.notesDir}/${tag}.md (${commits.length} commits)`);
  console.log(`  Texto da Play Store ("O que há de novo", até 500 caracteres): ${cfg.playNotesFile}`);
  if (!DRY && !(await confirm('Revise o texto da Play Store agora. Continuar?'))) fail('Cancelado.');
  const playNotes = readFileSync(playNotesPath, 'utf8');
  if (playNotes.length > 500) fail(`O texto da Play Store tem ${playNotes.length} caracteres (máximo 500).`);

  const restore = () => {
    writeFileSync(gradlePath, gradleOriginal);
    if (DRY) {
      rmSync(notesPath, { force: true });
      if (playNotesOriginal === null) rmSync(playNotesPath, { force: true }); else writeFileSync(playNotesPath, playNotesOriginal);
      for (const dir of createdDirs) rmSync(dir, { recursive: true, force: true });
    }
  };

  writeFileSync(gradlePath, writeVersion(gradleOriginal, name, code));

  let fingerprint;
  try {
    step('Gerando o app');
    for (const cmd of cfg.prebuild) run(cmd);
    gradlew(`${cfg.bundleTask} --console=plain`);
    if (!existsSync(p(cfg.aab))) throw new Error(`O .aab não foi gerado em ${cfg.aab}.`);

    step('Conferindo a assinatura');
    fingerprint = verifySignature();
    console.log(`  Assinado com a chave de release (SHA-256 ${fingerprint.slice(0, 23)}…)`);
  } catch (error) {
    restore();
    fail(`${error.message}\n  A versão em ${cfg.version.file} foi restaurada.`);
  }

  if (DRY) {
    restore();
    console.log(`\n✔ Simulação concluída. O .aab ${name} (${code}) está em ${cfg.aab}.`);
    console.log('  A versão e as notas foram restauradas; nada foi commitado nem enviado.');
    return;
  }

  step(`Commit e tag ${tag}`);
  run(`git add "${cfg.version.file}" "${cfg.notesDir}/${tag}.md" "${cfg.playNotesFile}"`);
  run(`git commit -m "Release ${name} (${code})"`);
  run(`git tag -a ${tag} -m "${cfg.appName} ${name} (${code})"`);

  const canUpload = cfg.publishTask && existsSync(p(cfg.playCredentials));
  if (flag('no-upload')) {
    console.log('\n  Envio para a Play Store pulado (--no-upload).');
  } else if (!canUpload) {
    console.log(`\n  Sem ${cfg.playCredentials}: envie o .aab à mão pelo Play Console (veja RELEASE_AUTOMATION.md).`);
  } else {
    step('Enviando para o teste interno da Play Store');
    const aabDir = dirname(p(cfg.aab));
    gradlew(`${cfg.publishTask} --artifact-dir "${aabDir}" --console=plain`);
    console.log('  Enviado. Libere para produção pelo Play Console quando tiver testado.');
  }

  console.log(`\n✔ ${cfg.appName} ${name} (${code}) pronto: ${cfg.aab}`);
  console.log(`  Para publicar o commit e a tag: git push origin ${branch} && git push origin ${tag}`);
}

main().catch(error => fail(error.message));
