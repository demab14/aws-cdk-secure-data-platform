import type { EventBridgeEvent } from 'aws-lambda';
import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';
import schema from '../schemas/sensor-reading.v1.json';

const sqs = new SQSClient({});
const QUARANTINE_URL = process.env.QUARANTINE_URL!;

type JsonType = 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array';
interface Prop { type: JsonType }
const props = schema.properties as Record<string, Prop>;
const required = schema.required as string[];

/**
 * Small, dependency-free validator for the subset of JSON Schema used here
 * (required fields, primitive types, no extra fields). In a real service you'd use
 * a full validator such as Ajv - this keeps the lab easy to read.
 */
export function validate(detail: Record<string, unknown>): string[] {
  const errors: string[] = [];
  for (const field of required) {
    if (!(field in detail)) errors.push(`missing required field: ${field}`);
  }
  for (const [key, value] of Object.entries(detail)) {
    const spec = props[key];
    if (!spec) {
      if (schema.additionalProperties === false) errors.push(`unexpected field: ${key}`);
      continue;
    }
    const actual = Array.isArray(value) ? 'array' : typeof value;
    const ok = spec.type === 'integer' ? Number.isInteger(value) : actual === spec.type;
    if (!ok) errors.push(`field ${key}: expected ${spec.type}, got ${actual}`);
  }
  return errors;
}

export const handler = async (event: EventBridgeEvent<'SensorReading', Record<string, unknown>>) => {
  const errors = validate(event.detail);

  if (errors.length > 0) {
    console.warn(JSON.stringify({ msg: 'schema violation', id: event.id, errors }));
    await sqs.send(new SendMessageCommand({
      QueueUrl: QUARANTINE_URL,
      MessageBody: JSON.stringify({ errors, event }),
    }));
    return { valid: false, errors };
  }

  // In a real system: forward to the next consumer / write to the stream.
  console.log(JSON.stringify({ msg: 'valid event', id: event.id, truckId: event.detail.truckId }));
  return { valid: true };
};
