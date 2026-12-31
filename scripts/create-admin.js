// server/scripts/create-admin.js
import { pathToFileURL } from "node:url";
import { connectDatabase, disconnectDatabase } from "../src/config/database.js";
import { loadEnv } from "../src/config/env.js";
import { User, normalizeEmail } from "../src/models/user.model.js";
import { hashPassword, validatePassword } from "../src/shared/password.js";
import { ACCOUNT_STATUSES, ROLES } from "../src/shared/roles.js";

function readCliArgs(argv = process.argv.slice(2)) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--name" && argv[i + 1]) {
      args.name = argv[i + 1];
      i += 1;
    } else if (token === "--email" && argv[i + 1]) {
      args.email = argv[i + 1];
      i += 1;
    } else if (token === "--password" && argv[i + 1]) {
      args.password = argv[i + 1];
      i += 1;
    }
  }
  return args;
}

export async function bootstrapAdmin({
  name = process.env.ADMIN_NAME,
  email = process.env.ADMIN_EMAIL,
  password = process.env.ADMIN_PASSWORD,
} = {}) {
  if (process.env.NODE_ENV === "production" && !password) {
    throw new Error(
      "ADMIN_PASSWORD must be explicitly provided when NODE_ENV=production.",
    );
  }

  const normalizedName = typeof name === "string" ? name.trim() : "";
  const normalizedEmail = normalizeEmail(email);

  if (!normalizedName) {
    throw new Error("Admin name is required (--name or ADMIN_NAME).");
  }
  if (!normalizedEmail) {
    throw new Error("Admin email is required (--email or ADMIN_EMAIL).");
  }
  if (typeof password !== "string" || password.length === 0) {
    throw new Error(
      "Admin password is required (--password or ADMIN_PASSWORD).",
    );
  }

  validatePassword(password);

  const config = loadEnv();
  await connectDatabase({
    uri: config.MONGODB_URI,
    dbName: config.MONGODB_DB_NAME,
    serverSelectionTimeoutMS: config.MONGODB_SERVER_SELECTION_TIMEOUT_MS,
    maxPoolSize: config.MONGODB_MAX_POOL_SIZE,
    minPoolSize: config.MONGODB_MIN_POOL_SIZE,
  });

  try {
    await User.init();

    const passwordHash = await hashPassword(password);
    const existing = await User.findOne({ email: normalizedEmail });

    if (existing) {
      const nextRoles = Array.from(new Set([...existing.roles, ROLES.ADMIN]));
      existing.name = normalizedName;
      existing.roles = nextRoles;
      existing.status = ACCOUNT_STATUSES.ACTIVE;
      existing.passwordHash = passwordHash;
      if (!existing.emailVerifiedAt) {
        existing.emailVerifiedAt = new Date();
      }
      await existing.save();

      return {
        action: "updated",
        id: String(existing._id),
        email: existing.email,
        roles: existing.roles,
      };
    }

    const created = await User.create({
      name: normalizedName,
      email: normalizedEmail,
      passwordHash,
      roles: [ROLES.ADMIN],
      status: ACCOUNT_STATUSES.ACTIVE,
      emailVerifiedAt: new Date(),
    });

    return {
      action: "created",
      id: String(created._id),
      email: created.email,
      roles: created.roles,
    };
  } finally {
    await disconnectDatabase();
  }
}

const isDirectExecution =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
  const cliArgs = readCliArgs();
  bootstrapAdmin(cliArgs)
    .then((result) => {
      process.stdout.write(
        `Admin ${result.action}: ${result.email} (${result.id}) roles=[${result.roles.join(", ")}]\n`,
      );
      process.exitCode = 0;
    })
    .catch((err) => {
      process.stderr.write(`${err.message}\n`);
      process.exitCode = 1;
    });
}
