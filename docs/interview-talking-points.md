# Interview talking points: Cloud Cycle (Ed Waugh, CTO), Mon 4 Jan 2027, 1:30pm

Opening line about the repo:
> "To get hands-on with your stack over the holidays, I built a small version of it in CDK and TypeScript:
> a sensor pipeline on Kinesis, schema validation on EventBridge, GuardDuty and Security Hub with
> auto-remediation, and a locked-down Bedrock setup."

| If Ed asks… | Point to | Key sentence |
|---|---|---|
| "How comfortable are you with CDK?" | Lab 1, all stacks | "My production IaC is Terraform. I've built this whole lab in CDK TypeScript. Constructs map closely to Terraform modules, and I like that secure defaults are built into the construct." |
| "How would you enforce schemas?" | Lab 3 | "One schema file is the source of truth: published to the registry, used for runtime validation, and checked in CI so breaking changes can't merge. Breaking changes get a new version." |
| "What counts as a breaking change?" | `check_schema_compat.py` | "Removing a field, changing a type, or adding a new required field. Adding an optional field is safe." |
| "A schema change affects data science and product. How do you manage it?" | Lab 3 | "A short RFC in the repo, review from each consuming team, run both versions side by side, then retire the old one with a date." |
| "Kinesis or EventBridge?" | Labs 2 + 3 | "Kinesis for high-volume, ordered streams like sensor data, with replay. EventBridge for routing business events to many consumers with content filtering." |
| "What happens when a record fails?" | Lab 2 | "Bisect the batch to isolate the bad record, retry a limited number of times, then send it to a DLQ so the shard isn't blocked." |
| "How would you own our security posture?" | Lab 4 | "Prevent, detect, respond, prove. GuardDuty and Security Hub across all accounts, every HIGH finding reaches a human, common misconfigurations fix themselves, and evidence feeds ISO 27001." |
| "Walk me through an incident." | `runbook-leaked-iam-key.md` | Contain → investigate → eradicate → communicate → blameless post-mortem. |
| "How would you roll out Bedrock?" | Lab 5 | "IAM scoped to approved models only, guardrails that block secrets and mask personal data, invocation logging for audit, and data stays in our account." |
| "CI/CD?" | Lab 6 | "GitHub Actions with OIDC, so there are no AWS keys in GitHub. The role is scoped to one repo and branch, `cdk diff` is posted on every PR, and deploys need approval." |
| "Cost awareness?" | README costs table | "ARM Lambdas, S3 bucket keys to cut KMS calls, an Athena scan cap, partition projection instead of crawlers, short log retention." |

Be honest about scope: this is a lab, not production. The point is that you have **built** each piece, can explain
the trade-offs, and know what you'd add for production (multi-account, SCPs, Firehose to Parquet, proper Ajv validation).
