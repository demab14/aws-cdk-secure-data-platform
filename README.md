# cloudcycle-lab

A hands-on AWS lab built in **AWS CDK + TypeScript** that covers the stack in the Cloud Cycle
*Senior DevOps Engineer (Cloud Security and Data Platform)* role:

| Stack | Lab | JD line it proves |
|---|---|---|
| `CcLab-Storage` | 1. CDK basics: KMS key + locked-down S3 | IaC (AWS CDK), KMS |
| `CcLab-Pipeline` | 2. Kinesis → Lambda → S3 → Glue → Athena | Data pipelines on AWS, serverless |
| `CcLab-Schema` | 3. EventBridge Schema Registry + validation + quarantine | Designing and enforcing schemas |
| `CcLab-Security` | 4. GuardDuty, Security Hub, alerts, auto-fix | Security posture, detection and response |
| `CcLab-Bedrock` | 5. Scoped model access, invocation logging, guardrail | Moving developer AI tools to Bedrock |
| `CcLab-GithubOidc` + `.github/workflows/cdk.yml` | 6. CI/CD with OIDC, schema checks | GitHub Actions |

```
 sensor_generator.py ──► Kinesis ──► Lambda (TS) ──► S3 (KMS, dt= partitions) ──► Glue table ──► Athena
                     └─► EventBridge bus ──► validator Lambda ──► valid / quarantine SQS
 GuardDuty + Security Hub ──► EventBridge ──► SNS email
 CloudTrail (S3 made public) ──► EventBridge ──► remediation Lambda ──► SNS email
 Developer role ──► Bedrock (1 model only) + Guardrail ──► invocation logs (S3 + CloudWatch)
```

---

## 0. One-time setup (Fri 18 or Sat 19 Dec)

```bash
# Tools
node -v                 # need 20+ (22 recommended)
aws --version           # AWS CLI v2
pip install boto3

# Login (use your own profile name)
aws sso login --profile personal        # or: aws configure --profile personal
export AWS_PROFILE=personal
export AWS_REGION=eu-west-2

# Install and bootstrap CDK (once per account/region)
npm install
npx cdk bootstrap aws://$(aws sts get-caller-identity --query Account --output text)/eu-west-2
```

**Before anything else, set a billing alarm** (Billing console → Budgets → £10 monthly budget with email alert).

Set your email for security alerts in `cdk.json` → `context.alertEmail`.

---

## Lab 1: CDK + TypeScript basics (Sat 19 Dec)

```bash
npx cdk synth CcLab-Storage      # see the CloudFormation CDK generates
npx cdk diff CcLab-Storage       # what would change
npx cdk deploy CcLab-Storage
```

**Check:** in the S3 console, the bucket shows *SSE-KMS*, *Block all public access: On*, versioning on.
Upload a file with `aws s3 cp README.md s3://<bucket>/test.txt`, then open the *Permissions* tab: the bucket
policy CDK generated denies any request that isn't over TLS (`enforceSSL`).

**Learn:** open `lib/storage-stack.ts`. Note how `encryptionKey`, `enforceSSL` and `blockPublicAccess` are one
line each. Compare with how much Terraform you'd write for the same thing.

**Say in the interview:** "In CDK the secure defaults are built into the construct, so developers can't easily forget them."

---

## Lab 2: Streaming data pipeline (Tue 22 – Wed 23 Dec)

```bash
npx cdk deploy CcLab-Pipeline     # also deploys CcLab-Storage if needed
python3 scripts/sensor_generator.py kinesis --stream cclab-sensor-readings --count 500
```

Wait ~30 seconds, then in **Athena** (workgroup `cclab`):

```sql
SELECT truckid,
       round(avg(temperaturec), 1) AS avg_temp_c,
       round(avg(slumpmm), 0)      AS avg_slump_mm,
       count(*)                    AS readings
FROM cclab.sensor_readings
WHERE dt = cast(current_date AS varchar)
GROUP BY truckid
ORDER BY avg_temp_c DESC;
```

**Check:** CloudWatch logs for `cclab-ingest` show `batch done`. S3 has `raw/sensor/dt=YYYY-MM-DD/` files.

**Learn:** in `lib/pipeline-stack.ts`, look at:
- `bisectBatchOnError` + `onFailure: SqsDlq`: one bad batch can't block the shard forever
- **Partition projection**: no Glue crawler, Athena calculates partitions from the path
- `bytesScannedCutoffPerQuery`: a cost guardrail on Athena

**Stretch:** convert the output to Parquet with Kinesis Data Firehose and explain why (columnar format, ~90% less data scanned).

---

## Lab 3: Schemas as contracts (Thu 24 Dec)

```bash
npx cdk deploy CcLab-Schema
python3 scripts/sensor_generator.py eventbridge --bus cclab-bus --count 50 --bad-ratio 0.2
aws sqs receive-message --queue-url <QuarantineQueueUrl output> --max-number-of-messages 5
```

**Check:** the EventBridge console → *Schema registry* → `cclab-contracts` shows the schema.
Invalid events land in `cclab-invalid-events` with the reason.

**Try a breaking change:** edit `schemas/sensor-reading.v1.json` and add `"moisture"` to `required`, then:

```bash
git show HEAD:schemas/sensor-reading.v1.json > /tmp/old.json
python3 scripts/check_schema_compat.py /tmp/old.json schemas/sensor-reading.v1.json   # fails
```

Undo it, then add `moisture` as an **optional** property instead: it passes. That is the rule you'd explain to Ed.

**Say in the interview:** "One schema file is the source of truth. It's published to the registry, used for
runtime validation, and checked in CI so breaking changes can't merge. Bad events are quarantined, not lost."

---

## Lab 4: Security posture (Sun 20 Dec + Mon 28 Dec)

> If GuardDuty / Security Hub / a CloudTrail trail is already on in your account, deploy with
> `-c enableGuardDuty=false`, `-c enableSecurityHub=false` or `-c createTrail=false`.

```bash
npx cdk deploy CcLab-Security
# confirm the SNS subscription email you receive

# DETECT: generate fake GuardDuty findings
DET=$(aws guardduty list-detectors --query 'DetectorIds[0]' --output text)
aws guardduty create-sample-findings --detector-id $DET \
  --finding-types "UnauthorizedAccess:IAMUser/InstanceCredentialExfiltration.OutsideAWS"
# -> you should get an email within ~5 min

# RESPOND: make a test bucket public and watch it get fixed
aws s3 mb s3://cclab-public-test-$RANDOM
aws s3api delete-public-access-block --bucket <that-bucket>
# -> within ~1-2 min Block Public Access is back on and you get an email saying who did it
```

**Check:** Security Hub → *Security standards*. Look at your score and the top 5 failed controls.
Pick 2 and be ready to explain how you'd fix them.

**Then write/read** `docs/runbook-leaked-iam-key.md`. This is your incident-response story.

---

## Lab 5: Bedrock (Tue 29 Dec)

> Check the model is available in your region:
> `aws bedrock list-foundation-models --region eu-west-2 --query "modelSummaries[?contains(modelId,'claude')].modelId"`
> If not, pick another model ID in `cdk.json` or deploy this stack in another region
> (`AWS_REGION=eu-west-1 npx cdk deploy CcLab-Bedrock`). If the console asks you to request model access, do that first.

```bash
npx cdk deploy CcLab-Bedrock
python3 scripts/invoke_bedrock.py --guardrail-id <GuardrailId output> \
  --prompt "Explain Kinesis vs EventBridge in 3 bullets"
python3 scripts/invoke_bedrock.py --guardrail-id <GuardrailId output> \
  --prompt "My key is AKIAIOSFODNN7EXAMPLE, can you check it?"    # blocked by guardrail
```

**Check:** CloudWatch log group `/cclab/bedrock/invocations` has both calls, including the prompt.

**Test least privilege:** assume `cclab-bedrock-developer` and call a *different* model ID → `AccessDenied`.

**Stretch:** enforce the guardrail with an IAM condition on `bedrock:GuardrailIdentifier` so developers
*can't* call the model without it.

---

## Lab 6: CI/CD with OIDC (Thu 31 Dec)

```bash
# 1. Push this repo to GitHub (e.g. demab14/aws-cdk-secure-data-platform)
# 2. Create the OIDC provider + deploy role
npx cdk deploy CcLab-GithubOidc -c githubRepo=demab14/aws-cdk-secure-data-platform
# 3. In GitHub: Settings -> Secrets -> Actions -> AWS_DEPLOY_ROLE_ARN = <GithubDeployRoleArn output>
# 4. Settings -> Environments -> create "lab" with yourself as required reviewer
```

Open a PR that changes the schema. The workflow runs type checks and the schema compatibility check, then posts
`cdk diff` on the PR. Merging to `main` deploys after your approval.

---

## Cost and cleanup

Rough costs if you **destroy after each session**: well under £5 for the whole plan.

| Resource | Cost |
|---|---|
| Kinesis (1 provisioned shard) | ~$0.015/hour (~$11/month if left running!) |
| KMS key | ~$1/month while it exists |
| GuardDuty / Security Hub | 30-day free trial, then charged. **Disable before the trial ends** |
| CloudTrail (first management trail) | Free, plus a few pence of S3 |
| Lambda, SQS, SNS, EventBridge | Within free tier for this lab |
| Athena | $5 per TB scanned (this lab scans KB) |
| Bedrock Haiku | Fractions of a penny per call |

```bash
npx cdk destroy CcLab-Pipeline        # do this after every Lab 2 session
npx cdk destroy --all                 # full cleanup
```

After `destroy`, GuardDuty/Security Hub are disabled with the stack. If you turned them on with
`enable...=false` (already existing), turn them off manually in the console when you're done.

---

## Quick checks (no AWS needed)

```bash
npx tsc --noEmit                         # type-check everything
npm run check:validator                  # validator logic
python3 scripts/sensor_generator.py print --count 5 --bad-ratio 0.4
CDK_DEFAULT_ACCOUNT=123456789012 npx cdk synth --all -q
```

See `docs/interview-talking-points.md` for how each lab maps to questions Ed might ask.
