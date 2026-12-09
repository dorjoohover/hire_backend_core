import { EmailLogType } from 'src/base/constants';

export interface EmailJobPayload {
  logId?: number;
  type: EmailLogType;
  to: string;
  subject: string;
  html: string;
  attachments?: any[];
  /** №5: жишээ нь List-Unsubscribe. */
  headers?: Record<string, string>;
  meta?: Record<string, any>;
}
