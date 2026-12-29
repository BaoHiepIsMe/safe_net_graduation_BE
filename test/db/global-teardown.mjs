export default async function teardown() {
  await globalThis.__SAFENET_CLUSTER__?.stop();
}
