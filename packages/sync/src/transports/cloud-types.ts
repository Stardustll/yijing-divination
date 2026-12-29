/**
 * Metadata for an encrypted object stored on WebDAV or S3-compatible object storage.
 */
export interface CloudObjectEntry {
  path: string;
  etag?: string;
  sizeBytes?: number;
  lastModified?: string;
}

/**
 * Response returned when reading an object from personal cloud storage.
 */
export interface CloudGetResult {
  body: string;
  etag: string | null;
}

/**
 * Conditional write options supporting optimistic locking via ETag CAS.
 */
export interface CloudPutOptions {
  contentType?: string;
  ifMatch?: string;
  ifNoneMatch?: string;
}

/**
 * Result returned after writing an object to personal cloud storage.
 */
export interface CloudPutResult {
  etag: string | null;
}

/**
 * Error thrown on HTTP 412/409 ETag optimistic lock conflict during manifest or snapshot compaction CAS.
 */
export class CloudPreconditionError extends Error {
  readonly status = 412;

  constructor(message = '云端对象 ETag 乐观锁冲突 (HTTP 412)') {
    super(message);
    this.name = 'CloudPreconditionError';
  }
}

/**
 * Uniform object-storage contract implemented by `WebDavSyncTransport` and `S3SyncTransport`.
 */
export interface CloudBlobStore {
  /** Stable identity of the target endpoint/bucket/prefix used to namespace watermarks. */
  readonly targetKey?: string;
  ensureLayout(): Promise<void>;
  getObject(relativePath: string): Promise<CloudGetResult | null>;
  putObject(relativePath: string, body: string | Uint8Array, options?: CloudPutOptions): Promise<CloudPutResult>;
  deleteObject(relativePath: string): Promise<void>;
  listObjects(prefix: string): Promise<CloudObjectEntry[]>;
}
