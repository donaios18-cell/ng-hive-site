/*
Выкладка сайтов NG Hive в Cloudflare Pages.

    node tools/deploy_sites.mjs watch            один сайт (можно несколько через пробел)
    node tools/deploy_sites.mjs all              все сайты
    node tools/deploy_sites.mjs watch --dry-run  показать, что уедет, ничего не выкладывая

Всегда выкладывается свежий коммит из GitHub (origin), а не чья-то рабочая папка:
сайты правят несколько сессий, и выкладка из устаревшей копии молча откатила бы чужие
изменения. Незакоммиченное и неотправленное на сайт не попадёт.

Ключ Cloudflare в репозитории не хранится. Путь к файлу с ключом: переменная
NGHIVE_CF_TOKEN_FILE или tools/cf-token-path.txt (в .gitignore). В файле ключа: строка
с ID аккаунта (32 hex-символа) и строка с токеном.

Все рабочие папки и кеши на диске D: (на C: ничего создавать нельзя).
*/
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORK = process.env.NGHIVE_DEPLOY_DIR || path.join(HERE, '..', '.work', 'deploy');
const REPOS = path.join(WORK, 'repos'), TMP = path.join(WORK, 'tmp');

const DOTS = ['.gitignore', '.nojekyll'];
// имя: [репозиторий, ветка, проект Pages, адрес, что не выкладывать]
const SITES = {
  nghive: ['ng-hive-site', 'master', 'nghive', 'https://nghive.app/', [...DOTS, 'README.md', '.claude/', 'posts/', 'tools/']],
  shopping: ['shopping-site', 'main', 'shopping', 'https://shopping.nghive.app/', DOTS],
  watch: ['whatchalarm-site', 'main', 'whatchalarm', 'https://watch.nghive.app/', DOTS],
  collage: ['hcollage-site', 'main', 'collage', 'https://collage.nghive.app/', DOTS],
  sparrows: ['sparrows-site', 'main', 'sparrows', 'https://sparrows.nghive.app/', DOTS],
  spectriq: ['spectriq-site', 'main', 'spectriq', 'https://spectriq.nghive.app/', [...DOTS, 'tools/', 'PUBLISH.md']],
  quillfox: ['quillfox-site', 'main', 'quillfox', 'https://quillfox.nghive.app/', [...DOTS, 'tools/']],
  saybite: ['saybite-site', 'main', 'saybite', 'https://saybite.nghive.app/', [...DOTS, 'tools/', 'README.md']],
  steadfast: ['steadfast-site', 'main', 'steadfast', 'https://steadfast.nghive.app/', [...DOTS, 'tools/', 'README.md']],
};

const fail = (m) => { console.error(m); process.exit(1); };
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', maxBuffer: 1 << 28 }).trim();

function credentials() {
  const cfg = path.join(HERE, 'cf-token-path.txt');
  const file = process.env.NGHIVE_CF_TOKEN_FILE || (fs.existsSync(cfg) ? fs.readFileSync(cfg, 'utf8').trim() : '');
  if (!file || !fs.existsSync(file)) fail('Не найден файл с ключом Cloudflare: задайте NGHIVE_CF_TOKEN_FILE или путь в tools/cf-token-path.txt');
  const lines = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).map((l) => l.trim());
  const account = lines.find((l) => /^[0-9a-f]{32}$/.test(l));
  const token = lines.find((l) => /^[A-Za-z0-9_-]{35,60}$/.test(l));
  if (!account || !token) fail('В файле ключа нет ID аккаунта или токена');
  return { account, token };
}

const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));

/* Добавляет ?v=<коммит> к своим css/js в html: Cloudflare отдаёт css и js с «хранить 4 часа»,
   а страницу всегда свежую, и без этого новая разметка показалась бы со старыми стилями. */
function stampAssets(site, version) {
  let touched = 0;
  for (const f of walk(site).filter((x) => x.endsWith('.html'))) {
    const text = fs.readFileSync(f, 'utf8');
    const next = text.replace(/(href|src)="((?!https?:|\/\/|data:)[^"?#]+\.(?:css|js))(?:\?[^"#]*)?"/g, (m, attr, url) => `${attr}="${url}?v=${version}"`);
    if (next !== text) { fs.writeFileSync(f, next); touched++; }
  }
  return touched;
}

function deploy(name, dry) {
  const [repo, branch, project, url, skip] = SITES[name];
  fs.mkdirSync(REPOS, { recursive: true });
  fs.mkdirSync(TMP, { recursive: true });
  const clone = path.join(REPOS, repo);
  if (!fs.existsSync(path.join(clone, '.git'))) git(REPOS, 'clone', '-q', `https://github.com/donaios18-cell/${repo}.git`, repo);
  git(clone, 'fetch', '-q', 'origin', branch);
  const ref = 'origin/' + branch;
  const sha = git(clone, 'rev-parse', '--short', ref), subject = git(clone, 'log', '-1', '--format=%s', ref);
  console.log(`== ${name}  ${sha}  «${subject}»`);
  const site = fs.mkdtempSync(path.join(TMP, name + '-'));
  try {
    const skipped = (f) => skip.some((s) => f === s || f.startsWith(s));
    for (const f of git(clone, '-c', 'core.quotepath=off', 'ls-tree', '-r', '--name-only', ref).split('\n').filter((x) => !skipped(x))) {
      const to = path.join(site, f);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, execFileSync('git', ['cat-file', 'blob', `${ref}:${f}`], { cwd: clone, maxBuffer: 1 << 28 }));
    }
    console.log('   страниц с версией стилей:', stampAssets(site, sha));
    const files = walk(site).map((f) => path.relative(site, f).replaceAll('\\', '/')).sort();
    console.log('   файлов:', files.length);
    if (dry) return files.forEach((f) => console.log('     ', f));
    const { account, token } = credentials();
    const env = { ...process.env, CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account, TEMP: path.resolve(TMP), TMP: path.resolve(TMP),
      npm_config_cache: path.resolve(WORK, 'npm-cache'), XDG_CONFIG_HOME: path.resolve(WORK, 'config'), WRANGLER_SEND_METRICS: 'false' };
    const message = subject.replace(/["%^&|<>!`$]/g, "'");
    const out = spawnSync(`npx --yes wrangler@latest pages deploy "${site}" --project-name=${project} --branch=${branch} --commit-hash=${sha} --commit-message="${message}"`,
      { shell: true, env, cwd: WORK, encoding: 'utf8', maxBuffer: 1 << 28 });
    const log = (out.stdout || '') + (out.stderr || '');
    log.split('\n').filter((l) => /✨|ERROR/.test(l)).forEach((l) => console.log('  ', l.trim()));
    if (out.status !== 0) fail('   выкладка не удалась\n' + log.slice(-1500).replaceAll(token, '***'));
    console.log('   живой адрес:', url);
  } finally {
    fs.rmSync(site, { recursive: true, force: true });
  }
}

const names = process.argv.slice(2).filter((a) => !a.startsWith('--'));
if (!names.length || names.some((n) => n !== 'all' && !SITES[n])) fail('укажите сайт: ' + Object.keys(SITES).join(', ') + ' или all');
for (const n of names.includes('all') ? Object.keys(SITES) : names) deploy(n, process.argv.includes('--dry-run'));
