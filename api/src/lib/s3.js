import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { config } from './config.js';

const DOWNLOAD_URL_EXPIRES_S = 600;

function createClient(endpoint) {
  return new S3Client({
    region: config.awsRegion,
    endpoint,
    // LocalStack needs http://host/bucket/key instead of http://bucket.host/key.
    forcePathStyle: Boolean(endpoint),
  });
}

export const s3 = createClient(config.awsEndpointUrl);

// The host name is part of the signature, so download links must be signed for
// the address the browser will use. On AWS both clients use the real S3 endpoint.
const publicS3 = createClient(config.s3PublicEndpoint ?? config.awsEndpointUrl);

// The browser downloads straight from S3, so deploying the api or web cannot
// interrupt a running download.
export function getDownloadUrl(key, fileName) {
  return getSignedUrl(
    publicS3,
    new GetObjectCommand({
      Bucket: config.s3Bucket,
      Key: key,
      ResponseContentDisposition: `attachment; filename="${fileName}"`,
    }),
    { expiresIn: DOWNLOAD_URL_EXPIRES_S },
  );
}
