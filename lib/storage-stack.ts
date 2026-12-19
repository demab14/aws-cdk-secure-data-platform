import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as s3 from 'aws-cdk-lib/aws-s3';

/**
 * LAB 1 - CDK + TypeScript basics.
 *
 * Talking point: "Encryption with a customer-managed KMS key, key rotation on,
 * public access blocked, TLS enforced, versioning on - secure by default."
 */
export class StorageStack extends cdk.Stack {
  public readonly dataKey: kms.Key;
  public readonly dataBucket: s3.Bucket;

  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    // Customer-managed key (CMK) - you control the key policy and can audit use in CloudTrail.
    this.dataKey = new kms.Key(this, 'DataKey', {
      alias: 'alias/cclab-data',
      description: 'Encrypts Cloud Cycle lab sensor data',
      enableKeyRotation: true,
      pendingWindow: cdk.Duration.days(7),
      removalPolicy: cdk.RemovalPolicy.DESTROY, // lab only - in prod use RETAIN
    });

    this.dataBucket = new s3.Bucket(this, 'DataBucket', {
      encryption: s3.BucketEncryption.KMS,
      encryptionKey: this.dataKey,
      bucketKeyEnabled: true, // cuts KMS request costs a lot
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      versioned: true,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      lifecycleRules: [
        { prefix: 'athena-results/', expiration: cdk.Duration.days(7) },
        { noncurrentVersionExpiration: cdk.Duration.days(7) },
      ],
      removalPolicy: cdk.RemovalPolicy.DESTROY, // lab only
      autoDeleteObjects: true,                  // lab only
    });

    new cdk.CfnOutput(this, 'DataBucketName', { value: this.dataBucket.bucketName });
    new cdk.CfnOutput(this, 'DataKeyArn', { value: this.dataKey.keyArn });
  }
}
