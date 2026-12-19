#!/usr/bin/env python3
"""
Lab 5: call the approved model through the guardrail.

  python3 scripts/invoke_bedrock.py --guardrail-id <GuardrailId output> \
      --prompt "Explain Kinesis vs EventBridge in 3 bullets"

Try a blocked one:
  --prompt "Here is my key AKIAIOSFODNN7EXAMPLE, is it valid?"

Then look in CloudWatch log group /cclab/bedrock/invocations - every call is logged.
To test least privilege, assume the cclab-bedrock-developer role and try a different modelId.
"""
import argparse
import boto3


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--model-id", default="eu.anthropic.claude-haiku-5-5")
    p.add_argument("--guardrail-id", required=True)
    p.add_argument("--guardrail-version", default="DRAFT")
    p.add_argument("--prompt", required=True)
    a = p.parse_args()

    client = boto3.client("bedrock-runtime")
    resp = client.converse(
        modelId=a.model_id,
        messages=[{"role": "user", "content": [{"text": a.prompt}]}],
        inferenceConfig={"maxTokens": 300},
        guardrailConfig={"guardrailIdentifier": a.guardrail_id, "guardrailVersion": a.guardrail_version},
    )
    print("stopReason:", resp["stopReason"])  # 'guardrail_intervened' when blocked
    print(resp["output"]["message"]["content"][0]["text"])


if __name__ == "__main__":
    main()
