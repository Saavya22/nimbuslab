/**
 * Database layer — MongoDB (Atlas in production, in-memory replica for local dev).
 * Nothing important is kept in process memory: every read/write goes to Mongo.
 */
const { MongoClient } = require('mongodb');
const { config } = require('./config');

let client = null;
let db = null;
let memoryServer = null;

const COLLECTIONS = ['hosts', 'vms', 'events', 'users', 'tenants', 'settings', 'autoscale', 'utilization'];

async function connect() {
  if (db) return db;
  let uri = config.runtime.mongoUri;

  if (!uri) {
    if (config.runtime.useMemoryDb) {
      // Local development fallback only. Never used in production (NODE_ENV=production requires MONGODB_URI).
      const { MongoMemoryServer } = require('mongodb-memory-server');
      memoryServer = await MongoMemoryServer.create({ instance: { storageEngine: 'wiredTiger' } });
      uri = memoryServer.getUri();
      console.log('[db] MONGODB_URI not set — using in-memory MongoDB for LOCAL DEV only');
    } else {
      throw new Error('MONGODB_URI is required in production');
    }
  }

  client = new MongoClient(uri, { serverSelectionTimeoutMS: 10000 });
  await client.connect();
  db = client.db(config.runtime.dbName);
  return db;
}

function getDb() {
  if (!db) throw new Error('Database not connected');
  return db;
}

const col = (name) => getDb().collection(name);

async function close() {
  if (client) await client.close();
  if (memoryServer) await memoryServer.stop();
  client = null;
  db = null;
  memoryServer = null;
}

async function ensureIndexes() {
  await col('vms').createIndex({ tenantId: 1 });
  await col('vms').createIndex({ hostId: 1 });
  await col('events').createIndex({ ts: -1 });
  await col('events').createIndex({ tenantId: 1, ts: -1 });
  await col('utilization').createIndex({ ts: 1 });
  await col('users').createIndex({ username: 1 }, { unique: true });
}

module.exports = { connect, getDb, col, close, ensureIndexes, COLLECTIONS };
