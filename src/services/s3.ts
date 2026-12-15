import crypto from 'node:crypto';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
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
