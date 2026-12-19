import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as kinesis from 'aws-cdk-lib/aws-kinesis';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as nodejs from 'aws-cdk-lib/aws-lambda-nodejs';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import * as glue from 'aws-cdk-lib/aws-glue';
import * as athena from 'aws-cdk-lib/aws-athena';
import * as logs from 'aws-cdk-lib/aws-logs';
import { KinesisEventSource, SqsDlq } from 'aws-cdk-lib/aws-lambda-event-sources';
import * as path from 'path';

export interface PipelineStackProps extends cdk.StackProps {
  dataBucket: s3.IBucket;
  dataKey: kms.IKey;
}

/**
 * LAB 2 - Streaming data pipeline.
 *
 * sensor_generator.py -> Kinesis -> Lambda (TypeScript) -> S3 (dt= partitions)
 *                                                      -> Glue table -> Athena
 *
 * Talking points:
 *  - Partition projection: Athena works out partitions itself, no crawler to run or pay for.
 *  - Failed batches go to an SQS DLQ instead of blocking the shard forever.
 *  - bisectBatchOnError isolates the single bad record.
 */
export class PipelineStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: PipelineStackProps) {
    super(scope, id, props);

    // 1 provisioned shard is the cheapest option for a lab (~$0.015/hour).
    const stream = new kinesis.Stream(this, 'SensorStream', {
      streamName: 'cclab-sensor-readings',
      shardCount: 1,
      retentionPeriod: cdk.Duration.hours(24),
      encryption: kinesis.StreamEncryption.MANAGED,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const dlq = new sqs.Queue(this, 'IngestDlq', {
      queueName: 'cclab-ingest-dlq',
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
      retentionPeriod: cdk.Duration.days(4),
    });

    const ingestFn = new nodejs.NodejsFunction(this, 'IngestFn', {
      functionName: 'cclab-ingest',
      entry: path.join(__dirname, '../lambda/ingest.ts'),
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64, // cheaper
      memorySize: 256,
      timeout: cdk.Duration.seconds(30),
      environment: {
        BUCKET_NAME: props.dataBucket.bucketName,
        PREFIX: 'raw/sensor',
      },
      logGroup: new logs.LogGroup(this, 'IngestLogs', {
        retention: logs.RetentionDays.ONE_WEEK,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      }),
      bundling: { minify: true, sourceMap: false },
    });

    // Least privilege: CDK grants write to the bucket + encrypt with the key, nothing else.
    props.dataBucket.grantPut(ingestFn, 'raw/sensor/*');
    props.dataKey.grantEncrypt(ingestFn);

    ingestFn.addEventSource(new KinesisEventSource(stream, {
      startingPosition: lambda.StartingPosition.LATEST,
      batchSize: 100,
      maxBatchingWindow: cdk.Duration.seconds(10),
      retryAttempts: 2,
      bisectBatchOnError: true,
      reportBatchItemFailures: true,
      onFailure: new SqsDlq(dlq),
    }));

    // ---- Glue catalog + Athena ----
    const db = new glue.CfnDatabase(this, 'GlueDb', {
      catalogId: this.account,
      databaseInput: { name: 'cclab', description: 'Cloud Cycle lab sensor data' },
    });

    const location = `s3://${props.dataBucket.bucketName}/raw/sensor/`;
    const table = new glue.CfnTable(this, 'SensorTable', {
      catalogId: this.account,
      databaseName: 'cclab',
      tableInput: {
        name: 'sensor_readings',
        tableType: 'EXTERNAL_TABLE',
        parameters: {
          'classification': 'json',
          'projection.enabled': 'true',
          'projection.dt.type': 'date',
          'projection.dt.format': 'yyyy-MM-dd',
          'projection.dt.range': '2026-01-01,NOW',
          'projection.dt.interval': '1',
          'projection.dt.interval.unit': 'DAYS',
          'storage.location.template': `${location}dt=\${dt}/`,
        },
        partitionKeys: [{ name: 'dt', type: 'string' }],
        storageDescriptor: {
          location,
          inputFormat: 'org.apache.hadoop.mapred.TextInputFormat',
          outputFormat: 'org.apache.hadoop.hive.ql.io.HiveIgnoreKeyTextOutputFormat',
          serdeInfo: { serializationLibrary: 'org.openx.data.jsonserde.JsonSerDe' },
          columns: [
            { name: 'readingid', type: 'string' },
            { name: 'truckid', type: 'string' },
            { name: 'timestamp', type: 'string' },
            { name: 'temperaturec', type: 'double' },
            { name: 'slumpmm', type: 'double' },
            { name: 'drumrpm', type: 'double' },
            { name: 'siteid', type: 'string' },
          ],
        },
      },
    });
    table.addResourceDependency(db);

    const wg = new athena.CfnWorkGroup(this, 'AthenaWg', {
      name: 'cclab',
      recursiveDeleteOption: true,
      workGroupConfiguration: {
        enforceWorkGroupConfiguration: true,
        bytesScannedCutoffPerQuery: 1_000_000_000, // 1 GB safety cap
        resultConfiguration: {
          outputLocation: `s3://${props.dataBucket.bucketName}/athena-results/`,
          encryptionConfiguration: {
            encryptionOption: 'SSE_KMS',
            kmsKey: props.dataKey.keyArn,
          },
        },
      },
    });

    new cdk.CfnOutput(this, 'StreamName', { value: stream.streamName });
    new cdk.CfnOutput(this, 'AthenaWorkgroup', { value: wg.name });
    new cdk.CfnOutput(this, 'DlqUrl', { value: dlq.queueUrl });
  }
}
