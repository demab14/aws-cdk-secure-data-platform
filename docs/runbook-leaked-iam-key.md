# Runbook: Leaked IAM access key

**Severity:** High. Treat as an active incident until proven otherwise.
**Typical triggers:** GuardDuty `UnauthorizedAccess:IAMUser/*` or `*CredentialExfiltration*` finding,
GitHub secret-scanning alert, AWS Health/abuse email, or a key seen in logs or Slack.

## 1. Contain (first 15 minutes)
- [ ] Open an incident channel and name an incident lead (usually me) and a scribe.
- [ ] **Deactivate** the key (don't delete it yet, you need it for the investigation):
  `aws iam update-access-key --user-name <user> --access-key-id <AKIA...> --status Inactive`
- [ ] Attach a deny-all policy to the user (`AWSDenyAll`) in case other credentials exist.
- [ ] If it's a role session: revoke active sessions (IAM console → Role → *Revoke active sessions*).
- [ ] If the key was public (GitHub etc.), remove the commit **and** assume it's already been used.

## 2. Investigate (scope the blast radius)
- [ ] CloudTrail Lake / Athena: every API call made by that key in the last 90 days
  (`userIdentity.accessKeyId = 'AKIA...'`). Look for source IPs and regions you don't recognise.
- [ ] What could it do? Review the user's policies. What data could it read (S3, KMS decrypt, Secrets Manager)?
- [ ] Look for persistence: new IAM users, new keys, new roles or trust policies, Lambda functions,
  EC2 instances in unused regions (crypto-mining), changed S3 bucket policies.
- [ ] Check billing / Cost Explorer for unusual spend.

## 3. Eradicate and recover
- [ ] Delete the compromised key. Remove anything the attacker created.
- [ ] Rotate any secrets the key could have read.
- [ ] Issue new credentials, ideally replacing static keys with **SSO / roles / OIDC**.

## 4. Communicate
- [ ] Update the CTO and CISO with a short status: what happened, impact, what's contained, next update time.
- [ ] If personal or customer data may be affected: CISO decides on ICO notification (72-hour clock under UK GDPR).

## 5. Learn (post-mortem within 5 working days, blameless)
- Timeline, root cause, what worked, what didn't.
- Actions that prevent a repeat, for example:
  - SCP / policy: no long-lived IAM user keys. Use SSO for humans and OIDC for CI.
  - Secret scanning + pre-commit hooks (gitleaks / trufflehog).
  - Alarm on `CreateAccessKey` events.
- Record it as ISO 27001 evidence (A.5.24–A.5.28: incident management).
