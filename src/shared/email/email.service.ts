import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { MAIL_QUEUE, MailJob } from './email.queue';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createTransport, Transporter } from 'nodemailer';

@Injectable()
export class EmailService {
  private readonly transporter: Transporter;
  private readonly senderName: string;
  private readonly senderEmail: string;

  constructor(
    private readonly configService: ConfigService,
    @InjectQueue(MAIL_QUEUE) private readonly mailQueue: Queue<MailJob>,
  ) {
    const host =
      this.configService.get<string>('MAIL.MAIL_HOST') ||
      this.configService.get<string>('MAIL_HOST') ||
      'smtp.gmail.com';
    const port =
      this.configService.get<number>('MAIL.MAIL_PORT') ||
      this.configService.get<number>('MAIL_PORT') ||
      587;
    const user =
      this.configService.get<string>('MAIL.MAIL_USER') ||
      this.configService.get<string>('MAIL_USER') ||
      '';
    const pass =
      this.configService.get<string>('MAIL.MAIL_PASS') ||
      this.configService.get<string>('MAIL_PASS') ||
      '';

    this.senderName =
      this.configService.get<string>('MAIL.MAIL_SENDER_NAME') ||
      this.configService.get<string>('MAIL_SENDER_NAME') ||
      'LAWOH';
    this.senderEmail =
      this.configService.get<string>('MAIL.MAIL_SENDER_EMAIL') ||
      this.configService.get<string>('MAIL_SENDER_EMAIL') ||
      user;

    this.transporter = createTransport({
      host,
      port,
      secure: port === 465,
      auth: {
        user,
        pass,
      },
    });
  }

  /**
   * Queue an email. The request does not wait for SMTP, and a failed delivery
   * is retried in the background.
   */
  async sendMail(
    to: string,
    subject: string,
    text: string,
    html?: string,
  ): Promise<void> {
    await this.mailQueue.add(
      'send',
      { to, subject, text, html },
      {
        attempts: 5,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: true,
        removeOnFail: { age: 24 * 3600 },
      },
    );
  }

  /** Talk to the SMTP server. Only the mail worker should call this. */
  async deliver({ to, subject, text, html }: MailJob) {
    try {
      return await this.transporter.sendMail({
        from: `"${this.senderName}" <${this.senderEmail}>`,
        to,
        subject,
        text,
        html,
      });
    } catch (error: any) {
      Logger.error(
        `Error sending email to ${to}: ${error.message}`,
        'EmailService',
      );
      throw new Error(`Email sending failed: ${error.message}`);
    }
  }
}
