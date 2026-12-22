import { Client } from "minio";

/** Private object storage for inspection imagery (architecture: MinIO for images, metadata in PostgreSQL). */
export interface ObjectStore {
  bucket: string;
  put(key: string, data: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  removeAll(prefix: string): Promise<void>;
  remove?(key: string): Promise<void>;
}

export function minioStore(options: { endPoint: string; port: number; accessKey: string; secretKey: string; bucket: string }): ObjectStore {
  const client = new Client({ endPoint: options.endPoint, port: options.port, useSSL: false, accessKey: options.accessKey, secretKey: options.secretKey });
  let ready: Promise<void> | undefined;
  const ensureBucket = () => (ready ??= (async () => {
    if (!(await client.bucketExists(options.bucket))) await client.makeBucket(options.bucket);
  })().catch(error => { ready = undefined; throw error; }));
  return {
    bucket: options.bucket,
    async put(key, data, contentType) {
      await ensureBucket();
      await client.putObject(options.bucket, key, data, data.length, { "Content-Type": contentType });
    },
    async get(key) {
      await ensureBucket();
      const stream = await client.getObject(options.bucket, key);
      const chunks: Buffer[] = [];
      for await (const chunk of stream) chunks.push(chunk as Buffer);
      return Buffer.concat(chunks);
    },
    async remove(key) {
      await client.removeObject(options.bucket, key);
    },
    async removeAll(prefix) {
      if (!(await client.bucketExists(options.bucket))) return;
      const names: string[] = [];
      for await (const item of client.listObjectsV2(options.bucket, prefix, true)) if (item.name) names.push(item.name);
      if (names.length) await client.removeObjects(options.bucket, names);
      await client.removeBucket(options.bucket).catch(() => undefined);
    },
  };
}
