const { postgresSchema, mongoSchema } = require('./schema.cjs');

const ok = { status: 'ok' };
const failed = (reason) => ({ status: 'failed', reason });

class MissingConfiguration extends Error {}

function requireSetting(config, name) {
  const value = config[name];
  if (!value) throw new MissingConfiguration();
  return value;
}

function port(value, fallback) {
  const number = Number(value ?? fallback);
  if (!Number.isInteger(number) || number < 1 || number > 65535)
    throw new MissingConfiguration();
  return number;
}

async function postgres(config, timeout) {
  const { Client } = require('pg');
  const client = new Client({
    host: requireSetting(config, 'POSTGRES_HOST'),
    port: port(config.POSTGRES_PORT, 5432),
    database: requireSetting(config, 'POSTGRES_DB'),
    user: requireSetting(config, 'POSTGRES_USER'),
    password: requireSetting(config, 'POSTGRES_PASSWORD'),
    options: '-c default_transaction_read_only=on',
    connectionTimeoutMillis: timeout,
    statement_timeout: timeout,
  });
  try {
    await client.connect();
    const missing = await postgresSchema(client);
    if (missing.length) return { ...failed('schema_missing'), missing };
    if ((config.RAG_VECTOR_BACKEND ?? 'milvus') === 'elasticsearch') return ok;
    const { rows } = await client.query(
      `SELECT collection.name, collection.dimensions, collection.space_id FROM kh_vector_route route
       JOIN kh_vector_collection collection ON collection.name = route.collection_name
       WHERE route.id = 1 AND collection.state = 'active'`,
    );
    const collection = rows[0];
    return collection &&
      /^kb_vector_[a-f0-9]{32}$/.test(collection.name) &&
      /^[a-f0-9]{64}$/.test(collection.space_id) &&
      Number.isInteger(collection.dimensions) &&
      collection.dimensions >= 2 &&
      collection.dimensions <= 32768
      ? { ...ok, collection }
      : failed('vector_route_missing');
  } finally {
    await client.end();
  }
}

async function mongodb(config, timeout) {
  const { mongo } = require('mongoose');
  const client = new mongo.MongoClient(requireSetting(config, 'MONGODB_URI'), {
    serverSelectionTimeoutMS: timeout,
    socketTimeoutMS: timeout,
  });
  try {
    await client.connect();
    const missing = await mongoSchema(client.db());
    return missing.length ? { ...failed('schema_missing'), missing } : ok;
  } finally {
    await client.close();
  }
}

async function elasticsearch(config, timeout) {
  const { Client } = require('@elastic/elasticsearch');
  const client = new Client({
    node: requireSetting(config, 'ELASTICSEARCH_NODE'),
    auth: config.ELASTICSEARCH_API_KEY
      ? { apiKey: config.ELASTICSEARCH_API_KEY }
      : config.ELASTICSEARCH_PASSWORD
        ? {
            username: config.ELASTICSEARCH_USERNAME ?? 'elastic',
            password: config.ELASTICSEARCH_PASSWORD,
          }
        : undefined,
    maxRetries: 0,
    requestTimeout: timeout,
  });
  try {
    for (const index of [
      config.ELASTICSEARCH_DOCUMENT_INDEX ?? 'kh_document',
      config.ELASTICSEARCH_CHUNK_INDEX ?? 'kh_chunk',
    ]) {
      if (!/^[a-z0-9][a-z0-9_.-]{0,254}$/.test(index))
        throw new MissingConfiguration();
      if (!(await client.indices.exists({ index, expand_wildcards: 'none' })))
        return failed('index_missing');
    }
    return ok;
  } finally {
    await client.close();
  }
}

async function objectStorage(config) {
  const { Client } = require('minio');
  const client = new Client({
    endPoint: requireSetting(config, 'RUSTFS_ENDPOINT'),
    port: port(config.RUSTFS_PORT, 9000),
    useSSL: config.RUSTFS_USE_SSL?.toLowerCase() === 'true',
    accessKey: requireSetting(config, 'RUSTFS_ACCESS_KEY'),
    secretKey: requireSetting(config, 'RUSTFS_SECRET_KEY'),
    retryOptions: { disableRetry: true },
  });
  return (await client.bucketExists(
    config.RUSTFS_BUCKET ?? 'knowbase-documents',
  ))
    ? ok
    : failed('bucket_missing');
}

async function rabbitmq(config, timeout) {
  const { connect } = require('amqplib');
  const connection = await connect(requireSetting(config, 'RABBITMQ_URL'), {
    timeout,
  });
  connection.on('error', () => {});
  await connection.close();
  return ok;
}

async function neo4j(config, timeout) {
  const neo = require('neo4j-driver');
  const driver = neo.driver(
    requireSetting(config, 'NEO4J_URI'),
    neo.auth.basic(
      config.NEO4J_USER ?? 'neo4j',
      requireSetting(config, 'NEO4J_PASSWORD'),
    ),
    { connectionTimeout: timeout, connectionAcquisitionTimeout: timeout },
  );
  try {
    const session = driver.session({ defaultAccessMode: neo.session.READ });
    try {
      const { records } = await session.run('RETURN 1 AS ready');
      return records.length === 1 ? ok : failed('unavailable');
    } finally {
      await session.close();
    }
  } finally {
    await driver.close();
  }
}

async function milvus(config, timeout, collection) {
  const { DataType, MilvusClient } = require('@zilliz/milvus2-sdk-node');
  const client = new MilvusClient({
    address: requireSetting(config, 'MILVUS_ADDRESS'),
    token: config.MILVUS_TOKEN,
    timeout,
    maxRetries: 0,
    telemetry: { enabled: false },
  });
  try {
    await client.connectPromise;
    const target = { collection_name: collection.name };
    const response = await client.hasCollection(target);
    if (response.status.error_code !== 'Success') return failed('unavailable');
    if (response.value !== true) return failed('collection_missing');
    const description = await client.describeCollection(target);
    if (description.status.error_code !== 'Success')
      return failed('unavailable');
    const schema = description.schema;
    const embedding = schema?.fields?.find(({ name }) => name === 'embedding');
    const dimension = embedding?.type_params?.find(({ key }) => key === 'dim');
    return schema?.description ===
      `knowbase-vector-v1:${collection.dimensions}:${collection.space_id}` &&
      (embedding?.data_type === DataType.FloatVector ||
        embedding?.data_type === 'FloatVector') &&
      dimension?.value === String(collection.dimensions)
      ? ok
      : failed('vector_schema_mismatch');
  } finally {
    await client.closeConnection();
  }
}

const probes = {
  postgres,
  mongodb,
  elasticsearch,
  objectStorage,
  rabbitmq,
  neo4j,
  milvus,
};

async function runDependency({ name, config, timeout, collection }) {
  try {
    return await probes[name](config, timeout, collection);
  } catch (error) {
    return failed(
      error instanceof MissingConfiguration
        ? 'invalid_configuration'
        : 'unavailable',
    );
  }
}

module.exports = { runDependency };
