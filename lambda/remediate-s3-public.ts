import { S3Client, PutPublicAccessBlockCommand, GetPublicAccessBlockCommand } from '@aws-sdk/client-s3';
import { SNSClient, PublishCommand } from '@aws-sdk/client-sns';

const s3 = new S3Client({});
const sns = new SNSClient({});
const TOPIC_ARN = process.env.TOPIC_ARN!;
const ALLOWLIST = (process.env.ALLOWLIST ?? '').split(',').map((s) => s.trim()).filter(Boolean);

interface CloudTrailEvent {
  detail: {
    eventName: string;
    userIdentity?: { arn?: string };
    sourceIPAddress?: string;
    requestParameters?: { bucketName?: string };
  };
}

const ALL_ON = {
  BlockPublicAcls: true,
  IgnorePublicAcls: true,
  BlockPublicPolicy: true,
  RestrictPublicBuckets: true,
};

/**
 * Re-applies S3 Block Public Access whenever someone weakens it,
 * then tells a human who did it and from where.
 */
export const handler = async (event: CloudTrailEvent) => {
  const bucket = event.detail.requestParameters?.bucketName;
  if (!bucket) return { skipped: 'no bucket in event' };
  if (ALLOWLIST.includes(bucket)) return { skipped: `${bucket} is allow-listed` };

  // Avoid alert loops: our own fix also emits PutBucketPublicAccessBlock.
  try {
    const current = await s3.send(new GetPublicAccessBlockCommand({ Bucket: bucket }));
    const c = current.PublicAccessBlockConfiguration;
    if (c && c.BlockPublicAcls && c.IgnorePublicAcls && c.BlockPublicPolicy && c.RestrictPublicBuckets) {
      return { skipped: `${bucket} already fully blocked` };
    }
  } catch {
    // NoSuchPublicAccessBlockConfiguration -> fall through and fix it
  }

  await s3.send(new PutPublicAccessBlockCommand({ Bucket: bucket, PublicAccessBlockConfiguration: ALL_ON }));

  const who = event.detail.userIdentity?.arn ?? 'unknown';
  const msg = `AUTO-REMEDIATED: re-enabled Block Public Access on s3://${bucket}. ` +
    `Trigger: ${event.detail.eventName} by ${who} from ${event.detail.sourceIPAddress ?? 'unknown IP'}. ` +
    `Next step: check the bucket policy/ACL and talk to the person who made the change.`;
  console.log(msg);
  await sns.send(new PublishCommand({ TopicArn: TOPIC_ARN, Subject: 'S3 public access auto-remediated', Message: msg }));
  return { remediated: bucket };
};
