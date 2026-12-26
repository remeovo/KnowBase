const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');
const exec = promisify(execFile);
const root = path.resolve(__dirname, '../../../..');
class ShadowTestEnvironment {
  project = `knowbase-m1-${process.pid}`;
  async compose(...args) {
    const { stdout } = await exec(
      'docker',
      [
        'compose',
        '-p',
        this.project,
        '-f',
        path.join(root, 'deploy/docker-compose.milvus-shadow-test.yml'),
        ...args,
      ],
      { timeout: 180000 },
    );
    return stdout.trim();
  }
  async port(service, port) {
    return (await this.compose('port', service, String(port)))
      .split(':')
      .at(-1);
  }
  async start() {
    await this.compose(
      '--profile',
      'inspect',
      'up',
      '-d',
      '--pull',
      'never',
      '--wait',
      '--wait-timeout',
      '120',
    );
    const applySql = (file) =>
      this.compose(
        'exec',
        '-T',
        'postgres',
        'psql',
        '-v',
        'ON_ERROR_STOP=1',
        '-U',
        'shadow_test',
        '-d',
        'shadow_test',
        '-f',
        `/schema/${file}`,
      );
    await applySql('init/001_document_schema.sql');
    await this.compose(
      'exec',
      '-T',
      '-e',
      'PGUSER=shadow_test',
      '-e',
      'PGDATABASE=shadow_test',
      'postgres',
      'sh',
      '/schema/migrate.sh',
    );
    await applySql('migrations/011_vector_shadow.sql');
    return {
      postgresUrl: `postgresql://shadow_test:shadow_test@127.0.0.1:${await this.port('postgres', 5432)}/shadow_test`,
      esNode: `http://127.0.0.1:${await this.port('elasticsearch', 9200)}`,
      milvusAddress: `127.0.0.1:${await this.port('milvus', 19530)}`,
    };
  }
  async close() {
    await this.compose(
      '--profile',
      'inspect',
      'down',
      '--volumes',
      '--remove-orphans',
    );
  }
}
module.exports = { ShadowTestEnvironment, root };
