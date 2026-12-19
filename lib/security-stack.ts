import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as guardduty from 'aws-cdk-lib/aws-guardduty';
import * as securityhub from 'aws-cdk-lib/aws-securityhub';
import * as cloudtrail from 'aws-cdk-lib/aws-cloudtrail';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subs from 'aws-cdk-lib/aws-sns-subscriptions';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as nodejs from 'aws-cdk-lib/aws-lambda-nodejs';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as path from 'path';

export interface SecurityStackProps extends cdk.StackProps {
  alertEmail?: string;
  enableGuardDuty: boolean;   // set false if GuardDuty is already on in this region
  enableSecurityHub: boolean; // set false if Security Hub is already on in this region
  createTrail: boolean;       // set false if you already have a CloudTrail trail
}

/**
 * LAB 4 - Security posture: Prevent / Detect / Respond.
 *
 *  Detect : GuardDuty (threats) + Security Hub (posture score vs CIS / AWS FSBP)
 *  Alert  : EventBridge -> SNS email for GuardDuty severity >= 7 (HIGH)
 *  Respond: S3 bucket made public -> Lambda re-applies Block Public Access + alerts
 *
 * Talking point: "Detection is useless if nobody sees it - every HIGH finding
 * lands in front of a human, and the common misconfigurations fix themselves."
 */
export class SecurityStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: SecurityStackProps) {
    super(scope, id, props);

    // ---------- DETECT ----------
    if (props.enableGuardDuty) {
      new guardduty.CfnDetector(this, 'GuardDuty', {
        enable: true,
        findingPublishingFrequency: 'FIFTEEN_MINUTES',
      });
    }

    if (props.enableSecurityHub) {
      // enableDefaultStandards turns on AWS Foundational Security Best Practices + CIS.
      new securityhub.CfnHub(this, 'SecurityHub', {
        enableDefaultStandards: true,
        controlFindingGenerator: 'SECURITY_CONTROL',
        autoEnableControls: true,
      });
    }

    // EventBridge only receives "AWS API Call via CloudTrail" events if a trail exists.
    if (props.createTrail) {
      new cloudtrail.Trail(this, 'Trail', {
        trailName: 'cclab-trail',
        isMultiRegionTrail: false,
        includeGlobalServiceEvents: true,
        enableFileValidation: true,
        sendToCloudWatchLogs: false,
      });
    }

    // ---------- ALERT ----------
    const alerts = new sns.Topic(this, 'SecurityAlerts', {
      topicName: 'cclab-security-alerts',
      enforceSSL: true,
    });
    if (props.alertEmail && props.alertEmail !== 'you@example.com') {
      alerts.addSubscription(new subs.EmailSubscription(props.alertEmail));
    }

    new events.Rule(this, 'GuardDutyHighFindings', {
      ruleName: 'cclab-guardduty-high',
      description: 'GuardDuty findings with severity >= 7 (HIGH/CRITICAL)',
      eventPattern: {
        source: ['aws.guardduty'],
        detailType: ['GuardDuty Finding'],
        detail: { severity: [{ numeric: ['>=', 7] }] },
      },
      targets: [new targets.SnsTopic(alerts, {
        message: events.RuleTargetInput.fromText(
          `GuardDuty HIGH finding: ${events.EventField.fromPath('$.detail.type')} ` +
          `| severity ${events.EventField.fromPath('$.detail.severity')} ` +
          `| region ${events.EventField.fromPath('$.region')} ` +
          `| ${events.EventField.fromPath('$.detail.title')}`,
        ),
      })],
    });

    // ---------- RESPOND (auto-remediation) ----------
    const remediateFn = new nodejs.NodejsFunction(this, 'S3PublicRemediationFn', {
      functionName: 'cclab-remediate-public-s3',
      entry: path.join(__dirname, '../lambda/remediate-s3-public.ts'),
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      timeout: cdk.Duration.seconds(30),
      environment: {
        TOPIC_ARN: alerts.topicArn,
        // Comma-separated buckets that are allowed to be public (e.g. a static website).
        ALLOWLIST: '',
      },
      logGroup: new logs.LogGroup(this, 'RemediationLogs', {
        retention: logs.RetentionDays.ONE_WEEK,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      }),
      bundling: { minify: true },
    });
    remediateFn.addToRolePolicy(new iam.PolicyStatement({
      actions: ['s3:PutBucketPublicAccessBlock', 's3:GetBucketPublicAccessBlock'],
      resources: ['arn:aws:s3:::*'],
    }));
    alerts.grantPublish(remediateFn);

    new events.Rule(this, 'S3MadePublic', {
      ruleName: 'cclab-s3-made-public',
      description: 'Someone removed Block Public Access or changed a bucket policy/ACL',
      eventPattern: {
        source: ['aws.s3'],
        detailType: ['AWS API Call via CloudTrail'],
        detail: {
          eventSource: ['s3.amazonaws.com'],
          eventName: ['DeleteBucketPublicAccessBlock', 'PutBucketPublicAccessBlock', 'PutBucketPolicy', 'PutBucketAcl'],
        },
      },
      targets: [new targets.LambdaFunction(remediateFn, { retryAttempts: 2 })],
    });

    new cdk.CfnOutput(this, 'AlertsTopicArn', { value: alerts.topicArn });
  }
}
