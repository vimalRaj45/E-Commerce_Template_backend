import crypto from 'node:crypto';
import {
  S3Client,
  PutObjectCommand,
  ListObjectsV2Command,
  DeleteObjectCommand,
  CopyObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { getEnv } from '../config/env.js';

let s3Client: S3Client | null = null;

function getS3Config() {
  const env = getEnv();
  const endpoint = env.AWS_ENDPOINT_URL_S3 || env.S3_ENDPOINT;
  const region = env.AWS_REGION || env.S3_REGION || 'us-east-2';
  const accessKeyId = env.AWS_ACCESS_KEY_ID || env.S3_ACCESS_KEY_ID;
  const secretAccessKey = env.AWS_SECRET_ACCESS_KEY || env.S3_SECRET_ACCESS_KEY;
  const bucket = env.S3_BUCKET || 'img';
  return { endpoint, region, accessKeyId, secretAccessKey, bucket, publicBaseUrl: env.S3_PUBLIC_BASE_URL };
}

function getS3Client(): S3Client {
  const cfg = getS3Config();
  if (!cfg.bucket || !cfg.accessKeyId || !cfg.secretAccessKey) {
    throw new Error('S3 storage credentials are not configured');
  }
  if (!s3Client) {
    s3Client = new S3Client({
      region: cfg.region,
      endpoint: cfg.endpoint || undefined,
      forcePathStyle: Boolean(cfg.endpoint),
      credentials: {
        accessKeyId: cfg.accessKeyId,
        secretAccessKey: cfg.secretAccessKey,
      },
    });
  }
  return s3Client;
}

export async function createPresignedUploadUrl(params: {
  folder: 'products' | 'categories' | 'branding';
  contentType: string;
  extension: string;
}) {
  const cfg = getS3Config();
  const client = getS3Client();
  const safeExt = params.extension.replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'jpg';
  const key = `${params.folder}/${Date.now()}-${crypto.randomUUID()}.${safeExt}`;

  const command = new PutObjectCommand({
    Bucket: cfg.bucket,
    Key: key,
    ContentType: params.contentType,
  });

  const uploadUrl = await getSignedUrl(client, command, { expiresIn: 300 });
  const baseUrl = cfg.publicBaseUrl.replace(/\/$/, '');
  const endpointBase = cfg.endpoint.replace(/\/$/, '');
  const publicUrl = baseUrl
    ? `${baseUrl}/${key}`
    : endpointBase
      ? `${endpointBase}/${cfg.bucket}/${key}`
      : `https://${cfg.bucket}.s3.${cfg.region}.amazonaws.com/${key}`;

  return { uploadUrl, publicUrl, key };
}

export async function uploadBufferToS3(params: {
  folder: 'products' | 'categories' | 'branding';
  contentType: string;
  extension: string;
  buffer: Buffer;
}) {
  const cfg = getS3Config();
  const client = getS3Client();
  const safeExt = params.extension.replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'jpg';
  const key = `${params.folder}/${Date.now()}-${crypto.randomUUID()}.${safeExt}`;

  await client.send(
    new PutObjectCommand({
      Bucket: cfg.bucket,
      Key: key,
      Body: params.buffer,
      ContentType: params.contentType,
    })
  );

  const baseUrl = cfg.publicBaseUrl.replace(/\/$/, '');
  const endpointBase = cfg.endpoint.replace(/\/$/, '');
  const publicUrl = baseUrl
    ? `${baseUrl}/${key}`
    : endpointBase
      ? `${endpointBase}/${cfg.bucket}/${key}`
      : `https://${cfg.bucket}.s3.${cfg.region}.amazonaws.com/${key}`;

  return { publicUrl, key };
}

function buildPublicUrl(cfg: ReturnType<typeof getS3Config>, key: string) {
  const baseUrl = cfg.publicBaseUrl.replace(/\/$/, '');
  const endpointBase = cfg.endpoint.replace(/\/$/, '');
  return baseUrl
    ? `${baseUrl}/${key}`
    : endpointBase
      ? `${endpointBase}/${cfg.bucket}/${key}`
      : `https://${cfg.bucket}.s3.${cfg.region}.amazonaws.com/${key}`;
}

export async function listS3Objects(prefix?: string) {
  const cfg = getS3Config();
  const client = getS3Client();
  const res = await client.send(
    new ListObjectsV2Command({
      Bucket: cfg.bucket,
      ...(prefix ? { Prefix: prefix } : {}),
      MaxKeys: 200,
    })
  );
  return (res.Contents ?? [])
    .filter((obj) => Boolean(obj.Key))
    .map((obj) => ({
      key: obj.Key as string,
      size: obj.Size ?? 0,
      lastModified: obj.LastModified ? obj.LastModified.toISOString() : null,
      publicUrl: buildPublicUrl(cfg, obj.Key as string),
    }))
    .sort((a, b) => (b.lastModified ?? '').localeCompare(a.lastModified ?? ''));
}

export async function renameS3Object(oldKey: string, newKey: string) {
  const cfg = getS3Config();
  const client = getS3Client();
  await client.send(
    new CopyObjectCommand({
      Bucket: cfg.bucket,
      CopySource: `${cfg.bucket}/${oldKey}`,
      Key: newKey,
    })
  );
  await client.send(
    new DeleteObjectCommand({
      Bucket: cfg.bucket,
      Key: oldKey,
    })
  );
  return { key: newKey, publicUrl: buildPublicUrl(cfg, newKey) };
}

export async function deleteS3Object(key: string) {
  const cfg = getS3Config();
  const client = getS3Client();
  await client.send(
    new DeleteObjectCommand({
      Bucket: cfg.bucket,
      Key: key,
    })
  );
  return { deleted: true, key };
}
