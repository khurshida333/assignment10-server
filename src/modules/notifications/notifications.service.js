//server/src/modules/notifications/notifications.service.js
import { Notification } from "../../models/notification.model.js";
import { ROLES } from "../../shared/roles.js";
import { ResourceNotFoundError } from "../../shared/api-errors.js";

function presentNotification(doc) {
  return {
    id: String(doc._id),
    recipientUserId: doc.recipientUserId ? String(doc.recipientUserId) : null,
    recipientRole: doc.recipientRole ?? null,
    type: doc.type,
    title: doc.title,
    message: doc.message,
    actionUrl: doc.actionUrl ?? null,
    metadata: doc.metadata ?? {},
    isRead: Boolean(doc.isRead),
    readAt: doc.readAt ?? null,
    createdAt: doc.createdAt,
  };
}

function buildAudienceFilter(user) {
  const roles = Array.isArray(user?.roles) ? user.roles : [];
  const orConditions = [{ recipientUserId: user.id }];

  if (roles.includes(ROLES.ADMIN)) {
    orConditions.push({ recipientRole: ROLES.ADMIN });
  }

  return { $or: orConditions };
}

export function createNotificationsService({
  notificationModel = Notification,
  now = () => new Date(),
} = {}) {
  async function createNotification({
    recipientUserId = null,
    recipientRole = null,
    type,
    title,
    message,
    actionUrl = null,
    metadata = {},
  }) {
    const doc = await notificationModel.create({
      recipientUserId,
      recipientRole,
      type,
      title,
      message,
      actionUrl,
      metadata,
    });
    return presentNotification(doc);
  }

  async function listForUser(user, { unreadOnly = false, limit = 50 } = {}) {
    const baseFilter = buildAudienceFilter(user);
    const listFilter = unreadOnly
      ? { $and: [baseFilter, { isRead: false }] }
      : baseFilter;

    const [items, unreadCount] = await Promise.all([
      notificationModel
        .find(listFilter)
        .sort({ createdAt: -1 })
        .limit(limit)
        .lean(),
      notificationModel.countDocuments({
        $and: [baseFilter, { isRead: false }],
      }),
    ]);

    return {
      items: items.map(presentNotification),
      unreadCount,
    };
  }

  async function markRead(user, notificationId) {
    const baseFilter = buildAudienceFilter(user);
    const updated = await notificationModel.findOneAndUpdate(
      { $and: [{ _id: notificationId }, baseFilter] },
      { $set: { isRead: true, readAt: now() } },
      { new: true },
    );

    if (!updated) {
      throw new ResourceNotFoundError("Notification not found.");
    }

    return { notification: presentNotification(updated) };
  }

  async function markAllRead(user) {
    const baseFilter = buildAudienceFilter(user);
    const result = await notificationModel.updateMany(
      { $and: [baseFilter, { isRead: false }] },
      { $set: { isRead: true, readAt: now() } },
    );

    return { updatedCount: result.modifiedCount ?? 0 };
  }

  return Object.freeze({
    createNotification,
    listForUser,
    markRead,
    markAllRead,
  });
}
