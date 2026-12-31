// server/src/modules/users/users.service.js
import { User } from "../../models/user.model.js";
import { ServiceUnavailableError } from "../../shared/auth-errors.js";
import { presentUser } from "../../shared/user-presenter.js";

function createNotFoundError(message = "User not found.") {
  const error = new Error(message);
  error.statusCode = 404;
  error.code = "NOT_FOUND";
  error.expose = true;
  return error;
}

export function createUsersService({ userModel = User } = {}) {
  return {
    async getMe(userId) {
      let user;
      try {
        user = await userModel.findById(userId).lean();
      } catch {
        throw new ServiceUnavailableError();
      }

      if (!user) {
        throw createNotFoundError();
      }

      return {
        user: {
          ...presentUser(user),
          phone: user.phone ?? null,
          emailVerifiedAt: user.emailVerifiedAt ?? null,
        },
      };
    },

    async updateMe(userId, updates) {
      const setFields = {};

      if (updates.name !== undefined) {
        setFields.name = updates.name;
      }
      if (updates.phone !== undefined) {
        setFields.phone = updates.phone === "" ? null : updates.phone;
      }
      if (updates.photoURL !== undefined) {
        setFields.photoURL = updates.photoURL === "" ? null : updates.photoURL;
      }

      let updated;
      try {
        updated = await userModel
          .findByIdAndUpdate(
            userId,
            { $set: setFields },
            { new: true, runValidators: true, lean: true },
          )
          .exec();
      } catch (error) {
        if (error?.name === "ValidationError") {
          const validationError = new Error(error.message);
          validationError.statusCode = 400;
          validationError.code = "VALIDATION_ERROR";
          validationError.expose = true;
          throw validationError;
        }
        throw new ServiceUnavailableError();
      }

      if (!updated) {
        throw createNotFoundError();
      }

      return {
        user: {
          ...presentUser(updated),
          phone: updated.phone ?? null,
          emailVerifiedAt: updated.emailVerifiedAt ?? null,
        },
      };
    },
  };
}
