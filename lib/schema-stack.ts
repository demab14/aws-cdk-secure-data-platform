import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as eventschemas from 'aws-cdk-lib/aws-eventschemas';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as nodejs from 'aws-cdk-lib/aws-lambda-nodejs';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as fs from 'fs';
import * as path from 'path';

/**
 * LAB 3 - Schemas as contracts.
 *
 *   producer -> custom EventBridge bus -> rule -> validator Lambda
 *                                                  |-- valid   -> (log / forward)
 *                                                  |-- invalid -> SQS "quarantine" queue
 *
 * Talking points:
 *  - The schema file in /schemas is the single source of truth: CDK publishes it to the
 *    EventBridge Schema Registry AND the Lambda validates against the same file.
 *  - CI (scripts/check_schema_compat.py) blocks breaking changes before they merge.
 *  - Bad events are quarantined, not lost, so data science can see what failed.
 */
export class SchemaStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    const schemaPath = path.join(__dirname, '../schemas/sensor-reading.v1.json');
    const schemaContent = fs.readFileSync(schemaPath, 'utf8');

    const registry = new eventschemas.CfnRegistry(this, 'Registry', {
      registryName: 'cclab-contracts',
      description: 'Event contracts for Cloud Cycle lab services',
    });

    const schema = new eventschemas.CfnSchema(this, 'SensorReadingSchema', {
      registryName: registry.registryName!,
      schemaName: 'cclab.sensor@SensorReading',
      type: 'JSONSchemaDraft4',
      content: schemaContent,
      description: 'SensorReading v1',
    });
    schema.addResourceDependency(registry);

    const bus = new events.EventBus(this, 'Bus', { eventBusName: 'cclab-bus' });

    const quarantine = new sqs.Queue(this, 'Quarantine', {
      queueName: 'cclab-invalid-events',
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
      retentionPeriod: cdk.Duration.days(4),
    });

    // Catches events EventBridge could not deliver to the Lambda at all.
    const deliveryDlq = new sqs.Queue(this, 'DeliveryDlq', {
      queueName: 'cclab-eventbridge-delivery-dlq',
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
    });

    const validator = new nodejs.NodejsFunction(this, 'ValidatorFn', {
      functionName: 'cclab-validate-sensor-event',
      entry: path.join(__dirname, '../lambda/validate.ts'),
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: cdk.Duration.seconds(10),
      environment: { QUARANTINE_URL: quarantine.queueUrl },
      logGroup: new logs.LogGroup(this, 'ValidatorLogs', {
        retention: logs.RetentionDays.ONE_WEEK,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      }),
      bundling: { minify: true },
    });
    quarantine.grantSendMessages(validator);

    new events.Rule(this, 'SensorRule', {
      eventBus: bus,
      eventPattern: { source: ['cclab.sensor'], detailType: ['SensorReading'] },
      targets: [new targets.LambdaFunction(validator, {
        deadLetterQueue: deliveryDlq,
        retryAttempts: 2,
        maxEventAge: cdk.Duration.hours(1),
      })],
    });

    new cdk.CfnOutput(this, 'EventBusName', { value: bus.eventBusName });
    new cdk.CfnOutput(this, 'QuarantineQueueUrl', { value: quarantine.queueUrl });
  }
}
