import { startMigratedCluster } from './cluster.mjs';

export default async function setup() {
  const cluster = await startMigratedCluster();
  globalThis.__SAFENET_CLUSTER__ = cluster;
  // Workers inherit these; nothing here comes from .env.
  process.env.TEST_PG_PORT = String(cluster.port);
}
