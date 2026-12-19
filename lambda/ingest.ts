import type { KinesisStreamEvent, KinesisStreamBatchResponse } from 'aws-lambda';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';

const s3 = new S3Client({});
const BUCKET = process.env.BUCKET_NAME!;
const PREFIX = process.env.PREFIX ?? 'raw/sensor';

interface SensorReading {
  readingId: string;
  truckId: string;
  timestamp: string;
  temperatureC: number;
  slumpMm: number;
  drumRpm?: number;
  siteId?: string;
}

/**
 * Decodes a batch of Kinesis records, drops malformed ones (logged),
 * and writes the good ones as one JSON-lines file per day partition.
 */
export const handler = async (event: KinesisStreamEvent): Promise<KinesisStreamBatchResponse> => {
  const byDay = new Map<string, SensorReading[]>();
  let malformed = 0;

  for (const record of event.Records) {
    try {
      const json = Buffer.from(record.kinesis.data, 'base64').toString('utf8');
      const reading = JSON.parse(json) as SensorReading;
      if (!reading.readingId || !reading.truckId || !reading.timestamp) {
        throw new Error('missing required field');
      }
      const day = reading.timestamp.slice(0, 10); // yyyy-MM-dd
      if (!byDay.has(day)) byDay.set(day, []);
      byDay.get(day)!.push(reading);
    } catch (err) {
      malformed++;
      console.warn(JSON.stringify({ msg: 'malformed record', seq: record.kinesis.sequenceNumber, err: String(err) }));
    }
  }

  // If an S3 write fails we report the whole batch as failed so Lambda retries it
  // (bisectBatchOnError then narrows it down). Malformed records are just dropped + logged.
  try {
    for (const [day, readings] of byDay) {
      const first = event.Records[0].kinesis.sequenceNumber;
      const key = `${PREFIX}/dt=${day}/${first}-${Date.now()}.json`;
      await s3.send(new PutObjectCommand({
        Bucket: BUCKET,
        Key: key,
        Body: readings.map((r) => JSON.stringify(r)).join('\n'),
        ContentType: 'application/x-ndjson',
      }));
    }
  } catch (err) {
    console.error(JSON.stringify({ msg: 's3 write failed', err: String(err) }));
    return { batchItemFailures: [{ itemIdentifier: event.Records[0].kinesis.sequenceNumber }] };
  }

  console.log(JSON.stringify({ msg: 'batch done', received: event.Records.length, malformed }));
  return { batchItemFailures: [] };
};
