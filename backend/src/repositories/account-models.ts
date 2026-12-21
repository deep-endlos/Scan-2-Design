// Account schemas ported from NestLIKE (server/model User, AuthSession and
// S2dOtpChallenge), with the same collection names, so records can move between
// the two. They live in this service's own database.
import { Schema, type Connection, type Types } from "mongoose";

export interface Account {
  _id: Types.ObjectId;
  name?: string;
  email?: string;
  phone?: string;
  password?: string;
  role: "user" | "admin";
  imageURL?: string;
  isEmailVerified: boolean;
  isPhoneVerified: boolean;
  s2dVerified: boolean;
  isPasswordSet?: boolean;
  status: "active" | "inactive" | "blocked";
  passwordChangedAt?: Date;
}

export interface AuthSession {
  userId: Types.ObjectId;
  accountType: "user" | "admin";
  tokenHash: string;
  familyId: string;
  expiresAt: Date;
  createdAt: Date;
  revokedAt: Date | null;
  familyRevokedAt: Date | null;
  userAgent: string;
  ip: string;
}

export interface OtpChallenge {
  userId: Types.ObjectId;
  codeHash: string;
  expiresAt: Date;
  createdAt: Date;
  /** Wrong guesses; NestLIKE's own challenges have no counter. */
  attempts?: number;
}

const addressSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    phone: { type: String, required: true, trim: true, match: /^\d{10}$/ },
    streetaddress: { type: String, required: true, trim: true, minLength: 10 },
    pincode: {
      type: String,
      required: true,
      trim: true,
      match: /^\d{6}$/,
    },
    city: { type: String, required: true, trim: true },
    state: { type: String, required: true, trim: true },
    country: { type: String, required: true, trim: true, default: "India" },
    tag: {
      type: String,
      required: true,
      enum: ["Home", "Work", "Other"],
      trim: true,
    },
    isDefault: { type: Boolean, default: false },
  },
  { timestamps: true },
);

const otp = {
  otp: { type: String, match: /^\d{6}$/ },
  expiresAt: Date,
};

const userSchema = new Schema<Account>(
  {
    name: { type: String, trim: true, minLength: 3, maxLength: 100 },
    email: {
      type: String,
      trim: true,
      lowercase: true,
      sparse: true,
      unique: true,
    },
    phone: {
      type: String,
      trim: true,
      unique: true,
      sparse: true,
      match: /^\d{10}$/,
    },
    password: { type: String, minLength: 6 },
    role: {
      type: String,
      enum: ["user", "admin"],
      default: "user",
      required: true,
    },
    imageURL: String,
    isEmailVerified: { type: Boolean, default: false },
    isPhoneVerified: { type: Boolean, default: false },
    s2dVerified: { type: Boolean, default: false },
    isPasswordSet: { type: Boolean },
    status: {
      type: String,
      default: "inactive",
      enum: ["active", "inactive", "blocked"],
    },
    passwordChangedAt: Date,
  },
  { timestamps: true },
);
// Stored for NestLIKE; this service never reads them.
(userSchema as Schema).add({
  shippingAddress: String,
  address: [addressSchema],
  reviews: [{ type: Schema.Types.ObjectId, ref: "Reviews" }],
  confirmationToken: String,
  confirmationTokenExpires: Date,
  passwordResetToken: String,
  passwordResetExpires: Date,
  phoneOtp: otp,
  emailOtp: otp,
});

const sessionSchema = new Schema<AuthSession>(
  {
    userId: { type: Schema.Types.ObjectId, required: true },
    accountType: { type: String, enum: ["user", "admin"], required: true },
    tokenHash: { type: String, required: true, unique: true },
    familyId: { type: String, required: true, index: true },
    expiresAt: { type: Date, required: true },
    createdAt: { type: Date, default: Date.now, required: true },
    revokedAt: { type: Date, default: null },
    familyRevokedAt: { type: Date, default: null },
    userAgent: { type: String, default: "" },
    ip: { type: String, default: "" },
  },
  { versionKey: false },
);
sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
sessionSchema.index({ userId: 1, accountType: 1 });

const challengeSchema = new Schema<OtpChallenge>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      unique: true,
    },
    codeHash: { type: String, required: true, select: false },
    expiresAt: { type: Date, required: true },
    createdAt: { type: Date, default: Date.now, required: true },
    attempts: Number,
  },
  { versionKey: false },
);
challengeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export async function createAccountModels(connection: Connection) {
  const models = {
    User: connection.model<Account>("User", userSchema, "users"),
    AuthSession: connection.model<AuthSession>(
      "AuthSession",
      sessionSchema,
      "authsessions",
    ),
    S2dOtpChallenge: connection.model<OtpChallenge>(
      "S2dOtpChallenge",
      challengeSchema,
      "s2dotpchallenges",
    ),
    // Sign-in codes stay apart from S2D verification codes, so neither can
    // consume or overwrite the other.
    LoginChallenge: connection.model<OtpChallenge>(
      "SdLoginChallenge",
      challengeSchema,
      "sd_login_challenges",
    ),
  };
  await Promise.all(Object.values(models).map((model) => model.init()));
  return models;
}
