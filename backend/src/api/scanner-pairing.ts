import { createHash, randomBytes } from "node:crypto";
import type { Request } from "express";
import type { Connection } from "mongoose";
import { z } from "zod";
import {
  scannerPairingRequestSchema,
  scannerPairingResponseSchema,
} from "@scan-design/shared";
import { ApiError } from "./errors.js";

type Channel = z.infer<typeof scannerPairingRequestSchema>["channel"];
type PairingResponse = z.infer<typeof scannerPairingResponseSchema>;

export type ScannerPairingIssuer = (
  request: Request,
  projectId: string,
  channel: Channel,
) => Promise<PairingResponse>;

interface PairingInvitation {
  _id: string;
  projectId: string;
  accountId: string;
  channel: Channel;
  codeHash: string;
  issuedAt: Date;
  expiresAt: Date;
  redeemedAt: Date | null;
}

const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");

/**
 * Redeems a pairing once. A caller that is already signed in must be the
 * account that created it; anyone else holding the code signs in as that account.
 */
export function createPairingRedeemer(
  connection: Connection,
  ownsProject: (accountId: string, projectId: string) => Promise<boolean>,
) {
  const invitations = connection.db!.collection<PairingInvitation>(
    "sd_scanner_pairings",
  );
  const replayed = () =>
    new ApiError(409, "PAIRING_REPLAY", "This pairing code was already used.");

  return async (code: string, signedInAccountId?: string) => {
    const codeHash = digest(code);
    const invitation = await invitations.findOne({ codeHash });
    if (!invitation)
      throw new ApiError(
        404,
        "PAIRING_NOT_FOUND",
        "This pairing code is not valid. Create a new one.",
      );
    const { accountId, projectId } = invitation;
    // Another account must not be able to consume the invitation.
    if (signedInAccountId && signedInAccountId !== accountId)
      throw new ApiError(
        403,
        "PAIRING_ACCOUNT_MISMATCH",
        "This QR code belongs to a different account. Sign out, then scan it again.",
      );
    if (invitation.redeemedAt) throw replayed();
    const now = new Date();
    if (invitation.expiresAt <= now)
      throw new ApiError(
        410,
        "PAIRING_EXPIRED",
        "This pairing code expired. Create a new one.",
      );
    if (!(await ownsProject(accountId, projectId)))
      throw new ApiError(404, "PROJECT_NOT_FOUND", "Project not found.");
    const claimed = await invitations.updateOne(
      { _id: invitation._id, codeHash, redeemedAt: null },
      { $set: { redeemedAt: now } },
    );
    if (!claimed.modifiedCount) throw replayed();
    return { accountId, projectId };
  };
}

export type PairingRedeemer = ReturnType<typeof createPairingRedeemer>;

/**
 * The authorization callback must use the existing NestLIKE session, verify
 * ownership, and enforce CSRF for cookie sessions before returning the account ID.
 * The local prototype deliberately has no default authorizer.
 */
export async function createScannerPairingIssuer(
  connection: Connection,
  handoffOrigin: string,
  authorizeProject: (request: Request, projectId: string) => Promise<string>,
): Promise<ScannerPairingIssuer> {
  const origin = new URL(handoffOrigin);
  if (origin.protocol !== "https:" || origin.origin !== handoffOrigin)
    throw new Error("Scanner handoff must use an exact HTTPS origin.");
  const invitations = connection.db!.collection<PairingInvitation>(
    "sd_scanner_pairings",
  );
  await invitations.createIndex({ codeHash: 1 }, { unique: true });
  await invitations.createIndex(
    { expiresAt: 1 },
    { expireAfterSeconds: 86400 },
  );

  return async (request, projectId, channel) => {
    const accountId = await authorizeProject(request, projectId);
    if (!accountId)
      throw new ApiError(401, "AUTH_REQUIRED", "Sign in to pair your scanner.");
    const scope = digest(JSON.stringify([accountId, projectId, channel]));
    const issuedAt = new Date();
    const expiresAt = new Date(issuedAt.getTime() + 5 * 60_000);
    const code = randomBytes(32).toString("base64url");
    const invitation: PairingInvitation = {
      _id: scope,
      projectId,
      accountId,
      channel,
      codeHash: digest(code),
      issuedAt,
      expiresAt,
      redeemedAt: null,
    };
    // Replacing the record revokes the previous invitation for this scope.
    // A two-second minimum interval also bounds concurrent issuance attempts.
    try {
      await invitations.replaceOne(
        { _id: scope, issuedAt: { $lte: new Date(issuedAt.getTime() - 2000) } },
        invitation,
        { upsert: true },
      );
    } catch (error) {
      if ((error as { code?: number }).code === 11000)
        throw new ApiError(
          429,
          "RATE_LIMITED",
          "Wait a moment before generating another code.",
        );
      throw error;
    }
    const handoffUrl = new URL("/pair", origin);
    handoffUrl.hash = "code=" + code;
    return scannerPairingResponseSchema.parse({
      code,
      handoffUrl: handoffUrl.href,
      expiresAt: expiresAt.toISOString(),
    });
  };
}
