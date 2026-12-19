import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as bedrock from 'aws-cdk-lib/aws-bedrock';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as cr from 'aws-cdk-lib/custom-resources';

export interface BedrockStackProps extends cdk.StackProps {
  modelId: string; // e.g. anthropic.claude-haiku-5-5
}

/**
 * LAB 5 - Secure Bedrock setup for developer AI tools (v2, simplified).
 *
 *  1. Developer role that can invoke ONE approved model, only via the EU inference profile.
 *  2. Guardrail that blocks AWS keys/secrets and masks emails/phones.
 *  3. Model invocation logging (S3 + CloudWatch) - OFF by default, turn on with
 *     -c enableInvocationLogging=true once the account allows it.
 *
 * Why the inference profile: newer models in eu-west-2 run through an EU "Geo" profile
 * (eu.<model>) that routes across EU regions, so data stays in Europe. IAM must allow
 * BOTH the profile and the foundation model in each EU region it can route to.
 */
export class BedrockStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: BedrockStackProps) {
    super(scope, id, props);

    const profileId: string =
      this.node.tryGetContext('bedrockInferenceProfileId') ?? `eu.${props.modelId}`;
    const loggingEnabled = this.node.tryGetContext('enableInvocationLogging') === 'true';

    // ---------- 1. Scoped developer role ----------
    const devRole = new iam.Role(this, 'BedrockDeveloperRole', {
      roleName: 'cclab-bedrock-developer',
      assumedBy: new iam.AccountRootPrincipal(), // in prod: an SSO permission set instead
      description: 'Developers may invoke only the approved Bedrock model via the EU profile',
      maxSessionDuration: cdk.Duration.hours(4),
    });
    devRole.addToPolicy(new iam.PolicyStatement({
      sid: 'InvokeApprovedModelViaEuProfileOnly',
      actions: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'],
      resources: [
        `arn:aws:bedrock:${this.region}:${this.account}:inference-profile/${profileId}`,
        `arn:aws:bedrock:eu-*::foundation-model/${props.modelId}`,
      ],
    }));

    // ---------- 2. Guardrail ----------
    const guardrail = new bedrock.CfnGuardrail(this, 'DevGuardrail', {
      name: 'cclab-dev-guardrail',
      description: 'Stops secrets and personal data going to/from the model',
      blockedInputMessaging: 'Blocked: your prompt looks like it contains a secret or restricted content.',
      blockedOutputsMessaging: 'Blocked: the response contained restricted content.',
      sensitiveInformationPolicyConfig: {
        piiEntitiesConfig: [
          { type: 'AWS_ACCESS_KEY', action: 'BLOCK' },
          { type: 'AWS_SECRET_KEY', action: 'BLOCK' },
          { type: 'PASSWORD', action: 'BLOCK' },
          { type: 'EMAIL', action: 'ANONYMIZE' },
          { type: 'PHONE', action: 'ANONYMIZE' },
        ],
      },
      contentPolicyConfig: {
        filtersConfig: [
          { type: 'PROMPT_ATTACK', inputStrength: 'HIGH', outputStrength: 'NONE' },
          { type: 'HATE', inputStrength: 'MEDIUM', outputStrength: 'MEDIUM' },
          { type: 'VIOLENCE', inputStrength: 'MEDIUM', outputStrength: 'MEDIUM' },
        ],
      },
    });
    devRole.addToPolicy(new iam.PolicyStatement({
      sid: 'ApplyGuardrail',
      actions: ['bedrock:ApplyGuardrail'],
      resources: [guardrail.attrGuardrailArn],
    }));

    // ---------- 3. Invocation logging (optional) ----------
    if (loggingEnabled) {
      // No autoDeleteObjects helper: empty the bucket yourself before `cdk destroy`.
      const logBucket = new s3.Bucket(this, 'InvocationLogBucket', {
        encryption: s3.BucketEncryption.S3_MANAGED,
        blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
        enforceSSL: true,
        lifecycleRules: [{ expiration: cdk.Duration.days(30) }],
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      });
      logBucket.addToResourcePolicy(new iam.PolicyStatement({
        sid: 'AllowBedrockLogging',
        principals: [new iam.ServicePrincipal('bedrock.amazonaws.com')],
        actions: ['s3:PutObject'],
        resources: [logBucket.arnForObjects(`AWSLogs/${this.account}/BedrockModelInvocationLogs/*`)],
        conditions: {
          StringEquals: { 'aws:SourceAccount': this.account },
          ArnLike: { 'aws:SourceArn': `arn:aws:bedrock:${this.region}:${this.account}:*` },
        },
      }));

      const logGroup = new logs.LogGroup(this, 'InvocationLogGroup', {
        logGroupName: '/cclab/bedrock/invocations',
        retention: logs.RetentionDays.ONE_MONTH,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      });

      const loggingRole = new iam.Role(this, 'BedrockLoggingRole', {
        assumedBy: new iam.ServicePrincipal('bedrock.amazonaws.com', {
          conditions: { StringEquals: { 'aws:SourceAccount': this.account } },
        }),
      });
      logGroup.grantWrite(loggingRole);

      const loggingConfig = {
        loggingConfig: {
          cloudWatchConfig: { logGroupName: logGroup.logGroupName, roleArn: loggingRole.roleArn },
          s3Config: { bucketName: logBucket.bucketName, keyPrefix: '' },
          textDataDeliveryEnabled: true,
          imageDataDeliveryEnabled: false,
          embeddingDataDeliveryEnabled: false,
        },
      };
      const enableLogging = new cr.AwsCustomResource(this, 'EnableInvocationLogging', {
        onCreate: {
          service: 'Bedrock', action: 'PutModelInvocationLoggingConfiguration',
          parameters: loggingConfig,
          physicalResourceId: cr.PhysicalResourceId.of('cclab-bedrock-logging'),
        },
        onUpdate: {
          service: 'Bedrock', action: 'PutModelInvocationLoggingConfiguration',
          parameters: loggingConfig,
          physicalResourceId: cr.PhysicalResourceId.of('cclab-bedrock-logging'),
        },
        onDelete: { service: 'Bedrock', action: 'DeleteModelInvocationLoggingConfiguration' },
        policy: cr.AwsCustomResourcePolicy.fromStatements([
          new iam.PolicyStatement({
            actions: ['bedrock:PutModelInvocationLoggingConfiguration', 'bedrock:DeleteModelInvocationLoggingConfiguration'],
            resources: ['*'],
          }),
          new iam.PolicyStatement({ actions: ['iam:PassRole'], resources: [loggingRole.roleArn] }),
        ]),
        installLatestAwsSdk: false,
        timeout: cdk.Duration.minutes(2), // fail fast instead of hanging
      });
      enableLogging.node.addDependency(logBucket, logGroup, loggingRole);

      new cdk.CfnOutput(this, 'InvocationLogGroupName', { value: logGroup.logGroupName });
    }

    new cdk.CfnOutput(this, 'DeveloperRoleArn', { value: devRole.roleArn });
    new cdk.CfnOutput(this, 'GuardrailId', { value: guardrail.attrGuardrailId });
    new cdk.CfnOutput(this, 'InferenceProfileId', { value: profileId });
    new cdk.CfnOutput(this, 'InvocationLogging', { value: loggingEnabled ? 'ON' : 'OFF' });
  }
}
