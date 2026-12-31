// server/src/shared/user-presenter.js

function resolveUserId(source) {
  const id = source._id ?? source.id;
  return id === undefined || id === null ? undefined : String(id);
}

export function presentUser(user) {
  if (!user || typeof user !== "object") {
    throw new TypeError("A user record is required.");
  }

  const source = typeof user.toObject === "function" ? user.toObject() : user;
  const id = resolveUserId(source);

  if (!id) {
    throw new TypeError("A user record must include an id.");
  }

  return {
    id,
    name: source.name,
    email: source.email,
    photoURL: source.photoURL ?? null,
    roles: Array.isArray(source.roles) ? [...source.roles] : [],
    status: source.status,
  };
}
