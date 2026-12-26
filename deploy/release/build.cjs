const { execFileSync } = require('node:child_process');
const { readFileSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');

function stampArtifacts(root, revision) {
  if (revision.length !== 40 || !/^[a-f0-9]+$/.test(revision))
    throw new Error('Invalid release revision');
  const api = join(root, 'apps/api/dist/src');
  const indexPath = join(root, 'apps/web/dist/index.html');
  readFileSync(join(api, 'main.js'));
  const index = readFileSync(indexPath, 'utf8');
  if (!index.includes('</head>') || index.includes('knowbase-release'))
    throw new Error('Expected a fresh Web build');
  writeFileSync(join(api, 'release-revision'), `${revision}\n`, { flag: 'wx' });
  writeFileSync(
    indexPath,
    index.replace(
      '</head>',
      `  <meta name="knowbase-release" content="${revision}">\n  </head>`,
    ),
  );
}

function buildRelease(root) {
  const git = (...args) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  const head = () => git('rev-parse', 'HEAD').trim();
  const assertClean = () => {
    if (git('status', '--porcelain', '--untracked-files=normal').trim())
      throw new Error('Release builds require a clean checkout');
  };
  const revision = head();
  assertClean();
  for (const app of ['api', 'web'])
    execFileSync('pnpm', ['--filter', `@knowbase/${app}`, 'build'], {
      cwd: root,
      stdio: 'inherit',
    });
  assertClean();
  if (head() !== revision) throw new Error('Git revision changed during build');
  stampArtifacts(root, revision);
  return revision;
}

if (require.main === module) {
  try {
    if (process.argv.length !== 2)
      throw new Error('Usage: node deploy/release/build.cjs');
    console.log(
      `Release artifacts: ${buildRelease(resolve(__dirname, '../..'))}`,
    );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { stampArtifacts, buildRelease };
