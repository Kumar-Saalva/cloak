// Makes the two files that are safe to give to somebody else, and looks through everything that is in them for
// things that are only yours. Nothing is uploaded.
//   .output/cloak-<version>-chrome.zip   the extension, ready to use
//   .output/cloak-<version>-source.zip   the code, without the git history (which has your name and email)
// usage: pnpm share          (--check: only look, make nothing)
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '..');
const BUILD = path.join(ROOT, '.output/chrome-mv3');
const CUSTOM = path.join(ROOT, 'stickers/custom');
const checkOnly = process.argv.includes('--check');
const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
const maybe = (f) => {
  try {
    return f();
  } catch {
    return '';
  }
};
const { version } = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

if (!checkOnly) {
  if (git('status', '--porcelain')) {
    console.error(
      'There are changes that are not committed. The source copy would not have them. Commit first.',
    );
    process.exit(1);
  }
  execFileSync('pnpm', ['zip'], { cwd: ROOT, stdio: 'inherit', shell: true });
}

/** What must not be in there. It is read here, on your computer, each time, and is written in no file. */
const secrets = [
  ['your computer’s user name', os.userInfo().username],
  ['your home folder', os.homedir()],
  ['this computer’s name', os.hostname()],
  ['your name in git', maybe(() => git('config', 'user.name'))],
  ['your email', maybe(() => git('config', 'user.email'))],
];
if (existsSync(CUSTOM)) {
  const list = path.join(CUSTOM, 'triggers.json');
  const triggers = existsSync(list) ? JSON.parse(readFileSync(list, 'utf8')).triggers : [];
  for (const t of triggers)
    for (const p of [...t.phrases, ...(t.aliases ?? [])]) secrets.push(['a phrase of a private sticker', p]);
  for (const f of readdirSync(CUSTOM))
    if (f !== 'triggers.json') secrets.push(['the name of a private sticker', path.parse(f).name]);
}
const needles = secrets
  .filter(([, s]) => typeof s === 'string' && s.trim().length > 3)
  .flatMap(([what, s]) =>
    [...new Set([s, s.replaceAll('\\', '/'), s.replaceAll('\\', '\\\\')])].map((x) => [
      what,
      x.toLowerCase(),
    ]),
  );

/** As words of their own: four letters inside a longer word mean nothing. */
const has = (text, s) => {
  const letter = (c) => c !== undefined && /[\p{L}\p{N}]/u.test(c);
  for (let i = text.indexOf(s); i >= 0; i = text.indexOf(s, i + 1))
    if (!letter(text[i - 1]) && !letter(text[i + s.length])) return true;
  return false;
};
const walk = (dir) =>
  readdirSync(dir, { recursive: true })
    .map((f) => path.join(dir, f))
    .filter((f) => statSync(f).isFile());
const HOME_PAGE = /github\.com\/[\w-]+\/cloak/g;
const found = new Set();
const look = (label, dir, files) => {
  for (const f of files) {
    const name = path.relative(dir, f);
    const bytes = readFileSync(f);
    // Where Cloak is published is public anyway.
    const text = `${name}\n${bytes.toString('utf8')}`.toLowerCase().replace(HOME_PAGE, '');
    for (const [what, s] of needles) if (has(text, s)) found.add(`${label}: ${name} has ${what} (${s})`);
    if (label === 'extension' && (f.endsWith('.map') || text.includes('sourcemappingurl=data')))
      found.add(`${label}: ${name} is a source map`);
    if (/(^|[\\/])(private-pack\.zip|cloak-stickers\.zip)$|stickers[\\/]custom/.test(name))
      found.add(`${label}: ${name} is a private file`);
  }
  console.log(`${label}: looked through ${files.length} files`);
};
if (!existsSync(BUILD)) {
  console.error('There is no build to look at. Run pnpm build first.');
  process.exit(1);
}
look('extension', BUILD, walk(BUILD));
look(
  'source',
  ROOT,
  git('ls-files', '-z')
    .split('\0')
    // Notes in internal/ stay out of the source copy, see .gitattributes.
    .filter((f) => f && !f.startsWith('internal/'))
    .map((f) => path.join(ROOT, f))
    .filter((f) => existsSync(f)),
);

if (found.size) {
  console.error(`\nNOT SAFE TO SHARE:\n${[...found].map((x) => `  ${x}`).join('\n')}`);
  process.exit(1);
}
console.log('Nothing private found.');
if (!checkOnly) {
  const source = `.output/cloak-${version}-source.zip`;
  git('archive', '--format=zip', `--output=${source}`, 'HEAD');
  console.log(`\nSafe to share:\n  .output/cloak-${version}-chrome.zip\n  ${source}`);
  console.log('Do not share this folder itself: .git and stickers/custom are private.');
}
