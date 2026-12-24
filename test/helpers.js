import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** acproof's checkout: ACPROOF_ROOT, or the folder next to this one. */
export const ACPROOF_ROOT = process.env.ACPROOF_ROOT ?? fileURLToPath(new URL('../../acproof', import.meta.url));
export const ACPROOF = join(ACPROOF_ROOT, 'bin/acproof.js');
if (!existsSync(ACPROOF)) throw new Error(`no acproof in ${ACPROOF_ROOT}: set ACPROOF_ROOT to a checkout of it`);

/** acproof's example project (two features, both done) in a new git repository. */
export function exampleRepo() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'acproof-dashboard-')));
  cpSync(join(ACPROOF_ROOT, 'test/example/orders-api'), dir, { recursive: true });
  const repo = {
    dir,
    git(...args) {
      const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
      return r.stdout.trim();
    },
    read: (rel) => readFileSync(join(dir, rel), 'utf8'),
    write(rel, content) {
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      writeFileSync(join(dir, rel), content);
    },
    record: (name, value) => repo.write(`.git/${name}`, JSON.stringify(value)),
    rm: (rel) => rmSync(join(dir, rel), { recursive: true, force: true }),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
  repo.git('init', '-q', '-b', 'main');
  repo.git('config', 'user.name', 'Tester');
  repo.git('config', 'user.email', 'tester@example.com');
  repo.git('add', '-A');
  repo.git('commit', '-q', '-m', 'example');
  return repo;
}
