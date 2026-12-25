import { useState } from 'react';
import type { Job } from '../../../shared/jobs.ts';
import { errorMessage, UI } from '../lib/messages.ts';
import { Modal } from './modal.tsx';

export function DetailsDialog({ job, onClose }: { job: Job; onClose(): void }) {
  const [copied, setCopied] = useState(false);
  const log = [
    job.error ? `${job.error.code}: ${job.error.message}` : '',
    ...(job.error?.log ?? []),
  ]
    .filter(Boolean)
    .join('\n');
  return (
    <Modal
      title={UI.details}
      onClose={onClose}
      footer={
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard.writeText(log).then(() => setCopied(true));
          }}
        >
          {copied ? UI.copied : UI.copy}
        </button>
      }
    >
      <p>{errorMessage(job.error?.code)}</p>
      <textarea
        className="log"
        readOnly
        rows={12}
        aria-label="Converter log"
        value={log || 'No log was recorded.'}
      />
    </Modal>
  );
}
