// SQS helpers. The message body is always { jobId }: the queue only says which
// job to run, all other state lives in the database.
import {
  ChangeMessageVisibilityCommand,
  DeleteMessageCommand,
  ReceiveMessageCommand,
  SendMessageCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';
import { config } from './config.js';

// After this many seconds without a heartbeat, SQS hands the message to another worker.
export const VISIBILITY_TIMEOUT_S = 300;

const QueueUrl = config.sqsQueueUrl;
const sqs = new SQSClient({ region: config.awsRegion, endpoint: config.awsEndpointUrl });

export async function sendExportMessage(jobId) {
  await sqs.send(new SendMessageCommand({ QueueUrl, MessageBody: JSON.stringify({ jobId }) }), {
    // An HTTP request is waiting for this, so do not retry for long.
    abortSignal: AbortSignal.timeout(5000),
  });
}

// Long poll: waits up to 20s for a message. Returns undefined if there is none.
export async function receiveMessage() {
  const { Messages } = await sqs.send(
    new ReceiveMessageCommand({
      QueueUrl,
      MaxNumberOfMessages: 1,
      WaitTimeSeconds: 20,
      VisibilityTimeout: VISIBILITY_TIMEOUT_S,
    }),
  );
  return Messages?.[0];
}

export async function changeVisibility(message, seconds) {
  await sqs.send(
    new ChangeMessageVisibilityCommand({
      QueueUrl,
      ReceiptHandle: message.ReceiptHandle,
      VisibilityTimeout: seconds,
    }),
  );
}

export async function deleteMessage(message) {
  await sqs.send(new DeleteMessageCommand({ QueueUrl, ReceiptHandle: message.ReceiptHandle }));
}
