import {
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  randomUUID,
} from "node:crypto";
import bcrypt from "bcryptjs";
import { SignJWT, jwtVerify, errors } from "jose";
import { Router, type Request, type Response } from "express";
import { Types, type Connection } from "mongoose";
import { z } from "zod";
import { redeemPairingRequestSchema } from "@scan-design/shared";
import {
  createAccountModels,
  type Account,
} from "../repositories/account-models.js";
import { ApiError, parse } from "./errors.js";
import type { AuthenticateAccount } from "./nestlike-auth.js";
import type { PairingRedeemer } from "./scanner-pairing.js";

export interface LocalAuthOptions {
  jwtSecret: string;
  accessMinutes: number;
  refreshDays: number;
  cookieSecure: boolean;
  cookieDomain?: string;
  cookieSameSite: "lax" | "strict" | "none";
  /** Enables signing the native app in from a pairing QR code. */
  redeemPairing?: PairingRedeemer;
  deliverCode: (
    contact: { email?: string; phone?: string; name?: string },
    code: string,
    purpose: "login" | "s2d",
  ) => Promise<void>;
}

const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const authError = (authCode = "INVALID_SESSION") =>
  new ApiError(401, "AUTH_REQUIRED", "Sign in to your NestLIKE account.", {
    authCode,
  });
const otpSchema = z.string().regex(/^\d{6}$/);
const client = z.enum(["web", "scanner"]).default("web");
const emailSchema = z.string().trim().toLowerCase().email().max(254);
const phoneSchema = z.string().regex(/^\d{10}$/);
type Identity = { email: string } | { phone: string };

function cookie(req: Request, name: string) {
  const entry = req
    .get("Cookie")
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(name + "="));
  if (!entry) return undefined;
  try {
    return decodeURIComponent(entry.slice(name.length + 1));
  } catch {
    return undefined;
  }
}
function publicAccount(account: Account) {
  const {
    _id,
    name,
    email,
    phone,
    imageURL,
    status,
    isEmailVerified,
    isPhoneVerified,
    isPasswordSet,
    s2dVerified,
  } = account;
  return {
    _id: _id.toString(),
    name,
    email,
    phone,
    imageURL,
    status,
    isEmailVerified: !!isEmailVerified,
    isPhoneVerified: !!isPhoneVerified,
    isPasswordSet,
    s2dVerified: !!s2dVerified,
  };
}

export async function createLocalAuth(
  connection: Connection,
  options: LocalAuthOptions,
) {
  const { User, AuthSession, S2dOtpChallenge, LoginChallenge } =
    await createAccountModels(connection);
  const secret = new TextEncoder().encode(options.jwtSecret);
  const codeDigest = (id: Types.ObjectId, code: string) =>
    createHmac("sha256", options.jwtSecret)
      .update(`${id}:${code}`)
      .digest("hex");
  const cookieOptions = {
    httpOnly: true,
    secure: options.cookieSecure,
    sameSite: options.cookieSameSite,
    path: "/",
    ...(options.cookieDomain ? { domain: options.cookieDomain } : {}),
  } as const;
  const router = Router();
  const limited = new Map<string, number>();
  let windowStart = Date.now();
  // Scoped to the account routes so the project API keeps its own limits.
  router.use(["/api/auth", "/api/user"], (req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    if (Date.now() - windowStart >= 60_000) {
      limited.clear();
      windowStart = Date.now();
    }
    if (req.method !== "GET") {
      // Behind the local proxy every caller shares one address, so the tight
      // limit follows the identity being signed in.
      const body = (req.body ?? {}) as { email?: unknown; phone?: unknown };
      const identity = String(body.email ?? body.phone ?? "")
        .trim()
        .toLowerCase();
      const address = (req.ip ?? "") + req.baseUrl + req.path;
      for (const [key, limit] of [
        [address, 120],
        [address + " " + identity, 10],
      ] as const) {
        const count = (limited.get(key) ?? 0) + 1;
        limited.set(key, count);
        if (count > limit)
          throw new ApiError(429, "RATE_LIMITED", "Try again shortly.");
      }
    }
    next();
  });
  async function activeAccount(id: string) {
    if (!Types.ObjectId.isValid(id)) return null;
    return User.findOne({ _id: id, status: "active" }).lean<Account>();
  }
  async function accountFor(req: Request) {
    const bearer = req.get("Authorization")?.match(/^Bearer (\S+)$/)?.[1];
    const token = bearer ?? cookie(req, "accessToken");
    if (!token) throw authError("MISSING_ACCESS_TOKEN");
    let payload;
    try {
      ({ payload } = await jwtVerify(token, secret, { algorithms: ["HS256"] }));
    } catch (error) {
      throw authError(
        error instanceof errors.JWTExpired ? "TOKEN_EXPIRED" : "INVALID_TOKEN",
      );
    }
    if (payload.accountType !== "user" || typeof payload._id !== "string")
      throw authError("INVALID_TOKEN");
    const account = await activeAccount(payload._id);
    if (!account) throw authError();
    if (
      account.passwordChangedAt &&
      typeof payload.iat === "number" &&
      account.passwordChangedAt.getTime() > payload.iat * 1000 + 1000
    )
      throw authError();
    // Logout and refresh-token reuse revoke the whole family. A rotation in
    // progress only revokes the replaced refresh token, so it stays signed in.
    if (
      typeof payload.familyId === "string" &&
      (await AuthSession.exists({
        familyId: payload.familyId,
        familyRevokedAt: { $ne: null },
      }))
    )
      throw authError();
    return account;
  }
  const authenticateAccount: AuthenticateAccount = async (req) => {
    const account = await accountFor(req);
    if (!account.s2dVerified)
      throw new ApiError(
        403,
        "FORBIDDEN",
        "Complete your Scan to Design verification.",
      );
    return account._id.toString();
  };
  async function issue(
    account: Account,
    req: Request,
    familyId: string = randomUUID(),
  ) {
    const refresh = randomBytes(32).toString("base64url");
    const access = await new SignJWT({
      _id: account._id.toString(),
      accountType: "user",
      familyId,
      ...(account.name ? { name: account.name } : {}),
      ...(account.email ? { email: account.email } : {}),
    })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt()
      .setExpirationTime(options.accessMinutes + "m")
      .sign(secret);
    const now = new Date();
    await AuthSession.create({
      userId: account._id,
      accountType: "user",
      tokenHash: hash(refresh),
      familyId,
      createdAt: now,
      expiresAt: new Date(now.getTime() + options.refreshDays * 86_400_000),
      revokedAt: null,
      familyRevokedAt: null,
      userAgent: req.get("User-Agent") ?? "",
      ip: req.ip ?? "",
    });
    if (
      await AuthSession.exists({ familyId, familyRevokedAt: { $ne: null } })
    ) {
      await AuthSession.updateMany(
        { familyId, revokedAt: null },
        { $set: { revokedAt: new Date() } },
      );
      throw authError();
    }
    return { accessToken: access, refreshToken: refresh };
  }
  function requireClient(req: Request, mode: "web" | "scanner") {
    // Browsers require the application's checked Origin and receive httpOnly
    // cookies. The native client receives tokens only on an originless request.
    if (
      (mode === "web" && !req.get("Origin")) ||
      (mode === "scanner" && req.get("Origin"))
    )
      throw new ApiError(
        403,
        "FORBIDDEN",
        "Use the authorized sign-in client.",
      );
  }
  function respondSession(
    res: Response,
    account: Account,
    tokens: { accessToken: string; refreshToken: string },
    mode: "web" | "scanner",
  ) {
    if (mode === "scanner")
      return res.json({ user: publicAccount(account), ...tokens });
    res.cookie("accessToken", tokens.accessToken, {
      ...cookieOptions,
      maxAge: options.accessMinutes * 60_000,
    });
    res.cookie("refreshToken", tokens.refreshToken, {
      ...cookieOptions,
      maxAge: options.refreshDays * 86_400_000,
    });
    return res.json({ user: publicAccount(account) });
  }
  function contact(account: Account) {
    if (account.email && account.isEmailVerified)
      return { email: account.email, name: account.name };
    if (account.phone && account.isPhoneVerified)
      return { phone: account.phone, name: account.name };
    throw new ApiError(
      403,
      "FORBIDDEN",
      "Verify your NestLIKE email or phone first.",
    );
  }
  async function sendCode(
    account: Account,
    purpose: "login" | "s2d",
    recipient = contact(account),
  ) {
    const challenges = purpose === "login" ? LoginChallenge : S2dOtpChallenge;
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 600_000);
    const code = String(randomInt(100000, 1000000));
    const codeHash = codeDigest(account._id, code);
    try {
      await challenges.updateOne(
        {
          userId: account._id,
          createdAt: { $lte: new Date(now.getTime() - 30_000) },
        },
        {
          $set: {
            userId: account._id,
            codeHash,
            expiresAt,
            createdAt: now,
            attempts: 0,
          },
        },
        { upsert: true },
      );
    } catch (error) {
      if ((error as { code?: number }).code === 11000)
        throw new ApiError(
          429,
          "RATE_LIMITED",
          "Wait before requesting another code.",
        );
      throw error;
    }
    try {
      await options.deliverCode(recipient, code, purpose);
    } catch {
      await challenges.deleteOne({ userId: account._id, codeHash });
      throw new ApiError(
        503,
        "INTERNAL_ERROR",
        "Verification delivery is unavailable.",
      );
    }
    return expiresAt.toISOString();
  }
  async function consumeCode(
    account: Account,
    purpose: "login" | "s2d",
    code: string,
  ) {
    const challenges = purpose === "login" ? LoginChallenge : S2dOtpChallenge;
    const filter = {
      userId: account._id,
      expiresAt: { $gt: new Date() },
      $or: [{ attempts: { $lt: 5 } }, { attempts: { $exists: false } }],
    };
    const success = await challenges.findOneAndDelete({
      ...filter,
      codeHash: codeDigest(account._id, code),
    });
    if (!success) {
      await challenges.updateOne(filter, { $inc: { attempts: 1 } });
      throw authError("INVALID_CODE");
    }
  }
  async function findLogin(identity: Identity) {
    return User.findOne({ ...identity, status: "active" }).lean<Account>();
  }
  // OTP sign-in follows NestLIKE: an unknown contact gets an inactive account
  // that the first correct code activates. Blocked and deactivated accounts
  // (inactive after a verified contact) are refused.
  const verifiedContact = (account: Account, identity: Identity) =>
    "email" in identity ? !!account.isEmailVerified : !!account.isPhoneVerified;
  const canSignIn = (account: Account, identity: Identity) =>
    account.status === "active"
      ? verifiedContact(account, identity)
      : account.status === "inactive" &&
        !account.isEmailVerified &&
        !account.isPhoneVerified;
  async function otpAccount(identity: Identity): Promise<Account | null> {
    const existing = await User.findOne(identity).lean<Account>();
    if (existing) return existing;
    try {
      // The schema supplies role, inactive status and the unverified flags.
      return (await User.create(identity)).toObject();
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
      return User.findOne(identity).lean<Account>();
    }
  }
  router.post("/api/user/login", async (req, res) => {
    const input = parse(
      z.strictObject({
        email: emailSchema,
        password: z.string().min(1).max(1024),
        client,
      }),
      req.body,
    );
    requireClient(req, input.client);
    const account = await findLogin({ email: input.email });
    if (
      !account?.password ||
      !(await bcrypt.compare(input.password, account.password))
    )
      throw authError("INVALID_CREDENTIALS");
    respondSession(res, account, await issue(account, req), input.client);
  });
  router.post("/api/user/send-otp", async (req, res) => {
    const input = parse(
      z
        .strictObject({
          email: emailSchema.optional(),
          phone: phoneSchema.optional(),
          client,
        })
        .refine(({ email, phone }) => !!email !== !!phone),
      req.body,
    );
    requireClient(req, input.client);
    const identity = input.email
      ? { email: input.email }
      : { phone: input.phone! };
    const account = await otpAccount(identity);
    if (account && canSignIn(account, identity))
      await sendCode(account, "login", { ...identity, name: account.name });
    res.status(202).json({ queued: true });
  });
  router.post("/api/user/verify-otp", async (req, res) => {
    const input = parse(
      z
        .strictObject({
          email: emailSchema.optional(),
          phone: phoneSchema.optional(),
          otp: otpSchema,
          client,
        })
        .refine(({ email, phone }) => !!email !== !!phone),
      req.body,
    );
    requireClient(req, input.client);
    const identity = input.email
      ? { email: input.email }
      : { phone: input.phone! };
    const account = await User.findOne(identity).lean<Account>();
    if (!account || !canSignIn(account, identity))
      throw authError("INVALID_CODE");
    await consumeCode(account, "login", input.otp);
    if (account.status === "inactive") {
      const verified = input.email
        ? { isEmailVerified: true }
        : { isPhoneVerified: true };
      await User.updateOne(
        { _id: account._id, status: "inactive" },
        { $set: { ...verified, status: "active" } },
      );
      Object.assign(account, verified, { status: "active" });
    }
    respondSession(res, account, await issue(account, req), input.client);
  });
  // The app's password sign-in needs a password, and code accounts have none.
  // Only a first password is set here; changing one is not offered.
  router.post("/api/user/set-password", async (req, res) => {
    requireClient(req, "web");
    const account = await accountFor(req);
    const { password } = parse(
      z.strictObject({ password: z.string().min(8).max(72) }),
      req.body,
    );
    if (!account.s2dVerified)
      throw new ApiError(
        403,
        "FORBIDDEN",
        "Complete your Scan to Design verification.",
      );
    const updated = await User.updateOne(
      { _id: account._id, password: { $exists: false } },
      {
        $set: {
          password: await bcrypt.hash(password, 12),
          isPasswordSet: true,
        },
      },
    );
    if (!updated.modifiedCount)
      throw new ApiError(409, "INVALID_REQUEST", "A password is already set.");
    res.json({ success: true });
  });
  const { redeemPairing } = options;
  if (redeemPairing)
    router.post("/api/auth/pairing/redeem", async (req, res) => {
      requireClient(req, "scanner");
      const { code } = parse(redeemPairingRequestSchema, req.body);
      // A presented token must still be valid, so that an expired session is
      // refreshed and checked against the code instead of being replaced.
      const current = req.get("Authorization")
        ? await accountFor(req)
        : undefined;
      const { accountId, projectId } = await redeemPairing(
        code,
        current?._id.toString(),
      );
      if (current) return res.json({ projectId });
      const account = await activeAccount(accountId);
      if (!account?.s2dVerified) throw authError();
      return res.json({
        projectId,
        user: publicAccount(account),
        ...(await issue(account, req)),
      });
    });
  router.get("/api/auth/me", async (req, res) => {
    const account = await accountFor(req);
    const pending =
      !account.s2dVerified &&
      (await S2dOtpChallenge.findOne({
        userId: account._id,
        expiresAt: { $gt: new Date() },
      }));
    res.json({
      user: publicAccount(account),
      s2dChallenge: pending
        ? { pending: true, expiresAt: pending.expiresAt.toISOString() }
        : { pending: false },
    });
  });
  router.post("/api/auth/s2d/send-code", async (req, res) => {
    requireClient(req, req.get("Authorization") ? "scanner" : "web");
    const account = await accountFor(req);
    if (account.s2dVerified) {
      res.json({ verified: true });
      return;
    }
    res
      .status(202)
      .json({ queued: true, expiresAt: await sendCode(account, "s2d") });
  });
  router.post("/api/auth/s2d/verify-code", async (req, res) => {
    requireClient(req, req.get("Authorization") ? "scanner" : "web");
    const account = await accountFor(req);
    const { code } = parse(z.strictObject({ code: otpSchema }), req.body);
    if (!account.s2dVerified) {
      await consumeCode(account, "s2d", code);
      await User.updateOne(
        { _id: account._id, status: "active" },
        { $set: { s2dVerified: true } },
      );
    }
    res.json({ verified: true });
  });
  router.post("/api/auth/refresh", async (req, res) => {
    const input = parse(
      z.strictObject({ client, refreshToken: z.string().optional() }),
      req.body ?? {},
    );
    requireClient(req, input.client);
    const presented =
      input.client === "scanner"
        ? input.refreshToken
        : cookie(req, "refreshToken");
    if (!presented) throw authError("INVALID_REFRESH");
    const now = new Date();
    const tokenHash = hash(presented);
    // Returns the session as it was before this revocation.
    const old = await AuthSession.findOneAndUpdate(
      {
        tokenHash,
        accountType: "user",
        revokedAt: null,
        expiresAt: { $gt: now },
      },
      { $set: { revokedAt: now } },
    );
    if (!old) {
      const reused = await AuthSession.findOne({
        tokenHash,
        accountType: "user",
        revokedAt: { $ne: null },
      });
      if (reused)
        await AuthSession.updateMany(
          { familyId: reused.familyId, accountType: "user" },
          { $set: { revokedAt: now, familyRevokedAt: now } },
        );
      throw authError("INVALID_REFRESH");
    }
    const account = await activeAccount(old.userId.toString());
    if (!account) throw authError("INVALID_REFRESH");
    respondSession(
      res,
      account,
      await issue(account, req, old.familyId),
      input.client,
    );
  });
  router.post("/api/auth/refresh/logout", async (req, res) => {
    const input = parse(
      z.strictObject({ client, refreshToken: z.string().optional() }),
      req.body ?? {},
    );
    requireClient(req, input.client);
    const presented =
      input.client === "scanner"
        ? input.refreshToken
        : cookie(req, "refreshToken");
    if (presented) {
      const session = await AuthSession.findOne({
        tokenHash: hash(presented),
        accountType: "user",
      });
      if (session)
        await AuthSession.updateMany(
          { familyId: session.familyId, accountType: "user" },
          { $set: { revokedAt: new Date(), familyRevokedAt: new Date() } },
        );
    }
    res.clearCookie("accessToken", cookieOptions);
    res.clearCookie("refreshToken", cookieOptions);
    res.json({ success: true });
  });
  return {
    router,
    authenticateAccount,
    isAccountActive: async (id: string) =>
      !!(await activeAccount(id))?.s2dVerified,
  };
}
