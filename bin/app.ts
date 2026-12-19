#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib';
import { StorageStack } from '../lib/storage-stack';
import { PipelineStack } from '../lib/pipeline-stack';
import { SchemaStack } from '../lib/schema-stack';
import { SecurityStack } from '../lib/security-stack';
import { BedrockStack } from '../lib/bedrock-stack';
import { GithubOidcStack } from '../lib/github-oidc-stack';

const app = new cdk.App();

const env = {
  account: process.env.CDK_DEFAULT_ACCOUNT,
  region: process.env.CDK_DEFAULT_REGION ?? 'eu-west-2',
};

// Tag everything so you can find (and cost-track) lab resources easily.
cdk.Tags.of(app).add('project', 'cloudcycle-lab');
cdk.Tags.of(app).add('owner', 'ademola');

// Lab 1 - CDK basics: KMS key + locked-down S3 bucket
const storage = new StorageStack(app, 'CcLab-Storage', { env });

// Lab 2 - Kinesis -> Lambda -> S3 -> Glue/Athena
new PipelineStack(app, 'CcLab-Pipeline', {
  env,
  dataBucket: storage.dataBucket,
  dataKey: storage.dataKey,
});

// Lab 3 - EventBridge Schema Registry + validation + DLQ
new SchemaStack(app, 'CcLab-Schema', { env });

// Lab 4 - GuardDuty, Security Hub, alerting, auto-remediation
new SecurityStack(app, 'CcLab-Security', {
  env,
  alertEmail: app.node.tryGetContext('alertEmail'),
  enableGuardDuty: app.node.tryGetContext('enableGuardDuty') !== 'false',
  enableSecurityHub: app.node.tryGetContext('enableSecurityHub') !== 'false',
  createTrail: app.node.tryGetContext('createTrail') !== 'false',
});

// Lab 5 - Bedrock: scoped model access, invocation logging, guardrail
new BedrockStack(app, 'CcLab-Bedrock', {
  env,
  modelId: app.node.tryGetContext('bedrockModelId'),
});

// Lab 6 - GitHub Actions OIDC deploy role (only if githubRepo is set)
const githubRepo = app.node.tryGetContext('githubRepo'); // e.g. "demab14/cloudcycle-lab"
if (githubRepo) {
  new GithubOidcStack(app, 'CcLab-GithubOidc', { env, githubRepo });
}
