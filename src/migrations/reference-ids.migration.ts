import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';

/** Collection -> reference fields that used to be saved as text or ObjectId. */
const REFERENCE_FIELDS: Record<string, string[]> = {
  bookings: ['client_id', 'lawyer_id'],
  Comments: ['video_id', 'user_id', 'parent_comment_id'],
  customPrices: ['lawyer_id'],
  lawyer_payments: ['payment_id', 'lawyer_id'],
  message_notifications: [
    'recipient_id',
    'sender_id',
    'conversation_id',
    'last_message_id',
  ],
  messages: ['conversation', 'sender'],
  News: ['userId'],
  notifications: ['recipient_id', 'sender_id'],
  payments: ['client_id', 'lawyer_id', 'booking_id'],
  reviews: ['client_id', 'lawyer_id'],
  type_lawyers: ['lawyer_id'],
  Videos: ['user_id'],
};

const REFERENCE_LISTS: Record<string, string[]> = {
  conversations: ['participants'],
  messages: ['readBy'],
};

const toObjectId = (input: string) => ({
  // Text that is not an id stays as it is
  $convert: { input, to: 'objectId', onError: input, onNull: null },
});

/**
 * Reference fields were declared with `Types.ObjectId`, which Nest turns into
 * `Mixed`: ids were stored in whatever type the caller used, and lookups with
 * the other type found nothing. The schemas are fixed; this converts the rows
 * written before that. It runs before the app accepts requests and does
 * nothing once every id has been converted.
 */
@Injectable()
export class ReferenceIdsMigration implements OnApplicationBootstrap {
  private readonly logger = new Logger(ReferenceIdsMigration.name);

  constructor(@InjectConnection() private readonly connection: Connection) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.mergeDuplicatePrices();

    for (const [collection, fields] of Object.entries(REFERENCE_FIELDS)) {
      for (const field of fields) {
        await this.convert(collection, field, toObjectId(`$${field}`));
      }
    }
    for (const [collection, fields] of Object.entries(REFERENCE_LISTS)) {
      for (const field of fields) {
        await this.convert(collection, field, {
          $map: { input: `$${field}`, as: 'id', in: toObjectId('$$id') },
        });
      }
    }
  }

  private async convert(
    collection: string,
    field: string,
    value: object,
  ): Promise<void> {
    const { modifiedCount } = await this.connection
      .collection(collection)
      .updateMany({ [field]: { $type: 'string' } }, [
        { $set: { [field]: value } },
      ]);
    if (modifiedCount > 0) {
      this.logger.log(
        `Converted ${modifiedCount} ${collection}.${field} to ObjectId`,
      );
    }
  }

  /**
   * A lawyer could end up with two prices for one specialization: the default
   * one (ObjectId) and the one they set themselves (text). Bookings only ever
   * saw the second, so that is the one to keep; (lawyer_id, type) is unique.
   */
  private async mergeDuplicatePrices(): Promise<void> {
    const prices = this.connection.collection('customPrices');
    const setByLawyer = await prices
      .find({ lawyer_id: { $type: 'string' } })
      .toArray();
    for (const { lawyer_id, type } of setByLawyer) {
      const id = lawyer_id as unknown as string;
      if (!Types.ObjectId.isValid(id)) continue;
      await prices.deleteOne({ lawyer_id: new Types.ObjectId(id), type });
    }
  }
}
